import { Hono, type Context } from 'hono';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { decryptSecret } from '../lib/crypto.js';
import { createRequireAuth, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import type { PerfexMigrationInput, PerfexMigrationService } from '../services/perfex-migration-service.js';
import { generateSamplePerfexSql } from '../services/perfex-parser.js';

const mysqlSchema = z.object({
  host: z.string().trim().min(1),
  port: z.coerce.number().int().min(1).max(65535).optional(),
  user: z.string().trim().min(1),
  password: z.string().default(''),
  database: z.string().trim().min(1),
  tablePrefix: z.string().trim().optional(),
  ssl: z.boolean().optional(),
});

const perfexJsonSchema = z.object({
  sourceType: z.enum(['sql_dump', 'mysql']).default('sql_dump'),
  sqlContent: z.string().optional(),
  tablePrefix: z.string().optional(),
  fileName: z.string().nullable().optional(),
  uploadsZipBase64: z.string().nullable().optional(),
  uploadsZipName: z.string().nullable().optional(),
  mysql: mysqlSchema.optional(),
  async: z.boolean().optional(),
});

export const MAX_ENCRYPTED_PERFEX_BYTES = 140 * 1024 * 1024;

export interface MigrationQueueDispatcher {
  enqueuePerfexMigration(payload: {
    workspaceId: string;
    actorId: string;
    jobId: string;
    input: PerfexMigrationInput;
  }): Promise<{ queued: boolean; queueJobId?: string }>;
}

async function parsePerfexRequest(c: Context): Promise<{ input: PerfexMigrationInput; asyncRun: boolean }> {
  const ct = c.req.header('content-type') || '';
  if (ct.includes('multipart/form-data')) {
    const form = await c.req.formData();
    const sqlEntry = form.get('sqlFile') ?? form.get('sql');
    let sqlContent = '';
    let fileName: string | null = null;
    if (sqlEntry instanceof File) {
      sqlContent = await sqlEntry.text();
      fileName = sqlEntry.name;
    } else if (typeof sqlEntry === 'string') {
      sqlContent = sqlEntry;
    }

    const zipEntry = form.get('uploadsZip') ?? form.get('uploads');
    let uploadsZipBase64: string | null = null;
    let uploadsZipName: string | null = null;
    if (zipEntry instanceof File) {
      const buf = Buffer.from(await zipEntry.arrayBuffer());
      uploadsZipBase64 = buf.toString('base64');
      uploadsZipName = zipEntry.name;
    }

    const tablePrefix = typeof form.get('tablePrefix') === 'string' ? String(form.get('tablePrefix')) : undefined;
    const asyncRun = String(form.get('async') ?? '').toLowerCase() === 'true';

    return {
      input: {
        sourceType: 'sql_dump',
        sqlContent,
        tablePrefix,
        fileName,
        uploadsZipBase64,
        uploadsZipName,
      },
      asyncRun,
    };
  }

  const parsed = perfexJsonSchema.parse(await c.req.json().catch(() => ({})));
  return {
    input: {
      sourceType: parsed.sourceType,
      sqlContent: parsed.sqlContent,
      tablePrefix: parsed.tablePrefix,
      fileName: parsed.fileName ?? null,
      uploadsZipBase64: parsed.uploadsZipBase64 ?? null,
      uploadsZipName: parsed.uploadsZipName ?? null,
      mysql: parsed.mysql,
    },
    asyncRun: Boolean(parsed.async),
  };
}

export function createInternalMigrationRoutes(authService: AuthService, migrationService: PerfexMigrationService, encryptionKey: string) {
  const router = new Hono();
  router.post('/internal/perfex/run', async c => {
    const ts = c.req.header('x-crm-worker-ts') ?? '';
    const sig = c.req.header('x-crm-worker-sig') ?? '';
    const digest = c.req.header('x-crm-worker-digest') ?? '';
    const length = c.req.header('content-length') ?? '';
    if (!/^\d{13}$/.test(ts) || Math.abs(Date.now() - Number(ts)) > 300_000 || !/^[a-f0-9]{64}$/.test(sig) || !/^[a-f0-9]{64}$/.test(digest)) {
      return c.json({ error: 'Invalid worker signature.' }, 401);
    }
    const expected = createHmac('sha256', encryptionKey).update(`perfex-import:${ts}:${digest}`).digest();
    if (!timingSafeEqual(expected, Buffer.from(sig, 'hex'))) return c.json({ error: 'Invalid worker signature.' }, 401);
    if (!/^\d{1,9}$/.test(length) || c.req.header('transfer-encoding') || Number(length) > MAX_ENCRYPTED_PERFEX_BYTES) {
      return c.json({ error: 'Encrypted migration job exceeds the transfer limit.' }, 413);
    }
    const encoded = await c.req.text();
    if (createHash('sha256').update(encoded).digest('hex') !== digest) return c.json({ error: 'Invalid worker body.' }, 401);
    let job;
    try {
      job = z
        .object({ jobId: z.uuid(), workspaceId: z.uuid(), actorId: z.uuid(), input: perfexJsonSchema })
        .parse(JSON.parse(decryptSecret(encoded, encryptionKey)));
    } catch {
      return c.json({ error: 'Invalid migration job.' }, 400);
    }
    const { workspaceId, actorId, jobId } = job;
    const existing = await migrationService.getJob(workspaceId, jobId);
    if (existing?.createdById !== actorId || existing.dryRun) return c.json({ error: 'Import job not found.' }, 404);
    if (existing.status !== 'pending' && existing.status !== 'running') {
      return c.json({ job: existing }, existing.status === 'failed' ? 400 : existing.status === 'completed' ? 200 : 202);
    }
    const actor = (await authService.listMembers(workspaceId)).find(member => member.id === actorId);
    if (actor?.role.key !== 'owner' || actor.status !== 'active') {
      await migrationService.failImport(workspaceId, jobId, 'Import authority changed before execution.', existing.status);
      return c.json({ error: 'Import authority has changed.' }, 403);
    }
    const result = await migrationService.runMigration(workspaceId, actorId, job.input, jobId);
    return c.json({ job: result }, result.status === 'failed' ? 400 : result.status === 'completed' ? 201 : 202);
  });
  return router;
}

export function createMigrationRoutes(authService: AuthService, migrationService: PerfexMigrationService, queueDispatcher?: MigrationQueueDispatcher) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use('/migrations/*', createRequireAuth(authService));

  router.get('/migrations/jobs', requirePermission('migrations:run'), async c => {
    const { workspace } = c.get('auth');
    const jobs = await migrationService.listJobs(workspace.id);
    return c.json({ jobs });
  });

  router.get('/migrations/jobs/:id', requirePermission('migrations:run'), async c => {
    const { workspace } = c.get('auth');
    const job = await migrationService.getJob(workspace.id, c.req.param('id'));
    if (!job) return c.json({ error: 'Migration job not found', code: 'NOT_FOUND' }, 404);
    return c.json({ job });
  });

  router.get('/migrations/perfex/sample', requirePermission('migrations:run'), c => {
    return c.json({
      fileName: 'perfex-sample-export.sql',
      sqlContent: generateSamplePerfexSql(),
    });
  });

  router.post('/migrations/perfex/dry-run', requirePermission('migrations:run'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const { input } = await parsePerfexRequest(c);
      const job = await migrationService.dryRun(workspace.id, user.id, input);
      return c.json({ job });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Dry-run analysis failed', code: 'MIGRATION_DRY_RUN_ERROR' }, 400);
    }
  });

  router.post('/migrations/perfex/run', requirePermission('migrations:run'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      if (user.role.key !== 'owner' || c.get('actorType') !== 'user') {
        return c.json({ error: 'Only the workspace owner can import a Perfex dataset.', code: 'FORBIDDEN' }, 403);
      }
      const { input, asyncRun } = await parsePerfexRequest(c);

      const pending = await migrationService.prepareImport(workspace.id, user.id, input);
      if (asyncRun && queueDispatcher) {
        try {
          const queued = await queueDispatcher.enqueuePerfexMigration({ workspaceId: workspace.id, actorId: user.id, jobId: pending.id, input });
          if (queued.queued) return c.json({ queued: true, queueJobId: pending.id }, 202);
        } catch {
          const job = await migrationService.failImport(workspace.id, pending.id, 'Unable to queue the migration. Try again.', 'pending');
          return c.json({ job }, 503);
        }
      }
      const job = await migrationService.runMigration(workspace.id, user.id, input, pending.id);
      if (job.status === 'pending') {
        const failed = await migrationService.failImport(workspace.id, job.id, 'Another Perfex import is running. Retry after it finishes.', 'pending');
        return c.json({ job: failed }, 409);
      }
      return c.json({ job }, job.status === 'failed' ? 400 : 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Migration failed', code: 'MIGRATION_ERROR' }, 400);
    }
  });

  return router;
}

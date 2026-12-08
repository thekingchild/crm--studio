import { Hono, type Context } from 'hono';
import { z } from 'zod';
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

export interface MigrationQueueDispatcher {
  enqueuePerfexMigration(payload: { workspaceId: string; actorId: string; input: PerfexMigrationInput }): Promise<{ queued: boolean; queueJobId?: string }>;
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
      const { input, asyncRun } = await parsePerfexRequest(c);

      if (asyncRun && queueDispatcher) {
        const queued = await queueDispatcher.enqueuePerfexMigration({
          workspaceId: workspace.id,
          actorId: user.id,
          input,
        });
        if (queued.queued) {
          return c.json({ queued: true, queueJobId: queued.queueJobId }, 202);
        }
      }

      const job = await migrationService.runMigration(workspace.id, user.id, input);
      return c.json({ job }, job.status === 'failed' ? 400 : 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Migration failed', code: 'MIGRATION_ERROR' }, 400);
    }
  });

  return router;
}

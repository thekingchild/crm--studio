import { createHmac, timingSafeEqual } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { BackupS3Error } from '../services/backup-s3.js';
import type { PlatformStore } from '../services/platform-store.js';
import { backupRotationSchema, backupS3DraftSchema, backupS3ActivationSchema, updateBackupSettingsSchema } from '@crm-studio/shared';
import { createRequireAuth, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import { BackupCreationError, BackupLeaseUnavailable, type BackupService } from '../services/backup-service.js';

const runBackupBodySchema = z.object({
  retryLastRunAt: z.string().datetime().optional(),
  includeFiles: z.boolean().optional(),
  includeSecrets: z.boolean().optional(),
  migrationPassphrase: z.string().max(256).optional(),
});

async function extractArchiveFromRequest(c: Context): Promise<{ bytes: Uint8Array; migrationPassphrase?: string }> {
  const ct = (c.req.header('content-type') || '').toLowerCase();
  if (ct.includes('multipart/form-data')) {
    const form = await c.req.formData();
    const file = form.get('file');
    const passphraseRaw = form.get('migrationPassphrase');
    if (!(file instanceof File)) {
      throw new Error('Backup file is required in multipart form field "file".');
    }
    if (file.size > 100 * 1024 * 1024) {
      throw new Error('Backup archive exceeds maximum allowed size (100 MB).');
    }
    const buf = new Uint8Array(await file.arrayBuffer());
    return {
      bytes: buf,
      migrationPassphrase: typeof passphraseRaw === 'string' && passphraseRaw.trim() ? passphraseRaw.trim() : undefined,
    };
  }

  const body = (await c.req.json().catch(() => null)) as {
    archiveBase64?: string;
    archiveJson?: string;
    migrationPassphrase?: string;
  } | null;
  if (!body) throw new Error('Backup archive payload is required.');
  if (body.archiveBase64) {
    const cleaned = body.archiveBase64.includes(',') ? body.archiveBase64.split(',').pop()! : body.archiveBase64;
    return {
      bytes: new Uint8Array(Buffer.from(cleaned, 'base64')),
      migrationPassphrase: body.migrationPassphrase,
    };
  }
  if (body.archiveJson) {
    return {
      bytes: new Uint8Array(Buffer.from(body.archiveJson, 'utf8')),
      migrationPassphrase: body.migrationPassphrase,
    };
  }
  throw new Error('Provide either a multipart "file" upload, "archiveBase64", or "archiveJson".');
}

export function createBackupRoutes(authService: AuthService, backupService: BackupService, platform: PlatformStore) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  const requireAuth = createRequireAuth(authService);
  const requireBackupPerm = requirePermission('backups:manage');

  router.use('/backups', requireAuth);
  router.use('/backups/*', requireAuth);

  router.use('/backups/s3/*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (c.get('actorType') !== 'user' || c.get('auth').user.role.key !== 'owner')
      return c.json({ error: 'Only the workspace owner can manage S3 connections.' }, 403);
    await next();
  });
  router.get('/backups/s3', async c => c.json(await backupService.s3.status(c.get('auth').workspace.id)));
  for (const action of ['test', 'activate', 'rotation'] as const) {
    router.post('/backups/s3/' + action, async c => {
      const { user, workspace } = c.get('auth');
      const audit = async (success: boolean) =>
        platform.recordAuditLog({
          workspaceId: workspace.id,
          actorId: user.id,
          actorType: 'user',
          entityType: 'backup_destination',
          entityId: workspace.id,
          verb: 'S3 ' + action,
          metadataJson: { success },
        });
      try {
        const body = await c.req.json().catch(() => null);
        let result;
        if (action === 'test') {
          const parsed = z.strictObject({ draft: backupS3DraftSchema }).safeParse(body);
          if (!parsed.success) throw new BackupS3Error('Check the bucket, region, prefix and credential pair.');
          result = await backupService.s3.test(workspace.id, user.id, parsed.data.draft);
        } else if (action === 'rotation') {
          const parsed = backupRotationSchema.safeParse(body);
          if (!parsed.success) throw new BackupS3Error('Select a saved destination and confirm the rotation action.');
          result = await backupService.s3.rotate(workspace.id, parsed.data);
          c.set('auditChange', { action: 'integration', resource: 's3', after: { status: parsed.data.action === 'rollback' ? 'restored' : 'retired' } });
        } else {
          const parsed = backupS3ActivationSchema.safeParse(body);
          if (!parsed.success) throw new BackupS3Error('Test the connection before activation.');
          result = await backupService.s3.activate(workspace.id, user.id, parsed.data.draft, parsed.data.testId);
        }
        if (action === 'activate') c.set('auditChange', { action: 'integration', resource: 's3', after: { status: 'updated' } });
        await audit(true);
        return c.json(result);
      } catch (err) {
        if (err instanceof BackupS3Error && err.status === 502) {
          c.set('failedRotation', true);
          c.set('auditChange', { action: 'integration', resource: 's3', after: { status: 'rejected' } });
        }
        await audit(false);
        if (err instanceof BackupS3Error) return c.json({ error: err.message }, err.status);
        return c.json({ error: 'S3 configuration unavailable. Reload the settings and try again.' }, 500);
      }
    });
  }

  router.get('/backups/settings', requireBackupPerm, async c => {
    const { workspace } = c.get('auth');
    const settings = await backupService.getSettings(workspace.id);
    return c.json({ settings });
  });

  router.put('/backups/settings', requireBackupPerm, async c => {
    try {
      const { workspace } = c.get('auth');
      const body = updateBackupSettingsSchema.parse(await c.req.json());
      const settings = await backupService.updateSettings(workspace.id, body);
      c.set('auditChange', { action: 'integration', resource: 'backup', after: { enabled: settings.enabled } });
      return c.json({ settings });
    } catch (err) {
      if (err instanceof z.ZodError) {
        return c.json({ error: err.issues[0]?.message ?? 'Invalid backup settings', code: 'VALIDATION_ERROR' }, 400);
      }
      return c.json({ error: err instanceof Error ? err.message : 'Unable to save backup settings' }, 500);
    }
  });

  router.get('/backups', requireBackupPerm, async c => {
    const { workspace } = c.get('auth');
    const [settings, runs] = await Promise.all([backupService.getSettings(workspace.id), backupService.listRuns(workspace.id)]);
    return c.json({ settings, runs });
  });

  router.post('/backups/run', requireBackupPerm, async c => {
    try {
      const { workspace, user } = c.get('auth');
      const raw = await c.req.json().catch(() => ({}));
      const body = runBackupBodySchema.parse(raw ?? {});
      const run = await backupService.createBackup(workspace.id, {
        trigger: 'manual',
        retryLastRunAt: body.retryLastRunAt,
        createdById: user.id,
        includeFiles: body.includeFiles,
        includeSecrets: body.includeSecrets,
        migrationPassphrase: body.migrationPassphrase,
      });
      return c.json({ run }, 201);
    } catch (err) {
      if (err instanceof BackupLeaseUnavailable) return c.json({ error: 'Backup already running or last run changed. Refresh the archive list.' }, 409);
      return c.json({ error: err instanceof BackupCreationError ? err.message : 'Could not start backup. Check settings and try again.' }, 400);
    }
  });

  router.post('/backups/destination/test', requireBackupPerm, async c => {
    try {
      await backupService.testS3(c.get('auth').workspace.id);
      return c.json({ ok: true });
    } catch {
      return c.json({ error: 'Cannot write, verify, and delete objects on the configured S3 backup destination' }, 502);
    }
  });

  router.get('/backups/:id/download', requireBackupPerm, async c => {
    const { workspace } = c.get('auth');
    try {
      const found = await backupService.getRunArchive(workspace.id, c.req.param('id'));
      if (!found) return c.json({ error: 'Backup archive not found' }, 404);
      c.set('auditChange', { action: 'export', resource: 'backup', resourceId: found.run.id, after: { format: 'gzip' } });
      return new Response(Buffer.from(found.bytes), {
        headers: {
          'Content-Type': 'application/gzip',
          'Content-Disposition': `attachment; filename="${found.run.fileName}"`,
          'X-Backup-Checksum': found.run.checksumSha256,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
        },
      });
    } catch {
      return c.json({ error: 'Cannot read or verify the stored backup' }, 502);
    }
  });

  router.delete('/backups/:id', requireBackupPerm, async c => {
    const { workspace } = c.get('auth');
    try {
      const ok = await backupService.deleteRun(workspace.id, c.req.param('id'));
      return ok ? c.json({ ok: true }) : c.json({ error: 'Backup not found' }, 404);
    } catch {
      return c.json({ error: 'Backup object could not be deleted. Verify storage permissions and retry.' }, 502);
    }
  });

  async function extractWorkspaceArchive(c: Context<{ Variables: AuthContextVariables }>) {
    const runId = c.req.query('runId');
    if (!runId) return extractArchiveFromRequest(c);
    const { migrationPassphrase } = z.object({ migrationPassphrase: z.string().max(256).optional() }).parse(await c.req.json());
    // Provider errors may contain access IDs or request details.
    const archive = await backupService.getRunArchive(c.get('auth').workspace.id, z.string().uuid().parse(runId)).catch(() => {
      throw new Error('Cannot read or verify the stored backup');
    });
    if (!archive) throw new Error('Stored backup archive not found');
    return { bytes: archive.bytes, migrationPassphrase };
  }

  router.post('/backups/validate', requireBackupPerm, async c => {
    try {
      const { bytes, migrationPassphrase } = await extractWorkspaceArchive(c);
      return c.json(backupService.validateArchive(bytes, migrationPassphrase));
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Invalid backup archive' }, 400);
    }
  });

  router.post('/backups/restore', requireBackupPerm, async c => {
    const { workspace, user } = c.get('auth');
    if (user.role.key !== 'owner' || c.get('actorType') !== 'user') return c.json({ error: 'An owner session is required to restore a workspace' }, 403);
    try {
      const { bytes, migrationPassphrase } = await extractWorkspaceArchive(c);
      const result = await backupService.restoreArchive(bytes, { migrationPassphrase, targetWorkspaceId: workspace.id });
      c.set('auditChange', {
        action: 'restore',
        resource: 'workspace',
        resourceId: result.workspaceId,
        after: { status: 'restored', count: result.totalRowsRestored },
      });
      return c.json(result);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Backup restore failed' }, 400);
    }
  });

  router.post('/backups/retention/run', requireBackupPerm, async c => {
    const { workspace } = c.get('auth');
    const res = await backupService.enforceRetention(workspace.id);
    return c.json(res);
  });

  return router;
}

/**
 * Unauthenticated restore endpoint ONLY active before initial setup (`needsSetup === true`),
 * enabling direct migration onto a brand-new CRM Studio installation!
 */
export function createFreshInstallRestoreRoutes(authService: AuthService, backupService: BackupService, encryptionKey?: string) {
  const router = new Hono<{ Variables: AuthContextVariables }>();

  router.post('/setup/restore/validate', async c => {
    const status = await authService.getSetupStatus();
    if (!status.needsSetup) {
      return c.json({ error: 'CRM Studio is already initialized. Sign in as an Owner to restore backups.', code: 'ALREADY_INITIALIZED' }, 403);
    }
    try {
      const { bytes, migrationPassphrase } = await extractArchiveFromRequest(c);
      const result = backupService.validateArchive(bytes, migrationPassphrase);
      return c.json(result);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Invalid backup archive' }, 400);
    }
  });

  router.post('/setup/restore', async c => {
    const status = await authService.getSetupStatus();
    if (!status.needsSetup) {
      return c.json({ error: 'CRM Studio is already initialized. Sign in as an Owner to restore backups.', code: 'ALREADY_INITIALIZED' }, 403);
    }
    try {
      const { bytes, migrationPassphrase } = await extractArchiveFromRequest(c);
      const result = await backupService.restoreArchive(bytes, { migrationPassphrase });
      c.set('restoredWorkspace', result.workspaceId);
      c.set('auditChange', {
        action: 'restore',
        resource: 'workspace',
        resourceId: result.workspaceId,
        after: { status: 'restored', count: result.totalRowsRestored },
      });

      return c.json(result, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Restore failed' }, 400);
    }
  });

  // Internal worker trigger authenticated via HMAC-SHA256 of ENCRYPTION_KEY
  router.post('/internal/backups/run-scheduled', async c => {
    if (!encryptionKey) return c.json({ error: 'Not configured' }, 403);
    const ts = c.req.header('x-crm-worker-ts') || '';
    const sig = c.req.header('x-crm-worker-sig') || '';
    const tsNum = Number(ts);
    if (!Number.isFinite(tsNum) || Math.abs(Date.now() - tsNum) > 5 * 60_000) {
      return c.json({ error: 'Stale or missing worker timestamp' }, 401);
    }
    const expected = createHmac('sha256', encryptionKey).update(`backup-cron:${ts}`).digest('hex');
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(sig, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      return c.json({ error: 'Invalid worker signature' }, 401);
    }
    const res = await backupService.runDueScheduledBackups();
    return c.json(res);
  });

  return router;
}

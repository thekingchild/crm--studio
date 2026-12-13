import { forecastPrivacy } from '../services/privacy-service.js';
import type { PrivacyStore } from '../services/privacy-store.js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { LOG_RETENTION_CATEGORIES, runLogPruneSchema, updateLogRetentionPolicySchema, type LogRetentionCategory } from '@crm-studio/shared';
import { createRequireAuth, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import type { LogRetentionService } from '../services/log-retention-service.js';
import type { PlatformStore } from '../services/platform-store.js';

export function createLogManagementRoutes(authService: AuthService, logService: LogRetentionService, platformStore?: PlatformStore, privacy?: PrivacyStore) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use('*', createRequireAuth(authService));

  // Paginated, searchable, filterable Activity & Audit Logs for staff
  router.get('/logs/activity', async c => {
    const { workspace, user } = c.get('auth');
    const canViewSecurityAudit = user.role.permissions.includes('workspace:manage') || user.role.permissions.includes('api_keys:manage');
    const page = Math.max(1, Number(c.req.query('page') || 1) || 1);
    const pageSize = Math.min(200, Math.max(10, Number(c.req.query('pageSize') || 50) || 50));
    const result = await logService.listActivityLogs(workspace.id, {
      page,
      pageSize,
      search: c.req.query('search') || c.req.query('q') || undefined,
      actorType: c.req.query('actorType') || undefined,
      entityType: c.req.query('entityType') || undefined,
      from: c.req.query('from') || undefined,
      to: c.req.query('to') || undefined,
      includeSecurityAudit: canViewSecurityAudit,
    });
    return c.json(result);
  });

  router.get('/logs/overview', requirePermission('workspace:manage'), async c => {
    const { workspace } = c.get('auth');
    const overview = await logService.getOverview(workspace.id);
    if (privacy && c.get('actorType') === 'user' && c.get('auth').user.role.key === 'owner') {
      const summary = await privacy.run(workspace.id, undefined, (state, rows) => {
        const { contacts, registrations, held, due } = forecastPrivacy(state, rows, state.periods);
        return { body: { contacts, registrations, held, due: due.length } };
      });
      return c.json({ overview, privacy: summary.body });
    }
    return c.json({ overview });
  });

  router.put('/logs/policy', requirePermission('workspace:manage'), async c => {
    const parsed = updateLogRetentionPolicySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid log retention policy' }, 400);
    const { workspace, user } = c.get('auth');
    const policy = await logService.updatePolicy(workspace.id, parsed.data);
    await platformStore?.recordAuditLog({
      workspaceId: workspace.id,
      actorType: 'user',
      actorId: user.id,
      verb: 'logs.retention_policy_updated',
      entityType: 'workspace',
      entityId: workspace.id,
      metadataJson: { autoPruneEnabled: policy.autoPruneEnabled, activityLogsRetentionDays: policy.activityLogsRetentionDays },
    });
    return c.json({ policy });
  });

  router.post('/logs/prune', requirePermission('workspace:manage'), async c => {
    const parsed = runLogPruneSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid prune request' }, 400);
    const { workspace, user } = c.get('auth');
    const result = await logService.runCleanup(workspace.id, parsed.data);
    if (!result.dryRun) {
      await platformStore?.recordAuditLog({
        workspaceId: workspace.id,
        actorType: 'user',
        actorId: user.id,
        verb: 'logs.pruned',
        entityType: 'workspace',
        entityId: workspace.id,
        metadataJson: {
          totalDeleted: result.totalDeleted,
          strippedNotificationPayloads: result.strippedNotificationPayloads,
          deletedByCategory: result.deletedByCategory,
        },
      });
    }
    return c.json({ result });
  });

  router.get('/logs/export', requirePermission('workspace:manage'), async c => {
    const { workspace } = c.get('auth');
    const rawCat = c.req.query('category') || 'activity_logs';
    if (!LOG_RETENTION_CATEGORIES.includes(rawCat as LogRetentionCategory)) {
      return c.json({ error: 'Invalid log category' }, 400);
    }
    const olderThanDays = c.req.query('olderThanDays') ? Number(c.req.query('olderThanDays')) : undefined;
    const { filename, bytes, rowCount } = await logService.exportCategoryArchive(
      workspace.id,
      rawCat as LogRetentionCategory,
      Number.isFinite(olderThanDays) ? olderThanDays : undefined,
    );
    c.set('auditChange', { action: 'export', resource: 'logs', after: { format: 'gzip', count: rowCount } });
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        'content-type': 'application/gzip',
        'content-disposition': `attachment; filename="${filename}"`,
        'x-content-type-options': 'nosniff',
        'x-log-row-count': String(rowCount),
      },
    });
  });

  return router;
}

/** Internal worker-only HMAC-signed endpoint to execute automated daily log retention cleanup. */
export function createInternalLogRetentionRoutes(logService: LogRetentionService, encryptionKey: string) {
  const router = new Hono();

  router.post('/internal/logs/run-retention', async c => {
    const ts = c.req.header('x-crm-worker-ts') || '';
    const sig = c.req.header('x-crm-worker-sig') || '';
    const tsMs = Number(ts);
    if (!ts || !sig || !Number.isFinite(tsMs) || Math.abs(Date.now() - tsMs) > 5 * 60_000) {
      return c.json({ error: 'Invalid or expired worker signature timestamp' }, 401);
    }
    const expected = createHmac('sha256', encryptionKey).update(`logs-retention-cron:${ts}`).digest('hex');
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      return c.json({ error: 'Invalid worker HMAC signature' }, 401);
    }
    const summary = await logService.runScheduledForAllWorkspaces();
    return c.json({ ok: true, ...summary });
  });

  return router;
}

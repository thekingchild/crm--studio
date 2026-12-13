import type { OwnerAlerts } from '../services/owner-alerts.js';
import { Hono, type Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { auditCheckpointSchema, auditQuerySchema, auditRetentionSchema } from '@crm-studio/shared';
import { writeStructuredLog } from '../lib/logger.js';
import { createRequireAuth, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import { AuditConflict, AuditIntegrityError, type SecurityAudit, type AuditActor } from '../services/security-audit.js';
import type { AuthService } from '../services/auth-service.js';

type Env = { Variables: AuthContextVariables };

function actor(c: Context<Env>): AuditActor {
  const correlationId = c.get('correlationId');
  const workspaceId = c.get('restoredWorkspace');
  if (workspaceId) return { workspaceId, actorId: null, channel: 'setup', correlationId };
  const auth = c.get('auth');
  const key = c.get('apiKey');
  return { workspaceId: auth.workspace.id, actorId: key?.id ?? auth.user.id, channel: key ? 'api_key' : 'staff', correlationId };
}

// Only server-selected fields from completed operations enter the chain. No body or header capture.
export function captureAudit(audit: SecurityAudit, alerts?: OwnerAlerts) {
  return createMiddleware<Env>(async (c, next) => {
    await next();
    const failed = c.get('failedRotation');
    const change = c.get('auditChange');
    if (!change || (!c.res.ok && !failed)) return;
    const source = actor(c);
    try {
      await audit.append(source, change);
    } catch {
      writeStructuredLog('error', 'security_audit_append_failed', { requestId: c.get('correlationId'), action: change.action, resource: change.resource });
      // Withhold exports. Other writes have already committed, so do not encourage duplicate retries.
      if (change.action === 'export') c.res = c.json({ error: 'Audit unavailable. Export withheld.' }, 503);
      else c.header('X-Audit-Status', 'failed');
    }
    await alerts?.afterChange(source.workspaceId, change);
  });
}

export function securityAuditRoutes(auth: AuthService, audit: SecurityAudit) {
  const router = new Hono<Env>();
  router.use('*', createRequireAuth(auth), requirePermission('workspace:manage'), async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (c.get('actorType') !== 'user') return c.json({ error: 'Staff session required' }, 403);
    await next();
  });
  router.onError((err, c) => {
    if (err instanceof AuditConflict || err instanceof AuditIntegrityError) return c.json({ error: err.message }, 409);
    return c.json({ error: 'Security audit unavailable.' }, 503);
  });
  for (const mode of ['events', 'export'] as const) {
    router.get('/' + mode, async c => {
      const parsed = auditQuerySchema.safeParse(c.req.query());
      if (!parsed.success) return c.json({ error: 'Invalid audit filters.' }, 400);
      const page = await audit.read(c.get('auth').workspace.id, parsed.data, mode === 'events' ? 50 : 1000);
      if (mode === 'export') {
        c.set('auditChange', { action: 'export', resource: 'audit', after: { format: 'json', count: page.events.length } });
        c.header('Content-Disposition', 'attachment; filename="security-audit.json"');
      }
      return c.json(page);
    });
  }
  router.post('/verify', async c => {
    const data = await c.req.json().catch(() => null);
    const pin = auditCheckpointSchema.nullable().safeParse(data?.checkpoint);
    if (!pin.success) return c.json({ error: 'Provide a signed checkpoint or null.' }, 400);
    const ws = c.get('auth').workspace.id;
    if (pin.data && pin.data.workspaceId !== ws) return c.json({ error: 'Wrong workspace.' }, 403);
    const { sequence, through, checkpoint } = await audit.read(ws, {}, 1, pin.data ?? undefined);
    return c.json({ verified: true, sequence, through, checkpoint });
  });
  router.post('/retention', async c => {
    if (c.get('auth').user.role.key !== 'owner') return c.json({ error: 'Owner session required' }, 403);
    const parsed = auditRetentionSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Invalid retention request.' }, 400);
    const { cutoff, checkpoint } = parsed.data;
    const result = await audit.retain(actor(c), cutoff, checkpoint);
    return c.json({ ...result, dryRun: !checkpoint });
  });
  return router;
}

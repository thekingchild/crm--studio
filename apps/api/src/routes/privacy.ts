import { Hono } from 'hono';
import { privacyAction } from '@crm-studio/shared';
import { createRequireAuth, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import type { PrivacyStore } from '../services/privacy-store.js';
import { decidePrivacy, PrivacyError } from '../services/privacy-service.js';

export function privacyRoutes(auth: AuthService, store: PrivacyStore | undefined, key: string) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use(
    '*',
    createRequireAuth(auth),
    requirePermission('customers:read'),
    requirePermission('customers:write'),
    requirePermission('security:manage'),
    requirePermission('invoices:read'),
    async (c, next) => {
      c.header('Cache-Control', 'private, no-store');
      if (c.get('actorType') !== 'user' || !['owner', 'admin'].includes(c.get('auth').user.role.key))
        return c.json({ error: 'Owner or administrator session required.' }, 403);
      await next();
    },
  );
  router.onError((err, c) =>
    err instanceof PrivacyError
      ? c.json({ error: err.message }, err.status)
      : c.json({ error: 'Privacy service unavailable. Refresh the request status before retrying.' }, 503),
  );
  router.on(['GET', 'POST'], '/', async c => {
    if (!store) return c.json({ error: 'Privacy storage unavailable.' }, 503);
    const { user, workspace } = c.get('auth');
    const parsed = c.req.method === 'GET' ? undefined : privacyAction.safeParse(await c.req.json().catch(() => null));
    if (parsed && !parsed.success) return c.json({ error: 'Choose a valid operation and complete all confirmations.' }, 400);
    const action = parsed?.data;
    if (action && action.action !== 'preview' && action.action !== 'submit' && user.role.key !== 'owner')
      return c.json({ error: 'Owner review required.' }, 403);
    if (action?.action === 'submit' && user.role.key !== 'admin') return c.json({ error: 'An administrator must submit the request for owner review.' }, 403);
    const result = await store.run(workspace.id, action, (state, rows) => decidePrivacy(state, rows, action, workspace.id, user.id, key));
    if (action && result.save) {
      const resourceId = 'id' in action ? action.id : 'contactId' in action ? action.contactId : workspace.id;
      c.set('auditChange', {
        action: result.download ? 'export' : action.action === 'reject' ? 'approval' : 'retention',
        resource: 'privacy',
        resourceId,
        after: {
          status: result.erase
            ? 'deleted'
            : result.download
              ? 'approved'
              : action.action === 'submit'
                ? 'submitted'
                : action.action === 'reject'
                  ? 'rejected'
                  : 'updated',
          ...(action.action === 'hold' ? { enabled: !!action.reason } : {}),
        },
      });
    }
    if (result.download) c.header('Content-Disposition', 'attachment; filename="contact-' + result.download + '.json"');
    return c.json(result.body);
  });
  return router;
}

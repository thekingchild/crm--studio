import { Hono } from 'hono';
import { credentialRotationSchema, rotationKinds } from '@crm-studio/shared';
import { createRequireAuth, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import { RotationError, type CredentialRotation } from '../services/credential-rotation.js';

export function credentialRoutes(auth: AuthService, rotation: CredentialRotation) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use('*', createRequireAuth(auth), async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (c.get('actorType') !== 'user' || c.get('auth').user.role.key !== 'owner') return c.json({ error: 'Owner session required.' }, 403);
    await next();
  });
  router.get('/', async c => c.json({ targets: await rotation.list(c.get('auth').workspace.id) }));
  router.post('/', async c => {
    const parsed = credentialRotationSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Check the fields and confirm this action.' }, 400);
    const { workspace, user } = c.get('auth');
    const { target, action } = parsed.data;
    const credentialKind = rotationKinds.find(kind => target.startsWith(kind + ':'));
    const change = { action: 'integration', resource: 'credential_rotation', resourceId: target.split(':')[1] } as const;
    try {
      const result = await rotation.run(workspace.id, user.id, parsed.data);
      const status = ({ test: 'pending', activate: 'updated', rollback: 'restored', retire: 'retired', cancel: 'deleted' } as const)[action];
      c.set('auditChange', { ...change, after: { status, credentialKind } });
      return c.json(result);
    } catch (error) {
      if (error instanceof RotationError && error.status !== 502) return c.json({ error: error.message }, error.status);
      c.set('failedRotation', true);
      c.set('auditChange', { ...change, after: { status: 'rejected', credentialKind } });
      return c.json({ error: error instanceof RotationError ? error.message : 'Could not finish rotation. Reload connections to check their status.' }, 502);
    }
  });
  return router;
}

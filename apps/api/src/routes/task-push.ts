import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { hasPermission, taskPushSchema, type TaskPushStatus } from '@crm-studio/shared';
import { createRequireAuth, SESSION_COOKIE_NAME, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import type { AuthStore } from '../services/auth-store.js';
import { encryptSecret, sha256Hex } from '../lib/crypto.js';
import { noPush, supportedEndpoint, type TaskPush } from '../services/task-push.js';

export function pushRoutes(auth: AuthService, store: AuthStore, push: TaskPush, key: string) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.on(['GET', 'PUT', 'DELETE'], '/task-push', createRequireAuth(auth), async c => {
    if (c.get('actorType') !== 'user' || getCookie(c, SESSION_COOKIE_NAME) !== c.get('sessionToken')) return c.json({ error: 'Staff cookie required' }, 403);
    const { user } = c.get('auth');
    const session = await store.getSessionByTokenHash(sha256Hex(c.get('sessionToken')));
    if (!session || session.userId !== user.id || session.expiresAt <= new Date()) return c.json({ error: 'Session expired' }, 401);
    const allowed = user.role.key === 'owner' || hasPermission(user.role.permissions, 'tasks:read');
    if (c.req.method === 'GET') {
      const status: TaskPushStatus = {
        sessionId: session.id,
        publicKey: push.publicKey,
        allowed,
        endpointHash: session.pushEndpointHash,
        binding: session.pushEndpointEnc ? sha256Hex(session.pushEndpointEnc) : null,
      };
      return c.json(status);
    }
    let binding: Pick<typeof session, 'pushEndpointEnc' | 'pushEndpointHash'> = noPush;
    if (c.req.method === 'PUT') {
      if (!allowed) return c.json({ error: 'Task access required' }, 403);
      if (!push.publicKey) return c.json({ error: 'Push disabled' }, 503);
      const body = taskPushSchema.safeParse(await c.req.json().catch(() => null));
      if (!body.success || !supportedEndpoint(body.data.endpoint)) return c.json({ error: 'Unsupported push subscription' }, 400);
      if (body.data.sessionId !== session.id) return c.json({ error: 'Session changed' }, 409);
      const hash = sha256Hex(body.data.endpoint);
      if (session.pushEndpointHash === hash) return c.json({ ok: true });
      binding = { pushEndpointEnc: encryptSecret(body.data.endpoint, key), pushEndpointHash: hash };
    }
    if (!(await store.setSessionPush(session, binding))) return c.json({ error: 'Subscription changed. Try again.' }, 409);
    return c.json({ ok: true });
  });
  return router;
}

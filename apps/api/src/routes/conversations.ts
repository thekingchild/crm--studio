import { Hono } from 'hono';
import { conversationChangeSchema } from '@crm-studio/shared';
import { createRequireAuth, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import type { Conversations } from '../services/conversations.js';

export function createConversationRoutes(auth: AuthService, inbox: Conversations) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use('*', createRequireAuth(auth), requirePermission('tickets:read'));
  router.get('/', async c => c.json({ threads: await inbox.list(c.get('auth')) }));
  router.patch('/:id', requirePermission('tickets:write'), async c => {
    const body = conversationChangeSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: body.error.issues[0]?.message ?? 'Invalid conversation update' }, 400);
    const result = await inbox.change(c.get('auth'), c.req.param('id'), body.data);
    if ('error' in result) return c.json({ error: result.error }, result.status);
    return c.json(result);
  });
  return router;
}

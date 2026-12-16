import { Hono } from 'hono';
import { z } from 'zod';
import { createRequireAuth, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import { reminderActor, ReminderError, type Reminders } from '../services/reminders.js';

export function reminderRoutes(auth: AuthService, service: Reminders) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use('*', createRequireAuth(auth));
  router.onError((err, c) => {
    if (err instanceof ReminderError) return c.json({ error: err.message }, err.status);
    throw err;
  });
  router.get('/', async c => c.json(await service.list(reminderActor(c.get('auth').user))));
  router.post('/', async c => c.json(await service.change(reminderActor(c.get('auth').user), 'create', await c.req.json().catch(() => null)), 201));
  for (const action of ['edit', 'void', 'unvoid', 'duplicate', 'delete'] as const) {
    const method = action === 'edit' ? 'PUT' : action === 'delete' ? 'DELETE' : 'POST';
    router.on(method, method === 'POST' ? '/:id/' + action : '/:id', async c => {
      const parsed = z
        .strictObject({ id: z.uuid(), revision: z.coerce.number().int().positive() })
        .safeParse({ id: c.req.param('id'), revision: c.req.query('revision') });
      if (!parsed.success) return c.json({ error: 'An ID and current revision are required.' }, 400);
      const input = action === 'edit' || action === 'duplicate' ? await c.req.json().catch(() => null) : null;
      return c.json(await service.change(reminderActor(c.get('auth').user), action, input, parsed.data.id, parsed.data.revision));
    });
  }
  return router;
}

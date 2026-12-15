import { Hono } from 'hono';
import { createRequireAuth, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import { BrokerageError, type BrokerageService } from '../services/brokerage.js';

export function brokerageRoutes(auth: AuthService, service: BrokerageService) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use('*', createRequireAuth(auth), async (c, next) => {
    c.header('Cache-Control', 'private, no-store');
    if (c.get('actorType') !== 'user') return c.json({ error: 'A staff session is required.' }, 403);
    await next();
  });
  router.onError((err, c) => {
    if (err instanceof BrokerageError) return c.json({ error: err.message }, err.status);
    return c.json({ error: 'Brokerage setup is unavailable.' }, 503);
  });
  router.get('/setup', async c => {
    const { user, workspace } = c.get('auth');
    return c.json(await service.setup(workspace.id, user.id));
  });
  router.post('/books/preview', async c => {
    const { user, workspace } = c.get('auth');
    return c.json(await service.preview(workspace.id, user.id, await c.req.json().catch(() => null)));
  });
  router.post('/setup', async c => {
    const { user, workspace } = c.get('auth');
    return c.json(await service.command(workspace.id, user.id, await c.req.json().catch(() => null)));
  });
  router.get('/preview.pdf', async c => {
    const { user, workspace } = c.get('auth');
    const bytes = await service.renderPreview({ workspaceId: workspace.id, userId: user.id, revision: Number(c.req.query('revision')) });
    return c.body(new Uint8Array(bytes), 200, { 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="synthetic-preview.pdf"' });
  });
  return router;
}

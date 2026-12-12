import { Hono } from 'hono';
import { can, SalesConflict } from '../services/sales-rules.js';
import { convertConversationSchema, scheduleReplySchema, conversationChangeSchema, inboxEmailSchema } from '@crm-studio/shared';
import { createRequireAuth, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import { InboxConflict, type Conversations } from '../services/conversations.js';

export type InboxTransaction = <T>(ws: string, id: string, work: (inbox: Conversations) => Promise<T>) => Promise<T>;
export function createConversationRoutes(auth: AuthService, inbox: Conversations, transaction: InboxTransaction) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use('*', createRequireAuth(auth), requirePermission('tickets:read'));
  router.get('/', async c =>
    c.json({
      threads: await inbox.list(c.get('auth')),
      emailEnabled: can(c.get('auth').user, 'conversations:outbound') && (await inbox.emailEnabled(c.get('auth').workspace.id)),
    }),
  );
  router.get('/:id/files/:receipt/:part', async c => {
    const file = await inbox.download(c.get('auth'), c.req.param('id'), c.req.param('receipt'), Number(c.req.param('part')));
    if (!file) return c.json({ error: 'Attachment not available' }, 404);
    return c.body(new Uint8Array(file.bytes), 200, {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(file.name),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    });
  });
  router.post('/:id/email', requirePermission('tickets:write'), requirePermission('conversations:outbound'), requirePermission('customers:read'), async c => {
    const parsed = inboxEmailSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Enter a valid email reply' }, 400);
    const result = await inbox.reply(c.get('auth'), c.req.param('id'), parsed.data);
    if (result.error) return c.json({ error: result.error }, 409);
    return c.json(result);
  });
  const grants = [requirePermission('tickets:write'), requirePermission('conversations:outbound'), requirePermission('customers:read')] as const;
  router.post('/:id/schedule', ...grants, async c => {
    if (c.get('actorType') !== 'user') return c.json({ error: 'Schedule from a staff session' }, 403);
    const parsed = scheduleReplySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Enter a valid message, address and delivery time' }, 400);
    const result = await inbox.schedule(c.get('auth'), c.req.param('id'), parsed.data);
    return 'error' in result ? c.json(result, 409) : c.json(result, 201);
  });
  router.post('/:id/schedule/:key/cancel', ...grants, async c => {
    if (c.get('actorType') !== 'user') return c.json({ error: 'Cancel from a staff session' }, 403);
    if (
      !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(c.req.param('key')) ||
      !(await inbox.cancelReply(c.get('auth'), c.req.param('id'), c.req.param('key')))
    )
      return c.json({ error: 'Reply unavailable or already claimed. Refresh and check delivery history.' }, 409);
    return c.json({ ok: true });
  });
  router.post('/:id/convert', requirePermission('tickets:write'), requirePermission('customers:read'), async c => {
    const parsed = convertConversationSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Select a message and record type' }, 400);
    const { kind } = parsed.data;
    const session = c.get('auth');
    if (
      c.get('actorType') !== 'user' ||
      (kind === 'lead' && (!can(session.user, 'leads:write') || !can(session.user, 'leads:read'))) ||
      (kind === 'task' && (!can(session.user, 'tasks:write') || !can(session.user, 'tasks:read')))
    )
      return c.json({ error: 'Insufficient access to create this record' }, 403);
    const thread = c.req.param('id');
    try {
      const link = await transaction(session.workspace.id, thread, service => service.convert(session, thread, parsed.data));
      return c.json({ link });
    } catch (e) {
      if (e instanceof InboxConflict || e instanceof SalesConflict) return c.json({ error: e.message }, 409);
      throw e;
    }
  });
  router.patch('/:id', requirePermission('tickets:write'), async c => {
    const body = conversationChangeSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: body.error.issues[0]?.message ?? 'Invalid conversation update' }, 400);
    const result = await transaction(c.get('auth').workspace.id, c.req.param('id'), service => service.change(c.get('auth'), c.req.param('id'), body.data));
    if ('error' in result) return c.json({ error: result.error }, result.status);
    return c.json(result);
  });
  return router;
}

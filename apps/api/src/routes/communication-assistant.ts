import { Hono } from 'hono';
import { communicationCheckSchema, communicationSelectionSchema, type CommunicationOptions } from '@crm-studio/shared';
import { createRequireAuth, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import { assistantState, reserveReview } from '../services/assistant.js';
import type { AssistantConnector } from '../services/assistant-provider.js';
import { allowedActions, context, selectedContext, type CommunicationServices } from '../services/communication-assistant.js';
import { digest } from '../services/sales-rules.js';

export function communicationAssistantRoutes(auth: AuthService, services: CommunicationServices, connector: AssistantConnector) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use(
    '*',
    createRequireAuth(auth),
    requirePermission('tickets:read'),
    requirePermission('tickets:write'),
    requirePermission('customers:read'),
    requirePermission('conversations:outbound'),
    async (c, next) => {
      c.header('Cache-Control', 'no-store');
      if (c.get('actorType') !== 'user') return c.json({ error: 'Staff session required.' }, 403);
      await next();
    },
  );
  router.onError((_error, c) => c.json({ error: 'Draft unavailable.' }, 503));
  const read = async (ws: string) => assistantState((await auth.getWorkspaceRaw(ws))?.settingsJson);
  router.get('/:thread', async c => {
    const session = c.get('auth');
    const state = await read(session.workspace.id);
    const actions = allowedActions(session, state.communications);
    if (!state.enabled || !actions.length) return c.json({ enabled: false });
    const data = await context(services, session, c.req.param('thread'), actions);
    if (!data) return c.json({ error: 'Email reply unavailable.' }, 409);
    return c.json({
      enabled: true,
      remote: !!state.connection,
      actions,
      messages: data.messages.map(({ id, body }) => ({ id, title: body.replace(/\s+/g, ' ').trim().slice(0, 100) })),
      templates: data.templates.map(({ id, title }) => ({ id, title })),
      articles: data.articles.map(({ id, title }) => ({ id, title })),
    } satisfies CommunicationOptions);
  });
  router.post('/:thread/:operation', async c => {
    const { thread, operation } = c.req.param();
    if (operation !== 'draft' && operation !== 'check') return c.json({ error: 'Unknown operation.' }, 404);
    const raw = await c.req.json().catch(() => null);
    const parsed =
      operation === 'draft'
        ? communicationSelectionSchema.transform(selection => ({ selection, fingerprint: null })).safeParse(raw)
        : communicationCheckSchema.safeParse(raw);
    if (!parsed.success) return c.json({ error: 'Select approved sources.' }, 400);
    const { selection, fingerprint } = parsed.data;
    const session = c.get('auth');
    const ws = session.workspace.id;
    const state = await read(ws);
    const denied = () => c.json({ error: 'Drafting disabled or access changed.' }, 403);
    const changed = () => c.json({ error: 'Email recipient or source changed.' }, 409);
    if (!state.enabled || !allowedActions(session, state.communications).includes(selection.kind)) return denied();
    const load = async () => {
      const data = await context(services, session, thread, [selection.kind]);
      return data && selectedContext(data, selection, session, thread, state.revision);
    };
    const selected = await load();
    if (!selected) return c.json({ error: 'Source unavailable.' }, 404);
    let approach: 'specific' | 'open' = 'specific';
    if (fingerprint) {
      if (selected.fingerprint !== fingerprint) return changed();
    } else {
      const reservation = await reserveReview(auth, ws, state.revision);
      if (reservation === 'limit') return c.json({ error: 'Workspace review limit reached.', code: 'ASSISTANT_LIMIT' }, 429);
      if (reservation !== 'reserved') return denied();
      if (state.connection) approach = await connector.communication(state.connection, selected.facts);
    }
    const fresh = await auth.resolveStaffRequest(c.get('sessionToken'));
    if (
      !fresh ||
      fresh.networkDenied ||
      fresh.session.signIn?.enrollmentRequired ||
      fresh.session.workspace.id !== ws ||
      fresh.session.user.id !== session.user.id ||
      (fresh.session.user.role.key !== 'owner' && fresh.policy.rules[fresh.roleId]) ||
      digest(fresh.session.user.role) !== digest(session.user.role)
    )
      return denied();
    if (!fingerprint && (await load())?.fingerprint !== selected.fingerprint) return changed();
    const latest = await read(ws);
    if (!latest.enabled || latest.revision !== state.revision) return denied();
    return fingerprint ? c.json({ valid: true }) : c.json(selected.draft(approach));
  });
  return router;
}

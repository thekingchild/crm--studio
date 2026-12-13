import type { AssistantConnector } from '../services/assistant-provider.js';
import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  customerDraftSchema,
  confirmCustomerDraftSchema,
  containsCredentials,
  createSalesActivitySchema,
  createTaskSchema,
  createLocalization,
  type CustomerSummaryOptions,
} from '@crm-studio/shared';
import { createRequireAuth, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import { assistantState, claimCustomerDraft, reserveReview } from '../services/assistant.js';
import { customerSummary, historyActivities, meetingChoices } from '../services/customer-assistant.js';
import { activityChanges } from '../services/sales-store.js';
import { can, digest } from '../services/sales-rules.js';
import type { WebhookDispatcher } from '../services/webhook-dispatcher.js';
import { createProjectTask } from './pm.js';
import type { SalesDependencies } from './sales.js';

export function customerAssistantRoutes(deps: SalesDependencies, webhooks: WebhookDispatcher, connector: AssistantConnector) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  const { auth, crm, pm } = deps;
  router.use('*', createRequireAuth(auth), requirePermission('customers:read'), async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (c.get('actorType') !== 'user') return c.json({ error: 'Staff session required.' }, 403);
    await next();
  });
  router.onError((_error, c) => c.json({ error: 'Customer assistant unavailable.' }, 503));
  const read = async (ws: string) => assistantState((await auth.getWorkspaceRaw(ws))?.settingsJson);
  const available = async (ws: string, id: string) =>
    z.uuid().safeParse(id).success && (await crm.getCustomerById(ws, id)) && !(await crm.salesEntry(ws, 'merge:' + id));
  router.get('/:id', async c => {
    const session = c.get('auth');
    const ws = session.workspace.id;
    const state = await read(ws);
    if (!state.enabled || !state.customerSummaries) return c.json({ enabled: false, meetings: [] });
    const id = c.req.param('id');
    if (!(await available(ws, id))) return c.json({ error: 'Customer unavailable.' }, 404);
    const rows = await historyActivities(deps, session, id);
    return c.json({ enabled: true, ...(state.connection && { remote: true }), meetings: meetingChoices(rows, id) } satisfies CustomerSummaryOptions);
  });

  router.post('/:id/:operation', async c => {
    const { id, operation } = c.req.param();
    if (operation !== 'draft' && operation !== 'confirm') return c.json({ error: 'Unknown operation.' }, 404);
    const session = c.get('auth');
    const {
      user,
      workspace: { id: ws },
    } = session;
    const state = await read(ws);
    if (!state.enabled || !state.customerSummaries) return c.json({ error: 'Customer summaries disabled.' }, 403);
    if (!(await available(ws, id))) return c.json({ error: 'Customer unavailable.' }, 404);
    const raw = await c.req.json().catch(() => null);
    const parsed =
      operation === 'draft'
        ? customerDraftSchema.transform(selection => ({ ...selection, action: null, reviewToken: null })).safeParse(raw)
        : confirmCustomerDraftSchema.safeParse(raw);
    if (!parsed.success) return c.json({ error: 'Check the meeting selection and confirmation.' }, 400);
    const input = parsed.data;
    const draft = await customerSummary(deps, session, id, input.approvedMeetingIds);
    if (!draft) return c.json({ error: 'Meeting selection unavailable.' }, 400);
    const reviewToken = input.reviewToken ?? randomUUID();
    const hash = digest([ws, user.id, state.revision, reviewToken, input.approvedMeetingIds, draft]);
    const stillAuthorized = async () => {
      const fresh = await auth.resolveStaffRequest(c.get('sessionToken'));
      return !(
        !fresh ||
        fresh.networkDenied ||
        fresh.session.signIn?.enrollmentRequired ||
        fresh.session.workspace.id !== ws ||
        fresh.session.user.id !== user.id ||
        (fresh.session.user.role.key !== 'owner' && fresh.policy.rules[fresh.roleId]) ||
        digest(fresh.session.user.role) !== digest(user.role)
      );
    };
    if (!(await stillAuthorized())) return c.json({ error: 'Access changed.' }, 403);
    if (!input.action) {
      const result = await reserveReview(auth, ws, state.revision, hash);
      if (result === 'limit') return c.json({ error: 'Workspace review limit reached.', code: 'ASSISTANT_LIMIT' }, 429);
      if (result !== 'reserved') return c.json({ error: 'Customer summaries disabled.' }, 403);
      if (state.connection) {
        const recommendation = await connector.followUp(state.connection, draft.sources);
        if (!(await stillAuthorized())) return c.json({ error: 'Access changed.' }, 403);
        const latest = await read(ws);
        if (latest.revision !== state.revision || !latest.drafts.includes(hash)) return c.json({ error: 'Settings changed.' }, 409);
        if (!(await available(ws, id)) || digest(await customerSummary(deps, session, id, input.approvedMeetingIds)) !== digest(draft))
          return c.json({ error: 'Customer history changed.' }, 409);
        const { t } = createLocalization(user.prefs);
        const nextActions = [...new Set([t(recommendation), ...draft.nextActions])];
        return c.json({ ...draft, nextActions, reviewToken });
      }
      return c.json({ ...draft, reviewToken });
    }

    const { action } = input;
    const stale = () => c.json({ error: 'Review expired, already used or sources changed. Check the destination first.' }, 409);
    if (action.kind === 'note') {
      if (!can(user, 'customers:write')) return c.json({ error: 'Customer write access required.' }, 403);
      if (containsCredentials(action.text)) return c.json({ error: 'Remove credentials.' }, 400);
      const { t } = createLocalization(user.prefs);
      const { leadId, customerId, ...note } = createSalesActivitySchema.parse({
        kind: 'note',
        status: 'completed',
        title: t('Customer summary'),
        outcome: action.text,
        customerId: id,
        leadId: null,
        ownerId: null,
        reminderMinutes: null,
        dueAt: new Date().toISOString(),
        timezone: 'UTC',
      });
      if (!(await claimCustomerDraft(auth, ws, hash))) return stale();
      const activity = await deps.sales.create(ws, user.id, { leadId, customerId }, activityChanges(note, user.id));
      return c.json({ href: '/customers/' + id + '?tab=activities&activity=' + activity }, 201);
    }
    if (!can(user, 'projects:read') || !can(user, 'tasks:read') || !can(user, 'tasks:write'))
      return c.json({ error: 'Task and project access required.' }, 403);
    if (containsCredentials(action.title)) return c.json({ error: 'Remove credentials.' }, 400);
    if (!(await pm.canSeeProject(ws, action.projectId, user.id, id))) return c.json({ error: 'Project unavailable.' }, 404);
    const taskInput = createTaskSchema.parse({ projectId: action.projectId, title: action.title });
    if (!(await claimCustomerDraft(auth, ws, hash))) return stale();
    const task = await createProjectTask(pm, ws, user.id, taskInput, webhooks);
    if (!task) return c.json({ error: 'Project unavailable.' }, 404);
    return c.json({ href: '/tasks?task=' + task.id }, 201);
  });
  return router;
}

import { isDeepStrictEqual } from 'node:util';
import { Hono } from 'hono';
import { assistantConnectionSchema, assistantSettingsSchema, assistantReviewSchema, hasPermission, type TaskReview } from '@crm-studio/shared';
import { createRequireAuth, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import type { AssistantConnector } from '../services/assistant-provider.js';
import { validateWebhookUrlSyntax } from '../lib/ssrf.js';
import type { PmStore } from '../services/pm-store.js';
import { assistantState, assistantStatus, localTaskReview, reserveReview, suggest, taskContext, type AssistantProvider } from '../services/assistant.js';

export function assistantRoutes(auth: AuthService, pm: PmStore, connector: AssistantConnector, provider: AssistantProvider = localTaskReview) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use('*', createRequireAuth(auth), requirePermission('tasks:read'), async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (c.get('actorType') !== 'user') return c.json({ error: 'Staff session required.' }, 403);
    await next();
  });
  router.onError((_err, c) => c.json({ error: 'Task assistant unavailable.' }, 503));

  const read = async (ws: string) => assistantState((await auth.getWorkspaceRaw(ws))?.settingsJson);
  router.get('/', async c => {
    const { user, workspace } = c.get('auth');
    return c.json(assistantStatus(await read(workspace.id), user.role.key === 'owner'));
  });

  router.put('/', async c => {
    const { user, workspace } = c.get('auth');
    if (user.role.key !== 'owner') return c.json({ error: 'Owner session required.' }, 403);
    const input = assistantSettingsSchema.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: 'Choose whether to enable the assistant.' }, 400);
    const { enabled, communication, documentExtraction: documents } = input.data;
    const resources = { reply: 'reply_suggestions', proposal: 'proposal_drafts', knowledge: 'knowledge_answers' } as const;
    const saved = await auth.updateWorkspaceSettings(workspace.id, current => {
      const state = assistantState(current);
      const customerSummaries = enabled && (input.data.customerSummaries ?? state.customerSummaries);
      const documentExtraction = enabled && (documents ?? state.documentExtraction);
      const reportQuestions = enabled && (input.data.reportQuestions ?? state.reportQuestions);
      const overdueReview = enabled && (input.data.overdueReview ?? state.overdueReview);
      const communications = new Set(enabled ? state.communications : []);
      if (communication) {
        if (communication.enabled) communications.add(communication.kind);
        else communications.delete(communication.kind);
      }
      if (
        state.enabled === enabled &&
        state.reportQuestions === reportQuestions &&
        state.overdueReview === overdueReview &&
        state.documentExtraction === documentExtraction &&
        state.customerSummaries === customerSummaries &&
        communications.size === state.communications.length
      )
        return current;
      return {
        ...current,
        assistant: {
          ...state,
          enabled,
          reportQuestions,
          overdueReview,
          documentExtraction,
          customerSummaries,
          communications: [...communications],
          drafts: [],
          revision: state.revision + 1,
        },
      };
    });
    if (!saved) return c.json({ error: 'Workspace unavailable.' }, 503);
    c.set('auditChange', {
      action: 'integration',
      resource:
        input.data.reportQuestions !== undefined
          ? 'report_questions'
          : input.data.overdueReview !== undefined
            ? 'overdue_review'
            : documents !== undefined
              ? 'document_extraction'
              : communication
                ? resources[communication.kind]
                : input.data.customerSummaries === undefined
                  ? 'assistant'
                  : 'customer_summaries',
      resourceId: workspace.id,
      after: {
        enabled:
          enabled && (input.data.reportQuestions ?? input.data.overdueReview ?? documents ?? communication?.enabled ?? input.data.customerSummaries ?? true),
      },
    });
    return c.json(assistantStatus(assistantState(saved.settingsJson), true));
  });

  router.put('/provider', async c => {
    const {
      user,
      workspace: { id: ws },
    } = c.get('auth');
    if (user.role.key !== 'owner') return c.json({ error: 'Owner session required.' }, 403);
    const parsed = assistantConnectionSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Invalid connection settings.' }, 400);
    const state = await read(ws);
    let connection: typeof state.connection = null;
    if (parsed.data.provider !== 'local') {
      const { model, tokenParameter, apiKey } = parsed.data;
      const baseUrl = new URL(parsed.data.baseUrl).href.replace(/\/+$/, '');
      if (validateWebhookUrlSyntax(baseUrl, { requireHttps: true })) return c.json({ error: 'Check the public HTTPS base URL.' }, 400);
      const reservation = await reserveReview(auth, ws, state.revision);
      if (reservation === 'disabled') return c.json({ error: 'Enable the assistant first.' }, 403);
      if (reservation === 'limit') return c.json({ error: 'Workspace review limit reached.', code: 'ASSISTANT_LIMIT' }, 429);
      try {
        connection = await connector.connect({ baseUrl, model, tokenParameter }, apiKey);
      } catch {
        return c.json({ error: 'Could not verify the model.' }, 502);
      }
      const fresh = await auth.resolveStaffRequest(c.get('sessionToken'));
      if (
        !fresh ||
        fresh.networkDenied ||
        fresh.session.signIn?.enrollmentRequired ||
        fresh.session.workspace.id !== ws ||
        fresh.session.user.id !== user.id ||
        fresh.session.user.role.key !== 'owner'
      )
        return c.json({ error: 'Access changed.' }, 403);
    }
    let changed = false;
    const saved = await auth.updateWorkspaceSettings(ws, current => {
      const latest = assistantState(current);
      if (latest.revision !== state.revision) return current;
      changed = true;
      return { ...current, assistant: { ...latest, connection, drafts: [], revision: latest.revision + 1 } };
    });
    if (!changed || !saved) return c.json({ error: 'Assistant settings changed. Reload and try again.' }, 409);
    c.set('auditChange', { action: 'integration', resource: 'assistant_provider', resourceId: ws, after: { enabled: !!connection } });
    return c.json(assistantStatus(assistantState(saved.settingsJson), true));
  });

  router.post('/review', async c => {
    const {
      user,
      workspace: { id: ws },
    } = c.get('auth');
    const body = assistantReviewSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Select one task.' }, 400);
    const { taskId } = body.data;
    const state = await read(ws);
    const disabled = () => c.json({ error: 'Task assistant disabled.' }, 403);
    if (!state.enabled) return disabled();
    const task = await pm.visibleTaskFacts(ws, taskId, user.id);
    const context = taskContext.safeParse(task);
    if (!task || !context.success) return c.json({ error: 'Task unavailable.' }, 404);
    const reservation = await reserveReview(auth, ws, state.revision);
    if (reservation === 'disabled') return disabled();
    if (reservation === 'limit') return c.json({ error: 'Workspace review limit reached.', code: 'ASSISTANT_LIMIT' }, 429);
    const suggestion = state.connection ? await connector.task(state.connection, context.data) : await suggest(provider, context.data);

    // A slow provider must not release a citation after revocation or a settings change.
    const identity = await auth.resolveStaffRequest(c.get('sessionToken'));
    if (
      !identity ||
      identity.networkDenied ||
      identity.session.signIn?.enrollmentRequired ||
      identity.session.workspace.id !== ws ||
      identity.session.user.id !== user.id ||
      (identity.session.user.role.key !== 'owner' &&
        (identity.policy.rules[identity.roleId] || !hasPermission(identity.session.user.role.permissions, 'tasks:read')))
    )
      return c.json({ error: 'Task access changed.' }, 403);
    const latest = await read(ws);
    if (!latest.enabled || latest.revision !== state.revision) return disabled();
    const current = await pm.visibleTaskFacts(ws, taskId, user.id);
    if (!isDeepStrictEqual(current, task)) return c.json({ error: 'Task changed. Reload and review again.' }, 409);
    return c.json({ suggestion, source: { taskId, key: task.key }, reviewRequired: true } satisfies TaskReview);
  });
  return router;
}

import { can } from '../services/sales-rules.js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { workspaces, type DbClient } from '@crm-studio/db';
import { z } from 'zod';
import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import {
  AUTOMATION_CONDITION_LOGICS,
  AUTOMATION_CONDITION_OPERATOR_META,
  AUTOMATION_CONDITION_OPERATORS,
  AUTOMATION_TRIGGER_FIELDS,
  AUTOMATION_TRIGGER_META,
  AUTOMATION_TRIGGERS,
  createAutomationRuleSchema,
  workflowChangeSchema,
  reviewPolicySchema,
  workflowDecisionSchema,
  workflowSchema,
  simulationSchema,
  normalizeWorkspaceCustomCode,
  updateAutomationRuleSchema,
  updateWorkspaceCustomCodeSchema,
  type AutomationTrigger,
} from '@crm-studio/shared';
import type { Env } from '../config/env.js';
import {
  createRequireAuth,
  requireAnyPermission,
  extractSessionToken,
  requirePermission,
  SESSION_COOKIE_NAME,
  type AuthContextVariables,
} from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import type { AuthStore } from '../services/auth-store.js';
import { WorkflowConflict, type AutomationService } from '../services/automation-service.js';
import { PORTAL_SESSION_COOKIE_NAME, type PortalService } from '../services/portal-service.js';

export function createAutomationRoutes(authService: AuthService, automationService: AutomationService) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use('*', createRequireAuth(authService));

  router.get('/automations/presets', async c => {
    return c.json({
      presets: automationService.listPresets(),
      triggers: AUTOMATION_TRIGGERS,
      triggerMeta: AUTOMATION_TRIGGER_META,
      triggerFields: AUTOMATION_TRIGGER_FIELDS,
      operators: AUTOMATION_CONDITION_OPERATORS,
      operatorMeta: AUTOMATION_CONDITION_OPERATOR_META,
      conditionLogics: AUTOMATION_CONDITION_LOGICS,
    });
  });

  router.get('/automations/schema', async c => {
    return c.json({
      triggers: AUTOMATION_TRIGGERS,
      triggerMeta: AUTOMATION_TRIGGER_META,
      triggerFields: AUTOMATION_TRIGGER_FIELDS,
      operators: AUTOMATION_CONDITION_OPERATORS,
      operatorMeta: AUTOMATION_CONDITION_OPERATOR_META,
      conditionLogics: AUTOMATION_CONDITION_LOGICS,
    });
  });

  router.get('/automations', requirePermission('workspace:manage'), async c => {
    const { workspace } = c.get('auth');
    const triggerParam = c.req.query('trigger');
    const trigger = AUTOMATION_TRIGGERS.includes(triggerParam as AutomationTrigger) ? (triggerParam as AutomationTrigger) : undefined;
    const rules = await automationService.listRules(workspace.id, trigger);
    return c.json({ rules });
  });

  router.get('/automations/review-policies', requirePermission('workspace:manage'), async c => {
    if (!automationService.flows) return c.json({ error: 'Workflows unavailable' }, 503);
    return c.json(await automationService.flows.options(c.get('auth').workspace.id, c.get('auth').user.role.key === 'owner'));
  });
  router.post('/automations/review-policies', requirePermission('workspace:manage'), async c => {
    if (c.get('actorType') !== 'user') return c.json({ error: 'Use a staff session' }, 403);
    const parsed = reviewPolicySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Choose a name, active reviewer, timeout and rejection outcome' }, 400);
    const { workspace, user } = c.get('auth');
    const policy = await automationService.flows?.setPolicy(workspace.id, user.id, parsed.data);
    if (!policy) return c.json({ error: 'Reviewer unavailable or policy changed. Refresh before saving.' }, 409);
    return c.json({ policy }, 201);
  });
  router.post('/automations/executions/:id/decision', requireAnyPermission('workspace:manage', 'workflows:approve'), async c => {
    if (c.get('actorType') !== 'user') return c.json({ error: 'Use a staff session' }, 403);
    const parsed = workflowDecisionSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success || !z.string().uuid().safeParse(c.req.param('id')).success) return c.json({ error: 'Invalid approval request' }, 400);
    const { workspace, user } = c.get('auth');
    const status = await automationService.flows?.decide(workspace.id, c.req.param('id'), user.id, parsed.data);
    if (status === 403) return c.json({ error: 'Only the assigned independent reviewer can decide' }, 403);
    if (status !== 200) return c.json({ error: 'Request expired, already decided or changed. Refresh the run.' }, 409);
    c.set('auditChange', {
      action: 'approval',
      resource: 'workflow',
      resourceId: c.req.param('id'),
      before: { status: 'pending' },
      after: { decision: parsed.data.decision },
    });

    return c.json({ ok: true });
  });
  router.get('/automations/executions', requireAnyPermission('workspace:manage', 'workflows:approve'), async c => {
    const { workspace, user } = c.get('auth');
    return c.json({ executions: (await automationService.flows?.list(workspace.id, can(user, 'workspace:manage') ? undefined : user.id)) ?? [] });
  });
  router.post('/automations/executions/:id/cancel', requirePermission('workspace:manage'), async c => {
    const parsed = z.object({ revision: z.number().int().nonnegative() }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success || !z.string().uuid().safeParse(c.req.param('id')).success) return c.json({ error: 'Invalid execution' }, 400);
    if (!(await automationService.flows?.cancel(c.get('auth').workspace.id, c.req.param('id'), parsed.data.revision)))
      return c.json({ error: 'Run already changed or cannot be cancelled. Refresh and retry.' }, 409);
    return c.json({ ok: true });
  });

  router.post('/automations', requirePermission('workspace:manage'), async c => {
    const parsed = createAutomationRuleSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid automation rule' }, 400);
    const { workspace } = c.get('auth');
    if (parsed.data.timing || parsed.data.actions.some(a => a.branch || a.delayMinutes || a.approval))
      return c.json({ error: 'Save and publish a draft for timed workflows' }, 400);
    const rule = await automationService.createRule(workspace.id, parsed.data);
    return c.json({ rule }, 201);
  });

  router.post('/automations/simulate', requirePermission('workspace:manage'), async c => {
    const parsed = simulationSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid sample' }, 400);
    return c.json(await automationService.simulate(c.get('auth').workspace.id, parsed.data.workflow, parsed.data.samplePayload));
  });

  router.post('/automations/drafts', requirePermission('workspace:manage'), async c => {
    const parsed = workflowSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid draft' }, 400);
    return c.json({ rule: await automationService.createRule(c.get('auth').workspace.id, parsed.data, true) }, 201);
  });

  router.post('/automations/:id/versions', requirePermission('workspace:manage'), async c => {
    const parsed = workflowChangeSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid change' }, 400);
    try {
      const change = parsed.data;
      if (change.action === 'publish' || change.action === 'rollback') {
        const session = c.get('auth');
        const current = await automationService.getRule(session.workspace.id, c.req.param('id'));
        const definition = change.action === 'publish' ? current?.draft : current?.history.find(h => h.version === change.version)?.workflow;
        if (
          definition?.actions.some(a => a.approval) &&
          !(await automationService.flows?.validPolicies(session.workspace.id, session.user.id, definition.actions))
        )
          return c.json({ error: 'Choose the current policy version with an active reviewer other than the publisher.' }, 409);
      }
      const rule = await automationService.updateRule(
        c.get('auth').workspace.id,
        c.req.param('id'),
        parsed.data,
        c.get('actorType') === 'user' ? c.get('auth').user.id : undefined,
      );
      if (!rule) return c.json({ error: 'Automation rule not found' }, 404);
      return c.json({ rule });
    } catch (err) {
      if (err instanceof WorkflowConflict) return c.json({ error: err.message }, 409);
      throw err;
    }
  });

  router.patch('/automations/:id', requirePermission('workspace:manage'), async c => {
    const parsed = updateAutomationRuleSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid automation rule update' }, 400);
    const { workspace } = c.get('auth');
    if (parsed.data.timing !== undefined || parsed.data.actions?.some(a => a.branch || a.delayMinutes || a.approval))
      return c.json({ error: 'Use a workflow draft' }, 400);
    let rule;
    try {
      rule = await automationService.updateRule(workspace.id, c.req.param('id'), parsed.data);
    } catch (err) {
      if (err instanceof WorkflowConflict) return c.json({ error: err.message }, 409);
      throw err;
    }
    if (!rule) return c.json({ error: 'Automation rule not found' }, 404);
    return c.json({ rule });
  });

  router.delete('/automations/:id', requirePermission('workspace:manage'), async c => {
    const { workspace } = c.get('auth');
    const deleted = await automationService.deleteRule(workspace.id, c.req.param('id'));
    if (!deleted) return c.json({ error: 'Automation rule not found' }, 404);
    return c.json({ ok: true });
  });

  router.post('/automations/:id/test', requirePermission('workspace:manage'), async c => {
    const body = (await c.req.json().catch(() => ({}))) as {
      samplePayload?: Record<string, unknown>;
      evaluateConditions?: boolean;
    };
    const { workspace } = c.get('auth');
    if ((await automationService.getRule(workspace.id, c.req.param('id')))?.timing) return c.json({ error: 'Use simulation for timed workflows' }, 409);
    const tested = await automationService.testRule(workspace.id, c.req.param('id'), body.samplePayload ?? {}, {
      evaluateConditions: Boolean(body.evaluateConditions),
    });
    if (!tested) return c.json({ error: 'Automation rule not found' }, 404);
    return c.json({ run: tested.run, conditionEvaluation: tested.conditionEvaluation });
  });

  router.get('/automations/runs', requirePermission('workspace:manage'), async c => {
    const { workspace } = c.get('auth');
    const ruleId = c.req.query('ruleId') || undefined;
    const limit = Number(c.req.query('limit') || 100);
    const runs = await automationService.listRuns(workspace.id, {
      ruleId,
      limit: Number.isFinite(limit) && limit > 0 ? Math.min(limit, 300) : 100,
    });
    return c.json({ runs });
  });

  return router;
}

function isCustomJsAllowed(env?: Env): boolean {
  if (!env) return true;
  if (env.ALLOW_CUSTOM_JS !== undefined) return env.ALLOW_CUSTOM_JS;
  return env.NODE_ENV !== 'production';
}

export function createCustomCodeRoutes(authService: AuthService, authStore: AuthStore, env?: Env) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use('/settings/custom-code', createRequireAuth(authService));

  router.get('/settings/custom-code', requirePermission('workspace:manage'), async c => {
    const { workspace } = c.get('auth');
    const ws = await authStore.getWorkspaceById(workspace.id);
    const raw = ((ws?.settingsJson ?? {}) as Record<string, unknown>).customCode as Record<string, unknown> | undefined;
    return c.json({ customCode: normalizeWorkspaceCustomCode(raw), customJsAllowed: isCustomJsAllowed(env) });
  });

  router.put('/settings/custom-code', requirePermission('workspace:manage'), async c => {
    const parsed = updateWorkspaceCustomCodeSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid custom code payload' }, 400);
    const { workspace, user } = c.get('auth');
    const ws = await authStore.getWorkspaceById(workspace.id);
    const prev = normalizeWorkspaceCustomCode(((ws?.settingsJson ?? {}) as Record<string, unknown>).customCode as Record<string, unknown> | undefined);

    const touchesJs =
      (parsed.data.workspaceJsEnabled === true && !prev.workspaceJsEnabled) ||
      (parsed.data.portalJsEnabled === true && !prev.portalJsEnabled) ||
      (parsed.data.publicJsEnabled === true && !prev.publicJsEnabled) ||
      (parsed.data.workspaceJs !== undefined && parsed.data.workspaceJs !== prev.workspaceJs && parsed.data.workspaceJs.trim().length > 0) ||
      (parsed.data.portalJs !== undefined && parsed.data.portalJs !== prev.portalJs && parsed.data.portalJs.trim().length > 0) ||
      (parsed.data.publicJs !== undefined && parsed.data.publicJs !== prev.publicJs && parsed.data.publicJs.trim().length > 0);

    if (touchesJs) {
      if (!isCustomJsAllowed(env)) {
        return c.json(
          {
            error: 'Custom JavaScript injection is disabled in production by server policy (set ALLOW_CUSTOM_JS=true to opt in).',
            code: 'CUSTOM_JS_DISABLED',
          },
          403,
        );
      }
      if (user.role.key !== 'owner') {
        return c.json(
          {
            error: 'Only the workspace Owner can configure or enable Custom JavaScript.',
            code: 'OWNER_ONLY_CUSTOM_JS',
          },
          403,
        );
      }
    }

    const updated = await authStore.updateWorkspaceSettings(workspace.id, current => {
      const currentCfg = normalizeWorkspaceCustomCode(current.customCode as Record<string, unknown> | undefined);
      const merged = normalizeWorkspaceCustomCode({
        ...currentCfg,
        ...parsed.data,
        updatedAt: new Date().toISOString(),
      });
      return { ...current, customCode: merged };
    });
    if (!updated) return c.json({ error: 'Workspace not found' }, 404);
    const next = normalizeWorkspaceCustomCode(((updated.settingsJson ?? {}) as Record<string, unknown>).customCode as Record<string, unknown> | undefined);
    return c.json({ customCode: next });
  });

  return router;
}

export function createPublicCustomCodeRoutes(authStore: AuthStore, authService?: AuthService, portalService?: PortalService, env?: Env) {
  const router = new Hono();

  router.get('/custom-code', async c => {
    const scope = (c.req.query('scope') || 'public') as 'workspace' | 'portal' | 'public';

    // Restrict internal workspace and portal custom code scopes to authenticated callers
    if (scope === 'workspace' && authService) {
      const token = extractSessionToken(getCookie(c, SESSION_COOKIE_NAME), c.req.header('authorization'), c.req.header('x-api-key'));
      const session = token
        ? token.startsWith('crm_live_')
          ? ((await authService.resolveApiKeySession(token))?.session ?? null)
          : await authService.resolveSession(token)
        : null;
      if (!session) {
        return c.json({ error: 'Authentication required for workspace custom code.', code: 'UNAUTHENTICATED' }, 401);
      }
    } else if (scope === 'portal' && (portalService || authService)) {
      const portalToken = extractSessionToken(getCookie(c, PORTAL_SESSION_COOKIE_NAME), c.req.header('authorization'));
      const portalSession = portalToken && portalService ? await portalService.resolveSession(portalToken) : null;
      if (!portalSession) {
        const staffToken = extractSessionToken(getCookie(c, SESSION_COOKIE_NAME), c.req.header('authorization'), c.req.header('x-api-key'));
        const staffSession = staffToken && authService ? await authService.resolveSession(staffToken) : null;
        if (!staffSession) {
          return c.json({ error: 'Authentication required for portal custom code.', code: 'UNAUTHENTICATED' }, 401);
        }
      }
    }

    const ws = await authStore.getFirstWorkspace();
    if (!ws) {
      return c.json({ enabled: false, css: '', js: '', updatedAt: new Date(0).toISOString() });
    }
    const cfg = normalizeWorkspaceCustomCode(((ws.settingsJson ?? {}) as Record<string, unknown>).customCode as Record<string, unknown> | undefined);
    if (!cfg.enabled) {
      return c.json({ enabled: false, css: '', js: '', updatedAt: cfg.updatedAt });
    }

    const allowJs = isCustomJsAllowed(env);

    if (scope === 'workspace') {
      return c.json({
        enabled: true,
        css: cfg.workspaceCss,
        js: allowJs && cfg.workspaceJsEnabled ? cfg.workspaceJs : '',
        updatedAt: cfg.updatedAt,
      });
    }
    if (scope === 'portal') {
      return c.json({
        enabled: true,
        css: cfg.portalCss,
        js: allowJs && cfg.portalJsEnabled ? cfg.portalJs : '',
        updatedAt: cfg.updatedAt,
      });
    }
    return c.json({
      enabled: true,
      css: cfg.publicCss,
      js: allowJs && cfg.publicJsEnabled ? cfg.publicJs : '',
      updatedAt: cfg.updatedAt,
    });
  });

  return router;
}

export function internalWorkflowRoutes(db: DbClient | undefined, service: AutomationService, key: string, dispatchReplies: (ws: string) => Promise<number>) {
  const router = new Hono();
  router.post('/internal/automations/tick', async c => {
    const ts = c.req.header('x-crm-worker-ts') ?? '';
    const sig = c.req.header('x-crm-worker-sig') ?? '';
    if (
      !db ||
      !key ||
      !service.flows ||
      !/^\d{13}$/.test(ts) ||
      Math.abs(Date.now() - Number(ts)) > 60000 ||
      !/^([a-f0-9]{64})$/.test(sig) ||
      !timingSafeEqual(
        createHmac('sha256', key)
          .update('automation-tick:' + ts)
          .digest(),
        Buffer.from(sig, 'hex'),
      )
    )
      return c.json({ error: 'Invalid worker credentials' }, 401);
    let processed = 0;
    for (const { id } of await db.select({ id: workspaces.id }).from(workspaces)) {
      processed += await dispatchReplies(id);
      processed += await service.flows.tick(id);
    }
    return c.json({ processed });
  });
  return router;
}

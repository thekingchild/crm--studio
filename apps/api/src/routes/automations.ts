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
  workflowSchema,
  simulationSchema,
  normalizeWorkspaceCustomCode,
  updateAutomationRuleSchema,
  updateWorkspaceCustomCodeSchema,
  type AutomationTrigger,
} from '@crm-studio/shared';
import type { Env } from '../config/env.js';
import { createRequireAuth, extractSessionToken, requirePermission, SESSION_COOKIE_NAME, type AuthContextVariables } from '../middleware/auth.js';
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

  router.post('/automations', requirePermission('workspace:manage'), async c => {
    const parsed = createAutomationRuleSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid automation rule' }, 400);
    const { workspace } = c.get('auth');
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
      const rule = await automationService.updateRule(c.get('auth').workspace.id, c.req.param('id'), parsed.data);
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

import { Hono } from 'hono';
import {
  AUTOMATION_TRIGGERS,
  AUTOMATION_TRIGGER_META,
  createAutomationRuleSchema,
  normalizeWorkspaceCustomCode,
  updateAutomationRuleSchema,
  updateWorkspaceCustomCodeSchema,
  type AutomationTrigger,
} from '@crm-studio/shared';
import { createRequireAuth, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import type { AuthStore } from '../services/auth-store.js';
import type { AutomationService } from '../services/automation-service.js';

export function createAutomationRoutes(authService: AuthService, automationService: AutomationService) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use('*', createRequireAuth(authService));

  router.get('/automations/presets', async c => {
    return c.json({
      presets: automationService.listPresets(),
      triggers: AUTOMATION_TRIGGERS,
      triggerMeta: AUTOMATION_TRIGGER_META,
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

  router.patch('/automations/:id', requirePermission('workspace:manage'), async c => {
    const parsed = updateAutomationRuleSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid automation rule update' }, 400);
    const { workspace } = c.get('auth');
    const rule = await automationService.updateRule(workspace.id, c.req.param('id'), parsed.data);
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
    const body = (await c.req.json().catch(() => ({}))) as { samplePayload?: Record<string, unknown> };
    const { workspace } = c.get('auth');
    const run = await automationService.testRule(workspace.id, c.req.param('id'), body.samplePayload ?? {});
    if (!run) return c.json({ error: 'Automation rule not found' }, 404);
    return c.json({ run });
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

export function createCustomCodeRoutes(authService: AuthService, authStore: AuthStore) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use('/settings/custom-code', createRequireAuth(authService));

  router.get('/settings/custom-code', requirePermission('workspace:manage'), async c => {
    const { workspace } = c.get('auth');
    const ws = await authStore.getWorkspaceById(workspace.id);
    const raw = ((ws?.settingsJson ?? {}) as Record<string, unknown>).customCode as Record<string, unknown> | undefined;
    return c.json({ customCode: normalizeWorkspaceCustomCode(raw) });
  });

  router.put('/settings/custom-code', requirePermission('workspace:manage'), async c => {
    const parsed = updateWorkspaceCustomCodeSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid custom code payload' }, 400);
    const { workspace } = c.get('auth');
    const updated = await authStore.updateWorkspaceSettings(workspace.id, current => {
      const prev = normalizeWorkspaceCustomCode(current.customCode as Record<string, unknown> | undefined);
      const merged = normalizeWorkspaceCustomCode({
        ...prev,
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

export function createPublicCustomCodeRoutes(authStore: AuthStore) {
  const router = new Hono();

  router.get('/custom-code', async c => {
    const scope = (c.req.query('scope') || 'public') as 'workspace' | 'portal' | 'public';
    const ws = await authStore.getFirstWorkspace();
    if (!ws) {
      return c.json({ enabled: false, css: '', js: '', updatedAt: new Date(0).toISOString() });
    }
    const cfg = normalizeWorkspaceCustomCode(((ws.settingsJson ?? {}) as Record<string, unknown>).customCode as Record<string, unknown> | undefined);
    if (!cfg.enabled) {
      return c.json({ enabled: false, css: '', js: '', updatedAt: cfg.updatedAt });
    }

    if (scope === 'workspace') {
      return c.json({
        enabled: true,
        css: cfg.workspaceCss,
        js: cfg.workspaceJsEnabled ? cfg.workspaceJs : '',
        updatedAt: cfg.updatedAt,
      });
    }
    if (scope === 'portal') {
      return c.json({
        enabled: true,
        css: cfg.portalCss,
        js: cfg.portalJsEnabled ? cfg.portalJs : '',
        updatedAt: cfg.updatedAt,
      });
    }
    return c.json({
      enabled: true,
      css: cfg.publicCss,
      js: cfg.publicJsEnabled ? cfg.publicJs : '',
      updatedAt: cfg.updatedAt,
    });
  });

  return router;
}

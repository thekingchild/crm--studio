import { randomUUID } from 'node:crypto';
import {
  and,
  automationRules,
  automationRuns,
  desc,
  eq,
  type AutomationRuleRecord,
  type AutomationRunRecord,
  type DbClient,
} from '@crm-studio/db';
import {
  AUTOMATION_PRESETS,
  evaluateAutomationConditions,
  evaluateAutomationConditionsDetailed,
  getSamplePayloadForTrigger,
  type AutomationAction,
  type AutomationCondition,
  type AutomationConditionLogic,
  type AutomationRuleDto,
  type AutomationRunDto,
  type AutomationTrigger,
  type ConditionEvaluationDetail,
  type PortalTicketPriority,
  type PortalTicketStatus,
  type WebhookEventType,
} from '@crm-studio/shared';
import type { HelpdeskStore } from './helpdesk-store.js';
import type { NotificationService } from './notification-service.js';
import type { PmStore } from './pm-store.js';
import type { WebhookDispatcher } from './webhook-dispatcher.js';

export interface CreateAutomationRuleInput {
  name: string;
  description?: string;
  trigger: AutomationTrigger;
  conditionLogic?: AutomationConditionLogic;
  conditions?: AutomationCondition[];
  actions: AutomationAction[];
  isActive?: boolean;
}

export type UpdateAutomationRuleInput = Partial<CreateAutomationRuleInput>;

export interface AutomationStore {
  listRules(workspaceId: string, trigger?: AutomationTrigger): Promise<AutomationRuleDto[]>;
  getRule(workspaceId: string, id: string): Promise<AutomationRuleDto | null>;
  createRule(workspaceId: string, data: CreateAutomationRuleInput): Promise<AutomationRuleDto>;
  updateRule(workspaceId: string, id: string, patch: UpdateAutomationRuleInput): Promise<AutomationRuleDto | null>;
  deleteRule(workspaceId: string, id: string): Promise<boolean>;
  recordRun(
    workspaceId: string,
    input: {
      ruleId: string;
      ruleName: string;
      trigger: AutomationTrigger;
      status: 'succeeded' | 'failed' | 'skipped';
      actionsExecuted: number;
      payloadSummary: Record<string, unknown>;
      errorMessage?: string | null;
    },
  ): Promise<AutomationRunDto>;
  listRuns(workspaceId: string, filter?: { ruleId?: string; limit?: number }): Promise<AutomationRunDto[]>;
}

function mapRuleRow(r: AutomationRuleRecord): AutomationRuleDto {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    trigger: r.trigger as AutomationTrigger,
    conditionLogic: (r.conditionLogic === 'any' ? 'any' : 'all') as AutomationConditionLogic,
    conditions: (r.conditionsJson ?? []) as AutomationCondition[],
    actions: (r.actionsJson ?? []) as AutomationAction[],
    isActive: r.isActive,
    runCount: r.runCount,
    lastRunAt: r.lastRunAt ? r.lastRunAt.toISOString() : null,
    lastError: r.lastError,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

function mapRunRow(r: AutomationRunRecord): AutomationRunDto {
  return {
    id: r.id,
    ruleId: r.ruleId,
    ruleName: r.ruleName,
    trigger: r.trigger as AutomationTrigger,
    status: r.status as 'succeeded' | 'failed' | 'skipped',
    actionsExecuted: r.actionsExecuted,
    payloadSummary: (r.payloadSummaryJson ?? {}) as Record<string, unknown>,
    errorMessage: r.errorMessage,
    executedAt: r.executedAt.toISOString(),
  };
}

export class MemoryAutomationStore implements AutomationStore {
  private readonly rules = new Map<string, AutomationRuleDto[]>();
  private readonly runs = new Map<string, AutomationRunDto[]>();

  async listRules(workspaceId: string, trigger?: AutomationTrigger): Promise<AutomationRuleDto[]> {
    const list = this.rules.get(workspaceId) ?? [];
    return list.filter(r => (!trigger ? true : r.trigger === trigger)).map(r => ({ ...r }));
  }

  async getRule(workspaceId: string, id: string): Promise<AutomationRuleDto | null> {
    const list = this.rules.get(workspaceId) ?? [];
    const found = list.find(r => r.id === id);
    return found ? { ...found } : null;
  }

  async createRule(workspaceId: string, data: CreateAutomationRuleInput): Promise<AutomationRuleDto> {
    const list = this.rules.get(workspaceId) ?? [];
    const now = new Date().toISOString();
    const created: AutomationRuleDto = {
      id: randomUUID(),
      name: data.name,
      description: data.description ?? '',
      trigger: data.trigger,
      conditionLogic: data.conditionLogic ?? 'all',
      conditions: [...(data.conditions ?? [])],
      actions: [...data.actions],
      isActive: data.isActive ?? true,
      runCount: 0,
      lastRunAt: null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    };
    list.unshift(created);
    this.rules.set(workspaceId, list);
    return { ...created };
  }

  async updateRule(workspaceId: string, id: string, patch: UpdateAutomationRuleInput): Promise<AutomationRuleDto | null> {
    const list = this.rules.get(workspaceId) ?? [];
    const item = list.find(r => r.id === id);
    if (!item) return null;
    if (patch.name !== undefined) item.name = patch.name;
    if (patch.description !== undefined) item.description = patch.description;
    if (patch.trigger !== undefined) item.trigger = patch.trigger;
    if (patch.conditionLogic !== undefined) item.conditionLogic = patch.conditionLogic;
    if (patch.conditions !== undefined) item.conditions = [...patch.conditions];
    if (patch.actions !== undefined) item.actions = [...patch.actions];
    if (patch.isActive !== undefined) item.isActive = patch.isActive;
    item.updatedAt = new Date().toISOString();
    return { ...item };
  }

  async deleteRule(workspaceId: string, id: string): Promise<boolean> {
    const list = this.rules.get(workspaceId) ?? [];
    const idx = list.findIndex(r => r.id === id);
    if (idx < 0) return false;
    list.splice(idx, 1);
    return true;
  }

  async recordRun(
    workspaceId: string,
    input: {
      ruleId: string;
      ruleName: string;
      trigger: AutomationTrigger;
      status: 'succeeded' | 'failed' | 'skipped';
      actionsExecuted: number;
      payloadSummary: Record<string, unknown>;
      errorMessage?: string | null;
    },
  ): Promise<AutomationRunDto> {
    const now = new Date().toISOString();
    const run: AutomationRunDto = {
      id: randomUUID(),
      ruleId: input.ruleId,
      ruleName: input.ruleName,
      trigger: input.trigger,
      status: input.status,
      actionsExecuted: input.actionsExecuted,
      payloadSummary: input.payloadSummary,
      errorMessage: input.errorMessage ?? null,
      executedAt: now,
    };
    const runs = this.runs.get(workspaceId) ?? [];
    runs.unshift(run);
    if (runs.length > 500) runs.length = 500;
    this.runs.set(workspaceId, runs);

    const rule = (this.rules.get(workspaceId) ?? []).find(r => r.id === input.ruleId);
    if (rule) {
      if (input.status !== 'skipped') rule.runCount += 1;
      rule.lastRunAt = now;
      rule.lastError = input.errorMessage ?? null;
    }
    return run;
  }

  async listRuns(workspaceId: string, filter?: { ruleId?: string; limit?: number }): Promise<AutomationRunDto[]> {
    const runs = this.runs.get(workspaceId) ?? [];
    const filtered = filter?.ruleId ? runs.filter(r => r.ruleId === filter.ruleId) : runs;
    return filtered.slice(0, filter?.limit ?? 100);
  }
}

export class DrizzleAutomationStore implements AutomationStore {
  constructor(private readonly db: DbClient) {}

  async listRules(workspaceId: string, trigger?: AutomationTrigger): Promise<AutomationRuleDto[]> {
    const conds = [eq(automationRules.workspaceId, workspaceId)];
    if (trigger) conds.push(eq(automationRules.trigger, trigger));
    const rows = await this.db
      .select()
      .from(automationRules)
      .where(and(...conds))
      .orderBy(desc(automationRules.updatedAt));
    return rows.map(mapRuleRow);
  }

  async getRule(workspaceId: string, id: string): Promise<AutomationRuleDto | null> {
    const [row] = await this.db
      .select()
      .from(automationRules)
      .where(and(eq(automationRules.workspaceId, workspaceId), eq(automationRules.id, id)))
      .limit(1);
    return row ? mapRuleRow(row) : null;
  }

  async createRule(workspaceId: string, data: CreateAutomationRuleInput): Promise<AutomationRuleDto> {
    const [row] = await this.db
      .insert(automationRules)
      .values({
        workspaceId,
        name: data.name,
        description: data.description ?? '',
        trigger: data.trigger,
        conditionLogic: data.conditionLogic ?? 'all',
        conditionsJson: data.conditions ?? [],
        actionsJson: data.actions,
        isActive: data.isActive ?? true,
      })
      .returning();
    return mapRuleRow(row!);
  }

  async updateRule(workspaceId: string, id: string, patch: UpdateAutomationRuleInput): Promise<AutomationRuleDto | null> {
    const setObj: Record<string, unknown> = { updatedAt: new Date() };
    if (patch.name !== undefined) setObj.name = patch.name;
    if (patch.description !== undefined) setObj.description = patch.description;
    if (patch.trigger !== undefined) setObj.trigger = patch.trigger;
    if (patch.conditionLogic !== undefined) setObj.conditionLogic = patch.conditionLogic;
    if (patch.conditions !== undefined) setObj.conditionsJson = patch.conditions;
    if (patch.actions !== undefined) setObj.actionsJson = patch.actions;
    if (patch.isActive !== undefined) setObj.isActive = patch.isActive;
    const [row] = await this.db
      .update(automationRules)
      .set(setObj)
      .where(and(eq(automationRules.workspaceId, workspaceId), eq(automationRules.id, id)))
      .returning();
    return row ? mapRuleRow(row) : null;
  }

  async deleteRule(workspaceId: string, id: string): Promise<boolean> {
    const deleted = await this.db
      .delete(automationRules)
      .where(and(eq(automationRules.workspaceId, workspaceId), eq(automationRules.id, id)))
      .returning({ id: automationRules.id });
    return deleted.length > 0;
  }

  async recordRun(
    workspaceId: string,
    input: {
      ruleId: string;
      ruleName: string;
      trigger: AutomationTrigger;
      status: 'succeeded' | 'failed' | 'skipped';
      actionsExecuted: number;
      payloadSummary: Record<string, unknown>;
      errorMessage?: string | null;
    },
  ): Promise<AutomationRunDto> {
    const now = new Date();
    const [row] = await this.db
      .insert(automationRuns)
      .values({
        workspaceId,
        ruleId: input.ruleId,
        ruleName: input.ruleName,
        trigger: input.trigger,
        status: input.status,
        actionsExecuted: input.actionsExecuted,
        payloadSummaryJson: input.payloadSummary,
        errorMessage: input.errorMessage ?? null,
        executedAt: now,
      })
      .returning();

    const [existingRule] = await this.db
      .select({ id: automationRules.id, runCount: automationRules.runCount })
      .from(automationRules)
      .where(eq(automationRules.id, input.ruleId))
      .limit(1);
    if (existingRule) {
      await this.db
        .update(automationRules)
        .set({
          runCount: input.status !== 'skipped' ? existingRule.runCount + 1 : existingRule.runCount,
          lastRunAt: now,
          lastError: input.errorMessage ?? null,
        })
        .where(eq(automationRules.id, existingRule.id));
    }
    return mapRunRow(row!);
  }

  async listRuns(workspaceId: string, filter?: { ruleId?: string; limit?: number }): Promise<AutomationRunDto[]> {
    const conds = [eq(automationRuns.workspaceId, workspaceId)];
    if (filter?.ruleId) conds.push(eq(automationRuns.ruleId, filter.ruleId));
    const rows = await this.db
      .select()
      .from(automationRuns)
      .where(and(...conds))
      .orderBy(desc(automationRuns.executedAt))
      .limit(Math.min(500, Math.max(1, filter?.limit ?? 100)));
    return rows.map(mapRunRow);
  }
}

/** Supports both camelCase and snake_case token aliases (e.g. {{ticketNumber}} or {{ticket_number}}) */
function normalizePayloadTokens(payload: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...payload };
  for (const [k, v] of Object.entries(payload)) {
    const camel = k.replace(/_([a-z])/g, (_, ch: string) => ch.toUpperCase());
    const snake = k.replace(/([A-Z])/g, m => `_${m.toLowerCase()}`);
    if (!(camel in out)) out[camel] = v;
    if (!(snake in out)) out[snake] = v;
  }
  return out;
}

function interpolateTemplate(template: string, payload: Record<string, unknown>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_m, key: string) => {
    const val = key.split('.').reduce<unknown>((cur, seg) => (cur && typeof cur === 'object' ? (cur as Record<string, unknown>)[seg] : undefined), payload);
    return val === undefined || val === null ? '' : String(val);
  });
}

export class AutomationService {
  constructor(
    private readonly store: AutomationStore,
    private readonly deps: {
      pmStore: PmStore;
      helpdeskStore?: HelpdeskStore;
      notificationService?: NotificationService;
      webhookDispatcher?: WebhookDispatcher;
    },
  ) {}

  listPresets() {
    return AUTOMATION_PRESETS;
  }

  listRules(workspaceId: string, trigger?: AutomationTrigger) {
    return this.store.listRules(workspaceId, trigger);
  }

  getRule(workspaceId: string, id: string) {
    return this.store.getRule(workspaceId, id);
  }

  createRule(workspaceId: string, data: CreateAutomationRuleInput) {
    return this.store.createRule(workspaceId, data);
  }

  updateRule(workspaceId: string, id: string, patch: UpdateAutomationRuleInput) {
    return this.store.updateRule(workspaceId, id, patch);
  }

  deleteRule(workspaceId: string, id: string) {
    return this.store.deleteRule(workspaceId, id);
  }

  listRuns(workspaceId: string, filter?: { ruleId?: string; limit?: number }) {
    return this.store.listRuns(workspaceId, filter);
  }

  async dispatch(workspaceId: string, trigger: string, rawPayload: Record<string, unknown>): Promise<AutomationRunDto[]> {
    const rules = await this.store.listRules(workspaceId, trigger as AutomationTrigger);
    const active = rules.filter(r => r.isActive);
    if (active.length === 0) return [];
    const payload = normalizePayloadTokens(rawPayload);
    const results: AutomationRunDto[] = [];
    for (const rule of active) {
      results.push(await this.executeRule(workspaceId, rule, payload, false));
    }
    return results;
  }

  async testRule(
    workspaceId: string,
    ruleId: string,
    samplePayload: Record<string, unknown> = {},
    opts?: { evaluateConditions?: boolean },
  ): Promise<{ run: AutomationRunDto; conditionEvaluation: { matched: boolean; results: ConditionEvaluationDetail[] } } | null> {
    const rule = await this.store.getRule(workspaceId, ruleId);
    if (!rule) return null;
    const payload = normalizePayloadTokens({
      customerName: 'Acme Corp',
      ticketNumber: 'TKT-2026-0001',
      subject: 'Sample Test Event',
      title: 'Sample Automation Test',
      priority: 'urgent',
      amountMinor: 150000,
      amountFormatted: 'NGN 1,500.00',
      invoiceNumber: 'INV-2026-0001',
      proposalNumber: 'PRP-2026-0001',
      slaTierName: 'Enterprise 24×7 Mission-Critical',
      vendor: 'Cloud Provider',
      name: 'Ada Lovelace',
      company: 'Analytical Engines Ltd',
      ...getSamplePayloadForTrigger(rule.trigger),
      ...samplePayload,
    });
    const conditionEvaluation = evaluateAutomationConditionsDetailed(rule.conditions, payload, rule.conditionLogic);
    const run = await this.executeRule(workspaceId, rule, payload, !opts?.evaluateConditions);
    return { run, conditionEvaluation };
  }

  private async executeRule(
    workspaceId: string,
    rule: AutomationRuleDto,
    payload: Record<string, unknown>,
    forceRun: boolean,
  ): Promise<AutomationRunDto> {
    const summary: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(payload).slice(0, 12)) {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') summary[k] = v;
    }

    if (!forceRun && !evaluateAutomationConditions(rule.conditions, payload, rule.conditionLogic)) {
      return this.store.recordRun(workspaceId, {
        ruleId: rule.id,
        ruleName: rule.name,
        trigger: rule.trigger,
        status: 'skipped',
        actionsExecuted: 0,
        payloadSummary: summary,
      });
    }

    let executed = 0;
    try {
      for (const action of rule.actions) {
        await this.executeAction(workspaceId, rule, action, payload);
        executed += 1;
      }
      return this.store.recordRun(workspaceId, {
        ruleId: rule.id,
        ruleName: rule.name,
        trigger: rule.trigger,
        status: 'succeeded',
        actionsExecuted: executed,
        payloadSummary: summary,
      });
    } catch (err) {
      return this.store.recordRun(workspaceId, {
        ruleId: rule.id,
        ruleName: rule.name,
        trigger: rule.trigger,
        status: 'failed',
        actionsExecuted: executed,
        payloadSummary: summary,
        errorMessage: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async executeAction(
    workspaceId: string,
    rule: AutomationRuleDto,
    action: AutomationAction,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const cfg = action.config ?? {};

    switch (action.type) {
      case 'notify_staff': {
        const boot = await this.deps.pmStore.getBootstrap(workspaceId, '').catch(() => null);
        if (!boot) return;
        const roleKeys = Array.isArray(cfg.roleKeys) ? cfg.roleKeys.map(String) : ['owner', 'admin'];
        const title = interpolateTemplate(String(cfg.title || `Automation: ${rule.name}`), payload);
        const body = interpolateTemplate(String(cfg.body || `Triggered by ${rule.trigger}`), payload);
        const recipients = boot.members.filter(m => m.status === 'active' && (roleKeys.length === 0 || roleKeys.includes(m.role.key)));
        for (const member of recipients) {
          await this.deps.pmStore.createNotification({
            workspaceId,
            recipientId: member.id,
            kind: 'automation',
            title,
            body,
            entityType: rule.trigger.split('.')[0] ?? 'automation',
            entityId: typeof payload.id === 'string' ? payload.id : null,
          });
        }
        return;
      }

      case 'send_email': {
        if (!this.deps.notificationService) return;
        const to = interpolateTemplate(String(cfg.to || payload.email || payload.contactEmail || ''), payload).trim();
        if (!to || !to.includes('@')) return;
        const subject = interpolateTemplate(String(cfg.subject || `Notification: ${rule.name}`), payload);
        const body = interpolateTemplate(String(cfg.body || `Automated update for ${rule.trigger}.`), payload);
        await this.deps.notificationService.sendTransactionalEmail(workspaceId, {
          eventType: 'custom',
          to,
          subject,
          html: `<p style="margin:0 0 12px;">${body.replace(/\n/g, '<br />')}</p>`,
          text: body,
        });
        return;
      }

      case 'send_whatsapp': {
        if (!this.deps.notificationService) return;
        const toPhone = interpolateTemplate(String(cfg.toPhone || payload.phone || ''), payload).trim();
        if (!toPhone) return;
        const message = interpolateTemplate(String(cfg.message || `${rule.name} triggered.`), payload);
        await this.deps.notificationService.dispatch({
          workspaceId,
          eventType: 'custom',
          channels: ['whatsapp'],
          recipientPhone: toPhone,
          customMessage: message,
          variables: {
            document_number: String(payload.invoiceNumber || payload.ticketNumber || ''),
            document_title: rule.name,
            public_url: String(payload.publicUrl || ''),
          },
        });
        return;
      }

      case 'create_task': {
        const boot = await this.deps.pmStore.getBootstrap(workspaceId, '').catch(() => null);
        if (!boot) return;
        const targetProjectId =
          (typeof cfg.projectId === 'string' && cfg.projectId) ||
          (typeof payload.projectId === 'string' && payload.projectId) ||
          boot.projects.find(p => !p.isArchived)?.id;
        const actorId = boot.members[0]?.id;
        if (!targetProjectId || !actorId) return;
        const dueInDays = Number(cfg.dueInDays ?? 0);
        const dueDate =
          Number.isFinite(dueInDays) && dueInDays > 0
            ? new Date(Date.now() + dueInDays * 86_400_000).toISOString().slice(0, 10)
            : null;
        await this.deps.pmStore.createTask(workspaceId, actorId, {
          projectId: targetProjectId,
          title: interpolateTemplate(String(cfg.title || `Follow-up: ${rule.name}`), payload),
          description: interpolateTemplate(String(cfg.description || `Auto-created by automation "${rule.name}".`), payload),
          status: 'todo',
          priority: (['low', 'medium', 'high', 'urgent'].includes(String(cfg.priority)) ? String(cfg.priority) : 'medium') as
            | 'low'
            | 'medium'
            | 'high'
            | 'urgent',
          assigneeId: typeof cfg.assigneeId === 'string' && cfg.assigneeId ? cfg.assigneeId : null,
          dueDate,
          labels: ['automation'],
        });
        return;
      }

      case 'update_ticket': {
        if (!this.deps.helpdeskStore) return;
        const ticketId = String(payload.ticketId || payload.ticket_id || '');
        if (!ticketId) return;
        const patch: { status?: PortalTicketStatus; priority?: PortalTicketPriority; assignedToId?: string | null } = {};
        if (typeof cfg.status === 'string' && cfg.status) patch.status = cfg.status as PortalTicketStatus;
        if (typeof cfg.priority === 'string' && cfg.priority) patch.priority = cfg.priority as PortalTicketPriority;
        if (typeof cfg.assignedToId === 'string' && cfg.assignedToId) patch.assignedToId = cfg.assignedToId;
        await this.deps.helpdeskStore.updateTicket(workspaceId, ticketId, patch);
        return;
      }

      case 'trigger_webhook': {
        if (!this.deps.webhookDispatcher) return;
        const eventType = (typeof cfg.eventType === 'string' && cfg.eventType ? cfg.eventType : rule.trigger) as WebhookEventType;
        await this.deps.webhookDispatcher.emit(workspaceId, eventType, {
          __fromAutomation: true,
          automationRuleId: rule.id,
          automationRuleName: rule.name,
          ...payload,
        });
        return;
      }
    }
  }
}

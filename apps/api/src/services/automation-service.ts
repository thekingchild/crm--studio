import type { WorkflowExecutions } from './workflow-executions.js';
import { z } from 'zod';
import { sanitizeHtml, escapeHtmlText } from '../lib/sanitize.js';
import { randomUUID } from 'node:crypto';
import { and, automationRules, automationRuns, sql, desc, eq, type AutomationRuleRecord, type AutomationRunRecord, type DbClient } from '@crm-studio/db';
import {
  AUTOMATION_PRESETS,
  takesBranch,
  type Workflow,
  type WorkflowChange,
  type SimulationResult,
  workflowSchema,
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
  timing?: Workflow['timing'];
}

export type UpdateAutomationRuleInput = Partial<CreateAutomationRuleInput>;

export class WorkflowConflict extends Error {}

function transition(current: AutomationRuleDto, change: WorkflowChange | UpdateAutomationRuleInput, publisherId?: string): AutomationRuleDto {
  const next = structuredClone(current);
  next.updatedAt = new Date().toISOString();
  next.revision++;
  let publish: Workflow;
  if ('action' in change) {
    if (change.revision !== current.revision) throw new WorkflowConflict('Workflow changed. Reload before editing.');
    switch (change.action) {
      case 'draft':
        next.draft = structuredClone(change.workflow);
        if (!current.version) Object.assign(next, next.draft);
        return next;
      case 'discard':
        if (!current.version) throw new WorkflowConflict('Delete this unpublished workflow to discard it.');
        next.draft = null;
        return next;
      case 'publish':
        if (!current.draft) throw new WorkflowConflict('Save a draft before publishing.');
        publish = current.draft;
        if (!current.version) next.isActive = true;
        next.draft = null;
        break;
      case 'rollback': {
        const prior = current.history.find(entry => entry.version === change.version);
        if (!prior) throw new WorkflowConflict('Version unavailable.');
        publish = prior.workflow;
        break;
      }
    }
  } else {
    if (!current.version) throw new WorkflowConflict('Publish the draft first.');
    const { isActive, ...definition } = change;
    if (isActive !== undefined) next.isActive = isActive;
    if (!Object.keys(definition).length) return next;
    publish = workflowSchema.parse({ ...current, ...definition });
  }
  if (current.version) next.history.push({ version: current.version, publishedAt: current.publishedAt!, workflow: workflowSchema.parse(current) });
  if (publish.timing && !publisherId) throw new WorkflowConflict('Publish timed workflows from a staff session.');
  Object.assign(next, structuredClone(publish));
  next.timing = publish.timing ?? null;
  next.publisherId = publisherId ?? null;
  next.publishedAt = next.updatedAt;
  next.version++;
  return next;
}

export interface AutomationStore {
  listRules(workspaceId: string, trigger?: AutomationTrigger): Promise<AutomationRuleDto[]>;
  getRule(workspaceId: string, id: string): Promise<AutomationRuleDto | null>;
  createRule(workspaceId: string, data: CreateAutomationRuleInput, draftOnly?: boolean): Promise<AutomationRuleDto>;
  updateRule(workspaceId: string, id: string, patch: UpdateAutomationRuleInput | WorkflowChange, publisherId?: string): Promise<AutomationRuleDto | null>;
  deleteRule(workspaceId: string, id: string): Promise<boolean>;
  recordRun(
    workspaceId: string,
    input: {
      ruleId: string;
      ruleName: string;
      ruleVersion: number;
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
    version: r.version,
    revision: r.revision,
    draft: r.draftJson,
    timing: r.timing,
    publisherId: r.publisherId,
    history: r.historyJson,
    publishedAt: r.version ? (r.publishedAt ?? r.updatedAt).toISOString() : null,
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
    ruleVersion: r.ruleVersion,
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
    return list.filter(r => (!trigger ? true : r.trigger === trigger)).map(r => structuredClone(r));
  }

  async getRule(workspaceId: string, id: string): Promise<AutomationRuleDto | null> {
    const list = this.rules.get(workspaceId) ?? [];
    const found = list.find(r => r.id === id);
    return found ? structuredClone(found) : null;
  }

  async createRule(workspaceId: string, data: CreateAutomationRuleInput, draftOnly = false): Promise<AutomationRuleDto> {
    const list = this.rules.get(workspaceId) ?? [];
    const now = new Date().toISOString();
    const created: AutomationRuleDto = {
      id: randomUUID(),
      name: data.name,
      timing: data.timing,
      description: data.description ?? '',
      trigger: data.trigger,
      conditionLogic: data.conditionLogic ?? 'all',
      conditions: [...(data.conditions ?? [])],
      actions: [...data.actions],
      isActive: draftOnly ? false : (data.isActive ?? true),
      version: draftOnly ? 0 : 1,
      revision: 0,
      draft: draftOnly ? workflowSchema.parse(data) : null,
      history: [],
      publishedAt: draftOnly ? null : now,
      runCount: 0,
      lastRunAt: null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    };
    list.unshift(structuredClone(created));
    this.rules.set(workspaceId, list);
    return { ...created };
  }

  async updateRule(
    workspaceId: string,
    id: string,
    patch: UpdateAutomationRuleInput | WorkflowChange,
    publisherId?: string,
  ): Promise<AutomationRuleDto | null> {
    const list = this.rules.get(workspaceId) ?? [];
    const index = list.findIndex(r => r.id === id);
    if (index < 0) return null;
    list[index] = transition(list[index]!, patch, publisherId);
    return structuredClone(list[index]!);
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
      ruleVersion: number;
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
      ruleVersion: input.ruleVersion,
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

  async createRule(workspaceId: string, data: CreateAutomationRuleInput, draftOnly = false): Promise<AutomationRuleDto> {
    const [row] = await this.db
      .insert(automationRules)
      .values({
        workspaceId,
        name: data.name,
        timing: data.timing,
        description: data.description ?? '',
        trigger: data.trigger,
        conditionLogic: data.conditionLogic ?? 'all',
        conditionsJson: data.conditions ?? [],
        actionsJson: data.actions,
        isActive: draftOnly ? false : (data.isActive ?? true),
        version: draftOnly ? 0 : 1,
        draftJson: draftOnly ? workflowSchema.parse(data) : null,
        publishedAt: draftOnly ? null : new Date(),
      })
      .returning();
    return mapRuleRow(row!);
  }

  async updateRule(
    workspaceId: string,
    id: string,
    patch: UpdateAutomationRuleInput | WorkflowChange,
    publisherId?: string,
  ): Promise<AutomationRuleDto | null> {
    const current = await this.getRule(workspaceId, id);
    if (!current) return null;
    const next = transition(current, patch, publisherId);
    const [row] = await this.db
      .update(automationRules)
      .set({
        name: next.name,
        timing: next.timing,
        publisherId: next.publisherId,
        description: next.description,
        trigger: next.trigger,
        conditionLogic: next.conditionLogic,
        conditionsJson: next.conditions,
        actionsJson: next.actions,
        isActive: next.isActive,
        version: next.version,
        revision: next.revision,
        draftJson: next.draft,
        historyJson: next.history,
        publishedAt: next.publishedAt ? new Date(next.publishedAt) : null,
        updatedAt: new Date(next.updatedAt),
      })
      .where(and(eq(automationRules.workspaceId, workspaceId), eq(automationRules.id, id), eq(automationRules.revision, current.revision)))
      .returning();
    if (!row) throw new WorkflowConflict('Workflow changed. Reload before editing.');
    return mapRuleRow(row);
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
      ruleVersion: number;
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
        ruleVersion: input.ruleVersion,
        trigger: input.trigger,
        status: input.status,
        actionsExecuted: input.actionsExecuted,
        payloadSummaryJson: input.payloadSummary,
        errorMessage: input.errorMessage ?? null,
        executedAt: now,
      })
      .returning();

    await this.db
      .update(automationRules)
      .set({
        runCount: sql`${automationRules.runCount} + ${input.status === 'skipped' ? 0 : 1}`,
        lastRunAt: now,
        lastError: input.errorMessage ?? null,
      })
      .where(and(eq(automationRules.workspaceId, workspaceId), eq(automationRules.id, input.ruleId)));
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
export function normalizePayloadTokens(payload: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...payload };
  for (const [k, v] of Object.entries(payload)) {
    const camel = k.replace(/_([a-z])/g, (_, ch: string) => ch.toUpperCase());
    const snake = k.replace(/([A-Z])/g, m => `_${m.toLowerCase()}`);
    if (!(camel in out)) out[camel] = v;
    if (!(snake in out)) out[snake] = v;
  }
  return out;
}

function interpolateTemplate(template: string, payload: Record<string, unknown>, html = false): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_m, key: string) => {
    const val = key
      .split('.')
      .reduce<unknown>((cur, seg) => (cur && typeof cur === 'object' && Object.hasOwn(cur, seg) ? (cur as Record<string, unknown>)[seg] : undefined), payload);
    return val === undefined || val === null ? '' : html ? escapeHtmlText(String(val)) : String(val);
  });
}

export class AutomationService {
  flows?: WorkflowExecutions;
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

  createRule(workspaceId: string, data: CreateAutomationRuleInput, draftOnly = false) {
    return this.store.createRule(workspaceId, data, draftOnly);
  }

  updateRule(workspaceId: string, id: string, patch: UpdateAutomationRuleInput | WorkflowChange, publisherId?: string) {
    return this.store.updateRule(workspaceId, id, patch, publisherId);
  }

  deleteRule(workspaceId: string, id: string) {
    return this.store.deleteRule(workspaceId, id);
  }

  listRuns(workspaceId: string, filter?: { ruleId?: string; limit?: number }) {
    return this.store.listRuns(workspaceId, filter);
  }

  async dispatch(workspaceId: string, trigger: string, rawPayload: Record<string, unknown>): Promise<AutomationRunDto[]> {
    const rules = await this.store.listRules(workspaceId, trigger as AutomationTrigger);
    const active = rules.filter(r => r.version && r.isActive);
    if (active.length === 0) return [];
    const payload = normalizePayloadTokens(rawPayload);
    const results: AutomationRunDto[] = [];
    for (const rule of active) {
      if (rule.timing) {
        if (!rule.timing.recurringAt) await this.flows?.start(workspaceId, rule, payload);
      } else results.push(await this.executeRule(workspaceId, rule, payload, false));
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
    if (!rule?.version || rule.timing) return null;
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

  async executeRule(workspaceId: string, rule: AutomationRuleDto, payload: Record<string, unknown>, forceRun: boolean): Promise<AutomationRunDto> {
    const summary: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(payload).slice(0, 12)) {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') summary[k] = v;
    }

    if (!forceRun && !evaluateAutomationConditions(rule.conditions, payload, rule.conditionLogic)) {
      return this.store.recordRun(workspaceId, {
        ruleId: rule.id,
        ruleName: rule.name,
        ruleVersion: rule.version,
        trigger: rule.trigger,
        status: 'skipped',
        actionsExecuted: 0,
        payloadSummary: summary,
      });
    }

    let executed = 0;
    try {
      for (const action of rule.actions) {
        const plan = await this.prepareAction(workspaceId, rule, action, payload);
        if (action.type === 'send_email' && plan.skip) throw new Error(plan.skip);
        await plan.execute?.();
        executed += 1;
      }
      return this.store.recordRun(workspaceId, {
        ruleId: rule.id,
        ruleName: rule.name,
        ruleVersion: rule.version,
        trigger: rule.trigger,
        status: 'succeeded',
        actionsExecuted: executed,
        payloadSummary: summary,
      });
    } catch (err) {
      return this.store.recordRun(workspaceId, {
        ruleId: rule.id,
        ruleName: rule.name,
        ruleVersion: rule.version,
        trigger: rule.trigger,
        status: 'failed',
        actionsExecuted: executed,
        payloadSummary: summary,
        errorMessage: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async simulate(workspaceId: string, workflow: Workflow, sample: Record<string, unknown>): Promise<SimulationResult> {
    const payload = normalizePayloadTokens(sample);
    const evaluation = evaluateAutomationConditionsDetailed(workflow.conditions, payload, workflow.conditionLogic);
    const actions: SimulationResult['actions'] = [];
    for (const action of workflow.actions) {
      const plan = await this.prepareAction(workspaceId, workflow, action, payload);
      if (action.type === 'trigger_webhook' && this.deps.webhookDispatcher) {
        plan.recipients = await this.deps.webhookDispatcher.previewRecipients(workspaceId, plan.preview.eventType as WebhookEventType);
        if (!plan.recipients.length) plan.skip = 'No active webhook subscribers';
      }
      const { recipients, preview, skip } = plan;
      actions.push({
        type: action.type,
        recipients,
        preview: workflow.timing
          ? { ...preview, approval: action.approval, delayMinutes: action.delayMinutes ?? 0, branch: action.branch ?? 'match' }
          : preview,
        skip: takesBranch(action, evaluation.matched) ? skip : 'Conditions did not match',
      });
    }
    return { ...evaluation, actions };
  }

  // Only the live executor invokes these closures. Preview data never contains executable functions.
  async prepareAction(
    workspaceId: string,
    rule: Workflow & { id?: string; publisherId?: string | null },
    action: AutomationAction,
    payload: Record<string, unknown>,
  ): Promise<{
    recipients: string[];
    preview: Record<string, unknown>;
    skip?: string;
    execute?: () => Promise<unknown>;
  }> {
    const cfg = action.config ?? {};
    const render = (value: unknown) => interpolateTemplate(String(value), payload);
    const { pmStore, notificationService, helpdeskStore, webhookDispatcher } = this.deps;
    switch (action.type) {
      case 'notify_staff': {
        const boot = await pmStore.getBootstrap(workspaceId, '').catch(() => null);
        const roles = Array.isArray(cfg.roleKeys) ? cfg.roleKeys.map(String) : ['owner', 'admin'];
        const members = boot?.members.filter(m => m.status === 'active' && (!roles.length || roles.includes(m.role.key))) ?? [];
        const title = render(cfg.title || `Automation: ${rule.name}`);
        const body = render(cfg.body || `Triggered by ${rule.trigger}`);
        return {
          recipients: members.map(m => m.name + ' <' + m.email + '>'),
          preview: { title, body },
          skip: members.length ? undefined : 'No active recipients',
          execute: async () => {
            for (const member of members)
              await pmStore.createNotification({
                workspaceId,
                recipientId: member.id,
                kind: 'automation',
                title,
                body,
                entityType: rule.trigger.split('.')[0] ?? 'automation',
                entityId: typeof payload.id === 'string' ? payload.id : null,
              });
          },
        };
      }
      case 'send_email': {
        const deliveryId = rule.timing ? randomUUID() : undefined;
        const to = cfg.to ? render(cfg.to).trim() : String(payload.email || payload.contactEmail || '').trim();
        const subject = render(cfg.subject || `Notification: ${rule.name}`)
          .replace(/[\r\n]+/g, ' ')
          .slice(0, 300);
        const rich = typeof cfg.bodyHtml === 'string';
        const plain = render(cfg.body || `Automated update for ${rule.trigger}.`);
        const html = rich ? sanitizeHtml(interpolateTemplate(String(cfg.bodyHtml), payload, true)) : `<p>${escapeHtmlText(plain).replace(/\n/g, '<br />')}</p>`;
        const body = rich
          ? html
              .replace(/<[^>]*>/g, ' ')
              .replace(/\s+/g, ' ')
              .trim()
              .replaceAll('&lt;', '<')
              .replaceAll('&gt;', '>')
              .replaceAll('&quot;', '"')
              .replaceAll('&#39;', "'")
              .replaceAll('&amp;', '&')
          : plain;
        const ticket = rule.trigger.startsWith('ticket.') && typeof payload.ticketId === 'string';
        const response = ticket && payload.authorType === 'client' && payload.isInternal === false;
        const skip = !z.string().email().max(254).safeParse(to).success
          ? 'Missing or invalid recipient email'
          : !body.trim()
            ? 'Empty email body'
            : !notificationService
              ? 'Email unavailable'
              : undefined;
        return {
          recipients: to ? [to] : [],
          preview: { subject, body, ...(rich ? { html } : {}) },
          skip,
          execute: skip
            ? undefined
            : async () => {
                let replyToOverride: string | undefined;
                if (response && helpdeskStore) {
                  const dept = (await helpdeskStore.listDepartments(workspaceId)).find(d => d.name === payload.department);
                  replyToOverride = dept?.replyToEmail || dept?.email || (await helpdeskStore.getEmailPipingConfig(workspaceId))?.inboundAddress || undefined;
                }
                return notificationService!.sendTransactionalEmail(workspaceId, {
                  eventType: 'custom',
                  enforcePolicy: true,
                  to,
                  deliveryId,
                  subject: deliveryId ? subject + ' [crm:' + deliveryId + ']' : subject,
                  ...(rule.timing ? { inline: true } : {}),
                  ...(rule.timing || ticket
                    ? {
                        contactId: typeof payload.contactId === 'string' ? payload.contactId : null,
                        customerId: typeof payload.customerId === 'string' ? payload.customerId : null,
                        documentType: ticket ? 'ticket' : null,
                        documentId: ticket ? String(payload.ticketId) : null,
                      }
                    : {}),
                  ...(response
                    ? {
                        autoReply: true,
                        replyToOverride,
                        inReplyTo: typeof payload.emailMessageId === 'string' && !/[\r\n]/.test(payload.emailMessageId) ? payload.emailMessageId : undefined,
                      }
                    : {}),
                  html,
                  text: body,
                });
              },
        };
      }
      case 'send_whatsapp': {
        const phone = render(cfg.toPhone || payload.phone || '').trim();
        const message = render(cfg.message || `${rule.name} triggered.`);
        const skip = !phone ? 'Missing recipient phone' : !notificationService ? 'WhatsApp unavailable' : undefined;
        return {
          recipients: phone ? [phone] : [],
          preview: { message },
          skip,
          execute: skip
            ? undefined
            : () =>
                notificationService!.dispatch({
                  workspaceId,
                  eventType: 'custom',
                  channels: ['whatsapp'],
                  recipientPhone: phone,
                  ...(rule.timing ? { inline: true, contactId: String(payload.contactId), customerId: String(payload.customerId) } : {}),
                  customMessage: message,
                  variables: {
                    document_number: String(payload.invoiceNumber || payload.ticketNumber || ''),
                    document_title: rule.name,
                    public_url: String(payload.publicUrl || ''),
                  },
                }),
        };
      }
      case 'create_task': {
        const boot = await pmStore.getBootstrap(workspaceId, '').catch(() => null);
        const projectId =
          (typeof cfg.projectId === 'string' && cfg.projectId) ||
          (typeof payload.projectId === 'string' && payload.projectId) ||
          boot?.projects.find(p => !p.isArchived)?.id;
        const actorId = rule.timing ? rule.publisherId : boot?.members[0]?.id;
        const days = Number(cfg.dueInDays ?? 0);
        const assigneeId = typeof cfg.assigneeId === 'string' && cfg.assigneeId ? cfg.assigneeId : null;
        const task = {
          title: render(cfg.title || `Follow-up: ${rule.name}`),
          description: render(cfg.description || `Auto-created by automation "${rule.name}".`),
          status: 'todo' as const,
          priority: (['low', 'medium', 'high', 'urgent'].includes(String(cfg.priority)) ? String(cfg.priority) : 'medium') as
            'low' | 'medium' | 'high' | 'urgent',
          assigneeId,
          dueDate: Number.isFinite(days) && days > 0 ? new Date(Date.now() + days * 86400000).toISOString().slice(0, 10) : null,
          labels: ['automation'],
        };
        return {
          recipients: assigneeId ? [boot?.members.find(m => m.id === assigneeId)?.name ?? assigneeId] : [],
          preview: { projectId, ...task },
          skip: projectId && actorId ? undefined : 'No project or actor',
          execute: projectId && actorId ? () => pmStore.createTask(workspaceId, actorId, { projectId, ...task }) : undefined,
        };
      }
      case 'update_ticket': {
        const ticketId = String(payload.ticketId || payload.ticket_id || '');
        const patch: { status?: PortalTicketStatus; priority?: PortalTicketPriority; assignedToId?: string | null } = {};
        if (typeof cfg.status === 'string' && cfg.status) patch.status = cfg.status as PortalTicketStatus;
        if (typeof cfg.priority === 'string' && cfg.priority) patch.priority = cfg.priority as PortalTicketPriority;
        if (typeof cfg.assignedToId === 'string' && cfg.assignedToId) patch.assignedToId = cfg.assignedToId;
        return {
          recipients: patch.assignedToId ? [patch.assignedToId] : [],
          preview: { ticketId, ...patch },
          skip: helpdeskStore && ticketId ? undefined : 'Missing ticket or helpdesk',
          execute: helpdeskStore && ticketId ? () => helpdeskStore.updateTicket(workspaceId, ticketId, patch) : undefined,
        };
      }
      case 'trigger_webhook': {
        const eventType = (typeof cfg.eventType === 'string' && cfg.eventType ? cfg.eventType : rule.trigger) as WebhookEventType;
        return {
          recipients: action.approval && webhookDispatcher ? await webhookDispatcher.previewRecipients(workspaceId, eventType) : [],
          preview: { eventType, payload },
          skip: webhookDispatcher ? undefined : 'Webhooks unavailable',
          execute: webhookDispatcher
            ? () =>
                webhookDispatcher.emit(workspaceId, eventType, { ...payload, __fromAutomation: true, automationRuleId: rule.id, automationRuleName: rule.name })
            : undefined,
        };
      }
    }
  }
}

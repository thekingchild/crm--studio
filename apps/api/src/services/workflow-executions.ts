import { createHash, randomUUID } from 'node:crypto';
import { can as allowed } from './sales-rules.js';
import type { ReviewPolicy, ReviewPolicyInput, WorkflowDecision } from '@crm-studio/shared';
import {
  workflowReviewPolicies as policies,
  desc,
  and,
  eq,
  inArray,
  isNull,
  lte,
  mailReceipts,
  sql,
  workflowExecutions as table,
  type DbClient,
} from '@crm-studio/db';
import {
  evaluateAutomationConditions,
  hasPermission,
  takesBranch,
  workflowSchema,
  type AutomationAction,
  type AutomationRuleDto,
  type FlowExecution,
  type FlowProgress,
  type MailReceipt,
  type Permission,
  type WorkflowTiming,
} from '@crm-studio/shared';
import type { AuthService } from './auth-service.js';
import type { CrmStore } from './crm-store.js';
import type { HelpdeskStore } from './helpdesk-store.js';
import type { PmStore } from './pm-store.js';
import { normalizePayloadTokens, type AutomationStore } from './automation-service.js';

function stableHash(value: unknown) {
  const canonical = JSON.stringify(value, (_key, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map(k => [k, item[k]]),
        )
      : item,
  );
  return createHash('sha256').update(canonical).digest('hex');
}
interface ExecutionStore {
  policies(ws: string): Promise<ReviewPolicy[]>;
  insertPolicy(ws: string, policy: ReviewPolicy): Promise<boolean>;
  insert(ws: string, key: string, run: FlowExecution): Promise<boolean>;
  save(ws: string, run: FlowExecution): Promise<boolean>;
  list(ws: string, due?: Date, reviewerId?: string): Promise<FlowExecution[]>;
  get(ws: string, id: string): Promise<FlowExecution | undefined>;
  count(ws: string, rule: string, version: number): Promise<number>;
  replied(ws: string, ids: string[]): Promise<boolean>;
  pending(ws: string): Promise<MailReceipt[]>;
  acknowledge(ws: string, id: string): Promise<boolean>;
}
function wake(run: FlowExecution) {
  return run.state === 'approval' || run.state === 'waiting' || run.state === 'running' ? new Date(run.dueAt) : null;
}
export class DrizzleExecutionStore implements ExecutionStore {
  constructor(private db: DbClient) {}
  async policies(ws: string) {
    const rows = await this.db
      .selectDistinctOn([policies.policyId], { policy: policies.policy })
      .from(policies)
      .where(eq(policies.workspaceId, ws))
      .orderBy(policies.policyId, desc(policies.version));
    return rows.map(r => r.policy);
  }
  async insertPolicy(workspaceId: string, policy: ReviewPolicy) {
    return (
      (
        await this.db
          .insert(policies)
          .values({ workspaceId, policyId: policy.id, version: policy.version, policy })
          .onConflictDoNothing()
          .returning({ id: policies.id })
      ).length === 1
    );
  }
  async insert(workspaceId: string, identity: string, execution: FlowExecution) {
    const rows = await this.db
      .insert(table)
      .values({ workspaceId, identity, id: execution.id, execution, revision: 0, dueAt: wake(execution) })
      .onConflictDoNothing()
      .returning({ id: table.id });
    return rows.length === 1;
  }
  async save(ws: string, execution: FlowExecution) {
    const rows = await this.db
      .update(table)
      .set({ revision: execution.revision, execution, dueAt: wake(execution) })
      .where(and(eq(table.workspaceId, ws), eq(table.id, execution.id), eq(table.revision, execution.revision - 1)))
      .returning({ id: table.id });
    return rows.length === 1;
  }
  async list(ws: string, due?: Date, reviewerId?: string) {
    const rows = await this.db
      .select({ execution: table.execution })
      .from(table)
      .where(
        and(
          eq(table.workspaceId, ws),
          due ? lte(table.dueAt, due) : undefined,
          reviewerId ? sql`${table.execution}->>'state'='approval' and ${table.execution}->'reviews'->-1->'policy'->>'reviewerId'=${reviewerId}` : undefined,
        ),
      )
      .orderBy(due ? table.dueAt : sql`(${table.execution}->>'state'='approval') desc, ${table.execution}->>'startedAt' desc`)
      .limit(100);
    return rows.map(r => r.execution);
  }
  async get(ws: string, id: string) {
    const [row] = await this.db
      .select()
      .from(table)
      .where(and(eq(table.workspaceId, ws), eq(table.id, id)));
    return row?.execution;
  }
  async count(ws: string, rule: string, version: number) {
    const [row] = await this.db
      .select({ n: sql<number>`count(*)::int` })
      .from(table)
      .where(and(eq(table.workspaceId, ws), sql`${table.execution}->>'ruleId'=${rule} and ${table.execution}->>'version'=${String(version)}`));
    return row?.n ?? 0;
  }
  async replied(ws: string, ids: string[]) {
    const [match] = await this.db
      .select({ id: mailReceipts.id })
      .from(mailReceipts)
      .where(and(eq(mailReceipts.workspaceId, ws), eq(mailReceipts.event, 'email.reply'), inArray(mailReceipts.logId, ids)))
      .limit(1);
    return !!match;
  }
  pending(ws: string) {
    return this.db
      .select()
      .from(mailReceipts)
      .where(and(eq(mailReceipts.workspaceId, ws), isNull(mailReceipts.processedAt)))
      .orderBy(mailReceipts.receivedAt)
      .limit(100);
  }
  async acknowledge(ws: string, id: string) {
    const claimed = await this.db
      .update(mailReceipts)
      .set({ processedAt: new Date() })
      .where(and(eq(mailReceipts.workspaceId, ws), eq(mailReceipts.id, id), isNull(mailReceipts.processedAt)))
      .returning({ id: mailReceipts.id });
    return claimed.length === 1;
  }
}

export class MemoryExecutionStore implements ExecutionStore {
  private rows = new Map<string, Map<string, FlowExecution>>();
  private versions = new Map<string, ReviewPolicy[]>();
  async policies(ws: string) {
    return structuredClone([...new Map((this.versions.get(ws) ?? []).map(p => [p.id, p])).values()]);
  }
  async insertPolicy(ws: string, policy: ReviewPolicy) {
    const versions = this.versions.get(ws) ?? [];
    if (versions.some(p => p.id === policy.id && p.version === policy.version)) return false;
    this.versions.set(ws, [...versions, structuredClone(policy)]);
    return true;
  }
  private identities = new Set<string>();
  constructor(private mail: MailReceipt[] = []) {}
  async insert(ws: string, key: string, run: FlowExecution) {
    const identity = ws + ':' + key;
    if (this.identities.has(identity)) return false;
    const rows = this.rows.get(ws) ?? new Map<string, FlowExecution>();
    this.identities.add(identity);
    rows.set(run.id, structuredClone(run));
    this.rows.set(ws, rows);
    return true;
  }
  async save(ws: string, run: FlowExecution) {
    const rows = this.rows.get(ws);
    if (!rows || rows.get(run.id)?.revision !== run.revision - 1) return false;
    rows.set(run.id, structuredClone(run));
    return true;
  }
  async get(ws: string, id: string) {
    return structuredClone(this.rows.get(ws)?.get(id));
  }
  async list(ws: string, due?: Date, reviewerId?: string) {
    return structuredClone(
      [...(this.rows.get(ws)?.values() ?? [])]
        .filter(r => !reviewerId || (r.state === 'approval' && r.reviews?.at(-1)?.policy.reviewerId === reviewerId))
        .filter(r => !due || (wake(r) && new Date(r.dueAt) <= due))
        .sort((a, b) =>
          due ? a.dueAt.localeCompare(b.dueAt) : Number(b.state === 'approval') - Number(a.state === 'approval') || b.startedAt.localeCompare(a.startedAt),
        )
        .slice(0, 100),
    );
  }
  async count(ws: string, rule: string, version: number) {
    return [...(this.rows.get(ws)?.values() ?? [])].filter(r => r.ruleId === rule && r.version === version).length;
  }
  async replied(ws: string, ids: string[]) {
    return this.mail.some(r => r.workspaceId === ws && r.event === 'email.reply' && r.logId && ids.includes(r.logId));
  }
  async pending(ws: string) {
    return this.mail.filter(r => r.workspaceId === ws && !!r.ticketId && r.event.startsWith('ticket.')).slice(0, 100);
  }
  async acknowledge(ws: string, id: string) {
    const before = this.mail.length;
    this.mail = this.mail.filter(r => r.workspaceId !== ws || r.id !== id);
    return this.mail.length < before;
  }
}

// Match the actual local wall clock at each tick, including DST transitions. Use a local date key to fence repeated hours.
export function localWindow(now: Date, t: WorkflowTiming) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: t.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(now);
  const p = Object.fromEntries(parts.map(v => [v.type, v.value]));
  const day = p.year + '-' + p.month + '-' + p.day;
  const open = t.days.includes(new Date(day + 'T00:00:00Z').getUTCDay()) && !t.holidays.includes(day) && Number(p.hour) >= t.opens && Number(p.hour) < t.closes;
  return { day, open, time: p.hour + ':' + p.minute };
}
type Plan = { recipients: string[]; skip?: string; preview: Record<string, unknown>; execute?: () => Promise<unknown> };
interface Dependencies {
  immediate?: (ws: string, rule: AutomationRuleDto, payload: Record<string, unknown>) => Promise<unknown>;
  auth: Pick<AuthService, 'listMembers'>;
  crm: Pick<CrmStore, 'listInboxContacts'>;
  helpdesk: Pick<HelpdeskStore, 'getTicket'>;
  pm: Pick<PmStore, 'getBootstrap'>;
  plan(ws: string, run: FlowExecution, action: AutomationAction): Promise<Plan>;
}
function progress({
  reviewFingerprint: _fingerprint,
  emailDeliveries: _emailDeliveries,
  definition: _definition,
  publisherId: _publisher,
  payload: _payload,
  ...rest
}: FlowExecution): FlowProgress {
  return rest;
}
const grants: Partial<Record<AutomationAction['type'], Permission>> = {
  create_task: 'tasks:write',
  update_ticket: 'tickets:write',
  trigger_webhook: 'webhooks:manage',
  send_email: 'customers:read',
  send_whatsapp: 'customers:read',
};
export class WorkflowExecutions {
  constructor(
    private runs: ExecutionStore,
    private rules: AutomationStore,
    private deps: Dependencies,
  ) {}
  async list(ws: string, reviewerId?: string) {
    const runs = await this.runs.list(ws, undefined, reviewerId);
    return runs.map(run => (reviewerId ? { ...progress(run), reviews: run.reviews?.slice(-1) } : progress(run)));
  }
  async options(ws: string, showOwner = true) {
    const reviewers = (await this.deps.auth.listMembers(ws))
      .filter(m => showOwner || m.role.key !== 'owner')
      .filter(m => m.status === 'active' && (allowed(m, 'workspace:manage') || allowed(m, 'workflows:approve')))
      .map(({ id, name }) => ({ id, name }));
    return { reviewers, policies: await this.runs.policies(ws) };
  }
  async setPolicy(ws: string, actor: string, input: ReviewPolicyInput) {
    const { reviewers, policies } = await this.options(ws);
    if (!reviewers.some(m => m.id === actor) || !reviewers.some(m => m.id === input.reviewerId)) return null;
    if (input.id ? !policies.some(p => p.id === input.id && p.version === input.version) : input.version !== 0) return null;
    const row: ReviewPolicy = { ...input, id: input.id ?? randomUUID(), version: input.version + 1, authorId: actor, createdAt: new Date().toISOString() };
    return (await this.runs.insertPolicy(ws, row)) ? row : null;
  }
  async validPolicies(ws: string, publisher: string, actions: AutomationAction[]) {
    if (!actions.some(a => a.approval)) return true;
    const { reviewers, policies } = await this.options(ws);
    return actions.every(
      ({ approval: a }) =>
        !a || policies.some(p => p.id === a.policyId && p.version === a.version && p.reviewerId !== publisher && reviewers.some(m => m.id === p.reviewerId)),
    );
  }
  async decide(ws: string, id: string, actor: string, input: WorkflowDecision, now = new Date()) {
    const run = await this.runs.get(ws, id);
    const review = run?.reviews?.at(-1);
    if (!run || !review || run.state !== 'approval' || review.id !== input.requestId || review.decision || run.revision !== input.revision) return 409;
    if (actor !== review.policy.reviewerId || actor === run.publisherId || actor === run.payload.actorId) return 403;
    // Rebuild the proposed action with live permissions and target data. A decision never dispatches it inline.
    const saved = await this.advance(ws, run, now, { ...input, actor });
    return saved && review.decision === input.decision ? 200 : 409;
  }
  private finishStep(ws: string, run: FlowExecution, now: Date, skipped = false) {
    const index = run.path[run.cursor]!;
    if (!skipped) run.completed.push(run.id + ':' + index);
    delete run.reviewFingerprint;
    run.cursor++;
    const next = run.path[run.cursor];
    if (next === undefined) return this.save(ws, run, 'completed', skipped ? 'Rejected step skipped. End of workflow' : 'End of workflow');
    run.dueAt = new Date(now.getTime() + (run.definition.actions[next]?.delayMinutes ?? 0) * 60000).toISOString();
    return this.save(ws, run, 'waiting', skipped ? 'Rejected step skipped' : '');
  }
  async cancel(ws: string, id: string, revision: number) {
    const run = await this.runs.get(ws, id);
    if (!run || run.revision !== revision || !['approval', 'waiting', 'review', 'failed'].includes(run.state)) return false;
    return this.save(ws, run, 'cancelled', 'Closed by an operator');
  }
  private save(ws: string, run: FlowExecution, state: FlowExecution['state'], reason: string) {
    const pending = run.reviews?.at(-1);
    if (pending && !pending.decision && (state === 'cancelled' || state === 'failed')) {
      pending.decision = 'cancel';
      pending.decidedAt = new Date().toISOString();
      pending.comment = reason;
    }
    run.state = state;
    run.reason = reason;
    run.revision++;
    return this.runs.save(ws, run);
  }
  async start(ws: string, rule: AutomationRuleDto, payload: Record<string, unknown>, now = new Date(), identity?: string) {
    if (!rule.isActive || !rule.version || !rule.timing || !rule.publisherId) return false;
    const definition = workflowSchema.parse(rule);
    payload = normalizePayloadTokens(payload);
    const matched = evaluateAutomationConditions(definition.conditions, payload, definition.conditionLogic);
    const path = definition.actions.flatMap((a, i) => (takesBranch(a, matched) ? [i] : []));
    const key = identity ?? String(payload.eventId ?? payload.replyId ?? (rule.trigger === 'ticket.created' ? payload.ticketId : undefined) ?? randomUUID());
    const run: FlowExecution = {
      id: randomUUID(),
      ruleId: rule.id,
      name: rule.name,
      version: rule.version,
      publisherId: rule.publisherId,
      definition,
      payload,
      state: path.length ? 'waiting' : 'completed',
      path,
      cursor: 0,
      completed: [],
      dueAt: new Date(now.getTime() + (definition.actions[path[0] ?? 0]?.delayMinutes ?? 0) * 60000).toISOString(),
      startedAt: now.toISOString(),
      reason: path.length ? '' : 'No matching steps',
      revision: 0,
    };
    return this.runs.insert(
      ws,
      createHash('sha256')
        .update(JSON.stringify([rule.id, rule.version, key]))
        .digest('hex'),
      run,
    );
  }
  async tick(ws: string, now = new Date()) {
    const published = (await this.rules.listRules(ws)).filter(r => r.isActive && r.version);
    const active = published.filter(r => r.timing);
    for (const mail of await this.runs.pending(ws)) {
      const ticket = mail.ticketId ? await this.deps.helpdesk.getTicket(ws, mail.ticketId) : null;
      const reply = ticket?.replies.find(r => r.emailMessageId === mail.messageId);
      if (!ticket || ticket.deletedAt || (mail.event === 'ticket.replied' && (!reply || reply.isInternal || reply.authorType !== 'client'))) {
        await this.runs.acknowledge(ws, mail.id);
        continue;
      }
      const payload = normalizePayloadTokens({
        ticketId: ticket.id,
        ticketNumber: ticket.ticketNumber,
        subject: ticket.subject,
        customerName: ticket.customerName,
        customerId: ticket.customerId,
        priority: ticket.priority,
        department: ticket.department,
        status: ticket.status,
        email: mail.sender,
        source: 'email',
        viaImap: true,
        authorType: 'client',
        isInternal: false,
        replyId: reply?.id,
        emailMessageId: mail.messageId,
        slaTierName: ticket.slaTierName ?? 'Standard',
      });
      const matching = published.filter(r => r.trigger === mail.event && !r.timing?.recurringAt && Date.parse(r.publishedAt!) <= mail.receivedAt.getTime());
      for (const rule of matching) if (rule.timing) await this.start(ws, rule, payload, mail.receivedAt, mail.id);
      // Timed runs have unique identities. Claim immediate actions once before any external side effects.
      if (await this.runs.acknowledge(ws, mail.id)) {
        for (const rule of matching) if (!rule.timing) await this.deps.immediate?.(ws, rule, payload);
      }
    }
    for (const rule of active) {
      const timing = rule.timing!;
      if (!timing.recurringAt) continue;
      const { open, time, day } = localWindow(now, timing);
      if (open && time >= timing.recurringAt && (await this.runs.count(ws, rule.id, rule.version)) < timing.limit) {
        await this.start(ws, rule, { scheduledDate: day, timezone: timing.timezone }, now, 'calendar:' + day);
      }
    }
    const due = await this.runs.list(ws, now);
    for (const run of due) {
      try {
        await this.advance(ws, run, now);
      } catch {
        // A failure before claiming has no side effects. Never retry a claimed effect automatically.
        if (run.state === 'running') await this.save(ws, run, 'review', 'Outcome unknown. Check the destination before closing.');
        else await this.save(ws, run, 'failed', 'Could not prepare this step. Check its configuration.');
      }
    }
    return due.length;
  }
  private async advance(ws: string, run: FlowExecution, now: Date, decision?: WorkflowDecision & { actor: string }) {
    if (run.state === 'running') return this.save(ws, run, 'review', 'Interrupted during dispatch. Check the destination before closing.');
    const t = run.definition.timing!;
    const rule = await this.rules.getRule(ws, run.ruleId);
    const cancel = (reason: string) => this.save(ws, run, 'cancelled', reason);
    const fail = (reason: string) => (run.reviewFingerprint ? cancel(reason) : this.save(ws, run, 'failed', reason));
    if (run.state === 'approval' && Date.parse(run.dueAt) <= now.getTime()) return cancel('Approval expired');
    let ticketStamp: unknown;
    if (!rule?.isActive) return cancel('Workflow paused or removed');
    const ticketId = run.payload.ticketId;
    if (typeof ticketId === 'string') {
      const ticket = await this.deps.helpdesk.getTicket(ws, ticketId);
      if (!ticket || ticket.deletedAt || ticket.customerId !== (run.payload.customerId ?? ticket.customerId)) return cancel('Ticket unavailable');
      ticketStamp = [
        ticket.id,
        ticket.updatedAt,
        ticket.status,
        ticket.assignedToId,
        ticket.priority,
        ticket.contactId,
        ticket.contactEmail,
        ticket.subject,
        ticket.replies.length,
      ];
      run.payload.customerId = ticket.customerId;
      run.payload.email ??= ticket.emailFrom || ticket.contactEmail;
      if (t.stopOnClose && ticket.status === 'closed') return cancel('Ticket closed');
      if (
        t.stopOnReply &&
        ticket.replies.some(
          r => r.authorType === 'client' && !r.isInternal && r.id !== run.payload.replyId && Date.parse(r.createdAt) >= Date.parse(run.startedAt),
        )
      )
        return cancel('Customer replied');
    }
    if (t.stopOnReply && run.emailDeliveries?.length && (await this.runs.replied(ws, run.emailDeliveries))) return cancel('Customer replied');
    if (run.state !== 'approval' && !localWindow(now, t).open) {
      run.dueAt = new Date(now.getTime() + 60000).toISOString();
      return this.save(ws, run, 'waiting', 'Outside business hours');
    }
    const index = run.path[run.cursor]!;
    const action = run.definition.actions[index];
    if (!action || run.cursor >= 20) return fail('Invalid step');
    const members = await this.deps.auth.listMembers(ws);
    const publisher = members.find(m => m.id === run.publisherId && m.status === 'active');
    const can = (key: Permission) => publisher && (publisher.role.key === 'owner' || hasPermission(publisher.role.permissions, key));
    const required = grants[action.type];
    if (!can('workspace:manage') || (required && !can(required))) return cancel('Publisher access revoked');
    const plan = await this.deps.plan(ws, run, action);
    if (plan.skip || !plan.execute) return fail(plan.skip ?? 'No action available');
    if (action.type === 'send_email' || action.type === 'send_whatsapp') {
      const address = plan.recipients[0] ?? '';
      const contacts = (await this.deps.crm.listInboxContacts(ws)).filter(
        c =>
          (!run.payload.customerId || c.customerId === run.payload.customerId) &&
          (action.type === 'send_email'
            ? c.email.trim().toLowerCase() === address.trim().toLowerCase()
            : c.whatsappPhone.replace(/\D/g, '') === address.replace(/\D/g, '')),
      );
      const contact = contacts.length === 1 ? contacts[0] : undefined;
      if (!contact || !(action.type === 'send_email' ? contact.emailOptIn : contact.whatsappOptIn && contact.whatsappVerified))
        return cancel('Missing or ambiguous recipient consent');
      run.payload.contactId = contact.id;
      run.payload.customerId = contact.customerId;
    }
    if (action.type === 'create_task' || action.type === 'update_ticket') {
      const boot = await this.deps.pm.getBootstrap(ws, '');
      const assignee = plan.preview.assigneeId ?? plan.preview.assignedToId;
      if (assignee && !boot.members.some(m => m.id === assignee && m.status === 'active')) return fail('Assignee unavailable');
      if (action.type === 'create_task' && !boot.projects.some(p => p.id === plan.preview.projectId && !p.isArchived)) return fail('Project unavailable');
    }
    if (action.approval) {
      const gate = action.approval;
      const policy = (await this.runs.policies(ws)).find(p => p.id === gate.policyId && p.version === gate.version);
      if (!policy || rule.version !== run.version) return cancel('Workflow or approval policy changed');
      const reviewer = members.find(
        m => m.id === policy.reviewerId && m.status === 'active' && (allowed(m, 'workspace:manage') || allowed(m, 'workflows:approve')),
      );
      if (!reviewer || reviewer.id === run.publisherId || reviewer.id === run.payload.actorId) return cancel('Independent reviewer unavailable');
      const recipients = [...plan.recipients].sort();
      const fingerprint = stableHash({ ticketStamp, recipients, preview: plan.preview, contactId: run.payload.contactId, customerId: run.payload.customerId });
      const review = run.reviews?.find(r => r.step === index);
      if (!review) {
        if (decision || run.state === 'approval') return cancel('Approval request missing');
        run.dueAt = new Date(now.getTime() + policy.timeoutHours * 3600000).toISOString();
        run.reviewFingerprint = fingerprint;
        const reviewerName = reviewer.role.key === 'owner' ? 'Workspace administrator' : reviewer.name;
        (run.reviews ??= []).push({
          id: randomUUID(),
          step: index,
          policy,
          request: gate.request,
          reviewerName,
          requestedAt: now.toISOString(),
          expiresAt: run.dueAt,
          action: action.type,
          recipients,
          preview: structuredClone(plan.preview),
        });
        return this.save(ws, run, 'approval', 'Waiting for ' + reviewerName);
      }
      if (run.reviewFingerprint !== fingerprint || review.policy.id !== policy.id || review.policy.version !== policy.version)
        return cancel('Approval inputs changed');
      if (!review.decision) {
        if (now.getTime() >= Date.parse(review.expiresAt)) return cancel('Approval expired');
        if (!decision) return;
        review.decision = decision.decision;
        review.decidedBy = decision.actor;
        review.decidedAt = now.toISOString();
        review.comment = decision.comment;
        if (decision.decision === 'reject') return policy.onReject === 'skip' ? this.finishStep(ws, run, now, true) : cancel('Rejected by ' + reviewer.name);
        run.dueAt = now.toISOString();
        return this.save(ws, run, 'waiting', 'Approved by ' + reviewer.name);
      }
      if (review.decision !== 'approve' || review.decidedBy !== reviewer.id) return cancel('Approval unavailable');
    }
    if (decision || run.state === 'approval') return cancel('Approval no longer applies');
    run.dueAt = new Date(now.getTime() + 5 * 60000).toISOString();
    if (!(await this.save(ws, run, 'running', 'Dispatching step ' + (index + 1)))) return;
    const result = await plan.execute();
    if (action.type === 'send_email' || action.type === 'send_whatsapp') {
      const log = (Array.isArray(result) ? result[0] : result) as { status?: string; id?: string } | undefined;
      if (!log || !['sent', 'delivered', 'read'].includes(log.status ?? '')) {
        const reason = 'Delivery ' + (log?.status ?? 'unconfirmed') + (log?.id ? ' · ' + log.id : '');
        return this.save(ws, run, ['held', 'throttled', 'skipped'].includes(log?.status ?? '') ? 'failed' : 'review', reason);
      }
      if (action.type === 'send_email' && log.id) (run.emailDeliveries ??= []).push(log.id);
    }
    if (action.type === 'trigger_webhook') {
      if (!Array.isArray(result) || !result.length) return fail('No active webhook subscribers');
      if (result.some(delivery => delivery.status === 'failed')) return this.save(ws, run, 'review', 'Check failed deliveries in webhook history');
    }
    if ((action.type === 'create_task' || action.type === 'update_ticket') && !result) return fail('Target unavailable');
    return this.finishStep(ws, run, now);
  }
}

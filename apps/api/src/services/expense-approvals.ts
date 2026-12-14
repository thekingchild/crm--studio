import { randomUUID } from 'node:crypto';
import type {
  AuthUserSummary,
  ExpenseApproval,
  ExpenseBand,
  ExpenseDecisionDto,
  ExpenseDto,
  ExpenseInbox,
  ExpensePolicy,
  ExpenseStatus,
} from '@crm-studio/shared';
import { can } from './sales-rules.js';

export class ExpenseWorkflowError extends Error {
  constructor(
    public readonly status: 400 | 403 | 409,
    message: string,
  ) {
    super(message);
  }
}

type Review = Pick<ExpenseDto, 'userId' | 'approval' | 'decisions'>;
type Reviewer = ExpenseInbox['reviewers'][number];

export function reviewers(members: AuthUserSummary[]): Reviewer[] {
  return members
    .filter(m => m.status === 'active' && can(m, 'expenses:approve') && can(m, 'expenses:read'))
    .map(m => ({ id: m.id, name: m.name, roleId: m.role.id, roleName: m.role.name }));
}

function submitter(e: Review) {
  return (
    e.approval?.submitterId ??
    e.decisions
      ?.slice()
      .reverse()
      .find(d => d.to === 'submitted' && d.from !== 'submitted')?.actorId ??
    e.userId
  );
}

function independent(e: Review, id: string) {
  return id !== e.userId && id !== submitter(e) && !e.approval?.approvedBy.includes(id);
}

function matches(r: Reviewer, step: ExpenseBand['steps'][number]) {
  return (step.kind === 'user' ? r.id : r.roleId) === step.id;
}

// Reserve named reviewers first. Each remaining role slot needs a distinct member of that role.
export function reserveSteps(steps: ExpenseBand['steps'], pool: Reviewer[]) {
  const available = new Map(pool.map(r => [r.id, r]));
  for (const step of steps) if (step.kind === 'user' && !available.delete(step.id)) return null;
  const counts = new Map<string, number>();
  for (const r of available.values()) counts.set(r.roleId, (counts.get(r.roleId) ?? 0) + 1);
  for (const step of steps)
    if (step.kind === 'role') {
      const n = counts.get(step.id) ?? 0;
      if (!n) return null;
      counts.set(step.id, n - 1);
    }
  return (r: Reviewer) => available.has(r.id) && (counts.get(r.roleId) ?? 0) > 0;
}

export function validatePolicy(policy: ExpensePolicy, members: AuthUserSummary[]) {
  const pool = reviewers(members);
  if (policy.bands.some(b => !reserveSteps(b.steps, pool))) throw new ExpenseWorkflowError(409, 'Choose a distinct active approver for every step');
}

export function candidates(e: Review, pool: Reviewer[]) {
  const available = pool.filter(r => independent(e, r.id));
  const a = e.approval;
  if (!a) return { assigned: available, alternates: [] };
  const [step, ...later] = a.band.steps.slice(a.approvedBy.length);
  if (!step) return { assigned: [], alternates: [] };
  // Never consume a reviewer who is needed by a later step.
  const free = reserveSteps(later, available);
  const alternates = free ? available.filter(free) : [];
  return { assigned: alternates.filter(r => (a.delegateId ? r.id === a.delegateId : matches(r, step))), alternates };
}

function nextStep(band: ExpenseBand) {
  return { token: randomUUID(), dueAt: new Date(Date.now() + band.reviewHours * 3600000).toISOString(), delegateId: null, remindedAt: undefined };
}

export function startApproval(
  policy: ExpensePolicy,
  members: AuthUserSummary[],
  creator: string | null,
  submitterId: string,
  currency: string,
  total: number,
): ExpenseApproval | null {
  const band = policy.bands.filter(b => b.currency === currency.toUpperCase() && b.fromMinor <= total).sort((a, b) => b.fromMinor - a.fromMinor)[0];
  if (!band) return null;
  if (
    !reserveSteps(
      band.steps,
      reviewers(members).filter(r => r.id !== creator && r.id !== submitterId),
    )
  )
    throw new ExpenseWorkflowError(409, 'No independent reviewer is available for every step. Save a draft and contact the workspace manager.');
  return { version: policy.version, band, submitterId, approvedBy: [], ...nextStep(band) };
}

export function expenseInbox(policy: ExpensePolicy, members: AuthUserSummary[], expenses: ExpenseDto[], actorId: string, manager: boolean): ExpenseInbox {
  const pool = reviewers(members);
  const items = expenses.flatMap(expense => {
    const { assigned, alternates } = candidates(expense, pool);
    const canDecide = assigned.some(r => r.id === actorId);
    const unavailable = assigned.length === 0;
    const escalated = expense.approval && Date.parse(expense.approval.dueAt) <= Date.now();
    if (!canDecide && !(manager && (unavailable || escalated))) return [];
    return [{ expense, canDecide, unavailable, delegateIds: canDecide || unavailable ? alternates.filter(r => r.id !== actorId).map(r => r.id) : [] }];
  });
  return { policy, reviewers: pool, items };
}

export function reminderRecipients(e: Review, members: AuthUserSummary[]) {
  const { assigned } = candidates(e, reviewers(members));
  const managers = members.filter(m => m.status === 'active' && can(m, 'workspace:manage') && can(m, 'expenses:read'));
  return [...new Set([...assigned, ...managers].map(m => m.id))];
}

export function resetReview(e: Review & { status: string }, actorId?: string) {
  if (e.status !== 'submitted') return {};
  const decision: ExpenseDecisionDto = {
    from: 'submitted',
    to: 'draft',
    action: 'reset',
    at: new Date().toISOString(),
    actorId: actorId ?? e.userId!,
    policyVersion: e.approval?.version,
  };
  return { status: 'draft' as const, approval: null, decisions: [...(e.decisions ?? []), decision] };
}

export function expenseDecision(
  e: Review & Pick<ExpenseDto, 'purchase'> & { status: string; reimbursable: boolean; currency: string; amountMinor: number },
  actorId: string,
  to: ExpenseStatus,
  reason: string,
  policy: ExpensePolicy,
  members: AuthUserSummary[],
  token?: string,
  delegateId?: string,
  varianceReason?: string,
  approveNow = false,
) {
  const from = e.status as ExpenseStatus;
  let approval = e.approval ?? null;
  if (approveNow) {
    if (to !== 'submitted' || delegateId || token || e.purchase || !['draft', 'rejected', 'submitted'].includes(from))
      throw new ExpenseWorkflowError(409, 'Only ordinary unposted expenses can be submitted and approved.');
    if (!members.some(m => m.id === actorId && m.status === 'active' && can(m, 'expenses:write') && can(m, 'expenses:read') && can(m, 'expenses:approve')))
      throw new ExpenseWorkflowError(403, 'Expense write and approval permissions are required.');
    if ((from === 'submitted' && approval) || policy.bands.some(b => b.currency === e.currency.toUpperCase() && b.fromMinor <= e.amountMinor))
      throw new ExpenseWorkflowError(409, 'This amount requires separate review. Choose Submit for review.');
    const at = new Date().toISOString();
    const decisions = [...(e.decisions ?? [])];
    if (from !== 'submitted') decisions.push({ from, to: 'submitted', action: 'submitted', actorId, at });
    decisions.push({ from: 'submitted', to: 'approved', action: 'approved', actorId, at });
    return { status: 'approved' as const, approval: null, decisions, rejectionReason: '' };
  }
  const isReview = to === 'approved' || to === 'rejected' || !!delegateId;
  if (isReview && (token || approval) && (from !== 'submitted' || !approval || token !== approval.token))
    throw new ExpenseWorkflowError(409, 'This review has changed. Refresh the inbox.');
  if (from === to && !delegateId) return null;
  const decision: ExpenseDecisionDto = { from, to, actorId, at: new Date().toISOString(), reason: reason.trim() || undefined };
  if (to === 'submitted' && !delegateId && (from === 'draft' || from === 'rejected')) {
    if (e.purchase && from === 'rejected') throw new ExpenseWorkflowError(409, 'Create a replacement bill from the order');
    approval = startApproval(policy, members, e.userId, actorId, e.currency, e.amountMinor);
    decision.action = 'submitted';
    decision.policyVersion = approval?.version;
  } else if (from === 'submitted' && isReview) {
    const { assigned, alternates } = candidates(e, reviewers(members));
    const rescue = delegateId && !assigned.length && members.some(m => m.id === actorId && m.status === 'active' && can(m, 'workspace:manage'));
    if (!rescue && (!independent(e, actorId) || (approval && !assigned.some(r => r.id === actorId))))
      throw new ExpenseWorkflowError(403, 'Only an independent assigned reviewer can decide this expense');
    if (to === 'approved' && e.purchase?.variances.length) {
      if (!varianceReason?.trim()) throw new ExpenseWorkflowError(409, 'Review the purchase variance and explain why you accept it.');
      decision.reason = varianceReason.trim();
    }
    if ((to === 'rejected' || delegateId) && !decision.reason) throw new ExpenseWorkflowError(400, 'A reason is required');
    if (approval) {
      decision.policyVersion = approval.version;
      decision.step = approval.approvedBy.length + 1;
    }
    if (delegateId) {
      if (!approval || actorId === delegateId || !alternates.some(r => r.id === delegateId))
        throw new ExpenseWorkflowError(409, 'Choose another available, independent reviewer');
      decision.action = 'delegated';
      decision.delegateId = delegateId;
      decision.to = 'submitted';
      approval = { ...approval, delegateId, token: randomUUID(), remindedAt: undefined };
    } else if (to === 'approved' && approval) {
      const approvedBy = [...approval.approvedBy, actorId];
      if (approvedBy.length < approval.band.steps.length) {
        decision.action = 'step';
        decision.to = 'submitted';
        approval = { ...approval, approvedBy, ...nextStep(approval.band) };
      } else {
        decision.action = 'approved';
        approval = { ...approval, approvedBy };
      }
    } else if (to === 'rejected') decision.action = 'rejected';
  } else if (!(to === 'reimbursed' && from === 'approved' && e.reimbursable)) {
    throw new ExpenseWorkflowError(409, 'This expense status transition is not allowed');
  }
  return { status: decision.to, approval, decisions: [...(e.decisions ?? []), decision], rejectionReason: decision.to === 'rejected' ? reason.trim() : '' };
}

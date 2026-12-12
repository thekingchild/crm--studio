import { z } from 'zod';
import { accountingCurrencySchema } from './accounting.js';

export const budgetScopeSchema = z.strictObject({
  month: z.string().regex(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/),
  currency: accountingCurrencySchema,
  basis: z.enum(['native', 'booked']),
});
const minor = z.number().int().nonnegative();
const target = z.strictObject({ unitId: z.uuid(), incomeMinor: minor, expenseMinor: minor });
const share = z.strictObject({ unitId: z.uuid(), bps: z.number().int().min(1).max(10000) });
const allocation = z.strictObject({
  journalId: z.uuid(),
  shares: z
    .array(share)
    .min(1)
    .max(50)
    .refine(rows => new Set(rows.map(r => r.unitId)).size === rows.length, 'Use each destination once.')
    .refine(rows => rows.reduce((n, r) => n + r.bps, 0) === 10000, 'Shares must add up to 100%.'),
});
export const saveBudgetSchema = budgetScopeSchema.extend({
  baseVersion: z.number().int().min(0).max(2147483646),
  requestId: z.uuid(),
  reason: z.string().trim().min(1).max(400),
  targets: z
    .array(target)
    .min(1)
    .max(500)
    .refine(rows => new Set(rows.map(r => r.unitId)).size === rows.length, 'Use each budget destination once.'),
  allocations: z
    .array(allocation)
    .max(2000)
    .refine(rows => new Set(rows.map(r => r.journalId)).size === rows.length, 'Choose one split per journal.'),
});
export type BudgetScope = z.infer<typeof budgetScopeSchema>;
export type SaveBudget = z.infer<typeof saveBudgetSchema>;
export type BudgetUnit = { id: string; name: string; kind: 'project' | 'department'; teamId: string | null };
export type BudgetPlan = Pick<SaveBudget, 'targets' | 'allocations'>;
export type BudgetVersion = SaveBudget & { version: number; actorId: string; actorName: string; savedAt: string; units: BudgetUnit[] };
export type BudgetPosting = {
  journalId: string;
  voucher: string;
  date: string;
  projectId: string | null;
  reversalOfId: string | null;
  incomeMinor: number;
  expenseMinor: number;
};
export type BudgetReview = {
  scope: BudgetScope;
  base: string;
  latest: number;
  version: BudgetVersion | null;
  units: BudgetUnit[];
  postings: BudgetPosting[];
  pending: number;
};
export type BudgetRow = {
  unitId: string | null;
  incomeMinor: number;
  expenseMinor: number;
  targetIncomeMinor: number;
  targetExpenseMinor: number;
  planned: boolean;
};

export class PlanningRangeError extends Error {}
export function planningSum(...values: number[]) {
  let total = 0;
  for (const n of values) {
    total += n;
    if (!Number.isSafeInteger(n) || !Number.isSafeInteger(total)) throw new PlanningRangeError('Amount exceeds the supported minor-unit range.');
  }
  return total;
}

// Round cumulative shares once and release the difference. The final share
// receives the exact remainder, and reversing the input negates every share.
export function budgetPortion(amount: number, bps: number) {
  const sign = amount < 0 ? -1n : 1n;
  return Number(sign * ((BigInt(Math.abs(amount)) * BigInt(bps) + 5000n) / 10000n));
}
export function compareBudget(units: BudgetUnit[], postings: BudgetPosting[], plan: BudgetPlan) {
  const byId = new Map(units.map(u => [u.id, u]));
  const splits = new Map(plan.allocations.map(r => [r.journalId, r.shares]));
  const projects = new Map<string | null, BudgetRow>(),
    departments = new Map<string | null, BudgetRow>();
  function row(group: Map<string | null, BudgetRow>, id: string | null) {
    let result = group.get(id);
    if (!result) {
      result = { unitId: id, incomeMinor: 0, expenseMinor: 0, targetIncomeMinor: 0, targetExpenseMinor: 0, planned: false };
      group.set(id, result);
    }
    return result;
  }
  for (const t of plan.targets) {
    const r = row(byId.get(t.unitId)?.kind === 'project' ? projects : departments, t.unitId);
    r.planned = true;
    r.targetIncomeMinor = t.incomeMinor;
    r.targetExpenseMinor = t.expenseMinor;
  }
  const breakdown = postings.map(p => {
    const shares = splits.get(p.journalId) ?? (p.reversalOfId ? splits.get(p.reversalOfId) : undefined) ?? [{ unitId: p.projectId, bps: 10000 }];
    let cumulative = 0;
    const parts = shares.map(s => {
      const unit = s.unitId ? byId.get(s.unitId) : null;
      const project = unit?.kind === 'project' ? unit.id : null;
      const team = unit?.kind === 'department' ? unit.id : (unit?.teamId ?? null);
      const next = cumulative + s.bps;
      const portion = (value: number) => budgetPortion(value, next) - budgetPortion(value, cumulative);
      const incomeMinor = portion(p.incomeMinor),
        expenseMinor = portion(p.expenseMinor);
      cumulative = next;
      for (const r of [row(projects, project), row(departments, team)]) {
        r.incomeMinor = planningSum(r.incomeMinor, incomeMinor);
        r.expenseMinor = planningSum(r.expenseMinor, expenseMinor);
      }
      return { ...s, incomeMinor, expenseMinor };
    });
    return { ...p, parts };
  });
  function group(rows: Map<string | null, BudgetRow>) {
    const items = [...rows.values()];
    const totals = { incomeMinor: 0, expenseMinor: 0, targetIncomeMinor: 0, targetExpenseMinor: 0 };
    for (const r of items) {
      for (const k of Object.keys(totals) as (keyof typeof totals)[]) totals[k] = planningSum(totals[k], r[k]);
      planningSum(r.incomeMinor, -r.targetIncomeMinor);
      planningSum(r.targetExpenseMinor, -r.expenseMinor);
    }
    planningSum(totals.incomeMinor, -totals.targetIncomeMinor);
    planningSum(totals.targetExpenseMinor, -totals.expenseMinor);
    return { items, totals };
  }
  return { projects: group(projects), departments: group(departments), breakdown };
}
export function planningPercentBps(raw: string): number | null {
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(raw);
  if (!match) return null;
  const bps = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return bps <= 10000 ? bps : null;
}

export const cashQuerySchema = z.strictObject({
  currency: accountingCurrencySchema,
  days: z.number().int().min(1).max(366),
  collectionBps: z.number().int().min(0).max(10000),
  delayDays: z.number().int().min(0).max(365),
  openingMinor: z.number().int().nullable(),
});
export type CashQuery = z.infer<typeof cashQuerySchema>;
export type CashMovement = {
  id: string;
  reference: string;
  kind: 'invoice' | 'bill';
  due: string;
  expected: string;
  overdue: boolean;
  dueMinor: number;
  withheldMinor: number;
  cashMinor: number;
  balanceMinor: number;
};
export type CashForecast = CashQuery & {
  openingAccounts?: { id: string; name: string; balanceMinor: number }[];
  base: string;
  asOf: string;
  through: string;
  openingMinor: number;
  openingSource: 'ledger' | 'manual';
  collectionsMinor: number;
  billsMinor: number;
  closingMinor: number;
  overdueInMinor: number;
  overdueOutMinor: number;
  movements: CashMovement[];
  pending: number;
  unscheduledBills: number;
};

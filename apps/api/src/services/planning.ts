import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import {
  budgetPortion,
  compareBudget,
  planningSum,
  withholdingFor,
  type BudgetPosting,
  type BudgetReview,
  type BudgetScope,
  type BudgetVersion,
  type SaveBudget,
  type CashForecast,
  type CashMovement,
  type CashQuery,
} from '@crm-studio/shared';
import type { CashSources, PlanningStore } from './planning-store.js';
import { AccountingError, type AccountingWorkspace } from './accounting-service.js';

const calendarDate = z.iso.date();
function shift(date: string, days: number) {
  return new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);
}

export function forecast(sources: CashSources, query: CashQuery, base: string, asOf: string): CashForecast {
  const { days, collectionBps, delayDays, currency } = query;
  if (currency !== base && query.openingMinor === null) throw new AccountingError(400, 'Enter opening cash for this currency.');
  const through = shift(asOf, days - 1);
  const openingMinor = query.openingMinor ?? sources.opening;
  const movements: CashMovement[] = [];
  let unscheduledBills = 0;
  for (const invoice of sources.invoices) {
    // Apply payments and credits to the earliest installments. Work backwards
    // from the live balance so an outdated schedule cannot recreate paid cash.
    let remaining = invoice.balanceDueMinor;
    const installments = [];
    const unpaid = invoice.paymentSchedule.filter(p => p.status !== 'paid' && p.amountMinor > 0);
    if (unpaid.some(p => !calendarDate.safeParse(p.dueDate).success))
      throw new AccountingError(409, 'Check the installment dates on ' + invoice.invoiceNumber + '.');
    for (const p of unpaid.sort((a, b) => b.dueDate.localeCompare(a.dueDate))) {
      const amount = Math.min(p.amountMinor, remaining);
      if (amount > 0) installments.push({ amount, due: p.dueDate, label: p.label });
      remaining -= amount;
    }
    if (remaining > 0 && !calendarDate.safeParse(invoice.dueDate).success)
      throw new AccountingError(409, 'Check the due date on ' + invoice.invoiceNumber + '.');
    if (remaining > 0) installments.push({ amount: remaining, due: invoice.dueDate, label: '' });
    let paid = invoice.amountPaidMinor,
      net = 0;
    for (const { amount, due, label } of installments.sort((a, b) => a.due.localeCompare(b.due))) {
      const expected = shift(due, delayDays);
      if (expected > through) continue;
      const withheldMinor = withholdingFor({ ...invoice, amountPaidMinor: paid }, amount);
      paid = planningSum(paid, amount);
      const next = planningSum(net, amount, -withheldMinor);
      const cashMinor = budgetPortion(next, collectionBps) - budgetPortion(net, collectionBps);
      net = next;
      movements.push({
        id: invoice.id,
        reference: invoice.invoiceNumber + (label ? ' · ' + label : ''),
        kind: 'invoice',
        due,
        expected: expected < asOf ? asOf : expected,
        overdue: due < asOf,
        dueMinor: amount,
        withheldMinor,
        cashMinor,
        balanceMinor: 0,
      });
    }
  }
  for (const bill of sources.bills) {
    const amount = (bill.vendorPayments ?? []).reduce((n, p) => planningSum(n, -p.amountMinor), bill.amountMinor);
    if (amount <= 0) continue;
    if (!bill.dueOn) {
      unscheduledBills++;
      continue;
    }
    if (bill.dueOn > through) continue;
    movements.push({
      id: bill.id,
      reference: bill.reference || bill.title,
      kind: 'bill',
      due: bill.dueOn,
      expected: bill.dueOn < asOf ? asOf : bill.dueOn,
      overdue: bill.dueOn < asOf,
      dueMinor: amount,
      withheldMinor: 0,
      cashMinor: -amount,
      balanceMinor: 0,
    });
  }
  movements.sort(
    (a, b) =>
      a.expected.localeCompare(b.expected) ||
      a.kind.localeCompare(b.kind) ||
      a.due.localeCompare(b.due) ||
      a.reference.localeCompare(b.reference) ||
      a.id.localeCompare(b.id),
  );
  let closingMinor = openingMinor,
    collectionsMinor = 0,
    billsMinor = 0,
    overdueInMinor = 0,
    overdueOutMinor = 0;
  for (const row of movements) {
    closingMinor = planningSum(closingMinor, row.cashMinor);
    row.balanceMinor = closingMinor;
    if (row.kind === 'invoice') {
      collectionsMinor = planningSum(collectionsMinor, row.cashMinor);
      if (row.overdue) overdueInMinor = planningSum(overdueInMinor, row.dueMinor);
    } else {
      billsMinor = planningSum(billsMinor, row.dueMinor);
      if (row.overdue) overdueOutMinor = planningSum(overdueOutMinor, row.dueMinor);
    }
  }
  return {
    ...query,
    base,
    asOf,
    through,
    openingMinor,
    openingAccounts: query.openingMinor === null ? sources.openingAccounts : undefined,
    openingSource: query.openingMinor === null ? 'ledger' : 'manual',
    collectionsMinor,
    billsMinor,
    closingMinor,
    overdueInMinor,
    overdueOutMinor,
    movements,
    pending: sources.pending,
    unscheduledBills,
  };
}

export class Planning {
  constructor(private store: PlanningStore) {}
  async cash(ws: AccountingWorkspace & { timezone: string }, query: CashQuery) {
    let asOf: string;
    try {
      asOf = new Intl.DateTimeFormat('sv-SE', { timeZone: ws.timezone }).format(new Date());
    } catch {
      throw new AccountingError(409, 'Set a valid workspace time zone before forecasting cash.');
    }
    const sources = await this.store.cash(ws.id, query.currency, asOf);
    return forecast(sources, query, sources.base ?? ws.defaultCurrency, asOf);
  }
  async reviewIfPlanned(ws: AccountingWorkspace, scope: BudgetScope) {
    if (!(await this.store.get(ws.id, scope))) return null;
    return this.review(ws, scope);
  }
  async review(ws: AccountingWorkspace, scope: BudgetScope, number?: number): Promise<BudgetReview> {
    const { month, basis, currency } = scope;
    const from = month + '-01';
    const to = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).toISOString().slice(0, 10);
    const [data, latest] = await Promise.all([this.store.sources(ws.id, from, to), this.store.get(ws.id, scope)]);
    const version = number ? await this.store.get(ws.id, scope, number) : latest;
    if (number && !version) throw new AccountingError(404, 'Budget version not found.');
    const base = data.base ?? ws.defaultCurrency;
    if (basis === 'booked' && currency !== base) throw new AccountingError(400, 'Booked rates are available in the ledger currency only.');
    const accounts = new Map(data.accounts.map(a => [a.id, a.accountClass]));
    const postings: BudgetPosting[] = [];
    for (const j of data.journals) {
      let incomeMinor = 0,
        expenseMinor = 0;
      for (const line of j.lines) {
        const kind = accounts.get(line.accountId);
        if (kind !== 'income' && kind !== 'expense') continue;
        if (basis === 'native' && (line.transactionCurrency ?? base) !== currency) continue;
        const net =
          basis === 'native' && line.transactionMinor !== undefined ? (line.debitMinor ? 1 : -1) * line.transactionMinor : line.debitMinor - line.creditMinor;
        if (kind === 'income') incomeMinor = planningSum(incomeMinor, -net);
        else expenseMinor = planningSum(expenseMinor, net);
      }
      if (incomeMinor || expenseMinor)
        postings.push({
          journalId: j.id,
          voucher: j.voucher,
          date: j.postingDate,
          projectId: j.projectId,
          reversalOfId: j.reversalOfId,
          incomeMinor,
          expenseMinor,
        });
    }
    postings.sort((a, b) => b.date.localeCompare(a.date) || a.journalId.localeCompare(b.journalId));
    const units = number && version ? version.units : data.units;
    compareBudget(units, postings, version ?? { targets: [], allocations: [] });
    return { base, scope, latest: latest?.version ?? 0, version: version ?? null, units, postings, pending: data.pending };
  }
  async save(ws: AccountingWorkspace, user: { id: string; name: string }, input: SaveBudget) {
    const { month, currency, basis } = input;
    const view = await this.review(ws, { month, currency, basis });
    const ids = new Set(view.units.map(u => u.id)),
      journals = new Set(view.postings.map(j => j.journalId));
    if (input.targets.some(t => !ids.has(t.unitId)) || input.allocations.some(a => !journals.has(a.journalId) || a.shares.some(s => !ids.has(s.unitId))))
      throw new AccountingError(400, 'Choose workspace projects, departments and posted journals from this period.');
    compareBudget(view.units, view.postings, input);
    const snapshot: BudgetVersion = {
      ...input,
      version: input.baseVersion + 1,
      actorId: user.id,
      actorName: user.name,
      savedAt: new Date().toISOString(),
      units: view.units,
    };
    if (view.latest === input.baseVersion && (await this.store.append(ws.id, snapshot))) return snapshot;
    const prior = await this.store.get(ws.id, input, snapshot.version);
    if (prior && prior.actorId === user.id && Object.entries(input).every(([k, v]) => isDeepStrictEqual(v, prior[k as keyof SaveBudget]))) return prior;
    throw new AccountingError(409, 'The budget changed or this request was already used. Refresh before saving.');
  }
}

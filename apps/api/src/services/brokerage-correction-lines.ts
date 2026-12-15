import { planningSum, type BrokerageCredit, type CorrectionPlan, type ClientLine, type AccountingLineDto, type CorrectionKind } from '@crm-studio/shared';
import type { ClientEvent } from './brokerage-store.js';
import type { Book } from './brokerage-bank.js';
import { commissionLines, effectiveEvents, policyBalances } from './brokerage-posting.js';
import { BrokerageError } from './brokerage-error.js';

export function conflict(message = 'Correction details changed. Check the latest policy and allocations.'): never {
  throw new BrokerageError(409, message);
}

// A partial cancellation unwinds the saved amounts. Distribute kobo cumulatively
// across entries and split the two sides of each original tax journal together.
function portion(total: number, part: number, whole: number) {
  if (!whole) return 0;
  return Number((BigInt(total) * BigInt(part) + BigInt(whole) / 2n) / BigInt(whole));
}
export function creditsFor(events: ClientEvent[], part: number, whole: number) {
  const credits: BrokerageCredit[] = [];
  let cumulative = 0,
    credited = 0;
  for (const e of events) {
    const c = e.commission;
    if (!c) continue;
    const share = (n: number) => portion(n, part, whole);
    cumulative = planningSum(cumulative, c.deductionMinor);
    const deductionMinor = share(cumulative) - credited;
    credited += deductionMinor;
    const separateVatMinor = share(c.separateVatMinor),
      withholdingMinor = share(c.withholdingMinor);
    const gross = planningSum(deductionMinor, separateVatMinor, withholdingMinor);
    // Keep both credits within the source lines, including a one-kobo
    // rounding residual from a preceding commission slice.
    const vatMinor = c.separateVatMinor ? separateVatMinor : Math.max(gross - c.incomeMinor, Math.min(deductionMinor, share(c.vatMinor)));
    const incomeMinor = gross - vatMinor;
    const feeMinor = c.feeMinor === c.grossMinor ? gross : incomeMinor;
    credits.push({
      eventId: e.id,
      date: e.postingDate,
      ruleVersion: c.ruleVersion,
      feeMinor,
      vatMinor,
      separateVatMinor,
      withholdingMinor,
      incomeMinor,
      deductionMinor,
      levyBaseMinor: share(c.levyBaseMinor),
      levyMinor: share(c.levyMinor),
    });
  }
  return credits;
}
export function cancellation(events: ClientEvent[], amountMinor: number) {
  const live = effectiveEvents(events).sort((a, b) => a.revision - b.revision);
  const { received: originalMinor, insurerPayable, dueToOffice } = policyBalances(events);
  if (amountMinor > originalMinor || (!amountMinor && originalMinor)) conflict('Enter the return amount within this policy’s allocated premium.');
  const credits = creditsFor(live, amountMinor, originalMinor);
  const disputed = live.reduce((n, e) => planningSum(n, e.settlement?.disputedMinor ?? 0), 0);
  const deduction = credits.reduce((n, c) => planningSum(n, c.deductionMinor), 0);
  const officeMinor = deduction - portion(disputed, amountMinor, originalMinor);
  const insurerMinor = amountMinor - officeMinor;
  let outstanding = amountMinor;
  const allocations = live
    .filter(e => e.allocatedMinor)
    .map(e => {
      const originalMinor = e.allocatedMinor!;
      const appliedMinor = Math.min(outstanding, originalMinor);
      outstanding -= appliedMinor;
      return { eventId: e.id, date: e.postingDate, originalMinor, appliedMinor, remainingMinor: originalMinor - appliedMinor };
    });
  if (outstanding || officeMinor < 0 || insurerMinor < 0) conflict();
  return {
    originalMinor,
    amountMinor,
    remainingMinor: originalMinor - amountMinor,
    allocations,
    credits,
    officeMinor,
    insurerMinor,
    officeRecoveryMinor: Math.max(0, officeMinor - dueToOffice),
    insurerRecoveryMinor: Math.max(0, insurerMinor - insurerPayable),
  };
}

export function reversal(source: ClientEvent) {
  const { id: sourceId, postingDate: date, amountMinor } = source;
  return {
    sourceId,
    originalMinor: amountMinor,
    amountMinor,
    remainingMinor: 0,
    allocations: [{ eventId: sourceId, date, originalMinor: amountMinor, appliedMinor: amountMinor, remainingMinor: 0 }],
    credits: creditsFor([source], 1, 1),
  };
}

function inverse<T extends { debitMinor: number; creditMinor: number }>(lines: T[]) {
  return lines.map(l => ({ ...l, debitMinor: l.creditMinor, creditMinor: l.debitMinor }));
}
export function correctionLines(book: Book, kind: CorrectionKind, plan: CorrectionPlan, amountMinor: number, original?: ClientEvent) {
  const debit = (account: ClientLine['account'], debitMinor: number) => ({ account, debitMinor, creditMinor: 0 });
  const credit = (account: ClientLine['account'], creditMinor: number) => ({ account, creditMinor, debitMinor: 0 });
  let lines: ClientLine[],
    office: AccountingLineDto[] = [];
  const clawback = [
    { accountId: book.controls.commissionReceivable, debitMinor: amountMinor, creditMinor: 0 },
    { accountId: book.officeAccountId, debitMinor: 0, creditMinor: amountMinor },
  ];
  if (kind === 'reversal') {
    if (!original || original.amountMinor !== amountMinor || original.adjustment) conflict();
    lines = inverse(original.lines);
    if (original.kind === 'transfer') office = clawback;
    if (original.commission) office = inverse(commissionLines(book.controls, original.commission));
  } else if (kind === 'return') {
    if (plan.amountMinor !== amountMinor || amountMinor !== planningSum(plan.insurerMinor, plan.officeMinor)) conflict();
    lines = [debit('insurerPayable', plan.insurerMinor), debit('dueToOffice', plan.officeMinor), credit('returnPayable', amountMinor)].filter(
      l => l.debitMinor || l.creditMinor,
    );
    const totals = { deductionMinor: 0, separateVatMinor: 0, withholdingMinor: 0, incomeMinor: 0, vatMinor: 0 };
    for (const c of plan.credits) for (const k of Object.keys(totals) as (keyof typeof totals)[]) totals[k] = planningSum(totals[k], c[k]);
    office = inverse(commissionLines(book.controls, totals));
  } else if (kind === 'refund') lines = [debit('returnPayable', amountMinor), credit('clientBank', amountMinor)];
  else {
    const fromOffice = kind === 'officeRecovery';
    lines = [debit('clientBank', amountMinor), credit(fromOffice ? 'dueToOffice' : 'insurerPayable', amountMinor)];
    if (fromOffice) office = clawback;
  }
  return { lines, office };
}

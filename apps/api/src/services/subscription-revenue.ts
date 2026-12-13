import {
  normalizeToMrrMinor,
  subscriptionDate,
  suspensionDate,
  type AcceptedSubscriptionChange,
  type PlanPrice,
  type RecurringInvoiceDto,
  type ReportDateRange,
  type SubscriptionMrrMovement,
} from '@crm-studio/shared';
import { addDaysIso } from './billing-helpers.js';

type Change = AcceptedSubscriptionChange;
type Step = { day: string; kind: 'first' | 'hold' | 'release' | 'end' } | { day: string; kind: 'change'; change: Change };

// History is in acceptance order. A scheduled stop may have been withdrawn before
// its effective date. A still-pending decision has not been applied by a scan yet.
function timeline(row: RecurringInvoiceDto, changes: Change[], today: string) {
  const steps: Step[] = [];
  const state = row.subscriptionState;
  const first = row.firstBillDate!;
  for (const [index, change] of changes.entries()) {
    if (change.input.timing === 'renewal') {
      if (index === changes.length - 1 && state?.pending) continue;
      const next = changes[index + 1];
      if (
        next &&
        next.effectiveDate < change.effectiveDate &&
        ((change.input.action === 'cancel' && next.input.action === 'renew') || (change.input.action === 'pause' && next.input.action === 'resume'))
      )
        continue;
    }
    steps.push({ day: change.effectiveDate, kind: 'change', change });
  }
  for (const hold of state?.holds ?? []) {
    steps.push({ day: hold.from, kind: 'hold' });
    if (hold.until) steps.push({ day: hold.until, kind: 'release' });
    else if (row.status === 'active' && !row.recovery?.suspended) steps.push({ day: today, kind: 'release' });
  }
  if (row.recovery?.suspended && !state?.holds?.at(-1)?.open) steps.push({ day: suspensionDate(row.recovery.dueDate), kind: 'hold' });
  if (row.endDate) steps.push({ day: addDaysIso(row.endDate, 1), kind: 'end' });
  if (state?.canceledOn && !changes.some(c => c.input.action === 'cancel' && c.effectiveDate === state.canceledOn))
    steps.push({ day: state.canceledOn, kind: 'end' });
  else if (
    !state?.canceledOn &&
    row.status === 'completed' &&
    row.occurrencesGenerated &&
    !(changes.at(-1)?.input.timing === 'now' && changes.at(-1)?.target?.renewal === 'single_term')
  ) {
    // A finite schedule leaves active MRR when its last draft is generated.
    steps.push({ day: subscriptionDate(row, row.occurrencesGenerated - 1), kind: 'end' });
  }
  // Price changes scheduled for the first bill set the initial MRR.
  steps.push({ day: first, kind: 'first' });
  // An immediate decision after the first invoice changes an already open term.
  const order = (step: Step) =>
    step.kind === 'first' ? 1 : step.kind === 'change' && step.change.input.timing === 'now' && step.change.termStart === first ? 2 : 0;
  return steps.sort((a, b) => a.day.localeCompare(b.day) || order(a) - order(b));
}

export function subscriptionMovements(rows: RecurringInvoiceDto[], prices: PlanPrice[], changes: Change[], range: ReportDateRange, today: string) {
  const byPrice = new Map(prices.map(p => [p.id, p]));
  const bySchedule = new Map<string, Change[]>();
  for (const change of changes) {
    const history = bySchedule.get(change.scheduleId) ?? [];
    history.push(change);
    bySchedule.set(change.scheduleId, history);
  }
  const totals = new Map<string, SubscriptionMrrMovement>();
  for (const row of rows) {
    if (!row.subscriptionPriceId || !row.firstBillDate || row.firstBillDate > range.to || row.firstBillDate > today) continue;
    let price = byPrice.get(row.subscriptionPriceId);
    if (!price) continue;
    const currency = row.currency;
    const result = totals.get(currency) ?? {
      currency,
      openingMinor: 0,
      newMinor: 0,
      expansionMinor: 0,
      contractionMinor: 0,
      suspendedMinor: 0,
      resumedMinor: 0,
      churnMinor: 0,
      closingMinor: 0,
    };
    let active = false,
      paused = false,
      held = false,
      ended = false,
      previouslyRecurring = false;
    let recurring = price.renewal === 'automatic';
    let mrr = 0;
    for (const step of timeline(row, bySchedule.get(row.id) ?? [], today)) {
      if (step.day > range.to || step.day > today) break;
      switch (step.kind) {
        case 'first':
          active = true;
          break;
        case 'end':
          ended = true;
          break;
        case 'hold':
          held = true;
          break;
        case 'release':
          held = false;
          break;
        case 'change': {
          const { input, target, termStart } = step.change;
          if (target) {
            price = target;
            recurring = price.renewal === 'automatic';
          }
          if (input.action === 'pause') paused = true;
          if (input.action === 'resume') paused = false;
          if (input.action === 'cancel') ended = true;
          if (input.action === 'renew') recurring = input.renewal === 'automatic' || termStart !== null;
          break;
        }
      }
      const next = active && recurring && !ended && !held && !paused ? normalizeToMrrMinor(price.amountMinor, price.frequency, price.intervalCount) : 0;
      const delta = next - mrr;
      if (step.day < range.from) result.openingMinor += delta;
      else if (delta > 0) {
        if (mrr) result.expansionMinor += delta;
        else if (previouslyRecurring) result.resumedMinor += delta;
        else result.newMinor += delta;
      } else if (delta < 0) {
        if (next) result.contractionMinor -= delta;
        else if (held || paused) result.suspendedMinor -= delta;
        else result.churnMinor -= delta;
      }
      mrr = next;
      previouslyRecurring ||= mrr > 0;
    }
    result.closingMinor += mrr;
    totals.set(currency, result);
  }
  return [...totals.values()].filter(r => r.openingMinor || r.newMinor || r.resumedMinor).sort((a, b) => a.currency.localeCompare(b.currency));
}

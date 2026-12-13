import type { RecurringInvoiceDto } from './billing.js';
import { RENEWAL_GRACE_DAYS, type SubscriptionState } from './subscriptions.js';

export const SUBSCRIPTION_EVENT_PREFIX = 'evt_subscription_';
export const SUBSCRIPTION_EVENTS = ['subscription.activated', 'subscription.renewed', 'subscription.suspended', 'subscription.canceled'] as const;

type Schedule = Pick<
  RecurringInvoiceDto,
  | 'id'
  | 'customerId'
  | 'subscriptionPriceId'
  | 'subscriptionState'
  | 'subscriptionStartDate'
  | 'firstBillDate'
  | 'occurrencesGenerated'
  | 'nextRunDate'
  | 'currency'
> & { status: string };
type Reason = 'activation' | 'renewal' | 'pause' | 'resume' | 'overdue' | 'recovered' | 'cancel';

function envelope(row: Schedule, event: (typeof SUBSCRIPTION_EVENTS)[number], reason: Reason, effectiveDate: string, sequence: number, invoiceId?: string) {
  return {
    id: SUBSCRIPTION_EVENT_PREFIX + row.id + '_' + reason + '_' + sequence,
    event,
    data: {
      scheduleId: row.id,
      customerId: row.customerId,
      priceId: row.subscriptionState?.currentPriceId ?? row.subscriptionPriceId,
      currency: row.currency,
      firstBillDate: row.firstBillDate,
      effectiveDate,
      reason,
      ...(invoiceId ? { invoiceId, term: row.occurrencesGenerated + 1 } : {}),
    },
  };
}

export type SubscriptionEvent = ReturnType<typeof envelope>;

export function activationEvent(row: Schedule) {
  return envelope(row, 'subscription.activated', 'activation', row.subscriptionStartDate!, 0);
}

// The first draft is the initial term. Only subsequent drafts are renewals.
export function renewalEvent(row: Schedule, invoiceId: string) {
  if (!row.subscriptionPriceId || !row.occurrencesGenerated) return;
  return envelope(row, 'subscription.renewed', 'renewal', row.nextRunDate, row.occurrencesGenerated + 1, invoiceId);
}

export function statusEvent(previousStatus: string, row: Schedule, date: string) {
  const state = row.subscriptionState;
  if (!state || row.status === previousStatus) return;
  if (state.canceledOn) return envelope(row, 'subscription.canceled', 'cancel', state.canceledOn, state.revision);
  if (row.status === 'paused') return envelope(row, 'subscription.suspended', 'pause', date, state.revision);
  if (row.status === 'active' && !state.holds?.at(-1)?.open) return envelope(row, 'subscription.activated', 'resume', date, state.revision);
}

export function suspensionDate(dueDate: string) {
  return new Date(Date.parse(dueDate) + (RENEWAL_GRACE_DAYS + 1) * 86_400_000).toISOString().slice(0, 10);
}

// The invoice balance remains authoritative. Record only changes observed by scans,
// including recoveries between billing dates. This also survives delivery log pruning.
export function holdTransition(row: Schedule, recovery: RecurringInvoiceDto['recovery'], today: string) {
  if (!row.subscriptionPriceId || row.status !== 'active') return;
  const state = row.subscriptionState;
  const pending = state?.pending;
  if (pending && pending.effectiveDate <= today && (pending.action === 'cancel' || pending.action === 'pause')) return;
  const holds = [...(state?.holds ?? [])];
  const last = holds.at(-1);
  if (!!last?.open === !!recovery?.suspended || (last && (last.until ?? last.from) > today)) return;
  let event: SubscriptionEvent;
  if (recovery?.suspended) {
    const from = suspensionDate(recovery.dueDate);
    holds.push({ from, open: true });
    event = envelope(row, 'subscription.suspended', 'overdue', from, holds.length);
  } else {
    holds[holds.length - 1] = { from: last!.from, open: false, until: today };
    event = envelope(row, 'subscription.activated', 'recovered', today, holds.length);
  }
  const subscriptionState: SubscriptionState = { revision: 0, ...state, holds };
  return { subscriptionState, event };
}

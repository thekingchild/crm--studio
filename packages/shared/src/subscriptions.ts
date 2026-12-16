import { computeDocumentTotals } from './money.js';
import { z } from 'zod';
import { advanceRecurringRunDate, RECURRING_FREQUENCIES, type TaxRateDto, type RecurringFrequency, type RecurringInvoiceDto } from './billing.js';
import { CURRENCY_META } from './constants.js';

export const publishPriceSchema = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[^{}]+$/, 'Plan names cannot contain placeholders'),
  previousPriceId: z.uuid().optional(),
  currency: z
    .string()
    .length(3)
    .refine(code => Object.hasOwn(CURRENCY_META, code), 'Unsupported currency'),
  amountMinor: z.number().int().positive(),
  frequency: z.enum(RECURRING_FREQUENCIES),
  intervalCount: z.number().int().min(1).max(24),
  trialDays: z.number().int().min(0).max(365),
  renewal: z.enum(['automatic', 'single_term']),
});
export type PublishPrice = z.infer<typeof publishPriceSchema>;
export interface PlanPrice extends Omit<PublishPrice, 'previousPriceId'> {
  id: string;
  version: number;
}

export const subscriptionSchema = z.strictObject({
  customerId: z.uuid(),
  priceId: z.uuid(),
  startDate: z.iso.date().refine(date => date >= '1000-01-01' && date <= '9900-12-31', 'Invalid start date'),
  contractId: z.uuid().optional(),
});
export const activateSubscriptionSchema = subscriptionSchema.extend({
  previewToken: z.string().length(64),
  confirmConversion: z.literal(true).optional(),
});
export type SubscriptionInput = z.infer<typeof subscriptionSchema>;
export type SubscriptionActivation = z.infer<typeof activateSubscriptionSchema>;
export interface SubscriptionPreview {
  price: PlanPrice;
  customerName: string;
  contractNumber: string | null;
  firstBillDate: string;
  nextBillDate: string | null;
  endDate: string | null;
  dueDate: string;
  previewToken: string;
}

// Always compute from the original day, never from a previously clamped February date.
export function subscriptionTermDate(firstBillDate: string, frequency: RecurringFrequency, intervalCount: number, termIndex: number) {
  return termIndex === 0 ? firstBillDate : advanceRecurringRunDate(firstBillDate, frequency, intervalCount * termIndex);
}

// Existing standalone schedules retain their original reporting rules.
export function contributesToMrr(
  schedule: Pick<RecurringInvoiceDto, 'recovery' | 'status' | 'subscriptionPriceId' | 'firstBillDate' | 'maxOccurrences' | 'endDate'>,
  today: string,
) {
  if (schedule.status !== 'active' || schedule.recovery?.suspended) return false;
  if (!schedule.subscriptionPriceId) return true;
  return schedule.maxOccurrences !== 1 && !!schedule.firstBillDate && schedule.firstBillDate <= today && (!schedule.endDate || schedule.endDate >= today);
}

export const subscriptionChangeSchema = z.strictObject({
  action: z.enum(['upgrade', 'downgrade', 'pause', 'resume', 'cancel', 'renew']),
  timing: z.enum(['now', 'renewal']),
  targetPriceId: z.uuid().optional(),
  renewal: z.enum(['automatic', 'once']).optional(),
});
export const acceptSubscriptionChangeSchema = subscriptionChangeSchema.extend({
  requestId: z.uuid(),
  previewToken: z.string().regex(/^[a-f0-9]{64}$/),
});
export type SubscriptionChange = z.infer<typeof subscriptionChangeSchema>;
export type AcceptSubscriptionChange = z.infer<typeof acceptSubscriptionChangeSchema>;
export const portalOffersSchema = z.strictObject({
  revision: z.number().int().nonnegative(),
  targetPriceIds: z.array(z.uuid()).max(100),
  allowCancel: z.boolean(),
});
export type PortalOffers = z.infer<typeof portalOffersSchema>;

export const portalChangeSchema = z.strictObject({
  action: z.enum(['upgrade', 'downgrade', 'cancel']),
  timing: z.literal('renewal'),
  targetPriceId: z.uuid().optional(),
});
export const confirmPortalChangeSchema = portalChangeSchema.extend({
  ...acceptSubscriptionChangeSchema.pick({ requestId: true, previewToken: true }).shape,
  confirm: z.literal(true),
});
export type PortalChange = z.infer<typeof portalChangeSchema>;
export type ConfirmPortalChange = z.infer<typeof confirmPortalChangeSchema>;

export interface PortalSubscription {
  scheduleId: string;
  current: PlanPrice;
  startDate: string;
  firstBillDate: string;
  endDate: string | null;
  status: string;
  repeats: boolean;
  pending?: SubscriptionState['pending'];
  canceledOn?: string;
  nextBillDate: string | null;
  nextAmountMinor: number;
  prices: PlanPrice[];
  allowCancel: boolean;
}
export type PortalChangePreview = Pick<SubscriptionChangePreview, 'current' | 'target' | 'effectiveDate' | 'nextBillDate' | 'nextAmountMinor' | 'previewToken'>;

export interface SubscriptionState {
  holds?: Array<{ from: string; open: boolean; until?: string }>;
  portalOffers?: Omit<PortalOffers, 'revision'>;
  revision: number;
  currentPriceId?: string;
  anchorDate?: string;
  anchorCount?: number;
  pending?: { action: 'pause' | 'cancel' | 'upgrade' | 'downgrade'; effectiveDate: string; price?: PlanPrice };
  canceledOn?: string;
  adjustedTerm?: { invoiceId: string; originalMinor: number };
}
export interface SubscriptionChangePreview {
  scheduleId: string;
  input: SubscriptionChange;
  current: PlanPrice;
  target: PlanPrice | null;
  effectiveDate: string;
  termStart: string | null;
  termEnd: string;
  termDays: number;
  remainingDays: number;
  creditMinor: number;
  chargeMinor: number;
  taxMinor: number;
  rounding: 'half_up';
  nextBillDate: string | null;
  nextAmountMinor: number;
  sourceInvoiceId: string | null;
  previewToken: string;
}
export interface AcceptedSubscriptionChange extends SubscriptionChangePreview {
  requestId: string;
  acceptedAt: string;
  // For portal decisions actorId identifies a contact, never a staff user.
  portalCustomerId?: string;
  actorId: string;
  adjustment: { kind: 'invoice' | 'credit_note'; id: string; number: string } | null;
}

export function prorateSubscription(oldMinor: number, newMinor: number, remainingDays: number, termDays: number) {
  if (
    ![oldMinor, newMinor, remainingDays, termDays].every(Number.isSafeInteger) ||
    Math.min(oldMinor, newMinor, remainingDays) < 0 ||
    termDays < 1 ||
    remainingDays > termDays
  )
    throw new RangeError('Invalid proration terms');
  const numerator = BigInt(Math.abs(newMinor - oldMinor)) * BigInt(remainingDays);
  const rounded = (numerator + BigInt(termDays) / 2n) / BigInt(termDays);
  return Number(newMinor < oldMinor ? -rounded : rounded);
}

export function subscriptionItems(price: PlanPrice) {
  return [{ name: price.name, description: 'Subscription · price v' + price.version, quantity: 1, unit: 'term', unitPriceMinor: price.amountMinor }];
}

type Calendar = {
  firstBillDate?: string | null;
  subscriptionState?: SubscriptionState | null;
  occurrencesGenerated: number;
  intervalCount: number;
  frequency: string;
};
export function subscriptionDate(schedule: Calendar, count: number) {
  const state = schedule.subscriptionState;
  return subscriptionTermDate(
    state?.anchorDate ?? schedule.firstBillDate!,
    schedule.frequency as RecurringFrequency,
    schedule.intervalCount,
    count - (state?.anchorCount ?? 0),
  );
}

export function switchSubscriptionPrice(schedule: Calendar & { nextRunDate: string }, state: SubscriptionState, price: PlanPrice, atRenewal: boolean) {
  state.currentPriceId = price.id;
  if (price.frequency !== schedule.frequency || price.intervalCount !== schedule.intervalCount) {
    state.anchorDate = schedule.nextRunDate;
    state.anchorCount = schedule.occurrencesGenerated;
  }
  return {
    title: price.name,
    frequency: price.frequency,
    intervalCount: price.intervalCount,
    items: subscriptionItems(price),
    maxOccurrences: price.renewal === 'single_term' ? schedule.occurrencesGenerated + (atRenewal || !schedule.occurrencesGenerated ? 1 : 0) : null,
  };
}

// Called only for a due schedule under the same lock that protects invoice generation.
export function dueSubscriptionChange(schedule: Calendar & { nextRunDate: string }): Partial<RecurringInvoiceDto> | null {
  const pending = schedule.subscriptionState?.pending;
  if (!pending) return null;
  if (pending.effectiveDate !== schedule.nextRunDate) throw new Error('Subscription renewal date changed');
  const state = { ...schedule.subscriptionState!, revision: schedule.subscriptionState!.revision + 1 };
  delete state.pending;
  if (pending.action === 'cancel') {
    state.canceledOn = pending.effectiveDate;
    return { status: 'completed', subscriptionState: state };
  }
  if (pending.action === 'pause') return { status: 'paused', subscriptionState: state };
  return { ...switchSubscriptionPrice(schedule, state, pending.price!, true), subscriptionState: state };
}

export const RENEWAL_GRACE_DAYS = 14;
export const COLLECTION_DAYS = [0, 3, 7] as const;
export const OPEN_INVOICE_STATUSES = ['sent', 'viewed', 'partially_paid', 'overdue'] as const;

type Term = { status: string; balanceDueMinor: number; dueDate: string };
export function openTerm(invoice: Term) {
  return invoice.balanceDueMinor > 0 && OPEN_INVOICE_STATUSES.some(status => status === invoice.status);
}
export function overdueDays(dueDate: string, today: string) {
  return (Date.parse(today) - Date.parse(dueDate)) / 86_400_000;
}

// Derive this from issued invoices so payment, credit and void operations clear a
// hold immediately without ever resuming a staff pause or undoing a cancellation.
export function renewalRecovery(terms: (Term & { invoiceNumber: string })[], today: string) {
  const first = terms.filter(i => openTerm(i) && i.dueDate < today).sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0];
  if (!first) return undefined;
  return { invoiceNumber: first.invoiceNumber, dueDate: first.dueDate, suspended: overdueDays(first.dueDate, today) > RENEWAL_GRACE_DAYS };
}

export function renewalReminderDue(
  days: number,
  count: number,
  last: Date | string | null,
  today: string,
  policy: import('./operations.js').NotificationPolicyDto,
) {
  return (
    policy.overdueInvoiceRemindersEnabled &&
    days > 0 &&
    days <= RENEWAL_GRACE_DAYS &&
    (!policy.overdueReminderDaysAfter.length || policy.overdueReminderDaysAfter.includes(days)) &&
    (!policy.maxRemindersPerInvoice || count < policy.maxRemindersPerInvoice) &&
    (!last || overdueDays(new Date(last).toISOString().slice(0, 10), today) >= policy.minDaysBetweenInvoiceReminders)
  );
}

export interface RenewalConsent {
  id: string;
  contactId: string;
  paymentId: string;
  priceId: string;
  amountMinor: number;
  currency: string;
  grantedAt: string;
  withdrawnAt?: string;
}
export const renewalConsentSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('authorize'),
    paymentId: z.uuid(),
    priceId: z.uuid(),
    amountMinor: z.number().int().positive(),
    currency: z.string().length(3),
    confirm: z.literal(true),
  }),
  z.strictObject({ action: z.literal('withdraw'), consentId: z.uuid() }),
]);
export type RenewalDecision = z.infer<typeof renewalConsentSchema>;
export interface PortalRenewal {
  scheduleId: string;
  name: string;
  currency: string;
  amountMinor: number;
  intervalCount: number;
  frequency: string;
  priceId: string;
  consentId?: string;
  paymentId?: string;
  invoiceNumber?: string;
}

export function scheduleCycleMinor(schedule: RecurringInvoiceDto, rates: ReadonlyMap<string, TaxRateDto>) {
  return computeDocumentTotals({
    items: schedule.items.map(item => ({
      ...item,
      taxes: (item.taxRateIds ?? []).flatMap(id => {
        const tax = rates.get(id);
        return tax ? [{ id, name: tax.name, rateBps: tax.rateBps, isCompound: tax.taxType === 'compound', isWithholding: tax.taxType === 'withholding' }] : [];
      }),
    })),
    discountType: schedule.discountType,
    discountValue: schedule.discountValue,
    discountTiming: schedule.discountTiming,
    adjustmentMinor: schedule.adjustmentMinor,
  }).totalMinor;
}

// One row per subscription, excluding independent invoice schedules. A stopped
// schedule retains its last run date internally, but it is not a forecast.
export function subscriptionRows(schedules: RecurringInvoiceDto[]) {
  return schedules
    .filter(r => r.subscriptionPriceId)
    .map(r => {
      const pending = r.subscriptionState?.pending;
      const applies = pending && pending.effectiveDate <= r.nextRunDate;
      const status = r.subscriptionState?.canceledOn
        ? 'Cancelled'
        : r.status === 'completed'
          ? 'Completed'
          : r.status === 'paused'
            ? 'Paused'
            : r.recovery?.suspended
              ? 'On hold'
              : r.recovery
                ? 'Past due'
                : 'Active';
      const due =
        r.status === 'active' &&
        !r.subscriptionState?.canceledOn &&
        !r.recovery?.suspended &&
        (!r.endDate || r.endDate >= r.nextRunDate) &&
        (r.maxOccurrences === null || r.occurrencesGenerated < r.maxOccurrences) &&
        !(applies && (pending.action === 'cancel' || pending.action === 'pause'));
      const price = applies ? pending.price : undefined;
      return {
        id: r.id,
        customer: r.customerName || r.customerId,
        plan: r.title,
        status,
        change: pending ? pending.action + ' · ' + pending.effectiveDate : '',
        nextBill: due ? r.nextRunDate : null,
        amountMinor: due ? (price?.amountMinor ?? r.items[0]?.unitPriceMinor ?? 0) : null,
        currency: r.currency,
        frequency: price?.frequency ?? r.frequency,
        intervalCount: price?.intervalCount ?? r.intervalCount,
        type: r.occurrencesGenerated ? 'Renewal' : 'First bill',
        endDate: r.endDate,
      };
    });
}
export type SubscriptionRow = ReturnType<typeof subscriptionRows>[number];

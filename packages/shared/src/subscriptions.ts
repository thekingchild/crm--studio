import { z } from 'zod';
import { advanceRecurringRunDate, RECURRING_FREQUENCIES, type RecurringFrequency, type RecurringInvoiceDto } from './billing.js';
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
  schedule: Pick<RecurringInvoiceDto, 'status' | 'subscriptionPriceId' | 'firstBillDate' | 'maxOccurrences' | 'endDate'>,
  today: string,
) {
  if (schedule.status !== 'active') return false;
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
export interface SubscriptionState {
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

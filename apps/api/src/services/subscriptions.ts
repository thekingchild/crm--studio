import type { SubscriptionChangeStore } from './subscription-changes.js';
import { createHash, randomUUID } from 'node:crypto';
import {
  subscriptionItems,
  subscriptionTermDate,
  type ContractDto,
  type RenewalConsent,
  type PlanPrice,
  type PublishPrice,
  type RecurringInvoiceDto,
  type SubscriptionActivation,
  type SubscriptionInput,
  type SubscriptionPreview,
} from '@crm-studio/shared';
import { addDaysIso } from './billing-helpers.js';
import { BillingError } from './billing-store.js';
import type { EngagementStore } from './engagement-store.js';

export interface RenewalAccount {
  scheduleId: string;
  price: PlanPrice;
  active: boolean;
  consent: RenewalConsent | null;
}
export interface SubscriptionStore extends SubscriptionChangeStore {
  renewalAccounts(workspaceId: string, customerId: string): Promise<RenewalAccount[]>;
  saveRenewalConsent(workspaceId: string, customerId: string, scheduleId: string, expected: RenewalConsent | null, next: RenewalConsent): Promise<boolean>;

  listPrices(workspaceId: string): Promise<PlanPrice[]>;
  publishPrice(workspaceId: string, actorId: string, input: PublishPrice): Promise<PlanPrice>;
  reviewSubscription(
    workspaceId: string,
    actorId: string,
    input: SubscriptionInput | SubscriptionActivation,
    engagement: EngagementStore,
  ): Promise<SubscriptionPreview & { scheduleId?: string }>;
}

export function stalePrice(): never {
  throw new BillingError(409, 'STALE_PRICE', 'Plan changed or already exists. Refresh and select the latest price.');
}

export function duplicateSubscription(): never {
  throw new BillingError(409, 'ALREADY_ACTIVATED', 'This subscription or contract has already been activated. Check recurring schedules.');
}

export function newPrice({ previousPriceId, ...terms }: PublishPrice, latest?: PlanPrice): PlanPrice {
  if (latest?.id !== previousPriceId) stalePrice();
  return { ...terms, id: randomUUID(), version: (latest?.version ?? 0) + 1 };
}

type Contract = Pick<ContractDto, 'customerId' | 'contractNumber' | 'startDate' | 'endDate' | 'currency' | 'documentHash' | 'projectId'> & { status: string };

export function reviewTerms(
  workspaceId: string,
  actorId: string,
  input: SubscriptionInput | SubscriptionActivation,
  price: PlanPrice | undefined,
  customerName: string | undefined,
  contract?: Contract | null,
): SubscriptionPreview {
  if (!price || !customerName || (input.contractId && (!contract || contract.customerId !== input.customerId))) {
    throw new BillingError(404, 'SUBSCRIPTION_SOURCE', 'Customer, plan or contract not found.');
  }
  const firstBillDate = addDaysIso(input.startDate, price.trialDays);
  if (
    contract &&
    (!['signed', 'active', 'expiring_soon'].includes(contract.status) ||
      contract.currency !== price.currency ||
      contract.startDate > input.startDate ||
      (contract.endDate && firstBillDate > contract.endDate))
  ) {
    throw new BillingError(409, 'CONTRACT_TERMS', 'Use a signed or active contract with matching currency and dates covering the start and first invoice.');
  }
  const next = subscriptionTermDate(firstBillDate, price.frequency, price.intervalCount, 1);
  const terms = {
    price,
    customerName,
    contractNumber: contract?.contractNumber ?? null,
    firstBillDate,
    dueDate: addDaysIso(firstBillDate, 14),
    endDate: contract?.endDate ?? null,
    nextBillDate: price.renewal === 'single_term' || (contract?.endDate && next > contract.endDate) ? null : next,
  };
  const previewToken = createHash('sha256')
    .update(
      JSON.stringify([
        workspaceId,
        actorId,
        input.customerId,
        input.startDate,
        input.contractId,
        contract?.documentHash,
        contract?.status,
        contract?.projectId,
        terms,
      ]),
    )
    .digest('hex');
  if ('previewToken' in input) {
    if (input.contractId && !input.confirmConversion) throw new BillingError(400, 'CONFIRM_CONVERSION', 'Confirm contract conversion before activation.');
    if (input.previewToken !== previewToken) throw new BillingError(409, 'STALE_PREVIEW', 'Terms changed. Preview again before activation.');
  }
  return { ...terms, previewToken };
}

export function subscriptionSchedule(input: SubscriptionInput, preview: SubscriptionPreview, projectId?: string | null) {
  const { price, firstBillDate, endDate } = preview;
  return {
    id: randomUUID(),
    customerId: input.customerId,
    projectId: projectId ?? null,
    title: price.name,
    subscriptionPriceId: price.id,
    subscriptionStartDate: input.startDate,
    firstBillDate,
    frequency: price.frequency,
    intervalCount: price.intervalCount,
    nextRunDate: firstBillDate,
    endDate,
    maxOccurrences: price.renewal === 'single_term' ? 1 : null,
    occurrencesGenerated: 0,
    status: 'active',
    currency: price.currency,
    dueDays: 14,
    autoSend: false,
    templateKey: 'studio_minimal',
    discountType: 'none',
    discountTiming: 'before_tax',
    discountValue: 0,
    adjustmentMinor: 0,
    notes: '',
    terms: '',
    items: subscriptionItems(price),
    lastGeneratedInvoiceId: null,
    lastRunAt: null,
    createdAt: new Date().toISOString(),
  } satisfies RecurringInvoiceDto;
}

import { createHash } from 'node:crypto';
import {
  prorateSubscription,
  subscriptionDate,
  switchSubscriptionPrice,
  type AcceptedSubscriptionChange,
  type AcceptSubscriptionChange,
  type InvoiceDto,
  type PlanPrice,
  type PortalOffers,
  type PortalSubscription,
  type RecurringInvoiceDto,
  type SubscriptionChange,
  type SubscriptionChangePreview,
  type SubscriptionState,
} from '@crm-studio/shared';
import { daysBetweenIso, todayIso } from './billing-helpers.js';
import { BillingError, type BillingStore } from './billing-store.js';

export interface ChangeRequest {
  workspaceId: string;
  scheduleId: string;
  actorId: string;
  canCredit: boolean;
  portalCustomerId?: string;
  input: SubscriptionChange | AcceptSubscriptionChange;
}
export interface SubscriptionChangeStore {
  setPortalOffers(workspaceId: string, scheduleId: string, actorId: string, input: PortalOffers): Promise<void>;
  changeSubscription(request: ChangeRequest): Promise<SubscriptionChangePreview | AcceptedSubscriptionChange>;
  subscriptionChangesForReport(workspaceId: string): Promise<AcceptedSubscriptionChange[]>;
  subscriptionHistory(workspaceId: string, scheduleId: string): Promise<AcceptedSubscriptionChange[]>;
}
export function changeConflict(message: string): never {
  throw new BillingError(409, 'SUBSCRIPTION_CONFLICT', message);
}
export function subscriptionMissing(): never {
  throw new BillingError(404, 'SUBSCRIPTION_NOT_FOUND', 'Subscription not found.');
}
function requireCredit(request: ChangeRequest, creditMinor: number) {
  if (creditMinor && !request.canCredit) throw new BillingError(403, 'FORBIDDEN', 'Credit note read and write access required for this adjustment.');
}
export function replayChange(request: ChangeRequest, prior: AcceptedSubscriptionChange) {
  const input = request.input;
  if (
    !('previewToken' in input) ||
    prior.requestId !== input.requestId ||
    prior.actorId !== request.actorId ||
    prior.portalCustomerId !== request.portalCustomerId ||
    prior.previewToken !== input.previewToken ||
    prior.input.action !== input.action ||
    prior.input.timing !== input.timing ||
    prior.input.targetPriceId !== input.targetPriceId ||
    prior.input.renewal !== input.renewal
  )
    changeConflict('This request ID has already been used for a different change.');
  requireCredit(request, prior.creditMinor);
  return request.portalCustomerId ? { ...prior, replayed: true } : prior;
}

type Source = Pick<
  InvoiceDto,
  'id' | 'customerId' | 'recurringScheduleId' | 'totalMinor' | 'taxTotalMinor' | 'issueDate' | 'currency' | 'liveTax' | 'pdfVersion' | 'exchangeRateMicros'
> & { status: string };
type Schedule = Pick<
  RecurringInvoiceDto,
  | 'id'
  | 'customerId'
  | 'projectId'
  | 'subscriptionPriceId'
  | 'subscriptionState'
  | 'firstBillDate'
  | 'nextRunDate'
  | 'endDate'
  | 'occurrencesGenerated'
  | 'maxOccurrences'
  | 'intervalCount'
  | 'lastGeneratedInvoiceId'
  | 'currency'
> & { status: string; frequency: string };

function hasRenewal(row: Schedule) {
  return (
    row.status === 'active' &&
    (!row.endDate || row.nextRunDate <= row.endDate) &&
    (row.maxOccurrences === null || row.occurrencesGenerated < row.maxOccurrences)
  );
}

function latestPrices(prices: PlanPrice[]) {
  const latest = new Map<string, PlanPrice>();
  for (const price of prices) if (price.version > (latest.get(price.name)?.version ?? 0)) latest.set(price.name, price);
  return [...latest.values()];
}

export function updateOffers(row: Schedule, input: PortalOffers, prices: PlanPrice[]): SubscriptionState {
  const { revision, allowCancel, targetPriceIds } = input;
  if ((row.subscriptionState?.revision ?? 0) !== revision || !hasRenewal(row) || row.subscriptionState?.pending)
    changeConflict('Subscription changed. Reopen the subscription and review the options.');
  const current = prices.find(p => p.id === (row.subscriptionState?.currentPriceId ?? row.subscriptionPriceId));
  const available = new Set(
    latestPrices(prices)
      .filter(p => p.currency === row.currency && p.amountMinor !== current?.amountMinor)
      .map(p => p.id),
  );
  if (!current || targetPriceIds.some(id => !available.has(id))) changeConflict('Choose current prices in the subscription currency.');
  return { ...row.subscriptionState, revision: revision + 1, portalOffers: { allowCancel, targetPriceIds: [...new Set(targetPriceIds)] } };
}

// Validate the allowlist before looking up a requested price, including guessed staff-only IDs.
export function checkPortalOffer(request: ChangeRequest, row: Schedule) {
  if (!request.portalCustomerId) return;
  const { action, timing, targetPriceId } = request.input;
  const offers = row.subscriptionState?.portalOffers;
  const allowed =
    action === 'cancel'
      ? !targetPriceId && offers?.allowCancel
      : (action === 'upgrade' || action === 'downgrade') && targetPriceId && offers?.targetPriceIds.includes(targetPriceId);
  if (!hasRenewal(row) || row.subscriptionState?.pending || !allowed || timing !== 'renewal') {
    if ('previewToken' in request.input) changeConflict('Options changed. Review the subscription again.');
    throw new BillingError(403, 'PORTAL_CHANGE_DENIED', 'This option is unavailable. Contact billing for help.');
  }
}

export function portalTerms(rows: RecurringInvoiceDto[], prices: PlanPrice[], canApprove: boolean): PortalSubscription[] {
  const byId = new Map(prices.map(p => [p.id, p]));
  const latest = latestPrices(prices);
  const today = todayIso();
  return rows.flatMap(row => {
    if (!row.subscriptionPriceId || !row.subscriptionStartDate || !row.firstBillDate) return [];
    const state = row.subscriptionState;
    const current = byId.get(state?.currentPriceId ?? row.subscriptionPriceId);
    if (!current) return [];
    const pending = state?.pending;
    const due = hasRenewal(row) && pending?.action !== 'pause' && pending?.action !== 'cancel';
    const offers = canApprove && hasRenewal(row) && row.nextRunDate >= today && !pending ? state?.portalOffers : undefined;
    return [
      {
        scheduleId: row.id,
        current,
        startDate: row.subscriptionStartDate,
        firstBillDate: row.firstBillDate,
        endDate: row.endDate,
        status: state?.canceledOn ? 'canceled' : row.recovery?.suspended ? 'suspended' : row.status,
        repeats: row.maxOccurrences === null,
        pending,
        canceledOn: state?.canceledOn,
        nextBillDate: due ? row.nextRunDate : null,
        nextAmountMinor: due ? (pending?.price ?? current).amountMinor : 0,
        allowCancel: !!offers?.allowCancel,
        prices: offers
          ? latest.filter(p => offers.targetPriceIds.includes(p.id) && p.currency === current.currency && p.amountMinor !== current.amountMinor)
          : [],
      },
    ];
  });
}

export function calculateChange(request: ChangeRequest, row: Schedule, current: PlanPrice, target: PlanPrice | null, source: Source | null) {
  const today = todayIso();
  const { action, timing, targetPriceId, renewal } = request.input;
  const priceChange = action === 'upgrade' || action === 'downgrade';
  const later = timing === 'renewal';
  const count = row.occurrencesGenerated;
  const state: SubscriptionState = { ...row.subscriptionState, revision: (row.subscriptionState?.revision ?? 0) + 1 };
  // A grant applies to these terms only. Staff must review it again after a change.
  delete state.portalOffers;
  const patch: Partial<RecurringInvoiceDto> = { subscriptionState: state };
  const pending = state.pending;
  if (!row.subscriptionPriceId || !row.firstBillDate) subscriptionMissing();
  if (state.canceledOn) changeConflict('This subscription is canceled.');
  if (pending && !(pending.action === 'cancel' && action === 'renew') && !(pending.action === 'pause' && action === 'resume'))
    changeConflict('A change is already scheduled for ' + pending.effectiveDate + '.');
  if (pending && pending.effectiveDate <= today) changeConflict('Run due schedules before changing this subscription.');
  if (row.status === 'completed' && action !== 'renew') changeConflict('This subscription has completed.');
  if (row.status === 'paused' && action !== 'resume' && action !== 'cancel') changeConflict('Resume the subscription first.');
  if (row.status === 'active' && row.nextRunDate < today) changeConflict('Run overdue terms before changing the subscription.');
  if (row.endDate && today > row.endDate) changeConflict('The contract has ended.');
  if (priceChange !== !!targetPriceId || (action === 'renew') !== !!renewal || ((action === 'resume' || action === 'renew') && later))
    throw new BillingError(400, 'CHANGE_INPUT', 'Check the action, timing and price selection.');
  if (priceChange) {
    if (!target || target.id !== targetPriceId) throw new BillingError(404, 'UNKNOWN_PRICE', 'Target price not found.');
    if (target.currency !== current.currency) changeConflict('Select a price in the subscription currency.');
    if (!later && (target.frequency !== current.frequency || target.intervalCount !== current.intervalCount))
      changeConflict('A different billing interval must start at renewal.');
    if (action === 'upgrade' ? target.amountMinor <= current.amountMinor : target.amountMinor >= current.amountMinor)
      changeConflict('Select a ' + (action === 'upgrade' ? 'higher' : 'lower') + ' price per term.');
  }

  const effectiveDate = later ? row.nextRunDate : today;
  const termStart = count && count > (state.anchorCount ?? 0) ? subscriptionDate(row, count - 1) : null;
  const termDays = termStart ? daysBetweenIso(termStart, row.nextRunDate) : 0;
  const remainingDays = termStart ? Math.max(0, daysBetweenIso(effectiveDate, row.nextRunDate)) : 0;
  let amount = 0;
  if (!later && (priceChange || action === 'cancel') && remainingDays > 0) {
    if (!termStart || today < termStart) changeConflict('A later term has already been billed.');
    const expected = state.adjustedTerm?.invoiceId === row.lastGeneratedInvoiceId ? state.adjustedTerm?.originalMinor : current.amountMinor;
    if (
      !source ||
      source.id !== row.lastGeneratedInvoiceId ||
      source.customerId !== row.customerId ||
      source.recurringScheduleId !== row.id ||
      source.status === 'void' ||
      source.issueDate !== termStart ||
      source.currency !== current.currency ||
      source.totalMinor !== expected ||
      source.taxTotalMinor ||
      source.liveTax
    )
      changeConflict('Check the current term invoice. Voided, repriced or taxed terms cannot be prorated automatically.');
    amount = prorateSubscription(current.amountMinor, target?.amountMinor ?? 0, remainingDays, termDays);
    state.adjustedTerm = { invoiceId: source.id, originalMinor: source.totalMinor };
  }
  if (action === 'resume') {
    if (row.status !== 'paused' && pending?.action !== 'pause') changeConflict('There is no pause to resume.');
    delete state.pending;
    patch.status = 'active';
    if (row.nextRunDate < today) {
      patch.nextRunDate = today;
      state.anchorDate = today;
      state.anchorCount = count;
    }
  } else if (action === 'renew') {
    if (row.endDate && row.nextRunDate > row.endDate) changeConflict('Renewal would exceed the contract end date.');
    if (row.nextRunDate < today) changeConflict('The renewal date has passed. Start a new subscription.');
    patch.maxOccurrences = renewal === 'once' ? count + 1 : null;
    if (!pending && patch.maxOccurrences === row.maxOccurrences) changeConflict('This renewal setting is already active.');
    delete state.pending;
    patch.status = 'active';
  } else if (later) {
    if (row.status !== 'active') changeConflict('Only active subscriptions can change at renewal.');
    state.pending = { action, effectiveDate, ...(target ? { price: target } : {}) };
  } else if (action === 'pause') {
    patch.status = 'paused';
  } else if (action === 'cancel') {
    state.canceledOn = today;
    patch.status = 'completed';
  } else if (target) {
    Object.assign(patch, switchSubscriptionPrice(row, state, target, false));
    if (patch.maxOccurrences === count) patch.status = 'completed';
  }
  const stops = action === 'cancel' || action === 'pause' || patch.status === 'completed';
  const nextBillDate = stops ? null : (patch.nextRunDate ?? row.nextRunDate);
  const input: SubscriptionChange = { action, timing, ...(targetPriceId ? { targetPriceId } : {}), ...(renewal ? { renewal } : {}) };
  const calculation = {
    scheduleId: row.id,
    input,
    current,
    target,
    effectiveDate,
    termStart,
    termEnd: row.nextRunDate,
    termDays,
    remainingDays,
    creditMinor: amount < 0 ? -amount : 0,
    chargeMinor: amount > 0 ? amount : 0,
    taxMinor: 0,
    rounding: 'half_up' as const,
    nextBillDate,
    nextAmountMinor: nextBillDate ? (target ?? current).amountMinor : 0,
    sourceInvoiceId: source?.id ?? null,
  };
  requireCredit(request, calculation.creditMinor);
  const previewToken = createHash('sha256')
    .update(
      JSON.stringify([
        request.workspaceId,
        request.actorId,
        ...(request.portalCustomerId ? ['portal', request.portalCustomerId] : []),
        row.customerId,
        state.revision,
        row.status,
        row.maxOccurrences,
        row.endDate,
        count,
        source?.pdfVersion,
        source?.status,
        source?.exchangeRateMicros,
        calculation,
      ]),
    )
    .digest('hex');
  if ('previewToken' in request.input && previewToken !== request.input.previewToken) changeConflict('This preview is stale. Review the change again.');
  return { preview: { ...calculation, previewToken }, patch };
}

// SUB01 prices have no tax lines. Adjustments use that same basis and remain drafts for the normal review and release workflow.
export async function acceptChange(
  store: BillingStore,
  request: ChangeRequest,
  row: Schedule,
  preview: SubscriptionChangePreview,
  source: Source | null,
): Promise<AcceptedSubscriptionChange> {
  const { workspaceId, actorId, input } = request;
  if (!('requestId' in input)) throw new Error('Missing change request ID');
  const amount = preview.creditMinor || preview.chargeMinor;
  let adjustment: AcceptedSubscriptionChange['adjustment'] = null;
  if (amount) {
    const reason = 'Subscription ' + input.action + ' · ' + preview.current.name + ' · ' + preview.remainingDays + '/' + preview.termDays + ' days';
    const body = {
      customerId: row.customerId,
      currency: row.currency,
      exchangeRateMicros: source?.exchangeRateMicros,
      issueDate: preview.effectiveDate,
      items: [{ name: reason, description: 'Term ending ' + preview.termEnd, quantity: 1, unitPriceMinor: amount }],
      status: 'draft' as const,
    };
    if (preview.creditMinor) {
      const credit = await store.createCreditNote(workspaceId, actorId, { ...body, sourceInvoiceId: preview.sourceInvoiceId, reason });
      adjustment = { kind: 'credit_note', id: credit.id, number: credit.creditNoteNumber };
    } else {
      const invoice = await store.createInvoice(workspaceId, actorId, { ...body, projectId: row.projectId, internalNotes: 'Subscription ' + row.id });
      adjustment = { kind: 'invoice', id: invoice.id, number: invoice.invoiceNumber };
    }
  }
  return {
    ...preview,
    ...(request.portalCustomerId ? { portalCustomerId: request.portalCustomerId } : {}),
    requestId: input.requestId,
    acceptedAt: new Date().toISOString(),
    actorId,
    adjustment,
  };
}

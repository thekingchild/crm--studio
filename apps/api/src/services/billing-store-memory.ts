import { restoreInvoiceState } from './billing-helpers.js';
import { correctionBlock } from './correction-guard.js';
import type { AuthStore } from './auth-store.js';
import { activationEvent, renewalEvent, statusEvent, holdTransition, type SubscriptionEvent } from '@crm-studio/shared';
import { renewalRecovery, renewalReminderDue, DEFAULT_NOTIFICATION_POLICY, type RenewalConsent } from '@crm-studio/shared';
import type { RenewalAccount } from './subscriptions.js';
import type { AcceptedSubscriptionChange } from '@crm-studio/shared';
import type { PortalOffers } from '@crm-studio/shared';
import {
  acceptChange,
  calculateChange,
  checkPortalOffer,
  updateOffers,
  changeConflict,
  replayChange,
  subscriptionMissing,
  type ChangeRequest,
} from './subscription-changes.js';
import type { EngagementStore } from './engagement-store.js';
import { duplicateSubscription, newPrice, reviewTerms, stalePrice, subscriptionSchedule } from './subscriptions.js';
import {
  dueSubscriptionChange,
  subscriptionDate,
  type PlanPrice,
  type PublishPrice,
  type SubscriptionInput,
  type SubscriptionActivation,
} from '@crm-studio/shared';
import { validPaymentBank } from './payment-mapping.js';
import type { AccountingEvent, MemoryAccountingStore } from './accounting-store.js';
import { MemoryFinanceStore, type FinanceStore } from '@crm-studio/db';
import { governedDiscount, authorizeDocument, checkPublicPricing, checkOccurrence, PendingOccurrence } from './finance-approvals.js';
import { billableExpensePrice } from './billing-helpers.js';
import { randomUUID } from 'node:crypto';
import {
  DOCUMENT_TYPES,
  computeEstimateDepositMinor,
  expandRecurringPlaceholders,
  formatDocumentNumber,
  getResetPeriodKey,
  shouldResetCounter,
  type BillingBrandingDto,
  type BillingDocType,
  type BillingReminderDto,
  type CatalogItemDto,
  type CreditAllocationDto,
  type CreditNoteDto,
  type CreditRefundDto,
  type DocumentCommentDto,
  type DocumentLineItemInput,
  type DocumentNumberingConfigDto,
  type DocumentType,
  type EstimateDepositType,
  type EstimateDto,
  type InvoiceDto,
  type OfflinePaymentMethodDto,
  type PaymentScheduleItemDto,
  type PublicCreditNotePayload,
  type PublicDocumentCustomerDto,
  type PublicDocumentWorkspaceDto,
  type PublicEstimatePayload,
  type PublicInvoicePayload,
  type RecurringFrequency,
  type RecurringInvoiceDto,
  type RecurringStatus,
  type TaxRateDto,
  type TaxType,
  type UnbilledItemsPayload,
  type WorkspaceCurrencyDto,
} from '@crm-studio/shared';
import { generateOpaqueToken } from '../lib/crypto.js';
import type { CrmStore } from './crm-store.js';
import type { PmStore } from './pm-store.js';
import {
  DEFAULT_BILLING_BRANDING,
  DEFAULT_CATALOG_ITEMS,
  DEFAULT_TAX_RATES,
  addDaysIso,
  advanceRecurringDate,
  buildNumberingPreview,
  daysBetweenIso,
  getDefaultCurrenciesForWorkspace,
  getDefaultNumberingConfig,
  resolveLineItemsAndTotals,
  todayIso,
} from './billing-helpers.js';
import {
  BillingError,
  type BillingStore,
  type CreateCreditNoteInput,
  type CreateEstimateInput,
  type CreateInvoiceInput,
  type CreateRecurringInvoiceInput,
  type DocumentRenderEnvelope,
  type UpdateCreditNoteInput,
  type UpdateInvoiceInput,
} from './billing-store.js';

type Scoped<T> = T & { workspaceId: string };

function balanceEffect(account: string, before: number, after: number) {
  return { account, amount: String(after - before), balanceBefore: String(before), balanceAfter: String(after) };
}
type DocumentRecord = Scoped<InvoiceDto | CreditNoteDto>;
export class MemoryBillingStore implements BillingStore {
  publishSubscription?: (workspaceId: string, event?: SubscriptionEvent) => Promise<void>;
  ledger?: MemoryAccountingStore;
  private stagedEvents?: { event: AccountingEvent; channel?: string }[];
  private async capture(
    doc: DocumentRecord,
    sourceType: string,
    sourceId: string,
    voucher: string,
    postingDate: string,
    effects: AccountingEvent['effects'],
    channel?: string,
  ) {
    if (!this.ledger) return;
    const event: AccountingEvent = {
      id: randomUUID(),
      workspaceId: doc.workspaceId,
      sourceId,
      sourceType,
      voucher,
      postingDate,
      currency: doc.currency,
      exchangeRateMicros: String(doc.exchangeRateMicros),
      effects,
      createdAt: new Date().toISOString(),
      processedAt: null,
      effectivePostingDate: null,
      error: null,
    };
    if (this.stagedEvents) this.stagedEvents.push({ event, channel });
    else this.ledger.enqueue(event, channel);
  }
  private async recordDocument(doc: DocumentRecord, previous?: DocumentRecord, voiding = false, fundingChannel?: string) {
    const invoice = 'invoiceNumber' in doc;
    const active = (d?: DocumentRecord) => (d && d.status !== 'draft' && d.status !== 'void' ? d : undefined);
    const prior = active(voiding ? doc : previous);
    const current = voiding ? undefined : active(doc);
    const total = (current?.totalMinor ?? 0) - (prior?.totalMinor ?? 0);
    const tax = (current?.taxTotalMinor ?? 0) - (prior?.taxTotalMinor ?? 0);
    if (!total && !tax) return;
    const taxAccount = doc.liveTax ? 'tax:' + doc.liveTax.rules.vatAccountId : 'taxPayable';
    const balance = (d?: DocumentRecord) => (d ? ('invoiceNumber' in d ? d.balanceDueMinor : -d.remainingMinor) : 0);
    const effects = [
      balanceEffect(invoice ? 'receivable' : 'customerCredit', balance(prior), balance(current)),
      {
        ...(doc.postingAccountId ? { ledgerId: doc.postingAccountId } : {}),
        account: invoice ? 'revenue' : (doc.fundingAccount ?? 'return'),
        amount: String(invoice ? tax - total : total - tax),
      },
      { account: taxAccount, amount: String(invoice ? -tax : tax) },
    ];
    if (invoice && doc.liveTax) effects.push({ account: 'tax:' + doc.liveTax.rules.whtAccountId, amount: '0' });
    await this.capture(
      doc,
      invoice ? 'invoice' : 'credit_note',
      doc.id,
      invoice ? doc.invoiceNumber : doc.creditNoteNumber,
      prior ? todayIso() : doc.issueDate,
      effects,
      fundingChannel,
    );
  }
  private numbering = new Map<string, Scoped<Omit<DocumentNumberingConfigDto, 'preview'>>>();
  private issuedNumbers = new Map<string, Set<string>>();
  private branding = new Map<string, BillingBrandingDto>();
  private taxes: Array<Scoped<TaxRateDto>> = [];
  private currencies: Array<Scoped<WorkspaceCurrencyDto>> = [];
  private catalog: Array<Scoped<CatalogItemDto>> = [];
  private invoicesList: Array<Scoped<InvoiceDto>> = [];
  private convertedInvoiceIds = new Set<string>();

  privacyInvoices(ws: string, customerId: string) {
    return this.invoicesList.filter(i => i.workspaceId === ws && i.customerId === customerId).map(({ id, invoiceNumber }) => ({ id, invoiceNumber }));
  }

  private readonly recurringInFlight = new Set<string>();
  private recurringList: Array<Scoped<RecurringInvoiceDto> & { createdById: string; editedById?: string; updatedAt?: string }> = [];
  private estimatesList: Array<Scoped<EstimateDto>> = [];
  private creditNotesList: Array<Scoped<CreditNoteDto>> = [];
  private allocations: Array<Scoped<CreditAllocationDto>> = [];
  private refunds: Array<Scoped<CreditRefundDto>> = [];
  private comments: Array<Scoped<DocumentCommentDto>> = [];
  private reminders: Array<Scoped<BillingReminderDto>> = [];
  private offlineMethodsProvider: ((workspaceId: string, currency: string) => Promise<OfflinePaymentMethodDto[]>) | null = null;

  constructor(
    private readonly crmStore: CrmStore,
    private readonly pmStore: PmStore,
    readonly finance: FinanceStore = new MemoryFinanceStore(),
    private readonly authStore?: AuthStore,
  ) {}

  capturePaymentBatchState() {
    return {
      numbering: this.numbering,
      issuedNumbers: this.issuedNumbers,
      branding: this.branding,
      taxes: this.taxes,
      currencies: this.currencies,
      invoicesList: this.invoicesList,
      creditNotesList: this.creditNotesList,
    };
  }

  cloneForPaymentBatch() {
    const staged = new MemoryBillingStore(this.crmStore, this.pmStore);
    Object.assign(staged, this, structuredClone(this.capturePaymentBatchState()));
    staged.stagedEvents = [];
    return staged;
  }

  commitPaymentBatch(staged: MemoryBillingStore) {
    Object.assign(this, staged.capturePaymentBatchState());
    for (const { event, channel } of staged.stagedEvents ?? []) this.ledger?.enqueue(event, channel);
  }

  setOfflineMethodsProvider(fn: (workspaceId: string, currency: string) => Promise<OfflinePaymentMethodDto[]>): void {
    this.offlineMethodsProvider = fn;
  }

  journalSeries(workspaceId: string) {
    this.ensureNumberingDefaults(workspaceId);
    return this.numbering.get(workspaceId + ':journal')!;
  }

  private ensureNumberingDefaults(workspaceId: string) {
    for (const docType of DOCUMENT_TYPES) {
      const key = `${workspaceId}:${docType}`;
      if (!this.numbering.has(key)) {
        const def = getDefaultNumberingConfig(docType);
        this.numbering.set(key, {
          id: randomUUID(),
          workspaceId,
          documentType: docType,
          ...def,
          nextSequence: 1,
          lastResetPeriod: getResetPeriodKey(def.resetCycle),
          updatedAt: new Date().toISOString(),
        });
      }
    }
  }

  private async getWorkspaceInfo(workspaceId: string) {
    const boot = await this.pmStore.getBootstrap(workspaceId, '');
    return boot.workspace;
  }

  private async ensureTaxDefaults(workspaceId: string): Promise<TaxRateDto[]> {
    const existing = this.taxes.filter(t => t.workspaceId === workspaceId);
    if (existing.length > 0) return existing.map(({ workspaceId: _w, ...dto }) => dto);
    const created: Array<Scoped<TaxRateDto>> = DEFAULT_TAX_RATES.map(t => ({
      id: randomUUID(),
      workspaceId,
      ...t,
      isActive: true,
      createdAt: new Date().toISOString(),
    }));
    this.taxes.push(...created);
    return created.map(({ workspaceId: _w, ...dto }) => dto);
  }

  private async ensureCurrencyDefaults(workspaceId: string): Promise<WorkspaceCurrencyDto[]> {
    const existing = this.currencies.filter(c => c.workspaceId === workspaceId);
    if (existing.length > 0) return existing.map(({ workspaceId: _w, ...dto }) => dto);
    const ws = await this.getWorkspaceInfo(workspaceId);
    const created: Array<Scoped<WorkspaceCurrencyDto>> = getDefaultCurrenciesForWorkspace(ws.defaultCurrency).map(c => ({
      id: randomUUID(),
      workspaceId,
      ...c,
      updatedAt: new Date().toISOString(),
    }));
    this.currencies.push(...created);
    return created.map(({ workspaceId: _w, ...dto }) => dto);
  }

  private async ensureCatalogDefaults(workspaceId: string): Promise<CatalogItemDto[]> {
    const existing = this.catalog.filter(c => c.workspaceId === workspaceId);
    if (existing.length > 0) return existing.map(({ workspaceId: _w, ...dto }) => dto);
    const ws = await this.getWorkspaceInfo(workspaceId);
    const taxes = await this.ensureTaxDefaults(workspaceId);
    const defaultTax = taxes.find(t => t.isDefault);
    const created: Array<Scoped<CatalogItemDto>> = DEFAULT_CATALOG_ITEMS.map(item => ({
      id: randomUUID(),
      workspaceId,
      ...item,
      currency: ws.defaultCurrency || 'NGN',
      defaultTaxRateIds: defaultTax ? [defaultTax.id] : [],
      isActive: true,
      createdAt: new Date().toISOString(),
    }));
    this.catalog.push(...created);
    return created.map(({ workspaceId: _w, ...dto }) => dto);
  }

  private async getExchangeRate(workspaceId: string, currencyCode: string, explicitRate?: number): Promise<number> {
    if (explicitRate && explicitRate > 0) return explicitRate;
    const list = await this.ensureCurrencyDefaults(workspaceId);
    const match = list.find(c => c.code === currencyCode.toUpperCase());
    if (!match || match.exchangeRateMicros <= 0) throw new BillingError(400, 'EXCHANGE_RATE_REQUIRED', 'Configure an exchange rate for this currency.');
    return match.exchangeRateMicros;
  }

  private async resolveCustomerNameMap(workspaceId: string): Promise<Map<string, string>> {
    const customers = await this.crmStore.listCustomers(workspaceId);
    return new Map(customers.map(c => [c.id, c.companyName]));
  }

  private async buildPublicWorkspace(workspaceId: string): Promise<PublicDocumentWorkspaceDto> {
    const ws = await this.getWorkspaceInfo(workspaceId);
    const b = await this.getBillingBranding(workspaceId);
    return {
      name: ws.name,
      brandColor: b.brandColor || ws.brandColor,
      logoUrl: b.logoUrl,
      companyAddress: b.companyAddress,
      taxId: b.taxId,
      bankDetails: b.bankDetails,
      footerText: b.footerText,
    };
  }

  private async buildPublicCustomer(workspaceId: string, customerId: string): Promise<PublicDocumentCustomerDto> {
    const cust = await this.crmStore.getCustomerById(workspaceId, customerId);
    if (!cust) {
      return { companyName: 'Customer', email: '', phone: '', taxId: '', billingAddress: {} };
    }
    return {
      companyName: cust.companyName,
      email: cust.email,
      phone: cust.phone,
      taxId: cust.taxId,
      billingAddress: cust.billingAddress as Record<string, string>,
    };
  }

  // --- 3.1 Numbering & Branding ---

  async listNumberingConfigs(workspaceId: string): Promise<DocumentNumberingConfigDto[]> {
    this.ensureNumberingDefaults(workspaceId);
    return DOCUMENT_TYPES.map(docType => {
      const row = this.numbering.get(`${workspaceId}:${docType}`)!;
      const { workspaceId: _w, ...rest } = row;
      return { ...rest, preview: buildNumberingPreview(rest) };
    });
  }

  async updateNumberingConfig(
    workspaceId: string,
    documentType: DocumentType,
    input: {
      mode: DocumentNumberingConfigDto['mode'];
      prefix: string;
      suffix: string;
      padding: number;
      randomLength: number;
      customPattern: string;
      resetCycle: DocumentNumberingConfigDto['resetCycle'];
      nextSequence?: number;
    },
  ): Promise<DocumentNumberingConfigDto> {
    this.ensureNumberingDefaults(workspaceId);
    const key = `${workspaceId}:${documentType}`;
    const existing = this.numbering.get(key)!;
    const updated: Scoped<Omit<DocumentNumberingConfigDto, 'preview'>> = {
      ...existing,
      mode: input.mode,
      prefix: input.prefix,
      suffix: input.suffix,
      padding: input.padding,
      randomLength: input.randomLength,
      customPattern: input.customPattern,
      resetCycle: input.resetCycle,
      nextSequence: input.nextSequence ?? existing.nextSequence,
      lastResetPeriod: getResetPeriodKey(input.resetCycle),
      updatedAt: new Date().toISOString(),
    };
    this.numbering.set(key, updated);
    const { workspaceId: _w, ...rest } = updated;
    return { ...rest, preview: buildNumberingPreview(rest) };
  }

  async allocateDocumentNumber(workspaceId: string, documentType: DocumentType, opts?: { clientCode?: string; date?: Date }): Promise<string> {
    this.ensureNumberingDefaults(workspaceId);
    const key = `${workspaceId}:${documentType}`;
    const cfg = this.numbering.get(key)!;
    const now = opts?.date ?? new Date();

    const period = getResetPeriodKey(cfg.resetCycle, now);
    if (shouldResetCounter(cfg.resetCycle, cfg.lastResetPeriod, now)) {
      cfg.nextSequence = 1;
      cfg.lastResetPeriod = period;
    } else if (period && !cfg.lastResetPeriod) {
      cfg.lastResetPeriod = period;
    }

    let issued = this.issuedNumbers.get(key);
    if (!issued) {
      issued = new Set();
      this.issuedNumbers.set(key, issued);
    }

    for (let attempt = 0; attempt < 25; attempt++) {
      const seq = cfg.nextSequence;
      const candidate = formatDocumentNumber(cfg, {
        sequenceNumber: seq,
        date: now,
        clientCode: opts?.clientCode,
      });
      if (!issued.has(candidate)) {
        issued.add(candidate);
        if (cfg.mode !== 'random_alnum' && cfg.mode !== 'random_numeric') {
          cfg.nextSequence = seq + 1;
        }
        cfg.updatedAt = new Date().toISOString();
        return candidate;
      }
      if (cfg.mode !== 'random_alnum' && cfg.mode !== 'random_numeric') {
        cfg.nextSequence = seq + 1;
      }
    }

    throw new BillingError(409, 'NUMBER_COLLISION', `Unable to allocate unique ${documentType} number after retries`);
  }

  async getBillingBranding(workspaceId: string): Promise<BillingBrandingDto> {
    if (this.authStore) {
      const ws = await this.authStore.getWorkspaceById(workspaceId);
      return {
        ...DEFAULT_BILLING_BRANDING,
        brandColor: ws?.brandColor ?? DEFAULT_BILLING_BRANDING.brandColor,
        logoUrl: ws?.logoUrl ?? null,
        taxId: ws?.taxId ?? '',
        ...(ws?.settingsJson.billingBranding as Partial<BillingBrandingDto>),
      };
    }
    const existing = this.branding.get(workspaceId);
    if (existing) return existing;
    const ws = await this.getWorkspaceInfo(workspaceId);
    const initial: BillingBrandingDto = {
      ...DEFAULT_BILLING_BRANDING,
      brandColor: ws.brandColor || DEFAULT_BILLING_BRANDING.brandColor,
    };
    this.branding.set(workspaceId, initial);
    return initial;
  }

  async updateBillingBranding(workspaceId: string, patch: Partial<BillingBrandingDto>): Promise<BillingBrandingDto> {
    const current = await this.getBillingBranding(workspaceId);
    const updated: BillingBrandingDto = { ...current, ...patch };
    if (this.authStore) await this.authStore.updateWorkspaceSettings(workspaceId, settings => ({ ...settings, billingBranding: updated }));
    else this.branding.set(workspaceId, updated);
    // Invalidate PDF cache versions for all workspace documents
    for (const inv of this.invoicesList) if (inv.workspaceId === workspaceId) inv.pdfVersion += 1;
    for (const est of this.estimatesList) if (est.workspaceId === workspaceId) est.pdfVersion += 1;
    for (const cn of this.creditNotesList) if (cn.workspaceId === workspaceId) cn.pdfVersion += 1;
    return updated;
  }

  // --- 3.2 Taxes, Currencies, Catalog ---

  async listTaxRates(workspaceId: string): Promise<TaxRateDto[]> {
    return this.ensureTaxDefaults(workspaceId);
  }

  async createTaxRate(
    workspaceId: string,
    input: { name: string; code: string; rateBps: number; taxType: TaxType; isDefault: boolean; isActive: boolean; description: string },
  ): Promise<TaxRateDto> {
    await this.ensureTaxDefaults(workspaceId);
    if (input.isDefault) {
      for (const t of this.taxes) if (t.workspaceId === workspaceId) t.isDefault = false;
    }
    const row: Scoped<TaxRateDto> = {
      id: randomUUID(),
      workspaceId,
      ...input,
      code: input.code.toUpperCase(),
      createdAt: new Date().toISOString(),
    };
    this.taxes.push(row);
    const { workspaceId: _w, ...dto } = row;
    return dto;
  }

  async updateTaxRate(
    workspaceId: string,
    taxId: string,
    patch: Partial<{ name: string; code: string; rateBps: number; taxType: TaxType; isDefault: boolean; isActive: boolean; description: string }>,
  ): Promise<TaxRateDto | null> {
    const found = this.taxes.find(t => t.id === taxId && t.workspaceId === workspaceId);
    if (!found) return null;
    if (patch.isDefault) {
      for (const t of this.taxes) if (t.workspaceId === workspaceId) t.isDefault = false;
    }
    Object.assign(found, patch);
    if (patch.code) found.code = patch.code.toUpperCase();
    const { workspaceId: _w, ...dto } = found;
    return dto;
  }

  async deleteTaxRate(workspaceId: string, taxId: string): Promise<boolean> {
    const before = this.taxes.length;
    this.taxes = this.taxes.filter(t => !(t.id === taxId && t.workspaceId === workspaceId));
    return this.taxes.length < before;
  }

  async listCurrencies(workspaceId: string): Promise<WorkspaceCurrencyDto[]> {
    return this.ensureCurrencyDefaults(workspaceId);
  }

  async upsertCurrency(
    workspaceId: string,
    input: { code: string; name: string; symbol: string; decimals: number; exchangeRateMicros: number; isBase: boolean; isActive: boolean },
  ): Promise<WorkspaceCurrencyDto> {
    await this.ensureCurrencyDefaults(workspaceId);
    const code = input.code.toUpperCase();
    if (input.isBase) {
      for (const c of this.currencies) if (c.workspaceId === workspaceId) c.isBase = false;
    }
    const existing = this.currencies.find(c => c.workspaceId === workspaceId && c.code === code);
    if (existing) {
      Object.assign(existing, {
        ...input,
        code,
        exchangeRateMicros: input.isBase ? 1_000_000 : input.exchangeRateMicros,
        updatedAt: new Date().toISOString(),
      });
      const { workspaceId: _w, ...dto } = existing;
      return dto;
    }
    const created: Scoped<WorkspaceCurrencyDto> = {
      id: randomUUID(),
      workspaceId,
      ...input,
      code,
      exchangeRateMicros: input.isBase ? 1_000_000 : input.exchangeRateMicros,
      updatedAt: new Date().toISOString(),
    };
    this.currencies.push(created);
    const { workspaceId: _w, ...dto } = created;
    return dto;
  }

  async deleteCurrency(workspaceId: string, code: string): Promise<boolean> {
    const upper = code.toUpperCase();
    const target = this.currencies.find(c => c.workspaceId === workspaceId && c.code === upper);
    if (!target) return false;
    if (target.isBase) throw new BillingError(400, 'CANNOT_DELETE_BASE_CURRENCY', 'Cannot delete the workspace base currency');
    this.currencies = this.currencies.filter(c => !(c.workspaceId === workspaceId && c.code === upper));
    return true;
  }

  async listCatalogItems(workspaceId: string): Promise<CatalogItemDto[]> {
    return this.ensureCatalogDefaults(workspaceId);
  }

  async createCatalogItem(
    workspaceId: string,
    input: {
      sku: string;
      name: string;
      description: string;
      unit: string;
      unitPriceMinor: number;
      currency: string;
      defaultTaxRateIds: string[];
      category: string;
      isActive: boolean;
    },
  ): Promise<CatalogItemDto> {
    await this.ensureCatalogDefaults(workspaceId);
    const item: Scoped<CatalogItemDto> = {
      id: randomUUID(),
      workspaceId,
      ...input,
      currency: input.currency.toUpperCase(),
      createdAt: new Date().toISOString(),
    };
    this.catalog.unshift(item);
    const { workspaceId: _w, ...dto } = item;
    return dto;
  }

  async updateCatalogItem(
    workspaceId: string,
    itemId: string,
    patch: Partial<{
      sku: string;
      name: string;
      description: string;
      unit: string;
      unitPriceMinor: number;
      currency: string;
      defaultTaxRateIds: string[];
      category: string;
      isActive: boolean;
    }>,
  ): Promise<CatalogItemDto | null> {
    const found = this.catalog.find(c => c.id === itemId && c.workspaceId === workspaceId);
    if (!found) return null;
    Object.assign(found, patch);
    if (patch.currency) found.currency = patch.currency.toUpperCase();
    const { workspaceId: _w, ...dto } = found;
    return dto;
  }

  async deleteCatalogItem(workspaceId: string, itemId: string): Promise<boolean> {
    const before = this.catalog.length;
    this.catalog = this.catalog.filter(c => !(c.id === itemId && c.workspaceId === workspaceId));
    return this.catalog.length < before;
  }

  // --- 3.3 Invoices & Recurring ---

  async listInvoices(workspaceId: string, filters?: { customerId?: string; projectId?: string; status?: string }): Promise<InvoiceDto[]> {
    const nameMap = await this.resolveCustomerNameMap(workspaceId);
    return this.invoicesList
      .filter(
        i =>
          i.workspaceId === workspaceId &&
          (!filters?.customerId || i.customerId === filters.customerId) &&
          (!filters?.projectId || i.projectId === filters.projectId) &&
          (!filters?.status || i.status === filters.status),
      )
      .map(({ workspaceId: _w, ...dto }) => ({ ...dto, customerName: nameMap.get(dto.customerId) ?? dto.customerName }));
  }

  async getInvoice(workspaceId: string, invoiceId: string): Promise<InvoiceDto | null> {
    const found = this.invoicesList.find(i => i.id === invoiceId && i.workspaceId === workspaceId);
    if (!found) return null;
    const cust = await this.crmStore.getCustomerById(workspaceId, found.customerId);
    const { workspaceId: _w, ...dto } = found;
    return { ...dto, customerName: cust?.companyName ?? dto.customerName };
  }

  async createInvoice(
    workspaceId: string,
    _actorId: string | null,
    input: CreateInvoiceInput,
    occurrence?: Parameters<typeof checkOccurrence>[1],
  ): Promise<InvoiceDto> {
    const customer = await this.crmStore.getCustomerById(workspaceId, input.customerId);
    if (!customer) throw new BillingError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');

    const branding = await this.getBillingBranding(workspaceId);
    const taxes = await this.ensureTaxDefaults(workspaceId);
    const ws = await this.getWorkspaceInfo(workspaceId);
    const currency = (input.currency || customer.currency || ws.defaultCurrency || 'NGN').toUpperCase();
    const exchangeRateMicros = await this.getExchangeRate(workspaceId, currency, input.exchangeRateMicros);
    const issueDate = input.issueDate || todayIso();
    const dueDate = input.dueDate || addDaysIso(issueDate, 14);
    const invoiceId = randomUUID();

    // Build line items including optional imported billable time entries & expenses
    const combinedItems: DocumentLineItemInput[] = [...(input.items ?? [])];

    if (input.importTimeEntryIds?.length) {
      const billedEntries = await this.crmStore.markTimeEntriesBilled(workspaceId, input.importTimeEntryIds, invoiceId);
      for (const te of billedEntries) {
        const hours = Number((te.durationMinutes / 60).toFixed(2)) || 0.02;
        combinedItems.push({
          name: te.description || 'Billable Time Entry',
          description: `Logged ${te.durationMinutes} mins (${te.startedAt.slice(0, 10)})`,
          quantity: hours,
          unit: 'hr',
          unitPriceMinor: te.hourlyRateMinor ?? 0,
          discountBps: 0,
          taxRateIds: [],
          isOptional: false,
          isSelected: true,
          sourceTimeEntryId: te.id,
        });
      }
    }

    if (input.importExpenseIds?.length) {
      const ids = new Set(input.importExpenseIds);
      const eligible = (await this.crmStore.listExpenses(workspaceId, { customerId: input.customerId })).filter(
        exp =>
          ids.has(exp.id) && exp.isBillable && !exp.billedInvoiceId && exp.currency === currency && (exp.status === 'approved' || exp.status === 'reimbursed'),
      );
      if (eligible.length !== ids.size)
        throw new BillingError(409, 'INVALID_BILLABLE_EXPENSE', 'Choose approved, unbilled expenses for this customer and currency');
      const billedExpenses = await this.crmStore.markExpensesBilled(workspaceId, input.importExpenseIds, invoiceId);
      for (const exp of billedExpenses) {
        combinedItems.push({
          name: exp.title,
          description: `Billable expense (${exp.expenseDate})`,
          quantity: 1,
          unit: 'expense',
          unitPriceMinor: billableExpensePrice(exp.amountMinor, exp.markupBps),
          discountBps: 0,
          taxRateIds: [],
          isOptional: false,
          isSelected: true,
          sourceExpenseId: exp.id,
        });
      }
    }

    if (combinedItems.length === 0) {
      throw new BillingError(400, 'EMPTY_ITEMS', 'Invoice must contain at least one line item or billable time/expense entry');
    }

    const { lineDtos, totals } = resolveLineItemsAndTotals({
      liveTax: input.liveTax,
      items: combinedItems,
      taxRates: taxes,
      discountType: input.discountType,
      discountValue: input.discountValue,
      discountTiming: input.discountTiming,
      adjustmentMinor: input.adjustmentMinor,
      idGenerator: () => randomUUID(),
    });
    if (occurrence) await checkOccurrence(this.finance, occurrence, input.items ?? [], totals);
    else
      await authorizeDocument(this.finance, workspaceId, _actorId, {
        type: 'invoice',
        customerId: customer.id,
        currency: currency,
        input: input,
        totals,
        lines: lineDtos,
        description: lineDtos.map(l => l.name).join(', '),
        resolved: { issueDate, exchangeRateMicros, dueDate },
      });

    const invoiceNumber =
      input.documentNumberOverride?.trim() ||
      (await this.allocateDocumentNumber(workspaceId, 'invoice', {
        clientCode: customer.code || customer.companyName.slice(0, 4),
        date: new Date(`${issueDate}T00:00:00Z`),
      }));

    const now = new Date().toISOString();
    const status = input.status === 'sent' ? 'sent' : 'draft';
    const inv: Scoped<InvoiceDto> = {
      id: invoiceId,
      workspaceId,
      customerId: customer.id,
      customerName: customer.companyName,
      projectId: input.projectId ?? null,
      postingAccountId: input.postingAccountId ?? null,
      invoiceNumber,
      publicToken: generateOpaqueToken(24),
      status,
      issueDate,
      dueDate,
      currency,
      exchangeRateMicros,
      subtotalMinor: totals.subtotalMinor,
      discountType: input.discountType ?? 'none',
      discountValue: input.discountValue ?? 0,
      discountTiming: input.discountTiming ?? 'before_tax',
      discountMinor: totals.discountMinor,
      taxTotalMinor: totals.taxTotalMinor,
      adjustmentMinor: totals.adjustmentMinor,
      totalMinor: totals.totalMinor,
      amountPaidMinor: 0,
      creditsAppliedMinor: 0,
      balanceDueMinor: totals.totalMinor,
      taxBreakdown: totals.taxBreakdown,
      liveTax: input.liveTax,
      paymentSchedule: (input.paymentSchedule ?? []).map(s => ({ ...s, id: s.id || randomUUID(), status: s.status ?? 'pending' })),
      notes: input.notes ?? '',
      terms: input.terms ?? branding.defaultInvoiceTerms,
      internalNotes: input.internalNotes ?? '',
      templateKey: input.templateKey ?? branding.defaultTemplate,
      allowedPaymentMethods: input.allowedPaymentMethods ?? ['paystack', 'flutterwave', 'offline'],
      sourceEstimateId: input.sourceEstimateId ?? null,
      recurringScheduleId: input.recurringScheduleId ?? null,
      sentAt: status === 'sent' ? now : null,
      viewedAt: null,
      viewCount: 0,
      paidAt: null,
      voidedAt: null,
      pdfVersion: 1,
      lastReminderSentAt: null,
      reminderCount: 0,
      items: lineDtos,
      createdAt: now,
      updatedAt: now,
    };

    if (input.liveTax && this.invoicesList.some(r => r.workspaceId === workspaceId && r.liveTax?.requestId === input.liveTax!.requestId))
      throw new BillingError(409, 'TAX_DUPLICATE', 'This tax document is already recorded');
    this.invoicesList.unshift(inv);
    if (input.conversionSource) this.convertedInvoiceIds.add(inv.id);
    await this.recordDocument(inv);
    const { workspaceId: _w, ...dto } = inv;
    return dto;
  }

  async updateInvoice(workspaceId: string, invoiceId: string, patch: UpdateInvoiceInput, actorId?: string): Promise<InvoiceDto | null> {
    const found = this.invoicesList.find(i => i.id === invoiceId && i.workspaceId === workspaceId);
    if (!found) return null;
    if (found.liveTax) throw new BillingError(409, 'TAX_DOCUMENT_FIXED', 'Posted tax documents are immutable. Use a credit or void and reissue.');
    if (found.status === 'void') throw new BillingError(400, 'INVOICE_VOID', 'Voided invoices cannot be edited');
    if (found.status !== 'draft' && patch.postingAccountId !== undefined && patch.postingAccountId !== (found.postingAccountId ?? null))
      throw new BillingError(409, 'POSTING_ACCOUNT_FIXED', 'The posting account is locked after issue.');

    const version = found.pdfVersion;
    const taxes = await this.ensureTaxDefaults(workspaceId);
    const nextCurrency = patch.currency ? patch.currency.toUpperCase() : found.currency;
    const nextRate =
      patch.exchangeRateMicros ?? (nextCurrency !== found.currency ? await this.getExchangeRate(workspaceId, nextCurrency) : found.exchangeRateMicros);

    if (
      found.status !== 'draft' &&
      (nextCurrency !== found.currency || nextRate !== found.exchangeRateMicros || (patch.issueDate && patch.issueDate !== found.issueDate))
    ) {
      throw new BillingError(409, 'INVOICE_TERMS_POSTED', 'Currency, exchange rate and issue date are fixed after invoice issuance');
    }

    const itemsInput: DocumentLineItemInput[] = patch.items
      ? patch.items
      : found.items.map(it => ({
          itemType: it.itemType,
          catalogItemId: it.catalogItemId,
          name: it.name,
          description: it.description,
          quantity: it.quantity,
          unit: it.unit,
          unitPriceMinor: it.unitPriceMinor,
          discountBps: it.discountBps,
          taxRateIds: it.taxRateIds,
          isOptional: it.isOptional,
          isSelected: it.isSelected,
          sourceTimeEntryId: it.sourceTimeEntryId,
          sourceExpenseId: it.sourceExpenseId,
        }));

    const { lineDtos, totals } = resolveLineItemsAndTotals({
      items: itemsInput,
      taxRates: taxes,
      discountType: patch.discountType ?? found.discountType,
      discountValue: patch.discountValue ?? found.discountValue,
      discountTiming: patch.discountTiming ?? found.discountTiming,
      adjustmentMinor: patch.adjustmentMinor ?? found.adjustmentMinor,
      idGenerator: () => randomUUID(),
    });
    await authorizeDocument(this.finance, workspaceId, actorId ?? null, {
      type: 'invoice',
      customerId: found.customerId,
      currency: nextCurrency,
      input: patch,
      totals,
      lines: lineDtos,
      description: lineDtos.map(l => l.name).join(', '),
      resolved: { nextRate },
      prior: found,
    });

    if (found.pdfVersion !== version) throw new BillingError(409, 'INVOICE_CHANGED', 'Invoice changed during this operation. Refresh it and retry.');
    const balanceDueMinor = totals.totalMinor - found.amountPaidMinor - found.creditsAppliedMinor;
    if (balanceDueMinor < 0)
      throw new BillingError(409, 'INVOICE_TOTAL_BELOW_SETTLEMENT', 'Invoice total cannot be less than its recorded payments and credits.');
    const dueDate = patch.dueDate ?? found.dueDate;
    const status =
      found.status === 'draft'
        ? 'draft'
        : balanceDueMinor === 0
          ? 'paid'
          : found.amountPaidMinor > 0 || found.creditsAppliedMinor > 0
            ? 'partially_paid'
            : dueDate < todayIso()
              ? 'overdue'
              : found.status === 'viewed'
                ? 'viewed'
                : 'sent';

    const priorDocument = { ...found };
    Object.assign(found, {
      postingAccountId: patch.postingAccountId === undefined ? found.postingAccountId : patch.postingAccountId,
      projectId: patch.projectId !== undefined ? patch.projectId : found.projectId,
      issueDate: patch.issueDate ?? found.issueDate,
      dueDate,
      status,
      paidAt: status === 'paid' ? (found.paidAt ?? new Date().toISOString()) : null,
      currency: nextCurrency,
      exchangeRateMicros: nextRate,
      discountType: patch.discountType ?? found.discountType,
      discountValue: patch.discountValue ?? found.discountValue,
      discountTiming: patch.discountTiming ?? found.discountTiming,
      subtotalMinor: totals.subtotalMinor,
      discountMinor: totals.discountMinor,
      taxTotalMinor: totals.taxTotalMinor,
      adjustmentMinor: totals.adjustmentMinor,
      totalMinor: totals.totalMinor,
      balanceDueMinor,
      taxBreakdown: totals.taxBreakdown,
      paymentSchedule: patch.paymentSchedule ?? found.paymentSchedule,
      notes: patch.notes ?? found.notes,
      terms: patch.terms ?? found.terms,
      internalNotes: patch.internalNotes ?? found.internalNotes,
      templateKey: patch.templateKey ?? found.templateKey,
      allowedPaymentMethods: patch.allowedPaymentMethods ?? found.allowedPaymentMethods,
      items: lineDtos,
      pdfVersion: found.pdfVersion + 1,
      updatedAt: new Date().toISOString(),
    });

    await this.recordDocument(found, priorDocument);
    const { workspaceId: _w, ...dto } = found;
    return dto;
  }

  async sendInvoice(workspaceId: string, invoiceId: string, _actorId: string | null): Promise<InvoiceDto | null> {
    const found = this.invoicesList.find(i => i.id === invoiceId && i.workspaceId === workspaceId);
    if (!found) return null;
    if (found.status === 'void') throw new BillingError(400, 'INVOICE_VOID', 'Cannot send a void invoice');
    const now = new Date().toISOString();
    if (found.status === 'draft') {
      found.status = 'sent';
      await this.recordDocument(found);
    }
    found.sentAt = found.sentAt ?? now;
    found.pdfVersion += 1;
    found.updatedAt = now;
    const { workspaceId: _w, ...dto } = found;
    return dto;
  }

  private proposalEstimates = new Set<string>();
  async deleteEstimate(ws: string, id: string) {
    const e = this.estimatesList.find(x => x.workspaceId === ws && x.id === id);
    if (!e) return false;
    if (
      e.acceptedAt ||
      e.convertedInvoiceId ||
      e.convertedProjectId ||
      ['accepted', 'invoiced'].includes(e.status) ||
      this.proposalEstimates.has(id) ||
      this.invoicesList.some(i => i.sourceEstimateId === id)
    )
      throw new BillingError(409, 'ESTIMATE_LINKED', 'Signed, converted or linked estimates must be retained.');
    this.estimatesList = this.estimatesList.filter(x => x !== e);
    this.comments = this.comments.filter(x => x.workspaceId !== ws || x.documentType !== 'estimate' || x.documentId !== id);
    return true;
  }
  async unvoidInvoice(ws: string, id: string) {
    const row = this.invoicesList.find(i => i.workspaceId === ws && i.id === id);
    if (!row) return null;
    const block = await correctionBlock(this.ledger, ws, 'invoice', id, row.issueDate);
    if (block) throw new BillingError(409, 'POSTING_PROTECTED', block);
    Object.assign(row, restoreInvoiceState(row), { updatedAt: new Date().toISOString() });
    await this.recordDocument(row);
    return this.getInvoice(ws, id);
  }
  async deleteVoidInvoice(workspaceId: string, invoiceId: string) {
    const [expenses, time] = await Promise.all([this.crmStore.listExpenses(workspaceId), this.crmStore.listTimeEntries(workspaceId)]);
    const inv = this.invoicesList.find(i => i.workspaceId === workspaceId && i.id === invoiceId);
    if (!inv) return false;
    if (inv.status !== 'void' || inv.liveTax || inv.recurringScheduleId || inv.sourceEstimateId || inv.amountPaidMinor || inv.creditsAppliedMinor)
      throw new BillingError(409, 'INVOICE_PROTECTED', 'Only standalone void invoices without tax filings or settlements can be removed.');
    if (
      this.convertedInvoiceIds.has(invoiceId) ||
      this.allocations.some(a => a.invoiceId === invoiceId) ||
      this.estimatesList.some(e => e.convertedInvoiceId === invoiceId) ||
      this.creditNotesList.some(c => c.workspaceId === workspaceId && c.sourceInvoiceId === invoiceId) ||
      [...expenses, ...time].some(r => r.billedInvoiceId === invoiceId)
    )
      throw new BillingError(409, 'INVOICE_LINKED', 'This invoice has linked records. Keep it void for the audit trail.');
    this.comments = this.comments.filter(c => c.workspaceId !== workspaceId || c.documentType !== 'invoice' || c.documentId !== invoiceId);
    this.reminders = this.reminders.filter(r => r.workspaceId !== workspaceId || r.invoiceId !== invoiceId);
    this.invoicesList = this.invoicesList.filter(i => i !== inv);
    return true;
  }
  async voidInvoice(workspaceId: string, invoiceId: string, _actorId: string | null): Promise<InvoiceDto | null> {
    const found = this.invoicesList.find(i => i.id === invoiceId && i.workspaceId === workspaceId);
    if (!found) return null;
    if (found.liveTax && found.status === 'void') return found;
    if (found.liveTax && this.creditNotesList.some(c => c.workspaceId === workspaceId && c.liveTax && c.sourceInvoiceId === invoiceId && c.status !== 'void'))
      throw new BillingError(409, 'TAX_CREDIT_EXISTS', 'Resolve the associated tax credit first.');
    if (found.amountPaidMinor > 0 || found.creditsAppliedMinor > 0) {
      throw new BillingError(400, 'INVOICE_HAS_PAYMENTS', 'Cannot void an invoice with recorded payments or credit allocations');
    }
    const now = new Date().toISOString();
    await this.recordDocument(found, undefined, true);
    found.status = 'void';
    found.balanceDueMinor = 0;
    found.voidedAt = now;
    found.pdfVersion += 1;
    found.updatedAt = now;
    const { workspaceId: _w, ...dto } = found;
    return dto;
  }

  async duplicateInvoice(workspaceId: string, invoiceId: string, actorId: string | null): Promise<InvoiceDto | null> {
    const src = await this.getInvoice(workspaceId, invoiceId);
    if (!src) return null;
    if (src.liveTax) throw new BillingError(409, 'TAX_DOCUMENT_FIXED', 'Posted tax documents are immutable. Use a credit or void and reissue.');
    return this.createInvoice(workspaceId, actorId, {
      customerId: src.customerId,
      projectId: src.projectId,
      currency: src.currency,
      discountType: src.discountType,
      discountValue: src.discountValue,
      discountTiming: src.discountTiming,
      adjustmentMinor: src.adjustmentMinor,
      notes: src.notes,
      terms: src.terms,
      internalNotes: src.internalNotes,
      templateKey: src.templateKey,
      allowedPaymentMethods: [...src.allowedPaymentMethods],
      items: src.items.map(it => ({
        itemType: it.itemType,
        catalogItemId: it.catalogItemId,
        name: it.name,
        description: it.description,
        quantity: it.quantity,
        unit: it.unit,
        unitPriceMinor: it.unitPriceMinor,
        discountBps: it.discountBps,
        taxRateIds: it.taxRateIds,
        isOptional: false,
        isSelected: true,
      })),
      status: 'draft',
    });
  }

  private readonly prices = new Map<string, PlanPrice[]>();
  private readonly convertedContracts = new Map<string, string>();

  async listPrices(workspaceId: string) {
    return [...(this.prices.get(workspaceId) ?? [])];
  }

  async publishPrice(workspaceId: string, _actorId: string, input: PublishPrice) {
    const prices = this.prices.get(workspaceId) ?? [];
    const price = newPrice(
      input,
      prices.find(row => row.name === input.name),
    );
    this.prices.set(workspaceId, [price, ...prices]);
    return price;
  }

  async reviewSubscription(workspaceId: string, actorId: string, input: SubscriptionInput | SubscriptionActivation, engagement: EngagementStore) {
    const customer = await this.crmStore.getCustomerById(workspaceId, input.customerId);
    const contract = input.contractId ? await engagement.getContract(workspaceId, input.contractId) : null;
    // Keep the final version check, duplicate check and insert synchronous.
    const prices = this.prices.get(workspaceId) ?? [];
    const price = prices.find(row => row.id === input.priceId);
    if (price && prices.find(row => row.name === price.name)?.id !== price.id) stalePrice();
    const preview = reviewTerms(workspaceId, actorId, input, price, customer?.companyName, contract);
    const source = workspaceId + '/' + input.contractId;
    if (
      (input.contractId && this.convertedContracts.has(source)) ||
      this.recurringList.some(
        row =>
          row.workspaceId === workspaceId &&
          row.customerId === input.customerId &&
          row.subscriptionPriceId === input.priceId &&
          row.subscriptionStartDate === input.startDate,
      )
    )
      duplicateSubscription();
    if (!('previewToken' in input)) return preview;
    const schedule = subscriptionSchedule(input, preview, contract?.projectId);
    this.recurringList.unshift({ ...schedule, workspaceId, createdById: actorId });
    if (input.contractId) this.convertedContracts.set(source, schedule.id);
    await this.publishSubscription?.(workspaceId, activationEvent(schedule));
    return { ...preview, scheduleId: schedule.id };
  }

  private readonly changes = new Map<string, AcceptedSubscriptionChange[]>();
  private readonly changing = new Map<string, Promise<AcceptedSubscriptionChange>>();

  async subscriptionChangesForReport(workspaceId: string) {
    return this.recurringList
      .filter(row => row.workspaceId === workspaceId && row.subscriptionPriceId)
      .flatMap(row => [...(this.changes.get(row.id) ?? [])].reverse());
  }

  async subscriptionHistory(workspaceId: string, scheduleId: string) {
    if (!this.recurringList.some(r => r.workspaceId === workspaceId && r.id === scheduleId && r.subscriptionPriceId)) subscriptionMissing();
    return this.changes.get(scheduleId) ?? [];
  }

  async setPortalOffers(workspaceId: string, scheduleId: string, actorId: string, input: PortalOffers) {
    const row = this.recurringList.find(r => r.workspaceId === workspaceId && r.id === scheduleId);
    if (!row?.subscriptionPriceId) subscriptionMissing();
    if (this.recurringInFlight.has(scheduleId)) changeConflict('Billing is in progress. Try again.');
    row.subscriptionState = updateOffers(row, input, this.prices.get(workspaceId) ?? []);
    row.editedById = actorId;
    row.updatedAt = new Date().toISOString();
  }

  async changeSubscription(request: ChangeRequest) {
    const { workspaceId, scheduleId, input } = request;
    const row = this.recurringList.find(
      r => r.workspaceId === workspaceId && r.id === scheduleId && (!request.portalCustomerId || r.customerId === request.portalCustomerId),
    );
    if (!row?.subscriptionPriceId) subscriptionMissing();
    const history = this.changes.get(scheduleId) ?? [];
    if ('requestId' in input) {
      const prior = history.find(change => change.requestId === input.requestId);
      if (prior) return replayChange(request, prior);
      const inflight = this.changing.get(scheduleId);
      if (inflight) return replayChange(request, await inflight);
    }
    if (this.recurringInFlight.has(scheduleId)) changeConflict('Billing is in progress. Review again after it finishes.');
    checkPortalOffer(request, row);
    const prices = this.prices.get(workspaceId) ?? [];
    const current = prices.find(p => p.id === (row.subscriptionState?.currentPriceId ?? row.subscriptionPriceId));
    if (!current) subscriptionMissing();
    const target = prices.find(p => p.id === input.targetPriceId) ?? null;
    if (target && prices.find(p => p.name === target.name)?.id !== target.id) stalePrice();
    const source = this.invoicesList.find(inv => inv.workspaceId === workspaceId && inv.id === row.lastGeneratedInvoiceId) ?? null;
    const { preview, patch } = calculateChange(request, row, current, target, source);
    if (!('requestId' in input)) return preview;
    this.recurringInFlight.add(scheduleId);
    const work = acceptChange(this, request, row, preview, source);
    this.changing.set(scheduleId, work);
    try {
      const accepted = await work;
      const previous = row.status;
      Object.assign(row, patch, { ...(request.portalCustomerId ? {} : { editedById: request.actorId }), updatedAt: accepted.acceptedAt });
      this.changes.set(scheduleId, [accepted, ...history]);
      const event = statusEvent(previous, row, accepted.effectiveDate);
      if (event && (event.data.reason !== 'resume' || !this.recovery(row, accepted.effectiveDate)?.suspended))
        await this.publishSubscription?.(row.workspaceId, event);
      return accepted;
    } finally {
      this.changing.delete(scheduleId);
      this.recurringInFlight.delete(scheduleId);
    }
  }

  private readonly renewalConsents = new Map<string, RenewalConsent>();
  async renewalAccounts(workspaceId: string, customerId: string) {
    const result: RenewalAccount[] = [];
    for (const row of this.recurringList) {
      if (row.workspaceId !== workspaceId || row.customerId !== customerId || !row.subscriptionPriceId) continue;
      const price = this.prices.get(workspaceId)?.find(p => p.id === (row.subscriptionState?.currentPriceId ?? row.subscriptionPriceId));
      if (price)
        result.push({
          scheduleId: row.id,
          price,
          active: row.status === 'active' && !row.subscriptionState?.pending,
          consent: this.renewalConsents.get(row.id) ?? null,
        });
    }
    return result;
  }
  async saveRenewalConsent(workspaceId: string, customerId: string, scheduleId: string, expected: RenewalConsent | null, next: RenewalConsent) {
    const row = this.recurringList.find(r => r.workspaceId === workspaceId && r.customerId === customerId && r.id === scheduleId && r.subscriptionPriceId);
    const old = this.renewalConsents.get(scheduleId);
    if (!row || old?.id !== expected?.id || old?.withdrawnAt !== expected?.withdrawnAt) return false;
    this.renewalConsents.set(scheduleId, next);
    return true;
  }
  private recovery(row: Scoped<RecurringInvoiceDto>, today: string) {
    if (!row.subscriptionPriceId || row.status !== 'active') return undefined;
    return renewalRecovery(
      this.invoicesList.filter(i => i.workspaceId === row.workspaceId && i.customerId === row.customerId && i.recurringScheduleId === row.id),
      today,
    );
  }
  async listRecurringInvoices(workspaceId: string, customerId?: string): Promise<RecurringInvoiceDto[]> {
    const nameMap = customerId ? new Map<string, string>() : await this.resolveCustomerNameMap(workspaceId);
    return this.recurringList
      .filter(r => r.workspaceId === workspaceId && (!customerId || r.customerId === customerId))
      .map(({ workspaceId: _w, ...dto }) => ({
        ...dto,
        recovery: this.recovery({ ...dto, workspaceId }, todayIso()),
        customerName: nameMap.get(dto.customerId) ?? dto.customerName,
      }));
  }

  async createRecurringInvoice(workspaceId: string, _actorId: string, input: CreateRecurringInvoiceInput): Promise<RecurringInvoiceDto> {
    const customer = await this.crmStore.getCustomerById(workspaceId, input.customerId);
    if (!customer) throw new BillingError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');
    const branding = await this.getBillingBranding(workspaceId);
    const row: Scoped<RecurringInvoiceDto> & { createdById: string } = {
      createdById: _actorId,
      id: randomUUID(),
      workspaceId,
      customerId: customer.id,
      customerName: customer.companyName,
      projectId: input.projectId ?? null,
      postingAccountId: input.postingAccountId ?? null,
      title: input.title,
      frequency: input.frequency,
      intervalCount: input.intervalCount ?? 1,
      nextRunDate: input.nextRunDate,
      endDate: input.endDate ?? null,
      maxOccurrences: input.maxOccurrences ?? null,
      occurrencesGenerated: 0,
      autoSend: Boolean(input.autoSend),
      dueDays: input.dueDays ?? 14,
      status: 'active',
      currency: (input.currency || customer.currency || 'NGN').toUpperCase(),
      templateKey: input.templateKey ?? branding.defaultTemplate,
      discountType: input.discountType ?? 'none',
      discountValue: input.discountValue ?? 0,
      discountTiming: input.discountTiming ?? 'before_tax',
      adjustmentMinor: input.adjustmentMinor ?? 0,
      notes: input.notes ?? '',
      terms: input.terms ?? branding.defaultInvoiceTerms,
      items: input.items,
      lastGeneratedInvoiceId: null,
      lastRunAt: null,
      createdAt: new Date().toISOString(),
    };
    this.recurringList.unshift(row);
    const { workspaceId: _w, ...dto } = row;
    return dto;
  }

  async updateRecurringInvoice(
    workspaceId: string,
    scheduleId: string,
    patch: Partial<CreateRecurringInvoiceInput> & { status?: RecurringStatus },
    includeAutoSend = true,
    actorId?: string,
  ): Promise<RecurringInvoiceDto | null> {
    if (!includeAutoSend && patch.autoSend) throw new BillingError(403, 'FORBIDDEN', 'Automatic delivery requires the invoice send permission.');
    const found = this.recurringList.find(r => r.id === scheduleId && r.workspaceId === workspaceId);
    if (!found || found.subscriptionPriceId || (!includeAutoSend && found.autoSend)) return null;
    if (patch.customerId && patch.customerId !== found.customerId) {
      const cust = await this.crmStore.getCustomerById(workspaceId, patch.customerId);
      if (cust) found.customerName = cust.companyName;
    }
    if (!includeAutoSend && found.autoSend) return null;
    Object.assign(found, {
      ...patch,
      editedById: actorId ?? found.editedById,
      updatedAt: new Date().toISOString(),
      ...(patch.currency ? { currency: patch.currency.toUpperCase() } : {}),
    });
    const { workspaceId: _w, ...dto } = found;
    return dto;
  }

  async deleteRecurringInvoice(workspaceId: string, scheduleId: string): Promise<boolean> {
    const before = this.recurringList.length;
    this.recurringList = this.recurringList.filter(r => !(r.id === scheduleId && r.workspaceId === workspaceId && !r.subscriptionPriceId));
    return this.recurringList.length < before;
  }

  async listInvoicesByRecurringSchedule(
    workspaceId: string,
    scheduleId: string,
  ): Promise<{ schedule: RecurringInvoiceDto; invoices: InvoiceDto[]; totalBilledMinor: number; totalCollectedMinor: number } | null> {
    const found = this.recurringList.find(r => r.id === scheduleId && r.workspaceId === workspaceId);
    if (!found) return null;
    const { workspaceId: _w, ...schedule } = found;
    schedule.recovery = this.recovery(found, todayIso());
    const generated = this.invoicesList
      .filter(i => i.workspaceId === workspaceId && i.recurringScheduleId === scheduleId)
      .map(({ workspaceId: _iw, ...dto }) => dto);
    const totalBilledMinor = generated.filter(i => i.status !== 'void').reduce((s, i) => s + i.totalMinor, 0);
    const totalCollectedMinor = generated.reduce((s, i) => s + i.amountPaidMinor + i.creditsAppliedMinor, 0);
    return { schedule, invoices: generated, totalBilledMinor, totalCollectedMinor };
  }

  async listUnbilledItemsForCustomer(workspaceId: string, customerId: string, projectId?: string): Promise<UnbilledItemsPayload> {
    const [boot, allEntries, custExpenses] = await Promise.all([
      this.pmStore.getBootstrap(workspaceId, ''),
      this.crmStore.listTimeEntries(workspaceId, projectId || undefined),
      this.crmStore.listExpenses(workspaceId, { customerId, projectId: projectId || undefined }),
    ]);
    const customerProjects = boot.projects.filter(p => p.customerId === customerId && (!projectId || p.id === projectId));
    const projectMap = new Map(customerProjects.map(p => [p.id, p]));

    const unbilledTime = allEntries
      .filter(te => te.isBillable && !te.billedInvoiceId && te.endedAt && projectMap.has(te.projectId))
      .map(te => {
        const proj = projectMap.get(te.projectId)!;
        const rate = te.hourlyRateMinor ?? proj.hourlyRateMinor ?? 0;
        const hours = Number((te.durationMinutes / 60).toFixed(2)) || 0.02;
        return {
          id: te.id,
          projectId: te.projectId,
          projectName: proj.name,
          taskId: te.taskId,
          description: te.description || 'Billable Time Entry',
          startedAt: te.startedAt,
          durationMinutes: te.durationMinutes,
          hours,
          hourlyRateMinor: rate,
          amountMinor: Math.round(hours * rate),
          currency: te.currency || boot.workspace.defaultCurrency,
        };
      });

    const unbilledExp = custExpenses
      .filter(exp => exp.isBillable && !exp.billedInvoiceId && (exp.status === 'approved' || exp.status === 'reimbursed'))
      .map(exp => ({
        id: exp.id,
        projectId: exp.projectId,
        projectName: exp.projectId ? (boot.projects.find(p => p.id === exp.projectId)?.name ?? null) : null,
        title: exp.title,
        notes: exp.notes,
        expenseDate: exp.expenseDate,
        amountMinor: exp.amountMinor,
        billableAmountMinor: billableExpensePrice(exp.amountMinor, exp.markupBps),
        markupPct: Math.round((exp.markupBps ?? 0) / 100),
        currency: exp.currency || boot.workspace.defaultCurrency,
      }));

    return { timeEntries: unbilledTime, expenses: unbilledExp };
  }

  private async reconcileHolds(today: string, workspaceId?: string) {
    for (const row of this.recurringList) {
      if ((workspaceId && row.workspaceId !== workspaceId) || !row.subscriptionPriceId || this.recurringInFlight.has(row.id)) continue;
      const change = holdTransition(row, this.recovery(row, today), today);
      if (!change) continue;
      row.subscriptionState = change.subscriptionState;
      await this.publishSubscription?.(row.workspaceId, change.event);
    }
  }

  async runDueRecurringInvoices(workspaceId?: string, asOfDate?: string, includeAutoSend = true): Promise<{ generated: InvoiceDto[] }> {
    const today = asOfDate || todayIso();
    await this.reconcileHolds(today, workspaceId);
    const generated: InvoiceDto[] = [];

    for (const rec of this.recurringList) {
      if (workspaceId && rec.workspaceId !== workspaceId) continue;
      if (rec.status !== 'active' || (!includeAutoSend && rec.autoSend)) continue;
      if (rec.nextRunDate > today || this.recurringInFlight.has(rec.id)) continue;
      if ((rec.endDate && rec.nextRunDate > rec.endDate) || (rec.maxOccurrences !== null && rec.occurrencesGenerated >= rec.maxOccurrences)) continue;

      this.recurringInFlight.add(rec.id);
      try {
        const patch = dueSubscriptionChange(rec);
        if (patch) {
          const previous = rec.status;
          Object.assign(rec, patch);
          await this.publishSubscription?.(rec.workspaceId, statusEvent(previous, rec, rec.nextRunDate));
        }
        if (rec.status !== 'active' || this.recovery(rec, today)?.suspended) continue;
        const issueDate = rec.nextRunDate;
        const dueDate = addDaysIso(issueDate, rec.dueDays);
        const freq = rec.frequency as RecurringFrequency;
        const expandedItems = rec.items.map(item => ({
          ...item,
          name: expandRecurringPlaceholders(item.name, issueDate, freq, rec.intervalCount),
          description: expandRecurringPlaceholders(item.description ?? '', issueDate, freq, rec.intervalCount),
        }));
        const inv = await this.createInvoice(
          rec.workspaceId,
          null,
          {
            customerId: rec.customerId,
            projectId: rec.projectId,
            issueDate,
            dueDate,
            currency: rec.currency,
            discountType: rec.discountType,
            discountValue: rec.discountValue,
            discountTiming: rec.discountTiming,
            adjustmentMinor: rec.adjustmentMinor,
            notes: expandRecurringPlaceholders(rec.notes || '', issueDate, freq, rec.intervalCount),
            terms: expandRecurringPlaceholders(rec.terms || '', issueDate, freq, rec.intervalCount),
            templateKey: rec.templateKey,
            items: expandedItems,
            status: rec.autoSend ? 'sent' : 'draft',
            postingAccountId: rec.postingAccountId,
            recurringScheduleId: rec.id,
          },
          rec,
        ).catch(err => {
          if (err instanceof PendingOccurrence) return null;
          throw err;
        });
        if (!inv) continue;

        const event = renewalEvent(rec, inv.id);
        rec.occurrencesGenerated += 1;
        rec.lastGeneratedInvoiceId = inv.id;
        rec.lastRunAt = new Date().toISOString();
        const nextDate = rec.firstBillDate
          ? subscriptionDate(rec, rec.occurrencesGenerated)
          : advanceRecurringDate(rec.nextRunDate, rec.frequency, rec.intervalCount);
        rec.nextRunDate = nextDate;

        if ((rec.maxOccurrences && rec.occurrencesGenerated >= rec.maxOccurrences) || (rec.endDate && nextDate > rec.endDate)) {
          rec.status = 'completed';
        }

        generated.push(inv);
        await this.publishSubscription?.(rec.workspaceId, event);
      } finally {
        this.recurringInFlight.delete(rec.id);
      }
    }

    return { generated };
  }

  reminderPolicy = async (_ws: string) => DEFAULT_NOTIFICATION_POLICY;
  async checkOverdueInvoices(workspaceId?: string, asOfDate?: string): Promise<{ flagged: InvoiceDto[]; reminders: BillingReminderDto[] }> {
    const today = asOfDate || todayIso();
    await this.reconcileHolds(today, workspaceId);
    const flagged: InvoiceDto[] = [];
    const createdReminders: BillingReminderDto[] = [];

    for (const inv of this.invoicesList) {
      if (workspaceId && inv.workspaceId !== workspaceId) continue;
      if (inv.balanceDueMinor <= 0) continue;
      if (!['sent', 'viewed', 'partially_paid', 'overdue'].includes(inv.status)) continue;
      if (inv.dueDate >= today) continue;

      const daysOverdue = Math.max(1, daysBetweenIso(inv.dueDate, today));
      const now = new Date().toISOString();
      if (inv.status !== 'overdue') {
        inv.status = 'overdue';
        inv.pdfVersion += 1;
        inv.updatedAt = now;
        const { workspaceId: _w, ...dto } = inv;
        flagged.push(dto);
      }

      const subscription =
        inv.recurringScheduleId && this.recurringList.some(r => r.id === inv.recurringScheduleId && r.workspaceId === inv.workspaceId && r.subscriptionPriceId);
      if (subscription && !renewalReminderDue(daysOverdue, inv.reminderCount, inv.lastReminderSentAt, today, await this.reminderPolicy(inv.workspaceId)))
        continue;
      const alreadyQueuedToday = this.reminders.some(r => r.invoiceId === inv.id && r.reminderType === 'overdue' && r.scheduledAt.slice(0, 10) === today);
      if (!alreadyQueuedToday) {
        const rem: Scoped<BillingReminderDto> = {
          id: randomUUID(),
          workspaceId: inv.workspaceId,
          invoiceId: inv.id,
          invoiceNumber: inv.invoiceNumber,
          reminderType: 'overdue',
          daysOffset: daysOverdue,
          status: 'queued',
          message: `Invoice ${inv.invoiceNumber} is ${daysOverdue} day(s) overdue.`,
          scheduledAt: `${today}T09:00:00.000Z`,
          sentAt: null,
        };
        this.reminders.unshift(rem);
        inv.reminderCount += 1;
        inv.lastReminderSentAt = subscription ? rem.scheduledAt : now;
        const { workspaceId: _w, ...rDto } = rem;
        createdReminders.push(rDto);
      }
    }

    return { flagged, reminders: createdReminders };
  }

  async listReminders(workspaceId: string, invoiceId?: string): Promise<BillingReminderDto[]> {
    return this.reminders.filter(r => r.workspaceId === workspaceId && (!invoiceId || r.invoiceId === invoiceId)).map(({ workspaceId: _w, ...dto }) => dto);
  }

  // --- 3.4 Estimates ---

  async listEstimates(workspaceId: string, filters?: { customerId?: string; status?: string }): Promise<EstimateDto[]> {
    const nameMap = await this.resolveCustomerNameMap(workspaceId);
    const today = todayIso();
    return this.estimatesList
      .filter(e => {
        if (e.workspaceId !== workspaceId) return false;
        if (['sent', 'viewed'].includes(e.status) && e.expiryDate < today) {
          e.status = 'expired';
        }
        if (filters?.customerId && e.customerId !== filters.customerId) return false;
        if (filters?.status && e.status !== filters.status) return false;
        return true;
      })
      .map(({ workspaceId: _w, ...dto }) => ({ ...dto, customerName: nameMap.get(dto.customerId) ?? dto.customerName }));
  }

  async getEstimate(workspaceId: string, estimateId: string): Promise<EstimateDto | null> {
    const found = this.estimatesList.find(e => e.id === estimateId && e.workspaceId === workspaceId);
    if (!found) return null;
    const cust = await this.crmStore.getCustomerById(workspaceId, found.customerId);
    const { workspaceId: _w, ...dto } = found;
    return { ...dto, customerName: cust?.companyName ?? dto.customerName };
  }

  async createEstimate(workspaceId: string, _actorId: string | null, input: CreateEstimateInput): Promise<EstimateDto> {
    const customer = await this.crmStore.getCustomerById(workspaceId, input.customerId);
    if (!customer) throw new BillingError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');

    const branding = await this.getBillingBranding(workspaceId);
    const taxes = await this.ensureTaxDefaults(workspaceId);
    const ws = await this.getWorkspaceInfo(workspaceId);
    const currency = (input.currency || customer.currency || ws.defaultCurrency || 'NGN').toUpperCase();
    const exchangeRateMicros = await this.getExchangeRate(workspaceId, currency, input.exchangeRateMicros);
    const issueDate = input.issueDate || todayIso();
    const expiryDate = input.expiryDate || addDaysIso(issueDate, 30);

    const { lineDtos, totals } = resolveLineItemsAndTotals({
      items: input.items,
      taxRates: taxes,
      discountType: input.discountType,
      discountValue: input.discountValue,
      discountTiming: input.discountTiming,
      adjustmentMinor: input.adjustmentMinor,
      idGenerator: () => randomUUID(),
    });
    await authorizeDocument(this.finance, workspaceId, _actorId, {
      type: 'estimate',
      customerId: customer.id,
      currency: currency,
      input: input,
      totals,
      lines: lineDtos,
      description: lineDtos.map(l => l.name).join(', '),
      resolved: { issueDate, exchangeRateMicros, expiryDate },
    });

    const estimateNumber =
      input.documentNumberOverride?.trim() ||
      (await this.allocateDocumentNumber(workspaceId, 'estimate', {
        clientCode: customer.code || customer.companyName.slice(0, 4),
        date: new Date(`${issueDate}T00:00:00Z`),
      }));

    const now = new Date().toISOString();
    const status = input.status === 'sent' ? 'sent' : 'draft';
    const depositType = input.depositType ?? 'none';
    const depositValue = input.depositValue ?? 0;
    const est: Scoped<EstimateDto> = {
      id: randomUUID(),
      workspaceId,
      customerId: customer.id,
      customerName: customer.companyName,
      projectId: input.projectId ?? null,
      estimateNumber,
      publicToken: generateOpaqueToken(24),
      status,
      issueDate,
      expiryDate,
      currency,
      exchangeRateMicros,
      subtotalMinor: totals.subtotalMinor,
      discountType: input.discountType ?? 'none',
      discountValue: input.discountValue ?? 0,
      discountTiming: input.discountTiming ?? 'before_tax',
      discountMinor: totals.discountMinor,
      taxTotalMinor: totals.taxTotalMinor,
      adjustmentMinor: totals.adjustmentMinor,
      totalMinor: totals.totalMinor,
      depositType,
      depositValue,
      depositMinor: computeEstimateDepositMinor(totals.totalMinor, depositType, depositValue),
      taxBreakdown: totals.taxBreakdown,
      notes: input.notes ?? '',
      terms: input.terms ?? branding.defaultEstimateTerms,
      internalNotes: input.internalNotes ?? '',
      templateKey: input.templateKey ?? branding.defaultTemplate,
      autoConvertToInvoice: Boolean(input.autoConvertToInvoice),
      autoCreateProject: Boolean(input.autoCreateProject),
      acceptedAt: null,
      acceptedByName: null,
      acceptedByEmail: null,
      acceptedSignature: null,
      acceptedIp: null,
      declinedAt: null,
      declineReason: null,
      convertedInvoiceId: null,
      convertedProjectId: null,
      sentAt: status === 'sent' ? now : null,
      viewedAt: null,
      viewCount: 0,
      pdfVersion: 1,
      items: lineDtos,
      createdAt: now,
      updatedAt: now,
    };

    if (input.conversionSource) this.proposalEstimates.add(est.id);
    this.estimatesList.unshift(est);
    const { workspaceId: _w, ...dto } = est;
    return dto;
  }

  async updateEstimate(workspaceId: string, estimateId: string, patch: Partial<CreateEstimateInput>, actorId?: string): Promise<EstimateDto | null> {
    const found = this.estimatesList.find(e => e.id === estimateId && e.workspaceId === workspaceId);
    if (!found) return null;
    if (found.acceptedAt || found.convertedInvoiceId || found.convertedProjectId)
      throw new BillingError(409, 'SIGNED_ESTIMATE', 'Duplicate this signed or converted estimate to make changes.');
    if (found.status === 'invoiced') throw new BillingError(400, 'ESTIMATE_INVOICED', 'Converted estimates cannot be edited');

    const version = found.pdfVersion;
    const taxes = await this.ensureTaxDefaults(workspaceId);
    const itemsInput: DocumentLineItemInput[] = patch.items
      ? patch.items
      : found.items.map(it => ({
          itemType: it.itemType,
          catalogItemId: it.catalogItemId,
          name: it.name,
          description: it.description,
          quantity: it.quantity,
          unit: it.unit,
          unitPriceMinor: it.unitPriceMinor,
          discountBps: it.discountBps,
          taxRateIds: it.taxRateIds,
          isOptional: it.isOptional,
          isSelected: it.isSelected,
        }));

    const { lineDtos, totals } = resolveLineItemsAndTotals({
      items: itemsInput,
      taxRates: taxes,
      discountType: patch.discountType ?? found.discountType,
      discountValue: patch.discountValue ?? found.discountValue,
      discountTiming: patch.discountTiming ?? found.discountTiming,
      adjustmentMinor: patch.adjustmentMinor ?? found.adjustmentMinor,
      idGenerator: () => randomUUID(),
    });
    if (found.pdfVersion !== version) throw new BillingError(409, 'ESTIMATE_CHANGED', 'Estimate changed. Refresh and retry.');
    await authorizeDocument(this.finance, workspaceId, actorId ?? null, {
      type: 'estimate',
      customerId: found.customerId,
      currency: patch.currency?.toUpperCase() ?? found.currency,
      input: patch,
      totals,
      lines: lineDtos,
      description: lineDtos.map(l => l.name).join(', '),
      resolved: undefined,
      prior: found,
    });
    if (found.pdfVersion !== version) throw new BillingError(409, 'ESTIMATE_CHANGED', 'Estimate changed. Refresh and retry.');

    const nextDepositType = patch.depositType ?? found.depositType;
    const nextDepositValue = patch.depositValue ?? found.depositValue;
    Object.assign(found, {
      projectId: patch.projectId !== undefined ? patch.projectId : found.projectId,
      issueDate: patch.issueDate ?? found.issueDate,
      expiryDate: patch.expiryDate ?? found.expiryDate,
      currency: patch.currency ? patch.currency.toUpperCase() : found.currency,
      discountType: patch.discountType ?? found.discountType,
      discountValue: patch.discountValue ?? found.discountValue,
      discountTiming: patch.discountTiming ?? found.discountTiming,
      subtotalMinor: totals.subtotalMinor,
      discountMinor: totals.discountMinor,
      taxTotalMinor: totals.taxTotalMinor,
      adjustmentMinor: totals.adjustmentMinor,
      totalMinor: totals.totalMinor,
      depositType: nextDepositType,
      depositValue: nextDepositValue,
      depositMinor: computeEstimateDepositMinor(totals.totalMinor, nextDepositType, nextDepositValue),
      taxBreakdown: totals.taxBreakdown,
      notes: patch.notes ?? found.notes,
      terms: patch.terms ?? found.terms,
      internalNotes: patch.internalNotes ?? found.internalNotes,
      templateKey: patch.templateKey ?? found.templateKey,
      autoConvertToInvoice: patch.autoConvertToInvoice ?? found.autoConvertToInvoice,
      autoCreateProject: patch.autoCreateProject ?? found.autoCreateProject,
      items: lineDtos,
      pdfVersion: found.pdfVersion + 1,
      updatedAt: new Date().toISOString(),
    });

    const { workspaceId: _w, ...dto } = found;
    return dto;
  }

  async sendEstimate(workspaceId: string, estimateId: string, _actorId: string | null): Promise<EstimateDto | null> {
    const found = this.estimatesList.find(e => e.id === estimateId && e.workspaceId === workspaceId);
    if (!found) return null;
    const now = new Date().toISOString();
    if (found.status === 'draft') found.status = 'sent';
    found.sentAt = found.sentAt ?? now;
    found.pdfVersion += 1;
    found.updatedAt = now;
    const { workspaceId: _w, ...dto } = found;
    return dto;
  }

  async expireEstimate(workspaceId: string, estimateId: string): Promise<EstimateDto | null> {
    const found = this.estimatesList.find(e => e.id === estimateId && e.workspaceId === workspaceId);
    if (!found) return null;
    if (['accepted', 'invoiced', 'declined'].includes(found.status)) {
      throw new BillingError(400, 'ESTIMATE_FINALIZED', `Cannot mark an estimate as expired when it is ${found.status}`);
    }
    found.status = 'expired';
    found.pdfVersion += 1;
    found.updatedAt = new Date().toISOString();
    const { workspaceId: _w, ...dto } = found;
    return dto;
  }

  async duplicateEstimate(workspaceId: string, estimateId: string, actorId: string | null): Promise<EstimateDto | null> {
    const src = await this.getEstimate(workspaceId, estimateId);
    if (!src) return null;
    return this.createEstimate(workspaceId, actorId, {
      customerId: src.customerId,
      projectId: src.projectId,
      currency: src.currency,
      discountType: src.discountType,
      discountValue: src.discountValue,
      discountTiming: src.discountTiming,
      adjustmentMinor: src.adjustmentMinor,
      depositType: src.depositType,
      depositValue: src.depositValue,
      notes: src.notes,
      terms: src.terms,
      internalNotes: src.internalNotes,
      templateKey: src.templateKey,
      autoConvertToInvoice: src.autoConvertToInvoice,
      autoCreateProject: src.autoCreateProject,
      items: src.items.map(it => ({
        itemType: it.itemType,
        catalogItemId: it.catalogItemId,
        name: it.name,
        description: it.description,
        quantity: it.quantity,
        unit: it.unit,
        unitPriceMinor: it.unitPriceMinor,
        discountBps: it.discountBps,
        taxRateIds: it.taxRateIds,
        isOptional: it.isOptional,
        isSelected: it.isSelected,
      })),
      status: 'draft',
    });
  }

  async convertEstimateToInvoice(
    workspaceId: string,
    estimateId: string,
    actorId: string | null,
    opts?: {
      createProject?: boolean;
      projectName?: string;
      projectKey?: string;
      dueDays?: number;
      mode?: 'full' | 'deposit' | 'split';
      depositType?: EstimateDepositType;
      depositValue?: number;
    },
  ): Promise<{ estimate: EstimateDto; invoice: InvoiceDto; secondaryInvoice?: InvoiceDto | null; projectId: string | null }> {
    const found = this.estimatesList.find(e => e.id === estimateId && e.workspaceId === workspaceId);
    if (!found) throw new BillingError(404, 'ESTIMATE_NOT_FOUND', 'Estimate not found');
    if (found.convertedInvoiceId) {
      const existingInv = await this.getInvoice(workspaceId, found.convertedInvoiceId);
      if (existingInv) {
        const { workspaceId: _w, ...eDto } = found;
        return { estimate: eDto, invoice: existingInv, secondaryInvoice: null, projectId: found.convertedProjectId };
      }
    }

    const selectedItems = found.items.filter(it => it.itemType === 'section' || it.isSelected !== false);
    if (!selectedItems.some(it => it.itemType !== 'section')) {
      throw new BillingError(400, 'NO_SELECTED_ITEMS', 'Estimate has no selected line items to invoice');
    }

    let projectId = found.projectId;
    if (opts?.createProject && !projectId) {
      if (await governedDiscount(this.finance, workspaceId, found, selectedItems))
        throw new BillingError(
          409,
          'DISCOUNT_REVIEW',
          'Convert the discounted estimate separately from project creation so staff can review the invoice first.',
        );
      const cust = await this.crmStore.getCustomerById(workspaceId, found.customerId);
      const boot = await this.pmStore.getBootstrap(workspaceId, '');
      const ownerId = actorId || boot.members[0]?.id || randomUUID();
      const projName = opts.projectName?.trim() || `${cust?.companyName ?? 'Client'} — ${found.estimateNumber}`;
      const projKey = (opts.projectKey?.trim() || cust?.code || 'PRJ').slice(0, 8).toUpperCase();
      const proj = await this.pmStore.createProject(workspaceId, ownerId, {
        name: projName,
        key: projKey,
        description: `Created from Estimate ${found.estimateNumber}.`,
        icon: 'folder-kanban',
        color: 'indigo',
        status: 'active',
        billingType: 'fixed_rate',
        fixedRateMinor: found.totalMinor,
        customerId: found.customerId,
        isPrivate: false,
      });
      projectId = proj.id;
    }

    const mode = opts?.mode ?? 'full';
    const effDepositType = opts?.depositType ?? found.depositType;
    const effDepositValue = opts?.depositValue ?? found.depositValue;
    const depositMinor = computeEstimateDepositMinor(found.totalMinor, effDepositType, effDepositValue);
    const issueDate = todayIso();
    const dueDate = addDaysIso(issueDate, opts?.dueDays ?? 14);

    let primaryInvoice: InvoiceDto;
    let secondaryInvoice: InvoiceDto | null = null;

    if ((mode === 'deposit' || mode === 'split') && depositMinor > 0 && depositMinor < found.totalMinor) {
      primaryInvoice = await this.createInvoice(workspaceId, actorId, {
        customerId: found.customerId,
        projectId,
        issueDate,
        dueDate: issueDate,
        currency: found.currency,
        exchangeRateMicros: found.exchangeRateMicros,
        notes: found.notes,
        terms: found.terms,
        internalNotes: `Deposit invoice converted from Estimate ${found.estimateNumber}`,
        templateKey: found.templateKey,
        sourceEstimateId: found.id,
        status: 'sent',
        items: [
          {
            itemType: 'item',
            name: `Deposit for Estimate ${found.estimateNumber}`,
            description: `Initial milestone deposit`,
            quantity: 1,
            unit: 'deposit',
            unitPriceMinor: depositMinor,
            discountBps: 0,
            taxRateIds: [],
          },
        ],
      });
      if (mode === 'split') {
        const balanceMinor = found.totalMinor - depositMinor;
        secondaryInvoice = await this.createInvoice(workspaceId, actorId, {
          customerId: found.customerId,
          projectId,
          issueDate,
          dueDate,
          currency: found.currency,
          exchangeRateMicros: found.exchangeRateMicros,
          notes: found.notes,
          terms: found.terms,
          internalNotes: `Final balance invoice converted from Estimate ${found.estimateNumber}`,
          templateKey: found.templateKey,
          sourceEstimateId: found.id,
          status: 'sent',
          items: [
            {
              itemType: 'item',
              name: `Final Balance for Estimate ${found.estimateNumber}`,
              description: `Remaining project balance after deposit`,
              quantity: 1,
              unit: 'milestone',
              unitPriceMinor: balanceMinor,
              discountBps: 0,
              taxRateIds: [],
            },
          ],
        });
      }
    } else {
      const paymentSchedule: PaymentScheduleItemDto[] =
        depositMinor > 0
          ? [
              { label: 'Deposit Due on Acceptance', dueDate: issueDate, amountMinor: depositMinor, status: 'pending' },
              ...(found.totalMinor - depositMinor > 0
                ? [{ label: 'Final Balance', dueDate, amountMinor: found.totalMinor - depositMinor, status: 'pending' as const }]
                : []),
            ]
          : [];

      primaryInvoice = await this.createInvoice(workspaceId, actorId, {
        customerId: found.customerId,
        projectId,
        issueDate,
        dueDate,
        currency: found.currency,
        exchangeRateMicros: found.exchangeRateMicros,
        discountType: found.discountType,
        discountValue: found.discountValue,
        discountTiming: found.discountTiming,
        adjustmentMinor: found.adjustmentMinor,
        paymentSchedule,
        conversionSource: { id: found.id, pdfVersion: found.pdfVersion },
        notes: found.notes,
        terms: found.terms,
        internalNotes: `Converted from Estimate ${found.estimateNumber}`,
        templateKey: found.templateKey,
        sourceEstimateId: found.id,
        status: 'sent',
        items: selectedItems.map(it => ({
          itemType: it.itemType,
          catalogItemId: it.catalogItemId,
          name: it.name,
          description: it.description,
          quantity: it.quantity,
          unit: it.unit,
          unitPriceMinor: it.unitPriceMinor,
          discountBps: it.discountBps,
          taxRateIds: it.taxRateIds,
          isOptional: false,
          isSelected: true,
        })),
      });
    }

    found.status = 'invoiced';
    found.convertedInvoiceId = primaryInvoice.id;
    found.convertedProjectId = projectId;
    found.pdfVersion += 1;
    found.updatedAt = new Date().toISOString();

    const { workspaceId: _w, ...eDto } = found;
    return { estimate: eDto, invoice: primaryInvoice, secondaryInvoice, projectId };
  }

  // --- 3.5 Credit Notes ---

  private attachCreditNoteRelations(cn: Scoped<CreditNoteDto>, customerName?: string): CreditNoteDto {
    const { workspaceId: _w, ...dto } = cn;
    const allocs = this.allocations.filter(a => a.creditNoteId === cn.id).map(({ workspaceId: _aw, ...a }) => a);
    const refs = this.refunds.filter(r => r.creditNoteId === cn.id).map(({ workspaceId: _rw, ...r }) => r);
    return {
      ...dto,
      customerName: customerName ?? dto.customerName,
      allocations: allocs,
      refunds: refs,
    };
  }

  async listCreditNotes(workspaceId: string, filters?: { customerId?: string; status?: string }): Promise<CreditNoteDto[]> {
    const nameMap = await this.resolveCustomerNameMap(workspaceId);
    return this.creditNotesList
      .filter(
        c =>
          c.workspaceId === workspaceId && (!filters?.customerId || c.customerId === filters.customerId) && (!filters?.status || c.status === filters.status),
      )
      .map(c => this.attachCreditNoteRelations(c, nameMap.get(c.customerId)));
  }

  async getCreditNote(workspaceId: string, creditNoteId: string): Promise<CreditNoteDto | null> {
    const found = this.creditNotesList.find(c => c.id === creditNoteId && c.workspaceId === workspaceId);
    if (!found) return null;
    const cust = await this.crmStore.getCustomerById(workspaceId, found.customerId);
    return this.attachCreditNoteRelations(found, cust?.companyName);
  }

  async createCreditNote(workspaceId: string, _actorId: string | null, input: CreateCreditNoteInput): Promise<CreditNoteDto> {
    const customer = await this.crmStore.getCustomerById(workspaceId, input.customerId);
    if (!customer) throw new BillingError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');

    const branding = await this.getBillingBranding(workspaceId);
    const taxes = await this.ensureTaxDefaults(workspaceId);
    const ws = await this.getWorkspaceInfo(workspaceId);
    const currency = (input.currency || customer.currency || ws.defaultCurrency || 'NGN').toUpperCase();
    const exchangeRateMicros = await this.getExchangeRate(workspaceId, currency, input.exchangeRateMicros);
    const issueDate = input.issueDate || todayIso();

    const { lineDtos, totals } = resolveLineItemsAndTotals({
      liveTax: input.liveTax,
      items: input.items,
      taxRates: taxes,
      discountType: input.discountType,
      discountValue: input.discountValue,
      discountTiming: input.discountTiming,
      adjustmentMinor: input.adjustmentMinor,
      idGenerator: () => randomUUID(),
    });
    await authorizeDocument(this.finance, workspaceId, _actorId, {
      type: 'credit note',
      customerId: customer.id,
      currency,
      input,
      overpayment: input.overpayment,
      totals,
      lines: lineDtos,
      description: input.reason || lineDtos.map(l => l.name).join(', '),
      resolved: { issueDate, exchangeRateMicros },
      issueCredit: (input.status ?? 'open') === 'open',
    });

    const creditNoteNumber =
      input.documentNumberOverride?.trim() ||
      (await this.allocateDocumentNumber(workspaceId, 'credit_note', {
        clientCode: customer.code || customer.companyName.slice(0, 4),
        date: new Date(`${issueDate}T00:00:00Z`),
      }));

    const now = new Date().toISOString();
    const cn: Scoped<CreditNoteDto> = {
      id: randomUUID(),
      workspaceId,
      customerId: customer.id,
      customerName: customer.companyName,
      sourceInvoiceId: input.sourceInvoiceId ?? null,
      postingAccountId: input.postingAccountId ?? null,
      fundingAccount: input.fundingAccount ?? null,
      creditNoteNumber,
      publicToken: generateOpaqueToken(24),
      status: input.status ?? 'open',
      issueDate,
      currency,
      exchangeRateMicros,
      subtotalMinor: totals.subtotalMinor,
      discountType: input.discountType ?? 'none',
      discountValue: input.discountValue ?? 0,
      discountTiming: input.discountTiming ?? 'before_tax',
      discountMinor: totals.discountMinor,
      taxTotalMinor: totals.taxTotalMinor,
      adjustmentMinor: totals.adjustmentMinor,
      totalMinor: totals.totalMinor,
      creditsAppliedMinor: 0,
      refundedMinor: 0,
      remainingMinor: totals.totalMinor,
      taxBreakdown: totals.taxBreakdown,
      liveTax: input.liveTax,
      reason: input.reason ?? '',
      notes: input.notes ?? '',
      terms: input.terms ?? branding.defaultCreditNoteTerms,
      templateKey: input.templateKey ?? branding.defaultTemplate,
      viewedAt: null,
      viewCount: 0,
      pdfVersion: 1,
      items: lineDtos,
      allocations: [],
      refunds: [],
      createdAt: now,
      updatedAt: now,
    };

    if (
      input.liveTax &&
      this.creditNotesList.some(
        r =>
          r.workspaceId === workspaceId &&
          (r.liveTax?.requestId === input.liveTax!.requestId || (r.status !== 'void' && r.liveTax && r.sourceInvoiceId === input.sourceInvoiceId)),
      )
    )
      throw new BillingError(409, 'TAX_DUPLICATE', 'This tax document is already recorded');
    this.creditNotesList.unshift(cn);
    await this.recordDocument(cn, undefined, false, input.overpayment?.input.offlineMethodId ?? undefined);
    return this.attachCreditNoteRelations(cn, customer.companyName);
  }

  async updateCreditNote(workspaceId: string, creditNoteId: string, _actorId: string | null, input: UpdateCreditNoteInput): Promise<CreditNoteDto | null> {
    const cn = this.creditNotesList.find(c => c.id === creditNoteId && c.workspaceId === workspaceId);
    if (!cn) return null;
    if (cn.liveTax) throw new BillingError(409, 'TAX_DOCUMENT_FIXED', 'Posted tax documents are immutable. Use a credit or void and reissue.');
    if (cn.fundingAccount) throw new BillingError(409, 'FUNDED_CREDIT_FIXED', 'A credit funded by a payment can only be allocated or refunded.');
    if (cn.status !== 'draft' && input.postingAccountId !== undefined && input.postingAccountId !== (cn.postingAccountId ?? null))
      throw new BillingError(409, 'POSTING_ACCOUNT_FIXED', 'The posting account is locked after issue.');
    if (cn.creditsAppliedMinor > 0 || cn.refundedMinor > 0 || cn.status === 'void' || cn.status === 'closed') {
      throw new BillingError(400, 'CREDIT_IN_USE', 'Cannot edit a credit note that is void, closed, or already has allocations/refunds');
    }
    if (cn.status === 'open' && input.status === 'draft') {
      throw new BillingError(409, 'CREDIT_NOTE_ALREADY_ISSUED', 'An issued credit note cannot return to draft.');
    }
    const version = cn.pdfVersion;
    const taxes = await this.ensureTaxDefaults(workspaceId);
    const currency = (input.currency || cn.currency).toUpperCase();
    const exchangeRateMicros =
      input.exchangeRateMicros ?? (currency === cn.currency ? cn.exchangeRateMicros : await this.getExchangeRate(workspaceId, currency));
    if (
      cn.status !== 'draft' &&
      (currency !== cn.currency || exchangeRateMicros !== cn.exchangeRateMicros || (input.issueDate && input.issueDate !== cn.issueDate))
    ) {
      throw new BillingError(409, 'CREDIT_TERMS_POSTED', 'Currency, exchange rate and issue date are fixed after credit note issuance');
    }
    const rawItems: DocumentLineItemInput[] =
      input.items ??
      cn.items.map(it => ({
        itemType: it.itemType,
        catalogItemId: it.catalogItemId,
        name: it.name,
        description: it.description,
        quantity: it.quantity,
        unit: it.unit,
        unitPriceMinor: it.unitPriceMinor,
        discountBps: it.discountBps,
        taxRateIds: it.taxRateIds,
        isOptional: it.isOptional,
        isSelected: it.isSelected,
      }));
    const { lineDtos, totals } = resolveLineItemsAndTotals({
      items: rawItems,
      taxRates: taxes,
      discountType: input.discountType ?? cn.discountType,
      discountValue: input.discountValue ?? cn.discountValue,
      discountTiming: input.discountTiming ?? cn.discountTiming,
      adjustmentMinor: input.adjustmentMinor ?? cn.adjustmentMinor,
      idGenerator: () => randomUUID(),
    });
    await authorizeDocument(this.finance, workspaceId, _actorId, {
      type: 'credit note',
      customerId: cn.customerId,
      currency: currency,
      input: input,
      totals,
      lines: lineDtos,
      description: input.reason || lineDtos.map(l => l.name).join(', '),
      resolved: { exchangeRateMicros },
      prior: cn,
      issueCredit: (input.status ?? cn.status) === 'open',
    });
    if (cn.pdfVersion !== version) throw new BillingError(409, 'CREDIT_NOTE_CHANGED', 'Credit note changed during this operation. Refresh it and retry.');
    const now = new Date().toISOString();
    const priorDocument = { ...cn };
    if (input.postingAccountId !== undefined) cn.postingAccountId = input.postingAccountId;
    cn.issueDate = input.issueDate ?? cn.issueDate;
    cn.currency = currency;
    cn.exchangeRateMicros = exchangeRateMicros;
    if (input.status === 'draft' || input.status === 'open') cn.status = input.status;
    cn.subtotalMinor = totals.subtotalMinor;
    cn.discountType = input.discountType ?? cn.discountType;
    cn.discountValue = input.discountValue ?? cn.discountValue;
    cn.discountTiming = input.discountTiming ?? cn.discountTiming;
    cn.discountMinor = totals.discountMinor;
    cn.taxTotalMinor = totals.taxTotalMinor;
    cn.adjustmentMinor = totals.adjustmentMinor;
    cn.totalMinor = totals.totalMinor;
    cn.remainingMinor = totals.totalMinor;
    cn.taxBreakdown = totals.taxBreakdown;
    cn.reason = input.reason ?? cn.reason;
    cn.notes = input.notes ?? cn.notes;
    cn.terms = input.terms ?? cn.terms;
    cn.templateKey = input.templateKey ?? cn.templateKey;
    cn.items = lineDtos;
    cn.pdfVersion += 1;
    cn.updatedAt = now;
    await this.recordDocument(cn, priorDocument);
    return this.attachCreditNoteRelations(cn);
  }

  async voidCreditNote(workspaceId: string, creditNoteId: string, _actorId: string | null): Promise<CreditNoteDto | null> {
    const found = this.creditNotesList.find(c => c.id === creditNoteId && c.workspaceId === workspaceId);
    if (!found) return null;
    if (found.liveTax && found.status === 'void') return found;
    if (found.fundingAccount) throw new BillingError(409, 'FUNDED_CREDIT_FIXED', 'A credit funded by a payment can only be allocated or refunded.');
    if (found.creditsAppliedMinor > 0 || found.refundedMinor > 0) {
      throw new BillingError(400, 'CREDIT_IN_USE', 'Cannot void a credit note that has allocations or refunds');
    }
    await this.recordDocument(found, undefined, true);
    found.status = 'void';
    found.remainingMinor = 0;
    found.pdfVersion += 1;
    found.updatedAt = new Date().toISOString();
    return this.attachCreditNoteRelations(found);
  }

  async applyCreditNoteToInvoice(
    workspaceId: string,
    creditNoteId: string,
    _actorId: string | null,
    input: { invoiceId: string; amountMinor: number; notes?: string; historicalImport?: boolean },
  ): Promise<{ creditNote: CreditNoteDto; invoice: InvoiceDto; allocation: CreditAllocationDto }> {
    const cn = this.creditNotesList.find(c => c.id === creditNoteId && c.workspaceId === workspaceId);
    if (!cn) throw new BillingError(404, 'CREDIT_NOTE_NOT_FOUND', 'Credit note not found');
    const inv = this.invoicesList.find(i => i.id === input.invoiceId && i.workspaceId === workspaceId);
    if (!inv) throw new BillingError(404, 'INVOICE_NOT_FOUND', 'Invoice not found');

    if (cn.liveTax && cn.sourceInvoiceId !== inv.id) throw new BillingError(409, 'TAX_CREDIT_SOURCE', 'Apply this tax credit to its original invoice.');
    if (cn.status === 'void' || cn.status === 'closed' || (!input.historicalImport && cn.status === 'draft')) {
      throw new BillingError(400, 'CREDIT_NOTE_UNAVAILABLE', 'Credit note has no available credit');
    }
    if (inv.status === 'void' || inv.status === 'paid' || (!input.historicalImport && inv.status === 'draft')) {
      throw new BillingError(400, 'INVOICE_NOT_PAYABLE', 'Cannot apply credit to a paid or void invoice');
    }
    if (cn.customerId !== inv.customerId) {
      throw new BillingError(400, 'CUSTOMER_MISMATCH', 'Credit note and invoice must belong to the same customer');
    }
    if (cn.currency !== inv.currency) {
      throw new BillingError(400, 'CURRENCY_MISMATCH', 'Credit note and invoice currencies must match');
    }
    if (input.amountMinor <= 0 || input.amountMinor > cn.remainingMinor) {
      throw new BillingError(400, 'EXCEEDS_CREDIT_BALANCE', 'Allocation exceeds credit note remaining balance');
    }
    if (input.amountMinor > inv.balanceDueMinor) {
      throw new BillingError(400, 'EXCEEDS_INVOICE_DUE', 'Allocation exceeds invoice balance due');
    }

    const now = new Date().toISOString();
    const alloc: Scoped<CreditAllocationDto> = {
      id: randomUUID(),
      workspaceId,
      creditNoteId: cn.id,
      creditNoteNumber: cn.creditNoteNumber,
      invoiceId: inv.id,
      invoiceNumber: inv.invoiceNumber,
      amountMinor: input.amountMinor,
      notes: input.notes ?? '',
      createdAt: now,
    };
    this.allocations.unshift(alloc);

    cn.creditsAppliedMinor += input.amountMinor;
    cn.remainingMinor -= input.amountMinor;
    cn.status = cn.remainingMinor === 0 ? 'closed' : 'partially_applied';
    cn.pdfVersion += 1;
    cn.updatedAt = now;

    inv.creditsAppliedMinor += input.amountMinor;
    inv.balanceDueMinor -= input.amountMinor;
    if (inv.balanceDueMinor === 0) {
      inv.status = 'paid';
      inv.paidAt = now;
    } else {
      inv.status = 'partially_paid';
    }
    inv.pdfVersion += 1;
    inv.updatedAt = now;

    if (!input.historicalImport)
      await this.capture(cn, 'credit_note', cn.id, cn.creditNoteNumber + ' · allocation', todayIso(), [
        {
          ...balanceEffect('customerCredit', -cn.remainingMinor - input.amountMinor, -cn.remainingMinor),
          rateMicros: String(cn.exchangeRateMicros),
          allocationId: alloc.id,
        },
        {
          ...balanceEffect('receivable', inv.balanceDueMinor + input.amountMinor, inv.balanceDueMinor),
          rateMicros: String(inv.exchangeRateMicros),
          invoiceId: inv.id,
        },
      ]);
    const { workspaceId: _aw, ...allocDto } = alloc;
    const { workspaceId: _iw, ...invDto } = inv;
    return {
      creditNote: this.attachCreditNoteRelations(cn),
      invoice: invDto,
      allocation: allocDto,
    };
  }

  async refundCreditNote(
    workspaceId: string,
    creditNoteId: string,
    _actorId: string | null,
    input: { amountMinor: number; refundDate?: string; bankAccountId?: string | null; paymentMode: string; reference?: string; notes?: string },
  ): Promise<{ creditNote: CreditNoteDto; refund: CreditRefundDto }> {
    if (!(await validPaymentBank(this.ledger, workspaceId, input.bankAccountId, input.paymentMode)))
      throw new BillingError(400, 'INVALID_BANK', 'Choose a mapped bank for bank transfers.');
    const cn = this.creditNotesList.find(c => c.id === creditNoteId && c.workspaceId === workspaceId);
    if (!cn) throw new BillingError(404, 'CREDIT_NOTE_NOT_FOUND', 'Credit note not found');
    if (cn.liveTax) throw new BillingError(409, 'TAX_CREDIT_SOURCE', 'Apply this tax credit to its original invoice.');
    if (cn.status === 'void' || cn.status === 'closed' || cn.status === 'draft') {
      throw new BillingError(400, 'CREDIT_NOTE_UNAVAILABLE', 'Credit note cannot be refunded');
    }
    if (input.amountMinor <= 0 || input.amountMinor > cn.remainingMinor) {
      throw new BillingError(400, 'EXCEEDS_CREDIT_BALANCE', 'Refund exceeds remaining credit balance');
    }

    const version = cn.pdfVersion;
    await this.finance.authorize(
      workspaceId,
      _actorId,
      {
        action: 'refund',
        operation: 'Credit note refund',
        customerId: cn.customerId,
        currency: cn.currency,
        amountMinor: input.amountMinor,
        documentId: cn.id,
        documentVersion: String(version),
        documentTotalMinor: cn.totalMinor,
        description: cn.creditNoteNumber + ' · ' + input.paymentMode + ' · ' + (input.reference || input.notes || ''),
      },
      { input, remaining: cn.remainingMinor, refundDate: input.refundDate || todayIso() },
      {
        details: () => ({
          reference: input.reference || cn.creditNoteNumber,
          method: input.paymentMode,
          date: input.refundDate || todayIso(),
          notes: input.notes,
          availableMinor: cn.remainingMinor,
          invoiceId: cn.sourceInvoiceId,
        }),
      },
    );
    if (cn.pdfVersion !== version) throw new BillingError(409, 'CREDIT_NOTE_CHANGED', 'Credit changed. Refresh and retry.');
    const now = new Date().toISOString();
    const refund: Scoped<CreditRefundDto> = {
      id: randomUUID(),
      workspaceId,
      creditNoteId: cn.id,
      amountMinor: input.amountMinor,
      refundDate: input.refundDate || todayIso(),
      bankAccountId: input.bankAccountId ?? null,
      paymentMode: input.paymentMode,
      reference: input.reference ?? '',
      notes: input.notes ?? '',
      createdAt: now,
    };
    this.refunds.unshift(refund);

    cn.refundedMinor += input.amountMinor;
    cn.remainingMinor -= input.amountMinor;
    cn.status = cn.remainingMinor === 0 ? 'closed' : 'partially_applied';
    cn.pdfVersion += 1;
    cn.updatedAt = now;
    await this.capture(
      cn,
      'credit_note',
      cn.id,
      cn.creditNoteNumber + ' · refund',
      refund.refundDate,
      [
        balanceEffect('customerCredit', -cn.remainingMinor - input.amountMinor, -cn.remainingMinor),
        {
          ...balanceEffect(
            input.paymentMode === 'cash' ? 'cash' : ['paystack', 'flutterwave'].includes(input.paymentMode) ? 'clearing' : 'bank',
            cn.remainingMinor + input.amountMinor,
            cn.remainingMinor,
          ),
          ledgerId: input.bankAccountId ?? undefined,
        },
      ],
      input.paymentMode,
    );

    const { workspaceId: _rw, ...refundDto } = refund;
    return {
      creditNote: this.attachCreditNoteRelations(cn),
      refund: refundDto,
    };
  }

  async listInvoiceAllocations(workspaceId: string, invoiceId: string): Promise<CreditAllocationDto[]> {
    return this.allocations.filter(a => a.workspaceId === workspaceId && a.invoiceId === invoiceId).map(({ workspaceId: _w, ...dto }) => dto);
  }

  // --- 3.6 Public Documents, Comments & PDF Render Data ---

  async getPublicInvoice(token: string, appUrl: string, trackView = true): Promise<PublicInvoicePayload | null> {
    const inv = this.invoicesList.find(i => i.publicToken === token);
    if (!inv) return null;
    if (trackView) {
      const now = new Date().toISOString();
      inv.viewCount += 1;
      inv.viewedAt = inv.viewedAt ?? now;
      if (inv.status === 'sent') inv.status = 'viewed';
    }
    const [workspace, customer, allocs, docComments] = await Promise.all([
      this.buildPublicWorkspace(inv.workspaceId),
      this.buildPublicCustomer(inv.workspaceId, inv.customerId),
      this.listInvoiceAllocations(inv.workspaceId, inv.id),
      this.listDocumentComments(inv.workspaceId, 'invoice', inv.id),
    ]);
    const { workspaceId: _w, ...dto } = inv;
    const base = appUrl.replace(/\/$/, '');
    return {
      documentType: 'invoice',
      invoice: { ...dto, postingAccountId: undefined, customerName: customer.companyName },
      workspace,
      customer,
      allocations: allocs,
      payments: [],
      paymentOptions: {
        gateways: [],
        offlineMethods: [],
        allowOfflineProof: inv.allowedPaymentMethods.includes('offline'),
        allowPartialPayment: inv.balanceDueMinor > 0,
      },
      comments: docComments,
      pdfUrl: `${base}/api/v1/public/invoice/${token}/pdf`,
      htmlUrl: `${base}/api/v1/public/invoice/${token}/html`,
    };
  }

  async getPublicEstimate(token: string, appUrl: string, trackView = true): Promise<PublicEstimatePayload | null> {
    const est = this.estimatesList.find(e => e.publicToken === token);
    if (!est) return null;
    if (trackView) {
      const now = new Date().toISOString();
      est.viewCount += 1;
      est.viewedAt = est.viewedAt ?? now;
      if (est.status === 'sent') est.status = 'viewed';
    }
    const [workspace, customer, docComments] = await Promise.all([
      this.buildPublicWorkspace(est.workspaceId),
      this.buildPublicCustomer(est.workspaceId, est.customerId),
      this.listDocumentComments(est.workspaceId, 'estimate', est.id),
    ]);
    const { workspaceId: _w, ...dto } = est;
    const base = appUrl.replace(/\/$/, '');
    return {
      documentType: 'estimate',
      estimate: { ...dto, customerName: customer.companyName },
      workspace,
      customer,
      comments: docComments,
      pdfUrl: `${base}/api/v1/public/estimate/${token}/pdf`,
      htmlUrl: `${base}/api/v1/public/estimate/${token}/html`,
    };
  }

  async getPublicCreditNote(token: string, appUrl: string, trackView = true): Promise<PublicCreditNotePayload | null> {
    const cn = this.creditNotesList.find(c => c.publicToken === token);
    if (!cn) return null;
    if (trackView) {
      const now = new Date().toISOString();
      cn.viewCount += 1;
      cn.viewedAt = cn.viewedAt ?? now;
    }
    const [workspace, customer, docComments] = await Promise.all([
      this.buildPublicWorkspace(cn.workspaceId),
      this.buildPublicCustomer(cn.workspaceId, cn.customerId),
      this.listDocumentComments(cn.workspaceId, 'credit_note', cn.id),
    ]);
    const base = appUrl.replace(/\/$/, '');
    return {
      documentType: 'credit_note',
      creditNote: { ...this.attachCreditNoteRelations(cn, customer.companyName), postingAccountId: undefined },
      workspace,
      customer,
      comments: docComments,
      pdfUrl: `${base}/api/v1/public/credit-note/${token}/pdf`,
      htmlUrl: `${base}/api/v1/public/credit-note/${token}/html`,
    };
  }

  async acceptPublicEstimate(
    token: string,
    input: { signerName: string; signerEmail: string; signatureData: string; selectedOptionalItemIds?: string[]; ipAddress?: string; userAgent?: string },
  ): Promise<{ estimate: EstimateDto; convertedInvoice: InvoiceDto | null; convertedProjectId: string | null } | null> {
    const est = this.estimatesList.find(e => e.publicToken === token);
    if (!est) return null;
    if (['accepted', 'invoiced', 'declined'].includes(est.status)) {
      throw new BillingError(400, 'ESTIMATE_FINALIZED', `Estimate has already been ${est.status}`);
    }

    // Recompute totals if client toggled optional items
    if (input.selectedOptionalItemIds) {
      const selectedSet = new Set(input.selectedOptionalItemIds);
      const taxes = await this.ensureTaxDefaults(est.workspaceId);
      const updatedItemsInput: DocumentLineItemInput[] = est.items.map(it => ({
        itemType: it.itemType,
        catalogItemId: it.catalogItemId,
        name: it.name,
        description: it.description,
        quantity: it.quantity,
        unit: it.unit,
        unitPriceMinor: it.unitPriceMinor,
        discountBps: it.discountBps,
        taxRateIds: it.taxRateIds,
        isOptional: it.isOptional,
        isSelected: it.isOptional ? selectedSet.has(it.id) : true,
      }));
      const { lineDtos, totals } = resolveLineItemsAndTotals({
        items: updatedItemsInput,
        taxRates: taxes,
        discountType: est.discountType,
        discountValue: est.discountValue,
        discountTiming: est.discountTiming,
        adjustmentMinor: est.adjustmentMinor,
        idGenerator: () => randomUUID(),
      });
      await checkPublicPricing(this.finance, est, est.items, lineDtos, totals);
      est.items = lineDtos;
      est.subtotalMinor = totals.subtotalMinor;
      est.discountMinor = totals.discountMinor;
      est.taxTotalMinor = totals.taxTotalMinor;
      est.totalMinor = totals.totalMinor;
      est.depositMinor = computeEstimateDepositMinor(totals.totalMinor, est.depositType, est.depositValue);
      est.taxBreakdown = totals.taxBreakdown;
    }

    const now = new Date().toISOString();
    est.status = 'accepted';
    est.acceptedAt = now;
    est.acceptedByName = input.signerName;
    est.acceptedByEmail = input.signerEmail;
    est.acceptedSignature = input.signatureData;
    est.acceptedIp = input.ipAddress ?? '127.0.0.1';
    est.pdfVersion += 1;
    est.updatedAt = now;

    let convertedInvoice: InvoiceDto | null = null;
    let convertedProjectId: string | null = null;
    // A signature accepts this estimate. A governed invoice still needs a staff request.
    if ((est.autoConvertToInvoice || est.depositMinor > 0) && !(await governedDiscount(this.finance, est.workspaceId, est, est.items))) {
      const conv = await this.convertEstimateToInvoice(est.workspaceId, est.id, null, {
        createProject: est.autoCreateProject,
        mode: 'full',
      });
      convertedInvoice = conv.invoice;
      convertedProjectId = conv.projectId;
    }

    const { workspaceId: _w, ...eDto } = est;
    return { estimate: eDto, convertedInvoice, convertedProjectId };
  }

  async declinePublicEstimate(token: string, reason: string): Promise<EstimateDto | null> {
    const est = this.estimatesList.find(e => e.publicToken === token);
    if (!est) return null;
    if (['accepted', 'invoiced'].includes(est.status)) {
      throw new BillingError(400, 'ESTIMATE_FINALIZED', 'Accepted or invoiced estimates cannot be declined');
    }
    const now = new Date().toISOString();
    est.status = 'declined';
    est.declinedAt = now;
    est.declineReason = reason;
    est.pdfVersion += 1;
    est.updatedAt = now;
    const { workspaceId: _w, ...eDto } = est;
    return eDto;
  }

  async addPublicDocumentComment(
    docType: BillingDocType,
    token: string,
    input: { authorName: string; authorEmail: string; body: string },
  ): Promise<DocumentCommentDto | null> {
    const found =
      docType === 'invoice'
        ? this.invoicesList.find(i => i.publicToken === token)
        : docType === 'estimate'
          ? this.estimatesList.find(e => e.publicToken === token)
          : this.creditNotesList.find(c => c.publicToken === token);
    if (!found) return null;

    const comment: Scoped<DocumentCommentDto> = {
      id: randomUUID(),
      workspaceId: found.workspaceId,
      documentType: docType,
      documentId: found.id,
      authorType: 'client',
      authorName: input.authorName,
      authorEmail: input.authorEmail,
      body: input.body,
      createdAt: new Date().toISOString(),
    };
    this.comments.push(comment);
    const { workspaceId: _w, ...dto } = comment;
    return dto;
  }

  async listDocumentComments(workspaceId: string, docType: BillingDocType, documentId: string): Promise<DocumentCommentDto[]> {
    return this.comments
      .filter(c => c.workspaceId === workspaceId && c.documentType === docType && c.documentId === documentId)
      .map(({ workspaceId: _w, ...dto }) => dto);
  }

  private async buildRenderEnvelope(
    workspaceId: string,
    docType: BillingDocType,
    doc: InvoiceDto | EstimateDto | CreditNoteDto,
    appUrl: string,
  ): Promise<DocumentRenderEnvelope> {
    const [workspace, customer, branding] = await Promise.all([
      this.buildPublicWorkspace(workspaceId),
      this.buildPublicCustomer(workspaceId, doc.customerId),
      this.getBillingBranding(workspaceId),
    ]);
    const base = appUrl.replace(/\/$/, '');

    if (docType === 'invoice') {
      const inv = doc as InvoiceDto;
      const offlineMethods =
        inv.allowedPaymentMethods.includes('offline') && this.offlineMethodsProvider ? await this.offlineMethodsProvider(workspaceId, inv.currency) : [];
      return {
        workspaceId,
        documentId: inv.id,
        documentType: 'invoice',
        documentNumber: inv.invoiceNumber,
        pdfVersion: inv.pdfVersion,
        templateKey: inv.templateKey,
        paperSize: branding.paperSize,
        renderInput: {
          templateKey: inv.templateKey,
          paperSize: branding.paperSize,
          documentKind: 'INVOICE',
          documentNumber: inv.invoiceNumber,
          status: inv.status,
          issueDate: inv.issueDate,
          secondaryDateLabel: 'Due Date',
          secondaryDateValue: inv.dueDate,
          currency: inv.currency,
          publicUrl: `${base}/p/invoice/${inv.publicToken}`,
          workspace,
          customer,
          items: inv.items,
          subtotalMinor: inv.subtotalMinor,
          discountMinor: inv.discountMinor,
          taxTotalMinor: inv.taxTotalMinor,
          adjustmentMinor: inv.adjustmentMinor,
          totalMinor: inv.totalMinor,
          amountPaidMinor: inv.amountPaidMinor,
          creditsAppliedMinor: inv.creditsAppliedMinor,
          balanceDueMinor: inv.balanceDueMinor,
          taxBreakdown: inv.taxBreakdown,
          paymentSchedule: inv.paymentSchedule,
          offlinePaymentAccounts: offlineMethods,
          notes: inv.notes,
          terms: inv.terms,
        },
      };
    }

    if (docType === 'estimate') {
      const est = doc as EstimateDto;
      return {
        workspaceId,
        documentId: est.id,
        documentType: 'estimate',
        documentNumber: est.estimateNumber,
        pdfVersion: est.pdfVersion,
        templateKey: est.templateKey,
        paperSize: branding.paperSize,
        renderInput: {
          templateKey: est.templateKey,
          paperSize: branding.paperSize,
          documentKind: 'ESTIMATE',
          documentNumber: est.estimateNumber,
          status: est.status,
          issueDate: est.issueDate,
          secondaryDateLabel: 'Expiry Date',
          secondaryDateValue: est.expiryDate,
          currency: est.currency,
          publicUrl: `${base}/p/estimate/${est.publicToken}`,
          workspace,
          customer,
          items: est.items,
          subtotalMinor: est.subtotalMinor,
          discountMinor: est.discountMinor,
          taxTotalMinor: est.taxTotalMinor,
          adjustmentMinor: est.adjustmentMinor,
          totalMinor: est.totalMinor,
          depositMinor: est.depositMinor,
          taxBreakdown: est.taxBreakdown,
          notes: est.notes,
          terms: est.terms,
          signature:
            est.acceptedAt && est.acceptedByName && est.acceptedSignature
              ? {
                  name: est.acceptedByName,
                  email: est.acceptedByEmail ?? undefined,
                  signedAt: est.acceptedAt,
                  signatureData: est.acceptedSignature,
                }
              : null,
        },
      };
    }

    const cn = doc as CreditNoteDto;
    return {
      workspaceId,
      documentId: cn.id,
      documentType: 'credit_note',
      documentNumber: cn.creditNoteNumber,
      pdfVersion: cn.pdfVersion,
      templateKey: cn.templateKey,
      paperSize: branding.paperSize,
      renderInput: {
        templateKey: cn.templateKey,
        paperSize: branding.paperSize,
        documentKind: 'CREDIT NOTE',
        documentNumber: cn.creditNoteNumber,
        status: cn.status,
        issueDate: cn.issueDate,
        secondaryDateLabel: cn.reason ? 'Reason' : undefined,
        secondaryDateValue: cn.reason || undefined,
        currency: cn.currency,
        publicUrl: `${base}/p/credit-note/${cn.publicToken}`,
        workspace,
        customer,
        items: cn.items,
        subtotalMinor: cn.subtotalMinor,
        discountMinor: cn.discountMinor,
        taxTotalMinor: cn.taxTotalMinor,
        adjustmentMinor: cn.adjustmentMinor,
        totalMinor: cn.totalMinor,
        remainingMinor: cn.remainingMinor,
        taxBreakdown: cn.taxBreakdown,
        notes: cn.notes,
        terms: cn.terms,
      },
    };
  }

  async getPublicDocumentRenderEnvelope(docType: BillingDocType, token: string, appUrl: string): Promise<DocumentRenderEnvelope | null> {
    if (docType === 'invoice') {
      const inv = this.invoicesList.find(i => i.publicToken === token);
      if (!inv) return null;
      return this.buildRenderEnvelope(inv.workspaceId, 'invoice', inv, appUrl);
    }
    if (docType === 'estimate') {
      const est = this.estimatesList.find(e => e.publicToken === token);
      if (!est) return null;
      return this.buildRenderEnvelope(est.workspaceId, 'estimate', est, appUrl);
    }
    const cn = this.creditNotesList.find(c => c.publicToken === token);
    if (!cn) return null;
    return this.buildRenderEnvelope(cn.workspaceId, 'credit_note', this.attachCreditNoteRelations(cn), appUrl);
  }

  async getPrivateDocumentRenderEnvelope(
    workspaceId: string,
    docType: BillingDocType,
    documentId: string,
    appUrl: string,
  ): Promise<DocumentRenderEnvelope | null> {
    if (docType === 'invoice') {
      const inv = await this.getInvoice(workspaceId, documentId);
      if (!inv) return null;
      return this.buildRenderEnvelope(workspaceId, 'invoice', inv, appUrl);
    }
    if (docType === 'estimate') {
      const est = await this.getEstimate(workspaceId, documentId);
      if (!est) return null;
      return this.buildRenderEnvelope(workspaceId, 'estimate', est, appUrl);
    }
    const cn = await this.getCreditNote(workspaceId, documentId);
    if (!cn) return null;
    return this.buildRenderEnvelope(workspaceId, 'credit_note', cn, appUrl);
  }

  async getInvoiceByPublicToken(token: string): Promise<{ workspaceId: string; invoice: InvoiceDto } | null> {
    const inv = this.invoicesList.find(i => i.publicToken === token);
    if (!inv) return null;
    const { workspaceId, ...dto } = inv;
    return { workspaceId, invoice: dto };
  }

  async applyInvoicePaymentDelta(
    workspaceId: string,
    invoiceId: string,
    deltaAmountPaidMinor: number,
    opts?: { paidAt?: Date | null; activityVerb?: string; actorId?: string | null; metadata?: Record<string, unknown> },
  ): Promise<InvoiceDto> {
    const found = this.invoicesList.find(i => i.id === invoiceId && i.workspaceId === workspaceId);
    if (!found) throw new BillingError(404, 'INVOICE_NOT_FOUND', 'Invoice not found');
    if (found.status === 'void') throw new BillingError(400, 'INVOICE_VOID', 'Cannot apply payment to void invoice');

    const now = new Date().toISOString();
    if (opts?.metadata?.correction) {
      const block = await correctionBlock(this.ledger, workspaceId, 'payment', String(opts.metadata.paymentId), String(opts.metadata.paymentDate));
      if (block) throw new BillingError(409, 'POSTING_PROTECTED', block);
    }
    const nextPaid = found.amountPaidMinor + deltaAmountPaidMinor;
    if (!Number.isSafeInteger(nextPaid) || nextPaid < 0 || (deltaAmountPaidMinor > 0 && deltaAmountPaidMinor > found.balanceDueMinor)) {
      throw new BillingError(409, 'INVOICE_PAYMENT_AMOUNT_INVALID', 'Payment is outside the current invoice balance.');
    }
    const nextBalance = Math.max(0, found.totalMinor - nextPaid - found.creditsAppliedMinor);

    found.amountPaidMinor = nextPaid;
    found.balanceDueMinor = nextBalance;
    if (nextBalance === 0) {
      found.status = 'paid';
      found.paidAt = opts?.paidAt ? opts.paidAt.toISOString() : (found.paidAt ?? now);
    } else if (nextPaid > 0 || found.creditsAppliedMinor > 0) {
      found.status = 'partially_paid';
      found.paidAt = null;
    } else {
      found.status = found.dueDate < todayIso() ? 'overdue' : 'sent';
      found.paidAt = null;
    }
    found.pdfVersion += 1;
    found.updatedAt = now;

    if (opts?.metadata?.paymentId && deltaAmountPaidMinor) {
      const m = opts.metadata;
      const delta = deltaAmountPaidMinor;
      const deduction = Math.sign(delta) * Number(m.withheldMinor ?? 0);
      const before = m.settlementRateMicros ? Number(m.receiptRemaining) : -(nextBalance + delta);
      const fee = Number(m.postingFeeMinor ?? 0);
      const cash = balanceEffect(String(m.cashAccount), before, before + delta - deduction - fee);
      await this.capture(
        found,
        'payment',
        String(m.paymentId),
        String(m.receiptNumber ?? m.reference),
        String(m.paymentDate),
        [
          m.settlementRateMicros ? { ...cash, rateMicros: String(m.settlementRateMicros), invoiceId } : cash,
          balanceEffect('receivable', nextBalance + delta, nextBalance),
          ...(found.liveTax ? [{ account: 'tax:' + found.liveTax.rules.whtAccountId, amount: String(deduction) }] : []),
          ...(fee ? [{ account: 'fee', amount: String(fee) }] : []),
        ],
        String(m.postingChannel),
      );
    }
    const { workspaceId: _w, ...dto } = found;
    return dto;
  }
}

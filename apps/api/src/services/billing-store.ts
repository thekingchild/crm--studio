import type { SubscriptionStore } from './subscriptions.js';
import type {
  BillingBrandingDto,
  BillingDocType,
  BillingReminderDto,
  CatalogItemDto,
  CreditAllocationDto,
  CreditNoteDto,
  CreditRefundDto,
  DocumentCommentDto,
  DocumentLineItemInput,
  DocumentNumberingConfigDto,
  DocumentType,
  EstimateDepositType,
  EstimateDto,
  InvoiceDto,
  InvoicePaymentMethodKey,
  OfflinePaymentMethodDto,
  PaymentScheduleItemDto,
  PdfTemplateKey,
  PublicCreditNotePayload,
  PublicEstimatePayload,
  PublicInvoicePayload,
  RecurringFrequency,
  RecurringInvoiceDto,
  RecurringStatus,
  TaxRateDto,
  TaxType,
  UnbilledItemsPayload,
  WorkspaceCurrencyDto,
} from '@crm-studio/shared';
import type { PdfDocumentRenderInput } from '@crm-studio/pdf-templates';

export class BillingError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface CreateInvoiceInput {
  postingAccountId?: string | null;
  liveTax?: import('@crm-studio/shared').LiveTax;
  conversionSource?: { id: string; pdfVersion: number };
  customerId: string;
  projectId?: string | null;
  issueDate?: string;
  dueDate?: string;
  currency?: string;
  exchangeRateMicros?: number;
  discountType?: 'none' | 'percent' | 'fixed';
  discountValue?: number;
  discountTiming?: 'before_tax' | 'after_tax';
  adjustmentMinor?: number;
  depositType?: EstimateDepositType;
  depositValue?: number;
  notes?: string;
  terms?: string;
  internalNotes?: string;
  templateKey?: PdfTemplateKey;
  allowedPaymentMethods?: InvoicePaymentMethodKey[];
  paymentSchedule?: PaymentScheduleItemDto[];
  items?: DocumentLineItemInput[];
  importTimeEntryIds?: string[];
  importExpenseIds?: string[];
  status?: 'draft' | 'sent';
  sourceEstimateId?: string | null;
  recurringScheduleId?: string | null;
  documentNumberOverride?: string;
  legacyPerfexId?: number | null;
}

export interface UpdateInvoiceInput {
  postingAccountId?: string | null;
  projectId?: string | null;
  issueDate?: string;
  dueDate?: string;
  currency?: string;
  exchangeRateMicros?: number;
  discountType?: 'none' | 'percent' | 'fixed';
  discountValue?: number;
  discountTiming?: 'before_tax' | 'after_tax';
  adjustmentMinor?: number;
  depositType?: EstimateDepositType;
  depositValue?: number;
  notes?: string;
  terms?: string;
  internalNotes?: string;
  templateKey?: PdfTemplateKey;
  allowedPaymentMethods?: InvoicePaymentMethodKey[];
  paymentSchedule?: PaymentScheduleItemDto[];
  items?: DocumentLineItemInput[];
}

export interface CreateEstimateInput {
  conversionSource?: { id: string; pdfVersion: number };
  customerId: string;
  projectId?: string | null;
  issueDate?: string;
  expiryDate?: string;
  currency?: string;
  exchangeRateMicros?: number;
  discountType?: 'none' | 'percent' | 'fixed';
  discountValue?: number;
  discountTiming?: 'before_tax' | 'after_tax';
  adjustmentMinor?: number;
  depositType?: EstimateDepositType;
  depositValue?: number;
  notes?: string;
  terms?: string;
  internalNotes?: string;
  templateKey?: PdfTemplateKey;
  autoConvertToInvoice?: boolean;
  autoCreateProject?: boolean;
  items: DocumentLineItemInput[];
  status?: 'draft' | 'sent';
  documentNumberOverride?: string;
  legacyPerfexId?: number | null;
}

export interface CreateCreditNoteInput {
  postingAccountId?: string | null;
  liveTax?: import('@crm-studio/shared').LiveTax;
  customerId: string;
  fundingAccount?: 'cash' | 'bank';
  overpayment?: {
    input: import('@crm-studio/shared').RecordLumpSumPaymentInput;
    allocations: { invoiceId: string; amountMinor: number; version: number }[];
  };
  sourceInvoiceId?: string | null;
  issueDate?: string;
  currency?: string;
  exchangeRateMicros?: number;
  discountType?: 'none' | 'percent' | 'fixed';
  discountValue?: number;
  discountTiming?: 'before_tax' | 'after_tax';
  adjustmentMinor?: number;
  reason?: string;
  notes?: string;
  terms?: string;
  templateKey?: PdfTemplateKey;
  items: DocumentLineItemInput[];
  status?: 'draft' | 'open';
  documentNumberOverride?: string;
  legacyPerfexId?: number | null;
}

export interface UpdateCreditNoteInput {
  postingAccountId?: string | null;
  issueDate?: string;
  currency?: string;
  exchangeRateMicros?: number;
  discountType?: 'none' | 'percent' | 'fixed';
  discountValue?: number;
  discountTiming?: 'before_tax' | 'after_tax';
  adjustmentMinor?: number;
  reason?: string;
  notes?: string;
  terms?: string;
  templateKey?: PdfTemplateKey;
  items?: DocumentLineItemInput[];
  status?: 'draft' | 'open';
}

export interface CreateRecurringInvoiceInput {
  postingAccountId?: string | null;
  customerId: string;
  projectId?: string | null;
  title: string;
  frequency: RecurringFrequency;
  intervalCount?: number;
  nextRunDate: string;
  endDate?: string | null;
  maxOccurrences?: number | null;
  autoSend?: boolean;
  dueDays?: number;
  currency?: string;
  templateKey?: PdfTemplateKey;
  discountType?: 'none' | 'percent' | 'fixed';
  discountValue?: number;
  discountTiming?: 'before_tax' | 'after_tax';
  adjustmentMinor?: number;
  depositType?: EstimateDepositType;
  depositValue?: number;
  notes?: string;
  terms?: string;
  items: DocumentLineItemInput[];
}

export interface DocumentRenderEnvelope {
  workspaceId: string;
  documentId: string;
  documentType: BillingDocType;
  documentNumber: string;
  pdfVersion: number;
  templateKey: PdfTemplateKey;
  paperSize: 'A4' | 'Letter';
  renderInput: PdfDocumentRenderInput;
}

export interface BillingStore extends SubscriptionStore {
  readonly finance: import('@crm-studio/db').FinanceStore;
  // 3.1 Numbering & Branding
  listNumberingConfigs(workspaceId: string): Promise<DocumentNumberingConfigDto[]>;
  updateNumberingConfig(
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
  ): Promise<DocumentNumberingConfigDto>;
  allocateDocumentNumber(workspaceId: string, documentType: DocumentType, opts?: { clientCode?: string; date?: Date }): Promise<string>;
  getBillingBranding(workspaceId: string): Promise<BillingBrandingDto>;
  updateBillingBranding(workspaceId: string, patch: Partial<BillingBrandingDto>): Promise<BillingBrandingDto>;

  // 3.2 Taxes, Currencies, Catalog
  listTaxRates(workspaceId: string): Promise<TaxRateDto[]>;
  createTaxRate(
    workspaceId: string,
    input: { name: string; code: string; rateBps: number; taxType: TaxType; isDefault: boolean; isActive: boolean; description: string },
  ): Promise<TaxRateDto>;
  updateTaxRate(
    workspaceId: string,
    taxId: string,
    patch: Partial<{ name: string; code: string; rateBps: number; taxType: TaxType; isDefault: boolean; isActive: boolean; description: string }>,
  ): Promise<TaxRateDto | null>;
  deleteTaxRate(workspaceId: string, taxId: string): Promise<boolean>;

  listCurrencies(workspaceId: string): Promise<WorkspaceCurrencyDto[]>;
  upsertCurrency(
    workspaceId: string,
    input: { code: string; name: string; symbol: string; decimals: number; exchangeRateMicros: number; isBase: boolean; isActive: boolean },
  ): Promise<WorkspaceCurrencyDto>;
  deleteCurrency(workspaceId: string, code: string): Promise<boolean>;

  listCatalogItems(workspaceId: string): Promise<CatalogItemDto[]>;
  createCatalogItem(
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
  ): Promise<CatalogItemDto>;
  updateCatalogItem(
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
  ): Promise<CatalogItemDto | null>;
  deleteCatalogItem(workspaceId: string, itemId: string): Promise<boolean>;

  // 3.3 Invoices & Recurring
  listInvoices(workspaceId: string, filters?: { customerId?: string; projectId?: string; status?: string }): Promise<InvoiceDto[]>;
  getInvoice(workspaceId: string, invoiceId: string): Promise<InvoiceDto | null>;
  createInvoice(workspaceId: string, actorId: string | null, input: CreateInvoiceInput): Promise<InvoiceDto>;
  updateInvoice(workspaceId: string, invoiceId: string, patch: UpdateInvoiceInput, actorId?: string): Promise<InvoiceDto | null>;
  sendInvoice(workspaceId: string, invoiceId: string, actorId: string | null): Promise<InvoiceDto | null>;
  unvoidInvoice(workspaceId: string, invoiceId: string, actorId: string): Promise<InvoiceDto | null>;
  deleteEstimate(workspaceId: string, estimateId: string): Promise<boolean>;
  deleteVoidInvoice(workspaceId: string, invoiceId: string): Promise<boolean>;
  voidInvoice(workspaceId: string, invoiceId: string, actorId: string | null): Promise<InvoiceDto | null>;
  duplicateInvoice(workspaceId: string, invoiceId: string, actorId: string | null): Promise<InvoiceDto | null>;

  listRecurringInvoices(workspaceId: string, customerId?: string): Promise<RecurringInvoiceDto[]>;
  createRecurringInvoice(workspaceId: string, actorId: string, input: CreateRecurringInvoiceInput): Promise<RecurringInvoiceDto>;
  updateRecurringInvoice(
    workspaceId: string,
    scheduleId: string,
    patch: Partial<CreateRecurringInvoiceInput> & { status?: RecurringStatus },
    includeAutoSend?: boolean,
    actorId?: string,
  ): Promise<RecurringInvoiceDto | null>;
  deleteRecurringInvoice(workspaceId: string, scheduleId: string): Promise<boolean>;
  listInvoicesByRecurringSchedule(
    workspaceId: string,
    scheduleId: string,
  ): Promise<{ schedule: RecurringInvoiceDto; invoices: InvoiceDto[]; totalBilledMinor: number; totalCollectedMinor: number } | null>;
  runDueRecurringInvoices(workspaceId?: string, asOfDate?: string, includeAutoSend?: boolean): Promise<{ generated: InvoiceDto[] }>;
  checkOverdueInvoices(workspaceId?: string, asOfDate?: string): Promise<{ flagged: InvoiceDto[]; reminders: BillingReminderDto[] }>;
  listReminders(workspaceId: string, invoiceId?: string): Promise<BillingReminderDto[]>;
  listUnbilledItemsForCustomer(workspaceId: string, customerId: string, projectId?: string): Promise<UnbilledItemsPayload>;

  // 3.4 Estimates
  listEstimates(workspaceId: string, filters?: { customerId?: string; status?: string }): Promise<EstimateDto[]>;
  getEstimate(workspaceId: string, estimateId: string): Promise<EstimateDto | null>;
  createEstimate(workspaceId: string, actorId: string | null, input: CreateEstimateInput): Promise<EstimateDto>;
  updateEstimate(workspaceId: string, estimateId: string, patch: Partial<CreateEstimateInput>, actorId?: string): Promise<EstimateDto | null>;
  sendEstimate(workspaceId: string, estimateId: string, actorId: string | null): Promise<EstimateDto | null>;
  expireEstimate(workspaceId: string, estimateId: string): Promise<EstimateDto | null>;
  duplicateEstimate(workspaceId: string, estimateId: string, actorId: string | null): Promise<EstimateDto | null>;
  convertEstimateToInvoice(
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
  ): Promise<{ estimate: EstimateDto; invoice: InvoiceDto; secondaryInvoice?: InvoiceDto | null; projectId: string | null }>;

  // 3.5 Credit Notes
  listCreditNotes(workspaceId: string, filters?: { customerId?: string; status?: string }): Promise<CreditNoteDto[]>;
  getCreditNote(workspaceId: string, creditNoteId: string): Promise<CreditNoteDto | null>;
  createCreditNote(workspaceId: string, actorId: string | null, input: CreateCreditNoteInput): Promise<CreditNoteDto>;
  updateCreditNote(workspaceId: string, creditNoteId: string, actorId: string | null, input: UpdateCreditNoteInput): Promise<CreditNoteDto | null>;
  voidCreditNote(workspaceId: string, creditNoteId: string, actorId: string | null): Promise<CreditNoteDto | null>;
  applyCreditNoteToInvoice(
    workspaceId: string,
    creditNoteId: string,
    actorId: string | null,
    input: { invoiceId: string; amountMinor: number; notes?: string; historicalImport?: boolean },
  ): Promise<{ creditNote: CreditNoteDto; invoice: InvoiceDto; allocation: CreditAllocationDto }>;
  refundCreditNote(
    workspaceId: string,
    creditNoteId: string,
    actorId: string | null,
    input: { amountMinor: number; refundDate?: string; bankAccountId?: string | null; paymentMode: string; reference?: string; notes?: string },
  ): Promise<{ creditNote: CreditNoteDto; refund: CreditRefundDto }>;
  listInvoiceAllocations(workspaceId: string, invoiceId: string): Promise<CreditAllocationDto[]>;

  // 3.6 Public Documents, Comments & PDF Render Data
  getPublicInvoice(token: string, appUrl: string, trackView?: boolean): Promise<PublicInvoicePayload | null>;
  getPublicEstimate(token: string, appUrl: string, trackView?: boolean): Promise<PublicEstimatePayload | null>;
  getPublicCreditNote(token: string, appUrl: string, trackView?: boolean): Promise<PublicCreditNotePayload | null>;
  acceptPublicEstimate(
    token: string,
    input: { signerName: string; signerEmail: string; signatureData: string; selectedOptionalItemIds?: string[]; ipAddress?: string; userAgent?: string },
  ): Promise<{ estimate: EstimateDto; convertedInvoice: InvoiceDto | null; convertedProjectId: string | null } | null>;
  declinePublicEstimate(token: string, reason: string): Promise<EstimateDto | null>;
  addPublicDocumentComment(
    docType: BillingDocType,
    token: string,
    input: { authorName: string; authorEmail: string; body: string },
  ): Promise<DocumentCommentDto | null>;
  listDocumentComments(workspaceId: string, docType: BillingDocType, documentId: string): Promise<DocumentCommentDto[]>;
  getPublicDocumentRenderEnvelope(docType: BillingDocType, token: string, appUrl: string): Promise<DocumentRenderEnvelope | null>;
  getPrivateDocumentRenderEnvelope(workspaceId: string, docType: BillingDocType, documentId: string, appUrl: string): Promise<DocumentRenderEnvelope | null>;

  // 4.x Payment Integration Hooks
  setOfflineMethodsProvider(fn: (workspaceId: string, currency: string) => Promise<OfflinePaymentMethodDto[]>): void;
  getInvoiceByPublicToken(token: string): Promise<{ workspaceId: string; invoice: InvoiceDto } | null>;
  applyInvoicePaymentDelta(
    workspaceId: string,
    invoiceId: string,
    deltaAmountPaidMinor: number,
    opts?: { paidAt?: Date | null; activityVerb?: string; actorId?: string | null; metadata?: Record<string, unknown> },
  ): Promise<InvoiceDto>;
}

export { MemoryBillingStore } from './billing-store-memory.js';
export { DrizzleBillingStore } from './billing-store-drizzle.js';

import { z } from 'zod';
import { partialSchema } from './zod-helpers.js';
import { DOCUMENT_TYPES, NUMBERING_MODES, NUMBERING_RESET_CYCLES, type DocumentType, type NumberingMode, type NumberingResetCycle } from './constants.js';
import type { TaxBreakdownEntry } from './money.js';
import { INVOICE_PAYMENT_METHOD_KEYS, type InvoicePaymentMethodKey, type PublicInvoicePaymentOptionsDto, type PublicPaymentSummaryDto } from './payments.js';

export const SEND_DOCUMENT_CHANNELS = ['email', 'whatsapp'] as const;

export const sendDocumentOptionsSchema = z.object({
  recipientEmail: z.string().trim().email('Valid recipient email required').or(z.literal('')).optional(),
  ccEmails: z.array(z.string().trim().email('Invalid CC email address')).max(10).optional().default([]),
  bccEmails: z.array(z.string().trim().email('Invalid BCC email address')).max(10).optional().default([]),
  subject: z.string().trim().max(200).optional(),
  customMessage: z.string().max(4000).optional(),
  attachPdf: z.boolean().optional().default(true),
  channels: z.array(z.enum(SEND_DOCUMENT_CHANNELS)).min(1).max(2).optional(),
  recipientPhone: z.string().trim().max(40).optional(),
});

export type SendDocumentOptionsDto = z.infer<typeof sendDocumentOptionsSchema>;

export interface UnbilledTimeEntryDto {
  id: string;
  projectId: string;
  projectName: string;
  taskId: string | null;
  description: string;
  startedAt: string;
  durationMinutes: number;
  hours: number;
  hourlyRateMinor: number;
  amountMinor: number;
  currency: string;
}

export interface UnbilledExpenseDto {
  id: string;
  projectId: string | null;
  projectName: string | null;
  title: string;
  notes: string;
  expenseDate: string;
  amountMinor: number;
  billableAmountMinor: number;
  markupPct: number;
  currency: string;
}

export interface UnbilledItemsPayload {
  timeEntries: UnbilledTimeEntryDto[];
  expenses: UnbilledExpenseDto[];
}

export const PDF_TEMPLATES = ['studio_minimal', 'executive_classic', 'bold_brand', 'compact', 'folio', 'slate_ledger'] as const;
export type PdfTemplateKey = (typeof PDF_TEMPLATES)[number];

export const PAPER_SIZES = ['A4', 'Letter'] as const;
export type PaperSize = (typeof PAPER_SIZES)[number];

export const TAX_TYPES = ['standard', 'compound', 'withholding'] as const;
export type TaxType = (typeof TAX_TYPES)[number];

export const DISCOUNT_TYPES = ['none', 'percent', 'fixed'] as const;
export type DiscountType = (typeof DISCOUNT_TYPES)[number];

export const DISCOUNT_TIMINGS = ['before_tax', 'after_tax'] as const;
export type DiscountTiming = (typeof DISCOUNT_TIMINGS)[number];

export const INVOICE_STATUSES = ['draft', 'sent', 'viewed', 'partially_paid', 'paid', 'overdue', 'void'] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export const ESTIMATE_STATUSES = ['draft', 'sent', 'viewed', 'accepted', 'declined', 'expired', 'invoiced'] as const;
export type EstimateStatus = (typeof ESTIMATE_STATUSES)[number];

export const CREDIT_NOTE_STATUSES = ['draft', 'open', 'partially_applied', 'closed', 'void'] as const;
export type CreditNoteStatus = (typeof CREDIT_NOTE_STATUSES)[number];

export const RECURRING_FREQUENCIES = ['weekly', 'biweekly', 'monthly', 'quarterly', 'yearly'] as const;
export type RecurringFrequency = (typeof RECURRING_FREQUENCIES)[number];

export const RECURRING_STATUSES = ['active', 'paused', 'completed'] as const;
export type RecurringStatus = (typeof RECURRING_STATUSES)[number];

export const BILLING_DOC_TYPES = ['invoice', 'estimate', 'credit_note'] as const;
export type BillingDocType = (typeof BILLING_DOC_TYPES)[number];

// --- 3.1 Document Numbering ---

export const updateNumberingConfigSchema = z.object({
  mode: z.enum(NUMBERING_MODES),
  prefix: z.string().max(32).default(''),
  suffix: z.string().max(32).default(''),
  padding: z.number().int().min(1).max(12).default(6),
  randomLength: z.number().int().min(4).max(16).default(6),
  customPattern: z.string().max(120).default('{PREFIX}{YYYY}-{SEQ:6}{SUFFIX}'),
  resetCycle: z.enum(NUMBERING_RESET_CYCLES).default('never'),
  nextSequence: z.number().int().min(1).max(999_999_999).optional(),
});

export const previewNumberingSchema = updateNumberingConfigSchema.extend({
  sequenceNumber: z.number().int().min(1).optional().default(1),
  clientCode: z.string().max(24).optional().default('ACME'),
});

export interface DocumentNumberingConfigDto {
  id: string;
  documentType: DocumentType;
  mode: NumberingMode;
  prefix: string;
  suffix: string;
  padding: number;
  randomLength: number;
  customPattern: string;
  resetCycle: NumberingResetCycle;
  nextSequence: number;
  lastResetPeriod: string | null;
  preview: string;
  updatedAt: string;
}

// --- PDF & Billing Branding Settings ---

export interface PublicBranding {
  browserTitle: string;
  faviconUrl: string | null;
  logoUrl: string | null;
  shareHtml: string;
  description: string;
}
export const billingBrandingSchema = z.object({
  browserTitle: z.string().trim().max(80).optional(),
  faviconUrl: z.string().max(240).nullable().optional(),
  shareHtml: z.string().max(4000).optional(),
  defaultTemplate: z.enum(PDF_TEMPLATES).default('studio_minimal'),
  paperSize: z.enum(PAPER_SIZES).default('A4'),
  brandColor: z.string().max(24).default('#4b5bd6'),
  logoUrl: z.string().max(500).nullable().optional().default(null),
  companyAddress: z.string().max(500).default(''),
  taxId: z.string().max(80).default(''),
  bankDetails: z.string().max(1500).default(''),
  defaultInvoiceTerms: z.string().max(2000).default('Payment is due within 14 days of issue date.'),
  defaultEstimateTerms: z.string().max(2000).default('This estimate is valid until the expiry date shown above.'),
  defaultCreditNoteTerms: z.string().max(2000).default('Credit may be applied toward open invoices or refunded upon request.'),
  footerText: z.string().max(500).default('Thank you for your business.'),
});
export type BillingBrandingDto = z.infer<typeof billingBrandingSchema>;

// --- 3.2 Tax Rates, Currencies & Catalog Items ---

export const createTaxRateSchema = z.object({
  name: z.string().trim().min(1, 'Tax name is required').max(80),
  code: z.string().trim().min(1, 'Tax code is required').max(24),
  rateBps: z.number().int().min(0).max(10_000),
  taxType: z.enum(TAX_TYPES).optional().default('standard'),
  isDefault: z.boolean().optional().default(false),
  isActive: z.boolean().optional().default(true),
  description: z.string().max(300).optional().default(''),
});
export const updateTaxRateSchema = partialSchema(createTaxRateSchema);

export interface TaxRateDto {
  id: string;
  name: string;
  code: string;
  rateBps: number;
  taxType: TaxType;
  isDefault: boolean;
  isActive: boolean;
  description: string;
  createdAt: string;
}

export const upsertCurrencySchema = z.object({
  code: z
    .string()
    .trim()
    .length(3)
    .transform(v => v.toUpperCase()),
  name: z.string().trim().min(1).max(80),
  symbol: z.string().trim().min(1).max(10),
  decimals: z.number().int().min(0).max(4).optional().default(2),
  exchangeRateMicros: z.number().int().min(1).default(1_000_000),
  isBase: z.boolean().optional().default(false),
  isActive: z.boolean().optional().default(true),
});

export interface WorkspaceCurrencyDto {
  id: string;
  code: string;
  name: string;
  symbol: string;
  decimals: number;
  exchangeRateMicros: number;
  isBase: boolean;
  isActive: boolean;
  updatedAt: string;
}

export const createCatalogItemSchema = z.object({
  sku: z.string().trim().max(48).optional().default(''),
  name: z.string().trim().min(1, 'Item name is required').max(160),
  description: z.string().max(2000).optional().default(''),
  unit: z.string().trim().max(32).optional().default('unit'),
  unitPriceMinor: z.number().int().min(0),
  currency: z.string().trim().length(3).optional().default('NGN'),
  defaultTaxRateIds: z.array(z.string().uuid()).optional().default([]),
  category: z.string().trim().max(80).optional().default('Services'),
  isActive: z.boolean().optional().default(true),
});
export const updateCatalogItemSchema = partialSchema(createCatalogItemSchema);

export interface CatalogItemDto {
  id: string;
  sku: string;
  name: string;
  description: string;
  unit: string;
  unitPriceMinor: number;
  currency: string;
  defaultTaxRateIds: string[];
  category: string;
  isActive: boolean;
  createdAt: string;
}

// --- Shared Line Item & Payment Schedule Schemas ---

export const LINE_ITEM_TYPES = ['item', 'section'] as const;
export type LineItemType = (typeof LINE_ITEM_TYPES)[number];

export const documentLineItemInputSchema = z.object({
  itemType: z.enum(LINE_ITEM_TYPES).optional().default('item'),
  catalogItemId: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(1, 'Line item name is required').max(200),
  description: z.string().max(2000).optional().default(''),
  quantity: z.number().positive('Quantity must be greater than 0'),
  unit: z.string().trim().max(32).optional().default('unit'),
  unitPriceMinor: z.number().int().min(0),
  discountBps: z.number().int().min(0).max(10_000).optional().default(0),
  taxRateIds: z.array(z.string().uuid()).optional().default([]),
  isOptional: z.boolean().optional().default(false),
  isSelected: z.boolean().optional().default(true),
  sourceTimeEntryId: z.string().uuid().nullable().optional(),
  sourceExpenseId: z.string().uuid().nullable().optional(),
});
export type DocumentLineItemInput = z.input<typeof documentLineItemInputSchema>;

export interface AppliedLineTaxDto {
  id?: string;
  name: string;
  rateBps: number;
  isCompound: boolean;
  isWithholding: boolean;
}

export interface DocumentLineItemDto {
  id: string;
  itemType: LineItemType;
  catalogItemId: string | null;
  sortOrder: number;
  name: string;
  description: string;
  quantity: number;
  unit: string;
  unitPriceMinor: number;
  discountBps: number;
  taxRateIds: string[];
  taxes: AppliedLineTaxDto[];
  lineSubtotalMinor: number;
  lineTaxMinor: number;
  lineTotalMinor: number;
  isOptional: boolean;
  isSelected: boolean;
  sourceTimeEntryId: string | null;
  sourceExpenseId: string | null;
}

export const paymentScheduleItemSchema = z.object({
  id: z.string().max(64).optional(),
  label: z.string().trim().min(1).max(120),
  dueDate: z.string().min(8).max(32),
  amountMinor: z.number().int().min(0),
  percent: z.number().min(0).max(100).optional(),
  status: z.enum(['pending', 'paid']).optional().default('pending'),
});
export type PaymentScheduleItemDto = z.infer<typeof paymentScheduleItemSchema>;

// --- 3.3 Invoices & Recurring Billing ---

export const createInvoiceSchema = z.object({
  postingAccountId: z.uuid().nullable().optional(),
  customerId: z.string().uuid(),
  projectId: z.string().uuid().nullable().optional(),
  issueDate: z.string().min(8).max(32).optional(),
  dueDate: z.string().min(8).max(32).optional(),
  currency: z.string().trim().length(3).optional(),
  exchangeRateMicros: z.number().int().min(1).optional(),
  discountType: z.enum(DISCOUNT_TYPES).optional().default('none'),
  discountValue: z.number().int().min(0).optional().default(0),
  discountTiming: z.enum(DISCOUNT_TIMINGS).optional().default('before_tax'),
  adjustmentMinor: z.number().int().optional().default(0),
  notes: z.string().max(4000).optional().default(''),
  terms: z.string().max(4000).optional().default(''),
  internalNotes: z.string().max(4000).optional().default(''),
  templateKey: z.enum(PDF_TEMPLATES).optional(),
  allowedPaymentMethods: z.array(z.enum(INVOICE_PAYMENT_METHOD_KEYS)).optional().default(['paystack', 'flutterwave', 'offline']),
  paymentSchedule: z.array(paymentScheduleItemSchema).optional().default([]),
  items: z.array(documentLineItemInputSchema).optional().default([]),
  importTimeEntryIds: z.array(z.string().uuid()).optional().default([]),
  importExpenseIds: z.array(z.string().uuid()).optional().default([]),
  status: z.enum(['draft', 'sent']).optional().default('draft'),
});

export const updateInvoiceSchema = z.object({
  postingAccountId: z.uuid().nullable().optional(),
  projectId: z.string().uuid().nullable().optional(),
  issueDate: z.string().min(8).max(32).optional(),
  dueDate: z.string().min(8).max(32).optional(),
  currency: z.string().trim().length(3).optional(),
  exchangeRateMicros: z.number().int().min(1).optional(),
  discountType: z.enum(DISCOUNT_TYPES).optional(),
  discountValue: z.number().int().min(0).optional(),
  discountTiming: z.enum(DISCOUNT_TIMINGS).optional(),
  adjustmentMinor: z.number().int().optional(),
  notes: z.string().max(4000).optional(),
  terms: z.string().max(4000).optional(),
  internalNotes: z.string().max(4000).optional(),
  templateKey: z.enum(PDF_TEMPLATES).optional(),
  allowedPaymentMethods: z.array(z.enum(INVOICE_PAYMENT_METHOD_KEYS)).optional(),
  paymentSchedule: z.array(paymentScheduleItemSchema).optional(),
  items: z.array(documentLineItemInputSchema).optional(),
});

export interface InvoiceDto {
  postingAccountId?: string | null;
  liveTax?: import('./live-tax.js').LiveTax | null;
  id: string;
  customerId: string;
  customerName?: string;
  projectId: string | null;
  invoiceNumber: string;
  publicToken: string;
  status: InvoiceStatus;
  issueDate: string;
  dueDate: string;
  currency: string;
  exchangeRateMicros: number;
  subtotalMinor: number;
  discountType: DiscountType;
  discountValue: number;
  discountTiming: DiscountTiming;
  discountMinor: number;
  taxTotalMinor: number;
  adjustmentMinor: number;
  totalMinor: number;
  amountPaidMinor: number;
  creditsAppliedMinor: number;
  balanceDueMinor: number;
  taxBreakdown: TaxBreakdownEntry[];
  paymentSchedule: PaymentScheduleItemDto[];
  notes: string;
  terms: string;
  internalNotes: string;
  templateKey: PdfTemplateKey;
  allowedPaymentMethods: InvoicePaymentMethodKey[];
  sourceEstimateId: string | null;
  recurringScheduleId: string | null;
  sentAt: string | null;
  viewedAt: string | null;
  viewCount: number;
  paidAt: string | null;
  voidedAt: string | null;
  pdfVersion: number;
  lastReminderSentAt: string | null;
  reminderCount: number;
  items: DocumentLineItemDto[];
  createdAt: string;
  updatedAt: string;
}

export const createRecurringInvoiceSchema = z.object({
  postingAccountId: z.uuid().nullable().optional(),
  customerId: z.string().uuid(),
  projectId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1, 'Recurring title is required').max(160),
  frequency: z.enum(RECURRING_FREQUENCIES).default('monthly'),
  intervalCount: z.number().int().min(1).max(24).optional().default(1),
  nextRunDate: z.string().min(8).max(32),
  endDate: z.string().min(8).max(32).nullable().optional(),
  maxOccurrences: z.number().int().min(1).max(1000).nullable().optional(),
  autoSend: z.boolean().optional().default(false),
  dueDays: z.number().int().min(0).max(365).optional().default(14),
  currency: z.string().trim().length(3).optional().default('NGN'),
  templateKey: z.enum(PDF_TEMPLATES).optional().default('studio_minimal'),
  discountType: z.enum(DISCOUNT_TYPES).optional().default('none'),
  discountValue: z.number().int().min(0).optional().default(0),
  discountTiming: z.enum(DISCOUNT_TIMINGS).optional().default('before_tax'),
  adjustmentMinor: z.number().int().optional().default(0),
  notes: z.string().max(4000).optional().default(''),
  terms: z.string().max(4000).optional().default(''),
  items: z.array(documentLineItemInputSchema).min(1, 'At least one line item is required'),
});

export const updateRecurringInvoiceSchema = partialSchema(createRecurringInvoiceSchema).extend({
  status: z.enum(RECURRING_STATUSES).optional(),
});

export interface RecurringInvoiceDto {
  postingAccountId?: string | null;
  recovery?: ReturnType<typeof import('./subscriptions.js').renewalRecovery>;
  subscriptionState?: import('./subscriptions.js').SubscriptionState | null;
  subscriptionPriceId?: string | null;
  subscriptionStartDate?: string | null;
  firstBillDate?: string | null;
  id: string;
  customerId: string;
  customerName?: string;
  projectId: string | null;
  title: string;
  frequency: RecurringFrequency;
  intervalCount: number;
  nextRunDate: string;
  endDate: string | null;
  maxOccurrences: number | null;
  occurrencesGenerated: number;
  autoSend: boolean;
  dueDays: number;
  status: RecurringStatus;
  currency: string;
  templateKey: PdfTemplateKey;
  discountType: DiscountType;
  discountValue: number;
  discountTiming: DiscountTiming;
  adjustmentMinor: number;
  notes: string;
  terms: string;
  items: DocumentLineItemInput[];
  lastGeneratedInvoiceId: string | null;
  lastRunAt: string | null;
  createdAt: string;
}

export interface BillingReminderDto {
  id: string;
  invoiceId: string;
  invoiceNumber?: string;
  reminderType: 'upcoming' | 'overdue';
  daysOffset: number;
  status: 'queued' | 'sent' | 'failed';
  message: string;
  scheduledAt: string;
  sentAt: string | null;
}

// --- 3.4 Estimates ---

export const ESTIMATE_DEPOSIT_TYPES = ['none', 'percent', 'fixed'] as const;
export type EstimateDepositType = (typeof ESTIMATE_DEPOSIT_TYPES)[number];

export function computeEstimateDepositMinor(totalMinor: number, depositType: EstimateDepositType = 'none', depositValue = 0): number {
  const safeTotal = Math.max(0, Math.round(totalMinor));
  const val = Math.max(0, Math.round(depositValue || 0));
  if (depositType === 'percent') {
    return Math.min(safeTotal, Math.round((safeTotal * Math.min(10_000, val)) / 10_000));
  }
  if (depositType === 'fixed') {
    return Math.min(safeTotal, val);
  }
  return 0;
}

export const createEstimateSchema = z.object({
  customerId: z.string().uuid(),
  projectId: z.string().uuid().nullable().optional(),
  issueDate: z.string().min(8).max(32).optional(),
  expiryDate: z.string().min(8).max(32).optional(),
  currency: z.string().trim().length(3).optional(),
  exchangeRateMicros: z.number().int().min(1).optional(),
  discountType: z.enum(DISCOUNT_TYPES).optional().default('none'),
  discountValue: z.number().int().min(0).optional().default(0),
  discountTiming: z.enum(DISCOUNT_TIMINGS).optional().default('before_tax'),
  adjustmentMinor: z.number().int().optional().default(0),
  depositType: z.enum(ESTIMATE_DEPOSIT_TYPES).optional().default('none'),
  depositValue: z.number().int().min(0).optional().default(0),
  notes: z.string().max(4000).optional().default(''),
  terms: z.string().max(4000).optional().default(''),
  internalNotes: z.string().max(4000).optional().default(''),
  templateKey: z.enum(PDF_TEMPLATES).optional(),
  autoConvertToInvoice: z.boolean().optional().default(false),
  autoCreateProject: z.boolean().optional().default(false),
  items: z.array(documentLineItemInputSchema).min(1, 'At least one line item is required'),
  status: z.enum(['draft', 'sent']).optional().default('draft'),
});

export const updateEstimateSchema = partialSchema(createEstimateSchema);

export const acceptEstimateSchema = z.object({
  signerName: z.string().trim().min(1, 'Signer name is required').max(140),
  signerEmail: z.string().trim().email('Valid email is required'),
  signatureData: z.string().trim().min(1, 'Signature is required').max(5000),
  selectedOptionalItemIds: z.array(z.string().uuid()).optional(),
});

export const declineEstimateSchema = z.object({
  reason: z.string().trim().max(1000).optional().default(''),
});

export const convertEstimateSchema = z.object({
  createProject: z.boolean().optional().default(false),
  projectName: z.string().trim().max(140).optional(),
  projectKey: z.string().trim().max(10).optional(),
  dueDays: z.number().int().min(0).max(365).optional().default(14),
  mode: z.enum(['full', 'deposit', 'split']).optional().default('full'),
  depositType: z.enum(ESTIMATE_DEPOSIT_TYPES).optional(),
  depositValue: z.number().int().min(0).optional(),
});

export interface EstimateDto {
  id: string;
  customerId: string;
  customerName?: string;
  projectId: string | null;
  estimateNumber: string;
  publicToken: string;
  status: EstimateStatus;
  issueDate: string;
  expiryDate: string;
  currency: string;
  exchangeRateMicros: number;
  subtotalMinor: number;
  discountType: DiscountType;
  discountValue: number;
  discountTiming: DiscountTiming;
  discountMinor: number;
  taxTotalMinor: number;
  adjustmentMinor: number;
  totalMinor: number;
  depositType: EstimateDepositType;
  depositValue: number;
  depositMinor: number;
  taxBreakdown: TaxBreakdownEntry[];
  notes: string;
  terms: string;
  internalNotes: string;
  templateKey: PdfTemplateKey;
  autoConvertToInvoice: boolean;
  autoCreateProject: boolean;
  acceptedAt: string | null;
  acceptedByName: string | null;
  acceptedByEmail: string | null;
  acceptedSignature: string | null;
  acceptedIp: string | null;
  declinedAt: string | null;
  declineReason: string | null;
  convertedInvoiceId: string | null;
  convertedProjectId: string | null;
  sentAt: string | null;
  viewedAt: string | null;
  viewCount: number;
  pdfVersion: number;
  items: DocumentLineItemDto[];
  createdAt: string;
  updatedAt: string;
}

// --- 3.5 Credit Notes ---

export const createCreditNoteSchema = z.object({
  postingAccountId: z.uuid().nullable().optional(),
  customerId: z.string().uuid(),
  sourceInvoiceId: z.string().uuid().nullable().optional(),
  issueDate: z.string().min(8).max(32).optional(),
  currency: z.string().trim().length(3).optional(),
  exchangeRateMicros: z.number().int().min(1).optional(),
  discountType: z.enum(DISCOUNT_TYPES).optional().default('none'),
  discountValue: z.number().int().min(0).optional().default(0),
  discountTiming: z.enum(DISCOUNT_TIMINGS).optional().default('before_tax'),
  adjustmentMinor: z.number().int().optional().default(0),
  reason: z.string().max(1000).optional().default(''),
  notes: z.string().max(4000).optional().default(''),
  terms: z.string().max(4000).optional().default(''),
  templateKey: z.enum(PDF_TEMPLATES).optional(),
  items: z.array(documentLineItemInputSchema).min(1, 'At least one line item is required'),
  status: z.enum(['draft', 'open']).optional().default('open'),
});

export const updateCreditNoteSchema = partialSchema(createCreditNoteSchema.omit({ customerId: true, sourceInvoiceId: true }));

export const applyCreditNoteSchema = z.object({
  invoiceId: z.string().uuid(),
  amountMinor: z.number().int().positive('Allocation amount must be positive'),
  notes: z.string().max(500).optional().default(''),
});

export const refundCreditNoteSchema = z.object({
  amountMinor: z.number().int().positive('Refund amount must be positive'),
  refundDate: z.string().min(8).max(32).optional(),
  bankAccountId: z.uuid().nullable().optional(),
  paymentMode: z.enum(['bank_transfer', 'cash', 'card', 'paystack', 'flutterwave', 'other']).optional().default('bank_transfer'),
  reference: z.string().max(120).optional().default(''),
  notes: z.string().max(500).optional().default(''),
});

export interface CreditAllocationDto {
  id: string;
  creditNoteId: string;
  creditNoteNumber?: string;
  invoiceId: string;
  invoiceNumber?: string;
  amountMinor: number;
  notes: string;
  createdAt: string;
}

export interface CreditRefundDto {
  id: string;
  creditNoteId: string;
  amountMinor: number;
  refundDate: string;
  bankAccountId?: string | null;
  paymentMode: string;
  reference: string;
  notes: string;
  createdAt: string;
}

export interface CreditNoteDto {
  postingAccountId?: string | null;
  liveTax?: import('./live-tax.js').LiveTax | null;
  fundingAccount?: 'cash' | 'bank' | null;
  id: string;
  customerId: string;
  customerName?: string;
  sourceInvoiceId: string | null;
  creditNoteNumber: string;
  publicToken: string;
  status: CreditNoteStatus;
  issueDate: string;
  currency: string;
  exchangeRateMicros: number;
  subtotalMinor: number;
  discountType: DiscountType;
  discountValue: number;
  discountTiming: DiscountTiming;
  discountMinor: number;
  taxTotalMinor: number;
  adjustmentMinor: number;
  totalMinor: number;
  creditsAppliedMinor: number;
  refundedMinor: number;
  remainingMinor: number;
  taxBreakdown: TaxBreakdownEntry[];
  reason: string;
  notes: string;
  terms: string;
  templateKey: PdfTemplateKey;
  viewedAt: string | null;
  viewCount: number;
  pdfVersion: number;
  items: DocumentLineItemDto[];
  allocations: CreditAllocationDto[];
  refunds: CreditRefundDto[];
  createdAt: string;
  updatedAt: string;
}

// --- Comments & Public Document Payloads ---

export const createDocumentCommentSchema = z.object({
  authorName: z.string().trim().min(1, 'Name is required').max(120),
  authorEmail: z.string().trim().email('Valid email required').or(z.literal('')).optional().default(''),
  body: z.string().trim().min(1, 'Comment cannot be empty').max(4000),
});

export interface DocumentCommentDto {
  id: string;
  documentType: BillingDocType;
  documentId: string;
  authorType: 'staff' | 'client';
  authorName: string;
  authorEmail: string;
  body: string;
  createdAt: string;
}

export interface PublicDocumentWorkspaceDto {
  name: string;
  brandColor: string;
  logoUrl: string | null;
  companyAddress: string;
  taxId: string;
  bankDetails: string;
  footerText: string;
}

export interface PublicDocumentCustomerDto {
  companyName: string;
  email: string;
  phone: string;
  taxId: string;
  billingAddress: Record<string, string>;
}

export interface PublicInvoicePayload {
  portalAccess?: { documents: boolean; approvals: boolean };
  documentType: 'invoice';
  invoice: InvoiceDto;
  workspace: PublicDocumentWorkspaceDto;
  customer: PublicDocumentCustomerDto;
  allocations: CreditAllocationDto[];
  payments: PublicPaymentSummaryDto[];
  paymentOptions: PublicInvoicePaymentOptionsDto;
  comments: DocumentCommentDto[];
  pdfUrl: string;
  htmlUrl: string;
}

export interface PublicEstimatePayload {
  portalAccess?: { documents: boolean; approvals: boolean };
  documentType: 'estimate';
  estimate: EstimateDto;
  workspace: PublicDocumentWorkspaceDto;
  customer: PublicDocumentCustomerDto;
  comments: DocumentCommentDto[];
  pdfUrl: string;
  htmlUrl: string;
}

export interface PublicCreditNotePayload {
  portalAccess?: { documents: boolean; approvals: boolean };
  documentType: 'credit_note';
  creditNote: CreditNoteDto;
  workspace: PublicDocumentWorkspaceDto;
  customer: PublicDocumentCustomerDto;
  comments: DocumentCommentDto[];
  pdfUrl: string;
  htmlUrl: string;
}

export type PublicDocumentPayload = PublicInvoicePayload | PublicEstimatePayload | PublicCreditNotePayload;

export const DOCUMENT_TYPE_LABELS: Record<DocumentType, string> = {
  invoice: 'Invoices',
  estimate: 'Estimates',
  proposal: 'Proposals',
  credit_note: 'Credit Notes',
  contract: 'Contracts',
  payment_receipt: 'Payment Receipts',
  journal: 'Journal Entries',
  ticket: 'Support Tickets',
};

export const VALID_DOCUMENT_TYPES = new Set<string>(DOCUMENT_TYPES);

// --- 3.6 Recurring Billing Placeholders & Schedule Forecasting ---

export const RECURRING_PLACEHOLDER_TOKENS: Array<{ token: string; label: string; example: string }> = [
  { token: '{{month_name}}', label: 'Month name', example: 'December' },
  { token: '{{month_short}}', label: 'Short month', example: 'Dec' },
  { token: '{{month_num}}', label: 'Month #', example: '12' },
  { token: '{{year}}', label: 'Year', example: '2026' },
  { token: '{{quarter}}', label: 'Quarter', example: 'Q4 2026' },
  { token: '{{run_date}}', label: 'Run date', example: '2026-12-10' },
  { token: '{{billing_period}}', label: 'Billing period', example: 'December 2026' },
];

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const MONTH_SHORT_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function advanceRecurringRunDate(dateIso: string, frequency: RecurringFrequency, intervalCount = 1): string {
  const clean = dateIso.slice(0, 10);
  const parts = clean.split('-').map(Number);
  if (parts.length !== 3 || parts.some(n => !Number.isFinite(n))) return clean;
  const [yr, mo, dy] = parts as [number, number, number];
  const step = Math.max(1, Math.round(intervalCount));
  if (frequency === 'weekly' || frequency === 'biweekly') {
    const days = (frequency === 'biweekly' ? 14 : 7) * step;
    const d = new Date(Date.UTC(yr, mo - 1, dy + days));
    return d.toISOString().slice(0, 10);
  }
  const monthsToAdd = frequency === 'monthly' ? step : frequency === 'quarterly' ? 3 * step : 12 * step;
  const targetZeroMonth = mo - 1 + monthsToAdd;
  const targetYear = yr + Math.floor(targetZeroMonth / 12);
  const targetMonthZero = ((targetZeroMonth % 12) + 12) % 12;
  const maxDayInMonth = new Date(Date.UTC(targetYear, targetMonthZero + 1, 0)).getUTCDate();
  const clampedDay = Math.min(dy, maxDayInMonth);
  return `${targetYear}-${String(targetMonthZero + 1).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

export function computeUpcomingRunDates(
  nextRunDate: string,
  frequency: RecurringFrequency,
  intervalCount = 1,
  opts?: { endDate?: string | null; maxOccurrences?: number | null; occurrencesGenerated?: number; count?: number },
): string[] {
  const clean = nextRunDate.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return [];
  const limit = Math.min(24, Math.max(1, opts?.count ?? 6));
  const generated = opts?.occurrencesGenerated ?? 0;
  const maxOcc = opts?.maxOccurrences ?? null;
  const endDate = opts?.endDate ? opts.endDate.slice(0, 10) : null;
  const dates: string[] = [];
  let current = clean;
  for (let i = 0; i < limit; i++) {
    if (maxOcc !== null && generated + i >= maxOcc) break;
    if (endDate && current > endDate) break;
    dates.push(current);
    current = advanceRecurringRunDate(current, frequency, intervalCount);
  }
  return dates;
}

export function expandRecurringPlaceholders(text: string, runDateIso: string, frequency: RecurringFrequency, intervalCount = 1): string {
  if (!text || !text.includes('{{')) return text;
  const clean = runDateIso.slice(0, 10);
  const parts = clean.split('-').map(Number);
  if (parts.length !== 3 || parts.some(n => !Number.isFinite(n))) return text;
  const [yr, mo, dy] = parts as [number, number, number];
  const monthIdx = Math.min(11, Math.max(0, mo - 1));
  const monthName = MONTH_NAMES[monthIdx]!;
  const monthShort = MONTH_SHORT_NAMES[monthIdx]!;
  const monthNum = String(mo).padStart(2, '0');
  const yearStr = String(yr);
  const qtrNum = Math.floor(monthIdx / 3) + 1;
  const quarterStr = `Q${qtrNum} ${yearStr}`;

  let billingPeriod = `${monthName} ${yearStr}`;
  if (frequency === 'yearly' && intervalCount === 1) {
    billingPeriod = yearStr;
  } else if (frequency === 'quarterly' && intervalCount === 1) {
    billingPeriod = quarterStr;
  } else if (frequency === 'weekly' || frequency === 'biweekly' || intervalCount > 1) {
    const nextRun = advanceRecurringRunDate(clean, frequency, intervalCount);
    const [ny, nm, nd] = nextRun.split('-').map(Number) as [number, number, number];
    const endD = new Date(Date.UTC(ny, nm - 1, nd - 1));
    const endShort = `${MONTH_SHORT_NAMES[endD.getUTCMonth()]} ${endD.getUTCDate()}, ${endD.getUTCFullYear()}`;
    const startShort = `${monthShort} ${dy}${endD.getUTCFullYear() !== yr ? `, ${yearStr}` : ''}`;
    billingPeriod = `${startShort} – ${endShort}`;
  }

  return text
    .replace(/\{\{\s*month_name\s*\}\}/gi, monthName)
    .replace(/\{\{\s*month_short\s*\}\}/gi, monthShort)
    .replace(/\{\{\s*month_num\s*\}\}/gi, monthNum)
    .replace(/\{\{\s*year\s*\}\}/gi, yearStr)
    .replace(/\{\{\s*quarter\s*\}\}/gi, quarterStr)
    .replace(/\{\{\s*run_date\s*\}\}/gi, clean)
    .replace(/\{\{\s*billing_period\s*\}\}/gi, billingPeriod);
}

// --- Phase 2: Bulk Actions & Customer Statements ---

export const bulkInvoiceActionSchema = z.object({
  ids: z.array(z.string().uuid()).min(1, 'Select at least one invoice').max(100),
  action: z.enum(['send', 'void', 'remind']),
});
export type BulkInvoiceActionInput = z.infer<typeof bulkInvoiceActionSchema>;

export const bulkEstimateActionSchema = z.object({
  ids: z.array(z.string().uuid()).min(1, 'Select at least one estimate').max(100),
  action: z.enum(['send', 'mark_expired', 'duplicate']),
});
export type BulkEstimateActionInput = z.infer<typeof bulkEstimateActionSchema>;

export interface BulkActionResultDto {
  action: string;
  succeededIds: string[];
  failed: Array<{ id: string; error: string }>;
}

export interface PortalInvoicesDto {
  renewals?: import('./subscriptions.js').PortalRenewal[];
  invoices: InvoiceDto[];
  payments: import('./payments.js').CustomerPaymentDto[];
  balances: PortalBillingBalance[];
  appliedCredits: Pick<CreditAllocationDto, 'invoiceId' | 'creditNoteId' | 'creditNoteNumber' | 'amountMinor'>[];
}

export interface PortalBillingBalance {
  currency: string;
  outstandingMinor: number;
  pendingMinor: number;
  paidMinor: number;
  refundedMinor: number;
  availableCreditMinor: number;
}

export interface CustomerStatementEntryDto {
  invoiceId?: string;
  creditNoteId?: string;
  paymentId?: string; // A receipt exists for this payment.
  id: string;
  date: string;
  kind: 'invoice' | 'payment' | 'payment_refund' | 'credit_note' | 'credit_refund';
  reference: string;
  description: string;
  dueDate?: string;
  status?: string;
  debitMinor: number;
  creditMinor: number;
  runningBalanceMinor: number;
}

export interface CustomerStatementAgingDto {
  currentMinor: number;
  days1To30Minor: number;
  days31To60Minor: number;
  days61To90Minor: number;
  over90DaysMinor: number;
  totalOutstandingMinor: number;
}

export interface CustomerStatementDto {
  customerId: string;
  customerName: string;
  customerEmail: string;
  currency: string;
  availableCurrencies: string[];
  fromDate: string;
  toDate: string;
  openingBalanceMinor: number;
  invoicedMinor: number;
  /** Net payments after payment reversals. refundsMinor covers credit note refunds only. */
  paymentsMinor: number;
  paidMinor?: number;
  totalRefundedMinor?: number;
  pendingMinor?: number;
  creditsIssuedMinor: number;
  refundsMinor: number;
  closingBalanceMinor: number;
  aging: CustomerStatementAgingDto;
  entries: CustomerStatementEntryDto[];
  generatedAt: string;
}

export interface DocumentChange {
  label: string;
  from?: string;
  to?: string;
}
export interface DocumentActivityDto {
  id: string;
  actor: string;
  action: string;
  changes: DocumentChange[];
  createdAt: string;
}

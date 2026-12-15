import { z } from 'zod';
import type { CreditNoteDto, InvoiceDto } from './billing.js';
import { partialSchema } from './zod-helpers.js';

export const PAYMENT_PROVIDERS = ['paystack', 'flutterwave'] as const;
export type PaymentProvider = (typeof PAYMENT_PROVIDERS)[number];

export const PAYMENT_MODES = ['test', 'live'] as const;
export type PaymentMode = (typeof PAYMENT_MODES)[number];

export const INVOICE_PAYMENT_METHOD_KEYS = ['paystack', 'flutterwave', 'offline'] as const;
export type InvoicePaymentMethodKey = (typeof INVOICE_PAYMENT_METHOD_KEYS)[number];

export const OFFLINE_METHOD_TYPES = ['bank_transfer', 'cash', 'cheque', 'mobile_money'] as const;
export type OfflineMethodType = (typeof OFFLINE_METHOD_TYPES)[number];

export const PAYMENT_METHODS = ['paystack', 'flutterwave', 'bank_transfer', 'cash', 'cheque', 'mobile_money', 'other'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_STATUSES = ['pending', 'pending_verification', 'succeeded', 'failed', 'rejected', 'refunded', 'partially_refunded'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const PAYSTACK_SUPPORTED_CURRENCIES = ['NGN', 'GHS', 'ZAR', 'KES', 'USD'] as const;
export const FLUTTERWAVE_SUPPORTED_CURRENCIES = ['NGN', 'USD', 'GBP', 'EUR', 'KES', 'GHS', 'UGX', 'ZAR', 'XOF'] as const;

export const DEFAULT_GATEWAY_CURRENCIES: Record<PaymentProvider, string[]> = {
  paystack: [...PAYSTACK_SUPPORTED_CURRENCIES],
  flutterwave: [...FLUTTERWAVE_SUPPORTED_CURRENCIES],
};

// --- 4.1 Gateway Settings ---

export const upsertPaymentGatewaySchema = z.object({
  enabled: z.boolean(),
  mode: z.enum(PAYMENT_MODES).default('test'),
  displayName: z.string().trim().min(1).max(80).optional(),
  publicKey: z.string().trim().max(300).optional(),
  secretKey: z.string().trim().max(300).optional(),
  webhookSecret: z.string().trim().max(300).optional(),
  encryptionKey: z.string().trim().max(300).optional(),
  supportedCurrencies: z
    .array(
      z
        .string()
        .trim()
        .length(3)
        .transform(c => c.toUpperCase()),
    )
    .optional(),
  isDefault: z.boolean().optional().default(false),
});

export interface PaymentGatewayConfigDto {
  id: string;
  provider: PaymentProvider;
  enabled: boolean;
  requiresOwnerConfirmation?: boolean;
  mode: PaymentMode;
  displayName: string;
  publicKey: string;
  hasSecretKey: boolean;
  secretKeyMasked: string;
  hasWebhookSecret: boolean;
  webhookSecretMasked: string;
  hasEncryptionKey: boolean;
  supportedCurrencies: string[];
  isDefault: boolean;
  webhookUrl: string;
  updatedAt: string;
}

export interface PublicGatewayOptionDto {
  provider: PaymentProvider;
  displayName: string;
  mode: PaymentMode;
  publicKey: string;
  supportedCurrencies: string[];
}

// --- 4.4 Offline Payment Methods / Bank Accounts ---

export const createOfflinePaymentMethodSchema = z.object({
  name: z.string().trim().min(1, 'Method name is required').max(120),
  methodType: z.enum(OFFLINE_METHOD_TYPES).default('bank_transfer'),
  currency: z
    .string()
    .trim()
    .min(3)
    .max(3)
    .transform(v => v.toUpperCase())
    .default('NGN'),
  bankName: z.string().trim().max(120).optional().default(''),
  accountName: z.string().trim().max(160).optional().default(''),
  accountNumber: z.string().trim().max(80).optional().default(''),
  routingCode: z.string().trim().max(80).optional().default(''),
  instructions: z.string().max(2000).optional().default(''),
  isDefault: z.boolean().optional().default(false),
  isActive: z.boolean().optional().default(true),
});

export const updateOfflinePaymentMethodSchema = partialSchema(createOfflinePaymentMethodSchema);

export interface OfflinePaymentMethodDto {
  id: string;
  name: string;
  methodType: OfflineMethodType;
  currency: string;
  bankName: string;
  accountName: string;
  accountNumber: string;
  routingCode: string;
  instructions: string;
  isDefault: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

// --- Payments Ledger & Actions ---

export const initializeOnlinePaymentSchema = z.object({
  provider: z.enum(PAYMENT_PROVIDERS),
  amountMinor: z.number().int().positive('Amount must be positive').optional(),
  payerEmail: z.string().trim().email('Valid email is required').optional(),
  payerName: z.string().trim().max(140).optional(),
  callbackUrl: z.string().url().max(500).optional(),
});

export const verifyOnlinePaymentSchema = z.object({
  provider: z.enum(PAYMENT_PROVIDERS),
  reference: z.string().trim().min(1, 'Reference is required').max(160),
  transactionId: z.string().trim().max(160).optional(),
});

export const reportOfflinePaymentSchema = z.object({
  offlineMethodId: z.string().uuid().nullable().optional(),
  method: z.enum(['bank_transfer', 'cash', 'cheque', 'mobile_money', 'other']).default('bank_transfer'),
  amountMinor: z.number().int().positive('Amount must be positive'),
  paymentDate: z.string().min(8).max(32).optional(),
  reference: z.string().trim().min(1, 'Transfer or payment reference is required').max(140),
  payerName: z.string().trim().min(1, 'Payer name is required').max(140),
  payerEmail: z.string().trim().email('Valid email required').or(z.literal('')).optional().default(''),
  notes: z.string().max(2000).optional().default(''),
  proofFileName: z.string().trim().max(180).optional(),
  proofFileMime: z.string().trim().max(100).optional(),
  proofFileDataBase64: z.string().max(8_000_000).optional(),
});

export const recordManualPaymentSchema = z.object({
  settlementRateMicros: z.number().int().positive().optional(),
  withheldMinor: z.number().int().nonnegative().optional(),
  invoiceId: z.string().uuid(),
  offlineMethodId: z.string().uuid().nullable().optional(),
  method: z.enum(['bank_transfer', 'cash', 'cheque', 'mobile_money', 'other']).default('bank_transfer'),
  amountMinor: z.number().int().positive('Amount must be positive'),
  paymentDate: z.string().min(8).max(32).optional(),
  reference: z.string().trim().max(140).optional().default(''),
  payerName: z.string().trim().max(140).optional().default(''),
  payerEmail: z.string().trim().email().or(z.literal('')).optional().default(''),
  notes: z.string().max(2000).optional().default(''),
});

export const approveOfflinePaymentSchema = z.object({
  notes: z.string().max(1000).optional(),
});

export const rejectOfflinePaymentSchema = z.object({
  reason: z.string().trim().min(1, 'Rejection reason is required').max(1000),
});

export const paymentCorrectionSchema = z.object({
  updatedAt: z.iso.datetime(),
  reason: z.string().trim().min(3).max(500),
});
export const editPaymentSchema = paymentCorrectionSchema.extend({ amountMinor: z.number().int().positive(), notes: z.string().trim().max(2000) });
export function correctablePayment(p: Pick<PaymentDto, 'provider' | 'status' | 'refundedMinor' | 'feeMinor' | 'metadata' | 'notes' | 'providerTransactionId'>) {
  return (
    p.provider === 'manual' &&
    p.status === 'succeeded' &&
    !p.refundedMinor &&
    !p.feeMinor &&
    !p.providerTransactionId &&
    !p.metadata.withholding &&
    !p.metadata.settlementRateMicros &&
    !p.metadata.historicalImport &&
    !p.metadata.unappliedCapture &&
    !p.notes.startsWith('[Batch LUMP-')
  );
}

export const refundPaymentSchema = z.object({
  requestId: z.string().uuid().optional(),
  amountMinor: z.number().int().positive('Refund amount must be positive').optional(),
  reason: z.string().trim().max(500).optional().default(''),
});

export const reconcilePaymentRefundSchema = z.object({
  providerRefundId: z.string().trim().regex(/^\d+$/).max(32).optional(),
});

export interface PaymentRefundDto {
  requestId: string;
  amountMinor: number;
  status: 'submitting' | 'pending' | 'unknown' | 'processed' | 'failed';
  providerRefundId: string | null;
}

export interface GatewayCaptureAmounts {
  chargedMinor: number;
  customerFeeMinor: number;
}

export interface PaymentDto {
  id: string;
  receiptNumber: string | null;
  invoiceId: string;
  invoiceNumber?: string;
  customerId: string;
  customerName?: string;
  provider: PaymentProvider | 'offline' | 'manual';
  method: PaymentMethod;
  status: PaymentStatus;
  amountMinor: number;
  refundedMinor: number;
  unresolvedRefund?: PaymentRefundDto | null;
  feeMinor: number;
  gatewayCapture?: GatewayCaptureAmounts;
  currency: string;
  reference: string;
  providerTransactionId: string | null;
  webhookEventId: string | null;
  offlineMethodId: string | null;
  offlineMethodName?: string | null;
  payerName: string;
  payerEmail: string;
  paymentDate: string;
  notes: string;
  proofFileName: string | null;
  proofFileMime: string | null;
  proofFileUrl: string | null;
  rejectionReason: string | null;
  verifiedById: string | null;
  verifiedAt: string | null;
  refundedAt: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export type CustomerPaymentDto = Pick<
  PaymentDto,
  | 'id'
  | 'invoiceId'
  | 'invoiceNumber'
  | 'receiptNumber'
  | 'reference'
  | 'method'
  | 'provider'
  | 'status'
  | 'currency'
  | 'amountMinor'
  | 'refundedMinor'
  | 'paymentDate'
> & {
  applied: boolean;
  withheldMinor: number;
  withholdingCode?: string;
  refunds: { date: string; amountMinor: number }[];
};

export interface PublicPaymentSummaryDto {
  withheldMinor?: number;
  id: string;
  receiptNumber: string | null;
  provider: PaymentProvider | 'offline' | 'manual';
  method: PaymentMethod;
  status: PaymentStatus;
  amountMinor: number;
  refundedMinor: number;
  currency: string;
  reference: string;
  paymentDate: string;
  payerName: string;
  proofFileName: string | null;
  rejectionReason: string | null;
  receiptPdfUrl: string | null;
  receiptHtmlUrl: string | null;
  publicReceiptUrl?: string | null;
  createdAt: string;
}

export interface PublicReceiptPayload {
  payment: PublicPaymentSummaryDto & {
    payerEmail: string;
    providerTransactionId: string | null;
    notes: string;
  };
  invoice: {
    id: string;
    invoiceNumber: string;
    publicToken: string;
    status: string;
    issueDate: string;
    dueDate: string;
    currency: string;
    totalMinor: number;
    amountPaidMinor: number;
    balanceDueMinor: number;
  };
  workspace: {
    name: string;
    brandColor: string;
    logoUrl: string | null;
    companyAddress: string;
    taxId: string;
    footerText: string;
  };
  customer: {
    companyName: string;
    email: string;
    phone: string;
    taxId: string;
    billingAddress: Record<string, string>;
  };
  invoiceUrl: string;
  pdfUrl: string;
  htmlUrl: string;
}

export interface PublicInvoicePaymentOptionsDto {
  gateways: PublicGatewayOptionDto[];
  offlineMethods: OfflinePaymentMethodDto[];
  allowOfflineProof: boolean;
  allowPartialPayment: boolean;
}

export interface OnlinePaymentInitResultDto {
  payment: PaymentDto;
  provider: PaymentProvider;
  mode: PaymentMode;
  authorizationUrl: string;
  accessCode?: string;
  reference: string;
  publicKey: string;
}

const MAX_MONEY_MINOR = 10_000_000_000_000;

export const lumpSumAllocationSchema = z.object({
  invoiceId: z.string().uuid(),
  amountMinor: z.number().int().positive('Allocation must be positive').max(MAX_MONEY_MINOR, 'Allocation exceeds maximum allowed amount'),
});

export const recordLumpSumPaymentSchema = z.object({
  settlementRateMicros: z.number().int().positive().optional(),
  customerId: z.string().uuid(),
  method: z.enum(PAYMENT_METHODS),
  offlineMethodId: z.string().uuid().nullable().optional(),
  totalAmountMinor: z
    .number()
    .int()
    .positive('Total payment amount must be positive')
    .max(MAX_MONEY_MINOR, 'Total payment amount exceeds maximum allowed amount'),
  currency: z
    .string()
    .trim()
    .length(3)
    .transform(v => v.toUpperCase()),
  paymentDate: z.string().min(8).max(32).optional(),
  reference: z.string().trim().max(120).optional().default(''),
  payerName: z.string().trim().max(160).optional().default(''),
  payerEmail: z.string().trim().max(200).email('Valid email required').or(z.literal('')).optional().default(''),
  notes: z.string().max(2000).optional().default(''),
  allocations: z.array(lumpSumAllocationSchema).max(200, 'Too many allocations in one batch').optional().default([]),
  autoAllocateFifo: z.boolean().optional().default(false),
  createCreditForOverpayment: z.boolean().optional().default(true),
});

export type RecordLumpSumPaymentInput = z.input<typeof recordLumpSumPaymentSchema>;

export interface LumpSumPaymentResultDto {
  batchId: string;
  payments: PaymentDto[];
  invoices: InvoiceDto[];
  overpaymentCreditNote: CreditNoteDto | null;
  totalAllocatedMinor: number;
  excessMinor: number;
}

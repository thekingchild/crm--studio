import { RenewalCollection } from './renewal-collection.js';
import { z } from 'zod';
import { FinanceConflict, financeCommand } from '@crm-studio/db';
import { PaymentMutationConflictError, type UpdateStoredPaymentInput } from './payment-repo.js';
import path from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { fileTypeFromBuffer } from 'file-type';
import {
  correctablePayment,
  withholdingFor,
  fxMinor,
  type WithholdingReceipt,
  DEFAULT_GATEWAY_CURRENCIES,
  PAYMENT_PROVIDERS,
  formatMoney,
  type GatewayCaptureAmounts,
  type InvoiceDto,
  type LumpSumPaymentResultDto,
  type OfflineMethodType,
  type OfflinePaymentMethodDto,
  type OnlinePaymentInitResultDto,
  type PaymentDto,
  type CustomerPaymentDto,
  type PaymentGatewayConfigDto,
  type PaymentMethod,
  type PaymentMode,
  type PaymentProvider,
  type PaymentRefundDto,
  type PublicInvoicePaymentOptionsDto,
  type PublicPaymentSummaryDto,
  type RecordLumpSumPaymentInput,
} from '@crm-studio/shared';
import type { Env } from '../config/env.js';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import type { BillingStore } from './billing-store.js';
import { todayIso } from './billing-helpers.js';
import type { CrmStore } from './crm-store.js';
import {
  PaymentGatewayError,
  PaymentGatewayRegistry,
  flutterwaveRefundMinimumMinor,
  maskSecretValue,
  type GatewayCredentials,
  type GatewayRefundResult,
  type PaymentGatewayAdapter,
} from './payment-gateways.js';
import type {
  CreateOfflineMethodInput,
  PaymentActivityEntry,
  PaymentMutationActivity,
  PaymentNotificationEntry,
  PaymentRepository,
  StoredGatewayConfig,
  StoredPayment,
} from './payment-repo.js';
import type { PdfService, ReceiptRenderEnvelope } from './pdf-service.js';
import { createStorageService, type StorageService } from './storage-service.js';

export class PaymentError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

type RefundIntent = PaymentRefundDto & {
  reason: string;
  actorId: string | null;
  submittedAt?: string;
  confirmedAt?: string;
  effectiveAt?: string;
  customerFeeRefundedMinor?: number;
  noTransfer?: { recordedAt: string; actorId: string; processorCaseReference: string };
};

export type PaymentBatchTransaction = <T>(work: (service: PaymentService) => Promise<T>) => Promise<T>;

function refundIntents(payment: StoredPayment): Record<string, RefundIntent> {
  const history = payment.metadata.refundIntents;
  return history && typeof history === 'object' && !Array.isArray(history) ? (history as Record<string, RefundIntent>) : {};
}

function unresolvedRefund(payment: StoredPayment) {
  return Object.values(refundIntents(payment)).find(intent => !['processed', 'failed'].includes(intent.status));
}

function paymentMetadataForDisplay(payment: StoredPayment) {
  const { refundIntents: _intents, refundRevision: _revision, ...visible } = payment.metadata;
  return visible;
}

function capturedAmounts(payment: StoredPayment): GatewayCaptureAmounts | undefined {
  const capture = payment.metadata.gatewayCapture as Partial<GatewayCaptureAmounts> | undefined;
  if (!capture || !Number.isSafeInteger(capture.chargedMinor) || !Number.isSafeInteger(capture.customerFeeMinor)) return undefined;
  const { chargedMinor, customerFeeMinor } = capture as GatewayCaptureAmounts;
  if (customerFeeMinor < 0 || chargedMinor - customerFeeMinor !== payment.amountMinor) return undefined;
  return { chargedMinor, customerFeeMinor };
}

function refundPrincipal(payment: StoredPayment, outcome: GatewayRefundResult): GatewayRefundResult {
  const capture = capturedAmounts(payment);
  if (
    outcome.status !== 'failed' &&
    outcome.providerTransactionId === payment.providerTransactionId &&
    outcome.currency === payment.currency &&
    payment.refundedMinor === 0 &&
    capture &&
    capture.customerFeeMinor > 0 &&
    outcome.amountMinor === capture.chargedMinor
  ) {
    return {
      ...outcome,
      amountMinor: payment.amountMinor,
      ...(outcome.status === 'processed' ? { customerFeeRefundedMinor: capture.customerFeeMinor } : {}),
    };
  }
  return outcome;
}

function refundDto(intent: RefundIntent | undefined): PaymentRefundDto | null {
  if (!intent) return null;
  const { requestId, amountMinor, status, providerRefundId } = intent;
  return { requestId, amountMinor, status, providerRefundId };
}

function fallbackRefundRequestId(workspaceId: string, paymentId: string, amountMinor: number | undefined, reason: string) {
  const [a, b, c, d, e] = createHash('sha256')
    .update(JSON.stringify([workspaceId, paymentId, amountMinor ?? null, reason]))
    .digest('hex')
    .slice(0, 32)
    .match(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/)!
    .slice(1);
  return `${a}-${b}-${c}-${d}-${e}`;
}

function processedRefundIds(payment: StoredPayment): string[] {
  const ids = Array.isArray(payment.metadata.processedRefundIds) ? payment.metadata.processedRefundIds : [];
  return [...new Set([...ids, payment.metadata.gatewayRefundId].filter((id): id is string => typeof id === 'string'))];
}

function refundMetadata(payment: StoredPayment, intent: RefundIntent) {
  return {
    ...payment.metadata,
    refundRevision: randomUUID(),
    refundIntents: { ...refundIntents(payment), [intent.requestId]: intent },
  };
}

const DEFAULT_DISPLAY_NAMES: Record<PaymentProvider, string> = {
  paystack: 'Paystack',
  flutterwave: 'Flutterwave',
};

const MAX_PROOF_BYTES = 5 * 1024 * 1024; // 5 MB
const ALLOWED_PROOF_MIMES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif', 'application/pdf']);
const ALLOWED_PROOF_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.pdf']);
const ACTIVE_MARKUP_RE = /<(?:svg|html|head|body|script|iframe|object|embed|form|meta)|<!doctype|<\?xml|javascript:/i;

function safeDecrypt(enc: string | null | undefined, key: string): string {
  if (!enc) return '';
  try {
    return decryptSecret(enc, key);
  } catch {
    return '';
  }
}

function sanitizeFilename(name: string): string {
  const cleaned = path.basename(name).replace(/[^a-zA-Z0-9._-]/g, '_');
  return cleaned.slice(0, 120) || 'payment-proof';
}

function generatePaymentReference(provider: PaymentProvider, invoiceNumber: string): string {
  const prefix = provider === 'paystack' ? 'PSK' : 'FLW';
  const cleanInv =
    invoiceNumber
      .replace(/[^A-Z0-9]/gi, '')
      .slice(0, 16)
      .toUpperCase() || 'INV';
  const suffix = randomBytes(4).toString('hex').toUpperCase();
  return `${prefix}-${cleanInv}-${suffix}`;
}

export class PaymentService {
  readonly renewals: RenewalCollection;
  async recoverRenewal(ws: string, invoiceId: string) {
    const invoice = await this.billingStore.getInvoice(ws, invoiceId);
    if (!invoice?.recurringScheduleId) return;
    const history = await this.repo.listPayments(ws, { invoiceId });
    const pending = history.find(p => p.metadata.renewalAttempt && p.status === 'pending');
    if (pending) return this.verifyPublicOnlinePayment(invoice.publicToken, { provider: 'paystack', reference: pending.reference }, this.env.APP_URL);
    return this.renewals.attempt(ws, invoice, history, reference =>
      this.verifyPublicOnlinePayment(invoice.publicToken, { provider: 'paystack', reference }, this.env.APP_URL),
    );
  }

  private readonly storage: StorageService;
  private readonly settlingLocks = new Map<string, Promise<{ payment: PaymentDto; invoice: InvoiceDto; alreadySettled: boolean }>>();

  constructor(
    private readonly repo: PaymentRepository,
    private readonly billingStore: BillingStore,
    private readonly crmStore: CrmStore,
    private readonly env: Env,
    private readonly gateways: PaymentGatewayRegistry = new PaymentGatewayRegistry(),
    private readonly pdfService?: PdfService,
    storageService?: StorageService,
    private readonly runPaymentBatch?: PaymentBatchTransaction,
    private readonly isMappedChannel?: (workspace: string, id: string) => Promise<boolean>,
  ) {
    this.renewals = new RenewalCollection(billingStore, crmStore, repo, gateways, row => this.toCredentials(row), !!env.PAYSTACK_RENEWALS);
    this.storage = storageService ?? createStorageService(env);
    this.billingStore.setOfflineMethodsProvider((workspaceId, currency) => this.repo.listOfflineMethods(workspaceId, { currency, activeOnly: true }));
  }

  private toGatewayDto(row: StoredGatewayConfig | null, provider: PaymentProvider, appUrl: string): PaymentGatewayConfigDto {
    const base = appUrl.replace(/\/$/, '');
    const webhookUrl = `${base}/api/v1/webhooks/${provider}`;
    if (!row) {
      return {
        id: `default-${provider}`,
        provider,
        enabled: false,
        mode: 'test',
        displayName: DEFAULT_DISPLAY_NAMES[provider],
        publicKey: '',
        hasSecretKey: false,
        secretKeyMasked: '',
        hasWebhookSecret: false,
        webhookSecretMasked: '',
        hasEncryptionKey: false,
        supportedCurrencies: [...DEFAULT_GATEWAY_CURRENCIES[provider]],
        isDefault: false,
        webhookUrl,
        updatedAt: new Date(0).toISOString(),
      };
    }

    const decSecret = safeDecrypt(row.secretKeyEnc, this.env.ENCRYPTION_KEY);
    const decWebhook = safeDecrypt(row.webhookSecretEnc, this.env.ENCRYPTION_KEY);
    return {
      id: row.id,
      provider: row.provider,
      enabled: row.enabled,
      requiresOwnerConfirmation: Boolean(row.secretKeyEnc && !row.ownerConfirmed),
      mode: row.mode,
      displayName: row.displayName,
      publicKey: row.publicKey,
      hasSecretKey: Boolean(row.secretKeyEnc),
      secretKeyMasked: maskSecretValue(decSecret),
      hasWebhookSecret: Boolean(row.webhookSecretEnc),
      webhookSecretMasked: maskSecretValue(decWebhook),
      hasEncryptionKey: Boolean(row.encryptionKeyEnc),
      supportedCurrencies: row.supportedCurrencies.length ? row.supportedCurrencies : [...DEFAULT_GATEWAY_CURRENCIES[provider]],
      isDefault: row.isDefault,
      webhookUrl,
      updatedAt: row.updatedAt,
    };
  }

  private toCredentials(row: StoredGatewayConfig): GatewayCredentials {
    if (!row.ownerConfirmed)
      throw new PaymentError(409, 'GATEWAY_OWNER_CONFIRMATION_REQUIRED', 'The workspace owner must verify and save this gateway’s credentials.');
    return {
      provider: row.provider,
      mode: row.mode,
      publicKey: row.publicKey,
      secretKey: safeDecrypt(row.secretKeyEnc, this.env.ENCRYPTION_KEY),
      webhookSecret: safeDecrypt(row.webhookSecretEnc, this.env.ENCRYPTION_KEY) || undefined,
      encryptionKey: safeDecrypt(row.encryptionKeyEnc, this.env.ENCRYPTION_KEY) || undefined,
    };
  }

  private async enrichPayment(workspaceId: string, row: StoredPayment): Promise<PaymentDto> {
    const [inv, cust, offMethod] = await Promise.all([
      this.billingStore.getInvoice(workspaceId, row.invoiceId),
      this.crmStore.getCustomerById(workspaceId, row.customerId),
      row.offlineMethodId ? this.repo.getOfflineMethod(workspaceId, row.offlineMethodId) : Promise.resolve(null),
    ]);

    return {
      id: row.id,
      receiptNumber: row.receiptNumber,
      invoiceId: row.invoiceId,
      invoiceNumber: inv?.invoiceNumber,
      customerId: row.customerId,
      customerName: cust?.companyName ?? inv?.customerName,
      provider: row.provider,
      method: row.method,
      status: row.status,
      amountMinor: row.amountMinor,
      refundedMinor: row.refundedMinor,
      unresolvedRefund: refundDto(unresolvedRefund(row)),
      feeMinor: row.feeMinor,
      gatewayCapture: capturedAmounts(row),
      currency: row.currency,
      reference: row.reference,
      providerTransactionId: row.providerTransactionId,
      webhookEventId: row.webhookEventId,
      offlineMethodId: row.offlineMethodId,
      offlineMethodName: offMethod?.name ?? null,
      payerName: row.payerName,
      payerEmail: row.payerEmail,
      paymentDate: row.paymentDate,
      notes: row.notes,
      proofFileName: row.proofFileName,
      proofFileMime: row.proofFileMime,
      proofFileUrl: row.proofFileKey ? `/api/v1/payments/${row.id}/proof` : null,
      rejectionReason: row.rejectionReason,
      verifiedById: row.verifiedById,
      verifiedAt: row.verifiedAt,
      refundedAt: row.refundedAt,
      metadata: paymentMetadataForDisplay(row),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private async enrichPayments(workspaceId: string, rows: StoredPayment[]): Promise<PaymentDto[]> {
    if (rows.length === 0) return [];
    const [invoicesList, customersList, offlineList] = await Promise.all([
      this.billingStore.listInvoices(workspaceId),
      this.crmStore.listCustomers(workspaceId),
      this.repo.listOfflineMethods(workspaceId),
    ]);
    const invMap = new Map(invoicesList.map(i => [i.id, i.invoiceNumber]));
    const custMap = new Map(customersList.map(c => [c.id, c.companyName]));
    const offMap = new Map(offlineList.map(m => [m.id, m.name]));

    return rows.map(row => ({
      id: row.id,
      receiptNumber: row.receiptNumber,
      invoiceId: row.invoiceId,
      invoiceNumber: invMap.get(row.invoiceId),
      customerId: row.customerId,
      customerName: custMap.get(row.customerId),
      provider: row.provider,
      method: row.method,
      status: row.status,
      amountMinor: row.amountMinor,
      refundedMinor: row.refundedMinor,
      unresolvedRefund: refundDto(unresolvedRefund(row)),
      feeMinor: row.feeMinor,
      gatewayCapture: capturedAmounts(row),
      currency: row.currency,
      reference: row.reference,
      providerTransactionId: row.providerTransactionId,
      webhookEventId: row.webhookEventId,
      offlineMethodId: row.offlineMethodId,
      offlineMethodName: row.offlineMethodId ? (offMap.get(row.offlineMethodId) ?? null) : null,
      payerName: row.payerName,
      payerEmail: row.payerEmail,
      paymentDate: row.paymentDate,
      notes: row.notes,
      proofFileName: row.proofFileName,
      proofFileMime: row.proofFileMime,
      proofFileUrl: row.proofFileKey ? `/api/v1/payments/${row.id}/proof` : null,
      rejectionReason: row.rejectionReason,
      verifiedById: row.verifiedById,
      verifiedAt: row.verifiedAt,
      refundedAt: row.refundedAt,
      metadata: paymentMetadataForDisplay(row),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    }));
  }

  // --- 4.1 Gateway Settings (AES-256-GCM Encrypted) ---

  async listGatewayConfigs(workspaceId: string, appUrl: string): Promise<PaymentGatewayConfigDto[]> {
    const rows = await this.repo.getGatewayRows(workspaceId);
    const byProvider = new Map(rows.map(r => [r.provider, r]));
    return PAYMENT_PROVIDERS.map(provider => this.toGatewayDto(byProvider.get(provider) ?? null, provider, appUrl));
  }

  async upsertGatewayConfig(
    workspaceId: string,
    provider: PaymentProvider,
    input: {
      enabled: boolean;
      mode: PaymentMode;
      displayName?: string;
      publicKey?: string;
      secretKey?: string;
      webhookSecret?: string;
      encryptionKey?: string;
      supportedCurrencies?: string[];
      isDefault?: boolean;
    },
    appUrl: string,
  ): Promise<PaymentGatewayConfigDto> {
    const existing = await this.repo.getGatewayRow(workspaceId, provider);
    const previousConfirmed = existing?.ownerConfirmed === true;
    if (existing?.secretKeyEnc && !previousConfirmed && !input.secretKey?.trim()) {
      throw new PaymentError(409, 'GATEWAY_OWNER_CONFIRMATION_REQUIRED', 'Enter the gateway secret key from the provider dashboard before saving.');
    }
    const nextPublicKey = input.publicKey !== undefined && input.publicKey !== '' ? input.publicKey : (existing?.publicKey ?? '');
    const nextSecretEnc =
      input.secretKey !== undefined && input.secretKey !== '' ? encryptSecret(input.secretKey, this.env.ENCRYPTION_KEY) : (existing?.secretKeyEnc ?? null);
    const nextWebhookEnc =
      input.webhookSecret !== undefined && input.webhookSecret !== ''
        ? encryptSecret(input.webhookSecret, this.env.ENCRYPTION_KEY)
        : previousConfirmed
          ? (existing?.webhookSecretEnc ?? null)
          : null;
    const nextEncryptionEnc =
      input.encryptionKey !== undefined && input.encryptionKey !== ''
        ? encryptSecret(input.encryptionKey, this.env.ENCRYPTION_KEY)
        : previousConfirmed
          ? (existing?.encryptionKeyEnc ?? null)
          : null;

    if (input.enabled && (!nextPublicKey || !nextSecretEnc)) {
      throw new PaymentError(400, 'GATEWAY_KEYS_REQUIRED', `Enabling ${DEFAULT_DISPLAY_NAMES[provider]} requires both Public Key and Secret Key.`);
    }

    const supportedCurrencies =
      input.supportedCurrencies && input.supportedCurrencies.length > 0
        ? Array.from(new Set(input.supportedCurrencies.map(c => c.toUpperCase())))
        : existing?.supportedCurrencies.length
          ? existing.supportedCurrencies
          : [...DEFAULT_GATEWAY_CURRENCIES[provider]];

    const saved = await this.repo.upsertGatewayRow(workspaceId, provider, {
      enabled: input.enabled,
      ownerConfirmed: true,
      mode: input.mode,
      displayName: input.displayName?.trim() || existing?.displayName || DEFAULT_DISPLAY_NAMES[provider],
      publicKey: nextPublicKey,
      secretKeyEnc: nextSecretEnc,
      webhookSecretEnc: nextWebhookEnc,
      encryptionKeyEnc: nextEncryptionEnc,
      supportedCurrencies,
      isDefault: Boolean(input.isDefault),
    });

    await this.repo.logActivity(workspaceId, null, `updated ${provider} gateway settings`, 'payment_gateway', saved.id, {
      provider,
      enabled: saved.enabled,
      mode: saved.mode,
    });

    return this.toGatewayDto(saved, provider, appUrl);
  }

  // --- 4.4 Offline Payment Methods / Bank Accounts ---

  private async checkOfflineChannel(workspaceId: string, currency: string, method: string, id?: string | null) {
    if (!id) return;
    const channel = await this.repo.getOfflineMethod(workspaceId, id);
    if (!channel?.isActive || channel.currency !== currency || channel.methodType !== method)
      throw new PaymentError(400, 'INVALID_CHANNEL', 'Choose an active channel matching the payment method and currency.');
  }
  async listOfflineMethods(workspaceId: string, opts?: { currency?: string; activeOnly?: boolean }): Promise<OfflinePaymentMethodDto[]> {
    return this.repo.listOfflineMethods(workspaceId, opts);
  }

  async createOfflineMethod(workspaceId: string, input: CreateOfflineMethodInput): Promise<OfflinePaymentMethodDto> {
    return this.repo.createOfflineMethod(workspaceId, {
      ...input,
      currency: input.currency.toUpperCase(),
    });
  }

  async updateOfflineMethod(workspaceId: string, id: string, patch: Partial<CreateOfflineMethodInput>): Promise<OfflinePaymentMethodDto | null> {
    if (await this.isMappedChannel?.(workspaceId, id)) {
      const current = await this.repo.getOfflineMethod(workspaceId, id);
      if (current && ((patch.currency && patch.currency !== current.currency) || (patch.methodType && patch.methodType !== current.methodType)))
        throw new PaymentError(409, 'MAPPED_CHANNEL', 'Reset this channel to the default bank in Account mapping before changing its currency or type.');
    }
    return this.repo.updateOfflineMethod(workspaceId, id, patch);
  }

  async deleteOfflineMethod(workspaceId: string, id: string): Promise<boolean> {
    if (await this.isMappedChannel?.(workspaceId, id))
      throw new PaymentError(409, 'MAPPED_CHANNEL', 'Reset this channel to the default bank in Account mapping before deleting it.');
    return this.repo.deleteOfflineMethod(workspaceId, id);
  }

  // --- Public Invoice Payment Context ---

  async getPublicInvoicePaymentOptions(workspaceId: string, invoice: InvoiceDto): Promise<PublicInvoicePaymentOptionsDto> {
    const allowed = new Set(invoice.allowedPaymentMethods ?? ['paystack', 'flutterwave', 'offline']);
    const [gatewayRows, offlineMethods] = await Promise.all([
      this.repo.getGatewayRows(workspaceId),
      allowed.has('offline') ? this.repo.listOfflineMethods(workspaceId, { currency: invoice.currency, activeOnly: true }) : Promise.resolve([]),
    ]);

    const gateways = gatewayRows
      .filter(
        g =>
          g.enabled &&
          g.ownerConfirmed &&
          allowed.has(g.provider) &&
          Boolean(g.publicKey && g.secretKeyEnc) &&
          (g.supportedCurrencies.length === 0 || g.supportedCurrencies.includes(invoice.currency.toUpperCase())),
      )
      .sort((a, b) => Number(b.isDefault) - Number(a.isDefault))
      .map(g => ({
        provider: g.provider,
        displayName: g.displayName,
        mode: g.mode,
        publicKey: g.publicKey,
        supportedCurrencies: g.supportedCurrencies,
      }));

    return {
      gateways,
      offlineMethods,
      allowOfflineProof: allowed.has('offline') && invoice.balanceDueMinor > 0 && invoice.status !== 'void',
      allowPartialPayment: invoice.balanceDueMinor > 0 && invoice.status !== 'void',
    };
  }

  async listPublicInvoicePayments(workspaceId: string, invoiceId: string, publicToken: string, appUrl: string): Promise<PublicPaymentSummaryDto[]> {
    const rows = await this.repo.listPayments(workspaceId, { invoiceId });
    const base = appUrl.replace(/\/$/, '');
    return rows
      .filter(p => p.status !== 'pending')
      .map(p => {
        const hasReceipt = Boolean(p.receiptNumber && ['succeeded', 'partially_refunded', 'refunded'].includes(p.status));
        return {
          id: p.id,
          receiptNumber: p.receiptNumber,
          provider: p.provider,
          method: p.method,
          status: p.status,
          amountMinor: p.amountMinor,
          withheldMinor: (p.metadata.withholding as WithholdingReceipt | undefined)?.withheldMinor,
          refundedMinor: p.refundedMinor,
          currency: p.currency,
          reference: p.reference,
          paymentDate: p.paymentDate,
          payerName: p.payerName,
          proofFileName: p.proofFileName,
          rejectionReason: p.rejectionReason,
          receiptPdfUrl: hasReceipt ? `${base}/api/v1/public/invoice/${publicToken}/payments/${p.id}/receipt/pdf` : null,
          receiptHtmlUrl: hasReceipt ? `${base}/api/v1/public/invoice/${publicToken}/payments/${p.id}/receipt/html` : null,
          publicReceiptUrl: hasReceipt ? `${base}/p/receipt/${publicToken}/${p.id}` : null,
          createdAt: p.createdAt,
        };
      });
  }

  // --- Atomic Settlement Helper ---

  private async settlePaymentSucceeded(
    workspaceId: string,
    payment: StoredPayment,
    opts: {
      providerTransactionId?: string | null;
      feeMinor?: number;
      gatewayCapture?: GatewayCaptureAmounts;
      webhookEventId?: string | null;
      actorId?: string | null;
      notes?: string;
      appUrl: string;
      skipPdfRegeneration?: boolean;
      processorPaidAt?: string;
    },
  ): Promise<{ payment: PaymentDto; invoice: InvoiceDto; alreadySettled: boolean }> {
    // Serialize concurrent settlements for the same payment (e.g. redirect /verify + gateway webhook race)
    const lockKey = `${workspaceId}:${payment.id}`;
    const inFlight = this.settlingLocks.get(lockKey);
    if (inFlight) {
      const res = await inFlight;
      return { ...res, alreadySettled: true };
    }

    const work = (async () => {
      const latest = (await this.repo.getPayment(workspaceId, payment.id)) ?? payment;
      if (latest.status === 'succeeded' || latest.status === 'partially_refunded' || latest.status === 'refunded') {
        const inv = await this.billingStore.getInvoice(workspaceId, latest.invoiceId);
        if (!inv) throw new PaymentError(404, 'INVOICE_NOT_FOUND', 'Invoice not found');
        return { payment: await this.enrichPayment(workspaceId, latest), invoice: inv, alreadySettled: true };
      }
      return this.executePaymentSettlement(workspaceId, latest, opts);
    })();

    this.settlingLocks.set(lockKey, work);
    try {
      return await work;
    } finally {
      this.settlingLocks.delete(lockKey);
    }
  }

  private async updatePaymentAndInvoice(
    workspaceId: string,
    previous: StoredPayment,
    patch: UpdateStoredPaymentInput,
    delta: number,
    activity: PaymentMutationActivity,
  ) {
    const wht = previous.metadata.withholding as WithholdingReceipt | undefined;
    const withheldMinor = wht?.withheldMinor ?? 0;
    if (wht) delta += Math.sign(delta) * withheldMinor;
    activity = {
      ...activity,
      metadata: {
        ...activity.metadata,
        withheldMinor,
        postingChannel: previous.offlineMethodId ?? previous.provider,
        postingFeeMinor: (patch.feeMinor ?? previous.feeMinor) - (delta > 0 ? 0 : previous.feeMinor),
        reference: previous.reference,
        settlementRateMicros: previous.metadata.settlementRateMicros,
        receiptRemaining: Number(previous.metadata.settlementOffsetMinor ?? 0) + (delta < 0 ? previous.amountMinor - previous.refundedMinor : 0),
        paymentDate: delta < 0 ? todayIso() : previous.paymentDate,
        cashAccount: previous.method === 'cash' ? 'cash' : ['paystack', 'flutterwave'].includes(previous.provider) ? 'clearing' : 'bank',
      },
    };
    if (this.repo.applyPaymentMutation) {
      try {
        const { payment, changed } = await this.repo.applyPaymentMutation(workspaceId, previous, patch, activity);
        const invoice = await this.billingStore.getInvoice(workspaceId, previous.invoiceId);
        if (!invoice) throw new PaymentError(404, 'INVOICE_NOT_FOUND', 'Invoice not found');
        return { payment, invoice, changed };
      } catch (error) {
        if (error instanceof PaymentMutationConflictError) throw new PaymentError(409, 'PAYMENT_CONFLICT', error.message);
        throw error;
      }
    }
    const invoice = await this.billingStore.getInvoice(workspaceId, previous.invoiceId);
    if (!invoice) throw new PaymentError(404, 'INVOICE_NOT_FOUND', 'Invoice not found');
    if (wht && delta > 0 && (wht.paidBefore !== invoice.amountPaidMinor || wht.creditBefore !== invoice.creditsAppliedMinor))
      throw new PaymentError(409, 'TAX_BALANCE_CHANGED', 'Refresh the invoice before recording payment');
    const alreadyUnapplied = previous.metadata.unappliedCapture === true;
    const closed = ['draft', 'void', 'cancelled'].includes(invoice.status) || invoice.currency !== previous.currency;
    const unapplied = Boolean(activity.verifiedCapture && (closed || delta > invoice.balanceDueMinor));
    if (unapplied) {
      patch = {
        ...patch,
        receiptNumber: null,
        metadata: {
          ...previous.metadata,
          ...patch.metadata,
          unappliedCapture: true,
          unappliedReason: closed ? 'invoice_unavailable' : 'insufficient_invoice_balance',
          captureExchangeRateMicros: previous.metadata.captureExchangeRateMicros ?? invoice.exchangeRateMicros,
        },
      };
    }
    const payment =
      patch.metadata?.refundRevision !== undefined
        ? await this.repo.updateRefundState(workspaceId, previous, patch)
        : await this.repo.updatePayment(workspaceId, previous.id, patch);
    if (!payment && patch.metadata?.refundRevision !== undefined)
      throw new PaymentError(409, 'PAYMENT_CONFLICT', 'Payment changed during refund reconciliation.');
    if (!payment) throw new PaymentError(500, 'PAYMENT_UPDATE_FAILED', 'Unable to update payment');
    return {
      payment,
      invoice: alreadyUnapplied || unapplied ? invoice : await this.billingStore.applyInvoicePaymentDelta(workspaceId, previous.invoiceId, delta, activity),
      changed: true,
    };
  }

  private async executePaymentSettlement(
    workspaceId: string,
    payment: StoredPayment,
    opts: {
      providerTransactionId?: string | null;
      feeMinor?: number;
      gatewayCapture?: GatewayCaptureAmounts;
      webhookEventId?: string | null;
      actorId?: string | null;
      notes?: string;
      appUrl: string;
      skipPdfRegeneration?: boolean;
      processorPaidAt?: string;
    },
  ): Promise<{ payment: PaymentDto; invoice: InvoiceDto; alreadySettled: boolean }> {
    const invoice = await this.billingStore.getInvoice(workspaceId, payment.invoiceId);
    if (!invoice) throw new PaymentError(404, 'INVOICE_NOT_FOUND', 'Invoice not found');
    const customer = await this.crmStore.getCustomerById(workspaceId, payment.customerId);

    await this.checkOfflineChannel(workspaceId, invoice.currency, payment.method, payment.offlineMethodId);
    const receiptNumber =
      payment.receiptNumber ||
      (await this.billingStore.allocateDocumentNumber(workspaceId, 'payment_receipt', {
        clientCode: customer?.code || customer?.companyName.slice(0, 4) || 'CUST',
      }));

    const nowIso = new Date().toISOString();
    const online = payment.provider === 'paystack' || payment.provider === 'flutterwave';
    const captureTime = Date.parse(opts.processorPaidAt ?? '');
    const captureDate = Number.isFinite(captureTime) && captureTime <= Date.now() ? new Date(captureTime).toISOString().slice(0, 10) : nowIso.slice(0, 10);
    const {
      payment: updatedRow,
      invoice: updatedInvoice,
      changed,
    } = await this.updatePaymentAndInvoice(
      workspaceId,
      payment,
      {
        receiptNumber,
        status: 'succeeded',
        ...(online ? { paymentDate: captureDate } : {}),
        providerTransactionId: opts.providerTransactionId ?? payment.providerTransactionId,
        feeMinor: opts.feeMinor ?? payment.feeMinor,
        ...(opts.gatewayCapture ? { metadata: { ...payment.metadata, gatewayCapture: opts.gatewayCapture } } : {}),
        webhookEventId: opts.webhookEventId ?? payment.webhookEventId,
        verifiedById: opts.actorId ?? payment.verifiedById,
        verifiedAt: nowIso,
        ...(opts.notes ? { notes: payment.notes ? `${payment.notes}\n${opts.notes}` : opts.notes } : {}),
      },
      payment.amountMinor,
      {
        verifiedCapture: Boolean(opts.providerTransactionId && (payment.provider === 'paystack' || payment.provider === 'flutterwave')),
        paidAt: new Date(nowIso),
        actorId: opts.actorId ?? null,
        activityVerb: `settled payment ${receiptNumber} (${payment.provider})`,
        metadata: {
          paymentId: payment.id,
          receiptNumber,
          provider: payment.provider,
          reference: payment.reference,
          amountMinor: payment.amountMinor,
          currency: payment.currency,
        },
      },
    );

    if (!changed) return { payment: await this.enrichPayment(workspaceId, updatedRow), invoice: updatedInvoice, alreadySettled: true };
    if (updatedRow.metadata.unappliedCapture === true) {
      await this.repo.notifyStaff(
        workspaceId,
        'Unapplied gateway capture',
        `${formatMoney(updatedRow.amountMinor, updatedRow.currency)} was captured for ${updatedInvoice.invoiceNumber} and is available for reconciliation or refund.`,
        'payment',
        updatedRow.id,
      );
      return { payment: await this.enrichPayment(workspaceId, updatedRow), invoice: updatedInvoice, alreadySettled: false };
    }

    await this.repo.logActivity(workspaceId, opts.actorId ?? null, `payment succeeded (${payment.provider})`, 'payment', payment.id, {
      invoiceId: updatedInvoice.id,
      invoiceNumber: updatedInvoice.invoiceNumber,
      receiptNumber,
      reference: payment.reference,
      amountMinor: payment.amountMinor,
      currency: payment.currency,
      invoiceStatus: updatedInvoice.status,
    });

    await this.repo.notifyStaff(
      workspaceId,
      `Payment received for ${updatedInvoice.invoiceNumber}`,
      `${formatMoney(payment.amountMinor, payment.currency)} received via ${payment.provider} (${receiptNumber}). Status: ${updatedInvoice.status}.`,
      'invoice',
      updatedInvoice.id,
    );

    // Proactively regenerate cached PAID Invoice PDF & Payment Receipt PDF when PDF engine is available
    if (this.pdfService && !opts.skipPdfRegeneration) {
      try {
        const invEnvelope = await this.billingStore.getPrivateDocumentRenderEnvelope(workspaceId, 'invoice', updatedInvoice.id, opts.appUrl);
        if (invEnvelope) {
          await this.pdfService.renderPdf(invEnvelope);
        }
        const recEnvelope = await this.getReceiptRenderEnvelope(workspaceId, updatedRow.id, opts.appUrl);
        if (recEnvelope) {
          await this.pdfService.renderReceiptPdf(recEnvelope);
        }
      } catch (err) {
        console.warn('[crm-studio/payments] Post-settlement PDF regeneration skipped:', err instanceof Error ? err.message : String(err));
      }
    }

    return {
      payment: await this.enrichPayment(workspaceId, updatedRow),
      invoice: updatedInvoice,
      alreadySettled: false,
    };
  }

  // --- 4.2 & 4.3 Online Checkout Initialize, Verify & Webhooks ---

  async initializePublicOnlinePayment(
    publicToken: string,
    input: {
      provider: PaymentProvider;
      amountMinor?: number;
      payerEmail?: string;
      payerName?: string;
      callbackUrl?: string;
    },
    appUrl: string,
    returnToken = publicToken,
    portalPayer?: string,
  ): Promise<OnlinePaymentInitResultDto> {
    const found = await this.billingStore.getInvoiceByPublicToken(publicToken);
    if (!found) throw new PaymentError(404, 'INVOICE_NOT_FOUND', 'Invoice not found');

    const { workspaceId, invoice } = found;
    if (['draft', 'void', 'cancelled'].includes(invoice.status)) throw new PaymentError(400, 'INVOICE_NOT_PAYABLE', 'This invoice is not open for payment.');
    if (invoice.balanceDueMinor <= 0) throw new PaymentError(400, 'INVOICE_ALREADY_PAID', 'Invoice has no remaining balance due');

    if (
      invoice.recurringScheduleId &&
      (await this.repo.listPayments(workspaceId, { invoiceId: invoice.id })).some(p => p.metadata.renewalAttempt && p.status === 'pending')
    )
      throw new PaymentError(409, 'COLLECTION_PENDING', 'An automatic payment is being verified. Check its status before paying again.');
    if (!invoice.allowedPaymentMethods.includes(input.provider)) {
      throw new PaymentError(400, 'PAYMENT_METHOD_DISABLED', `${DEFAULT_DISPLAY_NAMES[input.provider]} is disabled for this invoice`);
    }

    const gwRow = await this.repo.getGatewayRow(workspaceId, input.provider);
    if (!gwRow || !gwRow.enabled || !gwRow.secretKeyEnc || !gwRow.publicKey) {
      throw new PaymentError(400, 'GATEWAY_NOT_ENABLED', `${DEFAULT_DISPLAY_NAMES[input.provider]} is not enabled for this workspace`);
    }

    const currency = invoice.currency.toUpperCase();
    if (gwRow.supportedCurrencies.length > 0 && !gwRow.supportedCurrencies.includes(currency)) {
      throw new PaymentError(400, 'CURRENCY_NOT_SUPPORTED', `${gwRow.displayName} does not support ${currency}`);
    }

    const amountMinor = input.amountMinor ?? invoice.balanceDueMinor;
    if (amountMinor <= 0 || amountMinor > invoice.balanceDueMinor) {
      throw new PaymentError(400, 'INVALID_PAYMENT_AMOUNT', `Payment amount must be between 1 and ${formatMoney(invoice.balanceDueMinor, currency)}`);
    }

    const customer = await this.crmStore.getCustomerById(workspaceId, invoice.customerId);
    const payerEmail = input.payerEmail?.trim() || customer?.email || 'billing@customer.local';
    const payerName = input.payerName?.trim() || customer?.companyName || 'Customer';
    const reference = generatePaymentReference(input.provider, invoice.invoiceNumber);
    const base = appUrl.replace(/\/$/, '');
    const callbackUrl = input.callbackUrl || `${base}/p/invoice/${returnToken}?payment_provider=${input.provider}&payment_ref=${encodeURIComponent(reference)}`;

    const adapter = this.gateways.get(input.provider);
    const creds = this.toCredentials(gwRow);
    const initRes = await adapter.initialize(creds, {
      reference,
      amountMinor,
      currency,
      email: payerEmail,
      customerName: payerName,
      callbackUrl,
      metadata: {
        workspaceId,
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
      },
    });

    const created = await this.repo.createPayment({
      workspaceId,
      invoiceId: invoice.id,
      customerId: invoice.customerId,
      provider: input.provider,
      method: input.provider,
      status: 'pending',
      amountMinor,
      currency,
      reference: initRes.reference,
      payerName,
      payerEmail,
      paymentDate: todayIso(),
      metadata: {
        captureExchangeRateMicros: invoice.exchangeRateMicros,
        mode: gwRow.mode,
        ...(portalPayer && invoice.recurringScheduleId && input.provider === 'paystack' ? { portalPayer } : {}),
        authorizationUrl: initRes.authorizationUrl,
        ...(initRes.accessCode ? { accessCode: initRes.accessCode } : {}),
      },
    });

    return {
      payment: await this.enrichPayment(workspaceId, created),
      provider: input.provider,
      mode: gwRow.mode,
      authorizationUrl: initRes.authorizationUrl,
      accessCode: initRes.accessCode,
      reference: initRes.reference,
      publicKey: gwRow.publicKey,
    };
  }

  private recordCapturedException(payment: StoredPayment, captureId: string | undefined) {
    return this.repo.recordSettlementException(payment.workspaceId, payment.id, {
      providerTransactionId: captureId ?? payment.providerTransactionId,
      recordedAt: new Date().toISOString(),
      amountMinor: payment.amountMinor,
      currency: payment.currency,
    });
  }

  async verifyPublicOnlinePayment(
    publicToken: string,
    input: { provider: PaymentProvider; reference: string; transactionId?: string },
    appUrl: string,
  ): Promise<{ payment: PaymentDto; invoice: InvoiceDto; settledWorkspaceId?: string }> {
    const found = await this.billingStore.getInvoiceByPublicToken(publicToken);
    if (!found) throw new PaymentError(404, 'INVOICE_NOT_FOUND', 'Invoice not found');

    const { workspaceId, invoice } = found;
    const payment = await this.repo.findPaymentByReference(input.reference, workspaceId);
    if (!payment || payment.invoiceId !== invoice.id) {
      throw new PaymentError(404, 'PAYMENT_NOT_FOUND', 'Payment reference not found for this invoice');
    }
    if (payment.provider !== input.provider) {
      throw new PaymentError(400, 'PROVIDER_MISMATCH', 'Payment provider does not match reference');
    }

    if (payment.status === 'succeeded' || payment.status === 'partially_refunded' || payment.status === 'refunded') {
      return { payment: await this.enrichPayment(workspaceId, payment), invoice };
    }

    const gwRow = await this.repo.getGatewayRow(workspaceId, input.provider);
    if (!gwRow || !gwRow.secretKeyEnc) {
      throw new PaymentError(400, 'GATEWAY_NOT_CONFIGURED', `${DEFAULT_DISPLAY_NAMES[input.provider]} credentials missing`);
    }

    const adapter = this.gateways.get(input.provider);
    const verified = await adapter.verify(this.toCredentials(gwRow), {
      reference: input.reference,
      transactionId: input.transactionId,
    });

    if (payment.metadata.renewalAttempt) {
      const data = verified.raw?.data as Record<string, unknown> | undefined;
      if (
        gwRow.mode !== payment.metadata.mode ||
        !data?.id ||
        data.reference !== payment.reference ||
        data.currency !== payment.currency ||
        verified.amountMinor !== payment.amountMinor ||
        (payment.providerTransactionId && verified.providerTransactionId !== payment.providerTransactionId) ||
        (verified.status === 'pending' && payment.status === 'failed') ||
        (verified.status === 'failed' && data.status !== 'failed')
      )
        throw new PaymentError(409, 'COLLECTION_UNCERTAIN', 'The automatic payment still needs confirmation.');
    }
    if (verified.reference !== payment.reference) {
      throw new PaymentError(400, 'REFERENCE_MISMATCH', 'Verified transaction reference does not match this payment');
    }

    if (verified.currency !== payment.currency) {
      throw new PaymentError(400, 'CURRENCY_MISMATCH', `Verified currency ${verified.currency} does not match invoice currency ${payment.currency}`);
    }

    if (verified.status === 'succeeded') {
      if (verified.amountMinor !== payment.amountMinor) {
        throw new PaymentError(400, 'AMOUNT_MISMATCH', 'Verified transaction amount does not match expected payment amount');
      }
      try {
        const res = await this.settlePaymentSucceeded(workspaceId, payment, {
          providerTransactionId: verified.providerTransactionId,
          processorPaidAt: verified.paidAt,
          feeMinor: verified.feeMinor,
          gatewayCapture: verified.gatewayCapture,
          appUrl,
        });
        return {
          payment: res.payment,
          invoice: res.invoice,
          ...(!res.alreadySettled && res.payment.metadata.unappliedCapture !== true ? { settledWorkspaceId: workspaceId } : {}),
        };
      } catch (error) {
        if (error instanceof PaymentError && error.code === 'PAYMENT_CONFLICT') {
          await this.recordCapturedException(payment, verified.providerTransactionId);
        }
        throw error;
      }
    }

    if (verified.status === 'failed') {
      const failedRow = await this.repo.updatePayment(
        workspaceId,
        payment.id,
        {
          status: 'failed',
          providerTransactionId: verified.providerTransactionId,
        },
        'pending',
      );
      if (!failedRow && payment.status === 'pending') {
        throw new PaymentError(409, 'PAYMENT_CHANGED', 'The payment changed during verification. Refresh its status.');
      }
      return {
        payment: await this.enrichPayment(workspaceId, failedRow ?? payment),
        invoice,
      };
    }

    return { payment: await this.enrichPayment(workspaceId, payment), invoice };
  }

  async processGatewayWebhook(
    provider: PaymentProvider,
    rawBody: string,
    headers: Record<string, string | undefined>,
    appUrl: string,
  ): Promise<{
    handled: boolean;
    duplicate: boolean;
    eventType: string;
    paymentId?: string;
    invoiceId?: string;
    refundNotification?: { workspaceId: string; payment: PaymentDto };
    settlementNotification?: { workspaceId: string; payment: PaymentDto; invoice: InvoiceDto };
  }> {
    const adapter = this.gateways.get(provider);
    const configs = await this.repo.listAllGatewayRowsByProvider(provider);

    let matchedWorkspaceId: string | null = null;
    let matchedCredentials: GatewayCredentials | null = null;
    let matchedGatewayEnabled = false;
    let confirmedFlutterwaveMeta: Record<string, unknown> | null = null;
    let verifiedEvent: Awaited<ReturnType<typeof adapter.verifyWebhook>> | null = null;

    for (const cfg of configs) {
      if (!cfg.ownerConfirmed || !cfg.secretKeyEnc) continue;
      const credentials = this.toCredentials(cfg);
      const ev = await adapter.verifyWebhook(credentials, { rawBody, headers });
      if (ev.valid) {
        matchedWorkspaceId = cfg.workspaceId;
        matchedCredentials = credentials;
        matchedGatewayEnabled = cfg.enabled;
        verifiedEvent = ev;
        break;
      }
    }

    if (!matchedWorkspaceId || !matchedCredentials || !verifiedEvent || !verifiedEvent.valid) {
      throw new PaymentError(401, 'INVALID_WEBHOOK_SIGNATURE', `Invalid ${provider} webhook signature`);
    }

    // Strict idempotent deduplication via webhook_event_id
    if (await this.repo.hasWebhookEvent(provider, verifiedEvent.webhookEventId)) {
      return { handled: true, duplicate: true, eventType: verifiedEvent.rawEventType };
    }

    if (provider === 'flutterwave' && (verifiedEvent.eventType === 'payment.succeeded' || verifiedEvent.eventType === 'payment.failed')) {
      if (!verifiedEvent.providerTransactionId || !verifiedEvent.reference || !matchedCredentials.secretKey) {
        throw new PaymentError(400, 'PAYMENT_EVIDENCE_REQUIRED', 'Flutterwave confirmation requires a capture ID and reference.');
      }
      const confirmed = await adapter.verify(matchedCredentials, {
        reference: verifiedEvent.reference,
        transactionId: verifiedEvent.providerTransactionId,
      });
      const expectedStatus = verifiedEvent.eventType === 'payment.succeeded' ? 'succeeded' : 'failed';
      if (
        confirmed.status !== expectedStatus ||
        confirmed.reference !== verifiedEvent.reference ||
        confirmed.providerTransactionId !== verifiedEvent.providerTransactionId ||
        confirmed.currency !== verifiedEvent.currency
      ) {
        throw new PaymentError(409, 'PAYMENT_EVIDENCE_MISMATCH', 'Flutterwave did not confirm this transaction and status.');
      }
      const captureData = confirmed.raw?.data as Record<string, unknown> | undefined;
      if (captureData?.meta && typeof captureData.meta === 'object') confirmedFlutterwaveMeta = captureData.meta as Record<string, unknown>;
      verifiedEvent = {
        ...verifiedEvent,
        amountMinor: confirmed.amountMinor,
        feeMinor: confirmed.feeMinor,
        gatewayCapture: confirmed.gatewayCapture,
        paidAt: confirmed.paidAt,
      };
    }

    if (verifiedEvent.eventType === 'payment.succeeded') {
      let payment = verifiedEvent.reference ? await this.repo.findPaymentByReference(verifiedEvent.reference, matchedWorkspaceId) : null;

      // Support inline/external checkouts that passed invoiceId in gateway metadata without prior /initialize
      if (!payment && matchedGatewayEnabled) {
        const rawData = (verifiedEvent.rawPayload.data ?? {}) as Record<string, unknown>;
        const meta = provider === 'flutterwave' ? confirmedFlutterwaveMeta : ((rawData.metadata ?? rawData.meta ?? {}) as Record<string, unknown>);
        const metaInvoiceId = typeof meta?.invoiceId === 'string' ? meta.invoiceId : null;
        if (metaInvoiceId) {
          const inv = await this.billingStore.getInvoice(matchedWorkspaceId, metaInvoiceId);
          if (
            inv &&
            verifiedEvent.reference &&
            verifiedEvent.currency === inv.currency &&
            verifiedEvent.amountMinor &&
            verifiedEvent.amountMinor > 0 &&
            verifiedEvent.providerTransactionId
          ) {
            payment = await this.repo.findOrCreateGatewayPayment({
              workspaceId: matchedWorkspaceId,
              invoiceId: inv.id,
              customerId: inv.customerId,
              provider,
              method: provider,
              status: 'pending',
              amountMinor: verifiedEvent.amountMinor,
              currency: verifiedEvent.currency,
              reference: verifiedEvent.reference,
              providerTransactionId: verifiedEvent.providerTransactionId ?? null,
              metadata: { captureExchangeRateMicros: inv.exchangeRateMicros },
              paymentDate: todayIso(),
            });
          }
        }
      }

      if (!payment) {
        await this.repo.recordWebhookEvent({
          workspaceId: matchedWorkspaceId,
          provider,
          webhookEventId: verifiedEvent.webhookEventId,
          eventType: verifiedEvent.rawEventType,
          reference: verifiedEvent.reference,
          status: 'ignored',
          payload: verifiedEvent.rawPayload,
        });
        return { handled: false, duplicate: false, eventType: verifiedEvent.rawEventType };
      }

      if (
        provider === 'paystack' &&
        payment.provider === provider &&
        payment.currency === verifiedEvent.currency &&
        payment.amountMinor !== verifiedEvent.amountMinor &&
        verifiedEvent.providerTransactionId
      ) {
        const config = await this.repo.getGatewayRow(matchedWorkspaceId, provider);
        if (config?.secretKeyEnc) {
          const confirmed = await adapter.verify(this.toCredentials(config), {
            reference: payment.reference,
            transactionId: verifiedEvent.providerTransactionId,
          });
          if (
            confirmed.status === 'succeeded' &&
            confirmed.reference === payment.reference &&
            confirmed.providerTransactionId === verifiedEvent.providerTransactionId &&
            confirmed.currency === payment.currency &&
            confirmed.amountMinor === payment.amountMinor &&
            confirmed.gatewayCapture?.chargedMinor === (verifiedEvent.gatewayCapture?.chargedMinor ?? verifiedEvent.amountMinor)
          ) {
            verifiedEvent = {
              ...verifiedEvent,
              amountMinor: confirmed.amountMinor,
              feeMinor: confirmed.feeMinor,
              gatewayCapture: confirmed.gatewayCapture,
              paidAt: confirmed.paidAt ?? verifiedEvent.paidAt,
            };
          }
        }
      }
      if (payment.provider !== provider || payment.currency !== verifiedEvent.currency || payment.amountMinor !== verifiedEvent.amountMinor) {
        throw new PaymentError(400, 'PAYMENT_MISMATCH', 'Gateway confirmation does not match the payment provider, currency and amount');
      }

      let settled: Awaited<ReturnType<PaymentService['settlePaymentSucceeded']>>;
      try {
        settled = await this.settlePaymentSucceeded(matchedWorkspaceId, payment, {
          providerTransactionId: verifiedEvent.providerTransactionId,
          processorPaidAt: verifiedEvent.paidAt,
          feeMinor: verifiedEvent.feeMinor,
          gatewayCapture: verifiedEvent.gatewayCapture,
          webhookEventId: verifiedEvent.webhookEventId,
          appUrl,
        });
      } catch (error) {
        if (error instanceof PaymentError && error.code === 'PAYMENT_CONFLICT') {
          await this.recordCapturedException(payment, verifiedEvent.providerTransactionId);
          await this.repo.recordWebhookEvent({
            workspaceId: matchedWorkspaceId,
            provider,
            webhookEventId: verifiedEvent.webhookEventId,
            eventType: verifiedEvent.rawEventType,
            reference: verifiedEvent.reference,
            paymentId: payment.id,
            status: 'failed',
            payload: verifiedEvent.rawPayload,
          });
        }
        throw error;
      }

      await this.repo.recordWebhookEvent({
        workspaceId: matchedWorkspaceId,
        provider,
        webhookEventId: verifiedEvent.webhookEventId,
        eventType: verifiedEvent.rawEventType,
        reference: verifiedEvent.reference,
        paymentId: settled.payment.id,
        status: 'processed',
        payload: verifiedEvent.rawPayload,
      });

      return {
        handled: true,
        duplicate: false,
        eventType: verifiedEvent.rawEventType,
        paymentId: settled.payment.id,
        invoiceId: settled.invoice.id,
        ...(!settled.alreadySettled && settled.payment.metadata.unappliedCapture !== true
          ? { settlementNotification: { workspaceId: matchedWorkspaceId, payment: settled.payment, invoice: settled.invoice } }
          : {}),
      };
    }

    if (verifiedEvent.eventType === 'payment.failed') {
      const payment = verifiedEvent.reference ? await this.repo.findPaymentByReference(verifiedEvent.reference, matchedWorkspaceId) : null;
      if (payment && payment.provider === provider && payment.status === 'pending') {
        await this.repo.updatePayment(
          matchedWorkspaceId,
          payment.id,
          {
            status: 'failed',
            providerTransactionId: verifiedEvent.providerTransactionId ?? payment.providerTransactionId,
            webhookEventId: verifiedEvent.webhookEventId,
          },
          'pending',
        );
      }
      await this.repo.recordWebhookEvent({
        workspaceId: matchedWorkspaceId,
        provider,
        webhookEventId: verifiedEvent.webhookEventId,
        eventType: verifiedEvent.rawEventType,
        reference: verifiedEvent.reference,
        paymentId: payment?.id ?? null,
        status: 'processed',
        payload: verifiedEvent.rawPayload,
      });
      return { handled: true, duplicate: false, eventType: verifiedEvent.rawEventType, paymentId: payment?.id };
    }

    if (verifiedEvent.eventType === 'refund.processed' || verifiedEvent.eventType === 'refund.failed') {
      const payment = verifiedEvent.providerTransactionId
        ? await this.repo.findPaymentByProviderTxId(provider, verifiedEvent.providerTransactionId, matchedWorkspaceId)
        : null;
      let handled = false;
      let retryableCompletion = false;
      let refundNotification: { workspaceId: string; payment: PaymentDto } | undefined;
      if (
        payment &&
        payment.provider === provider &&
        verifiedEvent.refundId &&
        (!verifiedEvent.reference || verifiedEvent.reference === payment.reference) &&
        (!verifiedEvent.currency || verifiedEvent.currency === payment.currency)
      ) {
        retryableCompletion = verifiedEvent.eventType === 'refund.processed';
        const current = Object.values(refundIntents(payment)).find(
          intent =>
            (intent.providerRefundId === verifiedEvent.refundId || verifiedEvent.refundReference === intent.requestId) &&
            (!['processed', 'failed'].includes(intent.status) || (intent.noTransfer && verifiedEvent.eventType === 'refund.processed')),
        );
        if (processedRefundIds(payment).includes(verifiedEvent.refundId)) {
          handled = true;
        } else if (
          current &&
          provider !== 'flutterwave' &&
          verifiedEvent.currency === payment.currency &&
          verifiedEvent.amountMinor === current.amountMinor &&
          (provider !== 'paystack' || verifiedEvent.eventType === 'refund.failed' || verifiedEvent.refundEffectiveAt)
        ) {
          const result = await this.recordRefundOutcome(matchedWorkspaceId, payment.id, current.requestId, {
            refundId: verifiedEvent.refundId,
            amountMinor: verifiedEvent.amountMinor,
            providerTransactionId: verifiedEvent.providerTransactionId,
            currency: payment.currency,
            effectiveAt: verifiedEvent.refundEffectiveAt,
            status: verifiedEvent.eventType === 'refund.processed' ? 'processed' : 'failed',
          });
          if (result.refundApplied) refundNotification = { workspaceId: matchedWorkspaceId, payment: result.payment };
          handled = result.refund.status === 'processed' || result.refund.status === 'failed';
        } else if (current) {
          const result = await this.reconcilePaymentRefund(matchedWorkspaceId, payment.id, verifiedEvent.refundId, current.requestId);
          if (result.refundApplied) refundNotification = { workspaceId: matchedWorkspaceId, payment: result.payment };
          handled = result.refund.status === 'processed' || result.refund.status === 'failed';
        } else if (verifiedEvent.eventType === 'refund.processed') {
          const external = await this.reconcileExternalRefund(payment, provider, verifiedEvent.refundId);
          if (external?.refundApplied) refundNotification = { workspaceId: matchedWorkspaceId, payment: external.payment };
          handled = external?.refund.status === 'processed';
        }
      }
      await this.repo.recordWebhookEvent({
        workspaceId: matchedWorkspaceId,
        provider,
        webhookEventId: verifiedEvent.webhookEventId,
        eventType: verifiedEvent.rawEventType,
        reference: verifiedEvent.reference,
        paymentId: payment?.id ?? null,
        status: handled ? 'processed' : 'failed',
        payload: verifiedEvent.rawPayload,
      });
      if (!handled && retryableCompletion) {
        throw new PaymentError(503, 'REFUND_CONFIRMATION_PENDING', 'The refund could not be confirmed yet. Retry after processor verification.');
      }
      return { handled, duplicate: false, eventType: verifiedEvent.rawEventType, paymentId: payment?.id, invoiceId: payment?.invoiceId, refundNotification };
    }

    await this.repo.recordWebhookEvent({
      workspaceId: matchedWorkspaceId,
      provider,
      webhookEventId: verifiedEvent.webhookEventId,
      eventType: verifiedEvent.rawEventType || 'ignored',
      reference: verifiedEvent.reference,
      status: 'ignored',
      payload: verifiedEvent.rawPayload,
    });
    return { handled: false, duplicate: false, eventType: verifiedEvent.rawEventType || 'ignored' };
  }

  private async refundResult(workspaceId: string, payment: StoredPayment, refund: RefundIntent, applied = false) {
    const invoice = await this.billingStore.getInvoice(workspaceId, payment.invoiceId);
    if (!invoice) throw new PaymentError(404, 'INVOICE_NOT_FOUND', 'Invoice not found');
    return { payment: await this.enrichPayment(workspaceId, payment), invoice, refund: refundDto(refund)!, refundApplied: applied };
  }

  private async verifyRefundCapture(payment: StoredPayment, adapter: PaymentGatewayAdapter, creds: GatewayCredentials, outcome: GatewayRefundResult) {
    if (!payment.providerTransactionId || outcome.providerTransactionId !== payment.providerTransactionId) return outcome;
    const stored = capturedAmounts(payment);
    if (outcome.currency && (stored || outcome.amountMinor <= payment.amountMinor)) return refundPrincipal(payment, outcome);
    const capture = await adapter.verify(creds, { reference: payment.reference, transactionId: payment.providerTransactionId });
    if (
      capture.reference !== payment.reference ||
      capture.providerTransactionId !== payment.providerTransactionId ||
      capture.currency !== payment.currency ||
      capture.amountMinor !== payment.amountMinor ||
      (outcome.currency && outcome.currency !== capture.currency)
    )
      return outcome;
    const gatewayCapture = stored ?? capture.gatewayCapture;
    return refundPrincipal(
      { ...payment, metadata: { ...payment.metadata, gatewayCapture } },
      { ...outcome, currency: capture.currency, verifiedCapture: gatewayCapture },
    );
  }

  private async reconcileExternalRefund(payment: StoredPayment, provider: PaymentProvider, refundId: string) {
    if (!payment.providerTransactionId || !['succeeded', 'partially_refunded'].includes(payment.status)) return null;
    if (processedRefundIds(payment).includes(refundId)) return null;
    const config = await this.repo.getGatewayRow(payment.workspaceId, provider);
    const adapter = this.gateways.get(provider);
    if (!config?.secretKeyEnc || !adapter.lookupRefund) return null;
    const credentials = this.toCredentials(config);
    let evidence = await adapter.lookupRefund(credentials, refundId, payment.currency);
    if (
      evidence.refundId !== refundId ||
      evidence.providerTransactionId !== payment.providerTransactionId ||
      evidence.status !== 'processed' ||
      !Number.isSafeInteger(evidence.amountMinor) ||
      evidence.amountMinor <= 0
    )
      return null;
    evidence = await this.verifyRefundCapture(payment, adapter, credentials, evidence);
    if (evidence.currency !== payment.currency) return null;
    if (evidence.amountMinor > payment.amountMinor - payment.refundedMinor) return null;

    const linked = evidence.refundReference ? refundIntents(payment)[evidence.refundReference] : undefined;
    if (linked) return this.recordRefundOutcome(payment.workspaceId, payment.id, linked.requestId, evidence);
    const reason = 'Refund confirmed in the processor outside CRM Studio';
    const requestId = fallbackRefundRequestId(payment.workspaceId, payment.id, evidence.amountMinor, `${reason} (${refundId})`);
    const intent: RefundIntent = { requestId, amountMinor: evidence.amountMinor, reason, actorId: null, providerRefundId: refundId, status: 'pending' };
    if (!refundIntents(payment)[requestId]) {
      // A capture with an unidentified local submission can refer to the same transfer. Keep it fenced until correlated.
      if (unresolvedRefund(payment) && !unresolvedRefund(payment)?.providerRefundId) return null;
      const reserved = await this.repo.updateRefundState(payment.workspaceId, payment, { metadata: refundMetadata(payment, intent) });
      if (!reserved) throw new PaymentError(409, 'PAYMENT_CONFLICT', 'The payment changed while recording the processor refund.');
    }
    return this.recordRefundOutcome(payment.workspaceId, payment.id, requestId, evidence);
  }

  private async recordRefundOutcome(workspaceId: string, paymentId: string, requestId: string, outcome: GatewayRefundResult | null) {
    // A webhook and the gateway response can legitimately write the same intent at the same time.
    for (let attempt = 0; attempt < 3; attempt++) {
      const payment = await this.repo.getPayment(workspaceId, paymentId);
      if (!payment) throw new PaymentError(404, 'PAYMENT_NOT_FOUND', 'Payment not found');
      if (outcome) outcome = refundPrincipal(payment, outcome);
      const intent = refundIntents(payment)[requestId];
      if (!intent) throw new PaymentError(404, 'REFUND_NOT_FOUND', 'Refund request not found');
      if (intent.status === 'processed' || (intent.status === 'failed' && !(intent.noTransfer && outcome?.status === 'processed'))) {
        return this.refundResult(workspaceId, payment, intent);
      }

      if (
        outcome &&
        (!outcome.refundId ||
          outcome.amountMinor !== intent.amountMinor ||
          (outcome.currency && outcome.currency !== payment.currency) ||
          (outcome.providerTransactionId && outcome.providerTransactionId !== payment.providerTransactionId) ||
          (intent.providerRefundId && intent.providerRefundId !== outcome.refundId) ||
          processedRefundIds(payment).includes(outcome.refundId))
      ) {
        outcome = null;
      }

      const next: RefundIntent = {
        ...intent,
        providerRefundId: outcome?.refundId || intent.providerRefundId,
        customerFeeRefundedMinor: outcome?.customerFeeRefundedMinor ?? intent.customerFeeRefundedMinor,
        status: outcome?.status ?? 'unknown',
      };
      if (!outcome && intent.status === 'pending' && intent.providerRefundId) return this.refundResult(workspaceId, payment, intent);
      if (!outcome && intent.noTransfer) return this.refundResult(workspaceId, payment, intent);
      if (next.status === 'processed') {
        next.confirmedAt = new Date().toISOString();
        const suppliedDate = outcome?.effectiveAt;
        if (typeof suppliedDate === 'string' && /^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:\d{2})$/i.test(suppliedDate)) {
          const timestamp = Date.parse(suppliedDate);
          if (Number.isFinite(timestamp) && timestamp <= Date.parse(next.confirmedAt)) next.effectiveAt = new Date(timestamp).toISOString();
        }
      }
      const metadata = refundMetadata(payment, next);
      if (next.status !== 'processed') {
        const updated = await this.repo.updateRefundState(workspaceId, payment, { metadata });
        if (updated) return this.refundResult(workspaceId, updated, next);
        continue;
      }

      const refundedMinor = payment.refundedMinor + next.amountMinor;
      if (refundedMinor > payment.amountMinor) throw new PaymentError(409, 'REFUND_EXCEEDS_PAYMENT', 'Refund exceeds the current remaining payment amount');
      const providerRefundId = next.providerRefundId!;
      try {
        const result = await this.updatePaymentAndInvoice(
          workspaceId,
          payment,
          {
            refundedMinor,
            status: refundedMinor === payment.amountMinor ? 'refunded' : 'partially_refunded',
            refundedAt: next.effectiveAt ?? next.confirmedAt,
            metadata: {
              ...metadata,
              ...(outcome?.verifiedCapture && !capturedAmounts(payment) ? { gatewayCapture: outcome.verifiedCapture } : {}),
              lastRefundReason: next.reason,
              lastRefundDateBasis: next.effectiveAt ? 'processor_effective_date' : 'confirmation_date',
              lastRefundConfirmedAt: next.confirmedAt,
              lastRefundCustomerFeeMinor: next.customerFeeRefundedMinor ?? 0,
              processedRefundIds: [...processedRefundIds(payment), providerRefundId],
            },
          },
          -next.amountMinor,
          {
            actorId: next.actorId,
            activityVerb: `refunded payment (${payment.provider})`,
            metadata: {
              paymentId,
              requestId,
              providerRefundId,
              customerFeeRefundedMinor: next.customerFeeRefundedMinor ?? 0,
              effectiveAt: next.effectiveAt ?? null,
              confirmedAt: next.confirmedAt,
            },
          },
        );
        return this.refundResult(workspaceId, result.payment, next, result.changed);
      } catch (error) {
        if (!(error instanceof PaymentError) || error.code !== 'PAYMENT_CONFLICT') throw error;
      }
    }
    throw new PaymentError(409, 'PAYMENT_CONFLICT', 'Refund status changed concurrently. Refresh the payment before reconciling it.');
  }

  async refundPayment(
    workspaceId: string,
    paymentId: string,
    actorId: string,
    input: { amountMinor?: number; reason?: string; requestId?: string },
    _appUrl: string,
  ) {
    const payment = await this.repo.getPayment(workspaceId, paymentId);
    if (!payment) throw new PaymentError(404, 'PAYMENT_NOT_FOUND', 'Payment not found');
    const reason = input.reason ?? '';
    const requestId = input.requestId ?? fallbackRefundRequestId(workspaceId, paymentId, input.amountMinor, reason);
    const previous = refundIntents(payment)[requestId];
    if (previous) {
      if ((input.amountMinor !== undefined && input.amountMinor !== previous.amountMinor) || reason !== previous.reason) {
        throw new PaymentError(409, 'REFUND_REQUEST_MISMATCH', 'This refund request ID was used with different terms');
      }
      return this.refundResult(workspaceId, payment, previous);
    }
    if (unresolvedRefund(payment)) {
      throw new PaymentError(409, 'REFUND_UNRESOLVED', 'Reconcile the outstanding refund before requesting another refund');
    }
    if (!['succeeded', 'partially_refunded'].includes(payment.status)) {
      throw new PaymentError(400, 'PAYMENT_NOT_REFUNDABLE', 'Only settled payments can be refunded');
    }
    const remaining = payment.amountMinor - payment.refundedMinor;
    const amountMinor = input.amountMinor ?? remaining;
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || amountMinor > remaining) {
      throw new PaymentError(400, 'INVALID_REFUND_AMOUNT', `Refund amount must be between 1 and ${formatMoney(remaining, payment.currency)}`);
    }
    if (payment.metadata.withholding && (amountMinor !== payment.amountMinor || !reason.trim()))
      throw new PaymentError(
        409,
        'REVERSE_WHOLE_RECEIPT',
        'Give a reason and reverse the full bank receipt to cancel withholding. Then record the corrected settlement.',
      );
    const intent: RefundIntent = {
      requestId,
      amountMinor,
      reason,
      actorId,
      providerRefundId: null,
      status: 'submitting',
      submittedAt: new Date().toISOString(),
    };
    const provider = payment.provider;
    const approveRefund = () =>
      this.billingStore.finance.authorize(
        workspaceId,
        actorId,
        {
          action: 'refund',
          operation: 'Payment refund',
          customerId: payment.customerId,
          currency: payment.currency,
          amountMinor,
          documentId: payment.id,
          documentVersion: payment.updatedAt,
          documentTotalMinor: payment.amountMinor,
          description: [provider, payment.reference, reason].filter(Boolean).join(' · '),
        },
        {
          requestId,
          reason,
          provider,
          capture: payment.providerTransactionId,
          invoiceId: payment.invoiceId,
          refundedMinor: payment.refundedMinor,
          revision: payment.metadata.refundRevision,
        },
        {
          details: () => ({ reference: payment.reference, reason, method: payment.method, provider, invoiceId: payment.invoiceId, availableMinor: remaining }),
        },
      );
    if (provider === 'paystack' || provider === 'flutterwave') {
      const minimum = provider === 'flutterwave' ? flutterwaveRefundMinimumMinor(payment.currency) : 0;
      if (amountMinor < minimum) {
        throw new PaymentError(400, 'INVALID_REFUND_AMOUNT', `Flutterwave requires a refund of at least ${formatMoney(minimum, payment.currency)}.`);
      }
      const config = await this.repo.getGatewayRow(workspaceId, provider);
      if (!config?.secretKeyEnc) throw new PaymentError(400, 'GATEWAY_NOT_CONFIGURED', `${DEFAULT_DISPLAY_NAMES[provider]} secret key not configured`);
      const credentials = this.toCredentials(config);
      if (!payment.providerTransactionId)
        throw new PaymentError(409, 'CAPTURE_ID_REQUIRED', 'Reconcile the original payment before requesting a gateway refund');
      await approveRefund();
      const reserved = await this.repo.updateRefundState(workspaceId, payment, { metadata: refundMetadata(payment, intent) });
      if (!reserved) {
        const current = await this.repo.getPayment(workspaceId, paymentId);
        const duplicate = current && refundIntents(current)[requestId];
        if (current && duplicate && duplicate.amountMinor === amountMinor && duplicate.reason === reason) {
          return this.refundResult(workspaceId, current, duplicate);
        }
        throw new PaymentError(409, 'REFUND_UNRESOLVED', 'A payment or refund changed while reserving this request. Refresh the payment.');
      }

      let outcome: GatewayRefundResult | null;
      try {
        const adapter = this.gateways.get(provider);
        outcome = await adapter.refund(credentials, {
          requestId,
          amountMinor,
          reason,
          currency: payment.currency,
          reference: payment.reference,
          providerTransactionId: payment.providerTransactionId,
        });
        if (outcome.status !== 'failed' && outcome.amountMinor > amountMinor && !capturedAmounts(payment)) {
          outcome = await this.verifyRefundCapture(payment, adapter, credentials, outcome);
        }
      } catch {
        // An unavailable response does not tell us whether funds were refunded.
        outcome = null;
      }
      return this.recordRefundOutcome(workspaceId, paymentId, requestId, outcome);
    }

    await approveRefund();
    const completed: RefundIntent = { ...intent, status: 'processed' };
    const refundedMinor = payment.refundedMinor + amountMinor;
    const result = await this.updatePaymentAndInvoice(
      workspaceId,
      payment,
      {
        status: refundedMinor === payment.amountMinor ? 'refunded' : 'partially_refunded',
        refundedMinor,
        refundedAt: new Date().toISOString(),
        metadata: { ...refundMetadata(payment, completed), lastRefundReason: reason },
      },
      -amountMinor,
      { actorId, activityVerb: 'refunded offline payment', metadata: { paymentId, requestId, refundAmountMinor: amountMinor, reason } },
    );
    return this.refundResult(workspaceId, result.payment, completed, result.changed);
  }

  async reconcilePaymentRefund(workspaceId: string, paymentId: string, providerRefundId?: string, requestId?: string) {
    const payment = await this.repo.getPayment(workspaceId, paymentId);
    if (!payment) throw new PaymentError(404, 'PAYMENT_NOT_FOUND', 'Payment not found');
    const intent = requestId ? refundIntents(payment)[requestId] : unresolvedRefund(payment);
    const provider = payment.provider;
    if (provider !== 'paystack' && provider !== 'flutterwave') {
      throw new PaymentError(409, 'REFUND_NOT_PENDING', 'No gateway refund is awaiting reconciliation');
    }
    if (!intent && providerRefundId && !requestId) {
      const recorded = Object.values(refundIntents(payment)).find(item => item.providerRefundId === providerRefundId && item.status === 'processed');
      if (recorded) return this.refundResult(workspaceId, payment, recorded);
      if (processedRefundIds(payment).includes(providerRefundId)) {
        throw new PaymentError(409, 'REFUND_ALREADY_RECORDED', 'This refund was already recorded for the payment.');
      }
      const external = await this.reconcileExternalRefund(payment, provider, providerRefundId);
      if (external) return external;
      throw new PaymentError(409, 'REFUND_CONFIRMATION_PENDING', 'The processor has not confirmed a matching completed refund.');
    }
    if (!intent) throw new PaymentError(409, 'REFUND_NOT_PENDING', 'No gateway refund is awaiting reconciliation');
    if (intent.providerRefundId && providerRefundId && intent.providerRefundId !== providerRefundId) {
      throw new PaymentError(400, 'REFUND_ID_REQUIRED', 'Provide the matching refund ID from the payment provider');
    }
    const config = await this.repo.getGatewayRow(workspaceId, provider);
    const adapter = this.gateways.get(provider);
    if (!config?.secretKeyEnc || !adapter.lookupRefund) throw new PaymentError(409, 'REFUND_LOOKUP_UNAVAILABLE', 'Gateway refund status is unavailable');
    const credentials = this.toCredentials(config);
    const correlatedId =
      !intent.providerRefundId && !providerRefundId && payment.providerTransactionId && adapter.findRefundByReference
        ? await adapter.findRefundByReference(credentials, payment.providerTransactionId, intent.requestId)
        : null;
    const refundId = intent.providerRefundId ?? providerRefundId ?? correlatedId;
    if (!refundId)
      throw new PaymentError(409, 'REFUND_ID_REQUIRED', 'Provider confirmation is unavailable. Check the payment provider before taking further action.');
    const outcome = await adapter.lookupRefund(credentials, refundId, payment.currency);
    const verified = await this.verifyRefundCapture(payment, adapter, credentials, outcome);
    if (
      verified.refundId !== refundId ||
      !verified.providerTransactionId ||
      verified.providerTransactionId !== payment.providerTransactionId ||
      verified.currency !== payment.currency ||
      verified.amountMinor !== intent.amountMinor ||
      processedRefundIds(payment).includes(refundId) ||
      Object.values(refundIntents(payment)).some(other => other.requestId !== intent.requestId && other.providerRefundId === refundId) ||
      (!intent.providerRefundId && correlatedId !== refundId && verified.refundReference !== intent.requestId)
    ) {
      throw new PaymentError(409, 'REFUND_EVIDENCE_MISMATCH', 'Provider refund evidence does not match the request, capture, amount and currency');
    }
    return this.recordRefundOutcome(workspaceId, paymentId, intent.requestId, verified);
  }

  async recordRefundNoTransfer(workspaceId: string, paymentId: string, actorId: string, requestId: string, processorCaseReference: string) {
    const payment = await this.repo.getPayment(workspaceId, paymentId);
    if (!payment) throw new PaymentError(404, 'PAYMENT_NOT_FOUND', 'Payment not found');
    const intent = refundIntents(payment)[requestId];
    if (intent?.noTransfer?.processorCaseReference === processorCaseReference && intent.status === 'failed') {
      return this.refundResult(workspaceId, payment, intent);
    }
    const provider = payment.provider;
    if (
      !intent ||
      (intent.status !== 'unknown' && intent.status !== 'submitting') ||
      intent.providerRefundId ||
      !payment.providerTransactionId ||
      (provider !== 'paystack' && provider !== 'flutterwave')
    ) {
      throw new PaymentError(409, 'REFUND_NOT_ELIGIBLE', 'Only an unresolved submission without a processor record can be closed this way.');
    }
    const submitted = Date.parse(intent.submittedAt ?? payment.updatedAt);
    if (!Number.isFinite(submitted) || Date.now() - submitted < 30_000) {
      throw new PaymentError(409, 'REFUND_SUBMISSION_IN_PROGRESS', 'Wait for the processor submission attempt to finish before recording the outcome.');
    }
    const cfg = await this.repo.getGatewayRow(workspaceId, provider);
    const lookup = this.gateways.get(provider);
    if (!cfg?.secretKeyEnc || !lookup.findRefundByReference) {
      throw new PaymentError(409, 'REFUND_LOOKUP_UNAVAILABLE', 'Processor lookup is required before closing this refund request.');
    }
    const existing = await lookup.findRefundByReference(this.toCredentials(cfg), payment.providerTransactionId, intent.requestId, true);
    if (existing) throw new PaymentError(409, 'REFUND_EXISTS', 'The processor has a refund record. Reconcile that record instead.');
    const resolved: RefundIntent = { ...intent, status: 'failed', noTransfer: { actorId, processorCaseReference, recordedAt: new Date().toISOString() } };
    const updated = await this.repo.updateRefundState(workspaceId, payment, { metadata: refundMetadata(payment, resolved) });
    if (!updated) throw new PaymentError(409, 'PAYMENT_CONFLICT', 'The refund changed while reviewing it. Refresh the payment.');
    return this.refundResult(workspaceId, updated, resolved);
  }

  async reportPublicOfflinePayment(
    publicToken: string,
    input: {
      offlineMethodId?: string | null;
      method: PaymentMethod;
      amountMinor: number;
      paymentDate?: string;
      reference: string;
      payerName: string;
      payerEmail?: string;
      notes?: string;
      proofFileName?: string;
      proofFileMime?: string;
      proofFileDataBase64?: string;
    },
  ): Promise<{ payment: PaymentDto }> {
    const found = await this.billingStore.getInvoiceByPublicToken(publicToken);
    if (!found) throw new PaymentError(404, 'INVOICE_NOT_FOUND', 'Invoice not found');

    const { workspaceId, invoice } = found;
    if (invoice.status === 'void') throw new PaymentError(400, 'INVOICE_VOID', 'Void invoices cannot accept payments');
    if (invoice.balanceDueMinor <= 0) throw new PaymentError(400, 'INVOICE_ALREADY_PAID', 'Invoice is already paid in full');
    if (!invoice.allowedPaymentMethods.includes('offline')) {
      throw new PaymentError(400, 'OFFLINE_DISABLED', 'Offline payments are not enabled on this invoice');
    }
    if (input.amountMinor <= 0 || input.amountMinor > invoice.balanceDueMinor) {
      throw new PaymentError(400, 'INVALID_PAYMENT_AMOUNT', `Reported amount must be between 1 and ${formatMoney(invoice.balanceDueMinor, invoice.currency)}`);
    }

    await this.checkOfflineChannel(workspaceId, invoice.currency, input.method, input.offlineMethodId);
    const existingInvoiceOffline = (await this.repo.listPayments(workspaceId, { invoiceId: invoice.id })).filter(p => p.provider === 'offline');
    if (existingInvoiceOffline.length >= 5) {
      throw new PaymentError(429, 'PROOF_UPLOAD_LIMIT_REACHED', 'Maximum number of offline payment submissions (5) reached for this invoice.');
    }

    // Ensure unique reference per workspace
    const existingRef = await this.repo.findPaymentByReference(input.reference, workspaceId);
    const reference = existingRef ? `${input.reference}-${randomBytes(2).toString('hex').toUpperCase()}` : input.reference;

    let proofFileKey: string | null = null;
    let proofFileName: string | null = null;
    let proofFileMime: string | null = null;

    if (input.proofFileDataBase64) {
      const rawB64 = input.proofFileDataBase64.includes(',') ? input.proofFileDataBase64.split(',')[1]! : input.proofFileDataBase64;
      const buf = Buffer.from(rawB64, 'base64');
      if (buf.byteLength === 0) {
        throw new PaymentError(400, 'INVALID_PROOF_FILE', 'Uploaded proof file is empty');
      }
      if (buf.byteLength > MAX_PROOF_BYTES) {
        throw new PaymentError(400, 'PROOF_FILE_TOO_LARGE', 'Proof of payment file exceeds 5 MB limit');
      }
      proofFileName = sanitizeFilename(input.proofFileName || 'receipt.png');
      const normalizedMime = (input.proofFileMime || 'application/octet-stream').toLowerCase().split(';')[0]!.trim();
      const ext = path.extname(proofFileName).toLowerCase();
      if (!ALLOWED_PROOF_EXTENSIONS.has(ext) || !ALLOWED_PROOF_MIMES.has(normalizedMime)) {
        throw new PaymentError(400, 'INVALID_PROOF_FILE_TYPE', 'Payment proof must be a PNG, JPEG, WebP, GIF, or PDF file.');
      }
      const detected = await fileTypeFromBuffer(buf);
      if (detected && !ALLOWED_PROOF_MIMES.has(detected.mime)) {
        throw new PaymentError(400, 'INVALID_PROOF_FILE_TYPE', `Detected file signature "${detected.mime}" is not permitted for payment proofs.`);
      }
      const head = buf.subarray(0, 1024).toString('utf8');
      if (ACTIVE_MARKUP_RE.test(head)) {
        throw new PaymentError(400, 'INVALID_PROOF_FILE_TYPE', 'Payment proof payload contains disallowed active markup (HTML/SVG/XML).');
      }
      proofFileMime = detected?.mime ?? (normalizedMime === 'image/jpg' ? 'image/jpeg' : normalizedMime);
      const storageKey = `payment-proofs/${Date.now()}_${randomBytes(6).toString('hex')}_${proofFileName}`;
      await this.storage.putObject(storageKey, new Uint8Array(buf), proofFileMime);
      proofFileKey = storageKey;
    }

    const created = await this.repo.createPayment({
      workspaceId,
      invoiceId: invoice.id,
      customerId: invoice.customerId,
      offlineMethodId: input.offlineMethodId ?? null,
      provider: 'offline',
      method: input.method,
      status: 'pending_verification',
      amountMinor: input.amountMinor,
      currency: invoice.currency,
      reference,
      payerName: input.payerName,
      payerEmail: input.payerEmail ?? '',
      paymentDate: input.paymentDate || todayIso(),
      notes: input.notes ?? '',
      proofFileKey,
      proofFileName,
      proofFileMime,
    });

    await this.repo.logActivity(workspaceId, null, 'reported offline payment proof', 'payment', created.id, {
      invoiceId: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      amountMinor: created.amountMinor,
      currency: created.currency,
      reference: created.reference,
      hasProof: Boolean(proofFileKey),
    });

    await this.repo.notifyStaff(
      workspaceId,
      `Offline payment pending verification (${invoice.invoiceNumber})`,
      `${input.payerName} reported ${formatMoney(created.amountMinor, created.currency)} (ref: ${created.reference}). Review and approve in Payments.`,
      'payment',
      created.id,
    );

    return { payment: await this.enrichPayment(workspaceId, created) };
  }

  async approveOfflinePayment(
    workspaceId: string,
    paymentId: string,
    actorId: string,
    notes: string | undefined,
    appUrl: string,
  ): Promise<{ payment: PaymentDto; invoice: InvoiceDto }> {
    const payment = await this.repo.getPayment(workspaceId, paymentId);
    if (!payment) throw new PaymentError(404, 'PAYMENT_NOT_FOUND', 'Payment not found');
    if (payment.status !== 'pending_verification') {
      throw new PaymentError(400, 'INVALID_PAYMENT_STATE', 'Only pending verification payments can be approved');
    }

    const res = await this.settlePaymentSucceeded(workspaceId, payment, {
      actorId,
      notes,
      appUrl,
    });
    return { payment: res.payment, invoice: res.invoice };
  }

  async rejectOfflinePayment(workspaceId: string, paymentId: string, actorId: string, reason: string): Promise<{ payment: PaymentDto }> {
    const payment = await this.repo.getPayment(workspaceId, paymentId);
    if (!payment) throw new PaymentError(404, 'PAYMENT_NOT_FOUND', 'Payment not found');
    if (payment.status !== 'pending_verification') {
      throw new PaymentError(400, 'INVALID_PAYMENT_STATE', 'Only pending verification payments can be rejected');
    }

    const updated = await this.repo.updatePayment(
      workspaceId,
      payment.id,
      {
        status: 'rejected',
        rejectionReason: reason,
        verifiedById: actorId,
        verifiedAt: new Date().toISOString(),
      },
      'pending_verification',
    );
    if (!updated) throw new PaymentError(409, 'PAYMENT_CHANGED', 'The payment changed during review. Refresh its status.');

    await this.repo.logActivity(workspaceId, actorId, 'rejected offline payment proof', 'payment', payment.id, {
      invoiceId: payment.invoiceId,
      reason,
    });

    return { payment: await this.enrichPayment(workspaceId, updated) };
  }

  async correctManualPayment(ws: string, actorId: string, id: string, input: { reason: string; updatedAt: string; amountMinor?: number; notes?: string }) {
    if (!this.runPaymentBatch) throw new PaymentError(503, 'CORRECTION_UNAVAILABLE', 'Transactional payment storage is required.');
    return this.runPaymentBatch(async service => {
      const p = await service.repo.getPayment(ws, id);
      if (!p) throw new PaymentError(404, 'NOT_FOUND', 'Payment not found');
      if (!correctablePayment(p) || p.metadata.refundIntents || p.updatedAt !== input.updatedAt)
        throw new PaymentError(
          409,
          'PROTECTED_RECEIPT',
          'Refresh the receipt. Only standalone manual payments without refunds, imports, FX or withholding can be corrected.',
        );
      const amount = input.amountMinor ?? null;
      const notes = input.notes ?? p.notes;
      try {
        await service.repo.correctManual(p, amount, notes);
      } catch (error) {
        if (error instanceof PaymentMutationConflictError) throw new PaymentError(409, 'PAYMENT_CONFLICT', error.message);
        throw error;
      }
      const invoice = await service.billingStore.getInvoice(ws, p.invoiceId);
      if (
        !invoice ||
        invoice.liveTax ||
        invoice.currency !== p.currency ||
        invoice.customerId !== p.customerId ||
        ['draft', 'void', 'cancelled'].includes(invoice.status) ||
        invoice.amountPaidMinor < p.amountMinor ||
        invoice.balanceDueMinor !== invoice.totalMinor - invoice.amountPaidMinor - invoice.creditsAppliedMinor
      )
        throw new PaymentError(409, 'INVOICE_CONFLICT', 'Reconcile this invoice before correcting the receipt.');
      const delta = (amount ?? 0) - p.amountMinor;
      const verb = amount === null ? 'deleted manual payment' : 'corrected manual payment';
      const audit = {
        invoiceId: p.invoiceId,
        paymentId: id,
        receiptNumber: p.receiptNumber,
        reference: p.reference,
        currency: p.currency,
        previousMinor: p.amountMinor,
        amountMinor: amount,
        reason: input.reason,
      };
      const updated = await service.billingStore.applyInvoicePaymentDelta(ws, p.invoiceId, delta, {
        actorId,
        activityVerb: verb,
        metadata: {
          ...audit,
          correction: true,
          paymentDate: p.paymentDate,
          postingChannel: p.offlineMethodId ?? p.provider,
          cashAccount: p.method === 'cash' ? 'cash' : 'bank',
        },
      });
      await service.repo.logActivity(ws, actorId, verb, 'payment', id, audit);
      return { invoice: updated, deleted: amount === null };
    });
  }

  async recordManualPayment(
    workspaceId: string,
    actorId: string,
    input: {
      settlementRateMicros?: number;
      ledgerCurrency?: string;
      settlementOffsetMinor?: number;
      withheldMinor?: number;
      invoiceId: string;
      offlineMethodId?: string | null;
      method: PaymentMethod;
      amountMinor: number;
      paymentDate?: string;
      reference?: string;
      payerName?: string;
      payerEmail?: string;
      notes?: string;
      skipPdfRegeneration?: boolean;
      historicalImportId?: string;
    },
    appUrl: string,
  ): Promise<{ payment: PaymentDto; invoice: InvoiceDto }> {
    const invoice = await this.billingStore.getInvoice(workspaceId, input.invoiceId);
    if (!invoice) throw new PaymentError(404, 'INVOICE_NOT_FOUND', 'Invoice not found');
    if (invoice.status === 'void') throw new PaymentError(400, 'INVOICE_VOID', 'Cannot record payment on a void invoice');
    await this.checkOfflineChannel(workspaceId, invoice.currency, input.method, input.offlineMethodId);
    const rate = input.settlementRateMicros;
    if (rate !== undefined) {
      if (
        !input.ledgerCurrency ||
        input.ledgerCurrency === invoice.currency ||
        invoice.liveTax ||
        input.historicalImportId ||
        !Number.isSafeInteger(rate) ||
        rate <= 0
      )
        throw new PaymentError(400, 'INVALID_SETTLEMENT_RATE', 'Choose a foreign invoice and a positive settlement rate.');
      if (
        !z.iso.date().safeParse(input.paymentDate || todayIso()).success ||
        (input.paymentDate || todayIso()) < invoice.issueDate ||
        invoice.status === 'draft'
      )
        throw new PaymentError(400, 'INVALID_FX_DATE', 'Choose an issued invoice and a payment date on or after issue.');
      const cash = fxMinor(BigInt(input.amountMinor), BigInt(rate), invoice.currency, input.ledgerCurrency);
      if (!Number.isSafeInteger(Number(cash))) throw new PaymentError(400, 'FX_AMOUNT_RANGE', 'Converted payment is too large.');
    }
    const withheldMinor = input.withheldMinor ?? 0;
    const grossMinor = input.amountMinor + withheldMinor;
    const taxable = invoice.liveTax?.eligibleMinor && invoice.liveTax.rules.whtBps;
    let withholding: WithholdingReceipt | undefined;
    if (taxable && invoice.liveTax) {
      if (!input.reference?.trim() || input.historicalImportId || input.withheldMinor === undefined || input.method !== 'bank_transfer')
        throw new PaymentError(400, 'WITHHOLDING_REQUIRED', 'Use a manual bank transfer with a unique reference and confirmed withholding.');
      if ((input.paymentDate || todayIso()) < invoice.issueDate || !z.iso.date().safeParse(input.paymentDate || todayIso()).success)
        throw new PaymentError(400, 'TAX_DATE', 'Check the payment date against the invoice');
      const { version, whtAccountId: accountId, whtCode: code } = invoice.liveTax.rules;
      if (!Number.isSafeInteger(grossMinor) || grossMinor > invoice.balanceDueMinor || withheldMinor !== withholdingFor(invoice, grossMinor))
        throw new PaymentError(409, 'TAX_MISMATCH', 'Check the bank receipt and withholding against the current invoice balance.');
      withholding = { version, accountId, code, withheldMinor, grossMinor, paidBefore: invoice.amountPaidMinor, creditBefore: invoice.creditsAppliedMinor };
    } else if (withheldMinor) throw new PaymentError(400, 'NO_WITHHOLDING', 'This invoice has no approved payment withholding');
    const importReference = input.historicalImportId === undefined ? null : `PFX-IMPORT-PAY-${input.historicalImportId}`;
    const existingImport = importReference ? await this.repo.findPaymentByReference(importReference, workspaceId) : null;
    if (existingImport) {
      if (
        existingImport.metadata.historicalImportId !== input.historicalImportId ||
        existingImport.invoiceId !== invoice.id ||
        existingImport.amountMinor !== input.amountMinor
      ) {
        throw new PaymentError(409, 'PERFEX_PAYMENT_CONFLICT', 'An existing imported payment has different source details');
      }
      const result = await this.settlePaymentSucceeded(workspaceId, existingImport, { actorId, appUrl, skipPdfRegeneration: true });
      return { payment: result.payment, invoice: result.invoice };
    }
    if (input.amountMinor <= 0 || input.amountMinor > invoice.balanceDueMinor) {
      throw new PaymentError(400, 'INVALID_PAYMENT_AMOUNT', `Payment amount must be between 1 and ${formatMoney(invoice.balanceDueMinor, invoice.currency)}`);
    }

    const customer = await this.crmStore.getCustomerById(workspaceId, invoice.customerId);
    const rawRef = importReference ?? (input.reference?.trim() || `MAN-${invoice.invoiceNumber}-${randomBytes(3).toString('hex').toUpperCase()}`);
    const existingRef = await this.repo.findPaymentByReference(rawRef, workspaceId);
    if (existingRef && withholding) throw new PaymentError(409, 'DUPLICATE_TRANSFER', 'This bank reference has already been recorded.');
    const reference = existingRef && !importReference ? `${rawRef}-${randomBytes(2).toString('hex').toUpperCase()}` : rawRef;

    const created = await this.repo.createPayment({
      workspaceId,
      invoiceId: invoice.id,
      customerId: invoice.customerId,
      offlineMethodId: input.offlineMethodId ?? null,
      provider: 'manual',
      method: input.method,
      status: 'pending',
      amountMinor: input.amountMinor,
      currency: invoice.currency,
      reference,
      payerName: input.payerName?.trim() || customer?.companyName || 'Customer',
      payerEmail: input.payerEmail?.trim() || customer?.email || '',
      paymentDate: input.paymentDate || todayIso(),
      notes: input.notes ?? '',
      ...(rate
        ? { metadata: { settlementRateMicros: rate, settlementOffsetMinor: input.settlementOffsetMinor ?? 0, bookedRateMicros: invoice.exchangeRateMicros } }
        : {}),
      ...(withholding ? { metadata: { withholding } } : {}),
      ...(importReference
        ? { metadata: { historicalImport: true, historicalImportId: input.historicalImportId, legacyReference: input.reference ?? null } }
        : {}),
    });

    const settled = await this.settlePaymentSucceeded(workspaceId, created, {
      actorId,
      appUrl,
      skipPdfRegeneration: input.skipPdfRegeneration,
    });
    return { payment: settled.payment, invoice: settled.invoice };
  }

  async certificate(ws: string, id: string, actor: string, number: string, date: string) {
    const payment = await this.repo.getPayment(ws, id);
    const wht = payment?.metadata.withholding as WithholdingReceipt | undefined;
    if (!payment || !wht?.withheldMinor || payment.status !== 'succeeded')
      throw new PaymentError(409, 'NO_WITHHOLDING', 'Select an outstanding withholding certificate');
    if (wht.certificate || date < payment.paymentDate) throw new PaymentError(409, 'CERTIFICATE_FIXED', 'Check the certificate date or existing record.');
    const certificate = { number, date, recordedBy: actor, recordedAt: new Date().toISOString() };
    const row = await this.repo.updateRefundState(ws, payment, {
      metadata: { ...payment.metadata, refundRevision: randomUUID(), withholding: { ...wht, certificate } },
    });
    if (!row) throw new PaymentError(409, 'CERTIFICATE_CHANGED', 'Certificate number or payment already changed.');
    return { payment: await this.enrichPayment(ws, row) };
  }

  async recordLumpSumPayment(
    workspaceId: string,
    actorId: string,
    input: RecordLumpSumPaymentInput & { ledgerCurrency?: string },
    appUrl: string,
    canIssueCredit: boolean,
  ): Promise<LumpSumPaymentResultDto> {
    if (!this.runPaymentBatch) throw new PaymentError(503, 'PAYMENT_BATCH_UNAVAILABLE', 'Transactional batch payment storage is unavailable.');
    return this.runPaymentBatch(service => service.settleLumpSumPayment(workspaceId, actorId, input, appUrl, canIssueCredit));
  }

  private async settleLumpSumPayment(
    workspaceId: string,
    actorId: string,
    input: RecordLumpSumPaymentInput & { ledgerCurrency?: string },
    appUrl: string,
    canIssueCredit: boolean,
  ): Promise<LumpSumPaymentResultDto> {
    const customer = await this.crmStore.getCustomerById(workspaceId, input.customerId);
    if (!customer) throw new PaymentError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');

    const currency = input.currency.toUpperCase();
    await this.checkOfflineChannel(workspaceId, currency, input.method, input.offlineMethodId);
    if (
      input.settlementRateMicros &&
      (!input.ledgerCurrency ||
        input.ledgerCurrency === currency ||
        !Number.isSafeInteger(Number(fxMinor(BigInt(input.totalAmountMinor), BigInt(input.settlementRateMicros), currency, input.ledgerCurrency))))
    )
      throw new PaymentError(400, 'INVALID_SETTLEMENT_RATE', 'Check the foreign currency, total and settlement rate.');
    const customerInvoices = await this.billingStore.listInvoices(workspaceId, { customerId: input.customerId });
    const invoiceMap = new Map(customerInvoices.map(inv => [inv.id, inv]));

    let targetAllocations: Array<{ invoiceId: string; amountMinor: number }> = [];
    if (input.allocations && input.allocations.length > 0) {
      const merged = new Map<string, number>();
      for (const a of input.allocations) {
        merged.set(a.invoiceId, (merged.get(a.invoiceId) ?? 0) + a.amountMinor);
      }
      targetAllocations = Array.from(merged.entries()).map(([invoiceId, amountMinor]) => ({ invoiceId, amountMinor }));
    } else if (input.autoAllocateFifo) {
      let remaining = input.totalAmountMinor;
      const openSorted = customerInvoices
        .filter(inv => !['draft', 'void', 'cancelled'].includes(inv.status) && inv.balanceDueMinor > 0 && inv.currency.toUpperCase() === currency)
        .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.createdAt.localeCompare(b.createdAt));
      for (const inv of openSorted) {
        if (remaining <= 0) break;
        const applyAmt = Math.min(remaining, inv.balanceDueMinor);
        if (applyAmt > 0) {
          targetAllocations.push({ invoiceId: inv.id, amountMinor: applyAmt });
          remaining -= applyAmt;
        }
      }
    }

    for (const alloc of targetAllocations) {
      const inv = invoiceMap.get(alloc.invoiceId);
      if (!inv) throw new PaymentError(404, 'INVOICE_NOT_FOUND', `Invoice ${alloc.invoiceId} not found for this customer`);
      if (inv.liveTax?.eligibleMinor && inv.liveTax.rules.whtBps)
        throw new PaymentError(409, 'WITHHOLDING_REQUIRED', 'Settle withholding invoices individually');
      if (['draft', 'void', 'cancelled'].includes(inv.status)) {
        throw new PaymentError(400, 'INVOICE_NOT_PAYABLE', `Invoice ${inv.invoiceNumber} is not open for payment.`);
      }
      if (inv.currency.toUpperCase() !== currency) {
        throw new PaymentError(400, 'CURRENCY_MISMATCH', `Invoice ${inv.invoiceNumber} is billed in ${inv.currency}, expected ${currency}`);
      }
      if (alloc.amountMinor <= 0 || alloc.amountMinor > inv.balanceDueMinor) {
        throw new PaymentError(
          400,
          'INVALID_PAYMENT_AMOUNT',
          `Allocation for ${inv.invoiceNumber} exceeds balance due (${formatMoney(inv.balanceDueMinor, currency)})`,
        );
      }
    }

    const totalAllocatedMinor = targetAllocations.reduce((s, a) => s + a.amountMinor, 0);
    if (totalAllocatedMinor > input.totalAmountMinor) {
      throw new PaymentError(400, 'ALLOCATION_EXCEEDS_TOTAL', 'Allocated invoice amounts exceed total payment received');
    }
    const excessMinor = input.totalAmountMinor - totalAllocatedMinor;
    if (excessMinor > 0 && !input.createCreditForOverpayment) {
      throw new PaymentError(
        400,
        'UNALLOCATED_EXCESS',
        `Total amount exceeds allocated invoices by ${formatMoney(excessMinor, currency)}. Enable overpayment credit or allocate the remaining amount.`,
      );
    }
    if (excessMinor > 0 && !canIssueCredit) {
      throw new PaymentError(403, 'CREDIT_NOTE_PERMISSION_REQUIRED', 'credit_notes:write is required to issue credit for an overpayment.');
    }

    if (!excessMinor && financeCommand.getStore()?.expectedId) throw new FinanceConflict('The credit amount changed. Review the allocation.');
    const batchId = `LUMP-${randomBytes(4).toString('hex').toUpperCase()}`;
    const baseRef = input.reference?.trim() || batchId;
    const settledPayments: PaymentDto[] = [];
    const updatedInvoices: InvoiceDto[] = [];

    const overpaymentCreditNote =
      excessMinor > 0
        ? await this.billingStore.createCreditNote(workspaceId, actorId, {
            customerId: input.customerId,
            exchangeRateMicros: input.settlementRateMicros,
            overpayment: { input, allocations: targetAllocations.map(a => ({ ...a, version: invoiceMap.get(a.invoiceId)!.pdfVersion })) },
            fundingAccount: input.method === 'cash' ? 'cash' : 'bank',
            currency,
            issueDate: input.paymentDate || todayIso(),
            reason: `Overpayment credit from lump-sum payment ${baseRef}`,
            notes: input.notes?.trim() ? `${input.notes.trim()} (Batch ${batchId})` : `Unallocated payment excess (${batchId})`,
            status: 'open',
            items: [
              {
                itemType: 'item',
                name: `Account Overpayment Credit (${baseRef})`,
                description: `Excess payment recorded on ${input.paymentDate || todayIso()}`,
                quantity: 1,
                unit: 'credit',
                unitPriceMinor: excessMinor,
                discountBps: 0,
                taxRateIds: [],
              },
            ],
          })
        : null;

    // Allocate rounded increments of one receipt. Refunds use the same interval.
    let settlementOffsetMinor = excessMinor;
    for (let i = 0; i < targetAllocations.length; i++) {
      const alloc = targetAllocations[i]!;
      const refSuffix = targetAllocations.length > 1 ? `${baseRef}-${i + 1}` : baseRef;
      const notePrefix = `[Batch ${batchId}]`;
      const combinedNotes = input.notes?.trim() ? `${notePrefix} ${input.notes.trim()}` : notePrefix;
      const res = await this.recordManualPayment(
        workspaceId,
        actorId,
        {
          invoiceId: alloc.invoiceId,
          settlementOffsetMinor,
          settlementRateMicros: input.settlementRateMicros,
          ledgerCurrency: input.ledgerCurrency,
          offlineMethodId: input.offlineMethodId ?? null,
          method: input.method,
          amountMinor: alloc.amountMinor,
          paymentDate: input.paymentDate,
          reference: refSuffix,
          payerName: input.payerName || customer.companyName,
          payerEmail: input.payerEmail || customer.email,
          notes: combinedNotes,
          skipPdfRegeneration: true,
        },
        appUrl,
      );
      settlementOffsetMinor += alloc.amountMinor;
      settledPayments.push(res.payment);
      updatedInvoices.push(res.invoice);
    }

    return {
      batchId,
      payments: settledPayments,
      invoices: updatedInvoices,
      overpaymentCreditNote,
      totalAllocatedMinor,
      excessMinor,
    };
  }

  // --- Ledger Queries, Proof Download & Receipt Rendering ---

  // Only the allocated principal and dated reversals belong on customer accounts.
  // Never serialize processor evidence, staff notes or proof storage references.
  async listCustomerPayments(workspaceId: string, customerId: string, invoices: InvoiceDto[]): Promise<CustomerPaymentDto[]> {
    const visible = new Map(invoices.filter(i => i.customerId === customerId && i.status !== 'draft').map(i => [i.id, i]));
    const payments = await this.repo.listPayments(workspaceId, { customerId });
    const result: CustomerPaymentDto[] = [];
    for (const p of payments) {
      const invoice = visible.get(p.invoiceId);
      if (!invoice || invoice.currency !== p.currency) continue;
      const applied = ['succeeded', 'partially_refunded', 'refunded'].includes(p.status) && p.metadata.unappliedCapture !== true;
      const withholding = p.metadata.withholding as WithholdingReceipt | undefined;
      const refunds: CustomerPaymentDto['refunds'] = [];
      let remaining = p.refundedMinor;
      for (const intent of Object.values(refundIntents(p))) {
        if (intent.status !== 'processed' || !(intent.amountMinor > 0 && intent.amountMinor <= remaining)) continue;
        const date = intent.effectiveAt ?? intent.confirmedAt ?? intent.submittedAt;
        if (!date) continue;
        refunds.push({ date: date.slice(0, 10), amountMinor: intent.amountMinor });
        remaining -= intent.amountMinor;
      }
      // Older imports may only have the aggregate refund and last refund date.
      if (remaining > 0) refunds.push({ date: (p.refundedAt ?? p.paymentDate).slice(0, 10), amountMinor: remaining });
      result.push({
        id: p.id,
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        receiptNumber: applied ? p.receiptNumber : null,
        reference: p.reference,
        method: p.method,
        provider: p.provider,
        status: p.status,
        currency: p.currency,
        amountMinor: p.amountMinor,
        refundedMinor: p.refundedMinor,
        paymentDate: p.paymentDate,
        applied,
        withheldMinor: withholding?.withheldMinor ?? 0,
        withholdingCode: withholding?.code,
        refunds,
      });
    }
    return result;
  }

  async listPayments(workspaceId: string, filters?: { invoiceId?: string; customerId?: string; status?: string; provider?: string }): Promise<PaymentDto[]> {
    const rows = await this.repo.listPayments(workspaceId, filters);
    return this.enrichPayments(workspaceId, rows);
  }

  async getPayment(workspaceId: string, paymentId: string): Promise<PaymentDto | null> {
    const row = await this.repo.getPayment(workspaceId, paymentId);
    return row ? this.enrichPayment(workspaceId, row) : null;
  }

  async getPaymentProofFile(workspaceId: string, paymentId: string): Promise<{ bytes: Uint8Array; filename: string; mime: string } | null> {
    const row = await this.repo.getPayment(workspaceId, paymentId);
    if (!row || !row.proofFileKey) return null;
    const lookupKey = row.proofFileKey.includes('/') ? row.proofFileKey : `payment-proofs/${path.basename(row.proofFileKey)}`;
    const bytes = await this.storage.getObject(lookupKey);
    if (!bytes) return null;
    return {
      bytes,
      filename: row.proofFileName || path.basename(row.proofFileKey),
      mime: row.proofFileMime || 'application/octet-stream',
    };
  }

  async getReceiptRenderEnvelope(
    workspaceId: string,
    paymentId: string,
    appUrl: string,
    visibility: 'private' | 'public' = 'private',
  ): Promise<ReceiptRenderEnvelope | null> {
    const row = await this.repo.getPayment(workspaceId, paymentId);
    if (!row || !row.receiptNumber || !['succeeded', 'partially_refunded', 'refunded'].includes(row.status)) {
      return null;
    }

    const invEnvelope = await this.billingStore.getPrivateDocumentRenderEnvelope(workspaceId, 'invoice', row.invoiceId, appUrl);
    if (!invEnvelope) return null;

    const invoice = await this.billingStore.getInvoice(workspaceId, row.invoiceId);
    if (!invoice) return null;

    return {
      workspaceId,
      paymentId: row.id,
      receiptNumber: row.receiptNumber,
      versionKey: `${row.updatedAt}_${visibility}_${row.status}_${row.refundedMinor}_${invoice.balanceDueMinor}`,
      templateKey: invEnvelope.templateKey,
      paperSize: invEnvelope.paperSize,
      renderInput: {
        templateKey: invEnvelope.templateKey,
        paperSize: invEnvelope.paperSize,
        receiptNumber: row.receiptNumber,
        invoiceNumber: invoice.invoiceNumber,
        status: row.status,
        paymentDate: row.paymentDate,
        currency: row.currency,
        amountMinor: row.amountMinor,
        withheldMinor: (row.metadata.withholding as WithholdingReceipt | undefined)?.withheldMinor,
        refundedMinor: row.refundedMinor,
        invoiceTotalMinor: invoice.totalMinor,
        invoiceBalanceDueMinor: invoice.balanceDueMinor,
        provider: row.provider,
        method: row.method,
        reference: row.reference,
        providerTransactionId: row.providerTransactionId,
        payerName: row.payerName,
        payerEmail: row.payerEmail,
        notes: visibility === 'private' ? row.notes : '',
        publicUrl: `${appUrl.replace(/\/$/, '')}/p/invoice/${invoice.publicToken}`,
        workspace: invEnvelope.renderInput.workspace,
        customer: invEnvelope.renderInput.customer,
      },
    };
  }

  async getPublicReceiptRenderEnvelope(invoiceToken: string, paymentId: string, appUrl: string): Promise<ReceiptRenderEnvelope | null> {
    const found = await this.billingStore.getInvoiceByPublicToken(invoiceToken);
    if (!found) return null;
    const row = await this.repo.getPayment(found.workspaceId, paymentId);
    if (!row || row.invoiceId !== found.invoice.id) return null;
    return this.getReceiptRenderEnvelope(found.workspaceId, paymentId, appUrl, 'public');
  }

  async getPublicReceiptPayload(invoiceToken: string, paymentId: string, appUrl: string) {
    const found = await this.billingStore.getInvoiceByPublicToken(invoiceToken);
    if (!found) return null;
    const row = await this.repo.getPayment(found.workspaceId, paymentId);
    if (!row || row.invoiceId !== found.invoice.id) return null;
    const envp = await this.getReceiptRenderEnvelope(found.workspaceId, paymentId, appUrl, 'public');
    if (!envp) return null;
    const base = appUrl.replace(/\/$/, '');
    return {
      payment: {
        id: row.id,
        receiptNumber: row.receiptNumber,
        provider: row.provider,
        method: row.method,
        status: row.status,
        amountMinor: row.amountMinor,
        withheldMinor: envp.renderInput.withheldMinor,
        refundedMinor: row.refundedMinor,
        currency: row.currency,
        reference: row.reference,
        paymentDate: row.paymentDate,
        payerName: row.payerName,
        payerEmail: row.payerEmail,
        providerTransactionId: row.providerTransactionId,
        notes: '',
        proofFileName: row.proofFileName,
        rejectionReason: row.rejectionReason,
        receiptPdfUrl: `${base}/api/v1/public/invoice/${invoiceToken}/payments/${row.id}/receipt/pdf`,
        receiptHtmlUrl: `${base}/api/v1/public/invoice/${invoiceToken}/payments/${row.id}/receipt/html`,
        publicReceiptUrl: `${base}/p/receipt/${invoiceToken}/${row.id}`,
        createdAt: row.createdAt,
      },
      invoice: {
        id: found.invoice.id,
        invoiceNumber: found.invoice.invoiceNumber,
        publicToken: invoiceToken,
        status: found.invoice.status,
        issueDate: found.invoice.issueDate,
        dueDate: found.invoice.dueDate,
        currency: found.invoice.currency,
        totalMinor: found.invoice.totalMinor,
        amountPaidMinor: found.invoice.amountPaidMinor,
        balanceDueMinor: found.invoice.balanceDueMinor,
      },
      workspace: {
        name: envp.renderInput.workspace.name,
        brandColor: envp.renderInput.workspace.brandColor,
        logoUrl: envp.renderInput.workspace.logoUrl ?? null,
        companyAddress: envp.renderInput.workspace.companyAddress ?? '',
        taxId: envp.renderInput.workspace.taxId ?? '',
        footerText: envp.renderInput.workspace.footerText ?? '',
      },
      customer: {
        companyName: envp.renderInput.customer.companyName,
        email: envp.renderInput.customer.email ?? '',
        phone: envp.renderInput.customer.phone ?? '',
        taxId: envp.renderInput.customer.taxId ?? '',
        billingAddress: envp.renderInput.customer.billingAddress ?? {},
      },
      invoiceUrl: `${base}/p/invoice/${invoiceToken}`,
      pdfUrl: `${base}/api/v1/public/invoice/${invoiceToken}/payments/${row.id}/receipt/pdf`,
      htmlUrl: `${base}/api/v1/public/invoice/${invoiceToken}/payments/${row.id}/receipt/html`,
    };
  }

  async listActivities(workspaceId: string, entityId?: string): Promise<PaymentActivityEntry[]> {
    return this.repo.listActivities(workspaceId, entityId);
  }

  async listNotifications(workspaceId: string): Promise<PaymentNotificationEntry[]> {
    return this.repo.listNotifications(workspaceId);
  }
}

export { PaymentGatewayError };
export type { CreateOfflineMethodInput, OfflineMethodType };

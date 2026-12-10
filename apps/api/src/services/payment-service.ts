import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileTypeFromBuffer } from 'file-type';
import {
  DEFAULT_GATEWAY_CURRENCIES,
  PAYMENT_PROVIDERS,
  formatMoney,
  type InvoiceDto,
  type LumpSumPaymentResultDto,
  type OfflineMethodType,
  type OfflinePaymentMethodDto,
  type OnlinePaymentInitResultDto,
  type PaymentDto,
  type PaymentGatewayConfigDto,
  type PaymentMethod,
  type PaymentMode,
  type PaymentProvider,
  type PublicInvoicePaymentOptionsDto,
  type PublicPaymentSummaryDto,
  type RecordLumpSumPaymentInput,
} from '@crm-studio/shared';
import type { Env } from '../config/env.js';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import type { BillingStore } from './billing-store.js';
import { todayIso } from './billing-helpers.js';
import type { CrmStore } from './crm-store.js';
import { PaymentGatewayError, PaymentGatewayRegistry, maskSecretValue, type GatewayCredentials } from './payment-gateways.js';
import type {
  CreateOfflineMethodInput,
  PaymentActivityEntry,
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
  ) {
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
      feeMinor: row.feeMinor,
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
      metadata: row.metadata,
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
      feeMinor: row.feeMinor,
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
      metadata: row.metadata,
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
    const nextPublicKey = input.publicKey !== undefined && input.publicKey !== '' ? input.publicKey : (existing?.publicKey ?? '');
    const nextSecretEnc =
      input.secretKey !== undefined && input.secretKey !== '' ? encryptSecret(input.secretKey, this.env.ENCRYPTION_KEY) : (existing?.secretKeyEnc ?? null);
    const nextWebhookEnc =
      input.webhookSecret !== undefined && input.webhookSecret !== ''
        ? encryptSecret(input.webhookSecret, this.env.ENCRYPTION_KEY)
        : (existing?.webhookSecretEnc ?? null);
    const nextEncryptionEnc =
      input.encryptionKey !== undefined && input.encryptionKey !== ''
        ? encryptSecret(input.encryptionKey, this.env.ENCRYPTION_KEY)
        : (existing?.encryptionKeyEnc ?? null);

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
    return this.repo.updateOfflineMethod(workspaceId, id, patch);
  }

  async deleteOfflineMethod(workspaceId: string, id: string): Promise<boolean> {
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
      webhookEventId?: string | null;
      actorId?: string | null;
      notes?: string;
      appUrl: string;
      skipPdfRegeneration?: boolean;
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

  private async executePaymentSettlement(
    workspaceId: string,
    payment: StoredPayment,
    opts: {
      providerTransactionId?: string | null;
      feeMinor?: number;
      webhookEventId?: string | null;
      actorId?: string | null;
      notes?: string;
      appUrl: string;
      skipPdfRegeneration?: boolean;
    },
  ): Promise<{ payment: PaymentDto; invoice: InvoiceDto; alreadySettled: boolean }> {

    const invoice = await this.billingStore.getInvoice(workspaceId, payment.invoiceId);
    if (!invoice) throw new PaymentError(404, 'INVOICE_NOT_FOUND', 'Invoice not found');
    const customer = await this.crmStore.getCustomerById(workspaceId, payment.customerId);

    const receiptNumber =
      payment.receiptNumber ||
      (await this.billingStore.allocateDocumentNumber(workspaceId, 'payment_receipt', {
        clientCode: customer?.code || customer?.companyName.slice(0, 4) || 'CUST',
      }));

    const nowIso = new Date().toISOString();
    const updatedRow = await this.repo.updatePayment(workspaceId, payment.id, {
      receiptNumber,
      status: 'succeeded',
      providerTransactionId: opts.providerTransactionId ?? payment.providerTransactionId,
      feeMinor: opts.feeMinor ?? payment.feeMinor,
      webhookEventId: opts.webhookEventId ?? payment.webhookEventId,
      verifiedById: opts.actorId ?? payment.verifiedById,
      verifiedAt: nowIso,
      ...(opts.notes ? { notes: payment.notes ? `${payment.notes}\n${opts.notes}` : opts.notes } : {}),
    });
    if (!updatedRow) throw new PaymentError(500, 'PAYMENT_UPDATE_FAILED', 'Unable to update payment');

    const updatedInvoice = await this.billingStore.applyInvoicePaymentDelta(workspaceId, payment.invoiceId, payment.amountMinor, {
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
    });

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
  ): Promise<OnlinePaymentInitResultDto> {
    const found = await this.billingStore.getInvoiceByPublicToken(publicToken);
    if (!found) throw new PaymentError(404, 'INVOICE_NOT_FOUND', 'Invoice not found');

    const { workspaceId, invoice } = found;
    if (invoice.status === 'void') throw new PaymentError(400, 'INVOICE_VOID', 'Void invoices cannot be paid');
    if (invoice.balanceDueMinor <= 0) throw new PaymentError(400, 'INVOICE_ALREADY_PAID', 'Invoice has no remaining balance due');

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
    const callbackUrl = input.callbackUrl || `${base}/p/invoice/${publicToken}?payment_provider=${input.provider}&payment_ref=${encodeURIComponent(reference)}`;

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
        publicToken,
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
        mode: gwRow.mode,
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

  async verifyPublicOnlinePayment(
    publicToken: string,
    input: { provider: PaymentProvider; reference: string; transactionId?: string },
    appUrl: string,
  ): Promise<{ payment: PaymentDto; invoice: InvoiceDto }> {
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

    if (verified.currency !== payment.currency) {
      throw new PaymentError(400, 'CURRENCY_MISMATCH', `Verified currency ${verified.currency} does not match invoice currency ${payment.currency}`);
    }

    if (verified.status === 'succeeded') {
      if (verified.amountMinor < payment.amountMinor) {
        throw new PaymentError(400, 'AMOUNT_MISMATCH', 'Verified transaction amount is less than expected payment amount');
      }
      const res = await this.settlePaymentSucceeded(workspaceId, payment, {
        providerTransactionId: verified.providerTransactionId,
        feeMinor: verified.feeMinor,
        appUrl,
      });
      return { payment: res.payment, invoice: res.invoice };
    }

    if (verified.status === 'failed') {
      const failedRow = await this.repo.updatePayment(workspaceId, payment.id, {
        status: 'failed',
        providerTransactionId: verified.providerTransactionId,
      });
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
  ): Promise<{ handled: boolean; duplicate: boolean; eventType: string; paymentId?: string; invoiceId?: string }> {
    const adapter = this.gateways.get(provider);
    const configs = await this.repo.listAllGatewayRowsByProvider(provider);

    let matchedWorkspaceId: string | null = null;
    let verifiedEvent: Awaited<ReturnType<typeof adapter.verifyWebhook>> | null = null;

    for (const cfg of configs) {
      if (!cfg.secretKeyEnc && !cfg.webhookSecretEnc) continue;
      const ev = await adapter.verifyWebhook(this.toCredentials(cfg), { rawBody, headers });
      if (ev.valid) {
        matchedWorkspaceId = cfg.workspaceId;
        verifiedEvent = ev;
        break;
      }
    }

    if (!matchedWorkspaceId || !verifiedEvent || !verifiedEvent.valid) {
      throw new PaymentError(401, 'INVALID_WEBHOOK_SIGNATURE', `Invalid ${provider} webhook signature`);
    }

    // Strict idempotent deduplication via webhook_event_id
    if (await this.repo.hasWebhookEvent(provider, verifiedEvent.webhookEventId)) {
      return { handled: true, duplicate: true, eventType: verifiedEvent.rawEventType };
    }

    if (verifiedEvent.eventType === 'payment.succeeded') {
      let payment = verifiedEvent.reference ? await this.repo.findPaymentByReference(verifiedEvent.reference, matchedWorkspaceId) : null;

      // Support inline/external checkouts that passed invoiceId in gateway metadata without prior /initialize
      if (!payment) {
        const rawData = (verifiedEvent.rawPayload.data ?? {}) as Record<string, unknown>;
        const meta = (rawData.metadata ?? rawData.meta ?? {}) as Record<string, unknown>;
        const metaInvoiceId = typeof meta.invoiceId === 'string' ? meta.invoiceId : null;
        if (metaInvoiceId) {
          const inv = await this.billingStore.getInvoice(matchedWorkspaceId, metaInvoiceId);
          if (inv && verifiedEvent.amountMinor && verifiedEvent.amountMinor > 0) {
            payment = await this.repo.createPayment({
              workspaceId: matchedWorkspaceId,
              invoiceId: inv.id,
              customerId: inv.customerId,
              provider,
              method: provider,
              status: 'pending',
              amountMinor: Math.min(verifiedEvent.amountMinor, inv.balanceDueMinor || verifiedEvent.amountMinor),
              currency: verifiedEvent.currency || inv.currency,
              reference: verifiedEvent.reference || `${provider.toUpperCase()}-${Date.now()}`,
              providerTransactionId: verifiedEvent.providerTransactionId ?? null,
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

      const settled = await this.settlePaymentSucceeded(matchedWorkspaceId, payment, {
        providerTransactionId: verifiedEvent.providerTransactionId,
        feeMinor: verifiedEvent.feeMinor,
        webhookEventId: verifiedEvent.webhookEventId,
        appUrl,
      });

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
      };
    }

    if (verifiedEvent.eventType === 'payment.failed') {
      const payment = verifiedEvent.reference ? await this.repo.findPaymentByReference(verifiedEvent.reference, matchedWorkspaceId) : null;
      if (payment && payment.status === 'pending') {
        await this.repo.updatePayment(matchedWorkspaceId, payment.id, {
          status: 'failed',
          providerTransactionId: verifiedEvent.providerTransactionId ?? payment.providerTransactionId,
          webhookEventId: verifiedEvent.webhookEventId,
        });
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

    if (verifiedEvent.eventType === 'refund.processed') {
      const payment =
        (verifiedEvent.reference ? await this.repo.findPaymentByReference(verifiedEvent.reference, matchedWorkspaceId) : null) ??
        (verifiedEvent.providerTransactionId
          ? await this.repo.findPaymentByProviderTxId(provider, verifiedEvent.providerTransactionId, matchedWorkspaceId)
          : null);

      if (payment && ['succeeded', 'partially_refunded'].includes(payment.status)) {
        // Deduplicate against refunds already applied synchronously via POST /payments/:id/refund
        const processedRefundIds = Array.isArray(payment.metadata?.processedRefundIds)
          ? (payment.metadata.processedRefundIds as string[])
          : payment.metadata?.gatewayRefundId
            ? [String(payment.metadata.gatewayRefundId)]
            : [];
        const incomingRefundId = verifiedEvent.refundId || verifiedEvent.webhookEventId;
        const alreadyApplied = Boolean(incomingRefundId && processedRefundIds.includes(incomingRefundId));

        if (!alreadyApplied) {
          const remaining = Math.max(0, payment.amountMinor - payment.refundedMinor);
          const refundAmt = Math.min(remaining, verifiedEvent.amountMinor ?? remaining);
          if (refundAmt > 0) {
            const nextRefunded = payment.refundedMinor + refundAmt;
            const nextStatus = nextRefunded >= payment.amountMinor ? 'refunded' : 'partially_refunded';
            await this.repo.updatePayment(matchedWorkspaceId, payment.id, {
              refundedMinor: nextRefunded,
              status: nextStatus,
              refundedAt: new Date().toISOString(),
              metadata: {
                ...payment.metadata,
                processedRefundIds: [...processedRefundIds, incomingRefundId],
              },
            });
            await this.billingStore.applyInvoicePaymentDelta(matchedWorkspaceId, payment.invoiceId, -refundAmt, {
              activityVerb: `refund processed via ${provider}`,
              metadata: { paymentId: payment.id, refundAmountMinor: refundAmt, webhookEventId: verifiedEvent.webhookEventId },
            });
            await this.repo.logActivity(matchedWorkspaceId, null, `payment refunded via ${provider} webhook`, 'payment', payment.id, {
              refundAmountMinor: refundAmt,
              status: nextStatus,
            });
          }
        }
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

      return {
        handled: true,
        duplicate: false,
        eventType: verifiedEvent.rawEventType,
        paymentId: payment?.id,
        invoiceId: payment?.invoiceId,
      };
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

  async refundPayment(
    workspaceId: string,
    paymentId: string,
    actorId: string,
    input: { amountMinor?: number; reason?: string },
    appUrl: string,
  ): Promise<{ payment: PaymentDto; invoice: InvoiceDto }> {
    const payment = await this.repo.getPayment(workspaceId, paymentId);
    if (!payment) throw new PaymentError(404, 'PAYMENT_NOT_FOUND', 'Payment not found');
    if (!['succeeded', 'partially_refunded'].includes(payment.status)) {
      throw new PaymentError(400, 'PAYMENT_NOT_REFUNDABLE', 'Only settled payments can be refunded');
    }

    const remaining = payment.amountMinor - payment.refundedMinor;
    if (remaining <= 0) throw new PaymentError(400, 'ALREADY_FULLY_REFUNDED', 'Payment has already been fully refunded');

    const refundAmount = input.amountMinor ?? remaining;
    if (refundAmount <= 0 || refundAmount > remaining) {
      throw new PaymentError(400, 'INVALID_REFUND_AMOUNT', `Refund amount must be between 1 and ${formatMoney(remaining, payment.currency)}`);
    }

    let gatewayRefundId: string | null = null;
    if (payment.provider === 'paystack' || payment.provider === 'flutterwave') {
      const gwRow = await this.repo.getGatewayRow(workspaceId, payment.provider);
      if (!gwRow || !gwRow.secretKeyEnc) {
        throw new PaymentError(400, 'GATEWAY_NOT_CONFIGURED', `${DEFAULT_DISPLAY_NAMES[payment.provider]} secret key not configured`);
      }
      const adapter = this.gateways.get(payment.provider);
      const res = await adapter.refund(this.toCredentials(gwRow), {
        providerTransactionId: payment.providerTransactionId || payment.reference,
        reference: payment.reference,
        amountMinor: refundAmount,
        currency: payment.currency,
        reason: input.reason,
      });
      if (res.status === 'failed') {
        throw new PaymentError(502, 'GATEWAY_REFUND_FAILED', 'Payment gateway rejected the refund request');
      }
      gatewayRefundId = res.refundId;
    }

    const existingRefundIds = Array.isArray(payment.metadata?.processedRefundIds)
      ? (payment.metadata.processedRefundIds as string[])
      : payment.metadata?.gatewayRefundId
        ? [String(payment.metadata.gatewayRefundId)]
        : [];
    const nextProcessedRefundIds = gatewayRefundId ? [...new Set([...existingRefundIds, gatewayRefundId])] : existingRefundIds;

    const nextRefunded = payment.refundedMinor + refundAmount;
    const nextStatus = nextRefunded >= payment.amountMinor ? 'refunded' : 'partially_refunded';
    const updatedRow = await this.repo.updatePayment(workspaceId, payment.id, {
      refundedMinor: nextRefunded,
      status: nextStatus,
      refundedAt: new Date().toISOString(),
      metadata: {
        ...payment.metadata,
        lastRefundReason: input.reason || '',
        ...(gatewayRefundId ? { gatewayRefundId } : {}),
        processedRefundIds: nextProcessedRefundIds,
      },
    });

    const updatedInvoice = await this.billingStore.applyInvoicePaymentDelta(workspaceId, payment.invoiceId, -refundAmount, {
      actorId,
      activityVerb: `refunded payment (${payment.provider})`,
      metadata: { paymentId: payment.id, refundAmountMinor: refundAmount, reason: input.reason || '' },
    });

    await this.repo.logActivity(workspaceId, actorId, `refunded payment (${payment.provider})`, 'payment', payment.id, {
      invoiceId: payment.invoiceId,
      refundAmountMinor: refundAmount,
      gatewayRefundId,
    });

    if (this.pdfService && updatedRow) {
      try {
        const recEnv = await this.getReceiptRenderEnvelope(workspaceId, updatedRow.id, appUrl);
        if (recEnv) await this.pdfService.renderReceiptPdf(recEnv);
      } catch {
        /* best-effort cache refresh */
      }
    }

    return {
      payment: await this.enrichPayment(workspaceId, updatedRow ?? payment),
      invoice: updatedInvoice,
    };
  }

  // --- 4.4 Offline Payments & Proof-of-Payment Verification ---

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

    const updated = await this.repo.updatePayment(workspaceId, payment.id, {
      status: 'rejected',
      rejectionReason: reason,
      verifiedById: actorId,
      verifiedAt: new Date().toISOString(),
    });

    await this.repo.logActivity(workspaceId, actorId, 'rejected offline payment proof', 'payment', payment.id, {
      invoiceId: payment.invoiceId,
      reason,
    });

    return { payment: await this.enrichPayment(workspaceId, updated ?? payment) };
  }

  async recordManualPayment(
    workspaceId: string,
    actorId: string,
    input: {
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
    },
    appUrl: string,
  ): Promise<{ payment: PaymentDto; invoice: InvoiceDto }> {
    const invoice = await this.billingStore.getInvoice(workspaceId, input.invoiceId);
    if (!invoice) throw new PaymentError(404, 'INVOICE_NOT_FOUND', 'Invoice not found');
    if (invoice.status === 'void') throw new PaymentError(400, 'INVOICE_VOID', 'Cannot record payment on a void invoice');
    if (input.amountMinor <= 0 || input.amountMinor > invoice.balanceDueMinor) {
      throw new PaymentError(400, 'INVALID_PAYMENT_AMOUNT', `Payment amount must be between 1 and ${formatMoney(invoice.balanceDueMinor, invoice.currency)}`);
    }

    const customer = await this.crmStore.getCustomerById(workspaceId, invoice.customerId);
    const rawRef = input.reference?.trim() || `MAN-${invoice.invoiceNumber}-${randomBytes(3).toString('hex').toUpperCase()}`;
    const existingRef = await this.repo.findPaymentByReference(rawRef, workspaceId);
    const reference = existingRef ? `${rawRef}-${randomBytes(2).toString('hex').toUpperCase()}` : rawRef;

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
    });

    const settled = await this.settlePaymentSucceeded(workspaceId, created, {
      actorId,
      appUrl,
      skipPdfRegeneration: input.skipPdfRegeneration,
    });
    return { payment: settled.payment, invoice: settled.invoice };
  }

  async recordLumpSumPayment(
    workspaceId: string,
    actorId: string,
    input: RecordLumpSumPaymentInput,
    appUrl: string,
  ): Promise<LumpSumPaymentResultDto> {
    const customer = await this.crmStore.getCustomerById(workspaceId, input.customerId);
    if (!customer) throw new PaymentError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');

    const currency = input.currency.toUpperCase();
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
        .filter(inv => inv.status !== 'void' && inv.balanceDueMinor > 0 && inv.currency.toUpperCase() === currency)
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
      if (inv.status === 'void') throw new PaymentError(400, 'INVOICE_VOID', `Cannot pay void invoice ${inv.invoiceNumber}`);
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

    const batchId = `LUMP-${randomBytes(4).toString('hex').toUpperCase()}`;
    const baseRef = input.reference?.trim() || batchId;
    const settledPayments: PaymentDto[] = [];
    const updatedInvoices: InvoiceDto[] = [];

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
          offlineMethodId: input.offlineMethodId ?? null,
          method: input.method,
          amountMinor: alloc.amountMinor,
          paymentDate: input.paymentDate,
          reference: refSuffix,
          payerName: input.payerName || customer.companyName,
          payerEmail: input.payerEmail || customer.email,
          notes: combinedNotes,
        },
        appUrl,
      );
      settledPayments.push(res.payment);
      updatedInvoices.push(res.invoice);
    }

    const overpaymentCreditNote =
      excessMinor > 0
        ? await this.billingStore.createCreditNote(workspaceId, actorId, {
            customerId: input.customerId,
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

  async getReceiptRenderEnvelope(workspaceId: string, paymentId: string, appUrl: string): Promise<ReceiptRenderEnvelope | null> {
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
      versionKey: `${row.status}_${row.refundedMinor}_${invoice.balanceDueMinor}`,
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
        refundedMinor: row.refundedMinor,
        invoiceTotalMinor: invoice.totalMinor,
        invoiceBalanceDueMinor: invoice.balanceDueMinor,
        provider: row.provider,
        method: row.method,
        reference: row.reference,
        providerTransactionId: row.providerTransactionId,
        payerName: row.payerName,
        payerEmail: row.payerEmail,
        notes: row.notes,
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
    return this.getReceiptRenderEnvelope(found.workspaceId, paymentId, appUrl);
  }

  async getPublicReceiptPayload(invoiceToken: string, paymentId: string, appUrl: string) {
    const found = await this.billingStore.getInvoiceByPublicToken(invoiceToken);
    if (!found) return null;
    const row = await this.repo.getPayment(found.workspaceId, paymentId);
    if (!row || row.invoiceId !== found.invoice.id) return null;
    const envp = await this.getReceiptRenderEnvelope(found.workspaceId, paymentId, appUrl);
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
        refundedMinor: row.refundedMinor,
        currency: row.currency,
        reference: row.reference,
        paymentDate: row.paymentDate,
        payerName: row.payerName,
        payerEmail: row.payerEmail,
        providerTransactionId: row.providerTransactionId,
        notes: row.notes,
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

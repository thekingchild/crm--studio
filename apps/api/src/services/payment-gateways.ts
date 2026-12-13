import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  FLUTTERWAVE_SUPPORTED_CURRENCIES,
  PAYSTACK_SUPPORTED_CURRENCIES,
  fromMinorUnits,
  toMinorUnits,
  type GatewayCaptureAmounts,
  type PaymentMode,
  type PaymentProvider,
} from '@crm-studio/shared';

export type FetchLike = typeof fetch;

export interface GatewayCredentials {
  provider: PaymentProvider;
  mode: PaymentMode;
  publicKey: string;
  secretKey: string;
  webhookSecret?: string;
  encryptionKey?: string;
}

export interface GatewayInitializeInput {
  reference: string;
  amountMinor: number;
  currency: string;
  email: string;
  customerName: string;
  callbackUrl: string;
  metadata?: Record<string, unknown>;
}

export interface GatewayInitializeResult {
  authorizationUrl: string;
  accessCode?: string;
  reference: string;
  raw?: Record<string, unknown>;
}

export interface GatewayVerifyInput {
  reference: string;
  transactionId?: string;
}

export interface GatewayVerifyResult {
  status: 'succeeded' | 'failed' | 'pending';
  reference: string;
  providerTransactionId: string;
  amountMinor: number;
  feeMinor: number;
  gatewayCapture?: GatewayCaptureAmounts;
  currency: string;
  paidAt?: string;
  raw?: Record<string, unknown>;
}

export interface GatewayWebhookVerifyInput {
  rawBody: string;
  headers: Record<string, string | undefined>;
}

export interface GatewayWebhookEvent {
  valid: boolean;
  webhookEventId: string;
  eventType: 'payment.succeeded' | 'payment.failed' | 'refund.processed' | 'refund.failed' | 'ignored';
  rawEventType: string;
  reference: string;
  providerTransactionId?: string;
  refundId?: string;
  refundReference?: string;
  refundEffectiveAt?: string;
  amountMinor?: number;
  feeMinor?: number;
  gatewayCapture?: GatewayCaptureAmounts;
  currency?: string;
  paidAt?: string;
  rawPayload: Record<string, unknown>;
}

export interface GatewayRefundInput {
  providerTransactionId: string;
  reference: string;
  amountMinor: number;
  currency: string;
  reason?: string;
  requestId?: string;
}

export interface GatewayRefundResult {
  refundId: string;
  status: 'processed' | 'pending' | 'failed';
  amountMinor: number;
  providerTransactionId?: string;
  currency?: string;
  refundReference?: string;
  effectiveAt?: string;
  customerFeeRefundedMinor?: number;
  verifiedCapture?: GatewayCaptureAmounts;
  raw?: Record<string, unknown>;
}

export function flutterwaveRefundMinimumMinor(currency: string): number {
  return currency === 'NGN' ? 10_000 : currency === 'KES' ? 1_000 : 0;
}

function flutterwaveRefundStatus(status?: string): GatewayRefundResult['status'] {
  switch (status?.trim().toLowerCase()) {
    case 'completed-bank-transfer':
    case 'completed-momo':
    case 'completed-mpgs':
    case 'completed-offline':
    case 'completed-preauth':
      return 'processed';
    case 'failed':
      return 'failed';
    default:
      // Flutterwave uses "completed" for initiation pending disbursement.
      return 'pending';
  }
}

interface AuthorizationCharge {
  email: string;
  code: string;
  reference: string;
  amountMinor: number;
  currency: string;
}
export interface PaymentGatewayAdapter {
  chargeAuthorization?(creds: GatewayCredentials, input: AuthorizationCharge): Promise<void>;
  readonly provider: PaymentProvider;
  readonly supportedCurrencies: readonly string[];
  initialize(creds: GatewayCredentials, input: GatewayInitializeInput): Promise<GatewayInitializeResult>;
  verify(creds: GatewayCredentials, input: GatewayVerifyInput): Promise<GatewayVerifyResult>;
  verifyWebhook(creds: GatewayCredentials, input: GatewayWebhookVerifyInput): Promise<GatewayWebhookEvent>;
  refund(creds: GatewayCredentials, input: GatewayRefundInput): Promise<GatewayRefundResult>;
  lookupRefund?(creds: GatewayCredentials, refundId: string, currency: string): Promise<GatewayRefundResult>;
  findRefundByReference?(creds: GatewayCredentials, providerTransactionId: string, requestId: string, requireComplete?: boolean): Promise<string | null>;
}

export class PaymentGatewayError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function getHeader(headers: Record<string, string | undefined>, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

function safeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export class PaystackGatewayAdapter implements PaymentGatewayAdapter {
  readonly provider: PaymentProvider = 'paystack';
  readonly supportedCurrencies = PAYSTACK_SUPPORTED_CURRENCIES;

  constructor(private readonly fetchFn: FetchLike = fetch) {}

  async chargeAuthorization(creds: GatewayCredentials, input: AuthorizationCharge) {
    // Never interpret the submission response as settlement evidence.
    const response = await this.fetchFn('https://api.paystack.co/transaction/charge_authorization', {
      method: 'POST',
      redirect: 'error',
      headers: { authorization: 'Bearer ' + creds.secretKey, 'content-type': 'application/json' },
      body: JSON.stringify({
        authorization_code: input.code,
        email: input.email,
        amount: input.amountMinor,
        currency: input.currency,
        reference: input.reference,
      }),
      signal: AbortSignal.timeout(15000),
    });
    await response.body?.cancel();
  }

  private paymentAmounts(received: unknown, fee: unknown, requested: unknown) {
    const amountMinor = Number(received ?? 0);
    const feeMinor = Number(fee ?? 0);
    const requestedMinor = Number(requested ?? 0);
    // Paystack adds the fee to the capture when the customer pays it. The merchant receives the principal.
    if (
      Number.isSafeInteger(amountMinor) &&
      Number.isSafeInteger(feeMinor) &&
      feeMinor > 0 &&
      Number.isSafeInteger(requestedMinor) &&
      requestedMinor > 0 &&
      amountMinor - feeMinor === requestedMinor
    ) {
      return { amountMinor: requestedMinor, feeMinor: 0, gatewayCapture: { chargedMinor: amountMinor, customerFeeMinor: feeMinor } };
    }
    return { amountMinor, feeMinor, gatewayCapture: { chargedMinor: amountMinor, customerFeeMinor: 0 } };
  }

  async initialize(creds: GatewayCredentials, input: GatewayInitializeInput): Promise<GatewayInitializeResult> {
    if (!creds.secretKey) {
      throw new PaymentGatewayError(400, 'GATEWAY_NOT_CONFIGURED', 'Paystack secret key is not configured');
    }

    const res = await this.fetchFn('https://api.paystack.co/transaction/initialize', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${creds.secretKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        email: input.email,
        amount: input.amountMinor,
        currency: input.currency.toUpperCase(),
        reference: input.reference,
        callback_url: input.callbackUrl,
        metadata: {
          customer_name: input.customerName,
          ...(input.metadata ?? {}),
        },
      }),
      signal: AbortSignal.timeout(15_000),
    });

    const json = (await res.json().catch(() => ({}))) as {
      status?: boolean;
      message?: string;
      data?: { authorization_url?: string; access_code?: string; reference?: string };
    };

    if (!res.ok || !json.status || !json.data?.authorization_url) {
      throw new PaymentGatewayError(502, 'PAYSTACK_INIT_FAILED', json.message || `Paystack initialization failed (HTTP ${res.status})`);
    }

    return {
      authorizationUrl: json.data.authorization_url,
      accessCode: json.data.access_code,
      reference: json.data.reference || input.reference,
      raw: json as unknown as Record<string, unknown>,
    };
  }

  async verify(creds: GatewayCredentials, input: GatewayVerifyInput): Promise<GatewayVerifyResult> {
    if (!creds.secretKey) {
      throw new PaymentGatewayError(400, 'GATEWAY_NOT_CONFIGURED', 'Paystack secret key is not configured');
    }

    const res = await this.fetchFn(`https://api.paystack.co/transaction/verify/${encodeURIComponent(input.reference)}`, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${creds.secretKey}`,
      },
      signal: AbortSignal.timeout(15_000),
    });

    const json = (await res.json().catch(() => ({}))) as {
      status?: boolean;
      message?: string;
      data?: {
        id?: number | string;
        status?: string;
        reference?: string;
        amount?: number;
        requested_amount?: number;
        fees?: number;
        currency?: string;
        paid_at?: string;
      };
    };

    if (!res.ok || !json.status || !json.data) {
      throw new PaymentGatewayError(502, 'PAYSTACK_VERIFY_FAILED', json.message || `Paystack verification failed (HTTP ${res.status})`);
    }

    const rawStatus = String(json.data.status || '').toLowerCase();
    const mappedStatus: GatewayVerifyResult['status'] =
      rawStatus === 'success' ? 'succeeded' : ['failed', 'abandoned', 'reversed'].includes(rawStatus) ? 'failed' : 'pending';

    return {
      status: mappedStatus,
      reference: String(json.data.reference || input.reference),
      providerTransactionId: String(json.data.id ?? input.reference),
      ...this.paymentAmounts(json.data.amount, json.data.fees, json.data.requested_amount),
      currency: String(json.data.currency || 'NGN').toUpperCase(),
      paidAt: json.data.paid_at,
      raw: json as unknown as Record<string, unknown>,
    };
  }

  async verifyWebhook(creds: GatewayCredentials, input: GatewayWebhookVerifyInput): Promise<GatewayWebhookEvent> {
    const signature = getHeader(input.headers, 'x-paystack-signature') || '';
    const signingSecret = creds.webhookSecret || creds.secretKey;

    if (!signature || !signingSecret) {
      return {
        valid: false,
        webhookEventId: '',
        eventType: 'ignored',
        rawEventType: '',
        reference: '',
        rawPayload: {},
      };
    }

    // Verify HMAC signature BEFORE parsing JSON to avoid unauthenticated JSON.parse exceptions
    const expected = createHmac('sha512', signingSecret).update(input.rawBody, 'utf8').digest('hex');
    const valid = safeEqualStrings(signature.toLowerCase(), expected.toLowerCase());
    if (!valid) {
      return {
        valid: false,
        webhookEventId: '',
        eventType: 'ignored',
        rawEventType: '',
        reference: '',
        rawPayload: {},
      };
    }

    let rawPayload: Record<string, unknown>;
    try {
      rawPayload = JSON.parse(input.rawBody || '{}', (key, value) => (key === 'authorization_code' ? undefined : value)) as Record<string, unknown>;
    } catch {
      return {
        valid: false,
        webhookEventId: '',
        eventType: 'ignored',
        rawEventType: '',
        reference: '',
        rawPayload: {},
      };
    }

    const rawEventType = String(rawPayload.event || '');
    const data = (rawPayload.data ?? {}) as Record<string, unknown>;

    if (rawEventType === 'charge.success') {
      const ref = String(data.reference || '');
      const txId = String(data.id ?? ref);
      return {
        valid: true,
        webhookEventId: `paystack:${rawEventType}:${txId}`,
        eventType: 'payment.succeeded',
        rawEventType,
        reference: ref,
        providerTransactionId: txId,
        ...this.paymentAmounts(data.amount, data.fees, data.requested_amount),
        currency: String(data.currency || 'NGN').toUpperCase(),
        paidAt: typeof data.paid_at === 'string' ? data.paid_at : undefined,
        rawPayload,
      };
    }

    if (rawEventType === 'refund.processed' || rawEventType === 'refund.failed') {
      const tx = typeof data.transaction === 'object' && data.transaction ? (data.transaction as Record<string, unknown>) : undefined;
      const ref = String(data.transaction_reference || tx?.reference || '');
      const refundId = data.id == null ? undefined : String(data.id);
      const capture = data.transaction_id ?? tx?.id ?? (typeof data.transaction === 'number' ? data.transaction : undefined);
      return {
        valid: true,
        webhookEventId: `paystack:${rawEventType}:${refundId ?? createHash('sha256').update(input.rawBody).digest('hex')}`,
        eventType: rawEventType,
        rawEventType,
        reference: ref,
        providerTransactionId: capture == null ? undefined : String(capture),
        refundId,
        refundReference: typeof data.reference === 'string' ? data.reference : undefined,
        refundEffectiveAt: typeof data.refunded_at === 'string' ? data.refunded_at : undefined,
        amountMinor: data.amount == null ? undefined : Number(data.amount),
        currency: typeof data.currency === 'string' ? data.currency.toUpperCase() : undefined,
        rawPayload,
      };
    }

    const fallbackId = String(data.id ?? data.reference ?? Date.now());
    return {
      valid: true,
      webhookEventId: `paystack:${rawEventType || 'unknown'}:${fallbackId}`,
      eventType: 'ignored',
      rawEventType,
      reference: String(data.reference || ''),
      rawPayload,
    };
  }

  async refund(creds: GatewayCredentials, input: GatewayRefundInput): Promise<GatewayRefundResult> {
    if (!creds.secretKey) {
      throw new PaymentGatewayError(400, 'GATEWAY_NOT_CONFIGURED', 'Paystack secret key is not configured');
    }

    const res = await this.fetchFn('https://api.paystack.co/refund', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${creds.secretKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        transaction: input.providerTransactionId || input.reference,
        amount: input.amountMinor,
        currency: input.currency.toUpperCase(),
        ...(input.requestId ? { reference: input.requestId } : {}),
        merchant_note: input.reason || 'Refund initiated via CRM Studio',
      }),
      signal: AbortSignal.timeout(15_000),
    });

    const json = (await res.json().catch(() => ({}))) as {
      status?: boolean;
      message?: string;
      data?: {
        id?: number | string;
        status?: string;
        amount?: number;
        currency?: string;
        refunded_at?: string;
        transaction?: number | string | { id?: number | string };
      };
    };

    if (!res.ok || !json.status || !json.data) {
      throw new PaymentGatewayError(502, 'PAYSTACK_REFUND_FAILED', json.message || `Paystack refund failed (HTTP ${res.status})`);
    }

    const st = String(json.data.status || '').toLowerCase();
    const capture = typeof json.data.transaction === 'object' ? json.data.transaction?.id : json.data.transaction;
    return {
      refundId: String(json.data.id ?? ''),
      status: st === 'failed' ? 'failed' : st === 'processed' ? 'processed' : 'pending',
      amountMinor: Number(json.data.amount ?? 0),
      currency: json.data.currency?.toUpperCase(),
      providerTransactionId: capture == null ? undefined : String(capture),
      effectiveAt: json.data.refunded_at,
      raw: json as unknown as Record<string, unknown>,
    };
  }

  async lookupRefund(creds: GatewayCredentials, refundId: string): Promise<GatewayRefundResult> {
    const response = await this.fetchFn(`https://api.paystack.co/refund/${encodeURIComponent(refundId)}`, {
      headers: { authorization: `Bearer ${creds.secretKey}` },
      signal: AbortSignal.timeout(15_000),
    });
    const { status, data } = (await response.json()) as {
      status?: boolean;
      data?: {
        id?: string | number;
        transaction?: string | number | { id?: string | number };
        amount?: number;
        currency?: string;
        status?: string;
        reference?: string;
        refunded_at?: string;
      };
    };
    const capture = typeof data?.transaction === 'object' ? data.transaction?.id : data?.transaction;
    if (!response.ok || !status || !data || String(data.id) !== refundId || !capture || !data.currency) {
      throw new PaymentGatewayError(502, 'PAYSTACK_REFUND_LOOKUP_FAILED', 'Paystack did not return a verifiable refund record');
    }
    return {
      refundId,
      refundReference: data.reference,
      effectiveAt: data.refunded_at,
      providerTransactionId: String(capture),
      currency: data.currency.toUpperCase(),
      amountMinor: Number(data.amount ?? 0),
      status: data.status === 'processed' ? 'processed' : data.status === 'failed' ? 'failed' : 'pending',
    };
  }

  async findRefundByReference(creds: GatewayCredentials, providerTransactionId: string, requestId: string, requireComplete = false): Promise<string | null> {
    const query = new URLSearchParams({ transaction: providerTransactionId, reference: requestId, page: '1', perPage: '100' });
    const response = await this.fetchFn(`https://api.paystack.co/refund?${query}`, {
      headers: { authorization: `Bearer ${creds.secretKey}` },
      signal: AbortSignal.timeout(15_000),
    });
    const { status, data, meta } = (await response.json()) as {
      status?: boolean;
      data?: Array<{ id?: string | number; reference?: string }>;
      meta?: { total?: number; pageCount?: number };
    };
    if (!response.ok || !status || !Array.isArray(data)) {
      throw new PaymentGatewayError(502, 'PAYSTACK_REFUND_LOOKUP_FAILED', 'Paystack did not return refund search results');
    }
    const matches = data.filter(row => row.reference === requestId && row.id != null);
    if (matches.length > 1 || (!matches.length && requireComplete && !(meta?.total === 0 || meta?.pageCount === 1))) {
      throw new PaymentGatewayError(409, 'REFUND_LOOKUP_AMBIGUOUS', 'Paystack did not return a complete refund search.');
    }
    return matches.length === 1 ? String(matches[0]!.id) : null;
  }
}

export class FlutterwaveGatewayAdapter implements PaymentGatewayAdapter {
  readonly provider: PaymentProvider = 'flutterwave';
  readonly supportedCurrencies = FLUTTERWAVE_SUPPORTED_CURRENCIES;

  constructor(private readonly fetchFn: FetchLike = fetch) {}

  private paymentAmounts(currency: string, principal: unknown, charged: unknown, appFee: unknown) {
    const amountMinor = toMinorUnits(Number(principal ?? 0), currency);
    const chargedMinor = charged == null ? amountMinor : toMinorUnits(Number(charged), currency);
    const appFeeMinor = toMinorUnits(Number(appFee ?? 0), currency);
    if (
      !Number.isSafeInteger(amountMinor) ||
      amountMinor < 0 ||
      !Number.isSafeInteger(chargedMinor) ||
      chargedMinor < amountMinor ||
      !Number.isSafeInteger(appFeeMinor) ||
      appFeeMinor < 0
    ) {
      throw new PaymentGatewayError(502, 'FLUTTERWAVE_AMOUNT_INVALID', 'Flutterwave returned inconsistent charge amounts.');
    }
    const customerFeeMinor = chargedMinor - amountMinor;
    return { amountMinor, feeMinor: Math.max(0, appFeeMinor - customerFeeMinor), gatewayCapture: { chargedMinor, customerFeeMinor } };
  }

  async initialize(creds: GatewayCredentials, input: GatewayInitializeInput): Promise<GatewayInitializeResult> {
    if (!creds.secretKey) {
      throw new PaymentGatewayError(400, 'GATEWAY_NOT_CONFIGURED', 'Flutterwave secret key is not configured');
    }

    const currency = input.currency.toUpperCase();
    const res = await this.fetchFn('https://api.flutterwave.com/v3/payments', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${creds.secretKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        tx_ref: input.reference,
        amount: fromMinorUnits(input.amountMinor, currency),
        currency,
        redirect_url: input.callbackUrl,
        customer: {
          email: input.email,
          name: input.customerName,
        },
        meta: input.metadata ?? {},
        customizations: {
          title: 'CRM Studio Invoice Payment',
        },
      }),
      signal: AbortSignal.timeout(15_000),
    });

    const json = (await res.json().catch(() => ({}))) as {
      status?: string;
      message?: string;
      data?: { link?: string };
    };

    if (!res.ok || json.status !== 'success' || !json.data?.link) {
      throw new PaymentGatewayError(502, 'FLUTTERWAVE_INIT_FAILED', json.message || `Flutterwave initialization failed (HTTP ${res.status})`);
    }

    return {
      authorizationUrl: json.data.link,
      reference: input.reference,
      raw: json as unknown as Record<string, unknown>,
    };
  }

  async verify(creds: GatewayCredentials, input: GatewayVerifyInput): Promise<GatewayVerifyResult> {
    if (!creds.secretKey) {
      throw new PaymentGatewayError(400, 'GATEWAY_NOT_CONFIGURED', 'Flutterwave secret key is not configured');
    }

    const endpoint = input.transactionId
      ? `https://api.flutterwave.com/v3/transactions/${encodeURIComponent(input.transactionId)}/verify`
      : `https://api.flutterwave.com/v3/transactions/verify_by_reference?tx_ref=${encodeURIComponent(input.reference)}`;

    const res = await this.fetchFn(endpoint, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${creds.secretKey}`,
      },
      signal: AbortSignal.timeout(15_000),
    });

    const json = (await res.json().catch(() => ({}))) as {
      status?: string;
      message?: string;
      data?: {
        id?: number | string;
        tx_ref?: string;
        status?: string;
        amount?: number;
        charged_amount?: number;
        app_fee?: number;
        currency?: string;
        created_at?: string;
      };
    };

    if (!res.ok || json.status !== 'success' || !json.data) {
      throw new PaymentGatewayError(502, 'FLUTTERWAVE_VERIFY_FAILED', json.message || `Flutterwave verification failed (HTTP ${res.status})`);
    }

    const currency = String(json.data.currency || 'NGN').toUpperCase();
    const rawStatus = String(json.data.status || '').toLowerCase();
    const mappedStatus: GatewayVerifyResult['status'] =
      rawStatus === 'successful' ? 'succeeded' : ['failed', 'cancelled'].includes(rawStatus) ? 'failed' : 'pending';

    return {
      status: mappedStatus,
      reference: String(json.data.tx_ref || ''),
      providerTransactionId: String(json.data.id ?? input.transactionId ?? input.reference),
      ...this.paymentAmounts(currency, json.data.amount, json.data.charged_amount, json.data.app_fee),
      currency,
      raw: json as unknown as Record<string, unknown>,
    };
  }

  async verifyWebhook(creds: GatewayCredentials, input: GatewayWebhookVerifyInput): Promise<GatewayWebhookEvent> {
    const signature = getHeader(input.headers, 'verif-hash') || '';
    const expectedSecret = creds.webhookSecret || '';

    // Verify verif-hash secret BEFORE parsing JSON
    if (!signature || !expectedSecret || !safeEqualStrings(signature, expectedSecret)) {
      return {
        valid: false,
        webhookEventId: '',
        eventType: 'ignored',
        rawEventType: '',
        reference: '',
        rawPayload: {},
      };
    }

    let rawPayload: Record<string, unknown>;
    try {
      rawPayload = JSON.parse(input.rawBody || '{}') as Record<string, unknown>;
    } catch {
      return {
        valid: false,
        webhookEventId: '',
        eventType: 'ignored',
        rawEventType: '',
        reference: '',
        rawPayload: {},
      };
    }

    const rawEventType = String(rawPayload.event || rawPayload['event.type'] || '');
    const data = (rawPayload.data ?? {}) as Record<string, unknown>;

    const currency = String(data.currency || 'NGN').toUpperCase();
    const ref = String(data.tx_ref || data.flw_ref || '');
    const txId = String(data.id ?? ref);
    const dataStatus = String(data.status || '').toLowerCase();

    if (rawEventType === 'charge.completed') {
      if (dataStatus === 'successful') {
        return {
          valid: true,
          webhookEventId: `flutterwave:${rawEventType}:${txId}`,
          eventType: 'payment.succeeded',
          rawEventType,
          reference: ref,
          providerTransactionId: txId,
          ...this.paymentAmounts(currency, data.amount, data.charged_amount, data.app_fee),
          currency,
          rawPayload,
        };
      }
      if (dataStatus === 'failed' || dataStatus === 'cancelled') {
        return {
          valid: true,
          webhookEventId: `flutterwave:${rawEventType}:${txId}`,
          eventType: 'payment.failed',
          rawEventType,
          reference: ref,
          providerTransactionId: txId,
          amountMinor: toMinorUnits(Number(data.amount ?? 0), currency),
          currency,
          rawPayload,
        };
      }
    }

    if (rawEventType === 'refund.completed' || rawEventType === 'charge.refunded' || rawEventType === 'refund.failed') {
      const refundId = data.id == null ? undefined : String(data.id);
      const capture = data.transaction_id ?? data.TransactionId ?? data.tx_id;
      return {
        valid: true,
        webhookEventId: `flutterwave:${rawEventType}:${refundId ?? createHash('sha256').update(input.rawBody).digest('hex')}`,
        eventType: rawEventType === 'refund.failed' ? 'refund.failed' : 'refund.processed',
        rawEventType,
        reference: typeof data.tx_ref === 'string' ? data.tx_ref : '',
        providerTransactionId: capture == null ? undefined : String(capture),
        refundId,
        refundReference: typeof data.comments === 'string' ? /^CRM Studio refund ([0-9a-f-]{36})/i.exec(data.comments)?.[1] : undefined,
        refundEffectiveAt: typeof data.completed_at === 'string' ? data.completed_at : undefined,
        amountMinor: typeof data.currency === 'string' ? toMinorUnits(Number(data.amount_refunded ?? data.AmountRefunded ?? 0), currency) : undefined,
        currency: typeof data.currency === 'string' ? currency : undefined,
        rawPayload,
      };
    }

    return {
      valid: true,
      webhookEventId: `flutterwave:${rawEventType || 'unknown'}:${txId}`,
      eventType: 'ignored',
      rawEventType,
      reference: ref,
      rawPayload,
    };
  }

  async refund(creds: GatewayCredentials, input: GatewayRefundInput): Promise<GatewayRefundResult> {
    if (!creds.secretKey) {
      throw new PaymentGatewayError(400, 'GATEWAY_NOT_CONFIGURED', 'Flutterwave secret key is not configured');
    }
    if (!input.providerTransactionId) {
      throw new PaymentGatewayError(400, 'MISSING_TRANSACTION_ID', 'Flutterwave refund requires provider transaction ID');
    }

    const currency = input.currency.toUpperCase();
    const res = await this.fetchFn(`https://api.flutterwave.com/v3/transactions/${encodeURIComponent(input.providerTransactionId)}/refund`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${creds.secretKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        amount: fromMinorUnits(input.amountMinor, currency),
        comments: input.requestId ? `CRM Studio refund ${input.requestId}` : input.reason || 'Refund initiated via CRM Studio',
      }),
      signal: AbortSignal.timeout(15_000),
    });

    const json = (await res.json().catch(() => ({}))) as {
      status?: string;
      message?: string;
      data?: { id?: number | string; tx_id?: number | string; status?: string; amount_refunded?: number; currency?: string; completed_at?: string };
    };

    if (!res.ok || json.status !== 'success' || !json.data) {
      throw new PaymentGatewayError(502, 'FLUTTERWAVE_REFUND_FAILED', json.message || `Flutterwave refund failed (HTTP ${res.status})`);
    }

    return {
      refundId: String(json.data.id ?? ''),
      status: flutterwaveRefundStatus(json.data.status),
      amountMinor: toMinorUnits(Number(json.data.amount_refunded ?? 0), currency),
      providerTransactionId: String(json.data.tx_id ?? input.providerTransactionId),
      currency: json.data.currency?.toUpperCase() ?? currency,
      effectiveAt: json.data.completed_at,
      raw: json as unknown as Record<string, unknown>,
    };
  }

  async lookupRefund(creds: GatewayCredentials, refundId: string, currency: string): Promise<GatewayRefundResult> {
    const response = await this.fetchFn(`https://api.flutterwave.com/v3/refunds/${encodeURIComponent(refundId)}`, {
      headers: { authorization: `Bearer ${creds.secretKey}` },
      signal: AbortSignal.timeout(15_000),
    });
    type Refund = {
      id?: string | number;
      transaction_id?: string | number;
      TransactionId?: string | number;
      tx_id?: string | number;
      amount_refunded?: number;
      AmountRefunded?: number;
      status?: string;
      currency?: string;
      comment?: string;
      comments?: string;
      completed_at?: string;
    };
    const json = (await response.json()) as Refund & { data?: Refund };
    const data = json.data ?? json;
    const capture = data.transaction_id ?? data.TransactionId ?? data.tx_id;
    if (!response.ok || String(data.id) !== refundId || !capture) {
      throw new PaymentGatewayError(502, 'FLUTTERWAVE_REFUND_LOOKUP_FAILED', 'Flutterwave did not return a verifiable refund record');
    }
    return {
      refundId,
      providerTransactionId: String(capture),
      currency: data.currency?.toUpperCase(),
      amountMinor: toMinorUnits(Number(data.amount_refunded ?? data.AmountRefunded ?? 0), data.currency?.toUpperCase() ?? currency),
      refundReference: /^CRM Studio refund ([0-9a-f-]{36})/i.exec(data.comment ?? data.comments ?? '')?.[1],
      effectiveAt: data.completed_at,
      status: flutterwaveRefundStatus(data.status),
    };
  }

  async findRefundByReference(creds: GatewayCredentials, providerTransactionId: string, requestId: string, requireComplete = false): Promise<string | null> {
    const query = new URLSearchParams({ id: providerTransactionId });
    const response = await this.fetchFn(`https://api.flutterwave.com/v3/refunds?${query}`, {
      headers: { authorization: `Bearer ${creds.secretKey}` },
      signal: AbortSignal.timeout(15_000),
    });
    const result = (await response.json()) as {
      status?: string;
      data?: Array<{ id?: string | number; transaction_id?: string | number; comment?: string; comments?: string }>;
      meta?: { page_info?: { total_pages?: number; total?: number } };
    };
    if (!response.ok || result.status !== 'success' || !Array.isArray(result.data)) {
      throw new PaymentGatewayError(502, 'FLUTTERWAVE_REFUND_LOOKUP_FAILED', 'Flutterwave did not return refund search results.');
    }
    const matches = result.data.filter(
      row => String(row.transaction_id) === providerTransactionId && (row.comment ?? row.comments) === `CRM Studio refund ${requestId}` && row.id != null,
    );
    const pages = result.meta?.page_info;
    if (
      matches.length > 1 ||
      (matches.length === 0 && ((pages?.total_pages ?? 0) > 1 || (requireComplete && !(pages?.total === 0 || pages?.total_pages === 1))))
    ) {
      throw new PaymentGatewayError(409, 'REFUND_LOOKUP_AMBIGUOUS', 'Confirm the Flutterwave refund using its processor ID.');
    }
    return matches[0]?.id == null ? null : String(matches[0].id);
  }
}

export class PaymentGatewayRegistry {
  private adapters = new Map<PaymentProvider, PaymentGatewayAdapter>();

  constructor(adapters?: PaymentGatewayAdapter[]) {
    const initial = adapters ?? [new PaystackGatewayAdapter(), new FlutterwaveGatewayAdapter()];
    for (const adapter of initial) {
      this.adapters.set(adapter.provider, adapter);
    }
  }

  register(adapter: PaymentGatewayAdapter) {
    this.adapters.set(adapter.provider, adapter);
  }

  get(provider: PaymentProvider): PaymentGatewayAdapter {
    const adapter = this.adapters.get(provider);
    if (!adapter) {
      throw new PaymentGatewayError(400, 'UNSUPPORTED_PROVIDER', `Payment provider "${provider}" is not registered`);
    }
    return adapter;
  }

  listProviders(): PaymentProvider[] {
    return Array.from(this.adapters.keys());
  }
}

export function maskSecretValue(secret: string | null | undefined): string {
  if (!secret) return '';
  if (secret.length <= 8) return '••••••••';
  return `${secret.slice(0, 7)}••••${secret.slice(-4)}`;
}

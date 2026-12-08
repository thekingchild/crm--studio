import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  FLUTTERWAVE_SUPPORTED_CURRENCIES,
  PAYSTACK_SUPPORTED_CURRENCIES,
  fromMinorUnits,
  toMinorUnits,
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
  eventType: 'payment.succeeded' | 'payment.failed' | 'refund.processed' | 'ignored';
  rawEventType: string;
  reference: string;
  providerTransactionId?: string;
  refundId?: string;
  amountMinor?: number;
  feeMinor?: number;
  currency?: string;
  rawPayload: Record<string, unknown>;
}

export interface GatewayRefundInput {
  providerTransactionId: string;
  reference: string;
  amountMinor: number;
  currency: string;
  reason?: string;
}

export interface GatewayRefundResult {
  refundId: string;
  status: 'processed' | 'pending' | 'failed';
  amountMinor: number;
  raw?: Record<string, unknown>;
}

export interface PaymentGatewayAdapter {
  readonly provider: PaymentProvider;
  readonly supportedCurrencies: readonly string[];
  initialize(creds: GatewayCredentials, input: GatewayInitializeInput): Promise<GatewayInitializeResult>;
  verify(creds: GatewayCredentials, input: GatewayVerifyInput): Promise<GatewayVerifyResult>;
  verifyWebhook(creds: GatewayCredentials, input: GatewayWebhookVerifyInput): Promise<GatewayWebhookEvent>;
  refund(creds: GatewayCredentials, input: GatewayRefundInput): Promise<GatewayRefundResult>;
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
      amountMinor: Math.round(Number(json.data.amount ?? 0)),
      feeMinor: Math.round(Number(json.data.fees ?? 0)),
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
        amountMinor: Math.round(Number(data.amount ?? 0)),
        feeMinor: Math.round(Number(data.fees ?? 0)),
        currency: String(data.currency || 'NGN').toUpperCase(),
        rawPayload,
      };
    }

    if (rawEventType === 'refund.processed') {
      const ref = String(data.transaction_reference || data.reference || '');
      const refundId = String(data.id ?? ref);
      const txId = data.transaction_id != null ? String(data.transaction_id) : undefined;
      return {
        valid: true,
        webhookEventId: `paystack:${rawEventType}:${refundId}`,
        eventType: 'refund.processed',
        rawEventType,
        reference: ref,
        providerTransactionId: txId,
        refundId,
        amountMinor: Math.round(Number(data.amount ?? 0)),
        currency: String(data.currency || 'NGN').toUpperCase(),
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
        merchant_note: input.reason || 'Refund initiated via CRM Studio',
      }),
      signal: AbortSignal.timeout(15_000),
    });

    const json = (await res.json().catch(() => ({}))) as {
      status?: boolean;
      message?: string;
      data?: { id?: number | string; status?: string; amount?: number };
    };

    if (!res.ok || !json.status || !json.data) {
      throw new PaymentGatewayError(502, 'PAYSTACK_REFUND_FAILED', json.message || `Paystack refund failed (HTTP ${res.status})`);
    }

    const st = String(json.data.status || '').toLowerCase();
    return {
      refundId: String(json.data.id ?? `psk_ref_${Date.now()}`),
      status: st === 'failed' ? 'failed' : st === 'processed' ? 'processed' : 'pending',
      amountMinor: Math.round(Number(json.data.amount ?? input.amountMinor)),
      raw: json as unknown as Record<string, unknown>,
    };
  }
}

export class FlutterwaveGatewayAdapter implements PaymentGatewayAdapter {
  readonly provider: PaymentProvider = 'flutterwave';
  readonly supportedCurrencies = FLUTTERWAVE_SUPPORTED_CURRENCIES;

  constructor(private readonly fetchFn: FetchLike = fetch) {}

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
      reference: String(json.data.tx_ref || input.reference),
      providerTransactionId: String(json.data.id ?? input.transactionId ?? input.reference),
      amountMinor: toMinorUnits(Number(json.data.amount ?? 0), currency),
      feeMinor: toMinorUnits(Number(json.data.app_fee ?? 0), currency),
      currency,
      paidAt: json.data.created_at,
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
          amountMinor: toMinorUnits(Number(data.amount ?? 0), currency),
          feeMinor: toMinorUnits(Number(data.app_fee ?? 0), currency),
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

    if (rawEventType === 'refund.completed' || rawEventType === 'charge.refunded') {
      return {
        valid: true,
        webhookEventId: `flutterwave:${rawEventType}:${txId}`,
        eventType: 'refund.processed',
        rawEventType,
        reference: ref,
        providerTransactionId: String(data.transaction_id ?? txId),
        refundId: txId,
        amountMinor: toMinorUnits(Number(data.amount_refunded ?? data.amount ?? 0), currency),
        currency,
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
        comments: input.reason || 'Refund initiated via CRM Studio',
      }),
      signal: AbortSignal.timeout(15_000),
    });

    const json = (await res.json().catch(() => ({}))) as {
      status?: string;
      message?: string;
      data?: { id?: number | string; status?: string; amount_refunded?: number };
    };

    if (!res.ok || json.status !== 'success' || !json.data) {
      throw new PaymentGatewayError(502, 'FLUTTERWAVE_REFUND_FAILED', json.message || `Flutterwave refund failed (HTTP ${res.status})`);
    }

    const st = String(json.data.status || '').toLowerCase();
    return {
      refundId: String(json.data.id ?? `flw_ref_${Date.now()}`),
      status: st === 'failed' ? 'failed' : st === 'completed' || st === 'completed-mpgs' ? 'processed' : 'pending',
      amountMinor: json.data.amount_refunded != null ? toMinorUnits(Number(json.data.amount_refunded), currency) : input.amountMinor,
      raw: json as unknown as Record<string, unknown>,
    };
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

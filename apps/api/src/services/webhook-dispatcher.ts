import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { SUBSCRIPTION_EVENT_PREFIX, EMAIL_TICKET_CREATED_EVENT_PREFIX } from '@crm-studio/shared';
import type { WebhookDeliveryDto, WebhookEventType } from '@crm-studio/shared';
import { assertSafeOutboundUrl, requestPublicUrl } from '../lib/ssrf.js';
import type { PlatformStore, WebhookEndpointWithSecret } from './platform-store.js';

export function signWebhookPayload(secret: string, timestamp: string, rawBody: string): string {
  const mac = createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
  return `sha256=${mac}`;
}

export function verifyWebhookSignature(secret: string, timestamp: string, rawBody: string, signatureHeader: string): boolean {
  const expected = signWebhookPayload(secret, timestamp, rawBody);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signatureHeader.trim(), 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export interface WebhookQueueDispatcher {
  enqueueWebhookDelivery(workspaceId: string, deliveryId: string): Promise<void>;
}

export interface WebhookDispatcherOptions {
  requireHttps?: boolean;
  queueDispatcher?: WebhookQueueDispatcher;
}

export class WebhookDispatcher {
  private readonly requireHttps: boolean;
  private readonly queueDispatcher?: WebhookQueueDispatcher;
  private readonly listeners: Array<(workspaceId: string, eventType: string, data: Record<string, unknown>) => Promise<void> | void> = [];

  constructor(
    private readonly store: PlatformStore,
    private readonly fetchImpl: typeof fetch = fetch,
    opts: WebhookDispatcherOptions = {},
  ) {
    this.requireHttps = opts.requireHttps ?? false;
    this.queueDispatcher = opts.queueDispatcher;
  }

  onEvent(listener: (workspaceId: string, eventType: string, data: Record<string, unknown>) => Promise<void> | void) {
    this.listeners.push(listener);
  }

  async previewRecipients(workspaceId: string, eventType: WebhookEventType) {
    const endpoints = await this.store.listWebhookEndpoints(workspaceId);
    return endpoints.filter(e => e.isActive && (!e.events.length || e.events.includes(eventType))).map(e => e.name);
  }

  async emit(workspaceId: string, eventType: WebhookEventType | string, data: Record<string, unknown>): Promise<WebhookDeliveryDto[]> {
    if (!data.__fromAutomation && this.listeners.length > 0) {
      for (const listener of this.listeners) {
        try {
          await listener(workspaceId, String(eventType), data);
        } catch {
          // Listeners must never break primary request flow
        }
      }
    }
    return this.dispatch(workspaceId, eventType, data, `evt_${randomUUID().replace(/-/g, '')}`);
  }

  async dispatch(workspaceId: string, eventType: string, data: Record<string, unknown>, eventId: string) {
    const endpoints = await this.store.listActiveWebhookEndpointsForEvent(workspaceId, eventType);
    if (endpoints.length === 0) return [];

    const envelope: Record<string, unknown> = {
      id: eventId,
      event: eventType,
      workspaceId,
      createdAt: new Date().toISOString(),
      data,
    };

    const deliveries: WebhookDeliveryDto[] = [];
    for (const ep of endpoints) {
      const delivery = this.queueDispatcher
        ? await this.enqueueOrFallbackEndpoint(ep, eventType, eventId, envelope)
        : await this.deliverToEndpoint(ep, eventType, eventId, envelope);
      deliveries.push(delivery);
    }
    return deliveries;
  }

  async sendTestEvent(workspaceId: string, endpointId: string): Promise<WebhookDeliveryDto | null> {
    const ep = await this.store.getWebhookEndpointWithSecret(workspaceId, endpointId);
    if (!ep) return null;
    const eventId = `evt_test_${randomUUID().replace(/-/g, '')}`;
    const envelope: Record<string, unknown> = {
      id: eventId,
      event: 'webhook.test',
      workspaceId,
      createdAt: new Date().toISOString(),
      data: {
        message: 'CRM Studio outgoing webhook connectivity check',
        endpointId: ep.id,
        endpointName: ep.name,
      },
    };
    return this.deliverToEndpoint(ep, 'webhook.test', eventId, envelope);
  }

  async retryDelivery(workspaceId: string, deliveryId: string): Promise<WebhookDeliveryDto | null> {
    const delivery = await this.store.getWebhookDelivery(workspaceId, deliveryId);
    if (!delivery) return null;
    if (delivery.eventId.startsWith(EMAIL_TICKET_CREATED_EVENT_PREFIX)) {
      return this.store.rescheduleExhaustedWebhookDelivery(workspaceId, deliveryId);
    }
    const ep = await this.store.getWebhookEndpointWithSecret(workspaceId, delivery.endpointId);
    if (!ep) return null;
    if (delivery.eventId.startsWith(SUBSCRIPTION_EVENT_PREFIX)) {
      if (!ep.signingSecret || !ep.isActive || (ep.events.length && !ep.events.some(e => e === delivery.eventType))) return null;
      if (delivery.status === 'pending') return delivery;
    }

    const timestamp = String(Math.floor(Date.now() / 1000));
    const rawBody = JSON.stringify(delivery.payloadJson);
    const signature = signWebhookPayload(ep.signingSecret, timestamp, rawBody);
    const attempts = delivery.attempts + 1;

    const outcome = await this.executeHttpPost(ep.url, delivery.eventType, delivery.eventId, timestamp, signature, rawBody);
    await this.store.recordWebhookEndpointOutcome(workspaceId, ep.id, outcome.statusCode, outcome.ok);

    return this.store.updateWebhookDelivery(workspaceId, delivery.id, {
      signature,
      status: outcome.ok ? 'succeeded' : 'failed',
      statusCode: outcome.statusCode,
      responseBody: outcome.responseBody,
      errorMessage: outcome.errorMessage,
      attempts,
      deliveredAt: outcome.ok ? new Date() : null,
      nextRetryAt: !outcome.ok && attempts < delivery.maxAttempts ? new Date(Date.now() + Math.pow(2, attempts) * 60_000) : null,
    });
  }

  private async enqueueOrFallbackEndpoint(
    ep: WebhookEndpointWithSecret,
    eventType: string,
    eventId: string,
    payloadJson: Record<string, unknown>,
  ): Promise<WebhookDeliveryDto> {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const rawBody = JSON.stringify(payloadJson);
    const signature = signWebhookPayload(ep.signingSecret, timestamp, rawBody);

    const pending = await this.store.createWebhookDelivery({
      workspaceId: ep.workspaceId,
      endpointId: ep.id,
      eventType,
      eventId,
      payloadJson,
      signature,
      status: 'pending',
      statusCode: null,
      responseBody: '',
      errorMessage: null,
      attempts: 0,
      maxAttempts: 5,
      deliveredAt: null,
      nextRetryAt: new Date(),
    });

    try {
      await this.queueDispatcher!.enqueueWebhookDelivery(ep.workspaceId, pending.id);
      return pending;
    } catch {
      // Fallback to synchronous delivery if Redis queue is temporarily unavailable
      const outcome = await this.executeHttpPost(ep.url, eventType, eventId, timestamp, signature, rawBody);
      await this.store.recordWebhookEndpointOutcome(ep.workspaceId, ep.id, outcome.statusCode, outcome.ok);
      const updated = await this.store.updateWebhookDelivery(ep.workspaceId, pending.id, {
        status: outcome.ok ? 'succeeded' : 'failed',
        statusCode: outcome.statusCode,
        responseBody: outcome.responseBody,
        errorMessage: outcome.errorMessage,
        attempts: 1,
        deliveredAt: outcome.ok ? new Date() : null,
        nextRetryAt: outcome.ok ? null : new Date(Date.now() + 60_000),
      });
      return updated ?? pending;
    }
  }

  private async deliverToEndpoint(
    ep: WebhookEndpointWithSecret,
    eventType: string,
    eventId: string,
    payloadJson: Record<string, unknown>,
  ): Promise<WebhookDeliveryDto> {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const rawBody = JSON.stringify(payloadJson);
    const signature = signWebhookPayload(ep.signingSecret, timestamp, rawBody);

    const outcome = await this.executeHttpPost(ep.url, eventType, eventId, timestamp, signature, rawBody);
    await this.store.recordWebhookEndpointOutcome(ep.workspaceId, ep.id, outcome.statusCode, outcome.ok);

    return this.store.createWebhookDelivery({
      workspaceId: ep.workspaceId,
      endpointId: ep.id,
      eventType,
      eventId,
      payloadJson,
      signature,
      status: outcome.ok ? 'succeeded' : 'failed',
      statusCode: outcome.statusCode,
      responseBody: outcome.responseBody,
      errorMessage: outcome.errorMessage,
      attempts: 1,
      maxAttempts: 5,
      deliveredAt: outcome.ok ? new Date() : null,
      nextRetryAt: outcome.ok ? null : new Date(Date.now() + 60_000),
    });
  }

  private async executeHttpPost(
    url: string,
    eventType: string,
    eventId: string,
    timestamp: string,
    signature: string,
    rawBody: string,
  ): Promise<{ ok: boolean; statusCode: number | null; responseBody: string; errorMessage: string | null }> {
    try {
      const headers = {
        'Content-Type': 'application/json',
        'User-Agent': 'CRM-Studio-Webhooks/1.0',
        'X-CRM-Event': eventType,
        'X-CRM-Delivery': eventId,
        'X-CRM-Timestamp': timestamp,
        'X-CRM-Signature-256': signature,
      };
      const response = await (async () => {
        if (this.fetchImpl === fetch) {
          const res = await requestPublicUrl(url, { method: 'POST', headers, body: rawBody, requireHttps: this.requireHttps, maxBytes: 1000, truncate: true });
          return { status: res.status, text: res.bytes.toString('utf8') };
        }
        await assertSafeOutboundUrl(url, { requireHttps: this.requireHttps, resolveDns: false });
        const res = await this.fetchImpl(url, { method: 'POST', redirect: 'manual', headers, body: rawBody, signal: AbortSignal.timeout(10_000) });
        return { status: res.status, text: (await res.text().catch(() => '')).slice(0, 1000) };
      })();

      if (response.status >= 300 && response.status < 400) {
        return {
          ok: false,
          statusCode: response.status,
          responseBody: '',
          errorMessage: `Webhook redirect blocked (HTTP ${response.status})`,
        };
      }

      const ok = response.status >= 200 && response.status < 300;
      return {
        ok,
        statusCode: response.status,
        responseBody: response.text,
        errorMessage: ok ? null : `HTTP ${response.status}`,
      };
    } catch (err) {
      return {
        ok: false,
        statusCode: null,
        responseBody: '',
        errorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

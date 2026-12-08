import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { WebhookDeliveryDto, WebhookEventType } from '@crm-studio/shared';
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

export class WebhookDispatcher {
  constructor(
    private readonly store: PlatformStore,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async emit(workspaceId: string, eventType: WebhookEventType | string, data: Record<string, unknown>): Promise<WebhookDeliveryDto[]> {
    const endpoints = await this.store.listActiveWebhookEndpointsForEvent(workspaceId, eventType);
    if (endpoints.length === 0) return [];

    const eventId = `evt_${randomUUID().replace(/-/g, '')}`;
    const envelope: Record<string, unknown> = {
      id: eventId,
      event: eventType,
      workspaceId,
      createdAt: new Date().toISOString(),
      data,
    };

    const deliveries: WebhookDeliveryDto[] = [];
    for (const ep of endpoints) {
      const delivery = await this.deliverToEndpoint(ep, eventType, eventId, envelope);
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
    const ep = await this.store.getWebhookEndpointWithSecret(workspaceId, delivery.endpointId);
    if (!ep) return null;

    const timestamp = String(Math.floor(Date.now() / 1000));
    const rawBody = JSON.stringify(delivery.payloadJson);
    const signature = signWebhookPayload(ep.signingSecret, timestamp, rawBody);
    const attempts = delivery.attempts + 1;

    const outcome = await this.executeHttpPost(ep.url, delivery.eventType, delivery.eventId, timestamp, signature, rawBody);
    await this.store.recordWebhookEndpointOutcome(workspaceId, ep.id, outcome.statusCode, outcome.ok);

    return this.store.updateWebhookDelivery(workspaceId, delivery.id, {
      status: outcome.ok ? 'succeeded' : 'failed',
      statusCode: outcome.statusCode,
      responseBody: outcome.responseBody,
      errorMessage: outcome.errorMessage,
      attempts,
      deliveredAt: outcome.ok ? new Date() : null,
      nextRetryAt: !outcome.ok && attempts < delivery.maxAttempts ? new Date(Date.now() + Math.pow(2, attempts) * 60_000) : null,
    });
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
      const res = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'CRM-Studio-Webhooks/1.0',
          'X-CRM-Event': eventType,
          'X-CRM-Delivery': eventId,
          'X-CRM-Timestamp': timestamp,
          'X-CRM-Signature-256': signature,
        },
        body: rawBody,
        signal: AbortSignal.timeout(10_000),
      });
      const text = (await res.text().catch(() => '')).slice(0, 1000);
      return {
        ok: res.ok,
        statusCode: res.status,
        responseBody: text,
        errorMessage: res.ok ? null : `HTTP ${res.status}`,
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

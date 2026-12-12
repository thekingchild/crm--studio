import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { verifyWebhookSignature } from './services/webhook-dispatcher.js';

async function setupWorkspace(app: ReturnType<typeof createApp>) {
  const res = await app.request('/api/v1/auth/setup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      workspaceName: 'Platform Test Studio',
      defaultCurrency: 'NGN',
      timezone: 'Africa/Lagos',
      adminName: 'Femi Owner',
      adminEmail: 'owner@platform.test',
      password: 'Password123!',
    }),
  });
  expect(res.status).toBe(201);
  const cookie = res.headers.get('set-cookie')?.split(';')[0] ?? '';
  return { cookie };
}

describe('Phase 7.2 — REST API v1, Scoped API Keys, Idempotency, Rate Limit, Outgoing Webhooks & OpenAPI 3.1', () => {
  it('serves OpenAPI 3.1 JSON spec and Scalar interactive API docs', async () => {
    const app = createApp({ env: loadEnv({ NODE_ENV: 'test', APP_URL: 'https://crm.example.com' }) });

    const specRes = await app.request('/api/openapi.json');
    expect(specRes.status).toBe(200);
    const spec = (await specRes.json()) as { openapi: string; paths: Record<string, unknown> };
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.paths['/api/v1/invoices']).toBeDefined();
    expect(spec.paths['/api/v1/api-keys']).toBeDefined();
    expect(spec.paths['/api/v1/migrations/perfex/run']).toBeDefined();
    expect(spec.paths['/mcp']).toBeDefined();

    const docsRes = await app.request('/api/docs');
    expect(docsRes.status).toBe(200);
    const html = await docsRes.text();
    expect(html).toContain('@scalar/api-reference');
    expect(html).toContain('/api/openapi.json');
  });

  it('authenticates scoped API keys, enforces RBAC scopes, supports Idempotency-Key replay/conflict, and enforces rate limits', async () => {
    const app = createApp({ env: loadEnv({ NODE_ENV: 'test' }) });
    const { cookie } = await setupWorkspace(app);

    // 1. Create scoped API key with customers:read + customers:write only (low rate limit for test)
    const createKeyRes = await app.request('/api/v1/api-keys', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        name: 'n8n CRM Sync',
        scopes: ['customers:read', 'customers:write'],
        rateLimitPerMin: 10,
      }),
    });
    expect(createKeyRes.status).toBe(201);
    const { apiKey, plainTextKey } = (await createKeyRes.json()) as {
      apiKey: { id: string; keyPrefix: string; scopes: string[] };
      plainTextKey: string;
    };
    expect(plainTextKey.startsWith('crm_live_')).toBe(true);

    // 2. Authenticate with Bearer API key & Idempotency-Key
    const idempKey = 'idem-customer-0001';
    const payload = JSON.stringify({ companyName: 'Idempotent Logistics Ltd', currency: 'NGN' });

    const firstCreate = await app.request('/api/v1/customers', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${plainTextKey}`,
        'idempotency-key': idempKey,
      },
      body: payload,
    });
    expect(firstCreate.status).toBe(201);
    expect(firstCreate.headers.get('idempotency-replayed')).toBe('false');
    expect(firstCreate.headers.get('x-ratelimit-limit')).toBe('10');
    const firstBody = (await firstCreate.json()) as { customer: { id: string; companyName: string } };

    // Replay same Idempotency-Key + same body -> exact same customer, no duplicate
    const replayCreate = await app.request('/api/v1/customers', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': plainTextKey,
        'idempotency-key': idempKey,
      },
      body: payload,
    });
    expect(replayCreate.status).toBe(201);
    expect(replayCreate.headers.get('idempotency-replayed')).toBe('true');
    const replayBody = (await replayCreate.json()) as { customer: { id: string } };
    expect(replayBody.customer.id).toBe(firstBody.customer.id);

    // Same Idempotency-Key with different payload -> 409 Conflict
    const conflictCreate = await app.request('/api/v1/customers', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${plainTextKey}`,
        'idempotency-key': idempKey,
      },
      body: JSON.stringify({ companyName: 'Different Company', currency: 'USD' }),
    });
    expect(conflictCreate.status).toBe(409);

    // 3. Enforce RBAC scope: key lacks invoices:write -> 403 Forbidden
    const forbiddenInv = await app.request('/api/v1/invoices', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${plainTextKey}` },
      body: JSON.stringify({ customerId: firstBody.customer.id, items: [{ name: 'Item', quantity: 1, unitPriceMinor: 1000 }] }),
    });
    expect(forbiddenInv.status).toBe(403);

    // 4. Exhaust rate limit (10 req/min) -> 429
    let hit429 = false;
    for (let i = 0; i < 12; i++) {
      const r = await app.request('/api/v1/customers', {
        headers: { authorization: `Bearer ${plainTextKey}` },
      });
      if (r.status === 429) {
        hit429 = true;
        break;
      }
    }
    expect(hit429).toBe(true);

    // 5. Revoke key -> 401
    const revokeRes = await app.request(`/api/v1/api-keys/${apiKey.id}`, {
      method: 'DELETE',
      headers: { cookie },
    });
    expect(revokeRes.status).toBe(200);

    const afterRevoke = await app.request('/api/v1/customers', {
      headers: { authorization: `Bearer ${plainTextKey}` },
    });
    expect(afterRevoke.status).toBe(401);
  });

  it('keeps staff account settings and sessions behind interactive authentication', async () => {
    const app = createApp({ env: loadEnv({ NODE_ENV: 'test' }) });
    const { cookie } = await setupWorkspace(app);
    const keyResponse = await app.request('/api/v1/api-keys', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ name: 'Scoped profile fixture', scopes: ['customers:read', 'payments:write'], rateLimitPerMin: 100 }),
    });
    expect(keyResponse.status).toBe(201);
    const { plainTextKey } = (await keyResponse.json()) as { plainTextKey: string };
    const headers = { authorization: `Bearer ${plainTextKey}` };

    expect((await app.request('/api/v1/auth/me', { headers })).status).toBe(200);
    for (const [method, path] of [
      ['GET', '/profile'],
      ['PATCH', '/profile'],
      ['POST', '/change-password'],
      ['GET', '/sessions'],
      ['DELETE', '/sessions/self'],
      ['POST', '/sessions/revoke-others'],
      ['POST', '/2fa/setup'],
      ['POST', '/2fa/confirm'],
      ['POST', '/2fa/disable'],
    ]) {
      const response = await app.request(`/api/v1/auth${path}`, { method, headers });
      expect(response.status, `${method} ${path}`).toBe(403);
      expect(await response.json()).toMatchObject({ code: 'STAFF_SESSION_REQUIRED' });
    }
    expect((await app.request('/api/v1/auth/profile', { headers: { cookie } })).status).toBe(200);
    for (const [action, requiredPermission] of [
      ['approve', 'payments:approve'],
      ['reject', 'payments:approve'],
      ['refund', 'payments:refund'],
      ['refund/reconcile', 'payments:refund'],
    ]) {
      const response = await app.request(`/api/v1/payments/00000000-0000-4000-8000-000000000001/${action}`, { method: 'POST', headers });
      expect(response.status, action).toBe(403);
      expect(await response.json()).toMatchObject({ requiredPermission });
    }
  });

  it('delivers signed HMAC-SHA256 outgoing webhooks, verifies signatures, and supports delivery retries', async () => {
    const received: Array<{ url: string; event: string; timestamp: string; signature: string; body: string }> = [];
    let shouldFailNext = false;

    const fakeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      const body = String(init?.body ?? '');
      received.push({
        url,
        event: headers.get('x-crm-event') ?? '',
        timestamp: headers.get('x-crm-timestamp') ?? '',
        signature: headers.get('x-crm-signature-256') ?? '',
        body,
      });
      if (shouldFailNext) {
        shouldFailNext = false;
        return new Response('Temporary upstream error', { status: 500 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    const app = createApp({ env: loadEnv({ NODE_ENV: 'test' }), webhookFetchImpl: fakeFetch });
    const { cookie } = await setupWorkspace(app);

    // Register webhook endpoint
    const epRes = await app.request('/api/v1/webhooks/endpoints', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        name: 'Zapier Billing Hook',
        url: 'https://hooks.zapier.example/crm',
        events: ['customer.created', 'invoice.paid'],
      }),
    });
    expect(epRes.status).toBe(201);
    const { endpoint, signingSecret } = (await epRes.json()) as {
      endpoint: { id: string };
      signingSecret: string;
    };
    expect(signingSecret.startsWith('whsec_')).toBe(true);

    // Trigger customer.created event
    const custRes = await app.request('/api/v1/customers', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ companyName: 'Webhook Receiver Corp', currency: 'NGN' }),
    });
    expect(custRes.status).toBe(201);
    expect(received.length).toBe(1);
    expect(received[0]!.event).toBe('customer.created');
    expect(verifyWebhookSignature(signingSecret, received[0]!.timestamp, received[0]!.body, received[0]!.signature)).toBe(true);
    expect(verifyWebhookSignature('wrong_secret', received[0]!.timestamp, received[0]!.body, received[0]!.signature)).toBe(false);

    // Simulate failed ping then retry successfully
    shouldFailNext = true;
    const pingRes = await app.request(`/api/v1/webhooks/endpoints/${endpoint.id}/test`, {
      method: 'POST',
      headers: { cookie },
    });
    expect(pingRes.status).toBe(200);
    const { delivery: failedDelivery } = (await pingRes.json()) as { delivery: { id: string; status: string; statusCode: number } };
    expect(failedDelivery.status).toBe('failed');
    expect(failedDelivery.statusCode).toBe(500);

    const retryRes = await app.request(`/api/v1/webhooks/deliveries/${failedDelivery.id}/retry`, {
      method: 'POST',
      headers: { cookie },
    });
    expect(retryRes.status).toBe(200);
    const { delivery: retried } = (await retryRes.json()) as { delivery: { status: string; statusCode: number; attempts: number } };
    expect(retried.status).toBe('succeeded');
    expect(retried.statusCode).toBe(200);
    expect(retried.attempts).toBe(2);
  });
});

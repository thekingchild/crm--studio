import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { normalizePhoneE164 } from '@crm-studio/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { parseCsvText } from './routes/data-transfer.js';
import { MemoryAuthStore } from './services/auth-store.js';
import { MemoryPmStore } from './services/pm-store.js';
import { inferRealtimeChannel, RealtimeEventBus, type RealtimeWorkspaceEvent } from './services/realtime-bus.js';

function extractCookie(res: Response): string {
  return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
}

async function initWorkspace(app: ReturnType<typeof createApp>) {
  const res = await app.request('/api/v1/auth/setup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      workspaceName: 'Velocity Studio',
      defaultCurrency: 'NGN',
      timezone: 'Africa/Lagos',
      adminName: 'Chidi Admin',
      adminEmail: 'chidi@velocity.test',
      password: 'StrongPassword1!',
    }),
  });
  expect(res.status).toBe(201);
  return {
    cookie: extractCookie(res),
    session: (await res.json()) as { user: { id: string }; workspace: { id: string } },
  };
}

describe('Tier 2 — Pagination, Global Search, CSV Transfer & Real-Time SSE', () => {
  it('counts every unread notification and pages the authenticated recipient’s inbox', async () => {
    const pmStore = new MemoryPmStore();
    const app = createApp({ env: loadEnv({ NODE_ENV: 'test' }), authStore: new MemoryAuthStore(), pmStore });
    const { cookie, session } = await initWorkspace(app);
    const workspaceId = session.workspace.id;
    const recipientId = session.user.id;
    for (let index = 0; index < 52; index++) {
      await pmStore.createNotification({ workspaceId, recipientId, kind: 'invoice', title: `Fixture ${index}` });
    }
    await pmStore.createNotification({ workspaceId, recipientId: 'another-recipient', kind: 'invoice', title: 'Other user' });
    const headers = { cookie };
    const fetchInbox = async (page: number, unread: boolean) => {
      const response = await app.request(`/api/v1/notifications/inbox?page=${page}&unread=${unread}`, { headers });
      expect(response.status).toBe(200);
      return (await response.json()) as { notifications: Array<{ id: string; isRead: boolean; recipientId: string }>; hasMore: boolean };
    };
    const count = async () => (await app.request('/api/v1/notifications/unread-count', { headers })).json();
    expect(await count()).toEqual({ unreadCount: 52 });
    const first = await fetchInbox(1, true);
    const last = await fetchInbox(3, true);
    expect(first).toMatchObject({ hasMore: true });
    expect(first.notifications).toHaveLength(25);
    expect(last).toMatchObject({ hasMore: false });
    expect(last.notifications).toHaveLength(2);
    expect(last.notifications.every(item => item.recipientId === recipientId && !item.isRead)).toBe(true);
    expect((await app.request(`/api/v1/notifications/${last.notifications[0]!.id}/read`, { method: 'POST', headers })).status).toBe(200);
    expect(await count()).toEqual({ unreadCount: 51 });
    expect((await app.request('/api/v1/notifications/read-all', { method: 'POST', headers })).status).toBe(200);
    expect(await count()).toEqual({ unreadCount: 0 });
    expect((await fetchInbox(1, true)).notifications).toHaveLength(0);
    expect((await fetchInbox(3, false)).notifications.every(item => item.isRead)).toBe(true);
    expect(await pmStore.countUnreadNotifications(workspaceId, 'another-recipient')).toBe(1);
  });

  it('supports server-side pagination, search, and sorting across customers and invoices', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const app = createApp({ env, authStore: new MemoryAuthStore() });
    const { cookie } = await initWorkspace(app);

    // Create 5 customers
    const names = ['Zeta Corp', 'Alpha Design', 'Delta Energy', 'Beta Labs', 'Alpha Media'];
    const customerIds: string[] = [];
    for (const companyName of names) {
      const r = await app.request('/api/v1/customers', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ companyName, email: `${companyName.toLowerCase().replace(/\s+/g, '')}@test.io`, currency: 'NGN' }),
      });
      expect(r.status).toBe(201);
      const body = (await r.json()) as { customer: { id: string } };
      customerIds.push(body.customer.id);
    }

    // Page 1 of size 2 sorted ascending by companyName
    const p1 = await app.request('/api/v1/customers?page=1&pageSize=2&sortBy=companyName&sortDir=asc', { headers: { cookie } });
    expect(p1.status).toBe(200);
    const p1Json = (await p1.json()) as {
      customers: Array<{ companyName: string }>;
      meta: { total: number; page: number; pageSize: number; totalPages: number; hasMore: boolean };
    };
    expect(p1Json.customers.map(c => c.companyName)).toEqual(['Alpha Design', 'Alpha Media']);
    expect(p1Json.meta).toEqual({ total: 5, page: 1, pageSize: 2, totalPages: 3, hasMore: true });

    // Server-side search filters down to "alpha"
    const searchRes = await app.request('/api/v1/customers?search=alpha&page=1&pageSize=10', { headers: { cookie } });
    const searchJson = (await searchRes.json()) as { customers: Array<{ companyName: string }>; meta: { total: number } };
    expect(searchJson.meta.total).toBe(2);
    expect(searchJson.customers.every(c => c.companyName.toLowerCase().includes('alpha'))).toBe(true);

    // Create an invoice and search it via /api/v1/search
    const invRes = await app.request('/api/v1/invoices', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        customerId: customerIds[1],
        currency: 'NGN',
        items: [{ name: 'Design Sprint', quantity: 1, unitPriceMinor: 250_000, taxRateIds: [] }],
      }),
    });
    expect(invRes.status).toBe(201);
    const { invoice } = (await invRes.json()) as { invoice: { invoiceNumber: string } };

    // Global Search (/api/v1/search) finds both customer and invoice by invoiceNumber and companyName
    const gsByNum = await app.request(`/api/v1/search?q=${encodeURIComponent(invoice.invoiceNumber)}`, { headers: { cookie } });
    expect(gsByNum.status).toBe(200);
    const gsNumJson = (await gsByNum.json()) as { total: number; groups: { invoices: Array<{ title: string }> } };
    expect(gsNumJson.groups.invoices.length).toBe(1);
    expect(gsNumJson.groups.invoices[0]?.title).toContain(invoice.invoiceNumber);

    const gsByName = await app.request('/api/v1/search?q=Alpha', { headers: { cookie } });
    const gsNameJson = (await gsByName.json()) as { groups: { customers: unknown[]; invoices: unknown[] } };
    expect(gsNameJson.groups.customers.length).toBe(2);
    expect(gsNameJson.groups.invoices.length).toBe(1);
  });

  it('imports CSV with dry-run validation & custom column mapping and exports clean RFC 4180 CSV', async () => {
    const parsed = parseCsvText('Company,Email,Notes\r\n"Acme, Inc.",hi@acme.io,"Line ""quoted"""\r\nBeta,,');
    expect(parsed.headers).toEqual(['Company', 'Email', 'Notes']);
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]?.Company).toBe('Acme, Inc.');
    expect(parsed.rows[0]?.Notes).toBe('Line "quoted"');

    const env = loadEnv({ NODE_ENV: 'test' });
    const app = createApp({ env, authStore: new MemoryAuthStore() });
    const { cookie } = await initWorkspace(app);

    const csvText = [
      'Org Name,Contact Email,Currency',
      'Kora Retail,billing@kora.ng,NGN',
      ',missing-name@bad.io,USD',
      'Northstar Labs,ops@northstar.co,USD',
    ].join('\n');

    // 1. Dry-run with explicit column mapping catches row 3 error without writing
    const dryRes = await app.request('/api/v1/data/import/customers', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        csvText,
        mapping: { companyName: 'Org Name', email: 'Contact Email', currency: 'Currency' },
        dryRun: true,
      }),
    });
    expect(dryRes.status).toBe(200);
    const dryJson = (await dryRes.json()) as { validRows: number; importedCount: number; errors: Array<{ row: number }> };
    expect(dryJson.validRows).toBe(2);
    expect(dryJson.importedCount).toBe(0);
    expect(dryJson.errors).toHaveLength(1);
    expect(dryJson.errors[0]?.row).toBe(3);

    // 2. Live import creates the 2 valid customers
    const liveRes = await app.request('/api/v1/data/import/customers', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        csvText,
        mapping: { companyName: 'Org Name', email: 'Contact Email', currency: 'Currency' },
        dryRun: false,
      }),
    });
    expect(liveRes.status).toBe(200);
    const liveJson = (await liveRes.json()) as { importedCount: number; skippedCount: number };
    expect(liveJson.importedCount).toBe(2);
    expect(liveJson.skippedCount).toBe(1);

    // 3. Export Customers CSV returns both imported companies
    const exportRes = await app.request('/api/v1/data/export/customers', { headers: { cookie } });
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers.get('content-type')).toContain('text/csv');
    const exportedText = await exportRes.text();
    expect(exportedText).toContain('Kora Retail');
    expect(exportedText).toContain('Northstar Labs');
  });

  it('streams real-time SSE workspace updates automatically when mutations succeed', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const realtimeBus = new RealtimeEventBus();
    const app = createApp({ env, authStore: new MemoryAuthStore(), realtimeBus });
    const { cookie } = await initWorkspace(app);

    const sseRes = await app.request('/api/v1/events/stream', { headers: { cookie } });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream');

    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();

    // First chunk is the initial "connected" event
    const first = await reader.read();
    expect(decoder.decode(first.value)).toContain('event: connected');

    // Trigger a CRM mutation -> middleware automatically broadcasts SSE "update" on channel "crm"
    const createCust = await app.request('/api/v1/customers', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ companyName: 'Realtime Corp', email: 'rt@corp.io' }),
    });
    expect(createCust.status).toBe(201);

    const second = await reader.read();
    const secondText = decoder.decode(second.value);
    expect(secondText).toContain('event: update');
    expect(secondText).toContain('"channel":"crm"');

    await reader.cancel();
  });

  it('supports customer joinedDate, active/inactive filtering, E.164 normalization, and editing draft/sent invoices and estimates', async () => {
    expect(normalizePhoneE164('+234 (0) 803 123 4567')).toBe('+23408031234567');
    expect(normalizePhoneE164('2348031234567')).toBe('+2348031234567');
    expect(normalizePhoneE164('0044 7700 900123')).toBe('+447700900123');

    const env = loadEnv({ NODE_ENV: 'test' });
    const app = createApp({ env, authStore: new MemoryAuthStore() });
    const { cookie } = await initWorkspace(app);

    const c1Res = await app.request('/api/v1/customers', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        companyName: 'Older Client Ltd',
        email: 'older@client.io',
        phone: '+2348031112222',
        whatsapp: '+2348031112222',
        joinedDate: '2024-03-15',
        status: 'active',
        currency: 'NGN',
      }),
    });
    expect(c1Res.status).toBe(201);
    const { customer: c1 } = (await c1Res.json()) as { customer: { id: string; joinedDate: string; status: string; customFields: Record<string, unknown> } };
    expect(c1.joinedDate).toBe('2024-03-15');
    expect(c1.status).toBe('active');
    expect(c1.customFields).not.toHaveProperty('__joinedDate');

    const c2Res = await app.request('/api/v1/customers', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        companyName: 'Newer Client Ltd',
        email: 'newer@client.io',
        joinedDate: '2026-01-10',
        status: 'active',
        currency: 'NGN',
      }),
    });
    expect(c2Res.status).toBe(201);
    const { customer: c2 } = (await c2Res.json()) as { customer: { id: string } };

    // Toggle Older Client to inactive and update joinedDate
    const patchCust = await app.request(`/api/v1/customers/${c1.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ status: 'inactive', joinedDate: '2023-11-01' }),
    });
    expect(patchCust.status).toBe(200);
    const { customer: updatedC1 } = (await patchCust.json()) as { customer: { status: string; joinedDate: string } };
    expect(updatedC1.status).toBe('inactive');
    expect(updatedC1.joinedDate).toBe('2023-11-01');

    // Filter by status=inactive returns only Older Client
    const inactiveRes = await app.request('/api/v1/customers?status=inactive', { headers: { cookie } });
    const inactiveJson = (await inactiveRes.json()) as { customers: Array<{ id: string }> };
    expect(inactiveJson.customers.map(c => c.id)).toEqual([c1.id]);

    // Sort by joinedDate asc puts Older Client (2023-11-01) first
    const sortedRes = await app.request('/api/v1/customers?sortBy=joinedDate&sortDir=asc', { headers: { cookie } });
    const sortedJson = (await sortedRes.json()) as { customers: Array<{ id: string }> };
    expect(sortedJson.customers.map(c => c.id)).toEqual([c1.id, c2.id]);

    // Create draft invoice, edit in draft, mark sent, and edit again while sent
    const invCreate = await app.request('/api/v1/invoices', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        customerId: c2.id,
        currency: 'NGN',
        items: [{ name: 'Initial Scope', quantity: 1, unitPriceMinor: 100_000, taxRateIds: [] }],
      }),
    });
    expect(invCreate.status).toBe(201);
    const { invoice: createdInv } = (await invCreate.json()) as { invoice: { id: string; totalMinor: number; status: string } };
    expect(createdInv.status).toBe('draft');

    const invDraftEdit = await app.request(`/api/v1/invoices/${createdInv.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        items: [{ name: 'Updated Draft Scope', quantity: 2, unitPriceMinor: 100_000, taxRateIds: [] }],
      }),
    });
    expect(invDraftEdit.status).toBe(200);
    const draftEdited = (await invDraftEdit.json()) as { invoice: { totalMinor: number } };
    expect(draftEdited.invoice.totalMinor).toBe(200_000);

    const invSend = await app.request(`/api/v1/invoices/${createdInv.id}/send`, {
      method: 'POST',
      headers: { cookie },
    });
    expect(invSend.status).toBe(200);

    const invSentEdit = await app.request(`/api/v1/invoices/${createdInv.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        notes: 'Revised after client review',
        items: [{ name: 'Revised Sent Scope', quantity: 3, unitPriceMinor: 100_000, taxRateIds: [] }],
      }),
    });
    expect(invSentEdit.status).toBe(200);
    const sentEdited = (await invSentEdit.json()) as { invoice: { totalMinor: number; notes: string; status: string } };
    expect(sentEdited.invoice.status).toBe('sent');
    expect(sentEdited.invoice.totalMinor).toBe(300_000);
    expect(sentEdited.invoice.notes).toBe('Revised after client review');

    // Create draft estimate, mark sent, and edit while sent
    const estCreate = await app.request('/api/v1/estimates', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        customerId: c2.id,
        currency: 'NGN',
        items: [{ name: 'Discovery Phase', quantity: 1, unitPriceMinor: 50_000, taxRateIds: [] }],
      }),
    });
    expect(estCreate.status).toBe(201);
    const { estimate: createdEst } = (await estCreate.json()) as { estimate: { id: string } };

    const estSend = await app.request(`/api/v1/estimates/${createdEst.id}/send`, {
      method: 'POST',
      headers: { cookie },
    });
    expect(estSend.status).toBe(200);

    const estSentEdit = await app.request(`/api/v1/estimates/${createdEst.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        notes: 'Expanded timeline',
        items: [{ name: 'Discovery + UX', quantity: 2, unitPriceMinor: 50_000, taxRateIds: [] }],
      }),
    });
    expect(estSentEdit.status).toBe(200);
    const estEdited = (await estSentEdit.json()) as { estimate: { totalMinor: number; notes: string; status: string } };
    expect(estEdited.estimate.status).toBe('sent');
    expect(estEdited.estimate.totalMinor).toBe(100_000);
    expect(estEdited.estimate.notes).toBe('Expanded timeline');
  });

  it('supports SSE Last-Event-ID replay, notifications channel mapping, and multi-replica Redis Pub/Sub fan-out', async () => {
    expect(inferRealtimeChannel('/api/v1/notifications/email-config')).toBe('notifications');
    expect(inferRealtimeChannel('/api/v1/customers')).toBe('crm');
    expect(inferRealtimeChannel('/api/v1/kb/articles')).toBe('helpdesk');

    // Mock Redis Pub/Sub broker connecting two independent RealtimeEventBus replicas
    const broker = new EventEmitter();
    const makePair = () => {
      const subEmitter = new EventEmitter();
      const subscriber = {
        psubscribe: async (_pattern: string) => 1,
        on: (event: string, listener: (...args: unknown[]) => void) => {
          subEmitter.on(event, listener);
          return subscriber;
        },
        disconnect: () => undefined,
      };
      broker.on('pub', (channel: string, payload: string) => {
        subEmitter.emit('pmessage', 'crm:realtime:*', channel, payload);
      });
      const publisher = {
        status: 'ready' as const,
        publish: async (channel: string, payload: string) => {
          broker.emit('pub', channel, payload);
          return 1;
        },
        disconnect: () => undefined,
      };
      return { publisher, subscriber };
    };

    const busA = new RealtimeEventBus({ ...makePair(), instanceId: 'replica-a' } as never);
    const busB = new RealtimeEventBus({ ...makePair(), instanceId: 'replica-b' } as never);

    const receivedOnA: RealtimeWorkspaceEvent[] = [];
    const receivedOnB: RealtimeWorkspaceEvent[] = [];
    busA.subscribe('ws-1', ev => receivedOnA.push(ev));
    busB.subscribe('ws-1', ev => receivedOnB.push(ev));

    const firstEv = busA.publish({
      workspaceId: 'ws-1',
      channel: 'billing',
      action: 'POST',
      actorId: 'u-1',
      path: '/api/v1/invoices',
    });
    const secondEv = busA.publish({
      workspaceId: 'ws-1',
      channel: 'notifications',
      action: 'POST',
      actorId: 'u-1',
      path: '/api/v1/notifications/send',
    });

    // Replica A should NOT duplicate its own published events; Replica B receives both via Pub/Sub
    expect(receivedOnA).toHaveLength(2);
    expect(receivedOnB).toHaveLength(2);
    expect(receivedOnB.map(e => e.id)).toEqual([firstEv.id, secondEv.id]);

    // Ring buffer replay returns only events strictly after Last-Event-ID
    expect(busB.getEventsSince('ws-1', firstEv.id).map(e => e.id)).toEqual([secondEv.id]);

    // End-to-end Last-Event-ID replay over HTTP SSE stream
    const env = loadEnv({ NODE_ENV: 'test' });
    const appBus = new RealtimeEventBus();
    const app = createApp({ env, authStore: new MemoryAuthStore(), realtimeBus: appBus });
    const { cookie, session } = await initWorkspace(app);

    const ev1 = appBus.publish({
      workspaceId: session.workspace.id,
      channel: 'crm',
      action: 'POST',
      actorId: session.user.id,
      path: '/api/v1/customers',
    });
    const ev2 = appBus.publish({
      workspaceId: session.workspace.id,
      channel: 'billing',
      action: 'POST',
      actorId: session.user.id,
      path: '/api/v1/invoices',
    });

    const replayRes = await app.request('/api/v1/events/stream', {
      headers: { cookie, 'last-event-id': ev1.id },
    });
    expect(replayRes.status).toBe(200);
    const reader = replayRes.body!.getReader();
    const decoder = new TextDecoder();
    let collected = '';
    for (let i = 0; i < 3; i += 1) {
      const chunk = await reader.read();
      if (chunk.value) collected += decoder.decode(chunk.value);
      if (collected.includes(ev2.id)) break;
    }
    expect(collected).toContain('event: connected');
    expect(collected).toContain(`id: ${ev2.id}`);
    expect(collected).not.toContain(`id: ${ev1.id}`);
    await reader.cancel();
    busA.close();
    busB.close();
    appBus.close();
  });
});

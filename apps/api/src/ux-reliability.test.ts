import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { parseCsvText } from './routes/data-transfer.js';
import { MemoryAuthStore } from './services/auth-store.js';
import { RealtimeEventBus } from './services/realtime-bus.js';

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
});

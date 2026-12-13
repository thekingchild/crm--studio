import { expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { createDb, type DbClient } from '@crm-studio/db';
import { ReportService } from './services/report-service.js';

const root = 'assistant/collections';
const question = 'How much did we bill and collect in NGN by customer in March 2024?';
async function fixture(db?: DbClient) {
  const app = createApp({ env: loadEnv({ NODE_ENV: 'test' }), db });
  let cookie = '';
  const request = (path: string, body?: unknown, method = body ? 'POST' : 'GET', token = cookie) =>
    app.request('/api/v1/' + path, { method, headers: { cookie: token, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  async function send(path: string, body?: unknown, method?: string) {
    const res = await request(path, body, method);
    const data = await res.json();
    expect(res.ok, path + ' ' + JSON.stringify(data).slice(0, 130)).toBe(true);
    return data;
  }
  const setup = await request('auth/setup', {
    workspaceName: 'Collections',
    adminName: 'Owner',
    adminEmail: 'owner@example.test',
    password: 'StrongPassword1!',
    timezone: 'UTC',
    defaultCurrency: 'NGN',
  });
  cookie = setup.headers.get('set-cookie')!.split(';')[0]!;
  const enable = (feature: string, enabled = true) => send('assistant', { enabled: true, [feature]: enabled }, 'PUT');
  return { app, send, request, enable };
}
async function checkCollections(db?: DbClient) {
  const { send, request, enable } = await fixture(db);
  expect(await send(root)).toMatchObject({ reportQuestions: false, overdueReview: false });
  expect((await request(root + '/preview', { question })).status).toBe(403);
  await enable('reportQuestions');
  expect((await request(root + '/priorities', {})).status).toBe(403);
  const { customer } = await send('customers', { companyName: 'Test Studio' });
  const { invoice } = await send('invoices', {
    customerId: customer.id,
    issueDate: '2024-03-01',
    dueDate: '2024-04-01',
    currency: 'NGN',
    status: 'sent',
    items: [{ name: 'Work', quantity: 1, unitPriceMinor: 12500 }],
  });
  await send('payments/manual', { invoiceId: invoice.id, amountMinor: 3500, method: 'cash', paymentDate: '2024-03-05' });
  const spy = vi.spyOn(ReportService.prototype, 'previewCustomReport');
  try {
    for (const text of [
      'profit in March 2024',
      'billed and profit in March 2024',
      'collections',
      'billed in USD and NGN in March 2024',
      'billed in March 2024 by customer by month',
    ]) {
      expect((await request(root + '/preview', { question: text })).status).toBe(422);
    }
    const plan = await send(root + '/preview', { question });
    expect(plan.query).toMatchObject({
      range: { from: '2024-03-01', to: '2024-03-31' },
      measures: ['invoiced', 'collected'],
      currency: 'NGN',
      groupBy: 'customer',
    });
    const run = { confirmed: true, query: plan.query, token: plan.token };
    expect((await request(root + '/run', { ...run, confirmed: false })).status).toBe(400);
    expect((await request(root + '/run', { ...run, sql: 'ignored' })).status).toBe(400);
    expect((await request(root + '/run', { ...run, query: { ...plan.query, currency: 'USD' } })).status).toBe(409);
    expect(spy).not.toHaveBeenCalled();
    const result = await send(root + '/run', run);
    expect(result.report.rows).toMatchObject([{ values: [12500, 3500], currency: 'NGN', label: 'Test Studio' }]);
    expect(result).toEqual(await send('reports/custom/preview?source=' + encodeURIComponent(JSON.stringify({ query: plan.query }))));
    await enable('overdueReview');
    expect((await request(root + '/run', run)).status).toBe(409);
    const before = await send('invoices');
    const review = await send(root + '/priorities', {});
    expect(review.items).toMatchObject([{ id: invoice.id, balanceDueMinor: 9000, confidence: 'high' }]);
    expect(JSON.stringify(review)).not.toContain(invoice.publicToken);
    expect((await request(root + '/priorities', { action: 'send' })).status).toBe(400);
    expect(await send('invoices')).toEqual(before);
    expect((await send('assistant')).used).toBe(2);
    await send('assistant', { enabled: false }, 'PUT');
    expect((await request(root + '/priorities', {})).status).toBe(403);
    expect((await request(root + '/run', run)).status).toBe(403);
    expect(await send('reports/custom/preview?source=' + encodeURIComponent(JSON.stringify({ query: plan.query })))).toEqual(result);
  } finally {
    spy.mockRestore();
  }
}
it('previews without reading records, runs only the reviewed report and suggests without mutating invoices', () => checkCollections());
it.skipIf(!process.env.COLLECTIONS_ASSISTANT_TEST_DATABASE_URL)(
  'checks totals and priorities against PostgreSQL',
  async () => {
    const { db, queryClient } = createDb(process.env.COLLECTIONS_ASSISTANT_TEST_DATABASE_URL!);
    try {
      await checkCollections(db);
    } finally {
      await queryClient.end();
    }
  },
  30000,
);

it('requires current report, invoice and payment access, rejects keys and binds plans to staff', async () => {
  const { app, send, request, enable } = await fixture();
  await enable('reportQuestions');
  await enable('overdueReview');
  const permissions = ['reports:read', 'invoices:read', 'payments:read'];
  const { role } = await send('roles', { name: 'Analyst', permissions });
  const email = 'reader@example.test';
  const { temporaryPassword } = await send('members/invite', { name: 'Reader', email, roleId: role.id });
  const login = await request('auth/login', { email, password: temporaryPassword }, 'POST', '');
  const reader = login.headers.get('set-cookie')!.split(';')[0]!;
  const response = await request(root + '/preview', { question }, 'POST', reader);
  expect(response.status).toBe(200);
  const { query, token } = await response.json();
  const input = { query, token, confirmed: true };
  expect((await request(root + '/run', input)).status).toBe(409);
  expect((await request(root + '/run', input, 'POST', reader)).status).toBe(200);
  const { plainTextKey } = await send('api-keys', { name: 'Reports', scopes: permissions, rateLimitPerMin: 30 });
  expect((await app.request('/api/v1/' + root, { headers: { authorization: 'Bearer ' + plainTextKey } })).status).toBe(403);
  for (const missing of permissions) {
    await send('roles/' + role.id, { permissions: permissions.filter(p => p !== missing) }, 'PATCH');
    expect((await request(root + '/run', input, 'POST', reader)).status).toBe(403);
    expect((await request(root + '/priorities', {}, 'POST', reader)).status).toBe(403);
  }
  expect((await request(root + '/preview', { question, teamId: role.id })).status).toBe(400);
  expect((await request(root + '/preview', { question: 'Billed in 2024 for "api_key:abc"' })).status).toBe(400);
  expect((await request(root + '/export', {})).status).toBe(404);
  expect((await request(root + '/share', {})).status).toBe(404);
  expect((await send('reports/custom/saved')).reports).toEqual([]);
});

it('shows the observation cutoff and withholds results if access changes while reading', async () => {
  const { send, request, enable } = await fixture();
  await enable('reportQuestions');
  const day = (ago: number) => new Date(Date.now() - ago * 86400000).toISOString().slice(0, 10);
  const plan = await send(root + '/preview', { question: 'Open at day 30 from ' + day(60) + ' to ' + day(0) + ' compared with the previous period' });
  expect(plan.current.to).toBe(day(31));
  expect(plan.previous.to).toBe(day(92));
  expect((await request(root + '/preview', { question: 'Billed from ' + day(30) + ' to ' + day(0) })).status).toBe(422);
  const original = ReportService.prototype.previewCustomReport;
  const spy = vi.spyOn(ReportService.prototype, 'previewCustomReport').mockImplementationOnce(async function (this: ReportService, ...params) {
    const result = await original.apply(this, params);
    await enable('reportQuestions', false);
    return result;
  });
  try {
    expect((await request(root + '/run', { confirmed: true, token: plan.token, query: plan.query })).status).toBe(403);
  } finally {
    spy.mockRestore();
  }
});

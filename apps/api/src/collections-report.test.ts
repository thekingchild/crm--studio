import { expect, it } from 'vitest';
import type { CollectionsReportDto, ReportLedgerDto } from '@crm-studio/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { collectionWindows } from './services/collections-report.js';

it('matches elapsed issue dates across leap day and waits for the entire thirtieth day', () => {
  const range = { from: '2024-02-28', to: '2024-03-02' };
  expect(collectionWindows(range, '2024-03-31')).toMatchObject({
    observedThrough: '2024-03-30',
    requestedDays: 4,
    comparableDays: 2,
    current: { from: '2024-02-28', to: '2024-02-29' },
    previous: { from: '2024-02-24', to: '2024-02-25' },
  });
  expect(collectionWindows(range, '2024-03-29')).toMatchObject({ comparableDays: 0, current: null, previous: null, rows: [] });
});

it('reconciles day-30 collections, refunds, settlement time and exports to readable records in each currency', async () => {
  const app = createApp({ env: loadEnv({ NODE_ENV: 'test' }), pdfRenderer: async () => Buffer.from('%PDF-1.4') });
  let cookie = '';
  async function request(path: string, body?: unknown, auth = cookie) {
    return app.request('/api/v1/' + path, {
      headers: { cookie: auth, 'content-type': 'application/json' },
      method: body ? 'POST' : 'GET',
      body: JSON.stringify(body),
    });
  }
  async function send(path: string, body?: unknown) {
    const res = await request(path, body);
    const data = await res.json();
    expect(res.ok, path + ' ' + JSON.stringify(data).slice(0, 200)).toBe(true);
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
  const { customer } = await send('customers', { companyName: 'Collection customer' });
  const issue = async (issueDate: string, currency = 'NGN', status = 'sent') =>
    (
      await send('invoices', {
        customerId: customer.id,
        issueDate,
        dueDate: '2024-05-01',
        currency,
        status,
        items: [{ name: 'Design', quantity: 1, unitPriceMinor: 10000 }],
      })
    ).invoice.id;
  const pay = async (invoiceId: string, paymentDate: string, amountMinor = 10000) =>
    (await send('payments/manual', { invoiceId, paymentDate, amountMinor, method: 'cash' })).payment.id;
  const first = await issue('2024-03-01');
  await pay(first, '2024-03-31', 6000);
  await pay(first, '2024-03-03', 4000);
  await pay(await issue('2024-03-03'), '2024-03-03');
  const refunded = await issue('2024-03-02');
  const receipt = await pay(refunded, '2024-03-07');
  await send('payments/' + receipt + '/refund', { amountMinor: 1234, reason: 'Partial refund' });
  await pay(await issue('2024-03-01', 'USD'), '2024-04-01');
  await pay(await issue('2024-02-29'), '2024-03-01');
  await issue('2024-02-26');
  await issue('2024-03-04');
  await issue('2024-03-02', 'NGN', 'draft');
  const credited = await issue('2024-03-02');
  const { creditNote } = await send('credit-notes', {
    customerId: customer.id,
    sourceInvoiceId: credited,
    currency: 'NGN',
    reason: 'Credit adjustment',
    items: [{ name: 'Service credit', quantity: 1, unitPriceMinor: 500 }],
  });
  await send('credit-notes/' + creditNote.id + '/apply', { invoiceId: credited, amountMinor: 500 });
  const path = 'reports/collections';
  const query = '?from=2024-03-01&to=2024-03-03';
  const { report }: { report: CollectionsReportDto } = await send(path + query);
  expect(report.previous).toEqual({ from: '2024-02-27', to: '2024-02-29' });
  expect(report.rows).toMatchObject([
    {
      period: 'current',
      currency: 'NGN',
      invoiceCount: 3,
      invoicedMinor: 30000,
      collectedMinor: 28766,
      outstandingMinor: 1234,
      settledCount: 2,
      averageDays: 15,
      totalDays: 30,
      excludedCount: 1,
    },
    { period: 'previous', currency: 'NGN', invoiceCount: 1, collectedMinor: 10000, averageDays: 1 },
    { period: 'current', currency: 'USD', invoiceCount: 1, outstandingMinor: 10000, collectedMinor: 0, averageDays: null },
    { period: 'previous', currency: 'USD', invoiceCount: 0, averageDays: null },
  ]);
  const ledger = async (metric: string, group = 'current:NGN'): Promise<ReportLedgerDto> =>
    (await send(path + '/ledger' + query + '&metric=' + metric + '&group=' + group)).ledger;
  expect(await ledger('excluded')).toMatchObject({ total: 1, rows: [{ id: credited, context: 'Credit applied' }] });
  const collected = await ledger('collected');
  expect(collected.rows.find(r => r.id === receipt)).toMatchObject({ invoiceId: refunded, refundedMinor: 1234, contribution: 8766 });
  for (const [metric, total] of [
    ['invoiced', 30000],
    ['collected', 28766],
    ['outstanding', 1234],
  ] as const) {
    const result = await ledger(metric);
    expect(result.total).toBe(total);
    expect(result.rows.reduce((sum, r) => sum + r.contribution, 0)).toBe(total);
    for (const row of result.rows) expect((await request(row.kind + 's/' + row.id)).ok).toBe(true);
  }
  const average = await ledger('average_days');
  expect(average).toMatchObject({ unit: 'days', total: 15, rowCount: 2 });
  expect(average.rows.map(r => r.contribution)).toEqual([0, 30]);
  expect(await ledger('average_days', 'current:USD')).toMatchObject({ currency: 'USD', total: null, rowCount: 0 });
  expect(await ledger('collected', 'previous:NGN')).toMatchObject({ range: report.previous, total: 10000 });
  for (const format of ['csv', 'html']) {
    const text = await (await request(path + '/export.' + format + query)).text();
    expect(text).toContain('287.66');
    expect(text).toContain('N/A');
    expect(text).toContain('2024-02-27');
  }
  expect((await request(path + '/export.pdf' + query)).status).toBe(200);
  for (const suffix of ['?from=2024-02-30&to=2024-03-01', '?from=2024-03-02&to=2024-03-01', '/ledger' + query + '&metric=collected', '/export.csv'])
    expect((await request(path + suffix)).status).toBe(400);

  const { role } = await send('roles', { name: 'Invoice reviewer', permissions: ['reports:read', 'invoices:read'] });
  const email = 'reader@example.test';
  const { temporaryPassword } = await send('members/invite', { email, name: 'Reviewer', roleId: role.id });
  const login = await request('auth/login', { email, password: temporaryPassword }, '');
  const reader = login.headers.get('set-cookie')!.split(';')[0]!;
  expect((await request('invoices/' + first, undefined, reader)).status).toBe(200);
  for (const suffix of ['', '/ledger', '/export.csv', '/export.html', '/export.pdf'])
    expect((await request(path + suffix + query + '&metric=invoiced&group=current:NGN', undefined, reader)).status).toBe(403);
});

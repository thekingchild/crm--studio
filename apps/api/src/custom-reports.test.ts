import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { customReportSchema, type CustomReportQuery, type InvoiceDto, type SavedReport } from '@crm-studio/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { extractZipEntries } from './lib/zip.js';
import { MemoryPmStore } from './services/pm-store.js';
import { MemoryBillingStore } from './services/billing-store-memory.js';
import { MemoryCrmStore } from './services/crm-store.js';

const query: CustomReportQuery = {
  range: { from: '2024-03-01', to: '2024-03-31' },
  measures: ['invoiced', 'collected', 'outstanding', 'average_days', 'invoices', 'settled'],
  groupBy: 'customer',
  comparison: 'previous',
  currency: 'NGN',
  sort: { by: 'collected', direction: 'desc' },
};
const root = 'reports/custom/';
function source(ref: unknown) {
  return '?source=' + encodeURIComponent(JSON.stringify(ref));
}

it('rejects invalid ranges, arbitrary expressions, duplicate columns, unknown sort fields and injected scope', () => {
  for (const patch of [
    { range: { from: '2024-04-02', to: '2024-04-01' } },
    { measures: ['settled', 'settled'] },
    { measures: ['sum(total)'] },
    { sort: { by: 'excluded', direction: 'asc' } },
    { groupBy: 'user.id' },
    { workspaceId: randomUUID() },
    { currency: '123' },
    { limit: 100000 },
  ])
    expect(customReportSchema.safeParse({ ...query, ...patch }).success).toBe(false);
});

async function fixture() {
  const env = loadEnv({ NODE_ENV: 'test' });
  const pmStore = new MemoryPmStore();
  const crmStore = new MemoryCrmStore(pmStore, env.ENCRYPTION_KEY);
  const billingStore = new MemoryBillingStore(crmStore, pmStore);
  const app = createApp({ env, pmStore, crmStore, billingStore, pdfRenderer: async () => Buffer.from('%PDF-1.4') });
  let cookie = '';
  function request(path: string, body?: unknown, auth = cookie, method = body ? 'POST' : 'GET') {
    return app.request('/api/v1/' + path, { method, body: JSON.stringify(body), headers: { cookie: auth, 'content-type': 'application/json' } });
  }
  async function send(path: string, body?: unknown, auth = cookie, method?: string) {
    const res = await request(path, body, auth, method);
    const data = await res.json();
    expect(res.ok, path + ' ' + JSON.stringify(data).slice(0, 180)).toBe(true);
    return data;
  }
  const setup = await request('auth/setup', {
    workspaceName: 'Custom reports',
    adminName: 'Owner',
    adminEmail: 'owner@example.test',
    password: 'StrongPassword1!',
    timezone: 'UTC',
    defaultCurrency: 'NGN',
  });
  cookie = setup.headers.get('set-cookie')!.split(';')[0]!;
  const { workspace } = await send('auth/me');
  return { app, request, send, workspace, pmStore, billingStore };
}

it('uses the same filters, stable ordering and amounts for previews, ledgers and all downloads', async () => {
  const { request, send } = await fixture();
  for (const [name, amount, currency] of [
    ['=2+2 & <test>', 1234, 'NGN'],
    ['Other', 200, 'NGN'],
    ['Dollars', 450, 'USD'],
  ] as const) {
    const { customer } = await send('customers', { companyName: name });
    const { invoice } = await send('invoices', {
      customerId: customer.id,
      issueDate: '2024-03-01',
      dueDate: '2024-04-01',
      currency,
      status: 'sent',
      items: [{ name: 'Work', quantity: 1, unitPriceMinor: 1234 }],
    });
    await send('payments/manual', { invoiceId: invoice.id, amountMinor: amount, method: 'cash', paymentDate: '2024-03-05' });
  }
  const qs = source({ query });
  const { report } = await send(root + 'preview' + qs);
  expect(report.rows.map((r: { values: number[] }) => r.values)).toEqual([
    [1234, 1234, 0, 4, 1, 1],
    [1234, 200, 1034, null, 1, 0],
    [0, 0, 0, null, 0, 0],
    [0, 0, 0, null, 0, 0],
  ]);
  for (const [i, key] of query.measures.entries()) {
    const { ledger } = await send(root + 'ledger' + qs + '&group=' + report.rows[0].group + '&metric=' + key);
    expect(ledger.total).toBe(report.rows[0].values[i]);
  }
  expect((await request(root + 'ledger' + qs + '&group=' + report.rows[0].group + '&metric=excluded')).status).toBe(400);
  expect((await request(root + 'ledger' + qs + '&group=current:USD&metric=collected')).status).toBe(400);
  const filtered = await send(root + 'preview' + source({ query: { ...query, customer: 'oth', groupBy: 'month', comparison: 'none' } }));
  expect(filtered.report.rows).toMatchObject([{ label: '2024-03', values: [1234, 200, 1034, null, 1, 0] }]);
  const csv = await (await request(root + 'export.csv' + qs)).text();
  expect(csv).toContain("'=2+2");
  expect(csv).toContain('₦12.34,₦12.34,₦0.00,4,1,1');
  const html = await (await request(root + 'export.html' + qs)).text();
  expect(html).toContain('₦12.34');
  expect(html).toContain('&lt;test&gt;');
  expect((await request(root + 'export.pdf' + qs)).status).toBe(200);
  const workbook = await request(root + 'export.xlsx' + qs);
  const parts = await extractZipEntries(Buffer.from(await workbook.arrayBuffer()));
  const sheet = parts.find(part => part.filename === 'xl/worksheets/sheet1.xml')!.data.toString();
  expect(sheet).toContain('>=2+2 &amp; &lt;test&gt;</t>');
  expect(sheet).not.toContain('<f');
  expect(sheet).toContain('<v>12.34</v>');
  expect(sheet).toContain('<v>10.34</v>');
});

it('checks ownership, sharing, revisions, team membership and current source permissions on every read', async () => {
  const { app, request, send, pmStore, workspace } = await fixture();
  const { role } = await send('roles', { name: 'Analyst', permissions: ['reports:read', 'invoices:read', 'payments:read'] });
  const email = 'analyst@example.test';
  const { member, temporaryPassword } = await send('members/invite', { name: 'Reviewer', email, roleId: role.id });
  const login = await request('auth/login', { email, password: temporaryPassword }, '');
  const reader = login.headers.get('set-cookie')!.split(';')[0]!;
  const team = await pmStore.createTeam(workspace.id, member.id, { name: 'Review', description: '', color: 'blue', icon: 'users' });
  const def = { name: 'Invoices', query, teamId: null };
  const { report }: { report: SavedReport } = await send(root + 'saved', def);
  const ref = (r: SavedReport) => source({ id: r.id, revision: r.revision });
  expect((await send(root + 'saved', undefined, reader)).reports).toHaveLength(0);
  expect((await request(root + 'preview' + ref(report), undefined, reader)).status).toBe(404);
  const { plainTextKey } = await send('api-keys', {
    name: 'Scoped report API',
    scopes: ['reports:read', 'invoices:read', 'payments:read'],
    rateLimitPerMin: 30,
  });
  const keyRequest = (url: string) => app.request('/api/v1/' + root + url, { headers: { authorization: 'Bearer ' + plainTextKey } });
  expect((await keyRequest('preview' + source({ query }))).status).toBe(200);
  expect((await keyRequest('saved')).status).toBe(403);
  expect((await keyRequest('export.xlsx' + ref(report))).status).toBe(403);
  const path = root + 'saved/' + report.id;
  const update = { ...def, teamId: team.id, revision: report.revision };
  const shared = (await send(path, update, undefined, 'PUT')).report;
  expect((await request(path, update, undefined, 'PUT')).status).toBe(409);
  expect((await request(root + 'export.csv' + ref(report))).status).toBe(404);
  expect((await send(root + 'saved', undefined, reader)).reports).toMatchObject([{ owned: false, id: report.id }]);
  expect((await request(path, { ...update, revision: shared.revision }, reader, 'PUT')).status).toBe(409);
  expect((await request(root + 'preview' + source({ id: shared.id, revision: shared.revision, query }), undefined, reader)).status).toBe(400);
  for (const action of ['preview', 'export.csv', 'export.xlsx', 'export.html', 'export.pdf'])
    expect((await request(root + action + ref(shared), undefined, reader)).status).toBe(200);
  await pmStore.deleteTeam(workspace.id, team.id);
  expect((await request(root + 'export.xlsx' + ref(shared), undefined, reader)).status).toBe(404);
  const next = await pmStore.createTeam(workspace.id, member.id, { name: 'Review', description: '', color: 'blue', icon: 'users' });
  const current = (await send(path, { ...update, revision: shared.revision, teamId: next.id }, undefined, 'PUT')).report;
  expect((await request(root + 'preview' + ref(current), undefined, reader)).status).toBe(200);
  await send('roles/' + role.id, { permissions: ['reports:read', 'invoices:read'] }, undefined, 'PATCH');
  for (const action of ['saved', 'preview', 'ledger', 'export.csv', 'export.xlsx', 'export.html', 'export.pdf'])
    expect((await request(root + action + ref(current), undefined, reader)).status).toBe(403);
  await send(path + '?revision=' + current.revision, undefined, undefined, 'DELETE');
  expect((await request(root + 'preview' + ref(current))).status).toBe(404);
});

it('rejects oversized results before sorting or exporting any partial totals', async () => {
  const { billingStore, request } = await fixture();
  vi.spyOn(billingStore, 'listInvoices').mockResolvedValue(
    Array.from(
      { length: 101 },
      () =>
        ({
          id: randomUUID(),
          customerId: randomUUID(),
          currency: 'NGN',
          status: 'sent',
          issueDate: '2024-03-10',
          totalMinor: 1,
          amountPaidMinor: 0,
        }) as InvoiceDto,
    ),
  );
  for (const action of ['preview', 'export.csv', 'export.xlsx', 'export.pdf']) expect((await request(root + action + source({ query }))).status).toBe(422);
  const single = source({ query: { ...query, comparison: 'none' } });
  const result = await request(root + 'preview' + single);
  expect((await result.json()).report.rows).toHaveLength(101);
});

import { expect, it, vi } from 'vitest';
import { MemoryCrmStore } from './services/crm-store.js';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
const path = 'dashboard/layouts';
const saved = 'reports/custom/saved';
const query = {
  range: { from: '2024-03-01', to: '2024-03-31' },
  measures: ['invoiced'],
  groupBy: 'currency',
  comparison: 'none',
  sort: { by: 'group', direction: 'asc' },
};
const widgets = [
  { id: 'invoices', width: 'full', dates: { range: '7d' } },
  { id: 'snapshot', width: 'half' },
];
const first = { op: 'save', name: 'Review', version: null, id: null, widgets };
async function fixture() {
  const app = createApp({ env: loadEnv({ NODE_ENV: 'test' }) });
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

  const { role } = await send('roles', { name: 'Reviewer', permissions: ['reports:read', 'invoices:read', 'payments:read'] });
  const email = 'reviewer@example.test';
  const { temporaryPassword } = await send('members/invite', { name: 'Reviewer', email, roleId: role.id });
  const login = await request('auth/login', { email, password: temporaryPassword }, '');
  const reader = login.headers.get('set-cookie')!.split(';')[0]!;
  const read = () => send(path, undefined, reader);
  const put = (data: unknown) => send(path, data, reader, 'PUT');
  return { app, request, send, reader, role, read, put };
}
it('versions personal layouts, retains profile settings and leaves overrides intact on template changes', async () => {
  const { read, put, request, send, reader, role } = await fixture();
  const target = 'dashboard/templates/' + role.id;
  expect((await read()).roles).toEqual([]);
  expect((await request(target, { widgets }, reader, 'PUT')).status).toBe(403);
  await send(target, { widgets: [...widgets, { id: 'support', width: 'full' }] }, undefined, 'PUT');
  expect((await read()).template).toEqual(widgets);
  await put(first);
  const { activeId, version } = await read();
  expect(activeId).toBeTruthy();
  expect((await request(path, first, reader, 'PUT')).status).toBe(409);
  expect((await send(path)).layouts).toEqual([]);
  await send('auth/profile', { prefs: { dashboardWidgets: { showRevenue: false } } }, reader, 'PATCH');
  await send(target, { widgets: [...widgets].reverse() }, undefined, 'PUT');
  expect(await read()).toMatchObject({ activeId, version, layouts: [{ id: activeId, widgets }], template: [widgets[1]] });
  await put({ ...first, id: activeId, version, name: 'Updated' });
  await put({ ...first, version: (await read()).version });
  const two = await read();
  expect(two.layouts).toHaveLength(2);
  await put({ op: 'select', id: null, version: two.version });
  expect((await read()).activeId).toBeNull();
  await put({ op: 'select', id: activeId, version: (await read()).version });
  await put({ op: 'delete', id: activeId, version: (await read()).version });
  expect(await read()).toMatchObject({ activeId: null, layouts: [{ id: two.activeId }] });
  await send(target, { widgets: null }, undefined, 'PUT');
  expect((await read()).template).not.toContainEqual(expect.objectContaining({ id: 'invoices' }));
});
it('rejects invalid widget definitions, injected sources, API keys and conflicting saves', async () => {
  const { request, app, send, reader, role } = await fixture();
  for (const items of [
    [],
    [...widgets, ...widgets],
    [{ id: 'unknown', width: 'third' }],
    [{ ...widgets[0], dates: { range: 'custom', from: '2026-01-01', to: '2025-12-30' } }],
    [{ ...widgets[0], width: 'huge' }],
  ]) {
    expect((await request(path, { ...first, widgets: items }, reader, 'PUT')).status).toBe(400);
  }
  const { report } = await send(saved, { name: 'Private', query, teamId: null });
  const privateWidget = { id: 'report:' + report.id, width: 'full' };
  expect((await request(path, { ...first, widgets: [privateWidget] }, reader, 'PUT')).status).toBe(409);
  expect((await request('dashboard/templates/' + role.id, { widgets: [privateWidget] }, undefined, 'PUT')).status).toBe(403);
  const { plainTextKey } = await send('api-keys', { name: 'Scoped API', scopes: ['reports:read'], rateLimitPerMin: 30 });
  expect((await app.request('/api/v1/' + path, { headers: { authorization: 'Bearer ' + plainTextKey } })).status).toBe(403);
  const writes = await Promise.all([1, 2].map(() => request(path, first, reader, 'PUT')));
  expect(writes.map(r => r.status).sort()).toEqual([200, 409]);
});
it('drops deleted or revoked report references, checks dates and removes figures on role changes', async () => {
  const { reader, request, read, put, send, role } = await fixture();
  const create = async (name: string) => (await send(saved, { name, query, teamId: null }, reader)).report;
  const a = await create('A'),
    b = await create('B');
  await put({ ...first, widgets: [...widgets, ...[a, b].map(r => ({ id: 'report:' + r.id, width: 'half' }))] });
  const preview = (r: typeof a) => 'reports/custom/preview?source=' + encodeURIComponent(JSON.stringify({ id: r.id, revision: r.revision }));
  const range = { from: '2024-01-01', to: '2024-01-31' };
  expect((await send(preview(a) + '&range=custom&' + new URLSearchParams(range), undefined, reader)).report.range).toMatchObject(range);
  expect((await send(preview(a), undefined, reader)).report.range).toMatchObject(query.range);
  expect((await request(preview(a) + '&range=custom&from=bad', undefined, reader)).status).toBe(400);
  await send(saved + '/' + a.id + '?revision=' + a.revision, undefined, reader, 'DELETE');
  expect((await request(preview(a), undefined, reader)).status).toBe(404);
  const after = await read();
  expect(after.layouts[0].widgets).toHaveLength(3);
  expect(JSON.stringify(after)).not.toContain(a.id);
  await send('roles/' + role.id, { permissions: ['reports:read', 'projects:read'] }, undefined, 'PATCH');
  const restricted = await read();
  expect(restricted.reports).toEqual([]);
  expect(restricted.layouts[0].widgets).toEqual([widgets[1]]);
  expect(restricted.available).not.toContain('deadlines');
  expect((await request(preview(b), undefined, reader)).status).toBe(403);
  const { summary } = await send('dashboard/summary', undefined, reader);
  expect(summary.finance).toBeFalsy();
  expect(summary.projects.myOpenTasks).toBe(0);
});

it('keeps issue and due dates independent and accounts for older amounts on long trends', async () => {
  const { send, reader } = await fixture();
  const { customer } = await send('customers', { companyName: 'Review' });
  for (const issueDate of ['2020-01-01', '2024-02-14', '2024-03-05']) {
    await send('invoices', {
      customerId: customer.id,
      issueDate,
      dueDate: '2024-04-01',
      currency: 'NGN',
      status: 'sent',
      items: [{ name: 'Work', quantity: 1, unitPriceMinor: 1234 }],
    });
  }
  const finance = async (from: string, to: string) =>
    (await send('dashboard/summary?range=custom&section=finance&from=' + from + '&to=' + to, undefined, reader)).summary.finance;
  const partial = await finance('2024-02-15', '2024-04-01');
  expect(partial.invoicedMinor).toBe(1234);
  expect(partial.monthlyCashflow.map((bucket: { invoicedMinor: number }) => bucket.invoicedMinor)).toEqual([0, 1234, 0]);
  expect(partial.upcomingDueInvoices).toHaveLength(3);
  const long = await finance('2020-01-01', '2024-03-31');
  expect(long.upcomingDueInvoices).toEqual([]);
  expect(long.monthlyCashflow.reduce((sum: number, b: { invoicedMinor: number }) => sum + b.invoicedMinor, 0)).toBe(3702);
});

it('selects indicators with the current role and never calculates profit from a single permitted input', async () => {
  const { send, reader, role, read } = await fixture();
  const summary = async () => (await send('dashboard/summary', undefined, reader)).summary;
  const owner = (await send('dashboard/summary')).summary;
  expect(owner.indicators.slice(0, 5)).toEqual(['collections', 'receivables', 'pipeline', 'profit', 'customers']);
  expect(owner.finance.netProfitMinor).toBe(0);
  expect(owner.unavailable).toEqual([]);
  const analyst = await summary();
  expect(analyst.indicators).toEqual(['collections', 'receivables']);
  expect(analyst.finance).not.toHaveProperty('netProfitMinor');
  await send('roles/' + role.id, { permissions: ['expenses:read'] }, undefined, 'PATCH');
  expect((await read()).available).toContain('metrics');
  const costs = await summary();
  expect(costs.indicators).toEqual(['expenses']);
  expect(costs.finance).not.toHaveProperty('netProfitMinor');
  await send('roles/' + role.id, { permissions: ['projects:read', 'tasks:read', 'tickets:read'] }, undefined, 'PATCH');
  expect((await summary()).indicators).toEqual(['projects', 'tasks', 'tickets']);
});

it('distinguishes a failed pipeline read from an empty workspace and recovers on retry', async () => {
  const { send } = await fixture();
  const pipeline = vi.spyOn(MemoryCrmStore.prototype, 'getPipelineBootstrap').mockRejectedValueOnce(new Error('internal error'));
  try {
    const { summary } = await send('dashboard/summary');
    expect(summary.unavailable).toEqual(['crm']);
    expect(summary).not.toHaveProperty('crm');
    expect(summary.indicators).toContain('pipeline');
    expect(summary.finance.netCollectedMinor).toBe(0);
    expect(JSON.stringify(summary)).not.toContain('internal error');
    const retry = await send('dashboard/summary');
    expect(retry.summary.unavailable).toEqual([]);
    expect(retry.summary.crm.pipelineValueMinor).toBe(0);
  } finally {
    pipeline.mockRestore();
  }
});

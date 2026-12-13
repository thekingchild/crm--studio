import { expect, it, vi } from 'vitest';
import { MemoryCrmStore } from './services/crm-store.js';
import { createDb, type DbClient } from '@crm-studio/db';
import type { ContractDto, HelpdeskTicketDto, PaymentDto, StaffDashboardSummaryDto } from '@crm-studio/shared';
import { MemoryHelpdeskStore } from './services/helpdesk-store.js';
import { MemoryEngagementStore } from './services/engagement-store-memory.js';
import { PaymentService } from './services/payment-service.js';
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
async function fixture(db?: DbClient, timezone = 'UTC') {
  const app = createApp({ db, env: loadEnv({ NODE_ENV: 'test' }) });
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
    timezone,
    defaultCurrency: 'NGN',
  });
  const { user } = await setup.json();
  cookie = setup.headers.get('set-cookie')!.split(';')[0]!;

  const { role } = await send('roles', { name: 'Reviewer', permissions: ['reports:read', 'invoices:read', 'payments:read'] });
  const email = 'reviewer@example.test';
  const { temporaryPassword } = await send('members/invite', { name: 'Reviewer', email, roleId: role.id });
  const login = await request('auth/login', { email, password: temporaryPassword }, '');
  const reader = login.headers.get('set-cookie')!.split(';')[0]!;
  const read = () => send(path, undefined, reader);
  const put = (data: unknown) => send(path, data, reader, 'PUT');
  const summary = async (auth?: string): Promise<StaffDashboardSummaryDto> => (await send('dashboard/summary?range=7d', undefined, auth)).summary;
  return { app, request, send, reader, role, read, put, user, summary };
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

it('keeps current overdue balances apart from future and paid invoices across a workspace midnight', async () => {
  const { send, summary, reader, role } = await fixture(undefined, 'Africa/Lagos');
  const { customer } = await send('customers', { companyName: 'Today QA' });
  const invoice = async (dueDate: string, amount: number) =>
    (
      await send('invoices', {
        customerId: customer.id,
        issueDate: '2025-03-01',
        dueDate,
        currency: 'NGN',
        status: 'sent',
        items: [{ name: 'Design', quantity: 1, unitPriceMinor: amount }],
      })
    ).invoice;
  const first = await invoice('2025-03-10', 18_000_000);
  await invoice('2025-03-15', 25_000_000);
  await invoice('2025-03-16', 32_000_000);
  const paid = await invoice('2025-03-12', 44000);
  await send('payments/manual', { invoiceId: paid.id, amountMinor: 44000, method: 'cash', reference: 'receipt' });
  const now = new Date('2025-03-15T23:00:00Z');
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(now);
    const data = await summary();
    expect(data.finance).toMatchObject({ outstandingArMinor: 75_000_000, overdueArMinor: 43_000_000, overdueCount: 2 });
    expect(data.actionCenter).toMatchObject([
      { id: 'finance-overdue-invoices', count: 2, scope: 'team', date: '2025-03-10', amounts: [{ currency: 'NGN', amountMinor: 43_000_000 }] },
    ]);
    vi.setSystemTime(new Date('2025-03-15T22:59:59Z'));
    expect((await summary()).actionCenter[0]?.count).toBe(1);
  } finally {
    vi.useRealTimers();
  }
  await send('payments/manual', { invoiceId: first.id, amountMinor: 12_000_000, method: 'cash', reference: 'partial' });
  expect((await summary(reader)).actionCenter[0]?.amounts).toEqual([{ currency: 'NGN', amountMinor: 63_000_000 }]);
  await send('roles/' + role.id, { permissions: ['payments:read'] }, undefined, 'PATCH');
  expect((await summary(reader)).actionCenter).toEqual([]);
});

async function leadAlerts(db?: DbClient) {
  const { send, user, summary, role, reader, read } = await fixture(db);
  const { pipeline, stages } = await send('leads/pipeline');
  const dueAt = '2020-01-01T00:30:00.000Z';
  const { lead } = await send('leads', { stageId: stages[0].id, pipelineId: pipeline.id, name: 'Follow up', nextFollowUpAt: dueAt });
  const input = {
    kind: 'follow-up',
    title: 'Contact lead',
    ownerId: user.id,
    timezone: 'America/Los_Angeles',
    dueAt,
    status: 'open',
    reminderMinutes: null,
    outcome: '',
  };
  const { id } = await send('sales/activities', { ...input, leadId: lead.id, customerId: null });
  expect((await summary()).actionCenter).toMatchObject([{ count: 1, scope: 'mine', date: '2019-12-31', route: 'leads' }]);
  expect((await summary(reader)).actionCenter).toEqual([]);
  await send('roles/' + role.id, { permissions: ['leads:read'] }, undefined, 'PATCH');
  expect((await read()).available).toContain('attention');
  expect((await summary(reader)).actionCenter).toMatchObject([{ count: 1, scope: 'team' }]);
  await send('sales/activities/' + id, { ...input, version: 1, status: 'completed' }, undefined, 'PATCH');
  expect((await summary()).actionCenter).toEqual([]);
  return send;
}
it('uses CRM01 owners and excludes a duplicate legacy reminder after completion', () => leadAlerts());
async function checkEstimates(send: Awaited<ReturnType<typeof leadAlerts>>) {
  const { project } = await send('projects', { name: 'Design', key: 'DSN' });
  const { task } = await send('tasks', { projectId: project.id, title: 'Prototype', estimateMinutes: 0 });
  expect(task.estimateMinutes).toBe(0);
  for (const estimateMinutes of [45, null]) {
    const updated = await send('tasks/' + task.id, { estimateMinutes }, undefined, 'PATCH');
    expect(updated.task.estimateMinutes).toBe(estimateMinutes);
    expect((await send('workspace/bootstrap')).tasks).toContainEqual(expect.objectContaining({ id: task.id, estimateMinutes }));
  }
}
it('distinguishes zero, estimated and unestimated work after reload', async () => {
  const { send, request } = await fixture();
  await checkEstimates(send);
  const { project } = await send('projects', { name: 'Delivery', key: 'DEL' });
  for (const estimateMinutes of [-1, 0.5, 2147483648]) {
    expect((await request('tasks', { projectId: project.id, title: 'Review', estimateMinutes })).status).toBe(400);
  }
});
const database = process.env.DASHBOARD_TEST_DATABASE_URL;
it.runIf(database)('reads the same lead schedule from a disposable migrated PostgreSQL database', async () => {
  const { db, queryClient } = createDb(database!);
  try {
    await checkEstimates(await leadAlerts(db));
  } finally {
    await queryClient.end();
  }
});

it('sorts urgent work by date, preserves currencies and shows a breached ticket only once', async () => {
  const { send, summary, user, reader, role } = await fixture();
  const { project } = await send('projects', { name: 'Work', key: 'DUE' });
  for (const [title, assigneeId, status] of [
    ['Personal', user.id, 'todo'],
    ['Unassigned', null, 'review'],
    ['Done', user.id, 'done'],
  ]) {
    await send('tasks', { projectId: project.id, title, assigneeId, status, dueDate: '2020-01-01' });
  }
  const ticket = {
    id: 'breach',
    priority: 'urgent',
    status: 'open',
    assignedToId: user.id,
    slaFirstResponseDueAt: '2021-05-01T01:00:00Z',
    slaResolutionDueAt: '2021-05-02T02:00:00Z',
    createdAt: '2021-04-30T00:00:00Z',
  };
  const tickets = vi
    .spyOn(MemoryHelpdeskStore.prototype, 'listTickets')
    .mockResolvedValue([
      ticket,
      { ...ticket, id: 'closed', status: 'closed' },
      { ...ticket, id: 'paused', priority: 'low', firstResponseAt: ticket.slaFirstResponseDueAt, slaPausedAt: ticket.createdAt },
    ] as HelpdeskTicketDto[]);
  const pending = { id: 'ngn', createdAt: ticket.createdAt, status: 'pending_verification', currency: 'NGN', amountMinor: 12000 };
  const proofs = vi
    .spyOn(PaymentService.prototype, 'listPayments')
    .mockResolvedValue([
      pending,
      { ...pending, id: 'usd', currency: 'USD', amountMinor: 345 },
      { ...pending, id: 'rejected', status: 'rejected' },
    ] as PaymentDto[]);
  const endDate = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const contract = { id: 'expiring', status: 'signed', endDate, currency: 'USD', valueMinor: 2345 };
  const contracts = vi
    .spyOn(MemoryEngagementStore.prototype, 'listContracts')
    .mockResolvedValue([
      contract,
      { ...contract, id: 'ended', status: 'terminated' },
      { ...contract, id: 'stale', status: 'expiring_soon', endDate: '2001-01-01' },
    ] as ContractDto[]);
  try {
    const data = await summary();
    expect(data.unavailable).toEqual([]);
    expect(data.actionCenter.map(a => a.route)).toEqual(['mytasks', 'tasks', 'helpdesk', 'payments', 'contracts']);
    expect(data.actionCenter.map(a => a.scope)).toEqual(['mine', 'team', 'mine', 'team', 'team']);
    expect(data.actionCenter[2]).toMatchObject({ count: 1, date: '2021-05-01' });
    expect(data.actionCenter[3]).toMatchObject({
      count: 2,
      amounts: [
        { currency: 'NGN', amountMinor: 12000 },
        { currency: 'USD', amountMinor: 345 },
      ],
    });
    expect(data.actionCenter[4]).toMatchObject({ count: 1, date: endDate, amounts: [{ currency: 'USD', amountMinor: 2345 }] });
    expect((await summary(reader)).actionCenter).toEqual([]);
    await send('roles/' + role.id, { permissions: ['payments:approve'] }, undefined, 'PATCH');
    expect((await summary(reader)).actionCenter).toEqual([]);
  } finally {
    tickets.mockRestore();
    proofs.mockRestore();
    contracts.mockRestore();
  }
});

it('replays the selected summary rules for linked records, preserving periods, currencies and live permissions', async () => {
  const { send, request, reader, role } = await fixture();
  const { customer } = await send('customers', { companyName: 'Selection' });
  const issueDate = '2024-02-29';
  const ids: string[] = [];
  for (const [dueDate, unitPriceMinor] of [
    ['2024-03-02', 18_000_000],
    ['2024-03-03', 25_000_000],
    ['2099-03-04', 32_000_000],
  ] as const) {
    const { invoice } = await send('invoices', {
      customerId: customer.id,
      issueDate,
      dueDate,
      currency: 'NGN',
      status: 'sent',
      items: [{ name: 'Review', quantity: 1, unitPriceMinor }],
    });
    ids.push(invoice.id);
  }
  const alert = 'dashboard/records?dashboard=finance-overdue-invoices&scope=team';
  const selected = await send(alert, undefined, reader);
  expect(selected.rows.map((row: { id: string }) => row.id).sort()).toEqual(ids.slice(0, 2).sort());
  expect(selected.rows.reduce((sum: number, row: { amount: { amountMinor: number } }) => sum + row.amount.amountMinor, 0)).toBe(43_000_000);
  expect((await send(alert + '&currency=USD', undefined, reader)).rows).toEqual([]);
  expect((await send('dashboard/records?dashboard=receivables&base=NGN', undefined, reader)).rows).toHaveLength(3);
  const period = '&range=custom&from=2024-02-01&to=2024-03-31&base=NGN';
  const { summary } = await send('dashboard/summary?section=finance' + period, undefined, reader);
  const bucket = summary.finance.monthlyCashflow[0];
  const issued = await send('dashboard/records?dashboard=invoiced' + period + '&bucket=' + bucket.month, undefined, reader);
  expect(issued.rows.reduce((sum: number, row: { amount: { baseMinor: number } }) => sum + row.amount.baseMinor, 0)).toBe(bucket.invoicedMinor);
  expect((await send('dashboard/records?dashboard=invoices' + period + '&status=overdue', undefined, reader)).rows).toHaveLength(2);
  expect((await request('dashboard/records?dashboard=invoices&from=bad', undefined, reader)).status).toBe(400);
  expect((await request('dashboard/records?dashboard=receivables&base=USD', undefined, reader)).status).toBe(409);
  expect((await request(alert + '&id=' + ids[2], undefined, reader)).status).toBe(400);
  expect((await request('dashboard/records?dashboard=finance-pending-proofs&scope=team', undefined, reader)).status).toBe(403);
  await send('payments/manual', { invoiceId: ids[0], amountMinor: 18_000_000, method: 'cash', reference: 'settled' });
  expect((await send(alert, undefined, reader)).rows).toMatchObject([{ id: ids[1] }]);
  await send('roles/' + role.id, { permissions: ['payments:read'] }, undefined, 'PATCH');
  const denied = await request(alert, undefined, reader);
  expect(denied.status).toBe(403);
  expect(await denied.text()).not.toContain(ids[1]);
});

it('scopes dashboard selections by assignment, task distribution and pipeline stage', async () => {
  const { send, user } = await fixture();
  const { project } = await send('projects', { name: 'Assignments', key: 'SEL' });
  for (const [title, assigneeId, status] of [
    ['Mine', user.id, 'todo'],
    ['Team', null, 'review'],
    ['Completed', user.id, 'done'],
  ]) {
    await send('tasks', { projectId: project.id, title, assigneeId, status, priority: 'high', dueDate: '2020-01-01' });
  }
  const tasks = 'dashboard/records?dashboard=pm-overdue-tasks&scope=';
  expect((await send(tasks + 'mine')).rows).toMatchObject([{ label: expect.stringContaining('Mine') }]);
  expect((await send(tasks + 'team')).rows).toMatchObject([{ label: expect.stringContaining('Team') }]);
  const period = '&range=all&from=1970-01-01&to=2099-12-31';
  const distribution = 'dashboard/records?dashboard=distribution' + period;
  expect((await send(distribution + '&priority=high')).rows).toHaveLength(2);
  expect((await send(distribution + '&status=done')).rows).toMatchObject([{ status: 'done' }]);
  const { pipeline, stages } = await send('leads/pipeline');
  const { lead } = await send('leads', { stageId: stages[0].id, pipelineId: pipeline.id, name: 'Pipeline', currency: 'NGN', valueMinor: 30_000 });
  const leads = 'dashboard/records?dashboard=pipeline' + period + '&stage=';
  const selected = await send(leads + stages[0].id);
  expect(selected.stageName).toBe(stages[0].name);
  expect(selected.rows).toMatchObject([{ id: lead.id, amount: { baseMinor: 30_000 } }]);
  expect((await send(leads + stages[1].id)).rows).toEqual([]);
});

it('applies private project membership before task-only bootstrap, Home totals and record links', async () => {
  const { send, role, reader, summary } = await fixture();
  const { project } = await send('projects', { name: 'Private launch', key: 'HID', isPrivate: true });
  const { task } = await send('tasks', { projectId: project.id, title: 'Restricted item', dueDate: '2020-01-01' });
  expect((await send('dashboard/records?dashboard=tasks')).rows).toMatchObject([{ id: task.id }]);
  for (const permissions of [['tasks:read'], ['tasks:read', 'projects:read']]) {
    await send('roles/' + role.id, { permissions }, undefined, 'PATCH');
    expect(await send('workspace/bootstrap', undefined, reader)).toMatchObject({ projects: [], tasks: [], activity: [] });
    expect((await summary(reader)).projects).toMatchObject({ totalOpenTasks: 0, overdueTasks: 0, activeProjects: 0 });
    expect((await send('dashboard/records?dashboard=tasks', undefined, reader)).rows).toEqual([]);
    expect((await send('dashboard/records?dashboard=pm-overdue-tasks&scope=team', undefined, reader)).rows).toEqual([]);
  }
});

it('rechecks customer and invoice grants for customer concentration, opportunity forecasts and their records', async () => {
  const { send, request, reader, role, user } = await fixture();
  const { customer } = await send('customers', { companyName: 'First', joinedDate: '2020-01-01' });
  const { customer: another } = await send('customers', { companyName: 'Other' });
  for (const customerId of [customer.id, customer.id, another.id])
    await send('invoices', {
      customerId,
      issueDate: '2024-01-05',
      dueDate: '2024-02-01',
      currency: 'NGN',
      status: 'sent',
      items: [{ name: 'Work', quantity: 1, unitPriceMinor: 1234 }],
    });
  const { stages } = await send('leads/pipeline');
  const today = new Date().toISOString().slice(0, 10);
  const { deal } = await send('sales/deals', {
    customerId: customer.id,
    leadId: null,
    projectId: null,
    proposalId: null,
    name: 'Follow up',
    stageId: stages[0].id,
    expectedClose: today,
    valueMinor: 1234,
    currency: 'NGN',
    ownerId: user.id,
  });
  const dates = 'range=custom&from=2024-01-01&to=2024-01-31';
  const byCustomer = 'dashboard/records?dashboard=invoiced&currency=NGN&customer=' + customer.id + '&' + dates;
  const closures = 'dashboard/records?dashboard=closures&currency=NGN';
  const insights = async (token?: string) => (await send('dashboard/summary?section=crm&' + dates, undefined, token)).summary.crm.followUps;
  expect((await insights()).revenue[0]).toMatchObject({
    totalMinor: 3702,
    active: 2,
    top: [
      { id: customer.id, amountMinor: 2468 },
      { id: another.id, amountMinor: 1234 },
    ],
  });
  expect((await send(byCustomer)).rows).toHaveLength(2);
  expect((await send(closures)).rows).toMatchObject([{ id: deal.id }]);
  expect((await request(byCustomer, undefined, reader)).status).toBe(403);
  await send('roles/' + role.id, { permissions: ['leads:read', 'customers:read'] }, undefined, 'PATCH');
  expect((await insights(reader)).revenue).toBeUndefined();
  expect((await send(closures, undefined, reader)).rows).toEqual([]);
  expect((await request(byCustomer, undefined, reader)).status).toBe(403);
  await send('roles/' + role.id, { permissions: ['customers:read', 'invoices:read'] }, undefined, 'PATCH');
  expect((await send(byCustomer, undefined, reader)).rows).toHaveLength(2);
  expect((await insights(reader)).closures).toBeUndefined();
  expect((await request(closures, undefined, reader)).status).toBe(403);
});

it('versions wide and narrow indicator choices together and rechecks hidden indicators on role changes', async () => {
  const { read, put, request, send, reader, role } = await fixture();
  const due = { id: 'receivables', placement: 'pin', width: 'double' };
  const cash = { id: 'collections', placement: 'hide', width: 'single' };
  const metrics = { id: 'metrics', width: 'full', figures: [due, cash] };
  const compact = {
    ...metrics,
    figures: [
      { ...cash, placement: 'pin' },
      { ...due, placement: 'more' },
    ],
  };
  const dates = { range: 'custom', from: '2024-02-01', to: '2024-02-29' };
  const save = { ...first, widgets: [...widgets, metrics], narrow: [compact], dates };
  await put(save);
  const { activeId, version } = await read();
  await send('dashboard/templates/' + role.id, { widgets: [{ ...metrics, figures: [due, { ...cash, id: 'profit' }] }] }, undefined, 'PUT');
  expect(await read()).toMatchObject({
    activeId,
    version,
    layouts: [{ widgets: save.widgets, narrow: [compact], dates }],
    template: [{ ...metrics, figures: [due] }],
  });
  await send('roles/' + role.id, { permissions: ['invoices:read'] }, undefined, 'PATCH');
  expect((await read()).layouts[0]).toEqual({
    id: activeId,
    name: first.name,
    dates,
    widgets: [...widgets, { ...metrics, figures: [due] }],
    narrow: [{ ...compact, figures: [{ ...due, placement: 'more' }] }],
  });
  const update = { ...save, id: activeId, version };
  expect((await request(path, update, reader, 'PUT')).status).toBe(409);
  await send('roles/' + role.id, { permissions: ['invoices:read', 'payments:read'] }, undefined, 'PATCH');
  expect((await read()).layouts[0]).toMatchObject({ widgets: save.widgets, narrow: [compact] });
  const competing = await Promise.all([update, { ...update, dates: { range: '7d' } }].map(command => request(path, command, reader, 'PUT')));
  expect(competing.map(response => response.status).sort()).toEqual([200, 409]);
  await put({ ...first, id: activeId, version: (await read()).version });
  expect((await read()).layouts[0]).toEqual({ id: activeId, name: first.name, widgets });
});

it('validates indicators and permissions even on the inactive narrow layout', async () => {
  const { request, reader } = await fixture();
  const figure = { id: 'collections', placement: 'hide', width: 'full' };
  const metrics = { id: 'metrics', width: 'full', figures: [figure] };
  for (const narrow of [
    [],
    [metrics, metrics],
    [{ ...metrics, id: 'snapshot' }],
    [{ ...metrics, figures: [figure, figure] }],
    [{ ...metrics, figures: [{ ...figure, id: 'unknown' }] }],
  ]) {
    expect((await request(path, { ...first, narrow }, reader, 'PUT')).status).toBe(400);
  }
  expect((await request(path, { ...first, dates: { range: 'global' } }, reader, 'PUT')).status).toBe(400);
  expect((await request(path, { ...first, narrow: [{ ...metrics, figures: [{ ...figure, id: 'profit' }] }] }, reader, 'PUT')).status).toBe(409);
});

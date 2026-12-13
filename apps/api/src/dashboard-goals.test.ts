import { randomUUID } from 'node:crypto';
import type { DashboardGoals, GoalMetric, LeadStageDto } from '@crm-studio/shared';
import { afterEach, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';

const goals = 'dashboard/goals';
const common = { month: '2024-03', currency: 'NGN', version: null };
const initial = { ...common, key: 'revenue', target: 12500 };
afterEach(() => {
  vi.useRealTimers();
});

async function fixture() {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2024-03-31T22:59:59Z'));
  const app = createApp({ env: loadEnv({ NODE_ENV: 'test' }) });
  let cookie = '';
  async function send(path: string, body?: unknown, method = body ? 'POST' : 'GET', session = cookie, status?: number) {
    const res = await app.request('/api/v1/' + path, { headers: { cookie: session, 'content-type': 'application/json' }, method, body: JSON.stringify(body) });
    const result = await res.json();
    expect(status ? res.status === status : res.ok, path + ' ' + res.status + ' ' + JSON.stringify(result).slice(0, 180)).toBe(true);
    if (path === 'auth/setup') cookie = res.headers.get('set-cookie')!.split(';')[0]!;
    if (path === 'auth/login') return res.headers.get('set-cookie')!.split(';')[0]!;
    if (path === goals) expect(res.headers.get('cache-control')).toContain('no-store');
    return result;
  }
  const { user } = await send('auth/setup', {
    workspaceName: 'Example',
    adminName: 'Owner',
    adminEmail: 'owner@example.test',
    password: 'StrongPassword1!',
    timezone: 'Africa/Lagos',
    defaultCurrency: 'NGN',
  });
  const read = async (session = cookie): Promise<DashboardGoals> => send(goals, undefined, 'GET', session);
  const row = (result: DashboardGoals, key: GoalMetric) => result.rows.find(r => r.key === key);
  return { app, send, user, read, row };
}

it('distinguishes goals from missing baselines, checks stale versions and rolls over at workspace midnight', async () => {
  const { read, row, send } = await fixture();
  const start = await read();
  expect(start).toMatchObject({ month: '2024-03', previous: { from: '2024-02-01', to: '2024-02-29' }, version: null });
  expect(row(start, 'conversion')).toMatchObject({ actual: null, target: null });
  expect(row(start, 'retention')).toMatchObject({ actual: null, target: null });
  expect(row(start, 'collections')).toMatchObject({ actual: 0, target: null });
  for (const bad of [{ target: -1 }, { target: 0.1 }, { key: 'conversion', target: 10001 }, { key: 'myWins' }, { currency: 'NGN', ownerId: 'other' }])
    await send(goals, { ...initial, ...bad }, 'PUT', undefined, 400);
  await send(goals, { ...initial, currency: 'USD' }, 'PUT', undefined, 409);
  await send(goals, { ...initial, target: 0 }, 'PUT');
  const first = await read();
  expect(row(first, 'revenue')?.target).toBe(0);
  await send(goals, initial, 'PUT', undefined, 409);
  await send(goals, { ...initial, version: first.version }, 'PUT');
  const second = await read();
  expect(row(second, 'revenue')?.target).toBe(12500);
  await send(goals, { ...initial, target: null, version: second.version }, 'PUT');
  expect(row(await read(), 'revenue')?.target).toBe(null);
  await send(goals, { ...initial, version: (await read()).version }, 'PUT');
  vi.setSystemTime(new Date('2024-03-31T23:00:00Z'));
  const next = await read();
  expect(next).toMatchObject({ month: '2024-04', version: null });
  expect(row(next, 'revenue')?.target).toBeNull();
  await send(goals, initial, 'PUT', undefined, 409);
});

it('matches the invoice cohort, net receipts, CRM06 targets and FIN11 budgets without mixing currencies or double counting', async () => {
  const { read, row, send, user } = await fixture();
  const customer = async (companyName: string) => (await send('customers', { companyName })).customer.id;
  const a = await customer('Returning'),
    b = await customer('Former');
  async function invoice(customerId: string, day: string, currency = 'NGN') {
    return (
      await send('invoices', {
        customerId,
        issueDate: day,
        dueDate: day,
        currency,
        status: 'sent',
        items: [{ name: 'Design', quantity: 1, unitPriceMinor: 10000 }],
      })
    ).invoice;
  }
  const earlier = await invoice(a, '2024-02-29');
  await invoice(b, '2024-02-01');
  await invoice(a, '2024-03-01');
  await invoice(a, '2024-03-10');
  await invoice(b, '2024-03-11', 'USD');
  await send('payments/manual', { invoiceId: earlier.id, method: 'cash', paymentDate: '2024-03-02', amountMinor: 2000 });
  const { stages } = (await send('leads/pipeline')) as { stages: LeadStageDto[] };
  for (const status of ['win', 'lose']) {
    const { deal } = await send('sales/deals', {
      name: status,
      leadId: null,
      customerId: a,
      projectId: null,
      proposalId: null,
      ownerId: user.id,
      stageId: stages[0]!.id,
      currency: 'NGN',
      expectedClose: '2024-04-01',
      valueMinor: 15000,
    });
    await send(
      'sales/deals/' + deal.id,
      { action: status, version: 1, lossReason: 'Timing', stageId: stages.find(s => (status === 'win' ? s.isWon : s.isLost))!.id },
      'PATCH',
    );
  }
  await send('sales/targets', { ownerId: user.id, currency: 'NGN', start: '2024-03-01', period: 'month', amountMinor: 10000 }, 'PUT');
  const { project } = await send('projects', { name: 'Completed', key: 'DEL', dueDate: '2024-03-12', status: 'complete' });
  await send('projects', { name: 'Later', key: 'MAY', dueDate: '2024-05-12', status: 'complete' });
  await send('projects', { name: 'Incomplete', key: 'ACT', dueDate: '2024-03-12' });
  await send('accounting/accounts');
  const scope = { month: '2024-03', currency: 'NGN', basis: 'native' };
  await send('accounting/budgets', {
    ...scope,
    targets: [{ unitId: project.id, incomeMinor: 30000, expenseMinor: 0 }],
    baseVersion: 0,
    reason: 'Monthly plan',
    requestId: randomUUID(),
    allocations: [],
  });
  const budget = await send('accounting/budgets?' + new URLSearchParams(scope));
  await send(goals, initial, 'PUT');
  const data = await read();
  expect(row(data, 'revenue')).toMatchObject({ actual: 20000, target: 12500 });
  expect(row(data, 'collections')?.actual).toBe(2000);
  expect(row(data, 'retention')).toMatchObject({ actual: 5000, sample: { count: 1, total: 2 } });
  expect(row(data, 'conversion')).toMatchObject({ actual: 5000, sample: { count: 1, total: 2 } });
  expect(row(data, 'delivery')?.actual).toBe(1);
  expect(row(data, 'myWins')).toMatchObject({ actual: 15000, target: 10000 });
  expect(row(data, 'projectIncome')).toMatchObject({
    actual: budget.postings.reduce((acc: number, p: { incomeMinor: number }) => acc + p.incomeMinor, 0),
    target: 30000,
  });
  expect(row(data, 'departmentIncome')).toBeUndefined();
  const records = 'dashboard/records?range=custom&from=2024-03-01&to=2024-03-31&dashboard=';
  expect((await send(records + 'deliveries')).rows).toMatchObject([{ id: project.id }]);
  expect((await send(records + 'myWins&currency=NGN')).rows).toMatchObject([{ label: 'win', amount: { amountMinor: 15000 } }]);
});

it('checks target edits and data reads against current permissions and refuses API keys', async () => {
  const { app, send, read } = await fixture();
  const { role } = await send('roles', { name: 'Billing observer', permissions: ['invoices:read'] });
  const email = 'reader@example.test';
  const { temporaryPassword } = await send('members/invite', { email, name: 'Reader', roleId: role.id });
  const reader = await send('auth/login', { email, password: temporaryPassword }, 'POST', '');
  await send(goals, initial, 'PUT', reader, 403);
  const { plainTextKey } = await send('api-keys', { name: 'Observer', scopes: ['invoices:read'], rateLimitPerMin: 30 });
  expect((await app.request('/api/v1/' + goals, { headers: { authorization: 'Bearer ' + plainTextKey } })).status).toBe(403);
  await send(goals, initial, 'PUT');
  expect(await read(reader)).toMatchObject({ manage: false, rows: [{ key: 'revenue', target: 12500 }] });
  await send('roles/' + role.id, { permissions: ['workspace:manage', 'invoices:read'] }, 'PATCH');
  await send(goals, { ...initial, key: 'retention', target: 5000 }, 'PUT', reader, 403);
  await send('roles/' + role.id, { permissions: ['reports:read'] }, 'PATCH');
  await send(goals, undefined, 'GET', reader, 403);
});

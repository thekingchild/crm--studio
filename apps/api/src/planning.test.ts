import { expect, it } from 'vitest';
import { createDb, eq, workspaces } from '@crm-studio/db';
import { compareBudget, planningPercentBps, type BudgetReview } from '@crm-studio/shared';
import { forecast } from './services/planning.js';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';

it('parses percentages exactly and preserves a split when a journal is reversed', () => {
  expect(['0', '33.33', '100.00', '100.01', '9.001', '-1'].map(planningPercentBps)).toEqual([0, 3333, 10000, null, null, null]);
  const posting = { journalId: 'posted', voucher: 'A', date: '2026-12-01', projectId: null, reversalOfId: null, incomeMinor: 0, expenseMinor: 101 };
  const units = ['one', 'two', 'three'].map(id => ({ id, name: id, kind: 'project' as const, teamId: null }));
  const result = compareBudget(units, [posting, { ...posting, journalId: 'reverse', reversalOfId: 'posted', expenseMinor: -101 }], {
    targets: [],
    allocations: [{ journalId: 'posted', shares: units.map((unit, index) => ({ unitId: unit.id, bps: index === 2 ? 3334 : 3333 })) }],
  });
  expect(result.breakdown[0]?.parts.map(p => p.expenseMinor)).toEqual([34, 33, 34]);
  expect(result.projects.items.map(p => p.expenseMinor)).toEqual([0, 0, 0]);
  expect(result.departments.totals.expenseMinor).toBe(0);
});
it('caps installments at unpaid balances and rounds expected collections cumulatively', () => {
  const result = forecast(
    {
      opening: 0,
      pending: 0,
      bills: [],
      invoices: [
        {
          id: 'document',
          invoiceNumber: 'INV',
          totalMinor: 3,
          amountPaidMinor: 1,
          balanceDueMinor: 2,
          dueDate: '2026-12-31',
          paymentSchedule: [1, 2, 3].map(day => ({ label: String(day), amountMinor: 1, status: 'pending', dueDate: '2026-12-0' + day })),
        },
      ],
    },
    { currency: 'NGN', days: 31, delayDays: 0, collectionBps: 5000, openingMinor: null },
    'NGN',
    '2026-12-01',
  );
  expect(result.movements.map(m => m.due)).toEqual(['2026-12-02', '2026-12-03']);
  expect(result.collectionsMinor).toBe(1);
});
async function exercise(postgres: boolean) {
  const database = postgres ? createDb(process.env.SUPPLEMENT_TEST_DATABASE_URL!) : null;
  const app = createApp({ env: loadEnv({ NODE_ENV: 'test' }), ...(database ? { db: database.db } : {}) });
  let cookie = '',
    ws = '';
  async function send(url: string, body?: unknown, status = 200, auth = cookie) {
    const res = await app.request('/api/v1/' + url, {
      method: !body ? 'GET' : url === 'accounting/period-lock' ? 'PUT' : 'POST',
      headers: { cookie: auth, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    expect(res.status, url + ' ' + JSON.stringify(data).slice(0, 260)).toBe(status);
    return { data, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '' };
  }
  try {
    cookie = (
      await send(
        'auth/setup',
        {
          workspaceName: 'Planning fixture',
          adminName: 'Owner',
          adminEmail: 'owner@example.test',
          password: 'StrongPassword1!',
          timezone: 'Africa/Lagos',
          defaultCurrency: 'NGN',
        },
        201,
      )
    ).cookie;
    ws = (await send('auth/me')).data.workspace.id;
    const today = new Date().toISOString().slice(0, 10);
    const month = today.slice(0, 7);
    const due = new Date(Date.now() - 86400000 * 2).toISOString().slice(0, 10);
    const team = (await send('teams', { name: 'Studio' }, 201)).data.team;
    const project = (await send('projects', { name: 'Design', key: 'DES', teamId: team.id }, 201)).data.project;
    const projectB = (await send('projects', { name: 'Research', key: 'RES' }, 201)).data.project;
    const { customer } = (await send('customers', { companyName: 'Planning customer', currency: 'NGN' }, 201)).data;
    const client = {
      customerId: customer.id,
      projectId: project.id,
      status: 'sent',
      currency: 'NGN',
      issueDate: today,
      dueDate: today,
      items: [{ name: 'Service', quantity: 1, unitPriceMinor: 30000, taxRateIds: [] }],
    };
    const invoice = (await send('invoices', client, 201)).data.invoice;
    await send('invoices', { ...client, status: 'draft' }, 201);
    await send('invoices', { ...client, currency: 'USD', exchangeRateMicros: 2000000 }, 201);
    const { role } = (
      await send('roles', { name: 'Budget reader', permissions: ['accounting:read', 'projects:read', 'expenses:approve', 'expenses:read'] }, 201)
    ).data;
    const email = 'reader@example.test';
    const { temporaryPassword } = (await send('members/invite', { name: 'Budget reader', email, roleId: role.id }, 201)).data;
    const reader = (await send('auth/login', { email, password: temporaryPassword }, 200, '')).cookie;
    const expense = (
      await send(
        'expenses',
        { title: 'Printing', vendor: 'Supplier', currency: 'NGN', expenseDate: today, dueOn: today, paymentMode: 'accounts_payable', amountMinor: 10001 },
        201,
      )
    ).data.expense;
    await send('expenses/' + expense.id + '/status', { status: 'approved' }, 200, reader);
    const accounts = 'accounting/accounts';
    const scope = { month, currency: 'NGN', basis: 'native' };
    const path = 'accounting/budgets';
    const read = async (currency = 'NGN', basis = 'native', version = ''): Promise<BudgetReview> =>
      (await send(path + '?month=' + month + '&currency=' + currency + '&basis=' + basis + version)).data;
    await send(path, undefined, 401, '');
    await send(accounts);
    const first = await read();
    expect(first.postings).toHaveLength(2);
    const cost = first.postings.find(p => p.expenseMinor === 10001)!;
    expect(cost).toBeDefined();
    const target = { unitId: project.id, incomeMinor: 40000, expenseMinor: 6000 };
    const body = {
      ...scope,
      targets: [target, { ...target, unitId: team.id }],
      baseVersion: 0,
      reason: 'Approved plan',
      requestId: crypto.randomUUID(),
      allocations: [
        {
          journalId: cost.journalId,
          shares: [
            { unitId: project.id, bps: 5000 },
            { unitId: projectB.id, bps: 5000 },
          ],
        },
      ],
    };
    await send(path, body, 403, reader);
    await send(path, { ...body, targets: [{ ...target, unitId: crypto.randomUUID() }] }, 400);
    await send(path, { ...body, allocations: [{ journalId: cost.journalId, shares: [{ unitId: project.id, bps: 5000 }] }] }, 400);
    const [a, b] = await Promise.all([send(path, body, 201), send(path, body, 201)]);
    expect(a.data).toEqual(b.data);
    await send(path, { ...body, requestId: crypto.randomUUID() }, 409);
    await send(path, { ...body, baseVersion: 1, requestId: crypto.randomUUID(), targets: [{ ...target, incomeMinor: 50000 }] }, 201);
    const old = await read('NGN', 'native', '&version=1');
    expect(old.version?.targets[0]?.incomeMinor).toBe(40000);
    expect((await read()).version?.targets[0]?.incomeMinor).toBe(50000);
    const actual = compareBudget(old.units, old.postings, old.version!);
    expect(actual.projects.totals).toMatchObject({ incomeMinor: 30000, expenseMinor: 10001 });
    expect(actual.departments.items.find(row => row.unitId === team.id)).toMatchObject({ expenseMinor: 5001, incomeMinor: 30000 });
    expect(actual.projects.items.find(row => row.unitId === projectB.id)?.expenseMinor).toBe(5000);
    expect((await read('USD')).postings.map(p => p.incomeMinor)).toEqual([30000]);
    expect((await read('NGN', 'booked')).postings.reduce((n, p) => n + p.incomeMinor, 0)).toBe(90000);
    await send(path + '?month=' + month + '&currency=USD&basis=booked', undefined, 400);
    const cash = 'accounting/cash-forecast';
    const options = { currency: 'NGN', days: 30, delayDays: 0, collectionBps: 8000, openingMinor: null };
    await send(cash, options, 403, reader);
    await send(cash, { ...options, currency: 'USD' }, 400);
    expect((await send(cash, { ...options, currency: 'USD', openingMinor: 500 })).data).toMatchObject({
      billsMinor: 0,
      collectionsMinor: 24000,
      closingMinor: 24500,
    });
    expect((await send(cash, options)).data).toMatchObject({ openingMinor: 0, billsMinor: 10001, collectionsMinor: 24000, closingMinor: 13999 });
    await send('payments/manual', { invoiceId: invoice.id, paymentDate: today, amountMinor: 30000 }, 201);
    await send(
      'expenses/' + expense.id + '/vendor-payments',
      { requestId: crypto.randomUUID(), amountMinor: 3000, postingDate: today, method: 'cash', reference: 'V1' },
      201,
    );
    await send(accounts);
    const settled = (await send(cash, options)).data;
    expect(settled).toMatchObject({ openingMinor: 27000, billsMinor: 7001, collectionsMinor: 0, closingMinor: 19999 });
    expect(settled.movements).toHaveLength(1);
    expect((await read()).postings).toHaveLength(2);
    await send('invoices', { ...client, issueDate: due, dueDate: due }, 201);
    expect((await send(cash, { ...options, delayDays: 1 })).data.overdueInMinor).toBe(30000);
    expect((await send(cash, { ...options, delayDays: 60 })).data.collectionsMinor).toBe(0);
  } finally {
    if (database) {
      if (ws) await database.db.delete(workspaces).where(eq(workspaces.id, ws));
      await database.queryClient.end();
    }
  }
}
it('versions budgets, splits posted expenses once and drops paid invoices from collections', () => exercise(false));
it.skipIf(!process.env.SUPPLEMENT_TEST_DATABASE_URL)('reconciles planning with PostgreSQL journals and live balances', () => exercise(true), 45000);

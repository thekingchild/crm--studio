import { accountingAccountSchema } from '@crm-studio/shared';
import { MemoryAccountingStore } from './services/accounting-store.js';
import { AccountingService } from './services/accounting-service.js';
import { expect, it } from 'vitest';
import { createDb, eq, workspaces } from '@crm-studio/db';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';

async function exercise(postgres: boolean) {
  const database = postgres ? createDb(process.env.SUPPLEMENT_TEST_DATABASE_URL!) : null;
  const app = createApp({ env: loadEnv({ NODE_ENV: 'test' }), ...(database ? { db: database.db } : {}) });
  let cookie = '',
    ws = '';
  async function send(url: string, body?: unknown, status = 200, auth = cookie) {
    const res = await app.request('/api/v1/' + url, {
      method: !body ? 'GET' : url === 'accounting/payment-mapping' ? 'PUT' : 'POST',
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
          workspaceName: 'Channel fixture',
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
    const mapping = 'accounting/payment-mapping';
    const chart = async () => (await send('accounting/accounts')).data.accounts as { number: string; id: string; balanceMinor: number }[];
    const original = await chart();
    const acct = (n: string) => original.find(a => a.number === n)!.id;
    const add = async (number: string, name: string, parent: string, accountClass = 'asset') =>
      (await send('accounting/accounts', { number, name, accountClass, parentId: acct(parent) }, 201)).data.account.id;
    const first = await add('1202', 'First bank', '1200'),
      second = await add('1203', 'Second bank', '1200');
    const clearing = await add('1221', 'Paystack clearing', '1200');
    const fee = await add('5121', 'Paystack fees', '5100', 'expense');
    const channel = (await send('payments/offline-methods', { name: 'Bank A', methodType: 'bank_transfer', currency: 'NGN' }, 201)).data.method;
    const { routes } = (await send(mapping)).data;
    routes.offline[channel.id] = first;
    routes.paystack = { bankId: first, clearingId: clearing, feeId: fee };
    const body = { revision: 0, routes, reason: 'Map bank and Paystack' };
    await send(mapping, { ...body, routes: { ...routes, bankId: crypto.randomUUID() } }, 409);
    await send(mapping, { ...body, routes: { ...routes, bankId: clearing } }, 409);
    const { role } = (await send('roles', { name: 'Review only', permissions: ['accounting:read', 'expenses:read', 'expenses:approve'] }, 201)).data;
    const email = 'reviewer@example.test';
    const { temporaryPassword } = (await send('members/invite', { email, name: 'User', roleId: role.id }, 201)).data;
    const reader = (await send('auth/login', { email, password: temporaryPassword }, 200, '')).cookie;
    await send(mapping, body, 403, reader);

    const setActive = async (isActive: boolean) => {
      const response = await app.request('/api/v1/payments/offline-methods/' + channel.id, {
        method: 'PATCH',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ isActive }),
      });
      expect(response.status).toBe(200);
    };
    await setActive(false);
    await send(mapping, body, 409);
    await setActive(true);
    await send(mapping, body);
    await send(mapping, body, 409);
    for (const method of ['PATCH', 'DELETE']) {
      const response = await app.request('/api/v1/payments/offline-methods/' + channel.id, {
        method,
        headers: { cookie, 'content-type': 'application/json' },
        body: method === 'PATCH' ? JSON.stringify({ currency: 'USD' }) : undefined,
      });
      expect(response.status).toBe(409);
    }
    const { customer } = (await send('customers', { companyName: 'Buyer', currency: 'NGN' }, 201)).data;
    const { invoice } = (
      await send(
        'invoices',
        {
          customerId: customer.id,
          currency: 'NGN',
          status: 'sent',
          issueDate: today,
          dueDate: today,
          items: [{ name: 'Design', quantity: 1, unitPriceMinor: 50000 }],
        },
        201,
      )
    ).data;
    const payment = { invoiceId: invoice.id, method: 'bank_transfer', offlineMethodId: channel.id, amountMinor: 30000, paymentDate: today };
    await send('payments/manual', { ...payment, offlineMethodId: crypto.randomUUID() }, 400);
    await send('payments/manual', { ...payment, amountMinor: 50001 }, 400);
    await send(
      'payments/lump-sum',
      {
        customerId: customer.id,
        method: 'bank_transfer',
        offlineMethodId: channel.id,
        paymentDate: today,
        currency: 'NGN',
        totalAmountMinor: 60000,
        allocations: [
          { invoiceId: invoice.id, amountMinor: 30000 },
          { invoiceId: invoice.id, amountMinor: 30000 },
        ],
      },
      400,
    );
    const receipt = (await send('payments/manual', payment, 201)).data.payment;
    routes.offline[channel.id] = second;
    await send(mapping, { ...body, revision: 1 });
    const balance = async (id: string) => (await chart()).find(a => a.id === id)!.balanceMinor;
    expect(await balance(first)).toBe(30000);
    await send('payments/' + receipt.id + '/refund', { requestId: crypto.randomUUID(), amountMinor: 5000, reason: 'Review correction' });
    expect(await balance(first)).toBe(25000);
    const posted = 'accounting/payment-postings/' + receipt.id;
    await send(posted, undefined, 403, reader);
    const { data: entries } = await send(posted);
    expect(entries).toHaveLength(2);
    for (const entry of entries) expect(entry.lines).toContainEqual(expect.objectContaining({ account: '1202 · First bank' }));
    await send('payments/manual', { ...payment, amountMinor: 20000 }, 201);
    expect(await balance(second)).toBe(20000);
    const bill = {
      vendor: 'Vendor',
      title: 'Project cost',
      amountMinor: 3000,
      expenseDate: today,
      currency: 'NGN',
      paymentMode: 'bank_transfer',
      bankAccountId: second,
    };
    await send('expenses', { ...bill, bankAccountId: clearing }, 400);
    const approve = async (input: unknown) => {
      const { expense } = (await send('expenses', input, 201)).data;
      await send('expenses/' + expense.id + '/status', { status: 'approved' }, 200, reader);
      return expense.id;
    };
    await approve(bill);
    const supplier = await approve({ ...bill, paymentMode: 'accounts_payable', bankAccountId: null, dueOn: today });
    await send(
      'expenses/' + supplier + '/vendor-payments',
      { requestId: crypto.randomUUID(), bankAccountId: first, postingDate: today, method: 'bank_transfer', reference: 'BANK-A', amountMinor: 1000 },
      201,
    );
    expect(await balance(second)).toBe(17000);
    expect(await balance(first)).toBe(24000);
    const forecast = (await send('accounting/cash-forecast', { currency: 'NGN', days: 30, delayDays: 0, collectionBps: 10000, openingMinor: null })).data;
    expect(forecast.openingMinor).toBe(41000);
    expect(forecast.openingAccounts).toContainEqual(expect.objectContaining({ id: first, balanceMinor: 24000 }));

    const draft = (await send('expenses', { ...bill, status: 'draft' }, 201)).data.expense;
    const statusPath = 'expenses/' + draft.id + '/status';
    const immediate = { status: 'submitted', approveNow: true };
    await send(statusPath, immediate, 403, reader);
    const approved = (await send(statusPath, immediate)).data.expense;
    expect(approved.status).toBe('approved');
    expect(approved.decisions.slice(-2).map((d: { to: string }) => d.to)).toEqual(['submitted', 'approved']);
    await send(statusPath, immediate, 409);
    expect(await balance(second)).toBe(14000);
    const asset = {
      action: 'acquire',
      tag: 'FA-13',
      name: 'Scanner',
      evidence: 'Invoice',
      policy: 'monthly',
      policyReference: 'Review',
      rounding: 'cumulative_half_up',
      acquiredOn: today,
      inService: today,
      lifeMonths: 2,
      costMinor: 10000,
      residualMinor: 0,
      costId: acct('1740'),
      accumulatedId: acct('1780'),
      expenseId: acct('5110'),
      source: { kind: 'purchase', paymentId: first },
    };
    const { token } = (await send('accounting/assets/preview', asset)).data;
    await send('accounting/assets', { token, command: asset, requestId: crypto.randomUUID() }, 201);
    expect(await balance(first)).toBe(14000);
    await send(
      'payments/lump-sum',
      {
        customerId: customer.id,
        method: 'bank_transfer',
        offlineMethodId: channel.id,
        totalAmountMinor: 7000,
        currency: 'NGN',
        paymentDate: today,
        allocations: [{ invoiceId: invoice.id, amountMinor: 5000 }],
        createCreditForOverpayment: true,
      },
      201,
    );
    expect(await balance(second)).toBe(21000);
  } finally {
    if (database) {
      if (ws) await database.db.delete(workspaces).where(eq(workspaces.id, ws));
      await database.queryClient.end();
    }
  }
}
it('routes receipts, overpayments, refunds, expenses, bills and acquisitions to the selected bank', () => exercise(false), 15000);
it.skipIf(!process.env.SUPPLEMENT_TEST_DATABASE_URL)(
  'freezes PostgreSQL payment routes before posting and restores the original refund bank',
  () => exercise(true),
  45000,
);

it('keeps Flutterwave fees, clearing and bank distinct from Paystack across a queued remap', async () => {
  const store = new MemoryAccountingStore();
  const service = new AccountingService(store);
  const ws = { id: crypto.randomUUID(), defaultCurrency: 'NGN' };
  const actor = crypto.randomUUID();
  const { routes } = await service.paymentMapping(ws);
  const add = async (number: string, name: string, accountClass = 'asset') =>
    (await service.saveAccount(ws, accountingAccountSchema.parse({ number, name, accountClass }))).id;
  const bankId = await add('1202', 'Settlement bank');
  const feeId = await add('5121', 'Flutterwave fees', 'expense');
  const clearingId = await add('1222', 'Flutterwave clearing');
  const flutterwave = { bankId, feeId, clearingId };
  await service.updatePaymentMapping(ws, { revision: 0, routes: { ...routes, flutterwave }, reason: 'Separate Flutterwave' }, actor);
  const id = crypto.randomUUID();
  store.enqueue(
    {
      id,
      workspaceId: ws.id,
      sourceId: crypto.randomUUID(),
      sourceType: 'payment',
      currency: 'NGN',
      postingDate: '2026-01-01',
      voucher: 'FLW',
      createdAt: new Date().toISOString(),
      effectivePostingDate: null,
      error: null,
      processedAt: null,
      exchangeRateMicros: null,
      effects: [
        { account: 'clearing', amount: '9700' },
        { account: 'fee', amount: '300' },
        { account: 'receivable', amount: '-10000' },
      ],
    },
    'flutterwave',
  );
  await service.updatePaymentMapping(ws, { revision: 1, routes, reason: 'Return to system accounts' }, actor);
  expect((await service.processEvents(ws)).failed).toBe(0);
  const lines = (await store.read(ws.id)).journals.get(id)?.lines;
  expect(lines).toContainEqual(expect.objectContaining({ accountId: feeId, debitMinor: 300 }));
  expect(lines).toContainEqual(expect.objectContaining({ accountId: clearingId, settlementBankId: bankId, debitMinor: 9700 }));
});

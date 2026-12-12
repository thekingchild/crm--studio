import { expect, it } from 'vitest';
import { createDb, eq, workspaces } from '@crm-studio/db';
import { formatFxRate, fxMinor, parseFxRate, type AccountingAccountDto, type AccountingLineDto, type FxPreview } from '@crm-studio/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';

it('converts between scales and preserves half units without floating point rates', () => {
  expect(parseFxRate('1500.000001')).toBe(1500000001);
  expect(formatFxRate(1500000000)).toBe('1500');
  expect(parseFxRate('1.0000001')).toBeNull();
  expect(parseFxRate('1e3')).toBeNull();
  expect(fxMinor(-1n, 500000n, 'USD', 'NGN')).toBe(-1n);
  expect(fxMinor(1n, 1500000n, 'UGX', 'NGN')).toBe(150n);
  expect(fxMinor(9007199254740991n, 1000001n, 'USD', 'NGN')).toBe(9007208261940246n);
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
          workspaceName: 'FX fixture',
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
    const through = new Date().toISOString().slice(0, 10);
    const { customer } = (await send('customers', { companyName: 'FX client', currency: 'USD' }, 201)).data;
    const doc = {
      customerId: customer.id,
      currency: 'USD',
      issueDate: through,
      exchangeRateMicros: 1500000000,
      items: [{ name: 'Services', quantity: 1, unitPriceMinor: 10000, taxRateIds: [] }],
    };
    const { invoice } = (await send('invoices', { ...doc, status: 'sent' }, 201)).data;
    const fx = 'accounting/fx/';
    const query = { through, currency: 'USD', rateMicros: 1600000000 };
    const preview = async (rateMicros = query.rateMicros): Promise<FxPreview> => (await send(fx + 'preview', { ...query, rateMicros })).data;
    const balances = async (date = through) => {
      const rows: AccountingAccountDto[] = (await send('accounting/accounts?asOf=' + date)).data.accounts;
      return Object.fromEntries(rows.map(r => [r.systemKey, r.balanceMinor]));
    };
    const pay = (amountMinor: number, settlementRateMicros: number, status = 201) =>
      send('payments/manual', { invoiceId: invoice.id, amountMinor, settlementRateMicros, paymentDate: through }, status);
    await pay(100, 0, 400);
    await send(fx + 'preview', { ...query, currency: 'NGN' }, 409);
    await balances();
    const first = await preview();
    expect(first.positions[0]).toMatchObject({ nativeMinor: 10000, bookedMinor: 15000000, adjustmentMinor: 1000000 });
    const payment = (await pay(4000, 1600000000)).data.payment;
    await pay(1000, 1400000000);
    expect(await balances()).toMatchObject({ receivable: 7500000, bank: 7800000, realizedFx: -300000 });
    const submit = (token: string, status = 201, auth = cookie) => send(fx + 'revalue', { ...query, token, reason: 'Closing rate reviewed' }, status, auth);
    await submit(first.token, 409);
    const credit = (
      await send(
        'credit-notes',
        { ...doc, exchangeRateMicros: 1550000000, items: [{ name: 'Discount', quantity: 1, unitPriceMinor: 1000, taxRateIds: [] }] },
        201,
      )
    ).data.creditNote;
    await send('credit-notes/' + credit.id + '/apply', { invoiceId: invoice.id, amountMinor: 1000 }, 201);
    expect(await balances()).toMatchObject({ receivable: 6000000, customerCredit: 0, realizedFx: -350000 });
    for (const amountMinor of [1234, 2766]) {
      await send('payments/' + payment.id + '/refund', { requestId: crypto.randomUUID(), amountMinor, reason: 'Reverse receipt' });
    }
    expect(await balances()).toMatchObject({ receivable: 12000000, bank: 1400000, realizedFx: 50000 });
    const before = await preview();
    expect(before.movements).toHaveLength(5);
    expect(before.positions[0]).toMatchObject({ nativeMinor: 8000, bookedMinor: 12000000, adjustmentMinor: 800000 });
    const { role } = (await send('roles', { name: 'Observer', permissions: ['accounting:read', 'expenses:approve', 'expenses:read'] }, 201)).data;
    const email = 'observer@example.test';
    const { temporaryPassword } = (await send('members/invite', { name: 'Observer', roleId: role.id, email }, 201)).data;
    const reader = (await send('auth/login', { email, password: temporaryPassword }, 200, '')).cookie;
    await submit(before.token, 403, reader);
    const result = (await submit(before.token)).data;
    expect(result.reversal.reversalOfId).toBe(result.journal.id);
    for (const j of [result.journal, result.reversal]) expect(j.lines.reduce((n: number, l: AccountingLineDto) => n + l.debitMinor - l.creditMinor, 0)).toBe(0);
    await submit(before.token, 409);
    expect((await preview()).positions[0]?.adjustmentMinor).toBe(0);
    expect(await balances()).toMatchObject({ receivable: 12800000, unrealizedFx: -800000 });
    expect(await balances(before.reversalDate)).toMatchObject({ receivable: 12000000, unrealizedFx: 0 });
    const revised = await preview(1550000000);
    expect(revised.positions[0]?.adjustmentMinor).toBe(-400000);
    await send(fx + 'revalue', { ...query, rateMicros: revised.rateMicros, token: revised.token, reason: 'Revised rate' }, 201);
    expect(await balances()).toMatchObject({ receivable: 12400000, unrealizedFx: -400000 });
    await send('billing/currencies');
    const { expense } = (
      await send(
        'expenses',
        {
          vendor: 'Exchange vendor',
          title: 'Consulting',
          currency: 'USD',
          expenseDate: through,
          dueOn: through,
          amountMinor: 1000,
          paymentMode: 'accounts_payable',
        },
        201,
      )
    ).data;
    const bill = 'expenses/' + expense.id;
    await send(bill + '/status', { status: 'approved' }, 200, reader);
    const payout = {
      amountMinor: 500,
      postingDate: through,
      reference: 'V-USD',
      method: 'cash',
      requestId: crypto.randomUUID(),
      settlementRateMicros: 1650000000,
    };
    await send(bill + '/vendor-payments', payout, 201);
    await send(bill + '/vendor-payments', payout, 201);
    await send(bill + '/vendor-payments', { ...payout, settlementRateMicros: 1600000000 }, 409);
    expect(await balances()).toMatchObject({ payable: -800000, cash: -825000, realizedFx: 75000 });
    expect((await preview()).positions).toContainEqual(expect.objectContaining({ nativeMinor: -500, bookedMinor: -800000, adjustmentMinor: 0 }));
    // One receipt for two cents at 0.5 base units yields exactly one base cent.
    const allocations = [];
    for (let i = 0; i < 2; i++) {
      const tiny = (
        await send(
          'invoices',
          { ...doc, status: 'sent', currency: 'EUR', exchangeRateMicros: 1000000, items: [{ name: 'Tiny', quantity: 1, unitPriceMinor: 1 }] },
          201,
        )
      ).data.invoice;
      allocations.push({ invoiceId: tiny.id, amountMinor: 1 });
    }
    await send(
      'payments/lump-sum',
      { customerId: customer.id, currency: 'EUR', method: 'cash', settlementRateMicros: 500000, totalAmountMinor: 2, paymentDate: through, allocations },
      201,
    );
    expect(await balances()).toMatchObject({ cash: -824999, realizedFx: 75001 });
    const small = (await send(fx + 'preview', { ...query, currency: 'EUR' })).data;
    expect(small.positions).toHaveLength(0);
    expect(small.movements).toHaveLength(2);
    const lock = 'accounting/period-lock';
    const { snapshot, revision } = (await send(lock + '/preview?through=' + through)).data;
    expect(snapshot.debitMinor).toEqual(snapshot.creditMinor);
    await send(lock, { action: 'close', reason: 'Reconciled', through, revision, token: snapshot.token, checkBank: false });
    await submit((await preview()).token, 409);
  } finally {
    if (database) {
      if (ws) await database.db.delete(workspaces).where(eq(workspaces.id, ws));
      await database.queryClient.end();
    }
  }
}
it('reconciles partial payments, credits, refunds and correcting revaluations in memory', () => exercise(false));
it.skipIf(!process.env.SUPPLEMENT_TEST_DATABASE_URL)('reconciles cross-rate receipts and credits in PostgreSQL', () => exercise(true), 30000);

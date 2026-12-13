import { expect, it, vi } from 'vitest';
import type { StaffDashboardFinanceSection } from '@crm-studio/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { dashboardConverter } from './services/dashboard-finance.js';

it('converts zero-decimal currencies once and never treats an unknown rate as parity', () => {
  const rates = new Map([
    ['XOF', 2_000_000],
    ['NGN', 1_000_000],
  ]);
  const missing = new Set<string>();
  const convert = dashboardConverter('NGN', rates, missing);
  expect(convert(15, 'XOF')).toBe(3000);
  expect(dashboardConverter('XOF', rates)(-300, 'NGN')).toBe(-2);
  expect(convert(500, 'CAD')).toBe(0);
  expect(missing).toEqual(new Set(['CAD']));
});

it('separates invoice settlement from net receipts and reconciles forecasts, aging and cash flows with the source ledgers', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-04-01T09:00:00Z'));
  try {
    const app = createApp({ env: loadEnv({ NODE_ENV: 'test' }), pdfRenderer: async () => Buffer.from('%PDF-1.4') });
    let cookie = '';
    async function send(path: string, body?: unknown, method = body ? 'POST' : 'GET') {
      const response = await app.request('/api/v1/' + path, {
        headers: { cookie, 'content-type': 'application/json' },
        method,
        body: JSON.stringify(body),
      });
      const result = await response.json();
      expect(response.ok, path + ' ' + JSON.stringify(result).slice(0, 180)).toBe(true);
      if (path === 'auth/setup' || path === 'auth/login') cookie = response.headers.get('set-cookie')!.split(';')[0]!;
      return result;
    }
    await send('auth/setup', {
      workspaceName: 'Finance',
      adminName: 'Owner',
      adminEmail: 'owner@example.test',
      password: 'StrongPassword1!',
      timezone: 'UTC',
      defaultCurrency: 'NGN',
    });
    const { customer } = await send('customers', { companyName: 'Design' });
    const customerId = customer.id;
    const dates = '?from=2026-03-01&to=2026-03-31';
    const dashboard = async (): Promise<StaffDashboardFinanceSection> =>
      (await send('dashboard/summary' + dates + '&range=custom&section=finance')).summary.finance;
    expect(await dashboard()).toMatchObject({ settlement: { issued: 0, settled: 0 }, collectionRatePct: null });
    await send('billing/currencies', { code: 'XOF', symbol: 'CFA', name: 'CFA franc', decimals: 0, exchangeRateMicros: 2_000_000 }, 'PUT');
    const issue = async (dueDate: string, currency = 'NGN', issueDate = '2026-03-01', status = 'sent') =>
      (
        await send('invoices', {
          customerId,
          issueDate,
          dueDate,
          currency,
          status,
          ...(currency === 'CAD' ? { exchangeRateMicros: 1_200_000 } : {}),
          items: [{ name: 'Design', quantity: 1, unitPriceMinor: 10000 }],
        })
      ).invoice.id;
    const pay = async (invoiceId: string, amountMinor = 10000) =>
      (await send('payments/manual', { invoiceId, amountMinor, paymentDate: '2026-03-15', method: 'cash' })).payment.id;
    await pay(await issue('2026-02-03', 'NGN', '2026-01-01'));
    await pay(await issue('2026-03-11'));
    await pay(await issue('2026-03-02'), 4000);
    const reversed = await pay(await issue('2026-03-01'));
    await send('payments/' + reversed + '/refund', { amountMinor: 1234, reason: 'Correction' });
    const credited = await issue('2026-03-16');
    const { creditNote } = await send('credit-notes', {
      customerId,
      sourceInvoiceId: credited,
      currency: 'NGN',
      reason: 'Credit adjustment',
      items: [{ name: 'Credit', quantity: 1, unitPriceMinor: 10000 }],
    });
    await send('credit-notes/' + creditNote.id + '/apply', { invoiceId: credited, amountMinor: 10000 });
    await issue('2026-03-29', 'NGN', '2026-03-01', 'draft');
    await issue('2026-05-01');
    await issue('2026-05-31');
    await issue('2026-04-20', 'XOF');
    await issue('2026-04-21', 'CAD');
    await send('expenses', { title: 'Design expense', amountMinor: 1000, currency: 'NGN', expenseDate: '2026-03-28' });
    await send('accounting/accounts');
    const result = await dashboard();
    expect(result).toMatchObject({
      settlement: { issued: 8, settled: 2 },
      collectionRatePct: 25,
      netCollectedMinor: 32766,
      invoicedMinor: 2060000,
      expensesMinor: 1000,
      netProfitMinor: 31766,
      aging: { days1To30Minor: 6000, days31To60Minor: 1234, currentMinor: 2020000, totalOutstandingMinor: 2027234 },
    });
    expect(result.byCurrency).toContainEqual(expect.objectContaining({ currency: 'CAD', missingRate: true, invoicedMinor: 10000 }));
    expect(result.byCurrency).toContainEqual(expect.objectContaining({ currency: 'XOF', missingRate: false, invoicedMinor: 10000 }));
    const revenue = (await send('reports/revenue-mrr' + dates)).report;
    expect(revenue.missingRates).toEqual(['CAD']);
    expect(result.invoiceStatusMissingRates).toEqual(['CAD']);
    for (const [report, metric, total] of [
      ['revenue-mrr', 'invoiced', result.invoicedMinor],
      ['revenue-mrr', 'collected', result.netCollectedMinor],
      ['income-expenses', 'expenses', result.expensesMinor],
      ['income-expenses', 'profit', result.netProfitMinor],
      ['ar-aging', 'balance', result.outstandingArMinor],
    ] as const) {
      const { ledger } = await send('reports/' + report + '/ledger' + dates + '&metric=' + metric);
      expect(ledger.total).toBe(total);
      expect(ledger.rows.reduce((sum: number, row: { contribution: number }) => sum + row.contribution, 0)).toBe(total);
    }
    for (const format of ['html', 'csv']) {
      const response = await app.request('/api/v1/reports/revenue-mrr/export.' + format + dates, { headers: { cookie } });
      expect(await response.text()).toMatch(/Missing exchange rates[\s\S]*CAD/);
    }
    expect(revenue.totals.invoicedMinor).toBe(result.invoicedMinor);
    expect(revenue.totals.netCollectedMinor).toBe(result.netCollectedMinor);
    expect((await send('reports/ar-aging?asOfDate=2026-04-01')).report.totals).toEqual(result.aging);
    expect((await send('reports/income-expenses' + dates)).report.totals.netProfitMinor).toEqual(result.netProfitMinor);
    expect(result.forecast?.horizons.map(h => h.collectionsMinor)).toEqual([7234, 17234, 27234]);
    for (const horizon of result.forecast!.horizons) {
      const model = await send('accounting/cash-forecast', { currency: 'NGN', days: horizon.days, delayDays: 0, collectionBps: 10000, openingMinor: null });
      expect(model).toMatchObject(horizon);
    }
    const { role } = await send('roles', { name: 'Limited', permissions: ['invoices:read', 'accounting:read'] });
    const email = 'limited@example.test';
    const { temporaryPassword } = await send('members/invite', { name: 'Limited', email, roleId: role.id });
    await send('auth/login', { email, password: temporaryPassword });
    const limited = await dashboard();
    expect(limited).not.toHaveProperty('forecast');
    expect(limited).not.toHaveProperty('netProfitMinor');
    expect(limited.reports).toBe(false);
    expect(limited.byCurrency.every(row => !row.expensesMinor && !row.netCollectedMinor)).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

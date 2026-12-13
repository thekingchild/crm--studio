import { expect, it, vi } from 'vitest';
import type { EmailCampaignDto, ExpenseDto, PaymentDto, StaffDashboardSummaryDto } from '@crm-studio/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { MemoryCampaignStore } from './services/campaign-store.js';
import { MemoryCrmStore } from './services/crm-store.js';
import { compareCashflow } from './services/dashboard-comparisons.js';
import { resolveRange } from './services/dashboard-service.js';
import { PaymentService } from './services/payment-service.js';
import { reportConverter } from './services/report-finance.js';

it('uses profile calendar days across DST, leap years and unequal calendar months', () => {
  const midnight = new Date('2024-03-31T23:30:00Z');
  expect(resolveRange('mtd', 'Africa/Lagos', midnight)).toMatchObject({
    from: '2024-04-01',
    to: '2024-04-01',
    comparison: { previous: { from: '2024-03-01', to: '2024-03-01' }, status: 'today' },
  });
  expect(resolveRange('mtd', 'America/New_York', midnight)).toMatchObject({
    from: '2024-03-01',
    to: '2024-03-31',
    comparison: { previous: { from: '2024-02-01', to: '2024-02-29' } },
  });
  expect(resolveRange('7d', 'America/New_York', new Date('2024-03-11T03:30:00Z'))).toMatchObject({
    from: '2024-03-04',
    to: '2024-03-10',
    comparison: { previous: { from: '2024-02-26', to: '2024-03-03' } },
  });
  const leap = new Date('2024-02-29T00:00:00Z');
  expect(resolveRange('ytd', 'UTC', leap).comparison.previous).toEqual({ from: '2023-01-01', to: '2023-02-28' });
  expect(resolveRange('12m', 'UTC', leap)).toMatchObject({
    from: '2023-03-01',
    to: '2024-02-29',
    comparison: { previous: { from: '2022-03-01', to: '2023-02-28' } },
  });
  expect(resolveRange('all', 'UTC', leap).comparison.previous).toBeNull();
  expect(resolveRange({ range: 'custom', from: '2024-02-01', to: '2024-03-01' }, 'UTC', leap).comparison).toEqual({ previous: null, status: 'future' });
});

const payment = (paymentDate: string, amountMinor: number, currency = 'NGN', refundedMinor = 0) =>
  ({ id: paymentDate, paymentDate, amountMinor, currency, refundedMinor, status: refundedMinor ? 'partially_refunded' : 'succeeded' }) as PaymentDto;
const expense = (expenseDate: string, amountMinor: number) => ({ expenseDate, amountMinor, currency: 'NGN' }) as ExpenseDto;

it('distinguishes missing history, zero, missing rates and revoked sources without combining foreign minor units', () => {
  const range = resolveRange({ range: 'custom', from: '2024-03-01', to: '2024-03-02' });
  const rates = new Map([['XOF', 1_250_000]]);
  const compare = (payments: PaymentDto[] | undefined, costs?: ExpenseDto[]) =>
    compareCashflow(range, payments, costs, reportConverter('NGN', rates), 'NGN', rates)!;
  const current = payment('2024-03-02', 12, 'XOF', 2);
  expect(compare([current])).toEqual({
    collections: {
      previous: null,
      reason: 'history',
      trend: [
        { through: '2024-03-01', value: 0 },
        { through: '2024-03-02', value: 1250 },
      ],
    },
  });
  expect(compare([current, payment('2024-02-27', 44)]).collections?.previous).toBe(0);
  expect(compare([current, payment('2024-02-29', 5, 'XOF')]).collections?.previous).toBe(625);
  for (const day of ['2024-02-29', '2024-03-01']) {
    const missing = compare([current, payment(day, 25, 'USD')], [expense('2024-02-29', 150)]);
    expect(missing.collections).toMatchObject({ previous: null, reason: 'exchange', trend: [] });
    expect(missing.profit).toMatchObject({ previous: null, reason: 'exchange', trend: [] });
    expect(missing.expenses?.previous).toBe(150);
  }
  expect(Object.keys(compare(undefined, [expense('2024-02-28', 50)]))).toEqual(['expenses']);
  expect(Object.keys(compare([current]))).toEqual(['collections']);
});

it('reconciles current and previous dashboard figures with the income report and honours custom section overrides', async () => {
  const app = createApp({ env: loadEnv({ NODE_ENV: 'test' }) });
  const setup = await app.request('/api/v1/auth/setup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      workspaceName: 'Comparisons',
      adminName: 'Owner',
      adminEmail: 'owner@example.test',
      password: 'StrongPassword1!',
      timezone: 'Africa/Lagos',
      defaultCurrency: 'NGN',
    }),
  });
  expect(setup.status).toBe(201);
  const headers = { cookie: setup.headers.get('set-cookie')!.split(';')[0]! };
  const get = async (path: string) => {
    const response = await app.request('/api/v1/' + path, { headers });
    expect(response.status).toBe(200);
    return response.json();
  };
  const payments = vi
    .spyOn(PaymentService.prototype, 'listPayments')
    .mockResolvedValue([
      payment('2024-02-26', 500),
      payment('2024-02-27', 200),
      payment('2024-02-29', 90, 'NGN', 15),
      payment('2024-03-02', 390),
      payment('2024-03-04', 850),
    ]);
  const expenses = vi.spyOn(MemoryCrmStore.prototype, 'listExpenses').mockResolvedValue([expense('2024-02-28', 300), expense('2024-03-01', 90)]);
  const campaigns = vi.spyOn(MemoryCampaignStore.prototype, 'listCampaigns').mockResolvedValue([
    { completedAt: '2024-02-29T22:30:00Z', sentCount: 8, status: 'sent' },
    { completedAt: '2024-02-29T23:30:00Z', sentCount: 5, status: 'sent' },
  ] as EmailCampaignDto[]);
  try {
    const dates = 'from=2024-03-01&to=2024-03-03';
    const summary: StaffDashboardSummaryDto = (await get('dashboard/summary?section=finance&range=custom&' + dates)).summary;
    expect(summary.campaigns).toBeUndefined();
    expect(summary.range.comparison).toEqual({ status: 'complete', previous: { from: '2024-02-27', to: '2024-02-29' } });
    const previous = (await get('reports/income-expenses?from=2024-02-27&to=2024-02-29')).report.totals;
    const current = (await get('reports/income-expenses?' + dates)).report.totals;
    expect(previous).toMatchObject({ incomeMinor: 275, expensesMinor: 300, netProfitMinor: -25 });
    expect(current).toMatchObject({ incomeMinor: 390, expensesMinor: 90, netProfitMinor: 300 });
    const finance = summary.finance!;
    for (const [key, measure, actual] of [
      ['collections', 'incomeMinor', finance.netCollectedMinor],
      ['expenses', 'expensesMinor', finance.expensesMinor],
      ['profit', 'netProfitMinor', finance.netProfitMinor],
    ] as const) {
      const comparison = finance.comparisons![key]!;
      expect(comparison.previous).toBe(previous[measure]);
      expect(actual).toBe(current[measure]);
      expect(comparison.trend.at(-1)).toEqual({ through: '2024-03-03', value: actual });
    }
    const { summary: marketing } = await get('dashboard/summary?section=campaigns&range=custom&' + dates);
    expect(marketing.finance).toBeUndefined();
    expect(marketing.campaigns).toMatchObject({ emailsSentInRange: 5, comparison: { previous: 8 } });
  } finally {
    payments.mockRestore();
    expenses.mockRestore();
    campaigns.mockRestore();
  }
});

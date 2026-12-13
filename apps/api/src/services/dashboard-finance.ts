import { type DashboardCashForecast, type DashboardFinanceCurrency, type RecurringInvoiceDto, type ReportDateRange } from '@crm-studio/shared';
import type { BillingStore } from './billing-store.js';
import { forecast } from './planning.js';
import type { PlanningStore } from './planning-store.js';
import { emptyAging } from './report-finance.js';
import { subscriptionMovements } from './subscription-revenue.js';
export { reportConverter as dashboardConverter } from './report-finance.js';

export function currencyRows(base: string, rates: Map<string, number>) {
  const rows = new Map<string, DashboardFinanceCurrency>();
  function original(code: string) {
    const currency = code.toUpperCase();
    let row = rows.get(currency);
    if (!row) {
      row = {
        currency,
        missingRate: currency !== base && !rates.has(currency),
        invoicedMinor: 0,
        netCollectedMinor: 0,
        expensesMinor: 0,
        mrrMinor: 0,
        churnMinor: 0,
        aging: emptyAging(),
      };
      rows.set(currency, row);
    }
    return row;
  }
  return { original, sorted: () => [...rows.values()].sort((a, b) => a.currency.localeCompare(b.currency)) };
}

export async function subscriptionChurn(store: BillingStore, ws: string, schedules: RecurringInvoiceDto[], range: ReportDateRange, today: string) {
  if (!schedules.some(s => s.subscriptionPriceId)) return [];
  const [prices, changes] = await Promise.all([store.listPrices(ws), store.subscriptionChangesForReport(ws)]);
  return subscriptionMovements(schedules, prices, changes, range, today);
}

// One FIN11 snapshot for all three horizons. Keep account and movement details
// inside Accounting, where the source links reapply the same assumptions.
export async function dashboardForecast(store: PlanningStore, ws: string, currency: string, asOf: string): Promise<DashboardCashForecast> {
  let source = await store.cash(ws, currency, asOf);
  // A workspace may retain its original ledger currency after a default change.
  if (source.base && source.base !== currency) {
    currency = source.base;
    source = await store.cash(ws, currency, asOf);
  }
  let unscheduledBills = 0;
  const horizons = [30, 60, 90].map(days => {
    const result = forecast(source, { days, currency, collectionBps: 10000, delayDays: 0, openingMinor: null }, source.base ?? currency, asOf);
    const { through, collectionsMinor, billsMinor, closingMinor } = result;
    unscheduledBills = result.unscheduledBills;
    return { days, through, collectionsMinor, billsMinor, closingMinor };
  });
  return {
    asOf,
    currency,
    openingMinor: source.opening,
    pending: source.pending,
    unscheduledBills,
    horizons,
  };
}

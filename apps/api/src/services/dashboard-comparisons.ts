import type {
  DashboardComparison,
  DashboardComparisonWindow,
  DashboardRangeKey,
  ExpenseDto,
  PaymentDto,
  ReportDateRange,
  StaffDashboardFinanceSection,
} from '@crm-studio/shared';
import { paymentAmounts } from './report-service.js';

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

// Keep the day of month where possible. March 31 maps to the last day of February.
function shiftMonth(day: string, offset: number) {
  const date = new Date(day);
  const month = date.getUTCMonth() + offset;
  const year = date.getUTCFullYear();
  return iso(Math.min(Date.UTC(year, month, date.getUTCDate()), Date.UTC(year, month + 1, 0)));
}

export function comparisonWindow(range: ReportDateRange & { key: DashboardRangeKey }, today: string): DashboardComparisonWindow {
  const { from, to, key } = range;
  const status = to > today ? 'future' : to === today ? 'today' : 'complete';
  if (key === 'all' || status === 'future') return { previous: null, status };
  if (key === 'mtd' || key === 'ytd' || key === '12m') {
    const offset = key === 'mtd' ? -1 : -12;
    return { previous: { from: shiftMonth(from, offset), to: shiftMonth(to, offset) }, status };
  }
  // Custom and rolling windows use the immediately preceding inclusive span.
  const last = Date.parse(from) - DAY;
  const first = last - (Date.parse(to) - Date.parse(from));
  return { previous: first < Date.parse('0001-01-01') ? null : { from: iso(first), to: iso(last) }, status };
}

type Window = ReportDateRange & { comparison: DashboardComparisonWindow };

function checked(result: DashboardComparison): DashboardComparison {
  if ((result.previous != null && !Number.isSafeInteger(result.previous)) || result.trend.some(p => !Number.isSafeInteger(p.value))) {
    return { reason: 'overflow', previous: null, trend: [] };
  }
  return result;
}

// At most seven cumulative points, including the last day. This scans the same
// permitted ledger once, with no per-day queries or allocations on long ranges.
export function compareSeries<Row>(
  range: Window,
  rows: Row[],
  date: (row: Row) => string,
  amount: (row: Row) => number | null,
): DashboardComparison | undefined {
  const previous = range.comparison.previous;
  if (!previous) return;
  const start = Date.parse(range.from);
  const days = (Date.parse(range.to) - start) / DAY + 1;
  const count = Math.min(days, 7);
  const trend = Array.from({ length: count }, (_, i) => ({ through: iso(start + (Math.ceil(((i + 1) * days) / count) - 1) * DAY), value: 0 }));
  let history = false;
  let baseline = 0;
  for (const row of rows) {
    const day = date(row).slice(0, 10);
    if (day <= previous.to) {
      // No activity is a known zero only if this source has some historical coverage.
      history = true;
      if (day < previous.from) continue;
      const value = amount(row);
      if (value === null) return { previous: null, trend: [], reason: 'exchange' };
      baseline += value;
    } else if (day >= range.from && day <= range.to) {
      const value = amount(row);
      if (value === null) return { previous: null, trend: [], reason: 'exchange' };
      for (const point of trend) if (day <= point.through) point.value += value;
    }
  }
  return checked(history ? { previous: baseline, trend } : { previous: null, trend, reason: 'history' });
}

export function compareCashflow(
  range: Window,
  payments: PaymentDto[] | undefined,
  costs: ExpenseDto[] | undefined,
  convert: (minor: number, currency?: string | null) => number,
  currency: string,
  rates: Map<string, number>,
): StaffDashboardFinanceSection['comparisons'] {
  if (!range.comparison.previous) return;
  const known = (code: string) => code.toUpperCase() === currency || (rates.get(code.toUpperCase()) ?? 0) > 0;
  const comparisons: NonNullable<StaffDashboardFinanceSection['comparisons']> = {};
  if (payments) {
    comparisons.collections = compareSeries(
      range,
      payments.filter(p => ['succeeded', 'refunded', 'partially_refunded'].includes(p.status)),
      p => p.paymentDate,
      p => (known(p.currency) ? paymentAmounts(p, convert).net : null),
    );
  }
  if (costs) {
    comparisons.expenses = compareSeries(
      range,
      costs,
      e => e.expenseDate,
      e => (known(e.currency) ? convert(e.amountMinor, e.currency) : null),
    );
  }
  const { collections, expenses } = comparisons;
  if (collections && expenses) {
    const reason = collections.trend.length === 0 ? collections.reason : (expenses.reason ?? collections.reason);
    comparisons.profit = checked({
      previous: collections.previous == null || expenses.previous == null ? null : collections.previous - expenses.previous,
      trend: expenses.trend.length ? collections.trend.map(({ through, value }, i) => ({ through, value: value - expenses.trend[i]!.value })) : [],
      reason,
    });
  }
  return comparisons;
}

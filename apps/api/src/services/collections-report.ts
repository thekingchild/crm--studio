import { formatMoney, type CollectionsReportDto, type InvoiceDto, type PaymentDto, type ReportDateRange } from '@crm-studio/shared';

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function collectionWindows(range: ReportDateRange, today: string): CollectionsReportDto {
  const start = Date.parse(range.from);
  const end = Date.parse(range.to);
  const yesterday = Date.parse(today) - DAY;
  const requestedDays = (end - start) / DAY + 1;
  // Day 30 must have ended. Trim the same trailing dates from the prior interval.
  const last = Math.min(end, yesterday - 30 * DAY);
  const comparableDays = Math.max(0, (last - start) / DAY + 1);
  return {
    range,
    observedThrough: iso(yesterday),
    requestedDays,
    comparableDays,
    current: comparableDays ? { from: range.from, to: iso(last) } : null,
    previous: comparableDays ? { from: iso(start - requestedDays * DAY), to: iso(last - requestedDays * DAY) } : null,
    rows: [],
  };
}

export function settledPayments(payments: PaymentDto[]) {
  const byInvoice = new Map<string, PaymentDto[]>();
  for (const payment of payments) {
    if (!['succeeded', 'partially_refunded'].includes(payment.status)) continue;
    const entries = byInvoice.get(payment.invoiceId) ?? [];
    entries.push(payment);
    byInvoice.set(payment.invoiceId, entries);
  }
  return byInvoice;
}

export function measureInvoice(invoice: InvoiceDto, payments: PaymentDto[]) {
  if (invoice.creditsAppliedMinor) return { excluded: 'Credit applied' } as const;
  const issue = Date.parse(invoice.issueDate.slice(0, 10));
  if (!Number.isFinite(issue)) return { excluded: 'Invalid issue date' } as const;
  const receipts: PaymentDto[] = [];
  let net = 0;
  let collected = 0;
  let lastDay = 0;
  for (const payment of payments) {
    if (payment.metadata.withholding) return { excluded: 'Tax withheld' } as const;
    const day = (Date.parse(payment.paymentDate.slice(0, 10)) - issue) / DAY;
    if (payment.currency.toUpperCase() !== invoice.currency.toUpperCase() || !Number.isInteger(day) || day < 0)
      return { excluded: 'Currency or payment date mismatch' } as const;
    // Restate the original receipt for completed refunds, even after day 30.
    const amount = payment.amountMinor - payment.refundedMinor;
    net += amount;
    if (day <= 30 && amount > 0) {
      receipts.push(payment);
      collected += amount;
      lastDay = Math.max(lastDay, day);
    }
  }
  if (net !== invoice.amountPaidMinor || net > invoice.totalMinor || net < 0) return { excluded: 'Payments do not reconcile' } as const;
  const outstanding = invoice.totalMinor - collected;
  return { receipts, collected, outstanding, days: outstanding === 0 ? lastDay : null };
}

export function collectionTable(report: CollectionsReportDto) {
  const coverage = `${report.comparableDays} of ${report.requestedDays} issue dates observed through day 30`;
  return {
    coverage,
    columns: ['Issue dates', 'Currency', 'Invoices', 'Billed', 'Net collected', 'Open', 'Paid in full', 'Avg. days', 'Excluded'],
    rows: report.rows.map(row => {
      const period = report[row.period]!;
      return [
        `${period.from} to ${period.to}`,
        row.currency,
        row.invoiceCount,
        formatMoney(row.invoicedMinor, row.currency),
        formatMoney(row.collectedMinor, row.currency),
        formatMoney(row.outstandingMinor, row.currency),
        row.settledCount,
        row.averageDays ?? 'N/A',
        row.excludedCount,
      ];
    }),
  };
}

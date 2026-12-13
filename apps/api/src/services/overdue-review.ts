import { localDay, openTerm, overdueDays, type InvoiceDto, type OverdueReview, type PaymentDto } from '@crm-studio/shared';
import { settledPayments } from './collections-report.js';

type Item = OverdueReview['items'][number];
type Facts = Pick<Item, 'id' | 'daysLate' | 'lastPayment' | 'lastReminder'>;
const limit = 5;
function oldest(a: Facts, b: Facts) {
  return b.daysLate - a.daysLate || a.id.localeCompare(b.id);
}
function shortlist<T extends Facts>(rows: T[], today: string) {
  return rows
    .filter(
      row =>
        row.daysLate >= 7 && (!row.lastPayment || overdueDays(row.lastPayment, today) >= 7) && (!row.lastReminder || overdueDays(row.lastReminder, today) >= 7),
    )
    .sort(oldest);
}

// Fixed, synthetic triage examples. Expected choices are independent of scores.
// Both approaches have the same five review slots and no billable provider calls.
const examples: Facts[] = [
  { id: 'reminded', daysLate: 95, lastPayment: null, lastReminder: '2026-03-30' },
  { id: 'paying', daysLate: 80, lastPayment: '2026-03-25', lastReminder: null },
  { id: 'old', daysLate: 63, lastPayment: null, lastReminder: null },
  { id: 'stalled', daysLate: 38, lastPayment: '2026-03-01', lastReminder: null },
  { id: 'retry', daysLate: 27, lastPayment: null, lastReminder: '2026-03-24' },
  { id: 'unpaid', daysLate: 14, lastPayment: null, lastReminder: null },
  { id: 'week', daysLate: 7, lastPayment: null, lastReminder: null },
  { id: 'new', daysLate: 6, lastPayment: null, lastReminder: null },
];
const expected = new Set(['old', 'stalled', 'retry', 'unpaid', 'week']);
function score(rows: Facts[]) {
  const picks = rows.slice(0, limit);
  const useful = picks.filter(r => expected.has(r.id)).length;
  return { useful, missed: expected.size - useful, incorrect: picks.length - useful, providerCalls: 0 };
}
export function meetsReviewBar(baseline: ReturnType<typeof score>, candidate: ReturnType<typeof score>) {
  return (
    candidate.useful > baseline.useful &&
    candidate.missed <= baseline.missed &&
    candidate.incorrect <= baseline.incorrect &&
    candidate.providerCalls <= baseline.providerCalls
  );
}
const baseline = score([...examples].sort(oldest));
const candidate = score(shortlist(examples, '2026-03-31'));
export const overdueEvaluation = { baseline, candidate, passed: meetsReviewBar(baseline, candidate) };

export function prioritizeInvoices(invoices: InvoiceDto[], payments: PaymentDto[], asOf: string, timezone: string): OverdueReview {
  const paid = settledPayments(payments);
  const rows: Item[] = [];
  for (const invoice of invoices) {
    if (!openTerm(invoice)) continue;
    const dueDate = invoice.dueDate.slice(0, 10);
    const daysLate = overdueDays(dueDate, asOf);
    if (!Number.isInteger(daysLate) || daysLate <= 0) continue;
    let lastPayment: string | null = null;
    for (const p of paid.get(invoice.id) ?? []) {
      const date = p.paymentDate.slice(0, 10);
      if (p.amountMinor > p.refundedMinor && (!lastPayment || date > lastPayment)) lastPayment = date;
    }
    const lastReminder = invoice.lastReminderSentAt ? localDay(new Date(invoice.lastReminderSentAt), timezone) : null;
    rows.push({
      id: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      balanceDueMinor: invoice.balanceDueMinor,
      currency: invoice.currency,
      dueDate,
      daysLate,
      lastPayment,
      lastReminder,
      confidence: daysLate >= 30 ? 'high' : 'medium',
    });
  }
  const eligible = shortlist(rows, asOf);
  return { asOf, eligible: eligible.length, items: eligible.slice(0, limit) };
}

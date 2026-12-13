import { expect, it } from 'vitest';
import type { InvoiceDto, PaymentDto } from '@crm-studio/shared';
import { overdueEvaluation, meetsReviewBar, prioritizeInvoices } from './overdue-review.js';
import { planQuestion } from './report-question.js';
it('keeps filters, currency and comparison explicit and asks for clarification on unrecognized qualifiers', () => {
  const today = '2026-03-01';
  expect(planQuestion('Average days to pay by month in NGN for "Résumé Co" last month', today)).toMatchObject({
    query: { customer: 'Résumé Co', measures: ['average_days'], currency: 'NGN', groupBy: 'month', range: { from: '2026-02-01', to: '2026-02-28' } },
  });
  expect(planQuestion('Facturé et encaissé par client en mars 2024', today)).toMatchObject({
    query: { measures: ['invoiced', 'collected'], groupBy: 'customer' },
  });
  expect(planQuestion('Invoices, paid in full, excluded and open at day 30 in 2024', today)).toMatchObject({
    query: { measures: ['settled', 'excluded', 'outstanding', 'invoices'] },
  });
  for (const text of [
    'Billed last month or March 2024',
    'Billed by team in March 2024',
    'Net profit and billed in 2024',
    'Billed in $ in 2024',
    'Billed from 2024-02-30 to 2024-03-01',
    'Billed in 2024 for "A" and for "B"',
    'Billed in 2024; select invoices',
  ])
    expect(planQuestion(text, today)).toHaveProperty('error');
});
it('beats the oldest-first baseline and fails closed on regressions and extra calls', () => {
  const { baseline, candidate, passed } = overdueEvaluation;
  expect(baseline).toEqual({ useful: 3, missed: 2, incorrect: 2, providerCalls: 0 });
  expect(candidate).toEqual({ useful: 5, missed: 0, incorrect: 0, providerCalls: 0 });
  expect(passed).toBe(true);
  for (const change of [{ useful: 3 }, { missed: 3 }, { incorrect: 3 }, { providerCalls: 1 }])
    expect(meetsReviewBar(baseline, { ...candidate, ...change })).toBe(false);
});
it('respects recent activity, status, workspace dates and balances without ranking money across currencies', () => {
  const invoice = (id: string, patch: Partial<InvoiceDto> = {}) =>
    ({ id, invoiceNumber: id, currency: 'NGN', status: 'sent', balanceDueMinor: 100, dueDate: '2026-01-01', ...patch }) as InvoiceDto;
  const payment = (invoiceId: string, status: string) => ({ invoiceId, paymentDate: '2026-03-30', amountMinor: 100, refundedMinor: 0, status }) as PaymentDto;
  const rows = [
    invoice('a', { status: 'void' }),
    invoice('b', { status: 'draft' }),
    invoice('c', { balanceDueMinor: 0 }),
    invoice('d', { status: 'paid' }),
    invoice('e', { dueDate: '2026-03-25' }),
    invoice('f', { dueDate: '2026-03-24', currency: 'USD', balanceDueMinor: 2000000 }),
    invoice('g', { lastReminderSentAt: '2026-03-24T23:05:00Z' }),
    invoice('h'),
    invoice('i', { status: 'partially_paid' }),
    invoice('j', { dueDate: '2026-04-01' }),
  ];
  const data = prioritizeInvoices(rows, [payment('h', 'succeeded'), payment('i', 'failed')], '2026-03-31', 'Africa/Lagos');
  expect(data.items.map(r => r.id)).toEqual(['i', 'f']);
  expect(data.items[1]).toMatchObject({ daysLate: 7, confidence: 'medium' });
  expect(
    prioritizeInvoices(
      Array.from({ length: 12 }, (_, i) => invoice(String(i))),
      [],
      '2026-03-31',
      'UTC',
    ).items,
  ).toHaveLength(5);
});

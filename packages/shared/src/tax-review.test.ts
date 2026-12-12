import { describe, expect, it } from 'vitest';
import { computeTaxReview, sampleTaxReview, taxReviewSchema, taxReviewCsv } from './tax-review.js';

describe('Nigeria tax review', () => {
  it('separates inclusive VAT, zero-rated and exempt sales from payment withholding', () => {
    const view = computeTaxReview(sampleTaxReview);
    expect(view.lines.map(l => l.vatMinor)).toEqual([750000, 750000, 0, 0]);
    expect(view).toMatchObject({
      netMinor: 23000000,
      vatMinor: 1500000,
      grossMinor: 24500000,
      settledMinor: 12250000,
      withheldMinor: 250000,
      cashMinor: 12000000,
      balanceMinor: 12250000,
    });
    expect(view.events.map(e => e.balanceMinor)).toEqual([24500000, 12250000]);
    expect(view.events[1]?.entries).toContainEqual({ account: '1510', debitMinor: 250000, creditMinor: 0 });
  });
  it('balances each event, credits the original tax and exactly undoes a partial receipt', () => {
    const input = { ...sampleTaxReview, creditBps: 2000, reverse: true };
    const view = computeTaxReview(input);
    expect(view).toMatchObject({ creditMinor: 4900000, creditVatMinor: 300000, withheldMinor: 200000, balanceMinor: 19600000 });
    for (const event of view.events) expect(event.entries.reduce((s, e) => s + e.debitMinor - e.creditMinor, 0)).toBe(0);
    expect(view.events[3]?.entries).toEqual(view.events[2]?.entries.map(e => ({ ...e, debitMinor: e.creditMinor, creditMinor: e.debitMinor })));
    const csv = taxReviewCsv({ input, result: view, version: 5 }, input.reversalDate, input.reversalDate);
    expect(csv).toContain('Payment reversal');
    expect(csv).not.toContain('Invoice');
    expect(csv).toContain('1510');
    expect(computeTaxReview({ ...input, creditBps: 10000, reverse: false, paymentBps: 0 }).balanceMinor).toBe(0);
  });
  it('keeps withholding off ineligible sales and uses mapped accounts when settling a full invoice', () => {
    const input = { ...sampleTaxReview, paymentBps: 10000, vatAccount: '2150', whtAccount: '1590' };
    const view = computeTaxReview(input);
    expect(view.balanceMinor).toBe(0);
    expect(view.events[0]?.entries).toContainEqual({ account: '2150', debitMinor: 0, creditMinor: 1500000 });
    expect(view.events[1]?.entries).toContainEqual({ account: '1590', debitMinor: 500000, creditMinor: 0 });
    const exempt = computeTaxReview({ ...input, lines: input.lines.map(l => ({ ...l, withhold: false })) });
    expect(exempt.cashMinor).toBe(view.grossMinor);
    expect(exempt.withheldMinor).toBe(0);
    expect(exempt.lines.map(l => l.code)).toEqual(['VAT', 'VAT', 'ZERO', 'EXEMPT']);
  });
  it('rounds half up per line in kobo and validates dates, distinct codes and percentages', () => {
    const input = { ...sampleTaxReview, lines: [{ ...sampleTaxReview.lines[0]!, amountMinor: 20 }] };
    expect(computeTaxReview(input).vatMinor).toBe(2);
    expect(computeTaxReview({ ...input, rounding: 'half-even', vatBps: 250 }).vatMinor).toBe(0);
    for (const patch of [{ vatCode: input.whtCode }, { paymentBps: 10001 }, { paymentDate: '2025-01-01' }, { lines: [] }, { active: true }, { vatBps: 10.5 }])
      expect(taxReviewSchema.safeParse({ ...input, ...patch }).success).toBe(false);
  });
});

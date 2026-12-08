import { describe, expect, it } from 'vitest';
import { computeDocumentTotals, convertMinorUnits, formatMoney, toMinorUnits } from './money.js';

describe('money math', () => {
  it('formats Nigerian Naira, USD, GBP, and EUR cleanly', () => {
    expect(formatMoney(15000000, 'NGN')).toBe('₦150,000.00');
    expect(formatMoney(toMinorUnits(1250.5, 'USD'), 'USD')).toBe('$1,250.50');
    expect(formatMoney(-5000, 'GBP')).toBe('-£50.00');
    expect(formatMoney(9999, 'EUR')).toBe('€99.99');
  });

  it('computes subtotal, before-tax percentage discount, multi-tax, and adjustments in minor units', () => {
    const res = computeDocumentTotals({
      items: [
        { quantity: 2, unitPriceMinor: 50000, taxRatesBps: [750] }, // 1000.00 @ 7.5% VAT
        { quantity: 1, unitPriceMinor: 100000, taxRatesBps: [750] }, // 1000.00 @ 7.5% VAT
      ],
      discountType: 'percent',
      discountValue: 1000, // 10%
      discountTiming: 'before_tax',
      adjustmentMinor: -500, // -5.00
    });

    expect(res.subtotalMinor).toBe(200000);
    expect(res.discountMinor).toBe(20000);
    expect(res.taxTotalMinor).toBe(13500); // 7.5% of 1800.00
    expect(res.totalMinor).toBe(193000); // 1800 + 135 - 5
  });

  it('computes VAT, compound taxes, WHT withholding taxes, after-tax fixed discounts, and optional item exclusion', () => {
    const res = computeDocumentTotals({
      items: [
        {
          quantity: 1,
          unitPriceMinor: 100_000, // 1,000.00
          taxes: [
            { id: 'vat', name: 'VAT 7.5%', rateBps: 750, isCompound: false, isWithholding: false }, // +7,500
            { id: 'levy', name: 'Compound Levy 2%', rateBps: 200, isCompound: true, isWithholding: false }, // 2% of 107,500 = +2,150
            { id: 'wht', name: 'WHT 5%', rateBps: 500, isCompound: false, isWithholding: true }, // -5,000
          ],
        },
        {
          quantity: 1,
          unitPriceMinor: 50_000,
          isSelected: false, // unselected optional estimate add-on
          taxes: [{ id: 'vat', name: 'VAT 7.5%', rateBps: 750 }],
        },
      ],
      discountType: 'fixed',
      discountValue: 1_000,
      discountTiming: 'after_tax',
    });

    expect(res.subtotalMinor).toBe(100_000);
    expect(res.taxTotalMinor).toBe(7_500 + 2_150 - 5_000); // 4,650
    expect(res.discountMinor).toBe(1_000);
    expect(res.totalMinor).toBe(100_000 + 4_650 - 1_000); // 103,650
    expect(res.taxBreakdown).toHaveLength(3);
    expect(res.taxBreakdown.find(t => t.id === 'levy')?.amountMinor).toBe(2_150);
    expect(res.taxBreakdown.find(t => t.id === 'wht')?.amountMinor).toBe(-5_000);
  });

  it('converts currencies cleanly using exchange rate micros without float drift or safe-integer overflow', () => {
    // 1 USD = 1,600 NGN -> fromRateMicros = 1_600_000_000 (relative to NGN base 1_000_000)
    const ngnMinor = convertMinorUnits(10_000, 1_600_000_000, 1_000_000); // $100 -> ₦160,000
    expect(ngnMinor).toBe(16_000_000);
    expect(convertMinorUnits(50_000, 1_000_000, 1_000_000)).toBe(50_000);

    // Large amount that would overflow JS Number.MAX_SAFE_INTEGER (9.007e15) when multiplied by micros
    // $100,000.00 = 10_000_000 cents; 10_000_000 * 1_600_000_000 = 1.6e16 > Number.MAX_SAFE_INTEGER!
    expect(convertMinorUnits(10_000_000, 1_600_000_000, 1_000_000)).toBe(16_000_000_000);
    // Negative amounts round symmetrically half-away-from-zero
    expect(convertMinorUnits(-10_000_000, 1_600_000_000, 1_000_000)).toBe(-16_000_000_000);
    expect(convertMinorUnits(1, 1_500_000, 1_000_000)).toBe(2);
    expect(convertMinorUnits(-1, 1_500_000, 1_000_000)).toBe(-2);
  });
});

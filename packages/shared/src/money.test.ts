import { describe, expect, it } from 'vitest';
import { computeDocumentTotals, formatMoney, toMinorUnits } from './money.js';

describe('money math', () => {
  it('formats Nigerian Naira and USD cleanly', () => {
    expect(formatMoney(15000000, 'NGN')).toBe('₦150,000.00');
    expect(formatMoney(toMinorUnits(1250.5, 'USD'), 'USD')).toBe('$1,250.50');
    expect(formatMoney(-5000, 'GBP')).toBe('-£50.00');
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
});

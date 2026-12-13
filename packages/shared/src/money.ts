import { CURRENCY_META } from './constants.js';

export function getCurrencyDecimals(currency: string): number {
  return CURRENCY_META[currency.toUpperCase()]?.decimals ?? 2;
}

/** Convert a major-unit numeric amount (e.g. 1250.50) to integer minor units (125050). */
export function toMinorUnits(major: number, currency = 'USD'): number {
  const factor = 10 ** getCurrencyDecimals(currency);
  return Math.round(major * factor);
}

/** Convert integer minor units (125050) to major units (1250.5). */
export function fromMinorUnits(minor: number, currency = 'USD'): number {
  const factor = 10 ** getCurrencyDecimals(currency);
  return minor / factor;
}

/**
 * Convert an integer minor-unit amount between currencies using exchange rates expressed
 * as micros (1_000_000 = 1.000000 units of workspace base currency per 1 unit of currency).
 */
export function convertMinorUnits(amountMinor: number, fromRateMicros: number, toRateMicros = 1_000_000): number {
  if (fromRateMicros <= 0 || toRateMicros <= 0) {
    throw new Error('Exchange rates must be positive integers');
  }
  if (fromRateMicros === toRateMicros || amountMinor === 0) return amountMinor;
  // Use BigInt intermediate arithmetic to avoid Number.MAX_SAFE_INTEGER overflow on large FX conversions
  const amount = BigInt(Math.round(amountMinor));
  const from = BigInt(Math.round(fromRateMicros));
  const to = BigInt(Math.round(toRateMicros));
  const sign = amount < 0n ? -1n : 1n;
  const absNum = (amount < 0n ? -amount : amount) * from;
  const rounded = (absNum + to / 2n) / to;
  return Number(sign * rounded);
}

/** Format integer minor units into localized currency string (e.g. "₦150,000.00"). */
export function formatMoney(minor: number, currency = 'USD', locale = 'en-US'): string {
  const code = currency.toUpperCase();
  const decimals = getCurrencyDecimals(code);
  const major = fromMinorUnits(minor, code);
  const meta = CURRENCY_META[code];
  const formatted = new Intl.NumberFormat(locale, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(Math.abs(major));
  const sign = minor < 0 ? '-' : '';
  return meta ? `${sign}${meta.symbol}${formatted}` : `${sign}${code} ${formatted}`;
}

export interface LineItemTaxInput {
  id?: string;
  name: string;
  /** Percentage tax rate in basis points (e.g. 750 = 7.5%). */
  rateBps: number;
  /** Compound taxes apply on top of (line net + non-compound taxes). */
  isCompound?: boolean;
  /** Withholding taxes (e.g. WHT 5%) deduct from payable total instead of adding. */
  isWithholding?: boolean;
}

export interface LineItemInput {
  quantity: number;
  unitPriceMinor: number;
  /** Optional per-line percentage tax rates in basis points (e.g. 750 = 7.5%). */
  taxRatesBps?: number[];
  /** Rich multi-tax definitions supporting standard VAT, compound taxes, and WHT. */
  taxes?: LineItemTaxInput[];
  /** Optional per-line discount in basis points (e.g. 1000 = 10%). */
  discountBps?: number;
  /** When false (e.g. unselected optional estimate add-on), item is excluded from totals. */
  isSelected?: boolean;
  /** 'section' renders a non-monetary visual section divider header without affecting totals. */
  itemType?: 'item' | 'section';
}

export interface DocumentCalculationInput {
  items: LineItemInput[];
  discountType?: 'none' | 'percent' | 'fixed';
  /** Percent in basis points (1000 = 10%) or fixed amount in minor units. */
  discountValue?: number;
  discountTiming?: 'before_tax' | 'after_tax';
  adjustmentMinor?: number;
}

export interface TaxBreakdownEntry {
  id?: string;
  name: string;
  rateBps: number;
  amountMinor: number;
  isCompound: boolean;
  isWithholding: boolean;
}

export interface DocumentCalculationResult {
  subtotalMinor: number;
  discountMinor: number;
  taxTotalMinor: number;
  adjustmentMinor: number;
  totalMinor: number;
  lineTotalsMinor: number[];
  lineTaxTotalsMinor: number[];
  taxBreakdown: TaxBreakdownEntry[];
}

/** Deterministic integer minor-unit calculation for invoices, estimates, proposals, and credit notes. */
export function computeDocumentTotals(input: DocumentCalculationInput): DocumentCalculationResult {
  let subtotalMinor = 0;
  let rawTaxTotalMinor = 0;
  const lineTotalsMinor: number[] = [];
  const lineTaxTotalsMinor: number[] = [];

  const breakdownMap = new Map<string, TaxBreakdownEntry>();

  const addTaxToBreakdown = (tax: LineItemTaxInput, amountMinor: number) => {
    const key = `${tax.id ?? tax.name}:${tax.rateBps}:${Boolean(tax.isCompound)}:${Boolean(tax.isWithholding)}`;
    const existing = breakdownMap.get(key);
    if (existing) {
      existing.amountMinor += amountMinor;
    } else {
      breakdownMap.set(key, {
        ...(tax.id ? { id: tax.id } : {}),
        name: tax.name,
        rateBps: tax.rateBps,
        amountMinor,
        isCompound: Boolean(tax.isCompound),
        isWithholding: Boolean(tax.isWithholding),
      });
    }
  };

  for (const item of input.items) {
    if (item.itemType === 'section') {
      lineTotalsMinor.push(0);
      lineTaxTotalsMinor.push(0);
      continue;
    }

    const rawLine = Math.round(item.quantity * item.unitPriceMinor);
    const lineDisc = item.discountBps ? Math.round((rawLine * item.discountBps) / 10_000) : 0;
    const netLine = Math.max(0, rawLine - lineDisc);
    lineTotalsMinor.push(netLine);

    if (item.isSelected === false) {
      lineTaxTotalsMinor.push(0);
      continue;
    }

    subtotalMinor += netLine;

    const taxes: LineItemTaxInput[] = item.taxes?.length
      ? item.taxes
      : (item.taxRatesBps ?? []).map((rateBps, idx) => ({
          name: `Tax ${idx + 1} (${(rateBps / 100).toFixed(2).replace(/\.00$/, '')}%)`,
          rateBps,
          isCompound: false,
          isWithholding: false,
        }));

    let nonCompoundAddTax = 0;
    let lineNetTax = 0;

    // Pass 1: standard (non-compound) taxes & withholding taxes
    for (const tax of taxes) {
      if (tax.isCompound) continue;
      const amt = Math.round((netLine * tax.rateBps) / 10_000);
      const signed = tax.isWithholding ? -amt : amt;
      if (!tax.isWithholding) {
        nonCompoundAddTax += amt;
      }
      lineNetTax += signed;
      addTaxToBreakdown(tax, signed);
    }

    // Pass 2: compound taxes applied on top of (netLine + nonCompoundAddTax)
    for (const tax of taxes) {
      if (!tax.isCompound) continue;
      const compoundBase = netLine + nonCompoundAddTax;
      const amt = Math.round((compoundBase * tax.rateBps) / 10_000);
      const signed = tax.isWithholding ? -amt : amt;
      lineNetTax += signed;
      addTaxToBreakdown(tax, signed);
    }

    lineTaxTotalsMinor.push(lineNetTax);
    rawTaxTotalMinor += lineNetTax;
  }

  const timing = input.discountTiming ?? 'before_tax';
  const discType = input.discountType ?? 'none';
  const discVal = input.discountValue ?? 0;

  let discountMinor = 0;
  if (discType === 'percent' && discVal > 0) {
    const base = timing === 'before_tax' ? subtotalMinor : Math.max(0, subtotalMinor + rawTaxTotalMinor);
    discountMinor = Math.round((base * discVal) / 10_000);
  } else if (discType === 'fixed' && discVal > 0) {
    const cap = timing === 'before_tax' ? subtotalMinor : Math.max(0, subtotalMinor + rawTaxTotalMinor);
    discountMinor = Math.min(discVal, cap);
  }

  // If document-level discount is before_tax and > 0, proportionally scale tax breakdown and sum cleanly.
  let taxBreakdown = Array.from(breakdownMap.values());
  let taxTotalMinor = rawTaxTotalMinor;
  if (timing === 'before_tax' && discountMinor > 0 && subtotalMinor > 0) {
    const ratio = Math.max(0, subtotalMinor - discountMinor) / subtotalMinor;
    taxBreakdown = taxBreakdown.map(t => ({
      ...t,
      amountMinor: Math.round(t.amountMinor * ratio),
    }));
    taxTotalMinor = taxBreakdown.reduce((sum, t) => sum + t.amountMinor, 0);
  }

  const adjustmentMinor = input.adjustmentMinor ?? 0;
  const totalMinor = Math.max(0, subtotalMinor - discountMinor + taxTotalMinor + adjustmentMinor);

  return {
    subtotalMinor,
    discountMinor,
    taxTotalMinor,
    adjustmentMinor,
    totalMinor,
    lineTotalsMinor,
    lineTaxTotalsMinor,
    taxBreakdown,
  };
}

// Normalize in the schedule currency before conversion so all MRR views round once per schedule.
export function normalizeToMrrMinor(cycleMinor: number, frequency: string, intervalCount: number): number {
  const annual = frequency === 'weekly' ? 52 : frequency === 'biweekly' ? 26 : frequency === 'quarterly' ? 4 : frequency === 'yearly' ? 1 : 12;
  return convertMinorUnits(cycleMinor, annual, 12 * Math.max(1, intervalCount || 1));
}

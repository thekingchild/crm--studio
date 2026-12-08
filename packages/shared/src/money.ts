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

export interface LineItemInput {
  quantity: number;
  unitPriceMinor: number;
  /** Optional per-line percentage tax rates in basis points (e.g. 750 = 7.5%). */
  taxRatesBps?: number[];
  /** Optional per-line discount in basis points (e.g. 1000 = 10%). */
  discountBps?: number;
}

export interface DocumentCalculationInput {
  items: LineItemInput[];
  discountType?: 'none' | 'percent' | 'fixed';
  /** Percent in basis points (1000 = 10%) or fixed amount in minor units. */
  discountValue?: number;
  discountTiming?: 'before_tax' | 'after_tax';
  adjustmentMinor?: number;
}

export interface DocumentCalculationResult {
  subtotalMinor: number;
  discountMinor: number;
  taxTotalMinor: number;
  adjustmentMinor: number;
  totalMinor: number;
  lineTotalsMinor: number[];
}

/** Deterministic integer minor-unit calculation for invoices, estimates, proposals, and credit notes. */
export function computeDocumentTotals(input: DocumentCalculationInput): DocumentCalculationResult {
  let subtotalMinor = 0;
  let lineTaxMinor = 0;
  const lineTotalsMinor: number[] = [];

  for (const item of input.items) {
    const rawLine = Math.round(item.quantity * item.unitPriceMinor);
    const lineDisc = item.discountBps ? Math.round((rawLine * item.discountBps) / 10_000) : 0;
    const netLine = Math.max(0, rawLine - lineDisc);
    subtotalMinor += netLine;
    lineTotalsMinor.push(netLine);

    if (item.taxRatesBps?.length) {
      for (const rateBps of item.taxRatesBps) {
        lineTaxMinor += Math.round((netLine * rateBps) / 10_000);
      }
    }
  }

  const timing = input.discountTiming ?? 'before_tax';
  const discType = input.discountType ?? 'none';
  const discVal = input.discountValue ?? 0;

  let discountMinor = 0;
  if (discType === 'percent' && discVal > 0) {
    const base = timing === 'before_tax' ? subtotalMinor : subtotalMinor + lineTaxMinor;
    discountMinor = Math.round((base * discVal) / 10_000);
  } else if (discType === 'fixed' && discVal > 0) {
    discountMinor = Math.min(discVal, timing === 'before_tax' ? subtotalMinor : subtotalMinor + lineTaxMinor);
  }

  // If document-level discount is before_tax and > 0, proportionally scale tax.
  let taxTotalMinor = lineTaxMinor;
  if (timing === 'before_tax' && discountMinor > 0 && subtotalMinor > 0) {
    const ratio = Math.max(0, subtotalMinor - discountMinor) / subtotalMinor;
    taxTotalMinor = Math.round(lineTaxMinor * ratio);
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
  };
}

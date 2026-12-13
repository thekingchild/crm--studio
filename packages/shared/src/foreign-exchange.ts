import { z } from 'zod';
import { getCurrencyDecimals } from './money.js';
import { accountingCurrencySchema } from './accounting.js';
import { closingDateSchema } from './period-close.js';

export function parseFxRate(text: string): number | null {
  if (!/^\d{1,10}(?:\.\d{1,6})?$/.test(text.trim())) return null;
  const [whole, fraction = ''] = text.trim().split('.');
  const value = Number(whole + fraction.padEnd(6, '0'));
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}
export function formatFxRate(rate: number) {
  const digits = String(rate).padStart(7, '0');
  return (digits.slice(0, -6) + '.' + digits.slice(-6)).replace(/\.?0+$/, '');
}

// Base major units per foreign major unit, in millionths. Round ties away from zero.
export function fxMinor(amount: bigint, rate: bigint, currency: string, base: string, baseRate = 1_000_000n) {
  if (rate <= 0n || baseRate <= 0n) throw new RangeError('An exchange rate must be positive.');
  const divisor = baseRate * 10n ** BigInt(getCurrencyDecimals(currency));
  const scaled = (amount < 0n ? -amount : amount) * rate * 10n ** BigInt(getCurrencyDecimals(base));
  return (amount < 0n ? -1n : 1n) * ((scaled + divisor / 2n) / divisor);
}

export const fxQuerySchema = z.strictObject({
  through: closingDateSchema,
  currency: accountingCurrencySchema,
  rateMicros: z.number().int().positive(),
});
export const fxPostSchema = fxQuerySchema.extend({ token: z.string().regex(/^[a-f0-9]{64}$/), reason: z.string().trim().min(1).max(300) });
export type FxQuery = z.infer<typeof fxQuerySchema>;
export type FxPost = z.infer<typeof fxPostSchema>;
export type FxPosition = {
  accountId: string;
  account: string;
  nativeMinor: number;
  bookedMinor: number;
  previousMinor: number;
  targetMinor: number;
  adjustmentMinor: number;
};
export type FxMovement = {
  id: string;
  date: string;
  voucher: string;
  nativeMinor: number;
  bookedRateMicros: number;
  settlementRateMicros: number;
  controlMinor: number;
  settlementMinor: number;
  realizedMinor: number;
  roundingMinor: number;
};
export type FxPreview = FxQuery & {
  base: string;
  closedThrough: string | null;
  reversalDate: string;
  positions: FxPosition[];
  movements: FxMovement[];
  history: { id: string; date: string; voucher: string; memo: string }[];
  token: string;
};

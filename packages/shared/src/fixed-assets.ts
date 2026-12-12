import { z } from 'zod';
import type { AccountingLineDto } from './accounting.js';

const date = z.iso.date().refine(d => d >= '1900-01-01' && d <= '9899-12-31', 'Enter a date between 1900 and 9899.');
const common = { assetId: z.uuid(), revision: z.number().int().positive() };
export const assetCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('acquire'),
    tag: z.string().trim().min(1).max(48).toUpperCase(),
    name: z.string().trim().min(1).max(140),
    evidence: z.string().trim().min(1).max(240),
    policyReference: z.string().trim().min(1).max(160),
    rounding: z.literal('cumulative_half_up'),
    acquiredOn: date,
    inService: date,
    costMinor: z.number().int().positive(),
    residualMinor: z.number().int().nonnegative(),
    lifeMonths: z.number().int().min(1).max(600),
    policy: z.enum(['monthly', 'daily']),
    costId: z.uuid(),
    accumulatedId: z.uuid(),
    expenseId: z.uuid(),
    source: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('link'), journalId: z.uuid(), line: z.number().int().min(0).max(199) }),
      z.strictObject({ kind: z.literal('purchase'), paymentId: z.uuid() }),
    ]),
  }),
  z.strictObject({ action: z.literal('depreciate'), ...common, through: date }),
  z.strictObject({
    action: z.literal('dispose'),
    ...common,
    date,
    proceedsMinor: z.number().int().nonnegative(),
    cashId: z.uuid(),
    gainId: z.uuid(),
    lossId: z.uuid(),
    reason: z.string().trim().min(1).max(240),
  }),
  z.strictObject({ action: z.literal('reverse'), ...common, targetId: z.uuid(), reason: z.string().trim().min(1).max(240) }),
]);
export const assetPostSchema = z.strictObject({ requestId: z.uuid(), command: assetCommandSchema, token: z.string().regex(/^[a-f0-9]{64}$/) });
export type AssetCommand = z.infer<typeof assetCommandSchema>;
export type AssetPost = z.infer<typeof assetPostSchema>;
export type Acquisition = Extract<AssetCommand, { action: 'acquire' }>;
export type AssetEvent = {
  assetId: string;
  revision: number;
  requestId: string;
  command: AssetCommand;
  actorId: string;
  actorName: string;
  recordedAt: string;
  journalIds: string[];
  depreciationMinor: number;
};
export type FixedAsset = {
  id: string;
  registration: Acquisition;
  history: AssetEvent[];
  status: 'active' | 'disposed' | 'reversed';
  accumulatedMinor: number;
  bookMinor: number;
  lastThrough: string | null;
  latestId: string | null;
  disposedOn: string | null;
};
export type AssetEntry = {
  postingDate: string;
  memo: string;
  lines: AccountingLineDto[];
  reversalOfId: string | null;
  kind: 'acquisition' | 'depreciation' | 'disposal' | 'reversal';
};
export type AssetPreview = { token: string; entries: AssetEntry[]; depreciationMinor: number; gainMinor: number | null; schedule: DepreciationRow[] };
export type AssetRegister = {
  currency: string;
  closedThrough: string | null;
  assets: FixedAsset[];
  available: { journalId: string; line: number; accountId: string; costMinor: number; postingDate: string; voucher: string; memo: string }[];
  reconciliation: { accountId: string; role: 'cost' | 'accumulated'; registerMinor: number; ledgerMinor: number; differenceMinor: number }[];
};
export type DepreciationRow = { date: string; chargeMinor: number; accumulatedMinor: number; bookMinor: number };
const dayMs = 86400000;
const iso = (n: number) => new Date(n).toISOString().slice(0, 10);

// Cumulative straight-line charges round once to the nearest minor unit.
// Monthly includes the first month in full. Daily stops before the clamped anniversary.
export function depreciationSchedule(
  asset: Pick<Acquisition, 'costMinor' | 'residualMinor' | 'policy' | 'lifeMonths' | 'inService'>,
  disposedOn?: string | null,
) {
  const { inService, lifeMonths, costMinor, residualMinor, policy } = asset;
  const start = Date.parse(inService),
    first = new Date(start);
  const monthEnd = (offset: number) => Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + offset + 1, 0);
  const end = policy === 'monthly' ? monthEnd(lifeMonths - 1) : Math.min(monthEnd(lifeMonths), monthEnd(lifeMonths - 1) + first.getUTCDate() * dayMs) - dayMs;
  const stop = Math.min(end, disposedOn ? Date.parse(disposedOn) : end);
  const rows: DepreciationRow[] = [];
  let previous = 0;
  for (let i = 0; i <= lifeMonths; i++) {
    const last = monthEnd(i),
      current = Math.min(last, stop);
    // A mid-month retirement earns only the elapsed part of the final month.
    const days = new Date(last).getUTCDate();
    const denominator = BigInt(policy === 'daily' ? (end - start) / dayMs + 1 : lifeMonths * days);
    const numerator = BigInt(policy === 'daily' ? (current - start) / dayMs + 1 : i * days + new Date(current).getUTCDate());
    const accumulatedMinor = Number((BigInt(costMinor - residualMinor) * numerator + denominator / 2n) / denominator);
    rows.push({ date: iso(current), chargeMinor: accumulatedMinor - previous, accumulatedMinor, bookMinor: costMinor - accumulatedMinor });
    previous = accumulatedMinor;
    if (current === stop) break;
  }
  return rows;
}

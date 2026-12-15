import { z } from 'zod';
import { planningSum } from './planning.js';
import { taxPortion } from './tax-review.js';
import type { InsurancePolicy } from './brokerage-policies.js';

const rate = z.int().min(0).max(10000);
const evidence = z.string().trim().min(3).max(300);
export const commissionRuleSchema = z
  .strictObject({
    effectiveFrom: z.iso.date(),
    expiresOn: z.iso.date(),
    source: evidence,
    rounding: z.enum(['half-up', 'half-even']),
    vat: z.enum(['none', 'inclusive', 'separate', 'retained']),
    vatBps: rate,
    withholdingBps: rate.lt(10000),
    levyBps: rate,
    levyBase: z.enum(['income', 'fee']),
  })
  .refine(r => r.effectiveFrom <= r.expiresOn && (r.vat === 'none') === (r.vatBps === 0));
export type CommissionRule = z.infer<typeof commissionRuleSchema>;
const revision = { setupRevision: z.int().positive(), revision: z.int().nonnegative() };
const policy = { ...revision, policyId: z.uuid(), policyRevision: z.int().positive() };
const request = { requestId: z.uuid() };
export const commissionPreviewSchema = z.strictObject({
  ...policy,
  placement: evidence,
  entitlement: evidence,
  withholding: z.strictObject({ payer: evidence, certificate: evidence }).optional(),
});
export type CommissionInput = z.infer<typeof commissionPreviewSchema>;
export const commissionCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({ ...revision, ...request, action: z.literal('propose'), rule: commissionRuleSchema }),
  z.strictObject({ ...revision, ...request, action: z.enum(['approve', 'reject']), reason: evidence }),
  z.strictObject({ ...policy, ...request, action: z.enum(['hold', 'release']), reason: evidence }),
  commissionPreviewSchema.extend({ ...request, action: z.literal('recognise'), token: z.string().regex(/^[a-f0-9]{64}$/) }),
]);
export type CommissionCommand = z.infer<typeof commissionCommandSchema>;
const minor = z.int().nonnegative();
export const commissionAmountsSchema = z
  .strictObject({
    ruleVersion: z.int().positive(),
    eligibleMinor: minor.positive(),
    feeMinor: minor.positive(),
    grossMinor: minor.positive(),
    incomeMinor: minor,
    vatMinor: minor,
    separateVatMinor: minor,
    withholdingMinor: minor,
    deductionMinor: minor.positive(),
    levyBaseMinor: minor,
    levyMinor: minor,
  })
  .refine(
    a =>
      a.grossMinor === planningSum(a.incomeMinor, a.vatMinor) &&
      a.grossMinor === planningSum(a.deductionMinor, a.separateVatMinor, a.withholdingMinor) &&
      a.separateVatMinor <= a.vatMinor &&
      a.withholdingMinor <= a.incomeMinor &&
      a.feeMinor <= a.eligibleMinor &&
      a.deductionMinor <= a.eligibleMinor,
  );
export type CommissionAmounts = z.infer<typeof commissionAmountsSchema>;

export interface CommissionVersion {
  version: number;
  rule: CommissionRule;
  proposedBy: string;
  status: 'pending' | 'approved' | 'rejected';
  reviewedBy?: string;
  reason?: string;
  reviewedOn?: string;
}
export interface CommissionPreview {
  token: string;
  postingDate: string;
  amounts: CommissionAmounts;
  payableMinor: number;
}
export type CommissionEntry = {
  reversed?: boolean;
  date: string;
  amounts: CommissionAmounts;
  eventId: string;
  journalId: string;
  placement: string;
  entitlement: string;
  withholding?: CommissionInput['withholding'];
};
export interface PolicyCommission {
  policyId: string;
  revision: number;
  expectedMinor: number;
  earnedMinor: number;
  reservedMinor: number;
  transferredMinor: number;
  availableMinor: number;
  held: boolean;
  history: { action: 'hold' | 'release'; date: string; reason: string }[];
  entries: CommissionEntry[];
  issue?: 'correction' | 'rule' | 'hold' | 'risk' | 'receipt' | 'full' | 'limit';
}
export interface CommissionRegister {
  revision: number;
  today: string;
  canRecognise: boolean;
  canReview: boolean;
  rules: CommissionVersion[];
  current?: number;
  expiring: boolean;
  policies: PolicyCommission[];
  schedule: { period: string; ruleVersion: number; baseMinor: number; levyMinor: number }[];
}

// A change of terms never recalculates an earlier tax slice. Round cumulative
// amounts within a version and release only the difference, including the final kobo.
export function commissionShare(p: InsurancePolicy, eligible: number, version: CommissionVersion, entries: CommissionEntry[], date: string) {
  const { rule: r, version: ruleVersion } = version;
  const sum = (items: CommissionEntry[], key: keyof CommissionAmounts) => items.reduce((n, e) => planningSum(n, e.amounts[key]), 0);
  const prior = entries.filter(e => e.amounts.ruleVersion === ruleVersion);
  const portion = (base: number, rate: number, divisor = 10000) => taxPortion(base, rate, r.rounding, divisor);
  const feeMinor = portion(eligible, p.commissionBps) - sum(entries, 'feeMinor');
  const fee = planningSum(sum(prior, 'feeMinor'), feeMinor);
  const vatMinor = portion(fee, r.vatBps, r.vat === 'inclusive' ? 10000 + r.vatBps : 10000) - sum(prior, 'vatMinor');
  const incomeMinor = feeMinor - (r.vat === 'inclusive' ? vatMinor : 0);
  const grossMinor = planningSum(incomeMinor, vatMinor);
  const separateVatMinor = r.vat === 'separate' ? vatMinor : 0;
  const withholdingMinor = portion(planningSum(sum(prior, 'incomeMinor'), incomeMinor), r.withholdingBps) - sum(prior, 'withholdingMinor');
  const deductionMinor = grossMinor - separateVatMinor - withholdingMinor;
  const year = prior.filter(e => e.date.slice(0, 4) === date.slice(0, 4));
  const levyBaseMinor = r.levyBase === 'income' ? incomeMinor : feeMinor;
  const levyMinor = portion(planningSum(sum(year, 'levyBaseMinor'), levyBaseMinor), r.levyBps) - sum(year, 'levyMinor');
  return commissionAmountsSchema.parse({
    ruleVersion,
    eligibleMinor: eligible,
    feeMinor,
    grossMinor,
    incomeMinor,
    vatMinor,
    separateVatMinor,
    withholdingMinor,
    deductionMinor,
    levyBaseMinor,
    levyMinor,
  });
}

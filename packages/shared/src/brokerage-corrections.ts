import { z } from 'zod';
import { bankProofSchema } from './brokerage-collections.js';
import { clientInstructionsSchema } from './brokerage-policies.js';

const text = z.string().trim().min(3).max(300);
const positive = z.int().positive(),
  money = z.int().nonnegative();
const base = { requestId: z.uuid(), setupRevision: positive };
const existing = { ...base, caseId: z.uuid(), revision: positive };
const proposal = {
  ...base,
  revision: z.literal(0),
  policyId: z.uuid(),
  policyRevision: positive,
  eventRevision: money,
  postingDate: z.iso.date(),
  reason: text,
  evidence: text,
};
const bank = bankProofSchema.omit({ timing: true });
export const correctionCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({ ...proposal, action: z.literal('cancel'), amountMinor: money }),
  z.strictObject({ ...proposal, action: z.literal('reverse'), sourceId: z.uuid() }),
  z.strictObject({ ...proposal, action: z.literal('replace'), replaces: text }),
  z.strictObject({ ...existing, action: z.enum(['approve', 'reject', 'approveRefund', 'rejectRefund']), reason: text }),
  z.strictObject({ ...existing, action: z.literal('recover'), from: z.enum(['office', 'insurer']), bank, officeEvidence: text.optional() }),
  z.strictObject({ ...existing, action: z.literal('requestRefund'), instructions: clientInstructionsSchema.extend({ bank: text }), evidence: text }),
  z.strictObject({ ...existing, action: z.enum(['uncertain', 'noDebit']), evidence: text }),
  z.strictObject({ ...existing, action: z.literal('refund'), bank }),
]);
export type CorrectionCommand = z.infer<typeof correctionCommandSchema>;
export type CorrectionRequest = Extract<CorrectionCommand, { revision: 0 }>;
export const correctionKinds = ['reversal', 'return', 'insurerRecovery', 'officeRecovery', 'refund'] as const;
export type CorrectionKind = (typeof correctionKinds)[number];
export const brokerageCreditSchema = z.strictObject({
  eventId: z.uuid(),
  date: z.iso.date(),
  ruleVersion: positive,
  feeMinor: money,
  incomeMinor: money,
  vatMinor: money,
  separateVatMinor: money,
  withholdingMinor: money,
  deductionMinor: money,
  levyBaseMinor: money,
  levyMinor: money,
});
export type BrokerageCredit = z.infer<typeof brokerageCreditSchema>;
export const correctionPlanSchema = z.strictObject({
  kind: z.enum(['reverse', 'replace', 'cancel']),
  policyRevision: positive,
  eventRevision: money,
  postingDate: z.iso.date(),
  note: z.string(),
  sourceId: z.uuid().optional(),
  originalMinor: money,
  amountMinor: money,
  remainingMinor: money,
  officeMinor: money,
  insurerMinor: money,
  officeRecoveryMinor: money,
  insurerRecoveryMinor: money,
  allocations: z.array(z.strictObject({ eventId: z.uuid(), date: z.iso.date(), originalMinor: positive, appliedMinor: money, remainingMinor: money })),
  credits: z.array(brokerageCreditSchema),
});
export type CorrectionPlan = z.infer<typeof correctionPlanSchema>;
export type CorrectionStatus = 'pending' | 'rejected' | 'completed' | 'recovering' | 'funded' | 'reviewRefund' | 'authorised' | 'uncertain' | 'refunded';
export interface CorrectionView extends CorrectionPlan {
  id: string;
  policyId: string;
  revision: number;
  status: CorrectionStatus;
  reason: string;
  evidence?: string;
  canReview: boolean;
  officeOutstandingMinor: number;
  insurerOutstandingMinor: number;
  beneficiary?: string;
  history: {
    action: CorrectionCommand['action'];
    actor: string;
    at: string;
    reason?: string;
    reference?: string;
    amountMinor?: number;
    date?: string;
    from?: string;
  }[];
}
export interface CorrectionRegister {
  today: string;
  canCorrect: boolean;
  canRequest: boolean;
  canSettle: boolean;
  cases: CorrectionView[];
  policies: { policyId: string; eventRevision: number; receivedMinor: number; source?: { id: string; kind: string; amountMinor: number; date: string } }[];
}

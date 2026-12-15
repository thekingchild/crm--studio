import { z } from 'zod';
import { financeDecisionSchema } from './finance-approvals.js';
import { bankProofSchema } from './brokerage-collections.js';

export const transferKind = z.enum(['remittance', 'transfer']);
export type TransferKind = z.infer<typeof transferKind>;
const positive = z.int().positive();
const allocation = z.strictObject({ policyId: z.uuid(), amountMinor: positive });
export const transferPreviewSchema = z
  .strictObject({
    setupRevision: positive,
    kind: transferKind,
    allocations: z.array(allocation).min(1).max(50),
  })
  .refine(v => (v.kind === 'remittance' || v.allocations.length === 1) && new Set(v.allocations.map(a => a.policyId)).size === v.allocations.length);
export type TransferInput = z.infer<typeof transferPreviewSchema>;
const identity = { requestId: z.uuid(), fingerprint: z.string().regex(/^[a-f0-9]{64}$/) };
const existing = { ...identity, transferId: z.uuid(), setupRevision: positive, revision: positive };
const reason = z.string().trim().min(3).max(300);
export const transferCommandSchema = z.discriminatedUnion('action', [
  transferPreviewSchema.safeExtend({ ...identity, action: z.literal('request'), revision: z.literal(0) }),
  z.strictObject({ ...existing, action: financeDecisionSchema.shape.decision, reason }),
  z.strictObject({ ...existing, action: z.enum(['uncertain', 'failed']), evidence: reason }),
  z.strictObject({ ...existing, action: z.literal('confirm'), bank: bankProofSchema.omit({ timing: true }), officeEvidence: reason.optional() }),
]);
export type TransferCommand = z.infer<typeof transferCommandSchema>;

export interface TransferBalance {
  policyId: string;
  insurerMinor: number;
  officeMinor: number;
  reservedInsurerMinor: number;
  reservedOfficeMinor: number;
  held: boolean;
  beneficiary?: string;
}
const money = z.int().nonnegative();
export const transferPlanSchema = z.strictObject({
  kind: transferKind,
  setupRevision: positive,
  insurerId: z.uuid(),
  insurer: z.string(),
  source: z.string(),
  beneficiary: z.string(),
  amountMinor: positive,
  allocations: z
    .array(
      allocation.extend({
        reference: z.string(),
        policyRevision: positive,
        commissionRevision: money,
        receivedMinor: money,
        previousMinor: money,
        remainingMinor: money,
        disputedMinor: money,
        held: z.boolean(),
        feeMinor: money,
        vatMinor: money,
        separateVatMinor: money,
        withholdingMinor: money,
        deductionMinor: money,
      }),
    )
    .min(1)
    .max(50),
});
export type TransferPlan = z.infer<typeof transferPlanSchema>;
export type TransferPreview = TransferPlan & { fingerprint: string };
export type TransferStatus = 'pending' | 'approved' | 'rejected' | 'expired' | 'uncertain' | 'failed' | 'confirmed';
export interface TransferView extends TransferPreview {
  reversed?: boolean;
  id: string;
  revision: number;
  status: TransferStatus;
  requester: string;
  reviewer?: string;
  reason?: string;
  investigation?: string;
  requestedAt: string;
  expiresAt: string;
  canDecide: boolean;
  valueDate?: string;
  reference?: string;
  advice?: string;
}
export interface TransferRegister {
  canRequest: boolean;
  canApprove: boolean;
  canSettle: boolean;
  today: string;
  balances: TransferBalance[];
  requests: TransferView[];
}

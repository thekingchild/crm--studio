import { z } from 'zod';

const text = (max: number) => z.string().trim().min(1).max(max);
const rate = z.int().min(0).max(10000);
export const clientInstructionsSchema = z.strictObject({ accountName: text(160), accountNumber: z.string().regex(/^\d{10}$/) });
const recipient = z.strictObject({ name: text(120), email: z.email().max(254).toLowerCase() });
const agreement = z.strictObject({
  insuranceClass: text(80),
  effectiveFrom: z.iso.date(),
  terms: text(2000),
  partialCommission: z.boolean().optional(),
  commissionBps: rate,
  limitBps: rate,
});
const versionedTerms = agreement.extend({ version: z.int().positive() });
export type Agreement = z.infer<typeof versionedTerms>;
const identity = { id: z.uuid(), revision: z.int().positive() };
export const insurerSchema = z.strictObject({
  ...identity,
  name: text(160),
  recipients: z.array(recipient.extend({ id: z.uuid() })),
  agreements: z.array(versionedTerms),
});
export type Insurer = z.infer<typeof insurerSchema>;
// A newer agreement replaces the terms for its class from its effective date.
export function effectiveAgreement(insurer: Insurer, insuranceClass: string, inception: string) {
  return insurer.agreements
    .filter(a => a.insuranceClass.toLowerCase() === insuranceClass.trim().toLowerCase() && a.effectiveFrom <= inception)
    .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom) || b.version - a.version)[0];
}

const setupRevision = z.int().positive();
export const placementSchema = z
  .strictObject({
    customerId: z.uuid(),
    insurerId: z.uuid(),
    agreementVersion: z.int().positive(),
    risk: text(2000),
    premiumMinor: z.int().positive(),
    inception: z.iso.date(),
    due: z.iso.date(),
    expiry: z.iso.date(),
    commissionBps: rate,
    override: z.strictObject({ reason: text(300), authority: text(180) }).optional(),
  })
  .refine(p => p.expiry >= p.inception && p.due <= p.expiry);
export const policyPreviewSchema = z.strictObject({ setupRevision, placement: placementSchema });
const command = { requestId: z.uuid(), setupRevision, revision: z.int().nonnegative() };
const existing = { ...command, policyId: z.uuid() };
const delivery = { deliveredAt: z.iso.datetime({ offset: true }), evidence: text(300) };
export const policyCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({
    ...command,
    action: z.literal('insurer'),
    name: text(160),
    recipient,
    beneficiary: clientInstructionsSchema.extend({ bank: text(80) }).optional(),
  }),
  z.strictObject({
    ...command,
    action: z.literal('beneficiary'),
    insurerId: z.uuid(),
    beneficiary: clientInstructionsSchema.extend({ bank: text(80) }),
    reason: text(300),
  }),
  z.strictObject({ ...command, action: z.literal('recipients'), insurerId: z.uuid(), recipients: z.array(recipient).min(1).max(30) }),
  z.strictObject({ ...command, action: z.literal('agreement'), insurerId: z.uuid(), agreement }),
  z.strictObject({ ...command, action: z.literal('place'), placement: placementSchema }),
  z.strictObject({ ...existing, action: z.literal('number'), policyNumber: text(100) }),
  z.strictObject({ ...existing, action: z.literal('edit'), placement: placementSchema }),
  z.strictObject({ ...existing, action: z.literal('issue') }),
  z.strictObject({ ...existing, action: z.literal('renew') }),
  z.strictObject({ ...existing, action: z.literal('replace'), replaces: text(32), reason: text(300) }),
  z.strictObject({ ...existing, action: z.literal('riskDelivery'), recipientId: z.uuid(), ...delivery }),
  z.strictObject({
    ...existing,
    action: z.literal('fileCover'),
    kind: z.enum(['policy', 'coverNote']),
    original: text(300),
    issuedAt: z.iso.datetime({ offset: true }),
  }),
  z.strictObject({ ...existing, action: z.literal('coverDelivery'), contactId: z.uuid(), ...delivery }),
]);
export type PolicyCommand = z.infer<typeof policyCommandSchema>;
export type Placement = z.infer<typeof placementSchema>;
const debitNoteSchema = z.strictObject({
  number: text(32),
  issuedAt: z.iso.datetime(),
  version: z.int().positive(),
  replaces: text(32).optional(),
  reason: text(300).optional(),
});
const recordedDelivery = z.strictObject({ ...delivery, recipientId: z.uuid(), recipient: text(512) });
export const insurancePolicySchema = placementSchema.safeExtend({
  ...identity,
  customer: text(512),
  insurer: text(160),
  reference: text(64),
  policyNumber: text(100).optional(),
  renewedFrom: z.uuid().optional(),
  agreement: versionedTerms,
  riskDelivery: recordedDelivery.optional(),
  cover: z
    .strictObject({
      kind: z.enum(['policy', 'coverNote']),
      original: text(300),
      issuedAt: z.iso.datetime({ offset: true }),
      delivery: recordedDelivery.optional(),
    })
    .optional(),
  notes: z.array(debitNoteSchema),
});
export type InsurancePolicy = z.infer<typeof insurancePolicySchema>;
export interface PolicyRegister {
  corrections?: import('./brokerage-corrections.js').CorrectionRegister;
  cancelled: string[];
  pendingCorrections: string[];
  transfers?: import('./brokerage-transfers.js').TransferRegister;
  commission?: import('./brokerage-commission.js').CommissionRegister;
  collections: import('./brokerage-collections.js').CollectionView[];
  canVerify: boolean;
  canNotify: boolean;
  setupRevision: number;
  customers: { id: string; name: string; contacts: { id: string; name: string; portalEnabled: boolean }[] }[];
  insurers: Insurer[];
  policies: InsurancePolicy[];
  canIssue: boolean;
  canPlace: boolean;
  canManage: boolean;
  canDocument: boolean;
  canPreview: boolean;
}

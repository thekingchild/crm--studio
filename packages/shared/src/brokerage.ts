import { clientInstructionsSchema } from './brokerage-policies.js';
import { z } from 'zod';
import { taxPortion } from './tax-review.js';

// These are opt-in grants tied to a staff member AND their current role.
// Keeping them out of PERMISSIONS prevents role defaults, clones and API keys inheriting them.
export const brokeragePermissions = [
  'manage',
  'preview',
  'read',
  'place',
  'renew',
  'documents',
  'notify',
  'verify',
  'recognise',
  'reviewRules',
  'request',
  'approve',
  'settle',
  'reconcile',
  'correct',
  'audit',
  'export',
] as const;
export type BrokeragePermission = (typeof brokeragePermissions)[number];

// Independent grants never substitute for the underlying CRM and accounting rights.
export function eligibleBrokeragePermissions(roleKey: string, permissions: string[]): BrokeragePermission[] {
  if (roleKey === 'owner') return [...brokeragePermissions];
  return brokeragePermissions.filter(p => {
    if (['verify', 'recognise', 'reviewRules', 'request', 'approve', 'settle', 'reconcile', 'correct'].includes(p) && !permissions.includes('accounting:read'))
      return false;
    if (['recognise', 'settle', 'correct'].includes(p)) return permissions.includes('accounting:post');
    if (p === 'reconcile') return permissions.includes('accounting:reconcile');
    if (['place', 'renew', 'documents', 'notify', 'read', 'export'].includes(p)) return permissions.includes('customers:read');
    return true;
  });
}

export const brokerageStates = ['off', 'setup', 'active', 'winding_down', 'archived'] as const;
export type BrokerageState = (typeof brokerageStates)[number];
export interface BrokerageAccess {
  status: BrokerageState;
  revision: number;
  permissions: BrokeragePermission[];
}

const grants = z
  .array(
    z.strictObject({
      userId: z.uuid(),
      roleId: z.uuid(),
      permissions: z
        .array(z.enum(brokeragePermissions))
        .min(1)
        .max(brokeragePermissions.length)
        .refine(values => new Set(values).size === values.length),
    }),
  )
  .max(500)
  .refine(rows => new Set(rows.map(row => row.userId)).size === rows.length);
export type BrokerageGrant = z.infer<typeof grants>[number];

const bank = z.strictObject({ name: z.string().trim().max(80), last4: z.string().regex(/^\d{0,4}$/) });
const prefix = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9-]{0,12}$/);
const rate = z.int().min(0).max(10000).nullable();
export const brokerageDraftSchema = z.strictObject({
  firm: z.string().trim().max(160),
  licence: z.string().trim().max(80),
  expiresOn: z.union([z.literal(''), z.iso.date()]),
  clientBank: bank,
  officeBank: bank,
  officeAccountId: z.uuid().nullable(),
  commissionBps: rate,
  vatBps: rate,
  vat: z.enum(['unreviewed', 'inclusive', 'separate', 'retained', 'none']),
  withholdingBps: rate,
  levyBps: rate,
  prefixes: z.strictObject({ debit: prefix, receipt: prefix, credit: prefix, advice: prefix }),
});
export type BrokerageDraft = z.infer<typeof brokerageDraftSchema>;
export function newBrokerageDraft(): BrokerageDraft {
  return {
    firm: '',
    licence: '',
    expiresOn: '',
    clientBank: { name: '', last4: '' },
    officeBank: { name: '', last4: '' },
    officeAccountId: null,
    commissionBps: null,
    vatBps: null,
    vat: 'unreviewed',
    withholdingBps: null,
    levyBps: null,
    prefixes: { debit: 'DN', receipt: 'PR', credit: 'ICN', advice: 'RA' },
  };
}

const version = { requestId: z.uuid(), revision: z.int().nonnegative().max(2147483646) };
const controlNumber = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,31}$/)
  .toUpperCase();
export const bookSelectionSchema = z.strictObject({
  commissionReceivable: controlNumber,
  commissionIncome: controlNumber,
  vatPayable: controlNumber,
  withholdingRecoverable: controlNumber,
});
export type BookSelection = z.infer<typeof bookSelectionSchema>;
export const brokerageCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({ ...version, action: z.enum(['start', 'cancel', 'activate', 'suspend', 'archive']) }),
  z.strictObject({ ...version, action: z.literal('provision'), numbers: bookSelectionSchema, token: z.string().regex(/^[a-f0-9]{64}$/) }),
  z.strictObject({ ...version, action: z.literal('verifyBank'), bank: z.enum(['client', 'office']), evidence: z.string().trim().min(3).max(180) }),
  z.strictObject({ ...version, action: z.literal('instructions'), instructions: clientInstructionsSchema }),
  z.strictObject({ ...version, action: z.literal('reopen'), reason: z.string().trim().min(1).max(300) }),
  z.strictObject({ ...version, action: z.literal('save'), draft: brokerageDraftSchema, grants: grants.optional() }),
]);
export type BrokerageCommand = z.infer<typeof brokerageCommandSchema>;
export const brokerageSnapshotSchema = z.strictObject({
  draft: brokerageDraftSchema,
  grants,
  reason: z.string().optional(),
  instructions: clientInstructionsSchema.optional(),
  verification: z.strictObject({ client: z.string().optional(), office: z.string().optional() }).optional(),
});
export type BrokerageSnapshot = z.infer<typeof brokerageSnapshotSchema>;

export interface BrokerageMember {
  id: string;
  roleId: string;
  name: string;
  role: string;
  eligible: BrokeragePermission[];
}
export interface BrokerageHistory {
  revision: number;
  action: BrokerageCommand['action'];
  at: string;
  actorId: string;
  status: BrokerageState;
  fields: string[];
  grants?: BrokerageGrant[];
  reason?: string;
}
export interface BrokerageSetup extends BrokerageAccess {
  books?: BrokerageBookStatus;
  draft?: BrokerageDraft;
  grants?: BrokerageGrant[];
  members?: BrokerageMember[];
  accounts?: { id: string; name: string }[];
  history?: BrokerageHistory[];
  missing?: string[];
  sample?: ReturnType<typeof brokerageSample>;
}

export function brokerageMissing(d: BrokerageDraft, assignments: BrokerageGrant[], currency: string, today: string) {
  const missing: string[] = [];
  if (currency !== 'NGN') missing.push('currency');
  if (!d.firm) missing.push('firm');
  if (!d.licence || !d.expiresOn || d.expiresOn < today) missing.push('licence');
  if (!d.clientBank.name || d.clientBank.last4.length !== 4) missing.push('clientBank');
  if (!d.officeBank.name || d.officeBank.last4.length !== 4) missing.push('officeBank');
  if (!d.officeAccountId) missing.push('ledger');
  if (d.commissionBps === null) missing.push('commission');
  if (d.vat === 'unreviewed' || (d.vat !== 'none' && !d.vatBps) || d.withholdingBps === null || d.levyBps === null) missing.push('tax');
  const codes = Object.values(d.prefixes);
  if (codes.includes('') || new Set(codes).size !== codes.length) missing.push('prefixes');
  const reviewers = assignments.filter(g => g.permissions.includes('approve'));
  if (!assignments.some(g => g.permissions.includes('request') && reviewers.some(r => r.userId !== g.userId))) missing.push('reviewers');
  return missing;
}

// INS01 example only. Unreviewed defaults never become live terms.
export function brokerageSample(d: BrokerageDraft) {
  const premium = 100_000_000;
  const rate = d.commissionBps ?? 500;
  const fee = taxPortion(premium, rate, 'half-up');
  const vatRate = d.vat === 'none' || d.vat === 'unreviewed' ? 0 : (d.vatBps ?? 0);
  const vat = taxPortion(fee, vatRate, 'half-up', d.vat === 'inclusive' ? 10000 + vatRate : 10000);
  const income = d.vat === 'inclusive' ? fee - vat : fee;
  const retained = fee + (d.vat === 'retained' ? vat : 0);
  return { premium, rate, fee, income, vat, retained, payable: premium - retained, separateVat: d.vat === 'separate' ? vat : 0 };
}

// Only office controls are chart accounts. The client register has its own namespace.
export const brokerageControls = {
  commissionReceivable: { number: '1310', name: 'Commission receivable', accountClass: 'asset' },
  commissionIncome: { number: '4300', name: 'Brokerage commission income', accountClass: 'income' },
  vatPayable: { number: '2150', name: 'Brokerage VAT payable', accountClass: 'liability' },
  withholdingRecoverable: { number: '1520', name: 'Brokerage withholding recoverable', accountClass: 'asset' },
} as const;
export type BrokerageControl = keyof typeof brokerageControls;
export const controlKeys = Object.keys(brokerageControls) as BrokerageControl[];
export const isBrokerageControl = (systemKey?: string | null) => !!systemKey?.startsWith('brokerage:');
export interface BookPreview {
  revision: number;
  office: string;
  controls: { key: BrokerageControl; number: string; name: string; existing: boolean }[];
  conflicts: string[];
  token: string;
}
export interface BrokerageBookStatus {
  clientBankId: string;
  controls: Record<BrokerageControl, string>;
  clientVerified: boolean;
  officeVerified: boolean;
  instructionsReady: boolean;
}
export const brokerageKinds = ['receipt', 'commission', 'transfer', 'remittance'] as const;
export type BrokerageKind = (typeof brokerageKinds)[number];
export type ClientLine = { account: 'clientBank' | 'insurerPayable' | 'dueToOffice' | 'unapplied' | 'returnPayable'; debitMinor: number; creditMinor: number };
export const brokerageDocumentSchema = z.strictObject({
  id: z.uuid(),
  version: z.int().positive(),
  kind: z.enum(['receipt', 'advice']),
  audience: z.enum(['customer', 'insurer']),
  recipientId: z.uuid(),
});
export type BrokerageDocument = z.infer<typeof brokerageDocumentSchema>;

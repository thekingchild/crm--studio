import { z } from 'zod';
import type { ClientBalance, ClientReport, ClientException } from './brokerage-reconciliation.js';
import type { BrokerageCredit } from './brokerage-corrections.js';

export const brokerageReportFilter = z
  .strictObject({
    from: z.iso.date(),
    through: z.iso.date(),
    customerId: z.uuid().optional(),
    policyId: z.uuid().optional(),
    insurerId: z.uuid().optional(),
    insuranceClass: z.string().trim().min(1).max(80).optional(),
    combined: z.literal('1').optional(),
  })
  .refine(f => f.from <= f.through && f.from >= '1900-01-01' && (!f.combined || !(f.policyId || f.customerId || f.insurerId || f.insuranceClass)));
export type BrokerageReportFilter = z.infer<typeof brokerageReportFilter>;
export const brokerageRegisters = [
  'premiums',
  'returns',
  'renewals',
  'insurers',
  'commissions',
  'tax',
  'movements',
  'aged',
  'follow-up',
  'regulatory',
] as const;
export type BrokerageRegister = (typeof brokerageRegisters)[number];
export type PremiumActivity = {
  demandedMinor: number;
  collectedMinor: number;
  returnedMinor: number;
  refundedMinor: number;
};
export type FinancialActivity = {
  remittedMinor: number;
  earnedMinor: number;
  incomeMinor: number;
  transferredMinor: number;
};
export type PolicyPosition = {
  insurerMinor: number;
  officeMinor: number;
  reservedOfficeMinor: number;
  availableOfficeMinor: number;
  reservedInsurerMinor: number;
  availableInsurerMinor: number;
  returnMinor: number;
  held: boolean;
};
export type ReportPolicy = {
  id: string;
  customerId: string;
  customer: string;
  insurerId: string;
  insurer: string;
  insuranceClass: string;
  reference: string;
  policyNumber?: string;
  note?: string;
  issuedOn?: string;
  due: string;
  expiry: string;
  inception: string;
  cancelledOn?: string;
  demandMinor: number;
  receivedMinor: number;
  outstandingMinor: number;
  activity: PremiumActivity;
  finance?: { activity: FinancialActivity; position: PolicyPosition };
};
export type BrokerageIssue = {
  kind: 'notice' | 'pendingNotice' | 'cover' | 'number' | 'risk' | 'renewal';
  policyId: string;
  date: string;
  sourceId: string;
  dueAt?: string;
};
export type ReportMovement = {
  id: string;
  policyId: string | null;
  date: string;
  recordedOn: string;
  kind: string;
  sourceId?: string;
  receipt?: string;
  debitMinor: number;
  creditMinor: number;
  insurerMinor: number;
  officeMinor: number;
  returnMinor: number;
  unappliedMinor: number;
  journalId?: string;
  clientStatement?: string;
  officeStatement?: string;
};
export type ReviewForm = {
  name: string;
  version: string;
  status: 'Draft' | 'Reviewed';
  review?: { by: string; on: string; source: string; from: string; through: string };
};
export type ServiceActivity = {
  currency: string;
  invoicedMinor: number;
  collectedMinor: number;
  missingRates: string[];
  rows: { kind: 'invoice' | 'payment'; id: string; invoiceId?: string; label: string; date: string; amountMinor: number }[];
};
export type OfficeActivity = {
  pendingPostings: boolean;
  serviceIncomeMinor: number;
  commissionIncomeMinor: number;
  otherIncomeMinor: number;
  totalIncomeMinor: number;
  bankMinor: number;
  trial: { id: string; label: string; openingMinor: number; debitMinor: number; creditMinor: number; closingMinor: number }[];
  journals: {
    id: string;
    voucher: string;
    date: string;
    sourceType: string;
    sourceId: string | null;
    serviceMinor: number;
    commissionMinor: number;
    otherMinor: number;
    bankMinor: number;
  }[];
};
export interface BrokerageReport {
  from: string;
  through: string;
  generatedAt: string;
  scope: 'workspace' | 'assigned' | 'filtered';
  canCombine: boolean;
  exports: BrokerageRegister[];
  activity: PremiumActivity;
  outstandingMinor: number;
  policies: ReportPolicy[];
  receipts: { id: string; policyId: string; date: string; recordedOn: string; number?: string; amountMinor: number; reverses?: string }[];
  returns: { id: string; caseId: string; policyId: string; date: string; kind: string; amountMinor: number; sourceId?: string }[];
  issues: BrokerageIssue[];
  finance?: {
    activity: FinancialActivity;
    position: Omit<PolicyPosition, 'held'>;
    trial: ClientBalance[];
    heldMinor: number;
    unappliedMinor: number;
    differenceMinor: number;
    insurers: ClientReport['insurers'];
    movements: ReportMovement[];
    commissions: (BrokerageCredit & { id: string; policyId: string; journalId: string | null; kind: string })[];
    aged: { policyId: string; insurerId: string; sourceId: string; amountMinor: number; dueOn: string; daysOverdue: number }[];
    forms: ReviewForm[];
  };
  reconciliation?: { exceptions: ClientException[]; signed: ClientReport['signed'] };
  combined?: { service: ServiceActivity; office: OfficeActivity };
}

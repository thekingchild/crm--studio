import { z } from 'zod';
import { PAYMENT_PROVIDERS, type PaymentProvider } from './payments.js';

export const settlementByteLimit = 1024 * 1024;
export const settlementPageLimit = 25;
export const settlementInputSchema = z.object({
  provider: z.enum(PAYMENT_PROVIDERS),
  json: z.string().min(1).max(settlementByteLimit),
  payoutId: z
    .string()
    .trim()
    .regex(/^\d{1,20}$/, 'Enter the numeric Paystack payout ID.')
    .optional(),
  pages: z.array(z.string().min(1).max(settlementByteLimit)).min(1).max(settlementPageLimit).optional(),
});
export const settlementCommitSchema = settlementInputSchema.extend({ fingerprint: z.string().regex(/^[a-f0-9]{64}$/) });
export type SettlementInput = z.output<typeof settlementInputSchema>;
export interface SettlementLine {
  kind: 'charge' | 'refund';
  transactionId: string;
  reference: string;
  refundId: string;
  amountMinor: number;
  feeMinor: number;
  customerFeeMinor: number | null;
}
export interface SettlementReport {
  provider: PaymentProvider;
  payoutId: string;
  reference: string;
  /** Missing on older reports and reports with a confirmed payout date. */
  dateBasis?: 'due';
  date: string;
  currency: string;
  grossMinor: number;
  feesMinor: number;
  refundMinor: number;
  adjustmentMinor: number;
  netMinor: number;
  differenceMinor: number;
  lines: SettlementLine[];
}
export type SettlementTotal = Pick<SettlementReport, 'provider' | 'currency' | 'grossMinor' | 'feesMinor' | 'refundMinor' | 'adjustmentMinor' | 'netMinor'> & {
  payouts: number;
};
export interface SettlementSummary {
  dateBasis?: 'due' | null;
  id: string;
  importedAt: string;
  importedBy: string;
  provider: PaymentProvider;
  payoutId: string;
  date: string;
  currency: string;
  netMinor: number;
  voided: { at: string; by: string; reason: string } | null;
}
export interface SettlementReview extends Omit<SettlementReport, 'lines'> {
  transfer?: { bankId: string; clearingId: string; token: string; journalId?: string; reversed?: boolean };
  saved: SettlementSummary | null;
  fingerprint: string;
  customerFeeMinor: number;
  merchantFeeMinor: number;
  unclassifiedFeeMinor: number;
  issues: string[];
  lines: (SettlementLine & {
    paymentId: string | null;
    invoiceId: string | null;
    journals: { id: string; voucher: string }[];
    issues: string[];
  })[];
  bankLines: { statementId: string; lineId: string; date: string; reference: string }[];
}

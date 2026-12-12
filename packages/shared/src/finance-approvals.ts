import { z } from 'zod';
import type { ExpenseApproval, ExpenseInbox, ExpensePolicy } from './expense-approvals.js';

export const financeActions = ['discount', 'credit', 'refund'] as const;
export type FinanceAction = (typeof financeActions)[number];
export const financeDecisionSchema = z.object({
  token: z.string().uuid(),
  decision: z.enum(['approve', 'reject']),
  reason: z.string().trim().max(500).optional(),
});
export interface FinanceCommand {
  method: 'POST' | 'PATCH';
  path: string;
  body: unknown;
}
// Only values needed for review belong here. Never copy an execution payload.
export interface FinancePricing {
  lines: { name: string; description?: string; quantity: number; unitPriceMinor: number; netMinor: number; selected: boolean }[];
  subtotalMinor: number;
  discountMinor: number;
  taxTotalMinor: number;
  adjustmentMinor: number;
}
export interface FinanceDetails {
  pricing?: FinancePricing;
  reference?: string;
  date?: string;
  dueDate?: string;
  expiryDate?: string;
  reason?: string;
  notes?: string;
  method?: string;
  provider?: string;
  invoiceId?: string | null;
  previousTotalMinor?: number;
  previousCurrency?: string;
  availableMinor?: number;
  allocations?: { invoiceId: string; amountMinor: number; version: number }[];
}
export interface FinanceRequest {
  id: string;
  action: FinanceAction;
  operation: string;
  customerId: string | null;
  currency: string;
  amountMinor: number;
  documentId: string | null;
  documentVersion: string;
  documentTotalMinor: number;
  description: string;
  fingerprint: string;
  approval: ExpenseApproval;
  status: 'pending' | 'approved' | 'rejected' | 'consumed';
  createdAt: string;
  consumedAt?: string;
  decisions: { actorId: string; at: string; decision: 'approve' | 'reject'; reason?: string }[];
  command?: FinanceCommand;
  details?: FinanceDetails;
}
export interface FinanceInbox {
  policies: Record<FinanceAction, ExpensePolicy>;
  reviewers: ExpenseInbox['reviewers'];
  requests: (FinanceRequest & { canDecide: boolean; reviewerUnavailable: boolean; customerName?: string })[];
}

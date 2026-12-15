import { z } from 'zod';

const revision = z.number().int().nonnegative();
const reason = z.string().trim().min(1, 'Enter a reason for this decision').max(500);
export const closingDateSchema = z.iso
  .date()
  .min(10)
  .refine(d => d >= '0001-01-01' && d < '9999-12-31', 'Choose a valid closing date with a following open day');
export const periodDecisionSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('close'),
    through: closingDateSchema,
    revision,
    reason,
    checkBank: z.boolean(),
    token: z.string().regex(/^[a-f0-9]{64}$/),
    exceptionNote: z.string().trim().max(1000).default(''),
  }),
  z.strictObject({ action: z.literal('reopen'), through: closingDateSchema.nullable(), revision, reason }),
]);
export type PeriodCommand = z.infer<typeof periodDecisionSchema>;
export type PeriodIssue = {
  kind: 'draft' | 'posting' | 'imbalance' | 'payment' | 'statement' | 'brokerage';
  id: string;
  date: string;
  reference: string;
  detail: string;
  amountMinor?: number;
  currency?: string;
};
export type PeriodBalance = {
  accountId: string;
  number: string;
  name: string;
  openingMinor: number;
  debitMinor: number;
  creditMinor: number;
  closingMinor: number;
};
export type PeriodSnapshot = {
  after: string | null;
  through: string;
  currency: string;
  checkBank: boolean;
  signedStatements: number;
  client?: import('./brokerage-reconciliation.js').ClientSnapshot;
  journalCount: number;
  debitMinor: number;
  creditMinor: number;
  balances: PeriodBalance[];
  issues: PeriodIssue[];
  token: string;
};
export type PeriodDecision = {
  revision: number;
  action: PeriodCommand['action'];
  previous: string | null;
  through: string | null;
  actorId: string;
  actorName: string;
  at: string;
  reason: string;
  exceptionNote: string;
  reopenedRevision: number | null;
};
export type PeriodStatus = {
  closedThrough: string | null;
  revision: number;
  reopenTo: string | null;
  history: PeriodDecision[];
};
export function periodBlocker(item: PeriodIssue) {
  return item.kind !== 'payment' && item.kind !== 'statement';
}

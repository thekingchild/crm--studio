import { z } from 'zod';
import { taxReviewSchema, computeTaxReview, type TaxReviewInput, taxPortion } from './tax-review.js';
export type TaxRules = Pick<TaxReviewInput, 'vatBps' | 'whtBps' | 'vatCode' | 'whtCode' | 'effectiveOn' | 'rounding' | 'vatAccount' | 'whtAccount'> & {
  version: number;
  vatAccountId: string;
  whtAccountId: string;
};
export type TaxPolicy = {
  revision: number;
  enabled: boolean;
  approved: TaxRules | null;
  pending: { rules: TaxRules; requestedBy: string; author: string; reason: string } | null;
  history: { action: TaxAction['action']; actor: string; version: number; reason: string; at: string }[];
};
export const taxActionSchema = z.strictObject({
  revision: z.number().int().nonnegative(),
  version: z.number().int().positive(),
  action: z.enum(['submit', 'approve', 'reject', 'enable', 'disable']),
  reason: z.string().trim().min(1, 'Record the reason for this decision').max(500),
});
export type TaxAction = z.infer<typeof taxActionSchema>;
export const taxInvoiceSchema = z
  .strictObject({
    customerId: z.string().uuid(),
    requestId: z.string().uuid(),
    version: z.number().int().positive(),
    issueDate: z.iso.date(),
    dueDate: z.iso.date(),
    lines: taxReviewSchema.shape.lines,
    notes: z.string().trim().max(2000),
  })
  .refine(v => v.dueDate >= v.issueDate, 'Due date must be on or after the invoice date');
export const taxCreditSchema = z.strictObject({
  invoiceId: z.string().uuid(),
  requestId: z.string().uuid(),
  issueDate: z.iso.date(),
  creditBps: z.number().int().min(1).max(10000),
  reason: z.string().trim().min(1).max(500),
});
export type TaxInvoiceInput = z.infer<typeof taxInvoiceSchema>;
export type TaxLine = ReturnType<typeof computeTaxReview>['lines'][number];
export interface LiveTax {
  requestId: string;
  rules: TaxRules;
  lines: TaxLine[];
  eligibleMinor: number;
  creditBps?: number;
}
export function liveInvoiceTax(rules: TaxRules, input: TaxInvoiceInput): LiveTax {
  const { issueDate, lines, requestId } = input;
  const calculated = computeTaxReview({
    market: 'NG',
    currency: 'NGN',
    ...pickRates(rules),
    lines,
    invoiceDate: issueDate,
    creditDate: issueDate,
    paymentDate: issueDate,
    reversalDate: issueDate,
    creditBps: 0,
    paymentBps: 0,
    reverse: false,
    notes: '',
  });
  return { rules, requestId, lines: calculated.lines, eligibleMinor: calculated.lines.reduce((sum, l) => sum + (l.withhold ? l.netMinor : 0), 0) };
}
export function pickRates({ vatBps, whtBps, vatCode, whtCode, effectiveOn, rounding, vatAccount, whtAccount }: TaxReviewInput | TaxRules) {
  return { vatBps, whtBps, vatCode, whtCode, effectiveOn, rounding, vatAccount, whtAccount };
}
export function liveCreditTax(source: LiveTax, requestId: string, bps: number): LiveTax {
  const round = (v: number) => taxPortion(v, bps, source.rules.rounding);
  const lines = source.lines
    .map(l => {
      const netMinor = round(l.netMinor),
        vatMinor = round(l.vatMinor);
      return { ...l, amountMinor: l.treatment === 'inclusive' ? netMinor + vatMinor : netMinor, netMinor, vatMinor, grossMinor: netMinor + vatMinor };
    })
    .filter(l => l.grossMinor);
  return { rules: source.rules, requestId, creditBps: bps, eligibleMinor: 0, lines };
}
export type WithholdingReceipt = {
  version: number;
  accountId: string;
  code: string;
  withheldMinor: number;
  grossMinor: number;
  paidBefore: number;
  creditBefore: number;
  certificate?: { number: string; date: string; recordedBy: string; recordedAt: string };
};
export function withholdingFor(invoice: { liveTax?: LiveTax | null; totalMinor: number; amountPaidMinor: number }, grossMinor: number) {
  const t = invoice.liveTax;
  if (!t?.eligibleMinor || !t.rules.whtBps || !Number.isSafeInteger(grossMinor) || grossMinor <= 0 || grossMinor > invoice.totalMinor - invoice.amountPaidMinor)
    return 0;
  const { rounding, whtBps } = t.rules;
  const cumulative = (paid: number) => taxPortion(taxPortion(t.eligibleMinor, paid, rounding, invoice.totalMinor), whtBps, rounding);
  return cumulative(invoice.amountPaidMinor + grossMinor) - cumulative(invoice.amountPaidMinor);
}
export const certificateSchema = z.strictObject({ number: z.string().trim().min(1).max(100), date: z.iso.date() });

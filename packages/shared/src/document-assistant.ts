import { z } from 'zod';
import { CURRENCY_META } from './constants.js';
import { computeExpenseTax, createExpenseSchema, EXPENSE_PAYMENT_MODES, type ExpenseDto } from './crm.js';
import { supplierKey } from './procurement.js';

export const documentMaxBytes = 5 * 1024 * 1024;
export interface DocumentField<T> {
  value: T | null;
  page: number | null;
  evidence: string;
  confidence: 'high' | 'review' | 'missing';
}
export interface DocumentProposal {
  vendor: DocumentField<string>;
  date: DocumentField<string>;
  currency: DocumentField<string>;
  reference: DocumentField<string>;
  tax: DocumentField<number>;
  total: DocumentField<number>;
  rateBps: number | null;
  lines: DocumentField<{ description: string; amountMinor: number }>[];
  warnings: ('ambiguousDate' | 'conflict' | 'lines' | 'currency' | 'ocr')[];
}
export interface DocumentReview extends DocumentProposal {
  token: string;
  pages: number;
  duplicate: boolean;
}
const money = z.int().nonnegative().max(10_000_000_000_000);
export const documentLineSchema = z.strictObject({
  description: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[^\r\n]+$/),
  amountMinor: money.positive(),
});
export const documentConfirmationSchema = z
  .strictObject({
    confirmed: z.literal(true),
    token: z.string().max(256),
    taxMinor: money,
    lines: z.array(documentLineSchema).min(1).max(20),
    expense: z.strictObject({
      ...createExpenseSchema.shape,
      vendor: z.string().trim().min(1).max(160),
      expenseDate: z.iso.date(),
      currency: z.string().refine(code => Object.hasOwn(CURRENCY_META, code)),
      amountMinor: money.positive(),
      paymentMode: z.enum([...EXPENSE_PAYMENT_MODES, 'accounts_payable']),
      status: z.literal('draft'),
      taxInclusive: z.literal(true),
      taxRateBps: z.int().min(0).max(5000),
      recurringFrequency: z.null().optional(),
      receiptFileName: z.never().optional(),
    }),
  })
  .refine(
    ({ taxMinor, lines, expense }) => documentBalances(expense.amountMinor, taxMinor, expense.taxRateBps, lines),
    'Check net lines, tax and gross total.',
  );
export function documentBalances(total: number, tax: number, bps: number, lines: { amountMinor: number }[]) {
  if (![total, tax, bps].every(Number.isSafeInteger) || !lines.length || total <= 0 || tax < 0 || bps < 0 || bps > 5000) return false;
  return (
    lines.every(l => Number.isSafeInteger(l.amountMinor) && l.amountMinor > 0) &&
    lines.reduce((n, l) => n + l.amountMinor, tax) === total &&
    computeExpenseTax(total, bps, true).taxAmountMinor === tax
  );
}
export function matchesDocument(existing: ExpenseDto, vendor: string, reference: string, date: string, currency: string, total: number | null) {
  if (existing.status === 'rejected' || !vendor.trim() || supplierKey(existing.vendor) !== supplierKey(vendor)) return false;
  if (reference.trim() && existing.reference.trim()) return supplierKey(reference) === supplierKey(existing.reference);
  return existing.expenseDate === date && existing.currency === currency && existing.amountMinor === total;
}

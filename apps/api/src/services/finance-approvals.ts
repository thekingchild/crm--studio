import { financePricing, discountAmount, FinanceConflict, financeCommand, recurringApproval, type FinanceStore } from '@crm-studio/db';
import type { DocumentCalculationResult, DocumentLineItemDto, FinancePricing, FinanceCommand } from '@crm-studio/shared';
import type { Context } from 'hono';

export function runFinanceCommand<T>(c: Context, body: unknown, work: () => Promise<T>) {
  const method = c.req.method === 'PATCH' ? 'PATCH' : 'POST';
  const command: FinanceCommand = { method, path: c.req.path, body };
  return financeCommand.run({ command, expectedId: c.req.header('X-Finance-Approval') }, work);
}
export function financeError(c: Context, error: FinanceConflict) {
  return c.json({ code: error.code, error: error.message, requestId: error.requestId }, 409);
}
type DocumentFields = { issueDate?: string; dueDate?: string; expiryDate?: string | null; notes?: string; reason?: string; sourceInvoiceId?: string | null };
type Prior = DocumentFields & {
  id: string;
  pdfVersion: number;
  status: string;
  totalMinor: number;
  currency: string;
  invoiceNumber?: string;
  creditNoteNumber?: string;
  estimateNumber?: string;
  proposalNumber?: string;
};
type DocumentTerms = {
  type: 'invoice' | 'estimate' | 'credit note' | 'proposal';
  customerId: string;
  currency: string;
  input: DocumentFields;
  prior?: Prior;
  description: string;
  resolved?: { issueDate?: string; dueDate?: string; expiryDate?: string | null; nextRate?: number; exchangeRateMicros?: number };
  issueCredit?: boolean;
  overpayment?: import('./billing-store.js').CreateCreditNoteInput['overpayment'];
} & (
  | { lines: DocumentLineItemDto[]; totals: DocumentCalculationResult }
  | { lines?: never; totals: { discountIncludingLines: number; totalMinor: number }; pricing: FinancePricing }
);
export async function authorizeDocument(store: FinanceStore, ws: string, actor: string | null, doc: DocumentTerms) {
  const amountMinor = doc.issueCredit ? doc.totals.totalMinor : doc.lines ? discountAmount(doc.totals, doc.lines) : doc.totals.discountIncludingLines;
  if (!doc.issueCredit && amountMinor <= 0) {
    if (financeCommand.getStore()?.expectedId) throw new FinanceConflict('The discount changed. Review the current document.');
    return;
  }
  // Generated batch numbers change on retry. Bind the credit to the original
  // allocation plan, the source invoice versions and the actual calculated credit.
  if (doc.issueCredit && doc.overpayment) {
    const { input, allocations } = doc.overpayment;
    await store.authorize(
      ws,
      actor,
      {
        action: 'credit',
        operation: 'Overpayment credit',
        customerId: doc.customerId,
        currency: doc.currency,
        amountMinor,
        documentId: null,
        documentVersion: 'new',
        documentTotalMinor: input.totalAmountMinor,
        description: input.reference || 'Lump-sum payment',
      },
      { ...doc.overpayment, resolved: doc.resolved },
      { details: () => ({ method: input.method, reference: input.reference, date: doc.resolved?.issueDate, notes: input.notes, allocations }) },
    );
    return;
  }
  const { prior, input, resolved } = doc;
  const operation = doc.issueCredit ? (doc.prior?.status === 'open' ? 'Amend credit' : 'Issue credit') : (doc.prior ? 'Edit ' : 'Create ') + doc.type;
  await store.authorize(
    ws,
    actor,
    {
      action: doc.issueCredit ? 'credit' : 'discount',
      operation,
      customerId: doc.customerId,
      currency: doc.currency,
      amountMinor,
      documentId: doc.prior?.id ?? null,
      documentVersion: doc.prior ? String(doc.prior.pdfVersion) : 'new',
      documentTotalMinor: doc.totals.totalMinor,
      description: doc.description.slice(0, 500),
    },
    { input: doc.input, priorStatus: doc.prior?.status, resolved: doc.resolved, totals: doc.totals, lines: doc.lines?.map(({ id: _id, ...line }) => line) },
    {
      details: () => ({
        pricing: doc.lines ? financePricing(doc.totals, doc.lines) : doc.pricing,
        reference: prior?.invoiceNumber ?? prior?.creditNoteNumber ?? prior?.estimateNumber ?? prior?.proposalNumber,
        previousTotalMinor: prior?.totalMinor,
        previousCurrency: prior?.currency,
        date: resolved?.issueDate ?? input.issueDate ?? prior?.issueDate,
        dueDate: resolved?.dueDate ?? input.dueDate ?? prior?.dueDate,
        expiryDate: resolved?.expiryDate ?? input.expiryDate ?? prior?.expiryDate ?? undefined,
        notes: input.notes ?? prior?.notes,
        reason: input.reason ?? prior?.reason,
        invoiceId: input.sourceInvoiceId ?? prior?.sourceInvoiceId,
      }),
    },
  );
}

export class PendingOccurrence extends Error {}
export async function checkOccurrence(
  store: FinanceStore,
  rec: Parameters<typeof recurringApproval>[1],
  items: Parameters<typeof recurringApproval>[2],
  totals: DocumentCalculationResult,
) {
  if (!(await recurringApproval(store, rec, items, totals))) throw new PendingOccurrence();
}

// A public signer cannot grant a discount or change the terms reviewed by staff.
type PricingLine = { quantity: number; isSelected?: boolean; discountBps?: number };
export async function checkPublicPricing(
  store: FinanceStore,
  doc: { workspaceId: string; currency: string; discountMinor: number; totalMinor: number },
  before: PricingLine[],
  after: PricingLine[],
  totals: { discountMinor: number; totalMinor: number },
) {
  const changed =
    doc.totalMinor !== totals.totalMinor ||
    doc.discountMinor !== totals.discountMinor ||
    before.some((item, i) => item.quantity !== after[i]?.quantity || (item.isSelected !== false) !== (after[i]?.isSelected !== false));
  const discounted = doc.discountMinor > 0 || totals.discountMinor > 0 || [...before, ...after].some(item => item.isSelected !== false && item.discountBps);
  if (changed && discounted && (await store.policy(doc.workspaceId, 'discount')).bands.some(b => b.currency === doc.currency))
    throw new FinanceConflict('Please ask the sender to review the discount and send updated pricing before accepting.');
}

export async function governedDiscount(store: FinanceStore, ws: string, doc: { currency: string; discountMinor: number }, lines: PricingLine[]) {
  if (!doc.discountMinor && !lines.some(line => line.isSelected !== false && line.discountBps)) return false;
  return (await store.policy(ws, 'discount')).bands.some(b => b.currency === doc.currency);
}

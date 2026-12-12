import { z } from 'zod';
import { CURRENCY_META } from './constants.js';
import { normalizePhoneE164, type ExpenseDecisionDto, type ExpenseDto } from './crm.js';
import type { ExpenseApproval } from './expense-approvals.js';

const text = z.string().trim().min(1).max(120);
const optional = z.string().trim().max(500).default('');
const quantity = z.number().int().positive().max(1_000_000);
const unitPriceMinor = z.number().int().positive().max(10_000_000_000_000);
const requestId = z.string().uuid();
export const supplierSchema = z.object({
  name: text,
  contact: optional,
  joinedDate: z.iso.date().optional(),
  email: z
    .string()
    .trim()
    .max(254)
    .pipe(z.email('Enter a valid billing email').or(z.literal('')))
    .default(''),
  phone: z
    .string()
    .trim()
    .max(40)
    .regex(/^(?:(?:\+|00)?[1-9][\d ()-]*)?$/, 'Enter an international phone number')
    .transform(normalizePhoneE164)
    .refine(value => !value || /^\+[1-9]\d{6,14}$/.test(value), 'Include the country code and 7–15 digits')
    .default(''),
  address: optional,
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .refine(code => Object.hasOwn(CURRENCY_META, code), 'Unsupported currency'),
});
export const purchaseOrderSchema = z.object({
  requestId,
  supplierId: requestId,
  orderDate: z.iso.date(),
  expectedOn: z.iso.date().optional(),
  notes: optional,
  lines: z
    .array(z.object({ name: text, quantity, unitPriceMinor }))
    .min(1)
    .max(100),
});
const receiptLine = z.object({ lineId: requestId, quantity });
export const receiptSchema = z.object({ requestId, reference: text, receivedOn: z.iso.date(), lines: z.array(receiptLine).min(1).max(100) });
export const supplierInvoiceSchema = z.object({
  requestId,
  reference: text,
  expenseDate: z.iso.date(),
  dueOn: z.iso.date(),
  notes: optional,
  lines: z.array(receiptLine.extend({ unitPriceMinor })).min(1).max(100),
});
export const orderDecisionSchema = z.object({ reviewToken: requestId, status: z.enum(['approved', 'rejected']), reason: optional });
export type SupplierInput = z.output<typeof supplierSchema>;
export type Supplier = SupplierInput & { id: string };
export type OrderInput = z.output<typeof purchaseOrderSchema>;
export type ReceiptInput = z.output<typeof receiptSchema>;
export type SupplierInvoice = z.output<typeof supplierInvoiceSchema>;
export type OrderDecision = z.output<typeof orderDecisionSchema>;
export interface PurchaseOrder extends Omit<OrderInput, 'lines'> {
  id: string;
  number: string;
  currency: string;
  userId: string;
  amountMinor: number;
  lines: (OrderInput['lines'][number] & { id: string })[];
  receipts: (ReceiptInput & { actorId: string; recordedAt: string })[];
  status: 'submitted' | 'approved' | 'rejected';
  approval: ExpenseApproval | null;
  decisions: ExpenseDecisionDto[];
}
export interface PurchaseLink {
  supplierId: string;
  orderId: string;
  orderNumber: string;
  requestId: string;
  lines: (SupplierInvoice['lines'][number] & { name: string; ordered: number; received: number; previouslyBilled: number; orderedPriceMinor: number })[];
  variances: string[];
}
export interface ProcurementData {
  suppliers: Supplier[];
  orders: PurchaseOrder[];
  bills: ExpenseDto[];
}
export const supplierKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();
export function supplierBills(data: ProcurementData, supplier: Supplier) {
  return data.bills.filter(b => (b.purchase ? b.purchase.supplierId === supplier.id : supplierKey(b.vendor) === supplierKey(supplier.name)));
}
export function purchaseProgress(order: PurchaseOrder, bills: ExpenseDto[]) {
  const received = new Map<string, number>(),
    billed = new Map<string, number>();
  for (const r of order.receipts) for (const l of r.lines) received.set(l.lineId, (received.get(l.lineId) ?? 0) + l.quantity);
  for (const b of bills)
    if (b.purchase?.orderId === order.id && b.status !== 'rejected')
      for (const l of b.purchase.lines) billed.set(l.lineId, (billed.get(l.lineId) ?? 0) + l.quantity);
  return order.lines.map(l => ({
    ...l,
    received: received.get(l.id) ?? 0,
    billed: billed.get(l.id) ?? 0,
    outstanding: l.quantity - (received.get(l.id) ?? 0),
  }));
}
export function supplierStatement(data: ProcurementData, supplier: Supplier) {
  const entries = supplierBills(data, supplier)
    .filter(b => b.status === 'approved')
    .flatMap(b => [
      { date: b.expenseDate, billId: b.id, invoice: b.reference, reference: b.title, currency: b.currency, amountMinor: b.amountMinor },
      ...(b.vendorPayments ?? []).map(p => ({
        date: p.postingDate,
        billId: b.id,
        invoice: b.reference,
        reference: p.reference,
        currency: b.currency,
        amountMinor: -p.amountMinor,
      })),
    ])
    .sort((a, b) => a.date.localeCompare(b.date) || Number(a.amountMinor < 0) - Number(b.amountMinor < 0));
  const balances = new Map<string, number>();
  const rows = entries.map(entry => {
    const balanceMinor = (balances.get(entry.currency) ?? 0) + entry.amountMinor;
    if (!Number.isSafeInteger(balanceMinor)) throw new RangeError('Supplier balance exceeds the supported range');
    balances.set(entry.currency, balanceMinor);
    return { ...entry, balanceMinor };
  });
  return { rows, balances: [...balances] };
}

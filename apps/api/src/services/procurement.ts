import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  formatMoney,
  purchaseProgress,
  supplierBills,
  supplierKey,
  type AuthUserSummary,
  type OrderDecision,
  type OrderInput,
  type PurchaseOrder,
  type ReceiptInput,
  type SupplierInvoice,
  type SupplierInput,
  type ProcurementData,
} from '@crm-studio/shared';
import type { CrmStore } from './crm-store.js';
import { expenseDecision, ExpenseWorkflowError, startApproval } from './expense-approvals.js';

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new ExpenseWorkflowError(409, message);
}
function total(lines: { quantity: number; unitPriceMinor: number }[]) {
  const amount = lines.reduce((sum, l) => sum + l.quantity * l.unitPriceMinor, 0);
  check(Number.isSafeInteger(amount) && amount > 0 && amount <= 10_000_000_000_000, 'Total exceeds the supported range');
  return amount;
}
function findOrder(data: ProcurementData, id: string) {
  const order = data.orders.find(o => o.id === id);
  check(order, 'Purchase order not found');
  return order;
}
function validateLines(order: PurchaseOrder, lines: { lineId: string }[]) {
  check(order.status === 'approved', 'The order must be approved first');
  check(new Set(lines.map(l => l.lineId)).size === lines.length, 'Use each line only once');
  check(
    lines.every(line => order.lines.some(l => l.id === line.lineId)),
    'Choose lines from this order',
  );
}
export class Procurement {
  constructor(
    private crm: CrmStore,
    private ws: string,
    private actor: string,
  ) {}
  supplier(input: SupplierInput) {
    return this.crm.purchaseTransaction(this.ws, async ({ data, saveSupplier }) => {
      check(!data.suppliers.some(s => supplierKey(s.name) === supplierKey(input.name)), 'This supplier already exists');
      const supplier = { ...input, id: randomUUID() };
      await saveSupplier(supplier);
      return supplier;
    });
  }
  order(input: OrderInput, members: AuthUserSummary[]) {
    return this.crm.purchaseTransaction(this.ws, async ({ data, saveOrder, store }) => {
      const supplier = data.suppliers.find(s => s.id === input.supplierId);
      check(supplier, 'Supplier not found');
      const previous = data.orders.find(o => o.requestId === input.requestId);
      if (previous) {
        const { requestId, supplierId, orderDate, expectedOn, notes, lines } = previous;
        check(
          previous.userId === this.actor &&
            isDeepStrictEqual(
              { ...input, expectedOn: input.expectedOn },
              { requestId, supplierId, orderDate, expectedOn, notes, lines: lines.map(({ id: _id, ...l }) => l) },
            ),
          'Order request ID is already in use',
        );
        return previous;
      }
      check(!input.expectedOn || input.expectedOn >= input.orderDate, 'Delivery must be on or after the order date');
      const amountMinor = total(input.lines);
      const approval = startApproval(await store.getExpensePolicy(this.ws), members, this.actor, this.actor, supplier.currency, amountMinor);
      const order: PurchaseOrder = {
        ...input,
        id: randomUUID(),
        number: 'PO-' + String(data.orders.length + 1).padStart(5, '0'),
        userId: this.actor,
        currency: supplier.currency,
        amountMinor,
        approval,
        status: approval ? 'submitted' : 'approved',
        decisions: [],
        lines: input.lines.map(l => ({ ...l, id: randomUUID() })),
        receipts: [],
      };
      await saveOrder(order);
      return order;
    });
  }
  decide(id: string, input: OrderDecision, members: AuthUserSummary[]) {
    return this.crm.purchaseTransaction(this.ws, async ({ data, saveOrder }) => {
      const order = findOrder(data, id);
      check(order.status === 'submitted' && order.approval, 'Order is no longer awaiting review');
      const result = expenseDecision(
        { ...order, reimbursable: false },
        this.actor,
        input.status,
        input.reason,
        { version: 0, bands: [] },
        members,
        input.reviewToken,
      );
      check(result && (result.status === 'approved' || result.status === 'rejected' || result.status === 'submitted'), 'Review changed');
      order.status = result.status;
      order.decisions = result.decisions;
      order.approval = result.approval;
      await saveOrder(order);
      return order;
    });
  }
  receive(id: string, input: ReceiptInput) {
    return this.crm.purchaseTransaction(this.ws, async ({ data, saveOrder }) => {
      const order = findOrder(data, id);
      validateLines(order, input.lines);
      const previous = order.receipts.find(r => r.requestId === input.requestId);
      if (previous) {
        const { actorId, recordedAt: _at, ...stored } = previous;
        check(actorId === this.actor && isDeepStrictEqual(stored, input), 'Receipt request ID is already in use');
        return order;
      }
      check(input.receivedOn >= order.orderDate, 'Delivery predates the order');
      check(!order.receipts.some(r => supplierKey(r.reference) === supplierKey(input.reference)), 'This delivery reference was already received');
      const lines = purchaseProgress(order, data.bills);
      for (const line of input.lines) check(line.quantity <= lines.find(l => l.id === line.lineId)!.outstanding, 'Delivery exceeds the outstanding quantity');
      order.receipts.push({ ...input, actorId: this.actor, recordedAt: new Date().toISOString() });
      await saveOrder(order);
      return order;
    });
  }
  bill(id: string, input: SupplierInvoice) {
    return this.crm.purchaseTransaction(this.ws, async ({ store, data }) => {
      const order = findOrder(data, id);
      validateLines(order, input.lines);
      const supplier = data.suppliers.find(s => s.id === order.supplierId);
      check(supplier, 'Supplier not found');
      const prior = data.bills.find(b => b.purchase?.requestId === input.requestId);
      if (prior) {
        const { expenseDate, dueOn, notes, reference } = prior;
        const lines = prior.purchase!.lines.map(({ lineId, quantity, unitPriceMinor }) => ({ lineId, quantity, unitPriceMinor }));
        check(
          prior.userId === this.actor &&
            prior.purchase!.orderId === id &&
            isDeepStrictEqual(input, { requestId: input.requestId, expenseDate, dueOn, notes, reference, lines }),
          'Bill request ID is already in use',
        );
        return { expense: prior, created: false };
      }
      check(input.expenseDate >= order.orderDate && input.dueOn >= input.expenseDate, 'Check the invoice and due dates against the order date');
      check(
        !supplierBills(data, supplier).some(b => b.status !== 'rejected' && supplierKey(b.reference) === supplierKey(input.reference)),
        'Duplicate supplier invoice. Check the existing bill before continuing.',
      );
      const progress = purchaseProgress(order, data.bills);
      const variances: string[] = [];
      const lines = input.lines.map(line => {
        const item = progress.find(l => l.id === line.lineId)!;
        const cumulative = item.billed + line.quantity;
        if (cumulative > item.received) variances.push(item.name + ' · ' + cumulative + ' billed in total, ' + item.received + ' received');
        if (cumulative > item.quantity) variances.push(item.name + ' · ' + cumulative + ' billed in total, ' + item.quantity + ' ordered');
        if (line.unitPriceMinor !== item.unitPriceMinor)
          variances.push(
            item.name +
              ' · Unit price ' +
              formatMoney(line.unitPriceMinor, order.currency) +
              ' vs ' +
              formatMoney(item.unitPriceMinor, order.currency) +
              ' ordered',
          );
        return {
          ...line,
          name: item.name,
          ordered: item.quantity,
          received: item.received,
          previouslyBilled: item.billed,
          orderedPriceMinor: item.unitPriceMinor,
        };
      });
      const expense = await store.createExpense(this.ws, this.actor, {
        title: order.number + ' · ' + input.reference,
        vendor: supplier.name,
        paymentMode: 'accounts_payable',
        isBillable: false,
        status: 'submitted',
        amountMinor: total(lines),
        currency: order.currency,
        expenseDate: input.expenseDate,
        dueOn: input.dueOn,
        reference: input.reference,
        notes: input.notes,
        purchase: { supplierId: supplier.id, orderId: id, orderNumber: order.number, requestId: input.requestId, lines, variances },
      });
      return { expense, created: true };
    });
  }
}

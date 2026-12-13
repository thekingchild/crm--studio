import { and, eq, gt, inArray, lt, asc } from 'drizzle-orm';
import { OPEN_INVOICE_STATUSES, renewalRecovery, dueSubscriptionChange, type RecurringInvoiceDto } from '@crm-studio/shared';
import type { DbClient } from './client.js';
import { invoices, recurringInvoices, type RecurringInvoiceRow } from './schema/billing.js';

// Caller holds the schedule row lock for the entire change or billing transaction.
export async function writeSubscription(tx: DbClient, row: RecurringInvoiceRow, patch: Partial<RecurringInvoiceDto>, actorId?: string) {
  const [updated] = await tx
    .update(recurringInvoices)
    .set({
      subscriptionState: patch.subscriptionState,
      status: patch.status,
      nextRunDate: patch.nextRunDate,
      maxOccurrences: patch.maxOccurrences,
      title: patch.title,
      itemsJson: patch.items,
      frequency: patch.frequency,
      intervalCount: patch.intervalCount,
      editedById: actorId,
      updatedAt: new Date(),
    })
    .where(and(eq(recurringInvoices.workspaceId, row.workspaceId), eq(recurringInvoices.id, row.id)))
    .returning();
  if (!updated) throw new Error('Subscription unavailable');
  return updated;
}
export async function applyDueSubscription(tx: DbClient, row: RecurringInvoiceRow) {
  const patch = dueSubscriptionChange(row);
  return patch ? writeSubscription(tx, row, patch) : row;
}

export async function renewalHolds(db: DbClient, workspaceId: string, today: string, scheduleId?: string, customerId?: string) {
  const terms = await db
    .select({
      id: recurringInvoices.id,
      dueDate: invoices.dueDate,
      invoiceNumber: invoices.invoiceNumber,
      status: invoices.status,
      balanceDueMinor: invoices.balanceDueMinor,
    })
    .from(invoices)
    .innerJoin(
      recurringInvoices,
      and(
        eq(invoices.recurringScheduleId, recurringInvoices.id),
        eq(invoices.workspaceId, recurringInvoices.workspaceId),
        eq(invoices.customerId, recurringInvoices.customerId),
      ),
    )
    .where(
      and(
        eq(invoices.workspaceId, workspaceId),
        scheduleId ? eq(recurringInvoices.id, scheduleId) : undefined,
        customerId ? eq(invoices.customerId, customerId) : undefined,
        inArray(invoices.status, OPEN_INVOICE_STATUSES),
        gt(invoices.balanceDueMinor, 0),
        lt(invoices.dueDate, today),
      ),
    )
    .orderBy(asc(invoices.dueDate));
  const holds = new Map<string, ReturnType<typeof renewalRecovery>>();
  for (const term of terms) if (!holds.has(term.id)) holds.set(term.id, renewalRecovery([term], today));
  return holds;
}

export async function renewalSuspended(db: DbClient, row: RecurringInvoiceRow, today: string) {
  return !!row.subscriptionPriceId && !!(await renewalHolds(db, row.workspaceId, today, row.id)).get(row.id)?.suspended;
}

export async function isSubscription(db: DbClient, workspaceId: string, scheduleId: string | null) {
  if (!scheduleId) return false;
  const [row] = await db
    .select({ price: recurringInvoices.subscriptionPriceId })
    .from(recurringInvoices)
    .where(and(eq(recurringInvoices.workspaceId, workspaceId), eq(recurringInvoices.id, scheduleId)));
  return !!row?.price;
}

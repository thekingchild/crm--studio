import { and, eq } from 'drizzle-orm';
import { dueSubscriptionChange, type RecurringInvoiceDto } from '@crm-studio/shared';
import type { DbClient } from './client.js';
import { recurringInvoices, type RecurringInvoiceRow } from './schema/billing.js';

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

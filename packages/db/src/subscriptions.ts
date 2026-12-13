import { and, eq, gt, inArray, lt, asc, sql, or, exists, isNotNull } from 'drizzle-orm';
import { webhookDeliveries, webhookEndpoints } from './schema/platform.js';
import {
  RENEWAL_GRACE_DAYS,
  holdTransition,
  statusEvent,
  type SubscriptionEvent,
  OPEN_INVOICE_STATUSES,
  renewalRecovery,
  dueSubscriptionChange,
  type RecurringInvoiceDto,
} from '@crm-studio/shared';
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
  if (!patch) return row;
  const updated = await writeSubscription(tx, row, patch);
  await queueSubscriptionEvent(tx, row.workspaceId, statusEvent(row.status, updated, row.nextRunDate));
  return updated;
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

// Persist one delivery per matching endpoint in the billing transaction. The worker
// signs the stored envelope only after commit and can rediscover it after a restart.
export async function queueSubscriptionEvent(tx: DbClient, workspaceId: string, event?: SubscriptionEvent) {
  if (!event) return;
  const endpoints = await tx
    .select({ id: webhookEndpoints.id, events: webhookEndpoints.events })
    .from(webhookEndpoints)
    .where(and(eq(webhookEndpoints.workspaceId, workspaceId), eq(webhookEndpoints.isActive, true)));
  const now = new Date();
  const payloadJson = { ...event, workspaceId, createdAt: now.toISOString() };
  const deliveries = endpoints
    .filter(ep => !ep.events.length || ep.events.includes(event.event))
    .map(ep => ({
      workspaceId,
      endpointId: ep.id,
      eventId: event.id,
      eventType: event.event,
      payloadJson,
      signature: '',
      nextRetryAt: now,
    }));
  if (deliveries.length) await tx.insert(webhookDeliveries).values(deliveries);
}

// An annual plan can go on hold months before its next billing run. Include
// previously suspended schedules even after payment removes the overdue invoice.
export async function reconcileSubscriptionHolds(db: DbClient, today: string, workspaceId?: string) {
  const dueBefore = new Date(Date.parse(today) - RENEWAL_GRACE_DAYS * 86_400_000).toISOString().slice(0, 10);
  const overdue = db
    .select({ id: invoices.id })
    .from(invoices)
    .where(
      and(
        eq(invoices.workspaceId, recurringInvoices.workspaceId),
        eq(invoices.customerId, recurringInvoices.customerId),
        eq(invoices.recurringScheduleId, recurringInvoices.id),
        inArray(invoices.status, OPEN_INVOICE_STATUSES),
        gt(invoices.balanceDueMinor, 0),
        lt(invoices.dueDate, dueBefore),
      ),
    );
  const candidates = await db
    .select({ id: recurringInvoices.id, workspaceId: recurringInvoices.workspaceId })
    .from(recurringInvoices)
    .where(
      and(
        workspaceId ? eq(recurringInvoices.workspaceId, workspaceId) : undefined,
        isNotNull(recurringInvoices.subscriptionPriceId),
        eq(recurringInvoices.status, 'active'),
        or(exists(overdue), sql`${recurringInvoices.subscriptionState}->'holds'->-1->>'open' = 'true'`),
      ),
    );
  for (const candidate of candidates) {
    await db.transaction(async tx => {
      const [row] = await tx
        .select()
        .from(recurringInvoices)
        .where(and(eq(recurringInvoices.workspaceId, candidate.workspaceId), eq(recurringInvoices.id, candidate.id)))
        .for('update');
      if (!row?.subscriptionPriceId) return;
      const recovery = (await renewalHolds(tx, row.workspaceId, today, row.id)).get(row.id);
      const change = holdTransition(row, recovery, today);
      if (!change) return;
      await writeSubscription(tx, row, { subscriptionState: change.subscriptionState });
      await queueSubscriptionEvent(tx, row.workspaceId, change.event);
    });
  }
}

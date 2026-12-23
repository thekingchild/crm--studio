import { assertProductionSecret, RENEWAL_GRACE_DAYS, OPEN_INVOICE_STATUSES, renewalReminderDue, openTerm } from '@crm-studio/shared';
import { reconcileSubscriptionHolds, queueSubscriptionEvent, applyDueSubscription, renewalSuspended, isSubscription } from '@crm-studio/db';
import { DrizzleFinanceStore, recurringApproval } from '@crm-studio/db';
import { assertSafeOutboundUrl, requestPublicUrl } from '@crm-studio/shared/node-outbound';
import { createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import { Queue, Worker, type ConnectionOptions, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import nodemailer from 'nodemailer';
import {
  and,
  asc,
  billingReminders,
  contacts,
  contractRenewalAlerts,
  contracts,
  createDb,
  customers,
  documentLineItems,
  documentNumberingConfigs,
  emailProviderConfigs,
  eq,
  gte,
  inArray,
  invoices,
  lt,
  lte,
  migrationJobs,
  payments,
  notificationDeliveryLogs,
  recurringInvoices,
  sql,
  taxRates,
  webhookDeliveries,
  webhookEndpoints,
  workspaceCurrencies,
  workspaces,
  type DbClient,
} from '@crm-studio/db';
import { getPaperDimensions, renderBillingDocumentHtml, renderHtmlToPdf, type PdfDocumentRenderInput } from '@crm-studio/pdf-templates';
import {
  COUNTED_WHATSAPP_STATUSES,
  allowsPortalEmail,
  WORKER_HEARTBEAT_INTERVAL_MS,
  WORKER_HEARTBEAT_KEY,
  EMAIL_TICKET_CREATED_EVENT_PREFIX,
  SUBSCRIPTION_EVENT_PREFIX,
  renewalEvent,
  REALTIME_REDIS_CHANNEL_PREFIX,
  computeDocumentTotals,
  expandRecurringPlaceholders,
  subscriptionDate,
  formatDocumentNumber,
  formatMoney,
  getResetPeriodKey,
  normalizeNotificationPolicy,
  parseQueueRedisUrl,
  perfexImportLockKey,
  renderBrandedEmailHtml,
  resolveEmailLogoUrl,
  shouldResetCounter,
  type DocumentLineItemInput,
  type NotificationEventType,
  type NotificationDeliveryStatus,
  type NotificationPolicyDto,
  type NumberingConfig,
  type NumberingResetCycle,
  type PaperSize,
  type RecurringFrequency,
} from '@crm-studio/shared';
import { processImapPipingJob } from './imap-poller.js';

export const QUEUE_NAMES = {
  EMAIL: 'crm-email',
  WHATSAPP: 'crm-whatsapp',
  PDF: 'crm-pdf',
  BILLING: 'crm-billing',
  HELPDESK: 'crm-helpdesk',
  MIGRATIONS: 'crm-migrations',
  WEBHOOKS: 'crm-webhooks',
} as const;

interface ScheduledInvoiceDelivery {
  workspaceId: string;
  invoiceId: string;
  eventType: 'invoice.sent' | 'invoice.overdue';
  channels: Array<'email' | 'whatsapp'>;
  daysOverdue?: number;
}

export interface NotificationQueueHooks {
  enqueueInvoiceDelivery?: (delivery: ScheduledInvoiceDelivery) => Promise<void>;
  enqueueEmail(workspaceId: string, logId: string): Promise<void>;
  enqueueWhatsapp(workspaceId: string, logId: string): Promise<void>;
}

export interface PdfRenderJobData {
  cacheKey: string;
  paperSize?: PaperSize;
  renderInput: PdfDocumentRenderInput;
}

export interface BillingCronResult {
  processedAt: string;
  dueRecurringChecked?: number;
  invoicesGenerated?: number;
  completedSchedules?: number;
  notificationsQueued?: number;
  overdueFlagged?: number;
  remindersQueued?: number;
  contractsExpiring?: number;
  contractsExpired?: number;
  renewalAlertsQueued?: number;
}

function advanceDate(dateIso: string, frequency: RecurringFrequency, intervalCount = 1): string {
  const d = new Date(`${dateIso.slice(0, 10)}T00:00:00Z`);
  const step = Math.max(1, intervalCount);
  if (frequency === 'weekly') d.setUTCDate(d.getUTCDate() + 7 * step);
  else if (frequency === 'biweekly') d.setUTCDate(d.getUTCDate() + 14 * step);
  else if (frequency === 'monthly') d.setUTCMonth(d.getUTCMonth() + step);
  else if (frequency === 'quarterly') d.setUTCMonth(d.getUTCMonth() + 3 * step);
  else d.setUTCFullYear(d.getUTCFullYear() + step);
  return d.toISOString().slice(0, 10);
}

function addDays(dateIso: string, days: number): string {
  const d = new Date(`${dateIso.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function escapeWorkerHtml(val: string): string {
  return val.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

async function wrapWorkerEmail(
  db: DbClient,
  workspaceId: string,
  appUrl: string,
  opts: { subject: string; bodyHtml: string; preheader?: string },
): Promise<string> {
  try {
    const [ws] = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
    const billingBranding = ((ws?.settingsJson as Record<string, unknown> | undefined)?.billingBranding ?? {}) as {
      brandColor?: string;
      logoUrl?: string | null;
      companyAddress?: string;
    };
    const workspaceName = ws?.name || 'CRM Studio';
    return renderBrandedEmailHtml({
      workspaceName,
      brandColor: billingBranding.brandColor || ws?.brandColor || '#4b5bd6',
      logoUrl: resolveEmailLogoUrl(billingBranding.logoUrl ?? ws?.logoUrl ?? null, appUrl),
      companyAddress: billingBranding.companyAddress || '',
      preheader: opts.preheader || opts.subject,
      headline: opts.subject,
      showHeadline: false,
      layoutStyle: 'simple',
      bodyHtml: opts.bodyHtml,
      footerNote: `Sent automatically by ${workspaceName}.`,
    });
  } catch {
    return renderBrandedEmailHtml({
      workspaceName: 'CRM Studio',
      headline: opts.subject,
      showHeadline: false,
      layoutStyle: 'simple',
      bodyHtml: opts.bodyHtml,
    });
  }
}

async function loadWorkspaceNotificationPolicy(db: DbClient, workspaceId: string): Promise<NotificationPolicyDto> {
  try {
    const [ws] = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
    const raw = (ws?.settingsJson as Record<string, unknown> | undefined)?.notificationPolicy as Record<string, unknown> | undefined;
    return normalizeNotificationPolicy(raw ?? null);
  } catch {
    return normalizeNotificationPolicy(null);
  }
}

async function resolveCustomerRecipient(
  db: DbClient,
  workspaceId: string,
  customerId: string,
): Promise<{
  companyName: string;
  code: string;
  contactId: string | null;
  contactName: string;
  email: string;
  phone: string;
  emailOptIn: boolean;
  whatsappOptIn: boolean;
}> {
  const [cust] = await db
    .select()
    .from(customers)
    .where(and(eq(customers.workspaceId, workspaceId), eq(customers.id, customerId)))
    .limit(1);
  const custContacts = await db
    .select()
    .from(contacts)
    .where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.customerId, customerId)));
  const primary = custContacts.find(c => c.isPrimary) ?? custContacts[0];
  return {
    companyName: cust?.companyName ?? 'Customer',
    code: cust?.code ?? 'CLI',
    contactId: primary?.id ?? null,
    contactName: primary ? `${primary.firstName} ${primary.lastName}`.trim() || primary.email : (cust?.companyName ?? 'Customer'),
    email: primary?.email || cust?.email || '',
    phone: primary?.whatsappPhone || primary?.phone || cust?.whatsappPhone || cust?.phone || '',
    emailOptIn: primary ? primary.emailOptIn !== false : true,
    whatsappOptIn: primary ? primary.whatsappOptIn !== false : true,
  };
}

async function allocateInvoiceNumberInWorker(db: DbClient, workspaceId: string, clientCode: string, issueDate: string): Promise<string> {
  const [cfgRow] = await db
    .select()
    .from(documentNumberingConfigs)
    .where(and(eq(documentNumberingConfigs.workspaceId, workspaceId), eq(documentNumberingConfigs.documentType, 'invoice')))
    .for('update')
    .limit(1);

  const numberingDate = new Date(`${issueDate}T00:00:00Z`);
  if (!cfgRow) {
    const fallbackSeq = Math.floor(Date.now() % 1_000_000);
    return `INV-${String(fallbackSeq).padStart(6, '0')}`;
  }

  const cycle = cfgRow.resetCycle as NumberingResetCycle;
  const reset = shouldResetCounter(cycle, cfgRow.lastResetPeriod, numberingDate);
  const seq = reset ? 1 : cfgRow.nextSequence;
  const periodKey = getResetPeriodKey(cycle, numberingDate);

  const numberingConfig: NumberingConfig = {
    mode: cfgRow.mode as NumberingConfig['mode'],
    prefix: cfgRow.prefix,
    suffix: cfgRow.suffix,
    padding: cfgRow.padding,
    randomLength: cfgRow.randomLength,
    customPattern: cfgRow.customPattern,
    resetCycle: cycle,
  };
  const formatted = formatDocumentNumber(numberingConfig, { date: numberingDate, sequenceNumber: seq, clientCode });

  await db
    .update(documentNumberingConfigs)
    .set({
      nextSequence: seq + 1,
      lastResetPeriod: periodKey,
      updatedAt: new Date(),
    })
    .where(eq(documentNumberingConfigs.id, cfgRow.id));

  return formatted;
}

async function checkWorkerChannelPolicy(
  db: DbClient,
  workspaceId: string,
  channel: 'email' | 'whatsapp',
  eventType: string,
  recipient: string,
  policy: NotificationPolicyDto,
): Promise<{ allowed: true } | { allowed: false; status: 'throttled' | 'skipped'; reason: string }> {
  if (channel === 'email' && !policy.emailEnabled) {
    return { allowed: false, status: 'skipped', reason: 'Email channel paused by Notification Limits policy.' };
  }
  if (channel === 'whatsapp' && !policy.whatsappEnabled) {
    return { allowed: false, status: 'skipped', reason: 'WhatsApp channel paused by Notification Limits policy.' };
  }
  if (channel === 'whatsapp' && !policy.whatsappAllowedEventTypes.includes(eventType as NotificationEventType)) {
    return { allowed: false, status: 'skipped', reason: `Event "${eventType}" excluded from WhatsApp to reduce API costs.` };
  }
  const now = new Date();
  const startOfDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const startOfMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const recentLogs = await db
    .select()
    .from(notificationDeliveryLogs)
    .where(
      and(
        eq(notificationDeliveryLogs.workspaceId, workspaceId),
        eq(notificationDeliveryLogs.channel, channel),
        gte(notificationDeliveryLogs.createdAt, startOfMonth),
      ),
    );
  const countedStatuses: NotificationDeliveryStatus[] = channel === 'whatsapp' ? COUNTED_WHATSAPP_STATUSES : ['queued', 'sent', 'delivered', 'read'];
  const counted = recentLogs.filter(
    l =>
      l.workspaceId === workspaceId &&
      l.channel === channel &&
      countedStatuses.includes(l.status as NotificationDeliveryStatus) &&
      (!l.createdAt || new Date(l.createdAt).getTime() >= startOfMonth.getTime()),
  );
  const countedToday = counted.filter(l => !l.createdAt || new Date(l.createdAt).getTime() >= startOfDay.getTime());
  const normalizeRecipient = (value: string) => (channel === 'whatsapp' ? value.replace(/[^0-9]/g, '') : value.trim().toLowerCase());
  const recipToday = countedToday.filter(l => normalizeRecipient(l.recipient) === normalizeRecipient(recipient));

  if (channel === 'whatsapp') {
    if (counted.length >= policy.whatsappMaxPerWorkspacePerMonth) {
      return {
        allowed: false,
        status: 'throttled',
        reason: `Monthly WhatsApp send limit reached (${counted.length}/${policy.whatsappMaxPerWorkspacePerMonth}). Resets at 00:00 UTC on the first day of the month.`,
      };
    }
    if (countedToday.length >= policy.whatsappMaxPerWorkspacePerDay) {
      return {
        allowed: false,
        status: 'throttled',
        reason: `Daily WhatsApp send limit reached (${countedToday.length}/${policy.whatsappMaxPerWorkspacePerDay}). Resets at 00:00 UTC.`,
      };
    }
    if (recipToday.length >= policy.whatsappMaxPerRecipientPerDay) {
      return {
        allowed: false,
        status: 'throttled',
        reason: `Recipient daily WhatsApp cap reached (${recipToday.length}/${policy.whatsappMaxPerRecipientPerDay}).`,
      };
    }
  } else {
    if (recipToday.length >= policy.emailMaxPerRecipientPerDay) {
      return { allowed: false, status: 'throttled', reason: `Recipient daily email cap reached (${recipToday.length}/${policy.emailMaxPerRecipientPerDay}).` };
    }
  }
  return { allowed: true };
}

async function enqueueNotificationLog(
  db: DbClient,
  queues: NotificationQueueHooks | undefined,
  params: {
    workspaceId: string;
    customerId: string;
    contactId: string | null;
    channel: 'email' | 'whatsapp';
    eventType: string;
    documentType: 'invoice' | 'contract';
    documentId: string;
    recipient: string;
    subject: string;
    html?: string;
    text: string;
    publicUrl: string;
    whatsappVariables?: Record<string, string | number | null>;
    policy?: NotificationPolicyDto;
  },
): Promise<boolean> {
  if (!params.recipient) return false;
  const policy = params.policy ?? (await loadWorkspaceNotificationPolicy(db, params.workspaceId));
  const decision = await checkWorkerChannelPolicy(db, params.workspaceId, params.channel, params.eventType, params.recipient, policy);
  if (!decision.allowed) {
    await db.insert(notificationDeliveryLogs).values({
      workspaceId: params.workspaceId,
      customerId: params.customerId,
      contactId: params.contactId,
      channel: params.channel,
      provider: params.channel === 'email' ? 'smtp' : 'meta_whatsapp',
      eventType: params.eventType,
      documentType: params.documentType,
      documentId: params.documentId,
      recipient: params.recipient,
      subject: params.subject,
      bodyPreview: params.text.slice(0, 260),
      status: decision.status,
      errorMessage: decision.reason,
      publicUrl: params.publicUrl,
      payloadJson: {},
      metadataJson: { eventType: params.eventType, automated: true, blockedByPolicy: true },
    });
    return false;
  }

  const [log] = await db
    .insert(notificationDeliveryLogs)
    .values({
      workspaceId: params.workspaceId,
      customerId: params.customerId,
      contactId: params.contactId,
      channel: params.channel,
      provider: params.channel === 'email' ? 'smtp' : 'meta_whatsapp',
      eventType: params.eventType,
      documentType: params.documentType,
      documentId: params.documentId,
      recipient: params.recipient,
      subject: params.subject,
      bodyPreview: params.text.slice(0, 260),
      status: 'queued',
      publicUrl: params.publicUrl,
      payloadJson:
        params.channel === 'email'
          ? {
              to: params.recipient,
              subject: params.subject,
              html: params.html ?? `<p>${params.text}</p>`,
              text: params.text,
            }
          : {
              toPhone: params.recipient,
              fallbackText: params.text,
              ctaUrl: params.publicUrl,
              whatsappVariables: params.whatsappVariables,
            },
      metadataJson: { eventType: params.eventType, automated: true },
    })
    .returning();

  if (log && queues) {
    if (params.channel === 'email') await queues.enqueueEmail(params.workspaceId, log.id);
    else await queues.enqueueWhatsapp(params.workspaceId, log.id);
  }
  return Boolean(log);
}

// Select only identifiers. The signed API job re-reads consent, contact
// permissions, gateway state and the ledger immediately before collection.
export async function renewalCandidates(db: DbClient, today = new Date().toISOString().slice(0, 10)) {
  const earliest = new Date(Date.parse(today) - RENEWAL_GRACE_DAYS * 86400000).toISOString().slice(0, 10);
  const due = await db
    .select({ workspaceId: invoices.workspaceId, invoiceId: invoices.id })
    .from(invoices)
    .innerJoin(
      recurringInvoices,
      and(
        eq(recurringInvoices.workspaceId, invoices.workspaceId),
        eq(recurringInvoices.id, invoices.recurringScheduleId),
        eq(recurringInvoices.customerId, invoices.customerId),
      ),
    )
    .where(
      and(
        inArray(invoices.status, OPEN_INVOICE_STATUSES),
        lte(invoices.dueDate, today),
        gte(invoices.dueDate, earliest),
        eq(recurringInvoices.status, 'active'),
        sql`${recurringInvoices.renewalConsent} is not null and ${recurringInvoices.renewalConsent}->>'withdrawnAt' is null`,
      ),
    );
  // Continue reconciling even after withdrawal, cancellation or a late manual payment.
  const pending = await db
    .select({ workspaceId: payments.workspaceId, invoiceId: payments.invoiceId })
    .from(payments)
    .where(and(eq(payments.provider, 'paystack'), eq(payments.status, 'pending'), sql`${payments.metadataJson} ? 'renewalAttempt'`));
  return [...new Map([...pending, ...due].map(r => [r.invoiceId, r])).values()];
}

export async function processOverdueInvoicesJob(
  db: DbClient,
  asOfDate?: string,
  queues?: NotificationQueueHooks,
  appUrl = 'http://localhost:5173',
): Promise<{ overdueFlagged: number; remindersQueued: number; notificationsQueued: number }> {
  const today = asOfDate || new Date().toISOString().slice(0, 10);
  await reconcileSubscriptionHolds(db, today);
  const rows = await db
    .select()
    .from(invoices)
    .where(and(inArray(invoices.status, ['sent', 'viewed', 'partially_paid', 'overdue']), lt(invoices.dueDate, today)));

  let overdueFlagged = 0;
  let remindersQueued = 0;
  let notificationsQueued = 0;
  const policyCache = new Map<string, NotificationPolicyDto>();

  for (const row of rows) {
    if (row.balanceDueMinor <= 0) continue;
    let policy = policyCache.get(row.workspaceId);
    if (!policy) {
      policy = await loadWorkspaceNotificationPolicy(db, row.workspaceId);
      policyCache.set(row.workspaceId, policy);
    }

    const daysOverdue = Math.max(1, Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${row.dueDate}T00:00:00Z`)) / 86_400_000));
    const newlyOverdue = row.status !== 'overdue';

    // Respect anti-spam reminder cap & minimum spacing between reminders
    const subscription = await isSubscription(db, row.workspaceId, row.recurringScheduleId);
    const canSendReminder = subscription
      ? renewalReminderDue(daysOverdue, row.reminderCount, row.lastReminderSentAt, today, policy)
      : policy.overdueInvoiceRemindersEnabled &&
        (policy.maxRemindersPerInvoice === 0 || row.reminderCount < policy.maxRemindersPerInvoice) &&
        (!row.lastReminderSentAt ||
          Math.floor((Date.parse(`${today}T00:00:00Z`) - new Date(row.lastReminderSentAt).getTime()) / 86_400_000) >= policy.minDaysBetweenInvoiceReminders);

    if (newlyOverdue) {
      const [changed] = await db
        .update(invoices)
        .set({
          status: 'overdue',
          pdfVersion: row.pdfVersion + 1,
          pdfCacheKey: null,
          ...(canSendReminder ? { reminderCount: row.reminderCount + 1, lastReminderSentAt: subscription ? new Date(today + 'T08:00:00Z') : new Date() } : {}),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(invoices.id, row.id),
            eq(invoices.workspaceId, row.workspaceId),
            eq(invoices.status, row.status),
            eq(invoices.pdfVersion, row.pdfVersion),
            eq(invoices.reminderCount, row.reminderCount),
          ),
        )
        .returning({ id: invoices.id });
      if (!changed) continue;
      overdueFlagged += 1;
    } else if (canSendReminder) {
      // Only send follow-up overdue reminder on configured schedule days (or if schedule empty, when min spacing passed)
      const matchesSchedule = policy.overdueReminderDaysAfter.length === 0 || policy.overdueReminderDaysAfter.includes(daysOverdue);
      if (!matchesSchedule) continue;
      const [changed] = await db
        .update(invoices)
        .set({
          reminderCount: row.reminderCount + 1,
          lastReminderSentAt: subscription ? new Date(today + 'T08:00:00Z') : new Date(),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(invoices.id, row.id),
            eq(invoices.workspaceId, row.workspaceId),
            eq(invoices.status, row.status),
            eq(invoices.pdfVersion, row.pdfVersion),
            eq(invoices.reminderCount, row.reminderCount),
          ),
        )
        .returning({ id: invoices.id });
      if (!changed) continue;
    } else {
      continue;
    }

    if (!canSendReminder) continue;

    await db.insert(billingReminders).values({
      workspaceId: row.workspaceId,
      invoiceId: row.id,
      reminderType: 'overdue',
      daysOffset: daysOverdue,
      status: 'queued',
      message: `Automated reminder: Invoice ${row.invoiceNumber} is ${daysOverdue} day(s) overdue.`,
      scheduledAt: new Date(),
    });
    remindersQueued += 1;

    const recipient = await resolveCustomerRecipient(db, row.workspaceId, row.customerId);
    const amountFmt = formatMoney(row.balanceDueMinor, row.currency);
    const publicUrl = `${appUrl.replace(/\/+$/, '')}/p/invoice/${row.publicToken}`;
    const text = `Hi ${recipient.contactName}, Invoice ${row.invoiceNumber} (${amountFmt} balance due) is ${daysOverdue} day(s) overdue. View & pay online: ${publicUrl}`;

    if (queues?.enqueueInvoiceDelivery) {
      const channels: ScheduledInvoiceDelivery['channels'] = [];
      if (recipient.email && policy.invoiceReminderChannels.includes('email') && (!policy.respectContactOptIn || recipient.emailOptIn)) channels.push('email');
      if (recipient.phone && policy.invoiceReminderChannels.includes('whatsapp') && recipient.whatsappOptIn) channels.push('whatsapp');
      if (channels.length) {
        await queues.enqueueInvoiceDelivery({ workspaceId: row.workspaceId, invoiceId: row.id, eventType: 'invoice.overdue', channels, daysOverdue });
        notificationsQueued += channels.length;
      }
      continue;
    }

    if (recipient.email && policy.invoiceReminderChannels.includes('email') && (!policy.respectContactOptIn || recipient.emailOptIn)) {
      const subject = `Payment Reminder: Invoice ${row.invoiceNumber} (${amountFmt}) is overdue`;
      const bodyHtml = `<p style="margin:0 0 16px;">Hi ${escapeWorkerHtml(recipient.contactName)},</p><p style="margin:0 0 16px;">Invoice <strong>${escapeWorkerHtml(row.invoiceNumber)}</strong> with balance due <strong>${escapeWorkerHtml(amountFmt)}</strong> is now ${daysOverdue} day(s) past due (due ${escapeWorkerHtml(row.dueDate)}).</p><p style="margin:22px 0 6px;"><a href="${escapeWorkerHtml(publicUrl)}" style="display:inline-block;padding:10px 20px;background:#b23c30;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:500;font-size:14px;">View &amp; pay invoice</a></p>`;
      const ok = await enqueueNotificationLog(db, queues, {
        workspaceId: row.workspaceId,
        customerId: row.customerId,
        contactId: recipient.contactId,
        channel: 'email',
        eventType: 'invoice.overdue',
        documentType: 'invoice',
        documentId: row.id,
        recipient: recipient.email,
        subject,
        html: await wrapWorkerEmail(db, row.workspaceId, appUrl, { subject, bodyHtml, preheader: text.slice(0, 140) }),
        text,
        publicUrl,
        policy,
      });
      if (ok) notificationsQueued += 1;
    }

    if (recipient.phone && policy.invoiceReminderChannels.includes('whatsapp') && (!policy.respectContactOptIn || recipient.whatsappOptIn)) {
      const ok = await enqueueNotificationLog(db, queues, {
        workspaceId: row.workspaceId,
        customerId: row.customerId,
        contactId: recipient.contactId,
        channel: 'whatsapp',
        eventType: 'invoice.overdue',
        documentType: 'invoice',
        documentId: row.id,
        recipient: recipient.phone,
        subject: `invoice.overdue`,
        text,
        publicUrl,
        whatsappVariables: {
          customer_name: recipient.companyName,
          contact_name: recipient.contactName,
          document_number: row.invoiceNumber,
          amount_formatted: formatMoney(row.totalMinor, row.currency),
          balance_due_formatted: amountFmt,
          issue_date: row.issueDate,
          due_date: row.dueDate,
          public_url: publicUrl,
          days_overdue: daysOverdue,
        },
        policy,
      });
      if (ok) notificationsQueued += 1;
    }
  }

  return { overdueFlagged, remindersQueued, notificationsQueued };
}

export async function processRecurringScanJob(
  db: DbClient,
  appUrl: string,
  asOfDate?: string,
  queues?: NotificationQueueHooks,
): Promise<{ dueRecurringChecked: number; invoicesGenerated: number; completedSchedules: number; notificationsQueued: number }> {
  const today = asOfDate || new Date().toISOString().slice(0, 10);
  await reconcileSubscriptionHolds(db, today);
  const due = await db
    .select()
    .from(recurringInvoices)
    .where(and(eq(recurringInvoices.status, 'active'), lte(recurringInvoices.nextRunDate, today)));

  if (due.length === 0) {
    return { dueRecurringChecked: 0, invoicesGenerated: 0, completedSchedules: 0, notificationsQueued: 0 };
  }

  let invoicesGenerated = 0;
  let completedSchedules = 0;
  let notificationsQueued = 0;

  for (const candidate of due) {
    const result = await db.transaction(async tx => {
      const [locked] = await tx
        .select()
        .from(recurringInvoices)
        .where(
          and(
            eq(recurringInvoices.id, candidate.id),
            eq(recurringInvoices.workspaceId, candidate.workspaceId),
            eq(recurringInvoices.status, 'active'),
            eq(recurringInvoices.nextRunDate, candidate.nextRunDate),
          ),
        )
        .for('update', { skipLocked: true });
      if (
        !locked ||
        (locked.endDate && locked.nextRunDate > locked.endDate) ||
        (locked.maxOccurrences != null && locked.occurrencesGenerated >= locked.maxOccurrences)
      )
        return null;
      const rec = await applyDueSubscription(tx, locked);
      if (rec.status !== 'active') return { stopped: rec.status } as const;
      if (await renewalSuspended(tx, rec, today)) return null;
      const recipient = await resolveCustomerRecipient(tx, rec.workspaceId, rec.customerId);
      const wsTaxRates = await tx.select().from(taxRates).where(eq(taxRates.workspaceId, rec.workspaceId));
      const taxMap = new Map(wsTaxRates.map(t => [t.id, t]));

      const freq = (rec.frequency as RecurringFrequency) || 'monthly';
      const interval = rec.intervalCount ?? 1;
      const rawItemsRaw: DocumentLineItemInput[] = Array.isArray(rec.itemsJson) ? rec.itemsJson : [];
      const rawItems: DocumentLineItemInput[] = rawItemsRaw.map(item => ({
        ...item,
        name: expandRecurringPlaceholders(item.name, rec.nextRunDate, freq, interval),
        description: expandRecurringPlaceholders(item.description ?? '', rec.nextRunDate, freq, interval),
      }));
      const expandedNotes = expandRecurringPlaceholders(rec.notes || '', rec.nextRunDate, freq, interval);
      const expandedTerms = expandRecurringPlaceholders(rec.terms || '', rec.nextRunDate, freq, interval);
      const calcInputItems = rawItems.map(item => ({
        itemType: item.itemType,
        quantity: item.quantity,
        unitPriceMinor: item.unitPriceMinor,
        discountBps: item.discountBps ?? 0,
        isSelected: item.isSelected ?? true,
        taxes: (item.taxRateIds ?? [])
          .map(id => taxMap.get(id))
          .filter((t): t is NonNullable<typeof t> => Boolean(t))
          .map(t => ({
            id: t.id,
            name: t.name,
            rateBps: t.rateBps,
            isCompound: t.taxType === 'compound',
            isWithholding: t.taxType === 'withholding',
          })),
      }));

      const totals = computeDocumentTotals({
        items: calcInputItems,
        discountType: (rec.discountType as 'none' | 'percent' | 'fixed') ?? 'none',
        discountValue: rec.discountValue ?? 0,
        discountTiming: (rec.discountTiming as 'before_tax' | 'after_tax') ?? 'before_tax',
        adjustmentMinor: rec.adjustmentMinor ?? 0,
      });

      if (!(await recurringApproval(new DrizzleFinanceStore(tx), rec, rawItems, totals))) return null;
      const issueDate = rec.nextRunDate;
      const invoiceNumber = await allocateInvoiceNumberInWorker(tx, rec.workspaceId, recipient.code, issueDate);
      const [currencyConfig] = await tx
        .select({ exchangeRateMicros: workspaceCurrencies.exchangeRateMicros })
        .from(workspaceCurrencies)
        .where(and(eq(workspaceCurrencies.workspaceId, rec.workspaceId), eq(workspaceCurrencies.code, rec.currency)))
        .limit(1);
      const publicToken = randomBytes(24).toString('base64url');
      const dueDate = addDays(issueDate, rec.dueDays ?? 14);
      const now = new Date();
      const initialStatus = rec.autoSend ? 'sent' : 'draft';

      const [createdInvoice] = await tx
        .insert(invoices)
        .values({
          workspaceId: rec.workspaceId,
          customerId: rec.customerId,
          projectId: rec.projectId ?? null,
          invoiceNumber,
          publicToken,
          status: initialStatus,
          issueDate,
          dueDate,
          currency: rec.currency,
          exchangeRateMicros: currencyConfig?.exchangeRateMicros ?? 1_000_000,
          subtotalMinor: totals.subtotalMinor,
          discountType: rec.discountType,
          discountValue: rec.discountValue,
          discountTiming: rec.discountTiming,
          discountMinor: totals.discountMinor,
          taxTotalMinor: totals.taxTotalMinor,
          adjustmentMinor: totals.adjustmentMinor,
          totalMinor: totals.totalMinor,
          amountPaidMinor: 0,
          creditsAppliedMinor: 0,
          balanceDueMinor: totals.totalMinor,
          taxBreakdownJson: totals.taxBreakdown,
          notes: expandedNotes,
          terms: expandedTerms,
          templateKey: rec.templateKey,
          recurringScheduleId: rec.id,
          sentAt: rec.autoSend ? now : null,
          createdById: rec.createdById ?? null,
        })
        .returning();

      if (!createdInvoice) throw new Error('Failed to generate recurring invoice');
      if (rawItems.length > 0) {
        await tx.insert(documentLineItems).values(
          rawItems.map((item, idx) => {
            const lineNet = totals.lineTotalsMinor[idx] ?? Math.round(item.quantity * item.unitPriceMinor);
            const lineTax = totals.lineTaxTotalsMinor[idx] ?? 0;
            const appliedTaxes = (item.taxRateIds ?? [])
              .map(id => taxMap.get(id))
              .filter((t): t is NonNullable<typeof t> => Boolean(t))
              .map(t => ({
                id: t.id,
                name: t.name,
                rateBps: t.rateBps,
                isCompound: t.taxType === 'compound',
                isWithholding: t.taxType === 'withholding',
              }));
            return {
              workspaceId: rec.workspaceId,
              documentType: 'invoice',
              documentId: createdInvoice.id,
              catalogItemId: item.catalogItemId ?? null,
              itemType: item.itemType ?? 'item',
              sortOrder: idx,
              name: item.name,
              description: item.description ?? '',
              quantity: item.quantity,
              unit: item.unit ?? 'unit',
              unitPriceMinor: item.unitPriceMinor,
              discountBps: item.discountBps ?? 0,
              taxRateIdsJson: item.taxRateIds ?? [],
              taxesJson: appliedTaxes,
              lineSubtotalMinor: lineNet,
              lineTaxMinor: lineTax,
              lineTotalMinor: lineNet + lineTax,
              isOptional: item.isOptional ?? false,
              isSelected: item.isSelected ?? true,
            };
          }),
        );
      }

      await queueSubscriptionEvent(tx, rec.workspaceId, renewalEvent(rec, createdInvoice.id));
      const nextOccurrences = rec.occurrencesGenerated + 1;
      const nextRunDate = rec.firstBillDate
        ? subscriptionDate(rec, nextOccurrences)
        : advanceDate(rec.nextRunDate, rec.frequency as RecurringFrequency, rec.intervalCount);
      const reachedMax = Boolean(rec.maxOccurrences && nextOccurrences >= rec.maxOccurrences);
      const passedEnd = Boolean(rec.endDate && nextRunDate > rec.endDate);
      const nextStatus = reachedMax || passedEnd ? 'completed' : 'active';

      await tx
        .update(recurringInvoices)
        .set({
          occurrencesGenerated: nextOccurrences,
          nextRunDate,
          status: nextStatus,
          lastGeneratedInvoiceId: createdInvoice.id,
          lastRunAt: now,
          updatedAt: now,
        })
        .where(eq(recurringInvoices.id, rec.id));

      return { rec, recipient, createdInvoice, dueDate, nextStatus };
    });
    if (!result) continue;
    if ('stopped' in result) {
      if (result.stopped === 'completed') completedSchedules += 1;
      continue;
    }
    const { rec, recipient, createdInvoice, dueDate, nextStatus } = result;
    invoicesGenerated += 1;
    if (nextStatus === 'completed') completedSchedules += 1;

    if (rec.autoSend) {
      const policy = await loadWorkspaceNotificationPolicy(db, rec.workspaceId);
      const publicUrl = `${appUrl.replace(/\/+$/, '')}/p/invoice/${createdInvoice.publicToken}`;
      const amountFmt = formatMoney(createdInvoice.totalMinor, createdInvoice.currency);
      const text = `Hi ${recipient.contactName}, your recurring invoice ${createdInvoice.invoiceNumber} (${amountFmt}) is ready. Due ${dueDate}. View & pay: ${publicUrl}`;
      if (queues?.enqueueInvoiceDelivery) {
        const channels: ScheduledInvoiceDelivery['channels'] = [];
        if (recipient.email && (!policy.respectContactOptIn || recipient.emailOptIn)) channels.push('email');
        if (recipient.phone && recipient.whatsappOptIn) channels.push('whatsapp');
        if (channels.length) {
          await queues.enqueueInvoiceDelivery({ workspaceId: rec.workspaceId, invoiceId: createdInvoice.id, eventType: 'invoice.sent', channels });
          notificationsQueued += channels.length;
        }
        continue;
      }
      if (recipient.email && (!policy.respectContactOptIn || recipient.emailOptIn)) {
        const subject = `Invoice ${createdInvoice.invoiceNumber} (${amountFmt}) — ${rec.title}`;
        const bodyHtml = `<p style="margin:0 0 16px;">Hi ${escapeWorkerHtml(recipient.contactName)},</p><p style="margin:0 0 16px;">Your recurring invoice <strong>${escapeWorkerHtml(createdInvoice.invoiceNumber)}</strong> for <strong>${escapeWorkerHtml(amountFmt)}</strong> has been generated (due ${escapeWorkerHtml(dueDate)}).</p><p style="margin:22px 0 6px;"><a href="${escapeWorkerHtml(publicUrl)}" style="display:inline-block;padding:10px 20px;background:#4b5bd6;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:500;font-size:14px;">View &amp; pay invoice</a></p>`;
        const ok = await enqueueNotificationLog(db, queues, {
          workspaceId: rec.workspaceId,
          customerId: rec.customerId,
          contactId: recipient.contactId,
          channel: 'email',
          eventType: 'invoice.sent',
          documentType: 'invoice',
          documentId: createdInvoice.id,
          recipient: recipient.email,
          subject,
          html: await wrapWorkerEmail(db, rec.workspaceId, appUrl, { subject, bodyHtml, preheader: text.slice(0, 140) }),
          text,
          publicUrl,
          policy,
        });
        if (ok) notificationsQueued += 1;
      }
      if (recipient.phone && (!policy.respectContactOptIn || recipient.whatsappOptIn)) {
        const ok = await enqueueNotificationLog(db, queues, {
          workspaceId: rec.workspaceId,
          customerId: rec.customerId,
          contactId: recipient.contactId,
          channel: 'whatsapp',
          eventType: 'invoice.sent',
          documentType: 'invoice',
          documentId: createdInvoice.id,
          recipient: recipient.phone,
          subject: 'invoice.sent',
          text,
          publicUrl,
          policy,
          whatsappVariables: {
            customer_name: recipient.companyName,
            contact_name: recipient.contactName,
            document_number: createdInvoice.invoiceNumber,
            document_title: rec.title,
            amount_formatted: amountFmt,
            balance_due_formatted: amountFmt,
            issue_date: createdInvoice.issueDate,
            due_date: createdInvoice.dueDate,
            public_url: publicUrl,
          },
        });
        if (ok) notificationsQueued += 1;
      }
    }
  }

  return { dueRecurringChecked: due.length, invoicesGenerated, completedSchedules, notificationsQueued };
}

export async function processContractRenewalsJob(
  db: DbClient,
  asOfDate?: string,
  queues?: NotificationQueueHooks,
  appUrl = 'http://localhost:5173',
): Promise<{ contractsExpiring: number; contractsExpired: number; renewalAlertsQueued: number; notificationsQueued: number }> {
  const today = asOfDate || new Date().toISOString().slice(0, 10);
  const activeContracts = await db
    .select()
    .from(contracts)
    .where(inArray(contracts.status, ['signed', 'active', 'expiring_soon']));

  let contractsExpiring = 0;
  let contractsExpired = 0;
  let renewalAlertsQueued = 0;
  let notificationsQueued = 0;

  for (const row of activeContracts) {
    if (!row.endDate) continue;
    const daysRemaining = Math.round((Date.parse(`${row.endDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
    const unchanged = and(eq(contracts.id, row.id), eq(contracts.status, row.status), eq(contracts.pdfVersion, row.pdfVersion));
    if (daysRemaining < 0) {
      const [updated] = await db.update(contracts).set({ status: 'expired', updatedAt: new Date() }).where(unchanged).returning({ id: contracts.id });
      if (!updated) continue;
      contractsExpired += 1;
    } else if (daysRemaining <= row.renewalNoticeDays) {
      const [updated] = await db
        .update(contracts)
        .set({ status: 'expiring_soon', renewalAlertSentAt: new Date(), updatedAt: new Date() })
        .where(unchanged)
        .returning({ id: contracts.id });
      if (!updated) continue;
      contractsExpiring += 1;

      const existing = await db
        .select({ id: contractRenewalAlerts.id })
        .from(contractRenewalAlerts)
        .where(and(eq(contractRenewalAlerts.contractId, row.id), inArray(contractRenewalAlerts.status, ['queued', 'sent'])))
        .limit(1);
      if (existing.length === 0) {
        await db.insert(contractRenewalAlerts).values({
          workspaceId: row.workspaceId,
          contractId: row.id,
          daysBeforeExpiry: daysRemaining,
          status: 'queued',
          message: `Automated renewal alert: Contract ${row.contractNumber} ("${row.title}") expires in ${daysRemaining} day(s) on ${row.endDate}.`,
          scheduledAt: new Date(),
        });
        renewalAlertsQueued += 1;

        const recipient = await resolveCustomerRecipient(db, row.workspaceId, row.customerId);
        const publicUrl = `${appUrl.replace(/\/+$/, '')}/p/contract/${row.publicToken}`;
        if (recipient.email) {
          const subject = `Renewal Notice: Contract ${row.contractNumber} expires in ${daysRemaining} day(s)`;
          const bodyHtml = `<p style="margin:0 0 16px;">Hi ${escapeWorkerHtml(recipient.contactName)},</p><p style="margin:0 0 16px;">Contract <strong>${escapeWorkerHtml(row.contractNumber)}</strong> (&ldquo;${escapeWorkerHtml(row.title)}&rdquo;) is scheduled to expire on <strong>${escapeWorkerHtml(row.endDate)}</strong> (${daysRemaining} day(s) remaining).</p><p style="margin:22px 0 6px;"><a href="${escapeWorkerHtml(publicUrl)}" style="display:inline-block;padding:10px 20px;background:#4b5bd6;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:500;font-size:14px;">Review contract</a></p>`;
          const text = `Contract ${row.contractNumber} ("${row.title}") expires in ${daysRemaining} day(s) on ${row.endDate}. Review: ${publicUrl}`;
          const ok = await enqueueNotificationLog(db, queues, {
            workspaceId: row.workspaceId,
            customerId: row.customerId,
            contactId: recipient.contactId,
            channel: 'email',
            eventType: 'contract.renewal_alert',
            documentType: 'contract',
            documentId: row.id,
            recipient: recipient.email,
            subject,
            html: await wrapWorkerEmail(db, row.workspaceId, appUrl, { subject, bodyHtml, preheader: text.slice(0, 140) }),
            text,
            publicUrl,
          });
          if (ok) notificationsQueued += 1;
        }
      }
    }
  }

  return { contractsExpiring, contractsExpired, renewalAlertsQueued, notificationsQueued };
}

export async function processPdfRenderJob(
  data: PdfRenderJobData,
  gotenbergUrl: string,
  storageLocalDir: string,
): Promise<{ cachePath: string; bytes: number }> {
  const html = renderBillingDocumentHtml(data.renderInput);
  const dims = getPaperDimensions(data.paperSize ?? 'A4');
  const bytes = await renderHtmlToPdf({
    gotenbergUrl,
    html,
    paperWidth: dims.paperWidth,
    paperHeight: dims.paperHeight,
  });

  if (process.env.STORAGE_DRIVER === 's3' && process.env.S3_BUCKET) {
    const s3 = new S3Client({
      region: process.env.S3_REGION || 'auto',
      endpoint: process.env.S3_ENDPOINT || undefined,
      forcePathStyle: Boolean(process.env.S3_ENDPOINT),
      credentials:
        process.env.S3_ACCESS_KEY_ID && process.env.S3_SECRET_ACCESS_KEY
          ? {
              accessKeyId: process.env.S3_ACCESS_KEY_ID,
              secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
            }
          : undefined,
    });
    const key = `pdfs/${data.cacheKey.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    await s3.send(new PutObjectCommand({ Bucket: process.env.S3_BUCKET, Key: key, Body: bytes, ContentType: 'application/pdf' }));
    return { cachePath: `s3://${process.env.S3_BUCKET}/${key}`, bytes: bytes.byteLength };
  }

  const dir = path.resolve(storageLocalDir, 'pdfs');
  await fs.mkdir(dir, { recursive: true });
  const cachePath = path.join(dir, data.cacheKey);
  await fs.writeFile(cachePath, bytes);
  return { cachePath, bytes: bytes.byteLength };
}

export interface NotificationJobData {
  workspaceId: string;
  logId: string;
}

const HKDF_SECRET_INFO = Buffer.from('crm-studio:secret:v2', 'utf8');
export function decryptSecretWorker(ciphertext: string | null, encryptionKey: string): string {
  if (!ciphertext) return '';
  const parts = ciphertext.split(':');
  if (parts.length === 6 && parts[0] === 'aes256gcm' && parts[1] === 'v2') {
    const [, , saltB64, ivB64, tagB64, dataB64] = parts;
    const key = Buffer.from(hkdfSync('sha256', Buffer.from(encryptionKey, 'utf8'), Buffer.from(saltB64!, 'base64url'), HKDF_SECRET_INFO, 32));
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64!, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagB64!, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(dataB64!, 'base64url')), decipher.final()]).toString('utf8');
  }
  if (parts.length === 4 && parts[0] === 'aes256gcm') {
    const [, ivB64, tagB64, dataB64] = parts;
    const key = createHash('sha256').update(encryptionKey).digest();
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64!, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagB64!, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(dataB64!, 'base64url')), decipher.final()]).toString('utf8');
  }
  throw new Error('Unsupported encrypted payload format in worker');
}

export type WorkerSmtpSender = (opts: {
  host: string;
  port: number;
  secure: boolean;
  requireTls?: boolean;
  user: string;
  pass: string;
  from: string;
  to: string;
  cc?: string[];
  bcc?: string[];
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
  headers?: Record<string, string>;
  inReplyTo?: string;
  references?: string;
  attachments?: Array<{ filename: string; content: Buffer; contentType: string }>;
}) => Promise<{ messageId: string }>;

const defaultSmtpSender: WorkerSmtpSender = async opts => {
  const transporter = nodemailer.createTransport({
    host: opts.host,
    port: opts.port,
    secure: opts.secure || opts.port === 465,
    requireTLS: opts.requireTls,
    auth: opts.user ? { user: opts.user, pass: opts.pass } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 20_000,
  });
  const info = await transporter.sendMail({
    from: opts.from,
    replyTo: opts.replyTo,
    headers: opts.headers,
    inReplyTo: opts.inReplyTo,
    references: opts.references,
    to: opts.to,
    ...(opts.cc?.length ? { cc: opts.cc } : {}),
    ...(opts.bcc?.length ? { bcc: opts.bcc } : {}),
    subject: opts.subject,
    html: opts.html,
    text: opts.text,
    attachments: opts.attachments,
  });
  return { messageId: info.messageId || `smtp_${Date.now()}` };
};

export async function processEmailNotificationJob(
  db: DbClient,
  data: NotificationJobData,
  encryptionKey: string,
  fetchImpl: typeof fetch = fetch,
  smtpSender: WorkerSmtpSender = defaultSmtpSender,
  retry = false,
): Promise<{ status: string; providerMessageId?: string | null; error?: string }> {
  const [log] = await db
    .select()
    .from(notificationDeliveryLogs)
    .where(and(eq(notificationDeliveryLogs.workspaceId, data.workspaceId), eq(notificationDeliveryLogs.id, data.logId)))
    .limit(1);
  if (!log || log.channel !== 'email') return { status: 'not_found' };
  const scoped = and(eq(notificationDeliveryLogs.workspaceId, data.workspaceId), eq(notificationDeliveryLogs.id, data.logId));
  const expected = and(scoped, eq(notificationDeliveryLogs.status, log.status), eq(notificationDeliveryLogs.attempts, log.attempts));
  if (log.status === 'sending' && Date.now() - log.updatedAt.getTime() > 120_000) {
    const [updated] = await db
      .update(notificationDeliveryLogs)
      .set({
        status: 'uncertain',
        errorMessage: 'The previous send ended without a recorded result. Check the provider before sending again.',
        updatedAt: new Date(),
      })
      .where(expected)
      .returning();
    if (updated) return { status: updated.status, providerMessageId: updated.providerMessageId };
  }
  if (retry ? log.status !== 'failed' || log.providerMessageId || log.attempts >= log.maxAttempts : log.status !== 'queued') {
    return { status: log.status, providerMessageId: log.providerMessageId };
  }

  const [cfg] = await db.select().from(emailProviderConfigs).where(eq(emailProviderConfigs.workspaceId, data.workspaceId)).limit(1);
  const attempts = log.attempts + 1;
  const [claimed] = await db
    .update(notificationDeliveryLogs)
    .set({ status: 'sending', attempts, errorMessage: null, failedAt: null, updatedAt: new Date() })
    .where(expected)
    .returning();
  if (!claimed) return { status: 'already_claimed' };
  const sending = and(scoped, eq(notificationDeliveryLogs.status, 'sending'), eq(notificationDeliveryLogs.attempts, attempts));
  const isAuthEmail = ['auth.password_reset', 'auth.staff_invite', 'portal.magic_link'].includes(log.eventType);
  const authEmailUnsafe = isAuthEmail && (!cfg?.authMailApproved || typeof log.payloadJson?.emailPayloadEnc !== 'string');
  if (!cfg?.enabled || authEmailUnsafe) {
    const error = authEmailUnsafe ? 'Owner-approved email configuration and a fresh authentication link are required.' : 'Email provider is not enabled';
    await db
      .update(notificationDeliveryLogs)
      .set({ status: 'failed', attempts, errorMessage: error, failedAt: new Date(), updatedAt: new Date() })
      .where(sending);
    return { status: 'failed', error };
  }

  type EmailJobPayload = {
    to?: string;
    cc?: string[];
    bcc?: string[];
    subject?: string;
    html?: string;
    text?: string;
    fromNameOverride?: string | null;
    replyToOverride?: string | null;
    autoReply?: boolean;
    inReplyTo?: string | null;
    attachmentFilename?: string | null;
    attachmentBase64?: string | null;
    attachmentContentType?: string | null;
  };

  const cleanStrip = (v: string) => v.replace(/[\r\n\0]+/g, ' ').trim();

  let providerMessageId = '';
  try {
    if (log.eventType === 'invoice.overdue' && log.documentId) {
      const [current] = await db
        .select()
        .from(invoices)
        .where(and(eq(invoices.workspaceId, data.workspaceId), eq(invoices.id, log.documentId)));
      if (!current || !openTerm(current) || current.dueDate >= new Date().toISOString().slice(0, 10)) {
        await db
          .update(notificationDeliveryLogs)
          .set({ status: 'skipped', errorMessage: 'Invoice is no longer overdue.', updatedAt: new Date() })
          .where(sending);
        return { status: 'skipped' };
      }
    }
    const envelope = log.payloadJson ?? {};
    const payload = (
      typeof envelope.emailPayloadEnc === 'string' ? JSON.parse(decryptSecretWorker(envelope.emailPayloadEnc, encryptionKey)) : envelope
    ) as EmailJobPayload;
    const recipient = cleanStrip(payload.to || log.recipient);
    const ccList = Array.isArray(payload.cc) ? payload.cc.map(cleanStrip).filter(Boolean) : [];
    const bccList = Array.isArray(payload.bcc) ? payload.bcc.map(cleanStrip).filter(Boolean) : [];
    // Deleting a contact or customer sets the delivery foreign key to null.
    if (log.documentType === 'subscription_change' && (!log.customerId || !log.contactId)) {
      await db
        .update(notificationDeliveryLogs)
        .set({ status: 'skipped', errorMessage: 'Billing contact no longer available.', updatedAt: new Date() })
        .where(sending);
      return { status: 'skipped' };
    }
    if (log.customerId && log.contactId) {
      const [customer] = await db
        .select({ customFieldsJson: customers.customFieldsJson })
        .from(customers)
        .where(and(eq(customers.workspaceId, data.workspaceId), eq(customers.id, log.customerId)))
        .limit(1);
      const recipients = await db
        .select({
          id: contacts.id,
          email: contacts.email,
          emailOptIn: contacts.emailOptIn,
          portalEnabled: contacts.portalEnabled,
          portalPermissionsJson: contacts.portalPermissionsJson,
        })
        .from(contacts)
        .where(and(eq(contacts.workspaceId, data.workspaceId), eq(contacts.customerId, log.customerId)));
      if (
        !customer ||
        !allowsPortalEmail(
          recipients.map(c => ({ ...c, portalPermissions: c.portalPermissionsJson })),
          customer.customFieldsJson,
          log,
          [recipient, ...ccList, ...bccList],
        )
      ) {
        await db
          .update(notificationDeliveryLogs)
          .set({ status: 'skipped', errorMessage: 'Contact access or notification preferences prevent delivery.', updatedAt: new Date() })
          .where(sending);
        return { status: 'skipped' };
      }
    }
    const subject = cleanStrip(payload.subject || log.subject);
    const html = payload.html || log.bodyPreview;
    const text = payload.text || log.bodyPreview;
    const effectiveFromName = cleanStrip(payload.fromNameOverride || cfg.fromName);
    const fromHeader = `${effectiveFromName} <${cleanStrip(cfg.fromEmail)}>`;
    const replyToHeader = payload.replyToOverride || cfg.replyTo ? cleanStrip(payload.replyToOverride || cfg.replyTo || '') : undefined;

    const autoHeaders = payload.autoReply ? { 'Auto-Submitted': 'auto-replied', 'X-Auto-Response-Suppress': 'All' } : undefined;
    const headers = {
      ...autoHeaders,
      ...(payload.inReplyTo ? { 'In-Reply-To': cleanStrip(payload.inReplyTo), References: cleanStrip(payload.inReplyTo) } : {}),
    };
    if (cfg.provider === 'resend') {
      const apiKey = decryptSecretWorker(cfg.apiKeyEnc, encryptionKey);
      const res = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: fromHeader,
          to: [recipient],
          ...(ccList.length ? { cc: ccList } : {}),
          ...(bccList.length ? { bcc: bccList } : {}),
          ...(replyToHeader ? { reply_to: replyToHeader } : {}),
          ...(Object.keys(headers).length ? { headers } : {}),
          subject,
          html,
          text,
          attachments:
            payload.attachmentFilename && payload.attachmentBase64
              ? [{ filename: payload.attachmentFilename, content: payload.attachmentBase64, content_type: payload.attachmentContentType || 'application/pdf' }]
              : [],
        }),
        signal: AbortSignal.timeout(15_000),
      });
      const json = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
      if (!res.ok) throw new Error(json.message || `Resend HTTP ${res.status}`);
      providerMessageId = json.id || `resend_${Date.now()}`;
    } else if (cfg.provider === 'postmark') {
      const apiKey = decryptSecretWorker(cfg.apiKeyEnc, encryptionKey);
      const res = await fetchImpl('https://api.postmarkapp.com/email', {
        method: 'POST',
        headers: { 'X-Postmark-Server-Token': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          From: fromHeader,
          To: recipient,
          ...(ccList.length ? { Cc: ccList.join(', ') } : {}),
          ...(bccList.length ? { Bcc: bccList.join(', ') } : {}),
          ...(replyToHeader ? { ReplyTo: replyToHeader } : {}),
          ...(Object.keys(headers).length ? { Headers: Object.entries(headers).map(([Name, Value]) => ({ Name, Value })) } : {}),
          Subject: subject,
          HtmlBody: html,
          TextBody: text,
          Attachments:
            payload.attachmentFilename && payload.attachmentBase64
              ? [{ Name: payload.attachmentFilename, Content: payload.attachmentBase64, ContentType: payload.attachmentContentType || 'application/pdf' }]
              : [],
        }),
        signal: AbortSignal.timeout(15_000),
      });
      const json = (await res.json().catch(() => ({}))) as { MessageID?: string; Message?: string };
      if (!res.ok) throw new Error(json.Message || `Postmark HTTP ${res.status}`);
      providerMessageId = json.MessageID || `postmark_${Date.now()}`;
    } else if (cfg.provider === 'smtp') {
      if (!cfg.smtpHost) throw new Error('SMTP host is not configured');
      const smtpPass = decryptSecretWorker(cfg.smtpPassEnc, encryptionKey);
      const sent = await smtpSender({
        host: cfg.smtpHost,
        port: cfg.smtpPort || 587,
        secure: Boolean(cfg.smtpSecure),
        requireTls: isAuthEmail,
        headers: autoHeaders,
        replyTo: replyToHeader || undefined,
        user: cfg.smtpUser || '',
        pass: smtpPass,
        from: fromHeader,
        ...(payload.inReplyTo ? { inReplyTo: cleanStrip(payload.inReplyTo), references: cleanStrip(payload.inReplyTo) } : {}),
        to: recipient,
        ...(ccList.length ? { cc: ccList } : {}),
        ...(bccList.length ? { bcc: bccList } : {}),
        subject,
        html,
        text,
        attachments:
          payload.attachmentFilename && payload.attachmentBase64
            ? [
                {
                  filename: payload.attachmentFilename,
                  content: Buffer.from(payload.attachmentBase64, 'base64'),
                  contentType: payload.attachmentContentType || 'application/pdf',
                },
              ]
            : undefined,
      });
      providerMessageId = sent.messageId;
    } else if (cfg.provider === 'ses') {
      const region = cfg.sesRegion || 'us-east-1';
      const accessKeyId = cfg.sesAccessKeyId || '';
      const secretAccessKey = decryptSecretWorker(cfg.sesSecretAccessKeyEnc, encryptionKey);
      if (!accessKeyId || !secretAccessKey) {
        throw new Error('AWS SES credentials are not configured');
      }
      const sesClient = new SESv2Client({
        region,
        credentials: { accessKeyId, secretAccessKey },
        maxAttempts: 3,
      });
      const mimeTransporter = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'windows' });
      const compiled = await mimeTransporter.sendMail({
        headers: autoHeaders,
        from: fromHeader,
        ...(payload.inReplyTo ? { inReplyTo: cleanStrip(payload.inReplyTo), references: cleanStrip(payload.inReplyTo) } : {}),
        to: recipient,
        ...(ccList.length ? { cc: ccList } : {}),
        ...(bccList.length ? { bcc: bccList } : {}),
        ...(replyToHeader ? { replyTo: replyToHeader } : {}),
        subject,
        html,
        text,
        attachments:
          payload.attachmentFilename && payload.attachmentBase64
            ? [
                {
                  filename: payload.attachmentFilename,
                  content: Buffer.from(payload.attachmentBase64, 'base64'),
                  contentType: payload.attachmentContentType || 'application/pdf',
                },
              ]
            : undefined,
      });
      const rawMime = Buffer.isBuffer(compiled.message) ? compiled.message : Buffer.from(String(compiled.message), 'utf8');
      const sesRes = await sesClient.send(
        new SendEmailCommand({
          FromEmailAddress: fromHeader,
          Destination: {
            ToAddresses: [recipient],
            ...(ccList.length ? { CcAddresses: ccList } : {}),
            ...(bccList.length ? { BccAddresses: bccList } : {}),
          },
          Content: { Raw: { Data: new Uint8Array(rawMime) } },
        }),
        { abortSignal: AbortSignal.timeout(15_000) },
      );
      providerMessageId = sesRes.MessageId || `ses_${Date.now()}`;
    } else {
      throw new Error(`Unsupported email provider configured: ${String(cfg.provider)}`);
    }
  } catch (err) {
    const msg = isAuthEmail ? 'Authentication email delivery failed.' : err instanceof Error ? err.message : String(err);
    await db
      .update(notificationDeliveryLogs)
      .set({ status: 'failed', attempts, errorMessage: msg, failedAt: new Date(), updatedAt: new Date() })
      .where(sending);
    return { status: 'failed', error: msg };
  }
  await db
    .update(notificationDeliveryLogs)
    .set({ status: 'sent', provider: cfg.provider, providerMessageId, sentAt: new Date(), updatedAt: new Date() })
    .where(sending);
  return { status: 'sent', providerMessageId };
}

export async function processWhatsappNotificationJob(
  data: NotificationJobData,
  internalApiUrl: string,
  encryptionKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ status: string; providerMessageId?: string | null }> {
  const body = JSON.stringify({ workspaceId: data.workspaceId, logId: data.logId });
  const timestamp = String(Date.now());
  const signature = createHmac('sha256', encryptionKey).update(`whatsapp-delivery:${timestamp}:${body}`).digest('hex');
  const response = await fetchImpl(`${internalApiUrl.replace(/\/+$/, '')}/api/v1/auth/internal/notifications/whatsapp/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-crm-worker-ts': timestamp, 'x-crm-worker-sig': signature },
    body,
    redirect: 'error',
    signal: AbortSignal.timeout(90_000),
  });
  if (response.status === 404) return { status: 'not_found' };
  if (!response.ok) throw new Error(`WhatsApp delivery request failed (HTTP ${response.status}).`);
  return (await response.json()) as { status: string; providerMessageId?: string | null };
}

export interface WebhookDeliveryJobData {
  workspaceId: string;
  deliveryId: string;
}

export interface PerfexMigrationWorkerJobData {
  workspaceId: string;
  jobId?: string;
  encryptedInput?: string;
  sourceType?: 'sql_dump' | 'mysql';
}

export async function enqueuePendingWebhooks(db: DbClient, queue: Queue) {
  const prefixMatches = sql<boolean>`(starts_with(${webhookDeliveries.eventId}, ${EMAIL_TICKET_CREATED_EVENT_PREFIX}) or
    (starts_with(${webhookDeliveries.eventId}, ${SUBSCRIPTION_EVENT_PREFIX}) and
     (cardinality(${webhookEndpoints.events}) = 0 or ${webhookDeliveries.eventType} = any(${webhookEndpoints.events}))))`;
  const due = await db
    .select({ workspaceId: webhookDeliveries.workspaceId, deliveryId: webhookDeliveries.id, attempts: webhookDeliveries.attempts })
    .from(webhookDeliveries)
    .innerJoin(webhookEndpoints, and(eq(webhookEndpoints.id, webhookDeliveries.endpointId), eq(webhookEndpoints.workspaceId, webhookDeliveries.workspaceId)))
    .where(
      and(
        prefixMatches,
        eq(webhookEndpoints.isActive, true),
        inArray(webhookDeliveries.status, ['pending', 'failed']),
        lte(webhookDeliveries.nextRetryAt, new Date()),
        lt(webhookDeliveries.attempts, webhookDeliveries.maxAttempts),
      ),
    )
    .orderBy(asc(webhookDeliveries.nextRetryAt))
    .limit(100);

  if (due.length) {
    await queue.addBulk(
      due.map(({ workspaceId, deliveryId, attempts }) => ({
        name: 'webhooks:deliver',
        data: { workspaceId, deliveryId },
        opts: { jobId: `outgoing-webhook-${deliveryId}-${attempts}`, removeOnComplete: true, removeOnFail: true },
      })),
    );
  }
  return due.length;
}

export async function processOutgoingWebhookJob(
  db: DbClient,
  data: WebhookDeliveryJobData,
  encryptionKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ status: string; statusCode?: number | null }> {
  const [delivery] = await db
    .select()
    .from(webhookDeliveries)
    .where(and(eq(webhookDeliveries.workspaceId, data.workspaceId), eq(webhookDeliveries.id, data.deliveryId)))
    .limit(1);
  if (!delivery) return { status: 'not_found' };

  const [ep] = await db
    .select()
    .from(webhookEndpoints)
    .where(and(eq(webhookEndpoints.workspaceId, data.workspaceId), eq(webhookEndpoints.id, delivery.endpointId)))
    .limit(1);
  if (!ep || !ep.isActive) return { status: 'endpoint_inactive' };

  const subscription = delivery.eventId.startsWith(SUBSCRIPTION_EVENT_PREFIX);
  if (subscription && ep.events.length && !ep.events.includes(delivery.eventType)) return { status: 'event_disabled' };
  if (subscription || delivery.eventId.startsWith(EMAIL_TICKET_CREATED_EVENT_PREFIX)) {
    const now = new Date();
    const [claimed] = await db
      .update(webhookDeliveries)
      .set({ nextRetryAt: new Date(now.getTime() + 120_000) })
      .where(
        and(
          eq(webhookDeliveries.id, delivery.id),
          eq(webhookDeliveries.workspaceId, data.workspaceId),
          eq(webhookDeliveries.attempts, delivery.attempts),
          lt(webhookDeliveries.attempts, webhookDeliveries.maxAttempts),
          inArray(webhookDeliveries.status, ['pending', 'failed']),
          lte(webhookDeliveries.nextRetryAt, now),
        ),
      )
      .returning({ id: webhookDeliveries.id });
    if (!claimed) return { status: 'not_due' };
  }

  const attempts = delivery.attempts + 1;

  try {
    const secret = decryptSecretWorker(ep.secretEnc, encryptionKey);
    if (subscription && !secret) throw new Error('Webhook signing secret unavailable');
    const timestamp = String(Math.floor(Date.now() / 1000));
    const rawBody = JSON.stringify(delivery.payloadJson);
    const signature = `sha256=${createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')}`;
    const headers = {
      'Content-Type': 'application/json',
      'User-Agent': 'CRM-Studio-Webhooks/1.0',
      'X-CRM-Event': delivery.eventType,
      'X-CRM-Delivery': delivery.eventId,
      'X-CRM-Timestamp': timestamp,
      'X-CRM-Signature-256': signature,
    };
    const requireHttps = process.env.NODE_ENV === 'production';
    const res = await (async () => {
      if (fetchImpl === fetch) {
        const response = await requestPublicUrl(ep.url, { method: 'POST', headers, body: rawBody, requireHttps, maxBytes: 1000, truncate: true });
        return { status: response.status, text: response.bytes.toString('utf8') };
      }
      await assertSafeOutboundUrl(ep.url, { requireHttps, resolveDns: false });
      const response = await fetchImpl(ep.url, { method: 'POST', redirect: 'manual', headers, body: rawBody, signal: AbortSignal.timeout(10_000) });
      return { status: response.status, text: (await response.text().catch(() => '')).slice(0, 1000) };
    })();
    const isRedirect = res.status >= 300 && res.status < 400;
    const succeeded = res.status >= 200 && res.status < 300;
    const bodyText = isRedirect ? '' : res.text;
    const errorMessage = isRedirect ? `Webhook redirect blocked (HTTP ${res.status})` : succeeded ? null : `HTTP ${res.status}`;

    await db
      .update(webhookDeliveries)
      .set({
        status: succeeded ? 'succeeded' : 'failed',
        statusCode: res.status,
        responseBody: bodyText,
        errorMessage,
        attempts,
        signature,
        deliveredAt: succeeded ? new Date() : null,
        nextRetryAt: !succeeded && attempts < delivery.maxAttempts ? new Date(Date.now() + Math.pow(2, attempts) * 60_000) : null,
        updatedAt: new Date(),
      })
      .where(eq(webhookDeliveries.id, delivery.id));

    await db
      .update(webhookEndpoints)
      .set({
        lastStatusCode: res.status,
        lastTriggeredAt: new Date(),
        failureCount: succeeded ? 0 : (ep.failureCount ?? 0) + 1,
        updatedAt: new Date(),
      })
      .where(eq(webhookEndpoints.id, ep.id));

    if (!succeeded) {
      // Throw so BullMQ schedules automatic exponential-backoff retries
      throw new Error(errorMessage || `Webhook delivery failed with HTTP ${res.status}`);
    }

    return { status: 'succeeded', statusCode: res.status };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await db
      .update(webhookDeliveries)
      .set({
        status: 'failed',
        errorMessage: msg,
        attempts,
        nextRetryAt: attempts < delivery.maxAttempts ? new Date(Date.now() + Math.pow(2, attempts) * 60_000) : null,
        updatedAt: new Date(),
      })
      .where(eq(webhookDeliveries.id, delivery.id));
    throw err;
  }
}

export async function processPerfexMigrationJob(
  db: DbClient,
  data: PerfexMigrationWorkerJobData,
  fallbackApiUrl: string,
  fetchImpl: typeof fetch = fetch,
  encryptionKey?: string,
  finalAttempt = false,
): Promise<{ status: string; jobId?: string }> {
  const targetUrl = `${fallbackApiUrl.replace(/\/+$/, '')}/api/v1/auth/internal/perfex/run`;
  if (!data.encryptedInput || !encryptionKey) {
    const errMsg = 'Perfex migration worker job missing API credentials; refusing to mark migration completed without execution.';
    await finishAbandonedPerfexJob(db, data, errMsg);
    throw new Error(errMsg);
  }

  const ts = String(Date.now());
  const digest = createHash('sha256').update(data.encryptedInput).digest('hex');
  const signature = createHmac('sha256', encryptionKey).update(`perfex-import:${ts}:${digest}`).digest('hex');
  try {
    const res = await fetchImpl(targetUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', 'x-crm-worker-ts': ts, 'x-crm-worker-sig': signature, 'x-crm-worker-digest': digest },
      body: data.encryptedInput,
      signal: AbortSignal.timeout(300_000),
      redirect: 'error',
    });
    const payload = (await res.json().catch(() => ({}))) as { job?: { id?: string; status?: string } };
    if (payload.job?.status === 'failed' || (res.ok && payload.job?.status === 'completed')) {
      return { status: payload.job.status, jobId: payload.job.id };
    }
    throw new Error(res.ok ? 'Perfex import is waiting for its workspace lock.' : `Perfex migration worker HTTP ${res.status}`);
  } catch (error) {
    if (finalAttempt) await finishAbandonedPerfexJob(db, data, 'Import did not finish after repeated delivery attempts. Retry the import.');
    throw error;
  }
}

async function finishAbandonedPerfexJob(db: DbClient, data: PerfexMigrationWorkerJobData, errorMessage: string) {
  if (!data.jobId) return;
  await db.transaction(async tx => {
    const [lock] = await tx.execute<{ acquired: boolean }>(
      sql`select pg_try_advisory_xact_lock(hashtextextended(${perfexImportLockKey(data.workspaceId)}, 0)) as acquired`,
    );
    if (!lock?.acquired) return;
    const completedAt = new Date();
    await tx
      .update(migrationJobs)
      .set({ status: 'failed', errorMessage, completedAt, updatedAt: completedAt })
      .where(and(eq(migrationJobs.workspaceId, data.workspaceId), eq(migrationJobs.id, data.jobId!), inArray(migrationJobs.status, ['pending', 'running'])));
  });
}

function parseWorkerRedisConnection(redisUrl: string): ConnectionOptions {
  return {
    ...parseQueueRedisUrl(redisUrl),
    maxRetriesPerRequest: null,
    retryStrategy: (times: number) => Math.min(times * 250, 5000),
  };
}

export function startWorkers() {
  const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
  const databaseUrl = process.env.DATABASE_URL || 'postgresql://crmstudio:crmstudio_dev_pass@localhost:5432/crmstudio';
  const gotenbergUrl = process.env.GOTENBERG_URL || 'http://localhost:3000';
  const storageLocalDir = process.env.STORAGE_LOCAL_DIR || './data/storage';
  const publicAppUrl = process.env.APP_URL || 'http://localhost:8080';
  const internalApiUrl = process.env.INTERNAL_API_URL || 'http://localhost:4000';
  const encryptionKey = process.env.ENCRYPTION_KEY || 'dev-encryption-key-change-in-production';

  if (process.env.NODE_ENV === 'production') assertProductionSecret('ENCRYPTION_KEY', encryptionKey);

  // Pass plain ConnectionOptions so each BullMQ Worker & Queue owns its own isolated Redis connection
  const connectionOptions = parseWorkerRedisConnection(redisUrl);
  const { db, queryClient } = createDb(databaseUrl);

  const billingQueue = new Queue(QUEUE_NAMES.BILLING, { connection: connectionOptions });
  const helpdeskQueue = new Queue(QUEUE_NAMES.HELPDESK, { connection: connectionOptions });
  const emailQueue = new Queue(QUEUE_NAMES.EMAIL, { connection: connectionOptions });
  const whatsappQueue = new Queue(QUEUE_NAMES.WHATSAPP, { connection: connectionOptions });
  const webhookQueue = new Queue(QUEUE_NAMES.WEBHOOKS, { connection: connectionOptions });
  const realtimePublisher = new Redis({ ...parseQueueRedisUrl(redisUrl), maxRetriesPerRequest: 1, enableOfflineQueue: false });
  realtimePublisher.on('error', () => {
    // Ticket counts are reconciled when clients reconnect.
  });

  const queueHooks: NotificationQueueHooks = {
    async enqueueInvoiceDelivery(delivery) {
      await billingQueue.add('billing:deliver-invoice', delivery, {
        jobId: `invoice-delivery-${delivery.invoiceId}-${delivery.eventType}-${delivery.daysOverdue ?? 0}`,
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
      });
    },
    async enqueueEmail(workspaceId, logId) {
      await emailQueue.add('email:send', { workspaceId, logId }, { attempts: 3, backoff: { type: 'exponential', delay: 5000 } });
    },
    async enqueueWhatsapp(workspaceId, logId) {
      await whatsappQueue.add('whatsapp:send', { workspaceId, logId }, { attempts: 3, backoff: { type: 'exponential', delay: 5000 } });
    },
  };

  // Register daily repeatable cron jobs for recurring billing, contract renewals, overdue reminders, hourly backup scheduler & 5-minute IMAP inbox polling
  void billingQueue.upsertJobScheduler('renewal-collection', { pattern: '15 * * * *' }, { name: 'billing:renewals', data: {} });
  void billingQueue.upsertJobScheduler('daily-recurring-invoices', { pattern: '0 6 * * *' }, { name: 'billing:run-recurring', data: {} });
  void billingQueue.upsertJobScheduler('daily-contract-renewals', { pattern: '0 7 * * *' }, { name: 'contracts:check-renewals', data: {} });
  void billingQueue.upsertJobScheduler('daily-overdue-reminders', { pattern: '0 8 * * *' }, { name: 'billing:check-overdue', data: {} });
  void billingQueue.upsertJobScheduler('hourly-backup-scheduler', { pattern: '5 * * * *' }, { name: 'backups:run-scheduled', data: {} });
  void billingQueue.upsertJobScheduler('process-accounting-postings', { pattern: '* * * * *' }, { name: 'accounting:process', data: {} });
  void billingQueue.upsertJobScheduler('daily-log-retention', { pattern: '15 3 * * *' }, { name: 'logs:run-retention', data: {} });
  void billingQueue.upsertJobScheduler('dispatch-scheduled-campaigns', { pattern: '* * * * *' }, { name: 'campaigns:dispatch-scheduled', data: {} });
  void billingQueue.upsertJobScheduler('reminder-delivery', { pattern: '* * * * *' }, { name: 'reminders:tick', data: {} });
  void billingQueue.upsertJobScheduler('brokerage-delivery', { pattern: '* * * * *' }, { name: 'brokerage:tick', data: {} });
  void billingQueue.upsertJobScheduler('scheduled-reports', { pattern: '* * * * *' }, { name: 'reports:tick', data: {} });
  void helpdeskQueue.upsertJobScheduler('resume-workflows', { pattern: '* * * * *' }, { name: 'workflows:tick', data: {} });
  void helpdeskQueue.upsertJobScheduler('poll-imap-inboxes', { pattern: '*/5 * * * *' }, { name: 'helpdesk:poll-imap', data: {} });
  void webhookQueue.upsertJobScheduler('dispatch-email-ticket-webhooks', { pattern: '* * * * *' }, { name: 'webhooks:dispatch-email-tickets', data: {} });

  async function handleJob(queueName: string, job: Job): Promise<unknown> {
    console.log(`[crm-studio/worker] Processing ${queueName}:${job.name} (id=${job.id})`);

    if (queueName === QUEUE_NAMES.BILLING && job.name === 'billing:renewals') {
      const rows = await renewalCandidates(db);
      for (const row of rows)
        await billingQueue.add('billing:collect', row, {
          jobId: 'renewal-' + row.invoiceId + '-' + Math.floor(Date.now() / 3600000),
          removeOnComplete: 500,
          removeOnFail: 500,
        });
      return { queued: rows.length };
    }

    if (queueName === QUEUE_NAMES.BILLING && job.name === 'billing:collect') {
      const ts = String(Date.now());
      const body = JSON.stringify(job.data);
      const sig = createHmac('sha256', encryptionKey)
        .update('renewals:' + ts + ':' + body)
        .digest('hex');
      const response = await fetch(internalApiUrl.replace(/\/+$/, '') + '/api/v1/auth/internal/renewals', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-crm-worker-ts': ts, 'x-crm-worker-sig': sig },
        body,
        signal: AbortSignal.timeout(55000),
      });
      if (!response.ok) throw new Error('Renewal worker returned HTTP ' + response.status);
      return response.json();
    }

    if (queueName === QUEUE_NAMES.BILLING && job.name === 'billing:check-overdue') {
      const res = await processOverdueInvoicesJob(db, (job.data as { asOfDate?: string } | undefined)?.asOfDate, queueHooks, publicAppUrl);
      return { processedAt: new Date().toISOString(), ...res } satisfies BillingCronResult;
    }

    if (queueName === QUEUE_NAMES.BILLING && job.name === 'billing:run-recurring') {
      const res = await processRecurringScanJob(db, publicAppUrl, (job.data as { asOfDate?: string } | undefined)?.asOfDate, queueHooks);
      return { processedAt: new Date().toISOString(), ...res } satisfies BillingCronResult;
    }

    if (queueName === QUEUE_NAMES.BILLING && job.name === 'contracts:check-renewals') {
      const res = await processContractRenewalsJob(db, (job.data as { asOfDate?: string } | undefined)?.asOfDate, queueHooks, publicAppUrl);
      return { processedAt: new Date().toISOString(), ...res } satisfies BillingCronResult;
    }

    if (queueName === QUEUE_NAMES.BILLING && job.name === 'billing:deliver-invoice') {
      const ts = String(Date.now());
      const body = JSON.stringify(job.data);
      const signature = createHmac('sha256', encryptionKey).update(`scheduled-invoice-delivery:${ts}:${body}`).digest('hex');
      const response = await fetch(`${internalApiUrl.replace(/\/+$/, '')}/api/v1/auth/internal/notifications/invoice/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-crm-worker-ts': ts, 'x-crm-worker-sig': signature },
        body,
        signal: AbortSignal.timeout(120_000),
      });
      if (!response.ok) throw new Error(`Invoice notification worker returned HTTP ${response.status}`);
      return response.json();
    }

    if (queueName === QUEUE_NAMES.BILLING && job.name === 'accounting:process') {
      const ts = String(Date.now());
      const sig = createHmac('sha256', encryptionKey).update(`accounting-cron:${ts}`).digest('hex');
      const response = await fetch(`${internalApiUrl.replace(/\/+$/, '')}/api/v1/auth/internal/accounting/process`, {
        method: 'POST',
        headers: { 'x-crm-worker-ts': ts, 'x-crm-worker-sig': sig },
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) throw new Error(`Accounting worker returned HTTP ${response.status}`);
      return response.json();
    }

    if (queueName === QUEUE_NAMES.BILLING && job.name === 'backups:run-scheduled') {
      const ts = String(Date.now());
      const sig = createHmac('sha256', encryptionKey).update(`backup-cron:${ts}`).digest('hex');
      const res = await fetch(`${internalApiUrl.replace(/\/+$/, '')}/api/v1/auth/internal/backups/run-scheduled`, {
        method: 'POST',
        headers: { 'x-crm-worker-ts': ts, 'x-crm-worker-sig': sig },
        signal: AbortSignal.timeout(120_000),
      });
      const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) throw new Error(String(payload.error || `Scheduled backup trigger HTTP ${res.status}`));
      return { processedAt: new Date().toISOString(), ...payload };
    }

    if (queueName === QUEUE_NAMES.BILLING && job.name === 'logs:run-retention') {
      const ts = String(Date.now());
      const sig = createHmac('sha256', encryptionKey).update(`logs-retention-cron:${ts}`).digest('hex');
      const res = await fetch(`${internalApiUrl.replace(/\/+$/, '')}/api/v1/auth/internal/logs/run-retention`, {
        method: 'POST',
        headers: { 'x-crm-worker-ts': ts, 'x-crm-worker-sig': sig },
        signal: AbortSignal.timeout(120_000),
      });
      const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) throw new Error(String(payload.error || `Log retention trigger HTTP ${res.status}`));
      return { processedAt: new Date().toISOString(), ...payload };
    }

    if (queueName === QUEUE_NAMES.BILLING && job.name === 'campaigns:dispatch-scheduled') {
      const ts = String(Date.now());
      const sig = createHmac('sha256', encryptionKey).update(`campaigns-dispatch-cron:${ts}`).digest('hex');
      const res = await fetch(`${internalApiUrl.replace(/\/+$/, '')}/api/v1/auth/internal/campaigns/dispatch-scheduled`, {
        method: 'POST',
        headers: { 'x-crm-worker-ts': ts, 'x-crm-worker-sig': sig },
        signal: AbortSignal.timeout(120_000),
      });
      const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) throw new Error(String(payload.error || `Scheduled campaign dispatch HTTP ${res.status}`));
      return { processedAt: new Date().toISOString(), ...payload };
    }

    const reportTick = queueName === QUEUE_NAMES.BILLING && job.name === 'reports:tick';
    const insuranceTick = queueName === QUEUE_NAMES.BILLING && job.name === 'brokerage:tick';
    const reminderTick = queueName === QUEUE_NAMES.BILLING && job.name === 'reminders:tick';
    if (reminderTick || insuranceTick || reportTick || (queueName === QUEUE_NAMES.HELPDESK && job.name === 'workflows:tick')) {
      const task = reminderTick ? 'reminder' : insuranceTick ? 'brokerage' : reportTick ? 'report' : 'automation';
      const ts = String(Date.now());
      const sig = createHmac('sha256', encryptionKey)
        .update(task + '-tick:' + ts)
        .digest('hex');
      const response = await fetch(internalApiUrl.replace(/\/+$/, '') + '/api/v1/auth/internal/' + (insuranceTick ? task : task + 's') + '/tick', {
        method: 'POST',
        headers: { 'x-crm-worker-ts': ts, 'x-crm-worker-sig': sig },
        signal: AbortSignal.timeout(120000),
      });
      if (!response.ok) throw new Error(task + ' worker returned ' + response.status);
      return response.json();
    }
    if (queueName === QUEUE_NAMES.HELPDESK && job.name === 'helpdesk:poll-imap') {
      const data = (job.data ?? {}) as { workspaceId?: string; departmentId?: string; backfill?: boolean };
      const res = await processImapPipingJob(
        db,
        encryptionKey,
        undefined,
        data.workspaceId || data.departmentId ? { workspaceId: data.workspaceId, departmentId: data.departmentId, backfill: data.backfill } : undefined,
      );
      if (res.checkedWorkspaceIds.length > 0) {
        await Promise.allSettled(
          res.checkedWorkspaceIds.map(workspaceId =>
            realtimePublisher.publish(
              `${REALTIME_REDIS_CHANNEL_PREFIX}${workspaceId}`,
              JSON.stringify({
                id: `evt_${randomUUID()}`,
                workspaceId,
                channel: 'helpdesk',
                action: 'inboxes_checked',
                actorId: null,
                path: '/api/v1/tickets',
                timestamp: new Date().toISOString(),
              }),
            ),
          ),
        );
        if (res.ticketsCreated > 0) await enqueuePendingWebhooks(db, webhookQueue).catch(() => undefined);
      }
      return { processedAt: new Date().toISOString(), ...res };
    }

    if (queueName === QUEUE_NAMES.PDF && job.name === 'pdf:render-document') {
      const res = await processPdfRenderJob(job.data as PdfRenderJobData, gotenbergUrl, storageLocalDir);
      return { processedAt: new Date().toISOString(), ...res };
    }

    if (queueName === QUEUE_NAMES.EMAIL && (job.name === 'email:send' || job.name === 'email:retry')) {
      const res = await processEmailNotificationJob(db, job.data as NotificationJobData, encryptionKey, fetch, defaultSmtpSender, job.name === 'email:retry');
      return { processedAt: new Date().toISOString(), ...res };
    }

    if (queueName === QUEUE_NAMES.WHATSAPP && (job.name === 'whatsapp:send' || job.name === 'whatsapp:retry')) {
      const res = await processWhatsappNotificationJob(job.data as NotificationJobData, internalApiUrl, encryptionKey);
      return { processedAt: new Date().toISOString(), ...res };
    }

    if (queueName === QUEUE_NAMES.WEBHOOKS && job.name === 'webhooks:dispatch-email-tickets') {
      return { queued: await enqueuePendingWebhooks(db, webhookQueue) };
    }

    if (queueName === QUEUE_NAMES.WEBHOOKS && (job.name === 'webhooks:deliver' || job.name === 'webhooks:retry')) {
      const res = await processOutgoingWebhookJob(db, job.data as WebhookDeliveryJobData, encryptionKey);
      return { processedAt: new Date().toISOString(), ...res };
    }

    if (queueName === QUEUE_NAMES.MIGRATIONS && job.name === 'migrations:perfex-run') {
      const finalAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      const res = await processPerfexMigrationJob(db, job.data as PerfexMigrationWorkerJobData, internalApiUrl, fetch, encryptionKey, finalAttempt);
      return { processedAt: new Date().toISOString(), ...res };
    }

    return { processedAt: new Date().toISOString() };
  }

  const workers = Object.values(QUEUE_NAMES).map(name => {
    const worker = new Worker(name, job => handleJob(name, job), {
      connection: connectionOptions,
      concurrency: 5,
    });
    worker.on('failed', (job, err) => {
      console.error(`[crm-studio/worker] Job failed in ${name} (id=${job?.id}):`, err.message);
    });
    return worker;
  });

  const heartbeat = () => {
    if (!workers.every(worker => worker.isRunning())) return;
    void realtimePublisher.set(WORKER_HEARTBEAT_KEY, new Date().toISOString(), 'EX', 86400).catch(() => {});
  };
  const heartbeatTimer = setInterval(heartbeat, WORKER_HEARTBEAT_INTERVAL_MS);
  realtimePublisher.on('ready', heartbeat);
  heartbeat();
  console.log(`[crm-studio/worker] Started ${workers.length} BullMQ workers`);

  async function shutdown(signal: string) {
    console.log(`[crm-studio/worker] Received ${signal}, closing workers...`);
    clearInterval(heartbeatTimer);
    realtimePublisher.off('ready', heartbeat);
    await Promise.all(workers.map(w => w.close()));
    await Promise.all([billingQueue.close(), helpdeskQueue.close(), emailQueue.close(), whatsappQueue.close(), webhookQueue.close()]);
    realtimePublisher.disconnect();
    await queryClient.end({ timeout: 5 });
    process.exit(0);
  }

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

if (process.env.NODE_ENV !== 'test') {
  startWorkers();
}

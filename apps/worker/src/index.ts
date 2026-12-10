import { createDecipheriv, createHash, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import fs from 'node:fs/promises';
import path from 'node:path';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import { Queue, Worker, type ConnectionOptions, type Job } from 'bullmq';
import ipaddr from 'ipaddr.js';
import nodemailer from 'nodemailer';
import {
  and,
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
  notificationDeliveryLogs,
  recurringInvoices,
  taxRates,
  webhookDeliveries,
  webhookEndpoints,
  whatsappConfigs,
  workspaces,
  type DbClient,
} from '@crm-studio/db';
import { getPaperDimensions, renderBillingDocumentHtml, renderHtmlToPdf, type PdfDocumentRenderInput } from '@crm-studio/pdf-templates';
import {
  computeDocumentTotals,
  expandRecurringPlaceholders,
  formatDocumentNumber,
  formatMoney,
  getResetPeriodKey,
  normalizeNotificationPolicy,
  renderBrandedEmailHtml,
  resolveEmailLogoUrl,
  shouldResetCounter,
  type DocumentLineItemInput,
  type NotificationEventType,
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

export interface NotificationQueueHooks {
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

async function allocateInvoiceNumberInWorker(db: DbClient, workspaceId: string, clientCode: string): Promise<string> {
  const [cfgRow] = await db
    .select()
    .from(documentNumberingConfigs)
    .where(and(eq(documentNumberingConfigs.workspaceId, workspaceId), eq(documentNumberingConfigs.documentType, 'invoice')))
    .limit(1);

  const now = new Date();
  if (!cfgRow) {
    const fallbackSeq = Math.floor(Date.now() % 1_000_000);
    return `INV-${String(fallbackSeq).padStart(6, '0')}`;
  }

  const cycle = cfgRow.resetCycle as NumberingResetCycle;
  const reset = shouldResetCounter(cycle, cfgRow.lastResetPeriod, now);
  const seq = reset ? 1 : cfgRow.nextSequence;
  const periodKey = getResetPeriodKey(cycle, now);

  const numberingConfig: NumberingConfig = {
    mode: cfgRow.mode as NumberingConfig['mode'],
    prefix: cfgRow.prefix,
    suffix: cfgRow.suffix,
    padding: cfgRow.padding,
    randomLength: cfgRow.randomLength,
    customPattern: cfgRow.customPattern,
    resetCycle: cycle,
  };
  const formatted = formatDocumentNumber(numberingConfig, { date: now, sequenceNumber: seq, clientCode });

  await db
    .update(documentNumberingConfigs)
    .set({
      nextSequence: seq + 1,
      lastResetPeriod: periodKey,
      updatedAt: now,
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
  const counted = recentLogs.filter(
    l =>
      l.workspaceId === workspaceId &&
      l.channel === channel &&
      ['queued', 'sent', 'delivered', 'read'].includes(l.status) &&
      (!l.createdAt || new Date(l.createdAt).getTime() >= startOfMonth.getTime()),
  );
  const countedToday = counted.filter(l => !l.createdAt || new Date(l.createdAt).getTime() >= startOfDay.getTime());
  const recipLower = recipient.trim().toLowerCase();
  const recipToday = countedToday.filter(l => (l.recipient || '').trim().toLowerCase() === recipLower);

  if (channel === 'whatsapp') {
    if (counted.length >= policy.whatsappMaxPerWorkspacePerMonth) {
      return { allowed: false, status: 'throttled', reason: `Monthly WhatsApp API cap reached (${counted.length}/${policy.whatsappMaxPerWorkspacePerMonth}).` };
    }
    if (countedToday.length >= policy.whatsappMaxPerWorkspacePerDay) {
      return {
        allowed: false,
        status: 'throttled',
        reason: `Daily WhatsApp workspace cap reached (${countedToday.length}/${policy.whatsappMaxPerWorkspacePerDay}).`,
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

export async function processOverdueInvoicesJob(
  db: DbClient,
  asOfDate?: string,
  queues?: NotificationQueueHooks,
  appUrl = 'http://localhost:5173',
): Promise<{ overdueFlagged: number; remindersQueued: number; notificationsQueued: number }> {
  const today = asOfDate || new Date().toISOString().slice(0, 10);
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
    const canSendReminder =
      policy.overdueInvoiceRemindersEnabled &&
      (policy.maxRemindersPerInvoice === 0 || row.reminderCount < policy.maxRemindersPerInvoice) &&
      (!row.lastReminderSentAt ||
        Math.floor((Date.parse(`${today}T00:00:00Z`) - new Date(row.lastReminderSentAt).getTime()) / 86_400_000) >= policy.minDaysBetweenInvoiceReminders);

    if (newlyOverdue) {
      await db
        .update(invoices)
        .set({
          status: 'overdue',
          pdfVersion: row.pdfVersion + 1,
          pdfCacheKey: null,
          ...(canSendReminder ? { reminderCount: row.reminderCount + 1, lastReminderSentAt: new Date() } : {}),
          updatedAt: new Date(),
        })
        .where(eq(invoices.id, row.id));
      overdueFlagged += 1;
    } else if (canSendReminder) {
      // Only send follow-up overdue reminder on configured schedule days (or if schedule empty, when min spacing passed)
      const matchesSchedule = policy.overdueReminderDaysAfter.length === 0 || policy.overdueReminderDaysAfter.includes(daysOverdue);
      if (!matchesSchedule) continue;
      await db
        .update(invoices)
        .set({
          reminderCount: row.reminderCount + 1,
          lastReminderSentAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(invoices.id, row.id));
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

  for (const rec of due) {
    const recipient = await resolveCustomerRecipient(db, rec.workspaceId, rec.customerId);
    const wsTaxRates = await db.select().from(taxRates).where(eq(taxRates.workspaceId, rec.workspaceId));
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

    const invoiceNumber = await allocateInvoiceNumberInWorker(db, rec.workspaceId, recipient.code);
    const publicToken = randomBytes(24).toString('base64url');
    const issueDate = today;
    const dueDate = addDays(issueDate, rec.dueDays ?? 14);
    const now = new Date();
    const initialStatus = rec.autoSend ? 'sent' : 'draft';

    const [createdInvoice] = await db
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

    if (createdInvoice && rawItems.length > 0) {
      await db.insert(documentLineItems).values(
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

    const nextOccurrences = rec.occurrencesGenerated + 1;
    const nextRunDate = advanceDate(rec.nextRunDate, rec.frequency as RecurringFrequency, rec.intervalCount);
    const reachedMax = Boolean(rec.maxOccurrences && nextOccurrences >= rec.maxOccurrences);
    const passedEnd = Boolean(rec.endDate && nextRunDate > rec.endDate);
    const nextStatus = reachedMax || passedEnd ? 'completed' : 'active';

    await db
      .update(recurringInvoices)
      .set({
        occurrencesGenerated: nextOccurrences,
        nextRunDate,
        status: nextStatus,
        lastGeneratedInvoiceId: createdInvoice?.id ?? rec.lastGeneratedInvoiceId,
        lastRunAt: now,
        updatedAt: now,
      })
      .where(eq(recurringInvoices.id, rec.id));

    invoicesGenerated += 1;
    if (nextStatus === 'completed') completedSchedules += 1;

    if (rec.autoSend && createdInvoice) {
      const publicUrl = `${appUrl.replace(/\/+$/, '')}/p/invoice/${createdInvoice.publicToken}`;
      const amountFmt = formatMoney(createdInvoice.totalMinor, createdInvoice.currency);
      const text = `Hi ${recipient.contactName}, your recurring invoice ${createdInvoice.invoiceNumber} (${amountFmt}) is ready. Due ${dueDate}. View & pay: ${publicUrl}`;
      if (recipient.email) {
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
        });
        if (ok) notificationsQueued += 1;
      }
      if (recipient.phone) {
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
    if (daysRemaining < 0) {
      await db.update(contracts).set({ status: 'expired', updatedAt: new Date() }).where(eq(contracts.id, row.id));
      contractsExpired += 1;
    } else if (daysRemaining <= row.renewalNoticeDays) {
      await db.update(contracts).set({ status: 'expiring_soon', renewalAlertSentAt: new Date(), updatedAt: new Date() }).where(eq(contracts.id, row.id));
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
const WORKER_BLOCKED_HOSTS = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  'postgres',
  'redis',
  'gotenberg',
  'api',
  'worker',
  'web',
]);

function isPublicUnicastIp(rawIp: string): boolean {
  const cleaned = rawIp.trim().replace(/^\[|\]$/g, '');
  if (!ipaddr.isValid(cleaned)) return false;
  try {
    return ipaddr.process(cleaned).range() === 'unicast';
  } catch {
    return false;
  }
}

async function assertSafeWorkerWebhookUrl(rawUrl: string, resolveDns: boolean): Promise<void> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('SSRF_BLOCKED: Webhook URL must use http or https.');
  }
  if (process.env.NODE_ENV === 'production' && parsed.protocol !== 'https:') {
    throw new Error('SSRF_BLOCKED: Webhook URL must use HTTPS in production.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('SSRF_BLOCKED: Webhook URL must not include credentials.');
  }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!host || WORKER_BLOCKED_HOSTS.has(host) || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error(`SSRF_BLOCKED: Host "${host}" is not permitted.`);
  }
  const unbracketed = host.replace(/^\[|\]$/g, '');
  if (ipaddr.isValid(unbracketed)) {
    if (!isPublicUnicastIp(unbracketed)) {
      throw new Error(`SSRF_BLOCKED: IP "${unbracketed}" is in a private or reserved range.`);
    }
    return;
  }
  if (!host.includes('.')) {
    throw new Error(`SSRF_BLOCKED: Host "${host}" must be a fully qualified domain name.`);
  }
  if (!resolveDns) return;
  const records = await lookup(host, { all: true, verbatim: true });
  if (!records.length) throw new Error(`SSRF_BLOCKED: Host "${host}" did not resolve.`);
  for (const rec of records) {
    if (!isPublicUnicastIp(rec.address)) {
      throw new Error(`SSRF_BLOCKED: Host "${host}" resolved to private IP "${rec.address}".`);
    }
  }
}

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
  user: string;
  pass: string;
  from: string;
  to: string;
  cc?: string[];
  bcc?: string[];
  subject: string;
  html: string;
  text: string;
  attachments?: Array<{ filename: string; content: Buffer; contentType: string }>;
}) => Promise<{ messageId: string }>;

const defaultSmtpSender: WorkerSmtpSender = async opts => {
  const transporter = nodemailer.createTransport({
    host: opts.host,
    port: opts.port,
    secure: opts.secure || opts.port === 465,
    auth: opts.user ? { user: opts.user, pass: opts.pass } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 20_000,
  });
  const info = await transporter.sendMail({
    from: opts.from,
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
): Promise<{ status: string; providerMessageId?: string | null; error?: string }> {
  const [log] = await db
    .select()
    .from(notificationDeliveryLogs)
    .where(and(eq(notificationDeliveryLogs.workspaceId, data.workspaceId), eq(notificationDeliveryLogs.id, data.logId)))
    .limit(1);
  if (!log) return { status: 'not_found' };

  const [cfg] = await db.select().from(emailProviderConfigs).where(eq(emailProviderConfigs.workspaceId, data.workspaceId)).limit(1);
  const attempts = log.attempts + 1;
  if (!cfg || !cfg.enabled) {
    await db
      .update(notificationDeliveryLogs)
      .set({ status: 'failed', attempts, errorMessage: 'Email provider is not enabled', failedAt: new Date(), updatedAt: new Date() })
      .where(eq(notificationDeliveryLogs.id, log.id));
    return { status: 'failed', error: 'Email provider is not enabled' };
  }

  const payload = (log.payloadJson ?? {}) as {
    to?: string;
    cc?: string[];
    bcc?: string[];
    subject?: string;
    html?: string;
    text?: string;
    fromNameOverride?: string | null;
    replyToOverride?: string | null;
    inReplyTo?: string | null;
    attachmentFilename?: string | null;
    attachmentBase64?: string | null;
    attachmentContentType?: string | null;
  };

  const cleanStrip = (v: string) => v.replace(/[\r\n\0]+/g, ' ').trim();

  try {
    let providerMessageId = '';
    const recipient = cleanStrip(payload.to || log.recipient);
    const ccList = Array.isArray(payload.cc) ? payload.cc.map(cleanStrip).filter(Boolean) : [];
    const bccList = Array.isArray(payload.bcc) ? payload.bcc.map(cleanStrip).filter(Boolean) : [];
    const subject = cleanStrip(payload.subject || log.subject);
    const html = payload.html || log.bodyPreview;
    const text = payload.text || log.bodyPreview;
    const effectiveFromName = cleanStrip(payload.fromNameOverride || cfg.fromName);
    const fromHeader = `${effectiveFromName} <${cleanStrip(cfg.fromEmail)}>`;
    const replyToHeader = payload.replyToOverride || cfg.replyTo ? cleanStrip(payload.replyToOverride || cfg.replyTo || '') : undefined;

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
          ...(payload.inReplyTo ? { headers: { 'In-Reply-To': cleanStrip(payload.inReplyTo), References: cleanStrip(payload.inReplyTo) } } : {}),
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
        user: cfg.smtpUser || '',
        pass: smtpPass,
        from: fromHeader,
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
        from: fromHeader,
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

    await db
      .update(notificationDeliveryLogs)
      .set({
        status: 'sent',
        provider: cfg.provider,
        providerMessageId,
        attempts,
        errorMessage: null,
        sentAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(notificationDeliveryLogs.id, log.id));
    return { status: 'sent', providerMessageId };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await db
      .update(notificationDeliveryLogs)
      .set({ status: 'failed', attempts, errorMessage: msg, failedAt: new Date(), updatedAt: new Date() })
      .where(eq(notificationDeliveryLogs.id, log.id));
    throw err;
  }
}

export async function processWhatsappNotificationJob(
  db: DbClient,
  data: NotificationJobData,
  encryptionKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ status: string; providerMessageId?: string | null; error?: string }> {
  const [log] = await db
    .select()
    .from(notificationDeliveryLogs)
    .where(and(eq(notificationDeliveryLogs.workspaceId, data.workspaceId), eq(notificationDeliveryLogs.id, data.logId)))
    .limit(1);
  if (!log) return { status: 'not_found' };

  const [cfg] = await db.select().from(whatsappConfigs).where(eq(whatsappConfigs.workspaceId, data.workspaceId)).limit(1);
  const attempts = log.attempts + 1;
  if (!cfg || !cfg.enabled) {
    await db
      .update(notificationDeliveryLogs)
      .set({ status: 'failed', attempts, errorMessage: 'Meta WhatsApp Cloud API is not enabled', failedAt: new Date(), updatedAt: new Date() })
      .where(eq(notificationDeliveryLogs.id, log.id));
    return { status: 'failed', error: 'Meta WhatsApp Cloud API is not enabled' };
  }

  const accessToken = decryptSecretWorker(cfg.accessTokenEnc, encryptionKey);
  const payload = (log.payloadJson ?? {}) as {
    toPhone?: string;
    templateName?: string;
    languageCode?: string;
    bodyParams?: string[];
    ctaUrl?: string;
    fallbackText?: string;
  };

  try {
    const to = (payload.toPhone || log.recipient).replace(/[^\d]/g, '');
    const version = cfg.apiVersion || 'v21.0';
    const url = `https://graph.facebook.com/${version}/${encodeURIComponent(cfg.phoneNumberId)}/messages`;
    const body = payload.templateName
      ? {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to,
          type: 'template',
          template: {
            name: payload.templateName,
            language: { code: payload.languageCode || cfg.defaultLanguage || 'en_US' },
            components: [
              ...(payload.bodyParams?.length ? [{ type: 'body', parameters: payload.bodyParams.map(text => ({ type: 'text', text })) }] : []),
              ...(payload.ctaUrl
                ? [
                    {
                      type: 'button',
                      sub_type: 'url',
                      index: '0',
                      parameters: [{ type: 'text', text: payload.ctaUrl.replace(/^https?:\/\/[^/]+/, '') || payload.ctaUrl }],
                    },
                  ]
                : []),
            ],
          },
        }
      : {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to,
          type: 'text',
          text: { preview_url: Boolean(payload.ctaUrl), body: payload.fallbackText || log.bodyPreview },
        };

    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const json = (await res.json().catch(() => ({}))) as { messages?: Array<{ id?: string }>; error?: { message?: string } };
    if (!res.ok) throw new Error(json.error?.message || `Meta WhatsApp HTTP ${res.status}`);
    const providerMessageId = json.messages?.[0]?.id || `wamid_${Date.now()}`;

    await db
      .update(notificationDeliveryLogs)
      .set({ status: 'sent', provider: 'meta_whatsapp', providerMessageId, attempts, errorMessage: null, sentAt: new Date(), updatedAt: new Date() })
      .where(eq(notificationDeliveryLogs.id, log.id));
    return { status: 'sent', providerMessageId };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await db
      .update(notificationDeliveryLogs)
      .set({ status: 'failed', attempts, errorMessage: msg, failedAt: new Date(), updatedAt: new Date() })
      .where(eq(notificationDeliveryLogs.id, log.id));
    throw err;
  }
}

export interface WebhookDeliveryJobData {
  workspaceId: string;
  deliveryId: string;
}

export interface PerfexMigrationWorkerJobData {
  workspaceId: string;
  jobId?: string;
  apiUrl?: string;
  apiKey?: string;
  sourceType: 'sql_dump' | 'mysql';
  sqlContent?: string;
  tablePrefix?: string;
  fileName?: string | null;
  uploadsZipBase64?: string | null;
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

  const secret = decryptSecretWorker(ep.secretEnc, encryptionKey);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const rawBody = JSON.stringify(delivery.payloadJson);
  const signature = `sha256=${createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')}`;
  const attempts = delivery.attempts + 1;

  try {
    await assertSafeWorkerWebhookUrl(ep.url, fetchImpl === fetch);

    const res = await fetchImpl(ep.url, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'CRM-Studio-Webhooks/1.0',
        'X-CRM-Event': delivery.eventType,
        'X-CRM-Delivery': delivery.eventId,
        'X-CRM-Timestamp': timestamp,
        'X-CRM-Signature-256': signature,
      },
      body: rawBody,
      signal: AbortSignal.timeout(10_000),
    });

    const isRedirect = res.status >= 300 && res.status < 400;
    const succeeded = res.ok && !isRedirect;
    const bodyText = isRedirect ? '' : (await res.text().catch(() => '')).slice(0, 1000);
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
): Promise<{ status: string; jobId?: string }> {
  const targetUrl = `${(data.apiUrl || fallbackApiUrl).replace(/\/+$/, '')}/api/v1/migrations/perfex/run`;
  if (!data.apiKey) {
    const errMsg = 'Perfex migration worker job missing API credentials; refusing to mark migration completed without execution.';
    if (data.jobId) {
      await db
        .update(migrationJobs)
        .set({ status: 'failed', errorMessage: errMsg, completedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(migrationJobs.workspaceId, data.workspaceId), eq(migrationJobs.id, data.jobId)));
    }
    throw new Error(errMsg);
  }

  const res = await fetchImpl(targetUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${data.apiKey}`,
    },
    body: JSON.stringify({
      sourceType: data.sourceType,
      sqlContent: data.sqlContent,
      tablePrefix: data.tablePrefix,
      fileName: data.fileName,
      uploadsZipBase64: data.uploadsZipBase64,
      async: false,
    }),
    signal: AbortSignal.timeout(300_000),
  });
  const payload = (await res.json().catch(() => ({}))) as { job?: { id?: string; status?: string }; error?: string };
  if (!res.ok) throw new Error(payload.error || `Perfex migration worker HTTP ${res.status}`);
  return { status: payload.job?.status ?? 'completed', jobId: payload.job?.id };
}

function parseWorkerRedisConnection(redisUrl: string): ConnectionOptions {
  const parsed = new URL(redisUrl);
  const dbPath = parsed.pathname.replace(/^\//, '');
  const db = dbPath ? Number.parseInt(dbPath, 10) : 0;
  return {
    host: parsed.hostname || '127.0.0.1',
    port: parsed.port ? Number.parseInt(parsed.port, 10) : 6379,
    username: parsed.username ? decodeURIComponent(parsed.username) : undefined,
    password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
    db: Number.isFinite(db) ? db : 0,
    tls: parsed.protocol === 'rediss:' ? {} : undefined,
    maxRetriesPerRequest: null,
    retryStrategy: (times: number) => Math.min(times * 250, 5000),
  };
}

function assertWorkerProductionSecrets(encryptionKey: string): void {
  if (process.env.NODE_ENV !== 'production') return;
  const insecure = !encryptionKey || encryptionKey.length < 32 || encryptionKey.includes('change-in-production') || encryptionKey.startsWith('changeme_');
  if (insecure) {
    throw new Error('CRITICAL: ENCRYPTION_KEY must be set to a strong >=32-character secret in production (matching the API service).');
  }
}

export function startWorkers() {
  const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
  const databaseUrl = process.env.DATABASE_URL || 'postgresql://crmstudio:crmstudio_dev_pass@localhost:5432/crmstudio';
  const gotenbergUrl = process.env.GOTENBERG_URL || 'http://localhost:3000';
  const storageLocalDir = process.env.STORAGE_LOCAL_DIR || './data/storage';
  const publicAppUrl = process.env.APP_URL || 'http://localhost:8080';
  const internalApiUrl = process.env.INTERNAL_API_URL || 'http://localhost:4000';
  const encryptionKey = process.env.ENCRYPTION_KEY || 'dev-encryption-key-change-in-production';

  assertWorkerProductionSecrets(encryptionKey);

  // Pass plain ConnectionOptions so each BullMQ Worker & Queue owns its own isolated Redis connection
  const connectionOptions = parseWorkerRedisConnection(redisUrl);
  const { db, queryClient } = createDb(databaseUrl);

  const billingQueue = new Queue(QUEUE_NAMES.BILLING, { connection: connectionOptions });
  const helpdeskQueue = new Queue(QUEUE_NAMES.HELPDESK, { connection: connectionOptions });
  const emailQueue = new Queue(QUEUE_NAMES.EMAIL, { connection: connectionOptions });
  const whatsappQueue = new Queue(QUEUE_NAMES.WHATSAPP, { connection: connectionOptions });

  const queueHooks: NotificationQueueHooks = {
    async enqueueEmail(workspaceId, logId) {
      await emailQueue.add('email:send', { workspaceId, logId }, { attempts: 3, backoff: { type: 'exponential', delay: 5000 } });
    },
    async enqueueWhatsapp(workspaceId, logId) {
      await whatsappQueue.add('whatsapp:send', { workspaceId, logId }, { attempts: 3, backoff: { type: 'exponential', delay: 5000 } });
    },
  };

  // Register daily repeatable cron jobs for recurring billing, contract renewals, overdue reminders, hourly backup scheduler & 5-minute IMAP inbox polling
  void billingQueue.upsertJobScheduler('daily-recurring-invoices', { pattern: '0 6 * * *' }, { name: 'billing:run-recurring', data: {} });
  void billingQueue.upsertJobScheduler('daily-contract-renewals', { pattern: '0 7 * * *' }, { name: 'contracts:check-renewals', data: {} });
  void billingQueue.upsertJobScheduler('daily-overdue-reminders', { pattern: '0 8 * * *' }, { name: 'billing:check-overdue', data: {} });
  void billingQueue.upsertJobScheduler('hourly-backup-scheduler', { pattern: '5 * * * *' }, { name: 'backups:run-scheduled', data: {} });
  void billingQueue.upsertJobScheduler('daily-log-retention', { pattern: '15 3 * * *' }, { name: 'logs:run-retention', data: {} });
  void billingQueue.upsertJobScheduler('dispatch-scheduled-campaigns', { pattern: '* * * * *' }, { name: 'campaigns:dispatch-scheduled', data: {} });
  void helpdeskQueue.upsertJobScheduler('poll-imap-inboxes', { pattern: '*/5 * * * *' }, { name: 'helpdesk:poll-imap', data: {} });

  async function handleJob(queueName: string, job: Job): Promise<unknown> {
    console.log(`[crm-studio/worker] Processing ${queueName}:${job.name} (id=${job.id})`);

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

    if (queueName === QUEUE_NAMES.HELPDESK && job.name === 'helpdesk:poll-imap') {
      const data = (job.data ?? {}) as { workspaceId?: string; departmentId?: string };
      const res = await processImapPipingJob(
        db,
        encryptionKey,
        undefined,
        data.workspaceId || data.departmentId ? { workspaceId: data.workspaceId, departmentId: data.departmentId } : undefined,
      );
      return { processedAt: new Date().toISOString(), ...res };
    }

    if (queueName === QUEUE_NAMES.PDF && job.name === 'pdf:render-document') {
      const res = await processPdfRenderJob(job.data as PdfRenderJobData, gotenbergUrl, storageLocalDir);
      return { processedAt: new Date().toISOString(), ...res };
    }

    if (queueName === QUEUE_NAMES.EMAIL && (job.name === 'email:send' || job.name === 'email:retry')) {
      const res = await processEmailNotificationJob(db, job.data as NotificationJobData, encryptionKey);
      return { processedAt: new Date().toISOString(), ...res };
    }

    if (queueName === QUEUE_NAMES.WHATSAPP && (job.name === 'whatsapp:send' || job.name === 'whatsapp:retry')) {
      const res = await processWhatsappNotificationJob(db, job.data as NotificationJobData, encryptionKey);
      return { processedAt: new Date().toISOString(), ...res };
    }

    if (queueName === QUEUE_NAMES.WEBHOOKS && (job.name === 'webhooks:deliver' || job.name === 'webhooks:retry')) {
      const res = await processOutgoingWebhookJob(db, job.data as WebhookDeliveryJobData, encryptionKey);
      return { processedAt: new Date().toISOString(), ...res };
    }

    if (queueName === QUEUE_NAMES.MIGRATIONS && job.name === 'migrations:perfex-run') {
      const res = await processPerfexMigrationJob(db, job.data as PerfexMigrationWorkerJobData, internalApiUrl);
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

  console.log(`[crm-studio/worker] Started ${workers.length} BullMQ workers connected to ${redisUrl}`);

  async function shutdown(signal: string) {
    console.log(`[crm-studio/worker] Received ${signal}, closing workers...`);
    await Promise.all(workers.map(w => w.close()));
    await Promise.all([billingQueue.close(), helpdeskQueue.close(), emailQueue.close(), whatsappQueue.close()]);
    await queryClient.end({ timeout: 5 });
    process.exit(0);
  }

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

if (process.env.NODE_ENV !== 'test') {
  startWorkers();
}

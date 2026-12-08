import { createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Queue, Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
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
  type DbClient,
} from '@crm-studio/db';
import { getPaperDimensions, renderBillingDocumentHtml, renderHtmlToPdf, type PdfDocumentRenderInput } from '@crm-studio/pdf-templates';
import {
  computeDocumentTotals,
  formatDocumentNumber,
  formatMoney,
  getResetPeriodKey,
  shouldResetCounter,
  type DocumentLineItemInput,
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
    phone: primary?.phone || cust?.phone || '',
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
  },
): Promise<boolean> {
  if (!params.recipient) return false;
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
    .where(and(inArray(invoices.status, ['sent', 'viewed', 'partially_paid']), lt(invoices.dueDate, today)));

  let overdueFlagged = 0;
  let remindersQueued = 0;
  let notificationsQueued = 0;

  for (const row of rows) {
    if (row.balanceDueMinor <= 0) continue;
    const daysOverdue = Math.max(1, Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${row.dueDate}T00:00:00Z`)) / 86_400_000));
    await db
      .update(invoices)
      .set({
        status: 'overdue',
        pdfVersion: row.pdfVersion + 1,
        pdfCacheKey: null,
        reminderCount: row.reminderCount + 1,
        lastReminderSentAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(invoices.id, row.id));
    overdueFlagged += 1;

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

    if (recipient.email) {
      const ok = await enqueueNotificationLog(db, queues, {
        workspaceId: row.workspaceId,
        customerId: row.customerId,
        contactId: recipient.contactId,
        channel: 'email',
        eventType: 'invoice.overdue',
        documentType: 'invoice',
        documentId: row.id,
        recipient: recipient.email,
        subject: `Payment Reminder: Invoice ${row.invoiceNumber} (${amountFmt}) is overdue`,
        html: `<p>Hi ${recipient.contactName},</p><p>Invoice <strong>${row.invoiceNumber}</strong> with balance due <strong>${amountFmt}</strong> is now ${daysOverdue} day(s) past due (due ${row.dueDate}).</p><p><a href="${publicUrl}" style="display:inline-block;padding:10px 18px;background:#4b5bd6;color:#fff;text-decoration:none;border-radius:6px;font-weight:600">View & Pay Invoice</a></p>`,
        text,
        publicUrl,
      });
      if (ok) notificationsQueued += 1;
    }

    if (recipient.phone) {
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

    const rawItems: DocumentLineItemInput[] = Array.isArray(rec.itemsJson) ? rec.itemsJson : [];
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
        notes: rec.notes,
        terms: rec.terms,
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
        const ok = await enqueueNotificationLog(db, queues, {
          workspaceId: rec.workspaceId,
          customerId: rec.customerId,
          contactId: recipient.contactId,
          channel: 'email',
          eventType: 'invoice.sent',
          documentType: 'invoice',
          documentId: createdInvoice.id,
          recipient: recipient.email,
          subject: `Invoice ${createdInvoice.invoiceNumber} (${amountFmt}) — ${rec.title}`,
          html: `<p>Hi ${recipient.contactName},</p><p>Your recurring invoice <strong>${createdInvoice.invoiceNumber}</strong> for <strong>${amountFmt}</strong> has been generated (due ${dueDate}).</p><p><a href="${publicUrl}" style="display:inline-block;padding:10px 18px;background:#4b5bd6;color:#fff;text-decoration:none;border-radius:6px;font-weight:600">View & Pay Invoice</a></p>`,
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
          const ok = await enqueueNotificationLog(db, queues, {
            workspaceId: row.workspaceId,
            customerId: row.customerId,
            contactId: recipient.contactId,
            channel: 'email',
            eventType: 'contract.renewal_alert',
            documentType: 'contract',
            documentId: row.id,
            recipient: recipient.email,
            subject: `Renewal Notice: Contract ${row.contractNumber} expires in ${daysRemaining} day(s)`,
            html: `<p>Hi ${recipient.contactName},</p><p>Contract <strong>${row.contractNumber}</strong> ("${row.title}") is scheduled to expire on <strong>${row.endDate}</strong> (${daysRemaining} day(s) remaining).</p><p><a href="${publicUrl}" style="display:inline-block;padding:10px 18px;background:#4b5bd6;color:#fff;text-decoration:none;border-radius:6px;font-weight:600">Review Contract</a></p>`,
            text: `Contract ${row.contractNumber} ("${row.title}") expires in ${daysRemaining} day(s) on ${row.endDate}. Review: ${publicUrl}`,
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

function decryptSecretWorker(ciphertext: string | null, encryptionKey: string): string {
  if (!ciphertext) return '';
  try {
    const parts = ciphertext.split(':');
    if (parts.length !== 4 || parts[0] !== 'aes256gcm') return '';
    const [, ivB64, tagB64, dataB64] = parts;
    const key = createHash('sha256').update(encryptionKey).digest();
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64!, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagB64!, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(dataB64!, 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

export async function processEmailNotificationJob(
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
    subject?: string;
    html?: string;
    text?: string;
    attachmentFilename?: string | null;
    attachmentBase64?: string | null;
    attachmentContentType?: string | null;
  };

  try {
    let providerMessageId = `worker_email_${Date.now()}`;
    if (cfg.provider === 'resend') {
      const apiKey = decryptSecretWorker(cfg.apiKeyEnc, encryptionKey);
      const res = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: `${cfg.fromName} <${cfg.fromEmail}>`,
          to: [payload.to || log.recipient],
          subject: payload.subject || log.subject,
          html: payload.html || log.bodyPreview,
          text: payload.text || log.bodyPreview,
          attachments:
            payload.attachmentFilename && payload.attachmentBase64
              ? [{ filename: payload.attachmentFilename, content: payload.attachmentBase64, content_type: payload.attachmentContentType || 'application/pdf' }]
              : [],
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
      if (!res.ok) throw new Error(json.message || `Resend HTTP ${res.status}`);
      if (json.id) providerMessageId = json.id;
    } else if (cfg.provider === 'postmark') {
      const apiKey = decryptSecretWorker(cfg.apiKeyEnc, encryptionKey);
      const res = await fetchImpl('https://api.postmarkapp.com/email', {
        method: 'POST',
        headers: { 'X-Postmark-Server-Token': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          From: `${cfg.fromName} <${cfg.fromEmail}>`,
          To: payload.to || log.recipient,
          Subject: payload.subject || log.subject,
          HtmlBody: payload.html || log.bodyPreview,
          TextBody: payload.text || log.bodyPreview,
          Attachments:
            payload.attachmentFilename && payload.attachmentBase64
              ? [{ Name: payload.attachmentFilename, Content: payload.attachmentBase64, ContentType: payload.attachmentContentType || 'application/pdf' }]
              : [],
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { MessageID?: string; Message?: string };
      if (!res.ok) throw new Error(json.Message || `Postmark HTTP ${res.status}`);
      if (json.MessageID) providerMessageId = json.MessageID;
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
    const res = await fetchImpl(ep.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'CRM-Studio-Webhooks/1.0',
        'X-CRM-Event': delivery.eventType,
        'X-CRM-Delivery': delivery.eventId,
        'X-CRM-Timestamp': timestamp,
        'X-CRM-Signature-256': signature,
      },
      body: rawBody,
    });
    const bodyText = (await res.text().catch(() => '')).slice(0, 1000);
    await db
      .update(webhookDeliveries)
      .set({
        status: res.ok ? 'succeeded' : 'failed',
        statusCode: res.status,
        responseBody: bodyText,
        errorMessage: res.ok ? null : `HTTP ${res.status}`,
        attempts,
        signature,
        deliveredAt: res.ok ? new Date() : null,
        updatedAt: new Date(),
      })
      .where(eq(webhookDeliveries.id, delivery.id));
    return { status: res.ok ? 'succeeded' : 'failed', statusCode: res.status };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await db
      .update(webhookDeliveries)
      .set({ status: 'failed', errorMessage: msg, attempts, updatedAt: new Date() })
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
  if (data.apiKey) {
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
    });
    const payload = (await res.json().catch(() => ({}))) as { job?: { id?: string; status?: string }; error?: string };
    if (!res.ok) throw new Error(payload.error || `Perfex migration worker HTTP ${res.status}`);
    return { status: payload.job?.status ?? 'completed', jobId: payload.job?.id };
  }

  if (data.jobId) {
    await db
      .update(migrationJobs)
      .set({ status: 'completed', completedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(migrationJobs.workspaceId, data.workspaceId), eq(migrationJobs.id, data.jobId)));
  }
  return { status: 'completed', jobId: data.jobId };
}

export function startWorkers() {
  const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
  const databaseUrl = process.env.DATABASE_URL || 'postgresql://crmstudio:crmstudio_dev_pass@localhost:5432/crmstudio';
  const gotenbergUrl = process.env.GOTENBERG_URL || 'http://localhost:3000';
  const storageLocalDir = process.env.STORAGE_LOCAL_DIR || './data/storage';
  const apiUrl = process.env.APP_URL || 'http://localhost:4000';
  const encryptionKey = process.env.ENCRYPTION_KEY || 'dev-encryption-key-change-in-production';

  const connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
  const { db, queryClient } = createDb(databaseUrl);

  const billingQueue = new Queue(QUEUE_NAMES.BILLING, { connection });
  const helpdeskQueue = new Queue(QUEUE_NAMES.HELPDESK, { connection });
  const emailQueue = new Queue(QUEUE_NAMES.EMAIL, { connection });
  const whatsappQueue = new Queue(QUEUE_NAMES.WHATSAPP, { connection });

  const queueHooks: NotificationQueueHooks = {
    async enqueueEmail(workspaceId, logId) {
      await emailQueue.add('email:send', { workspaceId, logId }, { attempts: 3, backoff: { type: 'exponential', delay: 5000 } });
    },
    async enqueueWhatsapp(workspaceId, logId) {
      await whatsappQueue.add('whatsapp:send', { workspaceId, logId }, { attempts: 3, backoff: { type: 'exponential', delay: 5000 } });
    },
  };

  // Register daily repeatable cron jobs for recurring billing, contract renewals, overdue reminders & 5-minute IMAP inbox polling
  void billingQueue.upsertJobScheduler('daily-recurring-invoices', { pattern: '0 6 * * *' }, { name: 'billing:run-recurring', data: {} });
  void billingQueue.upsertJobScheduler('daily-contract-renewals', { pattern: '0 7 * * *' }, { name: 'contracts:check-renewals', data: {} });
  void billingQueue.upsertJobScheduler('daily-overdue-reminders', { pattern: '0 8 * * *' }, { name: 'billing:check-overdue', data: {} });
  void helpdeskQueue.upsertJobScheduler('poll-imap-inboxes', { pattern: '*/5 * * * *' }, { name: 'helpdesk:poll-imap', data: {} });

  async function handleJob(queueName: string, job: Job): Promise<unknown> {
    console.log(`[crm-studio/worker] Processing ${queueName}:${job.name} (id=${job.id})`);

    if (queueName === QUEUE_NAMES.BILLING && job.name === 'billing:check-overdue') {
      const res = await processOverdueInvoicesJob(db, (job.data as { asOfDate?: string } | undefined)?.asOfDate, queueHooks, apiUrl);
      return { processedAt: new Date().toISOString(), ...res } satisfies BillingCronResult;
    }

    if (queueName === QUEUE_NAMES.BILLING && job.name === 'billing:run-recurring') {
      const res = await processRecurringScanJob(db, apiUrl, (job.data as { asOfDate?: string } | undefined)?.asOfDate, queueHooks);
      return { processedAt: new Date().toISOString(), ...res } satisfies BillingCronResult;
    }

    if (queueName === QUEUE_NAMES.BILLING && job.name === 'contracts:check-renewals') {
      const res = await processContractRenewalsJob(db, (job.data as { asOfDate?: string } | undefined)?.asOfDate, queueHooks, apiUrl);
      return { processedAt: new Date().toISOString(), ...res } satisfies BillingCronResult;
    }

    if (queueName === QUEUE_NAMES.HELPDESK && job.name === 'helpdesk:poll-imap') {
      const res = await processImapPipingJob(db, encryptionKey);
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
      const res = await processPerfexMigrationJob(db, job.data as PerfexMigrationWorkerJobData, apiUrl);
      return { processedAt: new Date().toISOString(), ...res };
    }

    return { processedAt: new Date().toISOString() };
  }

  const workers = Object.values(QUEUE_NAMES).map(name => {
    const worker = new Worker(name, job => handleJob(name, job), {
      connection,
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
    connection.disconnect();
    await queryClient.end({ timeout: 5 });
    process.exit(0);
  }

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

if (process.env.NODE_ENV !== 'test') {
  startWorkers();
}

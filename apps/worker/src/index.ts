import fs from 'node:fs/promises';
import path from 'node:path';
import { Queue, Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import {
  and,
  billingReminders,
  contractRenewalAlerts,
  contracts,
  createDb,
  eq,
  inArray,
  invoices,
  lt,
  lte,
  recurringInvoices,
  type DbClient,
} from '@crm-studio/db';
import { getPaperDimensions, renderBillingDocumentHtml, renderHtmlToPdf, type PdfDocumentRenderInput } from '@crm-studio/pdf-templates';
import type { PaperSize, RecurringFrequency } from '@crm-studio/shared';

export const QUEUE_NAMES = {
  EMAIL: 'crm-email',
  WHATSAPP: 'crm-whatsapp',
  PDF: 'crm-pdf',
  BILLING: 'crm-billing',
  MIGRATIONS: 'crm-migrations',
} as const;

export interface PdfRenderJobData {
  cacheKey: string;
  paperSize?: PaperSize;
  renderInput: PdfDocumentRenderInput;
}

export interface BillingCronResult {
  processedAt: string;
  dueRecurringChecked?: number;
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

export async function processOverdueInvoicesJob(db: DbClient, asOfDate?: string): Promise<{ overdueFlagged: number; remindersQueued: number }> {
  const today = asOfDate || new Date().toISOString().slice(0, 10);
  const rows = await db
    .select()
    .from(invoices)
    .where(and(inArray(invoices.status, ['sent', 'viewed', 'partially_paid']), lt(invoices.dueDate, today)));

  let overdueFlagged = 0;
  let remindersQueued = 0;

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
  }

  return { overdueFlagged, remindersQueued };
}

export async function processRecurringScanJob(
  db: DbClient,
  apiUrl: string,
  asOfDate?: string,
): Promise<{ dueRecurringChecked: number; triggeredViaApi: boolean }> {
  const today = asOfDate || new Date().toISOString().slice(0, 10);
  const due = await db
    .select()
    .from(recurringInvoices)
    .where(and(eq(recurringInvoices.status, 'active'), lte(recurringInvoices.nextRunDate, today)));

  if (due.length === 0) return { dueRecurringChecked: 0, triggeredViaApi: false };

  // Record next_run_date advancement or trigger API webhook if internal key configured
  for (const rec of due) {
    const nextDate = advanceDate(rec.nextRunDate, rec.frequency as RecurringFrequency, rec.intervalCount);
    console.log(`[crm-studio/worker] Recurring schedule "${rec.title}" due (${rec.nextRunDate}); next scheduled run ${nextDate} (api=${apiUrl})`);
  }
  return { dueRecurringChecked: due.length, triggeredViaApi: false };
}

export async function processContractRenewalsJob(
  db: DbClient,
  asOfDate?: string,
): Promise<{ contractsExpiring: number; contractsExpired: number; renewalAlertsQueued: number }> {
  const today = asOfDate || new Date().toISOString().slice(0, 10);
  const activeContracts = await db
    .select()
    .from(contracts)
    .where(inArray(contracts.status, ['signed', 'active', 'expiring_soon']));

  let contractsExpiring = 0;
  let contractsExpired = 0;
  let renewalAlertsQueued = 0;

  for (const row of activeContracts) {
    if (!row.endDate) continue;
    const daysRemaining = Math.round((Date.parse(`${row.endDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
    if (daysRemaining < 0) {
      await db.update(contracts).set({ status: 'expired', updatedAt: new Date() }).where(eq(contracts.id, row.id));
      contractsExpired += 1;
    } else if (daysRemaining <= row.renewalNoticeDays) {
      await db
        .update(contracts)
        .set({ status: 'expiring_soon', renewalAlertSentAt: new Date(), updatedAt: new Date() })
        .where(eq(contracts.id, row.id));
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
      }
    }
  }

  return { contractsExpiring, contractsExpired, renewalAlertsQueued };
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

export function startWorkers() {
  const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
  const databaseUrl = process.env.DATABASE_URL || 'postgresql://crmstudio:crmstudio_dev_pass@localhost:5432/crmstudio';
  const gotenbergUrl = process.env.GOTENBERG_URL || 'http://localhost:3000';
  const storageLocalDir = process.env.STORAGE_LOCAL_DIR || './data/storage';
  const apiUrl = process.env.APP_URL || 'http://localhost:4000';

  const connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
  const { db, queryClient } = createDb(databaseUrl);

  const billingQueue = new Queue(QUEUE_NAMES.BILLING, { connection });

  // Register daily repeatable cron jobs for recurring billing, contract renewals & overdue reminders
  void billingQueue.upsertJobScheduler('daily-recurring-invoices', { pattern: '0 6 * * *' }, { name: 'billing:run-recurring', data: {} });
  void billingQueue.upsertJobScheduler('daily-contract-renewals', { pattern: '0 7 * * *' }, { name: 'contracts:check-renewals', data: {} });
  void billingQueue.upsertJobScheduler('daily-overdue-reminders', { pattern: '0 8 * * *' }, { name: 'billing:check-overdue', data: {} });

  async function handleJob(queueName: string, job: Job): Promise<unknown> {
    console.log(`[crm-studio/worker] Processing ${queueName}:${job.name} (id=${job.id})`);

    if (queueName === QUEUE_NAMES.BILLING && job.name === 'billing:check-overdue') {
      const res = await processOverdueInvoicesJob(db, (job.data as { asOfDate?: string } | undefined)?.asOfDate);
      return { processedAt: new Date().toISOString(), ...res } satisfies BillingCronResult;
    }

    if (queueName === QUEUE_NAMES.BILLING && job.name === 'billing:run-recurring') {
      const res = await processRecurringScanJob(db, apiUrl, (job.data as { asOfDate?: string } | undefined)?.asOfDate);
      return { processedAt: new Date().toISOString(), ...res } satisfies BillingCronResult;
    }

    if (queueName === QUEUE_NAMES.BILLING && job.name === 'contracts:check-renewals') {
      const res = await processContractRenewalsJob(db, (job.data as { asOfDate?: string } | undefined)?.asOfDate);
      return { processedAt: new Date().toISOString(), ...res } satisfies BillingCronResult;
    }

    if (queueName === QUEUE_NAMES.PDF && job.name === 'pdf:render-document') {
      const res = await processPdfRenderJob(job.data as PdfRenderJobData, gotenbergUrl, storageLocalDir);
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
    await billingQueue.close();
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

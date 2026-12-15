import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { and, desc, eq, inArray, lt, migrationIdMaps, migrationJobs, ne, sql, type DbClient } from '@crm-studio/db';
import {
  CURRENCY_META,
  computeDocumentTotals,
  formatMoney,
  perfexImportLockKey,
  type DocumentType,
  type MigrationJobDto,
  type MigrationJobStatus,
  type PerfexCurrencyReconciliation,
  type PerfexInvoiceParityCheck,
  type PerfexMysqlConnectionInput,
  type PerfexReconciliationReport,
  type PerfexSourceType,
  type PerfexTableSummary,
  type TaxRateDto,
} from '@crm-studio/shared';
import type { Env } from '../config/env.js';
import { hashPassword } from '../lib/crypto.js';
import { DrizzleAuthStore, type AuthStore } from './auth-store.js';
import { DrizzleBillingStore } from './billing-store-drizzle.js';
import type { BillingStore } from './billing-store.js';
import { DrizzleCrmStore, type CrmStore } from './crm-store.js';
import { DrizzleEngagementStore } from './engagement-store-drizzle.js';
import type { EngagementStore } from './engagement-store.js';
import { DrizzleHelpdeskStore, type HelpdeskStore } from './helpdesk-store.js';
import { PaymentGatewayRegistry } from './payment-gateways.js';
import { DrizzlePaymentRepository } from './payment-repo.js';
import { PaymentService } from './payment-service.js';
import { extractPerfexFromMysql, extractZipEntries, parsePerfexSqlDump, type PerfexDataset, type PerfexRow } from './perfex-parser.js';
import { DrizzlePlatformStore, type PlatformStore } from './platform-store.js';
import { DrizzlePmStore, type PmStore } from './pm-store.js';
import { createStorageService } from './storage-service.js';
import type { WebhookDispatcher } from './webhook-dispatcher.js';

type ImportTransaction = Parameters<Parameters<DbClient['transaction']>[0]>[0];

export interface MigrationRepository {
  withImportTransaction?<T>(workspaceId: string, run: (db: ImportTransaction) => Promise<T>): Promise<T | null>;
  claimImport(workspaceId: string, jobId: string): Promise<boolean>;
  listJobs(workspaceId: string): Promise<MigrationJobDto[]>;
  getJob(workspaceId: string, jobId: string): Promise<MigrationJobDto | null>;
  createJob(
    workspaceId: string,
    createdById: string | null,
    input: {
      id?: string;
      sourceType: PerfexSourceType;
      dryRun: boolean;
      status: MigrationJobStatus;
      sourceSummary: MigrationJobDto['sourceSummary'];
      tables: PerfexTableSummary[];
      reconciliation: PerfexReconciliationReport | null;
      warnings: string[];
      errorMessage?: string | null;
      startedAt?: Date | null;
      completedAt?: Date | null;
    },
  ): Promise<MigrationJobDto>;
  updateJob(
    workspaceId: string,
    jobId: string,
    patch: Partial<{
      status: MigrationJobStatus;
      sourceSummary: MigrationJobDto['sourceSummary'];
      tables: PerfexTableSummary[];
      reconciliation: PerfexReconciliationReport | null;
      warnings: string[];
      errorMessage: string | null;
      startedAt: Date | null;
      completedAt: Date | null;
    }>,
    expectedStatus?: MigrationJobStatus,
  ): Promise<MigrationJobDto | null>;
  getMappedTargetId(workspaceId: string, sourceTable: string, sourceId: string): Promise<string | null>;
  listMappedSourceIds(workspaceId: string, sourceTable: string): Promise<Map<string, string>>;
  saveIdMap(workspaceId: string, jobId: string | null, sourceTable: string, sourceId: string, targetTable: string, targetId: string): Promise<void>;
}

class RolledBackImport extends Error {
  constructor(readonly job: MigrationJobDto) {
    super(job.errorMessage ?? 'The Perfex import did not complete.');
  }
}

export class MemoryMigrationRepository implements MigrationRepository {
  private readonly jobs = new Map<string, MigrationJobDto>();
  private readonly idMaps = new Map<string, { targetTable: string; targetId: string }>();

  private mapKey(workspaceId: string, sourceTable: string, sourceId: string): string {
    return `${workspaceId}:perfex:${sourceTable}:${sourceId}`;
  }

  async claimImport(workspaceId: string, jobId: string) {
    const job = this.jobs.get(jobId);
    if (
      job?.workspaceId !== workspaceId ||
      job.status !== 'pending' ||
      [...this.jobs.values()].some(candidate => candidate.workspaceId === workspaceId && candidate.status === 'running' && !candidate.dryRun)
    )
      return false;
    job.status = 'running';
    job.startedAt = job.updatedAt = new Date().toISOString();
    return true;
  }

  async listJobs(workspaceId: string): Promise<MigrationJobDto[]> {
    return [...this.jobs.values()].filter(j => j.workspaceId === workspaceId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getJob(workspaceId: string, jobId: string): Promise<MigrationJobDto | null> {
    const j = this.jobs.get(jobId);
    return j && j.workspaceId === workspaceId ? j : null;
  }

  async createJob(workspaceId: string, createdById: string | null, input: Parameters<MigrationRepository['createJob']>[2]): Promise<MigrationJobDto> {
    const now = new Date().toISOString();
    if (input.id && this.jobs.has(input.id)) throw new Error('The import job has already started.');
    const job: MigrationJobDto = {
      id: input.id ?? randomUUID(),
      workspaceId,
      sourceType: input.sourceType,
      status: input.status,
      dryRun: input.dryRun,
      sourceSummary: input.sourceSummary,
      tables: input.tables,
      reconciliation: input.reconciliation,
      warnings: input.warnings,
      errorMessage: input.errorMessage ?? null,
      startedAt: input.startedAt ? input.startedAt.toISOString() : null,
      completedAt: input.completedAt ? input.completedAt.toISOString() : null,
      createdById,
      createdAt: now,
      updatedAt: now,
    };
    this.jobs.set(job.id, job);
    return job;
  }

  async updateJob(
    workspaceId: string,
    jobId: string,
    patch: Parameters<MigrationRepository['updateJob']>[2],
    expectedStatus?: MigrationJobStatus,
  ): Promise<MigrationJobDto | null> {
    const job = this.jobs.get(jobId);
    if (!job || job.workspaceId !== workspaceId || (expectedStatus && job.status !== expectedStatus)) return null;
    if (patch.status !== undefined) job.status = patch.status;
    if (patch.sourceSummary !== undefined) job.sourceSummary = patch.sourceSummary;
    if (patch.tables !== undefined) job.tables = patch.tables;
    if (patch.reconciliation !== undefined) job.reconciliation = patch.reconciliation;
    if (patch.warnings !== undefined) job.warnings = patch.warnings;
    if (patch.errorMessage !== undefined) job.errorMessage = patch.errorMessage;
    if (patch.startedAt !== undefined) job.startedAt = patch.startedAt ? patch.startedAt.toISOString() : null;
    if (patch.completedAt !== undefined) job.completedAt = patch.completedAt ? patch.completedAt.toISOString() : null;
    job.updatedAt = new Date().toISOString();
    return job;
  }

  async getMappedTargetId(workspaceId: string, sourceTable: string, sourceId: string): Promise<string | null> {
    return this.idMaps.get(this.mapKey(workspaceId, sourceTable, sourceId))?.targetId ?? null;
  }

  async listMappedSourceIds(workspaceId: string, sourceTable: string): Promise<Map<string, string>> {
    const prefix = `${workspaceId}:perfex:${sourceTable}:`;
    const out = new Map<string, string>();
    for (const [k, v] of this.idMaps.entries()) {
      if (k.startsWith(prefix)) {
        out.set(k.slice(prefix.length), v.targetId);
      }
    }
    return out;
  }

  async saveIdMap(workspaceId: string, _jobId: string | null, sourceTable: string, sourceId: string, targetTable: string, targetId: string): Promise<void> {
    this.idMaps.set(this.mapKey(workspaceId, sourceTable, sourceId), { targetTable, targetId });
  }
}

export class DrizzleMigrationRepository implements MigrationRepository {
  constructor(
    private readonly db: DbClient,
    private readonly inImportTransaction = false,
  ) {}

  withImportTransaction<T>(workspaceId: string, run: (db: ImportTransaction) => Promise<T>): Promise<T | null> {
    return this.db.transaction(async tx => {
      const [lock] = await tx.execute<{ acquired: boolean }>(
        sql`select pg_try_advisory_xact_lock(hashtextextended(${perfexImportLockKey(workspaceId)}, 0)) as acquired`,
      );
      if (!lock?.acquired) return null;
      // The imported opening state is booked separately. The flag ends with this transaction.
      await tx.execute(sql`select set_config('crm.accounting_skip_capture', 'on', true)`);
      return run(tx);
    });
  }

  private toDto(row: typeof migrationJobs.$inferSelect): MigrationJobDto {
    return {
      id: row.id,
      workspaceId: row.workspaceId,
      sourceType: row.sourceType as PerfexSourceType,
      status: row.status as MigrationJobStatus,
      dryRun: row.dryRun,
      sourceSummary: row.sourceSummaryJson,
      tables: row.tablesJson,
      reconciliation: row.reconciliationJson ?? null,
      warnings: row.warningsJson,
      errorMessage: row.errorMessage ?? null,
      startedAt: row.startedAt ? row.startedAt.toISOString() : null,
      completedAt: row.completedAt ? row.completedAt.toISOString() : null,
      createdById: row.createdById ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async claimImport(workspaceId: string, jobId: string) {
    if (!this.inImportTransaction) throw new Error('The Perfex import must hold the workspace import lock.');
    const startedAt = new Date();
    const scope = and(eq(migrationJobs.workspaceId, workspaceId), eq(migrationJobs.dryRun, false));
    await this.db
      .update(migrationJobs)
      .set({ status: 'failed', completedAt: startedAt, updatedAt: startedAt, errorMessage: 'A prior import was interrupted.' })
      .where(and(scope, eq(migrationJobs.status, 'running'), ne(migrationJobs.id, jobId)));
    const [claimed] = await this.db
      .update(migrationJobs)
      .set({ status: 'running', startedAt, updatedAt: startedAt })
      .where(and(scope, eq(migrationJobs.id, jobId), inArray(migrationJobs.status, ['pending', 'running'])))
      .returning({ id: migrationJobs.id });
    return Boolean(claimed);
  }

  private async expirePendingJobs(workspaceId: string, jobId?: string) {
    const completedAt = new Date();
    const expired = this.db
      .select({ id: migrationJobs.id })
      .from(migrationJobs)
      .where(
        and(
          eq(migrationJobs.workspaceId, workspaceId),
          eq(migrationJobs.status, 'pending'),
          jobId ? eq(migrationJobs.id, jobId) : undefined,
          lt(migrationJobs.updatedAt, new Date(completedAt.valueOf() - 24 * 60 * 60 * 1000)),
        ),
      )
      .for('update', { skipLocked: true });
    await this.db
      .update(migrationJobs)
      .set({ status: 'failed', completedAt, updatedAt: completedAt, errorMessage: 'Import delivery expired. Retry the import.' })
      .where(and(eq(migrationJobs.workspaceId, workspaceId), eq(migrationJobs.status, 'pending'), inArray(migrationJobs.id, expired)));
  }

  async listJobs(workspaceId: string): Promise<MigrationJobDto[]> {
    await this.expirePendingJobs(workspaceId);
    const rows = await this.db.select().from(migrationJobs).where(eq(migrationJobs.workspaceId, workspaceId)).orderBy(desc(migrationJobs.createdAt));
    return rows.map(r => this.toDto(r));
  }

  async getJob(workspaceId: string, jobId: string): Promise<MigrationJobDto | null> {
    if (!this.inImportTransaction) await this.expirePendingJobs(workspaceId, jobId);
    const [row] = await this.db
      .select()
      .from(migrationJobs)
      .where(and(eq(migrationJobs.workspaceId, workspaceId), eq(migrationJobs.id, jobId)))
      .limit(1);
    return row ? this.toDto(row) : null;
  }

  async createJob(workspaceId: string, createdById: string | null, input: Parameters<MigrationRepository['createJob']>[2]): Promise<MigrationJobDto> {
    const [row] = await this.db
      .insert(migrationJobs)
      .values({
        id: input.id,
        workspaceId,
        createdById: createdById && /^[0-9a-f-]{36}$/i.test(createdById) ? createdById : null,
        sourceType: input.sourceType,
        status: input.status,
        dryRun: input.dryRun,
        sourceSummaryJson: input.sourceSummary,
        tablesJson: input.tables,
        reconciliationJson: input.reconciliation,
        warningsJson: input.warnings,
        errorMessage: input.errorMessage ?? null,
        startedAt: input.startedAt ?? null,
        completedAt: input.completedAt ?? null,
      })
      .returning();
    return this.toDto(row!);
  }

  async updateJob(
    workspaceId: string,
    jobId: string,
    patch: Parameters<MigrationRepository['updateJob']>[2],
    expectedStatus?: MigrationJobStatus,
  ): Promise<MigrationJobDto | null> {
    const [row] = await this.db
      .update(migrationJobs)
      .set({
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.sourceSummary !== undefined ? { sourceSummaryJson: patch.sourceSummary } : {}),
        ...(patch.tables !== undefined ? { tablesJson: patch.tables } : {}),
        ...(patch.reconciliation !== undefined ? { reconciliationJson: patch.reconciliation } : {}),
        ...(patch.warnings !== undefined ? { warningsJson: patch.warnings } : {}),
        ...(patch.errorMessage !== undefined ? { errorMessage: patch.errorMessage } : {}),
        ...(patch.startedAt !== undefined ? { startedAt: patch.startedAt } : {}),
        ...(patch.completedAt !== undefined ? { completedAt: patch.completedAt } : {}),
        updatedAt: new Date(),
      })
      .where(
        and(eq(migrationJobs.workspaceId, workspaceId), eq(migrationJobs.id, jobId), expectedStatus ? eq(migrationJobs.status, expectedStatus) : undefined),
      )
      .returning();
    return row ? this.toDto(row) : null;
  }

  async getMappedTargetId(workspaceId: string, sourceTable: string, sourceId: string): Promise<string | null> {
    const [row] = await this.db
      .select({ targetId: migrationIdMaps.targetId })
      .from(migrationIdMaps)
      .where(
        and(
          eq(migrationIdMaps.workspaceId, workspaceId),
          eq(migrationIdMaps.sourceSystem, 'perfex'),
          eq(migrationIdMaps.sourceTable, sourceTable),
          eq(migrationIdMaps.sourceId, sourceId),
        ),
      )
      .limit(1);
    return row?.targetId ?? null;
  }

  async listMappedSourceIds(workspaceId: string, sourceTable: string): Promise<Map<string, string>> {
    const rows = await this.db
      .select({ sourceId: migrationIdMaps.sourceId, targetId: migrationIdMaps.targetId })
      .from(migrationIdMaps)
      .where(and(eq(migrationIdMaps.workspaceId, workspaceId), eq(migrationIdMaps.sourceSystem, 'perfex'), eq(migrationIdMaps.sourceTable, sourceTable)));
    return new Map(rows.map(r => [r.sourceId, r.targetId]));
  }

  async saveIdMap(workspaceId: string, jobId: string | null, sourceTable: string, sourceId: string, targetTable: string, targetId: string): Promise<void> {
    await this.db
      .insert(migrationIdMaps)
      .values({
        workspaceId,
        jobId,
        sourceSystem: 'perfex',
        sourceTable,
        sourceId,
        targetTable,
        targetId,
      })
      .onConflictDoNothing();
  }
}

export interface PerfexMigrationInput {
  sourceType: PerfexSourceType;
  sqlContent?: string;
  tablePrefix?: string;
  fileName?: string | null;
  uploadsZipBase64?: string | null;
  uploadsZipName?: string | null;
  mysql?: PerfexMysqlConnectionInput;
}

export interface PerfexMigrationDeps {
  repo: MigrationRepository;
  env: Env;
  authStore: AuthStore;
  pmStore: PmStore;
  crmStore: CrmStore;
  billingStore: BillingStore;
  paymentService: PaymentService;
  engagementStore: EngagementStore;
  helpdeskStore: HelpdeskStore;
  platformStore?: PlatformStore;
  webhookDispatcher?: WebhookDispatcher;
}

function asStr(v: string | number | null | undefined, fallback = ''): string {
  if (v === null || v === undefined) return fallback;
  return String(v);
}

function asNum(v: string | number | null | undefined, fallback = 0): number {
  if (v === null || v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function perfexMinor(value: PerfexRow[string] | undefined, currency: string) {
  const raw = String(value ?? '').trim() || '0';
  if (raw.length > 64 || !/^[-+]?\d+(?:\.\d+)?$/.test(raw)) throw new Error('Invalid monetary value in Perfex data.');
  const decimals = CURRENCY_META[currency.toUpperCase()]?.decimals ?? 2;
  const [whole, fraction = ''] = raw.replace(/^[-+]/, '').split('.');
  const magnitude = BigInt(whole! + fraction.padEnd(decimals, '0').slice(0, decimals)) + (Number(fraction[decimals] ?? 0) >= 5 ? 1n : 0n);
  if (magnitude > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Perfex amount exceeds the safe monetary range.');
  return Number(raw.startsWith('-') ? -magnitude : magnitude);
}

function buildCurrencyMap(dataset: PerfexDataset): { byId: Map<string, string>; defaultCurrency: string } {
  const byId = new Map<string, string>();
  let defaultCurrency = 'NGN';
  for (const row of dataset.tables.currencies ?? []) {
    const id = asStr(row.id);
    const code = asStr(row.name, 'NGN').toUpperCase().trim() || 'NGN';
    byId.set(id, code);
    if (asNum(row.isdefault) === 1) defaultCurrency = code;
  }
  return { byId, defaultCurrency };
}

export function validatePerfexFinancials(dataset: PerfexDataset) {
  const { byId: currencies, defaultCurrency } = buildCurrencyMap(dataset);
  const documentCurrencies = new Map<string, string>();
  for (const [table, type] of Object.entries({ invoices: 'invoice', estimates: 'estimate', creditnotes: 'credit_note', proposals: 'proposal' })) {
    for (const row of dataset.tables[table] ?? []) documentCurrencies.set(type + ':' + asStr(row.id), currencies.get(asStr(row.currency)) ?? defaultCurrency);
  }
  for (const key of ['currencies', 'clients', 'invoices', 'estimates', 'creditnotes', 'credits', 'invoicepaymentrecords', 'expenses', 'itemable']) {
    const ids = new Set<string>();
    for (const row of dataset.tables[key] ?? []) {
      const id = asStr(key === 'clients' ? row.userid : row.id).trim();
      if (!id || ids.has(id)) throw new Error('Missing or duplicate Perfex source ID in ' + key + '.');
      ids.add(id);
      if (row.currency && asStr(row.currency) !== '0' && !currencies.has(asStr(row.currency)))
        throw new Error('Unmapped Perfex currency in ' + key + '. Include the currencies table.');
      const field = ['invoices', 'estimates', 'creditnotes'].includes(key)
        ? 'total'
        : ['expenses', 'credits', 'invoicepaymentrecords'].includes(key)
          ? 'amount'
          : key === 'itemable'
            ? 'rate'
            : null;
      if (field) {
        if (!asStr(row[field]).trim()) throw new Error('Missing monetary value in ' + key + '.');
        const documentKey =
          key === 'itemable'
            ? asStr(row.rel_type).toLowerCase() + ':' + asStr(row.rel_id)
            : key === 'invoicepaymentrecords' || key === 'credits'
              ? 'invoice:' + asStr(row.invoiceid ?? row.invoice_id)
              : '';
        perfexMinor(row[field], documentCurrencies.get(documentKey) ?? currencies.get(asStr(row.currency)) ?? defaultCurrency);
      }
    }
  }
  return dataset;
}

function isoDateOnly(v: string | number | null | undefined, fallback?: string): string {
  const s = asStr(v).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    const candidate = s.slice(0, 10);
    if (!candidate.startsWith('0000-') && !candidate.includes('-00')) {
      return candidate;
    }
  }
  return fallback ?? new Date().toISOString().slice(0, 10);
}

function formatLegacyDocNumber(prefix: string, num: number, padding = 6): string {
  const cleanPrefix = prefix || 'DOC-';
  return `${cleanPrefix}${String(Math.max(0, Math.trunc(num))).padStart(padding, '0')}`;
}

export class PerfexMigrationService {
  constructor(private readonly deps: PerfexMigrationDeps) {}

  async listJobs(workspaceId: string): Promise<MigrationJobDto[]> {
    return this.deps.repo.listJobs(workspaceId);
  }

  async getJob(workspaceId: string, jobId: string): Promise<MigrationJobDto | null> {
    return this.deps.repo.getJob(workspaceId, jobId);
  }

  private async loadDataset(input: PerfexMigrationInput): Promise<PerfexDataset> {
    if (input.sourceType === 'mysql') {
      if (!input.mysql) throw new Error('MySQL connection settings are required for sourceType=mysql');
      return validatePerfexFinancials(await extractPerfexFromMysql(input.mysql));
    }
    if (!input.sqlContent?.trim()) {
      throw new Error('PerfexCRM SQL dump content is required');
    }
    return validatePerfexFinancials(parsePerfexSqlDump(input.sqlContent, input.tablePrefix));
  }

  private computeSourceFinancials(dataset: PerfexDataset) {
    const { byId: currencyMap, defaultCurrency } = buildCurrencyMap(dataset);
    const getCur = (cid: string | number | null | undefined) => currencyMap.get(asStr(cid)) ?? defaultCurrency;

    const invoicesRows = dataset.tables.invoices ?? [];
    const paymentRows = dataset.tables.invoicepaymentrecords ?? [];
    const creditNoteRows = dataset.tables.creditnotes ?? [];
    const creditAllocRows = dataset.tables.credits ?? [];
    const expenseRows = dataset.tables.expenses ?? [];

    const byCurrency = new Map<
      string,
      {
        invoicedMinor: number;
        paidMinor: number;
        creditNotesMinor: number;
        creditsAppliedMinor: number;
        expensesMinor: number;
      }
    >();
    const touch = (cur: string) => {
      let entry = byCurrency.get(cur);
      if (!entry) {
        entry = { invoicedMinor: 0, paidMinor: 0, creditNotesMinor: 0, creditsAppliedMinor: 0, expensesMinor: 0 };
        byCurrency.set(cur, entry);
      }
      return entry;
    };

    const invCurrencyById = new Map<string, string>();
    const invTotalById = new Map<string, number>();
    const invPaidById = new Map<string, number>();
    const invCreditById = new Map<string, number>();

    for (const inv of invoicesRows) {
      // Perfex status 5 = Cancelled/Void — exclude from invoiced AR if cancelled
      if (asNum(inv.status) === 5) continue;
      const cur = getCur(inv.currency);
      const totalMinor = perfexMinor(inv.total, cur);
      const id = asStr(inv.id);
      invCurrencyById.set(id, cur);
      invTotalById.set(id, totalMinor);
      touch(cur).invoicedMinor += totalMinor;
    }

    for (const pay of paymentRows) {
      const invId = asStr(pay.invoiceid);
      const cur = invCurrencyById.get(invId) ?? defaultCurrency;
      const amtMinor = perfexMinor(pay.amount, cur);
      invPaidById.set(invId, (invPaidById.get(invId) ?? 0) + amtMinor);
      touch(cur).paidMinor += amtMinor;
    }

    for (const cn of creditNoteRows) {
      const cur = getCur(cn.currency);
      touch(cur).creditNotesMinor += perfexMinor(cn.total, cur);
    }

    for (const alloc of creditAllocRows) {
      const invId = asStr(alloc.invoice_id);
      const cur = invCurrencyById.get(invId) ?? defaultCurrency;
      const amtMinor = perfexMinor(alloc.amount, cur);
      invCreditById.set(invId, (invCreditById.get(invId) ?? 0) + amtMinor);
      touch(cur).creditsAppliedMinor += amtMinor;
    }

    for (const exp of expenseRows) {
      const cur = getCur(exp.currency);
      touch(cur).expensesMinor += perfexMinor(exp.amount, cur);
    }

    return {
      byCurrency,
      invCurrencyById,
      invTotalById,
      invPaidById,
      invCreditById,
      invoicesCount: invTotalById.size,
    };
  }

  /**
   * Dry-run analysis without mutating any domain records.
   */
  async dryRun(workspaceId: string, actorId: string | null, input: PerfexMigrationInput): Promise<MigrationJobDto> {
    const startedAt = new Date();
    const dataset = await this.loadDataset(input);
    const warnings = [...dataset.warnings];

    const tableSummaries: PerfexTableSummary[] = [];
    let totalSourceRows = 0;
    let alreadyMappedRows = 0;

    for (const [table, rows] of Object.entries(dataset.tables)) {
      const mapped = await this.deps.repo.listMappedSourceIds(workspaceId, table);
      let skipped = 0;
      for (const r of rows) {
        const sid = asStr(r.id ?? r.userid ?? r.staffid ?? r.ticketid ?? r.departmentid);
        if (sid && mapped.has(sid)) skipped += 1;
      }
      totalSourceRows += rows.length;
      alreadyMappedRows += skipped;
      tableSummaries.push({
        sourceTable: `${dataset.tablePrefix}${table}`,
        detectedRows: rows.length,
        importedRows: 0,
        skippedRows: skipped,
      });
    }

    if ((dataset.tables.clients ?? []).length === 0) {
      warnings.push('No Perfex clients (tblclients) found in source.');
    }

    const srcFin = this.computeSourceFinancials(dataset);
    const byCurrency: PerfexCurrencyReconciliation[] = [];
    let srcInvoiced = 0;
    let srcPaid = 0;
    let srcCn = 0;
    let srcApplied = 0;
    let srcExp = 0;

    for (const [currency, vals] of srcFin.byCurrency.entries()) {
      const balance = Math.max(0, vals.invoicedMinor - vals.paidMinor - vals.creditsAppliedMinor);
      srcInvoiced += vals.invoicedMinor;
      srcPaid += vals.paidMinor;
      srcCn += vals.creditNotesMinor;
      srcApplied += vals.creditsAppliedMinor;
      srcExp += vals.expensesMinor;
      byCurrency.push({
        currency,
        sourceInvoicedMinor: vals.invoicedMinor,
        importedInvoicedMinor: 0,
        sourcePaidMinor: vals.paidMinor,
        importedPaidMinor: 0,
        sourceCreditNotesMinor: vals.creditNotesMinor,
        importedCreditNotesMinor: 0,
        sourceCreditsAppliedMinor: vals.creditsAppliedMinor,
        importedCreditsAppliedMinor: 0,
        sourceBalanceDueMinor: balance,
        importedBalanceDueMinor: 0,
        sourceExpensesMinor: vals.expensesMinor,
        importedExpensesMinor: 0,
        discrepancyMinor: 0,
        parityPassed: true,
      });
    }

    const previewReconciliation: PerfexReconciliationReport = {
      generatedAt: new Date().toISOString(),
      parityPassed: true,
      totalDiscrepancyMinor: 0,
      sourceTotals: {
        invoicesCount: srcFin.invoicesCount,
        invoicedMinor: srcInvoiced,
        paidMinor: srcPaid,
        creditNotesMinor: srcCn,
        creditsAppliedMinor: srcApplied,
        balanceDueMinor: Math.max(0, srcInvoiced - srcPaid - srcApplied),
        expensesMinor: srcExp,
      },
      importedTotals: {
        invoicesCount: 0,
        invoicedMinor: 0,
        paidMinor: 0,
        creditNotesMinor: 0,
        creditsAppliedMinor: 0,
        balanceDueMinor: 0,
        expensesMinor: 0,
      },
      byCurrency,
      mismatches: [],
      countersFastForwarded: {},
    };

    return this.deps.repo.createJob(workspaceId, actorId, {
      sourceType: input.sourceType,
      dryRun: true,
      status: 'completed',
      sourceSummary: {
        tablePrefix: dataset.tablePrefix,
        fileName: input.fileName ?? null,
        uploadsZipName: input.uploadsZipName ?? null,
        tablesDetected: Object.keys(dataset.tables).map(t => `${dataset.tablePrefix}${t}`),
        totalSourceRows,
        alreadyMappedRows,
      },
      tables: tableSummaries,
      reconciliation: previewReconciliation,
      warnings,
      startedAt,
      completedAt: new Date(),
    });
  }

  /**
   * Executes full idempotent PerfexCRM migration with verbatim legacy numbers,
   * counter fast-forward, uploads extraction, and automated Financial Reconciliation Report.
   */
  prepareImport(workspaceId: string, actorId: string, source: PerfexMigrationInput) {
    return this.deps.repo.createJob(workspaceId, actorId, {
      sourceType: source.sourceType,
      dryRun: false,
      status: 'pending',
      sourceSummary: {
        tablePrefix: source.tablePrefix ?? 'tbl',
        fileName: source.fileName ?? null,
        uploadsZipName: source.uploadsZipName ?? null,
        tablesDetected: [],
        totalSourceRows: 0,
        alreadyMappedRows: 0,
      },
      tables: [],
      reconciliation: null,
      warnings: [],
    });
  }

  failImport(workspaceId: string, jobId: string, errorMessage: string, expectedStatus?: MigrationJobStatus) {
    return this.deps.repo.updateJob(workspaceId, jobId, { status: 'failed', errorMessage, completedAt: new Date() }, expectedStatus);
  }

  async runMigration(workspaceId: string, actorId: string, input: PerfexMigrationInput, jobId?: string): Promise<MigrationJobDto> {
    const job = jobId ? await this.deps.repo.getJob(workspaceId, jobId) : await this.prepareImport(workspaceId, actorId, input);
    if (!job || job.dryRun || job.createdById !== actorId) throw new Error('Import job does not match the authenticated request.');
    if (job.status === 'completed' || job.status === 'failed') return job;

    const importResult = this.deps.repo.withImportTransaction
      ? await this.deps.repo.withImportTransaction(workspaceId, async tx => {
          const lockedRepo = new DrizzleMigrationRepository(tx, true);
          const current = await lockedRepo.getJob(workspaceId, job.id);
          if (!current || current.createdById !== actorId || current.dryRun) throw new Error('Import job is unavailable.');
          if (current.status === 'completed' || current.status === 'failed') return { job: current, completedNow: false };
          try {
            return await tx.transaction(async savepoint => {
              const result = await this.forImportTransaction(savepoint).executeImport(workspaceId, actorId, input, current);
              if (result.status === 'failed') throw new RolledBackImport(result);
              return { job: result, completedNow: result.status === 'completed' };
            });
          } catch (error) {
            if (!(error instanceof RolledBackImport)) throw error;
            const failed = await lockedRepo.updateJob(workspaceId, job.id, {
              status: 'failed',
              sourceSummary: error.job.sourceSummary,
              warnings: error.job.warnings,
              errorMessage: error.message,
              startedAt: error.job.startedAt ? new Date(error.job.startedAt) : new Date(),
              completedAt: new Date(),
            });
            return { job: failed ?? error.job, completedNow: false };
          }
        })
      : { job: await this.executeImport(workspaceId, actorId, input, job), completedNow: true };
    if (!importResult) return (await this.deps.repo.getJob(workspaceId, job.id)) ?? job;
    const result = importResult.job;
    if (importResult.completedNow && result.status === 'completed' && result.reconciliation && this.deps.webhookDispatcher) {
      await this.deps.webhookDispatcher
        .emit(workspaceId, 'migration.completed', {
          jobId: result.id,
          sourceType: input.sourceType,
          parityPassed: result.reconciliation.parityPassed,
          totalDiscrepancyMinor: result.reconciliation.totalDiscrepancyMinor,
        })
        .catch(() => undefined);
    }
    return result;
  }

  private forImportTransaction(db: DbClient) {
    const { env } = this.deps;
    const pmStore = new DrizzlePmStore(db);
    const crmStore = new DrizzleCrmStore(db, pmStore, env.ENCRYPTION_KEY);
    const billingStore = new DrizzleBillingStore(db, crmStore, pmStore);
    return new PerfexMigrationService({
      env,
      repo: new DrizzleMigrationRepository(db, true),
      authStore: new DrizzleAuthStore(db),
      pmStore,
      crmStore,
      billingStore,
      paymentService: new PaymentService(new DrizzlePaymentRepository(db), billingStore, crmStore, env, new PaymentGatewayRegistry()),
      engagementStore: new DrizzleEngagementStore(db, billingStore, crmStore, pmStore),
      helpdeskStore: new DrizzleHelpdeskStore(db, env, crmStore, pmStore, billingStore),
      platformStore: this.deps.platformStore ? new DrizzlePlatformStore(db, env.ENCRYPTION_KEY) : undefined,
    });
  }

  private async executeImport(workspaceId: string, actorId: string, input: PerfexMigrationInput, job: MigrationJobDto): Promise<MigrationJobDto> {
    if (!(await this.deps.repo.claimImport(workspaceId, job.id))) {
      const current = await this.deps.repo.getJob(workspaceId, job.id);
      if (!current) throw new Error('Import job is unavailable.');
      if (current.status !== 'pending') return current;
      return (await this.failImport(workspaceId, job.id, 'Another Perfex import is running. Retry after it finishes.'))!;
    }
    let dataset: PerfexDataset;
    try {
      dataset = await this.loadDataset(input);
    } catch {
      return (await this.failImport(workspaceId, job.id, 'Unable to read the Perfex source. Verify the export or connection with a dry run.'))!;
    }
    const warnings = [...dataset.warnings];
    job.sourceSummary = {
      ...job.sourceSummary,
      tablePrefix: dataset.tablePrefix,
      tablesDetected: Object.keys(dataset.tables).map(t => `${dataset.tablePrefix}${t}`),
      totalSourceRows: Object.values(dataset.tables).reduce((sum, rows) => sum + rows.length, 0),
    };

    const stats = new Map<string, PerfexTableSummary>();
    const recordStat = (logical: string, detected: number, imported: number, skipped: number) => {
      stats.set(logical, {
        sourceTable: `${dataset.tablePrefix}${logical}`,
        detectedRows: detected,
        importedRows: imported,
        skippedRows: skipped,
      });
    };

    try {
      const { byId: currencyMap, defaultCurrency } = buildCurrencyMap(dataset);
      const getCur = (cid: string | number | null | undefined) => currencyMap.get(asStr(cid)) ?? defaultCurrency;

      // 1. Currencies
      const curRows = dataset.tables.currencies ?? [];
      let curImported = 0;
      let curSkipped = 0;
      for (const row of curRows) {
        const sid = asStr(row.id);
        const code = asStr(row.name, 'NGN').toUpperCase().trim() || 'NGN';
        if (await this.deps.repo.getMappedTargetId(workspaceId, 'currencies', sid)) {
          curSkipped += 1;
          continue;
        }
        const meta = CURRENCY_META[code];
        const saved = await this.deps.billingStore.upsertCurrency(workspaceId, {
          code,
          name: meta?.name ?? code,
          symbol: asStr(row.symbol, meta?.symbol ?? code),
          decimals: meta?.decimals ?? 2,
          exchangeRateMicros: 1_000_000,
          isBase: asNum(row.isdefault) === 1,
          isActive: true,
        });
        await this.deps.repo.saveIdMap(workspaceId, job.id, 'currencies', sid, 'workspace_currencies', saved.id);
        curImported += 1;
      }
      recordStat('currencies', curRows.length, curImported, curSkipped);

      // 2. Staff (tblstaff -> users)
      const staffRows = dataset.tables.staff ?? [];
      const staffMap = new Map<string, string>();
      const roles = await this.deps.authStore.listRoles(workspaceId);
      const adminRole = roles.find(r => r.key === 'admin') ?? roles[0];
      const memberRole = roles.find(r => r.key === 'member') ?? roles[0];
      let staffImported = 0;
      let staffSkipped = 0;
      for (const row of staffRows) {
        const sid = asStr(row.staffid ?? row.id);
        const existingMapped = await this.deps.repo.getMappedTargetId(workspaceId, 'staff', sid);
        if (existingMapped) {
          staffMap.set(sid, existingMapped);
          staffSkipped += 1;
          continue;
        }
        const email = asStr(row.email).trim().toLowerCase();
        if (!email) {
          staffSkipped += 1;
          continue;
        }
        const existingUser = await this.deps.authStore.getUserByEmail(email);
        if (existingUser) {
          staffMap.set(sid, existingUser.id);
          await this.deps.repo.saveIdMap(workspaceId, job.id, 'staff', sid, 'users', existingUser.id);
          staffSkipped += 1;
          continue;
        }
        if (memberRole) {
          const name = `${asStr(row.firstname)} ${asStr(row.lastname)}`.trim() || email;
          const user = await this.deps.authStore.createUser({
            workspaceId,
            roleId: asNum(row.admin) === 1 && adminRole ? adminRole.id : memberRole.id,
            email,
            passwordHash: await hashPassword(`PerfexMigrated#${randomUUID().slice(0, 8)}`),
            name,
            title: 'Imported Staff',
            status: asNum(row.active, 1) === 1 ? 'active' : 'deactivated',
          });
          staffMap.set(sid, user.id);
          await this.deps.repo.saveIdMap(workspaceId, job.id, 'staff', sid, 'users', user.id);
          staffImported += 1;
        }
      }
      recordStat('staff', staffRows.length, staffImported, staffSkipped);

      // 3. Custom Fields (tblcustomfields + tblcustomfieldsvalues)
      const cfRows = dataset.tables.customfields ?? [];
      const cfSlugById = new Map<string, string>();
      let cfImported = 0;
      let cfSkipped = 0;
      for (const row of cfRows) {
        const sid = asStr(row.id);
        const slug = asStr(row.slug, `perfex_cf_${sid}`);
        cfSlugById.set(sid, slug);
        if (await this.deps.repo.getMappedTargetId(workspaceId, 'customfields', sid)) {
          cfSkipped += 1;
          continue;
        }
        const rawEntity = asStr(row.fieldto, 'customers').toLowerCase();
        const entityType = rawEntity === 'leads' ? 'lead' : rawEntity === 'projects' ? 'project' : rawEntity === 'invoice' ? 'invoice' : 'customer';
        const rawType = asStr(row.type, 'text').toLowerCase();
        const fieldType: 'text' | 'number' | 'date' | 'select' | 'boolean' | 'url' =
          rawType === 'number'
            ? 'number'
            : rawType === 'date_picker' || rawType === 'date'
              ? 'date'
              : rawType === 'select'
                ? 'select'
                : rawType === 'checkbox'
                  ? 'boolean'
                  : 'text';
        const created = await this.deps.crmStore.createCustomField(workspaceId, {
          entityType,
          label: asStr(row.name, slug),
          key: slug,
          fieldType,
          options: [],
          isRequired: asNum(row.required) === 1,
        });
        await this.deps.repo.saveIdMap(workspaceId, job.id, 'customfields', sid, 'custom_field_definitions', created.id);
        cfImported += 1;
      }
      recordStat('customfields', cfRows.length, cfImported, cfSkipped);

      const customFieldValuesByEntity = new Map<string, Record<string, unknown>>();
      for (const valRow of dataset.tables.customfieldsvalues ?? []) {
        const key = `${asStr(valRow.fieldto).toLowerCase()}:${asStr(valRow.relid)}`;
        const slug = cfSlugById.get(asStr(valRow.fieldid)) ?? `cf_${asStr(valRow.fieldid)}`;
        const bag = customFieldValuesByEntity.get(key) ?? {};
        bag[slug] = asStr(valRow.value);
        customFieldValuesByEntity.set(key, bag);
      }

      // 4. Customers (tblclients -> customers)
      const clientRows = dataset.tables.clients ?? [];
      const customerMap = new Map<string, string>();
      let custImported = 0;
      let custSkipped = 0;
      for (const row of clientRows) {
        const sid = asStr(row.userid ?? row.id);
        const existing = await this.deps.repo.getMappedTargetId(workspaceId, 'clients', sid);
        if (existing) {
          customerMap.set(sid, existing);
          custSkipped += 1;
          continue;
        }
        const cur = getCur(row.default_currency);
        const cfBag = customFieldValuesByEntity.get(`customers:${sid}`) ?? {};
        const created = await this.deps.crmStore.createCustomer(workspaceId, actorId, {
          companyName: asStr(row.company, `Perfex Client #${sid}`),
          type: 'company',
          phone: asStr(row.phonenumber),
          website: asStr(row.website),
          taxId: asStr(row.vat),
          currency: cur,
          status: asNum(row.active, 1) === 1 ? 'active' : 'inactive',
          billingAddress: {
            street: asStr(row.address),
            city: asStr(row.city),
            state: asStr(row.state),
            country: asStr(row.country),
            postalCode: asStr(row.zip),
          },
          customFields: cfBag,
        });
        customerMap.set(sid, created.id);
        await this.deps.repo.saveIdMap(workspaceId, job.id, 'clients', sid, 'customers', created.id);
        custImported += 1;
      }
      recordStat('clients', clientRows.length, custImported, custSkipped);

      // 5. Contacts (tblcontacts -> contacts)
      const contactRows = dataset.tables.contacts ?? [];
      const contactMap = new Map<string, string>();
      let contactImported = 0;
      let contactSkipped = 0;
      for (const row of contactRows) {
        const sid = asStr(row.id);
        const existing = await this.deps.repo.getMappedTargetId(workspaceId, 'contacts', sid);
        if (existing) {
          contactMap.set(sid, existing);
          contactSkipped += 1;
          continue;
        }
        const customerId = customerMap.get(asStr(row.userid));
        if (!customerId) {
          contactSkipped += 1;
          continue;
        }
        const created = await this.deps.crmStore.createContact(workspaceId, customerId, {
          firstName: asStr(row.firstname, 'Contact'),
          lastName: asStr(row.lastname),
          email: asStr(row.email),
          phone: asStr(row.phonenumber),
          whatsappPhone: asStr(row.phonenumber),
          title: asStr(row.title),
          isPrimary: asNum(row.is_primary) === 1,
          portalEnabled: asNum(row.active, 1) === 1,
          portalPermissions: { projects: true, invoices: true, estimates: true, proposals: true, contracts: true, tickets: true },
          emailOptIn: true,
          whatsappOptIn: true,
        });
        if (created) {
          contactMap.set(sid, created.id);
          await this.deps.repo.saveIdMap(workspaceId, job.id, 'contacts', sid, 'contacts', created.id);
          contactImported += 1;
        }
      }
      recordStat('contacts', contactRows.length, contactImported, contactSkipped);

      // 6. Leads Pipeline (tblleads_status, tblleads_sources, tblleads)
      const pipeline = await this.deps.crmStore.getPipelineBootstrap(workspaceId);
      const stageMap = new Map<string, string>();
      for (const row of dataset.tables.leads_status ?? []) {
        const sid = asStr(row.id);
        const existing = await this.deps.repo.getMappedTargetId(workspaceId, 'leads_status', sid);
        if (existing) {
          stageMap.set(sid, existing);
          continue;
        }
        const name = asStr(row.name, `Stage ${sid}`);
        const match = pipeline.stages.find(s => s.pipelineId === pipeline.pipeline.id && s.name.toLowerCase() === name.toLowerCase());
        if (match) {
          stageMap.set(sid, match.id);
          await this.deps.repo.saveIdMap(workspaceId, job.id, 'leads_status', sid, 'lead_stages', match.id);
        } else {
          const st = await this.deps.crmStore.createLeadStage(workspaceId, {
            pipelineId: pipeline.pipeline.id,
            name,
            color: asStr(row.color, '#4b5bd6'),
            probability: 25,
            isWon: false,
            isLost: false,
          });
          stageMap.set(sid, st.id);
          await this.deps.repo.saveIdMap(workspaceId, job.id, 'leads_status', sid, 'lead_stages', st.id);
        }
      }
      const fallbackStageId = pipeline.stages.find(s => s.pipelineId === pipeline.pipeline.id && !s.isWon && !s.isLost)?.id ?? '';

      const leadRows = dataset.tables.leads ?? [];
      let leadImported = 0;
      let leadSkipped = 0;
      for (const row of leadRows) {
        const sid = asStr(row.id);
        if (await this.deps.repo.getMappedTargetId(workspaceId, 'leads', sid)) {
          leadSkipped += 1;
          continue;
        }
        const stageId = stageMap.get(asStr(row.status)) ?? fallbackStageId;
        if (!stageId) {
          leadSkipped += 1;
          continue;
        }
        const created = await this.deps.crmStore.createLead(workspaceId, actorId, {
          stageId,
          name: asStr(row.name, `Perfex Lead #${sid}`),
          company: asStr(row.company),
          email: asStr(row.email),
          phone: asStr(row.phonenumber),
          whatsappPhone: asStr(row.phonenumber),
          valueMinor: perfexMinor(row.lead_value, defaultCurrency),
          currency: defaultCurrency,
          assignedToId: staffMap.get(asStr(row.assigned)) ?? actorId,
          notes: asStr(row.description),
          customFields: {},
        });
        if (created) {
          await this.deps.repo.saveIdMap(workspaceId, job.id, 'leads', sid, 'leads', created.id);
          leadImported += 1;
        }
      }
      recordStat('leads', leadRows.length, leadImported, leadSkipped);

      // 7. Projects (tblprojects -> projects)
      const projectRows = dataset.tables.projects ?? [];
      const projectMap = new Map<string, string>();
      let projImported = 0;
      let projSkipped = 0;
      for (const row of projectRows) {
        const sid = asStr(row.id);
        const existing = await this.deps.repo.getMappedTargetId(workspaceId, 'projects', sid);
        if (existing) {
          projectMap.set(sid, existing);
          projSkipped += 1;
          continue;
        }
        const customerId = customerMap.get(asStr(row.clientid)) ?? null;
        const rawBill = asNum(row.billing_type, 1);
        const billingType = rawBill === 1 ? 'fixed_rate' : rawBill === 2 ? 'project_hours' : rawBill === 3 ? 'task_hours' : 'non_billable';
        const rawStatus = asNum(row.status, 2);
        const status = rawStatus === 4 ? 'complete' : rawStatus === 3 ? 'paused' : 'active';
        const projName = asStr(row.name, `Perfex Project #${sid}`);
        const projKey =
          projName
            .replace(/[^a-zA-Z0-9]/g, '')
            .toUpperCase()
            .slice(0, 4) || `P${sid}`;
        const created = await this.deps.pmStore.createProject(workspaceId, actorId, {
          name: projName,
          key: projKey,
          description: asStr(row.description),
          icon: 'folder-kanban',
          color: 'indigo',
          customerId,
          billingType,
          fixedRateMinor: asNum(row.project_cost) > 0 ? perfexMinor(row.project_cost, defaultCurrency) : null,
          hourlyRateMinor: asNum(row.project_rate_per_hour) > 0 ? perfexMinor(row.project_rate_per_hour, defaultCurrency) : null,
          status,
          startDate: row.start_date ? isoDateOnly(row.start_date) : null,
          dueDate: row.deadline ? isoDateOnly(row.deadline) : null,
          isPrivate: false,
        });
        projectMap.set(sid, created.id);
        await this.deps.repo.saveIdMap(workspaceId, job.id, 'projects', sid, 'projects', created.id);
        projImported += 1;
      }
      recordStat('projects', projectRows.length, projImported, projSkipped);

      // 8. Tasks (tbltasks -> tasks)
      const taskRows = dataset.tables.tasks ?? [];
      const taskMap = new Map<string, string>();
      const taskProjectMap = new Map<string, string>();
      let taskImported = 0;
      let taskSkipped = 0;
      for (const row of taskRows) {
        const sid = asStr(row.id);
        const existing = await this.deps.repo.getMappedTargetId(workspaceId, 'tasks', sid);
        if (existing) {
          taskMap.set(sid, existing);
          const pid = asStr(row.rel_type) === 'project' ? projectMap.get(asStr(row.rel_id)) : undefined;
          if (pid) taskProjectMap.set(sid, pid);
          taskSkipped += 1;
          continue;
        }
        let projectId = asStr(row.rel_type) === 'project' ? projectMap.get(asStr(row.rel_id)) : undefined;
        if (!projectId) {
          // Attach orphan Perfex tasks to first imported project if available
          projectId = [...projectMap.values()][0];
        }
        if (!projectId) {
          taskSkipped += 1;
          continue;
        }
        const rawStatus = asNum(row.status, 1);
        const status = rawStatus === 5 ? 'done' : rawStatus === 4 ? 'progress' : rawStatus === 3 ? 'review' : 'todo';
        const rawPrio = asNum(row.priority, 2);
        const priority = rawPrio >= 4 ? 'urgent' : rawPrio === 3 ? 'high' : rawPrio === 2 ? 'medium' : 'low';
        const created = await this.deps.pmStore.createTask(workspaceId, actorId, {
          projectId,
          title: asStr(row.name, `Perfex Task #${sid}`),
          description: asStr(row.description),
          status,
          priority,
          startDate: row.startdate ? isoDateOnly(row.startdate) : null,
          dueDate: row.duedate ? isoDateOnly(row.duedate) : null,
          labels: ['perfex-import'],
        });
        if (created) {
          taskMap.set(sid, created.id);
          taskProjectMap.set(sid, projectId);
          await this.deps.repo.saveIdMap(workspaceId, job.id, 'tasks', sid, 'tasks', created.id);
          taskImported += 1;
        }
      }
      recordStat('tasks', taskRows.length, taskImported, taskSkipped);

      // 9. Task Timers (tbltaskstimers -> time_entries)
      const timerRows = dataset.tables.taskstimers ?? [];
      let timerImported = 0;
      let timerSkipped = 0;
      for (const row of timerRows) {
        const sid = asStr(row.id);
        if (await this.deps.repo.getMappedTargetId(workspaceId, 'taskstimers', sid)) {
          timerSkipped += 1;
          continue;
        }
        const perfexTaskId = asStr(row.task_id);
        const taskId = taskMap.get(perfexTaskId) ?? null;
        const projectId = taskProjectMap.get(perfexTaskId) ?? [...projectMap.values()][0];
        if (!projectId) {
          timerSkipped += 1;
          continue;
        }
        const startSec = asNum(row.start_time);
        const endSec = asNum(row.end_time, startSec + 3600);
        const durationMinutes = Math.max(1, Math.round((endSec - startSec) / 60));
        const startedIso = startSec > 0 ? new Date(startSec * 1000).toISOString() : new Date().toISOString();
        const endedIso = endSec > 0 ? new Date(endSec * 1000).toISOString() : new Date(Date.parse(startedIso) + durationMinutes * 60_000).toISOString();
        const created = await this.deps.crmStore.createManualTimeEntry(workspaceId, staffMap.get(asStr(row.staff_id)) ?? actorId, {
          projectId,
          taskId,
          description: asStr(row.note, `Migrated timer #${sid}`),
          durationMinutes,
          startedAt: startedIso,
          endedAt: endedIso,
          isBillable: true,
          hourlyRateMinor: perfexMinor(row.hourly_rate, defaultCurrency),
          currency: defaultCurrency,
        });
        if (created) {
          await this.deps.repo.saveIdMap(workspaceId, job.id, 'taskstimers', sid, 'time_entries', created.id);
          timerImported += 1;
        }
      }
      recordStat('taskstimers', timerRows.length, timerImported, timerSkipped);

      // 10. Expense Categories & Expenses (tblexpenses_categories, tblexpenses)
      const expCatRows = dataset.tables.expenses_categories ?? [];
      const expCatMap = new Map<string, string>();
      for (const row of expCatRows) {
        const sid = asStr(row.id);
        const existing = await this.deps.repo.getMappedTargetId(workspaceId, 'expenses_categories', sid);
        if (existing) {
          expCatMap.set(sid, existing);
          continue;
        }
        const created = await this.deps.crmStore.createExpenseCategory(workspaceId, {
          name: asStr(row.name, `Category #${sid}`),
          color: '#6366f1',
        });
        expCatMap.set(sid, created.id);
        await this.deps.repo.saveIdMap(workspaceId, job.id, 'expenses_categories', sid, 'expense_categories', created.id);
      }

      const expenseRows = dataset.tables.expenses ?? [];
      let expImported = 0;
      let expSkipped = 0;
      for (const row of expenseRows) {
        const sid = asStr(row.id);
        if (await this.deps.repo.getMappedTargetId(workspaceId, 'expenses', sid)) {
          expSkipped += 1;
          continue;
        }
        const cur = getCur(row.currency);
        const created = await this.deps.crmStore.createExpense(workspaceId, actorId, {
          categoryId: expCatMap.get(asStr(row.category)) ?? null,
          customerId: customerMap.get(asStr(row.clientid)) ?? null,
          projectId: projectMap.get(asStr(row.project_id)) ?? null,
          title: asStr(row.expense_name, `Perfex Expense #${sid}`),
          amountMinor: perfexMinor(row.amount, cur),
          currency: cur,
          expenseDate: isoDateOnly(row.date),
          paymentMode: 'bank_transfer',
          reference: `PFX-EXP-${sid}`,
          historicalImport: true,
          status: 'approved',
          isBillable: asNum(row.billable) === 1,
          notes: asStr(row.note),
        });
        await this.deps.repo.saveIdMap(workspaceId, job.id, 'expenses', sid, 'expenses', created.id);
        expImported += 1;
      }
      recordStat('expenses', expenseRows.length, expImported, expSkipped);

      // 11. Build Tax Rate lookup from tblitem_tax
      const itemTaxRows = dataset.tables.item_tax ?? [];
      const existingTaxes = await this.deps.billingStore.listTaxRates(workspaceId);
      const taxById = new Map<string, TaxRateDto>(existingTaxes.map(t => [t.id, t]));
      const taxRateKeyToId = new Map<string, string>();
      const usedTaxCodes = new Set<string>();
      for (const t of existingTaxes) {
        taxRateKeyToId.set(`${t.name.toLowerCase()}:${t.rateBps}`, t.id);
        taxRateKeyToId.set(`${t.code.toLowerCase()}:${t.rateBps}`, t.id);
        usedTaxCodes.add(t.code.toUpperCase());
      }
      const taxesByItemId = new Map<string, string[]>();

      for (const row of itemTaxRows) {
        const rawName = asStr(row.taxname, 'TAX').split('|')[0]!.trim() || 'TAX';
        const rateBps = Math.round(asNum(row.taxrate) * 100);
        const key = `${rawName.toLowerCase()}:${rateBps}`;
        const baseCode =
          rawName
            .replace(/[^a-zA-Z0-9]/g, '')
            .toUpperCase()
            .slice(0, 12) || 'TAX';
        let taxId = taxRateKeyToId.get(key) ?? taxRateKeyToId.get(`${baseCode.toLowerCase()}:${rateBps}`);
        if (!taxId && rateBps > 0) {
          let code = baseCode;
          if (usedTaxCodes.has(code)) {
            const rateSuffix = String(rateBps / 100)
              .replace(/\.0+$/, '')
              .replace('.', '_');
            code = `${baseCode.slice(0, Math.max(1, 11 - rateSuffix.length))}_${rateSuffix}`;
            let n = 2;
            while (usedTaxCodes.has(code)) {
              code = `${baseCode.slice(0, 8)}_${n++}`;
            }
          }
          const created = await this.deps.billingStore.createTaxRate(workspaceId, {
            name: rawName,
            code,
            rateBps,
            taxType: 'standard',
            isDefault: false,
            isActive: true,
            description: 'Imported from PerfexCRM',
          });
          taxId = created.id;
          taxById.set(taxId, created);
          usedTaxCodes.add(code.toUpperCase());
          taxRateKeyToId.set(key, taxId);
          taxRateKeyToId.set(`${code.toLowerCase()}:${rateBps}`, taxId);
        }
        if (taxId) {
          const itemId = asStr(row.itemid);
          const arr = taxesByItemId.get(itemId) ?? [];
          if (!arr.includes(taxId)) arr.push(taxId);
          taxesByItemId.set(itemId, arr);
        }
      }
      recordStat('item_tax', itemTaxRows.length, itemTaxRows.length, 0);

      // Group tblitemable by rel_type:rel_id
      const itemableRows = dataset.tables.itemable ?? [];
      const itemsByRel = new Map<string, PerfexRow[]>();
      for (const row of itemableRows) {
        const key = `${asStr(row.rel_type).toLowerCase()}:${asStr(row.rel_id)}`;
        const arr = itemsByRel.get(key) ?? [];
        arr.push(row);
        itemsByRel.set(key, arr);
      }
      recordStat('itemable', itemableRows.length, itemableRows.length, 0);

      const buildLineItems = (relType: string, relId: string, cur: string, fallbackTotalMinor: number, fallbackLabel: string) => {
        const rows = (itemsByRel.get(`${relType}:${relId}`) ?? []).sort((a, b) => asNum(a.item_order) - asNum(b.item_order));
        if (rows.length === 0) {
          return [
            {
              name: fallbackLabel,
              description: '',
              quantity: 1,
              unit: 'unit',
              unitPriceMinor: fallbackTotalMinor,
              discountBps: 0,
              taxRateIds: [] as string[],
              isOptional: false,
              isSelected: true,
            },
          ];
        }
        return rows.map(it => ({
          name: asStr(it.description, fallbackLabel),
          description: asStr(it.long_description),
          quantity: Math.max(0.01, asNum(it.qty, 1)),
          unit: asStr(it.unit, 'unit') || 'unit',
          unitPriceMinor: perfexMinor(it.rate, cur),
          discountBps: 0,
          taxRateIds: taxesByItemId.get(asStr(it.id)) ?? [],
          isOptional: asNum(it.is_optional, 0) === 1,
          isSelected: it.is_selected === undefined || it.is_selected === null ? true : asNum(it.is_selected, 1) === 1,
        }));
      };

      const reconcileAdjustmentForPerfexTotal = (params: {
        items: ReturnType<typeof buildLineItems>;
        discountType: 'none' | 'fixed';
        discountValue: number;
        discountTiming: 'before_tax' | 'after_tax';
        adjustmentMinor: number;
        srcTotalMinor: number;
      }): { effectiveAdjustmentMinor: number; deltaMinor: number } => {
        const computed = computeDocumentTotals({
          items: params.items.map(it => ({
            quantity: it.quantity,
            unitPriceMinor: it.unitPriceMinor,
            discountBps: it.discountBps,
            isSelected: it.isSelected,
            taxes: it.taxRateIds
              .map(id => taxById.get(id))
              .filter((t): t is TaxRateDto => Boolean(t))
              .map(t => ({
                id: t.id,
                name: t.name,
                rateBps: t.rateBps,
                isCompound: t.taxType === 'compound',
                isWithholding: t.taxType === 'withholding',
              })),
          })),
          discountType: params.discountType,
          discountValue: params.discountValue,
          discountTiming: params.discountTiming,
          adjustmentMinor: params.adjustmentMinor,
        });
        const deltaMinor = params.srcTotalMinor - computed.totalMinor;
        return {
          effectiveAdjustmentMinor: params.adjustmentMinor + deltaMinor,
          deltaMinor,
        };
      };

      const maxSeqByType: Partial<Record<DocumentType, number>> = {};
      const trackSeq = (docType: DocumentType, seq: number) => {
        if (Number.isFinite(seq) && seq > 0 && seq < 999_999_999) {
          maxSeqByType[docType] = Math.max(maxSeqByType[docType] ?? 0, Math.trunc(seq));
        }
      };

      // 12. Invoices (tblinvoices -> invoices) with verbatim legacy numbers
      const invoiceRows = dataset.tables.invoices ?? [];
      const invoiceMap = new Map<string, string>();
      const importedInvoiceNumbersByPerfexId = new Map<string, string>();
      let invImported = 0;
      let invSkipped = 0;
      for (const row of invoiceRows) {
        const sid = asStr(row.id);
        const seqNum = asNum(row.number, asNum(row.id));
        const isDraftSentinel = seqNum >= 999_999_999;
        if (!isDraftSentinel) {
          trackSeq('invoice', seqNum);
        }
        const legacyNumber = isDraftSentinel ? `${asStr(row.prefix, 'INV-')}DRAFT-${sid}` : formatLegacyDocNumber(asStr(row.prefix, 'INV-'), seqNum);
        importedInvoiceNumbersByPerfexId.set(sid, legacyNumber);

        const cur = getCur(row.currency);
        const srcTotalMinor = perfexMinor(row.total, cur);
        const discountMinor = perfexMinor(row.discount_total, cur);
        const discountType: 'none' | 'fixed' = discountMinor > 0 ? 'fixed' : 'none';
        const discountTiming: 'before_tax' | 'after_tax' = asStr(row.discount_type).toLowerCase() === 'after_tax' ? 'after_tax' : 'before_tax';
        const adjustmentMinor = perfexMinor(row.adjustment, cur);
        const items = buildLineItems('invoice', sid, cur, srcTotalMinor, `Perfex Invoice ${legacyNumber}`);
        const { effectiveAdjustmentMinor, deltaMinor } = reconcileAdjustmentForPerfexTotal({
          items,
          discountType,
          discountValue: discountMinor,
          discountTiming,
          adjustmentMinor,
          srcTotalMinor,
        });

        const existing = await this.deps.repo.getMappedTargetId(workspaceId, 'invoices', sid);
        if (existing) {
          const existingInv = await this.deps.billingStore.getInvoice(workspaceId, existing);
          if (existingInv && existingInv.status !== 'void' && existingInv.totalMinor !== srcTotalMinor) {
            await this.deps.billingStore.updateInvoice(workspaceId, existingInv.id, {
              discountType,
              discountValue: discountMinor,
              discountTiming,
              adjustmentMinor: effectiveAdjustmentMinor,
              items,
            });
          }
          invoiceMap.set(sid, existing);
          invSkipped += 1;
          continue;
        }
        const customerId = customerMap.get(asStr(row.clientid));
        if (!customerId) {
          warnings.push(`Skipped Perfex invoice #${sid}: client #${asStr(row.clientid)} not found.`);
          invSkipped += 1;
          continue;
        }
        if (Math.abs(deltaMinor) > 5) {
          warnings.push(
            `Adjusted Perfex invoice ${legacyNumber} by ${formatMoney(deltaMinor, cur)} to preserve exact legacy Perfex total (${formatMoney(srcTotalMinor, cur)}).`,
          );
        }

        const created = await this.deps.billingStore.createInvoice(workspaceId, actorId, {
          customerId,
          projectId: projectMap.get(asStr(row.project_id)) ?? null,
          issueDate: isoDateOnly(row.date),
          dueDate: isoDateOnly(row.duedate, isoDateOnly(row.date)),
          currency: cur,
          discountType,
          discountValue: discountMinor,
          discountTiming,
          adjustmentMinor: effectiveAdjustmentMinor,
          notes: asStr(row.clientnote),
          terms: asStr(row.terms),
          items,
          status: asNum(row.status) === 6 ? 'draft' : 'sent',
          documentNumberOverride: legacyNumber,
          legacyPerfexId: asNum(row.id),
        });

        if (asNum(row.status) === 5) {
          await this.deps.billingStore.voidInvoice(workspaceId, created.id, actorId);
        }

        invoiceMap.set(sid, created.id);
        await this.deps.repo.saveIdMap(workspaceId, job.id, 'invoices', sid, 'invoices', created.id);
        invImported += 1;
      }
      recordStat('invoices', invoiceRows.length, invImported, invSkipped);

      // 13. Estimates (tblestimates -> estimates)
      const estimateRows = dataset.tables.estimates ?? [];
      let estImported = 0;
      let estSkipped = 0;
      for (const row of estimateRows) {
        const sid = asStr(row.id);
        const seqNum = asNum(row.number, asNum(row.id));
        const isDraftSentinel = seqNum >= 999_999_999;
        if (!isDraftSentinel) {
          trackSeq('estimate', seqNum);
        }
        const legacyNumber = isDraftSentinel ? `${asStr(row.prefix, 'EST-')}DRAFT-${sid}` : formatLegacyDocNumber(asStr(row.prefix, 'EST-'), seqNum);
        if (await this.deps.repo.getMappedTargetId(workspaceId, 'estimates', sid)) {
          estSkipped += 1;
          continue;
        }
        const customerId = customerMap.get(asStr(row.clientid));
        if (!customerId) {
          estSkipped += 1;
          continue;
        }
        const cur = getCur(row.currency);
        const srcTotalMinor = perfexMinor(row.total, cur);
        const discountMinor = perfexMinor(row.discount_total, cur);
        const discountType: 'none' | 'fixed' = discountMinor > 0 ? 'fixed' : 'none';
        const discountTiming: 'before_tax' | 'after_tax' = asStr(row.discount_type).toLowerCase() === 'after_tax' ? 'after_tax' : 'before_tax';
        const adjustmentMinor = perfexMinor(row.adjustment, cur);
        const items = buildLineItems('estimate', sid, cur, srcTotalMinor, `Perfex Estimate ${legacyNumber}`);
        const { effectiveAdjustmentMinor } = reconcileAdjustmentForPerfexTotal({
          items,
          discountType,
          discountValue: discountMinor,
          discountTiming,
          adjustmentMinor,
          srcTotalMinor,
        });
        const created = await this.deps.billingStore.createEstimate(workspaceId, actorId, {
          customerId,
          projectId: projectMap.get(asStr(row.project_id)) ?? null,
          issueDate: isoDateOnly(row.date),
          expiryDate: isoDateOnly(row.expirydate, isoDateOnly(row.date)),
          currency: cur,
          discountType,
          discountValue: discountMinor,
          discountTiming,
          adjustmentMinor: effectiveAdjustmentMinor,
          notes: asStr(row.clientnote),
          items,
          status: asNum(row.status) === 1 ? 'draft' : 'sent',
          documentNumberOverride: legacyNumber,
          legacyPerfexId: asNum(row.id),
        });
        await this.deps.repo.saveIdMap(workspaceId, job.id, 'estimates', sid, 'estimates', created.id);
        estImported += 1;
      }
      recordStat('estimates', estimateRows.length, estImported, estSkipped);

      // 14. Proposals (tblproposals -> proposals)
      const proposalRows = dataset.tables.proposals ?? [];
      let propImported = 0;
      let propSkipped = 0;
      for (const row of proposalRows) {
        const sid = asStr(row.id);
        trackSeq('proposal', asNum(row.id));
        if (await this.deps.repo.getMappedTargetId(workspaceId, 'proposals', sid)) {
          propSkipped += 1;
          continue;
        }
        const cur = getCur(row.currency);
        const customerId = (asStr(row.rel_type) === 'customer' ? customerMap.get(asStr(row.rel_id)) : undefined) ?? [...customerMap.values()][0];
        if (!customerId) {
          propSkipped += 1;
          continue;
        }
        const srcTotalMinor = perfexMinor(row.total, cur);
        const items = buildLineItems('proposal', sid, cur, srcTotalMinor, asStr(row.subject, `Perfex Proposal #${sid}`));
        const created = await this.deps.engagementStore.createProposal(workspaceId, actorId, {
          title: asStr(row.subject, `Perfex Proposal #${sid}`),
          customerId,
          issueDate: isoDateOnly(row.date),
          expiryDate: isoDateOnly(row.open_till, isoDateOnly(row.date)),
          currency: cur,
          blocks: [
            {
              id: randomUUID(),
              type: 'rich_text',
              heading: 'Proposal Scope',
              html: asStr(row.content, '<p>Imported from PerfexCRM</p>'),
            },
            {
              id: randomUUID(),
              type: 'pricing_table',
              heading: 'Pricing',
              description: '',
              allowQuantityEdit: false,
              items: items.map(it => ({
                id: randomUUID(),
                name: it.name,
                description: it.description,
                quantity: it.quantity,
                unit: it.unit,
                unitPriceMinor: it.unitPriceMinor,
                discountBps: 0,
                isOptional: false,
                isSelected: true,
                minQuantity: 1,
                maxQuantity: 100,
                allowQuantityChange: false,
                taxRateIds: it.taxRateIds,
              })),
            },
          ],
        });
        await this.deps.repo.saveIdMap(workspaceId, job.id, 'proposals', sid, 'proposals', created.id);
        propImported += 1;
      }
      recordStat('proposals', proposalRows.length, propImported, propSkipped);

      // 15. Credit Notes (tblcreditnotes -> credit_notes)
      const cnRows = dataset.tables.creditnotes ?? [];
      const creditNoteMap = new Map<string, string>();
      let cnImported = 0;
      let cnSkipped = 0;
      for (const row of cnRows) {
        const sid = asStr(row.id);
        const seqNum = asNum(row.number, asNum(row.id));
        trackSeq('credit_note', seqNum);
        const legacyNumber = formatLegacyDocNumber(asStr(row.prefix, 'CN-'), seqNum);
        const existing = await this.deps.repo.getMappedTargetId(workspaceId, 'creditnotes', sid);
        if (existing) {
          creditNoteMap.set(sid, existing);
          cnSkipped += 1;
          continue;
        }
        const customerId = customerMap.get(asStr(row.clientid));
        if (!customerId) {
          cnSkipped += 1;
          continue;
        }
        const cur = getCur(row.currency);
        const srcTotalMinor = perfexMinor(row.total, cur);
        const discountMinor = perfexMinor(row.discount_total, cur);
        const discountType: 'none' | 'fixed' = discountMinor > 0 ? 'fixed' : 'none';
        const discountTiming: 'before_tax' | 'after_tax' = asStr(row.discount_type).toLowerCase() === 'after_tax' ? 'after_tax' : 'before_tax';
        const adjustmentMinor = perfexMinor(row.adjustment, cur);
        const items = buildLineItems('credit_note', sid, cur, srcTotalMinor, `Perfex Credit Note ${legacyNumber}`);
        const { effectiveAdjustmentMinor } = reconcileAdjustmentForPerfexTotal({
          items,
          discountType,
          discountValue: discountMinor,
          discountTiming,
          adjustmentMinor,
          srcTotalMinor,
        });
        const created = await this.deps.billingStore.createCreditNote(workspaceId, actorId, {
          customerId,
          issueDate: isoDateOnly(row.date),
          currency: cur,
          discountType,
          discountValue: discountMinor,
          discountTiming,
          adjustmentMinor: effectiveAdjustmentMinor,
          notes: asStr(row.clientnote),
          items,
          status: 'open',
          documentNumberOverride: legacyNumber,
          legacyPerfexId: asNum(row.id),
        });
        creditNoteMap.set(sid, created.id);
        await this.deps.repo.saveIdMap(workspaceId, job.id, 'creditnotes', sid, 'credit_notes', created.id);
        cnImported += 1;
      }
      recordStat('creditnotes', cnRows.length, cnImported, cnSkipped);

      // 16. Credit Allocations (tblcredits -> credit_allocations)
      const creditAllocRows = dataset.tables.credits ?? [];
      let allocImported = 0;
      let allocSkipped = 0;
      for (const row of creditAllocRows) {
        const sid = asStr(row.id);
        if (await this.deps.repo.getMappedTargetId(workspaceId, 'credits', sid)) {
          allocSkipped += 1;
          continue;
        }
        const cnId = creditNoteMap.get(asStr(row.credit_id));
        const invId = invoiceMap.get(asStr(row.invoice_id));
        if (!cnId || !invId) {
          allocSkipped += 1;
          continue;
        }
        const inv = await this.deps.billingStore.getInvoice(workspaceId, invId);
        if (!inv) {
          allocSkipped += 1;
          continue;
        }
        const amtMinor = perfexMinor(row.amount, inv.currency);
        if (amtMinor > 0) {
          await this.deps.billingStore.applyCreditNoteToInvoice(workspaceId, cnId, actorId, {
            invoiceId: invId,
            amountMinor: amtMinor,
            notes: `Migrated Perfex credit allocation #${sid}`,
            historicalImport: true,
          });
          await this.deps.repo.saveIdMap(workspaceId, job.id, 'credits', sid, 'credit_allocations', `${cnId}:${invId}`);
          allocImported += 1;
        }
      }
      recordStat('credits', creditAllocRows.length, allocImported, allocSkipped);

      // 17. Payments (tblinvoicepaymentrecords -> payments)
      const paymentRows = dataset.tables.invoicepaymentrecords ?? [];
      let payImported = 0;
      let paySkipped = 0;
      for (const row of paymentRows) {
        const sid = asStr(row.id);
        if (await this.deps.repo.getMappedTargetId(workspaceId, 'invoicepaymentrecords', sid)) {
          paySkipped += 1;
          continue;
        }
        const invId = invoiceMap.get(asStr(row.invoiceid));
        if (!invId) {
          warnings.push(`Skipped Perfex payment #${sid}: invoice #${asStr(row.invoiceid)} not mapped.`);
          paySkipped += 1;
          continue;
        }
        const inv = await this.deps.billingStore.getInvoice(workspaceId, invId);
        if (!inv) {
          paySkipped += 1;
          continue;
        }
        const amtMinor = perfexMinor(row.amount, inv.currency);
        if (amtMinor <= 0) {
          paySkipped += 1;
          continue;
        }
        const rawMode = `${asStr(row.paymentmode)} ${asStr(row.paymentmethod)}`.toLowerCase();
        const methodType = rawMode.includes('cash') ? 'cash' : rawMode.includes('cheque') || rawMode.includes('check') ? 'cheque' : 'bank_transfer';
        const res = await this.deps.paymentService.recordManualPayment(
          workspaceId,
          actorId,
          {
            invoiceId: invId,
            amountMinor: amtMinor,
            method: methodType,
            paymentDate: isoDateOnly(row.date),
            reference: asStr(row.transactionid, `PFX-PAY-${sid}`),
            notes: asStr(row.note, 'Migrated from PerfexCRM'),
            skipPdfRegeneration: true,
            historicalImportId: sid,
          },
          this.deps.env.APP_URL,
        );
        await this.deps.repo.saveIdMap(workspaceId, job.id, 'invoicepaymentrecords', sid, 'payments', res.payment.id);
        payImported += 1;
      }
      recordStat('invoicepaymentrecords', paymentRows.length, payImported, paySkipped);

      // 18. Contracts (tblcontracts -> contracts)
      const contractRows = dataset.tables.contracts ?? [];
      let contractImported = 0;
      let contractSkipped = 0;
      for (const row of contractRows) {
        const sid = asStr(row.id);
        trackSeq('contract', asNum(row.id));
        if (await this.deps.repo.getMappedTargetId(workspaceId, 'contracts', sid)) {
          contractSkipped += 1;
          continue;
        }
        const customerId = customerMap.get(asStr(row.client));
        if (!customerId) {
          contractSkipped += 1;
          continue;
        }
        const created = await this.deps.engagementStore.createContract(workspaceId, actorId, {
          customerId,
          title: asStr(row.subject, `Perfex Contract #${sid}`),
          bodyHtml: asStr(row.content, `<p>${asStr(row.description, 'Migrated contract')}</p>`),
          startDate: isoDateOnly(row.datestart),
          endDate: row.dateend ? isoDateOnly(row.dateend) : null,
          valueMinor: perfexMinor(row.contract_value, defaultCurrency),
          currency: defaultCurrency,
        });
        await this.deps.repo.saveIdMap(workspaceId, job.id, 'contracts', sid, 'contracts', created.id);
        contractImported += 1;
      }
      recordStat('contracts', contractRows.length, contractImported, contractSkipped);

      // 19. Tickets & Departments (tbldepartments, tbltickets, tblticket_replies)
      const deptRows = dataset.tables.departments ?? [];
      const deptMap = new Map<string, string>();
      for (const row of deptRows) {
        const sid = asStr(row.departmentid ?? row.id);
        const existing = await this.deps.repo.getMappedTargetId(workspaceId, 'departments', sid);
        if (existing) {
          deptMap.set(sid, existing);
          continue;
        }
        const created = await this.deps.helpdeskStore.createDepartment(workspaceId, {
          name: asStr(row.name, `Department #${sid}`),
          email: asStr(row.email),
          description: 'Migrated from PerfexCRM',
          slaFirstResponseMinutes: 240,
          slaResolutionMinutes: 2880,
          isDefault: false,
          isActive: true,
        });
        deptMap.set(sid, created.id);
        await this.deps.repo.saveIdMap(workspaceId, job.id, 'departments', sid, 'ticket_departments', created.id);
      }

      const ticketRows = dataset.tables.tickets ?? [];
      const ticketMap = new Map<string, string>();
      let ticketImported = 0;
      let ticketSkipped = 0;
      for (const row of ticketRows) {
        const sid = asStr(row.ticketid ?? row.id);
        const existing = await this.deps.repo.getMappedTargetId(workspaceId, 'tickets', sid);
        if (existing) {
          ticketMap.set(sid, existing);
          ticketSkipped += 1;
          continue;
        }
        const customerId = customerMap.get(asStr(row.userid));
        if (!customerId) {
          ticketSkipped += 1;
          continue;
        }
        const rawPrio = asNum(row.priority, 2);
        const priority = rawPrio >= 4 ? 'urgent' : rawPrio === 3 ? 'high' : rawPrio === 1 ? 'low' : 'medium';
        const created = await this.deps.helpdeskStore.createTicket({
          workspaceId,
          customerId,
          contactId: contactMap.get(asStr(row.contactid)) ?? null,
          projectId: projectMap.get(asStr(row.project_id)) ?? null,
          departmentId: deptMap.get(asStr(row.department)) ?? null,
          subject: asStr(row.subject, `Perfex Ticket #${sid}`),
          description: asStr(row.message, 'Migrated ticket'),
          priority,
        });
        ticketMap.set(sid, created.id);
        await this.deps.repo.saveIdMap(workspaceId, job.id, 'tickets', sid, 'portal_tickets', created.id);
        ticketImported += 1;
      }
      recordStat('tickets', ticketRows.length, ticketImported, ticketSkipped);

      const replyRows = dataset.tables.ticket_replies ?? [];
      let replyImported = 0;
      let replySkipped = 0;
      for (const row of replyRows) {
        const sid = asStr(row.id);
        if (await this.deps.repo.getMappedTargetId(workspaceId, 'ticket_replies', sid)) {
          replySkipped += 1;
          continue;
        }
        const ticketId = ticketMap.get(asStr(row.ticketid));
        if (!ticketId) {
          replySkipped += 1;
          continue;
        }
        await this.deps.helpdeskStore.replyTicket({
          workspaceId,
          ticketId,
          authorType: asNum(row.contactid) > 0 ? 'client' : 'staff',
          authorName: 'Perfex Import',
          authorUserId: actorId,
          body: asStr(row.message),
          isInternal: false,
        });
        await this.deps.repo.saveIdMap(workspaceId, job.id, 'ticket_replies', sid, 'portal_ticket_replies', ticketId);
        replyImported += 1;
      }
      recordStat('ticket_replies', replyRows.length, replyImported, replySkipped);

      // 20. Files & Optional Uploads ZIP Extraction (tblfiles)
      const fileRows = dataset.tables.files ?? [];
      let filesImported = 0;
      let filesSkipped = 0;
      const zipEntries = input.uploadsZipBase64 ? await extractZipEntries(Buffer.from(input.uploadsZipBase64, 'base64')) : [];
      const zipByBasename = new Map(zipEntries.map(e => [path.basename(e.filename).toLowerCase(), e]));
      const storage = createStorageService(this.deps.env);

      for (const row of fileRows) {
        const sid = asStr(row.id);
        if (await this.deps.repo.getMappedTargetId(workspaceId, 'files', sid)) {
          filesSkipped += 1;
          continue;
        }
        const fileName = asStr(row.file_name, `perfex-file-${sid}`);
        const zipEntry = zipByBasename.get(path.basename(fileName).toLowerCase());
        if (!zipEntry) {
          filesSkipped += 1;
          continue;
        }
        const sourceKey = createHash('sha256').update(sid).digest('hex');
        const object = await storage.putObject(`workspaces/${workspaceId}/perfex-imports/${sourceKey}`, zipEntry.data);
        await this.deps.repo.saveIdMap(workspaceId, job.id, 'files', sid, 'files', object.key);
        filesImported += 1;
      }
      recordStat('files', fileRows.length, filesImported, filesSkipped);

      // 21. Counter Fast-Forward (ensure next sequence > max imported Perfex number)
      const countersFastForwarded: Record<string, number> = {};
      const existingConfigs = await this.deps.billingStore.listNumberingConfigs(workspaceId);
      for (const [docType, maxSeq] of Object.entries(maxSeqByType) as Array<[DocumentType, number]>) {
        const current = existingConfigs.find(c => c.documentType === docType);
        const desiredNext = maxSeq + 1;
        if (!current || current.nextSequence < desiredNext) {
          await this.deps.billingStore.updateNumberingConfig(workspaceId, docType, {
            mode: current?.mode ?? 'serial',
            prefix: current?.prefix ?? `${docType.slice(0, 3).toUpperCase()}-`,
            suffix: current?.suffix ?? '',
            padding: current?.padding ?? 6,
            randomLength: current?.randomLength ?? 6,
            customPattern: current?.customPattern ?? '{PREFIX}{YYYY}-{SEQ:6}{SUFFIX}',
            resetCycle: current?.resetCycle ?? 'never',
            nextSequence: desiredNext,
          });
          countersFastForwarded[docType] = desiredNext;
        }
      }

      // 22. Automated Financial Reconciliation Report
      const reconciliation = await this.buildFinancialReconciliation(workspaceId, dataset, invoiceMap, importedInvoiceNumbersByPerfexId, countersFastForwarded);

      const completedJob = await this.deps.repo.updateJob(workspaceId, job.id, {
        status: 'completed',
        sourceSummary: job.sourceSummary,
        tables: [...stats.values()],
        reconciliation,
        warnings,
        completedAt: new Date(),
      });

      await this.deps.platformStore?.recordAuditLog({
        workspaceId,
        actorId,
        actorType: 'user',
        verb: 'completed perfex migration',
        entityType: 'migration_job',
        entityId: job.id,
        metadataJson: {
          sourceType: input.sourceType,
          parityPassed: reconciliation.parityPassed,
          totalDiscrepancyMinor: reconciliation.totalDiscrepancyMinor,
          countersFastForwarded,
        },
      });

      return completedJob ?? job;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const failed = await this.deps.repo.updateJob(workspaceId, job.id, {
        status: 'failed',
        sourceSummary: job.sourceSummary,
        tables: [...stats.values()],
        warnings,
        errorMessage: msg,
        completedAt: new Date(),
      });
      return failed ?? job;
    }
  }

  private async buildFinancialReconciliation(
    workspaceId: string,
    dataset: PerfexDataset,
    invoiceMap: Map<string, string>,
    importedInvoiceNumbersByPerfexId: Map<string, string>,
    countersFastForwarded: Record<string, number>,
  ): Promise<PerfexReconciliationReport> {
    const srcFin = this.computeSourceFinancials(dataset);
    const [allInvoices, allPayments, allCreditNotes, allExpenses] = await Promise.all([
      this.deps.billingStore.listInvoices(workspaceId),
      this.deps.paymentService.listPayments(workspaceId),
      this.deps.billingStore.listCreditNotes(workspaceId),
      this.deps.crmStore.listExpenses(workspaceId),
    ]);

    const mappedInvoiceIds = new Set(invoiceMap.values());
    const mappedCnIds = new Set((await this.deps.repo.listMappedSourceIds(workspaceId, 'creditnotes')).values());
    const mappedPayIds = new Set((await this.deps.repo.listMappedSourceIds(workspaceId, 'invoicepaymentrecords')).values());
    const mappedExpIds = new Set((await this.deps.repo.listMappedSourceIds(workspaceId, 'expenses')).values());

    const importedByCur = new Map<
      string,
      {
        invoicedMinor: number;
        paidMinor: number;
        creditNotesMinor: number;
        creditsAppliedMinor: number;
        balanceDueMinor: number;
        expensesMinor: number;
      }
    >();
    const touchImp = (cur: string) => {
      let entry = importedByCur.get(cur);
      if (!entry) {
        entry = { invoicedMinor: 0, paidMinor: 0, creditNotesMinor: 0, creditsAppliedMinor: 0, balanceDueMinor: 0, expensesMinor: 0 };
        importedByCur.set(cur, entry);
      }
      return entry;
    };

    const importedInvById = new Map(allInvoices.map(i => [i.id, i]));
    let importedInvoicesCount = 0;

    for (const inv of allInvoices) {
      if (!mappedInvoiceIds.has(inv.id) || inv.status === 'void') continue;
      importedInvoicesCount += 1;
      const bucket = touchImp(inv.currency);
      bucket.invoicedMinor += inv.totalMinor;
      bucket.creditsAppliedMinor += inv.creditsAppliedMinor;
      bucket.balanceDueMinor += inv.balanceDueMinor;
    }

    for (const pay of allPayments) {
      if (!mappedPayIds.has(pay.id) || pay.status !== 'succeeded') continue;
      touchImp(pay.currency).paidMinor += pay.amountMinor;
    }

    for (const cn of allCreditNotes) {
      if (!mappedCnIds.has(cn.id)) continue;
      touchImp(cn.currency).creditNotesMinor += cn.totalMinor;
    }

    for (const exp of allExpenses) {
      if (!mappedExpIds.has(exp.id)) continue;
      touchImp(exp.currency).expensesMinor += exp.amountMinor;
    }

    // Per-invoice parity check
    const mismatches: PerfexInvoiceParityCheck[] = [];
    for (const [perfexId, targetId] of invoiceMap.entries()) {
      const srcTotal = srcFin.invTotalById.get(perfexId);
      if (srcTotal === undefined) continue; // void/cancelled
      const srcPaid = srcFin.invPaidById.get(perfexId) ?? 0;
      const srcCredit = srcFin.invCreditById.get(perfexId) ?? 0;
      const srcBalance = Math.max(0, srcTotal - srcPaid - srcCredit);
      const imp = importedInvById.get(targetId);
      const impTotal = imp?.totalMinor ?? 0;
      const impBalance = imp?.balanceDueMinor ?? 0;
      const deltaMinor = Math.abs(srcTotal - impTotal) + Math.abs(srcBalance - impBalance);
      if (deltaMinor !== 0) {
        mismatches.push({
          legacyInvoiceId: Number(perfexId),
          invoiceNumber: importedInvoiceNumbersByPerfexId.get(perfexId) ?? `#${perfexId}`,
          currency: imp?.currency ?? srcFin.invCurrencyById.get(perfexId) ?? 'NGN',
          sourceTotalMinor: srcTotal,
          importedTotalMinor: impTotal,
          sourceBalanceMinor: srcBalance,
          importedBalanceMinor: impBalance,
          deltaMinor,
        });
      }
    }

    const currencies = new Set([...srcFin.byCurrency.keys(), ...importedByCur.keys()]);
    const byCurrency: PerfexCurrencyReconciliation[] = [];
    let totalDiscrepancyMinor = 0;

    const sourceTotals = {
      invoicesCount: srcFin.invoicesCount,
      invoicedMinor: 0,
      paidMinor: 0,
      creditNotesMinor: 0,
      creditsAppliedMinor: 0,
      balanceDueMinor: 0,
      expensesMinor: 0,
    };
    const importedTotals = {
      invoicesCount: importedInvoicesCount,
      invoicedMinor: 0,
      paidMinor: 0,
      creditNotesMinor: 0,
      creditsAppliedMinor: 0,
      balanceDueMinor: 0,
      expensesMinor: 0,
    };

    for (const currency of [...currencies].sort()) {
      const s = srcFin.byCurrency.get(currency) ?? { invoicedMinor: 0, paidMinor: 0, creditNotesMinor: 0, creditsAppliedMinor: 0, expensesMinor: 0 };
      const im = importedByCur.get(currency) ?? {
        invoicedMinor: 0,
        paidMinor: 0,
        creditNotesMinor: 0,
        creditsAppliedMinor: 0,
        balanceDueMinor: 0,
        expensesMinor: 0,
      };
      const sBal = Math.max(0, s.invoicedMinor - s.paidMinor - s.creditsAppliedMinor);

      const discrepancyMinor =
        Math.abs(s.invoicedMinor - im.invoicedMinor) +
        Math.abs(s.paidMinor - im.paidMinor) +
        Math.abs(s.creditNotesMinor - im.creditNotesMinor) +
        Math.abs(s.creditsAppliedMinor - im.creditsAppliedMinor) +
        Math.abs(sBal - im.balanceDueMinor) +
        Math.abs(s.expensesMinor - im.expensesMinor);

      totalDiscrepancyMinor += discrepancyMinor;
      sourceTotals.invoicedMinor += s.invoicedMinor;
      sourceTotals.paidMinor += s.paidMinor;
      sourceTotals.creditNotesMinor += s.creditNotesMinor;
      sourceTotals.creditsAppliedMinor += s.creditsAppliedMinor;
      sourceTotals.balanceDueMinor += sBal;
      sourceTotals.expensesMinor += s.expensesMinor;

      importedTotals.invoicedMinor += im.invoicedMinor;
      importedTotals.paidMinor += im.paidMinor;
      importedTotals.creditNotesMinor += im.creditNotesMinor;
      importedTotals.creditsAppliedMinor += im.creditsAppliedMinor;
      importedTotals.balanceDueMinor += im.balanceDueMinor;
      importedTotals.expensesMinor += im.expensesMinor;

      byCurrency.push({
        currency,
        sourceInvoicedMinor: s.invoicedMinor,
        importedInvoicedMinor: im.invoicedMinor,
        sourcePaidMinor: s.paidMinor,
        importedPaidMinor: im.paidMinor,
        sourceCreditNotesMinor: s.creditNotesMinor,
        importedCreditNotesMinor: im.creditNotesMinor,
        sourceCreditsAppliedMinor: s.creditsAppliedMinor,
        importedCreditsAppliedMinor: im.creditsAppliedMinor,
        sourceBalanceDueMinor: sBal,
        importedBalanceDueMinor: im.balanceDueMinor,
        sourceExpensesMinor: s.expensesMinor,
        importedExpensesMinor: im.expensesMinor,
        discrepancyMinor,
        parityPassed: discrepancyMinor === 0,
      });
    }

    return {
      generatedAt: new Date().toISOString(),
      parityPassed: totalDiscrepancyMinor === 0 && mismatches.length === 0,
      totalDiscrepancyMinor,
      sourceTotals,
      importedTotals,
      byCurrency,
      mismatches,
      countersFastForwarded,
    };
  }
}

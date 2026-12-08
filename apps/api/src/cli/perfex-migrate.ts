#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { createDb } from '@crm-studio/db';
import { formatMoney } from '@crm-studio/shared';
import { loadEnv } from '../config/env.js';
import { DrizzleAuthStore, MemoryAuthStore } from '../services/auth-store.js';
import { DrizzleBillingStore, MemoryBillingStore } from '../services/billing-store.js';
import { DrizzleCrmStore, MemoryCrmStore } from '../services/crm-store.js';
import { DrizzleEngagementStore } from '../services/engagement-store-drizzle.js';
import { MemoryEngagementStore } from '../services/engagement-store-memory.js';
import { DrizzleHelpdeskStore, MemoryHelpdeskStore } from '../services/helpdesk-store.js';
import { PaymentGatewayRegistry } from '../services/payment-gateways.js';
import { DrizzlePaymentRepository, MemoryPaymentRepository } from '../services/payment-repo.js';
import { PaymentService } from '../services/payment-service.js';
import { PdfService } from '../services/pdf-service.js';
import {
  DrizzleMigrationRepository,
  MemoryMigrationRepository,
  PerfexMigrationService,
  type PerfexMigrationInput,
} from '../services/perfex-migration-service.js';
import { generateSamplePerfexSql } from '../services/perfex-parser.js';
import { DrizzlePmStore, MemoryPmStore } from '../services/pm-store.js';

interface CliFlags {
  sql?: string;
  uploads?: string;
  sample?: boolean;
  dryRun: boolean;
  memory: boolean;
  prefix?: string;
  mysqlHost?: string;
  mysqlPort?: number;
  mysqlUser?: string;
  mysqlPassword?: string;
  mysqlDatabase?: string;
}

function parseFlags(argv: string[]): CliFlags {
  const flags: CliFlags = { dryRun: false, memory: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--sql' && argv[i + 1]) flags.sql = argv[++i];
    else if (a === '--uploads' && argv[i + 1]) flags.uploads = argv[++i];
    else if (a === '--prefix' && argv[i + 1]) flags.prefix = argv[++i];
    else if (a === '--sample') flags.sample = true;
    else if (a === '--dry-run') flags.dryRun = true;
    else if (a === '--memory') flags.memory = true;
    else if (a === '--mysql-host' && argv[i + 1]) flags.mysqlHost = argv[++i];
    else if (a === '--mysql-port' && argv[i + 1]) flags.mysqlPort = Number(argv[++i]);
    else if (a === '--mysql-user' && argv[i + 1]) flags.mysqlUser = argv[++i];
    else if (a === '--mysql-password' && argv[i + 1]) flags.mysqlPassword = argv[++i];
    else if (a === '--mysql-database' && argv[i + 1]) flags.mysqlDatabase = argv[++i];
  }
  return flags;
}

async function main() {
  const flags = parseFlags(process.argv.slice(2));
  const env = loadEnv();

  let input: PerfexMigrationInput;
  if (flags.mysqlHost && flags.mysqlUser && flags.mysqlDatabase) {
    input = {
      sourceType: 'mysql',
      mysql: {
        host: flags.mysqlHost,
        port: flags.mysqlPort ?? 3306,
        user: flags.mysqlUser,
        password: flags.mysqlPassword ?? '',
        database: flags.mysqlDatabase,
        tablePrefix: flags.prefix ?? 'tbl',
      },
    };
  } else if (flags.sample) {
    input = {
      sourceType: 'sql_dump',
      sqlContent: generateSamplePerfexSql(),
      fileName: 'sample-perfex.sql',
      tablePrefix: flags.prefix,
    };
  } else if (flags.sql) {
    const sqlContent = await fs.readFile(path.resolve(flags.sql), 'utf8');
    let uploadsZipBase64: string | null = null;
    if (flags.uploads) {
      uploadsZipBase64 = (await fs.readFile(path.resolve(flags.uploads))).toString('base64');
    }
    input = {
      sourceType: 'sql_dump',
      sqlContent,
      fileName: path.basename(flags.sql),
      uploadsZipBase64,
      uploadsZipName: flags.uploads ? path.basename(flags.uploads) : null,
      tablePrefix: flags.prefix,
    };
  } else {
    console.error(
      'Usage: perfex-migrate [--sql <dump.sql> | --sample | --mysql-host <h> --mysql-user <u> --mysql-database <d>] [--uploads <uploads.zip>] [--dry-run] [--memory]',
    );
    process.exit(1);
  }

  let cleanup: (() => Promise<void>) | undefined;
  let workspaceId: string;
  let actorId: string;
  let service: PerfexMigrationService;

  if (flags.memory) {
    const authStore = new MemoryAuthStore();
    const ws = await authStore.createWorkspace({ name: 'CLI Verification Workspace', slug: 'cli-verify', defaultCurrency: 'NGN', timezone: 'UTC' });
    const role = await authStore.createRole({ workspaceId: ws.id, key: 'owner', name: 'Owner', description: '', permissions: [], isSystem: true });
    const user = await authStore.createUser({
      workspaceId: ws.id,
      roleId: role.id,
      email: 'cli@crm-studio.local',
      passwordHash: 'unused',
      name: 'CLI Migrator',
    });
    workspaceId = ws.id;
    actorId = user.id;
    const pmStore = new MemoryPmStore(async () => ({
      workspace: { id: ws.id, name: ws.name, slug: ws.slug, brandColor: ws.brandColor, defaultCurrency: ws.defaultCurrency, timezone: ws.timezone },
      members: [],
    }));
    const crmStore = new MemoryCrmStore(pmStore, env.ENCRYPTION_KEY);
    const billingStore = new MemoryBillingStore(crmStore, pmStore);
    const pdfService = new PdfService(env);
    const paymentService = new PaymentService(new MemoryPaymentRepository(), billingStore, crmStore, env, new PaymentGatewayRegistry(), pdfService);
    const engagementStore = new MemoryEngagementStore(billingStore, crmStore, pmStore);
    const helpdeskStore = new MemoryHelpdeskStore(env, crmStore, pmStore);
    service = new PerfexMigrationService({
      repo: new MemoryMigrationRepository(),
      env,
      authStore,
      pmStore,
      crmStore,
      billingStore,
      paymentService,
      engagementStore,
      helpdeskStore,
    });
  } else {
    const { db, queryClient } = createDb(env.DATABASE_URL);
    cleanup = () => queryClient.end({ timeout: 5 });
    const authStore = new DrizzleAuthStore(db);
    const ws = await authStore.getFirstWorkspace();
    if (!ws) {
      throw new Error('No CRM Studio workspace found in PostgreSQL. Complete first-run setup or run pnpm db:seed first.');
    }
    const members = await authStore.listUsers(ws.id);
    workspaceId = ws.id;
    actorId = members[0]?.id ?? ws.id;
    const pmStore = new DrizzlePmStore(db);
    const crmStore = new DrizzleCrmStore(db, pmStore, env.ENCRYPTION_KEY);
    const billingStore = new DrizzleBillingStore(db, crmStore, pmStore);
    const pdfService = new PdfService(env);
    const paymentService = new PaymentService(new DrizzlePaymentRepository(db), billingStore, crmStore, env, new PaymentGatewayRegistry(), pdfService);
    const engagementStore = new DrizzleEngagementStore(db, billingStore, crmStore, pmStore);
    const helpdeskStore = new DrizzleHelpdeskStore(db, env, crmStore, pmStore);
    service = new PerfexMigrationService({
      repo: new DrizzleMigrationRepository(db),
      env,
      authStore,
      pmStore,
      crmStore,
      billingStore,
      paymentService,
      engagementStore,
      helpdeskStore,
    });
  }

  try {
    const job = flags.dryRun ? await service.dryRun(workspaceId, actorId, input) : await service.runMigration(workspaceId, actorId, input);

    console.log(`\nCRM Studio — PerfexCRM Migration ${flags.dryRun ? '(DRY RUN)' : '(EXECUTED)'}`);
    console.log(`Status: ${job.status} | Prefix: ${job.sourceSummary.tablePrefix} | Tables: ${job.tables.length}`);
    for (const t of job.tables) {
      console.log(`  - ${t.sourceTable.padEnd(28)} detected=${t.detectedRows} imported=${t.importedRows} skipped=${t.skippedRows}`);
    }
    if (job.reconciliation) {
      console.log(
        `\nFinancial Reconciliation Report (parityPassed=${job.reconciliation.parityPassed}, discrepancy=${job.reconciliation.totalDiscrepancyMinor})`,
      );
      for (const cur of job.reconciliation.byCurrency) {
        console.log(
          `  [${cur.currency}] Invoiced: ${formatMoney(cur.sourceInvoicedMinor, cur.currency)} -> ${formatMoney(cur.importedInvoicedMinor, cur.currency)} | Paid: ${formatMoney(cur.sourcePaidMinor, cur.currency)} -> ${formatMoney(cur.importedPaidMinor, cur.currency)} | AR Balance: ${formatMoney(cur.sourceBalanceDueMinor, cur.currency)} -> ${formatMoney(cur.importedBalanceDueMinor, cur.currency)} | Parity: ${cur.parityPassed ? 'OK' : 'MISMATCH'}`,
        );
      }
      if (Object.keys(job.reconciliation.countersFastForwarded).length > 0) {
        console.log(`  Fast-forwarded counters: ${JSON.stringify(job.reconciliation.countersFastForwarded)}`);
      }
    }
    if (job.status === 'failed') {
      console.error(`Error: ${job.errorMessage}`);
      process.exitCode = 1;
    }
  } finally {
    await cleanup?.();
  }
}

void main();

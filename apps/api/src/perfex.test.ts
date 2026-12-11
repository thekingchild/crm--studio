import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { MigrationJobDto } from '@crm-studio/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { generateSamplePerfexSql, parsePerfexSqlDump } from './services/perfex-parser.js';

/**
 * Builds a minimal valid uncompressed (method 0) ZIP buffer in memory for testing uploads/ extraction.
 */
function buildStoredZip(files: Array<{ name: string; content: Buffer }>): Buffer {
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8');
    const local = Buffer.alloc(30 + nameBuf.length + f.content.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt32LE(f.content.length, 18);
    local.writeUInt32LE(f.content.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);
    f.content.copy(local, 30 + nameBuf.length);
    localChunks.push(local);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(f.content.length, 20);
    central.writeUInt32LE(f.content.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centralChunks.push(central);

    offset += local.length;
  }

  const centralDir = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localChunks, centralDir, eocd]);
}

describe('Phase 7.1 — PerfexCRM Migration Engine (Dry-Run, 19-Table Import, Idempotent Resume & Financial Parity)', () => {
  it('validates row width and preserves quoted content in a regular import', () => {
    const result = parsePerfexSqlDump("INSERT INTO tblclients (userid, company) VALUES (1, 'Baker''s CRM; -- retained'), (2, NULL);");
    expect(result.tables.clients).toEqual([
      { userid: 1, company: "Baker's CRM; -- retained" },
      { userid: 2, company: null },
    ]);
    expect(() => parsePerfexSqlDump('INSERT INTO tblclients (userid, company) VALUES (1);')).toThrow('does not match its declared columns');
    expect(() => parsePerfexSqlDump('INSERT INTO tblclients (userid) VALUES (1, 2);')).toThrow('more values than its declared columns');
  });

  it('imports a full 19-table PerfexCRM SQL dump + uploads ZIP with 100% financial balance parity, fast-forwards counters, and resumes idempotently', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'crm-perfex-test-'));
    try {
      const app = createApp({
        env: loadEnv({ NODE_ENV: 'test', STORAGE_LOCAL_DIR: tmpDir }),
      });

      // Setup workspace
      const setupRes = await app.request('/api/v1/auth/setup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          workspaceName: 'Migrated Agency',
          defaultCurrency: 'NGN',
          timezone: 'Africa/Lagos',
          adminName: 'Admin Owner',
          adminEmail: 'admin@migrated.test',
          password: 'Password123!',
        }),
      });
      expect(setupRes.status).toBe(201);
      const cookie = setupRes.headers.get('set-cookie')?.split(';')[0] ?? '';

      const sampleSql = generateSamplePerfexSql();
      const uploadsZip = buildStoredZip([
        {
          name: 'projects/301/architecture-diagram.txt',
          content: Buffer.from('Perfex legacy architecture blueprint content', 'utf8'),
        },
      ]);

      // 1. Dry-run preview must NOT mutate customers or invoices
      const dryRes = await app.request('/api/v1/migrations/perfex/dry-run', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          sourceType: 'sql_dump',
          sqlContent: sampleSql,
          fileName: 'perfex_export.sql',
        }),
      });
      expect(dryRes.status).toBe(200);
      const { job: dryJob } = (await dryRes.json()) as { job: MigrationJobDto };
      expect(dryJob.dryRun).toBe(true);
      expect(dryJob.status).toBe('completed');
      expect(dryJob.sourceSummary.tablePrefix).toBe('tbl');
      expect(dryJob.tables.length).toBeGreaterThanOrEqual(19);
      expect(dryJob.reconciliation?.sourceTotals.invoicesCount).toBe(3);

      const preCustomersRes = await app.request('/api/v1/customers', { headers: { cookie } });
      const preCustomers = (await preCustomersRes.json()) as { customers: unknown[] };
      expect(preCustomers.customers.length).toBe(0);

      // 2. Execute live PerfexCRM migration with uploads ZIP
      const runRes = await app.request('/api/v1/migrations/perfex/run', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          sourceType: 'sql_dump',
          sqlContent: sampleSql,
          fileName: 'perfex_export.sql',
          uploadsZipBase64: uploadsZip.toString('base64'),
          uploadsZipName: 'uploads.zip',
        }),
      });
      expect(runRes.status).toBe(201);
      const { job: runJob } = (await runRes.json()) as { job: MigrationJobDto };
      expect(runJob.status).toBe('completed');
      expect(runJob.reconciliation).not.toBeNull();
      expect(runJob.reconciliation!.parityPassed).toBe(true);
      expect(runJob.reconciliation!.totalDiscrepancyMinor).toBe(0);
      expect(runJob.reconciliation!.mismatches).toHaveLength(0);
      expect(runJob.reconciliation!.countersFastForwarded.invoice).toBe(1045);
      expect(runJob.reconciliation!.countersFastForwarded.estimate).toBe(209);
      expect(runJob.reconciliation!.countersFastForwarded.credit_note).toBe(56);

      // Verify verbatim legacy invoice numbers and reconciled balances
      const invRes = await app.request('/api/v1/invoices', { headers: { cookie } });
      const { invoices } = (await invRes.json()) as {
        invoices: Array<{
          invoiceNumber: string;
          totalMinor: number;
          amountPaidMinor: number;
          creditsAppliedMinor: number;
          balanceDueMinor: number;
          status: string;
        }>;
      };
      expect(invoices).toHaveLength(3);
      const inv1042 = invoices.find(i => i.invoiceNumber === 'INV-001042');
      const inv1043 = invoices.find(i => i.invoiceNumber === 'INV-001043');
      const inv1044 = invoices.find(i => i.invoiceNumber === 'INV-001044');
      expect(inv1042?.status).toBe('paid');
      expect(inv1042?.balanceDueMinor).toBe(0);
      // INV-001043: 500,000 + 7.5% VAT (37,500) = 537,500; minus 100,000 credit note - 200,000 payment = 237,500 balance due!
      expect(inv1043?.totalMinor).toBe(53_750_000);
      expect(inv1043?.creditsAppliedMinor).toBe(10_000_000);
      expect(inv1043?.amountPaidMinor).toBe(20_000_000);
      expect(inv1043?.balanceDueMinor).toBe(23_750_000);
      expect(inv1044?.totalMinor).toBe(200_000);

      // Verify counter fast-forward: next newly created invoice gets INV-001045+
      const custRes = await app.request('/api/v1/customers', { headers: { cookie } });
      const { customers } = (await custRes.json()) as { customers: Array<{ id: string }> };
      expect(customers).toHaveLength(2);

      const nextInvRes = await app.request('/api/v1/invoices', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          customerId: customers[0]!.id,
          currency: 'NGN',
          items: [{ name: 'Post-migration item', quantity: 1, unitPriceMinor: 50_000 }],
        }),
      });
      expect(nextInvRes.status).toBe(201);
      const { invoice: newInv } = (await nextInvRes.json()) as { invoice: { invoiceNumber: string } };
      expect(newInv.invoiceNumber).toContain('1045');

      // 3. Re-run exact same SQL dump -> idempotent resume skips all rows with 0 duplicates!
      const rerunRes = await app.request('/api/v1/migrations/perfex/run', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          sourceType: 'sql_dump',
          sqlContent: sampleSql,
          fileName: 'perfex_export.sql',
        }),
      });
      expect(rerunRes.status).toBe(201);
      const { job: rerunJob } = (await rerunRes.json()) as { job: MigrationJobDto };
      expect(rerunJob.status).toBe('completed');
      expect(rerunJob.reconciliation!.parityPassed).toBe(true);
      const clientsTable = rerunJob.tables.find(t => t.sourceTable === 'tblclients');
      expect(clientsTable?.importedRows).toBe(0);
      expect(clientsTable?.skippedRows).toBe(2);

      const postCustRes = await app.request('/api/v1/customers', { headers: { cookie } });
      const postCust = (await postCustRes.json()) as { customers: unknown[] };
      expect(postCust.customers).toHaveLength(2);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  }, 15_000);

  it('handles after_tax discounts, existing VAT code reuse, draft sentinel numbers, and legacy rounding parity', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'crm-perfex-edge-'));
    try {
      const app = createApp({
        env: loadEnv({ NODE_ENV: 'test', STORAGE_LOCAL_DIR: tmpDir }),
      });

      const setupRes = await app.request('/api/v1/auth/setup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          workspaceName: 'Edge Case Agency',
          defaultCurrency: 'NGN',
          timezone: 'Africa/Lagos',
          adminName: 'Admin Owner',
          adminEmail: 'edge@migrated.test',
          password: 'Password123!',
        }),
      });
      expect(setupRes.status).toBe(201);
      const cookie = setupRes.headers.get('set-cookie')?.split(';')[0] ?? '';

      const edgeSql = `
        INSERT INTO \`ichannel_tblcurrencies\` (\`id\`, \`symbol\`, \`name\`, \`isdefault\`) VALUES (3, '₦', 'NGN', 1);
        INSERT INTO \`ichannel_tblclients\` (\`userid\`, \`company\`, \`default_currency\`, \`active\`) VALUES (10, 'iChannel Client', 3, 1);
        INSERT INTO \`ichannel_tblinvoices\` (\`id\`, \`clientid\`, \`number\`, \`prefix\`, \`date\`, \`duedate\`, \`currency\`, \`subtotal\`, \`total_tax\`, \`total\`, \`adjustment\`, \`discount_total\`, \`discount_type\`, \`status\`) VALUES
          (61, 10, 568190, 'INV-', '2026-10-01', '2026-10-15', 3, 105500.00, 7912.50, 110000.00, 0.00, 3412.50, 'after_tax', 2),
          (67, 10, 1000000000, 'INV-', '2026-10-16', '2026-10-23', 3, 100000.00, 0.00, 100000.00, 0.00, 0.00, '', 6);
        INSERT INTO \`ichannel_tblitemable\` (\`id\`, \`rel_id\`, \`rel_type\`, \`description\`, \`qty\`, \`rate\`, \`unit\`, \`item_order\`) VALUES
          (147, 61, 'invoice', 'Setup', 1.00, 15000.00, '', 1),
          (148, 61, 'invoice', 'Development', 1.00, 90500.00, '', 2),
          (160, 67, 'invoice', 'Draft Item', 1.00, 100000.00, '', 1);
        INSERT INTO \`ichannel_tblitem_tax\` (\`id\`, \`itemid\`, \`rel_id\`, \`rel_type\`, \`taxrate\`, \`taxname\`) VALUES
          (1, 147, 61, 'invoice', 7.50, 'VAT'),
          (2, 148, 61, 'invoice', 7.50, 'VAT');
        INSERT INTO \`ichannel_tblinvoicepaymentrecords\` (\`id\`, \`invoiceid\`, \`amount\`, \`paymentmode\`, \`paymentmethod\`, \`date\`, \`transactionid\`, \`note\`) VALUES
          (70, 61, 110000.00, 'bank', 'Bank Transfer', '2026-10-05', 'TRX-61', 'Paid in full');
      `;

      const runRes = await app.request('/api/v1/migrations/perfex/run', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          sourceType: 'sql_dump',
          sqlContent: edgeSql,
          tablePrefix: 'ichannel_tbl',
          fileName: 'ichannel_edge.sql',
        }),
      });
      expect(runRes.status).toBe(201);
      const { job } = (await runRes.json()) as { job: MigrationJobDto };
      expect(job.status).toBe('completed');
      expect(job.reconciliation?.parityPassed).toBe(true);
      expect(job.reconciliation?.totalDiscrepancyMinor).toBe(0);
      expect(job.reconciliation?.countersFastForwarded.invoice).toBe(568191);

      const invRes = await app.request('/api/v1/invoices', { headers: { cookie } });
      const { invoices } = (await invRes.json()) as {
        invoices: Array<{ invoiceNumber: string; totalMinor: number; balanceDueMinor: number; status: string }>;
      };
      const inv61 = invoices.find(i => i.invoiceNumber === 'INV-568190');
      const invDraft = invoices.find(i => i.invoiceNumber === 'INV-DRAFT-67');
      expect(inv61?.totalMinor).toBe(11_000_000);
      expect(inv61?.balanceDueMinor).toBe(0);
      expect(inv61?.status).toBe('paid');
      expect(invDraft?.status).toBe('draft');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  }, 15_000);
});

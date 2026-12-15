import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { createDb, runMigrations, type DbClient } from '@crm-studio/db';
import {
  formatMoney,
  planningSum,
  type AccountingReportDto,
  type BackupRunDto,
  type BackupValidationResultDto,
  type CashForecast,
  type ContactDto,
  type CreditNoteDto,
  type CustomerDto,
  type InvoiceDto,
  type PaymentRoutes,
  type PaymentDto,
  type PortalInvoicesDto,
  type TaxRateDto,
} from '@crm-studio/shared';
import { describe, expect, it, vi } from 'vitest';
import { migrateGeneralFirm } from '../qa/insurance-upgrade.js';
import { asOf, customerName, mixed, placementFor, serviceMinor } from '../qa/insurance-fixtures.js';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';

const range = '?from=2026-12-01&to=2026-12-15';

async function setupWorkspace(currency: 'USD' | 'NGN', dir: string, db?: DbClient) {
  const env = loadEnv({ NODE_ENV: 'test', STORAGE_LOCAL_DIR: dir, ENCRYPTION_KEY: randomUUID(), GOTENBERG_URL: process.env.INS01_GOTENBERG });
  const app = createApp({ env, db, pdfRenderer: db ? undefined : async ({ html }) => Buffer.from(html) });
  let owner = '';
  async function call(path: string, body?: unknown, cookie = owner, method = body ? 'POST' : 'GET') {
    const response = await app.request('/api/v1/' + path, { method, headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    expect(response.ok, path + ' ' + (response.ok ? '' : await response.clone().text())).toBe(true);
    return response;
  }
  const api = async <T = unknown>(path: string, body?: unknown, cookie = owner) => (await call(path, body, cookie)).json() as Promise<T>;
  const password = 'BaselineTest123!';
  const workspaceName = 'INS01 ' + currency;
  const setup = await call('auth/setup', {
    workspaceName,
    defaultCurrency: currency,
    timezone: 'UTC',
    adminName: 'INS01 Owner',
    adminEmail: 'owner@ins01.test',
    password,
  });
  owner = setup.headers.get('set-cookie')!.split(';')[0]!;
  const { customer } = await api<{ customer: CustomerDto }>('customers', { companyName: customerName, currency });
  const customerId = customer.id;
  const issue = async (name: string, unitPriceMinor: number, taxId?: string): Promise<InvoiceDto> =>
    (
      await api<{ invoice: InvoiceDto }>('invoices', {
        customerId,
        currency,
        issueDate: '2026-12-01',
        dueDate: '2026-12-10',
        status: 'sent',
        ...(taxId ? { discountType: 'percent', discountValue: 2000 } : {}),
        items: [{ name, quantity: 1, unitPriceMinor, taxRateIds: taxId ? [taxId] : [] }],
      })
    ).invoice;
  const collect = (invoiceId: string, amountMinor: number, reference: string, paymentDate: string) =>
    api<{ payment: PaymentDto; invoice: InvoiceDto }>('payments/manual', {
      invoiceId,
      method: 'bank_transfer',
      amountMinor,
      paymentDate,
      reference,
    });
  async function books() {
    const { report }: { report: AccountingReportDto } = await api('accounting/reports/profit_loss' + range);
    const forecast: CashForecast = await api('accounting/cash-forecast', { currency, days: 30, delayDays: 0, collectionBps: 10000, openingMinor: null });
    expect(forecast).toMatchObject({ base: currency, currency, asOf: '2026-12-15', openingSource: 'ledger', pending: 0 });
    const income = report.rows.find(row => row.section === 'total' && row.label === 'Net income')!.amountMinor;
    return { income, cash: forecast.openingMinor, collections: forecast.collectionsMinor, closing: forecast.closingMinor };
  }
  return { api, call, customerId, workspaceName, owner, password, currency, issue, collect, books, postgres: !!db };
}

type Workspace = Awaited<ReturnType<typeof setupWorkspace>>;

async function baseline(workspace: Workspace, sale: boolean) {
  const { api, customerId, currency, issue, collect, books } = workspace;
  const service = await issue('Design work', serviceMinor);
  expect(service).toMatchObject({
    invoiceNumber: 'INV-000001',
    customerId,
    currency,
    totalMinor: serviceMinor,
    amountPaidMinor: 0,
    balanceDueMinor: serviceMinor,
  });
  expect(await books()).toEqual({ income: serviceMinor, cash: 0, collections: serviceMinor, closing: serviceMinor });
  const paid = await collect(service.id, serviceMinor, 'INS01-01', '2026-12-01');
  expect(paid).toMatchObject({
    payment: { receiptNumber: 'RCP-000001', status: 'succeeded', amountMinor: serviceMinor },
    invoice: { status: 'paid', amountPaidMinor: serviceMinor, balanceDueMinor: 0 },
  });
  const ordinary = await books();
  expect(ordinary).toEqual({ income: serviceMinor, cash: serviceMinor, collections: 0, closing: serviceMinor });

  if (currency === 'NGN') {
    const policy = placementFor(customerId);
    expect(policy.customerId).toBe(service.customerId);
    expect(await api('reports/revenue-mrr' + range)).toMatchObject({
      report: { currency, totals: { invoicedMinor: serviceMinor, netCollectedMinor: serviceMinor, invoicesIssuedCount: 1, mrrMinor: 0 } },
    });
    // Only the service exists in the application. Combine observed ledger totals
    // with the proposed office entries in the test, leaving client funds out.
    for (const { event, income, cash } of mixed) {
      expect(planningSum(ordinary.income, event.after.income ?? 0), event.action).toBe(income);
      expect(planningSum(ordinary.cash, event.after.officeBank ?? 0), event.action).toBe(cash);
    }
    if (sale) {
      const wrong = await issue(policy.label, policy.premiumMinor);
      await collect(wrong.id, policy.premiumMinor, 'INS01-WRONG', '2026-12-02');
      const actual = await books();
      expect(actual).toEqual({ income: 120_000_000, cash: 120_000_000, collections: 0, closing: 120_000_000 });
      for (const { income, cash } of mixed) {
        expect(actual.income).not.toBe(income);
        expect(actual.cash).not.toBe(cash);
      }
      return;
    }
  }
  const { second, payment } = await checkAdjustments(workspace);
  await checkPortal(workspace, service, paid.payment);
  await checkArchive(workspace, second.id, payment.id);
}

async function checkAdjustments({ api, issue, collect, books, customerId, currency }: Workspace) {
  const { taxes }: { taxes: TaxRateDto[] } = await api('billing/taxes');
  const tax = taxes.find(row => row.code === 'VAT')!;
  expect(tax).toMatchObject({ rateBps: 750, taxType: 'standard', isDefault: true });
  const second = await issue('Support', 10_000_000, tax.id);
  expect(second).toMatchObject({ invoiceNumber: 'INV-000002', discountMinor: 2_000_000, taxTotalMinor: 600_000, totalMinor: 8_600_000 });
  const { creditNote } = await api<{ creditNote: CreditNoteDto }>('credit-notes', {
    customerId,
    currency,
    sourceInvoiceId: second.id,
    issueDate: '2026-12-05',
    reason: 'Scope reduction',
    items: [{ name: 'Credit', quantity: 1, unitPriceMinor: 1_000_000 }],
  });
  expect(creditNote).toMatchObject({ creditNoteNumber: 'CN-000001', remainingMinor: 1_000_000 });
  expect(await api('credit-notes/' + creditNote.id + '/apply', { invoiceId: second.id, amountMinor: 1_000_000 })).toMatchObject({
    creditNote: { remainingMinor: 0 },
    invoice: { creditsAppliedMinor: 1_000_000, balanceDueMinor: 7_600_000 },
  });
  const { payment } = await collect(second.id, 7_600_000, 'INS01-02', '2026-12-09');
  expect(payment.receiptNumber).toBe('RCP-000002');
  const refund = { requestId: '00000000-0000-4000-8000-000000000001', amountMinor: 600_000, reason: 'Example refund' };
  for (let i = 0; i < 2; i++)
    expect(await api('payments/' + payment.id + '/refund', refund)).toMatchObject({ payment: { status: 'partially_refunded', refundedMinor: 600_000 } });
  expect(await api('invoices/' + second.id)).toMatchObject({
    invoice: { amountPaidMinor: 7_000_000, creditsAppliedMinor: 1_000_000, balanceDueMinor: 600_000 },
  });
  expect(await books()).toEqual({ income: 27_000_000, cash: 27_000_000, collections: 600_000, closing: 27_600_000 });
  expect(await api('dashboard/summary' + range + '&range=custom&section=finance')).toMatchObject({
    summary: {
      finance: {
        invoicedMinor: 28_600_000,
        netCollectedMinor: 27_000_000,
        outstandingArMinor: 600_000,
        mrrMinor: 0,
        forecast: { currency, openingMinor: 27_000_000, horizons: [30, 60, 90].map(days => ({ days, collectionsMinor: 600_000, closingMinor: 27_600_000 })) },
        settlement: { issued: 2, settled: 1 },
        aging: { days1To30Minor: 600_000, totalOutstandingMinor: 600_000 },
      },
    },
  });
  expect(await api('reports/revenue-mrr' + range)).toMatchObject({
    report: { currency, totals: { invoicedMinor: 28_600_000, netCollectedMinor: 27_000_000, mrrMinor: 0 } },
  });
  expect(await api('reports/tax-summary' + range)).toMatchObject({
    report: { currency, totals: { taxableSalesMinor: 28_000_000, standardTaxMinor: 600_000, withholdingTaxMinor: 0, netTaxMinor: 600_000 } },
  });
  return { second, payment };
}

async function checkPortal({ api, call, owner, password, customerId, currency, postgres }: Workspace, service: InvoiceDto, receipt: PaymentDto) {
  const { contact } = await api<{ contact: ContactDto }>('customers/' + customerId + '/contacts', { firstName: 'Reader', email: 'reader@ins01.test' });
  await call(
    'contacts/' + contact.id + '/portal',
    { portalEnabled: true, password, permissions: { invoices: true, credit_notes: true, documents: true } },
    owner,
    'PUT',
  );
  const login = await call('portal/auth/login', { email: contact.email, password }, '');
  const client = login.headers.get('set-cookie')!.split(';')[0]!;
  const portal = await api<PortalInvoicesDto>('portal/invoices', undefined, client);
  expect(portal.balances).toMatchObject([{ currency, outstandingMinor: 600_000, paidMinor: 27_600_000, refundedMinor: 600_000, availableCreditMinor: 0 }]);
  expect(portal.invoices).toHaveLength(2);
  const path = 'public/invoice/portal-' + service.id;
  for (const [url, number] of [
    [path + '/pdf', service.invoiceNumber],
    [path + '/payments/' + receipt.id + '/receipt/pdf', receipt.receiptNumber],
  ] as const) {
    const download = await call(url, undefined, client);
    expect(download.headers.get('content-type')).toContain('application/pdf');
    const bytes = Buffer.from(await download.arrayBuffer());
    const content = postgres ? execFileSync('pdftotext', ['-', '-'], { input: bytes, encoding: 'utf8' }) : bytes.toString();
    expect(content).toContain(number);
    expect(content).toContain(formatMoney(serviceMinor, currency));
  }
}

async function checkArchive({ api, call, currency, workspaceName, customerId, postgres }: Workspace, invoiceId: string, paymentId: string) {
  const migrationPassphrase = randomUUID();
  const { run } = await api<{ run: BackupRunDto }>('backups/run', { includeSecrets: true, includeFiles: true, migrationPassphrase });
  expect(run.status).toBe('completed');
  const download = await call('backups/' + run.id + '/download');
  expect(download.headers.get('x-backup-checksum')).toBe(run.checksumSha256);
  const bytes = Buffer.from(await download.arrayBuffer());
  const validation = await api<BackupValidationResultDto>('backups/validate', { archiveBase64: bytes.toString('base64'), migrationPassphrase });
  expect(validation).toMatchObject({
    valid: true,
    checksumMatched: true,
    manifest: { createdAt: asOf, sourceWorkspaceName: workspaceName, secretsMode: 'passphrase_aes256gcm' },
  });
  const { tables } = JSON.parse(gunzipSync(bytes).toString());
  expect(tables.workspaces).toMatchObject([{ defaultCurrency: currency }]);
  if (postgres) {
    expect(validation.manifest.tableCounts).toMatchObject({ customers: 1, invoices: 2, payments: 2, credit_notes: 1, credit_allocations: 1 });
    expect(tables.invoices).toContainEqual(expect.objectContaining({ id: invoiceId, customerId, balanceDueMinor: 600_000 }));
    expect(tables.payments).toContainEqual(expect.objectContaining({ id: paymentId, refundedMinor: 600_000 }));
  } else expect(Object.keys(tables).sort()).toEqual(['roles', 'users', 'workspaces']);
}

for (const store of ['Memory', 'Drizzle'] as const) {
  describe.skipIf(store === 'Drizzle' && !process.env.INS01_POSTGRES)('INS01 ' + store, () => {
    for (const scenario of ['NGN', 'USD', 'sale'] as const) {
      it(
        scenario === 'sale' ? 'shows why selling the premium overstates both office income and cash' : 'preserves ordinary billing in ' + scenario,
        async () => {
          const dir = await mkdtemp(join(tmpdir(), 'ins01-'));
          const url = store === 'Drizzle' ? process.env.INS01_POSTGRES + '/ins01_' + scenario.toLowerCase() : null;
          const database = url ? createDb(url) : null;
          try {
            if (url) await runMigrations(url);
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(new Date(asOf));
            const workspace = await setupWorkspace(scenario === 'USD' ? 'USD' : 'NGN', dir, database?.db);
            await baseline(workspace, scenario === 'sale');
          } finally {
            vi.useRealTimers();
            await database?.queryClient.end();
            await rm(dir, { recursive: true, force: true });
          }
        },
        60000,
      );
    }
  });
}

it.skipIf(!process.env.INS01_POSTGRES)(
  'INS12 preserves general sales, reporting and payment preferences across the brokerage migrations',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ins12-general-'));
    const url = process.env.INS01_POSTGRES + '/ins12_general';
    const source = createDb(url);
    try {
      await migrateGeneralFirm(dir, url);
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(asOf));
      const workspace = await setupWorkspace('NGN', dir, source.db);
      const { issue, collect, call, api, books } = workspace;
      const invoice = await issue('Design work', serviceMinor);
      const { payment } = await collect(invoice.id, serviceMinor, 'INS12-01', '2026-12-01');
      const { second, payment: adjusted } = await checkAdjustments(workspace);
      await api('billing/recurring', {
        customerId: workspace.customerId,
        title: 'Retained service',
        frequency: 'monthly',
        nextRunDate: '2027-01-01',
        maxOccurrences: 3,
        autoSend: false,
        currency: 'NGN',
        items: [{ name: 'Scheduled support', quantity: 1, unitPriceMinor: 500000 }],
      });
      const chart = await api<{ accounts: { id: string; number: string }[] }>('accounting/accounts');
      const { account } = await api<{ account: { id: string } }>('accounting/accounts', {
        number: '1202',
        name: 'Ordinary settlement',
        accountClass: 'asset',
        parentId: chart.accounts.find(a => a.number === '1200')!.id,
      });
      const { routes } = await api<{ routes: PaymentRoutes }>('accounting/payment-mapping');
      routes.paystack.bankId = account.id;
      await call('accounting/payment-mapping', { revision: 0, routes, reason: 'Existing payment preference' }, workspace.owner, 'PUT');
      const snapshot = async () => ({
        recurring: await api('billing/recurring'),
        balances: await books(),
        taxes: await api('billing/taxes'),
        mapping: await api('accounting/payment-mapping'),
        aging: await api('reports/ar-aging?asOfDate=2026-12-15'),
        tax: await api('reports/tax-summary' + range),
        sales: await api('reports/revenue-mrr' + range),
        csv: await (await call('reports/revenue-mrr/export.csv' + range)).text(),
        invoice: await api('invoices/' + second.id),
      });
      const before = await snapshot();
      await runMigrations(url);
      await runMigrations(url);
      expect(await api('brokerage/setup')).toMatchObject({ status: 'off', revision: 0 });
      expect(await snapshot()).toEqual(before);
      await checkPortal(workspace, invoice, payment);
      await checkArchive(workspace, second.id, adjusted.id);
      const next = await issue('New service', 350000);
      expect(next.invoiceNumber).toBe('INV-000003');
      expect((await collect(next.id, 350000, 'INS12-03', '2026-12-15')).payment.receiptNumber).toBe('RCP-000003');
      expect(await books()).toMatchObject({ income: 27350000, cash: 27350000, collections: 600000 });
    } finally {
      vi.useRealTimers();
      await source.queryClient.end();
      await rm(dir, { recursive: true, force: true });
    }
  },
  120000,
);

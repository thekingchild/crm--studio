import { verifyPortalSubscriptions } from './portal-subscriptions.mjs';
import { renewalGateways, verifyRenewals } from './renewals.mjs';
import { verifySubscriptions } from './subscriptions.mjs';
// Exercise the built application with a new in-memory API and synthetic identities per run.
import assert from 'node:assert/strict';
import { paystackReport, flutterwaveReport, paystackPages, flutterwavePages } from './settlement-fixture.mjs';
import { walletWorkbook } from './statement-fixture.mjs';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { chromium } from 'playwright';
import { MemoryNotificationStore } from '../dist/services/notification-store.js';
import { MemoryAutomationStore, AutomationService } from '../dist/services/automation-service.js';
import { MemoryPmStore } from '../dist/services/pm-store.js';
import { createApp } from '../dist/app.js';
import { loadEnv } from '../dist/config/env.js';

const dir = await mkdtemp(join(tmpdir(), 'crm-browser-'));
const notificationStore = new MemoryNotificationStore();
const automationStore = new MemoryAutomationStore();
let operator;
const automationService = new AutomationService(automationStore, {
  pmStore: new MemoryPmStore(async () => ({ workspace: operator.workspace, members: [operator.user] })),
});
// Isolated S3 fixture, without a deployment bucket or any deployment credentials.
const objects = new Map();
const bucket = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  if (!path.startsWith('/demo-bucket/crm-studio/backups/') || !req.headers.authorization?.includes('Credential=demo-id/')) return res.writeHead(403).end();
  if (req.method === 'PUT') {
    const parts = [];
    for await (const part of req) parts.push(part);
    objects.set(path, Buffer.concat(parts));
    return res.writeHead(200).end();
  }
  if (req.method === 'DELETE') {
    objects.delete(path);
    return res.writeHead(204).end();
  }
  const bytes = objects.get(path);
  if (!bytes) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Length': bytes.length }).end(bytes);
});
bucket.listen(0, '127.0.0.1');
await once(bucket, 'listening');
const endpoint = 'http://127.0.0.1:' + bucket.address().port;
const api = createApp({
  paymentGateways: renewalGateways(),
  notificationStore,
  automationStore,
  automationService,
  // All synthetic staff and portal journeys share one loopback address.
  rateLimitDefaultPerMin: 1200,
  env: loadEnv({
    NODE_ENV: 'test',
    PAYSTACK_RENEWALS: 'true',
    BACKUP_S3_ENDPOINT: endpoint,
    BACKUP_S3_ALLOW_HTTP: 'true',
    STORAGE_LOCAL_DIR: dir,
    GOTENBERG_URL: 'http://127.0.0.1:1',
  }),
  pdfRenderer: async () => Buffer.from('%PDF-1.4\n%fixture'),
});
api.get('/assets/*', serveStatic({ root: 'apps/web/dist' }));
api.get('*', serveStatic({ path: 'apps/web/dist/index.html' }));
const server = serve({ fetch: api.fetch, hostname: '127.0.0.1', port: 0 });
await once(server, 'listening');
const baseURL = 'http://127.0.0.1:' + server.address().port;
let browser;
let step = 'launch';
const password = 'Test-' + randomUUID() + 'A1!';
async function request(context, path, data, method = data ? 'POST' : 'GET') {
  const result = await context.request.fetch('/api/v1/' + path, { method, data });
  assert.ok(result.ok(), method + ' ' + path + ' failed with ' + result.status());
  return result.json();
}
try {
  browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || undefined });
  const context = await browser.newContext({ baseURL, viewport: { width: 1366, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  await page.route('**/*', route => (new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort()));
  const button = name => page.getByRole('button', { name, exact: true });
  step = 'owner setup and backup';
  await request(context, 'auth/setup', {
    workspaceName: 'Synthetic QA',
    adminName: 'Example Owner',
    adminEmail: 'owner@example.test',
    password,
    defaultCurrency: 'NGN',
    timezone: 'UTC',
  });
  await page.goto('/settings/backup');
  const findSetting = page.getByRole('searchbox', { name: 'Search settings' });
  await findSetting.fill('invoice pdf');
  await button('Numbering & PDF').waitFor();
  await findSetting.press('Escape');
  await button('Backup & Restore').waitFor();
  await button('Scheduler & Retention').click();
  const destination = page.getByRole('combobox', { name: 'Backup destination' });
  assert.equal(await destination.getByRole('option', { name: 'S3-compatible backup bucket' }).getAttribute('disabled'), '');
  await destination.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  step = 'configure S3 by keyboard and verify a failed draft, edits and activation on mobile';
  const dialog = page.getByRole('dialog', { name: 'Configure S3 backups' });
  await dialog.waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  const field = name => dialog.getByLabel(name, { exact: true });
  await field('Bucket name').fill('demo-bucket');
  await field('Endpoint (optional)').fill(endpoint);
  await dialog.getByRole('combobox', { name: 'Addressing mode' }).selectOption('path');
  await field('Access key ID').fill('invalid');
  await field('Secret access key').fill('synthetic');
  await button('Test connection').click();
  await dialog.getByText(/S3 test failed/).waitFor();
  assert.equal(await button('Activate S3').count(), 0);
  await field('Access key ID').fill('demo-id');
  await button('Test connection').click();
  await button('Activate S3').waitFor();
  await field('Region').fill('auto');
  assert.equal(await button('Activate S3').count(), 0);
  await button('Test connection').click();
  await button('Activate S3').waitFor();
  assert.ok(await dialog.evaluate(n => n.scrollWidth <= n.clientWidth + 1));
  assert.equal(objects.size, 0);
  await button('Activate S3').click();
  await dialog.waitFor({ state: 'detached' });
  await button('Test S3 destination').waitFor();
  await page.reload();
  await button('Scheduler & Retention').click();
  assert.equal(await destination.inputValue(), 's3');
  await button('Configure S3').click();
  await dialog.getByText(/Last verified/).waitFor();
  assert.equal(await field('Access key ID').inputValue(), '');
  assert.equal(await field('Secret access key').inputValue(), '');
  await button('Test connection').click();
  await button('Activate S3').waitFor();
  await button('Cancel').click();
  await page.setViewportSize({ width: 1366, height: 900 });
  step = 'owner S3 backup and validation';
  await button('Backups (0)').click();
  await button('Create Full Backup').click();
  await button('Backups (1)').waitFor();
  assert.equal(objects.size, 1);
  await button('Restore / Migrate').click();
  await page.getByRole('combobox', { name: 'Existing backup' }).selectOption({ index: 1 });
  await button('1. Validate & Preview Archive').click();
  await page.getByText('Checksum Verified', { exact: true }).waitFor();

  step = 'narrow layout and degraded services';
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/settings/health');
  await page.getByText('Background worker', { exact: true }).waitFor();
  await button('Refresh').click();
  await page.getByText('Gotenberg', { exact: true }).waitFor();
  await page.route('**/api/v1/backups', route => route.fulfill({ status: 503, json: { error: 'offline' } }));
  await page.goto('/settings/backup');
  await button('Retry loading').waitFor();
  assert.equal(await button('Create Full Backup').count(), 0);
  await page.unroute('**/api/v1/backups');
  const summary = await request(context, 'backups');
  await page.route('**/api/v1/backups', route =>
    route.fulfill({ json: { ...summary, settings: { ...summary.settings, s3Available: true, destination: 's3' } } }),
  );
  await button('Retry loading').click();
  await button('Scheduler & Retention').click();
  assert.equal(await destination.inputValue(), 's3');
  await button('Test S3 destination').waitFor();
  await page.getByText(/Untested in this session/).waitFor();
  await page.unroute('**/api/v1/backups');
  await page.route('**/api/v1/backups', route =>
    route.fulfill({
      json: {
        runs: [],
        settings: {
          ...summary.settings,
          destination: 's3',
          s3Available: false,
          lastStatus: 'failed',
          lastRunAt: new Date().toISOString(),
          lastError: 'Storage unavailable.',
        },
      },
    }),
  );
  await page.reload();
  await page.getByText('Storage unavailable.', { exact: true }).waitFor();
  assert.ok(await button('Retry backup').isDisabled());
  await button('Review destination').click();
  assert.equal(await destination.inputValue(), 's3');
  await page.unroute('**/api/v1/backups');

  step = 'lead conversion';
  await page.setViewportSize({ width: 1366, height: 900 });
  const { pipeline, stages } = await request(context, 'leads/pipeline');
  await request(context, 'leads', { name: 'Example Prospect', company: 'Sample Alpha', currency: 'NGN', stageId: stages[0].id, pipelineId: pipeline.id });
  await page.goto('/leads');
  await button('Example Prospect').click();
  step = 'schedule a lead activity';
  await button('Add activity').click();
  await page.getByLabel('Next action', { exact: true }).fill('Review the estimate');
  await button('Save activity').click();
  await page.getByText('Review the estimate', { exact: true }).waitFor();
  const converted = page.waitForResponse(r => r.url().endsWith('/convert') && r.status() === 201);
  await page.getByRole('button', { name: /^Convert to Customer/ }).click();
  const { customer } = await (await converted).json();
  await button('Open Customer 360°').waitFor();

  step = 'customer timeline and repeat opportunities';
  await button('Open Customer 360°').click();
  await page.locator('.tabs').getByRole('button', { name: 'Timeline', exact: true }).click();
  await page.getByRole('link', { name: 'Review the estimate' }).waitFor();
  await button('Activities').click();
  await button('New opportunity').click();
  await page.getByLabel('Opportunity name').fill('Support renewal');
  await page.getByLabel('Opportunity value').fill('500');
  await button('Create opportunity').click();
  await button('Qualify').click();
  await button('Advance').waitFor();
  await page.goto('/leads');
  await button('Forecast').click();
  await page.getByRole('link', { name: 'Support renewal' }).waitFor();
  await button('Pipelines').click();
  await page.getByLabel('New pipeline name').fill('Renewals');
  await button('Create pipeline').click();
  await page.getByRole('heading', { name: 'Renewals', exact: true }).waitFor();
  await page.reload();
  await page.getByRole('heading', { name: 'Renewals', exact: true }).waitFor();
  await button('Routing').click();
  await button('Preview distribution').click();
  await button('Apply rules').waitFor();
  await page.goto('/customers');
  await button('Saved views').click();
  await button('Select page').click();
  await page.getByLabel('Tag', { exact: true }).fill('Review');
  await button('Preview changes').click();
  await button('Apply to 1').click();
  await page.getByText('Sample Alpha · updated').waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/customers/' + customer.id + '?tab=activities');
  await button('Edit or complete').click();
  await page.locator('select[name=status]').selectOption('completed');
  await button('Save activity').click();
  await page.getByText(/follow-up .* completed/).waitFor();
  await page.setViewportSize({ width: 1366, height: 900 });

  step = 'customer duplicate review';
  const duplicate = await request(context, 'customers', { companyName: 'SAMPLE ALPHA.', website: 'https://example.test' });
  await button('Duplicates').click();
  await page.getByRole('combobox', { name: /Keep Sample Alpha/ }).selectOption(duplicate.customer.id);
  await page.getByLabel('Copy website').check();
  await button('Preview merge').click();
  await button('Confirm merge into Sample Alpha').click();
  await page.getByText('Customers merged.').waitFor();
  assert.equal((await request(context, 'customers/' + customer.id)).customer.website, 'https://example.test');

  step = 'cross-page selection';
  await request(context, 'data/import/customers', {
    csvText: ['Company Name', ...Array.from({ length: 20 }, (_, i) => 'Test client ' + String(i + 1).padStart(2, '0'))].join('\n'),
    mapping: { companyName: 'Company Name' },
    dryRun: false,
  });
  await page.goto('/customers');
  await button('Saved views').click();
  await page.getByLabel('Select Sample Alpha', { exact: true }).check();
  await page.locator('.sales').getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByLabel('Select Test client 20', { exact: true }).check();
  await page.getByLabel('Tag', { exact: true }).fill('Cross-page');
  await button('Preview changes').click();
  await button('Apply to 2').click();
  await page.getByText('Test client 20 · updated').waitFor();
  const labels = (await request(context, 'sales/overview')).labels;
  assert.equal(labels.filter(l => l.tags.includes('Cross-page')).length, 2);

  step = 'invoice and settlement';
  const { invoice } = await request(context, 'invoices', {
    customerId: customer.id,
    status: 'sent',
    currency: 'NGN',
    items: [{ name: 'Services', quantity: 1, unit: 'day', unitPriceMinor: 25000 }],
  });
  await page.goto('/invoices');
  const row = page.getByRole('row').filter({ hasText: invoice.invoiceNumber });
  await row.waitFor();
  const paid = await request(context, 'payments/manual', { invoiceId: invoice.id, method: 'cash', amountMinor: 25000, reference: 'QA-receipt' });
  assert.equal(paid.invoice.balanceDueMinor, 0);
  await page.reload();
  await row.getByText('paid', { exact: true }).waitFor();
  await row.click();
  const trail = page.getByRole('region', { name: 'Recent activity' });
  await trail.getByText('Created', { exact: true }).waitFor();
  await trail.getByText('Payment recorded', { exact: true }).waitFor();
  await page.getByText(/Posting account.*4100/).waitFor();

  step = 'payment dates, sorting and receipt protections';
  await page.goto('/payments');
  await page.getByLabel('Payment dates').selectOption('lastMonth');
  await page.getByText('Try a different date range or clear the search and status filters.').waitFor();
  await page.getByLabel('Payment dates').selectOption('7');
  await page.getByLabel('Sort payments').selectOption('amountMinor:asc');
  const receiptRow = page.getByRole('row').filter({ hasText: invoice.invoiceNumber });
  await receiptRow.getByRole('button', { name: 'Edit', exact: true }).click();
  assert.equal(await button('Save correction').isDisabled(), true);
  await page.getByLabel('Reason for correction').fill('Check the recorded receipt');
  assert.equal(await button('Save correction').isEnabled(), true);
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await receiptRow.getByRole('button', { name: 'Delete', exact: true }).click();
  assert.equal(await button('Delete payment').isDisabled(), true);
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();

  step = 'bank statement validation and import';
  const { accounts } = await request(context, 'accounting/accounts');
  const bankAccount = accounts.find(account => account.systemKey === 'bank');
  const { journal } = await request(context, 'accounting/journals', {
    requestId: randomUUID(),
    postingDate: '2026-01-10',
    memo: 'QA-1',
    lines: [
      { accountId: bankAccount.id, debitMinor: 25000 },
      { accountId: accounts.find(account => account.systemKey === 'clearing').id, creditMinor: 25000 },
    ],
  });
  await request(context, 'accounting/journals/' + journal.id + '/post', {});
  await page.goto('/accounting');
  await button('Bank reconciliation').click();
  await button('Import file').click();
  await page.getByLabel('Start date').fill('2026-01-01');
  await page.getByLabel('End date').fill('2026-01-31');
  await page.getByLabel('Opening balance').fill('0');
  await page.getByLabel('Closing balance').fill('250');
  const upload = currency =>
    page.getByLabel('CSV file').setInputFiles({
      name: 'bank.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('Date,Reference,Debit,Credit,Currency\n2026-01-10,QA-1,,250,' + currency),
    });
  await upload('USD');
  await button('Preview statement').click();
  const download = page.waitForEvent('download');
  await button('Download rejected rows').click();
  assert.equal((await download).suggestedFilename(), 'rejected-statement-rows.csv');
  assert.equal(await button('Import statement').count(), 0);
  await upload('NGN');
  await button('Toggle theme').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await button('Preview statement').focus();
  await page.keyboard.press('Enter');
  await button('Import statement').click();
  await page.getByText('2026-01-01 – 2026-01-31', { exact: true }).waitFor();
  step = 'manual bank reconciliation';
  const fitsMobile = () => page.locator('.accounting-page').evaluate(el => el.scrollWidth <= el.clientWidth + 1);
  assert.ok(await fitsMobile(), 'Statement list should fit a mobile screen');
  step = 'payout preview, save, reload and bank suggestion';
  await button('Settlements').click();
  const uploadPayout = async report => {
    await page.getByLabel('Settlement JSON').setInputFiles({ name: 'payout.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(report)) });
    await button('Preview payout').press('Enter');
  };
  await button('Import payout').click();
  const badReport = paystackReport();
  badReport.settlement.effective_amount = 123;
  await uploadPayout(badReport);
  await page.getByText(/Calculated net differs/).waitFor();
  assert.equal(await button('Save for review').count(), 0);
  await uploadPayout(paystackReport());
  await page.getByText('2 movements need review').waitFor();
  assert.ok(await fitsMobile(), 'Payout preview should fit a mobile screen');
  await button('Save for review').click();
  const suggestion = page.getByRole('button', { name: /Review bank line/ });
  await suggestion.waitFor();
  await page.reload();
  await suggestion.click();
  step = 'confirm bank match from settlement';
  await button('Confirm match').click();
  await button('Sign off reconciliation').waitFor();
  assert.ok(await fitsMobile(), 'Review should fit a mobile screen');
  await button('Sign off reconciliation').click();
  await page.getByText(/Signed off by/).waitFor();
  await button('Back to payout').click();
  await button('Recheck links').click();
  await page.getByText(/No available exact bank line/).waitFor();
  await button('All payouts').click();
  await page.getByText('Active payouts by currency').waitFor();
  assert.ok(await fitsMobile(), 'Payout totals should fit a mobile screen');
  await button('Import payout').click();
  step = 'native Paystack response pages and duplicate recognition';
  const file = (payload, i = 0) => ({ name: 'page-' + i + '.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(payload)) });
  const native = paystackPages();
  await page.getByRole('combobox', { name: 'Paystack files' }).selectOption('separate');
  await page.getByLabel('Payout ID').fill('501');
  await page.getByLabel('Settlement list JSON').setInputFiles(file(native.summary));
  await page.getByLabel('Transaction pages', { exact: true }).setInputFiles(file(native.pages[0]));
  await button('Preview payout').click();
  await page.getByText(/Select every Paystack transactions page/).waitFor();
  await page.getByLabel('Transaction pages', { exact: true }).setInputFiles(native.pages.reverse().map(file));
  await button('Preview payout').click();
  await button('Open saved payout').waitFor();
  assert.ok(await fitsMobile(), 'Multi-file preview should fit a mobile screen');
  step = 'Flutterwave detail pages and date warning';
  await page.getByRole('combobox', { name: 'Gateway' }).selectOption('flutterwave');
  await uploadPayout(flutterwaveReport());
  await page.getByText('Flutterwave · 502').waitFor();
  await page.getByLabel('Settlement JSON').setInputFiles(flutterwavePages().map(file));
  await button('Preview payout').click();
  await page.getByText(/provider supplied only a due date/).waitFor();
  await button('Save for review').click();
  await page.getByText(/Bank suggestions require a confirmed processing date/).waitFor();
  await button('All payouts').click();
  await page.getByText('Due 2026-01-12').waitFor();
  await page.getByRole('row').filter({ hasText: 'Flutterwave' }).filter({ hasText: 'USD' }).first().waitFor();
  await button('Bank reconciliation').click();
  await page.reload();
  await button('Review').click();
  await page.getByText(/Signed off by/).waitFor();
  await page.setViewportSize({ width: 1366, height: 900 });

  step = 'XLSX mapping and overlap warning';
  await button('All statements').click();
  await button('Import file').click();
  await page.getByLabel('File format').selectOption('xlsx');
  await page.getByLabel('Account sheet').selectOption('savings');
  await page.getByLabel('Use date from').selectOption('transaction');
  await page.getByText('Save mapping for this workspace', { exact: true }).click();
  await page.getByLabel('Preset name').fill('Monthly savings');
  await button('Save preset').click();
  await page.getByText('Workspace preset saved.').waitFor();
  await page.reload();
  await button('Import file').click();
  await page.getByLabel('Workspace preset').selectOption({ label: 'Monthly savings · XLSX' });
  assert.equal(await page.getByLabel('Account sheet').inputValue(), 'savings');
  assert.equal(await page.getByLabel('Use date from').inputValue(), 'transaction');
  await page.getByLabel('XLSX workbook').setInputFiles({
    name: 'check.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: walletWorkbook({ savings: true, balance: '--' }),
  });
  await button('Preview statement').click();
  const issues = page.waitForEvent('download');
  await button('Download balance issues').click();
  assert.equal((await issues).suggestedFilename(), 'statement-balance-issues.csv');
  assert.equal(await button('Import statement').count(), 0);
  const chooseWorkbook = () =>
    page.getByLabel('XLSX workbook').setInputFiles({
      name: 'example.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: walletWorkbook({ savings: true }),
    });
  await chooseWorkbook();
  await button('Preview statement').click();
  await page.getByText('000000000000000000000001', { exact: true }).waitFor();
  await button('Import statement').click();
  await page.getByText('2026-12-01 – 2026-12-31', { exact: true }).waitFor();
  await button('Import file').click();
  await page.getByLabel('Workspace preset').selectOption({ label: 'Monthly savings · XLSX' });
  await chooseWorkbook();
  await button('Preview statement').click();
  await button('View existing statement').waitFor();
  assert.equal(await button('Import statement').count(), 0);

  step = 'shared inbox and private mentions';
  const { contact: inboxContact } = await request(context, 'customers/' + customer.id + '/contacts', {
    firstName: 'Inbox',
    lastName: 'Client',
    email: 'inbox-client@example.test',
  });
  await request(context, 'tickets', {
    customerId: customer.id,
    contactId: inboxContact.id,
    subject: 'Example conversation',
    description: 'Synthetic support question',
  });
  operator = await request(context, 'auth/me');
  const mailConfig = {
    provider: 'smtp',
    enabled: true,
    fromName: 'QA',
    fromEmail: 'qa@example.test',
    replyTo: '',
    smtpHost: '',
    smtpUser: '',
    smtpPort: 465,
    smtpSecure: true,
    apiKeyEnc: null,
    smtpPassEnc: null,
    sesRegion: '',
    sesAccessKeyId: '',
    sesSecretAccessKeyEnc: null,
  };
  await notificationStore.upsertEmailConfig(operator.workspace.id, mailConfig);
  await page.goto('/helpdesk');
  await button('Shared inbox').focus();
  await page.keyboard.press('Enter');
  await page.getByRole('searchbox', { name: 'Search conversations' }).fill('Synthetic support');
  await page.getByLabel('Inbox assignee').selectOption({ label: 'Example Owner' });
  await page.getByLabel('Mention a teammate').selectOption({ label: 'Example Owner' });
  await page.getByPlaceholder('Only staff can see this note').fill('Private review');
  await button('Add private note').click();
  await page.locator('.inbox-message.internal').getByText('Private review', { exact: true }).waitFor();
  await page.getByText('Reply by email to inbox-client@example.test').click();
  await page.getByLabel('Canned reply').locator('option').nth(1).waitFor({ state: 'attached' });
  await page.getByLabel('Canned reply').selectOption({ index: 1 });
  assert.ok(await page.getByLabel('Email reply').inputValue());
  await page.getByLabel('Email reply').fill('Public response');
  assert.equal(await button('Send email reply').isEnabled(), true);
  await page.getByLabel('Send later').check();
  await page.getByLabel('Delivery time').fill('2099-11-02T14:30');
  await button('Preview reply').click();
  await button('Schedule reply').click();
  await button('Cancel scheduled reply').click();
  await button('Cancel scheduled reply').waitFor({ state: 'detached' });
  await notificationStore.upsertEmailConfig(operator.workspace.id, { ...mailConfig, enabled: false });
  await page.getByText('Convert conversation', { exact: true }).click();
  await button('Create lead').click();
  await page.getByText('Linked lead', { exact: true }).waitFor();
  await page.getByText('Convert conversation', { exact: true }).click();
  await page.getByLabel('Conversation queue').selectOption('mentions');
  await button('Toggle theme').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.inbox-message.internal').getByText('@Example Owner').waitFor();
  assert.ok(await page.locator('.inbox-thread').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await page.setViewportSize({ width: 1366, height: 900 });
  await button('Toggle theme').click();
  step = 'workflow drafts, safe simulation and rollback';
  const { roles } = await request(context, 'roles');
  const admin = roles.find(r => r.key === 'admin');
  const independent = await expenseReviewer('WorkflowReviewer');
  await page.goto('/settings/automations');
  await page.getByText(/Workflow approval policies/).click();
  await page.getByLabel('Policy name').fill('Independent check');
  await page.getByLabel('Responsible reviewer').selectOption(independent.member.id);
  await button('Create approval policy').click();
  await button('Edit policy').waitFor();
  await button('New Automation Rule').click();
  const ruleName = page.getByPlaceholder('e.g. Escalate Urgent Tickets to Admins');
  await ruleName.fill('Demo workflow');
  await page.getByLabel('Enable branches and waits').check();
  await page.getByLabel('Wait before step (minutes)').fill('30');
  await page.getByLabel('Approval before this action').selectOption({ index: 1 });
  await page.getByLabel('Request for the reviewer').fill('Check this notification');
  await page.getByText('Simulate unsaved changes', { exact: true }).click();
  await button('Run simulation').click();
  await page.getByText('Conditions matched', { exact: true }).waitFor();
  assert.equal((await request(context, 'automations/runs')).runs.length, 0);
  await button('Save draft').click();
  await button('Publish and enable').click();
  await page.getByText('v1 · Active', { exact: true }).waitFor();
  await button('Edit').click();
  await ruleName.fill('Edited workflow');
  await button('Save draft').click();
  await button('Publish draft').click();
  await page.getByText('v2 · Active', { exact: true }).waitFor();
  await page.getByText('Version history (1 previous)', { exact: true }).click();
  page.once('dialog', dialog => dialog.accept());
  await button('Restore v1').click();
  await page.getByText('v3 · Active', { exact: true }).waitFor();
  await request(context, 'tickets', { customerId: customer.id, subject: 'Delayed follow-up', description: 'Resume fixture' });
  await page.getByRole('button', { name: /Execution History/ }).click();
  await page.getByText('Demo workflow · v3', { exact: true }).waitFor();
  page.once('dialog', dialog => dialog.accept());
  await button('Cancel run').click();
  await page.getByText('cancelled', { exact: true }).waitFor();
  await request(context, 'tickets', { customerId: customer.id, subject: 'Approval fixture', description: 'Wait for approval' });
  await automationService.flows.tick(operator.workspace.id, new Date(Date.now() + 31 * 60000));
  const reviewerPage = await independent.client.newPage();
  reviewerPage.setDefaultTimeout(10000);
  await reviewerPage.goto('/settings/automations');
  await reviewerPage.getByText('Check this notification', { exact: true }).waitFor();
  await reviewerPage.getByLabel('Decision note').fill('Reviewed');
  await reviewerPage.getByRole('button', { name: 'Approve action' }).click();
  await reviewerPage.getByText('No pending approvals.', { exact: true }).waitFor();
  await independent.client.close();
  await automationService.flows.tick(operator.workspace.id, new Date(Date.now() + 32 * 60000));
  await button('Refresh runs').click();
  await page.getByText('completed', { exact: true }).waitFor();
  await page.getByRole('button', { name: /Workflows \(/ }).click();
  await button('Pause').click();
  await page.getByText('v3 · Paused', { exact: true }).waitFor();

  step = 'two separate portal accounts';
  const other = await request(context, 'customers', { companyName: 'Sample Beta', currency: 'NGN' });
  for (const account of [customer, other.customer]) {
    const email = account.id + '@example.test';
    const { contact } = await request(context, 'customers/' + account.id + '/contacts', { firstName: 'Example', lastName: 'Contact', email, isPrimary: true });
    await request(context, 'contacts/' + contact.id + '/portal', { portalEnabled: true, password, permissions: { invoices: true } }, 'PUT');
    const client = await browser.newContext({ baseURL });
    await request(client, 'portal/auth/login', { email, password });
    const list = await request(client, 'portal/invoices');
    assert.deepEqual(
      list.invoices.map(i => i.id),
      account.id === customer.id ? [invoice.id] : [],
    );
    assert.equal((await client.request.get('/api/v1/backups')).status(), 401);
    const portal = await client.newPage();
    await portal.goto('/portal');
    await portal.getByRole('button', { name: 'Invoices & Payments' }).click();
    await portal.getByRole('button', { name: 'Portal help' }).click();
    await portal.getByRole('heading', { name: 'Pay an invoice and find a receipt' }).waitFor();
    await portal.getByLabel('Search help').fill('posting account');
    await portal.getByText(/No matching guide/).waitFor();
    await portal.getByRole('button', { name: 'Close help' }).click();
    assert.equal(
      list.invoices.some(i => 'postingAccountId' in i),
      false,
    );
    assert.equal((await client.request.get('/api/v1/document-activity/invoices/' + invoice.id)).status(), 401);
    await portal
      .getByRole('heading', { name: 'Invoices', exact: true })
      .locator('xpath=following-sibling::section[1]')
      .getByText(account.id === customer.id ? invoice.invoiceNumber : 'No invoices yet.', { exact: true })
      .waitFor({ timeout: 10000 });
    await client.close();
  }

  step = 'configure sequential expense reviews';

  async function expenseReviewer(name) {
    const email = name + '@example.test';
    const { temporaryPassword, member } = await request(context, 'members/invite', { email, name, roleId: admin.id });
    const client = await browser.newContext({ baseURL });
    await request(client, 'auth/login', { email, password: temporaryPassword });
    return { client, member };
  }
  const requester = await expenseReviewer('Requester');
  const finance = await expenseReviewer('Finance');
  await page.goto('/expenses');
  await button('Approval inbox').click();
  await button('Configure policy').click();
  await button('Add band').click();
  await page.getByLabel('Step 1', { exact: false }).selectOption({ label: 'Example Owner · Owner' });
  await button('Add step').click();
  await page.getByLabel('Step 2', { exact: false }).selectOption('role/' + admin.id);
  await page.setViewportSize({ width: 390, height: 844 });
  await button('Save policy').focus();
  await page.keyboard.press('Enter');
  await page.getByText('No expenses need your review.').waitFor();
  const { expense: claim } = await request(requester.client, 'expenses', {
    title: 'Site transport',
    vendor: 'Sample Transport',
    reference: 'TR-405',
    notes: 'Client site visit with the installation team',
    reimbursable: true,
    taxName: 'VAT',
    taxRateBps: 750,
    currency: 'NGN',
    amountMinor: 450000,
    expenseDate: '2026-12-01',
  });
  step = 'inspect an expense without changing its status';
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.reload();
  const viewExpense = page.getByRole('row').filter({ hasText: 'Site transport' }).getByRole('button', { name: 'View', exact: true });
  await viewExpense.click();
  const detail = page.getByRole('dialog', { name: 'Expense details' });
  await detail.getByText('Client site visit with the installation team').waitFor();
  await detail.getByText('TR-405', { exact: true }).waitFor();
  await detail.getByText('No receipt attached').waitFor();
  await detail.getByText('₦337.50', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await detail.waitFor({ state: 'hidden' });
  assert.ok(await viewExpense.evaluate(el => document.activeElement === el));
  assert.equal((await request(context, 'expenses/' + claim.id)).expense.status, 'submitted');
  step = 'inspect the attached receipt as the submitter';
  const claimPath = 'expenses/' + claim.id;
  const receipt = { fileName: 'transport.pdf', mimeType: 'application/pdf', dataBase64: Buffer.from('%PDF-1.4\n%fixture').toString('base64') };
  const attached = await request(requester.client, claimPath + '/receipt', receipt);
  assert.equal(attached.expense.status, 'draft');
  await request(requester.client, claimPath + '/status', { status: 'submitted' });
  const submitterPage = await requester.client.newPage();
  submitterPage.setDefaultTimeout(10000);
  await submitterPage.goto('/expenses');
  await submitterPage.getByRole('button', { name: 'View', exact: true }).click();
  const readOnly = submitterPage.getByRole('dialog', { name: 'Expense details' });
  const attachment = readOnly.getByRole('link', { name: 'View receipt · transport.pdf' });
  await attachment.waitFor();
  assert.equal(await attachment.getAttribute('href'), '/api/v1/' + claimPath + '/receipt');
  assert.equal(await readOnly.getByRole('button', { name: /Approve|Reject|Delegate/ }).count(), 0);
  await submitterPage.close();
  step = 'approve from the expense details at phone width';
  await page.setViewportSize({ width: 390, height: 844 });
  await button('Approval inbox').click();
  await page.getByText('Step 1 of 2 · v1').waitFor();
  await button('Toggle theme').click();
  assert.ok(
    await page
      .locator('.expense-review')
      .first()
      .evaluate(el => el.scrollWidth <= el.clientWidth + 1),
  );
  await button('View').click();
  await detail.getByText('Sample Transport', { exact: true }).waitFor();
  await detail.getByRole('link', { name: 'View receipt · transport.pdf' }).waitFor();
  assert.ok(await detail.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await detail.getByRole('button', { name: 'Approve step' }).click();
  await detail.waitFor({ state: 'hidden' });
  await page.getByText('No expenses need your review.').waitFor();
  const pending = await request(finance.client, 'expenses/approvals');
  assert.equal(pending.items[0].expense.status, 'submitted');
  const finalReview = await request(finance.client, 'expenses/' + claim.id + '/status', {
    status: 'approved',
    reviewToken: pending.items[0].expense.approval.token,
  });
  assert.equal(finalReview.expense.status, 'approved');
  await button('All expenses').click();
  await viewExpense.click();
  await detail.getByText('Approval history', { exact: true }).waitFor();
  await detail.getByText('Step approved', { exact: true }).waitFor();
  assert.equal(await detail.getByRole('button', { name: 'Approve step' }).count(), 0);
  await detail.getByRole('button', { name: 'Close' }).click();
  step = 'configure credit review and execute once as the original requester';
  await page.goto('/finance-approvals');
  await button('Credit issuance · Off').click();
  await button('Add band').click();
  await page.getByLabel('Step 1', { exact: false }).selectOption({ label: 'Example Owner · Owner' });
  await button('Save policy').click();
  await button('Credit issuance · v1').waitFor();
  const creditInput = {
    customerId: customer.id,
    currency: 'NGN',
    reason: 'Revised transport charge',
    items: [{ name: 'Transport', description: 'Return journey', quantity: 1, unitPriceMinor: 4500 }],
  };
  const held = await requester.client.request.post('/api/v1/credit-notes', { data: creditInput });
  assert.equal(held.status(), 409);
  assert.equal((await held.json()).code, 'FINANCE_APPROVAL_REQUIRED');
  await button('Refresh').click();
  await page.getByText('Revised transport charge', { exact: true }).waitFor();
  step = 'view credit details on mobile and approve inside the dialog';
  const viewCredit = button('View');
  await viewCredit.click();
  const transaction = page.getByRole('dialog', { name: 'Transaction details' });
  await transaction.getByText('Return journey', { exact: true }).waitFor();
  await transaction.getByText('1 × ₦45.00', { exact: true }).waitFor();
  assert.ok(await transaction.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await page.keyboard.press('Escape');
  await transaction.waitFor({ state: 'hidden' });
  assert.ok(await viewCredit.evaluate(el => document.activeElement === el));
  assert.equal((await request(context, 'finance-approvals')).requests[0].status, 'pending');
  await viewCredit.click();
  await transaction.getByRole('button', { name: 'Approve step' }).click();
  await transaction.waitFor({ state: 'hidden' });
  await page.getByText('Approved', { exact: true }).waitFor();
  assert.equal(await button('Execute approved action').count(), 0);
  const requesterPage = await requester.client.newPage();
  requesterPage.setDefaultTimeout(10000);
  await requesterPage.goto('/finance-approvals');
  await requesterPage.getByRole('button', { name: 'Execute approved action' }).click();
  await requesterPage.getByRole('button', { name: 'Confirm execution' }).click();
  await requesterPage.getByText('No matching requests.').waitFor();
  await requesterPage.getByLabel('Filter requests').selectOption('all');
  await requesterPage.getByText('Approval used', { exact: true }).waitFor();
  await requesterPage.getByRole('button', { name: 'View', exact: true }).click();
  const history = requesterPage.getByRole('dialog', { name: 'Transaction details' });
  await history.getByText('Return journey', { exact: true }).waitFor();
  assert.equal(await history.getByRole('button', { name: 'Approve step' }).count(), 0);
  await history.getByRole('button', { name: 'Close' }).click();
  assert.equal((await request(context, 'credit-notes')).creditNotes.filter(note => note.reason === creditInput.reason).length, 1);
  step = 'create a supplier and order at mobile width';
  await request(context, 'expenses/approvals/policy', { version: 1, bands: [] }, 'PUT');
  await page.goto('/procurement');
  await button('New supplier').click();
  const purchaseDialog = page.getByRole('dialog');
  await purchaseDialog.getByLabel('Supplier name').fill('Sample Framing');
  const supplierCurrency = purchaseDialog.getByRole('combobox', { name: 'Currency' });
  assert.equal(await supplierCurrency.inputValue(), 'NGN');
  await supplierCurrency.selectOption({ label: 'USD ($)' });
  await supplierCurrency.selectOption({ label: 'NGN (₦)' });
  const pickDate = async (label, preset) => {
    await button(label).click();
    const calendar = page.getByRole('dialog', { name: 'Date selection calendar' });
    await calendar.getByRole('button', { name: preset, exact: true }).click();
    await calendar.waitFor({ state: 'hidden' });
  };
  await button('Joining date').click();
  await page.keyboard.press('Escape');
  await pickDate('Joining date', 'Today');
  const joined = await button('Joining date').innerText();
  await purchaseDialog.getByLabel('Billing email').fill('billing@example.test');
  await purchaseDialog.getByLabel('Country dial code').selectOption('+233');
  const supplierPhone = purchaseDialog.getByLabel('Phone (International)');
  await supplierPhone.fill('12');
  assert.ok(await button('Save supplier').isDisabled());
  await supplierPhone.fill('024 555 0123');
  assert.ok(await purchaseDialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await button('Save supplier').click();
  await page.getByText('Joined ' + joined, { exact: true }).waitFor();
  assert.equal(await page.getByRole('link', { name: '+233245550123' }).getAttribute('href'), 'tel:+233245550123');
  assert.equal(await page.getByRole('link', { name: 'billing@example.test' }).getAttribute('href'), 'mailto:billing@example.test');
  await button('New order').click();
  await pickDate('Order date', 'Today');
  await pickDate('Expected delivery', '+7d');
  await purchaseDialog.getByLabel('Item 1').fill('Picture frames');
  await purchaseDialog.getByLabel('Quantity').fill('10');
  await purchaseDialog.getByLabel('Unit price (NGN)').fill('20.00');
  await button('Create order').click();
  await button('Receive items').click();
  await pickDate('Delivery date', 'Today');
  await purchaseDialog.getByLabel('Delivery reference').fill('DN-1');
  await purchaseDialog.getByLabel('Receive now').fill('6');
  assert.ok(await purchaseDialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await button('Record delivery').click();
  await page.getByText('Partly received', { exact: true }).waitFor();
  step = 'record an invoice with a price variance';
  await button('New bill').click();
  await pickDate('Invoice date', 'Today');
  await pickDate('Due date', 'Net 14');
  await purchaseDialog.getByLabel('Supplier invoice number').fill('FR-101');
  assert.equal(await purchaseDialog.getByLabel('Bill quantity').inputValue(), '6');
  await purchaseDialog.getByLabel('Unit price (NGN)').fill('22.00');
  await button('Submit bill').click();
  await page.getByText('Variance review', { exact: true }).waitFor();
  assert.ok(await page.locator('.purchasing').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  step = 'independently review the bill variance';
  await requesterPage.goto('/procurement');
  await requesterPage.getByRole('button', { name: 'Bills', exact: true }).click();
  await requesterPage.getByRole('button', { name: 'View', exact: true }).click();
  const reviewBill = requesterPage.getByRole('dialog', { name: 'Expense details' });
  await reviewBill.getByText(/Unit price .* ordered/).waitFor();
  const acceptVariance = reviewBill.getByRole('button', { name: 'Accept variance and approve' });
  assert.ok(await acceptVariance.isDisabled());
  await reviewBill.getByLabel(/Reason for accepting/).fill('Agreed finish upgrade');
  await acceptVariance.click();
  await reviewBill.waitFor({ state: 'hidden' });
  step = 'pay an approved bill and verify the supplier statement';
  await page.setViewportSize({ width: 1366, height: 900 });
  await button('Refresh').click();
  await button('Go to payment').click();
  await button('Record vendor payment').click();
  await pickDate('Posting date', 'Today');
  await purchaseDialog.getByLabel(/Amount .*minor units/).fill('3200');
  await purchaseDialog.getByLabel('Reference').fill('FR-PAY');
  await button('Record payment').click();
  await purchaseDialog.waitFor({ state: 'hidden' });
  await page.goto('/procurement');
  await button('Statement').click();
  await page.locator('.bill-row').filter({ hasText: 'FR-PAY' }).getByText('₦100.00', { exact: true }).waitFor();
  step = 'review and save a Nigerian tax example without posting';
  await page.goto('/accounting?tab=tax');
  const taxPage = page.locator('.accounting-page .tax-review');
  await taxPage.getByText('Posting disabled').waitFor();
  await taxPage.getByText('₦2,500.00', { exact: true }).first().waitFor();
  await taxPage.getByLabel('Credit (%)').fill('20');
  await taxPage.getByLabel('Reverse payment').check();
  await taxPage.getByText('₦196,000.00', { exact: true }).first().waitFor();
  await button('Save review version').click();
  await taxPage.getByText('Version 1 of 1').waitFor();
  await taxPage.getByText('Payment reversal', { exact: true }).first().waitFor();
  const [csvFile] = await Promise.all([page.waitForEvent('download'), button('Export sample CSV').click()]);
  assert.match(csvFile.suggestedFilename(), /NGN-sample-v1/);
  await page.emulateMedia({ media: 'print' });
  await page.locator('.tax-print').getByText('Journal preview · Unposted').waitFor();
  assert.ok((await page.pdf({ format: 'A4' })).length > 2000);
  await page.emulateMedia({ media: 'screen' });
  await button('Toggle theme').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await button('New version').focus();
  await page.keyboard.press('Enter');
  await taxPage.getByLabel('Withholding rate (%)').fill('2');
  await taxPage.getByLabel('Reverse payment').uncheck();
  assert.ok(await taxPage.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await button('Save review version').click();
  await taxPage.getByText('Version 2 of 2').waitFor();
  await button('Previous version').click();
  await taxPage.getByText('Version 1 of 2').waitFor();
  await taxPage.getByText('Payment reversal', { exact: true }).first().waitFor();
  step = 'approve and activate NGN tax rules independently';
  await page.setViewportSize({ width: 1366, height: 900 });
  await taxPage.getByLabel('Decision reason').fill('Checked test amounts');
  await button('Request approval').click();
  await taxPage.getByText(/awaits independent approval/).waitFor();
  await requesterPage.goto('/accounting?tab=tax');
  await requesterPage.getByRole('button', { name: 'Previous version' }).click();
  await requesterPage.getByLabel('Decision reason').fill('Validated test cases');
  await requesterPage.getByRole('button', { name: 'Approve rules' }).click();
  await requesterPage.getByText(/Approved version 1/).waitFor();
  await button('Refresh status').click();
  await button('Enable live posting').waitFor();
  await taxPage.getByLabel('Decision reason').fill('Test only');
  await button('Enable live posting').click();
  await taxPage.getByText('Live posting · v1').waitFor();
  step = 'issue a taxable invoice and record the withheld share';
  await page.goto('/invoices');
  await button('NGN tax invoice').click();
  const issue = page.getByRole('dialog', { name: 'NGN tax invoice' });
  await issue.getByText('Search & select customer…').click();
  await page
    .getByRole('listbox')
    .getByText(/Sample Beta/)
    .first()
    .click();
  await issue.getByLabel('Item 1').fill('Test line');
  await issue.getByLabel('Amount (NGN)').fill('100000');
  await issue.getByLabel('Withhold on payment').check();
  await issue.getByText(/₦102,500.00/).waitFor();
  await button('Issue tax invoice').click();
  await page.getByText('Tax v1', { exact: true }).waitFor();
  await page.locator('button').filter({ hasText: 'Record Payment' }).last().click();
  await page.getByText('Bank receipt ₦102,500.00').waitFor();
  await page.getByPlaceholder(/NIP-8849201/).fill('TEST-WHT');
  await button('Record & Issue Receipt').click();
  await page.getByPlaceholder(/NIP-8849201/).waitFor({ state: 'hidden' });
  await page.goto('/payments');
  await page.getByRole('row').filter({ hasText: 'TEST-WHT' }).getByRole('button', { name: 'View', exact: true }).click();
  await page.getByLabel('Certificate number').fill('TEST-CERT');
  await button('Record certificate').click();
  await page.getByText(/Certificate TEST-CERT/).waitFor();
  await page.goto('/accounting?tab=tax');
  await button('Previous version').click();
  await taxPage.getByLabel('Decision reason').fill('End test');
  await button('Disable live posting').click();
  await taxPage.getByText('Posting disabled').waitFor();
  step = 'close a reviewed period, inspect its trial balance and reopen it';
  await button('Period close').click();
  const period = page.locator('.period-close');
  await button('Run checklist').click();
  await period.getByText('Unsettled payments', { exact: true }).waitFor();
  const exception = period.getByLabel('Exception review and follow-up');
  if (await exception.isVisible()) await exception.fill('Follow up with the processor and finish statement review.');
  await period.getByLabel('Closing reason').fill('Reviewed the month');
  await button('Close period').click();
  await button('View snapshot').click();
  await period.getByText('Reviewed the month', { exact: true }).waitFor();
  const [snapshotCsv] = await Promise.all([page.waitForEvent('download'), button('Export snapshot').click()]);
  assert.match(snapshotCsv.suggestedFilename(), /trial-balance-.*-v1.csv/);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await period.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await button('Reopen period').click();
  assert.equal(await button('Confirm reopening').isDisabled(), true);
  await period.getByLabel('Reopening reason').fill('Correct the accrual');
  await button('Confirm reopening').click();
  await period.getByText('Correct the accrual', { exact: true }).waitFor();
  await period.getByText('All periods are open', { exact: true }).waitFor();
  await page.reload();
  await period.getByText('Reviewed the month', { exact: true }).waitFor();
  step = 'review USD receipts, revalue and verify the reversal';
  await page.setViewportSize({ width: 1366, height: 900 });
  const { invoice: foreign } = await request(context, 'invoices', {
    customerId: customer.id,
    status: 'sent',
    currency: 'USD',
    exchangeRateMicros: 1500000000,
    items: [{ name: 'FX services', quantity: 1, unitPriceMinor: 10000 }],
  });
  await page.goto('/invoices');
  await page.getByRole('row').filter({ hasText: foreign.invoiceNumber }).first().click();
  await page.locator('button').filter({ hasText: 'Record Payment' }).last().click();
  const modal = page.locator('form.fx-modal');
  await modal.getByLabel('Amount (USD)', { exact: true }).fill('40');
  await modal.getByLabel(/Settlement rate/).fill('1600');
  await modal.getByText(/Exchange gain ₦4,000.00/).waitFor();
  await button('Record & Issue Receipt').click();
  await modal.waitFor({ state: 'hidden' });
  await page.goto('/accounting?tab=fx');
  const exchange = page.locator('.fx-review');
  await exchange.getByLabel(/Closing rate/).fill('1550');
  await button('Preview revaluation').click();
  await exchange.getByText(/Gain ₦4,000.00/).click();
  await exchange.getByText('Booked at 1500').waitFor();
  await exchange.getByText('₦3,000.00', { exact: true }).first().waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await fitsMobile());
  await exchange.getByLabel('Rate source and reason').fill('Test rate for outstanding receivables');
  await button('Post revaluation and reversal').click();
  await exchange.getByText('No adjustment needed.').waitFor();
  await exchange.getByText('Revaluation history').waitFor();
  await exchange.getByRole('button', { name: 'View journal' }).last().click();
  await page
    .getByRole('dialog', { name: 'Journal entry' })
    .getByText(/Test rate for outstanding/)
    .waitFor();
  await page.goto('/accounting');
  step = 'budget splits and cash forecast';
  await page.setViewportSize({ width: 1366, height: 900 });
  const { team: department } = await request(context, 'teams', { name: 'Budget department' });
  const { project: job } = await request(context, 'projects', { key: 'PLAN', name: 'Budget project', teamId: department.id });
  const { invoice: planned } = await request(context, 'invoices', {
    customerId: customer.id,
    projectId: job.id,
    status: 'sent',
    currency: 'NGN',
    dueDate: new Date().toISOString().slice(0, 10),
    items: [{ name: 'Cash forecast', quantity: 1, unitPriceMinor: 98761 }],
  });
  await page.goto('/accounting?tab=budgets');
  const planning = page.locator('.planning');
  await button('Create budget').click();
  await button('Add target').click();
  await planning.getByLabel('Project or department').selectOption(job.id);
  await planning.getByLabel('Income target').fill('1200');
  await planning.getByLabel('Expense limit').fill('500');
  await planning.getByLabel('Version note').fill('Studio plan');
  const activity = planning.locator('.period-check').filter({ hasText: planned.invoiceNumber });
  await activity.getByRole('button', { name: 'Allocate' }).click();
  await button('Add share').click();
  const destinations = activity.getByLabel('Project or department');
  await destinations.first().selectOption(job.id);
  await destinations.last().selectOption(department.id);
  await activity.getByLabel('Share 1 (%)').fill('50');
  assert.equal(await button('Apply split').isDisabled(), true);
  await activity.getByLabel('Share 2 (%)').fill('50');
  await button('Apply split').click();
  await activity.getByText(/Income ₦493.81/).waitFor();
  await button('Save version').click();
  await planning.getByText(/Version 1 .*Studio plan/).waitFor();
  await button('Departments').click();
  await planning.getByRole('row').filter({ hasText: 'Budget department' }).getByText('₦987.61', { exact: true }).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await fitsMobile(), 'Budget comparison fits mobile');
  await button('Cash forecast').click();
  const cash = page.locator('.cash-forecast');
  const incoming = cash.getByRole('row').filter({ hasText: planned.invoiceNumber });
  await incoming.getByText('₦987.61', { exact: true }).first().waitFor();
  await cash.getByLabel('Expected collection (%)').fill('50');
  await incoming.getByText('₦493.81', { exact: true }).first().waitFor();
  assert.ok(await fitsMobile(), 'Forecast fits mobile');
  await request(context, 'payments/manual', { invoiceId: planned.id, method: 'cash', amountMinor: 98761, reference: 'QA-plan' });
  await button('Refresh forecast').click();
  await incoming.waitFor({ state: 'hidden' });
  await cash.getByLabel('Currency', { exact: true }).selectOption('USD');
  await cash.getByText(/Enter opening cash in USD/).waitFor();
  await cash.getByLabel('Opening cash (USD)').fill('100');
  await cash.getByText(/Opening cash uses your estimate/).waitFor();
  step = 'fixed asset preview, disposal and reversal';
  await button('Fixed assets').click();
  const fixed = page.locator('.fixed-assets');
  await button('Add asset').click();
  await fixed.getByLabel('Asset tag').fill('FA-101');
  await fixed.getByLabel('Asset name').fill('Studio scanner');
  await fixed.getByLabel('Invoice or purchase reference').fill('Purchase 101');
  await fixed.getByLabel('Owner-approved policy reference').fill('Sample asset policy');
  await fixed.getByLabel('Acquisition cost').fill('1200.01');
  await fixed.getByLabel('Useful life (months)').fill('3');
  await button('Preview acquisition').click();
  await fixed.getByText(/Depreciation schedule · 3 periods/).waitFor();
  await fixed.getByText('₦400.01', { exact: true }).first().waitFor();
  assert.ok(await fitsMobile(), 'Asset preview fits mobile');
  await button('Confirm acquisition').click();
  await fixed.getByText('Posting history').waitFor();
  await button('Back to register').click();
  await fixed.getByText(/Registered balances agree/).waitFor();
  await fixed.getByRole('button', { name: 'View', exact: true }).click();
  await button('Dispose asset').click();
  await fixed.getByLabel('Gain account', { exact: true }).selectOption(accounts.find(a => a.systemKey === 'revenue').id);
  await fixed.getByLabel('Reason and reference').fill('Retired scanner');
  await button('Preview disposal').click();
  await fixed.getByText(/Loss on disposal/).waitFor();
  await button('Confirm disposal').click();
  await fixed.getByText('disposed', { exact: true }).waitFor();
  await page.setViewportSize({ width: 1366, height: 900 });
  await button('Reverse latest').click();
  await fixed.getByLabel('Reason and reference').fill('Retirement withdrawn');
  await button('Preview reversal').click();
  await button('Confirm reversal').click();
  await fixed.getByText('active', { exact: true }).waitFor();
  await fixed.getByText(/Reverses #2/).waitFor();
  step = 'map an offline account and separate gateway destinations';
  const newLedger = async (number, name) =>
    (await request(context, 'accounting/accounts', { number, name, accountClass: 'asset', parentId: bankAccount.parentId })).account.id;
  const deposit = await newLedger('1202', 'New deposit bank');
  const processor = await newLedger('1221', 'Paystack clearing');
  const { method: depositMethod } = await request(context, 'payments/offline-methods', {
    name: 'Studio deposits',
    currency: 'NGN',
    methodType: 'bank_transfer',
  });
  await page.goto('/settings/integrations');
  await button('Account mapping').click();
  await page.getByLabel('Studio deposits · NGN', { exact: true }).selectOption(deposit);
  await page.getByLabel('Paystack clearing', { exact: true }).selectOption(processor);
  await page.getByLabel('Paystack settlement bank', { exact: true }).selectOption(deposit);
  await page.getByLabel('Reason for change').fill('Separate deposits');
  await button('Review mappings').click();
  await button('Save mappings').click();
  await page.getByText('Last change · Separate deposits').waitFor();
  step = 'edit a mapped offline account without changing its identity';
  await page.getByRole('button', { name: /Offline Bank & Mobile Accounts/ }).click();
  await button('Edit Studio deposits').click();
  await page.getByLabel('Account / Paybill / Wallet Number').fill('0012345678');
  await button('Save changes').click();
  await page.getByText(/No: 0012345678/).waitFor();
  const editedMethods = await request(context, 'payments/offline-methods');
  assert.equal(editedMethods.methods.find(m => m.id === depositMethod.id)?.accountNumber, '0012345678');
  step = 'trace the posted bank on a payment';
  const { invoice: mappedInvoice } = await request(context, 'invoices', {
    customerId: customer.id,
    status: 'sent',
    currency: 'NGN',
    dueDate: new Date().toISOString().slice(0, 10),
    items: [{ name: 'Bank receipt', quantity: 1, unitPriceMinor: 12345 }],
  });
  await request(context, 'payments/manual', {
    invoiceId: mappedInvoice.id,
    method: 'bank_transfer',
    offlineMethodId: depositMethod.id,
    amountMinor: 12345,
    reference: 'QA-MAPPED',
  });
  await page.goto('/payments');
  await page.getByRole('row').filter({ hasText: 'QA-MAPPED' }).getByRole('button', { name: 'View', exact: true }).click();
  await page.getByText('1202 · New deposit bank', { exact: true }).waitFor();
  await page.getByText('Debit ₦123.45', { exact: true }).waitFor();
  step = 'review a mapped statement bank on mobile';
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/accounting?tab=statements');
  await page.getByLabel('Statement bank').selectOption(deposit);
  await button('Import file').click();
  assert.ok(await fitsMobile(), 'Mapped bank selection fits mobile');
  await requester.client.close();
  await finance.client.close();
  await page.setViewportSize({ width: 1366, height: 900 });
  step = 'compare collections and open source records';
  const daysAgo = days => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  const { invoice: sample } = await request(context, 'invoices', {
    customerId: customer.id,
    status: 'sent',
    currency: 'NGN',
    issueDate: daysAgo(40),
    dueDate: daysAgo(35),
    items: [{ name: 'Collection check', quantity: 1, unitPriceMinor: 14500 }],
  });
  await request(context, 'payments/manual', { invoiceId: sample.id, paymentDate: daysAgo(36), amountMinor: 14500, method: 'cash' });
  await page.goto('/reports');
  await button('Collections').click();
  await page.getByText(/Incomplete period/).waitFor();
  await button('Latest 30 complete dates').click();
  await page.getByRole('button', { name: /Average days to pay · current NGN/ }).click();
  const ledger = page.getByRole('dialog', { name: /Average days to pay/ });
  await ledger.getByRole('link', { name: sample.invoiceNumber }).waitFor();
  assert.equal(await ledger.getByTestId('report-ledger-total').innerText(), '4 days');
  await button('Close source ledger').click();
  step = 'preview, save and reload a team report';
  await button('Custom reports').click();
  await page.getByLabel('Currency code', { exact: true }).fill('NGN');
  await page.getByRole('combobox', { name: 'Group by' }).selectOption('currency');
  await page.getByLabel('Paid in full', { exact: true }).check();
  await page.getByLabel('Report name', { exact: true }).fill('QA collections');
  await page.getByRole('combobox', { name: 'Share with' }).selectOption(department.id);
  await button('Preview report').click();
  await button('Save report').click();
  await button('Save changes').waitFor();
  await page.reload();
  await button('Custom reports').click();
  await page.getByLabel('Saved reports').selectOption({ label: 'QA collections · Team' });
  await page.getByRole('button', { name: /View source records for Average days to pay · Selected/ }).click();
  await ledger.getByRole('link', { name: sample.invoiceNumber }).waitFor();
  assert.equal(await ledger.getByTestId('report-ledger-total').innerText(), '4 days');
  await button('Close source ledger').click();
  const [workbook] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Export XLSX' }).click()]);
  assert.match(workbook.suggestedFilename(), /^collections_.*\.xlsx$/);
  step = 'schedule a saved report and pause after reload';
  await page.locator('.report-delivery summary').focus();
  await page.keyboard.press('Enter');
  await page.getByRole('combobox', { name: 'Frequency', exact: true }).selectOption('monthly');
  await page.getByRole('combobox', { name: 'Day of month', exact: true }).selectOption('14');
  await page.getByRole('combobox', { name: 'Time zone', exact: true }).fill('Africa/Lagos');
  await page.getByRole('combobox', { name: 'Download format', exact: true }).selectOption('csv');
  await button('Save schedule').click();
  await button('Pause delivery').waitFor();
  await page.reload();
  await button('Custom reports').click();
  await page.getByLabel('Saved reports').selectOption({ label: 'QA collections · Team' });
  await page.locator('.report-delivery summary').click();
  await button('Pause delivery').waitFor();
  assert.equal(await page.getByRole('combobox', { name: 'Day of month', exact: true }).inputValue(), '14');
  assert.equal(await page.getByRole('combobox', { name: 'Time zone', exact: true }).inputValue(), 'Africa/Lagos');
  assert.equal(await page.getByRole('combobox', { name: 'Download format', exact: true }).inputValue(), 'csv');
  await button('Toggle theme').click();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.locator('.report-delivery').evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Schedule fits mobile');
  await button('Pause delivery').click();
  await button('Resume delivery').waitFor();
  await page.setViewportSize({ width: 1366, height: 900 });
  await button('Toggle theme').click();
  await button('Resume delivery').click();
  await button('Pause delivery').waitFor();
  await button('Delete report').click();
  await button('Confirm delete').click();
  await button('Save report').waitFor();
  step = 'limit collections to staff with both source permissions';
  const { role: reportRole } = await request(context, 'roles', { name: 'Receipt reviewer', permissions: ['reports:read', 'payments:read'] });
  const reportEmail = 'receipts@example.test';
  const invite = await request(context, 'members/invite', { name: 'Receipt reviewer', email: reportEmail, roleId: reportRole.id });
  const reader = await browser.newContext({ baseURL });
  await request(reader, 'auth/login', { email: reportEmail, password: invite.temporaryPassword });
  const reportsPage = await reader.newPage();
  await reportsPage.goto('/reports');
  await reportsPage.getByRole('button', { name: 'AR Aging', exact: true }).waitFor();
  assert.equal(await reportsPage.getByRole('button', { name: 'Collections', exact: true }).count(), 0);
  assert.equal(await reportsPage.getByRole('button', { name: 'Custom reports', exact: true }).count(), 0);
  assert.equal((await reader.request.get('/api/v1/reports/custom/saved')).status(), 403);
  assert.equal((await reader.request.get('/api/v1/reports/collections?from=2024-03-01&to=2024-03-03')).status(), 403);
  step = 'subscription preview and activation';
  await verifySubscriptions({ page, context, request, reader });
  step = 'renewal recovery';
  await verifyRenewals({ browser, baseURL, request, context, page, password });
  step = 'subscription revenue and webhook settings';
  await page.goto('/reports');
  const movement = page.getByRole('region', { name: 'Subscription MRR' });
  await movement.getByText('Closing MRR', { exact: true }).first().waitFor();
  await movement.getByText(/₦140.00 subscriptions/).waitFor();
  const fitsRevenue = async () =>
    assert.ok(await movement.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= window.innerWidth + 1));
  await fitsRevenue();
  await button('Toggle theme').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await fitsRevenue();
  await page.setViewportSize({ width: 1366, height: 900 });
  await button('Toggle theme').click();
  await page.goto('/settings/developer');
  await button('Outgoing Webhooks').press('Enter');
  for (const kind of ['activated', 'renewed', 'suspended', 'canceled']) {
    const event = button('subscription.' + kind);
    await event.press('Enter');
    assert.equal(await event.getAttribute('aria-pressed'), 'true');
  }
  console.log('Subscription MRR, narrow layout and four webhook event choices passed.');
  step = 'portal subscriptions';
  await verifyPortalSubscriptions({ browser, baseURL, request, context, page, password });
  await reader.close();
  step = 'restricted staff';
  const email = 'staff@example.test';
  await request(context, 'members/invite', { email, name: 'Example Staff', roleId: roles.find(r => r.key === 'member').id });
  const staff = await browser.newContext({ baseURL });
  step = 'activate invited staff from a password setup link';
  const { devResetToken } = await request(staff, 'auth/forgot-password', { email });
  const activate = await staff.newPage();
  await activate.goto('/reset-password?token=' + encodeURIComponent(devResetToken));
  await activate.getByRole('heading', { name: 'Choose a new password' }).waitFor({ timeout: 10000 });
  await activate.waitForURL('**/reset-password');
  assert.equal(await activate.locator('#r-token').count(), 0);
  await activate.getByLabel('New password', { exact: true }).fill(password);
  await activate.getByRole('button', { name: 'Set password', exact: true }).click();
  await activate.getByRole('heading', { name: 'Password updated' }).waitFor({ timeout: 10000 });
  await activate.close();
  await request(staff, 'auth/login', { email, password });
  assert.equal(
    (await request(staff, 'workspace/bootstrap')).members.some(m => m.role.key === 'owner'),
    false,
  );
  step = 'restricted staff';
  for (const path of [
    'backups',
    'system/health',
    'accounting/assets',
    'accounting/statements',
    'accounting/settlements',
    'accounting/tax-reviews',
    'accounting/period-lock',
    'accounting/budgets',
  ])
    assert.equal((await staff.request.get('/api/v1/' + path)).status(), 403);
  assert.equal((await staff.request.post('/api/v1/backups/run', { data: { retryLastRunAt: new Date().toISOString() } })).status(), 403);
  const staffPage = await staff.newPage();
  await staffPage.goto('/settings/backup');
  await staffPage.getByText(/backups:manage/).waitFor({ timeout: 10000 });
  step = 'create and apply a financial year';
  await page.goto('/accounting?tab=years');
  await page.getByLabel('Year name').fill('FY 2026');
  await page.getByLabel('First month').fill('2026-04');
  await button('Create financial year').click();
  await button('Financial reports').click();
  await page.waitForURL(url => url.searchParams.get('from') === '2026-04-01' && url.searchParams.get('to') === '2027-03-31');
  step = 'filter invoices by issue date';
  await page.goto('/invoices');
  await page.getByLabel('Issue period').selectOption('7');
  assert.equal(await page.getByLabel('Issue period').inputValue(), '7');
  step = 'submit and approve a new expense';
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto('/expenses');
  await button('Record Expense').click();
  await page.getByPlaceholder(/AWS Production Hosting/).fill('Local transport receipt');
  await page.getByLabel('Expense amount', { exact: true }).fill('120');
  const completed = page.waitForResponse(response => response.request().method() === 'POST' && /\/expenses\/[^/]+\/status$/.test(response.url()));
  await page.locator('form').getByRole('button', { name: 'Submit and approve', exact: true }).click();
  assert.equal((await (await completed).json()).expense.status, 'approved');
  step = 'manage a new staff account without email';
  await page.goto('/members');
  await button('Add member').click();
  await button('Create directly').click();
  const form = page.locator('form').filter({ hasText: 'Initial password' });
  await form.locator('input[autofocus], input:not([type])').first().fill('Example Operator');
  await form.locator('input[type=email]').fill('operator@example.test');
  await form.locator('input[type=password]').fill(password);
  await button('Create member').click();
  const operatorRow = page.getByRole('row').filter({ hasText: 'Example Operator' });
  for (const action of ['Suspend', 'Restore', 'Remove']) {
    page.once('dialog', dialog => dialog.accept());
    await operatorRow.getByRole('button', { name: action, exact: true }).click();
  }
  await operatorRow.waitFor({ state: 'detached' });
  console.log('Browser journeys passed');
} catch (error) {
  // Keep failure artifacts free of HTTP headers, credentials, URLs and form values.
  await mkdir('output/playwright', { recursive: true });
  await writeFile(
    'output/playwright/failure.json',
    JSON.stringify({
      step,
      type: error.name,
      code: error.code,
      location: error.stack
        ?.split('\n')
        .find(line => line.includes('browser.mjs:'))
        ?.split('browser.mjs:')
        .pop(),
    }),
  );
  console.error('Browser check failed at', step, error.name);
  if (!process.env.CI) console.error(error.message.split('\n').slice(0, 4).join('\n'));
  process.exitCode = 1;
} finally {
  await browser?.close();
  bucket.closeAllConnections();
  bucket.close();
  server.closeAllConnections();
  server.close();
  await rm(dir, { recursive: true, force: true });
}

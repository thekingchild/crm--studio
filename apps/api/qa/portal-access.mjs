// Exercise the built application with a new in-memory API and synthetic identities per run.
import { verifyProjectReviews } from './project-reviews.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { chromium } from 'playwright';
import { createApp } from '../dist/app.js';
import { loadEnv } from '../dist/config/env.js';

const dir = await mkdtemp(join(tmpdir(), 'crm-browser-'));
const api = createApp({
  rateLimitDefaultPerMin: 1200,
  env: loadEnv({ NODE_ENV: 'test', STORAGE_LOCAL_DIR: dir, GOTENBERG_URL: 'http://127.0.0.1:1' }),
  pdfRenderer: async () => Buffer.from('%PDF-1.4\n%fixture'),
});
api.get('/assets/*', serveStatic({ root: 'apps/web/dist' }));
api.get('*', serveStatic({ path: 'apps/web/dist/index.html' }));
const server = serve({ fetch: api.fetch, hostname: '127.0.0.1', port: 0 });
await once(server, 'listening');
const baseURL = 'http://127.0.0.1:' + server.address().port;
let browser;
const password = 'Test-' + randomUUID() + 'A1!';
async function request(context, path, data, method = data ? 'POST' : 'GET') {
  const result = await context.request.fetch('/api/v1/' + path, { method, data });
  assert.ok(result.ok(), method + ' ' + path + ' failed with ' + result.status());
  return result.json();
}
try {
  browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || undefined });
  const context = await browser.newContext({ baseURL, viewport: { width: 1366, height: 900 } });
  await request(context, 'auth/setup', {
    workspaceName: 'Synthetic QA',
    adminName: 'Example Owner',
    adminEmail: 'owner@example.test',
    password,
    defaultCurrency: 'NGN',
    timezone: 'UTC',
  });
  const { customer } = await request(context, 'customers', { companyName: 'Demo customer' });
  const email = 'reader@example.test';
  const { contact } = await request(context, 'customers/' + customer.id + '/contacts', { firstName: 'Reader', email });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  const local = route => (new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
  await page.route('**/*', local);
  const button = name => page.getByRole('button', { name, exact: true });
  await page.goto('/customers/' + customer.id);
  await button('Contacts (1)').click();
  await button('Portal Access').press('Enter');
  await page.getByLabel('Enable portal sign-in').press('Space');
  const modal = page.getByRole('dialog');
  await modal.getByText('Profile only.', { exact: false }).waitFor();
  await modal.getByLabel('Invoices & payments').press('Space');
  await modal.getByLabel('New password', { exact: false }).fill(password);
  await modal.getByText('Allow · Invoices & payments').waitFor();
  await button('Save portal access').click();
  await page.getByText('Portal Active', { exact: true }).waitFor();
  const reader = await browser.newContext({ baseURL, viewport: { width: 1280, height: 840 } });
  await request(reader, 'portal/auth/login', { email, password });
  const client = await reader.newPage();
  client.setDefaultTimeout(12000);
  await client.route('**/*', local);
  await client.goto('/portal');
  await client.getByRole('button', { name: 'Invoices & Payments', exact: true }).click({ timeout: 12000 });
  assert.equal(await client.getByRole('button', { name: 'Projects', exact: true }).count(), 0);
  assert.equal(await client.getByRole('button', { name: 'Account Statement' }).count(), 0);
  // Exercise the same account with and without download access.
  const issue = async currency =>
    (
      await request(context, 'invoices', {
        customerId: customer.id,
        currency,
        exchangeRateMicros: 1000000,
        issueDate: '2024-02-01',
        dueDate: '2024-02-29',
        status: 'sent',
        items: [{ name: 'Design', quantity: 1, unitPriceMinor: 10000 }],
      })
    ).invoice;
  const invoice = await issue('NGN');
  await issue('USD');
  const batch = await request(context, 'payments/lump-sum', {
    customerId: customer.id,
    method: 'cash',
    paymentDate: '2024-02-02',
    currency: 'NGN',
    totalAmountMinor: 8000,
    allocations: [{ invoiceId: invoice.id, amountMinor: 6000 }],
    createCreditForOverpayment: true,
  });
  const payment = batch.payments[0];
  await request(context, 'payments/' + payment.id + '/refund', { amountMinor: 1500, reason: 'Correction' });
  await request(context, 'credit-notes/' + batch.overpaymentCreditNote.id + '/apply', { invoiceId: invoice.id, amountMinor: 1000 });
  const portalButton = name => client.getByRole('button', { name, exact: true });
  const setBilling = documents =>
    request(context, 'contacts/' + contact.id + '/portal', { portalEnabled: true, permissions: { invoices: true, credit_notes: true, documents } }, 'PUT');
  await setBilling(true);
  await client.reload();
  await portalButton('Invoices & Payments').press('Enter');
  await client.getByRole('region', { name: 'NGN balances' }).getByText('₦45.00', { exact: true }).waitFor();
  await client.getByRole('region', { name: 'USD balances' }).getByText('$100.00', { exact: true }).waitFor();
  const receipt = client.getByRole('link', { name: payment.receiptNumber, exact: true });
  const pdf = client.getByRole('link', { name: 'Download ' + payment.receiptNumber + ' PDF' });
  const receiptUrl = await pdf.getAttribute('href');
  assert.equal((await reader.request.get(receiptUrl)).status(), 200);
  const [tab] = await Promise.all([client.waitForEvent('popup'), receipt.click()]);
  await tab.getByText(payment.receiptNumber, { exact: true }).first().waitFor();
  await tab.close();
  await client.getByRole('button', { name: /Open refund statement for/ }).click();
  await client.getByText('payment refund', { exact: true }).waitFor();
  await portalButton('Invoices & Payments').click();
  await portalButton('Statement · 2024-02').last().click();
  await client.getByText('NGN · 2024-02-01 – 2024-02-29').waitFor();
  await receipt.waitFor();
  assert.equal(await pdf.getAttribute('href'), receiptUrl);
  const statementUrl = await client.getByRole('link', { name: 'Download PDF', exact: true }).getAttribute('href');
  assert.ok(statementUrl.includes('from=2024-02-01&to=2024-02-29&currency=NGN'));
  await client.getByLabel('Statement currency').selectOption('USD');
  await client.getByText('USD · 2024-02-01 – 2024-02-29').waitFor();
  assert.equal(await receipt.count(), 0);
  await client.setViewportSize({ width: 390, height: 844 });
  await portalButton('Toggle theme').click();
  const fits = async () => assert.ok(await client.locator('.content').evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  await fits();
  await portalButton('Open menu').click();
  await portalButton('Credit Notes').click();
  await client.getByRole('link', { name: invoice.invoiceNumber, exact: true }).waitFor();
  await fits();
  await portalButton('Open menu').click();
  await portalButton('Invoices & Payments').click();
  await pdf.waitFor();
  await fits();
  await setBilling(false);
  assert.equal((await reader.request.get(receiptUrl)).status(), 403);
  assert.equal((await reader.request.get(statementUrl)).status(), 403);
  await client.reload();
  await portalButton('Open menu').click();
  await portalButton('Invoices & Payments').click();
  await client.getByText(payment.receiptNumber, { exact: true }).waitFor();
  assert.equal(await client.locator('a[href$="/pdf"]').count(), 0);
  assert.equal(await receipt.count(), 0);
  await portalButton('Statement · 2024-02').last().click();
  await client.getByText('NGN · 2024-02-01 – 2024-02-29').waitFor();
  assert.equal(await client.getByRole('link', { name: /PDF/ }).count(), 0);
  console.log('Billing checks passed for two currencies, monthly statements, receipts, mobile navigation and restricted downloads.');
  await verifyProjectReviews({ context, request, client, contact, customer, local });
  await button('Toggle theme').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await button('Portal Access').click();
  await button('Email one-time invitation').waitFor();
  assert.ok(await modal.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  await modal.getByLabel('Enable portal sign-in').uncheck();
  await button('Suspend access').click();
  await page.getByText('Portal suspended').waitFor();
  assert.equal((await reader.request.get('/api/v1/portal/auth/me')).status(), 401);
  await button('Portal Access').click();
  await modal.getByLabel('Enable portal sign-in').check();
  await button('Resume access').click();
  await page.getByText('Portal Active', { exact: true }).waitFor();
  assert.equal((await reader.request.get('/api/v1/portal/auth/me')).status(), 401);
  await button('Portal Access').click();
  await button('Revoke access…').click();
  await button('Confirm revocation').click();
  await page.getByText('Portal revoked').waitFor();
  assert.equal((await request(context, 'customers/' + customer.id)).contacts.find(row => row.id === contact.id).hasPortalPassword, false);
  console.log('Portal access checks passed in desktop and 390px layouts.');
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
  await rm(dir, { recursive: true, force: true });
}

// Offline fixture for Poppler. Construct two pages and a valid byte-offset table in memory.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { chromium } from 'playwright';
import { createApp } from '../dist/app.js';
import { loadEnv } from '../dist/config/env.js';

function invoice(date) {
  const page = n => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 595] /Contents ' + n + ' 0 R /Resources << /Font << /F1 7 0 R >> >> >>';
  function stream(lines) {
    const text = 'BT /F1 14 Tf 28 540 Td 30 TL ' + lines.map(line => '(' + line + ') Tj T*').join(' ') + ' ET';
    return '<< /Length ' + text.length + ' >>\nstream\n' + text + '\nendstream';
  }
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>',
    page(5),
    page(6),
    stream(['Vendor: Test Supplies', 'Date: ' + date, 'Invoice # R-104', 'Currency: NGN', 'Paper  200.00', 'Ink  50.00']),
    stream(['VAT 10%: 25.00', 'Total: 275.00']),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let result = '%PDF-1.4\n';
  let xref = 'xref\n0 8\n0000000000 65535 f \n';
  objects.forEach((obj, i) => {
    xref += String(result.length).padStart(10, '0') + ' 00000 n \n';
    result += i + 1 + ' 0 obj\n' + obj + '\nendobj\n';
  });
  return Buffer.from(result + xref + 'trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n' + result.length + '\n%%EOF\n');
}
const dir = await mkdtemp(join(tmpdir(), 'ai04-'));
const app = createApp({ env: loadEnv({ NODE_ENV: 'test', STORAGE_LOCAL_DIR: dir, GOTENBERG_URL: 'http://127.0.0.1:1' }) });
app.get('/favicon.svg', serveStatic({ path: 'apps/web/dist/favicon.svg' }));
app.get('/assets/*', serveStatic({ root: 'apps/web/dist' }));
app.get('*', serveStatic({ path: 'apps/web/dist/index.html' }));
const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
await once(server, 'listening');
const baseURL = 'http://127.0.0.1:' + server.address().port;
let browser;
try {
  browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || undefined });
  const context = await browser.newContext({ baseURL, serviceWorkers: 'block', viewport: { width: 1366, height: 900 } });
  const resp = await context.request.post('/api/v1/auth/setup', {
    data: {
      workspaceName: 'QA',
      adminName: 'Example Owner',
      adminEmail: 'owner@example.test',
      password: 'Test-' + randomUUID() + 'A1!',
      defaultCurrency: 'NGN',
      timezone: 'UTC',
    },
  });
  assert.equal(resp.status(), 201);
  const tab = await context.newPage();
  tab.setDefaultTimeout(15000);
  await tab.route('**/*', route => (new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort()));
  const button = name => tab.getByRole('button', { name, exact: true });
  await tab.goto('/settings');
  await button('Enable task assistant').press('Enter');
  await tab.getByRole('checkbox', { name: 'Allow document extraction' }).click();
  await tab.locator('label').filter({ hasText: 'Allow document extraction' }).locator('input:checked').waitFor();
  await tab.goto('/expenses');
  const select = async buffer =>
    tab.getByLabel('Invoice or receipt', { exact: true }).setInputFiles({ name: 'invoice.pdf', mimeType: 'application/pdf', buffer });
  await select(Buffer.from('%PDF-1.4\nbroken'));
  await tab.getByText(/Could not read this document/).waitFor();
  const file = invoice('2026-12-02');
  await select(file);
  const review = tab.getByRole('region', { name: 'Document review' });
  await review.waitFor();
  assert.match(await review.innerText(), /Page 2 · Total/);
  const fields = tab.getByLabel('Expense amount');
  assert.equal(await fields.inputValue(), '275.00');
  const save = button('Confirm and save draft');
  assert.ok(await save.isDisabled());
  const check = tab.getByRole('checkbox', { name: /I checked the original/ });
  await check.check();
  assert.ok(await save.isEnabled());
  await tab.getByLabel('Net amount 1', { exact: true }).fill('201.00');
  assert.ok(await check.isDisabled());
  await tab.getByLabel('Net amount 1', { exact: true }).fill('200.00');
  assert.ok(await save.isDisabled());
  await check.check();
  const list = async () => (await (await context.request.get('/api/v1/expenses')).json()).expenses;
  assert.equal((await list()).length, 0);
  if (process.env.ASSISTANT_SCREENSHOTS) await review.screenshot({ path: join(process.env.ASSISTANT_SCREENSHOTS, 'document.png') });
  await save.click();
  await review.waitFor({ state: 'detached' });
  const [draft] = await list();
  assert.equal(draft.status, 'draft');
  assert.equal(draft.amountMinor, 27500);
  assert.equal(draft.taxAmountMinor, 2500);
  await select(file);
  await tab.getByText(/This file already has an expense/).waitFor();
  await tab.setViewportSize({ width: 360, height: 800 });
  await select(invoice('04/05/2026'));
  await review.getByText(/Date is unclear/).waitFor();
  assert.ok(await review.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= window.innerWidth));
  await button('Close').click();
  assert.equal((await list()).length, 1);
  console.log('Passed owner opt-in, unreadable input, two-page PDF, net correction, draft save, duplicate retry and narrow ambiguous-date review.');
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
  await rm(dir, { recursive: true, force: true });
}

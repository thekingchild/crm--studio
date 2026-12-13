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

const dir = await mkdtemp(join(tmpdir(), 'ai56-'));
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

  for (const name of ['Allow report questions', 'Allow overdue invoice review']) {
    const toggle = tab.getByRole('checkbox', { name, exact: true });
    await toggle.click();
    await tab.locator('label').filter({ hasText: name }).locator('input:checked').waitFor();
  }
  const post = async (path, data) => {
    const response = await context.request.post('/api/v1/' + path, { data });
    assert.ok(response.ok(), path);
    return response.json();
  };
  const { customer } = await post('customers', { companyName: 'Studio North' });
  const { invoice } = await post('invoices', {
    customerId: customer.id,
    issueDate: '2024-03-01',
    dueDate: '2024-04-01',
    currency: 'NGN',
    status: 'sent',
    items: [{ name: 'Review', quantity: 1, unitPriceMinor: 12500 }],
  });
  await post('payments/manual', { invoiceId: invoice.id, amountMinor: 3500, method: 'cash', paymentDate: '2024-03-04' });
  await tab.goto('/reports');
  await button('Collections assistant').press('Enter');
  const question = tab.getByLabel('Report question', { exact: true });
  await question.fill('Billed in NGN');
  await button('Preview definition').click();
  await tab.getByText(/Specify one invoice issue period/).waitFor();
  await question.fill('Billed and collected in NGN by customer in March 2024');
  await button('Preview definition').click();
  await button('Run reviewed report').waitFor();
  assert.equal(await tab.getByRole('table').count(), 0);
  await question.fill('Billed and collected in NGN by customer in March 2024?');
  assert.equal(await button('Run reviewed report').count(), 0);
  await button('Preview definition').click();
  await button('Run reviewed report').click();
  const table = tab.getByRole('table', { name: 'Custom report preview' });
  await table.waitFor();
  assert.match(await table.innerText(), /125.00/);
  await table.getByRole('button', { name: /Net collected/ }).click();
  const total = tab.getByTestId('report-ledger-total');
  await total.waitFor();
  assert.match(await total.innerText(), /35.00/);
  await button('Close source ledger').click();
  await button('Review overdue invoices').click();
  const region = tab.getByRole('region', { name: 'Overdue invoice review' });
  const link = region.getByRole('link', { name: invoice.invoiceNumber });
  await link.waitFor();
  assert.ok((await link.getAttribute('href')).includes(invoice.id));
  assert.match(await region.innerText(), /90.00/);
  if (process.env.ASSISTANT_SCREENSHOTS) await tab.locator('.custom-reports').screenshot({ path: join(process.env.ASSISTANT_SCREENSHOTS, 'review.png') });
  await button('Dismiss').click();
  await link.waitFor({ state: 'detached' });
  await button('Restore dismissed suggestions').click();
  await link.waitFor();
  await tab.reload();
  await button('Collections assistant').click();
  assert.equal(await question.inputValue(), '');
  assert.equal(await link.count(), 0);
  await context.request.patch('/api/v1/auth/profile', { data: { prefs: { locale: 'fr-FR', theme: 'dark' } } });
  await tab.setViewportSize({ width: 360, height: 800 });
  await tab.goto('/reports');
  await button('Assistant de recouvrement').click();
  await tab.getByRole('button', { name: /Facturé et encaissé/ }).click();
  await button('Vérifier les paramètres').click();
  await button('Exécuter le rapport vérifié').click();
  await tab.getByText(/Aucune facture correspondante/).waitFor();
  await button('Examiner les factures en retard').click();
  await button('Masquer').waitFor();
  const panel = tab.locator('.custom-reports');
  await button('Masquer').click();
  await button('Réafficher les suggestions masquées').click();
  await button('Masquer').scrollIntoViewIfNeeded();
  if (process.env.ASSISTANT_SCREENSHOTS) await tab.screenshot({ path: join(process.env.ASSISTANT_SCREENSHOTS, 'narrow.png') });
  assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= window.innerWidth + 1));
  await context.request.put('/api/v1/assistant', { data: { enabled: false } });
  await tab.reload();
  await button('Custom reports').click();
  await tab
    .getByRole('table', { name: 'Custom report preview' })
    .or(tab.getByText(/Aucune facture correspondante/))
    .waitFor();
  assert.equal(await button('Assistant de recouvrement').count(), 0);
  console.log('Passed opt-in, clarification, reviewed totals, ledger, overdue dismissal, reload, French mobile view and manual fallback.');
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
  await rm(dir, { recursive: true, force: true });
}

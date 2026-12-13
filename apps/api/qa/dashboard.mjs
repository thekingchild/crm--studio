// Exercise the built application with a new in-memory API and synthetic identities per run.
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
  await request(context, 'invoices', {
    customerId: customer.id,
    issueDate: '2024-03-01',
    dueDate: '2024-04-01',
    currency: 'NGN',
    status: 'sent',
    items: [{ name: 'Work', quantity: 1, unitPriceMinor: 12345 }],
  });
  const { role } = await request(context, 'roles', { name: 'Analyst', permissions: ['reports:read', 'invoices:read', 'payments:read'] });
  const email = 'analyst@example.test';
  const { temporaryPassword } = await request(context, 'members/invite', { name: 'Analyst', email, roleId: role.id });
  const reader = await browser.newContext({ baseURL, viewport: { width: 1366, height: 900 } });
  await request(reader, 'auth/login', { email, password: temporaryPassword });
  const { report } = await request(reader, 'reports/custom/saved', {
    name: 'March issued',
    teamId: null,
    query: {
      range: { from: '2024-02-01', to: '2024-02-29' },
      measures: ['invoiced'],
      groupBy: 'currency',
      comparison: 'none',
      sort: { by: 'group', direction: 'asc' },
    },
  });
  const page = await reader.newPage();
  page.setDefaultTimeout(10000);
  await page.route('**/*', route => (new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort()));
  const button = name => page.getByRole('button', { name, exact: true });
  const field = name => page.getByLabel(name, { exact: true });
  const grid = page.locator('.dashboard-grid');
  const order = page.locator('.layout-item');
  const table = page.getByRole('table', { name: report.name });
  await page.goto('/');
  await button('Customize').click();
  await button('Reorder Key figures').press('Alt+ArrowUp');
  assert.equal(await order.first().getAttribute('data-widget'), 'metrics');
  await button('Reorder Invoice status').dragTo(order.first());
  assert.equal(await order.first().getAttribute('data-widget'), 'invoices');
  await field('Invoice status width').selectOption('half');
  await field('Invoice status date range').selectOption('7d');
  await field('Available widgets').selectOption('report:' + report.id);
  await button('Add widget').click();
  await field('March issued date range').selectOption('custom');
  await field('March issued from').fill('2024-03-01');
  await field('March issued through').fill('2024-03-31');
  await table.getByText(/123\.45/).waitFor();
  await field('Layout name').fill('Month end');
  await button('Save layout').click();
  await button('Customize').waitFor();
  await page.reload();
  await table.getByText(/123\.45/).waitFor();
  const selected = await field('Dashboard layout').inputValue();
  assert.ok(selected);
  const first = grid.locator('.dashboard-cell').first();
  assert.equal(await first.getAttribute('data-widget'), 'invoices');
  assert.match(await first.getAttribute('class'), /span-half/);
  await first.getByText('Last 7 days').waitFor();
  assert.ok((await first.boundingBox()).width < (await grid.boundingBox()).width * 0.6);
  await button('Toggle theme').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await button('Customize').click();
  assert.equal((await first.boundingBox()).width, (await grid.boundingBox()).width);
  const checkWidth = async () =>
    assert.deepEqual(
      await page
        .locator('.staff-dashboard,.dashboard-grid,.layout-editor, .dashboard-cell')
        .evaluateAll(nodes => nodes.filter(n => n.scrollWidth > n.clientWidth + 1).map(n => [n.dataset.widget ?? n.className, n.scrollWidth, n.clientWidth])),
      [],
    );
  await checkWidth();
  await button('Reset to role default').click();
  await button('Customize').waitFor();
  assert.equal(await field('Dashboard layout').inputValue(), '');
  await field('Dashboard layout').selectOption(selected);
  await table.getByText(/123\.45/).waitFor();
  await request(reader, 'reports/custom/saved/' + report.id + '?revision=' + report.revision, undefined, 'DELETE');
  await table.waitFor({ state: 'detached' });
  await grid.getByText('Outstanding AR').waitFor();
  assert.doesNotMatch(await grid.innerText(), /March issued/);
  await request(context, 'roles/' + role.id, { permissions: ['reports:read'] }, 'PATCH');
  await grid.getByText('Outstanding AR').waitFor({ state: 'detached' });
  await button('Customize').waitFor();
  assert.doesNotMatch(await grid.innerText(), /123\.45|Outstanding AR|Invoice Status|Net Collected/i);
  await button('Customize').click();
  assert.equal(await field('Invoice status width').count(), 0);
  const owner = await context.newPage();
  owner.setDefaultTimeout(10000);
  await owner.route('**/*', route => (new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort()));
  await owner.goto('/');
  await owner.getByRole('button', { name: 'Customize', exact: true }).click();
  await owner.setViewportSize({ width: 390, height: 844 });
  await owner.locator('.dashboard-grid').getByText('Outstanding AR').waitFor();
  assert.equal(await owner.locator('.staff-dashboard').evaluate(n => n.scrollWidth <= n.clientWidth + 1), true);
  await owner.getByLabel('Available widgets', { exact: true }).selectOption('snapshot');
  await owner.getByRole('button', { name: 'Add widget', exact: true }).click();
  await owner.getByText('Manage role templates', { exact: true }).click();
  await owner.getByLabel('Template role').selectOption(role.id);
  await owner.getByRole('button', { name: 'Publish template', exact: true }).click();
  await owner.getByRole('button', { name: 'Confirm', exact: true }).click();
  await owner.getByRole('button', { name: 'Customize', exact: true }).waitFor();
  await button('Reset to role default').waitFor();
  assert.equal(await field('Dashboard layout').inputValue(), selected);
  await button('Reset to role default').click();
  await grid.getByText('Workspace Snapshot', { exact: true }).waitFor();
  assert.equal(await grid.locator('.dashboard-cell').count(), 1);
  console.log(
    'Dashboard passed: keyboard, drag, width, dates, save/reload, narrow layouts, reset, live deletion, permission removal and role template publication.',
  );
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
  await rm(dir, { recursive: true, force: true });
}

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
api.get('/favicon.svg', serveStatic({ path: 'apps/web/dist/favicon.svg' }));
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
  const { user } = await request(context, 'auth/setup', {
    workspaceName: 'Synthetic QA',
    adminName: 'Example Owner',
    adminEmail: 'owner@example.test',
    password,
    defaultCurrency: 'NGN',
    timezone: 'UTC',
  });
  const owner = await context.newPage();
  owner.setDefaultTimeout(10000);
  await owner.route('**/*', route => (new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort()));
  const cards = owner.locator('.figure-card');
  const capture = async (page, name) => {
    if (process.env.DASHBOARD_SCREENSHOTS) await page.screenshot({ path: join(process.env.DASHBOARD_SCREENSHOTS, name + '.png') });
  };
  await owner.goto('/');
  await owner.getByText('No current alerts').waitFor();
  assert.deepEqual(await cards.locator('h3').allTextContents(), [
    'Net collections',
    'Outstanding receivables',
    'Pipeline value',
    'Net profit',
    'Active customers',
  ]);
  assert.deepEqual(await cards.locator('.figure-value').allTextContents(), ['₦0.00', '₦0.00', '₦0.00', '₦0.00', '0']);
  assert.deepEqual(await cards.locator('a').evaluateAll(links => links.map(link => link.pathname)), [
    '/payments',
    '/invoices',
    '/leads',
    '/payments',
    '/expenses',
    '/customers',
  ]);
  assert.ok((await cards.last().boundingBox()).y < 600);
  await capture(owner, 'empty');
  await owner.locator('.figure-details summary').press('Enter');
  await owner.locator('.figure-breakdown').getByText('Active projects').waitFor();
  await cards.last().getByRole('link').press('Enter');
  await owner.waitForURL('**/customers');
  const { customer } = await request(context, 'customers', { companyName: 'Demo customer' });
  await request(context, 'invoices', {
    customerId: customer.id,
    issueDate: '2024-03-01',
    dueDate: '2024-04-01',
    currency: 'NGN',
    status: 'sent',
    items: [{ name: 'Work', quantity: 1, unitPriceMinor: 18000000 }],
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
  const restricted = grid.locator('.figure-card');
  await grid.getByText('Access limited by role').waitFor();
  assert.deepEqual(await restricted.locator('h3').allTextContents(), ['Net collections', 'Outstanding receivables']);
  assert.equal(await grid.locator('[data-widget=metrics] a[href="/expenses"]').count(), 0);
  await capture(page, 'restricted');
  await button('Customize').click();
  await field('Key figures date range').selectOption('30d');
  await field('Key figures width').selectOption('third');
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
  await table.getByText(/180,000\.00/).waitFor();
  await field('Layout name').fill('Month end');
  await button('Save layout').click();
  await button('Customize').waitFor();
  await page.reload();
  await table.getByText(/180,000\.00/).waitFor();
  await restricted.first().getByText('NGN · Last 30 days').waitFor();
  await restricted.last().getByText('NGN · Current balance').waitFor();
  assert.match(await grid.locator('[data-widget=metrics]').getAttribute('class'), /span-third/);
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
  await table.getByText(/180,000\.00/).waitFor();
  await request(reader, 'reports/custom/saved/' + report.id + '?revision=' + report.revision, undefined, 'DELETE');
  await table.waitFor({ state: 'detached' });
  await restricted.getByText('Outstanding receivables').waitFor();
  assert.doesNotMatch(await grid.innerText(), /March issued/);
  await request(context, 'roles/' + role.id, { permissions: ['reports:read'] }, 'PATCH');
  await restricted.getByText('Outstanding receivables').waitFor({ state: 'detached' });
  await button('Customize').waitFor();
  assert.doesNotMatch(await grid.innerText(), /180,000\.00|Outstanding receivables|Invoice Status|Net collections/i);
  assert.equal(await grid.locator('.today-action').count(), 0);
  await button('Customize').click();
  assert.equal(await field('Invoice status width').count(), 0);
  await page.getByText('Key figures are restricted for this role.').waitFor();
  const { pipeline, stages } = await request(context, 'leads/pipeline');
  const { lead } = await request(context, 'leads', { name: 'Prospect', currency: 'NGN', valueMinor: 98000000, stageId: stages[0].id, pipelineId: pipeline.id });
  const today = new Date().toISOString().slice(0, 10);
  await request(context, 'sales/activities', {
    leadId: lead.id,
    customerId: null,
    ownerId: user.id,
    title: 'Schedule discovery',
    kind: 'follow-up',
    status: 'open',
    dueAt: '2024-06-02T09:00:00.000Z',
    timezone: 'UTC',
    reminderMinutes: null,
    outcome: '',
  });
  const { project } = await request(context, 'projects', { key: 'DASH', name: 'Site launch' });
  for (const assigneeId of [user.id, null]) await request(context, 'tasks', { projectId: project.id, title: 'Check brief', assigneeId, dueDate: '2024-05-30' });
  for (const [dueDate, unitPriceMinor] of [
    ['2024-04-20', 25000000],
    ['2099-01-01', 32000000],
  ]) {
    await request(context, 'invoices', {
      customerId: customer.id,
      issueDate: '2024-04-15',
      dueDate,
      currency: 'NGN',
      status: 'sent',
      items: [{ name: 'Design', quantity: 1, unitPriceMinor }],
    });
  }
  await owner.goto('/');
  const mine = owner.getByRole('region', { name: 'My work', exact: true });
  const team = owner.getByRole('region', { name: 'Team work', exact: true });
  await team.getByText('2 overdue invoices').waitFor();
  await team.getByText('₦430,000.00 NGN').waitFor();
  await cards.nth(1).getByText('₦750,000.00').waitFor();
  assert.deepEqual(await mine.locator('a').evaluateAll(links => links.map(a => a.pathname)), ['/my-tasks', '/leads']);
  assert.deepEqual(await team.locator('a').evaluateAll(links => links.map(a => a.pathname)), ['/invoices', '/tasks']);
  await capture(owner, 'today');
  await owner.getByRole('button', { name: '7D', exact: true }).click();
  await cards.first().getByText('NGN · Last 7 days').waitFor();
  await team.getByText('₦430,000.00 NGN').waitFor();
  await team.getByRole('link', { name: /Review invoices/ }).press('Enter');
  await owner.waitForURL('**/invoices');
  const { invoice } = await request(context, 'invoices', {
    customerId: customer.id,
    issueDate: today,
    dueDate: today,
    currency: 'NGN',
    status: 'sent',
    items: [{ name: 'Maintenance', quantity: 1, unitPriceMinor: 55000000 }],
  });
  await request(context, 'payments/manual', { invoiceId: invoice.id, method: 'cash', amountMinor: 55000000, reference: 'QA-receipt' });
  await request(context, 'sales/activities', {
    leadId: lead.id,
    customerId: null,
    ownerId: null,
    title: 'Assign a call',
    kind: 'call',
    status: 'open',
    dueAt: '2024-07-01T09:00:00.000Z',
    timezone: 'UTC',
    reminderMinutes: null,
    outcome: '',
  });
  await request(context, 'expenses', { title: 'Hosting', expenseDate: today, amountMinor: 8000000, currency: 'NGN' });
  await request(context, 'invoices', {
    customerId: customer.id,
    issueDate: '2024-05-01',
    dueDate: '2024-05-31',
    currency: 'NGN',
    status: 'sent',
    items: [{ name: 'Large project', quantity: 1, unitPriceMinor: 123456789012345 - 75000000 }],
  });
  await owner.goto('/');
  await team.getByText('3 overdue invoices').waitFor();
  await cards.nth(1).getByText('₦1,234,567,890,123.45').waitFor();
  assert.deepEqual(await cards.locator('.figure-value').allTextContents(), ['₦550,000.00', '₦1,234,567,890,123.45', '₦980,000.00', '₦470,000.00', '1']);
  const checkCards = async () => {
    assert.ok(await cards.locator('.figure-value').evaluateAll(nodes => nodes.every(n => n.clientHeight <= parseFloat(getComputedStyle(n).lineHeight) + 1)));
    assert.deepEqual(
      await owner
        .locator('.staff-dashboard,.staff-dashboard .ph,.figure-card,.figure-value,.today-action,.today-group')
        .evaluateAll(nodes => nodes.filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.className)),
      [],
    );
  };
  await checkCards();
  await capture(owner, 'busy');
  await team.locator('summary').press('Enter');
  await team.getByRole('link', { name: /Review follow-ups/ }).waitFor();
  // A successful partial response must not turn missing values into zeroes.
  await owner.route('**/dashboard/summary?*', async route => {
    const response = await route.fetch();
    const { summary } = await response.json();
    delete summary.finance;
    summary.unavailable = ['finance'];
    summary.actionCenter = [];
    await route.fulfill({ response, json: { summary } });
  });
  await owner.reload();
  await owner.getByText('Some figures are unavailable.').waitFor();
  assert.equal(await cards.getByText('Unavailable', { exact: true }).count(), 3);
  assert.equal(await owner.getByText('No current alerts').count(), 0);
  await owner.unroute('**/dashboard/summary?*');
  await owner.getByRole('button', { name: 'Retry figures' }).click();
  await cards.nth(3).getByText('₦470,000.00').waitFor();
  await request(context, 'auth/profile', { name: 'Alexandria'.repeat(7) }, 'PATCH');
  await owner.reload();
  await owner
    .locator('.staff-dashboard h1')
    .filter({ hasText: /Alexandria/ })
    .waitFor();
  await owner.getByRole('button', { name: 'Toggle theme', exact: true }).click();
  await owner.locator('html[data-theme=dark]').waitFor();
  await owner.setViewportSize({ width: 390, height: 844 });
  await cards.last().waitFor();
  await checkCards();
  await capture(owner, 'narrow');
  await owner.setViewportSize({ width: 1366, height: 900 });
  await checkCards();
  await capture(owner, 'long-name');
  await owner.getByRole('button', { name: 'Customize', exact: true }).click();
  await owner.setViewportSize({ width: 390, height: 844 });
  await cards.getByText('Outstanding receivables').waitFor();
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
    'Dashboard passed: personal and team alerts, overdue balances, owner figures, source links, large amounts, role restrictions, keyboard, drag, width, dates, save/reload, narrow layouts, reset, live deletion, permission removal and role template publication.',
  );
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
  await rm(dir, { recursive: true, force: true });
}

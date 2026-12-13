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
  const audit = async selector => {
    if (!process.env.AXE_PATH) return;
    if (!(await owner.evaluate(() => !!window.axe))) {
      await owner.route('**/assets/qa-axe.js', route => route.fulfill({ path: process.env.AXE_PATH, contentType: 'application/javascript' }));
      await owner.addScriptTag({ url: '/assets/qa-axe.js' });
    }
    const violations = await owner.locator(selector).evaluate(async element => {
      const result = await window.axe.run(element);
      return result.violations.map(({ id, nodes }) => [id, nodes.slice(0, 3).map(n => [n.target, n.failureSummary])]);
    });
    assert.deepEqual(violations, []);
  };
  let resume;
  const blocked = new Promise(resolve => {
    resume = resolve;
  });
  await owner.route(
    '**/dashboard/summary?*',
    async route => {
      await blocked;
      await route.continue();
    },
    { times: 1 },
  );
  await owner.goto('/');
  await owner.locator('[data-widget=attention] [role=status]').first().waitFor();
  assert.equal(await owner.getByText('No current alerts').count(), 0);
  resume();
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
  await owner.waitForURL(url => url.pathname === '/customers' && url.searchParams.get('dashboard') === 'customers');
  const { customer } = await request(context, 'customers', { companyName: 'Demo customer' });
  const { invoice: overdueInvoice } = await request(context, 'invoices', {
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
  const calendar = page.getByRole('dialog', { name: 'Date selection calendar' });
  for (const [boundary, day] of [
    ['from', 'Mar 1, 2024'],
    ['through', 'Mar 31, 2024'],
  ]) {
    await field('March issued ' + boundary).click();
    await calendar.getByLabel('Year', { exact: true }).selectOption('2024');
    await calendar.getByLabel('Month', { exact: true }).selectOption({ label: 'March' });
    await calendar.getByRole('button', { name: day, exact: true }).click();
  }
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
  await button('Layout options').click();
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
  await page.locator('.layout-editor').waitFor({ state: 'detached' });
  await button('Layout options').click();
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
  await button('Layout options').click();
  await button('Customize').waitFor();
  assert.doesNotMatch(await grid.innerText(), /180,000\.00|Outstanding receivables|Invoice Status|Net collections/i);
  assert.equal(await grid.locator('.today-action').count(), 0);
  await button('Customize').click();
  assert.equal(await field('Invoice status width').count(), 0);
  await page.getByText('Key figures are restricted for this role.').waitFor();
  const { pipeline, stages } = await request(context, 'leads/pipeline');
  const { lead } = await request(context, 'leads', { name: 'Prospect', currency: 'NGN', valueMinor: 98000000, stageId: stages[0].id, pipelineId: pipeline.id });
  const today = new Date().toISOString().slice(0, 10);
  const { deal } = await request(context, 'sales/deals', {
    name: 'Launch retainer',
    customerId: customer.id,
    leadId: null,
    proposalId: null,
    projectId: null,
    ownerId: user.id,
    stageId: stages[0].id,
    expectedClose: today,
    currency: 'NGN',
    valueMinor: 3500000,
  });
  await request(context, 'sales/deals/' + deal.id, { version: 1, action: 'win', stageId: stages.find(stage => stage.isWon).id }, 'PATCH');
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
  const overdueNumbers = [overdueInvoice.invoiceNumber];
  for (const [dueDate, unitPriceMinor] of [
    ['2024-04-20', 25000000],
    ['2099-01-01', 32000000],
  ]) {
    const { invoice: issued } = await request(context, 'invoices', {
      customerId: customer.id,
      issueDate: '2024-04-15',
      dueDate,
      currency: 'NGN',
      status: 'sent',
      items: [{ name: 'Design', quantity: 1, unitPriceMinor }],
    });
    if (dueDate < today) overdueNumbers.push(issued.invoiceNumber);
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
  async function checkOverdue(locale, width) {
    const french = locale === 'fr-FR';
    await owner.setViewportSize({ width, height: 800 });
    const source = owner.locator('.today-action[href*="finance-overdue-invoices"]');
    const report = owner.locator('.dashboard-records');
    const total = french ? /430\s000,00\s*₦/ : /₦430,000\.00/;
    await source.getByText(total).waitFor();
    assert.match(await source.innerText(), french ? /factures? en retard/i : /overdue invoices/i);
    const checkPage = async () => {
      assert.ok(await owner.locator('.content').evaluate(n => n.scrollWidth <= n.clientWidth + 1), 'Horizontal overflow at ' + width);
    };
    await checkPage();
    if (width !== 390) await audit('.staff-dashboard');
    await source.focus();
    const scrollTop = await owner.locator('.content').evaluate(n => n.scrollTop);
    await capture(owner, locale + '-today-' + width);
    await source.press('Enter');
    await owner.waitForURL(url => url.pathname === '/invoices' && url.searchParams.get('dashboard') === 'finance-overdue-invoices');
    const checkReport = async () => {
      await report.locator('[data-total]').filter({ hasText: total }).waitFor();
      const rows = await report.locator('[data-record]').allTextContents();
      assert.equal(rows.length, 2);
      for (const number of overdueNumbers)
        assert.ok(
          rows.some(row => row.includes(number)),
          number,
        );
      await checkPage();
    };
    await checkReport();
    await capture(owner, locale + '-invoices-' + width);
    if (width === 1366) {
      await owner.reload();
      await checkReport();
      await report.locator('[data-record="' + overdueInvoice.id + '"]').press('Enter');
      await owner.locator('.modal.fx-modal').filter({ hasText: overdueInvoice.invoiceNumber }).waitFor();
      await owner.goBack();
      await checkReport();
    }
    if (width === 360) await audit('.dashboard-records');
    await owner.goBack();
    await owner.locator('.today-action[href*="finance-overdue-invoices"]:focus').waitFor();
    await source.getByText(total).waitFor();
    assert.ok(Math.abs((await owner.locator('.content').evaluate(n => n.scrollTop)) - scrollTop) < 2);
  }
  for (const locale of ['en-US', 'fr-FR']) {
    if (locale === 'fr-FR') {
      await request(context, 'auth/profile', { prefs: { locale, dateFormat: 'DD/MM/YYYY', weekStartsOn: 'monday' } }, 'PATCH');
      await owner.reload();
      await owner.locator('html[lang=fr-FR]').waitFor();
    }
    for (const width of [1366, 390, 360]) {
      await checkOverdue(locale, width);
      if (locale === 'en-US') await cards.first().getByText('NGN · Last 7 days').waitFor();
    }
    await owner.setViewportSize({ width: 1366, height: 900 });
    const aging = owner.locator('.finance-details details').filter({ has: owner.locator('a[href*="ar-aging"]') });
    const balance = locale === 'fr-FR' ? /750\s000,00\s*₦/ : /₦750,000\.00/;
    const agingTitle = aging.locator('summary');
    await agingTitle.filter({ hasText: balance }).waitFor();
    if (!(await aging.evaluate(node => node.open))) await agingTitle.press('Enter');
    await aging.locator('a[href*="ar-aging"]').press('Enter');
    await owner.waitForURL(url => url.pathname === '/reports' && url.searchParams.get('tab') === 'ar-aging' && url.searchParams.get('asOfDate') === today);
    await owner.locator('.report-source-link[aria-label*="Total Open AR"]').filter({ hasText: balance }).waitFor();
    await owner.goBack();
    await aging.locator('a[href*="ar-aging"]:focus').waitFor();
  }
  await request(context, 'auth/profile', { prefs: { locale: 'en-US' } }, 'PATCH');
  await owner.setViewportSize({ width: 1366, height: 900 });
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
  const goals = owner.locator('.dashboard-goals [data-goal=revenue]');
  await goals.getByRole('button', { name: 'Set target' }).click();
  await goals.getByLabel('Revenue target', { exact: true }).fill('500000');
  await goals.getByRole('button', { name: 'Save target' }).click();
  await goals
    .getByText(/₦500,000\.00/)
    .first()
    .waitFor();
  assert.equal((await request(context, 'dashboard/goals')).rows.find(row => row.key === 'revenue').target, 50000000);
  const columns = owner.locator('.chart-columns button');
  await columns.first().press('End');
  assert.equal(await columns.last().getAttribute('aria-pressed'), 'true');
  const collections = owner.locator('.chart-readout a[href*="dashboard=collections"]');
  await collections.getByText('₦550,000.00').waitFor();
  await collections.press('Enter');
  await owner
    .locator('.dashboard-records [data-total=NGN]')
    .filter({ hasText: /550,000\.00/ })
    .waitFor();
  await owner.goBack();
  await owner.locator('.chart-readout a[href*="dashboard=collections"]:focus').waitFor();
  const conversion = owner.locator('[data-widget=pipeline] a[data-chart-link][href*="dashboard=conversion"]:visible').first();
  await conversion.focus();
  await conversion.press('Enter');
  const sourceDeal = owner.locator('[data-record="' + deal.id + '"]');
  await sourceDeal.getByText('Launch retainer').waitFor();
  await sourceDeal.press('Enter');
  await owner
    .locator('#deal-' + deal.id)
    .getByText(/Launch retainer/)
    .waitFor();
  await owner.goBack();
  await sourceDeal.waitFor();
  await owner.goBack();
  await owner.locator('[data-widget=pipeline] a[data-chart-link][href*="dashboard=conversion"]:focus').waitFor();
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
  const mobileCreate = owner.locator('.staff-dashboard').getByRole('button', { name: 'Create', exact: true });
  await mobileCreate.press('Enter');
  await owner.locator('.staff-dashboard').getByText('Invoice', { exact: true }).waitFor();
  await owner.keyboard.press('Escape');
  assert.ok(await mobileCreate.evaluate(el => el === document.activeElement));
  for (const [choice, heading] of [
    ['Invoice', 'New Invoice'],
    ['Lead', 'New lead'],
  ]) {
    await mobileCreate.press('Enter');
    await owner.locator('.staff-dashboard').getByRole('button', { name: choice, exact: true }).press('Enter');
    await owner.getByRole('heading', { name: heading, exact: true }).waitFor();
    await owner.goBack();
    await owner.locator('.staff-dashboard button:focus').waitFor();
    assert.ok(await mobileCreate.evaluate(el => el === document.activeElement));
  }
  await owner.getByLabel('Dashboard period', { exact: true }).selectOption('30d');
  await cards.first().getByText('NGN · Last 30 days').waitFor();
  await checkCards();
  await capture(owner, 'narrow');
  await owner.setViewportSize({ width: 683, height: 450 });
  await checkCards();
  await audit('.staff-dashboard');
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
  await owner.locator('.layout-editor').waitFor({ state: 'detached' });
  await button('Reset to role default').waitFor();
  await page.setViewportSize({ width: 1366, height: 900 });
  assert.equal(await field('Dashboard layout').inputValue(), selected);
  await button('Reset to role default').click();
  await grid.getByText('Workspace Snapshot', { exact: true }).waitFor();
  assert.equal(await grid.locator('.dashboard-cell').count(), 1);
  await owner.setViewportSize({ width: 1366, height: 900 });
  const layoutField = name => owner.getByLabel(name, { exact: true });
  await owner.getByRole('button', { name: 'Customize', exact: true }).click();
  await layoutField('Saved dashboard period').selectOption('30d');
  const figures = owner.locator('summary').filter({ hasText: 'Arrange indicators' });
  await figures.click();
  await layoutField('Reorder Net collections').press('Alt+ArrowDown');
  await layoutField('Net collections size').selectOption('double');
  await layoutField('Customize narrow screens').check();
  await layoutField('Editing layout').selectOption('narrow');
  if (!(await layoutField('Outstanding receivables placement').isVisible())) await figures.click();
  await layoutField('Outstanding receivables placement').selectOption('hide');
  await layoutField('Layout name').fill('Team review');
  await owner.getByRole('button', { name: 'Save layout', exact: true }).click();
  await owner.getByRole('button', { name: 'Customize', exact: true }).waitFor();
  await owner.reload();
  await cards.first().getByText('Outstanding receivables').waitFor();
  await cards.nth(1).getByText('NGN · Last 30 days').waitFor();
  assert.equal(await cards.nth(1).getAttribute('data-size'), 'double');
  const layoutId = await layoutField('Dashboard layout').inputValue();
  assert.ok(layoutId);
  await owner.setViewportSize({ width: 360, height: 800 });
  await cards.first().getByText('Net collections').waitFor();
  assert.equal(await cards.getByText('Outstanding receivables').count(), 0);
  await owner.locator('.today-action[href*="finance-overdue-invoices"]').press('Enter');
  await owner.locator('.dashboard-records [data-total]').first().waitFor();
  await owner.goBack();
  await owner.locator('.today-action[href*="finance-overdue-invoices"]:focus').waitFor();
  await cards.first().getByText('NGN · Last 30 days').waitFor();
  await owner.setViewportSize({ width: 1366, height: 900 });
  await cards.first().getByText('Outstanding receivables').waitFor();
  assert.equal(await layoutField('Dashboard layout').inputValue(), layoutId);
  await request(context, 'billing/currencies', { code: 'XOF', symbol: 'CFA', name: 'CFA franc', decimals: 0, exchangeRateMicros: 2000000 }, 'PUT');
  const { invoice: francInvoice } = await request(context, 'invoices', {
    customerId: customer.id,
    issueDate: '2024-05-01',
    dueDate: '2024-05-31',
    currency: 'XOF',
    status: 'sent',
    items: [{ name: 'Service', quantity: 1, unitPriceMinor: 12345 }],
  });
  for (const locale of ['en-US', 'fr-FR']) {
    await request(context, 'auth/profile', { prefs: { locale } }, 'PATCH');
    await owner.setViewportSize({ width: 360, height: 800 });
    await owner.reload();
    const alert = owner.locator('.today-action[href*="finance-overdue-invoices"]');
    const expected = locale === 'en-US' ? /CFA12,345 XOF/ : /12\s345\sCFA XOF/;
    await alert.getByText(expected).waitFor();
    await capture(owner, locale + '-mixed-mobile');
    await alert.click();
    await owner.locator('[data-total=XOF]').filter({ hasText: expected }).waitFor();
    const record = owner.locator('[data-record="' + francInvoice.id + '"]');
    assert.match(await record.innerText(), expected);
    assert.ok((await record.innerText()).includes(francInvoice.invoiceNumber));
    await owner.locator('.dashboard-records > a').first().click();
    await owner.locator('.today-action[href*="finance-overdue-invoices"]:focus').waitFor();
  }
  console.log(
    'Dashboard passed with English and French alerts, NGN and XOF totals, filtered invoices, direct links, focus restoration, conversion, saved periods, keyboard reorder, narrow layouts, role changes and report deletion.',
  );
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
  await rm(dir, { recursive: true, force: true });
}

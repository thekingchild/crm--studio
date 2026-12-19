// Run after pnpm build from the repository root. Uses only synthetic, in-memory records.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { chromium } from 'playwright';
import { createApp } from '../dist/app.js';
import { loadEnv } from '../dist/config/env.js';

const api = createApp({ env: loadEnv({ NODE_ENV: 'test' }), rateLimitDefaultPerMin: 1200 });
api.get('/favicon.svg', serveStatic({ root: 'apps/web/dist' }));
api.get('/assets/*', serveStatic({ root: 'apps/web/dist' }));
api.get('*', serveStatic({ path: 'apps/web/dist/index.html' }));
const server = serve({ fetch: api.fetch, hostname: '127.0.0.1', port: 0 });
await once(server, 'listening');
const baseURL = 'http://127.0.0.1:' + server.address().port;
let browser;
const errors = [];
async function open(width = 1366) {
  const page = await browser.newPage({ baseURL, colorScheme: 'dark', viewport: { width, height: 900 } });
  page.setDefaultTimeout(18000);
  await page.route('**/*', route => (new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort()));
  page.on('pageerror', e => errors.push(e.message));
  page.on('response', r => {
    if (r.status() >= 400 && r.status() !== 401) errors.push(r.status() + ' ' + new URL(r.url()).pathname);
  });
  await page.goto('/');
  return page;
}
const button = (page, name) => page.getByRole('button', { name, exact: true });
async function appearance(page, accent, scheme) {
  await page.waitForFunction(
    ({ accent, scheme }) => {
      const html = document.documentElement;
      return html.dataset.accent === accent && getComputedStyle(html).colorScheme === scheme;
    },
    { accent, scheme },
  );
  return page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim());
}
async function request(page, path, data, method = 'POST') {
  const response = await page.request.fetch('/api/v1/' + path, { data, method });
  assert.ok(response.ok(), path + ' ' + response.status());
  return response.json();
}
try {
  browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || undefined });
  const owner = await open();
  await owner.locator('#setup-name').fill('Owner Example');
  await owner.locator('#setup-email').fill('owner@demo.example');
  await owner.locator('#setup-pw').fill('Owner-A1-' + randomUUID());
  await owner.getByLabel('Activate demo mode?').selectOption('insurance');
  await owner.getByLabel('Reset after').fill('30');
  await button(owner, 'Complete setup').click();
  await button(owner, 'Settings').click();
  await owner.getByRole('heading', { name: 'Demo mode' }).waitFor();
  owner.on('dialog', dialog => dialog.accept());
  await owner.getByLabel('Reset after').fill('15');
  await button(owner, 'Save interval').click();
  await owner.getByText(/Demo interval updated/).waitFor();
  await button(owner, 'Appearance').click();
  const group = (page, name) => page.getByRole('group', { name });
  assert.equal(await button(owner, 'Device').getAttribute('aria-pressed'), 'true');
  await button(group(owner, 'Workspace accent'), 'Teal').click();
  assert.equal(await appearance(owner, 'teal', 'dark'), '#5cc4ba');
  await owner.emulateMedia({ colorScheme: 'light' });
  assert.equal(await appearance(owner, 'teal', 'light'), '#1a7f7a');
  await button(group(owner, 'Personal accent'), 'Rose').click();
  await appearance(owner, 'rose', 'light');
  await button(owner, 'Dark').click();
  await appearance(owner, 'rose', 'dark');
  await owner.reload();
  await appearance(owner, 'rose', 'dark');
  await button(owner, 'Use workspace color').click();
  await appearance(owner, 'teal', 'dark');
  await owner.goto('/profile/preferences');
  await button(group(owner, 'Personal accent'), 'Violet').click();
  await button(owner, 'Device').click();
  await button(owner, 'Save preferences').click();
  await owner.getByText('Preferences saved', { exact: true }).waitFor();
  await owner.reload();
  await appearance(owner, 'violet', 'light');
  await owner.goto('/members');
  const limit = owner.getByRole('spinbutton', { name: 'Member limit' });
  await limit.fill('1');
  await button(owner, 'Save limit').click();
  await owner.getByText(/0 of 1 places used/).waitFor();
  const { roles } = await request(owner, 'roles', undefined, 'GET');
  await request(owner, 'members', {
    name: 'Test Member',
    email: 'member@demo.example',
    roleId: roles.find(r => r.key === 'member').id,
    password: 'Example-A1-' + randomUUID(),
  });
  await owner.reload();
  await owner
    .getByText(/Team member limit reached/)
    .first()
    .waitFor();
  assert.ok(await button(owner, 'Add member').isDisabled());
  await button(owner, 'Suspend').click();
  await owner.getByText(/0 of 1 places used/).waitFor();
  assert.ok(await button(owner, 'Add member').isEnabled());
  await limit.fill('0');
  await button(owner, 'Save limit').click();
  await owner.getByText(/0 of 0 places used/).waitFor();
  assert.ok(await button(owner, 'Restore').isDisabled());
  await limit.fill('');
  await button(owner, 'Save limit').click();
  await owner.getByText(/Team members · Unlimited/).waitFor();
  await button(owner, 'Restore').click();
  await button(owner, 'Suspend').waitFor();
  const { customer } = await request(owner, 'customers', { companyName: 'Host account' });
  const email = 'client@demo.example',
    password = 'Client-A1-' + randomUUID();
  const { contact } = await request(owner, 'customers/' + customer.id + '/contacts', { firstName: 'Amara', email, isPrimary: true });
  await request(owner, 'contacts/' + contact.id + '/portal', { portalEnabled: true, password, permissions: { projects: true, invoices: true } }, 'PUT');
  const client = await open();
  await request(client, 'portal/auth/login', { email, password });
  await client.goto('/portal');
  await client.getByTitle('Open profile & preferences').click();
  await appearance(client, 'teal', 'dark');
  await request(client, 'portal/profile', { preferences: { accent: 'graphite', theme: 'light' } }, 'PATCH');
  await client.reload();
  await appearance(client, 'graphite', 'light');
  const visitor = await open(390);
  await appearance(visitor, 'teal', 'dark');
  await visitor.getByText(/resets after 15 minutes/).waitFor();
  await visitor.getByLabel('Demo account').selectOption('admin');
  await visitor.getByText('For policies and reconciliation, choose Insurance broker.').waitFor();
  await button(visitor, 'Try the insurance broker demo').click();
  await button(visitor, 'Exit demo').waitFor();
  assert.ok(await visitor.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  const picker = visitor.getByLabel('Switch account');
  const timer = visitor.getByRole('timer', { name: 'Time until demo reset' });
  const banner = visitor.getByRole('complementary', { name: 'Demo mode' });
  assert.equal(await picker.inputValue(), 'admin');
  const started = await request(visitor, 'auth/me', undefined, 'GET');
  const initial = await timer.innerText();
  assert.match(initial, /^00:1[45]:[0-5][0-9]$/);
  await visitor.waitForFunction(value => document.querySelector('[role=timer]').innerText !== value, initial);
  const screenshot = async name => {
    if (process.env.DEMO_QA_IMAGES) await visitor.screenshot({ path: process.env.DEMO_QA_IMAGES + '/' + name + '.png' });
  };
  await visitor.getByText('Key figures', { exact: true }).waitFor();
  await screenshot('demo-mobile');
  async function switchTo(account) {
    const switched = visitor.waitForResponse(r => r.url().endsWith('/auth/demo/switch'));
    await picker.selectOption(account);
    const response = await switched;
    assert.ok(response.ok(), account + ' switch ' + response.status());
    const next = await response.json();
    assert.equal(next.demoVisitor.resetsAt, started.demoVisitor.resetsAt);
    assert.equal(next.workspace.id, started.workspace.id);
    assert.equal(next.demoVisitor.account, account);
    await visitor.waitForFunction(value => document.querySelector('.demo-picker select')?.value === value, account);
    await visitor.waitForLoadState('networkidle');
  }
  await visitor.setViewportSize({ width: 1280, height: 840 });
  assert.equal(await button(visitor, 'Insurance Brokerage').count(), 0);
  await visitor.goto('/members');
  await button(visitor, 'New team').waitFor();
  assert.equal(await button(visitor, 'Add member').count(), 0);
  await visitor.waitForLoadState('networkidle');
  await switchTo('operations');
  await visitor.goto('/expenses');
  await visitor.getByText('Local courier', { exact: true }).first().waitFor();
  await switchTo('finance');
  await visitor.goto('/expenses');
  await visitor.waitForLoadState('networkidle');
  await switchTo('staff');
  await banner.waitFor();
  await visitor.getByText('Key figures', { exact: true }).waitFor();
  await visitor.waitForLoadState('networkidle');
  await screenshot('demo-desktop');
  await button(visitor, 'Insurance Brokerage').click();
  await visitor.getByText('Coastline Logistics', { exact: false }).first().waitFor();
  const { invoices } = await request(visitor, 'invoices', undefined, 'GET');
  const invoice = invoices.find(row => row.status === 'paid');
  await visitor.goto('/p/invoice/' + invoice.publicToken);
  const link = visitor.getByRole('link', { name: 'Full Print View' });
  await link.waitFor();
  await visitor.goto(await link.getAttribute('href'));
  await visitor.locator('[data-print-trigger]').first().waitFor();
  await visitor.evaluate(() => {
    window.print = () => {
      document.title = 'Print opened';
    };
  });
  await visitor.locator('[data-print-trigger]').first().click();
  assert.equal(await visitor.title(), 'Print opened');
  await visitor.goto('/accounting?tab=journals');
  await button(visitor, 'New journal').click();
  const editor = visitor.locator('.journal-editor');
  const account = async (row, number) => {
    const select = editor.locator('.journal-account select').nth(row - 1);
    const value = await select
      .locator('option')
      .filter({ hasText: number + ' ·' })
      .first()
      .getAttribute('value');
    await select.selectOption(value);
  };
  await editor.getByLabel('Entry type').selectOption('bank');
  await account(1, '1300');
  await editor.getByLabel('Customer 1').selectOption({ label: 'Palm Court Hotels' });
  await account(2, '1201');
  await editor.getByLabel('Debit 1').fill('1,240.25');
  assert.ok(await button(editor, 'Save draft').isDisabled());
  await editor.getByRole('button', { name: /Fill credit/ }).click();
  await editor.getByText('Balanced', { exact: true }).waitFor();
  await editor.getByLabel('Reference number').fill('BANK-TEST');
  await editor.getByLabel('Reference date').fill(await editor.getByLabel('Posting date').inputValue());
  await screenshot('journal-desktop');
  await visitor.setViewportSize({ width: 390, height: 900 });
  await visitor.waitForFunction(() => document.querySelector('.side').getBoundingClientRect().right <= 0);
  await editor.evaluate(el => el.scrollIntoView({ block: 'start' }));
  await screenshot('journal-mobile');
  assert.ok(await editor.evaluate(el => el.scrollWidth <= el.clientWidth));
  await visitor.setViewportSize({ width: 1280, height: 840 });
  await account(1, '2110');
  await editor.getByLabel('Supplier 1').selectOption({ index: 1 });
  await account(1, '1300');
  assert.equal(await editor.getByLabel('Customer 1').inputValue(), '');
  await editor.getByLabel('Customer 1').selectOption({ label: 'Palm Court Hotels' });
  const voucher = await editor.getByLabel('Series preview').inputValue();
  assert.match(voucher, /^ACC-JV-\d{4}-\d{5}$/);
  await button(editor, 'Save draft').click();
  const modal = visitor.getByRole('dialog', { name: 'Journal entry' });
  await modal.getByText('Customer · Palm Court Hotels').waitFor();
  await modal.getByText(voucher, { exact: false }).waitFor();
  await button(modal, 'Post journal').click();
  await button(modal, 'Reverse journal').waitFor();
  await button(modal, 'View in ledger').click();
  await visitor.locator('.accounting-ledger').getByText('customer · Palm Court Hotels').waitFor();
  await visitor.goto('/reminders');
  await visitor.getByText('Fleet renewal review', { exact: true }).first().waitFor();
  await visitor.getByText('Coastline fleet renewal deadline', { exact: true }).first().waitFor();
  await visitor.goto('/customers');
  await visitor.getByText('Palm Court Hotels', { exact: true }).first().waitFor();
  assert.equal(await visitor.getByText('Host account').count(), 0);
  for (const path of [
    'brokerage?tab=reconciliation',
    'leads',
    'invoices',
    'payments',
    'expenses',
    'procurement',
    'estimates',
    'contracts',
    'proposals',
    'accounting',
    'reports',
    'settings/appearance',
  ]) {
    await visitor.goto('/' + path);
    await button(visitor, 'Exit demo').waitFor();
    await visitor.waitForLoadState('networkidle');
  }
  await visitor.clock.setFixedTime(new Date(Date.parse(started.demoVisitor.resetsAt) - 30000));
  await visitor.getByText('Changes clear in', { exact: true }).waitFor();
  assert.equal(await timer.innerText(), '00:00:30');
  await owner.goto('/settings/workspace');
  await button(owner, 'Deactivate demo').click();
  await owner.getByText('Demo mode deactivated').waitFor();
  await visitor.reload();
  await button(visitor, 'Sign in').waitFor();
  assert.equal(await button(visitor, 'Try the insurance broker demo').count(), 0);
  await owner.reload();
  await owner.getByRole('heading', { name: 'Workspace', exact: true }).waitFor();
  await appearance(owner, 'violet', 'light');
  assert.deepEqual(errors, []);
  console.log(
    'PASS: owner setup, team member limits, sample reminders, demo interval, global and personal accents, device changes, portal, mobile entry, countdown, account switching, expenses, brokerage, public printing, journal parties, posting, ledger and deactivation.',
  );
} finally {
  if (errors.length) console.error(errors);
  await browser?.close();
  server.closeAllConnections();
  server.close();
}

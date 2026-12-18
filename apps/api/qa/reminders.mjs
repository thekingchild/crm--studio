// Use the production build against a fresh in-memory workspace and no external providers.
import assert from 'node:assert/strict';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { once } from 'node:events';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { chromium } from 'playwright';
import { createApp } from '../dist/app.js';
import { loadEnv } from '../dist/config/env.js';

let api;
const server = serve({ fetch: req => api.fetch(req), hostname: '127.0.0.1', port: 0 });
await once(server, 'listening');
const baseURL = 'http://127.0.0.1:' + server.address().port;
api = createApp({ env: loadEnv({ NODE_ENV: 'test', APP_URL: baseURL }), rateLimitDefaultPerMin: 2000 });
api.get('/assets/*', serveStatic({ root: 'apps/web/dist' }));
api.get('/favicon.svg', serveStatic({ root: 'apps/web/dist' }));
api.get('*', serveStatic({ path: 'apps/web/dist/index.html' }));
let browser;
try {
  browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || undefined });
  const page = await browser.newPage({ baseURL, viewport: { width: 1366, height: 900 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('response', r => {
    if (r.status() >= 400) errors.push(r.status() + ' ' + new URL(r.url()).pathname);
  });
  await page.route('**/*', r => (new URL(r.request().url()).origin === baseURL ? r.continue() : r.abort()));
  const post = async (path, data) => {
    const r = await page.request.post('/api/v1/' + path, { data });
    assert.ok(r.ok(), path + ' ' + r.status());
    return r.json();
  };
  const capture = async name => {
    if (process.env.CRM_CAPTURE) await page.screenshot({ path: 'output/playwright/' + name + '.png', animations: 'disabled' });
  };
  const button = name => page.getByRole('button', { name, exact: true });
  const label = name => page.getByLabel(name, { exact: true });
  const item = name => page.locator('.rem-item').filter({ hasText: name }).first();
  await post('auth/setup', {
    workspaceName: 'Lighthouse',
    adminName: 'Ada',
    adminEmail: 'owner@example.test',
    password: 'A1!' + randomUUID(),
    timezone: 'Africa/Lagos',
    defaultCurrency: 'NGN',
  });
  const day = delta => new Date(Date.now() + delta * 86400000).toISOString().slice(0, 10);
  for (const [title, category, days] of [
    ['Review client proposal', 'Projects', 1],
    ['Renew studio lease', 'Renewals', 6],
    ['Quarterly planning', 'Appointments', 10],
  ]) {
    await post('reminders', {
      title,
      category,
      timezone: 'Africa/Lagos',
      start: day(days) + 'T12:00',
      repeat: days === 10 ? 'monthly' : 'once',
      leads: days === 6 ? [4320, 0] : [0],
    });
  }
  await page.goto('/reminders');
  await item('Renew studio lease').waitFor();
  assert.ok(await page.locator('.rem-month').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await capture('reminders-agenda');
  await button('New reminder').click();
  await label('Title').fill('Client sync tomorrow at 5pm');
  await label('Title').press('Tab');
  assert.equal(await label('Title').inputValue(), 'Client sync');
  await page.getByRole('dialog').getByText('meeting', { exact: true }).click();
  await button('Appointments').click();
  await label('Repeat').selectOption('weekly');
  await button('15m').click();
  await capture('reminders-composer');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await capture('reminders-mobile');
  assert.ok(await page.getByRole('dialog').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await button('Save').click();
  await item('Client sync').waitFor();
  assert.ok(await page.locator('.rem-root').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await item('Client sync').click();
  await button('Edit').click();
  await label('Title').fill('Studio sync');
  await button('Save changes').click();
  await item('Studio sync').click();
  await button('Duplicate').click();
  await button('Save').click();
  await item('(copy)').click();
  await button('Void').click();
  await button('Voided').click();
  await item('(copy)').click();
  await button('Unvoid').click();
  await button('Upcoming')
    .first()
    .or(page.getByRole('button', { name: /^Upcoming \d/ }))
    .first()
    .click();
  await item('(copy)').click();
  await button('Delete').click();
  await button('Delete permanently').click();
  await item('(copy)').waitFor({ state: 'hidden' });
  await button('Report').click();
  assert.ok((await page.locator('.rem-item').count()) > 4);
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto('/calendar');
  await button('Studio sync').first().click();
  await page.getByRole('dialog').getByText('Studio sync').waitFor();
  await page.goto('/profile/connections');
  await page.getByPlaceholder('e.g. Calendar sync').fill('Local connector');
  await page.locator('summary').filter({ hasText: 'Choose permissions' }).click();
  await page.locator('input[value="reminders:personal"]').check();
  await button('Create personal key').click();
  await label('New personal API key').waitFor();
  await button('Done').click();
  page.on('dialog', dialog => dialog.accept());
  await button('Revoke').click();
  await button('Revoke').waitFor({ state: 'hidden' });
  const redirect_uri = baseURL + '/oauth-test';
  const { client_id } = await post('auth/connections/register', { client_name: 'Studio client', redirect_uris: [redirect_uri] });
  const code_challenge = createHash('sha256').update(randomBytes(32)).digest('base64url');
  await page.goto('/connect/mcp?' + new URLSearchParams({ client_id, redirect_uri, response_type: 'code', code_challenge, code_challenge_method: 'S256' }));
  await button('Allow access').click();
  await page.waitForURL(url => url.pathname === '/oauth-test' && url.searchParams.has('code'));
  for (const [companyName, days] of [
    ['Maple', 2],
    ['Cedar', 5],
  ]) {
    const { customer } = await post('customers', { companyName });
    const { price } = await post('billing/plans', {
      name: companyName + ' monthly',
      currency: 'NGN',
      amountMinor: 1250000,
      frequency: 'monthly',
      intervalCount: 1,
      trialDays: 0,
      renewal: 'automatic',
    });
    const input = { priceId: price.id, customerId: customer.id, startDate: day(days) };
    const { previewToken } = await post('billing/subscriptions/preview', input);
    await post('billing/subscriptions/activate', { ...input, previewToken });
  }
  await page.goto('/reports?tab=subscriptions');
  await page.getByText('2 subscriptions', { exact: true }).waitFor();
  await button('Customer').click();
  assert.match(await page.locator('tbody tr').first().innerText(), /Cedar/);
  await button('Workspace help').click();
  await page.getByLabel('Search help').fill('follow a subscription');
  await page.getByRole('heading', { name: 'Follow a subscription renewal', exact: true }).waitFor();
  await button('Close help').click();
  await capture('subscriptions-report');
  await page.getByPlaceholder('Search…').fill('Maple');
  assert.equal(await page.locator('tbody tr').count(), 1);
  await button('Remind me').click();
  assert.ok(await page.getByLabel('Date', { exact: true }).isDisabled());
  await page.getByLabel('Send timing and status to workspace webhooks').check();
  await button('Save').click();
  await page.getByRole('link', { name: 'Following' }).click();
  await page.getByText(/Follows renewal/).waitFor();
  await button('Edit').click();
  assert.ok(await page.getByLabel('Send timing and status to workspace webhooks').isChecked());
  const income = await post('accounting/accounts', { number: '4199', name: 'Consulting', accountClass: 'income' });
  const expense = await post('accounting/accounts', { number: '5199', name: 'Software', accountClass: 'expense' });
  for (const [path, action, kind, valid, invalid] of [
    ['/invoices', 'New Invoice', 'Income', income.account.id, expense.account.id],
    ['/expenses', 'Record Expense', 'Expense', expense.account.id, income.account.id],
  ]) {
    await page.goto(path);
    await button(action).click();
    const field = page.getByRole('combobox', { name: new RegExp(kind + ' posting account') });
    await field.locator('option[value="' + valid + '"]').waitFor({ state: 'attached' });
    assert.equal(await field.inputValue(), '');
    assert.equal(await field.locator('option[value="' + invalid + '"]').count(), 0);
    await field.selectOption(valid);
    assert.equal(await field.inputValue(), valid);
    await button('Help with Choose a posting account').click();
    await page.getByRole('heading', { name: 'Choose a posting account', exact: true }).waitFor();
    await button('Close help').click();
    assert.equal(await field.inputValue(), valid);
  }
  assert.deepEqual(errors, []);
  console.log('Reminder, calendar, OAuth consent, key lifecycle, subscription, help and posting account browser checks passed.');
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
}

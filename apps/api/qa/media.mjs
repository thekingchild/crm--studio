// Run after pnpm build with the QA Playwright package installed.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { createApp } from '../dist/app.js';
import { loadEnv } from '../dist/config/env.js';

let api;
const dir = await mkdtemp(join(tmpdir(), 'media-browser-'));
const server = serve({ fetch: req => api.fetch(req), hostname: '127.0.0.1', port: 0 });
await once(server, 'listening');
const baseURL = 'http://127.0.0.1:' + server.address().port;
api = createApp({ env: loadEnv({ NODE_ENV: 'test', APP_URL: baseURL, STORAGE_LOCAL_DIR: dir }) });
api.get('/assets/*', serveStatic({ root: 'apps/web/dist' }));
api.get('*', serveStatic({ path: 'apps/web/dist/index.html' }));
let browser;
try {
  browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || undefined });
  const page = await browser.newPage({ baseURL, viewport: { width: 1366, height: 900 } });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.route('**/*', r => (new URL(r.request().url()).origin === baseURL ? r.continue() : r.abort()));
  const button = name => page.getByRole('button', { name, exact: true });
  const setup = await page.request.post('/api/v1/auth/setup', {
    data: {
      workspaceName: 'Lighthouse',
      adminName: 'Ada',
      adminEmail: 'owner@example.test',
      password: 'A1!' + randomUUID(),
      timezone: 'UTC',
      defaultCurrency: 'USD',
    },
  });
  assert.equal(setup.status(), 201);
  await page.goto('/media');
  await button('Storage limit').click();
  await page.getByLabel('Workspace limit (MiB)').fill('50');
  await button('Save limit').click();
  await page.getByText(/of 50 MiB/).waitFor();
  await button('Upload files').click();
  const png = await sharp({ create: { width: 400, height: 250, channels: 3, background: '#5179c5' } })
    .png()
    .toBuffer();
  await page.getByLabel('Choose files', { exact: true }).setInputFiles([
    { name: 'Brand sample.png', mimeType: 'image/png', buffer: png },
    { name: 'Leads.csv', mimeType: 'text/csv', buffer: Buffer.from('name,email') },
    { name: 'Publications and research notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Ideas for next quarter') },
  ]);
  await button('Upload').click();
  await button('Manage Leads.csv').click();
  await page.getByLabel('Who can access these files?').selectOption('public');
  await button('Save access').click();
  await button('Copy public URL').waitFor();
  await page.locator('.ml-preview img').evaluate(el => el.decode());
  if (process.env.CRM_CAPTURE) await page.screenshot({ animations: 'disabled', path: process.env.CRM_CAPTURE + '-desktop.png' });
  await button('List view').click();
  await page.getByLabel('Sort by', { exact: true }).selectOption('size');
  await page.locator('.ml-list article').first().waitFor();
  assert.match(await page.locator('.ml-list article').first().innerText(), /Brand sample/);
  await page.setViewportSize({ width: 390, height: 844 });
  const fits = async selector => assert.ok(await page.locator(selector).evaluate(el => el.scrollWidth <= el.clientWidth + 1), selector);
  await fits('.ml-root');
  if (process.env.CRM_CAPTURE) await page.screenshot({ animations: 'disabled', path: process.env.CRM_CAPTURE + '-mobile.png' });
  await button('Grid view').click();
  await fits('.ml-root');
  await button('Public').click();
  await button('Manage Leads.csv').click();
  await fits('.ml-dialog');
  await page.getByLabel('Who can access these files?').selectOption('private');
  await button('Save access').click();
  await page.getByText('No files here').waitFor();
  await button('Personal').click();
  await button('Manage Leads.csv').click();
  await button('Delete').click();
  await button('Delete permanently').click();
  await button('Manage Leads.csv').waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  console.log('Media gallery desktop and mobile checks passed.');
} finally {
  await browser?.close();
  server.close();
  await rm(dir, { recursive: true, force: true });
}

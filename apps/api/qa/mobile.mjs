// Disposable Chrome profile, synthetic in-memory API and local push stand-ins.
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { chromium, request } from 'playwright';
import { createApp } from '../dist/app.js';
import { loadEnv } from '../dist/config/env.js';

const temp = await mkdtemp(join(tmpdir(), 'crm-install-'));
const root = 'apps/web/dist';
const worker = await readFile(root + '/sw.js', 'utf8');
let release = worker;
const api = createApp({
  env: loadEnv({
    NODE_ENV: 'test',
    STORAGE_LOCAL_DIR: temp,
    VAPID_PRIVATE_KEY: generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ format: 'jwk' }).d,
  }),
  pushRequest: async () => ({ status: 201, contentType: '', bytes: Buffer.alloc(0) }),
  rateLimitDefaultPerMin: 1200,
  pdfRenderer: async () => Buffer.from('%PDF-1.4\n%fixture'),
});
api.get('/sw.js', c => c.body(release, 200, { 'Content-Type': 'application/javascript', 'Cache-Control': 'no-cache' }));
api.get('/manifest.webmanifest', async c =>
  c.body(await readFile(root + '/manifest.webmanifest', 'utf8'), 200, { 'Content-Type': 'application/manifest+json' }),
);
api.get('/*', serveStatic({ root }));
api.get('*', serveStatic({ path: root + '/index.html' }));
const server = serve({ fetch: api.fetch, hostname: '127.0.0.1', port: 0 });
await once(server, 'listening');
const baseURL = 'http://127.0.0.1:' + server.address().port;
const manifestId = baseURL + '/';
let context;
let cdp;
let installed = false;
try {
  context = await chromium.launchPersistentContext(join(temp, 'chrome'), {
    channel: process.env.CHROME_CHANNEL || undefined,
    headless: !process.env.HEADED,
    baseURL,
    viewport: null,
    env: { ...process.env, HOME: temp, XDG_CONFIG_HOME: temp, XDG_DATA_HOME: temp, XDG_CACHE_HOME: temp },
    args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  });
  context.setDefaultTimeout(12000);
  await context.route('**/*', route => (new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort()));
  const call = async (path, data, method = data ? 'POST' : 'GET') => {
    const response = await context.request.fetch('/api/v1/' + path, { method, data });
    assert.ok(response.ok(), path + ' ' + response.status());
    assert.match(response.headers()['cache-control'], /no-store/);
    return response.json();
  };
  const password = randomUUID() + 'Aa1!';
  await call('auth/setup', {
    adminName: 'Synthetic Owner',
    adminEmail: 'owner@example.test',
    workspaceName: 'Private Company',
    password,
    defaultCurrency: 'NGN',
    timezone: 'UTC',
  });
  const { customer } = await call('customers', { companyName: 'Unique Customer' });
  const { invoice } = await call('invoices', {
    customerId: customer.id,
    issueDate: '2024-03-01',
    dueDate: '2024-04-01',
    currency: 'NGN',
    status: 'sent',
    items: [{ name: 'Work', quantity: 1, unitPriceMinor: 18000000 }],
  });
  const { role } = await call('roles', { name: 'Reader', permissions: ['tasks:read'] });
  const email = 'reader@example.test';
  const { temporaryPassword } = await call('members/invite', { email, name: 'Second User', roleId: role.id });
  const page = context.pages()[0];
  await page.goto('/');
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  cdp = await context.newCDPSession(page);
  const manifest = await cdp.send('Page.getAppManifest');
  assert.deepEqual(manifest.errors, []);
  assert.equal(JSON.parse(manifest.data).display, 'standalone');
  assert.deepEqual((await cdp.send('Page.getInstallabilityErrors')).installabilityErrors, []);
  console.log('Manifest, service worker and installability passed');
  if (process.env.CHECK_INSTALL) {
    await cdp.send('PWA.install', { manifestId, installUrlOrBundleUrl: manifestId });
    installed = true;
    await cdp.send('PWA.changeAppUserSettings', { manifestId, displayMode: 'standalone' });
    const [app] = await Promise.all([context.waitForEvent('page'), cdp.send('PWA.launch', { manifestId })]);
    await app.waitForURL(manifestId);
    assert.equal(await app.evaluate(() => matchMedia('(display-mode: standalone)').matches), true);
    await app.locator('.figure-card').first().waitFor();
    await app.locator('.today-action[href*="finance-overdue-invoices"]').press('Enter');
    await app.locator('[data-record="' + invoice.id + '"]').waitFor();
    await app.goBack();
    await app.locator('.today-action[href*="finance-overdue-invoices"]').waitFor();
    await app.close();
    console.log('Installed app opened Home in standalone mode');
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 250, downloadThroughput: 600000, uploadThroughput: 100000 });
  const source = page.locator('.today-action[href*="finance-overdue-invoices"]');
  await source.press('Enter');
  await page.locator('[data-record="' + invoice.id + '"]').waitFor();
  await page.goBack();
  await source.waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  console.log('Narrow Home, filtered invoices and Back passed with throttling');
  const cacheKeys = () =>
    page.evaluate(async () => Promise.all((await caches.keys()).map(async name => [name, (await (await caches.open(name)).keys()).map(r => r.url)])));
  const pdfPath = '/api/v1/billing/documents/invoice/' + invoice.id + '/pdf';
  assert.equal(
    await page.evaluate(async path => {
      const response = await fetch(path);
      return response.ok && response.headers.get('content-type') === 'application/pdf' && response.headers.get('cache-control').includes('no-store');
    }, pdfPath),
    true,
  );
  const initial = await cacheKeys();
  assert.equal(initial.length, 1);
  assert.equal(initial[0][1].length, 1);
  assert.match(initial[0][1][0], /\/assets\/offline-[a-f0-9]{64}\.html$/);
  release = worker.replace(/prefix [+] '[a-f0-9]{64}'/, "prefix + 'next-release'");
  await page.evaluate(async () => {
    await (await navigator.serviceWorker.ready).update();
  });
  await page.getByText('Update available').waitFor();
  await page.getByRole('button', { name: 'Later', exact: true }).click();
  await page.reload();
  await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'Update now' }).click()]);
  await source.waitFor();
  assert.equal((await cacheKeys()).length, 1);
  assert.notDeepEqual(await cacheKeys(), initial);
  console.log('Postpone, install update and cache cleanup passed');
  await context.setOffline(true);
  await page.getByText('CRM Studio is offline').waitFor();
  assert.doesNotMatch(await page.locator('body').innerText(), /Private Company|Owner|Customer|180,000/);
  assert.equal(
    await page.evaluate(
      path =>
        fetch(path).then(
          () => true,
          () => false,
        ),
      pdfPath,
    ),
    false,
  );
  await page.reload();
  await page.getByText('CRM Studio is offline').waitFor();
  assert.doesNotMatch(await page.content(), /Private Company|Owner|Customer|180,000/);
  await context.setOffline(false);
  await page.getByRole('link', { name: 'Try again' }).click();
  await source.waitFor();
  await context.setOffline(true);
  await page.locator('#connection-lock').waitFor();
  await context.setOffline(false);
  await source.waitFor();
  console.log('Open and cold offline privacy checks passed');
  await page.setViewportSize({ width: 1280, height: 900 });
  const button = name => page.getByRole('button', { name, exact: true }).first();
  const openNew = async () => {
    await button('New task').click();
    await button('Sync draft').waitFor();
  };
  const taskCopies = () =>
    page.evaluate(() =>
      Object.keys(localStorage)
        .filter(key => key.startsWith('crm:task-title:'))
        .map(key => localStorage.getItem(key)),
    );
  const { workspace, user } = await call('auth/me');
  const path = '/api/v1/editor-drafts/task/new';
  const headers = { 'X-Editor-Owner': workspace.id + ':' + user.id };
  const readDraft = async () => (await (await context.request.get(path, { headers })).json()).draft;
  await call('projects', { name: 'Mobile verification', key: 'MOB' });
  await page.reload();
  const before = (await call('workspace/bootstrap')).tasks.length;
  await page.evaluate(() => {
    const original = Storage.prototype.getItem;
    Storage.prototype.getItem = function (name) {
      if (name.startsWith('crm:task-title:')) throw new DOMException('Storage denied', 'SecurityError');
      return original.call(this, name);
    };
  });
  await openNew();
  await page.getByText(/Could not load draft storage/).waitFor();
  await page.getByRole('textbox', { name: 'Task title', exact: true }).fill('Online with storage disabled');
  await button('Create task').click();
  await page.getByRole('heading', { name: 'New task', exact: true }).waitFor({ state: 'hidden' });
  assert.equal((await call('workspace/bootstrap')).tasks.length, before + 1);
  await page.reload();
  console.log('Explicit online task creation passed with device storage blocked');
  await openNew();
  const title = page.getByRole('textbox', { name: 'Task title', exact: true });
  await title.fill('Initial title');
  assert.deepEqual(await taskCopies(), []);
  const lock = page.locator('#connection-lock');
  await context.setOffline(true);
  await lock.waitFor();
  assert.equal(await lock.getByRole('textbox').count(), 0);
  assert.doesNotMatch(await page.locator('body').innerText(), /Initial title/);
  await context.setOffline(false);
  await lock.waitFor({ state: 'hidden' });
  await page.getByLabel(/Enable offline editing/).check();
  await context.setOffline(true);
  await page.setViewportSize({ width: 360, height: 740 });
  await lock.getByRole('textbox').waitFor();
  assert.ok(await lock.evaluate(el => el.scrollWidth <= el.clientWidth));
  assert.equal(await lock.getByRole('textbox').inputValue(), 'Initial title');
  await lock.getByRole('textbox').fill('Synthetic offline title');
  await button('Save on device').click();
  await lock.getByText(/Saved on this device/).waitFor();
  assert.equal((await taskCopies()).length, 1);
  assert.doesNotMatch(JSON.stringify(await taskCopies()), /Synthetic/);
  await context.setOffline(false);
  await lock.waitFor({ state: 'hidden' });
  assert.equal(await title.inputValue(), 'Synthetic offline title');
  assert.equal(await readDraft(), null);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.reload();
  await openNew();
  assert.equal(await title.inputValue(), '');
  await button('Use device title').click();
  assert.equal(await title.inputValue(), 'Synthetic offline title');
  await button('Sync draft').click();
  await page.getByText(/Draft synced for 7 days/).waitFor();
  const synced = await readDraft();
  assert.equal(synced.data.title, 'Synthetic offline title');
  assert.ok((await context.request.put(path, { headers, data: { revision: synced.revision, data: { ...synced.data, title: 'Other session' } } })).ok());
  await title.fill('Current session');
  await button('Sync draft').click();
  await page.getByText(/The synced draft changed/).waitFor();
  await button('Keep my title').click();
  assert.equal((await readDraft()).data.title, 'Other session');
  await button('Sync draft').click();
  await page.getByText(/Draft synced for 7 days/).waitFor();
  assert.equal((await readDraft()).data.title, 'Current session');
  assert.equal((await call('workspace/bootstrap')).tasks.length, before + 1);
  for (const label of ['Discard synced draft', 'Discard device copy']) {
    page.once('dialog', dialog => dialog.accept());
    await button(label).click();
    await button(label).waitFor({ state: 'hidden' });
  }
  assert.equal(await readDraft(), null);
  assert.deepEqual(await taskCopies(), []);
  await page.getByLabel(/Enable offline editing/).check();
  await button('Save on device').click();
  await page.getByText(/Saved on this device/).waitFor();
  console.log('Encrypted offline title, reload, explicit sync, competing revisions and discard passed');

  const session = await call('auth/me');
  await context.setOffline(true);
  await lock.getByRole('textbox').waitFor();
  await page.route('**/api/v1/auth/me', route => route.fulfill({ json: { ...session, workspace: { ...session.workspace, id: randomUUID() } } }), { times: 1 });
  await context.setOffline(false);
  await lock.getByText('Session changed').waitFor();
  assert.equal(await lock.getByRole('textbox').count(), 0);
  assert.doesNotMatch(await page.locator('body').innerText(), /Current session/);
  console.log('Workspace switch during disconnect locked the editor');
  await page.goto('/settings/billing');
  await button('PDF & Branding').click();
  await page.getByLabel('Application browser title').fill('Sample Studio');
  for (const kind of ['company logo', 'favicon']) {
    await page.getByLabel('Upload ' + kind).setInputFiles('apps/web/public/icon-192.png');
    await button('Remove ' + kind).waitFor();
  }
  const rte = page.locator('.tiptap[contenteditable]').first();
  await rte.click();
  await rte.press('Control+b');
  await page.keyboard.type('Welcome to our studio');
  await button('Save branding').click();
  await page.waitForFunction(() => document.title.includes('Sample Studio') && document.querySelector('link[rel="icon"]').href.includes('/favicon-'));
  await page.goto('/kb');
  await page.locator('.shared-intro strong').filter({ hasText: 'Welcome to our studio' }).waitFor();
  assert.equal(await page.title(), 'Sample Studio');
  const head = await (await context.request.get('/api/v1/public/site-branding/head')).text();
  assert.match(head, /og:description" content="Welcome to our studio"/);
  assert.doesNotMatch(head, /Private Company|Unique Customer|180,000/);
  const uploaded = await call('public/site-branding');
  assert.ok(head.includes(uploaded.logoUrl) && head.includes(uploaded.faviconUrl));
  const branded = await cdp.send('Page.getAppManifest');
  assert.deepEqual(branded.errors, []);
  const { icons, name } = JSON.parse(branded.data);
  assert.equal(name, 'Sample Studio');
  assert.deepEqual(
    icons.map(icon => icon.sizes),
    ['192x192', '512x512'],
  );
  for (const icon of icons) {
    const url = new URL(icon.src, baseURL);
    assert.equal(url.searchParams.get('v'), uploaded.logoUrl.split('/').pop());
    const response = await context.request.get(url.href);
    assert.equal(response.headers()['content-type'], 'image/png');
    assert.equal((await response.body()).readUInt32BE(16), parseInt(icon.sizes, 10));
  }
  console.log('Installed app manifest and workspace logo variants passed');
  await call('billing/branding', { faviconUrl: null, logoUrl: null, browserTitle: '', shareHtml: '' }, 'PATCH');
  const reset = await call('public/site-branding');
  assert.equal(reset.faviconUrl, null);
  assert.equal(reset.logoUrl, null);
  assert.equal(reset.browserTitle, 'CRM Studio');
  assert.equal(reset.shareHtml, '');
  await page.goto('/');
  await source.waitFor();
  assert.equal((await taskCopies()).length, 1);
  console.log('Company logo, favicon, browser title and formatted public introduction passed');

  const sibling = await context.newPage();
  await sibling.goto('/');
  await sibling.locator('.figure-card').first().waitFor();
  await page.setViewportSize({ width: 1280, height: 900 });
  const signOut = page.getByRole('button', { name: 'Sign out', exact: true });
  await page.route('**/api/v1/auth/logout', route => route.abort(), { times: 1 });
  await signOut.click();
  await page.getByText(/Sign-out was not confirmed/).waitFor();
  await source.waitFor();
  await signOut.click();
  await sibling.getByText('Session changed').waitFor();
  assert.equal(await sibling.locator('.figure-card').count(), 0);
  await page.getByRole('button', { name: 'Sign in', exact: true }).waitFor();
  assert.deepEqual(await taskCopies(), []);
  await call('auth/login', { email, password: temporaryPassword });
  assert.equal((await context.request.get(path, { headers })).status(), 403);
  assert.equal((await context.request.patch('/api/v1/billing/branding', { data: { browserTitle: 'Forbidden' } })).status(), 403);
  await page.setViewportSize({ width: 360, height: 800 });
  await cdp.send('Browser.setPermission', { permission: { name: 'notifications' }, setting: 'denied', origin: baseURL });
  await page.goto('/profile/notifications');
  await page.getByText('Allow notifications in your browser settings.').waitFor();
  await context.grantPermissions(['notifications'], { origin: baseURL });
  await page.addInitScript(() => {
    let subscription = null;
    PushManager.prototype.subscribe = async () =>
      (subscription = {
        endpoint: 'https://fcm.googleapis.com/fcm/send/synthetic',
        unsubscribe: async () => {
          subscription = null;
          return true;
        },
      });
    PushManager.prototype.getSubscription = async () => subscription;
  });
  await page.goto('/profile/notifications');
  const enable = page.getByRole('button', { name: 'Turn on alerts' });
  await enable.waitFor();
  assert.equal((await call('auth/task-push')).binding, null);
  await enable.press('Enter');
  await page.getByText('Alerts are on for this session.').waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.getByRole('button', { name: 'Turn off alerts' }).click();
  await enable.waitFor();
  assert.equal((await call('auth/task-push')).binding, null);
  await enable.click();
  await page.getByText('Alerts are on for this session.').waitFor();
  const sw = context.serviceWorkers().at(-1);
  await sw.evaluate(() => {
    self.registration.pushManager.getSubscription = async () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/synthetic' });
    self.registration.showNotification = async (title, options) => {
      self.notice = { title, ...options };
    };
    self.clients.openWindow = async path => {
      self.opened = path;
    };
    self.trigger = async type => {
      self.opened = null;
      let pending;
      const event = Object.assign(new Event(type), {
        notification: { ...self.notice, close() {} },
        waitUntil: promise => {
          pending = promise;
        },
      });
      self.dispatchEvent(event);
      await pending;
      return self.opened;
    };
  });
  const notice = await sw.evaluate(async () => {
    await self.trigger('push');
    return self.notice;
  });
  assert.equal(notice.body, 'New activity');
  assert.doesNotMatch(JSON.stringify(notice), /Owner|Private Company|User|Customer|180,000/);
  assert.equal(await sw.evaluate(() => self.trigger('notificationclick')), '/my-tasks');
  await call('auth/task-push', undefined, 'DELETE');
  assert.equal(await sw.evaluate(() => self.trigger('notificationclick')), null);
  await page.reload();
  await enable.click();
  await page.getByText('Alerts are on for this session.').waitFor();
  assert.equal(await sw.evaluate(() => self.trigger('notificationclick')), null);
  await sw.evaluate(() => self.trigger('push'));
  const admin = await request.newContext({ baseURL });
  try {
    assert.ok((await admin.post('/api/v1/auth/login', { data: { email: 'owner@example.test', password } })).ok());
    assert.ok((await admin.patch('/api/v1/roles/' + role.id, { data: { permissions: ['reports:read'] } })).ok());
  } finally {
    await admin.dispose();
  }
  assert.equal(await sw.evaluate(() => self.trigger('notificationclick')), null);
  await sw.evaluate(async () => {
    self.notice = null;
    await self.trigger('push');
  });
  assert.equal(await sw.evaluate(() => self.notice), null);
  await context.setOffline(true);
  await page.reload();
  await page.getByText('CRM Studio is offline').waitFor();
  assert.doesNotMatch(await page.content(), /Private Company|Owner|Second User/);
  console.log('Shared browser, opt-in, private notification, revocation and role changes passed');
} finally {
  if (installed) await cdp.send('PWA.uninstall', { manifestId }).catch(() => {});
  await context?.close();
  server.closeAllConnections();
  server.close();
  await rm(temp, { recursive: true, force: true });
}

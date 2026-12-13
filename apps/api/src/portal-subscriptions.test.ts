import { randomUUID } from 'node:crypto';
import { it, expect, onTestFinished } from 'vitest';
import { createDb, type DbClient } from '@crm-studio/db';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { DrizzleAuthStore } from './services/auth-store.js';
import { AuthService } from './services/auth-service.js';
import { BackupService } from './services/backup-service.js';
import { LocalStorageService } from './services/storage-service.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { DrizzleNotificationStore, MemoryNotificationStore } from './services/notification-store.js';

async function verify(db?: DbClient) {
  const dir = await mkdtemp('/tmp/sub04-');
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const env = loadEnv({ STORAGE_LOCAL_DIR: dir, NODE_ENV: 'test', ENCRYPTION_KEY: randomUUID() });
  const notificationStore = db ? new DrizzleNotificationStore(db) : new MemoryNotificationStore();
  const app = createApp({ db, env, notificationStore, notificationQueueDispatcher: { enqueue: async () => {} } });
  let owner = '';
  const raw = (path: string, data?: unknown, cookie = owner, method = data ? 'POST' : 'GET') =>
    app.request('/api/v1/' + path, { method, headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(data) });
  const call = async (path: string, data?: unknown, status = 200, cookie = owner, method?: string) => {
    const r = await raw(path, data, cookie, method);
    expect(r.status, path + ' ' + (r.ok ? '' : await r.clone().text())).toBe(status);
    return r.json();
  };
  const password = 'StrongPassword1!';
  const cookie = (r: Response) => r.headers.get('set-cookie')!.split(';')[0]!;
  const setup = await raw('auth/setup', {
    workspaceName: 'Subscriptions',
    defaultCurrency: 'NGN',
    timezone: 'UTC',
    adminName: 'Owner',
    adminEmail: 'owner@example.test',
    password,
  });
  owner = cookie(setup);
  const { workspace } = await setup.json();
  if (db)
    await call(
      'notifications/email-config',
      { provider: 'resend', enabled: true, fromName: 'Portal', fromEmail: 'sender@fixture.test', apiKey: 'fake-test-key' },
      200,
      owner,
      'PUT',
    );
  const { customer } = await call('customers', { companyName: 'Client' }, 201);
  const other = (await call('customers', { companyName: 'Other' }, 201)).customer;
  const login = async (firstName: string, invoices: boolean, approvals: boolean, customerId = customer.id, emailOptIn = true) => {
    const email = firstName + '@example.test';
    const { contact } = await call('customers/' + customerId + '/contacts', { firstName, email, emailOptIn }, 201);
    const path = 'contacts/' + contact.id + '/portal';
    await call(path, { portalEnabled: true, password, permissions: { invoices, approvals } }, 200, owner, 'PUT');
    return { id: contact.id, path, token: cookie(await raw('portal/auth/login', { email, password }, '')) };
  };
  const client = await login('buyer', true, true);
  const reader = await login('billing', true, false);
  const denied = await login('denied', false, true);
  const outsider = await login('other', true, true, other.id);
  const removed = await login('removed', true, false);
  const peer = await login('peer', true, true, customer.id, false);
  const terms = { name: 'Care', amountMinor: 12000, currency: 'NGN', frequency: 'monthly', intervalCount: 1, trialDays: 0, renewal: 'automatic' };
  const plans = 'billing/plans';
  const { price } = await call(plans, terms, 201);
  const { price: plus } = await call(plans, { ...terms, name: 'Plus', amountMinor: 18000 }, 201);
  const input = { customerId: customer.id, priceId: price.id, startDate: '2032-01-01' };
  const { previewToken } = await call('billing/subscriptions/preview', input);
  const { scheduleId } = await call('billing/subscriptions/activate', { ...input, previewToken }, 201);
  const list = 'portal/subscriptions';
  const portal = list + '/' + scheduleId + '/changes/';
  const staff = 'billing/subscriptions/' + scheduleId;
  const cancel = { action: 'cancel', timing: 'renewal' };
  const upgrade = { action: 'upgrade', timing: 'renewal', targetPriceId: plus.id };
  const review = (data: object, status = 200, token = client.token) => call(portal + 'preview', data, status, token);
  const confirm = async (data: object) => ({ ...data, previewToken: (await review(data)).previewToken, requestId: randomUUID(), confirm: true });
  const save = (data: object, status = 200, token = client.token) => call(portal + 'accept', data, status, token);
  const grant = (revision: number, targetPriceIds: string[], status = 200) =>
    call(staff + '/portal', { revision, targetPriceIds, allowCancel: true }, status, owner, 'PUT');
  await call(list, undefined, 403, denied.token);
  expect((await call(list, undefined, 200, outsider.token)).subscriptions).toEqual([]);
  await review(cancel, 404, outsider.token);
  await review(cancel, 403, reader.token);
  await review(cancel, 403);
  await grant(0, [plus.id]);
  await grant(0, [], 409);
  const rows = async (token = client.token) => (await call(list, undefined, 200, token)).subscriptions;
  expect(await rows(reader.token)).toMatchObject([{ scheduleId, nextAmountMinor: 12000, allowCancel: false, prices: [] }]);
  expect(await rows()).toMatchObject([{ scheduleId, allowCancel: true, prices: [{ id: plus.id }] }]);
  expect(JSON.stringify(await rows())).not.toContain('subscriptionState');
  const impersonated = cookie(await raw(client.path + '/impersonate', { reason: 'Check portal controls' }));
  await review(cancel, 403, impersonated);
  await review({ ...cancel, timing: 'now' }, 400);
  await review({ ...cancel, action: 'pause' }, 400);
  await review({ ...upgrade, targetPriceId: randomUUID() }, 403);
  const stale = await confirm(upgrade);
  await save({ ...stale, confirm: false }, 400);
  await save(stale, 403, reader.token);
  await save(stale, 409, peer.token);
  const { price: newPrice } = await call(plans, { ...terms, name: 'Plus', amountMinor: 20000, previousPriceId: plus.id }, 201);
  await save(stale, 409);
  expect((await rows())[0].prices).toEqual([]);
  await grant(1, [newPrice.id]);
  const action = { ...upgrade, targetPriceId: newPrice.id };
  const accepted = await confirm(action);
  const [first, retry] = await Promise.all([save(accepted), save(accepted)]);
  expect(first).toEqual(retry);
  expect(first).toMatchObject({ effectiveDate: input.startDate, nextAmountMinor: 20000 });
  expect(first).not.toHaveProperty('actorId');
  expect(first).not.toHaveProperty('sourceInvoiceId');
  expect(await rows()).toMatchObject([{ nextAmountMinor: 20000, pending: { action: 'upgrade', effectiveDate: input.startDate }, prices: [] }]);
  expect((await call(staff + '/changes')).changes).toMatchObject([{ portalCustomerId: customer.id, actorId: client.id, requestId: accepted.requestId }]);
  const logs = await notificationStore.listDeliveryLogs(workspace.id);
  expect(logs.map(l => l.contactId).sort()).toEqual([client.id, reader.id, removed.id].sort());
  expect(logs[0]?.bodyPreview).toContain(input.startDate);
  const { generated } = await call('billing/recurring/run-due', { asOfDate: input.startDate });
  expect(generated).toMatchObject([{ totalMinor: 20000 }]);
  await grant(4, [price.id]);
  const down = await confirm({ action: 'downgrade', targetPriceId: price.id, timing: 'renewal' });
  await grant(5, []);
  await save(down, 409);
  await review({ action: 'downgrade', targetPriceId: price.id, timing: 'renewal' }, 403);
  const cancelRequest = await confirm(cancel);
  const pause = { action: 'pause', timing: 'now' };
  const quote = await call(staff + '/changes/preview', pause);
  const race = await Promise.all([
    raw(staff + '/changes/accept', { ...pause, previewToken: quote.previewToken, requestId: randomUUID() }),
    raw(portal + 'accept', cancelRequest, client.token),
  ]);
  expect(race.map(r => r.status).sort()).toEqual([200, 409]);
  expect((await call(staff + '/changes')).changes).toHaveLength(2);
  await call(client.path, { portalEnabled: false, revoke: true }, 200, owner, 'PUT');
  await save(accepted, 401);
  await call(list, undefined, 401, client.token);
  if (db) {
    const { processEmailNotificationJob } = await import('../../worker/src/index.js');
    const deliveries: string[] = [];
    const send = (contactId: string) =>
      processEmailNotificationJob(
        db,
        { workspaceId: workspace.id, logId: logs.find(l => l.contactId === contactId)!.id },
        env.ENCRYPTION_KEY,
        async (_, init) => {
          deliveries.push(...JSON.parse(String(init?.body)).to);
          return Response.json({ id: randomUUID() });
        },
      );
    await call('contacts/' + removed.id, undefined, 200, owner, 'DELETE');
    expect((await send(removed.id)).status).toBe('skipped');
    expect((await send(client.id)).status).toBe('skipped');
    expect((await send(reader.id)).status).toBe('sent');
    await send(reader.id);
    expect(deliveries).toEqual(['billing@example.test']);
    const next = { ...input, startDate: '2033-01-01' };
    const second = await call(
      'billing/subscriptions/activate',
      { ...next, previewToken: (await call('billing/subscriptions/preview', next)).previewToken },
      201,
    );
    await call('billing/subscriptions/' + second.scheduleId + '/portal', { revision: 0, allowCancel: true, targetPriceIds: [newPrice.id] }, 200, owner, 'PUT');
    const store = new DrizzleAuthStore(db);
    const backup = new BackupService(db, store, new AuthService(store, env.ENCRYPTION_KEY), new LocalStorageService(dir), env.ENCRYPTION_KEY);
    const migrationPassphrase = randomUUID();
    const run = await backup.createBackup(workspace.id, { trigger: 'manual', includeSecrets: true, migrationPassphrase });
    const { bytes } = await backup.getRunArchive(workspace.id, run.id);
    await backup.restoreArchive(bytes, { targetWorkspaceId: workspace.id, migrationPassphrase });
    owner = cookie(await raw('auth/login', { email: 'owner@example.test', password }, ''));
    expect((await call(staff + '/changes')).changes).toContainEqual(
      expect.objectContaining({ actorId: client.id, portalCustomerId: customer.id, requestId: accepted.requestId }),
    );
    const restored = cookie(await raw('portal/auth/login', { email: 'peer@example.test', password }, ''));
    expect(await rows(restored)).toContainEqual(expect.objectContaining({ scheduleId: second.scheduleId, prices: [], allowCancel: false }));
  }
}

it('restricts portal confirmations to reviewed offers and serializes staff changes', () => verify(), 30000);
const url = process.env.PORTAL_SUBSCRIPTION_TEST_DATABASE_URL;
it.skipIf(!url)(
  'locks portal changes against staff updates in PostgreSQL',
  async () => {
    const { db, queryClient } = createDb(url!);
    try {
      await verify(db);
    } finally {
      await queryClient.end();
    }
  },
  60000,
);

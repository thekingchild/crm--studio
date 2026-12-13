import { createHmac, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { it, expect, vi, onTestFinished } from 'vitest';
import { createDb, type DbClient, recurringInvoices, eq } from '@crm-studio/db';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { PaystackGatewayAdapter, PaymentGatewayRegistry } from './services/payment-gateways.js';
import * as calendar from './services/billing-helpers.js';
import { DrizzleAuthStore } from './services/auth-store.js';
import { AuthService } from './services/auth-service.js';
import { BackupService } from './services/backup-service.js';
import { LocalStorageService } from './services/storage-service.js';

async function verify(db?: DbClient) {
  const dir = await mkdtemp('/tmp/renewals-');
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const env = loadEnv({ NODE_ENV: 'test', ENCRYPTION_KEY: randomUUID(), PAYSTACK_RENEWALS: 'true', STORAGE_LOCAL_DIR: dir });
  const email = 'subscriber@example.test',
    secret = 'sk_test_' + randomUUID(),
    password = 'StrongPassword1!';
  let reusable = false,
    outcome = 'pending',
    timeout = false;
  const charges: string[] = [];
  const adapter = new PaystackGatewayAdapter(async (url, init) => {
    const body = JSON.parse(String(init?.body ?? '{}'));
    if (String(url).endsWith('/initialize'))
      return Response.json({ status: true, data: { authorization_url: 'https://example.test/', reference: body.reference } });
    if (String(url).endsWith('/charge_authorization')) {
      expect(body).toMatchObject({ email, authorization_code: 'AUTH_fake', amount: 12000, currency: 'NGN' });
      charges.push(body.reference);
      if (timeout) throw new Error('Response lost');
      return Response.json({ status: true });
    }
    const reference = String(url).split('/').at(-1)!;
    return Response.json({
      status: true,
      data: {
        id: charges.indexOf(reference) + 20,
        reference,
        status: reference.startsWith('REN-') ? outcome : 'success',
        amount: 12000,
        currency: 'NGN',
        customer: { email },
        authorization: { reusable, channel: 'card', authorization_code: 'AUTH_fake' },
      },
    });
  });
  const app = createApp({
    db,
    env,
    webhookFetchImpl: async () => new Response('OK'),
    paymentGateways: new PaymentGatewayRegistry([adapter]),
    pdfRenderer: async () => Buffer.from('%PDF-1.4'),
  });
  let owner = '',
    client = '';
  const raw = (path: string, data?: unknown, cookie = owner, method = data ? 'POST' : 'GET', extra = {}) =>
    app.request('/api/v1/' + path, { method, headers: { cookie, 'content-type': 'application/json', ...extra }, body: JSON.stringify(data) });
  const call = async (path: string, data?: unknown, status = 200, cookie = owner, method?: string, extra = {}) => {
    const r = await raw(path, data, cookie, method, extra);
    expect(r.status, path + ' ' + (r.ok ? '' : await r.clone().text())).toBe(status);
    return r.json();
  };
  const setup = await raw('auth/setup', {
    workspaceName: 'Recovery',
    defaultCurrency: 'NGN',
    timezone: 'UTC',
    adminName: 'Owner',
    adminEmail: 'owner@example.test',
    password,
  });
  owner = setup.headers.get('set-cookie')!.split(';')[0]!;
  const { workspace } = await setup.json();
  await call(
    'payments/gateways/paystack',
    { enabled: true, mode: 'test', publicKey: 'pk_test_recovery', secretKey: secret, supportedCurrencies: ['NGN'] },
    200,
    owner,
    'PUT',
  );
  const { customer } = await call('customers', { companyName: 'Recovery', email }, 201);
  const login = async (firstName: string, address: string, isPrimary: boolean) => {
    const { contact } = await call('customers/' + customer.id + '/contacts', { firstName, email: address, isPrimary }, 201);
    await call('contacts/' + contact.id + '/portal', { portalEnabled: true, password, permissions: { invoices: true, approvals: true } }, 200, owner, 'PUT');
    const r = await raw('portal/auth/login', { email: address, password }, '');
    return r.headers.get('set-cookie')!.split(';')[0]!;
  };
  client = await login('Primary', email, true);
  const limited = await login('Reader', 'reader@example.test', false);
  const { price } = await call(
    'billing/plans',
    { name: 'Support', amountMinor: 12000, currency: 'NGN', frequency: 'monthly', intervalCount: 1, trialDays: 0, renewal: 'automatic' },
    201,
  );
  const year = new Date().getUTCFullYear() + 1;
  const startDate = year + '-01-01';
  const clock = vi.spyOn(calendar, 'todayIso').mockReturnValue(startDate);
  onTestFinished(() => {
    clock.mockRestore();
  });
  const input = { priceId: price.id, customerId: customer.id, startDate };
  const { previewToken } = await call('billing/subscriptions/preview', input);
  const { scheduleId } = await call('billing/subscriptions/activate', { ...input, previewToken }, 201);
  const scan = async (asOfDate: string) => (await call('billing/recurring/run-due', { asOfDate })).generated;
  const issue = async (date: string) => {
    const [draft] = await scan(date);
    expect(draft.status).toBe('draft');
    return (await call('invoices/' + draft.id + '/send', { channels: ['email'] })).invoice;
  };
  const first = await issue(startDate);
  const path = 'public/invoice/portal-' + first.id + '/pay/';
  const init = await call(path + 'initialize', { provider: 'paystack', payerEmail: email }, 201, client);
  await call(path + 'verify', { provider: 'paystack', reference: init.reference }, 200, client);
  const portal = async (token = client) => call('portal/invoices', undefined, 200, token);
  const authorize = { action: 'authorize', priceId: price.id, paymentId: init.payment.id, amountMinor: 12000, currency: 'NGN', confirm: true };
  const consent = 'portal/renewals/' + scheduleId;
  expect((await portal(limited)).renewals).toEqual([]);
  expect((await portal()).renewals[0]).toMatchObject({ paymentId: init.payment.id });
  await call(consent, authorize, 403, limited);
  await call(consent, authorize, 409, client);
  reusable = true;
  await call(consent, { ...authorize, amountMinor: 11999 }, 409, client);
  await call(consent, authorize, 200, client);
  const { consentId } = (await portal()).renewals[0];
  expect(consentId).toBeTruthy();
  const tick = (invoiceId: string, status = 200) => {
    const ts = String(Date.now()),
      body = { workspaceId: workspace.id, invoiceId };
    const sig = createHmac('sha256', env.ENCRYPTION_KEY)
      .update('renewals:' + ts + ':' + JSON.stringify(body))
      .digest('hex');
    return call('auth/internal/renewals', body, status, '', 'POST', { 'x-crm-worker-ts': ts, 'x-crm-worker-sig': sig });
  };
  await call('auth/internal/renewals', {}, 401, '');
  const second = await issue(year + '-02-01');
  await tick(second.id);
  expect(charges).toEqual([]);
  clock.mockReturnValue(second.dueDate);
  if (db) {
    const { renewalCandidates } = await import('../../worker/src/index.js');
    expect(await renewalCandidates(db, second.dueDate)).toEqual([{ workspaceId: workspace.id, invoiceId: second.id }]);
  }
  reusable = false;
  await tick(second.id);
  expect(charges).toHaveLength(0);
  reusable = true;
  await Promise.all([tick(second.id), tick(second.id)]);
  expect(charges).toHaveLength(1);
  await call('public/invoice/' + second.publicToken + '/pay/initialize', { provider: 'paystack' }, 409, '');
  const reminder = async (days: number) => {
    const asOfDate = calendar.addDaysIso(second.dueDate, days);
    clock.mockReturnValue(asOfDate);
    return (await call('billing/invoices/check-overdue', { asOfDate })).reminders;
  };
  expect(await reminder(1)).toHaveLength(1);
  expect(await reminder(1)).toHaveLength(0);
  expect(await reminder(5)).toHaveLength(0);
  if (db) {
    const { processOverdueInvoicesJob } = await import('../../worker/src/index.js');
    const [manual, worker] = await Promise.all([reminder(7), processOverdueInvoicesJob(db, calendar.addDaysIso(second.dueDate, 7))]);
    expect(manual.length + worker.remindersQueued).toBe(1);
  } else expect(await reminder(7)).toHaveLength(1);
  await tick(second.id);
  expect(charges).toHaveLength(1);
  const schedule = async () => (await call('billing/recurring')).schedules[0];
  const { endpoint } = await call(
    'webhooks/endpoints',
    { name: 'Overdue holds', url: 'https://hooks.example.test/holds', events: ['subscription.suspended', 'subscription.activated'] },
    201,
  );
  const events = async () =>
    (await call('webhooks/deliveries?endpointId=' + endpoint.id)).deliveries
      .map((d: { payloadJson: { data: { reason: string } } }) => d.payloadJson.data.reason)
      .sort();
  expect(await reminder(14)).toHaveLength(1);
  expect(await events()).toEqual([]);
  expect((await schedule()).recovery.suspended).toBe(false);
  expect(await reminder(15)).toHaveLength(0);
  expect((await schedule()).recovery.suspended).toBe(true);
  expect(await scan(year + '-03-03')).toEqual([]);
  if (db) {
    const { processRecurringScanJob } = await import('../../worker/src/index.js');
    expect((await processRecurringScanJob(db, 'http://localhost', year + '-03-03')).invoicesGenerated).toBe(0);
  }
  expect(await events()).toEqual(['overdue']);
  const revenue = async () => (await call('reports/revenue-mrr?from=' + year + '-02-01&to=' + year + '-03-31')).report;
  expect((await revenue()).subscriptionMovements).toMatchObject([{ openingMinor: 12000, suspendedMinor: 12000, closingMinor: 0 }]);
  const callback = {
    event: 'charge.success',
    data: { id: 20, reference: charges[0], currency: 'NGN', amount: 12000, authorization: { authorization_code: 'AUTH_fake' } },
  };
  const webhook = () =>
    call('webhooks/paystack', callback, 200, '', 'POST', {
      'x-paystack-signature': createHmac('sha512', secret).update(JSON.stringify(callback)).digest('hex'),
    });
  await webhook();
  expect((await webhook()).duplicate).toBe(true);
  await tick(second.id);
  expect((await schedule()).recovery).toBeUndefined();
  expect((await portal()).payments.filter((p: { invoiceId: string }) => p.invoiceId === second.id)).toHaveLength(1);
  expect(await reminder(16)).toHaveLength(0);
  expect(await events()).toEqual(['overdue', 'recovered']);
  expect((await revenue()).subscriptionMovements).toMatchObject([{ openingMinor: 12000, suspendedMinor: 12000, resumedMinor: 12000, closingMinor: 12000 }]);
  const queued = { workspaceId: workspace.id, invoiceId: second.id, eventType: 'invoice.overdue', channels: ['email'], daysOverdue: 14 };
  const ts = String(Date.now());
  const signature = createHmac('sha256', env.ENCRYPTION_KEY)
    .update('scheduled-invoice-delivery:' + ts + ':' + JSON.stringify(queued))
    .digest('hex');
  expect(await call('auth/internal/notifications/invoice/send', queued, 200, '', 'POST', { 'x-crm-worker-ts': ts, 'x-crm-worker-sig': signature })).toEqual({
    statuses: [],
  });
  const third = await issue(year + '-03-03');
  clock.mockReturnValue(third.dueDate);
  timeout = true;
  await tick(third.id, 503);
  timeout = false;
  await tick(third.id);
  expect(charges).toHaveLength(2);
  outcome = 'failed';
  await tick(third.id);
  for (const day of [3, 7, 10]) {
    clock.mockReturnValue(calendar.addDaysIso(third.dueDate, day));
    await tick(third.id);
    await tick(third.id);
  }
  expect(charges).toHaveLength(4);
  expect(new Set(charges).size).toBe(4);
  await call('invoices/' + third.id + '/void', {});
  const late = await issue(year + '-04-01');
  clock.mockReturnValue(late.dueDate);
  await tick(late.id);
  await tick(late.id);
  expect(charges).toHaveLength(5);
  outcome = 'success';
  clock.mockReturnValue(calendar.addDaysIso(late.dueDate, 3));
  await tick(late.id);
  expect(charges).toHaveLength(5);
  expect((await portal()).invoices.find((i: { id: string }) => i.id === late.id).balanceDueMinor).toBe(0);
  const manualOnly = await issue(year + '-05-01');
  let restore: undefined | (() => Promise<unknown>);
  if (db) {
    const store = new DrizzleAuthStore(db);
    const backup = new BackupService(db, store, new AuthService(store, env.ENCRYPTION_KEY), new LocalStorageService(dir), env.ENCRYPTION_KEY);
    const migrationPassphrase = randomUUID();
    const run = await backup.createBackup(workspace.id, { trigger: 'manual', includeSecrets: true, includeFiles: true, migrationPassphrase });
    const { bytes } = await backup.getRunArchive(workspace.id, run.id);
    restore = () => backup.restoreArchive(bytes, { targetWorkspaceId: workspace.id, migrationPassphrase });
  }
  await call(consent, { action: 'withdraw', consentId }, 200, client);
  await call(consent, authorize, 409, client);
  clock.mockReturnValue(manualOnly.dueDate);
  await tick(manualOnly.id);
  expect(charges).toHaveLength(5);
  await call('public/invoice/' + manualOnly.publicToken + '/pay/initialize', { provider: 'paystack' }, 201, '');
  if (db && restore) {
    await restore();
    const [row] = await db.select().from(recurringInvoices).where(eq(recurringInvoices.id, scheduleId));
    expect(row?.renewalConsent).toBeNull();
    expect(row?.subscriptionState?.holds).toEqual([
      { from: calendar.addDaysIso(second.dueDate, 15), until: calendar.addDaysIso(second.dueDate, 16), open: false },
    ]);
  }
}

it('holds unpaid renewals, verifies reusable cards, serializes retries and honors withdrawal', () => verify(), 30000);
const url = process.env.RENEWAL_TEST_DATABASE_URL;
it.skipIf(!url)(
  'persists recovery and does not restore collection authority',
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

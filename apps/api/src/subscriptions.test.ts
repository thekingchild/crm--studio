import { verifyWebhookSignature } from './services/webhook-dispatcher.js';
import { REMINDER_EVENTS, SUBSCRIPTION_EVENTS, type WebhookDeliveryDto } from '@crm-studio/shared';
import { randomUUID, createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { mkdtemp, rm } from 'node:fs/promises';
import * as billingCalendar from './services/billing-helpers.js';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createDb, type DbClient } from '@crm-studio/db';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { DrizzleAuthStore } from './services/auth-store.js';
import { AuthService } from './services/auth-service.js';
import { BackupService } from './services/backup-service.js';
import { LocalStorageService } from './services/storage-service.js';

async function verify(db?: DbClient) {
  const dir = await mkdtemp('/tmp/subscriptions-');
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const env = loadEnv({ NODE_ENV: 'test', STORAGE_LOCAL_DIR: dir, ENCRYPTION_KEY: randomUUID() });
  const received: { body: string; headers: Headers }[] = [];
  const receiver: typeof fetch = async (_url, init) => {
    received.push({ body: String(init?.body), headers: new Headers(init?.headers) });
    return new Response('OK');
  };
  const app = createApp({ env, db, webhookFetchImpl: receiver });
  let cookie = '';
  const request = (path: string, body?: unknown, method = body ? 'POST' : 'GET', key?: string) =>
    app.request('/api/v1/' + path, {
      method,
      headers: { 'content-type': 'application/json', ...(key ? { 'x-api-key': key } : { cookie }) },
      body: JSON.stringify(body),
    });
  const call = async (path: string, body?: unknown, status = 200, method?: string) => {
    const res = await request(path, body, method);
    expect(res.status, path + ' ' + (res.ok ? '' : await res.clone().text())).toBe(status);
    return res.json();
  };
  const credentials = { email: 'owner@example.test', password: 'StrongPassword1!' };
  const setup = await request('auth/setup', {
    workspaceName: 'Subscriptions',
    defaultCurrency: 'NGN',
    timezone: 'UTC',
    adminName: 'Owner',
    adminEmail: credentials.email,
    password: credentials.password,
  });
  expect(setup.status).toBe(201);
  cookie = setup.headers.get('set-cookie')!.split(';')[0]!;
  const { workspace } = await setup.json();
  const { customer } = await call('customers', { companyName: 'Synthetic' }, 201);
  const customerId = customer.id;
  const plans = 'billing/plans',
    preview = 'billing/subscriptions/preview',
    activate = 'billing/subscriptions/activate',
    recurring = 'billing/recurring';
  const terms = { name: 'Studio', amountMinor: 12455, currency: 'NGN', frequency: 'monthly', intervalCount: 1, trialDays: 7, renewal: 'automatic' };
  const { plainTextKey } = await call('api-keys', { name: 'Reader', scopes: ['invoices:read'] }, 201);
  expect((await request(plans, terms, 'POST', plainTextKey)).status).toBe(403);
  expect((await request(activate, {}, 'POST', plainTextKey)).status).toBe(403);
  await call(plans, { ...terms, amountMinor: 1.5 }, 400);
  const { price } = await call(plans, terms, 201);
  const endpoints = 'webhooks/endpoints';
  const { endpoint, signingSecret } = await call(
    endpoints,
    { name: 'Provisioning', url: 'https://hooks.example.test/subscriptions', events: SUBSCRIPTION_EVENTS },
    201,
  );
  const deliveries = async (): Promise<WebhookDeliveryDto[]> => (await call('webhooks/deliveries?endpointId=' + endpoint.id)).deliveries;
  for (const path of [endpoints, 'webhooks/deliveries', 'reports/revenue-mrr', 'reports/revenue-mrr/export.csv', 'reports/revenue-mrr/export.html']) {
    expect((await request(path, undefined, 'GET', plainTextKey)).status, path).toBe(403);
  }
  await call('reports/revenue-mrr?from=2028-01-01&to=2027-12-31', undefined, 400);
  await call('reports/revenue-mrr/export.csv?from=2028-02-31', undefined, 400);
  const input = { customerId, priceId: price.id, startDate: '2028-01-24' };
  await call(preview, { ...input, customerId: randomUUID() }, 404);
  await call(preview, { ...input, startDate: '2028-02-31' }, 400);
  const quote = await call(preview, input);
  expect(quote).toMatchObject({ firstBillDate: '2028-01-31', dueDate: '2028-02-14', nextBillDate: '2028-02-29' });
  expect((await call(recurring)).schedules).toHaveLength(0);
  const accepted = { ...input, previewToken: quote.previewToken };
  await call(activate, { ...accepted, startDate: '2028-01-25' }, 409);
  const race = await Promise.all([request(activate, accepted), request(activate, accepted)]);
  expect(race.map(r => r.status).sort()).toEqual([201, 409]);
  const { scheduleId } = await race.find(r => r.status === 201)!.json();
  expect((await request('reports/subscriptions', undefined, 'GET', plainTextKey)).status).toBe(403);
  expect((await call('reports/subscriptions')).rows).toMatchObject([
    { id: scheduleId, customer: 'Synthetic', nextBill: '2028-01-31', amountMinor: 12455, type: 'First bill' },
  ]);
  const [activation] = await deliveries();
  expect(activation?.payloadJson).toMatchObject({
    event: 'subscription.activated',
    workspaceId: workspace.id,
    data: { scheduleId, priceId: price.id, effectiveDate: input.startDate, customerId },
  });
  expect(JSON.stringify(activation?.payloadJson)).not.toMatch(/previewToken|consent|actorId|publicToken/i);
  const replayPath = 'webhooks/deliveries/' + activation!.id + '/retry';
  expect((await request(replayPath, {}, 'POST', plainTextKey)).status).toBe(403);
  if (db) {
    const { processOutgoingWebhookJob, enqueuePendingWebhooks } = await import('../../worker/src/index.js');
    const job = { workspaceId: workspace.id, deliveryId: activation!.id };
    const addBulk = vi.fn();
    const queue = { addBulk } as unknown as Parameters<typeof enqueuePendingWebhooks>[1];
    expect(await enqueuePendingWebhooks(db, queue)).toBe(1);
    expect(addBulk).toHaveBeenCalledWith([expect.objectContaining({ data: job })]);
    const send = () => processOutgoingWebhookJob(db, job, env.ENCRYPTION_KEY, receiver);
    await call(endpoints + '/' + endpoint.id, { events: ['subscription.renewed'] }, 200, 'PATCH');
    expect(await send()).toMatchObject({ status: 'event_disabled' });
    expect(await enqueuePendingWebhooks(db, queue)).toBe(0);
    await call(endpoints + '/' + endpoint.id, { events: SUBSCRIPTION_EVENTS }, 200, 'PATCH');
    await Promise.all([send(), send()]);
    expect(await send()).toMatchObject({ status: 'not_due' });
  }
  expect(received).toHaveLength(1);
  await call(endpoints + '/' + endpoint.id, { isActive: false }, 200, 'PATCH');
  await call(replayPath, {}, 404);
  await call(endpoints + '/' + endpoint.id, { isActive: true }, 200, 'PATCH');
  expect((await call(replayPath, {})).delivery.eventId).toBe(activation!.eventId);
  expect(received).toHaveLength(2);
  for (const { body, headers } of received) {
    expect(headers.get('x-crm-delivery')).toEqual(activation!.eventId);
    expect(JSON.parse(body)).toEqual(activation!.payloadJson);
    expect(verifyWebhookSignature(signingSecret, headers.get('x-crm-timestamp')!, body, headers.get('x-crm-signature-256')!)).toBe(true);
  }
  const hook = await call(endpoints, { name: 'Reminder delivery', url: 'https://hooks.example.test/alerts', events: REMINDER_EVENTS }, 201);
  const alerts = async (): Promise<WebhookDeliveryDto[]> => (await call('webhooks/deliveries?endpointId=' + hook.endpoint.id)).deliveries;
  const reminder = {
    title: 'Private renewal',
    notes: 'Private instructions',
    start: '2030-01-01T10:00',
    timezone: 'UTC',
    subscriptionId: scheduleId,
    webhook: true,
  };
  const linkedAlert = await call('reminders', reminder, 201);
  await call('reminders', reminder, 409);
  await call('reminders', { ...reminder, audience: 'workspace' }, 400);
  await call('reminders', { ...reminder, subscriptionId: randomUUID() }, 400);
  const follow = async () => (await call('reminders')).reminders.find((r: { id: string }) => r.id === linkedAlert.id);
  expect(await follow()).toMatchObject({ onHold: false, start: '2028-01-31T10:00' });
  const events = await alerts();
  expect(events).toHaveLength(1);
  expect(JSON.stringify(events)).toContain('reminder.created');
  for (const secret of ['Private', scheduleId, customerId]) expect(JSON.stringify(events)).not.toContain(secret);
  const schedule = recurring + '/' + scheduleId;
  await call(schedule, { nextRunDate: '2028-01-25' }, 404, 'PATCH');
  await call(schedule, undefined, 404, 'DELETE');
  const legacy = (
    await call(recurring, { customerId, title: 'Standalone', nextRunDate: '2032-02-01', items: [{ name: 'Other', quantity: 1, unitPriceMinor: 42 }] }, 201)
  ).schedule;
  await call(recurring + '/' + legacy.id, { status: 'paused' }, 200, 'PATCH');
  const publish = { ...terms, previousPriceId: price.id, amountMinor: 18000, renewal: 'single_term', trialDays: 0 };
  const { price: second } = await call(plans, publish, 201);
  expect(second.version).toBe(2);
  await call(plans, publish, 409);
  await call(activate, accepted, 409);
  const scan = async (asOfDate: string) => (await call(recurring + '/run-due', { asOfDate })).generated;
  expect(await scan('2028-01-30')).toHaveLength(0);
  expect((await Promise.all([scan('2028-01-31'), scan('2028-01-31')])).flat()).toMatchObject([{ issueDate: '2028-01-31', totalMinor: 12455, status: 'draft' }]);
  expect(await follow()).toMatchObject({ start: '2028-02-29T10:00' });
  if (db) {
    const { processRecurringScanJob } = await import('../../worker/src/index.js');
    const worker = () => processRecurringScanJob(db, 'http://localhost', '2028-02-29');
    const results = await Promise.all([worker(), worker()]);
    expect(results.reduce((n, r) => n + r.invoicesGenerated, 0)).toBe(1);
    expect((await worker()).invoicesGenerated).toBe(0);
    await Promise.all([scan('2028-03-31'), processRecurringScanJob(db, 'http://localhost', '2028-03-31')]);
  } else {
    await scan('2028-02-29');
    await scan('2028-03-31');
  }
  expect(await scan('2028-03-31')).toHaveLength(0);
  const history = await call(schedule + '/invoices');
  expect(history.invoices.map((i: { issueDate: string }) => i.issueDate).sort()).toEqual(['2028-01-31', '2028-02-29', '2028-03-31']);
  expect(history.totalBilledMinor).toBe(3 * 12455);
  const termsSent = await deliveries();
  expect(termsSent).toHaveLength(3);
  expect(new Set(termsSent.map(d => d.eventId)).size).toBe(3);
  expect(termsSent.filter(d => d.eventType === 'subscription.renewed').map(d => d.payloadJson.data)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ term: 2, effectiveDate: '2028-02-29', scheduleId }),
      expect.objectContaining({ term: 3, effectiveDate: '2028-03-31', scheduleId }),
    ]),
  );
  const { contract } = await call(
    'contracts',
    { customerId, title: 'Signed agreement', bodyHtml: '<p>Terms</p>', startDate: '2028-04-01', endDate: '2028-05-01', status: 'sent' },
    201,
  );
  const conversion = { customerId, priceId: second.id, contractId: contract.id, startDate: '2028-04-01' };
  await call(preview, conversion, 409);
  await call('public/contract/' + contract.publicToken + '/sign', {
    documentVersion: contract.pdfVersion,
    signerName: 'Test User',
    signerEmail: 'test@example.test',
    signatureData: 'Test User',
    agreedToTerms: true,
  });
  const limited = await call('api-keys', { name: 'Billing only', scopes: ['customers:read', 'invoices:read', 'invoices:write'] }, 201);
  expect((await request(preview, conversion, 'POST', limited.plainTextKey)).status).toBe(403);
  const other = await call('customers', { companyName: 'Other' }, 201);
  await call(preview, { ...conversion, customerId: other.customer.id }, 404);
  const { previewToken, nextBillDate } = await call(preview, conversion);
  expect(nextBillDate).toBeNull();
  await call(activate, { ...conversion, previewToken }, 400);
  const converted = await call(activate, { ...conversion, previewToken, confirmConversion: true }, 201);
  await call(preview, { ...conversion, startDate: '2028-04-02' }, 409);
  expect((await call('contracts/' + contract.id)).contract.status).toBe('signed');
  expect(await scan('2028-04-01')).toMatchObject([{ totalMinor: 18000, recurringScheduleId: converted.scheduleId }]);
  expect((await call(recurring + '/' + converted.scheduleId + '/invoices')).schedule.status).toBe('completed');
  // The current term spans March 31 to April 30. Freeze just the billing date, not auth/session expiry.
  const date = vi.spyOn(billingCalendar, 'todayIso').mockReturnValue('2028-04-15');
  onTestFinished(() => {
    date.mockRestore();
  });
  const changes = 'billing/subscriptions/' + scheduleId + '/changes';
  const review = (input: object, status = 200) => call(changes + '/preview', input, status);
  const accept = (input: object, status = 200) => call(changes + '/accept', input, status);
  const prepare = async (input: object) => ({ ...input, requestId: randomUUID(), previewToken: (await review(input)).previewToken });
  const newPrice = async (name: string, amountMinor: number) => (await call(plans, { ...terms, name, amountMinor }, 201)).price;
  const basic = await newPrice('Basic', 6000);
  const lower = { action: 'downgrade', timing: 'now', targetPriceId: basic.id };
  expect((await request(changes + '/preview', lower, 'POST', limited.plainTextKey)).status).toBe(403);
  expect((await request(changes, undefined, 'GET', limited.plainTextKey)).status).toBe(403);
  await call('billing/subscriptions/' + legacy.id + '/changes/preview', lower, 404);
  const quoteDown = await review(lower);
  expect(quoteDown).toMatchObject({ remainingDays: 15, termDays: 30, creditMinor: 3228, chargeMinor: 0, taxMinor: 0, nextAmountMinor: 6000 });
  const stale = await prepare({ action: 'pause', timing: 'now' });
  const down = { ...lower, previewToken: quoteDown.previewToken, requestId: randomUUID() };
  const [first, retry] = await Promise.all([accept(down), accept(down)]);
  expect(first).toEqual(retry);
  expect(first.adjustment.kind).toBe('credit_note');
  expect((await call('credit-notes/' + first.adjustment.id)).creditNote).toMatchObject({
    customerId,
    status: 'draft',
    totalMinor: quoteDown.creditMinor,
    sourceInvoiceId: quoteDown.sourceInvoiceId,
    taxTotalMinor: 0,
  });
  await accept({ ...down, timing: 'renewal' }, 409);
  await accept(stale, 409);
  const higher = await newPrice('Plus', 10001);
  const up = await accept(await prepare({ action: 'upgrade', timing: 'now', targetPriceId: higher.id }));
  expect(up.chargeMinor).toBe(2001);
  expect((await call('invoices/' + up.adjustment.id)).invoice).toMatchObject({ customerId, totalMinor: up.chargeMinor, status: 'draft', taxTotalMinor: 0 });
  const pause = await prepare({ action: 'pause', timing: 'now' });
  const competing = await Promise.all([request(changes + '/accept', pause), request(changes + '/accept', { ...pause, requestId: randomUUID() })]);
  expect(competing.map(r => r.status).sort()).toEqual([200, 409]);
  expect((await call(schedule + '/invoices')).schedule.status).toBe('paused');
  expect(await follow()).toMatchObject({ onHold: true, nextAt: null });
  await accept(await prepare({ action: 'resume', timing: 'now' }));
  expect(await follow()).toMatchObject({ onHold: false });
  date.mockReturnValue('2028-04-29');
  const tiny = await newPrice('Almost Plus', 10000);
  const zero = await accept(await prepare({ ...lower, targetPriceId: tiny.id }));
  expect(zero).toMatchObject({ creditMinor: 0, chargeMinor: 0, adjustment: null });
  const notes = await call('credit-notes');
  expect(notes.creditNotes).toHaveLength(1);
  expect(notes.summary.NGN).toBeUndefined();
  const cancel = await prepare({ action: 'cancel', timing: 'renewal' });
  const canceled = await accept(cancel);
  expect(canceled).toMatchObject({ effectiveDate: '2028-04-30', nextBillDate: null, adjustment: null });
  expect(await follow()).toMatchObject({ onHold: true, nextAt: null });
  await review({ action: 'pause', timing: 'now' }, 409);
  expect((await call(changes)).changes).toHaveLength(6);
  expect((await deliveries()).filter(d => d.eventType === 'subscription.canceled')).toHaveLength(0);
  const revenue = async (from: string, to: string) => (await call('reports/revenue-mrr?from=' + from + '&to=' + to)).report;
  expect((await revenue('2028-04-01', '2028-04-30')).subscriptionMovements).toEqual([
    {
      currency: 'NGN',
      openingMinor: 12455,
      newMinor: 0,
      expansionMinor: 4001,
      contractionMinor: 6456,
      suspendedMinor: 10001,
      resumedMinor: 10001,
      churnMinor: 0,
      closingMinor: 10000,
    },
  ]);
  expect(await accept(down)).toEqual(first);
  if (db) {
    const store = new DrizzleAuthStore(db);
    const backup = new BackupService(db, store, new AuthService(store, env.ENCRYPTION_KEY), new LocalStorageService(dir), env.ENCRYPTION_KEY);
    const migrationPassphrase = randomUUID();
    const run = await backup.createBackup(workspace.id, { trigger: 'manual', includeSecrets: true, includeFiles: true, migrationPassphrase });
    const { bytes } = await backup.getRunArchive(workspace.id, run.id);
    const restore = async (data: Buffer) => {
      await backup.restoreArchive(data, { targetWorkspaceId: workspace.id, migrationPassphrase });
      cookie = (await request('auth/login', credentials)).headers.get('set-cookie')!.split(';')[0]!;
    };
    const old = JSON.parse(gunzipSync(bytes));
    delete old.tables.subscription_prices;
    delete old.tables.subscription_changes;
    const legacyBytes = () => {
      delete old.manifest.checksumVersion;
      old.manifest.checksumSha256 = createHash('sha256')
        .update(JSON.stringify({ tables: old.tables, files: old.files }))
        .digest('hex');
      return Buffer.from(JSON.stringify(old));
    };
    await expect(restore(legacyBytes())).rejects.toThrow('missing its workspace price');
    old.tables.recurring_invoices = old.tables.recurring_invoices.filter((r: { id: string }) => r.id === legacy.id);
    for (const col of ['subscriptionState', 'subscriptionPriceId', 'firstBillDate', 'subscriptionStartDate', 'sourceContractId'])
      delete old.tables.recurring_invoices[0][col];
    old.tables.invoices = [];
    old.tables.credit_notes = [];
    old.tables.document_line_items = [];
    await restore(legacyBytes());
    expect((await call(plans)).prices).toHaveLength(0);
    expect((await call(recurring)).schedules).toMatchObject([{ id: legacy.id, status: 'paused' }]);
    await restore(bytes);
    expect((await call(plans)).prices).toHaveLength(5);
    expect(await accept(down)).toEqual(first);
    expect((await call(changes)).changes).toHaveLength(6);
    expect((await call(schedule + '/invoices')).schedule).toMatchObject({ subscriptionPriceId: price.id, nextRunDate: '2028-04-30', occurrencesGenerated: 3 });
    expect(await scan('2028-04-01')).toHaveLength(0);
  }
  if (db) {
    const { processRecurringScanJob } = await import('../../worker/src/index.js');
    const worker = () => processRecurringScanJob(db, 'http://localhost', '2028-04-30');
    expect((await worker()).invoicesGenerated).toBe(0);
    expect((await worker()).invoicesGenerated).toBe(0);
  }
  expect(await scan('2028-04-30')).toHaveLength(0);
  expect((await call(schedule + '/invoices')).schedule).toMatchObject({ status: 'completed', subscriptionState: { canceledOn: '2028-04-30' } });
  expect(await accept(cancel)).toEqual(canceled);
  date.mockReturnValue('2028-04-30');
  expect((await deliveries()).filter(d => d.eventType === 'subscription.canceled').map(d => d.payloadJson.data)).toEqual([
    expect.objectContaining({ scheduleId, effectiveDate: '2028-04-30' }),
  ]);
  const closed = await revenue('2028-04-30', '2028-04-30');
  expect(closed.subscriptionMovements).toMatchObject([{ openingMinor: 10000, churnMinor: 10000, closingMinor: 0 }]);
  expect(closed.totals.mrrMinor).toBe(0);
  expect((await revenue('2028-03-01', '2028-03-31')).subscriptionMovements).toMatchObject([{ openingMinor: 12455, closingMinor: 12455, churnMinor: 0 }]);
  const renewPath = 'billing/subscriptions/' + converted.scheduleId + '/changes/';
  const renew = { action: 'renew', timing: 'now', renewal: 'once' };
  const renewal = await call(renewPath + 'preview', renew);
  await call(renewPath + 'accept', { ...renew, requestId: randomUUID(), previewToken: renewal.previewToken });
  expect(await scan('2028-05-01')).toMatchObject([{ recurringScheduleId: converted.scheduleId, totalMinor: renewal.nextAmountMinor }]);
  expect(await scan('2028-05-01')).toHaveLength(0);

  const issued = await call('credit-notes/' + first.adjustment.id, { status: 'open' }, 200, 'PATCH');
  expect(issued.creditNote).toMatchObject({ status: 'open', totalMinor: quoteDown.creditMinor });
  expect((await call('credit-notes')).summary.NGN.available).toBe(quoteDown.creditMinor);
  date.mockReturnValue('2028-05-10');
  const again = { customerId, priceId: basic.id, startDate: '2028-05-10' };
  const active = await call(activate, { ...again, previewToken: (await call(preview, again)).previewToken }, 201);
  const path = 'billing/subscriptions/' + active.scheduleId + '/changes';
  const commit = async (input: object) => {
    const reviewed = await call(path + '/preview', input);
    return call(path + '/accept', { ...input, previewToken: reviewed.previewToken, requestId: randomUUID() });
  };
  await commit({ action: 'upgrade', timing: 'renewal', targetPriceId: higher.id });
  if (db) {
    const { processRecurringScanJob } = await import('../../worker/src/index.js');
    expect((await processRecurringScanJob(db, 'http://localhost', '2028-05-17')).invoicesGenerated).toBe(1);
  } else await scan('2028-05-17');
  const detail = async () => call(recurring + '/' + active.scheduleId + '/invoices');
  expect((await detail()).invoices).toMatchObject([{ totalMinor: 10001 }]);
  date.mockReturnValue('2028-05-20');
  await commit({ action: 'pause', timing: 'renewal' });
  expect(await scan('2028-06-17')).toHaveLength(0);
  expect((await detail()).schedule.status).toBe('paused');
  date.mockReturnValue('2028-06-30');
  await commit({ action: 'resume', timing: 'now' });
  expect(await scan('2028-06-30')).toMatchObject([{ issueDate: '2028-06-30', totalMinor: 10001 }]);
  expect((await detail()).schedule.nextRunDate).toBe('2028-07-30');
  await commit({ action: 'cancel', timing: 'renewal' });
  await commit({ action: 'renew', renewal: 'automatic', timing: 'now' });
  date.mockReturnValue('2028-07-15');
  expect((await commit({ action: 'cancel', timing: 'now' })).creditMinor).toBe(5001);
  expect(await scan('2028-07-30')).toHaveLength(0);
  expect((await deliveries()).filter(d => d.eventType === 'subscription.canceled')).toHaveLength(2);
  expect((await revenue('2028-07-01', '2028-07-15')).subscriptionMovements).toMatchObject([
    { currency: 'NGN', openingMinor: 10001, churnMinor: 10001, closingMinor: 0 },
  ]);

  // Reuse the legacy schedule restored from the pre-subscription archive alongside
  // a converted contract and an annual foreign-currency subscription.
  await call(recurring + '/' + legacy.id, { status: 'active' }, 200, 'PATCH');
  const signed = (await call('contracts', { customerId, title: 'Ongoing', bodyHtml: '<p>Service</p>', startDate: '2028-07-01', status: 'sent' }, 201)).contract;
  await call('public/contract/' + signed.publicToken + '/sign', {
    documentVersion: signed.pdfVersion,
    signerName: 'Test User',
    signerEmail: 'test@example.test',
    signatureData: 'Test User',
    agreedToTerms: true,
  });
  const foreign = (await call(plans, { ...terms, name: 'Annual', currency: 'USD', frequency: 'yearly', amountMinor: 12006 }, 201)).price;
  const start = async (priceId: string, contractId?: string) => {
    const terms = { priceId, customerId, startDate: '2028-07-01', contractId };
    return call(activate, { ...terms, previewToken: (await call(preview, terms)).previewToken, confirmConversion: true }, 201);
  };
  const linked = await start(basic.id, signed.id);
  await start(foreign.id);
  const report = await revenue('2028-07-08', '2028-07-15');
  expect(report.recurringByCurrency).toEqual([
    { currency: 'NGN', subscriptionMinor: 6000, standaloneMinor: 42 },
    { currency: 'USD', subscriptionMinor: 1001, standaloneMinor: 0 },
  ]);
  expect(report.recurringBreakdown.map((r: { id: string }) => r.id).filter((id: string) => id === linked.scheduleId)).toHaveLength(1);
  expect(report.subscriptionMovements).toMatchObject([
    { currency: 'NGN', newMinor: 6000, churnMinor: 10001, closingMinor: 6000 },
    { currency: 'USD', newMinor: 1001, closingMinor: 1001 },
  ]);
  expect(report.totals).toMatchObject({ activeRecurringCount: 3, mrrMinor: 6042 + 1001 * 1600 });
  const home = (await call('dashboard/summary?range=custom&from=2028-07-08&to=2028-07-15')).summary.finance;
  expect(home.mrrMinor).toBe(report.totals.mrrMinor);
  expect(home.byCurrency).toContainEqual(expect.objectContaining({ currency: 'NGN', mrrMinor: 6042, churnMinor: 10001 }));
  expect(home.byCurrency).toContainEqual(expect.objectContaining({ currency: 'USD', mrrMinor: 1001, churnMinor: 0 }));
  const noRate = (await call(plans, { ...terms, name: 'Unconverted', currency: 'CAD' }, 201)).price;
  await start(noRate.id);
  const partial = await revenue('2028-07-08', '2028-07-15');
  expect(partial.unconvertedCurrencies).toEqual(['CAD']);
  expect(partial.totals.mrrMinor).toBe(report.totals.mrrMinor);
  expect(partial.recurringByCurrency).toContainEqual({ currency: 'CAD', subscriptionMinor: 12455, standaloneMinor: 0 });
  const partialHome = (await call('dashboard/summary')).summary.finance;
  expect(partialHome.mrrMinor).toBe(report.totals.mrrMinor);
  expect(partialHome.byCurrency).toContainEqual(expect.objectContaining({ currency: 'CAD', mrrMinor: 12455, missingRate: true }));
  for (const format of ['csv', 'html']) {
    const response = await request('reports/revenue-mrr/export.' + format + '?from=2028-07-08&to=2028-07-15');
    expect(await response.text()).toMatch(/churn/i);
  }
}

it('previews immutable subscription prices and activates one schedule per subscription', () => verify(), 30000);
const url = process.env.SUBSCRIPTION_TEST_DATABASE_URL;
it.skipIf(!url)(
  'serializes workers and manual scans and restores old and new subscription archives',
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

import { createHmac, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { createDb, runMigrations, type DbClient } from '@crm-studio/db';
import { localDay, type DeliveryDesk, type InsuranceDeliveryPreview, type ClientPolicyDocument, type PolicyRegister } from '@crm-studio/shared';
import { createApp } from './app.js';
import { EmailTransportRegistry, type EmailSendRequest } from './services/email-providers.js';
import { MetaWhatsAppProvider } from './services/whatsapp-provider.js';
import { placementFixture } from '../qa/insurance-placement.js';

async function exercise(dir: string, db?: DbClient, target?: DbClient) {
  const emails: EmailSendRequest[] = [],
    messages: string[] = [];
  let outage = false;
  const emailTransports = new EmailTransportRegistry({
    resend: {
      provider: 'resend',
      async send(_cfg, req) {
        emails.push(req);
        if (outage) throw new Error('Ambiguous timeout');
        return { provider: 'resend', messageId: randomUUID() };
      },
    },
  });
  const template = {
    id: '112233',
    name: 'portal_document',
    language: 'en',
    status: 'APPROVED',
    category: 'UTILITY',
    components: [{ type: 'BODY', text: 'Hello {{contact}}, sign in to view your {{title}}.' }],
  };
  const whatsappProvider = new MetaWhatsAppProvider(async (input, init) => {
    if (String(input).endsWith('/messages')) {
      messages.push(String(init?.body));
      return Response.json({ messages: [{ id: 'wamid.delivery' }] });
    }
    return Response.json({ data: [template] });
  });
  const {
    active,
    app,
    env,
    call,
    cookie,
    send,
    list,
    reviewer,
    contact,
    customerId,
    cmd,
    submit,
    pdf,
    renderer,
    store,
    workspace,
    agreement,
    insurer,
    config,
    credentials,
  } = await placementFixture(dir, db, 'delivery', { emailTransports, whatsappProvider });
  const path = 'brokerage/delivery';
  const desk = () => send<DeliveryDesk>(path);
  const act = (action: string, revision = 0) => ({ ...cmd(action, revision), setupRevision: 7 });
  const post = (body: object, status = 200) => send<{ id: string; revision: number }>(path, body, status);
  const put = (route: string, body: object) => call(route, body, 200, cookie, 'PUT');
  const tick = async (valid = true) => {
    const ts = String(Date.now());
    const response = await app.request('/api/v1/auth/internal/brokerage/tick', {
      method: 'POST',
      headers: {
        'x-crm-worker-ts': ts,
        'x-crm-worker-sig': createHmac('sha256', valid ? env.ENCRYPTION_KEY : 'invalid')
          .update('brokerage-tick:' + ts)
          .digest('hex'),
      },
    });
    expect(response.status, await response.clone().text()).toBe(valid ? 200 : 401);
  };
  await tick(false);
  const second = (
    await send<{ contact: { id: string } }>(
      'customers/' + customerId + '/contacts',
      { firstName: 'Peer', email: 'peer@ins10.test', whatsappPhone: '+2348091112233', whatsappOptIn: true, whatsappConsentRecorded: true },
      201,
    )
  ).contact;
  const login = async (id: string, email: string) => {
    await put('contacts/' + id + '/portal', {
      portalEnabled: true,
      password: credentials.password,
      permissions: { documents: true, invoices: true, credit_notes: true },
    });
    return (await call('portal/auth/login', { email, password: credentials.password }, 200, '')).headers.get('set-cookie')!.split(';')[0]!;
  };
  const reader = await login(contact.id, 'reader@ins04.test'),
    peer = await login(second.id, 'peer@ins10.test');
  const portal = async (session: string) => {
    const response = await call('portal/insurance', undefined, 200, session);
    expect(response.headers.get('cache-control')).toContain('no-store');
    const text = await response.text();
    expect(text).not.toMatch(/commission|credit|ICN-|advice|private|evidence|insurerId|policyId|contactId|reason/i);
    return (JSON.parse(text) as { documents: ClientPolicyDocument[] }).documents;
  };
  const download = (session: string, id: string, status = 200) => call('portal/insurance/' + id, undefined, status, session);
  const today = localDay(new Date(), 'Africa/Lagos');
  const day = (n: number) => new Date(Date.parse(today) + n * 86400000).toISOString().slice(0, 10);
  const placement = { ...active.placement, inception: day(-330), expiry: day(34), due: day(-330) };
  const invoices = await send('invoices');
  const { id: policyId } = await submit({ ...active, placement });
  await submit({ ...act('issue', 1), policyId });
  await submit({ ...act('number', 2), policyId, policyNumber: 'P-001' });
  await submit({ ...act('fileCover', 3), policyId, kind: 'policy', original: 'Private insurer reference', issuedAt: day(-1) + 'T09:00:00Z' });
  await Promise.all([tick(), tick()]);
  expect((await desk()).schedule.days).toEqual([30, 60, 90]);
  expect((await desk()).reminders).toEqual([{ policyId, days: 60, remaining: 34 }]);
  expect((await list()).collections).toHaveLength(0);
  expect(await store.transaction(workspace.id, {}, tx => tx.events)).toHaveLength(0);
  await post({ ...act('schedule'), days: [30, 30] }, 400);
  await post({ ...act('schedule'), days: [40] });
  await tick();
  expect((await desk()).reminders[0]?.days).toBe(40);
  const upload = (revision: number, tag: string) => ({
    ...act('file', revision),
    policyId,
    policyRevision: 4,
    pdf: Buffer.from('%PDF-1.4\nPrivate ' + tag + '\n%%EOF').toString('base64'),
  });
  await post({ ...upload(0, 'one'), pdf: 'YmFk' }, 400);
  const file = await post(upload(0, 'one'));
  const collection = 'brokerage/collections';
  const proof = await send<{ id: string }>(collection, {
    ...act('recordProof'),
    placement: { policyId, policyRevision: 4 },
    bank: {
      reference: 'Bank-01',
      amountMinor: 100000000,
      valueDate: '2026-06-03',
      proof: 'Private deposit',
      timing: { receivedAt: '2026-06-02T09:00:00Z', coverEffectiveOn: null, coverDueOn: null, holidays: [] },
    },
  });
  await send(collection, { ...act('verify', 1), collectionId: proof.id, verification: 'Private review' });
  const docs = (await desk()).documents;
  expect(docs.map(d => d.kind).sort()).toEqual(['debit', 'policy', 'receipt']);
  const debit = docs.find(d => d.kind === 'debit')!.id;
  const access = (documentId: string, contactId: string, revision = 0, released = true) => ({ ...act('access', revision), documentId, contactId, released });
  expect(await portal(reader)).toEqual([]);
  await post(access(debit, randomUUID()), 403);
  await post(access(debit, contact.id));
  await post(access(proof.id, second.id));
  await post(access(file.id, contact.id));
  expect((await portal(peer)).map(d => d.kind)).toEqual(['receipt']);
  expect((await portal(reader)).map(d => d.kind).sort()).toEqual(['debit', 'policy']);
  await download(peer, debit, 404);
  await download(reader, proof.id, 404);
  expect(await pdf(await download(reader, debit))).toContain('DN-0001');
  expect(await pdf(await download(peer, proof.id))).not.toMatch(/commission|ICN-|private|credit note/i);
  expect(await (await download(reader, file.id)).text()).toContain('Private one');
  const email = { documentId: debit, contactId: contact.id, channel: 'email' };
  const preview = (target: object, status = 200) => send<InsuranceDeliveryPreview>(path + '/preview', target, status);
  await call(path + '/preview', email, 403, reviewer);
  const queue = async (target: object, revision = 0) => ({ ...act('send', revision), target, preview: (await preview(target)).token });
  const queued = await queue(email);
  expect(await post(queued)).toEqual(await post(queued));
  await post({ ...queued, requestId: randomUUID() }, 409);
  await post(access(debit, contact.id, 1, false));
  await tick();
  expect((await desk()).history[0]?.state).toBe('blocked');
  await download(reader, debit, 404);
  expect(emails).toHaveLength(0);
  await post(access(debit, contact.id, 2));
  await post({ ...queued, ...act('send', 3) }, 409);
  const fileTarget = { ...email, documentId: file.id };
  await post(await queue(fileTarget));
  const replacement = await post(upload(1, 'two'));
  await download(reader, file.id, 404);
  await download(reader, replacement.id, 404);
  await tick();
  expect(emails).toHaveLength(0);
  await post(access(replacement.id, contact.id));
  const manual = { ...email, documentId: replacement.id, channel: 'manual' };
  await post({ ...act('evidence'), target: manual, outcome: 'sent', deliveredAt: new Date().toISOString(), evidence: 'Private acknowledgment' });
  await put('notifications/email-config', {
    provider: 'resend',
    enabled: true,
    fromName: 'Test',
    fromEmail: 'test@ins10.test',
    apiKey: 're_test_synthetic_123456',
  });
  const sendEmail = async () => {
    const revision = (await desk()).history.find(h => h.documentId === debit)!.revision;
    await post(await queue(email, revision));
    await Promise.all([tick(), tick()]);
  };
  if (!db) {
    renderer.failed = true;
    await sendEmail();
    expect((await desk()).history[0]?.state).toBe('failed');
    renderer.failed = false;
    renderer.revoke = async () => {
      await post(access(debit, contact.id, 3, false));
    };
    await sendEmail();
    expect(emails).toHaveLength(0);
    renderer.revoke = undefined;
    await post(access(debit, contact.id, 4));
  }
  outage = true;
  await sendEmail();
  const uncertain = (await desk()).history[0]!;
  expect(uncertain.state).toBe('uncertain');
  await tick();
  expect(emails).toHaveLength(1);
  await post(await queue(email, uncertain.revision), 409);
  await post({
    ...act('evidence', uncertain.revision),
    target: email,
    deliveredAt: new Date().toISOString(),
    outcome: 'failed',
    evidence: 'Confirmed absent from provider log',
  });
  outage = false;
  await sendEmail();
  expect(emails).toHaveLength(2);
  expect(emails[1]!.text).toContain('Hello Reader');
  expect(emails[1]!.text).toContain('/portal');
  expect(emails[1]!.text).not.toMatch(/private|commission|DN-|ICN-|P-001/i);
  expect((await desk()).history[0]?.state).toBe('sent');
  const wa = { documentId: proof.id, contactId: second.id, channel: 'whatsapp' };
  await preview(wa, 409);
  await put('notifications/whatsapp-config', {
    enabled: true,
    phoneNumberId: '104499887766',
    wabaId: '205599887766',
    accessToken: 'synthetic_wa_access_token',
    webhookVerifyToken: 'synthetic_verify_token',
    appSecret: 'synthetic_app_secret',
    sendPdfDocuments: true,
  });
  await put('notifications/policy', { whatsappEnabled: true, whatsappAllowedEventTypes: ['insurance.document'] });
  await put('notifications/templates', {
    eventType: 'insurance.document',
    channel: 'whatsapp',
    name: 'Private document',
    isActive: true,
    whatsappMapping: {
      templateId: template.id,
      name: template.name,
      language: template.language,
      fields: { 'body:contact': 'contact_name', 'body:title': 'document_title' },
    },
  });
  expect((await preview(wa)).message).toContain('Hello Peer');
  await post(await queue(wa));
  await call('contacts/' + second.id, { whatsappOptIn: false }, 200, cookie, 'PATCH');
  await tick();
  expect(messages).toHaveLength(0);
  await call('contacts/' + second.id, { whatsappOptIn: true }, 200, cookie, 'PATCH');
  await post(await queue(wa, 3));
  await Promise.all([tick(), tick()]);
  expect(messages).toHaveLength(1);
  expect(messages[0]).toContain('premium receipt');
  expect(messages[0]).not.toMatch(/commission|ICN-|P-001|Private|pdf/i);
  await submit({
    ...act('agreement', 2),
    insurerId: insurer.id,
    agreement: { ...agreement, effectiveFrom: day(35), terms: 'Updated terms', commissionBps: 450 },
  });
  const renew = { ...act('renew', 4), policyId };
  const draft = await submit(renew);
  expect(await submit(renew)).toEqual(draft);
  await submit({ ...renew, requestId: randomUUID() }, 409);
  await tick();
  const register = await list();
  const next = register.policies.find(p => p.id === draft.id)!;
  expect(next).toMatchObject({ renewedFrom: policyId, inception: day(35), commissionBps: 450, agreement: { terms: 'Updated terms' }, notes: [] });
  expect(next.cover ?? next.policyNumber ?? next.riskDelivery ?? next.override).toBeUndefined();
  expect(next.reference).not.toBe(register.policies.find(p => p.id === policyId)!.reference);
  expect(register.collections).toHaveLength(1);
  expect((await desk()).reminders).toEqual([]);
  const assigned = ((await (await call('customers', { companyName: 'Assigned', currency: 'NGN' }, 201, reviewer)).json()) as { customer: { id: string } })
    .customer;
  const cancelled = (await submit({ ...act('place'), placement: { ...placement, customerId: assigned.id } })).id;
  await submit({ ...act('issue', 1), policyId: cancelled });
  await tick();
  expect((await desk()).reminders).toHaveLength(1);
  expect(await send('invoices')).toEqual(invoices);
  const afterReminder = await list();
  expect(afterReminder.policies.find(p => p.id === cancelled)?.cover).toBeUndefined();
  expect(afterReminder.collections).toHaveLength(1);
  const correction = await send<{ id: string }>('brokerage/corrections', {
    ...act('cancel'),
    policyId: cancelled,
    policyRevision: 2,
    eventRevision: 0,
    amountMinor: 0,
    postingDate: today,
    reason: 'Cancelled',
    evidence: 'Private letter',
  });
  await call('brokerage/corrections', { ...act('approve', 1), caseId: correction.id, reason: 'Reviewed evidence' }, 200, reviewer);
  await tick();
  expect((await desk()).reminders).toHaveLength(0);
  await submit({ ...act('renew', 2), policyId: cancelled }, 409);

  await put('contacts/' + second.id + '/portal', { portalEnabled: false, revoke: true });
  const newSession = await login(second.id, 'peer@ins10.test');
  expect(await portal(newSession)).toEqual([]);
  await post(await queue({ ...email, documentId: replacement.id }));
  const migrationPassphrase = randomUUID();
  const { run } = await send<{ run: { id: string } }>('backups/run', { includeSecrets: true, migrationPassphrase }, 201);
  const bytes = Buffer.from(await (await call('backups/' + run.id + '/download')).arrayBuffer());
  expect(gunzipSync(bytes).toString()).not.toMatch(/Private acknowledgment|Private one|Confirmed absent/);
  const fresh = createApp({ env: config(), db: target });
  const restorePost = (route: string, input: object) =>
    fresh.request('/api/v1/auth/' + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) });
  const restore = await restorePost('setup/restore', { archiveBase64: bytes.toString('base64'), migrationPassphrase });
  expect(restore.status, await restore.clone().text()).toBe(201);
  const auth = (await restorePost('login', credentials)).headers.get('set-cookie')!.split(';')[0]!;
  const get = (url: string) => fresh.request('/api/v1/' + url, { headers: { cookie: auth } });
  const restored = (await (await get(path)).json()) as DeliveryDesk;
  expect(restored.history[0]).toMatchObject({ documentId: replacement.id, state: 'uncertain' });
  expect(restored.history.slice(1)).toEqual((await desk()).history);
  expect(restored.documents.flatMap(d => d.access).every(a => !a.released)).toBe(true);
  expect(await (await get(path + '/' + replacement.id)).text()).toContain('Private two');
  expect(((await (await get('brokerage/policies')).json()) as PolicyRegister).policies.find(p => p.id === draft.id)?.renewedFrom).toBe(policyId);
}
it('INS10 protects contact documents and handles delivery and renewals in memory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ins10-'));
  try {
    await exercise(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);
const cluster = process.env.INS01_POSTGRES;
it.skipIf(!cluster)(
  'INS10 restores releases, private originals, renewal links and send evidence on PostgreSQL',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ins10-'));
    const url = cluster + '/ins10_delivery',
      fresh = cluster + '/ins10_restore';
    const source = createDb(url),
      target = createDb(fresh);
    try {
      await runMigrations(url);
      await runMigrations(fresh);
      await exercise(dir, source.db, target.db);
    } finally {
      await source.queryClient.end();
      await target.queryClient.end();
      await rm(dir, { recursive: true, force: true });
    }
  },
  90000,
);

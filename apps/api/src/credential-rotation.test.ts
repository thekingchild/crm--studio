import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { createDb, type DbClient } from '@crm-studio/db';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { DrizzleAuthStore, MemoryAuthStore } from './services/auth-store.js';
import { DrizzleNotificationStore, MemoryNotificationStore } from './services/notification-store.js';
import { DrizzlePlatformStore, MemoryPlatformStore } from './services/platform-store.js';
import { decryptSecret, encryptSecret } from './lib/crypto.js';

import { DrizzleCampaignStore, MemoryCampaignStore } from './services/campaign-store.js';
import { DrizzlePaymentRepository, MemoryPaymentRepository } from './services/payment-repo.js';
import { testImapConnection } from './lib/imap-test.js';
import { requestPublicUrl } from './lib/ssrf.js';
import { verifyWebhookSignature } from './services/webhook-dispatcher.js';
import { SESv2Client } from '@aws-sdk/client-sesv2';
import nodemailer from 'nodemailer';

vi.mock('./lib/ssrf.js', async original => ({
  ...(await original<typeof import('./lib/ssrf.js')>()),
  assertSafeHost: vi.fn(async () => '192.0.2.1'),
  requestPublicUrl: vi.fn(async () => ({ status: 204, bytes: Buffer.alloc(0), contentType: '' })),
}));
vi.mock('./lib/imap-test.js', () => ({ testImapConnection: vi.fn(async () => ({ ok: true, message: 'OK' })) }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
async function exercise(db?: DbClient) {
  const env = loadEnv({ NODE_ENV: 'test', ENCRYPTION_KEY: randomUUID() });
  const authStore = db ? new DrizzleAuthStore(db) : new MemoryAuthStore();
  const notificationStore = db ? new DrizzleNotificationStore(db) : new MemoryNotificationStore();
  const platformStore = db ? new DrizzlePlatformStore(db, env.ENCRYPTION_KEY) : new MemoryPlatformStore();
  const paymentRepo = db ? new DrizzlePaymentRepository(db) : new MemoryPaymentRepository();
  const campaignStore = db ? new DrizzleCampaignStore(db) : new MemoryCampaignStore();
  const app = createApp({ db, env, authStore, notificationStore, platformStore, paymentRepo, campaignStore });
  const setup = await app.request('/api/v1/auth/setup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      workspaceName: 'Rotate',
      adminName: 'Owner',
      adminEmail: 'owner@example.test',
      password: 'LocalTest123!',
      timezone: 'UTC',
      defaultCurrency: 'NGN',
    }),
  });
  const cookie = setup.headers.get('set-cookie')!.split(';')[0]!;
  const {
    workspace: { id: ws },
    user: { id: ownerId },
  } = await setup.json();
  const path = '/api/v1/credential-rotations';
  const secret = 'fixture-secret-one';
  const replacement = 'fixture-secret-two';
  const token = 'crm_live_' + '0123456789abcdef'.repeat(2);
  const api = await platformStore.createApiKey(ws, ownerId, { name: 'Testing', scopes: ['customers:read'] });
  const encrypt = (value: string) => encryptSecret(value, env.ENCRYPTION_KEY);
  const email = {
    provider: 'resend' as const,
    enabled: true,
    authMailApproved: true,
    fromEmail: 'owner@example.test',
    fromName: 'Studio',
    replyTo: '',
    smtpHost: '',
    smtpPort: 587,
    smtpSecure: false,
    smtpUser: '',
    smtpPassEnc: null,
    apiKeyEnc: encrypt(secret),
    sesRegion: '',
    sesAccessKeyId: '',
    sesSecretAccessKeyEnc: null,
  };
  await notificationStore.upsertEmailConfig(ws, email);
  const active = async () => decryptSecret((await notificationStore.getEmailConfig(ws))!.apiKeyEnc!, env.ENCRYPTION_KEY);
  const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  async function call(body?: unknown, status = 200, url = path, headers: Record<string, string> = { cookie }) {
    const r = await app.request(url, {
      method: body ? 'POST' : 'GET',
      headers: { ...headers, 'content-type': 'application/json', 'idempotency-key': 'one' },
      body: JSON.stringify(body),
    });
    const raw = await r.text();
    for (const banned of ['fixture-secret', token, api.plainTextKey, 'apiKeyEnc', 'fallbackEnc', 'keyHash']) expect(raw).not.toContain(banned);
    expect(r.status, raw.slice(0, 130)).toBe(status);
    return JSON.parse(raw);
  }
  const target = async (kind: string) => (await call()).targets.find((t: { kind: string }) => t.kind === kind);
  const current = await target('email');
  const request = { target: current.target, version: current.version, action: 'test', values: { apiKey: replacement }, confirmed: true };
  await call(undefined, 403, path, { 'x-api-key': api.plainTextKey });
  await call({ ...request, target: 'email:' + randomUUID() }, 409);
  await call({ ...request, values: { host: 'example.com' } }, 400);
  fetchMock.mockRejectedValueOnce(new Error(replacement));
  await call(request, 502);
  expect(await active()).toBe(secret);
  const { ticket, version } = await call(request);
  const activate = { ...request, action: 'activate', ticket, version };
  await call({ ...activate, values: { apiKey: secret + 'tamper' } }, 409);
  expect(await active()).toBe(secret);
  const concurrent = await Promise.all(
    [0, 1].map(() => app.request(path, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(activate) })),
  );
  expect(concurrent.map(r => r.status).sort()).toEqual([200, 409]);
  expect(await active()).toBe(replacement);
  await call(activate, 409);
  const switched = await target('email');
  expect(switched.state).toBe('cutover');
  const rollback = { target: switched.target, version: switched.version, action: 'rollback', confirmed: true };
  fetchMock.mockResolvedValueOnce(new Response(secret, { status: 401 }));
  await call(rollback, 502);
  expect(await active()).toBe(replacement);
  await call(rollback);
  expect(await active()).toBe(secret);
  const restored = await target('email');
  expect(restored.state).toBe('rolled_back');
  await call({ ...rollback, version: restored.version, action: 'retire' });
  expect((await target('email')).state).toBe('retired');
  const key = await target('api_key');
  const rotateKey = { ...request, target: key.target, version: key.version, values: { apiKey: token } };
  const existing = await platformStore.createApiKey(ws, null, { name: 'Other', scopes: ['customers:read'] });
  await call(undefined, 401, path, { 'x-api-key': existing.plainTextKey });
  await call({ ...rotateKey, values: { apiKey: existing.plainTextKey } }, 400);
  const tested = await call(rotateKey);
  expect(await platformStore.resolveApiKey(token)).toBeNull();
  await call({ ...rotateKey, action: 'activate', ticket: tested.ticket, version: tested.version });
  expect(await platformStore.resolveApiKey(token)).toMatchObject({ id: api.apiKey.id, scopes: ['customers:read'] });
  expect(await platformStore.resolveApiKey(api.plainTextKey)).toBeNull();
  const currentKey = (await call()).targets.find((t: { target: string }) => t.target === key.target);
  await call({ ...rollback, target: key.target, version: currentKey.version });
  expect(await platformStore.resolveApiKey(api.plainTextKey)).toMatchObject({ id: api.apiKey.id });
  // A test is invalid after a provider edit, even if the same user still holds the ticket.
  const other = { ...request, version: (await target('email')).version };
  const pending = await call(other);
  await notificationStore.upsertEmailConfig(ws, { ...email, apiKeyEnc: encrypt(secret + 'edited') });
  await call({ ...other, action: 'activate', ...pending }, 409);
  expect(await active()).toBe(secret + 'edited');
  expect((await target('email')).state).toBe('changed');
  await call({ ...rollback, action: 'cancel', version: (await target('email')).version });

  await authStore.updateWorkspaceSettings(ws, s => ({
    ...s,
    security: { googleAuth: { clientSecretEnc: encrypt(secret), clientId: 'example' }, turnstile: { secretKeyEnc: encrypt(secret), siteKey: 'test' } },
  }));
  await notificationStore.upsertWhatsappConfig(ws, {
    enabled: true,
    phoneNumberId: '123456',
    apiVersion: 'v21.0',
    wabaId: '12345',
    accessTokenEnc: encrypt(secret),
    appSecretEnc: encrypt(secret),
    webhookVerifyTokenEnc: encrypt(secret),
    defaultLanguage: 'en',
    sendPdfDocuments: false,
  });
  const hook = await platformStore.createWebhookEndpoint(ws, null, { name: 'Test signing', url: 'https://example.test/hook', events: [] });
  const profile = await campaignStore.createSenderProfile(ws, {
    ...email,
    name: 'Campaign',
    provider: 'postmark',
    isDefault: true,
    isActive: true,
    transportMode: 'dedicated',
    dailyLimit: 20,
    hourlyLimit: 10,
    batchSize: 1,
    throttleMs: 100,
    companyAddress: 'Test',
    unsubscribeFooterText: 'Leave',
    trackOpensDefault: false,
    trackClicksDefault: false,
  });
  const mailbox = { imapHost: 'example.test', imapSecure: true, imapUser: 'test', imapPassword: secret };
  for (const [endpoint, method, body, status] of [
    ['tickets/departments', 'POST', { name: 'Help', ...mailbox }, 201],
    ['tickets/email-piping', 'PUT', { enabled: true, ...mailbox, webhookSecret: secret }, 200],
  ] as const) {
    const result = await app.request('/api/v1/' + endpoint, { method, headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    expect(result.status).toBe(status);
  }
  async function cycle(kind: string, values: Record<string, string>, verify?: () => Promise<void>, name?: string) {
    const t = name ? (await call()).targets.find((r: { label: string }) => r.label.includes(name)) : await target(kind);
    expect(t, kind).toBeDefined();
    const test = { ...request, target: t.target, version: t.version, values };
    const response = await call(test);
    await call({ ...test, action: 'activate', ...response });
    const after = (await call()).targets.find((r: { target: string }) => r.target === t.target);
    expect(after.state, kind).toBe('cutover');
    await verify?.();
    await call({ ...rollback, target: t.target, version: after.version });
    const original = (await call()).targets.find((r: { target: string }) => r.target === t.target);
    expect(original.state, kind).toBe('rolled_back');
    await call({ ...rollback, target: t.target, version: original.version, action: 'retire' });
  }
  for (const provider of ['paystack', 'flutterwave'] as const) {
    await paymentRepo.upsertGatewayRow(ws, provider, {
      enabled: true,
      ownerConfirmed: true,
      mode: 'test',
      displayName: provider,
      publicKey: 'Test',
      secretKeyEnc: encrypt(secret),
      webhookSecretEnc: encrypt(secret),
      encryptionKeyEnc: null,
      supportedCurrencies: ['NGN'],
      isDefault: false,
    });
    await cycle(
      'gateway',
      { secretKey: replacement, webhookSecret: replacement },
      async () => {
        expect(decryptSecret((await paymentRepo.getGatewayRow(ws, provider))!.secretKeyEnc!, env.ENCRYPTION_KEY)).toBe(replacement);
      },
      provider,
    );
  }
  await cycle('sender', { apiKey: replacement }, async () => {
    expect(decryptSecret((await campaignStore.getSenderProfile(ws, profile.id))!.apiKeyEnc!, env.ENCRYPTION_KEY)).toBe(replacement);
  });
  await cycle('whatsapp', { accessToken: replacement, webhookVerifyToken: replacement, appSecret: replacement });
  await cycle('department', { imapPassword: replacement });
  await cycle('piping', { imapPassword: replacement, webhookSecret: replacement });
  expect(testImapConnection).toHaveBeenCalledWith(expect.objectContaining({ password: replacement, secure: true }));
  const signingSecret = replacement.repeat(2);
  await cycle('webhook', { signingSecret }, async () => {
    expect((await platformStore.getWebhookEndpointWithSecret(ws, hook.endpoint.id))!.signingSecret).toBe(signingSecret);
    const opts = vi.mocked(requestPublicUrl).mock.calls.at(-1)![1];
    expect(verifyWebhookSignature(signingSecret, opts.headers!['X-CRM-Timestamp']!, opts.body!, opts.headers!['X-CRM-Signature-256']!)).toBe(true);
  });
  await cycle('googleAuth', { clientSecret: replacement });
  await cycle('turnstile', { secretKey: replacement });
  const smtpVerify = vi.fn(async () => true);
  vi.spyOn(nodemailer, 'createTransport').mockReturnValue({ verify: smtpVerify, close: vi.fn() } as unknown as ReturnType<typeof nodemailer.createTransport>);
  await notificationStore.upsertEmailConfig(ws, { ...email, provider: 'smtp', smtpHost: 'smtp.example.test', smtpUser: 'mail', smtpPassEnc: encrypt(secret) });
  await cycle('email', { smtpPass: replacement });
  expect(smtpVerify).toHaveBeenCalledTimes(3);
  await notificationStore.upsertEmailConfig(ws, { ...email, provider: 'ses', sesAccessKeyId: 'example', sesSecretAccessKeyEnc: encrypt(secret) });
  await call({ ...rollback, version: (await target('email')).version, action: 'cancel' });
  const ses = vi.spyOn(SESv2Client.prototype, 'send').mockImplementation(async () => ({}));
  await cycle('email', { sesAccessKeyId: 'new-user', sesSecretAccessKey: replacement });
  expect(ses).toHaveBeenCalledTimes(3);
  const turn = await target('turnstile');
  const retest = { ...request, target: turn.target, version: turn.version, values: { secretKey: replacement } };
  const approval = await call(retest);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.now() + 610000);
  await call({ ...retest, ...approval, action: 'activate' }, 409);
  expect((await target('turnstile')).state).toBe('expired');
  await call({ ...rollback, target: turn.target, version: approval.version, action: 'cancel' });
  vi.useRealTimers();
  const alerts = await call(undefined, 200, '/api/v1/notifications/inbox');
  expect(alerts.notifications.filter((n: { type: string }) => n.type === 'security.rotation')).toHaveLength(1);
  await call(undefined, 200, '/api/v1/security-audit/events');
  const stored = JSON.stringify((await authStore.getWorkspaceById(ws))!.settingsJson);
  expect(stored).not.toContain(token);
  expect(stored).not.toContain('fixture-secret');
}
it('tests a replacement before switching and retains a usable fallback', () => exercise(), 30000);
const url = process.env.ROTATION_TEST_DATABASE_URL;
it.skipIf(!url)(
  'rotates provider secrets in disposable PostgreSQL',
  async () => {
    const { db, queryClient } = createDb(url!);
    try {
      await exercise(db);
    } finally {
      await queryClient.end();
    }
  },
  60000,
);

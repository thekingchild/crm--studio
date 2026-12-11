import { createHmac, randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { MemoryNotificationStore } from './services/notification-store.js';
import { MetaWhatsAppProvider, type DecryptedWhatsappConfig } from './services/whatsapp-provider.js';

const localOrigin = 'http://localhost:5173';
const workerPath = '/api/v1/auth/internal/notifications/whatsapp/send';
const settingsPath = '/api/v1/notifications/whatsapp-config';
const testKey = 'whatsapp-phase-one-fixture-key-32';
const senderConfig: DecryptedWhatsappConfig = {
  enabled: true,
  phoneNumberId: '104499887766',
  wabaId: '205599887766',
  apiVersion: 'v21.0',
  defaultLanguage: 'en_US',
  accessToken: 'fixture-token',
  appSecret: '',
  webhookVerifyToken: '',
  sendPdfDocuments: true,
};

describe('WhatsApp connection and delivery', () => {
  it('checks the saved sender and its template permissions independently', async () => {
    const fetchMeta = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ id: senderConfig.phoneNumberId, verified_name: 'Test sender', display_phone_number: '+15550101001' }))
      .mockResolvedValueOnce(Response.json({ error: { code: 190 } }, { status: 403 }));
    const result = await new MetaWhatsAppProvider(fetchMeta).checkConnection(senderConfig);
    expect(result.sender).toEqual({ state: 'verified', detail: 'Test sender · +15550101001' });
    expect(result.templates.state).toBe('failed');
    expect(fetchMeta.mock.calls[1]?.[0]).toContain('/message_templates?');
    expect(fetchMeta.mock.calls.every(([, request]) => !request?.method || request.method === 'GET')).toBe(true);
  });

  it('keeps a successful template send when the follow-up PDF fails', async () => {
    const fetchMeta = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ messages: [{ id: 'wamid.primary', message_status: 'accepted' }] }))
      .mockResolvedValueOnce(Response.json({ id: 'uploaded-media' }))
      .mockResolvedValueOnce(Response.json({ error: { code: 131047 } }, { status: 400 }));
    const result = await new MetaWhatsAppProvider(fetchMeta).send(senderConfig, {
      toPhone: '+15550101002',
      templateName: 'test_invoice',
      languageCode: 'en_US',
      bodyParams: [],
      fallbackText: '',
      document: { filename: 'test.pdf', bytes: new Uint8Array([1, 2, 3]) },
    });
    expect(result).toMatchObject({ status: 'sent', messageId: 'wamid.primary', documentStatus: 'failed' });
    expect(result.documentMessageId).toBeUndefined();
  });

  it('preserves the provider ID when Meta holds a message', async () => {
    const fetchMeta = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        messages: [{ id: 'wamid.held', message_status: 'held_for_quality_assessment' }],
      }),
    );
    await expect(
      new MetaWhatsAppProvider(fetchMeta).send(senderConfig, {
        toPhone: '+15550101002',
        templateName: 'test_invoice',
        languageCode: 'en_US',
        bodyParams: [],
        fallbackText: '',
      }),
    ).resolves.toEqual({ messageId: 'wamid.held', status: 'held' });
  });

  it('reports a Meta rejection with only the error code and a valid support trace ID', async () => {
    const fetchMeta = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json(
          {
            error: { code: 131005, fbtrace_id: 'Trace_01-AB', error_data: { details: 'Sensitive provider response' } },
          },
          { status: 403 },
        ),
      )
      .mockResolvedValueOnce(
        Response.json(
          {
            error: { code: 131005, fbtrace_id: 'not a trace ID' },
          },
          { status: 403 },
        ),
      );
    const provider = new MetaWhatsAppProvider(fetchMeta);
    const request = {
      toPhone: '+15550101002',
      templateName: 'test_invoice',
      languageCode: 'en_US',
      bodyParams: [],
      fallbackText: '',
    };
    const rejection = 'Meta rejected the message (Meta code 131005). Check the sender, recipient, and approved template before retrying.';
    await expect(provider.send(senderConfig, request)).rejects.toMatchObject({
      status: 'failed',
      message: `${rejection} Meta support trace ID: Trace_01-AB.`,
    });
    await expect(provider.send(senderConfig, request)).rejects.toMatchObject({ status: 'failed', message: rejection });
  });

  it('handles a queued test once, keeps an ambiguous result out of retries, and matches the configured limit', async () => {
    const store = new MemoryNotificationStore();
    const fetchMeta = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ messages: [{ id: 'wamid.first', message_status: 'accepted' }] }))
      .mockResolvedValueOnce(Response.json({ messages: [{}] }));
    const env = loadEnv({ NODE_ENV: 'test', APP_URL: localOrigin, ENCRYPTION_KEY: testKey });
    const jobs: Array<{ workspaceId: string; logId: string }> = [];
    const app = createApp({
      env,
      notificationStore: store,
      whatsappProvider: new MetaWhatsAppProvider(fetchMeta),
      notificationQueueDispatcher: {
        async enqueue(_channel, _jobName, data) {
          jobs.push(data as { workspaceId: string; logId: string });
        },
      },
    });
    const setup = await app.request('/api/v1/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceName: 'Local WhatsApp Test',
        defaultCurrency: 'NGN',
        timezone: 'Africa/Lagos',
        adminName: 'Test Owner',
        adminEmail: 'owner@whatsapp.test',
        password: 'TestPassword123!',
      }),
    });
    expect(setup.status).toBe(201);
    const { workspace } = (await setup.json()) as { workspace: { id: string } };
    const headers = { 'content-type': 'application/json', cookie: setup.headers.get('set-cookie')!.split(';')[0]! };
    const save = await app.request(settingsPath, {
      method: 'PUT',
      headers,
      body: JSON.stringify(senderConfig),
    });
    expect(save.status).toBe(200);
    const invalid = await app.request(settingsPath, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ ...senderConfig, phoneNumberId: 'owner@whatsapp.test' }),
    });
    expect(invalid.status).toBe(400);
    await store.saveNotificationPolicy(workspace.id, { whatsappMaxPerWorkspacePerDay: 2 });

    async function sendTest(recipient: string) {
      const response = await app.request('/api/v1/notifications/test', {
        method: 'POST',
        headers,
        body: JSON.stringify({ channel: 'whatsapp', recipient, whatsappTemplate: { name: 'sample_notice', language: 'en_US' } }),
      });
      expect(response.status).toBe(201);
      return ((await response.json()) as { log: { id: string; status: string; errorMessage: string } }).log;
    }

    function signedJob(job: unknown, declaredSignature?: string) {
      const ts = String(Date.now());
      const body = JSON.stringify(job);
      const sig = createHmac('sha256', env.ENCRYPTION_KEY).update(`whatsapp-delivery:${ts}:${body}`).digest('hex');
      return app.request(workerPath, {
        method: 'POST',
        body,
        headers: { 'content-type': 'application/json', 'x-crm-worker-ts': ts, 'x-crm-worker-sig': declaredSignature ?? sig },
      });
    }

    const first = await sendTest('+15550101002');
    expect(first.status).toBe('queued');
    expect((await signedJob(jobs[0], '0'.repeat(64))).status).toBe(401);
    expect((await signedJob({ workspaceId: randomUUID(), logId: first.id })).status).toBe(404);
    const concurrent = await Promise.all([signedJob(jobs[0]), signedJob(jobs[0])]);
    expect(concurrent.map(res => res.status)).toEqual([200, 200]);
    expect(fetchMeta).toHaveBeenCalledTimes(1);
    expect((await store.getDeliveryLog(workspace.id, first.id))?.dto).toMatchObject({
      providerMessageId: 'wamid.first',
      status: 'sent',
      attempts: 1,
    });
    expect(JSON.parse(String(fetchMeta.mock.calls[0]?.[1]?.body)).template).toEqual({ name: 'sample_notice', language: { code: 'en_US' } });

    const second = await sendTest('+15550101003');
    expect((await signedJob(jobs[1])).status).toBe(200);
    expect((await signedJob(jobs[1])).status).toBe(200);
    expect((await store.getDeliveryLog(workspace.id, second.id))?.dto).toMatchObject({
      providerMessageId: null,
      status: 'uncertain',
      attempts: 1,
    });
    const retry = await app.request(`/api/v1/notifications/logs/${second.id}/retry`, { method: 'POST', headers });
    expect(retry.status).toBe(409);
    expect(fetchMeta).toHaveBeenCalledTimes(2);
    const third = await sendTest('+15550101004');
    expect(third.status).toBe('throttled');
    expect(third.errorMessage).toContain('Resets at 00:00 UTC');

    const usageResponse = await app.request('/api/v1/notifications/usage', { headers });
    const { usage } = (await usageResponse.json()) as { usage: Record<string, unknown> };
    expect(usage).toMatchObject({
      whatsappSentToday: 2,
      whatsappSentThisMonth: 2,
      whatsappDailyResetAt: expect.stringMatching(/T00:00:00\.000Z$/),
      whatsappMonthlyResetAt: expect.stringMatching(/-01T00:00:00\.000Z$/),
    });
  });
});

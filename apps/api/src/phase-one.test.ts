import { describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { MemoryAuthStore } from './services/auth-store.js';
import { AuthService } from './services/auth-service.js';
import { MemoryNotificationStore } from './services/notification-store.js';
import { boundedCheck, systemHealth } from './services/system-health.js';
import type { StorageService } from './services/storage-service.js';

const setup = {
  workspaceName: 'Phase One',
  adminName: 'Workspace Owner',
  adminEmail: 'owner@phase.test',
  password: 'SyntheticPassword-26!',
  timezone: 'UTC',
  defaultCurrency: 'NGN',
};
const env = loadEnv({ NODE_ENV: 'test', GOTENBERG_URL: 'http://127.0.0.1:1' });
const headers = { 'content-type': 'application/json' };

describe('Phase one reliability', () => {
  it('handles an empty catalog, redacts failures, and only allows one retry of a failed attempt', async () => {
    const authStore = new MemoryAuthStore();
    const auth = new AuthService(authStore, env.ENCRYPTION_KEY);
    const objects = new Map<string, Uint8Array>();
    let writable = false;
    const storageService: StorageService = {
      driver: 'local',
      async putObject(key, bytes) {
        if (!writable) throw Error('provider-private-detail');
        objects.set(key, bytes);
        return { driver: 'local', publicUrl: null, key, sizeBytes: bytes.length };
      },
      async getObject(key) {
        return objects.get(key) ?? null;
      },
      async deleteObject(key) {
        return objects.delete(key);
      },
      async checkHealth() {
        return { ok: true, driver: 'local' };
      },
    };
    const app = createApp({ env, authStore, storageService });
    const setupRes = await app.request('/api/v1/auth/setup', { method: 'POST', headers, body: JSON.stringify(setup) });
    const cookie = setupRes.headers.get('set-cookie')!.split(';')[0]!;
    const { workspace } = (await setupRes.json()) as { workspace: { id: string } };
    const request = async (path: string, data?: object) =>
      app.request('/api/v1/' + path, { headers: { cookie, ...headers }, method: data ? 'POST' : 'GET', body: JSON.stringify(data) });
    const lastRunAt = '2026-01-01T00:00:00.000Z';
    await auth.updateWorkspaceSettings(workspace.id, current => ({
      ...current,
      backup: { lastRunAt, lastStatus: 'failed', lastError: 'provider-private-detail' },
    }));
    expect(await (await request('backups')).json()).toMatchObject({
      settings: { s3Available: false, lastError: expect.stringContaining('Archive creation') },
      runs: [],
    });
    const fail = await request('backups/run', { retryLastRunAt: lastRunAt });
    expect(fail.status).toBe(400);
    expect(await fail.text()).not.toContain('provider-private-detail');
    const state = (await (await request('backups')).json()) as { settings: { lastRunAt: string } };
    expect(JSON.stringify(state)).not.toContain('provider-private-detail');
    expect(state).toMatchObject({ settings: { previousFailure: { at: lastRunAt }, lastError: expect.stringContaining('Storage unavailable') } });
    writable = true;
    const retry = () => request('backups/run', { retryLastRunAt: state.settings.lastRunAt });
    const concurrent = await Promise.all([retry(), retry()]);
    expect(concurrent.map(r => r.status).sort()).toEqual([201, 409]);
    expect((await retry()).status).toBe(409);
    expect(objects.size).toBe(1);
    expect(await (await request('backups')).json()).toMatchObject({
      settings: { lastVerifiedAt: expect.any(String), lastStatus: 'succeeded' },
      runs: [{ status: 'completed' }, { status: 'failed' }],
    });
    await auth.updateWorkspaceSettings(workspace.id, current => ({ ...current, backup: { ...(current.backup as object), destination: 's3', enabled: true } }));
    const missing = await request('backups/run', {});
    expect(missing.status).toBe(400);
    expect(await missing.text()).toContain('Storage unavailable');
    const paused = await app.request('/api/v1/backups/settings', {
      method: 'PUT',
      headers: { ...headers, cookie },
      body: JSON.stringify({ destination: 's3', enabled: false }),
    });
    expect(paused.status).toBe(200);
    expect(await paused.json()).toMatchObject({ settings: { destination: 's3', enabled: false } });
    expect(objects.size).toBe(1);
    const health = await request('system/health');
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({
      services: { email: { status: 'unconfigured' }, postgres: { status: 'unconfigured' }, gotenberg: { status: 'degraded' } },
    });
    expect((await app.request('/api/v1/system/health')).status).toBe(401);
    const readiness = await app.request('/health/ready');
    expect(readiness.status).toBe(503);
    expect(await readiness.text()).not.toMatch(/127\.0\.0\.1|heartbeat|email/);
  });
  it('separates stale, missing and unavailable observations and bounds slow checks', async () => {
    const now = Date.now();
    const deps = { postgres: { ok: true }, redis: { ok: true }, storage: { ok: true }, gotenberg: { ok: false } };
    const old = new Date(now - 90000000).toISOString();
    expect(systemHealth(deps, old, { enabled: true, sentAt: old }, now).services).toMatchObject({
      worker: { status: 'stale' },
      email: { status: 'stale' },
      gotenberg: { status: 'degraded' },
    });
    expect(systemHealth(deps, null, null).services.worker.status).toBe('degraded');
    expect(systemHealth(deps, new Date(now).toISOString(), null, now).services.worker.status).toBe('healthy');
    expect(systemHealth({ ...deps, redis: { ok: false } }, null, null).services.worker.status).toBe('unknown');
    await expect(boundedCheck(() => new Promise(() => {}), false, 5)).resolves.toBe(false);
  });
  it('reads last successful mail activity only for the selected workspace', async () => {
    const store = new MemoryNotificationStore();
    const create = vi.spyOn(store, 'createDeliveryLog');
    const { dto } = await store.createDeliveryLog({
      workspaceId: 'a',
      channel: 'email',
      provider: 'smtp',
      subject: 'Example',
      bodyPreview: '',
      recipient: 'recipient@example.test',
      eventType: 'invoice.sent',
    });
    const now = new Date();
    await store.updateDeliveryLog('a', dto.id, { sentAt: now, status: 'sent' });
    expect(await store.lastEmailSentAt('b')).toBeNull();
    expect(await store.lastEmailSentAt('a')).toBe(now.toISOString());
    expect(create).toHaveBeenCalledTimes(1);
  });
});

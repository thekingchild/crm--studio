import { gunzipSync } from 'node:zlib';
import { afterEach, expect, it, vi } from 'vitest';
import type { BackupS3Draft } from '@crm-studio/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { MemoryAuthStore } from './services/auth-store.js';
import { AuthService } from './services/auth-service.js';
import { BackupService } from './services/backup-service.js';
import { MemoryPlatformStore } from './services/platform-store.js';
import { LocalStorageService, S3StorageService } from './services/storage-service.js';

const setup = {
  workspaceName: 'Backup test',
  defaultCurrency: 'NGN',
  timezone: 'UTC',
  adminName: 'Owner',
  adminEmail: 'owner@example.test',
  password: 'SyntheticFixture-26!',
};
const location = { bucket: 'studio-archive', prefix: 'safe', endpoint: '', region: 'us-east-1', forcePathStyle: false };
const credentials = { accessKeyId: 'synthetic-access', secretAccessKey: 'synthetic-secret' };
const draft = { mode: 'workspace' as const, version: null, location, credentials };
const path = 'backups/s3';
afterEach(() => vi.restoreAllMocks());

async function fixture(deployment = false) {
  const env = loadEnv({ NODE_ENV: 'test' });
  const authStore = new MemoryAuthStore();
  const auth = new AuthService(authStore, env.ENCRYPTION_KEY);
  const platformStore = new MemoryPlatformStore();
  const local = new LocalStorageService('/tmp/unused-s3-backup-test');
  const objects = new Map<string, Uint8Array>();
  const put = vi.spyOn(S3StorageService.prototype, 'putObject').mockImplementation(async (key, bytes) => {
    objects.set(key, bytes.slice());
    return { key, driver: 's3', sizeBytes: bytes.length, publicUrl: null };
  });
  vi.spyOn(S3StorageService.prototype, 'getObject').mockImplementation(async key => objects.get(key) ?? null);
  const del = vi.spyOn(S3StorageService.prototype, 'deleteObject').mockImplementation(async key => objects.delete(key));
  const legacy = new S3StorageService({ ...location, ...credentials });
  const backup = new BackupService(undefined, authStore, auth, local, env.ENCRYPTION_KEY, undefined, {
    local,
    ...(deployment ? { s3: legacy, prefix: 'legacy', identity: 'original' } : {}),
  });
  const app = createApp({ env, authStore, platformStore, backupService: backup });
  let cookie = '';
  const request = (url: string, body?: unknown, as = cookie) =>
    app.request('/api/v1/' + url, { method: body ? 'POST' : 'GET', body: JSON.stringify(body), headers: { cookie: as, 'content-type': 'application/json' } });
  const send = async (url: string, body?: unknown) => {
    const response = await request(url, body);
    expect(response.ok, url + ' ' + response.status).toBe(true);
    const json = await response.json();
    expect(JSON.stringify(json)).not.toContain('synthetic-');
    return json;
  };
  const init = await request('auth/setup', setup);
  cookie = init.headers.get('set-cookie')!.split(';')[0]!;
  const { workspace, user } = await send('auth/me');
  const id = workspace.id;
  async function activate(draft: BackupS3Draft) {
    const { testId } = await send(path + '/test', { draft });
    return send(path + '/activate', { draft, testId });
  }
  return { authStore, auth, backup, id, user, objects, put, del, platformStore, request, send, activate, app };
}

it('limits connections to owner sessions and excludes both keys from responses, logs and portable archives', async () => {
  const { send, request, app, id, platformStore, authStore, backup, activate } = await fixture();
  const { role } = await send('roles', { name: 'Operator', permissions: ['backups:manage'] });
  const email = 'operator@example.test';
  const { temporaryPassword } = await send('members/invite', { email, name: 'Operator', roleId: role.id });
  const login = await request('auth/login', { email, password: temporaryPassword }, '');
  const operator = login.headers.get('set-cookie')!.split(';')[0]!;
  const { plainTextKey } = await send('api-keys', { name: 'Backup API key', scopes: ['backups:manage'], rateLimitPerMin: 30 });
  for (const suffix of ['', '/test', '/activate']) {
    expect((await request(path + suffix, suffix ? { draft } : undefined, operator)).status).toBe(403);
    expect(
      (await app.request('/api/v1/' + path + suffix, { method: suffix ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + plainTextKey } })).status,
    ).toBe(403);
  }
  const status = await activate(draft);
  expect(status.mode).toBe('workspace');
  expect((await send('backups')).settings).toMatchObject({ s3Available: true, destination: 's3', enabled: false });
  const stored = (await authStore.getWorkspaceById(id))!.settingsJson;
  expect(JSON.stringify(stored)).not.toContain('synthetic-');
  const logs = await platformStore.listAuditLogs(id, { entityType: 'backup_destination', limit: 10 });
  expect(logs).toHaveLength(2);
  expect(JSON.stringify(logs)).not.toContain('synthetic-');
  const pass = 'portable test passphrase';
  const first = await backup.createBackup(id, { trigger: 'manual', migrationPassphrase: pass });
  vi.mocked(S3StorageService.prototype.getObject).mockRejectedValueOnce(new Error(credentials.accessKeyId));
  const failedRead = await request('backups/validate?runId=' + first.id, {});
  expect(failedRead.status).toBe(400);
  expect(await failedRead.text()).not.toContain(credentials.accessKeyId);
  const archive = await backup.getRunArchive(id, first.id);
  const settings = JSON.parse(gunzipSync(archive!.bytes).toString()).tables.workspaces[0].settingsJson;
  expect(settings.backupS3).toBeUndefined();
  expect(settings.backupS3Disconnected).toBe(true);
  const freshStore = new MemoryAuthStore();
  const fresh = new BackupService(undefined, freshStore, new AuthService(freshStore, 'new-key'), new LocalStorageService('/tmp/unused-s3-fresh'), 'new-key');
  await fresh.restoreArchive(archive!.bytes, { migrationPassphrase: pass });
  const restored = (await freshStore.getFirstWorkspace())!;
  expect(await fresh.getSettings(restored.id)).toMatchObject({ s3Available: false, destination: 's3' });
  await expect(fresh.createBackup(restored.id, { trigger: 'manual' })).rejects.toThrow(/Storage unavailable/);
});

it('rejects unsafe endpoints, incomplete pairs, changed, failed, stale and replayed tests', async () => {
  const { send, request, put, del, activate, objects } = await fixture();
  const test = path + '/test',
    save = path + '/activate';
  for (const endpoint of [
    'http://example.com',
    'https://127.0.0.1',
    'https://user:pw@example.com',
    'https://example.com/path',
    'https://example.com?query=1',
    'https://169.254.169.254',
  ]) {
    expect((await request(test, { draft: { ...draft, location: { ...location, endpoint } } })).status).toBe(400);
  }
  expect((await request(test, { draft: { ...draft, credentials: { accessKeyId: 'incomplete' } } })).status).toBe(400);
  expect(put).not.toHaveBeenCalled();
  const { testId } = await send(test, { draft });
  expect(objects.size).toBe(0);
  expect((await request(save, { testId, draft: { ...draft, location: { ...location, prefix: 'changed' } } })).status).toBe(409);
  expect((await request(save, { testId, draft: { ...draft, credentials: { ...credentials, secretAccessKey: 'rotated' } } })).status).toBe(409);
  put.mockRejectedValueOnce(new Error(credentials.secretAccessKey));
  const failed = await request(test, { draft });
  expect(failed.status).toBe(502);
  expect(await failed.text()).not.toContain(credentials.secretAccessKey);
  expect((await request(save, { testId, draft })).status).toBe(409);
  const current = await activate(draft);
  expect((await request(save, { testId, draft })).status).toBe(409);
  del.mockResolvedValueOnce(false);
  expect((await request(test, { draft: { ...draft, version: current.version } })).status).toBe(502);
  expect(await send(path)).toEqual(current);
  const edited = { ...draft, version: current.version };
  const result = await send(test, { draft: edited });
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 601000);
  expect((await request(save, { testId: result.testId, draft: edited })).status).toBe(409);
});

it('scopes connections, rotates keys and uses the original target during restore, scheduled runs and retention', async () => {
  const { id, authStore, backup, user, activate, objects, request, put } = await fixture(true);
  const other = await authStore.createWorkspace({ name: 'Second', slug: 'second', defaultCurrency: 'USD', timezone: 'UTC' });
  const first = await activate(draft);
  expect((await backup.s3.status(other.id)).targets).toHaveLength(0);
  const reuse = { mode: 'workspace' as const, version: first.version, reuseId: first.activeId, location: { ...location, prefix: 'next' } };
  await expect(backup.s3.test(other.id, user.id, { ...reuse, version: null })).rejects.toThrow(/both access keys/);
  expect((await request(path + '/test', { draft: { ...reuse, location: { ...location, endpoint: 'https://other.example.com' } } })).status).toBe(400);
  const old = await backup.createBackup(id, { trigger: 'manual' });
  expect(await backup.getRunArchive(other.id, old.id)).toBeNull();
  const second = await activate(reuse);
  expect(second.targets).toHaveLength(2);
  const rotated = await activate({
    ...draft,
    version: second.version,
    location: reuse.location,
    credentials: { accessKeyId: 'rotated', secretAccessKey: 'rotated' },
  });
  expect(rotated.targets).toHaveLength(2);
  await authStore.updateWorkspaceSettings(id, current => ({ ...current, backup: { ...(current.backup as object), enabled: true, nextRunAt: null } }));
  expect((await backup.runDueScheduledBackups()).triggered).toBe(1);
  expect([...objects.keys()].some(k => k.startsWith('next/backups/' + id))).toBe(true);
  const archived = await backup.getRunArchive(id, old.id);
  await backup.restoreArchive(archived!.bytes, { targetWorkspaceId: id });
  const current = await backup.s3.status(id);
  expect(current.activeId).toBe(rotated.activeId);
  expect(await backup.getRunArchive(id, old.id)).toBeTruthy();
  put.mockRejectedValueOnce(new Error('denied'));
  await expect(backup.createBackup(id, { trigger: 'manual' })).rejects.toThrow(/Storage unavailable/);
  expect([...objects.keys()].some(k => k.startsWith('legacy/'))).toBe(false);
  const back = await activate({ mode: 'deployment', version: current.version });
  expect(back.mode).toBe('deployment');
  await authStore.updateWorkspaceSettings(id, current => ({ ...current, backup: { ...(current.backup as object), retentionCount: 1 } }));
  const now = await backup.createBackup(id, { trigger: 'manual' });
  expect(now.storageKey).toContain('targets/s3/original/');
  expect([...objects.keys()]).toEqual([expect.stringMatching(/^legacy\//)]);
});

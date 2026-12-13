import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { createDb, type DbClient } from '@crm-studio/db';
import type { BackupS3Status } from '@crm-studio/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { S3StorageService } from './services/storage-service.js';
import { DrizzleAuthStore, MemoryAuthStore } from './services/auth-store.js';
import { decryptSecret } from './lib/crypto.js';

const path = 'backups/s3';
const email = 'owner@example.test';
const original = { accessKeyId: 'synthetic-original', secretAccessKey: 'synthetic-first' };
const next = { accessKeyId: 'synthetic-replacement', secretAccessKey: 'synthetic-second' };
const location = { bucket: 'test-archive', prefix: 'safe', endpoint: '', region: 'us-east-1', forcePathStyle: false };
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
async function exercise(db?: DbClient) {
  const env = loadEnv({ NODE_ENV: 'test', ENCRYPTION_KEY: randomUUID() });
  const store = db ? new DrizzleAuthStore(db) : new MemoryAuthStore();
  const app = createApp({ db, env, authStore: store });
  const objects = new Map<string, Uint8Array>();
  const put = vi.spyOn(S3StorageService.prototype, 'putObject').mockImplementation(async (key, bytes) => {
    objects.set(key, bytes.slice());
    return { key, driver: 's3', publicUrl: null, sizeBytes: bytes.length };
  });
  vi.spyOn(S3StorageService.prototype, 'getObject').mockImplementation(async key => objects.get(key) ?? null);
  vi.spyOn(S3StorageService.prototype, 'deleteObject').mockImplementation(async key => objects.delete(key));
  let owner = '';
  async function call(url: string, body?: unknown, cookie = owner, status = 200, method = body ? 'POST' : 'GET') {
    const result = await app.request('/api/v1/' + url, { method, headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    expect(result.status, url + ' ' + (result.ok ? '' : await result.clone().text())).toBe(status);
    expect(await result.clone().text()).not.toMatch(/synthetic-|credentialsEnc|previousEnc|Authorization:/);
    return result;
  }
  const setup = await call(
    'auth/setup',
    { workspaceName: 'Rotation', adminName: 'Owner', adminEmail: email, password: 'LocalTest123!', timezone: 'UTC', defaultCurrency: 'NGN' },
    '',
    201,
  );
  owner = setup.headers.get('set-cookie')!.split(';')[0]!;
  const ws = (await setup.json()).workspace.id;
  const status = async (): Promise<BackupS3Status> => (await call(path)).json();
  const pair = async () => {
    const settings = (await store.getWorkspaceById(ws))!.settingsJson;
    expect(JSON.stringify(settings)).not.toContain('synthetic-');
    const target = (settings.backupS3 as { targets: { credentialsEnc: string }[] }).targets[0]!;
    return JSON.parse(decryptSecret(target.credentialsEnc, env.ENCRYPTION_KEY));
  };
  const alerts = async (type: string, cookie = owner) =>
    (await (await call('notifications/inbox', undefined, cookie)).json()).notifications.filter((n: { type: string }) => n.type === type);
  const test = async (credentials: typeof original, expected = 200) => {
    const draft = { mode: 'workspace', version: (await status()).version, location, credentials };
    const tested = await call(path + '/test', { draft }, owner, expected);
    return { draft, testId: (await tested.json()).testId };
  };
  const activate = async (credentials: typeof original) => (await call(path + '/activate', await test(credentials))).json();
  const first = await activate(original);
  for (let i = 0; i < 2; i++) {
    put.mockRejectedValueOnce(new Error('Authorization: ' + next.secretAccessKey));
    await test(next, 502);
    expect(await status()).toEqual(first);
    expect(await pair()).toEqual(original);
  }
  expect(await alerts('security.rotation')).toHaveLength(1);
  const cutover = await activate(next);
  expect(cutover.targets[0].rotation).toBe('cutover');
  expect(await pair()).toEqual(next);
  await test({ ...next, secretAccessKey: 'synthetic-third' }, 409);
  await store.updateWorkspaceSettings(ws, current => ({ ...current, backup: { leaseUntil: new Date(Date.now() + 60000).toISOString() } }));
  const change = { targetId: cutover.activeId, version: cutover.version, action: 'rollback', confirmed: true };
  const manage = path + '/rotation';
  await call(manage, change, owner, 409);
  await store.updateWorkspaceSettings(ws, current => ({ ...current, backup: {} }));
  await call(manage, { ...change, confirmed: false }, owner, 400);
  put.mockRejectedValueOnce(new Error(original.secretAccessKey));
  await call(manage, change, owner, 502);
  expect(await pair()).toEqual(next);
  const outcomes = await Promise.all(
    [0, 1].map(() =>
      app.request('/api/v1/' + manage, { method: 'POST', headers: { cookie: owner, 'content-type': 'application/json' }, body: JSON.stringify(change) }),
    ),
  );
  expect(outcomes.map(r => r.status).sort()).toEqual([200, 409]);
  expect(await pair()).toEqual(original);
  const rolled = await status();
  expect(rolled.targets[0]?.rotation).toBe('rolled_back');
  await call(manage, { ...change, action: 'retire' }, owner, 409);
  const retire = { ...change, version: rolled.version, action: 'retire' };
  put.mockRejectedValueOnce(new Error(next.secretAccessKey));
  await call(manage, retire, owner, 502);
  expect(await status()).toEqual(rolled);
  await call(manage, retire);
  const retired = await status();
  expect(retired.targets[0]?.rotation).toBe('retired');
  expect(JSON.stringify((await store.getWorkspaceById(ws))!.settingsJson)).not.toContain('previousEnc');
  await call(manage, { ...change, version: retired.version }, owner, 409);
  expect(await pair()).toEqual(original);
  await call('roles', { name: 'Campaign sender', permissions: ['campaigns:send'] }, owner, 201);
  expect(await alerts('security.grant')).toHaveLength(1);
  await call('roles', { name: 'Read only', permissions: ['customers:read'] }, owner, 201);
  expect(await alerts('security.grant')).toHaveLength(1);
  const failed = () => call('auth/login', { email, password: 'synthetic-wrong-token' }, '', 401);
  for (let i = 0; i < 4; i++) await failed();
  expect(await alerts('security.sign_in')).toHaveLength(0);
  await Promise.all([failed(), failed()]);
  expect(await alerts('security.sign_in')).toHaveLength(1);
  const toggle = async (enabled: boolean) => call('auth/profile', { prefs: { notifications: { securityAlerts: enabled } } }, owner, 200, 'PATCH');
  const policy = async () => call('auth/sign-in-policy/preview', { revision: 0, roleIds: [], networks: [], graceDays: 0 });
  const draft = { revision: 0, roleIds: [], networks: [], graceDays: 0 };
  const { ticket } = await (await policy()).json();
  await call('auth/sign-in-policy', { draft, ticket }, owner, 200, 'PUT');
  expect(await alerts('security.policy')).toHaveLength(1);
  await toggle(false);
  await call('roles', { name: 'Finance approver', permissions: ['finance:approve'] }, owner, 201);
  expect(await alerts('security.grant')).toHaveLength(1);
  await toggle(true);
  const privileged = (await (await call('record-access')).json()).roles.find((r: { name: string }) => r.name === 'Admin');
  const adminEmail = 'admin@example.test';
  const { temporaryPassword } = await (await call('members/invite', { roleId: privileged.id, name: 'Admin', email: adminEmail }, owner, 201)).json();
  const admin = (await call('auth/login', { email: adminEmail, password: temporaryPassword }, '')).headers.get('set-cookie')!.split(';')[0]!;
  await call(manage, retire, admin, 403);
  expect(await alerts('security.grant', admin)).toHaveLength(0);
  expect(await alerts('security.grant')).toHaveLength(2);
  const { apiKey, plainTextKey } = await (await call('api-keys', { name: 'Scope check', scopes: ['customers:read'] }, owner, 201)).json();
  const updateScopes = (scopes: string[]) => call('api-keys/' + apiKey.id, { scopes }, owner, 200, 'PATCH');
  await updateScopes(['customers:read', 'payments:approve']);
  await updateScopes(['customers:read']);
  expect(await alerts('security.grant')).toHaveLength(3);
  expect(JSON.stringify(await alerts('security.grant'))).not.toContain(plainTextKey);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.now() + 610000);
  put.mockRejectedValueOnce(new Error(next.secretAccessKey));
  await test(next, 502);
  expect(await alerts('security.rotation')).toHaveLength(2);
  const { events } = await (await call('security-audit/events?resource=s3')).json();
  expect(events.map((event: { after: { status: string } }) => event.after.status)).toEqual(
    expect.arrayContaining(['rejected', 'restored', 'retired', 'updated']),
  );
  await call('logs/activity');
  expect(objects.size).toBe(0);
}
it('protects S3 rotation, verifies rollback and deduplicates owner alerts', () => exercise(), 30000);
const url = process.env.ROTATION_TEST_DATABASE_URL;
it.skipIf(!url)(
  'serializes rotation and alerts in disposable PostgreSQL',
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

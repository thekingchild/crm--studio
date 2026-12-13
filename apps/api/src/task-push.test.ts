import { generateKeyPairSync, verify } from 'node:crypto';
import { createDb, type DbClient } from '@crm-studio/db';
import { expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { DrizzleAuthStore, MemoryAuthStore } from './services/auth-store.js';
import { sha256Hex } from './lib/crypto.js';

const path = 'auth/task-push';
const endpoint = 'https://fcm.googleapis.com/fcm/send/synthetic-1';
const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const success = { status: 201, bytes: Buffer.alloc(0), contentType: '' };

async function fixture(db?: DbClient, disabled = false) {
  const env = loadEnv({
    NODE_ENV: 'test',
    APP_URL: 'https://crm.example.test',
    VAPID_PRIVATE_KEY: disabled ? undefined : pair.privateKey.export({ format: 'jwk' }).d,
  });
  const pushRequest = vi.fn(async () => success);
  const authStore = db ? new DrizzleAuthStore(db) : new MemoryAuthStore();
  const app = createApp({ env, db, authStore, pushRequest });
  let owner = '';
  const call = (url: string, body?: unknown, cookie = owner, method = body ? 'POST' : 'GET') =>
    app.request('/api/v1/' + url, { method, headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const cookie = (res: Response) => res.headers.get('set-cookie')!.split(';')[0]!;
  async function send(url: string, body?: unknown, auth = owner, method?: string) {
    const res = await call(url, body, auth, method);
    expect(res.ok, url + ' ' + res.status).toBe(true);
    expect(res.headers.get('cache-control')).toContain('no-store');
    return res.json();
  }
  owner = cookie(
    await call('auth/setup', {
      adminName: 'Owner',
      adminEmail: 'owner@example.test',
      workspaceName: 'Private studio',
      password: 'StrongPassword1!',
      timezone: 'UTC',
      defaultCurrency: 'NGN',
    }),
  );
  const { role } = await send('roles', { name: 'Task reader', permissions: ['tasks:read'] });
  const email = 'reader@example.test';
  const { temporaryPassword: password } = await send('members/invite', { name: 'Reader', email, roleId: role.id });
  const login = async () => cookie(await call('auth/login', { email, password }, ''));
  const reader = await login();
  const { user } = await send('auth/me', undefined, reader);
  const read = (auth = reader) => send(path, undefined, auth);
  const { sessionId } = await read();
  const body = { sessionId, endpoint };
  const enable = () => send(path, body, reader, 'PUT');
  const { project } = await send('projects', { name: 'Team', key: 'PUB', isPrivate: false });
  const create = (projectId = project.id) => send('tasks', { projectId, title: 'Confidential work', assigneeId: user.id });
  return { app, authStore, pushRequest, call, send, login, reader, role, user, read, body, enable, create };
}

async function checkBinding(db?: DbClient) {
  const { read, enable, send, call, body, authStore, user, login, reader, create, pushRequest } = await fixture(db);
  expect(await read()).toMatchObject({ binding: null, endpointHash: null });
  await enable();
  const first = await read();
  expect(first.endpointHash).toBe(sha256Hex(endpoint));
  expect(JSON.stringify(await send('auth/profile', undefined, reader))).not.toContain(endpoint);
  const [stored] = await authStore.listUserSessions(user.id);
  expect(stored!.pushEndpointEnc).toMatch(/^aes256gcm:/);
  await enable();
  expect(await read()).toEqual(first);
  const second = await login();
  const other = await read(second);
  expect(other.binding).toBeNull();
  expect((await call(path, body, second, 'PUT')).status).toBe(409);
  expect((await call(path, { ...body, sessionId: other.sessionId }, second, 'PUT')).status).toBe(409);
  await create();
  await vi.waitFor(() => expect(pushRequest).toHaveBeenCalledTimes(1));
  const [url, options] = pushRequest.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe(endpoint);
  expect(options.body).toBeUndefined();
  const authorization = (options.headers as Record<string, string>).Authorization!;
  const token = authorization.split('t=')[1]!.split(',')[0]!;
  const [header, claims, signature] = token.split('.');
  expect(JSON.parse(Buffer.from(claims!, 'base64url').toString())).toMatchObject({ aud: 'https://fcm.googleapis.com', sub: 'https://crm.example.test' });
  expect(verify('sha256', Buffer.from(header + '.' + claims), { key: pair.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature!, 'base64url'))).toBe(
    true,
  );
  await send(path, undefined, reader, 'DELETE');
  expect((await read()).binding).toBeNull();
  await enable();
  expect((await read()).binding).not.toEqual(first.binding);
  expect(await authStore.setSessionPush(stored!, { pushEndpointHash: null, pushEndpointEnc: null })).toBe(false);
  await send('auth/sessions/' + body.sessionId, undefined, second, 'DELETE');
  expect((await call(path, undefined, reader)).status).toBe(401);
  await send(path, { ...body, sessionId: other.sessionId }, second, 'PUT');
  await send('auth/logout', {}, second);
  expect(await authStore.listUserSessions(user.id)).toEqual([]);
}
it('isolates encrypted subscriptions by session and signs an empty signal', () => checkBinding());
it.skipIf(!process.env.PUSH_TEST_DATABASE_URL)(
  'binds and revokes on a migrated disposable PostgreSQL database',
  async () => {
    const { db, queryClient } = createDb(process.env.PUSH_TEST_DATABASE_URL!);
    try {
      await checkBinding(db);
    } finally {
      await queryClient.end();
    }
  },
  30000,
);

it('denies unexpected providers, missing access, private projects and API keys', async () => {
  const { app, reader, send, call, read, body, role, enable, create, pushRequest } = await fixture();
  expect((await call(path, undefined, '')).status).toBe(401);
  for (const endpoint of [
    'https://127.0.0.1/',
    'https://fcm.googleapis.com:8443/fcm/send/x',
    'https://fcm.googleapis.com.evil.test/fcm/send/x',
    'https://a@fcm.googleapis.com/fcm/send/x',
    'http://fcm.googleapis.com/fcm/send/x',
  ]) {
    expect((await call(path, { ...body, endpoint }, reader, 'PUT')).status).toBe(400);
  }
  const { plainTextKey } = await send('api-keys', { name: 'Agent', scopes: ['tasks:read'], rateLimitPerMin: 30 });
  expect((await app.request('/api/v1/' + path, { headers: { authorization: 'Bearer ' + plainTextKey } })).status).toBe(403);
  await enable();
  const { project } = await send('projects', { name: 'Private', key: 'HID', isPrivate: true });
  await create(project.id);
  await send('roles/' + role.id, { permissions: ['reports:read'] }, undefined, 'PATCH');
  expect((await read()).allowed).toBe(false);
  expect((await call(path, body, reader, 'PUT')).status).toBe(403);
  await create();
  await send(path, undefined, reader, 'DELETE');
  expect(pushRequest).not.toHaveBeenCalled();
});

it('leaves push disabled without configuration and retires gone endpoints', async () => {
  const disabled = await fixture(undefined, true);
  expect((await disabled.read()).publicKey).toBeNull();
  expect((await disabled.call(path, disabled.body, disabled.reader, 'PUT')).status).toBe(503);
  const { enable, create, pushRequest, read } = await fixture();
  await enable();
  pushRequest.mockRejectedValueOnce(new Error('Offline'));
  await create();
  expect((await read()).binding).toBeTruthy();
  pushRequest.mockResolvedValueOnce({ ...success, status: 410 });
  await create();
  await vi.waitFor(async () => expect((await read()).binding).toBeNull());
});

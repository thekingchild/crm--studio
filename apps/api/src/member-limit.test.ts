import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createDb, runMigrations, type DbClient } from '@crm-studio/db';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { AuthService } from './services/auth-service.js';
import { DrizzleAuthStore, MemoryAuthStore } from './services/auth-store.js';

async function exercise(db?: DbClient) {
  const env = loadEnv({ NODE_ENV: 'test' });
  const authStore = db ? new DrizzleAuthStore(db) : new MemoryAuthStore();
  const app = createApp({ env, db, authStore });
  const password = 'Sample-A1-' + randomUUID();
  let owner = '';
  async function call(path: string, body?: unknown, method = body ? 'POST' : 'GET', cookie = owner, extra: Record<string, string> = {}) {
    return app.request('/api/v1/' + path, { method, headers: { cookie, 'content-type': 'application/json', ...extra }, body: JSON.stringify(body) });
  }
  const setup = await call('auth/setup', { workspaceName: 'Example', adminName: 'Owner', adminEmail: 'owner@example.test', password });
  expect(setup.status).toBe(201);
  owner = setup.headers.get('set-cookie')!.split(';')[0]!;
  const ws = (await setup.json()).workspace.id;
  const roles = await authStore.listRoles(ws);
  const roleId = roles.find(r => r.key === 'member')!.id;
  const staff = { roleId, name: 'Staff', email: 'staff@example.test', password };
  const limit = (value: unknown, cookie = owner) => call('members/limit', { limit: value }, 'PUT', cookie);
  const bootstrap = async (cookie = owner) => (await call('workspace/bootstrap', undefined, 'GET', cookie)).json();
  expect((await bootstrap()).memberLimit).toBeNull();
  for (const value of [-1, 1.5, '1', undefined, Number.MAX_SAFE_INTEGER + 1]) expect((await limit(value)).status).toBe(400);
  expect((await limit(0, '')).status).toBe(401);
  expect((await call('members/limit', { limit: 0 }, 'PUT', owner, { origin: 'https://other.example' })).status).toBe(403);
  const { plainTextKey } = await (await call('api-keys', { name: 'Manager key', scopes: ['members:manage'], rateLimitPerMin: 30 })).json();
  expect(plainTextKey).toBeTruthy();
  expect((await call('members/limit', { limit: 0 }, 'PUT', '', { 'x-api-key': plainTextKey })).status).toBe(403);
  expect((await limit(0)).status).toBe(200);
  expect((await (await call('members', staff)).json()).code).toBe('MEMBER_LIMIT_REACHED');
  expect((await limit(2)).status).toBe(200);
  const admin = { ...staff, roleId: roles.find(r => r.key === 'admin')!.id, email: 'manager@example.test' };
  expect((await call('members', admin)).status).toBe(201);
  const login = async (email: string, pw = password) =>
    (await call('auth/login', { email, password: pw }, 'POST', '')).headers.get('set-cookie')!.split(';')[0]!;
  const manager = await login(admin.email);
  expect((await bootstrap(manager)).memberLimit).toBe(2);
  expect((await limit(null, manager)).status).toBe(403);
  const invited = await (await call('members/invite', { roleId, name: staff.name, email: staff.email })).json();
  expect(invited.member.status).toBe('invited');
  const another = { ...staff, email: 'another@example.test' };
  expect((await call('members', another)).status).toBe(409);
  expect((await (await limit(1)).json()).code).toBe('MEMBER_LIMIT_TOO_LOW');
  const member = await login(staff.email, invited.temporaryPassword);
  expect(await bootstrap(member)).not.toHaveProperty('memberLimit');
  expect((await limit(9, member)).status).toBe(403);
  expect((await call('members/invite', another)).status).toBe(409);
  const auth = new AuthService(authStore, env.ENCRYPTION_KEY);
  await expect(auth.loginOrSignupWithGoogle({ sub: randomUUID(), name: 'Another', email: another.email }, { allowSignup: true })).rejects.toMatchObject({
    code: 'MEMBER_LIMIT_REACHED',
  });
  expect(await authStore.getUserByEmail(another.email)).toBeNull();
  const path = 'members/' + invited.member.id;
  expect((await call(path, { status: 'deactivated' }, 'PATCH')).status).toBe(200);
  const attempts = await Promise.all(['a', 'b', 'c'].map(key => call('members', { ...staff, email: key + '@example.test' })));
  expect(attempts.map(r => r.status).sort()).toEqual([201, 409, 409]);
  expect((await call(path, { status: 'active' }, 'PATCH')).status).toBe(409);
  const winner = await attempts.find(r => r.ok)!.json();
  expect((await call('members/' + winner.member.id, undefined, 'DELETE')).status).toBe(200);
  expect((await call(path, { status: 'active' }, 'PATCH')).status).toBe(200);
  expect((await limit(null)).status).toBe(200);
  expect((await call('members', another)).status).toBe(201);
}

it('reserves invitations, restricts limit changes to owners and enforces the last place', () => exercise(), 30000);
it.skipIf(!process.env.INS01_POSTGRES)(
  'serializes team changes on disposable PostgreSQL',
  async () => {
    const url = process.env.INS01_POSTGRES + '/member_limit_test';
    const { db, queryClient } = createDb(url);
    try {
      await runMigrations(url);
      await exercise(db);
    } finally {
      await queryClient.end();
    }
  },
  90000,
);

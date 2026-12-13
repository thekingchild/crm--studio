import { randomUUID } from 'node:crypto';
import { afterEach, it, expect, vi } from 'vitest';
import { createDb, runMigrations, type DbClient } from '@crm-studio/db';
import type { AuthSessionPayload, SignInDirectory, SignInDraft, SignInPreview } from '@crm-studio/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { generateTotpCode } from './lib/crypto.js';
import { inspectConnection, signProof, allowedNetwork } from './services/sign-in.js';
import { recoverOwner } from './recover-owner.js';

const route = 'auth/sign-in-policy';
const password = 'SignInTest1!';
const key = 'synthetic-encryption-key-for-policies';
const ip = '192.0.2.8';
const other = '198.51.100.6';
const cookie = (r: Response) => r.headers.get('set-cookie')!.split(';')[0]!;
afterEach(() => vi.useRealTimers());

async function fixture(db?: DbClient) {
  const email = 'staff@example.test';
  const env = loadEnv({ NODE_ENV: 'test', ENCRYPTION_KEY: key, STAFF_TRUSTED_PROXIES: '10.0.0.8/32' });
  const app = createApp({
    env,
    db,
    googleIdTokenVerifier: async () => ({ email, sub: 'staff', name: 'Staff', emailVerified: true, givenName: 'Staff', familyName: 'Test' }),
  });
  let owner = '';
  const request = async (path: string, body?: unknown, token = owner, status = 200, method = body ? 'POST' : 'GET', address = ip, peer = '10.0.0.8') => {
    const response = await app.request(
      '/api/v1/' + path,
      { method, headers: { cookie: token, 'content-type': 'application/json', 'x-real-ip': address }, body: JSON.stringify(body) },
      { incoming: { socket: { remoteAddress: peer } } },
    );
    expect(response.status, path + ' ' + (response.ok ? '' : await response.clone().text())).toBe(status);
    return response;
  };
  owner = cookie(
    await request(
      'auth/setup',
      { workspaceName: 'Staff access', adminEmail: 'owner@example.test', adminName: 'Owner', password, timezone: 'UTC', defaultCurrency: 'NGN' },
      '',
      201,
    ),
  );
  const session = (await (await request('auth/me')).json()) as AuthSessionPayload;
  const ws = session.workspace.id;
  const ownerId = session.user.id;
  const roleId = ((await (await request(route)).json()) as SignInDirectory).roles.find(r => r.id !== session.user.role.id)!.id;
  const { member, temporaryPassword } = (await (await request('members/invite', { name: 'Member', email, roleId }, owner, 201)).json()) as {
    member: { id: string };
    temporaryPassword: string;
  };
  const login = { email, password: temporaryPassword };
  const staff = cookie(await request('auth/login', login, ''));
  const proof = async (revision: number) => (db ? recoverOwner(db, key, ws, ownerId, 'rehearse') : signProof(key, 'rehearsal', [ws, ownerId, revision]));
  const preview = async (draft: SignInDraft) => (await (await request(route + '/preview', draft)).json()) as SignInPreview;
  const apply = async (draft: SignInDraft) => {
    const { ticket } = await preview(draft);
    return request(route, { draft, ticket, rehearsal: await proof(draft.revision), confirmedAddress: ip }, owner, 200, 'PUT');
  };
  const enroll = async (token: string) => {
    const { secret } = (await (await request('auth/2fa/setup', {}, token)).json()) as { secret: string };
    await request('auth/2fa/confirm', { code: generateTotpCode(secret) }, token);
    return secret;
  };
  return { request, owner, staff, roleId, ownerId, ws, member, login, session, preview, proof, apply, enroll };
}

it('verifies the immediate peer, rejects ambiguous forwarding and supports IPv6', () => {
  expect(inspectConnection(other, ip, true, '10.0.0.0/8').address).toBeNull();
  expect(inspectConnection('10.0.0.8', ip, true, 'invalid').address).toBeNull();
  expect(inspectConnection('10.0.0.8', undefined, true, '10.0.0.8/32').address).toBeNull();
  expect(inspectConnection('10.0.0.8', ip, true).address).toBeNull();
  expect(inspectConnection('::ffff:192.0.2.8', undefined, false).address).toBe(ip);
  expect(
    allowedNetwork({ networks: ['2001:db8::/32'], source: 'direct', revision: 1, deadlines: {} }, inspectConnection('2001:db8::1', undefined, false)),
  ).toBe(true);
});

it('requires a fresh owner preview, checks network lockout and isolates the client portal', async () => {
  const { request, owner, staff, session, preview, proof, apply } = await fixture();
  const draft = { revision: 0, roleIds: [], graceDays: 0, networks: ['192.0.2.0/24'] };
  await request(route, undefined, staff, 403);
  await request(route + '/preview', { ...draft, roleIds: [randomUUID()] }, owner, 400);
  await request(route + '/preview', { ...draft, networks: ['bad'] }, owner, 400);
  expect((await preview({ ...draft, roleIds: [session.user.role.id] })).problems).toHaveLength(1);
  const blocked = { ...draft, networks: ['198.51.100.0/24'] };
  const invalid = await preview(blocked);
  expect(invalid.problems).toHaveLength(1);
  await request(route, { ticket: invalid.ticket, draft: blocked }, owner, 400, 'PUT');
  const { ticket } = await preview(draft);
  await request(route, { ticket, draft: { ...draft, networks: [] } }, owner, 409, 'PUT');
  await request(route, { ticket, draft, confirmedAddress: other }, owner, 400, 'PUT');
  await request(route, { ticket, draft, confirmedAddress: ip }, owner, 403, 'PUT');
  const stale = signProof(key, 'rehearsal', [session.workspace.id, session.user.id, 0], Date.now() - 901000);
  await request(route, { ticket, draft, confirmedAddress: ip, rehearsal: stale }, owner, 403, 'PUT');
  const { customer } = (await (await request('customers', { companyName: 'Portal', currency: 'NGN' }, owner, 201)).json()) as { customer: { id: string } };
  const portal = { email: 'client@example.test', password: 'ClientPassword1!' };
  const { contact } = (await (
    await request('customers/' + customer.id + '/contacts', { firstName: 'Client', lastName: 'Example', email: portal.email }, owner, 201)
  ).json()) as { contact: { id: string } };
  await request('contacts/' + contact.id + '/portal', { portalEnabled: true, password: portal.password, permissions: { invoices: true } }, owner, 200, 'PUT');
  await apply(draft);
  await request(route, { ticket, draft, confirmedAddress: ip, rehearsal: await proof(0) }, owner, 409, 'PUT');
  await request('auth/me', undefined, staff, 401, 'GET', other);
  await request('auth/me', undefined, staff, 401);
  await request('auth/login', { email: 'owner@example.test', password }, '', 403, 'POST', ip, other);
  const client = cookie(await request('portal/auth/login', portal, owner, 200, 'POST', other));
  await request('portal/auth/me', undefined, client, 200, 'GET', other);
  await request('auth/me', undefined, client, 401);
  await request('auth/me');
});

async function verifyEnforcement(db?: DbClient) {
  const { request, staff, member, login, owner, ws, ownerId, roleId, preview, apply, enroll } = await fixture(db);
  await request('security/settings', { googleAuth: { enabled: true, clientId: 'fixture-client', allowStaffLogin: true } }, owner, 200, 'PUT');
  const draft = { revision: 0, roleIds: [roleId], graceDays: 1, networks: [] };
  const before = await preview(draft);
  await request(route, { draft, ticket: before.ticket }, owner, 403, 'PUT');
  expect(await preview(draft)).toMatchObject({ affected: 1, unenrolled: 1, blocked: 0 });
  await apply(draft);
  const state = (await (await request('auth/me', undefined, staff)).json()) as AuthSessionPayload;
  expect(state.signIn?.enrollmentRequired).toBe(false);
  const until = Date.parse(state.signIn!.deadline);
  await request('workspace/bootstrap', undefined, staff);
  const stream = await request('events/stream', undefined, staff);
  const reader = stream.body!.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toContain('event: connected');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(until + 1000);
  await request('customers', { companyName: 'Restricted event', currency: 'NGN' }, owner, 201);
  expect((await reader.read()).done).toBe(true);
  await request('workspace/bootstrap', undefined, staff, 403);
  await request('auth/profile', undefined, staff, 403);
  expect((await preview({ ...draft, revision: 1, graceDays: 30 })).blocked).toBe(1);
  const pending = cookie(await request('auth/login', login, ''));
  const google = cookie(await request('auth/google/token', { idToken: 'verified-fixture' }, ''));
  await request('workspace/bootstrap', undefined, google, 403);
  const secret = await enroll(pending);
  await request('auth/me', undefined, staff, 401);
  await request('auth/me', undefined, google, 401);
  await request('workspace/bootstrap', undefined, pending);
  await request('auth/2fa/disable', { password: login.password }, pending, 403);
  await request('auth/2fa/setup', { password: login.password }, pending, 403);
  await request('auth/login', login, '', 401);
  await request('auth/google/token', { idToken: 'verified-fixture' }, '', 202);
  await request(route + '/reset/' + member.id, { password: 'incorrect' }, owner, 403);
  await request(route + '/reset/' + member.id, { password }, owner);
  await request('auth/me', undefined, pending, 401);
  const reset = cookie(await request('auth/login', login, ''));
  await request('workspace/bootstrap', undefined, reset, 403);
  const audit = await (await request('security-audit/events?resource=factor_recovery')).text();
  expect(audit).toContain(member.id);
  expect(audit).not.toContain(secret);
  expect(audit).not.toContain(password);
  if (db) {
    await expect(recoverOwner(db, key, ws, member.id, 'recover')).rejects.toThrow(/active owner/);
    await enroll(owner);
    await apply({ ...draft, revision: 1, networks: ['192.0.2.0/24'] });
    await request('auth/login', { email: 'owner@example.test', password }, '', 403, 'POST', other);
    await recoverOwner(db, key, ws, ownerId, 'recover');
    await request('auth/me', undefined, owner, 401);
    const restored = cookie(await request('auth/login', { email: 'owner@example.test', password }, '', 200, 'POST', other));
    expect(await (await request(route, undefined, restored)).json()).toMatchObject({ policy: { networks: [], deadlines: {}, revision: 3 } });
    expect(await (await request('security-audit/events?resource=factor_recovery', undefined, restored)).text()).toContain(ownerId);
  }
}
it('rechecks sessions at grace expiry, covers Google and password logins and audits recovery', () => verifyEnforcement(), 30000);
const databaseUrl = process.env.SIGN_IN_TEST_DATABASE_URL;
it.skipIf(!databaseUrl)(
  'rehearses and executes audited owner recovery on disposable PostgreSQL',
  async () => {
    await runMigrations(databaseUrl!);
    const { db, queryClient } = createDb(databaseUrl!);
    try {
      await verifyEnforcement(db);
    } finally {
      await queryClient.end();
    }
  },
  60000,
);

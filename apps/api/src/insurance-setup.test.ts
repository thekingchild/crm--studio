import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import {
  createDb,
  runMigrations,
  DEFAULT_MIGRATIONS_FOLDER,
  type DbClient,
  accountingAccounts,
  brokerageRevisions,
  workspaces,
  users,
  roles,
  eq,
} from '@crm-studio/db';
import {
  newBrokerageDraft,
  eligibleBrokeragePermissions,
  type BrokerageSetup,
  type BrokerageGrant,
  type BrokerageState,
  type AuthSessionPayload,
} from '@crm-studio/shared';
import { it, expect, vi } from 'vitest';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { DrizzleAuthStore } from './services/auth-store.js';
import { AuthService } from './services/auth-service.js';
import { brokerageAccess, requireBrokerageAction } from './services/brokerage.js';

const setup = {
  workspaceName: 'Synthetic broker',
  defaultCurrency: 'NGN',
  timezone: 'UTC',
  adminName: 'Owner',
  adminEmail: 'owner@example.test',
  password: 'ExamplePass123!',
};
const path = 'brokerage/setup';
const cookie = (r: Response) => r.headers.get('set-cookie')!.split(';')[0]!;
const credentials = { email: setup.adminEmail, password: setup.password };
const grantId = '00000000-0000-4000-8000-000000000005';

async function exercise(dir: string, db?: DbClient, target?: DbClient) {
  const config = () => loadEnv({ NODE_ENV: 'test', STORAGE_LOCAL_DIR: dir, ENCRYPTION_KEY: randomUUID(), GOTENBERG_URL: process.env.INS01_GOTENBERG });
  const beforeRelease = vi.fn<() => Promise<void>>();
  const app = createApp({
    env: config(),
    db,
    pdfRenderer: async ({ html }) => {
      await beforeRelease();
      return Buffer.from(html);
    },
  });
  let owner = '';
  async function request(url: string, body?: unknown, token = owner, status = 200, method = body ? 'POST' : 'GET') {
    const res = await app.request('/api/v1/' + url, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(token.startsWith('crm_live_') ? { authorization: 'Bearer ' + token } : { cookie: token }),
        ...(url === path && body ? { 'idempotency-key': 'repeat-this-key' } : {}),
      },
      body: JSON.stringify(body),
    });
    expect(res.status, url + ' ' + (res.status !== status ? await res.clone().text() : '')).toBe(status);
    return res;
  }
  const session = db ? await request('auth/login', credentials) : await request('auth/setup', setup, '', 201);
  owner = cookie(session);
  const { workspace, user } = (await session.json()) as AuthSessionPayload;
  expect(workspace.brokerage).toMatchObject({ status: 'off', revision: 0 });
  expect(await (await request('auth/status', undefined, '')).text()).not.toContain('brokerage');
  const view = async (token = owner) => (await (await request(path, undefined, token)).json()) as BrokerageSetup;
  expect(await view()).not.toHaveProperty('draft');
  await request(path, undefined, '', 401);
  if (!db) {
    // Memory emits the pre-0055 archive shape when no revisions exist.
    const legacy = (await (await request('backups/run', { includeSecrets: false }, owner, 201)).json()) as { run: { id: string } };
    const bytes = Buffer.from(await (await request('backups/' + legacy.run.id + '/download')).arrayBuffer());
    expect(JSON.parse(gunzipSync(bytes).toString()).tables).not.toHaveProperty('brokerage_revisions');
    const fresh = createApp({ env: config() });
    const restore = await fresh.request('/api/v1/auth/setup/restore', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ archiveBase64: bytes.toString('base64') }),
    });
    expect(restore.status).toBe(201);
    const signedIn = await fresh.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(credentials),
    });
    expect(await signedIn.json()).toMatchObject({ workspace: { brokerage: { status: 'off', revision: 0 } } });
  }
  const directory = (await (await request('roles')).json()) as { roles: { id: string; key: string }[] };
  const roleId = directory.roles.find(r => r.key === 'admin')!.id;
  const email = 'manager@example.test';
  const { member, temporaryPassword } = (await (await request('members/invite', { email, name: 'Manager', roleId }, owner, 201)).json()) as {
    member: { id: string };
    temporaryPassword: string;
  };
  const login = { email, password: temporaryPassword };
  const manager = cookie(await request('auth/login', login, ''));
  const { plainTextKey } = (await (await request('api-keys', { name: 'No grants', scopes: ['customers:read'] }, owner, 201)).json()) as {
    plainTextKey: string;
  };
  const command = (action: string, revision: number) => ({ action, revision, requestId: randomUUID() });
  await request(path, undefined, manager, 403);
  await request(path, command('start', 0), manager, 403);
  await request(path, command('start', 0), plainTextKey, 403);
  const start = command('start', 0);
  await Promise.all([request(path, start), request(path, start)]);
  const first = await view();
  expect(first).toMatchObject({ status: 'setup', revision: 1, accounts: [], draft: newBrokerageDraft() });
  expect(first.history).toHaveLength(1);
  await request(path, { ...start, action: 'cancel' }, owner, 409);
  await request(path, command('cancel', 0), owner, 409);
  await request(path, command('activate', 1), owner, 409);
  await request(path, command('save', 1), owner, 400);
  await request(path, undefined, plainTextKey, 403);
  await request(path, undefined, manager, 403);
  await request('brokerage/preview.pdf?revision=1', undefined, manager, 403);
  await request('brokerage/receipts', {}, owner, 404);
  const draft = {
    ...newBrokerageDraft(),
    firm: 'Example Ltd',
    licence: 'TEST-LICENCE-SECRET',
    expiresOn: '2099-12-30',
    commissionBps: 500,
    vat: 'inclusive',
    vatBps: 750,
    clientBank: { name: 'Example Bank', last4: '4321' },
    officeBank: { name: 'Example Office', last4: '1234' },
  };
  const grant = { userId: member.id, roleId, permissions: ['manage', 'preview'] };
  const save = { ...command('save', 1), draft, grants: [grant] };
  await request(path, { ...save, draft: { ...draft, officeBank: draft.clientBank } }, owner, 400);
  let foreignUser = grantId,
    foreignAccount = grantId;
  if (db) {
    const [other] = await db.insert(workspaces).values({ name: 'Other', slug: 'other' }).returning();
    const [role] = await db.insert(roles).values({ workspaceId: other!.id, key: 'member', name: 'Member' }).returning();
    const [person] = await db
      .insert(users)
      .values({ workspaceId: other!.id, roleId: role!.id, name: 'Other', email: 'other@example.test', passwordHash: 'unused' })
      .returning();
    foreignUser = person!.id;
    const [bank] = await db
      .insert(accountingAccounts)
      .values({ workspaceId: other!.id, name: 'Other', systemKey: 'bank', number: '1200', accountClass: 'asset' })
      .returning();
    foreignAccount = bank!.id;
  }
  await request(path, { ...save, grants: [{ ...grant, userId: foreignUser }] }, owner, 400);
  await request(path, { ...save, draft: { ...draft, officeAccountId: foreignAccount } }, owner, 400);
  await request(path, save);
  await request(path, save);
  expect(await view()).toMatchObject({ revision: 2, sample: { income: 4_651_163, payable: 95_000_000 }, grants: [grant] });
  const delegated = await view(manager);
  expect(delegated.draft).toMatchObject(draft);
  expect(delegated.grants).toBeUndefined();
  expect(delegated.history).toBeUndefined();
  await request(path, command('cancel', 2), manager, 403);
  await request(path, { ...save, ...command('save', 2) }, manager, 403);
  const edit = { ...command('save', 2), draft: { ...draft, firm: 'Example updated' } };
  await request(path, edit, manager);
  const me = (await (await request('auth/me', undefined, manager)).json()) as AuthSessionPayload;
  expect(me.workspace.brokerage).toEqual({ status: 'setup', revision: 3, permissions: ['manage', 'preview'] });
  expect(JSON.stringify(me)).not.toContain(draft.licence);
  const pdf = 'brokerage/preview.pdf?revision=3';
  const preview = await request(pdf, undefined, manager);
  expect(preview.headers.get('cache-control')).toContain('no-store');
  expect(await preview.text()).toContain('Synthetic preview');
  await request('brokerage/preview.pdf?revision=2', undefined, manager, 409);
  const { customer } = (await (await request('customers', { companyName: 'Test Insured' }, owner, 201)).json()) as { customer: { id: string } };
  const { contact } = (await (
    await request('customers/' + customer.id + '/contacts', { firstName: 'Reader', email: 'reader@example.test' }, owner, 201)
  ).json()) as { contact: { id: string; email: string } };
  await request(
    'contacts/' + contact.id + '/portal',
    { portalEnabled: true, password: setup.password, permissions: { invoices: true, documents: true } },
    owner,
    200,
    'PUT',
  );
  const portal = cookie(await request('portal/auth/login', { email: contact.email, password: setup.password }, ''));
  await request(path, undefined, portal, 401);
  await request(pdf, undefined, portal, 401);
  const migrationPassphrase = randomUUID();
  const { run } = (await (await request('backups/run', { includeSecrets: true, migrationPassphrase }, owner, 201)).json()) as { run: { id: string } };
  const bytes = Buffer.from(await (await request('backups/' + run.id + '/download')).arrayBuffer());
  const raw = gunzipSync(bytes).toString();
  expect(raw).not.toContain(draft.licence);
  const { tables } = JSON.parse(raw);
  expect(tables.brokerage_revisions).toHaveLength(3);
  const stripped = (await (await request('backups/run', { includeSecrets: false }, owner, 201)).json()) as { run: { id: string } };
  const strippedArchive = gunzipSync(Buffer.from(await (await request('backups/' + stripped.run.id + '/download')).arrayBuffer()));
  const strippedRows = JSON.parse(strippedArchive.toString()).tables.brokerage_revisions;
  expect(strippedRows.map((row: { snapshotEnc: string | null }) => row.snapshotEnc)).toEqual([null, null, null]);
  if (db) {
    for (const name of ['accounting_accounts', 'accounting_journals', 'invoices', 'payments', 'credit_notes', 'accounting_events'])
      expect(tables[name], name).toEqual([]);
    const rows = await db.select().from(brokerageRevisions).where(eq(brokerageRevisions.workspaceId, workspace.id));
    expect(JSON.stringify(rows)).not.toContain(draft.licence);
    const lostKey = createApp({ env: config(), db });
    const me = await lostKey.request('/api/v1/auth/me', { headers: { cookie: owner } });
    expect(me.status).toBe(200);
    expect(await me.json()).not.toHaveProperty('workspace.brokerage');
    expect((await lostKey.request('/api/v1/' + path, { headers: { cookie: owner } })).status).toBe(503);
  }
  const fresh = createApp({ env: config(), db: target });
  const restore = await fresh.request('/api/v1/auth/setup/restore', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ archiveBase64: bytes.toString('base64'), migrationPassphrase }),
  });
  expect(restore.status, await restore.clone().text()).toBe(201);
  const restored = cookie(
    await fresh.request('/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(login) }),
  );
  expect(await (await fresh.request('/api/v1/' + path, { headers: { cookie: restored } })).json()).toMatchObject({ revision: 3, draft: edit.draft });
  if (target) {
    const download = await fresh.request('/api/v1/' + pdf, { headers: { cookie: restored } });
    expect(download.status).toBe(200);
    const content = execFileSync('pdftotext', ['-', '-'], { input: Buffer.from(await download.arrayBuffer()), encoding: 'utf8' });
    expect(content).toContain('Synthetic preview');
    expect(content).not.toContain(draft.licence);
  }
  // A role change while the PDF is rendering must prevent delivery with the same cookie.
  beforeRelease.mockImplementationOnce(async () => {
    await request('members/' + member.id + '/role', { roleId: directory.roles.find(r => r.key === 'member')!.id }, owner, 200, 'PATCH');
  });
  await request(pdf, undefined, manager, 403);
  await request(path, edit, manager, 403);
  await request(path, undefined, manager, 403);
  expect((await view()).missing).toContain('stale');
  const change = { ...command('save', 3), draft, grants: [] };
  await request(path, change);
  const history = (await view()).history!;
  expect(history.map(x => x.revision)).toEqual([4, 3, 2, 1]);
  expect(history[0]).toMatchObject({ actorId: user.id, grants: [] });
  await request(path, command('cancel', 4));
  expect(await view()).toMatchObject({ status: 'off', revision: 5 });
  await request(pdf, undefined, owner, 403);
  await request(path, command('start', 5));
  expect(await view()).toMatchObject({ draft: newBrokerageDraft(), grants: [] });
  // Only the ordinary accounting workflow can initialise the ledger.
  const chart = async () => (await (await request('accounting/accounts')).json()) as { accounts: { id: string }[] };
  const before = await chart();
  const bank = (await view()).accounts![0]!;
  expect(before.accounts.some(a => a.id === bank.id)).toBe(true);
  const role = directory.roles.find(r => r.key === 'member')!;
  const reader = { userId: member.id, roleId: role.id, permissions: ['preview', 'audit'] };
  const mapped = { ...command('save', 6), draft: { ...draft, officeAccountId: bank.id }, grants: [reader] };
  await request(path, { ...mapped, grants: [{ ...reader, permissions: ['approve'] }] }, owner, 400);
  await request(path, mapped);
  expect((await view()).draft?.officeAccountId).toBe(bank.id);
  expect((await chart()).accounts).toEqual(before.accounts);
  const limited = await view(manager);
  expect(limited.sample).toBeDefined();
  expect(limited.draft).toBeUndefined();
  expect(limited.accounts).toBeUndefined();
  expect(limited.members).toBeUndefined();
  expect(limited.history!.every(h => !h.grants)).toBe(true);
  await request(path, { ...command('save', 7), draft }, manager, 403);
  await request(path, { ...command('save', 7), draft, grants: [] });
  await request(path, undefined, manager, 403);
  await request('brokerage/preview.pdf?revision=8', undefined, manager, 403);
}

it('INS02 gates and restores memory setup, drafts, role-bound access, downloads and cancellation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ins02-'));
  try {
    await exercise(dir);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}, 30000);

it('narrows explicit grants by lifecycle, CRM role and accounting permissions', () => {
  const actor = { id: 'broker', roleId: 'role', roleKey: 'member' };
  const permissions: BrokerageGrant['permissions'] = ['read', 'place', 'renew', 'notify', 'approve', 'settle', 'reconcile', 'audit', 'export'];
  const snapshot = { draft: newBrokerageDraft(), grants: [{ userId: actor.id, roleId: actor.roleId, permissions }] };
  const evaluate = (status: BrokerageState, rights = ['customers:read', 'accounting:read', 'accounting:post', 'accounting:reconcile']) =>
    brokerageAccess({ ...actor, eligible: eligibleBrokeragePermissions(actor.roleKey, rights) }, { revision: 3, status }, snapshot).permissions;
  expect(evaluate('off')).toEqual([]);
  expect(evaluate('setup')).toEqual(['audit']);
  expect(evaluate('active')).toEqual(permissions);
  expect(evaluate('active', ['customers:read'])).toEqual(['read', 'place', 'renew', 'notify', 'audit', 'export']);
  expect(evaluate('active', ['accounting:read'])).toEqual(['approve', 'audit']);
  expect(evaluate('winding_down')).toEqual(['read', 'notify', 'approve', 'settle', 'reconcile', 'audit', 'export']);
  expect(evaluate('archived')).toEqual(['read', 'audit', 'export']);
});

it('requires a separate reviewer even with an explicit approval grant', () => {
  const scope = { status: 'active', revision: 1, permissions: ['approve'] } as const;
  const approve = (requesterId?: string) => requireBrokerageAction({ ...scope, permissions: ['approve'] }, 'approve', 'reviewer', requesterId);
  expect(() => approve()).toThrow();
  expect(() => approve('reviewer')).toThrow();
  expect(() => approve('requester')).not.toThrow();
});

const cluster = process.env.INS01_POSTGRES;
it.skipIf(!cluster)(
  'INS02 upgrades an existing workspace, verifies both stores agree and restores into a fresh PostgreSQL database',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ins02-upgrade-'));
    const url = cluster + '/ins02_setup';
    const fresh = cluster + '/ins02_restore';
    const source = createDb(url),
      target = createDb(fresh);
    try {
      const old = join(dir, 'migrations');
      await cp(DEFAULT_MIGRATIONS_FOLDER, old, { recursive: true });
      const journal = join(old, 'meta', '_journal.json');
      const parsed = JSON.parse(await readFile(journal, 'utf8'));
      parsed.entries = parsed.entries.filter((e: { idx: number }) => e.idx < 55);
      await writeFile(journal, JSON.stringify(parsed));
      await runMigrations(url, old);
      await new AuthService(new DrizzleAuthStore(source.db), randomUUID()).completeInitialSetup(setup);
      await runMigrations(url);
      await runMigrations(url);
      await runMigrations(fresh);
      await exercise(dir, source.db, target.db);
    } finally {
      await source.queryClient.end();
      await target.queryClient.end();
      await rm(dir, { force: true, recursive: true });
    }
  },
  90000,
);

import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { expect, it, vi, afterEach } from 'vitest';
import { clientRegistrations, contacts, createDb, eq, invoices, portalMagicLinks, portalSessions, workspaces, type DbClient } from '@crm-studio/db';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { DrizzleAuthStore } from './services/auth-store.js';
import { AuthService } from './services/auth-service.js';
import { BackupService } from './services/backup-service.js';
import { LocalStorageService } from './services/storage-service.js';
import { MemoryCampaignStore } from './services/campaign-store.js';

afterEach(() => vi.useRealTimers());
const cookie = (r: Response) => r.headers.get('set-cookie')!.split(';')[0]!;
async function verify(db?: DbClient) {
  const env = loadEnv({ NODE_ENV: 'test', ENCRYPTION_KEY: randomUUID() });
  const campaigns = new MemoryCampaignStore();
  const app = createApp({ env, db, campaignStore: db ? undefined : campaigns });
  let owner = '';
  const call = async (path: string, body?: unknown, token = owner, status = 200, method = body ? 'POST' : 'GET') => {
    const r = await app.request('/api/v1/' + path, {
      method,
      headers: { cookie: token, 'content-type': 'application/json', 'idempotency-key': randomUUID() },
      body: JSON.stringify(body),
    });
    expect(r.status, path + ' ' + (r.ok ? '' : await r.clone().text())).toBe(status);
    return r;
  };
  const password = 'StrongPassword1!';
  const setup = await call(
    'auth/setup',
    { workspaceName: 'Privacy', defaultCurrency: 'NGN', timezone: 'UTC', adminName: 'Owner', adminEmail: 'owner@example.test', password },
    '',
    201,
  );
  owner = cookie(setup);
  const { workspace } = await setup.json();
  const ws = workspace.id;
  const roles = (await (await call('record-access')).json()).roles;
  const invite = async (role: string) => {
    const email = role + '@example.test';
    const roleId = roles.find((r: { name: string }) => r.name.toLowerCase().startsWith(role)).id;
    const { temporaryPassword } = await (await call('members/invite', { email, name: role, roleId }, owner, 201)).json();
    return cookie(await call('auth/login', { email, password: temporaryPassword }, ''));
  };
  const admin = await invite('admin'),
    member = await invite('member');
  const privacy = async (body?: unknown, token = owner, status = 200) => call('privacy', body, token, status);
  const read = async () => (await privacy()).json();
  expect((await read()).requests).toEqual([]);
  await privacy(undefined, member, 403);
  await privacy(undefined, '', 401);
  const { plainTextKey } = await (
    await call('api-keys', { name: 'Privacy isolation', scopes: ['customers:read', 'customers:write', 'security:manage', 'invoices:read'] }, owner, 201)
  ).json();
  expect((await app.request('/api/v1/privacy', { headers: { authorization: 'Bearer ' + plainTextKey } })).status).toBe(403);
  const { customer } = await (await call('customers', { companyName: 'Private Company', notes: 'third-party note', currency: 'NGN' }, owner, 201)).json();
  const add = async (firstName: string) =>
    (await (await call('customers/' + customer.id + '/contacts', { firstName, email: firstName + '@example.test', portalEnabled: true }, owner, 201)).json())
      .contact;
  const person = await add('alex'),
    other = await add('unrelated');
  const contactId = person.id;
  const { invoice } = await (
    await call(
      'invoices',
      { customerId: customer.id, internalNotes: 'hidden-invoice-note', items: [{ name: 'Private invoice', quantity: 1, unit: 'day', unitPriceMinor: 1200 }] },
      owner,
      201,
    )
  ).json();
  let restore: undefined | (() => Promise<unknown>);
  if (db) {
    const store = new DrizzleAuthStore(db);
    const backup = new BackupService(
      db,
      store,
      new AuthService(store, env.ENCRYPTION_KEY),
      new LocalStorageService(await mkdtemp('/tmp/privacy-')),
      env.ENCRYPTION_KEY,
    );
    await db.insert(clientRegistrations).values({
      workspaceId: ws,
      customerId: customer.id,
      contactId,
      firstName: 'alex',
      email: person.email,
      status: 'approved',
      passwordHash: 'never-export',
      notes: 'unrelated',
    });
    const row = { workspaceId: ws, contactId, tokenHash: randomUUID(), expiresAt: new Date(Date.now() + 86400000) };
    await db.insert(portalMagicLinks).values(row);
    await db.insert(portalSessions).values({ ...row, customerId: customer.id });
    const migrationPassphrase = randomUUID();
    const run = await backup.createBackup(ws, { trigger: 'manual', includeSecrets: true, migrationPassphrase });
    const archive = await backup.getRunArchive(ws, run.id);
    restore = () => backup.restoreArchive(archive.bytes, { targetWorkspaceId: ws, migrationPassphrase });
  } else {
    await campaigns.replacePendingCampaignRecipients(ws, randomUUID(), [
      { contactId, customerId: customer.id, email: person.email, name: 'Alex', companyName: 'Private Company' },
    ]);
  }
  const preview = async (kind: string, token = admin) => (await privacy({ action: 'preview', contactId, kind }, token)).json();
  const submit = async (kind: string) => {
    const { ticket } = await preview(kind);
    return (await privacy({ action: 'submit', kind, contactId, identity: 'verified_channel', ticket }, admin)).json();
  };
  const review = async (id: string) => (await privacy({ action: 'review', id })).json();
  await privacy({ action: 'preview', kind: 'export', contactId: randomUUID() }, admin, 404);
  const expired = await preview('export');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.now() + 610000);
  await privacy({ action: 'submit', kind: 'export', contactId, identity: 'in_person', ticket: expired.ticket }, admin, 409);
  vi.useRealTimers();
  const first = await preview('erase');
  expect(first.invoices).toHaveLength(1);
  expect(first.registrations + first.recipients).toBe(1);
  expect((await (await call('customers/' + customer.id)).json()).contacts.find((c: { id: string }) => c.id === contactId).email).toBe(person.email);
  await privacy({ action: 'submit', kind: 'erase', contactId, ticket: first.ticket }, admin, 400);
  await privacy({ action: 'submit', kind: 'export', identity: 'verified_channel', contactId, ticket: first.ticket }, admin, 409);
  const hold = { action: 'hold', contactId, reason: 'dispute', revision: (await read()).revision };
  await privacy(hold, admin, 403);
  await privacy(hold);
  await privacy(hold, owner, 409);
  expect((await preview('erase')).held).toBe(true);
  await privacy({ action: 'submit', kind: 'erase', identity: 'verified_channel', contactId, ticket: (await preview('erase')).ticket }, admin, 409);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.now() + 2 * 86400000);
  const periods = { contacts: 1, registrations: 1 };
  const forecast = await (await privacy({ action: 'forecast', periods })).json();
  expect(forecast).toMatchObject({ contacts: 2, registrations: db ? 1 : 0, held: 1, due: [other.id] });
  expect((await read()).periods.contacts).toBeNull();
  await privacy({ action: 'policy', periods: { contacts: 2, registrations: 1 }, ticket: forecast.ticket }, owner, 409);
  await privacy({ action: 'policy', periods, ticket: forecast.ticket });
  expect((await (await call('logs/overview')).json()).privacy).toMatchObject({ due: 1, held: 1 });
  expect((await read()).due).toEqual([other.id]);
  vi.useRealTimers();
  const exportCase = await submit('export');
  await privacy({ action: 'review', id: exportCase.id }, admin, 403);
  const exportReview = await review(exportCase.id);
  const approve = { action: 'approve', id: exportCase.id, ticket: exportReview.ticket, confirmed: true };
  const file = await privacy(approve);
  expect(file.headers.get('cache-control')).toContain('no-store');
  const contents = await file.text();
  expect(contents).toContain(person.email);
  expect(contents).not.toMatch(/unrelated|Private Company|third-party|never-export|hidden-invoice|tokenHash|staff|password|owner@/i);
  await privacy(approve, owner, 409);
  await privacy({ ...hold, reason: null, revision: (await read()).revision });
  const stale = await submit('erase');
  await call('contacts/' + contactId, { title: 'Changed' }, owner, 200, 'PATCH');
  await privacy({ action: 'review', id: stale.id }, owner, 409);
  await privacy({ action: 'reject', id: stale.id });
  const stopped = await submit('erase');
  const stoppedPreview = await review(stopped.id);
  await privacy({ ...hold, revision: (await read()).revision });
  await privacy({ action: 'approve', id: stopped.id, ticket: stoppedPreview.ticket, confirmed: true }, owner, 409);
  await privacy({ ...hold, reason: null, revision: (await read()).revision });
  const eraseCase = await submit('erase');
  const eraseReview = await review(eraseCase.id);
  const execute = { action: 'approve', id: eraseCase.id, confirmed: true, ticket: eraseReview.ticket };
  const results = await Promise.all(
    [0, 1].map(() =>
      app.request('/api/v1/privacy', { method: 'POST', headers: { cookie: owner, 'content-type': 'application/json' }, body: JSON.stringify(execute) }),
    ),
  );
  expect(results.map(r => r.status).sort()).toEqual([200, 409]);
  const detail = await (await call('customers/' + customer.id)).json();
  expect(detail.contacts.find((c: { id: string }) => c.id === contactId)).toMatchObject({ firstName: 'Erased', portalEnabled: false, emailOptIn: false });
  expect(JSON.stringify(detail.contacts)).not.toContain(person.email);
  expect(JSON.stringify(detail.contacts)).toContain(other.email);
  expect(await (await call('invoices/' + invoice.id)).text()).toContain('hidden-invoice-note');
  const events = await (await call('security-audit/events?resource=privacy')).text();
  expect(events).toContain('privacy');
  expect(events).not.toContain(person.email);
  if (!db) {
    const recipient = campaigns.privacyRecipients(ws, contactId)[0]!;
    expect(recipient.status).toBe('skipped');
    expect(recipient.email).not.toBe(person.email);
  }
  if (db && restore) {
    expect(await db.select().from(portalSessions)).toHaveLength(0);
    expect(await db.select().from(portalMagicLinks)).toHaveLength(0);
    await privacy({ ...hold, contactId: other.id, revision: (await read()).revision });
    await restore();
    const [restoredWorkspace] = await db.select().from(workspaces).where(eq(workspaces.id, ws));
    expect(restoredWorkspace?.settingsJson.privacy).toMatchObject({
      holds: [{ contactId: other.id, reason: 'dispute' }],
      periods: { contacts: 1, registrations: 1 },
    });
    expect((await db.select().from(invoices).where(eq(invoices.id, invoice.id)))[0]?.internalNotes).toBe('hidden-invoice-note');
    const restored = await db.select().from(contacts).where(eq(contacts.id, contactId));
    expect(restored[0]).toMatchObject({ firstName: 'Erased', portalEnabled: false });
    expect(JSON.stringify(await db.select().from(clientRegistrations))).not.toMatch(/alex@|never-export|unrelated/);
    expect((await db.select().from(contacts).where(eq(contacts.id, other.id)))[0]?.email).toBe(other.email);
  }
}
it('previews, holds and independently reviews a contact export and erasure', () => verify(), 30000);
const url = process.env.PRIVACY_TEST_DATABASE_URL;
it.skipIf(!url)(
  'keeps erasures through a same-workspace PostgreSQL restore',
  async () => {
    const { db, queryClient } = createDb(url!);
    try {
      await verify(db);
    } finally {
      await queryClient.end();
    }
  },
  60000,
);

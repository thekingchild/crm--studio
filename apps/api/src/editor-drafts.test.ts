import { randomUUID, createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { mkdtemp } from 'node:fs/promises';
import { DrizzleAuthStore } from './services/auth-store.js';
import { AuthService } from './services/auth-service.js';
import { BackupService } from './services/backup-service.js';
import { LocalStorageService } from './services/storage-service.js';
import { DrizzleEditorDraftStore, MemoryEditorDraftStore } from './services/editor-drafts.js';
import { expect, it } from 'vitest';
import { createDb, editorDrafts, runMigrations, type DbClient } from '@crm-studio/db';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';

async function exercise(db?: DbClient) {
  const env = loadEnv({ NODE_ENV: 'test', ENCRYPTION_KEY: 'ux03-editor-recovery-test-only-key' });
  let app = createApp({ env, db });
  const setup = await app.request('/api/v1/auth/setup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      workspaceName: 'Drafts',
      timezone: 'UTC',
      defaultCurrency: 'NGN',
      adminName: 'Editor',
      adminEmail: 'editor@example.test',
      password: 'StrongPassword1!',
    }),
  });
  const { workspace, user } = await setup.json();
  const cookie = setup.headers.get('set-cookie')!.split(';')[0]!;
  const call = (method = 'GET', body?: unknown, path = 'proposal/new', token = cookie) =>
    app.request('/api/v1/editor-drafts/' + path, { method, headers: { cookie: token, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = { kind: 'proposal', version: 1, customerId: '', title: '', issueDate: '', expiryDate: '', currency: 'NGN', templateId: null, blocks: [] };
  const initial = { revision: null, data };
  expect(await (await call()).json()).toEqual({ draft: null });
  expect((await call('PUT', initial, undefined, 'crm_studio_session=expired')).status).toBe(401);
  expect((await call('PUT', initial, 'provider/new')).status).toBe(400);
  expect((await call('PUT', { ...initial, data: { ...data, apiKey: 'private' } })).status).toBe(400);
  expect((await call('PUT', { ...initial, data: { ...data, title: 'API key: test-only' } })).status).toBe(400);
  expect((await call('PUT', { ...initial, data: { ...data, version: 2 } })).status).toBe(400);
  expect((await call('PUT', initial, 'invoice/new')).status).toBe(400);
  const invoice = {
    kind: 'invoice',
    version: 1,
    customerId: '',
    projectId: '',
    currency: 'NGN',
    issueDate: '',
    dueDate: '',
    templateKey: 'studio_minimal',
    allowedPaymentMethods: [],
    items: [],
    discountType: 'none',
    discountInput: '',
    discountTiming: 'before_tax',
    adjustmentMajor: '-',
    selectedTimeIds: [],
    selectedExpenseIds: [],
    notes: 'Unfinished',
  };
  expect((await call('PUT', { revision: null, data: invoice }, 'invoice/new')).status).toBe(200);
  expect((await (await call('GET', undefined, 'invoice/new')).json()).draft.data).toEqual(invoice);
  expect((await (await app.request('/api/v1/invoices', { headers: { cookie } })).json()).invoices).toHaveLength(0);
  expect((await app.request('/api/v1/editor-drafts/invoice/new', { headers: { cookie, 'x-editor-owner': 'another:session' } })).status).toBe(403);
  const writes = await Promise.all([call('PUT', initial), call('PUT', initial)]);
  expect(writes.map(r => r.status).sort()).toEqual([200, 409]);
  const { draft: first } = await (await call()).json();
  expect(first.data).toEqual(data);
  const edit = (title: string) => call('PUT', { revision: first.revision, data: { ...data, title } });
  expect((await Promise.all([edit('Left'), edit('Right')])).map(r => r.status).sort()).toEqual([200, 409]);
  if (db) app = createApp({ env, db });
  const { draft: latest } = await (await call()).json();
  expect(['Left', 'Right']).toContain(latest.data.title);
  expect((await call('PUT', { revision: latest.revision, data: { ...data, blocks: [{ type: 'bad' }] } })).status).toBe(400);
  expect((await call('DELETE', { revision: first.revision })).status).toBe(409);
  expect((await (await call()).json()).draft).toEqual(latest);
  if (db) {
    const store = new DrizzleAuthStore(db);
    const backup = new BackupService(
      db,
      store,
      new AuthService(store, env.ENCRYPTION_KEY),
      new LocalStorageService(await mkdtemp('/tmp/ux03-')),
      env.ENCRYPTION_KEY,
    );
    const migrationPassphrase = randomUUID();
    const run = await backup.createBackup(workspace.id, { trigger: 'manual', includeSecrets: true, migrationPassphrase });
    const { bytes } = await backup.getRunArchive(workspace.id, run.id);
    const archive = JSON.parse(gunzipSync(bytes).toString('utf8'));
    expect(archive.tables.editor_drafts).toHaveLength(2);
    // Reproduce an earlier archive without the optional table.
    delete archive.tables.editor_drafts;
    delete archive.manifest.checksumSha256;
    archive.manifest.checksumSha256 = createHash('sha256')
      .update(JSON.stringify({ manifest: archive.manifest, tables: archive.tables, files: archive.files }))
      .digest('hex');
    const opts = { targetWorkspaceId: workspace.id, migrationPassphrase };
    await backup.restoreArchive(Buffer.from(JSON.stringify(archive)), opts);
    expect(await db.select().from(editorDrafts)).toHaveLength(0);
    await backup.restoreArchive(bytes, opts);
    const drafts = new DrizzleEditorDraftStore(db);
    const key = { workspaceId: workspace.id, userId: user.id, editor: 'proposal', target: 'new' };
    expect(await drafts.read(key)).toEqual(latest);
    await drafts.purge(new Date(Date.now() + 8 * 86400000));
    expect(await db.select().from(editorDrafts)).toHaveLength(0);
    return;
  }
  expect((await call('DELETE', { revision: latest.revision })).status).toBe(200);
  expect((await edit('stale')).status).toBe(409);
  expect(await (await call()).json()).toEqual({ draft: null });
  expect((await (await app.request('/api/v1/proposals', { headers: { cookie } })).json()).proposals).toHaveLength(0);
  const writeRecord = async (path: string, body: unknown, method = 'POST') => {
    const response = await app.request('/api/v1/' + path, { method, headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    expect(response.ok, await response.clone().text()).toBe(true);
    return response.json();
  };
  const { customer } = await writeRecord('customers', { companyName: 'Example' });
  const { proposal } = await writeRecord('proposals', { customerId: customer.id, title: 'Original', blocks: [{ type: 'cover', id: 'block' }] });
  const target = 'proposal/' + proposal.id;
  const current = { ...data, title: 'Interrupted', sourceUpdatedAt: proposal.updatedAt, customerId: customer.id };
  const saved = await call('PUT', { revision: null, data: current }, target);
  expect(saved.status).toBe(200);
  const { draft } = await saved.json();
  const { proposal: newer } = await writeRecord('proposals/' + proposal.id, { title: 'Revised' }, 'PATCH');
  expect(newer.updatedAt).not.toBe(proposal.updatedAt);
  expect((await call('PUT', { revision: draft.revision, data: current }, target)).status).toBe(409);
  expect(await (await call('GET', undefined, target)).json()).toMatchObject({ source: newer.updatedAt, draft: { data: current } });
  expect((await (await app.request('/api/v1/proposals/' + proposal.id, { headers: { cookie } })).json()).proposal.title).toBe('Revised');
}
it('isolates interrupted work, including invalid form input, from proposal writes and stale tabs', () => exercise());
const url = process.env.EDITOR_TEST_DATABASE_URL;
it.skipIf(!url)(
  'serializes competing editor revisions in PostgreSQL',
  async () => {
    await runMigrations(url!);
    const { db, queryClient } = createDb(url!);
    try {
      await exercise(db);
    } finally {
      await queryClient.end();
    }
  },
  60000,
);

it('scopes copies by member, workspace and target and expires them after seven days', async () => {
  const store = new MemoryEditorDraftStore();
  const key = { workspaceId: randomUUID(), userId: randomUUID(), editor: 'email', target: 'ticket-' + randomUUID() };
  const data = { kind: 'email', body: 'Only me', version: 1, recipient: 'me@example.test', later: false, when: '' } as const;
  const saved = await store.save(key, null, data);
  for (const field of ['workspaceId', 'userId', 'target']) {
    const other = { ...key, [field]: randomUUID() };
    expect(await store.read(other)).toBeNull();
    expect(await store.discard(other, saved!.revision)).toBe(false);
  }
  expect(Date.parse(saved!.expiresAt) - Date.parse(saved!.updatedAt)).toBe(7 * 86400000);
  await store.purge(new Date(saved!.expiresAt));
  expect(await store.read(key)).toBeNull();
  expect(await store.save(key, saved!.revision, data)).toBeNull();
});

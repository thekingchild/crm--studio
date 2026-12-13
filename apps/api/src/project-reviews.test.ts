import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { expect, it, onTestFinished } from 'vitest';
import { createDb, type DbClient } from '@crm-studio/db';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { DrizzleAuthStore } from './services/auth-store.js';
import { AuthService } from './services/auth-service.js';
import { BackupService } from './services/backup-service.js';
import { LocalStorageService } from './services/storage-service.js';

async function verify(db?: DbClient) {
  const dir = await mkdtemp('/tmp/por04-');
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const env = loadEnv({ NODE_ENV: 'test', STORAGE_LOCAL_DIR: dir, ENCRYPTION_KEY: randomUUID() });
  const app = createApp({ env, db });
  const cookie = (r: Response) => r.headers.get('set-cookie')!.split(';')[0]!;
  let staff = '';
  const request = async (path: string, body?: unknown, token = staff, method = body ? 'POST' : 'GET') => {
    const headers = new Headers({ cookie: token });
    if (!(body instanceof FormData)) headers.set('content-type', 'application/json');
    return app.request('/api/v1/' + path, { method, headers, body: body instanceof FormData ? body : JSON.stringify(body) });
  };
  const call = async (path: string, body?: unknown, token = staff, status = 200, method?: string) => {
    const r = await request(path, body, token, method);
    expect(r.status, path + ' ' + (r.ok ? '' : await r.clone().text())).toBe(status);
    return r;
  };
  const password = 'ExamplePassword1!';
  const setup = await call(
    'auth/setup',
    { workspaceName: 'Review', defaultCurrency: 'NGN', timezone: 'UTC', adminName: 'Owner', adminEmail: 'owner@example.test', password },
    '',
    201,
  );
  staff = cookie(setup);
  const { workspace } = await setup.json();
  const create = async (path: string, body: unknown) => (await call(path, body, staff, 201)).json();
  const { customer } = await create('customers', { companyName: 'Design' });
  const { project } = await create('projects', { name: 'Product launch', key: 'LAUNCH', customerId: customer.id });
  const root = 'projects/' + project.id;
  const reviews = root + '/reviews',
    portal = 'portal/' + reviews;
  await call(reviews);
  const { plainTextKey } = await create('api-keys', { name: 'Project read', scopes: ['projects:read'] });
  expect((await app.request('/api/v1/' + reviews, { headers: { 'x-api-key': plainTextKey } })).status).toBe(403);
  const { milestone } = await create(root + '/milestones', { name: 'Design sign-off' });
  const grant = (id: string, body: unknown) => call('contacts/' + id + '/portal', body, staff, 200, 'PUT');
  const login = async (email: string) => cookie(await call('portal/auth/login', { email, password }, ''));
  const permissions = { projects: true, documents: true, approvals: true };
  const add = async (firstName: string, customerId = customer.id) => {
    const { contact } = await create('customers/' + customerId + '/contacts', { firstName, email: firstName + '@example.test' });
    await grant(contact.id, { portalEnabled: true, permissions, password });
    return { ...contact, token: await login(contact.email) };
  };
  const a = await add('Alex'),
    b = await add('Sam');
  const other = await add('Other', (await create('customers', { companyName: 'Other' })).customer.id);
  const form = (reviewerId: string, content: string, replacesId?: string) => {
    const f = new FormData();
    f.set('file', new File([content], 'design.txt', { type: 'text/plain' }));
    f.set('milestoneId', milestone.id);
    f.set('reviewerId', reviewerId);
    f.set('message', 'Check this exact proof');
    if (replacesId) f.set('replacesId', replacesId);
    return f;
  };
  await call(reviews, form(other.id, 'private'), staff, 403);
  const invalid = form(a.id, 'bad');
  invalid.set('file', new File(['bad'], 'bad.html', { type: 'text/html' }));
  await call(reviews, invalid, staff, 400);
  const first = (await create(reviews, form(a.id, 'original'))).review;
  expect(first.version).toBe(1);
  const read = async (path: string, token: string, status = 200) => (await call(path, undefined, token, status)).text();
  const v1 = portal + '/' + first.id;
  expect(await read(v1 + '/download', a.token)).toBe('original');
  expect(await read(portal, b.token)).not.toContain(first.id);
  expect(await read('portal/dashboard', a.token)).toContain('1 milestone needs your review');
  expect(await read('portal/dashboard', b.token)).not.toContain('1 milestone needs your review');
  expect(await read('portal/' + root, a.token)).toContain('"pendingReviews":1');
  const folder = dir + '/workspaces/' + workspace.id + '/reviews/';
  const object = folder + (await readdir(folder))[0];
  await writeFile(object, 'wrong version');
  await read(v1 + '/download', a.token, 409);
  await call(v1 + '/decision', { decision: 'approve', version: 1 }, a.token, 409);
  await writeFile(object, 'original');
  await read(v1 + '/download', b.token, 404);
  await read(v1 + '/download', other.token, 404);
  await read(v1 + '/download', '', 401);
  expect(await read('portal/' + root, b.token)).not.toContain('design.txt');
  expect(await read('files?projectId=' + project.id, staff)).not.toContain('design.txt');
  await read('portal/' + root + '/files/' + first.id + '/download', a.token, 404);
  const staffComment = reviews + '/' + first.id + '/comments';
  await call(staffComment, { body: 'Internal only' }, staff, 201);
  await call(staffComment, { body: 'Client update', visibleToClient: true }, staff, 201);
  await call(v1 + '/comments', { body: 'Question' }, a.token, 201);
  const history = await read(portal, a.token);
  expect(history).toContain('Client update');
  expect(history).toContain('Question');
  for (const secret of ['Internal only', 'storageKey', 'reviewerHash', b.email]) expect(history).not.toContain(secret);
  expect(await read(reviews, staff)).toContain('Question');
  const change = (body: unknown) => call(root + '/portal-visibility', body, staff, 200, 'PATCH');
  await change({ showFiles: false });
  await read(v1 + '/download', a.token, 404);
  await change({ showFiles: true, showDiscussions: false });
  expect(await read(portal, a.token)).not.toContain('Client update');
  await call(v1 + '/comments', { body: 'Hidden' }, a.token, 403);
  await change({ showDiscussions: true });
  const impersonation = cookie(await call('contacts/' + a.id + '/portal/impersonate', {}, staff, 201));
  const approve = { decision: 'approve', version: 1 };
  await call(v1 + '/decision', approve, impersonation, 403);
  await call(v1 + '/decision', approve, b.token, 404);
  await call(v1 + '/decision', { decision: 'request_changes', version: 1 }, a.token, 400);
  await call(v1 + '/decision', { decision: 'request_changes', version: 1, comment: 'Adjust colour' }, a.token);
  await call(v1 + '/decision', approve, a.token, 409);
  const second = (await create(reviews, form(a.id, 'revised', first.id))).review;
  const v2 = portal + '/' + second.id;
  await read(v1 + '/download', a.token, 409);
  await call(v1 + '/decision', approve, a.token, 409);
  await call(v2 + '/decision', approve, a.token, 409);
  await call(reviews, form(a.id, 'stale', first.id), staff, 409);
  await grant(a.id, { portalEnabled: true, permissions: { ...permissions, documents: false } });
  await read(v2 + '/download', a.token, 403);
  await grant(a.id, { portalEnabled: true, permissions: { ...permissions, approvals: false } });
  await call(v2 + '/decision', { ...approve, version: 2 }, a.token, 403);
  await grant(a.id, { portalEnabled: false, revoke: true });
  await call(v2 + '/decision', { ...approve, version: 2 }, a.token, 401);
  const third = (await create(reviews, form(b.id, 'final', second.id))).review;
  const v3 = portal + '/' + third.id;
  expect(await read(portal, b.token)).not.toContain('Adjust colour');
  const race = await Promise.all([1, 2].map(() => request(v3 + '/decision', { ...approve, version: 3 }, b.token)));
  expect(race.map(r => r.status).sort()).toEqual([200, 409]);
  const completed = async (token: string) => (await (await call('portal/' + root, undefined, token)).json()).project.milestones[0].completedAt;
  expect(await completed(b.token)).toBeTruthy();
  expect(await read('portal/dashboard', b.token)).not.toContain('1 milestone needs your review');
  const replacement = await Promise.all(['four', 'new'].map(content => request(reviews, form(b.id, content, third.id))));
  expect(replacement.map(r => r.status).sort()).toEqual([201, 409]);
  const current = (await replacement.find(r => r.status === 201)!.json()).review;
  expect(current).toMatchObject({ version: 4, status: 'pending' });
  expect(await completed(b.token)).toBeNull();
  await call(v3 + '/decision', { ...approve, version: 3 }, b.token, 409);
  await change({ showMilestones: false });
  await read(portal, b.token, 404);
  expect(await read('portal/dashboard', b.token)).not.toContain('1 milestone needs your review');
  await change({ showMilestones: true });
  const download = portal + '/' + current.id + '/download';
  const bytes = await read(download, b.token);
  expect(['four', 'new']).toContain(bytes);
  if (db) {
    const store = new DrizzleAuthStore(db);
    const backup = new BackupService(db, store, new AuthService(store, env.ENCRYPTION_KEY), new LocalStorageService(dir), env.ENCRYPTION_KEY);
    const migrationPassphrase = randomUUID();
    const run = await backup.createBackup(workspace.id, { trigger: 'manual', includeSecrets: true, includeFiles: true, migrationPassphrase });
    const archive = await backup.getRunArchive(workspace.id, run.id);
    await backup.restoreArchive(archive.bytes, { targetWorkspaceId: workspace.id, migrationPassphrase });
    await read(download, b.token, 401);
    b.token = await login(b.email);
    expect(await read(download, b.token)).toBe(bytes);
    expect(await read(portal, b.token)).toContain('approved');
  }
  await call(portal + '/' + current.id + '/decision', { decision: 'approve', version: 4 }, b.token);
  expect(await completed(b.token)).toBeTruthy();
}
it('binds milestone approval to the intended portal reviewer and private version', () => verify(), 30000);
const url = process.env.REVIEW_TEST_DATABASE_URL;
it.skipIf(!url)(
  'serializes project reviews and restores version history with files in PostgreSQL',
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

import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { createDb, type DbClient } from '@crm-studio/db';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { EmailTransportRegistry, type EmailSendRequest } from './services/email-providers.js';
import { DrizzleAuthStore } from './services/auth-store.js';
import { AuthService } from './services/auth-service.js';
import { BackupService } from './services/backup-service.js';
import { LocalStorageService } from './services/storage-service.js';

const cookie = (r: Response) => r.headers.get('set-cookie')!.split(';')[0]!;
async function verify(db?: DbClient) {
  const dir = await mkdtemp('/tmp/por01-');
  const env = loadEnv({ NODE_ENV: 'test', STORAGE_LOCAL_DIR: dir, ENCRYPTION_KEY: randomUUID() });
  const mail: EmailSendRequest[] = [];
  const app = createApp({
    env,
    db,
    pdfRenderer: async ({ html }) => Buffer.from(html),
    emailTransports: new EmailTransportRegistry({
      resend: {
        provider: 'resend',
        async send(_cfg, message) {
          mail.push(message);
          return { provider: 'resend', messageId: randomUUID() };
        },
      },
    }),
  });
  let owner = '';
  const call = async (path: string, body?: unknown, token = owner, status = 200, method = body ? 'POST' : 'GET') => {
    const r = await app.request('/api/v1/' + path, {
      method,
      headers: { cookie: token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(r.status, path + ' ' + (r.ok ? '' : await r.clone().text())).toBe(status);
    return r;
  };
  const password = 'StrongPassword1!';
  const setup = await call(
    'auth/setup',
    { workspaceName: 'Portal', defaultCurrency: 'NGN', timezone: 'UTC', adminName: 'Owner', adminEmail: 'owner@example.test', password },
    '',
    201,
  );
  owner = cookie(setup);
  const { workspace } = await setup.json();
  const create = async (path: string, body: unknown) => (await call(path, body, owner, 201)).json();
  const { customer } = await create('customers', { companyName: 'Studio', currency: 'NGN', taxId: 'private-tax-number' });
  const other = (await create('customers', { companyName: 'Other', currency: 'NGN' })).customer;
  const add = async (firstName: string, isPrimary = false) =>
    (await create('customers/' + customer.id + '/contacts', { firstName, email: firstName + '@example.test', isPrimary })).contact;
  const primary = await add('alex', true),
    reader = await add('reader');
  const edit = (id: string, body: unknown, status = 200) => call('contacts/' + id + '/portal', body, owner, status, 'PUT');
  const login = async (email: string) => cookie(await call('portal/auth/login', { email, password }, ''));
  const get = (path: string, token: string, status = 200) => call(path, undefined, token, status);
  await edit(primary.id, { portalEnabled: true, password });
  const full = await login(primary.email);
  const grants = { invoices: true, estimates: true, documents: true, approvals: false };
  await edit(reader.id, { portalEnabled: true, password, permissions: grants });
  const limited = await login(reader.email);
  await get('portal/projects', limited, 403);
  await get('portal/statement/pdf', limited, 403);
  await get('portal/statement', limited, 403);
  await call('portal/profile', { company: { companyName: 'Wrong' } }, limited, 403, 'PATCH');
  await edit(reader.id, { portalEnabled: true, revoke: true }, 400);
  const { project } = await create('projects', { name: 'Public project', key: 'SHOW', customerId: customer.id });
  const { file } = await create('files', {
    name: 'terms.txt',
    mimeType: 'text/plain',
    dataBase64: Buffer.from('Example terms').toString('base64'),
    projectId: project.id,
  });
  const fileUrl = 'portal/projects/' + project.id + '/files/' + file.id + '/download';
  expect(await (await get(fileUrl, full)).text()).toBe('Example terms');
  await get(fileUrl, limited, 403);
  const visibility = 'projects/' + project.id + '/portal-visibility';
  await call(visibility, { showFiles: false }, owner, 200, 'PATCH');
  await get(fileUrl, full, 404);
  await call(visibility, { showFiles: true }, owner, 200, 'PATCH');
  await get('portal/projects', full);
  await get('portal/statement/pdf', full);
  const items = [{ name: 'Design', quantity: 1, unitPriceMinor: 1200 }];
  const doc = (customerId: string) => ({ customerId, status: 'sent', items });
  const { invoice } = await create('invoices', doc(customer.id));
  const unrelated = (await create('invoices', doc(other.id))).invoice;
  const { estimate } = await create('estimates', doc(customer.id));
  const list = await (await get('portal/invoices', limited)).json();
  expect(list.invoices).toHaveLength(1);
  const url = 'public/invoice/' + list.invoices[0].publicToken;
  expect(JSON.stringify(list)).not.toContain(invoice.publicToken);
  expect(await (await get('portal/dashboard', limited)).text()).not.toContain(invoice.publicToken);
  expect(await (await get(url, limited)).text()).not.toContain(invoice.publicToken);
  expect(await (await get(url + '/pdf', limited)).text()).not.toContain(invoice.publicToken);
  await get(url, '', 401);
  await get('public/invoice/portal-' + unrelated.id, limited, 404);
  await get('public/invoice/' + invoice.publicToken, '');
  const est = 'public/estimate/portal-' + estimate.id;
  await call(est + '/decline', {}, limited, 403);
  await call('public/estimate/' + estimate.publicToken + '/accept', {}, limited, 403);
  await edit(reader.id, { portalEnabled: true, permissions: { invoices: true, credit_notes: true } });
  await get(url, limited);
  await get(url + '/pdf', limited, 403);
  await get(url + '/html', limited, 403);
  await get('portal/statement', limited);
  await get('portal/statement/pdf', limited, 403);
  await call(est + '/decline', {}, full);
  await edit(reader.id, { portalEnabled: true, permissions: { projects: true } });
  await get(url + '/pdf', limited, 403);
  await get('portal/invoices', limited, 403);
  const projects = await (await get('portal/projects', limited)).json();
  expect(projects.projects[0].files).toEqual([]);
  await get(fileUrl, limited, 403);
  expect(await (await get('portal/profile', limited)).text()).not.toContain('private-tax-number');
  await Promise.all([
    call('portal/profile', { preferences: { notifyTicketReplies: false } }, limited, 200, 'PATCH'),
    call('portal/profile', { preferences: { notifyProposalSent: false } }, full, 200, 'PATCH'),
  ]);
  expect((await (await get('portal/profile', full)).json()).profile.preferences).toMatchObject({ notifyTicketReplies: true, notifyProposalSent: false });
  expect((await (await get('portal/profile', limited)).json()).profile.preferences).toMatchObject({ notifyTicketReplies: false, notifyProposalSent: true });
  const magic = await (await call('portal/auth/magic-link', { email: reader.email }, '')).json();
  await edit(reader.id, { portalEnabled: false });
  await get('portal/auth/me', limited, 401);
  await edit(reader.id, { portalEnabled: true });
  await get('portal/auth/me', limited, 401);
  await call('portal/auth/magic-link/verify', { token: magic.devMagicToken }, '', 401);
  const fresh = await login(reader.email);
  const impersonation = cookie(await call('contacts/' + reader.id + '/portal/impersonate', {}, owner, 201));
  await get('portal/invoices', impersonation, 403);
  await edit(reader.id, { portalEnabled: false, revoke: true });
  await get('portal/auth/me', fresh, 401);
  await get('portal/auth/me', impersonation, 401);
  await edit(reader.id, { portalEnabled: true });
  await call('portal/auth/login', { email: reader.email, password }, '', 401);
  await get('portal/auth/me', full);
  await call(
    'notifications/email-config',
    { provider: 'resend', enabled: true, fromName: 'Portal', fromEmail: 'sender@fixture.test', apiKey: 'fake-test-key' },
    owner,
    200,
    'PUT',
  );
  await call('contacts/' + reader.id + '/portal/magic-link', {}, owner, 201);
  expect(mail.at(-1)?.to).toBe(reader.email);
  await call('portal/profile', { preferences: { notifyInvoiceIssued: false } }, full, 200, 'PATCH');
  const count = mail.length;
  await call('invoices/' + invoice.id + '/send', { channels: ['email'] });
  expect(mail).toHaveLength(count);
  if (db) {
    const store = new DrizzleAuthStore(db);
    const backup = new BackupService(db, store, new AuthService(store, env.ENCRYPTION_KEY), new LocalStorageService(dir), env.ENCRYPTION_KEY);
    const migrationPassphrase = randomUUID();
    const run = await backup.createBackup(workspace.id, { trigger: 'manual', includeSecrets: true, migrationPassphrase });
    const archive = await backup.getRunArchive(workspace.id, run.id);
    await backup.restoreArchive(archive.bytes, { targetWorkspaceId: workspace.id, migrationPassphrase });
    await get('portal/auth/me', full, 401);
    const restored = await login(primary.email);
    expect((await (await get('portal/profile', restored)).json()).profile.preferences.notifyInvoiceIssued).toBe(false);
    await call('portal/auth/login', { email: reader.email, password }, '', 401);
  }
}
it('enforces individual contact access and revocation in memory', () => verify(), 20000);
const url = process.env.PORTAL_TEST_DATABASE_URL;
it.skipIf(!url)(
  'enforces portal permissions through PostgreSQL and archive restore',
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

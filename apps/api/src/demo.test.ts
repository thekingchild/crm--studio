import { randomUUID } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createDb, runMigrations, type DbClient } from '@crm-studio/db';
import { localDay, normalizeClientPortalPreferences, normalizeUserPreferences, type ReminderList, type DemoSetup } from '@crm-studio/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';

const setup = { workspaceName: 'Host firm', adminName: 'Owner', adminEmail: 'owner@sample.test', password: 'Example-' + randomUUID() };
const cookieOf = (res: Response) => res.headers.get('set-cookie')!.split(';')[0]!;
function fixture(db?: DbClient, dir?: string) {
  const app = createApp({ db, env: loadEnv({ NODE_ENV: 'test', STORAGE_LOCAL_DIR: dir }) });
  const call = (path: string, cookie = '', data?: unknown, method = data ? 'POST' : 'GET', extra: Record<string, string> = {}) =>
    app.request('/api/v1/' + path, {
      method,
      headers: { 'content-type': 'application/json', cookie, ...extra },
      body: JSON.stringify(data),
    });
  const read = async (path: string, cookie = '', data?: unknown, method?: string) => {
    const r = await call(path, cookie, data, method);
    expect(r.ok, path + ' ' + r.status).toBe(true);
    return r.json();
  };
  return { call, read };
}
it('starts private, validates setup and keeps explicit theme and accent overrides', async () => {
  const { call, read } = fixture();
  for (const demo of [
    { scenario: 'insurance', resetMinutes: 0 },
    { scenario: 'oops', resetMinutes: 30 },
    { scenario: 'professional', resetMinutes: 1441 },
  ])
    expect((await call('auth/setup', '', { ...setup, demo })).status).toBe(400);
  const owner = cookieOf(await call('auth/setup', '', setup));
  expect((await call('auth/demo', '', {})).status).toBe(403);
  expect((await read('auth/status')).workspace.demo).toBeUndefined();
  for (const normalize of [normalizeUserPreferences, normalizeClientPortalPreferences]) {
    expect(normalize({})).toMatchObject({ theme: 'system', accent: 'workspace' });
    expect(normalize({ theme: 'light', accent: 'indigo' })).toMatchObject({ theme: 'light', accent: 'indigo' });
  }
  expect((await call('auth/workspace-accent', owner, { accent: 'workspace' }, 'PUT')).status).toBe(400);
  await read('auth/workspace-accent', owner, { accent: 'teal' }, 'PUT');
  expect((await read('auth/status')).workspace.accent).toBe('teal');
  await read('auth/profile', owner, { prefs: { theme: 'dark', accent: 'rose' } }, 'PATCH');
  await read('auth/workspace-accent', owner, { accent: 'blue' }, 'PUT');
  expect(await read('auth/me', owner)).toMatchObject({
    user: { prefs: { accent: 'rose', theme: 'dark' } },
    workspace: { accent: 'blue', brandColor: '#4b5bd6' },
  });
  await read('auth/profile', owner, { prefs: { theme: 'system', accent: 'workspace' } }, 'PATCH');
  expect((await read('auth/me', owner)).user.prefs).toMatchObject({ accent: 'workspace', theme: 'system' });
});

async function exercise(scenario: DemoSetup['scenario'], db?: DbClient) {
  const dir = await mkdtemp(join(tmpdir(), 'studio-demo-'));
  try {
    const { call, read } = fixture(db, dir);
    const init = await call('auth/setup', '', { ...setup, demo: { scenario, resetMinutes: 5 } });
    expect(init.status).toBe(201);
    const owner = cookieOf(init);
    const { workspace, user } = await init.json();
    await read('auth/workspace-accent', owner, { accent: 'violet' }, 'PUT');
    await read('customers', owner, { companyName: 'Host record' });
    const change = { enabled: true, revision: workspace.demo.revision, resetMinutes: 15 };
    expect((await call('auth/setup', '', setup)).status).toBe(409);
    expect((await call('auth/demo', owner, {})).status).toBe(409);
    expect((await call('auth/demo', '', {}, 'POST', { origin: 'https://other.example' })).status).toBe(403);
    const entry = await call('auth/demo', 'crm_studio_session=demo_' + 'a'.repeat(43), {});
    expect(entry.status).toBe(200);
    expect(entry.headers.get('set-cookie')).toContain('HttpOnly');
    const visitor = cookieOf(entry);
    expect(visitor).not.toContain('a'.repeat(43));
    const first = await entry.json();
    expect(first.workspace.id).not.toBe(workspace.id);
    expect(first).toMatchObject({ workspace: { accent: 'violet' }, demoVisitor: { scenario }, user: { role: { key: 'member' } } });
    const bootstrap = await read('workspace/bootstrap', visitor);
    const reminders = async () => ((await read('reminders', visitor)) as ReminderList).reminders;
    const sample = await reminders();
    expect(sample.map(r => r.audience).sort()).toEqual(['personal', 'personal', 'team', 'workspace', 'workspace']);
    expect(sample.find(r => r.subscriptionId)).toMatchObject({ category: 'Renewals', webhook: true });
    expect((await read('reports/subscriptions', visitor)).rows[0].id).toBe(sample.find(r => r.subscriptionId)?.subscriptionId);
    expect(sample.find(r => r.audience === 'team')).toMatchObject({ canManage: true, kind: 'meeting', repeat: 'weekly' });
    expect(sample.find(r => r.kind === 'countdown')?.title).toContain(scenario === 'insurance' ? 'Coastline' : 'Palm Court');
    expect(sample.every(r => r.nextAt && !r.email)).toBe(true);
    expect((await read('reminders', owner)).reminders).toEqual([]);
    expect(bootstrap.tasks).toHaveLength(12);
    expect(bootstrap.teams).toHaveLength(2);
    expect(bootstrap.projects).toHaveLength(4);
    expect(bootstrap.members).toHaveLength(4);
    expect((await read('time-entries', visitor)).entries).toHaveLength(10);
    expect((await read('leads/pipeline', visitor)).leads).toHaveLength(6);
    expect((await read('sales/overview', visitor)).deals).toHaveLength(5);
    const { invoices } = await read('invoices', visitor);
    expect(invoices).toHaveLength(17);
    expect(new Set(invoices.map((i: { issueDate: string }) => i.issueDate.slice(0, 7))).size).toBe(7);
    expect(invoices.map((i: { status: string }) => i.status)).toEqual(expect.arrayContaining(['paid', 'partially_paid', 'overdue', 'sent']));
    expect(invoices.find((i: { status: string }) => i.status === 'partially_paid')).toMatchObject({
      amountPaidMinor: 20000000,
      creditsAppliedMinor: 1500000,
      balanceDueMinor: 21000000,
    });
    expect((await read('payments', visitor)).payments).toHaveLength(14);
    expect((await read('credit-notes', visitor)).summary.NGN).toMatchObject({ available: 1000000, applied: 1500000 });
    expect((await read('estimates', visitor)).estimates).toHaveLength(3);
    const { expenses } = await read('expenses', visitor);
    expect(expenses).toHaveLength(15);
    expect(expenses.filter((e: { recurringFrequency: string }) => e.recurringFrequency === 'monthly')).toHaveLength(6);
    expect(expenses.filter((e: { status: string }) => e.status === 'approved')).toHaveLength(14);
    expect((await read('procurement', visitor)).orders).toHaveLength(1);
    const { journals, total } = await read('accounting/journals', visitor);
    expect(total).toBeGreaterThan(40);
    expect(journals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ entryType: 'contra', status: 'posted' }),
        expect.objectContaining({ entryType: 'bank', status: 'draft', referenceNumber: 'BANK-49281' }),
        expect.objectContaining({ entryType: 'journal', status: 'draft' }),
      ]),
    );
    const invoice = invoices.find((row: { status: string }) => row.status === 'paid');
    const publicPath = 'public/invoice/' + invoice.publicToken;
    const checkPrint = async (path: string) => {
      const response = await call(path, visitor);
      expect(response.status, path).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/html');
      expect(response.headers.get('cache-control')).toContain('no-store');
      expect(await response.text()).toContain('print-toolbar');
    };
    for (const [kind, collection, field] of [
      ['invoice', 'invoices', 'invoices'],
      ['estimate', 'estimates', 'estimates'],
      ['credit-note', 'credit-notes', 'creditNotes'],
      ['proposal', 'proposals', 'proposals'],
      ['contract', 'contracts', 'contracts'],
    ] as const) {
      const item = (await read(collection, visitor))[field][0];
      const link = 'public/' + kind + '/' + item.publicToken;
      await read(link, visitor);
      await checkPrint(link + '/html');
      await checkPrint(
        kind === 'proposal' || kind === 'contract' ? collection + '/' + item.id + '/pdf?format=html' : 'billing/documents/' + kind + '/' + item.id + '/html',
      );
      const pdf = await call(link + '/pdf', visitor);
      expect(pdf.headers.get('location')).toBe('/api/v1/' + link + '/html?autoprint=1');
      expect((await call(link + '/comments', visitor, {})).status).toBe(403);
    }
    const payment = (await read(publicPath, visitor)).payments[0];
    const receipt = publicPath + '/payments/' + payment.id + '/receipt';
    await read(receipt, visitor);
    await checkPrint(receipt + '/html');
    await checkPrint('payments/' + payment.id + '/receipt/html');
    await checkPrint('customers/' + invoice.customerId + '/statement/html');
    expect((await call('public/print-toolbar.js', visitor)).status).toBe(200);
    expect((await call(publicPath + '/pay/initialize', visitor, {})).status).toBe(403);
    expect((await call('public/invoice/portal-' + invoice.id, visitor)).status).toBe(403);
    expect((await call(publicPath, owner)).status).toBe(404);
    expect((await read('accounting/postings/pending', visitor)).postings).toEqual([]);
    const today = localDay(new Date(), 'Africa/Lagos');
    const from = localDay(new Date(Date.now() - 220 * 86400000), 'Africa/Lagos');
    const range = '?from=' + from + '&to=' + today;
    const dashboard = (await read('dashboard/summary' + range + '&range=custom&section=finance', visitor)).summary.finance;
    const totals = (await read('reports/income-expenses' + range, visitor)).report.totals;
    expect(dashboard.expensesMinor).toBeGreaterThan(0);
    expect(dashboard.netProfitMinor).toBe(totals.netProfitMinor);
    expect(dashboard.outstandingArMinor).toBe(74000000);
    if (scenario === 'insurance') {
      const register = await read('brokerage/policies', visitor);
      expect(register.policies).toHaveLength(5);
      expect(register.policies.some((p: { renewedFrom?: string }) => p.renewedFrom)).toBe(true);
      expect(register.collections).toHaveLength(2);
      const notes = register.policies.flatMap((p: { notes: { number: string }[] }) => p.notes);
      expect(notes).toHaveLength(3);
      const note = await call('brokerage/debit-notes/' + notes[0].number, visitor);
      expect(note.status).toBe(200);
      expect(note.headers.get('content-type')).toContain('text/html');
      expect(note.headers.get('content-security-policy')).toContain('sandbox');
      expect(await note.text()).toContain(notes[0].number);
      const report = await read('brokerage/reports?from=' + from + '&through=' + today, visitor);
      expect(report.finance.activity).toMatchObject({ earnedMinor: 5000000, transferredMinor: 5000000, remittedMinor: 95000000 });
      const reconciliation = await read('brokerage/reconciliation?through=' + today, visitor);
      expect(reconciliation).toMatchObject({ heldMinor: 64000000, insurerMinor: 64000000, differenceMinor: 0, exceptions: [] });
      expect(reconciliation.signed).toHaveLength(2);
      expect(reconciliation.links).toHaveLength(1);
    } else {
      expect((await call('brokerage/policies', visitor)).status).toBe(403);
    }
    expect((await read('auth/me', owner)).workspace.brokerage.status).toBe('off');
    for (const path of [
      'auth/change-password',
      'auth/2fa/setup',
      'files',
      'api-keys',
      'members',
      'backups/run',
      'brokerage/setup',
      'brokerage/delivery',
      'payments',
      'webhooks',
      'auth/internal/report',
    ])
      expect((await call(path, visitor, {})).status, path).toBe(403);
    expect((await call('auth/demo', visitor, change, 'PUT')).status).toBe(403);
    expect((await call('auth/workspace-accent', visitor, { accent: 'rose' }, 'PUT')).status).toBe(403);
    expect((await call('auth/demo', owner, { ...change, resetMinutes: 4 }, 'PUT')).status).toBe(400);
    const { plainTextKey } = await read('api-keys', owner, { name: 'Demo test', scopes: ['customers:read'], rateLimitPerMin: 30 });
    expect((await call('auth/demo', '', change, 'PUT', { 'x-api-key': plainTextKey })).status).toBe(403);
    const { role } = await read('roles', owner, { name: 'Manager', permissions: ['workspace:manage'] });
    const email = 'manager@example.test';
    const { temporaryPassword } = await read('members/invite', owner, { email, name: 'Manager', roleId: role.id });
    const manager = cookieOf(await call('auth/login', '', { email, password: temporaryPassword }));
    expect((await call('auth/demo', manager, change, 'PUT')).status).toBe(403);
    await read('customers', visitor, { companyName: 'Visitor edit' });
    const names = async (cookie: string) => JSON.stringify(await read('customers', cookie));
    expect(await names(visitor)).toContain('Visitor edit');
    expect(await names(visitor)).not.toContain('Host record');
    expect(await names(owner)).not.toContain('Visitor edit');
    const switchPath = 'auth/demo/switch';
    const switchInput = { account: 'admin', workspaceId: first.workspace.id };
    expect((await call(switchPath, owner, switchInput)).status).toBe(403);
    expect((await call(switchPath, visitor, switchInput, 'POST', { origin: 'https://other.example' })).status).toBe(403);
    expect((await call(switchPath, visitor, { ...switchInput, workspaceId: workspace.id })).status).toBe(403);
    expect((await call(switchPath, visitor, { ...switchInput, account: 'owner' })).status).toBe(403);
    expect((await call('auth/demo', '', { account: 'owner' })).status).toBe(400);
    const switchTo = async (account: string) => {
      const next = await read(switchPath, visitor, { ...switchInput, account });
      expect(next.demoVisitor).toEqual({ ...first.demoVisitor, account });
      expect(next.workspace.id).toEqual(first.workspace.id);
      expect(next.user.role.key).not.toBe('owner');
      expect((await read('auth/me', visitor)).user.id).toBe(next.user.id);
      return next;
    };
    const operations = await switchTo('operations');
    expect((await reminders()).find(r => r.audience === 'team')).toMatchObject({ canManage: false });
    expect((await reminders()).find(r => r.audience === 'personal')?.authorId).toBe(operations.user.id);
    expect((await call('invoices', visitor)).status).toBe(403);
    expect((await call(publicPath, visitor)).status).toBe(403);
    expect((await call('billing/documents/invoice/' + invoice.id + '/html', visitor)).status).toBe(403);
    expect((await call('accounting/journals', visitor, {})).status).toBe(403);
    const { expense } = await read('expenses', visitor, { title: 'Test cab fare', amountMinor: 1250000, expenseDate: today, paymentMode: 'cash' });
    const decision = 'expenses/' + expense.id + '/status';
    expect((await call(decision, visitor, { status: 'approved' })).status).toBe(403);
    const finance = await switchTo('finance');
    expect((await reminders()).map(r => r.audience).sort()).toEqual(['personal', 'user', 'workspace', 'workspace']);
    expect(finance.user.id).not.toBe(operations.user.id);
    expect((await read(decision, visitor, { status: 'approved' })).expense.status).toBe('approved');
    const admin = await switchTo('admin');
    expect((await reminders()).find(r => r.audience === 'user')).toMatchObject({ canManage: true, targetId: finance.user.id });
    expect((await call('members/limit', visitor, { limit: 0 }, 'PUT')).status).toBe(403);
    expect(admin.user.role.permissions).toContain('members:manage');
    expect((await call('brokerage/policies', visitor)).status).toBe(403);
    expect((await read('expenses/' + expense.id, visitor)).expense.status).toBe('approved');
    expect(await names(visitor)).toContain('Visitor edit');
    for (const path of ['backups/run', 'members/invite', 'api-keys', 'brokerage/setup', 'brokerage/transfers', 'auth/change-password', 'files'])
      expect((await call(path, visitor, {})).status, path).toBe(403);
    expect((await call('auth/demo', visitor, change, 'PUT')).status).toBe(403);
    expect((await call('auth/workspace-accent', visitor, { accent: 'blue' }, 'PUT')).status).toBe(403);
    const second = cookieOf(await call('auth/demo', '', { account: 'finance' }));
    expect((await read('auth/me', second)).demoVisitor.account).toBe('finance');
    expect((await call(publicPath, second)).status).toBe(404);
    expect((await call('accounting/journal-parties/customer', second)).status).toBe(403);
    expect((await call(switchPath, second, switchInput)).status).toBe(403);
    expect((await read('expenses', second)).expenses).toHaveLength(15);
    expect(await names(second)).not.toContain('Visitor edit');
    await read('auth/logout', second, {});
    expect((await call('auth/me', second)).status).toBe(401);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse(first.demoVisitor.resetsAt) + 1);
    try {
      expect((await call('customers', visitor, { companyName: 'Late edit' })).status).toBe(409);
      const reset = await read('auth/me', visitor);
      expect(reset.workspace.id).not.toBe(first.workspace.id);
      expect(reset.demoVisitor.account).toBe('admin');
      expect(reset.demoVisitor.resetsAt).not.toBe(first.demoVisitor.resetsAt);
      expect((await call(switchPath, visitor, switchInput)).status).toBe(403);
      expect((await read('expenses', visitor)).expenses).toHaveLength(15);
      expect((await read('invoices', visitor)).invoices).toHaveLength(17);
      expect(await names(visitor)).not.toContain('Visitor edit');
      expect(await names(visitor)).toContain('Coastline Logistics');
    } finally {
      vi.useRealTimers();
    }
    const { demo } = await read('auth/demo', owner, change, 'PUT');
    expect(demo.resetMinutes).toBe(15);
    expect((await call('auth/demo', owner, change, 'PUT')).status).toBe(409);
    expect((await call('auth/me', visitor)).status).toBe(401);
    const renewed = await call('auth/demo', '', {});
    expect(Date.parse((await renewed.json()).demoVisitor.resetsAt) - Date.now()).toBeGreaterThan(14 * 60000);
    const { run } = await read('backups/run', owner, { includeSecrets: false, includeFiles: false });
    const bytes = await (await call('backups/' + run.id + '/download', owner)).arrayBuffer();
    const archived = JSON.parse(gunzipSync(Buffer.from(bytes)).toString()).tables.workspaces[0];
    expect(archived.settingsJson.demo).toBeUndefined();
    expect(archived.settingsJson.accent).toBe('violet');
    await read('auth/demo', owner, { ...change, revision: demo.revision, enabled: false }, 'PUT');
    expect((await call('auth/me', cookieOf(renewed))).status).toBe(401);
    expect((await call('auth/demo', '', {})).status).toBe(403);
    expect((await read('auth/status')).workspace.demo).toBeUndefined();
    expect((await read('auth/me', owner)).user.id).toBe(user.id);
    expect(await names(owner)).toContain('Host record');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
it('isolates, resets and deactivates professional demos', () => exercise('professional'), 30000);
it('isolates, resets and deactivates brokerage demos', () => exercise('insurance'), 30000);
it.skipIf(!process.env.INS01_POSTGRES)(
  'persists host settings with disposable PostgreSQL',
  async () => {
    const url = process.env.INS01_POSTGRES + '/demo_test';
    const { db, queryClient } = createDb(url);
    try {
      await runMigrations(url);
      await exercise('insurance', db);
    } finally {
      await queryClient.end();
    }
  },
  90000,
);

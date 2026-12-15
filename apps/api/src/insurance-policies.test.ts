import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { createDb, runMigrations, type DbClient } from '@crm-studio/db';
import {
  newBrokerageDraft,
  type PolicyRegister,
  type AuthSessionPayload,
  type BookPreview,
  type AccountingAccountDto,
  type AccountingReportDto,
} from '@crm-studio/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { MemoryAuthStore } from './services/auth-store.js';
import { MemoryAccountingStore } from './services/accounting-store.js';
import { DrizzleBrokerageStore, MemoryBrokerageStore } from './services/brokerage-store.js';
import { MemoryPaymentRepository } from './services/payment-repo.js';
import { restoreRecords } from './services/brokerage-archive.js';

async function exercise(dir: string, db?: DbClient, target?: DbClient) {
  const config = () => loadEnv({ NODE_ENV: 'test', STORAGE_LOCAL_DIR: dir, ENCRYPTION_KEY: randomUUID(), GOTENBERG_URL: process.env.INS01_GOTENBERG });
  const env = config(),
    auth = new MemoryAuthStore(),
    payments = new MemoryPaymentRepository(),
    memory = new MemoryAccountingStore(payments);
  const store = db ? new DrizzleBrokerageStore(db) : new MemoryBrokerageStore(auth, memory, payments);
  let failed = false;
  let revokeDuringRender: (() => Promise<void>) | undefined;
  const pdfRenderer = db
    ? undefined
    : async ({ html }: { html: string }) => {
        if (failed) throw new Error('renderer offline');
        await revokeDuringRender?.();
        return Buffer.from(html);
      };
  const app = createApp({ env, db, ...(db ? {} : { authStore: auth, paymentRepo: payments, memoryAccounting: memory }), pdfRenderer });
  let cookie = '';
  async function call(path: string, body?: unknown, status = 200, session = cookie, method = body ? 'POST' : 'GET') {
    const response = await app.request('/api/v1/' + path, {
      method,
      headers: { cookie: session, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(response.status, path + ' ' + (response.status === status ? '' : (await response.clone().text()).slice(0, 180))).toBe(status);
    if (!cookie) cookie = response.headers.get('set-cookie')!.split(';')[0]!;
    return response;
  }
  async function send<T = unknown>(path: string, body?: unknown, status = 200) {
    return (await call(path, body, status)).json() as Promise<T>;
  }
  const credentials = { email: 'owner@ins04.test', password: 'StrongPassword1!' };
  const { user, workspace } = await send<AuthSessionPayload>(
    'auth/setup',
    {
      workspaceName: 'Policy fixture',
      defaultCurrency: 'NGN',
      timezone: 'Africa/Lagos',
      adminName: 'Owner',
      adminEmail: credentials.email,
      password: credentials.password,
    },
    201,
  );
  const path = 'brokerage/policies',
    setup = 'brokerage/setup',
    debit = 'brokerage/debit-notes/';
  const list = () => send<PolicyRegister>(path);
  const cmd = (action: string, revision: number) => ({ requestId: randomUUID(), action, revision });
  const submit = (body: object, status = 200) => send<{ id: string; revision: number; number: string }>(path, body, status);
  await call(path, undefined, 403);
  const { customer } = await send<{ customer: { id: string } }>('customers', { companyName: 'Design Studio', currency: 'NGN' }, 201);
  const customerId = customer.id;
  const { contact } = await send<{ contact: { id: string } }>(
    'customers/' + customerId + '/contacts',
    { firstName: 'Reader', email: 'reader@ins04.test' },
    201,
  );
  const roleId = (await send<{ roles: { id: string; key: string }[] }>('roles')).roles.find(r => r.key === 'admin')!.id;
  const email = 'reviewer@ins04.test';
  const { member, temporaryPassword } = await send<{ member: { id: string }; temporaryPassword: string }>(
    'members/invite',
    { name: 'Reviewer', roleId, email },
    201,
  );
  const reviewer = (await call('auth/login', { email, password: temporaryPassword }, 200, '')).headers.get('set-cookie')!.split(';')[0]!;
  await send(setup, cmd('start', 0));
  await call(path, undefined, 403, reviewer);
  const insurer = await submit({
    ...cmd('insurer', 0),
    setupRevision: 1,
    name: 'Example Insurer',
    recipient: { name: 'Risk desk', email: 'risk@ins04.test' },
    beneficiary: { bank: 'Private Bank', accountNumber: '1234500000', accountName: 'Private insurer' },
  });
  const agreement = { insuranceClass: 'Motor', effectiveFrom: '2025-01-01', terms: 'Signed terms A', commissionBps: 500, limitBps: 600 };
  const terms = { ...cmd('agreement', 1), setupRevision: 1, insurerId: insurer.id, agreement };
  await submit({ ...terms, agreement: { ...agreement, commissionBps: 601 } }, 409);
  await submit(terms);
  const placement = {
    customerId,
    insurerId: insurer.id,
    agreementVersion: 1,
    commissionBps: 500,
    premiumMinor: 100000000,
    risk: 'Fleet <script>alert(1)</script>',
    inception: '2026-06-01',
    expiry: '2027-05-31',
    due: '2026-05-28',
  };
  const pdf = async (response: Response) => {
    expect(response.headers.get('cache-control')).toContain('no-store');
    const bytes = Buffer.from(await response.arrayBuffer());
    return db ? execFileSync('pdftotext', ['-', '-'], { input: bytes, encoding: 'utf8' }) : bytes.toString();
  };
  const preview = await pdf(await call(path + '/preview.pdf', { placement, setupRevision: 1 }));
  expect(preview).toContain('Synthetic preview');
  expect(preview).not.toContain('DN-0001');
  expect(preview).not.toContain('1234500000');
  if (!db) expect(preview).not.toContain('<script>');
  const place = { ...cmd('place', 0), setupRevision: 1, placement };
  await submit(place, 403);
  expect((await list()).policies).toHaveLength(0);
  const chart = await send<{ accounts: AccountingAccountDto[] }>('accounting/accounts');
  const draft = {
    ...newBrokerageDraft(),
    firm: 'Sample brokerage',
    licence: 'Test licence',
    expiresOn: '2099-12-31',
    officeAccountId: chart.accounts.find(a => a.systemKey === 'bank')!.id,
    clientBank: { name: 'Test Bank', last4: '0123' },
    officeBank: { name: 'Office', last4: '5432' },
    commissionBps: 400,
    vat: 'none',
    withholdingBps: 0,
    levyBps: 0,
  };
  const grants = [
    { userId: user.id, roleId: user.role.id, permissions: ['read', 'place', 'documents', 'request'] },
    { userId: member.id, roleId, permissions: ['read', 'approve', 'documents'] },
  ];
  await send(setup, { ...cmd('save', 1), draft, grants });
  const numbers = { commissionReceivable: '1310', commissionIncome: '4300', vatPayable: '2150', withholdingRecoverable: '1520' };
  const { token } = await send<BookPreview>('brokerage/books/preview', numbers);
  await send(setup, { ...cmd('provision', 2), numbers, token });
  await send(setup, { ...cmd('verifyBank', 3), bank: 'client', evidence: 'client proof' });
  await send(setup, { ...cmd('verifyBank', 4), bank: 'office', evidence: 'office proof' });
  const instructions = { accountName: 'Premium account', accountNumber: '0000000123' };
  await send(setup, { ...cmd('instructions', 5), instructions: { ...instructions, accountNumber: '0000005432' } }, 409);
  await send(setup, { ...cmd('instructions', 5), instructions });
  expect(JSON.stringify(await send(setup))).not.toContain(instructions.accountNumber);
  await send(setup, cmd('activate', 6), 409);
  // The only live state comes from the disposable fixture, never the setup API.
  const [head] = await store.read(workspace.id, 1);
  await store.transaction(workspace.id, {}, tx => {
    tx.append = { ...head!, revision: 7, action: 'activate', status: 'active', requestId: randomUUID() };
  });
  const active = { ...place, setupRevision: 7 };
  const attempt = (patch: object, status: number) => submit({ ...active, placement: { ...placement, ...patch } }, status);
  await attempt({ customerId: randomUUID() }, 403);
  await attempt({ insurerId: randomUUID() }, 403);
  await attempt({ commissionBps: 501 }, 400);
  await attempt({ commissionBps: 601, override: { reason: 'Test', authority: 'Test' } }, 409);
  await attempt({ premiumMinor: 0.5 }, 400);
  await attempt({ expiry: '2025-01-01' }, 400);
  const first = await submit(active);
  expect(await submit(active)).toEqual(first);
  await submit({ ...active, placement: { ...placement, risk: 'Changed' } }, 409);
  await call('customers/' + customerId, undefined, 409, cookie, 'DELETE');
  await submit({
    ...terms,
    requestId: randomUUID(),
    setupRevision: 7,
    revision: 2,
    agreement: { ...agreement, commissionBps: 450, terms: 'Signed terms B', effectiveFrom: '2026-01-01' },
  });
  await submit({ ...active, requestId: randomUUID() }, 409);
  const second = await submit({
    ...active,
    requestId: randomUUID(),
    placement: { ...placement, agreementVersion: 2, commissionBps: 425, override: { reason: 'Reviewed', authority: 'Director' } },
  });
  const initial = await list();
  expect(initial.policies.find(p => p.id === first.id)?.agreement).toMatchObject(agreement);
  expect(initial.policies.find(p => p.id === second.id)?.agreement.commissionBps).toBe(450);
  expect(JSON.stringify(initial)).not.toMatch(/1234500000|Private Bank|0000000123/);
  expect((await (await call(path, undefined, 200, reviewer)).json()) as PolicyRegister).toMatchObject({ customers: [], policies: [] });
  const invoice = {
    customerId,
    currency: 'NGN',
    issueDate: '2026-06-01',
    dueDate: '2026-06-30',
    status: 'sent',
    items: [{ name: 'Service', quantity: 1, unitPriceMinor: 20000000 }],
  };
  await send('invoices', invoice, 201);
  const range = '?from=2026-06-01&to=2026-06-30';
  const ordinary = async () => {
    const { report } = await send<{ report: AccountingReportDto }>('accounting/reports/profit_loss' + range);
    const dashboard = await send<{ summary: { finance: { outstandingArMinor: number } } }>('dashboard/summary' + range + '&range=custom&section=finance');
    return {
      invoices: await send('invoices'),
      credit: await send('credit-notes'),
      income: report.rows.find(r => r.label === 'Net income')!.amountMinor,
      ar: dashboard.summary.finance.outstandingArMinor,
    };
  };
  const before = await ordinary();
  expect(before).toMatchObject({ ar: 20000000, income: 20000000 });
  const issue = { ...cmd('issue', 1), setupRevision: 7, policyId: first.id };
  const [one, replay, two] = await Promise.all([submit(issue), submit(issue), submit({ ...issue, requestId: randomUUID(), policyId: second.id })]);
  expect(one).toEqual(replay);
  expect([one.number, two.number].sort()).toEqual(['DN-0001', 'DN-0002']);
  await submit({ ...issue, requestId: randomUUID(), revision: 2 }, 409);
  await call(debit + one.number, undefined, 403, reviewer);
  if (!db) {
    failed = true;
    await call(debit + one.number, undefined, 503);
    failed = false;
  }
  const original = await pdf(await call(debit + one.number));
  for (const value of [
    one.number,
    'Test Bank',
    instructions.accountNumber,
    'Sample brokerage',
    'Design Studio',
    '1,000,000.00',
    '2026-05-28',
    '2027-05-31',
    'TMP-',
  ])
    expect(original).toContain(value);
  expect(original).not.toMatch(/Office|commission|1234500000|Signed terms|P-001/);
  const change = (action: string, revision: number) => ({ ...cmd(action, revision), policyId: first.id, setupRevision: 7 });
  await submit({ ...change('number', 2), policyNumber: 'P-001' });
  await submit({ ...change('replace', 3), replaces: two.number, reason: 'Wrong link' }, 409);
  const replacement = await submit({ ...change('replace', 3), replaces: one.number, reason: 'Policy number supplied' });
  expect(replacement.number).toBe('DN-0003');
  const revised = await pdf(await call(debit + replacement.number));
  expect(revised).toContain('P-001');
  expect(revised).toContain('Replaces ' + one.number);
  expect(await pdf(await call(debit + one.number))).toEqual(original);
  expect(await submit(issue)).toEqual(one);
  const delivery = { deliveredAt: '2026-05-23T09:00:00Z', evidence: 'Signed for' };
  await submit({ ...change('riskDelivery', 4), recipientId: randomUUID(), ...delivery }, 403);
  await submit({ ...change('riskDelivery', 4), recipientId: initial.insurers[0]!.recipients[0]!.id, ...delivery });
  expect((await list()).policies.find(p => p.id === first.id)?.cover).toBeUndefined();
  await submit({ ...change('fileCover', 5), kind: 'coverNote', original: 'Secure file CN-1', issuedAt: '2026-05-24T00:00:00Z' });
  await submit({ ...change('coverDelivery', 6), contactId: contact.id, ...delivery }, 409);
  await submit({ ...change('coverDelivery', 6), contactId: randomUUID(), ...delivery, deliveredAt: '2026-05-25T00:00:00Z' }, 403);
  await submit({ ...change('coverDelivery', 6), contactId: contact.id, ...delivery, deliveredAt: '2026-05-25T00:00:00Z' });
  const register = await list();
  expect(register.policies).toHaveLength(2);
  expect(register.policies.find(p => p.id === first.id)).toMatchObject({
    revision: 7,
    policyNumber: 'P-001',
    cover: { delivery: { recipient: 'Reader', recipientId: contact.id } },
    riskDelivery: { ...delivery, recipientId: initial.insurers[0]!.recipients[0]!.id },
    notes: [{ number: one.number }, { number: 'DN-0003', replaces: one.number }],
  });
  expect(await ordinary()).toEqual(before);
  const migrationPassphrase = randomUUID();
  const backup = async (includeSecrets: boolean) => {
    const { run } = await send<{ run: { id: string } }>('backups/run', { includeSecrets, ...(includeSecrets ? { migrationPassphrase } : {}) }, 201);
    const bytes = Buffer.from(await (await call('backups/' + run.id + '/download')).arrayBuffer());
    const json = gunzipSync(bytes).toString();
    expect(json).not.toMatch(/0000000123|Private insurer|Secure file CN-1|Signed terms A/);
    return { bytes, tables: JSON.parse(json).tables };
  };
  const stripped = await backup(false);
  expect(stripped.tables.brokerage_records.every((r: { snapshotEnc: unknown }) => r.snapshotEnc === null)).toBe(true);
  stripped.tables.brokerage_records.find((r: { number: string }) => r.number === 'DN-0003').sequence = 1;
  expect(() =>
    restoreRecords(
      stripped.tables,
      workspace.id,
      stripped.tables.brokerage_records.map((r: { createdAt: string }) => ({ ...r, createdAt: new Date(r.createdAt) })),
      env.ENCRYPTION_KEY,
    ),
  ).toThrow(/archive/);
  const { bytes } = await backup(true);
  const fresh = createApp({ env: config(), db: target, pdfRenderer });
  const post = (route: string, input: object) =>
    fresh.request('/api/v1/auth/' + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) });
  const restore = await post('setup/restore', { archiveBase64: bytes.toString('base64'), migrationPassphrase });
  expect(restore.status, await restore.clone().text()).toBe(201);
  const restored = (await post('login', credentials)).headers.get('set-cookie')!.split(';')[0]!;
  const get = (url: string) => fresh.request('/api/v1/' + url, { headers: { cookie: restored } });
  expect(await pdf(await get(debit + one.number))).toEqual(original);
  expect(((await (await get(path)).json()) as PolicyRegister).policies).toEqual(register.policies);
  // Simulate an upgraded active workspace which lacks the newly required payment instructions.
  const unconfigured = (await store.read(workspace.id, 8)).find(r => r.revision === 5)!;
  const changeAccess = (revision: number, snapshotEnc: string | null) =>
    store.transaction(workspace.id, {}, tx => {
      tx.append = { ...head!, revision, status: 'active', action: 'save', requestId: randomUUID(), snapshotEnc };
    });
  await changeAccess(8, unconfigured.snapshotEnc);
  expect((await list()).canIssue).toBe(false);
  await submit({ ...change('replace', 7), setupRevision: 8, replaces: 'DN-0003', reason: 'Incomplete' }, 409);
  expect(await pdf(await call(debit + one.number))).toEqual(original);
  if (!db) {
    revokeDuringRender = () => changeAccess(9, null);
    await call(debit + one.number, undefined, 403);
  }
}
it('INS04 registers insurers, preserves debit notes and restores policy evidence in memory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ins04-'));
  try {
    await exercise(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);
const cluster = process.env.INS01_POSTGRES;
it.skipIf(!cluster)(
  'INS04 serializes concurrent issues on PostgreSQL and preserves rendered debit notes',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ins04-'));
    const url = cluster + '/ins04_policies',
      fresh = cluster + '/ins04_restore';
    const source = createDb(url),
      target = createDb(fresh);
    try {
      await runMigrations(url);
      await runMigrations(fresh);
      await exercise(dir, source.db, target.db);
    } finally {
      await source.queryClient.end();
      await target.queryClient.end();
      await rm(dir, { recursive: true, force: true });
    }
  },
  90000,
);

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import type { DbClient } from '@crm-studio/db';
import { newBrokerageDraft, type PolicyRegister, type AuthSessionPayload, type BookPreview, type AccountingAccountDto } from '@crm-studio/shared';
import { createApp, type AppDependencies } from '../src/app.js';
import { loadEnv } from '../src/config/env.js';
import { MemoryAuthStore } from '../src/services/auth-store.js';
import { MemoryAccountingStore } from '../src/services/accounting-store.js';
import { DrizzleBrokerageStore, MemoryBrokerageStore } from '../src/services/brokerage-store.js';
import { MemoryPaymentRepository } from '../src/services/payment-repo.js';

export async function placementFixture(
  dir: string,
  db?: DbClient,
  collections: boolean | 'commission' | 'transfers' | 'corrections' | 'policies' | 'delivery' | 'reports' = false,
  providers: Pick<AppDependencies, 'emailTransports' | 'whatsappProvider'> = {},
) {
  const config = () => loadEnv({ NODE_ENV: 'test', STORAGE_LOCAL_DIR: dir, ENCRYPTION_KEY: randomUUID(), GOTENBERG_URL: process.env.INS01_GOTENBERG });
  const env = config(),
    auth = new MemoryAuthStore(),
    payments = new MemoryPaymentRepository(),
    memory = new MemoryAccountingStore(payments);
  const store = db ? new DrizzleBrokerageStore(db) : new MemoryBrokerageStore(auth, memory, payments);
  const renderer: { failed: boolean; revoke?: () => Promise<void> } = { failed: false };
  const pdfRenderer = db
    ? undefined
    : async ({ html }: { html: string }) => {
        if (renderer.failed) throw new Error('renderer offline');
        await renderer.revoke?.();
        return Buffer.from(html);
      };
  const app = createApp({ env, db, ...providers, ...(db ? {} : { authStore: auth, paymentRepo: payments, memoryAccounting: memory }), pdfRenderer });
  let cookie = '';
  async function call(path: string, body?: unknown, status: number | number[] = 200, session = cookie, method = body ? 'POST' : 'GET') {
    const response = await app.request('/api/v1/' + path, {
      method,
      headers: { cookie: session, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const expected = Array.isArray(status) ? status : [status];
    expect(expected, path + ' ' + (expected.includes(response.status) ? '' : (await response.clone().text()).slice(0, 180))).toContain(response.status);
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
  const roleId = (await send<{ roles: { id: string; key: string }[] }>('roles')).roles.find(r => r.key === 'admin')!.id;
  let approver = '',
    approverId = '';
  if (collections === 'policies') {
    const email = 'notes@ins04.test';
    const { member, temporaryPassword } = await send<{ member: { id: string }; temporaryPassword: string }>(
      'members/invite',
      { name: 'Note reviewer', roleId, email },
      201,
    );
    approverId = member.id;
    approver = (await call('auth/login', { email, password: temporaryPassword }, 200, '')).headers.get('set-cookie')!.split(';')[0]!;
  }
  const { customer } = (await (await call('customers', { companyName: 'Design Studio', currency: 'NGN' }, 201, approver || cookie)).json()) as {
    customer: { id: string };
  };
  const customerId = customer.id;
  const { contact } = await send<{ contact: { id: string } }>(
    'customers/' + customerId + '/contacts',
    { firstName: 'Reader', email: 'reader@ins04.test' },
    201,
  );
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
    {
      userId: user.id,
      roleId: user.role.id,
      permissions: [
        'read',
        'place',
        'documents',
        'request',
        ...(collections === 'delivery' ? ['renew', 'correct'] : []),
        ...(collections ? ['verify', 'notify'] : []),
        ...(collections === 'commission' || collections === 'transfers' ? ['recognise', 'reviewRules'] : []),
        ...(collections === 'transfers' ? ['approve', 'settle'] : []),
        ...(collections === 'reports' ? ['export', 'renew'] : []),
        ...(collections === 'corrections' || collections === 'reports'
          ? ['correct', 'recognise', 'approve', 'settle', 'reviewRules', 'reconcile']
          : collections === 'policies'
            ? ['correct']
            : []),
      ],
    },
    {
      userId: member.id,
      roleId,
      permissions: [
        'read',
        'approve',
        'documents',
        ...(collections === 'commission' || collections === 'transfers' || collections === 'corrections' || collections === 'reports' ? ['reviewRules'] : []),
      ],
    },
  ];
  if (approverId) grants.push({ userId: approverId, roleId, permissions: ['read', 'approve'] });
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
  return {
    config,
    app,
    env,
    store,
    memory,
    renderer,
    pdfRenderer,
    call,
    send,
    cookie,
    credentials,
    workspace,
    path,
    setup,
    debit,
    list,
    cmd,
    submit,
    customerId,
    contact,
    reviewer,
    reviewerId: member.id,
    reviewerLogin: { email, password: temporaryPassword },
    approver,
    insurer,
    agreement,
    terms,
    placement,
    pdf,
    instructions,
    head,
    active,
  };
}

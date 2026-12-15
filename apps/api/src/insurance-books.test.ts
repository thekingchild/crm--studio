import { statementFixture } from '../qa/insurance-statement.js';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { createDb, runMigrations, sql, type DbClient, brokerageDeliveries, brokerageEvents, eq } from '@crm-studio/db';
import {
  newBrokerageDraft,
  type BrokerageSetup,
  type AccountingAccountDto,
  type BrokerageKind,
  type AuthSessionPayload,
  type BookPreview,
  type PaymentRoutes,
  type PeriodSnapshot,
} from '@crm-studio/shared';
import { restoreBooks } from './services/brokerage-archive.js';
import { bankAccount } from './services/payment-mapping.js';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { MemoryAuthStore } from './services/auth-store.js';
import { DrizzleAccountingStore, MemoryAccountingStore } from './services/accounting-store.js';
import { DrizzleBrokerageStore, MemoryBrokerageStore } from './services/brokerage-store.js';
import { BrokeragePostingService, policyBalances } from './services/brokerage-posting.js';
import { MemoryPaymentRepository } from './services/payment-repo.js';
import { decryptSecret, encryptSecret } from './lib/crypto.js';

async function exercise(dir: string, db?: DbClient, target?: DbClient) {
  const config = () => loadEnv({ NODE_ENV: 'test', STORAGE_LOCAL_DIR: dir, ENCRYPTION_KEY: randomUUID() });
  const env = config(),
    payments = new MemoryPaymentRepository(),
    memory = new MemoryAccountingStore(payments),
    auth = new MemoryAuthStore();
  const app = createApp(db ? { env, db } : { env, authStore: auth, paymentRepo: payments, memoryAccounting: memory });
  const store = db ? new DrizzleBrokerageStore(db) : new MemoryBrokerageStore(auth, memory, payments);
  const ledger = db ? new DrizzleAccountingStore(db) : memory;
  let cookie = '';
  async function send<T = unknown>(path: string, body?: unknown, status = 200, method = body ? 'POST' : 'GET') {
    const res = await app.request('/api/v1/' + path, { method, headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json();
    expect(res.status, path + ' ' + JSON.stringify(data).slice(0, 240)).toBe(status);
    if (!cookie) cookie = res.headers.get('set-cookie')!.split(';')[0]!;
    return data as T;
  }
  const credentials = { email: 'owner@example.test', password: 'StrongPassword1!' };
  const { workspace, user } = await send<AuthSessionPayload>(
    'auth/setup',
    {
      workspaceName: 'Book fixture',
      defaultCurrency: 'NGN',
      timezone: 'Africa/Lagos',
      adminName: 'Owner',
      adminEmail: credentials.email,
      password: credentials.password,
    },
    201,
  );
  const ws = workspace.id;
  const setup = 'brokerage/setup',
    mapping = 'accounting/payment-mapping',
    preview = 'brokerage/books/preview';
  const chart = async () => (await send<{ accounts: AccountingAccountDto[] }>('accounting/accounts')).accounts;
  const initial = await chart(),
    office = initial.find(a => a.systemKey === 'bank')!.id;
  const original = await send<{ routes: PaymentRoutes }>(mapping);
  const command = (action: string, revision: number) => ({ action, revision, requestId: randomUUID() });
  await send(setup, command('start', 0));
  const draft = {
    ...newBrokerageDraft(),
    officeAccountId: office,
    clientBank: { name: 'Test Bank', last4: '0123' },
    officeBank: { name: 'Office', last4: '1234' },
  };
  const numbers = { commissionReceivable: '1310', commissionIncome: '4300', vatPayable: '2150', withholdingRecoverable: '1520' };
  const grants = [{ userId: user.id, roleId: user.role.id, permissions: ['read', 'verify', 'recognise', 'settle', 'reconcile'] }];
  await send(setup, { ...command('save', 1), draft, grants });
  const channel = { name: 'Bank channel', bankName: 'Test-Bank', accountNumber: '0000 000 123' };
  const method = (await send<{ method: { id: string } }>('payments/offline-methods', channel, 201)).method;
  const bad = await send<BookPreview>(preview, { ...numbers, commissionIncome: '4100' });
  expect(bad.conflicts).toEqual(expect.arrayContaining(['channel', 'commissionIncome']));
  await send(setup, { ...command('provision', 2), numbers, token: bad.token }, 409);
  await send('payments/offline-methods/' + method.id, { bankName: 'Other' }, 200, 'PATCH');
  const plan = await send<BookPreview>(preview, numbers);
  expect(plan.conflicts).toEqual([]);
  expect(await chart()).toEqual(initial);
  const create = { ...command('provision', 2), numbers, token: plan.token };
  await send(setup, { ...create, numbers: { ...numbers, vatPayable: '2151' } }, 409);
  await Promise.all([send(setup, create), send(setup, create)]);
  await send(setup, { ...create, requestId: randomUUID() }, 409);
  const view = (await send(setup)) as BrokerageSetup;
  const book = view.books!;
  expect(view.revision).toBe(3);
  expect(book.clientVerified).toBe(false);
  expect(await chart()).toHaveLength(initial.length + 4);
  expect((await chart()).map(a => a.id)).not.toContain(book.clientBankId);
  // Settlements and fixed assets share this eligibility check.
  expect(bankAccount(await ledger.read(ws, 'configuration'), book.clientBankId)).toBe(false);
  expect(await send(mapping)).toEqual(original);
  await send('payments/offline-methods', channel, 409);
  await send('payments/offline-methods/' + method.id, { bankName: 'Test Bank' }, 409, 'PATCH');
  for (const id of [book.clientBankId, book.controls.commissionReceivable]) {
    await send(mapping, { revision: 0, routes: { ...original.routes, bankId: id }, reason: 'Blocked channel' }, 409, 'PUT');
    await send(
      'accounting/journals',
      {
        requestId: randomUUID(),
        postingDate: '2026-05-01',
        memo: 'Probe',
        lines: [
          { accountId: id, debitMinor: 1 },
          { accountId: office, creditMinor: 1 },
        ],
      },
      id === book.clientBankId ? 400 : 409,
    );
  }
  await send(
    'expenses',
    {
      title: 'Client account rejected',
      vendor: 'Supplier',
      amountMinor: 10,
      expenseDate: '2026-06-10',
      currency: 'NGN',
      paymentMode: 'bank_transfer',
      bankAccountId: book.clientBankId,
    },
    400,
  );
  const account = (number: string) => initial.find(a => a.number === number)!.id;
  await send(
    'accounting/assets/preview',
    {
      action: 'acquire',
      tag: 'FA-INS',
      name: 'Scanner',
      evidence: 'Invoice',
      policy: 'monthly',
      policyReference: 'Review',
      rounding: 'cumulative_half_up',
      acquiredOn: '2026-06-10',
      inService: '2026-06-10',
      lifeMonths: 2,
      costMinor: 10000,
      residualMinor: 0,
      costId: account('1740'),
      accumulatedId: account('1780'),
      expenseId: account('5110'),
      source: { kind: 'purchase', paymentId: book.clientBankId },
    },
    409,
  );
  await send(setup, { ...command('save', 3), draft: { ...draft, officeBank: { name: 'Other', last4: '1234' } } }, 409);
  await send(setup, { ...command('verifyBank', 3), bank: 'client', evidence: 'client-statement' });
  await send(setup, { ...command('verifyBank', 4), bank: 'office', evidence: 'client-statement' }, 409);
  await send(setup, { ...command('verifyBank', 4), bank: 'office', evidence: 'office-mandate' });
  expect((await send<BrokerageSetup>(setup)).books).toMatchObject({ clientVerified: true, officeVerified: true });
  await send(setup, command('activate', 5), 409);
  await send('brokerage/post', {}, 404);
  const policy = {
    id: randomUUID(),
    workspaceId: ws,
    currency: 'NGN',
    customerId: randomUUID(),
    insurerId: randomUUID(),
    premiumMinor: 100000000,
    earnedLimitMinor: 5000000,
  };
  const second = { ...policy, id: randomUUID(), insurerId: randomUUID() };
  const third = { ...policy, id: randomUUID() };
  const service = new BrokeragePostingService(store, env.ENCRYPTION_KEY, (_, __, cmd) => [policy, second, third].find(p => p.id === cmd.policyId));
  const post = (input: unknown) => service.post(ws, user.id, input);
  const movement = (kind: BrokerageKind, revision: number, amountMinor: number, policyId = policy.id) => ({
    kind,
    policyId,
    amountMinor,
    revision,
    setupRevision: 7,
    requestId: randomUUID(),
    postingDate: '2026-06-10',
    evidence: randomUUID(),
  });
  const receipt = {
    ...movement('receipt', 0, 100000000),
    document: { id: randomUUID(), version: 1, kind: 'receipt', audience: 'customer', recipientId: policy.customerId },
  };
  await expect(post(receipt)).rejects.toThrow();
  // Only the test fixture supplies a reviewed activation and authoritative placements.
  const [verified] = await store.read(ws, 1);
  const raw = JSON.parse(decryptSecret(verified!.snapshotEnc!, env.ENCRYPTION_KEY));
  delete raw.verification.office;
  const seed = (revision: number, snapshotEnc: string) =>
    store.transaction(ws, {}, tx => {
      tx.append = { ...verified!, status: 'active', revision, action: 'activate', requestId: randomUUID(), snapshotEnc };
    });
  await seed(6, encryptSecret(JSON.stringify(raw), env.ENCRYPTION_KEY));
  await expect(post({ ...receipt, setupRevision: 6 })).rejects.toThrow(/both bank/);
  await seed(7, verified!.snapshotEnc!);
  policy.currency = 'USD';
  await expect(post(receipt)).rejects.toThrow(/workspace placement/);
  policy.currency = 'NGN';
  await expect(post({ ...receipt, document: { ...receipt.document, recipientId: randomUUID() } })).rejects.toThrow(/audience/);
  const records = async () => {
    if (db)
      return {
        events: await db.select().from(brokerageEvents).where(eq(brokerageEvents.workspaceId, ws)),
        deliveries: await db.select().from(brokerageDeliveries).where(eq(brokerageDeliveries.workspaceId, ws)),
      };
    return (await memory.read(ws)).brokerage!;
  };
  const closePath = 'accounting/period-lock';
  const review = async () => {
    const { revision, snapshot } = await send<{ revision: number; snapshot: PeriodSnapshot }>(closePath + '/preview?through=2026-06-30');
    return { action: 'close', through: snapshot.through, checkBank: false, token: snapshot.token, reason: 'Month reviewed', revision, exceptionNote: '' };
  };
  const oldReview = await review();
  if (db) {
    await db.execute(sql`alter table brokerage_deliveries add constraint fail_delivery check (version < 99)`);
    await expect(post({ ...receipt, document: { ...receipt.document, version: 99 } })).rejects.toThrow();
    expect((await records()).events).toHaveLength(0);
    expect((await records()).deliveries).toHaveLength(0);
  }
  const [one, retry] = await Promise.all([post(receipt), post(receipt)]);
  expect(one).toEqual(retry);
  await send(closePath, oldReview, 409, 'PUT');
  expect((await records()).deliveries).toHaveLength(1);
  expect((await ledger.read(ws)).journals.size).toBe(0);
  const cash = await send<{ openingMinor: number; openingAccounts: { id: string }[] }>('accounting/cash-forecast', {
    currency: 'NGN',
    days: 30,
    delayDays: 0,
    collectionBps: 10000,
    openingMinor: null,
  });
  expect(cash.openingMinor).toBe(0);
  expect(cash.openingAccounts.map(a => a.id)).not.toContain(book.clientBankId);
  expect(await send('accounting/budgets?month=2026-06&currency=NGN&basis=native')).toMatchObject({ postings: [] });
  await expect(post({ ...receipt, amountMinor: 1 })).rejects.toThrow(/already used/);
  await expect(post({ ...receipt, requestId: randomUUID(), document: undefined, evidence: receipt.evidence.toUpperCase() })).rejects.toThrow(/Duplicate/);
  await expect(post(movement('remittance', 0, 1, second.id))).rejects.toThrow(/Insufficient/);
  const earn = movement('commission', 1, 5000000);
  if (db) {
    await db.execute(sql`alter table brokerage_events add constraint fail_after_journal check (kind <> 'commission')`);
    await expect(post(earn)).rejects.toThrow();
    await db.execute(sql`alter table brokerage_events drop constraint fail_after_journal`);
  } else {
    // Fail after staging the same journal write, before publishing either book.
    const originalTransaction = store.transaction.bind(store);
    store.transaction = (ws, lookup, decide) =>
      originalTransaction(ws, lookup, tx => {
        decide(tx);
        expect(tx.ledger.journals.size).toBe(1);
        throw new Error('injected failure');
      });
    await expect(post(earn)).rejects.toThrow('injected failure');
    store.transaction = originalTransaction;
  }
  expect((await ledger.read(ws)).journals.size).toBe(0);
  expect((await records()).events).toHaveLength(1);
  const [first, again] = await Promise.all([post(earn), post(earn)]);
  expect(first.id).toBe(again.id);
  const balances = async (id: string) => policyBalances((await records()).events.filter(e => e.policyId === id));
  expect(await balances(policy.id)).toMatchObject({ clientBank: 100000000, insurerPayable: 95000000, dueToOffice: 5000000 });
  await post(movement('transfer', 2, 5000000));
  await expect(post(movement('remittance', 3, 95000001))).rejects.toThrow();
  await post(movement('remittance', 3, 95000000));
  await post(movement('receipt', 0, 100000000, second.id));
  await post(movement('commission', 1, 5000000, second.id));
  await post(movement('remittance', 2, 95000000, second.id));
  expect(await balances(second.id)).toMatchObject({ clientBank: 5000000, insurerPayable: 0, dueToOffice: 5000000 });
  await post(movement('transfer', 3, 5000000, second.id));
  expect(await balances(policy.id)).toMatchObject({ clientBank: 0, insurerPayable: 0, dueToOffice: 0 });
  expect(await balances(second.id)).toEqual(await balances(policy.id));
  const journals = [...(await ledger.read(ws)).journals.values()];
  expect(journals).toHaveLength(4);
  for (const j of journals) {
    expect(j.lines.reduce((n, l) => n + l.debitMinor - l.creditMinor, 0)).toBe(0);
    expect(j.sourceType).toBe('brokerage');
    expect(JSON.stringify(j)).not.toContain(policy.id);
  }
  expect((await chart()).find(a => a.id === office)?.balanceMinor).toBe(10000000);
  expect(await send(mapping)).toEqual(original);
  const migrationPassphrase = randomUUID();
  const { run } = await send<{ run: { id: string } }>('backups/run', { includeSecrets: true, migrationPassphrase }, 201);
  const bytes = Buffer.from(await (await app.request('/api/v1/backups/' + run.id + '/download', { headers: { cookie } })).arrayBuffer());
  const archive = gunzipSync(bytes).toString();
  expect(archive).not.toContain('client-statement');
  const { tables } = JSON.parse(archive);
  expect(tables.brokerage_events).toHaveLength(8);
  tables.brokerage_events[0].lines[0].debitMinor++;
  expect(() => restoreBooks(tables)).toThrow(/archive/);
  const restoredMemory = new MemoryAccountingStore();
  const fresh = createApp({ env: config(), db: target, memoryAccounting: restoredMemory });
  const restore = await fresh.request('/api/v1/auth/setup/restore', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ archiveBase64: bytes.toString('base64'), migrationPassphrase }),
  });
  expect(restore.status, await restore.clone().text()).toBe(201);
  const restored = target ? await new DrizzleAccountingStore(target).read(ws) : await restoredMemory.read(ws);
  expect(restored.journals.size).toBe(4);
  expect(target ? (await target.select().from(brokerageEvents)).length : restored.brokerage?.events.length).toBe(8);
  expect(target ? (await target.select().from(brokerageDeliveries)).length : restored.brokerage?.deliveries.length).toBe(1);
  await post(movement('receipt', 0, 100000000, third.id));
  await (await statementFixture(send, book.clientBankId, '2026-06-10', [3000000, -2000000])).sign();
  await (await statementFixture(send, office, '2026-06-10', [100000], true)).sign();
  const decision = await review();
  const contested = movement('commission', 1, 5000000, third.id);
  const [posted, closed] = await Promise.all([
    post(contested).then(
      () => true,
      (err: Error) => {
        expect(err.message).toMatch(/closed period/);
        return false;
      },
    ),
    app.request('/api/v1/' + closePath, { method: 'PUT', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(decision) }),
  ]);
  expect(closed.status).toBe(posted ? 409 : 200);
  if (posted) await send(closePath, await review(), 200, 'PUT');
  expect((await ledger.read(ws)).journals.size).toBe(posted ? 5 : 4);
  expect((await records()).events.length).toBe(posted ? 10 : 9);
  await expect(post(movement('remittance', posted ? 2 : 1, 1, third.id))).rejects.toThrow(/closed period/);
  expect(await post(receipt)).toEqual(one);
}
it('INS03 isolates and restores both books in memory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ins03-'));
  try {
    await exercise(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);
const cluster = process.env.INS01_POSTGRES;
it.skipIf(!cluster)(
  'INS03 shares the PostgreSQL period lock and rolls back failed journal and delivery writes',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ins03-'));
    const url = cluster + '/ins03_books',
      fresh = cluster + '/ins03_restore';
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

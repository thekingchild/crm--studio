import { randomUUID } from 'node:crypto';
import { it, expect } from 'vitest';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { MemoryAccountingStore } from './services/accounting-store.js';
import { AccountingService } from './services/accounting-service.js';
import { MemoryPaymentRepository } from './services/payment-repo.js';
import type { PeriodIssue } from '@crm-studio/shared';

const through = '2026-06-30';
const path = 'accounting/period-lock';
it('binds close decisions to the reviewed period, requires separate reopening rights and retains previous snapshots', async () => {
  const paymentRepo = new MemoryPaymentRepository();
  const app = createApp({ env: loadEnv({ NODE_ENV: 'test' }), paymentRepo });
  let cookie = '';
  async function send(url: string, body?: unknown, status = 200, auth = cookie) {
    const res = await app.request('/api/v1/' + url, {
      method: !body ? 'GET' : url === path ? 'PUT' : 'POST',
      headers: { cookie: auth, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    expect(res.status, JSON.stringify(data).slice(0, 220)).toBe(status);
    return { data, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '' };
  }
  const owner = await send(
    'auth/setup',
    {
      workspaceName: 'Period fixture',
      adminName: 'Owner',
      adminEmail: 'owner@example.test',
      password: 'StrongPassword1!',
      timezone: 'Africa/Lagos',
      defaultCurrency: 'NGN',
    },
    201,
  );
  cookie = owner.cookie;
  await send(path, undefined, 401, '');
  const ws = (await send('auth/me')).data.workspace.id;
  const { role } = (await send('roles', { name: 'Journal poster', permissions: ['accounting:read', 'accounting:post'] }, 201)).data;
  const email = 'poster@example.test';
  const { temporaryPassword } = (await send('members/invite', { name: 'Poster', email, roleId: role.id }, 201)).data;
  const poster = (await send('auth/login', { email, password: temporaryPassword }, 200, '')).cookie;
  const preview = async (date = through, bank = false, auth = cookie) =>
    (await send(path + '/preview?through=' + date + '&bank=' + (bank ? '1' : '0'), undefined, 200, auth)).data;
  const command = ({ snapshot, revision }: Awaited<ReturnType<typeof preview>>) => ({
    action: 'close',
    revision,
    token: snapshot.token,
    checkBank: snapshot.checkBank,
    through: snapshot.through,
    reason: 'Review complete',
    exceptionNote: '',
  });
  const empty = await preview();
  await send(path + '/preview?through=' + through + '&bank=1', undefined, 403, poster);
  const accounts = (await send('accounting/accounts')).data.accounts;
  const account = (key: string) => accounts.find((a: { systemKey: string }) => a.systemKey === key).id;
  const makeDraft = () => ({
    postingDate: through,
    requestId: randomUUID(),
    memo: 'Invoice accrual',
    lines: [
      { accountId: account('bank'), debitMinor: 19000 },
      { accountId: account('revenue'), creditMinor: 19000 },
    ],
  });
  const { journal } = (await send('accounting/journals', makeDraft(), 201)).data;
  const draft = await preview();
  expect(draft.snapshot.issues[0]).toMatchObject({ kind: 'draft', id: journal.id });
  await send(path, command(draft), 409);
  await send('accounting/journals/' + journal.id + '/post', {});
  await send(path, command(empty), 409);
  const ready = await preview();
  const payment = {
    invoiceId: randomUUID(),
    customerId: randomUUID(),
    provider: 'paystack',
    method: 'paystack',
    status: 'pending',
    currency: 'NGN',
    amountMinor: 900,
    paymentDate: through,
    reference: 'SECRET-REF',
  } as const;
  await paymentRepo.createPayment({ ...payment, workspaceId: ws });
  await paymentRepo.createPayment({ ...payment, reference: 'OTHER', workspaceId: randomUUID() });
  await paymentRepo.createPayment({ ...payment, reference: 'FUTURE', workspaceId: ws, paymentDate: '2026-07-01' });
  await send(path, command(ready), 409);
  const checked = await preview();
  expect(checked.snapshot.issues).toHaveLength(1);
  expect(checked.snapshot.issues[0]).toMatchObject({ kind: 'payment', reference: 'SECRET-REF' });
  expect(JSON.stringify(await preview(through, false, poster))).not.toContain('SECRET-REF');
  await send(path, command(checked), 400);
  const payload = { ...command(checked), exceptionNote: 'Wait for provider callback' };
  const close = (await send(path, payload)).data;
  expect(close.decision).toMatchObject({ actorName: 'Owner', action: 'close', revision: 1, through, exceptionNote: payload.exceptionNote });
  await send(path, payload, 409);
  await send('accounting/journals', makeDraft(), 409);
  const original = (await send(path + '/snapshots/1')).data.snapshot;
  expect(original).toMatchObject({ journalCount: 1, debitMinor: 19000, creditMinor: 19000, through });
  expect(JSON.stringify((await send(path + '/snapshots/1', undefined, 200, poster)).data)).not.toContain('SECRET-REF');
  const reopen = { action: 'reopen', through: null, revision: 1, reason: 'Missing accrual' };
  await send(path, reopen, 403, poster);
  await send(path, { through: null, reason: 'Legacy request' }, 400);
  await send(path, { ...reopen, reason: ' ' }, 400);
  await send(path, { ...reopen, through: '2026-03-31' }, 409);
  await send(path, reopen);
  await send(path, reopen, 409);
  const extra = (await send('accounting/journals', makeDraft(), 201)).data.journal;
  await send('accounting/journals/' + extra.id + '/post', {});
  await send(path, { ...command(await preview()), exceptionNote: payload.exceptionNote });
  expect((await send(path + '/snapshots/1')).data.snapshot).toEqual(original);
  expect((await send(path + '/snapshots/3')).data.snapshot.debitMinor).toBe(38000);
  await send(path + '/snapshots/2', undefined, 404);
  const july = await preview('2026-07-31');
  expect(july.snapshot.balances.find((r: { number: string }) => r.number === '1201').openingMinor).toBe(38000);
  await send(path, { ...command(july), exceptionNote: 'Carry over' });
  expect((await send(path)).data.reopenTo).toBe(through);
  await send(path, { ...reopen, revision: 4 }, 409);
  await send(path, { ...reopen, revision: 4, through });
  expect((await send(path)).data).toMatchObject({ closedThrough: through, revision: 5 });
});

it('checks each journal, carries open statements optionally and never drains pending events in preview', async () => {
  const store = new MemoryAccountingStore();
  const service = new AccountingService(store);
  const workspace = { id: randomUUID(), defaultCurrency: 'NGN' };
  const actor = { id: randomUUID(), name: 'Reviewer' };
  const { accounts } = await service.chart(workspace, through);
  const bank = accounts.find(a => a.systemKey === 'bank')!;
  const revenue = accounts.find(a => a.systemKey === 'revenue')!;
  const id = randomUUID();
  await store.change(workspace.id, state => {
    state.statements.set(id, {
      workspaceId: workspace.id,
      id,
      accountId: bank.id,
      currency: 'NGN',
      from: '2026-06-01',
      to: through,
      openingMinor: 0,
      closingMinor: 0,
      source: 'csv',
      sourceHash: 'hash',
      fingerprint: 'test',
      importedAt: new Date().toISOString(),
      importedBy: actor.id,
      status: 'open',
      version: 1,
      lines: [],
      history: [],
    });
    state.events.set(id, {
      workspaceId: workspace.id,
      id,
      voucher: 'LATE',
      sourceId: id,
      sourceType: 'payment',
      postingDate: through,
      currency: 'NGN',
      exchangeRateMicros: null,
      createdAt: new Date().toISOString(),
      processedAt: null,
      effectivePostingDate: null,
      error: null,
      effects: [
        { account: 'bank', amount: '10' },
        { account: 'revenue', amount: '-10' },
      ],
    });
  });
  const check = async (bank = true) => (await service.previewPeriod(workspace, through, bank)).snapshot;
  const close = async () =>
    service.decidePeriod(workspace, actor, {
      action: 'close',
      through,
      revision: 0,
      reason: 'Checked',
      exceptionNote: 'Investigate statement',
      checkBank: true,
      token: (await check()).token,
    });
  expect((await check()).issues.map((i: PeriodIssue) => i.kind).sort()).toEqual(['posting', 'statement']);
  expect((await check(false)).issues).toHaveLength(1);
  await expect(close()).rejects.toThrow(/pending source/);
  expect((await service.processEvents(workspace)).posted).toBe(1);
  await store.change(workspace.id, state => {
    const row = state.journals.get(id)!;
    for (const delta of [-1, 1]) {
      const key = randomUUID();
      state.journals.set(key, {
        ...row,
        id: key,
        lines: [
          { accountId: bank.id, debitMinor: 10 + delta, creditMinor: 0 },
          { accountId: revenue.id, creditMinor: 10, debitMinor: 0 },
        ],
      });
    }
  });
  const snapshot = await check();
  expect(snapshot.debitMinor).toBe(snapshot.creditMinor);
  expect(snapshot.issues.filter(i => i.kind === 'imbalance')).toHaveLength(2);
  await expect(close()).rejects.toThrow(/imbalances/);
});

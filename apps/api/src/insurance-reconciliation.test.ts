import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { gunzipSync } from 'node:zlib';
import { it, expect } from 'vitest';
import { accountingJournals, eq, createDb, runMigrations, type DbClient } from '@crm-studio/db';
import type { ClientReport, PeriodSnapshot, Reconciliation } from '@crm-studio/shared';
import { settlementFixture } from '../qa/insurance-settlement.js';
import { statementFixture, statementCsv } from '../qa/insurance-statement.js';
import { createApp } from './app.js';

async function exercise(dir: string, db?: DbClient, target?: DbClient) {
  const { send, call, store, memory, workspace, today, getState, place, transfers, request, draft, approve, evidence, reviewer, config, credentials } =
    await settlementFixture(dir, db, true);
  const { clientBankId, officeAccountId } = (await store.book(workspace.id))!;
  const period = 'accounting/period-lock',
    report = 'brokerage/reconciliation?through=' + today;
  const preview = () => send<{ revision: number; snapshot: PeriodSnapshot }>(period + '/preview?through=' + today + '&bank=0');
  const close = async ({ revision, snapshot }: Awaited<ReturnType<typeof preview>>, status: number) =>
    call(
      period,
      {
        action: 'close',
        through: today,
        checkBank: false,
        token: snapshot.token,
        reason: 'Verified period',
        revision,
        exceptionNote: 'A note cannot bypass a blocker',
      },
      status,
      undefined,
      'PUT',
    );
  expect((await preview()).snapshot).not.toHaveProperty('client');
  const a = await place(),
    b = await place();
  for (const id of [a, b]) {
    const pay = await request(draft('transfer', [id, 5000000]));
    await approve(pay);
    await send(transfers, evidence(pay, 'OFFICE-' + id));
  }
  const remit = await request(draft('remittance', [a, 40000000]));
  await approve(remit);
  await send(transfers, evidence(remit, 'SPLIT-REMIT'));
  const initial = await getState();
  const receipt = initial.find(e => e.policyId === a && e.kind === 'receipt')!;
  await call(report, undefined, 403, reviewer);
  await call('brokerage/statements/preview', statementCsv(officeAccountId, today, [1]), 400);
  await call('accounting/statements/preview', statementCsv(clientBankId, today, [1]), 400);
  const missing = await statementFixture(send, clientBankId, today, [2000000, -100000]);
  const partial = await missing.match();
  expect(partial).toMatchObject({ unmatchedLedger: 1, canSign: false, differenceMinor: 40000000 });
  await missing.act(partial.statement.version, { kind: 'sign' }, 409);
  await close(await preview(), 409);
  let review = partial;
  for (const m of partial.matches) review = await missing.act(review.statement.version, { kind: 'undo', matchId: m.id, reason: 'Correct import' });
  await missing.act(review.statement.version, { kind: 'void', reason: 'Missing debit' });
  const client = await statementFixture(send, clientBankId, today, [2000000, -100000, -400000]);
  const line = (await client.get()).lines[0]!;
  await client.act(1, { kind: 'flag', lineId: line.id, reason: 'Verify payer' });
  await client.act(1, { kind: 'resolve', lineId: line.id, reason: 'Stale' }, 409);
  await client.act(2, { kind: 'resolve', lineId: line.id, reason: 'Payer verified' });
  const signed = await client.sign();
  expect(signed.matches).toHaveLength(5);
  expect(signed.ledger.map(r => r.voucher)).toContain('SPLIT-REMIT');
  expect(signed.statement.status).toBe('signed');
  expect((await client.commit()).statement.status).toBe('signed');
  expect((await getState()).length).toBe(initial.length);
  await call('accounting/statements/' + client.statement.id, undefined, 404);
  const unpaired = await preview();
  expect(unpaired.snapshot.client?.exceptions.map(e => e.kind)).toEqual(['office', 'office']);
  await close(unpaired, 409);
  const office = await statementFixture(send, officeAccountId, today, [100000], true);
  const signedOffice = await office.sign();
  expect(signedOffice.matches).toHaveLength(2);
  const data = await send<ClientReport>(report);
  expect(data).toMatchObject({ heldMinor: 150000000, insurerMinor: 150000000, officeMinor: 0, unappliedMinor: 0, differenceMinor: 0, exceptions: [] });
  expect(data.insurers[0]).toMatchObject({ openingMinor: 0, closingMinor: 150000000 });
  expect(data.obligations.find(o => o.policyId === a)).toMatchObject({
    account: 'insurerPayable',
    sourceId: receipt.id,
    amountMinor: 55000000,
    dueOn: '2026-06-30',
  });
  expect(data.links.map(l => [l.clientStatement, l.officeStatement])).toEqual(Array(2).fill([client.statement.id, office.statement.id]));
  expect(data.trial.reduce((n, r) => n + r.debitMinor - r.creditMinor, 0)).toBe(0);
  const transfer = initial.find(e => e.kind === 'transfer')!;
  // Break only the source link. Both bank balances still agree.
  const relink = async (sourceId: string) => {
    const id = transfer.journalId!;
    if (db) await db.update(accountingJournals).set({ sourceId }).where(eq(accountingJournals.id, id));
    else await memory.change(workspace.id, s => s.journals.set(id, { ...s.journals.get(id)!, sourceId }));
  };
  await relink(randomUUID());
  const broken = await preview();
  expect(broken.snapshot.client?.exceptions).toContainEqual(expect.objectContaining({ kind: 'link', sourceId: transfer.id }));
  await close(broken, 409);
  await relink(transfer.id);
  const ready = await preview();
  expect(ready.snapshot.issues).toEqual([]);
  await close(unpaired, 409);
  const reopened = await client.act(signed.statement.version, { kind: 'reopen', reason: 'Recheck statement' });
  await close(ready, 409);
  const final = await client.act(reopened.statement.version, { kind: 'sign' });
  const cleared = await preview();
  await close(cleared, 200);
  await client.act(final.statement.version, { kind: 'reopen', reason: 'Too early' }, 409);
  await office.act(signedOffice.statement.version, { kind: 'reopen', reason: 'Too early' }, 409);
  const saved = period + '/snapshots/1';
  expect(((await (await call(saved, undefined, 200, reviewer)).json()) as { snapshot: PeriodSnapshot }).snapshot).not.toHaveProperty('client');
  expect((await send<{ snapshot: PeriodSnapshot }>(saved)).snapshot).toEqual(cleared.snapshot);
  const next = new Date(Date.parse(today) + 86400000).toISOString().slice(0, 10);
  const follow = await send<{ snapshot: PeriodSnapshot }>(period + '/preview?through=' + next);
  expect(follow.snapshot.client?.obligations).toEqual(cleared.snapshot.client?.obligations);
  expect(follow.snapshot.client?.trial.find(r => r.account === 'clientBank')).toMatchObject({ openingMinor: 150000000, debitMinor: 0, creditMinor: 0 });
  await call(period, { action: 'reopen', revision: 1, through: null, reason: 'New evidence' }, 200, undefined, 'PUT');
  await client.act(final.statement.version, { kind: 'reopen', reason: 'Check evidence again' });
  expect((await send<{ snapshot: PeriodSnapshot }>(saved)).snapshot).toEqual(cleared.snapshot);
  const migrationPassphrase = randomUUID();
  const { run } = await send<{ run: { id: string } }>('backups/run', { includeSecrets: true, migrationPassphrase }, 201);
  const bytes = Buffer.from(await (await call('backups/' + run.id + '/download')).arrayBuffer());
  const tables = JSON.parse(gunzipSync(bytes).toString()).tables;
  expect(tables.brokerage_statements).toHaveLength(2);
  expect(JSON.stringify(tables.brokerage_statements)).not.toContain('Private match');
  const fresh = createApp({ env: config(), db: target });
  const post = (route: string, body: object) =>
    fresh.request('/api/v1/auth/' + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const restore = await post('setup/restore', { archiveBase64: bytes.toString('base64'), migrationPassphrase });
  expect(restore.status, await restore.clone().text()).toBe(201);
  const cookie = (await post('login', credentials)).headers.get('set-cookie')!.split(';')[0]!;
  const get = async <T>(path: string) => (await fresh.request('/api/v1/' + path, { headers: { cookie } })).json() as Promise<T>;
  expect((await get<Reconciliation>(client.url)).matches).toHaveLength(5);
  expect((await get<Reconciliation>(office.url)).statement.status).toBe('signed');
  expect((await get<{ snapshot: PeriodSnapshot }>(saved)).snapshot.client?.insurerMinor).toBe(150000000);
}

it('INS09 checks both statement histories and freezes outstanding balances in memory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ins09-'));
  try {
    await exercise(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60000);
const cluster = process.env.INS01_POSTGRES;
it.skipIf(!cluster)(
  'INS09 reconciles, closes, reopens and restores on PostgreSQL',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ins09-db-'));
    const url = cluster + '/ins09_reconciliation',
      fresh = cluster + '/ins09_restore';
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
  120000,
);

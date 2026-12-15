import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { createDb, runMigrations, sql, type DbClient } from '@crm-studio/db';
import { collectionDeadlines, collectionTotals, type PolicyRegister } from '@crm-studio/shared';
import { createApp } from './app.js';
import { placementFixture } from '../qa/insurance-placement.js';
import { policyBalances } from './services/brokerage-posting.js';
import { restoreBooks, restoreCollections } from './services/brokerage-archive.js';

it('INS05 counts elapsed hours and provisional working and calendar dates independently', () => {
  const inputs = { receivedAt: '2026-12-03T23:30:00Z', coverEffectiveOn: null, coverDueOn: null, holidays: [] };
  expect(collectionDeadlines(inputs, 'Africa/Lagos')).toMatchObject({
    noticeDueAt: '2026-12-05T23:30:00.000Z',
    anchor: '2026-12-04',
    working: '2027-01-01',
    calendar: '2027-01-03',
    alertOn: '2027-01-01',
    missingCoverDates: true,
  });
  expect(
    collectionDeadlines(
      { ...inputs, coverEffectiveOn: '2026-12-05', coverDueOn: '2026-12-07', holidays: ['2026-12-25', '2026-12-28', '2027-01-01'] },
      'Africa/Lagos',
    ),
  ).toMatchObject({ anchor: '2026-12-07', working: '2027-01-07', calendar: '2027-01-06', alertOn: '2027-01-06', missingCoverDates: false });
});
async function exercise(dir: string, db?: DbClient, target?: DbClient) {
  const { active, workspace, store, renderer, call, send, cmd, reviewer, list, submit, pdf, config, pdfRenderer, credentials, env } = await placementFixture(
    dir,
    db,
    true,
  );
  const path = 'brokerage/collections';
  const policy = async () => {
    const p = await submit({ ...active, requestId: randomUUID() });
    await submit({ ...cmd('issue', 1), policyId: p.id, setupRevision: 7 });
    return { policyId: p.id, policyRevision: 2 };
  };
  const full = await policy(),
    split = await policy(),
    excess = await policy();
  const all = () => store.transaction(workspace.id, { register: true }, tx => tx.events);
  const post = (body: object, status = 200) => send<{ id: string; revision: number; receipt?: string; credit?: string }>(path, body, status);
  const proof = (reference: string, amountMinor: number, placement: typeof full | null = full) => ({
    ...cmd('recordProof', 0),
    setupRevision: 7,
    placement,
    bank: {
      reference,
      amountMinor,
      valueDate: '2026-06-03',
      proof: 'Private deposit file',
      timing: { receivedAt: '2026-06-02T09:00:00Z', coverEffectiveOn: null, coverDueOn: null, holidays: ['2026-06-12'] },
    },
  });
  const change = (action: string, collectionId: string, revision: number) => ({ ...cmd(action, revision), collectionId, setupRevision: 7 });
  const verify = (id: string) => ({ ...change('verify', id, 1), verification: 'Private statement row' });
  const view = async (id: string) => (await list()).collections.find(c => c.id === id)!;
  const receipt = (id: string) => path + '/' + id + '/receipt.pdf',
    notice = (id: string) => path + '/' + id + '/notice.pdf';
  const initial = proof('Bank-01', 100000000);
  await post({ ...initial, setupRevision: 6 }, 409);
  await post({ ...initial, placement: { ...full, policyId: randomUUID() } }, 403);
  await post(proof('Bank-00', 0), 400);
  await call(path, initial, 403, reviewer);
  const pending = await post(initial);
  expect(await post(initial)).toEqual(pending);
  expect(await view(pending.id)).toMatchObject({ state: 'pending', allocatedMinor: 0, missed: true, timing: initial.bank.timing, remittanceAlert: true });
  expect(await all()).toHaveLength(0);
  await call(receipt(pending.id), undefined, 409);
  await post(proof(' BANK- 01 ', 100000000), 409);
  const check = verify(pending.id);
  await call(path, check, 403, reviewer);
  if (db) {
    await db.execute(sql`alter table brokerage_collections add constraint fail_after_post check (action <> 'verify')`);
    await post(check, 503);
    expect(await all()).toHaveLength(0);
    expect((await view(pending.id)).state).toBe('pending');
    await db.execute(sql`alter table brokerage_collections drop constraint fail_after_post`);
  }
  const [one, two] = await Promise.all([post(check), post(check)]);
  expect(one).toEqual(two);
  expect(one).toMatchObject({ receipt: 'PR-0001', credit: 'ICN-0001' });
  await post(verify(one.id), 409);
  await post({ ...check, verification: 'Other proof' }, 409);
  await post(proof('BANK-01', 1), 409);
  const before = await all();
  expect(before).toHaveLength(1);
  expect(policyBalances(before)).toMatchObject({ clientBank: 100000000, received: 100000000, earned: 0, insurerPayable: 100000000, unapplied: 0 });
  const debt = await view(one.id);
  expect(debt).toMatchObject({
    state: 'prepared',
    remainingMinor: 0,
    lateVerification: true,
    missed: true,
    escalated: true,
    remittanceAlert: true,
    deadlines: { noticeDueAt: '2026-06-04T09:00:00.000Z', missingCoverDates: true },
  });
  expect(((await (await call('brokerage/policies', undefined, 200, reviewer)).json()) as PolicyRegister).collections).toHaveLength(0);
  await call(receipt(one.id), undefined, 403, reviewer);
  await call(notice(one.id), undefined, 403, reviewer);
  const client = await pdf(await call(receipt(one.id)));
  for (const str of ['PR-0001', 'DN-0001', '1,000,000.00', '2026-06-03', 'Premium outstanding']) expect(client).toContain(str);
  expect(client).not.toMatch(/commission|deduction|Private|BANK-01|ICN-/i);
  const recipientId = (await list()).insurers[0]!.recipients[0]!.id;
  const log = (action: string, revision: number) => ({
    ...change(action, one.id, revision),
    at: new Date().toISOString(),
    evidence: 'Private delivery evidence',
    ...(action === 'dispatch' ? { channel: 'email' } : {}),
  });
  await post(log('dispatch', 2), 409);
  await post({ ...change('review', one.id, 2), recipientId: randomUUID() }, 403);
  await post({ ...change('review', one.id, 2), recipientId });
  if (!db) {
    renderer.failed = true;
    await call(notice(one.id), undefined, 503);
    renderer.failed = false;
  }
  const insurer = await pdf(await call(notice(one.id)));
  for (const str of ['ICN-0001', 'Written notice', 'risk@ins04.test', 'Design Studio', '1,000,000.00', '50,000.00', '950,000.00', '5%', 'Settlement pending'])
    expect(insurer).toContain(str);
  expect(insurer).not.toMatch(/Private|0000000123/);
  await post(log('dispatch', 3));
  await post(log('failed', 4));
  expect(await view(one.id)).toMatchObject({ state: 'failed', escalated: true });
  await post(log('dispatch', 5));
  await post(log('delivered', 6));
  expect(await view(one.id)).toMatchObject({ state: 'delivered', missed: true, deadlines: debt.deadlines });
  expect(await all()).toEqual(before);
  expect(await post(check)).toEqual(one);
  const first = await post(proof('Bank-02', 40000000, split));
  await post(verify(first.id));
  expect(await view(first.id)).toMatchObject({ allocatedMinor: 40000000, remainingMinor: 60000000, receipt: 'PR-0002', credit: 'ICN-0002' });
  const second = await post(proof('Bank-03', 60000000, split));
  await post(verify(second.id));
  expect(await view(second.id)).toMatchObject({ allocatedMinor: 60000000, remainingMinor: 0, receipt: 'PR-0003', credit: 'ICN-0003' });
  expect(collectionTotals((await list()).collections, split.policyId)).toMatchObject({ received: 100000000, outstanding: 2 });
  const unmatched = await post(proof('Bank-04', 1000000, null));
  await post(verify(unmatched.id));
  expect(await view(unmatched.id)).toMatchObject({ state: 'unmatched', escalated: true, reviewMinor: 1000000, remittanceAlert: true });
  await call(notice(unmatched.id), undefined, 403);
  expect(policyBalances(await all())).toMatchObject({ unapplied: 1000000, clientBank: 201000000 });
  const allocate = { ...change('allocate', unmatched.id, 2), ...excess };
  await post(allocate);
  await post({ ...allocate, requestId: randomUUID() }, 409);
  expect(policyBalances(await all())).toMatchObject({ unapplied: 0, clientBank: 201000000, insurerPayable: 201000000 });
  const over = await post(proof('Bank-05', 99000001, excess));
  await post(verify(over.id));
  expect(await view(over.id)).toMatchObject({ allocatedMinor: 99000000, reviewMinor: 1, escalated: true, remainingMinor: 0 });
  expect(await pdf(await call(receipt(over.id)))).toContain('990,000.01');
  const balance = policyBalances(await all());
  expect(balance).toMatchObject({ clientBank: 300000001, insurerPayable: 300000000, received: 300000000, earned: 0, dueToOffice: 0, unapplied: 1 });
  expect((await all()).every(e => !e.journalId)).toBe(true);
  const migrationPassphrase = randomUUID();
  const backup = async (includeSecrets: boolean) => {
    const { run } = await send<{ run: { id: string } }>('backups/run', { includeSecrets, ...(includeSecrets ? { migrationPassphrase } : {}) }, 201);
    const bytes = Buffer.from(await (await call('backups/' + run.id + '/download')).arrayBuffer());
    const json = gunzipSync(bytes).toString();
    expect(json).not.toMatch(/Private deposit|Bank-01|Private statement|Private delivery/);
    return { bytes, tables: JSON.parse(json).tables };
  };
  const { tables } = await backup(false);
  expect(tables.brokerage_collections.every((row: { snapshotEnc: unknown }) => row.snapshotEnc === null)).toBe(true);
  const rows = tables.brokerage_collections.map((r: { createdAt: string }) => ({ ...r, createdAt: new Date(r.createdAt) }));
  expect(restoreCollections(tables, workspace.id, rows, env.ENCRYPTION_KEY)).toHaveLength(rows.length);
  rows.find((r: { receipt: string }) => r.receipt === 'PR-0001').eventId = null;
  expect(() => restoreCollections(tables, workspace.id, rows, env.ENCRYPTION_KEY)).toThrow();
  tables.brokerage_events.find((e: { kind: string }) => e.kind === 'allocation').originId = randomUUID();
  expect(() => restoreBooks(tables)).toThrow();
  const { bytes } = await backup(true);
  const fresh = createApp({ env: config(), db: target, pdfRenderer });
  const freshPost = (route: string, input: object) =>
    fresh.request('/api/v1/auth/' + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) });
  const restore = await freshPost('setup/restore', { archiveBase64: bytes.toString('base64'), migrationPassphrase });
  expect(restore.status, await restore.clone().text()).toBe(201);
  const cookie = (await freshPost('login', credentials)).headers.get('set-cookie')!.split(';')[0]!;
  const get = (url: string) => fresh.request('/api/v1/' + url, { headers: { cookie } });
  const duplicate = await fresh.request('/api/v1/' + path, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify(proof(' BANK- 01 ', 100000000)),
  });
  expect(duplicate.status).toBe(409);
  expect(await pdf(await get(notice(one.id)))).toEqual(insurer);
  expect(((await (await get('brokerage/policies')).json()) as PolicyRegister).collections.find(c => c.id === one.id)).toMatchObject({
    state: 'delivered',
    log: (await view(one.id)).log,
  });
  if (!db) {
    const other = await placementFixture(dir, undefined, true);
    expect(other.workspace.id).not.toBe(workspace.id);
    await other.send('backups/restore', { archiveBase64: bytes.toString('base64'), migrationPassphrase });
    const rejected = await other.call(path, proof('BANK-01', 100000000), 409);
    expect(await rejected.text()).toContain('Bank reference already recorded');
  }
}
it('INS05 separates verification, allocation and notice delivery in memory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ins05-'));
  try {
    await exercise(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);
const cluster = process.env.INS01_POSTGRES;
it.skipIf(!cluster)(
  'INS05 restores held funds, receipts and insurer notices on PostgreSQL',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ins05-'));
    const url = cluster + '/ins05_collections',
      fresh = cluster + '/ins05_restore';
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

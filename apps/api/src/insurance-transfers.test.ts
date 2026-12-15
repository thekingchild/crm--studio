import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { gunzipSync } from 'node:zlib';
import { it, expect, vi } from 'vitest';
import { createDb, runMigrations, sql, type DbClient } from '@crm-studio/db';
import { type PolicyRegister, type TransferPreview } from '@crm-studio/shared';
import { settlementFixture } from '../qa/insurance-settlement.js';
import { createApp } from './app.js';
import { restoreBooks, restoreTransfers } from './services/brokerage-archive.js';
import { policyBalances } from './services/brokerage-posting.js';

async function exercise(dir: string, db?: DbClient, target?: DbClient) {
  const {
    send,
    call,
    list,
    reviewer,
    active,
    submit,
    workspace,
    config,
    credentials,
    insurer,
    env,
    pdf,
    renderer,
    transfers,
    today,
    action,
    getState,
    place,
    preview,
    draft,
    quote,
    request,
    review,
    approve,
    evidence,
    balance,
    advice,
  } = await settlementFixture(dir, db);
  type Request = { id: string; revision: number; advice?: string };
  const a = await place(),
    b = await place();
  const partial = draft('remittance', [a, 40000000]);
  const office = draft('transfer', [a, 5000000]);
  const q = await send<TransferPreview>(preview, partial);
  expect(q.allocations[0]).toMatchObject({ remainingMinor: 55000000, feeMinor: 5000000, vatMinor: 348837 });
  expect(q.beneficiary).toContain('••••0000');
  await call(preview, partial, 403, reviewer);
  await call(preview, draft('transfer', [a, 1], [b, 1]), 400);
  await call(preview, draft('remittance', [a, 1], [a, 1]), 400);
  await call(transfers, { ...(await quote(partial)), ...draft('remittance', [a, 1]) }, 409);
  const stale = await request(partial);
  await submit({
    ...action('beneficiary', 2),
    insurerId: insurer.id,
    beneficiary: { bank: 'Private Bank', accountNumber: '1111100000', accountName: 'Private insurer' },
    reason: 'Changed routing',
  });
  await call(transfers, review(stale), 409, reviewer);
  await call(transfers, review(stale, 'reject'), 200, reviewer);
  expect((await balance(a)).insurerMinor).toBe(95000000);
  const approved = await request(partial);
  await approve(approved);
  await submit({
    ...action('beneficiary', 3),
    insurerId: insurer.id,
    beneficiary: { bank: 'Private Bank', accountNumber: '2222200000', accountName: 'Private insurer' },
    reason: 'Changed after decision',
  });
  await call(transfers, evidence(approved, 'Stale destination'), 409);
  await send(transfers, {
    ...action('failed', 2),
    transferId: approved.transferId,
    fingerprint: approved.fingerprint,
    evidence: 'Bank checked, no payment made',
  });
  const first = await request(partial);
  await call(transfers, evidence(first, 'Too early', 1), 409);
  await approve(first);
  await call(advice(first), undefined, 409);
  await call(preview, draft('remittance', [a, 55000001]), 409);
  const candidate = await quote(office);
  const competing = await Promise.all(
    [candidate, { ...candidate, requestId: randomUUID() }].map(async body => (await call(transfers, body, [200, 409])).json() as Promise<Request>),
  );
  expect(competing.filter(r => r.id)).toHaveLength(1);
  const fee = { ...candidate, transferId: competing.find(r => r.id)!.id };
  await approve(fee);
  expect((await list()).commission!.policies.find(p => p.policyId === a)).toMatchObject({ reservedMinor: 5000000, availableMinor: 0 });
  expect((await getState()).filter(e => e.settlement)).toHaveLength(0);
  const paid = evidence(first, 'Bank-001');
  await call(transfers, { ...paid, bank: { ...paid.bank, amountMinor: 1 } }, 409);
  await call(transfers, { ...paid, bank: { ...paid.bank, valueDate: '2099-01-01' } }, 409);
  await call(transfers, { ...paid, bank: { ...paid.bank, proof: '' } }, 400);
  const saved = await send<Request>(transfers, paid);
  expect(saved.advice).toBe('RA-0001');
  expect(await send(transfers, paid)).toEqual(saved);
  expect(await balance(a)).toMatchObject({ insurerMinor: 55000000, reservedOfficeMinor: 5000000 });
  await call(transfers, evidence(fee, ' BANK- 001'), 409);
  await call(transfers, { ...evidence(fee, 'bank-002'), officeEvidence: undefined }, 409);
  const uncertain = { ...action('uncertain', 2), transferId: fee.transferId, fingerprint: fee.fingerprint, evidence: 'Debit only' };
  await send(transfers, uncertain);
  const expiring = await request(draft('remittance', [b, 100]));
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(Date.now() + 90000000);
    expect((await balance(a)).reservedOfficeMinor).toBe(5000000);
    expect((await balance(b)).reservedInsurerMinor).toBe(0);
    await call(transfers, review(expiring), 409, reviewer);
  } finally {
    vi.useRealTimers();
  }
  // The test clock returned to the original day.
  await call(transfers, review(expiring, 'reject'), 200, reviewer);
  await send(transfers, evidence(fee, 'bank-002', 3));
  expect((await balance(a)).officeMinor).toBe(0);
  const release = await request(draft('transfer', [b, 1]));
  await approve(release);
  await send(transfers, { ...action('failed', 2), transferId: release.transferId, fingerprint: release.fingerprint, evidence: 'Bank confirmed no debit' });
  const feeB = await request(draft('transfer', [b, 5000000]));
  await approve(feeB);
  await send(transfers, evidence(feeB, 'bank-003'));
  const grouped = await request(draft('remittance', [a, 55000000], [b, 95000000]));
  await approve(grouped);
  const groupBank = evidence(grouped, 'GROUP-BANK-004');
  const before = await getState();
  if (db) {
    await db.execute(sql`alter table brokerage_transfers add constraint fail_payment check(action <> 'confirm') not valid`);
    await call(transfers, groupBank, 503);
    expect((await getState()).length).toBe(before.length);
    await db.execute(sql`alter table brokerage_transfers drop constraint fail_payment`);
  }
  expect((await send<Request>(transfers, groupBank)).advice).toBe('RA-0002');
  await call(advice(grouped), undefined, 403, reviewer);
  if (!db) {
    renderer.failed = true;
    await call(advice(grouped), undefined, 503);
    renderer.failed = false;
  }
  const doc = await pdf(await call(advice(grouped)));
  expect(doc).toContain('RA-0002');
  expect(doc).toContain('GROUP-BANK-004');
  expect(doc).toContain(today);
  expect(doc).not.toMatch(/Private bank statement|1111100000|2222200000|0000000123/);
  await call(advice(grouped));
  const after = await getState();
  expect(after.length).toBe(before.length + 2);
  expect(after.filter(e => e.settlement?.transferId === grouped.transferId && e.document)).toHaveLength(1);
  expect(policyBalances(after)).toMatchObject({ clientBank: 0, dueToOffice: 0, insurerPayable: 0 });
  expect((await list()).collections.every(c => !c.remittanceAlert && c.insurerSettled)).toBe(true);
  const unearned = await place(false),
    held = await place();
  await send('brokerage/commissions', { ...action('hold', 1), policyId: held, policyRevision: 3, reason: 'Disputed entitlement' });
  expect(await balance(held)).toMatchObject({ insurerMinor: 100000000, officeMinor: 0 });
  await call(preview, draft('transfer', [held, 1]), 409);
  const gross = await request(draft('remittance', [unearned, 100000000], [held, 100000000]));
  await approve(gross);
  await call(transfers, evidence(gross, 'group-bank-004'), 409);
  await send(transfers, evidence(gross, 'GROSS-005'));
  expect(policyBalances(await getState())).toMatchObject({ clientBank: 0, dueToOffice: 0, insurerPayable: 0 });
  const extra = await place(false),
    out = await place(false, active.placement.customerId);
  const restricted = await request(draft('remittance', [extra, 1], [out, 1]));
  await call(transfers, review(restricted), 403, reviewer);
  const limited = (await (await call('brokerage/policies', undefined, 200, reviewer)).json()) as PolicyRegister;
  expect(JSON.stringify(limited)).not.toContain(restricted.transferId);
  const open = await request(draft('remittance', [extra, 20000]));
  await approve(open);
  await send(transfers, { ...uncertain, requestId: randomUUID(), transferId: open.transferId, fingerprint: open.fingerprint });
  const migrationPassphrase = randomUUID();
  const archive = async (includeSecrets: boolean) => {
    const { run } = await send<{ run: { id: string } }>('backups/run', { includeSecrets, ...(includeSecrets ? { migrationPassphrase } : {}) }, 201);
    const bytes = Buffer.from(await (await call('backups/' + run.id + '/download')).arrayBuffer());
    const json = gunzipSync(bytes).toString();
    expect(json).not.toMatch(/Private bank statement|1111100000|2222200000|Private office credit|GROUP-BANK-004|Debit only/);
    return { bytes, tables: JSON.parse(json).tables };
  };
  const { tables } = await archive(false);
  const ledger = restoreBooks(tables)!;

  const posts = [...ledger.journals.values()];
  expect(posts.filter(j => j.lines.some(l => l.accountId === ledger.brokerage.book!.controls.commissionIncome))).toHaveLength(3);
  const cash = posts.filter(j => j.lines.some(l => l.accountId === ledger.brokerage.book!.officeAccountId));
  expect(cash).toHaveLength(2);
  for (const j of cash) {
    expect(j.lines).toEqual([
      { accountId: ledger.brokerage.book!.officeAccountId, debitMinor: 5000000, creditMinor: 0 },
      { accountId: ledger.brokerage.book!.controls.commissionReceivable, debitMinor: 0, creditMinor: 5000000 },
    ]);
  }
  const rows = tables.brokerage_transfers.map((r: { createdAt: string; expiresAt: string }) => ({
    ...r,
    createdAt: new Date(r.createdAt),
    expiresAt: new Date(r.expiresAt),
  }));
  const validate = (list: Record<string, unknown>[]) => restoreTransfers(tables, workspace.id, tables.brokerage_records, list, env.ENCRYPTION_KEY);
  expect(validate(rows)).toHaveLength(rows.length);
  expect(() => validate(rows.filter((r: { action: string }) => r.action !== 'approve'))).toThrow();
  expect(() => validate([])).toThrow();
  const { bytes } = await archive(true);
  const fresh = createApp({ env: config(), db: target });
  const post = (route: string, body: object) =>
    fresh.request('/api/v1/auth/' + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const restore = await post('setup/restore', { archiveBase64: bytes.toString('base64'), migrationPassphrase });
  expect(restore.status, await restore.clone().text()).toBe(201);
  const cookie = (await post('login', credentials)).headers.get('set-cookie')!.split(';')[0]!;
  const loaded = (await (await fresh.request('/api/v1/brokerage/policies', { headers: { cookie } })).json()) as PolicyRegister;

  expect(loaded.transfers?.balances.find(b => b.policyId === extra)).toMatchObject({ reservedInsurerMinor: 20001 });
  expect(loaded.transfers?.requests.find(r => r.id === grouped.transferId)).toMatchObject({ status: 'confirmed', advice: 'RA-0002' });
  const resolve = await fresh.request('/api/v1/' + transfers, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify(evidence(open, 'RESTORED', 3)),
  });
  expect(resolve.status, await resolve.clone().text()).toBe(200);
}
it('INS07 protects reviewed transfers in memory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ins07-'));
  try {
    await exercise(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60000);
const cluster = process.env.INS01_POSTGRES;
it.skipIf(!cluster)(
  'INS07 links and restores both books in PostgreSQL',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ins07-'));
    const url = cluster + '/ins07_transfers',
      fresh = cluster + '/ins07_restore';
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

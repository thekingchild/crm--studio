import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { gunzipSync } from 'node:zlib';
import { it, expect, vi } from 'vitest';
import { createDb, runMigrations, sql, type DbClient } from '@crm-studio/db';
import { type CommissionRule, type CommissionPreview, type PolicyRegister, type TransferPreview, type TransferKind } from '@crm-studio/shared';
import { placementFixture } from '../qa/insurance-placement.js';
import { createApp } from './app.js';
import { restoreBooks, restoreTransfers } from './services/brokerage-archive.js';
import { policyBalances } from './services/brokerage-posting.js';

const base: CommissionRule = {
  effectiveFrom: '2026-01-01',
  expiresOn: '2099-12-31',
  source: 'Private synthetic authority',
  vat: 'none',
  vatBps: 0,
  rounding: 'half-up',
  withholdingBps: 0,
  levyBps: 100,
  levyBase: 'income',
};

async function exercise(dir: string, db?: DbClient, target?: DbClient) {
  const { send, call, list, cmd, reviewer, active, submit, store, workspace, config, credentials, insurer, env, pdf, renderer } = await placementFixture(
    dir,
    db,
    'transfers',
  );
  const assigned = (await (await call('customers', { companyName: 'Assigned studio', currency: 'NGN' }, 201, reviewer)).json()) as { customer: { id: string } };
  const transfers = 'brokerage/transfers',
    path = 'brokerage/commissions',
    bank = 'brokerage/collections';
  const reg = async () => (await list()).transfers!;
  const { today } = await reg();
  const action = (name: string, rev: number) => ({ ...cmd(name, rev), setupRevision: 7 });
  const getState = () => store.transaction(workspace.id, { register: true }, tx => tx.events);
  await send(path, { ...action('propose', 0), rule: { ...base, effectiveFrom: today, vat: 'inclusive', vatBps: 750 } });
  await call(path, { ...action('approve', 1), reason: 'Checked rule' }, 200, reviewer);
  async function place(earn = true, customerId = assigned.customer.id) {
    const p = await submit({ ...active, requestId: randomUUID(), placement: { ...active.placement, customerId } });
    await submit({ ...action('issue', 1), policyId: p.id });
    const recipientId = (await list()).insurers[0]!.recipients[0]!.id;
    if (earn) await submit({ ...action('riskDelivery', 2), policyId: p.id, recipientId, deliveredAt: '2026-06-01T11:00:00Z', evidence: 'Delivered' });
    const placement = { policyId: p.id, policyRevision: earn ? 3 : 2 };
    const { id } = await send<{ id: string }>(bank, {
      ...action('recordProof', 0),
      placement,
      bank: {
        reference: randomUUID(),
        amountMinor: 100000000,
        valueDate: today,
        proof: 'Statement',
        timing: { receivedAt: '2026-06-02T09:00:00Z', coverEffectiveOn: null, coverDueOn: null, holidays: [] },
      },
    });
    await send(bank, { ...action('verify', 1), collectionId: id, verification: 'Test value' });
    if (earn) {
      const input = { ...placement, setupRevision: 7, revision: 0, placement: 'Receipt', entitlement: 'Signed terms' };
      const { token } = await send<CommissionPreview>(path + '/preview', input);
      await send(path, { ...action('recognise', 0), ...input, token });
    }
    return p.id;
  }
  const preview = transfers + '/preview';
  const draft = (kind: TransferKind, ...parts: [string, number][]) => ({
    kind,
    setupRevision: 7,
    allocations: parts.map(([policyId, amountMinor]) => ({ policyId, amountMinor })),
  });
  const quote = async (input: ReturnType<typeof draft>) => {
    const plan = await send<TransferPreview>(preview, input);
    expect(JSON.stringify(plan)).not.toMatch(/1234500000|0000000123/);
    return { ...action('request', 0), ...input, fingerprint: plan.fingerprint };
  };
  type Request = { id: string; revision: number; advice?: string };
  const request = async (input: ReturnType<typeof draft>) => {
    const body = await quote(input);
    const row = await send<Request>(transfers, body);
    expect(await send(transfers, body)).toEqual(row);
    return { ...body, transferId: row.id };
  };
  type Pending = Awaited<ReturnType<typeof request>>;
  const review = (p: Pending, decision = 'approve') => ({
    ...action(decision, 1),
    transferId: p.transferId,
    fingerprint: p.fingerprint,
    reason: 'Reviewed accounts',
  });
  const approve = async (p: Pending) => {
    const body = review(p);
    await call(transfers, body, 403);
    await call(transfers, body, 200, reviewer);
    await call(transfers, body, 200, reviewer);
    await call(transfers, review(p), 409, reviewer);
  };
  const evidence = (p: Pending, reference: string, rev = 2) => ({
    ...action('confirm', rev),
    transferId: p.transferId,
    fingerprint: p.fingerprint,
    bank: { amountMinor: p.allocations.reduce((n, a) => n + a.amountMinor, 0), valueDate: today, reference, proof: 'Private bank statement' },
    ...(p.kind === 'transfer' ? { officeEvidence: 'Private office credit' } : {}),
  });
  const balance = async (id: string) => (await reg()).balances.find(b => b.policyId === id)!;
  const advice = (p: Pending) => transfers + '/' + p.transferId + '/advice.pdf';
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
  await send(path, { ...action('hold', 1), policyId: held, policyRevision: 3, reason: 'Disputed entitlement' });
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

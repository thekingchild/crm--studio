import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { gunzipSync } from 'node:zlib';
import { it, expect } from 'vitest';
import { createDb, runMigrations, sql, type DbClient } from '@crm-studio/db';
import { type CommissionRule, type CommissionPreview, type PolicyRegister, type CommissionVersion } from '@crm-studio/shared';
import { placementFixture } from '../qa/insurance-placement.js';
import { vatExamples } from '../qa/insurance-fixtures.js';
import { createApp } from './app.js';
import { effectiveRule } from './services/brokerage-commission-data.js';
import { restoreBooks, restoreCommissions } from './services/brokerage-archive.js';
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
it('INS06 applies approved versions prospectively and never reactivates superseded rules', () => {
  const a: CommissionVersion = { version: 1, status: 'approved', rule: base, proposedBy: 'a', reviewedBy: 'b', reviewedOn: '2026-01-01' };
  const rules = [a, { ...a, version: 2, rule: { ...base, effectiveFrom: '2027-01-01', expiresOn: '2027-01-31' } }];
  expect(effectiveRule(rules, '2026-12-31')?.version).toBe(1);
  expect(effectiveRule(rules, '2027-01-01')?.version).toBe(2);
  expect(effectiveRule(rules, '2027-02-01')).toBeUndefined();
});

async function exercise(dir: string, db?: DbClient, target?: DbClient) {
  const { send, call, list, cmd, reviewer, active, submit, store, workspace, config, credentials, agreement, insurer, env } = await placementFixture(
    dir,
    db,
    'commission',
  );
  const ordinary = () => send('accounting/tax-reviews');
  const before = await ordinary();
  const path = 'brokerage/commissions',
    preview = path + '/preview',
    bank = 'brokerage/collections';
  const reg = async () => (await list()).commission!;
  const { today } = await reg();
  const action = (name: string, rev: number) => ({ ...cmd(name, rev), setupRevision: 7 });
  const approve = async (changes: Partial<CommissionRule> = {}, reject = false) => {
    const { revision } = await reg();
    const rule = { ...base, effectiveFrom: today, ...changes };
    const propose = { ...action('propose', revision), rule };
    const saved = await send(path, propose);
    expect(await send(path, propose)).toEqual(saved);
    const review = { ...action(reject ? 'reject' : 'approve', revision + 1), reason: 'Examined signed source' };
    await call(path, review, 403);
    await call(path, review, 200, reviewer);
    await call(path, { ...review, requestId: randomUUID() }, 409, reviewer);
  };
  const getState = () => store.transaction(workspace.id, { register: true }, tx => tx.events);
  const placement = async (agreementVersion = 1) => {
    const p = await submit({ ...active, requestId: randomUUID(), placement: { ...active.placement, agreementVersion } });
    await submit({ ...action('issue', 1), policyId: p.id });
    return { policyId: p.id, policyRevision: 2 };
  };
  type Policy = Awaited<ReturnType<typeof placement>>;
  const risk = async (p: Policy) => {
    const recipientId = (await list()).insurers[0]!.recipients[0]!.id;
    await submit({
      ...action('riskDelivery', p.policyRevision),
      policyId: p.policyId,
      recipientId,
      deliveredAt: '2026-06-01T11:00:00Z',
      evidence: 'Risk receipt',
    });
    p.policyRevision++;
  };
  const receive = async (p: Policy, amountMinor = 100000000) => {
    const { id } = await send<{ id: string }>(bank, {
      ...action('recordProof', 0),
      placement: p,
      bank: {
        reference: randomUUID(),
        amountMinor,
        valueDate: today,
        proof: 'Test statement',
        timing: { receivedAt: '2026-06-02T09:00:00Z', coverEffectiveOn: null, coverDueOn: null, holidays: [] },
      },
    });
    await send(bank, { ...action('verify', 1), collectionId: id, verification: 'Test value' });
  };
  const summary = async (p: Policy) => (await reg()).policies.find(s => s.policyId === p.policyId)!;
  const basis = async (p: Policy) => ({
    ...p,
    setupRevision: 7,
    revision: (await summary(p)).revision,
    placement: 'Private confirmation',
    entitlement: 'Private fee evidence',
  });
  const plan = async (p: Policy, extra: object = {}) => {
    const input = { ...(await basis(p)), ...extra };
    const quote = await send<CommissionPreview>(preview, input);
    return { ...quote, post: { ...input, action: 'recognise', requestId: randomUUID(), token: quote.token } };
  };
  const first = await placement();
  await receive(first, 40000000);
  expect(await summary(first)).toMatchObject({ issue: 'rule', earnedMinor: 0, expectedMinor: 5000000 });
  await call(preview, await basis(first), 409);
  await approve({}, true);
  expect((await reg()).current).toBeUndefined();
  await approve({ expiresOn: today });
  expect((await reg()).expiring).toBe(true);
  await call(preview, await basis(first), 409);
  await risk(first);
  expect((await summary(first)).issue).toBe('full');
  await call(preview, await basis(first), 409);
  await receive(first, 60000000);
  await call(preview, { ...(await basis(first)), entitlement: '' }, 400);
  await call(preview, await basis(first), 403, reviewer);
  const denied = await plan(first);
  await call(path, denied.post, 403, reviewer);
  await send(path, { ...action('hold', 0), ...first, reason: 'Insurer disputes eligibility' });
  await call(path, denied.post, 409);
  await call(preview, await basis(first), 409);
  expect(await summary(first)).toMatchObject({ held: true, issue: 'hold', availableMinor: 0 });
  expect((await getState()).filter(e => e.journalId)).toHaveLength(0);
  await send(path, { ...action('release', 1), ...first, reason: 'Signed resolution' });
  const full = await plan(first);
  expect(full.amounts).toMatchObject({ feeMinor: 5000000, levyMinor: 50000, vatMinor: 0, withholdingMinor: 0 });
  await call(path, { ...full.post, entitlement: 'changed' }, 409);
  await call(path, { ...full.post, amountMinor: 2 }, 400);
  if (db) {
    await db.execute(sql`alter table brokerage_commissions add constraint fail_recognition check(action <> 'recognise')`);
    await call(path, full.post, 503);
    expect((await getState()).filter(e => e.journalId)).toHaveLength(0);
    expect((await db.execute(sql`select id from accounting_journals where source_type='brokerage'`)).length).toBe(0);
    await db.execute(sql`alter table brokerage_commissions drop constraint fail_recognition`);
  }
  const [one, two] = await Promise.all([send(path, full.post), send(path, full.post)]);
  expect(one).toEqual(two);
  await call(path, { ...full.post, requestId: randomUUID() }, 409);
  await call(preview, await basis(first), 409);
  expect(await summary(first)).toMatchObject({ earnedMinor: 5000000, reservedMinor: 0, transferredMinor: 0, availableMinor: 5000000 });
  expect(policyBalances(await getState())).toMatchObject({ insurerPayable: 95000000, dueToOffice: 5000000, clientBank: 100000000 });
  expect((await reg()).schedule).toEqual([{ period: today.slice(0, 4), ruleVersion: 2, baseMinor: 5000000, levyMinor: 50000 }]);
  for (const [i, vat] of (['inclusive', 'separate', 'retained'] as const).entries()) {
    const p = await placement();
    await risk(p);
    await receive(p);
    const stale = await plan(p);
    await approve({ vat, vatBps: 750 });
    await call(path, stale.post, 409);
    const quote = await plan(p);
    const example = vatExamples[i]!;
    expect(quote.payableMinor).toBe(example.insurerPayable);
    expect(quote.amounts).toMatchObject({
      incomeMinor: example.income,
      vatMinor: example.vat,
      deductionMinor: example.receivable,
      separateVatMinor: example.separateVat,
    });
    await send(path, quote.post);
  }
  await approve({ withholdingBps: 500 });
  const wht = await placement();
  await risk(wht);
  await receive(wht);
  await call(preview, await basis(wht), 409);
  const withholding = { payer: 'Example Insurer', certificate: 'INS01-WHT-01' };
  const taxed = await plan(wht, { withholding });
  expect(taxed.amounts).toMatchObject({ incomeMinor: 5000000, grossMinor: 5000000, deductionMinor: 4750000, withholdingMinor: 250000 });
  await send(path, taxed.post);
  expect((await summary(wht)).entries[0]!.withholding).toEqual(withholding);
  await send(path, { ...action('hold', 1), ...wht, reason: 'Disputed payment' });
  expect(await summary(wht)).toMatchObject({ earnedMinor: 5000000, availableMinor: 0, held: true });
  await send(path, { ...action('release', 2), ...wht, reason: 'Settlement terms confirmed' });
  expect((await summary(wht)).availableMinor).toBe(4750000);
  await approve();
  await submit({ ...action('agreement', 2), insurerId: insurer.id, agreement: { ...agreement, partialCommission: true } });
  const partial = await placement(2);
  await risk(partial);
  for (const [part, expected] of [
    [33333333, 1666667],
    [33333333, 1666666],
    [33333334, 1666667],
  ] as const) {
    // Switch terms after the first instalment. Only the remaining fee
    // attracts the separately billed VAT, including its rounding residual.
    if (expected === 1666666) await approve({ vat: 'separate', vatBps: 750 });
    await receive(partial, part);
    const quote = await plan(partial);
    expect(quote.amounts.feeMinor).toBe(expected);
    await send(path, quote.post);
  }
  const earned = await summary(partial);
  expect(earned.earnedMinor).toBe(5000000);
  expect(earned.entries.map(e => e.amounts.separateVatMinor)).toEqual([0, 125000, 125000]);
  expect(earned.entries.map(e => e.amounts.ruleVersion)).toEqual([7, 8, 8]);
  const tiny = await placement(2);
  await risk(tiny);
  await receive(tiny, 9);
  await call(preview, await basis(tiny), 409);
  await receive(tiny, 1);
  const kobo = await plan(tiny);
  expect(kobo.amounts.deductionMinor).toBe(1);
  await send(path, kobo.post);
  expect(await send(path, full.post)).toEqual(one);
  expect((await summary(first)).entries[0]!.amounts.ruleVersion).toBe(2);
  await submit({ ...action('agreement', 3), insurerId: insurer.id, agreement: { ...agreement, commissionBps: 10000, limitBps: 10000 } });
  const capped = await submit({ ...active, requestId: randomUUID(), placement: { ...active.placement, agreementVersion: 3, commissionBps: 10000 } });
  await submit({ ...action('issue', 1), policyId: capped.id });
  const high = { policyId: capped.id, policyRevision: 2 };
  await risk(high);
  await receive(high);
  await approve({ vat: 'retained', vatBps: 750 });
  await call(preview, await basis(high), 409);
  expect((await summary(high)).earnedMinor).toBe(0);
  expect(await ordinary()).toEqual(before);
  const restricted = (await (await call('brokerage/policies', undefined, 200, reviewer)).json()) as PolicyRegister;
  expect(restricted.commission?.policies).toEqual([]);
  expect(JSON.stringify(restricted)).not.toContain('Private fee');
  const migrationPassphrase = randomUUID();
  const archive = async (includeSecrets: boolean) => {
    const { run } = await send<{ run: { id: string } }>('backups/run', { includeSecrets, ...(includeSecrets ? { migrationPassphrase } : {}) }, 201);
    const bytes = Buffer.from(await (await call('backups/' + run.id + '/download')).arrayBuffer());
    const json = gunzipSync(bytes).toString();
    expect(json).not.toMatch(/Private confirmation|Private fee evidence|INS01-WHT-01|Private synthetic authority/);
    return { bytes, tables: JSON.parse(json).tables };
  };
  const { tables } = await archive(false);
  const ledger = restoreBooks(tables)!;
  expect(ledger.journals.size).toBe(9);
  expect([...ledger.journals.values()].every(j => j.lines.every(l => l.accountId !== ledger.brokerage.book!.officeAccountId))).toBe(true);
  const rows = tables.brokerage_commissions.map((r: { createdAt: string }) => ({ ...r, createdAt: new Date(r.createdAt) }));
  expect(restoreCommissions(tables, workspace.id, tables.brokerage_records, rows, env.ENCRYPTION_KEY)).toHaveLength(rows.length);
  expect(() =>
    restoreCommissions(
      tables,
      workspace.id,
      tables.brokerage_records,
      rows.filter((r: { action: string }) => r.action !== 'approve'),
      env.ENCRYPTION_KEY,
    ),
  ).toThrow();
  tables.accounting_journals[0].lines[0].debitMinor++;
  expect(() => restoreBooks(tables)).toThrow();
  const { bytes } = await archive(true);
  const fresh = createApp({ env: config(), db: target });
  const post = (route: string, body: object) =>
    fresh.request('/api/v1/auth/' + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const restore = await post('setup/restore', { archiveBase64: bytes.toString('base64'), migrationPassphrase });
  expect(restore.status, await restore.clone().text()).toBe(201);
  const cookie = (await post('login', credentials)).headers.get('set-cookie')!.split(';')[0]!;
  const loaded = (await (await fresh.request('/api/v1/brokerage/policies', { headers: { cookie } })).json()) as PolicyRegister;
  expect(loaded.commission?.policies.find(p => p.policyId === wht.policyId)).toEqual(await summary(wht));
  expect(loaded.commission?.schedule).toEqual((await reg()).schedule);
}

it('INS06 protects reviewed recognition in memory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ins06-'));
  try {
    await exercise(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60000);
const cluster = process.env.INS01_POSTGRES;
it.skipIf(!cluster)(
  'INS06 links and restores both books in PostgreSQL',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ins06-'));
    const url = cluster + '/ins06_commission',
      fresh = cluster + '/ins06_restore';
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

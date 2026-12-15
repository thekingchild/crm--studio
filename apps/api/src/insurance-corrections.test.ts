import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { gunzipSync } from 'node:zlib';
import { it, expect } from 'vitest';
import { createDb, runMigrations, bankStatements, eq, sql, type DbClient } from '@crm-studio/db';
import { type PolicyRegister, type PeriodSnapshot } from '@crm-studio/shared';
import { statementFixture } from '../qa/insurance-statement.js';
import { settlementFixture } from '../qa/insurance-settlement.js';
import { createApp } from './app.js';
import { restoreBooks, restoreCorrections } from './services/brokerage-archive.js';
import { policyBalances } from './services/brokerage-posting.js';

async function exercise(dir: string, db?: DbClient, target?: DbClient) {
  const {
    send,
    call,
    list,
    reviewer,
    active,
    submit,
    store,
    memory,
    cookie: owner,
    workspace,
    config,
    credentials,
    env,
    transfers,
    today,
    action,
    getState,
    place,
    preview,
    draft,
    request,
    approve,
    evidence,
    assigned,
  } = await settlementFixture(dir, db, true);
  const path = 'brokerage/corrections';
  const events = async (id: string) => (await getState()).filter(e => e.policyId === id);
  const state = async (id: string) => policyBalances(await events(id));
  const cases = async () => (await list()).corrections!;
  const view = async (id: string) => (await cases()).cases.find(c => c.id === id)!;
  const proposal = async (policyId: string, amountMinor: number) => {
    const p = (await list()).policies.find(p => p.id === policyId)!;
    return {
      ...action('cancel', 0),
      policyId,
      policyRevision: p.revision,
      eventRevision: (await events(policyId)).length,
      amountMinor,
      postingDate: today,
      reason: 'Cancelled by insurer',
      evidence: 'Private cancellation letter',
    };
  };
  const reverse = async (policyId: string, sourceId: string) => {
    const { amountMinor: _, ...base } = await proposal(policyId, 0);
    return { ...base, action: 'reverse', sourceId };
  };
  const submitCase = async (body: object) => {
    const row = await send<{ id: string }>(path, body);
    expect(await send(path, body)).toEqual(row);
    return row.id;
  };
  const step = async (id: string, name: string) => ({ ...action(name, (await view(id)).revision), caseId: id });
  const decide = async (id: string, name = 'approve') => {
    const body = { ...(await step(id, name)), reason: 'Checked signed evidence' };
    await call(path, body, 403);
    await call(path, body, 200, reviewer);
    await call(path, body, 200, reviewer);
  };
  const instructions = { accountName: 'Verified client', accountNumber: '0404050607', bank: 'Customer bank' };
  const requestRefund = async (id: string, status = 200) =>
    call(path, { ...(await step(id, 'requestRefund')), instructions, evidence: 'Private mandate' }, status);
  const movement = (amountMinor: number, reference = randomUUID() as string) => ({ amountMinor, valueDate: today, reference, proof: 'Private cleared value' });
  const recover = async (id: string, from: string, n: number, status = 200) =>
    call(path, { ...(await step(id, 'recover')), from, bank: movement(n), ...(from === 'office' ? { officeEvidence: 'Office statement' } : {}) }, status);
  const refund = async (id: string, n: number, reference: string) => {
    await requestRefund(id);
    expect(JSON.stringify(await view(id))).not.toContain(instructions.accountNumber);
    expect((await view(id)).beneficiary).toContain('••••0607');
    await decide(id, 'approveRefund');
    await send(path, { ...(await step(id, 'uncertain')), evidence: 'Awaiting bank response' });
    await requestRefund(id, 409);
    const body = { ...(await step(id, 'refund')), bank: movement(n, reference) };
    await call(path, { ...body, bank: movement(n + 1) }, 409);
    await call(path, body);
    await call(path, body);
    await call(path, { ...body, requestId: randomUUID() }, 409);
    expect((await view(id)).status).toBe('refunded');
  };
  const placement = { ...active.placement, customerId: assigned.customer.id };
  const unissued = await submit({ ...active, placement });
  const edit = { ...action('edit', 1), policyId: unissued.id, placement: { ...placement, risk: 'Changed while draft' } };
  await submit(edit);
  await submit({ ...action('issue', 2), policyId: unissued.id });
  await submit({ ...edit, ...action('edit', 3) }, 409);
  const empty = await submitCase(await proposal(unissued.id, 0));
  await decide(empty);
  expect((await list()).cancelled).toContain(unissued.id);
  expect(await events(unissued.id)).toHaveLength(0);
  await call(path, await proposal(unissued.id, 0), 409);
  const wrong = await place(false, assigned.customer.id, '2026-06-02');
  const original = (await events(wrong))[0]!;
  const bankFile = await statementFixture(send, (await store.book(workspace.id))!.clientBankId, original.postingDate, [1000000]);
  const signed = await bankFile.sign();
  const close = 'accounting/period-lock';
  const { revision, snapshot } = await send<{ revision: number; snapshot: PeriodSnapshot }>(close + '/preview?through=2026-06-30');
  await call(
    close,
    { action: 'close', revision, through: snapshot.through, checkBank: false, token: snapshot.token, reason: 'Reviewed period', exceptionNote: '' },
    200,
    owner,
    'PUT',
  );
  await call(path, { ...(await reverse(wrong, original.id)), postingDate: original.postingDate }, 409);
  await call(path, await reverse(wrong, original.id), 409);
  await call(close, { action: 'reopen', revision: revision + 1, through: null, reason: 'Investigate incorrect bank evidence' }, 200, owner, 'PUT');
  const reopened = await bankFile.act(signed.statement.version, { kind: 'reopen', reason: 'Incorrect statement' });
  await call(path, await reverse(wrong, original.id), 409);
  const undone = await bankFile.act(reopened.statement.version, { kind: 'undo', matchId: signed.matches[0]!.id, reason: 'No bank receipt' });
  await bankFile.act(undone.statement.version, { kind: 'void', reason: 'Incorrect file' });
  const fix = await submitCase(await reverse(wrong, original.id));
  await decide(fix);
  await call(path, await reverse(wrong, original.id), 409);
  expect(await state(wrong)).toMatchObject({ received: 0, clientBank: 0, returnPayable: 0 });
  expect((await events(wrong)).find(e => e.originId === original.id)).toMatchObject({ kind: 'reversal', postingDate: today });
  expect((await list()).collections.find(c => c.policyId === wrong)?.reversed).toBe(true);

  // Correct a mistaken transfer first, then its source commission. Neither
  // adjustment is a payment to the client. Keep the original approvals.
  const mistake = await place();
  const mistakenFee = (await events(mistake)).find(e => e.kind === 'commission')!;
  const mistakenPayment = await request(draft('transfer', [mistake, 5000000]));
  await approve(mistakenPayment);
  await send(transfers, evidence(mistakenPayment, 'INCORRECT-TRANSFER'));
  const transfer = (await events(mistake)).find(e => e.kind === 'transfer')!;
  await call(path, await reverse(mistake, mistakenFee.id), 409);
  await decide(await submitCase(await reverse(mistake, transfer.id)));
  expect(await state(mistake)).toMatchObject({ clientBank: 100000000, dueToOffice: 5000000, returnPayable: 0 });
  const undoFee = await submitCase(await reverse(mistake, mistakenFee.id));
  await decide(undoFee);
  expect((await view(undoFee)).credits).toMatchObject([{ ruleVersion: 1, vatMinor: 348837, incomeMinor: 4651163 }]);
  expect(await state(mistake)).toMatchObject({ received: 100000000, earned: 0, dueToOffice: 0, insurerPayable: 100000000 });
  await call(path, await reverse(mistake, mistakenFee.id), 409);

  const partial = await place(false);
  const pending = await submitCase(await proposal(partial, 40000000));
  await call(preview, draft('remittance', [partial, 1]), 409);
  await decide(pending, 'reject');
  const part = await submitCase(await proposal(partial, 40000000));
  await decide(part);
  expect((await view(part)).allocations[0]).toMatchObject({ originalMinor: 100000000, appliedMinor: 40000000, remainingMinor: 60000000 });
  expect(await state(partial)).toMatchObject({ returnPayable: 40000000, insurerPayable: 60000000 });
  await refund(part, 40000000, 'PARTIAL-RETURN');
  expect(await state(partial)).toMatchObject({ returnPayable: 0, insurerPayable: 60000000, clientBank: 60000000 });
  const settled = await place();
  const fee = (await events(settled)).find(e => e.kind === 'commission')!;
  const office = await request(draft('transfer', [settled, 5000000]));
  await call(path, await reverse(settled, fee.id), 409);
  await approve(office);
  await send(transfers, evidence(office, 'SETTLED-OFFICE'));
  const officeEvent = (await events(settled)).find(e => e.kind === 'transfer')!;
  const bankId = (await store.book(workspace.id))!.officeAccountId;
  const matchId = randomUUID(),
    actorId = officeEvent.actorId,
    at = new Date().toISOString();
  const statement: typeof bankStatements.$inferSelect = {
    workspaceId: workspace.id,
    id: randomUUID(),
    accountId: bankId,
    currency: 'NGN',
    source: 'csv',
    from: today,
    to: today,
    openingMinor: 0,
    closingMinor: 5000000,
    sourceHash: 'a'.repeat(64),
    fingerprint: 'b'.repeat(64),
    importedAt: at,
    importedBy: actorId,
    status: 'open',
    version: 2,
    lines: [],
    history: [{ id: matchId, actorId, at, action: { kind: 'match', lineId: 'c'.repeat(64), ledgerId: officeEvent.journalId + ':0', amountMinor: 5000000 } }],
  };
  if (db) await db.insert(bankStatements).values(statement);
  else await memory.change(workspace.id, s => s.statements.set(statement.id, structuredClone(statement)));
  await call(path, await reverse(settled, officeEvent.id), 409);
  statement.history.push({ id: randomUUID(), actorId, at, action: { kind: 'undo', matchId, reason: 'Check movement' } });
  if (db) await db.update(bankStatements).set({ history: statement.history }).where(eq(bankStatements.id, statement.id));
  else await memory.change(workspace.id, s => s.statements.set(statement.id, statement));
  const investigated = await submitCase(await reverse(settled, officeEvent.id));
  await decide(investigated, 'reject');
  const remit = await request(draft('remittance', [settled, 95000000]));
  await approve(remit);
  await send(transfers, evidence(remit, 'SETTLED-INSURER'));
  await call(path, await reverse(settled, fee.id), 409);
  const full = await submitCase(await proposal(settled, 100000000));
  await decide(full);
  expect(await view(full)).toMatchObject({
    status: 'recovering',
    insurerOutstandingMinor: 95000000,
    officeOutstandingMinor: 5000000,
    credits: [{ ruleVersion: 1, vatMinor: 348837 }],
  });
  await requestRefund(full, 409);
  await recover(full, 'insurer', 95000001, 409);
  await recover(full, 'insurer', 94000000);
  await recover(full, 'insurer', 1000000);
  await requestRefund(full, 409);
  await recover(full, 'office', 4999999);
  await requestRefund(full, 409);
  if (db) {
    await db.execute(sql`alter table brokerage_corrections add constraint fail_recovery check(action <> 'recover') not valid`);
    await recover(full, 'office', 1, 503);
    expect((await view(full)).officeOutstandingMinor).toBe(1);
    await db.execute(sql`alter table brokerage_corrections drop constraint fail_recovery`);
  }
  await recover(full, 'office', 1);
  expect(await state(settled)).toMatchObject({ returnPayable: 100000000, clientBank: 100000000, earned: 0 });
  await refund(full, 100000000, 'FULL-RETURN');
  expect(await state(settled)).toMatchObject({ insurerPayable: 0, dueToOffice: 0, returnPayable: 0, clientBank: 0, earned: 0 });
  const open = await submitCase(await proposal(await place(false), 100000000));
  await decide(open);
  await requestRefund(open);
  await decide(open, 'approveRefund');
  await call(path, { ...(await step(open, 'refund')), bank: movement(100000000, ' full-RETURN ') }, 409);
  const hidden = await place(false, active.placement.customerId);
  const restricted = await submitCase(await proposal(hidden, 1));
  await call(path, { ...(await step(restricted, 'approve')), reason: 'Outside assignment' }, 403, reviewer);
  const limited = (await (await call('brokerage/policies', undefined, 200, reviewer)).json()) as PolicyRegister;
  expect(limited.pendingCorrections).not.toContain(hidden);
  expect(limited.corrections!.cases.some(c => c.id === restricted)).toBe(false);
  // A later change of rules must not alter a saved certificate or its credits.
  const originalRule = (await list()).commission!.rules[0]!.rule;
  const commissions = 'brokerage/commissions';
  const setRule = async (rule: typeof originalRule) => {
    const { revision } = (await list()).commission!;
    await send(commissions, { ...action('propose', revision), rule });
    await call(commissions, { ...action('approve', revision + 1), reason: 'Reviewed change' }, 200, reviewer);
  };
  await setRule({ ...originalRule, vat: 'separate', withholdingBps: 500 });
  const withholding = { payer: 'Synthetic insurer', certificate: 'PRIVATE-INS08-WHT' };
  const taxed = await place(true, assigned.customer.id, today, withholding);
  await setRule(originalRule);
  const proration = await submitCase(await proposal(taxed, 40000000));
  expect((await view(proration)).credits).toMatchObject([
    { ruleVersion: 2, date: today, feeMinor: 2000000, separateVatMinor: 150000, withholdingMinor: 100000, deductionMinor: 1900000 },
  ]);
  await decide(proration, 'reject');
  const beforeTransfer = await submitCase(await proposal(taxed, 100000000));
  await decide(beforeTransfer);
  expect(await state(taxed)).toMatchObject({ returnPayable: 100000000, dueToOffice: 0, earned: 0 });
  const migrationPassphrase = randomUUID();
  const archive = async (includeSecrets: boolean) => {
    const { run } = await send<{ run: { id: string } }>('backups/run', { includeSecrets, ...(includeSecrets ? { migrationPassphrase } : {}) }, 201);
    const bytes = Buffer.from(await (await call('backups/' + run.id + '/download')).arrayBuffer());
    const json = gunzipSync(bytes).toString();
    expect(json).not.toMatch(/0404050607|Private cleared value|Private cancellation letter|Private mandate|PRIVATE-INS08-WHT/);
    return { bytes, tables: JSON.parse(json).tables };
  };
  const { tables } = await archive(false);
  const ledger = restoreBooks(tables)!;

  const accounts = new Map<string, number>();
  for (const j of ledger.journals.values())
    for (const line of j.lines) accounts.set(line.accountId, (accounts.get(line.accountId) ?? 0) + line.debitMinor - line.creditMinor);
  expect(accounts.size).toBeGreaterThan(2);
  expect([...accounts.values()].every(n => n === 0)).toBe(true);
  const rows = tables.brokerage_corrections.map((r: { createdAt: string }) => ({ ...r, createdAt: new Date(r.createdAt) }));
  const validate = (rows: Record<string, unknown>[]) => restoreCorrections(tables, workspace.id, tables.brokerage_records, rows, env.ENCRYPTION_KEY);
  expect(validate(rows)).toHaveLength(rows.length);
  const altered = structuredClone(rows);
  altered.find((r: { caseId: string; revision: number }) => r.caseId === fix && r.revision === 1).plan.allocations[0].remainingMinor = 1;
  expect(() => validate(altered)).toThrow();
  expect(() => validate(rows.filter((r: { action: string }) => r.action !== 'approveRefund'))).toThrow();
  const { bytes } = await archive(true);
  const fresh = createApp({ env: config(), db: target });
  const post = (route: string, body: object) =>
    fresh.request('/api/v1/auth/' + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const restore = await post('setup/restore', { archiveBase64: bytes.toString('base64'), migrationPassphrase });
  expect(restore.status, await restore.clone().text()).toBe(201);
  const cookie = (await post('login', credentials)).headers.get('set-cookie')!.split(';')[0]!;
  const loaded = (await (await fresh.request('/api/v1/brokerage/policies', { headers: { cookie } })).json()) as PolicyRegister;

  expect(loaded.corrections?.cases.find(c => c.id === full)).toMatchObject({ status: 'refunded', amountMinor: 100000000 });
  expect(loaded.commission!.policies.find(p => p.policyId === taxed)!.entries[0]).toMatchObject({
    date: today,
    withholding,
    amounts: { ruleVersion: 2, withholdingMinor: 250000, separateVatMinor: 375000 },
  });
  const resolved = await fresh.request('/api/v1/' + path, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ ...(await step(open, 'refund')), bank: movement(100000000, 'RESTORED-REFUND') }),
  });
  expect(resolved.status, await resolved.clone().text()).toBe(200);
}
it('INS08 protects reviewed corrections and return premiums in memory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ins08-'));
  try {
    await exercise(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60000);
const cluster = process.env.INS01_POSTGRES;
it.skipIf(!cluster)(
  'INS08 links and restores both books in PostgreSQL',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ins08-'));
    const url = cluster + '/ins08_corrections',
      fresh = cluster + '/ins08_restore';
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

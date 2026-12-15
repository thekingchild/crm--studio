import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { it, expect } from 'vitest';
import { createDb, runMigrations, type DbClient } from '@crm-studio/db';
import { brokerageRegisters, type BrokerageReport, type AccountingReportDto, type ClientReport } from '@crm-studio/shared';
import { settlementFixture } from '../qa/insurance-settlement.js';
import { statementFixture } from '../qa/insurance-statement.js';
import { readSnapshot } from './services/brokerage.js';
import { encryptSecret } from './lib/crypto.js';

async function exercise(dir: string, db?: DbClient) {
  const {
    send,
    app,
    call,
    store,
    workspace,
    env,
    today,
    action,
    place,
    transfers,
    request,
    draft,
    approve,
    evidence,
    reviewer,
    assigned,
    customerId,
    active,
    submit,
    insurer,
  } = await settlementFixture(dir, db, 'reports');
  const { clientBankId, officeAccountId } = (await store.book(workspace.id))!;
  const path = 'brokerage/reports',
    range = '?from=' + today + '&through=' + today;
  const report = (extra = '') => send<BrokerageReport>(path + range + extra);
  const csv = (name: string) => path + '/' + name + '/export.csv' + range;
  const day = (offset: number) => new Date(Date.parse(today) + offset * 86400000).toISOString().slice(0, 10);
  const prior = path + '?from=' + day(-1) + '&through=' + day(-1);
  await call(path, undefined, 400);
  await call(path + '?from=' + today + '&through=' + day(-1), undefined, 400);
  await call(path + range + '&actorId=' + randomUUID(), undefined, 400);
  await call(csv('unknown'), undefined, 400);
  await call(csv('premiums') + '&combined=1', undefined, 403);
  await call(path + range, undefined, 401, '');
  await call('reports/brokerage/export.csv', undefined, 400);
  const { plainTextKey } = await send<{ plainTextKey: string }>('api-keys', { name: 'No brokerage access', scopes: ['customers:read'] }, 201);
  expect((await app.request('/api/v1/' + csv('premiums'), { headers: { authorization: 'Bearer ' + plainTextKey } })).status).toBe(403);
  const definition = {
    name: 'Ordinary sales',
    teamId: null,
    query: { range: { from: today, to: today }, measures: ['invoiced'], groupBy: 'currency', comparison: 'none', sort: { by: 'group', direction: 'asc' } },
  };
  const saved = 'reports/custom/saved';
  await call(saved, { ...definition, query: { ...definition.query, dataset: 'brokerage' } }, 400);
  const { report: ordinaryReport } = await send<{ report: { id: string; revision: string } }>(saved, definition, 201);
  await call(
    saved + '/' + ordinaryReport.id + '/schedule',
    {
      revision: ordinaryReport.revision,
      version: null,
      config: {
        timezone: 'Africa/Lagos',
        time: '09:00',
        cadence: 'daily',
        paused: false,
        format: 'csv',
        recipientIds: [randomUUID()],
        dataset: 'brokerage',
      },
    },
    400,
    undefined,
    'PUT',
  );
  const { invoice } = await send<{ invoice: { id: string } }>(
    'invoices',
    {
      customerId: assigned.customer.id,
      currency: 'NGN',
      issueDate: today,
      dueDate: today,
      status: 'sent',
      items: [{ name: 'Design service', quantity: 1, unitPriceMinor: 20000000, taxRateIds: [] }],
    },
    201,
  );
  const { payment } = await send<{ payment: { id: string } }>(
    'payments/manual',
    { invoiceId: invoice.id, method: 'bank_transfer', amountMinor: 20000000, paymentDate: today, reference: 'SERVICE' },
    201,
  );
  const id = await place();
  const pending = await request(draft('transfer', [id, 5000000]));
  const reserved = await report();
  expect(reserved.finance!.position).toMatchObject({
    insurerMinor: 95000000,
    officeMinor: 5000000,
    reservedOfficeMinor: 5000000,
    availableOfficeMinor: 0,
    availableInsurerMinor: 95000000,
  });
  expect(reserved.finance!.aged).toMatchObject([{ amountMinor: 95000000, policyId: id }]);
  expect(reserved.issues.map(i => i.kind)).toEqual(expect.arrayContaining(['number', 'cover', 'notice']));
  expect(reserved.reconciliation!.exceptions.some(e => e.kind === 'bank')).toBe(true);
  expect(reserved.combined).toBeUndefined();
  await approve(pending);
  await send(transfers, evidence(pending, 'OFFICE'));
  for (const amount of [40000000, 55000000]) {
    const r = await request(draft('remittance', [id, amount]));
    await approve(r);
    await send(transfers, evidence(r, 'INSURER-' + amount));
    if (amount === 40000000) expect((await report()).finance!.insurers[0]!.closingMinor).toBe(55000000);
  }
  const client = await statementFixture(send, clientBankId, today, [1000000, -50000, -400000, -550000]);
  await client.sign();
  // Pending service events are not journal income. The accounting read processes them.
  const unposted = await report('&combined=1');
  expect(unposted.combined!.office).toMatchObject({ totalIncomeMinor: 5000000, pendingPostings: true });
  await send('accounting/accounts');
  const office = await statementFixture(send, officeAccountId, today, [200000, 50000], true);
  await office.sign();
  const all = await report('&combined=1');
  expect(all.activity).toEqual({ demandedMinor: 100000000, collectedMinor: 100000000, returnedMinor: 0, refundedMinor: 0 });
  expect(all.outstandingMinor).toBe(0);
  expect(all.receipts).toHaveLength(1);
  expect(all.finance).toMatchObject({
    heldMinor: 0,
    differenceMinor: 0,
    activity: { earnedMinor: 5000000, incomeMinor: 5000000, transferredMinor: 5000000, remittedMinor: 95000000 },
    position: { insurerMinor: 0, officeMinor: 0 },
    aged: [],
  });
  expect(all.finance!.movements.find(e => e.kind === 'transfer')).toMatchObject({ clientStatement: client.statement.id, officeStatement: office.statement.id });
  expect(all.reconciliation).toMatchObject({ exceptions: [] });
  expect(all.reconciliation!.signed).toHaveLength(2);
  const control = await send<ClientReport>('brokerage/reconciliation?through=' + today);
  expect(all.finance!.trial).toEqual(control.trial);
  expect(all.finance!.insurers).toEqual(control.insurers);
  const combined = all.combined!;
  expect(combined.service).toMatchObject({
    currency: 'NGN',
    invoicedMinor: 20000000,
    collectedMinor: 20000000,
    rows: [
      { id: invoice.id, amountMinor: 20000000 },
      { id: payment.id, invoiceId: invoice.id, amountMinor: 20000000 },
    ],
  });
  expect(combined.office).toMatchObject({
    bankMinor: 25000000,
    totalIncomeMinor: 25000000,
    commissionIncomeMinor: 5000000,
    serviceIncomeMinor: 20000000,
    otherIncomeMinor: 0,
  });
  expect(combined.office.journals.find(j => j.commissionMinor)?.id).toBe(all.finance!.commissions[0]!.journalId);
  const ordinary = '?from=' + today + '&to=' + today;
  const trial = await send<{ report: AccountingReportDto }>('accounting/reports/trial_balance' + ordinary);
  for (const row of combined.office.trial) expect(row.closingMinor, row.label).toBe(trial.report.rows.find(a => a.accountId === row.id)!.amountMinor);
  expect(await send('reports/revenue-mrr' + ordinary)).toMatchObject({
    report: { totals: { invoicedMinor: 20000000, netCollectedMinor: 20000000, invoicesIssuedCount: 1 } },
  });
  expect(await send('search?q=Example%20Insurer')).toMatchObject({ total: 0 });
  await call('assistant', { enabled: true, customerSummaries: true }, 200, undefined, 'PUT');
  const summary = await send<{ sources: { href: string }[] }>('assistant/customers/' + assigned.customer.id + '/draft', { approvedMeetingIds: [] });
  expect(summary.sources.some(s => s.href.includes(invoice.id))).toBe(true);
  expect(JSON.stringify(summary)).not.toContain(id);
  expect(JSON.stringify(summary)).not.toMatch(/Example Insurer|DN-0001|100000000|Private match/);
  for (const url of ['sales/timeline/' + assigned.customer.id, 'assistant/customers/' + assigned.customer.id, 'assistant/collections']) {
    const value = JSON.stringify(await send(url));
    expect(value).not.toContain(id);
    expect(value).not.toMatch(/Example Insurer|DN-0001|100000000|Private match/);
  }
  for (const name of brokerageRegisters) {
    const response = await call(csv(name));
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(response.headers.get('content-disposition')).toContain(name + '-' + today);
    const body = await response.text();
    expect(body).not.toMatch(/Private|1234500000|@ins04|0000000123|Fleet/);
    if (name === 'regulatory') {
      expect(response.headers.get('content-disposition')).toContain('DRAFT-');
      expect(body).toContain(today + ',' + today + ',NGN,kobo,Draft,Commission and tax,1');
      expect(body).toContain('commission_earned,commissions,5000000');
    }
    if (name === 'movements') {
      expect(body).toContain(client.statement.id);
      expect(body).toContain(',opening,');
      expect(body).toContain(',closing,');
    }
    await call(csv(name), undefined, 403, reviewer);
  }
  const filtered = await report('&insurerId=' + insurer.id + '&customerId=' + assigned.customer.id + '&policyId=' + id + '&insuranceClass=motor');
  expect(filtered.finance!.trial).toEqual(control.trial);
  expect(filtered.finance!.movements).toEqual(all.finance!.movements);
  expect((await report('&insuranceClass=Fire')).policies).toEqual([]);
  await call(path + range + '&policyId=' + id + '&combined=1', undefined, 400);
  const tomorrow = await send<BrokerageReport>(path + '?from=' + day(1) + '&through=' + day(1) + '&combined=1');
  expect(tomorrow.activity.collectedMinor).toBe(0);
  expect(tomorrow.finance!.movements).toEqual([]);
  expect(tomorrow.combined!.office).toMatchObject({ bankMinor: 25000000, totalIncomeMinor: 0 });
  expect((await send<BrokerageReport>(prior)).policies).toEqual([]);
  // A late value date changes yesterday's books, without moving today's debit note or hiding the date entered.
  const hidden = await place(false, customerId, day(-1));
  const late = await send<BrokerageReport>(prior);
  expect(late.activity).toMatchObject({ demandedMinor: 0, collectedMinor: 100000000 });
  expect(late.receipts).toMatchObject([{ date: day(-1), recordedOn: today, policyId: hidden }]);
  expect(late.finance!.heldMinor).toBe(100000000);
  const current = await report();
  expect(current.finance!.trial.find(r => r.account === 'clientBank')!.openingMinor).toBe(100000000);
  expect(current.activity.collectedMinor).toBe(100000000);
  expect(current.reconciliation!.exceptions.some(e => e.kind === 'statement')).toBe(true);
  const scoped = (await (await call(path + range, undefined, 200, reviewer)).json()) as BrokerageReport;
  expect(scoped.policies.map(p => p.id)).toEqual([id]);
  expect(scoped.finance!.heldMinor).toBe(0);
  expect(scoped.reconciliation).toBeUndefined();
  expect(scoped.exports).toEqual([]);
  expect(JSON.stringify(scoped)).not.toContain(hidden);
  await call(path + range + '&combined=1', undefined, 403, reviewer);
  const open = await submit({ ...active, requestId: randomUUID(), placement: { ...active.placement, expiry: day(28) } });
  await submit({ ...action('issue', 1), policyId: open.id });
  expect((await report()).outstandingMinor).toBe(100000000);
  expect(await (await call(csv('renewals'))).text()).toContain(open.id);
  const cancel = async (policyId: string, policyRevision: number, eventRevision: number, amountMinor: number) => {
    const cases = 'brokerage/corrections';
    const { id: caseId } = await send<{ id: string }>(cases, {
      ...action('cancel', 0),
      policyId,
      policyRevision,
      eventRevision,
      amountMinor,
      postingDate: today,
      reason: 'Cancelled by insurer',
      evidence: 'Private evidence',
    });
    await call(cases, { ...action('approve', 1), caseId, reason: 'Reviewed terms' }, 200, reviewer);
  };
  const extra = await place();
  await cancel(extra, 3, 2, 100000000);
  const cancelled = await report('&policyId=' + extra);
  expect(cancelled.activity).toMatchObject({ demandedMinor: 100000000, collectedMinor: 100000000, returnedMinor: 100000000, refundedMinor: 0 });
  expect(cancelled.finance!.activity.earnedMinor).toBe(0);
  expect(cancelled.finance!.position.returnMinor).toBe(100000000);
  expect(cancelled.finance!.commissions.map(c => c.feeMinor)).toEqual([5000000, -5000000]);
  expect(cancelled.issues).toEqual([]);
  expect(cancelled.returns.map(e => e.kind).sort()).toEqual(['cancel', 'return']);
  expect(await call(csv('returns')).then(r => r.text())).toContain(extra);
  // The same grants never confer access to accounting data.
  const { role } = await send<{ role: { id: string } }>('roles', { name: 'Premium reader', permissions: ['customers:read', 'customers:write'] }, 201);
  const email = 'reader@ins11.test';
  const { member, temporaryPassword } = await send<{ member: { id: string }; temporaryPassword: string }>(
    'members/invite',
    { email, name: 'Reader', roleId: role.id },
    201,
  );
  const reader = (await call('auth/login', { email, password: temporaryPassword }, 200, '')).headers.get('set-cookie')!.split(';')[0]!;
  const { customer } = (await (await call('customers', { companyName: '=Sheet', currency: 'NGN' }, 201, reader)).json()) as { customer: { id: string } };
  const own = await place(false, customer.id);
  await call(path + range, undefined, 403, reader);
  // A fresh grant permits only assigned rows, even with a guessed foreign policy ID.
  await store.transaction(workspace.id, {}, tx => {
    const head = tx.head!;
    const snap = readSnapshot(head, env.ENCRYPTION_KEY);
    snap.grants.find(g => !g.permissions.includes('export'))!.permissions.push('export');
    snap.grants.push({ userId: member.id, roleId: role.id, permissions: ['read', 'export'] });
    tx.append = { ...head, requestId: randomUUID(), revision: 8, snapshotEnc: encryptSecret(JSON.stringify(snap), env.ENCRYPTION_KEY) };
  });
  const limited = (await (await call(path + range, undefined, 200, reader)).json()) as BrokerageReport;
  expect(limited.exports).toEqual(['premiums', 'returns', 'renewals']);
  expect(limited.policies.map(p => p.id)).toEqual([own]);
  expect(JSON.stringify(limited)).not.toMatch(/"finance"|"reconciliation"|commission|journalId/);
  expect(await (await call(csv('premiums'), undefined, 200, reader)).text()).toContain("'=Sheet");
  await call(csv('commissions'), undefined, 403, reader);
  await call(csv('regulatory'), undefined, 403, reader);
  await call(path + range + '&combined=1', undefined, 403, reader);
  const permitted = await (await call(csv('premiums'), undefined, 200, reviewer)).text();
  expect(permitted).toContain(id);
  expect(permitted).not.toContain(hidden);
  expect(permitted).not.toContain(open.id);
  expect((await (await call(csv('movements') + '&policyId=' + hidden, undefined, 200, reviewer)).text()).trim().split('\n')).toHaveLength(1);
}

it('INS11 ties scoped dashboard activity and exports to client and office books in memory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ins11-'));
  try {
    await exercise(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60000);
const cluster = process.env.INS01_POSTGRES;
it.skipIf(!cluster)(
  'INS11 matches both trial balances and signed statements on PostgreSQL',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ins11-db-'));
    const url = cluster + '/ins11_reports';
    const source = createDb(url);
    try {
      await runMigrations(url);
      await exercise(dir, source.db);
    } finally {
      await source.queryClient.end();
      await rm(dir, { recursive: true, force: true });
    }
  },
  120000,
);

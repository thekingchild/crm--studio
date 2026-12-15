import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import type { DbClient } from '@crm-studio/db';
import type { CommissionInput, CommissionRule, CommissionPreview, TransferPreview, TransferKind } from '@crm-studio/shared';
import type { AppDependencies } from '../src/app.js';
import { placementFixture } from './insurance-placement.js';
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

export async function settlementFixture(
  dir: string,
  db?: DbClient,
  corrections: boolean | 'reports' = false,
  providers: Pick<AppDependencies, 'emailTransports'> = {},
) {
  const fixture = await placementFixture(dir, db, corrections === 'reports' ? 'reports' : corrections ? 'corrections' : 'transfers', providers);
  const { send, call, list, cmd, reviewer, active, submit, store, workspace } = fixture;
  const assigned = (await (await call('customers', { companyName: 'Assigned studio', currency: 'NGN' }, 201, reviewer)).json()) as { customer: { id: string } };
  const transfers = 'brokerage/transfers',
    path = 'brokerage/commissions',
    bank = 'brokerage/collections';
  const reg = async () => (await list()).transfers!;
  const { today } = await reg();
  const action = (name: string, rev: number) => ({ ...cmd(name, rev), setupRevision: 7 });
  const getState = () => store.transaction(workspace.id, { register: true }, tx => tx.events);
  await send(path, {
    ...action('propose', 0),
    rule: { ...base, effectiveFrom: today, ...(corrections === 'reports' ? {} : { vat: 'inclusive', vatBps: 750 }) },
  });
  await call(path, { ...action('approve', 1), reason: 'Checked rule' }, 200, reviewer);
  async function place(
    earn = true,
    customerId = assigned.customer.id,
    valueDate = today,
    withholding?: CommissionInput['withholding'],
    receivedAt = '2026-06-02T09:00:00Z',
  ) {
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
        valueDate,
        proof: 'Statement',
        timing: { receivedAt, coverEffectiveOn: null, coverDueOn: null, holidays: [] },
      },
    });
    await send(bank, { ...action('verify', 1), collectionId: id, verification: 'Test value' });
    if (earn) {
      const input = { ...placement, setupRevision: 7, revision: 0, placement: 'Receipt', entitlement: 'Signed terms', withholding };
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

  return { ...fixture, transfers, today, action, getState, place, preview, draft, quote, request, review, approve, evidence, balance, advice, assigned };
}

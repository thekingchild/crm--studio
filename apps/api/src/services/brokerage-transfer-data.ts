import { z } from 'zod';
import {
  localDay,
  planningSum,
  transferPlanSchema,
  bankProofSchema,
  type TransferRegister,
  type TransferStatus,
  type InsurancePolicy,
} from '@crm-studio/shared';
import type { BookTransaction, TransferRecord } from './brokerage-store.js';
import type { policyContext } from './brokerage-policies.js';
import { decryptSecret, sha256Hex } from '../lib/crypto.js';
import { policyBalances } from './brokerage-posting.js';

// A grouped movement consumes its reference once, on the first allocation.
export function allocationEvidence(hash: string, policyId: string, index: number) {
  return index === 0 ? hash : sha256Hex(JSON.stringify([hash, policyId]));
}
export type TransferContext = ReturnType<typeof policyContext>;
const text = z.string().min(1);
export const transferSnapshot = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('request'), plan: transferPlanSchema, brand: z.strictObject({ firm: text, licence: text, color: text }) }),
  z.strictObject({ action: z.enum(['approve', 'reject']), reason: text }),
  z.strictObject({ action: z.enum(['uncertain', 'failed']), evidence: text }),
  z.strictObject({ action: z.literal('confirm'), bank: bankProofSchema.omit({ timing: true }), officeEvidence: text.optional() }),
]);
export function readTransfer(row: TransferRecord, key: string) {
  if (!row.snapshotEnc) throw new Error('Protected transfer data unavailable.');
  const data = transferSnapshot.parse(JSON.parse(decryptSecret(row.snapshotEnc, key)));
  if (data.action !== row.action) throw new Error('Inconsistent payment history.');
  return data;
}

export function transferStatus(row: TransferRecord, now: Date): TransferStatus {
  switch (row.action) {
    case 'request':
    case 'approve':
      return row.expiresAt <= now ? 'expired' : row.action === 'request' ? 'pending' : 'approved';
    case 'reject':
      return 'rejected';
    case 'confirm':
      return 'confirmed';
    default:
      return row.action;
  }
}
// Use the same transition rules when replaying an archive and handling a live command.
export function canAdvanceTransfer(previous: TransferRecord, action: TransferRecord['action'], now: Date) {
  const status = transferStatus(previous, now);
  switch (action) {
    case 'request':
      return false;
    case 'approve':
    case 'reject':
      return status === 'pending';
    case 'uncertain':
      return status === 'approved';
    case 'confirm':
    case 'failed':
      return status === 'approved' || status === 'uncertain';
  }
}
// Both stores yield highest revisions first. A bank investigation never ages out.
export function reservations(rows: TransferRecord[], policyId: string, now: Date, except?: string) {
  let insurer = 0,
    office = 0,
    disputed = 0;
  const seen = new Set<string>();
  for (const r of rows) {
    if (seen.has(r.transferId) || r.transferId === except) continue;
    seen.add(r.transferId);
    if (!['pending', 'approved', 'uncertain'].includes(transferStatus(r, now))) continue;
    const a = r.allocations.find(x => x.policyId === policyId);
    if (!a) continue;
    if (r.kind === 'transfer') office = planningSum(office, a.amountMinor);
    else {
      insurer = planningSum(insurer, a.amountMinor - a.disputedMinor);
      disputed = planningSum(disputed, a.disputedMinor);
    }
  }
  return { insurer, office: planningSum(office, disputed), disputed };
}

export function balanceFor(tx: BookTransaction, p: InsurancePolicy, now: Date, except?: string) {
  const events = tx.events.filter(e => e.policyId === p.id);
  const amounts = policyBalances(events);
  const decisions = tx.commissions.filter(r => r.policyId === p.id).sort((a, b) => b.revision - a.revision);
  const held = decisions.find(r => r.action === 'hold' || r.action === 'release')?.action === 'hold';
  const reserved = reservations(tx.transfers, p.id, now, except);
  const payable = amounts.insurerPayable - reserved.insurer;
  const available = amounts.dueToOffice - reserved.office;
  const balance = {
    policyId: p.id,
    held,
    insurerMinor: payable + (held ? available : 0),
    officeMinor: held ? 0 : available,
    reservedInsurerMinor: reserved.insurer + reserved.disputed,
    reservedOfficeMinor: reserved.office - reserved.disputed,
  };
  return { events, amounts, payable, balance, commissionRevision: decisions.length };
}
export function insurerBank(ctx: TransferContext, id: string) {
  const b = ctx.beneficiaries.get(id);
  return b && b.accountName + ' · ' + b.bank + ' ••••' + b.accountNumber.slice(-4);
}
export function transferRegister(tx: BookTransaction, ctx: TransferContext, actorId: string, key: string, now = new Date()): TransferRegister | undefined {
  const perms = ctx.scope.permissions;
  const canRequest = perms.includes('request'),
    canApprove = perms.includes('approve'),
    canSettle = perms.includes('settle');
  if (!perms.includes('read') || (!canRequest && !canApprove && !canSettle && !ctx.register.canNotify)) return;
  const financial = canRequest || canApprove || canSettle;
  const reg: TransferRegister = { canRequest, canApprove, canSettle, today: localDay(now, tx.directory.timezone), balances: [], requests: [] };
  if (financial)
    for (const p of ctx.policies.values()) {
      const { balance, amounts } = balanceFor(tx, p, now);
      if (ctx.register.pendingCorrections.includes(p.id)) balance.officeMinor = balance.insurerMinor = 0;
      if (amounts.received) reg.balances.push({ ...balance, beneficiary: insurerBank(ctx, p.insurerId) });
    }
  const groups = new Map<string, TransferRecord[]>();
  for (const row of tx.transfers) {
    const history = groups.get(row.transferId) ?? [];
    history.push(row);
    groups.set(row.transferId, history);
  }
  const name = (id: string) => tx.directory.members.find(m => m.id === id)?.name ?? id;
  for (const [id, history] of groups) {
    const latest = history[0]!,
      request = history.at(-1)!;
    if (!request.snapshotEnc || !request.allocations.every(a => ctx.policies.has(a.policyId))) continue;
    if (!financial && !latest.advice) continue;
    const data = readTransfer(request, key);
    if (data.action !== 'request') throw new Error('Missing transfer request.');
    const decision = history.find(r => r.action === 'approve' || r.action === 'reject');
    const review = financial && decision ? readTransfer(decision, key) : undefined;
    const last = readTransfer(latest, key);
    const status = transferStatus(latest, now);
    reg.requests.push({
      ...data.plan,
      reversed: tx.events.some(e => e.kind === 'reversal' && tx.events.some(s => s.id === e.originId && s.settlement?.transferId === id)),
      id,
      revision: latest.revision,
      fingerprint: latest.fingerprint,
      status,
      requester: name(request.actorId),
      reviewer: decision && name(decision.actorId),
      reason: review && 'reason' in review ? review.reason : undefined,
      investigation: canSettle && 'evidence' in last ? last.evidence : undefined,
      requestedAt: request.createdAt.toISOString(),
      expiresAt: latest.expiresAt.toISOString(),
      canDecide: canApprove && status === 'pending' && request.actorId !== actorId,
      ...(last.action === 'confirm'
        ? {
            valueDate: last.bank.valueDate,
            reference: last.bank.reference,
            advice: ctx.register.canNotify || canSettle ? (latest.advice ?? undefined) : undefined,
          }
        : {}),
    });
  }
  reg.requests.sort((a, b) => b.requestedAt.localeCompare(a.requestedAt));
  return reg;
}

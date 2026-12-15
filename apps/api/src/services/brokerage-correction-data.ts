import {
  correctionCommandSchema,
  localDay,
  type CorrectionCommand,
  type CorrectionStatus,
  type CorrectionRegister,
  type InsurancePolicy,
} from '@crm-studio/shared';
import { decryptSecret } from '../lib/crypto.js';
import { effectiveEvents, policyBalances } from './brokerage-posting.js';
import type { BookTransaction, ClientEvent, CorrectionRecord } from './brokerage-store.js';
import type { policyContext } from './brokerage-policies.js';

export function readCorrection(row: CorrectionRecord, key: string) {
  if (!row.snapshotEnc) throw new Error('Missing protected correction evidence.');
  const input = correctionCommandSchema.parse(JSON.parse(decryptSecret(row.snapshotEnc, key)));
  if (
    input.action !== row.action ||
    input.requestId !== row.requestId ||
    input.setupRevision !== row.setupRevision ||
    input.revision + 1 !== row.revision ||
    ('caseId' in input ? input.caseId !== row.caseId : input.policyId !== row.policyId)
  )
    throw new Error('Invalid correction history.');
  return input;
}
export function correctionGroups(rows: CorrectionRecord[]) {
  const groups = new Map<string, CorrectionRecord[]>();
  for (const row of rows) {
    const group = groups.get(row.caseId) ?? [];
    group.push(row);
    groups.set(row.caseId, group);
  }
  for (const group of groups.values()) group.sort((a, b) => a.revision - b.revision);
  return groups;
}
export function caseState(group: CorrectionRecord[], events: ClientEvent[]) {
  const plan = group[0]!.plan!;
  const last = group.at(-1)!;
  let officeOutstandingMinor = plan.officeRecoveryMinor,
    insurerOutstandingMinor = plan.insurerRecoveryMinor;
  for (const e of events) {
    if (e.adjustment?.caseId !== last.caseId) continue;
    if (e.kind === 'officeRecovery') officeOutstandingMinor -= e.amountMinor;
    if (e.kind === 'insurerRecovery') insurerOutstandingMinor -= e.amountMinor;
  }
  let status: CorrectionStatus;
  switch (last.action) {
    case 'cancel':
    case 'reverse':
    case 'replace':
      status = 'pending';
      break;
    case 'reject':
      status = 'rejected';
      break;
    case 'approve':
    case 'recover':
      status = plan.kind !== 'cancel' || !plan.amountMinor ? 'completed' : officeOutstandingMinor || insurerOutstandingMinor ? 'recovering' : 'funded';
      break;
    case 'requestRefund':
      status = 'reviewRefund';
      break;
    case 'approveRefund':
      status = 'authorised';
      break;
    case 'uncertain':
      status = 'uncertain';
      break;
    case 'noDebit':
    case 'rejectRefund':
      status = 'funded';
      break;
    case 'refund':
      status = 'refunded';
      break;
  }
  return { status, officeOutstandingMinor, insurerOutstandingMinor };
}
export function canAdvanceCase(status: CorrectionStatus, action: CorrectionCommand['action']) {
  switch (status) {
    case 'pending':
      return action === 'approve' || action === 'reject';
    case 'recovering':
      return action === 'recover';
    case 'funded':
      return action === 'requestRefund';
    case 'reviewRefund':
      return action === 'approveRefund' || action === 'rejectRefund';
    case 'authorised':
      return action === 'uncertain' || action === 'refund' || action === 'noDebit';
    case 'uncertain':
      return action === 'refund' || action === 'noDebit';
    default:
      return false;
  }
}
export function restrictions(tx: BookTransaction, policies: ReadonlyMap<string, InsurancePolicy>) {
  const cancelled: string[] = [],
    pendingCorrections: string[] = [];
  for (const group of correctionGroups(tx.corrections).values()) {
    const first = group[0]!;
    if (!policies.has(first.policyId)) continue;
    const { status } = caseState(group, tx.events);
    if (first.action === 'cancel' && group.some(r => r.action === 'approve')) cancelled.push(first.policyId);
    if (!['completed', 'refunded', 'rejected'].includes(status)) pendingCorrections.push(first.policyId);
  }
  return { cancelled, pendingCorrections };
}
export function lastSource(events: ClientEvent[]) {
  return effectiveEvents(events).sort((a, b) => b.revision - a.revision)[0];
}
export function reversalSource(events: ClientEvent[], all: ClientEvent[]) {
  const source = lastSource(events);
  if (!source || source.adjustment || source.kind === 'allocation' || source.kind === 'unmatched') return;
  const transferId = source.settlement?.transferId;
  if (transferId && all.some(e => e.id !== source.id && e.settlement?.transferId === transferId)) return;
  return source;
}
export function policyEvents(tx: BookTransaction, p: InsurancePolicy) {
  return tx.events.filter(e => e.policyId === p.id);
}
export function correctionRegister(tx: BookTransaction, ctx: ReturnType<typeof policyContext>, actorId: string, key: string): CorrectionRegister | undefined {
  const perms = ctx.scope.permissions;
  const canCorrect = perms.includes('correct'),
    canRequest = perms.includes('request'),
    canSettle = perms.includes('settle'),
    approve = perms.includes('approve');
  if (!perms.includes('read') || !(canCorrect || canRequest || canSettle || approve)) return;
  const canReadEvidence = canCorrect || approve;
  const data: CorrectionRegister = { today: localDay(new Date(), tx.directory.timezone), canCorrect, canRequest, canSettle, cases: [], policies: [] };
  if (canCorrect)
    for (const p of ctx.policies.values()) {
      if (!p.notes.length) continue;
      const events = policyEvents(tx, p),
        source = reversalSource(events, tx.events);
      data.policies.push({
        policyId: p.id,
        eventRevision: events.length,
        receivedMinor: policyBalances(events).received,
        source: source ? { id: source.id, kind: source.kind, amountMinor: source.amountMinor, date: source.postingDate } : undefined,
      });
    }
  for (const [id, group] of correctionGroups(tx.corrections)) {
    const first = group[0]!,
      latest = group.at(-1)!;
    if (!ctx.policies.has(first.policyId) || !first.snapshotEnc) continue;
    const proposal = readCorrection(first, key);
    if (!('policyId' in proposal)) throw new Error('Missing correction request.');
    const state = caseState(group, tx.events);
    let beneficiary: string | undefined;
    const history = group.map(r => {
      const cmd = readCorrection(r, key);
      if ('instructions' in cmd) {
        const b = cmd.instructions;
        beneficiary = b.accountName + ' · ' + b.bank + ' ••••' + b.accountNumber.slice(-4);
      }
      return {
        action: r.action,
        actor: tx.directory.members.find(m => m.id === r.actorId)?.name ?? r.actorId,
        at: r.createdAt.toISOString(),
        reason: 'reason' in cmd ? cmd.reason : 'evidence' in cmd && (approve || canSettle || r.actorId === actorId) ? cmd.evidence : undefined,
        ...('bank' in cmd && (approve || canSettle)
          ? {
              reference: cmd.bank.reference,
              amountMinor: cmd.bank.amountMinor,
              date: cmd.bank.valueDate,
              from: cmd.action === 'recover' ? cmd.from : undefined,
            }
          : {}),
      };
    });
    data.cases.push({
      ...first.plan!,
      id,
      policyId: first.policyId,
      revision: latest.revision,
      ...state,
      reason: proposal.reason,
      evidence: canReadEvidence ? proposal.evidence : undefined,
      canReview: approve && latest.actorId !== actorId && (state.status === 'pending' || state.status === 'reviewRefund'),
      history,
      beneficiary: canRequest || approve || canSettle ? beneficiary : undefined,
    });
  }
  data.cases.sort((a, b) => b.history.at(-1)!.at.localeCompare(a.history.at(-1)!.at));
  return data;
}

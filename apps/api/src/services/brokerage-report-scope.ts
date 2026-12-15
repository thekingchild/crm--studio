import { localDay, type BrokerageReportFilter, type BrokerageRegister, type InsurancePolicy } from '@crm-studio/shared';
import { brokerageAccess, BrokerageError, readSnapshot } from './brokerage.js';
import { readRecord } from './brokerage-policies.js';
import { correctionGroups } from './brokerage-correction-data.js';
import type { BookTransaction, PolicyRecord } from './brokerage-store.js';

function deny(): never {
  throw new BrokerageError(403, 'This brokerage report is unavailable.');
}

export function reportAccess(tx: BookTransaction, actorId: string, key: string, f: BrokerageReportFilter, download?: BrokerageRegister) {
  const book = tx.book ?? deny();
  const actor = tx.directory.members.find(m => m.id === actorId) ?? deny();
  const { permissions, status } = brokerageAccess(actor, tx.head, readSnapshot(tx.head, key));
  if (!permissions.includes('read') || !['active', 'winding_down', 'archived'].includes(status)) deny();
  const filtered = !!(f.customerId || f.policyId || f.insurerId || f.insuranceClass);
  const owner = actor.roleKey === 'owner';
  const customers = tx.clients!.customers;
  const allowed = new Set(customers.filter(c => owner || c.ownerId === actorId).map(c => c.id));
  const allocated = new Set(tx.events.filter(e => e.kind === 'allocation' && e.postingDate <= f.through).map(e => e.originId));
  const whole =
    tx.events.every(e => (e.customerId ? allowed.has(e.customerId) : owner || e.postingDate > f.through || allocated.has(e.id))) &&
    tx.records.every(r => r.kind !== 'policy' || (r.customerId && allowed.has(r.customerId)));
  const canCombine = whole && !filtered && allowed.size === customers.length && actor.accounting && actor.services;
  if (f.combined && !canCombine) deny();
  const exports: BrokerageRegister[] = [];
  if (permissions.includes('export')) {
    exports.push('premiums', 'returns', 'renewals');
    if (actor.accounting) exports.push('insurers', 'commissions', 'tax', 'movements', 'aged', 'follow-up', 'regulatory');
  }
  if (download && (!exports.includes(download) || f.combined)) deny();
  return { book, allowed, owner, whole, filtered, canCombine, exports, financial: actor.accounting, reconcile: whole && permissions.includes('reconcile') };
}

// Find the last instant of the local day, including transitions at midnight.
// Today's pending reservations use the actual report time.
function cutoff(through: string, zone: string, now: Date) {
  if (through === localDay(now, zone)) return now;
  let low = Date.parse(through) - 86400000,
    high = low + 3 * 86400000;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (localDay(new Date(middle), zone) <= through) low = middle;
    else high = middle;
  }
  return new Date(low);
}

export function reportScope(tx: BookTransaction, access: ReturnType<typeof reportAccess>, key: string, f: BrokerageReportFilter, now: Date) {
  const { through } = f;
  const asOf = cutoff(through, tx.directory.timezone, now);
  const posted = tx.events.filter(e => e.postingDate <= through);
  const postedPolicies = new Set(posted.map(e => e.policyId));
  const records = new Map<string, PolicyRecord>();
  // Revisions descend. For a late posting that predates the register, use
  // only the earliest placement identity, never later documents or demand.
  for (const r of tx.records) {
    if (r.kind !== 'policy' || !r.customerId || !access.allowed.has(r.customerId) || records.has(r.entityId)) continue;
    if (r.createdAt <= asOf || (r.revision === 1 && postedPolicies.has(r.entityId))) records.set(r.entityId, r);
  }
  const policies = new Map<string, InsurancePolicy>();
  const renewed = new Set<string>();
  for (const r of records.values()) {
    const data = readRecord(r, key);
    if (data.kind !== 'policy') deny();
    const p = data.policy;
    if (p.renewedFrom && r.createdAt <= asOf) renewed.add(p.renewedFrom);
    if (
      (f.customerId && p.customerId !== f.customerId) ||
      (f.policyId && p.id !== f.policyId) ||
      (f.insurerId && p.insurerId !== f.insurerId) ||
      (f.insuranceClass && p.agreement.insuranceClass.toLowerCase() !== f.insuranceClass.toLowerCase())
    )
      continue;
    policies.set(p.id, p);
  }
  const origins = new Set(posted.filter(e => e.kind === 'allocation' && e.policyId && policies.has(e.policyId)).map(e => e.originId));
  const events = posted
    .filter(e => (e.policyId ? policies.has(e.policyId) : origins.has(e.id) || (access.owner && !access.filtered)))
    .sort(
      (a, b) => a.postingDate.localeCompare(b.postingDate) || a.createdAt.localeCompare(b.createdAt) || a.revision - b.revision || a.id.localeCompare(b.id),
    );
  const postedIds = new Set(events.map(e => e.id));
  const postedTransfers = new Set(events.map(e => e.settlement?.transferId));
  const transfers = tx.transfers.filter(r => (r.action === 'confirm' ? postedTransfers.has(r.transferId) : r.createdAt <= asOf));
  const commissions = tx.commissions.filter(r => r.effectiveOn <= through);
  const corrections: BookTransaction['corrections'] = [];
  const cancellations = new Map<string, { id: string; date: string; amountMinor: number }>();
  for (const group of correctionGroups(tx.corrections).values()) {
    const first = group[0]!,
      plan = first.plan!;
    if (!policies.has(first.policyId)) continue;
    const approved = plan.postingDate <= through && group.some(r => r.action === 'approve');
    if (approved && plan.kind === 'cancel') cancellations.set(first.policyId, { id: first.caseId, date: plan.postingDate, amountMinor: plan.amountMinor });
    for (const row of group) {
      if (row.action === 'approve' ? approved : row.createdAt <= asOf || (approved && row === first) || row.eventIds.some(id => postedIds.has(id)))
        corrections.push(row);
    }
  }
  const scoped = { ...tx, events, transfers, commissions, corrections };
  return { scoped, asOf, policies, renewed, cancellations };
}

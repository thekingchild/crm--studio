import { z } from 'zod';
import {
  commissionRuleSchema,
  commissionPreviewSchema,
  localDay,
  planningSum,
  taxPortion,
  type InsurancePolicy,
  type CommissionRegister,
  type BrokerageAccess,
  type CommissionVersion,
  type PolicyCommission,
} from '@crm-studio/shared';
import type { BookTransaction, CommissionRecord } from './brokerage-store.js';
import { decryptSecret } from '../lib/crypto.js';
import { reservations } from './brokerage-transfer-data.js';
import { restrictions } from './brokerage-correction-data.js';
import { effectiveEvents, policyBalances } from './brokerage-posting.js';

export const commissionSnapshot = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('propose'), rule: commissionRuleSchema }),
  z.strictObject({ action: z.enum(['approve', 'reject', 'hold', 'release']), reason: z.string().min(3).max(300) }),
  commissionPreviewSchema.extend({ action: z.literal('recognise'), riskEvidence: z.string().min(1), agreementVersion: z.int().positive() }),
]);
export function readCommission(row: CommissionRecord, key: string) {
  if (!row.snapshotEnc) throw new Error('Protected commission data unavailable.');
  const data = commissionSnapshot.parse(JSON.parse(decryptSecret(row.snapshotEnc, key)));
  if (
    data.action !== row.action ||
    (data.action === 'recognise' && (data.policyId !== row.policyId || data.revision + 1 !== row.revision || data.setupRevision !== row.setupRevision))
  )
    throw new Error('Inconsistent commission history.');
  return data;
}

export function effectiveRule(rules: CommissionVersion[], today: string) {
  // Once superseded, an older version cannot come back into force on expiry.
  const latest = rules
    .filter(r => r.status === 'approved' && r.reviewedOn! <= today && r.rule.effectiveFrom <= today)
    .sort((a, b) => b.rule.effectiveFrom.localeCompare(a.rule.effectiveFrom) || b.version - a.version)[0];
  return latest && latest.rule.expiresOn >= today ? latest : undefined;
}

export function commissionRegister(
  tx: BookTransaction,
  scope: BrokerageAccess,
  policies: Map<string, InsurancePolicy>,
  key: string,
  now = new Date(),
): CommissionRegister | undefined {
  const canRecognise = scope.permissions.includes('recognise'),
    canReview = scope.permissions.includes('reviewRules');
  if (!scope.permissions.includes('read') || (!canRecognise && !canReview)) return;
  const today = localDay(now, tx.directory.timezone);
  const rules: CommissionVersion[] = [];
  const decisions = tx.commissions.filter(r => !r.policyId).sort((a, b) => a.revision - b.revision);
  for (const row of decisions) {
    const data = readCommission(row, key);
    if (data.action === 'propose') rules.push({ version: row.ruleVersion!, rule: data.rule, proposedBy: row.actorId, status: 'pending' });
    else if (data.action === 'approve' || data.action === 'reject') {
      const version = rules.at(-1)!;
      version.status = data.action === 'approve' ? 'approved' : 'rejected';
      version.reviewedBy = row.actorId;
      version.reviewedOn = row.effectiveOn;
      version.reason = data.reason;
    }
  }
  const current = effectiveRule(rules, today);
  const register: CommissionRegister = {
    revision: decisions.length,
    today,
    canRecognise,
    canReview,
    rules,
    current: current?.version,
    expiring: !!current && Date.parse(current.rule.expiresOn) - Date.parse(today) <= 30 * 86400000,
    policies: [],
    schedule: [],
  };
  if (!canRecognise) return register;
  const schedule = new Map<string, CommissionRegister['schedule'][number]>();
  const { cancelled, pendingCorrections } = restrictions(tx, policies);
  for (const p of policies.values()) {
    const rows = tx.commissions.filter(r => r.policyId === p.id).sort((a, b) => a.revision - b.revision);
    const events = tx.events.filter(e => e.policyId === p.id);
    const balances = policyBalances(events);
    const reserved = reservations(tx.transfers, p.id, now);
    const history: PolicyCommission['history'] = [],
      entries: PolicyCommission['entries'] = [];
    for (const row of rows) {
      const info = readCommission(row, key);
      if (info.action === 'hold' || info.action === 'release') history.push({ action: info.action, date: row.effectiveOn, reason: info.reason });
      if (info.action !== 'recognise') continue;
      const event = events.find(e => e.id === row.eventId);
      if (!event?.commission || !event.journalId) throw new Error('Commission posting missing.');
      const amounts = event.commission;
      const reversed = events.some(e => e.kind === 'reversal' && e.originId === event.id);
      entries.push({
        reversed,
        date: event.postingDate,
        eventId: event.id,
        journalId: event.journalId,
        amounts,
        placement: info.placement,
        entitlement: info.entitlement,
        withholding: info.withholding,
      });
      if (reversed) continue;
      const credit = tx.corrections
        .find(r => r.policyId === p.id && r.plan && events.some(e => e.kind === 'return' && e.adjustment?.caseId === r.caseId))
        ?.plan?.credits.find(c => c.eventId === event.id);
      const period = event.postingDate.slice(0, 4),
        ruleVersion = amounts.ruleVersion;
      const group = period + '/' + ruleVersion;
      const item = schedule.get(group) ?? { period, ruleVersion, baseMinor: 0, levyMinor: 0 };
      item.baseMinor = planningSum(item.baseMinor, amounts.levyBaseMinor - (credit?.levyBaseMinor ?? 0));
      item.levyMinor = planningSum(item.levyMinor, amounts.levyMinor - (credit?.levyMinor ?? 0));
      schedule.set(group, item);
    }
    const held = history.at(-1)?.action === 'hold';
    const rounding = current?.rule.rounding ?? 'half-up';
    let issue: PolicyCommission['issue'];
    if (cancelled.includes(p.id) || pendingCorrections.includes(p.id)) issue = 'correction';
    else if (held) issue = 'hold';
    else if (!current) issue = 'rule';
    else if (!p.riskDelivery) issue = 'risk';
    else if (!balances.received) issue = 'receipt';
    else if (!p.agreement.partialCommission && balances.received < p.premiumMinor) issue = 'full';
    else if (taxPortion(balances.received, p.commissionBps, rounding) <= balances.earned || !balances.insurerPayable) issue = 'limit';
    register.policies.push({
      policyId: p.id,
      revision: rows.length,
      held,
      history,
      entries,
      issue,
      expectedMinor: taxPortion(p.premiumMinor, p.commissionBps, rounding),
      earnedMinor: balances.earned,
      // Transfer reservations belong to the approval workflow. Recognition
      // alone neither reserves a payment nor increases Office Bank cash.
      reservedMinor: reserved.office - reserved.disputed,
      transferredMinor: effectiveEvents(events).reduce(
        (n, e) => planningSum(n, e.kind === 'transfer' ? e.amountMinor : e.kind === 'officeRecovery' ? -e.amountMinor : 0),
        0,
      ),
      availableMinor: held || pendingCorrections.includes(p.id) ? 0 : balances.dueToOffice - reserved.office,
    });
  }
  register.schedule = [...schedule.values()].sort((a, b) => b.period.localeCompare(a.period) || b.ruleVersion - a.ruleVersion);
  return register;
}

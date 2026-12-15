import {
  collectionDeadlines,
  localDay,
  planningSum,
  type BrokerageCredit,
  type BrokerageRegister,
  type BrokerageReport,
  type BrokerageReportFilter,
  type FinancialActivity,
  type PremiumActivity,
  type ReportPolicy,
  type ServiceActivity,
} from '@crm-studio/shared';
import type { BrokerageStore, BookTransaction, ClientEvent } from './brokerage-store.js';
import { reportAccess, reportScope } from './brokerage-report-scope.js';
import { balanceFor } from './brokerage-transfer-data.js';
import { restrictions } from './brokerage-correction-data.js';
import { creditsFor } from './brokerage-correction-lines.js';
import { readCollection } from './brokerage-collection-data.js';
import { clientReview } from './brokerage-review.js';
import { openBatch } from './brokerage-statement-data.js';
import { officeActivity } from './brokerage-office-report.js';
import type { ReportService } from './report-service.js';
import { reviewForms } from './brokerage-exports.js';

type Access = ReturnType<typeof reportAccess>;
type Scope = ReturnType<typeof reportScope>;
const dayMs = 86400000;
const premium = (): PremiumActivity => ({ demandedMinor: 0, collectedMinor: 0, returnedMinor: 0, refundedMinor: 0 });
const financial = (): FinancialActivity => ({ earnedMinor: 0, incomeMinor: 0, transferredMinor: 0, remittedMinor: 0 });
function addTotals<K extends string>(total: Record<K, number>, row: Record<K, number>) {
  for (const k of Object.keys(total) as K[]) total[k] = planningSum(total[k], row[k]);
}

function review(tx: BookTransaction, access: Access, scope: Scope, report: BrokerageReport, key: string) {
  const { scoped } = scope;
  const { from, through } = report;
  const after = new Date(Date.parse(from) - dayMs).toISOString().slice(0, 10);
  // A bank statement must be checked against the complete book even when the
  // visible trial and insurer statement are for a single customer.
  const complete = access.reconcile
    ? clientReview(
        { ...tx, book: access.book, transfers: scoped.transfers, corrections: scoped.corrections, statements: tx.batches.map(b => openBatch(b, key)) },
        through,
        after,
        key,
      )
    : undefined;
  const linked = new Set(scoped.events.map(e => e.journalId));
  const { snapshot, insurers } =
    complete && !access.filtered
      ? complete
      : clientReview(
          { ...scoped, book: access.book, journals: tx.journals.filter(j => linked.has(j.id)), statements: [], officeStatements: [] },
          through,
          after,
          key,
        );
  const { trial, heldMinor, unappliedMinor, differenceMinor } = snapshot;
  const names = new Map(report.policies.map(p => [p.insurerId, p.insurer]));
  const finance: NonNullable<BrokerageReport['finance']> = {
    activity: financial(),
    position: {
      insurerMinor: 0,
      officeMinor: 0,
      reservedOfficeMinor: 0,
      availableOfficeMinor: 0,
      reservedInsurerMinor: 0,
      availableInsurerMinor: 0,
      returnMinor: 0,
    },
    trial,
    heldMinor,
    unappliedMinor,
    differenceMinor,
    insurers: insurers.map(i => ({ ...i, name: names.get(i.id) ?? i.id })),
    commissions: [],
    movements: [],
    aged: [],
    forms: reviewForms(from, through, report.scope === 'workspace'),
  };
  for (const o of snapshot.obligations) {
    if (o.account !== 'insurerPayable' || !o.policyId || !o.insurerId) continue;
    const { sourceId, amountMinor, dueOn } = o;
    finance.aged.push({
      policyId: o.policyId,
      insurerId: o.insurerId,
      sourceId,
      amountMinor,
      dueOn,
      daysOverdue: Math.max(0, (Date.parse(through) - Date.parse(dueOn)) / dayMs),
    });
  }
  if (complete) {
    const { exceptions, signed } = complete.snapshot;
    const sources = new Set(scoped.events.map(e => e.id));
    const matches = new Set(scoped.events.map(e => complete.clientMatches.get(e.id)));
    for (const l of complete.snapshot.links) if (sources.has(l.eventId)) matches.add(l.officeStatement);
    report.reconciliation = {
      exceptions: access.filtered ? exceptions.filter(e => sources.has(e.sourceId) || (e.policyId && scope.policies.has(e.policyId))) : exceptions,
      signed: access.filtered ? signed.filter(s => matches.has(s.id)) : signed,
    };
  }
  report.finance = finance;
  return complete;
}

function credit(row: BrokerageCredit, sign: number): BrokerageCredit {
  const { eventId, date, ruleVersion } = row;
  return {
    eventId,
    date,
    ruleVersion,
    feeMinor: row.feeMinor * sign,
    incomeMinor: row.incomeMinor * sign,
    vatMinor: row.vatMinor * sign,
    separateVatMinor: row.separateVatMinor * sign,
    withholdingMinor: row.withholdingMinor * sign,
    deductionMinor: row.deductionMinor * sign,
    levyBaseMinor: row.levyBaseMinor * sign,
    levyMinor: row.levyMinor * sign,
  };
}

function activities(report: BrokerageReport, scope: Scope, complete: ReturnType<typeof review>, key: string) {
  const { scoped: tx, asOf } = scope;
  const { finance } = report;
  const policies = new Map(report.policies.map(p => [p.id, p]));
  const byId = new Map(tx.events.map(e => [e.id, e]));
  const byEvent = new Map(tx.collections.filter(r => r.eventId).map(r => [r.eventId, r]));
  const latest = new Map<string, (typeof tx.collections)[number]>();
  for (const r of tx.collections) if (!latest.has(r.collectionId)) latest.set(r.collectionId, r);
  const plans = new Map(tx.corrections.filter(r => r.plan).map(r => [r.caseId, r.plan!]));
  const reversed = new Set(tx.events.filter(e => e.kind === 'reversal').map(e => e.originId));
  const links = new Map(complete?.snapshot.links.map(l => [l.eventId, l.officeStatement]));
  for (const e of tx.events) {
    const { id, kind, policyId, postingDate: date, journalId } = e;
    const p = policyId ? policies.get(policyId) : undefined;
    const record = byEvent.get(id);
    if (record && p && e.allocatedMinor && !reversed.has(id) && !p.cancelledOn) {
      const data = readCollection(latest.get(record.collectionId)!, key);
      const deadline = new Date(collectionDeadlines(data.bank.timing, data.timezone).noticeDueAt);
      if (!data.log.some(l => l.action === 'delivered' && new Date(l.at) <= asOf))
        report.issues.push({
          kind: deadline < asOf ? 'notice' : 'pendingNotice',
          policyId: p.id,
          date: localDay(deadline, data.timezone),
          sourceId: record.collectionId,
          dueAt: deadline.toISOString(),
        });
    }
    if (date < report.from) continue;
    const recordedOn = localDay(new Date(e.createdAt), tx.directory.timezone);
    const original = kind === 'reversal' ? byId.get(e.originId!)! : e;
    const sign = kind === 'reversal' ? -1 : 1;
    const receipt = byEvent.get(original.id)?.receipt ?? undefined;
    if (finance) {
      const bank = e.lines.find(l => l.account === 'clientBank');
      const liability = (account: ClientEvent['lines'][number]['account']) =>
        e.lines.filter(l => l.account === account).reduce((n, l) => planningSum(n, l.creditMinor, -l.debitMinor), 0);
      finance.movements.push({
        id,
        policyId,
        date,
        recordedOn,
        kind,
        sourceId: e.originId ?? e.settlement?.transferId ?? e.adjustment?.caseId,
        receipt,
        debitMinor: bank?.debitMinor ?? 0,
        creditMinor: bank?.creditMinor ?? 0,
        insurerMinor: liability('insurerPayable'),
        officeMinor: liability('dueToOffice'),
        returnMinor: liability('returnPayable'),
        unappliedMinor: liability('unapplied'),
        journalId: journalId ?? undefined,
        clientStatement: complete?.clientMatches.get(id),
        officeStatement: links.get(id),
      });
    }
    if (!p || !policyId) continue;
    const applied = original.kind === 'receipt' || original.kind === 'allocation';
    if (applied) {
      const amountMinor = sign * (original.allocatedMinor ?? original.amountMinor);
      p.activity.collectedMinor = planningSum(p.activity.collectedMinor, amountMinor);
      report.receipts.push({ id, policyId, date, recordedOn, number: receipt, amountMinor, reverses: kind === 'reversal' ? original.id : undefined });
    }
    if (kind === 'return') p.activity.returnedMinor = planningSum(p.activity.returnedMinor, e.amountMinor);
    if (kind === 'refund') p.activity.refundedMinor = planningSum(p.activity.refundedMinor, e.amountMinor);
    if (e.adjustment && (finance || kind === 'return' || kind === 'refund' || applied))
      report.returns.push({ id, caseId: e.adjustment.caseId, policyId, date, kind, amountMinor: sign * e.amountMinor, sourceId: e.originId ?? undefined });
    if (!p.finance || !finance) continue;
    const a = p.finance.activity;
    if (original.kind === 'transfer') a.transferredMinor = planningSum(a.transferredMinor, sign * e.amountMinor);
    if (original.kind === 'remittance') a.remittedMinor = planningSum(a.remittedMinor, sign * e.amountMinor);
    // A return credits the amounts stored on the approved plan, never today's rule.
    const credits = kind === 'commission' ? creditsFor([e], 1, 1) : kind === 'return' || kind === 'reversal' ? plans.get(e.adjustment!.caseId)!.credits : [];
    for (const row of credits) {
      const signed = credit(row, kind === 'commission' ? 1 : -1);
      finance.commissions.push({ ...signed, date, id, policyId, journalId, kind });
      a.earnedMinor = planningSum(a.earnedMinor, signed.feeMinor);
      a.incomeMinor = planningSum(a.incomeMinor, signed.incomeMinor);
    }
    if (original.kind === 'commission' && !original.commission) {
      a.earnedMinor = planningSum(a.earnedMinor, sign * e.amountMinor);
      a.incomeMinor = planningSum(a.incomeMinor, sign * e.amountMinor);
    }
  }
}

function build(tx: BookTransaction, access: Access, f: BrokerageReportFilter, key: string, service?: ServiceActivity) {
  const now = new Date();
  const { from, through } = f;
  const scope = reportScope(tx, access, key, f, now);
  const { asOf, scoped, policies, cancellations, renewed } = scope;
  const pending = new Set(restrictions(scoped, policies).pendingCorrections);
  const report: BrokerageReport = {
    from,
    through,
    generatedAt: now.toISOString(),
    scope: access.filtered ? 'filtered' : access.whole ? 'workspace' : 'assigned',
    canCombine: access.canCombine,
    exports: access.exports,
    activity: premium(),
    outstandingMinor: 0,
    policies: [],
    receipts: [],
    returns: [],
    issues: [],
  };
  for (const p of policies.values()) {
    const first = p.notes[0];
    const issuedOn = first && localDay(new Date(first.issuedAt), tx.directory.timezone);
    const { id, reference, policyNumber, customerId, customer, insurerId, insurer, due, inception, expiry } = p;
    const cancelled = cancellations.get(id);
    const demandMinor = issuedOn ? p.premiumMinor : 0;
    const { balance, amounts } = balanceFor(scoped, p, asOf);
    const row: ReportPolicy = {
      id,
      reference,
      policyNumber,
      customerId,
      customer,
      insurerId,
      insurer,
      due,
      inception,
      expiry,
      insuranceClass: p.agreement.insuranceClass,
      note: p.notes.at(-1)?.number,
      issuedOn,
      cancelledOn: cancelled?.date,
      demandMinor,
      receivedMinor: amounts.received,
      outstandingMinor: cancelled ? 0 : Math.max(0, demandMinor - amounts.received),
      activity: premium(),
    };
    if (issuedOn && issuedOn >= from) row.activity.demandedMinor = demandMinor;
    if (cancelled && cancelled.date >= from)
      report.returns.push({ id: cancelled.id, caseId: cancelled.id, date: cancelled.date, policyId: id, kind: 'cancel', amountMinor: cancelled.amountMinor });
    if (issuedOn && !cancelled) {
      const missing = (kind: 'cover' | 'risk' | 'number') => report.issues.push({ kind, policyId: id, date: issuedOn, sourceId: first!.number });
      if (!p.cover) missing('cover');
      if (!policyNumber) missing('number');
      if (!p.riskDelivery) missing('risk');
      if (!renewed.has(id) && expiry >= through && Date.parse(expiry) - Date.parse(through) <= 90 * dayMs)
        report.issues.push({ kind: 'renewal', policyId: id, date: expiry, sourceId: id });
    }
    if (access.financial)
      row.finance = {
        activity: financial(),
        position: {
          held: balance.held,
          insurerMinor: amounts.insurerPayable,
          officeMinor: amounts.dueToOffice,
          returnMinor: amounts.returnPayable,
          reservedInsurerMinor: balance.reservedInsurerMinor,
          reservedOfficeMinor: balance.reservedOfficeMinor,
          availableInsurerMinor: pending.has(id) ? 0 : balance.insurerMinor,
          availableOfficeMinor: pending.has(id) ? 0 : balance.officeMinor,
        },
      };
    report.policies.push(row);
  }
  report.policies.sort((a, b) => a.reference.localeCompare(b.reference) || a.id.localeCompare(b.id));
  const complete = access.financial ? review(tx, access, scope, report, key) : undefined;
  activities(report, scope, complete, key);
  for (const p of report.policies) {
    addTotals(report.activity, p.activity);
    report.outstandingMinor = planningSum(report.outstandingMinor, p.outstandingMinor);
    if (report.finance && p.finance) {
      addTotals(report.finance.activity, p.finance.activity);
      const { held: _, ...position } = p.finance.position;
      addTotals(report.finance.position, position);
    }
  }
  report.issues.sort((a, b) => a.date.localeCompare(b.date) || a.policyId.localeCompare(b.policyId));
  report.returns.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  if (service) report.combined = { service, office: officeActivity(tx, access.book, f) };
  return report;
}

export class BrokerageReports {
  constructor(
    private store: BrokerageStore,
    private key: string,
    private reports: ReportService,
  ) {}
  async report(ws: string, actorId: string, f: BrokerageReportFilter, download?: BrokerageRegister) {
    let service: ServiceActivity | undefined;
    if (f.combined) {
      // Keep the separate service read outside the accounting lock and recheck
      // the staff member, assignments and grants before returning either book.
      await this.store.transaction(ws, { register: true }, tx => reportAccess(tx, actorId, this.key, f, download));
      service = await this.reports.getServiceActivity(ws, f.from, f.through);
    }
    return this.store.transaction(ws, { register: true, reconciliation: true }, tx =>
      build(tx, reportAccess(tx, actorId, this.key, f, download), f, this.key, service),
    );
  }
}

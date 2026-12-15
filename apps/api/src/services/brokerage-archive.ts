import { correctionPlanSchema, correctionKinds, type CorrectionKind } from '@crm-studio/shared';
import { cancellation, correctionLines, reversal } from './brokerage-correction-lines.js';
import { readCorrection, canAdvanceCase, caseState, lastSource, reversalSource } from './brokerage-correction-data.js';
import { isDeepStrictEqual } from 'node:util';
import { readTransfer, allocationEvidence, canAdvanceTransfer } from './brokerage-transfer-data.js';
import { readCommission } from './brokerage-commission-data.js';
import { commissionAmountsSchema, commissionShare, type CommissionEntry, type CommissionVersion } from '@crm-studio/shared';
import { readRecord } from './brokerage-policies.js';
import { z } from 'zod';
import { isBrokerageControl, brokerageKinds, brokerageDocumentSchema, controlKeys, brokerageControls } from '@crm-studio/shared';
import type { AccountingSettings, AccountRecord, JournalRecord } from './accounting-store.js';
import type { BookRecords, ClientEvent, Delivery, PolicyRecord } from './brokerage-store.js';
import type { Book } from './brokerage-bank.js';
import { readCollection } from './brokerage-collection-data.js';
import { effectiveEvents, bankEvidence, clientLines, policyBalances, commissionLines } from './brokerage-posting.js';
import { bankAccount } from './payment-mapping.js';

type Tables = Record<string, Record<string, unknown>[]>;
const fail = (): never => {
  throw new Error('Invalid brokerage book, allocation, journal or pending document in archive.');
};

// Also validate links inside JSON arrays and to the office chart before replacing data.
export function restoreBooks(tables: Tables) {
  const [book] = (tables.brokerage_books ?? []) as Book[];
  const events = (tables.brokerage_events ?? []) as ClientEvent[];
  const deliveries = (tables.brokerage_deliveries ?? []) as Delivery[];
  const journals = new Map(((tables.accounting_journals ?? []) as JournalRecord[]).map(j => [j.id, j]));
  const accounts = new Map(((tables.accounting_accounts ?? []) as AccountRecord[]).map(a => [a.id, a]));
  const settings = tables.accounting_settings?.[0] as AccountingSettings | undefined;
  if (!book) {
    if (events.length || deliveries.length || [...journals.values()].some(j => j.sourceType === 'brokerage')) fail();
    // A cancelled setup leaves its protected office accounts available for reuse.
    if (settings && [...accounts.values()].some(a => isBrokerageControl(a.systemKey))) {
      const brokerage: BookRecords = { events: [], deliveries: [], revisions: [] };
      return { settings, accounts, journals, brokerage };
    }
    return;
  }
  if (
    tables.brokerage_books?.length !== 1 ||
    !settings ||
    settings.currency !== 'NGN' ||
    book.currency !== 'NGN' ||
    !z.uuid().safeParse(book.clientBankId).success ||
    accounts.has(book.clientBankId) ||
    !bankAccount({ settings, accounts }, book.officeAccountId) ||
    book.clientFingerprint === book.officeFingerprint ||
    !tables.brokerage_revisions?.some(row => row.revision === book.setupRevision && row.action === 'provision')
  )
    return fail();
  for (const key of controlKeys) {
    const a = accounts.get(book.controls[key]);
    if (!a || a.systemKey !== 'brokerage:' + key || a.archived || a.isGroup || a.currency !== 'NGN' || a.accountClass !== brokerageControls[key].accountClass)
      fail();
  }
  const policies = new Map<string, ClientEvent[]>();
  const holds = new Map(events.filter(e => e.kind === 'unmatched').map(e => [e.id, e]));
  const pending = new Map(deliveries.map(d => [d.eventId, d]));
  if (pending.size !== deliveries.length) fail();
  const linked = new Set<string>();
  const requests = new Set<string>(),
    evidence = new Set<string>();
  const active = new Set(tables.brokerage_revisions?.filter(r => r.status === 'active' || r.status === 'winding_down').map(r => r.revision));
  for (const e of [...events].sort((a, b) => a.revision - b.revision)) {
    const group = e.policyId ?? e.id;
    const policy = policies.get(group) ?? [];
    if (e.kind === 'allocation') {
      const held = e.originId && holds.get(e.originId);
      if (!held || held.amountMinor !== e.amountMinor || held.postingDate > e.postingDate) fail();
      holds.delete(e.originId!);
    } else if (e.kind === 'reversal') {
      if (!e.originId || lastSource(policy)?.id !== e.originId) fail();
    } else if (e.originId) fail();
    const corrected = correctionKinds.includes(e.kind as CorrectionKind);
    if (corrected !== !!e.adjustment) fail();
    if (
      (e.settlement && e.kind !== 'remittance' && e.kind !== 'transfer') ||
      (!e.settlement && (e.kind === 'remittance' || e.kind === 'transfer') && policy.some(p => p.allocatedMinor != null)) ||
      e.clientBankId !== book.clientBankId ||
      !active.has(e.setupRevision) ||
      requests.has(e.requestId) ||
      evidence.has(e.evidenceHash) ||
      policy.some(
        previous => previous.postingDate > e.postingDate && !(e.kind === 'receipt' && (previous.kind === 'receipt' || previous.kind === 'allocation')),
      ) ||
      (e.kind === 'unmatched'
        ? e.policyId !== null || e.insurerId !== null || e.customerId !== null
        : !e.policyId ||
          !e.insurerId ||
          !e.customerId ||
          (!corrected && e.kind !== 'allocation' && !brokerageKinds.includes(e.kind as (typeof brokerageKinds)[number]))) ||
      e.revision !== policy.length + 1 ||
      (policy[0] && (policy[0].insurerId !== e.insurerId || policy[0].customerId !== e.customerId)) ||
      !Number.isSafeInteger(e.amountMinor) ||
      e.amountMinor <= 0
    )
      fail();
    requests.add(e.requestId);
    evidence.add(e.evidenceHash);
    let adjustment;
    if (e.adjustment) {
      const plan = correctionPlanSchema.parse(tables.brokerage_corrections?.find(r => r.caseId === e.adjustment!.caseId && r.revision === 1)?.plan);
      if (
        e.document ||
        e.allocatedMinor != null ||
        e.commission ||
        e.adjustment.earnedMinor !== (e.kind === 'return' ? plan.credits.reduce((n, c) => n + c.feeMinor, 0) : 0) ||
        e.adjustment.officeMinor !== (e.kind === 'return' ? plan.officeMinor : 0)
      )
        fail();
      adjustment = correctionLines(
        book,
        e.kind as CorrectionKind,
        plan,
        e.amountMinor,
        policy.find(p => p.id === e.originId),
      );
    }
    const expected =
      adjustment?.lines ?? clientLines(e.kind as Parameters<typeof clientLines>[0], e.amountMinor, e.allocatedMinor, e.settlement?.disputedMinor);
    if (
      e.lines.length !== expected.length ||
      expected.some((l, i) => l.account !== e.lines[i]?.account || l.debitMinor !== e.lines[i]?.debitMinor || l.creditMinor !== e.lines[i]?.creditMinor)
    )
      fail();
    if (e.commission) {
      const amounts = commissionAmountsSchema.parse(e.commission);
      const previous = policyBalances(policy);
      if (
        e.kind !== 'commission' ||
        amounts.deductionMinor !== e.amountMinor ||
        amounts.eligibleMinor !== previous.received ||
        e.amountMinor > previous.insurerPayable ||
        effectiveEvents(policy).some(p => p.commission && p.commission.eligibleMinor >= amounts.eligibleMinor)
      )
        fail();
    }
    policy.push(e);
    policies.set(group, policy);
    if (adjustment) policyBalances(policy);
    if (e.kind === 'commission' || e.kind === 'transfer' || adjustment?.office.length) {
      const journal = e.journalId && journals.get(e.journalId);
      const { commissionReceivable, commissionIncome } = book.controls;
      const office = adjustment
        ? adjustment.office
        : e.commission
          ? commissionLines(book.controls, e.commission)
          : [
              { accountId: e.kind === 'commission' ? commissionReceivable : book.officeAccountId, debitMinor: e.amountMinor, creditMinor: 0 },
              { accountId: e.kind === 'commission' ? commissionIncome : commissionReceivable, debitMinor: 0, creditMinor: e.amountMinor },
            ];
      if (
        !journal ||
        journal.status !== 'posted' ||
        journal.sourceType !== 'brokerage' ||
        journal.sourceId !== e.id ||
        journal.currency !== 'NGN' ||
        journal.postingDate !== e.postingDate ||
        !isDeepStrictEqual(journal.lines, office)
      )
        return fail();
      linked.add(journal.id);
    } else if (e.journalId) fail();
    if (e.document) {
      const doc = brokerageDocumentSchema.parse(e.document),
        d = pending.get(e.id);
      if (
        !d ||
        d.documentId !== doc.id ||
        d.version !== doc.version ||
        d.status !== 'pending' ||
        !(
          ((e.kind === 'receipt' || e.kind === 'allocation') && doc.kind === 'receipt' && doc.audience === 'customer') ||
          (e.kind === 'remittance' && doc.kind === 'advice' && doc.audience === 'insurer')
        ) ||
        doc.recipientId !== (doc.audience === 'customer' ? e.customerId : e.insurerId)
      )
        fail();
      pending.delete(e.id);
    }
  }
  if (pending.size || [...journals.values()].some(j => j.sourceType === 'brokerage' && !linked.has(j.id))) fail();
  for (const policy of policies.values()) policyBalances(policy);
  const brokerage: BookRecords = { book, events, deliveries, revisions: [] };
  return { settings, accounts, journals, brokerage };
}

const recordRow = z.strictObject({
  workspaceId: z.uuid(),
  entityId: z.uuid(),
  revision: z.int().positive(),
  setupRevision: z.int().positive(),
  customerId: z.uuid().nullable(),
  kind: z.enum(['policy', 'insurer']),
  requestId: z.uuid(),
  actorId: z.uuid(),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  action: z.enum([
    'insurer',
    'beneficiary',
    'recipients',
    'agreement',
    'place',
    'renew',
    'edit',
    'number',
    'issue',
    'replace',
    'riskDelivery',
    'fileCover',
    'coverDelivery',
  ]),
  sequence: z.int().positive().nullable(),
  number: z
    .string()
    .regex(/^[A-Z0-9-]{1,32}$/)
    .nullable(),
  snapshotEnc: z.string().min(1).nullable(),
  createdAt: z.date(),
});
export function restoreRecords(tables: Tables, source: string, raw: Tables[string], key: string) {
  const rows = raw.map(r => recordRow.parse(r));
  const revisions = new Map<string, number>();
  const numbers = new Set<string>();
  const lastNote = new Map<string, string>();
  const sequences = new Set<number>();
  const requests = new Set<string>();
  const customers = new Set(tables.customers?.filter(c => c.workspaceId === source).map(c => c.id));
  const renewals = new Map<string, string>();
  const insurers = new Set(rows.filter(r => r.action === 'insurer').map(r => r.entityId));
  const setups = new Map(tables.brokerage_revisions?.map(r => [r.revision, r.status]));
  for (const row of [...rows].sort((a, b) => a.revision - b.revision)) {
    const isNote = row.action === 'issue' || row.action === 'replace';
    if (
      row.workspaceId !== source ||
      !setups.has(row.setupRevision) ||
      (row.kind === 'insurer') !== ['insurer', 'beneficiary', 'agreement', 'recipients'].includes(row.action) ||
      (row.revision === 1) !== ['insurer', 'place', 'renew'].includes(row.action) ||
      (isNote && ((row.action === 'replace') !== lastNote.has(row.entityId) || !row.number?.endsWith('-' + String(row.sequence).padStart(4, '0')))) ||
      requests.has(row.requestId) ||
      row.revision !== (revisions.get(row.entityId) ?? 0) + 1 ||
      (row.kind === 'policy'
        ? !row.customerId || !customers.has(row.customerId) || (setups.get(row.setupRevision) !== 'active' && setups.get(row.setupRevision) !== 'winding_down')
        : row.customerId !== null) ||
      (isNote ? !row.number || !row.sequence || numbers.has(row.number) || sequences.has(row.sequence) : row.number !== null || row.sequence !== null)
    )
      fail();
    if (row.snapshotEnc) {
      const data = readRecord(row, key);
      if (data.kind === 'policy' && (!insurers.has(data.policy.insurerId) || !!data.debit !== isNote)) fail();
      if (data.kind === 'policy') {
        const source = data.policy.renewedFrom;
        if (row.action === 'renew') {
          if (
            !source ||
            source === row.entityId ||
            [...renewals.values()].includes(source) ||
            !rows.some(r => r.entityId === source && r.customerId === row.customerId && r.action === 'issue')
          )
            fail();
          renewals.set(row.entityId, source!);
        }
        if (source !== renewals.get(row.entityId)) fail();
      }
      if (data.kind === 'policy' && data.debit) {
        const notes = data.policy.notes;
        if (notes.at(-1)?.replaces !== lastNote.get(row.entityId) || notes.at(-1)?.replaces !== notes.at(-2)?.number || notes.at(-1)?.version !== notes.length)
          fail();
      }
    }
    requests.add(row.requestId);
    revisions.set(row.entityId, row.revision);
    if (row.number) {
      numbers.add(row.number);
      lastNote.set(row.entityId, row.number);
    }
    if (row.sequence) sequences.add(row.sequence);
  }
  return rows;
}

const number = z
  .string()
  .regex(/^[A-Z0-9-]{1,32}$/)
  .nullable();
const collectionRow = recordRow.omit({ entityId: true, customerId: true, kind: true, sequence: true, number: true, action: true }).extend({
  collectionId: z.uuid(),
  policyId: z.uuid().nullable(),
  bankHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable(),
  eventId: z.uuid().nullable(),
  receipt: number,
  credit: number,
  action: z.enum(['recordProof', 'verify', 'allocate', 'review', 'dispatch', 'failed', 'delivered']),
});
export function restoreCollections(tables: Tables, source: string, raw: Tables[string], key: string) {
  const rows = raw.map(r => collectionRow.parse(r));
  const history = new Map<string, typeof rows>();
  const refs = new Set<string>(),
    numbers = new Set<string>(),
    requests = new Set<string>();
  const policies = new Map(tables.brokerage_records?.filter(r => r.action === 'place').map(r => [r.entityId, r.customerId]));
  const active = new Set(tables.brokerage_revisions?.filter(r => r.status === 'active' || r.status === 'winding_down').map(r => r.revision));
  const events = new Map(((tables.brokerage_events ?? []) as ClientEvent[]).filter(e => e.allocatedMinor != null).map(e => [e.id, e]));
  for (const row of [...rows].sort((a, b) => a.revision - b.revision)) {
    const prev = history.get(row.collectionId) ?? [];
    const last = prev.at(-1);
    const event = row.eventId ? events.get(row.eventId) : undefined;
    if (
      row.workspaceId !== source ||
      !active.has(row.setupRevision) ||
      requests.has(row.requestId) ||
      row.revision !== prev.length + 1 ||
      (row.policyId && !policies.has(row.policyId)) ||
      !last !== (row.action === 'recordProof') ||
      !last !== !!row.bankHash ||
      (last && row.action !== 'allocate' && last.policyId !== row.policyId) ||
      (row.action === 'verify' && last?.action !== 'recordProof') ||
      (row.action === 'allocate' && (!last || last.action !== 'verify' || last.policyId || !row.policyId)) ||
      !!row.eventId !== (row.action === 'verify' || row.action === 'allocate') ||
      (row.eventId &&
        (!event ||
          event.workspaceId !== source ||
          event.requestId !== row.requestId ||
          event.digest !== row.digest ||
          event.actorId !== row.actorId ||
          event.policyId !== row.policyId ||
          event.setupRevision !== row.setupRevision ||
          (row.policyId && (policies.get(row.policyId) !== event.customerId || event.document?.id !== row.collectionId)) ||
          (row.action === 'allocate'
            ? event.kind !== 'allocation' || event.originId !== last?.eventId
            : event.kind !== (row.policyId ? 'receipt' : 'unmatched') || event.evidenceHash !== prev[0]?.bankHash))) ||
      !!row.receipt !== !!(event && row.policyId) ||
      !!row.credit !== !!event?.allocatedMinor
    )
      fail();
    requests.add(row.requestId);
    if (row.bankHash) {
      if (refs.has(row.bankHash)) fail();
      refs.add(row.bankHash);
    }
    for (const n of [row.receipt, row.credit])
      if (n) {
        if (numbers.has(n)) fail();
        numbers.add(n);
      }
    if (row.snapshotEnc) {
      const data = readCollection(row, key);
      const verified = event ?? [...prev].reverse().find(r => r.eventId);
      if (
        bankEvidence(source, data.bank.reference) !== (prev[0] ?? row).bankHash ||
        (event && (data.bank.amountMinor !== event.amountMinor || data.allocatedMinor !== event.allocatedMinor)) ||
        (verified && (data.reviewMinor + data.allocatedMinor !== data.bank.amountMinor || !data.verifiedAt)) ||
        (data.document?.receipt ?? null) !== (row.receipt ?? prev.find(r => r.receipt)?.receipt ?? null) ||
        (data.document?.credit ?? null) !== (row.credit ?? prev.find(r => r.credit)?.credit ?? null) ||
        (!row.eventId && last && data.log.at(-1)?.action !== row.action)
      )
        fail();
    }
    if (row.eventId) events.delete(row.eventId);
    history.set(row.collectionId, [...prev, row]);
  }
  if (events.size) fail();
  return rows;
}

const commissionRow = recordRow.omit({ entityId: true, customerId: true, kind: true, sequence: true, number: true, action: true }).extend({
  policyId: z.uuid().nullable(),
  eventId: z.uuid().nullable(),
  ruleVersion: z.int().positive().nullable(),
  effectiveOn: z.iso.date(),
  action: z.enum(['propose', 'approve', 'reject', 'hold', 'release', 'recognise']),
});

export function restoreCommissions(tables: Tables, source: string, records: PolicyRecord[], raw: Tables[string], key: string) {
  const rows = raw.map(r => commissionRow.parse(r));
  const active = new Set(tables.brokerage_revisions?.filter(r => r.status === 'active' || r.status === 'winding_down').map(r => r.revision));
  const events = new Map(((tables.brokerage_events ?? []) as ClientEvent[]).filter(e => e.commission).map(e => [e.id, e]));
  const requests = new Set<string>();
  const versions = new Map<number, CommissionVersion>();
  const approved = new Set<number>();
  const revisions = new Map<string | null, number>();
  const held = new Set<string>();
  const entries = new Map<string, CommissionEntry[]>();
  let pending: (typeof rows)[number] | undefined;
  let number = 0;
  // Validate the rule chain before its references, including stripped archives.
  for (const row of [...rows].sort((a, b) => Number(!!a.policyId) - Number(!!b.policyId) || a.revision - b.revision)) {
    const { policyId: id, action, ruleVersion: v } = row;
    if (
      row.workspaceId !== source ||
      !active.has(row.setupRevision) ||
      requests.has(row.requestId) ||
      row.revision !== (revisions.get(id) ?? 0) + 1 ||
      !!row.eventId !== (action === 'recognise')
    )
      fail();
    requests.add(row.requestId);
    revisions.set(id, row.revision);
    const data = row.snapshotEnc ? readCommission(row, key) : undefined;
    if (!id) {
      if (action === 'propose') {
        if (pending || v !== ++number) fail();
        pending = row;
        if (data?.action === 'propose') versions.set(number, { version: number, rule: data.rule, proposedBy: row.actorId, status: 'pending' });
      } else {
        if (!pending || !v || v !== pending.ruleVersion || pending.actorId === row.actorId || !['approve', 'reject'].includes(action)) return fail();
        if (action === 'approve') {
          approved.add(v);
          const version = versions.get(v);
          if (version) {
            version.status = 'approved';
            version.reviewedOn = row.effectiveOn;
          }
        }
        pending = undefined;
      }
      continue;
    }
    if (!records.some(r => r.entityId === id && r.kind === 'policy')) fail();
    if (action === 'hold' || action === 'release') {
      if (v || held.has(id) !== (action === 'release')) fail();
      if (action === 'hold') held.add(id);
      else held.delete(id);
      continue;
    }
    const e = row.eventId && events.get(row.eventId);
    if (
      action !== 'recognise' ||
      held.has(id) ||
      !v ||
      !approved.has(v) ||
      !e ||
      !e.commission ||
      e.commission.ruleVersion !== v ||
      e.policyId !== id ||
      e.actorId !== row.actorId ||
      e.requestId !== row.requestId ||
      e.digest !== row.digest ||
      e.postingDate !== row.effectiveOn ||
      e.setupRevision !== row.setupRevision ||
      e.workspaceId !== source ||
      !e.journalId
    )
      return fail();
    if (data?.action === 'recognise') {
      const version = versions.get(v);
      const record = records.find(r => r.entityId === id && r.revision === data.policyRevision);
      if (
        !record ||
        !version ||
        !version.reviewedOn ||
        version.reviewedOn > e.postingDate ||
        version.rule.effectiveFrom > e.postingDate ||
        version.rule.expiresOn < e.postingDate
      )
        return fail();
      const saved = readRecord(record, key);
      if (
        saved.kind !== 'policy' ||
        saved.policy.agreementVersion !== data.agreementVersion ||
        saved.policy.riskDelivery?.evidence !== data.riskEvidence ||
        saved.policy.customerId !== e.customerId ||
        saved.policy.insurerId !== e.insurerId ||
        !!data.withholding !== !!e.commission.withholdingMinor
      )
        return fail();
      const history = (entries.get(id) ?? []).filter(
        item => !(tables.brokerage_events ?? []).some(r => r.kind === 'reversal' && r.originId === item.eventId && Number(r.revision) < e.revision),
      );
      const computed = commissionShare(saved.policy, e.commission.eligibleMinor, version, history, e.postingDate);
      if (!isDeepStrictEqual(computed, e.commission)) fail();
      history.push({ date: e.postingDate, amounts: computed, placement: data.placement, entitlement: data.entitlement, eventId: e.id, journalId: e.journalId });
      entries.set(id, history);
    }
    events.delete(e.id);
  }
  if (events.size) fail();
  return rows;
}

const transferRow = recordRow.omit({ entityId: true, customerId: true, kind: true, sequence: true, number: true, action: true }).extend({
  transferId: z.uuid(),
  kind: z.enum(['remittance', 'transfer']),
  action: z.enum(['request', 'approve', 'reject', 'confirm', 'uncertain', 'failed']),
  fingerprint: recordRow.shape.digest,
  expiresAt: z.date(),
  bankHash: recordRow.shape.digest.nullable(),
  advice: recordRow.shape.number,
  allocations: z
    .array(z.strictObject({ policyId: z.uuid(), amountMinor: z.int().positive(), disputedMinor: z.int().nonnegative() }))
    .min(1)
    .max(50),
});
export function restoreTransfers(tables: Tables, source: string, records: PolicyRecord[], raw: Tables[string], key: string) {
  const rows = raw.map(r => transferRow.parse(r));
  type Row = (typeof rows)[number];
  const active = new Set(tables.brokerage_revisions?.filter(r => r.status === 'active' || r.status === 'winding_down').map(r => r.revision));
  const events = new Set(((tables.brokerage_events ?? []) as ClientEvent[]).filter(e => e.settlement));
  const policies = new Set(records.filter(r => r.kind === 'policy').map(r => r.entityId));
  const requests = new Set<string>(),
    refs = new Set((tables.brokerage_collections ?? []).map(r => r.bankHash).filter(Boolean)),
    advice = new Set<string>();
  const history = new Map<string, Row[]>();
  for (const row of [...rows].sort((a, b) => a.revision - b.revision)) {
    const { transferId, allocations, action, kind, bankHash } = row;
    const chain = history.get(transferId) ?? [];
    const prior = chain.at(-1),
      first = chain[0];
    if (
      row.workspaceId !== source ||
      !active.has(row.setupRevision) ||
      requests.has(row.requestId) ||
      row.revision !== chain.length + 1 ||
      !first !== (action === 'request') ||
      !!bankHash !== (action === 'confirm') ||
      !!row.advice !== (action === 'confirm' && kind === 'remittance') ||
      (kind === 'transfer' && allocations.length !== 1) ||
      new Set(allocations.map(a => a.policyId)).size !== allocations.length ||
      allocations.some(a => !policies.has(a.policyId) || a.disputedMinor > a.amountMinor || (kind === 'transfer' && a.disputedMinor))
    )
      fail();
    requests.add(row.requestId);
    if (first && prior) {
      const suspended =
        action === 'confirm' &&
        row.setupRevision === first.setupRevision + 1 &&
        tables.brokerage_revisions?.some(r => r.revision === row.setupRevision && r.status === 'winding_down' && r.action === 'suspend') &&
        tables.brokerage_revisions?.some(r => r.revision === first.setupRevision && r.status === 'active');
      if (
        prior.createdAt > row.createdAt ||
        row.expiresAt.getTime() !== first.expiresAt.getTime() ||
        kind !== first.kind ||
        row.fingerprint !== first.fingerprint ||
        !isDeepStrictEqual(first.allocations, allocations) ||
        ((action === 'approve' || action === 'confirm') && first.setupRevision !== row.setupRevision && !suspended) ||
        !canAdvanceTransfer(prior, action, row.createdAt) ||
        ((action === 'approve' || action === 'reject') && row.actorId === first.actorId)
      )
        fail();
    } else if (row.expiresAt <= row.createdAt) fail();
    chain.push(row);
    history.set(transferId, chain);
    const data = row.snapshotEnc ? readTransfer(row, key) : undefined;
    const total = allocations.reduce((n, a) => n + a.amountMinor, 0);
    if (!Number.isSafeInteger(total)) fail();
    if (data?.action === 'request') {
      const { plan } = data;
      if (
        plan.setupRevision !== row.setupRevision ||
        plan.kind !== kind ||
        total !== plan.amountMinor ||
        !isDeepStrictEqual(
          allocations,
          plan.allocations.map(({ policyId, amountMinor, disputedMinor }) => ({ policyId, amountMinor, disputedMinor })),
        )
      )
        fail();
      for (const a of plan.allocations) {
        const saved = records.find(p => p.entityId === a.policyId && p.revision === a.policyRevision);
        if (!saved?.snapshotEnc) return fail();
        const p = readRecord(saved, key);
        if (p.kind !== 'policy' || p.policy.insurerId !== plan.insurerId || !p.policy.notes.length) fail();
      }
    }
    if (!bankHash) continue;
    if (refs.has(bankHash) || (row.advice && advice.has(row.advice))) fail();
    refs.add(bankHash);
    if (row.advice) advice.add(row.advice);
    if (
      data?.action === 'confirm' &&
      (bankEvidence(source, data.bank.reference) !== bankHash || data.bank.amountMinor !== total || !!data.officeEvidence !== (kind === 'transfer'))
    )
      fail();
    let insurer: string | null = null;
    for (const [index, a] of allocations.entries()) {
      const e = [...events].find(e => e.settlement?.transferId === transferId && e.policyId === a.policyId);
      if (
        !e ||
        e.workspaceId !== source ||
        e.actorId !== row.actorId ||
        e.digest !== row.digest ||
        e.setupRevision !== row.setupRevision ||
        e.kind !== kind ||
        e.amountMinor !== a.amountMinor ||
        e.settlement?.disputedMinor !== a.disputedMinor ||
        e.evidenceHash !== allocationEvidence(bankHash, a.policyId, index) ||
        (index === 0 && e.requestId !== row.requestId) ||
        (insurer && e.insurerId !== insurer) ||
        (data?.action === 'confirm' && e.postingDate !== data.bank.valueDate) ||
        (index === 0 && row.advice ? e.document?.id !== transferId || e.document.version !== 1 : !!e.document)
      )
        return fail();
      insurer = e.insurerId;
      events.delete(e);
    }
  }
  if (events.size) fail();
  return rows;
}

const correctionRow = recordRow.omit({ entityId: true, customerId: true, kind: true, sequence: true, number: true, action: true }).extend({
  caseId: z.uuid(),
  policyId: z.uuid(),
  eventIds: z.array(z.uuid()).max(2),
  plan: correctionPlanSchema.nullable(),
  action: z.enum([
    'cancel',
    'replace',
    'reverse',
    'approve',
    'reject',
    'recover',
    'requestRefund',
    'approveRefund',
    'rejectRefund',
    'uncertain',
    'noDebit',
    'refund',
  ]),
});
export function restoreCorrections(tables: Tables, source: string, records: PolicyRecord[], raw: Tables[string], key: string) {
  const rows = raw.map(r => correctionRow.parse(r));
  const all = (tables.brokerage_events ?? []) as ClientEvent[];
  const unlinked = new Map(all.filter(e => e.adjustment).map(e => [e.id, e]));
  const requests = new Set<string>();
  const active = new Set(tables.brokerage_revisions?.filter(r => r.status === 'active' || r.status === 'winding_down').map(r => r.revision));
  const histories = new Map<string, typeof rows>();
  const cancelled = new Set<string>();
  for (const row of [...rows].sort((a, b) => a.revision - b.revision)) {
    const { caseId, policyId, action, requestId, actorId } = row;
    const group = histories.get(caseId) ?? [],
      first = group[0],
      last = group.at(-1);
    if (row.workspaceId !== source || !active.has(row.setupRevision) || requests.has(requestId) || row.revision !== group.length + 1 || !!row.plan !== !first)
      fail();
    requests.add(requestId);
    const data = row.snapshotEnc ? readCorrection(row, key) : undefined;
    const plan = (first ?? row).plan!;
    const previous = all.filter(e => e.policyId === policyId && e.revision <= plan.eventRevision);
    const expected: string[] = [];
    if (!first || !last) {
      const saved = records.find(r => r.entityId === policyId && r.revision === plan.policyRevision);
      if (
        !saved ||
        saved.kind !== 'policy' ||
        previous.length !== plan.eventRevision ||
        action !== plan.kind ||
        previous.some(e => e.postingDate > plan.postingDate)
      )
        return fail();
      if (
        data &&
        (!('policyId' in data) ||
          data.postingDate !== plan.postingDate ||
          data.eventRevision !== plan.eventRevision ||
          data.policyRevision !== plan.policyRevision ||
          (data.action === 'replace' && data.replaces !== plan.note) ||
          (data.action === 'reverse' && data.sourceId !== plan.sourceId))
      )
        fail();
      if (saved.snapshotEnc) {
        const p = readRecord(saved, key);
        if (p.kind !== 'policy' || p.policy.notes.at(-1)?.number !== plan.note || (plan.kind === 'replace' && p.policy.premiumMinor !== plan.originalMinor))
          fail();
      }
      if (plan.kind !== 'reverse' && plan.sourceId) fail();
      if (plan.kind !== 'cancel' && (plan.officeMinor || plan.insurerMinor || plan.officeRecoveryMinor || plan.insurerRecoveryMinor)) fail();
      if (plan.kind === 'replace' && (plan.amountMinor || plan.remainingMinor !== plan.originalMinor || plan.allocations.length || plan.credits.length)) fail();
      if (plan.kind === 'cancel') {
        const calc = cancellation(previous, plan.amountMinor);
        if (!isDeepStrictEqual({ ...plan, ...calc }, plan) || (data?.action === 'cancel' && data.amountMinor !== plan.amountMinor)) fail();
      }
      if (plan.kind === 'reverse') {
        const original = reversalSource(previous, all);
        if (!original || !isDeepStrictEqual({ ...plan, ...reversal(original) }, plan)) fail();
      }
    } else {
      const prior = all.filter(e => group.some(r => r.eventIds.includes(e.id)));
      const state = caseState(group, prior);
      if (
        row.policyId !== first.policyId ||
        last.createdAt > row.createdAt ||
        !canAdvanceCase(state.status, action) ||
        ((action === 'approve' || action === 'reject' || action === 'approveRefund' || action === 'rejectRefund') && actorId === last.actorId)
      )
        fail();
      if (action === 'approve') {
        if (first.setupRevision !== row.setupRevision) fail();
        if (
          plan.kind === 'replace' &&
          !records.some(r => r.action === 'replace' && r.requestId === requestId && r.entityId === policyId && r.revision === plan.policyRevision + 1)
        )
          fail();
        if (plan.kind === 'reverse') expected.push('reversal');
        if (plan.kind === 'cancel') {
          if (cancelled.has(policyId)) fail();
          cancelled.add(policyId);
          if (plan.amountMinor && !plan.insurerRecoveryMinor && !plan.officeRecoveryMinor) expected.push('return');
        }
      }
      if (action === 'recover') {
        const recovery = unlinked.get(row.eventIds[0]!);
        if (!recovery) return fail();
        const office = recovery.kind === 'officeRecovery';
        if (
          recovery.amountMinor > (office ? state.officeOutstandingMinor : state.insurerOutstandingMinor) ||
          (data?.action === 'recover' && office !== (data.from === 'office'))
        )
          fail();
        expected.push(office ? 'officeRecovery' : 'insurerRecovery');
        if (state.officeOutstandingMinor + state.insurerOutstandingMinor === recovery.amountMinor) expected.push('return');
      }
      if (action === 'refund') expected.push('refund');
    }
    if (expected.length !== row.eventIds.length) fail();
    for (const [i, id] of row.eventIds.entries()) {
      const e = unlinked.get(id);
      if (
        !e ||
        e.kind !== expected[i] ||
        e.adjustment?.caseId !== caseId ||
        e.policyId !== policyId ||
        e.actorId !== actorId ||
        e.workspaceId !== source ||
        e.digest !== row.digest ||
        e.setupRevision !== row.setupRevision ||
        (i === 0 && e.requestId !== requestId) ||
        (action === 'approve' && (e.postingDate !== plan.postingDate || e.revision !== plan.eventRevision + 1)) ||
        e.postingDate < plan.postingDate ||
        (e.kind === 'reversal' && e.originId !== plan.sourceId) ||
        (e.kind === 'refund' && e.amountMinor !== plan.amountMinor) ||
        (i === 0 &&
          data &&
          'bank' in data &&
          (e.postingDate !== data.bank.valueDate || e.amountMinor !== data.bank.amountMinor || e.evidenceHash !== bankEvidence(source, data.bank.reference)))
      )
        return fail();
      unlinked.delete(id);
    }
    group.push(row);
    histories.set(caseId, group);
  }
  if (unlinked.size) fail();
  return rows;
}

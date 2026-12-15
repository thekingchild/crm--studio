import { readRecord } from './brokerage-policies.js';
import { z } from 'zod';
import { isBrokerageControl, brokerageKinds, brokerageDocumentSchema, controlKeys, brokerageControls } from '@crm-studio/shared';
import type { AccountingSettings, AccountRecord, JournalRecord } from './accounting-store.js';
import type { BookRecords, ClientEvent, Delivery } from './brokerage-store.js';
import type { Book } from './brokerage-bank.js';
import { readCollection } from './brokerage-collection-data.js';
import { bankEvidence, clientLines, policyBalances } from './brokerage-posting.js';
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
    } else if (e.originId) fail();
    if (
      e.clientBankId !== book.clientBankId ||
      !active.has(e.setupRevision) ||
      requests.has(e.requestId) ||
      evidence.has(e.evidenceHash) ||
      policy.some(
        previous => previous.postingDate > e.postingDate && !(e.kind === 'receipt' && (previous.kind === 'receipt' || previous.kind === 'allocation')),
      ) ||
      (e.kind === 'unmatched'
        ? e.policyId !== null || e.insurerId !== null || e.customerId !== null
        : !e.policyId || !e.insurerId || !e.customerId || (e.kind !== 'allocation' && !brokerageKinds.includes(e.kind))) ||
      e.revision !== policy.length + 1 ||
      (policy[0] && (policy[0].insurerId !== e.insurerId || policy[0].customerId !== e.customerId)) ||
      !Number.isSafeInteger(e.amountMinor) ||
      e.amountMinor <= 0
    )
      fail();
    requests.add(e.requestId);
    evidence.add(e.evidenceHash);
    const expected = clientLines(e.kind, e.amountMinor, e.allocatedMinor);
    if (
      e.lines.length !== expected.length ||
      expected.some((l, i) => l.account !== e.lines[i]?.account || l.debitMinor !== e.lines[i]?.debitMinor || l.creditMinor !== e.lines[i]?.creditMinor)
    )
      fail();
    policy.push(e);
    policies.set(group, policy);
    if (e.kind === 'commission' || e.kind === 'transfer') {
      const journal = e.journalId && journals.get(e.journalId);
      const { commissionReceivable, commissionIncome } = book.controls;
      if (
        !journal ||
        journal.status !== 'posted' ||
        journal.sourceType !== 'brokerage' ||
        journal.sourceId !== e.id ||
        journal.currency !== 'NGN' ||
        journal.postingDate !== e.postingDate ||
        journal.lines.length !== 2 ||
        journal.lines[0]?.accountId !== (e.kind === 'commission' ? commissionReceivable : book.officeAccountId) ||
        journal.lines[1]?.accountId !== (e.kind === 'commission' ? commissionIncome : commissionReceivable) ||
        journal.lines[0].debitMinor !== e.amountMinor ||
        journal.lines[1].creditMinor !== e.amountMinor ||
        journal.lines[0].creditMinor !== 0 ||
        journal.lines[1].debitMinor !== 0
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
  action: z.enum(['insurer', 'recipients', 'agreement', 'place', 'number', 'issue', 'replace', 'riskDelivery', 'fileCover', 'coverDelivery']),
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
  const insurers = new Set(rows.filter(r => r.action === 'insurer').map(r => r.entityId));
  const setups = new Map(tables.brokerage_revisions?.map(r => [r.revision, r.status]));
  for (const row of [...rows].sort((a, b) => a.revision - b.revision)) {
    const isNote = row.action === 'issue' || row.action === 'replace';
    if (
      row.workspaceId !== source ||
      !setups.has(row.setupRevision) ||
      (row.kind === 'insurer') !== ['insurer', 'agreement', 'recipients'].includes(row.action) ||
      (row.revision === 1) !== ['insurer', 'place'].includes(row.action) ||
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

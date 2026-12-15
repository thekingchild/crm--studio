import { z } from 'zod';
import { isBrokerageControl, brokerageKinds, brokerageDocumentSchema, controlKeys, brokerageControls } from '@crm-studio/shared';
import type { AccountingSettings, AccountRecord, JournalRecord } from './accounting-store.js';
import type { BookRecords, ClientEvent, Delivery } from './brokerage-store.js';
import type { Book } from './brokerage-bank.js';
import { clientLines, policyBalances } from './brokerage-posting.js';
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
  const pending = new Map(deliveries.map(d => [d.eventId, d]));
  if (pending.size !== deliveries.length) fail();
  const linked = new Set<string>();
  const requests = new Set<string>(),
    evidence = new Set<string>();
  const active = new Set(tables.brokerage_revisions?.filter(r => r.status === 'active' || r.status === 'winding_down').map(r => r.revision));
  for (const e of [...events].sort((a, b) => a.revision - b.revision)) {
    const policy = policies.get(e.policyId) ?? [];
    if (
      e.clientBankId !== book.clientBankId ||
      !active.has(e.setupRevision) ||
      requests.has(e.requestId) ||
      evidence.has(e.evidenceHash) ||
      (policy.length > 0 && policy[policy.length - 1]!.postingDate > e.postingDate) ||
      !brokerageKinds.includes(e.kind) ||
      e.revision !== policy.length + 1 ||
      (policy[0] && (policy[0].insurerId !== e.insurerId || policy[0].customerId !== e.customerId)) ||
      !Number.isSafeInteger(e.amountMinor) ||
      e.amountMinor <= 0
    )
      fail();
    requests.add(e.requestId);
    evidence.add(e.evidenceHash);
    const expected = clientLines(e.kind, e.amountMinor);
    if (
      e.lines.length !== 2 ||
      expected.some((l, i) => l.account !== e.lines[i]?.account || l.debitMinor !== e.lines[i]?.debitMinor || l.creditMinor !== e.lines[i]?.creditMinor)
    )
      fail();
    policy.push(e);
    policies.set(e.policyId, policy);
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
          (e.kind === 'receipt' && doc.kind === 'receipt' && doc.audience === 'customer') ||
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

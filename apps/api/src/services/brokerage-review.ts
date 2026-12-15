import { isDeepStrictEqual } from 'node:util';
import {
  collectionDeadlines,
  planningSum,
  type ClientAccount,
  type ClientBalance,
  type ClientObligation,
  type ClientReport,
  type ClientSnapshot,
  type CorrectionKind,
  type BrokerageKind,
} from '@crm-studio/shared';
import type { JournalRecord, StatementRecord } from './accounting-store.js';
import type { Book } from './brokerage-bank.js';
import type { BookTransaction, ClientEvent } from './brokerage-store.js';
import { readCollection } from './brokerage-collection-data.js';
import { correctionLines } from './brokerage-correction-lines.js';
import { clientLines, commissionLines, effectiveEvents } from './brokerage-posting.js';
import { clientMovements, matchRows, type Movement } from './brokerage-statement-data.js';

type Books = Pick<BookTransaction, 'events' | 'collections' | 'corrections' | 'journals' | 'transfers' | 'officeStatements'> & {
  book: Book;
  statements: StatementRecord[];
};
type Insurer = Omit<ClientReport['insurers'][number], 'name'>;
const accounts: ClientAccount[] = ['clientBank', 'insurerPayable', 'dueToOffice', 'returnPayable', 'unapplied'];

function verifyLink(data: Books, e: ClientEvent, journal: JournalRecord | undefined) {
  const { book } = data;
  const plan = e.adjustment && data.corrections.find(c => c.caseId === e.adjustment!.caseId && c.plan)?.plan;
  if (e.clientBankId !== book.clientBankId || (e.adjustment && !plan)) return false;
  const adjusted = plan
    ? correctionLines(
        book,
        e.kind as CorrectionKind,
        plan,
        e.amountMinor,
        data.events.find(r => r.id === e.originId),
      )
    : undefined;
  const expected =
    adjusted?.lines ?? clientLines(e.kind as BrokerageKind | 'allocation' | 'unmatched', e.amountMinor, e.allocatedMinor, e.settlement?.disputedMinor);
  if (!isDeepStrictEqual(e.lines, expected)) return false;
  const office =
    adjusted?.office ??
    (e.commission
      ? commissionLines(book.controls, e.commission)
      : e.kind === 'transfer' || e.kind === 'commission'
        ? [
            { accountId: e.kind === 'commission' ? book.controls.commissionReceivable : book.officeAccountId, debitMinor: e.amountMinor, creditMinor: 0 },
            {
              accountId: e.kind === 'commission' ? book.controls.commissionIncome : book.controls.commissionReceivable,
              debitMinor: 0,
              creditMinor: e.amountMinor,
            },
          ]
        : []);
  return office.length
    ? journal &&
        journal.status === 'posted' &&
        journal.sourceId === e.id &&
        journal.sourceType === 'brokerage' &&
        journal.postingDate === e.postingDate &&
        journal.currency === 'NGN' &&
        isDeepStrictEqual(journal.lines, office)
    : !e.journalId;
}

function officeRows(book: Book, journals: JournalRecord[]): Movement[] {
  return journals.flatMap(j =>
    j.status === 'posted'
      ? j.lines.flatMap((l, i) =>
          l.accountId === book.officeAccountId
            ? [
                {
                  id: j.id + ':' + i,
                  postingDate: j.postingDate,
                  voucher: j.voucher,
                  memo: j.memo,
                  debitMinor: l.debitMinor,
                  creditMinor: l.creditMinor,
                },
              ]
            : [],
        )
      : [],
  );
}

// Recalculate against the posted rows even for signed statements. A late
// posting in an open period invalidates the old sign-off for closing purposes.
function signedRows(
  snapshot: ClientSnapshot,
  side: 'client' | 'office',
  statements: StatementRecord[],
  rows: Movement[],
  through: string,
  needed: Set<string>,
) {
  const signed = new Map<string, string>();
  const coverage = new Map<string, string>();
  for (const s of statements) {
    if (s.status === 'void' || s.from > through) continue;
    const covered = rows.filter(r => r.postingDate >= s.from && r.postingDate <= s.to && needed.has(r.id));
    if (side === 'office' && !covered.length) continue;
    for (const r of covered) coverage.set(r.id, s.id);
    // A sign-off spanning the boundary cannot attest to a partial statement.
    // Its later matches aren't in the as-of ledger and mustn't be replayed.
    if (s.to > through) {
      snapshot.exceptions.push({ kind: 'statement', side, statementId: s.id, sourceId: s.id, ownerId: s.importedBy, date: s.to, blocking: true });
      continue;
    }
    const rec = matchRows(s, rows);
    const decision = s.history.at(-1);
    if (s.status === 'signed' && decision?.action.kind === 'sign' && rec.canSign) {
      snapshot.signed.push({ id: s.id, version: s.version, side, actorId: decision.actorId });
      for (const row of covered) signed.set(row.id, s.id);
      continue;
    }
    const base = { kind: 'statement' as const, side, statementId: s.id, sourceId: s.id, ownerId: s.importedBy, date: s.to, blocking: true };
    const lines = rec.lines.filter(l => l.exception || l.remainingMinor);
    if (!lines.length) snapshot.exceptions.push(base);
    for (const l of lines) snapshot.exceptions.push({ ...base, date: l.date, lineId: l.id, amountMinor: l.remainingMinor });
  }
  return { signed, coverage };
}

// Retain due dates per original receipt. Consume the oldest outstanding
// credit within each policy and liability account, never across placements.
function outstanding(events: ClientEvent[], collections: Books['collections'], key: string) {
  const receipts = new Map(collections.filter(r => r.eventId).map(r => [r.eventId, r]));
  const buckets = new Map<string, ClientObligation[]>();
  for (const e of effectiveEvents(events)) {
    const record = receipts.get(e.id);
    const data = record?.snapshotEnc ? readCollection(record, key) : undefined;
    for (const l of e.lines) {
      if (l.account === 'clientBank') continue;
      const scope = l.account === 'unapplied' && e.kind === 'allocation' && l.debitMinor ? e.originId : (e.policyId ?? e.id);
      const id = scope + '/' + l.account;
      const credits = buckets.get(id) ?? [];
      if (l.creditMinor) {
        credits.push({
          sourceId: e.id,
          policyId: e.policyId,
          insurerId: e.insurerId,
          ownerId: data?.ownerId ?? e.actorId,
          account: l.account,
          amountMinor: l.creditMinor,
          dueOn: l.account === 'insurerPayable' && data ? collectionDeadlines(data.bank.timing, data.timezone).alertOn : e.postingDate,
        });
        buckets.set(id, credits);
      } else {
        let used = l.debitMinor;
        while (used && credits.length) {
          const first = credits[0]!;
          const n = Math.min(used, first.amountMinor);
          first.amountMinor -= n;
          used -= n;
          if (!first.amountMinor) credits.shift();
        }
        if (used) throw new Error('Client liability exceeded.');
      }
    }
  }
  return [...buckets.values()].flat().sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.sourceId.localeCompare(b.sourceId));
}

export function clientReview(data: Books, through: string, after: string | null, key: string) {
  const { book } = data;
  const events = data.events
    .filter(e => e.postingDate <= through)
    .sort(
      (a, b) => a.postingDate.localeCompare(b.postingDate) || a.createdAt.localeCompare(b.createdAt) || a.revision - b.revision || a.id.localeCompare(b.id),
    );
  const trial = new Map<ClientAccount, ClientBalance>(
    accounts.map(account => [account, { account, openingMinor: 0, debitMinor: 0, creditMinor: 0, closingMinor: 0 }]),
  );
  const insurers = new Map<string, Insurer>();
  const snapshot: ClientSnapshot = {
    trial: [...trial.values()],
    heldMinor: 0,
    insurerMinor: 0,
    officeMinor: 0,
    unappliedMinor: 0,
    returnMinor: 0,
    differenceMinor: 0,
    obligations: [],
    exceptions: [],
    signed: [],
    links: [],
  };
  const journals = new Map(data.journals.map(j => [j.id, j]));
  const linked = new Set<string>();
  for (const e of events) {
    const journal = e.journalId ? journals.get(e.journalId) : undefined;
    if (!verifyLink(data, e, journal))
      snapshot.exceptions.push({ kind: 'link', sourceId: e.id, policyId: e.policyId, ownerId: e.actorId, date: e.postingDate, blocking: true });
    if (journal) linked.add(journal.id);
    const opening = after && e.postingDate <= after;
    for (const { account, debitMinor, creditMinor } of e.lines) {
      const row = trial.get(account)!;
      if (opening) row.openingMinor = planningSum(row.openingMinor, debitMinor, -creditMinor);
      else {
        row.debitMinor = planningSum(row.debitMinor, debitMinor);
        row.creditMinor = planningSum(row.creditMinor, creditMinor);
      }
      row.closingMinor = planningSum(row.closingMinor, debitMinor, -creditMinor);
      if (e.insurerId && e.policyId && account === 'insurerPayable') {
        const id = e.insurerId;
        const stmt: Insurer = insurers.get(id) ?? { id, openingMinor: 0, closingMinor: 0, entries: [] };
        if (opening) stmt.openingMinor = planningSum(stmt.openingMinor, creditMinor, -debitMinor);
        else stmt.entries.push({ id: e.id, policyId: e.policyId, date: e.postingDate, kind: e.kind, debitMinor, creditMinor });
        stmt.closingMinor = planningSum(stmt.closingMinor, creditMinor, -debitMinor);
        insurers.set(id, stmt);
      }
    }
  }
  for (const j of journals.values())
    if (j.sourceType === 'brokerage' && j.postingDate <= through && !linked.has(j.id))
      snapshot.exceptions.push({
        kind: 'link',
        sourceId: j.id,
        ownerId: j.createdById ?? '',
        date: j.postingDate,
        blocking: true,
      });
  const balance = (account: ClientAccount) => trial.get(account)!.closingMinor;
  snapshot.heldMinor = balance('clientBank');
  snapshot.insurerMinor = -balance('insurerPayable');
  snapshot.officeMinor = -balance('dueToOffice');
  snapshot.unappliedMinor = -balance('unapplied');
  snapshot.returnMinor = -balance('returnPayable');
  snapshot.differenceMinor = planningSum(...snapshot.trial.map(r => r.closingMinor));
  snapshot.obligations = outstanding(events, data.collections, key);
  for (const o of snapshot.obligations)
    if (o.account === 'unapplied')
      snapshot.exceptions.push({
        kind: 'unapplied',
        sourceId: o.sourceId,
        ownerId: o.ownerId,
        date: o.dueOn,
        amountMinor: o.amountMinor,
        policyId: o.policyId,
        blocking: false,
      });
  const cash = clientMovements(events);
  const client = signedRows(snapshot, 'client', data.statements, cash, through, new Set(cash.map(r => r.id)));
  const byId = new Map(events.map(e => [e.id, e]));
  const office = officeRows(book, data.journals);
  const needed = new Map(office.filter(r => linked.has(r.id.split(':')[0]!)).map(r => [r.id.split(':')[0]!, r]));
  const gl = signedRows(snapshot, 'office', data.officeStatements, office, through, new Set([...needed.values()].map(r => r.id)));
  for (const r of cash) {
    const e = byId.get(r.id)!;
    const clientStatement = client.signed.get(e.id);
    const base = { sourceId: e.id, ownerId: e.actorId, policyId: e.policyId, date: e.postingDate, amountMinor: r.debitMinor - r.creditMinor, blocking: true };
    if (!clientStatement) snapshot.exceptions.push({ ...base, kind: 'bank', statementId: client.coverage.get(e.id) });
    if (!e.journalId) continue;
    const row = needed.get(e.journalId);
    const officeStatement = row && gl.signed.get(row.id);
    snapshot.links.push({ eventId: e.id, journalId: e.journalId, amountMinor: e.amountMinor, clientStatement, officeStatement });
    if (!officeStatement || !row || row.creditMinor - row.debitMinor !== base.amountMinor)
      snapshot.exceptions.push({ ...base, kind: 'office', statementId: row && gl.coverage.get(row.id) });
  }
  for (const rows of [data.transfers, data.corrections]) {
    const latest = new Map<string, (typeof rows)[number]>();
    for (const r of rows) {
      const id = 'caseId' in r ? r.caseId : r.transferId;
      if ((latest.get(id)?.revision ?? 0) < r.revision) latest.set(id, r);
    }
    for (const [id, r] of latest)
      if (r.action === 'uncertain' && r.createdAt.toISOString().slice(0, 10) <= through)
        snapshot.exceptions.push({ kind: 'uncertain', sourceId: id, ownerId: r.actorId, date: r.createdAt.toISOString().slice(0, 10), blocking: true });
  }
  snapshot.signed.sort((a, b) => a.id.localeCompare(b.id));
  snapshot.exceptions.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return { snapshot, insurers: [...insurers.values()], clientMatches: client.signed };
}

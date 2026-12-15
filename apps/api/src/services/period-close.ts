import { createHash } from 'node:crypto';
import {
  accountingPeriodDecisions,
  brokerageEvents,
  brokerageBooks,
  brokerageStatements,
  brokerageCollections,
  brokerageCorrections,
  brokerageTransfers,
  accountingJournals,
  accountingEvents,
  bankStatements,
  payments,
  eq,
  and,
  asc,
  desc,
  gt,
  isNull,
  lte,
  ne,
  or,
  inArray,
  sql,
  type DbClient,
} from '@crm-studio/db';
import type { PeriodBalance, PeriodDecision, PeriodIssue, PeriodSnapshot, PeriodStatus } from '@crm-studio/shared';
import type { AccountingState, JournalRecord, StatementRecord, AccountingEvent } from './accounting-store.js';

import { clientReview } from './brokerage-review.js';
import { openBatch } from './brokerage-statement-data.js';
import type { BookRecords } from './brokerage-store.js';

export interface PeriodLoad {
  brokerageKey?: string;
  period: true;
  currency: string;
  through?: string;
  checkBank?: boolean;
  savedRevision?: number;
}
export type PeriodWrite = { decision: PeriodDecision; snapshot: PeriodSnapshot | null };
export type PeriodReview = { history: PeriodDecision[]; snapshot?: PeriodSnapshot | null };
export class PeriodRangeError extends Error {}

export function periodStatus(state: AccountingState): PeriodStatus {
  const history = state.periodReview!.history;
  const closedThrough = state.settings?.closedThrough ?? null;
  const current = history.find(d => d.action === 'close' && d.through === closedThrough);
  return { closedThrough, history, revision: history[0]?.revision ?? 0, reopenTo: current?.previous ?? null };
}

function add(a: number, b: number) {
  if (!Number.isSafeInteger(b) || !Number.isSafeInteger(a + b)) throw new PeriodRangeError('Period exceeds the supported minor-unit range.');
  return a + b;
}

type PaymentCheck = {
  id: string;
  reference: string;
  paymentDate: string;
  currency: string;
  amountMinor: number;
  refundedMinor: number;
  status: string;
  metadata: Record<string, unknown>;
};

// Both stores feed the same calculation. Only balances and outstanding items are
// retained. The fingerprint binds the review to the individual journal entries.
class Review {
  private balances = new Map<string, PeriodBalance>();
  private issues: PeriodIssue[] = [];
  private digest = createHash('sha256');
  private count = 0;
  private signed = 0;
  private currency: string;
  private after: string | null;
  constructor(
    private state: AccountingState,
    private load: PeriodLoad,
    private through: string,
  ) {
    this.currency = state.settings?.currency ?? load.currency;
    this.after = state.settings?.closedThrough ?? null;
  }
  journal(j: Pick<JournalRecord, 'id' | 'postingDate' | 'voucher' | 'currency' | 'lines' | 'status'>) {
    if (j.postingDate > this.through) return;
    const item = { id: j.id, date: j.postingDate, reference: j.voucher };
    if (j.status === 'draft') {
      this.issues.push({ ...item, kind: 'draft', detail: 'Post this draft before closing.' });
      return;
    }
    const opening = this.after && j.postingDate <= this.after;
    if (!opening) this.count++;
    this.digest.update(JSON.stringify([j.id, j.postingDate, j.lines]));
    let debit = 0,
      credit = 0,
      invalid = j.currency !== this.currency;
    for (const line of j.lines) {
      const { accountId, debitMinor, creditMinor } = line;
      const account = this.state.accounts.get(accountId);
      debit = add(debit, debitMinor);
      credit = add(credit, creditMinor);
      if (!account || account.isGroup || debitMinor < 0 || creditMinor < 0 || debitMinor > 0 === creditMinor > 0) {
        invalid = true;
        continue;
      }
      const row = this.balances.get(accountId) ?? {
        accountId,
        name: account.name,
        number: account.number,
        openingMinor: 0,
        debitMinor: 0,
        creditMinor: 0,
        closingMinor: 0,
      };
      if (opening) row.openingMinor = add(row.openingMinor, debitMinor - creditMinor);
      else {
        row.debitMinor = add(row.debitMinor, debitMinor);
        row.creditMinor = add(row.creditMinor, creditMinor);
      }
      row.closingMinor = add(row.closingMinor, debitMinor - creditMinor);
      this.balances.set(accountId, row);
    }
    if (invalid || !debit || debit !== credit) this.issues.push({ ...item, kind: 'imbalance', detail: 'Check the accounts, currency and journal balance.' });
  }
  posting(e: Pick<AccountingEvent, 'id' | 'postingDate' | 'processedAt' | 'voucher' | 'error'>) {
    if (!e.processedAt && e.postingDate <= this.through)
      this.issues.push({ kind: 'posting', id: e.id, date: e.postingDate, reference: e.voucher, detail: e.error || 'Pending source transaction' });
  }
  payment(p: PaymentCheck) {
    if (p.paymentDate > this.through) return;
    const refunds = Object.values((p.metadata.refundIntents ?? {}) as Record<string, { status: string }>);
    const detail =
      p.status === 'pending'
        ? 'Awaiting settlement'
        : p.status === 'pending_verification'
          ? 'Awaiting proof review'
          : refunds.some(r => !['processed', 'failed'].includes(r.status))
            ? 'Refund awaiting confirmation'
            : p.metadata.unappliedCapture === true && p.amountMinor > p.refundedMinor
              ? 'Unapplied gateway capture'
              : null;
    if (!detail) return;
    this.digest.update(JSON.stringify([p.id, p.metadata.refundRevision]));
    this.issues.push({
      kind: 'payment',
      id: p.id,
      date: p.paymentDate,
      reference: p.reference,
      detail,
      amountMinor: p.amountMinor - p.refundedMinor,
      currency: p.currency,
    });
  }
  statement(s: Pick<StatementRecord, 'id' | 'from' | 'to' | 'status' | 'accountId' | 'version'>) {
    if (!this.load.checkBank || s.from > this.through || s.status === 'void' || (this.after && s.to <= this.after && s.status === 'signed')) return;
    this.digest.update(JSON.stringify([s.id, s.version]));
    if (s.status === 'signed') this.signed++;
    else
      this.issues.push({
        kind: 'statement',
        id: s.id,
        date: s.to,
        reference: this.state.accounts.get(s.accountId)?.name ?? 'Bank statement',
        detail: 'Open statement from ' + s.from + ' to ' + s.to,
      });
  }
  private client?: PeriodSnapshot['client'];
  clientBooks(data: BookRecords | undefined, journals: JournalRecord[], office: StatementRecord[]) {
    if (!data?.book) return;
    const events = data.events.filter(e => e.postingDate <= this.through);
    if (!events.length && !data.batches?.length && !journals.some(j => j.sourceType === 'brokerage' && j.postingDate <= this.through)) return;
    this.digest.update(JSON.stringify(events.map(e => e.id).sort()));
    try {
      const key = this.load.brokerageKey ?? '';
      const statements = (data.batches ?? []).map(b => openBatch(b, key));
      const { snapshot } = clientReview(
        {
          book: data.book,
          events,
          statements,
          journals,
          officeStatements: office.filter(s => s.accountId === data.book!.officeAccountId),
          transfers: data.transfers ?? [],
          collections: data.collections ?? [],
          corrections: data.corrections ?? [],
        },
        this.through,
        this.after,
        key,
      );
      this.client = snapshot;
      if (!snapshot.differenceMinor && !snapshot.exceptions.some(x => x.blocking)) return;
    } catch {
      // A missing protected statement, corrupt allocation or failed link must
      // never be treated like an installation without a client book.
    }
    this.issues.push({
      kind: 'brokerage',
      id: 'client',
      date: this.through,
      reference: 'Client Bank',
      detail: 'Resolve client statement differences and linked entries in Insurance Brokerage.',
    });
  }
  result(): PeriodSnapshot {
    const balances = [...this.balances.values()].sort((a, b) => a.number.localeCompare(b.number));
    const debitMinor = balances.reduce((n, b) => add(n, b.debitMinor), 0);
    const creditMinor = balances.reduce((n, b) => add(n, b.creditMinor), 0);
    const issues = this.issues.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    const snapshot = {
      through: this.through,
      after: this.after,
      currency: this.currency,
      checkBank: !!this.load.checkBank,
      signedStatements: this.signed,
      ...(this.client ? { client: this.client } : {}),
      journalCount: this.count,
      debitMinor,
      creditMinor,
      balances,
      issues,
    };
    return { ...snapshot, token: this.digest.update(JSON.stringify(snapshot)).digest('hex') };
  }
}

export function memoryPeriod(state: AccountingState, load: PeriodLoad, records: PeriodWrite[], payments: PaymentCheck[]): PeriodReview {
  const history = records.map(r => r.decision);
  if (!load.through) return { history, snapshot: records.find(r => r.decision.revision === load.savedRevision)?.snapshot };
  const review = new Review(state, load, load.through);
  for (const j of state.journals.values()) review.journal(j);
  if (state.brokerage?.book) review.clientBooks(state.brokerage, [...state.journals.values()], [...state.statements.values()]);
  for (const e of state.events.values()) review.posting(e);
  for (const p of payments) review.payment(p);
  for (const s of state.statements.values()) review.statement(s);
  return { history, snapshot: review.result() };
}

export async function databasePeriod(db: Pick<DbClient, 'select'>, ws: string, state: AccountingState, load: PeriodLoad): Promise<PeriodReview> {
  const d = accountingPeriodDecisions;
  const history = (await db.select({ decision: d.decision }).from(d).where(eq(d.workspaceId, ws)).orderBy(desc(d.revision))).map(r => r.decision);
  if (load.savedRevision) {
    const [saved] = await db
      .select({ snapshot: d.snapshot })
      .from(d)
      .where(and(eq(d.workspaceId, ws), eq(d.revision, load.savedRevision)));
    return { history, snapshot: saved?.snapshot };
  }
  const through = load.through;
  if (!through) return { history };
  const review = new Review(state, load, through);
  const j = accountingJournals;
  // Page by immutable ID in the review transaction, including prior opening balances.
  let cursor: string | undefined;
  for (;;) {
    const rows: Pick<JournalRecord, 'id' | 'status' | 'voucher' | 'postingDate' | 'lines' | 'currency'>[] = await db
      .select({ id: j.id, status: j.status, voucher: j.voucher, postingDate: j.postingDate, lines: j.lines, currency: j.currency })
      .from(j)
      .where(and(eq(j.workspaceId, ws), lte(j.postingDate, through), cursor ? gt(j.id, cursor) : undefined))
      .orderBy(asc(j.id))
      .limit(500);
    for (const row of rows) review.journal(row);
    if (rows.length < 500) break;
    cursor = rows[rows.length - 1]!.id;
  }
  const [book] = await db.select().from(brokerageBooks).where(eq(brokerageBooks.workspaceId, ws));
  if (book) {
    const events = await db
      .select()
      .from(brokerageEvents)
      .where(and(eq(brokerageEvents.workspaceId, ws), lte(brokerageEvents.postingDate, through)));
    const batches = await db.select().from(brokerageStatements).where(eq(brokerageStatements.workspaceId, ws));
    const collections = await db.select().from(brokerageCollections).where(eq(brokerageCollections.workspaceId, ws));
    const corrections = await db.select().from(brokerageCorrections).where(eq(brokerageCorrections.workspaceId, ws));
    const transfers = await db.select().from(brokerageTransfers).where(eq(brokerageTransfers.workspaceId, ws));
    const office = await db
      .select()
      .from(bankStatements)
      .where(and(eq(bankStatements.workspaceId, ws), eq(bankStatements.accountId, book.officeAccountId), lte(bankStatements.from, through)));
    const journals = await db
      .select()
      .from(j)
      .where(and(eq(j.workspaceId, ws), lte(j.postingDate, through)));
    review.clientBooks({ events, batches, collections, corrections, transfers, book, revisions: [], deliveries: [] }, journals, office);
  }
  // The normal posting queue is capped at 250. Closing must inspect every pending source.
  const e = accountingEvents;
  for (const row of await db
    .select({ id: e.id, postingDate: e.postingDate, voucher: e.voucher, processedAt: e.processedAt, error: e.error })
    .from(e)
    .where(and(eq(e.workspaceId, ws), lte(e.postingDate, through), isNull(e.processedAt))))
    review.posting(row);
  if (load.checkBank) {
    const s = bankStatements;
    for (const row of await db
      .select({ id: s.id, from: s.from, to: s.to, status: s.status, accountId: s.accountId, version: s.version })
      .from(s)
      .where(and(eq(s.workspaceId, ws), lte(s.from, through), ne(s.status, 'void')))
      .orderBy(asc(s.id)))
      review.statement(row);
  }
  const p = payments;
  for (const row of await db
    .select({
      id: p.id,
      paymentDate: p.paymentDate,
      reference: p.reference,
      status: p.status,
      currency: p.currency,
      amountMinor: p.amountMinor,
      refundedMinor: p.refundedMinor,
      metadata: p.metadataJson,
    })
    .from(p)
    .where(
      and(
        eq(p.workspaceId, ws),
        lte(p.paymentDate, through),
        or(inArray(p.status, ['pending', 'pending_verification']), sql`${p.metadataJson} ?| array['refundIntents','unappliedCapture']`),
      ),
    )
    .orderBy(asc(p.id)))
    review.payment(row);
  return { history, snapshot: review.result() };
}

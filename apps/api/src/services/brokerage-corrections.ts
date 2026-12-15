import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  correctionCommandSchema,
  correctionPlanSchema,
  localDay,
  planningSum,
  type CorrectionKind,
  type CorrectionPlan,
  type CorrectionRequest,
  type InsurancePolicy,
} from '@crm-studio/shared';
import { encryptSecret, sha256Hex } from '../lib/crypto.js';
import { BrokerageError, requireBrokerageAction } from './brokerage.js';
import { assertOpen } from './accounting-service.js';
import { checkBooks } from './brokerage-books.js';
import { fingerprint } from './brokerage-bank.js';
import { policyContext, replaceNote } from './brokerage-policies.js';
import { bankEvidence, policyBalances, postOfficeJournal } from './brokerage-posting.js';
import { reservations } from './brokerage-transfer-data.js';
import { canAdvanceCase, caseState, reversalSource, policyEvents, readCorrection } from './brokerage-correction-data.js';
import { conflict, reversal, cancellation, correctionLines } from './brokerage-correction-lines.js';
import type { BookTransaction, BrokerageStore, ClientEvent, CorrectionRecord } from './brokerage-store.js';

function deny(): never {
  throw new BrokerageError(403, 'Correction access is unavailable.');
}
const result = (r: CorrectionRecord) => ({ id: r.caseId, revision: r.revision, eventIds: r.eventIds });
type Context = ReturnType<typeof policyContext>;
function checkDate(tx: BookTransaction, events: ClientEvent[], date: string, now: Date) {
  assertOpen(tx.ledger, date);
  if (date > localDay(now, tx.directory.timezone) || events.some(e => e.postingDate > date)) conflict('Use an open date from the last posting through today.');
}
function planFor(tx: BookTransaction, ctx: Context, p: InsurancePolicy, input: CorrectionRequest, now: Date) {
  const events = policyEvents(tx, p),
    note = p.notes.at(-1)?.number;
  const { postingDate, policyRevision, eventRevision, action: kind } = input;
  if (!note || p.revision !== policyRevision || events.length !== eventRevision || ctx.scope.revision !== input.setupRevision) conflict();
  if (ctx.register.collections.some(r => r.policyId === p.id && r.state === 'pending')) conflict('Resolve outstanding receipt evidence first.');
  const held = reservations(tx.transfers, p.id, now);
  if (held.insurer || held.office) conflict('Resolve dependent transfers before requesting a correction.');
  checkDate(tx, events, postingDate, now);
  const plan: CorrectionPlan = {
    kind,
    policyRevision,
    eventRevision,
    postingDate,
    note,
    originalMinor: p.premiumMinor,
    amountMinor: 0,
    remainingMinor: p.premiumMinor,
    officeMinor: 0,
    insurerMinor: 0,
    officeRecoveryMinor: 0,
    insurerRecoveryMinor: 0,
    allocations: [],
    credits: [],
  };
  if (input.action === 'replace') {
    if (!ctx.register.canIssue) deny();
    if (note !== input.replaces) conflict();
  } else if (input.action === 'cancel') {
    Object.assign(plan, cancellation(events, input.amountMinor));
  } else {
    const source = reversalSource(events, tx.events);
    if (!source || source.id !== input.sourceId) conflict('Reverse dependent postings first. Grouped payments and allocated deposits need separate review.');
    if (tx.matched.has(source.id) || (source.journalId && tx.matched.has(source.journalId))) conflict('Resolve the active reconciliation first.');
    Object.assign(plan, reversal(source));
  }
  return correctionPlanSchema.parse(plan);
}

function post(
  tx: BookTransaction,
  row: CorrectionRecord,
  p: InsurancePolicy,
  plan: CorrectionPlan,
  kind: CorrectionKind,
  amountMinor: number,
  postingDate: string,
  reference?: string,
) {
  const { workspaceId, setupRevision, actorId, digest, createdAt, caseId } = row;
  const book = tx.book!;
  const events = [...policyEvents(tx, p), ...(tx.posts ?? []).map(post => post.event)];
  checkDate(tx, events, postingDate, createdAt);
  const evidenceHash = reference ? bankEvidence(workspaceId, reference) : sha256Hex(JSON.stringify([caseId, kind]));
  if (tx.events.some(e => e.evidenceHash === evidenceHash) || tx.collections.some(c => c.bankHash === evidenceHash))
    conflict('Bank reference already recorded.');
  const source = kind === 'reversal' ? events.find(e => e.id === plan.sourceId) : undefined;
  const { lines, office } = correctionLines(book, kind, plan, amountMinor, source);
  const earnedMinor = kind === 'return' ? plan.credits.reduce((n, c) => planningSum(n, c.feeMinor), 0) : 0;
  const event: ClientEvent = {
    workspaceId,
    setupRevision,
    actorId,
    digest,
    createdAt: createdAt.toISOString(),
    id: randomUUID(),
    requestId: row.eventIds.length ? randomUUID() : row.requestId,
    clientBankId: book.clientBankId,
    policyId: p.id,
    customerId: p.customerId,
    insurerId: p.insurerId,
    revision: events.length + 1,
    postingDate,
    kind,
    amountMinor,
    evidenceHash,
    adjustment: { caseId, earnedMinor, officeMinor: kind === 'return' ? plan.officeMinor : 0 },
    lines,
    commission: null,
    settlement: null,
    document: null,
    journalId: null,
    originId: source?.id ?? null,
    allocatedMinor: null,
  };
  policyBalances([...events, event]);
  if (office.length) postOfficeJournal(tx, event, office);
  row.eventIds.push(event.id);
  (tx.posts ??= []).push({ event });
}

export class CorrectionService {
  constructor(
    private store: BrokerageStore,
    private key: string,
  ) {}
  command(ws: string, actorId: string, raw: unknown) {
    const parsed = correctionCommandSchema.safeParse(raw);
    if (!parsed.success) throw new BrokerageError(400, 'Check dates, reason, evidence and allocation details.');
    const input = parsed.data,
      { action, requestId, setupRevision, revision } = input;
    const digest = sha256Hex(JSON.stringify(input));
    return this.store.transaction(ws, { register: true, correction: true, requestId }, tx => {
      const now = new Date();
      const group = 'caseId' in input ? tx.corrections.filter(r => r.caseId === input.caseId).sort((a, b) => a.revision - b.revision) : [];
      const first = group[0],
        last = group.at(-1);
      const policyId = 'policyId' in input ? input.policyId : (first?.policyId ?? deny());
      const access = (id: string) => {
        const ctx = policyContext(tx, id, this.key);
        if (!ctx.policies.has(policyId) || !['active', 'winding_down'].includes(ctx.scope.status)) deny();
        return ctx;
      };
      const ctx = access(actorId),
        p = ctx.policies.get(policyId)!;
      const proposal = 'policyId' in input;
      const review = ['approve', 'reject', 'approveRefund', 'rejectRefund'].includes(action);
      requireBrokerageAction(
        ctx.scope,
        proposal ? 'correct' : review ? 'approve' : action === 'requestRefund' ? 'request' : 'settle',
        actorId,
        action === 'approveRefund' || action === 'rejectRefund' ? group[revision - 1]?.actorId : first?.actorId,
      );
      const prior = tx.corrections.find(r => r.requestId === requestId);
      if (prior) {
        if (prior.digest !== digest || prior.actorId !== actorId) conflict('Request ID already used.');
        return result(prior);
      }
      if (
        setupRevision !== ctx.scope.revision ||
        revision !== (last?.revision ?? 0) ||
        tx.prior ||
        [...tx.records, ...tx.events, ...tx.collections, ...tx.commissions, ...tx.transfers].some(r => r.requestId === requestId)
      )
        conflict();
      const book = checkBooks(tx, ctx.snapshot);
      const row: CorrectionRecord = {
        caseId: first?.caseId ?? randomUUID(),
        workspaceId: ws,
        policyId,
        actorId,
        requestId,
        action,
        setupRevision,
        revision: revision + 1,
        digest,
        createdAt: now,
        plan: null,
        eventIds: [],
        snapshotEnc: encryptSecret(JSON.stringify(input), this.key),
      };
      if (proposal) {
        if (ctx.register.cancelled.includes(p.id) || ctx.register.pendingCorrections.includes(p.id)) conflict('Check the existing correction or cancellation.');
        row.plan = planFor(tx, ctx, p, input, now);
      } else {
        if (!first?.plan || !last) deny();
        const plan = first.plan;
        const state = caseState(group, tx.events);
        if (!canAdvanceCase(state.status, action)) conflict('Check the decision, cleared recoveries and refund history.');

        if (action === 'approve') {
          const request = readCorrection(first, this.key);
          if (!('policyId' in request)) conflict();
          const author = access(first.actorId);
          requireBrokerageAction(author.scope, 'correct', first.actorId);
          if (!isDeepStrictEqual(plan, planFor(tx, author, p, request, now))) conflict();
          if (plan.kind === 'replace') replaceNote(tx, author, p, row, request.reason, this.key);
          if (plan.kind === 'reverse') post(tx, row, p, plan, 'reversal', plan.amountMinor, plan.postingDate);
          if (plan.kind === 'cancel' && plan.amountMinor && !plan.officeRecoveryMinor && !plan.insurerRecoveryMinor)
            post(tx, row, p, plan, 'return', plan.amountMinor, plan.postingDate);
        } else if (input.action === 'recover') {
          const office = input.from === 'office';
          const { amountMinor, valueDate, reference, proof } = input.bank;
          if (
            !ctx.snapshot.verification?.client ||
            !ctx.snapshot.verification.office ||
            !!input.officeEvidence !== office ||
            input.officeEvidence === proof ||
            valueDate < plan.postingDate ||
            amountMinor > (office ? state.officeOutstandingMinor : state.insurerOutstandingMinor)
          )
            conflict('Check the recovery amount, actual date and bank evidence.');
          post(tx, row, p, plan, office ? 'officeRecovery' : 'insurerRecovery', amountMinor, valueDate, reference);
          if (amountMinor === state.officeOutstandingMinor + state.insurerOutstandingMinor) post(tx, row, p, plan, 'return', plan.amountMinor, valueDate);
        } else if (input.action === 'requestRefund' || input.action === 'approveRefund' || input.action === 'refund') {
          const balance = policyBalances(policyEvents(tx, p));
          if (!ctx.snapshot.verification?.client || balance.returnPayable !== plan.amountMinor || balance.clientBank - balance.unapplied < plan.amountMinor)
            conflict('Recover all funds for this policy first.');
          const proposal = [...group].reverse().find(r => r.action === 'requestRefund');
          const details = input.action === 'requestRefund' ? input : readCorrection(proposal ?? deny(), this.key);
          if (details.action !== 'requestRefund' || details.setupRevision !== setupRevision) conflict('Review current refund instructions.');
          const b = details.instructions;
          const destination = fingerprint(book.clientBankId, b.bank, b.accountNumber);
          if (!destination || destination === book.clientFingerprint || destination === book.officeFingerprint) conflict('Check the client refund account.');
          if (input.action !== 'requestRefund') {
            const id = proposal!.actorId;
            requireBrokerageAction(access(id).scope, 'request', id);
          }
          if (input.action === 'refund') {
            const approval = [...group].reverse().find(r => r.action === 'approveRefund') ?? deny();
            requireBrokerageAction(access(approval.actorId).scope, 'approve', approval.actorId, proposal!.actorId);
            const { valueDate, amountMinor, reference } = input.bank;
            if (amountMinor !== plan.amountMinor || valueDate < localDay(approval.createdAt, tx.directory.timezone) || approval.setupRevision !== setupRevision)
              conflict('Check the approved refund amount and date.');
            post(tx, row, p, plan, 'refund', amountMinor, valueDate, reference);
          }
        }
      }
      tx.appendCorrection = row;
      return result(row);
    });
  }
}

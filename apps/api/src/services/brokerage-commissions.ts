import { ZodError } from 'zod';
import { createHmac, randomUUID } from 'node:crypto';
import {
  commissionCommandSchema,
  commissionPreviewSchema,
  commissionShare,
  PlanningRangeError,
  type CommissionInput,
  type CommissionPreview,
  type CommissionRegister,
  type InsurancePolicy,
} from '@crm-studio/shared';
import { encryptSecret, sha256Hex } from '../lib/crypto.js';
import { assertOpen } from './accounting-service.js';
import { BrokerageError } from './brokerage-error.js';
import { checkBooks } from './brokerage-books.js';
import { reservations } from './brokerage-transfer-data.js';
import { policyContext } from './brokerage-policies.js';
import { commissionRegister, commissionSnapshot } from './brokerage-commission-data.js';
import { clientLines, commissionLines, policyBalances, postOfficeJournal } from './brokerage-posting.js';
import type { BookTransaction, BrokerageStore, ClientEvent, CommissionRecord } from './brokerage-store.js';

function deny(): never {
  throw new BrokerageError(403, 'Commission access is unavailable.');
}
function conflict(message = 'Commission details changed. Review the latest figures.'): never {
  throw new BrokerageError(409, message);
}
const result = (row: CommissionRecord) => ({ revision: row.revision, ruleVersion: row.ruleVersion, eventId: row.eventId });

function context(tx: BookTransaction, actorId: string, key: string, now: Date) {
  const ctx = policyContext(tx, actorId, key);
  if (ctx.scope.status !== 'active' && ctx.scope.status !== 'winding_down') deny();
  const register = commissionRegister(tx, ctx.scope, ctx.policies, key, now) ?? deny();
  return { ...ctx, commission: register };
}
type Context = ReturnType<typeof context>;
function policyState(register: CommissionRegister, policy: InsurancePolicy) {
  return register.policies.find(p => p.policyId === policy.id) ?? deny();
}

function calculate(tx: BookTransaction, ctx: Context, actorId: string, input: CommissionInput, key: string) {
  const { commission: reg, snapshot, scope } = ctx;
  if (!reg.canRecognise) deny();
  const p = ctx.policies.get(input.policyId) ?? deny();
  const state = policyState(reg, p);
  const version = reg.rules.find(r => r.version === reg.current);
  if (input.revision !== state.revision || input.policyRevision !== p.revision || input.setupRevision !== scope.revision) conflict();
  if (!version) conflict('An effective, independently approved rule is required.');
  if (
    !p.riskDelivery ||
    !p.notes.length ||
    state.issue ||
    p.agreementVersion !== p.agreement.version ||
    p.commissionBps > p.agreement.limitBps ||
    (p.commissionBps !== p.agreement.commissionBps && !p.override)
  )
    conflict('Check risk disclosure, the saved agreement, verified premium and outstanding disputes.');
  const book = checkBooks(tx, snapshot);
  if (!snapshot.verification?.client || !snapshot.verification.office) conflict('Verify both bank accounts.');
  const postingDate = reg.today;
  assertOpen(tx.ledger, postingDate);
  const events = tx.events.filter(e => e.policyId === p.id);
  if (
    events.some(
      e =>
        e.customerId !== p.customerId ||
        e.insurerId !== p.insurerId ||
        e.clientBankId !== book.clientBankId ||
        e.postingDate > postingDate ||
        (e.kind === 'commission' && !e.commission),
    )
  )
    conflict('Check earlier entries on this placement.');
  const balance = policyBalances(events);
  if (balance.received > p.premiumMinor || state.entries.some(e => !e.reversed && e.amounts.eligibleMinor >= balance.received))
    conflict('No new eligible premium.');
  let amounts;
  try {
    amounts = commissionShare(
      p,
      balance.received,
      version,
      state.entries.filter(e => !e.reversed),
      postingDate,
    );
  } catch (error) {
    if (error instanceof ZodError || error instanceof PlanningRangeError) conflict('The calculated deduction is outside the eligible amount range.');
    throw error;
  }
  if (amounts.deductionMinor > balance.insurerPayable - reservations(tx.transfers, p.id, new Date()).insurer)
    conflict('Insufficient eligible insurer balance.');
  if (!!amounts.withholdingMinor !== !!input.withholding) conflict('Check the payer and certificate against the withholding amount.');
  const evidenceHash = sha256Hex(JSON.stringify(['commission', p.id, balance.received, events.length]));
  if (tx.events.some(e => e.evidenceHash === evidenceHash)) conflict();
  const payableMinor = balance.insurerPayable - amounts.deductionMinor;
  const token = createHmac('sha256', key)
    .update(JSON.stringify([tx.head!.workspaceId, actorId, input, postingDate, version, book.controls, events.length, amounts, payableMinor]))
    .digest('hex');
  return { preview: { amounts, payableMinor, postingDate, token }, book, p, evidenceHash, events };
}

export class CommissionService {
  constructor(
    private store: BrokerageStore,
    private key: string,
  ) {}
  preview(ws: string, actorId: string, raw: unknown): Promise<CommissionPreview> {
    const parsed = commissionPreviewSchema.safeParse(raw);
    if (!parsed.success) throw new BrokerageError(400, 'Provide placement and entitlement evidence.');
    return this.store.transaction(
      ws,
      { register: true },
      tx => calculate(tx, context(tx, actorId, this.key, new Date()), actorId, parsed.data, this.key).preview,
    );
  }
  command(ws: string, actorId: string, raw: unknown) {
    const parsed = commissionCommandSchema.safeParse(raw);
    if (!parsed.success) throw new BrokerageError(400, 'Check dates, rates, approval and evidence.');
    const input = parsed.data;
    const { action, requestId, revision, setupRevision } = input;
    const digest = sha256Hex(JSON.stringify(input));
    return this.store.transaction(ws, { register: true, requestId }, tx => {
      const now = new Date();
      const ctx = context(tx, actorId, this.key, now);
      const reg = ctx.commission;
      const reviewing = action === 'approve' || action === 'reject';
      if (reviewing ? !reg.canReview : !reg.canRecognise) deny();
      const policy = 'policyId' in input ? (ctx.policies.get(input.policyId) ?? deny()) : undefined;
      const prior = tx.commissions.find(r => r.requestId === requestId);
      if (prior) {
        if (prior.actorId !== actorId || prior.digest !== digest) conflict('Request ID already used.');
        return result(prior);
      }
      if (
        setupRevision !== ctx.scope.revision ||
        tx.prior ||
        [...tx.events, ...tx.records, ...tx.collections, ...tx.transfers, ...tx.corrections].some(r => r.requestId === requestId)
      )
        conflict();
      if (policy && (ctx.register.pendingCorrections.includes(policy.id) || ctx.register.cancelled.includes(policy.id)))
        conflict('Review the correction history.');
      if ('policyRevision' in input && policy) {
        if (input.policyRevision !== policy.revision || revision !== policyState(reg, policy).revision) conflict();
      } else if (revision !== reg.revision) conflict();
      const row: CommissionRecord = {
        workspaceId: ws,
        policyId: policy?.id ?? null,
        actorId,
        action,
        revision: revision + 1,
        ruleVersion: null,
        setupRevision,
        requestId,
        digest,
        createdAt: now,
        effectiveOn: reg.today,
        eventId: null,
        snapshotEnc: null,
      };
      const last = reg.rules.at(-1);
      let data;
      if (input.action === 'propose') {
        if (last?.status === 'pending') conflict('Complete the pending review first.');
        if (input.rule.effectiveFrom < reg.today) conflict('New rules can only apply prospectively.');
        row.ruleVersion = reg.rules.length + 1;
        data = { action, rule: input.rule };
      } else if (input.action === 'recognise') {
        const { placement, entitlement, policyRevision, policyId, withholding } = input;
        const basis = commissionPreviewSchema.parse({ revision, setupRevision, placement, entitlement, policyRevision, policyId, withholding });
        const { preview, book, p, evidenceHash, events } = calculate(tx, ctx, actorId, basis, this.key);
        if (preview.token !== input.token) conflict('Preview this posting again before confirming.');
        const { amounts, postingDate } = preview;
        const amountMinor = amounts.deductionMinor;
        const event: ClientEvent = {
          id: randomUUID(),
          workspaceId: ws,
          actorId,
          createdAt: now.toISOString(),
          setupRevision,
          requestId,
          digest,
          evidenceHash,
          clientBankId: book.clientBankId,
          policyId: p.id,
          insurerId: p.insurerId,
          customerId: p.customerId,
          postingDate,
          revision: events.length + 1,
          kind: 'commission',
          amountMinor,
          adjustment: null,
          settlement: null,
          commission: amounts,
          lines: clientLines('commission', amountMinor),
          allocatedMinor: null,
          originId: null,
          journalId: null,
          document: null,
        };
        policyBalances([...events, event]);
        postOfficeJournal(tx, event, commissionLines(book.controls, amounts));
        tx.post = { event };
        row.eventId = event.id;
        row.ruleVersion = amounts.ruleVersion;
        data = { ...basis, action, riskEvidence: p.riskDelivery!.evidence, agreementVersion: p.agreementVersion };
      } else {
        if (reviewing) {
          if (!last || last.status !== 'pending') conflict();
          if (last.proposedBy === actorId) deny();
          if (action === 'approve' && last.rule.expiresOn < reg.today) conflict('The proposed rule has expired.');
          row.ruleVersion = last.version;
        } else if (!policy || policyState(reg, policy).held !== (action === 'release')) conflict();
        data = { action, reason: input.reason };
      }
      row.snapshotEnc = encryptSecret(JSON.stringify(commissionSnapshot.parse(data)), this.key);
      tx.appendCommission = row;
      return result(row);
    });
  }
}

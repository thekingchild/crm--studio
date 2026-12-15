import { randomUUID } from 'node:crypto';
import {
  localDay,
  planningSum,
  PlanningRangeError,
  transferCommandSchema,
  transferPreviewSchema,
  type TransferInput,
  type TransferPlan,
  type TransferPreview,
  type TransferCommand,
} from '@crm-studio/shared';
import { encryptSecret, sha256Hex } from '../lib/crypto.js';
import { assertOpen } from './accounting-service.js';
import { BrokerageError, requireBrokerageAction } from './brokerage.js';
import { fingerprint as bankFingerprint } from './brokerage-bank.js';
import { checkBooks } from './brokerage-books.js';
import { policyContext } from './brokerage-policies.js';
import { effectiveEvents, bankEvidence, clientLines, policyBalances, postOfficeJournal } from './brokerage-posting.js';
import {
  allocationEvidence,
  readTransfer,
  transferSnapshot,
  canAdvanceTransfer,
  balanceFor,
  insurerBank,
  type TransferContext,
} from './brokerage-transfer-data.js';
import type { BookTransaction, BrokerageStore, ClientEvent, TransferRecord } from './brokerage-store.js';
import type { PdfRendererFn } from './pdf-service.js';
import { adviceHtml } from './brokerage-advice.js';

function deny(): never {
  throw new BrokerageError(403, 'Transfer access is unavailable.');
}
function conflict(message = 'Payment details changed. Check the latest balances and beneficiary.'): never {
  throw new BrokerageError(409, message);
}
const result = (row: TransferRecord) => ({ id: row.transferId, revision: row.revision, advice: row.advice });
const context = (tx: BookTransaction, actorId: string, key: string) => {
  const ctx = policyContext(tx, actorId, key);
  if (!ctx.scope.permissions.includes('read') || !['active', 'winding_down'].includes(ctx.scope.status)) deny();
  return ctx;
};
function scopeCheck(ctx: TransferContext, allocations: TransferInput['allocations']) {
  if (!allocations.every(a => ctx.policies.has(a.policyId))) deny();
}

function calculate(tx: BookTransaction, ctx: TransferContext, input: TransferInput, now: Date, except?: string, confirming = false) {
  const { kind, setupRevision } = input;
  const { snapshot, scope } = ctx;
  // Suspension preserves the approved intent but changes the setup revision.
  // Only a confirmation can cross this one transition. Recompute the entire
  // original fingerprint against today's books, beneficiaries and balances.
  const suspended = confirming && scope.status === 'winding_down' && tx.head?.action === 'suspend' && setupRevision + 1 === scope.revision;
  if (setupRevision !== scope.revision && !suspended) conflict();
  const { draft, instructions, verification } = snapshot;
  const book = checkBooks(tx, snapshot);
  if (!verification?.office || !verification.client || !instructions?.accountNumber.endsWith(draft.clientBank.last4)) conflict('Verify both bank accounts.');
  const office = kind === 'transfer';
  const insurerId = (ctx.policies.get(input.allocations[0]!.policyId) ?? deny()).insurerId;
  const insurer = ctx.insurers.get(insurerId) ?? deny();
  const payee = ctx.beneficiaries.get(insurerId);
  if (!office) {
    if (!payee) conflict('Record the insurer beneficiary first.');
    const id = bankFingerprint(book.clientBankId, payee.bank, payee.accountNumber);
    if (!id || id === book.clientFingerprint || id === book.officeFingerprint) conflict('Check the insurer beneficiary against both firm accounts.');
  }
  const source = draft.clientBank.name + ' ••••' + draft.clientBank.last4;
  const beneficiary = office ? draft.firm + ' · ' + draft.officeBank.name + ' ••••' + draft.officeBank.last4 : insurerBank(ctx, insurerId)!;
  const allocations = input.allocations.map(({ policyId, amountMinor }) => {
    const p = ctx.policies.get(policyId) ?? deny();
    if (ctx.register.pendingCorrections.includes(p.id)) conflict('Resolve the pending correction or refund first.');
    if (p.insurerId !== insurerId) conflict('Select policies for a single insurer.');
    const { balance, events, amounts, payable, commissionRevision } = balanceFor(tx, p, now, except);
    if (
      !p.notes.length ||
      events.some(
        e => e.customerId !== p.customerId || e.insurerId !== insurerId || e.clientBankId !== book.clientBankId || (e.kind === 'commission' && !e.commission),
      )
    )
      conflict();
    if (amountMinor > (office ? balance.officeMinor : balance.insurerMinor)) conflict('Amount exceeds the unreserved balance.');
    const disputedMinor = office ? 0 : Math.max(0, amountMinor - payable);
    const remainingMinor = (office ? amounts.dueToOffice : amounts.insurerPayable + (balance.held ? amounts.dueToOffice : 0)) - amountMinor;
    const totals = { feeMinor: 0, vatMinor: 0, separateVatMinor: 0, withholdingMinor: 0, deductionMinor: 0 };
    let previousMinor = 0;
    for (const e of effectiveEvents(events)) {
      if (e.kind === 'return') {
        const plan = tx.corrections.find(r => r.caseId === e.adjustment?.caseId && r.plan)?.plan ?? conflict();
        for (const c of plan.credits) for (const key of Object.keys(totals) as (keyof typeof totals)[]) totals[key] -= c[key];
      }
      if (e.kind === (office ? 'officeRecovery' : 'insurerRecovery')) previousMinor -= e.amountMinor;
      if (e.kind === kind) previousMinor = planningSum(previousMinor, e.amountMinor);
      if (e.commission) for (const k of Object.keys(totals) as (keyof typeof totals)[]) totals[k] = planningSum(totals[k], e.commission[k]);
    }
    return {
      policyId,
      amountMinor,
      reference: p.policyNumber ?? p.reference,
      policyRevision: p.revision,
      commissionRevision,
      receivedMinor: amounts.received - events.filter(e => e.kind === 'return').reduce((n, e) => n + e.amountMinor, 0),
      previousMinor,
      remainingMinor,
      disputedMinor,
      held: balance.held,
      ...totals,
    };
  });
  let amountMinor;
  try {
    amountMinor = planningSum(...allocations.map(a => a.amountMinor));
  } catch (e) {
    if (e instanceof PlanningRangeError) conflict('Amount exceeds the supported range.');
    throw e;
  }
  const plan: TransferPlan = { kind, setupRevision, insurerId, insurer: insurer.name, source, beneficiary, amountMinor, allocations };
  // The public preview only shows masked banks. Bind private identities and
  // both control mappings too, independently of the order the two legs clear.
  const fingerprint = sha256Hex(
    JSON.stringify([
      plan,
      book.clientBankId,
      book.clientFingerprint,
      instructions,
      book.officeAccountId,
      book.officeFingerprint,
      book.controls.commissionReceivable,
      office ? null : [insurer.revision, payee],
    ]),
  );
  return { plan, fingerprint };
}

type Confirmation = Extract<TransferCommand, { action: 'confirm' }>;
function confirm(tx: BookTransaction, ctx: TransferContext, row: TransferRecord, approval: TransferRecord, plan: TransferPlan, input: Confirmation) {
  const { bank, officeEvidence } = input;
  const { valueDate: postingDate, reference, amountMinor } = bank;
  const { workspaceId, kind, transferId, actorId, createdAt, setupRevision, digest } = row;
  const office = kind === 'transfer';
  const { timezone } = tx.directory;
  if (!!officeEvidence !== office || bank.proof === officeEvidence || amountMinor !== plan.amountMinor)
    conflict('Check the approved amount and separate bank evidence.');
  if (postingDate < localDay(approval.createdAt, timezone) || postingDate > localDay(createdAt, timezone))
    conflict('Check the actual bank date against the approval.');
  assertOpen(tx.ledger, postingDate);
  const book = checkBooks(tx, ctx.snapshot);
  const hash = bankEvidence(workspaceId, reference);
  if (tx.events.some(e => e.evidenceHash === hash) || tx.collections.some(c => c.bankHash === hash) || tx.transfers.some(t => t.bankHash === hash))
    conflict('Bank reference already recorded.');
  row.bankHash = hash;
  if (!office) {
    const sequence = tx.transfers.filter(t => t.advice).length + 1;
    row.advice = ctx.snapshot.draft.prefixes.advice + '-' + String(sequence).padStart(4, '0');
  }
  tx.posts = plan.allocations.map(({ policyId, amountMinor, disputedMinor }, i) => {
    const policy = ctx.policies.get(policyId) ?? deny();
    const events = tx.events.filter(e => e.policyId === policyId);
    if (events.some(e => e.postingDate > postingDate)) conflict('Bank date precedes an existing entry.');
    const event: ClientEvent = {
      id: randomUUID(),
      workspaceId,
      actorId,
      kind,
      createdAt: createdAt.toISOString(),
      setupRevision,
      clientBankId: book.clientBankId,
      requestId: i === 0 ? row.requestId : randomUUID(),
      digest,
      evidenceHash: allocationEvidence(hash, policyId, i),
      policyId,
      insurerId: plan.insurerId,
      customerId: policy.customerId,
      postingDate,
      revision: events.length + 1,
      amountMinor,
      commission: null,
      originId: null,
      allocatedMinor: null,
      adjustment: null,
      settlement: { transferId, disputedMinor },
      lines: clientLines(kind, amountMinor, null, disputedMinor),
      journalId: null,
      document: i === 0 && !office ? { id: transferId, kind: 'advice', audience: 'insurer', version: 1, recipientId: plan.insurerId } : null,
    };
    policyBalances([...events, event]);
    if (office)
      postOfficeJournal(tx, event, [
        { accountId: book.officeAccountId, debitMinor: amountMinor, creditMinor: 0 },
        { accountId: book.controls.commissionReceivable, debitMinor: 0, creditMinor: amountMinor },
      ]);
    return { event, delivery: event.document ? { workspaceId, eventId: event.id, documentId: transferId, version: 1, status: 'pending' as const } : undefined };
  });
}

export class TransferService {
  constructor(
    private store: BrokerageStore,
    private key: string,
    private render: PdfRendererFn,
  ) {}
  preview(ws: string, actorId: string, raw: unknown): Promise<TransferPreview> {
    const parsed = transferPreviewSchema.safeParse(raw);
    if (!parsed.success) throw new BrokerageError(400, 'Check the selected policies and amounts.');
    return this.store.transaction(ws, { register: true }, tx => {
      const ctx = context(tx, actorId, this.key);
      requireBrokerageAction(ctx.scope, 'request', actorId);
      const { plan, fingerprint } = calculate(tx, ctx, parsed.data, new Date());
      return { ...plan, fingerprint };
    });
  }
  command(ws: string, actorId: string, raw: unknown) {
    const parsed = transferCommandSchema.safeParse(raw);
    if (!parsed.success) throw new BrokerageError(400, 'Check the payment, approval and bank evidence.');
    const input = parsed.data;
    const { requestId, revision, setupRevision, action, fingerprint } = input;
    const digest = sha256Hex(JSON.stringify(input));
    return this.store.transaction(ws, { register: true, requestId }, tx => {
      const now = new Date();
      const ctx = context(tx, actorId, this.key);
      const history = 'transferId' in input ? tx.transfers.filter(t => t.transferId === input.transferId) : [];
      const latest = history[0],
        request = history.at(-1);
      const allocations = input.action === 'request' ? input.allocations : (request?.allocations ?? deny());
      scopeCheck(ctx, allocations);
      const reviewing = action === 'approve' || action === 'reject';
      requireBrokerageAction(ctx.scope, reviewing ? 'approve' : action === 'request' ? 'request' : 'settle', actorId, request?.actorId);
      const prior = tx.transfers.find(t => t.requestId === requestId);
      if (prior) {
        if (prior.actorId !== actorId || prior.digest !== digest) conflict('Request ID already used.');
        return result(prior);
      }
      if (
        setupRevision !== ctx.scope.revision ||
        revision !== (latest?.revision ?? 0) ||
        tx.prior ||
        [...tx.records, ...tx.events, ...tx.collections, ...tx.commissions, ...tx.corrections].some(r => r.requestId === requestId)
      )
        conflict();
      let data;
      let plan: TransferPlan;
      if (input.action === 'request') {
        const quote = calculate(tx, ctx, input, now);
        if (quote.fingerprint !== fingerprint) conflict();
        plan = quote.plan;
        data = { action, plan, brand: ctx.brand };
      } else {
        if (!latest || !request || latest.fingerprint !== fingerprint) conflict();
        if (!canAdvanceTransfer(latest, action, now)) conflict('Request has expired or already been processed.');
        const original = readTransfer(request, this.key);
        if (original.action !== 'request') conflict();
        plan = original.plan;
        // Stale approvals can still be rejected or investigated. A posting always
        // requires the exact current intent and the independent reviewers' access.
        if (action === 'approve' || action === 'confirm') {
          const validate = (id: string, permission: 'request' | 'approve') => {
            const party = context(tx, id, this.key);
            scopeCheck(party, allocations);
            requireBrokerageAction(party.scope, permission, id, request.actorId);
          };
          validate(request.actorId, 'request');
          if (action === 'confirm') validate(history.find(t => t.action === 'approve')?.actorId ?? deny(), 'approve');
          if (calculate(tx, ctx, plan, now, request.transferId, action === 'confirm').fingerprint !== fingerprint) conflict();
        }
        data =
          'reason' in input
            ? { action, reason: input.reason }
            : 'evidence' in input
              ? { action, evidence: input.evidence }
              : { action, bank: input.bank, officeEvidence: input.officeEvidence };
      }
      const row: TransferRecord = {
        workspaceId: ws,
        actorId,
        requestId,
        setupRevision,
        revision: revision + 1,
        kind: plan.kind,
        transferId: request?.transferId ?? randomUUID(),
        action,
        digest,
        fingerprint,
        createdAt: now,
        expiresAt: request?.expiresAt ?? new Date(now.getTime() + 86400000),
        advice: null,
        bankHash: null,
        allocations: plan.allocations.map(({ policyId, amountMinor, disputedMinor }) => ({ policyId, amountMinor, disputedMinor })),
        snapshotEnc: encryptSecret(JSON.stringify(transferSnapshot.parse(data)), this.key),
      };
      if (input.action === 'confirm') confirm(tx, ctx, row, history.find(t => t.action === 'approve') ?? deny(), plan, input);
      tx.appendTransfer = row;
      return result(row);
    });
  }
  async pdf(ws: string, actorId: string, id: string) {
    const authorize = () =>
      this.store.transaction(ws, { register: true }, tx => {
        const ctx = context(tx, actorId, this.key);
        if (!ctx.register.canNotify && !ctx.scope.permissions.includes('settle')) deny();
        const history = tx.transfers.filter(t => t.transferId === id);
        const row = history[0] ?? deny();
        scopeCheck(ctx, row.allocations);
        if (!row.advice || row.action !== 'confirm' || row.kind !== 'remittance') conflict('Advice is available only after confirmed remittance.');
        const original = readTransfer(history.at(-1)!, this.key),
          confirmed = readTransfer(row, this.key);
        if (original.action !== 'request' || confirmed.action !== 'confirm') conflict();
        return adviceHtml(row.advice, original.brand, original.plan, confirmed.bank);
      });
    const html = await authorize();
    const bytes = await this.render({ html, paperWidth: '8.27', paperHeight: '11.69' });
    if ((await authorize()) !== html) conflict();
    return bytes;
  }
}

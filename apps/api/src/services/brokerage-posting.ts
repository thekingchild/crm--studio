import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  brokerageDocumentSchema,
  brokerageKinds,
  type BrokerageKind,
  type ClientLine,
  type BrokeragePermission,
  type AccountingLineDto,
  type CommissionAmounts,
  type BrokerageControl,
} from '@crm-studio/shared';
import { sha256Hex } from '../lib/crypto.js';
import { assertOpen, journalTotals, validateLines } from './accounting-service.js';
import { brokerageAccess, BrokerageError, readSnapshot, requireBrokerageAction } from './brokerage.js';
import type { BookTransaction, BrokerageStore, ClientEvent } from './brokerage-store.js';
import { checkBooks } from './brokerage-books.js';

const postingSchema = z.strictObject({
  kind: z.enum(brokerageKinds),
  policyId: z.uuid(),
  requestId: z.uuid(),
  revision: z.int().nonnegative(),
  setupRevision: z.int().positive(),
  postingDate: z.iso.date(),
  amountMinor: z.int().positive(),
  evidence: z
    .string()
    .trim()
    .min(3)
    .max(180)
    .transform(v => v.normalize('NFKC').toUpperCase().replace(/\s+/g, '')),
  document: brokerageDocumentSchema.optional(),
});
type Posting = z.infer<typeof postingSchema>;
const authority: Record<BrokerageKind, BrokeragePermission> = { receipt: 'verify', commission: 'recognise', transfer: 'settle', remittance: 'settle' };
const accounts: Record<BrokerageKind, [ClientLine['account'], ClientLine['account']]> = {
  receipt: ['clientBank', 'insurerPayable'],
  commission: ['insurerPayable', 'dueToOffice'],
  transfer: ['dueToOffice', 'clientBank'],
  remittance: ['insurerPayable', 'clientBank'],
};

function conflict(message: string): never {
  throw new BrokerageError(409, message);
}

export function bankEvidence(ws: string, reference: string) {
  return sha256Hex(JSON.stringify([ws, 'bank', reference.normalize('NFKC').toUpperCase().replace(/\s+/g, '')]));
}

export function clientLines(
  kind: BrokerageKind | 'allocation' | 'unmatched',
  amountMinor: number,
  allocation?: number | null,
  disputedMinor = 0,
): ClientLine[] {
  const lines: ClientLine[] = [];
  if (!Number.isSafeInteger(disputedMinor) || disputedMinor < 0 || disputedMinor > amountMinor || (disputedMinor && kind !== 'remittance'))
    conflict('Invalid disputed balance.');
  if (kind === 'receipt' || kind === 'unmatched' || kind === 'allocation') {
    const applied = allocation ?? amountMinor;
    if (!Number.isSafeInteger(applied) || applied < 0 || applied > amountMinor || (kind === 'unmatched' && applied !== 0))
      conflict('Invalid receipt allocation.');
    lines.push({ account: kind === 'allocation' ? 'unapplied' : 'clientBank', debitMinor: amountMinor, creditMinor: 0 });
    if (applied) lines.push({ account: 'insurerPayable', debitMinor: 0, creditMinor: applied });
    if (applied < amountMinor) lines.push({ account: 'unapplied', debitMinor: 0, creditMinor: amountMinor - applied });
  } else {
    const [debit, credit] = accounts[kind];
    if (amountMinor > disputedMinor) lines.push({ account: debit, debitMinor: amountMinor - disputedMinor, creditMinor: 0 });
    if (disputedMinor) lines.push({ account: 'dueToOffice', debitMinor: disputedMinor, creditMinor: 0 });
    lines.push({ account: credit, debitMinor: 0, creditMinor: amountMinor });
  }
  const total = journalTotals(lines);
  if (total.debitMinor <= 0 || total.debitMinor !== total.creditMinor) conflict('Client entries must balance.');
  return lines;
}
export function effectiveEvents(events: ClientEvent[]) {
  const reversed = new Set(events.filter(e => e.kind === 'reversal').map(e => e.originId));
  return events.filter(e => e.kind !== 'reversal' && !reversed.has(e.id));
}
export function policyBalances(events: ClientEvent[]) {
  const balance = { clientBank: 0, insurerPayable: 0, dueToOffice: 0, unapplied: 0, returnPayable: 0, received: 0, earned: 0 };
  const held = new Set(events.filter(e => e.kind === 'unmatched').map(e => e.id));
  for (const event of effectiveEvents(events)) {
    if (event.kind === 'return') balance.earned -= event.adjustment!.earnedMinor;
    if (event.kind === 'receipt' || event.kind === 'allocation') balance.received += event.allocatedMinor ?? event.amountMinor;
    if (event.kind === 'commission') balance.earned += event.commission?.feeMinor ?? event.amountMinor;
  }
  for (const event of events) {
    // A single-policy view inherits the original bank balance from the
    // unmatched entry. A workspace view already includes that entry.
    if (event.kind === 'allocation' && event.originId && !held.has(event.originId)) {
      balance.clientBank += event.amountMinor;
      balance.unapplied += event.amountMinor;
    }
    for (const line of event.lines) balance[line.account] += (line.debitMinor - line.creditMinor) * (line.account === 'clientBank' ? 1 : -1);
  }
  if (
    !Object.values(balance).every(n => Number.isSafeInteger(n) && n >= 0) ||
    balance.clientBank !== balance.insurerPayable + balance.dueToOffice + balance.unapplied + balance.returnPayable
  )
    conflict('Insufficient allocated funds or invalid client balance.');
  return balance;
}

// Separate insurer VAT is its own receivable line. Neither a certificate nor
// the client register is a deposit in the Office Bank.
export function commissionLines(
  controls: Record<BrokerageControl, string>,
  a: Pick<CommissionAmounts, 'deductionMinor' | 'separateVatMinor' | 'withholdingMinor' | 'incomeMinor' | 'vatMinor'>,
): AccountingLineDto[] {
  const debit = (account: BrokerageControl, debitMinor: number) => ({ accountId: controls[account], debitMinor, creditMinor: 0 });
  const credit = (account: BrokerageControl, creditMinor: number) => ({ accountId: controls[account], debitMinor: 0, creditMinor });
  return [
    debit('commissionReceivable', a.deductionMinor),
    debit('commissionReceivable', a.separateVatMinor),
    debit('withholdingRecoverable', a.withholdingMinor),
    credit('commissionIncome', a.incomeMinor),
    credit('vatPayable', a.vatMinor),
  ].filter(l => l.debitMinor || l.creditMinor);
}

export function postOfficeJournal(tx: BookTransaction, event: ClientEvent, lines: AccountingLineDto[]) {
  const { id, kind, postingDate, actorId, createdAt: now } = event;
  validateLines(tx.ledger, lines, 'NGN', false, true);
  const journalId = randomUUID();
  event.journalId = journalId;
  tx.ledger.journals.set(journalId, {
    workspaceId: event.workspaceId,
    id: journalId,
    requestId: journalId,
    status: 'posted',
    currency: 'NGN',
    postingDate,
    voucher: 'BR-' + id.toUpperCase(),
    memo:
      kind === 'reversal'
        ? 'Brokerage correction'
        : kind === 'return'
          ? 'Commission returned'
          : kind === 'officeRecovery'
            ? 'Commission clawback'
            : kind === 'commission'
              ? 'Commission earned'
              : 'Commission transfer',
    sourceType: 'brokerage',
    sourceId: id,
    createdAt: now,
    postedAt: now,
    createdById: actorId,
    postedById: actorId,
    reversalOfId: null,
    lines,
  });
}

// Internal boundary for the placement and approval services. Never accept a
// policy, account IDs, ledger lines or an approval decision from a staff route.
export interface PostingPolicy {
  workspaceId: string;
  id: string;
  customerId: string;
  insurerId: string;
  currency: string;
  premiumMinor: number;
  earnedLimitMinor: number;
}
export class BrokeragePostingService {
  constructor(
    private store: BrokerageStore,
    private key: string,
    private resolve: (workspaceId: string, actorId: string, command: Readonly<Posting>) => PostingPolicy | undefined,
  ) {}
  post(ws: string, actorId: string, raw: unknown) {
    const parsed = postingSchema.safeParse(raw);
    if (!parsed.success) throw new BrokerageError(400, 'Invalid brokerage command.');
    const input = parsed.data;
    const { kind, policyId, postingDate, requestId, amountMinor, document } = input;
    const digest = sha256Hex(JSON.stringify(input));
    const evidenceHash = kind === 'commission' ? sha256Hex(JSON.stringify([ws, 'entitlement', input.evidence])) : bankEvidence(ws, input.evidence);
    return this.store.transaction(ws, { policyId, requestId, evidenceHash, document }, tx => {
      const actor = tx.directory.members.find(m => m.id === actorId);
      if (!actor) throw new BrokerageError(403, 'Staff access required.');
      const snapshot = readSnapshot(tx.head, this.key);
      const scope = brokerageAccess(actor, tx.head, snapshot);
      requireBrokerageAction(scope, authority[kind], actorId);
      if (scope.status !== 'active' && scope.status !== 'winding_down') conflict('Posting is unavailable.');
      const policy = this.resolve(ws, actorId, input);
      if (
        !policy ||
        policy.workspaceId !== ws ||
        policy.id !== policyId ||
        policy.currency !== 'NGN' ||
        !z.uuid().safeParse(policy.insurerId).success ||
        !z.uuid().safeParse(policy.customerId).success
      )
        throw new BrokerageError(403, 'An authorised workspace placement is required.');
      const prior = tx.events.find(e => e.requestId === requestId);
      if (prior) {
        if (prior.digest !== digest || prior.actorId !== actorId) conflict('Request ID already used.');
        return structuredClone({ ...prior, createdAt: new Date(prior.createdAt).toISOString() });
      }
      if (
        tx.prior ||
        tx.corrections.some(r => r.requestId === requestId) ||
        tx.transfers.some(r => r.requestId === requestId) ||
        tx.commissions.some(r => r.requestId === requestId) ||
        tx.collections.some(r => r.requestId === requestId || r.bankHash === evidenceHash) ||
        tx.records.some(r => r.requestId === requestId) ||
        tx.duplicateDocument ||
        tx.events.some(e => e.evidenceHash === evidenceHash)
      )
        conflict('Duplicate request, document or movement evidence.');
      if (input.setupRevision !== scope.revision) conflict('Setup changed.');
      const book = checkBooks(tx, snapshot);
      if (!snapshot.verification?.client || !snapshot.verification.office) conflict('Verify both bank accounts before posting.');
      assertOpen(tx.ledger, postingDate);
      const events = tx.events.filter(e => e.policyId === policyId);
      // Real deposits must use the reviewed commission path. A dispute
      // restricts office transfers only, never remittance to the insurer.
      if (kind === 'commission' && events.some(e => e.allocatedMinor != null)) conflict('Preview the reviewed commission for this placement.');
      if ((kind === 'transfer' || kind === 'remittance') && events.some(e => e.allocatedMinor != null)) conflict('Use the reviewed transfer workflow.');
      if (kind === 'transfer') {
        const decision = tx.commissions
          .filter(r => r.policyId === policyId && (r.action === 'hold' || r.action === 'release'))
          .sort((a, b) => b.revision - a.revision)[0];
        if (decision?.action === 'hold') conflict('Resolve the commission dispute first.');
      }
      if (
        events.length !== input.revision ||
        events.some(
          e => e.clientBankId !== book.clientBankId || e.insurerId !== policy.insurerId || e.customerId !== policy.customerId || e.postingDate > postingDate,
        )
      )
        conflict('Placement changed or posting date precedes the last entry.');
      if (
        document &&
        !(
          (kind === 'receipt' && document.kind === 'receipt' && document.audience === 'customer' && document.recipientId === policy.customerId) ||
          (kind === 'remittance' && document.kind === 'advice' && document.audience === 'insurer' && document.recipientId === policy.insurerId)
        )
      )
        throw new BrokerageError(400, 'Document audience does not match the placement.');
      const id = randomUUID(),
        now = new Date().toISOString();
      const event: ClientEvent = {
        workspaceId: ws,
        id,
        clientBankId: book.clientBankId,
        actorId,
        createdAt: now,
        requestId,
        digest,
        kind,
        evidenceHash,
        setupRevision: scope.revision,
        policyId,
        insurerId: policy.insurerId,
        customerId: policy.customerId,
        postingDate,
        revision: input.revision + 1,
        amountMinor,
        lines: clientLines(kind, amountMinor),
        journalId: null,
        originId: null,
        allocatedMinor: null,
        adjustment: null,
        settlement: null,
        commission: null,
        document: document ?? null,
      };
      const next = policyBalances([...events, event]);
      if (!Number.isSafeInteger(policy.premiumMinor) || next.received > policy.premiumMinor) conflict('Receipt exceeds the placement premium.');
      if (
        kind === 'commission' &&
        (!Number.isSafeInteger(policy.earnedLimitMinor) || next.earned > policy.earnedLimitMinor || next.received !== policy.premiumMinor)
      )
        conflict('The commission exceeds the confirmed entitlement.');
      if (kind === 'commission' || kind === 'transfer') {
        const { commissionReceivable, commissionIncome } = book.controls;
        const lines = [
          { accountId: kind === 'commission' ? commissionReceivable : book.officeAccountId, debitMinor: amountMinor, creditMinor: 0 },
          { accountId: kind === 'commission' ? commissionIncome : commissionReceivable, debitMinor: 0, creditMinor: amountMinor },
        ];
        postOfficeJournal(tx, event, lines);
      }
      tx.post = {
        event,
        delivery: document ? { workspaceId: ws, eventId: id, documentId: document.id, version: document.version, status: 'pending' } : undefined,
      };
      return structuredClone(event);
    });
  }
}

import { randomUUID } from 'node:crypto';
import { collectionCommandSchema, localDay, taxPortion, type CollectionCommand, type InsurancePolicy } from '@crm-studio/shared';
import { encryptSecret, sha256Hex } from '../lib/crypto.js';
import { assertOpen } from './accounting-service.js';
import { brokerageAccess, BrokerageError } from './brokerage.js';
import { checkBooks } from './brokerage-books.js';
import { bankEvidence, clientLines, policyBalances } from './brokerage-posting.js';
import { policyContext } from './brokerage-policies.js';
import { collectionSchema, readCollection, type Collection } from './brokerage-collection-data.js';
import type { BookTransaction, BrokerageStore, CollectionRecord, ClientEvent } from './brokerage-store.js';
import { collectionHtml } from './brokerage-receipt-pdf.js';
import type { PdfRendererFn } from './pdf-service.js';

type Context = ReturnType<typeof policyContext>;
function deny(): never {
  throw new BrokerageError(403, 'Collection access is unavailable.');
}
function conflict(message = 'Collection changed. Reload before continuing.'): never {
  throw new BrokerageError(409, message);
}
const result = (row: CollectionRecord) => ({
  id: row.collectionId,
  revision: row.revision,
  receipt: row.receipt,
  credit: row.credit,
  at: row.createdAt.toISOString(),
});

function assignedPolicy(ctx: Context, id: string, version?: number) {
  const policy = ctx.policies.get(id) ?? deny();
  if (version !== undefined && (ctx.register.cancelled.includes(id) || ctx.register.pendingCorrections.includes(id)))
    conflict('Check the cancellation or pending correction.');
  if ((version !== undefined && version !== policy.revision) || !policy.notes.length) conflict('Select the current placement with an issued debit note.');
  return policy;
}

function ownerFor(tx: BookTransaction, ctx: Context, policy: InsurancePolicy | undefined, actorId: string) {
  const owner = tx.directory.members.find(m => m.roleKey === 'owner') ?? deny();
  const assigned = tx.clients?.customers.find(c => c.id === policy?.customerId)?.ownerId;
  const assignee = tx.directory.members.find(m => m.id === assigned);
  const recipient =
    policy &&
    [assignee, owner].find(m => {
      if (!m) return false;
      const rights = brokerageAccess(m, tx.head, ctx.snapshot).permissions;
      return rights.includes('read') && rights.includes('notify');
    });
  const responsible = recipient ?? tx.directory.members.find(m => m.id === actorId) ?? owner;
  return { ownerId: responsible.id, owner: responsible.name, escalateToId: owner.id, escalateTo: owner.name };
}

// Posting and the two document reservations are staged together. Rendering
// and all evidence of manual delivery are independent of this transaction.
function post(tx: BookTransaction, ctx: Context, row: CollectionRecord, data: Collection, policy?: InsurancePolicy) {
  const { snapshot, brand } = ctx;
  const book = checkBooks(tx, snapshot);
  if (!snapshot.verification?.client || !snapshot.verification.office) conflict('Verify both bank accounts first.');
  const { amountMinor, reference, valueDate } = data.bank;
  const now = row.createdAt.toISOString();
  const held = row.action === 'allocate' ? tx.collections.find(c => c.collectionId === row.collectionId && c.action === 'verify')?.eventId : null;
  const origin = held && tx.events.find(e => e.id === held);
  if (
    row.action === 'allocate' &&
    (!origin ||
      origin.kind !== 'unmatched' ||
      origin.amountMinor !== amountMinor ||
      origin.clientBankId !== book.clientBankId ||
      tx.events.some(e => e.originId === held))
  )
    conflict();
  const kind = held ? 'allocation' : policy ? 'receipt' : 'unmatched';
  const events = policy ? tx.events.filter(e => e.policyId === policy.id) : [];
  const postingDate = held ? localDay(row.createdAt, data.timezone) : valueDate;
  assertOpen(tx.ledger, postingDate);
  if (
    events.some(
      e =>
        e.customerId !== policy?.customerId ||
        e.insurerId !== policy?.insurerId ||
        e.clientBankId !== book.clientBankId ||
        (e.postingDate > postingDate && e.kind !== 'receipt' && e.kind !== 'allocation'),
    )
  )
    conflict('Check the posting date and allocation.');
  const evidenceHash = held ? sha256Hex(JSON.stringify([row.workspaceId, 'allocate', held])) : bankEvidence(row.workspaceId, reference);
  if (tx.events.some(e => e.evidenceHash === evidenceHash)) conflict('Bank reference already posted.');
  const received = policyBalances(events).received;
  const applied = policy ? Math.min(amountMinor, policy.premiumMinor - received) : 0;
  data.allocatedMinor = applied;
  data.reviewMinor = amountMinor - applied;
  const event: ClientEvent = {
    workspaceId: row.workspaceId,
    id: randomUUID(),
    clientBankId: book.clientBankId,
    setupRevision: row.setupRevision,
    customerId: policy?.customerId ?? null,
    insurerId: policy?.insurerId ?? null,
    policyId: policy?.id ?? null,
    revision: events.length + 1,
    requestId: row.requestId,
    digest: row.digest,
    evidenceHash,
    actorId: row.actorId,
    createdAt: now,
    postingDate,
    kind,
    amountMinor,
    allocatedMinor: applied,
    originId: held ?? null,
    lines: clientLines(kind, amountMinor, applied),
    journalId: null,
    adjustment: null,
    settlement: null,
    commission: null,
    document: policy ? { id: data.id, kind: 'receipt', version: 1, audience: 'customer', recipientId: policy.customerId } : null,
  };
  policyBalances([...tx.events, event]);
  row.eventId = event.id;
  tx.post = {
    event,
    delivery: event.document ? { workspaceId: row.workspaceId, eventId: event.id, documentId: data.id, version: 1, status: 'pending' } : undefined,
  };
  if (!policy) return;
  const series = (field: 'receipt' | 'credit') => {
    const prefix = snapshot.draft.prefixes[field];
    if (!prefix || !brand.firm || !brand.licence) conflict('Complete the firm and document setup.');
    return prefix + '-' + String(1 + tx.collections.filter(c => c[field]).length).padStart(4, '0');
  };
  const proposedMinor = taxPortion(received + applied, policy.commissionBps, 'half-up') - taxPortion(received, policy.commissionBps, 'half-up');
  row.receipt = series('receipt');
  row.credit = applied ? series('credit') : null;
  data.document = {
    ...brand,
    receipt: row.receipt,
    credit: row.credit ?? undefined,
    issuedAt: now,
    debit: policy.notes.at(-1)!.number,
    reference: policy.reference,
    policyNumber: policy.policyNumber,
    customer: policy.customer,
    insurer: policy.insurer,
    commissionBps: policy.commissionBps,
    proposedMinor,
    remainingMinor: policy.premiumMinor - received - applied,
  };
}

type NoticeCommand = Exclude<CollectionCommand, { action: 'recordProof' | 'verify' | 'allocate' }>;
function updateNotice(ctx: Context, data: Collection, input: NoticeCommand, now: Date) {
  if (!data.document?.credit || !data.policyId) conflict('Verify and allocate the premium first.');
  const policy = assignedPolicy(ctx, data.policyId);
  const prev = data.log.at(-1);
  const recipients = ctx.insurers.get(policy.insurerId)?.recipients;
  if (input.action === 'review') {
    if (prev && prev.action !== 'failed' && prev.action !== 'review') conflict();
    const recipient = recipients?.find(r => r.id === input.recipientId) ?? deny();
    data.log.push({ action: 'review', at: now.toISOString(), recipientId: recipient.id, recipient: recipient.name + ' <' + recipient.email + '>' });
    return;
  }
  if (!prev || (input.action === 'dispatch' ? !['review', 'failed'].includes(prev.action) : prev.action !== 'dispatch'))
    conflict('Check the notice review and dispatch history.');
  if (input.action === 'dispatch' && !recipients?.some(r => r.id === prev.recipientId)) conflict('Review the current authorised recipient.');
  if (Date.parse(input.at) > now.valueOf() || Date.parse(input.at) < Date.parse(prev.at)) conflict('Check the actual time against the preceding action.');
  data.log.push({
    action: input.action,
    at: input.at,
    evidence: input.evidence,
    recipientId: prev.recipientId,
    recipient: prev.recipient,
    channel: input.action === 'dispatch' ? input.channel : prev.channel,
  });
}

export class CollectionService {
  constructor(
    private store: BrokerageStore,
    private key: string,
    private render: PdfRendererFn,
  ) {}
  command(ws: string, actorId: string, raw: unknown) {
    const parsed = collectionCommandSchema.safeParse(raw);
    if (!parsed.success) throw new BrokerageError(400, 'Check the bank value, dates, reference and evidence.');
    const input = parsed.data;
    const { action, requestId, setupRevision, revision } = input;
    const digest = sha256Hex(JSON.stringify(input));
    return this.store.transaction(ws, { requestId, register: true }, tx => {
      const ctx = policyContext(tx, actorId, this.key);
      const { register, scope } = ctx;
      if (scope.status !== 'active' && scope.status !== 'winding_down') deny();
      if (
        action === 'recordProof'
          ? input.placement
            ? !register.canDocument && !register.canVerify
            : !register.canVerify
          : action === 'verify' || action === 'allocate'
            ? !register.canVerify
            : !register.canNotify
      )
        deny();
      const current = 'collectionId' in input ? tx.collections.find(c => c.collectionId === input.collectionId) : undefined;
      if ('collectionId' in input && !register.collections.some(c => c.id === input.collectionId)) deny();
      const prior = tx.collections.find(c => c.requestId === requestId);
      if (prior) {
        if (prior.digest !== digest || prior.actorId !== actorId) conflict();
        if (!register.collections.some(c => c.id === prior.collectionId)) deny();
        return result(prior);
      }
      if (
        setupRevision !== scope.revision ||
        revision !== (current?.revision ?? 0) ||
        tx.prior ||
        tx.corrections.some(r => r.requestId === requestId) ||
        tx.transfers.some(r => r.requestId === requestId) ||
        tx.commissions.some(r => r.requestId === requestId) ||
        tx.events.some(e => e.requestId === requestId) ||
        tx.records.some(r => r.requestId === requestId)
      )
        conflict();
      const now = new Date();
      const row: CollectionRecord = {
        workspaceId: ws,
        actorId,
        requestId,
        digest,
        setupRevision,
        action,
        collectionId: current?.collectionId ?? randomUUID(),
        revision: revision + 1,
        createdAt: now,
        bankHash: null,
        policyId: null,
        eventId: null,
        receipt: null,
        credit: null,
        snapshotEnc: null,
      };
      let data: Collection;
      if (action === 'recordProof') {
        const policy = input.placement ? assignedPolicy(ctx, input.placement.policyId, input.placement.policyRevision) : undefined;
        const { bank } = input;
        const timezone = tx.directory.timezone;
        if (Date.parse(bank.timing.receivedAt) > now.valueOf() || bank.valueDate > localDay(now, timezone))
          conflict('Use the actual receipt and bank value dates.');
        const hash = bankEvidence(ws, bank.reference);
        if (tx.collections.some(c => c.bankHash === hash) || tx.events.some(e => e.evidenceHash === hash))
          conflict('Bank reference already recorded. Check existing proofs.');
        row.bankHash = hash;
        data = {
          id: row.collectionId,
          policyId: policy?.id ?? null,
          bank,
          timezone,
          allocatedMinor: 0,
          reviewMinor: 0,
          log: [],
          ...ownerFor(tx, ctx, policy, actorId),
        };
      } else {
        if (!current) deny();
        data = readCollection(current, this.key);
        if (register.collections.find(c => c.id === input.collectionId)?.reversed) conflict('This entry was reversed.');
        if (action === 'verify') {
          if (data.policyId && (register.cancelled.includes(data.policyId) || register.pendingCorrections.includes(data.policyId))) conflict();
          if (data.verifiedAt || current.action !== 'recordProof') conflict();
          data.verification = input.verification;
          data.verifiedAt = now.toISOString();
          post(tx, ctx, row, data, data.policyId ? assignedPolicy(ctx, data.policyId) : undefined);
        } else if (action === 'allocate') {
          if (!data.verifiedAt || data.policyId || current.action !== 'verify') conflict();
          const policy = assignedPolicy(ctx, input.policyId, input.policyRevision);
          data.policyId = policy.id;
          Object.assign(data, ownerFor(tx, ctx, policy, actorId));
          post(tx, ctx, row, data, policy);
        } else updateNotice(ctx, data, input, now);
      }
      row.policyId = data.policyId;
      row.snapshotEnc = encryptSecret(JSON.stringify(collectionSchema.parse(data)), this.key);
      tx.appendCollection = row;
      return result(row);
    });
  }
  async pdf(ws: string, actorId: string, id: string, kind: 'receipt' | 'notice') {
    const authorize = () =>
      this.store.transaction(ws, { register: true }, tx => {
        const { register, policies, insurers } = policyContext(tx, actorId, this.key);
        if (kind === 'receipt' ? !register.canDocument : !register.canNotify) deny();
        const row = tx.collections.find(r => r.collectionId === id) ?? deny();
        const policy = row.policyId && policies.get(row.policyId);
        if (!policy) deny();
        const data = readCollection(row, this.key);
        if (!data.document || (kind === 'notice' && !data.document.credit)) conflict('Document unavailable.');
        const last = data.log.at(-1);
        if (kind === 'notice' && last && !insurers.get(policy.insurerId)?.recipients.some(r => r.id === last.recipientId))
          conflict('Check the authorised recipient.');
        return collectionHtml(data, kind);
      });
    const html = await authorize();
    const bytes = await this.render({ html, paperWidth: '8.27', paperHeight: '11.69' });
    if ((await authorize()) !== html) conflict();
    return bytes;
  }
}

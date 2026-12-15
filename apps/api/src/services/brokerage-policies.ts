import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  brokerageMissing,
  clientInstructionsSchema,
  effectiveAgreement,
  insurancePolicySchema,
  insurerSchema,
  localDay,
  policyCommandSchema,
  policyPreviewSchema,
  placementSchema,
  type InsurancePolicy,
  type Insurer,
  type Placement,
  type PolicyRegister,
} from '@crm-studio/shared';
import { decryptSecret, encryptSecret, sha256Hex } from '../lib/crypto.js';
import { brokerageAccess, BrokerageError, currentGrants, readSnapshot } from './brokerage.js';
import { restrictions, correctionRegister } from './brokerage-correction-data.js';
import { balanceFor, transferRegister } from './brokerage-transfer-data.js';
import { commissionRegister } from './brokerage-commission-data.js';
import { collectionViews } from './brokerage-collection-data.js';
import { checkBooks } from './brokerage-books.js';
import { debitDetailsSchema, debitHtml } from './brokerage-debit.js';
import type { BookTransaction, BrokerageStore, PolicyRecord } from './brokerage-store.js';
import type { PdfRendererFn } from './pdf-service.js';

function deny(): never {
  throw new BrokerageError(403, 'Policy access is unavailable.');
}
function conflict(message = 'Record changed. Refresh before continuing.'): never {
  throw new BrokerageError(409, message);
}
const recordSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('insurer'),
    insurer: insurerSchema,
    beneficiaryReason: z.string().optional(),
    beneficiary: clientInstructionsSchema.extend({ bank: z.string() }).optional(),
  }),
  z.strictObject({ kind: z.literal('policy'), policy: insurancePolicySchema, debit: debitDetailsSchema.optional() }),
]);
type RecordData = z.infer<typeof recordSchema>;
export function readRecord(row: PolicyRecord, key: string) {
  if (!row.snapshotEnc) return conflict('The protected archive is required.');
  const data = recordSchema.parse(JSON.parse(decryptSecret(row.snapshotEnc, key)));
  const entity = data.kind === 'policy' ? data.policy : data.insurer;
  if (
    row.kind !== data.kind ||
    entity.id !== row.entityId ||
    entity.revision !== row.revision ||
    row.customerId !== (data.kind === 'policy' ? data.policy.customerId : null) ||
    row.number !== (data.kind === 'policy' && data.debit ? data.policy.notes.at(-1)?.number : null)
  )
    conflict();
  return data;
}

export function policyContext(tx: BookTransaction, actorId: string, key: string) {
  const actor = tx.directory.members.find(m => m.id === actorId) ?? deny();
  const snapshot = readSnapshot(tx.head, key);
  const scope = brokerageAccess(actor, tx.head, snapshot);
  const { permissions, status } = scope;
  const setup = status === 'setup';
  const canManage = (setup || status === 'active') && permissions.includes('manage');
  const canPreview = setup && permissions.includes('preview') && actor.eligible.includes('read');
  const read = !setup && permissions.includes('read');
  if (!canManage && !canPreview && !read) deny();
  const canPlace = read && permissions.includes('place');
  const canVerify = read && permissions.includes('verify');
  const canNotify = read && permissions.includes('notify');
  const canDocument = read && permissions.includes('documents');
  const { draft, verification, instructions } = snapshot;
  const today = localDay(new Date(), tx.directory.timezone);
  const customers = read || canPreview ? (tx.clients?.customers.filter(c => actor.roleKey === 'owner' || c.ownerId === actorId) ?? []) : [];
  const customerIds = new Set(customers.map(c => c.id));
  const contactsByCustomer = new Map<string, PolicyRegister['customers'][number]['contacts']>();
  if (canDocument)
    for (const c of tx.clients?.contacts ?? []) {
      if (!customerIds.has(c.customerId)) continue;
      const list = contactsByCustomer.get(c.customerId) ?? [];
      list.push({ id: c.id, portalEnabled: c.portalEnabled, name: (c.firstName + ' ' + c.lastName).trim() });
      contactsByCustomer.set(c.customerId, list);
    }
  const eligible = customers.filter(c => c.status === 'active' && c.currency === 'NGN');
  const ready = !!(
    verification?.client &&
    verification.office &&
    instructions?.accountNumber.endsWith(draft.clientBank.last4) &&
    !brokerageMissing(draft, currentGrants(snapshot.grants, tx.directory), tx.directory.currency, today).length
  );
  const canIssue = canDocument && status === 'active' && ready && !!tx.book;
  const brand = { firm: draft.firm, licence: draft.licence, color: tx.directory.brandColor };
  const rows = new Map<string, PolicyRecord>();
  // The stores return descending revisions. Keep the individual historical rows
  // for idempotent results and downloads, never as additional unpaid premiums.
  for (const row of tx.records) if (!rows.has(row.entityId) && row.snapshotEnc) rows.set(row.entityId, row);
  const beneficiaries = new Map<string, { accountName: string; accountNumber: string; bank: string }>();
  const insurers = new Map<string, Insurer>();
  const policies = new Map<string, InsurancePolicy>();
  for (const row of rows.values()) {
    if (row.kind === 'policy' && (!read || !row.customerId || !customerIds.has(row.customerId))) continue;
    const data = readRecord(row, key);
    if (data.kind === 'insurer') {
      insurers.set(row.entityId, data.insurer);
      if (data.beneficiary) beneficiaries.set(row.entityId, data.beneficiary);
    } else policies.set(row.entityId, data.policy);
  }
  const settled = new Set<string>();
  for (const p of policies.values()) {
    const { amounts, balance } = balanceFor(tx, p, new Date());
    if (amounts.received && !amounts.insurerPayable && (!balance.held || !amounts.dueToOffice)) settled.add(p.id);
  }
  const reversed = new Set(tx.events.filter(e => e.kind === 'reversal').map(e => e.originId));
  const voided = new Set(tx.collections.filter(r => r.eventId && reversed.has(r.eventId)).map(r => r.collectionId));
  const register: PolicyRegister = {
    ...restrictions(tx, policies),
    setupRevision: scope.revision,
    canVerify,
    canNotify,
    collections: read ? collectionViews(tx.collections, policies, key, canVerify, canNotify, settled, voided) : [],
    canPlace,
    canManage,
    canPreview,
    canIssue,
    canDocument,
    customers: eligible.map(c => ({
      id: c.id,
      name: c.companyName,
      contacts: contactsByCustomer.get(c.id) ?? [],
    })),
    insurers: [...insurers.values()].map(i => (canManage || canDocument || canNotify ? i : { ...i, recipients: [] })),
    policies: [...policies.values()],
  };
  function placement(input: Placement): InsurancePolicy {
    const customer = eligible.find(c => c.id === input.customerId) ?? deny();
    const insurer = insurers.get(input.insurerId) ?? deny();
    const selected = insurer.agreements.find(a => a.version === input.agreementVersion) ?? conflict();
    const agreement = effectiveAgreement(insurer, selected.insuranceClass, input.inception);
    if (!agreement || agreement.version !== input.agreementVersion) conflict('Check the effective agreement for this inception date.');
    if (input.commissionBps > agreement.limitBps) conflict('Commission exceeds the class limit.');
    if (input.commissionBps !== agreement.commissionBps && !input.override)
      throw new BrokerageError(400, 'Record the reason and authority for a different rate.');
    const id = randomUUID();
    return { ...input, id, revision: 1, customer: customer.companyName, insurer: insurer.name, reference: 'TMP-' + id.toUpperCase(), notes: [], agreement };
  }
  return { register, scope, snapshot, eligible, rows, insurers, policies, placement, brand, beneficiaries };
}
// Reviewed replacements retain the original policy terms and number history.
export function replaceNote(
  tx: BookTransaction,
  ctx: ReturnType<typeof policyContext>,
  old: InsurancePolicy,
  row: Pick<PolicyRecord, 'workspaceId' | 'actorId' | 'requestId' | 'digest' | 'setupRevision' | 'createdAt'>,
  reason: string,
  key: string,
) {
  const { draft, instructions } = ctx.snapshot;
  if (!instructions || !ctx.register.canIssue || !ctx.eligible.some(c => c.id === old.customerId)) conflict();
  const sequence = 1 + tx.records.reduce((max, r) => Math.max(max, r.sequence ?? 0), 0);
  const number = draft.prefixes.debit + '-' + String(sequence).padStart(4, '0');
  const revision = old.revision + 1;
  const policy = {
    ...old,
    revision,
    notes: [...old.notes, { number, version: old.notes.length + 1, issuedAt: row.createdAt.toISOString(), replaces: old.notes.at(-1)!.number, reason }],
  };
  const data = recordSchema.parse({ kind: 'policy', policy, debit: { template: 1, ...ctx.brand, bank: draft.clientBank.name, instructions } });
  tx.appendRecord = {
    workspaceId: row.workspaceId,
    actorId: row.actorId,
    requestId: row.requestId,
    digest: row.digest,
    setupRevision: row.setupRevision,
    createdAt: row.createdAt,
    entityId: old.id,
    revision,
    kind: 'policy',
    action: 'replace',
    customerId: old.customerId,
    sequence,
    number,
    snapshotEnc: encryptSecret(JSON.stringify(data), key),
  };
}
const result = (row: PolicyRecord) => ({ id: row.entityId, revision: row.revision, number: row.number, at: row.createdAt.toISOString() });

export class PolicyService {
  constructor(
    private store: BrokerageStore,
    private key: string,
    private render: PdfRendererFn,
  ) {}
  list(ws: string, actorId: string) {
    return this.store.transaction(ws, { register: true }, tx => {
      const ctx = policyContext(tx, actorId, this.key);
      const { register, scope, policies } = ctx;
      register.corrections = correctionRegister(tx, ctx, actorId, this.key);
      register.transfers = transferRegister(tx, ctx, actorId, this.key);
      register.commission = commissionRegister(tx, scope, policies, this.key);
      return register;
    });
  }
  command(ws: string, actorId: string, raw: unknown) {
    const parsed = policyCommandSchema.safeParse(raw);
    if (!parsed.success) throw new BrokerageError(400, 'Check the policy fields, dates, rates and evidence.');
    const input = parsed.data;
    const digest = sha256Hex(JSON.stringify(input));
    const { requestId, setupRevision, revision, action } = input;
    return this.store.transaction(ws, { requestId, register: true }, tx => {
      const { register, scope, snapshot, eligible, rows, insurers, policies, placement, brand } = policyContext(tx, actorId, this.key);
      const insurerAction = action === 'beneficiary' || action === 'insurer' || action === 'recipients' || action === 'agreement';
      const permitted =
        action === 'renew'
          ? scope.status === 'active' && scope.permissions.includes('read') && scope.permissions.includes('renew')
          : insurerAction
            ? register.canManage
            : action === 'place' || action === 'edit' || action === 'number'
              ? register.canPlace
              : register.canDocument;
      if (!permitted) deny();
      const old = 'policyId' in input ? (policies.get(input.policyId) ?? deny()) : undefined;
      if (action === 'place' && !eligible.some(c => c.id === input.placement.customerId)) deny();
      const prior = tx.records.find(r => r.requestId === requestId);
      if (prior) {
        if (prior.actorId !== actorId || prior.digest !== digest || !prior.snapshotEnc) conflict();
        return result(prior);
      }
      if (
        tx.prior ||
        tx.corrections.some(r => r.requestId === requestId) ||
        tx.transfers.some(r => r.requestId === requestId) ||
        tx.commissions.some(r => r.requestId === requestId) ||
        tx.collections.some(r => r.requestId === requestId) ||
        tx.events.some(e => e.requestId === requestId) ||
        scope.revision !== setupRevision
      )
        conflict();
      let data: RecordData;
      const now = new Date();
      let sequence: number | null = null,
        number: string | null = null;
      if (action === 'insurer') {
        if (revision || [...insurers.values()].some(i => i.name.toLowerCase() === input.name.toLowerCase())) conflict('Check the insurer name.');
        data = {
          kind: 'insurer',
          insurer: { id: randomUUID(), revision: 1, name: input.name, recipients: [{ ...input.recipient, id: randomUUID() }], agreements: [] },
          beneficiary: input.beneficiary,
        };
      } else if (action === 'beneficiary' || action === 'agreement' || action === 'recipients') {
        const row = rows.get(input.insurerId) ?? deny();
        const current = readRecord(row, this.key);
        if (current.kind !== 'insurer' || row.revision !== revision) conflict();
        const insurer = current.insurer;
        insurer.revision++;
        if (action === 'beneficiary') {
          current.beneficiary = input.beneficiary;
          current.beneficiaryReason = input.reason;
        } else if (action === 'agreement') {
          const a = input.agreement;
          if (a.commissionBps > a.limitBps) conflict('Agreed commission exceeds the class limit.');
          insurer.agreements.push({ ...a, version: insurer.agreements.length + 1 });
        } else {
          if (new Set(input.recipients.map(r => r.email)).size !== input.recipients.length) conflict('Use distinct recipients.');
          insurer.recipients = input.recipients.map(r => ({
            ...r,
            id: insurer.recipients.find(old => old.email === r.email && old.name === r.name)?.id ?? randomUUID(),
          }));
        }
        data = current;
      } else if (action === 'renew') {
        if (
          !old ||
          old.revision !== revision ||
          !old.notes.length ||
          register.pendingCorrections.includes(old.id) ||
          register.cancelled.includes(old.id) ||
          [...policies.values()].some(p => p.renewedFrom === old.id)
        )
          conflict('Check the original policy and any existing renewal.');
        const next = Date.parse(old.expiry) + 86400000;
        const inception = new Date(next).toISOString().slice(0, 10);
        const expiry = new Date(next + Date.parse(old.expiry) - Date.parse(old.inception)).toISOString().slice(0, 10);
        const agreement =
          effectiveAgreement(insurers.get(old.insurerId) ?? deny(), old.agreement.insuranceClass, inception) ?? conflict('Check the effective renewal terms.');
        const fresh = placementSchema.safeParse({
          customerId: old.customerId,
          insurerId: old.insurerId,
          risk: old.risk,
          premiumMinor: old.premiumMinor,
          inception,
          expiry,
          due: inception,
          agreementVersion: agreement.version,
          commissionBps: agreement.commissionBps,
        });
        if (!fresh.success) conflict('Check the renewal dates.');
        data = { kind: 'policy', policy: { ...placement(fresh.data), renewedFrom: old.id } };
      } else if (action === 'place') {
        if (revision) conflict();
        data = { kind: 'policy', policy: placement(input.placement) };
      } else {
        if (!old || old.revision !== revision) conflict();
        if (register.pendingCorrections.includes(old.id) || register.cancelled.includes(old.id)) conflict('Check the correction history first.');
        if (action === 'replace') conflict('Request an independent replacement review.');
        const policy = { ...old, revision: revision + 1 };
        data = { kind: 'policy', policy };
        if ('deliveredAt' in input && Date.parse(input.deliveredAt) > now.valueOf()) conflict('Record the actual delivery time.');
        if (action === 'edit') {
          if (
            policy.notes.length ||
            policy.riskDelivery ||
            policy.cover ||
            policy.policyNumber ||
            input.placement.customerId !== policy.customerId ||
            tx.events.some(e => e.policyId === old.id)
          )
            conflict('Only an unissued draft for the same customer can be edited.');
          data = {
            kind: 'policy',
            policy: { ...placement(input.placement), id: old.id, reference: old.reference, renewedFrom: old.renewedFrom, revision: revision + 1 },
          };
        } else if (action === 'number') {
          if (policy.policyNumber) conflict('The insurer policy number is already recorded.');
          for (const row of rows.values()) {
            if (row.kind !== 'policy') continue;
            const current = readRecord(row, this.key);
            if (
              current.kind === 'policy' &&
              current.policy.insurerId === policy.insurerId &&
              current.policy.policyNumber?.toLowerCase() === input.policyNumber.toLowerCase()
            )
              conflict('Policy number already in use.');
          }
          policy.policyNumber = input.policyNumber;
        } else if (action === 'riskDelivery') {
          if (policy.riskDelivery) conflict();
          const recipient = insurers.get(policy.insurerId)?.recipients.find(r => r.id === input.recipientId) ?? deny();
          policy.riskDelivery = {
            recipientId: recipient.id,
            recipient: recipient.name + ' <' + recipient.email + '>',
            deliveredAt: input.deliveredAt,
            evidence: input.evidence,
          };
        } else if (action === 'fileCover') {
          if (policy.cover || Date.parse(input.issuedAt) > now.valueOf()) conflict('Check the original and its issue date.');
          policy.cover = { kind: input.kind, original: input.original, issuedAt: input.issuedAt };
        } else if (action === 'coverDelivery') {
          const contact = tx.clients?.contacts.find(c => c.id === input.contactId && c.customerId === policy.customerId) ?? deny();
          if (!policy.cover || policy.cover.delivery || Date.parse(input.deliveredAt) < Date.parse(policy.cover.issuedAt))
            conflict('Check the recorded original and delivery date.');
          policy.cover = {
            ...policy.cover,
            delivery: {
              recipientId: contact.id,
              recipient: contact.firstName + ' ' + contact.lastName,
              deliveredAt: input.deliveredAt,
              evidence: input.evidence,
            },
          };
        } else {
          if (!register.canIssue || !snapshot.instructions || !eligible.some(c => c.id === policy.customerId))
            conflict('Complete and verify the brokerage setup and customer first.');
          checkBooks(tx, snapshot);
          const latest = policy.notes.at(-1);
          if (latest) conflict('This debit note was already issued.');
          sequence = 1 + tx.records.reduce((max, row) => Math.max(max, row.sequence ?? 0), 0);
          number = snapshot.draft.prefixes.debit + '-' + String(sequence).padStart(4, '0');
          policy.notes.push({
            number,
            version: policy.notes.length + 1,
            issuedAt: now.toISOString(),
          });
          data.debit = { template: 1, ...brand, bank: snapshot.draft.clientBank.name, instructions: snapshot.instructions };
        }
      }
      const entity = data.kind === 'policy' ? data.policy : data.insurer;
      const row: PolicyRecord = {
        workspaceId: ws,
        entityId: entity.id,
        kind: data.kind,
        revision: entity.revision,
        action,
        actorId,
        requestId,
        digest,
        setupRevision,
        customerId: data.kind === 'policy' ? data.policy.customerId : null,
        sequence,
        number,
        createdAt: now,
        snapshotEnc: encryptSecret(JSON.stringify(recordSchema.parse(data)), this.key),
      };
      tx.appendRecord = row;
      return result(row);
    });
  }
  async pdf(ws: string, actorId: string, request: { number: string } | { preview: unknown }) {
    const authorize = () =>
      this.store.transaction(ws, { register: true }, tx => {
        const { register, scope, policies, placement, brand } = policyContext(tx, actorId, this.key);
        if ('preview' in request) {
          if (!register.canPreview && !register.canPlace) deny();
          const input = policyPreviewSchema.safeParse(request.preview);
          if (!input.success) throw new BrokerageError(400, 'Check the example placement.');
          if (input.data.setupRevision !== scope.revision) conflict();
          return debitHtml({ ...placement(input.data.placement), reference: 'SAMPLE' }, brand);
        }
        if (!register.canDocument && !scope.permissions.includes('export')) deny();
        const row = tx.records.find(r => r.number === request.number);
        if (!row || !policies.has(row.entityId)) deny();
        const data = readRecord(row, this.key);
        if (data.kind !== 'policy' || !data.debit) deny();
        return debitHtml(data.policy, data.debit, data.debit);
      });
    const html = await authorize();
    const bytes = await this.render({ html, paperWidth: '8.27', paperHeight: '11.69' });
    if ((await authorize()) !== html) conflict();
    return bytes;
  }
}

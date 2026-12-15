import { z } from 'zod';
import {
  deliveryTarget,
  insuranceDeliveryCommand,
  type DeliveryDesk,
  type DeliveryTarget,
  type InsuranceDeliveryPreview,
  type PortalSessionPayload,
} from '@crm-studio/shared';
import { sha256Hex } from '../lib/crypto.js';
import { BrokerageError } from './brokerage-error.js';
import { policyContext } from './brokerage-policies.js';
import { catalog, conflict, currentPolicies, deny, openEntry, Outbox, validOriginal, type Source, type Attempt } from './brokerage-outbox.js';
import type { BookTransaction, BrokerageStore, OutboxRow } from './brokerage-store.js';
import type { NotificationService } from './notification-service.js';
import type { PdfRendererFn } from './pdf-service.js';
import { normalizeWhatsAppPhone } from './whatsapp-provider.js';

const lookup = { register: true, delivery: true } as const;
const hash = (value: unknown) => sha256Hex(JSON.stringify(value));
const dispatchKey = (t: DeliveryTarget) => ['dispatch', t.documentId, t.contactId, t.channel].join(':');
const titles = { debit: 'premium debit note', receipt: 'premium receipt', policy: 'insurance policy', coverNote: 'cover note' };
const result = (r: OutboxRow) => ({ id: r.requestId, revision: r.revision });
function staff(tx: BookTransaction, actor: string, key: string) {
  const ctx = policyContext(tx, actor, key);
  if (!['active', 'winding_down'].includes(ctx.scope.status) || !ctx.scope.permissions.includes('read')) deny();
  return ctx;
}
function recipient(tx: BookTransaction, source: Source, id: string) {
  const contact = tx.clients?.contacts.find(c => c.id === id && c.customerId === source.policy.customerId);
  if (!contact?.portalEnabled) deny();
  return contact;
}

export class InsuranceDelivery {
  constructor(
    private store: BrokerageStore,
    private key: string,
    private render: PdfRendererFn,
    private notifications: Pick<NotificationService, 'insuranceMessage'>,
  ) {}
  list(ws: string, actor: string) {
    return this.store.transaction(ws, lookup, tx => {
      const { register, policies, scope } = staff(tx, actor, this.key);
      const box = new Outbox(tx, this.key);
      const renew = scope.permissions.includes('renew');
      if (!register.canDocument && !renew && !register.canManage) deny();
      const desk: DeliveryDesk = { schedule: box.schedule(), reminders: renew ? box.reminders(policies) : [], files: [], documents: [], history: [] };
      if (register.canDocument) {
        for (const { doc, policy } of catalog(tx, this.key, box, policies).values()) {
          const access = [];
          for (const { row, data } of box.current.values())
            if (data.kind === 'access' && data.policyId === policy.id && data.documentId === doc.id)
              access.push({ contactId: data.contactId, revision: row.revision, released: data.released });
          desk.documents.push({ ...doc, policyId: policy.id, access });
        }
        for (const { row, data } of box.current.values()) {
          if (data.kind === 'file' && policies.has(data.policyId)) desk.files.push({ policyId: data.policyId, revision: row.revision });
        }
        if (register.canNotify)
          for (const row of tx.outbox) {
            if (!row.stream.startsWith('dispatch:')) continue;
            const data = openEntry(row, this.key);
            if (data.kind !== 'dispatch' || !policies.has(data.policyId)) continue;
            const { policyId, number, target, state, reason, evidence, deliveredAt } = data;
            desk.history.push({ policyId, number, ...target, state, reason, evidence, deliveredAt, revision: row.revision, at: row.createdAt.toISOString() });
          }
        desk.history.sort((a, b) => b.at.localeCompare(a.at) || b.revision - a.revision);
      }
      return desk;
    });
  }

  private async pdf(source: Source) {
    const content = source.content();
    return 'bytes' in content ? content.bytes : this.render({ html: content.html, paperWidth: '8.27', paperHeight: '11.69' });
  }
  async staffPdf(ws: string, actor: string, id: string) {
    const read = () =>
      this.store.transaction(ws, { ...lookup, originalId: id }, tx => {
        const { register, policies } = staff(tx, actor, this.key);
        if (!register.canDocument) deny();
        return catalog(tx, this.key, new Outbox(tx, this.key), policies).get(id) ?? deny();
      });
    const bytes = await this.pdf(await read());
    await read();
    return bytes;
  }
  async revokeContact(ws: string, contactId: string) {
    const [head] = await this.store.read(ws, 1);
    if (!head?.snapshotEnc || !['active', 'winding_down', 'archived'].includes(head.status)) return;
    await this.store.transaction(ws, lookup, tx => {
      const box = new Outbox(tx, this.key);
      for (const { data } of box.current.values())
        if (data.kind === 'access' && data.contactId === contactId && data.released) box.append({ ...data, released: false }, null);
    });
  }
  private async portalRead(session: PortalSessionPayload, originalId?: string) {
    const ws = session.workspace.id,
      customer = session.customer.id,
      id = session.contact.id;
    const [head] = await this.store.read(ws, 1);
    if (!head?.snapshotEnc || !['active', 'winding_down', 'archived'].includes(head.status) || session.impersonation) return [];
    return this.store.transaction(ws, { ...lookup, originalId }, tx => {
      if (!tx.head?.snapshotEnc || !['active', 'winding_down', 'archived'].includes(tx.head.status)) return [];
      const box = new Outbox(tx, this.key);
      const sources = catalog(tx, this.key, box, currentPolicies(tx, this.key, customer));
      return [...sources.values()].filter(s => box.access(s.doc.id, id, s.policy.id) && recipient(tx, s, id));
    });
  }
  async portal(session: PortalSessionPayload) {
    return (await this.portalRead(session)).map(s => s.doc);
  }
  async download(session: PortalSessionPayload, id: string) {
    const read = async () => (await this.portalRead(session, id)).find(s => s.doc.id === id) ?? deny();
    const bytes = await this.pdf(await read());
    await read();
    return bytes;
  }

  private destination(tx: BookTransaction, actor: string, target: DeliveryTarget) {
    const { register, policies, scope } = staff(tx, actor, this.key);
    if (!register.canDocument || !register.canNotify) deny();
    const box = new Outbox(tx, this.key);
    const source = catalog(tx, this.key, box, policies).get(target.documentId) ?? deny();
    const contact = recipient(tx, source, target.contactId);
    const access = box.access(target.documentId, target.contactId, source.policy.id);
    if (!access || target.channel === 'manual') deny();
    const email = target.channel === 'email';
    const address = email ? contact.email.trim().toLowerCase() : normalizeWhatsAppPhone(contact.whatsappPhone);
    if (
      email ? !contact.emailOptIn || !z.email().safeParse(address).success : !contact.whatsappOptIn || !contact.whatsappConsentAt || !/^\d{7,15}$/.test(address)
    )
      conflict('Check contact details and recorded channel consent.');
    const name = (contact.firstName + ' ' + contact.lastName).trim();
    const title = titles[source.doc.kind];
    const fingerprint = hash([tx.head!.workspaceId, actor, scope.revision, source.doc, source.policy.customerId, target, access, address, name, title]);
    return { source, name, title, address, fingerprint };
  }
  private async prepare(ws: string, actor: string, target: DeliveryTarget) {
    if (target.channel === 'manual') deny();
    const info = await this.store.transaction(ws, { ...lookup, originalId: target.documentId }, tx => this.destination(tx, actor, target));
    const prepared = await this.notifications
      .insuranceMessage(ws, target.channel, info.address, info.name, info.title, target.documentId)
      .catch(() => conflict('Check the active provider and approved template.'));
    return { ...info, ...prepared, token: hash([info.fingerprint, prepared.message]) };
  }
  async preview(ws: string, actor: string, raw: unknown): Promise<InsuranceDeliveryPreview> {
    const target = deliveryTarget.parse(raw);
    const { address, message, token } = await this.prepare(ws, actor, target);
    return { recipient: address, message, token };
  }
  async command(ws: string, actor: string, raw: unknown) {
    const parsed = insuranceDeliveryCommand.safeParse(raw);
    if (!parsed.success) throw new BrokerageError(400, 'Check the document, evidence and reminder settings.');
    const input = parsed.data;
    const { action, revision, requestId, setupRevision } = input;
    const command = { requestId, revision, digest: hash(input) };
    const authorize = (tx: BookTransaction) => {
      const ctx = staff(tx, actor, this.key);
      if (
        action === 'schedule'
          ? !ctx.register.canManage || ctx.scope.status !== 'active'
          : !ctx.register.canDocument || ('target' in input && !ctx.register.canNotify)
      )
        deny();
      const prior = tx.outbox.find(r => r.requestId === requestId);
      if (prior) {
        if (prior.actorId !== actor || prior.digest !== command.digest) conflict();
        const entry = openEntry(prior, this.key);
        if ('policyId' in entry && !ctx.policies.has(entry.policyId)) deny();
      }
      return { ctx, prior };
    };
    let prepared: Awaited<ReturnType<InsuranceDelivery['prepare']>> | undefined;
    if (action === 'send') {
      const prior = await this.store.transaction(ws, lookup, tx => authorize(tx).prior);
      if (prior) return result(prior);
      prepared = await this.prepare(ws, actor, input.target);
      if (input.preview !== prepared.token) conflict();
    }
    return this.store.transaction(ws, { ...lookup, requestId }, tx => {
      const { ctx, prior } = authorize(tx);
      if (prior) return result(prior);
      if (
        setupRevision !== ctx.scope.revision ||
        tx.prior ||
        [...tx.records, ...tx.collections, ...tx.events, ...tx.commissions, ...tx.corrections, ...tx.transfers].some(r => r.requestId === requestId)
      )
        conflict();
      const box = new Outbox(tx, this.key);
      if (action === 'schedule') return result(box.append({ kind: 'schedule', days: input.days }, actor, command));
      if (action === 'file') {
        if (tx.collections.some(r => r.collectionId === requestId)) conflict();
        const policy = ctx.policies.get(input.policyId) ?? deny();
        if (
          !policy.cover ||
          policy.revision !== input.policyRevision ||
          ctx.register.cancelled.includes(policy.id) ||
          ctx.register.pendingCorrections.includes(policy.id)
        )
          conflict();
        if (!validOriginal(input.pdf)) throw new BrokerageError(400, 'Choose an insurer PDF up to 5 MB.');
        return result(box.append({ kind: 'file', policyId: policy.id, pdf: input.pdf }, actor, command));
      }
      const documents = catalog(tx, this.key, box, ctx.policies);
      if (action === 'access') {
        const { documentId, contactId, released } = input;
        const source = documents.get(documentId) ?? deny();
        if (released) recipient(tx, source, contactId);
        if (!!box.access(documentId, contactId, source.policy.id) === released) conflict();
        return result(box.append({ kind: 'access', policyId: source.policy.id, documentId, contactId, released }, actor, command));
      }
      const { target } = input;
      const current = box.current.get(dispatchKey(target));
      const last = current?.data.kind === 'dispatch' ? current.data : undefined;
      if (action === 'evidence' && target.channel !== 'manual') {
        if (
          !last ||
          last.state !== 'uncertain' ||
          !ctx.policies.has(last.policyId) ||
          Date.parse(input.deliveredAt) > Date.now() ||
          Date.parse(input.deliveredAt) <
            tx.outbox
              .filter(r => r.stream === current!.row.stream)
              .at(-1)!
              .createdAt.valueOf()
        )
          conflict();
        return result(
          box.append({ ...last, state: input.outcome, evidence: input.evidence, deliveredAt: input.deliveredAt, reason: undefined }, actor, command),
        );
      }
      const source = documents.get(target.documentId) ?? deny();
      if (last && !['blocked', 'failed'].includes(last.state)) conflict();
      const base = { kind: 'dispatch' as const, policyId: source.policy.id, number: source.doc.number, target };
      if (action === 'evidence') {
        recipient(tx, source, target.contactId);
        if (
          input.outcome !== 'sent' ||
          !box.access(target.documentId, target.contactId, source.policy.id) ||
          Date.parse(input.deliveredAt) > Date.now() ||
          Date.parse(input.deliveredAt) < Date.parse(source.doc.issuedAt)
        )
          conflict();
        return result(box.append({ ...base, state: 'sent', token: '', evidence: input.evidence, deliveredAt: input.deliveredAt }, actor, command));
      }
      if (!prepared || this.destination(tx, actor, target).fingerprint !== prepared.fingerprint) conflict();
      return result(box.append({ ...base, state: 'queued', token: input.preview }, actor, command));
    });
  }

  async tick(ws: string) {
    const work = await this.store.transaction(ws, lookup, tx => {
      if (!tx.head?.snapshotEnc || !['active', 'winding_down'].includes(tx.head.status)) return [];
      const box = new Outbox(tx, this.key);
      box.reminders(currentPolicies(tx, this.key), true);
      const queue = [];
      for (const { row, data } of box.current.values()) {
        if (data.kind !== 'dispatch') continue;
        if (data.state === 'sending' && Date.now() - row.createdAt.valueOf() > 300000)
          box.append({ ...data, state: 'uncertain', reason: 'Check provider evidence after interrupted dispatch.' }, row.actorId);
        if (data.state === 'queued') queue.push(row);
      }
      return queue.sort((a, b) => a.createdAt.valueOf() - b.createdAt.valueOf()).slice(0, 20);
    });
    for (const row of work) await this.process(ws, row);
    return work.length;
  }
  private async process(ws: string, row: OutboxRow) {
    const actor = row.actorId ?? deny();
    const data = openEntry(row, this.key);
    if (data.kind !== 'dispatch') return;
    const attempt = data;
    // The claim commits before rendering or provider I/O. A lost result can
    // only become uncertain, never another automatic send.
    const advance = (expected: number, patch: Partial<Attempt>) =>
      this.store.transaction(ws, lookup, tx => {
        const box = new Outbox(tx, this.key);
        if (box.current.get(row.stream)?.row.revision !== expected) return false;
        box.append({ ...attempt, ...patch }, actor);
        return true;
      });
    if (!(await advance(row.revision, { state: 'sending' }))) return;
    const finish = (patch: Partial<Attempt>) => advance(row.revision + 1, patch);
    let message;
    try {
      message = await this.prepare(ws, actor, attempt.target);
      if (message.token !== attempt.token) conflict();
    } catch {
      return finish({ state: 'blocked', reason: 'Recheck access, recipient, consent and template.' });
    }
    try {
      await this.pdf(message.source);
    } catch {
      return finish({ state: 'failed', reason: 'PDF unavailable. Retry after the renderer recovers.' });
    }
    const fingerprint = message.fingerprint;
    const authorize = () =>
      this.store
        .transaction(ws, lookup, tx => {
          const claim = tx.outbox.find(r => r.stream === row.stream);
          return claim?.revision === row.revision + 1 && this.destination(tx, actor, attempt.target).fingerprint === fingerprint;
        })
        .catch(() => false);
    try {
      const log = await message.send(authorize);
      if (['sent', 'delivered', 'read'].includes(log.status))
        return finish({ state: 'sent', logId: log.id, deliveredAt: log.sentAt ?? new Date().toISOString() });
      if (['failed', 'skipped', 'throttled'].includes(log.status))
        return finish({
          state: log.status === 'failed' ? 'failed' : 'blocked',
          logId: log.id,
          reason: 'Check provider settings, limits and recipient permissions.',
        });
      return finish({ state: 'uncertain', logId: log.id, reason: 'Verify the provider result before retrying.' });
    } catch {
      return finish({ state: 'uncertain', reason: 'Verify the provider result before retrying.' });
    }
  }
}

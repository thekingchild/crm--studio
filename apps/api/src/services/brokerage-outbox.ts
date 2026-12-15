import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { deliveryTarget, reminderDays, localDay, type InsurancePolicy, type ClientPolicyDocument } from '@crm-studio/shared';
import { decryptSecret, encryptSecret, sha256Hex } from '../lib/crypto.js';
import { BrokerageError } from './brokerage-error.js';
import { readRecord } from './brokerage-policies.js';
import { restrictions } from './brokerage-correction-data.js';
import { readCollection } from './brokerage-collection-data.js';
import { collectionHtml } from './brokerage-receipt-pdf.js';
import { debitHtml } from './brokerage-debit.js';
import type { BookTransaction, OutboxRow } from './brokerage-store.js';

const uuid = z.uuid();
const payload = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('schedule'), days: reminderDays }),
  z.strictObject({ kind: z.literal('reminder'), policyId: uuid, days: z.int().positive(), expiry: z.iso.date() }),
  z.strictObject({ kind: z.literal('file'), policyId: uuid, pdf: z.string().max(7000000).base64() }),
  z.strictObject({ kind: z.literal('access'), documentId: uuid, contactId: uuid, policyId: uuid, released: z.boolean() }),
  z.strictObject({
    kind: z.literal('dispatch'),
    policyId: uuid,
    number: z.string(),
    target: deliveryTarget,
    token: z.string(),
    state: z.enum(['queued', 'sending', 'uncertain', 'blocked', 'sent', 'failed']),
    reason: z.string().optional(),
    evidence: z.string().optional(),
    deliveredAt: z.iso.datetime({ offset: true }).optional(),
    logId: z.string().optional(),
  }),
]);
type Entry = z.infer<typeof payload>;
export type Attempt = Extract<Entry, { kind: 'dispatch' }>;
export const streamFor = (entry: Entry) => {
  switch (entry.kind) {
    case 'schedule':
      return 'schedule';
    case 'file':
      return 'file:' + entry.policyId;
    case 'reminder':
      return ['reminder', entry.policyId, entry.expiry, entry.days].join(':');
    case 'access':
      return ['access', entry.documentId, entry.contactId].join(':');
    case 'dispatch':
      return ['dispatch', entry.target.documentId, entry.target.contactId, entry.target.channel].join(':');
  }
};
export function conflict(message = 'Refresh and check the current document, consent and delivery history.'): never {
  throw new BrokerageError(409, message);
}
export function deny(): never {
  throw new BrokerageError(403, 'Document access unavailable.');
}
export function validOriginal(pdf: string) {
  const bytes = Buffer.from(pdf, 'base64');
  return bytes.length <= 5 * 1024 * 1024 && bytes.subarray(0, 5).toString() === '%PDF-' && bytes.subarray(-1024).includes('%%EOF');
}
export function openEntry(row: OutboxRow, key: string) {
  if (!row.snapshotEnc) conflict('Protected delivery history is required.');
  const data = payload.parse(JSON.parse(decryptSecret(row.snapshotEnc, key)));
  if (row.stream !== streamFor(data) || (data.kind === 'file' && !validOriginal(data.pdf))) conflict();
  return data;
}
const archiveRow = z.strictObject({
  workspaceId: uuid,
  stream: z.string().min(1),
  revision: z.int().positive(),
  actorId: uuid.nullable(),
  requestId: uuid,
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  snapshotEnc: z.string().nullable(),
  createdAt: z.date(),
});
export function restoreOutbox(source: string, rows: unknown[], key: string, policies: Set<string>) {
  const revisions = new Map<string, number>(),
    seen = new Set<string>();
  const parsed = rows.map(r => archiveRow.parse(r));
  for (const row of [...parsed].sort((a, b) => a.revision - b.revision)) {
    if (row.workspaceId !== source || seen.has(row.requestId) || row.revision !== (revisions.get(row.stream) ?? 0) + 1) conflict();
    revisions.set(row.stream, row.revision);
    seen.add(row.requestId);
    if (row.snapshotEnc) {
      const entry = openEntry(row, key);
      if ('policyId' in entry && !policies.has(entry.policyId)) conflict();
    }
  }
  // A restored snapshot may predate a revocation or provider acceptance.
  // Keep the original history and append a mandatory review boundary.
  for (const row of parsed.slice()) {
    if (!row.snapshotEnc || row.revision !== revisions.get(row.stream)) continue;
    const data = openEntry(row, key);
    if (data.kind === 'access' && data.released) parsed.push(entryRow(source, row.revision + 1, { ...data, released: false }, key, null));
    if (data.kind === 'dispatch' && ['queued', 'sending'].includes(data.state))
      parsed.push(entryRow(source, row.revision + 1, { ...data, state: 'uncertain', reason: 'Check provider history after restore.' }, key, null));
  }
  return parsed;
}

type Command = { requestId: string; revision: number; digest: string };
function entryRow(workspaceId: string, revision: number, entry: Entry, key: string, actorId: string | null, command?: Command): OutboxRow {
  const raw = JSON.stringify(payload.parse(entry));
  return {
    workspaceId,
    stream: streamFor(entry),
    revision,
    actorId,
    requestId: command?.requestId ?? randomUUID(),
    digest: command?.digest ?? sha256Hex(raw),
    snapshotEnc: encryptSecret(raw, key),
    createdAt: new Date(),
  };
}

export class Outbox {
  readonly current = new Map<string, { row: OutboxRow; data: Exclude<Entry, { kind: 'file' }> | { kind: 'file'; policyId: string } }>();
  constructor(
    private tx: BookTransaction,
    private key: string,
  ) {
    for (const row of tx.outbox) {
      if (this.current.has(row.stream)) continue;
      const data = row.stream.startsWith('file:') ? { kind: 'file' as const, policyId: row.stream.slice(5) } : openEntry(row, key);
      this.current.set(row.stream, { row, data });
    }
  }
  append(entry: Entry, actorId: string | null, command?: Command) {
    const stream = streamFor(entry);
    const revision = this.current.get(stream)?.row.revision ?? 0;
    if (command && command.revision !== revision) conflict();
    const row = entryRow(this.tx.head!.workspaceId, revision + 1, entry, this.key, actorId, command);
    (this.tx.enqueue ??= []).push(row);
    this.current.set(stream, { row, data: entry });
    return row;
  }
  access(documentId: string, contactId: string, policyId: string) {
    const value = this.current.get('access:' + documentId + ':' + contactId);
    return value?.data.kind === 'access' && value.data.policyId === policyId && value.data.released ? value.row.revision : 0;
  }
  schedule() {
    const item = this.current.get('schedule');
    return { revision: item?.row.revision ?? 0, days: item?.data.kind === 'schedule' ? item.data.days : [30, 60, 90] };
  }
  reminders(policies: Map<string, InsurancePolicy>, write = false) {
    if (this.tx.head?.status !== 'active') return [];
    const today = Date.parse(localDay(new Date(), this.tx.directory.timezone));
    const days = [...this.schedule().days].sort((a, b) => a - b);
    const replaced = new Set([...policies.values()].map(p => p.renewedFrom));
    const alerts = [];
    for (const p of available(this.tx, policies)) {
      if (!p.notes.length || replaced.has(p.id)) continue;
      const remaining = (Date.parse(p.expiry) - today) / 86400000;
      const threshold = days.find(d => remaining <= d);
      if (!threshold || remaining < 0) continue;
      const entry = { kind: 'reminder' as const, policyId: p.id, expiry: p.expiry, days: threshold };
      if (!this.current.has(streamFor(entry))) {
        if (!write) continue;
        this.append(entry, null);
      }
      alerts.push({ policyId: p.id, days: threshold, remaining });
    }
    return alerts.sort((a, b) => a.remaining - b.remaining);
  }
}

export function currentPolicies(tx: BookTransaction, key: string, customerId?: string) {
  const policies = new Map<string, InsurancePolicy>();
  for (const r of tx.records) {
    if (r.kind !== 'policy' || policies.has(r.entityId) || (customerId && r.customerId !== customerId)) continue;
    const data = readRecord(r, key);
    if (data.kind === 'policy') policies.set(r.entityId, data.policy);
  }
  return policies;
}
function available(tx: BookTransaction, policies: Map<string, InsurancePolicy>) {
  const { cancelled, pendingCorrections } = restrictions(tx, policies);
  const excluded = new Set([...cancelled, ...pendingCorrections]);
  const active = new Set(tx.clients?.customers.filter(c => c.status === 'active').map(c => c.id));
  return [...policies.values()].filter(p => active.has(p.customerId) && !excluded.has(p.id));
}
export type Source = { policy: InsurancePolicy; doc: ClientPolicyDocument; content: () => { html: string } | { bytes: Uint8Array } };
export function catalog(tx: BookTransaction, key: string, box: Outbox, policies: Map<string, InsurancePolicy>) {
  const docs = new Map<string, Source>();
  const reversed = new Set(tx.events.filter(e => e.kind === 'reversal').map(e => e.originId));
  const pending = new Set(tx.pending.filter(d => !reversed.has(d.eventId) && d.version === 1).map(d => d.documentId));
  for (const policy of available(tx, policies)) {
    const note = policy.notes.at(-1);
    const issued = note && tx.records.find(r => r.entityId === policy.id && r.number === note.number);
    if (issued && note)
      docs.set(issued.requestId, {
        policy,
        doc: { id: issued.requestId, kind: 'debit', number: note.number, issuedAt: note.issuedAt },
        content: () => {
          const data = readRecord(issued, key);
          if (data.kind !== 'policy' || !data.debit) deny();
          return { html: debitHtml(data.policy, data.debit, data.debit) };
        },
      });
    for (const row of tx.collections) {
      if (row.policyId !== policy.id || !row.receipt || !pending.has(row.collectionId)) continue;
      const data = readCollection(row, key);
      if (!data.document || data.document.receipt !== row.receipt) conflict();
      docs.set(row.collectionId, {
        policy,
        doc: { id: row.collectionId, kind: 'receipt', number: row.receipt, issuedAt: data.document.issuedAt },
        content: () => ({ html: collectionHtml(data, 'receipt') }),
      });
    }
    const file = box.current.get('file:' + policy.id);
    if (policy.cover && file?.data.kind === 'file') {
      docs.set(file.row.requestId, {
        policy,
        doc: { id: file.row.requestId, kind: policy.cover.kind, number: policy.policyNumber ?? policy.reference, issuedAt: policy.cover.issuedAt },
        content: () => {
          const data = openEntry(file.row, key);
          if (data.kind !== 'file' || data.policyId !== policy.id) deny();
          return { bytes: Buffer.from(data.pdf, 'base64') };
        },
      });
    }
  }
  return docs;
}

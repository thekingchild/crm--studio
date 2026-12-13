import { createHmac, randomUUID } from 'node:crypto';
import type { CredentialRotationInput, RotationField, RotationTarget } from '@crm-studio/shared';
import { decryptSecret, encryptSecret, sha256Hex } from '../lib/crypto.js';
import { column, describe, probeCredential } from './credential-probes.js';
import type { Connection, CredentialStore, RotationRecord } from './credential-store.js';

export class RotationError extends Error {
  constructor(
    readonly status: 400 | 409 | 502,
    message: string,
  ) {
    super(message);
  }
}
function stale(): never {
  throw new RotationError(409, 'This connection or test changed. Reload connections and try again.');
}
function invalid(): never {
  throw new RotationError(400, 'Check the replacement fields. Use a new credential for the selected connection.');
}
const lifetime = 600000;
type Patch = Record<string, string>;
type Snapshot = { connection: Connection; record?: RotationRecord };
type Fallback = { fields: RotationField[]; patch: Patch };

export class CredentialRotation {
  constructor(
    private store: CredentialStore,
    private key: string,
  ) {}
  private sign(parts: unknown[]) {
    return createHmac('sha256', this.key)
      .update(JSON.stringify(['credentials-v1', ...parts]))
      .digest('hex');
  }
  // Exclude incidental counters such as API last-use and webhook delivery statistics.
  private fingerprint(ws: string, c: Connection) {
    const names = [
      'provider',
      'mode',
      'transportMode',
      'publicKey',
      'ownerConfirmed',
      'authMailApproved',
      'smtpHost',
      'smtpPort',
      'smtpSecure',
      'smtpUser',
      'sesRegion',
      'fromEmail',
      'imapHost',
      'imapPort',
      'imapUser',
      'imapSecure',
      'imapFolder',
      'inboundAddress',
      'url',
      'phoneNumberId',
      'apiVersion',
      'wabaId',
      'clientId',
      'siteKey',
      'scopes',
      'expiresAt',
      'revokedAt',
      'enabled',
      'isActive',
    ];
    const fields = describe(c)?.fields ?? [];
    return this.sign([ws, c.kind, c.id, ...names.map(name => c.row[name]), ...fields.map(field => [field, c.row[column(c, field)]])]);
  }
  private target(ws: string, { connection: c, record }: Snapshot): RotationTarget | undefined {
    const description = describe(c);
    if (!description) return;
    const fingerprint = this.fingerprint(ws, c);
    const state = !record
      ? 'active'
      : record.fingerprint !== fingerprint
        ? 'changed'
        : record.test && Date.now() - record.test.at >= lifetime
          ? 'expired'
          : record.state;
    return { ...description, kind: c.kind, target: c.kind + ':' + c.id, version: this.sign([fingerprint, record?.revision]), state };
  }
  async list(ws: string) {
    return (await this.store.list(ws)).flatMap(s => this.target(ws, s) ?? []).sort((a, b) => a.label.localeCompare(b.label));
  }
  private draft(c: Connection, allowed: RotationField[], values: Partial<Record<RotationField, string>>) {
    const fields = (Object.keys(values) as RotationField[]).sort();
    if (!fields.length || fields.some(field => !allowed.includes(field))) invalid();
    if (fields.includes('sesSecretAccessKey') !== fields.includes('sesAccessKeyId')) invalid();
    const patch: Patch = {};
    for (const field of fields) {
      const raw = values[field]!;
      if (!raw.trim()) invalid();
      const name = column(c, field);
      if (c.kind === 'api_key') {
        if (!/^crm_live_[A-Za-z0-9_-]{32}$/.test(raw) || new Set(raw.slice(9)).size < 12) invalid();
        patch.keyHash = sha256Hex(raw);
        patch.keyPrefix = raw.slice(0, 16);
        if (patch.keyHash === c.row.keyHash) invalid();
      } else {
        if (field === 'signingSecret') {
          if (raw.length < 32) invalid();
          patch.secretPreview = raw.slice(0, 6) + '…' + raw.slice(-4);
        }
        const encrypted = name.endsWith('Enc');
        if ((encrypted ? decryptSecret(String(c.row[name]), this.key) : c.row[name]) === raw) invalid();
        patch[name] = encrypted ? encryptSecret(raw, this.key) : raw;
      }
    }
    return { patch, fields };
  }
  async run(ws: string, user: string, input: CredentialRotationInput) {
    const { target, action, version } = input;
    const validate = (snapshot: Snapshot) => {
      const item = this.target(ws, snapshot);
      if (!item || item.target !== target || item.version !== version) stale();
      if (action === 'activate' && item.state !== 'tested') stale();
      return item;
    };
    const snapshot = (await this.store.list(ws)).find(({ connection: c }) => c.kind + ':' + c.id === target);
    if (!snapshot) stale();
    const item = validate(snapshot);
    const { connection: c, record } = snapshot;
    const update = async (delta: { patch?: Patch; record?: RotationRecord }) => {
      const found = await this.store.update(ws, target, current => {
        validate(current);
        return delta;
      });
      if (!found) stale();
    };
    if (action === 'cancel') {
      if (!['tested', 'expired', 'changed'].includes(item.state)) stale();
      await update({});
      return {};
    }
    if (item.state === 'changed') stale();
    const probe = async (candidate: Connection, fields: RotationField[]) => {
      try {
        await probeCredential(candidate, fields, this.key);
      } catch {
        throw new RotationError(502, 'Verification failed. The saved credential is unchanged. Check provider access and try again.');
      }
    };
    let next: Fallback;
    if ('values' in input) {
      if (record?.fallbackEnc || (input.action === 'test' && record?.test)) stale();
      const draft = this.draft(c, item.fields, input.values);
      if (draft.patch.keyHash && (await this.store.keyInUse(draft.patch.keyHash))) invalid();
      const proof = (ticket: string) => this.sign([ws, user, target, ticket, this.fingerprint(ws, c), draft.fields.map(field => [field, input.values[field]])]);
      if (input.action === 'test') {
        const ticket = randomUUID();
        await probe({ ...c, row: { ...c.row, ...draft.patch } }, draft.fields);
        const tested: RotationRecord = {
          revision: randomUUID(),
          fingerprint: this.fingerprint(ws, c),
          state: 'tested',
          test: { at: Date.now(), proof: proof(ticket) },
        };
        await update({ record: tested });
        return { ticket, version: this.target(ws, { connection: c, record: tested })!.version };
      }
      if (item.state !== 'tested' || !record?.test || record.test.at > Date.now() || record.test.proof !== proof(input.ticket)) stale();
      next = draft;
    } else {
      if (!record?.fallbackEnc) stale();
      next = JSON.parse(decryptSecret(record.fallbackEnc, this.key)) as Fallback;
      if (action === 'retire') {
        await probe(c, next.fields);
        await update({ record: { revision: randomUUID(), fingerprint: record.fingerprint, state: 'retired' } });
        return {};
      }
      await probe({ ...c, row: { ...c.row, ...next.patch } }, next.fields);
    }
    const previous = Object.fromEntries(Object.keys(next.patch).map(name => [name, c.row[name]]));
    const fallbackEnc = encryptSecret(JSON.stringify({ fields: next.fields, patch: previous }), this.key);
    const fingerprint = this.fingerprint(ws, { ...c, row: { ...c.row, ...next.patch } });
    await update({
      patch: next.patch,
      record: { revision: randomUUID(), fingerprint, fallbackEnc, state: record?.state === 'cutover' ? 'rolled_back' : 'cutover' },
    });
    return {};
  }
}

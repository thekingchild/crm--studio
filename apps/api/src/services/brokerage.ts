import {
  bookSelectionSchema,
  brokerageCommandSchema,
  brokerageMissing,
  brokerageSample,
  brokerageSnapshotSchema,
  eligibleBrokeragePermissions,
  formatMoney,
  localDay,
  newBrokerageDraft,
  type AuthUserSummary,
  type BrokerageAccess,
  type BrokerageCommand,
  type BrokeragePermission,
  type BrokerageSetup,
  type BrokerageSnapshot,
  type BrokerageState,
} from '@crm-studio/shared';
import { decryptSecret, encryptSecret, sha256Hex } from '../lib/crypto.js';
import { escapeHtmlText } from '../lib/sanitize.js';
import type { BrokerageStore, Directory, Revision, Staff } from './brokerage-store.js';
import type { PdfRendererFn } from './pdf-service.js';
import { BrokerageError } from './brokerage-error.js';
import { previewBooks, provision, checkBooks } from './brokerage-books.js';
export { BrokerageError };
function deny(): never {
  throw new BrokerageError(403, 'Brokerage access is not available.');
}
function conflict(): never {
  throw new BrokerageError(409, 'Setup has changed. Reload before continuing.');
}
const empty = (): BrokerageSnapshot => ({ draft: newBrokerageDraft(), grants: [] });

export function readSnapshot(row: Revision | undefined, key: string): BrokerageSnapshot {
  if (!row?.snapshotEnc) return empty();
  return brokerageSnapshotSchema.parse(JSON.parse(decryptSecret(row.snapshotEnc, key)));
}

type Identity = Pick<Staff, 'id' | 'roleId' | 'roleKey' | 'eligible'>;
export function brokerageAccess(actor: Identity, row: Pick<Revision, 'revision' | 'status'> | undefined, snapshot: BrokerageSnapshot): BrokerageAccess {
  const status = row?.status ?? 'off';
  const owner = actor.roleKey === 'owner';
  const granted = snapshot.grants.find(g => g.userId === actor.id && g.roleId === actor.roleId)?.permissions ?? [];
  const permissions = new Set<BrokeragePermission>(granted);
  if (owner) for (const p of ['manage', 'preview', 'audit'] as const) permissions.add(p);
  const effective = [...permissions].filter(p => {
    if (!actor.eligible.includes(p)) return false;
    if (status === 'off') return owner && ['manage', 'audit'].includes(p);
    if (status === 'setup') return ['manage', 'preview', 'audit'].includes(p);
    if (status === 'archived') return ['read', 'audit', 'export'].includes(p);
    if (status === 'winding_down' && (p === 'place' || p === 'renew')) return false;
    return status === 'active' || status === 'winding_down';
  });
  if (!owner && !effective.length) return { status: 'off', revision: 0, permissions: [] };
  return { status, revision: row?.revision ?? 0, permissions: effective };
}

export function requireBrokerageAction(scope: BrokerageAccess, permission: BrokeragePermission, actorId: string, requesterId?: string) {
  if (!scope.permissions.includes(permission)) deny();
  if (permission === 'approve' && (!requesterId || requesterId === actorId)) deny();
}

export function currentGrants(grants: BrokerageSnapshot['grants'], directory: Directory) {
  return grants.flatMap(g => {
    const staff = directory.members.find(m => m.id === g.userId && m.roleId === g.roleId);
    const permissions = g.permissions.filter(p => staff?.eligible.includes(p));
    return permissions.length ? [{ ...g, permissions }] : [];
  });
}

function validate(snapshot: BrokerageSnapshot, directory: Directory) {
  const { draft, grants } = snapshot;
  if (JSON.stringify(currentGrants(grants, directory)) !== JSON.stringify(grants))
    throw new BrokerageError(400, 'Select active staff with their current workspace role.');
  if (draft.officeAccountId && !directory.accounts.some(a => a.id === draft.officeAccountId))
    throw new BrokerageError(400, 'Select an eligible NGN office bank in this workspace.');
  if (
    draft.clientBank.last4.length === 4 &&
    draft.clientBank.last4 === draft.officeBank.last4 &&
    draft.clientBank.name &&
    draft.clientBank.name.toLowerCase() === draft.officeBank.name.toLowerCase()
  )
    throw new BrokerageError(400, 'Client and office bank details must be distinct.');
  if (brokerageSample(draft).payable < 0) throw new BrokerageError(400, 'The example deduction exceeds the premium.');
}

function nextState(current: BrokerageState, action: BrokerageCommand['action']): BrokerageState {
  switch (action) {
    case 'start':
      if (current === 'off') return 'setup';
      break;
    case 'cancel':
      if (current === 'setup') return 'off';
      break;
    case 'provision':
    case 'instructions':
    case 'verifyBank':
    case 'save':
      if (current === 'setup') return 'setup';
      break;
    case 'activate':
      if (current === 'setup')
        throw new BrokerageError(409, 'Live activation is blocked. Reconcile both books and obtain dated approval of posting and timing rules.');
      break;
    case 'suspend':
      if (current === 'active') return 'winding_down';
      break;
    case 'archive':
      if (current === 'winding_down') throw new BrokerageError(409, 'Reconcile open obligations and exceptions before archiving.');
      break;
    case 'reopen':
      if (current === 'archived') return 'setup';
      break;
  }
  return conflict();
}

type PreviewJob = { workspaceId: string; userId: string; revision: number };
export class BrokerageService {
  constructor(
    private store: BrokerageStore,
    private key: string,
    private render: PdfRendererFn,
  ) {}

  async summary(user: AuthUserSummary): Promise<BrokerageAccess> {
    const [row] = await this.store.read(user.workspaceId, 1);
    const { role } = user;
    return brokerageAccess(
      { id: user.id, roleId: role.id, roleKey: role.key, eligible: eligibleBrokeragePermissions(role.key, role.permissions) },
      row,
      readSnapshot(row, this.key),
    );
  }

  async setup(ws: string, actorId: string): Promise<BrokerageSetup> {
    const rows = await this.store.read(ws, 50);
    const head = rows[0];
    const directory = await this.store.directory(ws);
    const actor = directory.members.find(m => m.id === actorId) ?? deny();
    const snapshot = readSnapshot(head, this.key);
    const scope = brokerageAccess(actor, head, snapshot);
    const owner = actor.roleKey === 'owner';
    if (!scope.permissions.length) deny();
    const result: BrokerageSetup = { ...scope };
    if (scope.permissions.includes('audit'))
      result.history = rows.map(row => {
        const { revision, action, actorId, status, fields } = row;
        const { grants, reason } = owner ? readSnapshot(row, this.key) : empty();
        return {
          revision,
          action,
          actorId,
          status,
          fields,
          at: row.createdAt.toISOString(),
          ...(owner ? { reason, grants: fields.includes('grants') ? grants : undefined } : {}),
        };
      });
    if (scope.status === 'setup') {
      if (scope.permissions.includes('preview') || scope.permissions.includes('manage')) result.sample = brokerageSample(snapshot.draft);
      if (scope.permissions.includes('manage')) {
        result.draft = snapshot.draft;
        result.accounts = directory.accounts;
        const current = currentGrants(snapshot.grants, directory);
        result.missing = brokerageMissing(snapshot.draft, current, directory.currency, localDay(new Date(), directory.timezone));
        if (JSON.stringify(current) !== JSON.stringify(snapshot.grants)) result.missing.push('stale');
        if (snapshot.draft.officeAccountId && !directory.accounts.some(a => a.id === snapshot.draft.officeAccountId)) result.missing.push('ledger');
        const book = await this.store.book(ws);
        if (book) {
          if (owner)
            result.books = {
              clientBankId: book.clientBankId,
              controls: book.controls,
              clientVerified: !!snapshot.verification?.client,
              instructionsReady: !!snapshot.instructions,
              officeVerified: !!snapshot.verification?.office,
            };
          if (!snapshot.instructions) result.missing.push('instructions');
          if (!snapshot.verification?.client || !snapshot.verification?.office) result.missing.push('verification');
        } else result.missing.push('books');
        if (owner) {
          result.members = directory.members.map(({ id, name, roleId, role, eligible }) => ({ id, name, roleId, role, eligible }));
          result.grants = current;
        }
      }
    }
    return result;
  }

  preview(ws: string, actorId: string, raw: unknown) {
    const numbers = bookSelectionSchema.safeParse(raw);
    if (!numbers.success) throw new BrokerageError(400, 'Check the four control account numbers.');
    return this.store.transaction(ws, {}, tx => {
      if (!tx.directory.members.some(m => m.id === actorId && m.roleKey === 'owner')) deny();
      if (tx.head?.status !== 'setup' || tx.book) conflict();
      return previewBooks(tx, readSnapshot(tx.head, this.key).draft, numbers.data);
    });
  }

  async command(ws: string, actorId: string, raw: unknown) {
    const parsed = brokerageCommandSchema.safeParse(raw);
    if (!parsed.success) throw new BrokerageError(400, 'Invalid setup fields, rates, prefixes or staff permissions.');
    const input = parsed.data;
    const digest = sha256Hex(JSON.stringify(input));
    const row = await this.store.transaction(ws, { requestId: input.requestId }, tx => {
      const { head, prior, directory } = tx;
      const actor = directory.members.find(m => m.id === actorId) ?? deny();
      const current = readSnapshot(head, this.key);
      const scope = brokerageAccess(actor, head, current);
      if (actor.roleKey !== 'owner') {
        requireBrokerageAction(scope, 'manage', actorId);
        if (input.action !== 'save' || input.grants !== undefined) deny();
      }
      if (prior) {
        if (prior.actorId !== actorId || prior.digest !== digest) conflict();
        return prior;
      }
      if (
        scope.revision !== input.revision ||
        tx.corrections.some(r => r.requestId === input.requestId) ||
        tx.transfers.some(r => r.requestId === input.requestId) ||
        tx.commissions.some(r => r.requestId === input.requestId) ||
        tx.collections.some(r => r.requestId === input.requestId) ||
        tx.records.some(r => r.requestId === input.requestId) ||
        tx.events.some(e => e.requestId === input.requestId)
      )
        conflict();
      const status = nextState(scope.status, input.action);
      let next = empty();
      if (input.action === 'save') {
        next = { ...current, draft: input.draft, grants: input.grants ?? current.grants };
        if (tx.book) checkBooks(tx, next);
        validate(next, directory);
      }
      if (input.action === 'cancel') {
        if (tx.events.length) throw new BrokerageError(409, 'Posted client money cannot be discarded.');
        tx.book = undefined;
      }
      if (input.action === 'provision') {
        provision(tx, current.draft, input.numbers, input.token);
        next = { ...current, verification: {} };
      }
      if (input.action === 'verifyBank') {
        checkBooks(tx, current);
        const refs = Object.values(current.verification ?? {});
        if (current.verification?.[input.bank] || refs.some(ref => ref.toLowerCase() === input.evidence.toLowerCase()))
          throw new BrokerageError(409, 'Record separate evidence for each unverified account.');
        next = { ...current, verification: { ...current.verification, [input.bank]: input.evidence } };
      }
      if (input.action === 'instructions') {
        checkBooks(tx, current);
        if (!current.verification?.client || !input.instructions.accountNumber.endsWith(current.draft.clientBank.last4))
          throw new BrokerageError(409, 'Match the verified Client Bank account ending.');
        next = { ...current, instructions: input.instructions };
      }
      if (input.action === 'suspend') next = current;
      if (input.action === 'reopen') next = { ...current, reason: input.reason };
      const fields = Object.keys(next.draft).filter(field => {
        const k = field as keyof typeof next.draft;
        return JSON.stringify(next.draft[k]) !== JSON.stringify(current.draft[k]);
      });
      if (JSON.stringify(next.grants) !== JSON.stringify(current.grants)) fields.push('grants');
      if (input.action === 'instructions') fields.push('clientBank');
      if (input.action === 'verifyBank') fields.push(input.bank + 'Bank');
      tx.append = {
        workspaceId: ws,
        actorId,
        action: input.action,
        status,
        requestId: input.requestId,
        revision: scope.revision + 1,
        digest,
        fields,
        snapshotEnc: status === 'off' ? null : encryptSecret(JSON.stringify(next), this.key),
        createdAt: new Date(),
      };
      return tx.append;
    });
    return { revision: row.revision, status: row.status };
  }

  private async authorizePreview(job: PreviewJob) {
    const { workspaceId, userId, revision } = job;
    const context = await this.setup(workspaceId, userId);
    requireBrokerageAction(context, 'preview', userId);
    if (context.status !== 'setup' || !context.sample || revision !== context.revision) conflict();
    return context.sample;
  }

  // Only a synthetic document. Never enqueue a delivery or use a public PDF cache.
  async renderPreview(job: PreviewJob) {
    const sample = await this.authorizePreview(job);
    const html = `<html><head><meta charset="utf-8"></head><body>
      <h1>Synthetic preview · Not valid for payment</h1><h2>Sample debit note · P-001</h2>
      <p>INS01 Design Studio · Example Insurer</p><p>Premium ${escapeHtmlText(formatMoney(sample.premium, 'NGN'))}</p>
      <p>No cover or receipt confirmed. No bank instructions.</p></body></html>`;
    const bytes = await this.render({ html, paperWidth: '8.27', paperHeight: '11.69' });
    await this.authorizePreview(job);
    return bytes;
  }
}

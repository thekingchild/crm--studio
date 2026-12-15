import type { StatementImport, StatementReview } from '@crm-studio/shared';
import { encryptSecret } from '../lib/crypto.js';
import { AccountingError, assertOpen } from './accounting-service.js';
import type { StatementRecord } from './accounting-store.js';
import { checkOverlap, importStatement, previewStatement, reviewStatement } from './bank-statements.js';
import { BrokerageError, requireBrokerageAction } from './brokerage.js';
import { policyContext } from './brokerage-policies.js';
import type { BookTransaction, BrokerageStore } from './brokerage-store.js';
import { readCollection } from './brokerage-collection-data.js';
import { readTransfer } from './brokerage-transfer-data.js';
import { readCorrection } from './brokerage-correction-data.js';
import { clientReview } from './brokerage-review.js';
import { clientMovements, openBatch, matchRows, matchedIds } from './brokerage-statement-data.js';

function access(tx: BookTransaction, actorId: string, key: string) {
  const ctx = policyContext(tx, actorId, key);
  requireBrokerageAction(ctx.scope, 'read', actorId);
  requireBrokerageAction(ctx.scope, 'reconcile', actorId);
  const allocated = new Set(tx.events.filter(e => e.kind === 'allocation').map(e => e.originId));
  // A bank file cannot be redacted to the assigned rows without invalidating
  // its opening, closing and grouped payments.
  if (
    !tx.book ||
    !['active', 'winding_down'].includes(ctx.scope.status) ||
    (tx.directory.members.find(m => m.id === actorId)?.roleKey !== 'owner' &&
      tx.events.some(e => (e.policyId ? !ctx.policies.has(e.policyId) : !allocated.has(e.id))))
  )
    throw new BrokerageError(403, 'Reconciliation requires access to the complete client register.');
  return { ctx, book: tx.book };
}

export class ClientStatementService {
  constructor(
    private store: BrokerageStore,
    private key: string,
  ) {}
  private run<T>(ws: string, actor: string, fn: (tx: BookTransaction, scope: ReturnType<typeof access>, statements: Map<string, StatementRecord>) => T) {
    return this.store.transaction(ws, { register: true, reconciliation: true }, tx => {
      const scope = access(tx, actor, this.key);
      const statements = new Map(tx.batches.map(b => [b.id, openBatch(b, this.key)]));
      return fn(tx, scope, statements);
    });
  }
  async canRead(ws: string, actor: string) {
    try {
      return await this.store.transaction(ws, { register: true }, tx => {
        access(tx, actor, this.key);
        return true;
      });
    } catch (error) {
      if (error instanceof BrokerageError) return false;
      throw error;
    }
  }
  list(ws: string, actor: string, page: number) {
    return this.run(ws, actor, (_tx, _scope, statements) =>
      [...statements.values()]
        .sort((a, b) => b.from.localeCompare(a.from) || a.id.localeCompare(b.id))
        .slice((page - 1) * 50, page * 50)
        .map(({ workspaceId: _ws, lines: _lines, history: _history, ...summary }) => summary),
    );
  }
  async preview(ws: string, actor: string, input: StatementImport) {
    const preview = await previewStatement(input);
    return this.run(ws, actor, (_tx, { book }, statements) => {
      if (input.accountId !== book.clientBankId || input.currency !== 'NGN') throw new AccountingError(400, 'Select the Client Bank and NGN.');
      return checkOverlap({ statements }, input, preview);
    });
  }
  async commit(ws: string, actor: string, input: StatementImport & { fingerprint: string }) {
    const preview = await previewStatement(input);
    return this.run(ws, actor, (tx, { book }, statements) => {
      if (input.accountId !== book.clientBankId || input.currency !== 'NGN') throw new AccountingError(400, 'Select the Client Bank and NGN.');
      const s = importStatement({ statements }, ws, actor, input, preview);
      if (!statements.has(s.id)) {
        assertOpen(tx.ledger, s.from);
        tx.batchWrite = { workspaceId: ws, id: s.id, fingerprint: s.fingerprint, matched: [], snapshotEnc: encryptSecret(JSON.stringify(s), this.key) };
      }
      return s;
    });
  }
  detail(ws: string, actor: string, id: string, change?: StatementReview) {
    return this.run(ws, actor, (tx, _scope, statements) => {
      const record = statements.get(id);
      if (!record) throw new AccountingError(404, 'Client statement not found.');
      const rows = clientMovements(tx.events);
      // Only the authorised matcher receives bank references. Close snapshots
      // retain event IDs and amounts without copying private bank evidence.
      const references = new Map<string, string>();
      for (const c of tx.collections) if (c.eventId && c.snapshotEnc) references.set(c.eventId, readCollection(c, this.key).bank.reference);
      for (const t of tx.transfers)
        if (t.action === 'confirm' && t.snapshotEnc) {
          const info = readTransfer(t, this.key);
          if (info.action === 'confirm') references.set(t.transferId, info.bank.reference);
        }
      for (const c of tx.corrections)
        if (c.eventIds.length && c.snapshotEnc) {
          const info = readCorrection(c, this.key);
          if ('bank' in info) references.set(c.eventIds[0]!, info.bank.reference);
        }
      const ids = new Map(tx.events.map(e => [e.id, e.settlement?.transferId ?? e.id]));
      for (const row of rows) row.voucher = references.get(ids.get(row.id)!) ?? row.id;
      const before = matchRows(record, rows);
      if (!change) return before;
      assertOpen(tx.ledger, record.from);
      const next = reviewStatement(record, before, actor, change);
      const result = matchRows(next, rows);
      tx.batchWrite = {
        workspaceId: ws,
        id,
        fingerprint: next.fingerprint,
        matched: matchedIds(result),
        snapshotEnc: encryptSecret(JSON.stringify(next), this.key),
      };
      return result;
    });
  }
  report(ws: string, actor: string, through: string) {
    return this.run(ws, actor, (tx, { ctx, book }, statements) => {
      const after = tx.ledger.settings?.closedThrough ?? null;
      const start = after && after < through ? after : null;
      const { snapshot, insurers } = clientReview({ ...tx, book, statements: [...statements.values()] }, through, start, this.key);
      const bank = ctx.snapshot.draft.clientBank;
      return {
        ...snapshot,
        through,
        after: start,
        bank: { id: book.clientBankId, name: bank.name + ' ••••' + bank.last4 },
        officeAccountId: book.officeAccountId,
        owners: tx.directory.members.map(({ id, name }) => ({ id, name })),
        insurers: insurers.map(i => ({ ...i, name: ctx.insurers.get(i.id)?.name ?? i.id })),
      };
    });
  }
}

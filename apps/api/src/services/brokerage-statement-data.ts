import { isDeepStrictEqual } from 'node:util';
import { planningSum, type Reconciliation } from '@crm-studio/shared';
import { decryptSecret } from '../lib/crypto.js';
import { BrokerageError } from './brokerage-error.js';
import { effectiveEvents } from './brokerage-posting.js';
import { reconcileRows } from './bank-statements.js';
import type { StatementRecord } from './accounting-store.js';
import type { ClientBatch, ClientEvent } from './brokerage-store.js';

export type Movement = Parameters<typeof reconcileRows>[1]['rows'][number];

// A verified deposit is one cash movement even if part remains unapplied.
// Allocating a prior deposit changes liabilities only. Bookkeeping reversals
// cancel a mistaken source without fabricating a second bank transaction.
export function clientMovements(events: ClientEvent[]): Movement[] {
  return effectiveEvents(events)
    .flatMap(e =>
      e.lines
        .filter(l => l.account === 'clientBank')
        .map(l => ({
          id: e.id,
          postingDate: e.postingDate,
          voucher: e.id,
          memo: e.kind,
          debitMinor: l.debitMinor,
          creditMinor: l.creditMinor,
        })),
    )
    .sort((a, b) => a.postingDate.localeCompare(b.postingDate) || a.id.localeCompare(b.id));
}

export function matchRows(s: StatementRecord, rows: Movement[]) {
  let openingMinor = 0,
    closingMinor = 0;
  const period: Movement[] = [];
  for (const r of rows) {
    if (r.postingDate > s.to) continue;
    const delta = r.debitMinor - r.creditMinor;
    closingMinor = planningSum(closingMinor, delta);
    if (r.postingDate < s.from) openingMinor = planningSum(openingMinor, delta);
    else period.push(r);
  }
  return reconcileRows(s, { openingMinor, closingMinor, rows: period });
}

export function openBatch(row: ClientBatch, key: string) {
  if (!row.snapshotEnc) throw new BrokerageError(409, 'Restore a complete encrypted statement archive.');
  const s: StatementRecord = JSON.parse(decryptSecret(row.snapshotEnc, key));
  if (s.workspaceId !== row.workspaceId || s.id !== row.id || s.fingerprint !== row.fingerprint || s.version !== s.history.length + 1)
    throw new Error('Inconsistent client statement.');
  return s;
}
export function matchedIds(r: Reconciliation) {
  return [...new Set(r.matches.map(m => m.action.ledgerId))].sort();
}
export function verifyBatch(row: ClientBatch, key: string, bankId: string, events: ClientEvent[]) {
  const s = openBatch(row, key);
  if (s.accountId !== bankId || s.currency !== 'NGN' || !isDeepStrictEqual(row.matched, matchedIds(matchRows(s, clientMovements(events)))))
    throw new Error('Invalid client statement links.');
  return s;
}

import { and, customers, eq, inArray, sql, suppliers, type DbClient } from '@crm-studio/db';
import type { AccountingLineDto, JournalParty, JournalPartyType } from '@crm-studio/shared';

export type PartyLookup = (workspaceId: string, type: JournalPartyType, ids?: string[]) => Promise<JournalParty[]>;

export function databaseParties(db: DbClient): PartyLookup {
  return async (ws, type, ids) => {
    if (type === 'customer') {
      const query = db
        .select({ id: customers.id, name: customers.companyName })
        .from(customers)
        .where(and(eq(customers.workspaceId, ws), eq(customers.status, 'active'), ids ? inArray(customers.id, ids) : undefined));
      return ids ? query.for('share') : query.orderBy(customers.companyName);
    }
    const name = sql<string>`${suppliers.profile}->>'name'`;
    const query = db
      .select({ id: suppliers.id, name })
      .from(suppliers)
      .where(and(eq(suppliers.workspaceId, ws), ids ? inArray(suppliers.id, ids) : undefined));
    return ids ? query.for('share') : query.orderBy(name);
  };
}

export async function resolveJournalParties(ws: string, lines: AccountingLineDto[], lookup: PartyLookup) {
  const names = new Map<string, string>();
  for (const type of ['customer', 'supplier'] as const) {
    const ids = lines.flatMap(line => (line.partyType === type && line.partyId ? [line.partyId] : []));
    if (ids.length) for (const row of await lookup(ws, type, ids)) names.set(type + ':' + row.id, row.name);
  }
  return names;
}

import { accountingJournals, accountingSettings, bankStatements, and, eq, ne, sql, type DbClient } from '@crm-studio/db';
import type { MemoryAccountingStore } from './accounting-store.js';

// Serialize corrections with period closes and statement reviews. Keep matched journal lines intact.
export async function correctionBlock(store: DbClient | MemoryAccountingStore | undefined, ws: string, type: string, id: string, date: string) {
  if (!store) return;
  const memory = 'read' in store ? await store.read(ws) : undefined;
  if ('execute' in store) await store.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'accounting:' + ws}, 0))`);
  const settings = 'select' in store ? (await store.select().from(accountingSettings).where(eq(accountingSettings.workspaceId, ws)))[0] : memory?.settings;
  if (settings?.closedThrough && date <= settings.closedThrough) return 'The original posting period is closed.';
  const journals =
    'select' in store
      ? await store
          .select({ id: accountingJournals.id })
          .from(accountingJournals)
          .where(and(eq(accountingJournals.workspaceId, ws), eq(accountingJournals.sourceId, id), eq(accountingJournals.sourceType, type)))
      : [...memory!.journals.values()].filter(j => j.sourceId === id && j.sourceType === type);
  if (!journals.length) return;
  const ids = new Set(journals.map(j => j.id));
  const statements =
    'select' in store
      ? await store
          .select({ history: bankStatements.history })
          .from(bankStatements)
          .where(and(eq(bankStatements.workspaceId, ws), ne(bankStatements.status, 'void')))
      : [...memory!.statements.values()].filter(s => s.status !== 'void');
  for (const { history } of statements) {
    const undone = new Set(history.flatMap(({ action }) => (action.kind === 'undo' ? [action.matchId] : [])));
    if (history.some(({ id, action }) => action.kind === 'match' && !undone.has(id) && ids.has(action.ledgerId.split(':')[0]!)))
      return 'Resolve the bank statement match before correcting this posting.';
  }
}

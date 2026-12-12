import { and, eq, lte, scheduledReplies as table, sql, type DbClient } from '@crm-studio/db';
import type { ScheduledReply } from '@crm-studio/shared';

type State = ScheduledReply['state'];
export interface ReplyStore {
  get(ws: string, id: string): Promise<ScheduledReply | undefined>;
  list(ws: string, due?: Date): Promise<ScheduledReply[]>;
  save(ws: string, reply: ScheduledReply, expected?: State): Promise<boolean>;
}
// An interrupted send goes to review instead of being sent a second time.
function wake(reply: ScheduledReply) {
  if (reply.state === 'scheduled') return new Date(reply.sendAt);
  if (reply.state === 'sending') return new Date(Date.now() + 300000);
  return null;
}
export class DrizzleReplyStore implements ReplyStore {
  constructor(private db: DbClient) {}
  async get(ws: string, id: string) {
    const [row] = await this.db
      .select()
      .from(table)
      .where(and(eq(table.workspaceId, ws), eq(table.id, id)));
    return row?.reply;
  }
  async list(ws: string, due?: Date) {
    const query = this.db
      .select()
      .from(table)
      .where(and(eq(table.workspaceId, ws), due ? lte(table.dueAt, due) : sql`${table.reply}->>'state' not in ('sent','cancelled')`))
      .orderBy(table.dueAt);
    return (await (due ? query.limit(100) : query)).map(r => r.reply);
  }
  async save(workspaceId: string, reply: ScheduledReply, expected?: State) {
    const dueAt = wake(reply);
    const rows = expected
      ? await this.db
          .update(table)
          .set({ reply, dueAt })
          .where(and(eq(table.id, reply.id), eq(table.workspaceId, workspaceId), sql`${table.reply}->>'state'=${expected}`))
          .returning({ id: table.id })
      : await this.db.insert(table).values({ id: reply.id, workspaceId, reply, dueAt }).onConflictDoNothing().returning({ id: table.id });
    return rows.length === 1;
  }
}
export class MemoryReplyStore implements ReplyStore {
  private rows = new Map<string, { ws: string; reply: ScheduledReply; dueAt: Date | null }>();
  async get(ws: string, id: string) {
    return structuredClone(this.rows.get(ws + ':' + id)?.reply);
  }
  async list(ws: string, due?: Date) {
    const rows = [...this.rows.values()]
      .filter(r => r.ws === ws && (due ? r.dueAt && r.dueAt <= due : !['sent', 'cancelled'].includes(r.reply.state)))
      .map(r => r.reply)
      .sort((a, b) => a.sendAt.localeCompare(b.sendAt));
    return structuredClone(due ? rows.slice(0, 100) : rows);
  }
  async save(ws: string, reply: ScheduledReply, expected?: State) {
    const key = ws + ':' + reply.id;
    if (this.rows.get(key)?.reply.state !== expected) return false;
    this.rows.set(key, { ws, reply: structuredClone(reply), dueAt: wake(reply) });
    return true;
  }
}

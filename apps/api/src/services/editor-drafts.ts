import { randomUUID } from 'node:crypto';
import { and, eq, gt, lte, editorDrafts as drafts, type DbClient } from '@crm-studio/db';
import type { EditorData, EditorDraft } from '@crm-studio/shared';

type Key = Pick<typeof drafts.$inferInsert, 'workspaceId' | 'userId' | 'editor' | 'target'>;
const lifetime = 7 * 24 * 60 * 60 * 1000;
function next(data: EditorData, now: Date) {
  return { data, revision: randomUUID(), updatedAt: now, expiresAt: new Date(now.getTime() + lifetime) };
}
function dto(row: Pick<typeof drafts.$inferSelect, 'revision' | 'updatedAt' | 'expiresAt' | 'data'>): EditorDraft {
  return { data: row.data, revision: row.revision, updatedAt: row.updatedAt.toISOString(), expiresAt: row.expiresAt.toISOString() };
}
export interface EditorDraftStore {
  read(key: Key): Promise<EditorDraft | null>;
  save(key: Key, revision: string | null, data: EditorData): Promise<EditorDraft | null>;
  discard(key: Key, revision: string): Promise<boolean>;
  purge(now: Date): Promise<void>;
}

export class MemoryEditorDraftStore implements EditorDraftStore {
  private rows = new Map<string, EditorDraft>();
  private key(k: Key) {
    return JSON.stringify([k.workspaceId, k.userId, k.editor, k.target]);
  }
  private current(key: Key) {
    const row = this.rows.get(this.key(key));
    return row && Date.parse(row.expiresAt) > Date.now() ? row : null;
  }
  async read(key: Key) {
    return structuredClone(this.current(key));
  }
  async save(key: Key, revision: string | null, data: EditorData) {
    if ((this.current(key)?.revision ?? null) !== revision) return null;
    const row = dto(next(data, new Date()));
    this.rows.set(this.key(key), structuredClone(row));
    return row;
  }
  async discard(key: Key, revision: string) {
    return this.current(key)?.revision === revision && this.rows.delete(this.key(key));
  }
  async purge(now: Date) {
    for (const [key, row] of this.rows) if (Date.parse(row.expiresAt) <= now.getTime()) this.rows.delete(key);
  }
}

function scope(k: Key) {
  return and(eq(drafts.workspaceId, k.workspaceId), eq(drafts.userId, k.userId), eq(drafts.editor, k.editor), eq(drafts.target, k.target));
}
export class DrizzleEditorDraftStore implements EditorDraftStore {
  constructor(private db: DbClient) {}
  async read(key: Key) {
    const [row] = await this.db
      .select()
      .from(drafts)
      .where(and(scope(key), gt(drafts.expiresAt, new Date())));
    return row ? dto(row) : null;
  }
  async save(key: Key, revision: string | null, data: EditorData) {
    const now = new Date();
    const value = next(data, now);
    // A missing revision permits creation only. A stale tab cannot recreate a deleted revision.
    const [row] =
      revision === null
        ? await this.db
            .insert(drafts)
            .values({ ...key, ...value })
            .onConflictDoUpdate({
              target: [drafts.workspaceId, drafts.userId, drafts.editor, drafts.target],
              set: value,
              setWhere: lte(drafts.expiresAt, now),
            })
            .returning()
        : await this.db
            .update(drafts)
            .set(value)
            .where(and(scope(key), eq(drafts.revision, revision), gt(drafts.expiresAt, now)))
            .returning();
    return row ? dto(row) : null;
  }
  async discard(key: Key, revision: string) {
    const removed = await this.db
      .delete(drafts)
      .where(and(scope(key), eq(drafts.revision, revision), gt(drafts.expiresAt, new Date())))
      .returning({ revision: drafts.revision });
    return removed.length === 1;
  }
  async purge(now: Date) {
    await this.db.delete(drafts).where(lte(drafts.expiresAt, now));
  }
}

import { and, asc, desc, eq, inArray, or, sql, mediaFiles as files, mediaLimits, type DbClient } from '@crm-studio/db';
import type { MediaQuery, MediaPage } from '@crm-studio/shared';

export type MediaRow = typeof files.$inferSelect;
export type MediaReader = { workspaceId: string; id: string; teamIds: string[] };
type Usage = Omit<MediaPage['usage'], 'maxUploadBytes'>;
type Match = Pick<MediaRow, 'id' | 'workspaceId' | 'ownerId' | 'revision'>;
type Access = Pick<MediaRow, 'teamId' | 'publicToken'>;
export interface MediaStore {
  list(reader: MediaReader, q: MediaQuery): Promise<{ rows: MediaRow[]; total: number; usage: Usage }>;
  find(reader: MediaReader, id: string): Promise<MediaRow | undefined>;
  published(token: string): Promise<MediaRow | undefined>;
  insert(row: MediaRow): Promise<boolean>;
  setLimit(workspaceId: string, limitBytes: number | null): Promise<void>;
  change(match: Match, access: Access): Promise<MediaRow | undefined>;
  remove(match: Match, erase: (key: string) => Promise<void>): Promise<boolean>;
}

export class MemoryMediaStore implements MediaStore {
  private rows = new Map<string, MediaRow>();
  private limits = new Map<string, number | null>();
  private removing = new Set<string>();
  private visible(row: MediaRow, r: MediaReader) {
    return row.workspaceId === r.workspaceId && (row.ownerId === r.id || !!row.publicToken || (!!row.teamId && r.teamIds.includes(row.teamId)));
  }
  private usage(ws: string, id: string) {
    const usage: Usage = { usedBytes: 0, fileCount: 0, myBytes: 0, myCount: 0, limitBytes: this.limits.get(ws) ?? null };
    for (const f of this.rows.values())
      if (f.workspaceId === ws) {
        usage.usedBytes += f.sizeBytes;
        usage.fileCount++;
        if (f.ownerId === id) {
          usage.myBytes += f.sizeBytes;
          usage.myCount++;
        }
      }
    return usage;
  }
  async list(r: MediaReader, q: MediaQuery) {
    const rows = [...this.rows.values()].filter(
      f =>
        this.visible(f, r) &&
        (q.view === 'all' || (q.view === 'personal' ? f.ownerId === r.id : q.view === 'team' ? !!f.teamId : !!f.publicToken)) &&
        (q.kind === 'all' || (q.kind === 'image') === f.mimeType.startsWith('image/')) &&
        f.name.toLowerCase().includes(q.search.toLowerCase()),
    );
    const key = (f: MediaRow) => ({ size: f.sizeBytes, date: f.createdAt.getTime(), name: f.name.toLowerCase(), type: f.mimeType })[q.sort];
    rows.sort((a, b) => (key(a) === key(b) ? a.id.localeCompare(b.id) : (key(a) < key(b) ? -1 : 1) * (q.order === 'asc' ? 1 : -1)));
    return { rows: rows.slice(q.offset, q.offset + q.limit), total: rows.length, usage: this.usage(r.workspaceId, r.id) };
  }
  async find(r: MediaReader, id: string) {
    const f = this.rows.get(id);
    return f && this.visible(f, r) ? f : undefined;
  }
  async published(token: string) {
    return [...this.rows.values()].find(f => f.publicToken === token);
  }
  async insert(f: MediaRow) {
    const { usedBytes, limitBytes } = this.usage(f.workspaceId, f.ownerId);
    if (limitBytes !== null && usedBytes + f.sizeBytes > limitBytes) return false;
    this.rows.set(f.id, f);
    return true;
  }
  async setLimit(ws: string, value: number | null) {
    this.limits.set(ws, value);
  }
  private match(m: Match) {
    const f = this.rows.get(m.id);
    return f && !this.removing.has(f.id) && f.workspaceId === m.workspaceId && f.ownerId === m.ownerId && f.revision === m.revision ? f : undefined;
  }
  async change(m: Match, access: Access) {
    const f = this.match(m);
    if (!f) return;
    const next = { ...f, ...access, revision: f.revision + 1 };
    this.rows.set(f.id, next);
    return next;
  }
  async remove(m: Match, erase: (key: string) => Promise<void>) {
    const f = this.match(m);
    if (!f) return false;
    this.removing.add(f.id);
    try {
      await erase(f.storageKey);
      return this.rows.delete(f.id);
    } finally {
      this.removing.delete(f.id);
    }
  }
}

export class DrizzleMediaStore implements MediaStore {
  constructor(private db: DbClient) {}
  private visible(r: MediaReader) {
    return and(eq(files.workspaceId, r.workspaceId), or(eq(files.ownerId, r.id), sql`${files.publicToken} is not null`, inArray(files.teamId, r.teamIds)));
  }
  async list(r: MediaReader, q: MediaQuery) {
    const filter = and(
      this.visible(r),
      q.view === 'personal'
        ? eq(files.ownerId, r.id)
        : q.view === 'team'
          ? sql`${files.teamId} is not null`
          : q.view === 'public'
            ? sql`${files.publicToken} is not null`
            : undefined,
      q.kind === 'all' ? undefined : sql`(${files.mimeType} like 'image/%') = ${q.kind === 'image'}`,
      q.search ? sql`strpos(lower(${files.name}),lower(${q.search})) > 0` : undefined,
    );
    const key = { size: files.sizeBytes, date: files.createdAt, name: sql`lower(${files.name})`, type: files.mimeType }[q.sort];
    const mine = eq(files.ownerId, r.id);
    const [rows, [counts], [usage], [cap]] = await Promise.all([
      this.db
        .select()
        .from(files)
        .where(filter)
        .orderBy((q.order === 'asc' ? asc : desc)(key), asc(files.id))
        .offset(q.offset)
        .limit(q.limit),
      this.db
        .select({ total: sql<number>`count(*)`.mapWith(Number) })
        .from(files)
        .where(filter),
      this.db
        .select({
          usedBytes: sql<number>`coalesce(sum(${files.sizeBytes}),0)`.mapWith(Number),
          fileCount: sql<number>`count(*)`.mapWith(Number),
          myBytes: sql<number>`coalesce(sum(${files.sizeBytes}) filter(where ${mine}),0)`.mapWith(Number),
          myCount: sql<number>`count(*) filter(where ${mine})`.mapWith(Number),
        })
        .from(files)
        .where(eq(files.workspaceId, r.workspaceId)),
      this.db.select().from(mediaLimits).where(eq(mediaLimits.workspaceId, r.workspaceId)),
    ]);
    return { rows, total: counts!.total, usage: { ...usage!, limitBytes: cap?.limitBytes ?? null } };
  }
  async find(r: MediaReader, id: string) {
    return (
      await this.db
        .select()
        .from(files)
        .where(and(this.visible(r), eq(files.id, id)))
    )[0];
  }
  async published(token: string) {
    return (await this.db.select().from(files).where(eq(files.publicToken, token)))[0];
  }
  async insert(row: MediaRow) {
    return this.db.transaction(async tx => {
      // Serialize admission and quota edits across replicas. Never hold this lock during an upload.
      const { workspaceId } = row;
      await tx.insert(mediaLimits).values({ workspaceId }).onConflictDoNothing();
      const [cap] = await tx.select().from(mediaLimits).where(eq(mediaLimits.workspaceId, workspaceId)).for('update');
      if (cap!.limitBytes !== null) {
        const [usage] = await tx
          .select({ bytes: sql<number>`coalesce(sum(${files.sizeBytes}),0)`.mapWith(Number) })
          .from(files)
          .where(eq(files.workspaceId, workspaceId));
        if (usage!.bytes + row.sizeBytes > cap!.limitBytes) return false;
      }
      await tx.insert(files).values(row);
      return true;
    });
  }
  async setLimit(workspaceId: string, limitBytes: number | null) {
    await this.db.insert(mediaLimits).values({ workspaceId, limitBytes }).onConflictDoUpdate({ target: mediaLimits.workspaceId, set: { limitBytes } });
  }
  private match(m: Match) {
    return and(eq(files.workspaceId, m.workspaceId), eq(files.ownerId, m.ownerId), eq(files.id, m.id), eq(files.revision, m.revision));
  }
  async change(m: Match, access: Access) {
    return (
      await this.db
        .update(files)
        .set({ ...access, revision: m.revision + 1 })
        .where(this.match(m))
        .returning()
    )[0];
  }
  async remove(m: Match, erase: (key: string) => Promise<void>) {
    return this.db.transaction(async tx => {
      const [row] = await tx.delete(files).where(this.match(m)).returning();
      if (!row) return false;
      await erase(row.storageKey);
      return true;
    });
  }
}

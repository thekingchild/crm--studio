import { and, eq, lte, reportSchedules as table, sql, type DbClient } from '@crm-studio/db';

export type ScheduleRow = typeof table.$inferSelect;
type Progress = Pick<ScheduleRow, 'last'> & Partial<Pick<ScheduleRow, 'fileEnc' | 'expiresAt'>>;
export interface ReportScheduleStore {
  get(ws: string, id: string, includeFile?: boolean): Promise<ScheduleRow | undefined>;
  due(ws: string, now: Date): Promise<ScheduleRow[]>;
  save(row: ScheduleRow, previousVersion: string | null): Promise<boolean>;
  claim(row: ScheduleRow, dueAt: Date): Promise<boolean>;
  progress(row: ScheduleRow, patch: Progress): Promise<boolean>;
}

function scope(ws: string, id: string) {
  return and(eq(table.workspaceId, ws), eq(table.reportId, id));
}
const metadata = {
  workspaceId: table.workspaceId,
  reportId: table.reportId,
  revision: table.revision,
  version: table.version,
  config: table.config,
  nextAt: table.nextAt,
  runId: table.runId,
  last: table.last,
  expiresAt: table.expiresAt,
  fileEnc: sql<string | null>`null`,
};
export class DrizzleReportScheduleStore implements ReportScheduleStore {
  constructor(private db: DbClient) {}
  async get(ws: string, id: string, includeFile = false) {
    const [row] = await this.db
      .select({ ...metadata, fileEnc: includeFile ? table.fileEnc : metadata.fileEnc })
      .from(table)
      .where(scope(ws, id));
    return row;
  }
  async due(ws: string, now: Date) {
    await this.db
      .update(table)
      .set({ fileEnc: null, expiresAt: null })
      .where(and(eq(table.workspaceId, ws), lte(table.expiresAt, now)));
    return this.db
      .select(metadata)
      .from(table)
      .where(and(eq(table.workspaceId, ws), lte(table.nextAt, now)))
      .orderBy(table.nextAt)
      .limit(25);
  }
  async save(row: ScheduleRow, previousVersion: string | null) {
    const query = previousVersion
      ? this.db
          .update(table)
          .set(row)
          .where(and(scope(row.workspaceId, row.reportId), eq(table.version, previousVersion)))
          .returning({ id: table.reportId })
      : this.db.insert(table).values(row).onConflictDoNothing().returning({ id: table.reportId });
    return (await query).length === 1;
  }
  async claim(row: ScheduleRow, dueAt: Date) {
    const result = await this.db
      .update(table)
      .set(row)
      .where(and(scope(row.workspaceId, row.reportId), eq(table.version, row.version), eq(table.nextAt, dueAt)))
      .returning({ id: table.reportId });
    return result.length === 1;
  }
  async progress(row: ScheduleRow, patch: Progress) {
    const result = await this.db
      .update(table)
      .set(patch)
      .where(and(scope(row.workspaceId, row.reportId), eq(table.version, row.version), eq(table.runId, row.runId!)))
      .returning({ id: table.reportId });
    return result.length === 1;
  }
}

export class MemoryReportScheduleStore implements ReportScheduleStore {
  private rows = new Map<string, ScheduleRow>();
  async get(ws: string, id: string, includeFile = false) {
    const row = this.rows.get(id);
    return row?.workspaceId === ws ? structuredClone({ ...row, fileEnc: includeFile ? row.fileEnc : null }) : undefined;
  }
  async due(ws: string, now: Date) {
    const result: ScheduleRow[] = [];
    for (const row of this.rows.values()) {
      if (row.workspaceId !== ws) continue;
      if (row.expiresAt && row.expiresAt <= now) {
        row.fileEnc = null;
        row.expiresAt = null;
      }
      if (row.nextAt && row.nextAt <= now) result.push({ ...row, fileEnc: null });
    }
    return structuredClone(result.sort((a, b) => a.nextAt!.getTime() - b.nextAt!.getTime()).slice(0, 25));
  }
  async save(row: ScheduleRow, previousVersion: string | null) {
    const old = this.rows.get(row.reportId);
    if (old ? old.workspaceId !== row.workspaceId || old.version !== previousVersion : previousVersion !== null) return false;
    this.rows.set(row.reportId, structuredClone(row));
    return true;
  }
  async claim(row: ScheduleRow, dueAt: Date) {
    const old = this.rows.get(row.reportId);
    if (old?.nextAt?.getTime() !== dueAt.getTime()) return false;
    return this.save(row, row.version);
  }
  async progress(row: ScheduleRow, patch: Progress) {
    const old = this.rows.get(row.reportId);
    if (!old || old.workspaceId !== row.workspaceId || old.version !== row.version || !row.runId || old.runId !== row.runId) return false;
    Object.assign(old, structuredClone(patch));
    return true;
  }
}

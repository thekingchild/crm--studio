import type { PmStore } from './pm-store.js';
import type { AuthSessionPayload, ReportLibrary } from '@crm-studio/shared';
import { randomUUID } from 'node:crypto';
import { and, eq, isNull, savedViews, sql, type DbClient } from '@crm-studio/db';
import { reportReferenceSchema, saveReportSchema, type ReportDefinition, type ReportReference, type SavedReport } from '@crm-studio/shared';

const viewType = 'collections_report_v1';
export interface StoredReport extends ReportDefinition, ReportReference {
  ownerId: string;
  workspaceId: string;
}

export interface SavedReportStore {
  list(workspaceId: string, id?: string): Promise<StoredReport[]>;
  save(workspaceId: string, ownerId: string, definition: ReportDefinition, previous?: ReportReference): Promise<SavedReport | null>;
  remove(workspaceId: string, ownerId: string, previous: ReportReference): Promise<boolean>;
}

export class MemorySavedReportStore implements SavedReportStore {
  private readonly reports = new Map<string, StoredReport>();
  async list(workspaceId: string, id?: string) {
    return [...this.reports.values()].filter(r => r.workspaceId === workspaceId && (!id || id === r.id));
  }
  private matches(workspaceId: string, ownerId: string, previous: ReportReference) {
    const row = this.reports.get(previous.id);
    return row?.workspaceId === workspaceId && row.ownerId === ownerId && row.revision === previous.revision;
  }
  async save(workspaceId: string, ownerId: string, definition: ReportDefinition, previous?: ReportReference) {
    if (previous && !this.matches(workspaceId, ownerId, previous)) return null;
    const row = { ...definition, id: previous?.id ?? randomUUID(), revision: randomUUID() };
    this.reports.set(row.id, { ...row, ownerId, workspaceId });
    return { ...row, owned: true };
  }
  async remove(workspaceId: string, ownerId: string, previous: ReportReference) {
    return this.matches(workspaceId, ownerId, previous) && this.reports.delete(previous.id);
  }
}

function scope(workspaceId: string, id?: string) {
  return and(eq(savedViews.workspaceId, workspaceId), eq(savedViews.viewType, viewType), isNull(savedViews.projectId), id ? eq(savedViews.id, id) : undefined);
}
function editable(workspaceId: string, ownerId: string, previous: ReportReference) {
  return and(scope(workspaceId, previous.id), eq(savedViews.createdById, ownerId), sql`${savedViews.configJson}->>'revision' = ${previous.revision}`);
}

export class DrizzleSavedReportStore implements SavedReportStore {
  constructor(private readonly db: DbClient) {}
  async list(workspaceId: string, id?: string) {
    const rows = await this.db.select().from(savedViews).where(scope(workspaceId, id));
    const reports: StoredReport[] = [];
    for (const row of rows) {
      const reference = reportReferenceSchema.safeParse({ id: row.id, revision: row.configJson?.revision });
      const definition = saveReportSchema.safeParse({ name: row.name, teamId: row.configJson?.teamId, query: row.configJson?.query });
      if (row.createdById && reference.success && definition.success)
        reports.push({ ...definition.data, ...reference.data, ownerId: row.createdById, workspaceId });
    }
    return reports;
  }
  async save(workspaceId: string, ownerId: string, definition: ReportDefinition, previous?: ReportReference) {
    const revision = randomUUID();
    const values = { name: definition.name, configJson: { teamId: definition.teamId, query: definition.query, revision }, updatedAt: new Date() };
    const [row] = previous
      ? await this.db
          .update(savedViews)
          .set(values)
          .where(editable(workspaceId, ownerId, previous))
          .returning({ id: savedViews.id })
      : await this.db
          .insert(savedViews)
          .values({ ...values, workspaceId, createdById: ownerId, viewType })
          .returning({ id: savedViews.id });
    return row ? { ...definition, id: row.id, revision, owned: true } : null;
  }
  async remove(workspaceId: string, ownerId: string, previous: ReportReference) {
    const rows = await this.db
      .delete(savedViews)
      .where(editable(workspaceId, ownerId, previous))
      .returning({ id: savedViews.id });
    return rows.length === 1;
  }
}

export async function reportLibrary(store: SavedReportStore, pm: PmStore, auth: AuthSessionPayload, id?: string): Promise<ReportLibrary> {
  const [teams, stored] = await Promise.all([pm.listTeamsForUser(auth.workspace.id, auth.user.id), store.list(auth.workspace.id, id)]);
  const memberships = new Set(teams.filter(t => t.isMember).map(t => t.id));
  const visible: SavedReport[] = [];
  for (const { ownerId, workspaceId, ...row } of stored) {
    const owned = ownerId === auth.user.id;
    if (workspaceId === auth.workspace.id && (owned || (row.teamId && memberships.has(row.teamId)))) visible.push({ ...row, owned });
  }
  return { reports: visible.sort((a, b) => a.name.localeCompare(b.name)), teams: teams.map(({ id, name }) => ({ id, name })) };
}

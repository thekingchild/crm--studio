import { randomUUID } from 'node:crypto';
import { and, customers, eq, leads, lte, or, salesActivities, type DbClient } from '@crm-studio/db';
import type { SalesActivityDto, SalesActivityInput } from '@crm-studio/shared';
import { MemoryCrmStore, type CrmStore } from './crm-store.js';

type Row = typeof salesActivities.$inferSelect;
type Target = Pick<Row, 'customerId' | 'leadId'>;
type Filter = { id?: string; leadId?: string; customerId?: string; remindersFor?: string; openOnly?: boolean };
type Changes = ReturnType<typeof activityChanges>;

export function activityChanges(input: SalesActivityInput, userId: string, now = new Date()) {
  const dueAt = new Date(input.dueAt);
  const remindAt =
    input.status === 'open' && input.ownerId && input.reminderMinutes !== null ? new Date(dueAt.getTime() - input.reminderMinutes * 60000) : null;
  return { ...input, dueAt, remindAt, completedAt: input.status === 'completed' ? now : null, closedBy: input.status === 'open' ? null : userId };
}

function dto({ workspaceId: _workspaceId, ...row }: Row, targetName: string): SalesActivityDto {
  return {
    ...row,
    targetName,
    dueAt: row.dueAt.toISOString(),
    remindAt: row.remindAt?.toISOString() ?? null,
    completedAt: row.completedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export type LeadScheduleEntry = Pick<Row, 'id' | 'ownerId' | 'dueAt' | 'timezone' | 'status'> & { leadId: string };

export interface SalesStore {
  leadSchedule(workspaceId: string): Promise<LeadScheduleEntry[]>;
  list(workspaceId: string, filter: Filter): Promise<SalesActivityDto[]>;
  create(workspaceId: string, createdBy: string, target: Target, changes: Changes): Promise<string>;
  update(workspaceId: string, id: string, version: number, changes: Changes): Promise<boolean>;
}

// Keep the source lead as the authority for activity access after conversion.
export class DrizzleSalesStore implements SalesStore {
  constructor(private db: DbClient) {}
  async leadSchedule(workspaceId: string) {
    const a = salesActivities;
    // Include closed activities only when they supersede a legacy follow-up date.
    return this.db
      .select({ id: a.id, leadId: leads.id, ownerId: a.ownerId, dueAt: a.dueAt, timezone: a.timezone, status: a.status })
      .from(a)
      .innerJoin(leads, and(eq(a.leadId, leads.id), eq(leads.workspaceId, workspaceId)))
      .where(and(eq(a.workspaceId, workspaceId), eq(leads.status, 'open'), or(eq(a.status, 'open'), eq(a.dueAt, leads.nextFollowUpAt))));
  }
  async list(workspaceId: string, filter: Filter) {
    const a = salesActivities;
    const rows = await this.db
      .select({ row: a, lead: leads.name, customer: customers.companyName })
      .from(a)
      .leftJoin(leads, and(eq(leads.id, a.leadId), eq(leads.workspaceId, workspaceId)))
      .leftJoin(customers, and(eq(customers.id, a.customerId), eq(customers.workspaceId, workspaceId)))
      .where(
        and(
          eq(a.workspaceId, workspaceId),
          filter.id ? eq(a.id, filter.id) : undefined,
          filter.leadId ? eq(a.leadId, filter.leadId) : undefined,
          filter.customerId ? or(eq(a.customerId, filter.customerId), eq(leads.convertedCustomerId, filter.customerId)) : undefined,
          filter.openOnly ? eq(a.status, 'open') : undefined,
          filter.remindersFor ? and(eq(a.ownerId, filter.remindersFor), lte(a.remindAt, new Date())) : undefined,
        ),
      );
    return rows.flatMap(({ row, lead, customer }) => {
      const name = row.leadId ? lead : customer;
      return name === null ? [] : [dto(row, name)];
    });
  }
  async create(workspaceId: string, createdBy: string, target: Target, changes: Changes) {
    const id = randomUUID();
    await this.db.insert(salesActivities).values({ id, workspaceId, createdBy, ...target, ...changes });
    return id;
  }
  async update(workspaceId: string, id: string, version: number, changes: Changes) {
    const a = salesActivities;
    const updated = await this.db
      .update(a)
      .set({ ...changes, version: version + 1 })
      .where(and(eq(a.workspaceId, workspaceId), eq(a.id, id), eq(a.version, version), eq(a.status, 'open')))
      .returning({ id: a.id });
    return updated.length === 1;
  }
}

export class MemorySalesStore implements SalesStore {
  private fallback = new Map<string, Row>();
  private get rows() {
    return this.crm instanceof MemoryCrmStore ? this.crm.activityRows : this.fallback;
  }
  constructor(private crm: CrmStore) {}
  async leadSchedule(workspaceId: string) {
    const rows = [...this.rows.values()].filter(row => row.workspaceId === workspaceId && row.leadId);
    if (!rows.length) return [];
    const leads = new Map((await this.crm.getPipelineBootstrap(workspaceId)).leads.map(lead => [lead.id, lead]));
    return rows.flatMap(({ id, leadId, ownerId, dueAt, timezone, status }) => {
      if (!leadId) return [];
      const lead = leads.get(leadId);
      if (lead?.status !== 'open' || (status !== 'open' && Date.parse(lead.nextFollowUpAt ?? '') !== dueAt.getTime())) return [];
      return [{ id, leadId, ownerId, dueAt, timezone, status }];
    });
  }
  async list(workspaceId: string, filter: Filter) {
    const candidates = [...this.rows.values()].filter(
      r =>
        r.workspaceId === workspaceId &&
        (!filter.id || filter.id === r.id) &&
        (!filter.leadId || filter.leadId === r.leadId) &&
        (!filter.openOnly || r.status === 'open') &&
        (!filter.remindersFor || (r.ownerId === filter.remindersFor && r.remindAt && r.remindAt <= new Date())),
    );
    if (!candidates.length) return [];
    const leads = candidates.some(row => row.leadId) ? (await this.crm.getPipelineBootstrap(workspaceId)).leads : [];
    const customers = candidates.some(row => row.customerId) ? await this.crm.listCustomers(workspaceId) : [];
    return candidates.flatMap(row => {
      const lead = leads.find(l => l.id === row.leadId);
      if (filter.customerId && filter.customerId !== (row.customerId ?? lead?.convertedCustomerId)) return [];
      const name = lead?.name ?? customers.find(c => c.id === row.customerId)?.companyName;
      return name === undefined ? [] : [dto(row, name)];
    });
  }
  async create(workspaceId: string, createdBy: string, target: Target, changes: Changes) {
    const id = randomUUID();
    this.rows.set(id, { ...target, ...changes, id, workspaceId, createdBy, createdAt: new Date(), version: 1 });
    return id;
  }
  async update(workspaceId: string, id: string, version: number, changes: Changes) {
    const row = this.rows.get(id);
    if (!row || row.workspaceId !== workspaceId || row.version !== version || row.status !== 'open') return false;
    this.rows.set(id, { ...row, ...changes, version: version + 1 });
    return true;
  }
}

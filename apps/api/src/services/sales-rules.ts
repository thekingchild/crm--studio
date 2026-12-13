import { createHash, randomUUID } from 'node:crypto';
import {
  hasPermission,
  type AuthUserSummary,
  type Permission,
  type Opportunity,
  type LeadDto,
  type LeadStageDto,
  type SalesPipeline,
  type SalesRouting,
  type PmTeamDto,
  type EntriesOf,
  type pipelineEditSchema,
} from '@crm-studio/shared';
import type { z } from 'zod';
import type { CrmStore, PipelineBootstrapPayload } from './crm-store.js';

export class SalesConflict extends Error {}
export function ensure(condition: unknown, message: string): asserts condition {
  if (!condition) throw new SalesConflict(message);
}
export function digest(input: unknown) {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}
export function can(user: AuthUserSummary, p: Permission) {
  return user.role.key === 'owner' || hasPermission(user.role.permissions, p);
}
export function canViewDeal(user: AuthUserSummary, d: Opportunity) {
  return can(user, 'leads:read') && (!d.customerId || can(user, 'customers:read')) && (can(user, 'workspace:manage') || d.ownerId === user.id);
}
export function staff(users: AuthUserSummary[]) {
  return users.filter(u => u.status === 'active').map(u => ({ id: u.id, name: u.name, leads: can(u, 'leads:read'), customers: can(u, 'customers:read') }));
}
export function chooseOwner(rule: SalesRouting, cursors: Record<string, number>, sourceId: string | null, teams: PmTeamDto[], members: AuthUserSummary[]) {
  const route = rule.routes.find(r => r.sourceId === sourceId) ?? rule.routes.find(r => !r.sourceId);
  const team = teams.find(t => t.id === route?.teamId);
  const pool = members
    .filter(
      m =>
        m.status === 'active' &&
        can(m, 'leads:read') &&
        can(m, 'leads:write') &&
        (!route?.teamId || team?.memberIds.includes(m.id)) &&
        (!route?.members.length || route.members.includes(m.id)),
    )
    .sort((a, b) => a.id.localeCompare(b.id));
  const key = route?.sourceId ?? 'default';
  const cursor = cursors[key] ?? 0;
  const ownerId = pool.length ? pool[cursor % pool.length]!.id : null;
  if (ownerId) cursors[key] = cursor + 1;
  const reason = ownerId
    ? [route?.sourceId ? 'Source match' : 'Default', team?.name, 'Round robin ' + ((cursor % pool.length) + 1) + ' of ' + pool.length]
        .filter(Boolean)
        .join(' · ')
    : 'No eligible staff';
  return { ownerId, reason };
}

export type Directory = (workspaceId: string) => Promise<AuthUserSummary[]>;
export async function assignLead(crm: CrmStore, workspaceId: string, lead: LeadDto, directory: Directory | undefined, teams: () => Promise<PmTeamDto[]>) {
  const config = await crm.salesEntry(workspaceId, 'routing');
  if (config?.kind !== 'rules' || !config.rule.enabled || !directory) return lead;
  const next = chooseOwner(config.rule, config.cursors, lead.sourceId, await teams(), await directory(workspaceId));
  const updated = await crm.updateLead(workspaceId, lead.id, { assignedToId: next.ownerId });
  ensure(updated, 'Lead assignment failed');
  await crm.saveSalesEntry(workspaceId, 'routing', config);
  await crm.saveSalesEntry(workspaceId, 'assignment:' + lead.id, {
    kind: 'assignment',
    leadId: lead.id,
    ...next,
    at: new Date().toISOString(),
    revision: config.revision,
  });
  return updated;
}
export interface PipelineChange {
  pipeline: SalesPipeline;
  stages: LeadStageDto[];
  replacements: Record<string, string>;
}
export function stageState(s: Pick<LeadStageDto, 'isWon' | 'isLost'>) {
  return s.isWon ? 'won' : s.isLost ? 'lost' : 'open';
}
export function pipelineChange(boot: PipelineBootstrapPayload, edit: z.infer<typeof pipelineEditSchema>, deals: EntriesOf<'deal'>[]): PipelineChange {
  const current = boot.pipelines.find(p => p.id === edit.id);
  ensure(current && current.version === edit.version, 'Pipeline changed. Refresh before saving.');
  const old = boot.stages.filter(s => s.pipelineId === edit.id);
  const stages = edit.stages.map((s, i) => {
    ensure(!s.id || old.some(o => o.id === s.id), 'Unknown stage');
    ensure(!s.isWon || !s.isLost, 'A stage cannot be both won and lost');
    return { ...s, id: s.id ?? randomUUID(), pipelineId: edit.id, sortOrder: i + 1, probability: s.isWon ? 100 : s.isLost ? 0 : s.probability };
  });
  ensure(new Set(stages.map(s => s.id)).size === stages.length, 'Duplicate stage');
  ensure(
    ['open', 'won', 'lost'].every(state => stages.some(s => stageState(s) === state)),
    'Keep an open, won and lost stage',
  );
  const leads = boot.leads.filter(l => l.pipelineId === edit.id);
  const forms = boot.forms.filter(f => f.pipelineId === edit.id);
  if (edit.archived) {
    ensure(boot.pipeline.id !== edit.id, 'The default pipeline must stay active');
    ensure(
      !leads.some(l => l.status === 'open') && !forms.some(f => f.isActive) && !deals.some(d => d.deal.pipelineId === edit.id && !d.deal.closedAt),
      'Move open leads, deals and active forms before archiving',
    );
  }
  const replacements: Record<string, string> = {};
  for (const previous of old) {
    const kept = stages.find(s => s.id === previous.id);
    const mapped = kept ?? stages.find(s => s.id === edit.replacements[previous.id]);
    ensure(mapped, 'Choose a replacement for every retired stage');
    if (!kept) replacements[previous.id] = mapped.id;
    if (leads.some(l => l.stageId === previous.id) || forms.some(f => f.defaultStageId === previous.id) || deals.some(d => d.deal.stageId === previous.id)) {
      ensure(stageState(previous) === stageState(mapped), 'Keep the same outcome for stages in use');
    }
  }
  return { pipeline: { id: edit.id, version: current.version + 1, name: edit.name, archived: edit.archived }, stages, replacements };
}

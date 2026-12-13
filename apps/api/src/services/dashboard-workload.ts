import {
  localDay,
  type DashboardWorkload,
  type PmProjectDto,
  type PmTaskDto,
  type SalesActivityDto,
  type TimeEntryDto,
  type WorkspaceBootstrapPayload,
} from '@crm-studio/shared';

type Member = DashboardWorkload['members'][number];

export function projectWorkload(
  projects: PmProjectDto[],
  openTasks: PmTaskDto[],
  entries: TimeEntryDto[],
  members: WorkspaceBootstrapPayload['members'],
  today: string,
): DashboardWorkload {
  const through = new Date(Date.parse(today) + 14 * 86400000).toISOString().slice(0, 10);
  const result: DashboardWorkload = {
    through,
    risks: [],
    deadlines: [],
    members: [],
    billableMinutes: 0,
    nonBillableMinutes: 0,
    estimateMinutes: 0,
    missingEstimates: 0,
    openSubtasks: 0,
  };
  const names = new Map(members.map(m => [m.id, m.name]));
  const byMember = new Map<string | null, Member>();
  const member = (userId: string | null) => {
    let item = byMember.get(userId);
    if (!item) {
      item = {
        userId,
        name: userId ? (names.get(userId) ?? null) : null,
        tasks: 0,
        subtasks: 0,
        estimateMinutes: 0,
        missingEstimates: 0,
        billableMinutes: 0,
        nonBillableMinutes: 0,
      };
      byMember.set(userId, item);
    }
    return item;
  };

  // A task owns its estimate. Subtasks can have a different assignee, but
  // neither their assignments nor project membership multiply the estimate.
  const late = new Set<string>();
  for (const task of openTasks) {
    const row = member(task.assigneeId);
    row.tasks++;
    if (task.estimateMinutes == null) {
      row.missingEstimates++;
      result.missingEstimates++;
    } else {
      row.estimateMinutes += task.estimateMinutes;
      result.estimateMinutes += task.estimateMinutes;
    }
    function deadline(item: { id: string; title: string; dueDate: string | null }, kind: 'task' | 'subtask') {
      if (!item.dueDate || item.dueDate > today) return;
      if (item.dueDate < today) late.add(task.projectId);
      result.deadlines.push({ kind, id: item.id, name: item.title, parent: task.key, targetId: task.id, date: item.dueDate });
    }
    deadline(task, 'task');
    for (const sub of task.subtasks) {
      if (sub.isDone) continue;
      member(sub.assigneeId).subtasks++;
      result.openSubtasks++;
      deadline(sub, 'subtask');
    }
  }
  for (const project of projects) {
    const reasons: DashboardWorkload['risks'][number]['reasons'] = [];
    if (project.status === 'atrisk') reasons.push('flagged');
    if (project.dueDate && project.dueDate < today) reasons.push('project');
    let lateMilestone = false;
    for (const milestone of project.milestones) {
      if (milestone.completedAt || !milestone.dueDate || milestone.dueDate > through) continue;
      if (milestone.dueDate < today) lateMilestone = true;
      result.deadlines.push({ kind: 'milestone', id: milestone.id, name: milestone.name, parent: project.name, targetId: project.id, date: milestone.dueDate });
    }
    if (lateMilestone) reasons.push('milestone');
    if (late.has(project.id)) reasons.push('task');
    if (reasons.length) result.risks.push({ id: project.id, name: project.name, reasons });
  }
  result.deadlines.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  for (const entry of entries) {
    const key = entry.isBillable ? 'billableMinutes' : 'nonBillableMinutes';
    member(entry.userId)[key] += entry.durationMinutes;
    result[key] += entry.durationMinutes;
  }
  result.members = [...byMember.values()].sort((a, b) => b.tasks - a.tasks || b.subtasks - a.subtasks || (a.name ?? '').localeCompare(b.name ?? ''));
  return result;
}

// Lead activities keep their lead visibility even after conversion.
export function myMeetings(
  activities: SalesActivityDto[],
  userId: string,
  today: string,
  timeZone: string,
  leads: boolean,
  customers: boolean,
): DashboardWorkload['meetings'] {
  return activities
    .flatMap(a => {
      if (a.kind !== 'meeting' || a.status !== 'open' || a.ownerId !== userId || !(a.leadId ? leads : a.customerId && customers)) return [];
      if (localDay(new Date(a.dueAt), timeZone) !== today) return [];
      return [{ id: a.id, title: a.title, target: a.targetName, lead: !!a.leadId, targetId: a.leadId ?? a.customerId!, at: a.dueAt }];
    })
    .sort((a, b) => a.at.localeCompare(b.at));
}

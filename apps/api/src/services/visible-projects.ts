import type { WorkspaceBootstrapPayload } from '@crm-studio/shared';

// Match the private-project membership check used for sales opportunities.
// Apply this before stripping a role's project list, even for task-only readers.
export function visibleProjects(data: WorkspaceBootstrapPayload, userId: string, includeSelf = true): WorkspaceBootstrapPayload {
  // Resolve project access before redacting membership from the returned directory.
  const members = data.members.filter(m => m.status !== 'removed' && (m.role.key !== 'owner' || (includeSelf && m.id === userId)));
  const ids = new Set(members.map(m => m.id));
  const hidden = new Set(data.projects.filter(p => p.isPrivate && !p.memberIds.includes(userId)).map(p => p.id));
  data = {
    ...data,
    members,
    teams: data.teams.map(t => ({ ...t, memberIds: t.memberIds.filter(id => ids.has(id)) })),
    projects: data.projects.map(p => ({ ...p, memberIds: p.memberIds.filter(id => ids.has(id)) })),
  };
  if (!hidden.size) return data;
  const hiddenTasks = new Set(data.tasks.filter(task => hidden.has(task.projectId)).map(task => task.id));
  const visible = (entry: { entityType: string | null; entityId: string | null }) =>
    !entry.entityId || !((entry.entityType === 'project' && hidden.has(entry.entityId)) || (entry.entityType === 'task' && hiddenTasks.has(entry.entityId)));
  return {
    ...data,
    projects: data.projects.filter(project => !hidden.has(project.id)),
    tasks: data.tasks
      .filter(task => !hiddenTasks.has(task.id))
      .map(task => ({
        ...task,
        dependsOnTaskIds: task.dependsOnTaskIds?.filter(id => !hiddenTasks.has(id)),
      })),
    files: data.files.filter(file => !(file.projectId && hidden.has(file.projectId)) && !(file.taskId && hiddenTasks.has(file.taskId))),
    activity: data.activity.filter(entry => !(entry.projectId && hidden.has(entry.projectId)) && visible(entry)),
    notifications: data.notifications.filter(visible),
  };
}

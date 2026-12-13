import type { WorkspaceBootstrapPayload } from '@crm-studio/shared';

// Match the private-project membership check used for sales opportunities.
// Apply this before stripping a role's project list, even for task-only readers.
export function visibleProjects(data: WorkspaceBootstrapPayload, userId: string): WorkspaceBootstrapPayload {
  const hidden = new Set(data.projects.filter(p => p.isPrivate && !p.memberIds.includes(userId)).map(p => p.id));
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

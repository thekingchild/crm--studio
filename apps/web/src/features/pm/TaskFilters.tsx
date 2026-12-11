import { TASK_PRIORITIES, TASK_PRIORITY_META, TASK_STATUSES, TASK_STATUS_META, type PmTaskDto, type WorkspaceBootstrapPayload } from '@crm-studio/shared';

export const EMPTY_TASK_FILTERS = {
  search: '',
  project: '',
  assignee: '',
  status: '',
  priority: '',
  due: '',
};

export type TaskFiltersValue = typeof EMPTY_TASK_FILTERS;

export function workspaceToday(timezone: string): string {
  const options: Intl.DateTimeFormatOptions = { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' };
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat('en', options);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    formatter = new Intl.DateTimeFormat('en', { ...options, timeZone: 'UTC' });
  }
  const parts = formatter.formatToParts(new Date());
  return ['year', 'month', 'day'].map(kind => parts.find(part => part.type === kind)?.value).join('-');
}

export function calendarDay(date: string, days = 0): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function unresolvedDependencies(task: PmTaskDto, taskMap: ReadonlyMap<string, PmTaskDto>): PmTaskDto[] {
  return (task.dependsOnTaskIds ?? []).flatMap(id => {
    const dependency = taskMap.get(id);
    return dependency && dependency.status !== 'done' ? [dependency] : [];
  });
}

export function filterTasks(tasks: PmTaskDto[], filters: TaskFiltersValue, timezone: string): PmTaskDto[] {
  const query = filters.search.trim().toLowerCase();
  const today = workspaceToday(timezone);
  const nextWeek = calendarDay(today, 7);
  const taskMap = new Map(tasks.map(task => [task.id, task]));
  return tasks.filter(task => {
    if (task.isArchived || (query && !`${task.key} ${task.title}`.toLowerCase().includes(query))) return false;
    if (filters.project && task.projectId !== filters.project) return false;
    if (filters.assignee === 'unassigned' ? Boolean(task.assigneeId) : filters.assignee && task.assigneeId !== filters.assignee) return false;
    if (filters.priority && task.priority !== filters.priority) return false;
    if (filters.status === 'blocked') {
      if (task.status === 'done' || !unresolvedDependencies(task, taskMap).length) return false;
    } else if (filters.status && task.status !== filters.status) return false;
    if (filters.due === 'overdue') return Boolean(task.dueDate && task.dueDate < today && task.status !== 'done');
    if (filters.due === 'upcoming') return Boolean(task.dueDate && task.dueDate >= today && task.dueDate <= nextWeek && task.status !== 'done');
    if (filters.due === 'undated') return !task.startDate && !task.dueDate;
    return true;
  });
}

export function TaskFilters({
  data,
  value,
  onChange,
  fixedProject,
  onlyMine,
}: {
  data: WorkspaceBootstrapPayload;
  value: TaskFiltersValue;
  onChange: (next: TaskFiltersValue) => void;
  fixedProject?: boolean;
  onlyMine?: boolean;
}) {
  const change = (field: keyof TaskFiltersValue, next: string) => onChange({ ...value, [field]: next });
  return (
    <div className="task-filters" role="group" aria-label="Task filters">
      <input
        className="input"
        type="search"
        aria-label="Search tasks"
        placeholder="Search tasks…"
        value={value.search}
        onChange={event => change('search', event.target.value)}
      />
      {!fixedProject && (
        <select className="input" aria-label="Filter by project" value={value.project} onChange={event => change('project', event.target.value)}>
          <option value="">All projects</option>
          {data.projects
            .filter(project => !project.isArchived)
            .map(project => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
        </select>
      )}
      {!onlyMine && (
        <select className="input" aria-label="Filter by assignee" value={value.assignee} onChange={event => change('assignee', event.target.value)}>
          <option value="">All assignees</option>
          <option value="unassigned">Unassigned</option>
          {data.members.map(member => (
            <option key={member.id} value={member.id}>
              {member.name}
            </option>
          ))}
        </select>
      )}
      <select className="input" aria-label="Filter by status" value={value.status} onChange={event => change('status', event.target.value)}>
        <option value="">All statuses</option>
        {TASK_STATUSES.map(status => (
          <option key={status} value={status}>
            {TASK_STATUS_META[status].name}
          </option>
        ))}
        <option value="blocked">Blocked by a dependency</option>
      </select>
      <select className="input" aria-label="Filter by priority" value={value.priority} onChange={event => change('priority', event.target.value)}>
        <option value="">All priorities</option>
        {TASK_PRIORITIES.map(priority => (
          <option key={priority} value={priority}>
            {TASK_PRIORITY_META[priority].name}
          </option>
        ))}
      </select>
      <select className="input" aria-label="Filter by due date" value={value.due} onChange={event => change('due', event.target.value)}>
        <option value="">All dates</option>
        <option value="overdue">Overdue</option>
        <option value="upcoming">Due in the next 7 days</option>
        <option value="undated">Undated</option>
      </select>
      {Object.values(value).some(Boolean) && (
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => onChange(EMPTY_TASK_FILTERS)}>
          Clear filters
        </button>
      )}
    </div>
  );
}

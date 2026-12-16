import { useCalendarReminders } from '../reminders/Schedule.js';
import { BoardMove } from '../../components/BoardMove.js';
import {
  Activity,
  Archive,
  Calendar as CalendarIcon,
  ChartGantt,
  ChevronLeft,
  ChevronRight,
  Clock,
  FolderKanban,
  LayoutDashboard,
  List,
  MessageSquare,
  Paperclip,
  Plus,
  Receipt,
  SquareKanban,
  Star,
  Table2,
} from 'lucide-react';
import { useState, type DragEvent } from 'react';
import {
  LABEL_META,
  normalizeProjectPortalVisibility,
  PROJECT_PORTAL_VISIBILITY_KEYS,
  PROJECT_STATUSES,
  PROJECT_STATUS_META,
  TASK_STATUSES,
  TASK_STATUS_META,
  type PmProjectDto,
  type PmTaskDto,
  type ProjectStatus,
  type TaskStatus,
  type WorkspaceBootstrapPayload,
} from '@crm-studio/shared';
import {
  Avatar,
  AvatarStack,
  DueBadge,
  EmptyState,
  formatRelativeTime,
  PriorityIcon,
  ProgressBar,
  ProjectIcon,
  ProjectStatusBadge,
  StatusIcon,
} from '../../components/ui.js';
import { ProjectFinancialsTab, ProjectTimesheetsTab } from '../crm/ProjectFinancialsTab.js';
import { ProjectReviews } from './ProjectReviews.js';
import { useAuth } from '../auth/AuthContext.js';
import { ProjectFilesTab } from './ProjectFilesTab.js';
import { useEngagementMutations, useProjectDiscussions } from '../engagement/useEngagement.js';
import type { ActiveModal } from './Modals.js';
import { usePmMutations } from './useWorkspace.js';
import { EMPTY_TASK_FILTERS, TaskFilters, filterTasks } from './TaskFilters.js';
import { TimelineView } from './ProjectTimeline.js';

export const PROJECT_TABS = [
  ['overview', 'Overview', LayoutDashboard],
  ['board', 'Board', SquareKanban],
  ['list', 'List', List],
  ['table', 'Table', Table2],
  ['calendar', 'Calendar', CalendarIcon],
  ['timeline', 'Timeline', ChartGantt],
  ['timesheets', 'Timesheets', Clock],
  ['financials', 'Expenses & Profit', Receipt],
  ['files', 'Files', Paperclip],
  ['activity', 'Activity', Activity],
] as const;

export type ProjectTab = (typeof PROJECT_TABS)[number][0];

export function BoardView({
  tasks,
  data,
  projectId,
  onOpenTask,
  onOpenModal,
}: {
  tasks: PmTaskDto[];
  data: WorkspaceBootstrapPayload;
  projectId?: string;
  onOpenTask: (id: string) => void;
  onOpenModal: (modal: ActiveModal) => void;
}) {
  const mut = usePmMutations();
  const { can } = useAuth();
  const canMove = can('tasks:write');
  const [dragTaskId, setDragTaskId] = useState<string | null>(null);
  const [overStatus, setOverStatus] = useState<TaskStatus | null>(null);
  const memberMap = new Map(data.members.map(m => [m.id, m]));

  function onDropColumn(e: DragEvent, targetStatus: TaskStatus) {
    e.preventDefault();
    const id = e.dataTransfer.getData('text/plain') || dragTaskId;
    setDragTaskId(null);
    setOverStatus(null);
    if (!id) return;
    const t = tasks.find(x => x.id === id);
    if (canMove && !mut.updateTask.isPending && t && t.status !== targetStatus) {
      mut.updateTask.mutate({ id, patch: { status: targetStatus } });
    }
  }

  return (
    <>
      {canMove && tasks.length > 0 && (
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', padding: '0 var(--gutter)' }}>
          <BoardMove
            item="task"
            rows={tasks.map(t => ({ id: t.id, name: t.key + ' · ' + t.title, column: t.status }))}
            columns={TASK_STATUSES.map(id => ({ id, name: TASK_STATUS_META[id].name }))}
            busy={mut.updateTask.isPending}
            move={(id, status) => mut.updateTask.mutateAsync({ id, patch: { status } })}
          />
        </div>
      )}
      <div className="board-wrap">
        <div className="board">
          {TASK_STATUSES.map(status => {
            const colTasks = tasks.filter(t => t.status === status);
            return (
              <section
                key={status}
                className={`bcol ${overStatus === status ? 'drop-over' : ''}`}
                onDragOver={e => {
                  e.preventDefault();
                  setOverStatus(status);
                }}
                onDragLeave={() => setOverStatus(null)}
                onDrop={e => onDropColumn(e, status)}
              >
                <div className="bcol-h">
                  <StatusIcon status={status} size={14} />
                  <span className="bcol-t">{TASK_STATUS_META[status].name}</span>
                  <span className="ct">{colTasks.length}</span>
                  <span className="sp" />
                  <button
                    type="button"
                    className="ibtn ibtn-xs"
                    onClick={() => onOpenModal({ type: 'newTask', projectId })}
                    aria-label={`Add task to ${TASK_STATUS_META[status].name}`}
                  >
                    <Plus size={13} />
                  </button>
                </div>
                <div className="bcol-b">
                  {colTasks.map(t => {
                    const doneSubs = t.subtasks.filter(s => s.isDone).length;
                    return (
                      <article
                        key={t.id}
                        className="card"
                        draggable={canMove && !mut.updateTask.isPending}
                        onDragStart={e => {
                          setDragTaskId(t.id);
                          e.dataTransfer.setData('text/plain', t.id);
                        }}
                        onDragEnd={() => {
                          setDragTaskId(null);
                          setOverStatus(null);
                        }}
                        onClick={() => onOpenTask(t.id)}
                      >
                        <div className="row" style={{ gap: 6, marginBottom: 6 }}>
                          <span className="k">{t.key}</span>
                          <span className="sp" />
                          <PriorityIcon priority={t.priority} size={13} />
                        </div>
                        <button type="button" className="ctitle" style={{ textAlign: 'left' }}>
                          {t.title}
                        </button>
                        {t.labels.length > 0 && (
                          <div className="row" style={{ gap: 4, flexWrap: 'wrap', marginTop: 6 }}>
                            {t.labels.map(lbl => {
                              const meta = LABEL_META[lbl];
                              return (
                                <span key={lbl} className="lbl" style={{ ['--c' as string]: meta?.color ?? 'var(--gray)' }}>
                                  <i />
                                  {meta?.name ?? lbl}
                                </span>
                              );
                            })}
                          </div>
                        )}
                        <div className="cfoot">
                          <DueBadge dueDate={t.dueDate} done={t.status === 'done'} />
                          {t.subtasks.length > 0 && (
                            <span className="faint" style={{ fontSize: 11.5 }}>
                              {doneSubs}/{t.subtasks.length}
                            </span>
                          )}
                          {t.commentCount > 0 && (
                            <span className="row faint" style={{ gap: 3, fontSize: 11.5 }}>
                              <MessageSquare size={11} />
                              {t.commentCount}
                            </span>
                          )}
                          <span className="sp" />
                          <Avatar member={t.assigneeId ? memberMap.get(t.assigneeId) : null} sizeClass="xs" />
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      </div>
    </>
  );
}

export function ListView({ tasks, data, onOpenTask }: { tasks: PmTaskDto[]; data: WorkspaceBootstrapPayload; onOpenTask: (id: string) => void }) {
  const mut = usePmMutations();
  const memberMap = new Map(data.members.map(m => [m.id, m]));
  const projectMap = new Map(data.projects.map(p => [p.id, p]));

  return (
    <div className="list-wrap">
      {TASK_STATUSES.map(status => {
        const group = tasks.filter(t => t.status === status);
        if (group.length === 0) return null;
        return (
          <section key={status} className="grp">
            <div className="grp-h">
              <StatusIcon status={status} size={14} />
              <strong>{TASK_STATUS_META[status].name}</strong>
              <span className="ct">{group.length}</span>
            </div>
            <div className="grp-b">
              {group.map(t => {
                const proj = projectMap.get(t.projectId);
                return (
                  <div key={t.id} className="trow" onClick={() => onOpenTask(t.id)} role="button" tabIndex={0}>
                    <button
                      type="button"
                      className="ibtn ibtn-xs"
                      onClick={e => {
                        e.stopPropagation();
                        mut.updateTask.mutate({ id: t.id, patch: { status: t.status === 'done' ? 'todo' : 'done' } });
                      }}
                      aria-label="Toggle done"
                    >
                      <StatusIcon status={t.status} size={15} />
                    </button>
                    <span className="k">{t.key}</span>
                    <span className={`tt trunc ${t.status === 'done' ? 'done' : ''}`}>{t.title}</span>
                    <span className="sp" />
                    {proj && <span className="badge hide-m">{proj.key}</span>}
                    <PriorityIcon priority={t.priority} size={13} />
                    <DueBadge dueDate={t.dueDate} done={t.status === 'done'} />
                    <Avatar member={t.assigneeId ? memberMap.get(t.assigneeId) : null} sizeClass="xs" />
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}

export function TableView({ tasks, data, onOpenTask }: { tasks: PmTaskDto[]; data: WorkspaceBootstrapPayload; onOpenTask: (id: string) => void }) {
  const memberMap = new Map(data.members.map(m => [m.id, m]));
  const projectMap = new Map(data.projects.map(p => [p.id, p]));

  return (
    <div style={{ padding: '0 var(--gutter) 28px', overflowX: 'auto' }}>
      <div className="panel" style={{ overflowX: 'auto' }}>
        <table className="perm-t" style={{ minWidth: 760 }}>
          <thead>
            <tr>
              <th style={{ paddingLeft: 14, textAlign: 'left' }}>Key</th>
              <th style={{ textAlign: 'left' }}>Title</th>
              <th style={{ textAlign: 'left' }}>Project</th>
              <th style={{ textAlign: 'left' }}>Status</th>
              <th style={{ textAlign: 'left' }}>Priority</th>
              <th style={{ textAlign: 'left' }}>Assignee</th>
              <th style={{ textAlign: 'left' }}>Due</th>
            </tr>
          </thead>
          <tbody>
            {tasks.map(t => (
              <tr key={t.id} style={{ cursor: 'pointer' }} onClick={() => onOpenTask(t.id)}>
                <td style={{ paddingLeft: 14, textAlign: 'left' }}>
                  <code>{t.key}</code>
                </td>
                <td style={{ textAlign: 'left', fontWeight: 500 }}>{t.title}</td>
                <td style={{ textAlign: 'left' }} className="muted">
                  {projectMap.get(t.projectId)?.name ?? '—'}
                </td>
                <td style={{ textAlign: 'left' }}>
                  <span className="row" style={{ gap: 6 }}>
                    <StatusIcon status={t.status} size={13} />
                    {TASK_STATUS_META[t.status].name}
                  </span>
                </td>
                <td style={{ textAlign: 'left' }}>
                  <PriorityIcon priority={t.priority} size={13} />
                </td>
                <td style={{ textAlign: 'left' }}>
                  <div className="row" style={{ gap: 6 }}>
                    <Avatar member={t.assigneeId ? memberMap.get(t.assigneeId) : null} sizeClass="xs" />
                    <span>{t.assigneeId ? memberMap.get(t.assigneeId)?.name : 'Unassigned'}</span>
                  </div>
                </td>
                <td style={{ textAlign: 'left' }}>
                  <DueBadge dueDate={t.dueDate} done={t.status === 'done'} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function CalendarView({
  tasks,
  onOpenTask,
  openReminder,
}: {
  openReminder?: (id: string) => void;
  tasks: PmTaskDto[];
  onOpenTask: (id: string) => void;
}) {
  const [cursor, setCursor] = useState(() => {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  });

  const year = cursor.getUTCFullYear();
  const month = cursor.getUTCMonth();
  const firstDay = new Date(Date.UTC(year, month, 1));
  const startOffset = (firstDay.getUTCDay() + 6) % 7; // Monday start
  const cells: Date[] = [];
  for (let i = 0; i < 42; i++) {
    cells.push(new Date(Date.UTC(year, month, 1 - startOffset + i)));
  }

  const calendar = useCalendarReminders(cells[0]!, !!openReminder);
  const label = cursor.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const todayIso = new Date().toISOString().slice(0, 10);

  return (
    <div style={{ padding: '0 var(--gutter) 28px' }}>
      <div className="row" style={{ marginBottom: 12, gap: 8 }}>
        <button type="button" className="ibtn ibtn-sm" onClick={() => setCursor(new Date(Date.UTC(year, month - 1, 1)))} aria-label="Previous month">
          <ChevronLeft size={15} />
        </button>
        <strong style={{ minWidth: 150, textAlign: 'center' }}>{label}</strong>
        <button type="button" className="ibtn ibtn-sm" onClick={() => setCursor(new Date(Date.UTC(year, month + 1, 1)))} aria-label="Next month">
          <ChevronRight size={15} />
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => {
            const now = new Date();
            setCursor(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)));
          }}
        >
          Today
        </button>
      </div>

      <div className="panel" style={{ overflow: 'hidden' }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', borderBottom: '1px solid var(--border)' }}>
          {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => (
            <div key={d} style={{ padding: '8px 10px', fontSize: 11.5, fontWeight: 600, color: 'var(--text-3)' }}>
              {d}
            </div>
          ))}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))' }}>
          {cells.map(date => {
            const iso = date.toISOString().slice(0, 10);
            const inMonth = date.getUTCMonth() === month;
            const dayTasks = tasks.filter(t => t.dueDate === iso);
            return (
              <div
                key={iso}
                style={{
                  minHeight: 92,
                  padding: 8,
                  borderRight: '1px solid var(--divider)',
                  borderBottom: '1px solid var(--divider)',
                  background: iso === todayIso ? 'var(--accent-soft)' : inMonth ? 'var(--surface)' : 'var(--sunken)',
                }}
              >
                <div style={{ fontSize: 12, fontWeight: iso === todayIso ? 700 : 500, color: inMonth ? 'var(--text)' : 'var(--text-4)', marginBottom: 4 }}>
                  {date.getUTCDate()}
                </div>
                <div className="col" style={{ gap: 4 }}>
                  {calendar.get(iso)?.map(r => (
                    <button
                      key={r.id}
                      className="trunc"
                      style={{ background: 'var(--accent-soft)', color: 'var(--accent)', borderRadius: 5, textAlign: 'left', padding: '3px 5px', fontSize: 12 }}
                      title={r.title}
                      onClick={() => openReminder?.(r.id)}
                    >
                      {r.title}
                    </button>
                  ))}
                  {dayTasks.slice(0, 3).map(t => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => onOpenTask(t.id)}
                      className="row trunc"
                      style={{
                        gap: 4,
                        padding: '2px 5px',
                        borderRadius: 4,
                        background: 'var(--surface-2)',
                        fontSize: 11.5,
                        textAlign: 'left',
                      }}
                    >
                      <StatusIcon status={t.status} size={11} />
                      <span className="trunc">{t.title}</span>
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export { TimelineView } from './ProjectTimeline.js';

export function ProjectDetailPage({
  project,
  tab,
  data,
  initialTimeEntryId,
  onSelectTab,
  onOpenTask,
  onOpenModal,
}: {
  project: PmProjectDto;
  tab: ProjectTab;
  data: WorkspaceBootstrapPayload;
  initialTimeEntryId?: string;
  onSelectTab: (tab: ProjectTab) => void;
  onOpenTask: (id: string) => void;
  onOpenModal: (modal: ActiveModal) => void;
}) {
  const mut = usePmMutations();
  const engMut = useEngagementMutations();
  const discussionsQuery = useProjectDiscussions(project.id, tab === 'overview' && Boolean(project.customerId));
  const [discBody, setDiscBody] = useState('');
  const [taskFilters, setTaskFilters] = useState(EMPTY_TASK_FILTERS);
  const [selectedMilestoneId, setSelectedMilestoneId] = useState<string>(() =>
    typeof window === 'undefined' ? '' : (new URLSearchParams(window.location.search).get('milestone') ?? ''),
  );
  const selectedMilestone = project.milestones.find(milestone => milestone.id === selectedMilestoneId);
  const { can } = useAuth();
  const portalVis = normalizeProjectPortalVisibility(project.portalVisibility);
  const memberMap = new Map(data.members.map(m => [m.id, m]));
  const projectTasks = data.tasks.filter(t => t.projectId === project.id && !t.isArchived);
  const doneCount = projectTasks.filter(t => t.status === 'done').length;
  const visibleTasks = filterTasks(data.tasks, { ...taskFilters, project: project.id }, data.workspace.timezone);
  const summaryFilters = [
    { label: 'Overdue tasks', filter: { due: 'overdue' } },
    { label: 'Blocked tasks', filter: { status: 'blocked' } },
    { label: 'Due in 7 days', filter: { due: 'upcoming' } },
  ];
  const pct = projectTasks.length ? Math.round((doneCount / projectTasks.length) * 100) : 0;
  const projectActivity = data.activity.filter(a => a.projectId === project.id);

  return (
    <div className="page flush">
      <div className="proj-h">
        <div className="t">
          <ProjectIcon project={project} large />
          <h1>{project.name}</h1>
          <button
            type="button"
            className="ibtn ibtn-sm"
            onClick={() => mut.updateProject.mutate({ id: project.id, patch: { isFavorite: !project.isFavorite } })}
            style={{ color: project.isFavorite ? 'var(--amber)' : undefined }}
            aria-label="Toggle favorite"
          >
            <Star size={15} />
          </button>
          <select
            className="input"
            style={{ width: 'auto', height: 26, fontSize: 12 }}
            value={project.status}
            onChange={e => mut.updateProject.mutate({ id: project.id, patch: { status: e.target.value as ProjectStatus } })}
            aria-label="Project status"
          >
            {PROJECT_STATUSES.map(st => (
              <option key={st} value={st}>
                {PROJECT_STATUS_META[st].name}
              </option>
            ))}
          </select>
          <span className="sp" />
          <div className="row" style={{ gap: 6 }}>
            <AvatarStack ids={project.memberIds} membersMap={memberMap} />
            <button type="button" className="btn btn-primary btn-sm" onClick={() => onOpenModal({ type: 'newTask', projectId: project.id })}>
              <Plus size={13} /> New task
            </button>
            <button
              type="button"
              className="ibtn ibtn-sm"
              onClick={() => mut.updateProject.mutate({ id: project.id, patch: { isArchived: !project.isArchived } })}
              title={project.isArchived ? 'Restore project' : 'Archive project'}
              aria-label="Archive project"
            >
              <Archive size={15} />
            </button>
          </div>
        </div>

        <nav className="tabs" aria-label="Project views">
          {PROJECT_TABS.map(([key, label, Icon]) => (
            <button
              key={key}
              type="button"
              className={`tab ${tab === key ? 'on' : ''}`}
              aria-current={tab === key ? 'page' : undefined}
              onClick={() => onSelectTab(key)}
            >
              <Icon size={14} />
              {label}
            </button>
          ))}
        </nav>
      </div>

      <div className="pbody" style={{ paddingTop: 14 }}>
        {['board', 'list', 'table', 'calendar', 'timeline'].includes(tab) && (
          <TaskFilters data={data} value={taskFilters} onChange={setTaskFilters} fixedProject />
        )}

        {tab === 'overview' && (
          <div className="page" style={{ paddingTop: 8 }}>
            <div className="grid2">
              <div className="stack">
                <section className="panel">
                  <div className="panel-h">
                    <h2>About this project</h2>
                    <ProjectStatusBadge status={project.status} />
                  </div>
                  <div className="panel-b col" style={{ gap: 12 }}>
                    <p style={{ margin: 0, color: 'var(--text-2)' }}>{project.description || 'No description yet.'}</p>
                    <div className="row" style={{ gap: 12 }}>
                      <span className="muted">Completion</span>
                      <div className="grow">
                        <ProgressBar value={pct} />
                      </div>
                      <strong>{pct}%</strong>
                    </div>
                    <div className="project-task-summary">
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => {
                          setTaskFilters({ ...EMPTY_TASK_FILTERS, status: 'done' });
                          onSelectTab('list');
                        }}
                      >
                        {doneCount}/{projectTasks.length} completed
                      </button>
                      {summaryFilters.map(({ label, filter }) => (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          key={label}
                          onClick={() => {
                            setTaskFilters({ ...EMPTY_TASK_FILTERS, ...filter });
                            onSelectTab('list');
                          }}
                        >
                          {filterTasks(data.tasks, { ...EMPTY_TASK_FILTERS, ...filter, project: project.id }, data.workspace.timezone).length}{' '}
                          {label.toLowerCase()}
                        </button>
                      ))}
                    </div>
                    <div className="row" style={{ gap: 10 }}>
                      <span className="badge">Key: {project.key}</span>
                      <span className="badge">Billing: {project.billingType.replaceAll('_', ' ')}</span>
                      {project.dueDate && <DueBadge dueDate={project.dueDate} />}
                    </div>
                  </div>
                </section>

                <section className="panel">
                  <div className="panel-h">
                    <h2>Milestones</h2>
                    <span className="faint">{project.milestones.length}</span>
                  </div>
                  <div className="panel-b col" style={{ gap: 8 }}>
                    {project.milestones.length === 0 ? (
                      <span className="muted">No milestones yet.</span>
                    ) : (
                      project.milestones.map(ms => (
                        <div key={ms.id} className="row" style={{ gap: 10 }}>
                          {ms.dueDate ? (
                            <button
                              type="button"
                              className="link"
                              onClick={() => {
                                setSelectedMilestoneId(ms.id);
                                onSelectTab('timeline');
                              }}
                            >
                              {ms.name}
                            </button>
                          ) : (
                            <span>{ms.name}</span>
                          )}
                          <span className="sp" />
                          <DueBadge dueDate={ms.dueDate} done={Boolean(ms.completedAt)} />
                        </div>
                      ))
                    )}
                  </div>
                </section>
                {project.customerId && !project.isArchived && can('projects:read') && can('customers:read') && (
                  <ProjectReviews
                    key={project.id}
                    projectId={project.id}
                    milestones={project.milestones}
                    visibility={portalVis}
                    canWrite={can('projects:write')}
                  />
                )}
              </div>

              <div className="stack" style={{ alignSelf: 'start' }}>
                <section className="panel">
                  <div className="panel-h">
                    <h2>Project Members</h2>
                    <span className="faint">{project.memberIds.length}</span>
                  </div>
                  <div className="panel-b col" style={{ gap: 10 }}>
                    {project.memberIds.map(id => {
                      const m = memberMap.get(id);
                      if (!m) return null;
                      return (
                        <div key={id} className="row" style={{ gap: 10 }}>
                          <Avatar member={m} sizeClass="md" />
                          <div className="col">
                            <strong style={{ fontWeight: 500 }}>{m.name}</strong>
                            <span className="faint" style={{ fontSize: 12 }}>
                              {m.title || m.email}
                            </span>
                          </div>
                          <span className="sp" />
                          <span className="badge">{m.role.name}</span>
                        </div>
                      );
                    })}
                  </div>
                </section>

                {project.customerId && (
                  <section className="panel">
                    <div className="panel-h">
                      <h2>Client Portal Visibility</h2>
                    </div>
                    <div className="panel-b col" style={{ gap: 8 }}>
                      {PROJECT_PORTAL_VISIBILITY_KEYS.map(key => (
                        <label key={key} className="row" style={{ gap: 8, fontSize: 13 }}>
                          <input
                            type="checkbox"
                            checked={portalVis[key]}
                            onChange={e =>
                              engMut.updateProjectPortalVisibility.mutate({
                                projectId: project.id,
                                body: { [key]: e.target.checked },
                              })
                            }
                          />
                          <span>{key.replace(/([A-Z])/g, ' $1').replace(/^./, s => s.toUpperCase())}</span>
                        </label>
                      ))}
                      <div style={{ paddingTop: 10, marginTop: 6, borderTop: '1px solid var(--border)' }} className="col">
                        <strong style={{ fontSize: 12.5, marginBottom: 6 }}>
                          Client Portal Discussions ({discussionsQuery.data?.discussions.length ?? 0})
                        </strong>
                        <div className="col" style={{ gap: 6, marginBottom: 8 }}>
                          {(discussionsQuery.data?.discussions ?? []).map(d => (
                            <div key={d.id} style={{ padding: '6px 8px', borderRadius: 6, background: 'var(--surface-2)', fontSize: 12.5 }}>
                              <strong>{d.authorName}</strong> <span className="badge">{d.authorType}</span>
                              <div style={{ marginTop: 2 }}>{d.body}</div>
                            </div>
                          ))}
                        </div>
                        <form
                          className="row"
                          style={{ gap: 6 }}
                          onSubmit={e => {
                            e.preventDefault();
                            if (!discBody.trim()) return;
                            engMut.postProjectDiscussion.mutate(
                              { projectId: project.id, body: discBody.trim(), visibleToClient: true },
                              { onSuccess: () => setDiscBody('') },
                            );
                          }}
                        >
                          <input
                            className="input grow"
                            placeholder="Post a client-visible update…"
                            value={discBody}
                            onChange={e => setDiscBody(e.target.value)}
                          />
                          <button type="submit" className="btn btn-secondary btn-sm">
                            Post
                          </button>
                        </form>
                      </div>
                    </div>
                  </section>
                )}
              </div>
            </div>
          </div>
        )}

        {tab === 'board' &&
          (visibleTasks.length === 0 ? (
            <EmptyState
              icon={<FolderKanban size={20} />}
              title="No tasks yet"
              text="Create the first task to populate this Kanban board."
              action={
                <button type="button" className="btn btn-primary btn-sm" onClick={() => onOpenModal({ type: 'newTask', projectId: project.id })}>
                  <Plus size={14} /> New task
                </button>
              }
            />
          ) : (
            <BoardView tasks={visibleTasks} data={data} projectId={project.id} onOpenTask={onOpenTask} onOpenModal={onOpenModal} />
          ))}

        {tab === 'list' &&
          (visibleTasks.length === 0 ? (
            <EmptyState icon={<List size={20} />} title="No matching tasks" text="Clear filters or add a task to this project." />
          ) : (
            <ListView tasks={visibleTasks} data={data} onOpenTask={onOpenTask} />
          ))}

        {tab === 'table' && <TableView tasks={visibleTasks} data={data} onOpenTask={onOpenTask} />}
        {tab === 'calendar' && <CalendarView tasks={visibleTasks} onOpenTask={onOpenTask} />}
        {tab === 'timeline' && (
          <TimelineView
            key={`${project.id}:${selectedMilestoneId ?? ''}`}
            tasks={visibleTasks}
            relatedTasks={data.tasks}
            milestones={project.milestones}
            timezone={data.workspace.timezone}
            selectedMilestone={selectedMilestone}
            onOpenTask={onOpenTask}
          />
        )}
        {tab === 'timesheets' && <ProjectTimesheetsTab project={project} data={data} initialEntryId={initialTimeEntryId} />}
        {tab === 'financials' && <ProjectFinancialsTab project={project} data={data} />}

        {tab === 'files' && <ProjectFilesTab projectId={project.id} />}

        {tab === 'activity' && (
          <div className="page" style={{ paddingTop: 8 }}>
            <section className="panel">
              <div className="panel-h">
                <h2>Project Activity</h2>
                <span className="faint">{projectActivity.length}</span>
              </div>
              <div className="panel-b col" style={{ gap: 10 }}>
                {projectActivity.length === 0 ? (
                  <span className="muted">No recent activity for this project.</span>
                ) : (
                  projectActivity.map(a => {
                    const actor = a.actorId ? memberMap.get(a.actorId) : null;
                    return (
                      <div key={a.id} className="row" style={{ gap: 10 }}>
                        <Avatar member={actor} sizeClass="sm" />
                        <span>
                          <strong>{actor?.name ?? 'System'}</strong> {a.verb} {typeof a.metadataJson.key === 'string' && <code>{a.metadataJson.key}</code>}{' '}
                          {typeof a.metadataJson.title === 'string' && a.metadataJson.title}
                        </span>
                        <span className="sp" />
                        <span className="faint" style={{ fontSize: 12 }}>
                          {formatRelativeTime(a.createdAt)}
                        </span>
                      </div>
                    );
                  })
                )}
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}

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
import { useEngagementMutations, useProjectDiscussions } from '../engagement/useEngagement.js';
import type { ActiveModal } from './Modals.js';
import { usePmMutations } from './useWorkspace.js';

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
    if (t && t.status !== targetStatus) {
      mut.updateTask.mutate({ id, patch: { status: targetStatus } });
    }
  }

  return (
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
                      draggable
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
                      <div className="ctitle">{t.title}</div>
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

export function CalendarView({ tasks, onOpenTask }: { tasks: PmTaskDto[]; onOpenTask: (id: string) => void }) {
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

export function TimelineView({ tasks, onOpenTask }: { tasks: PmTaskDto[]; onOpenTask: (id: string) => void }) {
  const dated = tasks.filter(t => t.startDate || t.dueDate);
  const startBase = new Date();
  startBase.setUTCDate(startBase.getUTCDate() - 7);
  const totalDays = 35;

  function offsetPct(isoDate: string | null, fallbackDays: number): number {
    if (!isoDate) return Math.max(0, Math.min(95, (fallbackDays / totalDays) * 100));
    const diff = (new Date(isoDate + 'T00:00:00Z').getTime() - startBase.getTime()) / 86_400_000;
    return Math.max(0, Math.min(95, (diff / totalDays) * 100));
  }

  return (
    <div style={{ padding: '0 var(--gutter) 28px' }}>
      <div className="panel">
        <div className="panel-h">
          <h2>5-Week Timeline</h2>
          <span className="faint">{dated.length} scheduled tasks</span>
        </div>
        {dated.length === 0 ? (
          <EmptyState icon={<ChartGantt size={20} />} title="No scheduled tasks" text="Add start or due dates to tasks to plot them on the timeline." />
        ) : (
          <div className="col">
            {dated.map(t => {
              const left = offsetPct(t.startDate ?? t.dueDate, 7);
              const right = offsetPct(t.dueDate ?? t.startDate, 12);
              const width = Math.max(8, right - left + 4);
              return (
                <div
                  key={t.id}
                  onClick={() => onOpenTask(t.id)}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '240px 1fr',
                    alignItems: 'center',
                    padding: '10px 14px',
                    borderBottom: '1px solid var(--divider)',
                    cursor: 'pointer',
                  }}
                >
                  <div className="row trunc" style={{ gap: 8, paddingRight: 12 }}>
                    <StatusIcon status={t.status} size={13} />
                    <span className="trunc" style={{ fontSize: 13 }}>
                      {t.title}
                    </span>
                  </div>
                  <div style={{ position: 'relative', height: 22, background: 'var(--surface-2)', borderRadius: 6 }}>
                    <div
                      style={{
                        position: 'absolute',
                        left: `${left}%`,
                        width: `${Math.min(width, 100 - left)}%`,
                        top: 2,
                        bottom: 2,
                        borderRadius: 4,
                        background: 'var(--accent)',
                        color: 'var(--on-accent)',
                        fontSize: 11,
                        padding: '0 6px',
                        display: 'flex',
                        alignItems: 'center',
                        overflow: 'hidden',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {t.key}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

export function ProjectDetailPage({
  project,
  tab,
  data,
  onSelectTab,
  onOpenTask,
  onOpenModal,
}: {
  project: PmProjectDto;
  tab: ProjectTab;
  data: WorkspaceBootstrapPayload;
  onSelectTab: (tab: ProjectTab) => void;
  onOpenTask: (id: string) => void;
  onOpenModal: (modal: ActiveModal) => void;
}) {
  const mut = usePmMutations();
  const engMut = useEngagementMutations();
  const discussionsQuery = useProjectDiscussions(project.id, tab === 'overview' && Boolean(project.customerId));
  const [discBody, setDiscBody] = useState('');
  const portalVis = normalizeProjectPortalVisibility(project.portalVisibility);
  const memberMap = new Map(data.members.map(m => [m.id, m]));
  const projectTasks = data.tasks.filter(t => t.projectId === project.id && !t.isArchived);
  const doneCount = projectTasks.filter(t => t.status === 'done').length;
  const pct = projectTasks.length ? Math.round((doneCount / projectTasks.length) * 100) : 0;
  const projectFiles = data.files.filter(f => f.projectId === project.id);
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
                          <strong>{ms.name}</strong>
                          <span className="sp" />
                          <DueBadge dueDate={ms.dueDate} done={Boolean(ms.completedAt)} />
                        </div>
                      ))
                    )}
                  </div>
                </section>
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
          (projectTasks.length === 0 ? (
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
            <BoardView tasks={projectTasks} data={data} projectId={project.id} onOpenTask={onOpenTask} onOpenModal={onOpenModal} />
          ))}

        {tab === 'list' &&
          (projectTasks.length === 0 ? (
            <EmptyState icon={<List size={20} />} title="No tasks in this project" text="Add a task to track work here." />
          ) : (
            <ListView tasks={projectTasks} data={data} onOpenTask={onOpenTask} />
          ))}

        {tab === 'table' && <TableView tasks={projectTasks} data={data} onOpenTask={onOpenTask} />}
        {tab === 'calendar' && <CalendarView tasks={projectTasks} onOpenTask={onOpenTask} />}
        {tab === 'timeline' && <TimelineView tasks={projectTasks} onOpenTask={onOpenTask} />}
        {tab === 'timesheets' && <ProjectTimesheetsTab project={project} data={data} />}
        {tab === 'financials' && <ProjectFinancialsTab project={project} data={data} />}

        {tab === 'files' && (
          <div className="page" style={{ paddingTop: 8 }}>
            {projectFiles.length === 0 ? (
              <EmptyState
                icon={<Paperclip size={20} />}
                title="No files attached yet"
                text="Project deliverables, contracts, and invoice PDFs will appear here."
              />
            ) : (
              <div className="pgrid">
                {projectFiles.map(f => (
                  <div key={f.id} className="pcard">
                    <strong>{f.name}</strong>
                    <span className="faint" style={{ fontSize: 12 }}>
                      {Math.round(f.sizeBytes / 1024)} KB
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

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

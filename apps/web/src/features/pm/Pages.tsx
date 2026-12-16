import { memberCapacity, MemberLimit } from './MemberLimit.js';
import { AccentPicker } from '../../components/AccentPicker.js';
import { DemoSettings } from '../auth/DemoSettings.js';
import { AssistantSettings } from './TaskAssistant.js';
import { SignInPanel } from '../auth/SignInPanel.js';
import { RecordAccessPanel } from '../platform/RecordAccessPanel.js';
import { ReminderList } from '../crm/Activities.js';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { QRCodeSVG } from 'qrcode.react';
import {
  Activity,
  Archive,
  Bell,
  Building2,
  CheckCircle2,
  Code2,
  CreditCard,
  Database,
  DatabaseBackup,
  FileSpreadsheet,
  FolderKanban,
  Globe,
  HardDrive,
  Inbox,
  KeyRound,
  LifeBuoy,
  ListChecks,
  Monitor,
  Moon,
  Palette,
  Plus,
  Receipt,
  RotateCcw,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  Star,
  Sun,
  UserPlus,
  Users,
  Webhook,
  Zap,
} from 'lucide-react';
import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from 'react';
import { CURRENCY_META, type UserAccentKey, type WorkspaceAccent, type WorkspaceBootstrapPayload } from '@crm-studio/shared';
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
  useToast,
} from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';
import type { ActiveModal } from './Modals.js';
import { ListView, TableView } from './ProjectViews.js';
import { useLocale } from '../../components/Localization.js';
import { TaskFilters, filterTasks, type TaskFiltersValue } from './TaskFilters.js';
import { BOOTSTRAP_KEY, useInboxNotifications, usePmMutations } from './useWorkspace.js';

const BrokeragePage = lazy(() => import('../brokerage/BrokeragePage.js').then(m => ({ default: m.BrokeragePage })));
const BillingSettingsSection = lazy(() => import('../billing/BillingSettingsSection.js').then(m => ({ default: m.BillingSettingsSection })));
const NotificationSettingsSection = lazy(() =>
  import('../notifications/NotificationSettingsSection.js').then(m => ({ default: m.NotificationSettingsSection })),
);
const PaymentSettingsSection = lazy(() => import('../payments/PaymentSettingsSection.js').then(m => ({ default: m.PaymentSettingsSection })));
const DataTransferSection = lazy(() => import('../platform/DataTransferSection.js').then(m => ({ default: m.DataTransferSection })));
const DeveloperSettingsSection = lazy(() => import('../platform/DeveloperSettingsSection.js').then(m => ({ default: m.DeveloperSettingsSection })));
const CustomFieldsSettingsSection = lazy(() => import('../platform/CustomFieldsSettingsSection.js').then(m => ({ default: m.CustomFieldsSettingsSection })));
const AutomationsSettingsSection = lazy(() => import('../platform/AutomationsSettingsSection.js').then(m => ({ default: m.AutomationsSettingsSection })));
const DepartmentsSettingsPanel = lazy(() => import('../helpdesk/DepartmentsSettingsPanel.js').then(m => ({ default: m.DepartmentsSettingsPanel })));
const CredentialSettings = lazy(() => import('../platform/CredentialSettings.js'));
const PrivacySettings = lazy(() => import('../platform/PrivacySettings.js'));
const LogRetentionSettingsSection = lazy(() => import('../platform/LogRetentionSettingsSection.js').then(m => ({ default: m.LogRetentionSettingsSection })));
const CustomCodeSettingsSection = lazy(() => import('../platform/CustomCodeSettingsSection.js').then(m => ({ default: m.CustomCodeSettingsSection })));
const PerfexMigrationSection = lazy(() => import('../platform/PerfexMigrationSection.js').then(m => ({ default: m.PerfexMigrationSection })));
const RolesSettingsSection = lazy(() => import('../auth/RolesSettingsSection.js').then(m => ({ default: m.RolesSettingsSection })));
const SecurityAccessSettingsSection = lazy(() => import('../auth/SecurityAccessSettingsSection.js').then(m => ({ default: m.SecurityAccessSettingsSection })));
const SystemHealthSection = lazy(() => import('../platform/SystemHealthSection.js'));
const BackupRestoreSection = lazy(() => import('../platform/BackupRestoreSection.js').then(m => ({ default: m.BackupRestoreSection })));

export type AccentKey = UserAccentKey;
export type ThemeMode = 'light' | 'dark' | 'system';

export function HomePage({
  data,
  onNavigate,
  onOpenTask,
  onOpenModal,
}: {
  data: WorkspaceBootstrapPayload;
  onNavigate: (route: string, params?: Record<string, string>) => void;
  onOpenTask: (id: string) => void;
  onOpenModal: (m: ActiveModal) => void;
}) {
  const { session } = useAuth();
  const meId = session?.user.id;
  const activeProjects = data.projects.filter(p => !p.isArchived);
  const activeTasks = data.tasks.filter(t => !t.isArchived);
  const myOpenTasks = activeTasks.filter(t => t.assigneeId === meId && t.status !== 'done');
  const completedCount = activeTasks.filter(t => t.status === 'done').length;
  const memberMap = new Map(data.members.map(m => [m.id, m]));

  return (
    <div className="page">
      <div className="ph">
        <div>
          <h1>Good day, {session?.user.name.split(' ')[0]}</h1>
          <p>
            {myOpenTasks.length} open tasks assigned to you · {activeProjects.length} active projects in {data.workspace.name}.
          </p>
        </div>
        <div className="acts">
          <button type="button" className="btn btn-secondary" onClick={() => onOpenModal({ type: 'newProject' })}>
            <Plus size={14} /> New project
          </button>
          <button type="button" className="btn btn-primary" onClick={() => onOpenModal({ type: 'newTask' })}>
            <Plus size={14} /> New task
          </button>
        </div>
      </div>

      <div className="stats" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12, marginBottom: 18 }}>
        <div className="panel stat" style={{ padding: 14 }}>
          <div className="faint" style={{ fontSize: 12 }}>
            Active projects
          </div>
          <div className="v" style={{ fontSize: 24, fontWeight: 600, marginTop: 4 }}>
            {activeProjects.length}
          </div>
        </div>
        <div className="panel stat" style={{ padding: 14 }}>
          <div className="faint" style={{ fontSize: 12 }}>
            Open tasks
          </div>
          <div className="v" style={{ fontSize: 24, fontWeight: 600, marginTop: 4 }}>
            {activeTasks.filter(t => t.status !== 'done').length}
          </div>
        </div>
        <div className="panel stat" style={{ padding: 14 }}>
          <div className="faint" style={{ fontSize: 12 }}>
            Assigned to me
          </div>
          <div className="v" style={{ fontSize: 24, fontWeight: 600, marginTop: 4 }}>
            {myOpenTasks.length}
          </div>
        </div>
        <div className="panel stat" style={{ padding: 14 }}>
          <div className="faint" style={{ fontSize: 12 }}>
            Completed tasks
          </div>
          <div className="v" style={{ fontSize: 24, fontWeight: 600, marginTop: 4 }}>
            {completedCount}
          </div>
        </div>
      </div>

      <div className="grid2">
        <div className="stack">
          <section className="panel">
            <div className="panel-h">
              <h2>My upcoming tasks</h2>
              <button type="button" className="link" style={{ fontSize: 12 }} onClick={() => onNavigate('mytasks')}>
                View all
              </button>
            </div>
            {myOpenTasks.length === 0 ? (
              <div className="panel-b muted">You&apos;re all caught up.</div>
            ) : (
              myOpenTasks.slice(0, 6).map(t => (
                <div key={t.id} className="mini" onClick={() => onOpenTask(t.id)} role="button" tabIndex={0}>
                  <StatusIcon status={t.status} size={14} />
                  <span className="k">{t.key}</span>
                  <span className="tt trunc">{t.title}</span>
                  <span className="sp" />
                  <PriorityIcon priority={t.priority} size={13} />
                  <DueBadge dueDate={t.dueDate} />
                </div>
              ))
            )}
          </section>

          <section className="panel">
            <div className="panel-h">
              <h2>Active projects</h2>
              <button type="button" className="link" style={{ fontSize: 12 }} onClick={() => onNavigate('projects')}>
                All projects
              </button>
            </div>
            {activeProjects.length === 0 ? (
              <div className="panel-b muted">No projects yet. Create one to get started.</div>
            ) : (
              activeProjects.slice(0, 5).map(p => {
                const pts = activeTasks.filter(t => t.projectId === p.id);
                const pct = pts.length ? Math.round((pts.filter(t => t.status === 'done').length / pts.length) * 100) : 0;
                return (
                  <div key={p.id} className="mini" onClick={() => onNavigate('project', { id: p.id, tab: 'board' })} role="button" tabIndex={0}>
                    <ProjectIcon project={p} />
                    <span className="tt trunc">{p.name}</span>
                    <ProjectStatusBadge status={p.status} />
                    <div className="row" style={{ width: 96 }}>
                      <ProgressBar value={pct} />
                    </div>
                  </div>
                );
              })
            )}
          </section>
        </div>

        <section className="panel" style={{ alignSelf: 'start' }}>
          <div className="panel-h">
            <h2>Recent activity</h2>
            <button type="button" className="link" style={{ fontSize: 12 }} onClick={() => onNavigate('activity')}>
              Full log
            </button>
          </div>
          <div className="panel-b col" style={{ gap: 10 }}>
            {data.activity.length === 0 ? (
              <span className="muted">No activity recorded yet.</span>
            ) : (
              data.activity.slice(0, 8).map(a => {
                const actor = a.actorId ? memberMap.get(a.actorId) : null;
                return (
                  <div key={a.id} className="row" style={{ gap: 10, fontSize: 13 }}>
                    <Avatar member={actor} sizeClass="xs" />
                    <span className="grow">
                      <strong>{actor?.name ?? 'System'}</strong> {a.verb} {typeof a.metadataJson.key === 'string' && <code>{a.metadataJson.key}</code>}{' '}
                      {typeof a.metadataJson.name === 'string' && a.metadataJson.name}
                    </span>
                    <span className="faint" style={{ fontSize: 11.5 }}>
                      {formatRelativeTime(a.createdAt)}
                    </span>
                  </div>
                );
              })
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

export function InboxPage({ unreadCount }: { unreadCount?: number }) {
  const mut = usePmMutations();
  const [onlyUnread, setOnlyUnread] = useState(false);
  const [page, setPage] = useState(1);
  const query = useInboxNotifications(page, onlyUnread);
  const items = query.data?.notifications ?? [];
  const marking = mut.markNotifRead.isPending || mut.markAllNotifsRead.isPending;

  function changeFilter(unread: boolean) {
    setOnlyUnread(unread);
    setPage(1);
  }

  return (
    <div className="page">
      <div className="ph">
        <div>
          <ReminderList />
          <h1>Inbox</h1>
          <p aria-live="polite">
            {unreadCount === undefined ? 'Workspace notifications' : `${unreadCount} unread ${unreadCount === 1 ? 'notification' : 'notifications'}`}
          </p>
        </div>
        <div className="acts">
          <div className="seg">
            <button type="button" className={!onlyUnread ? 'on' : ''} aria-pressed={!onlyUnread} onClick={() => changeFilter(false)}>
              All
            </button>
            <button type="button" className={onlyUnread ? 'on' : ''} aria-pressed={onlyUnread} onClick={() => changeFilter(true)}>
              Unread
            </button>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={marking || !unreadCount}
            onClick={() => mut.markAllNotifsRead.mutate(undefined, { onSuccess: () => setPage(1) })}
          >
            Mark all read
          </button>
        </div>
      </div>

      <section className="panel">
        {query.isPending ? (
          <div className="panel-b muted" role="status">
            Loading notifications…
          </div>
        ) : query.isError ? (
          <div className="panel-b row wrap" role="alert">
            Couldn't refresh notifications.{' '}
            <button className="btn btn-secondary btn-sm" onClick={() => void query.refetch()}>
              Retry
            </button>
          </div>
        ) : items.length === 0 ? (
          <EmptyState
            icon={<Inbox size={20} />}
            title={onlyUnread ? 'No unread notifications on this page' : 'No notifications on this page'}
            text={page === 1 ? 'Workspace alerts will appear here.' : 'Use Previous to see earlier pages.'}
          />
        ) : (
          items.map(n => (
            <div key={n.id} className="mini inbox-notification">
              <div className="col record-summary" style={{ gap: 2 }}>
                <strong style={{ fontWeight: n.isRead ? 500 : 600 }}>{n.title}</strong>
                {n.entityType === 'reminder' && <a href={'/reminders?id=' + n.entityId}>Open reminder</a>}
                {n.entityType === 'expense' && <a href="/expenses?review=1">Open approval inbox</a>}
                {n.body && (
                  <span className="muted" style={{ fontSize: 12.5 }}>
                    {n.body}
                  </span>
                )}
              </div>
              <div className="record-actions">
                <time className="faint" style={{ fontSize: 12 }} dateTime={n.createdAt}>
                  {formatRelativeTime(n.createdAt)}
                </time>
                {!n.isRead && (
                  <button
                    className="btn btn-secondary btn-sm"
                    type="button"
                    disabled={marking}
                    aria-label={`Mark read: ${n.title}`}
                    onClick={() => mut.markNotifRead.mutate(n.id)}
                  >
                    Mark read
                  </button>
                )}
              </div>
            </div>
          ))
        )}
      </section>
      {(page > 1 || query.data?.hasMore) && (
        <nav className="row inbox-pagination" aria-label="Inbox pages">
          <button type="button" className="btn btn-secondary btn-sm" disabled={page === 1 || query.isPending || marking} onClick={() => setPage(p => p - 1)}>
            Previous
          </button>
          <span className="muted">Page {page}</span>
          <button type="button" className="btn btn-secondary btn-sm" disabled={!query.data?.hasMore || marking} onClick={() => setPage(p => p + 1)}>
            Next
          </button>
        </nav>
      )}
    </div>
  );
}

export function MyTasksPage({
  data,
  onOpenTask,
  onOpenModal,
  filters,
  onFiltersChange,
}: {
  data: WorkspaceBootstrapPayload;
  onOpenTask: (id: string) => void;
  onOpenModal: (m: ActiveModal) => void;
  filters: TaskFiltersValue;
  onFiltersChange: (value: TaskFiltersValue) => void;
}) {
  const { session } = useAuth();
  const [view, setView] = useState<'list' | 'table'>('list');
  const myTasks = filterTasks(data.tasks, { ...filters, assignee: session?.user.id ?? '' }, data.workspace.timezone);

  return (
    <div className="page flush">
      <div className="page" style={{ paddingBottom: 12 }}>
        <div className="ph" style={{ marginBottom: 0 }}>
          <div>
            <h1>My Tasks</h1>
            <p>{myTasks.length} tasks assigned to you across all projects</p>
          </div>
          <div className="acts">
            <div className="seg">
              <button type="button" className={view === 'list' ? 'on' : ''} onClick={() => setView('list')}>
                List
              </button>
              <button type="button" className={view === 'table' ? 'on' : ''} onClick={() => setView('table')}>
                Table
              </button>
            </div>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => onOpenModal({ type: 'newTask' })}>
              <Plus size={13} /> New task
            </button>
          </div>
        </div>
      </div>

      <TaskFilters data={data} value={filters} onChange={onFiltersChange} onlyMine />
      {myTasks.length === 0 ? (
        <EmptyState icon={<CheckCircle2 size={20} />} title="No matching tasks" text="Clear filters or assign a task to yourself." />
      ) : view === 'list' ? (
        <ListView tasks={myTasks} data={data} onOpenTask={onOpenTask} />
      ) : (
        <TableView tasks={myTasks} data={data} onOpenTask={onOpenTask} />
      )}
    </div>
  );
}

export function AllTasksPage({
  data,
  onOpenTask,
  onOpenModal,
  filters,
  onFiltersChange,
}: {
  data: WorkspaceBootstrapPayload;
  onOpenTask: (id: string) => void;
  onOpenModal: (m: ActiveModal) => void;
  filters: TaskFiltersValue;
  onFiltersChange: (value: TaskFiltersValue) => void;
}) {
  const tasks = filterTasks(data.tasks, filters, data.workspace.timezone);

  return (
    <div className="page flush">
      <div className="page" style={{ paddingBottom: 12 }}>
        <div className="ph" style={{ marginBottom: 12 }}>
          <div>
            <h1>All Tasks</h1>
            <p>
              {tasks.length} active tasks across {data.workspace.name}
            </p>
          </div>
          <div className="acts">
            <button type="button" className="btn btn-primary btn-sm" onClick={() => onOpenModal({ type: 'newTask' })}>
              <Plus size={13} /> New task
            </button>
          </div>
        </div>
      </div>
      <TaskFilters data={data} value={filters} onChange={onFiltersChange} />
      {tasks.length === 0 ? (
        <EmptyState icon={<ListChecks size={20} />} title="No matching tasks" text="Try clearing your search or creating a new task." />
      ) : (
        <ListView tasks={tasks} data={data} onOpenTask={onOpenTask} />
      )}
    </div>
  );
}

export function ProjectsPage({
  data,
  onNavigate,
  onOpenModal,
}: {
  data: WorkspaceBootstrapPayload;
  onNavigate: (route: string, params?: Record<string, string>) => void;
  onOpenModal: (m: ActiveModal) => void;
}) {
  const [q, setQ] = useState('');
  const memberMap = new Map(data.members.map(m => [m.id, m]));
  const projs = data.projects.filter(
    p => !p.isArchived && (!q || p.name.toLowerCase().includes(q.toLowerCase()) || p.key.toLowerCase().includes(q.toLowerCase())),
  );

  return (
    <div className="page wide">
      <div className="ph">
        <div>
          <h1>Projects</h1>
          <p>{projs.length} active projects</p>
        </div>
        <div className="acts">
          <input className="input" style={{ width: 220 }} placeholder="Search projects…" value={q} onChange={e => setQ(e.target.value)} />
          <button type="button" className="btn btn-primary" onClick={() => onOpenModal({ type: 'newProject' })}>
            <Plus size={14} /> New project
          </button>
        </div>
      </div>

      {projs.length === 0 ? (
        <EmptyState
          icon={<FolderKanban size={20} />}
          title="No projects yet"
          text="Organize client deliverables, tasks, milestones, and billable hours in projects."
          action={
            <button type="button" className="btn btn-primary btn-sm" onClick={() => onOpenModal({ type: 'newProject' })}>
              <Plus size={14} /> Create project
            </button>
          }
        />
      ) : (
        <div className="pgrid">
          {projs.map(p => {
            const pts = data.tasks.filter(t => t.projectId === p.id && !t.isArchived);
            const pct = pts.length ? Math.round((pts.filter(t => t.status === 'done').length / pts.length) * 100) : 0;
            return (
              <div key={p.id} className="pcard" onClick={() => onNavigate('project', { id: p.id, tab: 'board' })} role="link" tabIndex={0}>
                <div className="row" style={{ gap: 8 }}>
                  <ProjectIcon project={p} />
                  <strong style={{ fontWeight: 600, fontSize: 14 }}>{p.name}</strong>
                  <span className="sp" />
                  {p.isFavorite && <Star size={13} style={{ color: 'var(--amber)' }} />}
                </div>
                <div className="desc">{p.description || 'No description provided.'}</div>
                <div className="row" style={{ gap: 8, marginTop: 8 }}>
                  <ProgressBar value={pct} />
                  <span className="faint" style={{ fontSize: 12 }}>
                    {pct}%
                  </span>
                </div>
                <div className="foot">
                  <ProjectStatusBadge status={p.status} />
                  <span className="badge">{p.key}</span>
                  <span className="sp" />
                  <AvatarStack ids={p.memberIds} membersMap={memberMap} max={4} />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function MembersPage({ data, onOpenModal }: { data: WorkspaceBootstrapPayload; onOpenModal: (m: ActiveModal) => void }) {
  const { can, session } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const capacity = memberCapacity(data);
  const manageLogins = !session?.demoVisitor && can('members:manage');
  const [changing, setChanging] = useState(false);
  async function changeAccess(id: string, name: string, action: 'Remove' | 'Suspend' | 'Restore') {
    if (
      !window.confirm(
        action +
          ' ' +
          name +
          '? ' +
          (action === 'Remove'
            ? 'This permanently removes their login and personal profile. Historical records stay intact.'
            : action === 'Suspend'
              ? 'All sessions will end.'
              : 'Sign-in will be enabled.'),
      )
    )
      return;
    setChanging(true);
    try {
      await apiFetch(
        '/api/v1/members/' + id,
        action === 'Remove' ? { method: 'DELETE' } : { method: 'PATCH', body: JSON.stringify({ status: action === 'Suspend' ? 'deactivated' : 'active' }) },
      );
      await qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY });
      await qc.invalidateQueries({ queryKey: ['workspace-roles'] });
      toast('Member access updated');
    } catch (e) {
      void qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY });
      toast(e instanceof Error ? e.message : 'Could not change access');
    } finally {
      setChanging(false);
    }
  }
  const [tab, setTab] = useState<'members' | 'teams' | 'roles'>('members');
  const rolesQuery = useQuery<{ roles: Array<{ id: string; key: string; name: string; permissions: string[] }> }>({
    queryKey: ['workspace-roles'],
    queryFn: () => apiFetch('/api/v1/roles'),
  });
  const memberMap = new Map(data.members.map(m => [m.id, m]));

  async function changeRole(memberId: string, roleId: string) {
    try {
      await apiFetch(`/api/v1/members/${memberId}/role`, { method: 'PATCH', body: JSON.stringify({ roleId }) });
      void qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY });
      toast('Member role updated');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to update role');
    }
  }

  const allRoles = rolesQuery.data?.roles ?? [];

  return (
    <div className="page wide">
      <div className="ph">
        <div>
          <h1>Members & Teams</h1>
          <p>
            {data.members.length} people in {data.workspace.name}
          </p>
        </div>
        <div className="acts">
          {can('members:manage') && (
            <>
              <button type="button" className="btn btn-secondary" onClick={() => onOpenModal({ type: 'newTeam' })}>
                <Plus size={14} /> New team
              </button>
              {manageLogins && (
                <button type="button" className="btn btn-primary" disabled={capacity.full} onClick={() => onOpenModal({ type: 'inviteMember' })}>
                  <UserPlus size={14} /> Add member
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {manageLogins && <MemberLimit key={capacity.limit ?? 'unlimited'} capacity={capacity} owner={session?.user.role.key === 'owner'} />}
      <div className="tabs" style={{ marginBottom: 14 }}>
        <button type="button" className={`tab ${tab === 'members' ? 'on' : ''}`} onClick={() => setTab('members')}>
          Members
        </button>
        <button type="button" className={`tab ${tab === 'teams' ? 'on' : ''}`} onClick={() => setTab('teams')}>
          Teams
        </button>
        <button type="button" className={`tab ${tab === 'roles' ? 'on' : ''}`} onClick={() => setTab('roles')}>
          Roles & Permissions
        </button>
      </div>

      {tab === 'members' && (
        <div className="panel" style={{ overflowX: 'auto' }}>
          <table className="perm-t" style={{ minWidth: 740 }}>
            <thead>
              <tr>
                <th style={{ paddingLeft: 14, textAlign: 'left' }}>Member</th>
                <th style={{ textAlign: 'left' }}>Title</th>
                <th style={{ textAlign: 'left' }}>Role</th>
                <th style={{ textAlign: 'left' }}>Status</th>
              </tr>
            </thead>
            <tbody>
              {data.members.map(m => (
                <tr key={m.id}>
                  <td style={{ paddingLeft: 14, textAlign: 'left' }}>
                    <div className="row" style={{ gap: 10 }}>
                      <Avatar member={m} sizeClass="md" />
                      <div className="col">
                        <strong style={{ fontWeight: 500 }}>{m.name}</strong>
                        <span className="faint" style={{ fontSize: 12 }}>
                          {m.email}
                        </span>
                      </div>
                    </div>
                  </td>
                  <td style={{ textAlign: 'left' }} className="muted">
                    {m.title || '—'}
                  </td>
                  <td style={{ textAlign: 'left' }}>
                    {manageLogins && m.id !== session?.user.id && m.role.key !== 'owner' && allRoles.length > 0 ? (
                      <select
                        className="input"
                        style={{ width: 'auto', height: 28, fontSize: 12.5 }}
                        value={m.role.id}
                        onChange={e => void changeRole(m.id, e.target.value)}
                      >
                        {allRoles
                          .filter(r => r.key !== 'owner')
                          .map(r => (
                            <option key={r.id} value={r.id}>
                              {r.name}
                            </option>
                          ))}
                      </select>
                    ) : (
                      <span className="badge">{m.role.name}</span>
                    )}
                  </td>
                  <td style={{ textAlign: 'left' }}>
                    <span className={`badge ${m.status === 'active' ? 'green' : 'amber'}`}>
                      <span className="dot" />
                      {m.status === 'deactivated' ? 'Suspended' : m.status}
                    </span>
                    {manageLogins && m.id !== session?.user.id && m.role.key !== 'owner' && (
                      <>
                        <button
                          className="btn btn-sm btn-secondary"
                          disabled={changing || (capacity.full && m.status === 'deactivated')}
                          onClick={() => void changeAccess(m.id, m.name, m.status === 'deactivated' ? 'Restore' : 'Suspend')}
                        >
                          {m.status === 'deactivated' ? 'Restore' : 'Suspend'}
                        </button>
                        <button className="btn btn-sm btn-ghost" disabled={changing} onClick={() => void changeAccess(m.id, m.name, 'Remove')}>
                          Remove
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'teams' &&
        (data.teams.length === 0 ? (
          <EmptyState icon={<Users size={20} />} title="No teams yet" text="Group members by department (Sales, Design, Engineering, Finance)." />
        ) : (
          <div className="pgrid">
            {data.teams.map(t => (
              <div key={t.id} className="pcard">
                <div className="row" style={{ gap: 8 }}>
                  <span className="picon" style={{ ['--c' as string]: t.color }}>
                    <Users size={14} />
                  </span>
                  <strong style={{ fontWeight: 600 }}>{t.name}</strong>
                </div>
                <div className="desc">{t.description || 'Workspace team'}</div>
                <div className="foot">
                  <span className="faint">{t.memberIds.length} members</span>
                  <span className="sp" />
                  <AvatarStack ids={t.memberIds} membersMap={memberMap} />
                </div>
              </div>
            ))}
          </div>
        ))}

      {tab === 'roles' && (
        <Suspense
          fallback={
            <div className="muted" style={{ padding: 16 }}>
              Loading roles &amp; permissions…
            </div>
          }
        >
          <RolesSettingsSection />
        </Suspense>
      )}
    </div>
  );
}

export function ActivityPage({ data }: { data: WorkspaceBootstrapPayload }) {
  const memberMap = new Map(data.members.map(m => [m.id, m]));
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [actorType, setActorType] = useState('');
  const [entityType, setEntityType] = useState('');

  const logsQuery = useQuery<{
    items: Array<{
      id: string;
      actorId: string | null;
      actorName: string;
      actorType: string;
      verb: string;
      entityType: string;
      entityId: string | null;
      metadata: Record<string, unknown>;
      createdAt: string;
    }>;
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
  }>({
    queryKey: ['logs', 'activity', page, search, actorType, entityType],
    queryFn: () => {
      const qs = new URLSearchParams({ page: String(page), pageSize: '40' });
      if (search.trim()) qs.set('search', search.trim());
      if (actorType) qs.set('actorType', actorType);
      if (entityType) qs.set('entityType', entityType);
      return apiFetch(`/api/v1/logs/activity?${qs}`);
    },
  });

  const items = logsQuery.data?.items ?? [];
  const total = logsQuery.data?.total ?? 0;
  const totalPages = logsQuery.data?.totalPages ?? 1;

  return (
    <div className="page">
      <div className="ph">
        <div>
          <h1>Activity &amp; Audit Trail</h1>
          <p>
            Searchable, paginated audit trail across {data.workspace.name} ({total.toLocaleString()} total entries)
          </p>
        </div>
      </div>

      <div className="row" style={{ gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
        <input
          className="input grow"
          style={{ maxWidth: 320 }}
          placeholder="Search action, entity, or metadata…"
          value={search}
          onChange={e => {
            setSearch(e.target.value);
            setPage(1);
          }}
        />
        <select
          className="input"
          style={{ width: 160 }}
          value={actorType}
          onChange={e => {
            setActorType(e.target.value);
            setPage(1);
          }}
        >
          <option value="">All actor types</option>
          <option value="user">Staff User</option>
          <option value="client">Client Portal</option>
          <option value="api_key">API Key</option>
          <option value="mcp_agent">MCP Agent</option>
          <option value="system">System</option>
        </select>
        <input
          className="input"
          style={{ width: 170 }}
          placeholder="Entity (e.g. invoice, task)"
          value={entityType}
          onChange={e => {
            setEntityType(e.target.value);
            setPage(1);
          }}
        />
      </div>

      <section className="panel">
        <div className="panel-b col" style={{ gap: 12 }}>
          {logsQuery.isLoading ? (
            <div className="muted" style={{ padding: 16 }}>
              Loading activity logs…
            </div>
          ) : items.length === 0 ? (
            <EmptyState icon={<Activity size={20} />} title="No matching activity" text="Actions performed by team members and integrations appear here." />
          ) : (
            items.map(a => {
              const actor = a.actorId ? memberMap.get(a.actorId) : null;
              return (
                <div key={a.id} className="row" style={{ gap: 10, paddingBottom: 10, borderBottom: '1px solid var(--divider)' }}>
                  <Avatar member={actor} sizeClass="sm" />
                  <span className="grow" style={{ fontSize: 13 }}>
                    <strong>{actor?.name ?? a.actorName ?? 'System'}</strong> {a.verb}{' '}
                    <span className="badge" style={{ marginLeft: 4 }}>
                      {a.entityType}
                    </span>{' '}
                    {typeof a.metadata.key === 'string' && <code>{a.metadata.key}</code>} {typeof a.metadata.title === 'string' && a.metadata.title}{' '}
                    {typeof a.metadata.name === 'string' && a.metadata.name} {typeof a.metadata.customerName === 'string' && `(${a.metadata.customerName})`}
                  </span>
                  <span className="badge">{a.actorType}</span>
                  <span className="faint" style={{ fontSize: 12, whiteSpace: 'nowrap' }} title={new Date(a.createdAt).toLocaleString()}>
                    {formatRelativeTime(a.createdAt)}
                  </span>
                </div>
              );
            })
          )}
        </div>
        {totalPages > 1 && (
          <div className="row" style={{ padding: '10px 16px', borderTop: '1px solid var(--border)', justifyContent: 'space-between' }}>
            <span className="faint" style={{ fontSize: 12 }}>
              Page {page} of {totalPages} ({total.toLocaleString()} records)
            </span>
            <div className="row" style={{ gap: 6 }}>
              <button type="button" className="btn btn-secondary btn-sm" disabled={page <= 1} onClick={() => setPage(p => Math.max(1, p - 1))}>
                Previous
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={page >= totalPages}
                onClick={() => setPage(p => Math.min(totalPages, p + 1))}
              >
                Next
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

export function ArchivePage({ data }: { data: WorkspaceBootstrapPayload }) {
  const mut = usePmMutations();
  const archivedProjects = data.projects.filter(p => p.isArchived);
  const archivedTasks = data.tasks.filter(t => t.isArchived);

  return (
    <div className="page">
      <div className="ph">
        <div>
          <h1>Archive</h1>
          <p>
            {archivedProjects.length} projects · {archivedTasks.length} tasks archived
          </p>
        </div>
      </div>

      {archivedProjects.length === 0 && archivedTasks.length === 0 ? (
        <section className="panel">
          <EmptyState icon={<Archive size={20} />} title="Archive is empty" text="Archived projects and tasks can be restored here at any time." />
        </section>
      ) : (
        <div className="stack">
          {archivedProjects.length > 0 && (
            <section className="panel">
              <div className="panel-h">
                <h2>Archived Projects</h2>
              </div>
              {archivedProjects.map(p => (
                <div key={p.id} className="mini">
                  <ProjectIcon project={p} />
                  <span className="tt">{p.name}</span>
                  <span className="sp" />
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => mut.updateProject.mutate({ id: p.id, patch: { isArchived: false } })}
                  >
                    <RotateCcw size={13} /> Restore
                  </button>
                </div>
              ))}
            </section>
          )}
          {archivedTasks.length > 0 && (
            <section className="panel">
              <div className="panel-h">
                <h2>Archived Tasks</h2>
              </div>
              {archivedTasks.map(t => (
                <div key={t.id} className="mini">
                  <span className="k">{t.key}</span>
                  <span className="tt">{t.title}</span>
                  <span className="sp" />
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => mut.updateTask.mutate({ id: t.id, patch: { isArchived: false } })}>
                    <RotateCcw size={13} /> Restore
                  </button>
                </div>
              ))}
            </section>
          )}
        </div>
      )}
    </div>
  );
}

export type SettingsSectionKey =
  | 'modules'
  | 'workspace'
  | 'appearance'
  | 'security'
  | 'access'
  | 'roles'
  | 'billing'
  | 'integrations'
  | 'notifications'
  | 'helpdesk'
  | 'custom_fields'
  | 'automations'
  | 'custom_code'
  | 'developer'
  | 'health'
  | 'backup'
  | 'logs'
  | 'credentials'
  | 'privacy'
  | 'data'
  | 'migration';

const VALID_SETTINGS_SECTIONS = new Set<SettingsSectionKey>([
  'modules',
  'workspace',
  'appearance',
  'security',
  'access',
  'roles',
  'billing',
  'integrations',
  'notifications',
  'helpdesk',
  'custom_fields',
  'automations',
  'custom_code',
  'developer',
  'health',
  'backup',
  'logs',
  'credentials',
  'privacy',
  'data',
  'migration',
]);

export function SettingsPage({
  data,
  theme,
  accent,
  initialSection,
  onSectionChange,
  onChangeTheme,
  onChangeAccent,
}: {
  data: WorkspaceBootstrapPayload;
  theme: ThemeMode;
  accent: AccentKey;
  initialSection?: string;
  onSectionChange?: (section: SettingsSectionKey) => void;
  onChangeTheme: (t: ThemeMode) => void;
  onChangeAccent: (a: AccentKey) => void;
}) {
  const { session, can, refresh, setSession } = useAuth();
  const [savingColor, setSavingColor] = useState(false);
  async function saveColor(accent: WorkspaceAccent) {
    if (!session || savingColor) return;
    setSavingColor(true);
    try {
      await apiFetch('/api/v1/auth/workspace-accent', { method: 'PUT', body: JSON.stringify({ accent }) });
      setSession({ ...session, workspace: { ...session.workspace, accent } });
      toast('Workspace color saved');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not save workspace color');
    } finally {
      setSavingColor(false);
    }
  }
  const { t } = useLocale();
  const { toast } = useToast();
  const mut = usePmMutations();
  const canReviewPrivacy =
    ['owner', 'admin'].includes(session?.user.role.key ?? '') &&
    can('security:manage') &&
    can('customers:read') &&
    can('customers:write') &&
    can('invoices:read');
  const resolvedInitial: SettingsSectionKey = session?.demoVisitor
    ? 'appearance'
    : initialSection && VALID_SETTINGS_SECTIONS.has(initialSection as SettingsSectionKey)
      ? (initialSection as SettingsSectionKey)
      : 'workspace';
  const [sec, setSecState] = useState<SettingsSectionKey>(resolvedInitial);

  useEffect(() => {
    if (!session?.demoVisitor && initialSection && VALID_SETTINGS_SECTIONS.has(initialSection as SettingsSectionKey)) {
      setSecState(initialSection as SettingsSectionKey);
    }
  }, [initialSection]);

  function setSec(next: SettingsSectionKey) {
    setSecState(next);
    onSectionChange?.(next);
  }

  // Workspace form
  const [wsName, setWsName] = useState(data.workspace.name);
  const [wsCurrency, setWsCurrency] = useState(data.workspace.defaultCurrency);
  const [wsTimezone, setWsTimezone] = useState(data.workspace.timezone);

  // 2FA TOTP enrollment state
  const [totpSecret, setTotpSecret] = useState<string | null>(null);
  const [totpUri, setTotpUri] = useState<string | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [disablePw, setDisablePw] = useState('');

  // Active Sessions state
  interface ActiveSessionRow {
    id: string;
    ipAddress: string | null;
    userAgent: string | null;
    createdAt: string;
    expiresAt: string;
    isCurrent: boolean;
  }
  const [sessions, setSessions] = useState<ActiveSessionRow[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);

  async function loadSessions() {
    setSessionsLoading(true);
    try {
      const res = await apiFetch<{ sessions: ActiveSessionRow[] }>('/api/v1/auth/sessions');
      setSessions(res.sessions);
    } catch {
      /* ignore */
    } finally {
      setSessionsLoading(false);
    }
  }

  async function revokeSession(id: string) {
    try {
      await apiFetch(`/api/v1/auth/sessions/${id}`, { method: 'DELETE' });
      setSessions(prev => prev.filter(s => s.id !== id));
      toast('Session revoked');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to revoke session');
    }
  }

  async function revokeOtherSessions() {
    try {
      const res = await apiFetch<{ revokedCount: number }>('/api/v1/auth/sessions/revoke-others', { method: 'POST' });
      await loadSessions();
      toast(res.revokedCount > 0 ? `Signed out ${res.revokedCount} other session(s)` : 'No other active sessions');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to revoke sessions');
    }
  }

  async function saveWorkspace(e: FormEvent) {
    e.preventDefault();
    await mut.updateWorkspace.mutateAsync({ name: wsName, defaultCurrency: wsCurrency, timezone: wsTimezone });
    await refresh();
  }

  async function startTotp() {
    try {
      const res = await apiFetch<{ secret: string; otpAuthUri: string }>('/api/v1/auth/2fa/setup', { method: 'POST' });
      setTotpSecret(res.secret);
      setTotpUri(res.otpAuthUri);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to start 2FA setup');
    }
  }

  async function confirmTotp(e: FormEvent) {
    e.preventDefault();
    try {
      await apiFetch('/api/v1/auth/2fa/confirm', { method: 'POST', body: JSON.stringify({ code: totpCode }) });
      setTotpSecret(null);
      setTotpUri(null);
      setTotpCode('');
      await refresh();
      toast('Two-factor authentication enabled');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Invalid 2FA code');
    }
  }

  async function disableTotp(e: FormEvent) {
    e.preventDefault();
    try {
      await apiFetch('/api/v1/auth/2fa/disable', { method: 'POST', body: JSON.stringify({ password: disablePw }) });
      setDisablePw('');
      await refresh();
      toast('Two-factor authentication disabled');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to disable 2FA');
    }
  }

  const [search, setSearch] = useState('');
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    body.current?.scrollTo(0, 0);
    if (sec === 'security') void loadSessions();
  }, [sec]);
  const sections = (
    [
      ['General', 'workspace', 'Workspace', '', Building2, true],
      [
        'General',
        'modules',
        t('Business Modules'),
        'insurance brokerage courtage assurance',
        ShieldCheck,
        session?.user.role.key === 'owner' || session?.workspace.brokerage?.permissions.includes('manage'),
      ],
      ['General', 'appearance', 'Appearance', '', Palette, true],
      ['Security & Access', 'security', '2FA & Sessions', 'authentication password devices', Shield, true],
      ['Security & Access', 'access', 'Google, Turnstile & Clients', 'portal login registration', Globe, true],
      ['Security & Access', 'roles', 'Roles & Permissions', '', ShieldCheck, true],
      ['CRM & Billing', 'billing', 'Numbering & PDF', 'invoice estimate template tax logo branding currency', Receipt, true],
      ['CRM & Billing', 'integrations', 'Payments & Gateways', 'bank paystack flutterwave', CreditCard, true],
      ['CRM & Billing', 'notifications', 'Email, WhatsApp & Limits', 'smtp messages reminders templates', Bell, true],
      ['CRM & Billing', 'helpdesk', 'Helpdesk Departments', '', LifeBuoy, true],
      ['Customization & Automation', 'custom_fields', 'Custom Fields', '', SlidersHorizontal, true],
      ['Customization & Automation', 'automations', 'Automations', '', Zap, true],
      ['Customization & Automation', 'custom_code', 'Custom CSS & JS', '', Code2, true],
      ['Developer & Backup', 'developer', 'API, Webhooks & MCP', '', Webhook, true],
      ['Developer & Backup', 'health', 'System health', '', Activity, can('workspace:manage')],
      ['Developer & Backup', 'backup', 'Backup & Restore', 'archive recovery', DatabaseBackup, can('backups:manage')],
      ['Developer & Backup', 'credentials', 'Credential rotation', '', ShieldCheck, session?.user.role.key === 'owner'],
      ['Developer & Backup', 'privacy', 'Privacy requests', '', ShieldCheck, canReviewPrivacy],
      ['Developer & Backup', 'logs', 'Logs & Retention', '', HardDrive, true],
      ['Developer & Backup', 'data', 'CSV Import & Export', '', FileSpreadsheet, true],
      ['Developer & Backup', 'migration', 'PerfexCRM Import', '', Database, can('migrations:run')],
    ] as const
  ).filter(item => item[5] && (!session?.demoVisitor || item[1] === 'appearance'));
  const results = sections.filter(([group, key, label, terms]) =>
    search
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .every(word => [group, key, label, terms].join(' ').toLowerCase().includes(word)),
  );
  const groups = Array.from(new Set(results.map(item => item[0])));
  const current = sections.find(item => item[1] === sec);
  return (
    <div className="set">
      <nav className="set-nav" aria-label="Settings">
        <div className="settings-search">
          <strong>Settings</strong>
          <input
            type="search"
            className="input"
            aria-label="Search settings"
            placeholder="Find a setting…"
            value={search}
            onChange={e => setSearch(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Escape') setSearch('');
              if (e.key === 'Enter' && results[0]) {
                setSec(results[0][1]);
                setSearch('');
              }
            }}
          />
        </div>
        <select className="input settings-mobile" aria-label="Settings section" value={sec} onChange={e => setSec(e.target.value as SettingsSectionKey)}>
          {groups.map(group => (
            <optgroup key={group} label={group}>
              {results
                .filter(item => item[0] === group)
                .map(([, key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
            </optgroup>
          ))}
        </select>
        <div className="settings-links">
          {groups.map(group => (
            <div key={group}>
              <div className="gh">{group}</div>
              {results
                .filter(item => item[0] === group)
                .map(([, key, label, , Icon]) => (
                  <button
                    key={key}
                    type="button"
                    aria-current={sec === key ? 'page' : undefined}
                    className={'sitem ' + (sec === key ? 'on' : '')}
                    onClick={() => {
                      setSec(key);
                      setSearch('');
                    }}
                  >
                    <Icon size={16} />
                    {label}
                  </button>
                ))}
            </div>
          ))}
          {!results.length && (
            <p role="status">
              No settings found.{' '}
              <button className="btn btn-sm btn-secondary" onClick={() => setSearch('')}>
                Clear search
              </button>
            </p>
          )}
        </div>
      </nav>
      <div ref={body} className="set-body">
        <div className="set-in">
          {current && (
            <div className="settings-path">
              {current[0]} <span aria-hidden="true">/</span> <strong>{current[2]}</strong>
            </div>
          )}
          {sec === 'workspace' && (
            <>
              <h1>Workspace</h1>
              <p className="lead">Your organization identity, default billing currency, and timezone.</p>
              <form onSubmit={saveWorkspace} className="sblock col" style={{ gap: 14, maxWidth: 440, marginTop: 0 }}>
                <div className="field">
                  <label className="label">Workspace name</label>
                  <input className="input" value={wsName} onChange={e => setWsName(e.target.value)} disabled={!can('workspace:manage')} />
                </div>
                <div className="field">
                  <label className="label">Default currency</label>
                  <select className="input" value={wsCurrency} onChange={e => setWsCurrency(e.target.value)} disabled={!can('workspace:manage')}>
                    {Object.entries(CURRENCY_META).map(([code, meta]) => (
                      <option key={code} value={code}>
                        {code} ({meta.symbol}) — {meta.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label className="label">Timezone</label>
                  <input className="input" value={wsTimezone} onChange={e => setWsTimezone(e.target.value)} disabled={!can('workspace:manage')} />
                </div>
                {can('workspace:manage') && (
                  <div>
                    <button type="submit" className="btn btn-primary" disabled={mut.updateWorkspace.isPending}>
                      Save changes
                    </button>
                  </div>
                )}
              </form>
              {session?.user.role.key === 'owner' && session.workspace.demo && (
                <DemoSettings key={session.workspace.demo.revision} settings={session.workspace.demo} />
              )}
              {session?.user.role.key === 'owner' && <AssistantSettings />}
            </>
          )}

          {sec === 'appearance' && (
            <>
              <h1>Appearance</h1>
              <p className="lead">Your theme and accent are saved to your profile. Device follows your system settings.</p>
              <div className="sblock" style={{ marginTop: 0 }}>
                <h2>Theme</h2>
                <div className="themecards" style={{ marginTop: 12 }}>
                  {(
                    [
                      ['light', 'Light', Sun],
                      ['dark', 'Dark', Moon],
                      ['system', 'Device', Monitor],
                    ] as const
                  ).map(([k, label, Icon]) => (
                    <button key={k} type="button" aria-pressed={theme === k} className={`tcard ${theme === k ? 'on' : ''}`} onClick={() => onChangeTheme(k)}>
                      <span className="row" style={{ fontWeight: 500, fontSize: 13, gap: 6 }}>
                        <Icon size={14} /> {label}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
              <div className="sblock">
                <h2>My accent color</h2>
                <AccentPicker value={accent} onSelect={onChangeAccent} onInherit={() => onChangeAccent('workspace')} />
              </div>
              {can('workspace:manage') && (
                <div className="sblock">
                  <h2>Workspace color</h2>
                  <p className="hint">
                    Used on sign-in, in the workspace and in the client portal. Personal colors take priority. Document branding stays separate.
                  </p>
                  <AccentPicker value={session?.workspace.accent ?? 'indigo'} onSelect={saveColor} disabled={savingColor} />
                </div>
              )}
            </>
          )}

          {sec === 'security' && (
            <>
              <h1>Two-Factor Authentication</h1>
              {session?.user.role.key === 'owner' && <SignInPanel />}
              <p className="lead">Protect your CRM Studio account with an RFC 6238 authenticator app (Google Authenticator, 1Password, Authy).</p>
              <div className="sblock" style={{ marginTop: 0 }}>
                {session?.signIn && session.user.totpEnabled ? (
                  <p>Two-factor authentication is required by your role. Contact your workspace owner for recovery.</p>
                ) : session?.user.totpEnabled ? (
                  <form onSubmit={disableTotp} className="col" style={{ gap: 12, maxWidth: 400 }}>
                    <div className="row" style={{ gap: 8 }}>
                      <ShieldCheck size={18} style={{ color: 'var(--green)' }} />
                      <strong>2FA is currently active on your account.</strong>
                    </div>
                    <div className="field">
                      <label className="label">Confirm current password to disable 2FA</label>
                      <input type="password" className="input" value={disablePw} onChange={e => setDisablePw(e.target.value)} required />
                    </div>
                    <div>
                      <button type="submit" className="btn btn-secondary">
                        Disable 2FA
                      </button>
                    </div>
                  </form>
                ) : totpSecret ? (
                  <form onSubmit={confirmTotp} className="col" style={{ gap: 12, maxWidth: 460 }}>
                    <p style={{ margin: 0, fontSize: 13, color: 'var(--text-2)' }}>
                      Scan this QR code in your authenticator app (Google Authenticator, 1Password, Authy) or enter the Base32 key manually, then enter the
                      6-digit code to activate:
                    </p>
                    {totpUri && (
                      <div
                        style={{
                          background: '#ffffff',
                          padding: 12,
                          borderRadius: 8,
                          border: '1px solid var(--border)',
                          width: 'fit-content',
                        }}
                      >
                        <QRCodeSVG value={totpUri} size={160} level="M" />
                      </div>
                    )}
                    <code style={{ padding: 10, borderRadius: 6, background: 'var(--surface-2)', userSelect: 'all', fontSize: 12.5 }}>{totpSecret}</code>
                    <div className="row" style={{ gap: 8 }}>
                      <input
                        className="input"
                        maxLength={6}
                        placeholder="123456"
                        value={totpCode}
                        onChange={e => setTotpCode(e.target.value.replace(/\D/g, ''))}
                        style={{ width: 140 }}
                        required
                      />
                      <button type="submit" className="btn btn-primary">
                        Verify & Enable
                      </button>
                    </div>
                  </form>
                ) : (
                  <button type="button" className="btn btn-primary" onClick={() => void startTotp()}>
                    <KeyRound size={14} /> Set up Authenticator App (2FA)
                  </button>
                )}
              </div>

              <div className="sblock" style={{ marginTop: 20 }}>
                <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                  <div>
                    <h2 style={{ margin: 0, fontSize: 15 }}>Active Sessions</h2>
                    <p style={{ margin: '3px 0 0', fontSize: 12.5, color: 'var(--text-3)' }}>Devices and browsers currently signed in to your account.</p>
                  </div>
                  <div className="row" style={{ gap: 8 }}>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => void loadSessions()} disabled={sessionsLoading}>
                      Refresh
                    </button>
                    {sessions.some(s => !s.isCurrent) && (
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => void revokeOtherSessions()}>
                        Sign out all other devices
                      </button>
                    )}
                  </div>
                </div>
                {sessionsLoading && sessions.length === 0 ? (
                  <p style={{ fontSize: 13, color: 'var(--text-3)', margin: 0 }}>Loading active sessions…</p>
                ) : sessions.length === 0 ? (
                  <p style={{ fontSize: 13, color: 'var(--text-3)', margin: 0 }}>No active sessions found.</p>
                ) : (
                  <div className="col" style={{ gap: 8 }}>
                    {sessions.map(s => (
                      <div
                        key={s.id}
                        className="row"
                        style={{
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          padding: '10px 12px',
                          borderRadius: 8,
                          border: '1px solid var(--border)',
                          background: 'var(--surface-2)',
                          gap: 12,
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div className="row" style={{ gap: 8, alignItems: 'center' }}>
                            <strong style={{ fontSize: 13 }}>{s.ipAddress || 'Local / Unknown IP'}</strong>
                            {s.isCurrent && (
                              <span className="badge" style={{ background: 'var(--green-soft)', color: 'var(--green)' }}>
                                Current session
                              </span>
                            )}
                          </div>
                          <div
                            style={{
                              fontSize: 12,
                              color: 'var(--text-3)',
                              marginTop: 2,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                              maxWidth: 460,
                            }}
                          >
                            {s.userAgent || 'Unknown browser / client'}
                          </div>
                          <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginTop: 2 }}>
                            Signed in {new Date(s.createdAt).toLocaleString()} · Expires {new Date(s.expiresAt).toLocaleDateString()}
                          </div>
                        </div>
                        {!s.isCurrent && (
                          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void revokeSession(s.id)}>
                            Revoke
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}

          <Suspense
            fallback={
              <div className="muted" style={{ padding: 16 }}>
                Loading section…
              </div>
            }
          >
            {sec === 'access' && <SecurityAccessSettingsSection />}

            {sec === 'roles' && session?.user.role.key === 'owner' && <RecordAccessPanel />}
            {sec === 'roles' && <RolesSettingsSection />}

            {sec === 'modules' && <BrokeragePage settings />}
            {sec === 'billing' && <BillingSettingsSection />}

            {sec === 'integrations' && <PaymentSettingsSection />}

            {sec === 'notifications' && <NotificationSettingsSection />}

            {sec === 'helpdesk' && <DepartmentsSettingsPanel canWrite={can('tickets:write')} />}

            {sec === 'custom_fields' && <CustomFieldsSettingsSection />}

            {sec === 'automations' && <AutomationsSettingsSection />}

            {sec === 'custom_code' && <CustomCodeSettingsSection />}

            {sec === 'developer' && <DeveloperSettingsSection />}

            {sec === 'health' && (can('workspace:manage') ? <SystemHealthSection /> : <p>Workspace management permission required.</p>)}
            {sec === 'backup' && <BackupRestoreSection />}

            {sec === 'credentials' &&
              (session?.user.role.key === 'owner' ? <CredentialSettings /> : <p role="alert">Only the workspace owner can rotate credentials.</p>)}
            {sec === 'privacy' && (canReviewPrivacy ? <PrivacySettings /> : <p role="alert">Privacy requests require owner or administrator access.</p>)}
            {sec === 'logs' && <LogRetentionSettingsSection />}

            {sec === 'data' && <DataTransferSection />}

            {sec === 'migration' && <PerfexMigrationSection />}
          </Suspense>
        </div>
      </div>
    </div>
  );
}

export function CrmModulePreviewPage({ title, phase, summary }: { title: string; phase: string; summary: string }) {
  return (
    <div className="page">
      <div className="ph">
        <div>
          <h1>{title}</h1>
          <p>Scheduled for {phase} of the CRM Studio roadmap.</p>
        </div>
        <span className="badge">{phase}</span>
      </div>
      <section className="panel">
        <EmptyState icon={<Building2 size={20} />} title={`${title} module coming next`} text={summary} />
      </section>
    </div>
  );
}

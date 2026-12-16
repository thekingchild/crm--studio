import { DashboardReminders } from '../reminders/Schedule.js';
import { dashboardGreeting, dashboardMonth, dashboardRole } from './dashboard-localization.js';
import { Workload } from './Workload.js';
import { Goals } from './Goals.js';
import { dashboardBookmark, rememberDashboard, useDashboardReturn } from './dashboard-return.js';
import { DashboardChart } from './DashboardCharts.js';
import { buildWorkspacePath } from '../../lib/router.js';
import { useLocale } from '../../components/Localization.js';
import { TodayPanel } from './TodayPanel.js';
import { FollowUps } from './FollowUps.js';
import { KeyFigures } from './KeyFigures.js';
import { QueryState, accessReason } from '../../components/InteractionState.js';
import { LayoutEditor, type LayoutDraft, layoutPath, widgetNames, rangeOptions } from './LayoutEditor.js';
import './dashboard.css';
import { useQuery } from '@tanstack/react-query';
import { Clock, FileText, LifeBuoy, Receipt, Users } from 'lucide-react';
import { Fragment, useState, useSyncExternalStore, type ReactNode } from 'react';
import {
  TASK_PRIORITY_META,
  collectionMeasures,
  dashboardDateSchema,
  widgetLabels,
  type BuiltInWidget,
  type DashboardWidget,
  type DashboardLayouts,
  type DashboardReport,
  type DashboardDate,
  type CustomReportPreview,
  type DashboardRangeKey,
  type DashboardSectionKey,
  type StaffDashboardSummaryDto,
  type TaskStatus,
  type WorkspaceBootstrapPayload,
} from '@crm-studio/shared';
import { DashboardControls, prioritizeDeadlines } from './DashboardControls.js';
import { Avatar, DueBadge, PriorityIcon, ProgressBar, ProjectIcon, ProjectStatusBadge, StatusIcon, useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';
import type { ActiveModal } from '../pm/Modals.js';
import { usePmMutations } from '../pm/useWorkspace.js';

interface DashboardProps {
  data: WorkspaceBootstrapPayload;
  onNavigate: (route: string, params?: Record<string, string>) => void;
  onOpenTask: (id: string) => void;
  onOpenModal: (m: ActiveModal) => void;
}
function queryDates(dates: DashboardDate) {
  return new URLSearchParams({ ...dates });
}
const fresh = { retry: false, gcTime: 0, staleTime: 0, refetchOnWindowFocus: 'always' as const };

function narrowScreen() {
  return window.matchMedia('(max-width: 760px)');
}
function subscribeWidth(notify: () => void) {
  const screen = narrowScreen();
  screen.addEventListener('change', notify);
  return () => screen.removeEventListener('change', notify);
}

export function StaffDashboardPage(props: DashboardProps) {
  const { session } = useAuth();
  const { data, onNavigate, onOpenModal } = props;
  const { plural, day, t, date } = useLocale();
  const { updateTask } = usePmMutations();
  const { toast } = useToast();
  const layouts = useQuery({
    ...fresh,
    queryKey: ['dashboard', 'layouts', session?.workspace.id, session?.user.id, session?.user.role.id, session?.user.role.permissions],
    queryFn: ({ signal }) => apiFetch<DashboardLayouts>(layoutPath, { signal }),
    refetchInterval: 30000,
  });
  const narrow = useSyncExternalStore(
    subscribeWidth,
    () => narrowScreen().matches,
    () => false,
  );
  const [draft, setDraft] = useState<LayoutDraft | null>(null);
  const [switching, setSwitching] = useState(false);
  const owner = session?.workspace.id + ':' + session?.user.id;
  const [previous] = useState(() => dashboardBookmark(owner));
  const home = useDashboardReturn(previous, layouts.isSuccess);
  const [selection, setSelection] = useState<{ range: DashboardRangeKey; customFrom: string; customTo: string } | undefined>(previous);

  if (!session || layouts.isPending)
    return (
      <div className="page" role="status">
        {t('Loading dashboard…')}
      </div>
    );
  const denied = accessReason(layouts.error);
  if (layouts.isError && denied)
    return (
      <div className="page" role="alert">
        {t('Dashboard access is restricted.')} {t(denied)}
      </div>
    );
  if (layouts.isError)
    return (
      <div className="page" role="alert">
        {t('Dashboard unavailable.')}{' '}
        <button className="btn btn-secondary" onClick={() => void layouts.refetch()}>
          {t('Retry')}
        </button>
      </div>
    );
  const library = layouts.data;
  const active = library.layouts.find(l => l.id === library.activeId);
  const available = widgetNames(library);
  const wideWidgets = active?.widgets ?? library.template;
  const displayed = draft ? (draft.editingNarrow ? draft.narrow : draft.widgets) : narrow ? active?.narrow : undefined;
  const selectedWidgets = (displayed ?? wideWidgets).filter(w => available.has(w.id));
  const widgets = narrow && !active && !draft && library.publishedTemplate === false ? prioritizeDeadlines(selectedWidgets) : selectedWidgets;
  // Only introduce a group heading when detail widgets follow the priority widgets.
  // A personal or published layout can interleave the two groups in any order.
  const priority = (widget: DashboardWidget) => widget.id === 'attention' || widget.id === 'metrics';
  const detailStart = widgets.findIndex(widget => !priority(widget));
  const grouped = detailStart > 0 && widgets[detailStart - 1]?.width === 'full' && !widgets.slice(detailStart).some(priority);
  const can = (permission: string) => library.role.permissions.includes(permission);
  const saved = active?.dates;
  const selected = draft?.dates;
  const preset = selected?.range ?? selection?.range ?? saved?.range;
  const range = !preset || preset === 'global' ? '90d' : preset;
  const custom = selected?.range === 'custom' ? selected : undefined;
  const customFrom =
    custom?.from ??
    selection?.customFrom ??
    (saved?.range === 'custom' ? saved.from : new Date(Date.parse(day()) - 29 * 86_400_000).toISOString().slice(0, 10));
  const customTo = custom?.to ?? selection?.customTo ?? (saved?.range === 'custom' ? saved.to : day());
  const global: DashboardDate = range === 'custom' ? { range, from: customFrom, to: customTo } : { range };
  function setRange(next: DashboardRangeKey, from = customFrom, to = customTo) {
    if (draft) setDraft({ ...draft, dates: next === 'custom' ? { range: next, from, to } : { range: next } });
    else setSelection({ range: next, customFrom: from, customTo: to });
  }
  const reload = async () => {
    await layouts.refetch();
    setSelection(undefined);
  };
  async function select(id: string) {
    setSwitching(true);
    try {
      await apiFetch(layoutPath, { method: 'PUT', body: JSON.stringify({ op: 'select', id: id || null, version: library.version }) });
      await reload();
      setDraft(null);
    } catch (err) {
      toast(t(accessReason(err) ?? 'Could not switch layout'));
      await reload();
    } finally {
      setSwitching(false);
    }
  }
  return (
    <div className="page wide staff-dashboard" ref={home} onClickCapture={event => rememberDashboard(event, owner, { range, customFrom, customTo })}>
      {/* Header & Permission-Gated Quick Actions */}
      <div className="ph" style={{ alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <h1 tabIndex={-1} style={{ margin: 0 }}>
              {t(dashboardGreeting(session.user.timezone || data.workspace.timezone))}, {session?.user.name.split(' ')[0]}
            </h1>
            <span className="badge">{dashboardRole(t, library.role)}</span>
          </div>
          <p style={{ marginTop: 4 }}>
            {data.workspace.name}
            {can('tasks:read') &&
              ' · ' +
                plural(
                  data.tasks.filter(t => !t.isArchived && !t.inactiveProject && t.assigneeId === session.user.id && t.status !== 'done').length,
                  '{count} open task assigned to you',
                  '{count} open tasks assigned to you',
                )}
            {can('projects:read') &&
              ' · ' + plural(data.projects.filter(p => !p.isArchived && p.status !== 'complete').length, '{count} active project', '{count} active projects')}
          </p>
        </div>

        <DashboardControls
          key={narrow ? 'narrow' : 'wide'}
          narrow={narrow}
          library={library}
          editing={!!draft}
          switching={switching}
          select={select}
          toggleEditor={() =>
            setDraft(
              draft
                ? null
                : { widgets: wideWidgets, narrow: active?.narrow, editingNarrow: narrow && !!active?.narrow, version: library.version, dates: global },
            )
          }
          range={range}
          customFrom={customFrom}
          customTo={customTo}
          setRange={setRange}
          onNavigate={onNavigate}
          onOpenModal={onOpenModal}
        />
      </div>

      {!draft && <DashboardReminders go={onNavigate} />}
      {!available.has('metrics') && <p className="dashboard-restricted">{t('Key figures are restricted for this role.')}</p>}
      {draft &&
        (draft.version !== library.version ? (
          <div role="alert" className="panel panel-b">
            {t('Your layouts changed in another tab.')}{' '}
            <button className="btn btn-secondary btn-sm" onClick={() => setDraft(null)}>
              {t('Load latest layout')}
            </button>
          </div>
        ) : (
          <LayoutEditor library={library} widgets={widgets} draft={draft} update={setDraft} close={() => setDraft(null)} reload={reload} />
        ))}
      {!widgets.length && <div className="panel panel-b muted">{t('No widgets are available in this layout. Customize it or choose the role default.')}</div>}
      <div className="dashboard-grid">
        {widgets.map((widget, index) => {
          const report = library.reports.find(r => 'report:' + r.id === widget.id);
          const dates = widget.dates && widget.dates.range !== 'global' ? widget.dates : global;
          const label =
            widget.dates?.range === 'custom'
              ? date(widget.dates.from) + ' – ' + date(widget.dates.to)
              : rangeOptions.find(([key]) => key === widget.dates?.range)?.[1];
          return (
            <Fragment key={widget.id}>
              {grouped && index === detailStart && <h2 className="sec dashboard-detail-title">{t('Supporting detail')}</h2>}
              <div className={'dashboard-cell span-' + widget.width} data-widget={widget.id}>
                {label && widget.id !== 'metrics' && <div className="dashboard-window">{widget.dates?.range === 'custom' ? label : t(label)}</div>}
                {widget.id === 'goals' ? (
                  <Goals role={library.role} onNavigate={onNavigate} />
                ) : !dashboardDateSchema.safeParse(dates).success ? (
                  <p role="alert">{t('Check the selected dates.')}</p>
                ) : report ? (
                  <ReportPanel report={report} dates={widget.dates ? dates : undefined} role={library.role} />
                ) : (
                  <BuiltInPanel {...props} updateTask={updateTask} widget={widget} dates={dates} role={library.role} />
                )}
              </div>
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}

function ReportPanel({ report, dates, role }: { report: DashboardReport; dates?: DashboardDate; role: DashboardLayouts['role'] }) {
  const { session } = useAuth();
  const { t, money, locale, date } = useLocale();
  const qs = dates ? queryDates(dates) : new URLSearchParams();
  qs.set('source', JSON.stringify({ id: report.id, revision: report.revision }));
  const preview = useQuery({
    ...fresh,
    queryKey: ['dashboard', 'summary', session?.workspace.id, session?.user.id, session?.user.timezone, role, 'custom', qs.toString()],
    queryFn: ({ signal }) => apiFetch<{ report: CustomReportPreview }>('/api/v1/reports/custom/preview?' + qs, { signal }),
  });
  if (preview.isError)
    return (
      <div className="panel panel-b" role="alert">
        {t('This report is unavailable.')}{' '}
        <button className="btn btn-secondary btn-sm" onClick={() => void preview.refetch()}>
          {t('Retry')}
        </button>
      </div>
    );
  if (preview.isPending || preview.isFetching) return <p role="status">{t('Loading report…')}</p>;
  const result = preview.data.report;
  return (
    <section className="panel">
      <div className="panel-h">
        <h2>{report.name}</h2>
        <span className="muted">{t('Issued {from} – {to}', { from: date(result.range.from), to: date(result.range.to) })}</span>
      </div>
      {result.comparableDays < result.requestedDays && (
        <div className="panel-b muted">
          {t('Only {count} of {total} dates have complete follow-up.', {
            count: result.comparableDays.toLocaleString(locale),
            total: result.requestedDays.toLocaleString(locale),
          })}
        </div>
      )}
      {result.rows.length === 0 ? (
        <p className="panel-b muted">{t('No matching invoices.')}</p>
      ) : (
        <div className="dashboard-report" tabIndex={0}>
          <table className="perm-t" aria-label={report.name}>
            <thead>
              <tr>
                <th>{t('Period')}</th>
                <th>{t('Group')}</th>
                <th>{t('Currency')}</th>
                {report.measures.map(m => (
                  <th key={m}>{t(collectionMeasures[m].label)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result.rows.map(row => (
                <tr key={row.group}>
                  <td>{t(row.period === 'current' ? 'Selected' : 'Previous')}</td>
                  <td>{report.groupBy === 'month' ? dashboardMonth(row.label, locale) : report.groupBy === 'currency' ? t(row.label) : row.label}</td>
                  <td>{row.currency}</td>
                  {report.measures.map((m, i) => {
                    const value = row.values[i];
                    return (
                      <td key={m}>
                        {value == null ? t('N/A') : collectionMeasures[m].unit === 'money' ? money(value, row.currency) : value.toLocaleString(locale)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

const sections: Record<string, DashboardSectionKey> = {
  revenue: 'finance',
  invoices: 'finance',
  receivables: 'finance',
  pipeline: 'crm',
  followups: 'crm',
  distribution: 'projects',
  workload: 'projects',
  support: 'helpdesk',
  documents: 'engagement',
};
type PanelProps = DashboardProps & {
  updateTask: ReturnType<typeof usePmMutations>['updateTask'];
  widget: DashboardWidget;
  dates: DashboardDate;
  role: DashboardLayouts['role'];
};

function BuiltInPanel(props: PanelProps) {
  const { t } = useLocale();
  const { widget, dates, role } = props;
  const { session } = useAuth();
  const qs = queryDates(dates);
  const section = sections[widget.id];
  if (widget.dates && section) qs.set('section', section);
  const query = useQuery({
    ...fresh,
    queryKey: ['dashboard', 'summary', session?.workspace.id, session?.user.id, session?.user.timezone, role, qs.toString()],
    refetchInterval: widget.id === 'attention' ? 60_000 : false,
    queryFn: ({ signal }) => apiFetch<{ summary: StaffDashboardSummaryDto }>('/api/v1/dashboard/summary?' + qs, { signal }),
  });
  const summary = query.data?.summary;
  const valid =
    !!summary &&
    Array.isArray(summary.indicators) &&
    Array.isArray(summary.unavailable) &&
    (widget.id !== 'attention' || (typeof summary.today === 'string' && Array.isArray(summary.actionCenter))) &&
    (!section || !summary.unavailable.includes(section));
  const label = t(widgetLabels[widget.id as BuiltInWidget]);
  return (
    <QueryState group label={label} query={query} valid={valid}>
      {valid && query.isSuccess && <PanelContent {...props} summary={summary} retry={() => void query.refetch()} />}
    </QueryState>
  );
}

function RecordLink({ route, id, onNavigate, children }: { route: string; id: string; onNavigate: DashboardProps['onNavigate']; children: ReactNode }) {
  return (
    <a
      href={buildWorkspacePath(route, { id })}
      className="mini dashboard-record"
      onClick={e => {
        if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        onNavigate(route, { id });
      }}
    >
      {children}
    </a>
  );
}

function PanelContent({
  data,
  onNavigate,
  onOpenTask,
  updateTask,
  widget,
  role,
  summary,
  retry,
}: PanelProps & { summary: StaffDashboardSummaryDto; retry: () => void }) {
  const { t, money, date, day, locale, plural } = useLocale();
  const { session } = useAuth();
  const can = (permission: string) => role.permissions.includes(permission);

  const [bookmark] = useState(() => dashboardBookmark(session?.workspace.id + ':' + session?.user.id));
  const [taskTab, setTaskTab] = useState<'mine' | 'overdue' | 'all'>(bookmark?.taskTab ?? 'mine');
  const { helpdesk: activeHelpdesk } = summary;
  const matches = (date: string | null) =>
    !widget.dates || summary.range.key === 'all' || (!!date && date.slice(0, 10) >= summary.range.from && date.slice(0, 10) <= summary.range.to);
  if (widget.id === 'attention') return <TodayPanel summary={summary} role={role} onNavigate={onNavigate} retry={retry} />;
  if (widget.id === 'followups') return <FollowUps summary={summary} role={role} onNavigate={onNavigate} />;
  if (widget.id === 'metrics') return <KeyFigures preferences={widget.figures} summary={summary} role={role} onNavigate={onNavigate} retry={retry} />;
  if (['revenue', 'invoices', 'pipeline', 'distribution'].includes(widget.id))
    return <DashboardChart widget={widget.id} summary={summary} role={role} onNavigate={onNavigate} bookmark={bookmark} />;
  if (widget.id === 'workload')
    return <Workload summary={summary} role={role} onNavigate={onNavigate} zone={session?.user.timezone || data.workspace.timezone} />;
  if (widget.id === 'deadlines') {
    const meId = session?.user.id;
    const activeTasks = data.tasks.filter(t => !t.isArchived && !t.inactiveProject && matches(t.dueDate));
    const myOpenTasks = activeTasks.filter(t => t.assigneeId === meId && t.status !== 'done');
    const todayStr = summary.today;
    const filteredTasks = (() => {
      const open = activeTasks.filter(t => t.status !== 'done');
      if (taskTab === 'mine') return open.filter(t => t.assigneeId === meId);
      if (taskTab === 'overdue') return open.filter(t => t.dueDate && t.dueDate.slice(0, 10) < todayStr);
      return open;
    })()
      .sort((a, b) => (a.dueDate ?? '9999-12-31').localeCompare(b.dueDate ?? '9999-12-31'))
      .slice(0, 7);

    return (
      <section className="panel">
        <div className="panel-h" style={{ flexWrap: 'wrap', gap: 8 }}>
          <h2>{t('Tasks & Deadlines')}</h2>
          <div className="row" style={{ gap: 8 }}>
            <div className="seg">
              <button
                type="button"
                data-task-tab="mine"
                aria-pressed={taskTab === 'mine'}
                className={taskTab === 'mine' ? 'on' : ''}
                onClick={() => setTaskTab('mine')}
              >
                {t('Mine ({count})', { count: myOpenTasks.length.toLocaleString(locale) })}
              </button>
              <button
                type="button"
                data-task-tab="overdue"
                aria-pressed={taskTab === 'overdue'}
                className={taskTab === 'overdue' ? 'on' : ''}
                onClick={() => setTaskTab('overdue')}
              >
                {t('Overdue')}
              </button>
              <button
                type="button"
                data-task-tab="all"
                aria-pressed={taskTab === 'all'}
                className={taskTab === 'all' ? 'on' : ''}
                onClick={() => setTaskTab('all')}
              >
                {t('All')}
              </button>
            </div>
            <button type="button" className="link" style={{ fontSize: 12 }} onClick={() => onNavigate('mytasks')}>
              {t('View all')}
            </button>
          </div>
        </div>
        {filteredTasks.length === 0 ? (
          <div className="panel-b muted">{t(taskTab === 'overdue' ? 'No overdue tasks — great work!' : 'You are all caught up.')}</div>
        ) : (
          filteredTasks.map(task => (
            <div key={task.id} className="mini">
              {can('tasks:write') ? (
                <button
                  type="button"
                  className="ibtn ibtn-xs"
                  title={t('Mark complete')}
                  aria-label={t('Mark {name} complete', { name: task.title })}
                  onClick={e => {
                    e.stopPropagation();
                    updateTask.mutate({ id: task.id, patch: { status: 'done' as TaskStatus } });
                  }}
                >
                  <StatusIcon status={task.status} size={14} />
                </button>
              ) : (
                <StatusIcon status={task.status} size={14} />
              )}
              <a
                className="row grow dashboard-record"
                href={buildWorkspacePath('home', { task: task.id })}
                onClick={e => {
                  if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0) return;
                  e.preventDefault();
                  onOpenTask(task.id);
                }}
              >
                <span className="k">{task.key}</span>
                <span className="tt trunc">{task.title}</span>
              </a>
              <span role="img" aria-label={t(TASK_PRIORITY_META[task.priority].name)}>
                <PriorityIcon priority={task.priority} size={13} />
              </span>
              <DueBadge dueDate={task.dueDate} today={summary.today} />
            </div>
          ))
        )}
      </section>
    );
  }
  if (widget.id === 'projects') {
    const activeProjects = data.projects.filter(p => !p.isArchived && p.status !== 'complete' && matches(p.dueDate));
    const activeTasks = can('tasks:read') ? data.tasks.filter(t => !t.isArchived) : [];

    return (
      <section className="panel">
        <div className="panel-h">
          <h2>{t('Project Health')}</h2>
          <button type="button" className="link" style={{ fontSize: 12 }} onClick={() => onNavigate('projects')}>
            {t('All projects')}
          </button>
        </div>
        {activeProjects.length === 0 ? (
          <div className="panel-b muted">{t('No matching active projects.')}</div>
        ) : (
          activeProjects.slice(0, 6).map(p => {
            const pts = activeTasks.filter(t => t.projectId === p.id);
            const done = pts.filter(t => t.status === 'done').length;
            const pct = pts.length ? Math.round((done / pts.length) * 100) : 0;
            return (
              <RecordLink key={p.id} route="project" id={p.id} onNavigate={onNavigate}>
                <ProjectIcon project={p} />
                <span className="tt trunc">{p.name}</span>
                {can('tasks:read') && (
                  <span className="faint" style={{ fontSize: 11.5, fontVariantNumeric: 'tabular-nums' }}>
                    {done.toLocaleString(locale)}/{pts.length.toLocaleString(locale)}
                  </span>
                )}
                <ProjectStatusBadge status={p.status} />
                {can('tasks:read') && (
                  <div className="row" style={{ width: 92 }}>
                    <ProgressBar value={pct} label={t('Progress on {name}', { name: p.name })} />
                  </div>
                )}
              </RecordLink>
            );
          })
        )}
      </section>
    );
  }
  if (widget.id === 'documents' && summary.engagement)
    return (
      <section className="panel">
        <div className="panel-h">
          <h2>{t('Proposals, Estimates & Contracts')}</h2>
          <button
            type="button"
            className="link"
            style={{ fontSize: 12 }}
            onClick={() => onNavigate(can('proposals:read') ? 'proposals' : can('contracts:read') ? 'contracts' : 'estimates')}
          >
            {t('Manage')}
          </button>
        </div>
        {summary.engagement.recentDocuments.length === 0 && <div className="panel-b muted">{t('No open documents in this period.')}</div>}
        {summary.engagement.recentDocuments.map(doc => (
          <RecordLink key={`${doc.kind}-${doc.id}`} route={doc.kind + 's'} id={doc.id} onNavigate={onNavigate}>
            <FileText size={14} style={{ color: 'var(--text-3)' }} />
            <span className="k">{doc.number}</span>
            <span className="tt trunc">
              {doc.title} <span className="muted">· {doc.customerName}</span>
            </span>
            <span className="sp" />
            {doc.amountMinor !== null && (
              <span style={{ fontSize: 12, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{money(doc.amountMinor, doc.currency)}</span>
            )}
            <span className="badge">{t(doc.status.replaceAll('_', ' '))}</span>
          </RecordLink>
        ))}
      </section>
    );
  if (widget.id === 'receivables' && summary.finance)
    return (
      <section className="panel">
        <div className="panel-h">
          <h2>{t('Open Receivables')}</h2>
          <button type="button" className="link" style={{ fontSize: 12 }} onClick={() => onNavigate('invoices')}>
            {t('Invoices')}
          </button>
        </div>
        {summary.finance.upcomingDueInvoices.length === 0 ? (
          <div className="panel-b muted">{t('No matching open invoices.')}</div>
        ) : (
          summary.finance.upcomingDueInvoices.map(inv => (
            <RecordLink key={inv.id} route="invoices" id={inv.id} onNavigate={onNavigate}>
              <Receipt size={14} style={{ color: inv.isOverdue ? 'var(--red)' : 'var(--text-3)' }} />
              <span className="k">{inv.invoiceNumber}</span>
              <span className="tt trunc">{inv.customerName}</span>
              <span className="sp" />
              <span style={{ fontSize: 11.5, color: inv.isOverdue ? 'var(--red)' : 'var(--text-3)' }}>
                {t(inv.isOverdue ? 'Overdue {date}' : 'Due {date}', { date: date(inv.dueDate) })}
              </span>
              <strong style={{ fontSize: 12.5, fontVariantNumeric: 'tabular-nums' }}>{money(inv.balanceDueMinor, inv.currency)}</strong>
            </RecordLink>
          ))
        )}
      </section>
    );
  if (widget.id === 'support' && activeHelpdesk)
    return (
      <section className="panel">
        <div className="panel-h" style={{ flexWrap: 'wrap', gap: 8 }}>
          <div>
            <h2>{t('Support Queue')}</h2>
            <span className="faint" style={{ fontSize: 11.5 }}>
              {t('{created} created · {resolved} resolved in window', {
                created: activeHelpdesk.createdInRange.toLocaleString(locale),
                resolved: activeHelpdesk.resolvedInRange.toLocaleString(locale),
              })}
            </span>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button type="button" className="link" style={{ fontSize: 12 }} onClick={() => onNavigate('helpdesk')}>
              {t('Open Helpdesk')}
            </button>
          </div>
        </div>
        {activeHelpdesk.recentTickets.length === 0 ? (
          <div className="panel-b muted">{t('No open tickets updated in this period.')}</div>
        ) : (
          activeHelpdesk.recentTickets.map(ticket => (
            <RecordLink key={ticket.id} route="helpdesk" id={ticket.id} onNavigate={onNavigate}>
              <LifeBuoy size={14} style={{ color: ticket.priority === 'urgent' ? 'var(--red)' : 'var(--text-3)' }} />
              <span className="k">{ticket.ticketNumber}</span>
              <span className="tt trunc">
                {ticket.subject} <span className="muted">· {ticket.customerName}</span>
              </span>
              <span className="sp" />
              <span className="badge">{t(ticket.priority)}</span>
            </RecordLink>
          ))
        )}
      </section>
    );
  if (widget.id === 'activity') {
    const relative = new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'short' });
    function elapsed(instant: Date) {
      const minutes = Math.floor((Date.now() - instant.getTime()) / 60000);
      if (minutes < 1) return relative.format(0, 'second');
      if (minutes < 60) return relative.format(-minutes, 'minute');
      if (minutes < 1440) return relative.format(-Math.floor(minutes / 60), 'hour');
      return date(day(instant));
    }
    const memberMap = new Map(data.members.map(m => [m.id, m]));
    const activity = data.activity.filter(
      a =>
        (!widget.dates || matches(day(new Date(a.createdAt)))) &&
        (a.entityType === 'project'
          ? can('projects:read')
          : ['task', 'subtask'].includes(a.entityType)
            ? can('tasks:read')
            : can('projects:read') && can('tasks:read')),
    );

    return (
      <section className="panel">
        <div className="panel-h">
          <h2>{t('Recent Activity')}</h2>
          <button type="button" className="link" style={{ fontSize: 12 }} onClick={() => onNavigate('activity')}>
            {t('Full log')}
          </button>
        </div>
        <div className="panel-b col" style={{ gap: 10 }}>
          {activity.length === 0 ? (
            <span className="muted">{t('No activity recorded yet.')}</span>
          ) : (
            activity.slice(0, 7).map(a => {
              const actor = a.actorId ? memberMap.get(a.actorId) : null;
              const instant = new Date(a.createdAt);
              return (
                <div key={a.id} className="row" style={{ gap: 10, fontSize: 13 }}>
                  {actor && <Avatar member={actor} sizeClass="xs" />}
                  <span className="grow">
                    <strong>{actor?.name ?? t('System')}</strong> {t(a.verb)} {typeof a.metadataJson.key === 'string' && <code>{a.metadataJson.key}</code>}{' '}
                    {typeof a.metadataJson.name === 'string' && a.metadataJson.name}
                  </span>
                  <span className="faint" style={{ fontSize: 11.5, whiteSpace: 'nowrap' }}>
                    <time dateTime={a.createdAt} title={date(day(instant))}>
                      {elapsed(instant)}
                    </time>
                  </span>
                </div>
              );
            })
          )}
        </div>
      </section>
    );
  }
  if (widget.id === 'snapshot')
    return (
      <section className="panel" style={{ padding: 16 }}>
        <div className="row" style={{ marginBottom: 8 }}>
          <Users size={15} />
          <strong style={{ fontSize: 14 }}>{t('Workspace Snapshot')}</strong>
        </div>
        <div className="row" style={{ gap: 12, flexWrap: 'wrap', fontSize: 12.5 }}>
          <span className="muted">
            <Clock size={12} style={{ verticalAlign: 'middle', marginRight: 4 }} />
            {t('Timezone: {zone}', { zone: session?.user.timezone || data.workspace.timezone })}
          </span>
          <span className="muted">{plural(data.members.length, 'Team: {count} member', 'Team: {count} members')}</span>
        </div>
      </section>
    );
  return null;
}

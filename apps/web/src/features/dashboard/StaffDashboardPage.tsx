import { useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  BarChart3,
  Building2,
  CheckCircle2,
  Clock,
  CreditCard,
  FileSignature,
  FileText,
  FolderKanban,
  LifeBuoy,
  Plus,
  Receipt,
  SlidersHorizontal,
  TrendingUp,
  Users,
} from 'lucide-react';
import { useState } from 'react';
import {
  formatMoney,
  normalizeUserPreferences,
  type AuthSessionPayload,
  type DashboardRangeKey,
  type StaffDashboardSummaryDto,
  type TaskStatus,
  type UserDashboardWidgetsPrefsDto,
  type WorkspaceBootstrapPayload,
} from '@crm-studio/shared';
import { InteractiveDonutChart, InteractiveGroupedBarChart, InteractivePipelineFunnel } from '../../components/Charts.js';
import {
  Avatar,
  DueBadge,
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
import type { ActiveModal } from '../pm/Modals.js';
import { usePmMutations } from '../pm/useWorkspace.js';

function getTimeGreeting(): string {
  const hr = new Date().getHours();
  if (hr < 12) return 'Good morning';
  if (hr < 17) return 'Good afternoon';
  return 'Good evening';
}

function DashboardKpi({
  label,
  value,
  sub,
  tone,
  icon,
  onClick,
}: {
  label: string;
  value: string | number;
  sub?: string;
  tone?: 'default' | 'green' | 'amber' | 'red' | 'accent';
  icon: React.ReactNode;
  onClick?: () => void;
}) {
  const valueColor =
    tone === 'green'
      ? 'var(--green)'
      : tone === 'amber'
        ? 'var(--amber)'
        : tone === 'red'
          ? 'var(--red)'
          : tone === 'accent'
            ? 'var(--accent)'
            : 'var(--text)';
  return (
    <button
      type="button"
      className="panel stat"
      onClick={onClick}
      style={{
        padding: 15,
        textAlign: 'left',
        cursor: onClick ? 'pointer' : 'default',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        width: '100%',
      }}
    >
      <div className="row" style={{ gap: 6, color: 'var(--text-3)', fontSize: 12 }}>
        {icon}
        <span className="trunc">{label}</span>
      </div>
      <div style={{ fontSize: 22, fontWeight: 700, color: valueColor, fontVariantNumeric: 'tabular-nums', lineHeight: 1.15 }}>{value}</div>
      {sub && (
        <div className="muted trunc" style={{ fontSize: 11.5 }}>
          {sub}
        </div>
      )}
    </button>
  );
}

export function StaffDashboardPage({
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
  const { session, setSession, can } = useAuth();
  const { toast } = useToast();
  const mut = usePmMutations();

  const [range, setRange] = useState<DashboardRangeKey>('90d');
  const [taskTab, setTaskTab] = useState<'mine' | 'overdue' | 'all'>('mine');
  const [taskChartMode, setTaskChartMode] = useState<'status' | 'priority'>('status');
  const [showCustomize, setShowCustomize] = useState(false);

  const userPrefs = normalizeUserPreferences(session?.user.prefs as unknown as Record<string, unknown>);
  const [widgets, setWidgets] = useState<UserDashboardWidgetsPrefsDto>(userPrefs.dashboardWidgets);

  const dashQuery = useQuery({
    queryKey: ['dashboard', 'summary', range, session?.user.id],
    queryFn: () => apiFetch<{ summary: StaffDashboardSummaryDto }>(`/api/v1/dashboard/summary?range=${range}`),
    enabled: Boolean(session),
    staleTime: 20_000,
  });

  const summary = dashQuery.data?.summary;
  const currency = summary?.currency || data.workspace.defaultCurrency || 'NGN';
  const memberMap = new Map(data.members.map(m => [m.id, m]));
  const activeProjects = data.projects.filter(p => !p.isArchived);
  const activeTasks = data.tasks.filter(t => !t.isArchived);
  const meId = session?.user.id;
  const myOpenTasks = activeTasks.filter(t => t.assigneeId === meId && t.status !== 'done');
  const todayStr = new Date().toISOString().slice(0, 10);

  async function toggleWidget(key: keyof UserDashboardWidgetsPrefsDto) {
    const next = { ...widgets, [key]: !widgets[key] };
    setWidgets(next);
    try {
      const updated = await apiFetch<AuthSessionPayload>('/api/v1/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({ prefs: { dashboardWidgets: next } }),
      });
      setSession(updated);
    } catch {
      toast('Could not save dashboard preference');
    }
  }

  const filteredTasks = (() => {
    const open = activeTasks.filter(t => t.status !== 'done');
    if (taskTab === 'mine') return open.filter(t => t.assigneeId === meId);
    if (taskTab === 'overdue') return open.filter(t => t.dueDate && t.dueDate.slice(0, 10) < todayStr);
    return open;
  })()
    .sort((a, b) => (a.dueDate ?? '9999-12-31').localeCompare(b.dueDate ?? '9999-12-31'))
    .slice(0, 7);

  return (
    <div className="page wide">
      {/* Header & Permission-Gated Quick Actions */}
      <div className="ph" style={{ alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <h1 style={{ margin: 0 }}>
              {getTimeGreeting()}, {session?.user.name.split(' ')[0]}
            </h1>
            <span className="badge">{session?.user.role.name}</span>
          </div>
          <p style={{ marginTop: 4 }}>
            {data.workspace.name} command center · {myOpenTasks.length} open tasks assigned to you · {activeProjects.length} active projects
          </p>
        </div>

        <div className="acts" style={{ flexWrap: 'wrap' }}>
          <div className="seg" role="group" aria-label="Dashboard date range">
            {(
              [
                ['30d', '30D'],
                ['90d', '90D'],
                ['ytd', 'YTD'],
                ['12m', '12M'],
              ] as const
            ).map(([k, lbl]) => (
              <button key={k} type="button" className={range === k ? 'on' : ''} onClick={() => setRange(k)}>
                {lbl}
              </button>
            ))}
          </div>

          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setShowCustomize(v => !v)}
            title="Customize dashboard widgets"
          >
            <SlidersHorizontal size={13} /> Customize
          </button>

          {can('invoices:write') && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => onNavigate('invoices')}>
              <Receipt size={13} /> Invoices
            </button>
          )}
          {can('leads:write') && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => onNavigate('leads')}>
              <TrendingUp size={13} /> Pipeline
            </button>
          )}
          {can('projects:write') && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => onOpenModal({ type: 'newProject' })}>
              <Plus size={13} /> Project
            </button>
          )}
          {can('tasks:write') && (
            <button type="button" className="btn btn-primary btn-sm" onClick={() => onOpenModal({ type: 'newTask' })}>
              <Plus size={13} /> New task
            </button>
          )}
        </div>
      </div>

      {/* Inline Widget Customizer */}
      {showCustomize && (
        <div className="panel" style={{ padding: 14, marginBottom: 16 }}>
          <div className="row" style={{ marginBottom: 8 }}>
            <strong style={{ fontSize: 13 }}>Visible Dashboard Sections</strong>
            <span className="muted" style={{ fontSize: 12, marginLeft: 8 }}>
              (Saved automatically to your profile)
            </span>
            <span className="sp" />
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onNavigate('profile', { section: 'preferences' })}>
              All preferences
            </button>
          </div>
          <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
            {(
              [
                ['showRevenue', 'Revenue & Finance', Boolean(summary?.modules.finance)],
                ['showPipeline', 'Sales Pipeline', Boolean(summary?.modules.crm)],
                ['showProjects', 'Projects Health', Boolean(summary?.modules.projects)],
                ['showTasks', 'Tasks & Velocity', Boolean(summary?.modules.projects)],
                ['showHelpdesk', 'Helpdesk Queue', Boolean(summary?.modules.helpdesk)],
                ['showActivity', 'Recent Activity', true],
              ] as const
            )
              .filter(([, , permitted]) => permitted)
              .map(([key, label]) => (
                <label
                  key={key}
                  className="row"
                  style={{
                    gap: 6,
                    padding: '5px 10px',
                    borderRadius: 999,
                    background: 'var(--surface-2)',
                    border: '1px solid var(--border)',
                    fontSize: 12,
                    cursor: 'pointer',
                  }}
                >
                  <input type="checkbox" checked={widgets[key]} onChange={() => void toggleWidget(key)} />
                  <span>{label}</span>
                </label>
              ))}
          </div>
        </div>
      )}

      {/* Action Center — Attention Strip */}
      {summary && summary.actionCenter.length > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: 10, marginBottom: 18 }}>
          {summary.actionCenter.map(item => {
            const borderCol =
              item.severity === 'danger' ? 'var(--red)' : item.severity === 'warning' ? 'var(--amber)' : 'var(--accent)';
            const bgCol =
              item.severity === 'danger'
                ? 'var(--red-soft)'
                : item.severity === 'warning'
                  ? 'var(--amber-soft)'
                  : 'var(--accent-soft)';
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onNavigate(item.route, item.routeParams)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '10px 13px',
                  borderRadius: 10,
                  border: `1px solid ${borderCol}`,
                  background: bgCol,
                  textAlign: 'left',
                  cursor: 'pointer',
                  color: 'var(--text)',
                }}
              >
                {item.severity === 'danger' ? (
                  <AlertCircle size={16} style={{ color: 'var(--red)', flexShrink: 0 }} />
                ) : (
                  <AlertTriangle size={16} style={{ color: borderCol, flexShrink: 0 }} />
                )}
                <div className="col grow" style={{ gap: 1, minWidth: 0 }}>
                  <strong className="trunc" style={{ fontSize: 12.5 }}>
                    {item.title}
                  </strong>
                  <span className="muted trunc" style={{ fontSize: 11.5 }}>
                    {item.subtitle}
                  </span>
                </div>
                <ArrowRight size={14} style={{ color: 'var(--text-3)', flexShrink: 0 }} />
              </button>
            );
          })}
        </div>
      )}

      {/* Executive KPI Strip (Permission-Filtered) */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12, marginBottom: 18 }}>
        {summary?.finance && (
          <>
            <DashboardKpi
              label="Net Collected"
              value={formatMoney(summary.finance.netCollectedMinor, currency)}
              sub={`Collection rate: ${summary.finance.collectionRatePct}% · MRR ${formatMoney(summary.finance.mrrMinor, currency)}`}
              tone="green"
              icon={<CreditCard size={14} />}
              onClick={() => onNavigate(can('reports:read') ? 'reports' : 'payments')}
            />
            <DashboardKpi
              label="Outstanding AR"
              value={formatMoney(summary.finance.outstandingArMinor, currency)}
              sub={
                summary.finance.overdueCount > 0
                  ? `${summary.finance.overdueCount} overdue (${formatMoney(summary.finance.overdueArMinor, currency)})`
                  : 'All open invoices current'
              }
              tone={summary.finance.overdueCount > 0 ? 'amber' : 'default'}
              icon={<Receipt size={14} />}
              onClick={() => onNavigate('invoices')}
            />
          </>
        )}

        {summary?.crm && (
          <>
            {can('leads:read') && (
              <DashboardKpi
                label="Sales Pipeline"
                value={formatMoney(summary.crm.pipelineValueMinor, currency)}
                sub={`${summary.crm.openLeadsCount} open leads · ${summary.crm.winRatePct}% win rate`}
                tone="accent"
                icon={<TrendingUp size={14} />}
                onClick={() => onNavigate('leads')}
              />
            )}
            {can('customers:read') && (
              <DashboardKpi
                label="Active Customers"
                value={summary.crm.activeCustomers}
                sub={`+${summary.crm.newCustomersInRange} new in period · ${summary.crm.totalCustomers} total`}
                icon={<Building2 size={14} />}
                onClick={() => onNavigate('customers')}
              />
            )}
          </>
        )}

        {summary?.engagement && (
          <DashboardKpi
            label="Proposals & Contracts"
            value={summary.engagement.openProposals + summary.engagement.pendingSignatures}
            sub={`${summary.engagement.activeContracts} active contracts · ${summary.engagement.openProposals} open proposals`}
            icon={<FileSignature size={14} />}
            onClick={() => onNavigate(can('proposals:read') ? 'proposals' : 'contracts')}
          />
        )}

        {(summary?.projects || activeProjects.length >= 0) && (
          <>
            <DashboardKpi
              label="Active Projects"
              value={summary?.projects?.activeProjects ?? activeProjects.length}
              sub={
                summary?.projects
                  ? `${summary.projects.onTrackProjects} on track · ${summary.projects.atRiskProjects} at risk`
                  : `${data.members.length} team members`
              }
              icon={<FolderKanban size={14} />}
              onClick={() => onNavigate('projects')}
            />
            <DashboardKpi
              label="Tasks Velocity"
              value={summary?.projects ? `${summary.projects.completionRatePct}%` : myOpenTasks.length}
              sub={
                summary?.projects
                  ? `${summary.projects.myOpenTasks} mine · ${summary.projects.overdueTasks} overdue · ${summary.projects.billableHoursInRange}h billable`
                  : `${activeTasks.filter(t => t.status === 'done').length} completed`
              }
              tone={(summary?.projects?.overdueTasks ?? 0) > 0 ? 'amber' : 'default'}
              icon={<CheckCircle2 size={14} />}
              onClick={() => onNavigate('mytasks')}
            />
          </>
        )}

        {summary?.helpdesk && (
          <DashboardKpi
            label="Open Tickets"
            value={summary.helpdesk.openTickets}
            sub={
              summary.helpdesk.slaBreachedCount > 0
                ? `${summary.helpdesk.slaBreachedCount} SLA breached · ${summary.helpdesk.unassignedTickets} unassigned`
                : `${summary.helpdesk.resolvedInRange} resolved · ${summary.helpdesk.unassignedTickets} unassigned`
            }
            tone={summary.helpdesk.slaBreachedCount > 0 ? 'red' : 'default'}
            icon={<LifeBuoy size={14} />}
            onClick={() => onNavigate('helpdesk')}
          />
        )}
      </div>

      {/* Interactive Analytics Charts Row 1: Cashflow + Invoice Status */}
      {summary?.finance && widgets.showRevenue && (
        <div className="grid2" style={{ marginBottom: 16, gridTemplateColumns: 'minmax(0, 1.55fr) minmax(0, 1fr)' }}>
          <section className="panel" style={{ padding: 16 }}>
            <div className="row" style={{ marginBottom: 12 }}>
              <div>
                <h2 style={{ margin: 0, fontSize: 14.5 }}>Revenue, Collections &amp; Expenses</h2>
                <div className="muted" style={{ fontSize: 12 }}>
                  Net profit in period:{' '}
                  <strong style={{ color: summary.finance.netProfitMinor >= 0 ? 'var(--green)' : 'var(--red)' }}>
                    {formatMoney(summary.finance.netProfitMinor, currency)}
                  </strong>
                </div>
              </div>
              <span className="sp" />
              {can('reports:read') && (
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => onNavigate('reports')}>
                  <BarChart3 size={13} /> Full Reports
                </button>
              )}
            </div>
            <InteractiveGroupedBarChart
              labels={summary.finance.monthlyCashflow.map(m => m.label)}
              series={[
                {
                  key: 'invoiced',
                  label: 'Invoiced',
                  color: 'var(--accent)',
                  values: summary.finance.monthlyCashflow.map(m => m.invoicedMinor),
                },
                {
                  key: 'collected',
                  label: 'Collected',
                  color: 'var(--green)',
                  values: summary.finance.monthlyCashflow.map(m => m.collectedMinor),
                },
                {
                  key: 'expenses',
                  label: 'Expenses',
                  color: 'var(--amber)',
                  values: summary.finance.monthlyCashflow.map(m => m.expensesMinor),
                },
              ]}
              formatValue={v => formatMoney(v, currency)}
              emptyText="No billing or payment transactions recorded in these months yet."
            />
          </section>

          <section className="panel" style={{ padding: 16 }}>
            <div className="row" style={{ marginBottom: 12 }}>
              <div>
                <h2 style={{ margin: 0, fontSize: 14.5 }}>Invoice Status Breakdown</h2>
                <div className="muted" style={{ fontSize: 12 }}>
                  Click a segment to inspect invoices
                </div>
              </div>
              <span className="sp" />
              <button type="button" className="link" style={{ fontSize: 12 }} onClick={() => onNavigate('invoices')}>
                All invoices
              </button>
            </div>
            <InteractiveDonutChart
              slices={summary.finance.invoiceStatusBreakdown.map(b => ({
                key: b.status,
                label: b.label,
                value: b.count,
                color: b.color,
                detail: formatMoney(b.amountMinor, currency),
              }))}
              centerLabel="Invoices"
              onSelectSlice={() => onNavigate('invoices')}
              emptyText="Issue your first invoice to see status analytics."
            />
          </section>
        </div>
      )}

      {/* Interactive Analytics Charts Row 2: Sales Pipeline Funnel + Task Distribution */}
      {((summary?.crm && can('leads:read') && widgets.showPipeline) || (summary?.projects && widgets.showTasks)) && (
        <div className="grid2" style={{ marginBottom: 16 }}>
          {summary?.crm && can('leads:read') && widgets.showPipeline && (
            <section className="panel" style={{ padding: 16 }}>
              <div className="row" style={{ marginBottom: 12 }}>
                <div>
                  <h2 style={{ margin: 0, fontSize: 14.5 }}>Sales Pipeline Funnel</h2>
                  <div className="muted" style={{ fontSize: 12 }}>
                    Weighted forecast: <strong>{formatMoney(summary.crm.weightedPipelineMinor, currency)}</strong>
                  </div>
                </div>
                <span className="sp" />
                <button type="button" className="link" style={{ fontSize: 12 }} onClick={() => onNavigate('leads')}>
                  Open pipeline
                </button>
              </div>
              <InteractivePipelineFunnel
                stages={summary.crm.pipelineStages}
                formatAmount={m => formatMoney(m, currency)}
                onSelectStage={() => onNavigate('leads')}
              />
            </section>
          )}

          {summary?.projects && widgets.showTasks && (
            <section className="panel" style={{ padding: 16 }}>
              <div className="row" style={{ marginBottom: 12 }}>
                <div>
                  <h2 style={{ margin: 0, fontSize: 14.5 }}>Task Distribution</h2>
                  <div className="muted" style={{ fontSize: 12 }}>
                    {summary.projects.completedInRange} completed in selected window
                  </div>
                </div>
                <span className="sp" />
                <div className="seg">
                  <button type="button" className={taskChartMode === 'status' ? 'on' : ''} onClick={() => setTaskChartMode('status')}>
                    Status
                  </button>
                  <button type="button" className={taskChartMode === 'priority' ? 'on' : ''} onClick={() => setTaskChartMode('priority')}>
                    Priority
                  </button>
                </div>
              </div>
              <InteractiveDonutChart
                slices={(taskChartMode === 'status' ? summary.projects.taskStatusBreakdown : summary.projects.taskPriorityBreakdown).map(s => ({
                  key: 'status' in s ? s.status : s.priority,
                  label: s.label,
                  value: s.count,
                  color: s.color,
                }))}
                centerLabel={taskChartMode === 'status' ? 'Tasks' : 'Open'}
                onSelectSlice={() => onNavigate('tasks')}
                emptyText="Create tasks in any project to track velocity."
              />
            </section>
          )}
        </div>
      )}

      {/* Operational Workspace Grid */}
      <div className="grid2" style={{ gap: 16 }}>
        <div className="stack">
          {/* Tasks with interactive tabs + quick complete */}
          {widgets.showTasks && (
            <section className="panel">
              <div className="panel-h" style={{ flexWrap: 'wrap', gap: 8 }}>
                <h2>Tasks &amp; Deadlines</h2>
                <div className="row" style={{ gap: 8 }}>
                  <div className="seg">
                    <button type="button" className={taskTab === 'mine' ? 'on' : ''} onClick={() => setTaskTab('mine')}>
                      Mine ({myOpenTasks.length})
                    </button>
                    <button type="button" className={taskTab === 'overdue' ? 'on' : ''} onClick={() => setTaskTab('overdue')}>
                      Overdue
                    </button>
                    <button type="button" className={taskTab === 'all' ? 'on' : ''} onClick={() => setTaskTab('all')}>
                      All
                    </button>
                  </div>
                  <button type="button" className="link" style={{ fontSize: 12 }} onClick={() => onNavigate('mytasks')}>
                    View all
                  </button>
                </div>
              </div>
              {filteredTasks.length === 0 ? (
                <div className="panel-b muted">
                  {taskTab === 'overdue' ? 'No overdue tasks — great work!' : 'You are all caught up.'}
                </div>
              ) : (
                filteredTasks.map(t => (
                  <div key={t.id} className="mini" onClick={() => onOpenTask(t.id)} role="button" tabIndex={0}>
                    {can('tasks:write') ? (
                      <button
                        type="button"
                        className="ibtn ibtn-xs"
                        title="Mark complete"
                        onClick={e => {
                          e.stopPropagation();
                          mut.updateTask.mutate({ id: t.id, patch: { status: 'done' as TaskStatus } });
                        }}
                      >
                        <StatusIcon status={t.status} size={14} />
                      </button>
                    ) : (
                      <StatusIcon status={t.status} size={14} />
                    )}
                    <span className="k">{t.key}</span>
                    <span className="tt trunc">{t.title}</span>
                    <span className="sp" />
                    <PriorityIcon priority={t.priority} size={13} />
                    <DueBadge dueDate={t.dueDate} />
                  </div>
                ))
              )}
            </section>
          )}

          {/* Active Projects Health */}
          {widgets.showProjects && (
            <section className="panel">
              <div className="panel-h">
                <h2>Project Health</h2>
                <button type="button" className="link" style={{ fontSize: 12 }} onClick={() => onNavigate('projects')}>
                  All projects
                </button>
              </div>
              {activeProjects.length === 0 ? (
                <div className="panel-b muted">No active projects yet. Create one to get started.</div>
              ) : (
                activeProjects.slice(0, 6).map(p => {
                  const pts = activeTasks.filter(t => t.projectId === p.id);
                  const done = pts.filter(t => t.status === 'done').length;
                  const pct = pts.length ? Math.round((done / pts.length) * 100) : 0;
                  return (
                    <div key={p.id} className="mini" onClick={() => onNavigate('project', { id: p.id, tab: 'board' })} role="button" tabIndex={0}>
                      <ProjectIcon project={p} />
                      <span className="tt trunc">{p.name}</span>
                      <span className="faint" style={{ fontSize: 11.5, fontVariantNumeric: 'tabular-nums' }}>
                        {done}/{pts.length}
                      </span>
                      <ProjectStatusBadge status={p.status} />
                      <div className="row" style={{ width: 92 }}>
                        <ProgressBar value={pct} />
                      </div>
                    </div>
                  );
                })
              )}
            </section>
          )}

          {/* Engagement Documents (Proposals / Estimates / Contracts) */}
          {summary?.engagement && summary.engagement.recentDocuments.length > 0 && (
            <section className="panel">
              <div className="panel-h">
                <h2>Proposals, Estimates &amp; Contracts</h2>
                <button type="button" className="link" style={{ fontSize: 12 }} onClick={() => onNavigate('proposals')}>
                  Manage
                </button>
              </div>
              {summary.engagement.recentDocuments.map(doc => (
                <div
                  key={`${doc.kind}-${doc.id}`}
                  className="mini"
                  onClick={() => onNavigate(doc.kind === 'proposal' ? 'proposals' : doc.kind === 'estimate' ? 'estimates' : 'contracts')}
                  role="button"
                  tabIndex={0}
                >
                  <FileText size={14} style={{ color: 'var(--text-3)' }} />
                  <span className="k">{doc.number}</span>
                  <span className="tt trunc">
                    {doc.title} <span className="muted">· {doc.customerName}</span>
                  </span>
                  <span className="sp" />
                  {doc.amountMinor !== null && (
                    <span style={{ fontSize: 12, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                      {formatMoney(doc.amountMinor, doc.currency)}
                    </span>
                  )}
                  <span className="badge">{doc.status.replace('_', ' ')}</span>
                </div>
              ))}
            </section>
          )}
        </div>

        <div className="stack">
          {/* Receivables / Upcoming Invoices */}
          {summary?.finance && widgets.showRevenue && can('invoices:read') && (
            <section className="panel">
              <div className="panel-h">
                <h2>Open Receivables</h2>
                <button type="button" className="link" style={{ fontSize: 12 }} onClick={() => onNavigate('invoices')}>
                  Invoices
                </button>
              </div>
              {summary.finance.upcomingDueInvoices.length === 0 ? (
                <div className="panel-b muted">No open or overdue invoices.</div>
              ) : (
                summary.finance.upcomingDueInvoices.map(inv => (
                  <div
                    key={inv.id}
                    className="mini"
                    onClick={() => onNavigate('invoices', { id: inv.id })}
                    role="button"
                    tabIndex={0}
                  >
                    <Receipt size={14} style={{ color: inv.isOverdue ? 'var(--red)' : 'var(--text-3)' }} />
                    <span className="k">{inv.invoiceNumber}</span>
                    <span className="tt trunc">{inv.customerName}</span>
                    <span className="sp" />
                    <span style={{ fontSize: 11.5, color: inv.isOverdue ? 'var(--red)' : 'var(--text-3)' }}>
                      {inv.isOverdue ? 'Overdue ' : 'Due '}
                      {inv.dueDate}
                    </span>
                    <strong style={{ fontSize: 12.5, fontVariantNumeric: 'tabular-nums' }}>
                      {formatMoney(inv.balanceDueMinor, inv.currency)}
                    </strong>
                  </div>
                ))
              )}
            </section>
          )}

          {/* Helpdesk Queue */}
          {summary?.helpdesk && widgets.showHelpdesk && (
            <section className="panel">
              <div className="panel-h">
                <h2>Support Queue</h2>
                <button type="button" className="link" style={{ fontSize: 12 }} onClick={() => onNavigate('helpdesk')}>
                  Open Helpdesk
                </button>
              </div>
              {summary.helpdesk.recentTickets.length === 0 ? (
                <div className="panel-b muted">No open support tickets.</div>
              ) : (
                summary.helpdesk.recentTickets.map(t => (
                  <div key={t.id} className="mini" onClick={() => onNavigate('helpdesk')} role="button" tabIndex={0}>
                    <LifeBuoy size={14} style={{ color: t.priority === 'urgent' ? 'var(--red)' : 'var(--text-3)' }} />
                    <span className="k">{t.ticketNumber}</span>
                    <span className="tt trunc">
                      {t.subject} <span className="muted">· {t.customerName}</span>
                    </span>
                    <span className="sp" />
                    <span className="badge">{t.priority}</span>
                  </div>
                ))
              )}
            </section>
          )}

          {/* Team & Recent Activity */}
          {widgets.showActivity && (
            <section className="panel">
              <div className="panel-h">
                <h2>Recent Activity</h2>
                <button type="button" className="link" style={{ fontSize: 12 }} onClick={() => onNavigate('activity')}>
                  Full log
                </button>
              </div>
              <div className="panel-b col" style={{ gap: 10 }}>
                {data.activity.length === 0 ? (
                  <span className="muted">No activity recorded yet.</span>
                ) : (
                  data.activity.slice(0, 7).map(a => {
                    const actor = a.actorId ? memberMap.get(a.actorId) : null;
                    return (
                      <div key={a.id} className="row" style={{ gap: 10, fontSize: 13 }}>
                        <Avatar member={actor} sizeClass="xs" />
                        <span className="grow">
                          <strong>{actor?.name ?? 'System'}</strong> {a.verb}{' '}
                          {typeof a.metadataJson.key === 'string' && <code>{a.metadataJson.key}</code>}{' '}
                          {typeof a.metadataJson.name === 'string' && a.metadataJson.name}
                        </span>
                        <span className="faint" style={{ fontSize: 11.5, whiteSpace: 'nowrap' }}>
                          {formatRelativeTime(a.createdAt)}
                        </span>
                      </div>
                    );
                  })
                )}
              </div>
            </section>
          )}

          {/* Quick Directory Card for compact roles */}
          {!summary?.finance && !summary?.helpdesk && (
            <section className="panel" style={{ padding: 16 }}>
              <div className="row" style={{ marginBottom: 8 }}>
                <Users size={15} />
                <strong style={{ fontSize: 14 }}>Workspace Snapshot</strong>
              </div>
              <div className="row" style={{ gap: 12, flexWrap: 'wrap', fontSize: 12.5 }}>
                <span className="muted">
                  <Clock size={12} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                  Timezone: {session?.user.timezone || data.workspace.timezone}
                </span>
                <span className="muted">Team: {data.members.length} members</span>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

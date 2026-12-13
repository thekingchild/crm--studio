import { LayoutEditor, layoutPath, widgetNames, rangeOptions } from './LayoutEditor.js';
import './dashboard.css';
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
  Megaphone,
  Plus,
  Receipt,
  SlidersHorizontal,
  TrendingUp,
  Users,
} from 'lucide-react';
import { useState } from 'react';
import {
  formatMoney,
  collectionMeasures,
  displayMeasure,
  dashboardDateSchema,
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
import { InteractiveDonutChart, InteractiveGroupedBarChart, InteractivePipelineFunnel } from '../../components/Charts.js';
import { DatePicker } from '../../components/DatePicker.js';
import { Avatar, DueBadge, formatRelativeTime, PriorityIcon, ProgressBar, ProjectIcon, ProjectStatusBadge, StatusIcon, useToast } from '../../components/ui.js';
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
    tone === 'green' ? 'var(--green)' : tone === 'amber' ? 'var(--amber)' : tone === 'red' ? 'var(--red)' : tone === 'accent' ? 'var(--accent)' : 'var(--text)';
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

export function StaffDashboardPage(props: DashboardProps) {
  const { session } = useAuth();
  const { data, onNavigate, onOpenModal } = props;
  const { updateTask } = usePmMutations();
  const { toast } = useToast();
  const layouts = useQuery({
    ...fresh,
    queryKey: ['dashboard', 'layouts', session?.workspace.id, session?.user.id, session?.user.role.id, session?.user.role.permissions],
    queryFn: ({ signal }) => apiFetch<DashboardLayouts>(layoutPath, { signal }),
    refetchInterval: 30000,
  });
  const [draft, setDraft] = useState<{ version: string | null; widgets: DashboardWidget[] } | null>(null);
  const [switching, setSwitching] = useState(false);
  const [range, setRange] = useState<DashboardRangeKey>('90d');
  const [customFrom, setCustomFrom] = useState(() => new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10));
  const [customTo, setCustomTo] = useState(() => new Date().toISOString().slice(0, 10));

  if (!session || layouts.isPending)
    return (
      <div className="page" role="status">
        Loading dashboard…
      </div>
    );
  if (layouts.isError)
    return (
      <div className="page" role="alert">
        Dashboard unavailable.{' '}
        <button className="btn btn-secondary" onClick={() => void layouts.refetch()}>
          Retry
        </button>
      </div>
    );
  const library = layouts.data;
  const active = library.layouts.find(l => l.id === library.activeId);
  const available = widgetNames(library);
  const widgets = (draft?.widgets ?? active?.widgets ?? library.template).filter(w => available.has(w.id));
  const can = (permission: string) => library.role.permissions.includes(permission);
  const global: DashboardDate = range === 'custom' ? { range, from: customFrom, to: customTo } : { range };
  const reload = async () => {
    await layouts.refetch();
  };
  async function select(id: string) {
    setSwitching(true);
    try {
      await apiFetch(layoutPath, { method: 'PUT', body: JSON.stringify({ op: 'select', id: id || null, version: library.version }) });
      await reload();
      setDraft(null);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not switch layout');
      await reload();
    } finally {
      setSwitching(false);
    }
  }
  return (
    <div className="page wide staff-dashboard">
      {/* Header & Permission-Gated Quick Actions */}
      <div className="ph" style={{ alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <h1 style={{ margin: 0 }}>
              {getTimeGreeting()}, {session?.user.name.split(' ')[0]}
            </h1>
            <span className="badge">{library.role.name}</span>
          </div>
          <p style={{ marginTop: 4 }}>
            {data.workspace.name}
            {can('tasks:read') &&
              ` · ${data.tasks.filter(t => !t.isArchived && t.assigneeId === session.user.id && t.status !== 'done').length} open tasks assigned to you`}
            {can('projects:read') && ` · ${data.projects.filter(p => !p.isArchived).length} active projects`}
          </p>
        </div>

        <div className="acts" style={{ flexWrap: 'wrap' }}>
          <div className="seg" role="group" aria-label="Dashboard date range">
            {(
              [
                ['7d', '7D'],
                ['30d', '30D'],
                ['90d', '90D'],
                ['mtd', 'MTD'],
                ['ytd', 'YTD'],
                ['12m', '12M'],
                ['all', 'All'],
                ['custom', 'Custom'],
              ] as const
            ).map(([k, lbl]) => (
              <button key={k} type="button" className={range === k ? 'on' : ''} onClick={() => setRange(k)}>
                {lbl}
              </button>
            ))}
          </div>

          {range === 'custom' && (
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <div style={{ width: 145 }}>
                <DatePicker aria-label="Dashboard start date" value={customFrom} onChange={setCustomFrom} max={customTo} presets="range" />
              </div>
              <span className="faint" style={{ fontSize: 12 }}>
                →
              </span>
              <div style={{ width: 145 }}>
                <DatePicker aria-label="Dashboard end date" value={customTo} onChange={setCustomTo} min={customFrom} presets="range" />
              </div>
            </div>
          )}

          <select
            className="input dashboard-choice"
            aria-label="Dashboard layout"
            disabled={switching || !!draft}
            value={library.activeId ?? ''}
            onChange={e => void select(e.target.value)}
          >
            <option value="">Role default</option>
            {library.layouts.map(layout => (
              <option key={layout.id} value={layout.id}>
                {layout.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            aria-expanded={!!draft}
            onClick={() => setDraft(draft ? null : { widgets, version: library.version })}
          >
            <SlidersHorizontal size={13} /> {draft ? 'Close editor' : 'Customize'}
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

      {draft &&
        (draft.version !== library.version ? (
          <div role="alert" className="panel panel-b">
            Your layouts changed in another tab.{' '}
            <button className="btn btn-secondary btn-sm" onClick={() => setDraft(null)}>
              Load latest layout
            </button>
          </div>
        ) : (
          <LayoutEditor
            library={library}
            widgets={widgets}
            onChange={widgets => setDraft({ ...draft, widgets })}
            close={() => setDraft(null)}
            reload={reload}
          />
        ))}
      {!widgets.length && <div className="panel panel-b muted">No widgets are available in this layout. Customize it or choose the role default.</div>}
      <div className="dashboard-grid">
        {widgets.map(widget => {
          const report = library.reports.find(r => 'report:' + r.id === widget.id);
          const dates = widget.dates && widget.dates.range !== 'global' ? widget.dates : global;
          const label =
            widget.dates?.range === 'custom' ? widget.dates.from + ' – ' + widget.dates.to : rangeOptions.find(([key]) => key === widget.dates?.range)?.[1];
          return (
            <div key={widget.id} className={'dashboard-cell span-' + widget.width} data-widget={widget.id}>
              {label && <div className="dashboard-window">{label}</div>}
              {!dashboardDateSchema.safeParse(dates).success ? (
                <p role="alert">Check the selected dates.</p>
              ) : report ? (
                <ReportPanel report={report} dates={widget.dates ? dates : undefined} role={library.role} />
              ) : (
                <BuiltInPanel {...props} updateTask={updateTask} widget={widget} dates={dates} role={library.role} />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ReportPanel({ report, dates, role }: { report: DashboardReport; dates?: DashboardDate; role: DashboardLayouts['role'] }) {
  const { session } = useAuth();
  const qs = dates ? queryDates(dates) : new URLSearchParams();
  qs.set('source', JSON.stringify({ id: report.id, revision: report.revision }));
  const preview = useQuery({
    ...fresh,
    queryKey: ['dashboard', 'summary', session?.workspace.id, session?.user.id, role, 'custom', qs.toString()],
    queryFn: ({ signal }) => apiFetch<{ report: CustomReportPreview }>('/api/v1/reports/custom/preview?' + qs, { signal }),
  });
  if (preview.isError)
    return (
      <div className="panel panel-b" role="alert">
        This report is unavailable.{' '}
        <button className="btn btn-secondary btn-sm" onClick={() => void preview.refetch()}>
          Retry
        </button>
      </div>
    );
  if (preview.isPending || preview.isFetching) return <p role="status">Loading report…</p>;
  const result = preview.data.report;
  return (
    <section className="panel">
      <div className="panel-h">
        <h2>{report.name}</h2>
        <span className="muted">
          Issued {result.range.from} – {result.range.to}
        </span>
      </div>
      {result.comparableDays < result.requestedDays && (
        <div className="panel-b muted">
          Only {result.comparableDays} of {result.requestedDays} dates have complete follow-up.
        </div>
      )}
      {result.rows.length === 0 ? (
        <p className="panel-b muted">No matching invoices.</p>
      ) : (
        <div className="dashboard-report" tabIndex={0}>
          <table className="perm-t" aria-label={report.name}>
            <thead>
              <tr>
                <th>Period</th>
                <th>Group</th>
                <th>Currency</th>
                {report.measures.map(m => (
                  <th key={m}>{collectionMeasures[m].label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result.rows.map(row => (
                <tr key={row.group}>
                  <td>{row.period === 'current' ? 'Selected' : 'Previous'}</td>
                  <td>{row.label}</td>
                  <td>{row.currency}</td>
                  {report.measures.map((m, i) => (
                    <td key={m}>{displayMeasure(m, row.values[i]!, row.currency)}</td>
                  ))}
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
  distribution: 'projects',
  support: 'helpdesk',
  documents: 'engagement',
};
function BuiltInPanel({
  data,
  onNavigate,
  onOpenTask,
  updateTask,
  widget,
  dates,
  role,
}: DashboardProps & {
  updateTask: ReturnType<typeof usePmMutations>['updateTask'];
  widget: DashboardWidget;
  dates: DashboardDate;
  role: DashboardLayouts['role'];
}) {
  const { session } = useAuth();
  const can = (permission: string) => role.permissions.includes(permission);

  const [taskTab, setTaskTab] = useState<'mine' | 'overdue' | 'all'>('mine');
  const [taskChartMode, setTaskChartMode] = useState<'status' | 'priority'>('status');

  const qs = queryDates(dates);
  const section = sections[widget.id];
  if (widget.dates && section) qs.set('section', section);
  const query = useQuery({
    ...fresh,
    queryKey: ['dashboard', 'summary', session?.workspace.id, session?.user.id, role, qs.toString()],
    queryFn: ({ signal }) => apiFetch<{ summary: StaffDashboardSummaryDto }>('/api/v1/dashboard/summary?' + qs, { signal }),
  });
  if (query.isError)
    return (
      <div className="panel panel-b" role="alert">
        Widget unavailable.{' '}
        <button className="btn btn-secondary btn-sm" onClick={() => void query.refetch()}>
          Retry
        </button>
      </div>
    );
  if (query.isPending)
    return (
      <div className="panel panel-b muted" role="status">
        Loading…
      </div>
    );
  const { summary } = query.data;
  const { finance: activeFinance, crm: activeCrm, projects: activeProjectsSection, helpdesk: activeHelpdesk, currency } = summary;
  const matches = (date: string | null) =>
    !widget.dates || summary.range.key === 'all' || (!!date && date.slice(0, 10) >= summary.range.from && date.slice(0, 10) <= summary.range.to);
  if (widget.id === 'attention')
    return summary.actionCenter.length > 0 ? (
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(250px,100%), 1fr))', gap: 10 }}>
        {summary.actionCenter.map(item => {
          const borderCol = item.severity === 'danger' ? 'var(--red)' : item.severity === 'warning' ? 'var(--amber)' : 'var(--accent)';
          const bgCol = item.severity === 'danger' ? 'var(--red-soft)' : item.severity === 'warning' ? 'var(--amber-soft)' : 'var(--accent-soft)';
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
    ) : null;
  if (widget.id === 'metrics')
    return (
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(180px,100%), 1fr))', gap: 12 }}>
        {summary?.finance && (
          <>
            {can('payments:read') && (
              <DashboardKpi
                label="Net Collected"
                value={formatMoney(summary.finance.netCollectedMinor, currency)}
                sub={
                  can('invoices:read')
                    ? `Collection rate: ${summary.finance.collectionRatePct}% · MRR ${formatMoney(summary.finance.mrrMinor, currency)}`
                    : undefined
                }
                tone="green"
                icon={<CreditCard size={14} />}
                onClick={() => onNavigate(can('reports:read') ? 'reports' : 'payments')}
              />
            )}
            {can('invoices:read') && (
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
            )}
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

        {summary.engagement && (can('proposals:read') || can('contracts:read')) && (
          <DashboardKpi
            label="Proposals & Contracts"
            value={summary.engagement.openProposals + summary.engagement.pendingSignatures}
            sub={`${summary.engagement.activeContracts} active contracts · ${summary.engagement.openProposals} open proposals`}
            icon={<FileSignature size={14} />}
            onClick={() => onNavigate(can('proposals:read') ? 'proposals' : 'contracts')}
          />
        )}

        {summary.projects && can('projects:read') && (
          <DashboardKpi
            label="Active Projects"
            value={summary.projects.activeProjects}
            sub={`${summary.projects.onTrackProjects} on track · ${summary.projects.atRiskProjects} at risk`}
            icon={<FolderKanban size={14} />}
            onClick={() => onNavigate('projects')}
          />
        )}
        {summary.projects && can('tasks:read') && (
          <DashboardKpi
            label="Tasks Velocity"
            value={summary.projects.completionRatePct + '%'}
            sub={
              `${summary.projects.myOpenTasks} mine · ${summary.projects.overdueTasks} overdue` +
              (can('projects:read') ? ` · ${summary.projects.billableHoursInRange}h billable` : '')
            }
            tone={summary.projects.overdueTasks > 0 ? 'amber' : 'default'}
            icon={<CheckCircle2 size={14} />}
            onClick={() => onNavigate('mytasks')}
          />
        )}
        {summary?.helpdesk && (
          <DashboardKpi
            label="Open Tickets"
            value={summary.helpdesk.openTickets}
            sub={
              summary.helpdesk.slaBreachedCount > 0
                ? `${summary.helpdesk.slaBreachedCount} SLA breached · ${summary.helpdesk.unassignedTickets} unassigned`
                : `${summary.helpdesk.createdInRange} new · ${summary.helpdesk.resolvedInRange} resolved`
            }
            tone={summary.helpdesk.slaBreachedCount > 0 ? 'red' : 'default'}
            icon={<LifeBuoy size={14} />}
            onClick={() => onNavigate('helpdesk')}
          />
        )}

        {summary?.campaigns && (
          <DashboardKpi
            label="Email Campaigns"
            value={summary.campaigns.emailsSentInRange.toLocaleString()}
            sub={`${summary.campaigns.campaignsSentInRange} sent · ${summary.campaigns.avgOpenRatePct}% open · ${summary.campaigns.avgClickRatePct}% click`}
            tone="accent"
            icon={<Megaphone size={14} />}
            onClick={() => onNavigate('campaigns')}
          />
        )}
      </div>
    );
  if (widget.id === 'revenue' && activeFinance)
    return (
      <section className="panel" style={{ padding: 16 }}>
        <div className="row" style={{ marginBottom: 12, gap: 8, flexWrap: 'wrap' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 14.5 }}>Revenue, Collections &amp; Expenses</h2>
            {can('payments:read') && can('expenses:read') && (
              <div className="muted" style={{ fontSize: 12 }}>
                Net profit in period:{' '}
                <strong style={{ color: activeFinance.netProfitMinor >= 0 ? 'var(--green)' : 'var(--red)' }}>
                  {formatMoney(activeFinance.netProfitMinor, currency)}
                </strong>
              </div>
            )}
          </div>
          <span className="sp" />
          {can('reports:read') && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => onNavigate('reports')}>
              <BarChart3 size={13} /> Full Reports
            </button>
          )}
        </div>
        <InteractiveGroupedBarChart
          labels={activeFinance.monthlyCashflow.map(m => m.label)}
          series={[
            {
              key: 'invoiced',
              label: 'Invoiced',
              color: 'var(--accent)',
              values: activeFinance.monthlyCashflow.map(m => m.invoicedMinor),
            },
            {
              key: 'collected',
              label: 'Collected',
              color: 'var(--green)',
              values: activeFinance.monthlyCashflow.map(m => m.collectedMinor),
            },
            {
              key: 'expenses',
              label: 'Expenses',
              color: 'var(--amber)',
              values: activeFinance.monthlyCashflow.map(m => m.expensesMinor),
            },
          ].filter(item => can(item.key === 'invoiced' ? 'invoices:read' : item.key === 'collected' ? 'payments:read' : 'expenses:read'))}
          formatValue={v => formatMoney(v, currency)}
          emptyText="No billing or payment transactions recorded in this window."
        />
      </section>
    );
  if (widget.id === 'invoices' && activeFinance)
    return (
      <section className="panel" style={{ padding: 16 }}>
        <div className="row" style={{ marginBottom: 12, gap: 8 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 14.5 }}>Invoice Status Breakdown</h2>
            <div className="muted" style={{ fontSize: 12 }}>
              Click a segment to inspect
            </div>
          </div>
          <span className="sp" />
          <button type="button" className="link" style={{ fontSize: 12 }} onClick={() => onNavigate('invoices')}>
            All invoices
          </button>
        </div>
        <InteractiveDonutChart
          slices={activeFinance.invoiceStatusBreakdown.map(b => ({
            key: b.status,
            label: b.label,
            value: b.count,
            color: b.color,
            detail: formatMoney(b.amountMinor, currency),
          }))}
          centerLabel="Invoices"
          onSelectSlice={() => onNavigate('invoices')}
          emptyText="No invoices issued in this date range."
        />
      </section>
    );
  if (widget.id === 'pipeline' && activeCrm)
    return (
      <section className="panel" style={{ padding: 16 }}>
        <div className="row" style={{ marginBottom: 12, gap: 8, flexWrap: 'wrap' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 14.5 }}>Sales Pipeline Funnel</h2>
            <div className="muted" style={{ fontSize: 12 }}>
              Weighted forecast: <strong>{formatMoney(activeCrm.weightedPipelineMinor, currency)}</strong>
            </div>
          </div>
          <span className="sp" />
          <button type="button" className="link" style={{ fontSize: 12 }} onClick={() => onNavigate('leads')}>
            Open pipeline
          </button>
        </div>
        <InteractivePipelineFunnel stages={activeCrm.pipelineStages} formatAmount={m => formatMoney(m, currency)} onSelectStage={() => onNavigate('leads')} />
      </section>
    );
  if (widget.id === 'distribution' && activeProjectsSection)
    return (
      <section className="panel" style={{ padding: 16 }}>
        <div className="row" style={{ marginBottom: 12, gap: 8, flexWrap: 'wrap' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 14.5 }}>Task Distribution</h2>
            <div className="muted" style={{ fontSize: 12 }}>
              {activeProjectsSection.completedInRange} completed in selected window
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
          slices={(taskChartMode === 'status' ? activeProjectsSection.taskStatusBreakdown : activeProjectsSection.taskPriorityBreakdown).map(s => ({
            key: 'status' in s ? s.status : s.priority,
            label: s.label,
            value: s.count,
            color: s.color,
          }))}
          centerLabel={taskChartMode === 'status' ? 'Tasks' : 'Open'}
          onSelectSlice={() => onNavigate('tasks')}
          emptyText="No tasks updated in this date range."
        />
      </section>
    );
  if (widget.id === 'deadlines') {
    const meId = session?.user.id;
    const activeTasks = data.tasks.filter(t => !t.isArchived && matches(t.dueDate));
    const myOpenTasks = activeTasks.filter(t => t.assigneeId === meId && t.status !== 'done');
    const todayStr = new Date().toISOString().slice(0, 10);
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
          <div className="panel-b muted">{taskTab === 'overdue' ? 'No overdue tasks — great work!' : 'You are all caught up.'}</div>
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
                    updateTask.mutate({ id: t.id, patch: { status: 'done' as TaskStatus } });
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
    );
  }
  if (widget.id === 'projects') {
    const activeProjects = data.projects.filter(p => !p.isArchived && matches(p.dueDate));
    const activeTasks = can('tasks:read') ? data.tasks.filter(t => !t.isArchived) : [];

    return (
      <section className="panel">
        <div className="panel-h">
          <h2>Project Health</h2>
          <button type="button" className="link" style={{ fontSize: 12 }} onClick={() => onNavigate('projects')}>
            All projects
          </button>
        </div>
        {activeProjects.length === 0 ? (
          <div className="panel-b muted">No matching active projects.</div>
        ) : (
          activeProjects.slice(0, 6).map(p => {
            const pts = activeTasks.filter(t => t.projectId === p.id);
            const done = pts.filter(t => t.status === 'done').length;
            const pct = pts.length ? Math.round((done / pts.length) * 100) : 0;
            return (
              <div key={p.id} className="mini" onClick={() => onNavigate('project', { id: p.id, tab: 'board' })} role="button" tabIndex={0}>
                <ProjectIcon project={p} />
                <span className="tt trunc">{p.name}</span>
                {can('tasks:read') && (
                  <span className="faint" style={{ fontSize: 11.5, fontVariantNumeric: 'tabular-nums' }}>
                    {done}/{pts.length}
                  </span>
                )}
                <ProjectStatusBadge status={p.status} />
                {can('tasks:read') && (
                  <div className="row" style={{ width: 92 }}>
                    <ProgressBar value={pct} />
                  </div>
                )}
              </div>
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
          <h2>Proposals, Estimates &amp; Contracts</h2>
          <button
            type="button"
            className="link"
            style={{ fontSize: 12 }}
            onClick={() => onNavigate(can('proposals:read') ? 'proposals' : can('contracts:read') ? 'contracts' : 'estimates')}
          >
            Manage
          </button>
        </div>
        {summary.engagement.recentDocuments.length === 0 && <div className="panel-b muted">No open documents in this period.</div>}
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
              <span style={{ fontSize: 12, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{formatMoney(doc.amountMinor, doc.currency)}</span>
            )}
            <span className="badge">{doc.status.replace('_', ' ')}</span>
          </div>
        ))}
      </section>
    );
  if (widget.id === 'receivables' && summary.finance)
    return (
      <section className="panel">
        <div className="panel-h">
          <h2>Open Receivables</h2>
          <button type="button" className="link" style={{ fontSize: 12 }} onClick={() => onNavigate('invoices')}>
            Invoices
          </button>
        </div>
        {summary.finance.upcomingDueInvoices.length === 0 ? (
          <div className="panel-b muted">No matching open invoices.</div>
        ) : (
          summary.finance.upcomingDueInvoices.map(inv => (
            <div key={inv.id} className="mini" onClick={() => onNavigate('invoices', { id: inv.id })} role="button" tabIndex={0}>
              <Receipt size={14} style={{ color: inv.isOverdue ? 'var(--red)' : 'var(--text-3)' }} />
              <span className="k">{inv.invoiceNumber}</span>
              <span className="tt trunc">{inv.customerName}</span>
              <span className="sp" />
              <span style={{ fontSize: 11.5, color: inv.isOverdue ? 'var(--red)' : 'var(--text-3)' }}>
                {inv.isOverdue ? 'Overdue ' : 'Due '}
                {inv.dueDate}
              </span>
              <strong style={{ fontSize: 12.5, fontVariantNumeric: 'tabular-nums' }}>{formatMoney(inv.balanceDueMinor, inv.currency)}</strong>
            </div>
          ))
        )}
      </section>
    );
  if (widget.id === 'support' && activeHelpdesk)
    return (
      <section className="panel">
        <div className="panel-h" style={{ flexWrap: 'wrap', gap: 8 }}>
          <div>
            <h2>Support Queue</h2>
            <span className="faint" style={{ fontSize: 11.5 }}>
              {activeHelpdesk.createdInRange} created · {activeHelpdesk.resolvedInRange} resolved in window
            </span>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button type="button" className="link" style={{ fontSize: 12 }} onClick={() => onNavigate('helpdesk')}>
              Open Helpdesk
            </button>
          </div>
        </div>
        {activeHelpdesk.recentTickets.length === 0 ? (
          <div className="panel-b muted">No open tickets updated in this period.</div>
        ) : (
          activeHelpdesk.recentTickets.map(t => (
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
    );
  if (widget.id === 'activity') {
    const memberMap = new Map(data.members.map(m => [m.id, m]));
    const activity = data.activity.filter(
      a =>
        matches(a.createdAt) &&
        (a.entityType === 'project'
          ? can('projects:read')
          : ['task', 'subtask'].includes(a.entityType)
            ? can('tasks:read')
            : can('projects:read') && can('tasks:read')),
    );

    return (
      <section className="panel">
        <div className="panel-h">
          <h2>Recent Activity</h2>
          <button type="button" className="link" style={{ fontSize: 12 }} onClick={() => onNavigate('activity')}>
            Full log
          </button>
        </div>
        <div className="panel-b col" style={{ gap: 10 }}>
          {activity.length === 0 ? (
            <span className="muted">No activity recorded yet.</span>
          ) : (
            activity.slice(0, 7).map(a => {
              const actor = a.actorId ? memberMap.get(a.actorId) : null;
              return (
                <div key={a.id} className="row" style={{ gap: 10, fontSize: 13 }}>
                  <Avatar member={actor} sizeClass="xs" />
                  <span className="grow">
                    <strong>{actor?.name ?? 'System'}</strong> {a.verb} {typeof a.metadataJson.key === 'string' && <code>{a.metadataJson.key}</code>}{' '}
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
    );
  }
  if (widget.id === 'snapshot')
    return (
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
    );
  return null;
}

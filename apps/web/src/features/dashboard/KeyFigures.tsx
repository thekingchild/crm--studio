import { dashboardIndicators, type DashboardIndicator, type DashboardLayouts, type StaffDashboardSummaryDto } from '@crm-studio/shared';
import {
  ArrowUpRight,
  Building2,
  ChartNoAxesCombined,
  CheckCircle2,
  ChevronDown,
  CreditCard,
  FileSignature,
  FileText,
  FolderKanban,
  LifeBuoy,
  Megaphone,
  Receipt,
  TrendingUp,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import { useLocale } from '../../components/Localization.js';
import { buildWorkspacePath } from '../../lib/router.js';

interface Props {
  summary: StaffDashboardSummaryDto;
  role: DashboardLayouts['role'];
  onNavigate: (route: string) => void;
  retry: () => void;
}

const sources = {
  payments: 'Payments',
  invoices: 'Invoices',
  leads: 'Leads',
  expenses: 'Expenses',
  customers: 'Customers',
  projects: 'Projects',
  tasks: 'Tasks',
  helpdesk: 'Helpdesk',
  proposals: 'Proposals',
  contracts: 'Contracts',
  estimates: 'Estimates',
  campaigns: 'Campaigns',
};

interface Figure {
  label: string;
  icon: LucideIcon;
  value?: number;
  monetary?: boolean;
  basis: string;
  routes: (keyof typeof sources)[];
  detail?: string;
}

export function KeyFigures({ summary, role, onNavigate, retry }: Props) {
  const { money, locale } = useLocale();
  const { finance, crm, projects, helpdesk, engagement, campaigns, currency, range } = summary;
  const period = range.label;
  const amount = (value: number) => money(value, currency);
  // Both responses can change independently during a role update.
  const allowed = dashboardIndicators(permission => role.permissions.includes(permission));
  const visible = allowed.filter(key => summary.indicators.includes(key));
  const figures: Record<DashboardIndicator, Figure> = {
    collections: {
      label: 'Net collections',
      icon: CreditCard,
      value: finance?.netCollectedMinor,
      monetary: true,
      basis: period,
      routes: ['payments'],
      detail:
        finance && visible.includes('receivables') && finance.invoicedMinor > 0
          ? `Receipts vs. invoices issued · ${finance.collectionRatePct}% (capped at 100%)`
          : undefined,
    },
    receivables: {
      label: 'Outstanding receivables',
      icon: Receipt,
      value: finance?.outstandingArMinor,
      monetary: true,
      basis: 'Current balance',
      routes: ['invoices'],
      detail: finance && `${finance.overdueCount} overdue · ${amount(finance.overdueArMinor)} · Monthly recurring revenue ${amount(finance.mrrMinor)}`,
    },
    pipeline: {
      label: 'Pipeline value',
      icon: TrendingUp,
      value: crm?.pipelineValueMinor,
      monetary: true,
      basis: `Created · ${period}`,
      routes: ['leads'],
      detail: crm && `${crm.openLeadsCount} open leads · ${crm.winRatePct}% win rate`,
    },
    profit: {
      label: 'Net profit',
      icon: ChartNoAxesCombined,
      value: finance?.netProfitMinor,
      monetary: true,
      basis: period,
      routes: ['payments', 'expenses'],
      detail: 'Net collections less expenses',
    },
    customers: {
      label: 'Active customers',
      icon: Building2,
      value: crm?.activeCustomers,
      basis: 'Current count',
      routes: ['customers'],
      detail: crm && `${crm.newCustomersInRange} new in period · ${crm.totalCustomers} total`,
    },
    expenses: {
      label: 'Expenses',
      icon: Wallet,
      value: finance?.expensesMinor,
      monetary: true,
      basis: period,
      routes: ['expenses'],
    },
    projects: {
      label: 'Active projects',
      icon: FolderKanban,
      value: projects?.activeProjects,
      basis: 'Current count',
      routes: ['projects'],
      detail: projects && `${projects.onTrackProjects} on track · ${projects.atRiskProjects} at risk`,
    },
    tasks: {
      label: 'Open tasks',
      icon: CheckCircle2,
      value: projects?.totalOpenTasks,
      basis: 'Current count',
      routes: ['tasks'],
      detail:
        projects &&
        `${projects.myOpenTasks} mine · ${projects.overdueTasks} overdue · ${projects.completionRatePct}% of tasks updated in period complete` +
          (visible.includes('projects') ? ` · ${projects.billableHoursInRange}h billable` : ''),
    },
    tickets: {
      label: 'Open tickets',
      icon: LifeBuoy,
      value: helpdesk?.openTickets,
      basis: 'Current count',
      routes: ['helpdesk'],
      detail:
        helpdesk &&
        `${helpdesk.slaBreachedCount} SLA breaches · ${helpdesk.unassignedTickets} unassigned · ${helpdesk.createdInRange} new · ${helpdesk.resolvedInRange} resolved in period`,
    },
    proposals: {
      label: 'Open proposals',
      icon: FileText,
      value: engagement?.openProposals,
      basis: `Issued · ${period}`,
      routes: ['proposals'],
      detail:
        engagement && visible.includes('contracts')
          ? `${engagement.openProposals + engagement.pendingSignatures} including contracts awaiting signature`
          : undefined,
    },
    contracts: {
      label: 'Contracts awaiting signature',
      icon: FileSignature,
      value: engagement?.pendingSignatures,
      basis: `Started or created · ${period}`,
      routes: ['contracts'],
      detail: engagement && `${engagement.activeContracts} active contracts`,
    },
    estimates: {
      label: 'Open estimates',
      icon: FileText,
      value: engagement?.openEstimates,
      basis: `Issued · ${period}`,
      routes: ['estimates'],
    },
    campaigns: {
      label: 'Emails sent',
      icon: Megaphone,
      value: campaigns?.emailsSentInRange,
      basis: period,
      routes: ['campaigns'],
      detail: campaigns && `${campaigns.campaignsSentInRange} campaigns · ${campaigns.avgOpenRatePct}% open · ${campaigns.avgClickRatePct}% click`,
    },
  };
  const primary = visible.slice(0, 5);
  const more = visible.filter((key, index) => index >= primary.length || figures[key].detail);
  const available = (figure: Figure): figure is Figure & { value: number } => Number.isSafeInteger(figure.value);
  function display(figure: Figure) {
    if (!available(figure)) return 'Unavailable';
    return figure.monetary ? amount(figure.value) : figure.value.toLocaleString(locale);
  }
  function links(figure: Figure) {
    return (
      <span className="figure-sources">
        {figure.routes.map(route => (
          <a
            key={route}
            href={buildWorkspacePath(route)}
            aria-label={`${figure.label} source, ${sources[route]}`}
            onClick={event => {
              if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
              event.preventDefault();
              onNavigate(route);
            }}
          >
            {sources[route]} <ArrowUpRight size={13} aria-hidden />
          </a>
        ))}
      </span>
    );
  }

  return (
    <section aria-label="Key figures">
      <div className="dashboard-heading">
        <h2 className="sec">Key figures</h2>
        {visible.length < Object.keys(figures).length && <span>Access limited by role</span>}
      </div>
      {!!primary.length && (
        <div className="figure-grid">
          {primary.map(key => {
            const figure = figures[key];
            const Icon = figure.icon;
            const value = display(figure);
            return (
              <article className="panel figure-card" key={key}>
                <h3>
                  <Icon size={15} aria-hidden />
                  {figure.label}
                </h3>
                <strong className="figure-value" data-negative={(figure.value ?? 0) < 0} style={{ fontSize: `clamp(14px, ${180 / value.length}cqi, 22px)` }}>
                  {value}
                </strong>
                <span className="figure-basis">
                  {figure.monetary && currency + ' · '}
                  {figure.basis}
                </span>
                {links(figure)}
              </article>
            );
          })}
        </div>
      )}
      {visible.some(key => !available(figures[key])) && (
        <div className="query-message">
          <span role="alert">Some figures are unavailable.</span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={retry}>
            Retry figures
          </button>
        </div>
      )}
      {!!more.length && (
        <details className="figure-details">
          <summary>
            <ChevronDown size={14} aria-hidden />
            More figures <span>{period}</span>
          </summary>
          <div className="figure-breakdown">
            {more.map(key => {
              const figure = figures[key];
              return (
                <div key={key}>
                  <strong>{figure.label}</strong>
                  {!primary.includes(key) && (
                    <span>
                      {display(figure)} · {figure.basis}
                    </span>
                  )}
                  {available(figure) && figure.detail && <span>{figure.detail}</span>}
                  {links(figure)}
                </div>
              );
            })}
          </div>
        </details>
      )}
    </section>
  );
}

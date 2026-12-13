import { figureLabels } from './figure-layout.js';
import './figure-layout.css';
import { MissingRates } from './FinanceDetails.js';
import { ComparisonPeriod, FigureComparison } from './FigureComparison.js';
import {
  arrangeFigures,
  type DashboardFigure,
  dashboardIndicators,
  type DashboardIndicator,
  type DashboardLayouts,
  type StaffDashboardSummaryDto,
} from '@crm-studio/shared';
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
import { dashboardLink } from './dashboard-links.js';

interface Props {
  summary: StaffDashboardSummaryDto;
  preferences?: DashboardFigure[];
  role: DashboardLayouts['role'];
  onNavigate: (route: string, params?: Record<string, string>) => void;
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

export function KeyFigures({ summary, role, onNavigate, retry, preferences }: Props) {
  const { money, locale, t, date, plural } = useLocale();
  const { finance, crm, projects, helpdesk, engagement, campaigns, currency, range } = summary;
  const period = range.key === 'custom' ? date(range.from) + ' – ' + date(range.to) : t(range.label);
  const number = (value: number) => value?.toLocaleString(locale) ?? '—';
  const percent = (value: number) => (value / 100).toLocaleString(locale, { style: 'percent', maximumFractionDigits: 2 });
  const amount = (value: number) => money(value, currency);
  // Both responses can change independently during a role update.
  const allowed = dashboardIndicators(permission => role.permissions.includes(permission));
  const granted = allowed.filter(key => summary.indicators.includes(key));
  const layout = arrangeFigures(granted, preferences);
  const visible = layout.filter(f => f.placement !== 'hide').map(f => f.id);
  const figures: Record<DashboardIndicator, Figure> = {
    collections: {
      label: t(figureLabels.collections),
      icon: CreditCard,
      value: finance?.netCollectedMinor,
      monetary: true,
      basis: period,
      routes: ['payments'],
      detail: t('Receipts use payment dates, include older invoices and deduct refunds. Credits are not cash.'),
    },
    receivables: {
      label: t(figureLabels.receivables),
      icon: Receipt,
      value: finance?.outstandingArMinor,
      monetary: true,
      basis: t('Current balance'),
      routes: ['invoices'],
      detail:
        finance &&
        t('{count} overdue · {amount} · Monthly recurring revenue {mrr}', {
          count: number(finance.overdueCount),
          amount: amount(finance.overdueArMinor),
          mrr: amount(finance.mrrMinor),
        }),
    },
    pipeline: {
      label: t(figureLabels.pipeline),
      icon: TrendingUp,
      value: crm?.pipelineValueMinor,
      monetary: true,
      basis: t('Created · {period}', { period }),
      routes: ['leads'],
      detail: crm && plural(crm.openLeadsCount, '{count} open lead', '{count} open leads') + ' · ' + t('{rate} win rate', { rate: percent(crm.winRatePct) }),
    },
    profit: {
      label: t(figureLabels.profit),
      icon: ChartNoAxesCombined,
      value: finance?.netProfitMinor,
      monetary: true,
      basis: period,
      routes: ['payments', 'expenses'],
      detail: t('Net collections less expenses'),
    },
    customers: {
      label: t(figureLabels.customers),
      icon: Building2,
      value: crm?.activeCustomers,
      basis: t('Current count'),
      routes: ['customers'],
      detail: crm && t('{added} new in period · {total} total', { added: number(crm.newCustomersInRange), total: number(crm.totalCustomers) }),
    },
    expenses: {
      label: t(figureLabels.expenses),
      icon: Wallet,
      value: finance?.expensesMinor,
      monetary: true,
      basis: period,
      routes: ['expenses'],
    },
    projects: {
      label: t(figureLabels.projects),
      icon: FolderKanban,
      value: projects?.activeProjects,
      basis: t('Current count'),
      routes: ['projects'],
      detail: projects && t('{onTrack} on track · {atRisk} at risk', { onTrack: number(projects.onTrackProjects), atRisk: number(projects.atRiskProjects) }),
    },
    tasks: {
      label: t(figureLabels.tasks),
      icon: CheckCircle2,
      value: projects?.totalOpenTasks,
      basis: t('Current count'),
      routes: ['tasks'],
      detail:
        projects &&
        t('{mine} mine · {overdue} overdue · {rate} of tasks updated in period complete', {
          mine: number(projects.myOpenTasks),
          overdue: number(projects.overdueTasks),
          rate: percent(projects.completionRatePct),
        }) + (visible.includes('projects') ? ' · ' + t('{hours}h billable', { hours: number(projects.billableHoursInRange) }) : ''),
    },
    tickets: {
      label: t(figureLabels.tickets),
      icon: LifeBuoy,
      value: helpdesk?.openTickets,
      basis: t('Current count'),
      routes: ['helpdesk'],
      detail:
        helpdesk &&
        plural(helpdesk.slaBreachedCount, '{count} SLA breach', '{count} SLA breaches') +
          ' · ' +
          t('{unassigned} unassigned · {created} new · {resolved} resolved in period', {
            unassigned: number(helpdesk.unassignedTickets),
            created: number(helpdesk.createdInRange),
            resolved: number(helpdesk.resolvedInRange),
          }),
    },
    proposals: {
      label: t(figureLabels.proposals),
      icon: FileText,
      value: engagement?.openProposals,
      basis: t('Issued · {period}', { period }),
      routes: ['proposals'],
      detail:
        engagement && visible.includes('contracts')
          ? t('{count} including contracts awaiting signature', { count: number(engagement.openProposals + engagement.pendingSignatures) })
          : undefined,
    },
    contracts: {
      label: t(figureLabels.contracts),
      icon: FileSignature,
      value: engagement?.pendingSignatures,
      basis: t('Started or created · {period}', { period }),
      routes: ['contracts'],
      detail: engagement && plural(engagement.activeContracts, '{count} active contract', '{count} active contracts'),
    },
    estimates: {
      label: t(figureLabels.estimates),
      icon: FileText,
      value: engagement?.openEstimates,
      basis: t('Issued · {period}', { period }),
      routes: ['estimates'],
    },
    campaigns: {
      label: t(figureLabels.campaigns),
      icon: Megaphone,
      value: campaigns?.emailsSentInRange,
      basis: period,
      routes: ['campaigns'],
      detail:
        campaigns &&
        plural(campaigns.campaignsSentInRange, '{count} campaign', '{count} campaigns') +
          ' · ' +
          t('{open} open · {click} click', { open: percent(campaigns.avgOpenRatePct), click: percent(campaigns.avgClickRatePct) }),
    },
  };
  const missing = new Set(visible.includes('pipeline') ? crm?.unconvertedCurrencies : []);
  for (const row of finance?.byCurrency ?? []) {
    if (
      row.missingRate &&
      ((visible.includes('receivables') && (row.aging.totalOutstandingMinor || row.mrrMinor)) ||
        ((visible.includes('collections') || visible.includes('profit')) && row.netCollectedMinor) ||
        ((visible.includes('expenses') || visible.includes('profit')) && row.expensesMinor))
    )
      missing.add(row.currency);
  }
  const primary = layout.filter(f => f.placement === 'pin').map(f => f.id);
  const more = visible.filter(key => !primary.includes(key) || figures[key].detail);
  const available = (figure: Figure): figure is Figure & { value: number } => Number.isSafeInteger(figure.value);
  function display(figure: Figure) {
    if (!available(figure)) return t('Unavailable');
    return figure.monetary ? amount(figure.value) : figure.value.toLocaleString(locale);
  }
  function links(figure: Figure, key: DashboardIndicator) {
    return (
      <span className="figure-sources">
        {figure.routes.map(route => {
          const { href, params } = dashboardLink(summary, key === 'profit' ? (route === 'expenses' ? 'expenses' : 'collections') : key);
          return (
            <a
              key={route}
              href={href}
              aria-label={t('{label} source, {source}', { label: figure.label, source: t(sources[route]) })}
              onClick={event => {
                if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
                event.preventDefault();
                onNavigate(route, params);
              }}
            >
              {t(sources[route])} <ArrowUpRight size={13} aria-hidden />
            </a>
          );
        })}
      </span>
    );
  }

  return (
    <section aria-label={t('Key figures')}>
      <div className="dashboard-heading">
        <h2 className="sec">{t('Key figures')}</h2>
        {granted.length < Object.keys(figures).length && <span>{t('Access limited by role')}</span>}
      </div>
      {!visible.length && granted.length > 0 && <p className="muted">{t('All indicators are hidden. Choose Customize to show them.')}</p>}
      <MissingRates codes={[...missing]} />
      <ComparisonPeriod range={range} visible={visible} />
      {!!primary.length && (
        <div className="figure-grid">
          {primary.map(key => {
            const figure = figures[key];
            const Icon = figure.icon;
            const value = display(figure);
            return (
              <article
                className="panel figure-card"
                key={key}
                data-indicator={key}
                data-size={layout.find(f => f.id === key)?.width}
                data-long={value.length > 14}
              >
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
                <FigureComparison summary={summary} indicator={key} current={figure.value} />
                {links(figure, key)}
              </article>
            );
          })}
        </div>
      )}
      {visible.some(key => !available(figures[key])) && (
        <div className="query-message">
          <span role="alert">{t('Some figures are unavailable.')}</span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={retry}>
            {t('Retry figures')}
          </button>
        </div>
      )}
      {!!more.length && (
        <details className="figure-details">
          <summary>
            <ChevronDown size={14} aria-hidden />
            {t('More figures')} <span>{period}</span>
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
                  {!primary.includes(key) && <FigureComparison summary={summary} indicator={key} current={figure.value} />}
                  {available(figure) && figure.detail && <span>{figure.detail}</span>}
                  {links(figure, key)}
                </div>
              );
            })}
          </div>
        </details>
      )}
    </section>
  );
}

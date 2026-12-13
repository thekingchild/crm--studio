import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, Table2 } from 'lucide-react';
import type { DashboardLayouts, StaffDashboardSummaryDto } from '@crm-studio/shared';
import { useLocale } from '../../components/Localization.js';
import { FinanceDetails, MissingRates } from './FinanceDetails.js';
import { dashboardLink } from './dashboard-links.js';
import './dashboard-charts.css';

interface ChartProps {
  summary: StaffDashboardSummaryDto;
  role: DashboardLayouts['role'];
  onNavigate: (route: string, params?: Record<string, string>) => void;
}
type Link = ReturnType<typeof dashboardLink>;

function Source({ link, go, children, label }: { link: Link; go: ChartProps['onNavigate']; children: ReactNode; label?: string }) {
  return (
    <a
      data-chart-link
      href={link.href}
      aria-label={label}
      onClick={event => {
        if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        event.preventDefault();
        go(link.route, link.params);
      }}
    >
      {children}
    </a>
  );
}

function ChartTable({ caption, columns, children }: { caption: string; columns: string[]; children: ReactNode }) {
  const { t } = useLocale();
  return (
    <details className="chart-table">
      <summary>
        <Table2 size={14} aria-hidden />
        {t('Show data table')}
      </summary>
      <div role="region" aria-label={caption} tabIndex={0}>
        <table>
          <caption>{caption}</caption>
          <thead>
            <tr>
              {columns.map(column => (
                <th key={column} scope="col">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>{children}</tbody>
        </table>
      </div>
    </details>
  );
}

function DateSpan({ summary }: Pick<ChartProps, 'summary'>) {
  const { t, date } = useLocale();
  const { range } = summary;
  return <span>{range.key === 'all' ? t('All time') : date(range.from) + ' – ' + date(range.to)}</span>;
}

type ChartBookmark = { priority: boolean; bucket?: string; hiddenSeries?: string[] };
function Cashflow({ summary, role, onNavigate, bookmark }: ChartProps & { bookmark?: ChartBookmark }) {
  const { t, money, locale, date } = useLocale();
  const { finance, currency, range, indicators } = summary;
  const [selected, select] = useState(bookmark?.bucket);
  const [hidden, setHidden] = useState<string[]>(bookmark?.hiddenSeries ?? []);
  const columns = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const container = columns.current;
    const current = container?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (container && current) container.scrollLeft = current.offsetLeft - (container.clientWidth - current.offsetWidth) / 2;
  }, [range.from, range.to]);
  if (!finance) return null;
  const points = finance.monthlyCashflow;
  const definitions = [
    { key: 'invoiced', label: t('Invoiced'), field: 'invoicedMinor', permission: 'invoices:read', indicator: 'receivables' },
    { key: 'collections', label: t('Net receipts'), field: 'collectedMinor', permission: 'payments:read', indicator: 'collections' },
    { key: 'expenses', label: t('Expenses'), field: 'expensesMinor', permission: 'expenses:read', indicator: 'expenses' },
  ] as const;
  const series = definitions.filter(s => role.permissions.includes(s.permission) && indicators.includes(s.indicator));
  if (!series.length) return null;
  // A role change can remove all the previously visible series.
  const excluded = series.every(s => hidden.includes(s.key)) ? [] : hidden;
  const visible = series.filter(s => !excluded.includes(s.key));
  const high = Math.max(0, ...points.flatMap(p => visible.map(s => p[s.field])));
  const active = points.find(p => p.month === selected) ?? points.at(-1);
  const format = (minor: number) => money(minor, currency);
  const short = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', month: 'short', day: 'numeric' });
  const month = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', month: 'short', year: 'numeric' });
  const label = (key: string) => (key === 'earlier' ? t('Earlier') : key.length === 7 ? month.format(new Date(key + '-01')) : short.format(new Date(key)));
  // Bucket keys are calendar starts, except the catch-all preceding the first named month.
  function interval(key: string) {
    const next = points[points.findIndex(p => p.month === key) + 1]?.month;
    const through = next ? new Date(Date.parse(next.length === 7 ? next + '-01' : next) - 86400000).toISOString().slice(0, 10) : range.to;
    if (key === 'earlier' && range.key === 'all') return t('Through {day}', { day: date(through) });
    const start = key === 'earlier' ? range.from : key.length === 7 ? key + '-01' : key;
    const from = start < range.from ? range.from : start;
    return from === through ? date(from) : date(from) + ' – ' + date(through);
  }
  const title = t('Revenue, collections & expenses');
  const data = points.some(p => series.some(s => p[s.field] !== 0));
  return (
    <section className="panel dashboard-chart">
      <div className="chart-header">
        <h2>{title}</h2>
        {role.permissions.includes('reports:read') && finance.reports && (
          <button className="link" type="button" onClick={() => onNavigate('reports')}>
            {t('Full reports')}
          </button>
        )}
      </div>
      <p className="muted">
        {currency} · <DateSpan summary={summary} />
      </p>
      {indicators.includes('profit') &&
        role.permissions.includes('payments:read') &&
        role.permissions.includes('expenses:read') &&
        finance.netProfitMinor !== undefined && (
          <p>
            {t('Net profit in period')} · <strong>{format(finance.netProfitMinor)}</strong>
          </p>
        )}
      {!data || !active ? (
        <p>{t('No cash flow amounts in this period.')}</p>
      ) : (
        <>
          <div ref={columns} className="chart-columns" role="group" aria-label={t('Select a period for exact values. Use the arrow keys to change periods.')}>
            {points.map((point, index) => {
              const key = point.month;
              const values = visible.map(s => s.label + ' ' + format(point[s.field])).join(' · ');
              return (
                <button
                  type="button"
                  key={key}
                  aria-pressed={active.month === key}
                  aria-label={label(key) + ' · ' + interval(key) + ' · ' + values + ' · ' + currency}
                  tabIndex={active.month === key ? 0 : -1}
                  onKeyDown={e => {
                    const next =
                      e.key === 'ArrowRight'
                        ? index + 1
                        : e.key === 'ArrowLeft'
                          ? index - 1
                          : e.key === 'Home'
                            ? 0
                            : e.key === 'End'
                              ? points.length - 1
                              : null;
                    if (next === null) return;
                    e.preventDefault();
                    columns.current?.querySelectorAll('button')[next]?.focus();
                  }}
                  onPointerEnter={e => {
                    if (e.pointerType === 'mouse' && !columns.current?.matches(':focus-within')) select(key);
                  }}
                  onFocus={() => select(key)}
                  onClick={() => select(key)}
                >
                  <span className="chart-bars" aria-hidden>
                    {visible.map(s => (
                      <span key={s.key} data-series={s.key} style={{ height: high ? (100 * point[s.field]) / high + '%' : 0 }} />
                    ))}
                  </span>
                  <span>{label(key)}</span>
                </button>
              );
            })}
          </div>
          <div className="chart-legend">
            {series.map(s => {
              const shown = visible.includes(s);
              return (
                <button
                  type="button"
                  key={s.key}
                  aria-pressed={shown}
                  aria-disabled={shown && visible.length === 1}
                  onClick={() => {
                    if (shown && visible.length === 1) return;
                    setHidden(shown ? [...excluded, s.key] : excluded.filter(k => k !== s.key));
                  }}
                >
                  <span data-series={s.key} aria-hidden />
                  {s.label}
                </button>
              );
            })}
          </div>
          <div className="chart-readout">
            <strong>{interval(active.month)}</strong>
            {visible.map(s => (
              <Source
                key={s.key}
                link={dashboardLink(summary, s.key, { bucket: active.month })}
                go={onNavigate}
                label={interval(active.month) + ' · ' + s.label + ' ' + format(active[s.field]) + ' ' + currency}
              >
                {s.label} <strong>{format(active[s.field])}</strong>
                <ArrowUpRight size={14} aria-hidden />
              </Source>
            ))}
          </div>
        </>
      )}
      {points.length > 0 && (
        <ChartTable caption={title + ' · ' + currency} columns={[t('Period'), ...series.map(s => s.label)]}>
          {points.map(p => (
            <tr key={p.month}>
              <th scope="row">{interval(p.month)}</th>
              {series.map(s => (
                <td key={s.key}>
                  <Source
                    link={dashboardLink(summary, s.key, { bucket: p.month })}
                    go={onNavigate}
                    label={interval(p.month) + ' · ' + s.label + ' ' + format(p[s.field]) + ' ' + currency}
                  >
                    {format(p[s.field])}
                  </Source>
                </td>
              ))}
            </tr>
          ))}
        </ChartTable>
      )}
      <FinanceDetails summary={summary} role={role} onNavigate={onNavigate} />
    </section>
  );
}

interface Category {
  key: string;
  name: string;
  count: number;
  color: string;
  amount?: string;
  link: Link;
}
function Distribution({
  title,
  rows,
  description,
  unit,
  empty,
  children,
  onNavigate,
}: {
  title: string;
  rows: Category[];
  description: ReactNode;
  unit: string;
  empty: string;
  children?: ReactNode;
  onNavigate: ChartProps['onNavigate'];
}) {
  const { locale, t } = useLocale();
  const total = rows.reduce((sum, r) => sum + r.count, 0);
  const percent = (n: number) => (total ? n / total : 0).toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 });
  const monetary = rows.some(r => r.amount !== undefined);
  return (
    <section className="panel dashboard-chart">
      <h2>{title}</h2>
      <p className="muted">{description}</p>
      {children}
      {!total ? (
        <p>{empty}</p>
      ) : (
        <>
          <div className="chart-breakdown">
            <div className="chart-ring" aria-hidden>
              <svg viewBox="0 0 100 100">
                {rows.map((r, i) => {
                  const start = rows.slice(0, i).reduce((sum, item) => sum + item.count, 0);
                  return (
                    r.count > 0 && (
                      <circle
                        key={r.key}
                        cx="50"
                        cy="50"
                        r="42"
                        fill="none"
                        pathLength="100"
                        stroke={r.color}
                        strokeWidth="12"
                        strokeDasharray={(100 * r.count) / total + ' 100'}
                        strokeDashoffset={(-100 * start) / total}
                        transform="rotate(-90 50 50)"
                      />
                    )
                  );
                })}
              </svg>
              <strong>{total.toLocaleString(locale)}</strong>
            </div>
            <div className="chart-categories">
              {rows.map(r => (
                <Source key={r.key} link={r.link} go={onNavigate}>
                  <span className="chart-key">
                    <span style={{ background: r.color }} aria-hidden />
                    {r.name}
                  </span>
                  <span>
                    {r.count.toLocaleString(locale)} · {percent(r.count)}
                  </span>
                  {r.amount && <strong>{r.amount}</strong>}
                </Source>
              ))}
            </div>
          </div>
          <ChartTable caption={title} columns={[t('Category'), unit, t('Share'), ...(monetary ? [t('Amount')] : [])]}>
            {rows.map(r => (
              <tr key={r.key}>
                <th scope="row">
                  <Source link={r.link} go={onNavigate}>
                    {r.name}
                  </Source>
                </th>
                <td>{r.count.toLocaleString(locale)}</td>
                <td>{percent(r.count)}</td>
                {monetary && <td>{r.amount}</td>}
              </tr>
            ))}
          </ChartTable>
        </>
      )}
    </section>
  );
}

function Pipeline({ summary, onNavigate }: ChartProps) {
  const { t, money, locale, plural } = useLocale();
  const { crm, currency } = summary;
  if (!crm) return null;
  const amount = (n: number) => money(n, currency);
  const title = t('Sales pipeline');
  const stages = crm.pipelineStages;
  const maxAmount = Math.max(0, ...stages.map(s => s.valueMinor));
  const maxCount = Math.max(1, ...stages.map(s => s.count));
  const conversion = crm.conversion ?? [];
  const month = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', month: 'short', year: 'numeric' });
  const rate = (won: number, lost: number) => (won / (won + lost)).toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 });
  const wins = t('Opportunity win rate');
  return (
    <section className="panel dashboard-chart">
      <div className="chart-header">
        <h2>{title}</h2>
        <button type="button" className="link" onClick={() => onNavigate('leads')}>
          {t('Open pipeline')}
        </button>
      </div>
      <p className="muted">
        {t('Leads created')} · <DateSpan summary={summary} /> · {currency}
      </p>
      <p>
        {t('Weighted open pipeline')} · <strong>{amount(crm.weightedPipelineMinor)}</strong>
      </p>
      <MissingRates codes={crm.unconvertedCurrencies} />
      {!stages.length ? (
        <p>{t('No pipeline stages configured yet.')}</p>
      ) : (
        <>
          {stages.map(stage => (
            <Source key={stage.id} link={dashboardLink(summary, 'pipeline', { stage: stage.id })} go={onNavigate}>
              <span className="chart-key">
                <strong>{stage.name}</strong> · {plural(stage.count, '{count} lead', '{count} leads')}
              </span>
              <strong>{amount(stage.valueMinor)}</strong>
              <span className="chart-track" aria-hidden>
                <span style={{ width: 100 * (maxAmount ? stage.valueMinor / maxAmount : stage.count / maxCount) + '%', background: stage.color }} />
              </span>
              <span className="muted">
                {t('Weighted at {probability}', { probability: stage.probability + '%' })} · {amount(stage.weightedMinor)}
              </span>
            </Source>
          ))}
          <ChartTable caption={title + ' · ' + currency} columns={[t('Stage'), t('Leads'), t('Amount'), t('Probability'), t('Weighted amount')]}>
            {stages.map(stage => (
              <tr key={stage.id}>
                <th scope="row">
                  <Source link={dashboardLink(summary, 'pipeline', { stage: stage.id })} go={onNavigate}>
                    {stage.name}
                  </Source>
                </th>
                <td>{stage.count.toLocaleString(locale)}</td>
                <td>{amount(stage.valueMinor)}</td>
                <td>{stage.probability}%</td>
                <td>{amount(stage.weightedMinor)}</td>
              </tr>
            ))}
          </ChartTable>
        </>
      )}
      <h3>{wins}</h3>
      <p className="muted">{t('Wins divided by wins and losses, by closing month in UTC. Months without decisions are omitted.')}</p>
      {!conversion.length ? (
        <p>{t('No closed opportunities in this period.')}</p>
      ) : (
        <>
          {conversion.map(p => (
            <Source key={p.month} link={dashboardLink(summary, 'conversion', { bucket: p.month })} go={onNavigate}>
              <span className="chart-key">
                {month.format(new Date(p.month + '-01'))} ·{' '}
                {t('Wins {won} · Losses {lost}', { won: p.won.toLocaleString(locale), lost: p.lost.toLocaleString(locale) })}
              </span>
              <strong>{rate(p.won, p.lost)}</strong>
              <span className="chart-track" aria-hidden>
                <span style={{ width: (100 * p.won) / (p.won + p.lost) + '%' }} />
              </span>
            </Source>
          ))}
          <ChartTable caption={wins} columns={[t('Period'), t('Won'), t('Lost'), t('Win rate')]}>
            {conversion.map(p => (
              <tr key={p.month}>
                <th scope="row">{month.format(new Date(p.month + '-01'))}</th>
                {(['won', 'lost'] as const).map(status => (
                  <td key={status}>
                    <Source
                      link={dashboardLink(summary, 'conversion', { bucket: p.month, status })}
                      go={onNavigate}
                      label={month.format(new Date(p.month + '-01')) + ' · ' + t(status === 'won' ? 'Won' : 'Lost') + ' ' + p[status].toLocaleString(locale)}
                    >
                      {p[status].toLocaleString(locale)}
                    </Source>
                  </td>
                ))}
                <td>{rate(p.won, p.lost)}</td>
              </tr>
            ))}
          </ChartTable>
        </>
      )}
    </section>
  );
}

export function DashboardChart({ widget, bookmark, ...props }: ChartProps & { widget: string; bookmark?: ChartBookmark }) {
  const { t, money, locale } = useLocale();
  const [mode, setMode] = useState<'status' | 'priority'>(bookmark?.priority ? 'priority' : 'status');
  const { summary, role, onNavigate } = props;
  const { finance, projects, currency, indicators } = summary;
  if (widget === 'revenue') return <Cashflow {...props} bookmark={bookmark} />;
  if (widget === 'invoices' && finance && role.permissions.includes('invoices:read') && indicators.includes('receivables')) {
    return (
      <Distribution
        title={t('Invoice status')}
        onNavigate={onNavigate}
        unit={t('Invoices')}
        description={
          <>
            {t('Issued')} · <DateSpan summary={summary} /> · {currency}
          </>
        }
        empty={t('No invoices issued in this date range.')}
        rows={finance.invoiceStatusBreakdown.map(s => ({
          key: s.status,
          name: t(s.label),
          color: s.color,
          count: s.count,
          amount: money(s.amountMinor, currency),
          link: dashboardLink(summary, 'invoices', { status: s.status }),
        }))}
      >
        <MissingRates codes={finance.invoiceStatusMissingRates} />
      </Distribution>
    );
  }
  if (widget === 'pipeline' && role.permissions.includes('leads:read') && indicators.includes('pipeline')) return <Pipeline {...props} />;
  if (widget === 'distribution' && projects && role.permissions.includes('tasks:read') && indicators.includes('tasks')) {
    const rows = mode === 'status' ? projects.taskStatusBreakdown : projects.taskPriorityBreakdown;
    return (
      <Distribution
        title={t('Task distribution')}
        onNavigate={onNavigate}
        unit={t('Tasks')}
        description={
          <>
            {t('Updated')} · <DateSpan summary={summary} /> · {t('Completed tasks: {count}', { count: projects.completedInRange.toLocaleString(locale) })}
          </>
        }
        empty={t('No matching tasks in this period.')}
        rows={rows.map(s => {
          const key = 'status' in s ? s.status : s.priority;
          return { key, name: t(s.label), color: s.color, count: s.count, link: dashboardLink(summary, 'tasks', { [mode]: key }) };
        })}
      >
        <div className="seg">
          {(['status', 'priority'] as const).map(key => (
            <button
              key={key}
              type="button"
              data-task-priority={key === 'priority' ? true : undefined}
              aria-pressed={mode === key}
              className={mode === key ? 'on' : ''}
              onClick={() => setMode(key)}
            >
              {key === 'status' ? t('Status') : t('Open by priority')}
            </button>
          ))}
        </div>
      </Distribution>
    );
  }
  return null;
}

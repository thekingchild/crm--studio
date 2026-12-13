import type { ReactNode } from 'react';
import type { DashboardLayouts, DashboardFollowUps, StaffDashboardSummaryDto } from '@crm-studio/shared';
import { useLocale } from '../../components/Localization.js';
import { buildWorkspacePath } from '../../lib/router.js';
import { dashboardLink } from './dashboard-links.js';
import './follow-ups.css';

interface Props {
  summary: StaffDashboardSummaryDto;
  role: DashboardLayouts['role'];
  onNavigate: (route: string, params?: Record<string, string>) => void;
}

export function FollowUps({ summary, role, onNavigate }: Props) {
  const { t, locale, date, money, plural } = useLocale();
  const { crm, indicators, range } = summary;
  const data = crm?.followUps;
  if (!data) return null;
  const can = (permission: string) => role.permissions.includes(permission);
  const customers = can('customers:read') && indicators.includes('customers');
  const leads = can('leads:read') && indicators.includes('pipeline');
  const deals = leads && (!data.teamDeals || can('workspace:manage')) && (!indicators.includes('customers') || customers);
  const revenue = customers && can('invoices:read') && indicators.includes('receivables');
  const number = (n: number) => n.toLocaleString(locale);
  const percent = (ratio: number) => ratio.toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 });
  const previous = range.comparison?.previous;
  const prior = previous && { ...summary, range: { ...range, key: 'custom' as const, ...previous } };
  const previousWins = data.previousConversion;
  const dates = (r: { from: string; to: string }) => date(r.from) + ' – ' + date(r.to);
  const link = ({ route, params }: { route: string; params: Record<string, string> }, children: ReactNode) => (
    <a
      href={buildWorkspacePath(route, params)}
      onClick={event => {
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        onNavigate(route, params);
      }}
    >
      {children}
    </a>
  );
  function quiet(rows: DashboardFollowUps['cold'], lead: boolean) {
    if (rows === undefined) return null;
    const title = t(lead ? 'Cold leads' : 'Customers to contact');
    return (
      <div className="follow-group">
        <h3>{rows ? link(dashboardLink(summary, lead ? 'coldLeads' : 'inactiveCustomers'), title + ' · ' + number(rows.count)) : title}</h3>
        <p className="muted">
          {t(lead ? 'Open leads without a completed activity for 14 days.' : 'Active accounts without a completed activity for 90 days.')}
        </p>
        {!rows ? (
          <p role="status">{t('Activity history unavailable.')}</p>
        ) : !rows.count ? (
          <p>{t('No matching records today.')}</p>
        ) : (
          <ul>
            {rows.rows.map(row => (
              <li key={row.id}>
                {link(
                  { route: lead ? 'leads' : 'customer', params: { id: row.id } },
                  <>
                    <span>{row.name}</span>
                    <span>{t(row.last ? 'Last activity {date}' : 'No activity since {date}', { date: date(row.last ?? row.since) })}</span>
                  </>,
                )}
              </li>
            ))}
          </ul>
        )}
        {rows && rows.count > rows.rows.length && link(dashboardLink(summary, lead ? 'coldLeads' : 'inactiveCustomers'), t('View all'))}
      </div>
    );
  }
  const forecasts = data.closures;
  const decisions = crm.conversion ?? [];
  const won = decisions.reduce((n, r) => n + r.won, 0);
  const closed = decisions.reduce((n, r) => n + r.won + r.lost, 0);
  if (!customers && !leads) return null;
  return (
    <section className="panel dashboard-follow-ups">
      <h2>{t('Sales and customer follow-ups')}</h2>
      <p className="muted">{t('As of {date}. Inactivity starts at sign-up or the last completed CRM activity.', { date: date(data.today) })}</p>
      {leads && quiet(data.cold, true)}
      {customers && quiet(data.inactive, false)}
      {deals && forecasts && (
        <div className="follow-group">
          <h3>
            {t('Expected closures')} · {date(data.today)} – {date(forecasts.through)}
          </h3>
          <p className="muted">
            {t(can('workspace:manage') ? 'Visible team opportunities weighted by stage probability.' : 'Your opportunities weighted by stage probability.')}
          </p>
          {!forecasts.rows.length ? (
            <p>{t('No open opportunities due in the next 30 days.')}</p>
          ) : (
            <>
              {forecasts.totals.map(r => (
                <div key={r.currency} className="follow-totals">
                  {link(
                    dashboardLink(summary, 'closures', { currency: r.currency }),
                    <>
                      <strong>
                        {r.currency} · {plural(r.count, '{count} opportunity', '{count} opportunities')}
                      </strong>
                      <span>
                        {money(r.amountMinor, r.currency)} · {t('Weighted {value}', { value: money(r.weightedMinor, r.currency) })}
                      </span>
                    </>,
                  )}
                </div>
              ))}
              <ul>
                {forecasts.rows.map(row => (
                  <li key={row.id}>
                    {link(
                      { route: 'leads', params: { deal: row.id } },
                      <>
                        <span>{row.name}</span>
                        <span>
                          {date(row.expectedClose)} · {money(row.valueMinor, row.currency)} {row.currency}
                        </span>
                      </>,
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
      {deals && (
        <div className="follow-group">
          <h3>
            {t('Opportunity win rate')} · {dates(range)}
          </h3>
          {!closed ? (
            <p>{t('No closed opportunities in this period.')}</p>
          ) : (
            link(
              dashboardLink(summary, 'conversion'),
              t('{won} won out of {closed} closed in UTC · {rate}', { won: number(won), closed: number(closed), rate: percent(won / closed) }),
            )
          )}
          {prior &&
            previousWins &&
            link(
              dashboardLink(prior, 'conversion'),
              t('Previous {period} · {rate}', { period: dates(prior.range), rate: percent(previousWins.won / (previousWins.won + previousWins.lost)) }),
            )}
        </div>
      )}
      {revenue && (
        <div className="follow-group">
          <h3>
            {t('Top customers by invoiced revenue')} · {dates(range)}
          </h3>
          <p className="muted">
            {t('Shares use positive invoices issued in each currency, excluding drafts and voids. Each invoiced customer counts once per currency.')}
          </p>
          {previous ? (
            <p className="muted">{t('Retention counts customers invoiced again from {period}.', { period: dates(previous) })}</p>
          ) : (
            <p>{t('No comparison period for retention.')}</p>
          )}
          {!data.revenue ? (
            <p role="status">{t('Customer revenue unavailable.')}</p>
          ) : !data.revenue.length ? (
            <p>{t('No invoices in these periods.')}</p>
          ) : (
            data.revenue.map(row => (
              <div key={row.currency}>
                <div className="follow-totals">
                  {link(
                    dashboardLink(summary, 'invoiced', { currency: row.currency, customer: 'all' }),
                    <>
                      <strong>
                        {row.currency} · {money(row.totalMinor, row.currency)}
                      </strong>
                      <span>{plural(row.active, '{count} active customer', '{count} active customers')}</span>
                    </>,
                  )}
                </div>
                {prior &&
                  link(
                    dashboardLink(prior, 'invoiced', { currency: row.currency, customer: 'all' }),
                    row.previous && row.retained !== null
                      ? t('{count} of {previous} retained · {rate}', {
                          count: number(row.retained),
                          previous: number(row.previous),
                          rate: percent(row.retained / row.previous),
                        })
                      : t('No customers in the previous period.'),
                  )}
                <ul>
                  {row.top.map(c => (
                    <li key={c.id}>
                      {link(
                        dashboardLink(summary, 'invoiced', { currency: row.currency, customer: c.id }),
                        <>
                          <span>{c.name}</span>
                          <span>
                            {money(c.amountMinor, row.currency)} · {percent(c.amountMinor / row.totalMinor)}
                          </span>
                        </>,
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))
          )}
        </div>
      )}
    </section>
  );
}

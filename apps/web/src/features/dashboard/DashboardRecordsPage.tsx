import { dashboardMonth } from './dashboard-localization.js';
import { dashboardSources, type DashboardSource, type DashboardRecord, type DashboardRecords } from '@crm-studio/shared';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ChevronRight } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useLocale } from '../../components/Localization.js';
import { apiFetch } from '../../lib/api.js';
import { buildWorkspacePath } from '../../lib/router.js';
import { useAuth } from '../auth/AuthContext.js';
import './dashboard-records.css';

function destination(route: string, row: DashboardRecord): { route: string; params: Record<string, string> } {
  if (route === 'tasks' || route === 'mytasks') return { route, params: { task: row.id } };
  if (route === 'settings') return { route, params: { section: 'access' } };
  if (route === 'customers') return { route: 'customer', params: { id: row.id } };
  return { route: route === 'projects' ? 'project' : route, params: { id: row.id } };
}

interface Props {
  params: Record<string, string>;
  onNavigate: (route: string, params?: Record<string, string>) => void;
}

export function DashboardRecordsPage({ params, onNavigate }: Props) {
  const { t, plural, money, date, locale } = useLocale();
  const { session } = useAuth();
  const title = useRef<HTMLHeadingElement>(null);
  const qs = new URLSearchParams(params).toString();
  const source = Object.hasOwn(dashboardSources, params.dashboard ?? '') ? dashboardSources[params.dashboard as DashboardSource] : undefined;
  const query = useQuery({
    queryKey: ['dashboard', 'records', session?.workspace.id, session?.user.id, session?.user.role.permissions, qs],
    queryFn: ({ signal }) => apiFetch<DashboardRecords>('/api/v1/dashboard/records?' + qs, { signal }),
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: 'always',
    refetchInterval: 30000,
    enabled: !!source,
  });
  useEffect(() => {
    title.current?.focus();
  }, [qs]);

  const records = query.isSuccess && query.isFetchedAfterMount ? query.data : undefined;
  const totals = new Map<string, number>();
  let converted = 0,
    messages = 0;
  for (const { amount, count } of records?.rows ?? []) {
    messages += count ?? 0;
    if (!amount) continue;
    totals.set(amount.currency, (totals.get(amount.currency) ?? 0) + amount.amountMinor);
    converted += amount.baseMinor ?? 0;
  }
  const showConversion = records?.base && records.rows.some(r => r.amount?.baseMinor !== undefined && r.amount.currency !== records.base);
  const filters = [
    params.scope && t(params.scope === 'mine' ? 'My work' : 'Team work'),
    params.range === 'all' ? t('All time') : params.from && params.to && date(params.from) + ' – ' + date(params.to),
    params.bucket === 'earlier' ? t('Earlier') : params.bucket && (params.bucket.length === 7 ? dashboardMonth(params.bucket, locale) : date(params.bucket)),
    records?.stageName,
    records?.customerName,
    params.status && t(params.status.replaceAll('_', ' ')),
    params.priority && t(params.priority),
    params.currency,
  ].filter(Boolean);
  return (
    <section className="page dashboard-records">
      <a
        href="/"
        className="link"
        onClick={event => {
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
          event.preventDefault();
          if (history.state?.fromDashboard) history.back();
          else onNavigate('home');
        }}
      >
        <ArrowLeft size={15} aria-hidden /> {t('Back to dashboard')}
      </a>
      <h1 ref={title} tabIndex={-1}>
        {t(source?.title ?? 'Dashboard records')}
      </h1>
      {!source || query.isError ? (
        <div role="alert" className="panel panel-b">
          {t('This selection is unavailable. Check your access or reopen the dashboard.')}
          {source && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void query.refetch()}>
              {t('Retry')}
            </button>
          )}
        </div>
      ) : !records ? (
        <p role="status">{t('Loading records…')}</p>
      ) : (
        <>
          {filters.length > 0 && <p className="muted">{filters.join(' · ')}</p>}
          <div className="dashboard-totals">
            <strong>{plural(records.rows.length, '{count} record', '{count} records')}</strong>
            {params.dashboard === 'campaigns' && <strong>{plural(messages, '{count} email sent', '{count} emails sent')}</strong>}
            {[...totals].map(([currency, minor]) => (
              <strong key={currency} data-total={currency}>
                {money(minor, currency)} {currency}
              </strong>
            ))}
            {showConversion && records.base && (
              <span>
                {t('Converted total')} · {money(converted, records.base)} {records.base}
              </span>
            )}
          </div>
          {records.missingRates.length > 0 && (
            <p role="status">
              {t('Excluded from converted total due to missing rates')} · {records.missingRates.join(', ')}
            </p>
          )}
          {!records.rows.length ? (
            <p className="panel panel-b">{t('No records currently match this selection.')}</p>
          ) : (
            <ul className="panel">
              {records.rows.map((row, index) => {
                const target =
                  params.dashboard === 'conversion' || params.dashboard === 'closures' || params.dashboard === 'myWins'
                    ? { route: 'leads', params: { deal: row.id } }
                    : destination(source.route, row);
                return (
                  <li key={row.id + ':' + index}>
                    <a
                      data-record={row.id}
                      href={buildWorkspacePath(target.route, target.params)}
                      onClick={event => {
                        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
                        event.preventDefault();
                        onNavigate(target.route, target.params);
                      }}
                    >
                      <span className="grow">
                        <strong>{row.label}</strong>
                        <span className="muted">
                          {[row.status && t(row.status.replaceAll('_', ' ')), row.date && date(row.date)].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                      {row.amount && (
                        <span>
                          {money(row.amount.amountMinor, row.amount.currency)} {row.amount.currency}
                        </span>
                      )}
                      {row.count !== undefined && <span>{row.count.toLocaleString(locale)}</span>}
                      <ChevronRight size={15} aria-hidden />
                    </a>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

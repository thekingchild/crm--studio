import { useState, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight } from 'lucide-react';
import {
  canonicalDecimal,
  goalPermissions,
  planningPercentBps,
  type DashboardLayouts,
  type DashboardGoals,
  type GoalMetric,
  type GoalEdit,
} from '@crm-studio/shared';
import { useAuth } from '../auth/AuthContext.js';
import { useLocale } from '../../components/Localization.js';
import { apiFetch, ApiClientError } from '../../lib/api.js';
import { buildWorkspacePath } from '../../lib/router.js';
import './goals.css';

interface Props {
  role: DashboardLayouts['role'];
  onNavigate: (route: string, params?: Record<string, string>) => void;
}

const path = '/api/v1/dashboard/goals';
const names: Record<GoalMetric, string> = {
  revenue: 'Revenue',
  collections: 'Net collections',
  conversion: 'Sales conversion',
  delivery: 'Project delivery',
  retention: 'Customer retention',
  myWins: 'My won opportunities',
  projectIncome: 'Posted income by project',
  departmentIncome: 'Posted income by department',
};
const descriptions: Record<GoalMetric, string> = {
  revenue: 'Invoices issued, excluding drafts and voids.',
  collections: 'Payments received less refunds, including payments on earlier invoices.',
  conversion: 'Wins divided by closed deals you can view, across currencies. Closing dates use UTC.',
  retention: 'Customers billed in both periods divided by those billed in the previous period.',
  delivery: 'Completed projects due this month that you can view. Archived projects are excluded.',
  myWins: 'Your monthly sales target and won deal value.',
  projectIncome: 'Posted income against the monthly project budget.',
  departmentIncome: 'Posted income against the monthly department budget.',
};

export function Goals({ role, onNavigate }: Props) {
  const { session } = useAuth();
  const { t } = useLocale();
  const query = useQuery({
    queryKey: ['dashboard', 'goals', session?.workspace.id, session?.user.id, role],
    queryFn: ({ signal }) => apiFetch<DashboardGoals>(path, { signal }),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: 'always',
    refetchInterval: 60000,
  });
  if (query.isError)
    return (
      <div role="alert" className="panel panel-b">
        {t('Monthly goals are unavailable.')}{' '}
        <button className="link" onClick={() => void query.refetch()}>
          {t('Retry')}
        </button>
      </div>
    );
  if (!query.data) return <p role="status">{t('Loading monthly goals…')}</p>;
  return (
    <GoalsPanel
      role={role}
      onNavigate={onNavigate}
      data={query.data}
      refresh={async () => {
        await query.refetch();
      }}
    />
  );
}

export function GoalsPanel({ role, onNavigate, data, refresh }: Props & { data: DashboardGoals; refresh: () => Promise<void> }) {
  const { t, locale, money, decimal, parseMoney, date } = useLocale();
  const [draft, setDraft] = useState<{ key: GoalMetric; value: string; version: string | null; month: string; currency: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const trigger = useRef<HTMLButtonElement | null>(null);
  const { month, monthEnd, today, currency, previous, version } = data;
  const rows = data.rows.filter(r => goalPermissions[r.key].every(permission => role.permissions.includes(permission)));
  if (!rows.length) return null;
  const canEdit = data.manage && role.permissions.includes('workspace:manage');
  const from = month + '-01';
  const source = (key: GoalMetric, prior = false) => {
    const params: Record<string, string> = { range: 'custom', from, to: today };
    let route: string;
    switch (key) {
      case 'retention':
        if (prior) Object.assign(params, previous);
        Object.assign(params, { customer: 'all', currency, dashboard: 'invoiced' });
        route = 'invoices';
        break;
      case 'revenue':
        Object.assign(params, { currency, dashboard: 'invoiced' });
        route = 'invoices';
        break;
      case 'collections':
        Object.assign(params, { currency, dashboard: 'collections' });
        route = 'payments';
        break;
      case 'conversion':
      case 'myWins':
        if (key === 'myWins') params.currency = currency;
        params.dashboard = key;
        route = 'leads';
        break;
      case 'delivery':
        Object.assign(params, { dashboard: 'deliveries', to: monthEnd });
        route = 'projects';
        break;
      default:
        return { route: 'accounting', params: { tab: 'budgets', month, currency } };
    }
    return { route, params };
  };
  function link(key: GoalMetric, prior = false) {
    const target = source(key, prior);
    return (
      <a
        href={buildWorkspacePath(target.route, target.params)}
        className="link"
        onClick={e => {
          if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
          e.preventDefault();
          onNavigate(target.route, target.params);
        }}
      >
        {prior ? t('Previous invoices') : t(names[key])}
        <ArrowUpRight size={13} aria-hidden />
      </a>
    );
  }
  function close() {
    setDraft(null);
    setError('');
    requestAnimationFrame(() => trigger.current?.focus());
  }
  async function save(input: GoalEdit) {
    setSaving(true);
    setError('');
    try {
      await apiFetch(path, { method: 'PUT', body: JSON.stringify(input) });
      await refresh();
      close();
    } catch (e) {
      if (e instanceof ApiClientError && e.status === 409) await refresh();
      setError(t('Could not save the target. Check your access and try again.'));
    } finally {
      setSaving(false);
    }
  }
  const number = (value: number) => value.toLocaleString(locale);
  return (
    <section className="panel dashboard-goals">
      <div className="panel-h">
        <h2>{t('Monthly goals')}</h2>
        <span className="muted">
          {date(from)} – {date(today)} · {currency}
        </span>
      </div>
      <div className="panel-b">
        <p>{t('Workspace targets reset each month. Amounts use {currency} transactions only.', { currency })}</p>
        {rows.map(row => {
          const { key, actual, target } = row;
          const pct = key === 'conversion' || key === 'retention';
          const units = pct ? '%' : key === 'delivery' ? t('Projects') : currency;
          const display = (n: number) =>
            pct ? (n / 10000).toLocaleString(locale, { style: 'percent', maximumFractionDigits: 2 }) : key === 'delivery' ? number(n) : money(n, currency);
          const gap = target !== null && actual !== null ? target - actual : null;
          const progress = target && actual !== null ? actual / target : null;
          const editing = draft?.key === key;
          const changed = editing && (draft.version !== version || draft.month !== month || draft.currency !== currency);
          const editable = canEdit && key !== 'myWins' && key !== 'projectIncome' && key !== 'departmentIncome';
          return (
            <article key={key} data-goal={key} aria-label={t(names[key])}>
              <div className="goal-title">
                <h3>{link(key)}</h3>
                {editable && (
                  <button
                    type="button"
                    className="link"
                    disabled={!!draft}
                    aria-expanded={editing}
                    onClick={event => {
                      trigger.current = event.currentTarget;
                      setDraft({
                        key,
                        version,
                        month,
                        currency,
                        value:
                          target === null
                            ? ''
                            : key === 'delivery'
                              ? String(target)
                              : pct
                                ? (target / 100).toLocaleString(locale, { useGrouping: false, maximumFractionDigits: 2 })
                                : decimal(target, currency),
                      });
                    }}
                  >
                    {t(target === null ? 'Set target' : 'Edit target')}
                  </button>
                )}
              </div>
              <p className="muted">{t(descriptions[key])}</p>
              {key === 'retention' && (
                <p>
                  {link(key, true)} · {date(previous.from)} – {date(previous.to)}
                </p>
              )}
              <div className="goal-amounts">
                <strong>{actual === null ? t('No baseline') : display(actual)}</strong>
                {row.sample && <span>{t('{count} of {total}', { count: number(row.sample.count), total: number(row.sample.total) })}</span>}
                <span>{target === null ? t('Target unset') : t('Target {amount}', { amount: display(target) })}</span>
              </div>
              {progress !== null && (
                <progress aria-label={t('Progress on {name}', { name: t(names[key]) })} max={1} value={Math.min(1, Math.max(0, progress))} />
              )}
              {gap !== null && (
                <p>
                  {progress !== null
                    ? t('{ratio} of target', { ratio: progress.toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 }) })
                    : t('Zero target. No percentage.')}
                  {' · '}
                  {gap === 0
                    ? t('Target met')
                    : t(gap < 0 ? '{value} over target' : '{value} remaining', {
                        value: pct ? t('{amount} percentage points', { amount: number(Math.abs(gap) / 100) }) : display(Math.abs(gap)),
                      })}
                </p>
              )}
              {editable && editing && (
                <form
                  onSubmit={event => {
                    event.preventDefault();
                    if (changed || saving) return;
                    const raw = canonicalDecimal(draft.value, locale);
                    const value =
                      draft.value.trim() === ''
                        ? null
                        : pct
                          ? planningPercentBps(raw)
                          : key === 'delivery'
                            ? /^\d+$/.test(raw)
                              ? Number(raw)
                              : null
                            : parseMoney(draft.value, currency);
                    if ((value === null && draft.value.trim() !== '') || (value !== null && (!Number.isSafeInteger(value) || value < 0))) {
                      setError(t('Enter a valid non-negative target. Percentages cannot exceed 100.'));
                      return;
                    }
                    void save({ key, month, currency, version, target: value });
                  }}
                >
                  {changed ? (
                    <p role="alert">{t('Targets or month changed. Close this form and review the latest figures.')}</p>
                  ) : (
                    <>
                      <label>
                        {t('{name} target', { name: t(names[key]) })} ({units})
                        <input
                          className="input"
                          autoFocus
                          inputMode="decimal"
                          aria-label={t('{name} target', { name: t(names[key]) })}
                          disabled={saving}
                          value={draft.value}
                          onChange={event => {
                            setError('');
                            setDraft({ ...draft, value: event.target.value });
                          }}
                        />
                      </label>
                      <p className="muted">{t('Leave blank to remove the target. Zero is a target.')}</p>
                      {error && <p role="alert">{error}</p>}
                    </>
                  )}
                  <div className="goal-actions">
                    {!changed && (
                      <button className="btn btn-primary btn-sm" disabled={saving}>
                        {t('Save target')}
                      </button>
                    )}
                    <button type="button" className="btn btn-secondary btn-sm" onClick={close} disabled={saving}>
                      {t('Cancel')}
                    </button>
                  </div>
                </form>
              )}
            </article>
          );
        })}
        {!!data.pendingPostings && rows.some(r => r.key === 'projectIncome' || r.key === 'departmentIncome') && (
          <p role="status">{t('Pending postings are excluded from income.')}</p>
        )}
      </div>
    </section>
  );
}

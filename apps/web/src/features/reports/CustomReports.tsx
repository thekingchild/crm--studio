import { useLocale } from '../../components/Localization.js';
import { ReportDeliveryPanel } from './ReportDeliveryPanel.js';
import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Download, Save } from 'lucide-react';
import {
  collectionMeasures,
  customReportSchema,
  displayMeasure,
  measureKeys,
  type CustomReportPreview,
  type CustomReportQuery,
  type ReportDefinition,
  type ReportLibrary,
  type SavedReport,
} from '@crm-studio/shared';
import { DatePicker } from '../../components/DatePicker.js';
import { useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';
import { ReportLedgerModal, type ReportLedgerSelection } from './ReportLedgerModal.js';
import './custom-reports.css';

const path = '/api/v1/reports/custom';
function initialQuery(): CustomReportQuery {
  const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
  return {
    range: { from: day(60), to: day(31) },
    groupBy: 'customer',
    comparison: 'previous',
    measures: ['invoiced', 'collected', 'outstanding', 'average_days'],
    sort: { by: 'group', direction: 'asc' },
  };
}

export function CustomReports() {
  const { session } = useAuth();
  const key = ['reports', 'custom', session?.workspace.id, session?.user.id];
  const library = useQuery({
    queryKey: [...key, 'library'],
    queryFn: () => apiFetch<ReportLibrary>(path + '/saved'),
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: 'always',
  });
  const [id, setId] = useState('');
  const active = library.data?.reports.find(r => r.id === id);
  if (library.isPending) return <p role="status">Loading saved reports…</p>;
  if (library.isError)
    return (
      <p role="alert">
        {library.error.message}{' '}
        <button className="btn btn-secondary" onClick={() => void library.refetch()}>
          Retry
        </button>
      </p>
    );
  return (
    <div className="col custom-reports" style={{ gap: 14 }}>
      <section className="panel">
        <div className="panel-h">
          <h2>Custom collections report</h2>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <select className="input" aria-label="Saved reports" value={id} onChange={e => setId(e.target.value)}>
              <option value="">New report</option>
              {library.data.reports.map(r => (
                <option key={r.id} value={r.id}>
                  {r.name} · {r.owned ? (r.teamId ? 'Team' : 'Private') : 'Shared with me'}
                </option>
              ))}
            </select>
            <button className="btn btn-secondary btn-sm" onClick={() => void library.refetch()}>
              Reload library
            </button>
          </div>
        </div>
        {id && !active ? (
          <p role="alert" style={{ padding: 16 }}>
            This report is no longer available. Choose another report.
          </p>
        ) : (
          <ReportEditor
            key={active?.revision ?? 'new'}
            saved={active}
            teams={library.data.teams}
            scope={key}
            refresh={async next => {
              await library.refetch();
              setId(next);
            }}
          />
        )}
      </section>
      {active?.owned && <ReportDeliveryPanel key={active.revision} report={active} />}
    </div>
  );
}

function ReportEditor({
  saved,
  teams,
  scope,
  refresh,
}: {
  saved?: SavedReport;
  teams: ReportLibrary['teams'];
  scope: unknown[];
  refresh: (id: string) => Promise<void>;
}) {
  const { toast } = useToast();
  const [query, setQuery] = useState<CustomReportQuery>(() => saved?.query ?? initialQuery());
  const [teamId, setTeamId] = useState(saved?.teamId ?? '');
  const [name, setName] = useState(saved?.name ?? '');
  const [confirm, setConfirm] = useState(false);
  const readOnly = saved && !saved.owned;
  const [dirty, setDirty] = useState(false);
  const [ready, setReady] = useState(true);
  const parsed = customReportSchema.safeParse(query);
  const source = saved && !dirty ? { id: saved.id, revision: saved.revision } : { query };
  const filters = new URLSearchParams({ source: JSON.stringify(source) }).toString();
  const preview = useQuery({
    queryKey: [...scope, 'preview', filters],
    queryFn: () => apiFetch<{ report: CustomReportPreview }>(path + '/preview?' + filters),
    enabled: ready && parsed.success,
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: 'always',
  });
  const change = (patch: Partial<CustomReportQuery>) => {
    setQuery({ ...query, ...patch });
    setDirty(true);
    setReady(false);
  };
  const write = useMutation({
    mutationFn: async (remove: boolean) => {
      if (remove && saved) {
        await apiFetch(path + '/saved/' + saved.id + '?revision=' + saved.revision, { method: 'DELETE' });
        return '';
      }
      const data: ReportDefinition = { name, teamId: teamId || null, query };
      const { report } = await apiFetch<{ report: SavedReport }>(path + '/saved' + (saved ? '/' + saved.id : ''), {
        method: saved ? 'PUT' : 'POST',
        body: JSON.stringify(saved ? { ...data, revision: saved.revision } : data),
      });
      return report.id;
    },
    onSuccess: async id => {
      await refresh(id);
      toast(id ? 'Report saved' : 'Report deleted');
    },
  });
  const report = ready && preview.isSuccess && !preview.isFetching ? preview.data.report : null;
  return (
    <>
      <div className="col" style={{ padding: 16, gap: 14 }}>
        <div className="muted">
          Compare receipts through day 30 after issue, net of completed refunds. Currencies stay separate. {readOnly && 'This shared report is read-only.'}
        </div>
        <fieldset disabled={readOnly || write.isPending} className="custom-fields">
          <div className="field">
            <span className="label">Issued from</span>
            <DatePicker
              aria-label="Issued from"
              value={query.range.from}
              onChange={from => change({ range: { ...query.range, from } })}
              required
              presets="range"
            />
          </div>
          <div className="field">
            <span className="label">Issued through</span>
            <DatePicker
              aria-label="Issued through"
              value={query.range.to}
              onChange={to => change({ range: { ...query.range, to } })}
              required
              presets="range"
            />
          </div>
          <label className="field">
            <span className="label">Group by</span>
            <select className="input" value={query.groupBy} onChange={e => change({ groupBy: e.target.value as CustomReportQuery['groupBy'] })}>
              <option value="customer">Customer</option>
              <option value="month">Issue month</option>
              <option value="currency">Currency only</option>
            </select>
          </label>
          <label className="field">
            <span className="label">Compare with</span>
            <select className="input" value={query.comparison} onChange={e => change({ comparison: e.target.value as CustomReportQuery['comparison'] })}>
              <option value="previous">Previous period</option>
              <option value="none">No comparison</option>
            </select>
          </label>
          <label className="field">
            <span className="label">Currency code</span>
            <input
              className="input"
              placeholder="All currencies"
              maxLength={3}
              value={query.currency ?? ''}
              onChange={e => change({ currency: e.target.value.toUpperCase() || undefined })}
            />
          </label>
          <label className="field">
            <span className="label">Customer contains</span>
            <input
              className="input"
              placeholder="All customers"
              maxLength={80}
              value={query.customer ?? ''}
              onChange={e => change({ customer: e.target.value || undefined })}
            />
          </label>
          <label className="field">
            <span className="label">Sort within period</span>
            <select
              className="input"
              value={query.sort.by}
              onChange={e => change({ sort: { ...query.sort, by: e.target.value as CustomReportQuery['sort']['by'] } })}
            >
              <option value="group">Group name</option>
              {query.measures.map(m => (
                <option key={m} value={m}>
                  {collectionMeasures[m].label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="label">Order</span>
            <select
              className="input"
              value={query.sort.direction}
              onChange={e => change({ sort: { ...query.sort, direction: e.target.value === 'asc' ? 'asc' : 'desc' } })}
            >
              <option value="asc">Ascending</option>
              <option value="desc">Descending</option>
            </select>
          </label>
        </fieldset>
        <fieldset className="custom-measures" disabled={readOnly || write.isPending}>
          <legend className="label">Measures</legend>
          {measureKeys.map(m => (
            <label key={m}>
              <input
                type="checkbox"
                checked={query.measures.includes(m)}
                onChange={e => {
                  const measures = e.target.checked ? [...query.measures, m] : query.measures.filter(k => k !== m);
                  change({ measures, sort: query.sort.by === m ? { ...query.sort, by: 'group' } : query.sort });
                }}
              />
              {collectionMeasures[m].label}
            </label>
          ))}
        </fieldset>
        {!parsed.success && <span role="alert">Check your dates, enter a three-letter currency or leave it blank, and select at least one measure.</span>}
        <div className="custom-actions">
          <button
            className="btn btn-primary"
            disabled={!parsed.success || preview.isFetching}
            onClick={() => (ready ? void preview.refetch() : setReady(true))}
          >
            Preview report
          </button>
          {!readOnly && (
            <>
              <label className="field">
                <span className="label">Report name</span>
                <input className="input" placeholder="Name this report" maxLength={100} value={name} onChange={e => setName(e.target.value)} />
              </label>
              <label className="field">
                <span className="label">Share with</span>
                <select className="input" value={teamId} onChange={e => setTeamId(e.target.value)}>
                  <option value="">Only me</option>
                  {teamId && !teams.some(t => t.id === teamId) && <option value={teamId}>Team unavailable</option>}
                  {teams.map(team => (
                    <option key={team.id} value={team.id}>
                      {team.name}
                    </option>
                  ))}
                </select>
              </label>
              <button className="btn btn-secondary" disabled={!name.trim() || !report || write.isPending} onClick={() => write.mutate(false)}>
                <Save size={14} />
                {saved ? 'Save changes' : 'Save report'}
              </button>
              {saved &&
                (confirm ? (
                  <>
                    <button className="btn btn-secondary" disabled={write.isPending} onClick={() => write.mutate(true)}>
                      Confirm delete
                    </button>
                    <button className="btn btn-secondary" onClick={() => setConfirm(false)}>
                      Cancel
                    </button>
                  </>
                ) : (
                  <button className="btn btn-secondary" onClick={() => setConfirm(true)}>
                    Delete report
                  </button>
                ))}
            </>
          )}
        </div>
        {write.isError && <div role="alert">{write.error.message}</div>}
        {!ready && <div role="status">Preview your changes before saving or exporting.</div>}
        {ready && preview.isFetching && <span role="status">Loading report…</span>}
        {ready && preview.isError && <div role="alert">{preview.error.message}</div>}
      </div>
      {report && (
        <>
          <div className="panel-h" style={{ borderTop: '1px solid var(--border)' }}>
            <h2>Preview · {report.rows.length} rows</h2>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              {['xlsx', 'csv', 'pdf'].map(kind => (
                <a key={kind} className="btn btn-secondary btn-sm" href={path + '/export.' + kind + '?' + filters} download>
                  <Download size={13} />
                  Export {kind.toUpperCase()}
                </a>
              ))}
            </div>
          </div>
          <CollectionResults report={report} query={query} filters={filters} />
        </>
      )}
    </>
  );
}

export function CollectionResults({ report, query, filters }: { report: CustomReportPreview; query: CustomReportQuery; filters: string }) {
  const { t, money } = useLocale();
  const [ledger, setLedger] = useState<ReportLedgerSelection | null>(null);
  return (
    <>
      {report.comparableDays < report.requestedDays && (
        <p role="status" style={{ paddingInline: 16 }}>
          {t('Incomplete period · {count} of {total} issue dates have 30 complete days of follow-up.', {
            count: report.comparableDays,
            total: report.requestedDays,
          })}
        </p>
      )}
      {!report.rows.length ? (
        <p style={{ paddingInline: 16 }}>{t('No matching invoices. Try earlier dates or fewer filters.')}</p>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table className="perm-t" aria-label={t('Custom report preview')}>
            <thead>
              <tr>
                <th>{t('Issue dates')}</th>
                {query.groupBy !== 'currency' && <th>{t(query.groupBy === 'month' ? 'Issue month' : 'Customer')}</th>}
                <th>{t('Currency')}</th>
                {query.measures.map(m => (
                  <th key={m}>{t(collectionMeasures[m].label)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {report.rows.map(row => {
                const range = report[row.period]!;
                return (
                  <tr key={row.group}>
                    <td>
                      {t(row.period === 'current' ? 'Selected' : 'Previous')}
                      <div className="muted">
                        {range.from} to {range.to}
                      </div>
                    </td>
                    {query.groupBy !== 'currency' && <td>{row.label}</td>}
                    <td>{row.currency}</td>
                    {query.measures.map((m, i) => {
                      const value =
                        row.values[i] != null && collectionMeasures[m].unit === 'money'
                          ? money(row.values[i]!, row.currency)
                          : displayMeasure(m, row.values[i]!, row.currency);
                      const label = t(collectionMeasures[m].label) + ' · ' + row.label + ' · ' + row.currency + ' · ' + range.from;
                      return (
                        <td key={m}>
                          {row.values[i] === null ? (
                            value
                          ) : (
                            <button
                              type="button"
                              className="report-source-link"
                              aria-label={t('View source records for {label}', { label })}
                              onClick={() => setLedger({ metric: m, group: row.group, label })}
                            >
                              {value}
                            </button>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {report.rows.length > 0 && (query.measures.includes('average_days') || query.measures.includes('excluded')) && (
        <div className="muted" style={{ padding: 16 }}>
          {query.measures.includes('average_days') && t('Average days includes invoices fully paid by day 30. N/A means none qualified.')}{' '}
          {query.measures.includes('excluded') && t('Select Excluded to review credits, withholding and unreconciled receipts.')}
        </div>
      )}
      {ledger && <ReportLedgerModal report="custom" filters={filters} selection={ledger} onClose={() => setLedger(null)} canReadInvoices />}
    </>
  );
}

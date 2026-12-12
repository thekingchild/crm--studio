import { useQuery } from '@tanstack/react-query';
import { ExternalLink, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { formatMoney, type ReportLedgerDto, type ReportLedgerRow, type ReportLedgerUnit } from '@crm-studio/shared';
import { useAuth } from '../auth/AuthContext.js';
import { apiFetch } from '../../lib/api.js';
import { buildWorkspacePath } from '../../lib/router.js';

const SOURCE_LABELS: Record<ReportLedgerRow['kind'], string> = {
  invoice: 'Invoice',
  payment: 'Payment',
  recurring: 'Recurring schedule',
  expense: 'Expense',
  time: 'Time entry',
  lead: 'Lead',
  proposal: 'Proposal',
  estimate: 'Estimate',
};

function sourcePath(row: ReportLedgerRow): string {
  switch (row.kind) {
    case 'invoice':
      return buildWorkspacePath('invoices', { id: row.id });
    case 'payment':
      return buildWorkspacePath('payments', { id: row.id });
    case 'recurring':
      return buildWorkspacePath('invoices', { recurring: row.id });
    case 'expense':
      return buildWorkspacePath('expenses', { id: row.id });
    case 'time':
      return buildWorkspacePath('project', { id: row.projectId ?? '', tab: 'timesheets', timeEntry: row.id });
    case 'lead':
      return buildWorkspacePath('leads', { id: row.id });
    case 'proposal':
      return buildWorkspacePath('proposals', { id: row.id });
    case 'estimate':
      return buildWorkspacePath('estimates', { id: row.id });
  }
}

function ledgerValue(value: number | null, unit: ReportLedgerUnit, currency: string) {
  if (value === null) return 'N/A';
  if (unit === 'days') return `${value} days`;
  if (unit === 'money') return formatMoney(value, currency);
  if (unit === 'minutes') return `${Number((value / 60).toFixed(2))} h`;
  if (unit === 'percent') return `${value}%`;
  return String(value);
}

export interface ReportLedgerSelection {
  metric: string;
  label: string;
  group?: string;
}

export function ReportLedgerModal({
  report,
  filters,
  selection,
  onClose,
  canReadInvoices,
}: {
  report: string;
  filters: string;
  selection: ReportLedgerSelection;
  onClose: () => void;
  canReadInvoices: boolean;
}) {
  const { session } = useAuth();
  const [page, setPage] = useState(1);
  const params = new URLSearchParams(filters);
  params.set('metric', selection.metric);
  params.set('page', String(page));
  if (selection.group) params.set('group', selection.group);
  const result = useQuery({
    ...(report === 'custom' ? { gcTime: 0, staleTime: 0, retry: false } : {}),
    queryKey: ['reports', 'ledger', report, session?.workspace.id, session?.user.id, params.toString()],
    queryFn: () => apiFetch<{ ledger: ReportLedgerDto }>(`/api/v1/reports/${report}/ledger?${params}`),
  });

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const ledger = result.isSuccess ? result.data.ledger : undefined;
  const pages = Math.max(1, Math.ceil((ledger?.rowCount ?? 0) / (ledger?.pageSize ?? 50)));
  const showRefunds = ledger?.rows.some(row => row.refundedMinor !== undefined);
  return (
    <div className="modal-wrap">
      <div className="scrim" onClick={onClose} />
      <section className="modal" role="dialog" aria-modal="true" aria-labelledby="report-ledger-heading" style={{ width: 'min(1000px, 96vw)' }}>
        <div className="modal-h">
          <div>
            <h2 id="report-ledger-heading">{selection.label} · Source ledger</h2>
            {ledger && <div className="muted">{ledger.range ? `${ledger.range.from} to ${ledger.range.to}` : `Aged on ${ledger.asOfDate}`}</div>}
          </div>
          <button type="button" className="ibtn" aria-label="Close source ledger" onClick={onClose} autoFocus>
            <X size={16} />
          </button>
        </div>
        <div className="modal-b col" style={{ gap: 14 }}>
          {result.isPending && <p role="status">Loading source records…</p>}
          {result.isError && (
            <div role="alert" className="row" style={{ gap: 8 }}>
              <span>{result.error.message}</span>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void result.refetch()}>
                Retry
              </button>
            </div>
          )}
          {ledger && (
            <>
              <div className="row" style={{ gap: 10 }} aria-label="Ledger totals">
                <strong>
                  {ledger.unit === 'days' ? 'Average' : 'Ledger total'}{' '}
                  <span data-testid="report-ledger-total">{ledgerValue(ledger.total, ledger.unit, ledger.currency)}</span>
                </strong>
                <span className="muted">
                  {ledger.rowCount} {ledger.rowCount === 1 ? 'entry' : 'entries'}
                </span>
              </div>
              {ledger.rows.length === 0 ? (
                <p className="muted">No source records in this selection.</p>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table className="perm-t">
                    <thead>
                      <tr>
                        <th scope="col">Source record</th>
                        <th scope="col">Date</th>
                        <th scope="col">Status</th>
                        <th scope="col" style={{ textAlign: 'right' }}>
                          Original amount
                        </th>
                        {showRefunds && (
                          <th scope="col" style={{ textAlign: 'right' }}>
                            Refunded
                          </th>
                        )}
                        <th scope="col" style={{ textAlign: 'right' }}>
                          Contribution{ledger.rowUnit === 'money' ? ` (${ledger.currency})` : ''}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {ledger.rows.map((row, index) => (
                        <tr key={`${row.kind}-${row.id}-${index}`}>
                          <td>
                            <a className="report-source-link" href={sourcePath(row)} target="_blank" rel="noreferrer">
                              {row.label || SOURCE_LABELS[row.kind]} <ExternalLink size={11} aria-hidden="true" />
                            </a>
                            <div className="muted">
                              {SOURCE_LABELS[row.kind]}
                              {row.context &&
                                (canReadInvoices && row.invoiceId ? (
                                  <>
                                    {' '}
                                    ·{' '}
                                    <a href={buildWorkspacePath('invoices', { id: row.invoiceId })} target="_blank" rel="noreferrer">
                                      {row.context}
                                    </a>
                                  </>
                                ) : (
                                  ` · ${row.context}`
                                ))}
                            </div>
                          </td>
                          <td>{row.date.slice(0, 10)}</td>
                          <td>{row.status?.replaceAll('_', ' ') || '—'}</td>
                          <td style={{ textAlign: 'right' }}>
                            {row.originalMinor === undefined ? '—' : formatMoney(row.originalMinor, row.originalCurrency ?? ledger.currency)}
                          </td>
                          {showRefunds && (
                            <td style={{ textAlign: 'right' }}>
                              {row.refundedMinor === undefined ? '—' : formatMoney(row.refundedMinor, row.originalCurrency ?? ledger.currency)}
                            </td>
                          )}
                          <td style={{ textAlign: 'right' }} data-testid="report-ledger-contribution">
                            {ledgerValue(row.contribution, ledger.rowUnit, ledger.currency)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {pages > 1 && (
                <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
                  <button type="button" className="btn btn-secondary btn-sm" disabled={page === 1} onClick={() => setPage(p => p - 1)}>
                    Previous
                  </button>
                  <span className="muted">
                    Page {page} of {pages}
                  </span>
                  <button type="button" className="btn btn-secondary btn-sm" disabled={page >= pages} onClick={() => setPage(p => p + 1)}>
                    Next
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </section>
    </div>
  );
}

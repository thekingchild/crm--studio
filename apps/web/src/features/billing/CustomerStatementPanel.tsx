import { Download, Mail, Printer, Receipt, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { formatMoney, type CustomerStatementDto, type SendDocumentOptionsDto } from '@crm-studio/shared';
import { DatePicker } from '../../components/DatePicker.js';
import { DocumentPreviewModal } from '../../components/DocumentPreviewModal.js';
import { EmptyState, useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { SendDocumentModal } from './SendDocumentModal.js';
import { useBillingMutations } from './useBilling.js';

function defaultRange(preset: '30d' | '90d' | 'month' | 'ytd') {
  const now = new Date();
  const to = now.toISOString().slice(0, 10);
  if (preset === 'ytd') {
    return { from: `${now.getUTCFullYear()}-01-01`, to };
  }
  if (preset === 'month') {
    return { from: `${to.slice(0, 7)}-01`, to };
  }
  const days = preset === '90d' ? 90 : 30;
  const fromD = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  return { from: fromD, to };
}

export function CustomerStatementPanel({ mode, customerId, customerName }: { mode: 'staff' | 'portal'; customerId?: string; customerName?: string }) {
  const { toast } = useToast();
  const mut = useBillingMutations();
  const initial = defaultRange('ytd');
  const [fromDate, setFromDate] = useState(initial.from);
  const [toDate, setToDate] = useState(initial.to);
  const [currency, setCurrency] = useState('');
  const [statement, setStatement] = useState<CustomerStatementDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showPreview, setShowPreview] = useState(false);
  const [showSendModal, setShowSendModal] = useState(false);

  const basePath = mode === 'portal' ? '/api/v1/portal/statement' : `/api/v1/customers/${customerId}/statement`;
  const qs = new URLSearchParams();
  if (fromDate) qs.set('from', fromDate);
  if (toDate) qs.set('to', toDate);
  if (currency) qs.set('currency', currency);
  const queryStr = qs.toString() ? `?${qs.toString()}` : '';

  async function loadStatement() {
    if (mode === 'staff' && !customerId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ statement: CustomerStatementDto }>(`${basePath}${queryStr}`);
      setStatement(res.statement);
      if (!currency && res.statement.currency) {
        setCurrency(res.statement.currency);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load statement');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadStatement();
  }, [mode, customerId, fromDate, toDate, currency]);

  const activeCurrency = statement?.currency || currency || 'NGN';
  const htmlUrl = `${basePath}/html${queryStr}`;
  const pdfUrl = `${basePath}/pdf${queryStr}`;

  function applyPreset(preset: '30d' | '90d' | 'month' | 'ytd') {
    const r = defaultRange(preset);
    setFromDate(r.from);
    setToDate(r.to);
  }

  function handleSend(options: SendDocumentOptionsDto) {
    if (mode !== 'staff' || !customerId) return;
    mut.sendCustomerStatement.mutate(
      {
        customerId,
        options: {
          ...options,
          fromDate,
          toDate,
          currency: activeCurrency,
        },
      },
      {
        onSuccess: () => {
          setShowSendModal(false);
          toast(`Statement emailed to ${options.recipientEmail || 'customer'}`);
        },
      },
    );
  }

  return (
    <div className="col" style={{ gap: 12 }}>
      {/* Controls */}
      <div className="panel" style={{ padding: 12 }}>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <DatePicker value={fromDate} onChange={setFromDate} placeholder="From date…" presets="range" style={{ width: 150, height: 32, fontSize: 12.5 }} />
          <span className="faint" style={{ fontSize: 12 }}>
            →
          </span>
          <DatePicker value={toDate} onChange={setToDate} placeholder="To date…" presets="range" style={{ width: 150, height: 32, fontSize: 12.5 }} />
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => applyPreset('30d')}>
            30d
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => applyPreset('90d')}>
            90d
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => applyPreset('month')}>
            This Month
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => applyPreset('ytd')}>
            YTD
          </button>
          {statement && statement.availableCurrencies.length > 1 && (
            <select
              className="input"
              aria-label="Statement currency"
              style={{ width: 'auto', height: 32, fontSize: 12.5 }}
              value={activeCurrency}
              onChange={e => setCurrency(e.target.value)}
            >
              {statement.availableCurrencies.map(c => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          )}
          <span className="sp" />
          <button type="button" className="ibtn ibtn-xs" onClick={() => void loadStatement()} title="Refresh statement" disabled={loading}>
            <RefreshCw size={13} />
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowPreview(true)} disabled={!statement}>
            <Printer size={13} /> Print / Preview
          </button>
          <a href={pdfUrl} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm">
            <Download size={13} /> Download PDF
          </a>
          {mode === 'staff' && customerId && (
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setShowSendModal(true)} disabled={!statement}>
              <Mail size={13} /> Email Statement
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="panel" style={{ padding: 12, color: 'var(--red)', fontSize: 13 }}>
          {error}
        </div>
      )}

      {statement && (
        <>
          {/* Summary Strip */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(155px, 1fr))', gap: 10 }}>
            <div className="panel" style={{ padding: '10px 12px' }}>
              <div className="faint" style={{ fontSize: 10.5, textTransform: 'uppercase' }}>
                Opening Balance
              </div>
              <div style={{ fontSize: 17, fontWeight: 700, marginTop: 3 }}>{formatMoney(statement.openingBalanceMinor, activeCurrency)}</div>
            </div>
            <div className="panel" style={{ padding: '10px 12px' }}>
              <div className="faint" style={{ fontSize: 10.5, textTransform: 'uppercase' }}>
                Invoiced
              </div>
              <div style={{ fontSize: 17, fontWeight: 700, marginTop: 3 }}>{formatMoney(statement.invoicedMinor, activeCurrency)}</div>
            </div>
            <div className="panel" style={{ padding: '10px 12px' }}>
              <div className="faint" style={{ fontSize: 10.5, textTransform: 'uppercase' }}>
                Payments Received
              </div>
              <div style={{ fontSize: 17, fontWeight: 700, marginTop: 3, color: 'var(--green)' }}>-{formatMoney(statement.paymentsMinor, activeCurrency)}</div>
            </div>
            <div className="panel" style={{ padding: '10px 12px' }}>
              <div className="faint" style={{ fontSize: 10.5, textTransform: 'uppercase' }}>
                Credits Applied / Issued
              </div>
              <div style={{ fontSize: 17, fontWeight: 700, marginTop: 3, color: 'var(--amber, #d97706)' }}>
                -{formatMoney(statement.creditsIssuedMinor, activeCurrency)}
              </div>
            </div>
            <div className="panel" style={{ padding: '10px 12px', borderLeft: '3px solid var(--accent)' }}>
              <div className="faint" style={{ fontSize: 10.5, textTransform: 'uppercase' }}>
                Closing Balance Due
              </div>
              <div style={{ fontSize: 17, fontWeight: 800, marginTop: 3 }}>{formatMoney(statement.closingBalanceMinor, activeCurrency)}</div>
            </div>
          </div>

          {/* 5-Bucket AR Aging */}
          <div className="panel" style={{ padding: '10px 14px' }}>
            <div className="faint" style={{ fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 8 }}>
              Accounts Receivable Aging (as of {statement.toDate})
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 8, fontSize: 12.5 }}>
              <div>
                <div className="muted" style={{ fontSize: 11 }}>
                  Current
                </div>
                <strong>{formatMoney(statement.aging.currentMinor, activeCurrency)}</strong>
              </div>
              <div>
                <div className="muted" style={{ fontSize: 11 }}>
                  1–30 Days
                </div>
                <strong>{formatMoney(statement.aging.days1To30Minor, activeCurrency)}</strong>
              </div>
              <div>
                <div className="muted" style={{ fontSize: 11 }}>
                  31–60 Days
                </div>
                <strong>{formatMoney(statement.aging.days31To60Minor, activeCurrency)}</strong>
              </div>
              <div>
                <div className="muted" style={{ fontSize: 11 }}>
                  61–90 Days
                </div>
                <strong>{formatMoney(statement.aging.days61To90Minor, activeCurrency)}</strong>
              </div>
              <div>
                <div className="muted" style={{ fontSize: 11 }}>
                  90+ Days
                </div>
                <strong style={{ color: statement.aging.over90DaysMinor > 0 ? 'var(--red)' : undefined }}>
                  {formatMoney(statement.aging.over90DaysMinor, activeCurrency)}
                </strong>
              </div>
            </div>
          </div>

          {/* Chronological Ledger */}
          <section className="panel" style={{ overflowX: 'auto' }}>
            {statement.entries.length === 0 ? (
              <EmptyState
                icon={<Receipt size={20} />}
                title="No transactions in period"
                text="Try expanding the From / To date range to view historical activity."
              />
            ) : (
              <table className="perm-t" style={{ minWidth: 720 }}>
                <thead>
                  <tr>
                    <th style={{ textAlign: 'left', paddingLeft: 14 }}>Date</th>
                    <th style={{ textAlign: 'left' }}>Type</th>
                    <th style={{ textAlign: 'left' }}>Reference</th>
                    <th style={{ textAlign: 'left' }}>Details</th>
                    <th style={{ textAlign: 'right' }}>Debit (+)</th>
                    <th style={{ textAlign: 'right' }}>Credit (−)</th>
                    <th style={{ textAlign: 'right', paddingRight: 14 }}>Running Balance</th>
                  </tr>
                </thead>
                <tbody>
                  {statement.entries.map(entry => (
                    <tr key={entry.id}>
                      <td style={{ textAlign: 'left', paddingLeft: 14 }} className="muted">
                        {entry.date}
                      </td>
                      <td style={{ textAlign: 'left' }}>
                        <span
                          className={`badge ${
                            entry.kind === 'payment' ? 'green' : entry.kind === 'credit_note' ? 'amber' : entry.kind === 'credit_refund' ? 'red' : ''
                          }`}
                        >
                          {entry.kind.replace('_', ' ')}
                        </span>
                      </td>
                      <td style={{ textAlign: 'left', fontFamily: 'var(--font-mono)', fontSize: 12 }}>{entry.reference}</td>
                      <td style={{ textAlign: 'left' }}>
                        {entry.description}
                        {entry.dueDate ? <span className="faint"> · Due {entry.dueDate}</span> : null}
                      </td>
                      <td style={{ textAlign: 'right' }}>{entry.debitMinor > 0 ? formatMoney(entry.debitMinor, activeCurrency) : '—'}</td>
                      <td style={{ textAlign: 'right', color: entry.creditMinor > 0 ? 'var(--green)' : undefined }}>
                        {entry.creditMinor > 0 ? `-${formatMoney(entry.creditMinor, activeCurrency)}` : '—'}
                      </td>
                      <td style={{ textAlign: 'right', paddingRight: 14, fontWeight: 700 }}>{formatMoney(entry.runningBalanceMinor, activeCurrency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </>
      )}

      {showPreview && statement && (
        <DocumentPreviewModal
          open={showPreview}
          title={`Statement — ${statement.customerName}`}
          htmlUrl={htmlUrl}
          pdfUrl={pdfUrl}
          pdfFilename={`Statement_${statement.fromDate}_${statement.toDate}.pdf`}
          onClose={() => setShowPreview(false)}
        />
      )}

      {showSendModal && mode === 'staff' && customerId && statement && (
        <SendDocumentModal
          open={showSendModal}
          docType="invoice"
          docId={customerId}
          docNumber={`Statement ${statement.fromDate} – ${statement.toDate}`}
          customerId={customerId}
          customerName={customerName || statement.customerName}
          amountFormatted={formatMoney(statement.closingBalanceMinor, activeCurrency)}
          dueOrExpiryDate={statement.toDate}
          sending={mut.sendCustomerStatement.isPending}
          onPreviewPdf={() => setShowPreview(true)}
          onClose={() => setShowSendModal(false)}
          onSend={handleSend}
        />
      )}
    </div>
  );
}

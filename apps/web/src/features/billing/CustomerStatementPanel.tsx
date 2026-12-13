import { useLocale } from '../../components/Localization.js';
import { Download, Mail, Printer, Receipt, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { PortalDocumentLinks } from './PortalDocumentLinks.js';
import { formatMoney, type CustomerStatementDto, type SendDocumentOptionsDto } from '@crm-studio/shared';
import { DatePicker } from '../../components/DatePicker.js';
import { DocumentPreviewModal } from '../../components/DocumentPreviewModal.js';
import { EmptyState } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { SendDocumentModal } from './SendDocumentModal.js';
import { useBillingMutations } from './useBilling.js';

function defaultRange(preset: '30d' | '90d' | 'month' | 'ytd', to: string) {
  const now = new Date(to + 'T00:00:00Z');
  if (preset === 'ytd') {
    return { from: `${now.getUTCFullYear()}-01-01`, to };
  }
  if (preset === 'month') {
    return { from: `${to.slice(0, 7)}-01`, to };
  }
  const days = preset === '90d' ? 90 : 30;
  const fromD = new Date(now.getTime() - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  return { from: fromD, to };
}

export function CustomerStatementPanel({
  mode,
  customerId,
  customerName,
  allowDownloads = true,
  initialPeriod,
  contactId,
}: {
  allowDownloads?: boolean;
  initialPeriod?: { currency: string; date?: string };
  contactId?: string;
  mode: 'staff' | 'portal';
  customerId?: string;
  customerName?: string;
}) {
  const intl = useLocale();
  const { t, plural, money } = intl;
  const today = mode === 'staff' ? intl.day() : new Date().toISOString().slice(0, 10);
  const display = (iso: string) => (mode === 'staff' ? intl.date(iso) : iso);
  const mut = useBillingMutations();
  const date = initialPeriod?.date;
  const initial =
    date && /^\d{4}-(0[1-9]|1[0-2])-/.test(date)
      ? { from: date.slice(0, 7) + '-01', to: new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 0)).toISOString().slice(0, 10) }
      : defaultRange('ytd', today);
  const [fromDate, setFromDate] = useState(initial.from);
  const [toDate, setToDate] = useState(initial.to);
  const [currency, setCurrency] = useState(initialPeriod?.currency ?? '');
  const [showPreview, setShowPreview] = useState(false);
  const [showSendModal, setShowSendModal] = useState(false);

  const basePath = mode === 'portal' ? '/api/v1/portal/statement' : `/api/v1/customers/${customerId}/statement`;
  const qs = new URLSearchParams();
  if (fromDate) qs.set('from', fromDate);
  if (toDate) qs.set('to', toDate);
  if (currency) qs.set('currency', currency);
  const queryStr = qs.toString() ? `?${qs.toString()}` : '';

  const valid = !!fromDate && !!toDate && fromDate <= toDate;
  const query = useQuery({
    queryKey: ['customer-statement', basePath, contactId, queryStr, intl.locale],
    queryFn: ({ signal }) => apiFetch<{ statement: CustomerStatementDto }>(basePath + queryStr, { signal }),
    enabled: valid && (mode === 'portal' || !!customerId),
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });
  const error = !valid ? t('Choose a start date on or before the end date.') : query.error?.message;
  const statement = error ? null : query.data?.statement;
  const activeCurrency = statement?.currency || currency || 'NGN';
  const documentQuery = new URLSearchParams({ from: fromDate, to: toDate, currency: activeCurrency });
  const htmlUrl = `${basePath}/html?${documentQuery}`;
  const pdfUrl = `${basePath}/pdf?${documentQuery}`;

  function applyPreset(preset: '30d' | '90d' | 'month' | 'ytd') {
    const r = defaultRange(preset, today);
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
        },
      },
    );
  }

  return (
    <div className="col" style={{ gap: 12 }}>
      {/* Controls */}
      <div className="panel" style={{ padding: 12 }}>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <DatePicker
            aria-label={[t('From date…'), intl.date(fromDate)].filter(Boolean).join(', ')}
            value={fromDate}
            onChange={setFromDate}
            placeholder={t('From date…')}
            presets="range"
            style={{ width: 150, height: 32, fontSize: 12.5 }}
          />
          <span className="faint" style={{ fontSize: 12 }}>
            →
          </span>
          <DatePicker
            aria-label={[t('To date…'), intl.date(toDate)].filter(Boolean).join(', ')}
            value={toDate}
            onChange={setToDate}
            placeholder={t('To date…')}
            presets="range"
            style={{ width: 150, height: 32, fontSize: 12.5 }}
          />
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => applyPreset('30d')}>
            {t('30d')}
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => applyPreset('90d')}>
            {t('90d')}
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => applyPreset('month')}>
            {t('This Month')}
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => applyPreset('ytd')}>
            {t('YTD')}
          </button>
          {statement && statement.availableCurrencies.length > 1 && (
            <select
              className="input"
              aria-label={t('Statement currency')}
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
          <button
            type="button"
            className="ibtn ibtn-xs"
            onClick={() => void query.refetch()}
            title={t('Refresh statement')}
            disabled={!valid || query.isFetching}
          >
            <RefreshCw size={13} />
          </button>
          {allowDownloads && statement && (
            <>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowPreview(true)} disabled={!statement}>
                <Printer size={13} /> {t('Print / Preview')}
              </button>
              <a href={pdfUrl} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm">
                <Download size={13} /> {t('Download PDF')}
              </a>
            </>
          )}
          {mode === 'staff' && customerId && (
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setShowSendModal(true)} disabled={!statement}>
              <Mail size={13} /> {t('Email Statement')}
            </button>
          )}
        </div>
      </div>

      {query.isLoading && <div role="status">{t('Loading statement…')}</div>}
      {mode === 'portal' && !allowDownloads && <div className="muted">Downloads and receipts require document access.</div>}
      {error && (
        <div role="alert" className="panel" style={{ padding: 12, color: 'var(--red)', fontSize: 13 }}>
          {error}
        </div>
      )}

      {statement && (
        <>
          <strong>
            {activeCurrency} · {display(statement.fromDate)} – {display(statement.toDate)}
            {mode === 'staff' && <> · {plural(statement.entries.length, '{count} transaction', '{count} transactions')}</>}
          </strong>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(155px,100%), 1fr))', gap: 10 }}>
            {(
              [
                ['Opening balance', statement.openingBalanceMinor],
                ['Invoiced', statement.invoicedMinor],
                ['Paid', statement.paidMinor ?? statement.paymentsMinor],
                ['Credits issued', statement.creditsIssuedMinor],
                ['Refunded', statement.totalRefundedMinor ?? statement.refundsMinor],
                ['Closing balance', statement.closingBalanceMinor],
                ['Outstanding invoices', statement.aging.totalOutstandingMinor],
                ['Pending payments', statement.pendingMinor ?? 0],
              ] as const
            ).map(([label, value]) => (
              <div className="panel" key={label} style={{ padding: '10px 12px' }}>
                <div className="muted" style={{ fontSize: 12 }}>
                  {t(label)}
                </div>
                <div style={{ fontSize: 17, fontWeight: 700, marginTop: 3, overflowWrap: 'anywhere', fontVariantNumeric: 'tabular-nums' }}>
                  {money(value, activeCurrency)}
                </div>
              </div>
            ))}
          </div>
          <div className="muted">
            {t('Closing balance includes unused credits. A negative balance means credit on the account. Pending payments are excluded.')}
          </div>

          {/* 5-Bucket AR Aging */}
          <div className="panel" style={{ padding: '10px 14px' }}>
            <div className="faint" style={{ fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 8 }}>
              {t('Accounts Receivable Aging (as of {date})', { date: display(statement.toDate) })}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 8, fontSize: 12.5 }}>
              <div>
                <div className="muted" style={{ fontSize: 11 }}>
                  {t('Current')}
                </div>
                <strong>{money(statement.aging.currentMinor, activeCurrency)}</strong>
              </div>
              <div>
                <div className="muted" style={{ fontSize: 11 }}>
                  {t('1–30 Days')}
                </div>
                <strong>{money(statement.aging.days1To30Minor, activeCurrency)}</strong>
              </div>
              <div>
                <div className="muted" style={{ fontSize: 11 }}>
                  {t('31–60 Days')}
                </div>
                <strong>{money(statement.aging.days31To60Minor, activeCurrency)}</strong>
              </div>
              <div>
                <div className="muted" style={{ fontSize: 11 }}>
                  {t('61–90 Days')}
                </div>
                <strong>{money(statement.aging.days61To90Minor, activeCurrency)}</strong>
              </div>
              <div>
                <div className="muted" style={{ fontSize: 11 }}>
                  {t('90+ Days')}
                </div>
                <strong style={{ color: statement.aging.over90DaysMinor > 0 ? 'var(--red)' : undefined }}>
                  {money(statement.aging.over90DaysMinor, activeCurrency)}
                </strong>
              </div>
            </div>
          </div>

          {/* Chronological Ledger */}
          <section className="panel" aria-label={t('Transactions')} tabIndex={statement.entries.length ? 0 : undefined} style={{ overflowX: 'auto' }}>
            {statement.entries.length === 0 ? (
              <EmptyState
                icon={<Receipt size={20} />}
                title={t('No transactions in period')}
                text={t('Try expanding the From / To date range to view historical activity.')}
              />
            ) : (
              <table className="perm-t" style={{ minWidth: 720 }}>
                <thead>
                  <tr>
                    <th style={{ textAlign: 'left', paddingLeft: 14 }}>{t('Date')}</th>
                    <th style={{ textAlign: 'left' }}>{t('Type')}</th>
                    <th style={{ textAlign: 'left' }}>{t('Reference')}</th>
                    <th style={{ textAlign: 'left' }}>{t('Details')}</th>
                    <th style={{ textAlign: 'right' }}>{t('Debit (+)')}</th>
                    <th style={{ textAlign: 'right' }}>{t('Credit (−)')}</th>
                    <th style={{ textAlign: 'right', paddingRight: 14 }}>{t('Running Balance')}</th>
                  </tr>
                </thead>
                <tbody>
                  {statement.entries.map(entry => (
                    <tr key={entry.id}>
                      <td style={{ textAlign: 'left', paddingLeft: 14 }} className="muted">
                        {display(entry.date)}
                      </td>
                      <td style={{ textAlign: 'left' }}>
                        <span
                          className={`badge ${
                            entry.kind === 'payment' ? 'green' : entry.kind === 'credit_note' ? 'amber' : entry.kind.endsWith('_refund') ? 'red' : ''
                          }`}
                        >
                          {t(entry.kind.replace('_', ' '))}
                        </span>
                      </td>
                      <td style={{ textAlign: 'left', fontFamily: 'var(--font-mono)', fontSize: 12 }}>
                        {mode === 'portal' ? (
                          <>
                            {entry.paymentId && !allowDownloads ? (
                              entry.reference
                            ) : (
                              <PortalDocumentLinks {...entry} label={entry.reference} allowDownloads={allowDownloads} />
                            )}
                            {entry.invoiceId && entry.kind.startsWith('payment') && (
                              <div>
                                <a style={{ color: 'var(--accent)' }} href={'/p/invoice/portal-' + entry.invoiceId} target="_blank" rel="noreferrer">
                                  Open invoice
                                </a>
                              </div>
                            )}
                          </>
                        ) : (
                          entry.reference
                        )}
                      </td>
                      <td style={{ textAlign: 'left' }}>
                        {entry.description}
                        {entry.dueDate ? (
                          <span className="faint">
                            {' '}
                            · {t('Due')} {display(entry.dueDate)}
                          </span>
                        ) : null}
                      </td>
                      <td style={{ textAlign: 'right' }}>{entry.debitMinor > 0 ? money(entry.debitMinor, activeCurrency) : '—'}</td>
                      <td style={{ textAlign: 'right', color: entry.creditMinor > 0 ? 'var(--green)' : undefined }}>
                        {entry.creditMinor > 0 ? `-${money(entry.creditMinor, activeCurrency)}` : '—'}
                      </td>
                      <td style={{ textAlign: 'right', paddingRight: 14, fontWeight: 700 }}>{money(entry.runningBalanceMinor, activeCurrency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </>
      )}

      {allowDownloads && showPreview && statement && (
        <DocumentPreviewModal
          open={showPreview}
          title={`${t('Statement')} — ${statement.customerName}`}
          htmlUrl={htmlUrl}
          pdfUrl={pdfUrl}
          pdfFilename={`Statement_${statement.currency}_${statement.fromDate}_${statement.toDate}.pdf`}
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

import { reminderScopes } from '@crm-studio/shared';
import { RemindersPage } from '../reminders/RemindersPage.js';
import { SubscriptionReport } from './SubscriptionReport.js';
import { CollectionsAssistant, collectionsAssistantPath } from './CollectionsAssistant.js';
import { ListChecks } from 'lucide-react';
import type { CollectionsOptions } from '@crm-studio/shared';
import { SubscriptionRevenue } from './SubscriptionRevenue.js';
import { useQuery } from '@tanstack/react-query';
import { SlidersHorizontal, BarChart3, Clock, Download, Eye, FileDown, FolderKanban, Percent, Receipt, TrendingUp, Wallet } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import {
  collectionRangeSchema,
  type CollectionsReportDto,
  REPORT_LEDGER_METRICS,
  REPORT_SOURCE_PERMISSIONS,
  type ArAgingReportDto,
  type IncomeVsExpensesReportDto,
  type ProjectProfitabilityReportDto,
  type RevenueMrrReportDto,
  type SalesPipelineReportDto,
  type TaxSummaryReportDto,
  type ReportType,
  type TimesheetUtilizationReportDto,
} from '@crm-studio/shared';
import { DatePicker } from '../../components/DatePicker.js';
import { useLocale } from '../../components/Localization.js';
import { DocumentPreviewModal } from '../../components/DocumentPreviewModal.js';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';
import { CustomReports } from './CustomReports.js';
import { CollectionsTable } from './CollectionsTable.js';
import { ReportLedgerModal, type ReportLedgerSelection } from './ReportLedgerModal.js';

type ReportTab =
  | 'subscriptions'
  | 'reminders'
  | 'revenue-mrr'
  | 'ar-aging'
  | 'collections'
  | 'assistant'
  | 'custom'
  | 'tax-summary'
  | 'income-expenses'
  | 'project-profitability'
  | 'timesheet-utilization'
  | 'sales-pipeline';

function KpiCard({ label, value, hint, onOpen }: { label: string; value: string; hint?: ReactNode; onOpen?: () => void }) {
  return (
    <div className="panel" style={{ padding: 14 }}>
      <div className="faint" style={{ fontSize: 11.5, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
        {label}
      </div>
      <div style={{ fontSize: 21, fontWeight: 700, marginTop: 4, fontVariantNumeric: 'tabular-nums' }}>
        {onOpen ? (
          <button type="button" className="report-source-link" aria-label={`View source records for ${label} (${value})`} onClick={onOpen}>
            {value}
          </button>
        ) : (
          value
        )}
      </div>
      {hint && (
        <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
          {hint}
        </div>
      )}
    </div>
  );
}

export function ReportsPage({ params = {} }: { params?: Record<string, string> }) {
  const { can, session } = useAuth();
  const { money: formatMoney, t } = useLocale();
  const canCollect = can('reports:read') && can('invoices:read') && can('payments:read');
  const today = new Date().toISOString().slice(0, 10);
  const yearStart = `${today.slice(0, 4)}-01-01`;

  const subscriptions = can('reports:read') && can('invoices:read');
  const reminders = Object.values(reminderScopes).some(can);
  const initial = params.tab;
  const [selectedTab, setTab] = useState<ReportTab>(
    (initial === 'subscriptions' && subscriptions) ||
      (initial === 'reminders' && reminders) ||
      initial === 'ar-aging' ||
      initial === 'income-expenses' ||
      initial === 'sales-pipeline' ||
      initial === 'collections'
      ? initial
      : 'revenue-mrr',
  );
  const options = useQuery({
    queryKey: ['collections-assistant', session?.workspace.id, session?.user.id],
    queryFn: ({ signal }) => apiFetch<CollectionsOptions>(collectionsAssistantPath, { signal }),
    enabled: canCollect && !session?.demoVisitor,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: 'always',
  });
  const assistant = canCollect && options.isSuccess && (options.data.reportQuestions || options.data.overdueReview) ? options.data : null;
  const tab =
    (selectedTab === 'subscriptions' && !subscriptions) || (selectedTab === 'reminders' && !reminders) || (selectedTab === 'assistant' && !assistant)
      ? 'revenue-mrr'
      : (selectedTab === 'collections' || selectedTab === 'custom') && !canCollect
        ? 'revenue-mrr'
        : selectedTab;
  const calendarDate = (raw: string | undefined, fallback: string) =>
    raw && /^\d{4}-\d{2}-\d{2}$/.test(raw) && Number.isFinite(Date.parse(raw)) && new Date(raw).toISOString().startsWith(raw) ? raw : fallback;
  const [from, setFrom] = useState(calendarDate(params.from, yearStart));
  const [to, setTo] = useState(calendarDate(params.to, today));
  const [asOfDate, setAsOfDate] = useState(calendarDate(params.asOfDate, today));
  const [previewOpen, setPreviewOpen] = useState(false);
  const [ledgerSelection, setLedgerSelection] = useState<ReportLedgerSelection | null>(null);

  const qs = tab === 'ar-aging' ? `asOfDate=${encodeURIComponent(asOfDate)}` : `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;

  const validRevenue = !!from && !!to && from <= to && from <= today;
  const revQuery = useQuery({
    queryKey: ['reports', 'revenue-mrr', session?.workspace.id, session?.user.id, from, to, today],
    queryFn: () => apiFetch<{ report: RevenueMrrReportDto }>(`/api/v1/reports/revenue-mrr?from=${from}&to=${to}`),
    enabled: tab === 'revenue-mrr' && validRevenue,
    refetchOnMount: 'always',
  });
  const arQuery = useQuery({
    queryKey: ['reports', 'ar-aging', session?.workspace.id, session?.user.id, asOfDate],
    refetchOnMount: 'always',
    queryFn: () => apiFetch<{ report: ArAgingReportDto }>(`/api/v1/reports/ar-aging?asOfDate=${asOfDate}`),
    enabled: tab === 'ar-aging',
  });
  const validRange = collectionRangeSchema.safeParse({ from, to }).success;
  const collections = useQuery({
    queryKey: ['reports', 'collections', session?.workspace.id, session?.user.id, from, to, today],
    queryFn: () => apiFetch<{ report: CollectionsReportDto }>(`/api/v1/reports/collections?from=${from}&to=${to}`),
    enabled: tab === 'collections' && validRange,
  });
  const taxQuery = useQuery({
    queryKey: ['reports', 'tax-summary', from, to],
    queryFn: () => apiFetch<{ report: TaxSummaryReportDto }>(`/api/v1/reports/tax-summary?from=${from}&to=${to}`),
    enabled: tab === 'tax-summary',
  });
  const pnlQuery = useQuery({
    queryKey: ['reports', 'income-expenses', session?.workspace.id, session?.user.id, from, to],
    refetchOnMount: 'always',
    queryFn: () => apiFetch<{ report: IncomeVsExpensesReportDto }>(`/api/v1/reports/income-expenses?from=${from}&to=${to}`),
    enabled: tab === 'income-expenses',
  });
  const projQuery = useQuery({
    queryKey: ['reports', 'project-profitability', from, to],
    queryFn: () => apiFetch<{ report: ProjectProfitabilityReportDto }>(`/api/v1/reports/project-profitability?from=${from}&to=${to}`),
    enabled: tab === 'project-profitability',
  });
  const utilQuery = useQuery({
    queryKey: ['reports', 'timesheet-utilization', from, to],
    queryFn: () => apiFetch<{ report: TimesheetUtilizationReportDto }>(`/api/v1/reports/timesheet-utilization?from=${from}&to=${to}`),
    enabled: tab === 'timesheet-utilization',
  });
  const pipeQuery = useQuery({
    queryKey: ['reports', 'sales-pipeline', from, to],
    queryFn: () => apiFetch<{ report: SalesPipelineReportDto }>(`/api/v1/reports/sales-pipeline?from=${from}&to=${to}`),
    enabled: tab === 'sales-pipeline',
  });

  const csvHref = `/api/v1/reports/${tab}/export.csv?${qs}`;
  const htmlHref = `/api/v1/reports/${tab}/export.html?${qs}`;
  const pdfHref = `/api/v1/reports/${tab}/export.pdf?${qs}`;
  const reportType = tab.replaceAll('-', '_') as ReportType;

  function openFigure(metric: string, label: string, group?: string) {
    const definition = REPORT_LEDGER_METRICS[reportType][metric];
    if (!definition?.sources.every(source => can(REPORT_SOURCE_PERMISSIONS[source]))) return undefined;
    return () => setLedgerSelection({ metric, label, group });
  }

  function figure(label: string, value: string, metric: string, group?: string) {
    const open = openFigure(metric, label, group);
    return open ? (
      <button type="button" className="report-source-link" onClick={open} aria-label={`View source records for ${label} (${value})`}>
        {value}
      </button>
    ) : (
      value
    );
  }

  return (
    <div className="page">
      <div className="ph">
        <div>
          <h1>Reports &amp; Analytics</h1>
          <p>Open a report figure to see the records and amounts behind it.</p>
        </div>
        {tab !== 'subscriptions' && tab !== 'reminders' && tab !== 'custom' && tab !== 'assistant' && (
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            {tab === 'collections' && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  const daysAgo = (days: number) => new Date(Date.parse(today) - days * 86_400_000).toISOString().slice(0, 10);
                  setFrom(daysAgo(60));
                  setTo(daysAgo(31));
                }}
              >
                Latest 30 complete dates
              </button>
            )}
            {tab === 'ar-aging' ? (
              <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
                <span className="muted">As of</span>
                <DatePicker style={{ width: 155 }} value={asOfDate} onChange={setAsOfDate} presets="range" required />
              </label>
            ) : (
              <>
                <DatePicker style={{ width: 152 }} value={from} onChange={setFrom} presets="range" required />
                <span className="muted">to</span>
                <DatePicker style={{ width: 152 }} value={to} onChange={setTo} presets="range" required />
              </>
            )}
            {(tab !== 'revenue-mrr' || (validRevenue && revQuery.isSuccess)) && (tab !== 'collections' || (validRange && collections.isSuccess)) && (
              <>
                <a href={csvHref} className="btn btn-secondary btn-sm" download>
                  <Download size={13} /> Export CSV
                </a>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setPreviewOpen(true)}>
                  <Eye size={13} /> Preview PDF
                </button>
                <a href={pdfHref} target="_blank" rel="noreferrer" className="btn btn-primary btn-sm">
                  <FileDown size={13} /> Export PDF
                </a>
              </>
            )}
          </div>
        )}
      </div>

      <div className="tabs" style={{ marginBottom: 16 }}>
        {(
          [
            ['revenue-mrr', 'Revenue & MRR', BarChart3],
            ['subscriptions', 'Subscriptions', Clock],
            ['reminders', 'Reminders', ListChecks],
            ['ar-aging', 'AR Aging', Receipt],
            ['collections', 'Collections', Clock],
            ['assistant', t('Collections assistant'), ListChecks],
            ['custom', 'Custom reports', SlidersHorizontal],
            ['tax-summary', 'Tax Summary', Percent],
            ['income-expenses', 'Income vs Expenses', Wallet],
            ['project-profitability', 'Project Profitability', FolderKanban],
            ['timesheet-utilization', 'Timesheet Utilization', Clock],
            ['sales-pipeline', 'Sales Pipeline', TrendingUp],
          ] as const
        )
          .filter(([k]) => (k === 'subscriptions' ? subscriptions : k === 'reminders' ? reminders : true))
          .filter(([k]) => (k === 'assistant' ? !!assistant : (k !== 'collections' && k !== 'custom') || canCollect))
          .map(([k, label, Icon]) => (
            <button key={k} type="button" className={`tab ${tab === k ? 'on' : ''}`} onClick={() => setTab(k)}>
              <Icon size={14} /> {label}
            </button>
          ))}
      </div>

      {tab === 'subscriptions' && <SubscriptionReport />}
      {tab === 'reminders' && <RemindersPage report />}
      {tab === 'assistant' && assistant && (
        <CollectionsAssistant key={[session?.workspace.id, session?.user.id, assistant.revision].join('/')} options={assistant} />
      )}
      {tab === 'custom' && <CustomReports key={session?.user.id} />}
      {tab === 'collections' &&
        (!validRange ? (
          <p role="alert">Select a valid issue date range with an earlier comparison period.</p>
        ) : collections.isPending ? (
          <p role="status">Loading collections…</p>
        ) : collections.isError ? (
          <p role="alert">
            {collections.error.message}{' '}
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void collections.refetch()}>
              Retry
            </button>
          </p>
        ) : (
          <CollectionsTable report={collections.data.report} figure={figure} />
        ))}

      {tab === 'revenue-mrr' &&
        (!validRevenue ? (
          <p role="alert">Choose a start date on or before today and an end date on or after the start.</p>
        ) : revQuery.isPending ? (
          <p role="status">Loading revenue…</p>
        ) : revQuery.isError ? (
          <p role="alert">
            {revQuery.error.message}{' '}
            <button className="btn btn-secondary btn-sm" onClick={() => void revQuery.refetch()}>
              Retry
            </button>
          </p>
        ) : null)}
      {tab === 'revenue-mrr' && validRevenue && revQuery.isSuccess && (
        <div className="col" style={{ gap: 14 }}>
          {(() => {
            const r = revQuery.data.report;
            const maxVal = Math.max(1, ...r.monthlySeries.map(m => Math.max(m.invoicedMinor, m.netCollectedMinor)));
            return (
              <>
                {!!r.missingRates?.length && <p role="status">{t('Missing exchange rates. Totals exclude {codes}.', { codes: r.missingRates.join(', ') })}</p>}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12 }}>
                  <KpiCard
                    label="Net Collected"
                    onOpen={openFigure('collected', 'Net Collected')}
                    value={formatMoney(r.totals.netCollectedMinor, r.currency)}
                    hint={<>Refunds {figure('Refunds', formatMoney(r.totals.refundedMinor, r.currency), 'refunds')}</>}
                  />
                  <KpiCard
                    label="Total Invoiced"
                    onOpen={openFigure('invoiced', 'Total Invoiced')}
                    value={formatMoney(r.totals.invoicedMinor, r.currency)}
                    hint={`${r.totals.invoicesIssuedCount} issued invoices`}
                  />
                  <KpiCard
                    label="Active MRR"
                    onOpen={openFigure('mrr', 'Active MRR')}
                    value={formatMoney(r.totals.mrrMinor, r.currency)}
                    hint={`${r.totals.activeRecurringCount} recurring schedules`}
                  />
                  <KpiCard
                    label="Projected ARR"
                    onOpen={openFigure('arr', 'Projected ARR')}
                    value={formatMoney(r.totals.arrMinor, r.currency)}
                    hint="Annualized recurring run-rate"
                  />
                </div>

                <SubscriptionRevenue report={r} />
                <div className="panel" style={{ padding: 16 }}>
                  <h3 style={{ margin: '0 0 12px', fontSize: 14.5 }}>Monthly Invoiced vs. Net Collected</h3>
                  {r.monthlySeries.length === 0 ? (
                    <span className="muted">No revenue activity in this date range.</span>
                  ) : (
                    <div className="col" style={{ gap: 10 }}>
                      {r.monthlySeries.map(m => (
                        <div key={m.month} className="col" style={{ gap: 4 }}>
                          <div className="row" style={{ fontSize: 12.5 }}>
                            <strong>{m.month}</strong>
                            <span className="sp" />
                            <span className="muted">
                              Invoiced: {figure(`Invoiced in ${m.month}`, formatMoney(m.invoicedMinor, r.currency), 'invoiced', `month:${m.month}`)}
                            </span>
                            <span style={{ marginLeft: 12, fontWeight: 600 }}>
                              Collected: {figure(`Net collected in ${m.month}`, formatMoney(m.netCollectedMinor, r.currency), 'collected', `month:${m.month}`)}
                            </span>
                          </div>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                            <div style={{ height: 7, borderRadius: 4, background: 'var(--surface-2)', overflow: 'hidden' }}>
                              <div
                                style={{ width: `${Math.round((m.invoicedMinor / maxVal) * 100)}%`, height: '100%', background: 'var(--accent)', opacity: 0.4 }}
                              />
                            </div>
                            <div style={{ height: 7, borderRadius: 4, background: 'var(--surface-2)', overflow: 'hidden' }}>
                              <div style={{ width: `${Math.round((m.netCollectedMinor / maxVal) * 100)}%`, height: '100%', background: 'var(--green)' }} />
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="panel" style={{ overflowX: 'auto' }}>
                  <div className="panel-h">
                    <h2>Active Recurring Schedules (MRR Breakdown)</h2>
                  </div>
                  <table className="perm-t" style={{ minWidth: 640 }}>
                    <thead>
                      <tr>
                        <th style={{ textAlign: 'left', paddingLeft: 14 }}>Schedule</th>
                        <th style={{ textAlign: 'left' }}>Customer</th>
                        <th style={{ textAlign: 'left' }}>Cadence</th>
                        <th style={{ textAlign: 'right' }}>Cycle Amount</th>
                        <th style={{ textAlign: 'right', paddingRight: 14 }}>Normalized MRR</th>
                      </tr>
                    </thead>
                    <tbody>
                      {r.recurringBreakdown.map(rec => (
                        <tr key={rec.id}>
                          <td style={{ paddingLeft: 14, fontWeight: 500 }}>{rec.title}</td>
                          <td>{rec.customerName}</td>
                          <td>
                            {rec.frequency} (×{rec.intervalCount})
                          </td>
                          <td style={{ textAlign: 'right' }}>{formatMoney(rec.cycleAmountMinor, rec.currency)}</td>
                          <td style={{ textAlign: 'right', paddingRight: 14, fontWeight: 600 }}>
                            {r.unconvertedCurrencies.includes(rec.currency)
                              ? 'Rate missing'
                              : figure(`MRR for ${rec.title}`, formatMoney(rec.reportMrrMinor, r.currency), 'mrr', `schedule:${rec.id}`)}
                          </td>
                        </tr>
                      ))}
                      {r.recurringBreakdown.length === 0 && (
                        <tr>
                          <td colSpan={5} style={{ textAlign: 'center', padding: 20 }} className="muted">
                            No active recurring schedules.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </>
            );
          })()}
        </div>
      )}

      {tab === 'ar-aging' && arQuery.data?.report && (
        <div className="col" style={{ gap: 14 }}>
          {(() => {
            const r = arQuery.data.report;
            return (
              <>
                {!!r.missingRates?.length && <p role="status">{t('Missing exchange rates. Totals exclude {codes}.', { codes: r.missingRates.join(', ') })}</p>}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>
                  <KpiCard
                    label="Total Open AR"
                    onOpen={openFigure('balance', 'Total Open AR')}
                    value={formatMoney(r.totals.totalOutstandingMinor, r.currency)}
                  />
                  <KpiCard label="Current" onOpen={openFigure('balance', 'Current', 'bucket:current')} value={formatMoney(r.totals.currentMinor, r.currency)} />
                  <KpiCard
                    label="1–30 Days"
                    onOpen={openFigure('balance', '1–30 Days', 'bucket:1_30')}
                    value={formatMoney(r.totals.days1To30Minor, r.currency)}
                  />
                  <KpiCard
                    label="31–60 Days"
                    onOpen={openFigure('balance', '31–60 Days', 'bucket:31_60')}
                    value={formatMoney(r.totals.days31To60Minor, r.currency)}
                  />
                  <KpiCard
                    label="61–90 Days"
                    onOpen={openFigure('balance', '61–90 Days', 'bucket:61_90')}
                    value={formatMoney(r.totals.days61To90Minor, r.currency)}
                  />
                  <KpiCard
                    label="90+ Days"
                    onOpen={openFigure('balance', '90+ Days', 'bucket:90_plus')}
                    value={formatMoney(r.totals.days90PlusMinor, r.currency)}
                  />
                </div>

                <div className="panel" style={{ overflowX: 'auto' }}>
                  <div className="panel-h">
                    <h2>Aging by Customer (as of {r.asOfDate})</h2>
                  </div>
                  <table className="perm-t" style={{ minWidth: 740 }}>
                    <thead>
                      <tr>
                        <th style={{ textAlign: 'left', paddingLeft: 14 }}>Customer</th>
                        <th style={{ textAlign: 'right' }}>Current</th>
                        <th style={{ textAlign: 'right' }}>1–30d</th>
                        <th style={{ textAlign: 'right' }}>31–60d</th>
                        <th style={{ textAlign: 'right' }}>61–90d</th>
                        <th style={{ textAlign: 'right' }}>90+d</th>
                        <th style={{ textAlign: 'right', paddingRight: 14 }}>Total Due</th>
                      </tr>
                    </thead>
                    <tbody>
                      {r.byCustomer.map(c => (
                        <tr key={c.customerId}>
                          <td style={{ paddingLeft: 14, fontWeight: 500 }}>
                            {c.customerName} <span className="faint">({c.invoiceCount})</span>
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            {figure(
                              `Current invoices for ${c.customerName}`,
                              formatMoney(c.currentMinor, r.currency),
                              'balance',
                              `customer:${c.customerId}:current`,
                            )}
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            {figure(
                              `Invoices 1–30 days past due for ${c.customerName}`,
                              formatMoney(c.days1To30Minor, r.currency),
                              'balance',
                              `customer:${c.customerId}:1_30`,
                            )}
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            {figure(
                              `Invoices 31–60 days past due for ${c.customerName}`,
                              formatMoney(c.days31To60Minor, r.currency),
                              'balance',
                              `customer:${c.customerId}:31_60`,
                            )}
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            {figure(
                              `Invoices 61–90 days past due for ${c.customerName}`,
                              formatMoney(c.days61To90Minor, r.currency),
                              'balance',
                              `customer:${c.customerId}:61_90`,
                            )}
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            {figure(
                              `Invoices over 90 days past due for ${c.customerName}`,
                              formatMoney(c.days90PlusMinor, r.currency),
                              'balance',
                              `customer:${c.customerId}:90_plus`,
                            )}
                          </td>
                          <td style={{ textAlign: 'right', paddingRight: 14, fontWeight: 600 }}>
                            {figure(
                              `Outstanding invoices for ${c.customerName}`,
                              formatMoney(c.totalOutstandingMinor, r.currency),
                              'balance',
                              `customer:${c.customerId}`,
                            )}
                          </td>
                        </tr>
                      ))}
                      {r.byCustomer.length === 0 && (
                        <tr>
                          <td colSpan={7} style={{ textAlign: 'center', padding: 20 }} className="muted">
                            Zero outstanding receivables!
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </>
            );
          })()}
        </div>
      )}

      {tab === 'tax-summary' && taxQuery.data?.report && (
        <div className="col" style={{ gap: 14 }}>
          {(() => {
            const r = taxQuery.data.report;
            return (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12 }}>
                  <KpiCard
                    label="Taxable Sales"
                    onOpen={openFigure('taxable', 'Taxable Sales')}
                    value={formatMoney(r.totals.taxableSalesMinor, r.currency)}
                    hint={`${r.totals.invoiceCount} invoices`}
                  />
                  <KpiCard
                    label="Standard / VAT Tax"
                    onOpen={openFigure('vat', 'Standard / VAT Tax')}
                    value={formatMoney(r.totals.standardTaxMinor, r.currency)}
                  />
                  <KpiCard
                    label="Withholding Tax (WHT)"
                    onOpen={openFigure('withholding', 'Withholding Tax (WHT)')}
                    value={formatMoney(r.totals.withholdingTaxMinor, r.currency)}
                    hint={
                      r.byTaxRate.some(t => t.taxType === 'withholding' && t.taxRateId.startsWith('NGN-v'))
                        ? 'Payment withholding is a separate tax asset.'
                        : undefined
                    }
                  />
                  <KpiCard
                    label="Net Tax Liability"
                    onOpen={openFigure('liability', 'Net Tax Liability')}
                    value={formatMoney(r.totals.netTaxMinor, r.currency)}
                  />
                </div>
                <div className="panel" style={{ overflowX: 'auto' }}>
                  <table className="perm-t" style={{ minWidth: 640 }}>
                    <thead>
                      <tr>
                        <th style={{ textAlign: 'left', paddingLeft: 14 }}>Tax Rate</th>
                        <th style={{ textAlign: 'left' }}>Type</th>
                        <th style={{ textAlign: 'right' }}>Rate</th>
                        <th style={{ textAlign: 'right' }}>Taxable Base</th>
                        <th style={{ textAlign: 'right', paddingRight: 14 }}>Tax Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {r.byTaxRate.map(t => (
                        <tr key={t.taxRateId}>
                          <td style={{ paddingLeft: 14, fontWeight: 500 }}>
                            {t.name} ({t.code})
                          </td>
                          <td>
                            <span className="badge">{t.taxType}</span>
                          </td>
                          <td style={{ textAlign: 'right' }}>{(t.rateBps / 100).toFixed(2)}%</td>
                          <td style={{ textAlign: 'right' }}>
                            {figure(`Taxable base for ${t.name}`, formatMoney(t.taxableMinor, r.currency), 'rate_base', `rate:${t.taxRateId}`)}
                          </td>
                          <td style={{ textAlign: 'right', paddingRight: 14, fontWeight: 600 }}>
                            {figure(`Tax amount for ${t.name}`, formatMoney(t.taxAmountMinor, r.currency), 'rate', `rate:${t.taxRateId}`)}
                          </td>
                        </tr>
                      ))}
                      {r.byTaxRate.length === 0 && (
                        <tr>
                          <td colSpan={5} style={{ textAlign: 'center', padding: 20 }} className="muted">
                            No taxed invoices in this period.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </>
            );
          })()}
        </div>
      )}

      {tab === 'income-expenses' && pnlQuery.data?.report && (
        <div className="col" style={{ gap: 14 }}>
          {(() => {
            const r = pnlQuery.data.report;
            return (
              <>
                {!!r.missingRates?.length && <p role="status">{t('Missing exchange rates. Totals exclude {codes}.', { codes: r.missingRates.join(', ') })}</p>}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12 }}>
                  <KpiCard label="Collected Income" onOpen={openFigure('income', 'Collected Income')} value={formatMoney(r.totals.incomeMinor, r.currency)} />
                  <KpiCard
                    label="Total Expenses"
                    onOpen={openFigure('expenses', 'Total Expenses')}
                    value={formatMoney(r.totals.expensesMinor, r.currency)}
                    hint={<>Billable {figure('Billable expenses', formatMoney(r.totals.billableExpensesMinor, r.currency), 'billable_expenses')}</>}
                  />
                  <KpiCard
                    label="Net Profit (P&L)"
                    onOpen={openFigure('profit', 'Net Profit (P&L)')}
                    value={formatMoney(r.totals.netProfitMinor, r.currency)}
                  />
                  <KpiCard label="Profit Margin" onOpen={openFigure('margin', 'Profit Margin')} value={`${r.totals.profitMarginPct}%`} />
                </div>
                <div className="grid2" style={{ gap: 14, alignItems: 'start' }}>
                  <div className="panel" style={{ overflowX: 'auto' }}>
                    <div className="panel-h">
                      <h2>Monthly P&amp;L</h2>
                    </div>
                    <table className="perm-t">
                      <thead>
                        <tr>
                          <th style={{ textAlign: 'left', paddingLeft: 14 }}>Month</th>
                          <th style={{ textAlign: 'right' }}>Income</th>
                          <th style={{ textAlign: 'right' }}>Expenses</th>
                          <th style={{ textAlign: 'right', paddingRight: 14 }}>Net</th>
                        </tr>
                      </thead>
                      <tbody>
                        {r.monthlySeries.map(m => (
                          <tr key={m.month}>
                            <td style={{ paddingLeft: 14, fontWeight: 500 }}>{m.month}</td>
                            <td style={{ textAlign: 'right' }}>
                              {figure(`Income in ${m.month}`, formatMoney(m.incomeMinor, r.currency), 'income', `month:${m.month}`)}
                            </td>
                            <td style={{ textAlign: 'right' }}>
                              {figure(`Expenses in ${m.month}`, formatMoney(m.expensesMinor, r.currency), 'expenses', `month:${m.month}`)}
                            </td>
                            <td style={{ textAlign: 'right', paddingRight: 14, fontWeight: 600 }}>
                              {figure(`Net profit in ${m.month}`, formatMoney(m.netProfitMinor, r.currency), 'profit', `month:${m.month}`)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="panel" style={{ overflowX: 'auto' }}>
                    <div className="panel-h">
                      <h2>Expenses by Category</h2>
                    </div>
                    <table className="perm-t">
                      <thead>
                        <tr>
                          <th style={{ textAlign: 'left', paddingLeft: 14 }}>Category</th>
                          <th style={{ textAlign: 'right' }}>Items</th>
                          <th style={{ textAlign: 'right', paddingRight: 14 }}>Total</th>
                        </tr>
                      </thead>
                      <tbody>
                        {r.expensesByCategory.map(c => (
                          <tr key={c.categoryName}>
                            <td style={{ paddingLeft: 14 }}>{c.categoryName}</td>
                            <td style={{ textAlign: 'right' }}>{c.count}</td>
                            <td style={{ textAlign: 'right', paddingRight: 14, fontWeight: 600 }}>
                              {figure(
                                `Expenses in ${c.categoryName}`,
                                formatMoney(c.totalMinor, r.currency),
                                'expenses',
                                `category:${c.categoryId || 'uncategorized'}`,
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            );
          })()}
        </div>
      )}

      {tab === 'project-profitability' && projQuery.data?.report && (
        <div className="col" style={{ gap: 14 }}>
          {(() => {
            const r = projQuery.data.report;
            return (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12 }}>
                  <KpiCard
                    label="Project Invoiced"
                    onOpen={openFigure('invoiced', 'Project Invoiced')}
                    value={formatMoney(r.totals.invoicedMinor, r.currency)}
                  />
                  <KpiCard label="Collected" onOpen={openFigure('collected', 'Collected')} value={formatMoney(r.totals.collectedMinor, r.currency)} />
                  <KpiCard
                    label="Project Expenses"
                    onOpen={openFigure('expenses', 'Project Expenses')}
                    value={formatMoney(r.totals.expensesMinor, r.currency)}
                  />
                  <KpiCard
                    label="Total Logged Hours"
                    onOpen={openFigure('hours', 'Total Logged Hours')}
                    value={`${r.totals.totalHours}h`}
                    hint={<>Labor value {figure('Labor value', formatMoney(r.totals.laborValueMinor, r.currency), 'labor')}</>}
                  />
                </div>
                <div className="panel" style={{ overflowX: 'auto' }}>
                  <table className="perm-t" style={{ minWidth: 740 }}>
                    <thead>
                      <tr>
                        <th style={{ textAlign: 'left', paddingLeft: 14 }}>Project</th>
                        <th style={{ textAlign: 'left' }}>Customer</th>
                        <th style={{ textAlign: 'right' }}>Invoiced</th>
                        <th style={{ textAlign: 'right' }}>Collected</th>
                        <th style={{ textAlign: 'right' }}>Billable Hrs</th>
                        <th style={{ textAlign: 'right' }}>Expenses</th>
                        <th style={{ textAlign: 'right' }}>Net Profit</th>
                        <th style={{ textAlign: 'right', paddingRight: 14 }}>Margin</th>
                      </tr>
                    </thead>
                    <tbody>
                      {r.projects.map(p => (
                        <tr key={p.projectId}>
                          <td style={{ paddingLeft: 14, fontWeight: 500 }}>
                            <code>{p.projectKey}</code> {p.projectName}
                          </td>
                          <td>{p.customerName}</td>
                          <td style={{ textAlign: 'right' }}>
                            {figure(`Invoiced for ${p.projectName}`, formatMoney(p.invoicedMinor, r.currency), 'invoiced', `project:${p.projectId}`)}
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            {figure(`Collected for ${p.projectName}`, formatMoney(p.collectedMinor, r.currency), 'collected', `project:${p.projectId}`)}
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            {figure(`Billable hours for ${p.projectName}`, `${p.billableHours}h`, 'billable_hours', `project:${p.projectId}`)}
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            {figure(`Expenses for ${p.projectName}`, formatMoney(p.expensesMinor, r.currency), 'expenses', `project:${p.projectId}`)}
                          </td>
                          <td style={{ textAlign: 'right', fontWeight: 600 }}>
                            {figure(`Net profit for ${p.projectName}`, formatMoney(p.netProfitMinor, r.currency), 'profit', `project:${p.projectId}`)}
                          </td>
                          <td style={{ textAlign: 'right', paddingRight: 14 }}>
                            {figure(`Margin for ${p.projectName}`, `${p.marginPct}%`, 'margin', `project:${p.projectId}`)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            );
          })()}
        </div>
      )}

      {tab === 'timesheet-utilization' && utilQuery.data?.report && (
        <div className="col" style={{ gap: 14 }}>
          {(() => {
            const r = utilQuery.data.report;
            return (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12 }}>
                  <KpiCard label="Total Hours" onOpen={openFigure('hours', 'Total Hours')} value={`${r.totals.totalHours}h`} />
                  <KpiCard
                    label="Billable Hours"
                    onOpen={openFigure('billable_hours', 'Billable Hours')}
                    value={`${r.totals.billableHours}h`}
                    hint={<>Unbilled {figure('Unbilled hours', `${r.totals.unbilledHours}h`, 'unbilled_hours')}</>}
                  />
                  <KpiCard label="Team Utilization" onOpen={openFigure('utilization', 'Team Utilization')} value={`${r.totals.utilizationPct}%`} />
                  <KpiCard
                    label="Billable Value"
                    onOpen={openFigure('billable_value', 'Billable Value')}
                    value={formatMoney(r.totals.billableValueMinor, r.currency)}
                  />
                </div>
                <div className="panel" style={{ overflowX: 'auto' }}>
                  <table className="perm-t" style={{ minWidth: 680 }}>
                    <thead>
                      <tr>
                        <th style={{ textAlign: 'left', paddingLeft: 14 }}>Team Member</th>
                        <th style={{ textAlign: 'right' }}>Total Hrs</th>
                        <th style={{ textAlign: 'right' }}>Billable</th>
                        <th style={{ textAlign: 'right' }}>Non-Billable</th>
                        <th style={{ textAlign: 'right' }}>Utilization</th>
                        <th style={{ textAlign: 'right', paddingRight: 14 }}>Billable Value</th>
                      </tr>
                    </thead>
                    <tbody>
                      {r.byMember.map(m => (
                        <tr key={m.userId}>
                          <td style={{ paddingLeft: 14, fontWeight: 500 }}>
                            {m.memberName} {m.memberTitle && <span className="faint">· {m.memberTitle}</span>}
                          </td>
                          <td style={{ textAlign: 'right' }}>{figure(`Hours for ${m.memberName}`, `${m.totalHours}h`, 'hours', `member:${m.userId}`)}</td>
                          <td style={{ textAlign: 'right' }}>
                            {figure(`Billable hours for ${m.memberName}`, `${m.billableHours}h`, 'billable_hours', `member:${m.userId}`)}
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            {figure(`Non-billable hours for ${m.memberName}`, `${m.nonBillableHours}h`, 'non_billable_hours', `member:${m.userId}`)}
                          </td>
                          <td style={{ textAlign: 'right', fontWeight: 600 }}>
                            {figure(`Utilization for ${m.memberName}`, `${m.utilizationPct}%`, 'utilization', `member:${m.userId}`)}
                          </td>
                          <td style={{ textAlign: 'right', paddingRight: 14 }}>
                            {figure(
                              `Billable value for ${m.memberName}`,
                              formatMoney(m.billableValueMinor, r.currency),
                              'billable_value',
                              `member:${m.userId}`,
                            )}
                          </td>
                        </tr>
                      ))}
                      {r.byMember.length === 0 && (
                        <tr>
                          <td colSpan={6} style={{ textAlign: 'center', padding: 20 }} className="muted">
                            No time entries logged in this range.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </>
            );
          })()}
        </div>
      )}

      {tab === 'sales-pipeline' && pipeQuery.data?.report && (
        <div className="col" style={{ gap: 14 }}>
          {(() => {
            const r = pipeQuery.data.report;
            return (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12 }}>
                  <KpiCard
                    label="Total Leads"
                    onOpen={openFigure('leads', 'Total Leads')}
                    value={String(r.totals.totalLeads)}
                    hint={`Won: ${r.totals.wonLeads} · Converted: ${r.totals.convertedLeads}`}
                  />
                  <KpiCard label="Conversion Rate" onOpen={openFigure('conversion', 'Conversion Rate')} value={`${r.totals.conversionRatePct}%`} />
                  <KpiCard
                    label="Pipeline Value"
                    onOpen={openFigure('pipeline', 'Pipeline Value')}
                    value={formatMoney(r.totals.totalPipelineValueMinor, r.currency)}
                    hint={<>Weighted {figure('Weighted pipeline value', formatMoney(r.totals.weightedPipelineValueMinor, r.currency), 'weighted')}</>}
                  />
                  <KpiCard
                    label="Proposals sent"
                    value={String(r.totals.proposalsSent)}
                    onOpen={openFigure('proposals', 'Proposals sent')}
                    hint={<>Accepted {figure('Accepted proposals', String(r.totals.proposalsAccepted), 'proposals', 'accepted')}</>}
                  />
                  <KpiCard
                    label="Estimates sent"
                    value={String(r.totals.estimatesSent)}
                    onOpen={openFigure('estimates', 'Estimates sent')}
                    hint={<>Accepted {figure('Accepted estimates', String(r.totals.estimatesAccepted), 'estimates', 'accepted')}</>}
                  />
                </div>
                <div className="grid2" style={{ gap: 14, alignItems: 'start' }}>
                  <div className="panel" style={{ overflowX: 'auto' }}>
                    <div className="panel-h">
                      <h2>Pipeline by Stage</h2>
                    </div>
                    <table className="perm-t">
                      <thead>
                        <tr>
                          <th style={{ textAlign: 'left', paddingLeft: 14 }}>Stage</th>
                          <th style={{ textAlign: 'right' }}>Leads</th>
                          <th style={{ textAlign: 'right' }}>Value</th>
                          <th style={{ textAlign: 'right', paddingRight: 14 }}>Weighted</th>
                        </tr>
                      </thead>
                      <tbody>
                        {r.byStage.map(s => (
                          <tr key={s.stageId}>
                            <td style={{ paddingLeft: 14, fontWeight: 500 }}>
                              {s.stageName} ({s.probability}%)
                            </td>
                            <td style={{ textAlign: 'right' }}>{figure(`Leads in ${s.stageName}`, String(s.leadCount), 'leads', `stage:${s.stageId}`)}</td>
                            <td style={{ textAlign: 'right' }}>
                              {figure(`Value in ${s.stageName}`, formatMoney(s.valueMinor, r.currency), 'pipeline', `stage:${s.stageId}`)}
                            </td>
                            <td style={{ textAlign: 'right', paddingRight: 14, fontWeight: 600 }}>
                              {figure(`Weighted value in ${s.stageName}`, formatMoney(s.weightedValueMinor, r.currency), 'weighted', `stage:${s.stageId}`)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="panel" style={{ overflowX: 'auto' }}>
                    <div className="panel-h">
                      <h2>Conversion by Lead Source</h2>
                    </div>
                    <table className="perm-t">
                      <thead>
                        <tr>
                          <th style={{ textAlign: 'left', paddingLeft: 14 }}>Source</th>
                          <th style={{ textAlign: 'right' }}>Leads</th>
                          <th style={{ textAlign: 'right' }}>Conv %</th>
                          <th style={{ textAlign: 'right', paddingRight: 14 }}>Value</th>
                        </tr>
                      </thead>
                      <tbody>
                        {r.bySource.map(s => (
                          <tr key={s.sourceName}>
                            <td style={{ paddingLeft: 14, fontWeight: 500 }}>{s.sourceName}</td>
                            <td style={{ textAlign: 'right' }}>
                              {figure(`Leads from ${s.sourceName}`, String(s.leadCount), 'leads', `source:${s.sourceName}`)}
                            </td>
                            <td style={{ textAlign: 'right' }}>
                              {figure(`Conversion for ${s.sourceName}`, `${s.conversionRatePct}%`, 'conversion', `source:${s.sourceName}`)}
                            </td>
                            <td style={{ textAlign: 'right', paddingRight: 14 }}>
                              {figure(`Value from ${s.sourceName}`, formatMoney(s.valueMinor, r.currency), 'pipeline', `source:${s.sourceName}`)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            );
          })()}
        </div>
      )}

      {tab !== 'assistant' && selectedTab === tab && ledgerSelection && (
        <ReportLedgerModal
          report={tab}
          filters={qs}
          selection={ledgerSelection}
          onClose={() => setLedgerSelection(null)}
          canReadInvoices={can('invoices:read')}
        />
      )}
      <DocumentPreviewModal
        open={selectedTab === tab && previewOpen}
        title={`Report Preview — ${tab.replaceAll('-', ' ').toUpperCase()}`}
        subtitle={tab === 'ar-aging' ? `As of ${asOfDate}` : `${from} to ${to}`}
        htmlUrl={htmlHref}
        pdfUrl={pdfHref}
        pdfFilename={`report-${tab}.pdf`}
        onClose={() => setPreviewOpen(false)}
      />
    </div>
  );
}

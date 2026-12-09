import { useQuery } from '@tanstack/react-query';
import { BarChart3, Clock, Download, Eye, FileDown, FolderKanban, Percent, Receipt, TrendingUp, Wallet } from 'lucide-react';
import { useState } from 'react';
import {
  formatMoney,
  type ArAgingReportDto,
  type IncomeVsExpensesReportDto,
  type ProjectProfitabilityReportDto,
  type RevenueMrrReportDto,
  type SalesPipelineReportDto,
  type TaxSummaryReportDto,
  type TimesheetUtilizationReportDto,
} from '@crm-studio/shared';
import { DocumentPreviewModal } from '../../components/DocumentPreviewModal.js';
import { apiFetch } from '../../lib/api.js';

type ReportTab = 'revenue-mrr' | 'ar-aging' | 'tax-summary' | 'income-expenses' | 'project-profitability' | 'timesheet-utilization' | 'sales-pipeline';

function KpiCard({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="panel" style={{ padding: 14 }}>
      <div className="faint" style={{ fontSize: 11.5, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
        {label}
      </div>
      <div style={{ fontSize: 21, fontWeight: 700, marginTop: 4, fontVariantNumeric: 'tabular-nums' }}>{value}</div>
      {hint && (
        <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
          {hint}
        </div>
      )}
    </div>
  );
}

export function ReportsPage() {
  const today = new Date().toISOString().slice(0, 10);
  const yearStart = `${today.slice(0, 4)}-01-01`;

  const [tab, setTab] = useState<ReportTab>('revenue-mrr');
  const [from, setFrom] = useState(yearStart);
  const [to, setTo] = useState(today);
  const [asOfDate, setAsOfDate] = useState(today);
  const [previewOpen, setPreviewOpen] = useState(false);

  const qs = tab === 'ar-aging' ? `asOfDate=${encodeURIComponent(asOfDate)}` : `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;

  const revQuery = useQuery({
    queryKey: ['reports', 'revenue-mrr', from, to],
    queryFn: () => apiFetch<{ report: RevenueMrrReportDto }>(`/api/v1/reports/revenue-mrr?from=${from}&to=${to}`),
    enabled: tab === 'revenue-mrr',
  });
  const arQuery = useQuery({
    queryKey: ['reports', 'ar-aging', asOfDate],
    queryFn: () => apiFetch<{ report: ArAgingReportDto }>(`/api/v1/reports/ar-aging?asOfDate=${asOfDate}`),
    enabled: tab === 'ar-aging',
  });
  const taxQuery = useQuery({
    queryKey: ['reports', 'tax-summary', from, to],
    queryFn: () => apiFetch<{ report: TaxSummaryReportDto }>(`/api/v1/reports/tax-summary?from=${from}&to=${to}`),
    enabled: tab === 'tax-summary',
  });
  const pnlQuery = useQuery({
    queryKey: ['reports', 'income-expenses', from, to],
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

  return (
    <div className="page">
      <div className="ph">
        <div>
          <h1>Reports &amp; Analytics</h1>
          <p>Live ledger-reconciled Financial, CRM, and Productivity dashboards with CSV &amp; PDF exports.</p>
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {tab === 'ar-aging' ? (
            <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
              <span className="muted">As of</span>
              <input type="date" className="input" style={{ width: 145 }} value={asOfDate} onChange={e => setAsOfDate(e.target.value)} />
            </label>
          ) : (
            <>
              <input type="date" className="input" style={{ width: 142 }} value={from} onChange={e => setFrom(e.target.value)} />
              <span className="muted">to</span>
              <input type="date" className="input" style={{ width: 142 }} value={to} onChange={e => setTo(e.target.value)} />
            </>
          )}
          <a href={csvHref} className="btn btn-secondary btn-sm" download>
            <Download size={13} /> Export CSV
          </a>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setPreviewOpen(true)}>
            <Eye size={13} /> Preview PDF
          </button>
          <a href={pdfHref} target="_blank" rel="noreferrer" className="btn btn-primary btn-sm">
            <FileDown size={13} /> Export PDF
          </a>
        </div>
      </div>

      <div className="tabs" style={{ marginBottom: 16 }}>
        {(
          [
            ['revenue-mrr', 'Revenue & MRR', BarChart3],
            ['ar-aging', 'AR Aging', Receipt],
            ['tax-summary', 'Tax Summary', Percent],
            ['income-expenses', 'Income vs Expenses', Wallet],
            ['project-profitability', 'Project Profitability', FolderKanban],
            ['timesheet-utilization', 'Timesheet Utilization', Clock],
            ['sales-pipeline', 'Sales Pipeline', TrendingUp],
          ] as const
        ).map(([k, label, Icon]) => (
          <button key={k} type="button" className={`tab ${tab === k ? 'on' : ''}`} onClick={() => setTab(k)}>
            <Icon size={14} /> {label}
          </button>
        ))}
      </div>

      {tab === 'revenue-mrr' && revQuery.data?.report && (
        <div className="col" style={{ gap: 14 }}>
          {(() => {
            const r = revQuery.data.report;
            const maxVal = Math.max(1, ...r.monthlySeries.map(m => Math.max(m.invoicedMinor, m.netCollectedMinor)));
            return (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12 }}>
                  <KpiCard
                    label="Net Collected"
                    value={formatMoney(r.totals.netCollectedMinor, r.currency)}
                    hint={`Refunds: ${formatMoney(r.totals.refundedMinor, r.currency)}`}
                  />
                  <KpiCard
                    label="Total Invoiced"
                    value={formatMoney(r.totals.invoicedMinor, r.currency)}
                    hint={`${r.totals.invoicesIssuedCount} issued invoices`}
                  />
                  <KpiCard
                    label="Active MRR"
                    value={formatMoney(r.totals.mrrMinor, r.currency)}
                    hint={`${r.totals.activeRecurringCount} recurring schedules`}
                  />
                  <KpiCard label="Projected ARR" value={formatMoney(r.totals.arrMinor, r.currency)} hint="Annualized recurring run-rate" />
                </div>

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
                            <span className="muted">Invoiced: {formatMoney(m.invoicedMinor, r.currency)}</span>
                            <span style={{ marginLeft: 12, fontWeight: 600 }}>Collected: {formatMoney(m.netCollectedMinor, r.currency)}</span>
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
                          <td style={{ textAlign: 'right', paddingRight: 14, fontWeight: 600 }}>{formatMoney(rec.mrrMinor, rec.currency)}</td>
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
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>
                  <KpiCard label="Total Open AR" value={formatMoney(r.totals.totalOutstandingMinor, r.currency)} />
                  <KpiCard label="Current" value={formatMoney(r.totals.currentMinor, r.currency)} />
                  <KpiCard label="1–30 Days" value={formatMoney(r.totals.days1To30Minor, r.currency)} />
                  <KpiCard label="31–60 Days" value={formatMoney(r.totals.days31To60Minor, r.currency)} />
                  <KpiCard label="61–90 Days" value={formatMoney(r.totals.days61To90Minor, r.currency)} />
                  <KpiCard label="90+ Days" value={formatMoney(r.totals.days90PlusMinor, r.currency)} />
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
                          <td style={{ textAlign: 'right' }}>{formatMoney(c.currentMinor, r.currency)}</td>
                          <td style={{ textAlign: 'right' }}>{formatMoney(c.days1To30Minor, r.currency)}</td>
                          <td style={{ textAlign: 'right' }}>{formatMoney(c.days31To60Minor, r.currency)}</td>
                          <td style={{ textAlign: 'right' }}>{formatMoney(c.days61To90Minor, r.currency)}</td>
                          <td style={{ textAlign: 'right' }}>{formatMoney(c.days90PlusMinor, r.currency)}</td>
                          <td style={{ textAlign: 'right', paddingRight: 14, fontWeight: 600 }}>{formatMoney(c.totalOutstandingMinor, r.currency)}</td>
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
                  <KpiCard label="Taxable Sales" value={formatMoney(r.totals.taxableSalesMinor, r.currency)} hint={`${r.totals.invoiceCount} invoices`} />
                  <KpiCard label="Standard / VAT Tax" value={formatMoney(r.totals.standardTaxMinor, r.currency)} />
                  <KpiCard label="Withholding Tax (WHT)" value={formatMoney(r.totals.withholdingTaxMinor, r.currency)} />
                  <KpiCard label="Net Tax Liability" value={formatMoney(r.totals.netTaxMinor, r.currency)} />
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
                          <td style={{ textAlign: 'right' }}>{formatMoney(t.taxableMinor, r.currency)}</td>
                          <td style={{ textAlign: 'right', paddingRight: 14, fontWeight: 600 }}>{formatMoney(t.taxAmountMinor, r.currency)}</td>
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
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12 }}>
                  <KpiCard label="Collected Income" value={formatMoney(r.totals.incomeMinor, r.currency)} />
                  <KpiCard
                    label="Total Expenses"
                    value={formatMoney(r.totals.expensesMinor, r.currency)}
                    hint={`Billable: ${formatMoney(r.totals.billableExpensesMinor, r.currency)}`}
                  />
                  <KpiCard label="Net Profit (P&L)" value={formatMoney(r.totals.netProfitMinor, r.currency)} />
                  <KpiCard label="Profit Margin" value={`${r.totals.profitMarginPct}%`} />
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
                            <td style={{ textAlign: 'right' }}>{formatMoney(m.incomeMinor, r.currency)}</td>
                            <td style={{ textAlign: 'right' }}>{formatMoney(m.expensesMinor, r.currency)}</td>
                            <td style={{ textAlign: 'right', paddingRight: 14, fontWeight: 600 }}>{formatMoney(m.netProfitMinor, r.currency)}</td>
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
                            <td style={{ textAlign: 'right', paddingRight: 14, fontWeight: 600 }}>{formatMoney(c.totalMinor, r.currency)}</td>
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
                  <KpiCard label="Project Invoiced" value={formatMoney(r.totals.invoicedMinor, r.currency)} />
                  <KpiCard label="Collected" value={formatMoney(r.totals.collectedMinor, r.currency)} />
                  <KpiCard label="Project Expenses" value={formatMoney(r.totals.expensesMinor, r.currency)} />
                  <KpiCard
                    label="Total Logged Hours"
                    value={`${r.totals.totalHours}h`}
                    hint={`Labor value: ${formatMoney(r.totals.laborValueMinor, r.currency)}`}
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
                          <td style={{ textAlign: 'right' }}>{formatMoney(p.invoicedMinor, r.currency)}</td>
                          <td style={{ textAlign: 'right' }}>{formatMoney(p.collectedMinor, r.currency)}</td>
                          <td style={{ textAlign: 'right' }}>{p.billableHours}h</td>
                          <td style={{ textAlign: 'right' }}>{formatMoney(p.expensesMinor, r.currency)}</td>
                          <td style={{ textAlign: 'right', fontWeight: 600 }}>{formatMoney(p.netProfitMinor, r.currency)}</td>
                          <td style={{ textAlign: 'right', paddingRight: 14 }}>{p.marginPct}%</td>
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
                  <KpiCard label="Total Hours" value={`${r.totals.totalHours}h`} />
                  <KpiCard label="Billable Hours" value={`${r.totals.billableHours}h`} hint={`Unbilled: ${r.totals.unbilledHours}h`} />
                  <KpiCard label="Team Utilization" value={`${r.totals.utilizationPct}%`} />
                  <KpiCard label="Billable Value" value={formatMoney(r.totals.billableValueMinor, r.currency)} />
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
                          <td style={{ textAlign: 'right' }}>{m.totalHours}h</td>
                          <td style={{ textAlign: 'right' }}>{m.billableHours}h</td>
                          <td style={{ textAlign: 'right' }}>{m.nonBillableHours}h</td>
                          <td style={{ textAlign: 'right', fontWeight: 600 }}>{m.utilizationPct}%</td>
                          <td style={{ textAlign: 'right', paddingRight: 14 }}>{formatMoney(m.billableValueMinor, r.currency)}</td>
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
                  <KpiCard label="Total Leads" value={String(r.totals.totalLeads)} hint={`Won: ${r.totals.wonLeads} · Converted: ${r.totals.convertedLeads}`} />
                  <KpiCard label="Conversion Rate" value={`${r.totals.conversionRatePct}%`} />
                  <KpiCard
                    label="Pipeline Value"
                    value={formatMoney(r.totals.totalPipelineValueMinor, r.currency)}
                    hint={`Weighted: ${formatMoney(r.totals.weightedPipelineValueMinor, r.currency)}`}
                  />
                  <KpiCard
                    label="Proposals & Estimates"
                    value={`${r.totals.proposalsAccepted}/${r.totals.proposalsSent} · ${r.totals.estimatesAccepted}/${r.totals.estimatesSent}`}
                    hint="Accepted / Sent"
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
                            <td style={{ textAlign: 'right' }}>{s.leadCount}</td>
                            <td style={{ textAlign: 'right' }}>{formatMoney(s.valueMinor, r.currency)}</td>
                            <td style={{ textAlign: 'right', paddingRight: 14, fontWeight: 600 }}>{formatMoney(s.weightedValueMinor, r.currency)}</td>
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
                            <td style={{ textAlign: 'right' }}>{s.leadCount}</td>
                            <td style={{ textAlign: 'right' }}>{s.conversionRatePct}%</td>
                            <td style={{ textAlign: 'right', paddingRight: 14 }}>{formatMoney(s.valueMinor, r.currency)}</td>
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

      <DocumentPreviewModal
        open={previewOpen}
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

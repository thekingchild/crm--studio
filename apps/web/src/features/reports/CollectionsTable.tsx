import type { ReactNode } from 'react';
import { formatMoney, type CollectionsReportDto } from '@crm-studio/shared';

export function CollectionsTable({
  report,
  figure,
}: {
  report: CollectionsReportDto;
  figure: (label: string, value: string, metric: string, group: string) => ReactNode;
}) {
  return (
    <section className="panel" style={{ overflowX: 'auto' }}>
      <div className="panel-h">
        <h2>Collections by day 30</h2>
      </div>
      <div className="col" style={{ padding: 16, gap: 10 }}>
        <span>Compare invoices by issue date. Each invoice has until the end of day 30 to be paid. Amounts are in the invoice currency.</span>
        {report.comparableDays < report.requestedDays && (
          <strong role="status" style={{ color: 'var(--amber)' }}>
            Incomplete period · {report.comparableDays} of {report.requestedDays} issue dates have a full 30 days of follow-up through {report.observedThrough}{' '}
            UTC.
            {report.comparableDays ? ' Both periods use the same number of days.' : ' Choose earlier dates to compare collections.'}
          </strong>
        )}
        {report.comparableDays > 0 && !report.rows.length && <span className="muted">No issued invoices in either period.</span>}
      </div>
      {report.rows.length > 0 && (
        <table className="perm-t" style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }} aria-label="Collections by issue period and currency">
          <thead>
            <tr>
              <th>Issue dates</th>
              <th>Currency</th>
              <th>Invoices</th>
              <th>Billed</th>
              <th>Net collected</th>
              <th>Open at day 30</th>
              <th>Paid in full</th>
              <th>Avg. days to pay</th>
              <th>Excluded</th>
            </tr>
          </thead>
          <tbody>
            {report.rows.map(row => {
              const range = report[row.period]!;
              const group = `${row.period}:${row.currency}`;
              const link = (label: string, value: string, metric: string) => figure(`${label} · ${row.period} ${row.currency}`, value, metric, group);
              return (
                <tr key={group}>
                  <td>
                    <strong>{row.period === 'current' ? 'Selected' : 'Previous'}</strong>
                    <div className="muted">
                      {range.from} to {range.to}
                    </div>
                  </td>
                  <td>{row.currency}</td>
                  <td>{row.invoiceCount}</td>
                  <td>{link('Billed', formatMoney(row.invoicedMinor, row.currency), 'invoiced')}</td>
                  <td>{link('Net collected', formatMoney(row.collectedMinor, row.currency), 'collected')}</td>
                  <td>{link('Open at day 30', formatMoney(row.outstandingMinor, row.currency), 'outstanding')}</td>
                  <td>{row.settledCount}</td>
                  <td>{row.averageDays === null ? 'N/A' : link('Average days to pay', String(row.averageDays), 'average_days')}</td>
                  <td>{row.excludedCount ? link('Excluded invoices', String(row.excludedCount), 'excluded') : 0}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <div className="muted" style={{ padding: 16, fontSize: 12.5, lineHeight: 1.6 }}>
        Completed refunds reduce the original receipt, even after day 30. Average days counts only invoices paid in full by day 30. N/A means none qualified.
        <br />
        Drafts, voids and nonpositive invoices are omitted. Excluded invoices have credits, withholding or payments that could not be reconciled.
      </div>
    </section>
  );
}

import type { ArAgingBucketTotals, DashboardLayouts, StaffDashboardSummaryDto } from '@crm-studio/shared';
import { useLocale } from '../../components/Localization.js';
import { buildWorkspacePath } from '../../lib/router.js';
import './finance-details.css';

interface Props {
  summary: StaffDashboardSummaryDto;
  role: DashboardLayouts['role'];
  onNavigate: (route: string, params?: Record<string, string>) => void;
}

export function MissingRates({ codes }: { codes?: string[] }) {
  const { t } = useLocale();
  return codes?.length ? <p role="status">{t('Missing exchange rates. Totals exclude {codes}.', { codes: codes.join(', ') })}</p> : null;
}

function Aging({ aging, currency }: { aging: ArAgingBucketTotals; currency: string }) {
  const { t, money } = useLocale();
  return (
    <dl>
      {(
        [
          ['Not overdue', aging.currentMinor],
          ['1–30 days', aging.days1To30Minor],
          ['31–60 days', aging.days31To60Minor],
          ['61–90 days', aging.days61To90Minor],
          ['Over 90 days', aging.days90PlusMinor],
        ] as const
      ).map(([label, value]) => (
        <div key={label}>
          <dt>{t(label)}</dt>
          <dd>{money(value, currency)}</dd>
        </div>
      ))}
    </dl>
  );
}

export function FinanceDetails({ summary, role, onNavigate }: Props) {
  const { t, date, money, locale } = useLocale();
  const { finance, currency, range, indicators } = summary;
  if (!finance) return null;
  const can = (permission: string) => role.permissions.includes(permission);
  const invoices = can('invoices:read') && indicators.includes('receivables');
  const receipts = can('payments:read') && indicators.includes('collections');
  const expenses = can('expenses:read') && indicators.includes('expenses');
  if (!invoices && !receipts && !expenses) return null;
  const { settlement, forecast } = finance;
  const reports = can('reports:read') && finance.reports;
  const dates = { from: range.from, to: range.to };
  const rows = (finance.byCurrency ?? []).filter(
    row =>
      (invoices && (row.invoicedMinor || row.aging.totalOutstandingMinor || row.mrrMinor || row.churnMinor)) ||
      (receipts && row.netCollectedMinor) ||
      (expenses && row.expensesMinor),
  );
  const amount = (n: number) => money(n, currency);
  const link = (label: string, route: string, params: Record<string, string>) => (
    <a
      href={buildWorkspacePath(route, params)}
      onClick={e => {
        if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        onNavigate(route, params);
      }}
    >
      {label}
    </a>
  );
  return (
    <div className="finance-details">
      <MissingRates codes={rows.filter(row => row.missingRate).map(row => row.currency)} />
      <h3>
        {t('Actuals')} · {currency} · {date(range.from)} – {date(range.to)}
      </h3>
      <dl>
        {invoices && (
          <div>
            <dt>{t('Invoiced revenue')}</dt>
            <dd>{amount(finance.invoicedMinor)}</dd>
          </div>
        )}
        {receipts && (
          <div>
            <dt>{t('Net receipts')}</dt>
            <dd>{amount(finance.netCollectedMinor)}</dd>
          </div>
        )}
        {expenses && (
          <div>
            <dt>{t('Expenses')}</dt>
            <dd>{amount(finance.expensesMinor)}</dd>
          </div>
        )}
        {invoices && settlement && (
          <div>
            <dt>{t('Issued invoices now settled')}</dt>
            <dd>
              {settlement.issued
                ? t('{settled} of {issued} ({rate})', {
                    settled: settlement.settled.toLocaleString(locale),
                    issued: settlement.issued.toLocaleString(locale),
                    rate: (settlement.settled / settlement.issued).toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 }),
                  })
                : t('No eligible invoices')}
            </dd>
          </div>
        )}
      </dl>
      {receipts && <p>{t('Receipts use payment dates, include older invoices and deduct refunds. Credits are not cash.')}</p>}
      {invoices && settlement && (
        <p>
          {t(
            'Settlement counts positive invoices issued in these dates with no balance today, including applied credits. Drafts and voids are excluded. Refunds can reopen a balance.',
          )}
        </p>
      )}
      {reports && (
        <div className="finance-links">
          {invoices && receipts && link(t('Revenue and recurring income'), 'reports', { tab: 'revenue-mrr', ...dates })}
          {receipts && expenses && link(t('Income and expenses'), 'reports', { tab: 'income-expenses', ...dates })}
        </div>
      )}
      {invoices && finance.aging && (
        <details>
          <summary>
            {t('Receivables by age')} · {date(summary.today)} · {amount(finance.aging.totalOutstandingMinor)}
          </summary>
          <Aging aging={finance.aging} currency={currency} />
          {reports && link(t('Open aging report'), 'reports', { tab: 'ar-aging', asOfDate: summary.today })}
        </details>
      )}
      {invoices && finance.mrrAsOf && (
        <details>
          <summary>
            {t('Monthly recurring revenue')} · {date(finance.mrrAsOf)} · {amount(finance.mrrMinor)}
          </summary>
          <p>
            {t(
              'Monthly revenue includes active schedules and subscriptions. Churn is monthly subscription revenue lost in the selected period, excluding pauses and holds.',
            )}
          </p>
          {finance.churnUnavailable ? (
            <p role="status">{t('Churn unavailable.')}</p>
          ) : (
            <dl>
              {(rows.length ? rows : [{ currency, churnMinor: 0 }]).map(row => (
                <div key={row.currency}>
                  <dt>
                    {t('Churn')} · {row.currency}
                  </dt>
                  <dd>{money(row.churnMinor, row.currency)}</dd>
                </div>
              ))}
            </dl>
          )}
        </details>
      )}
      {rows.some(row => row.currency !== currency) && (
        <details>
          <summary>{t('Original currencies')}</summary>
          {rows.map(row => (
            <div key={row.currency}>
              <h4>
                {row.currency} {row.missingRate && t('· Missing rate')}
              </h4>
              <dl>
                {invoices && (
                  <div>
                    <dt>{t('Invoiced revenue')}</dt>
                    <dd>{money(row.invoicedMinor, row.currency)}</dd>
                  </div>
                )}
                {receipts && (
                  <div>
                    <dt>{t('Net receipts')}</dt>
                    <dd>{money(row.netCollectedMinor, row.currency)}</dd>
                  </div>
                )}
                {expenses && (
                  <div>
                    <dt>{t('Expenses')}</dt>
                    <dd>{money(row.expensesMinor, row.currency)}</dd>
                  </div>
                )}
                {invoices && (
                  <div>
                    <dt>{t('Monthly recurring revenue')}</dt>
                    <dd>{money(row.mrrMinor, row.currency)}</dd>
                  </div>
                )}
              </dl>
              {invoices && row.aging.totalOutstandingMinor > 0 && <Aging aging={row.aging} currency={row.currency} />}
            </div>
          ))}
        </details>
      )}
      {invoices && expenses && can('accounting:read') && forecast !== undefined && (
        <section>
          <h3>{t('Projected closing cash')}</h3>
          {forecast ? (
            <>
              <p>
                {t('Opening ledger balance on {day} · {opening}. Only {currency} flows, 100% collection, no delay and approved bills with due dates.', {
                  day: date(forecast.asOf),
                  opening: money(forecast.openingMinor, forecast.currency),
                  currency: forecast.currency,
                })}
              </p>
              {!!(forecast.pending || forecast.unscheduledBills) && (
                <p role="status">
                  {t('Pending postings · {pending}. Bills without dates excluded · {bills}.', {
                    pending: forecast.pending,
                    bills: forecast.unscheduledBills,
                  })}
                </p>
              )}
              <dl>
                {forecast.horizons.map(h => (
                  <div key={h.days}>
                    <dt>
                      {link(t('{days} days through {date}', { days: h.days, date: date(h.through) }), 'accounting', { tab: 'forecast', days: String(h.days) })}
                    </dt>
                    <dd>{money(h.closingMinor, forecast.currency)}</dd>
                  </div>
                ))}
              </dl>
            </>
          ) : (
            <p role="status">{link(t('Cash forecast unavailable. Review assumptions.'), 'accounting', { tab: 'forecast' })}</p>
          )}
        </section>
      )}
    </div>
  );
}

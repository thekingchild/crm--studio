import type { DashboardIndicator, StaffDashboardSummaryDto } from '@crm-studio/shared';
import { useLocale } from '../../components/Localization.js';
import './figure-comparison.css';

function comparable(key: DashboardIndicator) {
  return key === 'collections' || key === 'expenses' || key === 'profit' || key === 'campaigns';
}

export function ComparisonPeriod({ range, visible }: { range: StaffDashboardSummaryDto['range']; visible: DashboardIndicator[] }) {
  const { date, t } = useLocale();
  const window = range.comparison;
  if (!window || !visible.length) return null;
  const { previous, status } = window;
  const dates = (period: { from: string; to: string }) => date(period.from) + ' – ' + date(period.to);
  const hasFlows = visible.some(comparable);
  return (
    <div className="figure-period">
      {range.key !== 'all' && <span>{dates(range)}</span>}
      {hasFlows &&
        (previous ? (
          <span>{t('compared with {period}', { period: dates(previous) })}</span>
        ) : (
          <span>{t(status === 'future' ? 'Future dates included. Comparison unavailable.' : 'No previous period.')}</span>
        ))}
      {hasFlows && previous && status === 'today' && <span>{t('Today is incomplete.')}</span>}
      {visible.some(key => !comparable(key)) && <span>{t('Balances and statuses are current. No historical snapshots.')}</span>}
    </div>
  );
}

export function FigureComparison({ summary, indicator, current }: { summary: StaffDashboardSummaryDto; indicator: DashboardIndicator; current?: number }) {
  const { date, t, money, locale } = useLocale();
  if (!comparable(indicator) || current == null || !Number.isSafeInteger(current) || !summary.range.comparison?.previous) return null;
  const item = indicator === 'campaigns' ? summary.campaigns?.comparison : summary.finance?.comparisons?.[indicator];
  const format = (value: number) => (indicator === 'campaigns' ? value.toLocaleString(locale) : money(value, summary.currency));
  const previous = item?.previous;
  const trend = item?.trend ?? [];
  const delta = previous != null ? current - previous : null;
  const valid = previous != null && delta != null && Number.isSafeInteger(delta);
  const percent =
    valid && previous !== 0
      ? (delta / Math.abs(previous)).toLocaleString(locale, { style: 'percent', signDisplay: 'exceptZero', maximumSignificantDigits: 3 })
      : null;
  const low = Math.min(0, ...trend.map(point => point.value));
  const high = Math.max(0, ...trend.map(point => point.value));
  const y = (value: number) => (high === low ? 12 : 22 - (20 * (value - low)) / (high - low));
  const points = [`2,${y(0)}`, ...trend.map((point, i) => `${2 + (60 * (i + 1)) / trend.length},${y(point.value)}`)].join(' ');
  return (
    <div className="figure-comparison">
      {!!trend.length && (
        <svg
          viewBox="0 0 64 24"
          width="64"
          height="24"
          role="img"
          aria-label={t('Cumulative totals through each date') + ' · ' + trend.map(point => date(point.through) + ' ' + format(point.value)).join(', ')}
        >
          <path d={`M2 ${y(0)}h60`} stroke="currentColor" strokeDasharray="2 2" opacity=".5" />
          <polyline points={points} fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
        </svg>
      )}
      {valid ? (
        <>
          <strong>
            {delta > 0 ? '+' : ''}
            {format(delta)} · {percent ?? t('No percentage from zero')}
          </strong>
          <span>
            {t('Previous {value}', { value: format(previous) })} ·{' '}
            {t(indicator === 'expenses' ? 'Lower costs are favourable' : indicator === 'campaigns' ? 'Volume only' : 'Higher is favourable')}
          </span>
          {previous < 0 && <span>{t('Change relative to the size of the loss.')}</span>}
        </>
      ) : (
        <span>
          {t(
            item?.reason === 'exchange' ? 'Comparison needs exchange rates.' : item?.reason === 'history' ? 'No previous history.' : 'Comparison unavailable.',
          )}
        </span>
      )}
    </div>
  );
}

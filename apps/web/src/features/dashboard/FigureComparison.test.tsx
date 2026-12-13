import type { AuthUserSummary, DashboardComparison, DashboardIndicator, StaffDashboardSummaryDto } from '@crm-studio/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { StaffLocalization } from '../../components/Localization.js';
import { ComparisonPeriod, FigureComparison } from './FigureComparison.js';

const range: StaffDashboardSummaryDto['range'] = {
  key: 'mtd',
  label: 'Month to date',
  from: '2024-03-01',
  to: '2024-03-31',
  comparison: { status: 'today', previous: { from: '2024-02-01', to: '2024-02-29' } },
};

function render(indicator: DashboardIndicator, previous: number | null, current: number, reason?: DashboardComparison['reason']) {
  const summary = {
    range,
    currency: 'NGN',
    finance: { comparisons: { [indicator]: { previous, reason, trend: [{ through: '2024-03-31', value: current }] } } },
  } as StaffDashboardSummaryDto;
  return renderToStaticMarkup(<FigureComparison indicator={indicator} current={current} summary={summary} />);
}

it('shows the cumulative trend, absolute change and direction with a negative baseline', () => {
  const html = render('profit', -1250, 2500);
  expect(html).toContain('Cumulative totals through each date · Mar 31, 2024 ₦25.00');
  expect(html).toContain('+₦37.50 · +300%');
  expect(html).toContain('Previous -₦12.50');
  expect(html).toContain('Higher is favourable');
  expect(html).toContain('size of the loss');
  expect(render('expenses', 1000, 600)).toContain('Lower costs are favourable');
  expect(render('collections', 800, 800)).toContain('₦0.00 · 0%');
});

it('does not infer percentage growth from a zero baseline, unavailable history, missing FX or a current balance', () => {
  const zero = render('collections', 0, 500);
  expect(zero).toContain('+₦5.00 · No percentage from zero');
  const history = render('collections', null, 0, 'history');
  expect(history).toContain('No previous history.');
  const rates = render('expenses', null, 0, 'exchange');
  expect(rates).toContain('Comparison needs exchange rates.');
  expect(zero + history + rates).not.toContain('%');
  expect(render('receivables', 50, 100)).toBe('');
});

it('presents exact localized periods, incomplete days and snapshot labels', () => {
  const user = { timezone: 'Africa/Lagos', prefs: { locale: 'fr-FR', dateFormat: 'DD/MM/YYYY' } } as AuthUserSummary;
  const html = renderToStaticMarkup(
    <StaffLocalization user={user}>
      <ComparisonPeriod range={range} visible={['profit', 'customers']} />
    </StaffLocalization>,
  );
  expect(html).toContain('01/03/2024 – 31/03/2024');
  expect(html).toContain('01/02/2024 – 29/02/2024');
  expect(html).toContain('La journée en cours est incomplète.');
  expect(html).toContain('Aucun historique disponible.');
  expect(renderToStaticMarkup(<ComparisonPeriod range={range} visible={['customers']} />)).not.toContain('compared with');
});

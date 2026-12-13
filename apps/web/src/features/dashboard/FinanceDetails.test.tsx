import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { AuthUserSummary, StaffDashboardSummaryDto } from '@crm-studio/shared';
import { StaffLocalization } from '../../components/Localization.js';
import { FinanceDetails } from './FinanceDetails.js';

const roles = ['payments:read', 'invoices:read', 'expenses:read', 'accounting:read', 'reports:read'];
const aging = { currentMinor: 450, days1To30Minor: 0, days31To60Minor: 0, days61To90Minor: 0, days90PlusMinor: 0, totalOutstandingMinor: 450 };
function render(locale = 'en-US', permissions = roles, reports = true) {
  const summary = {
    currency: 'NGN',
    range: { from: '2026-02-01', to: '2026-02-28' },
    today: '2026-03-01',
    indicators: ['collections', 'receivables', 'expenses'],
    finance: {
      reports,
      settlement: { settled: 2, issued: 3 },
      invoicedMinor: 2000,
      netCollectedMinor: 3000,
      expensesMinor: 1000,
      mrrAsOf: '2026-03-01',
      mrrMinor: 0,
      aging,
      byCurrency: [{ currency: 'XOF', missingRate: true, invoicedMinor: 450, aging, netCollectedMinor: 0, mrrMinor: 0, churnMinor: 100, expensesMinor: 0 }],
      forecast: {
        currency: 'NGN',
        openingMinor: 1000,
        pending: 0,
        unscheduledBills: 0,
        asOf: '2026-03-01',
        horizons: [{ days: 60, through: '2026-04-29', closingMinor: 10000 }],
      },
    },
  } as StaffDashboardSummaryDto;
  return renderToStaticMarkup(
    <StaffLocalization user={{ prefs: { locale, dateFormat: 'DD/MM/YYYY' } } as AuthUserSummary}>
      <FinanceDetails summary={summary} role={{ id: 'staff', name: 'Staff', permissions }} onNavigate={() => {}} />
    </StaffLocalization>,
  );
}

it('carries dates into reports and the horizon to accounting in either language', () => {
  for (const html of [render(), render('fr-FR')]) {
    expect(html).toContain('href="/reports?tab=revenue-mrr&amp;from=2026-02-01&amp;to=2026-02-28"');
    expect(html).toContain('href="/reports?tab=ar-aging&amp;asOfDate=2026-03-01"');
    expect(html).toContain('href="/accounting?tab=forecast&amp;days=60"');
    expect(html).toContain('29/04/2026');
  }
  expect(render()).toContain('2 of 3 (66.7%)');
  const french = render('fr-FR');
  expect(french).toContain('2 sur 3 (66,7');
  expect(french).toContain('450 CFA');
  expect(french).toContain('Taux de change manquants');
  expect(french).not.toMatch(/Churn|Actuals|Only NGN|Missing/);
});

it('hides stale amounts and links when either the summary or layout loses privileges', () => {
  expect(render('en-US', ['payments:read'])).not.toMatch(/XOF|CFA|forecast|reports|aging|settled/);
  expect(render('en-US', roles, false)).not.toContain('/reports');
  expect(
    render(
      'en-US',
      roles.filter(p => p !== 'accounting:read'),
    ),
  ).not.toMatch(/forecast|closing cash/);
});

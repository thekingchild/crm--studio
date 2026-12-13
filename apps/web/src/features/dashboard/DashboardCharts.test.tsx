import { DEFAULT_ROLE_PERMISSIONS, type AuthUserSummary, type StaffDashboardSummaryDto } from '@crm-studio/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { StaffLocalization } from '../../components/Localization.js';
import { DashboardChart } from './DashboardCharts.js';

const stage = 'Paid · ' + 'Évaluation '.repeat(8);
function fixture() {
  const invoice = 123_456_789_012_345;
  return {
    range: { key: 'custom', from: '2024-02-29', to: '2024-03-01' },
    currency: 'NGN',
    indicators: ['collections', 'receivables', 'pipeline', 'profit', 'expenses', 'tasks'],
    finance: {
      netCollectedMinor: 30000,
      expensesMinor: 111,
      invoicedMinor: invoice,
      monthlyCashflow: [
        { month: '2024-02-29', collectedMinor: 30000, expensesMinor: 0, invoicedMinor: invoice },
        { month: '2024-03-01', collectedMinor: 0, expensesMinor: 111, invoicedMinor: 0 },
      ],
      invoiceStatusBreakdown: [{ status: 'overdue', label: 'Overdue', count: 2, amountMinor: invoice, color: 'red' }],
      invoiceStatusMissingRates: ['USD'],
    },
    projects: {
      completedInRange: 2,
      taskPriorityBreakdown: [{ priority: 'low', label: 'Low', color: 'blue', count: 1 }],
      taskStatusBreakdown: [{ status: 'done', label: 'Done', color: 'green', count: 2 }],
    },
    crm: {
      weightedPipelineMinor: 2_000,
      pipelineStages: [{ name: stage, id: 'a & b', valueMinor: 10_000, weightedMinor: 2_000, probability: 20, count: 5, color: 'green' }],
      conversion: [{ month: '2024-02', won: 2, lost: 1 }],
    },
  } as StaffDashboardSummaryDto;
}
function render(widget: string, summary = fixture(), permissions: string[] = DEFAULT_ROLE_PERMISSIONS.owner, french = false) {
  const user = { timezone: 'America/Chicago', prefs: { locale: french ? 'fr-FR' : 'en-US', dateFormat: 'DD/MM/YYYY' } } as AuthUserSummary;
  return renderToStaticMarkup(
    <StaffLocalization user={user}>
      <DashboardChart
        widget={widget}
        summary={summary}
        role={{ name: 'Test', id: 'id', permissions }}
        onNavigate={() => {}}
        bookmark={{ priority: true, bucket: '2024-02-29', hiddenSeries: ['expenses'] }}
      />
    </StaffLocalization>,
  );
}
it('exposes exact period values, record links and all permitted series in the table, even when a series is toggled off', () => {
  const html = render('revenue');
  const [plot, table] = html.split('<table>');
  expect(plot).toContain('aria-label="29/02/2024 · Invoiced ₦1,234,567,890,123.45');
  expect(plot).toContain('dashboard=collections&amp;bucket=2024-02-29');
  expect(plot).not.toContain('dashboard=expenses');
  expect(table).toContain('dashboard=expenses&amp;bucket=2024-03-01&amp;range=custom&amp;from=2024-02-29&amp;to=2024-03-01&amp;base=NGN');
  expect(table).toContain('₦1.11');
  expect(table).toContain('scope="row"');
});
it('uses current permissions and handles an empty or single-point series after a role change', () => {
  const data = fixture();
  data.finance!.monthlyCashflow.shift();
  const html = render('revenue', data, ['expenses:read']);
  expect(html).toContain('dashboard=expenses');
  expect(html).not.toMatch(/dashboard=(collections|invoiced)|1,234,567/);
  data.indicators = ['collections'];
  expect(render('revenue', data, ['expenses:read'])).toBe('');
  data.finance!.monthlyCashflow = [];
  expect(render('revenue', data)).toContain('No cash flow amounts in this period.');
});
it('keeps original names and links closed opportunities by UTC month independently of lead stages', () => {
  const html = render('pipeline', fixture(), undefined, true);
  expect(html).toContain(stage);
  expect(html).toContain('dashboard=pipeline&amp;stage=a+%26+b');
  expect(html).toContain('Taux de réussite des opportunités');
  expect(html).toContain('dashboard=conversion&amp;bucket=2024-02&amp;status=lost');
  expect(html).toMatch(/66,7\s%/);
  expect(html.match(/<caption>/g)).toHaveLength(2);
  const data = fixture();
  data.crm!.conversion = [];
  expect(render('pipeline', data)).toContain('No closed opportunities');
});
it('offers invoice and task table links with the same filters as the chart, and reports missing exchange rates', () => {
  const data = fixture();
  data.currency = 'XOF';
  const html = render('invoices', data, undefined, true);
  expect(html).toMatch(/123\s456\s789\s012\s345\s/);
  expect(html).toContain('USD');
  expect(html.match(/dashboard=invoices&amp;status=overdue/g)).toHaveLength(2);
  expect(html).toContain('En retard');
  expect(render('distribution').match(/dashboard=distribution&amp;priority=low/g)).toHaveLength(2);
  expect(render('pipeline', data, ['invoices:read'])).toBe('');
});

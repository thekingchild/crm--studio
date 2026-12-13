import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { AuthUserSummary, DashboardGoals } from '@crm-studio/shared';
import { StaffLocalization } from '../../components/Localization.js';
import { GoalsPanel } from './Goals.js';

const permissions = ['invoices:read', 'payments:read', 'leads:read', 'customers:read', 'projects:read', 'accounting:read', 'workspace:manage'];
function render(locale = 'en-US', grants = permissions, manage = true) {
  const data: DashboardGoals = {
    month: '2024-03',
    monthEnd: '2024-03-31',
    today: '2024-03-06',
    previous: { from: '2024-02-01', to: '2024-02-06' },
    version: null,
    currency: 'XOF',
    manage,
    rows: [
      { key: 'revenue', actual: 12000, target: 10000 },
      { key: 'collections', actual: 10000, target: 0 },
      { key: 'delivery', actual: 0, target: null },
      { key: 'conversion', actual: null, target: 8000 },
      { key: 'retention', actual: 6000, target: 8500, sample: { count: 3, total: 5 } },
      { key: 'projectIncome', actual: 5000, target: 20000 },
    ],
  };
  return renderToStaticMarkup(
    <StaffLocalization user={{ prefs: { locale, dateFormat: 'DD/MM/YYYY' } } as AuthUserSummary}>
      <GoalsPanel data={data} role={{ id: 'role', name: 'Role', permissions: grants }} refresh={async () => {}} onNavigate={() => {}} />
    </StaffLocalization>,
  );
}
it('shows overachievement, zero, missing data and point gaps with independent date and currency links', () => {
  const html = render();
  expect(html).toContain('120% of target');
  expect(html).toContain('CFA2,000 over target');
  expect(html).toContain('Zero target. No percentage.');
  expect(html).toContain('Target unset');
  expect(html).toContain('No baseline');
  expect(html).toContain('25 percentage points remaining');
  expect(html).toContain('from=2024-02-01&amp;to=2024-02-06&amp;customer=all&amp;currency=XOF');
  expect(html).toContain('to=2024-03-31&amp;dashboard=deliveries');
  expect(html).toContain('/accounting?tab=budgets&amp;month=2024-03&amp;currency=XOF');
  expect(html).not.toMatch(/NaN|Infinity/);
});
it('formats French dates and zero-decimal amounts and rechecks each source and edit grant', () => {
  const html = render('fr-FR');
  expect(html).toContain('01/03/2024 – 06/03/2024');
  expect(html).toContain('12 000 CFA');
  expect(html).toContain('25 points de pourcentage');
  expect(html).toContain('Définir l’objectif');
  expect(render('en-US', permissions, false)).not.toMatch(/Edit target|Set target/);
  const invoices = render('en-US', ['invoices:read']);
  expect(invoices).toContain('Revenue');
  expect(invoices).not.toMatch(/Edit target|Set target|retention|conversion|Posted income|Project delivery|collections/);
});

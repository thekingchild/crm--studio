import {
  collectionMeasures,
  createLocalization,
  dashboardSources,
  translate,
  widgetLabels,
  type AuthUserSummary,
  type StaffDashboardActionItem,
  type StaffDashboardSummaryDto,
} from '@crm-studio/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { StaffLocalization } from '../../components/Localization.js';
import { DueBadge, ProjectStatusBadge } from '../../components/ui.js';
import { dashboardGreeting, dashboardMonth, dashboardRole } from './dashboard-localization.js';
import { TodayPanel } from './TodayPanel.js';
import { KeyFigures } from './KeyFigures.js';

const role = { id: 'r', name: 'Owner', permissions: ['invoices:read', 'payments:read'] };
const overdue: StaffDashboardActionItem = {
  id: 'finance-overdue-invoices',
  route: 'invoices',
  severity: 'danger',
  category: 'billing',
  date: '2026-01-31',
  dateLabel: 'Due',
  title: '2 overdue invoices',
  subtitle: 'Review invoices',
  count: 2,
  scope: 'team',
  amounts: [
    { currency: 'NGN', amountMinor: 123456 },
    { currency: 'XOF', amountMinor: 12345 },
  ],
};

function render(locale: string, count = 2) {
  const summary = {
    today: '2026-02-01',
    range: { key: 'custom', from: '2026-01-31', to: '2026-02-01', label: '2026-01-31 → 2026-02-01' },
    currency: 'NGN',
    finance: { netCollectedMinor: 123456 },
    indicators: ['collections'],
    actionCenter: [{ ...overdue, count }],
    unavailable: [],
  } as unknown as StaffDashboardSummaryDto;
  const props = { summary, role, retry: () => {}, onNavigate: () => {} };
  return renderToStaticMarkup(
    <StaffLocalization user={{ prefs: { locale, dateFormat: 'DD/MM/YYYY', weekStartsOn: 'monday' }, timezone: 'Africa/Lagos' } as AuthUserSummary}>
      <TodayPanel {...props} />
      <KeyFigures {...props} />
      <DueBadge today={summary.today} dueDate="2026-01-31" />
      <ProjectStatusBadge status="atrisk" />
    </StaffLocalization>,
  );
}

it('switches labels, plurals, dates and amounts without changing monetary units or canonical source filters', () => {
  const en = render('en-US');
  const fr = render('fr-FR');
  expect(en).toContain('2 overdue invoices');
  expect(en).toContain('₦1,234.56 NGN');
  expect(en).toContain('CFA12,345 XOF');
  expect(fr).toContain('2 factures en retard');
  expect(render('fr-FR', 1)).toContain('1 facture en retard');
  expect(fr).toContain('1 234,56 ₦ NGN');
  expect(fr).toContain('12 345 CFA XOF');
  expect(fr).toContain('aria-label="Travail de l’équipe"');
  expect(fr).toContain('aria-label="Source de « Encaissements nets », Paiements"');
  expect(fr).toContain('Première échéance');
  expect(fr).toContain('Hier');
  expect(fr).toContain('À risque');
  for (const html of [en, fr]) {
    expect(html).toContain('31/01/2026 – 01/02/2026');
    expect(html).toContain('href="/invoices?dashboard=finance-overdue-invoices&amp;scope=team"');
    expect(html).toContain('href="/payments?dashboard=collections&amp;range=custom&amp;from=2026-01-31&amp;to=2026-02-01&amp;base=NGN"');
  }
  expect(render('unknown')).toEqual(en);
});

it('uses profile time at midnight and keeps civil month labels independent of the browser zone', () => {
  const instant = new Date('2026-01-31T23:30:00Z');
  const { day, t } = createLocalization({ locale: 'fr-FR', timezone: 'Africa/Lagos' });
  expect(day(instant)).toBe('2026-02-01');
  expect(t(dashboardGreeting('Africa/Lagos', instant))).toBe('Bonjour');
  expect(dashboardGreeting('America/Los_Angeles', instant)).toBe('Good afternoon');
  expect(dashboardGreeting('Invalid/Zone', instant)).toBe('Good evening');
  expect(dashboardMonth('2026-02', 'fr-FR')).toBe('févr. 2026');
  expect(dashboardMonth('2026-15', 'fr-FR')).toBe('2026-15');
});

it('translates only built-in roles and includes French titles for every widget, drill-down and custom report measure', () => {
  const { t } = createLocalization({ locale: 'fr-FR' });
  expect(dashboardRole(t, { key: 'owner', name: 'Owner' })).toBe('Propriétaire');
  expect(dashboardRole(t, { key: 'custom', name: 'Owner' })).toBe('Owner');
  expect(dashboardRole(t, { key: 'admin', name: 'Sales' })).toBe('Sales');
  expect(t('Mark {name} complete', { name: 'Today' })).toBe('Marquer « Today » comme terminée');
  const labels = [
    ...Object.values(widgetLabels),
    ...Object.values(dashboardSources).map(source => source.title),
    ...Object.values(collectionMeasures).map(m => m.label),
  ];
  for (const label of labels) expect(translate('fr-FR', label)).not.toBe(label);
});

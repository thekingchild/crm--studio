import {
  arrangeFigures,
  dashboardWidgets,
  dashboardIndicators,
  DEFAULT_ROLE_PERMISSIONS,
  layoutWidgetsSchema,
  translate,
  type AuthUserSummary,
  type DashboardFigure,
  type DashboardLayouts,
  type StaffDashboardSummaryDto,
} from '@crm-studio/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { StaffLocalization } from '../../components/Localization.js';
import { ToastProvider } from '../../components/ui.js';
import { KeyFigures } from './KeyFigures.js';
import { LayoutEditor } from './LayoutEditor.js';
import { figureLabels, starterWidgets, starters } from './figure-layout.js';

const role = { id: 'owner', name: 'Owner', permissions: DEFAULT_ROLE_PERMISSIONS.owner };
const library: DashboardLayouts = { available: dashboardWidgets, role, version: null, activeId: null, roles: [], layouts: [], template: [], reports: [] };
const preferences: DashboardFigure[] = [
  { id: 'tasks', width: 'double', placement: 'pin' },
  { id: 'receivables', width: 'single', placement: 'hide' },
  { id: 'projects', width: 'full', placement: 'pin' },
];

it('keeps legacy priorities and gives newly allowed measures a secondary placement', () => {
  const available = dashboardIndicators(() => true);
  expect(
    arrangeFigures(available)
      .filter(f => f.placement === 'pin')
      .map(f => f.id),
  ).toEqual(available.slice(0, 5));
  expect(arrangeFigures(['tasks', 'tickets'], preferences)).toEqual([preferences[0], { id: 'tickets', width: 'single', placement: 'more' }]);
  for (const key of available) expect(translate('fr-FR', figureLabels[key])).not.toEqual(figureLabels[key]);
});

it('hides excluded cards, detail totals and source links as access changes', () => {
  function render(permissions: string[], live: string[]) {
    const summary = {
      indicators: dashboardIndicators(p => live.includes(p)),
      currency: 'NGN',
      range: { label: 'Last 7 days' },
      projects: { activeProjects: 2, totalOpenTasks: 4, billableHoursInRange: 5 },
      finance: { outstandingArMinor: 4200 },
    } as StaffDashboardSummaryDto;
    return renderToStaticMarkup(
      <KeyFigures summary={summary} role={{ ...role, permissions }} preferences={preferences} onNavigate={() => {}} retry={() => {}} />,
    );
  }
  const full = ['tasks:read', 'projects:read', 'invoices:read'];
  const limited = ['tasks:read'];
  const html = render(full, full);
  expect(html).toMatch(/data-indicator="tasks" data-size="double".*data-indicator="projects" data-size="full"/);
  expect(html).not.toMatch(/receivables|₦|href="\/invoices/);
  for (const content of [render(full, limited), render(limited, full)]) {
    expect(content).not.toMatch(/billable|Active projects|₦|href="\/projects/);
    expect(content).toContain('Open tasks');
  }
});

it('filters every starter by the saved role and produces valid widgets', () => {
  expect(starters).toHaveLength(5);
  for (const starter of starters) {
    const widgets = starterWidgets(starter, library);
    expect(layoutWidgetsSchema.safeParse(widgets).success).toBe(true);
    expect(
      widgets
        .find(w => w.id === 'metrics')
        ?.figures?.filter(f => f.placement === 'pin')
        .map(f => f.id),
    ).toEqual(starter.figures);
    const filtered = starterWidgets(starter, { role: { ...role, permissions: ['tasks:read'] }, available: ['metrics', 'deadlines'] });
    expect(filtered.every(w => ['metrics', 'deadlines'].includes(w.id))).toBe(true);
    expect(arrangeFigures(['tasks'], filtered[0]?.figures).map(f => f.id)).toEqual(['tasks']);
  }
});

it('localizes the editor controls without translating report names', () => {
  const user = { timezone: 'UTC', prefs: { locale: 'fr-FR', dateFormat: 'DD/MM/YYYY', weekStartsOn: 'monday' } } as AuthUserSummary;
  const id = 'a9697190-6050-415b-96a6-ad08f1161007';
  const widgets = layoutWidgetsSchema.parse([
    { id: 'metrics', width: 'full' },
    { id: 'report:' + id, width: 'half', dates: { range: 'custom', from: '2026-01-31', to: '2026-02-01' } },
  ]);
  const html = renderToStaticMarkup(
    <StaffLocalization user={user}>
      <ToastProvider>
        <LayoutEditor
          library={{ ...library, reports: [{ id, name: 'My dashboard', revision: '1', measures: [] }] }}
          widgets={widgets}
          draft={{ widgets, dates: { range: 'mtd' }, editingNarrow: false, version: null }}
          update={() => {}}
          close={() => {}}
          reload={async () => {}}
        />
      </ToastProvider>
    </StaffLocalization>,
  );
  expect(html).toContain('Organiser les indicateurs');
  expect(html).toContain('Réorganiser « Encaissements nets »');
  expect(html).toContain('My dashboard');
  expect(html).toContain('31/01/2026');
  expect(html).toContain('01/02/2026');
  expect(html).toContain('Mon tableau de bord');
  expect(html).toContain('Alt+ArrowUp Alt+ArrowDown');
});

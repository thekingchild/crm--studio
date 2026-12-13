import { defaultWidget, type AuthUserSummary, type DashboardRangeKey } from '@crm-studio/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { StaffLocalization } from '../../components/Localization.js';
import { DashboardControls, prioritizeDeadlines } from './DashboardControls.js';

function render(narrow: boolean, permissions: string[] = [], locale = 'en-US', range: DashboardRangeKey = '30d') {
  return renderToStaticMarkup(
    <StaffLocalization user={{ prefs: { locale } } as AuthUserSummary}>
      <DashboardControls
        narrow={narrow}
        library={{
          version: null,
          activeId: null,
          layouts: [{ id: 'l', name: 'My custom layout', widgets: [] }],
          available: [],
          template: [],
          role: { id: 'staff', name: 'Staff', permissions },
          roles: [],
          reports: [],
        }}
        editing={false}
        switching={false}
        select={() => {}}
        toggleEditor={() => {}}
        range={range}
        setRange={() => {}}
        customFrom="2026-01-01"
        customTo="2026-01-31"
        onNavigate={() => {}}
        onOpenModal={() => {}}
      />
    </StaffLocalization>,
  );
}

it('exposes a period selector and collapsed, permission-aware groups on mobile', () => {
  const mobile = render(true, ['leads:read', 'leads:write', 'invoices:read']);
  expect(mobile).toContain('aria-label="Dashboard period"');
  expect(mobile).toContain('value="30d" selected=""');
  expect(mobile).toContain('aria-label="Layout options"');
  expect(mobile).toContain('aria-label="Create" hidden=""');
  expect(mobile).toContain(' Lead</button>');
  expect(mobile).not.toMatch(/ Invoice<|Dashboard date range/);
  for (const [, id] of mobile.matchAll(/aria-controls="([^"]+)"/g)) expect(mobile).toContain('id="' + id + '"');
  expect(render(true, ['tasks:read', 'invoices:write'])).not.toContain('Create');
});

it('keeps desktop period buttons and translates mobile names without translating a saved name', () => {
  const desktop = render(false);
  expect(desktop).toContain('aria-label="Dashboard date range"');
  expect(desktop).toMatch(/aria-pressed="true"[^>]*>30D</);
  expect(desktop).not.toContain('Dashboard period');
  const mobile = render(true, ['tasks:read', 'tasks:write'], 'fr-FR', 'custom');
  expect(mobile).toContain('aria-label="Période du tableau de bord"');
  expect(mobile).toContain('aria-label="Début de la période du tableau de bord"');
  expect(mobile).toContain('aria-label="Options de disposition"');
  expect(mobile).toContain('aria-label="Créer"');
  expect(mobile).toContain('My custom layout');
});

it('moves only available priority widgets up without changing the original order', () => {
  const source = [defaultWidget('support'), defaultWidget('deadlines'), defaultWidget('activity'), defaultWidget('metrics')];
  expect(prioritizeDeadlines(source).map(w => w.id)).toEqual(['metrics', 'deadlines', 'support', 'activity']);
  expect(prioritizeDeadlines([...source, defaultWidget('attention')])[0]?.id).toBe('attention');
  expect(source.map(w => w.id)).toEqual(['support', 'deadlines', 'activity', 'metrics']);
});

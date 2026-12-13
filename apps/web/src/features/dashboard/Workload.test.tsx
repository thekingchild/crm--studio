import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { AuthUserSummary, StaffDashboardSummaryDto } from '@crm-studio/shared';
import { StaffLocalization } from '../../components/Localization.js';
import { Workload } from './Workload.js';

const render = (permissions: string[], locale = 'en-US') => {
  const summary = {
    range: { from: '2026-02-28', to: '2026-02-28' },
    today: '2026-03-01',
    indicators: ['projects', 'tasks', 'customers'],
    projects: {
      totalOpenTasks: 2,
      workload: {
        through: '2026-03-15',
        billableMinutes: 20,
        nonBillableMinutes: 35,
        estimateMinutes: 0,
        missingEstimates: 1,
        openSubtasks: 0,
        risks: [{ id: 'proj', name: 'Work', reasons: ['task'] }],
        deadlines: [
          { kind: 'task', id: 'review', name: 'Review artwork', parent: 'WEB-1', targetId: 'review', date: '2026-02-28' },
          { kind: 'milestone', id: 'sign', name: 'Sign off', parent: 'Work', targetId: 'proj', date: '2026-03-02' },
        ],
        members: [
          { userId: 'one', name: 'Alice', tasks: 1, subtasks: 0, estimateMinutes: 0, missingEstimates: 0, billableMinutes: 20, nonBillableMinutes: 35 },
          { userId: null, name: null, tasks: 1, subtasks: 0, estimateMinutes: 0, missingEstimates: 1, billableMinutes: 0, nonBillableMinutes: 0 },
        ],
        meetingDay: '2026-02-28',
        meetings: [{ id: 'meet', title: 'Design call', target: 'Customer A', targetId: 'client', lead: false, at: '2026-03-01T04:00:00Z' }],
      },
    },
  } as StaffDashboardSummaryDto;
  return renderToStaticMarkup(
    <StaffLocalization user={{ prefs: { locale, dateFormat: 'DD/MM/YYYY' } } as AuthUserSummary}>
      <Workload summary={summary} onNavigate={() => {}} zone="America/New_York" role={{ id: 'staff', name: 'Staff', permissions }} />
    </StaffLocalization>,
  );
};

it('rechecks sources on role changes and links each deadline to the permitted task or milestone', () => {
  const project = render(['projects:read']);
  expect(project).toContain('/projects/proj/timeline?milestone=sign');
  expect(project).toContain('35 min');
  expect(project).not.toMatch(/Review artwork|Overdue task|Design call|Unassigned|Estimated effort/);
  const task = render(['tasks:read']);
  expect(task).toContain('/tasks?task=review');
  expect(task).toMatch(/0 min.*No estimate/);
  expect(task).not.toMatch(/35 min|Sign off|Design call|Billable/);
  expect(render([])).toBe('');
});

it('localizes workload and meeting time without changing the activity title or canonical links', () => {
  const french = render(['projects:read', 'tasks:read', 'customers:read'], 'fr-FR');
  expect(french).toContain('Effort estimé');
  expect(french).toContain('Mes réunions du jour');
  expect(french).toContain('Design call');
  expect(french).toContain('23:00');
  expect(french).toContain('/customers/client?tab=activities&amp;activity=meet');
  expect(french).toContain('28/02/2026');
});

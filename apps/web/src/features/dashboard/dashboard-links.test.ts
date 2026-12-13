import { expect, it } from 'vitest';
import type { StaffDashboardSummaryDto, StaffDashboardActionItem } from '@crm-studio/shared';
import { parseWorkspacePath } from '../../lib/router.js';
import { actionLink, dashboardLink } from './dashboard-links.js';

const summary = { range: { key: '90d', from: '2024-01-01', to: '2024-03-30' }, currency: 'NGN' } as StaffDashboardSummaryDto;
it('round-trips dashboard chart links including exact dates, stage and original currency', () => {
  const link = dashboardLink(summary, 'pipeline', { stage: 'one & two', currency: 'USD' });
  const url = new URL(link.href, 'https://example.test');
  expect(parseWorkspacePath(url.pathname, url.search)).toEqual({
    route: 'leads',
    params: { dashboard: 'pipeline', stage: 'one & two', range: '90d', from: '2024-01-01', to: '2024-03-30', base: 'NGN', currency: 'USD' },
  });
  expect(dashboardLink(summary, 'invoiced', { bucket: '2024-02-15' }).params.bucket).toBe('2024-02-15');
  expect(dashboardLink(summary, 'tasks', { priority: 'high' }).params.dashboard).toBe('distribution');
  expect(dashboardLink(summary, 'tasks').params).toEqual({ dashboard: 'tasks' });
  expect(dashboardLink(summary, 'receivables').params).toEqual({ dashboard: 'receivables', base: 'NGN' });
});
it('keeps current alerts independent of reporting dates and resolves personal task routes', () => {
  const link = actionLink({ id: 'pm-my-overdue-tasks', scope: 'mine', route: 'mytasks' } as StaffDashboardActionItem);
  expect(link.href).toBe('/my-tasks?dashboard=pm-overdue-tasks&scope=mine');
  const tickets = actionLink({ id: 'helpdesk-breached-mine', scope: 'mine', route: 'helpdesk' } as StaffDashboardActionItem);
  expect(tickets.params).toEqual({ dashboard: 'helpdesk-breached', scope: 'mine' });
});

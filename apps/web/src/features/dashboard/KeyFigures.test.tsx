import { dashboardIndicators, DEFAULT_ROLE_PERMISSIONS, type StaffDashboardSummaryDto } from '@crm-studio/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { KeyFigures } from './KeyFigures.js';

function render(permissions: string[], live = permissions) {
  const summary = {
    range: { label: 'Last 7 days' },
    currency: 'NGN',
    indicators: dashboardIndicators(p => live.includes(p)),
    finance: { netCollectedMinor: 0, expensesMinor: 15000, netProfitMinor: -15000, outstandingArMinor: 123456, overdueArMinor: 0, mrrMinor: 0 },
    projects: { activeProjects: 2, totalOpenTasks: 12, myOpenTasks: 3, overdueTasks: 1, completionRatePct: 40, billableHoursInRange: 6 },
  } as StaffDashboardSummaryDto;
  return renderToStaticMarkup(<KeyFigures role={{ id: 'role', name: 'Staff', permissions }} summary={summary} onNavigate={() => {}} retry={() => {}} />);
}

it('promotes permitted work and keeps task details available for a guest', () => {
  const html = render(DEFAULT_ROLE_PERMISSIONS.guest);
  expect(html.split('<details')[0]).toMatch(/Active projects.*Open tasks/);
  expect(html).toContain('3 mine · 1 overdue');
  expect(html).toContain('6h billable');
  expect(html).not.toMatch(/₦|href="\/(payments|invoices|expenses|customers)"/);
});

it('drops revoked figures and sources whichever dashboard response arrives first', () => {
  const full = DEFAULT_ROLE_PERMISSIONS.owner;
  const limited = ['tasks:read'];
  for (const html of [render(full, limited), render(limited, full)]) {
    expect(html).toContain('Open tasks');
    expect(html).toContain('Access limited by role');
    expect(html).not.toMatch(/billable|Active projects|Net profit|₦|href="\/payments"/);
  }
});

it('renders zero, losses and unavailable amounts differently in the selected window', () => {
  const html = render(['payments:read', 'expenses:read', 'leads:read']);
  expect(html).toContain('₦0.00');
  expect(html).toContain('-₦150.00');
  expect(html).toContain('NGN · Last 7 days');
  expect(html).toMatch(/Pipeline value.*Unavailable/);
  expect(html).toContain('Retry figures');
  expect(html).not.toContain('Outstanding receivables');
});

import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { StaffDashboardActionItem, StaffDashboardSummaryDto } from '@crm-studio/shared';
import { TodayPanel } from './TodayPanel.js';

const proof: StaffDashboardActionItem = {
  id: 'finance-pending-proofs',
  category: 'billing',
  severity: 'warning',
  route: 'payments',
  title: '2 pending payment proofs',
  subtitle: 'Review proofs',
  count: 2,
  scope: 'team',
  date: '2026-12-12',
  dateLabel: 'Submitted',
  amounts: [
    { currency: 'NGN', amountMinor: 12500 },
    { currency: 'USD', amountMinor: 5000 },
  ],
};

function render(permissions: string[], actionCenter: StaffDashboardActionItem[], unavailable: StaffDashboardSummaryDto['unavailable'] = []) {
  const summary = { today: '2026-12-13', actionCenter, unavailable } as StaffDashboardSummaryDto;
  return renderToStaticMarkup(<TodayPanel summary={summary} role={{ id: 'role', name: 'Staff', permissions }} onNavigate={() => {}} retry={() => {}} />);
}

it('links to review without exposing proof amounts when either permission is revoked', () => {
  const allowed = render(['payments:read', 'payments:approve'], [proof]);
  expect(allowed).toContain('₦125.00 NGN');
  expect(allowed).toContain('$50.00 USD');
  expect(allowed).toContain('href="/payments?dashboard=finance-pending-proofs&amp;scope=team"');
  expect(allowed).not.toContain('<button');
  for (const permission of ['payments:read', 'payments:approve']) {
    expect(render([permission], [proof])).not.toMatch(/payments|proofs|NGN|USD/);
  }
});

it('keeps valid alerts visible during a partial outage and avoids false empty states', () => {
  const html = render(['payments:read', 'payments:approve'], [proof], ['crm']);
  expect(html).toContain('Review proofs');
  expect(html).toContain('Retry alerts');
  expect(render([], [], ['finance'])).not.toContain('No current alerts');
  expect(render([], [])).toContain('No current alerts');
});

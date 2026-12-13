import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { StaffDashboardSummaryDto } from '@crm-studio/shared';
import { FollowUps } from './FollowUps.js';

const summary = {
  currency: 'NGN',
  indicators: ['customers', 'receivables', 'pipeline'],
  range: { key: 'mtd', from: '2024-03-01', to: '2024-03-15', comparison: { previous: { from: '2024-02-01', to: '2024-02-15' } } },
  crm: {
    conversion: [{ month: '2024-03', won: 2, lost: 2 }],
    followUps: {
      today: '2024-03-15',
      teamDeals: true,
      previousConversion: { won: 1, lost: 3 },
      cold: { count: 1, rows: [{ id: 'lead', name: 'Name', since: '2023-12-01', last: null }] },
      closures: {
        through: '2024-04-13',
        totals: [{ currency: 'NGN', count: 1, amountMinor: 101, weightedMinor: 51 }],
        rows: [{ id: 'first', name: 'First contract', currency: 'NGN', valueMinor: 101, expectedClose: '2024-03-16' }],
      },
      revenue: [{ currency: 'NGN', totalMinor: 700, active: 2, previous: 2, retained: 1, top: [{ id: 'one', name: 'Client A', amountMinor: 525 }] }],
    },
  },
} as unknown as StaffDashboardSummaryDto;
function render(permissions: string[], live = summary) {
  return renderToStaticMarkup(<FollowUps role={{ id: 'role', name: 'Sales', permissions }} summary={live} onNavigate={() => {}} />);
}
const all = ['leads:read', 'customers:read', 'invoices:read', 'workspace:manage'];
it('opens exact current and prior source rows and shows concentration and per-deal links', () => {
  const html = render(all);
  expect(html).toContain('/leads?deal=first');
  expect(html).toContain('Weighted ₦0.51');
  expect(html).toContain('2 won out of 4 closed in UTC · 50%');
  expect(html).toMatch(/Previous .*25%/);
  expect(html).toContain('1 of 2 retained · 50%');
  expect(html).toContain('₦5.25 · 75%');
  expect(html).toMatch(/dashboard=invoiced.*customer=one.*from=2024-03-01/);
  expect(html).toMatch(/dashboard=invoiced.*customer=all.*from=2024-02-01/);
});
it('suppresses account, invoice and team opportunity details when access changes', () => {
  expect(render(['leads:read'])).not.toMatch(/Client A|First contract|₦/);
  expect(render(['customers:read', 'invoices:read'])).not.toContain('First contract');
  expect(render(['leads:read', 'customers:read'])).not.toMatch(/Client A|First contract|₦/);
  expect(render(all, { ...summary, indicators: ['customers'] })).not.toMatch(/Client A|First contract|₦/);
});

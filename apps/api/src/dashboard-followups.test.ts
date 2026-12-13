import { expect, it } from 'vitest';
import { customerRevenue, salesFollowUps } from './services/dashboard-followups.js';
import { forecast, type LeadStageDto, type Opportunity } from '@crm-studio/shared';

it('counts active and retained customers once in each currency, including zero-decimal and unmatched prior periods', () => {
  const customers = ['a', 'b', 'c'].map(id => ({ id, companyName: id.toUpperCase() }));
  const issue = (customerId: string, totalMinor: number, issueDate = '2024-03-01', currency = 'NGN') => ({
    currency,
    customerId,
    totalMinor,
    issueDate,
    status: 'sent' as const,
  });
  const invoices = [
    issue('a', 300, '2024-02-29'),
    issue('a', 300, '2024-02-28'),
    issue('c', 200, '2024-02-29'),
    issue('a', 100),
    issue('a', 300),
    issue('b', 300),
    issue('c', 0),
    issue('unavailable', 5000),
    issue('b', 10, '2024-03-01', 'XOF'),
    issue('a', 500, '2024-02-27', 'USD'),
    { ...issue('b', 567), status: 'draft' as const },
    { ...issue('c', 670), status: 'void' as const },
  ];
  const range = { from: '2024-03-01', to: '2024-03-03' };
  const rows = customerRevenue(customers, invoices, range, { from: '2024-02-27', to: '2024-02-29' });
  expect(rows).toMatchObject([
    {
      currency: 'NGN',
      totalMinor: 700,
      active: 2,
      previous: 2,
      retained: 1,
      top: [
        { id: 'a', amountMinor: 400 },
        { id: 'b', amountMinor: 300 },
      ],
    },
    { currency: 'USD', totalMinor: 0, active: 0, previous: 1, retained: 0, top: [] },
    { currency: 'XOF', totalMinor: 10, active: 1, previous: 0, retained: null },
  ]);
  expect(customerRevenue(customers, invoices, range, null)[0]).toMatchObject({ previous: null, retained: null });
});

it('uses profile calendar days and completed CRM activity only, including permitted converted-lead history', () => {
  const lead = { id: 'lead', status: 'open' as const, name: 'Cold', createdAt: '2024-03-02T05:00:00Z', convertedCustomerId: null };
  const customer = { id: 'customer', status: 'active' as const, companyName: 'Quiet', joinedDate: '2023-12-17', createdAt: '2023-12-17T07:00:00Z' };
  const activity = { leadId: 'lead', customerId: null, status: 'completed' as const, completedAt: '2024-03-02T23:30:00Z' };
  const rows = salesFollowUps('2024-03-16', 'Africa/Lagos', [lead], [customer], [activity], [], []);
  expect(rows.cold?.count).toBe(0);
  expect(rows.inactive).toMatchObject({ count: 1, rows: [{ id: 'customer', last: null }] });
  const converted = { ...lead, convertedCustomerId: customer.id, status: 'won' as const };
  const more = salesFollowUps(
    '2024-03-16',
    'UTC',
    [converted, { ...lead, id: 'other' }],
    [customer],
    [activity, { ...activity, status: 'cancelled', leadId: 'other' }],
    [],
    [],
  );
  expect(more.cold).toMatchObject({ count: 1, rows: [{ id: 'other' }] });
  expect(more.inactive?.count).toBe(0);
  expect(salesFollowUps('2024-03-16', 'UTC', undefined, [customer], [activity], [], []).inactive?.count).toBe(1);
  expect(salesFollowUps('2024-03-16', 'UTC', [lead], undefined, null, [], [])).toMatchObject({ cold: null });
});

it('reconciles each open opportunity with CRM06 after reopening and rounds per deal', () => {
  const stage = { id: 's', probability: 50 } as LeadStageDto;
  const deal = {
    id: 'one',
    name: 'First',
    ownerId: 'owner',
    expectedClose: '2026-04-01',
    closedAt: null,
    status: 'qualified',
    stageId: 's',
    history: [],
    currency: 'NGN',
    valueMinor: 101,
  } as unknown as Opportunity;
  const deals: Opportunity[] = [
    deal,
    { ...deal, id: 'two', expectedClose: '2026-04-30' },
    { ...deal, id: 'won', status: 'won', closedAt: '2026-04-01T00:00:00Z' },
    { ...deal, id: 'other', currency: 'USD' },
    { ...deal, id: 'late', expectedClose: '2026-05-01' },
  ];
  const expected = forecast(deals, [stage], { start: '2026-04-01', period: 'month', currency: 'NGN', ownerId: 'owner', amountMinor: 0 });
  const result = salesFollowUps('2026-04-01', 'UTC', [], undefined, [], deals, [stage]);
  expect(result.closures?.totals).toEqual([
    { currency: 'NGN', count: 2, amountMinor: expected.open, weightedMinor: expected.weighted },
    { currency: 'USD', count: 1, amountMinor: 101, weightedMinor: 51 },
  ]);
  expect(expected.weighted).toBe(102);
});

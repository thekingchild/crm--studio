import { expect, it } from 'vitest';
import { lastOccurrence, nextNotice, occurrences, reminderSchema } from './reminders.js';
import { subscriptionRows } from './subscriptions.js';
import type { RecurringInvoiceDto } from './billing.js';

it('preserves calendar dates, wall time, same-time leads and inclusive ends across DST', () => {
  const d = reminderSchema.parse({
    title: 'Rent',
    timezone: 'America/New_York',
    start: '2028-01-31T09:00',
    repeat: 'monthly',
    until: '2028-03-31',
    leads: [0, 7 * 1440, 90 * 1440],
  });
  expect(occurrences(d, Date.parse('2028-01-01'), Infinity).map(n => new Date(n).toISOString())).toEqual([
    '2028-01-31T14:00:00.000Z',
    '2028-02-29T14:00:00.000Z',
    '2028-03-31T13:00:00.000Z',
  ]);
  expect(lastOccurrence({ ...d, until: '2028-03-30' })).toBe(Date.parse('2028-02-29T14:00Z'));
  expect(nextNotice(d, Date.parse('2027-10-01'))?.at).toBe(Date.parse('2027-11-02T13:00Z'));
  const daily = { ...d, start: '2028-03-11T09:00', repeat: 'daily' as const, leads: [0, 1440] };
  expect(nextNotice(daily, Date.parse('2028-03-11T12:00Z'))).toEqual({
    at: Date.parse('2028-03-11T14:00Z'),
    events: [Date.parse('2028-03-11T14:00Z'), Date.parse('2028-03-12T13:00Z')],
  });
  expect(nextNotice(daily, Date.parse('2028-04-01'))).toBeNull();
  for (const patch of [{ start: '2028-03-12T02:30' }, { timezone: 'invalid' }, { leads: [] }, { leads: [1, 1] }, { audience: 'team' }])
    expect(reminderSchema.safeParse({ ...d, ...patch }).success).toBe(false);
});
it('projects the next subscription price and omits charges for stops, holds and exhausted schedules', () => {
  const row = {
    subscriptionPriceId: 'plan',
    status: 'active',
    nextRunDate: '2027-01-31',
    maxOccurrences: null,
    occurrencesGenerated: 1,
    items: [{ unitPriceMinor: 1200 }],
  } as RecurringInvoiceDto;
  const pending = { action: 'upgrade', effectiveDate: row.nextRunDate, price: { amountMinor: 1800 } };
  const rows = subscriptionRows([
    { ...row, subscriptionPriceId: null },
    row,
    { ...row, subscriptionState: { revision: 1, pending } } as RecurringInvoiceDto,
    { ...row, status: 'paused' },
    { ...row, recovery: { invoiceNumber: '1', dueDate: '2026-12-01', suspended: true } },
    { ...row, maxOccurrences: 1 },
    { ...row, subscriptionState: { revision: 2, pending: { action: 'cancel', effectiveDate: row.nextRunDate } } },
  ]);
  expect(rows.map(r => r.amountMinor)).toEqual([1200, 1800, null, null, null, null]);
  expect(rows.filter(r => r.nextBill)).toHaveLength(2);
});

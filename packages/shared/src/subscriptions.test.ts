import { describe, expect, it } from 'vitest';
import { prorateSubscription, contributesToMrr, subscriptionTermDate } from './subscriptions.js';

describe('subscription billing calendar', () => {
  it('anchors to the first paid term through short months and leap years', () => {
    expect(subscriptionTermDate('2028-01-31', 'monthly', 1, 1)).toBe('2028-02-29');
    expect(subscriptionTermDate('2028-01-31', 'monthly', 1, 2)).toBe('2028-03-31');
    expect(subscriptionTermDate('2028-02-29', 'yearly', 1, 4)).toBe('2032-02-29');
    expect(subscriptionTermDate('2027-01-01', 'weekly', 2, 3)).toBe('2027-02-12');
  });
});

it('counts renewing subscriptions from their first paid term and preserves standalone estimates', () => {
  const schedule = { status: 'active' as const, subscriptionPriceId: 'price', firstBillDate: '2028-01-31', maxOccurrences: null, endDate: '2028-05-01' };
  expect(contributesToMrr(schedule, '2028-01-30')).toBe(false);
  expect(contributesToMrr(schedule, '2028-01-31')).toBe(true);
  expect(contributesToMrr(schedule, '2028-05-02')).toBe(false);
  expect(contributesToMrr({ ...schedule, maxOccurrences: 1 }, '2028-01-31')).toBe(false);
  expect(contributesToMrr({ ...schedule, subscriptionPriceId: null }, '2028-01-30')).toBe(true);
});

it('rounds the signed price difference once, including ties and sub-unit credits', () => {
  expect(prorateSubscription(10001, 5000, 14, 28)).toBe(-2501);
  expect(prorateSubscription(5000, 10001, 14, 28)).toBe(2501);
  expect(prorateSubscription(10001, 10000, 1, 28)).toBe(0);
  expect(prorateSubscription(0, Number.MAX_SAFE_INTEGER, 29, 29)).toBe(Number.MAX_SAFE_INTEGER);
});

it('excludes suspended renewals from recurring revenue until the outstanding term is settled', () => {
  const schedule = {
    status: 'active' as const,
    subscriptionPriceId: 'price',
    firstBillDate: '2028-01-31',
    maxOccurrences: null,
    endDate: null,
    recovery: { invoiceNumber: 'INV-1', dueDate: '2028-02-14', suspended: true },
  };
  expect(contributesToMrr(schedule, '2028-02-29')).toBe(false);
});

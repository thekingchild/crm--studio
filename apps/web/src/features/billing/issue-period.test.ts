import { expect, it } from 'vitest';
import { issuePeriod } from './issue-period.js';

it('uses inclusive calendar dates across leap days and year boundaries', () => {
  expect(issuePeriod('7', '2027-01-03')).toEqual({ from: '2026-12-28', to: '2027-01-03' });
  expect(issuePeriod('lastMonth', '2024-03-15')).toEqual({ from: '2024-02-01', to: '2024-02-29' });
  expect(issuePeriod('lastQuarter', '2027-02-01')).toEqual({ from: '2026-10-01', to: '2026-12-31' });
  expect(issuePeriod('lastYear', '2027-02-01')).toEqual({ from: '2026-01-01', to: '2026-12-31' });
});

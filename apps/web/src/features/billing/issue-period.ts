export const issuePeriods = {
  '': 'All dates',
  today: 'Today',
  '7': 'Last 7 days',
  '30': 'Last 30 days',
  '90': 'Last 90 days',
  month: 'This month',
  lastMonth: 'Last month',
  quarter: 'This quarter',
  lastQuarter: 'Last quarter',
  year: 'This year',
  lastYear: 'Last year',
  custom: 'Custom dates',
};
export function issuePeriod(key: string, today: string) {
  const d = new Date(today + 'T00:00:00Z'),
    year = d.getUTCFullYear(),
    month = d.getUTCMonth();
  const day = (m: number, n: number) => new Date(Date.UTC(year, m, n)).toISOString().slice(0, 10);
  const months = (start: number, length: number) => ({ from: day(start, 1), to: day(start + length, 0) });
  switch (key) {
    case 'today':
      return { from: today, to: today };
    case '7':
    case '30':
    case '90':
      return { from: day(month, d.getUTCDate() - Number(key) + 1), to: today };
    case 'month':
      return months(month, 1);
    case 'lastMonth':
      return months(month - 1, 1);
    case 'quarter':
      return months(month - (month % 3), 3);
    case 'lastQuarter':
      return months(month - (month % 3) - 3, 3);
    case 'year':
      return months(0, 12);
    case 'lastYear':
      return months(-12, 12);
    default:
      return { from: '', to: '' };
  }
}

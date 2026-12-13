import { fxMinor, planningSum, type ArAgingBucketTotals, type ArAgingReportDto } from '@crm-studio/shared';

// Exchange rates describe major units. The two currencies may have different
// minor-unit precision. Convert each posting once and round only at the end.
export function reportConverter(currency: string, rates: Map<string, number>, missing?: Set<string>) {
  const baseRate = BigInt(rates.get(currency) ?? 1_000_000);
  return (minor: number, source?: string | null) => {
    const code = (source || currency).toUpperCase();
    if (code === currency || minor === 0) return minor;
    const rate = rates.get(code);
    if (!rate || rate < 0) {
      missing?.add(code);
      return 0;
    }
    return planningSum(Number(fxMinor(BigInt(minor), BigInt(rate), code, currency, baseRate)));
  };
}

export function emptyAging(): ArAgingBucketTotals {
  return { currentMinor: 0, days1To30Minor: 0, days31To60Minor: 0, days61To90Minor: 0, days90PlusMinor: 0, totalOutstandingMinor: 0 };
}

type Bucket = ArAgingReportDto['invoices'][number]['bucket'];
export function agingBucket(days: number): Bucket {
  return days <= 0 ? 'current' : days <= 30 ? '1_30' : days <= 60 ? '31_60' : days <= 90 ? '61_90' : '90_plus';
}

const fields = {
  current: 'currentMinor',
  '1_30': 'days1To30Minor',
  '31_60': 'days31To60Minor',
  '61_90': 'days61To90Minor',
  '90_plus': 'days90PlusMinor',
} as const;
export function addBalance(totals: ArAgingBucketTotals, bucket: Bucket, amount: number) {
  const field = fields[bucket];
  totals.totalOutstandingMinor = planningSum(totals.totalOutstandingMinor, amount);
  totals[field] = planningSum(totals[field], amount);
}

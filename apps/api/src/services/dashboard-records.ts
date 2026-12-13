import { z } from 'zod';
import { dashboardSources, type DashboardRecord, type DashboardRecords, type DashboardSource } from '@crm-studio/shared';

const keys = Object.keys(dashboardSources) as [DashboardSource, ...DashboardSource[]];
const currency = z.string().regex(/^[A-Z]{3}$/);
export const recordFilters = z
  .strictObject({
    dashboard: z.enum(keys),
    scope: z.enum(['mine', 'team']).optional(),
    range: z.enum(['all', 'custom', '7d', '30d', '90d', 'mtd', 'ytd', '12m']).optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    base: currency.optional(),
    currency: currency.optional(),
    customer: z.union([z.uuid(), z.literal('all')]).optional(),
    bucket: z
      .string()
      .regex(/^(earlier|\d{4}-\d{2}(-\d{2})?)$/)
      .optional(),
    stage: z.string().min(1).max(100).optional(),
    status: z.string().min(1).max(50).optional(),
    priority: z.string().min(1).max(50).optional(),
  })
  .refine(f => {
    const source = dashboardSources[f.dashboard];
    if (source.alert !== !!f.scope) return false;
    if (source.period ? !(f.from && f.to && f.range && f.from <= f.to && f.from >= '0100-01-01') : !!(f.range || f.from || f.to)) return false;
    if (f.range === '90d' && Date.parse(f.to!) - Date.parse(f.from!) !== 89 * 86400000) return false;
    if (f.range === 'all' && f.from !== '1970-01-01') return false;
    if (f.bucket && !['invoiced', 'collections', 'expenses', 'conversion'].includes(f.dashboard)) return false;
    if (f.customer && f.dashboard !== 'invoiced') return false;
    if (f.stage && f.dashboard !== 'pipeline') return false;
    if (f.status && !['invoices', 'distribution', 'conversion'].includes(f.dashboard)) return false;
    if (f.priority && (f.dashboard !== 'distribution' || f.status)) return false;
    return true;
  });

export type RecordFilters = z.infer<typeof recordFilters>;

// Only record requests allocate this collector. The matching summary calculation supplies the rows,
// so a status change, partial payment or reassignment takes effect on the next visit.
export class DashboardRecordCollector {
  result: DashboardRecords = { rows: [], missingRates: [] };
  constructor(readonly filters: RecordFilters) {}
  add(source: string, row: DashboardRecord, selection: { scope?: string; bucket?: string; stage?: string; priority?: string } = {}) {
    const f = this.filters;
    if (f.dashboard !== source || f.scope !== selection.scope) return;
    if (f.bucket && f.bucket !== selection.bucket) return;
    if (f.stage && f.stage !== selection.stage) return;
    if (f.status && f.status !== row.status) return;
    if (f.priority && f.priority !== selection.priority) return;
    if (f.currency && f.currency !== row.amount?.currency) return;
    this.result.rows.push(row);
  }
}

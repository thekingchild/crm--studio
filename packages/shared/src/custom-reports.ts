import { z } from 'zod';
import { collectionRangeSchema, type CollectionRow, type CollectionsReportDto } from './operations.js';
import { formatMoney } from './money.js';

export const collectionMeasures = {
  invoiced: { label: 'Billed', field: 'invoicedMinor', unit: 'money' },
  collected: { label: 'Net collected', field: 'collectedMinor', unit: 'money' },
  outstanding: { label: 'Open at day 30', field: 'outstandingMinor', unit: 'money' },
  average_days: { label: 'Average days to pay', field: 'averageDays', unit: 'days' },
  invoices: { label: 'Invoices', field: 'invoiceCount', unit: 'count' },
  settled: { label: 'Paid in full', field: 'settledCount', unit: 'count' },
  excluded: { label: 'Excluded', field: 'excludedCount', unit: 'count' },
} as const;
export type CollectionMeasure = keyof typeof collectionMeasures;
export const measureKeys = Object.keys(collectionMeasures) as CollectionMeasure[];
export const measureSchema = z.enum(measureKeys);
export const customReportRowLimit = 200;
export const customReportSchema = z
  .strictObject({
    range: collectionRangeSchema.strict(),
    measures: z
      .array(measureSchema)
      .min(1)
      .max(measureKeys.length)
      .refine(values => new Set(values).size === values.length),
    groupBy: z.enum(['currency', 'customer', 'month']),
    comparison: z.enum(['none', 'previous']),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
    customer: z.string().trim().min(1).max(80).optional(),
    sort: z.strictObject({ by: z.union([z.literal('group'), measureSchema]), direction: z.enum(['asc', 'desc']) }),
  })
  .refine(q => q.sort.by === 'group' || q.measures.includes(q.sort.by), 'Sort by a selected measure or group.');
export type CustomReportQuery = z.infer<typeof customReportSchema>;
export const saveReportSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  teamId: z.uuid().nullable(),
  query: customReportSchema,
});
export type ReportDefinition = z.infer<typeof saveReportSchema>;
export const reportReferenceSchema = z.strictObject({ id: z.uuid(), revision: z.uuid() });
export type ReportReference = z.infer<typeof reportReferenceSchema>;
export type SavedReport = ReportDefinition & ReportReference & { owned: boolean };
export interface ReportLibrary {
  reports: SavedReport[];
  teams: { id: string; name: string }[];
}
export type CustomReportPreview = Omit<CollectionsReportDto, 'rows'> & {
  rows: { period: CollectionRow['period']; currency: string; group: string; label: string; values: (number | null)[] }[];
};
export function displayMeasure(metric: CollectionMeasure, value: number | null, currency: string) {
  if (value === null) return 'N/A';
  return collectionMeasures[metric].unit === 'money' ? formatMoney(value, currency) : String(value);
}

export const reportScheduleSchema = z.strictObject({
  cadence: z.enum(['daily', 'weekly', 'monthly']),
  weekday: z.number().int().min(0).max(6).default(1),
  monthDay: z.number().int().min(1).max(28).default(1),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  timezone: z
    .string()
    .max(80)
    .regex(/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/)
    .refine(timeZone => {
      try {
        new Intl.DateTimeFormat('en', { timeZone });
        return true;
      } catch {
        return false;
      }
    }),
  recipientIds: z
    .array(z.uuid())
    .min(1)
    .max(25)
    .refine(ids => new Set(ids).size === ids.length),
  format: z.enum(['xlsx', 'csv', 'pdf']),
  paused: z.boolean(),
});
export const scheduleReportRequestSchema = z.strictObject({ revision: z.uuid(), version: z.uuid().nullable(), config: reportScheduleSchema });
export type ReportSchedule = z.infer<typeof reportScheduleSchema>;
export type ReportDeliveryStatus = 'pending' | 'sent' | 'skipped' | 'failed' | 'uncertain';
export interface ReportScheduleDetails {
  recipients: { id: string; name: string }[];
  schedule: {
    config: ReportSchedule;
    version: string;
    outdated: boolean;
    nextAt: string | null;
    last: { at: string; statuses: Record<string, ReportDeliveryStatus> } | null;
  } | null;
}

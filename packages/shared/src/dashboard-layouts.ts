import { z } from 'zod';
import type { CollectionMeasure } from './custom-reports.js';

export const widgetLabels = {
  attention: 'Action center',
  metrics: 'Key figures',
  revenue: 'Revenue, collections & expenses',
  invoices: 'Invoice status',
  pipeline: 'Sales pipeline',
  distribution: 'Task distribution',
  deadlines: 'Tasks & deadlines',
  receivables: 'Open receivables',
  projects: 'Project health',
  support: 'Support queue',
  documents: 'Proposals, estimates & contracts',
  activity: 'Recent activity',
  snapshot: 'Workspace snapshot',
};
export type BuiltInWidget = keyof typeof widgetLabels;
export const dashboardWidgets = Object.keys(widgetLabels) as BuiltInWidget[];
export const dashboardDateSchema = z.union([
  z.strictObject({ range: z.enum(['global', '7d', '30d', '90d', 'mtd', 'ytd', '12m', 'all']) }),
  z.strictObject({ range: z.literal('custom'), from: z.iso.date(), to: z.iso.date() }).refine(d => d.from >= '0100-01-01' && d.from <= d.to),
]);
export type DashboardDate = z.infer<typeof dashboardDateSchema>;
export const widgetSchema = z
  .strictObject({
    id: z.union([z.enum(dashboardWidgets), z.templateLiteral(['report:', z.uuid()])]),
    width: z.enum(['third', 'half', 'wide', 'full']),
    dates: dashboardDateSchema.optional(),
  })
  .refine(w => !w.dates || (w.id !== 'attention' && w.id !== 'snapshot'));
export type DashboardWidget = z.infer<typeof widgetSchema>;
export type DashboardWidgetId = DashboardWidget['id'];
export const layoutWidgetsSchema = z
  .array(widgetSchema)
  .max(20)
  .refine(items => new Set(items.map(w => w.id)).size === items.length);
const layoutSchema = z.strictObject({ id: z.uuid(), name: z.string().trim().min(1).max(60), widgets: layoutWidgetsSchema });
export const personalLayoutsSchema = z.strictObject({
  version: z.uuid().nullable(),
  activeId: z.uuid().nullable(),
  layouts: z.array(layoutSchema).max(10),
});
export type PersonalLayouts = z.infer<typeof personalLayoutsSchema>;
export const layoutCommandSchema = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('save'),
    version: z.uuid().nullable(),
    id: z.uuid().nullable(),
    name: layoutSchema.shape.name,
    widgets: layoutWidgetsSchema.min(1),
  }),
  z.strictObject({ op: z.literal('select'), version: z.uuid().nullable(), id: z.uuid().nullable() }),
  z.strictObject({ op: z.literal('delete'), version: z.uuid().nullable(), id: z.uuid() }),
]);
export type LayoutCommand = z.infer<typeof layoutCommandSchema>;
export const templateSchema = z.strictObject({ widgets: layoutWidgetsSchema.min(1).nullable() });
export interface DashboardReport {
  id: string;
  revision: string;
  name: string;
  measures: CollectionMeasure[];
}
export interface DashboardLayouts extends PersonalLayouts {
  role: { id: string; name: string; permissions: string[] };
  template: DashboardWidget[];
  available: BuiltInWidget[];
  reports: DashboardReport[];
  roles: { id: string; name: string }[];
}

export function defaultWidget(id: DashboardWidgetId): DashboardWidget {
  const width = id === 'metrics' || id === 'attention' || id.startsWith('report:') ? 'full' : id === 'revenue' ? 'wide' : id === 'invoices' ? 'third' : 'half';
  return { id, width };
}

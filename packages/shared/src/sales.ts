import { z } from 'zod';
import type { CustomerDto, LeadDto, LeadStageDto } from './crm.js';
import { CURRENCY_META } from './constants.js';

export const salesActivityKinds = ['call', 'meeting', 'note', 'follow-up'] as const;
export const salesActivitySchema = z
  .object({
    kind: z.enum(salesActivityKinds),
    title: z.string().trim().min(1).max(500),
    ownerId: z.string().uuid().nullable(),
    dueAt: z.string().datetime(),
    timezone: z
      .string()
      .min(1)
      .max(80)
      .refine(zone => {
        try {
          new Intl.DateTimeFormat('en', { timeZone: zone });
          return true;
        } catch {
          return false;
        }
      }, 'Invalid time zone'),
    reminderMinutes: z.number().int().min(0).max(10080).nullable(),
    outcome: z.string().trim().max(2000),
    status: z.enum(['open', 'completed', 'cancelled']),
  })
  .strict();
export const createSalesActivitySchema = salesActivitySchema
  .extend({
    leadId: z.string().uuid().nullable(),
    customerId: z.string().uuid().nullable(),
  })
  .refine(input => Boolean(input.leadId) !== Boolean(input.customerId), 'Choose one lead or customer');
export const editSalesActivitySchema = salesActivitySchema.extend({ version: z.number().int().positive() });

export type SalesActivityInput = z.infer<typeof salesActivitySchema>;
export interface SalesActivityDto extends SalesActivityInput {
  id: string;
  version: number;
  leadId: string | null;
  customerId: string | null;
  targetName: string;
  createdBy: string | null;
  createdAt: string;
  completedAt: string | null;
  closedBy: string | null;
  remindAt: string | null;
}
export interface SalesActivityList {
  activities: SalesActivityDto[];
  owners: { id: string; name: string; leads: boolean; customers: boolean }[];
}
export const timelineKinds = ['activity', 'communication', 'ticket', 'proposal', 'contract', 'invoice', 'payment', 'milestone'] as const;
export interface CustomerTimelineEvent {
  id: string;
  kind: (typeof timelineKinds)[number];
  at: string;
  actorId: string | null;
  title: string;
  detail: string;
  href: string | null;
}
export interface CustomerTimelinePage {
  events: CustomerTimelineEvent[];
  actors: { id: string; name: string }[];
  total: number;
  page: number;
  pages: number;
}

const id = z.string().uuid();
const name = z.string().trim().min(1).max(140);
const version = z.number().int().min(1);
const currency = z
  .string()
  .length(3)
  .toUpperCase()
  .refine(c => Object.hasOwn(CURRENCY_META, c), 'Unsupported currency');
const amount = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const day = z.string().date();
export interface SalesPipeline {
  id: string;
  name: string;
  archived: boolean;
  version: number;
}
export const pipelineEditSchema = z.object({
  id,
  version,
  name,
  archived: z.boolean(),
  stages: z
    .array(
      z.object({
        id: id.optional(),
        name,
        color: z.string().regex(/^#[0-9a-f]{6}$/i),
        probability: z.number().int().min(0).max(100),
        isWon: z.boolean(),
        isLost: z.boolean(),
      }),
    )
    .min(3)
    .max(60),
  replacements: z.record(id, id),
});
export const moveLeadSchema = z.object({ id, fromStageId: id, pipelineId: id, stageId: id });
export const dealSchema = z
  .object({
    name,
    leadId: id.nullable(),
    customerId: id.nullable(),
    ownerId: id,
    stageId: id,
    currency,
    valueMinor: amount,
    expectedClose: day,
    proposalId: id.nullable(),
    projectId: id.nullable(),
  })
  .refine(d => !!d.leadId !== !!d.customerId, 'Select a lead or customer');
export const transitionSchema = z.object({
  version,
  action: z.enum(['qualify', 'advance', 'win', 'lose', 'reopen']),
  stageId: id,
  lossReason: z.string().trim().max(500).default(''),
});
export interface Opportunity extends z.infer<typeof dealSchema> {
  id: string;
  version: number;
  sourceId: string | null;
  pipelineId: string;
  status: 'new' | 'qualified' | 'won' | 'lost';
  lossReason: string;
  createdAt: string;
  closedAt: string | null;
  history: { stageId: string; at: string; by: string; name?: string }[];
}
export const targetSchema = z.object({ ownerId: id, currency, amountMinor: amount, period: z.enum(['month', 'quarter']), start: day });
export type SalesTarget = z.infer<typeof targetSchema>;
export const routingSchema = z.object({
  weights: z.object({
    email: z.number().int().min(-100).max(100),
    phone: z.number().int().min(-100).max(100),
    company: z.number().int().min(-100).max(100),
    valueMinor: z.number().int().min(-100).max(100),
  }),
  routes: z.array(z.object({ sourceId: id.nullable(), teamId: id.nullable(), members: z.array(id).max(100) })).max(50),
  enabled: z.boolean(),
});
export type SalesRouting = z.infer<typeof routingSchema>;
export const defaultRouting: SalesRouting = { weights: { email: 25, phone: 25, company: 25, valueMinor: 25 }, routes: [], enabled: false };
export function leadScore(lead: Pick<LeadDto, 'email' | 'phone' | 'company' | 'valueMinor'>, rule: SalesRouting) {
  const reasons = (Object.keys(rule.weights) as (keyof SalesRouting['weights'])[])
    .filter(k => lead[k] && rule.weights[k])
    .map(field => ({ field, points: rule.weights[field] }));
  return { reasons, score: reasons.reduce((n, r) => n + r.points, 0) };
}
export const salesViewColumns = ['email', 'phone', 'status', 'owner', 'tags', 'createdAt'] as const;
const salesSortField = z.enum(['name', ...salesViewColumns]);
export const viewSchema = z.object({
  entity: z.enum(['customers', 'leads']),
  name,
  scope: z.enum(['personal', 'team']),
  search: z.string().max(150),
  status: z.enum(['', 'open', 'lost', 'won', 'active', 'inactive']),
  sort: z.enum(['name', 'newest', 'oldest', 'status']),
  columns: z.array(z.enum(salesViewColumns)).min(1).max(salesViewColumns.length),
  // Keep the original sort and ordered columns readable by older installations.
  layout: z
    .strictObject({
      version: z.literal(1),
      widths: z.partialRecord(salesSortField, z.int().min(96).max(480)),
      sortBy: salesSortField,
      sortDir: z.enum(['asc', 'desc']),
    })
    .optional(),
});
export type SalesView = z.infer<typeof viewSchema> & { id: string; userId: string };
export const bulkSchema = z.object({
  entity: z.enum(['customers', 'leads']),
  ids: z.array(id).min(1).max(200),
  action: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('assign'), ownerId: id.nullable() }),
    z.object({ kind: z.literal('tag'), tag: z.string().trim().min(1).max(50) }),
    z.object({ kind: z.literal('status'), status: z.enum(['open', 'lost', 'won', 'active', 'inactive']) }),
  ]),
  preview: z.record(id, z.string().length(64)).optional(),
});
export type BulkRequest = z.infer<typeof bulkSchema>;
export type BulkResult = {
  id: string;
  name: string;
  previous?: string | null;
  result: 'ready' | 'updated' | 'stale' | 'unavailable' | 'invalid';
  token?: string;
};
// A merge preview includes relationship counts and may move existing deals.
export const customerMergePermissions = [
  'workspace:manage',
  'customers:read',
  'customers:write',
  'leads:read',
  'leads:write',
  'projects:read',
  'expenses:read',
  'invoices:read',
  'payments:read',
  'contracts:read',
  'proposals:read',
  'estimates:read',
  'credit_notes:read',
  'tickets:read',
] as const;
export const mergeSchema = z.object({
  survivorId: id,
  duplicateId: id,
  fields: z.array(z.enum(['companyName', 'phone', 'website', 'email', 'taxId'])),
  preview: z.string().length(64).optional(),
});
export interface MergeReview {
  counts: Record<string, number>;
  blockers: string[];
  preview: string;
  merged: boolean;
}
type Identity = Pick<CustomerDto, 'companyName' | 'email' | 'phone' | 'taxId'>;
export function duplicateFields(a: Identity, b: Identity) {
  function normalize(x: Identity) {
    const clean = (s: string) =>
      s
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]/gu, '');
    const phone = x.phone.replace(/\D/g, '').replace(/^00/, '');
    return { email: x.email.trim().toLowerCase(), phone: phone.length >= 7 ? phone : '', companyName: clean(x.companyName), taxId: clean(x.taxId) };
  }
  const left = normalize(a),
    right = normalize(b);
  return (Object.keys(left) as (keyof Identity)[]).filter(k => left[k] && left[k] === right[k]);
}

export type SalesEntry =
  | { kind: 'deal'; deal: Opportunity }
  | { kind: 'target'; target: SalesTarget }
  | { kind: 'view'; view: SalesView }
  | { kind: 'rules'; rule: SalesRouting; cursors: Record<string, number>; revision: number }
  | { kind: 'assignment'; leadId: string; ownerId: string | null; reason: string; revision: number; at: string }
  | { kind: 'merge'; duplicateId: string; survivorId: string; actorId: string; at: string; fields: string[]; aliases: string[]; counts: Record<string, number> }
  | { kind: 'labels'; entity: 'customers' | 'leads'; recordId: string; tags: string[]; ownerId: string | null }
  | { kind: 'submission'; leadId: string; fingerprint: string };
export type EntriesOf<K extends SalesEntry['kind']> = Extract<SalesEntry, { kind: K }>;
export interface SalesOverview {
  access?: import('./record-access.js').RoleAccess;
  people: { id: string; name: string; leads: boolean; customers: boolean }[];
  teams: { id: string; name: string }[];
  deals: Opportunity[];
  targets: SalesTarget[];
  views: SalesView[];
  labels: EntriesOf<'labels'>[];
  aliases: EntriesOf<'merge'>[];
  routing: SalesRouting;
  assignments: EntriesOf<'assignment'>[];
}
export function periodEnd(start: string, period: SalesTarget['period']) {
  const end = new Date(start + 'T00:00:00Z');
  end.setUTCMonth(end.getUTCMonth() + (period === 'month' ? 1 : 3));
  return end.toISOString().slice(0, 10);
}
export function stageDurations(deal: Opportunity, now = Date.now()) {
  return deal.history.map((step, index) => {
    const end = deal.history[index + 1]?.at ?? deal.closedAt;
    return { ...step, days: Math.max(0, Math.floor(((end ? Date.parse(end) : now) - Date.parse(step.at)) / 86400000)) };
  });
}
export function weightedDealMinor(valueMinor: number, probability: number) {
  return Number((BigInt(valueMinor) * BigInt(probability) + 50n) / 100n);
}
export function forecast(deals: Opportunity[], stages: LeadStageDto[], target: SalesTarget, now = Date.now()) {
  const end = periodEnd(target.start, target.period);
  const rows = deals
    .filter(d => {
      const date = d.closedAt?.slice(0, 10) ?? d.expectedClose;
      return date >= target.start && date < end && d.currency === target.currency && d.ownerId === target.ownerId;
    })
    .map(d => {
      const probability = stages.find(s => s.id === d.stageId)?.probability ?? 0;
      const weightedMinor = weightedDealMinor(d.valueMinor, probability);
      const stageDays = stageDurations(d, now).at(-1)?.days ?? 0;
      return { ...d, weightedMinor, stageDays, probability };
    });
  const won = rows.filter(d => d.status === 'won'),
    lost = rows.filter(d => d.status === 'lost'),
    open = rows.filter(d => !d.closedAt);
  const total = (list: typeof rows) => list.reduce((n, d) => n + d.valueMinor, 0);
  return {
    rows,
    open: total(open),
    won: total(won),
    lost: total(lost),
    weighted: open.reduce((n, d) => n + d.weightedMinor, 0),
    winRate: won.length + lost.length ? won.length / (won.length + lost.length) : null,
    attainment: target.amountMinor ? total(won) / target.amountMinor : null,
  };
}

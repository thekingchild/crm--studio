import { z } from 'zod';
import type { Permission } from './constants.js';

export const goalKeys = ['revenue', 'collections', 'conversion', 'delivery', 'retention'] as const;
export type GoalKey = (typeof goalKeys)[number];
export type GoalMetric = GoalKey | 'myWins' | 'projectIncome' | 'departmentIncome';

export const goalPermissions = {
  revenue: ['invoices:read'],
  collections: ['payments:read'],
  conversion: ['leads:read'],
  delivery: ['projects:read'],
  retention: ['invoices:read', 'customers:read'],
  myWins: ['leads:read'],
  projectIncome: ['accounting:read', 'projects:read'],
  departmentIncome: ['accounting:read', 'projects:read'],
} satisfies Record<GoalMetric, Permission[]>;

const amount = z.number().int().nonnegative();
const percent = amount.max(10000);
export const monthlyGoalsSchema = z.strictObject({
  version: z.uuid(),
  targets: z.strictObject({ revenue: amount, collections: amount, conversion: percent, delivery: amount, retention: percent }).partial(),
});
export const goalEditSchema = z
  .strictObject({
    month: z.string().regex(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/),
    currency: z.string().regex(/^[A-Z]{3}$/),
    version: z.uuid().nullable(),
    key: z.enum(goalKeys),
    target: amount.nullable(),
  })
  .refine(input => input.target === null || monthlyGoalsSchema.shape.targets.safeParse({ [input.key]: input.target }).success);
export type GoalEdit = z.infer<typeof goalEditSchema>;

export interface DashboardGoal {
  key: GoalMetric;
  actual: number | null;
  target: number | null;
  sample?: { count: number; total: number };
}
export interface DashboardGoals {
  month: string;
  currency: string;
  version: string | null;
  today: string;
  previous: { from: string; to: string };
  monthEnd: string;
  manage: boolean;
  rows: DashboardGoal[];
  pendingPostings?: number;
}

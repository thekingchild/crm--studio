import { z } from 'zod';
import type { ExpenseDto } from './crm.js';

const bandSchema = z.object({
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/),
  fromMinor: z.number().int().nonnegative(),
  reviewHours: z.number().int().min(1).max(720),
  steps: z
    .array(z.object({ kind: z.enum(['user', 'role']), id: z.string().uuid() }))
    .min(1)
    .max(8),
});

export const expensePolicySchema = z
  .object({
    version: z.number().int().nonnegative(),
    bands: z.array(bandSchema).max(50),
  })
  .superRefine(({ bands }, ctx) => {
    const seen = new Set<string>();
    for (const band of bands) {
      const key = band.currency + '/' + band.fromMinor;
      if (seen.has(key)) ctx.addIssue({ code: 'custom', message: 'Each currency threshold must be unique' });
      seen.add(key);
    }
    for (const currency of new Set(bands.map(b => b.currency))) {
      if (!seen.has(currency + '/0')) ctx.addIssue({ code: 'custom', message: 'Add a band starting at zero for ' + currency });
    }
  });

export const delegateExpenseSchema = z.object({
  reviewToken: z.string().uuid(),
  delegateId: z.string().uuid(),
  reason: z.string().trim().min(1).max(500),
});

export type ExpensePolicy = z.infer<typeof expensePolicySchema>;
export type ExpenseBand = z.infer<typeof bandSchema>;
export interface ExpenseApproval {
  version: number;
  band: ExpenseBand;
  submitterId: string;
  approvedBy: string[];
  token: string;
  dueAt: string;
  delegateId: string | null;
  remindedAt?: string;
}
export interface ExpenseInbox {
  policy: ExpensePolicy;
  reviewers: { id: string; name: string; roleId: string; roleName: string }[];
  items: { expense: ExpenseDto; canDecide: boolean; delegateIds: string[]; unavailable: boolean }[];
}

import { z } from 'zod';

export const networkRange = z.union([z.cidrv4(), z.cidrv6()]).refine(s => !s.endsWith('/0'), 'Specify a narrower network.');
export const signInDraftSchema = z.strictObject({
  revision: z.int().nonnegative(),
  roleIds: z.array(z.uuid()).refine(ids => new Set(ids).size === ids.length),
  graceDays: z.int().min(0).max(30),
  networks: z.array(networkRange).max(64),
});
export const signInPolicySchema = z.strictObject({
  revision: z.int().nonnegative(),
  deadlines: z.record(z.uuid(), z.iso.datetime()),
  networks: z.array(networkRange).max(64),
  source: z.enum(['direct', 'proxy']).nullable(),
});
export type SignInPolicy = z.infer<typeof signInPolicySchema>;
export type SignInDraft = z.infer<typeof signInDraftSchema>;
export interface StaffSignIn {
  deadline: string;
  enrollmentRequired: boolean;
}
export interface SignInDirectory {
  policy: SignInPolicy;
  roles: { id: string; name: string }[];
  members: { id: string; name: string; roleId: string; enrolled: boolean; owner: boolean }[];
  connection: { address: string | null; peer: string | null; source: 'direct' | 'proxy' | null; problem: string | null };
}
export interface SignInPreview {
  ticket: string;
  affected: number;
  unenrolled: number;
  blocked: number;
  deadlines: Record<string, string>;
  problems: string[];
}

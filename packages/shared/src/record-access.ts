import { z } from 'zod';

export const recordScopes = ['all', 'own', 'team', 'department'] as const;
export const customerPolicyFields = [
  'email',
  'phone',
  'whatsappPhone',
  'website',
  'taxId',
  'billingAddress',
  'shippingAddress',
  'notes',
  'customFields',
] as const;
export const dealPolicyFields = ['valueMinor', 'lossReason'] as const;
export const accessFields = [...customerPolicyFields, ...dealPolicyFields] as const;
export type AccessField = (typeof accessFields)[number];
export const roleAccessSchema = z.strictObject({
  customers: z.enum(recordScopes),
  opportunities: z.enum(recordScopes),
  fields: z.partialRecord(z.enum(accessFields), z.enum(['hidden', 'readOnly'])),
});
export const recordPolicySchema = z.strictObject({
  revision: z.int().nonnegative(),
  rules: z.record(z.uuid(), roleAccessSchema),
  departments: z.record(z.uuid(), z.string().trim().min(1).max(80)),
});
export type RoleAccess = z.infer<typeof roleAccessSchema>;
export type RecordPolicy = z.infer<typeof recordPolicySchema>;
export const emptyRecordPolicy: RecordPolicy = { revision: 0, rules: {}, departments: {} };
export function readRecordPolicy(settings: Record<string, unknown> | null) {
  return settings?.recordAccess === undefined ? emptyRecordPolicy : recordPolicySchema.parse(settings.recordAccess);
}
export interface RecordDirectory {
  policy: RecordPolicy;
  roles: { id: string; name: string }[];
  staff: { id: string; name: string }[];
  teams: { id: string; name: string; memberIds: string[] }[];
}

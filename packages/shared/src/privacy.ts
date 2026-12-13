import { z } from 'zod';

const age = z.int().min(1).max(36500).nullable();
export const privacyPeriods = z.strictObject({ contacts: age, registrations: age });
const kind = z.enum(['export', 'erase']);
const identity = z.enum(['verified_channel', 'in_person']);
const reason = z.enum(['dispute', 'legal', 'investigation']);
const target = { contactId: z.uuid() };
const ticket = z.string().min(1).max(100);
const id = z.uuid();
export const privacyAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('preview'), ...target, kind }),
  z.strictObject({ action: z.literal('submit'), ...target, kind, identity, ticket }),
  z.strictObject({ action: z.literal('review'), id }),
  z.strictObject({ action: z.literal('approve'), id, ticket, confirmed: z.literal(true) }),
  z.strictObject({ action: z.literal('reject'), id }),
  z.strictObject({ action: z.literal('hold'), ...target, reason: reason.nullable(), revision: z.int().nonnegative() }),
  z.strictObject({ action: z.literal('forecast'), periods: privacyPeriods }),
  z.strictObject({ action: z.literal('policy'), periods: privacyPeriods, ticket }),
]);
export type PrivacyAction = z.infer<typeof privacyAction>;
export type PrivacyPeriods = z.infer<typeof privacyPeriods>;
export type PrivacyReason = z.infer<typeof reason>;
export type PrivacyIdentity = z.infer<typeof identity>;
export type PrivacyKind = z.infer<typeof kind>;
export const privacyState = z.object({
  revision: z.int().nonnegative().default(0),
  periods: privacyPeriods.default({ contacts: null, registrations: null }),
  approvedBy: z.uuid().optional(),
  approvedAt: z.iso.datetime().optional(),
  holds: z.array(z.object({ ...target, reason, by: z.uuid(), at: z.iso.datetime() })).default([]),
  requests: z
    .array(
      z.object({
        id,
        ...target,
        kind,
        identity,
        submittedBy: id,
        submittedAt: z.iso.datetime(),
        fingerprint: z.string().optional(),
        status: z.enum(['pending', 'completed', 'rejected', 'cancelled']),
        reviewedBy: id.optional(),
        reviewedAt: z.iso.datetime().optional(),
      }),
    )
    .default([]),
});
export type PrivacyState = z.infer<typeof privacyState>;
export interface PrivacyDirectory extends PrivacyState {
  contacts: { id: string; label: string }[];
  due: string[];
}
export interface PrivacyPreview {
  contactId: string;
  kind: PrivacyKind;
  held: boolean;
  registrations: number;
  recipients: number;
  sessions: number;
  magicLinks: number;
  invoices: { id: string; invoiceNumber: string }[];
  ticket: string;
}
export interface PrivacyForecast {
  contacts: number;
  registrations: number;
  held: number;
  due: string[];
  ticket: string;
}

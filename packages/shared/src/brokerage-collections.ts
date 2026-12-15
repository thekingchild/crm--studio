import { z } from 'zod';
import { localDay } from './localization.js';

const timestamp = z.iso.datetime({ offset: true });
const ref = z.string().trim().min(3).max(180);
const version = { requestId: z.uuid(), setupRevision: z.int().positive(), revision: z.int().nonnegative() };
const update = { ...version, collectionId: z.uuid() };
const evidence = { at: timestamp, evidence: ref };
const eligibility = { policyId: z.uuid(), policyRevision: z.int().positive() };
const timingSchema = z.strictObject({
  receivedAt: timestamp,
  coverEffectiveOn: z.iso.date().nullable(),
  coverDueOn: z.iso.date().nullable(),
  holidays: z.array(z.iso.date()).max(366),
});
export const bankProofSchema = z.strictObject({
  amountMinor: z.int().positive(),
  valueDate: z.iso.date(),
  reference: ref,
  proof: ref,
  timing: timingSchema,
});
export const collectionCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({ ...version, action: z.literal('recordProof'), placement: z.strictObject(eligibility).nullable(), bank: bankProofSchema }),
  z.strictObject({ ...update, action: z.literal('verify'), verification: ref }),
  z.strictObject({ ...update, action: z.literal('allocate'), ...eligibility }),
  z.strictObject({ ...update, action: z.literal('review'), recipientId: z.uuid() }),
  z.strictObject({ ...update, action: z.literal('dispatch'), channel: z.enum(['email', 'courier', 'hand']), ...evidence }),
  z.strictObject({ ...update, action: z.literal('failed'), ...evidence }),
  z.strictObject({ ...update, action: z.literal('delivered'), ...evidence }),
]);
export type CollectionCommand = z.infer<typeof collectionCommandSchema>;
export type Timing = z.infer<typeof timingSchema>;

// Rehearsal convention only. Count from the day after the latest applicable
// date in the workspace zone. Neither a payment due date nor a receipt proves cover.
export function collectionDeadlines(input: Timing, timezone: string) {
  const receipt = new Date(input.receivedAt);
  const receivedOn = localDay(receipt, timezone);
  const anchor = [receivedOn, input.coverEffectiveOn ?? '', input.coverDueOn ?? ''].sort().at(-1)!;
  const holidays = new Set(input.holidays);
  const day = new Date(anchor + 'T00:00:00Z');
  const calendar = new Date(day.valueOf() + 30 * 86400000).toISOString().slice(0, 10);
  for (let count = 0; count < 20;) {
    day.setUTCDate(day.getUTCDate() + 1);
    if (day.getUTCDay() !== 0 && day.getUTCDay() !== 6 && !holidays.has(day.toISOString().slice(0, 10))) count++;
  }
  const working = day.toISOString().slice(0, 10);
  return {
    noticeDueAt: new Date(receipt.valueOf() + 48 * 3600000).toISOString(),
    timezone,
    anchor,
    calendar,
    working,
    alertOn: working < calendar ? working : calendar,
    missingCoverDates: !input.coverEffectiveOn || !input.coverDueOn,
  };
}
export const noticeEntrySchema = z.strictObject({
  action: z.enum(['review', 'dispatch', 'failed', 'delivered']),
  at: timestamp,
  evidence: ref.optional(),
  channel: z.enum(['email', 'courier', 'hand']).optional(),
  recipientId: z.uuid(),
  recipient: z.string().max(512),
});
export type NoticeEntry = z.infer<typeof noticeEntrySchema>;
export interface CollectionView {
  id: string;
  revision: number;
  policyId: string | null;
  amountMinor: number;
  allocatedMinor: number;
  reviewMinor: number;
  timing: Timing;
  valueDate: string;
  reference?: string;
  proof?: string;
  verification?: string;
  verifiedAt?: string;
  receipt?: string;
  credit?: string;
  remainingMinor?: number;
  owner: string;
  escalateTo: string;
  escalated: boolean;
  lateVerification: boolean;
  missed: boolean;
  remittanceAlert: boolean;
  insurerSettled: boolean;
  reversed?: boolean;
  deadlines: ReturnType<typeof collectionDeadlines>;
  state: 'pending' | 'unmatched' | 'reviewOnly' | 'prepared' | NoticeEntry['action'];
  log: NoticeEntry[];
}
export function collectionTotals(rows: CollectionView[], policyId: string) {
  const matches = rows.filter(r => r.policyId === policyId && !r.reversed);
  return {
    received: matches.reduce((sum, r) => sum + r.allocatedMinor, 0),
    pending: matches.some(r => r.state === 'pending'),
    notices: matches.filter(r => r.credit).length,
    outstanding: matches.filter(r => r.credit && r.state !== 'delivered').length,
  };
}

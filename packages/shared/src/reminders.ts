import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';

export const reminderScopes = { personal: 'reminders:personal', team: 'reminders:team', user: 'reminders:assign', workspace: 'reminders:workspace' } as const;
export const reminderCategories = [
  'General',
  'Appointments',
  'Projects',
  'Bills',
  'Documents',
  'Birthdays',
  'Travel',
  'Training',
  'Health',
  'Habits',
  'Vacation',
  'Renewals',
] as const;
export const reminderFields = {
  subscriptionId: z.uuid().optional().describe('Follow this subscription’s next scheduled bill. Personal reminders only.'),
  webhook: z.boolean().optional().describe('Opt in to signed reminder webhooks. Never includes notes or title.'),
  title: z
    .string()
    .trim()
    .min(1)
    .max(150)
    .regex(/^[^\r\n]+$/),
  notes: z.string().trim().max(2000).default(''),
  kind: z.enum(['reminder', 'event', 'meeting', 'countdown']).default('reminder'),
  category: z.enum(reminderCategories).default('General'),
  audience: z.enum(['personal', 'team', 'user', 'workspace']).default('personal'),
  targetId: z.uuid().nullable().default(null).describe('Required for a team or another staff member'),
  start: z
    .string()
    .regex(/^20\d\d-\d\d-\d\dT\d\d:\d\d$/)
    .describe('Local YYYY-MM-DDTHH:mm'),
  timezone: z
    .string()
    .max(80)
    .regex(/^[A-Za-z][A-Za-z0-9_+\-/]*$/)
    .describe('IANA timezone'),
  repeat: z.enum(['once', 'daily', 'weekly', 'monthly', 'yearly']).default('once'),
  until: z.iso.date().nullable().default(null),
  leads: z
    .array(
      z
        .number()
        .int()
        .min(0)
        .max(365 * 1440),
    )
    .min(1)
    .max(10)
    .default([0])
    .describe('Minutes before each occurrence. 0 means on time. Whole days preserve local time.'),
  email: z.boolean().default(false),
};
export const reminderSchema = z.strictObject(reminderFields).superRefine((d, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: 'custom', message });
  if ((d.audience === 'team' || d.audience === 'user') !== !!d.targetId) issue('Choose a valid recipient.');
  if (d.subscriptionId && (d.audience !== 'personal' || d.repeat !== 'once')) issue('Renewal reminders use the billing schedule and must be personal.');
  if (d.until && (d.repeat === 'once' || d.until < d.start.slice(0, 10))) issue('Choose an end date on or after the first occurrence.');
  if (new Set(d.leads).size !== d.leads.length) issue('Choose distinct alert times.');
  try {
    const start = Temporal.PlainDateTime.from(d.start);
    if (!start.toZonedDateTime(d.timezone).toPlainDateTime().equals(start)) issue('That time does not exist on this date. Choose a different time.');
  } catch {
    issue('Check the date, time and time zone.');
  }
});
export type ReminderInput = z.infer<typeof reminderSchema>;
export interface ReminderDto extends ReminderInput {
  onHold?: boolean;
  id: string;
  revision: number;
  authorId: string | null;
  authorName: string;
  audienceName: string;
  voided: boolean;
  canManage: boolean;
  nextAt: string | null;
  lastAt: string | null;
  nextAlert: string | null;
}
export interface ReminderList {
  reminders: ReminderDto[];
  teams: { id: string; name: string }[];
  users: { id: string; name: string }[];
}

// Always add to the original civil date. Jan 31 → Feb 28 → Mar 31.
export function occurrences(d: ReminderInput, from: number, through: number, limit = 400) {
  const anchor = Temporal.PlainDateTime.from(d.start);
  const first = Temporal.Instant.fromEpochMilliseconds(from).toZonedDateTimeISO(d.timezone).toPlainDate();
  const days = anchor.toPlainDate().until(first).days;
  const months = (first.year - anchor.year) * 12 + first.month - anchor.month;
  const skip = { once: 0, daily: days, weekly: Math.floor(days / 7), monthly: months, yearly: first.year - anchor.year };
  const dates: number[] = [];
  for (let i = Math.max(0, skip[d.repeat] - 1); dates.length < limit; i++) {
    const local = anchor.add({ once: { days: 0 }, daily: { days: i }, weekly: { weeks: i }, monthly: { months: i }, yearly: { years: i } }[d.repeat]);
    if (d.until && local.toPlainDate().toString() > d.until) break;
    const at = local.toZonedDateTime(d.timezone).epochMilliseconds;
    if (at > through) break;
    if (at >= from) dates.push(at);
    if (d.repeat === 'once') break;
  }
  return dates;
}

// Look back just over one interval from the inclusive end, even for long-running daily series.
export function lastOccurrence(d: ReminderInput) {
  const end = d.until ?? d.start.slice(0, 10);
  const lookback = { once: 0, daily: 1, weekly: 7, monthly: 31, yearly: 366 }[d.repeat];
  return occurrences(d, Date.parse(end) - (lookback + 1) * 86400000, Date.parse(end) + 2 * 86400000).at(-1);
}

export function nextNotice(d: ReminderInput, from: number) {
  let at = Infinity;
  let events: number[] = [];
  for (const lead of d.leads) {
    const shift = lead * 60000;
    // Allow for DST around both ends of a calendar-day lead.
    for (const event of occurrences(d, from + shift - 2 * 86400000, Infinity, 6)) {
      const notice =
        lead % 1440 === 0
          ? Temporal.Instant.fromEpochMilliseconds(event)
              .toZonedDateTimeISO(d.timezone)
              .subtract({ days: lead / 1440 }).epochMilliseconds
          : event - shift;
      if (notice < from) continue;
      if (notice < at) {
        events = [];
        at = notice;
      }
      if (notice === at) events.push(event);
      break;
    }
  }
  return events.length ? { at, events: events.sort((a, b) => a - b) } : null;
}

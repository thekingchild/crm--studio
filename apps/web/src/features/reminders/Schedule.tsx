import { useQuery } from '@tanstack/react-query';
import {
  AlarmClock,
  Bell,
  BriefcaseBusiness,
  Cake,
  CalendarClock,
  CalendarDays,
  CircleDollarSign,
  FileText,
  GraduationCap,
  HeartPulse,
  Plane,
  RefreshCw,
  Sunset,
  Target,
} from 'lucide-react';
import { localDay, occurrences, reminderScopes, type ReminderDto, type ReminderInput, type ReminderList } from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';
import './reminders.css';

export const labels = { personal: 'Just me', team: 'My team', user: 'Staff member', workspace: 'Everyone' };
export const categories = {
  General: [Bell, 'accent'],
  Appointments: [CalendarDays, 'blue'],
  Projects: [BriefcaseBusiness, 'violet'],
  Bills: [CircleDollarSign, 'amber'],
  Documents: [FileText, 'teal'],
  Birthdays: [Cake, 'rose'],
  Travel: [Plane, 'blue'],
  Training: [GraduationCap, 'orange'],
  Health: [HeartPulse, 'red'],
  Habits: [Target, 'green'],
  Vacation: [Sunset, 'orange'],
  Renewals: [RefreshCw, 'teal'],
} as const;
export function CategoryIcon({ name }: { name: ReminderInput['category'] }) {
  const [Icon, tone] = categories[name];
  return (
    <span className="rem-icon" style={{ color: 'var(--' + tone + ')' }}>
      <Icon size={17} />
    </span>
  );
}
export const when = (instant: string | number, zone: string) =>
  new Date(instant).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: zone });
export const offset = (n: number) => (!n ? 'On time' : n % 1440 === 0 ? n / 1440 + 'd' : n % 60 === 0 ? n / 60 + 'h' : n + 'm');
export function useSchedule(enabled = true) {
  const { session, can } = useAuth();
  const visible = Object.values(reminderScopes).some(can);
  const query = useQuery({
    queryKey: ['reminders', session?.workspace.id, session?.user.id, session?.user.role.permissions],
    enabled: enabled && visible,
    queryFn: ({ signal }) => apiFetch<ReminderList>('/api/v1/reminders', { signal }),
    gcTime: 0,
    refetchInterval: 60000,
    retry: false,
  });
  return { ...query, visible, zone: session?.user.timezone || 'UTC' };
}
export function inRange(rows: ReminderDto[], from: number, to: number) {
  return rows.flatMap(r => (r.voided || r.onHold ? [] : occurrences(r, from, to).map(at => ({ r, at })))).sort((a, b) => a.at - b.at);
}
export function useCalendarReminders(first: Date, enabled: boolean) {
  const { data, zone } = useSchedule(enabled);
  const calendar = new Map<string, ReminderDto[]>();
  if (enabled && data) {
    for (const { r, at } of inRange(data.reminders, +first - 86400000, +first + 43 * 86400000)) {
      const day = localDay(new Date(at), zone);
      calendar.set(day, [...(calendar.get(day) ?? []), r]);
    }
  }
  return calendar;
}
export function DashboardReminders({ go }: { go: (route: string, params?: Record<string, string>) => void }) {
  const { data, visible, zone } = useSchedule();
  if (!visible || !data) return null;
  const upcoming = data.reminders.filter(r => !r.voided && r.nextAt).slice(0, 3);
  return (
    <section className="panel rem-dash" aria-label="Upcoming reminders">
      <button type="button" className="row" onClick={() => go('reminders')}>
        <CalendarClock size={17} color="var(--accent)" />
        <strong>Upcoming reminders</strong>
      </button>
      {upcoming.map(r => (
        <button type="button" className="rem-dash-link" key={r.id} onClick={() => go('reminders', { id: r.id })}>
          <span className="trunc">{r.title}</span>
          <small>{when(r.nextAt!, zone)}</small>
        </button>
      ))}
      <button type="button" className="btn btn-secondary btn-sm" onClick={() => go('reminders', { new: '1' })}>
        <AlarmClock size={14} /> New reminder
      </button>
    </section>
  );
}

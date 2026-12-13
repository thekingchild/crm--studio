import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { CalendarClock } from 'lucide-react';
import { reportScheduleSchema, type ReportSchedule, type ReportScheduleDetails, type SavedReport } from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';
import { useToast } from '../../components/ui.js';
import { useAuth } from '../auth/AuthContext.js';

const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const zones = Intl.supportedValuesOf?.('timeZone') ?? [];
function localTime(at: string, timeZone: string) {
  return new Date(at).toLocaleString(undefined, { timeZone, dateStyle: 'medium', timeStyle: 'short' }) + ' · ' + timeZone;
}

export function ReportDeliveryPanel({ report }: { report: SavedReport }) {
  const { session } = useAuth();
  const url = '/api/v1/reports/custom/saved/' + report.id + '/schedule';
  const details = useQuery({
    queryKey: ['reports', 'delivery', session?.workspace.id, session?.user.id, report.id, report.revision],
    queryFn: () => apiFetch<ReportScheduleDetails>(url + '?revision=' + report.revision),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: 'always',
  });
  const schedule = details.data?.schedule;
  const subtitle = schedule
    ? schedule.outdated
      ? 'Review changes'
      : schedule.nextAt
        ? 'Next delivery · ' + localTime(schedule.nextAt, schedule.config.timezone)
        : 'Paused'
    : 'Set up email delivery';
  return (
    <section className="panel">
      <details className="report-delivery">
        <summary>
          <CalendarClock size={16} /> Scheduled delivery {details.isSuccess && <span className="muted">{subtitle}</span>}
        </summary>
        {details.isPending && <p role="status">Loading schedule…</p>}
        {details.isError && <p role="alert">{details.error.message}</p>}
        {details.isSuccess && session && (
          <DeliveryForm
            key={schedule?.version ?? 'new'}
            data={details.data}
            url={url}
            revision={report.revision}
            userId={session.user.id}
            timezone={session.workspace.timezone}
            reload={async () => {
              await details.refetch();
            }}
          />
        )}
        <button type="button" className="btn btn-ghost btn-sm" disabled={details.isFetching} onClick={() => void details.refetch()}>
          Refresh delivery status
        </button>
      </details>
    </section>
  );
}

function DeliveryForm({
  data: { recipients, schedule },
  url,
  revision,
  userId,
  timezone,
  reload,
}: {
  data: ReportScheduleDetails;
  url: string;
  revision: string;
  userId: string;
  timezone: string;
  reload: () => Promise<void>;
}) {
  const { toast } = useToast();
  const [config, setConfig] = useState<ReportSchedule>(
    () =>
      schedule?.config ?? {
        timezone: timezone || 'UTC',
        cadence: 'weekly',
        weekday: 1,
        monthDay: 1,
        time: '09:00',
        recipientIds: [userId],
        format: 'xlsx',
        paused: false,
      },
  );
  const update = (values: Partial<ReportSchedule>) => setConfig({ ...config, ...values });
  const save = useMutation({
    mutationFn: (pause: boolean) =>
      apiFetch(url, {
        method: 'PUT',
        body: JSON.stringify({ revision, version: schedule?.version ?? null, config: { ...(pause ? schedule?.config : config), paused: pause } }),
      }),
    onSuccess: async (_, pause) => {
      await reload();
      toast(pause ? 'Delivery paused' : 'Delivery scheduled');
    },
  });
  const unavailable = config.recipientIds.filter(id => !recipients.some(r => r.id === id));
  const disabled = save.isPending || unavailable.length > 0 || !reportScheduleSchema.safeParse(config).success;
  return (
    <div className="col" style={{ gap: 14, marginBlock: 12 }}>
      <div className="muted">
        Each email links to the latest export for the saved issue dates. Recipients must sign in. Links expire within 24 hours. Editing the report or schedule
        revokes previous links.
      </div>
      {schedule?.outdated && <div role="status">The report changed. Review the recipients and save the schedule to restart delivery.</div>}
      <fieldset className="custom-fields" disabled={save.isPending}>
        <label className="field">
          <span className="label">Frequency</span>
          <select className="input" value={config.cadence} onChange={e => update({ cadence: e.target.value as ReportSchedule['cadence'] })}>
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
            <option value="monthly">Monthly</option>
          </select>
        </label>
        {config.cadence === 'weekly' && (
          <label className="field">
            <span className="label">Day of week</span>
            <select className="input" value={config.weekday} onChange={e => update({ weekday: Number(e.target.value) })}>
              {weekdays.map((day, i) => (
                <option key={day} value={i}>
                  {day}
                </option>
              ))}
            </select>
          </label>
        )}
        {config.cadence === 'monthly' && (
          <label className="field">
            <span className="label">Day of month</span>
            <select className="input" value={config.monthDay} onChange={e => update({ monthDay: Number(e.target.value) })}>
              {Array.from({ length: 28 }, (_, i) => (
                <option key={i}>{i + 1}</option>
              ))}
            </select>
          </label>
        )}
        <label className="field">
          <span className="label">Delivery time</span>
          <input type="time" className="input" required value={config.time} onChange={e => update({ time: e.target.value })} />
        </label>
        <label className="field">
          <span className="label">Time zone</span>
          <input className="input" list="report-timezones" value={config.timezone} onChange={e => update({ timezone: e.target.value })} />
          <datalist id="report-timezones">
            {[...new Set(['UTC', timezone, ...zones])].map(zone => (
              <option key={zone} value={zone} />
            ))}
          </datalist>
        </label>
        <label className="field">
          <span className="label">Download format</span>
          <select className="input" value={config.format} onChange={e => update({ format: e.target.value as ReportSchedule['format'] })}>
            <option value="xlsx">Excel (XLSX)</option>
            <option value="csv">CSV</option>
            <option value="pdf">PDF</option>
          </select>
        </label>
      </fieldset>
      <fieldset className="custom-measures" disabled={save.isPending}>
        <legend className="label">Recipients · Select up to 25 staff with access to this report</legend>
        {recipients.map(({ id, name }) => (
          <label key={id}>
            <input
              type="checkbox"
              checked={config.recipientIds.includes(id)}
              onChange={e => update({ recipientIds: e.target.checked ? [...config.recipientIds, id] : config.recipientIds.filter(v => v !== id) })}
            />
            {name}
            {id === userId ? ' (you)' : ''}
          </label>
        ))}
      </fieldset>
      {unavailable.length > 0 && (
        <div role="alert">
          Some recipients no longer have access.{' '}
          <button className="btn btn-secondary btn-sm" onClick={() => update({ recipientIds: config.recipientIds.filter(id => !unavailable.includes(id)) })}>
            Remove unavailable recipients
          </button>
        </div>
      )}
      {!reportScheduleSchema.safeParse(config).success && <div role="alert">Choose a valid time, time zone and 1–25 recipients.</div>}
      {schedule?.last && (
        <div>
          Last run · {localTime(schedule.last.at, schedule.config.timezone)}
          <ul>
            {Object.entries(schedule.last.statuses).map(([id, status]) => (
              <li key={id}>
                {recipients.find(r => r.id === id)?.name ?? 'Unavailable staff member'} · {status}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="custom-actions">
        <button className="btn btn-primary" disabled={disabled} onClick={() => save.mutate(false)}>
          {schedule?.config.paused ? 'Resume delivery' : 'Save schedule'}
        </button>
        {schedule?.nextAt && (
          <button className="btn btn-secondary" disabled={save.isPending} onClick={() => save.mutate(true)}>
            Pause delivery
          </button>
        )}
      </div>
      {save.isError && <p role="alert">{save.error.message}</p>}
    </div>
  );
}

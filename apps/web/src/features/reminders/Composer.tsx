import { useState } from 'react';
import { BellRing, CalendarDays, Check, ChevronDown, Clock3, Mail, Repeat2, Users, X } from 'lucide-react';
import { localDay, reminderCategories, reminderScopes, reminderSchema, type ReminderInput, type ReminderList } from '@crm-studio/shared';
import { ModalSurface } from '../../components/ModalSurface.js';
import { useAuth } from '../auth/AuthContext.js';
import { CategoryIcon, labels, offset } from './Schedule.js';

export function shiftDay(day: string, n: number) {
  return new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10);
}
function suggestion(title: string, zone: string) {
  const match = /^(.+?)\s+(today|tomorrow)(?: at)? (\d{1,2})(?::([0-5]\d))?\s*(am|pm)?$/i.exec(title.trim());
  if (!match) return;
  const [, name, day, h, m, suffix] = match;
  const hour = Number(h);
  if (suffix ? hour > 12 || hour < 1 : hour > 23) return;
  const time = (suffix ? (hour % 12) + (suffix.toLowerCase() === 'pm' ? 12 : 0) : hour).toString().padStart(2, '0') + ':' + (m || '00');
  return { title: name!, start: shiftDay(localDay(new Date(), zone), day!.toLowerCase() === 'today' ? 0 : 1) + 'T' + time };
}
export function Composer({
  initial,
  data,
  mode,
  close,
  submit,
  error,
  busy,
}: {
  initial: ReminderInput;
  data: ReminderList;
  mode: 'create' | 'edit' | 'duplicate';
  close: () => void;
  submit: (d: ReminderInput, again: boolean) => void;
  error: string;
  busy: boolean;
}) {
  const { can } = useAuth();
  const [draft, setDraft] = useState(initial);
  const [more, setMore] = useState(!!initial.notes);
  const [validation, setValidation] = useState('');
  const update = (patch: Partial<ReminderInput>) => {
    setValidation('');
    setDraft({ ...draft, ...patch });
  };
  const suggest = draft.subscriptionId ? null : suggestion(draft.title, draft.timezone);
  const title = mode === 'edit' ? 'Edit reminder' : mode === 'duplicate' ? 'Duplicate reminder' : 'New reminder';
  const [date, time] = draft.start.split('T');
  const choices = draft.audience === 'team' ? data.teams : data.users;
  const send = (again: boolean) => {
    const result = reminderSchema.safeParse(draft);
    if (!result.success) {
      setValidation(result.error.issues[0]?.message || 'Check the schedule.');
      return;
    }
    submit(result.data, again);
  };
  return (
    <ModalSurface className="rem-dialog" label={title} close={close}>
      <form
        onSubmit={e => {
          e.preventDefault();
          send(false);
        }}
      >
        <header>
          <strong>{title}</strong>
          <button className="ibtn" type="button" aria-label="Close" onClick={close}>
            <X size={17} />
          </button>
        </header>
        <div className="rem-body">
          <div className="rem-picker">
            {(['reminder', 'meeting', 'event', 'countdown'] as const).map(k => (
              <button type="button" aria-pressed={draft.kind === k} key={k} onClick={() => update({ kind: k })}>
                {k}
              </button>
            ))}
          </div>
          <div className="rem-title">
            <CategoryIcon name={draft.category} />
            <input
              data-initial-focus
              aria-label="Title"
              placeholder="e.g. Renew insurance tomorrow at 3pm"
              value={draft.title}
              maxLength={150}
              required
              onChange={e => update({ title: e.target.value })}
              onKeyDown={e => {
                if (e.key === 'Tab' && suggest && !e.shiftKey) update(suggest);
              }}
            />
          </div>
          {suggest && (
            <button type="button" className="link" onClick={() => update(suggest)}>
              Use {suggest.start.replace('T', ' at ')} · Tab
            </button>
          )}
          <div className="rem-controls">
            <label>
              <span>
                <CalendarDays /> Date
              </span>
              <input
                className="input"
                aria-label="Date"
                required
                disabled={!!draft.subscriptionId}
                type="date"
                value={date}
                onChange={e => update({ start: e.target.value + 'T' + time })}
              />
            </label>
            <label>
              <span>
                <Clock3 /> Time
              </span>
              <input className="input" aria-label="Time" required type="time" value={time} onChange={e => update({ start: date + 'T' + e.target.value })} />
            </label>
            <label>
              <span>
                <Repeat2 /> Repeat
              </span>
              <select
                className="input"
                aria-label="Repeat"
                disabled={!!draft.subscriptionId}
                value={draft.repeat}
                onChange={e => update({ repeat: e.target.value as ReminderInput['repeat'], until: null })}
              >
                {['once', 'daily', 'weekly', 'monthly', 'yearly'].map(r => (
                  <option key={r} value={r}>
                    {r === 'once' ? 'Once' : r[0]!.toUpperCase() + r.slice(1)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="rem-controls">
            <label>
              <span>
                <Users /> Who
              </span>
              <select
                className="input"
                aria-label="Who"
                disabled={!!draft.subscriptionId}
                value={draft.audience}
                onChange={e => update({ audience: e.target.value as ReminderInput['audience'], targetId: null })}
              >
                {(Object.keys(labels) as Array<keyof typeof labels>)
                  .filter(a => can(reminderScopes[a]))
                  .map(a => (
                    <option key={a} value={a}>
                      {labels[a]}
                    </option>
                  ))}
              </select>
            </label>
            {(draft.audience === 'team' || draft.audience === 'user') && (
              <label>
                <span>Recipient</span>
                <select className="input" required value={draft.targetId ?? ''} onChange={e => update({ targetId: e.target.value || null })}>
                  <option value="">{choices.length ? 'Choose…' : 'None available'}</option>
                  {choices.map(c => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {draft.repeat !== 'once' && (
              <label>
                <span>Ends on (optional)</span>
                <input className="input" type="date" min={date} value={draft.until ?? ''} onChange={e => update({ until: e.target.value || null })} />
              </label>
            )}
          </div>
          {draft.subscriptionId && (
            <p className="muted">
              Personal renewal alert · The date follows the next scheduled bill automatically. If billing pauses, alerts pause too. Choose the local time and
              how much notice you need.
            </p>
          )}
          <div className="rem-caption">
            <span>
              <BellRing /> Notify before
            </span>
            <label>
              <input type="checkbox" checked={draft.email} onChange={e => update({ email: e.target.checked })} />
              <Mail /> Email too
            </label>
          </div>
          <label className="rem-hook">
            <input type="checkbox" checked={draft.webhook ?? false} onChange={e => update({ webhook: e.target.checked })} /> Send timing and status to workspace
            webhooks
          </label>
          <div className="rem-leads" role="group" aria-label="Alert times">
            {[...new Set([0, 15, 60, ...[1, 3, 7, 15, 30, 60, 90].map(n => n * 1440), ...draft.leads])]
              .sort((a, b) => a - b)
              .map(n => {
                const on = draft.leads.includes(n);
                return (
                  <button
                    key={n}
                    type="button"
                    aria-pressed={on}
                    onClick={() => update({ leads: on ? draft.leads.filter(v => v !== n) : [...draft.leads, n] })}
                  >
                    {on && <Check size={12} />}
                    {offset(n)}
                  </button>
                );
              })}
          </div>
          <strong className="rem-caption">Category</strong>
          <div className="rem-categories">
            {reminderCategories.map(name => (
              <button key={name} type="button" aria-pressed={draft.category === name} onClick={() => update({ category: name })}>
                <CategoryIcon name={name} />
                {name}
              </button>
            ))}
          </div>
          <button className="rem-caption" aria-expanded={more} type="button" onClick={() => setMore(!more)}>
            <span>
              <ChevronDown /> Notes &amp; time zone
            </span>
            {draft.timezone}
          </button>
          {more && (
            <>
              <textarea
                aria-label="Notes"
                maxLength={2000}
                className="input"
                placeholder="Location, agenda or details"
                rows={3}
                value={draft.notes}
                onChange={e => update({ notes: e.target.value })}
              />
              <label>
                Time zone
                <select className="input" value={draft.timezone} onChange={e => update({ timezone: e.target.value })}>
                  {[...new Set([draft.timezone, 'UTC', ...Intl.supportedValuesOf('timeZone')])].map(zone => (
                    <option key={zone}>{zone}</option>
                  ))}
                </select>
              </label>
            </>
          )}
        </div>
        {(error || validation) && (
          <p className="rem-warning" role="alert">
            {validation || error}
          </p>
        )}
        <footer>
          <button type="button" className="btn btn-secondary" onClick={close}>
            Cancel
          </button>
          {!draft.subscriptionId && mode === 'create' && (
            <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => send(true)}>
              Save &amp; new
            </button>
          )}
          <button className="btn btn-primary" disabled={busy}>
            {busy ? 'Saving…' : mode === 'edit' ? 'Save changes' : 'Save'}
          </button>
        </footer>
      </form>
    </ModalSurface>
  );
}

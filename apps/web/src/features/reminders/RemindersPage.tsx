import { useState } from 'react';
import {
  ArrowDownUp,
  Ban,
  Bell,
  BellRing,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Mail,
  Pencil,
  Plus,
  Repeat2,
  RotateCcw,
  Search,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { localDay, reminderCategories, reminderFields, reminderScopes, toCsv, type ReminderDto, type ReminderInput } from '@crm-studio/shared';
import { ModalSurface } from '../../components/ModalSurface.js';
import { useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';
import { Composer, shiftDay } from './Composer.js';
import { CategoryIcon, inRange, labels, offset, useSchedule, when } from './Schedule.js';

type Mode = 'edit' | 'create' | 'duplicate';
type Editor = { mode: Mode; source?: ReminderDto; initial: ReminderInput; key: number };
const dayMs = 86400000;
function longDay(day: string) {
  return new Date(day).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
}
export function downloadCsv(name: string, headers: string[], rows: (string | number | null)[][]) {
  const a = document.createElement('a');
  a.download = name + '.csv';
  a.href = URL.createObjectURL(new Blob([toCsv(headers, rows)], { type: 'text/csv;charset=utf-8' }));
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function Month({ zone, today, selected, rows, pick }: { zone: string; today: string; selected: string; rows: ReminderDto[]; pick: (s: string) => void }) {
  const [cursor, setCursor] = useState(today.slice(0, 7) + '-01');
  const month = new Date(cursor);
  const move = (delta: number) => setCursor(new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + delta, 1)).toISOString().slice(0, 10));
  const start = shiftDay(cursor, -((month.getUTCDay() + 6) % 7));
  const dates = new Set(inRange(rows, Date.parse(start) - dayMs, Date.parse(start) + 43 * dayMs).map(({ at }) => localDay(new Date(at), zone)));
  return (
    <div className="panel rem-month">
      <header>
        <strong>{month.toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</strong>
        <button className="ibtn" onClick={() => move(-1)} aria-label="Previous month">
          <ChevronLeft size={16} />
        </button>
        <button className="ibtn" onClick={() => move(1)} aria-label="Next month">
          <ChevronRight size={16} />
        </button>
      </header>
      <div>
        {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((s, i) => (
          <small key={i}>{s}</small>
        ))}
        {Array.from({ length: 42 }, (_, i) => {
          const d = shiftDay(start, i);
          return (
            <button
              key={d}
              aria-label={longDay(d) + (dates.has(d) ? ', scheduled' : '')}
              aria-pressed={selected === d}
              className={[dates.has(d) ? 'marked' : '', d === today ? 'current' : '', d.slice(0, 7) !== cursor.slice(0, 7) ? 'outside' : ''].join(' ')}
              onClick={() => pick(selected === d ? '' : d)}
            >
              {Number(d.slice(-2))}
            </button>
          );
        })}
      </div>
    </div>
  );
}
export function RemindersPage({ id = '', create = false, report = false }: { id?: string; create?: boolean; report?: boolean }) {
  const { can } = useAuth();
  const { data, zone, visible, error, refetch } = useSchedule();
  const { toast } = useToast();
  const now = Date.now();
  const today = localDay(new Date(), zone);
  const [tab, setTab] = useState(report ? 'Report' : 'Upcoming');
  const [filter, setFilter] = useState('');
  const [category, setCategory] = useState('');
  const [audience, setAudience] = useState('');
  const [days, setDays] = useState(90);
  const [reverse, setReverse] = useState(false);
  const [day, setDay] = useState('');
  const [detail, setDetail] = useState(id);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [confirm, setConfirm] = useState(false);
  const draft = (mode: Mode = 'create', source?: ReminderDto, preset?: Partial<ReminderInput>): Editor => {
    const initial: ReminderInput = source
      ? (Object.fromEntries(Object.keys(reminderFields).map(k => [k, source[k as keyof ReminderInput]])) as ReminderInput)
      : {
          title: '',
          notes: '',
          kind: 'reminder',
          category: 'General',
          audience: (Object.keys(labels) as ReminderInput['audience'][]).find(a => can(reminderScopes[a])) ?? 'personal',
          targetId: null,
          start: (day || shiftDay(today, 1)) + 'T09:00',
          timezone: zone,
          repeat: 'once',
          until: null,
          leads: [0],
          email: false,
          ...preset,
        };
    if (mode === 'duplicate') {
      delete initial.subscriptionId;
      initial.webhook = false;
    }
    if (mode === 'duplicate') initial.title = (initial.title + ' (copy)').slice(0, 150);
    return { mode, source, initial, key: Date.now() };
  };
  const [editor, setEditor] = useState<Editor | null>(() => (create ? draft() : null));
  if (!visible) return <p className="page">Your role does not include reminders.</p>;
  if (!data || error)
    return (
      <p role="status">
        {error?.message || 'Loading reminders…'} {error && <button onClick={() => void refetch()}>Try again</button>}
      </p>
    );
  const all = data.reminders;
  const selected = all.find(r => r.id === detail);
  const close = () => {
    setEditor(null);
    setDetail('');
    setMessage('');
    setConfirm(false);
  };
  const open = (r: ReminderDto) => {
    setDetail(r.id);
    setMessage('');
  };
  async function save(action: Mode | 'void' | 'unvoid' | 'delete', row?: ReminderDto, body?: ReminderInput, again = false) {
    setBusy(true);
    setMessage('');
    try {
      const path = row ? '/' + row.id + (['edit', 'delete'].includes(action) ? '' : '/' + action) + '?revision=' + row.revision : '';
      await apiFetch('/api/v1/reminders' + path, { method: action === 'edit' ? 'PUT' : action === 'delete' ? 'DELETE' : 'POST', body: JSON.stringify(body) });
      await refetch();
      close();
      if (again) setEditor(draft());
      toast(
        {
          create: 'Reminder scheduled',
          edit: 'Reminder updated',
          duplicate: 'Copy scheduled',
          void: 'Reminder voided',
          unvoid: 'Reminder restored',
          delete: 'Reminder deleted',
        }[action],
      );
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const filtered = all.filter(
    r =>
      (!category || r.category === category) &&
      (!audience || r.audience === audience) &&
      [r.title, r.notes, r.authorName, r.audienceName].join(' ').toLowerCase().includes(filter.trim().toLowerCase()),
  );
  const reporting = tab === 'Report';
  const rows =
    reporting || day
      ? inRange(filtered, day ? Date.parse(day) - dayMs : now, day ? Date.parse(day) + 2 * dayMs : now + days * dayMs).filter(
          ({ at }) => !day || localDay(new Date(at), zone) === day,
        )
      : filtered
          .filter(r => (tab === 'Voided' ? r.voided : !r.voided && (tab === 'On hold' ? r.onHold : !r.onHold && (tab === 'Past' ? !r.nextAt : !!r.nextAt))))
          .map(r => ({ r, at: Date.parse(r.nextAt ?? r.lastAt!) }))
          .sort((a, b) => a.at - b.at);
  if (reverse) rows.reverse();
  const coming = all.filter(r => r.nextAt && !r.voided);
  const templates: Partial<ReminderInput>[] = [
    { kind: 'meeting', category: 'Appointments', leads: [15, 0] },
    { kind: 'countdown', category: 'Renewals', leads: [90 * 1440, 30 * 1440, 15 * 1440, 7 * 1440, 0], start: shiftDay(today, 120) + 'T09:00' },
    { kind: 'event', category: 'Birthdays', repeat: 'yearly', leads: [1440, 0] },
  ];
  const reset = () => {
    setAudience('');
    setCategory('');
    setFilter('');
    setDay('');
  };
  const view = (t: string) => {
    setTab(t);
    setDay('');
    setReverse(t === 'Past');
  };
  return (
    <section className={report ? 'rem-root' : 'page wide rem-root'}>
      <div className="ph">
        <div>
          <h1>{report ? 'Upcoming reminders' : 'Reminders'}</h1>
          <p>{report ? 'Every scheduled occurrence in the selected period.' : longDay(today) + ' · ' + zone}</p>
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {reporting && (
            <button
              className="btn btn-secondary"
              disabled={!rows.length}
              onClick={() =>
                downloadCsv(
                  'upcoming-reminders',
                  ['Time (UTC)', 'Title', 'Category', 'Audience', 'Repeat', 'Alerts (minutes before)'],
                  rows.map(({ at, r }) => [new Date(at).toISOString(), r.title, r.category, r.audienceName, r.repeat, r.leads.join(', ')]),
                )
              }
            >
              <Download size={14} /> Export CSV
            </button>
          )}
          <button className="btn btn-primary" onClick={() => setEditor(draft())}>
            <Plus size={16} /> New reminder
          </button>
        </div>
      </div>
      {!report && (
        <div className="tabs rem-tabs">
          {['Upcoming', ...(all.some(r => r.onHold) ? ['On hold'] : []), 'Past', 'Voided', 'Report'].map(t => (
            <button key={t} className={'tab ' + (tab === t ? 'on' : '')} onClick={() => view(t)}>
              {t}
              {t === 'Upcoming' && <span className="badge">{coming.length}</span>}
            </button>
          ))}
        </div>
      )}
      <div className={'rem-grid ' + (reporting ? 'report' : '')}>
        <div>
          <div className="rem-filters">
            <label>
              <Search size={15} />
              <input className="input" aria-label="Search reminders" placeholder="Search reminders" value={filter} onChange={e => setFilter(e.target.value)} />
            </label>
            <select className="input" aria-label="Category filter" value={category} onChange={e => setCategory(e.target.value)}>
              <option value="">All categories</option>
              {reminderCategories.map(c => (
                <option key={c}>{c}</option>
              ))}
            </select>
            <select className="input" aria-label="Audience filter" value={audience} onChange={e => setAudience(e.target.value)}>
              <option value="">All audiences</option>
              {Object.entries(labels).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            {reporting && (
              <select className="input" aria-label="Upcoming period" value={days} onChange={e => setDays(Number(e.target.value))}>
                {[7, 15, 30, 60, 90, 180, 365].map(n => (
                  <option key={n} value={n}>
                    Next {n} days
                  </option>
                ))}
              </select>
            )}
            <button className="btn btn-secondary" aria-label="Reverse date order" onClick={() => setReverse(!reverse)}>
              <ArrowDownUp size={14} />
              {reverse ? 'Latest' : 'Earliest'}
            </button>
          </div>
          {(day || filter || category || audience || reporting) && (
            <div className="rem-summary">
              <span>
                {day ? longDay(day) + ' · ' : ''}
                {rows.length} {rows.length === 1 ? 'result' : 'results'}
              </span>
              <button className="link" onClick={reset}>
                Clear filters
              </button>
            </div>
          )}
          {detail && !selected && <p role="status">This reminder is no longer available.</p>}
          {!rows.length ? (
            <div className="panel rem-empty">
              <BellRing size={26} color="var(--accent)" />
              <h2>{all.length ? 'No matching reminders' : 'What would you like to remember?'}</h2>
              {all.length ? (
                <p>Try another date or change your filters.</p>
              ) : (
                <>
                  <p>Start with a schedule you can customize.</p>
                  <div>
                    {templates.map((p, i) => (
                      <button key={p.category} onClick={() => setEditor(draft('create', undefined, p))}>
                        <CategoryIcon name={p.category!} />
                        <strong>{['Meeting', 'Renewal', 'Birthday'][i]}</strong>
                        <small>{['15 minutes before', '90, 30, 15 & 7 days', 'Every year'][i]}</small>
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          ) : (
            rows.map(({ r, at }, i) => {
              const date = localDay(new Date(at), zone);
              const prev = rows[i - 1];
              const n = (Date.parse(date) - Date.parse(today)) / dayMs;
              return (
                <div key={r.id + at}>
                  {(!prev || localDay(new Date(prev.at), zone) !== date) && (
                    <h3 className="rem-day">
                      {n === 0 ? 'Today · ' : n === 1 ? 'Tomorrow · ' : ''}
                      {longDay(date)} {date.slice(0, 4) !== today.slice(0, 4) && date.slice(0, 4)}
                    </h3>
                  )}
                  <button className="panel rem-item" onClick={() => open(r)}>
                    <time>{new Date(at).toLocaleTimeString('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit' })}</time>
                    <CategoryIcon name={r.category} />
                    <div>
                      <strong>{r.title}</strong>
                      <small>
                        {r.category} · {r.kind}{' '}
                        {r.repeat !== 'once' && (
                          <>
                            <Repeat2 size={12} /> {r.repeat}
                          </>
                        )}{' '}
                        {r.subscriptionId && <span>Renewal</span>}
                        {r.email && <Mail size={13} />}
                      </small>
                    </div>
                    <small>
                      {r.kind === 'countdown' && n > 0 ? (
                        <b>{n} days left</b>
                      ) : (
                        <>
                          <Users size={14} /> {r.audienceName}
                        </>
                      )}
                    </small>
                    <ChevronRight size={16} />
                  </button>
                </div>
              );
            })
          )}
        </div>
        {!reporting && (
          <aside>
            <Month
              zone={zone}
              today={today}
              selected={day}
              rows={all}
              pick={d => {
                view('Upcoming');
                setDay(d);
              }}
            />
            <div className="panel rem-next">
              <span className="row">
                <Bell size={15} /> Next alert
              </span>
              {(() => {
                const first = coming.filter(r => r.nextAlert).sort((a, b) => a.nextAlert!.localeCompare(b.nextAlert!))[0];
                return first ? (
                  <button onClick={() => open(first)}>
                    <strong>{first.title}</strong>
                    <small>{when(first.nextAlert!, zone)}</small>
                  </button>
                ) : (
                  <p>No alerts scheduled</p>
                );
              })()}
            </div>
            <a href="/calendar" className="btn btn-secondary">
              <CalendarDays size={15} /> Workspace calendar
            </a>
          </aside>
        )}
      </div>
      {editor ? (
        <Composer
          key={editor.key}
          initial={editor.initial}
          mode={editor.mode}
          data={data}
          busy={busy}
          error={message}
          close={close}
          submit={(d, again) => void save(editor.mode, editor.source, d, again)}
        />
      ) : (
        selected && (
          <ModalSurface label="Reminder details" className="rem-dialog" close={close}>
            <header>
              <span className="row">
                <CategoryIcon name={selected.category} />
                {selected.category} · {selected.kind}
              </span>
              <button aria-label="Close" className="ibtn" onClick={close}>
                <X size={16} />
              </button>
            </header>
            <div className="rem-body">
              <h2>{selected.title}</h2>
              <p>
                {selected.subscriptionId && (selected.onHold ? 'Renewal on hold · ' : 'Follows renewal · ')}
                {selected.voided ? 'Voided · ' : ''}
                {when(selected.nextAt ?? selected.lastAt!, zone) + ' ' + zone} · {selected.repeat}
                {selected.until ? ' until ' + selected.until : ''}
              </p>
              <p className="row">
                <Users size={15} /> {selected.audienceName} · Created by {selected.authorName}
              </p>
              <p className="row">
                <Bell size={15} /> {selected.leads.map(offset).join(' · ')} {selected.email ? ' · Inbox and email' : ' · Inbox'}
                {selected.webhook && ' · Webhook'}
              </p>
              {selected.notes && <p style={{ whiteSpace: 'pre-wrap' }}>{selected.notes}</p>}
              {selected.nextAlert && <strong>Next alert · {when(selected.nextAlert, zone)}</strong>}
              {message && <p role="alert">{message}</p>}
              {confirm && <p role="alert">Permanently delete this reminder and its entire schedule?</p>}
            </div>
            {selected.canManage && (
              <footer>
                {confirm ? (
                  <>
                    <button className="btn btn-secondary" onClick={() => setConfirm(false)}>
                      Cancel
                    </button>
                    <button disabled={busy} className="btn btn-primary" onClick={() => void save('delete', selected)}>
                      Delete permanently
                    </button>
                  </>
                ) : (
                  <>
                    <button disabled={busy} className="btn btn-secondary" style={{ color: 'var(--red)' }} onClick={() => setConfirm(true)}>
                      <Trash2 size={14} /> Delete
                    </button>
                    <button disabled={busy} className="btn btn-secondary" onClick={() => void save(selected.voided ? 'unvoid' : 'void', selected)}>
                      {selected.voided ? (
                        <>
                          <RotateCcw size={14} /> Unvoid
                        </>
                      ) : (
                        <>
                          <Ban size={14} /> Void
                        </>
                      )}
                    </button>
                    <button className="btn btn-secondary" onClick={() => setEditor(draft('duplicate', selected))}>
                      <Copy size={14} /> Duplicate
                    </button>
                    <button className="btn btn-primary" onClick={() => setEditor(draft('edit', selected))}>
                      <Pencil size={14} /> Edit
                    </button>
                  </>
                )}
              </footer>
            )}
          </ModalSurface>
        )
      )}
    </section>
  );
}

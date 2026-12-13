import { CustomerAssistant } from './CustomerAssistant.js';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  salesActivityKinds,
  timelineKinds,
  type SalesActivityDto,
  type SalesActivityList,
  type SalesActivityInput,
  type CustomerTimelinePage,
} from '@crm-studio/shared';
import { useAuth } from '../auth/AuthContext.js';
import { useSalesAction, useSalesQuery, useReminders } from './useSales.js';

const href = (a: SalesActivityDto) => (a.leadId ? '/leads?id=' + a.leadId : '/customers/' + a.customerId + '?tab=activities');
function localTime(date: Date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function due(a: SalesActivityDto) {
  return new Date(a.dueAt).toLocaleString(undefined, { timeZone: a.timezone, dateStyle: 'medium', timeStyle: 'short' }) + ' · ' + a.timezone;
}

export function ReminderList() {
  const { data } = useReminders();
  if (!data?.activities.length) return null;
  return (
    <section aria-label="Sales reminders" className="panel sales sales-tools">
      <h3>Sales reminders ({data.activities.length})</h3>
      {data.activities.map(a => (
        <div key={a.id}>
          <a href={href(a)}>
            {a.targetName} · {a.title}
          </a>
          <div className="muted">{due(a)}</div>
        </div>
      ))}
    </section>
  );
}

function ActivityForm({
  activity,
  owners,
  leadId,
  customerId,
  close,
}: {
  activity?: SalesActivityDto;
  owners: SalesActivityList['owners'];
  leadId?: string;
  customerId?: string;
  close: () => void;
}) {
  const { session } = useAuth();
  const action = useSalesAction();
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [status, setStatus] = useState<SalesActivityInput['status']>('open');
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const time = String(data.get('due'));
    const changed = !activity || time !== localTime(new Date(activity.dueAt));
    const body = {
      kind: data.get('kind'),
      title: data.get('title'),
      ownerId: data.get('owner') || null,
      dueAt: changed ? new Date(time).toISOString() : activity.dueAt,
      timezone: changed ? zone : activity.timezone,
      reminderMinutes: data.get('reminder') ? Number(data.get('reminder')) : null,
      status,
      outcome: data.get('outcome'),
      ...(activity ? { version: activity.version } : { leadId: leadId ?? null, customerId: customerId ?? null }),
    };
    action.mutate({ path: activity ? 'activities/' + activity.id : 'activities', method: activity ? 'PATCH' : 'POST', body }, { onSuccess: close });
  }
  return (
    <form className="sales sales-item" onSubmit={submit}>
      <div className="sales-grid">
        <label>
          Activity type
          <select className="input" name="kind" defaultValue={activity?.kind ?? 'follow-up'}>
            {salesActivityKinds.map(x => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </label>
        <label>
          Owner
          <select className="input" name="owner" defaultValue={activity ? (activity.ownerId ?? '') : session?.user.id}>
            <option value="">Unassigned</option>
            {owners
              .filter(o => (leadId ? o.leads : o.customers))
              .map(o => (
                <option value={o.id} key={o.id}>
                  {o.name}
                </option>
              ))}
          </select>
        </label>
      </div>
      <label>
        Next action
        <input name="title" className="input" placeholder="Call to review the proposal" required maxLength={500} defaultValue={activity?.title} />
      </label>
      <div className="sales-grid">
        <label>
          Due in {zone}
          <input
            className="input"
            name="due"
            required
            type="datetime-local"
            defaultValue={localTime(activity ? new Date(activity.dueAt) : new Date(Date.now() + 3600000))}
          />
        </label>
        <label>
          Inbox reminder
          <select name="reminder" className="input" defaultValue={activity ? (activity.reminderMinutes ?? '') : 15}>
            <option value="">None</option>
            {[0, 15, 30, 60, 1440].map(m => (
              <option key={m} value={m}>
                {m === 0 ? 'At due time' : m === 1440 ? 'One day before' : m + ' min before'}
              </option>
            ))}
          </select>
        </label>
        <label>
          Status
          <select name="status" className="input" value={status} onChange={e => setStatus(e.target.value as SalesActivityInput['status'])}>
            <option value="open">Open</option>
            <option value="completed">Completed</option>
            <option value="cancelled">Cancelled</option>
          </select>
        </label>
      </div>
      <label>
        Outcome
        <textarea name="outcome" className="input" maxLength={2000} defaultValue={activity?.outcome} />
      </label>
      <div className="sales-row">
        <button disabled={action.isPending} className="btn btn-primary btn-sm">
          Save activity
        </button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={close}>
          Discard
        </button>
      </div>
    </form>
  );
}
export function Activities({ leadId, customerId }: { leadId?: string; customerId?: string }) {
  const { can } = useAuth();
  const [editing, setEditing] = useState<SalesActivityDto | 'new' | null>(null);
  const [queue, setQueue] = useState('today');
  const record = leadId || customerId;
  const selected = record && typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('activity') : null;
  const current = useRef<HTMLDivElement>(null);
  const query = useSalesQuery<SalesActivityList>(
    'activities?' + (leadId ? 'leadId=' + leadId : customerId ? 'customerId=' + customerId : 'queue=' + queue),
    30000,
  );
  const { data } = query;
  const found = !!selected && data?.activities.some(a => a.id === selected);
  useEffect(() => {
    if (found) current.current?.focus();
  }, [found, selected]);
  return (
    <section className="sales panel">
      <div className="sales-row sales-split">
        <h3>{record ? 'Activities' : 'My follow-ups'}</h3>
        {record && can(leadId ? 'leads:write' : 'customers:write') && (
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEditing('new')}>
            Add activity
          </button>
        )}
      </div>
      {!record && (
        <div className="sales-row">
          {['Today', 'Overdue', 'Upcoming', 'Unassigned'].map(t => (
            <button
              key={t}
              className={'btn btn-sm ' + (t.toLowerCase() === queue ? 'btn-primary' : 'btn-secondary')}
              onClick={() => {
                setEditing(null);
                setQueue(t.toLowerCase());
              }}
            >
              {t}
            </button>
          ))}
        </div>
      )}
      {query.isError ? (
        <p role="alert">
          Could not load activities. <button onClick={() => void query.refetch()}>Retry</button>
        </p>
      ) : !data ? (
        <p>Loading activities…</p>
      ) : (
        <>
          {editing && (
            <ActivityForm
              key={editing === 'new' ? 'new' : editing.id}
              activity={editing === 'new' ? undefined : editing}
              owners={data.owners}
              leadId={editing === 'new' ? leadId : (editing.leadId ?? undefined)}
              customerId={editing === 'new' ? customerId : (editing.customerId ?? undefined)}
              close={() => setEditing(null)}
            />
          )}
          {!data.activities.length && !editing && <p className="muted">No activities here yet.</p>}
          {data.activities.map(a => (
            <div
              className="sales-item sales-row sales-split"
              key={a.id}
              ref={a.id === selected ? current : undefined}
              tabIndex={a.id === selected ? -1 : undefined}
            >
              <div>
                {!record && (
                  <div>
                    <a href={href(a)}>{a.targetName}</a>
                  </div>
                )}
                <strong>{a.title}</strong>
                <div className="muted">
                  {a.kind} · {data.owners.find(o => o.id === a.ownerId)?.name ?? 'Unassigned'} · {a.status}
                </div>
                <div className={a.status === 'open' && Date.parse(a.dueAt) < Date.now() ? 'sales-alert' : 'muted'}>{due(a)}</div>
                {a.outcome && <p>{a.outcome}</p>}
              </div>
              {a.status === 'open' && can(a.leadId ? 'leads:write' : 'customers:write') && (
                <button type="button" className="btn btn-sm btn-secondary" onClick={() => setEditing(a)}>
                  Edit or complete
                </button>
              )}
            </div>
          ))}
        </>
      )}
    </section>
  );
}

export function CustomerTimeline({ customerId }: { customerId: string }) {
  const [filter, setFilter] = useState({ from: '', to: '', kind: '', actor: '' });
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({ page: String(page) });
  for (const [key, value] of Object.entries(filter)) if (value) params.set(key, value);
  const query = useSalesQuery<CustomerTimelinePage>('timeline/' + customerId + '?' + params);
  const { data } = query;
  function change(k: string, value: string) {
    setPage(1);
    setFilter(f => ({ ...f, [k]: value, ...(k === 'actor' ? {} : { actor: '' }) }));
  }
  return (
    <section className="sales panel">
      <h3>Customer timeline</h3>
      <CustomerAssistant key={customerId} customerId={customerId} />
      <div className="sales-grid">
        <label>
          Event type
          <select className="input" value={filter.kind} onChange={e => change('kind', e.target.value)}>
            <option value="">All types</option>
            {timelineKinds.map(k => (
              <option key={k}>{k}</option>
            ))}
          </select>
        </label>
        <label>
          Actor
          <select className="input" value={filter.actor} onChange={e => change('actor', e.target.value)}>
            <option value="">All actors</option>
            <option value="unknown">Unrecorded</option>
            {data?.actors.map(a => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        {(['from', 'to'] as const).map(k => (
          <label key={k}>
            {k === 'from' ? 'From' : 'Through'} (UTC)
            <input type="date" className="input" value={filter[k]} onChange={e => change(k, e.target.value)} />
          </label>
        ))}
      </div>
      {query.isError ? (
        <p role="alert">
          Unable to load history. <button onClick={() => void query.refetch()}>Retry</button>
        </p>
      ) : !data ? (
        <p>Loading history…</p>
      ) : (
        <>
          <p className="muted">{data.total} events</p>
          {data.events.map(e => (
            <article className="sales-item" key={e.id}>
              <div className="muted">
                {new Date(e.at).toLocaleString()} · {e.kind} {e.actorId && ' · ' + (data.actors.find(a => a.id === e.actorId)?.name ?? 'Former staff')}
              </div>
              {e.href ? <a href={e.href}>{e.title}</a> : e.title}
              <p>{e.detail}</p>
            </article>
          ))}
          {data.pages > 1 && (
            <div className="sales-row">
              <button disabled={page === 1} className="btn btn-secondary btn-sm" onClick={() => setPage(page - 1)}>
                Previous
              </button>
              {page} of {data.pages}
              <button disabled={page >= data.pages} className="btn btn-secondary btn-sm" onClick={() => setPage(page + 1)}>
                Next
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

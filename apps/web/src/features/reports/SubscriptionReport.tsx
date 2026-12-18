import { HelpCenter } from '../help/HelpCenter.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, ArrowUpDown, Download } from 'lucide-react';
import { formatMoney, type SubscriptionRow } from '@crm-studio/shared';
import { useAuth } from '../auth/AuthContext.js';
import { apiFetch } from '../../lib/api.js';
import { downloadCsv } from '../reminders/RemindersPage.js';
import { useSchedule } from '../reminders/Schedule.js';
import { Composer, shiftDay } from '../reminders/Composer.js';
import { billingInterval } from '../billing/Subscriptions.js';

const columns = {
  nextBill: 'Next bill',
  customer: 'Customer',
  plan: 'Plan',
  type: 'Billing stage',
  frequency: 'Interval',
  status: 'Status',
  change: 'Scheduled change',
  amountMinor: 'Next amount',
};
type Sort = keyof typeof columns;
export function SubscriptionReport() {
  const { session, can } = useAuth();
  const allowed = can('reminders:personal');
  const schedule = useSchedule(allowed);
  const [following, follow] = useState<SubscriptionRow>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const followButton = (row: SubscriptionRow) => {
    const linked = schedule.data?.reminders.find(r => r.subscriptionId === row.id);
    if (linked)
      return (
        <a className="link" href={'/reminders?id=' + linked.id}>
          {linked.voided ? 'Voided' : linked.onHold ? 'On hold' : 'Following'}
        </a>
      );
    if (!row.nextBill) return '—';
    if (schedule.error)
      return (
        <button className="link" onClick={() => void schedule.refetch()}>
          Retry
        </button>
      );
    return (
      <button
        className="btn btn-sm btn-secondary"
        disabled={!schedule.data}
        onClick={() => {
          setError('');
          follow(row);
        }}
      >
        Remind me
      </button>
    );
  };
  const result = useQuery({
    queryKey: ['reports', 'subscriptions', session?.workspace.id, session?.user.id],
    queryFn: () => apiFetch<{ rows: SubscriptionRow[] }>('/api/v1/reports/subscriptions'),
    refetchOnMount: 'always',
  });
  const [text, setText] = useState('');
  const [status, setStatus] = useState('');
  const [currency, setCurrency] = useState('');
  const [sort, setSort] = useState<Sort>('nextBill');
  const [asc, setAsc] = useState(true);
  const today = new Date().toISOString().slice(0, 10);
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(shiftDay(today, 30));
  if (!result.data) return <p role="status">{result.error?.message || 'Loading subscriptions…'}</p>;
  const data = result.data.rows;
  const periods = [7, 30, 90, 0];
  const rows = data
    .filter(
      r =>
        (!from || (r.nextBill && r.nextBill >= from)) &&
        (!to || (r.nextBill && r.nextBill <= to)) &&
        (!currency || r.currency === currency) &&
        (!status || r.status === status) &&
        (r.customer + ' ' + r.plan).toLowerCase().includes(text.trim().toLowerCase()),
    )
    .sort((a, b) => {
      const x = a[sort],
        y = b[sort];
      if (sort === 'frequency' && x === y) return (asc ? 1 : -1) * (a.intervalCount - b.intervalCount);
      if (x === null || y === null) return Number(x === null) - Number(y === null);
      return (asc ? 1 : -1) * (sort === 'amountMinor' ? a.currency.localeCompare(b.currency) || Number(x) - Number(y) : String(x).localeCompare(String(y)));
    });
  const totals = new Map<string, number>();
  for (const r of rows) if (r.amountMinor !== null) totals.set(r.currency, (totals.get(r.currency) ?? 0) + r.amountMinor);
  return (
    <section className="panel" style={{ padding: 18, minWidth: 0 }}>
      <div className="row" style={{ justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
        <h2 style={{ fontSize: 17 }}>
          Subscription schedule
          <HelpCenter current="subscriptions" inline />
        </h2>
        <button
          className="btn btn-secondary"
          disabled={!rows.length}
          onClick={() =>
            downloadCsv(
              'subscriptions',
              [...Object.values(columns).slice(0, -1), 'Currency', 'Next amount in minor units', 'End date'],
              rows.map(r => [
                r.nextBill,
                r.customer,
                r.plan,
                r.type,
                billingInterval(r.frequency, r.intervalCount),
                r.status,
                r.change,
                r.currency,
                r.amountMinor,
                r.endDate,
              ]),
            )
          }
        >
          <Download size={14} /> Export CSV
        </button>
      </div>
      <p className="muted">One next bill per subscription. Choose All dates to include paused, held and ended plans.</p>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBlock: 14 }}>
        {periods.map(n => (
          <button
            key={n}
            className={'btn btn-sm ' + (from === (n ? today : '') && to === (n ? shiftDay(today, n) : '') ? 'btn-primary' : 'btn-secondary')}
            onClick={() => {
              setFrom(n ? today : '');
              setTo(n ? shiftDay(today, n) : '');
            }}
          >
            {n ? 'Next ' + n + ' days' : 'All dates'}
          </button>
        ))}
      </div>
      <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,145px),1fr))' }}>
        <label>
          Customer or plan
          <input className="input" type="search" value={text} onChange={e => setText(e.target.value)} placeholder="Search…" />
        </label>
        <label>
          From
          <input className="input" type="date" value={from} onChange={e => setFrom(e.target.value)} />
        </label>
        <label>
          Through
          <input className="input" type="date" value={to} onChange={e => setTo(e.target.value)} />
        </label>
        <label>
          Status
          <select className="input" value={status} onChange={e => setStatus(e.target.value)}>
            <option value="">All statuses</option>
            {[...new Set(data.map(r => r.status))].sort().map(s => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <label>
          Currency
          <select className="input" value={currency} onChange={e => setCurrency(e.target.value)}>
            <option value="">All currencies</option>
            {[...new Set(data.map(r => r.currency))].sort().map(s => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
      </div>
      {from && to && from > to && <p role="alert">Choose an end date on or after the start date.</p>}
      <div className="row" style={{ gap: 12, marginBlock: 18, flexWrap: 'wrap' }}>
        <strong>{rows.length} subscriptions</strong>
        {[...totals].map(([code, total]) => (
          <span className="badge" key={code}>
            {code} · {formatMoney(total, code)}
          </span>
        ))}
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table className="perm-t" style={{ minWidth: 900 }}>
          <thead>
            <tr>
              {(Object.keys(columns) as Sort[]).map(k => {
                const Icon = k !== sort ? ArrowUpDown : asc ? ArrowUp : ArrowDown;
                return (
                  <th key={k} aria-sort={sort === k ? (asc ? 'ascending' : 'descending') : 'none'}>
                    <button
                      className="row"
                      onClick={() => {
                        setAsc(sort !== k || !asc);
                        setSort(k);
                      }}
                    >
                      {columns[k]}
                      <Icon size={13} />
                    </button>
                  </th>
                );
              })}
              {allowed && <th>Renewal alerts</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.id}>
                <td>{r.nextBill ?? '—'}</td>
                <td>{r.customer}</td>
                <td>{r.plan}</td>
                <td>{r.nextBill ? r.type : '—'}</td>
                <td>{billingInterval(r.frequency, r.intervalCount)}</td>
                <td>
                  <span className="badge">{r.status}</span>
                </td>
                <td>{r.change || '—'}</td>
                <td>{r.amountMinor === null ? '—' : r.currency + ' ' + formatMoney(r.amountMinor, r.currency)}</td>
                {allowed && <td>{followButton(r)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && <p>No subscriptions match these filters.</p>}
      {following && schedule.data && (
        <Composer
          mode="create"
          data={schedule.data}
          initial={{
            title: ('Renew ' + following.plan + ' · ' + following.customer).replace(/[\r\n]+/g, ' ').slice(0, 150),
            subscriptionId: following.id,
            start: following.nextBill + 'T09:00',
            timezone: schedule.zone,
            repeat: 'once',
            leads: [43200, 10080, 1440, 0],
            notes: '',
            category: 'Renewals',
            kind: 'reminder',
            audience: 'personal',
            targetId: null,
            until: null,
            email: false,
          }}
          busy={busy}
          error={error}
          close={() => follow(undefined)}
          submit={async data => {
            setBusy(true);
            setError('');
            try {
              await apiFetch('/api/v1/reminders', { method: 'POST', body: JSON.stringify(data) });
              await schedule.refetch();
              follow(undefined);
            } catch (e) {
              setError(e instanceof Error ? e.message : 'Could not follow renewal.');
            } finally {
              setBusy(false);
            }
          }}
        />
      )}
    </section>
  );
}

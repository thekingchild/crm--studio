import { ClientBalances } from '../brokerage/ClientBalances.js';
import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { CalendarCheck, CheckCircle2, AlertCircle, Download, RotateCcw, LockKeyhole } from 'lucide-react';
import {
  formatMoney,
  periodBlocker,
  toCsv,
  type PeriodStatus,
  type PeriodCommand,
  type PeriodIssue,
  type PeriodDecision,
  type PeriodSnapshot,
} from '@crm-studio/shared';
import { DatePicker, formatDisplayDate as date } from '../../components/DatePicker.js';
import { apiFetch } from '../../lib/api.js';
import { useToast } from '../../components/ui.js';
import { useAuth } from '../auth/AuthContext.js';
import './period-close.css';

const path = '/api/v1/accounting/period-lock';
const key = ['accounting', 'period-lock'];
const checks: Record<PeriodIssue['kind'], string> = {
  draft: 'Unposted journals',
  posting: 'Pending source transactions',
  imbalance: 'Journal imbalances',
  payment: 'Unsettled payments',
  statement: 'Bank reconciliation',
  brokerage: 'Client money and linked office transfers',
};
function nextDay(value: string) {
  return new Date(Date.parse(value) + 86400000).toISOString().slice(0, 10);
}
function proposedEnd(lock: string | null) {
  const now = new Date();
  const end = new Date(now.getFullYear(), now.getMonth(), 0).toLocaleDateString('sv-SE');
  if (!lock || lock < end) return end;
  const day = new Date(nextDay(lock));
  return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
}

export function PeriodClose() {
  const status = useQuery({ queryKey: key, queryFn: () => apiFetch<PeriodStatus>(path) });
  if (status.isError)
    return (
      <p role="alert">
        {status.error.message}{' '}
        <button className="btn btn-secondary" onClick={() => void status.refetch()}>
          Retry
        </button>
      </p>
    );
  if (!status.data) return <p role="status">Loading accounting periods…</p>;
  return (
    <div className="period-close">
      <PeriodForm key={status.data.revision} status={status.data} />
      <History rows={status.data.history} />
    </div>
  );
}
function PeriodForm({ status }: { status: PeriodStatus }) {
  const { can } = useAuth();
  const { toast } = useToast();
  const client = useQueryClient();
  const { closedThrough, revision, reopenTo } = status;
  const [through, setThrough] = useState(() => proposedEnd(closedThrough));
  const [checkBank, setCheckBank] = useState(can('accounting:reconcile'));
  const [reopen, setReopen] = useState(false);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const review = useMutation({
    mutationFn: () => apiFetch<{ revision: number; snapshot: PeriodSnapshot }>(path + '/preview?through=' + through + '&bank=' + (checkBank ? 1 : 0)),
  });
  const decide = useMutation({
    mutationFn: (command: PeriodCommand) => apiFetch<{ decision: PeriodDecision }>(path, { method: 'PUT', body: JSON.stringify(command) }),
    onSuccess: async ({ decision }) => {
      toast(decision.action === 'close' ? 'Period closed through ' + date(decision.through!) : 'Period reopened');
      await client.invalidateQueries({ queryKey: ['accounting'] });
    },
    onError: () => void client.invalidateQueries({ queryKey: key }),
  });
  const snapshot = review.data?.snapshot;
  const stale = review.data && review.data.revision !== revision;
  const blocked = snapshot?.issues.some(periodBlocker) || snapshot?.debitMinor !== snapshot?.creditMinor;
  const outstanding = snapshot?.issues.some(i => !periodBlocker(i));
  const busy = review.isPending || decide.isPending;
  function reset() {
    setReason('');
    setNote('');
    decide.reset();
    review.reset();
  }
  function submit() {
    if (reopen) decide.mutate({ action: 'reopen', revision, through: reopenTo, reason });
    else if (snapshot && !stale && !blocked)
      decide.mutate({ action: 'close', revision, through, checkBank, reason, token: snapshot.token, exceptionNote: note });
  }
  return (
    <>
      <section className="accounting-editor period-heading">
        <div>
          <h2>
            <CalendarCheck size={19} /> Period close
          </h2>
          <p>{closedThrough ? 'Closed through ' + date(closedThrough) + ' · Open from ' + date(nextDay(closedThrough)) : 'All periods are open'}</p>
        </div>
        {closedThrough && can('accounting:reopen') && !reopen && (
          <button
            className="btn btn-secondary"
            disabled={busy}
            onClick={() => {
              reset();
              setReopen(true);
            }}
          >
            <RotateCcw size={14} /> Reopen period
          </button>
        )}
      </section>
      <section className="accounting-editor period-review">
        {reopen ? (
          <>
            <h3>Reopen through {date(closedThrough!)}</h3>
            <p>
              {reopenTo
                ? 'Entries dated after ' + date(reopenTo) + ' will be editable under normal journal rules. Earlier periods stay closed.'
                : 'This removes the current lock. All dates will be open to new postings.'}{' '}
              Previous snapshots and late adjustments stay in place.
            </p>
          </>
        ) : (
          <>
            <div className="accounting-filters">
              <div className="field">
                <span className="label">Close through</span>
                <DatePicker
                  aria-label="Close through"
                  value={through}
                  disabled={busy}
                  min={closedThrough ? nextDay(closedThrough) : undefined}
                  onChange={value => {
                    reset();
                    setThrough(value);
                  }}
                  required
                />
              </div>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || !through || (!!closedThrough && through <= closedThrough)}
                onClick={() => {
                  reset();
                  review.mutate();
                }}
              >
                {review.isPending ? 'Reviewing…' : snapshot ? 'Refresh checklist' : 'Run checklist'}
              </button>
            </div>
            {can('accounting:reconcile') && (
              <label>
                <input
                  type="checkbox"
                  checked={checkBank}
                  disabled={busy}
                  onChange={e => {
                    reset();
                    setCheckBank(e.target.checked);
                  }}
                />{' '}
                Include bank reconciliation
              </label>
            )}
            <p className="muted">
              Manual postings through the closing date will be locked. Late source transactions post on the first open day and keep their original date in the
              journal memo.
            </p>
            {review.isError && <p role="alert">{review.error.message}</p>}
            {stale && (
              <p role="alert">
                Another reviewer changed the lock.{' '}
                <button className="btn btn-secondary" onClick={() => void client.invalidateQueries({ queryKey: key })}>
                  Reload status
                </button>
              </p>
            )}
            {snapshot && !stale && (
              <>
                <Snapshot data={snapshot} />
                {blocked && <p role="alert">Resolve all blocking items, then refresh the checklist.</p>}
                {!blocked && !can('accounting:post') && <p className="muted">A staff member with Post Journals permission can close this period.</p>}
              </>
            )}
          </>
        )}
        {(reopen || (snapshot && !stale && !blocked && can('accounting:post'))) && (
          <form
            className="period-decision"
            onSubmit={e => {
              e.preventDefault();
              submit();
            }}
          >
            {!reopen && outstanding && (
              <label className="field">
                <span className="label">Exception review and follow-up</span>
                <textarea
                  className="input"
                  rows={3}
                  required
                  maxLength={1000}
                  value={note}
                  placeholder="Explain each outstanding item and who will follow up"
                  onChange={e => setNote(e.target.value)}
                />
              </label>
            )}
            <label className="field">
              <span className="label">{reopen ? 'Reopening reason' : 'Closing reason'}</span>
              <input className="input" required maxLength={500} value={reason} onChange={e => setReason(e.target.value)} />
            </label>
            <div className="accounting-actions">
              {reopen && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={busy}
                  onClick={() => {
                    reset();
                    setReopen(false);
                  }}
                >
                  Cancel
                </button>
              )}
              <button className="btn btn-primary" disabled={busy || !reason.trim() || !!(!reopen && outstanding && !note.trim())}>
                {!reopen && <LockKeyhole size={14} />}
                {reopen ? 'Confirm reopening' : 'Close period'}
              </button>
            </div>
            {decide.isError && <p role="alert">{decide.error.message}</p>}
          </form>
        )}
      </section>
    </>
  );
}

function Snapshot({ data, revision }: { data: PeriodSnapshot; revision?: number }) {
  const money = (n: number) => formatMoney(n, data.currency);
  const signed = (n: number) => (n === 0 ? money(0) : money(Math.abs(n)) + (n < 0 ? ' Cr' : ' Dr'));
  const range = (data.after ? date(nextDay(data.after)) + ' – ' : 'Through ') + date(data.through);
  const blocked = data.issues.some(periodBlocker);
  function download() {
    const csv = toCsv(
      ['Period after', 'Through', 'Currency', 'Account', 'Name', 'Opening (minor)', 'Debits (minor)', 'Credits (minor)', 'Closing (minor)'],
      data.balances.map(b => [data.after, data.through, data.currency, b.number, b.name, b.openingMinor, b.debitMinor, b.creditMinor, b.closingMinor]),
    );
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    link.download = 'trial-balance-' + data.through + '-v' + revision + '.csv';
    link.click();
    URL.revokeObjectURL(link.href);
  }
  return (
    <div className="period-review">
      <div className="period-heading">
        <h3>
          {revision ? 'Closing snapshot' : 'Close checklist'} · {range}
        </h3>
        {revision ? (
          <button className="btn btn-secondary btn-sm" onClick={download}>
            <Download size={14} /> Export snapshot
          </button>
        ) : (
          <span className={'badge ' + (blocked || data.issues.length ? 'amber' : 'green')}>
            {blocked ? 'Blocked' : data.issues.length ? 'Review exceptions' : 'Ready to close'}
          </span>
        )}
      </div>
      <div className="period-totals">
        {[
          ['Posted journals', data.journalCount],
          ['Debits', money(data.debitMinor)],
          ['Credits', money(data.creditMinor)],
          ['Difference', money(data.debitMinor - data.creditMinor)],
        ].map(([label, value]) => (
          <div key={label}>
            <small>{label}</small>
            <strong>{value}</strong>
          </div>
        ))}
      </div>
      <div>
        {(Object.keys(checks) as PeriodIssue['kind'][]).map(kind => {
          const items = data.issues.filter(i => i.kind === kind);
          if (kind === 'brokerage' && !data.client && !items.length) return null;
          const bank = kind === 'statement';
          const skipped = bank && !data.checkBank;
          return (
            <div className="period-check" key={kind}>
              <div className="period-heading">
                <strong>{checks[kind]}</strong>
                {items.length ? (
                  <span className="badge amber">
                    <AlertCircle size={13} /> {items.length} {periodBlocker(items[0]!) ? 'blocking' : 'to review'}
                  </span>
                ) : skipped ? (
                  <small>Skipped</small>
                ) : bank && !data.signedStatements ? (
                  <small>No statements</small>
                ) : (
                  <span className="badge green">
                    <CheckCircle2 size={13} />
                    {bank ? data.signedStatements + ' signed' : 'Clear'}
                  </span>
                )}
              </div>
              {items.map((i, index) => (
                <div className="period-item" key={i.id || index}>
                  <div>
                    <strong>{i.reference}</strong> · {date(i.date)} {i.amountMinor !== undefined && i.currency ? formatMoney(i.amountMinor, i.currency) : ''}
                    <p>{i.detail}</p>
                  </div>
                  {i.id && (
                    <a
                      className="btn btn-sm btn-secondary"
                      href={
                        kind === 'brokerage'
                          ? '/brokerage?tab=reconciliation'
                          : kind === 'payment'
                            ? '/payments?id=' + i.id
                            : kind === 'statement'
                              ? '/accounting?tab=statements'
                              : kind === 'posting'
                                ? '/accounting?tab=journals'
                                : '/accounting?tab=journals&journal=' + i.id
                      }
                    >
                      View
                    </a>
                  )}
                </div>
              ))}
            </div>
          );
        })}
      </div>
      {data.client && <ClientBalances data={data.client} />}
      <details open={!!revision}>
        <summary>Trial balance by account ({data.balances.length})</summary>
        <div className="accounting-grid">
          <table>
            <thead>
              <tr>
                <th>Account</th>
                <th>Opening</th>
                <th>Debits</th>
                <th>Credits</th>
                <th>Closing</th>
              </tr>
            </thead>
            <tbody>
              {data.balances.map(b => (
                <tr key={b.accountId}>
                  <td>
                    {b.number} · {b.name}
                  </td>
                  <td>{signed(b.openingMinor)}</td>
                  <td>{money(b.debitMinor)}</td>
                  <td>{money(b.creditMinor)}</td>
                  <td>{signed(b.closingMinor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
function History({ rows }: { rows: PeriodDecision[] }) {
  const [selected, select] = useState<number>();
  const detail = useQuery({
    queryKey: [...key, 'snapshot', selected],
    queryFn: () => apiFetch<{ snapshot: PeriodSnapshot }>(path + '/snapshots/' + selected),
    enabled: !!selected,
  });
  return (
    <section className="accounting-editor period-review">
      <h3>Period history</h3>
      {!rows.length && <p className="muted">Closing and reopening decisions will appear here.</p>}
      {rows.map(row => (
        <article key={row.revision} className="period-check">
          <div className="period-heading">
            <div>
              <strong>
                #{row.revision} ·{' '}
                {row.action === 'close'
                  ? 'Closed through ' + date(row.through!)
                  : 'Reopened ' + (row.reopenedRevision ? 'close #' + row.reopenedRevision : 'previous lock')}
              </strong>
              <p>
                {row.actorName} · {new Date(row.at).toLocaleString()}
              </p>
            </div>
            {row.action === 'close' && (
              <button
                className="btn btn-secondary btn-sm"
                aria-expanded={selected === row.revision}
                onClick={() => select(selected === row.revision ? undefined : row.revision)}
              >
                {selected === row.revision ? 'Hide snapshot' : 'View snapshot'}
              </button>
            )}
          </div>
          <p>{row.reason}</p>
          {row.exceptionNote && (
            <p>
              <strong>Exceptions</strong> · {row.exceptionNote}
            </p>
          )}
          {selected === row.revision &&
            (detail.isError ? (
              <p role="alert">{detail.error.message}</p>
            ) : detail.data ? (
              <Snapshot data={detail.data.snapshot} revision={selected} />
            ) : (
              <p role="status">Loading snapshot…</p>
            ))}
        </article>
      ))}
    </section>
  );
}

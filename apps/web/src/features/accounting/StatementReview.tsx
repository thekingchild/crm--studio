import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  formatMoney,
  getCurrencyDecimals,
  statementMinor,
  suggestMovements,
  type Reconciliation,
  type ReviewAction,
  type ReviewedLine,
} from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';

// Office postings identify a journal line. A client movement is already
// uniquely identified by the event itself.
function lineLabel(id: string) {
  const part = id.split(':')[1];
  return part === undefined ? '' : ' · Line ' + (Number(part) + 1);
}
type Decide = (action: ReviewAction) => void;
function WithReason({ label, onSubmit }: { label: string; onSubmit: (reason: string) => void }) {
  return (
    <form
      className="accounting-filters"
      onSubmit={event => {
        event.preventDefault();
        onSubmit(String(new FormData(event.currentTarget).get('reason')));
      }}
    >
      <label className="field">
        <span className="label">Reason</span>
        <input className="input" name="reason" required maxLength={500} pattern=".*\S.*" />
      </label>
      <button className="btn btn-secondary">{label}</button>
    </form>
  );
}

function allocationText(minor: number, currency: string) {
  const digits = getCurrencyDecimals(currency);
  const raw = String(minor).padStart(digits + 1, '0');
  return digits ? raw.slice(0, -digits) + '.' + raw.slice(-digits) : raw;
}

function MatchForm({ data, line, decide }: { data: Reconciliation; line: ReviewedLine; decide: Decide }) {
  const { currency } = data.statement;
  const choices = suggestMovements(line, data.ledger);
  const [ledgerId, select] = useState('');
  const [amount, setAmount] = useState<string>();
  const choice = choices.find(option => option.row.id === ledgerId) ?? choices[0];
  if (!choice) return <p>No available bank posting in this direction. Review the ledger and refresh after any separately approved journal is posted.</p>;
  const limit = Math.min(Math.abs(line.remainingMinor), Math.abs(choice.row.remainingMinor));
  const raw = amount ?? allocationText(limit, currency);
  const value = statementMinor(raw, currency);
  const valid = value !== null && value > 0 && value <= limit;
  return (
    <form
      className="statement-fields"
      onSubmit={event => {
        event.preventDefault();
        if (valid) decide({ kind: 'match', lineId: line.id, ledgerId: choice.row.id, amountMinor: value });
      }}
    >
      <label className="field">
        <span className="label">Posted bank entries · {choices.length} available</span>
        <select
          className="input"
          value={choice.row.id}
          onChange={event => {
            select(event.target.value);
            setAmount(undefined);
          }}
        >
          {choices.map(({ row, referenceMatch, exact }) => (
            <option key={row.id} value={row.id}>
              {row.date} · {formatMoney(row.remainingMinor, currency)} · {row.memo} · {row.voucher}
              {lineLabel(row.id)}
              {referenceMatch ? ' · Reference matches' : ''}
              {exact ? ' · Amount matches' : ''}
            </option>
          ))}
        </select>
      </label>
      <p>
        {choice.row.date} · {choice.row.voucher} · {choice.row.memo} · Remaining {formatMoney(choice.row.remainingMinor, currency)}
      </p>
      <div className="accounting-filters">
        <label className="field">
          <span className="label">Amount to match ({currency})</span>
          <input className="input" inputMode="decimal" value={raw} onChange={event => setAmount(event.target.value)} required />
        </label>
        <button disabled={!valid} className="btn btn-primary">
          Confirm match
        </button>
      </div>
      {!valid && <p role="alert">Enter an exact positive amount up to {formatMoney(limit, currency)}.</p>}
    </form>
  );
}

function ReviewPanel({ data, decide, initialLine }: { data: Reconciliation; decide: Decide; initialLine?: string }) {
  const { statement, ledger, lines, history, matches } = data;
  const { currency, status } = statement;
  const [selected, select] = useState(initialLine ?? '');
  const line = lines.find(item => item.id === selected) ?? lines.find(item => item.remainingMinor || item.exception) ?? lines[0]!;
  const money = (value: number) => formatMoney(value, currency);
  const last = history.at(-1);
  const entries = new Map(ledger.map(row => [row.id, row]));
  return (
    <>
      <h2>
        {statement.from} – {statement.to} · {currency}
      </h2>
      <div className="accounting-grid" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th>Balance</th>
              <th>Opening</th>
              <th>Closing</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Statement</td>
              <td>{money(statement.openingMinor)}</td>
              <td>{money(statement.closingMinor)}</td>
            </tr>
            <tr>
              <td>Posted ledger</td>
              <td>{money(data.openingMinor)}</td>
              <td>{money(data.closingMinor)}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p role="status">
        Closing difference {money(data.differenceMinor)} · {data.unmatched} unmatched statement lines · {data.unmatchedLedger} unmatched postings ·{' '}
        {lines.filter(item => item.exception).length} exceptions
      </p>
      {status === 'signed' && last?.summary && (
        <>
          <p>
            Signed off by {last.actorId} on {new Date(last.at).toLocaleString()} · {last.summary.matches} matches · Closing {money(last.summary.closingMinor)}
          </p>
          {!data.canSign && <p role="alert">The ledger has changed since sign-off. Reopen to review the difference.</p>}
          <WithReason label="Reopen reconciliation" onSubmit={reason => decide({ kind: 'reopen', reason })} />
        </>
      )}
      {status === 'void' && <p>This statement was voided.</p>}
      {status === 'open' && (
        <>
          {data.canSign ? (
            <button className="btn btn-primary" onClick={() => decide({ kind: 'sign' })}>
              Sign off reconciliation
            </button>
          ) : (
            <p className="muted">
              Sign-off requires matching balances, fully allocated lines on both sides and no open exceptions. Use a separate approved journal for adjustments.
            </p>
          )}
        </>
      )}
      <label className="field">
        <span className="label">Statement line</span>
        <select className="input" value={line.id} onChange={event => select(event.target.value)}>
          {lines.map(item => (
            <option key={item.id} value={item.id}>
              #{item.row} · {item.date} · {item.reference || 'No reference'} · {money(item.amountMinor)} ·{' '}
              {item.exception ? 'Exception' : item.remainingMinor ? money(item.remainingMinor) + ' left' : 'Matched'}
            </option>
          ))}
        </select>
      </label>
      <p>
        Record {line.row} · {line.date} · {line.reference || 'No reference'} · Remaining {money(line.remainingMinor)}
      </p>
      {line.exception && <p>Exception · {line.exception}</p>}
      {matches
        .filter(match => match.action.lineId === line.id)
        .map(({ id, action }) => (
          <div key={id}>
            <p>
              Matched {money(action.amountMinor)} to {entries.get(action.ledgerId)?.voucher}
              {lineLabel(action.ledgerId)}
            </p>
            {status === 'open' && <WithReason label="Undo match" onSubmit={reason => decide({ kind: 'undo', matchId: id, reason })} />}
          </div>
        ))}
      {status === 'open' && (
        <div className="col" key={line.id}>
          {!!line.remainingMinor && !line.exception && <MatchForm data={data} line={line} decide={decide} />}
          <WithReason
            label={line.exception ? 'Resolve exception' : 'Flag exception'}
            onSubmit={reason => decide({ kind: line.exception ? 'resolve' : 'flag', lineId: line.id, reason })}
          />
          {!matches.length && (
            <details>
              <summary>Incorrect statement</summary>
              <p>Voiding retains this import for review and releases the dates for a corrected file.</p>
              <WithReason label="Void statement" onSubmit={reason => decide({ kind: 'void', reason })} />
            </details>
          )}
        </div>
      )}
      <details>
        <summary>Unmatched bank postings ({data.unmatchedLedger})</summary>
        {ledger
          .filter(row => row.remainingMinor)
          .map(row => (
            <p key={row.id}>
              {row.date} · {row.voucher} · {row.memo} · {money(row.remainingMinor)}
            </p>
          ))}
      </details>
      <details>
        <summary>Review history</summary>
        <p>
          Imported by {statement.importedBy} on {new Date(statement.importedAt).toLocaleString()}
        </p>
        {history.map(({ id, action, at, actorId }) => (
          <p key={id}>
            {new Date(at).toLocaleString()} · {actorId} · {action.kind}
            {'lineId' in action && ' · Record ' + lines.find(item => item.id === action.lineId)?.row}
            {'reason' in action && ' · ' + action.reason}
            {action.kind === 'match' && ' · ' + money(action.amountMinor) + ' · ' + entries.get(action.ledgerId)?.voucher}
          </p>
        ))}
      </details>
    </>
  );
}

export function StatementReview({
  path = '/api/v1/accounting/statements',
  scope = 'accounting',
  id,
  close,
  initialLine,
  closeLabel = 'All statements',
}: {
  id: string;
  path?: string;
  scope?: string;
  close: () => void;
  initialLine?: string;
  closeLabel?: string;
}) {
  const client = useQueryClient();
  const key = [scope, 'statement', id];
  const url = path + '/' + id;
  const detail = useQuery({ queryKey: key, gcTime: 0, queryFn: () => apiFetch<Reconciliation>(url), refetchOnWindowFocus: false });
  const save = useMutation({
    mutationFn: (action: ReviewAction) =>
      apiFetch<Reconciliation>(url + '/review', { method: 'POST', body: JSON.stringify({ action, version: detail.data!.statement.version }) }),
    onSuccess: data => {
      client.setQueryData(key, data);
      void client.invalidateQueries({ queryKey: [scope, 'statements'] });
      void client.invalidateQueries({ queryKey: ['client-review'] });
    },
  });
  return (
    <section className="accounting-editor col statement-review">
      <div className="accounting-actions">
        <button className="btn btn-secondary" disabled={save.isPending} onClick={close}>
          {closeLabel}
        </button>
        <button
          className="btn btn-secondary"
          disabled={save.isPending || detail.isFetching}
          onClick={() => {
            save.reset();
            void detail.refetch();
          }}
        >
          Refresh
        </button>
      </div>
      {detail.isFetching && <p role="status">Loading reconciliation…</p>}
      {save.isPending && <p role="status">Saving decision…</p>}
      {(detail.error || save.error) && <p role="alert">{(detail.error ?? save.error)?.message}</p>}
      {detail.data && (
        <fieldset className="statement-fields" disabled={save.isPending || detail.isFetching}>
          <ReviewPanel initialLine={initialLine} key={detail.data.statement.version} data={detail.data} decide={action => save.mutate(action)} />
        </fieldset>
      )}
    </section>
  );
}

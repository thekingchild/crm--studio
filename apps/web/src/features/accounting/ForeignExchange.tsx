import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeftRight, Eye } from 'lucide-react';
import { CURRENCY_META, formatFxRate, parseFxRate, formatMoney, type FxPreview, type FxQuery } from '@crm-studio/shared';
import { DatePicker, formatDisplayDate as date } from '../../components/DatePicker.js';
import { apiFetch } from '../../lib/api.js';
import { useToast } from '../../components/ui.js';

const path = '/api/v1/accounting/fx/';
export function ForeignExchange({ base, canPost, view }: { base: string; canPost: boolean; view: (id: string) => void }) {
  const [currency, setCurrency] = useState(base === 'USD' ? 'EUR' : 'USD');
  const [rate, setRate] = useState('');
  const [through, setThrough] = useState(() => new Date().toLocaleDateString('sv-SE'));
  const [reason, setReason] = useState('');
  const { toast } = useToast();
  const client = useQueryClient();
  const rateMicros = parseFxRate(rate);
  const review = useMutation({ mutationFn: (input: FxQuery) => apiFetch<FxPreview>(path + 'preview', { method: 'POST', body: JSON.stringify(input) }) });
  const data = review.data;
  const post = useMutation({
    mutationFn: (preview: FxPreview) =>
      apiFetch(path + 'revalue', { method: 'POST', body: JSON.stringify({ through, currency, rateMicros, reason, token: preview.token }) }),
    onSuccess: () => {
      toast('Posted revaluation and next-day reversal');
      setReason('');
      void client.invalidateQueries({ queryKey: ['accounting'] });
      review.mutate({ through, currency, rateMicros: rateMicros! });
    },
  });
  const busy = post.isPending || review.isPending;
  function reset() {
    review.reset();
    post.reset();
    setReason('');
  }
  const money = (n: number) => formatMoney(n, base);
  const adjusted = data?.positions.some(r => r.adjustmentMinor !== 0);
  const locked = data?.closedThrough && through <= data.closedThrough;
  return (
    <div className="period-close fx-review">
      <section className="accounting-editor period-review">
        <h2>
          <ArrowLeftRight size={18} />
          Foreign exchange
        </h2>
        <p>Review settlements and translate open customer and supplier balances to {base}. Use the closing rate for the selected date.</p>
        <form
          className="accounting-filters"
          onSubmit={e => {
            e.preventDefault();
            if (rateMicros && through) {
              reset();
              review.mutate({ currency, through, rateMicros });
            }
          }}
        >
          <label className="field">
            <span className="label">Currency</span>
            <select
              className="input"
              disabled={busy}
              value={currency}
              onChange={e => {
                setCurrency(e.target.value);
                setRate('');
                reset();
              }}
            >
              {Object.entries(CURRENCY_META)
                .filter(([code]) => code !== base)
                .map(([code, meta]) => (
                  <option key={code} value={code}>
                    {code} ({meta.symbol})
                  </option>
                ))}
            </select>
          </label>
          <label className="field">
            <span className="label">As of</span>
            <DatePicker
              required
              disabled={busy}
              value={through}
              onChange={d => {
                setThrough(d);
                reset();
              }}
            />
          </label>
          <label className="field">
            <span className="label">
              Closing rate ({base} per {currency})
            </span>
            <input
              className="input"
              inputMode="decimal"
              placeholder="Up to 6 decimal places"
              required
              disabled={busy}
              value={rate}
              onChange={e => {
                setRate(e.target.value);
                reset();
              }}
            />
          </label>
          <button className="btn btn-primary" disabled={busy || !rateMicros || !through}>
            {review.isPending ? 'Checking…' : 'Preview revaluation'}
          </button>
        </form>
        {rate && !rateMicros && <p role="alert">Enter a positive rate with up to six decimal places.</p>}
        {review.isError && <p role="alert">{review.error.message}</p>}
      </section>
      {data && (
        <>
          <section className="accounting-editor period-review">
            <div className="period-heading">
              <h3>Open balances · {date(through)}</h3>
              <strong>
                1 {currency} = {formatFxRate(data.rateMicros)} {base}
              </strong>
            </div>
            {!data.positions.length ? (
              <p>No open foreign balances for this date.</p>
            ) : (
              <>
                <div className="accounting-grid">
                  <table>
                    <thead>
                      <tr>
                        <th>Account</th>
                        <th>Native ({currency})</th>
                        <th>Booked</th>
                        <th>Prior adjustment</th>
                        <th>At closing rate</th>
                        <th>Gain / loss</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.positions.map(r => (
                        <tr key={r.accountId}>
                          <td>{r.account}</td>
                          <td>{formatMoney(r.nativeMinor, currency)}</td>
                          <td>{money(r.bookedMinor)}</td>
                          <td>{money(r.previousMinor)}</td>
                          <td>{money(r.targetMinor)}</td>
                          <td>
                            <strong>{money(r.adjustmentMinor)}</strong>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p>Credits and liabilities are negative. Gain or loss equals the translated balance less the booked balance and prior adjustments.</p>
                {locked ? (
                  <p>Closed through {date(data.closedThrough!)}. This preview is read-only.</p>
                ) : !adjusted ? (
                  <p role="status">No adjustment needed.</p>
                ) : (
                  <>
                    <div className="period-check">
                      <h3>Proposed journal</h3>
                      {data.positions
                        .filter(r => r.adjustmentMinor)
                        .map(r => (
                          <div className="period-item" key={r.accountId}>
                            <span>
                              {r.adjustmentMinor > 0 ? 'Debit' : 'Credit'} {r.account}
                            </span>
                            <span>{r.adjustmentMinor > 0 ? 'Credit' : 'Debit'} unrealized exchange gain or loss</span>
                            <strong>{money(Math.abs(r.adjustmentMinor))}</strong>
                          </div>
                        ))}
                      <p>
                        The journal posts on {date(through)} and reverses on {date(data.reversalDate)}. The original invoice, credit and payment amounts stay
                        unchanged.
                      </p>
                      {canPost ? (
                        <>
                          <label className="field">
                            <span className="label">Rate source and reason</span>
                            <input className="input" value={reason} maxLength={300} disabled={busy} onChange={e => setReason(e.target.value)} />
                          </label>
                          <div>
                            <button className="btn btn-primary" disabled={!reason.trim() || busy} onClick={() => post.mutate(data)}>
                              Post revaluation and reversal
                            </button>
                          </div>
                        </>
                      ) : (
                        <p>Posting requires journal posting permission.</p>
                      )}
                      {post.isError && <p role="alert">{post.error.message}</p>}
                    </div>
                  </>
                )}
              </>
            )}
          </section>
          <section className="accounting-editor period-review">
            <h3>Settlements and credits</h3>
            <p>Up to 100 recent allocations through {date(through)}. Expand a row to compare booked and settlement rates. Refunds reverse the original rate.</p>
            {!data.movements.length && <p>No allocations in {currency} for this date.</p>}
            {data.movements.map(m => (
              <details key={m.id} className="period-check">
                <summary>
                  {date(m.date)} · {m.voucher} · {formatMoney(m.nativeMinor, currency)} · {m.realizedMinor < 0 ? 'Loss' : 'Gain'}{' '}
                  {money(Math.abs(m.realizedMinor))}
                </summary>
                <div className="period-totals">
                  <div>
                    <small>Booked at {formatFxRate(m.bookedRateMicros)}</small>
                    <strong>{money(m.controlMinor)}</strong>
                  </div>
                  <div>
                    <small>Settled at {formatFxRate(m.settlementRateMicros)}</small>
                    <strong>{money(m.settlementMinor)}</strong>
                  </div>
                  <div>
                    <small>Realized gain / loss</small>
                    <strong>{money(m.realizedMinor)}</strong>
                  </div>
                  <div>
                    <small>Rounding debit / credit</small>
                    <strong>{money(m.roundingMinor)}</strong>
                  </div>
                </div>
                <p>Each rate applies to the change in the remaining balance. Any rounding difference posts separately.</p>
                {m.controlMinor || m.settlementMinor || m.realizedMinor ? (
                  <div>
                    <button className="btn btn-secondary btn-sm" onClick={() => view(m.id)}>
                      <Eye size={14} />
                      View journal
                    </button>
                  </div>
                ) : null}
              </details>
            ))}
          </section>
          {!!data.history.length && (
            <section className="accounting-editor period-review">
              <h3>Revaluation history</h3>
              {data.history.map(j => (
                <div className="period-item" key={j.id}>
                  <span>
                    {date(j.date)} · {j.voucher}
                    <br />
                    <small>{j.memo}</small>
                  </span>
                  <button className="btn btn-secondary btn-sm" onClick={() => view(j.id)}>
                    <Eye size={14} />
                    View journal
                  </button>
                </div>
              ))}
            </section>
          )}
        </>
      )}
    </div>
  );
}

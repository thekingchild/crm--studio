import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { RefreshCw, TrendingUp } from 'lucide-react';
import { formatMoney, planningPercentBps, statementMinor, type CashForecast as Forecast, type CashQuery } from '@crm-studio/shared';
import { formatDisplayDate as date } from '../../components/DatePicker.js';
import { apiFetch } from '../../lib/api.js';
import { CurrencyField } from './Budgets.js';

function Timeline({ data }: { data: Forecast }) {
  const [index, setIndex] = useState<number | null>(null);
  const money = (n: number) => formatMoney(n, data.currency);
  const daily = new Map(data.movements.map(m => [m.expected, m.balanceMinor]));
  let balance = data.openingMinor;
  const days = Array.from({ length: data.days }, (_, i) => {
    const day = new Date(Date.parse(data.asOf) + 86400000 * i).toISOString().slice(0, 10);
    balance = daily.get(day) ?? balance;
    return { day, balance };
  });
  const low = days.reduce((a, b) => (a.balance <= b.balance ? a : b));
  const selected = days[index ?? -1] ?? low;
  const min = Math.min(0, data.openingMinor, low.balance),
    max = Math.max(0, data.openingMinor, ...days.map(d => d.balance));
  const y = (n: number) => 106 - ((n - min) / (max - min || 1)) * 96;
  const path = 'M0 ' + y(data.openingMinor) + days.map((d, i) => ' H' + ((i + 1) * 800) / days.length + ' V' + y(d.balance)).join('');
  return (
    <div className="period-review">
      <div className="period-heading">
        <h3>Projected daily cash</h3>
        <span>
          {index === null ? 'Lowest close' : 'Projected close'} · {date(selected.day)} ·{' '}
          <strong style={{ color: selected.balance < 0 ? 'var(--red)' : 'var(--accent)' }}>{money(selected.balance)}</strong>
        </span>
      </div>
      <div
        className="cash-plot"
        onPointerMove={e => {
          const box = e.currentTarget.getBoundingClientRect();
          setIndex(Math.max(0, Math.min(days.length - 1, Math.floor(((e.clientX - box.left) * days.length) / box.width))));
        }}
        onPointerLeave={() => setIndex(null)}
      >
        <svg
          viewBox="0 0 800 116"
          preserveAspectRatio="none"
          role="img"
          aria-label={'Daily closing cash from ' + money(data.openingMinor) + ' to ' + money(data.closingMinor)}
        >
          <path d={path + ' V' + y(0) + ' H0 Z'} fill="var(--accent-soft)" />
          <path d={'M0 ' + y(0) + ' H800'} stroke="var(--text-3)" strokeDasharray="4 4" />
          <path d={path} fill="none" stroke="var(--accent)" vectorEffect="non-scaling-stroke" strokeWidth="2.5" />
          <path d={'M' + ((days.indexOf(selected) + 1) * 800) / days.length + ' 0 v116'} stroke="var(--accent)" strokeDasharray="3 4" />
        </svg>
      </div>
      <div className="period-heading">
        <small>{date(data.asOf)}</small>
        <small>Dashed line · zero cash</small>
        <small>{date(data.through)}</small>
      </div>
    </div>
  );
}

export function CashForecast({ base, initialDays }: { base: string; initialDays?: string }) {
  const [currency, setCurrency] = useState(base);
  const [opening, setOpening] = useState('');
  const [days, setDays] = useState(initialDays === '60' || initialDays === '90' ? Number(initialDays) : 30);
  const [percent, setPercent] = useState('100');
  const [delay, setDelay] = useState('0');
  const [overdue, setOverdue] = useState(false);
  const openingMinor = opening ? statementMinor(opening, currency) : null;
  const delayDays = Number(delay);
  const collectionBps = planningPercentBps(percent) ?? -1;
  const valid =
    (openingMinor !== null || (!opening && currency === base)) && collectionBps >= 0 && collectionBps <= 10000 && /^\d{1,3}$/.test(delay) && delayDays <= 365;
  const input: CashQuery = { currency, days, openingMinor, delayDays, collectionBps };
  const forecast = useQuery({
    queryKey: ['accounting', 'cash-forecast', input],
    queryFn: () => apiFetch<Forecast>('/api/v1/accounting/cash-forecast', { method: 'POST', body: JSON.stringify(input) }),
    enabled: valid,
    retry: false,
  });
  const data = valid ? forecast.data : null;
  const money = (n: number) => formatMoney(n, currency);
  const rows = data?.movements.filter(m => !overdue || m.overdue) ?? [];
  return (
    <div className="period-close planning cash-forecast">
      <section className="accounting-editor period-review">
        <div className="period-heading">
          <h2>
            <TrendingUp size={18} />
            Cash forecast
          </h2>
          <button className="btn btn-secondary" onClick={() => void forecast.refetch()} disabled={!valid || forecast.isFetching}>
            <RefreshCw size={15} />
            Refresh forecast
          </button>
        </div>
        <p>Estimate cash from current unpaid invoices and approved supplier bills. Changes here only affect this forecast.</p>
        <div className="accounting-filters">
          <CurrencyField
            value={currency}
            base={base}
            set={c => {
              setCurrency(c);
              setOpening('');
            }}
          />
          <label className="field">
            <span className="label">Horizon</span>
            <select className="input" value={days} onChange={e => setDays(Number(e.target.value))}>
              {[7, 30, 60, 90, 180, 365].map(d => (
                <option key={d} value={d}>
                  {d} days
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="label">Opening cash ({currency})</span>
            <input
              className="input"
              inputMode="decimal"
              value={opening}
              placeholder={base === currency ? 'Use ledger balance' : 'Enter amount'}
              onChange={e => setOpening(e.target.value)}
            />
          </label>
          <label className="field">
            <span className="label">Expected collection (%)</span>
            <input className="input" inputMode="decimal" value={percent} onChange={e => setPercent(e.target.value)} />
          </label>
          <label className="field">
            <span className="label">Collection delay (days)</span>
            <input className="input" inputMode="numeric" value={delay} onChange={e => setDelay(e.target.value)} />
          </label>
        </div>
        {!valid && (
          <p role="alert">
            {!opening && currency !== base
              ? 'Enter opening cash in ' + currency + '. The base balance is not converted.'
              : 'Check the opening amount, collection percentage (0–100) and delay (0–365 days).'}
          </p>
        )}
        {valid && forecast.isPending && <p role="status">Calculating cash flows…</p>}
        {valid && forecast.isError && <p role="alert">{forecast.error.message}</p>}
        {data && (
          <>
            <p>
              {data.openingSource === 'manual'
                ? 'Opening cash uses your estimate.'
                : 'Opening cash includes posted cash and mapped bank balances through today. Gateway clearing is excluded.'}{' '}
              Receipts use installment or invoice due dates plus the delay, net of applicable withholding. Supplier bills use the full unpaid amount. Past dates
              move to today, with bills first.
            </p>
            {data.pending > 0 && <p role="alert">{data.pending} pending source postings through today may affect opening cash. Review the posting queue.</p>}
            {data.unscheduledBills > 0 && <p role="alert">{data.unscheduledBills} unpaid bills without due dates are excluded.</p>}
          </>
        )}
      </section>
      {data && (
        <>
          <section className="accounting-editor period-review">
            <div className="period-totals">
              <div>
                <small>Opening cash</small>
                <strong>{money(data.openingMinor)}</strong>
              </div>
              <div>
                <small>Expected collections</small>
                <strong>{money(data.collectionsMinor)}</strong>
              </div>
              <div>
                <small>Scheduled bills</small>
                <strong>{money(data.billsMinor)}</strong>
              </div>
              <div>
                <small>Closing cash</small>
                <strong style={{ color: data.closingMinor < 0 ? 'var(--red)' : 'var(--accent)' }}>{money(data.closingMinor)}</strong>
              </div>
            </div>
            {!!data.openingAccounts?.length && (
              <details>
                <summary>Opening balance by account</summary>
                {data.openingAccounts.map(a => (
                  <div className="period-item" key={a.id}>
                    <span>{a.name}</span>
                    <strong>{money(a.balanceMinor)}</strong>
                  </div>
                ))}
              </details>
            )}
            <Timeline data={data} />
          </section>
          <section className="accounting-editor period-review">
            <div className="period-heading">
              <h3>Expected movements ({rows.length})</h3>
              <label>
                <input type="checkbox" checked={overdue} onChange={e => setOverdue(e.target.checked)} /> Overdue only
              </label>
            </div>
            <p>
              Overdue amounts in this forecast before assumptions · Receivables {money(data.overdueInMinor)} · Bills {money(data.overdueOutMinor)}. Running cash
              includes all rows.
            </p>
            {!rows.length ? (
              <p>No matching movements in {currency} during this period.</p>
            ) : (
              <div className="accounting-grid">
                <table>
                  <thead>
                    <tr>
                      <th>Source</th>
                      <th>Due</th>
                      <th>Expected</th>
                      <th>Outstanding</th>
                      <th>Withholding</th>
                      <th>Cash flow</th>
                      <th>Running cash</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r, i) => (
                      <tr key={r.id + '-' + i}>
                        <td>
                          {r.kind === 'invoice' ? 'Invoice' : 'Bill'} · {r.reference} {r.overdue && <span className="badge amber">Overdue</span>}
                        </td>
                        <td>{date(r.due)}</td>
                        <td>{date(r.expected)}</td>
                        <td>{money(r.dueMinor)}</td>
                        <td>{money(r.withheldMinor)}</td>
                        <td style={{ color: r.cashMinor < 0 ? 'var(--red)' : 'var(--green)' }}>{money(r.cashMinor)}</td>
                        <td>{money(r.balanceMinor)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

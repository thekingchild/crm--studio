import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Printer, Plus, X } from 'lucide-react';
import {
  computeTaxReview,
  formatMoney,
  sampleTaxReview,
  statementMinor,
  taxReviewCsv,
  taxReviewSchema,
  vatTreatments,
  type TaxReviewAccounts,
  type TaxPolicy,
  type TaxAction,
  type TaxReviewInput,
  type TaxReviewVersion,
} from '@crm-studio/shared';
import { DatePicker, formatDisplayDate } from '../../components/DatePicker.js';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';
import './tax-review.css';

type Account = { number: string; name: string };
type Data = { policy: TaxPolicy; review: TaxReviewVersion | null; latest: number; chart: { vat: Account[]; wht: Account[]; controls: TaxReviewAccounts } };
type Calculation = TaxReviewVersion['result'];
type Line = TaxReviewInput['lines'][number];
const path = '/api/v1/accounting/tax-reviews';
const money = (minor: number) => formatMoney(minor, 'NGN');
const decimal = (minor: number) => Math.trunc(minor / 100) + '.' + String(minor % 100).padStart(2, '0');
const queryKey = ['accounting', 'tax-reviews'];

export function TaxReview({ canSave }: { canSave: boolean }) {
  const [version, setVersion] = useState<number>();
  const [editing, edit] = useState(false);
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: [...queryKey, version ?? 'latest'],
    queryFn: () => apiFetch<Data>(path + (version ? '?version=' + version : '')),
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    staleTime: 0,
  });
  const data = query.data;
  if (query.isError)
    return (
      <div role="alert">
        {query.error.message}{' '}
        <button className="btn btn-secondary" onClick={() => void query.refetch()}>
          Retry
        </button>
      </div>
    );
  if (!data) return <p role="status">Loading tax examples…</p>;
  const { review, latest, chart } = data;
  const current = review?.version ?? 0;
  const drafting = editing || !review;
  function load(id?: number) {
    edit(false);
    setVersion(id);
  }
  return (
    <div className="tax-review">
      <div className="tax-header">
        <div>
          <h2>Nigeria · Tax &amp; withholding</h2>
          <p>NGN · Saving a sample leaves invoices, payments and the ledger unchanged.</p>
        </div>
        <span className={data.policy.enabled ? 'badge green' : 'badge amber'}>
          {data.policy.enabled ? 'Live posting · v' + data.policy.approved?.version : 'Posting disabled'}
        </span>
      </div>
      {review && (
        <div className="accounting-actions">
          <strong>
            Version {current} of {latest}
          </strong>
          <small>Saved {new Date(review.createdAt).toLocaleString()}</small>
          {editing ? (
            <button className="btn btn-secondary" onClick={() => edit(false)}>
              Cancel changes
            </button>
          ) : (
            <>
              <button className="btn btn-secondary btn-sm" disabled={current <= 1} onClick={() => load(current - 1)}>
                Previous version
              </button>
              <button className="btn btn-secondary btn-sm" disabled={current >= latest} onClick={() => load(current + 1)}>
                Next version
              </button>
              {current !== latest && (
                <button className="btn btn-secondary btn-sm" onClick={() => load()}>
                  Latest version
                </button>
              )}
              {canSave && (
                <button className="btn btn-primary" onClick={() => edit(true)}>
                  New version
                </button>
              )}
            </>
          )}
        </div>
      )}
      {!drafting && <TaxControls key={current} version={current} policy={data.policy} canSave={canSave} />}
      {drafting ? (
        <Draft
          key={current}
          chart={chart}
          canSave={canSave}
          initial={review?.input ?? sampleTaxReview}
          latest={latest}
          saved={async value => {
            await qc.invalidateQueries({ queryKey, refetchType: 'none' });
            qc.setQueryData([...queryKey, 'latest'], { ...data, latest: value.version, review: value });
            load();
          }}
          reload={() => {
            load();
            void qc.invalidateQueries({ queryKey });
          }}
        />
      ) : (
        <Report key={current} input={review.input} result={review.result} version={current} />
      )}
    </div>
  );
}

function Amount({ label, value, change }: { label: string; value: number; change: (v: number) => void }) {
  return (
    <label className="field">
      <span className="label">{label}</span>
      <input
        className="input"
        inputMode="decimal"
        required
        defaultValue={decimal(value)}
        aria-invalid={value < 0}
        onChange={e => change(statementMinor(e.target.value.trim(), 'NGN') ?? -1)}
      />
    </label>
  );
}

function Draft({
  chart,
  initial,
  latest,
  canSave,
  saved,
  reload,
}: {
  chart: Data['chart'];
  initial: TaxReviewInput;
  latest: number;
  canSave: boolean;
  saved: (v: TaxReviewVersion) => Promise<void>;
  reload: () => void;
}) {
  const [v, set] = useState(initial);
  const [ids, setIds] = useState(() => initial.lines.map(() => crypto.randomUUID()));
  const [baseVersion] = useState(latest);
  const [requestId, setId] = useState(() => crypto.randomUUID());
  const submit = useMutation({
    mutationFn: () => apiFetch<{ review: TaxReviewVersion }>(path, { method: 'POST', body: JSON.stringify({ input: v, requestId, baseVersion }) }),
    onSuccess: r => saved(r.review),
    retry: false,
  });
  function change(patch: Partial<TaxReviewInput>) {
    submit.reset();
    setId(crypto.randomUUID());
    set({ ...v, ...patch });
  }
  function updateLine(i: number, patch: Partial<Line>) {
    change({ lines: v.lines.map((l, n) => (i === n ? { ...l, ...patch } : l)) });
  }
  const parsed = taxReviewSchema.safeParse(v);
  let result: Calculation | undefined;
  let problem = '';
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const key = issue?.path[0];
    const names: Record<string, string> = { vatBps: 'VAT rate', whtBps: 'Withholding rate', paymentBps: 'Payment', creditBps: 'Credit' };
    const label = typeof key === 'string' ? names[key] : undefined;
    problem = label
      ? label + ' must be between ' + (key === 'vatBps' ? '0.01' : '0') + ' and 100%, with up to two decimal places.'
      : key === 'lines' && issue?.path[2] === 'amountMinor'
        ? 'Enter a positive NGN amount up to 100 billion with at most two decimal places for item ' + (Number(issue.path[1]) + 1) + '.'
        : (issue?.message ?? 'Check the inputs');
  } else if (!chart.vat.some(a => a.number === v.vatAccount) || !chart.wht.some(a => a.number === v.whtAccount))
    problem = 'Choose an available account for each tax.';
  else
    try {
      result = computeTaxReview(parsed.data, chart.controls);
    } catch (err) {
      problem = err instanceof Error ? err.message : 'Check the example';
    }
  function day(label: string, key: 'effectiveOn' | 'invoiceDate' | 'creditDate' | 'paymentDate' | 'reversalDate', min?: string) {
    return (
      <label className="field">
        <span className="label">{label}</span>
        <DatePicker aria-label={label} required min={min} value={v[key]} onChange={date => change({ [key]: date })} />
      </label>
    );
  }
  function rate(label: string, key: 'vatBps' | 'whtBps' | 'paymentBps' | 'creditBps') {
    return <Amount label={label + ' (%)'} value={v[key]} change={n => change({ [key]: n })} />;
  }
  function tax(kind: 'vat' | 'wht', label: string) {
    const code = kind === 'vat' ? 'vatCode' : 'whtCode',
      account = kind === 'vat' ? 'vatAccount' : 'whtAccount';
    return (
      <div className="tax-fields">
        <label className="field">
          <span className="label">{label} code</span>
          <input className="input" maxLength={32} required value={v[code]} onChange={e => change({ [code]: e.target.value.toUpperCase() })} />
        </label>
        {rate(label + ' rate', kind === 'vat' ? 'vatBps' : 'whtBps')}
        <label className="field">
          <span className="label">{label} account</span>
          <select className="input" value={v[account]} required onChange={e => change({ [account]: e.target.value })}>
            {!chart[kind].some(a => a.number === v[account]) && (
              <option value={v[account]} disabled>
                Choose account
              </option>
            )}
            {chart[kind].map(a => (
              <option key={a.number} value={a.number}>
                {a.number} · {a.name}
              </option>
            ))}
          </select>
        </label>
      </div>
    );
  }
  return (
    <>
      <form
        onSubmit={e => {
          e.preventDefault();
          if (canSave && result && !submit.isPending) submit.mutate();
        }}
      >
        <fieldset disabled={submit.isPending}>
          <section className="accounting-editor">
            <h3>Tax rules · Draft version {baseVersion + 1}</h3>
            <p>Use sample data only. The withholding rate and eligibility are assumptions for review.</p>
            <div className="tax-fields">
              {day('Effective from', 'effectiveOn')}
              <label className="field">
                <span className="label">Rounding per line</span>
                <select className="input" value={v.rounding} onChange={e => change({ rounding: e.target.value as TaxReviewInput['rounding'] })}>
                  <option value="half-up">Half up</option>
                  <option value="half-even">Half to even</option>
                </select>
              </label>
              {day('Invoice date', 'invoiceDate', v.effectiveOn)}
            </div>
            {tax('vat', 'VAT')}
            {tax('wht', 'Withholding')}
          </section>
          <section className="accounting-editor">
            <div className="tax-header">
              <h3>Sample invoice</h3>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={ids.length >= 50}
                onClick={() => {
                  setIds([...ids, crypto.randomUUID()]);
                  change({ lines: [...v.lines, { name: '', amountMinor: 0, treatment: 'exclusive', withhold: false }] });
                }}
              >
                <Plus size={15} /> Add item
              </button>
            </div>
            {v.lines.map((l, i) => (
              <div key={ids[i]} className="tax-line">
                <label className="field">
                  <span className="label">Item {i + 1}</span>
                  <input className="input" required maxLength={100} value={l.name} onChange={e => updateLine(i, { name: e.target.value })} />
                </label>
                <Amount label="Amount (NGN)" value={l.amountMinor} change={amountMinor => updateLine(i, { amountMinor })} />
                <label className="field">
                  <span className="label">VAT treatment</span>
                  <select className="input" value={l.treatment} onChange={e => updateLine(i, { treatment: e.target.value as Line['treatment'] })}>
                    {Object.entries(vatTreatments).map(([key, text]) => (
                      <option key={key} value={key}>
                        {text}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="accounting-actions">
                  <label className="row">
                    <input type="checkbox" checked={l.withhold} onChange={e => updateLine(i, { withhold: e.target.checked })} /> Withhold
                  </label>
                  <button
                    className="ibtn"
                    type="button"
                    aria-label={'Remove item ' + (i + 1)}
                    disabled={ids.length === 1}
                    onClick={() => {
                      setIds(ids.filter((_, n) => n !== i));
                      change({ lines: v.lines.filter((_, n) => n !== i) });
                    }}
                  >
                    <X size={15} />
                  </button>
                </div>
              </div>
            ))}
          </section>
          <section className="accounting-editor">
            <h3>Credit and payment</h3>
            <p>Apply the credit proportionally to each line. Settle a share of the remaining invoice and withhold only on the eligible net amount.</p>
            <div className="tax-fields">
              {rate('Credit', 'creditBps')}
              {v.creditBps > 0 && day('Credit date', 'creditDate', v.invoiceDate)}
              {rate('Payment', 'paymentBps')}
              {v.paymentBps > 0 && day('Payment date', 'paymentDate', v.creditBps ? v.creditDate : v.invoiceDate)}
              <label className="row">
                <input type="checkbox" checked={v.reverse} onChange={e => change({ reverse: e.target.checked })} /> Reverse payment
              </label>
              {v.reverse && day('Reversal date', 'reversalDate', v.paymentDate)}
            </div>
            <label className="field">
              <span className="label">Review notes</span>
              <textarea
                className="input"
                rows={2}
                maxLength={500}
                placeholder="Record assumptions and questions for your reviewer"
                value={v.notes}
                onChange={e => change({ notes: e.target.value })}
              />
            </label>
            {problem && <div role="alert">{problem}</div>}
            {submit.isError && (
              <div role="alert">
                {submit.error.message}{' '}
                <button type="button" className="btn btn-secondary" onClick={reload}>
                  Reload latest
                </button>
              </div>
            )}
            <div className="accounting-actions">
              {canSave ? (
                <button className="btn btn-primary" type="submit" disabled={!result || submit.isPending}>
                  {submit.isPending ? 'Saving…' : 'Save review version'}
                </button>
              ) : (
                <p>Manage Accounts permission is required to save a version.</p>
              )}
              <span className="muted">Saved versions are read-only.</span>
            </div>
          </section>
        </fieldset>
      </form>
      {result && parsed.success && <Report input={parsed.data} result={result} version={0} />}
    </>
  );
}

function Report({ input: v, result: r, version }: Pick<TaxReviewVersion, 'input' | 'result' | 'version'>) {
  const [start, setFrom] = useState<string>();
  const [end, setTo] = useState<string>();
  const from = start ?? v.invoiceDate;
  const to = end ?? r.events.at(-1)!.date;
  function download() {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([taxReviewCsv({ input: v, result: r, version }, from, to)], { type: 'text/csv;charset=utf-8' }));
    a.download = 'NGN-sample-v' + version + '-' + from + '-' + to + '.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  const report = (
    <>
      <section className="accounting-editor">
        <h3>Nigeria · NGN · {version ? 'Version ' + version : 'Draft'} · Sample only</h3>
        <p>
          Effective {formatDisplayDate(v.effectiveOn)} · {v.vatCode} {decimal(v.vatBps)}% → {v.vatAccount} · {v.whtCode} {decimal(v.whtBps)}% → {v.whtAccount} ·{' '}
          {v.rounding === 'half-up' ? 'Half up' : 'Half to even'} per line
        </p>
        <div className="tax-totals">
          {(
            [
              ['Invoice total', r.grossMinor],
              ['VAT on invoice', r.vatMinor],
              ['Credit applied', r.creditMinor],
              ['Payment withholding', r.withheldMinor],
              ['Bank receipt', r.cashMinor],
              ['Balance due', r.balanceMinor],
            ] as const
          ).map(([label, a]) => (
            <div key={label}>
              <small>{label}</small>
              <strong>{money(a)}</strong>
            </div>
          ))}
        </div>
        <p>
          Credit {decimal(v.creditBps)}% including {money(r.creditVatMinor)} VAT · Payment {decimal(v.paymentBps)}% · Withholding base {money(r.baseMinor)}
        </p>
        {v.reverse && <strong>Payment reversed. The receipt and withholding have both been cancelled.</strong>}
        <p>Rates, eligibility, account mappings and rounding are for review only.</p>
        {v.notes && <p>{v.notes}</p>}
      </section>
      <div className="accounting-grid">
        <table>
          <caption>Invoice breakdown</caption>
          <thead>
            <tr>
              <th>Item</th>
              <th>Tax code</th>
              <th>Withhold</th>
              <th>Net</th>
              <th>VAT</th>
              <th>Gross</th>
            </tr>
          </thead>
          <tbody>
            {r.lines.map((l, i) => (
              <tr key={i}>
                <td>
                  {l.name}
                  <br />
                  <small>{vatTreatments[l.treatment]}</small>
                </td>
                <td>{l.code}</td>
                <td>{l.withhold ? 'Yes' : 'No'}</td>
                <td>{money(l.netMinor)}</td>
                <td>{money(l.vatMinor)}</td>
                <td>{money(l.grossMinor)}</td>
              </tr>
            ))}
            <tr className="accounting-total">
              <th colSpan={3}>Total</th>
              <td>{money(r.netMinor)}</td>
              <td>{money(r.vatMinor)}</td>
              <td>{money(r.grossMinor)}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div className="accounting-grid">
        <table>
          <caption>Customer statement</caption>
          <thead>
            <tr>
              <th>Date</th>
              <th>Activity</th>
              <th>Change</th>
              <th>Balance</th>
            </tr>
          </thead>
          <tbody>
            {r.events.map((e, i) => (
              <tr key={e.name}>
                <td>{formatDisplayDate(e.date)}</td>
                <td>{e.name}</td>
                <td>{money(e.balanceMinor - (r.events[i - 1]?.balanceMinor ?? 0))}</td>
                <td>{money(e.balanceMinor)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="accounting-grid">
        <table>
          <caption>Journal preview · Unposted</caption>
          <thead>
            <tr>
              <th>Activity</th>
              <th>Account</th>
              <th>Debit</th>
              <th>Credit</th>
            </tr>
          </thead>
          <tbody>
            {r.events.flatMap(e =>
              e.entries.map(a => (
                <tr key={e.name + a.account}>
                  <td>{e.name}</td>
                  <td>{a.account}</td>
                  <td>{money(a.debitMinor)}</td>
                  <td>{money(a.creditMinor)}</td>
                </tr>
              )),
            )}
          </tbody>
        </table>
      </div>
    </>
  );
  return (
    <>
      {report}
      <section className="accounting-editor">
        <h3>Export this example</h3>
        <p>The CSV includes journal entries in the selected period, in kobo. Print the full example to save a PDF.</p>
        <div className="accounting-filters">
          <label className="field">
            <span className="label">Period start</span>
            <DatePicker aria-label="Period start" required value={from} onChange={setFrom} presets="range" />
          </label>
          <label className="field">
            <span className="label">Period end</span>
            <DatePicker aria-label="Period end" required value={to} onChange={setTo} presets="range" />
          </label>
          <button type="button" className="btn btn-secondary" disabled={from > to} onClick={download}>
            <Download size={15} /> Export sample CSV
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => window.print()}>
            <Printer size={15} /> Print / Save PDF
          </button>
        </div>
        {from > to ? (
          <p role="alert">Period end must be on or after the start.</p>
        ) : (
          !r.events.some(e => e.date >= from && e.date <= to) && <p>No activity in this period.</p>
        )}
      </section>
      {createPortal(<div className="tax-review tax-print">{report}</div>, document.body)}
    </>
  );
}

function TaxControls({ version, policy, canSave }: { version: number; policy: TaxPolicy; canSave: boolean }) {
  const { session, can } = useAuth();
  const client = useQueryClient();
  const [reason, setReason] = useState('');
  const { pending, approved, enabled, revision, history } = policy;
  const reviewing = pending?.rules.version === version;
  const independent = reviewing && session && ![pending.author, pending.requestedBy].includes(session.user.id);
  const selected = approved?.version === version;
  const actions: [TaxAction['action'], string][] = [];
  if (!pending && !selected && canSave) actions.push(['submit', 'Request approval']);
  if (independent && can('finance:approve')) {
    if (!enabled) actions.push(['approve', 'Approve rules']);
    actions.push(['reject', 'Reject rules']);
  }
  if (selected && can('workspace:manage')) actions.push(enabled ? ['disable', 'Disable live posting'] : ['enable', 'Enable live posting']);
  const decision = useMutation({
    mutationFn: (action: TaxAction['action']) => apiFetch(path + '/control', { method: 'POST', body: JSON.stringify({ version, action, revision, reason }) }),
    onSuccess: async () => {
      setReason('');
      await Promise.all([client.invalidateQueries({ queryKey }), client.invalidateQueries({ queryKey: ['tax-rules'] })]);
    },
  });
  return (
    <section className="accounting-editor card" style={{ padding: 16 }}>
      <div className="tax-header">
        <h3>Live posting controls</h3>
        <button className="btn btn-sm btn-secondary" onClick={() => void client.invalidateQueries({ queryKey })}>
          Refresh status
        </button>
      </div>
      <p>
        {approved
          ? 'Approved version ' +
            approved.version +
            ' · ' +
            approved.vatCode +
            ' ' +
            approved.vatBps / 100 +
            '% · ' +
            approved.whtCode +
            ' ' +
            approved.whtBps / 100 +
            '%'
          : 'No rules approved.'}{' '}
        {pending ? 'Version ' + pending.rules.version + ' awaits independent approval.' : ''}
      </p>
      {reviewing && (
        <p>
          Request — {pending.reason} {enabled ? 'Disable the current rules before approving a replacement.' : ''}{' '}
          {!independent ? 'The author and requester cannot decide this review.' : ''}
        </p>
      )}
      {actions.length > 0 && (
        <>
          <p>
            {selected
              ? enabled
                ? 'Disabling stops new tax invoices. Existing invoices retain their rules for payments and credits.'
                : 'Enabling makes this version available for new NGN tax invoices. Existing documents stay unchanged.'
              : 'Verify the rates, eligibility, effective date, rounding and ledger accounts with your tax adviser. Only the rules and mappings carry over to new invoices.'}
          </p>
          <label className="field">
            <span className="label">Decision reason</span>
            <input
              className="input"
              maxLength={500}
              value={reason}
              onChange={e => setReason(e.target.value)}
              placeholder="Record the checks or changes behind this decision"
            />
          </label>
          <div className="accounting-actions">
            {actions.map(([action, label]) => (
              <button
                key={action}
                className={'btn ' + (['disable', 'reject'].includes(action) ? 'btn-secondary' : 'btn-primary')}
                disabled={!reason.trim() || decision.isPending}
                onClick={() => decision.mutate(action)}
              >
                {label}
              </button>
            ))}
          </div>
        </>
      )}
      {decision.isError && <p role="alert">{decision.error.message}</p>}
      {history.length > 0 && (
        <details>
          <summary>Decision history ({history.length})</summary>
          {[...history].reverse().map((e, i) => (
            <p key={i} style={{ marginTop: 8 }}>
              <strong>
                v{e.version} · {e.action}
              </strong>{' '}
              — {e.reason}
              <br />
              <small>
                {new Date(e.at).toLocaleString()} · Staff ID {e.actor}
              </small>
            </p>
          ))}
        </details>
      )}
    </section>
  );
}

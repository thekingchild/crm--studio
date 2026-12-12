import { useAuth } from '../auth/AuthContext.js';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  formatMoney,
  settlementByteLimit,
  settlementPageLimit,
  type SettlementTotal,
  type SettlementInput,
  type SettlementReview,
  type SettlementSummary,
} from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';
import { StatementReview } from './StatementReview.js';

const endpoint = '/api/v1/accounting/settlements';
const providers = { paystack: 'Paystack', flutterwave: 'Flutterwave' };
type Navigate = (route: string, params?: Record<string, string>) => void;

function Breakdown({ review, go }: { review: SettlementReview; go: Navigate }) {
  const client = useQueryClient();
  const [onlyIssues, filter] = useState(false);
  const [bank, open] = useState<SettlementReview['bankLines'][number]>();
  const money = (n: number) => formatMoney(n, review.currency);
  const pending = review.lines.filter(row => row.issues.length);
  const saved = review.saved;
  const { can } = useAuth();
  const transfer = review.transfer;
  const [confirm, setConfirm] = useState('');
  const chart = useQuery({
    queryKey: ['accounting', 'payment-accounts'],
    queryFn: () => apiFetch<{ accounts: { id: string; number: string; name: string }[] }>('/api/v1/accounting/accounts'),
    enabled: !!transfer,
  });
  const label = (id: string) => {
    const a = chart.data?.accounts.find(a => a.id === id);
    return a ? a.number + ' · ' + a.name : '…';
  };
  const post = useMutation({
    mutationFn: (token: string) => apiFetch(endpoint + '/' + saved!.id + '/transfer', { method: 'POST', body: JSON.stringify({ token }) }),
    onSuccess: async () => {
      setConfirm('');
      await client.invalidateQueries({ queryKey: ['accounting'] });
    },
  });

  const amounts: [string, number][] = [
    ['Gross charged', review.grossMinor],
    ['Customer fees', -review.customerFeeMinor],
    ['Merchant fees', -review.merchantFeeMinor],
    ...(review.unclassifiedFeeMinor ? [['Unallocated fees', -review.unclassifiedFeeMinor] as [string, number]] : []),
    ['Refunds', -review.refundMinor],
    ['Adjustments', review.adjustmentMinor],
    ['Calculated net', review.netMinor + review.differenceMinor],
    ['Provider payout', review.netMinor],
    ['Difference', review.differenceMinor],
  ];
  return (
    <>
      <header>
        <h2>
          {providers[review.provider]} · {review.payoutId}
        </h2>
        <p>
          {review.dateBasis === 'due' ? 'Due ' : ''}
          {review.date} · {review.currency} · {review.lines.length} movements{review.reference !== review.payoutId ? ' · ' + review.reference : ''}
        </p>
        {saved && (
          <p className="muted">
            Saved {new Date(saved.importedAt).toLocaleString()} by {saved.importedBy}
          </p>
        )}
        {saved?.voided && (
          <p role="status">
            Voided by {saved.voided.by} on {new Date(saved.voided.at).toLocaleString()} · {saved.voided.reason}
          </p>
        )}
      </header>
      <dl className="payout-totals">
        {amounts.map(([label, n]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{money(n)}</dd>
          </div>
        ))}
      </dl>
      <h3>{pending.length ? pending.length + ' movements need review' : 'Movement checks passed'}</h3>
      {review.issues.map((message, i) => (
        <p role="alert" key={i}>
          {message}
        </p>
      ))}
      {pending.length > 0 && (
        <label>
          <input type="checkbox" checked={onlyIssues} onChange={event => filter(event.target.checked)} /> Show only unresolved movements
        </label>
      )}
      {review.lines.length > 0 && (
        <div className="accounting-grid statement-preview">
          <table>
            <thead>
              <tr>
                <th>Movement</th>
                <th>Reference</th>
                <th className="accounting-amount">Amount</th>
                <th className="accounting-amount">Fees</th>
                <th>CRM records</th>
                <th>Review</th>
              </tr>
            </thead>
            <tbody>
              {(onlyIssues && pending.length ? pending : review.lines).map((line, index) => (
                <tr key={index}>
                  <td>
                    {line.kind === 'charge' ? 'Charge' : 'Refund'} · {line.transactionId || 'Missing ID'}
                    {line.refundId && <div>Refund ID · {line.refundId}</div>}
                  </td>
                  <td>{line.reference || '—'}</td>
                  <td className="accounting-amount">{money(line.kind === 'refund' ? -line.amountMinor : line.amountMinor)}</td>
                  <td className="accounting-amount">{money(line.feeMinor)}</td>
                  <td>
                    {line.paymentId ? (
                      <button className="accounting-link" onClick={() => go('payments', { id: line.paymentId! })}>
                        Payment
                      </button>
                    ) : (
                      '—'
                    )}
                    {saved &&
                      line.journals.map(j => (
                        <div key={j.id}>
                          <button className="accounting-link" onClick={() => go('accounting', { tab: 'settlements', settlement: saved.id, journal: j.id })}>
                            {j.voucher}
                          </button>
                        </div>
                      ))}
                  </td>
                  <td>{line.issues.length ? line.issues.map(issue => <div key={issue}>{issue}</div>) : 'Linked'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {saved && !saved.voided && (
        <>
          {transfer && (
            <section className="panel col" style={{ padding: 14, gap: 10 }}>
              <h3>Settlement transfer · {money(review.netMinor)}</h3>
              <p>
                Debit {label(transfer.bankId)} · Credit {label(transfer.clearingId)}
              </p>
              {transfer.journalId ? (
                <button
                  className="btn btn-secondary"
                  onClick={() => go('accounting', { tab: 'settlements', settlement: saved.id, journal: transfer.journalId! })}
                >
                  {transfer.reversed ? 'View reversed transfer' : 'View transfer journal'}
                </button>
              ) : (
                can('accounting:post') &&
                chart.data && (
                  <>
                    <label>
                      <input type="checkbox" checked={confirm === transfer.token} onChange={e => setConfirm(e.target.checked ? transfer.token : '')} /> I
                      verified the payout and checked that no manual transfer already exists.
                    </label>
                    <div>
                      <button className="btn btn-primary" disabled={confirm !== transfer.token || post.isPending} onClick={() => post.mutate(confirm)}>
                        Post settlement transfer
                      </button>
                    </div>
                  </>
                )
              )}
              {post.error && <p role="alert">{post.error.message}</p>}
            </section>
          )}
          <h3>Bank reconciliation</h3>
          <p>
            {review.dateBasis === 'due'
              ? 'Bank suggestions require a confirmed processing date.'
              : review.bankLines.length
                ? 'Check these open statement lines against the payout reference.'
                : 'No available exact bank line in the same currency within seven days.'}{' '}
            Match only against a separately posted clearing transfer.
          </p>
          <div className="accounting-actions">
            {review.bankLines.map(line => (
              <button key={line.lineId} className="btn btn-secondary" onClick={() => open(line)}>
                Review bank line · {line.date} · {line.reference || money(review.netMinor)}
              </button>
            ))}
            <button className="accounting-link" onClick={() => go('accounting', { tab: 'statements' })}>
              Browse statements
            </button>
          </div>
          {bank && (
            <StatementReview
              key={bank.lineId}
              id={bank.statementId}
              initialLine={bank.lineId}
              close={() => {
                open(undefined);
                void client.invalidateQueries({ queryKey: ['accounting', 'settlement', saved.id] });
              }}
              closeLabel="Back to payout"
            />
          )}
        </>
      )}
    </>
  );
}

async function reportInput(form: FormData, provider: SettlementInput['provider']): Promise<SettlementInput> {
  const files = [...form.getAll('report'), ...form.getAll('pages')].filter((item): item is File => item instanceof File);
  const payoutId = form.get('payoutId');
  const limit = settlementPageLimit + (payoutId ? 1 : 0);
  if (!files.length || files.some(f => !f.size) || files.reduce((total, f) => total + f.size, 0) > settlementByteLimit)
    throw Error('Choose non-empty JSON files up to 1 MiB combined.');
  if (files.length > limit) throw Error('Select at most ' + settlementPageLimit + ' pages.');
  const [json, ...pages] = await Promise.all(files.map(async f => new TextDecoder('utf-8', { fatal: true }).decode(await f.arrayBuffer())));
  return { provider, json: json!, ...(pages.length ? { pages } : {}), ...(payoutId ? { payoutId: String(payoutId) } : {}) };
}

function ImportPayout({ go, onSaved }: { go: Navigate; onSaved: (id: string) => void }) {
  const [provider, select] = useState<SettlementInput['provider']>('paystack');
  const [separate, setSeparate] = useState(false);
  const paystackPages = provider === 'paystack' && separate;
  const preview = useMutation({
    gcTime: 0,
    mutationFn: async (form: FormData) => {
      const input = await reportInput(form, provider);
      const review = await apiFetch<SettlementReview>(endpoint + '/preview', { method: 'POST', body: JSON.stringify(input) });
      return { input, review };
    },
  });
  const save = useMutation({
    gcTime: 0,
    mutationFn: async () => {
      const { input, review } = preview.data!;
      return apiFetch<SettlementSummary>(endpoint, { method: 'POST', body: JSON.stringify({ ...input, fingerprint: review.fingerprint }) });
    },
    onSuccess: row => onSaved(row.id),
  });
  const review = preview.data?.review;
  return (
    <>
      <form
        onChange={() => {
          preview.reset();
          save.reset();
        }}
        onSubmit={event => {
          event.preventDefault();
          preview.mutate(new FormData(event.currentTarget));
        }}
      >
        <fieldset className="statement-fields" disabled={preview.isPending || save.isPending}>
          <h2>Import a payout</h2>
          <p>Use a redacted test report for one payout. Saving it creates no payments or journals.</p>
          <div className="accounting-filters">
            <label className="field">
              <span className="label">Gateway</span>
              <select className="input" value={provider} onChange={event => select(event.target.value as SettlementInput['provider'])}>
                <option value="paystack">Paystack</option>
                <option value="flutterwave">Flutterwave</option>
              </select>
            </label>
            {provider === 'paystack' && (
              <label className="field">
                <span className="label">Paystack files</span>
                <select className="input" value={separate ? 'separate' : 'combined'} onChange={e => setSeparate(e.target.value === 'separate')}>
                  <option value="combined">Combined JSON</option>
                  <option value="separate">Settlement list and transaction pages</option>
                </select>
              </label>
            )}
            {paystackPages && (
              <label className="field">
                <span className="label">Payout ID</span>
                <input className="input" name="payoutId" required inputMode="numeric" maxLength={20} pattern="[0-9]+" />
              </label>
            )}
            <label className="field">
              <span className="label">{paystackPages ? 'Settlement list JSON' : 'Settlement JSON'}</span>
              <input
                key={provider + String(separate)}
                type="file"
                multiple={provider === 'flutterwave'}
                className="input"
                name="report"
                required
                accept=".json,application/json"
              />
            </label>
            {paystackPages && (
              <label className="field">
                <span className="label">Transaction pages</span>
                <input type="file" className="input" name="pages" multiple required accept=".json,application/json" />
              </label>
            )}
            <button className="btn btn-primary">{preview.isPending ? 'Checking…' : 'Preview payout'}</button>
          </div>
          <p className="muted">
            {paystackPages
              ? 'Choose the settlement list containing the payout ID and every transaction page for that ID. Check that the pages belong to this payout.'
              : provider === 'paystack'
                ? 'Combine one settlement object and all transactions in a JSON file with keys “settlement” and “transactions”. Use minor units.'
                : 'Select all v3 Get a settlement JSON pages for one payout. Use major units.'}{' '}
            Maximum {settlementPageLimit} pages, 1 MiB combined and 1,000 movements.
          </p>
        </fieldset>
      </form>
      {(preview.error || save.error) && <p role="alert">{(preview.error ?? save.error)?.message}</p>}
      {review && (
        <>
          <Breakdown review={review} go={go} />
          <div className="accounting-actions">
            {review.saved ? (
              <button className="btn btn-secondary" onClick={() => onSaved(review.saved!.id)}>
                Open saved payout
              </button>
            ) : (
              !review.differenceMinor && (
                <button className="btn btn-primary" disabled={save.isPending} onClick={() => save.mutate()}>
                  {save.isPending ? 'Saving…' : 'Save for review'}
                </button>
              )
            )}
          </div>
        </>
      )}
    </>
  );
}

function PayoutTotals() {
  const totals = useQuery({
    queryKey: ['accounting', 'settlements', 'totals'],
    queryFn: () => apiFetch<{ totals: SettlementTotal[] }>(endpoint + '/totals'),
  });
  if (totals.isError)
    return (
      <p role="alert">
        Could not load payout totals. {totals.error.message}{' '}
        <button className="accounting-link" onClick={() => void totals.refetch()}>
          Retry totals
        </button>
      </p>
    );
  if (totals.isPending) return <p role="status">Calculating totals…</p>;
  if (!totals.data.totals.length) return null;
  return (
    <section className="accounting-editor col statement-review">
      <h3>Active payouts by currency</h3>
      <p className="muted">All saved payouts across all pages, including unresolved reports. Voided payouts are excluded.</p>
      <div className="accounting-grid">
        <table>
          <thead>
            <tr>
              <th>Gateway</th>
              <th>Currency</th>
              <th>Payouts</th>
              {['Gross', 'Fees', 'Refunds', 'Adjustments', 'Provider net'].map(title => (
                <th className="accounting-amount" key={title}>
                  {title}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {totals.data.totals.map(row => (
              <tr key={row.provider + row.currency}>
                <td>{providers[row.provider]}</td>
                <td>{row.currency}</td>
                <td>{row.payouts}</td>
                {[row.grossMinor, -row.feesMinor, -row.refundMinor, row.adjustmentMinor, row.netMinor].map((amount, i) => (
                  <td key={i} className="accounting-amount">
                    {formatMoney(amount, row.currency)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function GatewaySettlements({ go, id }: { go: Navigate; id?: string }) {
  const [page, setPage] = useState(1);
  const [adding, add] = useState(false);
  const client = useQueryClient();
  const list = useQuery({
    queryKey: ['accounting', 'settlements', page],
    queryFn: () => apiFetch<{ settlements: SettlementSummary[] }>(endpoint + '?page=' + page),
    enabled: !id && !adding,
  });
  const detail = useQuery({
    queryKey: ['accounting', 'settlement', id],
    queryFn: () => apiFetch<SettlementReview>(endpoint + '/' + encodeURIComponent(id!)),
    enabled: !!id,
    refetchOnWindowFocus: false,
  });
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ['accounting', 'settlements'] });
    void client.invalidateQueries({ queryKey: ['accounting', 'settlement'] });
  };
  const cancel = useMutation({
    mutationFn: (reason: string) => apiFetch(endpoint + '/' + encodeURIComponent(id!) + '/void', { method: 'POST', body: JSON.stringify({ reason }) }),
    onSuccess: refresh,
  });
  function show(settlement = '') {
    cancel.reset();
    add(false);
    go('accounting', { tab: 'settlements', settlement });
  }
  if (id || adding)
    return (
      <section className="accounting-editor col statement-review">
        <div className="accounting-actions">
          <button className="btn btn-secondary" onClick={() => show()}>
            All payouts
          </button>
          {id && (
            <button className="btn btn-secondary" disabled={detail.isFetching} onClick={() => void detail.refetch()}>
              Recheck links
            </button>
          )}
        </div>
        {!id ? (
          <ImportPayout
            go={go}
            onSaved={saved => {
              refresh();
              show(saved);
            }}
          />
        ) : (
          <>
            {detail.isFetching && <p role="status">Checking links…</p>}
            {(detail.error || cancel.error) && <p role="alert">{(detail.error ?? cancel.error)?.message}</p>}
            {detail.data && (
              <>
                <Breakdown key={id} review={detail.data} go={go} />
                {!detail.data.saved?.voided && (
                  <details>
                    <summary>Correct a report</summary>
                    <p>Void the current report before importing a correction. Its history and all bank decisions remain available.</p>
                    <form
                      className="accounting-filters"
                      onSubmit={event => {
                        event.preventDefault();
                        cancel.mutate(String(new FormData(event.currentTarget).get('reason')));
                      }}
                    >
                      <label className="field">
                        <span className="label">Reason</span>
                        <input name="reason" className="input" required maxLength={500} pattern=".*\S.*" />
                      </label>
                      <button className="btn btn-secondary" disabled={cancel.isPending}>
                        Void report
                      </button>
                    </form>
                  </details>
                )}
              </>
            )}
          </>
        )}
      </section>
    );
  const rows = list.data?.settlements ?? [];
  return (
    <>
      <div className="accounting-header accounting-actions">
        <h2>Gateway settlements</h2>
        <button className="btn btn-primary" onClick={() => add(true)}>
          Import payout
        </button>
      </div>
      <p>Compare Paystack and Flutterwave reports with payments, clearing journals and bank statements. Both formats await sandbox verification.</p>
      <PayoutTotals />
      <h3>Payout history</h3>
      {list.isFetching && <p role="status">Loading payouts…</p>}
      {list.error && (
        <p role="alert">
          {list.error.message}{' '}
          <button className="accounting-link" onClick={() => void list.refetch()}>
            Retry
          </button>
        </p>
      )}
      {list.data &&
        (rows.length ? (
          <div className="accounting-grid">
            <table>
              <thead>
                <tr>
                  <th>Payout date</th>
                  <th>Gateway</th>
                  <th>Payout ID</th>
                  <th>Currency</th>
                  <th className="accounting-amount">Provider net</th>
                  <th>History</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(row => (
                  <tr key={row.id}>
                    <td>
                      {row.dateBasis === 'due' ? 'Due ' : ''}
                      {row.date}
                    </td>
                    <td>{providers[row.provider]}</td>
                    <td>{row.payoutId}</td>
                    <td>{row.currency}</td>
                    <td className="accounting-amount">{formatMoney(row.netMinor, row.currency)}</td>
                    <td>
                      <button className="accounting-link" onClick={() => show(row.id)}>
                        {row.voided ? 'View voided report' : 'Review payout'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p>No payouts on this page.</p>
        ))}
      {(page > 1 || rows.length === 50) && (
        <div className="accounting-actions">
          <button className="btn btn-secondary" disabled={page === 1} onClick={() => setPage(page - 1)}>
            Previous
          </button>
          <span>Page {page}</span>
          <button className="btn btn-secondary" disabled={rows.length < 50} onClick={() => setPage(page + 1)}>
            Next
          </button>
        </div>
      )}
    </>
  );
}

import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query';
import { ArrowLeft, Boxes, Eye, Plus, RefreshCw } from 'lucide-react';
import {
  assetCommandSchema,
  depreciationSchedule,
  formatMoney,
  statementMinor,
  planningSum,
  type AccountingAccountDto,
  type AssetRegister,
  type AssetCommand,
  type FixedAsset,
  type AssetPreview,
  type AssetEvent,
  type DepreciationRow,
} from '@crm-studio/shared';
import { DatePicker, formatDisplayDate as date } from '../../components/DatePicker.js';
import { useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import './fixed-assets.css';

const path = '/api/v1/accounting/assets';
const actions = { acquire: 'Acquisition', depreciate: 'Depreciation', dispose: 'Disposal', reverse: 'Reversal' };
const policies = { monthly: 'Monthly straight-line', daily: 'Daily straight-line' };
type Props = { accounts: AccountingAccountDto[]; canPost: boolean; view: (id: string) => void };
type Context = Props & { data: AssetRegister; money: (v: number) => string; account: (id: string) => string };
const today = () => new Date().toLocaleDateString('sv-SE');
function Schedule({ rows, money }: { rows: DepreciationRow[]; money: Context['money'] }) {
  return (
    <details open className="asset-schedule">
      <summary>Depreciation schedule · {rows.length} periods</summary>
      <div className="accounting-grid">
        <table>
          <thead>
            <tr>
              <th>Period end</th>
              <th>Charge</th>
              <th>Accumulated</th>
              <th>Book value</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.date}>
                <td>{date(r.date)}</td>
                <td>{money(r.chargeMinor)}</td>
                <td>{money(r.accumulatedMinor)}</td>
                <td>{money(r.bookMinor)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

export function FixedAssets(props: Props) {
  const [selected, select] = useState('');
  const [search, setSearch] = useState('');
  const register = useQuery({ queryKey: ['accounting', 'assets'], queryFn: () => apiFetch<AssetRegister>(path) });
  const { data } = register;
  if (register.isError) return <p role="alert">{register.error.message}</p>;
  if (!data) return <p role="status">Loading fixed assets…</p>;
  const money = (v: number) => formatMoney(v, data.currency);
  const account = (id: string) => {
    const row = props.accounts.find(a => a.id === id);
    return row ? row.number + ' · ' + row.name : 'Unavailable account';
  };
  const ctx = { ...props, money, account, data };
  const current = data.assets.find(a => a.id === selected);
  const active = data.assets.filter(a => a.status === 'active');
  const rows = data.assets.filter(({ registration: a, status }) =>
    [a.name, a.tag, a.evidence, status].join(' ').toLowerCase().includes(search.trim().toLowerCase()),
  );
  const mismatches = data.reconciliation.filter(r => r.differenceMinor !== 0);
  function totals() {
    try {
      const cost = active.reduce((v, a) => planningSum(v, a.registration.costMinor), 0);
      const dep = active.reduce((v, a) => planningSum(v, a.accumulatedMinor), 0);
      return (
        <div className="period-totals">
          <div>
            <small>Active assets</small>
            <strong>{active.length}</strong>
          </div>
          <div>
            <small>Cost</small>
            <strong>{money(cost)}</strong>
          </div>
          <div>
            <small>Accumulated depreciation</small>
            <strong>{money(dep)}</strong>
          </div>
          <div>
            <small>Net book value</small>
            <strong>{money(cost - dep)}</strong>
          </div>
        </div>
      );
    } catch {
      return <p role="alert">Combined totals exceed the supported amount range.</p>;
    }
  }
  return (
    <div className="period-close fixed-assets">
      {current || selected === 'new' ? (
        <>
          <div className="period-heading">
            <button className="btn btn-secondary" onClick={() => select('')}>
              <ArrowLeft size={15} />
              Back to register
            </button>
            <small>
              {data.currency} · {data.closedThrough ? 'Closed through ' + date(data.closedThrough) : 'Open ledger'}
            </small>
          </div>
          {current ? (
            <AssetDetails key={current.id + ':' + current.history.length} ctx={ctx} asset={current} select={select} />
          ) : (
            <AssetForm ctx={ctx} action="acquire" select={select} />
          )}
        </>
      ) : (
        <>
          <section className="accounting-editor period-review">
            <div className="period-heading">
              <h2>
                <Boxes size={20} />
                Fixed asset register
              </h2>
              <div className="accounting-actions">
                <button className="btn btn-secondary" onClick={() => void register.refetch()} disabled={register.isFetching}>
                  <RefreshCw size={15} />
                  Refresh
                </button>
                {props.canPost && (
                  <button className="btn btn-primary" onClick={() => select('new')}>
                    <Plus size={15} />
                    Add asset
                  </button>
                )}
              </div>
            </div>
            <p>
              All posted activity in {data.currency}. Totals include active assets only.{' '}
              {data.closedThrough && 'Closed through ' + date(data.closedThrough) + '.'}
            </p>
            {totals()}
            <input
              className="input"
              aria-label="Search assets"
              placeholder="Search name, asset tag, reference or status"
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
            {rows.length ? (
              <div className="accounting-grid">
                <table>
                  <thead>
                    <tr>
                      <th>Asset</th>
                      <th>Status</th>
                      <th>In service</th>
                      <th>Original cost</th>
                      <th>Book value</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(({ id, registration: a, status, bookMinor }) => (
                      <tr key={id}>
                        <td>
                          <strong>{a.name}</strong>
                          <br />
                          <small>{a.tag}</small>
                        </td>
                        <td>
                          <span className="badge">{status}</span>
                        </td>
                        <td>{date(a.inService)}</td>
                        <td>{money(a.costMinor)}</td>
                        <td>{money(bookMinor)}</td>
                        <td>
                          <button className="btn btn-secondary btn-sm" onClick={() => select(id)}>
                            <Eye size={14} />
                            View
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p>{data.assets.length ? 'No matching assets.' : 'No assets registered. Add a purchase or link a debit from a posted manual journal.'}</p>
            )}
          </section>
          {!!data.reconciliation.length && (
            <section className="accounting-editor period-review">
              <h3>Account reconciliation</h3>
              {mismatches.length ? (
                <p role="alert">Review differences for {mismatches.length} mapped accounts. Check for unlinked purchases or manual adjustments.</p>
              ) : (
                <p>Registered balances agree with the mapped ledger accounts.</p>
              )}
              <div className="accounting-grid">
                <table>
                  <thead>
                    <tr>
                      <th>Account</th>
                      <th>Balance side</th>
                      <th>Register</th>
                      <th>Ledger</th>
                      <th>Difference</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.reconciliation.map(r => (
                      <tr key={r.accountId}>
                        <td>{account(r.accountId)}</td>
                        <td>{r.role === 'cost' ? 'Cost · Dr' : 'Accumulated · Cr'}</td>
                        <td>{money(r.registerMinor)}</td>
                        <td>{money(r.ledgerMinor)}</td>
                        <td>{money(r.differenceMinor)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}

function actionSummary(command: AssetCommand, history: AssetEvent[], money: Context['money']) {
  switch (command.action) {
    case 'acquire':
      return command.evidence;
    case 'depreciate':
      return 'Through ' + date(command.through);
    case 'dispose':
      return date(command.date) + ' · Proceeds ' + money(command.proceedsMinor) + ' · ' + command.reason;
    case 'reverse':
      return 'Reverses #' + history.find(h => h.requestId === command.targetId)?.revision + ' · ' + command.reason;
  }
}
function AssetDetails({ ctx, asset, select }: { ctx: Context; asset: FixedAsset; select: (id: string) => void }) {
  const { registration: a, status, history } = asset;
  const { account, money, view } = ctx;
  const [action, setAction] = useState<AssetCommand['action'] | null>(null);
  return (
    <>
      <section className="accounting-editor period-review">
        <div className="period-heading">
          <h2>
            {a.tag} · {a.name}
          </h2>
          <span className="badge">{status}</span>
        </div>
        <div className="period-totals">
          {[
            ['Acquisition cost', money(a.costMinor)],
            ['Residual value', money(a.residualMinor)],
            ['Depreciation charged', money(asset.accumulatedMinor)],
            ['Book value', money(asset.bookMinor)],
          ].map(([label, value]) => (
            <div key={label}>
              <small>{label}</small>
              <strong>{value}</strong>
            </div>
          ))}
        </div>
        <p>
          Acquired {date(a.acquiredOn)} · In service {date(a.inService)} · {a.lifeMonths} months · {policies[a.policy]}{' '}
          {asset.disposedOn && ' · Disposed ' + date(asset.disposedOn)}
        </p>
        <p>Purchase reference · {a.evidence}</p>
        <p>Owner-approved policy · {a.policyReference} · Cumulative rounding, half up</p>
        <p>
          Cost · {account(a.costId)}
          <br />
          Accumulated depreciation · {account(a.accumulatedId)}
          <br />
          Depreciation expense · {account(a.expenseId)}
        </p>
        <div className="accounting-actions">
          <button className="btn btn-secondary" onClick={() => view(a.source.kind === 'link' ? a.source.journalId : history[0]!.journalIds[0]!)}>
            <Eye size={15} />
            View acquisition
          </button>
          {status === 'active' && (
            <>
              <button className="btn btn-primary" onClick={() => setAction('depreciate')}>
                Run depreciation
              </button>
              <button className="btn btn-secondary" onClick={() => setAction('dispose')}>
                Dispose asset
              </button>
            </>
          )}
          {asset.latestId && (
            <button className="btn btn-secondary" onClick={() => setAction('reverse')}>
              Reverse latest
            </button>
          )}
        </div>
      </section>
      {action ? (
        <AssetForm
          key={action}
          ctx={ctx}
          action={action}
          asset={asset}
          select={id => {
            setAction(null);
            select(id);
          }}
        />
      ) : (
        <section className="accounting-editor period-review">
          <Schedule rows={depreciationSchedule(a, asset.disposedOn)} money={money} />
          <p>Scheduled amounts are estimates until posted. See the history below for actual entries.</p>
          <h3>Posting history</h3>
          {[...history].reverse().map(e => (
            <div className="period-check" key={e.requestId}>
              <strong>
                #{e.revision} · {actions[e.command.action]} · {e.actorName} · {date(e.recordedAt.slice(0, 10))}
              </strong>
              <p>
                {actionSummary(e.command, history, money)} {e.depreciationMinor !== 0 && ' · Depreciation ' + money(e.depreciationMinor)}
              </p>
              <div className="accounting-actions">
                {e.journalIds.map((id, i) => (
                  <button key={id} className="btn btn-secondary btn-sm" onClick={() => view(id)}>
                    <Eye size={14} />
                    View journal {i + 1}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </section>
      )}
    </>
  );
}

function AssetForm({ ctx, action, asset, select }: { ctx: Context; action: AssetCommand['action']; asset?: FixedAsset; select: (id: string) => void }) {
  const { accounts, data, money, account } = ctx;
  const [link, setLink] = useState(false);
  const [source, setSource] = useState('');
  const [acquired, setAcquired] = useState(today);
  const [service, setService] = useState(today);
  const [when, setWhen] = useState(today);
  const [policy, setPolicy] = useState('monthly');
  const candidate = link ? data.available.find(r => r.journalId + ':' + r.line === source) : undefined;
  const last = asset?.history.find(e => e.requestId === asset.latestId);
  const client = useQueryClient();
  const { toast } = useToast();
  const preview = useMutation({
    mutationFn: async (command: AssetCommand) => ({
      command,
      requestId: crypto.randomUUID(),
      result: await apiFetch<AssetPreview>(path + '/preview', { method: 'POST', body: JSON.stringify(command) }),
    }),
  });
  const save = useMutation({
    mutationFn: async () => {
      const { command, requestId, result } = preview.data!;
      return apiFetch<{ event: AssetEvent }>(path, { method: 'POST', body: JSON.stringify({ command, requestId, token: result.token }) });
    },
    onSuccess: async ({ event }) => {
      await client.invalidateQueries({ queryKey: ['accounting'] });
      select(event.assetId);
      toast('Asset register updated');
    },
  });
  const [error, setError] = useState('');
  const clear = () => {
    preview.reset();
    save.reset();
    setError('');
  };
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    clear();
    const fd = new FormData(e.currentTarget);
    const text = (key: string) => String(fd.get(key) ?? '');
    const amount = (key: string) => statementMinor(text(key), data.currency);
    const base = { action, assetId: asset?.id, revision: asset?.history.length };
    const raw =
      action === 'acquire'
        ? {
            action,
            name: text('name'),
            tag: text('tag'),
            evidence: text('evidence'),
            policyReference: text('policyReference'),
            rounding: 'cumulative_half_up',
            acquiredOn: candidate?.postingDate ?? acquired,
            inService: service,
            costMinor: candidate?.costMinor ?? amount('cost'),
            residualMinor: amount('residual'),
            lifeMonths: Number(text('life')),
            policy,
            costId: candidate?.accountId ?? text('costId'),
            accumulatedId: text('accumulatedId'),
            expenseId: text('expenseId'),
            source: link ? { kind: 'link', journalId: candidate?.journalId, line: candidate?.line } : { kind: 'purchase', paymentId: text('paymentId') },
          }
        : action === 'depreciate'
          ? { ...base, through: when }
          : action === 'dispose'
            ? {
                ...base,
                date: when,
                proceedsMinor: amount('proceeds'),
                cashId: text('cashId'),
                gainId: text('gainId'),
                lossId: text('lossId'),
                reason: text('reason'),
              }
            : { ...base, targetId: asset?.latestId, reason: text('reason') };
    const parsed = assetCommandSchema.safeParse(raw);
    if (!parsed.success) {
      setError('Check the dates, account selections and amounts in ' + data.currency + '. Enter amounts without thousands separators.');
      return;
    }
    preview.mutate(parsed.data);
  }
  function mapping(name: string, label: string, kind: 'asset' | 'expense' | 'income' | 'cash', number?: string) {
    const choices = accounts.filter(
      a =>
        !a.archived &&
        !a.isGroup &&
        (!a.currency || a.currency === data.currency) &&
        (kind === 'cash'
          ? a.channelRole === 'bank' || ['cash', 'bank'].includes(a.systemKey ?? '')
          : a.accountClass === kind && (kind !== 'asset' || (!a.systemKey && !a.channelRole))),
    );
    return (
      <label className="field" key={name}>
        <span className="label">{label}</span>
        <select name={name} aria-label={label} className="input" required defaultValue={choices.find(a => a.number === number)?.id ?? ''}>
          <option value="">Choose account</option>
          {choices.map(a => (
            <option key={a.id} value={a.id}>
              {account(a.id)}
            </option>
          ))}
        </select>
      </label>
    );
  }
  function field(name: string, label: string, maxLength: number, initial?: string) {
    return (
      <label className="field">
        <span className="label">{label}</span>
        <input
          className="input"
          name={name}
          maxLength={maxLength}
          required
          inputMode={['cost', 'residual', 'proceeds'].includes(name) ? 'decimal' : 'text'}
          defaultValue={initial}
        />
      </label>
    );
  }
  function day(label: string, value: string, change: (s: string) => void, min?: string) {
    return (
      <div className="field">
        <span className="label">{label}</span>
        <DatePicker
          aria-label={label}
          value={value}
          min={min}
          required
          onChange={d => {
            clear();
            change(d);
          }}
        />
      </div>
    );
  }
  const result = preview.data?.result;
  return (
    <section className="accounting-editor period-review">
      <h2>
        {actions[action]} · {data.currency}
      </h2>
      <form onSubmit={submit} onChange={clear}>
        <fieldset disabled={save.isPending || preview.isPending} className="period-review">
          {action === 'acquire' && (
            <>
              <div className="asset-fields">
                {field('tag', 'Asset tag', 48)}
                {field('name', 'Asset name', 140)}
                {field('evidence', 'Invoice or purchase reference', 240)}
                <label className="field">
                  <span className="label">Acquisition source</span>
                  <select
                    aria-label="Acquisition source"
                    className="input"
                    value={link ? 'link' : 'purchase'}
                    onChange={e => setLink(e.target.value === 'link')}
                  >
                    <option value="purchase">Record a new purchase</option>
                    <option value="link">Link an existing journal</option>
                  </select>
                </label>
                {link ? (
                  <label className="field">
                    <span className="label">Posted debit</span>
                    <select
                      aria-label="Posted debit"
                      className="input"
                      required
                      value={source}
                      onChange={e => {
                        setSource(e.target.value);
                        const row = data.available.find(r => r.journalId + ':' + r.line === e.target.value);
                        if (row) setService(row.postingDate);
                      }}
                    >
                      <option value="">Select a debit</option>
                      {data.available.map(r => (
                        <option value={r.journalId + ':' + r.line} key={r.journalId + ':' + r.line}>
                          {date(r.postingDate)} · {money(r.costMinor)} · {account(r.accountId)} · {r.memo || r.voucher} · Line {r.line + 1}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <>
                    {field('cost', 'Acquisition cost', 22)}
                    {day('Acquired on', acquired, d => {
                      setAcquired(d);
                      setService(d);
                    })}
                    {mapping('costId', 'Cost account', 'asset', '1740')}
                    {mapping('paymentId', 'Paid from', 'cash', '1201')}
                  </>
                )}
              </div>
              {link && (
                <p>
                  {candidate ? (
                    <>
                      {date(candidate.postingDate)} · {account(candidate.accountId)} · {money(candidate.costMinor)}{' '}
                      <button type="button" className="accounting-link" onClick={() => ctx.view(candidate.journalId)}>
                        View journal
                      </button>
                    </>
                  ) : data.available.length ? (
                    'Use a posted purchase debit once. Linking adds no second entry.'
                  ) : (
                    'No eligible debits. Post a manual journal debiting a fixed asset account first.'
                  )}
                </p>
              )}
              <h3>Depreciation policy</h3>
              <div className="asset-fields">
                {day('In service', service, setService, candidate?.postingDate ?? acquired)}
                <label className="field">
                  <span className="label">Useful life (months)</span>
                  <input className="input" name="life" type="number" min="1" max="600" required defaultValue="36" />
                </label>
                {field('residual', 'Residual value', 22, '0')}
                <label className="field">
                  <span className="label">Policy</span>
                  <select className="input" aria-label="Policy" value={policy} onChange={e => setPolicy(e.target.value)}>
                    {Object.entries(policies).map(([key, label]) => (
                      <option key={key} value={key}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                {field('policyReference', 'Owner-approved policy reference', 160)}
                {mapping('accumulatedId', 'Accumulated depreciation', 'asset', '1780')}
                {mapping('expenseId', 'Depreciation expense', 'expense', '5110')}
              </div>
              <p>
                {policy === 'monthly'
                  ? 'Charges a full first month. A disposal month is prorated through the disposal day.'
                  : 'Uses actual calendar days from the service date through the day before the end anniversary or through disposal.'}{' '}
                Cumulative depreciation rounds to the nearest minor unit, with halves rounded up. The final charge leaves exactly the residual value. Confirm
                these rules and the selected accounts against the approved policy.
              </p>
            </>
          )}
          {action === 'depreciate' && <p>Post outstanding scheduled charges through the chosen date. Each due period creates a separate journal.</p>}
          {action === 'reverse' && last && (
            <p>
              Undo #{last.revision} · {actions[last.command.action]}.{' '}
              {last.journalIds.length
                ? 'Offset all entries from this action on their original dates. Closed periods block reversal.'
                : 'Release this registration and leave the original purchase journal unchanged.'}
            </p>
          )}
          {action === 'dispose' && (
            <p>Post any remaining depreciation through disposal, remove the asset and recognize the gain or loss. Enter zero proceeds for a write-off.</p>
          )}
          {action !== 'acquire' && (
            <div className="asset-fields">
              {action !== 'reverse' &&
                day(action === 'dispose' ? 'Disposal date' : 'Post through', when, setWhen, asset?.lastThrough ?? asset?.registration.inService)}
              {action === 'dispose' && (
                <>
                  {field('proceeds', 'Proceeds', 22, '0')}
                  {mapping('cashId', 'Deposit into', 'cash', '1201')}
                  {mapping('gainId', 'Gain account', 'income')}
                  {mapping('lossId', 'Loss account', 'expense', '5110')}
                </>
              )}
              {action !== 'depreciate' && field('reason', 'Reason and reference', 240)}
            </div>
          )}
          <div className="accounting-actions">
            <button className="btn btn-primary" type="submit">
              {preview.isPending ? 'Checking…' : 'Preview ' + actions[action].toLowerCase()}
            </button>
            <button className="btn btn-secondary" type="button" onClick={() => select(asset?.id ?? '')}>
              Cancel
            </button>
          </div>
        </fieldset>
      </form>
      {(error || preview.error) && <p role="alert">{error || preview.error?.message}</p>}
      {result && (
        <div className="period-review asset-preview">
          <h3>
            Review · {result.entries.length} new journal{result.entries.length === 1 ? '' : 's'}
          </h3>
          {result.gainMinor !== null && (
            <strong>
              {result.gainMinor < 0 ? 'Loss' : 'Gain'} on disposal · {money(Math.abs(result.gainMinor))}
            </strong>
          )}
          {result.depreciationMinor !== 0 && <p>Depreciation change · {money(result.depreciationMinor)}</p>}
          {!result.entries.length && <p>The original purchase journal stays unchanged.</p>}
          {!!result.entries.length && (
            <div className="accounting-grid">
              <table>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Entry</th>
                    <th>Account</th>
                    <th>Debit</th>
                    <th>Credit</th>
                  </tr>
                </thead>
                <tbody>
                  {result.entries.map((entry, i) =>
                    entry.lines.map((l, k) => (
                      <tr key={i + '-' + k}>
                        <td>{date(entry.postingDate)}</td>
                        <td>{entry.kind}</td>
                        <td>{account(l.accountId)}</td>
                        <td>{l.debitMinor ? money(l.debitMinor) : '—'}</td>
                        <td>{l.creditMinor ? money(l.creditMinor) : '—'}</td>
                      </tr>
                    )),
                  )}
                </tbody>
              </table>
            </div>
          )}
          {action === 'acquire' && <Schedule rows={result.schedule} money={money} />}
          {save.error && <p role="alert">{save.error.message}</p>}
          {ctx.canPost ? (
            <div className="accounting-actions">
              <button className="btn btn-primary" disabled={save.isPending} onClick={() => save.mutate()}>
                {save.isPending ? 'Saving…' : 'Confirm ' + actions[action].toLowerCase()}
              </button>
            </div>
          ) : (
            <p>Preview only. Journal posting permission is required.</p>
          )}
        </div>
      )}
    </section>
  );
}

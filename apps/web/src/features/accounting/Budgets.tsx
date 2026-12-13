import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChartColumn, Eye, Plus, Trash2, RefreshCw } from 'lucide-react';
import {
  CURRENCY_META,
  compareBudget,
  formatMoney,
  getCurrencyDecimals,
  planningPercentBps,
  statementMinor,
  budgetScopeSchema,
  type BudgetPlan,
  type BudgetReview,
  type BudgetUnit,
  type BudgetScope,
  type SaveBudget,
} from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';
import { formatDisplayDate as date } from '../../components/DatePicker.js';
import { useToast } from '../../components/ui.js';
import './planning.css';

const path = '/api/v1/accounting/budgets';
function decimal(n: number, scale: number) {
  const raw = String(n).padStart(scale + 1, '0');
  return scale ? raw.slice(0, -scale) + '.' + raw.slice(-scale) : raw;
}
export function CurrencyField({ base, value, set, disabled }: { base: string; value: string; set: (code: string) => void; disabled?: boolean }) {
  return (
    <label className="field">
      <span className="label">Currency</span>
      <select className="input" aria-label="Currency" value={value} disabled={disabled} onChange={e => set(e.target.value)}>
        {[...new Set([base, ...Object.keys(CURRENCY_META)])].map(code => (
          <option key={code} value={code}>
            {code}
            {CURRENCY_META[code] ? ' (' + CURRENCY_META[code].symbol + ')' : ''}
          </option>
        ))}
      </select>
    </label>
  );
}
function UnitSelect({ units, value, set }: { units: BudgetUnit[]; value: string; set: (id: string) => void }) {
  return (
    <select className="input" aria-label="Project or department" value={value} onChange={e => set(e.target.value)}>
      <option value="">Select a destination</option>
      {(['project', 'department'] as const).map(kind => (
        <optgroup key={kind} label={kind === 'project' ? 'Projects' : 'Departments'}>
          {units
            .filter(u => u.kind === kind)
            .map(u => (
              <option key={u.id} value={u.id}>
                {u.name} · {kind}
              </option>
            ))}
        </optgroup>
      ))}
    </select>
  );
}
type Split = BudgetPlan['allocations'][number]['shares'];
function SplitForm({ units, initial, apply, cancel }: { units: BudgetUnit[]; initial?: Split; apply: (s: Split) => void; cancel: () => void }) {
  const [rows, setRows] = useState(() => initial?.map(s => ({ unitId: s.unitId, percent: decimal(s.bps, 2) })) ?? [{ unitId: '', percent: '100' }]);
  const shares = rows.map(r => ({ unitId: r.unitId, bps: planningPercentBps(r.percent) ?? 0 }));
  const valid =
    shares.every(s => s.unitId && s.bps > 0 && s.bps <= 10000) &&
    shares.reduce((n, s) => n + s.bps, 0) === 10000 &&
    new Set(shares.map(s => s.unitId)).size === shares.length;
  return (
    <div className="period-check">
      <strong>Allocate this journal</strong>
      {rows.map((r, i) => (
        <div key={i} className="plan-inputs">
          <UnitSelect units={units} value={r.unitId} set={unitId => setRows(rows.map((a, k) => (k === i ? { ...a, unitId } : a)))} />
          <input
            className="input"
            aria-label={'Share ' + (i + 1) + ' (%)'}
            inputMode="decimal"
            value={r.percent}
            onChange={e => setRows(rows.map((a, k) => (k === i ? { ...a, percent: e.target.value } : a)))}
          />
          <button className="ibtn" aria-label="Remove share" disabled={rows.length === 1} onClick={() => setRows(rows.filter((_, k) => k !== i))}>
            <Trash2 size={15} />
          </button>
        </div>
      ))}
      <p>Choose each destination once. Percentages must total 100%. The last share takes any rounding remainder.</p>
      <div className="accounting-actions">
        <button
          className="btn btn-secondary btn-sm"
          disabled={rows.length >= Math.min(50, units.length)}
          onClick={() => setRows([...rows, { unitId: '', percent: '' }])}
        >
          Add share
        </button>
        <button className="btn btn-primary btn-sm" disabled={!valid} onClick={() => apply(shares)}>
          Apply split
        </button>
        {initial && (
          <button className="btn btn-secondary btn-sm" onClick={() => apply([])}>
            Use default
          </button>
        )}
        <button className="btn btn-secondary btn-sm" onClick={cancel}>
          Cancel split
        </button>
      </div>
    </div>
  );
}
export function Budgets({ base, canSave, view, initial }: { initial?: Record<string, string>; base: string; canSave: boolean; view: (id: string) => void }) {
  const [scope, setScope] = useState<BudgetScope>(() => {
    const selected = budgetScopeSchema.safeParse({ month: initial?.month, currency: initial?.currency, basis: 'native' });
    return selected.success ? selected.data : { month: new Date().toLocaleDateString('sv-SE').slice(0, 7), currency: base, basis: 'native' };
  });
  const [version, setVersion] = useState(0);
  const [editing, setEditing] = useState<BudgetReview | null>(null);
  const review = useQuery({
    queryKey: ['accounting', 'budgets', scope, version],
    queryFn: () => apiFetch<BudgetReview>(path + '?' + new URLSearchParams({ ...scope, ...(version ? { version: String(version) } : {}) })),
    enabled: !editing,
  });
  const data = editing ?? review.data;
  function change(patch: Partial<BudgetScope>) {
    setScope({ ...scope, ...patch });
    setVersion(0);
  }
  return (
    <div className="period-close planning">
      <section className="accounting-editor period-review">
        <div className="period-heading">
          <h2>
            <ChartColumn size={18} />
            Budget comparison
          </h2>
          {canSave && !editing && !version && data && (
            <button className="btn btn-primary" disabled={!data.units.length} onClick={() => setEditing(data)}>
              <Plus size={15} />
              {data.latest ? 'New version' : 'Create budget'}
            </button>
          )}
        </div>
        <div className="accounting-filters">
          <label className="field">
            <span className="label">Budget month</span>
            <input
              type="month"
              className="input"
              value={scope.month}
              disabled={!!editing}
              onChange={e => e.target.value && change({ month: e.target.value })}
            />
          </label>
          <CurrencyField base={base} value={scope.currency} disabled={!!editing} set={currency => change({ currency, basis: 'native' })} />
          <label className="field">
            <span className="label">Comparison basis</span>
            <select
              className="input"
              disabled={!!editing}
              value={scope.basis}
              onChange={e => change({ basis: e.target.value === 'native' ? 'native' : 'booked' })}
            >
              <option value="native">{scope.currency} only</option>
              {scope.currency === base && <option value="booked">All currencies at booked rates</option>}
            </select>
          </label>
          <label className="field">
            <span className="label">Version</span>
            <select className="input" value={version} disabled={!!editing} onChange={e => setVersion(Number(e.target.value))}>
              <option value={0}>{data?.latest ? 'Latest · v' + data.latest : 'No saved budget'}</option>
              {Array.from({ length: Math.max(0, (data?.latest ?? 0) - 1) }, (_, i) => (
                <option key={i} value={i + 1}>
                  Version {i + 1}
                </option>
              ))}
            </select>
          </label>
          <button className="btn btn-secondary" disabled={!!editing || review.isFetching} onClick={() => void review.refetch()}>
            <RefreshCw size={14} />
            Refresh
          </button>
        </div>
        <p>Monthly targets use posted income and expenses. Projects roll up to their workspace team for department reporting. Compare each view separately.</p>
        {data?.version && (
          <p>
            Version {data.version.version} · {data.version.actorName} · {date(data.version.savedAt.slice(0, 10))} · {data.version.reason}
          </p>
        )}
        {data && !data.units.length && <p>Create a project or workspace team to start budgeting.</p>}
        {data && data.pending > 0 && (
          <p role="alert">{data.pending} pending source postings through this month are excluded. Review the posting queue before relying on these figures.</p>
        )}
        {review.isError && <p role="alert">{review.error.message}</p>}
        {!data && review.isPending && <p role="status">Loading posted activity…</p>}
      </section>
      {data && (
        <BudgetSheet
          key={JSON.stringify([scope, data.latest, version, !!editing])}
          data={data}
          editing={!!editing}
          close={() => setEditing(null)}
          view={view}
        />
      )}
    </div>
  );
}

function BudgetSheet({ data, editing, close, view }: { data: BudgetReview; editing: boolean; close: () => void; view: (id: string) => void }) {
  const { scope, units, postings, version } = data;
  const scale = getCurrencyDecimals(scope.currency);
  const [targets, setTargets] = useState(
    () => version?.targets.map(t => ({ unitId: t.unitId, income: decimal(t.incomeMinor, scale), expense: decimal(t.expenseMinor, scale) })) ?? [],
  );
  const [allocations, setAllocations] = useState(version?.allocations ?? []);
  const [split, setSplit] = useState('');
  const [reason, setReason] = useState('');
  const [requestId] = useState(() => crypto.randomUUID());
  const [group, setGroup] = useState<'projects' | 'departments'>('projects');
  const [page, setPage] = useState(0);
  const client = useQueryClient();
  const { toast } = useToast();
  const save = useMutation({
    mutationFn: (input: SaveBudget) => apiFetch(path, { method: 'POST', body: JSON.stringify(input) }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['accounting', 'budgets'] });
      close();
      toast('Budget version saved');
    },
  });
  const byId = new Map(units.map(u => [u.id, u]));
  const money = (n: number) => formatMoney(n, scope.currency);
  const plan = {
    allocations,
    targets: targets.map(t => ({
      unitId: t.unitId,
      incomeMinor: statementMinor(t.income, scope.currency) ?? -1,
      expenseMinor: statementMinor(t.expense, scope.currency) ?? -1,
    })),
  };
  const invalid =
    plan.targets.some(t => !byId.has(t.unitId) || t.incomeMinor < 0 || t.expenseMinor < 0) || new Set(targets.map(t => t.unitId)).size !== targets.length;
  let results;
  try {
    results = compareBudget(units, postings, invalid ? { targets: [], allocations } : plan);
  } catch {
    results = null;
  }
  const total = results?.[group].totals;
  const label = (id: string | null) => (id ? (byId.get(id)?.name ?? 'Removed destination') : 'Unassigned');
  function variance(n: number) {
    return (
      <strong style={{ color: n < 0 ? 'var(--red)' : n > 0 ? 'var(--green)' : 'inherit' }}>
        {n > 0 ? '+' : ''}
        {money(n)}
      </strong>
    );
  }
  return (
    <>
      {editing && (
        <section className="accounting-editor period-review">
          <div className="period-heading">
            <h3>
              Draft version {data.latest + 1} · {scope.currency}
            </h3>
            <button
              className="btn btn-secondary btn-sm"
              disabled={targets.length >= Math.min(500, units.length)}
              onClick={() => setTargets([...targets, { unitId: '', income: '0', expense: '0' }])}
            >
              <Plus size={14} />
              Add target
            </button>
          </div>
          {targets.map((t, i) => {
            const update = (patch: Partial<typeof t>) => setTargets(targets.map((a, k) => (i === k ? { ...a, ...patch } : a)));
            return (
              <div className="plan-inputs" key={i}>
                <UnitSelect value={t.unitId} units={units} set={unitId => update({ unitId })} />
                <label className="field">
                  <span className="label">Income target</span>
                  <input className="input" inputMode="decimal" value={t.income} onChange={e => update({ income: e.target.value })} />
                </label>
                <label className="field">
                  <span className="label">Expense limit</span>
                  <input className="input" inputMode="decimal" value={t.expense} onChange={e => update({ expense: e.target.value })} />
                </label>
                <button className="ibtn" aria-label="Remove target" onClick={() => setTargets(targets.filter((_, k) => k !== i))}>
                  <Trash2 size={15} />
                </button>
              </div>
            );
          })}
          {!targets.length && <p>Add a project or department target. You can split shared costs under Posted activity below.</p>}
          {invalid && <p role="alert">Choose each destination once and enter non-negative amounts with up to {scale} decimal places.</p>}
          <label className="field">
            <span className="label">Version note</span>
            <input className="input" maxLength={400} value={reason} onChange={e => setReason(e.target.value)} placeholder="What changed in this budget?" />
          </label>
          <div className="accounting-actions">
            <button
              className="btn btn-primary"
              disabled={save.isPending || !targets.length || invalid || !results || !reason.trim() || !!split}
              onClick={() => save.mutate({ ...scope, ...plan, reason, baseVersion: data.latest, requestId })}
            >
              Save version
            </button>
            <button className="btn btn-secondary" disabled={save.isPending} onClick={close}>
              Discard draft
            </button>
          </div>
          {save.isError && <p role="alert">{save.error.message}</p>}
        </section>
      )}
      {!results || !total ? (
        <p role="alert">Values exceed the supported amount range.</p>
      ) : (
        <>
          <section className="accounting-editor period-review">
            <div className="period-heading">
              <h3>{editing ? 'Draft comparison' : 'Budget and actuals'}</h3>
              <div className="accounting-actions">
                {(['projects', 'departments'] as const).map(k => (
                  <button
                    key={k}
                    aria-pressed={k === group}
                    className={'btn btn-sm ' + (k === group ? 'btn-primary' : 'btn-secondary')}
                    onClick={() => setGroup(k)}
                  >
                    {k === 'projects' ? 'Projects' : 'Departments'}
                  </button>
                ))}
              </div>
            </div>
            <div className="period-totals">
              <div>
                <small>Income target</small>
                <strong>{money(total.targetIncomeMinor)}</strong>
              </div>
              <div>
                <small>Posted income</small>
                <strong>{money(total.incomeMinor)}</strong>
              </div>
              <div>
                <small>Expense limit</small>
                <strong>{money(total.targetExpenseMinor)}</strong>
              </div>
              <div>
                <small>Posted expenses</small>
                <strong>{money(total.expenseMinor)}</strong>
              </div>
            </div>
            <div className="accounting-grid">
              <table>
                <thead>
                  <tr>
                    <th>{group === 'projects' ? 'Project' : 'Department'}</th>
                    <th>Income target</th>
                    <th>Actual</th>
                    <th>Income variance</th>
                    <th>Expense limit</th>
                    <th>Spent</th>
                    <th>Remaining</th>
                  </tr>
                </thead>
                <tbody>
                  {results[group].items.map(r => (
                    <tr key={r.unitId ?? 'none'}>
                      <td>{label(r.unitId)}</td>
                      <td>{r.planned ? money(r.targetIncomeMinor) : '—'}</td>
                      <td>{money(r.incomeMinor)}</td>
                      <td>{r.planned ? variance(r.incomeMinor - r.targetIncomeMinor) : '—'}</td>
                      <td>{r.planned ? money(r.targetExpenseMinor) : '—'}</td>
                      <td>{money(r.expenseMinor)}</td>
                      <td>{r.planned ? variance(r.targetExpenseMinor - r.expenseMinor) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!results[group].items.length && <p>No targets or posted activity in this view.</p>}
            <p>
              Negative income variance means income is below target. Negative remaining funds mean spending exceeds the limit. A dash means no target was set.
            </p>
          </section>
          <section className="accounting-editor period-review">
            <h3>Posted activity ({postings.length})</h3>
            <p>
              Entries follow the source project by default. A split applies to this journal in this budget only. Direct department shares stay unassigned in the
              project view.
            </p>
            {results.breakdown.slice(page * 20, page * 20 + 20).map(p => {
              const custom = allocations.find(a => a.journalId === p.journalId);
              return (
                <div className="period-check" key={p.journalId}>
                  <div className="period-heading">
                    <strong>
                      {date(p.date)} · {p.voucher}
                    </strong>
                    <div className="accounting-actions">
                      <button className="btn btn-secondary btn-sm" onClick={() => view(p.journalId)}>
                        <Eye size={14} />
                        View journal
                      </button>
                      {editing && (
                        <button className="btn btn-secondary btn-sm" disabled={!!split} onClick={() => setSplit(p.journalId)}>
                          {custom ? 'Edit split' : 'Allocate'}
                        </button>
                      )}
                    </div>
                  </div>
                  {p.parts.map(part => (
                    <div key={part.unitId ?? 'none'} className="period-item">
                      <span>
                        {label(part.unitId)} · {decimal(part.bps, 2)}%
                      </span>
                      <strong>
                        {p.incomeMinor !== 0 ? 'Income ' + money(part.incomeMinor) : ''} {p.expenseMinor !== 0 ? 'Expenses ' + money(part.expenseMinor) : ''}
                      </strong>
                    </div>
                  ))}
                  {split === p.journalId && (
                    <SplitForm
                      units={units}
                      initial={custom?.shares}
                      cancel={() => setSplit('')}
                      apply={shares => {
                        const next = allocations.filter(r => r.journalId !== p.journalId);
                        if (shares.length) next.push({ journalId: p.journalId, shares });
                        setAllocations(next);
                        setSplit('');
                      }}
                    />
                  )}
                </div>
              );
            })}
            {postings.length > 20 && (
              <div className="accounting-actions">
                <button className="btn btn-secondary" disabled={!page || !!split} onClick={() => setPage(page - 1)}>
                  Previous
                </button>
                Page {page + 1}
                <button className="btn btn-secondary" disabled={(page + 1) * 20 >= postings.length || !!split} onClick={() => setPage(page + 1)}>
                  Next
                </button>
              </div>
            )}
          </section>
        </>
      )}
    </>
  );
}

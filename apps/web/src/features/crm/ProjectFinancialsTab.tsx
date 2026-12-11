import { Clock, Play, Plus, Receipt, Square, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { CURRENCY_META, formatMoney, toMinorUnits, type PmProjectDto, type WorkspaceBootstrapPayload } from '@crm-studio/shared';
import { CustomerSelect } from '../../components/CustomerSelect.js';
import { SearchableSelect } from '../../components/SearchableSelect.js';
import { EmptyState, useToast } from '../../components/ui.js';
import { useBillingMutations } from '../billing/useBilling.js';
import { useCrmMutations, useCustomers, useExpenseCategories, useExpenses, useProjectFinancials, useTimeEntries } from './useCrm.js';

function formatHours(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export function ProjectTimesheetsTab({ project, data, initialEntryId }: { project: PmProjectDto; data: WorkspaceBootstrapPayload; initialEntryId?: string }) {
  const entriesQuery = useTimeEntries(project.id);
  const mut = useCrmMutations();

  const [timerDesc, setTimerDesc] = useState('');
  const [timerBillable, setTimerBillable] = useState(true);
  const [manualDesc, setManualDesc] = useState('');
  const [manualMinutes, setManualMinutes] = useState('60');
  const [manualBillable, setManualBillable] = useState(true);
  const [sourceEntryId, setSourceEntryId] = useState(initialEntryId);

  const entries = entriesQuery.data?.entries ?? [];
  const displayedEntries = sourceEntryId ? entries.filter(entry => entry.id === sourceEntryId) : entries;
  const running = entries.find(e => !e.endedAt);
  const memberMap = new Map(data.members.map(m => [m.id, m]));

  function handleManualLog(e: FormEvent) {
    e.preventDefault();
    const mins = Number(manualMinutes);
    if (!mins || mins < 1) return;
    const ended = new Date();
    const started = new Date(ended.getTime() - mins * 60_000);
    mut.logManualTime.mutate(
      {
        projectId: project.id,
        description: manualDesc.trim() || 'Project work',
        startedAt: started.toISOString(),
        endedAt: ended.toISOString(),
        durationMinutes: mins,
        isBillable: manualBillable,
        hourlyRateMinor: project.hourlyRateMinor,
        currency: data.workspace.defaultCurrency,
      },
      { onSuccess: () => setManualDesc('') },
    );
  }

  return (
    <div className="page" style={{ paddingTop: 8 }}>
      <div className="stack">
        <section className="panel" style={{ padding: 14 }}>
          <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
            {running ? (
              <>
                <span className="badge green">
                  <span className="dot" /> Timer running
                </span>
                <strong>{running.description || 'Active work session'}</strong>
                <span className="faint">started {new Date(running.startedAt).toLocaleTimeString()}</span>
                <span className="sp" />
                <button type="button" className="btn btn-primary btn-sm" onClick={() => mut.stopTimer.mutate(running.id)}>
                  <Square size={12} /> Stop & Log
                </button>
              </>
            ) : (
              <>
                <Clock size={16} className="muted" />
                <input className="input grow" placeholder="What are you working on?" value={timerDesc} onChange={e => setTimerDesc(e.target.value)} />
                <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
                  <input type="checkbox" checked={timerBillable} onChange={e => setTimerBillable(e.target.checked)} />
                  Billable
                </label>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => {
                    mut.startTimer.mutate({ projectId: project.id, description: timerDesc.trim(), isBillable: timerBillable });
                    setTimerDesc('');
                  }}
                >
                  <Play size={12} /> Start timer
                </button>
              </>
            )}
          </div>
        </section>

        <form onSubmit={handleManualLog} className="panel" style={{ padding: 14 }}>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <input
              className="input grow"
              placeholder="Log manual time description…"
              value={manualDesc}
              onChange={e => setManualDesc(e.target.value)}
              required
            />
            <input
              type="number"
              min={1}
              className="input"
              style={{ width: 100 }}
              value={manualMinutes}
              onChange={e => setManualMinutes(e.target.value)}
              placeholder="Mins"
              required
            />
            <span className="faint" style={{ fontSize: 12 }}>
              mins
            </span>
            <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
              <input type="checkbox" checked={manualBillable} onChange={e => setManualBillable(e.target.checked)} />
              Billable
            </label>
            <button type="submit" className="btn btn-secondary btn-sm">
              <Plus size={13} /> Log time
            </button>
          </div>
        </form>

        <section className="panel">
          <div className="panel-h">
            <h2>Logged Time Entries</h2>
            <span className="faint">{displayedEntries.length}</span>
            {sourceEntryId && (
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSourceEntryId(undefined)}>
                Show all entries
              </button>
            )}
          </div>
          {displayedEntries.length === 0 ? (
            <EmptyState icon={<Clock size={20} />} title="No time logged yet" text="Start the live timer or log manual hours for billable project tracking." />
          ) : (
            displayedEntries.map(e => (
              <div key={e.id} className="mini" style={{ padding: '10px 14px' }}>
                <div className="col grow">
                  <strong>{e.description || 'Work session'}</strong>
                  <span className="faint" style={{ fontSize: 12 }}>
                    {memberMap.get(e.userId)?.name ?? 'Staff'} · {new Date(e.startedAt).toLocaleDateString()}
                  </span>
                </div>
                {e.isBillable ? <span className="badge green">Billable</span> : <span className="badge gray">Internal</span>}
                <strong>{e.endedAt ? formatHours(e.durationMinutes) : 'Running…'}</strong>
                <button type="button" className="ibtn ibtn-xs" onClick={() => mut.deleteTimeEntry.mutate(e.id)} aria-label="Delete entry">
                  <Trash2 size={13} />
                </button>
              </div>
            ))
          )}
        </section>
      </div>
    </div>
  );
}

export function ProjectFinancialsTab({ project, data }: { project: PmProjectDto; data: WorkspaceBootstrapPayload }) {
  const { toast } = useToast();
  const finQuery = useProjectFinancials(project.id);
  const expQuery = useExpenses({ projectId: project.id });
  const catsQuery = useExpenseCategories();
  const mut = useCrmMutations();
  const billingMut = useBillingMutations();

  const [title, setTitle] = useState('');
  const [amount, setAmount] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [isBillable, setIsBillable] = useState(true);

  const summary = finQuery.data?.summary;
  const currency = summary?.currency ?? data.workspace.defaultCurrency;

  function addExpense(e: FormEvent) {
    e.preventDefault();
    const major = Number(amount);
    if (!title.trim() || !major || major <= 0) return;
    mut.createExpense.mutate(
      {
        projectId: project.id,
        customerId: project.customerId,
        categoryId: categoryId || null,
        title: title.trim(),
        amountMinor: toMinorUnits(major, currency),
        currency,
        expenseDate: new Date().toISOString().slice(0, 10),
        isBillable,
      },
      {
        onSuccess: () => {
          setTitle('');
          setAmount('');
        },
      },
    );
  }

  return (
    <div className="page" style={{ paddingTop: 8 }}>
      <div className="stack">
        {summary && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: 12 }}>
            <div className="panel" style={{ padding: 14 }}>
              <div className="faint" style={{ fontSize: 12 }}>
                Billable Hours
              </div>
              <div style={{ fontSize: 22, fontWeight: 600, marginTop: 4 }}>{formatHours(summary.billableMinutes)}</div>
            </div>
            <div className="panel" style={{ padding: 14 }}>
              <div className="faint" style={{ fontSize: 12 }}>
                Unbilled Time Value
              </div>
              <div style={{ fontSize: 22, fontWeight: 600, marginTop: 4 }}>{formatMoney(summary.unbilledTimeAmountMinor, currency)}</div>
            </div>
            <div className="panel" style={{ padding: 14 }}>
              <div className="faint" style={{ fontSize: 12 }}>
                Total Expenses
              </div>
              <div style={{ fontSize: 22, fontWeight: 600, marginTop: 4 }}>{formatMoney(summary.totalExpensesMinor, currency)}</div>
            </div>
            <div className="panel" style={{ padding: 14 }}>
              <div className="faint" style={{ fontSize: 12 }}>
                Est. Net Margin
              </div>
              <div style={{ fontSize: 22, fontWeight: 600, marginTop: 4, color: summary.estimatedMarginMinor >= 0 ? 'var(--green)' : 'var(--red)' }}>
                {formatMoney(summary.estimatedMarginMinor, currency)}
              </div>
            </div>
          </div>
        )}

        {summary && (summary.unbilledTimeEntries.length > 0 || summary.unbilledExpenses.length > 0) && (
          <div className="panel" style={{ padding: 14, background: 'var(--surface-2)' }}>
            <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
              <div className="col">
                <strong>Ready to Bill Unbilled Work</strong>
                <span className="faint" style={{ fontSize: 12 }}>
                  {summary.unbilledTimeEntries.length} time entry(ies) + {summary.unbilledExpenses.length} billable expense(s) ready to convert into an invoice
                </span>
              </div>
              <span className="sp" />
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={billingMut.createInvoice.isPending}
                onClick={() => {
                  if (!project.customerId) {
                    toast('Link this project to a customer first to generate an invoice.');
                    return;
                  }
                  billingMut.createInvoice.mutate({
                    customerId: project.customerId,
                    projectId: project.id,
                    currency,
                    importTimeEntryIds: summary.unbilledTimeEntries.map(t => t.id),
                    importExpenseIds: summary.unbilledExpenses.map(e => e.id),
                  });
                }}
              >
                <Receipt size={13} /> Bill Unbilled Time & Expenses
              </button>
            </div>
          </div>
        )}

        <form onSubmit={addExpense} className="panel" style={{ padding: 14 }}>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <input
              className="input grow"
              placeholder="Log project expense (e.g. Cloud hosting, domain)"
              value={title}
              onChange={e => setTitle(e.target.value)}
              required
            />
            <select className="input" style={{ width: 160 }} value={categoryId} onChange={e => setCategoryId(e.target.value)}>
              <option value="">Category</option>
              {(catsQuery.data?.categories ?? []).map(c => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <input
              type="number"
              step="0.01"
              className="input"
              style={{ width: 130 }}
              placeholder={`Amount (${currency})`}
              value={amount}
              onChange={e => setAmount(e.target.value)}
              required
            />
            <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
              <input type="checkbox" checked={isBillable} onChange={e => setIsBillable(e.target.checked)} />
              Billable to client
            </label>
            <button type="submit" className="btn btn-primary btn-sm">
              <Plus size={13} /> Add expense
            </button>
          </div>
        </form>

        <section className="panel">
          <div className="panel-h">
            <h2>Project Expenses</h2>
            <span className="faint">{expQuery.data?.expenses.length ?? 0}</span>
          </div>
          {(expQuery.data?.expenses.length ?? 0) === 0 ? (
            <EmptyState icon={<Receipt size={20} />} title="No project expenses" text="Track pass-through costs and internal project spend here." />
          ) : (
            (expQuery.data?.expenses ?? []).map(ex => (
              <div key={ex.id} className="mini" style={{ padding: '10px 14px' }}>
                <div className="col grow">
                  <strong>{ex.title}</strong>
                  <span className="faint" style={{ fontSize: 12 }}>
                    {ex.expenseDate}
                  </span>
                </div>
                {ex.isBillable && <span className="badge green">Billable</span>}
                <strong>{formatMoney(ex.amountMinor, ex.currency)}</strong>
                <button type="button" className="ibtn ibtn-xs" onClick={() => mut.deleteExpense.mutate(ex.id)}>
                  <Trash2 size={13} />
                </button>
              </div>
            ))
          )}
        </section>
      </div>
    </div>
  );
}

export function ExpensesPage({ data }: { data: WorkspaceBootstrapPayload }) {
  const expQuery = useExpenses();
  const catsQuery = useExpenseCategories();
  const customersQuery = useCustomers();
  const mut = useCrmMutations();

  const [title, setTitle] = useState('');
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState(data.workspace.defaultCurrency || 'NGN');
  const [projectId, setProjectId] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [isBillable, setIsBillable] = useState(false);

  const list = expQuery.data?.expenses ?? [];
  const totalMinor = list.reduce((acc, e) => acc + e.amountMinor, 0);

  function submit(e: FormEvent) {
    e.preventDefault();
    const major = Number(amount);
    if (!title.trim() || !major || major <= 0) return;
    mut.createExpense.mutate(
      {
        title: title.trim(),
        amountMinor: toMinorUnits(major, currency),
        currency,
        expenseDate: new Date().toISOString().slice(0, 10),
        projectId: projectId || null,
        customerId: customerId || null,
        categoryId: categoryId || null,
        isBillable,
      },
      {
        onSuccess: () => {
          setTitle('');
          setAmount('');
        },
      },
    );
  }

  return (
    <div className="page wide">
      <div className="ph">
        <div>
          <h1>Expenses</h1>
          <p>
            {list.length} recorded expenses · Total: <strong>{formatMoney(totalMinor, data.workspace.defaultCurrency)}</strong>
          </p>
        </div>
      </div>

      <form onSubmit={submit} className="panel" style={{ padding: 14, marginBottom: 16 }}>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <input className="input grow" placeholder="Expense title" value={title} onChange={e => setTitle(e.target.value)} required />
          <input
            type="number"
            step="0.01"
            className="input"
            style={{ width: 120 }}
            placeholder="Amount"
            value={amount}
            onChange={e => setAmount(e.target.value)}
            required
          />
          <select className="input" style={{ width: 90 }} value={currency} onChange={e => setCurrency(e.target.value)}>
            {Object.keys(CURRENCY_META).map(c => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <select className="input" style={{ width: 150 }} value={categoryId} onChange={e => setCategoryId(e.target.value)}>
            <option value="">Category</option>
            {(catsQuery.data?.categories ?? []).map(c => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <div style={{ width: 200 }}>
            <CustomerSelect
              customers={customersQuery.data?.customers ?? []}
              value={customerId}
              onChange={setCustomerId}
              placeholder="Customer (optional)"
              allowClear
              clearLabel="No customer"
            />
          </div>
          <div style={{ width: 200 }}>
            <SearchableSelect
              value={projectId}
              onChange={setProjectId}
              placeholder="Project (optional)"
              searchPlaceholder="Search project…"
              allowClear
              clearLabel="No project"
              options={data.projects
                .filter(p => !p.isArchived)
                .map(p => ({
                  value: p.id,
                  label: p.name,
                  badge: p.key,
                  keywords: `${p.key}`,
                }))}
            />
          </div>
          <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
            <input type="checkbox" checked={isBillable} onChange={e => setIsBillable(e.target.checked)} />
            Billable
          </label>
          <button type="submit" className="btn btn-primary btn-sm">
            <Plus size={13} /> Record
          </button>
        </div>
      </form>

      <section className="panel">
        {list.length === 0 ? (
          <EmptyState icon={<Receipt size={20} />} title="No expenses recorded" text="Log operational costs or billable client expenses here." />
        ) : (
          list.map(ex => (
            <div key={ex.id} className="mini" style={{ padding: '10px 14px' }}>
              <div className="col grow">
                <strong>{ex.title}</strong>
                <span className="faint" style={{ fontSize: 12 }}>
                  {ex.expenseDate}
                </span>
              </div>
              {ex.isBillable && <span className="badge green">Billable</span>}
              <strong>{formatMoney(ex.amountMinor, ex.currency)}</strong>
              <button type="button" className="ibtn ibtn-xs" onClick={() => mut.deleteExpense.mutate(ex.id)}>
                <Trash2 size={13} />
              </button>
            </div>
          ))
        )}
      </section>
    </div>
  );
}

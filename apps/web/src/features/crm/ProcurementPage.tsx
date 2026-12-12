import { useState, useLayoutEffect, useRef, type FormEvent } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Truck, Eye, X } from 'lucide-react';
import {
  CURRENCY_META,
  formatMoney,
  purchaseProgress,
  statementMinor,
  supplierBills,
  supplierKey,
  supplierStatement,
  type ExpenseDto,
  type ProcurementData,
  type PurchaseOrder,
  type Supplier,
  type WorkspaceBootstrapPayload,
} from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';
import { queryKeys } from '../../lib/queryKeys.js';
import { DatePicker, formatDisplayDate, todayIsoLocal } from '../../components/DatePicker.js';
import { InternationalPhoneInput, isValidE164 } from '../../components/PhoneInput.js';
import { useToast } from '../../components/ui.js';
import { useAuth } from '../auth/AuthContext.js';
import { expenseAmount } from './ExpenseApprovals.js';
import { ExpenseDetails } from './ExpenseDetails.js';
import { STATUS_META } from './expenseUi.js';
import './procurement.css';

const root = '/api/v1/procurement';
type Action = { kind: 'supplier' } | { kind: 'order' } | { kind: 'receive' | 'bill' | 'review'; order: PurchaseOrder };
type Saved = { supplier?: Supplier; order?: PurchaseOrder; expense?: ExpenseDto };
const headings = { supplier: 'New supplier', order: 'New purchase order', receive: 'Receive items', bill: 'New supplier bill', review: 'Review order' };
const saveLabels = { supplier: 'Save supplier', order: 'Create order', receive: 'Record delivery', bill: 'Submit bill', review: 'Save decision' };

export default function ProcurementPage({ data, openBill }: { data: WorkspaceBootstrapPayload; openBill: (id: string) => void }) {
  const { can, session } = useAuth();
  const write = can('expenses:write');
  const [supplierId, select] = useState('');
  const [tab, setTab] = useState('Orders');
  const [action, setAction] = useState<Action>();
  const [detail, setDetail] = useState<string>();
  const query = useQuery({
    queryKey: [...queryKeys.crm.expenses, 'procurement', session?.user.id],
    queryFn: () => apiFetch<ProcurementData & { reviewableOrderIds: string[] }>(root),
    refetchOnMount: 'always',
  });
  const records = query.data;
  if (!records)
    return (
      <div className="page">
        <p role="status">{query.error?.message ?? 'Loading procurement…'}</p>
      </div>
    );
  const supplier = records.suppliers.find(s => s.id === supplierId) ?? records.suppliers[0];
  const bills = supplier ? supplierBills(records, supplier) : [];
  const orders = records.orders.filter(o => o.supplierId === supplier?.id).sort((a, b) => b.number.localeCompare(a.number));
  const statement = supplier ? supplierStatement(records, supplier) : { rows: [], balances: [] };
  const money = (amount: number) => formatMoney(amount, supplier?.currency);
  const name = (id: string) => data.members.find(m => m.id === id)?.name ?? 'Former member';
  const outstanding = orders.reduce((sum, o) => (o.status !== 'approved' ? sum : sum + purchaseProgress(o, bills).reduce((n, l) => n + l.outstanding, 0)), 0);
  return (
    <div className="page expense-review purchasing">
      <div className="page-head">
        <div>
          <h1>Procurement</h1>
          <p className="lead">Track purchase orders, deliveries and supplier balances.</p>
        </div>
        <div className="review-actions">
          <button className="btn btn-ghost" onClick={() => void query.refetch()}>
            Refresh
          </button>
          {write && (
            <>
              <button className="btn btn-secondary" onClick={() => setAction({ kind: 'supplier' })}>
                <Plus size={15} /> New supplier
              </button>
              {supplier && (
                <button className="btn btn-primary" onClick={() => setAction({ kind: 'order' })}>
                  <Plus size={15} /> New order
                </button>
              )}
            </>
          )}
        </div>
      </div>
      {query.error && <p role="alert">{query.error.message}</p>}
      {!supplier ? (
        <section className="panel">
          <h2>No suppliers yet</h2>
          <p>{write ? 'Add a supplier to create your first purchase order.' : 'No suppliers have been added to this workspace.'}</p>
        </section>
      ) : (
        <>
          <section className="panel">
            <div className="supplier-summary">
              <div>
                <label>
                  Supplier
                  <select className="input" value={supplier.id} onChange={e => select(e.target.value)}>
                    {records.suppliers.map(s => (
                      <option value={s.id} key={s.id}>
                        {s.name} · {s.currency}
                        {records.orders.some(o => o.supplierId === s.id && records.reviewableOrderIds.includes(o.id)) ? ' · Review due' : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="supplier-contact">
                  {supplier.joinedDate && <time dateTime={supplier.joinedDate}>Joined {formatDisplayDate(supplier.joinedDate)}</time>}
                  {supplier.contact && <div>{supplier.contact}</div>}
                  {supplier.email && (
                    <a className="link" href={`mailto:${supplier.email}`}>
                      {supplier.email}
                    </a>
                  )}
                  {supplier.phone && (
                    <a className="link" href={`tel:${supplier.phone}`}>
                      {supplier.phone}
                    </a>
                  )}
                  {supplier.address && <div>{supplier.address}</div>}
                </div>
              </div>
              <div>
                <span>Units awaiting delivery</span>
                <strong>{outstanding}</strong>
              </div>
              <div>
                <span>Awaiting bill approval</span>
                <strong>{bills.filter(b => b.status === 'submitted').length}</strong>
              </div>
              <div>
                <span>Outstanding balance</span>
                {statement.balances.length ? (
                  statement.balances.map(([currency, value]) => <strong key={currency}>{formatMoney(value, currency)}</strong>)
                ) : (
                  <strong>{money(0)}</strong>
                )}
              </div>
            </div>
            <div className="review-actions">
              {['Orders', 'Bills', 'Statement'].map(key => (
                <button key={key} aria-pressed={key === tab} className={'btn ' + (key === tab ? 'btn-primary' : 'btn-secondary')} onClick={() => setTab(key)}>
                  {key}
                </button>
              ))}
            </div>
          </section>
          {tab === 'Orders' &&
            (!orders.length ? (
              <section className="panel">No purchase orders for this supplier.</section>
            ) : (
              orders.map(order => {
                const lines = purchaseProgress(order, bills);
                const waiting = lines.some(l => l.outstanding > 0);
                const a = order.approval;
                const step = a?.band.steps[a.approvedBy.length];
                const review = records.reviewableOrderIds.includes(order.id);
                const linked = bills.filter(b => b.purchase?.orderId === order.id);
                return (
                  <article className="panel" key={order.id}>
                    <div className="review-heading">
                      <h2>
                        {order.number} · {money(order.amountMinor)}
                      </h2>
                      <span className={'badge ' + (order.status === 'rejected' ? 'red' : order.status === 'submitted' ? 'amber' : waiting ? 'blue' : 'green')}>
                        {order.status === 'submitted'
                          ? 'Awaiting approval'
                          : order.status === 'rejected'
                            ? 'Rejected'
                            : !waiting
                              ? 'Received'
                              : order.receipts.length
                                ? 'Partly received'
                                : 'Ordered'}
                      </span>
                    </div>
                    <p className="faint">
                      {formatDisplayDate(order.orderDate)} · {name(order.userId)}
                      {order.expectedOn ? ' · Expected ' + formatDisplayDate(order.expectedOn) : ''}
                    </p>
                    {order.notes && <p>{order.notes}</p>}
                    <div className="purchase-lines">
                      {lines.map(l => (
                        <div key={l.id}>
                          <div>
                            <strong>{l.name}</strong>
                            <small>
                              {l.quantity} × {money(l.unitPriceMinor)}
                            </small>
                          </div>
                          <span>
                            Received <b>{l.received}</b>
                          </span>
                          <span>
                            Outstanding <b>{l.outstanding}</b>
                          </span>
                          <span>
                            Billed <b>{l.billed}</b>
                          </span>
                        </div>
                      ))}
                    </div>
                    {a && order.status === 'submitted' && (
                      <p>
                        Approval step {a.approvedBy.length + 1} of {a.band.steps.length} ·{' '}
                        {step?.kind === 'user' ? name(step.id) : (data.members.find(m => m.role.id === step?.id)?.role.name ?? 'Reviewer role')} · Due{' '}
                        {new Date(a.dueAt).toLocaleString()}
                      </p>
                    )}
                    {order.decisions.map(d => (
                      <p className="faint" key={d.actorId}>
                        {name(d.actorId)} · {d.to === 'rejected' ? 'Rejected' : 'Approved'} · {new Date(d.at).toLocaleString()} {d.reason}
                      </p>
                    ))}
                    {!!order.receipts.length && (
                      <details>
                        <summary>Delivery history ({order.receipts.length})</summary>
                        {order.receipts.map(r => (
                          <p key={r.requestId}>
                            {formatDisplayDate(r.receivedOn)} · {r.reference} · {name(r.actorId)} ·{' '}
                            {r.lines.map(l => lines.find(i => i.id === l.lineId)?.name + ' × ' + l.quantity).join(', ')}
                          </p>
                        ))}
                      </details>
                    )}
                    <div className="review-actions">
                      {review && (
                        <button className="btn btn-primary" onClick={() => setAction({ kind: 'review', order })}>
                          Review order
                        </button>
                      )}
                      {write && order.status === 'approved' && (
                        <>
                          {waiting && (
                            <button className="btn btn-primary" onClick={() => setAction({ kind: 'receive', order })}>
                              <Truck size={15} /> Receive items
                            </button>
                          )}
                          <button className="btn btn-secondary" onClick={() => setAction({ kind: 'bill', order })}>
                            New bill
                          </button>
                        </>
                      )}
                      {linked.map(b => (
                        <button key={b.id} className="btn btn-ghost" onClick={() => setDetail(b.id)}>
                          <Eye size={14} />
                          {b.reference} · {STATUS_META[b.status].label}
                        </button>
                      ))}
                    </div>
                  </article>
                );
              })
            ))}
          {tab === 'Bills' && (
            <section className="panel">
              <h2>Supplier bills</h2>
              <p className="faint">Billed quantities include pending bills. Only approved bills affect the balance.</p>
              {!bills.length && <p>No bills recorded.</p>}
              {bills.map(b => {
                const due = b.amountMinor - (b.vendorPayments ?? []).reduce((n, p) => n + p.amountMinor, 0);
                return (
                  <div className="bill-row" key={b.id}>
                    <div>
                      <strong>{b.reference || b.title}</strong> · {b.purchase?.orderNumber ?? 'Vendor bill'}
                      <small>
                        {formatDisplayDate(b.expenseDate)}
                        {b.dueOn && ' · Due ' + formatDisplayDate(b.dueOn)}
                      </small>
                    </div>
                    <div>
                      {formatMoney(b.amountMinor, b.currency)}
                      <small>
                        {b.status === 'approved'
                          ? due
                            ? formatMoney(due, b.currency) + ' outstanding'
                            : 'Paid'
                          : b.purchase?.variances.length && b.status === 'submitted'
                            ? 'Variance review'
                            : STATUS_META[b.status].label}
                      </small>
                    </div>
                    <button className="btn btn-secondary btn-sm" onClick={() => setDetail(b.id)}>
                      <Eye size={14} /> View
                    </button>
                    {due > 0 && b.status === 'approved' && can('expenses:reimburse') && (
                      <button className="btn btn-primary btn-sm" onClick={() => openBill(b.id)}>
                        Go to payment
                      </button>
                    )}
                  </div>
                );
              })}
            </section>
          )}
          {tab === 'Statement' && (
            <section className="panel">
              <h2>Supplier statement · {supplier.name}</h2>
              <p className="faint">
                Approved bills increase the balance. Payments reduce it. Unlinked vendor bills match by supplier name. Each currency has a separate balance.
              </p>
              {!statement.rows.length && <p>No approved bills yet.</p>}
              {statement.rows.map((r, i) => (
                <div className="bill-row" key={i}>
                  <div>
                    <strong>
                      {r.amountMinor > 0 ? 'Bill' : 'Payment'} · {r.invoice}
                    </strong>
                    <small>
                      {formatDisplayDate(r.date)} · {r.reference}
                    </small>
                  </div>
                  <span>{formatMoney(r.amountMinor, r.currency)}</span>
                  <div>
                    <small>Balance · {r.currency}</small>
                    <strong>{formatMoney(r.balanceMinor, r.currency)}</strong>
                  </div>
                  <button className="btn btn-secondary btn-sm" onClick={() => setDetail(r.billId)}>
                    View bill
                  </button>
                </div>
              ))}
            </section>
          )}
        </>
      )}
      {action && (
        <PurchaseForm
          action={action}
          supplier={supplier}
          bills={bills}
          currency={data.workspace.defaultCurrency}
          close={() => setAction(undefined)}
          saved={result => {
            if (result.supplier) select(result.supplier.id);
            setTab(result.expense ? 'Bills' : 'Orders');
            setAction(undefined);
          }}
        />
      )}
      {detail && (
        <ExpenseDetails
          id={detail}
          data={data}
          categoryNames={new Map()}
          projectNames={new Map()}
          customerNames={new Map()}
          close={() => setDetail(undefined)}
        />
      )}
    </div>
  );
}

function PurchaseForm({
  action,
  supplier,
  bills,
  currency,
  close,
  saved,
}: {
  action: Action;
  supplier?: Supplier;
  bills: ExpenseDto[];
  currency: string;
  close: () => void;
  saved: (result: Saved) => void;
}) {
  const { kind } = action;
  const order = 'order' in action ? action.order : undefined;
  const review = kind === 'review',
    receive = kind === 'receive',
    bill = kind === 'bill';
  const code = supplier?.currency ?? currency;
  const [phone, setPhone] = useState('');
  const [date, setDate] = useState(() => {
    const today = todayIsoLocal();
    return order && order.orderDate > today ? order.orderDate : today;
  });
  const [expected, setExpected] = useState('');
  const [due, setDue] = useState(date);
  const dateLabel = bill ? 'Invoice date' : receive ? 'Delivery date' : 'Order date';
  const progress = order ? purchaseProgress(order, bills) : [];
  const [requestId] = useState(() => crypto.randomUUID());
  const [rows, setRows] = useState([crypto.randomUUID()]);
  const [reference, setReference] = useState('');
  const [decision, setDecision] = useState('approved');
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const qc = useQueryClient();
  const { toast } = useToast();
  const duplicate = bill && !!reference.trim() && bills.some(b => b.status !== 'rejected' && supplierKey(reference) === supplierKey(b.reference));
  const submit = useMutation({
    retry: false,
    mutationFn: async (form: FormData) => {
      const value = (key: string) => String(form.get(key) ?? '').trim();
      const price = (key: string) => {
        const minor = statementMinor(value(key), code);
        if (!minor || minor < 0) throw new Error('Enter a positive unit price in ' + code);
        return minor;
      };
      const post = (path: string, body: unknown) => apiFetch<Saved>(root + path, { method: 'POST', body: JSON.stringify(body) });
      if (kind === 'supplier') return post('/suppliers', { ...Object.fromEntries(form), phone, joinedDate: date });
      const notes = value('notes');
      if (kind === 'order')
        return post('/orders', {
          requestId,
          supplierId: supplier!.id,
          orderDate: date,
          expectedOn: expected || undefined,
          notes,
          lines: rows.map(id => ({ name: value('name' + id), quantity: Number(value('qty' + id)), unitPriceMinor: price('price' + id) })),
        });
      const url = '/orders/' + action.order.id;
      if (review) return post(url + '/decision', { status: decision, reviewToken: action.order.approval?.token, reason: value('reason') });
      const lines = progress.flatMap(l => {
        const quantity = Number(value('qty' + l.id));
        return quantity ? [{ lineId: l.id, quantity, unitPriceMinor: bill ? price('price' + l.id) : undefined }] : [];
      });
      if (!lines.length) throw new Error('Enter at least one quantity.');
      const base = { requestId, reference, lines };
      return receive ? post(url + '/receipts', { ...base, receivedOn: date }) : post(url + '/bills', { ...base, expenseDate: date, dueOn: due, notes });
    },
    onSuccess: async result => {
      await qc.invalidateQueries({ queryKey: queryKeys.crm.expenses });
      toast(
        result.expense?.purchase?.variances.length
          ? 'Bill held for variance review'
          : result.expense
            ? 'Bill submitted for approval'
            : receive
              ? 'Delivery recorded'
              : result.supplier
                ? 'Supplier saved'
                : review
                  ? 'Decision recorded'
                  : 'Order created',
      );
      saved(result);
    },
  });
  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    submit.mutate(new FormData(event.currentTarget));
  }
  return (
    <dialog ref={ref} className="expense-details" aria-labelledby="purchase-title" onCancel={close}>
      <header>
        <h2 id="purchase-title">{headings[kind]}</h2>
        <button type="button" className="btn btn-ghost btn-sm" onClick={close}>
          <X size={16} /> Close
        </button>
      </header>
      <form className="expense-review" onSubmit={send}>
        {kind === 'supplier' ? (
          <>
            <div className="review-fields supplier-fields">
              <label>
                Supplier name
                <input name="name" className="input" autoComplete="organization" placeholder="Supplier or company name" maxLength={120} required />
              </label>
              <label>
                Contact person
                <input className="input" name="contact" autoComplete="name" placeholder="Full name" maxLength={500} />
              </label>
              <label>
                Currency
                <select name="currency" className="input" defaultValue={Object.hasOwn(CURRENCY_META, currency) ? currency : ''} required>
                  <option value="" disabled>
                    Select currency
                  </option>
                  {Object.entries(CURRENCY_META).map(([code, meta]) => (
                    <option key={code} value={code}>
                      {code} ({meta.symbol})
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Joining date
                <DatePicker aria-label="Joining date" value={date} onChange={setDate} required />
              </label>
              <label>
                Billing email
                <input type="email" className="input" name="email" autoComplete="email" maxLength={254} placeholder="billing@company.com" />
              </label>
              <div className="supplier-phone">
                <label htmlFor="supplier-phone">Phone (International)</label>
                <InternationalPhoneInput id="supplier-phone" value={phone} onChange={setPhone} />
              </div>
            </div>
            <label>
              Address
              <textarea className="input" name="address" maxLength={500} />
            </label>
          </>
        ) : (
          <>
            <strong>
              {supplier?.name} · {code} {order && ' · ' + order.number}
            </strong>
            {review && order ? (
              <>
                <div className="purchase-lines">
                  {order.lines.map(l => (
                    <div key={l.id}>
                      <strong>{l.name}</strong>
                      <span>
                        {l.quantity} × {formatMoney(l.unitPriceMinor, code)}
                      </span>
                    </div>
                  ))}
                </div>
                <strong>Order total {formatMoney(order.amountMinor, code)}</strong>
                <p>
                  {formatDisplayDate(order.orderDate)}
                  {order.expectedOn ? ' · Expected ' + formatDisplayDate(order.expectedOn) : ''} {order.notes}
                </p>
                <label>
                  Decision
                  <select className="input" value={decision} onChange={e => setDecision(e.target.value)}>
                    <option value="approved">Approve step</option>
                    <option value="rejected">Reject</option>
                  </select>
                </label>
                <label>
                  Reason
                  <input className="input" name="reason" maxLength={500} required={decision === 'rejected'} />
                </label>
              </>
            ) : (
              <>
                <div className="review-fields">
                  {(bill || receive) && (
                    <label>
                      {bill ? 'Supplier invoice number' : 'Delivery reference'}
                      <input className="input" required maxLength={120} value={reference} onChange={e => setReference(e.target.value)} />
                    </label>
                  )}
                  <label>
                    {dateLabel}
                    <DatePicker
                      aria-label={dateLabel}
                      min={order?.orderDate}
                      value={date}
                      required
                      onChange={next => {
                        setDate(next);
                        if (due < next) setDue(next);
                        if (expected < next) setExpected('');
                      }}
                    />
                  </label>
                  {bill && (
                    <label>
                      Due date
                      <DatePicker aria-label="Due date" required min={date} value={due} onChange={setDue} presets="due" />
                    </label>
                  )}
                  {kind === 'order' && (
                    <label>
                      Expected delivery
                      <DatePicker aria-label="Expected delivery" min={date} value={expected} onChange={setExpected} />
                    </label>
                  )}
                </div>
                {duplicate && <p role="alert">Duplicate supplier invoice. Check the existing bill before continuing.</p>}
                {kind === 'order' ? (
                  <>
                    {rows.map((id, i) => (
                      <div className="review-fields" key={id}>
                        <label>
                          Item {i + 1}
                          <input name={'name' + id} className="input" required maxLength={120} />
                        </label>
                        <label>
                          Quantity
                          <input name={'qty' + id} className="input" type="number" required min={1} max={1000000} defaultValue={1} />
                        </label>
                        <label>
                          Unit price ({code})<input name={'price' + id} className="input" inputMode="decimal" required />
                        </label>
                        {rows.length > 1 && (
                          <button type="button" className="btn btn-ghost" onClick={() => setRows(rows.filter(r => r !== id))}>
                            Remove item {i + 1}
                          </button>
                        )}
                      </div>
                    ))}
                    <button type="button" disabled={rows.length >= 100} className="btn btn-secondary" onClick={() => setRows([...rows, crypto.randomUUID()])}>
                      Add item
                    </button>
                  </>
                ) : (
                  <>
                    <p className="faint">
                      {bill
                        ? 'Enter quantities from the supplier invoice. Price or quantity differences require an explanation before approval.'
                        : 'Enter quantities delivered now. Leave the remaining items at zero.'}
                    </p>
                    {progress.map(l => (
                      <div key={l.id} className="review-fields">
                        <div>
                          <strong>{l.name}</strong>
                          <small>
                            {l.quantity} ordered · {l.received} received · {l.billed} billed
                          </small>
                        </div>
                        <label>
                          {receive ? 'Receive now' : 'Bill quantity'}
                          <input
                            name={'qty' + l.id}
                            className="input"
                            type="number"
                            min={0}
                            max={receive ? l.outstanding : 1000000}
                            disabled={receive && !l.outstanding}
                            defaultValue={receive ? 0 : Math.max(0, l.received - l.billed)}
                          />
                        </label>
                        {bill && (
                          <label>
                            Unit price ({code})
                            <input name={'price' + l.id} className="input" inputMode="decimal" defaultValue={expenseAmount(l.unitPriceMinor, code)} />
                          </label>
                        )}
                      </div>
                    ))}
                  </>
                )}
                {!receive && (
                  <label>
                    Notes
                    <textarea className="input" name="notes" maxLength={500} />
                  </label>
                )}
              </>
            )}
          </>
        )}
        {submit.error && <p role="alert">{submit.error.message}</p>}
        <div className="review-actions">
          <button type="submit" className="btn btn-primary" disabled={duplicate || !isValidE164(phone) || submit.isPending}>
            {saveLabels[kind]}
          </button>
          <button type="button" className="btn btn-secondary" onClick={close}>
            Cancel
          </button>
        </div>
      </form>
    </dialog>
  );
}

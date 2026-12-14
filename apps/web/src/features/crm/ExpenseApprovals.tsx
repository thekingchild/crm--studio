import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import {
  formatMoney,
  getCurrencyDecimals,
  statementMinor,
  type ExpenseBand,
  type ExpenseInbox,
  type ExpensePolicy,
  type WorkspaceBootstrapPayload,
} from '@crm-studio/shared';
import { queryKeys } from '../../lib/queryKeys.js';
import { apiFetch } from '../../lib/api.js';
import { useToast } from '../../components/ui.js';
import { useAuth } from '../auth/AuthContext.js';
import { ViewExpenseButton } from './expenseUi.js';
import './expense-approvals.css';

export function expenseAmount(minor: number, currency: string) {
  const places = getCurrencyDecimals(currency);
  const digits = String(minor).padStart(places + 1, '0');
  return places ? digits.slice(0, -places) + '.' + digits.slice(-places) : digits;
}

type DraftBand = Omit<ExpenseBand, 'fromMinor'> & { amount: string };
const endpoint = '/api/v1/expenses/approvals';

export function PolicyEditor({
  inbox,
  currency,
  close,
  finance,
}: {
  inbox: Pick<ExpenseInbox, 'policy' | 'reviewers'>;
  currency: string;
  close: () => void;
  finance?: { label: string; path: string };
}) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [version] = useState(inbox.policy.version);
  const [bands, setBands] = useState<DraftBand[]>(() =>
    inbox.policy.bands.map(({ fromMinor, ...band }) => ({ ...band, amount: expenseAmount(fromMinor, band.currency) })),
  );
  const roles = new Map(inbox.reviewers.map(r => [r.roleId, r.roleName]));
  function edit(index: number, patch: Partial<DraftBand>) {
    setBands(rows => rows.map((row, i) => (index === i ? { ...row, ...patch } : row)));
  }
  const save = useMutation({
    mutationFn: () => {
      const policy: ExpensePolicy = {
        version,
        bands: bands.map(({ amount, ...band }) => {
          const fromMinor = statementMinor(amount.trim(), band.currency);
          if (fromMinor === null || fromMinor < 0) throw new Error('Enter a valid minimum in ' + band.currency);
          return { ...band, fromMinor };
        }),
      };
      return apiFetch<{ policy: ExpensePolicy }>(finance?.path ?? endpoint + '/policy', { method: 'PUT', body: JSON.stringify(policy) });
    },
    onSuccess: async result => {
      await qc.invalidateQueries({ queryKey: finance ? ['finance-approvals'] : queryKeys.crm.expenses });
      toast('Approval policy v' + result.policy.version + ' saved');
      close();
    },
  });
  const blank = { kind: 'user' as const, id: '' };
  return (
    <form
      className="expense-review"
      onSubmit={e => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <div>
        <h2>
          {finance?.label ?? 'Approval policy'} · v{version}
        </h2>
        <p className="lead">
          Start each currency at zero. The highest minimum reached by the {finance ? 'action amount' : 'total including tax'} applies. Each step needs a
          different reviewer.
        </p>
        <p>
          {finance
            ? 'Saving a new version invalidates outstanding approvals for this action. Currencies without bands need no additional review.'
            : 'Changes apply to new submissions. Without a band, staff who can both write and approve can submit and approve together. Other submissions need an independent reviewer.'}
        </p>
      </div>
      {bands.map((band, i) => (
        <fieldset className="panel" key={i}>
          <legend>Band {i + 1}</legend>
          <div className="review-fields">
            <label>
              Currency
              <input
                className="input"
                required
                pattern="[A-Z]{3}"
                maxLength={3}
                value={band.currency}
                onChange={e => edit(i, { currency: e.target.value.toUpperCase() })}
              />
            </label>
            <label>
              Minimum amount
              <input className="input" inputMode="decimal" required value={band.amount} onChange={e => edit(i, { amount: e.target.value })} />
            </label>
            <label>
              Hours per step
              <input
                className="input"
                type="number"
                required
                min={1}
                max={720}
                value={band.reviewHours || ''}
                onChange={e => edit(i, { reviewHours: Number(e.target.value) })}
              />
            </label>
          </div>
          {band.steps.map((step, j) => {
            const missing = step.id && !(step.kind === 'user' ? inbox.reviewers.some(r => r.id === step.id) : roles.has(step.id));
            return (
              <div key={j} className="review-actions">
                <label>
                  Step {j + 1}
                  <select
                    required
                    className="input"
                    value={step.id ? step.kind + '/' + step.id : ''}
                    onChange={e => {
                      const [kind, id] = e.target.value.split('/');
                      edit(i, { steps: band.steps.map((s, k) => (j === k ? { kind: kind === 'role' ? 'role' : 'user', id: id ?? '' } : s)) });
                    }}
                  >
                    <option value="">Choose a reviewer or role</option>
                    {missing && (
                      <option disabled value={step.kind + '/' + step.id}>
                        Unavailable reviewer
                      </option>
                    )}
                    <optgroup label="Roles">
                      {[...roles].map(([id, name]) => (
                        <option key={id} value={'role/' + id}>
                          {name} · any eligible member
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="Named reviewers">
                      {inbox.reviewers.map(r => (
                        <option key={r.id} value={'user/' + r.id}>
                          {r.name} · {r.roleName}
                        </option>
                      ))}
                    </optgroup>
                  </select>
                </label>
                {band.steps.length > 1 && (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => edit(i, { steps: band.steps.filter((_, k) => j !== k) })}>
                    Remove step
                  </button>
                )}
              </div>
            );
          })}
          <div className="review-actions">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={band.steps.length >= 8}
              onClick={() => edit(i, { steps: [...band.steps, blank] })}
            >
              Add step
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setBands(bands.filter((_, index) => i !== index))}>
              Remove band
            </button>
          </div>
        </fieldset>
      ))}
      {save.error && <div role="alert">{save.error.message}</div>}
      <div className="review-actions">
        <button
          type="button"
          className="btn btn-secondary"
          disabled={bands.length >= 50}
          onClick={() => setBands([...bands, { currency, amount: '0', reviewHours: 24, steps: [blank] }])}
        >
          Add band
        </button>
        <button className="btn btn-primary" disabled={save.isPending}>
          Save policy
        </button>
        <button type="button" className="btn btn-ghost" onClick={close}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function ReviewActions({
  item,
  reviewers,
  close,
  before,
}: {
  item: ExpenseInbox['items'][number];
  reviewers: ExpenseInbox['reviewers'];
  close?: () => void;
  before?: React.ReactNode;
}) {
  const { expense: e, canDecide, delegateIds } = item;
  const a = e.approval;
  const variance = !!e.purchase?.variances.length;
  const [reason, setReason] = useState('');
  const [delegateId, setDelegateId] = useState('');
  const qc = useQueryClient();
  const { toast } = useToast();
  const act = useMutation({
    mutationFn: (status: 'approved' | 'rejected' | 'delegate') =>
      apiFetch<{ expense: typeof e }>(`/api/v1/expenses/${e.id}/${status === 'delegate' ? 'delegate' : 'status'}`, {
        method: 'POST',
        body: JSON.stringify({
          status,
          reviewToken: a?.token,
          delegateId,
          reason,
          varianceReason: variance && status === 'approved' ? reason : undefined,
          rejectionReason: status === 'rejected' ? reason : '',
        }),
      }),
    onSuccess: ({ expense }, status) => {
      close?.();
      toast(status === 'delegate' ? 'Review delegated' : expense.status === 'submitted' ? 'Step approved' : 'Expense ' + expense.status);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: queryKeys.crm.expenses }),
  });
  return (
    <>
      <div className="review-actions">
        {before}
        {variance && before && <span className="badge amber">View bill to review variance</span>}
        {canDecide && !(variance && before) && (
          <button className="btn btn-primary" disabled={act.isPending || (variance && !reason.trim())} onClick={() => act.mutate('approved')}>
            {variance ? 'Accept variance and approve' : a ? 'Approve step' : 'Approve'}
          </button>
        )}
        {(canDecide || delegateIds.length > 0) && (
          <label>
            {variance && !before ? 'Reason for accepting the variance, rejecting or delegating' : 'Reason for rejection or delegation'}
            <input className="input" value={reason} maxLength={500} onChange={e => setReason(e.target.value)} />
          </label>
        )}
        {canDecide && (
          <button className="btn btn-secondary" disabled={act.isPending || !reason.trim()} onClick={() => act.mutate('rejected')}>
            Reject
          </button>
        )}
        {delegateIds.length > 0 && (
          <>
            <label>
              Delegate to
              <select className="input" value={delegateId} onChange={e => setDelegateId(e.target.value)}>
                <option value="">Choose a reviewer</option>
                {reviewers
                  .filter(r => delegateIds.includes(r.id))
                  .map(r => (
                    <option value={r.id} key={r.id}>
                      {r.name}
                    </option>
                  ))}
              </select>
            </label>
            <button className="btn btn-secondary" disabled={act.isPending || !reason.trim() || !delegateId} onClick={() => act.mutate('delegate')}>
              Delegate
            </button>
          </>
        )}
      </div>
      {act.error && <div role="alert">{act.error.message}</div>}
    </>
  );
}
function ReviewItem({
  item,
  reviewers,
  data,
  view,
}: {
  item: ExpenseInbox['items'][number];
  reviewers: ExpenseInbox['reviewers'];
  data: WorkspaceBootstrapPayload;
  view: (id: string) => void;
}) {
  const { expense: e, canDecide, unavailable, delegateIds } = item;
  const a = e.approval;
  const member = (id: string | null) => data.members.find(m => m.id === id)?.name ?? 'Former member';
  const target = a?.band.steps[a.approvedBy.length];
  return (
    <article className="panel">
      <div className="review-heading">
        <h2>{e.title}</h2>
        <strong>
          {e.currency} {formatMoney(e.amountMinor, e.currency)}
        </strong>
      </div>
      <p>
        {[
          e.expenseDate,
          e.vendor,
          e.reference,
          'Submitted by ' +
            member(
              a?.submitterId ??
                e.decisions
                  ?.slice()
                  .reverse()
                  .find(d => d.to === 'submitted')?.actorId ??
                e.userId,
            ),
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {e.notes && <p>{e.notes}</p>}
      {e.receiptUrl && (
        <a href={e.receiptUrl} target="_blank" rel="noreferrer">
          View receipt
        </a>
      )}
      {a && target && (
        <div className="review-actions">
          <span className="badge blue">
            Step {a.approvedBy.length + 1} of {a.band.steps.length} · v{a.version}
          </span>
          <span>
            {a.delegateId
              ? 'Delegated to ' + member(a.delegateId)
              : target.kind === 'user'
                ? member(target.id)
                : reviewers.find(r => r.roleId === target.id)?.roleName}
          </span>
          <span className={Date.parse(a.dueAt) < Date.now() ? 'badge red' : 'faint'}>
            {Date.parse(a.dueAt) < Date.now() ? 'Overdue' : 'Due'} · {new Date(a.dueAt).toLocaleString()}
          </span>
        </div>
      )}
      {!unavailable && !canDecide && <p>Escalated for visibility. Only the assigned reviewer can decide.</p>}
      {unavailable && (
        <p role="alert">No eligible reviewer is available. {delegateIds.length ? 'Assign a delegate.' : 'Check active reviewers and permissions.'}</p>
      )}
      {e.decisions?.map((d, i) => (
        <div key={i} className="faint">
          {member(d.actorId)} · {d.action === 'step' ? 'Approved step ' + d.step : (d.action ?? d.to)}
          {d.delegateId ? ' to ' + member(d.delegateId) : ''}
          {d.reason ? ' · ' + d.reason : ''}
        </div>
      ))}
      <ReviewActions item={item} reviewers={reviewers} before={<ViewExpenseButton onClick={() => view(e.id)} />} />
    </article>
  );
}

export function useExpenseInbox(enabled: boolean, editing = false) {
  const { session } = useAuth();
  return useQuery({
    queryKey: [...queryKeys.crm.expenses, 'reviews', session?.user.id],
    queryFn: () => apiFetch<ExpenseInbox>(endpoint),
    refetchOnMount: 'always',
    enabled,
    refetchInterval: editing ? false : 60000,
  });
}
export function ExpenseApprovals({ data, close, view }: { data: WorkspaceBootstrapPayload; close: () => void; view: (id: string) => void }) {
  const { can } = useAuth();
  const [editing, setEditing] = useState(false);
  const query = useExpenseInbox(true, editing);
  const inbox = query.data;
  return (
    <div className="page expense-review">
      <div className="page-head">
        <div>
          <h1>Approval inbox</h1>
          <p className="lead">Expenses awaiting your review</p>
        </div>
        <div className="review-actions">
          {can('workspace:manage') && !editing && (
            <button className="btn btn-secondary" onClick={() => setEditing(true)}>
              Configure policy
            </button>
          )}
          <button className="btn btn-secondary" onClick={close}>
            All expenses
          </button>
        </div>
      </div>
      {query.error && <div role="alert">{query.error.message}</div>}
      {query.isPending && <p>Loading reviews…</p>}
      {inbox &&
        (editing ? (
          <PolicyEditor inbox={inbox} currency={data.workspace.defaultCurrency} close={() => setEditing(false)} />
        ) : inbox.items.length ? (
          inbox.items.map(item => (
            <ReviewItem key={item.expense.id + (item.expense.approval?.token ?? '')} item={item} reviewers={inbox.reviewers} data={data} view={view} />
          ))
        ) : (
          <div className="panel">No expenses need your review.</div>
        ))}
    </div>
  );
}

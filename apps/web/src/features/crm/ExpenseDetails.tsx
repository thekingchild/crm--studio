import { PostingAccount, DocumentActivity } from '../billing/DocumentActivity.js';
import { usePaymentBanks } from '../payments/PaymentMapping.js';
import { useLayoutEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Paperclip, Receipt, X } from 'lucide-react';
import { formatMoney, type ExpenseDto, type WorkspaceBootstrapPayload } from '@crm-studio/shared';
import { formatDisplayDate } from '../../components/DatePicker.js';
import { CustomFieldsDisplay } from '../../components/CustomFields.js';
import { apiFetch } from '../../lib/api.js';
import { queryKeys } from '../../lib/queryKeys.js';
import { useAuth } from '../auth/AuthContext.js';
import { ReviewActions, useExpenseInbox } from './ExpenseApprovals.js';
import { PAYMENT_LABELS, STATUS_META } from './expenseUi.js';

interface DetailProps {
  id: string;
  data: WorkspaceBootstrapPayload;
  categoryNames: ReadonlyMap<string, string>;
  customerNames: ReadonlyMap<string, string>;
  projectNames: ReadonlyMap<string, string>;
  close: () => void;
}

export function ExpenseDetails(props: DetailProps) {
  const { id, close } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const { session } = useAuth();
  const query = useQuery({
    queryKey: [...queryKeys.crm.expenses, 'detail', session?.user.id, id],
    queryFn: () => apiFetch<{ expense: ExpenseDto }>(`/api/v1/expenses/${id}`),
    gcTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
  });
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog ref={dialog} className="expense-details" aria-labelledby="expense-details-title" onCancel={close}>
      <header>
        <Receipt size={17} />
        <h2 id="expense-details-title">Expense details</h2>
        <button type="button" className="btn btn-ghost btn-sm" onClick={close}>
          <X size={16} /> Close
        </button>
      </header>
      {query.isPending ? (
        <p role="status">Loading expense…</p>
      ) : query.isError ? (
        <p role="alert">
          {query.error.message}{' '}
          <button className="btn btn-secondary btn-sm" onClick={() => void query.refetch()}>
            Retry
          </button>
        </p>
      ) : (
        <ExpenseSummary {...props} expense={query.data.expense} />
      )}
    </dialog>
  );
}

function ExpenseSummary({ expense: e, data, categoryNames, customerNames, projectNames, close }: DetailProps & { expense: ExpenseDto }) {
  const { can } = useAuth();
  const pending = e.status === 'submitted';
  const review = useExpenseInbox(pending && (can('expenses:approve') || can('workspace:manage')));
  const item = review.data?.items.find(i => i.expense.id === e.id);
  const a = e.approval;
  const status = STATUS_META[e.status];
  const money = (minor: number) => formatMoney(minor, e.currency);
  const name = (id: string | null) => data.members.find(m => m.id === id)?.name ?? 'Former member';
  const submitter =
    a?.submitterId ??
    e.decisions
      ?.slice()
      .reverse()
      .find(d => d.to === 'submitted')?.actorId ??
    e.userId;
  const bankData = usePaymentBanks().data;
  const bankName = (id: string) => bankData?.banks.find(b => b.id === id)?.name ?? 'Selected bank';
  function revisionValue(field: string, value: unknown, currency: unknown) {
    if (value == null || value === '') return '—';
    if (field.endsWith('Minor') && typeof value === 'number') return formatMoney(value, typeof currency === 'string' ? currency : e.currency);
    if (field.endsWith('Bps') && typeof value === 'number') return value / 100 + '%';
    if (typeof value === 'boolean') return value ? 'Yes' : 'No';
    if (typeof value === 'string') {
      if (field === 'categoryId') return categoryNames.get(value) ?? value;
      if (field === 'customerId') return customerNames.get(value) ?? value;
      if (field === 'projectId') return projectNames.get(value) ?? value;
      if (field === 'bankAccountId') return bankName(value);
      return value;
    }
    return JSON.stringify(value);
  }
  const payments = e.vendorPayments ?? [];
  const paid = payments.reduce((sum, p) => sum + p.amountMinor, 0);
  return (
    <div className="expense-review">
      <section>
        <div className="review-heading">
          <h2>{e.title}</h2>
          <span className={'badge ' + status.cls}>{status.label}</span>
        </div>
        <div className="expense-amounts">
          <div>
            <span>Total · {e.currency}</span>
            <strong>{money(e.amountMinor)}</strong>
          </div>
          <div>
            <span>Net amount</span>
            <strong>{money(e.amountMinor - e.taxAmountMinor)}</strong>
          </div>
          <div>
            <span>
              {e.taxName || 'Tax'}
              {e.taxRateBps ? ' · ' + e.taxRateBps / 100 + '%' : ''}
            </span>
            <strong>{money(e.taxAmountMinor)}</strong>
          </div>
        </div>
        <PostingAccount kind="expense" value={e.postingAccountId} />
        <DocumentActivity kind="expenses" id={e.id} />
        <dl>
          <div>
            <dt>Expense date</dt>
            <dd>{formatDisplayDate(e.expenseDate)}</dd>
          </div>
          <div>
            <dt>Vendor</dt>
            <dd>{e.vendor || '—'}</dd>
          </div>
          <div>
            <dt>Category</dt>
            <dd>{e.categoryId ? (categoryNames.get(e.categoryId) ?? 'Unavailable') : 'Uncategorized'}</dd>
          </div>
          <div>
            <dt>Payment method</dt>
            <dd>
              {PAYMENT_LABELS[e.paymentMode] ?? e.paymentMode}
              {e.bankAccountId && ' · ' + bankName(e.bankAccountId)}
            </dd>
          </div>
          <div>
            <dt>Reference</dt>
            <dd>{e.reference || '—'}</dd>
          </div>
          <div>
            <dt>Created by</dt>
            <dd>{name(e.userId)}</dd>
          </div>
          {e.status !== 'draft' && (
            <div>
              <dt>Submitted by</dt>
              <dd>{name(submitter)}</dd>
            </div>
          )}
          <div>
            <dt>Reimbursable</dt>
            <dd>{e.status === 'reimbursed' ? 'Reimbursed' : e.reimbursable ? 'Yes' : 'No'}</dd>
          </div>
          <div>
            <dt>Client billing</dt>
            <dd>
              {e.billedInvoiceId ? 'Billed' : e.isBillable ? 'Billable' : 'Non-billable'}
              {e.isBillable && e.markupBps > 0 ? ' · ' + e.markupBps / 100 + '% markup' : ''}
            </dd>
          </div>
          {e.customerId && (
            <div>
              <dt>Customer</dt>
              <dd>{customerNames.get(e.customerId) ?? 'Unavailable'}</dd>
            </div>
          )}
          {e.projectId && (
            <div>
              <dt>Project</dt>
              <dd>{projectNames.get(e.projectId) ?? 'Unavailable'}</dd>
            </div>
          )}
          {e.recurringFrequency && (
            <div>
              <dt>Recurrence</dt>
              <dd>{e.recurringFrequency}</dd>
            </div>
          )}
          {e.dueOn && (
            <div>
              <dt>Payment due</dt>
              <dd>{formatDisplayDate(e.dueOn)}</dd>
            </div>
          )}
          {e.paymentMode === 'accounts_payable' && (
            <div>
              <dt>Outstanding</dt>
              <dd>{money(e.amountMinor - paid)}</dd>
            </div>
          )}
        </dl>
        <CustomFieldsDisplay entityType="expense" values={e.customFields} />
        {e.notes && <p className="expense-notes">{e.notes}</p>}
        {e.receiptUrl ? (
          <a className="btn btn-secondary btn-sm" href={e.receiptUrl} target="_blank" rel="noreferrer">
            <Paperclip size={14} />
            View receipt · {e.receiptFileName || 'Attachment'}
          </a>
        ) : (
          <span className="faint">No receipt attached</span>
        )}
      </section>
      {e.purchase && (
        <section>
          <h3>Purchase order · {e.purchase.orderNumber}</h3>
          {e.purchase.lines.map(l => (
            <div className="expense-decision" key={l.lineId}>
              <div className="review-heading">
                <strong>{l.name}</strong>
                <strong>
                  {l.quantity} × {money(l.unitPriceMinor)}
                </strong>
              </div>
              <span className="faint">
                At submission · {l.ordered} ordered at {money(l.orderedPriceMinor)} · {l.received} received · {l.previouslyBilled} previously billed
              </span>
            </div>
          ))}
          {!!e.purchase.variances.length && (
            <>
              <p>
                <span className="badge amber">Variance review</span>
              </p>
              {e.purchase.variances.map((v, i) => (
                <p key={i}>{v}</p>
              ))}
            </>
          )}
        </section>
      )}
      {payments.length > 0 && (
        <section>
          <h3>Vendor payments</h3>
          {payments.map(p => (
            <p key={p.requestId}>
              {formatDisplayDate(p.postingDate)} · {money(p.amountMinor)} · {PAYMENT_LABELS[p.method]}
              {p.bankAccountId && ' · ' + bankName(p.bankAccountId)} · {p.reference}
            </p>
          ))}
        </section>
      )}
      {a && (
        <section>
          <div className="review-heading">
            <h3>Approval steps · v{a.version}</h3>
            {pending && <span className="faint">Due {new Date(a.dueAt).toLocaleString()}</span>}
          </div>
          <ol>
            {a.band.steps.map((step, i) => {
              const assigned = step.kind === 'user' ? name(step.id) : (data.members.find(m => m.role.id === step.id)?.role.name ?? 'Reviewer role');
              const approved = a.approvedBy[i];
              const current = i === a.approvedBy.length;
              return (
                <li key={i}>
                  {assigned}
                  {approved
                    ? ' · Approved by ' + name(approved)
                    : current
                      ? (a.delegateId ? ' · Delegated to ' + name(a.delegateId) : '') + (pending ? ' · Awaiting review' : ' · Rejected')
                      : ''}
                </li>
              );
            })}
          </ol>
        </section>
      )}
      {!!e.decisions?.length && (
        <section>
          <h3>Approval history</h3>
          {e.decisions.map((d, i) => (
            <div className="expense-decision" key={i}>
              <strong>
                {d.action === 'step'
                  ? 'Step approved'
                  : d.action === 'delegated'
                    ? 'Delegated to ' + name(d.delegateId ?? null)
                    : d.action === 'reset'
                      ? 'Returned to draft'
                      : STATUS_META[d.to].label}
              </strong>
              <span>
                {' '}
                · {name(d.actorId)}
                {d.step ? ' · Step ' + d.step : ''}
                {d.policyVersion ? ' · v' + d.policyVersion : ''}
              </span>
              <time dateTime={d.at}>{new Date(d.at).toLocaleString()}</time>
              {d.reason && <div>{d.reason}</div>}
              {d.revision && (
                <details>
                  <summary>Review changes ({Object.keys(d.revision.changes).length})</summary>
                  {Object.entries(d.revision.changes).map(([field, change]) => (
                    <div key={field} style={{ overflowWrap: 'anywhere' }}>
                      <strong style={{ textTransform: 'capitalize' }}>
                        {field.replace(/(Minor|Bps|Id)$/, '').replace(/[A-Z]/g, letter => ' ' + letter.toLowerCase())}
                      </strong>{' '}
                      {revisionValue(field, change.before, d.revision?.changes.currency?.before)} →{' '}
                      {revisionValue(field, change.after, d.revision?.changes.currency?.after)}
                    </div>
                  ))}
                </details>
              )}
            </div>
          ))}
        </section>
      )}
      {!e.decisions?.length && e.rejectionReason && <p>Rejected · {e.rejectionReason}</p>}
      {!e.decisions?.length && e.approvedById && (
        <p>
          Approved by {name(e.approvedById)} {e.approvedAt && new Date(e.approvedAt).toLocaleString()}
        </p>
      )}
      {pending && review.isError && (
        <div role="alert">
          Could not load review actions.{' '}
          <button className="btn btn-secondary btn-sm" onClick={() => void review.refetch()}>
            Retry
          </button>
        </div>
      )}
      {pending &&
        item &&
        review.data &&
        !review.isError &&
        (item.expense.approval?.token !== a?.token ? (
          <p role="alert">This review changed. Reopen the expense to see the current step.</p>
        ) : (
          (item.canDecide || item.delegateIds.length > 0) && (
            <section>
              <h3>Review expense</h3>
              <ReviewActions item={item} reviewers={review.data.reviewers} close={close} />
            </section>
          )
        ))}
    </div>
  );
}

import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FileText, X } from 'lucide-react';
import { formatMoney, type FinanceRequest, type FinanceDetails, type FinanceInbox } from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';

type Entry = FinanceInbox['requests'][number];
type DetailResponse = { details: FinanceDetails | null; status: FinanceRequest['status']; token: string };
interface Props {
  request: Entry;
  submitter: string;
  badge: ReactNode;
  children: ReactNode;
  close: () => void;
}

export function FinanceRequestDetails({ request: r, submitter, badge, children, close }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const { session } = useAuth();
  const query = useQuery({
    queryKey: ['finance-approvals', session?.user.id, r.id, r.approval.token, r.status],
    queryFn: () => apiFetch<DetailResponse>('/api/v1/finance-approvals/' + r.id + '/details'),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog ref={ref} className="expense-details" aria-labelledby="finance-details-title" onCancel={close}>
      <header>
        <FileText size={17} />
        <h2 id="finance-details-title">Transaction details</h2>
        <button type="button" className="btn btn-ghost btn-sm" onClick={close}>
          <X size={16} /> Close
        </button>
      </header>
      {query.isPending ? (
        <p role="status">Loading transaction…</p>
      ) : query.isError ? (
        <p role="alert">
          {query.error.message}{' '}
          <button className="btn btn-secondary btn-sm" onClick={() => void query.refetch()}>
            Retry
          </button>
        </p>
      ) : query.data.token !== r.approval.token || query.data.status !== r.status ? (
        <p role="alert">This request changed. Close the window and refresh the inbox.</p>
      ) : (
        <div className="expense-review">
          <section>
            <div className="review-heading">
              <h2>{r.operation}</h2>
              {badge}
            </div>
            <Summary r={r} d={query.data.details} submitter={submitter} />
          </section>
          <section>
            <h3>Approval history · Policy v{r.approval.version}</h3>
            <p>Submitted {new Date(r.createdAt).toLocaleString()}</p>
            {children}
          </section>
        </div>
      )}
    </dialog>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  if (children == null || children === '') return null;
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function Summary({ r, d, submitter }: { r: Entry; d: FinanceDetails | null; submitter: string }) {
  const money = (value: number) => formatMoney(value, r.currency);
  const pricing = d?.pricing;
  const payment = d?.allocations !== undefined || r.operation === 'Payment refund';
  return (
    <>
      <div className="expense-amounts">
        <div>
          <span>
            {{ discount: 'Discount', credit: 'Credit', refund: 'Refund' }[r.action]} · {r.currency}
          </span>
          <strong>{money(r.amountMinor)}</strong>
        </div>
        <div>
          <span>{payment ? 'Payment total' : 'Document total'}</span>
          <strong>{money(r.documentTotalMinor)}</strong>
        </div>
        {d?.availableMinor != null ? (
          <div>
            <span>Balance after refund</span>
            <strong>{money(d.availableMinor - r.amountMinor)}</strong>
          </div>
        ) : d?.previousTotalMinor != null ? (
          <div>
            <span>Previous total</span>
            <strong>{formatMoney(d.previousTotalMinor, d.previousCurrency ?? r.currency)}</strong>
          </div>
        ) : d?.allocations ? (
          <div>
            <span>Allocated to invoices</span>
            <strong>{money(r.documentTotalMinor - r.amountMinor)}</strong>
          </div>
        ) : (
          pricing && (
            <div>
              <span>Subtotal after line discounts</span>
              <strong>{money(pricing.subtotalMinor)}</strong>
            </div>
          )
        )}
      </div>
      <dl>
        <Field label="Customer">{r.customerName ?? r.customerId}</Field>
        <Field label="Submitted by">{submitter}</Field>
        <Field label="Reference">{d?.reference}</Field>
        <Field label="Date">{d?.date}</Field>
        <Field label="Due date">{d?.dueDate}</Field>
        <Field label="Expiry date">{d?.expiryDate}</Field>
        <Field label="Payment method">{d?.method?.replaceAll('_', ' ')}</Field>
        <Field label="Provider">{d?.provider}</Field>
        <Field label="Available before refund">{d?.availableMinor != null ? money(d.availableMinor) : null}</Field>
        <Field label="Invoice ID">{d?.invoiceId}</Field>
        <Field label="Document ID">{r.documentId}</Field>
        <Field label="Document version">{r.documentVersion}</Field>
      </dl>
      {d?.reason ? (
        <p className="expense-notes">
          <strong>Reason</strong> · {d.reason}
        </p>
      ) : (
        <p>{r.description}</p>
      )}
      {d?.notes && (
        <p className="expense-notes">
          <strong>Notes</strong> · {d.notes}
        </p>
      )}
      {!d && <p className="faint">Only the summary was saved for this earlier request.</p>}
      {pricing && (
        <>
          <h3>Line items</h3>
          {pricing.lines.map((line, index) => {
            const discount = Math.round(line.quantity * line.unitPriceMinor) - line.netMinor;
            return (
              <div key={index} className="expense-decision">
                <div className="review-heading">
                  <strong>{line.name}</strong>
                  <strong>{line.selected ? money(line.netMinor) : 'Not selected'}</strong>
                </div>
                {line.description && <div className="expense-notes">{line.description}</div>}
                <span className="faint">
                  {line.quantity} × {money(line.unitPriceMinor)}
                  {discount > 0 ? ' · Line discount ' + money(discount) : ''}
                </span>
              </div>
            );
          })}
          <dl>
            <Field label="Document discount">{money(pricing.discountMinor)}</Field>
            <Field label="Tax">{money(pricing.taxTotalMinor)}</Field>
            <Field label="Adjustment">{money(pricing.adjustmentMinor)}</Field>
          </dl>
        </>
      )}
      {!!d?.allocations?.length && (
        <>
          <h3>Invoice allocations</h3>
          {d.allocations.map(item => (
            <div className="review-heading expense-decision" key={item.invoiceId}>
              <span>
                {item.invoiceId} · v{item.version}
              </span>
              <strong>{money(item.amountMinor)}</strong>
            </div>
          ))}
        </>
      )}
    </>
  );
}

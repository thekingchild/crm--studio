import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { FileText, RefreshCw } from 'lucide-react';
import { PortalSubscriptionCard } from './PortalSubscriptions.js';
import { billingInterval } from '../billing/Subscriptions.js';
import {
  type RecurringFrequency,
  type PortalRenewal,
  type PortalSubscription,
  formatMoney,
  type CreditNoteDto,
  type PortalInvoicesDto,
  type PortalSessionPayload,
} from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';
import { PortalDocumentLinks } from '../billing/PortalDocumentLinks.js';
import './portal-billing.css';

interface Props {
  session: PortalSessionPayload;
  section: 'invoices' | 'credit_notes';
  openStatement: (currency: string, date?: string) => void;
  openCredits: () => void;
}

export function PortalBilling({ session, section, openStatement, openCredits }: Props) {
  const [notice, setNotice] = useState('');
  const perms = session.contact.permissions;
  const { data, error, isFetching, refetch } = useQuery<PortalInvoicesDto | { creditNotes: CreditNoteDto[] }>({
    queryKey: ['portal-billing', session.customer.id, session.contact.id, section, perms],
    queryFn: ({ signal }) =>
      section === 'invoices'
        ? apiFetch<PortalInvoicesDto>('/api/v1/portal/invoices', { signal })
        : apiFetch<{ creditNotes: CreditNoteDto[] }>('/api/v1/portal/credit-notes', { signal }),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const subscriptions = useQuery({
    queryKey: ['portal-subscriptions', session.workspace.id, session.customer.id, session.contact.id, perms, !!session.impersonation],
    queryFn: ({ signal }) => apiFetch<{ subscriptions: PortalSubscription[] }>('/api/v1/portal/subscriptions', { signal }),
    enabled: section === 'invoices' && perms.invoices,
    retry: false,
    gcTime: 0,
    staleTime: 0,
  });
  async function refreshBilling(message?: string) {
    if (message) setNotice(message);
    await Promise.all([refetch(), section === 'invoices' && subscriptions.refetch()]);
  }
  const canSeeStatement = perms.credit_notes && perms.invoices;
  const statement = (currency: string, date?: string) =>
    canSeeStatement && (
      <button type="button" className="btn btn-secondary btn-sm" onClick={() => openStatement(currency, date)}>
        <FileText size={13} />
        {date ? 'Statement · ' + date.slice(0, 7) : currency + ' statement'}
      </button>
    );
  const refundDate = (currency: string, date: string) =>
    canSeeStatement ? (
      <button type="button" className="btn btn-secondary btn-sm" aria-label={'Open refund statement for ' + date} onClick={() => openStatement(currency, date)}>
        {date}
      </button>
    ) : (
      date
    );
  const info = data && 'invoices' in data ? data : null;
  const byInvoice = new Map(info?.invoices.map(i => [i.id, i]));
  const allocations = new Map<string, PortalInvoicesDto['appliedCredits']>();
  for (const item of info?.appliedCredits ?? []) {
    const items = allocations.get(item.invoiceId) ?? [];
    items.push(item);
    allocations.set(item.invoiceId, items);
  }
  return (
    <div className="page wide portal-billing">
      <div className="ph">
        <div>
          <h1>{section === 'invoices' ? 'Invoices & Payments' : 'Credit Notes'}</h1>
          <p>
            {section === 'invoices'
              ? 'Open an invoice to pay or report a transfer. Pending payments do not reduce the amount due.'
              : 'Review remaining credit, refunds and how credits were applied.'}
          </p>
        </div>
        <button type="button" className="btn btn-secondary btn-sm" disabled={isFetching || subscriptions.isFetching} onClick={() => void refreshBilling()}>
          <RefreshCw size={13} />
          Refresh
        </button>
      </div>
      {!perms.documents && <p className="muted">Downloads and receipts require document access.</p>}
      {error ? (
        <p role="alert">{error.message} Use Refresh to try again.</p>
      ) : !data ? (
        <p role="status">Loading billing records…</p>
      ) : info ? (
        <>
          {info.balances.map(b => (
            <section key={b.currency} className="panel billing-summary" aria-label={b.currency + ' balances'}>
              <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
                <strong>{b.currency}</strong>
                <span className="sp" />
                {perms.credit_notes && b.availableCreditMinor > 0 && (
                  <button className="btn btn-secondary btn-sm" type="button" onClick={openCredits}>
                    Available credit · {formatMoney(b.availableCreditMinor, b.currency)}
                  </button>
                )}
                {statement(b.currency)}
              </div>
              <dl>
                {(
                  [
                    ['Outstanding', b.outstandingMinor],
                    ['Pending', b.pendingMinor],
                    ['Paid', b.paidMinor],
                    ['Refunded', b.refundedMinor],
                  ] as const
                ).map(([label, value]) => (
                  <div key={label}>
                    <dt className="muted">{label}</dt>
                    <dd>{formatMoney(value, b.currency)}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
          {info.balances.length > 0 && (
            <p className="muted">
              Paid includes verified invoice payments before refunds.{' '}
              {perms.credit_notes && 'Excess payments appear as credit. Refunds include credit returned to you.'}
            </p>
          )}
          {notice && <p role="status">{notice}</p>}
          <h2>Subscriptions</h2>
          {subscriptions.isError ? (
            <p role="alert">{subscriptions.error.message} Use Refresh to try again.</p>
          ) : !subscriptions.data ? (
            <p role="status">Loading subscriptions…</p>
          ) : !subscriptions.data.subscriptions.length ? (
            <p className="muted">No subscriptions yet.</p>
          ) : (
            subscriptions.data.subscriptions.map(row => (
              <PortalSubscriptionCard key={row.scheduleId} row={row} canApprove={perms.approvals && !session.impersonation} refresh={refreshBilling} />
            ))
          )}
          {info.renewals?.map(renewal => (
            <AutomaticPayment
              key={renewal.consentId ?? renewal.paymentId}
              renewal={renewal}
              refresh={async () => {
                setNotice(renewal.name + (renewal.consentId ? ' automatic payments stopped.' : ' automatic payments enabled.'));
                await refetch();
              }}
            />
          ))}
          <h2>Invoices</h2>
          <section className="panel">
            {info.invoices.map(i => (
              <article key={i.id} className="billing-row">
                <div>
                  <PortalDocumentLinks invoiceId={i.id} label={i.invoiceNumber} allowDownloads={perms.documents} />
                  <div className="muted">
                    Due {i.dueDate} · {i.status.replaceAll('_', ' ')}
                  </div>
                  {allocations.get(i.id)?.map((a, index) => (
                    <div key={index}>
                      Credit of {formatMoney(a.amountMinor, i.currency)} ·{' '}
                      <PortalDocumentLinks creditNoteId={a.creditNoteId} label={a.creditNoteNumber || 'Credit note'} allowDownloads={perms.documents} />
                    </div>
                  ))}
                </div>
                <div>
                  <strong>{formatMoney(i.balanceDueMinor, i.currency)} due</strong>
                  <div className="muted">
                    {i.currency} · {formatMoney(i.totalMinor, i.currency)} total
                  </div>
                </div>
                <div>
                  {statement(i.currency, i.issueDate)}
                  <a className="btn btn-primary btn-sm" href={'/p/invoice/' + i.publicToken} target="_blank" rel="noreferrer">
                    {i.balanceDueMinor > 0 && i.status !== 'void' ? 'Pay now' : 'View'}
                  </a>
                </div>
              </article>
            ))}
            {!info.invoices.length && <p>No invoices yet.</p>}
          </section>
          <h2>Payment history &amp; receipts</h2>
          <section className="panel">
            {info.payments.map(p => {
              const invoice = byInvoice.get(p.invoiceId);
              const unapplied = !p.applied && ['succeeded', 'refunded', 'partially_refunded'].includes(p.status);
              return (
                <article key={p.id} className="billing-row">
                  <div>
                    {perms.documents && p.receiptNumber ? (
                      <PortalDocumentLinks invoiceId={p.invoiceId} paymentId={p.id} label={p.receiptNumber} allowDownloads />
                    ) : (
                      <strong>{p.receiptNumber || p.reference}</strong>
                    )}
                    <div className="muted">
                      {p.paymentDate} · {p.method.replaceAll('_', ' ')} · {unapplied ? 'awaiting allocation' : p.status.replaceAll('_', ' ')}
                    </div>
                    {invoice && (
                      <a href={'/p/invoice/' + invoice.publicToken} target="_blank" rel="noreferrer">
                        {invoice.invoiceNumber}
                      </a>
                    )}
                  </div>
                  <div>
                    <strong>
                      {p.currency} · {formatMoney(p.amountMinor, p.currency)}
                    </strong>
                    {p.withheldMinor > 0 && <div>Withheld {formatMoney(p.withheldMinor, p.currency)}</div>}
                    {p.refunds.map((r, index) => (
                      <div key={index} className="muted">
                        Refunded {formatMoney(r.amountMinor, p.currency)} · {refundDate(p.currency, r.date)}
                      </div>
                    ))}
                  </div>
                  <div>{statement(p.currency, p.paymentDate)}</div>
                </article>
              );
            })}
            {!info.payments.length && <p>No recorded payments yet.</p>}
          </section>
        </>
      ) : (
        'creditNotes' in data && (
          <section className="panel">
            {data.creditNotes.map(c => (
              <article className="billing-row" key={c.id}>
                <div>
                  <PortalDocumentLinks creditNoteId={c.id} label={c.creditNoteNumber} allowDownloads={perms.documents} />
                  <div className="muted">
                    {c.issueDate} · {c.status.replaceAll('_', ' ')}
                  </div>
                  {perms.invoices &&
                    c.allocations.map(a => (
                      <div key={a.id}>
                        Applied {formatMoney(a.amountMinor, c.currency)} ·{' '}
                        <PortalDocumentLinks invoiceId={a.invoiceId} label={a.invoiceNumber || 'Invoice'} allowDownloads={perms.documents} />
                      </div>
                    ))}
                </div>
                <div>
                  <strong>{formatMoney(c.remainingMinor, c.currency)} available</strong>
                  <div className="muted">
                    {c.currency} · {formatMoney(c.totalMinor, c.currency)} issued
                  </div>
                  {c.refunds.map(r => (
                    <div key={r.id}>
                      Refunded {formatMoney(r.amountMinor, c.currency)} · {refundDate(c.currency, r.refundDate)}
                    </div>
                  ))}
                </div>
                <div>{statement(c.currency, c.issueDate)}</div>
              </article>
            ))}
            {!data.creditNotes.length && <p>No credit notes available.</p>}
          </section>
        )
      )}
    </div>
  );
}

function AutomaticPayment({ renewal, refresh }: { renewal: PortalRenewal; refresh: () => Promise<unknown> }) {
  const [confirmed, setConfirmed] = useState(false);
  const { scheduleId, priceId, name, paymentId, consentId, amountMinor, currency, invoiceNumber } = renewal;
  const save = useMutation({
    mutationFn: () =>
      apiFetch('/api/v1/portal/renewals/' + scheduleId, {
        method: 'POST',
        body: JSON.stringify(
          consentId ? { action: 'withdraw', consentId } : { action: 'authorize', priceId, paymentId, amountMinor, currency, confirm: confirmed },
        ),
      }),
    onSuccess: async () => {
      await refresh();
    },
    retry: false,
  });
  return (
    <section className="panel" aria-label={'Automatic payments for ' + name} style={{ padding: 16, overflowWrap: 'anywhere' }}>
      <strong>{name} · Paystack automatic payments</strong>
      {consentId ? (
        <p>Authorized for {formatMoney(amountMinor, currency)} per matching renewal. Stopping future charges cannot cancel a payment already submitted.</p>
      ) : (
        <>
          <p>
            Pay {formatMoney(amountMinor, currency)} every {billingInterval(renewal.frequency as RecurringFrequency, renewal.intervalCount)} on the invoice due
            date. After a confirmed failure, we may try again from days 3 and 7 overdue, up to 14 days after the due date. You can stop future payments here or
            keep paying by invoice.
          </p>
          <label>
            <input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /> I authorize recurring charges to my Paystack
            card used for {invoiceNumber}.
          </label>
        </>
      )}
      <div style={{ marginTop: 10 }}>
        <button
          className="btn btn-secondary btn-sm"
          type="button"
          disabled={save.isPending || save.isSuccess || (!consentId && !confirmed)}
          onClick={() => save.mutate()}
        >
          {save.isPending ? 'Saving…' : consentId ? 'Stop automatic payments' : 'Enable automatic payments'}
        </button>
      </div>
      {save.error && <p role="alert">{save.error.message}</p>}
    </section>
  );
}

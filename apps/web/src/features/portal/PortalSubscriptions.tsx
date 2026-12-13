import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { formatMoney, type PlanPrice, type PortalChange, type PortalChangePreview, type PortalSubscription } from '@crm-studio/shared';
import { apiFetch, ApiClientError } from '../../lib/api.js';
import { billingInterval } from '../billing/Subscriptions.js';

function priceLabel(price: PlanPrice) {
  return (
    price.name +
    ' v' +
    price.version +
    ' · ' +
    formatMoney(price.amountMinor, price.currency) +
    ' ' +
    price.currency +
    ' / ' +
    billingInterval(price.frequency, price.intervalCount)
  );
}

function estimate({ nextBillDate, nextAmountMinor, current }: Pick<PortalSubscription, 'nextBillDate' | 'nextAmountMinor' | 'current'>) {
  return nextBillDate
    ? 'Estimated next invoice · ' + formatMoney(nextAmountMinor, current.currency) + ' ' + current.currency + ' on ' + nextBillDate
    : 'No further invoices scheduled';
}

type Review = { input: PortalChange; quote: PortalChangePreview; requestId: string };

export function PortalSubscriptionCard({
  row,
  canApprove,
  refresh,
}: {
  row: PortalSubscription;
  canApprove: boolean;
  refresh: (notice?: string) => Promise<unknown>;
}) {
  const { current, pending } = row;
  const [selection, select] = useState('');
  const [confirmed, confirm] = useState(false);
  const [error, setError] = useState('');
  const path = '/api/v1/portal/subscriptions/' + row.scheduleId + '/changes/';
  const target = row.prices.find(p => p.id === selection);
  const input: PortalChange | null = target
    ? { action: target.amountMinor > current.amountMinor ? 'upgrade' : 'downgrade', targetPriceId: target.id, timing: 'renewal' }
    : selection === 'cancel' && row.allowCancel
      ? { action: 'cancel', timing: 'renewal' }
      : null;
  function failed(err: Error) {
    setError(err.message);
    if (err instanceof ApiClientError && err.status < 500) {
      preview.reset();
      select('');
      confirm(false);
      void refresh();
    }
  }
  const preview = useMutation({
    mutationFn: async (input: PortalChange): Promise<Review> => {
      const quote = await apiFetch<PortalChangePreview>(path + 'preview', { method: 'POST', body: JSON.stringify(input) });
      return { quote, input, requestId: crypto.randomUUID() };
    },
    onError: failed,
    retry: false,
  });
  const accept = useMutation({
    mutationFn: ({ quote, input, requestId }: Review) =>
      apiFetch<PortalChangePreview>(path + 'accept', {
        method: 'POST',
        body: JSON.stringify({ ...input, previewToken: quote.previewToken, requestId, confirm: true }),
      }),
    onSuccess: async result => {
      preview.reset();
      confirm(false);
      select('');
      await refresh(
        (result.target ? 'Change to ' + result.target.name : 'Cancellation of ' + result.current.name) + ' confirmed for ' + result.effectiveDate + '.',
      );
    },
    onError: failed,
    retry: false,
  });
  const quote = preview.data?.quote;
  const busy = accept.isPending || preview.isPending;
  return (
    <section className="panel portal-subscription" aria-label={'Subscription for ' + current.name}>
      <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
        <strong>{priceLabel(current)}</strong>
        <span className="muted">
          {row.status}
          {row.canceledOn && ' on ' + row.canceledOn}
        </span>
      </div>
      <div className="muted">
        Started {row.startDate} · First invoice {row.firstBillDate} · {row.repeats ? 'Repeats by invoice' : 'Limited term'}
        {row.endDate && ' · Ends ' + row.endDate}
      </div>
      {pending && (
        <strong>
          {pending.price ? 'Change to ' + priceLabel(pending.price) : pending.action === 'cancel' ? 'Cancellation' : 'Pause'} scheduled for{' '}
          {pending.effectiveDate}
        </strong>
      )}
      <div>{estimate(row)}</div>
      {row.status === 'suspended' && <div>Billing is on hold until overdue invoices are settled.</div>}
      {quote ? (
        <div className="subscription-quote" aria-label="Review subscription change" role="region">
          <strong>
            {quote.target ? 'Change to ' + priceLabel(quote.target) : 'Cancel ' + quote.current.name} · Effective {quote.effectiveDate}
          </strong>
          {quote.target && <div>{quote.target.renewal === 'single_term' ? 'One term only.' : 'Repeats by invoice.'} No new trial applies.</div>}
          <div>{estimate(quote)}</div>
          <div>No charge or credit today. Existing invoices remain due. This decision does not authorize automatic payments.</div>
          <label>
            <input type="checkbox" checked={confirmed} disabled={busy} onChange={e => confirm(e.target.checked)} /> I confirm{' '}
            {quote.target ? 'the new terms' : 'cancellation'} effective {quote.effectiveDate}.
          </label>
          <div className="record-labels">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!confirmed || busy}
              onClick={() => {
                setError('');
                accept.mutate(preview.data!);
              }}
            >
              {busy ? 'Saving…' : quote.target ? 'Confirm plan change' : 'Confirm cancellation'}
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={busy}
              onClick={() => {
                preview.reset();
                confirm(false);
                setError('');
              }}
            >
              Back
            </button>
          </div>
        </div>
      ) : row.allowCancel || row.prices.length ? (
        <div className="portal-subscription-actions">
          <label>
            Change at renewal
            <select
              className="input"
              value={selection}
              disabled={busy}
              onChange={e => {
                select(e.target.value);
                setError('');
              }}
            >
              <option value="">Select a change</option>
              {row.prices.map(p => (
                <option key={p.id} value={p.id}>
                  {priceLabel(p)} · {p.renewal === 'single_term' ? 'One term' : 'Repeats'}
                </option>
              ))}
              {row.allowCancel && <option value="cancel">Cancel subscription</option>}
            </select>
          </label>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={busy || !input}
            onClick={() => {
              setError('');
              if (input) preview.mutate(input);
            }}
          >
            {busy ? 'Loading…' : 'Preview change'}
          </button>
        </div>
      ) : (
        !pending &&
        row.status === 'active' && (
          <span className="muted">
            {canApprove ? 'Contact billing to request changes.' : 'Changes require a signed-in billing contact with approval access.'}
          </span>
        )
      )}
      {error && (
        <div role="alert">
          {error} {quote ? 'Retry with the same confirmation.' : 'Review the current terms before continuing.'}
        </div>
      )}
    </section>
  );
}

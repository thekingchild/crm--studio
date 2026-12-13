import { useLayoutEffect, useRef, useState } from 'react';
import { useQueryClient, useQuery, useMutation } from '@tanstack/react-query';
import {
  formatMoney,
  type SubscriptionChange,
  type SubscriptionChangePreview,
  type AcceptedSubscriptionChange,
  type PlanPrice,
  type RecurringInvoiceDto,
} from '@crm-studio/shared';
import { apiFetch, ApiClientError } from '../../lib/api.js';
import { useToast } from '../../components/ui.js';
import { useAuth } from '../auth/AuthContext.js';
import { billingInterval } from './Subscriptions.js';

const labels = { upgrade: 'Upgrade', downgrade: 'Downgrade', pause: 'Pause', resume: 'Resume', cancel: 'Cancel', renew: 'Renewal options' };
type Action = SubscriptionChange['action'];

function actions(row: RecurringInvoiceDto): Action[] {
  const state = row.subscriptionState;
  if (state?.canceledOn) return [];
  if (state?.pending) return state.pending.action === 'cancel' ? ['renew'] : state.pending.action === 'pause' ? ['resume'] : [];
  if (row.status === 'completed') return ['renew'];
  if (row.status === 'paused') return ['resume', 'cancel'];
  return ['upgrade', 'downgrade', 'pause', 'cancel', 'renew'];
}

function Calculation({ quote: q }: { quote: SubscriptionChangePreview }) {
  const money = (minor: number) => formatMoney(minor, q.current.currency);
  return (
    <div className="subscription-quote">
      <strong>
        {labels[q.input.action]} · Effective {q.effectiveDate}
      </strong>
      <div>
        {q.current.name} v{q.current.version} · {money(q.current.amountMinor)} / {billingInterval(q.current.frequency, q.current.intervalCount)}
        {q.target && (
          <>
            {' '}
            → {q.target.name} v{q.target.version} · {money(q.target.amountMinor)} / {billingInterval(q.target.frequency, q.target.intervalCount)}
            {q.target.renewal === 'single_term' ? ' · One term' : ' · Repeats'}
          </>
        )}
      </div>
      {q.input.renewal && <div>{q.input.renewal === 'once' ? 'One more invoice' : 'Repeat by invoice'}</div>}
      {q.termStart && (
        <div>
          {q.remainingDays} of {q.termDays} days remaining · {q.termStart} to {q.termEnd} (exclusive)
        </div>
      )}
      <div>
        Credit {money(q.creditMinor)} · Charge {money(q.chargeMinor)} · Tax {money(q.taxMinor)}
      </div>
      <div>{q.nextBillDate ? 'Next draft ' + money(q.nextAmountMinor) + ' on ' + q.nextBillDate : 'No further invoices scheduled'}</div>
      <small>Proration uses the price difference and unused UTC days. Half units round up in magnitude. Plan prices have no tax lines.</small>
    </div>
  );
}

export function SubscriptionChanges({ row, close }: { row: RecurringInvoiceDto; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const { can, session } = useAuth();
  const { toast } = useToast();
  const client = useQueryClient();
  const path = '/api/v1/billing/subscriptions/' + row.id + '/changes';
  const allowed = actions(row);
  const [action, choose] = useState<Action>(allowed[0] ?? 'pause');
  const [targetPriceId, setTarget] = useState('');
  const [timing, setTiming] = useState<SubscriptionChange['timing']>('now');
  const [renewal, setRenewal] = useState<'once' | 'automatic'>(row.maxOccurrences || row.subscriptionState?.pending ? 'automatic' : 'once');
  const switchPlan = action === 'upgrade' || action === 'downgrade';
  const canWrite = can('invoices:write');
  const prices = useQuery({ queryKey: ['billing', 'plans'], queryFn: () => apiFetch<{ prices: PlanPrice[] }>('/api/v1/billing/plans') });
  const history = useQuery({
    queryKey: ['billing', 'subscription-changes', row.id, session?.user.id],
    queryFn: () => apiFetch<{ changes: AcceptedSubscriptionChange[] }>(path),
    enabled: can('credit_notes:read'),
    gcTime: 0,
  });
  const latest = new Map<string, PlanPrice>();
  for (const price of prices.data?.prices ?? []) {
    if (price.version > (latest.get(price.name)?.version ?? 0)) latest.set(price.name, price);
  }
  const amount = row.items[0]?.unitPriceMinor ?? 0;
  const choices = [...latest.values()].filter(
    p =>
      p.currency === row.currency &&
      (action === 'upgrade' ? p.amountMinor > amount : p.amountMinor < amount) &&
      (timing === 'renewal' || (p.frequency === row.frequency && p.intervalCount === row.intervalCount)),
  );
  const preview = useMutation({
    mutationFn: async (input: SubscriptionChange) => {
      const quote = await apiFetch<SubscriptionChangePreview>(path + '/preview', { method: 'POST', body: JSON.stringify(input) });
      return { quote, requestId: crypto.randomUUID() };
    },
  });
  const accept = useMutation({
    mutationFn: ({ quote, requestId }: { quote: SubscriptionChangePreview; requestId: string }) =>
      apiFetch<AcceptedSubscriptionChange>(path + '/accept', {
        method: 'POST',
        body: JSON.stringify({ ...quote.input, requestId, previewToken: quote.previewToken }),
      }),
    onSuccess: async result => {
      await client.invalidateQueries({ queryKey: ['billing'] });
      toast(result.adjustment ? 'Created draft ' + result.adjustment.number : 'Subscription change saved');
      close();
    },
    onError: err => {
      if (err instanceof ApiClientError && err.status < 500) {
        preview.reset();
        void client.invalidateQueries({ queryKey: ['billing'] });
      }
    },
  });
  const offers = useMutation({
    mutationFn: (data: FormData) =>
      apiFetch('/api/v1/billing/subscriptions/' + row.id + '/portal', {
        method: 'PUT',
        body: JSON.stringify({
          revision: row.subscriptionState?.revision ?? 0,
          allowCancel: data.has('allowCancel'),
          targetPriceIds: data.getAll('price'),
        }),
      }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['billing', 'recurring'] });
      toast('Portal options saved');
      close();
    },
    onError: () => void client.invalidateQueries({ queryKey: ['billing'] }),
  });
  const busy = preview.isPending || accept.isPending || offers.isPending;
  const pending = row.subscriptionState?.pending;
  const quote = preview.data?.quote;
  return (
    <dialog
      className="subscription-change subscription-panel"
      ref={ref}
      aria-labelledby="subscription-title"
      onCancel={event => (busy ? event.preventDefault() : close())}
    >
      <div className="panel-h">
        <h2 id="subscription-title">Manage subscription</h2>
        <button className="btn btn-secondary btn-sm" disabled={busy} onClick={close}>
          Close
        </button>
      </div>
      <div className="panel-b">
        <strong>
          {row.customerName} · {row.title} · {formatMoney(amount, row.currency)} {row.currency}
        </strong>
        <p>
          {row.subscriptionState?.canceledOn
            ? 'Canceled on ' + row.subscriptionState.canceledOn
            : pending
              ? labels[pending.action] + ' scheduled for ' + pending.effectiveDate + (pending.price ? ' · ' + pending.price.name : '')
              : row.status + ' · ' + billingInterval(row.frequency, row.intervalCount)}
        </p>
        {canWrite && allowed.length > 0 && !quote && (
          <form
            onSubmit={e => {
              e.preventDefault();
              accept.reset();
              preview.mutate({ action, timing, ...(switchPlan ? { targetPriceId } : {}), ...(action === 'renew' ? { renewal } : {}) });
            }}
          >
            <div className="subscription-fields">
              <label>
                Change
                <select
                  className="input"
                  disabled={busy}
                  value={action}
                  onChange={e => {
                    const selected = e.target.value as Action;
                    choose(selected);
                    setTarget('');
                    setTiming(selected === 'cancel' && row.status === 'active' ? 'renewal' : 'now');
                    preview.reset();
                    accept.reset();
                  }}
                >
                  {allowed.map(a => (
                    <option key={a} value={a}>
                      {labels[a]}
                    </option>
                  ))}
                </select>
              </label>
              {action !== 'resume' && action !== 'renew' && row.status === 'active' && (
                <label>
                  When
                  <select
                    className="input"
                    disabled={busy}
                    value={timing}
                    onChange={e => {
                      setTiming(e.target.value as SubscriptionChange['timing']);
                      setTarget('');
                    }}
                  >
                    <option value="now">Today (UTC)</option>
                    <option value="renewal">At renewal · {row.nextRunDate}</option>
                  </select>
                </label>
              )}
              {switchPlan && (
                <label>
                  New plan price
                  <select className="input" required value={targetPriceId} disabled={busy} onChange={e => setTarget(e.target.value)}>
                    <option value="">Select a price</option>
                    {choices.map(p => (
                      <option key={p.id} value={p.id}>
                        {p.name} v{p.version} · {formatMoney(p.amountMinor, p.currency)} / {billingInterval(p.frequency, p.intervalCount)} ·{' '}
                        {p.renewal === 'single_term' ? 'One term' : 'Repeats'}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {action === 'renew' && (
                <label>
                  Renewal
                  <select className="input" disabled={busy} value={renewal} onChange={e => setRenewal(e.target.value as 'once' | 'automatic')}>
                    <option value="once">One more invoice</option>
                    <option value="automatic">Repeat by invoice</option>
                  </select>
                </label>
              )}
            </div>
            {switchPlan &&
              (prices.isPending ? (
                <p role="status">Loading prices…</p>
              ) : prices.isError ? (
                <button type="button" className="btn btn-secondary" onClick={() => void prices.refetch()}>
                  Retry prices
                </button>
              ) : !choices.length ? (
                <p>
                  No matching {action} in {row.currency}. Publish a price or select a different timing. Interval changes start at renewal.
                </p>
              ) : null)}
            {action === 'pause' && <p>Pausing stops future invoices without a credit for the current term.</p>}
            {action === 'resume' && <p>Resume keeps a future billing date or starts a new term today. Missed periods are skipped.</p>}
            {action === 'renew' && pending && <p>Renewal replaces the scheduled cancellation.</p>}
            <button className="btn btn-primary" disabled={busy || (switchPlan && !choices.some(p => p.id === targetPriceId))}>
              Preview change
            </button>
          </form>
        )}
        {quote && (
          <section aria-label="Change preview">
            <Calculation quote={quote} />
            <p>
              {quote.chargeMinor
                ? 'A draft invoice will be created.'
                : quote.creditMinor
                  ? 'A draft credit note will be created for review.'
                  : 'No adjustment document will be created.'}
            </p>
            <div className="record-labels">
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => accept.mutate(preview.data!)}>
                Confirm change
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => {
                  preview.reset();
                  accept.reset();
                }}
              >
                Edit change
              </button>
            </div>
          </section>
        )}
        {(preview.error || accept.error) && <p role="alert">{(preview.error ?? accept.error)?.message}</p>}
        {!canWrite && <p>Invoice write access is required to change this subscription.</p>}
        {canWrite && !quote && !pending && row.status === 'active' && (!row.endDate || row.nextRunDate <= row.endDate) && (
          <details key={row.subscriptionState?.revision ?? 0}>
            <summary>Client portal options</summary>
            <p>
              Contacts with invoice and approval access can choose one of these changes at renewal. A new price version needs a new offer. Any accepted change
              clears the options.
            </p>
            <form
              className="subscription-offers"
              onSubmit={e => {
                e.preventDefault();
                offers.mutate(new FormData(e.currentTarget));
              }}
            >
              <label>
                <input type="checkbox" name="allowCancel" defaultChecked={row.subscriptionState?.portalOffers?.allowCancel} /> Allow cancellation at renewal
              </label>
              {prices.isPending ? (
                <p role="status">Loading prices…</p>
              ) : prices.isError ? (
                <button type="button" className="btn btn-secondary" onClick={() => void prices.refetch()}>
                  Reload options
                </button>
              ) : (
                [...latest.values()]
                  .filter(p => p.currency === row.currency && p.amountMinor !== amount)
                  .map(p => (
                    <label key={p.id}>
                      <input type="checkbox" name="price" value={p.id} defaultChecked={row.subscriptionState?.portalOffers?.targetPriceIds.includes(p.id)} />{' '}
                      {p.name} v{p.version} · {formatMoney(p.amountMinor, p.currency)} / {billingInterval(p.frequency, p.intervalCount)} ·{' '}
                      {p.renewal === 'single_term' ? 'One term' : 'Repeats'}
                    </label>
                  ))
              )}
              <button className="btn btn-secondary btn-sm" disabled={busy || !prices.isSuccess}>
                Save portal options
              </button>
              {offers.error && <p role="alert">{offers.error.message}</p>}
            </form>
          </details>
        )}
        {can('credit_notes:read') && (
          <section aria-label="Accepted changes">
            <h3>Accepted changes</h3>
            {history.isPending ? (
              <p role="status">Loading changes…</p>
            ) : history.isError ? (
              <button className="btn btn-secondary" onClick={() => void history.refetch()}>
                Retry history
              </button>
            ) : !history.data.changes.length ? (
              <span className="muted">No changes yet.</span>
            ) : (
              history.data.changes.map(change => (
                <details key={change.requestId}>
                  <summary>
                    {labels[change.input.action]} · {change.effectiveDate} {change.adjustment?.number}
                  </summary>
                  <Calculation quote={change} />
                  <small>
                    Accepted {new Date(change.acceptedAt).toLocaleString()}
                    {change.portalCustomerId && ' · Portal contact ' + change.actorId}
                  </small>
                </details>
              ))
            )}
          </section>
        )}
      </div>
    </dialog>
  );
}

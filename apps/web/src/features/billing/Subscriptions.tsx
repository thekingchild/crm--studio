import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import {
  CURRENCY_META,
  RECURRING_FREQUENCIES,
  formatMoney,
  getCurrencyDecimals,
  statementMinor,
  type ContractDto,
  type PlanPrice,
  type RecurringFrequency,
  type SubscriptionInput,
  type SubscriptionPreview,
} from '@crm-studio/shared';
import { CustomerSelect } from '../../components/CustomerSelect.js';
import { useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';
import { useCustomers } from '../crm/useCrm.js';
import './subscriptions.css';

const priceKey = ['billing', 'plans'];
function post<T>(path: string, body: unknown) {
  return apiFetch<T>('/api/v1/billing/' + path, { method: 'POST', body: JSON.stringify(body) });
}
export function billingInterval(frequency: RecurringFrequency, intervalCount: number) {
  const months = frequency === 'yearly' ? 12 : frequency === 'quarterly' ? 3 : 1;
  const weeks = frequency === 'weekly' ? 1 : frequency === 'biweekly' ? 2 : 0;
  const count = intervalCount * (weeks || months);
  return count + ' ' + (weeks ? 'week' : 'month') + (count > 1 ? 's' : '');
}

function terms(price: PlanPrice) {
  return (
    formatMoney(price.amountMinor, price.currency) +
    ' ' +
    price.currency +
    ' · ' +
    (price.renewal === 'single_term' ? 'One term of ' : 'Every ') +
    billingInterval(price.frequency, price.intervalCount) +
    ' · ' +
    (price.trialDays ? price.trialDays + ' trial days' : 'No trial')
  );
}

function PriceEditor({ price, currency, close }: { price?: PlanPrice; currency: string; close: (name?: string) => void }) {
  const client = useQueryClient();
  const [code, setCode] = useState(price?.currency ?? currency);
  const [error, setError] = useState('');
  const save = useMutation({
    mutationFn: (body: unknown) => post<{ price: PlanPrice }>('plans', body),
    onSuccess: async result => {
      await client.invalidateQueries({ queryKey: priceKey });
      close(result.price.name);
    },
    onError: err => {
      setError(err.message);
      void client.invalidateQueries({ queryKey: priceKey });
    },
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const amountMinor = statementMinor(String(data.get('amount')).trim(), code);
    if (!amountMinor || amountMinor < 0) {
      setError('Enter a positive price with up to ' + getCurrencyDecimals(code) + ' decimal places.');
      return;
    }
    setError('');
    save.mutate({
      name: data.get('name'),
      previousPriceId: price?.id,
      currency: code,
      amountMinor,
      frequency: data.get('frequency'),
      intervalCount: Number(data.get('intervalCount')),
      trialDays: Number(data.get('trialDays')),
      renewal: data.get('renewal'),
    });
  }
  return (
    <form onSubmit={submit}>
      <div className="subscription-fields">
        <label>
          Plan name
          <input className="input" name="name" required maxLength={120} readOnly={!!price} defaultValue={price?.name} />
        </label>
        <label>
          Price per term
          <input className="input" name="amount" inputMode="decimal" required placeholder="0" />
        </label>
        <label>
          Currency
          <select className="input" value={code} onChange={e => setCode(e.target.value)}>
            {Object.keys(CURRENCY_META).map(c => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
        <label>
          Billing interval
          <select className="input" name="frequency" defaultValue={price?.frequency ?? 'monthly'}>
            {RECURRING_FREQUENCIES.map(f => (
              <option key={f}>{f}</option>
            ))}
          </select>
        </label>
        <label>
          Intervals per term
          <input className="input" type="number" required name="intervalCount" min={1} max={24} defaultValue={price?.intervalCount ?? 1} />
        </label>
        <label>
          Trial days
          <input className="input" type="number" required name="trialDays" min={0} max={365} defaultValue={price?.trialDays ?? 0} />
        </label>
        <label>
          Renewal
          <select className="input" name="renewal" defaultValue={price?.renewal ?? 'automatic'}>
            <option value="automatic">Repeat by invoice</option>
            <option value="single_term">One term only</option>
          </select>
        </label>
      </div>
      {price && <p>Existing subscriptions keep their original prices and terms.</p>}
      {error && <p role="alert">{error}</p>}
      <div className="record-labels">
        <button className="btn btn-primary" disabled={save.isPending}>
          {price ? 'Publish new version' : 'Publish plan'}
        </button>
        <button type="button" className="btn btn-secondary" disabled={save.isPending} onClick={() => close()}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function Activation({ price, close }: { price: PlanPrice; close: () => void }) {
  const { can } = useAuth();
  const client = useQueryClient();
  const { toast } = useToast();
  const [customerId, setCustomer] = useState('');
  const [contractId, setContract] = useState('');
  const [startDate, setStart] = useState(new Date().toISOString().slice(0, 10));
  const customers = useCustomers();
  const contracts = useQuery({
    queryKey: ['contracts', customerId, 'subscription'],
    queryFn: () => apiFetch<{ contracts: ContractDto[] }>('/api/v1/contracts?customerId=' + customerId),
    enabled: !!customerId && can('contracts:read'),
  });
  const preview = useMutation({ mutationFn: (input: SubscriptionInput) => post<SubscriptionPreview>('subscriptions/preview', input) });
  const activate = useMutation({
    mutationFn: (input: SubscriptionInput) =>
      post('subscriptions/activate', { ...input, previewToken: preview.data?.previewToken, confirmConversion: input.contractId ? true : undefined }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['billing', 'recurring'] });
      toast('Subscription activated. See the recurring schedule below.');
      close();
    },
    onError: () => {
      preview.reset();
      void client.invalidateQueries({ queryKey: priceKey });
    },
  });
  const quote = preview.data;
  const busy = preview.isPending || activate.isPending;
  const input = { customerId, priceId: price.id, startDate, contractId: contractId || undefined };
  return (
    <form
      onSubmit={e => {
        e.preventDefault();
        if (busy) return;
        activate.reset();
        if (quote) activate.mutate(input);
        else preview.mutate(input);
      }}
    >
      <div className="subscription-fields">
        <div>
          Customer
          {customers.isError ? (
            <button type="button" className="btn btn-secondary" onClick={() => void customers.refetch()}>
              Retry customers
            </button>
          ) : (
            <CustomerSelect
              value={customerId}
              disabled={busy || customers.isPending}
              onChange={id => {
                setCustomer(id);
                setContract('');
                preview.reset();
              }}
            />
          )}
        </div>
        <label>
          Start date
          <input
            className="input"
            type="date"
            required
            disabled={busy}
            value={startDate}
            onChange={e => {
              setStart(e.target.value);
              preview.reset();
            }}
          />
        </label>
        {can('contracts:read') && (
          <label>
            Contract (optional)
            <select
              className="input"
              disabled={!customerId || busy || contracts.isLoading}
              value={contractId}
              onChange={e => {
                setContract(e.target.value);
                preview.reset();
              }}
            >
              <option value="">New subscription</option>
              {contracts.data?.contracts
                .filter(c => ['signed', 'active', 'expiring_soon'].includes(c.status))
                .map(c => (
                  <option key={c.id} value={c.id}>
                    {c.contractNumber} · {c.title}
                  </option>
                ))}
            </select>
          </label>
        )}
      </div>
      {contracts.isError && (
        <button className="btn btn-secondary" type="button" onClick={() => void contracts.refetch()}>
          Retry contracts
        </button>
      )}
      {quote && (
        <div className="subscription-quote" role="status">
          <strong>
            {quote.customerName} · {quote.price.name} v{quote.price.version}
          </strong>
          <div>{terms(quote.price)}</div>
          <div>
            First invoice {quote.firstBillDate} · Due {quote.dueDate}
          </div>
          <div>
            {quote.nextBillDate ? 'Next renewal ' + quote.nextBillDate : 'No further renewals'}
            {quote.endDate ? ' · Contract ends ' + quote.endDate : ''}
          </div>
          <div>Existing schedules continue separately. Check for overlapping billing before activation.</div>
          <div>Invoices are saved as drafts. No automatic payments or delivery.</div>
          {quote.contractNumber && (
            <label>
              <input type="checkbox" required disabled={busy} /> Convert {quote.contractNumber} to a billing schedule. The signed document stays unchanged.
            </label>
          )}
        </div>
      )}
      {(preview.error || activate.error) && <p role="alert">{(preview.error ?? activate.error)?.message}</p>}
      <div className="record-labels">
        <button className="btn btn-primary" disabled={busy || !customerId}>
          {quote ? 'Activate subscription' : 'Preview subscription'}
        </button>
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={close}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function Subscriptions({ currency }: { currency: string }) {
  const { can } = useAuth();
  const prices = useQuery({ queryKey: priceKey, queryFn: () => apiFetch<{ prices: PlanPrice[] }>('/api/v1/billing/plans') });
  const [name, setName] = useState('');
  const [editor, setEditor] = useState<'new' | 'activate' | PlanPrice | null>(null);
  const versions = prices.data?.prices ?? [];
  const names = [...new Set(versions.map(p => p.name))].sort();
  const history = versions.filter(p => p.name === (name || names[0])).sort((a, b) => b.version - a.version);
  const price = history[0];
  const write = can('invoices:write');
  return (
    <section className="panel subscription-panel" aria-label="Subscription plans">
      <div className="panel-h">
        <h2>Subscription plans</h2>
        {write && !editor && (
          <button className="btn btn-secondary btn-sm" onClick={() => setEditor('new')}>
            New plan
          </button>
        )}
      </div>
      <div className="panel-b">
        {prices.isPending ? (
          <span role="status">Loading plans…</span>
        ) : prices.isError ? (
          <button className="btn btn-secondary" onClick={() => void prices.refetch()}>
            Retry loading plans
          </button>
        ) : editor && editor !== 'activate' ? (
          <PriceEditor
            price={editor === 'new' ? undefined : editor}
            currency={currency}
            close={saved => {
              if (saved) setName(saved);
              setEditor(null);
            }}
          />
        ) : !price ? (
          <div className="muted">{write ? 'Publish a plan to start invoice-based subscriptions.' : 'No plans published.'}</div>
        ) : (
          <>
            <div className="record-labels">
              <select
                className="input"
                aria-label="Plan"
                style={{ width: 'auto', maxWidth: '100%' }}
                value={price.name}
                disabled={!!editor}
                onChange={e => setName(e.target.value)}
              >
                {names.map(n => (
                  <option key={n}>{n}</option>
                ))}
              </select>
              <span>
                v{price.version} · {terms(price)}
              </span>
              {write && !editor && (
                <>
                  <button className="btn btn-secondary btn-sm" onClick={() => setEditor(price)}>
                    New price version
                  </button>
                  {can('customers:read') ? (
                    <button className="btn btn-primary btn-sm" onClick={() => setEditor('activate')}>
                      New subscription
                    </button>
                  ) : (
                    <span>Customer access required to subscribe.</span>
                  )}
                </>
              )}
            </div>
            {history.length > 1 && (
              <details>
                <summary>Previous prices</summary>
                {history.slice(1).map(p => (
                  <div key={p.id}>
                    v{p.version} · {terms(p)}
                  </div>
                ))}
              </details>
            )}
            {editor === 'activate' && <Activation key={price.id} price={price} close={() => setEditor(null)} />}
          </>
        )}
      </div>
    </section>
  );
}

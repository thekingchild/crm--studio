import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AccountingAccountDto, OfflinePaymentMethodDto, PaymentBank, PaymentMapping, PaymentRoutes } from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';
import { useToast } from '../../components/ui.js';

const path = '/api/v1/accounting/payment-mapping';
type Config = Pick<PaymentMapping, 'revision' | 'routes' | 'reason' | 'updatedAt'>;
type Chart = { accounts: AccountingAccountDto[]; currency: string };
export function usePaymentBanks() {
  return useQuery({
    queryKey: ['accounting', 'payment-banks'],
    queryFn: () => apiFetch<{ banks: PaymentBank[]; defaultId: string }>('/api/v1/accounting/payment-banks'),
  });
}
export function BankField({ value, onChange }: { value?: string; onChange?: (value: string) => void }) {
  const banks = usePaymentBanks();
  const selected = banks.data?.banks.find(a => a.id === banks.data.defaultId);
  return (
    <label className="field">
      <span className="label">Payment bank</span>
      <select className="input" name="bankAccountId" aria-label="Payment bank" value={value} onChange={e => onChange?.(e.target.value)}>
        <option value="">Default{selected ? ' · ' + selected.number + ' ' + selected.name : ''}</option>
        {banks.data?.banks.map(a => (
          <option value={a.id} key={a.id}>
            {a.number} · {a.name}
          </option>
        ))}
      </select>
      {banks.error && <small role="alert">{banks.error.message}</small>}
    </label>
  );
}
export function PaymentMappingPanel({ methods, canSave }: { methods: OfflinePaymentMethodDto[]; canSave: boolean }) {
  const config = useQuery({ queryKey: ['accounting', 'payment-mapping'], queryFn: () => apiFetch<Config>(path) });
  const chart = useQuery({ queryKey: ['accounting', 'payment-accounts'], queryFn: () => apiFetch<Chart>('/api/v1/accounting/accounts') });
  if (config.error || chart.error) return <p role="alert">{(config.error ?? chart.error)?.message}</p>;
  if (!config.data || !chart.data) return <p>Loading payment accounts…</p>;
  return <MappingEditor key={config.data.revision} config={config.data} methods={methods} chart={chart.data} canSave={canSave} />;
}
function MappingEditor({ config, methods, chart, canSave }: { config: Config; methods: OfflinePaymentMethodDto[]; chart: Chart; canSave: boolean }) {
  const [routes, setRoutes] = useState<PaymentRoutes>(config.routes);
  const [reason, setReason] = useState('');
  const [review, setReview] = useState(false);
  const client = useQueryClient();
  const { toast } = useToast();
  const channels = methods.filter(m => m.methodType !== 'cash' && (m.isActive || config.routes.offline[m.id]));
  const offline = Object.fromEntries(channels.filter(m => routes.offline[m.id]).map(m => [m.id, routes.offline[m.id]!]));
  const save = useMutation({
    mutationFn: () =>
      apiFetch<PaymentMapping>(path, { method: 'PUT', body: JSON.stringify({ revision: config.revision, reason, routes: { ...routes, offline } }) }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['accounting'] });
      toast('Payment mappings saved');
    },
  });
  const name = (id: string) => {
    const a = chart.accounts.find(a => a.id === id);
    return a ? a.number + ' · ' + a.name : 'Select a posting account';
  };
  function field(label: string, value: string, role: 'bank' | 'clearing' | 'fee', set: (v: string) => void, inherit = false, inactive = false) {
    const eligible = chart.accounts.filter(
      a =>
        (!inactive || a.id === value) &&
        !a.isGroup &&
        !a.archived &&
        (!a.currency || a.currency === chart.currency) &&
        a.accountClass === (role === 'fee' ? 'expense' : 'asset') &&
        (!a.channelRole || a.channelRole === role) &&
        (!a.systemKey || a.systemKey === role),
    );
    return (
      <label className="field" style={{ minWidth: 0 }}>
        <span className="label">{label}</span>
        {review ? (
          <strong>{name(value || routes.bankId)}</strong>
        ) : (
          <select
            className="input"
            aria-label={label}
            disabled={!canSave || save.isPending}
            value={value}
            onChange={e => set(e.target.value)}
            style={{ width: '100%', maxWidth: '100%' }}
          >
            {inherit && <option value="">Default · {name(routes.bankId)}</option>}
            {eligible.map(a => (
              <option value={a.id} key={a.id}>
                {name(a.id)}
              </option>
            ))}
          </select>
        )}
      </label>
    );
  }
  const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(230px,100%),1fr))', gap: 12 };
  return (
    <div className="col" style={{ gap: 14 }}>
      <section className="panel col" style={{ padding: 16, gap: 12 }}>
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <h2>{review ? 'Review payment mappings' : 'Payment account mapping'}</h2>
          <span className="badge">
            {chart.currency} · Revision {config.revision}
          </span>
        </div>
        <p className="muted">
          Create separate posting accounts in Accounting → Chart of Accounts. Choose the ledger bank for each payment channel. Cash uses the Cash account.
        </p>
        <div style={grid}>
          {field('Default bank', routes.bankId, 'bank', bankId => setRoutes({ ...routes, bankId }))}
          {channels.map(m => (
            <div key={m.id}>
              {field(
                m.name + ' · ' + m.currency + (m.isActive ? '' : ' · inactive'),
                routes.offline[m.id] ?? '',
                'bank',
                id => setRoutes({ ...routes, offline: { ...routes.offline, [m.id]: id } }),
                true,
                !m.isActive,
              )}
            </div>
          ))}
        </div>
        {config.reason && <small className="muted">Last change · {config.reason}</small>}
      </section>
      {(['paystack', 'flutterwave'] as const).map(provider => {
        const gateway = routes[provider],
          title = provider === 'paystack' ? 'Paystack' : 'Flutterwave';
        const change = (patch: Partial<typeof gateway>) => setRoutes({ ...routes, [provider]: { ...gateway, ...patch } });
        return (
          <section className="panel col" key={provider} style={{ padding: 16, gap: 12 }}>
            <strong>{title}</strong>
            <div style={grid}>
              {field(title + ' clearing', gateway.clearingId, 'clearing', clearingId => change({ clearingId }))}
              {field(title + ' settlement bank', gateway.bankId, 'bank', bankId => change({ bankId }))}
              {field(title + ' processing fees', gateway.feeId, 'fee', feeId => change({ feeId }))}
            </div>
          </section>
        );
      })}
      <section className="panel col" style={{ padding: 16, gap: 10 }}>
        <p>
          Changes affect new captures only. Existing receipts, pending postings and refunds keep their original accounts. Review bank transfers separately under
          Accounting → Settlements.
        </p>
        {canSave ? (
          <>
            <label className="field">
              <span className="label">Reason for change</span>
              <input className="input" value={reason} maxLength={300} disabled={review} onChange={e => setReason(e.target.value)} />
            </label>
            <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
              {review ? (
                <>
                  <button className="btn btn-primary" disabled={save.isPending} onClick={() => save.mutate()}>
                    Save mappings
                  </button>
                  <button className="btn btn-secondary" disabled={save.isPending} onClick={() => setReview(false)}>
                    Back to edit
                  </button>
                </>
              ) : (
                <button className="btn btn-primary" disabled={!reason.trim()} onClick={() => setReview(true)}>
                  Review mappings
                </button>
              )}
            </div>
          </>
        ) : (
          <p>Managing mappings requires workspace and accounting account management access.</p>
        )}
        {save.error && <p role="alert">{save.error.message}</p>}
      </section>
    </div>
  );
}

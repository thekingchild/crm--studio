import { PaymentMappingPanel } from './PaymentMapping.js';
import { Building2, Check, Copy, CreditCard, Landmark, Lock, MessageCircle, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  CURRENCY_META,
  DEFAULT_GATEWAY_CURRENCIES,
  OFFLINE_METHOD_TYPES,
  type OfflinePaymentMethodDto,
  type OfflineMethodType,
  type PaymentGatewayConfigDto,
  type PaymentMode,
  type PaymentProvider,
} from '@crm-studio/shared';
import { useToast } from '../../components/ui.js';
import { useAuth } from '../auth/AuthContext.js';
import { NotificationSettingsSection } from '../notifications/NotificationSettingsSection.js';
import { useOfflinePaymentMethods, usePaymentGateways, usePaymentMutations } from './usePayments.js';

interface GatewayFormState {
  enabled: boolean;
  mode: PaymentMode;
  displayName: string;
  publicKey: string;
  secretKey: string;
  webhookSecret: string;
  encryptionKey: string;
  supportedCurrencies: string[];
  isDefault: boolean;
}

const OFFLINE_TYPE_LABELS: Record<OfflineMethodType, string> = {
  bank_transfer: 'Bank Transfer',
  cash: 'Cash',
  cheque: 'Cheque',
  mobile_money: 'Mobile Money',
};

function GatewayConfigCard({
  config,
  canManage,
  onSave,
  saving,
}: {
  config: PaymentGatewayConfigDto;
  canManage: boolean;
  onSave: (provider: PaymentProvider, body: Record<string, unknown>) => void;
  saving: boolean;
}) {
  const { toast } = useToast();
  const [form, setForm] = useState<GatewayFormState>({
    enabled: config.enabled,
    mode: config.mode,
    displayName: config.displayName,
    publicKey: config.publicKey,
    secretKey: '',
    webhookSecret: '',
    encryptionKey: '',
    supportedCurrencies: config.supportedCurrencies,
    isDefault: config.isDefault,
  });

  useEffect(() => {
    setForm({
      enabled: config.enabled,
      mode: config.mode,
      displayName: config.displayName,
      publicKey: config.publicKey,
      secretKey: '',
      webhookSecret: '',
      encryptionKey: '',
      supportedCurrencies: config.supportedCurrencies,
      isDefault: config.isDefault,
    });
  }, [config.updatedAt, config.provider]);

  const allProviderCurrencies = DEFAULT_GATEWAY_CURRENCIES[config.provider];

  function toggleCurrency(code: string) {
    setForm(prev => ({
      ...prev,
      supportedCurrencies: prev.supportedCurrencies.includes(code) ? prev.supportedCurrencies.filter(c => c !== code) : [...prev.supportedCurrencies, code],
    }));
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const payload: Record<string, unknown> = {
      enabled: form.enabled,
      mode: form.mode,
      displayName: form.displayName.trim() || config.displayName,
      publicKey: form.publicKey.trim(),
      supportedCurrencies: form.supportedCurrencies.length ? form.supportedCurrencies : allProviderCurrencies,
      isDefault: form.isDefault,
    };
    if (form.secretKey.trim()) payload.secretKey = form.secretKey.trim();
    if (form.webhookSecret.trim()) payload.webhookSecret = form.webhookSecret.trim();
    if (form.encryptionKey.trim()) payload.encryptionKey = form.encryptionKey.trim();
    onSave(config.provider, payload);
  }

  return (
    <form onSubmit={handleSubmit} className="panel" style={{ padding: 16 }}>
      <div className="row" style={{ gap: 10, marginBottom: 12 }}>
        <CreditCard size={17} />
        <div className="col grow">
          <div className="row" style={{ gap: 8 }}>
            <strong>{config.displayName}</strong>
            <span className={`badge ${config.requiresOwnerConfirmation ? 'amber' : config.enabled ? 'green' : ''}`}>
              {config.requiresOwnerConfirmation ? 'Owner review required' : config.enabled ? 'Enabled' : 'Disabled'}
            </span>
            <span className={`badge ${config.mode === 'live' ? 'amber' : ''}`}>{config.mode.toUpperCase()}</span>
          </div>
          <span className="faint" style={{ fontSize: 12 }}>
            {config.provider === 'paystack'
              ? 'Paystack Inline/Standard Checkout · HMAC-SHA512 Webhooks · NGN/GHS/ZAR/KES/USD'
              : 'Flutterwave Standard Checkout · verif-hash Webhooks · Multi-currency Africa & Global'}
          </span>
        </div>
        <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
          <input type="checkbox" checked={form.enabled} onChange={e => setForm(p => ({ ...p, enabled: e.target.checked }))} disabled={!canManage} />
          Active
        </label>
      </div>

      {config.requiresOwnerConfirmation && <p>Enter the secret key and any webhook secret from the provider dashboard, then save as the workspace owner.</p>}

      <div className="grid2" style={{ gap: 10 }}>
        <div className="field">
          <label className="label">Environment Mode</label>
          <select className="input" value={form.mode} onChange={e => setForm(p => ({ ...p, mode: e.target.value as PaymentMode }))} disabled={!canManage}>
            <option value="test">Test / Sandbox</option>
            <option value="live">Live Production</option>
          </select>
        </div>
        <div className="field">
          <label className="label">Checkout Display Label</label>
          <input className="input" value={form.displayName} onChange={e => setForm(p => ({ ...p, displayName: e.target.value }))} disabled={!canManage} />
        </div>
        <div className="field">
          <label className="label">Public Key</label>
          <input
            className="input"
            placeholder={config.provider === 'paystack' ? 'pk_test_...' : 'FLWPUBK_TEST-...'}
            value={form.publicKey}
            onChange={e => setForm(p => ({ ...p, publicKey: e.target.value }))}
            disabled={!canManage}
          />
        </div>
        <div className="field">
          <label className="label">
            Secret Key{' '}
            {config.hasSecretKey && (
              <span className="faint" style={{ fontWeight: 400 }}>
                (Saved: <code>{config.secretKeyMasked}</code>)
              </span>
            )}
          </label>
          <input
            type="password"
            className="input"
            placeholder={config.hasSecretKey ? 'Leave blank to keep encrypted key' : config.provider === 'paystack' ? 'sk_test_...' : 'FLWSECK_TEST-...'}
            value={form.secretKey}
            onChange={e => setForm(p => ({ ...p, secretKey: e.target.value }))}
            disabled={!canManage}
          />
        </div>
        <div className="field">
          <label className="label">
            {config.provider === 'paystack' ? 'Webhook Secret (optional — defaults to Secret Key)' : 'Webhook Secret Hash (verif-hash)'}{' '}
            {config.hasWebhookSecret && (
              <span className="faint" style={{ fontWeight: 400 }}>
                (Saved: <code>{config.webhookSecretMasked}</code>)
              </span>
            )}
          </label>
          <input
            type="password"
            className="input"
            placeholder={config.hasWebhookSecret ? 'Leave blank to keep saved secret' : 'Enter webhook secret'}
            value={form.webhookSecret}
            onChange={e => setForm(p => ({ ...p, webhookSecret: e.target.value }))}
            disabled={!canManage}
          />
        </div>
        {config.provider === 'flutterwave' && (
          <div className="field">
            <label className="label">
              Encryption Key (optional){' '}
              {config.hasEncryptionKey && (
                <span className="faint" style={{ fontWeight: 400 }}>
                  (Encrypted & saved)
                </span>
              )}
            </label>
            <input
              type="password"
              className="input"
              placeholder="FLWSECK_TEST..."
              value={form.encryptionKey}
              onChange={e => setForm(p => ({ ...p, encryptionKey: e.target.value }))}
              disabled={!canManage}
            />
          </div>
        )}
      </div>

      <div className="field" style={{ marginTop: 10 }}>
        <label className="label">Supported Currencies</label>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {allProviderCurrencies.map(code => {
            const on = form.supportedCurrencies.includes(code);
            return (
              <button
                key={code}
                type="button"
                className={`btn btn-sm ${on ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => canManage && toggleCurrency(code)}
                disabled={!canManage}
              >
                {on && <Check size={12} />} {code}
              </button>
            );
          })}
        </div>
      </div>

      <div className="row" style={{ gap: 8, marginTop: 12, padding: '8px 10px', borderRadius: 6, background: 'var(--surface-2)', fontSize: 12 }}>
        <Lock size={13} className="muted" />
        <span className="muted">Webhook URL:</span>
        <code className="trunc grow">{config.webhookUrl}</code>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => {
            void navigator.clipboard.writeText(config.webhookUrl);
            toast('Webhook URL copied');
          }}
        >
          <Copy size={12} /> Copy
        </button>
      </div>

      <div className="row" style={{ marginTop: 12, gap: 10 }}>
        <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
          <input type="checkbox" checked={form.isDefault} onChange={e => setForm(p => ({ ...p, isDefault: e.target.checked }))} disabled={!canManage} />
          Preferred online gateway
        </label>
        <span className="sp" />
        {canManage && (
          <button type="submit" className="btn btn-primary btn-sm" disabled={saving}>
            <ShieldCheck size={13} /> Save {config.displayName} (AES-256-GCM)
          </button>
        )}
      </div>
    </form>
  );
}

export function PaymentSettingsSection() {
  const { can, session } = useAuth();
  const canManage = can('workspace:manage');
  const gatewaysQuery = usePaymentGateways();
  const offlineQuery = useOfflinePaymentMethods();
  const mut = usePaymentMutations();

  const [subTab, setSubTab] = useState<'gateways' | 'offline' | 'notifications' | 'mapping'>('gateways');

  // Offline method form state
  const [name, setName] = useState('');
  const [methodType, setMethodType] = useState<OfflineMethodType>('bank_transfer');
  const [currency, setCurrency] = useState('NGN');
  const [bankName, setBankName] = useState('');
  const [accountName, setAccountName] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [routingCode, setRoutingCode] = useState('');
  const [instructions, setInstructions] = useState('');
  const [isDefault, setIsDefault] = useState(false);

  const gateways = gatewaysQuery.data?.gateways ?? [];
  const offlineMethods = offlineQuery.data?.methods ?? [];

  const [editing, setEditing] = useState<OfflinePaymentMethodDto>();
  const labelInput = useRef<HTMLInputElement>(null);
  const saving = mut.createOfflineMethod.isPending || mut.updateOfflineMethod.isPending;
  function loadAccount(method?: OfflinePaymentMethodDto) {
    setEditing(method);
    setName(method?.name ?? '');
    setMethodType(method?.methodType ?? 'bank_transfer');
    setCurrency(method?.currency ?? 'NGN');
    setBankName(method?.bankName ?? '');
    setAccountName(method?.accountName ?? '');
    setAccountNumber(method?.accountNumber ?? '');
    setRoutingCode(method?.routingCode ?? '');
    setInstructions(method?.instructions ?? '');
    setIsDefault(method?.isDefault ?? false);
    if (method) {
      labelInput.current?.scrollIntoView({ block: 'center' });
      labelInput.current?.focus({ preventScroll: true });
    }
  }
  function saveAccount(e: FormEvent) {
    e.preventDefault();
    if (!name.trim() || saving) return;
    const body = {
      name: name.trim(),
      methodType,
      currency,
      bankName: bankName.trim(),
      accountName: accountName.trim(),
      accountNumber: accountNumber.trim(),
      routingCode: routingCode.trim(),
      instructions: instructions.trim(),
      isDefault,
    };
    const onSuccess = () => loadAccount();
    if (editing) {
      const changes = Object.fromEntries(Object.entries(body).filter(([key, value]) => editing[key as keyof typeof body] !== value));
      if (!Object.keys(changes).length) return loadAccount();
      if (currency !== editing.currency) changes.isDefault = isDefault;
      mut.updateOfflineMethod.mutate({ id: editing.id, body: changes }, { onSuccess });
    } else mut.createOfflineMethod.mutate({ ...body, isActive: true }, { onSuccess });
  }

  return (
    <div className="col" style={{ gap: 16 }}>
      <div>
        <h1>Payments & Integrations</h1>
        <p className="lead">
          Configure AES-256-GCM encrypted Paystack & Flutterwave credentials, currency-matched offline bank accounts, and notification channels.
        </p>
      </div>

      <div className="tabs">
        <button type="button" className={`tab ${subTab === 'gateways' ? 'on' : ''}`} onClick={() => setSubTab('gateways')}>
          <CreditCard size={14} /> Online Gateways ({gateways.filter(g => g.enabled && !g.requiresOwnerConfirmation).length}/2)
        </button>
        <button type="button" className={`tab ${subTab === 'offline' ? 'on' : ''}`} onClick={() => setSubTab('offline')}>
          <Landmark size={14} /> Offline Bank & Mobile Accounts ({offlineMethods.length})
        </button>
        {can('accounting:read') && (
          <button type="button" className={`tab ${subTab === 'mapping' ? 'on' : ''}`} onClick={() => setSubTab('mapping')}>
            <Landmark size={14} />
            Account mapping
          </button>
        )}
        <button type="button" className={`tab ${subTab === 'notifications' ? 'on' : ''}`} onClick={() => setSubTab('notifications')}>
          <MessageCircle size={14} /> WhatsApp & Email
        </button>
      </div>

      {subTab === 'mapping' &&
        (offlineQuery.isError ? (
          <p role="alert">{offlineQuery.error.message}</p>
        ) : offlineQuery.isPending ? (
          <p>Loading channels…</p>
        ) : (
          <PaymentMappingPanel methods={offlineMethods} canSave={canManage && can('accounting:accounts')} />
        ))}
      {subTab === 'gateways' && (
        <div className="col" style={{ gap: 14 }}>
          {gateways.map(gw => (
            <GatewayConfigCard
              key={gw.provider}
              config={gw}
              canManage={canManage && session?.user.role.key === 'owner'}
              saving={mut.saveGateway.isPending}
              onSave={(provider, body) => mut.saveGateway.mutate({ provider, body })}
            />
          ))}
        </div>
      )}

      {subTab === 'offline' && (
        <div className="col" style={{ gap: 14 }}>
          {canManage && (
            <form onSubmit={saveAccount} className="panel" style={{ padding: 16 }}>
              <div className="row" style={{ gap: 8, marginBottom: 12 }}>
                <Building2 size={15} />
                <strong>{editing ? 'Edit ' + editing.name : 'Add Bank Account / Offline Payment Method'}</strong>
                {editing && !editing.isActive && <span className="badge">Inactive</span>}
              </div>
              <div className="grid2" style={{ gap: 10 }}>
                <div className="field">
                  <label htmlFor="offline-name" className="label">
                    Label
                  </label>
                  <input
                    className="input"
                    ref={labelInput}
                    maxLength={120}
                    placeholder="e.g. GTBank NGN Corporate or Mercury USD Wire"
                    id="offline-name"
                    value={name}
                    onChange={e => setName(e.target.value)}
                    required
                  />
                </div>
                <div className="field">
                  <label htmlFor="offline-methodType" className="label">
                    Method Type
                  </label>
                  <select className="input" id="offline-methodType" value={methodType} onChange={e => setMethodType(e.target.value as OfflineMethodType)}>
                    {OFFLINE_METHOD_TYPES.map(t => (
                      <option key={t} value={t}>
                        {OFFLINE_TYPE_LABELS[t]}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="offline-currency" className="label">
                    Currency
                  </label>
                  <select className="input" id="offline-currency" value={currency} onChange={e => setCurrency(e.target.value)}>
                    {Object.entries(CURRENCY_META).map(([code, m]) => (
                      <option key={code} value={code}>
                        {code} ({m.symbol}) — {m.name}
                      </option>
                    ))}
                    <option value="ALL">ALL — Show on all currencies</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="offline-bankName" className="label">
                    Bank / Provider Name
                  </label>
                  <input
                    className="input"
                    placeholder="Guaranty Trust Bank / M-Pesa"
                    maxLength={120}
                    id="offline-bankName"
                    value={bankName}
                    onChange={e => setBankName(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="offline-accountName" className="label">
                    Account Name
                  </label>
                  <input
                    className="input"
                    placeholder="CRM Studio Technologies Ltd"
                    maxLength={160}
                    id="offline-accountName"
                    value={accountName}
                    onChange={e => setAccountName(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="offline-accountNumber" className="label">
                    Account / Paybill / Wallet Number
                  </label>
                  <input
                    className="input"
                    placeholder="0123456789"
                    maxLength={80}
                    id="offline-accountNumber"
                    value={accountNumber}
                    onChange={e => setAccountNumber(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="offline-routingCode" className="label">
                    SWIFT / IBAN / Sort / Routing Code (optional)
                  </label>
                  <input
                    className="input"
                    placeholder="GTBINGLA / 021000021"
                    maxLength={80}
                    id="offline-routingCode"
                    value={routingCode}
                    onChange={e => setRoutingCode(e.target.value)}
                  />
                </div>
                <div className="field" style={{ display: 'flex', alignItems: 'flex-end' }}>
                  <label className="row" style={{ gap: 6, fontSize: 12.5, paddingBottom: 8 }}>
                    <input type="checkbox" checked={isDefault} onChange={e => setIsDefault(e.target.checked)} />
                    Default for this currency
                  </label>
                </div>
              </div>
              <div className="field" style={{ marginTop: 10 }}>
                <label htmlFor="offline-instructions" className="label">
                  Client Instructions (shown on Public Invoice URLs & PDFs)
                </label>
                <textarea
                  className="input"
                  rows={2}
                  placeholder="Include your Invoice Number as transfer narration and upload your transfer receipt on the invoice link."
                  maxLength={2000}
                  id="offline-instructions"
                  value={instructions}
                  onChange={e => setInstructions(e.target.value)}
                />
              </div>
              {editing && (
                <p className="muted">Updated instructions appear on shared invoices and newly generated PDFs. Existing ledger entries stay unchanged.</p>
              )}
              <div className="row" style={{ marginTop: 10, gap: 8 }}>
                <button type="submit" className="btn btn-primary btn-sm" disabled={saving}>
                  {editing ? (
                    <>
                      <Check size={13} /> Save changes
                    </>
                  ) : (
                    <>
                      <Plus size={13} /> Add Payment Account
                    </>
                  )}
                </button>
                {editing && (
                  <button className="btn btn-secondary btn-sm" type="button" disabled={saving} onClick={() => loadAccount()}>
                    Cancel
                  </button>
                )}
              </div>
            </form>
          )}

          <section className="panel">
            {offlineMethods.length === 0 ? (
              <div style={{ padding: 20 }} className="muted">
                No offline payment accounts configured yet. Add bank transfer, cash, cheque, or mobile money instructions above.
              </div>
            ) : (
              offlineMethods.map(m => (
                <div key={m.id} className="mini" style={{ padding: '12px 14px', alignItems: 'flex-start' }}>
                  <div className="col grow" style={{ gap: 3 }}>
                    <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                      <strong>{m.name}</strong>
                      <span className="badge">{m.currency}</span>
                      <span className="badge">{OFFLINE_TYPE_LABELS[m.methodType]}</span>
                      {m.isDefault && <span className="badge green">Default</span>}
                      {!m.isActive && <span className="badge red">Inactive</span>}
                    </div>
                    <div className="faint" style={{ fontSize: 12 }}>
                      {[
                        m.bankName ? `Bank: ${m.bankName}` : '',
                        m.accountName ? `Name: ${m.accountName}` : '',
                        m.accountNumber ? `No: ${m.accountNumber}` : '',
                        m.routingCode ? `Code: ${m.routingCode}` : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                    {m.instructions && (
                      <div className="muted" style={{ fontSize: 12, whiteSpace: 'pre-line' }}>
                        {m.instructions}
                      </div>
                    )}
                  </div>
                  {canManage && (
                    <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={saving || !!editing || mut.deleteOfflineMethod.isPending}
                        onClick={() => loadAccount(m)}
                        aria-label={'Edit ' + m.name}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        disabled={saving || !!editing}
                        className="btn btn-secondary btn-sm"
                        onClick={() => mut.updateOfflineMethod.mutate({ id: m.id, body: { isActive: !m.isActive } })}
                      >
                        {m.isActive ? 'Disable' : 'Enable'}
                      </button>
                      <button
                        type="button"
                        className="ibtn ibtn-xs"
                        disabled={saving || !!editing || mut.deleteOfflineMethod.isPending}
                        onClick={() => {
                          if (confirm('Delete ' + m.name + ' from offline payment methods?')) mut.deleteOfflineMethod.mutate(m.id);
                        }}
                        aria-label="Delete account"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
          </section>
        </div>
      )}

      {subTab === 'notifications' && <NotificationSettingsSection />}
    </div>
  );
}

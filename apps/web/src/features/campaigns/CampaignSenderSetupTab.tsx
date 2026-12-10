import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, CheckCircle2, Mail, Plus, Send, Trash2, XCircle } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { EMAIL_PROVIDERS, type CampaignSenderProfileDto, type CampaignTransportMode, type EmailProviderType } from '@crm-studio/shared';
import { EmptyState, useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';

const PROVIDER_LABELS: Record<EmailProviderType, string> = {
  smtp: 'Custom SMTP',
  resend: 'Resend',
  postmark: 'Postmark',
  ses: 'Amazon SES',
};

export function CampaignSenderSetupTab({ senders }: { senders: CampaignSenderProfileDto[] }) {
  const { can } = useAuth();
  const canManage = can('workspace:manage');
  const { toast } = useToast();
  const qc = useQueryClient();

  const [editingId, setEditingId] = useState<string | 'new' | null>(null);
  const [name, setName] = useState('Marketing & Newsletters');
  const [isDefault, setIsDefault] = useState(true);
  const [isActive, setIsActive] = useState(true);
  const [transportMode, setTransportMode] = useState<CampaignTransportMode>('dedicated');
  const [provider, setProvider] = useState<EmailProviderType>('smtp');
  const [fromName, setFromName] = useState('');
  const [fromEmail, setFromEmail] = useState('');
  const [replyTo, setReplyTo] = useState('');
  const [smtpHost, setSmtpHost] = useState('');
  const [smtpPort, setSmtpPort] = useState(587);
  const [smtpSecure, setSmtpSecure] = useState(false);
  const [smtpUser, setSmtpUser] = useState('');
  const [smtpPass, setSmtpPass] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [sesRegion, setSesRegion] = useState('us-east-1');
  const [sesAccessKeyId, setSesAccessKeyId] = useState('');
  const [sesSecretAccessKey, setSesSecretAccessKey] = useState('');
  const [dailyLimit, setDailyLimit] = useState(2000);
  const [hourlyLimit, setHourlyLimit] = useState(300);
  const [batchSize, setBatchSize] = useState(50);
  const [companyAddress, setCompanyAddress] = useState('');
  const [unsubscribeFooterText, setUnsubscribeFooterText] = useState('You are receiving this email because you are a valued contact.');
  const [trackOpensDefault, setTrackOpensDefault] = useState(true);
  const [trackClicksDefault, setTrackClicksDefault] = useState(true);

  const [testingSenderId, setTestingSenderId] = useState<string | null>(null);
  const [testEmail, setTestEmail] = useState('');

  function openNew() {
    setEditingId('new');
    setName('Newsletter Sender');
    setIsDefault(senders.length === 0);
    setIsActive(true);
    setTransportMode('dedicated');
    setProvider('smtp');
    setFromName('');
    setFromEmail('');
    setReplyTo('');
    setSmtpHost('');
    setSmtpPort(587);
    setSmtpSecure(false);
    setSmtpUser('');
    setSmtpPass('');
    setApiKey('');
    setSesRegion('us-east-1');
    setSesAccessKeyId('');
    setSesSecretAccessKey('');
    setDailyLimit(2000);
    setHourlyLimit(300);
    setBatchSize(50);
    setCompanyAddress('');
    setUnsubscribeFooterText('You are receiving this email because you are a valued contact.');
    setTrackOpensDefault(true);
    setTrackClicksDefault(true);
  }

  function openEdit(s: CampaignSenderProfileDto) {
    setEditingId(s.id);
    setName(s.name);
    setIsDefault(s.isDefault);
    setIsActive(s.isActive);
    setTransportMode(s.transportMode);
    setProvider(s.provider);
    setFromName(s.fromName);
    setFromEmail(s.fromEmail);
    setReplyTo(s.replyTo);
    setSmtpHost(s.smtpHost);
    setSmtpPort(s.smtpPort);
    setSmtpSecure(s.smtpSecure);
    setSmtpUser(s.smtpUser);
    setSmtpPass('');
    setApiKey('');
    setSesRegion(s.sesRegion);
    setSesAccessKeyId(s.sesAccessKeyId);
    setSesSecretAccessKey('');
    setDailyLimit(s.dailyLimit);
    setHourlyLimit(s.hourlyLimit);
    setBatchSize(s.batchSize);
    setCompanyAddress(s.companyAddress);
    setUnsubscribeFooterText(s.unsubscribeFooterText);
    setTrackOpensDefault(s.trackOpensDefault);
    setTrackClicksDefault(s.trackClicksDefault);
  }

  const saveMut = useMutation({
    mutationFn: async () => {
      const payload: Record<string, unknown> = {
        name: name.trim(),
        isDefault,
        isActive,
        transportMode,
        provider,
        fromName: fromName.trim(),
        fromEmail: fromEmail.trim(),
        replyTo: replyTo.trim(),
        smtpHost: smtpHost.trim(),
        smtpPort: Number(smtpPort) || 587,
        smtpSecure,
        smtpUser: smtpUser.trim(),
        sesRegion: sesRegion.trim() || 'us-east-1',
        sesAccessKeyId: sesAccessKeyId.trim(),
        dailyLimit: Number(dailyLimit) || 0,
        hourlyLimit: Number(hourlyLimit) || 0,
        batchSize: Math.max(1, Number(batchSize) || 50),
        companyAddress: companyAddress.trim(),
        unsubscribeFooterText: unsubscribeFooterText.trim(),
        trackOpensDefault,
        trackClicksDefault,
      };
      if (smtpPass.trim()) payload.smtpPass = smtpPass.trim();
      if (apiKey.trim()) payload.apiKey = apiKey.trim();
      if (sesSecretAccessKey.trim()) payload.sesSecretAccessKey = sesSecretAccessKey.trim();

      if (editingId === 'new') {
        return apiFetch('/api/v1/campaigns/senders', { method: 'POST', body: JSON.stringify(payload) });
      }
      return apiFetch(`/api/v1/campaigns/senders/${editingId}`, { method: 'PATCH', body: JSON.stringify(payload) });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['campaigns'] });
      toast(editingId === 'new' ? 'Campaign sender profile created' : 'Campaign sender profile updated');
      setEditingId(null);
    },
    onError: (err: Error) => toast(err.message),
  });

  const deleteMut = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/campaigns/senders/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['campaigns'] });
      toast('Sender profile removed');
    },
    onError: (err: Error) => toast(err.message),
  });

  const testMut = useMutation({
    mutationFn: ({ id, toEmail }: { id: string; toEmail: string }) =>
      apiFetch<{ ok: boolean; provider: string; error?: string }>(`/api/v1/campaigns/senders/${id}/test`, {
        method: 'POST',
        body: JSON.stringify({ toEmail }),
      }),
    onSuccess: res => {
      void qc.invalidateQueries({ queryKey: ['campaigns'] });
      if (res.ok) toast(`Test email sent via ${res.provider.toUpperCase()}`);
      else toast(`Test failed: ${res.error || 'Unknown error'}`);
      setTestingSenderId(null);
    },
    onError: (err: Error) => toast(err.message),
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    saveMut.mutate();
  }

  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="panel" style={{ padding: 16 }}>
        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <Mail size={16} />
          <div className="col grow">
            <strong>Dedicated Campaign Sending Profiles</strong>
            <span className="faint" style={{ fontSize: 12 }}>
              Keep marketing &amp; newsletter sender reputations isolated from transactional invoice/helpdesk mail, or reuse the workspace Email Engine with
              custom From/Reply-To identity and rate caps.
            </span>
          </div>
          {canManage && (
            <button type="button" className="btn btn-primary btn-sm" onClick={openNew}>
              <Plus size={13} /> New Sender Profile
            </button>
          )}
        </div>
      </div>

      {editingId && (
        <form onSubmit={handleSubmit} className="panel" style={{ padding: 16 }}>
          <div className="row" style={{ marginBottom: 12 }}>
            <strong>{editingId === 'new' ? 'New Campaign Sender Profile' : 'Edit Campaign Sender Profile'}</strong>
            <span className="sp" />
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditingId(null)}>
              Cancel
            </button>
          </div>

          <div className="grid3" style={{ gap: 10 }}>
            <div className="field">
              <label className="label">Profile Name *</label>
              <input className="input" required value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Product Updates" />
            </div>
            <div className="field">
              <label className="label">From Name *</label>
              <input className="input" required value={fromName} onChange={e => setFromName(e.target.value)} placeholder="e.g. Acme Studio" />
            </div>
            <div className="field">
              <label className="label">From Email *</label>
              <input
                type="email"
                className="input"
                required
                value={fromEmail}
                onChange={e => setFromEmail(e.target.value)}
                placeholder="updates@yourdomain.com"
              />
            </div>
          </div>

          <div className="grid3" style={{ gap: 10, marginTop: 10 }}>
            <div className="field">
              <label className="label">Reply-To Email</label>
              <input type="email" className="input" value={replyTo} onChange={e => setReplyTo(e.target.value)} placeholder="hello@yourdomain.com" />
            </div>
            <div className="field">
              <label className="label">Transport Mode</label>
              <select className="input" value={transportMode} onChange={e => setTransportMode(e.target.value as CampaignTransportMode)}>
                <option value="dedicated">Dedicated Provider Credentials</option>
                <option value="workspace_default">Workspace Email Engine (Shared)</option>
              </select>
            </div>
            {transportMode === 'dedicated' && (
              <div className="field">
                <label className="label">Email Provider</label>
                <select className="input" value={provider} onChange={e => setProvider(e.target.value as EmailProviderType)}>
                  {EMAIL_PROVIDERS.map(p => (
                    <option key={p} value={p}>
                      {PROVIDER_LABELS[p]}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {transportMode === 'dedicated' && provider === 'smtp' && (
            <div className="panel" style={{ padding: 12, background: 'var(--surface-2)', marginTop: 12 }}>
              <div className="grid4" style={{ gap: 10 }}>
                <div className="field">
                  <label className="label">SMTP Host *</label>
                  <input className="input" required value={smtpHost} onChange={e => setSmtpHost(e.target.value)} placeholder="smtp.postmarkapp.com" />
                </div>
                <div className="field">
                  <label className="label">SMTP Port</label>
                  <input type="number" className="input" value={smtpPort} onChange={e => setSmtpPort(Number(e.target.value) || 587)} />
                </div>
                <div className="field">
                  <label className="label">SMTP Username</label>
                  <input className="input" value={smtpUser} onChange={e => setSmtpUser(e.target.value)} />
                </div>
                <div className="field">
                  <label className="label">SMTP Password {editingId !== 'new' ? '(leave blank to keep)' : ''}</label>
                  <input type="password" className="input" value={smtpPass} onChange={e => setSmtpPass(e.target.value)} />
                </div>
              </div>
              <label className="row" style={{ gap: 6, marginTop: 8, fontSize: 12.5 }}>
                <input type="checkbox" checked={smtpSecure} onChange={e => setSmtpSecure(e.target.checked)} />
                Use implicit TLS (port 465)
              </label>
            </div>
          )}

          {transportMode === 'dedicated' && (provider === 'resend' || provider === 'postmark') && (
            <div className="field" style={{ marginTop: 12 }}>
              <label className="label">
                {PROVIDER_LABELS[provider]} API Key / Server Token {editingId !== 'new' ? '(leave blank to keep)' : ''}
              </label>
              <input type="password" className="input" value={apiKey} onChange={e => setApiKey(e.target.value)} placeholder="Enter encrypted API secret…" />
            </div>
          )}

          {transportMode === 'dedicated' && provider === 'ses' && (
            <div className="grid3" style={{ gap: 10, marginTop: 12 }}>
              <div className="field">
                <label className="label">SES Region</label>
                <input className="input" value={sesRegion} onChange={e => setSesRegion(e.target.value)} placeholder="us-east-1" />
              </div>
              <div className="field">
                <label className="label">SES Access Key ID</label>
                <input className="input" value={sesAccessKeyId} onChange={e => setSesAccessKeyId(e.target.value)} />
              </div>
              <div className="field">
                <label className="label">SES Secret Key {editingId !== 'new' ? '(blank to keep)' : ''}</label>
                <input type="password" className="input" value={sesSecretAccessKey} onChange={e => setSesSecretAccessKey(e.target.value)} />
              </div>
            </div>
          )}

          <div className="grid3" style={{ gap: 10, marginTop: 12 }}>
            <div className="field">
              <label className="label">Daily Send Cap (0 = unlimited)</label>
              <input type="number" min={0} className="input" value={dailyLimit} onChange={e => setDailyLimit(Number(e.target.value) || 0)} />
            </div>
            <div className="field">
              <label className="label">Hourly Send Cap (0 = unlimited)</label>
              <input type="number" min={0} className="input" value={hourlyLimit} onChange={e => setHourlyLimit(Number(e.target.value) || 0)} />
            </div>
            <div className="field">
              <label className="label">Batch Size</label>
              <input type="number" min={1} max={500} className="input" value={batchSize} onChange={e => setBatchSize(Number(e.target.value) || 50)} />
            </div>
          </div>

          <div className="grid2" style={{ gap: 10, marginTop: 10 }}>
            <div className="field">
              <label className="label">Physical Mailing Address (CAN-SPAM / GDPR footer)</label>
              <input className="input" value={companyAddress} onChange={e => setCompanyAddress(e.target.value)} placeholder="28 Broad Street, Lagos" />
            </div>
            <div className="field">
              <label className="label">Unsubscribe Footer Note</label>
              <input className="input" value={unsubscribeFooterText} onChange={e => setUnsubscribeFooterText(e.target.value)} />
            </div>
          </div>

          <div className="row" style={{ gap: 14, marginTop: 12, flexWrap: 'wrap' }}>
            <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
              <input type="checkbox" checked={isDefault} onChange={e => setIsDefault(e.target.checked)} />
              Default campaign sender
            </label>
            <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
              <input type="checkbox" checked={isActive} onChange={e => setIsActive(e.target.checked)} />
              Active
            </label>
            <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
              <input type="checkbox" checked={trackOpensDefault} onChange={e => setTrackOpensDefault(e.target.checked)} />
              Track opens by default
            </label>
            <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
              <input type="checkbox" checked={trackClicksDefault} onChange={e => setTrackClicksDefault(e.target.checked)} />
              Track link clicks by default
            </label>
            <span className="sp" />
            <button type="submit" className="btn btn-primary btn-sm" disabled={saveMut.isPending}>
              <Check size={13} /> Save Sender Profile
            </button>
          </div>
        </form>
      )}

      {senders.length === 0 ? (
        <div className="panel">
          <EmptyState
            icon={<Mail size={20} />}
            title="No campaign sender profiles configured"
            text="Add a dedicated SMTP, Resend, Postmark, or SES sender profile (or link your workspace email engine) to start dispatching campaigns."
            action={
              canManage && (
                <button type="button" className="btn btn-primary btn-sm" onClick={openNew}>
                  <Plus size={13} /> Add Campaign Sender
                </button>
              )
            }
          />
        </div>
      ) : (
        <div className="grid2" style={{ gap: 12 }}>
          {senders.map(s => (
            <div key={s.id} className="panel" style={{ padding: 14 }}>
              <div className="row" style={{ gap: 8, marginBottom: 6 }}>
                <strong>{s.name}</strong>
                {s.isDefault && <span className="badge blue">Default</span>}
                <span className={`badge ${s.isActive ? 'green' : 'gray'}`}>{s.isActive ? 'Active' : 'Disabled'}</span>
                <span className="badge">{s.transportMode === 'workspace_default' ? 'Workspace Engine' : PROVIDER_LABELS[s.provider]}</span>
                <span className="sp" />
                {s.lastTestStatus === 'ok' && (
                  <span className="badge green" title={`Tested ${s.lastTestedAt ?? ''}`}>
                    <CheckCircle2 size={11} /> Verified
                  </span>
                )}
                {s.lastTestStatus === 'failed' && (
                  <span className="badge red" title={s.lastTestError ?? 'Test failed'}>
                    <XCircle size={11} /> Test failed
                  </span>
                )}
              </div>

              <div className="col" style={{ gap: 3, fontSize: 12.5, marginBottom: 10 }}>
                <span>
                  From: <strong>{s.fromName}</strong> &lt;{s.fromEmail}&gt;
                </span>
                {s.replyTo && <span className="muted">Reply-To: {s.replyTo}</span>}
                <span className="faint">
                  Quota: {s.sentToday ?? 0}/{s.dailyLimit || '∞'} today · {s.sentThisHour ?? 0}/{s.hourlyLimit || '∞'} this hour
                </span>
              </div>

              {testingSenderId === s.id ? (
                <div className="row" style={{ gap: 6 }}>
                  <input
                    type="email"
                    className="input grow"
                    style={{ height: 30, fontSize: 12.5 }}
                    placeholder="Enter test recipient email…"
                    value={testEmail}
                    onChange={e => setTestEmail(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={testMut.isPending || !testEmail.trim()}
                    onClick={() => testMut.mutate({ id: s.id, toEmail: testEmail.trim() })}
                  >
                    <Send size={12} /> Send
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setTestingSenderId(null)}>
                    Cancel
                  </button>
                </div>
              ) : (
                canManage && (
                  <div className="row" style={{ gap: 6 }}>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => openEdit(s)}>
                      Edit
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        setTestingSenderId(s.id);
                        setTestEmail('');
                      }}
                    >
                      <Send size={12} /> Test Send
                    </button>
                    <span className="sp" />
                    <button type="button" className="btn btn-ghost btn-sm" style={{ color: 'var(--red)' }} onClick={() => deleteMut.mutate(s.id)}>
                      <Trash2 size={12} />
                    </button>
                  </div>
                )
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

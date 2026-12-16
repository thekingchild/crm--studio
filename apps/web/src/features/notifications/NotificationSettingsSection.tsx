import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  CheckCheck,
  Copy,
  Eye,
  FileText,
  Mail,
  MessageCircle,
  Monitor,
  Paperclip,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  Smartphone,
  XCircle,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import {
  EMAIL_PROVIDERS,
  NOTIFICATION_EVENT_TYPES,
  NOTIFICATION_MERGE_VARIABLES,
  type EmailProviderConfigDto,
  type EmailProviderType,
  type NotificationChannel,
  type NotificationDeliveryLogDto,
  type NotificationEventType,
  type NotificationPolicyDto,
  type NotificationTemplateDto,
  type NotificationUsageStatsDto,
  type SendTestNotificationInput,
  type WhatsappConnectionCheckDto,
  type WhatsappConfigDto,
} from '@crm-studio/shared';
import { useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';
import { WhatsAppTemplateMappingEditor } from './WhatsAppTemplateMappingEditor.js';

const PROVIDER_LABELS: Record<EmailProviderType, string> = {
  smtp: 'Custom SMTP',
  resend: 'Resend',
  postmark: 'Postmark',
  ses: 'Amazon SES',
};

function statusBadgeClass(status: NotificationDeliveryLogDto['status']): string {
  if (status === 'read' || status === 'delivered') return 'green';
  if (status === 'sent') return 'blue';
  if (status === 'failed') return 'red';
  if (status === 'throttled' || status === 'skipped') return 'amber';
  return 'amber';
}

function deliveryStatusLabel(log: NotificationDeliveryLogDto): string {
  if (log.channel === 'whatsapp' && log.status === 'sent') {
    return log.providerMessageId?.startsWith('wamid.') ? 'Accepted by Meta' : 'Sent · Meta ID unavailable';
  }
  if (log.status === 'held') return 'Held by Meta';
  if (log.status === 'uncertain') return 'Acceptance unknown';
  if (log.status === 'sending' && Date.now() - Date.parse(log.updatedAt) > 120_000) return 'Acceptance unknown';
  return log.status;
}

function formatLimitReset(iso: string): string {
  if (!Number.isFinite(Date.parse(iso))) return 'Reset time unavailable';
  return new Intl.DateTimeFormat(undefined, {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'short',
  }).format(new Date(iso));
}

const EVENT_LABELS: Record<NotificationEventType, string> = {
  'reminder.due': 'Scheduled reminder',
  'invoice.sent': 'Invoice Issued',
  'invoice.upcoming': 'Invoice Due Soon Reminder',
  'invoice.overdue': 'Invoice Overdue Reminder',
  'estimate.sent': 'Estimate Sent',
  'proposal.sent': 'Proposal Sent',
  'credit_note.sent': 'Credit Note Issued',
  'contract.sent': 'Contract for E-Signature',
  'payment.receipt': 'Payment Receipt',
  'ticket.created': 'Ticket Created',
  'ticket.replied': 'Ticket Reply',
  'ticket.sla_warning': 'Ticket SLA Warning',
  'ticket.sla_breached': 'Ticket SLA Breached',
  'portal.magic_link': 'Portal Magic Link',
  'auth.password_reset': 'Password Reset',
  'auth.staff_invite': 'Staff Invite',
  'contract.renewal_alert': 'Contract Renewal Alert',
  'expense.approved': 'Expense Approved',
  'insurance.document': 'Private insurance document',
  custom: 'Custom / Automation',
};

export function NotificationSettingsSection() {
  const { can, session } = useAuth();
  const showInsurance = ['setup', 'active', 'winding_down'].includes(session?.workspace.brokerage?.status ?? '');
  const canManage = can('workspace:manage');
  const { toast } = useToast();
  const qc = useQueryClient();

  const [tab, setTab] = useState<'email' | 'whatsapp' | 'limits' | 'templates' | 'logs'>('email');

  const usageQuery = useQuery({
    queryKey: ['notifications', 'usage'],
    queryFn: () => apiFetch<{ usage: NotificationUsageStatsDto }>('/api/v1/notifications/usage'),
    enabled: canManage,
  });

  const [policyForm, setPolicyForm] = useState<NotificationPolicyDto | null>(null);
  const [upcomingDaysStr, setUpcomingDaysStr] = useState('3');
  const [overdueDaysStr, setOverdueDaysStr] = useState('1, 7, 14, 30');

  useEffect(() => {
    const p = usageQuery.data?.usage?.policy;
    if (!p) return;
    setPolicyForm(p);
    setUpcomingDaysStr(p.upcomingInvoiceDaysBefore.join(', '));
    setOverdueDaysStr(p.overdueReminderDaysAfter.join(', '));
  }, [usageQuery.data?.usage?.policy]);

  const savePolicyMut = useMutation({
    mutationFn: async () => {
      if (!policyForm) return;
      const parseDayList = (s: string, min: number, max: number) =>
        Array.from(
          new Set(
            s
              .split(',')
              .map(x => Number(x.trim()))
              .filter(n => Number.isFinite(n) && n >= min && n <= max)
              .map(n => Math.round(n)),
          ),
        ).sort((a, b) => a - b);
      return apiFetch<{ policy: NotificationPolicyDto }>('/api/v1/notifications/policy', {
        method: 'PUT',
        body: JSON.stringify({
          ...policyForm,
          upcomingInvoiceDaysBefore: parseDayList(upcomingDaysStr, 1, 60),
          overdueReminderDaysAfter: parseDayList(overdueDaysStr, 1, 365),
        }),
      });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['notifications', 'usage'] });
      toast('Notification limits saved');
    },
    onError: (err: Error) => toast(err.message),
  });

  const emailQuery = useQuery({
    queryKey: ['notifications', 'email-config'],
    queryFn: () => apiFetch<{ config: EmailProviderConfigDto }>('/api/v1/notifications/email-config'),
    enabled: canManage,
  });

  const waQuery = useQuery({
    queryKey: ['notifications', 'whatsapp-config'],
    queryFn: () => apiFetch<{ config: WhatsappConfigDto }>('/api/v1/notifications/whatsapp-config'),
    enabled: canManage,
  });

  const templatesQuery = useQuery({
    queryKey: ['notifications', 'templates'],
    queryFn: () => apiFetch<{ templates: NotificationTemplateDto[] }>('/api/v1/notifications/templates'),
  });

  const [logChannel, setLogChannel] = useState<string>('');
  const [logStatus, setLogStatus] = useState<string>('');

  const logsQuery = useQuery({
    queryKey: ['notifications', 'logs', logChannel, logStatus],
    queryFn: () => {
      const qs = new URLSearchParams();
      if (logChannel) qs.set('channel', logChannel);
      if (logStatus) qs.set('status', logStatus);
      return apiFetch<{ logs: NotificationDeliveryLogDto[] }>(`/api/v1/notifications/logs${qs.toString() ? `?${qs}` : ''}`);
    },
    enabled: canManage,
    refetchInterval: query =>
      (tab === 'logs' || tab === 'whatsapp') && query.state.data?.logs.some(log => log.status === 'queued' || log.status === 'sending') ? 3000 : false,
  });

  // Email form state
  const [emailForm, setEmailForm] = useState({
    provider: 'smtp' as EmailProviderType,
    enabled: false,
    fromName: 'CRM Studio',
    fromEmail: '',
    replyTo: '',
    smtpHost: '',
    smtpPort: 587,
    smtpSecure: false,
    smtpUser: '',
    smtpPass: '',
    apiKey: '',
    sesRegion: 'us-east-1',
    sesAccessKeyId: '',
    sesSecretAccessKey: '',
  });
  const [testEmailTo, setTestEmailTo] = useState('');

  useEffect(() => {
    const c = emailQuery.data?.config;
    if (!c) return;
    setEmailForm(prev => ({
      ...prev,
      provider: c.provider,
      enabled: c.enabled,
      fromName: c.fromName,
      fromEmail: c.fromEmail,
      replyTo: c.replyTo,
      smtpHost: c.smtpHost,
      smtpPort: c.smtpPort,
      smtpSecure: c.smtpSecure,
      smtpUser: c.smtpUser,
      sesRegion: c.sesRegion,
      sesAccessKeyId: c.sesAccessKeyId,
      smtpPass: '',
      apiKey: '',
      sesSecretAccessKey: '',
    }));
  }, [emailQuery.data?.config.updatedAt]);

  // WhatsApp form state
  const [waForm, setWaForm] = useState({
    enabled: false,
    phoneNumberId: '',
    wabaId: '',
    apiVersion: 'v21.0',
    accessToken: '',
    webhookVerifyToken: '',
    appSecret: '',
    defaultLanguage: 'en_US',
    sendPdfDocuments: false,
  });
  const [testWaTo, setTestWaTo] = useState('');
  const [testWaTemplate, setTestWaTemplate] = useState('');
  const [testWaLanguage, setTestWaLanguage] = useState('');
  const [testWaParameters, setTestWaParameters] = useState('');
  const [testWaButtonSuffix, setTestWaButtonSuffix] = useState('');

  useEffect(() => {
    const c = waQuery.data?.config;
    if (!c) return;
    setWaForm(prev => ({
      ...prev,
      enabled: c.enabled,
      phoneNumberId: c.phoneNumberId,
      wabaId: c.wabaId,
      apiVersion: c.apiVersion,
      defaultLanguage: c.defaultLanguage,
      sendPdfDocuments: c.sendPdfDocuments,
      accessToken: '',
      webhookVerifyToken: '',
      appSecret: '',
    }));
  }, [waQuery.data?.config.updatedAt]);

  // Template editor state
  const templates = (templatesQuery.data?.templates ?? []).filter(t => showInsurance || t.eventType !== 'insurance.document');
  const [templateChannel, setTemplateChannel] = useState<NotificationChannel>('email');
  const [selectedTplKey, setSelectedTplKey] = useState<string>('');
  const visibleTemplates = templates.filter(template => template.channel === templateChannel);
  const activeTpl = visibleTemplates.find(t => `${t.eventType}:${t.channel}` === selectedTplKey) ?? visibleTemplates[0] ?? null;

  const [tplDraft, setTplDraft] = useState({
    name: '',
    subject: '',
    bodyHtml: '',
    bodyText: '',
    whatsappTemplateName: '',
    whatsappLanguage: 'en_US',
    whatsappCtaLabel: 'View Document',
    attachPdf: true,
    isActive: true,
  });
  const [previewOut, setPreviewOut] = useState<{ subject: string; bodyHtml: string; bodyText: string } | null>(null);
  const [previewViewport, setPreviewViewport] = useState<'desktop' | 'mobile'>('desktop');

  useEffect(() => {
    if (!activeTpl) return;
    setSelectedTplKey(`${activeTpl.eventType}:${activeTpl.channel}`);
    setTplDraft({
      name: activeTpl.name,
      subject: activeTpl.subject,
      bodyHtml: activeTpl.bodyHtml,
      bodyText: activeTpl.bodyText,
      whatsappTemplateName: activeTpl.whatsappTemplateName,
      whatsappLanguage: activeTpl.whatsappLanguage,
      whatsappCtaLabel: activeTpl.whatsappCtaLabel,
      attachPdf: activeTpl.attachPdf,
      isActive: activeTpl.isActive,
    });
    setPreviewOut(null);
  }, [activeTpl?.id]);

  const saveEmailMut = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      apiFetch<{ config: EmailProviderConfigDto }>('/api/v1/notifications/email-config', { method: 'PUT', body: JSON.stringify(body) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['notifications', 'email-config'] });
      toast('Email provider configuration saved');
    },
    onError: (err: Error) => toast(err.message),
  });

  const saveWaMut = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      apiFetch<{ config: WhatsappConfigDto }>('/api/v1/notifications/whatsapp-config', { method: 'PUT', body: JSON.stringify(body) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['notifications', 'whatsapp-config'] });
      void qc.invalidateQueries({ queryKey: ['notifications', 'whatsapp-catalog'] });
      toast('Meta WhatsApp Cloud API settings saved');
    },
    onError: (err: Error) => toast(err.message),
  });

  const checkWaMut = useMutation({
    mutationFn: () => apiFetch<{ check: WhatsappConnectionCheckDto }>('/api/v1/notifications/whatsapp-config/check', { method: 'POST' }),
  });

  const submitDocumentTemplates = useMutation({
    mutationFn: (wabaId: string) =>
      apiFetch<{ results: Array<{ name: string; status: string; existing?: boolean; error?: string }> }>(
        '/api/v1/notifications/whatsapp-templates/document-defaults',
        { method: 'POST', body: JSON.stringify({ wabaId, confirm: true }) },
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['notifications', 'whatsapp-catalog'] });
    },
  });
  const saveTplMut = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      apiFetch<{ template: NotificationTemplateDto }>('/api/v1/notifications/templates', { method: 'PUT', body: JSON.stringify(body) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['notifications', 'templates'] });
      toast('Notification template saved');
    },
    onError: (err: Error) => toast(err.message),
  });

  const resetTplMut = useMutation({
    mutationFn: (body: { eventType: string; channel: NotificationChannel }) =>
      apiFetch<{ template: NotificationTemplateDto }>('/api/v1/notifications/templates/reset', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: res => {
      void qc.invalidateQueries({ queryKey: ['notifications', 'templates'] });
      setTplDraft({
        name: res.template.name,
        subject: res.template.subject,
        bodyHtml: res.template.bodyHtml,
        bodyText: res.template.bodyText,
        whatsappTemplateName: res.template.whatsappTemplateName,
        whatsappLanguage: res.template.whatsappLanguage,
        whatsappCtaLabel: res.template.whatsappCtaLabel,
        attachPdf: res.template.attachPdf,
        isActive: res.template.isActive,
      });
      toast('Template reset to branded styled default');
    },
    onError: (err: Error) => toast(err.message),
  });

  const testMut = useMutation({
    mutationFn: (body: SendTestNotificationInput) =>
      apiFetch<{ log: NotificationDeliveryLogDto }>('/api/v1/notifications/test', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: res => {
      void qc.invalidateQueries({ queryKey: ['notifications', 'logs'] });
      void qc.invalidateQueries({ queryKey: ['notifications', 'usage'] });
      if (res.log.channel === 'whatsapp') {
        toast(`WhatsApp test · ${deliveryStatusLabel(res.log)}${res.log.errorMessage ? ` · ${res.log.errorMessage}` : ''}`);
        return;
      }
      if (res.log.status === 'sent') toast(`Test ${res.log.channel} sent to ${res.log.recipient}`);
      else toast(`Test ${res.log.channel} failed: ${res.log.errorMessage || 'Check credentials'}`);
    },
    onError: (err: Error) => toast(err.message),
  });

  const retryMut = useMutation({
    mutationFn: (id: string) => apiFetch<{ log: NotificationDeliveryLogDto }>(`/api/v1/notifications/logs/${id}/retry`, { method: 'POST' }),
    onSuccess: res => {
      void qc.invalidateQueries({ queryKey: ['notifications', 'logs'] });
      void qc.invalidateQueries({ queryKey: ['notifications', 'usage'] });
      toast(`Retry · ${deliveryStatusLabel(res.log)}${res.log.errorMessage ? ` · ${res.log.errorMessage}` : ''}`);
    },
    onError: (err: Error) => toast(err.message),
  });

  function handleSaveEmail(e: FormEvent) {
    e.preventDefault();
    const payload: Record<string, unknown> = {
      provider: emailForm.provider,
      enabled: emailForm.enabled,
      fromName: emailForm.fromName,
      fromEmail: emailForm.fromEmail,
      replyTo: emailForm.replyTo,
      smtpHost: emailForm.smtpHost,
      smtpPort: Number(emailForm.smtpPort) || 587,
      smtpSecure: emailForm.smtpSecure,
      smtpUser: emailForm.smtpUser,
      sesRegion: emailForm.sesRegion,
      sesAccessKeyId: emailForm.sesAccessKeyId,
    };
    if (emailForm.smtpPass.trim()) payload.smtpPass = emailForm.smtpPass.trim();
    if (emailForm.apiKey.trim()) payload.apiKey = emailForm.apiKey.trim();
    if (emailForm.sesSecretAccessKey.trim()) payload.sesSecretAccessKey = emailForm.sesSecretAccessKey.trim();
    saveEmailMut.mutate(payload);
  }

  function handleSaveWa(e: FormEvent) {
    e.preventDefault();
    checkWaMut.reset();
    const payload: Record<string, unknown> = {
      enabled: waForm.enabled,
      phoneNumberId: waForm.phoneNumberId.trim(),
      wabaId: waForm.wabaId.trim(),
      apiVersion: waForm.apiVersion.trim() || 'v21.0',
      defaultLanguage: waForm.defaultLanguage.trim() || 'en_US',
      sendPdfDocuments: waForm.sendPdfDocuments,
    };
    if (waForm.accessToken.trim()) payload.accessToken = waForm.accessToken.trim();
    if (waForm.webhookVerifyToken.trim()) payload.webhookVerifyToken = waForm.webhookVerifyToken.trim();
    if (waForm.appSecret.trim()) payload.appSecret = waForm.appSecret.trim();
    saveWaMut.mutate(payload);
  }

  async function runPreview() {
    if (!activeTpl) return;
    try {
      const res = await apiFetch<{ subject: string; bodyHtml: string; bodyText: string }>('/api/v1/notifications/templates/preview', {
        method: 'POST',
        body: JSON.stringify({
          eventType: activeTpl.eventType,
          channel: activeTpl.channel,
          subject: tplDraft.subject,
          bodyHtml: tplDraft.bodyHtml,
          bodyText: tplDraft.bodyText,
        }),
      });
      setPreviewOut(res);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Preview failed');
    }
  }

  const emailCfg = emailQuery.data?.config;
  const waCfg = waQuery.data?.config;
  const logs = logsQuery.data?.logs ?? [];

  return (
    <div className="col" style={{ gap: 14 }}>
      <div>
        <h1>Email Engine &amp; Meta WhatsApp Cloud API</h1>
        <p className="lead" style={{ marginBottom: 8 }}>
          Configure how invoices, receipts, and other workspace notifications are sent.
        </p>
      </div>

      <div className="tabs" style={{ flexWrap: 'wrap' }}>
        <button type="button" className={`tab ${tab === 'email' ? 'on' : ''}`} onClick={() => setTab('email')}>
          <Mail size={14} /> Email Engine
        </button>
        <button type="button" className={`tab ${tab === 'whatsapp' ? 'on' : ''}`} onClick={() => setTab('whatsapp')}>
          <MessageCircle size={14} /> Meta WhatsApp API
        </button>
        {canManage && (
          <button type="button" className={`tab ${tab === 'limits' ? 'on' : ''}`} onClick={() => setTab('limits')}>
            <ShieldCheck size={14} /> Limits &amp; Anti-Spam
          </button>
        )}
        <button type="button" className={`tab ${tab === 'templates' ? 'on' : ''}`} onClick={() => setTab('templates')}>
          <FileText size={14} /> Templates &amp; Preview ({templates.length})
        </button>
        <button type="button" className={`tab ${tab === 'logs' ? 'on' : ''}`} onClick={() => setTab('logs')}>
          <CheckCheck size={14} /> Delivery Logs ({logs.length})
        </button>
      </div>

      {tab === 'email' && (
        <div className="col" style={{ gap: 14 }}>
          <div className="panel row" style={{ padding: '10px 14px', background: 'var(--surface-2)', gap: 10, flexWrap: 'wrap' }}>
            <span className="faint" style={{ fontSize: 12.5 }}>
              Transactional invoices, receipts, and helpdesk alerts use the provider below. Dedicated marketing &amp; newsletter sender profiles live under{' '}
              <strong>Email Campaigns → Sending Setup</strong>.
            </span>
            <span className="sp" />
            <a href="/campaigns?tab=senders" className="link" style={{ fontSize: 12.5 }}>
              Open Campaign Sending Setup →
            </a>
          </div>
          <form onSubmit={handleSaveEmail} className="panel" style={{ padding: 16 }}>
            <div className="row" style={{ gap: 10, marginBottom: 14 }}>
              <Mail size={16} />
              <div className="col grow">
                <strong>Outbound Email Provider</strong>
                <span className="faint" style={{ fontSize: 12 }}>
                  Supports Custom SMTP, Resend, Postmark, and Amazon SES with automatic PDF attachments.
                </span>
              </div>
              <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
                <input
                  type="checkbox"
                  checked={emailForm.enabled}
                  onChange={e => setEmailForm(p => ({ ...p, enabled: e.target.checked }))}
                  disabled={!canManage}
                />
                Enabled
              </label>
            </div>

            <div className="grid2" style={{ gap: 10 }}>
              <div className="field">
                <label className="label">Provider</label>
                <select
                  className="input"
                  value={emailForm.provider}
                  onChange={e => setEmailForm(p => ({ ...p, provider: e.target.value as EmailProviderType }))}
                  disabled={!canManage}
                >
                  {EMAIL_PROVIDERS.map(p => (
                    <option key={p} value={p}>
                      {PROVIDER_LABELS[p]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label className="label">Sender Display Name</label>
                <input
                  className="input"
                  value={emailForm.fromName}
                  onChange={e => setEmailForm(p => ({ ...p, fromName: e.target.value }))}
                  disabled={!canManage}
                />
              </div>
              <div className="field">
                <label className="label">From Email</label>
                <input
                  type="email"
                  className="input"
                  placeholder="billing@yourdomain.com"
                  value={emailForm.fromEmail}
                  onChange={e => setEmailForm(p => ({ ...p, fromEmail: e.target.value }))}
                  disabled={!canManage}
                />
              </div>
              <div className="field">
                <label className="label">Reply-To Email (optional)</label>
                <input
                  type="email"
                  className="input"
                  placeholder="support@yourdomain.com"
                  value={emailForm.replyTo}
                  onChange={e => setEmailForm(p => ({ ...p, replyTo: e.target.value }))}
                  disabled={!canManage}
                />
              </div>

              {emailForm.provider === 'smtp' && (
                <>
                  <div className="field">
                    <label className="label">SMTP Host</label>
                    <input
                      className="input"
                      placeholder="smtp.mailgun.org"
                      value={emailForm.smtpHost}
                      onChange={e => setEmailForm(p => ({ ...p, smtpHost: e.target.value }))}
                      disabled={!canManage}
                    />
                  </div>
                  <div className="field">
                    <label className="label">SMTP Port</label>
                    <input
                      type="number"
                      className="input"
                      value={emailForm.smtpPort}
                      onChange={e => setEmailForm(p => ({ ...p, smtpPort: Number(e.target.value) }))}
                      disabled={!canManage}
                    />
                  </div>
                  <div className="field">
                    <label className="label">SMTP Username</label>
                    <input
                      className="input"
                      value={emailForm.smtpUser}
                      onChange={e => setEmailForm(p => ({ ...p, smtpUser: e.target.value }))}
                      disabled={!canManage}
                    />
                  </div>
                  <div className="field">
                    <label className="label">SMTP Password {emailCfg?.hasSmtpPass && <span className="faint">(Saved: {emailCfg.smtpPassMasked})</span>}</label>
                    <input
                      type="password"
                      className="input"
                      placeholder={emailCfg?.hasSmtpPass ? 'Leave blank to keep encrypted password' : 'Enter SMTP password'}
                      value={emailForm.smtpPass}
                      onChange={e => setEmailForm(p => ({ ...p, smtpPass: e.target.value }))}
                      disabled={!canManage}
                    />
                  </div>
                </>
              )}

              {(emailForm.provider === 'resend' || emailForm.provider === 'postmark') && (
                <div className="field" style={{ gridColumn: '1 / -1' }}>
                  <label className="label">
                    {emailForm.provider === 'resend' ? 'Resend API Key' : 'Postmark Server Token'}{' '}
                    {emailCfg?.hasApiKey && <span className="faint">(Saved: {emailCfg.apiKeyMasked})</span>}
                  </label>
                  <input
                    type="password"
                    className="input"
                    placeholder={emailCfg?.hasApiKey ? 'Leave blank to keep encrypted key' : emailForm.provider === 'resend' ? 're_...' : 'pm_...'}
                    value={emailForm.apiKey}
                    onChange={e => setEmailForm(p => ({ ...p, apiKey: e.target.value }))}
                    disabled={!canManage}
                  />
                </div>
              )}

              {emailForm.provider === 'ses' && (
                <>
                  <div className="field">
                    <label className="label">AWS SES Region</label>
                    <input
                      className="input"
                      placeholder="us-east-1"
                      value={emailForm.sesRegion}
                      onChange={e => setEmailForm(p => ({ ...p, sesRegion: e.target.value }))}
                      disabled={!canManage}
                    />
                  </div>
                  <div className="field">
                    <label className="label">AWS Access Key ID</label>
                    <input
                      className="input"
                      value={emailForm.sesAccessKeyId}
                      onChange={e => setEmailForm(p => ({ ...p, sesAccessKeyId: e.target.value }))}
                      disabled={!canManage}
                    />
                  </div>
                  <div className="field" style={{ gridColumn: '1 / -1' }}>
                    <label className="label">
                      AWS Secret Access Key {emailCfg?.hasSesSecretAccessKey && <span className="faint">(Saved: {emailCfg.sesSecretMasked})</span>}
                    </label>
                    <input
                      type="password"
                      className="input"
                      placeholder={emailCfg?.hasSesSecretAccessKey ? 'Leave blank to keep encrypted key' : 'Enter AWS Secret Access Key'}
                      value={emailForm.sesSecretAccessKey}
                      onChange={e => setEmailForm(p => ({ ...p, sesSecretAccessKey: e.target.value }))}
                      disabled={!canManage}
                    />
                  </div>
                </>
              )}
            </div>

            {emailForm.provider === 'smtp' && (
              <label className="row" style={{ gap: 6, marginTop: 10, fontSize: 12.5 }}>
                <input
                  type="checkbox"
                  checked={emailForm.smtpSecure}
                  onChange={e => setEmailForm(p => ({ ...p, smtpSecure: e.target.checked }))}
                  disabled={!canManage}
                />
                Use implicit TLS (port 465)
              </label>
            )}

            <div className="row" style={{ marginTop: 14, gap: 10 }}>
              <ShieldCheck size={14} className="muted" />
              <span className="faint" style={{ fontSize: 12 }}>
                Secrets encrypted at rest with AES-256-GCM
              </span>
              <span className="sp" />
              {canManage && (
                <button type="submit" className="btn btn-primary btn-sm" disabled={saveEmailMut.isPending}>
                  Save Email Settings
                </button>
              )}
            </div>
          </form>

          {canManage && (
            <div className="panel" style={{ padding: 14 }}>
              <div className="row" style={{ gap: 8 }}>
                <input
                  type="email"
                  className="input grow"
                  placeholder="Send a test invoice email to (e.g. you@company.com)"
                  value={testEmailTo}
                  onChange={e => setTestEmailTo(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={!testEmailTo.trim() || testMut.isPending}
                  onClick={() => testMut.mutate({ channel: 'email', recipient: testEmailTo.trim(), eventType: 'invoice.sent' })}
                >
                  <Send size={13} /> Send Test Email
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'whatsapp' && (
        <div className="col" style={{ gap: 14 }}>
          <form onSubmit={handleSaveWa} className="panel" style={{ padding: 16 }}>
            <div className="row" style={{ gap: 10, marginBottom: 14 }}>
              <MessageCircle size={16} />
              <div className="col grow">
                <strong>Meta WhatsApp Cloud API</strong>
                <span className="faint" style={{ fontSize: 12 }}>
                  Send approved WhatsApp templates and see the outcome in Delivery Logs.
                </span>
              </div>
              <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
                <input type="checkbox" checked={waForm.enabled} onChange={e => setWaForm(p => ({ ...p, enabled: e.target.checked }))} disabled={!canManage} />
                Enabled
              </label>
            </div>

            <div className="grid2" style={{ gap: 10 }}>
              <div className="field">
                <label className="label" htmlFor="whatsapp-phone-id">
                  Phone Number ID
                </label>
                <input
                  className="input"
                  id="whatsapp-phone-id"
                  inputMode="numeric"
                  pattern="[0-9]+"
                  autoComplete="off"
                  required={waForm.enabled}
                  placeholder="104499887766"
                  value={waForm.phoneNumberId}
                  onChange={e => setWaForm(p => ({ ...p, phoneNumberId: e.target.value }))}
                  disabled={!canManage}
                />
              </div>
              <div className="field">
                <label className="label" htmlFor="whatsapp-account-id">
                  WhatsApp Business Account ID
                </label>
                <input
                  className="input"
                  id="whatsapp-account-id"
                  inputMode="numeric"
                  pattern="[0-9]+"
                  autoComplete="off"
                  placeholder="205599887766"
                  value={waForm.wabaId}
                  onChange={e => setWaForm(p => ({ ...p, wabaId: e.target.value }))}
                  disabled={!canManage}
                />
              </div>
              <div className="field">
                <label className="label" htmlFor="whatsapp-api-version">
                  Graph API version
                </label>
                <input
                  className="input"
                  id="whatsapp-api-version"
                  value={waForm.apiVersion}
                  onChange={e => setWaForm(p => ({ ...p, apiVersion: e.target.value }))}
                  disabled={!canManage}
                />
              </div>
              <div className="field">
                <label className="label" htmlFor="whatsapp-language">
                  Default template language
                </label>
                <input
                  className="input"
                  id="whatsapp-language"
                  value={waForm.defaultLanguage}
                  onChange={e => setWaForm(p => ({ ...p, defaultLanguage: e.target.value }))}
                  disabled={!canManage}
                />
              </div>
              <div className="field" style={{ gridColumn: '1 / -1' }}>
                <label className="label" htmlFor="whatsapp-access-token">
                  Access token {waCfg?.hasAccessToken && <span className="faint">(Saved)</span>}
                </label>
                <input
                  type="password"
                  className="input"
                  id="whatsapp-access-token"
                  autoComplete="new-password"
                  placeholder={waCfg?.hasAccessToken ? 'Leave blank to keep encrypted token' : 'EAAG...'}
                  value={waForm.accessToken}
                  onChange={e => setWaForm(p => ({ ...p, accessToken: e.target.value }))}
                  disabled={!canManage}
                />
              </div>
            </div>

            <label className="row" style={{ gap: 6, marginTop: 10, fontSize: 12.5 }}>
              <input
                type="checkbox"
                checked={waForm.sendPdfDocuments}
                onChange={e => setWaForm(p => ({ ...p, sendPdfDocuments: e.target.checked }))}
                disabled={!canManage}
              />
              Send a separate PDF message when the notification includes one
            </label>

            <details style={{ marginTop: 14 }}>
              <summary>Delivery and read receipts (optional)</summary>
              <p className="faint">CRM Studio records Meta’s send response directly. Keep your existing Chatwoot callback for incoming messages.</p>
              <div className="grid2" style={{ gap: 10 }}>
                <div className="field">
                  <label className="label" htmlFor="whatsapp-verify-token">
                    Webhook verify token {waCfg?.hasWebhookVerifyToken && <span className="faint">(Saved)</span>}
                  </label>
                  <input
                    type="password"
                    className="input"
                    placeholder={waCfg?.hasWebhookVerifyToken ? 'Leave blank to keep saved token' : 'Enter verify token'}
                    id="whatsapp-verify-token"
                    autoComplete="new-password"
                    value={waForm.webhookVerifyToken}
                    onChange={e => setWaForm(p => ({ ...p, webhookVerifyToken: e.target.value }))}
                    disabled={!canManage}
                  />
                </div>
                <div className="field">
                  <label className="label" htmlFor="whatsapp-app-secret">
                    Meta app secret {waCfg?.hasAppSecret && <span className="faint">(Saved)</span>}
                  </label>
                  <input
                    type="password"
                    className="input"
                    placeholder={waCfg?.hasAppSecret ? 'Leave blank to keep saved secret' : 'Enter Meta App Secret'}
                    id="whatsapp-app-secret"
                    autoComplete="new-password"
                    value={waForm.appSecret}
                    onChange={e => setWaForm(p => ({ ...p, appSecret: e.target.value }))}
                    disabled={!canManage}
                  />
                </div>
              </div>
              {waCfg?.webhookUrl && (
                <div className="field" style={{ marginTop: 12 }}>
                  <label className="label" htmlFor="whatsapp-callback">
                    Meta webhook callback URL
                  </label>
                  <div className="row" style={{ gap: 6 }}>
                    <input id="whatsapp-callback" className="input grow" readOnly value={waCfg.webhookUrl} />
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        void navigator.clipboard.writeText(waCfg.webhookUrl);
                        toast('Webhook URL copied');
                      }}
                    >
                      <Copy size={13} /> Copy
                    </button>
                  </div>
                </div>
              )}
            </details>

            <div className="row" style={{ marginTop: 14, gap: 10 }}>
              {canManage && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={!waCfg?.id || saveWaMut.isPending || checkWaMut.isPending}
                  onClick={() => checkWaMut.mutate()}
                >
                  <ShieldCheck size={14} /> {checkWaMut.isPending ? 'Checking…' : 'Check saved connection'}
                </button>
              )}
              <span className="sp" />
              {canManage && (
                <button type="submit" className="btn btn-primary btn-sm" disabled={saveWaMut.isPending}>
                  Save WhatsApp Settings
                </button>
              )}
            </div>
            {canManage && waCfg?.wabaId && (
              <div className="col" style={{ gap: 8 }}>
                <p className="muted">Submit proposal, contract and estimate templates to WhatsApp Business Account {waCfg.wabaId} for Meta review.</p>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={submitDocumentTemplates.isPending}
                  onClick={() => submitDocumentTemplates.mutate(waCfg.wabaId)}
                >
                  {submitDocumentTemplates.isPending ? 'Submitting templates…' : 'Submit default document templates'}
                </button>
                {submitDocumentTemplates.error && <p role="alert">{submitDocumentTemplates.error.message}</p>}
                {submitDocumentTemplates.data && (
                  <ul>
                    {submitDocumentTemplates.data.results.map(item => (
                      <li key={item.name}>
                        {item.name} · {item.status}
                        {item.error ? ` · ${item.error}` : item.existing ? ' · Already in Meta' : ''}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {checkWaMut.error && <p role="alert">{checkWaMut.error.message}</p>}
            {checkWaMut.data && (
              <div role="status" className="col" style={{ gap: 6, marginTop: 12 }}>
                <div>
                  <strong>Sender access</strong> · {checkWaMut.data.check.sender.detail}
                </div>
                <div>
                  <strong>Template access</strong> · {checkWaMut.data.check.templates.detail}
                </div>
              </div>
            )}
          </form>

          {canManage && (
            <form
              className="panel col"
              style={{ padding: 14, gap: 10 }}
              onSubmit={e => {
                e.preventDefault();
                testMut.mutate({
                  channel: 'whatsapp',
                  recipient: testWaTo.trim(),
                  eventType: 'invoice.sent',
                  whatsappTemplate: {
                    name: testWaTemplate.trim(),
                    language: testWaLanguage.trim() || waCfg?.defaultLanguage || 'en_US',
                    bodyParameters: testWaParameters
                      .split('\n')
                      .map(value => value.trim())
                      .filter(Boolean),
                    buttonSuffix: testWaButtonSuffix.trim() || undefined,
                  },
                });
              }}
            >
              <strong>Send a test WhatsApp</strong>
              <p className="faint">Use a number you control and an approved template from the connected account. The outcome appears in Delivery Logs.</p>
              <div className="grid2" style={{ gap: 10 }}>
                <div className="field">
                  <label htmlFor="whatsapp-test-phone" className="label">
                    Test recipient
                  </label>
                  <input
                    id="whatsapp-test-phone"
                    className="input"
                    type="tel"
                    autoComplete="off"
                    required
                    placeholder="+2348012345678"
                    value={testWaTo}
                    onChange={e => setTestWaTo(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="whatsapp-test-template" className="label">
                    Approved template name
                  </label>
                  <input
                    id="whatsapp-test-template"
                    className="input"
                    required
                    pattern="[a-z0-9_]+"
                    placeholder="hello_world"
                    value={testWaTemplate}
                    onChange={e => setTestWaTemplate(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="whatsapp-test-language" className="label">
                    Template language
                  </label>
                  <input
                    id="whatsapp-test-language"
                    className="input"
                    placeholder={waCfg?.defaultLanguage || 'en_US'}
                    value={testWaLanguage}
                    onChange={e => setTestWaLanguage(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="whatsapp-test-url" className="label">
                    First button’s URL parameter (optional)
                  </label>
                  <input id="whatsapp-test-url" className="input" value={testWaButtonSuffix} onChange={e => setTestWaButtonSuffix(e.target.value)} />
                </div>
              </div>
              <div className="field">
                <label htmlFor="whatsapp-test-parameters" className="label">
                  Body parameters, one sample value per line (optional)
                </label>
                <textarea
                  id="whatsapp-test-parameters"
                  className="input"
                  rows={2}
                  value={testWaParameters}
                  onChange={e => setTestWaParameters(e.target.value)}
                />
              </div>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <button type="submit" className="btn btn-secondary btn-sm" disabled={!waCfg?.enabled || testMut.isPending}>
                  <Send size={13} /> Send test
                </button>
                {!waCfg?.enabled && <span className="faint">Enable and save the connection to send a test.</span>}
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    setLogChannel('whatsapp');
                    setLogStatus('');
                    setTab('logs');
                  }}
                >
                  View delivery logs
                </button>
              </div>
              {testMut.data?.log.channel === 'whatsapp' && <div role="status">{deliveryStatusLabel(testMut.data.log)}</div>}
            </form>
          )}
        </div>
      )}

      {tab === 'templates' && (
        <div className="col" style={{ gap: 12 }}>
          <div className="row" style={{ gap: 8 }}>
            <label className="label" htmlFor="notification-template-channel">
              Channel
            </label>
            <select
              className="input"
              id="notification-template-channel"
              value={templateChannel}
              onChange={event => setTemplateChannel(event.target.value as NotificationChannel)}
            >
              <option value="email">Email</option>
              <option value="whatsapp">WhatsApp</option>
            </select>
          </div>
          <div className="grid2" style={{ alignItems: 'start', gap: 14 }}>
            <div className="panel" style={{ maxHeight: 540, overflowY: 'auto' }}>
              {visibleTemplates.map(t => {
                const key = `${t.eventType}:${t.channel}`;
                const on = key === selectedTplKey;
                return (
                  <button
                    key={t.id}
                    type="button"
                    className="mini"
                    style={{
                      width: '100%',
                      textAlign: 'left',
                      padding: '10px 14px',
                      background: on ? 'var(--surface-2)' : 'transparent',
                      border: 'none',
                      borderBottom: '1px solid var(--border)',
                      cursor: 'pointer',
                    }}
                    onClick={() => setSelectedTplKey(key)}
                  >
                    <div className="col grow" style={{ gap: 3 }}>
                      <div className="row" style={{ gap: 6 }}>
                        <strong style={{ fontSize: 13 }}>{t.name}</strong>
                        <span className={`badge ${t.channel === 'whatsapp' ? 'green' : 'blue'}`}>{t.channel}</span>
                      </div>
                      <span className="faint" style={{ fontSize: 11.5 }}>
                        <code>{t.eventType}</code> {t.attachPdf ? '· PDF attached' : ''}
                      </span>
                    </div>
                    <span className={`badge ${t.isActive ? 'green' : ''}`}>{t.isActive ? 'Active' : 'Paused'}</span>
                  </button>
                );
              })}
            </div>

            {activeTpl?.channel === 'whatsapp' && (
              <WhatsAppTemplateMappingEditor
                key={activeTpl.id}
                template={activeTpl}
                canManage={canManage}
                onViewLogs={() => {
                  setLogChannel('whatsapp');
                  setLogStatus('');
                  setTab('logs');
                }}
              />
            )}
            {activeTpl?.channel === 'email' && (
              <div className="panel" style={{ padding: 16 }}>
                <div className="row" style={{ gap: 8, marginBottom: 12 }}>
                  <strong>{activeTpl.name}</strong>
                  <span className="badge">{activeTpl.channel.toUpperCase()}</span>
                  <span className="sp" />
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => void runPreview()}>
                    <Eye size={13} /> Live Preview
                  </button>
                  {canManage && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={resetTplMut.isPending}
                      onClick={() => resetTplMut.mutate({ eventType: activeTpl.eventType, channel: activeTpl.channel })}
                      title="Restore professionally styled default template"
                    >
                      <RotateCcw size={13} /> Reset Default
                    </button>
                  )}
                </div>

                <div className="col" style={{ gap: 10 }}>
                  <div className="field">
                    <label className="label">Template Name</label>
                    <input className="input" value={tplDraft.name} onChange={e => setTplDraft(p => ({ ...p, name: e.target.value }))} />
                  </div>

                  <div className="field">
                    <label className="label">Email Subject</label>
                    <input className="input" value={tplDraft.subject} onChange={e => setTplDraft(p => ({ ...p, subject: e.target.value }))} />
                  </div>
                  <div className="field">
                    <label className="label">HTML Body</label>
                    <textarea className="input" rows={5} value={tplDraft.bodyHtml} onChange={e => setTplDraft(p => ({ ...p, bodyHtml: e.target.value }))} />
                  </div>

                  <div className="field">
                    <label className="label">Plain Text / Fallback Body</label>
                    <textarea className="input" rows={3} value={tplDraft.bodyText} onChange={e => setTplDraft(p => ({ ...p, bodyText: e.target.value }))} />
                  </div>

                  <div className="row" style={{ gap: 14, flexWrap: 'wrap' }}>
                    <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
                      <input type="checkbox" checked={tplDraft.attachPdf} onChange={e => setTplDraft(p => ({ ...p, attachPdf: e.target.checked }))} />
                      Auto-attach PDF document
                    </label>
                    <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
                      <input type="checkbox" checked={tplDraft.isActive} onChange={e => setTplDraft(p => ({ ...p, isActive: e.target.checked }))} />
                      Template active
                    </label>
                  </div>

                  <div className="faint" style={{ fontSize: 11.5, lineHeight: 1.6 }}>
                    Merge tags:{' '}
                    {NOTIFICATION_MERGE_VARIABLES.map(v => (
                      <code key={v} style={{ marginRight: 6 }}>
                        {`{{${v}}}`}
                      </code>
                    ))}
                  </div>

                  {canManage && (
                    <div className="row">
                      <span className="sp" />
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={saveTplMut.isPending}
                        onClick={() =>
                          saveTplMut.mutate({
                            eventType: activeTpl.eventType,
                            channel: activeTpl.channel,
                            ...tplDraft,
                          })
                        }
                      >
                        <Check size={13} /> Save Template
                      </button>
                    </div>
                  )}

                  {previewOut && (
                    <div className="panel" style={{ padding: 12, background: 'var(--surface-2)', marginTop: 6 }}>
                      <div className="row" style={{ marginBottom: 8, gap: 8 }}>
                        <span className="faint" style={{ fontSize: 11, textTransform: 'uppercase', fontWeight: 700 }}>
                          Branded Email Preview
                        </span>
                        <span className="sp" />
                        {activeTpl.channel === 'email' && (
                          <div className="row" style={{ gap: 4 }}>
                            <button
                              type="button"
                              className={`btn btn-sm ${previewViewport === 'desktop' ? 'btn-primary' : 'btn-secondary'}`}
                              onClick={() => setPreviewViewport('desktop')}
                            >
                              <Monitor size={12} /> Desktop
                            </button>
                            <button
                              type="button"
                              className={`btn btn-sm ${previewViewport === 'mobile' ? 'btn-primary' : 'btn-secondary'}`}
                              onClick={() => setPreviewViewport('mobile')}
                            >
                              <Smartphone size={12} /> Mobile
                            </button>
                          </div>
                        )}
                      </div>
                      {previewOut.subject && <div style={{ fontWeight: 600, marginBottom: 8, fontSize: 13 }}>Subject: {previewOut.subject}</div>}
                      {previewOut.bodyHtml && activeTpl.channel === 'email' ? (
                        <div style={{ display: 'flex', justifyContent: 'center', background: '#eae8e3', borderRadius: 10, padding: 10, overflowX: 'auto' }}>
                          <iframe
                            title="Branded Email Preview"
                            sandbox=""
                            srcDoc={previewOut.bodyHtml}
                            style={{
                              width: previewViewport === 'mobile' ? 375 : '100%',
                              maxWidth: 660,
                              height: 460,
                              border: '1px solid var(--border)',
                              borderRadius: 10,
                              background: '#ffffff',
                            }}
                          />
                        </div>
                      ) : (
                        <div style={{ fontSize: 12.5, whiteSpace: 'pre-wrap' }}>{previewOut.bodyText}</div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'limits' && policyForm && (
        <div className="col" style={{ gap: 14 }}>
          {/* Live Usage & Cost Protection Meters */}
          {usageQuery.data?.usage && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 10 }}>
              <div className="panel" style={{ padding: 14 }}>
                <div className="faint" style={{ fontSize: 11.5 }}>
                  Email Sent (Last Hour)
                </div>
                <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>
                  {usageQuery.data.usage.emailSentLastHour}{' '}
                  <span className="faint" style={{ fontSize: 12 }}>
                    / {policyForm.emailMaxPerWorkspacePerHour}
                  </span>
                </div>
                <div className="faint" style={{ fontSize: 11 }}>
                  {usageQuery.data.usage.emailSentToday} sent today
                </div>
              </div>
              <div className="panel" style={{ padding: 14 }}>
                <div className="faint" style={{ fontSize: 11.5 }}>
                  Daily WhatsApp send limit
                </div>
                <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>
                  {usageQuery.data.usage.whatsappSentToday}{' '}
                  <span className="faint" style={{ fontSize: 12 }}>
                    / {usageQuery.data.usage.policy.whatsappMaxPerWorkspacePerDay}
                  </span>
                </div>
                <div className="faint" style={{ fontSize: 11 }}>
                  {Math.max(0, usageQuery.data.usage.policy.whatsappMaxPerWorkspacePerDay - usageQuery.data.usage.whatsappSentToday)} remaining
                  {' · '}Resets {formatLimitReset(usageQuery.data.usage.whatsappDailyResetAt)}
                </div>
              </div>
              <div className="panel" style={{ padding: 14 }}>
                <div className="faint" style={{ fontSize: 11.5 }}>
                  Monthly WhatsApp send limit
                </div>
                <div
                  style={{
                    fontSize: 20,
                    fontWeight: 700,
                    marginTop: 4,
                    color:
                      usageQuery.data.usage.whatsappSentThisMonth >= usageQuery.data.usage.policy.whatsappMaxPerWorkspacePerMonth
                        ? 'var(--amber)'
                        : 'var(--text)',
                  }}
                >
                  {usageQuery.data.usage.whatsappSentThisMonth}{' '}
                  <span className="faint" style={{ fontSize: 12 }}>
                    / {usageQuery.data.usage.policy.whatsappMaxPerWorkspacePerMonth}
                  </span>
                </div>
                <div className="faint" style={{ fontSize: 11 }}>
                  {Math.max(0, usageQuery.data.usage.policy.whatsappMaxPerWorkspacePerMonth - usageQuery.data.usage.whatsappSentThisMonth)} remaining
                  {' · '}Resets {formatLimitReset(usageQuery.data.usage.whatsappMonthlyResetAt)}
                </div>
              </div>
              <div className="panel" style={{ padding: 14 }}>
                <div className="faint" style={{ fontSize: 11.5 }}>
                  Blocked / Throttled
                </div>
                <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4, color: 'var(--green)' }}>{usageQuery.data.usage.throttledThisMonth}</div>
                <div className="faint" style={{ fontSize: 11 }}>
                  {usageQuery.data.usage.throttledLast24h} prevented in last 24h
                </div>
              </div>
            </div>
          )}

          {/* Billing & Transaction Reminder Regulation */}
          <div className="panel" style={{ padding: 16 }}>
            <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 4 }}>Billing &amp; Transaction Reminder Cadence</div>
            <p className="faint" style={{ fontSize: 12, marginTop: 0, marginBottom: 12 }}>
              Control exactly how often invoices and contract renewals trigger automated reminders so customers never receive spam or duplicate follow-ups.
            </p>
            <div className="grid2" style={{ gap: 12 }}>
              <div className="field">
                <label className="label">Max Automated Reminders per Invoice (hard cap)</label>
                <input
                  className="input"
                  type="number"
                  min={0}
                  max={20}
                  value={policyForm.maxRemindersPerInvoice}
                  onChange={e => setPolicyForm(p => (p ? { ...p, maxRemindersPerInvoice: Number(e.target.value) } : p))}
                />
              </div>
              <div className="field">
                <label className="label">Minimum Days Between Reminders (same invoice)</label>
                <input
                  className="input"
                  type="number"
                  min={1}
                  max={90}
                  value={policyForm.minDaysBetweenInvoiceReminders}
                  onChange={e => setPolicyForm(p => (p ? { ...p, minDaysBetweenInvoiceReminders: Number(e.target.value) } : p))}
                />
              </div>
              <div className="field">
                <label className="label">Overdue Reminder Schedule (days after due date, comma-separated)</label>
                <input className="input" value={overdueDaysStr} onChange={e => setOverdueDaysStr(e.target.value)} placeholder="1, 7, 14, 30" />
              </div>
              <div className="field">
                <label className="label">Upcoming Due Reminder Schedule (days before due date)</label>
                <input className="input" value={upcomingDaysStr} onChange={e => setUpcomingDaysStr(e.target.value)} placeholder="3, 7" />
              </div>
              <div className="field">
                <label className="label">Manual Document Re-Send Cooldown (minutes)</label>
                <input
                  className="input"
                  type="number"
                  min={0}
                  max={1440}
                  value={policyForm.documentSendCooldownMinutes}
                  onChange={e => setPolicyForm(p => (p ? { ...p, documentSendCooldownMinutes: Number(e.target.value) } : p))}
                />
              </div>
              <div className="field">
                <label className="label">Max Contract Renewal Reminders</label>
                <input
                  className="input"
                  type="number"
                  min={0}
                  max={10}
                  value={policyForm.maxContractRenewalReminders}
                  onChange={e => setPolicyForm(p => (p ? { ...p, maxContractRenewalReminders: Number(e.target.value) } : p))}
                />
              </div>
            </div>

            <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', marginTop: 12 }}>
              <label className="row" style={{ gap: 6, fontSize: 12.5, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={policyForm.overdueInvoiceRemindersEnabled}
                  onChange={e => setPolicyForm(p => (p ? { ...p, overdueInvoiceRemindersEnabled: e.target.checked } : p))}
                />
                Enable Automated Overdue Reminders
              </label>
              <label className="row" style={{ gap: 6, fontSize: 12.5, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={policyForm.upcomingInvoiceRemindersEnabled}
                  onChange={e => setPolicyForm(p => (p ? { ...p, upcomingInvoiceRemindersEnabled: e.target.checked } : p))}
                />
                Enable Upcoming Pre-Due Reminders
              </label>
              <label className="row" style={{ gap: 6, fontSize: 12.5, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={policyForm.respectContactOptIn}
                  onChange={e => setPolicyForm(p => (p ? { ...p, respectContactOptIn: e.target.checked } : p))}
                />
                Strictly Respect Contact Email / WhatsApp Opt-In Preferences
              </label>
            </div>

            <div style={{ marginTop: 12 }}>
              <div className="label" style={{ marginBottom: 6 }}>
                Channels Permitted for Automated Billing Reminders
              </div>
              <div className="row" style={{ gap: 14 }}>
                {(['email', 'whatsapp'] as NotificationChannel[]).map(ch => {
                  const active = policyForm.invoiceReminderChannels.includes(ch);
                  return (
                    <label key={ch} className="row" style={{ gap: 6, fontSize: 12.5, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={active}
                        onChange={e =>
                          setPolicyForm(p => {
                            if (!p) return p;
                            const next = e.target.checked
                              ? Array.from(new Set([...p.invoiceReminderChannels, ch]))
                              : p.invoiceReminderChannels.filter(x => x !== ch);
                            return { ...p, invoiceReminderChannels: next };
                          })
                        }
                      />
                      {ch === 'email' ? 'Email' : 'WhatsApp Cloud API'}
                    </label>
                  );
                })}
              </div>
            </div>
          </div>

          {/* WhatsApp send limits */}
          <div className="panel" style={{ padding: 16 }}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
              <div>
                <div style={{ fontWeight: 600, fontSize: 14 }}>WhatsApp send limits</div>
                <div className="faint" style={{ fontSize: 12 }}>
                  Each queued notification reserves one send. Held and uncertain sends count toward the limit. View charges in Meta billing.
                </div>
              </div>
              <label className="row" style={{ gap: 6, fontSize: 12.5, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={policyForm.whatsappEnabled}
                  onChange={e => setPolicyForm(p => (p ? { ...p, whatsappEnabled: e.target.checked } : p))}
                />
                Allow WhatsApp Sends
              </label>
            </div>

            <div className="grid3" style={{ gap: 10 }}>
              <div className="field">
                <label className="label">Max per Recipient / Day</label>
                <input
                  className="input"
                  type="number"
                  min={0}
                  max={50}
                  value={policyForm.whatsappMaxPerRecipientPerDay}
                  onChange={e => setPolicyForm(p => (p ? { ...p, whatsappMaxPerRecipientPerDay: Number(e.target.value) } : p))}
                />
              </div>
              <div className="field">
                <label className="label">Max per Recipient / Week</label>
                <input
                  className="input"
                  type="number"
                  min={0}
                  max={200}
                  value={policyForm.whatsappMaxPerRecipientPerWeek}
                  onChange={e => setPolicyForm(p => (p ? { ...p, whatsappMaxPerRecipientPerWeek: Number(e.target.value) } : p))}
                />
              </div>
              <div className="field">
                <label className="label">Cooldown Same Event (min)</label>
                <input
                  className="input"
                  type="number"
                  min={0}
                  max={43200}
                  value={policyForm.whatsappCooldownMinutesSameEvent}
                  onChange={e => setPolicyForm(p => (p ? { ...p, whatsappCooldownMinutesSameEvent: Number(e.target.value) } : p))}
                />
              </div>
              <div className="field">
                <label className="label">Daily WhatsApp send limit</label>
                <input
                  className="input"
                  type="number"
                  min={0}
                  max={50000}
                  value={policyForm.whatsappMaxPerWorkspacePerDay}
                  onChange={e => setPolicyForm(p => (p ? { ...p, whatsappMaxPerWorkspacePerDay: Number(e.target.value) } : p))}
                />
              </div>
              <div className="field">
                <label className="label">Monthly WhatsApp send limit</label>
                <input
                  className="input"
                  type="number"
                  min={0}
                  max={1000000}
                  value={policyForm.whatsappMaxPerWorkspacePerMonth}
                  onChange={e => setPolicyForm(p => (p ? { ...p, whatsappMaxPerWorkspacePerMonth: Number(e.target.value) } : p))}
                />
              </div>
            </div>

            <div style={{ marginTop: 12 }}>
              <div className="label" style={{ marginBottom: 6 }}>
                Events Permitted on WhatsApp (uncheck low-priority events to cut API costs)
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))', gap: 6 }}>
                {NOTIFICATION_EVENT_TYPES.filter(e => (showInsurance || e !== 'insurance.document') && !e.startsWith('auth.') && e !== 'portal.magic_link').map(
                  ev => {
                    const checked = policyForm.whatsappAllowedEventTypes.includes(ev);
                    return (
                      <label
                        key={ev}
                        className="row"
                        style={{
                          gap: 6,
                          fontSize: 12,
                          padding: '5px 8px',
                          borderRadius: 6,
                          background: checked ? 'rgba(22, 163, 74, 0.08)' : 'var(--surface-2)',
                          border: '1px solid var(--border)',
                          cursor: 'pointer',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={e =>
                            setPolicyForm(p => {
                              if (!p) return p;
                              const next = e.target.checked
                                ? Array.from(new Set([...p.whatsappAllowedEventTypes, ev]))
                                : p.whatsappAllowedEventTypes.filter(x => x !== ev);
                              return { ...p, whatsappAllowedEventTypes: next };
                            })
                          }
                        />
                        <span>{EVENT_LABELS[ev]}</span>
                      </label>
                    );
                  },
                )}
              </div>
            </div>
          </div>

          {/* Email Rate Limits & Quiet Hours */}
          <div className="panel" style={{ padding: 16 }}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
              <div style={{ fontWeight: 600, fontSize: 14 }}>Email Anti-Spam Caps &amp; Automated Reminder Quiet Hours</div>
              <label className="row" style={{ gap: 6, fontSize: 12.5, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={policyForm.emailEnabled}
                  onChange={e => setPolicyForm(p => (p ? { ...p, emailEnabled: e.target.checked } : p))}
                />
                Allow Email Sends
              </label>
            </div>
            <div className="grid3" style={{ gap: 10 }}>
              <div className="field">
                <label className="label">Email Max per Recipient / Day</label>
                <input
                  className="input"
                  type="number"
                  min={1}
                  max={200}
                  value={policyForm.emailMaxPerRecipientPerDay}
                  onChange={e => setPolicyForm(p => (p ? { ...p, emailMaxPerRecipientPerDay: Number(e.target.value) } : p))}
                />
              </div>
              <div className="field">
                <label className="label">Email Workspace Cap / Hour</label>
                <input
                  className="input"
                  type="number"
                  min={1}
                  max={10000}
                  value={policyForm.emailMaxPerWorkspacePerHour}
                  onChange={e => setPolicyForm(p => (p ? { ...p, emailMaxPerWorkspacePerHour: Number(e.target.value) } : p))}
                />
              </div>
              <div className="field">
                <label className="label">Same-Event Cooldown (min)</label>
                <input
                  className="input"
                  type="number"
                  min={0}
                  max={10080}
                  value={policyForm.emailCooldownMinutesSameEvent}
                  onChange={e => setPolicyForm(p => (p ? { ...p, emailCooldownMinutesSameEvent: Number(e.target.value) } : p))}
                />
              </div>
            </div>

            <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--border)' }}>
              <label className="row" style={{ gap: 6, fontSize: 12.5, fontWeight: 600, marginBottom: 8, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={policyForm.quietHoursEnabled}
                  onChange={e => setPolicyForm(p => (p ? { ...p, quietHoursEnabled: e.target.checked } : p))}
                />
                Enable Quiet Hours for Automated Reminders (transactional receipts &amp; password resets always deliver)
              </label>
              {policyForm.quietHoursEnabled && (
                <div className="grid3" style={{ gap: 10 }}>
                  <div className="field">
                    <label className="label">Quiet Start (HH:mm)</label>
                    <input
                      className="input"
                      type="time"
                      value={policyForm.quietHoursStart}
                      onChange={e => setPolicyForm(p => (p ? { ...p, quietHoursStart: e.target.value } : p))}
                    />
                  </div>
                  <div className="field">
                    <label className="label">Quiet End (HH:mm)</label>
                    <input
                      className="input"
                      type="time"
                      value={policyForm.quietHoursEnd}
                      onChange={e => setPolicyForm(p => (p ? { ...p, quietHoursEnd: e.target.value } : p))}
                    />
                  </div>
                  <div className="field">
                    <label className="label">Timezone</label>
                    <input
                      className="input"
                      value={policyForm.quietHoursTimezone}
                      onChange={e => setPolicyForm(p => (p ? { ...p, quietHoursTimezone: e.target.value } : p))}
                      placeholder="Africa/Lagos or UTC"
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="row" style={{ marginTop: 14 }}>
              <span className="sp" />
              <button type="button" className="btn btn-primary btn-sm" disabled={savePolicyMut.isPending} onClick={() => savePolicyMut.mutate()}>
                <Check size={14} /> {savePolicyMut.isPending ? 'Saving…' : 'Save Notification Limits'}
              </button>
            </div>
          </div>
        </div>
      )}

      {tab === 'logs' && (
        <div className="col" style={{ gap: 10 }}>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <select className="input" style={{ width: 150 }} value={logChannel} onChange={e => setLogChannel(e.target.value)}>
              <option value="">All channels</option>
              <option value="email">Email</option>
              <option value="whatsapp">WhatsApp</option>
            </select>
            <select className="input" style={{ width: 150 }} value={logStatus} onChange={e => setLogStatus(e.target.value)}>
              <option value="">All statuses</option>
              <option value="queued">Queued</option>
              <option value="sending">Sending</option>
              <option value="sent">Sent / Accepted by Meta</option>
              <option value="held">Held by Meta</option>
              <option value="delivered">Delivered</option>
              <option value="read">Read</option>
              <option value="failed">Failed</option>
              <option value="uncertain">Acceptance unknown</option>
              <option value="throttled">Throttled (Send limit)</option>
              <option value="skipped">Skipped (Policy/Opt-Out)</option>
            </select>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void logsQuery.refetch()}>
              <RefreshCw size={13} /> Refresh
            </button>
          </div>

          <div className="panel" style={{ overflowX: 'auto' }}>
            <table className="perm-t" style={{ minWidth: 720 }}>
              <thead>
                <tr>
                  <th style={{ textAlign: 'left', paddingLeft: 14 }}>Channel / Event</th>
                  <th style={{ textAlign: 'left' }}>Recipient</th>
                  <th style={{ textAlign: 'left' }}>Details</th>
                  <th style={{ textAlign: 'left' }}>Status</th>
                  <th style={{ textAlign: 'right', paddingRight: 14 }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {logs.map(l => (
                  <tr key={l.id}>
                    <td style={{ paddingLeft: 14 }}>
                      <div className="row" style={{ gap: 6 }}>
                        <span className={`badge ${l.channel === 'whatsapp' ? 'green' : 'blue'}`}>{l.channel}</span>
                        <code style={{ fontSize: 11.5 }}>{l.eventType}</code>
                      </div>
                      <div className="faint" style={{ fontSize: 11 }}>
                        {l.provider} · attempts: {l.attempts}
                      </div>
                    </td>
                    <td>
                      <div style={{ fontWeight: 500 }}>{l.recipient}</div>
                      <div className="faint" style={{ fontSize: 11 }}>
                        {new Date(l.createdAt).toLocaleString()}
                      </div>
                    </td>
                    <td>
                      <div className="trunc" style={{ maxWidth: 260, fontSize: 12.5 }}>
                        {l.subject || l.bodyPreview}
                      </div>
                      {l.attachmentName && (
                        <span className="faint" style={{ fontSize: 11 }}>
                          <Paperclip size={11} style={{ verticalAlign: 'middle' }} /> {l.attachmentName}
                        </span>
                      )}
                      {l.channel === 'whatsapp' && l.providerMessageId?.startsWith('wamid.') && (
                        <div style={{ fontSize: 11, overflowWrap: 'anywhere', maxWidth: 260 }}>Meta message ID {l.providerMessageId}</div>
                      )}
                      {l.channel === 'whatsapp' && l.attachmentName && typeof l.metadata.documentStatus === 'string' && (
                        <div style={{ fontSize: 11 }}>
                          PDF · {l.metadata.documentStatus === 'sent' ? 'Accepted by Meta' : l.metadata.documentStatus}
                          {typeof l.metadata.documentError === 'string' && ` · ${l.metadata.documentError}`}
                        </div>
                      )}
                      {l.errorMessage && (
                        <div style={{ fontSize: 11.5, color: 'var(--red)' }}>
                          <XCircle size={11} style={{ verticalAlign: 'middle' }} /> {l.errorMessage}
                        </div>
                      )}
                    </td>
                    <td>
                      <span className={`badge ${statusBadgeClass(l.status)}`}>{deliveryStatusLabel(l)}</span>
                      {l.readAt && (
                        <div className="faint" style={{ fontSize: 10.5 }}>
                          Read {new Date(l.readAt).toLocaleTimeString()}
                        </div>
                      )}
                    </td>
                    <td style={{ textAlign: 'right', paddingRight: 14 }}>
                      {l.status === 'failed' && canManage && !l.providerMessageId && l.attempts < l.maxAttempts && (
                        <button type="button" className="btn btn-secondary btn-sm" disabled={retryMut.isPending} onClick={() => retryMut.mutate(l.id)}>
                          <RefreshCw size={12} /> Retry
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {logs.length === 0 && (
                  <tr>
                    <td colSpan={5} style={{ textAlign: 'center', padding: 24 }} className="muted">
                      No notification deliveries logged yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

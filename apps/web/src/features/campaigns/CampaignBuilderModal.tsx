import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, Monitor, RefreshCw, Send, Smartphone, Sparkles, Users, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  CAMPAIGN_LAYOUT_STYLES,
  CAMPAIGN_MERGE_VARIABLES,
  DEFAULT_CAMPAIGN_AUDIENCE,
  type CampaignAudienceFilterDto,
  type CampaignAudiencePreviewDto,
  type CampaignLayoutStyle,
  type CampaignSenderProfileDto,
  type CampaignTemplateDto,
  type EmailCampaignDto,
} from '@crm-studio/shared';
import { DatePicker } from '../../components/DatePicker.js';
import { RichTextEditor } from '../../components/RichTextEditor.js';
import { useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';

export function CampaignBuilderModal({
  initialCampaign,
  initialTemplate,
  senders,
  templates,
  onClose,
}: {
  initialCampaign: EmailCampaignDto | null;
  initialTemplate: CampaignTemplateDto | null;
  senders: CampaignSenderProfileDto[];
  templates: CampaignTemplateDto[];
  onClose: () => void;
}) {
  const { can } = useAuth();
  const canSend = can('campaigns:send');
  const { toast } = useToast();
  const qc = useQueryClient();

  const [campaignId, setCampaignId] = useState<string | null>(initialCampaign?.id ?? null);
  const [name, setName] = useState(initialCampaign?.name || initialTemplate?.name || 'New Email Campaign');
  const [subject, setSubject] = useState(initialCampaign?.subject || initialTemplate?.subject || 'Monthly update from {{workspace_name}}');
  const [previewText, setPreviewText] = useState(initialCampaign?.previewText || initialTemplate?.previewText || '');
  const [senderProfileId, setSenderProfileId] = useState<string>(
    initialCampaign?.senderProfileId || senders.find(s => s.isDefault)?.id || senders[0]?.id || '',
  );
  const [templateId, setTemplateId] = useState<string>(initialCampaign?.templateId || initialTemplate?.id || '');
  const [layoutStyle, setLayoutStyle] = useState<CampaignLayoutStyle>(initialCampaign?.layoutStyle || initialTemplate?.layoutStyle || 'simple');
  const [bodyHtml, setBodyHtml] = useState(
    initialCampaign?.bodyHtml ||
      initialTemplate?.bodyHtml ||
      '<p style="margin:0 0 16px;">Hi {{first_name}},</p><p style="margin:0 0 16px;">Write your message here…</p>',
  );
  const [audience, setAudience] = useState<CampaignAudienceFilterDto>(initialCampaign?.audience ?? DEFAULT_CAMPAIGN_AUDIENCE);
  const [manualEmailInput, setManualEmailInput] = useState((initialCampaign?.audience.manualEmails ?? []).join(', '));
  const [trackOpens, setTrackOpens] = useState(initialCampaign?.trackOpens ?? true);
  const [trackClicks, setTrackClicks] = useState(initialCampaign?.trackClicks ?? true);

  const [previewDevice, setPreviewDevice] = useState<'desktop' | 'mobile'>('desktop');
  const [previewHtml, setPreviewHtml] = useState('');
  const [previewSubject, setPreviewSubject] = useState('');

  const [showTestBox, setShowTestBox] = useState(false);
  const [testEmail, setTestEmail] = useState('');
  const [showScheduleBox, setShowScheduleBox] = useState(false);
  const [scheduleDate, setScheduleDate] = useState(() => new Date(Date.now() + 86_400_000).toISOString().slice(0, 10));
  const [scheduleTime, setScheduleTime] = useState('09:00');

  const audienceQuery = useQuery({
    queryKey: ['campaigns', 'audience-preview', audience],
    queryFn: () =>
      apiFetch<{ preview: CampaignAudiencePreviewDto }>('/api/v1/campaigns/audience/preview', {
        method: 'POST',
        body: JSON.stringify(audience),
      }),
  });

  const refreshPreview = useMutation({
    mutationFn: () =>
      apiFetch<{ subject: string; html: string }>('/api/v1/campaigns/preview-draft', {
        method: 'POST',
        body: JSON.stringify({
          subject,
          previewText,
          bodyHtml,
          layoutStyle,
          senderProfileId: senderProfileId || null,
        }),
      }),
    onSuccess: res => {
      setPreviewSubject(res.subject);
      setPreviewHtml(res.html);
    },
  });

  useEffect(() => {
    const t = setTimeout(() => {
      refreshPreview.mutate();
    }, 280);
    return () => clearTimeout(t);
  }, [subject, previewText, bodyHtml, layoutStyle, senderProfileId]);

  async function saveDraftInternal(): Promise<EmailCampaignDto> {
    const payload = {
      name: name.trim(),
      subject: subject.trim(),
      previewText: previewText.trim(),
      senderProfileId: senderProfileId || null,
      templateId: templateId || null,
      bodyHtml,
      bodyText: '',
      layoutStyle,
      audience,
      trackOpens,
      trackClicks,
    };
    const res = campaignId
      ? await apiFetch<{ campaign: EmailCampaignDto }>(`/api/v1/campaigns/${campaignId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        })
      : await apiFetch<{ campaign: EmailCampaignDto }>('/api/v1/campaigns', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
    setCampaignId(res.campaign.id);
    void qc.invalidateQueries({ queryKey: ['campaigns'] });
    return res.campaign;
  }

  const saveMut = useMutation({
    mutationFn: saveDraftInternal,
    onSuccess: () => {
      toast('Campaign draft saved');
    },
    onError: (err: Error) => toast(err.message),
  });

  const sendTestMut = useMutation({
    mutationFn: async () => {
      const saved = await saveDraftInternal();
      return apiFetch<{ ok: boolean }>(`/api/v1/campaigns/${saved.id}/test`, {
        method: 'POST',
        body: JSON.stringify({ toEmail: testEmail.trim() }),
      });
    },
    onSuccess: () => {
      toast(`Test email sent to ${testEmail.trim()}`);
      setShowTestBox(false);
    },
    onError: (err: Error) => toast(err.message),
  });

  const sendNowMut = useMutation({
    mutationFn: async () => {
      const saved = await saveDraftInternal();
      return apiFetch<{ campaign: EmailCampaignDto }>(`/api/v1/campaigns/${saved.id}/send`, { method: 'POST' });
    },
    onSuccess: res => {
      void qc.invalidateQueries({ queryKey: ['campaigns'] });
      toast(`Campaign "${res.campaign.name}" dispatched (${res.campaign.sentCount} sent)`);
      onClose();
    },
    onError: (err: Error) => toast(err.message),
  });

  const scheduleMut = useMutation({
    mutationFn: async () => {
      const saved = await saveDraftInternal();
      const iso = new Date(`${scheduleDate}T${scheduleTime || '09:00'}:00Z`).toISOString();
      return apiFetch<{ campaign: EmailCampaignDto }>(`/api/v1/campaigns/${saved.id}/schedule`, {
        method: 'POST',
        body: JSON.stringify({ scheduledAt: iso }),
      });
    },
    onSuccess: res => {
      void qc.invalidateQueries({ queryKey: ['campaigns'] });
      toast(`Campaign scheduled for ${res.campaign.scheduledAt?.slice(0, 16).replace('T', ' ')} UTC`);
      onClose();
    },
    onError: (err: Error) => toast(err.message),
  });

  function applyTemplate(tplId: string) {
    setTemplateId(tplId);
    const tpl = templates.find(t => t.id === tplId);
    if (!tpl) return;
    setSubject(tpl.subject);
    setPreviewText(tpl.previewText);
    setBodyHtml(tpl.bodyHtml);
    setLayoutStyle(tpl.layoutStyle);
  }

  function syncManualEmails(raw: string) {
    setManualEmailInput(raw);
    const emails = raw
      .split(/[\s,;]+/)
      .map(s => s.trim())
      .filter(s => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s));
    setAudience(prev => ({ ...prev, manualEmails: emails }));
  }

  const audPreview = audienceQuery.data?.preview;

  return (
    <div className="modal-wrap">
      <div className="scrim" onClick={onClose} />
      <div className="modal fx-modal" style={{ width: 'min(1220px, 96vw)', height: '92vh', display: 'flex', flexDirection: 'column' }}>
        <div className="row" style={{ padding: '12px 18px', borderBottom: '1px solid var(--border)', gap: 10 }}>
          <Sparkles size={16} style={{ color: 'var(--accent)' }} />
          <strong style={{ fontSize: 15.5 }}>{campaignId ? 'Edit Campaign' : 'Create Email Campaign'}</strong>
          {audPreview && (
            <span className="badge blue">
              <Users size={11} /> {audPreview.deliverableCount} deliverable recipient{audPreview.deliverableCount === 1 ? '' : 's'}
            </span>
          )}
          <span className="sp" />
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => saveMut.mutate()} disabled={saveMut.isPending}>
            Save Draft
          </button>
          <button type="button" className="ibtn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.1fr) minmax(0, 0.9fr)', flex: 1, minHeight: 0, overflow: 'hidden' }}>
          {/* Left Pane: Composer & Segmentation */}
          <div className="col" style={{ padding: 16, gap: 14, overflowY: 'auto', borderRight: '1px solid var(--border)' }}>
            <div className="grid2" style={{ gap: 10 }}>
              <div className="field">
                <label className="label">Campaign Name *</label>
                <input className="input" value={name} onChange={e => setName(e.target.value)} placeholder="e.g. December Product Update" />
              </div>
              <div className="field">
                <label className="label">Sender Profile</label>
                <select className="input" value={senderProfileId} onChange={e => setSenderProfileId(e.target.value)}>
                  <option value="">Workspace Default / Auto</option>
                  {senders.map(s => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.fromEmail})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid2" style={{ gap: 10 }}>
              <div className="field">
                <label className="label">Email Subject *</label>
                <input className="input" value={subject} onChange={e => setSubject(e.target.value)} />
              </div>
              <div className="field">
                <label className="label">Preheader / Preview Text</label>
                <input className="input" value={previewText} onChange={e => setPreviewText(e.target.value)} placeholder="Shown in inbox snippet…" />
              </div>
            </div>

            <div className="grid2" style={{ gap: 10 }}>
              <div className="field">
                <label className="label">Starter Template</label>
                <select className="input" value={templateId} onChange={e => applyTemplate(e.target.value)}>
                  <option value="">— Custom Content —</option>
                  {templates.map(t => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label className="label">Email Layout Style</label>
                <select className="input" value={layoutStyle} onChange={e => setLayoutStyle(e.target.value as CampaignLayoutStyle)}>
                  {CAMPAIGN_LAYOUT_STYLES.map(st => (
                    <option key={st} value={st}>
                      {st === 'simple' ? 'Simple (Tally Minimal)' : st === 'branded' ? 'Branded Card' : 'Plain Letter'}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Audience Segmentation */}
            <div className="panel" style={{ padding: 12, background: 'var(--surface-2)' }}>
              <div className="row" style={{ marginBottom: 8 }}>
                <strong style={{ fontSize: 13 }}>Audience Segmentation</strong>
                <span className="sp" />
                {audPreview && (
                  <span className="faint" style={{ fontSize: 11.5 }}>
                    {audPreview.deliverableCount} deliverable · {audPreview.suppressedCount} suppressed · {audPreview.optedOutCount} opted out
                  </span>
                )}
              </div>

              <div className="grid2" style={{ gap: 8 }}>
                <div className="field">
                  <label className="label">Target Source</label>
                  <select
                    className="input"
                    value={audience.source}
                    onChange={e => setAudience(p => ({ ...p, source: e.target.value as CampaignAudienceFilterDto['source'] }))}
                  >
                    <option value="customers">CRM Customers &amp; Contacts</option>
                    <option value="leads">Pipeline Leads</option>
                    <option value="customers_and_leads">Customers + Leads</option>
                    <option value="manual">Manual Email List Only</option>
                  </select>
                </div>

                {(audience.source === 'customers' || audience.source === 'customers_and_leads') && (
                  <div className="field">
                    <label className="label">Customer Type</label>
                    <select
                      className="input"
                      value={audience.customerTypes[0] ?? ''}
                      onChange={e =>
                        setAudience(p => ({
                          ...p,
                          customerTypes: e.target.value ? [e.target.value as 'company' | 'individual'] : [],
                        }))
                      }
                    >
                      <option value="">All (Companies &amp; Individuals)</option>
                      <option value="company">Companies only</option>
                      <option value="individual">Individuals only</option>
                    </select>
                  </div>
                )}
              </div>

              {(audience.source === 'customers' || audience.source === 'customers_and_leads') && (
                <div className="row" style={{ gap: 12, marginTop: 8, flexWrap: 'wrap', fontSize: 12 }}>
                  <label className="row" style={{ gap: 5 }}>
                    <input
                      type="checkbox"
                      checked={audience.includeCustomerEmail}
                      onChange={e => setAudience(p => ({ ...p, includeCustomerEmail: e.target.checked }))}
                    />
                    Include primary customer email
                  </label>
                  <label className="row" style={{ gap: 5 }}>
                    <input type="checkbox" checked={audience.includeContacts} onChange={e => setAudience(p => ({ ...p, includeContacts: e.target.checked }))} />
                    Include contact emails
                  </label>
                  <label className="row" style={{ gap: 5 }}>
                    <input type="checkbox" checked={audience.onlyEmailOptIn} onChange={e => setAudience(p => ({ ...p, onlyEmailOptIn: e.target.checked }))} />
                    Respect contact email opt-in
                  </label>
                </div>
              )}

              <div className="field" style={{ marginTop: 8 }}>
                <label className="label">Additional / Manual Emails (comma-separated)</label>
                <input
                  className="input"
                  value={manualEmailInput}
                  onChange={e => syncManualEmails(e.target.value)}
                  placeholder="vip@client.com, partner@studio.com"
                />
              </div>
            </div>

            {/* Rich Body Editor + Campaign Merge Tokens */}
            <div className="field">
              <div className="row" style={{ marginBottom: 6, flexWrap: 'wrap', gap: 6 }}>
                <label className="label" style={{ margin: 0 }}>
                  Email Content
                </label>
                <span className="sp" />
                {CAMPAIGN_MERGE_VARIABLES.map(v => (
                  <button
                    key={v}
                    type="button"
                    className="badge"
                    style={{ cursor: 'pointer', border: 'none', fontSize: 11 }}
                    onClick={() => setBodyHtml(prev => `${prev}<p>{{${v}}}</p>`)}
                    title={`Insert {{${v}}}`}
                  >
                    {`{{${v}}}`}
                  </button>
                ))}
              </div>
              <RichTextEditor value={bodyHtml} onChange={setBodyHtml} minHeight={210} showMergeFields={false} />
            </div>

            <div className="row" style={{ gap: 14, flexWrap: 'wrap', fontSize: 12.5 }}>
              <label className="row" style={{ gap: 6 }}>
                <input type="checkbox" checked={trackOpens} onChange={e => setTrackOpens(e.target.checked)} />
                Track opens (1×1 pixel)
              </label>
              <label className="row" style={{ gap: 6 }}>
                <input type="checkbox" checked={trackClicks} onChange={e => setTrackClicks(e.target.checked)} />
                Track link clicks (signed redirect)
              </label>
            </div>
          </div>

          {/* Right Pane: Live Sandboxed Preview */}
          <div className="col" style={{ background: 'var(--surface-2)', minHeight: 0 }}>
            <div className="row" style={{ padding: '10px 14px', borderBottom: '1px solid var(--border)', gap: 8 }}>
              <span className="faint" style={{ fontSize: 12, fontWeight: 600 }}>
                Live Preview
              </span>
              <span className="trunc muted" style={{ fontSize: 12, maxWidth: 260 }}>
                {previewSubject || subject}
              </span>
              <span className="sp" />
              <div className="seg">
                <button type="button" className={previewDevice === 'desktop' ? 'on' : ''} onClick={() => setPreviewDevice('desktop')}>
                  <Monitor size={12} /> Desktop
                </button>
                <button type="button" className={previewDevice === 'mobile' ? 'on' : ''} onClick={() => setPreviewDevice('mobile')}>
                  <Smartphone size={12} /> Mobile
                </button>
              </div>
              <button type="button" className="ibtn ibtn-xs" onClick={() => refreshPreview.mutate()} title="Refresh preview">
                <RefreshCw size={12} />
              </button>
            </div>

            <div style={{ flex: 1, padding: 14, overflow: 'auto', display: 'flex', justifyContent: 'center' }}>
              <iframe
                title="Campaign Email Preview"
                sandbox=""
                srcDoc={previewHtml || '<p style="font-family:sans-serif;padding:24px;color:#666">Rendering preview…</p>'}
                style={{
                  width: previewDevice === 'mobile' ? 375 : '100%',
                  maxWidth: 640,
                  height: '100%',
                  minHeight: 420,
                  border: '1px solid var(--border)',
                  borderRadius: 10,
                  background: '#ffffff',
                }}
              />
            </div>
          </div>
        </div>

        {/* Footer Dispatch Bar */}
        <div className="row" style={{ padding: '12px 18px', borderTop: '1px solid var(--border)', gap: 8, flexWrap: 'wrap' }}>
          {showTestBox && (
            <div className="row" style={{ gap: 6 }}>
              <input
                type="email"
                className="input"
                style={{ width: 220, height: 32 }}
                placeholder="Send test email to…"
                value={testEmail}
                onChange={e => setTestEmail(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={sendTestMut.isPending || !testEmail.trim()}
                onClick={() => sendTestMut.mutate()}
              >
                Send Test
              </button>
            </div>
          )}

          {showScheduleBox && (
            <div className="row" style={{ gap: 6 }}>
              <div style={{ width: 155 }}>
                <DatePicker value={scheduleDate} onChange={setScheduleDate} presets="default" />
              </div>
              <input type="time" className="input" style={{ width: 105, height: 32 }} value={scheduleTime} onChange={e => setScheduleTime(e.target.value)} />
              <button type="button" className="btn btn-primary btn-sm" disabled={scheduleMut.isPending} onClick={() => scheduleMut.mutate()}>
                Confirm Schedule
              </button>
            </div>
          )}

          <span className="sp" />

          {canSend && (
            <>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowTestBox(v => !v)}>
                Send Test
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowScheduleBox(v => !v)}>
                <CalendarClock size={13} /> Schedule
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={sendNowMut.isPending || (audPreview?.deliverableCount ?? 0) === 0}
                onClick={() => sendNowMut.mutate()}
              >
                <Send size={13} /> Send Now ({audPreview?.deliverableCount ?? 0})
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

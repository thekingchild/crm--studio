import { hashKey, keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, Monitor, Send, Smartphone, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  CAMPAIGN_LAYOUT_STYLES,
  ALL_GROUP,
  type CampaignListDto,
  DEFAULT_CAMPAIGN_AUDIENCE,
  hasCampaignContent,
  MAX_MANUAL_CAMPAIGN_EMAILS,
  type CampaignAudienceFilterDto,
  type CampaignAudiencePreviewDto,
  type CampaignLayoutStyle,
  type CampaignSenderProfileDto,
  type CampaignTemplateDto,
  type CustomerGroupDto,
  type EmailCampaignDto,
  type LeadStageDto,
} from '@crm-studio/shared';
import { DatePicker } from '../../components/DatePicker.js';
import { CampaignBlocks, readBlocks, writeBlocks, validBlocks } from './CampaignBlocks.js';
import { useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';

const STEPS = ['Audience', 'Message', 'Review'] as const;
type Step = (typeof STEPS)[number];
type CampaignAction = 'save' | 'test' | 'send' | 'schedule';

function useDebouncedValue<T>(value: T, milliseconds = 300): T {
  const [current, setCurrent] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setCurrent(value), milliseconds);
    return () => window.clearTimeout(timer);
  }, [value, milliseconds]);
  return current;
}

function parseManualEmails(input: string) {
  const tokens = input.split(/[\s,;]+/).filter(Boolean);
  const valid = tokens.map(email => email.toLowerCase()).filter(email => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
  const addresses = [...new Set(valid)];
  return { addresses, invalid: tokens.length - valid.length, duplicates: valid.length - addresses.length };
}

function localScheduleFields(iso?: string | null) {
  const date = iso ? new Date(iso) : new Date();
  if (!iso) {
    date.setDate(date.getDate() + 1);
    date.setHours(9, 0, 0, 0);
  }
  const two = (n: number) => String(n).padStart(2, '0');
  return {
    day: `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`,
    time: `${two(date.getHours())}:${two(date.getMinutes())}`,
  };
}

export function CampaignBuilderModal({
  initialCampaign,
  lists,
  listOnly,
  initialList,
  initialTemplate,
  senders,
  templates,
  onClose,
}: {
  lists: CampaignListDto[];
  listOnly: boolean;
  initialList: CampaignListDto | null;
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
  const [step, setStep] = useState<Step>('Audience');
  const [savedCampaign, setSavedCampaign] = useState(initialCampaign);
  const [name, setName] = useState(initialCampaign?.name ?? initialTemplate?.name ?? '');
  const [subject, setSubject] = useState(initialCampaign?.subject ?? initialTemplate?.subject ?? '');
  const [previewText, setPreviewText] = useState(initialCampaign?.previewText ?? initialTemplate?.previewText ?? '');
  const defaultSender = senders.find(sender => sender.isActive && sender.isDefault) ?? senders.find(sender => sender.isActive);
  const [senderProfileId, setSenderProfileId] = useState(initialCampaign?.senderProfileId ?? defaultSender?.id ?? '');
  const [templateId, setTemplateId] = useState(initialCampaign?.templateId ?? initialTemplate?.id ?? '');
  const [layoutStyle, setLayoutStyle] = useState<CampaignLayoutStyle>(initialCampaign?.layoutStyle ?? initialTemplate?.layoutStyle ?? 'simple');
  const [blocks, setBlocks] = useState(() => readBlocks(initialCampaign?.bodyHtml ?? initialTemplate?.bodyHtml ?? ''));
  const bodyHtml = useMemo(() => writeBlocks(blocks), [blocks]);
  const [segment, setSegment] = useState<CampaignAudienceFilterDto>(initialCampaign?.audience ?? initialList?.audience ?? DEFAULT_CAMPAIGN_AUDIENCE);
  const [manualInput, setManualInput] = useState(segment.manualEmails.join(', '));
  const [trackOpens, setTrackOpens] = useState(initialCampaign?.trackOpens ?? defaultSender?.trackOpensDefault ?? true);
  const [trackClicks, setTrackClicks] = useState(initialCampaign?.trackClicks ?? defaultSender?.trackClicksDefault ?? true);
  const [previewDevice, setPreviewDevice] = useState<'desktop' | 'mobile'>('desktop');
  const [sampleEmail, setSampleEmail] = useState('');
  const [testEmail, setTestEmail] = useState('');
  const [testSentTo, setTestSentTo] = useState('');
  const [delivery, setDelivery] = useState<'now' | 'scheduled'>(initialCampaign?.status === 'scheduled' ? 'scheduled' : 'now');
  const [schedule, setSchedule] = useState(() => localScheduleFields(initialCampaign?.scheduledAt));
  const [actionError, setActionError] = useState('');

  const manual = useMemo(() => parseManualEmails(manualInput), [manualInput]);
  const audience = useMemo(() => ({ ...segment, manualEmails: manual.addresses }), [segment, manual]);
  const debouncedAudience = useDebouncedValue(audience);
  const validManual = manual.invalid === 0 && manual.addresses.length <= MAX_MANUAL_CAMPAIGN_EMAILS;
  const usesCustomers = audience.source === 'customers' || audience.source === 'customers_and_leads';
  const usesLeads = audience.source === 'leads' || audience.source === 'customers_and_leads';

  const groupsQuery = useQuery({
    queryKey: ['crm-customer-groups'],
    queryFn: () => apiFetch<{ groups: CustomerGroupDto[] }>('/api/v1/customer-groups'),
    enabled: usesCustomers && can('customers:read'),
  });
  const stagesQuery = useQuery({
    queryKey: ['crm-leads-pipeline'],
    queryFn: () => apiFetch<{ stages: LeadStageDto[] }>('/api/v1/leads/pipeline'),
    enabled: usesLeads && can('leads:read'),
  });
  const audienceQuery = useQuery({
    queryKey: ['campaigns', 'audience-preview', debouncedAudience],
    queryFn: () =>
      apiFetch<{ preview: CampaignAudiencePreviewDto }>('/api/v1/campaigns/audience/preview', {
        method: 'POST',
        body: JSON.stringify(debouncedAudience),
      }),
    enabled: validManual && (audience.source !== 'manual' || manual.addresses.length > 0),
  });
  const audiencePreview = validManual && audience === debouncedAudience ? audienceQuery.data?.preview : undefined;
  const sample = audiencePreview?.sample.find(recipient => recipient.email === sampleEmail) ?? audiencePreview?.sample[0];

  const message = useMemo(
    () => ({
      subject,
      previewText,
      bodyHtml,
      layoutStyle,
      senderProfileId: senderProfileId || null,
      ...(sample ? { sampleRecipient: { email: sample.email, name: sample.name, companyName: sample.companyName } } : {}),
    }),
    [subject, previewText, bodyHtml, layoutStyle, senderProfileId, sample],
  );
  const previewMessage = useDebouncedValue(message);
  const previewQuery = useQuery({
    queryKey: ['campaigns', 'draft-preview', previewMessage],
    queryFn: () =>
      apiFetch<{ subject: string; html: string }>('/api/v1/campaigns/preview-draft', {
        method: 'POST',
        body: JSON.stringify(previewMessage),
      }),
    enabled: step !== 'Audience' && hasCampaignContent(bodyHtml),
    placeholderData: keepPreviousData,
  });
  const readinessQuery = useQuery({
    queryKey: ['campaigns', 'dispatch-readiness', senderProfileId],
    queryFn: () => {
      const query = senderProfileId ? `?senderId=${encodeURIComponent(senderProfileId)}` : '';
      return apiFetch<{ sender: { fromName: string; fromEmail: string; replyTo: string } }>(`/api/v1/campaigns/dispatch-readiness${query}`);
    },
    enabled: step === 'Review' && canSend,
  });

  const contentValid = Boolean(name.trim() && subject.trim() && hasCampaignContent(bodyHtml));
  const canSave = contentValid && validManual && validBlocks(blocks);
  const localTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const scheduledTime = schedule.day && schedule.time ? new Date(`${schedule.day}T${schedule.time}:00`) : null;
  const scheduleValid = Boolean(scheduledTime && scheduledTime.getTime() > Date.now());

  const action = useMutation({
    mutationFn: async (intent: CampaignAction) => {
      const payload = {
        name: name.trim(),
        subject: subject.trim(),
        previewText: previewText.trim(),
        senderProfileId: senderProfileId || null,
        templateId: templateId || null,
        layoutStyle,
        bodyHtml,
        audience,
        trackOpens,
        trackClicks,
      };
      const unchanged =
        savedCampaign && Object.entries(payload).every(([key, value]) => JSON.stringify(value) === JSON.stringify(savedCampaign[key as keyof typeof payload]));
      const saved = unchanged
        ? { campaign: savedCampaign }
        : await apiFetch<{ campaign: EmailCampaignDto }>(savedCampaign ? `/api/v1/campaigns/${savedCampaign.id}` : '/api/v1/campaigns', {
            method: savedCampaign ? 'PATCH' : 'POST',
            body: JSON.stringify(payload),
          });
      setSavedCampaign(saved.campaign);
      void qc.invalidateQueries({ queryKey: ['campaigns', 'list'] });
      void qc.invalidateQueries({ queryKey: ['campaigns', 'overview'] });
      if (intent === 'save') return saved.campaign;
      const path = `/api/v1/campaigns/${saved.campaign.id}/${intent}`;
      if (intent === 'test') {
        const res = await apiFetch<{ ok: boolean; messageId?: string; error?: string }>(path, {
          method: 'POST',
          body: JSON.stringify({ toEmail: testEmail.trim() }),
        });
        if (!res.ok) throw new Error(res.error || 'The sender rejected the test email.');
        return saved.campaign;
      }
      const result = await apiFetch<{ campaign: EmailCampaignDto }>(path, {
        method: 'POST',
        body: JSON.stringify({
          reviewToken: audiencePreview?.reviewToken,
          ...(intent === 'schedule' && scheduledTime ? { scheduledAt: scheduledTime.toISOString() } : {}),
        }),
      });
      return result.campaign;
    },
    onMutate: () => setActionError(''),
    onSuccess: (campaign, intent) => {
      void qc.invalidateQueries({ queryKey: ['campaigns'] });
      setSavedCampaign(campaign);
      if (intent === 'save') toast('Campaign draft saved');
      else if (intent === 'test') {
        setTestSentTo(testEmail.trim());
        toast('Test email accepted by sender');
      } else {
        toast(
          campaign.status === 'scheduled'
            ? campaign.startedAt
              ? `${campaign.sentCount} sent. Remaining batches are scheduled.`
              : 'Campaign scheduled'
            : `Campaign ${campaign.status} · ${campaign.sentCount} sent, ${campaign.failedCount} failed, ${campaign.skippedCount} skipped`,
        );
        onClose();
      }
    },
    onError: (error: Error) => {
      setActionError(error.message);
      if (error.message.includes('audience changed')) void audienceQuery.refetch();
    },
  });

  function applyTemplate(id: string) {
    setTemplateId(id);
    const template = templates.find(option => option.id === id);
    if (!template) return;
    setSubject(template.subject);
    setPreviewText(template.previewText);
    setBlocks(readBlocks(template.bodyHtml));
    setLayoutStyle(template.layoutStyle);
  }

  function goToStep(next: Step) {
    setActionError('');
    setStep(next);
    if (next === 'Review' && validManual && (usesCustomers || usesLeads || manual.addresses.length > 0)) void audienceQuery.refetch();
  }

  const ready = readinessQuery.isSuccess && !readinessQuery.isFetching;
  const reviewed = Boolean(audiencePreview?.reviewToken && audiencePreview.deliverableCount > 0 && !audienceQuery.isFetching);
  const canDispatch = canSave && ready && reviewed && (delivery === 'now' || scheduleValid);
  const [listName, setListName] = useState('');
  const saveList = useMutation({
    mutationFn: () => apiFetch('/api/v1/campaigns/lists', { method: 'POST', body: JSON.stringify({ name: listName, audience }) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['campaigns', 'lists'] });
      toast('List saved');
      onClose();
    },
    onError: (err: Error) => setActionError(err.message),
  });
  const blocked = action.isPending || saveList.isPending;
  const eligible = audiencePreview?.deliverableCount ?? 0;

  return (
    <div className="modal-wrap campaign-builder-wrap">
      <div
        className="scrim"
        onClick={() => {
          if (!blocked) onClose();
        }}
      />
      <section className="modal fx-modal campaign-builder" role="dialog" aria-modal="true" aria-labelledby="campaign-builder-title">
        <div className="modal-h">
          <h2 id="campaign-builder-title">{listOnly ? 'Create campaign list' : savedCampaign ? 'Edit campaign' : 'Create email campaign'}</h2>
          <button type="button" className="ibtn" onClick={onClose} disabled={blocked} aria-label="Close campaign builder">
            <X size={16} />
          </button>
        </div>
        {!listOnly && (
          <nav className="tabs campaign-steps" aria-label="Campaign creation steps">
            {STEPS.map(item => (
              <button
                key={item}
                type="button"
                className={`tab ${step === item ? 'on' : ''}`}
                aria-current={step === item ? 'step' : undefined}
                disabled={blocked}
                onClick={() => goToStep(item)}
              >
                {item}
              </button>
            ))}
          </nav>
        )}

        <div className={`modal-b campaign-builder-body ${step !== 'Audience' ? 'campaign-with-preview' : ''}`}>
          <div className="col" style={{ gap: 14 }}>
            {step === 'Audience' && (
              <>
                {listOnly ? (
                  <label className="field">
                    <span className="label">List name</span>
                    <input className="input" maxLength={80} value={listName} onChange={e => setListName(e.target.value)} />
                  </label>
                ) : (
                  <label className="field">
                    <span className="label">Campaign list</span>
                    <select
                      className="input"
                      disabled={blocked}
                      value={lists.find(list => hashKey([list.audience]) === hashKey([audience]))?.id ?? ''}
                      onChange={e => {
                        const list = lists.find(item => item.id === e.target.value);
                        if (list) {
                          setSegment(list.audience);
                          setManualInput(list.audience.manualEmails.join(', '));
                        }
                      }}
                    >
                      <option value="" disabled>
                        Custom audience
                      </option>
                      {lists.map(list => (
                        <option key={list.id} value={list.id}>
                          {list.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label className="field">
                  <span className="label">Audience source</span>
                  <select
                    className="input"
                    value={audience.source}
                    disabled={blocked}
                    onChange={e => setSegment(previous => ({ ...previous, source: e.target.value as CampaignAudienceFilterDto['source'] }))}
                  >
                    <option value="manual">Manual email list</option>
                    <option value="customers">CRM customers and contacts</option>
                    <option value="leads">Pipeline leads</option>
                    <option value="customers_and_leads">Customers and leads</option>
                  </select>
                </label>
                {usesCustomers && (
                  <>
                    <div className="grid2">
                      <label className="field">
                        <span className="label">Customer type</span>
                        <select
                          className="input"
                          value={audience.customerTypes[0] ?? ''}
                          onChange={e => {
                            const type = e.target.value as '' | 'company' | 'individual';
                            setSegment(previous => ({ ...previous, customerTypes: type ? [type] : [] }));
                          }}
                        >
                          <option value="">All customer types</option>
                          <option value="company">Companies</option>
                          <option value="individual">Individuals</option>
                        </select>
                      </label>
                      {can('customers:read') && (
                        <div className="field">
                          <span className="label">Match any group</span>
                          <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
                            <button
                              type="button"
                              className={'btn btn-sm ' + (!audience.customerGroupIds.length ? 'btn-primary' : 'btn-secondary')}
                              onClick={() => setSegment({ ...segment, customerGroupIds: [] })}
                            >
                              All Group
                            </button>
                            {groupsQuery.data?.groups
                              .filter(g => g.id !== ALL_GROUP.id)
                              .map(group => (
                                <label className="row" key={group.id}>
                                  <input
                                    type="checkbox"
                                    checked={audience.customerGroupIds.includes(group.id)}
                                    onChange={e =>
                                      setSegment({
                                        ...segment,
                                        customerGroupIds: e.target.checked
                                          ? [...segment.customerGroupIds, group.id]
                                          : segment.customerGroupIds.filter(id => id !== group.id),
                                      })
                                    }
                                  />
                                  {group.name}
                                </label>
                              ))}
                          </div>
                        </div>
                      )}
                    </div>
                    <div className="row" style={{ flexWrap: 'wrap', gap: 12 }}>
                      <label className="row">
                        <input
                          type="checkbox"
                          checked={audience.includeCustomerEmail}
                          onChange={e => setSegment(previous => ({ ...previous, includeCustomerEmail: e.target.checked }))}
                        />{' '}
                        Include primary customer email
                      </label>
                      <label className="row">
                        <input
                          type="checkbox"
                          checked={audience.includeContacts}
                          onChange={e => setSegment(previous => ({ ...previous, includeContacts: e.target.checked }))}
                        />{' '}
                        Include contact emails
                      </label>
                    </div>
                  </>
                )}
                {usesLeads && (
                  <div className="grid2">
                    {can('leads:read') && (
                      <label className="field">
                        <span className="label">Lead stage</span>
                        <select
                          className="input"
                          value={audience.leadStageIds[0] ?? ''}
                          onChange={e => setSegment(previous => ({ ...previous, leadStageIds: e.target.value ? [e.target.value] : [] }))}
                        >
                          <option value="">All stages</option>
                          {stagesQuery.data?.stages.map(stage => (
                            <option key={stage.id} value={stage.id}>
                              {stage.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <label className="field">
                      <span className="label">Lead status</span>
                      <select
                        className="input"
                        value={audience.leadStatuses.length === 1 ? audience.leadStatuses[0] : ''}
                        onChange={e => {
                          const status = e.target.value as '' | 'open' | 'won' | 'lost';
                          setSegment(previous => ({ ...previous, leadStatuses: status ? [status] : [] }));
                        }}
                      >
                        <option value="">All lead statuses</option>
                        <option value="open">Open</option>
                        <option value="won">Won</option>
                        <option value="lost">Lost</option>
                      </select>
                    </label>
                  </div>
                )}
                <label className="field">
                  <span className="label">{audience.source === 'manual' ? 'Recipient emails' : 'Additional recipient emails'}</span>
                  <textarea
                    className="input"
                    rows={4}
                    value={manualInput}
                    onChange={e => setManualInput(e.target.value)}
                    placeholder="One address per line, or separate addresses with commas"
                    aria-invalid={!validManual}
                  />
                </label>
                {manual.invalid > 0 && (
                  <p role="alert">
                    Fix {manual.invalid} invalid email {manual.invalid === 1 ? 'address' : 'addresses'}.
                  </p>
                )}
                {manual.addresses.length > MAX_MANUAL_CAMPAIGN_EMAILS && (
                  <p role="alert">A manual list can contain up to {MAX_MANUAL_CAMPAIGN_EMAILS} addresses.</p>
                )}
                {manual.duplicates > 0 && (
                  <p className="muted">
                    {manual.duplicates} duplicate {manual.duplicates === 1 ? 'address will' : 'addresses will'} be counted once.
                  </p>
                )}
                <label className="row">
                  <input
                    type="checkbox"
                    checked={audience.onlyEmailOptIn}
                    onChange={e => setSegment(previous => ({ ...previous, onlyEmailOptIn: e.target.checked }))}
                  />{' '}
                  Respect contact email opt-outs
                </label>
              </>
            )}

            {step === 'Message' && (
              <>
                <div className="grid2">
                  <label className="field">
                    <span className="label">Campaign name</span>
                    <input className="input" value={name} maxLength={160} onChange={e => setName(e.target.value)} placeholder="December product update" />
                  </label>
                  <label className="field">
                    <span className="label">Sender profile</span>
                    <select className="input" value={senderProfileId} onChange={e => setSenderProfileId(e.target.value)}>
                      <option value="">Default sender or workspace email</option>
                      {senders.map(sender => (
                        <option key={sender.id} value={sender.id} disabled={!sender.isActive}>
                          {sender.name} ({sender.fromEmail}){!sender.isActive ? ' · Inactive' : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <label className="field">
                  <span className="label">Subject</span>
                  <input className="input" value={subject} maxLength={220} onChange={e => setSubject(e.target.value)} />
                </label>
                <label className="field">
                  <span className="label">Inbox preview text</span>
                  <input className="input" value={previewText} maxLength={220} onChange={e => setPreviewText(e.target.value)} />
                </label>
                <div className="grid2">
                  <label className="field">
                    <span className="label">Starter template</span>
                    <select className="input" value={templateId} onChange={e => applyTemplate(e.target.value)}>
                      <option value="">Custom content</option>
                      {templates.map(template => (
                        <option key={template.id} value={template.id}>
                          {template.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span className="label">Layout</span>
                    <select className="input" value={layoutStyle} onChange={e => setLayoutStyle(e.target.value as CampaignLayoutStyle)}>
                      {CAMPAIGN_LAYOUT_STYLES.map(item => (
                        <option key={item} value={item}>
                          {item}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="field">
                  <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                    <span className="label">Message body</span>
                  </div>
                  <CampaignBlocks blocks={blocks} change={setBlocks} />
                </div>
                <div className="row" style={{ flexWrap: 'wrap', gap: 12 }}>
                  <label className="row">
                    <input type="checkbox" checked={trackOpens} onChange={e => setTrackOpens(e.target.checked)} /> Track opens
                  </label>
                  <label className="row">
                    <input type="checkbox" checked={trackClicks} onChange={e => setTrackClicks(e.target.checked)} /> Track link clicks
                  </label>
                </div>
              </>
            )}

            {step !== 'Message' && (
              <section className="panel campaign-audience-summary">
                <div className="row" style={{ gap: 8 }}>
                  <strong>Audience preview</strong>
                  <span className="sp" />
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={!validManual || audienceQuery.isFetching || blocked}
                    onClick={() => void audienceQuery.refetch()}
                  >
                    Refresh audience
                  </button>
                </div>
                {audiencePreview && (
                  <>
                    <p>
                      {audiencePreview.deliverableCount} eligible · {audiencePreview.suppressedCount} suppressed · {audiencePreview.optedOutCount} opted out
                    </p>
                    {audiencePreview.sample.length > 0 && (
                      <ul className="campaign-recipient-sample" aria-label="Sample eligible recipients">
                        {audiencePreview.sample.slice(0, 6).map(recipient => (
                          <li key={recipient.email}>{recipient.email}</li>
                        ))}
                      </ul>
                    )}
                  </>
                )}
                {audienceQuery.isError && <p role="alert">{audienceQuery.error.message}</p>}
                {!audiencePreview && !audienceQuery.isError && (
                  <p className="muted">
                    {!validManual
                      ? 'Correct the manual addresses first.'
                      : audience.source === 'manual' && !manual.addresses.length
                        ? 'Add recipients to preview the audience.'
                        : 'Checking eligibility…'}
                  </p>
                )}
              </section>
            )}

            {step === 'Review' && (
              <>
                <section className="panel campaign-audience-summary">
                  <strong>Sending identity</strong>
                  {readinessQuery.data && (
                    <p>
                      {readinessQuery.data.sender.fromName} &lt;{readinessQuery.data.sender.fromEmail}&gt;
                    </p>
                  )}
                  {readinessQuery.isError && <p role="alert">{readinessQuery.error.message}</p>}
                  {canSend && (
                    <div className="row campaign-test-fields">
                      <label className="field">
                        <span className="label">Test recipient</span>
                        <input
                          type="email"
                          className="input"
                          value={testEmail}
                          disabled={blocked}
                          onChange={e => {
                            setTestEmail(e.target.value);
                            setTestSentTo('');
                          }}
                          placeholder="you@example.com"
                        />
                      </label>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => action.mutate('test')}
                        disabled={!canSave || !ready || blocked || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(testEmail.trim())}
                      >
                        Send test email
                      </button>
                    </div>
                  )}
                  {testSentTo && <p role="status">Test email accepted for {testSentTo}.</p>}
                </section>
                {canSend && (
                  <section className="panel campaign-audience-summary">
                    <label className="field">
                      <span className="label">Delivery</span>
                      <select className="input" value={delivery} disabled={blocked} onChange={e => setDelivery(e.target.value as 'now' | 'scheduled')}>
                        <option value="now">Send now</option>
                        <option value="scheduled">Schedule for later</option>
                      </select>
                    </label>
                    {delivery === 'scheduled' && (
                      <div className="grid2">
                        <div className="field">
                          <span className="label">Send date</span>
                          <DatePicker value={schedule.day} onChange={day => setSchedule(previous => ({ ...previous, day }))} presets="default" />
                        </div>
                        <label className="field">
                          <span className="label">Send time ({localTimeZone})</span>
                          <input
                            type="time"
                            className="input"
                            value={schedule.time}
                            disabled={blocked}
                            onChange={e => setSchedule(previous => ({ ...previous, time: e.target.value }))}
                          />
                        </label>
                      </div>
                    )}
                    {delivery === 'scheduled' && !scheduleValid && <p role="alert">Choose a date and time in the future.</p>}
                  </section>
                )}
              </>
            )}
          </div>

          {step !== 'Audience' && (
            <section className="campaign-preview-pane" aria-label="Email preview">
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <strong>Email preview</strong>
                <span className="sp" />
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  aria-pressed={previewDevice === 'desktop'}
                  onClick={() => setPreviewDevice('desktop')}
                >
                  <Monitor size={12} /> Desktop
                </button>
                <button type="button" className="btn btn-secondary btn-sm" aria-pressed={previewDevice === 'mobile'} onClick={() => setPreviewDevice('mobile')}>
                  <Smartphone size={12} /> Mobile
                </button>
              </div>
              {sample && (
                <label className="field">
                  <span className="label">Preview as</span>
                  <select className="input" value={sample.email} onChange={e => setSampleEmail(e.target.value)}>
                    {audiencePreview?.sample.map(recipient => (
                      <option key={recipient.email} value={recipient.email}>
                        {recipient.email}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {previewQuery.isError && <p role="alert">{previewQuery.error.message}</p>}
              {previewQuery.data && hasCampaignContent(bodyHtml) ? (
                <>
                  <strong>{previewQuery.data.subject}</strong>
                  <iframe
                    title="Campaign email preview"
                    sandbox=""
                    srcDoc={previewQuery.data.html}
                    style={{ width: previewDevice === 'mobile' ? 'min(375px, 100%)' : '100%' }}
                  />
                </>
              ) : (
                <p className="muted">{hasCampaignContent(bodyHtml) ? 'Rendering the preview…' : 'Write a message to preview it.'}</p>
              )}
            </section>
          )}
        </div>

        {actionError && (
          <div className="campaign-action-feedback" role="alert">
            {actionError}
          </div>
        )}
        {!canSave && step === 'Review' && (
          <div className="campaign-action-feedback" role="status">
            Check the campaign name, subject, content blocks, links and recipient addresses.
          </div>
        )}
        {savedCampaign?.status === 'scheduled' && <div className="campaign-action-feedback">Saving edits returns this scheduled campaign to Draft.</div>}
        {listOnly ? (
          <div className="modal-f">
            <button className="btn btn-primary" disabled={blocked || !listName.trim() || !validManual} onClick={() => saveList.mutate()}>
              Save list
            </button>
          </div>
        ) : (
          <div className="modal-f" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-secondary btn-sm" disabled={!canSave || blocked} onClick={() => action.mutate('save')}>
              {blocked && action.variables === 'save' ? 'Saving…' : 'Save draft'}
            </button>
            <span className="sp" />
            {step !== 'Audience' && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => goToStep(step === 'Review' ? 'Message' : 'Audience')}
                disabled={blocked}
              >
                Back
              </button>
            )}
            {step !== 'Review' ? (
              <button type="button" className="btn btn-primary btn-sm" disabled={blocked} onClick={() => goToStep(step === 'Audience' ? 'Message' : 'Review')}>
                Continue to {step === 'Audience' ? 'message' : 'review'}
              </button>
            ) : (
              canSend && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={blocked || !canDispatch}
                  onClick={() => action.mutate(delivery === 'now' ? 'send' : 'schedule')}
                >
                  {delivery === 'now' ? <Send size={13} /> : <CalendarClock size={13} />}
                  {blocked ? 'Working…' : `${delivery === 'now' ? 'Send to' : 'Schedule for'} ${eligible} ${eligible === 1 ? 'recipient' : 'recipients'}`}
                </button>
              )
            )}
          </div>
        )}
      </section>
    </div>
  );
}

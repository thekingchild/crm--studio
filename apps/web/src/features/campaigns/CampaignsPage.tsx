import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BarChart3, Copy, FileText, Mail, Megaphone, MousePointerClick, Pause, Play, Plus, Send, Settings, ShieldOff, Trash2, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import {
  CAMPAIGN_STATUSES,
  ALL_GROUP,
  type CampaignListDto,
  type CampaignOverviewStatsDto,
  type CampaignSenderProfileDto,
  type CampaignTemplateDto,
  type CampaignUnsubscribeDto,
  type EmailCampaignDto,
} from '@crm-studio/shared';
import { EmptyState, formatRelativeTime, useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';
import { CampaignAnalyticsModal } from './CampaignAnalyticsModal.js';
import { CampaignBuilderModal } from './CampaignBuilderModal.js';
import { CampaignSenderSetupTab } from './CampaignSenderSetupTab.js';

function statusBadge(status: EmailCampaignDto['status']): string {
  if (status === 'sent') return 'green';
  if (status === 'sending' || status === 'scheduled') return 'blue';
  if (status === 'paused') return 'amber';
  if (status === 'failed' || status === 'cancelled') return 'red';
  return '';
}

export function CampaignsPage({ initialTab, initialCampaignId }: { initialTab?: string; initialCampaignId?: string }) {
  const { can } = useAuth();
  const canWrite = can('campaigns:write');
  const canSend = can('campaigns:send');
  const canDelete = can('campaigns:delete');
  const { toast } = useToast();
  const qc = useQueryClient();

  const [tab, setTab] = useState<'campaigns' | 'lists' | 'templates' | 'senders' | 'suppressions'>(
    initialTab === 'lists' || initialTab === 'senders' || initialTab === 'templates' || initialTab === 'suppressions' ? initialTab : 'campaigns',
  );
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');

  const [listOnly, setListOnly] = useState(false);
  const [starterList, setStarterList] = useState<CampaignListDto | null>(null);
  const lists = useQuery({ queryKey: ['campaigns', 'lists'], queryFn: () => apiFetch<{ lists: CampaignListDto[] }>('/api/v1/campaigns/lists') });
  const removeList = useMutation({
    mutationFn: (id: string) => apiFetch('/api/v1/campaigns/lists/' + id, { method: 'DELETE' }),
    onSuccess: () => lists.refetch(),
    onError: (error: Error) => toast(error.message),
  });
  const [builderOpen, setBuilderOpen] = useState(false);
  const [editingCampaign, setEditingCampaign] = useState<EmailCampaignDto | null>(null);
  const [starterTemplate, setStarterTemplate] = useState<CampaignTemplateDto | null>(null);
  const [analyticsCampaignId, setAnalyticsCampaignId] = useState<string | null>(initialCampaignId ?? null);

  const [newSuppressEmail, setNewSuppressEmail] = useState('');
  const [newSuppressReason, setNewSuppressReason] = useState('');

  const overviewQuery = useQuery({
    queryKey: ['campaigns', 'overview'],
    queryFn: () => apiFetch<{ overview: CampaignOverviewStatsDto }>('/api/v1/campaigns/overview'),
  });

  const campaignsQuery = useQuery({
    queryKey: ['campaigns', 'list', statusFilter, search],
    queryFn: () => {
      const qs = new URLSearchParams();
      if (statusFilter) qs.set('status', statusFilter);
      if (search.trim()) qs.set('search', search.trim());
      return apiFetch<{ campaigns: EmailCampaignDto[] }>(`/api/v1/campaigns?${qs.toString()}`);
    },
    refetchInterval: query => (query.state.data?.campaigns.some(campaign => campaign.status === 'sending' || campaign.status === 'scheduled') ? 6000 : false),
  });

  const sendersQuery = useQuery({
    queryKey: ['campaigns', 'senders'],
    queryFn: () => apiFetch<{ senders: CampaignSenderProfileDto[] }>('/api/v1/campaigns/senders'),
  });

  const templatesQuery = useQuery({
    queryKey: ['campaigns', 'templates'],
    queryFn: () => apiFetch<{ templates: CampaignTemplateDto[] }>('/api/v1/campaigns/templates'),
  });

  const unsubQuery = useQuery({
    queryKey: ['campaigns', 'unsubscribes'],
    queryFn: () => apiFetch<{ unsubscribes: CampaignUnsubscribeDto[] }>('/api/v1/campaigns/unsubscribes'),
    enabled: tab === 'suppressions',
  });

  const duplicateMut = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/campaigns/${id}/duplicate`, { method: 'POST' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['campaigns'] });
      toast('Campaign duplicated as draft');
    },
    onError: (err: Error) => toast(err.message),
  });

  const lifecycleMut = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'pause' | 'resume' | 'cancel' }) =>
      apiFetch<{ campaign: EmailCampaignDto }>(`/api/v1/campaigns/${id}/${action}`, { method: 'POST' }),
    onSuccess: ({ campaign }, { action }) => {
      void qc.invalidateQueries({ queryKey: ['campaigns'] });
      toast(action === 'pause' && campaign.status === 'sending' ? 'Pausing after the current delivery' : `Campaign ${campaign.status}`);
    },
    onError: (err: Error) => toast(err.message),
  });

  const deleteMut = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/campaigns/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['campaigns'] });
      toast('Campaign deleted');
    },
    onError: (err: Error) => toast(err.message),
  });

  const addSuppressMut = useMutation({
    mutationFn: (e: FormEvent) => {
      e.preventDefault();
      return apiFetch('/api/v1/campaigns/unsubscribes', {
        method: 'POST',
        body: JSON.stringify({ email: newSuppressEmail.trim(), reason: newSuppressReason.trim() || 'Manual suppression' }),
      });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['campaigns'] });
      setNewSuppressEmail('');
      setNewSuppressReason('');
      toast('Email added to suppression list');
    },
    onError: (err: Error) => toast(err.message),
  });

  const removeSuppressMut = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/campaigns/unsubscribes/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['campaigns'] });
      toast('Email removed from suppression list');
    },
    onError: (err: Error) => toast(err.message),
  });

  const overview = overviewQuery.data?.overview;
  const campaigns = campaignsQuery.data?.campaigns ?? [];
  const senders = sendersQuery.data?.senders ?? [];
  const templates = templatesQuery.data?.templates ?? [];
  const unsubscribes = unsubQuery.data?.unsubscribes ?? [];

  return (
    <div className="page wide">
      <div className="ph" style={{ flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1>Email Campaigns</h1>
          <p>Create campaigns, review recipients, and track deliveries.</p>
        </div>
        <div className="acts">
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setTab('senders')}>
            <Settings size={13} /> Sending Setup ({senders.length})
          </button>
          {canWrite && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => {
                setEditingCampaign(null);
                setStarterTemplate(templates[0] ?? null);
                setBuilderOpen(true);
              }}
            >
              <Plus size={14} /> New Campaign
            </button>
          )}
        </div>
      </div>

      {/* Executive KPI Ribbon */}
      {overview && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10, marginBottom: 16 }}>
          <div className="panel" style={{ padding: 13 }}>
            <div className="row faint" style={{ gap: 6, fontSize: 12 }}>
              <Send size={13} /> Total Emails Sent
            </div>
            <div style={{ fontSize: 21, fontWeight: 700, marginTop: 4 }}>{overview.totalEmailsSent.toLocaleString()}</div>
            <div className="faint" style={{ fontSize: 11.5 }}>
              {overview.sentCampaigns} sent · {overview.scheduledCampaigns} scheduled
            </div>
          </div>
          <div className="panel" style={{ padding: 13 }}>
            <div className="row faint" style={{ gap: 6, fontSize: 12 }}>
              <Mail size={13} /> Avg Open Rate
            </div>
            <div style={{ fontSize: 21, fontWeight: 700, color: 'var(--accent)', marginTop: 4 }}>{overview.avgOpenRatePct}%</div>
            <div className="faint" style={{ fontSize: 11.5 }}>
              Unique recipient opens
            </div>
          </div>
          <div className="panel" style={{ padding: 13 }}>
            <div className="row faint" style={{ gap: 6, fontSize: 12 }}>
              <MousePointerClick size={13} /> Avg Click Rate
            </div>
            <div style={{ fontSize: 21, fontWeight: 700, color: 'var(--green)', marginTop: 4 }}>{overview.avgClickRatePct}%</div>
            <div className="faint" style={{ fontSize: 11.5 }}>
              Unique link clicks
            </div>
          </div>
          <div className="panel" style={{ padding: 13 }}>
            <div className="row faint" style={{ gap: 6, fontSize: 12 }}>
              <ShieldOff size={13} /> Suppressed Emails
            </div>
            <div style={{ fontSize: 21, fontWeight: 700, marginTop: 4 }}>{overview.suppressedCount}</div>
            <div className="faint" style={{ fontSize: 11.5 }}>
              {overview.activeSendersCount} active sender profiles
            </div>
          </div>
        </div>
      )}

      <div className="tabs" style={{ marginBottom: 14 }}>
        <button type="button" className={`tab ${tab === 'campaigns' ? 'on' : ''}`} onClick={() => setTab('campaigns')}>
          <Megaphone size={14} /> Campaigns ({campaigns.length})
        </button>
        <button type="button" className={`tab ${tab === 'lists' ? 'on' : ''}`} onClick={() => setTab('lists')}>
          Campaign lists
        </button>
        <button type="button" className={`tab ${tab === 'templates' ? 'on' : ''}`} onClick={() => setTab('templates')}>
          <FileText size={14} /> Templates ({templates.length})
        </button>
        <button type="button" className={`tab ${tab === 'senders' ? 'on' : ''}`} onClick={() => setTab('senders')}>
          <Settings size={14} /> Sending Setup ({senders.length})
        </button>
        <button type="button" className={`tab ${tab === 'suppressions' ? 'on' : ''}`} onClick={() => setTab('suppressions')}>
          <ShieldOff size={14} /> Suppression List
        </button>
      </div>

      {tab === 'campaigns' && (
        <div className="col" style={{ gap: 12 }}>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <input
              className="input grow"
              style={{ maxWidth: 280 }}
              placeholder="Search campaigns by name, subject, or sender…"
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
            {(['', ...CAMPAIGN_STATUSES] as const).map(st => (
              <button
                key={st || 'all'}
                type="button"
                className={`btn btn-sm ${statusFilter === st ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setStatusFilter(st)}
              >
                {st ? st.charAt(0).toUpperCase() + st.slice(1) : 'All'}
              </button>
            ))}
          </div>

          {campaigns.length === 0 ? (
            <div className="panel">
              <EmptyState
                icon={<Megaphone size={20} />}
                title="No email campaigns yet"
                text="Create your first CRM email campaign with targeted customer/lead segments and clean Tally-inspired templates."
                action={
                  canWrite && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        setEditingCampaign(null);
                        setStarterTemplate(templates[0] ?? null);
                        setBuilderOpen(true);
                      }}
                    >
                      <Plus size={14} /> Create Campaign
                    </button>
                  )
                }
              />
            </div>
          ) : (
            <div className="panel" style={{ overflowX: 'auto' }}>
              <table className="perm-t" style={{ minWidth: 860 }}>
                <thead>
                  <tr>
                    <th style={{ textAlign: 'left', paddingLeft: 14 }}>Campaign &amp; Subject</th>
                    <th style={{ textAlign: 'left' }}>Sender</th>
                    <th style={{ textAlign: 'left' }}>Status</th>
                    <th>Delivered</th>
                    <th>Open Rate</th>
                    <th>Click Rate</th>
                    <th style={{ textAlign: 'left' }}>Updated</th>
                    <th style={{ textAlign: 'right', paddingRight: 14 }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {campaigns.map(c => {
                    const openPct = c.sentCount > 0 ? Math.round((c.uniqueOpenCount / c.sentCount) * 100) : 0;
                    const clickPct = c.sentCount > 0 ? Math.round((c.uniqueClickCount / c.sentCount) * 100) : 0;
                    return (
                      <tr key={c.id}>
                        <td style={{ textAlign: 'left', paddingLeft: 14 }}>
                          <div className="col" style={{ gap: 2 }}>
                            <strong style={{ fontWeight: 600 }}>{c.name}</strong>
                            <span className="faint" style={{ fontSize: 12 }}>
                              {c.subject}
                            </span>
                          </div>
                        </td>
                        <td style={{ textAlign: 'left', fontSize: 12.5 }}>
                          {c.senderProfileName ? (
                            <div className="col" style={{ gap: 1 }}>
                              <span>{c.senderProfileName}</span>
                              <span className="faint" style={{ fontSize: 11.5 }}>
                                {c.senderFromEmail}
                              </span>
                            </div>
                          ) : (
                            <span className="faint">Default</span>
                          )}
                        </td>
                        <td style={{ textAlign: 'left' }}>
                          <span className={`badge ${statusBadge(c.status)}`}>{c.status === 'sending' && c.pausedAt ? 'pausing' : c.status}</span>
                          {c.status === 'scheduled' && c.scheduledAt && (
                            <div className="faint" style={{ fontSize: 11, marginTop: 2 }}>
                              {new Date(c.scheduledAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                            </div>
                          )}
                        </td>
                        <td className="num">
                          {c.sentCount}/{c.totalRecipients || 0}
                        </td>
                        <td className="num">
                          <strong>{openPct}%</strong>{' '}
                          <span className="faint" style={{ fontSize: 11 }}>
                            ({c.uniqueOpenCount})
                          </span>
                        </td>
                        <td className="num">
                          <strong>{clickPct}%</strong>{' '}
                          <span className="faint" style={{ fontSize: 11 }}>
                            ({c.uniqueClickCount})
                          </span>
                        </td>
                        <td style={{ textAlign: 'left', fontSize: 12 }} className="muted">
                          {formatRelativeTime(c.updatedAt)}
                        </td>
                        <td style={{ textAlign: 'right', paddingRight: 14, whiteSpace: 'nowrap' }}>
                          <div className="row" style={{ gap: 4, justifyContent: 'flex-end' }}>
                            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAnalyticsCampaignId(c.id)} title="Analytics">
                              <BarChart3 size={12} /> Stats
                            </button>
                            {canWrite && !c.startedAt && ['draft', 'paused', 'scheduled'].includes(c.status) && (
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() => {
                                  setEditingCampaign(c);
                                  setStarterTemplate(null);
                                  setBuilderOpen(true);
                                }}
                              >
                                Edit
                              </button>
                            )}
                            {canSend && (c.status === 'scheduled' || (c.status === 'sending' && !c.pausedAt)) && (
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                aria-label={`Pause ${c.name}`}
                                disabled={lifecycleMut.isPending}
                                onClick={() => lifecycleMut.mutate({ id: c.id, action: 'pause' })}
                              >
                                <Pause size={12} /> Pause
                              </button>
                            )}
                            {canSend && c.status === 'paused' && (
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                disabled={lifecycleMut.isPending}
                                onClick={() => lifecycleMut.mutate({ id: c.id, action: 'resume' })}
                              >
                                <Play size={12} /> Resume
                              </button>
                            )}
                            {canSend && ['sending', 'scheduled', 'paused'].includes(c.status) && (
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                aria-label={`Cancel ${c.name}`}
                                disabled={lifecycleMut.isPending}
                                onClick={() => {
                                  if (window.confirm(`Cancel "${c.name}" and stop any pending deliveries?`))
                                    lifecycleMut.mutate({ id: c.id, action: 'cancel' });
                                }}
                              >
                                <X size={12} /> Cancel
                              </button>
                            )}
                            {canWrite && (
                              <button type="button" className="btn btn-ghost btn-sm" title="Duplicate" onClick={() => duplicateMut.mutate(c.id)}>
                                <Copy size={12} />
                              </button>
                            )}
                            {canDelete && c.status !== 'sending' && (
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                style={{ color: 'var(--red)' }}
                                aria-label={`Delete ${c.name}`}
                                onClick={() => {
                                  if (window.confirm(`Permanently delete "${c.name}" and its delivery history?`)) deleteMut.mutate(c.id);
                                }}
                              >
                                <Trash2 size={12} />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'lists' && (
        <section className="panel">
          <div className="panel-h">
            <h3>Campaign lists</h3>
            <span className="sp" />
            {canWrite && (
              <button
                className="btn btn-primary btn-sm"
                onClick={() => {
                  setListOnly(true);
                  setBuilderOpen(true);
                }}
              >
                New list
              </button>
            )}
          </div>
          <div className="panel-b">
            <p className="muted">
              Lists save audience filters and email addresses. Campaigns copy these settings and check current membership and suppressions before sending.
            </p>
            {lists.error && <p role="alert">{lists.error.message}</p>}
            {lists.data?.lists.map(list => (
              <div className="row" key={list.id} style={{ padding: '14px 0', borderBottom: '1px solid var(--border)', flexWrap: 'wrap', gap: 10 }}>
                <strong>{list.name}</strong>
                {list.id === ALL_GROUP.id && <span className="badge">Default</span>}
                <span className="muted">
                  {list.audience.source.replaceAll('_', ' ')} · {list.audience.customerGroupIds.length || 'all'} groups · {list.audience.manualEmails.length}{' '}
                  manual addresses
                </span>
                <span className="sp" />
                {canWrite && (
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setStarterList(list);
                      setBuilderOpen(true);
                    }}
                  >
                    Use list
                  </button>
                )}
                {canDelete && list.id !== ALL_GROUP.id && (
                  <button
                    className="ibtn"
                    aria-label={'Delete ' + list.name}
                    disabled={removeList.isPending}
                    onClick={() => {
                      if (window.confirm('Delete ' + list.name + '? Existing campaigns will keep their settings.')) removeList.mutate(list.id);
                    }}
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
      {tab === 'templates' && (
        <div className="grid2" style={{ gap: 12 }}>
          {templates.map(tpl => (
            <div key={tpl.id} className="panel" style={{ padding: 14 }}>
              <div className="row" style={{ gap: 8, marginBottom: 6 }}>
                <strong>{tpl.name}</strong>
                <span className="badge">{tpl.category}</span>
                <span className="badge blue">{tpl.layoutStyle}</span>
              </div>
              <div className="muted" style={{ fontSize: 12.5, marginBottom: 8 }}>
                {tpl.description || tpl.subject}
              </div>
              <div className="row" style={{ gap: 8 }}>
                <span className="faint trunc grow" style={{ fontSize: 12 }}>
                  Subject: {tpl.subject}
                </span>
                {canWrite && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => {
                      setEditingCampaign(null);
                      setStarterTemplate(tpl);
                      setBuilderOpen(true);
                    }}
                  >
                    Use Template
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === 'senders' && <CampaignSenderSetupTab senders={senders} />}

      {tab === 'suppressions' && (
        <div className="col" style={{ gap: 12 }}>
          {canWrite && (
            <form onSubmit={e => addSuppressMut.mutate(e)} className="panel row" style={{ padding: 14, gap: 8, flexWrap: 'wrap' }}>
              <input
                type="email"
                className="input"
                style={{ width: 240 }}
                required
                placeholder="Email to suppress…"
                value={newSuppressEmail}
                onChange={e => setNewSuppressEmail(e.target.value)}
              />
              <input
                className="input grow"
                placeholder="Reason (e.g. Requested opt-out, hard bounce)…"
                value={newSuppressReason}
                onChange={e => setNewSuppressReason(e.target.value)}
              />
              <button type="submit" className="btn btn-primary btn-sm" disabled={addSuppressMut.isPending}>
                Add Suppression
              </button>
            </form>
          )}

          <div className="panel" style={{ overflowX: 'auto' }}>
            <table className="perm-t" style={{ minWidth: 640 }}>
              <thead>
                <tr>
                  <th style={{ textAlign: 'left', paddingLeft: 14 }}>Email</th>
                  <th style={{ textAlign: 'left' }}>Source</th>
                  <th style={{ textAlign: 'left' }}>Reason</th>
                  <th style={{ textAlign: 'left' }}>Added</th>
                  {canWrite && <th style={{ textAlign: 'right', paddingRight: 14 }}>Action</th>}
                </tr>
              </thead>
              <tbody>
                {unsubscribes.map(u => (
                  <tr key={u.id}>
                    <td style={{ textAlign: 'left', paddingLeft: 14, fontWeight: 500 }}>{u.email}</td>
                    <td style={{ textAlign: 'left' }}>
                      <span className="badge">{u.source}</span>
                    </td>
                    <td style={{ textAlign: 'left', fontSize: 12.5 }} className="muted">
                      {u.reason || '—'}
                    </td>
                    <td style={{ textAlign: 'left', fontSize: 12 }} className="muted">
                      {formatRelativeTime(u.createdAt)}
                    </td>
                    {canWrite && (
                      <td style={{ textAlign: 'right', paddingRight: 14 }}>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => removeSuppressMut.mutate(u.id)}>
                          Remove
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
                {unsubscribes.length === 0 && (
                  <tr>
                    <td colSpan={5} className="muted" style={{ padding: 20 }}>
                      No unsubscribed or suppressed email addresses.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {builderOpen && (
        <CampaignBuilderModal
          lists={lists.data?.lists ?? []}
          listOnly={listOnly}
          initialList={starterList}
          initialCampaign={editingCampaign}
          initialTemplate={starterTemplate}
          senders={senders}
          templates={templates}
          onClose={() => {
            setBuilderOpen(false);
            setListOnly(false);
            setStarterList(null);
            setEditingCampaign(null);
            setStarterTemplate(null);
          }}
        />
      )}

      {analyticsCampaignId && <CampaignAnalyticsModal campaignId={analyticsCampaignId} onClose={() => setAnalyticsCampaignId(null)} />}
    </div>
  );
}

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  BookOpen,
  Clock,
  Copy,
  ExternalLink,
  FolderPlus,
  LifeBuoy,
  Link2,
  Lock,
  Mail,
  MessageSquare,
  Plus,
  Send,
  Settings,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import {
  PORTAL_TICKET_PRIORITIES,
  PORTAL_TICKET_STATUSES,
  type CannedReplyDto,
  type ContactDto,
  type CustomerDto,
  type EmailPipingConfigDto,
  type HelpdeskTicketDto,
  type KbArticleDto,
  type KbArticleStatus,
  type KbCategoryDto,
  type KbVisibility,
  type PortalTicketPriority,
  type PortalTicketStatus,
  type SlaPolicyDto,
  type TicketDepartmentDto,
  type WorkspaceBootstrapPayload,
} from '@crm-studio/shared';
import { CustomFieldsDisplay, CustomFieldsInputs } from '../../components/CustomFields.js';
import { EmptyState, useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { queryKeys } from '../../lib/queryKeys.js';
import { useAuth } from '../auth/AuthContext.js';
import { HelpdeskSlaPanel } from './HelpdeskSlaPanel.js';

function slaBadge(state: 'met' | 'on_track' | 'at_risk' | 'breached' | 'paused' | 'none', mins: number | null, label: string) {
  if (state === 'none') return null;
  if (state === 'met') return <span className="badge green">{label}: Met</span>;
  if (state === 'paused') return <span className="badge">{label}: Paused</span>;
  if (state === 'breached') return <span className="badge red">{label}: Breached</span>;
  if (state === 'at_risk')
    return (
      <span className="badge amber">
        {label}: {mins}m left
      </span>
    );
  const hrs = mins !== null ? Math.max(1, Math.round(mins / 60)) : 0;
  return (
    <span className="badge blue">
      {label}: {hrs}h left
    </span>
  );
}

export function HelpdeskPage({
  data,
  initialTab = 'tickets',
  onOpenTask,
}: {
  data: WorkspaceBootstrapPayload;
  initialTab?: 'tickets' | 'sla' | 'kb' | 'departments' | 'canned' | 'piping';
  onOpenTask?: (taskId: string) => void;
}) {
  const { can } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [tab, setTab] = useState<'tickets' | 'sla' | 'kb' | 'departments' | 'canned' | 'piping'>(initialTab);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  // Ticket filters & selection
  const [statusFilter, setStatusFilter] = useState('');
  const [priorityFilter, setPriorityFilter] = useState('');
  const [search, setSearch] = useState('');
  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(null);
  const [showNewTicket, setShowNewTicket] = useState(false);

  const ticketsQuery = useQuery({
    queryKey: ['helpdesk', 'tickets', statusFilter, priorityFilter, search],
    queryFn: () => {
      const qs = new URLSearchParams();
      if (statusFilter) qs.set('status', statusFilter);
      if (priorityFilter) qs.set('priority', priorityFilter);
      if (search.trim()) qs.set('q', search.trim());
      return apiFetch<{ tickets: HelpdeskTicketDto[] }>(`/api/v1/tickets${qs.toString() ? `?${qs}` : ''}`);
    },
  });

  const deptsQuery = useQuery({
    queryKey: ['helpdesk', 'departments'],
    queryFn: () => apiFetch<{ departments: TicketDepartmentDto[] }>('/api/v1/tickets/departments'),
  });

  const cannedQuery = useQuery({
    queryKey: ['helpdesk', 'canned'],
    queryFn: () => apiFetch<{ cannedReplies: CannedReplyDto[] }>('/api/v1/tickets/canned-replies'),
  });

  const pipingQuery = useQuery({
    queryKey: ['helpdesk', 'piping'],
    queryFn: () => apiFetch<{ config: EmailPipingConfigDto }>('/api/v1/tickets/email-piping'),
  });

  const customersQuery = useQuery({
    queryKey: queryKeys.crm.customers,
    queryFn: () => apiFetch<{ customers: CustomerDto[] }>('/api/v1/customers'),
  });

  const kbCatsQuery = useQuery({
    queryKey: ['kb', 'categories'],
    queryFn: () => apiFetch<{ categories: KbCategoryDto[] }>('/api/v1/kb/categories'),
  });

  const kbArtsQuery = useQuery({
    queryKey: ['kb', 'articles'],
    queryFn: () => apiFetch<{ articles: KbArticleDto[] }>('/api/v1/kb/articles'),
  });

  const tickets = ticketsQuery.data?.tickets ?? [];
  const departments = deptsQuery.data?.departments ?? [];
  const cannedReplies = cannedQuery.data?.cannedReplies ?? [];
  const customers = customersQuery.data?.customers ?? [];
  const kbCategories = kbCatsQuery.data?.categories ?? [];
  const kbArticles = kbArtsQuery.data?.articles ?? [];
  const activeTicket = tickets.find(t => t.id === selectedTicketId) ?? tickets[0] ?? null;

  // Reply state
  const [replyBody, setReplyBody] = useState('');
  const [isInternalNote, setIsInternalNote] = useState(false);
  const [linkProjectId, setLinkProjectId] = useState(data.projects[0]?.id ?? '');

  // New ticket form
  const [ntCustomerId, setNtCustomerId] = useState('');
  const [ntContactId, setNtContactId] = useState('');
  const [ntDeptId, setNtDeptId] = useState('');
  const [ntPriority, setNtPriority] = useState<PortalTicketPriority>('medium');
  const [ntSubject, setNtSubject] = useState('');
  const [ntDesc, setNtDesc] = useState('');
  const [ntCustomFields, setNtCustomFields] = useState<Record<string, unknown>>({});

  const ntCustomer360Query = useQuery({
    queryKey: ['crm', 'customer360', ntCustomerId],
    queryFn: () => apiFetch<{ contacts: ContactDto[] }>(`/api/v1/customers/${ntCustomerId}`),
    enabled: Boolean(showNewTicket && ntCustomerId),
  });

  const ntSlaPreviewQuery = useQuery({
    queryKey: ['helpdesk', 'sla-preview', ntCustomerId, ntContactId, ntPriority],
    queryFn: () => {
      const qs = new URLSearchParams({ customerId: ntCustomerId, priority: ntPriority });
      if (ntContactId) qs.set('contactId', ntContactId);
      return apiFetch<{
        preview: {
          policy: SlaPolicyDto | null;
          coverage: string;
          estimatedFirstResponseDueAt: string | null;
          estimatedResolutionDueAt: string | null;
        };
      }>(`/api/v1/tickets/sla-preview?${qs}`);
    },
    enabled: Boolean(showNewTicket && ntCustomerId),
  });

  // Department form
  const [deptName, setDeptName] = useState('');
  const [deptEmail, setDeptEmail] = useState('');
  const [deptFrMins, setDeptFrMins] = useState(240);
  const [deptResMins, setDeptResMins] = useState(2880);

  // Canned reply form
  const [canTitle, setCanTitle] = useState('');
  const [canShortcut, setCanShortcut] = useState('');
  const [canBody, setCanBody] = useState('');

  // Piping form
  const [pipeForm, setPipeForm] = useState({
    enabled: false,
    inboundAddress: '',
    webhookSecret: '',
    imapHost: '',
    imapPort: 993,
    imapSecure: true,
    imapUser: '',
    imapPassword: '',
  });

  useEffect(() => {
    const c = pipingQuery.data?.config;
    if (!c) return;
    setPipeForm(p => ({
      ...p,
      enabled: c.enabled,
      inboundAddress: c.inboundAddress,
      imapHost: c.imapHost,
      imapPort: c.imapPort,
      imapSecure: c.imapSecure,
      imapUser: c.imapUser,
      webhookSecret: '',
      imapPassword: '',
    }));
  }, [pipingQuery.data?.config.updatedAt]);

  // KB forms
  const [catName, setCatName] = useState('');
  const [catVis, setCatVis] = useState<KbVisibility>('public');
  const [artTitle, setArtTitle] = useState('');
  const [artSummary, setArtSummary] = useState('');
  const [artCatId, setArtCatId] = useState('');
  const [artVis, setArtVis] = useState<KbVisibility>('public');
  const [artStatus, setArtStatus] = useState<KbArticleStatus>('published');
  const [artBody, setArtBody] = useState('');

  const createTicketMut = useMutation({
    mutationFn: (body: Record<string, unknown>) => apiFetch<{ ticket: HelpdeskTicketDto }>('/api/v1/tickets', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: res => {
      void qc.invalidateQueries({ queryKey: ['helpdesk', 'tickets'] });
      setSelectedTicketId(res.ticket.id);
      setShowNewTicket(false);
      setNtSubject('');
      setNtDesc('');
      toast(`Ticket ${res.ticket.ticketNumber} created`);
    },
    onError: (err: Error) => toast(err.message),
  });

  const updateTicketMut = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) =>
      apiFetch<{ ticket: HelpdeskTicketDto }>(`/api/v1/tickets/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['helpdesk', 'tickets'] });
      toast('Ticket updated');
    },
    onError: (err: Error) => toast(err.message),
  });

  const replyMut = useMutation({
    mutationFn: ({ id, body, isInternal }: { id: string; body: string; isInternal: boolean }) =>
      apiFetch(`/api/v1/tickets/${id}/replies`, { method: 'POST', body: JSON.stringify({ body, isInternal }) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['helpdesk', 'tickets'] });
      setReplyBody('');
      toast(isInternalNote ? 'Internal note added' : 'Reply sent to customer');
    },
    onError: (err: Error) => toast(err.message),
  });

  const linkTaskMut = useMutation({
    mutationFn: ({ id, projectId }: { id: string; projectId: string }) =>
      apiFetch<{ taskId: string; taskKey: string }>(`/api/v1/tickets/${id}/link-task`, { method: 'POST', body: JSON.stringify({ projectId }) }),
    onSuccess: res => {
      void qc.invalidateQueries({ queryKey: queryKeys.helpdesk.tickets });
      void qc.invalidateQueries({ queryKey: queryKeys.workspace.bootstrap });
      toast(`Created & linked task ${res.taskKey}`);
    },
    onError: (err: Error) => toast(err.message),
  });

  const createDeptMut = useMutation({
    mutationFn: (body: Record<string, unknown>) => apiFetch('/api/v1/tickets/departments', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['helpdesk', 'departments'] });
      setDeptName('');
      setDeptEmail('');
      toast('Department added');
    },
    onError: (err: Error) => toast(err.message),
  });

  const createCannedMut = useMutation({
    mutationFn: (body: Record<string, unknown>) => apiFetch('/api/v1/tickets/canned-replies', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['helpdesk', 'canned'] });
      setCanTitle('');
      setCanShortcut('');
      setCanBody('');
      toast('Canned reply saved');
    },
    onError: (err: Error) => toast(err.message),
  });

  const deleteCannedMut = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/tickets/canned-replies/${id}`, { method: 'DELETE' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['helpdesk', 'canned'] }),
  });

  const savePipingMut = useMutation({
    mutationFn: (body: Record<string, unknown>) => apiFetch('/api/v1/tickets/email-piping', { method: 'PUT', body: JSON.stringify(body) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['helpdesk', 'piping'] });
      toast('Email piping settings saved');
    },
    onError: (err: Error) => toast(err.message),
  });

  const createKbCatMut = useMutation({
    mutationFn: (body: Record<string, unknown>) => apiFetch('/api/v1/kb/categories', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['kb', 'categories'] });
      setCatName('');
      toast('KB category created');
    },
    onError: (err: Error) => toast(err.message),
  });

  const createKbArtMut = useMutation({
    mutationFn: (body: Record<string, unknown>) => apiFetch('/api/v1/kb/articles', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['kb', 'articles'] });
      void qc.invalidateQueries({ queryKey: ['kb', 'categories'] });
      setArtTitle('');
      setArtSummary('');
      setArtBody('');
      toast('Knowledge base article published');
    },
    onError: (err: Error) => toast(err.message),
  });

  const deleteKbArtMut = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/kb/articles/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['kb', 'articles'] });
      void qc.invalidateQueries({ queryKey: ['kb', 'categories'] });
    },
  });

  function handleCreateTicket(e: FormEvent) {
    e.preventDefault();
    if (!ntCustomerId || !ntSubject.trim()) return;
    createTicketMut.mutate({
      customerId: ntCustomerId,
      contactId: ntContactId || null,
      departmentId: ntDeptId || undefined,
      priority: ntPriority,
      subject: ntSubject.trim(),
      description: ntDesc.trim(),
      customFields: ntCustomFields,
    });
  }

  function handleSavePiping(e: FormEvent) {
    e.preventDefault();
    const payload: Record<string, unknown> = {
      enabled: pipeForm.enabled,
      inboundAddress: pipeForm.inboundAddress,
      imapHost: pipeForm.imapHost,
      imapPort: Number(pipeForm.imapPort) || 993,
      imapSecure: pipeForm.imapSecure,
      imapUser: pipeForm.imapUser,
    };
    if (pipeForm.webhookSecret.trim()) payload.webhookSecret = pipeForm.webhookSecret.trim();
    if (pipeForm.imapPassword.trim()) payload.imapPassword = pipeForm.imapPassword.trim();
    savePipingMut.mutate(payload);
  }

  const pipeCfg = pipingQuery.data?.config;

  return (
    <div className="page">
      <div className="ph">
        <div>
          <h1>Helpdesk &amp; Knowledge Base</h1>
          <p>Support tickets with SLA timers, internal notes, canned replies, email piping, task linking, and self-service KB.</p>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <a href="/kb" target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm">
            <ExternalLink size={13} /> Public KB
          </a>
          {can('tickets:write') && (
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setShowNewTicket(true)}>
              <Plus size={14} /> New Ticket
            </button>
          )}
        </div>
      </div>

      <div className="tabs" style={{ marginBottom: 16 }}>
        <button type="button" className={`tab ${tab === 'tickets' ? 'on' : ''}`} onClick={() => setTab('tickets')}>
          <LifeBuoy size={14} /> Tickets ({tickets.length})
        </button>
        <button type="button" className={`tab ${tab === 'sla' ? 'on' : ''}`} onClick={() => setTab('sla')}>
          <ShieldCheck size={14} /> SLA Tiers, Contracts &amp; Numbering
        </button>
        <button type="button" className={`tab ${tab === 'kb' ? 'on' : ''}`} onClick={() => setTab('kb')}>
          <BookOpen size={14} /> Knowledge Base ({kbArticles.length})
        </button>
        <button type="button" className={`tab ${tab === 'departments' ? 'on' : ''}`} onClick={() => setTab('departments')}>
          <Clock size={14} /> Departments ({departments.length})
        </button>
        <button type="button" className={`tab ${tab === 'canned' ? 'on' : ''}`} onClick={() => setTab('canned')}>
          <MessageSquare size={14} /> Canned Replies ({cannedReplies.length})
        </button>
        <button type="button" className={`tab ${tab === 'piping' ? 'on' : ''}`} onClick={() => setTab('piping')}>
          <Mail size={14} /> Email Piping
        </button>
      </div>

      {tab === 'tickets' && (
        <div className="col" style={{ gap: 12 }}>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <input
              className="input grow"
              style={{ maxWidth: 280 }}
              placeholder="Search ticket # or subject…"
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
            <select className="input" style={{ width: 150 }} value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
              <option value="">All statuses</option>
              {PORTAL_TICKET_STATUSES.map(s => (
                <option key={s} value={s}>
                  {s.replace('_', ' ')}
                </option>
              ))}
            </select>
            <select className="input" style={{ width: 140 }} value={priorityFilter} onChange={e => setPriorityFilter(e.target.value)}>
              <option value="">All priorities</option>
              {PORTAL_TICKET_PRIORITIES.map(p => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </div>

          {tickets.length === 0 ? (
            <section className="panel">
              <EmptyState
                icon={<LifeBuoy size={20} />}
                title="No support tickets"
                text="Create a ticket or let clients submit tickets via Portal or Email Piping."
              />
            </section>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(280px, 360px) 1fr', gap: 14, alignItems: 'start' }}>
              <div className="panel" style={{ maxHeight: 680, overflowY: 'auto' }}>
                {tickets.map(t => {
                  const selected = activeTicket?.id === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      className="mini"
                      style={{
                        width: '100%',
                        textAlign: 'left',
                        padding: '12px 14px',
                        border: 'none',
                        borderBottom: '1px solid var(--border)',
                        background: selected ? 'var(--surface-2)' : 'transparent',
                        cursor: 'pointer',
                        alignItems: 'flex-start',
                      }}
                      onClick={() => setSelectedTicketId(t.id)}
                    >
                      <div className="col grow" style={{ gap: 4 }}>
                        <div className="row" style={{ gap: 6 }}>
                          <code style={{ fontSize: 11 }}>{t.ticketNumber}</code>
                          <span className={`badge ${t.priority === 'urgent' ? 'red' : t.priority === 'high' ? 'amber' : ''}`}>{t.priority}</span>
                          <span className="badge">{t.status.replace('_', ' ')}</span>
                        </div>
                        <strong style={{ fontSize: 13 }}>{t.subject}</strong>
                        <span className="faint" style={{ fontSize: 11.5 }}>
                          {t.customerName} · {t.department} · via {t.source}
                          {t.slaTierName ? ` · SLA: ${t.slaTierName}` : ''}
                        </span>
                        {t.slaBreached && (
                          <span style={{ fontSize: 11, color: 'var(--red)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                            <AlertTriangle size={11} /> SLA Breached
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>

              {activeTicket && (
                <div className="panel" style={{ padding: 18 }}>
                  <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
                    <code>{activeTicket.ticketNumber}</code>
                    <h2 style={{ margin: 0, fontSize: 17 }}>{activeTicket.subject}</h2>
                    {activeTicket.slaTierName && (
                      <span
                        className={`badge ${activeTicket.slaCoverage === 'contact_contract' || activeTicket.slaCoverage === 'customer_contract' ? 'green' : activeTicket.slaCoverage === 'expired_contract_fallback' ? 'amber' : 'blue'}`}
                        title={`SLA Coverage: ${activeTicket.slaCoverage || 'default'}`}
                      >
                        <ShieldCheck size={11} /> {activeTicket.slaTierName}
                      </span>
                    )}
                    <span className="sp" />
                    {slaBadge(activeTicket.sla.firstResponseStatus, activeTicket.sla.firstResponseRemainingMinutes, 'First Resp')}
                    {slaBadge(activeTicket.sla.resolutionStatus, activeTicket.sla.resolutionRemainingMinutes, 'Resolution')}
                  </div>

                  <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 14, paddingBottom: 12, borderBottom: '1px solid var(--border)' }}>
                    <span className="muted" style={{ fontSize: 12.5 }}>
                      Customer: <strong>{activeTicket.customerName}</strong>
                    </span>
                    <select
                      className="input"
                      style={{ width: 135 }}
                      value={activeTicket.status}
                      disabled={!can('tickets:write')}
                      onChange={e => updateTicketMut.mutate({ id: activeTicket.id, body: { status: e.target.value as PortalTicketStatus } })}
                    >
                      {PORTAL_TICKET_STATUSES.map(s => (
                        <option key={s} value={s}>
                          {s.replace('_', ' ')}
                        </option>
                      ))}
                    </select>
                    <select
                      className="input"
                      style={{ width: 120 }}
                      value={activeTicket.priority}
                      disabled={!can('tickets:write')}
                      onChange={e => updateTicketMut.mutate({ id: activeTicket.id, body: { priority: e.target.value as PortalTicketPriority } })}
                    >
                      {PORTAL_TICKET_PRIORITIES.map(p => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </select>
                    <select
                      className="input"
                      style={{ width: 165 }}
                      value={activeTicket.assignedToId ?? ''}
                      disabled={!can('tickets:write')}
                      onChange={e => updateTicketMut.mutate({ id: activeTicket.id, body: { assignedToId: e.target.value || null } })}
                    >
                      <option value="">Unassigned</option>
                      {data.members.map(m => (
                        <option key={m.id} value={m.id}>
                          {m.name}
                        </option>
                      ))}
                    </select>

                    {activeTicket.linkedTaskId ? (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => activeTicket.linkedTaskId && onOpenTask?.(activeTicket.linkedTaskId)}
                      >
                        <Link2 size={13} /> Open Linked Task
                      </button>
                    ) : (
                      can('tickets:write') &&
                      data.projects.length > 0 && (
                        <div className="row" style={{ gap: 4 }}>
                          <select className="input" style={{ width: 150 }} value={linkProjectId} onChange={e => setLinkProjectId(e.target.value)}>
                            {data.projects.map(p => (
                              <option key={p.id} value={p.id}>
                                {p.key} · {p.name}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => linkProjectId && linkTaskMut.mutate({ id: activeTicket.id, projectId: linkProjectId })}
                          >
                            <Link2 size={13} /> Create Task
                          </button>
                        </div>
                      )
                    )}
                  </div>

                  <div className="panel" style={{ padding: 12, background: 'var(--surface-2)', marginBottom: 14 }}>
                    <div className="faint" style={{ fontSize: 11.5, marginBottom: 4 }}>
                      {activeTicket.contactName || activeTicket.customerName} · Opened {new Date(activeTicket.createdAt).toLocaleString()}
                    </div>
                    <div style={{ whiteSpace: 'pre-wrap', fontSize: 13.5 }}>{activeTicket.description}</div>
                    <CustomFieldsDisplay entityType="ticket" values={activeTicket.customFields} />
                  </div>

                  <div className="col" style={{ gap: 10, marginBottom: 16 }}>
                    {activeTicket.replies.map(r => (
                      <div
                        key={r.id}
                        className="panel"
                        style={{
                          padding: 12,
                          background: r.isInternal ? 'rgba(217, 119, 6, 0.08)' : r.authorType === 'staff' ? 'var(--surface)' : 'var(--surface-2)',
                          borderColor: r.isInternal ? 'var(--amber)' : 'var(--border)',
                        }}
                      >
                        <div className="row" style={{ gap: 6, marginBottom: 4 }}>
                          <strong style={{ fontSize: 12.5 }}>{r.authorName}</strong>
                          <span className="badge">{r.authorType}</span>
                          {r.isInternal && (
                            <span className="badge amber">
                              <Lock size={10} /> Internal Note
                            </span>
                          )}
                          <span className="sp" />
                          <span className="faint" style={{ fontSize: 11 }}>
                            {new Date(r.createdAt).toLocaleString()}
                          </span>
                        </div>
                        <div style={{ whiteSpace: 'pre-wrap', fontSize: 13 }}>{r.body}</div>
                      </div>
                    ))}
                  </div>

                  {can('tickets:write') && (
                    <form
                      className="col"
                      style={{ gap: 8 }}
                      onSubmit={e => {
                        e.preventDefault();
                        if (!replyBody.trim()) return;
                        replyMut.mutate({ id: activeTicket.id, body: replyBody.trim(), isInternal: isInternalNote });
                      }}
                    >
                      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                        <select
                          className="input"
                          style={{ width: 220 }}
                          value=""
                          onChange={e => {
                            const found = cannedReplies.find(c => c.id === e.target.value);
                            if (found) setReplyBody(prev => (prev ? `${prev}\n${found.body}` : found.body));
                          }}
                        >
                          <option value="">Insert canned reply…</option>
                          {cannedReplies.map(c => (
                            <option key={c.id} value={c.id}>
                              {c.title} {c.shortcut ? `(${c.shortcut})` : ''}
                            </option>
                          ))}
                        </select>
                        <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
                          <input type="checkbox" checked={isInternalNote} onChange={e => setIsInternalNote(e.target.checked)} />
                          <Lock size={12} /> Internal Note (hidden from client portal)
                        </label>
                      </div>
                      <textarea
                        className="input"
                        rows={3}
                        placeholder={isInternalNote ? 'Write an internal note for your team…' : 'Write a reply to the customer…'}
                        value={replyBody}
                        onChange={e => setReplyBody(e.target.value)}
                      />
                      <div className="row">
                        <span className="sp" />
                        <button type="submit" className="btn btn-primary btn-sm" disabled={replyMut.isPending}>
                          <Send size={13} /> {isInternalNote ? 'Add Internal Note' : 'Send Reply'}
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {tab === 'kb' && (
        <div className="grid2" style={{ alignItems: 'start', gap: 16 }}>
          <div className="col" style={{ gap: 14 }}>
            <div className="panel" style={{ padding: 16 }}>
              <h3 style={{ margin: '0 0 10px', fontSize: 15 }}>Categories</h3>
              {can('tickets:write') && (
                <form
                  className="row"
                  style={{ gap: 6, marginBottom: 12 }}
                  onSubmit={e => {
                    e.preventDefault();
                    if (!catName.trim()) return;
                    createKbCatMut.mutate({ name: catName.trim(), visibility: catVis });
                  }}
                >
                  <input className="input grow" placeholder="New category name" value={catName} onChange={e => setCatName(e.target.value)} />
                  <select className="input" style={{ width: 110 }} value={catVis} onChange={e => setCatVis(e.target.value as KbVisibility)}>
                    <option value="public">Public</option>
                    <option value="internal">Internal</option>
                  </select>
                  <button type="submit" className="btn btn-secondary btn-sm">
                    <FolderPlus size={13} /> Add
                  </button>
                </form>
              )}
              {kbCategories.map(c => (
                <div key={c.id} className="mini" style={{ padding: '8px 0' }}>
                  <div className="col grow">
                    <strong>{c.name}</strong>
                    <span className="faint" style={{ fontSize: 11.5 }}>
                      {c.articleCount} articles · /{c.slug}
                    </span>
                  </div>
                  <span className={`badge ${c.visibility === 'public' ? 'green' : 'amber'}`}>{c.visibility}</span>
                </div>
              ))}
              {kbCategories.length === 0 && (
                <span className="muted" style={{ fontSize: 12.5 }}>
                  No categories yet.
                </span>
              )}
            </div>

            {can('tickets:write') && (
              <form
                className="panel col"
                style={{ padding: 16, gap: 10 }}
                onSubmit={e => {
                  e.preventDefault();
                  if (!artTitle.trim() || !artBody.trim()) return;
                  createKbArtMut.mutate({
                    title: artTitle.trim(),
                    summary: artSummary.trim(),
                    categoryId: artCatId || null,
                    visibility: artVis,
                    status: artStatus,
                    bodyHtml: artBody.includes('<') ? artBody : `<p>${artBody.replace(/\n/g, '</p><p>')}</p>`,
                  });
                }}
              >
                <h3 style={{ margin: 0, fontSize: 15 }}>Publish Knowledge Base Article</h3>
                <input className="input" placeholder="Article title" value={artTitle} onChange={e => setArtTitle(e.target.value)} required />
                <input className="input" placeholder="Short summary" value={artSummary} onChange={e => setArtSummary(e.target.value)} />
                <div className="row" style={{ gap: 8 }}>
                  <select className="input grow" value={artCatId} onChange={e => setArtCatId(e.target.value)}>
                    <option value="">Uncategorized</option>
                    {kbCategories.map(c => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                  <select className="input" style={{ width: 110 }} value={artVis} onChange={e => setArtVis(e.target.value as KbVisibility)}>
                    <option value="public">Public</option>
                    <option value="internal">Internal</option>
                  </select>
                  <select className="input" style={{ width: 115 }} value={artStatus} onChange={e => setArtStatus(e.target.value as KbArticleStatus)}>
                    <option value="published">Published</option>
                    <option value="draft">Draft</option>
                  </select>
                </div>
                <textarea
                  className="input"
                  rows={5}
                  placeholder="Article content (plain text or HTML)…"
                  value={artBody}
                  onChange={e => setArtBody(e.target.value)}
                  required
                />
                <button type="submit" className="btn btn-primary btn-sm" disabled={createKbArtMut.isPending}>
                  <Plus size={13} /> Save Article
                </button>
              </form>
            )}
          </div>

          <div className="panel">
            <div className="panel-h">
              <h2>Articles ({kbArticles.length})</h2>
            </div>
            {kbArticles.length === 0 ? (
              <EmptyState icon={<BookOpen size={20} />} title="No articles yet" text="Create public self-service guides or internal staff playbooks." />
            ) : (
              kbArticles.map(a => (
                <div key={a.id} className="mini" style={{ padding: '12px 14px' }}>
                  <div className="col grow" style={{ gap: 3 }}>
                    <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                      <strong>{a.title}</strong>
                      <span className={`badge ${a.visibility === 'public' ? 'green' : 'amber'}`}>{a.visibility}</span>
                      <span className="badge">{a.status}</span>
                    </div>
                    <span className="faint" style={{ fontSize: 12 }}>
                      {a.categoryName || 'Uncategorized'} · {a.viewCount} views · {a.helpfulYes} helpful / {a.helpfulNo} unhelpful
                    </span>
                  </div>
                  {a.visibility === 'public' && a.status === 'published' && (
                    <a href={`/kb/${a.slug}`} target="_blank" rel="noreferrer" className="ibtn ibtn-xs" title="View public article">
                      <ExternalLink size={13} />
                    </a>
                  )}
                  {can('tickets:write') && (
                    <button type="button" className="ibtn ibtn-xs" onClick={() => deleteKbArtMut.mutate(a.id)} title="Delete article">
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {tab === 'departments' && (
        <div className="col" style={{ gap: 14 }}>
          {can('tickets:write') && (
            <form
              className="panel"
              style={{ padding: 14 }}
              onSubmit={e => {
                e.preventDefault();
                if (!deptName.trim()) return;
                createDeptMut.mutate({
                  name: deptName.trim(),
                  email: deptEmail.trim(),
                  slaFirstResponseMinutes: Number(deptFrMins) || 240,
                  slaResolutionMinutes: Number(deptResMins) || 2880,
                });
              }}
            >
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <input className="input grow" placeholder="Department name" value={deptName} onChange={e => setDeptName(e.target.value)} required />
                <input
                  className="input"
                  style={{ width: 200 }}
                  placeholder="Email (support@...)"
                  value={deptEmail}
                  onChange={e => setDeptEmail(e.target.value)}
                />
                <input
                  type="number"
                  className="input"
                  style={{ width: 140 }}
                  title="First Response SLA (minutes)"
                  value={deptFrMins}
                  onChange={e => setDeptFrMins(Number(e.target.value))}
                />
                <input
                  type="number"
                  className="input"
                  style={{ width: 140 }}
                  title="Resolution SLA (minutes)"
                  value={deptResMins}
                  onChange={e => setDeptResMins(Number(e.target.value))}
                />
                <button type="submit" className="btn btn-primary btn-sm">
                  <Plus size={13} /> Add Department
                </button>
              </div>
            </form>
          )}
          <div className="panel">
            {departments.map(d => (
              <div key={d.id} className="mini" style={{ padding: '12px 14px' }}>
                <div className="col grow">
                  <div className="row" style={{ gap: 6 }}>
                    <strong>{d.name}</strong>
                    {d.isDefault && <span className="badge green">Default</span>}
                  </div>
                  <span className="faint" style={{ fontSize: 12 }}>
                    {d.email || 'No email'} · First response SLA: {d.slaFirstResponseMinutes}m · Resolution SLA: {d.slaResolutionMinutes}m
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'canned' && (
        <div className="col" style={{ gap: 14 }}>
          {can('tickets:write') && (
            <form
              className="panel col"
              style={{ padding: 14, gap: 8 }}
              onSubmit={e => {
                e.preventDefault();
                if (!canTitle.trim() || !canBody.trim()) return;
                createCannedMut.mutate({ title: canTitle.trim(), shortcut: canShortcut.trim(), body: canBody.trim() });
              }}
            >
              <div className="row" style={{ gap: 8 }}>
                <input className="input grow" placeholder="Canned reply title" value={canTitle} onChange={e => setCanTitle(e.target.value)} required />
                <input className="input" style={{ width: 140 }} placeholder="/shortcut" value={canShortcut} onChange={e => setCanShortcut(e.target.value)} />
              </div>
              <textarea className="input" rows={3} placeholder="Predefined reply text…" value={canBody} onChange={e => setCanBody(e.target.value)} required />
              <div className="row">
                <span className="sp" />
                <button type="submit" className="btn btn-primary btn-sm">
                  <Plus size={13} /> Add Canned Reply
                </button>
              </div>
            </form>
          )}
          <div className="panel">
            {cannedReplies.map(c => (
              <div key={c.id} className="mini" style={{ padding: '12px 14px', alignItems: 'flex-start' }}>
                <div className="col grow" style={{ gap: 3 }}>
                  <div className="row" style={{ gap: 6 }}>
                    <strong>{c.title}</strong>
                    {c.shortcut && <code>{c.shortcut}</code>}
                  </div>
                  <div className="muted" style={{ fontSize: 12.5 }}>
                    {c.body}
                  </div>
                </div>
                {can('tickets:write') && (
                  <button type="button" className="ibtn ibtn-xs" onClick={() => deleteCannedMut.mutate(c.id)}>
                    <Trash2 size={13} />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'piping' && (
        <form onSubmit={handleSavePiping} className="panel col" style={{ padding: 18, gap: 12, maxWidth: 680 }}>
          <div className="row" style={{ gap: 8 }}>
            <Settings size={16} />
            <strong>Inbound Email Piping &amp; IMAP Ingestion</strong>
            <span className="sp" />
            <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
              <input type="checkbox" checked={pipeForm.enabled} onChange={e => setPipeForm(p => ({ ...p, enabled: e.target.checked }))} />
              Enabled
            </label>
          </div>
          {pipeCfg?.webhookUrl && (
            <div className="field">
              <label className="label">
                Inbound Webhook URL (POST with header <code>x-email-pipe-secret</code>)
              </label>
              <div className="row" style={{ gap: 6 }}>
                <input className="input grow" readOnly value={pipeCfg.webhookUrl} />
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    void navigator.clipboard.writeText(pipeCfg.webhookUrl);
                    toast('Email pipe URL copied');
                  }}
                >
                  <Copy size={13} /> Copy
                </button>
              </div>
            </div>
          )}
          <div className="grid2" style={{ gap: 10 }}>
            <div className="field">
              <label className="label">Inbound Support Email</label>
              <input
                className="input"
                placeholder="support@yourdomain.com"
                value={pipeForm.inboundAddress}
                onChange={e => setPipeForm(p => ({ ...p, inboundAddress: e.target.value }))}
              />
            </div>
            <div className="field">
              <label className="label">
                Webhook Secret {pipeCfg?.hasWebhookSecret && <span className="faint">(Saved: {pipeCfg.webhookSecretMasked})</span>}
              </label>
              <input
                type="password"
                className="input"
                placeholder={pipeCfg?.hasWebhookSecret ? 'Leave blank to keep secret' : 'Enter piping secret'}
                value={pipeForm.webhookSecret}
                onChange={e => setPipeForm(p => ({ ...p, webhookSecret: e.target.value }))}
              />
            </div>
            <div className="field">
              <label className="label">IMAP Host (optional)</label>
              <input
                className="input"
                placeholder="imap.yourdomain.com"
                value={pipeForm.imapHost}
                onChange={e => setPipeForm(p => ({ ...p, imapHost: e.target.value }))}
              />
            </div>
            <div className="field">
              <label className="label">IMAP Port</label>
              <input type="number" className="input" value={pipeForm.imapPort} onChange={e => setPipeForm(p => ({ ...p, imapPort: Number(e.target.value) }))} />
            </div>
            <div className="field">
              <label className="label">IMAP Username</label>
              <input className="input" value={pipeForm.imapUser} onChange={e => setPipeForm(p => ({ ...p, imapUser: e.target.value }))} />
            </div>
            <div className="field">
              <label className="label">IMAP Password {pipeCfg?.hasImapPassword && <span className="faint">(Saved)</span>}</label>
              <input
                type="password"
                className="input"
                value={pipeForm.imapPassword}
                onChange={e => setPipeForm(p => ({ ...p, imapPassword: e.target.value }))}
              />
            </div>
          </div>
          {can('workspace:manage') && (
            <div className="row">
              <span className="sp" />
              <button type="submit" className="btn btn-primary btn-sm" disabled={savePipingMut.isPending}>
                Save Email Piping Settings
              </button>
            </div>
          )}
        </form>
      )}

      {tab === 'sla' && <HelpdeskSlaPanel customers={customers} />}

      {showNewTicket && (
        <div className="modal-wrap">
          <div className="scrim" onClick={() => setShowNewTicket(false)} />
          <form className="modal fx-modal" onSubmit={handleCreateTicket}>
            <div className="modal-h">
              <h2>New Support Ticket</h2>
              <button type="button" className="ibtn ibtn-sm" onClick={() => setShowNewTicket(false)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-b col" style={{ gap: 10 }}>
              <div className="grid2" style={{ gap: 8 }}>
                <div className="field">
                  <label className="label">Customer</label>
                  <select
                    className="input"
                    value={ntCustomerId}
                    onChange={e => {
                      setNtCustomerId(e.target.value);
                      setNtContactId('');
                    }}
                    required
                  >
                    <option value="">Select customer…</option>
                    {customers.map(c => (
                      <option key={c.id} value={c.id}>
                        {c.companyName}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label className="label">Contact (for Contact-scoped SLA)</label>
                  <select className="input" value={ntContactId} onChange={e => setNtContactId(e.target.value)} disabled={!ntCustomerId}>
                    <option value="">Customer-wide / Primary Contact</option>
                    {(ntCustomer360Query.data?.contacts ?? []).map(ct => (
                      <option key={ct.id} value={ct.id}>
                        {ct.firstName} {ct.lastName} ({ct.email})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {ntSlaPreviewQuery.data?.preview.policy && (
                <div className="panel" style={{ padding: 10, background: 'var(--surface-2)', fontSize: 12 }}>
                  <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                    <ShieldCheck size={13} style={{ color: 'var(--accent)' }} />
                    <strong>Resolved SLA Tier: {ntSlaPreviewQuery.data.preview.policy.name}</strong>
                    <span className="badge">{ntSlaPreviewQuery.data.preview.coverage.replace(/_/g, ' ')}</span>
                  </div>
                  {ntSlaPreviewQuery.data.preview.estimatedFirstResponseDueAt && (
                    <div className="faint" style={{ marginTop: 4 }}>
                      First Response Due: {new Date(ntSlaPreviewQuery.data.preview.estimatedFirstResponseDueAt).toLocaleString()} · Resolution Due:{' '}
                      {ntSlaPreviewQuery.data.preview.estimatedResolutionDueAt
                        ? new Date(ntSlaPreviewQuery.data.preview.estimatedResolutionDueAt).toLocaleString()
                        : '—'}
                    </div>
                  )}
                </div>
              )}
              <div className="grid2" style={{ gap: 8 }}>
                <div className="field">
                  <label className="label">Department</label>
                  <select className="input" value={ntDeptId} onChange={e => setNtDeptId(e.target.value)}>
                    <option value="">Default department</option>
                    {departments.map(d => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label className="label">Priority</label>
                  <select className="input" value={ntPriority} onChange={e => setNtPriority(e.target.value as PortalTicketPriority)}>
                    {PORTAL_TICKET_PRIORITIES.map(p => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="field">
                <label className="label">Subject</label>
                <input className="input" value={ntSubject} onChange={e => setNtSubject(e.target.value)} required />
              </div>
              <div className="field">
                <label className="label">Description</label>
                <textarea className="input" rows={4} value={ntDesc} onChange={e => setNtDesc(e.target.value)} required />
              </div>
              <CustomFieldsInputs entityType="ticket" values={ntCustomFields} onChange={setNtCustomFields} />
            </div>
            <div className="modal-f">
              <button type="button" className="btn btn-secondary" onClick={() => setShowNewTicket(false)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={createTicketMut.isPending}>
                Create Ticket
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

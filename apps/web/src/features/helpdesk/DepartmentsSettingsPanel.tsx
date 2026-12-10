import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  Edit3,
  Globe,
  Inbox,
  Lock,
  Mail,
  Plus,
  RefreshCw,
  ShieldAlert,
  Star,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type { DepartmentAutoAssignMode, PortalTicketPriority, SlaPolicyDto, TicketDepartmentDto } from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';
import { useWorkspaceBootstrap } from '../pm/useWorkspace.js';

function formatDuration(mins: number): string {
  if (mins < 60) return `${mins}m`;
  const hrs = mins / 60;
  if (hrs < 24) return Number.isInteger(hrs) ? `${hrs}h` : `${hrs.toFixed(1)}h`;
  const days = hrs / 24;
  return Number.isInteger(days) ? `${days}d` : `${days.toFixed(1)}d`;
}

const COLOR_SWATCHES = ['#4b5bd6', '#16a34a', '#ea580c', '#dc2626', '#7c3aed', '#0891b2', '#d97706', '#475569'];

interface DeptFormState {
  name: string;
  email: string;
  fromName: string;
  replyToEmail: string;
  description: string;
  color: string;
  defaultPriority: PortalTicketPriority;
  autoAssignMode: DepartmentAutoAssignMode;
  defaultAssigneeId: string;
  slaPolicyId: string;
  slaFirstResponseMinutes: number;
  slaResolutionMinutes: number;
  isDefault: boolean;
  isActive: boolean;
  isPublic: boolean;
  autoReplyEnabled: boolean;
  imapEnabled: boolean;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  imapUser: string;
  imapPassword: string;
  imapFolder: string;
  imapDeleteAfterImport: boolean;
}

function emptyDeptForm(): DeptFormState {
  return {
    name: '',
    email: '',
    fromName: '',
    replyToEmail: '',
    description: '',
    color: '#4b5bd6',
    defaultPriority: 'medium',
    autoAssignMode: 'none',
    defaultAssigneeId: '',
    slaPolicyId: '',
    slaFirstResponseMinutes: 240,
    slaResolutionMinutes: 2880,
    isDefault: false,
    isActive: true,
    isPublic: true,
    autoReplyEnabled: true,
    imapEnabled: false,
    imapHost: '',
    imapPort: 993,
    imapSecure: true,
    imapUser: '',
    imapPassword: '',
    imapFolder: 'INBOX',
    imapDeleteAfterImport: false,
  };
}

function deptToForm(d: TicketDepartmentDto): DeptFormState {
  return {
    name: d.name,
    email: d.email,
    fromName: d.fromName,
    replyToEmail: d.replyToEmail,
    description: d.description,
    color: d.color || '#4b5bd6',
    defaultPriority: d.defaultPriority || 'medium',
    autoAssignMode: d.autoAssignMode || 'none',
    defaultAssigneeId: d.defaultAssigneeId ?? '',
    slaPolicyId: d.slaPolicyId ?? '',
    slaFirstResponseMinutes: d.slaFirstResponseMinutes,
    slaResolutionMinutes: d.slaResolutionMinutes,
    isDefault: d.isDefault,
    isActive: d.isActive,
    isPublic: d.isPublic,
    autoReplyEnabled: d.autoReplyEnabled,
    imapEnabled: d.imapEnabled,
    imapHost: d.imapHost,
    imapPort: d.imapPort || 993,
    imapSecure: d.imapSecure,
    imapUser: d.imapUser,
    imapPassword: '',
    imapFolder: d.imapFolder || 'INBOX',
    imapDeleteAfterImport: d.imapDeleteAfterImport,
  };
}

export function DepartmentsSettingsPanel({ canWrite = true }: { canWrite?: boolean }) {
  const qc = useQueryClient();
  const { data: ws } = useWorkspaceBootstrap(true);
  const members = ws?.members ?? [];

  const deptsQuery = useQuery<{ departments: TicketDepartmentDto[] }>({
    queryKey: ['helpdesk', 'departments'],
    queryFn: () => apiFetch('/api/v1/tickets/departments'),
  });
  const slaPoliciesQuery = useQuery<{ policies: SlaPolicyDto[] }>({
    queryKey: ['helpdesk', 'sla-policies'],
    queryFn: () => apiFetch('/api/v1/tickets/sla-policies'),
  });

  const departments = deptsQuery.data?.departments ?? [];
  const slaPolicies = slaPoliciesQuery.data?.policies ?? [];

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<TicketDepartmentDto | null>(null);
  const [form, setForm] = useState<DeptFormState>(emptyDeptForm);
  const [modalTab, setModalTab] = useState<'general' | 'routing' | 'imap'>('general');
  const [imapTestStatus, setImapTestStatus] = useState<{ ok: boolean; message: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const showNotice = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice(null), 4000);
  };

  const openCreate = () => {
    setEditing(null);
    setForm(emptyDeptForm());
    setModalTab('general');
    setImapTestStatus(null);
    setModalOpen(true);
  };

  const openEdit = (d: TicketDepartmentDto) => {
    setEditing(d);
    setForm(deptToForm(d));
    setModalTab('general');
    setImapTestStatus(null);
    setModalOpen(true);
  };

  const saveMut = useMutation({
    mutationFn: async () => {
      const payload: Record<string, unknown> = {
        name: form.name.trim(),
        email: form.email.trim(),
        fromName: form.fromName.trim(),
        replyToEmail: form.replyToEmail.trim(),
        description: form.description.trim(),
        color: form.color,
        defaultPriority: form.defaultPriority,
        autoAssignMode: form.autoAssignMode,
        defaultAssigneeId: form.defaultAssigneeId || null,
        slaPolicyId: form.slaPolicyId || null,
        slaFirstResponseMinutes: Number(form.slaFirstResponseMinutes) || 240,
        slaResolutionMinutes: Number(form.slaResolutionMinutes) || 2880,
        isDefault: form.isDefault,
        isActive: form.isActive,
        isPublic: form.isPublic,
        autoReplyEnabled: form.autoReplyEnabled,
        imapEnabled: form.imapEnabled,
        imapHost: form.imapHost.trim(),
        imapPort: Number(form.imapPort) || 993,
        imapSecure: form.imapSecure,
        imapUser: form.imapUser.trim(),
        imapFolder: form.imapFolder.trim() || 'INBOX',
        imapDeleteAfterImport: form.imapDeleteAfterImport,
      };
      if (form.imapPassword.trim()) {
        payload.imapPassword = form.imapPassword;
      }
      if (editing) {
        return apiFetch(`/api/v1/tickets/departments/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      }
      return apiFetch('/api/v1/tickets/departments', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['helpdesk', 'departments'] });
      setModalOpen(false);
      showNotice(editing ? `Department "${form.name}" updated.` : `Department "${form.name}" created.`);
    },
  });

  const quickPatchMut = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Record<string, unknown> }) =>
      apiFetch(`/api/v1/tickets/departments/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['helpdesk', 'departments'] }),
  });

  const deleteMut = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/tickets/departments/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['helpdesk', 'departments'] });
      showNotice('Department removed.');
    },
  });

  const testImapMut = useMutation({
    mutationFn: async () => {
      if (!editing) throw new Error('Save the department first to test its IMAP connection.');
      const res = await fetch(`/api/v1/tickets/departments/${editing.id}/test-imap`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          imapHost: form.imapHost,
          imapPort: Number(form.imapPort) || 993,
          imapSecure: form.imapSecure,
          imapUser: form.imapUser,
          imapPassword: form.imapPassword || undefined,
          imapFolder: form.imapFolder || 'INBOX',
        }),
      });
      const data = (await res.json()) as { ok: boolean; message: string };
      return data;
    },
    onSuccess: data => setImapTestStatus(data),
    onError: err => setImapTestStatus({ ok: false, message: err instanceof Error ? err.message : 'IMAP test failed' }),
  });

  const [syncingDeptId, setSyncingDeptId] = useState<string | null>(null);
  const pollDeptImapMut = useMutation({
    mutationFn: async (deptId: string) => {
      setSyncingDeptId(deptId);
      const res = await fetch(`/api/v1/tickets/departments/${deptId}/poll-imap`, {
        method: 'POST',
        credentials: 'include',
      });
      const data = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
      if (!res.ok) throw new Error(data.message || data.error || 'IMAP sync failed');
      return data;
    },
    onSuccess: data => {
      qc.invalidateQueries({ queryKey: ['helpdesk', 'departments'] });
      qc.invalidateQueries({ queryKey: ['helpdesk', 'tickets'] });
      showNotice(data.message || 'IMAP inbox synced.');
    },
    onError: err => {
      qc.invalidateQueries({ queryKey: ['helpdesk', 'departments'] });
      showNotice(err instanceof Error ? err.message : 'IMAP sync failed');
    },
    onSettled: () => setSyncingDeptId(null),
  });

  const memberName = (id: string | null) => members.find(m => m.id === id)?.name ?? 'Unassigned';
  const policyName = (id: string | null) => slaPolicies.find(p => p.id === id)?.name ?? null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>Helpdesk Departments &amp; Routing</h3>
          <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--text-3)' }}>
            Configure support queues, SLA targets, automatic agent assignment, portal visibility, and per-department IMAP inboxes.
          </p>
        </div>
        {canWrite && (
          <button type="button" className="btn btn-primary btn-sm" onClick={openCreate}>
            <Plus size={14} /> New Department
          </button>
        )}
      </div>

      {notice && (
        <div
          style={{
            padding: '10px 14px',
            borderRadius: 8,
            background: 'rgba(22, 163, 74, 0.12)',
            border: '1px solid rgba(22, 163, 74, 0.35)',
            color: 'var(--green)',
            fontSize: 12.5,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <CheckCircle2 size={14} /> {notice}
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: 12 }}>
        {departments.map(dept => {
          const slaName = policyName(dept.slaPolicyId);
          return (
            <div
              key={dept.id}
              className="card"
              style={{
                padding: 16,
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
                opacity: dept.isActive ? 1 : 0.65,
                borderLeft: `3px solid ${dept.color || '#4b5bd6'}`,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 14 }}>{dept.name}</strong>
                    {dept.isDefault && (
                      <span className="pill" style={{ background: 'rgba(75, 91, 214, 0.14)', color: 'var(--accent)', fontSize: 10.5 }}>
                        <Star size={10} /> Default
                      </span>
                    )}
                    {!dept.isActive && (
                      <span className="pill" style={{ background: 'var(--surface-2)', color: 'var(--text-3)', fontSize: 10.5 }}>
                        Inactive
                      </span>
                    )}
                    <span
                      className="pill"
                      style={{
                        background: 'var(--surface-2)',
                        color: 'var(--text-2)',
                        fontSize: 10.5,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 3,
                      }}
                      title={dept.isPublic ? 'Visible to customers in Client Portal' : 'Internal staff-only department'}
                    >
                      {dept.isPublic ? <Globe size={10} /> : <Lock size={10} />}
                      {dept.isPublic ? 'Portal Public' : 'Internal Only'}
                    </span>
                  </div>
                  {dept.description && (
                    <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 4, lineHeight: 1.4 }}>{dept.description}</div>
                  )}
                </div>
                <span className="pill" style={{ background: 'var(--surface-2)', color: 'var(--text-2)', fontSize: 11, flexShrink: 0 }}>
                  {dept.ticketCount ?? 0} tickets
                </span>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: 8,
                  padding: '10px 12px',
                  borderRadius: 8,
                  background: 'var(--surface-2)',
                  fontSize: 11.5,
                }}
              >
                <div>
                  <div style={{ color: 'var(--text-3)', marginBottom: 2 }}>Inbound / Reply-To Email</div>
                  <div style={{ fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {dept.email || <span style={{ color: 'var(--text-3)' }}>Workspace default</span>}
                  </div>
                </div>
                <div>
                  <div style={{ color: 'var(--text-3)', marginBottom: 2 }}>SLA Target</div>
                  <div style={{ fontWeight: 500 }}>
                    {slaName ? slaName : `FR ${formatDuration(dept.slaFirstResponseMinutes)} · Res ${formatDuration(dept.slaResolutionMinutes)}`}
                  </div>
                </div>
                <div>
                  <div style={{ color: 'var(--text-3)', marginBottom: 2 }}>Auto-Assignment</div>
                  <div style={{ fontWeight: 500, display: 'flex', alignItems: 'center', gap: 4 }}>
                    <Users size={11} />
                    {dept.autoAssignMode === 'none'
                      ? 'Manual queue'
                      : dept.autoAssignMode === 'specific'
                        ? memberName(dept.defaultAssigneeId)
                        : dept.autoAssignMode === 'round_robin'
                          ? 'Round robin'
                          : 'Least busy agent'}
                  </div>
                </div>
                <div>
                  <div style={{ color: 'var(--text-3)', marginBottom: 2 }}>IMAP Inbox Fetching</div>
                  <div style={{ fontWeight: 500, display: 'flex', alignItems: 'center', gap: 4 }}>
                    <Inbox size={11} />
                    {dept.imapEnabled && dept.imapHost ? (
                      <span style={{ color: dept.lastPollError ? 'var(--red)' : 'var(--green)' }}>
                        {dept.lastPollError ? 'Poll error' : `Active (${dept.imapHost})`}
                      </span>
                    ) : (
                      <span style={{ color: 'var(--text-3)' }}>Disabled</span>
                    )}
                  </div>
                  {dept.imapEnabled && dept.lastPolledAt && !dept.lastPollError && (
                    <div style={{ fontSize: 10.5, color: 'var(--text-3)', marginTop: 2 }}>
                      Last checked: {new Date(dept.lastPolledAt).toLocaleTimeString()}
                    </div>
                  )}
                </div>
              </div>

              {dept.lastPollError && (
                <div style={{ fontSize: 11, color: 'var(--red)', display: 'flex', alignItems: 'center', gap: 5 }}>
                  <ShieldAlert size={12} /> {dept.lastPollError}
                </div>
              )}

              {canWrite && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginTop: 'auto', paddingTop: 4 }}>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button type="button" className="btn btn-sm" onClick={() => openEdit(dept)}>
                      <Edit3 size={12} /> Configure
                    </button>
                    {dept.imapEnabled && dept.imapHost && (
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        disabled={syncingDeptId === dept.id}
                        onClick={() => pollDeptImapMut.mutate(dept.id)}
                        title="Immediately fetch unread (Unseen) emails from this department's IMAP inbox"
                      >
                        <RefreshCw size={12} /> {syncingDeptId === dept.id ? 'Syncing…' : 'Sync Now'}
                      </button>
                    )}
                    {!dept.isDefault && dept.isActive && (
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        onClick={() => quickPatchMut.mutate({ id: dept.id, patch: { isDefault: true } })}
                      >
                        Set Default
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      onClick={() => quickPatchMut.mutate({ id: dept.id, patch: { isActive: !dept.isActive } })}
                    >
                      {dept.isActive ? 'Deactivate' : 'Activate'}
                    </button>
                  </div>
                  {departments.length > 1 && (
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      style={{ color: 'var(--red)' }}
                      title="Delete department"
                      onClick={() => {
                        if (window.confirm(`Delete department "${dept.name}"? Existing tickets keep their department name.`)) {
                          deleteMut.mutate(dept.id);
                        }
                      }}
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {modalOpen && (
        <div className="modal-bg" onClick={() => setModalOpen(false)}>
          <div className="modal" onClick={e => e.stopPropagation()} style={{ width: 'min(660px, 95vw)', maxHeight: '90vh', display: 'flex', flexDirection: 'column' }}>
            <div className="modal-h">
              <div>
                <h3 style={{ margin: 0 }}>{editing ? `Configure Department — ${editing.name}` : 'Create Helpdesk Department'}</h3>
                <div style={{ fontSize: 12, color: 'var(--text-3)' }}>Set queue routing, SLA defaults, email identity, and optional IMAP inbox piping.</div>
              </div>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setModalOpen(false)}>
                <X size={15} />
              </button>
            </div>

            <div style={{ display: 'flex', gap: 6, padding: '0 18px 12px', borderBottom: '1px solid var(--border)' }}>
              {[
                { key: 'general', label: 'General & Email' },
                { key: 'routing', label: 'SLA & Auto-Assignment' },
                { key: 'imap', label: 'IMAP Inbox Piping' },
              ].map(t => (
                <button
                  key={t.key}
                  type="button"
                  className={`btn btn-sm ${modalTab === t.key ? 'btn-primary' : 'btn-ghost'}`}
                  onClick={() => setModalTab(t.key as typeof modalTab)}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <form
              onSubmit={e => {
                e.preventDefault();
                if (!form.name.trim()) return;
                saveMut.mutate();
              }}
              style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}
            >
              <div className="modal-b" style={{ display: 'flex', flexDirection: 'column', gap: 14, overflowY: 'auto' }}>
                {modalTab === 'general' && (
                  <>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                      <label className="field">
                        <span>Department Name *</span>
                        <input
                          className="input"
                          required
                          placeholder="e.g. Billing & Accounts"
                          value={form.name}
                          onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
                        />
                      </label>
                      <label className="field">
                        <span>Department Email Address</span>
                        <input
                          className="input"
                          type="email"
                          placeholder="billing@yourdomain.com"
                          value={form.email}
                          onChange={e => setForm(f => ({ ...f, email: e.target.value }))}
                        />
                      </label>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                      <label className="field">
                        <span>Outbound Sender Display Name</span>
                        <input
                          className="input"
                          placeholder="e.g. Acme Billing Desk"
                          value={form.fromName}
                          onChange={e => setForm(f => ({ ...f, fromName: e.target.value }))}
                        />
                      </label>
                      <label className="field">
                        <span>Custom Reply-To Address (optional)</span>
                        <input
                          className="input"
                          type="email"
                          placeholder="Defaults to Department Email"
                          value={form.replyToEmail}
                          onChange={e => setForm(f => ({ ...f, replyToEmail: e.target.value }))}
                        />
                      </label>
                    </div>

                    <label className="field">
                      <span>Description</span>
                      <textarea
                        className="input"
                        rows={2}
                        placeholder="Short description shown to clients in the portal when picking a department"
                        value={form.description}
                        onChange={e => setForm(f => ({ ...f, description: e.target.value }))}
                      />
                    </label>

                    <div>
                      <div style={{ fontSize: 12, fontWeight: 500, marginBottom: 6 }}>Queue Accent Color</div>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                        {COLOR_SWATCHES.map(c => (
                          <button
                            key={c}
                            type="button"
                            onClick={() => setForm(f => ({ ...f, color: c }))}
                            style={{
                              width: 24,
                              height: 24,
                              borderRadius: 999,
                              background: c,
                              border: form.color === c ? '2px solid var(--text)' : '2px solid transparent',
                              cursor: 'pointer',
                            }}
                          />
                        ))}
                        <input
                          type="color"
                          value={form.color}
                          onChange={e => setForm(f => ({ ...f, color: e.target.value }))}
                          style={{ width: 28, height: 24, border: 'none', background: 'transparent', cursor: 'pointer' }}
                        />
                      </div>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, paddingTop: 4 }}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' }}>
                        <input type="checkbox" checked={form.isPublic} onChange={e => setForm(f => ({ ...f, isPublic: e.target.checked }))} />
                        <span>Visible in Client Portal</span>
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={form.autoReplyEnabled}
                          onChange={e => setForm(f => ({ ...f, autoReplyEnabled: e.target.checked }))}
                        />
                        <span>Send automatic confirmation email</span>
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' }}>
                        <input type="checkbox" checked={form.isDefault} onChange={e => setForm(f => ({ ...f, isDefault: e.target.checked }))} />
                        <span>Set as Default Department</span>
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' }}>
                        <input type="checkbox" checked={form.isActive} onChange={e => setForm(f => ({ ...f, isActive: e.target.checked }))} />
                        <span>Active (accepting new tickets)</span>
                      </label>
                    </div>
                  </>
                )}

                {modalTab === 'routing' && (
                  <>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                      <label className="field">
                        <span>Default Ticket Priority</span>
                        <select
                          className="input"
                          value={form.defaultPriority}
                          onChange={e => setForm(f => ({ ...f, defaultPriority: e.target.value as PortalTicketPriority }))}
                        >
                          <option value="low">Low</option>
                          <option value="medium">Medium</option>
                          <option value="high">High</option>
                          <option value="urgent">Urgent</option>
                        </select>
                      </label>
                      <label className="field">
                        <span>Linked SLA Tier Policy (optional)</span>
                        <select
                          className="input"
                          value={form.slaPolicyId}
                          onChange={e => setForm(f => ({ ...f, slaPolicyId: e.target.value }))}
                        >
                          <option value="">Use manual SLA minutes below</option>
                          {slaPolicies.map(p => (
                            <option key={p.id} value={p.id}>
                              {p.name} ({p.businessHoursMode === '24x7' ? '24×7' : 'Business hrs'})
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                      <label className="field">
                        <span>First Response SLA (minutes) — {formatDuration(form.slaFirstResponseMinutes)}</span>
                        <input
                          className="input"
                          type="number"
                          min={5}
                          max={43200}
                          value={form.slaFirstResponseMinutes}
                          onChange={e => setForm(f => ({ ...f, slaFirstResponseMinutes: Number(e.target.value) || 240 }))}
                        />
                      </label>
                      <label className="field">
                        <span>Resolution SLA (minutes) — {formatDuration(form.slaResolutionMinutes)}</span>
                        <input
                          className="input"
                          type="number"
                          min={15}
                          max={129600}
                          value={form.slaResolutionMinutes}
                          onChange={e => setForm(f => ({ ...f, slaResolutionMinutes: Number(e.target.value) || 2880 }))}
                        />
                      </label>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                      <label className="field">
                        <span>Auto-Assignment Strategy</span>
                        <select
                          className="input"
                          value={form.autoAssignMode}
                          onChange={e => setForm(f => ({ ...f, autoAssignMode: e.target.value as DepartmentAutoAssignMode }))}
                        >
                          <option value="none">Manual (Leave Unassigned)</option>
                          <option value="specific">Assign to Specific Agent</option>
                          <option value="round_robin">Round Robin across Team</option>
                          <option value="least_busy">Least Busy Agent (Fewest Open Tickets)</option>
                        </select>
                      </label>
                      {form.autoAssignMode === 'specific' && (
                        <label className="field">
                          <span>Default Assigned Agent</span>
                          <select
                            className="input"
                            value={form.defaultAssigneeId}
                            onChange={e => setForm(f => ({ ...f, defaultAssigneeId: e.target.value }))}
                          >
                            <option value="">Select staff member…</option>
                            {members.map(m => (
                              <option key={m.id} value={m.id}>
                                {m.name} ({m.email})
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                    </div>
                  </>
                )}

                {modalTab === 'imap' && (
                  <>
                    <div
                      style={{
                        padding: '10px 12px',
                        borderRadius: 8,
                        background: 'var(--surface-2)',
                        fontSize: 12,
                        color: 'var(--text-2)',
                        display: 'flex',
                        gap: 8,
                        alignItems: 'flex-start',
                      }}
                    >
                      <Mail size={15} style={{ flexShrink: 0, marginTop: 2, color: 'var(--accent)' }} />
                      <div>
                        Connect a dedicated IMAP mailbox (e.g. <code>billing@company.com</code>) to automatically convert incoming HTML &amp; plain-text
                        emails into tickets in this department every 5 minutes.
                      </div>
                    </div>

                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 500, cursor: 'pointer' }}>
                      <input type="checkbox" checked={form.imapEnabled} onChange={e => setForm(f => ({ ...f, imapEnabled: e.target.checked }))} />
                      <span>Enable IMAP Inbox Polling for this Department</span>
                    </label>

                    <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr', gap: 10 }}>
                      <label className="field">
                        <span>IMAP Host</span>
                        <input
                          className="input"
                          placeholder="imap.gmail.com"
                          value={form.imapHost}
                          onChange={e => setForm(f => ({ ...f, imapHost: e.target.value }))}
                        />
                      </label>
                      <label className="field">
                        <span>Port</span>
                        <input
                          className="input"
                          type="number"
                          value={form.imapPort}
                          onChange={e => setForm(f => ({ ...f, imapPort: Number(e.target.value) || 993 }))}
                        />
                      </label>
                      <label className="field">
                        <span>Folder</span>
                        <input
                          className="input"
                          placeholder="INBOX"
                          value={form.imapFolder}
                          onChange={e => setForm(f => ({ ...f, imapFolder: e.target.value }))}
                        />
                      </label>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                      <label className="field">
                        <span>IMAP Username / Email</span>
                        <input
                          className="input"
                          placeholder="support@yourdomain.com"
                          value={form.imapUser}
                          onChange={e => setForm(f => ({ ...f, imapUser: e.target.value }))}
                        />
                      </label>
                      <label className="field">
                        <span>IMAP Password / App Password {editing?.hasImapPassword ? '(Saved — leave blank to keep)' : ''}</span>
                        <input
                          className="input"
                          type="password"
                          placeholder={editing?.hasImapPassword ? '••••••••••••' : 'Enter password'}
                          value={form.imapPassword}
                          onChange={e => setForm(f => ({ ...f, imapPassword: e.target.value }))}
                        />
                      </label>
                    </div>

                    <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' }}>
                        <input type="checkbox" checked={form.imapSecure} onChange={e => setForm(f => ({ ...f, imapSecure: e.target.checked }))} />
                        <span>Use SSL/TLS (recommended for port 993)</span>
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={form.imapDeleteAfterImport}
                          onChange={e => setForm(f => ({ ...f, imapDeleteAfterImport: e.target.checked }))}
                        />
                        <span>Delete message from mailbox after importing</span>
                      </label>
                    </div>

                    {editing && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={testImapMut.isPending || !form.imapHost}
                          onClick={() => testImapMut.mutate()}
                        >
                          <RefreshCw size={12} /> {testImapMut.isPending ? 'Testing…' : 'Test IMAP Connection'}
                        </button>
                        {imapTestStatus && (
                          <span style={{ fontSize: 12, color: imapTestStatus.ok ? 'var(--green)' : 'var(--red)' }}>{imapTestStatus.message}</span>
                        )}
                      </div>
                    )}
                  </>
                )}

                {saveMut.isError && (
                  <div style={{ color: 'var(--red)', fontSize: 12.5 }}>
                    {saveMut.error instanceof Error ? saveMut.error.message : 'Unable to save department'}
                  </div>
                )}
              </div>

              <div className="modal-f">
                <button type="button" className="btn" onClick={() => setModalOpen(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={saveMut.isPending || !form.name.trim()}>
                  {saveMut.isPending ? 'Saving…' : editing ? 'Save Department' : 'Create Department'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

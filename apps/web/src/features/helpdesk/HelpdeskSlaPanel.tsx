import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, Check, Clock, Hash, Plus, ShieldCheck, Trash2, Users } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import {
  DEFAULT_SLA_BUSINESS_HOURS,
  DEFAULT_SLA_TARGETS,
  NUMBERING_MODES,
  NUMBERING_RESET_CYCLES,
  formatDocumentNumber,
  type ContactDto,
  type CustomerDto,
  type DocumentNumberingConfigDto,
  type NumberingMode,
  type NumberingResetCycle,
  type SlaBusinessHoursMode,
  type SlaContractDto,
  type SlaPolicyDto,
} from '@crm-studio/shared';
import { CustomerSelect } from '../../components/CustomerSelect.js';
import { DatePicker } from '../../components/DatePicker.js';
import { useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';

function contractBadgeClass(status: SlaContractDto['effectiveStatus']): string {
  if (status === 'active') return 'green';
  if (status === 'expiring_soon') return 'amber';
  if (status === 'expired' || status === 'suspended') return 'red';
  return '';
}

function fmtMins(mins: number): string {
  if (mins < 60) return `${mins}m`;
  if (mins % 60 === 0) return `${mins / 60}h`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m`;
}

export function HelpdeskSlaPanel({ customers }: { customers: CustomerDto[] }) {
  const { can } = useAuth();
  const canWrite = can('tickets:write');
  const canManage = can('workspace:manage');
  const { toast } = useToast();
  const qc = useQueryClient();

  const policiesQuery = useQuery({
    queryKey: ['helpdesk', 'sla-policies'],
    queryFn: () => apiFetch<{ policies: SlaPolicyDto[] }>('/api/v1/tickets/sla-policies'),
  });

  const contractsQuery = useQuery({
    queryKey: ['helpdesk', 'sla-contracts'],
    queryFn: () => apiFetch<{ contracts: SlaContractDto[] }>('/api/v1/tickets/sla-contracts'),
  });

  const numberingQuery = useQuery({
    queryKey: ['billing', 'numbering'],
    queryFn: () => apiFetch<{ configs: DocumentNumberingConfigDto[] }>('/api/v1/billing/numbering'),
  });

  const ticketNumbering = numberingQuery.data?.configs.find(c => c.documentType === 'ticket') ?? null;

  // Ticket numbering form
  const [numForm, setNumForm] = useState({
    prefix: 'TKT-',
    suffix: '',
    mode: 'date_serial' as NumberingMode,
    customPattern: '{PREFIX}{YYYY}-{SEQ:4}{SUFFIX}',
    padding: 4,
    randomLength: 6,
    resetCycle: 'yearly' as NumberingResetCycle,
    nextSequence: 1,
  });

  useEffect(() => {
    if (!ticketNumbering) return;
    setNumForm({
      prefix: ticketNumbering.prefix,
      suffix: ticketNumbering.suffix,
      mode: ticketNumbering.mode,
      customPattern: ticketNumbering.customPattern,
      padding: ticketNumbering.padding,
      randomLength: ticketNumbering.randomLength,
      resetCycle: ticketNumbering.resetCycle,
      nextSequence: ticketNumbering.nextSequence,
    });
  }, [ticketNumbering?.id, ticketNumbering?.updatedAt]);

  const liveTicketPreview = formatDocumentNumber(
    {
      mode: numForm.mode,
      prefix: numForm.prefix,
      suffix: numForm.suffix,
      padding: numForm.padding,
      randomLength: numForm.randomLength,
      customPattern: numForm.customPattern,
    },
    { sequenceNumber: numForm.nextSequence, clientCode: 'ACME' },
  );

  const saveNumberingMut = useMutation({
    mutationFn: () =>
      apiFetch<{ config: DocumentNumberingConfigDto }>('/api/v1/billing/numbering/ticket', {
        method: 'PATCH',
        body: JSON.stringify(numForm),
      }),
    onSuccess: res => {
      qc.setQueryData<{ configs: DocumentNumberingConfigDto[]; branding?: unknown }>(['billing', 'numbering'], prev => {
        if (!prev) return prev;
        const exists = prev.configs.some(c => c.documentType === 'ticket');
        return {
          ...prev,
          configs: exists ? prev.configs.map(c => (c.documentType === 'ticket' ? res.config : c)) : [...prev.configs, res.config],
        };
      });
      void qc.invalidateQueries({ queryKey: ['billing', 'numbering'] });
      toast(`Ticket numbering updated — next preview: ${res.config.preview}`);
    },
    onError: (err: Error) => toast(err.message),
  });

  // New SLA Policy form
  const [showNewPolicy, setShowNewPolicy] = useState(false);
  const [polName, setPolName] = useState('');
  const [polCode, setPolCode] = useState('');
  const [polDesc, setPolDesc] = useState('');
  const [polMode, setPolMode] = useState<SlaBusinessHoursMode>('business_hours');
  const [polTz, setPolTz] = useState(DEFAULT_SLA_BUSINESS_HOURS.timezone);
  const [polStartHr, setPolStartHr] = useState(9);
  const [polEndHr, setPolEndHr] = useState(17);
  const [polDefault, setPolDefault] = useState(false);
  const [polTargets, setPolTargets] = useState(DEFAULT_SLA_TARGETS);

  const createPolicyMut = useMutation({
    mutationFn: () =>
      apiFetch<{ policy: SlaPolicyDto }>('/api/v1/tickets/sla-policies', {
        method: 'POST',
        body: JSON.stringify({
          name: polName.trim(),
          code: polCode.trim().toUpperCase(),
          description: polDesc.trim(),
          isDefault: polDefault,
          isActive: true,
          businessHoursMode: polMode,
          businessHours: {
            timezone: polTz.trim() || 'UTC',
            workDays: polMode === '24x7' ? [0, 1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5],
            startHour: polMode === '24x7' ? 0 : Number(polStartHr) || 9,
            endHour: polMode === '24x7' ? 24 : Number(polEndHr) || 17,
          },
          targets: polTargets,
          pauseOnStatuses: ['on_hold', 'answered'],
        }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['helpdesk', 'sla-policies'] });
      toast('SLA Policy tier created');
      setShowNewPolicy(false);
      setPolName('');
      setPolCode('');
      setPolDesc('');
    },
    onError: (err: Error) => toast(err.message),
  });

  const deletePolicyMut = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/tickets/sla-policies/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['helpdesk', 'sla-policies'] });
      toast('SLA Policy deleted');
    },
    onError: (err: Error) => toast(err.message),
  });

  // New SLA Contract form
  const [showNewContract, setShowNewContract] = useState(false);
  const [conCustomerId, setConCustomerId] = useState('');
  const [conPolicyId, setConPolicyId] = useState('');
  const [conName, setConName] = useState('');
  const [conContactIds, setConContactIds] = useState<string[]>([]);
  const [conStartsAt, setConStartsAt] = useState(() => new Date().toISOString().slice(0, 10));
  const [conEndsAt, setConEndsAt] = useState(() => new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10));
  const [conTicketsPerMonth, setConTicketsPerMonth] = useState('');
  const [conSupportHours, setConSupportHours] = useState('');
  const [conAutoRenew, setConAutoRenew] = useState(true);
  const [conNotes, setConNotes] = useState('');

  // Load selected customer's contacts for contact-scoped SLA contracts
  const customer360Query = useQuery({
    queryKey: ['crm', 'customer360', conCustomerId],
    queryFn: () => apiFetch<{ contacts: ContactDto[] }>(`/api/v1/customers/${conCustomerId}`),
    enabled: Boolean(conCustomerId),
  });

  const customerContacts = customer360Query.data?.contacts ?? [];

  const createContractMut = useMutation({
    mutationFn: () =>
      apiFetch<{ contract: SlaContractDto }>('/api/v1/tickets/sla-contracts', {
        method: 'POST',
        body: JSON.stringify({
          customerId: conCustomerId,
          slaPolicyId: conPolicyId,
          name: conName.trim(),
          contactIds: conContactIds,
          startsAt: conStartsAt,
          endsAt: conEndsAt,
          status: 'active',
          includedTicketsPerMonth: conTicketsPerMonth ? Number(conTicketsPerMonth) : null,
          includedSupportHours: conSupportHours ? Number(conSupportHours) : null,
          autoRenew: conAutoRenew,
          notes: conNotes.trim(),
        }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['helpdesk', 'sla-contracts'] });
      toast('Customer SLA contract assigned');
      setShowNewContract(false);
      setConName('');
      setConContactIds([]);
      setConNotes('');
    },
    onError: (err: Error) => toast(err.message),
  });

  const toggleContractMut = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'active' | 'suspended' }) =>
      apiFetch(`/api/v1/tickets/sla-contracts/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['helpdesk', 'sla-contracts'] });
      toast('SLA contract status updated');
    },
    onError: (err: Error) => toast(err.message),
  });

  const deleteContractMut = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/tickets/sla-contracts/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['helpdesk', 'sla-contracts'] });
      toast('SLA contract removed');
    },
    onError: (err: Error) => toast(err.message),
  });

  const policies = policiesQuery.data?.policies ?? [];
  const contracts = contractsQuery.data?.contracts ?? [];

  function handleSaveNumbering(e: FormEvent) {
    e.preventDefault();
    saveNumberingMut.mutate();
  }

  return (
    <div className="col" style={{ gap: 16 }}>
      {/* 1. Ticket Numbering Configuration */}
      <form onSubmit={handleSaveNumbering} className="panel" style={{ padding: 16 }}>
        <div className="row" style={{ gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
          <Hash size={16} />
          <div className="col grow">
            <strong>Support Ticket Numbering Format</strong>
            <span className="faint" style={{ fontSize: 12 }}>
              Uses the same enterprise numbering engine as Invoices &amp; Estimates. Supports <code>{'{PREFIX}'}</code>, <code>{'{YYYY}'}</code>,{' '}
              <code>{'{MM}'}</code>, <code>{'{CLIENT_CODE}'}</code>, and <code>{'{SEQ:4}'}</code>.
            </span>
          </div>
          <span className="badge blue" style={{ fontSize: 12.5 }}>
            Next Preview: <code>{liveTicketPreview}</code>
          </span>
        </div>

        {!canManage && (
          <div className="faint" style={{ fontSize: 12, marginBottom: 10 }}>
            Workspace management permission (<code>workspace:manage</code>) is required to edit ticket numbering.
          </div>
        )}

        <div className="grid3" style={{ gap: 10 }}>
          <div className="field">
            <label className="label">Prefix</label>
            <input className="input" disabled={!canManage} value={numForm.prefix} onChange={e => setNumForm(p => ({ ...p, prefix: e.target.value }))} />
          </div>
          <div className="field">
            <label className="label">Suffix (optional)</label>
            <input
              className="input"
              disabled={!canManage}
              placeholder="e.g. -SUP"
              value={numForm.suffix}
              onChange={e => setNumForm(p => ({ ...p, suffix: e.target.value }))}
            />
          </div>
          <div className="field">
            <label className="label">Format Mode</label>
            <select
              className="input"
              disabled={!canManage}
              value={numForm.mode}
              onChange={e => setNumForm(p => ({ ...p, mode: e.target.value as NumberingMode }))}
            >
              {NUMBERING_MODES.map(fmt => (
                <option key={fmt} value={fmt}>
                  {fmt === 'serial'
                    ? 'Serial / Sequential'
                    : fmt === 'date_serial'
                      ? 'Date + Serial Hybrid'
                      : fmt === 'random_alnum'
                        ? 'Random Alphanumeric'
                        : fmt === 'random_numeric'
                          ? 'Random Numeric'
                          : 'Custom Token Pattern'}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid3" style={{ gap: 10, marginTop: 10 }}>
          <div className="field">
            <label className="label">Reset Cycle</label>
            <select
              className="input"
              disabled={!canManage}
              value={numForm.resetCycle}
              onChange={e => setNumForm(p => ({ ...p, resetCycle: e.target.value as NumberingResetCycle }))}
            >
              {NUMBERING_RESET_CYCLES.map(rc => (
                <option key={rc} value={rc}>
                  {rc === 'never' ? 'Never reset' : rc === 'yearly' ? 'Reset yearly (Jan 1)' : 'Reset monthly (1st of month)'}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label className="label">Sequence Padding</label>
            <input
              type="number"
              min={1}
              max={12}
              className="input"
              disabled={!canManage}
              value={numForm.padding}
              onChange={e => setNumForm(p => ({ ...p, padding: Math.max(1, Math.min(12, Number(e.target.value) || 4)) }))}
            />
          </div>
          <div className="field">
            <label className="label">Next Sequence #</label>
            <input
              type="number"
              min={1}
              className="input"
              disabled={!canManage}
              value={numForm.nextSequence}
              onChange={e => setNumForm(p => ({ ...p, nextSequence: Math.max(1, Number(e.target.value) || 1) }))}
            />
          </div>
          {(numForm.mode === 'random_alnum' || numForm.mode === 'random_numeric' || numForm.mode === 'custom') && (
            <div className="field">
              <label className="label">Random Code Length</label>
              <input
                type="number"
                min={4}
                max={16}
                className="input"
                disabled={!canManage}
                value={numForm.randomLength}
                onChange={e => setNumForm(p => ({ ...p, randomLength: Math.max(4, Math.min(16, Number(e.target.value) || 6)) }))}
              />
            </div>
          )}
          {numForm.mode === 'custom' && (
            <div className="field" style={{ gridColumn: 'span 2' }}>
              <label className="label">Custom Pattern</label>
              <input
                className="input"
                disabled={!canManage}
                value={numForm.customPattern}
                onChange={e => setNumForm(p => ({ ...p, customPattern: e.target.value }))}
              />
            </div>
          )}
        </div>

        {canManage && (
          <div className="row" style={{ marginTop: 12 }}>
            <span className="sp" />
            <button type="submit" className="btn btn-primary btn-sm" disabled={saveNumberingMut.isPending}>
              <Check size={13} /> Save Ticket Numbering
            </button>
          </div>
        )}
      </form>

      {/* 2. SLA Tiers / Policies */}
      <div className="panel" style={{ padding: 16 }}>
        <div className="row" style={{ gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
          <ShieldCheck size={16} />
          <div className="col grow">
            <strong>SLA Tiers &amp; Policies ({policies.length})</strong>
            <span className="faint" style={{ fontSize: 12 }}>
              ITIL-aligned response &amp; resolution matrices with 24×7 vs business-hours scheduling and automatic clock pause on On Hold / Answered.
            </span>
          </div>
          {canWrite && (
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setShowNewPolicy(v => !v)}>
              <Plus size={13} /> New SLA Tier
            </button>
          )}
        </div>

        {showNewPolicy && (
          <form
            onSubmit={e => {
              e.preventDefault();
              createPolicyMut.mutate();
            }}
            className="panel"
            style={{ padding: 14, background: 'var(--surface-2)', marginBottom: 12 }}
          >
            <div className="grid3" style={{ gap: 10 }}>
              <div className="field">
                <label className="label">Tier Name *</label>
                <input className="input" required placeholder="e.g. Platinum 24×7" value={polName} onChange={e => setPolName(e.target.value)} />
              </div>
              <div className="field">
                <label className="label">Code</label>
                <input className="input" placeholder="e.g. PLAT" value={polCode} onChange={e => setPolCode(e.target.value)} />
              </div>
              <div className="field">
                <label className="label">Coverage Mode</label>
                <select className="input" value={polMode} onChange={e => setPolMode(e.target.value as SlaBusinessHoursMode)}>
                  <option value="business_hours">Business Hours (Mon–Fri)</option>
                  <option value="24x7">24×7 Round-the-Clock</option>
                </select>
              </div>
            </div>
            {polMode === 'business_hours' && (
              <div className="grid3" style={{ gap: 10, marginTop: 8 }}>
                <div className="field">
                  <label className="label">Timezone (IANA)</label>
                  <input className="input" value={polTz} onChange={e => setPolTz(e.target.value)} placeholder="UTC or Africa/Lagos" />
                </div>
                <div className="field">
                  <label className="label">Start Hour (0-23)</label>
                  <input type="number" min={0} max={23} className="input" value={polStartHr} onChange={e => setPolStartHr(Number(e.target.value))} />
                </div>
                <div className="field">
                  <label className="label">End Hour (1-24)</label>
                  <input type="number" min={1} max={24} className="input" value={polEndHr} onChange={e => setPolEndHr(Number(e.target.value))} />
                </div>
              </div>
            )}
            <div className="field" style={{ marginTop: 8 }}>
              <label className="label">Description</label>
              <input className="input" value={polDesc} onChange={e => setPolDesc(e.target.value)} placeholder="Who this SLA tier applies to…" />
            </div>
            <div style={{ marginTop: 10 }}>
              <div className="label" style={{ marginBottom: 6 }}>
                Targets by Priority (minutes)
              </div>
              <div className="grid2" style={{ gap: 8 }}>
                {(['urgent', 'high', 'medium', 'low'] as const).map(pri => (
                  <div
                    key={pri}
                    className="row"
                    style={{ gap: 6, background: 'var(--surface)', padding: 8, borderRadius: 8, border: '1px solid var(--border)' }}
                  >
                    <span className={`badge ${pri === 'urgent' ? 'red' : pri === 'high' ? 'amber' : ''}`} style={{ width: 64, justifyContent: 'center' }}>
                      {pri}
                    </span>
                    <input
                      type="number"
                      min={5}
                      className="input"
                      title="First Response (min)"
                      value={polTargets[pri].firstResponseMinutes}
                      onChange={e =>
                        setPolTargets(prev => ({
                          ...prev,
                          [pri]: { ...prev[pri], firstResponseMinutes: Number(e.target.value) || 60 },
                        }))
                      }
                    />
                    <span className="faint" style={{ fontSize: 11 }}>
                      FR / Res
                    </span>
                    <input
                      type="number"
                      min={15}
                      className="input"
                      title="Resolution (min)"
                      value={polTargets[pri].resolutionMinutes}
                      onChange={e =>
                        setPolTargets(prev => ({
                          ...prev,
                          [pri]: { ...prev[pri], resolutionMinutes: Number(e.target.value) || 240 },
                        }))
                      }
                    />
                  </div>
                ))}
              </div>
            </div>
            <div className="row" style={{ marginTop: 10 }}>
              <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
                <input type="checkbox" checked={polDefault} onChange={e => setPolDefault(e.target.checked)} />
                Set as default fallback SLA tier
              </label>
              <span className="sp" />
              <button type="submit" className="btn btn-primary btn-sm" disabled={createPolicyMut.isPending}>
                Create SLA Tier
              </button>
            </div>
          </form>
        )}

        <div className="grid3" style={{ gap: 10 }}>
          {policies.map(pol => (
            <div key={pol.id} className="panel" style={{ padding: 12, background: 'var(--surface-2)' }}>
              <div className="row" style={{ gap: 6, marginBottom: 6 }}>
                <strong>{pol.name}</strong>
                {pol.code && <code>{pol.code}</code>}
                {pol.isDefault && <span className="badge blue">Default</span>}
                <span className="sp" />
                {canWrite && !pol.isDefault && (
                  <button type="button" className="btn btn-ghost btn-sm" style={{ color: 'var(--red)' }} onClick={() => deletePolicyMut.mutate(pol.id)}>
                    <Trash2 size={12} />
                  </button>
                )}
              </div>
              <div className="faint" style={{ fontSize: 11.5, marginBottom: 8 }}>
                <Clock size={11} style={{ verticalAlign: -1 }} />{' '}
                {pol.businessHoursMode === '24x7'
                  ? '24×7 Coverage'
                  : `Business Hours (${pol.businessHours.startHour}:00–${pol.businessHours.endHour}:00 ${pol.businessHours.timezone})`}
              </div>
              <div className="col" style={{ gap: 4, fontSize: 11.5 }}>
                {(['urgent', 'high', 'medium', 'low'] as const).map(pri => (
                  <div key={pri} className="row" style={{ justifyContent: 'space-between' }}>
                    <span style={{ textTransform: 'capitalize', fontWeight: 600 }}>{pri}</span>
                    <span>
                      FR {fmtMins(pol.targets[pri].firstResponseMinutes)} · Res {fmtMins(pol.targets[pri].resolutionMinutes)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* 3. Customer & Contact SLA Contracts */}
      <div className="panel" style={{ padding: 16 }}>
        <div className="row" style={{ gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
          <CalendarClock size={16} />
          <div className="col grow">
            <strong>Customer &amp; Contact SLA Contracts ({contracts.length})</strong>
            <span className="faint" style={{ fontSize: 12 }}>
              Bind specific SLA tiers to customers (or named VIP contacts) for an explicit contract period. Tickets automatically inherit the highest-precedence
              active contract.
            </span>
          </div>
          {canWrite && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => {
                if (!conPolicyId && policies[0]) setConPolicyId(policies[0].id);
                setShowNewContract(v => !v);
              }}
            >
              <Plus size={13} /> Assign Customer SLA Contract
            </button>
          )}
        </div>

        {showNewContract && (
          <form
            onSubmit={e => {
              e.preventDefault();
              createContractMut.mutate();
            }}
            className="panel"
            style={{ padding: 14, background: 'var(--surface-2)', marginBottom: 12 }}
          >
            <div className="grid3" style={{ gap: 10 }}>
              <div className="field">
                <label className="label">Customer *</label>
                <CustomerSelect
                  customers={customers}
                  value={conCustomerId}
                  onChange={val => {
                    setConCustomerId(val);
                    setConContactIds([]);
                  }}
                  placeholder="Search & select customer…"
                />
              </div>
              <div className="field">
                <label className="label">SLA Tier / Policy *</label>
                <select className="input" required value={conPolicyId} onChange={e => setConPolicyId(e.target.value)}>
                  <option value="">Select SLA policy…</option>
                  {policies.map(p => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.businessHoursMode === '24x7' ? '24×7' : 'Business Hours'})
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label className="label">SLA Contract Title *</label>
                <input className="input" required placeholder="e.g. FY2026 Enterprise Support SLA" value={conName} onChange={e => setConName(e.target.value)} />
              </div>
            </div>

            <div className="grid3" style={{ gap: 10, marginTop: 10 }}>
              <div className="field">
                <label className="label">Contract Start Date *</label>
                <DatePicker required value={conStartsAt} onChange={setConStartsAt} />
              </div>
              <div className="field">
                <label className="label">Contract End Date *</label>
                <DatePicker required value={conEndsAt} onChange={setConEndsAt} presets="due" />
              </div>
              <div className="field">
                <label className="label">Monthly Tickets / Support Hours</label>
                <div className="row" style={{ gap: 6 }}>
                  <input
                    type="number"
                    min={1}
                    className="input"
                    placeholder="Tickets/mo"
                    value={conTicketsPerMonth}
                    onChange={e => setConTicketsPerMonth(e.target.value)}
                  />
                  <input
                    type="number"
                    min={1}
                    className="input"
                    placeholder="Hours"
                    value={conSupportHours}
                    onChange={e => setConSupportHours(e.target.value)}
                  />
                </div>
              </div>
            </div>

            {conCustomerId && (
              <div className="field" style={{ marginTop: 10 }}>
                <label className="label">
                  <Users size={12} style={{ verticalAlign: -1 }} /> Covered Contacts (leave unchecked for ALL contacts at this customer)
                </label>
                {customerContacts.length === 0 ? (
                  <span className="faint" style={{ fontSize: 12 }}>
                    No individual contacts found — contract will cover the entire customer organization.
                  </span>
                ) : (
                  <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                    {customerContacts.map(ct => {
                      const active = conContactIds.includes(ct.id);
                      return (
                        <button
                          key={ct.id}
                          type="button"
                          className={`btn btn-sm ${active ? 'btn-primary' : 'btn-secondary'}`}
                          onClick={() => setConContactIds(prev => (active ? prev.filter(id => id !== ct.id) : [...prev, ct.id]))}
                        >
                          {ct.firstName} {ct.lastName} ({ct.email})
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            <div className="row" style={{ marginTop: 10, gap: 10 }}>
              <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
                <input type="checkbox" checked={conAutoRenew} onChange={e => setConAutoRenew(e.target.checked)} />
                Auto-renew contract
              </label>
              <input
                className="input grow"
                placeholder="Optional SLA notes or escalation instructions…"
                value={conNotes}
                onChange={e => setConNotes(e.target.value)}
              />
              <button type="submit" className="btn btn-primary btn-sm" disabled={createContractMut.isPending}>
                Save SLA Contract
              </button>
            </div>
          </form>
        )}

        {contracts.length === 0 ? (
          <div className="faint" style={{ fontSize: 13, padding: '8px 0' }}>
            No customer-specific SLA contracts assigned yet. All tickets currently inherit the workspace default SLA tier.
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="perm-t" style={{ minWidth: 740 }}>
              <thead>
                <tr>
                  <th>Contract &amp; Customer</th>
                  <th>SLA Tier</th>
                  <th>Scope</th>
                  <th>Contract Period</th>
                  <th>Status</th>
                  {canWrite && <th style={{ textAlign: 'right' }}>Actions</th>}
                </tr>
              </thead>
              <tbody>
                {contracts.map(c => (
                  <tr key={c.id}>
                    <td>
                      <div className="col" style={{ gap: 2 }}>
                        <strong>{c.name}</strong>
                        <span className="faint" style={{ fontSize: 12 }}>
                          {c.customerName}
                        </span>
                      </div>
                    </td>
                    <td>
                      <span className="badge blue">{c.slaPolicyName}</span>
                    </td>
                    <td>
                      {c.contactIds.length > 0 ? (
                        <span className="badge">
                          {c.contactIds.length} VIP Contact{c.contactIds.length === 1 ? '' : 's'}
                        </span>
                      ) : (
                        <span className="faint">All Customer Contacts</span>
                      )}
                    </td>
                    <td style={{ whiteSpace: 'nowrap', fontSize: 12.5 }}>
                      {c.startsAt} → {c.endsAt}
                      {c.includedTicketsPerMonth ? ` · ${c.includedTicketsPerMonth} tkt/mo` : ''}
                      {c.includedSupportHours ? ` · ${c.includedSupportHours}h` : ''}
                    </td>
                    <td>
                      <span className={`badge ${contractBadgeClass(c.effectiveStatus)}`}>{c.effectiveStatus.replace('_', ' ')}</span>
                    </td>
                    {canWrite && (
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <div className="row" style={{ gap: 4, justifyContent: 'flex-end' }}>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => toggleContractMut.mutate({ id: c.id, status: c.status === 'suspended' ? 'active' : 'suspended' })}
                          >
                            {c.status === 'suspended' ? 'Resume' : 'Suspend'}
                          </button>
                          <button type="button" className="btn btn-ghost btn-sm" style={{ color: 'var(--red)' }} onClick={() => deleteContractMut.mutate(c.id)}>
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

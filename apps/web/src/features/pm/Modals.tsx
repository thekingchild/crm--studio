import { memberCapacity } from './MemberLimit.js';
import { useAuth } from '../auth/AuthContext.js';
import { useTaskTitleRecovery } from './TaskTitleRecovery.js';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, FileSignature, FileSpreadsheet, FileText, FolderKanban, LifeBuoy, Plus, Receipt, Search, TrendingUp, Users, X } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import {
  PROJECT_BILLING_TYPES,
  PROJECT_COLORS,
  TASK_PRIORITIES,
  TASK_PRIORITY_META,
  TASK_STATUSES,
  TASK_STATUS_META,
  toMinorUnits,
  type ProjectBillingType,
  type TaskPriority,
  type TaskStatus,
  type WorkspaceBootstrapPayload,
} from '@crm-studio/shared';
import { CustomerSelect } from '../../components/CustomerSelect.js';
import { DatePicker } from '../../components/DatePicker.js';
import { SearchableSelect } from '../../components/SearchableSelect.js';
import { useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { useCustomers } from '../crm/useCrm.js';
import { BOOTSTRAP_KEY, usePmMutations } from './useWorkspace.js';

export type ActiveModal = null | { type: 'newProject' } | { type: 'newTask'; projectId?: string } | { type: 'newTeam' } | { type: 'inviteMember' };

export function Modals({ modal, data, onClose }: { modal: ActiveModal; data: WorkspaceBootstrapPayload; onClose: () => void }) {
  if (!modal) return null;
  if (modal.type === 'newProject') return <NewProjectModal data={data} onClose={onClose} />;
  if (modal.type === 'newTask') return <NewTaskModal data={data} defaultProjectId={modal.projectId} onClose={onClose} />;
  if (modal.type === 'newTeam') return <NewTeamModal onClose={onClose} />;
  if (modal.type === 'inviteMember') return <InviteMemberModal onClose={onClose} full={memberCapacity(data).full} />;
  return null;
}

function NewProjectModal({ data, onClose }: { data: WorkspaceBootstrapPayload; onClose: () => void }) {
  const mut = usePmMutations();
  const customersQuery = useCustomers();
  const [name, setName] = useState('');
  const [key, setKey] = useState('');
  const [color, setColor] = useState('indigo');
  const [billingType, setBillingType] = useState<ProjectBillingType>('fixed_rate');
  const [rateMajor, setRateMajor] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [teamId, setTeamId] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [description, setDescription] = useState('');

  function submit(e: FormEvent) {
    e.preventDefault();
    const derivedKey = (key || name.replace(/[^a-zA-Z0-9]/g, '').slice(0, 3) || 'PRJ').toUpperCase();
    const rateNum = Number(rateMajor) || 0;
    const rateMinor = rateNum > 0 ? toMinorUnits(rateNum, data.workspace.defaultCurrency) : null;
    mut.createProject.mutate(
      {
        name: name.trim(),
        key: derivedKey,
        color,
        billingType,
        fixedRateMinor: billingType === 'fixed_rate' ? rateMinor : null,
        hourlyRateMinor: billingType === 'project_hours' || billingType === 'task_hours' ? rateMinor : null,
        customerId: customerId || null,
        teamId: teamId || null,
        dueDate: dueDate || null,
        description,
      },
      { onSuccess: () => onClose() },
    );
  }

  return (
    <div className="modal-wrap">
      <div className="scrim" onClick={onClose} />
      <form className="modal fx-modal" onSubmit={submit}>
        <div className="modal-h">
          <h2>New project</h2>
          <button type="button" className="ibtn ibtn-sm" onClick={onClose} aria-label="Close">
            <X size={15} />
          </button>
        </div>
        <div className="modal-b col" style={{ gap: 12 }}>
          <div className="grid2" style={{ gap: 10 }}>
            <div className="field">
              <label className="label">Project name</label>
              <input className="input" value={name} onChange={e => setName(e.target.value)} placeholder="Website Redesign" required autoFocus />
            </div>
            <div className="field">
              <label className="label">Key</label>
              <input className="input" value={key} onChange={e => setKey(e.target.value.toUpperCase())} placeholder="WEB" maxLength={8} />
            </div>
          </div>

          <div className="field">
            <label className="label">Color</label>
            <div className="swatches">
              {Object.entries(PROJECT_COLORS).map(([k, hex]) => (
                <button
                  key={k}
                  type="button"
                  className={`sw ${color === k ? 'on' : ''}`}
                  style={{ ['--c' as string]: hex }}
                  onClick={() => setColor(k)}
                  aria-label={k}
                />
              ))}
            </div>
          </div>

          <div className="grid2" style={{ gap: 10 }}>
            <div className="field">
              <label className="label">Customer (optional)</label>
              <CustomerSelect
                customers={customersQuery.data?.customers ?? []}
                value={customerId}
                onChange={setCustomerId}
                placeholder="Internal project"
                allowClear
                clearLabel="Internal project"
              />
            </div>
            <div className="field">
              <label className="label">Target due date</label>
              <DatePicker value={dueDate} onChange={setDueDate} presets="due" />
            </div>
            <div className="field">
              <label className="label">Billing mode</label>
              <select className="input" value={billingType} onChange={e => setBillingType(e.target.value as ProjectBillingType)}>
                {PROJECT_BILLING_TYPES.map(bt => (
                  <option key={bt} value={bt}>
                    {bt.replaceAll('_', ' ')}
                  </option>
                ))}
              </select>
            </div>
            {billingType !== 'non_billable' && (
              <div className="field">
                <label className="label">
                  {billingType === 'fixed_rate' ? `Fixed price (${data.workspace.defaultCurrency})` : `Hourly rate (${data.workspace.defaultCurrency})`}
                </label>
                <input type="number" step="0.01" className="input" value={rateMajor} onChange={e => setRateMajor(e.target.value)} placeholder="0.00" />
              </div>
            )}
          </div>

          {data.teams.length > 0 && (
            <div className="field">
              <label className="label">Team</label>
              <select className="input" value={teamId} onChange={e => setTeamId(e.target.value)}>
                <option value="">No team</option>
                {data.teams.map(t => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="field">
            <label className="label">Description</label>
            <textarea
              className="input"
              rows={3}
              value={description}
              onChange={e => setDescription(e.target.value)}
              placeholder="Goals, deliverables, or client scope…"
              style={{ height: 'auto', padding: 8 }}
            />
          </div>
        </div>
        <div className="modal-f">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={!name.trim() || mut.createProject.isPending}>
            Create project
          </button>
        </div>
      </form>
    </div>
  );
}

function NewTaskModal({ data, defaultProjectId, onClose }: { data: WorkspaceBootstrapPayload; defaultProjectId?: string; onClose: () => void }) {
  const mut = usePmMutations();
  const activeProjects = data.projects.filter(p => !p.isArchived);
  const [projectId, setProjectId] = useState(defaultProjectId || activeProjects[0]?.id || '');
  const [title, setTitle] = useState('');
  const [status, setStatus] = useState<TaskStatus>('todo');
  const [priority, setPriority] = useState<TaskPriority>('medium');
  const [assigneeId, setAssigneeId] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [description, setDescription] = useState('');

  const recovery = useTaskTitleRecovery(title, setTitle, mut.createTask.isPending);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!navigator.onLine || recovery.busy || mut.createTask.isPending || !projectId || !title.trim()) return;
    mut.createTask.mutate(
      {
        projectId,
        title: title.trim(),
        status,
        priority,
        assigneeId: assigneeId || null,
        dueDate: dueDate || null,
        description,
      },
      {
        onSuccess: () => {
          void recovery.finish();
          onClose();
        },
      },
    );
  }

  return (
    <div className="modal-wrap">
      <div className="scrim" onClick={onClose} />
      <form className="modal fx-modal" onSubmit={submit}>
        <div className="modal-h">
          <h2>New task</h2>
          <button type="button" className="ibtn ibtn-sm" onClick={onClose} aria-label="Close">
            <X size={15} />
          </button>
        </div>
        <div className="modal-b col" style={{ gap: 12 }}>
          <div className="field">
            <label className="label">Title</label>
            <input
              className="input"
              maxLength={200}
              aria-label="Task title"
              value={title}
              onChange={e => setTitle(e.target.value)}
              placeholder="Prepare client proposal deck"
              required
              autoFocus
            />
          </div>
          {recovery.panel}
          <div className="grid2" style={{ gap: 10 }}>
            <div className="field">
              <label className="label">Project</label>
              <SearchableSelect
                value={projectId}
                onChange={setProjectId}
                placeholder="Search project…"
                searchPlaceholder="Search by project name or key…"
                options={activeProjects.map(p => ({
                  value: p.id,
                  label: p.name,
                  badge: p.key,
                  keywords: `${p.key} ${p.description ?? ''}`,
                }))}
              />
            </div>
            <div className="field">
              <label className="label">Assignee</label>
              <SearchableSelect
                value={assigneeId}
                onChange={setAssigneeId}
                placeholder="Unassigned"
                searchPlaceholder="Search team member…"
                allowClear
                clearLabel="Unassigned"
                options={data.members.map(m => ({
                  value: m.id,
                  label: m.name,
                  subtitle: m.email,
                  keywords: `${m.email ?? ''} ${m.role ?? ''}`,
                }))}
              />
            </div>
            <div className="field">
              <label className="label">Status</label>
              <select className="input" value={status} onChange={e => setStatus(e.target.value as TaskStatus)}>
                {TASK_STATUSES.map(st => (
                  <option key={st} value={st}>
                    {TASK_STATUS_META[st].name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="label">Priority</label>
              <select className="input" value={priority} onChange={e => setPriority(e.target.value as TaskPriority)}>
                {TASK_PRIORITIES.map(pr => (
                  <option key={pr} value={pr}>
                    {TASK_PRIORITY_META[pr].name}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="field">
            <label className="label">Due date</label>
            <DatePicker value={dueDate} onChange={setDueDate} presets="due" />
          </div>
          <div className="field">
            <label className="label">Description</label>
            <textarea className="input" rows={3} value={description} onChange={e => setDescription(e.target.value)} style={{ height: 'auto', padding: 8 }} />
          </div>
        </div>
        <div className="modal-f">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={recovery.busy || !projectId || !title.trim() || mut.createTask.isPending}>
            Create task
          </button>
        </div>
      </form>
    </div>
  );
}

function NewTeamModal({ onClose }: { onClose: () => void }) {
  const mut = usePmMutations();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [color, setColor] = useState('#5A67D8');

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    mut.createTeam.mutate({ name: name.trim(), description, color }, { onSuccess: () => onClose() });
  }

  return (
    <div className="modal-wrap">
      <div className="scrim" onClick={onClose} />
      <form className="modal fx-modal" onSubmit={submit}>
        <div className="modal-h">
          <h2>New team</h2>
          <button type="button" className="ibtn ibtn-sm" onClick={onClose} aria-label="Close">
            <X size={15} />
          </button>
        </div>
        <div className="modal-b col" style={{ gap: 12 }}>
          <div className="field">
            <label className="label">Team name</label>
            <input className="input" value={name} onChange={e => setName(e.target.value)} placeholder="Sales & Account Ops" required autoFocus />
          </div>
          <div className="field">
            <label className="label">Description</label>
            <input className="input" value={description} onChange={e => setDescription(e.target.value)} placeholder="Leads, proposals, and client renewals" />
          </div>
          <div className="field">
            <label className="label">Accent</label>
            <div className="swatches">
              {Object.values(PROJECT_COLORS).map(hex => (
                <button
                  key={hex}
                  type="button"
                  className={`sw ${color === hex ? 'on' : ''}`}
                  style={{ ['--c' as string]: hex }}
                  onClick={() => setColor(hex)}
                />
              ))}
            </div>
          </div>
        </div>
        <div className="modal-f">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={!name.trim()}>
            Create team
          </button>
        </div>
      </form>
    </div>
  );
}

function InviteMemberModal({ onClose, full }: { onClose: () => void; full: boolean }) {
  const [direct, setDirect] = useState(false);
  const [password, setPassword] = useState('');

  const qc = useQueryClient();
  const { toast } = useToast();
  const rolesQuery = useQuery<{ roles: Array<{ id: string; key: string; name: string }> }>({
    queryKey: ['workspace-roles'],
    queryFn: () => apiFetch('/api/v1/roles'),
  });
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [title, setTitle] = useState('');
  const [roleId, setRoleId] = useState('');
  const [createdPassword, setCreatedPassword] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const selectableRoles = (rolesQuery.data?.roles ?? []).filter(r => r.key !== 'owner');
  const activeRoleId = roleId || selectableRoles.find(r => r.key === 'member')?.id || selectableRoles[0]?.id || '';

  async function submit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      const res = await apiFetch<{ temporaryPassword?: string }>(direct ? '/api/v1/members' : '/api/v1/members/invite', {
        method: 'POST',
        body: JSON.stringify({ name, email, title, roleId: activeRoleId, password: direct ? password : undefined }),
      });
      setPassword('');
      if (res.temporaryPassword) setCreatedPassword(res.temporaryPassword);
      else onClose();
      void qc.invalidateQueries({ queryKey: ['workspace-roles'] });
      void qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY });
      toast(direct ? 'Member created' : res.temporaryPassword ? 'Member added' : 'Invitation sent');
    } catch (e2) {
      void qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY });
      setErr(e2 instanceof Error ? e2.message : 'Invite failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-wrap">
      <div className="scrim" onClick={onClose} />
      <form className="modal fx-modal" onSubmit={submit}>
        <div className="modal-h">
          <h2>Add member</h2>
          <button type="button" className="ibtn ibtn-sm" onClick={onClose} aria-label="Close">
            <X size={15} />
          </button>
        </div>
        <div className="modal-b col" style={{ gap: 12 }}>
          {createdPassword ? (
            <div className="col" style={{ gap: 10 }}>
              <div className="alert info">
                <span>
                  Member created! Share this temporary password securely with <strong>{email}</strong>:
                </span>
              </div>
              <code style={{ padding: 10, borderRadius: 6, background: 'var(--surface-2)', fontSize: 14, userSelect: 'all' }}>{createdPassword}</code>
            </div>
          ) : (
            <>
              <div className="tabs">
                {[false, true].map(d => (
                  <button
                    key={String(d)}
                    type="button"
                    className={'tab ' + (direct === d ? 'on' : '')}
                    onClick={() => {
                      setDirect(d);
                      setPassword('');
                      setErr(null);
                    }}
                  >
                    {d ? 'Create directly' : 'Email invitation'}
                  </button>
                ))}
              </div>
              {direct && (
                <label className="field">
                  Initial password
                  <input
                    className="input"
                    type="password"
                    required
                    minLength={8}
                    maxLength={128}
                    value={password}
                    onChange={e => setPassword(e.target.value)}
                    autoComplete="new-password"
                  />
                  <span className="hint">Use 8 or more characters with a letter and a number or symbol. Share it securely. No email will be sent.</span>
                </label>
              )}
              {(full || err) && (
                <div role="alert" className="alert danger">
                  {full ? 'Team member limit reached. Free a place or ask the owner to raise the limit.' : err}
                </div>
              )}
              <div className="field">
                <label className="label">Full name</label>
                <input className="input" value={name} onChange={e => setName(e.target.value)} required autoFocus />
              </div>
              <div className="field">
                <label className="label">Email</label>
                <input type="email" className="input" value={email} onChange={e => setEmail(e.target.value)} required />
              </div>
              <div className="grid2" style={{ gap: 10 }}>
                <div className="field">
                  <label className="label">Job title</label>
                  <input className="input" value={title} onChange={e => setTitle(e.target.value)} placeholder="Account Manager" />
                </div>
                <div className="field">
                  <label className="label">Role</label>
                  <select className="input" value={activeRoleId} onChange={e => setRoleId(e.target.value)}>
                    {selectableRoles.map(r => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </>
          )}
        </div>
        <div className="modal-f">
          {createdPassword ? (
            <button type="button" className="btn btn-primary" onClick={onClose}>
              Done
            </button>
          ) : (
            <>
              <button type="button" className="btn btn-secondary" onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy || full || !activeRoleId}>
                {busy ? 'Saving…' : direct ? 'Create member' : 'Send invite'}
              </button>
            </>
          )}
        </div>
      </form>
    </div>
  );
}

interface GlobalSearchItem {
  id: string;
  entityType: 'project' | 'task' | 'customer' | 'lead' | 'invoice' | 'estimate' | 'proposal' | 'contract' | 'ticket';
  title: string;
  subtitle: string;
  badge?: string;
  route: string;
  params: Record<string, string>;
}

interface GlobalSearchResponse {
  query: string;
  total: number;
  groups: Record<string, GlobalSearchItem[]>;
}

const SEARCH_GROUP_META: Array<{ key: string; label: string; icon: typeof Search }> = [
  { key: 'customers', label: 'Customers', icon: Building2 },
  { key: 'leads', label: 'Leads', icon: TrendingUp },
  { key: 'invoices', label: 'Invoices', icon: Receipt },
  { key: 'estimates', label: 'Estimates', icon: FileSpreadsheet },
  { key: 'proposals', label: 'Proposals', icon: FileText },
  { key: 'contracts', label: 'Contracts', icon: FileSignature },
  { key: 'tickets', label: 'Helpdesk Tickets', icon: LifeBuoy },
];

export function CommandPalette({
  open,
  data,
  onClose,
  onNavigate,
  onOpenTask,
  onOpenModal,
}: {
  open: boolean;
  data: WorkspaceBootstrapPayload;
  onClose: () => void;
  onNavigate: (route: string, params?: Record<string, string>) => void;
  onOpenTask: (taskId: string) => void;
  onOpenModal: (modal: ActiveModal) => void;
}) {
  const [q, setQ] = useState('');
  const { session, can } = useAuth();
  const [debouncedQ, setDebouncedQ] = useState('');

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQ(q.trim()), 160);
    return () => clearTimeout(timer);
  }, [q]);

  const searchQuery = useQuery<GlobalSearchResponse>({
    queryKey: ['global-search', debouncedQ],
    queryFn: () => apiFetch(`/api/v1/search?q=${encodeURIComponent(debouncedQ)}&limit=6`),
    enabled: open && debouncedQ.length >= 1,
    staleTime: 15_000,
  });

  if (!open) return null;

  const full = memberCapacity(data).full;
  const query = q.trim().toLowerCase();
  const matchedProjects = data.projects
    .filter(p => !p.isArchived && (!query || p.name.toLowerCase().includes(query) || p.key.toLowerCase().includes(query)))
    .slice(0, 5);
  const matchedTasks = data.tasks
    .filter(t => !t.isArchived && (!query || t.title.toLowerCase().includes(query) || t.key.toLowerCase().includes(query)))
    .slice(0, 6);

  const remoteGroups = searchQuery.data?.groups ?? {};

  return (
    <div className="modal-wrap" style={{ alignItems: 'flex-start', paddingTop: '10vh' }}>
      <div className="scrim" onClick={onClose} />
      <div className="pal fx-modal" role="dialog" aria-label="Command palette">
        <div className="row" style={{ padding: '10px 14px', borderBottom: '1px solid var(--divider)', gap: 8 }}>
          <Search size={15} className="muted" />
          <input
            className="input grow"
            style={{ border: 'none', background: 'transparent', padding: 0 }}
            placeholder="Search customers, contact emails, invoices (INV-…), leads, tickets, projects…"
            value={q}
            onChange={e => setQ(e.target.value)}
            autoFocus
          />
          {searchQuery.isFetching && (
            <span className="faint" style={{ fontSize: 11.5 }}>
              Searching…
            </span>
          )}
          <button type="button" className="ibtn ibtn-xs" onClick={onClose} aria-label="Close search">
            <X size={14} />
          </button>
        </div>

        <div className="col" style={{ maxHeight: 440, overflowY: 'auto', padding: 8, gap: 4 }}>
          {!query && (
            <>
              <div className="sgroup-h">Quick actions</div>
              {can('tasks:write') && (
                <button
                  type="button"
                  className="sitem"
                  onClick={() => {
                    onClose();
                    onOpenModal({ type: 'newTask' });
                  }}
                >
                  <Plus size={15} /> Create new task
                </button>
              )}
              {can('projects:write') && (
                <button
                  type="button"
                  className="sitem"
                  onClick={() => {
                    onClose();
                    onOpenModal({ type: 'newProject' });
                  }}
                >
                  <FolderKanban size={15} /> Create new project
                </button>
              )}
              {!session?.demoVisitor && can('members:manage') && (
                <button
                  type="button"
                  className="sitem"
                  disabled={full}
                  onClick={() => {
                    onClose();
                    onOpenModal({ type: 'inviteMember' });
                  }}
                >
                  <Users size={15} /> {full ? 'Team member limit reached' : 'Invite team member'}
                </button>
              )}
            </>
          )}

          {debouncedQ.length >= 1 &&
            SEARCH_GROUP_META.map(group => {
              const items = remoteGroups[group.key] ?? [];
              if (items.length === 0) return null;
              const Icon = group.icon;
              return (
                <div key={group.key}>
                  <div className="sgroup-h" style={{ marginTop: 8 }}>
                    {group.label}
                  </div>
                  {items.map(item => (
                    <button
                      key={`${item.entityType}-${item.id}`}
                      type="button"
                      className="sitem"
                      onClick={() => {
                        onNavigate(item.route, item.params);
                        onClose();
                      }}
                    >
                      <Icon size={14} />
                      <span className="trunc">{item.title}</span>
                      <span className="faint trunc" style={{ fontSize: 11.5, marginLeft: 6 }}>
                        {item.subtitle}
                      </span>
                      {item.badge && <span className="ct">{item.badge}</span>}
                    </button>
                  ))}
                </div>
              );
            })}

          {matchedProjects.length > 0 && (
            <>
              <div className="sgroup-h" style={{ marginTop: 8 }}>
                Projects
              </div>
              {matchedProjects.map(p => (
                <button
                  key={p.id}
                  type="button"
                  className="sitem"
                  onClick={() => {
                    onNavigate('project', { id: p.id, tab: 'board' });
                    onClose();
                  }}
                >
                  <FolderKanban size={14} />
                  <span className="trunc">{p.name}</span>
                  <span className="ct">{p.key}</span>
                </button>
              ))}
            </>
          )}

          {matchedTasks.length > 0 && (
            <>
              <div className="sgroup-h" style={{ marginTop: 8 }}>
                Tasks
              </div>
              {matchedTasks.map(t => (
                <button
                  key={t.id}
                  type="button"
                  className="sitem"
                  onClick={() => {
                    onOpenTask(t.id);
                    onClose();
                  }}
                >
                  <span className="badge">{t.key}</span>
                  <span className="trunc">{t.title}</span>
                </button>
              ))}
            </>
          )}

          {debouncedQ.length >= 1 &&
            !searchQuery.isFetching &&
            matchedProjects.length === 0 &&
            matchedTasks.length === 0 &&
            (searchQuery.data?.total ?? 0) === 0 && (
              <div style={{ padding: '20px 12px', textAlign: 'center', fontSize: 13, color: 'var(--text-3)' }}>
                No matching customers, invoices, leads, tickets, projects, or tasks for “{debouncedQ}”.
              </div>
            )}
        </div>
      </div>
    </div>
  );
}

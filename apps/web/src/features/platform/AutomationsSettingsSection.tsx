import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, History, Play, Plus, Sparkles, Trash2, X, Zap } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import {
  AUTOMATION_ACTION_TYPES,
  AUTOMATION_CONDITION_OPERATORS,
  AUTOMATION_PRESETS,
  AUTOMATION_TRIGGERS,
  AUTOMATION_TRIGGER_META,
  type AutomationAction,
  type AutomationActionType,
  type AutomationCondition,
  type AutomationConditionOperator,
  type AutomationRuleDto,
  type AutomationRunDto,
  type AutomationTrigger,
} from '@crm-studio/shared';
import { EmptyState, useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';

const ACTION_LABELS: Record<AutomationActionType, string> = {
  notify_staff: 'Notify Staff (In-App)',
  send_email: 'Send Branded Email',
  send_whatsapp: 'Send WhatsApp Message',
  create_task: 'Create Project Task',
  update_ticket: 'Update Support Ticket',
  trigger_webhook: 'Trigger Outgoing Webhook',
};

export function AutomationsSettingsSection() {
  const { can } = useAuth();
  const canManage = can('workspace:manage');
  const { toast } = useToast();
  const qc = useQueryClient();

  const [tab, setTab] = useState<'rules' | 'presets' | 'runs'>('rules');
  const [showBuilder, setShowBuilder] = useState(false);

  // Builder state
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [trigger, setTrigger] = useState<AutomationTrigger>('ticket.created');
  const [conditions, setConditions] = useState<AutomationCondition[]>([]);
  const [actions, setActions] = useState<AutomationAction[]>([
    {
      type: 'notify_staff',
      config: { roleKeys: ['owner', 'admin'], title: 'Automation Alert', body: 'Event {{trigger}} fired for {{customerName}}' },
    },
  ]);

  const rulesQuery = useQuery({
    queryKey: ['automations', 'rules'],
    queryFn: () => apiFetch<{ rules: AutomationRuleDto[] }>('/api/v1/automations'),
    enabled: canManage,
  });

  const runsQuery = useQuery({
    queryKey: ['automations', 'runs'],
    queryFn: () => apiFetch<{ runs: AutomationRunDto[] }>('/api/v1/automations/runs?limit=100'),
    enabled: canManage,
  });

  const createMut = useMutation({
    mutationFn: (payload: Record<string, unknown>) =>
      apiFetch<{ rule: AutomationRuleDto }>('/api/v1/automations', { method: 'POST', body: JSON.stringify(payload) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['automations'] });
      toast('Automation rule created');
      setShowBuilder(false);
      setName('');
      setDescription('');
      setConditions([]);
      setTab('rules');
    },
    onError: (err: Error) => toast(err.message),
  });

  const toggleMut = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      apiFetch<{ rule: AutomationRuleDto }>(`/api/v1/automations/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive }),
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['automations'] }),
    onError: (err: Error) => toast(err.message),
  });

  const deleteMut = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/automations/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['automations'] });
      toast('Automation rule deleted');
    },
    onError: (err: Error) => toast(err.message),
  });

  const testMut = useMutation({
    mutationFn: (id: string) => apiFetch<{ run: AutomationRunDto }>(`/api/v1/automations/${id}/test`, { method: 'POST', body: JSON.stringify({}) }),
    onSuccess: res => {
      void qc.invalidateQueries({ queryKey: ['automations'] });
      toast(`Test run ${res.run.status} (${res.run.actionsExecuted} action${res.run.actionsExecuted === 1 ? '' : 's'} executed)`);
    },
    onError: (err: Error) => toast(err.message),
  });

  function handleCreate(e: FormEvent) {
    e.preventDefault();
    createMut.mutate({
      name: name.trim(),
      description: description.trim(),
      trigger,
      conditions: conditions.filter(c => c.field.trim()),
      actions,
      isActive: true,
    });
  }

  function installPreset(preset: (typeof AUTOMATION_PRESETS)[number]) {
    createMut.mutate({
      name: preset.name,
      description: preset.description,
      trigger: preset.trigger,
      conditions: preset.conditions,
      actions: preset.actions,
      isActive: true,
    });
  }

  function updateActionConfig(idx: number, key: string, val: unknown) {
    setActions(prev => prev.map((a, i) => (i === idx ? { ...a, config: { ...a.config, [key]: val } } : a)));
  }

  const rules = rulesQuery.data?.rules ?? [];
  const runs = runsQuery.data?.runs ?? [];

  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="row" style={{ flexWrap: 'wrap', gap: 10 }}>
        <div className="col grow">
          <h1>Workflow Automations</h1>
          <p className="lead" style={{ marginBottom: 4 }}>
            Automate notifications, onboarding tasks, SLA escalations, expense reviews, and webhooks across CRM, Billing, Projects, Expenses, and
            Helpdesk.
          </p>
        </div>
        {canManage && (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => {
              setTab('rules');
              setShowBuilder(true);
            }}
          >
            <Plus size={14} /> New Automation Rule
          </button>
        )}
      </div>

      <div className="tabs">
        <button type="button" className={`tab ${tab === 'rules' ? 'on' : ''}`} onClick={() => setTab('rules')}>
          <Zap size={14} /> Active Rules ({rules.length})
        </button>
        <button type="button" className={`tab ${tab === 'presets' ? 'on' : ''}`} onClick={() => setTab('presets')}>
          <Sparkles size={14} /> 1-Click Presets ({AUTOMATION_PRESETS.length})
        </button>
        <button type="button" className={`tab ${tab === 'runs' ? 'on' : ''}`} onClick={() => setTab('runs')}>
          <History size={14} /> Execution History ({runs.length})
        </button>
      </div>

      {showBuilder && tab === 'rules' && (
        <form onSubmit={handleCreate} className="panel" style={{ padding: 16 }}>
          <div className="row" style={{ marginBottom: 12 }}>
            <strong>Create Workflow Automation</strong>
            <span className="sp" />
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowBuilder(false)}>
              <X size={14} /> Cancel
            </button>
          </div>

          <div className="grid2" style={{ gap: 10 }}>
            <div className="field">
              <label className="label">Rule Name *</label>
              <input
                className="input"
                required
                placeholder="e.g. Escalate Urgent Tickets to Admins"
                value={name}
                onChange={e => setName(e.target.value)}
              />
            </div>
            <div className="field">
              <label className="label">Trigger Event *</label>
              <select className="input" value={trigger} onChange={e => setTrigger(e.target.value as AutomationTrigger)}>
                {AUTOMATION_TRIGGERS.map(t => (
                  <option key={t} value={t}>
                    [{AUTOMATION_TRIGGER_META[t].category}] {AUTOMATION_TRIGGER_META[t].label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="field" style={{ marginTop: 8 }}>
            <label className="label">Description</label>
            <input
              className="input"
              placeholder={AUTOMATION_TRIGGER_META[trigger].description}
              value={description}
              onChange={e => setDescription(e.target.value)}
            />
          </div>

          {/* Conditions */}
          <div className="col" style={{ gap: 8, marginTop: 12 }}>
            <div className="row">
              <label className="label" style={{ marginBottom: 0 }}>
                Conditions (optional — all must match)
              </label>
              <span className="sp" />
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setConditions(p => [...p, { field: 'priority', operator: 'equals', value: 'urgent' }])}
              >
                <Plus size={12} /> Add Condition
              </button>
            </div>
            {conditions.map((cond, idx) => (
              <div key={idx} className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <input
                  className="input"
                  style={{ width: 170 }}
                  placeholder="Field (e.g. priority)"
                  value={cond.field}
                  onChange={e => setConditions(p => p.map((c, i) => (i === idx ? { ...c, field: e.target.value } : c)))}
                />
                <select
                  className="input"
                  style={{ width: 140 }}
                  value={cond.operator}
                  onChange={e =>
                    setConditions(p => p.map((c, i) => (i === idx ? { ...c, operator: e.target.value as AutomationConditionOperator } : c)))
                  }
                >
                  {AUTOMATION_CONDITION_OPERATORS.map(op => (
                    <option key={op} value={op}>
                      {op}
                    </option>
                  ))}
                </select>
                <input
                  className="input grow"
                  placeholder="Value (e.g. urgent or 100000)"
                  value={cond.value}
                  onChange={e => setConditions(p => p.map((c, i) => (i === idx ? { ...c, value: e.target.value } : c)))}
                />
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConditions(p => p.filter((_, i) => i !== idx))}>
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
          </div>

          {/* Actions */}
          <div className="col" style={{ gap: 10, marginTop: 14 }}>
            <div className="row">
              <label className="label" style={{ marginBottom: 0 }}>
                Actions ({actions.length}) — supports {'{{ticketNumber}}'}, {'{{customerName}}'}, {'{{subject}}'}, {'{{amountFormatted}}'}
              </label>
              <span className="sp" />
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setActions(p => [...p, { type: 'notify_staff', config: { roleKeys: ['owner', 'admin'], title: '', body: '' } }])}
              >
                <Plus size={12} /> Add Action
              </button>
            </div>
            {actions.map((act, idx) => (
              <div key={idx} className="panel" style={{ padding: 12, background: 'var(--surface-2)' }}>
                <div className="row" style={{ gap: 8, marginBottom: 8 }}>
                  <select
                    className="input"
                    style={{ maxWidth: 260 }}
                    value={act.type}
                    onChange={e => setActions(p => p.map((a, i) => (i === idx ? { type: e.target.value as AutomationActionType, config: {} } : a)))}
                  >
                    {AUTOMATION_ACTION_TYPES.map(t => (
                      <option key={t} value={t}>
                        {ACTION_LABELS[t]}
                      </option>
                    ))}
                  </select>
                  <span className="sp" />
                  {actions.length > 1 && (
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setActions(p => p.filter((_, i) => i !== idx))}>
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>

                {act.type === 'notify_staff' && (
                  <div className="grid2" style={{ gap: 8 }}>
                    <input
                      className="input"
                      placeholder="Notification Title (e.g. Urgent Ticket {{ticketNumber}})"
                      value={String(act.config.title ?? '')}
                      onChange={e => updateActionConfig(idx, 'title', e.target.value)}
                    />
                    <input
                      className="input"
                      placeholder="Message Body"
                      value={String(act.config.body ?? '')}
                      onChange={e => updateActionConfig(idx, 'body', e.target.value)}
                    />
                  </div>
                )}

                {act.type === 'send_email' && (
                  <div className="grid3" style={{ gap: 8 }}>
                    <input
                      className="input"
                      placeholder="Recipient email (or {{email}})"
                      value={String(act.config.to ?? '')}
                      onChange={e => updateActionConfig(idx, 'to', e.target.value)}
                    />
                    <input
                      className="input"
                      placeholder="Email subject"
                      value={String(act.config.subject ?? '')}
                      onChange={e => updateActionConfig(idx, 'subject', e.target.value)}
                    />
                    <input
                      className="input"
                      placeholder="Email message body"
                      value={String(act.config.body ?? '')}
                      onChange={e => updateActionConfig(idx, 'body', e.target.value)}
                    />
                  </div>
                )}

                {act.type === 'send_whatsapp' && (
                  <div className="grid2" style={{ gap: 8 }}>
                    <input
                      className="input"
                      placeholder="Phone E.164 (or {{phone}})"
                      value={String(act.config.toPhone ?? '')}
                      onChange={e => updateActionConfig(idx, 'toPhone', e.target.value)}
                    />
                    <input
                      className="input"
                      placeholder="WhatsApp message"
                      value={String(act.config.message ?? '')}
                      onChange={e => updateActionConfig(idx, 'message', e.target.value)}
                    />
                  </div>
                )}

                {act.type === 'create_task' && (
                  <div className="grid3" style={{ gap: 8 }}>
                    <input
                      className="input"
                      placeholder="Task title (e.g. Onboard {{customerName}})"
                      value={String(act.config.title ?? '')}
                      onChange={e => updateActionConfig(idx, 'title', e.target.value)}
                    />
                    <input
                      className="input"
                      placeholder="Task description"
                      value={String(act.config.description ?? '')}
                      onChange={e => updateActionConfig(idx, 'description', e.target.value)}
                    />
                    <input
                      type="number"
                      className="input"
                      placeholder="Due in N days"
                      value={String(act.config.dueInDays ?? '3')}
                      onChange={e => updateActionConfig(idx, 'dueInDays', Number(e.target.value) || 0)}
                    />
                  </div>
                )}

                {act.type === 'update_ticket' && (
                  <div className="grid2" style={{ gap: 8 }}>
                    <select
                      className="input"
                      value={String(act.config.status ?? '')}
                      onChange={e => updateActionConfig(idx, 'status', e.target.value)}
                    >
                      <option value="">Keep Status</option>
                      <option value="open">Open</option>
                      <option value="in_progress">In Progress</option>
                      <option value="on_hold">On Hold</option>
                      <option value="closed">Closed</option>
                    </select>
                    <select
                      className="input"
                      value={String(act.config.priority ?? '')}
                      onChange={e => updateActionConfig(idx, 'priority', e.target.value)}
                    >
                      <option value="">Keep Priority</option>
                      <option value="urgent">Urgent</option>
                      <option value="high">High</option>
                      <option value="medium">Medium</option>
                      <option value="low">Low</option>
                    </select>
                  </div>
                )}

                {act.type === 'trigger_webhook' && (
                  <input
                    className="input"
                    placeholder="Event type override (leave blank to forward trigger)"
                    value={String(act.config.eventType ?? '')}
                    onChange={e => updateActionConfig(idx, 'eventType', e.target.value)}
                  />
                )}
              </div>
            ))}
          </div>

          <div className="row" style={{ marginTop: 14 }}>
            <span className="sp" />
            <button type="submit" className="btn btn-primary btn-sm" disabled={createMut.isPending}>
              <Check size={14} /> Save Automation Rule
            </button>
          </div>
        </form>
      )}

      {tab === 'rules' &&
        (rules.length === 0 ? (
          <EmptyState
            icon={<Zap size={22} />}
            title="No automation rules yet"
            text="Start from the 1-Click Presets tab or build your own trigger → condition → action workflow."
          />
        ) : (
          <div className="col" style={{ gap: 10 }}>
            {rules.map(r => (
              <div key={r.id} className="panel" style={{ padding: 14 }}>
                <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
                  <div className="col grow" style={{ gap: 4 }}>
                    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                      <strong>{r.name}</strong>
                      <span className="badge blue">{AUTOMATION_TRIGGER_META[r.trigger]?.label ?? r.trigger}</span>
                      <span className={`badge ${r.isActive ? 'green' : ''}`}>{r.isActive ? 'Active' : 'Paused'}</span>
                    </div>
                    {r.description && <span className="muted" style={{ fontSize: 12.5 }}>{r.description}</span>}
                    <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 2 }}>
                      {r.conditions.map((c, i) => (
                        <span key={i} className="badge">
                          IF {c.field} {c.operator} &quot;{c.value}&quot;
                        </span>
                      ))}
                      {r.actions.map((a, i) => (
                        <span key={i} className="badge green">
                          → {ACTION_LABELS[a.type]}
                        </span>
                      ))}
                      <span className="faint" style={{ fontSize: 11.5 }}>
                        · {r.runCount} run{r.runCount === 1 ? '' : 's'}
                        {r.lastRunAt ? ` · Last: ${new Date(r.lastRunAt).toLocaleString()}` : ''}
                      </span>
                    </div>
                  </div>
                  {canManage && (
                    <div className="row" style={{ gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={testMut.isPending}
                        onClick={() => testMut.mutate(r.id)}
                        title="Run a sample test immediately"
                      >
                        <Play size={12} /> Test Run
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => toggleMut.mutate({ id: r.id, isActive: !r.isActive })}
                      >
                        {r.isActive ? 'Pause' : 'Enable'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ color: 'var(--red)' }}
                        onClick={() => deleteMut.mutate(r.id)}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        ))}

      {tab === 'presets' && (
        <div className="grid2" style={{ gap: 12 }}>
          {AUTOMATION_PRESETS.map(p => (
            <div key={p.key} className="panel" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="row" style={{ gap: 8 }}>
                <Sparkles size={15} style={{ color: 'var(--accent)' }} />
                <strong>{p.name}</strong>
              </div>
              <span className="muted" style={{ fontSize: 12.5 }}>{p.description}</span>
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                <span className="badge blue">{AUTOMATION_TRIGGER_META[p.trigger].label}</span>
                {p.actions.map((a, idx) => (
                  <span key={idx} className="badge green">
                    {ACTION_LABELS[a.type]}
                  </span>
                ))}
              </div>
              <div className="row" style={{ marginTop: 'auto', paddingTop: 6 }}>
                <span className="sp" />
                {canManage && (
                  <button type="button" className="btn btn-primary btn-sm" disabled={createMut.isPending} onClick={() => installPreset(p)}>
                    <Plus size={13} /> Activate Preset
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === 'runs' &&
        (runs.length === 0 ? (
          <EmptyState icon={<History size={22} />} title="No execution history yet" text="Run logs will appear here whenever automations fire or are tested." />
        ) : (
          <div className="panel" style={{ overflowX: 'auto' }}>
            <table className="perm-t" style={{ minWidth: 680 }}>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Rule</th>
                  <th>Trigger</th>
                  <th>Status</th>
                  <th>Actions</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {runs.map(run => (
                  <tr key={run.id}>
                    <td style={{ whiteSpace: 'nowrap', fontSize: 12 }}>{new Date(run.executedAt).toLocaleString()}</td>
                    <td><strong>{run.ruleName}</strong></td>
                    <td><code>{run.trigger}</code></td>
                    <td>
                      <span className={`badge ${run.status === 'succeeded' ? 'green' : run.status === 'failed' ? 'red' : ''}`}>
                        {run.status}
                      </span>
                    </td>
                    <td>{run.actionsExecuted}</td>
                    <td className="faint" style={{ fontSize: 12 }}>
                      {run.errorMessage ? <span style={{ color: 'var(--red)' }}>{run.errorMessage}</span> : JSON.stringify(run.payloadSummary).slice(0, 90)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
    </div>
  );
}

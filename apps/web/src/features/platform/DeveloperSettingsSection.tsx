import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, Bot, Check, Copy, ExternalLink, Eye, KeyRound, Pencil, Plus, RefreshCw, Send, Trash2, Webhook, X } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import {
  PERMISSIONS,
  SUBSCRIPTION_EVENT_PREFIX,
  WEBHOOK_EVENT_GROUPS,
  WEBHOOK_EVENT_TYPES,
  type ApiKeyDto,
  type AuditLogDto,
  type CreateApiKeyResponseDto,
  type CreateWebhookEndpointResponseDto,
  type Permission,
  type WebhookDeliveryDto,
  type WebhookEndpointDto,
  type WebhookEventType,
} from '@crm-studio/shared';
import { EmptyState, useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';

const PRESET_SCOPES: Record<string, Permission[]> = {
  'AI Agent / MCP Read & Billing': [
    'customers:read',
    'invoices:read',
    'invoices:write',
    'estimates:read',
    'estimates:write',
    'credit_notes:read',
    'credit_notes:write',
    'projects:read',
    'tasks:read',
    'tasks:write',
    'reports:read',
  ],
  'n8n / Zapier CRM Automation': [
    'customers:read',
    'customers:write',
    'leads:read',
    'leads:write',
    'invoices:read',
    'invoices:write',
    'payments:read',
    'tasks:read',
    'tasks:write',
  ],
  'Read-Only Analytics': ['customers:read', 'invoices:read', 'estimates:read', 'payments:read', 'projects:read', 'reports:read'],
};

export function DeveloperSettingsSection() {
  const { can } = useAuth();
  const canManageKeys = can('api_keys:manage');
  const canManageWebhooks = can('webhooks:manage') || can('api_keys:manage');
  const canManage = canManageKeys || canManageWebhooks;
  const { toast } = useToast();
  const qc = useQueryClient();

  const [tab, setTab] = useState<'keys' | 'webhooks' | 'mcp' | 'audit'>(canManageKeys ? 'keys' : 'webhooks');
  const [inspectDelivery, setInspectDelivery] = useState<WebhookDeliveryDto | null>(null);

  // API Key creation state
  const [keyName, setKeyName] = useState('');
  const [rateLimit, setRateLimit] = useState(120);
  const [selectedScopes, setSelectedScopes] = useState<Permission[]>(() => PRESET_SCOPES['AI Agent / MCP Read & Billing']!.filter(can));
  const [editingKey, setEditingKey] = useState<ApiKeyDto | null>(null);
  const [revealedKey, setRevealedKey] = useState<string | null>(null);

  // Webhook creation state
  const [whName, setWhName] = useState('');
  const [whUrl, setWhUrl] = useState('');
  const [whDesc, setWhDesc] = useState('');
  const [whEvents, setWhEvents] = useState<WebhookEventType[]>([
    'invoice.created',
    'invoice.paid',
    'payment.succeeded',
    'estimate.created',
    'estimate.accepted',
    'credit_note.created',
    'customer.created',
    'contact.created',
  ]);
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);

  const [auditFilter, setAuditFilter] = useState<string>('mcp_agent');

  const keysQuery = useQuery({
    queryKey: ['platform', 'api-keys'],
    queryFn: () => apiFetch<{ apiKeys: ApiKeyDto[] }>('/api/v1/api-keys'),
    enabled: canManageKeys,
  });

  const webhooksQuery = useQuery({
    queryKey: ['platform', 'webhooks'],
    queryFn: () => apiFetch<{ endpoints: WebhookEndpointDto[] }>('/api/v1/webhooks/endpoints'),
    enabled: canManage,
  });

  const deliveriesQuery = useQuery({
    queryKey: ['platform', 'webhook-deliveries'],
    queryFn: () => apiFetch<{ deliveries: WebhookDeliveryDto[] }>('/api/v1/webhooks/deliveries?limit=30'),
    enabled: canManage && tab === 'webhooks',
  });

  const auditQuery = useQuery({
    queryKey: ['platform', 'audit-logs', auditFilter],
    queryFn: () => apiFetch<{ logs: AuditLogDto[] }>(`/api/v1/audit-logs${auditFilter ? `?actorType=${encodeURIComponent(auditFilter)}` : ''}`),
    enabled: tab === 'audit',
  });

  const createKeyMut = useMutation({
    mutationFn: () =>
      apiFetch<CreateApiKeyResponseDto>('/api/v1/api-keys', {
        method: 'POST',
        body: JSON.stringify({ name: keyName, scopes: selectedScopes, rateLimitPerMin: rateLimit }),
      }),
    onSuccess: res => {
      setRevealedKey(res.plainTextKey);
      setKeyName('');
      void qc.invalidateQueries({ queryKey: ['platform', 'api-keys'] });
      toast('Scoped API key created — copy it now, it will not be shown again');
    },
    onError: err => toast(err instanceof Error ? err.message : 'Unable to create API key'),
  });

  const revokeKeyMut = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/api-keys/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['platform', 'api-keys'] });
      toast('API key revoked');
    },
  });

  const createWhMut = useMutation({
    mutationFn: () =>
      apiFetch<CreateWebhookEndpointResponseDto>('/api/v1/webhooks/endpoints', {
        method: 'POST',
        body: JSON.stringify({ name: whName, url: whUrl, description: whDesc, events: whEvents }),
      }),
    onSuccess: res => {
      setRevealedSecret(res.signingSecret);
      setWhName('');
      setWhUrl('');
      setWhDesc('');
      void qc.invalidateQueries({ queryKey: ['platform', 'webhooks'] });
      toast('Outgoing webhook endpoint registered');
    },
    onError: err => toast(err instanceof Error ? err.message : 'Unable to create webhook'),
  });

  const toggleWhMut = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      apiFetch(`/api/v1/webhooks/endpoints/${id}`, { method: 'PATCH', body: JSON.stringify({ isActive }) }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['platform', 'webhooks'] }),
  });

  const deleteWhMut = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/webhooks/endpoints/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['platform', 'webhooks'] });
      toast('Webhook endpoint removed');
    },
  });

  const testWhMut = useMutation({
    mutationFn: (id: string) => apiFetch<{ delivery: WebhookDeliveryDto }>(`/api/v1/webhooks/endpoints/${id}/test`, { method: 'POST' }),
    onSuccess: res => {
      void qc.invalidateQueries({ queryKey: ['platform', 'webhook-deliveries'] });
      void qc.invalidateQueries({ queryKey: ['platform', 'webhooks'] });
      toast(res.delivery.status === 'succeeded' ? `Test ping delivered (HTTP ${res.delivery.statusCode})` : `Ping failed: ${res.delivery.errorMessage}`);
    },
  });

  const retryDeliveryMut = useMutation({
    mutationFn: (id: string) => apiFetch<{ delivery: WebhookDeliveryDto }>(`/api/v1/webhooks/deliveries/${id}/retry`, { method: 'POST' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['platform', 'webhook-deliveries'] });
      toast('Delivery retried');
    },
    onError: () => toast('Unable to retry. Check the endpoint and selected events.'),
  });

  function copyText(text: string, label: string) {
    void navigator.clipboard?.writeText(text);
    toast(`${label} copied`);
  }

  function toggleEvent(ev: WebhookEventType) {
    setWhEvents(prev => (prev.includes(ev) ? prev.filter(e => e !== ev) : [...prev, ev]));
  }

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://crm.yourdomain.com';
  const stdioSnippet = JSON.stringify(
    {
      mcpServers: {
        'crm-studio': {
          command: 'npx',
          args: ['-y', '@crm-studio/mcp-stdio'],
          env: {
            CRM_STUDIO_URL: origin,
            CRM_STUDIO_API_KEY: revealedKey || 'crm_live_YOUR_SCOPED_KEY',
          },
        },
      },
    },
    null,
    2,
  );
  const httpSnippet = JSON.stringify(
    {
      mcpServers: {
        'crm-studio': {
          type: 'streamable-http',
          url: `${origin}/mcp`,
          headers: {
            Authorization: `Bearer ${revealedKey || 'crm_live_YOUR_SCOPED_KEY'}`,
          },
        },
      },
    },
    null,
    2,
  );

  function submitKey(e: FormEvent) {
    e.preventDefault();
    if (!keyName.trim() || selectedScopes.length === 0) return;
    createKeyMut.mutate();
  }

  function submitWebhook(e: FormEvent) {
    e.preventDefault();
    if (!whName.trim() || !whUrl.trim()) return;
    createWhMut.mutate();
  }

  if (!canManage) {
    return (
      <>
        <h1>API, Webhooks & MCP</h1>
        <p className="lead">You need the `api_keys:manage` permission to configure external integrations.</p>
      </>
    );
  }

  return (
    <>
      <div className="row" style={{ alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
        <div>
          <h1>API, Webhooks & Native MCP</h1>
          <p className="lead">Scoped API keys, OpenAPI 3.1 interactive docs, signed HMAC-SHA256 webhooks, and Streamable HTTP MCP.</p>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <a href="/api/docs" target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm">
            <ExternalLink size={13} /> Scalar API Docs
          </a>
          <a href="/api/openapi.json" target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm">
            OpenAPI 3.1 JSON
          </a>
        </div>
      </div>

      <div className="tabs" style={{ marginBottom: 18 }}>
        {canManageKeys && (
          <button type="button" className={`tab ${tab === 'keys' ? 'on' : ''}`} onClick={() => setTab('keys')}>
            <KeyRound size={13} /> API Keys
          </button>
        )}
        <button type="button" className={`tab ${tab === 'webhooks' ? 'on' : ''}`} onClick={() => setTab('webhooks')}>
          <Webhook size={13} /> Outgoing Webhooks
        </button>
        <button type="button" className={`tab ${tab === 'mcp' ? 'on' : ''}`} onClick={() => setTab('mcp')}>
          <Bot size={13} /> Native MCP Server
        </button>
        <button type="button" className={`tab ${tab === 'audit' ? 'on' : ''}`} onClick={() => setTab('audit')}>
          <Activity size={13} /> Agent & API Audit
        </button>
      </div>

      {editingKey && canManageKeys && <ScopeEditor apiKey={editingKey} close={() => setEditingKey(null)} />}
      {canManageKeys && tab === 'keys' && (
        <div className="stack">
          {revealedKey && (
            <section className="panel" style={{ borderColor: 'var(--green)' }}>
              <div className="panel-b col" style={{ gap: 8 }}>
                <div className="row" style={{ gap: 8 }}>
                  <span className="badge green">
                    <Check size={12} /> Copy API Key Now
                  </span>
                  <span className="faint" style={{ fontSize: 12 }}>
                    For security, this secret will not be shown again.
                  </span>
                </div>
                <div className="row" style={{ gap: 8 }}>
                  <code style={{ flex: 1, padding: '8px 10px', borderRadius: 6, background: 'var(--surface-2)', userSelect: 'all', fontSize: 12.5 }}>
                    {revealedKey}
                  </code>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => copyText(revealedKey, 'API key')}>
                    <Copy size={13} /> Copy
                  </button>
                </div>
              </div>
            </section>
          )}

          <section className="panel">
            <div className="panel-h">
              <h2>Create Scoped API Key</h2>
            </div>
            <form onSubmit={submitKey} className="panel-b col" style={{ gap: 14 }}>
              <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
                <div className="field" style={{ flex: 2, minWidth: 220 }}>
                  <label className="label">Key name</label>
                  <input
                    className="input"
                    placeholder="e.g. n8n Billing Automation or Claude MCP"
                    value={keyName}
                    onChange={e => setKeyName(e.target.value)}
                    required
                  />
                </div>
                <div className="field" style={{ width: 160 }}>
                  <label className="label">Rate limit (req/min)</label>
                  <input type="number" className="input" min={10} max={6000} value={rateLimit} onChange={e => setRateLimit(Number(e.target.value))} />
                </div>
              </div>

              <ScopePicker selected={selectedScopes} onChange={setSelectedScopes} />

              <div>
                <button type="submit" className="btn btn-primary" disabled={createKeyMut.isPending || selectedScopes.length === 0}>
                  <Plus size={14} /> Generate API Key
                </button>
              </div>
            </form>
          </section>

          <section className="panel" style={{ overflowX: 'auto' }}>
            <div className="panel-h">
              <h2>Active & Revoked Keys</h2>
            </div>
            {(keysQuery.data?.apiKeys.length ?? 0) === 0 ? (
              <EmptyState
                icon={<KeyRound size={20} />}
                title="No API keys yet"
                text="Generate a scoped API key to integrate external automations or AI MCP clients."
              />
            ) : (
              <table className="perm-t">
                <thead>
                  <tr>
                    <th style={{ paddingLeft: 14 }}>Name</th>
                    <th style={{ textAlign: 'left' }}>Prefix</th>
                    <th style={{ textAlign: 'left' }}>Scopes</th>
                    <th>Limit/min</th>
                    <th>Status</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {keysQuery.data?.apiKeys.map(k => {
                    const expired = !!k.expiresAt && Date.parse(k.expiresAt) <= Date.now();
                    return (
                      <tr key={k.id}>
                        <td style={{ paddingLeft: 14, fontWeight: 500 }}>{k.name}</td>
                        <td style={{ textAlign: 'left' }}>
                          <code>{k.keyPrefix}…</code>
                        </td>
                        <td style={{ textAlign: 'left' }}>
                          <span className="faint" style={{ fontSize: 12 }}>
                            {k.scopes.slice(0, 3).join(', ')}
                            {k.scopes.length > 3 ? ` +${k.scopes.length - 3}` : ''}
                          </span>
                        </td>
                        <td>{k.rateLimitPerMin}</td>
                        <td>
                          <span className={`badge ${k.revokedAt || expired ? 'red' : 'green'}`}>
                            {k.revokedAt ? 'Revoked' : expired ? 'Expired' : 'Active'}
                          </span>
                        </td>
                        <td>
                          <div className="row" style={{ gap: 6, justifyContent: 'center', flexWrap: 'wrap' }}>
                            {!k.revokedAt && !expired && (
                              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEditingKey(k)}>
                                <Pencil size={12} /> Edit scopes
                              </button>
                            )}
                            {!k.revokedAt && (
                              <button type="button" className="btn btn-secondary btn-sm" onClick={() => revokeKeyMut.mutate(k.id)}>
                                <Trash2 size={12} /> Revoke
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </section>
        </div>
      )}

      {tab === 'webhooks' && (
        <div className="stack">
          {revealedSecret && (
            <section className="panel" style={{ borderColor: 'var(--green)' }}>
              <div className="panel-b col" style={{ gap: 8 }}>
                <span className="badge green">HMAC-SHA256 Signing Secret (X-CRM-Signature-256)</span>
                <div className="row" style={{ gap: 8 }}>
                  <code style={{ flex: 1, padding: '8px 10px', borderRadius: 6, background: 'var(--surface-2)', userSelect: 'all', fontSize: 12.5 }}>
                    {revealedSecret}
                  </code>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => copyText(revealedSecret, 'Signing secret')}>
                    <Copy size={13} /> Copy
                  </button>
                </div>
              </div>
            </section>
          )}

          <section className="panel">
            <div className="panel-h">
              <h2>Register Outgoing Webhook</h2>
            </div>
            <form onSubmit={submitWebhook} className="panel-b col" style={{ gap: 12 }}>
              <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
                <div className="field" style={{ flex: 1, minWidth: 180 }}>
                  <label className="label">Endpoint name</label>
                  <input className="input" placeholder="e.g. n8n Accounting Sync" value={whName} onChange={e => setWhName(e.target.value)} required />
                </div>
                <div className="field" style={{ flex: 2, minWidth: 260 }}>
                  <label className="label">Target URL</label>
                  <input
                    type="url"
                    className="input"
                    placeholder="https://n8n.yourdomain.com/webhook/crm"
                    value={whUrl}
                    onChange={e => setWhUrl(e.target.value)}
                    required
                  />
                </div>
              </div>
              <div className="field">
                <div className="row" style={{ gap: 8, marginBottom: 6 }}>
                  <label className="label" style={{ margin: 0 }}>
                    Subscribed events ({whEvents.length === 0 ? 'All events' : `${whEvents.length} selected`})
                  </label>
                  <span className="sp" />
                  <button type="button" className="link" style={{ fontSize: 11.5 }} onClick={() => setWhEvents([...WEBHOOK_EVENT_TYPES])}>
                    Select all
                  </button>
                  <button type="button" className="link" style={{ fontSize: 11.5 }} onClick={() => setWhEvents([])}>
                    Clear (All events)
                  </button>
                </div>
                <div className="col" style={{ gap: 8 }}>
                  {WEBHOOK_EVENT_GROUPS.map(grp => {
                    const allIn = grp.events.every(ev => whEvents.includes(ev));
                    return (
                      <div key={grp.group} style={{ padding: '8px 10px', borderRadius: 8, background: 'var(--surface-2)', border: '1px solid var(--border)' }}>
                        <div className="row" style={{ marginBottom: 6 }}>
                          <strong style={{ fontSize: 11.5 }}>{grp.group}</strong>
                          <span className="sp" />
                          <button
                            type="button"
                            className="link"
                            style={{ fontSize: 11 }}
                            onClick={() =>
                              setWhEvents(prev => (allIn ? prev.filter(e => !grp.events.includes(e)) : Array.from(new Set([...prev, ...grp.events]))))
                            }
                          >
                            {allIn ? 'Clear' : 'All'}
                          </button>
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                          {grp.events.map(ev => {
                            const active = whEvents.includes(ev);
                            return (
                              <button
                                key={ev}
                                type="button"
                                aria-pressed={active}
                                onClick={() => toggleEvent(ev)}
                                className={`badge ${active ? 'green' : ''}`}
                                style={{ cursor: 'pointer', border: '1px solid var(--border)' }}
                              >
                                {active && <Check size={11} />} {ev}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
              <div>
                <button type="submit" className="btn btn-primary" disabled={createWhMut.isPending}>
                  <Plus size={14} /> Add Webhook Endpoint
                </button>
              </div>
            </form>
          </section>

          <section className="panel" style={{ overflowX: 'auto' }}>
            <div className="panel-h">
              <h2>Registered Endpoints</h2>
            </div>
            {(webhooksQuery.data?.endpoints.length ?? 0) === 0 ? (
              <EmptyState
                icon={<Webhook size={20} />}
                title="No webhooks configured"
                text="Send signed real-time events to n8n, Zapier, Make, or custom backends."
              />
            ) : (
              <table className="perm-t">
                <thead>
                  <tr>
                    <th style={{ paddingLeft: 14 }}>Endpoint</th>
                    <th style={{ textAlign: 'left' }}>Events</th>
                    <th>Last HTTP</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {webhooksQuery.data?.endpoints.map(ep => (
                    <tr key={ep.id}>
                      <td style={{ paddingLeft: 14 }}>
                        <div className="col">
                          <strong>{ep.name}</strong>
                          <span className="faint" style={{ fontSize: 11.5 }}>
                            {ep.url}
                          </span>
                        </div>
                      </td>
                      <td style={{ textAlign: 'left', fontSize: 12 }} className="muted">
                        {ep.events.length === 0 ? 'All events' : ep.events.join(', ')}
                      </td>
                      <td>{ep.lastStatusCode ?? '—'}</td>
                      <td>
                        <button
                          type="button"
                          className={`badge ${ep.isActive ? 'green' : 'amber'}`}
                          style={{ cursor: 'pointer' }}
                          onClick={() => toggleWhMut.mutate({ id: ep.id, isActive: !ep.isActive })}
                        >
                          {ep.isActive ? 'Active' : 'Paused'}
                        </button>
                      </td>
                      <td>
                        <div className="row" style={{ gap: 6, justifyContent: 'center' }}>
                          <button type="button" className="btn btn-secondary btn-sm" onClick={() => testWhMut.mutate(ep.id)}>
                            <Send size={12} /> Ping
                          </button>
                          <button type="button" className="btn btn-secondary btn-sm" onClick={() => deleteWhMut.mutate(ep.id)}>
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <section className="panel" style={{ overflowX: 'auto' }}>
            <div className="panel-h">
              <h2>Recent Delivery Logs</h2>
            </div>
            {(deliveriesQuery.data?.deliveries.length ?? 0) === 0 ? (
              <div className="panel-b faint">No webhook deliveries recorded yet.</div>
            ) : (
              <table className="perm-t">
                <thead>
                  <tr>
                    <th style={{ paddingLeft: 14 }}>Event</th>
                    <th style={{ textAlign: 'left' }}>Endpoint</th>
                    <th>HTTP</th>
                    <th>Attempts</th>
                    <th>Status</th>
                    <th>Retry</th>
                  </tr>
                </thead>
                <tbody>
                  {deliveriesQuery.data?.deliveries.map(d => (
                    <tr key={d.id}>
                      <td style={{ paddingLeft: 14 }}>
                        <code>{d.eventType}</code>
                      </td>
                      <td style={{ textAlign: 'left' }} className="muted">
                        {d.endpointName || d.endpointUrl || d.endpointId}
                      </td>
                      <td>{d.statusCode ?? '—'}</td>
                      <td>{d.attempts}</td>
                      <td>
                        <span className={`badge ${d.status === 'succeeded' ? 'green' : 'red'}`}>{d.status}</span>
                      </td>
                      <td>
                        <div className="row" style={{ gap: 6, justifyContent: 'center' }}>
                          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setInspectDelivery(d)}>
                            <Eye size={12} /> Payload
                          </button>
                          {(d.eventId.startsWith(SUBSCRIPTION_EVENT_PREFIX) ? d.status !== 'pending' : d.status !== 'succeeded') && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              disabled={retryDeliveryMut.isPending}
                              onClick={() => retryDeliveryMut.mutate(d.id)}
                            >
                              <RefreshCw size={12} /> {d.status === 'succeeded' ? 'Replay' : 'Retry'}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </div>
      )}

      {tab === 'mcp' && (
        <div className="stack">
          <section className="panel">
            <div className="panel-h">
              <h2>Streamable HTTP MCP Endpoint</h2>
              <span className="badge green">Live at /mcp</span>
            </div>
            <div className="panel-b col" style={{ gap: 12 }}>
              <p className="muted" style={{ margin: 0 }}>
                Add <code>{origin}/mcp</code> in ChatGPT, Codex, Claude or another remote MCP client. Select OAuth, sign in and review the callback address
                before allowing access. Manage connected apps or create a scoped bearer key in{' '}
                <a className="link" href="/profile/connections">
                  My Profile → API keys &amp; MCP
                </a>
                . The configurations below are for clients using a key.
              </p>
              <div className="col" style={{ gap: 6 }}>
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <strong style={{ fontSize: 13 }}>Streamable HTTP Config (Remote / Native)</strong>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => copyText(httpSnippet, 'HTTP MCP config')}>
                    <Copy size={12} /> Copy JSON
                  </button>
                </div>
                <pre style={{ margin: 0, padding: 12, borderRadius: 8, background: 'var(--surface-2)', fontSize: 12, overflowX: 'auto' }}>{httpSnippet}</pre>
              </div>
              <div className="col" style={{ gap: 6 }}>
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <strong style={{ fontSize: 13 }}>Desktop Stdio Bridge (@crm-studio/mcp-stdio)</strong>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => copyText(stdioSnippet, 'Stdio MCP config')}>
                    <Copy size={12} /> Copy JSON
                  </button>
                </div>
                <pre style={{ margin: 0, padding: 12, borderRadius: 8, background: 'var(--surface-2)', fontSize: 12, overflowX: 'auto' }}>{stdioSnippet}</pre>
              </div>
            </div>
          </section>
        </div>
      )}

      {tab === 'audit' && (
        <section className="panel" style={{ overflowX: 'auto' }}>
          <div className="panel-h">
            <h2>API & MCP Audit Trail</h2>
            <select className="input" style={{ width: 'auto', height: 28, fontSize: 12 }} value={auditFilter} onChange={e => setAuditFilter(e.target.value)}>
              <option value="mcp_agent">MCP Agents Only</option>
              <option value="api_key">API Keys Only</option>
              <option value="user">Staff Users</option>
              <option value="">All Actors</option>
            </select>
          </div>
          {(auditQuery.data?.logs.length ?? 0) === 0 ? (
            <EmptyState
              icon={<Activity size={20} />}
              title="No audit events yet"
              text="MCP tool executions, API key management, and migration completions are recorded here."
            />
          ) : (
            <table className="perm-t">
              <thead>
                <tr>
                  <th style={{ paddingLeft: 14 }}>Action</th>
                  <th style={{ textAlign: 'left' }}>Entity</th>
                  <th>Actor</th>
                  <th style={{ textAlign: 'left' }}>Details</th>
                  <th>Time</th>
                </tr>
              </thead>
              <tbody>
                {auditQuery.data?.logs.map(log => (
                  <tr key={log.id}>
                    <td style={{ paddingLeft: 14 }}>
                      <code>{log.verb}</code>
                    </td>
                    <td style={{ textAlign: 'left' }}>{log.entityType}</td>
                    <td>
                      <span className="badge">{log.actorType}</span>
                    </td>
                    <td style={{ textAlign: 'left', fontSize: 12 }} className="faint">
                      {JSON.stringify(log.metadataJson).slice(0, 90)}
                    </td>
                    <td className="faint" style={{ fontSize: 12 }}>
                      {new Date(log.createdAt).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
      {inspectDelivery && (
        <div className="modal-wrap">
          <div className="scrim" onClick={() => setInspectDelivery(null)} />
          <div className="modal fx-modal" style={{ maxWidth: 680, width: '92vw' }}>
            <div className="modal-h">
              <h2>Webhook Delivery — {inspectDelivery.eventType}</h2>
              <button type="button" className="ibtn ibtn-sm" onClick={() => setInspectDelivery(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-b col" style={{ gap: 12 }}>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap', fontSize: 12.5 }}>
                <span className={`badge ${inspectDelivery.status === 'succeeded' ? 'green' : 'red'}`}>{inspectDelivery.status}</span>
                <span>HTTP {inspectDelivery.statusCode ?? '—'}</span>
                <span className="faint">Attempts: {inspectDelivery.attempts}</span>
                <span className="faint">Event ID: {inspectDelivery.eventId}</span>
              </div>
              {inspectDelivery.errorMessage && (
                <div style={{ padding: 10, borderRadius: 8, background: 'rgba(178,60,48,0.08)', color: 'var(--red)', fontSize: 12.5 }}>
                  {inspectDelivery.errorMessage}
                </div>
              )}
              <div>
                <div className="label">JSON Payload Sent</div>
                <pre style={{ margin: 0, padding: 12, borderRadius: 8, background: 'var(--surface-2)', fontSize: 12, maxHeight: 280, overflow: 'auto' }}>
                  {JSON.stringify(inspectDelivery.payloadJson, null, 2)}
                </pre>
              </div>
              {inspectDelivery.responseBody && (
                <div>
                  <div className="label">Response Body</div>
                  <pre style={{ margin: 0, padding: 12, borderRadius: 8, background: 'var(--surface-2)', fontSize: 12, maxHeight: 140, overflow: 'auto' }}>
                    {inspectDelivery.responseBody}
                  </pre>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function ScopePicker({ selected, onChange }: { selected: Permission[]; onChange: (scopes: Permission[]) => void }) {
  const { can } = useAuth();
  return (
    <div className="col" style={{ gap: 6 }}>
      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        <span className="label" style={{ margin: 0 }}>
          Quick presets:
        </span>
        {Object.entries(PRESET_SCOPES).map(([label, scopes]) => (
          <button key={label} type="button" className="btn btn-secondary btn-sm" onClick={() => onChange(scopes.filter(can))}>
            {label}
          </button>
        ))}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
        {PERMISSIONS.map(scope => {
          const active = selected.includes(scope);
          return (
            <button
              key={scope}
              type="button"
              aria-pressed={active}
              disabled={!can(scope) && !active}
              onClick={() => onChange(active ? selected.filter(s => s !== scope) : [...selected, scope])}
              className={`badge ${active ? 'green' : ''}`}
              style={{ cursor: !active && !can(scope) ? 'not-allowed' : 'pointer', border: '1px solid var(--border)' }}
            >
              {active && <Check size={11} />} {scope}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function ScopeEditor({ apiKey, close }: { apiKey: ApiKeyDto; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [scopes, setScopes] = useState(apiKey.scopes);
  const { can } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: () =>
      apiFetch<{ apiKey: ApiKeyDto }>('/api/v1/api-keys/' + apiKey.id, {
        method: 'PATCH',
        body: JSON.stringify({ scopes }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['platform', 'api-keys'] });
      void qc.invalidateQueries({ queryKey: ['platform', 'audit-logs'] });
      toast('Scopes updated. Your existing API key still works.');
      close();
    },
  });
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  const unchanged = scopes.length === apiKey.scopes.length && scopes.every(scope => apiKey.scopes.includes(scope));
  const invalid = scopes.length === 0 || !scopes.every(can);
  return (
    <dialog ref={dialog} className="modal lg api-scope-editor" aria-labelledby="scope-title" onCancel={e => (save.isPending ? e.preventDefault() : close())}>
      <div className="modal-h">
        <h2 id="scope-title">Edit API key scopes</h2>
      </div>
      <div className="modal-b">
        <div>
          <strong>{apiKey.name}</strong> <code>{apiKey.keyPrefix}…</code>
          <p>Changes apply to new requests. Integrations keep using the same key.</p>
        </div>
        <fieldset disabled={save.isPending} style={{ border: 0, padding: 0, minWidth: 0 }}>
          <ScopePicker selected={scopes} onChange={setScopes} />
        </fieldset>
      </div>
      <div className="modal-f" style={{ flexWrap: 'wrap' }}>
        {save.isError && (
          <div role="alert" style={{ width: '100%' }}>
            {save.error.message}
          </div>
        )}
        <span className="sp" aria-live="polite">
          {invalid ? 'Select at least one scope and only permissions you hold.' : scopes.length + ' selected'}
        </span>
        <button type="button" className="btn btn-secondary" disabled={save.isPending} onClick={close}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary" disabled={unchanged || invalid || save.isPending} onClick={() => save.mutate()}>
          {save.isPending ? 'Saving…' : 'Save scopes'}
        </button>
      </div>
    </dialog>
  );
}

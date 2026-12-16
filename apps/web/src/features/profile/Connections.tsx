import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Cable, Copy, KeyRound, ShieldCheck } from 'lucide-react';
import { PERMISSION_CATALOG, type ApiKeyDto, type CreateApiKeyResponseDto } from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';
import { useToast } from '../../components/ui.js';

const base = '/api/v1/auth/connections';
type Mine = { resource: string; keys: ApiKeyDto[]; clients: { id: string; name: string; origin: string; expiresAt: string }[] };
export function Connections() {
  const { session, can } = useAuth();
  const { toast } = useToast();
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const result = useQuery({ queryKey: ['connections', session?.user.id], queryFn: () => apiFetch<Mine>(base + '/mine'), gcTime: 0 });
  const scopes = PERMISSION_CATALOG.filter(p => can(p.key));
  async function act(path: string, body?: unknown) {
    setBusy(true);
    setError('');
    try {
      const response = await apiFetch<CreateApiKeyResponseDto>(base + path, { method: body ? 'POST' : 'DELETE', body: JSON.stringify(body) });
      setKey(response.plainTextKey ?? '');
      await result.refetch();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const copy = (value: string) =>
    navigator.clipboard
      .writeText(value)
      .then(() => toast('Copied'))
      .catch(() => toast('Select the text and copy it manually.'));
  if (!result.data) return <p>{result.error?.message || 'Loading connections…'}</p>;
  const { resource, keys, clients } = result.data;
  return (
    <>
      <h1>API keys &amp; MCP</h1>
      <p className="lead">Connect a client as {session?.user.name}. Access follows your current role and record limits.</p>
      <div className="panel col" style={{ padding: 18, gap: 12, marginBottom: 16 }}>
        <strong className="row">
          <Cable size={16} /> Connect with OAuth
        </strong>
        <p>In ChatGPT, Claude, Codex or another remote MCP client, add this server URL, choose OAuth and sign in here to review access.</p>
        <div className="row" style={{ gap: 8 }}>
          <input className="input" aria-label="MCP server URL" value={resource} readOnly onFocus={e => e.target.select()} />
          <button className="btn btn-secondary" onClick={() => void copy(resource)}>
            <Copy size={14} /> Copy
          </button>
        </div>
        {clients.map(g => (
          <div className="row" key={g.id}>
            <span style={{ flex: 1, overflowWrap: 'anywhere' }}>
              {g.name} · {g.origin}
              <br />
              Expires {new Date(g.expiresAt).toLocaleDateString()}
            </span>
            <button
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => {
                if (confirm('Disconnect this client?')) void act('/clients/' + g.id);
              }}
            >
              Disconnect
            </button>
          </div>
        ))}
      </div>
      <div className="panel col" style={{ gap: 14, padding: 18 }}>
        <strong className="row">
          <KeyRound size={16} /> Personal API keys
        </strong>
        <p>Use a key for scripts or clients that need a bearer token. Choose only the permissions they need.</p>
        {error && <p role="alert">{error}</p>}
        {key ? (
          <div className="col" style={{ gap: 8 }}>
            <strong>Save your key now. You can only see it once.</strong>
            <input className="input" aria-label="New personal API key" readOnly value={key} onFocus={e => e.target.select()} />
            <div className="row">
              <button className="btn btn-primary" onClick={() => void copy(key)}>
                Copy key
              </button>
              <button className="btn btn-secondary" onClick={() => setKey('')}>
                Done
              </button>
            </div>
          </div>
        ) : (
          <form
            className="col"
            style={{ gap: 12 }}
            onSubmit={e => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              void act('/keys', { name: data.get('name'), days: Number(data.get('days')), scopes: data.getAll('scopes') });
            }}
          >
            <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
              <label style={{ flex: '1 1 160px' }}>
                Name
                <input className="input" name="name" required minLength={2} maxLength={80} placeholder="e.g. Calendar sync" />
              </label>
              <label>
                Expires after
                <select className="input" name="days" defaultValue="90">
                  {[7, 30, 90, 180, 365].map(d => (
                    <option key={d} value={d}>
                      {d} days
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <details open={scopes.length < 15}>
              <summary style={{ cursor: 'pointer' }}>Choose permissions ({scopes.length} available)</summary>
              <div style={{ maxHeight: 260, overflow: 'auto', display: 'grid', gap: 8, paddingBlock: 10 }}>
                {scopes.map(p => (
                  <label key={p.key}>
                    <input type="checkbox" name="scopes" value={p.key} /> {p.label} <small className="muted">{p.key}</small>
                  </label>
                ))}
              </div>
            </details>
            <button className="btn btn-primary" style={{ alignSelf: 'start' }} disabled={busy || !scopes.length}>
              Create personal key
            </button>
          </form>
        )}
        {keys.map(k => (
          <div className="row" key={k.id} style={{ gap: 8, paddingTop: 12, borderTop: '1px solid var(--border)' }}>
            <div style={{ flex: 1, overflowWrap: 'anywhere' }}>
              <strong>{k.name}</strong> · {k.keyPrefix}…<br />
              <small>
                {k.expiresAt ? (Date.parse(k.expiresAt) <= Date.now() ? 'Expired ' : 'Expires ') + new Date(k.expiresAt).toLocaleDateString() : 'No expiry'} ·{' '}
                {k.lastUsedAt ? 'Last used ' + new Date(k.lastUsedAt).toLocaleString() : 'Never used'}
              </small>
              <details>
                <summary>{k.scopes.length} permissions</summary>
                {k.scopes.join(', ')}
              </details>
            </div>
            <button
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => {
                if (confirm('Revoke this key immediately?')) void act('/keys/' + k.id);
              }}
            >
              Revoke
            </button>
          </div>
        ))}
      </div>
    </>
  );
}
export function McpConsent() {
  const { session } = useAuth();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = (decision: string) => ({
    method: 'POST',
    body: JSON.stringify({ ...Object.fromEntries(new URLSearchParams(window.location.search)), userId: session?.user.id, decision }),
  });
  const preview = useQuery({
    queryKey: ['mcp-preview', session?.user.id, window.location.search],
    queryFn: () => apiFetch<{ name: string; origin: string }>(base + '/consent', request('preview')),
    gcTime: 0,
    retry: false,
  });
  async function decide(value: string) {
    setBusy(true);
    try {
      const result = await apiFetch<{ redirect: string }>(base + '/consent', request(value));
      window.location.replace(result.redirect);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <main style={{ display: 'grid', placeItems: 'center', height: '100dvh', overflow: 'auto', padding: 20 }}>
      <section className="panel col" style={{ maxWidth: 460, padding: 26, gap: 16, overflowWrap: 'anywhere' }}>
        <ShieldCheck size={28} color="var(--accent)" />
        <h1>Connect to {session?.workspace.name}?</h1>
        {preview.data && (
          <>
            <p>
              <strong>{preview.data.name}</strong> is asking to act as {session?.user.email} through MCP.
            </p>
            <p>Check this address before continuing. Anyone can register a client name.</p>
            <strong style={{ fontFamily: 'var(--mono)' }}>{preview.data.origin}</strong>
            <p>
              This client can read and change records using the MCP tools allowed by your {session?.user.role.name} role. Disconnect at any time in your
              profile.
            </p>
            <div className="row" style={{ gap: 8 }}>
              <button className="btn btn-secondary" disabled={busy} onClick={() => void decide('deny')}>
                Deny
              </button>
              <button className="btn btn-primary" disabled={busy} onClick={() => void decide('allow')}>
                Allow access
              </button>
            </div>
          </>
        )}
        {(error || preview.error) && <p role="alert">{error || preview.error?.message}</p>}
        <a href="/">Return to workspace</a>
      </section>
    </main>
  );
}

import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { auditActions, auditChannels, auditResources, auditCheckpointSchema, type AuditCheckpoint, type AuditPage } from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';

const base = '/api/v1/security-audit/';
function download(name: string, data: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function SecurityAuditPanel() {
  const { session } = useAuth();
  const [filters, setFilters] = useState('');
  const [cursor, setCursor] = useState<number>();
  const query = new URLSearchParams(filters);
  if (cursor) query.set('beforeSequence', String(cursor));
  const page = useQuery({
    queryKey: ['security-audit', session?.workspace.id, session?.user.id, query.toString()],
    queryFn: () => apiFetch<AuditPage>(base + 'events?' + query),
    retry: false,
    gcTime: 0,
  });
  const verify = useMutation({
    mutationFn: async (file: File | null) => {
      let checkpoint: AuditCheckpoint | null = null;
      if (file) {
        if (file.size > 4096) throw new Error('Select a saved checkpoint file.');
        const parsed = auditCheckpointSchema.safeParse(JSON.parse(await file.text()));
        if (!parsed.success) throw new Error('Invalid checkpoint file.');
        checkpoint = parsed.data;
      }
      return apiFetch<{ sequence: number }>(base + 'verify', { method: 'POST', body: JSON.stringify({ checkpoint }) });
    },
    onSuccess: () => void page.refetch(),
  });
  const exportRows = useMutation({
    mutationFn: () => apiFetch<AuditPage>(base + 'export?' + query),
    onSuccess: data => {
      download('security-audit.json', data);
      void page.refetch();
    },
  });
  const data = page.data;
  return (
    <section className="panel">
      <div className="panel-h">
        <h2>Security audit</h2>
      </div>
      <div className="panel-b col" style={{ gap: 12 }}>
        <p>Every view verifies the retained history. Save a checkpoint separately to check for rollback after recovery.</p>
        <form
          className="row"
          style={{ flexWrap: 'wrap', gap: 8, alignItems: 'end' }}
          onSubmit={e => {
            e.preventDefault();
            const params = new URLSearchParams();
            new FormData(e.currentTarget).forEach((v, k) => {
              if (!v) return;
              params.set(k, k === 'from' ? v + 'T00:00:00.000Z' : k === 'to' ? v + 'T23:59:59.999Z' : String(v).trim());
            });
            setCursor(undefined);
            setFilters(params.toString());
            exportRows.reset();
          }}
        >
          {Object.entries({ action: auditActions, resource: auditResources, channel: auditChannels }).map(([name, options]) => (
            <label className="field" key={name}>
              <span className="label" style={{ textTransform: 'capitalize' }}>
                {name}
              </span>
              <select className="input" name={name}>
                <option value="">All</option>
                {options.map(v => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
          ))}
          {['from', 'to'].map(k => (
            <label className="field" key={k}>
              <span className="label">{k === 'from' ? 'From' : 'To'} (UTC)</span>
              <input className="input" type="date" name={k} />
            </label>
          ))}
          {['actorId', 'resourceId', 'correlationId'].map(k => (
            <label className="field" key={k}>
              <span className="label">{k.replace('Id', ' ID')}</span>
              <input className="input" name={k} placeholder="UUID" />
            </label>
          ))}
          <button type="submit" className="btn btn-secondary">
            Apply filters
          </button>
          <button
            type="reset"
            className="btn btn-secondary"
            onClick={() => {
              setFilters('');
              setCursor(undefined);
              exportRows.reset();
            }}
          >
            Clear
          </button>
        </form>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button className="btn btn-secondary" disabled={verify.isPending} onClick={() => verify.mutate(null)}>
            Verify history
          </button>
          <button
            className="btn btn-secondary"
            disabled={!data?.checkpoint || page.isError}
            onClick={() => download('audit-checkpoint.json', data?.checkpoint)}
          >
            Save checkpoint
          </button>
          <button className="btn btn-secondary" disabled={!data?.events.length || page.isError || exportRows.isPending} onClick={() => exportRows.mutate()}>
            Export filtered JSON
          </button>
        </div>
        <label className="field">
          <span className="label">Verify against a saved checkpoint</span>
          <input
            type="file"
            accept=".json"
            disabled={verify.isPending}
            onChange={e => {
              const file = e.target.files?.[0];
              if (file) verify.mutate(file);
              e.target.value = '';
            }}
          />
        </label>
        {verify.isSuccess && <div role="status">Verified through event {verify.data.sequence}.</div>}
        {exportRows.data?.next && (
          <button
            className="btn btn-secondary"
            onClick={() => {
              setCursor(exportRows.data.next!);
              exportRows.reset();
            }}
          >
            Continue after the first 1,000 exported events
          </button>
        )}
        {(verify.error || exportRows.error) && <div role="alert">{verify.error?.message ?? exportRows.error?.message}</div>}
        {page.isPending ? (
          <p role="status">Verifying history…</p>
        ) : page.isError ? (
          <div role="alert">
            {page.error.message}{' '}
            <button className="btn btn-secondary" onClick={() => void page.refetch()}>
              Retry
            </button>
          </div>
        ) : (
          <>
            <p>
              {page.data.sequence - page.data.through} retained · {page.data.through} pruned · {page.data.events.length} shown
            </p>
            {!page.data.events.length && <p>No matching events.</p>}
            {page.data.events.map(e => (
              <details key={e.sequence} style={{ overflowWrap: 'anywhere' }}>
                <summary style={{ cursor: 'pointer' }}>
                  #{e.sequence} · {new Date(e.timestamp).toLocaleString()} · {e.action} · {e.resource} · {e.channel}
                </summary>
                <p>
                  Actor {e.actorId ?? 'Initial setup'} · Resource {e.resourceId ?? e.resource}
                </p>
                <p>Correlation ID {e.correlationId}</p>
                <pre style={{ whiteSpace: 'pre-wrap', fontSize: 12 }}>{JSON.stringify({ before: e.before, after: e.after }, null, 2)}</pre>
              </details>
            ))}
            <div className="row" style={{ gap: 8 }}>
              {cursor && (
                <button
                  className="btn btn-secondary"
                  onClick={() => {
                    setCursor(undefined);
                    exportRows.reset();
                  }}
                >
                  Newest
                </button>
              )}
              {page.data.next && (
                <button
                  className="btn btn-secondary"
                  onClick={() => {
                    setCursor(page.data.next!);
                    exportRows.reset();
                  }}
                >
                  Older events
                </button>
              )}
            </div>
            {session?.user.role.key === 'owner' && (
              <AuditRetention
                refresh={() => {
                  setCursor(undefined);
                  verify.reset();
                  void page.refetch();
                }}
              />
            )}
          </>
        )}
      </div>
    </section>
  );
}

function AuditRetention({ refresh }: { refresh: () => void }) {
  const [date, setDate] = useState('');
  const retention = useMutation({
    mutationFn: (checkpoint: AuditCheckpoint | null) =>
      apiFetch<{ count: number; dryRun: boolean; checkpoint: AuditCheckpoint }>(base + 'retention', {
        method: 'POST',
        body: JSON.stringify({ cutoff: date + 'T00:00:00.000Z', ...(checkpoint ? { confirm: 'PRUNE', checkpoint } : {}) }),
      }),
    onSuccess: data => {
      if (!data.dryRun) refresh();
    },
  });
  const result = retention.data;
  return (
    <details>
      <summary style={{ cursor: 'pointer' }}>Owner retention controls</summary>
      <p>Audit history stays until you prune it. This affects the entire workspace regardless of filters. Keep at least 24 hours. Save your export first.</p>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <label>
          Before midnight UTC{' '}
          <input
            type="date"
            className="input"
            disabled={retention.isPending}
            value={date}
            onChange={e => {
              setDate(e.target.value);
              retention.reset();
            }}
          />
        </label>
        <button className="btn btn-secondary" disabled={!date || retention.isPending} onClick={() => retention.mutate(null)}>
          Preview retention
        </button>
        {result && (
          <span role="status">
            {result.count} events {result.dryRun ? 'eligible' : 'pruned'}
          </span>
        )}
        {result?.dryRun && result.count > 0 && (
          <button className="btn btn-danger" onClick={() => retention.mutate(result.checkpoint)}>
            Permanently prune {result.count} events
          </button>
        )}
        {retention.error && <span role="alert">{retention.error.message}</span>}
      </div>
    </details>
  );
}

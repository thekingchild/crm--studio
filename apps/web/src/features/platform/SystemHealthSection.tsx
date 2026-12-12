import { useQuery } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import type { HealthService, SystemHealthDto } from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';

const services = {
  postgres: ['PostgreSQL', 'Saving and reading workspace data can fail. Check the database service and API connection.'],
  redis: ['Redis', 'Queued jobs and live updates may stall. Check Redis connectivity from the API and worker.'],
  gotenberg: ['Gotenberg', 'PDF generation and attached invoices may fail. Check the renderer service and its configured URL.'],
  storage: ['File storage', 'File uploads and downloads may fail. Check available space, permissions and storage configuration.'],
  worker: ['Background worker', 'Scheduled backups and queued notifications may be delayed. Check the worker process and its Redis connection.'],
  email: ['Outgoing email', 'Check the workspace sender configuration and delivery history. No test email is sent.'],
} satisfies Record<HealthService, [string, string]>;

export default function SystemHealthSection() {
  const { session } = useAuth();
  const query = useQuery({
    queryKey: ['system-health', session?.workspace.id],
    queryFn: () => apiFetch<SystemHealthDto>('/api/v1/system/health', { signal: AbortSignal.timeout(8000) }),
    retry: false,
    refetchOnWindowFocus: false,
    gcTime: 0,
  });
  return (
    <div className="col" style={{ gap: 16 }}>
      <div className="row" style={{ flexWrap: 'wrap', gap: 12, justifyContent: 'space-between' }}>
        <div>
          <h1>System health</h1>
          <p className="muted" role="status">
            {query.isFetching ? 'Checking services…' : query.data ? 'Last checked ' + new Date(query.data.checkedAt).toLocaleString() : 'No results available'}
          </p>
        </div>
        <button type="button" className="btn btn-secondary" onClick={() => void query.refetch()} disabled={query.isFetching}>
          <RefreshCw size={14} /> Refresh
        </button>
      </div>
      {query.isError && <div role="alert">Could not refresh system health. Check your connection and try again.</div>}
      {query.data && !query.isError && (
        <div className="grid2" style={{ gap: 12 }}>
          {(Object.keys(services) as HealthService[]).map(key => {
            const [name, remedy] = services[key];
            const { status, observedAt } = query.data.services[key];
            const detail = key === 'worker' ? 'Last heartbeat' : key === 'email' ? 'Last successful send' : 'Last check';
            return (
              <section key={key} className="panel col" style={{ padding: 16, gap: 8 }}>
                <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                  <strong>{name}</strong>
                  <span className={`badge ${status === 'healthy' ? 'green' : status === 'degraded' ? 'red' : 'amber'}`}>{status}</span>
                </div>
                <div className="muted" style={{ fontSize: 12 }}>
                  {detail} · {observedAt ? new Date(observedAt).toLocaleString() : 'No record'}
                </div>
                {status !== 'healthy' && <div style={{ fontSize: 13 }}>{remedy}</div>}
                {key === 'email' && <a href="/settings/notifications">Email settings and delivery logs</a>}
                {key === 'worker' && <a href="/settings/backup">Review backup schedule</a>}
                {status !== 'healthy' && key !== 'email' && (
                  <details>
                    <summary style={{ cursor: 'pointer' }}>Troubleshooting</summary>
                    <p>Check the {name} service logs at the time shown. Confirm the service is running, then refresh this page after correcting the issue.</p>
                  </details>
                )}
              </section>
            );
          })}
        </div>
      )}
      <small className="muted">
        A heartbeat older than 90 seconds is stale. Email reflects recorded activity over 24 hours. A quiet mailbox can be healthy even without recent sends.
      </small>
    </div>
  );
}

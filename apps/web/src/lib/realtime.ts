import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { queryKeys } from './queryKeys.js';

export interface RealtimeUpdateEvent {
  id: string;
  workspaceId: string;
  channel: 'dashboard' | 'pm' | 'crm' | 'billing' | 'payments' | 'engagement' | 'helpdesk' | 'notifications' | 'files';
  action: string;
  actorId: string | null;
  path: string;
  timestamp: string;
}

const CHANNEL_QUERY_PREFIXES: Record<RealtimeUpdateEvent['channel'], ReadonlyArray<readonly string[]>> = {
  dashboard: [queryKeys.reports.all],
  pm: [queryKeys.workspace.bootstrap, queryKeys.workspace.taskComments(), queryKeys.notifications.all],
  crm: [
    ['sales'],
    ['global-search'],
    queryKeys.crm.customers,
    queryKeys.crm.customer360(),
    queryKeys.crm.leadsPipeline,
    queryKeys.crm.expenses,
    queryKeys.crm.timeEntries,
    queryKeys.crm.projectFinancials,
  ],
  billing: [queryKeys.billing.all, queryKeys.crm.customer360(), queryKeys.crm.projectFinancials, queryKeys.reports.all, queryKeys.notifications.all],
  payments: [queryKeys.payments.all, queryKeys.billing.all, queryKeys.crm.customer360(), queryKeys.reports.all, queryKeys.notifications.all],
  engagement: [queryKeys.engagement.proposals, queryKeys.engagement.contracts, queryKeys.engagement.projectDiscussions, queryKeys.crm.customer360()],
  helpdesk: [queryKeys.helpdesk.all, queryKeys.helpdesk.staffTickets, queryKeys.helpdesk.kb, queryKeys.notifications.all],
  notifications: [queryKeys.workspace.bootstrap, queryKeys.notifications.all],
  files: [queryKeys.files.all, queryKeys.workspace.bootstrap],
};

/**
 * Connects to `/api/v1/events/stream` via Server-Sent Events (SSE) and automatically
 * invalidates matching TanStack Query caches whenever any teammate or background job
 * mutates data in the workspace. Re-syncs stale caches when recovering from reconnect or tab wake.
 */
export function useRealtimeSync(enabled: boolean): { connected: boolean; lastEventAt: string | null } {
  const qc = useQueryClient();
  const [connected, setConnected] = useState(false);
  const [lastEventAt, setLastEventAt] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') {
      setConnected(false);
      return;
    }

    let hasConnectedOnce = false;
    const es = new EventSource('/api/v1/events/stream', { withCredentials: true });

    const refreshAccess = () => {
      void qc.invalidateQueries({ queryKey: ['record-access'] });
      for (const key of ['crm-customers', 'crm-customer-360', 'crm-leads-pipeline', 'sales', 'global-search', 'dashboard'])
        void qc.resetQueries({ queryKey: [key] });
    };
    const onConnected = () => {
      setConnected(true);
      // On reconnect after a drop, refresh active queries so missed events are reconciled
      if (hasConnectedOnce) {
        refreshAccess();
        void qc.invalidateQueries({ queryKey: queryKeys.workspace.bootstrap });
        void qc.invalidateQueries({ queryKey: queryKeys.helpdesk.all });
        void qc.invalidateQueries({ queryKey: queryKeys.notifications.all });
      }
      hasConnectedOnce = true;
    };
    const onError = () => setConnected(false);
    const onUpdate = (e: MessageEvent) => {
      try {
        const evt = JSON.parse(String(e.data)) as RealtimeUpdateEvent;
        setLastEventAt(evt.timestamp);
        if (evt.path === '/api/v1/record-access') {
          refreshAccess();
          void qc.invalidateQueries({ queryKey: queryKeys.workspace.bootstrap });
          return;
        }
        if (evt.channel === 'dashboard' || /^\/api\/v1\/(members|teams)(?:\/|$)/.test(evt.path)) {
          void qc.resetQueries({ queryKey: ['dashboard'] });
          if (evt.channel === 'dashboard') void qc.invalidateQueries({ queryKey: queryKeys.workspace.bootstrap });
        } else if (evt.channel !== 'notifications' && evt.channel !== 'files') {
          void qc.invalidateQueries({ queryKey: ['dashboard', 'summary'] });
        }
        const prefixes = CHANNEL_QUERY_PREFIXES[evt.channel] ?? [queryKeys.workspace.bootstrap];
        for (const key of prefixes) {
          void qc.invalidateQueries({ queryKey: key });
        }
      } catch {
        /* ignore malformed event */
      }
    };

    es.addEventListener('connected', onConnected);
    es.addEventListener('update', onUpdate);
    es.onerror = onError;

    return () => {
      es.removeEventListener('connected', onConnected);
      es.removeEventListener('update', onUpdate);
      es.close();
      setConnected(false);
    };
  }, [enabled, qc]);

  return { connected, lastEventAt };
}

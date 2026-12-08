import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

export interface RealtimeUpdateEvent {
  id: string;
  workspaceId: string;
  channel: 'pm' | 'crm' | 'billing' | 'payments' | 'engagement' | 'helpdesk' | 'notifications' | 'files';
  action: string;
  actorId: string | null;
  path: string;
  timestamp: string;
}

const CHANNEL_QUERY_PREFIXES: Record<RealtimeUpdateEvent['channel'], string[][]> = {
  pm: [['workspace'], ['task-comments']],
  crm: [['crm-customers'], ['crm-customer-360'], ['crm-leads-pipeline'], ['crm-expenses'], ['crm-time-entries'], ['crm-project-financials']],
  billing: [['billing'], ['invoices'], ['estimates']],
  payments: [['payments'], ['billing']],
  engagement: [['proposals'], ['contracts'], ['project-discussions']],
  helpdesk: [['helpdesk'], ['staff-tickets']],
  notifications: [['workspace'], ['notifications']],
  files: [['files'], ['workspace']],
};

/**
 * Connects to `/api/v1/events/stream` via Server-Sent Events (SSE) and automatically
 * invalidates matching TanStack Query caches whenever any teammate or background job
 * mutates data in the workspace.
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

    const es = new EventSource('/api/v1/events/stream', { withCredentials: true });

    const onConnected = () => setConnected(true);
    const onError = () => setConnected(false);
    const onUpdate = (e: MessageEvent) => {
      try {
        const evt = JSON.parse(String(e.data)) as RealtimeUpdateEvent;
        setLastEventAt(evt.timestamp);
        const prefixes = CHANNEL_QUERY_PREFIXES[evt.channel] ?? [['workspace']];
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

import { EventEmitter } from 'node:events';

export type RealtimeChannel = 'pm' | 'crm' | 'billing' | 'payments' | 'engagement' | 'helpdesk' | 'notifications' | 'files';

export interface RealtimeWorkspaceEvent {
  id: string;
  workspaceId: string;
  channel: RealtimeChannel;
  action: string;
  actorId: string | null;
  path: string;
  timestamp: string;
}

type Listener = (event: RealtimeWorkspaceEvent) => void;

/**
 * Workspace-scoped real-time event bus powering Server-Sent Events (SSE) push sync.
 */
export class RealtimeEventBus {
  private readonly emitter = new EventEmitter();
  private seq = 0;

  constructor() {
    this.emitter.setMaxListeners(500);
  }

  publish(input: Omit<RealtimeWorkspaceEvent, 'id' | 'timestamp'>): RealtimeWorkspaceEvent {
    const event: RealtimeWorkspaceEvent = {
      ...input,
      id: `evt_${Date.now()}_${++this.seq}`,
      timestamp: new Date().toISOString(),
    };
    this.emitter.emit(`ws:${input.workspaceId}`, event);
    return event;
  }

  subscribe(workspaceId: string, listener: Listener): () => void {
    const topic = `ws:${workspaceId}`;
    this.emitter.on(topic, listener);
    return () => {
      this.emitter.off(topic, listener);
    };
  }

  listenerCount(workspaceId: string): number {
    return this.emitter.listenerCount(`ws:${workspaceId}`);
  }
}

export function inferRealtimeChannel(apiPath: string): RealtimeChannel | null {
  if (
    apiPath.startsWith('/api/v1/projects') ||
    apiPath.startsWith('/api/v1/tasks') ||
    apiPath.startsWith('/api/v1/workspace') ||
    apiPath.startsWith('/api/v1/notifications') ||
    apiPath.startsWith('/api/v1/teams') ||
    apiPath.startsWith('/api/v1/members')
  ) {
    return 'pm';
  }
  if (
    apiPath.startsWith('/api/v1/customers') ||
    apiPath.startsWith('/api/v1/leads') ||
    apiPath.startsWith('/api/v1/expenses') ||
    apiPath.startsWith('/api/v1/time-entries') ||
    apiPath.startsWith('/api/v1/data/import')
  ) {
    return 'crm';
  }
  if (
    apiPath.startsWith('/api/v1/invoices') ||
    apiPath.startsWith('/api/v1/estimates') ||
    apiPath.startsWith('/api/v1/credit-notes') ||
    apiPath.startsWith('/api/v1/billing')
  ) {
    return 'billing';
  }
  if (apiPath.startsWith('/api/v1/payments')) {
    return 'payments';
  }
  if (apiPath.startsWith('/api/v1/proposals') || apiPath.startsWith('/api/v1/contracts')) {
    return 'engagement';
  }
  if (apiPath.startsWith('/api/v1/tickets') || apiPath.startsWith('/api/v1/kb')) {
    return 'helpdesk';
  }
  if (apiPath.startsWith('/api/v1/files')) {
    return 'files';
  }
  return null;
}

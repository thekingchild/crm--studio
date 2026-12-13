import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { parseQueueRedisUrl, REALTIME_REDIS_CHANNEL_PREFIX } from '@crm-studio/shared';
import { Redis } from 'ioredis';

export type RealtimeChannel = 'dashboard' | 'pm' | 'crm' | 'billing' | 'payments' | 'engagement' | 'helpdesk' | 'notifications' | 'files';

export interface RealtimeWorkspaceEvent {
  id: string;
  workspaceId: string;
  channel: RealtimeChannel;
  action: string;
  actorId: string | null;
  path: string;
  timestamp: string;
  originInstanceId?: string;
}

type Listener = (event: RealtimeWorkspaceEvent) => void;

const RING_BUFFER_SIZE = 100;

export interface RealtimeEventBusOptions {
  /** Optional Redis connection URL to enable multi-replica & worker Pub/Sub fan-out. */
  redisUrl?: string;
  /** Optional injected Redis publisher/subscriber pair for deterministic tests. */
  publisher?: Pick<Redis, 'publish' | 'status' | 'disconnect'>;
  subscriber?: Pick<Redis, 'psubscribe' | 'on' | 'disconnect'>;
  instanceId?: string;
}

/**
 * Workspace-scoped real-time event bus powering Server-Sent Events (SSE) push sync.
 * Supports Redis Pub/Sub fan-out across API replicas and background workers, plus a
 * per-workspace ring buffer for `Last-Event-ID` reconnect replay.
 */
export class RealtimeEventBus {
  private readonly emitter = new EventEmitter();
  private readonly ringBuffers = new Map<string, RealtimeWorkspaceEvent[]>();
  private readonly instanceId: string;
  private publisher: Pick<Redis, 'publish' | 'status' | 'disconnect'> | null = null;
  private subscriber: Pick<Redis, 'psubscribe' | 'on' | 'disconnect'> | null = null;
  private seq = 0;

  constructor(opts: RealtimeEventBusOptions = {}) {
    this.emitter.setMaxListeners(500);
    this.instanceId = opts.instanceId ?? randomUUID();

    if (opts.publisher || opts.subscriber) {
      this.publisher = opts.publisher ?? null;
      this.subscriber = opts.subscriber ?? null;
      this.attachSubscriber();
    } else if (opts.redisUrl) {
      const redisOpts = {
        ...parseQueueRedisUrl(opts.redisUrl),
        maxRetriesPerRequest: 1,
        connectTimeout: 2500,
        enableOfflineQueue: false,
        retryStrategy: (times: number) => Math.min(times * 250, 5000),
      };
      const pub = new Redis(redisOpts);
      const sub = new Redis({
        ...redisOpts,
        enableOfflineQueue: true,
      });
      pub.on('error', () => {
        /* Handled gracefully when Redis is unavailable */
      });
      sub.on('error', () => {
        /* Handled gracefully when Redis is unavailable */
      });
      this.publisher = pub;
      this.subscriber = sub;
      this.attachSubscriber();
    }
  }

  private attachSubscriber(): void {
    if (!this.subscriber) return;
    void this.subscriber.psubscribe(`${REALTIME_REDIS_CHANNEL_PREFIX}*`).catch(() => {
      /* Retry handled by ioredis */
    });
    this.subscriber.on('pmessage', (_pattern: string, _channel: string, rawMessage: string) => {
      try {
        const parsed = JSON.parse(rawMessage) as RealtimeWorkspaceEvent;
        if (!parsed?.workspaceId || !parsed?.id) return;
        // Deduplicate events already emitted locally by this replica
        if (parsed.originInstanceId === this.instanceId) return;
        this.recordAndEmitLocal(parsed);
      } catch {
        /* ignore malformed pubsub message */
      }
    });
  }

  private recordAndEmitLocal(event: RealtimeWorkspaceEvent): void {
    let ring = this.ringBuffers.get(event.workspaceId);
    if (!ring) {
      ring = [];
      this.ringBuffers.set(event.workspaceId, ring);
    }
    ring.push(event);
    if (ring.length > RING_BUFFER_SIZE) {
      ring.splice(0, ring.length - RING_BUFFER_SIZE);
    }
    this.emitter.emit(`ws:${event.workspaceId}`, event);
  }

  publish(input: Omit<RealtimeWorkspaceEvent, 'id' | 'timestamp' | 'originInstanceId'>): RealtimeWorkspaceEvent {
    const event: RealtimeWorkspaceEvent = {
      ...input,
      id: `evt_${Date.now()}_${++this.seq}`,
      timestamp: new Date().toISOString(),
      originInstanceId: this.instanceId,
    };

    // Always emit locally with zero latency
    this.recordAndEmitLocal(event);

    // Fan out to sibling API replicas via Redis Pub/Sub when connected
    if (this.publisher && this.publisher.status === 'ready') {
      void this.publisher.publish(`${REALTIME_REDIS_CHANNEL_PREFIX}${event.workspaceId}`, JSON.stringify(event)).catch(() => {
        /* Local emit already succeeded */
      });
    }

    return event;
  }

  /**
   * Returns buffered events emitted strictly after `lastEventId` for SSE `Last-Event-ID` reconnect replay.
   */
  getEventsSince(workspaceId: string, lastEventId: string): RealtimeWorkspaceEvent[] {
    if (!lastEventId) return [];
    const ring = this.ringBuffers.get(workspaceId);
    if (!ring || ring.length === 0) return [];
    const idx = ring.findIndex(e => e.id === lastEventId);
    if (idx === -1) return [];
    return ring.slice(idx + 1);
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

  async close(): Promise<void> {
    this.publisher?.disconnect();
    this.subscriber?.disconnect();
    this.publisher = null;
    this.subscriber = null;
  }
}

export function inferRealtimeChannel(apiPath: string): RealtimeChannel | null {
  if (/^\/api\/v1\/(roles|dashboard\/templates|reports\/custom\/saved)(?:\/|$)/.test(apiPath)) return 'dashboard';
  if (apiPath.startsWith('/api/v1/notifications')) {
    return 'notifications';
  }
  if (
    apiPath.startsWith('/api/v1/projects') ||
    apiPath.startsWith('/api/v1/tasks') ||
    apiPath.startsWith('/api/v1/workspace') ||
    apiPath.startsWith('/api/v1/teams') ||
    apiPath.startsWith('/api/v1/members')
  ) {
    return 'pm';
  }
  if (
    apiPath.startsWith('/api/v1/customers') ||
    apiPath.startsWith('/api/v1/record-access') ||
    apiPath.startsWith('/api/v1/sales/') ||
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

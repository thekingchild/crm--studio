import { Queue, QueueEvents, type ConnectionOptions } from 'bullmq';
import type { Env } from '../config/env.js';
import type { MigrationQueueDispatcher } from '../routes/migrations.js';
import type { NotificationQueueDispatcher } from './notification-service.js';
import type { WebhookQueueDispatcher } from './webhook-dispatcher.js';

export const BULLMQ_QUEUE_NAMES = {
  EMAIL: 'crm-email',
  WHATSAPP: 'crm-whatsapp',
  PDF: 'crm-pdf',
  HELPDESK: 'crm-helpdesk',
  WEBHOOKS: 'crm-webhooks',
  MIGRATIONS: 'crm-migrations',
} as const;

export interface ImapSyncTriggerResult {
  queued: boolean;
  completed: boolean;
  jobId?: string;
  workspacesChecked?: number;
  messagesProcessed?: number;
  ticketsCreated?: number;
  repliesAdded?: number;
  unmatchedSkipped?: number;
  errors?: string[];
  message: string;
}

export interface HelpdeskQueueDispatcher {
  triggerImapPoll(params: { workspaceId: string; departmentId?: string }): Promise<ImapSyncTriggerResult>;
}

export function parseRedisConnectionOptions(redisUrl: string): ConnectionOptions {
  const parsed = new URL(redisUrl);
  const dbPath = parsed.pathname.replace(/^\//, '');
  const db = dbPath ? Number.parseInt(dbPath, 10) : 0;
  return {
    host: parsed.hostname || '127.0.0.1',
    port: parsed.port ? Number.parseInt(parsed.port, 10) : 6379,
    username: parsed.username ? decodeURIComponent(parsed.username) : undefined,
    password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
    db: Number.isFinite(db) ? db : 0,
    tls: parsed.protocol === 'rediss:' ? {} : undefined,
    maxRetriesPerRequest: null,
    enableOfflineQueue: false,
    retryStrategy: (times: number) => Math.min(times * 250, 5000),
  };
}

export interface BullMqRuntimeDispatchers {
  notificationQueueDispatcher: NotificationQueueDispatcher;
  webhookQueueDispatcher: WebhookQueueDispatcher;
  migrationQueueDispatcher: MigrationQueueDispatcher;
  helpdeskQueueDispatcher: HelpdeskQueueDispatcher;
  close: () => Promise<void>;
}

/**
 * Instantiates real BullMQ Queue producers for Email, WhatsApp, Helpdesk IMAP, Outgoing Webhooks,
 * and PerfexCRM Migrations so `apps/api` offloads async work to `apps/worker`.
 */
export function createBullMqDispatchers(env: Env): BullMqRuntimeDispatchers {
  const connection = parseRedisConnectionOptions(env.REDIS_URL);

  const emailQueue = new Queue(BULLMQ_QUEUE_NAMES.EMAIL, { connection });
  const whatsappQueue = new Queue(BULLMQ_QUEUE_NAMES.WHATSAPP, { connection });
  const helpdeskQueue = new Queue(BULLMQ_QUEUE_NAMES.HELPDESK, { connection });
  const helpdeskEvents = new QueueEvents(BULLMQ_QUEUE_NAMES.HELPDESK, { connection });
  const webhooksQueue = new Queue(BULLMQ_QUEUE_NAMES.WEBHOOKS, { connection });
  const migrationsQueue = new Queue(BULLMQ_QUEUE_NAMES.MIGRATIONS, { connection });

  for (const q of [emailQueue, whatsappQueue, helpdeskQueue, webhooksQueue, migrationsQueue]) {
    q.on('error', () => {
      /* Handled gracefully when Redis is unavailable */
    });
  }
  helpdeskEvents.on('error', () => {
    /* Handled gracefully when Redis is unavailable */
  });

  const notificationQueueDispatcher: NotificationQueueDispatcher = {
    async enqueue(queue, jobName, data) {
      const target = queue === 'whatsapp' ? whatsappQueue : emailQueue;
      await target.add(jobName, data, {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5_000 },
        removeOnComplete: 500,
        removeOnFail: 1000,
      });
    },
  };

  const webhookQueueDispatcher: WebhookQueueDispatcher = {
    async enqueueWebhookDelivery(workspaceId, deliveryId) {
      await webhooksQueue.add(
        'webhooks:deliver',
        { workspaceId, deliveryId },
        {
          attempts: 5,
          backoff: { type: 'exponential', delay: 15_000 },
          removeOnComplete: 500,
          removeOnFail: 2000,
        },
      );
    },
  };

  const migrationQueueDispatcher: MigrationQueueDispatcher = {
    async enqueuePerfexMigration(payload) {
      const job = await migrationsQueue.add(
        'migrations:perfex-run',
        {
          workspaceId: payload.workspaceId,
          actorId: payload.actorId,
          sourceType: payload.input.sourceType,
          sqlContent: payload.input.sqlContent,
          tablePrefix: payload.input.tablePrefix,
          fileName: payload.input.fileName ?? null,
          uploadsZipBase64: payload.input.uploadsZipBase64 ?? null,
        },
        {
          attempts: 1,
          removeOnComplete: 100,
          removeOnFail: 100,
        },
      );
      return { queued: true, queueJobId: job.id };
    },
  };

  const helpdeskQueueDispatcher: HelpdeskQueueDispatcher = {
    async triggerImapPoll(params) {
      const job = await helpdeskQueue.add(
        'helpdesk:poll-imap',
        {
          workspaceId: params.workspaceId,
          ...(params.departmentId ? { departmentId: params.departmentId } : {}),
        },
        {
          attempts: 1,
          removeOnComplete: 50,
          removeOnFail: 100,
        },
      );
      try {
        const res = (await job.waitUntilFinished(helpdeskEvents, 25_000)) as {
          workspacesChecked?: number;
          messagesProcessed?: number;
          ticketsCreated?: number;
          repliesAdded?: number;
          unmatchedSkipped?: number;
          errors?: string[];
        };
        const created = res.ticketsCreated ?? 0;
        const replies = res.repliesAdded ?? 0;
        const processed = res.messagesProcessed ?? 0;
        const skipped = res.unmatchedSkipped ?? 0;
        const errs = res.errors ?? [];
        const summary = errs.length
          ? `Sync finished with errors: ${errs.join('; ')}`
          : processed === 0
            ? 'Connected and checked mailbox — 0 unread (Unseen) emails found.'
            : `Synced ${processed} unread email${processed === 1 ? '' : 's'}: ${created} ticket${created === 1 ? '' : 's'} created, ${replies} repl${replies === 1 ? 'y' : 'ies'} added${skipped > 0 ? `, ${skipped} automated/self skipped` : ''}.`;
        return {
          queued: true,
          completed: true,
          jobId: job.id,
          workspacesChecked: res.workspacesChecked ?? 0,
          messagesProcessed: processed,
          ticketsCreated: created,
          repliesAdded: replies,
          unmatchedSkipped: skipped,
          errors: errs,
          message: summary,
        };
      } catch {
        return {
          queued: true,
          completed: false,
          jobId: job.id,
          message: 'IMAP sync job queued in background worker. Refresh in a few seconds if new unread emails exist.',
        };
      }
    },
  };

  return {
    notificationQueueDispatcher,
    webhookQueueDispatcher,
    migrationQueueDispatcher,
    helpdeskQueueDispatcher,
    async close() {
      await Promise.allSettled([
        emailQueue.close(),
        whatsappQueue.close(),
        helpdeskQueue.close(),
        helpdeskEvents.close(),
        webhooksQueue.close(),
        migrationsQueue.close(),
      ]);
    },
  };
}

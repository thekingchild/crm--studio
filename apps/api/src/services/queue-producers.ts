import { Queue, type ConnectionOptions } from 'bullmq';
import type { Env } from '../config/env.js';
import type { MigrationQueueDispatcher } from '../routes/migrations.js';
import type { NotificationQueueDispatcher } from './notification-service.js';
import type { WebhookQueueDispatcher } from './webhook-dispatcher.js';

export const BULLMQ_QUEUE_NAMES = {
  EMAIL: 'crm-email',
  WHATSAPP: 'crm-whatsapp',
  PDF: 'crm-pdf',
  WEBHOOKS: 'crm-webhooks',
  MIGRATIONS: 'crm-migrations',
} as const;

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
  close: () => Promise<void>;
}

/**
 * Instantiates real BullMQ Queue producers for Email, WhatsApp, Outgoing Webhooks,
 * and PerfexCRM Migrations so `apps/api` offloads async work to `apps/worker`.
 */
export function createBullMqDispatchers(env: Env): BullMqRuntimeDispatchers {
  const connection = parseRedisConnectionOptions(env.REDIS_URL);

  const emailQueue = new Queue(BULLMQ_QUEUE_NAMES.EMAIL, { connection });
  const whatsappQueue = new Queue(BULLMQ_QUEUE_NAMES.WHATSAPP, { connection });
  const webhooksQueue = new Queue(BULLMQ_QUEUE_NAMES.WEBHOOKS, { connection });
  const migrationsQueue = new Queue(BULLMQ_QUEUE_NAMES.MIGRATIONS, { connection });

  for (const q of [emailQueue, whatsappQueue, webhooksQueue, migrationsQueue]) {
    q.on('error', () => {
      /* Handled gracefully when Redis is unavailable */
    });
  }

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

  return {
    notificationQueueDispatcher,
    webhookQueueDispatcher,
    migrationQueueDispatcher,
    async close() {
      await Promise.allSettled([emailQueue.close(), whatsappQueue.close(), webhooksQueue.close(), migrationsQueue.close()]);
    },
  };
}

import { Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';

export const QUEUE_NAMES = {
  EMAIL: 'crm-email',
  WHATSAPP: 'crm-whatsapp',
  PDF: 'crm-pdf',
  BILLING: 'crm-billing',
  MIGRATIONS: 'crm-migrations',
} as const;

const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
const connection = new Redis(redisUrl, { maxRetriesPerRequest: null });

async function handleJob(queueName: string, job: Job) {
  console.log(`[crm-studio/worker] Processing ${queueName}:${job.name} (id=${job.id})`);
  return { processedAt: new Date().toISOString() };
}

const workers = Object.values(QUEUE_NAMES).map(name => {
  const worker = new Worker(name, job => handleJob(name, job), {
    connection,
    concurrency: 5,
  });
  worker.on('failed', (job, err) => {
    console.error(`[crm-studio/worker] Job failed in ${name} (id=${job?.id}):`, err.message);
  });
  return worker;
});

console.log(`[crm-studio/worker] Started ${workers.length} BullMQ workers connected to ${redisUrl}`);

async function shutdown(signal: string) {
  console.log(`[crm-studio/worker] Received ${signal}, closing workers...`);
  await Promise.all(workers.map(w => w.close()));
  connection.disconnect();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

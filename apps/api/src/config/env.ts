import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_NAME: z.string().default('CRM Studio'),
  APP_URL: z.string().url().default('http://localhost:5173'),
  API_PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().default('postgresql://crmstudio:crmstudio_dev_pass@localhost:5432/crmstudio'),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  GOTENBERG_URL: z.string().default('http://localhost:3000'),
  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  STORAGE_LOCAL_DIR: z.string().default('./uploads'),
  S3_ENDPOINT: z.string().optional(),
  S3_BUCKET: z.string().optional(),
  SESSION_SECRET: z.string().default('dev-session-secret-change-in-production'),
  ENCRYPTION_KEY: z.string().default('dev-encryption-key-change-in-production'),
});

export type Env = z.infer<typeof envSchema>;

export function loadEnv(raw: Record<string, string | undefined> = process.env): Env {
  return envSchema.parse(raw);
}

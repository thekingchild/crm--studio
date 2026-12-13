import { z } from 'zod';

const booleanEnv = z.union([z.boolean(), z.string()]).transform(v => (typeof v === 'boolean' ? v : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase())));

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
  S3_REGION: z.string().default('auto'),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  BACKUP_S3_BUCKET: z.string().optional(),
  BACKUP_S3_ENDPOINT: z.string().optional(),
  BACKUP_S3_REGION: z.string().default('auto'),
  BACKUP_S3_ACCESS_KEY_ID: z.string().optional(),
  BACKUP_S3_SECRET_ACCESS_KEY: z.string().optional(),
  BACKUP_S3_PREFIX: z
    .string()
    .regex(/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/)
    .default('crm-studio'),
  BACKUP_S3_FORCE_PATH_STYLE: z.preprocess(value => (value === '' ? undefined : value), booleanEnv.optional()),
  BACKUP_S3_ALLOW_HTTP: booleanEnv.optional(),
  S3_PUBLIC_BASE_URL: z.string().optional(),
  MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(200).default(25),
  PAYSTACK_RENEWALS: booleanEnv.optional(),
  VAPID_PRIVATE_KEY: z.preprocess(
    v => (v === '' ? undefined : v),
    z
      .string()
      .regex(/^[A-Za-z0-9_-]{43}$/)
      .optional(),
  ),
  AUTO_MIGRATE: booleanEnv.optional(),
  STAFF_TRUSTED_PROXIES: z.string().optional(),
  AUDIT_SIGNING_KEY: z.preprocess(value => (value === '' ? undefined : value), z.string().trim().min(32).optional()),
  SESSION_SECRET: z.string().default('dev-session-secret-change-in-production'),
  ENCRYPTION_KEY: z.string().default('dev-encryption-key-change-in-production'),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  TURNSTILE_SITE_KEY: z.string().optional(),
  TURNSTILE_SECRET_KEY: z.string().optional(),
  TURNSTILE_HOSTNAMES: z.string().optional(),
  ALLOW_CUSTOM_JS: booleanEnv.optional(),
  ENABLE_API_DOCS: booleanEnv.optional(),
});

export type Env = z.infer<typeof envSchema>;

export function loadEnv(raw: Record<string, string | undefined> = process.env): Env {
  return envSchema.parse(raw);
}

const WEAK_SECRET_PATTERNS = [/changeme/i, /replace-with/i, /^dev-/i, /example/i, /secret123/i];

/**
 * Refuses to boot in NODE_ENV=production if SESSION_SECRET or ENCRYPTION_KEY are weak or default placeholders.
 */
export function assertProductionSecrets(env: Env): void {
  if (env.NODE_ENV !== 'production') return;

  const check = (name: 'SESSION_SECRET' | 'ENCRYPTION_KEY' | 'AUDIT_SIGNING_KEY', val: string) => {
    if (!val || val.trim().length < 32) {
      throw new Error(`[crm-studio/security] ${name} must be at least 32 characters in production. Generate with: openssl rand -hex 32`);
    }
    for (const pat of WEAK_SECRET_PATTERNS) {
      if (pat.test(val)) {
        throw new Error(
          `[crm-studio/security] ${name} appears to be a default placeholder. Replace it with a strong random secret before running in production.`,
        );
      }
    }
  };

  check('SESSION_SECRET', env.SESSION_SECRET);
  check('ENCRYPTION_KEY', env.ENCRYPTION_KEY);
  if (env.AUDIT_SIGNING_KEY) check('AUDIT_SIGNING_KEY', env.AUDIT_SIGNING_KEY);
}

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_MIGRATIONS_FOLDER = path.resolve(__dirname, '..', 'drizzle');

/**
 * Applies all pending Drizzle SQL migrations cleanly on boot (idempotent via __drizzle_migrations table).
 */
export async function runMigrations(databaseUrl: string, migrationsFolder = DEFAULT_MIGRATIONS_FOLDER): Promise<void> {
  const sql = postgres(databaseUrl, {
    max: 1,
    idle_timeout: 5,
    connect_timeout: 15,
    onnotice: () => {
      /* suppress routine CREATE TABLE IF NOT EXISTS notices */
    },
  });
  try {
    // Serialize concurrent replica startups with a session-level PostgreSQL advisory lock
    await sql`SELECT pg_advisory_lock(hashtext('crm_studio_migrations'))`;
    try {
      const db = drizzle(sql);
      await migrate(db, { migrationsFolder });
    } finally {
      await sql`SELECT pg_advisory_unlock(hashtext('crm_studio_migrations'))`.catch(() => {});
    }
  } finally {
    await sql.end({ timeout: 5 });
  }
}

const entryBase = process.argv[1] ? path.basename(process.argv[1]) : '';
const isEntrypoint = entryBase === 'migrate.js' || entryBase === 'migrate.ts';
if (isEntrypoint && process.env.NODE_ENV !== 'test') {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('[crm-studio/db] DATABASE_URL is required to run migrations.');
    process.exit(1);
  }
  runMigrations(url)
    .then(() => {
      console.log('[crm-studio/db] Migrations applied successfully.');
      process.exit(0);
    })
    .catch(err => {
      console.error('[crm-studio/db] Migration failed:', err);
      process.exit(1);
    });
}

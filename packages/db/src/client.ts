import { sql } from 'drizzle-orm';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema/index.js';

export type DbClient = PostgresJsDatabase<typeof schema>;

export function createDb(connectionString: string) {
  const max = Number.parseInt(process.env.DB_POOL_MAX || '10', 10);
  const idleTimeout = Number.parseInt(process.env.DB_POOL_IDLE_TIMEOUT || '20', 10);
  const connectTimeout = Number.parseInt(process.env.DB_CONNECT_TIMEOUT || '5', 10);
  const maxLifetime = Number.parseInt(process.env.DB_POOL_MAX_LIFETIME || '1800', 10);
  const prepare = process.env.DB_PREPARE !== 'false'; // Set DB_PREPARE=false for PgBouncer transaction pooling

  const queryClient = postgres(connectionString, {
    max: Number.isFinite(max) && max > 0 ? max : 10,
    idle_timeout: Number.isFinite(idleTimeout) && idleTimeout >= 0 ? idleTimeout : 20,
    connect_timeout: Number.isFinite(connectTimeout) && connectTimeout > 0 ? connectTimeout : 5,
    max_lifetime: Number.isFinite(maxLifetime) && maxLifetime > 0 ? maxLifetime : 1800,
    prepare,
  });
  const db = drizzle(queryClient, { schema });
  return { db, queryClient };
}

export async function checkDbHealth(db: DbClient): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  const start = Date.now();
  try {
    await db.execute(sql`SELECT 1`);
    return { ok: true, latencyMs: Date.now() - start };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

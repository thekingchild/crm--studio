import { DrizzleEditorDraftStore } from './services/editor-drafts.js';
import { serve } from '@hono/node-server';
import { runMigrations } from '@crm-studio/db';
import { createApp, createRuntimeDeps } from './app.js';
import { assertProductionSecrets, loadEnv } from './config/env.js';
import { writeStructuredLog } from './lib/logger.js';

const env = loadEnv();
assertProductionSecrets(env);

const shouldAutoMigrate = env.AUTO_MIGRATE ?? env.NODE_ENV === 'production';
if (shouldAutoMigrate) {
  writeStructuredLog('info', 'Running Drizzle PostgreSQL migrations before boot...');
  await runMigrations(env.DATABASE_URL);
  writeStructuredLog('info', 'Database migrations up to date.');
}

const deps = createRuntimeDeps(env);
const app = createApp(deps);
const drafts = new DrizzleEditorDraftStore(deps.db!);
function purgeDrafts() {
  void drafts.purge(new Date()).catch(() => writeStructuredLog('error', 'Editor draft cleanup failed.'));
}
purgeDrafts();
const draftSweep = setInterval(purgeDrafts, 3600000);
draftSweep.unref();

const server = serve({ fetch: app.fetch, port: env.API_PORT }, info => {
  writeStructuredLog('info', `Listening on http://0.0.0.0:${info.port}`, { env: env.NODE_ENV, storage: env.STORAGE_DRIVER });
});

async function shutdown(signal: string) {
  writeStructuredLog('info', `Received ${signal}, shutting down gracefully...`);
  clearInterval(draftSweep);
  server.close();
  await deps.close?.();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

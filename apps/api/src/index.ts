import { serve } from '@hono/node-server';
import { createApp, createRuntimeDeps } from './app.js';
import { loadEnv } from './config/env.js';

const env = loadEnv();
const deps = createRuntimeDeps(env);
const app = createApp(deps);

const server = serve({ fetch: app.fetch, port: env.API_PORT }, info => {
  console.log(`[crm-studio/api] Listening on http://0.0.0.0:${info.port} (${env.NODE_ENV})`);
});

async function shutdown(signal: string) {
  console.log(`[crm-studio/api] Received ${signal}, shutting down...`);
  server.close();
  await deps.close?.();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';

describe('CRM Studio API', () => {
  const env = loadEnv({ NODE_ENV: 'test' });
  const app = createApp({ env });

  it('responds to /health/live with 200 OK', async () => {
    const res = await app.request('/health/live');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; app: string };
    expect(body.status).toBe('ok');
    expect(body.app).toBe('CRM Studio');
  });

  it('responds to /api/v1/meta with CRM Studio capabilities', async () => {
    const res = await app.request('/api/v1/meta');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { name: string; deploymentMode: string; capabilities: { payments: string[] } };
    expect(body.name).toBe('CRM Studio');
    expect(body.deploymentMode).toBe('single');
    expect(body.capabilities.payments).toContain('paystack');
    expect(body.capabilities.payments).toContain('flutterwave');
  });
});

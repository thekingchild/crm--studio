import { randomUUID } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createDb, runMigrations, type DbClient } from '@crm-studio/db';
import { normalizeClientPortalPreferences, normalizeUserPreferences, type DemoSetup } from '@crm-studio/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';

const setup = { workspaceName: 'Host firm', adminName: 'Owner', adminEmail: 'owner@sample.test', password: 'Example-' + randomUUID() };
const cookieOf = (res: Response) => res.headers.get('set-cookie')!.split(';')[0]!;
function fixture(db?: DbClient, dir?: string) {
  const app = createApp({ db, env: loadEnv({ NODE_ENV: 'test', STORAGE_LOCAL_DIR: dir }) });
  const call = (path: string, cookie = '', data?: unknown, method = data ? 'POST' : 'GET', extra: Record<string, string> = {}) =>
    app.request('/api/v1/' + path, {
      method,
      headers: { 'content-type': 'application/json', cookie, ...extra },
      body: JSON.stringify(data),
    });
  const read = async (path: string, cookie = '', data?: unknown, method?: string) => {
    const r = await call(path, cookie, data, method);
    expect(r.ok, path + ' ' + r.status).toBe(true);
    return r.json();
  };
  return { call, read };
}
it('starts private, validates setup and keeps explicit theme and accent overrides', async () => {
  const { call, read } = fixture();
  for (const demo of [
    { scenario: 'insurance', resetMinutes: 0 },
    { scenario: 'oops', resetMinutes: 30 },
    { scenario: 'professional', resetMinutes: 1441 },
  ])
    expect((await call('auth/setup', '', { ...setup, demo })).status).toBe(400);
  const owner = cookieOf(await call('auth/setup', '', setup));
  expect((await call('auth/demo', '', {})).status).toBe(403);
  expect((await read('auth/status')).workspace.demo).toBeUndefined();
  for (const normalize of [normalizeUserPreferences, normalizeClientPortalPreferences]) {
    expect(normalize({})).toMatchObject({ theme: 'system', accent: 'workspace' });
    expect(normalize({ theme: 'light', accent: 'indigo' })).toMatchObject({ theme: 'light', accent: 'indigo' });
  }
  expect((await call('auth/workspace-accent', owner, { accent: 'workspace' }, 'PUT')).status).toBe(400);
  await read('auth/workspace-accent', owner, { accent: 'teal' }, 'PUT');
  expect((await read('auth/status')).workspace.accent).toBe('teal');
  await read('auth/profile', owner, { prefs: { theme: 'dark', accent: 'rose' } }, 'PATCH');
  await read('auth/workspace-accent', owner, { accent: 'blue' }, 'PUT');
  expect(await read('auth/me', owner)).toMatchObject({
    user: { prefs: { accent: 'rose', theme: 'dark' } },
    workspace: { accent: 'blue', brandColor: '#4b5bd6' },
  });
  await read('auth/profile', owner, { prefs: { theme: 'system', accent: 'workspace' } }, 'PATCH');
  expect((await read('auth/me', owner)).user.prefs).toMatchObject({ accent: 'workspace', theme: 'system' });
});

async function exercise(scenario: DemoSetup['scenario'], db?: DbClient) {
  const dir = await mkdtemp(join(tmpdir(), 'studio-demo-'));
  try {
    const { call, read } = fixture(db, dir);
    const init = await call('auth/setup', '', { ...setup, demo: { scenario, resetMinutes: 5 } });
    expect(init.status).toBe(201);
    const owner = cookieOf(init);
    const { workspace, user } = await init.json();
    await read('auth/workspace-accent', owner, { accent: 'violet' }, 'PUT');
    await read('customers', owner, { companyName: 'Host record' });
    const change = { enabled: true, revision: workspace.demo.revision, resetMinutes: 15 };
    expect((await call('auth/setup', '', setup)).status).toBe(409);
    expect((await call('auth/demo', owner, {})).status).toBe(409);
    expect((await call('auth/demo', '', {}, 'POST', { origin: 'https://other.example' })).status).toBe(403);
    const entry = await call('auth/demo', 'crm_studio_session=demo_' + 'a'.repeat(43), {});
    expect(entry.status).toBe(200);
    expect(entry.headers.get('set-cookie')).toContain('HttpOnly');
    const visitor = cookieOf(entry);
    expect(visitor).not.toContain('a'.repeat(43));
    const first = await entry.json();
    expect(first.workspace.id).not.toBe(workspace.id);
    expect(first).toMatchObject({ workspace: { accent: 'violet' }, demoVisitor: { scenario }, user: { role: { key: 'member' } } });
    expect((await read('workspace/bootstrap', visitor)).tasks).toHaveLength(6);
    expect((await read('leads/pipeline', visitor)).leads).toHaveLength(3);
    if (scenario === 'insurance') {
      const register = await read('brokerage/policies', visitor);
      expect(register.policies).toHaveLength(3);
      expect(register.collections).toHaveLength(1);
      expect(register.policies.flatMap((p: { notes: unknown[] }) => p.notes)).toHaveLength(2);
    } else {
      expect((await read('invoices', visitor)).invoices).toHaveLength(2);
      expect((await call('brokerage/policies', visitor)).status).toBe(403);
    }
    expect((await read('auth/me', owner)).workspace.brokerage.status).toBe('off');
    for (const path of [
      'auth/change-password',
      'auth/2fa/setup',
      'files',
      'api-keys',
      'members',
      'backups/run',
      'brokerage/setup',
      'brokerage/delivery',
      'payments',
      'webhooks',
      'auth/internal/report',
    ])
      expect((await call(path, visitor, {})).status, path).toBe(403);
    expect((await call('auth/demo', visitor, change, 'PUT')).status).toBe(403);
    expect((await call('auth/workspace-accent', visitor, { accent: 'rose' }, 'PUT')).status).toBe(403);
    expect((await call('auth/demo', owner, { ...change, resetMinutes: 4 }, 'PUT')).status).toBe(400);
    const { plainTextKey } = await read('api-keys', owner, { name: 'Demo test', scopes: ['customers:read'], rateLimitPerMin: 30 });
    expect((await call('auth/demo', '', change, 'PUT', { 'x-api-key': plainTextKey })).status).toBe(403);
    const { role } = await read('roles', owner, { name: 'Manager', permissions: ['workspace:manage'] });
    const email = 'manager@example.test';
    const { temporaryPassword } = await read('members/invite', owner, { email, name: 'Manager', roleId: role.id });
    const manager = cookieOf(await call('auth/login', '', { email, password: temporaryPassword }));
    expect((await call('auth/demo', manager, change, 'PUT')).status).toBe(403);
    await read('customers', visitor, { companyName: 'Visitor edit' });
    const names = async (cookie: string) => JSON.stringify(await read('customers', cookie));
    expect(await names(visitor)).toContain('Visitor edit');
    expect(await names(visitor)).not.toContain('Host record');
    expect(await names(owner)).not.toContain('Visitor edit');
    const second = cookieOf(await call('auth/demo', '', {}));
    expect(await names(second)).not.toContain('Visitor edit');
    await read('auth/logout', second, {});
    expect((await call('auth/me', second)).status).toBe(401);
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(first.demoVisitor.resetsAt) + 1);
    try {
      expect((await call('customers', visitor, { companyName: 'Late edit' })).status).toBe(409);
      const reset = await read('auth/me', visitor);
      expect(reset.workspace.id).not.toBe(first.workspace.id);
      expect(await names(visitor)).not.toContain('Visitor edit');
      expect(await names(visitor)).toContain('Coastline Logistics');
    } finally {
      now.mockRestore();
    }
    const { demo } = await read('auth/demo', owner, change, 'PUT');
    expect(demo.resetMinutes).toBe(15);
    expect((await call('auth/demo', owner, change, 'PUT')).status).toBe(409);
    expect((await call('auth/me', visitor)).status).toBe(401);
    const renewed = await call('auth/demo', '', {});
    expect(Date.parse((await renewed.json()).demoVisitor.resetsAt) - Date.now()).toBeGreaterThan(14 * 60000);
    const { run } = await read('backups/run', owner, { includeSecrets: false, includeFiles: false });
    const bytes = await (await call('backups/' + run.id + '/download', owner)).arrayBuffer();
    const archived = JSON.parse(gunzipSync(Buffer.from(bytes)).toString()).tables.workspaces[0];
    expect(archived.settingsJson.demo).toBeUndefined();
    expect(archived.settingsJson.accent).toBe('violet');
    await read('auth/demo', owner, { ...change, revision: demo.revision, enabled: false }, 'PUT');
    expect((await call('auth/me', cookieOf(renewed))).status).toBe(401);
    expect((await call('auth/demo', '', {})).status).toBe(403);
    expect((await read('auth/status')).workspace.demo).toBeUndefined();
    expect((await read('auth/me', owner)).user.id).toBe(user.id);
    expect(await names(owner)).toContain('Host record');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
it('isolates, resets and deactivates professional demos', () => exercise('professional'), 30000);
it('isolates, resets and deactivates brokerage demos', () => exercise('insurance'), 30000);
it.skipIf(!process.env.INS01_POSTGRES)(
  'persists host settings with disposable PostgreSQL',
  async () => {
    const url = process.env.INS01_POSTGRES + '/demo_test';
    const { db, queryClient } = createDb(url);
    try {
      await runMigrations(url);
      await exercise('insurance', db);
    } finally {
      await queryClient.end();
    }
  },
  90000,
);

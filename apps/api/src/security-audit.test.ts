import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import type { AuditPage, CreateApiKeyResponseDto } from '@crm-studio/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { AuditConflict, AuditIntegrityError, MemoryAuditStore, SecurityAudit, type AuditActor } from './services/security-audit.js';

const actor = (): AuditActor => ({ workspaceId: randomUUID(), actorId: randomUUID(), channel: 'staff', correlationId: randomUUID() });
const change = {
  action: 'integration',
  resource: 'email',
  after: { enabled: true, body: 'private-message', password: 'private-password', token: 'private-token' },
  secret: 'private-key',
} as const;

it('serializes writes, scopes cursors, strips unapproved fields and detects edits, truncation, rollback and forged checkpoints', async () => {
  const store = new MemoryAuditStore();
  const audit = new SecurityAudit(store, 'test');
  const a = actor(),
    b = actor();
  const ws = a.workspaceId;
  await audit.append(a, change);
  const snapshot = structuredClone(store.chains.get(ws)!);
  await Promise.all([audit.append(a, change), audit.append(a, change), audit.append(b, change)]);
  const page = await audit.read(ws, {}, 2);
  expect(page.events.map(e => e.sequence)).toEqual([3, 2]);
  expect((await audit.read(ws, { beforeSequence: page.next! })).events.map(e => e.sequence)).toEqual([1]);
  expect((await audit.read(ws, { actorId: b.actorId! })).events).toEqual([]);
  const chain = store.chains.get(ws)!;
  expect(JSON.stringify(chain)).not.toContain('private-');
  await expect(audit.read(b.workspaceId, {}, 1, page.checkpoint!)).rejects.toThrow(AuditIntegrityError);
  const original = structuredClone(chain);
  chain.events[0]!.payload = chain.events[0]!.payload.replace('"enabled":true', '"enabled":false');
  await expect(audit.read(ws, { action: 'restore' })).rejects.toThrow(AuditIntegrityError);
  await expect(audit.retain(a, '2000-01-01T00:00:00Z', page.checkpoint!)).rejects.toThrow(AuditIntegrityError);
  store.chains.set(ws, snapshot);
  await expect(audit.read(ws, {}, 1, page.checkpoint!)).rejects.toThrow(AuditIntegrityError);
  store.chains.set(ws, original);
  original.events.pop();
  await expect(audit.read(ws)).rejects.toThrow(AuditIntegrityError);
  snapshot.checkpoint.payload += ' ';
  store.chains.set(ws, snapshot);
  await expect(audit.read(ws)).rejects.toThrow(AuditIntegrityError);
});

it('requires fresh confirmation, retains a signed prefix boundary and detects changes after pruning', async () => {
  let time = '2026-01-01T00:00:00Z';
  const store = new MemoryAuditStore();
  const audit = new SecurityAudit(store, 'test', () => new Date(time));
  const a = actor(),
    ws = a.workspaceId;
  const previous = await audit.append(a, change);
  time = '2026-06-01T00:00:00Z';
  const cutoff = '2026-02-01T00:00:00Z';
  expect((await audit.retain(a, cutoff)).count).toBe(1);
  const current = await audit.append(a, change);
  await expect(audit.retain(a, cutoff, previous)).rejects.toThrow(AuditConflict);
  await expect(audit.retain(a, time, current)).rejects.toThrow(AuditConflict);
  const result = await audit.retain(a, cutoff, current);
  expect(result).toMatchObject({ through: 1, count: 1 });
  const page = await audit.read(ws, {}, 10, previous);
  expect(page.events.map(e => e.sequence)).toEqual([3, 2]);
  expect(page.events[0]).toMatchObject({ actorId: a.actorId, action: 'retention', after: { through: 1, count: 1, cutoff } });
  await audit.append(a, change);
  expect((await audit.read(ws, {}, 1, result.checkpoint!)).sequence).toBe(4);
  store.chains.get(ws)!.events.shift();
  await expect(audit.read(ws)).rejects.toThrow(AuditIntegrityError);
});

it('audits real key changes and exports with safe IDs, staff-only access and owner-only retention', async () => {
  let time = '2026-01-01T00:00:00Z';
  const store = new MemoryAuditStore();
  const securityAudit = new SecurityAudit(store, 'test', () => new Date(time));
  const app = createApp({ env: loadEnv({ NODE_ENV: 'test' }), securityAudit });
  let cookie = '';
  const send = (path: string, body?: unknown, method = body ? 'POST' : 'GET', headers: Record<string, string> = { cookie }) =>
    app.request('/api/v1/' + path, {
      method,
      headers: { ...headers, 'content-type': 'application/json', 'x-request-id': 'private-token' },
      body: JSON.stringify(body),
    });
  const setup = await send('auth/setup', {
    workspaceName: 'Audit Studio',
    defaultCurrency: 'NGN',
    timezone: 'UTC',
    adminName: 'Owner',
    adminEmail: 'owner@example.test',
    password: 'SyntheticFixture-26!',
  });
  cookie = setup.headers.get('set-cookie')!.split(';')[0]!;
  const key = await send('api-keys', { name: 'private-message', scopes: ['workspace:manage', 'customers:read'] });
  const { apiKey, plainTextKey } = (await key.json()) as CreateApiKeyResponseDto;
  const apiHeaders = { 'x-api-key': plainTextKey };
  const root = 'security-audit/';
  expect((await send(root + 'events', undefined, 'GET', apiHeaders)).status).toBe(403);
  expect((await send(root + 'events?workspaceId=' + randomUUID())).status).toBe(400);
  expect((await send('data/export/customers', undefined, 'GET', apiHeaders)).status).toBe(200);
  const patch = await send('api-keys/' + apiKey.id, { scopes: ['customers:read'] }, 'PATCH');
  const read = await send(root + 'events?correlationId=' + patch.headers.get('x-request-id'));
  const page = (await read.json()) as AuditPage;
  expect(page.events).toHaveLength(1);
  expect(page.events[0]).toMatchObject({
    action: 'privilege',
    before: { permissions: ['workspace:manage', 'customers:read'] },
    after: { permissions: ['customers:read'] },
  });
  const exported = await send(root + 'export?channel=api_key');
  expect(exported.headers.get('content-disposition')).toContain('attachment');
  const exportedPage = (await exported.json()) as AuditPage;
  expect(exportedPage.events).toMatchObject([{ actorId: apiKey.id, resource: 'data', action: 'export' }]);
  expect(JSON.stringify(store.chains.get(apiKey.workspaceId))).not.toContain('private-');
  expect(JSON.stringify(store.chains.get(apiKey.workspaceId))).not.toContain(plainTextKey);
  expect((await send(root + 'verify', { checkpoint: page.checkpoint })).status).toBe(200);
  expect((await send(root + 'verify', { checkpoint: { ...page.checkpoint, workspaceId: randomUUID() } })).status).toBe(403);
  time = '2026-05-01T00:00:00Z';
  const cutoff = '2026-02-01T00:00:00Z';
  const preview = (await (await send(root + 'retention', { cutoff })).json()) as { checkpoint: unknown };
  const command = { cutoff, checkpoint: preview.checkpoint, confirm: 'PRUNE' };
  expect((await send(root + 'retention', command, 'POST', apiHeaders)).status).toBe(403);
  expect((await send(root + 'retention', command)).status).toBe(200);
  expect((await send(root + 'retention', command)).status).toBe(409);
  expect(((await (await send(root + 'events')).json()) as AuditPage).events).toMatchObject([{ action: 'retention' }]);
});

it.skipIf(!process.env.AUDIT_TEST_DATABASE_URL)('checks concurrent append, checkpoint persistence and tampering in PostgreSQL', async () => {
  const { createDb } = await import('@crm-studio/db');
  const { DrizzleAuditStore } = await import('./services/security-audit.js');
  const { db, queryClient: sql } = createDb(process.env.AUDIT_TEST_DATABASE_URL!);
  const a = actor(),
    ws = a.workspaceId;
  try {
    const audit = new SecurityAudit(new DrizzleAuditStore(db), 'test', () => new Date('2026-01-01'));
    await Promise.all(Array.from({ length: 12 }, () => audit.append(a, change)));
    const reader = new SecurityAudit(new DrizzleAuditStore(db), 'test', () => new Date('2026-04-01'));
    const page = await reader.read(ws);
    expect(page.sequence).toBe(12);
    const cutoff = '2026-03-01T00:00:00Z';
    expect((await reader.retain(a, cutoff, page.checkpoint!)).count).toBe(12);
    const retained = await reader.read(ws, {}, 50, page.checkpoint!);
    expect(retained.events).toMatchObject([{ action: 'retention', sequence: 13 }]);
    await sql`update security_audit_events set payload='{}' where workspace_id=${ws}`;
    await expect(reader.read(ws)).rejects.toThrow(AuditIntegrityError);
  } finally {
    await sql`delete from security_audit_events where workspace_id=${ws}`;
    await sql`delete from security_audit_checkpoints where workspace_id=${ws}`;
    await sql.end();
  }
});

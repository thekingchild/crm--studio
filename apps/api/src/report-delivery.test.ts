import { createHmac, randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { reportScheduleSchema } from '@crm-studio/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { MemoryAuthStore } from './services/auth-store.js';
import { MemoryPmStore } from './services/pm-store.js';
import { MemoryNotificationStore } from './services/notification-store.js';
import { EmailTransportRegistry, type EmailSendRequest } from './services/email-providers.js';
import { nextReportTime } from './services/report-delivery.js';

const schedule = { timezone: 'Africa/Lagos', time: '09:00', cadence: 'daily', paused: false, format: 'pdf', recipientIds: [randomUUID()] };
const start = new Date('2026-01-05T07:59:00Z');
const due = new Date('2026-01-05T08:00:00Z');
afterEach(() => {
  vi.useRealTimers();
});

it('uses local calendar time across offsets, DST gaps and repeated hours', () => {
  const next = (patch: object, when: Date) => nextReportTime(reportScheduleSchema.parse({ ...schedule, ...patch }), when).toISOString();
  expect(next({}, start)).toBe(due.toISOString());
  expect(next({ cadence: 'weekly', weekday: 1 }, due)).toBe('2026-01-12T08:00:00.000Z');
  expect(next({ cadence: 'monthly', monthDay: 1, timezone: 'Asia/Kathmandu' }, due)).toBe('2026-02-01T03:15:00.000Z');
  expect(next({ timezone: 'America/New_York', time: '02:30' }, new Date('2026-03-07T07:30:00Z'))).toBe('2026-03-08T07:30:00.000Z');
  const repeated = reportScheduleSchema.parse({ ...schedule, timezone: 'America/New_York', time: '01:30' });
  const occurrence = new Date('2026-11-01T05:30:00Z');
  expect(nextReportTime(repeated, occurrence).toISOString()).toBe('2026-11-02T06:30:00.000Z');
  expect(nextReportTime(repeated, new Date('2026-11-01T06:01:00Z'), occurrence).toISOString()).toBe('2026-11-02T06:30:00.000Z');
});

async function fixture() {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(start);
  const env = loadEnv({ NODE_ENV: 'test' });
  const pm = new MemoryPmStore();
  const auth = new MemoryAuthStore();
  const logs = new MemoryNotificationStore();
  const send = vi.fn(async (_cfg: unknown, _request: EmailSendRequest) => ({ provider: 'smtp' as const, messageId: randomUUID() }));
  const pdf = vi.fn(async () => Buffer.from('%PDF-SYNTHETIC'));
  const enqueue = vi.fn();
  const app = createApp({
    env,
    pmStore: pm,
    authStore: auth,
    notificationStore: logs,
    notificationQueueDispatcher: { enqueue },
    pdfRenderer: pdf,
    emailTransports: new EmailTransportRegistry({ smtp: { provider: 'smtp', send } }),
  });
  let cookie = '';
  function request(path: string, body?: unknown, token = cookie, method = body ? 'POST' : 'GET') {
    return app.request('/api/v1/' + path, { method, headers: { 'content-type': 'application/json', cookie: token }, body: JSON.stringify(body) });
  }
  async function call(path: string, body?: unknown, method?: string) {
    const res = await request(path, body, cookie, method);
    const data = await res.json();
    expect(res.ok, path + ' ' + JSON.stringify(data).slice(0, 160)).toBe(true);
    return data;
  }
  cookie = (
    await request('auth/setup', {
      workspaceName: 'Reports',
      adminName: 'Owner',
      adminEmail: 'owner@example.test',
      password: 'StrongPassword1!',
      timezone: 'UTC',
      defaultCurrency: 'NGN',
    })
  ).headers
    .get('set-cookie')!
    .split(';')[0]!;
  const { user, workspace } = await call('auth/me');
  const ws = workspace.id;
  const { role } = await call('roles', { name: 'Analyst', permissions: ['reports:read', 'payments:read', 'invoices:read'] });
  const email = 'analyst@example.test';
  const { member, temporaryPassword } = await call('members/invite', { name: 'Reviewer', email, roleId: role.id });
  const reader = (await request('auth/login', { email, password: temporaryPassword }, '')).headers.get('set-cookie')!.split(';')[0]!;
  const team = await pm.createTeam(ws, member.id, { name: 'Review', description: '', color: 'blue', icon: 'users' });
  const definition = {
    name: 'Confidential',
    teamId: team.id,
    query: {
      range: { from: '2024-02-01', to: '2024-02-29' },
      measures: ['invoiced'],
      groupBy: 'currency',
      comparison: 'none',
      sort: { by: 'group', direction: 'asc' },
    },
  };
  const { report } = await call('reports/custom/saved', definition);
  const path = 'reports/custom/saved/' + report.id;
  const endpoint = path + '/schedule';
  const details = () => call(endpoint + '?revision=' + report.revision);
  const config = { ...schedule, recipientIds: [user.id, member.id] };
  const save = (patch: object = {}, version: string | null = null) =>
    call(endpoint, { revision: report.revision, config: { ...config, ...patch }, version }, 'PUT');
  await logs.upsertEmailConfig(ws, {
    provider: 'smtp',
    enabled: true,
    authMailApproved: false,
    fromEmail: 'from@example.test',
    fromName: 'Studio',
    smtpHost: '93.184.216.34',
    smtpPort: 465,
    smtpSecure: true,
    smtpUser: '',
    smtpPassEnc: null,
    apiKeyEnc: null,
    sesSecretAccessKeyEnc: null,
    replyTo: '',
    sesAccessKeyId: '',
    sesRegion: '',
  });
  enqueue.mockClear(); // Exclude the staff invitation sent during setup.
  function tick() {
    const ts = String(Date.now());
    const sig = createHmac('sha256', env.ENCRYPTION_KEY)
      .update('report-tick:' + ts)
      .digest('hex');
    return app.request('/api/v1/auth/internal/reports/tick', { method: 'POST', headers: { 'x-crm-worker-ts': ts, 'x-crm-worker-sig': sig } }).then(async r => {
      expect(r.status).toBe(200);
      return (await r.json()).processed;
    });
  }
  function link(to: string) {
    const mail = send.mock.calls.find(([, m]) => m.to === to)![1];
    expect(mail.attachments).toEqual([]);
    expect(mail.text).not.toContain('Confidential');
    return mail.text.split('/api/v1/')[1]!;
  }
  return {
    app,
    tick,
    save,
    details,
    link,
    send,
    enqueue,
    pdf,
    pm,
    auth,
    logs,
    ws,
    team,
    reader,
    member,
    user,
    role,
    request,
    call,
    endpoint,
    report,
    path,
    definition,
    config,
    email,
  };
}

it('claims once across concurrent triggers, renders once and delivers separate authenticated, expiring downloads', async () => {
  const f = await fixture();
  expect((await f.request('auth/internal/reports/tick', {})).status).toBe(401);
  const { schedule: stored } = await f.save();
  expect(stored.nextAt).toBe(due.toISOString());
  expect(await f.tick()).toBe(0);
  vi.setSystemTime(due);
  expect((await Promise.all([f.tick(), f.tick()])).sort()).toEqual([0, 1]);
  expect(await f.tick()).toBe(0);
  expect(f.pdf).toHaveBeenCalledTimes(1);
  expect(f.send).toHaveBeenCalledTimes(2);
  expect(f.enqueue).not.toHaveBeenCalled();
  expect((await f.details()).schedule.last.statuses).toEqual({ [f.user.id]: 'sent', [f.member.id]: 'sent' });
  const link = f.link(f.email);
  expect((await f.request(link, undefined, '')).status).toBe(401);
  expect((await f.request(link)).status).toBe(404);
  expect((await f.request(link + '0', undefined, f.reader)).status).toBe(404);
  const file = await f.request(link, undefined, f.reader);
  expect(file.headers.get('cache-control')).toBe('no-store');
  expect(await file.text()).toBe('%PDF-SYNTHETIC');
  expect(f.pdf).toHaveBeenCalledTimes(1);
  const entries = (await f.logs.listDeliveryLogs(f.ws)).filter(r => r.documentType === 'scheduled_report');
  expect(entries).toHaveLength(2);
  for (const entry of entries) {
    const log = await f.logs.getDeliveryLog(f.ws, entry.id);
    expect(log?.payload).toEqual({});
    expect(entry).toMatchObject({ publicUrl: null, bodyPreview: '', maxAttempts: 1 });
    expect(JSON.stringify(log)).not.toMatch(/Confidential|link=|SYNTHETIC/);
  }
  await f.auth.updateUser(f.user.id, { status: 'deactivated' });
  expect((await f.request(link, undefined, f.reader)).status).toBe(404);
  await f.auth.updateUser(f.user.id, { status: 'active' });
  await f.pm.deleteTeam(f.ws, f.team.id);
  expect((await f.request(link, undefined, f.reader)).status).toBe(404);
  vi.setSystemTime(new Date(due.getTime() + 86400000));
  expect((await f.request(f.link(f.user.email))).status).toBe(404);
});

it('rechecks membership after rendering and before sending to each mailbox', async () => {
  const f = await fixture();
  await f.save();
  f.pdf.mockImplementationOnce(async () => {
    await f.pm.deleteTeam(f.ws, f.team.id);
    return Buffer.from('%PDF');
  });
  vi.setSystemTime(due);
  await f.tick();
  expect(f.send.mock.calls.map(([, mail]) => mail.to)).toEqual([f.user.email]);
  expect((await f.details()).schedule.last.statuses[f.member.id]).toBe('skipped');
});

it('invalidates pending runs on schedule changes, rejects stale edits, and pauses and resumes', async () => {
  const f = await fixture();
  const { schedule: initial } = await f.save();
  f.pdf.mockImplementationOnce(async () => {
    await f.save({ recipientIds: [f.user.id] }, initial.version);
    return Buffer.from('%PDF');
  });
  vi.setSystemTime(due);
  await f.tick();
  expect(f.send).not.toHaveBeenCalled();
  const { schedule: updated } = await f.details();
  const paused = await f.save({ paused: true }, updated.version);
  vi.setSystemTime(new Date('2026-01-06T09:00:00Z'));
  expect(await f.tick()).toBe(0);
  const resumed = await f.save({ format: 'csv' }, paused.schedule.version);
  vi.setSystemTime(new Date(resumed.schedule.nextAt));
  await f.tick();
  const link = f.link(f.user.email);
  expect((await f.request(link)).headers.get('content-type')).toContain('text/csv');
  await f.save({ paused: true }, resumed.schedule.version);
  expect((await f.request(link)).status).toBe(404);
  const stale = await f.request(f.endpoint, { config: f.config, revision: f.report.revision, version: initial.version }, undefined, 'PUT');
  expect(stale.status).toBe(409);
});

it('limits schedules to owners and eligible staff and skips revoked source permissions', async () => {
  const f = await fixture();
  const put = (patch: object, token?: string) =>
    f.request(f.endpoint, { config: { ...f.config, ...patch }, revision: f.report.revision, version: null }, token, 'PUT');
  expect((await put({}, f.reader)).status).toBe(404);
  const { plainTextKey } = await f.call('api-keys', { name: 'Reports API', scopes: ['reports:read', 'invoices:read', 'payments:read'], rateLimitPerMin: 30 });
  const keyAccess = await f.app.request('/api/v1/' + f.endpoint + '?revision=' + f.report.revision, { headers: { authorization: 'Bearer ' + plainTextKey } });
  expect(keyAccess.status).toBe(403);
  expect((await put({ recipientIds: [randomUUID()] })).status).toBe(409);
  for (const patch of [
    { recipientIds: [f.email] },
    { recipientIds: [f.user.id, f.user.id] },
    { time: '24:00' },
    { timezone: 'Nowhere/Here' },
    { format: 'html' },
    { cadence: 'minutely' },
  ])
    expect((await put(patch)).status).toBe(400);
  await f.save();
  await f.call('roles/' + f.role.id, { permissions: ['reports:read', 'invoices:read'] }, 'PATCH');
  vi.setSystemTime(due);
  await f.tick();
  expect(f.send).toHaveBeenCalledTimes(1);
  const link = f.link(f.user.email);
  await f.call(f.path, { ...f.definition, revision: f.report.revision }, 'PUT');
  expect((await f.request(link)).status).toBe(404);
  vi.setSystemTime(new Date('2026-01-06T08:00:00Z'));
  await f.tick();
  expect(f.pdf).toHaveBeenCalledTimes(1);
});

it('does not render for a deactivated owner and redacts mail errors without retrying', async () => {
  const f = await fixture();
  await f.save({ recipientIds: [f.user.id], format: 'xlsx' });
  f.send.mockRejectedValueOnce(new Error('Sensitive provider response'));
  vi.setSystemTime(due);
  await f.tick();
  expect((await f.details()).schedule.last.statuses[f.user.id]).toBe('failed');
  expect(JSON.stringify(await f.logs.listDeliveryLogs(f.ws))).not.toContain('Sensitive');
  await f.auth.updateUser(f.user.id, { status: 'deactivated' });
  vi.setSystemTime(new Date('2026-01-06T08:00:00Z'));
  await f.tick();
  expect(f.send).toHaveBeenCalledTimes(1);
});

it('honors the workspace mail pause and invalidates a delivered download on deletion', async () => {
  const f = await fixture();
  await f.save({ format: 'xlsx', recipientIds: [f.user.id] });
  await f.logs.saveNotificationPolicy(f.ws, { emailEnabled: false });
  vi.setSystemTime(due);
  await f.tick();
  expect(f.send).not.toHaveBeenCalled();
  expect((await f.details()).schedule.last.statuses[f.user.id]).toBe('skipped');
  await f.logs.saveNotificationPolicy(f.ws, { emailEnabled: true });
  vi.setSystemTime(new Date('2026-01-06T08:00:00Z'));
  await f.tick();
  const link = f.link(f.user.email);
  expect((await f.request(link)).headers.get('content-type')).toContain('spreadsheetml');
  await f.call(f.path + '?revision=' + f.report.revision, undefined, 'DELETE');
  expect((await f.request(link)).status).toBe(404);
});

it('publishes the validated schedule input and staff-only download in the API specification', async () => {
  const app = createApp({ env: loadEnv({ NODE_ENV: 'test' }) });
  const { paths } = await (await app.request('/api/openapi.json')).json();
  const saved = '/api/v1/reports/custom/saved/{id}/';
  const put = paths[saved + 'schedule'].put;
  expect(put.requestBody.content['application/json'].schema.properties.config.properties.format.enum).toEqual(['xlsx', 'csv', 'pdf']);
  expect(paths[saved + 'download'].get.security).toEqual([{ sessionCookie: [] }]);
});

it('rechecks CRM restrictions for scheduled recipients and previously delivered links', async () => {
  const f = await fixture();
  await f.save();
  vi.setSystemTime(due);
  await f.tick();
  const link = f.link(f.email);
  expect((await f.request(link, undefined, f.reader)).status).toBe(200);
  await f.call('record-access', { revision: 0, rules: { [f.role.id]: { customers: 'own', opportunities: 'own', fields: {} } }, departments: {} }, 'PUT');
  expect((await f.request(link, undefined, f.reader)).status).toBe(403);
  vi.setSystemTime(new Date('2026-01-06T08:00:00Z'));
  await f.tick();
  expect((await f.details()).schedule.last.statuses).toMatchObject({ [f.user.id]: 'sent', [f.member.id]: 'skipped' });
  expect(f.send.mock.calls.filter(([, mail]) => mail.to === f.email)).toHaveLength(1);
});

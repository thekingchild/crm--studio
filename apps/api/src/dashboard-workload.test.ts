import { afterEach, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { MemorySalesStore } from './services/sales-store.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function fixture() {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-02-28T23:00:00Z'));
  const app = createApp({ env: loadEnv({ NODE_ENV: 'test' }) });
  let cookie = '';
  async function send(path: string, body?: unknown, method = body ? 'POST' : 'GET', auth = cookie) {
    const response = await app.request('/api/v1/' + path, {
      method,
      body: JSON.stringify(body),
      headers: { cookie: auth, 'content-type': 'application/json' },
    });
    const data = await response.json();
    expect(response.ok, path + ' ' + JSON.stringify(data).slice(0, 150)).toBe(true);
    const session = response.headers.get('set-cookie')?.split(';')[0];
    if (path === 'auth/setup') cookie = session!;
    return { ...data, session };
  }
  const { user } = await send('auth/setup', {
    workspaceName: 'Projects',
    adminName: 'Owner',
    adminEmail: 'owner@example.test',
    password: 'StrongPassword1!',
    timezone: 'Africa/Lagos',
    defaultCurrency: 'NGN',
  });
  const { role } = await send('roles', { name: 'Reviewer', permissions: ['tasks:read'] });
  const email = 'reviewer@example.test';
  const { temporaryPassword } = await send('members/invite', { name: 'Reviewer', email, roleId: role.id });
  const { session, user: reader } = await send('auth/login', { email, password: temporaryPassword }, 'POST', '');
  const summary = async (auth = cookie) =>
    (await send('dashboard/summary?section=projects&range=custom&from=2026-02-28&to=2026-02-28', undefined, 'GET', auth)).summary.projects;
  const { customer } = await send('customers', { companyName: 'Pilot' });
  const { project } = await send('projects', { name: 'Portal', key: 'WEB', customerId: customer.id });
  const task = async (data: Record<string, unknown>) => (await send('tasks', { projectId: project.id, title: 'Delivery', ...data })).task;
  const time = async (id: string, isBillable: boolean, durationMinutes: number, day = '2026-02-28') =>
    send('time-entries', {
      projectId: id,
      startedAt: day + 'T11:00:00Z',
      endedAt: new Date(Date.parse(day + 'T11:00:00Z') + durationMinutes * 60000).toISOString(),
      durationMinutes,
      isBillable,
    });
  return { user, role, session, reader, summary, send, customer, project, task, time };
}

it('counts a shared task once, attributes entries to their author, and separates missing estimates from zero', async () => {
  const { user, reader, summary, send, task, time, project } = await fixture();
  const shared = await task({ dueDate: '2026-03-01', assigneeId: reader.id, estimateMinutes: 45 });
  await send('tasks/' + shared.id + '/subtasks', { assigneeId: user.id, title: 'Review', dueDate: '2026-02-28' });
  await task({ assigneeId: user.id, estimateMinutes: 0 });
  await task({ title: 'Unassigned' });
  await task({ title: 'Done', status: 'done', dueDate: '2026-02-01', estimateMinutes: 500 });
  await time(project.id, true, 75);
  await time(project.id, false, 15);
  await time(project.id, true, 100, '2026-03-01');
  const data = await summary();
  expect(data).toMatchObject({ activeProjects: 1, atRiskProjects: 1, onTrackProjects: 0, totalOpenTasks: 3, overdueTasks: 0, billableHoursInRange: 1.3 });
  expect(data.workload).toMatchObject({
    billableMinutes: 75,
    nonBillableMinutes: 15,
    openSubtasks: 1,
    estimateMinutes: 45,
    missingEstimates: 1,
    deadlines: [
      { kind: 'subtask', name: 'Review', targetId: shared.id },
      { kind: 'task', targetId: shared.id },
    ],
  });
  expect(data.workload.members).toHaveLength(3);
  expect(data.workload.members).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ userId: reader.id, tasks: 1, subtasks: 0, estimateMinutes: 45, missingEstimates: 0, billableMinutes: 0 }),
      expect.objectContaining({ userId: user.id, tasks: 1, subtasks: 1, estimateMinutes: 0, missingEstimates: 0, billableMinutes: 75, nonBillableMinutes: 15 }),
      expect.objectContaining({ userId: null, tasks: 1, missingEstimates: 1 }),
    ]),
  );
  const { report } = await send('reports/timesheet-utilization?from=2026-02-28&to=2026-02-28');
  expect(report.totals).toMatchObject({ billableHours: 1.25, nonBillableHours: 0.25 });
});

it('resolves dates at workspace midnight and omits finished, archived and inaccessible projects from current work', async () => {
  const { send, role, session, summary, project, task, time } = await fixture();
  for (const [name, dueDate] of [
    ['Delayed', '2026-02-28'],
    ['Upcoming', '2026-03-15'],
    ['Later', '2026-03-16'],
  ]) {
    await send('projects/' + project.id + '/milestones', { name, dueDate });
  }
  await send('projects/' + project.id, { status: 'atrisk', dueDate: '2026-02-28' }, 'PATCH');
  await task({ dueDate: '2026-02-28' });
  for (const key of ['PRIV', 'OLD', 'DONE']) {
    const { project: other } = await send('projects', { name: key, key, isPrivate: key === 'PRIV' });
    await task({ projectId: other.id, title: key, dueDate: '2026-02-01' });
    await time(other.id, true, 120);
    if (key !== 'PRIV') await send('projects/' + other.id, key === 'OLD' ? { isArchived: true } : { status: 'complete' }, 'PATCH');
  }
  expect((await summary()).activeProjects).toBe(2);
  const limited = await summary(session);
  expect(limited).toMatchObject({ activeProjects: 0, totalOpenTasks: 1, billableHoursInRange: 0, overdueTasks: 1 });
  expect(JSON.stringify(limited)).not.toMatch(/PRIV|OLD|DONE|Portal|Delayed/);
  await send('roles/' + role.id, { permissions: ['projects:read'] }, 'PATCH');
  const projects = await summary(session);
  expect(projects).toMatchObject({
    activeProjects: 1,
    totalOpenTasks: 0,
    billableHoursInRange: 0,
    workload: { deadlines: [{ name: 'Delayed' }, { name: 'Upcoming' }], risks: [{ name: 'Portal', reasons: ['flagged', 'project', 'milestone'] }] },
  });
  expect(JSON.stringify(projects)).not.toContain('Delivery');
  vi.setSystemTime(new Date('2026-02-28T22:59:59Z'));
  expect((await summary(session)).workload).toMatchObject({ deadlines: [{ name: 'Delayed' }], risks: [{ reasons: ['flagged'] }] });
});

it('shows only permitted open personal meetings on the profile day and isolates an unavailable schedule', async () => {
  const { send, summary, customer, user } = await fixture();
  await send('auth/profile', { timezone: 'America/New_York' }, 'PATCH');
  const meeting = {
    customerId: customer.id,
    leadId: null,
    ownerId: user.id,
    kind: 'meeting',
    status: 'open',
    timezone: 'UTC',
    title: 'Personal',
    dueAt: '2026-03-01T04:59:00Z',
    outcome: '',
    reminderMinutes: null,
  };
  for (const extra of [{}, { kind: 'call' }, { status: 'completed' }, { ownerId: null }, { dueAt: '2026-03-01T05:00:00Z' }]) {
    await send('sales/activities', { ...meeting, ...extra });
  }
  expect((await summary()).workload).toMatchObject({ meetingDay: '2026-02-28', meetings: [{ title: 'Personal', targetId: customer.id, lead: false }] });
  vi.spyOn(MemorySalesStore.prototype, 'list').mockRejectedValueOnce(new Error('unavailable'));
  expect((await summary()).workload.meetings).toBeNull();
});

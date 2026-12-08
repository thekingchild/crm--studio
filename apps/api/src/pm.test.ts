import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { MemoryAuthStore } from './services/auth-store.js';

function cookieOf(res: Response): string {
  return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
}

describe('CRM Studio PM APIs', () => {
  it('supports projects, tasks, subtasks, comments, teams, workspace bootstrap, and guest RBAC', async () => {
    const env = loadEnv({ NODE_ENV: 'test', ENCRYPTION_KEY: 'test-key' });
    const app = createApp({ env, authStore: new MemoryAuthStore() });

    const setup = await app.request('/api/v1/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceName: 'Studio HQ',
        defaultCurrency: 'NGN',
        timezone: 'Africa/Lagos',
        adminName: 'Owner User',
        adminEmail: 'owner@studio.test',
        password: 'StrongPassword1!',
      }),
    });
    expect(setup.status).toBe(201);
    const ownerCookie = cookieOf(setup);

    // Create a project
    const projRes = await app.request('/api/v1/projects', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: ownerCookie },
      body: JSON.stringify({ name: 'Client Portal', key: 'PRT', color: 'teal', billingType: 'fixed_rate' }),
    });
    expect(projRes.status).toBe(201);
    const { project } = (await projRes.json()) as { project: { id: string; key: string } };
    expect(project.key).toBe('PRT');

    // Create task -> auto-generates key PRT-101
    const taskRes = await app.request('/api/v1/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: ownerCookie },
      body: JSON.stringify({ projectId: project.id, title: 'Design invoice view', priority: 'high', status: 'progress' }),
    });
    expect(taskRes.status).toBe(201);
    const { task } = (await taskRes.json()) as { task: { id: string; key: string } };
    expect(task.key).toBe('PRT-101');

    // Add subtask & toggle done
    const subRes = await app.request(`/api/v1/tasks/${task.id}/subtasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: ownerCookie },
      body: JSON.stringify({ title: 'Add QR payment code' }),
    });
    expect(subRes.status).toBe(201);
    const { subtask } = (await subRes.json()) as { subtask: { id: string } };

    const toggleSub = await app.request(`/api/v1/subtasks/${subtask.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie: ownerCookie },
      body: JSON.stringify({ isDone: true }),
    });
    expect(toggleSub.status).toBe(200);

    // Add comment
    const commentRes = await app.request(`/api/v1/tasks/${task.id}/comments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: ownerCookie },
      body: JSON.stringify({ body: 'Looks clean!' }),
    });
    expect(commentRes.status).toBe(201);

    // Bootstrap returns project, task with completed subtask, commentCount=1, and activity logs
    const bootRes = await app.request('/api/v1/workspace/bootstrap', { headers: { cookie: ownerCookie } });
    expect(bootRes.status).toBe(200);
    const boot = (await bootRes.json()) as {
      projects: Array<{ id: string }>;
      tasks: Array<{ id: string; subtasks: Array<{ isDone: boolean }>; commentCount: number }>;
      activity: unknown[];
    };
    expect(boot.projects).toHaveLength(1);
    expect(boot.tasks).toHaveLength(1);
    expect(boot.tasks[0]?.subtasks[0]?.isDone).toBe(true);
    expect(boot.tasks[0]?.commentCount).toBe(1);
    expect(boot.activity.length).toBeGreaterThanOrEqual(2);

    // Invite guest and verify guest cannot create tasks (403)
    const rolesRes = await app.request('/api/v1/roles', { headers: { cookie: ownerCookie } });
    const { roles } = (await rolesRes.json()) as { roles: Array<{ id: string; key: string }> };
    const guestRole = roles.find(r => r.key === 'guest')!;
    const inviteRes = await app.request('/api/v1/members/invite', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: ownerCookie },
      body: JSON.stringify({ email: 'guest@studio.test', name: 'Guest User', roleId: guestRole.id }),
    });
    const { temporaryPassword } = (await inviteRes.json()) as { temporaryPassword: string };
    const guestLogin = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'guest@studio.test', password: temporaryPassword }),
    });
    const guestCookie = cookieOf(guestLogin);

    const forbiddenTask = await app.request('/api/v1/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: guestCookie },
      body: JSON.stringify({ projectId: project.id, title: 'Unauthorized task' }),
    });
    expect(forbiddenTask.status).toBe(403);
  });
});

import { expect, it } from 'vitest';
import { createDb, eq, workspaces } from '@crm-studio/db';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';

async function exercise(url?: string) {
  const database = url ? createDb(url) : null;
  const app = createApp({ env: loadEnv({ NODE_ENV: 'test' }), ...(database ? { db: database.db } : {}) });
  let owner = '',
    ws = '';
  const password = 'StrongPassword1!';
  async function request(path: string, body?: unknown, status = 200, cookie = owner, method = body ? 'POST' : 'GET') {
    const res = await app.request('/api/v1/' + path, { method, headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json();
    expect(res.status, path + ' ' + (data.error ?? '')).toBe(status);
    return { data, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '' };
  }
  try {
    owner = (
      await request(
        'auth/setup',
        {
          workspaceName: 'Workspace controls',
          adminName: 'Owner',
          adminEmail: 'owner@example.test',
          password,
          timezone: 'Africa/Lagos',
          defaultCurrency: 'NGN',
        },
        201,
      )
    ).cookie;
    const session = (await request('auth/me')).data;
    ws = session.workspace.id;
    const roles = (await request('roles')).data.roles as { key: string; id: string }[];
    const account = { email: 'admin@example.test', name: 'Operations', roleId: roles.find(r => r.key === 'admin')!.id, password };
    const created = (await request('members', account, 201)).data;
    expect(created.member.status).toBe('active');
    expect(created).not.toHaveProperty('temporaryPassword');
    const login = async (email: string) => (await request('auth/login', { email, password }, 200, '')).cookie;
    const admin = await login(account.email);
    for (const endpoint of ['members', 'workspace/bootstrap']) {
      const directory = (await request(endpoint, undefined, 200, admin)).data.members;
      expect(directory.map((m: { id: string }) => m.id)).toEqual([created.member.id]);
    }
    await request('members/' + session.user.id, undefined, 403, admin, 'DELETE');
    await request('members/' + created.member.id, { status: 'deactivated' }, 403, admin, 'PATCH');
    const roleId = roles.find(r => r.key === 'member')!.id;
    const staff = { email: 'staff@example.test', name: 'Staff', roleId, password };
    const user = (await request('members', staff, 201, admin)).data.member;
    const member = await login(staff.email);
    await request('members', { ...staff, email: 'new@example.test' }, 403, member);
    const path = 'members/' + user.id;
    await request(path, { status: 'deactivated' }, 200, admin, 'PATCH');
    await request('auth/me', undefined, 401, member);
    await request('auth/login', { email: staff.email, password }, 403, '');
    await request(path, { status: 'active' }, 200, admin, 'PATCH');
    const restored = await login(staff.email);
    await request('auth/me', undefined, 401, member);

    const years = 'accounting/financial-years';
    const fiscal = { name: 'FY 2024', from: '2023-03-01' };
    await request(years, fiscal, 403, restored);
    expect((await request(years, fiscal, 201)).data.year.to).toBe('2024-02-29');
    await request(years, { name: 'Overlap', from: '2024-02-01' }, 409);
    await request(years, { name: 'Invalid', from: '2024-03-02' }, 400);
    await request(years, { name: 'FY 2025', from: '2024-03-01' }, 201);
    expect((await request(years)).data.years).toHaveLength(2);
    const { customer } = (await request('customers', { companyName: 'Buyer', currency: 'NGN' }, 201)).data;
    const doc = { customerId: customer.id, currency: 'NGN', issueDate: '2024-02-29', items: [{ name: 'Work', quantity: 1, unitPriceMinor: 50000 }] };
    const invoice = { ...doc, dueDate: '2024-03-01', status: 'sent' };
    const issued = (await request('invoices', invoice, 201)).data.invoice;
    await request('invoices', { ...invoice, status: 'draft' }, 201);
    await request('invoices', { ...invoice, issueDate: '2024-02-28' }, 201);
    const filters = '?from=2024-02-29&to=2024-02-29&currency=NGN&pageSize=1';
    const page = (await request('invoices' + filters)).data;
    expect(page.invoices).toHaveLength(1);
    expect(page.summary.NGN).toMatchObject({ drafts: 50000, outstanding: 50000, overdue: 50000, overdueCount: 1 });
    expect((await request('invoices' + filters + '&status=overdue')).data.summary.NGN.drafts).toBe(0);
    expect((await request('invoices' + filters + '&q=no-such-customer')).data.summary).toEqual({});
    await request('credit-notes', { ...doc, reason: 'Goodwill' }, 201);
    expect((await request('credit-notes' + filters)).data.summary.NGN.issued).toBe(50000);
    expect((await request('credit-notes?to=2024-02-28')).data.summary).toEqual({});
    const inv = 'invoices/' + issued.id;
    await request(inv, undefined, 409, admin, 'DELETE');
    await request(inv + '/void', {});
    await request(inv, undefined, 403, restored, 'DELETE');
    await request(inv, undefined, 200, admin, 'DELETE');
    await request(inv, undefined, 404);
    await request(path, undefined, 200, admin, 'DELETE');
    await request('auth/me', undefined, 401, restored);
    await request(path, { status: 'active' }, 404, admin, 'PATCH');
    expect(JSON.stringify((await request('members')).data)).not.toContain(staff.email);
    const email = staff.email;
    await request('members/invite', { name: 'Returning', email, roleId }, 201, admin);
    const earlier = (await request('auth/forgot-password', { email }, 200, '')).data.devResetToken;
    const token = (await request('auth/forgot-password', { email }, 200, '')).data.devResetToken;
    await request('auth/reset-password', { token, password }, 200, '');
    await request('auth/reset-password', { token, password }, 400, '');
    await request('auth/reset-password', { token: earlier, password }, 400, '');
    expect((await request('auth/me', undefined, 200, await login(email))).data.user.status).toBe('active');
  } finally {
    if (database) {
      if (ws) await database.db.delete(workspaces).where(eq(workspaces.id, ws));
      await database.queryClient.end();
    }
  }
}
it('enforces workspace membership and financial controls in memory', () => exercise(), 30000);
it.skipIf(!process.env.WORKSPACE_TEST_DATABASE_URL)(
  'enforces workspace membership and financial controls in PostgreSQL',
  () => exercise(process.env.WORKSPACE_TEST_DATABASE_URL),
  30000,
);

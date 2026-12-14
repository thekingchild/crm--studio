import { MemoryCrmStore } from './services/crm-store.js';
import { MemoryPmStore } from './services/pm-store.js';
import { expect, it } from 'vitest';
import type { ExpenseInbox, ExpenseDto } from '@crm-studio/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';

it('freezes gross currency bands and requires fresh, independent decisions before posting', async () => {
  const app = createApp({ env: loadEnv({ NODE_ENV: 'test', ENCRYPTION_KEY: 'test-enterprise-upgrades-key-32b' }) });
  const cookie = (r: Response) => r.headers.get('set-cookie')?.split(';')[0] ?? '';
  const request = async (path: string, method = 'GET', data?: unknown, session = owner, expected = 200) => {
    const res = await app.request('/api/v1/' + path, { method, headers: { 'content-type': 'application/json', cookie: session }, body: JSON.stringify(data) });
    expect(res.status, await res.clone().text()).toBe(expected);
    return res;
  };
  const owner: string = cookie(
    await request(
      'auth/setup',
      'POST',
      {
        workspaceName: 'Expense Lab',
        defaultCurrency: 'NGN',
        timezone: 'UTC',
        adminName: 'Owner',
        adminEmail: 'owner@example.test',
        password: 'StrongPassword1!',
      },
      '',
      201,
    ),
  );
  const { roles } = (await (await request('roles')).json()) as { roles: { key: string; id: string }[] };
  const roleId = roles.find(r => r.key === 'admin')!.id;
  async function invite(name: string) {
    const email = name + '@example.test';
    const { member, temporaryPassword } = (await (await request('members/invite', 'POST', { email, name, roleId }, owner, 201)).json()) as {
      member: { id: string };
      temporaryPassword: string;
    };
    return { id: member.id, session: cookie(await request('auth/login', 'POST', { email, password: temporaryPassword }, '')) };
  }
  const first = await invite('Alice'),
    second = await invite('Bella'),
    third = await invite('Chris');
  const role = { kind: 'role', id: roleId };
  const named = { kind: 'user', id: first.id };
  const low = { currency: 'NGN', fromMinor: 0, reviewHours: 1, steps: [role] };
  const high = { ...low, fromMinor: 11000, steps: [named, role] };
  const policy = 'expenses/approvals/policy';
  await request(policy, 'PUT', { version: 0, bands: [high] }, owner, 400);
  await request(policy, 'PUT', { version: 0, bands: [low] }, first.session, 403);
  await request(policy, 'PUT', { version: 0, bands: [low, low] }, owner, 400);
  await request(policy, 'PUT', { version: 0, bands: [{ ...low, steps: [named, named] }] }, owner, 409);
  await request(policy, 'PUT', { version: 0, bands: [low, high] });
  await request(policy, 'PUT', { version: 0, bands: [] }, owner, 409);
  const read = async (res: Response) => ((await res.json()) as { expense: ExpenseDto }).expense;
  const create = async (amountMinor: number, other = {}) =>
    read(
      await request('expenses', 'POST', { title: 'Travel', amountMinor, currency: 'NGN', expenseDate: '2026-12-01', reimbursable: true, ...other }, owner, 201),
    );
  expect((await create(10999)).approval?.band.steps).toHaveLength(1);
  expect((await create(11000, { currency: 'USD' })).approval).toBeFalsy();
  const { customer } = (await (await request('customers', 'POST', { companyName: 'Transport client', currency: 'NGN' }, owner, 201)).json()) as {
    customer: { id: string };
  };
  const expense = await create(10000, { taxRateBps: 1000, isBillable: true, customerId: customer.id });
  const path = 'expenses/' + expense.id;
  await request(path + '/status', 'POST', { status: 'submitted', approveNow: true }, owner, 409);
  const covered = await create(11000, { status: 'draft' });
  await request('expenses/' + covered.id + '/status', 'POST', { status: 'submitted', approveNow: true }, owner, 409);
  const token = expense.approval!.token;
  expect(expense.approval?.band.steps).toHaveLength(2);
  const decide = (session: string, status: string, reviewToken?: string, expected = 200, rejectionReason?: string) =>
    request(path + '/status', 'POST', { status, reviewToken, rejectionReason }, session, expected);
  await decide(owner, 'approved', token, 403);
  await decide(second.session, 'approved', token, 403);
  await decide(first.session, 'approved', undefined, 409);
  await decide(first.session, 'rejected', token, 400);
  await request(path + '/delegate', 'POST', { reviewToken: token, delegateId: third.id, reason: 'Leave' }, first.session);
  await decide(first.session, 'approved', token, 409);
  const delegated = await read(await request(path));
  await request(policy, 'PUT', { version: 1, bands: [low] });
  const responses = await Promise.all(
    [1, 2].map(() =>
      app.request('/api/v1/' + path + '/status', {
        method: 'POST',
        headers: { cookie: third.session, 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'approved', reviewToken: delegated.approval!.token }),
      }),
    ),
  );
  expect(responses.map(r => r.status).sort()).toEqual([200, 409]);
  const interim = await read(await request(path));
  expect(interim.status).toBe('submitted');
  expect(interim.approvedAt).toBeNull();
  expect(interim.approval?.version).toBe(1);
  await decide(third.session, 'approved', interim.approval!.token, 403);
  await decide(owner, 'reimbursed', undefined, 409);
  await request(path + '/convert-to-invoice', 'POST', {}, owner, 400);
  const edited = await read(await request(path, 'PATCH', { amountMinor: 12000 }));
  expect(edited.status).toBe('draft');
  await decide(second.session, 'approved', interim.approval!.token, 409);
  const resubmitted = await read(await decide(first.session, 'submitted'));
  expect(resubmitted.approval?.version).toBe(2);
  await decide(first.session, 'approved', resubmitted.approval!.token, 403);
  await decide(second.session, 'rejected', resubmitted.approval!.token, 200, 'Wrong date');
  const retry = await read(await decide(owner, 'submitted'));
  expect(retry.rejectionReason).toBe('');
  const posted = await read(await decide(second.session, 'approved', retry.approval!.token));
  expect(posted.status).toBe('approved');
  await request(path, 'PATCH', { amountMinor: 50 }, owner, 409);
  await decide(owner, 'reimbursed');
  await request(path + '/convert-to-invoice', 'POST', {}, owner, 201);

  // A reviewer who loses approval access cannot decide a pending claim.
  await request(policy, 'PUT', { version: 2, bands: [{ ...low, steps: [named] }] });
  const unavailable = await create(450);
  const reviewToken = unavailable.approval!.token;
  const roleChange = (id: string) => request('members/' + first.id + '/role', 'PATCH', { roleId: id });
  await roleChange(roles.find(r => r.key === 'member')!.id);
  const action = 'expenses/' + unavailable.id;
  await request(action + '/status', 'POST', { status: 'approved', reviewToken }, first.session, 403);
  await request('expenses/approvals', 'GET', undefined, first.session, 403);
  const inbox = (await (await request('expenses/approvals')).json()) as ExpenseInbox;
  expect(inbox.items.find(row => row.expense.id === unavailable.id)).toMatchObject({ unavailable: true, canDecide: false });
  await request(action + '/delegate', 'POST', { reviewToken, delegateId: second.id, reason: 'Reassigned' }, owner);
  const draft = await create(200, { status: 'draft' });
  await request('expenses/' + draft.id + '/status', 'POST', { status: 'submitted' }, owner, 409);
  expect((await read(await request('expenses/' + draft.id))).status).toBe('draft');
  await roleChange(roleId);
  await request('expenses/' + draft.id + '/status', 'POST', { status: 'submitted' }, first.session, 409);
  await request(policy, 'PUT', { version: 3, bands: [] });
  const legacy = await read(await request('expenses/' + draft.id + '/status', 'POST', { status: 'submitted' }, first.session));
  expect(legacy.approval).toBeNull();
  await request('expenses/' + draft.id + '/status', 'POST', { status: 'approved' }, first.session, 403);
  await request('expenses/' + draft.id + '/status', 'POST', { status: 'approved' }, second.session);
});

it('reserves later reviewers, escalates each overdue step once and invalidates decisions on receipt changes', async () => {
  const pm = new MemoryPmStore();
  const members = ['manager', 'reserved', 'available'].map(id => ({
    id,
    workspaceId: 'ws',
    name: id,
    email: id + '@example.test',
    title: '',
    timezone: 'UTC',
    avatarColor: '#000',
    status: 'active',
    googleConnected: false,
    totpEnabled: false,
    role: { id: 'finance', key: id === 'manager' ? 'owner' : 'admin', name: 'Finance', permissions: ['expenses:approve', 'expenses:read'] },
  }));
  const crm = new MemoryCrmStore(pm, 'fixture', async () => members);
  const policy = {
    version: 0,
    bands: [
      {
        currency: 'JPY',
        fromMinor: 0,
        reviewHours: 1,
        steps: [
          { kind: 'role' as const, id: 'finance' },
          { kind: 'user' as const, id: 'reserved' },
        ],
      },
    ],
  };
  await crm.saveExpensePolicy('ws', 'manager', policy);
  expect(await crm.getExpensePolicy('other')).toEqual({ version: 0, bands: [] });
  const claim = await crm.createExpense('ws', 'manager', {
    title: 'Rail',
    amountMinor: 3500,
    currency: 'JPY',
    expenseDate: '2026-01-02',
    notes: '',
    reference: '',
    paymentMode: 'cash',
    isBillable: false,
  });
  const approve = (actor: string, token: string) => crm.updateExpenseStatus('ws', claim.id, actor, 'approved', '', token);
  await expect(approve('reserved', claim.approval!.token)).rejects.toMatchObject({ status: 403 });
  const due = new Date(claim.approval!.dueAt);
  expect(await crm.remindExpenseApprovals(new Date(due.getTime() - 1))).toBe(0);
  const counts = await Promise.all([crm.remindExpenseApprovals(due), crm.remindExpenseApprovals(due)]);
  expect(counts[0]! + counts[1]!).toBe(2);
  expect((await pm.getBootstrap('ws', 'available')).notifications).toHaveLength(1);
  expect((await pm.getBootstrap('ws', 'reserved')).notifications).toHaveLength(0);
  const interim = await approve('available', claim.approval!.token);
  const receipt = { fileName: 'rail.pdf', mimeType: 'application/pdf', storageKey: 'sample', actorId: 'manager' };
  const draft = await crm.attachExpenseReceipt('ws', claim.id, receipt);
  expect(draft?.status).toBe('draft');
  await expect(approve('reserved', interim!.expense.approval!.token)).rejects.toMatchObject({ status: 409 });
  const retry = await crm.updateExpenseStatus('ws', claim.id, 'manager', 'submitted');
  const reviewed = await approve('available', retry!.expense.approval!.token);
  expect((await approve('reserved', reviewed!.expense.approval!.token))?.expense.status).toBe('approved');
  await expect(crm.attachExpenseReceipt('ws', claim.id, receipt)).rejects.toMatchObject({ status: 409 });
  expect(await crm.remindExpenseApprovals(new Date(due.getTime() + 10000))).toBe(0);
});

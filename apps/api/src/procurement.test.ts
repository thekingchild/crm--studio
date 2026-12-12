import { expect, it } from 'vitest';
import { purchaseProgress, supplierStatement, type ProcurementData, type PurchaseOrder, type Supplier, type ExpenseDto } from '@crm-studio/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';

it('controls order review, partial deliveries, duplicate bills, variances and supplier balances', async () => {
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
  async function invite(name: string, key = 'admin') {
    const roleId = roles.find(r => r.key === key)!.id;
    const email = name + '@example.test';
    const { member, temporaryPassword } = (await (await request('members/invite', 'POST', { email, name, roleId }, owner, 201)).json()) as {
      member: { id: string };
      temporaryPassword: string;
    };
    return { id: member.id, session: cookie(await request('auth/login', 'POST', { email, password: temporaryPassword }, '')) };
  }
  const reviewer = await invite('Reviewer');
  const guest = await invite('Guest', 'guest');
  const data = async () => (await (await request('procurement')).json()) as ProcurementData;
  await request('procurement', 'GET', undefined, '', 401);
  const path = 'procurement/orders';
  const token = () => crypto.randomUUID();
  const profile = { name: 'Studio Supplies', currency: 'ngn', joinedDate: '2026-03-01', phone: '+234 801 234 5678', email: ' billing@example.test ' };
  for (const invalid of [{ currency: 'ZZZ' }, { phone: '+123' }, { email: 'bad@' }, { joinedDate: '2026-02-30' }])
    await request('procurement/suppliers', 'POST', { ...profile, ...invalid }, owner, 400);
  await request('procurement', 'GET', undefined, guest.session, 403);
  await request('procurement/suppliers', 'POST', profile, guest.session, 403);
  const { supplier } = (await (await request('procurement/suppliers', 'POST', profile, owner, 201)).json()) as { supplier: Supplier };
  expect(supplier).toMatchObject({ currency: 'NGN', phone: '+2348012345678', email: 'billing@example.test', joinedDate: '2026-03-01' });
  await request('procurement/suppliers', 'POST', { ...profile, name: 'studio   supplies' }, owner, 409);
  const orderInput = { requestId: token(), supplierId: supplier.id, orderDate: '2026-04-10', lines: [{ name: 'Frames', quantity: 10, unitPriceMinor: 2000 }] };
  await request('expenses/approvals/policy', 'PUT', {
    version: 0,
    bands: [{ currency: 'NGN', fromMinor: 0, reviewHours: 24, steps: [{ kind: 'user', id: reviewer.id }] }],
  });
  const { order } = (await (await request(path, 'POST', orderInput, owner, 201)).json()) as { order: PurchaseOrder };
  expect(order.status).toBe('submitted');
  expect(await (await request('procurement', 'GET', undefined, reviewer.session)).json()).toMatchObject({ reviewableOrderIds: [order.id] });
  expect(await data()).toMatchObject({ reviewableOrderIds: [] });
  await request(path, 'POST', orderInput, owner, 201);
  expect((await data()).orders).toHaveLength(1);
  const url = path + '/' + order.id;
  const lineId = order.lines[0]!.id;
  const receipt = { requestId: token(), reference: 'Delivery-1', receivedOn: '2026-04-11', lines: [{ lineId, quantity: 6 }] };
  const decision = { status: 'approved', reviewToken: order.approval!.token };
  await request(url + '/receipts', 'POST', receipt, owner, 409);
  await request(url + '/decision', 'POST', decision, owner, 403);
  await request(url + '/decision', 'POST', decision, reviewer.session);
  await request(url + '/decision', 'POST', decision, reviewer.session, 409);
  const race = await Promise.all(
    [receipt, { ...receipt, requestId: token(), reference: 'Delivery-2' }].map(input =>
      app.request('/api/v1/' + url + '/receipts', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: owner },
        body: JSON.stringify(input),
      }),
    ),
  );
  expect(race.map(r => r.status).sort()).toEqual([201, 409]);
  const received = (await data()).orders[0]!;
  const { actorId: _actor, recordedAt: _at, ...delivery } = received.receipts[0]!;
  await request(url + '/receipts', 'POST', delivery, owner, 201);
  expect((await data()).orders[0]?.receipts).toHaveLength(1);
  expect(purchaseProgress(received, [])[0]?.outstanding).toBe(4);
  expect((await data()).bills).toHaveLength(0);
  const bill = {
    requestId: token(),
    reference: 'INV-101',
    expenseDate: receipt.receivedOn,
    dueOn: '2026-05-11',
    lines: [{ lineId, quantity: 6, unitPriceMinor: 2000 }],
  };
  const { expense } = (await (await request(url + '/bills', 'POST', bill, owner, 201)).json()) as { expense: ExpenseDto };
  expect(expense.purchase?.variances).toEqual([]);
  await request(url + '/bills', 'POST', bill);
  await request(url + '/bills', 'POST', { ...bill, requestId: token(), reference: ' inv-101 ' }, owner, 409);
  await request('expenses/' + expense.id, 'PATCH', { amountMinor: 100 }, owner, 409);
  await request('expenses/' + expense.id, 'DELETE', undefined, owner, 409);
  await request('expenses/' + expense.id + '/status', 'POST', { status: 'approved', reviewToken: expense.approval!.token }, reviewer.session);
  const payment = { requestId: token(), reference: 'TRANSFER', method: 'bank_transfer', amountMinor: 5000, postingDate: '2026-04-12' };
  for (let i = 0; i < 2; i++) await request('expenses/' + expense.id + '/vendor-payments', 'POST', payment, owner, 201);
  const mismatch = { ...bill, requestId: token(), reference: 'INV-102', lines: [{ lineId, quantity: 2, unitPriceMinor: 2200 }] };
  const { expense: held } = (await (await request(url + '/bills', 'POST', mismatch, owner, 201)).json()) as { expense: ExpenseDto };
  expect(held.purchase!.variances).toHaveLength(2);
  const accept = { status: 'approved', reviewToken: held.approval!.token };
  await request('expenses/' + held.id + '/status', 'POST', accept, reviewer.session, 409);
  await request('expenses/' + held.id + '/vendor-payments', 'POST', payment, owner, 409);
  const history = await data();
  expect(supplierStatement(history, supplier).rows.map(row => row.balanceMinor)).toEqual([12000, 7000]);
  await request('expenses/' + held.id + '/status', 'POST', { ...accept, varianceReason: 'Authorized replacement frames' }, reviewer.session);
  expect(supplierStatement(await data(), supplier).balances).toEqual([['NGN', 11400]]);
  await request(url + '/receipts', 'POST', { ...receipt, requestId: token(), reference: 'Delivery-3', lines: [{ lineId, quantity: 4 }] }, owner, 201);
  const completed = await data();
  expect(purchaseProgress(completed.orders[0]!, completed.bills)[0]).toMatchObject({ outstanding: 0, received: 10, billed: 8 });
});

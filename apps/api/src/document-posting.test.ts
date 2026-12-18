import { randomUUID } from 'node:crypto';
import { it, expect } from 'vitest';
import { createDb, runMigrations, type DbClient } from '@crm-studio/db';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
async function exercise(db?: DbClient) {
  const origin = 'https://studio.example.test';
  const env = loadEnv({ NODE_ENV: 'test', APP_URL: origin, SESSION_SECRET: randomUUID(), ENCRYPTION_KEY: randomUUID() });
  const app = createApp({ env, db });
  let owner = '';
  const req = async (path: string, body?: unknown, token = owner, status = 200, method = body ? 'POST' : 'GET') => {
    const result = await app.request('/api/v1/' + path, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(token.startsWith('crm_') && !token.startsWith('crm_studio_session=') ? { authorization: 'Bearer ' + token } : { cookie: token }),
      },
      body: JSON.stringify(body),
    });
    expect(result.status, path + ' ' + (result.ok ? '' : await result.clone().text())).toBe(status);
    return result;
  };
  const cookie = (r: Response) => r.headers.get('set-cookie')!.split(';')[0]!;
  const setup = await req(
    'auth/setup',
    { workspaceName: 'Reminders', defaultCurrency: 'NGN', timezone: 'UTC', adminName: 'Owner', adminEmail: 'owner@example.test', password: 'StrongPassword1!' },
    '',
    201,
  );
  owner = cookie(setup);

  const { customer } = await (await req('customers', { companyName: 'City services' }, owner, 201)).json();
  const chart = async () => (await (await req('accounting/accounts')).json()).accounts as { id: string; number: string; balanceMinor: number }[];
  const accounts = await chart();
  const child = async (number: string, accountClass: string, parent: string) =>
    (
      await (
        await req('accounting/accounts', { number, name: 'Custom ' + number, accountClass, parentId: accounts.find(a => a.number === parent)!.id }, owner, 201)
      ).json()
    ).account.id;
  const income = await child('4110', 'income', '4000');
  const cost = await child('5140', 'expense', '5100');
  const day = new Date().toISOString().slice(0, 10);
  const items = [{ name: 'Design', quantity: 1, unitPriceMinor: 120000 }];
  const input = { customerId: customer.id, items, issueDate: day, dueDate: day, currency: 'NGN', status: 'sent', postingAccountId: income };
  await req('invoices', { ...input, postingAccountId: cost }, owner, 400);
  await req('invoices', { ...input, postingAccountId: randomUUID() }, owner, 400);
  const { plainTextKey: key } = await (await req('api-keys', { name: 'Invoice writer', scopes: ['invoices:write'] }, owner, 201)).json();
  await req('invoices', input, key, 403);
  const { invoice } = await (await req('invoices', input, owner, 201)).json();
  expect(invoice.postingAccountId).toBe(income);
  await req('accounting/accounts/' + income, { number: '4110', name: 'Custom 4110', accountClass: 'income', archived: true }, owner, 409, 'PUT');
  const publicDocument = await app.request('/api/v1/public/invoice/' + invoice.publicToken);
  expect(publicDocument.status).toBe(200);
  expect(JSON.stringify(await publicDocument.json())).not.toContain(income);

  const history = 'document-activity/invoices/' + invoice.id;
  await req(history, undefined, key, 403);
  await req('invoices/' + invoice.id, { postingAccountId: null }, owner, 409, 'PATCH');
  await req('invoices/' + invoice.id, { items: [{ ...items[0], unitPriceMinor: 130000 }], notes: 'Private notes' }, owner, 200, 'PATCH');
  const { activity } = await (await req(history)).json();
  expect(activity).toHaveLength(2);
  expect(activity[0]).toMatchObject({ actor: 'Owner', action: 'Edited' });
  expect(activity[0].changes).toContainEqual(expect.objectContaining({ label: 'Line 1 unit price', from: expect.any(String), to: expect.any(String) }));
  expect(JSON.stringify(activity)).not.toContain('Private notes');
  const { roles } = await (await req('roles')).json();
  const login = { email: 'reviewer@example.test', password: 'StrongPassword1!' };
  await req('members', { ...login, name: 'Finance reviewer', roleId: roles.find((r: { key: string }) => r.key === 'admin').id }, owner, 201);
  const reviewer = cookie(await req('auth/login', login, ''));
  const { expense } = await (
    await req(
      'expenses',
      { title: 'Supplies', amountMinor: 20000, expenseDate: day, currency: 'NGN', paymentMode: 'cash', status: 'submitted', postingAccountId: cost },
      owner,
      201,
    )
  ).json();
  await req('expenses/' + expense.id + '/status', { status: 'approved' }, reviewer);
  const credit = {
    customerId: customer.id,
    issueDate: day,
    currency: 'NGN',
    items: [{ ...items[0], unitPriceMinor: 4000 }],
    postingAccountId: income,
    reason: 'Adjustment',
  };
  await req('credit-notes', credit, owner, 201);
  const updated = await chart();
  const balance = (id: string) => updated.find(a => a.id === id)?.balanceMinor;
  expect(balance(cost)).toBe(20000);
  expect(balance(income)).toBe(-126000);
  expect(updated.find(a => a.number === '4100')?.balanceMinor).toBe(0);
  expect(updated.find(a => a.number === '5110')?.balanceMinor).toBe(0);
}
it('routes document effects and protects scoped recent changes', () => exercise(), 30000);
const url = process.env.POSTING_TEST_DATABASE_URL;
it.skipIf(!url)(
  'checks PostgreSQL document triggers and activity',
  async () => {
    await runMigrations(url!);
    const { db, queryClient } = createDb(url!);
    try {
      await exercise(db);
    } finally {
      await queryClient.end();
    }
  },
  60000,
);

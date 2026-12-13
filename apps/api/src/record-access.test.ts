import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { expect, it } from 'vitest';
import { createDb, runMigrations, type DbClient } from '@crm-studio/db';
import type { RecordDirectory } from '@crm-studio/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';

async function checkAccess(db?: DbClient) {
  const app = createApp({ db, env: loadEnv({ NODE_ENV: 'test', APP_URL: 'https://crm.studio.test', ENCRYPTION_KEY: 'test-enterprise-upgrades-key-32b' }) });
  let owner = '';
  const request = async (path: string, method = 'GET', data?: unknown, token = owner, status = 200) => {
    const res = await app.request('/api/v1/' + path, {
      method,
      headers: { 'content-type': 'application/json', ...(token.startsWith('crm_live_') ? { authorization: 'Bearer ' + token } : { cookie: token }) },
      body: JSON.stringify(data),
    });
    expect(res.status, path + ' ' + (await res.clone().text())).toBe(status);
    return res;
  };
  const cookie = (r: Response) => r.headers.get('set-cookie')!.split(';')[0]!;
  owner = cookie(
    await request(
      'auth/setup',
      'POST',
      {
        workspaceName: 'Record access',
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
  const dir = (await (await request('record-access')).json()) as RecordDirectory;
  const ownerId = dir.staff[0]!.id;
  const roleId = dir.roles.find(r => r.name.toLowerCase().startsWith('admin'))!.id;
  const email = 'staff@example.test';
  const { member, temporaryPassword } = (await (await request('members/invite', 'POST', { email, name: 'Alex', roleId }, owner, 201)).json()) as {
    member: { id: string };
    temporaryPassword: string;
  };
  const staff = cookie(await request('auth/login', 'POST', { email, password: temporaryPassword }, ''));
  const { plainTextKey: key } = (await (
    await request('api-keys', 'POST', { name: 'Access test', scopes: ['customers:read', 'invoices:read'] }, staff, 201)
  ).json()) as { plainTextKey: string };
  const create = async (companyName: string, user: string) =>
    (
      (await (
        await request(
          'customers',
          'POST',
          { companyName, email: 'hidden@example.test', notes: 'Visible notes', currency: 'NGN', taxId: 'secret-tax' },
          user,
          201,
        )
      ).json()) as { customer: { id: string } }
    ).customer.id;
  const mine = await create('Cedar Ltd', staff);
  const other = await create('Maple Ltd', owner);
  const team = ((await (await request('teams', 'POST', { name: 'Sales' }, owner, 201)).json()) as { team: { id: string } }).team;
  const members = (memberIds: string[], status = 200) => request('record-access/teams/' + team.id, 'PUT', { memberIds }, owner, status);
  await members([randomUUID()], 400);
  await members([ownerId, member.id]);
  const stage = ((await (await request('leads/pipeline')).json()) as { stages: { id: string; isWon: boolean; isLost: boolean }[] }).stages.find(
    s => !s.isWon && !s.isLost,
  )!;
  const input = {
    name: 'Contract renewal',
    stageId: stage.id,
    ownerId: member.id,
    currency: 'NGN',
    valueMinor: 123456,
    expectedClose: '2027-04-01',
    leadId: null,
    proposalId: null,
    projectId: null,
  };
  for (const customerId of [mine, other]) await request('sales/deals', 'POST', { ...input, customerId }, staff, 201);
  const get = (path: string, token = staff) => request(path, 'GET', undefined, token);
  const json = async (path: string, token = staff) => (await get(path, token)).json();
  expect(await json('customers')).toMatchObject({ meta: { total: 2 } });
  const replay = () =>
    app.request('/api/v1/customers/' + mine, {
      method: 'PATCH',
      headers: { cookie: staff, 'content-type': 'application/json', 'idempotency-key': 'before-policy' },
      body: JSON.stringify({ status: 'active' }),
    });
  expect((await replay()).status).toBe(200);
  const fields = { email: 'hidden', taxId: 'hidden', notes: 'readOnly', valueMinor: 'hidden', lossReason: 'hidden' };
  const policy = { revision: 0, rules: { [roleId]: { customers: 'team', opportunities: 'team', fields } }, departments: {} };
  await request('record-access', 'PUT', policy, staff, 403);
  await request('record-access', 'PUT', { ...policy, rules: { [randomUUID()]: policy.rules[roleId] } }, owner, 400);
  await request('record-access', 'PUT', policy);
  await request('record-access', 'PUT', policy, owner, 409);
  expect(await json('customers')).toMatchObject({ meta: { total: 2 } });
  expect((await replay()).status).toBe(409);
  const stream = await app.request('/api/v1/events/stream', { headers: { cookie: staff } });
  const reader = stream.body!.getReader();
  try {
    const read = async () => new TextDecoder().decode((await reader.read()).value);
    expect(await read()).toContain('event: connected');
    await members([ownerId]);
    const change = await read();
    expect(change).toContain('/api/v1/record-access');
    expect(change).not.toContain(team.id);
    await request('customers/' + other, 'PATCH', { status: 'inactive' });
    const update = await read();
    expect(update).toContain('"action":"refresh"');
    expect(update).not.toContain(other);
    expect(update).not.toContain(ownerId);
  } finally {
    await reader.cancel();
  }
  await request('customers', 'POST', { companyName: 'Restricted', email: 'private@example.test' }, staff, 403);
  await request('customers/' + mine, 'PATCH', { website: 'https://example.test' }, key, 403);
  for (const token of [staff, key]) {
    const customers = await json('customers', token);
    expect(customers).toMatchObject({ meta: { total: 1 }, customers: [{ id: mine, notes: 'Visible notes' }] });
    expect(JSON.stringify(customers)).not.toMatch(/Maple|secret-tax|hidden@|"email"|"taxId"|contactEmails/);
    expect(await json('customers?email=hidden@example.test', token)).toMatchObject({ meta: { total: 0 } });
    expect(await json('search?q=secret-tax', token)).toMatchObject({ groups: { customers: [] } });
    expect(await json('search?q=Maple', token)).toMatchObject({ groups: { customers: [] } });
    const totals = await json('dashboard/summary', token);
    expect(totals).toMatchObject({ summary: { crm: { totalCustomers: 1, activeCustomers: 1 } } });
    expect(totals).not.toHaveProperty('summary.crm.pipelineValueMinor');
    expect(JSON.stringify(totals)).not.toMatch(/123456|Maple|hidden@|secret-tax/);
    const csv = await (await get('data/export/customers', token)).text();
    expect(csv).toContain('Cedar');
    expect(csv).not.toMatch(/Maple|email|taxId|hidden@|secret-tax/);
    await request('customers/' + other, 'GET', undefined, token, 404);
    await request('invoices', 'GET', undefined, token, 403);
  }
  const detail = await json('customers/' + mine);
  expect(detail).toMatchObject({ customer: { id: mine }, contacts: [], projects: [] });
  expect(detail).not.toHaveProperty('customer.email');
  for (const patch of [{ notes: 'No' }, { email: 'changed@example.test' }, { ownerId: ownerId }])
    await request('customers/' + mine, 'PATCH', patch, staff, 403);
  await request('customers/' + other, 'PATCH', { phone: '555555555' }, staff, 404);
  await request('customers/' + mine, 'PATCH', { website: 'https://cedar.example.test' }, staff);
  expect(await json('customers/' + mine, owner)).toMatchObject({
    customer: { email: 'hidden@example.test', notes: 'Visible notes', website: 'https://cedar.example.test' },
  });
  const overview = (await json('sales/overview')) as { deals: { id: string }[] };
  expect(overview).toMatchObject({ deals: [{ customerId: mine }], targets: [] });
  expect(overview.deals).toHaveLength(1);
  expect(overview.deals[0]).not.toHaveProperty('valueMinor');
  expect(overview.deals[0]).not.toHaveProperty('lossReason');
  const before = (await json('sales/overview', owner)) as { deals: { id: string; customerId: string }[] };
  const outside = before.deals.find(d => d.customerId === other)!;
  await request('sales/deals/' + outside.id, 'PATCH', { stageId: stage.id, version: 1, action: 'qualify' }, staff, 409);
  await request('sales/deals', 'POST', { ...input, customerId: mine }, staff, 403);
  const transition = { action: 'qualify', version: 1, stageId: stage.id };
  await request('sales/deals/' + overview.deals[0]!.id, 'PATCH', { ...transition, lossReason: 'No' }, staff, 403);
  await request('sales/deals/' + overview.deals[0]!.id, 'PATCH', transition, staff);
  const client = new Client({ name: 'record-access', version: '1.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL('https://crm.studio.test/mcp'), {
      fetch: (input, init) => Promise.resolve(app.fetch(input instanceof Request ? input : new Request(input, init))),
      requestInit: { headers: { authorization: 'Bearer ' + key } },
    }),
  );
  try {
    const results = JSON.stringify((await client.callTool({ name: 'search_customers', arguments: {} })).content);
    expect(results).toContain('Cedar');
    expect(results).not.toMatch(/Maple|secret-tax|hidden@/);
    expect((await client.listTools()).tools.map(t => t.name)).not.toContain('list_invoices');
  } finally {
    await client.close();
  }
  await request('record-access', 'PUT', {
    revision: 1,
    rules: { [roleId]: { customers: 'department', opportunities: 'own', fields } },
    departments: { [member.id]: 'Sales', [ownerId]: 'Sales' },
  });
  expect(await json('customers', key)).toMatchObject({ meta: { total: 2 } });
  await request('record-access/customers/' + other, 'PUT', { ownerId: null });
  expect(await json('customers')).toMatchObject({ meta: { total: 1 } });
  await request('record-access/customers/' + other, 'PUT', { ownerId: member.id });
  expect(await json('customers')).toMatchObject({ meta: { total: 2 } });
  await request('record-access', 'PUT', { revision: 2, rules: {}, departments: {} });
  expect(await json('customers/' + mine, key)).toHaveProperty('customer.email', 'hidden@example.test');
}
it('enforces live CRM access across staff, keys, exports, deals, dashboard and MCP', () => checkAccess(), 30000);
const databaseUrl = process.env.RECORD_TEST_DATABASE_URL;
it.skipIf(!databaseUrl)(
  'enforces the same rules with PostgreSQL in a fresh test database',
  async () => {
    await runMigrations(databaseUrl!);
    const { db, queryClient } = createDb(databaseUrl!);
    try {
      await checkAccess(db);
    } finally {
      await queryClient.end();
    }
  },
  60000,
);

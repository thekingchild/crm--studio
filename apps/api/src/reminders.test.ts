import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { auth, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { expect, it, vi } from 'vitest';
import { createDb, runMigrations, type DbClient } from '@crm-studio/db';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { NotificationService } from './services/notification-service.js';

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
  const ownerId = (await setup.json()).user.id;
  const { roles } = await (await req('roles')).json();
  const role = (key: string) => roles.find((r: { key: string }) => r.key === key).id;
  const login = { email: 'team@example.test', password: 'StrongPassword1!' };
  const { member } = await (await req('members', { ...login, name: 'Alex', roleId: role('member') }, owner, 201)).json();
  const staff = cookie(await req('auth/login', login, ''));
  const base = 'auth/connections/';
  const keyInput = { name: 'Assistant', scopes: ['reminders:personal', 'customers:read'] };
  await req(base + 'keys', { ...keyInput, scopes: ['roles:manage'] }, staff, 403);
  const { plainTextKey: key, apiKey } = await (await req(base + 'keys', keyInput, staff, 201)).json();
  expect(apiKey.expiresAt).toBeTruthy();
  await req(base + 'keys', keyInput, key, 403);
  await req('api-keys', undefined, staff, 403);
  await req('reports/subscriptions', undefined, key, 403);
  expect((await (await req(base + 'mine')).json()).keys).toHaveLength(0);
  await req(base + 'keys/' + apiKey.id, undefined, owner, 404, 'DELETE');
  const { endpoint } = await (
    await req(
      'webhooks/endpoints',
      {
        name: 'Alert events',
        url: 'https://hooks.example.test/reminders',
        events: ['reminder.due', 'reminder.voided', 'reminder.restored', 'reminder.deleted'],
      },
      owner,
      201,
    )
  ).json();
  const schedule = { title: 'Check in', kind: 'meeting', start: '2032-01-01T12:00', timezone: 'UTC', leads: [0, 1440], email: true };
  await req('reminders', { ...schedule, audience: 'workspace' }, staff, 403);
  await req('reminders', { ...schedule, audience: 'team', targetId: randomUUID() }, owner, 403);
  const { team } = await (await req('teams', { name: 'Events' }, owner, 201)).json();
  const updateTeam = (memberIds: string[]) => req('record-access/teams/' + team.id, { memberIds }, owner, 200, 'PUT');
  await updateTeam([ownerId, member.id]);
  await req('reminders', { ...schedule, title: 'Team', audience: 'team', targetId: team.id }, owner, 201);
  await req('reminders', { ...schedule, title: 'Direct', audience: 'user', targetId: member.id }, owner, 201);
  const privateOne = await (await req('reminders', { ...schedule, webhook: true }, key, 201)).json();
  const visible = async (token: string) => (await (await req('reminders', undefined, token)).json()).reminders;
  expect(await visible(staff)).toHaveLength(3);
  expect((await visible(staff)).find((r: { title: string }) => r.title === 'Direct')).toMatchObject({ authorName: 'Workspace administrator', authorId: null });
  await req('notifications/inbox', undefined, key, 403);
  expect(await visible(owner)).toHaveLength(2);
  await updateTeam([ownerId]);
  expect(await visible(staff)).toHaveLength(2);
  const url = 'reminders/' + privateOne.id;
  await req(url + '?revision=1', undefined, owner, 404, 'DELETE');
  await req(url + '/void?revision=1', {}, staff);
  await req(url + '/unvoid?revision=1', {}, staff, 409);
  await req(url + '/unvoid?revision=2', {}, staff);
  await req(url + '?revision=3', { ...schedule, webhook: true, title: 'Personal' }, staff, 200, 'PUT');
  const copy = await (await req(url + '/duplicate?revision=4', {}, staff)).json();
  await req('reminders/' + copy.id + '?revision=1', undefined, staff, 200, 'DELETE');
  await req('auth/internal/reminders/tick', {}, '', 401);
  const mail = vi.spyOn(NotificationService.prototype, 'sendTransactionalEmail').mockResolvedValue({} as never);
  const config = vi.spyOn(NotificationService.prototype, 'getEmailConfig').mockResolvedValue({ enabled: true } as never);
  try {
    await req('auth/profile', { prefs: { notifications: { emailReminders: false } } }, staff, 200, 'PATCH');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2031-12-31T12:00:25Z'));
    const ts = String(Date.now());
    const tick = async () =>
      app.request('/api/v1/auth/internal/reminders/tick', {
        method: 'POST',
        headers: {
          'x-crm-worker-ts': ts,
          'x-crm-worker-sig': createHmac('sha256', env.ENCRYPTION_KEY)
            .update('reminder-tick:' + ts)
            .digest('hex'),
        },
      });
    const results = await Promise.all([tick(), tick()]);
    expect((await results[0].json()).processed + (await results[1].json()).processed).toBe(3);
    expect(mail).toHaveBeenCalledTimes(1);
    expect(mail.mock.calls[0]?.[1].to).toBe('owner@example.test');
  } finally {
    vi.useRealTimers();
    mail.mockRestore();
    config.mockRestore();
  }
  expect((await (await req('notifications/inbox', undefined, staff)).json()).notifications.filter((n: { type: string }) => n.type === 'reminder')).toHaveLength(
    2,
  );
  const { deliveries } = await (await req('webhooks/deliveries?endpointId=' + endpoint.id)).json();
  expect(deliveries).toHaveLength(4);
  for (const event of ['reminder.due', 'reminder.voided', 'reminder.restored', 'reminder.deleted']) expect(JSON.stringify(deliveries)).toContain(event);
  expect(JSON.stringify(deliveries)).not.toContain('Personal');
  const mcp = origin + '/mcp';
  const challenge = await app.request('/mcp');
  expect(challenge.headers.get('www-authenticate')).toContain('/.well-known/oauth-protected-resource/mcp');
  expect((await (await app.request('/.well-known/oauth-protected-resource/mcp')).json()).resource).toBe(mcp);
  expect((await (await app.request('/.well-known/oauth-authorization-server')).json()).registration_endpoint).toBe(origin + '/api/v1/' + base + 'register');
  const redirect_uri = 'http://127.0.0.1:9999/callback';
  await req(base + 'register', { redirect_uris: ['http://example.test/callback'] }, '', 400);
  // A client starts with just the MCP URL. Exercise discovery, registration and PKCE via the SDK.
  let info: Awaited<ReturnType<OAuthClientProvider['clientInformation']>>;
  let tokens: Awaited<ReturnType<OAuthClientProvider['tokens']>>;
  let authorizationUrl!: URL;
  let proof = '';
  const provider: OAuthClientProvider = {
    redirectUrl: redirect_uri,
    clientMetadata: {
      client_name: 'SDK',
      redirect_uris: [redirect_uri],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    },
    clientInformation: () => info,
    saveClientInformation: v => {
      info = v;
    },
    tokens: () => tokens,
    saveTokens: v => {
      tokens = v;
    },
    redirectToAuthorization: v => {
      authorizationUrl = v;
    },
    saveCodeVerifier: v => {
      proof = v;
    },
    codeVerifier: () => proof,
  };
  const options = { serverUrl: mcp, fetchFn: (input: string | URL | Request, init?: RequestInit) => Promise.resolve(app.fetch(new Request(input, init))) };
  expect(await auth(provider, options)).toBe('REDIRECT');
  expect(authorizationUrl.pathname).toBe('/connect/mcp');
  const params = { ...Object.fromEntries(authorizationUrl.searchParams), decision: 'allow', userId: member.id };
  await req(base + 'consent', params, owner, 403);
  const { redirect: callback } = await (await req(base + 'consent', params, staff)).json();
  expect(await auth(provider, { ...options, authorizationCode: new URL(callback).searchParams.get('code')! })).toBe('AUTHORIZED');
  expect(provider.tokens()).toMatchObject({ scope: 'mcp' });
  for (const method of ['client_secret_basic', 'client_secret_post']) {
    const registered = await (await req(base + 'register', { redirect_uris: [redirect_uri], token_endpoint_auth_method: method }, '', 201)).json();
    const { client_id, client_secret } = registered;
    const code_verifier = randomBytes(32).toString('base64url');
    const authorization = {
      decision: 'allow',
      userId: member.id,
      client_id,
      redirect_uri,
      resource: mcp,
      response_type: 'code',
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(code_verifier).digest('base64url'),
    };
    const { redirect } = await (await req(base + 'consent', authorization, staff)).json();
    const code = new URL(redirect).searchParams.get('code')!;
    const data = { grant_type: 'authorization_code', code_verifier, redirect_uri, code, client_id };
    const token = (proof: string) =>
      app.request('/api/v1/' + base + 'token', {
        method: 'POST',
        headers: method === 'client_secret_basic' ? { authorization: 'Basic ' + Buffer.from(client_id + ':' + proof).toString('base64') } : undefined,
        body: new URLSearchParams(method === 'client_secret_post' ? { ...data, client_secret: proof } : data),
      });
    expect((await token('invalid')).status).toBe(400);
    expect((await token(client_secret)).status).toBe(200);
  }
  const { client_id } = await (
    await req(base + 'register', { client_name: 'Test client', redirect_uris: [redirect_uri], token_endpoint_auth_method: 'none' }, '', 201)
  ).json();
  const verifier = randomBytes(32).toString('base64url');
  const consent = {
    userId: member.id,
    decision: 'allow',
    client_id,
    redirect_uri,
    resource: mcp,
    response_type: 'code',
    state: 'test',
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  };
  await req(base + 'consent', { ...consent, redirect_uri: redirect_uri + '2' }, staff, 400);
  await req(base + 'consent', { ...consent, resource: origin }, staff, 400);
  await req(base + 'consent', consent, key, 403);
  const redirect = new URL((await (await req(base + 'consent', consent, staff)).json()).redirect);
  expect(redirect.searchParams.get('state')).toBe('test');
  const exchange = (params: Record<string, string>) =>
    app.request('/api/v1/' + base + 'token', { method: 'POST', body: new URLSearchParams({ client_id, resource: mcp, ...params }) });
  const codeGrant = { grant_type: 'authorization_code', redirect_uri, code: redirect.searchParams.get('code')!, code_verifier: verifier };
  expect((await exchange({ ...codeGrant, code_verifier: 'x'.repeat(43) })).status).toBe(400);
  const results = await Promise.all([exchange(codeGrant), exchange(codeGrant)]);
  expect(results.map(r => r.status).sort()).toEqual([200, 400]);
  const { access_token, refresh_token } = await results.find(r => r.ok)!.json();
  await req('reminders', undefined, access_token, 401);
  const client = new Client({ name: 'Reminder test', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(mcp), {
      fetch: (input, init) => Promise.resolve(app.fetch(new Request(input, init))),
      requestInit: { headers: { Authorization: 'Bearer ' + access_token } },
    }),
  );
  expect((await client.listTools()).tools.map(t => t.name)).toContain('create_reminder');
  expect((await client.callTool({ name: 'create_reminder', arguments: { ...schedule, audience: 'workspace' } })).isError).toBe(true);
  expect((await client.callTool({ name: 'create_reminder', arguments: schedule })).isError).toBeFalsy();
  expect(JSON.stringify(await client.callTool({ name: 'list_reminders', arguments: {} }))).toContain('Personal');
  await client.close();
  const refresh = { grant_type: 'refresh_token', refresh_token };
  const rotated = await (await exchange(refresh)).json();
  expect(rotated.access_token).toBeTruthy();
  expect((await exchange(refresh)).status).toBe(400);
  const authMcp = (token: string) => app.request('/mcp', { headers: { authorization: 'Bearer ' + token } });
  expect((await authMcp(access_token)).status).toBe(401);
  const { clients } = await (await req(base + 'mine', undefined, staff)).json();
  await req(base + 'clients/' + clients.find((g: { name: string }) => g.name === 'Test client').id, undefined, staff, 200, 'DELETE');
  expect((await authMcp(rotated.access_token)).status).toBe(401);
  await req('members/' + member.id + '/role', { roleId: role('guest') }, owner, 200, 'PATCH');
  await req('customers', undefined, key, 403);
  await req(base + 'keys/' + apiKey.id, undefined, staff, 200, 'DELETE');
  await req('customers', undefined, key, 401);
}
it('keeps staff keys, MCP consent, private reminders and alerts scoped to live membership', () => exercise(), 30000);
const url = process.env.REMINDER_TEST_DATABASE_URL;
it.skipIf(!url)(
  'checks PostgreSQL claims and OAuth rotation',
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

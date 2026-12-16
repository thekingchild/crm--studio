import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import { PERMISSIONS, updateApiKeyScopesSchema } from '@crm-studio/shared';
import type { Env } from '../config/env.js';
import { sha256Hex } from '../lib/crypto.js';
import { createRequireAuth, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import type { GrantStore } from '../services/mcp-grants.js';
import type { PlatformStore } from '../services/platform-store.js';

const secret = () => randomBytes(32).toString('base64url');
const safeRedirect = z
  .string()
  .max(512)
  .refine(value => {
    try {
      const u = new URL(value);
      return (
        !u.username &&
        !u.password &&
        !value.includes('#') &&
        !/[\s\\]/.test(value) &&
        (u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)))
      );
    } catch {
      return false;
    }
  });
const clientSchema = z.object({
  client_name: z.string().trim().min(1).max(90).default('MCP client'),
  redirect_uris: z.array(safeRedirect).min(1).max(8),
  token_endpoint_auth_method: z.enum(['none', 'client_secret_post', 'client_secret_basic']).default('none'),
});
const keySchema = updateApiKeyScopesSchema.extend({
  name: z.string().trim().min(2).max(80),
  days: z.number().int().min(1).max(365).default(90),
});
const consentSchema = z.object({
  client_id: z.string().max(6400),
  redirect_uri: safeRedirect,
  response_type: z.literal('code'),
  code_challenge_method: z.literal('S256'),
  code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  state: z.string().max(2048).optional(),
  resource: z.string().optional(),
  scope: z.string().optional(),
});
export function connectionRoutes(env: Env, auth: AuthService, platform: PlatformStore, grants: GrantStore) {
  const r = new Hono<{ Variables: AuthContextVariables }>();
  const issuer = new URL(env.APP_URL).origin;
  const resource = issuer + '/mcp';
  const api = '/api/v1/auth/connections' as const;
  const oauth = issuer + api;
  const signature = (data: string) =>
    createHmac('sha256', env.SESSION_SECRET)
      .update('mcp-client:' + resource + ':' + data)
      .digest('base64url');
  const clientSecret = (id: string) =>
    createHmac('sha256', env.SESSION_SECRET)
      .update('mcp-secret:' + resource + ':' + id)
      .digest('base64url');
  // Signed client metadata avoids an unauthenticated, unbounded registration table.
  function client(id: string) {
    const [data, mac, extra] = id.split('.');
    if (!data || !mac || extra !== undefined || !/^[-\w]{43}$/.test(mac) || !timingSafeEqual(Buffer.from(mac), Buffer.from(signature(data)))) return;
    try {
      return clientSchema.parse(JSON.parse(Buffer.from(data, 'base64url').toString()));
    } catch {
      return;
    }
  }
  for (const path of ['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource']) {
    r.get(path, c => c.json({ resource, authorization_servers: [issuer], scopes_supported: ['mcp'], bearer_methods_supported: ['header'] }));
  }
  r.get('/.well-known/oauth-authorization-server', c =>
    c.json({
      issuer,
      authorization_endpoint: issuer + '/connect/mcp',
      registration_endpoint: oauth + '/register',
      token_endpoint: oauth + '/token',
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
      code_challenge_methods_supported: ['S256'],
      scopes_supported: ['mcp'],
      authorization_response_iss_parameter_supported: true,
    }),
  );
  r.post(api + '/register', async c => {
    const parsed = clientSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_client_metadata' }, 400);
    const data = Buffer.from(JSON.stringify({ ...parsed.data, nonce: secret() })).toString('base64url');
    if (data.length > 6200) return c.json({ error: 'invalid_client_metadata' }, 400);
    const client_id = data + '.' + signature(data);
    const credentials = parsed.data.token_endpoint_auth_method === 'none' ? {} : { client_secret: clientSecret(client_id), client_secret_expires_at: 0 };
    return c.json({ ...parsed.data, client_id, ...credentials, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }, 201);
  });
  r.post(api + '/token', async c => {
    if (!c.req.header('content-type')?.startsWith('application/x-www-form-urlencoded')) return c.json({ error: 'invalid_request' }, 400);
    const params = new URLSearchParams(await c.req.text());
    const invalid = () => c.json({ error: 'invalid_grant' }, 400);
    if ([...params.keys()].some(k => params.getAll(k).length !== 1)) return c.json({ error: 'invalid_request' }, 400);
    if (params.has('resource') && params.get('resource') !== resource) return c.json({ error: 'invalid_target' }, 400);
    if (params.has('scope') && params.get('scope') !== 'mcp') return c.json({ error: 'invalid_scope' }, 400);
    const grant = params.get('grant_type');
    if (grant !== 'authorization_code' && grant !== 'refresh_token') return c.json({ error: 'unsupported_grant_type' }, 400);
    const code = grant === 'authorization_code';
    const hash = sha256Hex(params.get(code ? 'code' : 'refresh_token') ?? '');
    const row = await grants.exchange(hash);
    if (!row || code !== !row.accessHash) return invalid();
    const registration = client(row.clientId);
    if (!registration) return invalid();
    const basic = c.req.header('authorization');
    const method = registration.token_endpoint_auth_method;
    let id = params.get('client_id');
    let proof = params.get('client_secret');
    if (method === 'client_secret_basic') {
      if (!basic?.startsWith('Basic ') || proof || (id && id !== row.clientId)) return invalid();
      const pair = Buffer.from(basic.slice(6), 'base64').toString().split(':');
      if (pair.length !== 2) return invalid();
      [id, proof] = [pair[0]!, pair[1]!];
    } else if (basic) return invalid();
    if (id !== row.clientId) return invalid();
    if (method === 'none' ? proof !== null : !proof || !/^[-\w]{43}$/.test(proof) || !timingSafeEqual(Buffer.from(clientSecret(id)), Buffer.from(proof)))
      return invalid();
    if (code) {
      const verifier = params.get('code_verifier') ?? '';
      if (
        row.redirect !== params.get('redirect_uri') ||
        !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) ||
        createHash('sha256').update(verifier).digest('base64url') !== row.challenge
      )
        return invalid();
    }
    const access_token = 'crm_mcp_' + secret(),
      refresh_token = secret();
    const expiresAt = code ? new Date(Date.now() + 90 * 86400000) : row.expiresAt;
    const expires_in = Math.min(3600, Math.floor((+expiresAt - Date.now()) / 1000));
    if (
      expires_in <= 0 ||
      !(await grants.rotate(row, {
        ...row,
        exchangeHash: sha256Hex(refresh_token),
        accessHash: sha256Hex(access_token),
        accessUntil: new Date(Date.now() + expires_in * 1000),
        expiresAt,
      }))
    )
      return invalid();
    return c.json({ token_type: 'Bearer', access_token, refresh_token, expires_in, scope: 'mcp', resource });
  });

  r.use(api + '/*', createRequireAuth(auth), async (c, next) => {
    if (c.get('actorType') !== 'user' || c.get('auth').user.status !== 'active') return c.json({ error: 'Active staff session required.' }, 403);
    await next();
  });
  r.get(api + '/mine', async c => {
    const { workspace, user } = c.get('auth');
    const keys = (await platform.listApiKeys(workspace.id)).filter(k => k.createdById === user.id && !k.revokedAt);
    const clients = (await grants.list(workspace.id, user.id))
      .filter(g => g.accessHash)
      .map(g => ({ id: g.id, name: g.name, origin: new URL(g.redirect).origin, expiresAt: g.expiresAt }));
    return c.json({ keys, clients, resource });
  });
  r.post(api + '/keys', async c => {
    const { workspace, user } = c.get('auth');
    const parsed = keySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Select permissions, a name and a lifetime of 1–365 days.' }, 400);
    const { name, scopes, days } = parsed.data;
    if (scopes.some(s => !user.role.permissions.includes(s))) return c.json({ error: 'Select only permissions you hold.' }, 403);
    const result = await platform.createApiKey(workspace.id, user.id, { name, scopes, expiresAt: new Date(Date.now() + days * 86400000).toISOString() });
    c.set('auditChange', { action: 'privilege', resource: 'api_key', resourceId: result.apiKey.id, after: { permissions: scopes, status: 'created' } });
    return c.json(result, 201);
  });
  r.delete('/api/v1/auth/connections/:kind/:id', async c => {
    const { workspace, user } = c.get('auth');
    const { id, kind } = c.req.param();
    if (!z.uuid().safeParse(id).success) return c.json({ error: 'Invalid ID.' }, 400);
    const revoked =
      kind === 'clients'
        ? await grants.revoke(workspace.id, user.id, id)
        : kind === 'keys' &&
          (await platform.listApiKeys(workspace.id)).some(k => k.id === id && k.createdById === user.id) &&
          (await platform.revokeApiKey(workspace.id, id));
    if (!revoked) return c.json({ error: 'Connection not found.' }, 404);
    c.set('auditChange', { action: 'privilege', resource: 'api_key', resourceId: id, after: { status: 'revoked' } });
    return c.json({ ok: true });
  });
  r.post(api + '/consent', async c => {
    if (c.req.header('content-type')?.split(';')[0] !== 'application/json') return c.json({ error: 'JSON required.' }, 415);
    const parsed = consentSchema.extend({ decision: z.enum(['preview', 'allow', 'deny']), userId: z.uuid() }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Invalid connection request. Start again in your MCP client.' }, 400);
    const p = parsed.data;
    if (p.userId !== c.get('auth').user.id) return c.json({ error: 'Your account changed. Restart the connection.' }, 403);
    const registered = client(p.client_id);
    if (
      !registered ||
      !registered.redirect_uris.includes(p.redirect_uri) ||
      (p.resource !== undefined && p.resource !== resource) ||
      (p.scope && p.scope !== 'mcp')
    )
      return c.json({ error: 'The client, callback address or requested access is invalid.' }, 400);
    const url = new URL(p.redirect_uri);
    if (p.decision === 'preview') return c.json({ name: registered.client_name, origin: url.origin });
    const { workspace, user } = c.get('auth');
    url.searchParams.set('iss', issuer);
    if (p.state !== undefined) url.searchParams.set('state', p.state);
    if (p.decision === 'deny') url.searchParams.set('error', 'access_denied');
    else {
      const code = secret(),
        id = randomUUID();
      const scopes = PERMISSIONS.filter(s => user.role.permissions.includes(s));
      await grants.issue({
        id,
        userId: user.id,
        workspaceId: workspace.id,
        clientId: p.client_id,
        redirect: p.redirect_uri,
        name: registered.client_name,
        challenge: p.code_challenge,
        scopes,
        exchangeHash: sha256Hex(code),
        accessHash: null,
        accessUntil: null,
        expiresAt: new Date(Date.now() + 120000),
      });
      c.set('auditChange', { action: 'privilege', resource: 'api_key', resourceId: id, after: { status: 'created', permissions: scopes } });
      url.searchParams.set('code', code);
    }
    return c.json({ redirect: url.href });
  });
  return r;
}

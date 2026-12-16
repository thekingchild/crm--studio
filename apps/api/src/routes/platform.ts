import { Hono } from 'hono';
import { z } from 'zod';
import { PERMISSIONS, WEBHOOK_EVENT_TYPES, updateApiKeyScopesSchema, type WebhookEventType } from '@crm-studio/shared';
import type { Env } from '../config/env.js';
import { validateWebhookUrlSyntax } from '../lib/ssrf.js';
import { createRequireAuth, requireAnyPermission, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import type { PlatformStore } from '../services/platform-store.js';
import type { WebhookDispatcher } from '../services/webhook-dispatcher.js';

const webhookEventEnum = z.enum(WEBHOOK_EVENT_TYPES);

const createApiKeySchema = z.object({
  name: z.string().trim().min(2, 'Key name must be at least 2 characters').max(80),
  ...updateApiKeyScopesSchema.shape,
  rateLimitPerMin: z.coerce.number().int().min(10).max(6000).optional(),
  expiresAt: z.string().datetime().nullable().optional(),
});

const createWebhookSchema = z.object({
  name: z.string().trim().min(2).max(100),
  url: z.string().trim().url('Must be a valid http(s) URL'),
  events: z.array(webhookEventEnum).default([]),
  description: z.string().trim().max(300).optional(),
  isActive: z.boolean().optional(),
});

const updateWebhookSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  url: z.string().trim().url().optional(),
  events: z.array(webhookEventEnum).optional(),
  description: z.string().trim().max(300).optional(),
  isActive: z.boolean().optional(),
});

function scopeGrantError(auth: AuthContextVariables['auth'], scopes: string[]) {
  if (auth.user.role.key === 'owner') return null;
  const held = new Set<string>(auth.user.role.permissions);
  const disallowed = scopes.filter(scope => !held.has(scope));
  if (!disallowed.length) return null;
  return {
    error: `Cannot grant API key scopes you do not hold: ${disallowed.slice(0, 5).join(', ')}`,
    code: 'PRIVILEGE_ESCALATION_DENIED',
  };
}

export function createPlatformRoutes(authService: AuthService, platformStore: PlatformStore, webhookDispatcher: WebhookDispatcher, env?: Env) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  const requireHttps = env?.NODE_ENV === 'production';
  const requireAuth = createRequireAuth(authService);
  router.use('/api-keys', requireAuth);
  router.use('/api-keys/*', requireAuth);
  router.use('/api-keys/*', async (c, next) => {
    if (c.get('actorType') !== 'user') return c.json({ error: 'Staff session required.' }, 403);
    await next();
  });
  router.use('/webhooks/endpoints', requireAuth);
  router.use('/webhooks/endpoints/*', requireAuth);
  router.use('/webhooks/deliveries', requireAuth);
  router.use('/webhooks/deliveries/*', requireAuth);
  router.use('/audit-logs', requireAuth);

  // ---------- Scoped API Keys ----------
  router.get('/api-keys', requirePermission('api_keys:manage'), async c => {
    const auth = c.get('auth');
    const items = await platformStore.listApiKeys(auth.workspace.id);
    return c.json({ apiKeys: items, availableScopes: PERMISSIONS });
  });

  router.post('/api-keys', requirePermission('api_keys:manage'), async c => {
    const auth = c.get('auth');
    const parsed = createApiKeySchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid API key payload', code: 'VALIDATION_ERROR' }, 400);
    }
    const error = scopeGrantError(auth, parsed.data.scopes);
    if (error) return c.json(error, 403);
    const created = await platformStore.createApiKey(auth.workspace.id, auth.user.id, {
      name: parsed.data.name,
      scopes: parsed.data.scopes,
      rateLimitPerMin: parsed.data.rateLimitPerMin,
      expiresAt: parsed.data.expiresAt ?? null,
    });
    await platformStore.recordAuditLog({
      workspaceId: auth.workspace.id,
      actorId: auth.user.id,
      actorType: c.get('actorType') ?? 'user',
      verb: 'created api key',
      entityType: 'api_key',
      entityId: created.apiKey.id,
      metadataJson: { scopes: created.apiKey.scopes },
    });
    c.set('auditChange', {
      action: 'privilege',
      resource: 'api_key',
      resourceId: created.apiKey.id,
      after: { permissions: created.apiKey.scopes, status: 'created' },
    });
    return c.json(created, 201);
  });

  router.patch('/api-keys/:id', requirePermission('api_keys:manage'), async c => {
    const auth = c.get('auth');
    const id = c.req.param('id');
    const parsed = updateApiKeyScopesSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success || !z.uuid().safeParse(id).success) {
      return c.json({ error: parsed.error?.issues[0]?.message ?? 'Invalid API key ID', code: 'VALIDATION_ERROR' }, 400);
    }
    const error = scopeGrantError(auth, parsed.data.scopes);
    if (error) return c.json(error, 403);
    const previous = (await platformStore.listApiKeys(auth.workspace.id)).find(k => k.id === id)?.scopes;
    const apiKey = await platformStore.updateApiKeyScopes(auth.workspace.id, id, parsed.data.scopes);
    if (!apiKey) return c.json({ error: 'Active API key not found', code: 'NOT_FOUND' }, 404);
    await platformStore.recordAuditLog({
      workspaceId: auth.workspace.id,
      actorId: auth.user.id,
      actorType: c.get('actorType') ?? 'user',
      verb: 'updated api key scopes',
      entityType: 'api_key',
      entityId: id,
      metadataJson: { scopes: apiKey.scopes },
    });
    c.set('auditChange', {
      action: 'privilege',
      resource: 'api_key',
      resourceId: id,
      before: { permissions: previous },
      after: { permissions: apiKey.scopes },
    });
    return c.json({ apiKey });
  });

  router.delete('/api-keys/:id', requirePermission('api_keys:manage'), async c => {
    const auth = c.get('auth');
    const id = c.req.param('id');
    const previous = (await platformStore.listApiKeys(auth.workspace.id)).find(k => k.id === id)?.scopes;
    const revoked = await platformStore.revokeApiKey(auth.workspace.id, id);
    if (!revoked) return c.json({ error: 'API key not found', code: 'NOT_FOUND' }, 404);
    await platformStore.recordAuditLog({
      workspaceId: auth.workspace.id,
      actorId: auth.user.id,
      actorType: c.get('actorType') ?? 'user',
      verb: 'revoked api key',
      entityType: 'api_key',
      entityId: id,
    });
    c.set('auditChange', { action: 'privilege', resource: 'api_key', resourceId: id, before: { permissions: previous }, after: { status: 'revoked' } });
    return c.json({ ok: true });
  });

  // ---------- Outgoing Webhooks ----------
  router.get('/webhooks/endpoints', requireAnyPermission('webhooks:manage', 'api_keys:manage'), async c => {
    const auth = c.get('auth');
    const endpoints = await platformStore.listWebhookEndpoints(auth.workspace.id);
    return c.json({ endpoints, availableEvents: WEBHOOK_EVENT_TYPES });
  });

  router.post('/webhooks/endpoints', requireAnyPermission('webhooks:manage', 'api_keys:manage'), async c => {
    const auth = c.get('auth');
    const parsed = createWebhookSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid webhook payload', code: 'VALIDATION_ERROR' }, 400);
    }
    const urlError = validateWebhookUrlSyntax(parsed.data.url, { requireHttps });
    if (urlError) {
      return c.json({ error: urlError, code: 'INVALID_WEBHOOK_URL' }, 400);
    }
    const created = await platformStore.createWebhookEndpoint(auth.workspace.id, auth.user.id, {
      name: parsed.data.name,
      url: parsed.data.url,
      events: parsed.data.events as WebhookEventType[],
      description: parsed.data.description,
      isActive: parsed.data.isActive,
    });
    await platformStore.recordAuditLog({
      workspaceId: auth.workspace.id,
      actorId: auth.user.id,
      actorType: c.get('actorType') ?? 'user',
      verb: 'created webhook endpoint',
      entityType: 'webhook_endpoint',
      entityId: created.endpoint.id,
      metadataJson: { events: created.endpoint.events },
    });
    c.set('auditChange', {
      action: 'integration',
      resource: 'webhook',
      resourceId: created.endpoint.id,
      after: { status: 'created', enabled: created.endpoint.isActive },
    });

    return c.json(created, 201);
  });

  router.patch('/webhooks/endpoints/:id', requireAnyPermission('webhooks:manage', 'api_keys:manage'), async c => {
    const auth = c.get('auth');
    const parsed = updateWebhookSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid update payload', code: 'VALIDATION_ERROR' }, 400);
    }
    if (parsed.data.url) {
      const urlError = validateWebhookUrlSyntax(parsed.data.url, { requireHttps });
      if (urlError) {
        return c.json({ error: urlError, code: 'INVALID_WEBHOOK_URL' }, 400);
      }
    }
    const updated = await platformStore.updateWebhookEndpoint(auth.workspace.id, c.req.param('id'), {
      ...parsed.data,
      events: parsed.data.events as WebhookEventType[] | undefined,
    });
    if (!updated) return c.json({ error: 'Webhook endpoint not found', code: 'NOT_FOUND' }, 404);
    c.set('auditChange', { action: 'integration', resource: 'webhook', resourceId: updated.id, after: { status: 'updated', enabled: updated.isActive } });
    return c.json({ endpoint: updated });
  });

  router.delete('/webhooks/endpoints/:id', requireAnyPermission('webhooks:manage', 'api_keys:manage'), async c => {
    const auth = c.get('auth');
    const deleted = await platformStore.deleteWebhookEndpoint(auth.workspace.id, c.req.param('id'));
    if (!deleted) return c.json({ error: 'Webhook endpoint not found', code: 'NOT_FOUND' }, 404);
    c.set('auditChange', { action: 'integration', resource: 'webhook', resourceId: c.req.param('id'), after: { status: 'deleted' } });

    return c.json({ ok: true });
  });

  router.post('/webhooks/endpoints/:id/test', requireAnyPermission('webhooks:manage', 'api_keys:manage'), async c => {
    const auth = c.get('auth');
    const delivery = await webhookDispatcher.sendTestEvent(auth.workspace.id, c.req.param('id'));
    if (!delivery) return c.json({ error: 'Webhook endpoint not found', code: 'NOT_FOUND' }, 404);
    return c.json({ delivery });
  });

  router.get('/webhooks/deliveries', requireAnyPermission('webhooks:manage', 'api_keys:manage'), async c => {
    const auth = c.get('auth');
    const endpointId = c.req.query('endpointId') || undefined;
    const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') || 50)));
    const deliveries = await platformStore.listWebhookDeliveries(auth.workspace.id, endpointId, limit);
    return c.json({ deliveries });
  });

  router.post('/webhooks/deliveries/:id/retry', requireAnyPermission('webhooks:manage', 'api_keys:manage'), async c => {
    const auth = c.get('auth');
    const delivery = await webhookDispatcher.retryDelivery(auth.workspace.id, c.req.param('id'));
    if (!delivery) return c.json({ error: 'Webhook delivery not found', code: 'NOT_FOUND' }, 404);
    return c.json({ delivery });
  });

  // ---------- Audit Logs (User / API Key / MCP Agent) ----------
  router.get('/audit-logs', requirePermission('api_keys:manage'), async c => {
    const auth = c.get('auth');
    const actorType = c.req.query('actorType') || undefined;
    const entityType = c.req.query('entityType') || undefined;
    const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') || 100)));
    const logs = await platformStore.listAuditLogs(auth.workspace.id, { actorType, entityType, limit });
    return c.json({ logs });
  });

  return router;
}

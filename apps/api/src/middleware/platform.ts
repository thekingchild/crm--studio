import { recordAccess } from '../services/record-access.js';
import { createMiddleware } from 'hono/factory';
import type { Redis } from 'ioredis';
import { RateLimiterMemory, RateLimiterRedis, RateLimiterRes } from 'rate-limiter-flexible';
import { sha256Hex } from '../lib/crypto.js';
import type { AuthService } from '../services/auth-service.js';
import type { PlatformStore } from '../services/platform-store.js';
import type { PortalService } from '../services/portal-service.js';

export interface RateLimiterOptions {
  redis?: Redis;
  defaultLimitPerMin?: number;
  windowMs?: number;
}

/**
 * Standard rate-limiter-flexible API rate limiter (atomic Redis Lua scripts with
 * automatic TTL-evicting in-memory insurance fallback).
 * Enforces per-API-key rate limits (if Bearer/X-API-Key is present) or per-IP limits.
 */
export function createRateLimitMiddleware(authService: AuthService, opts: RateLimiterOptions = {}) {
  const defaultLimit = opts.defaultLimitPerMin ?? 240;
  const durationSec = Math.max(1, Math.ceil((opts.windowMs ?? 60_000) / 1000));

  // Cache limiters per distinct `points` budget (bounded) so per-API-key quotas stay atomic
  const memLimiters = new Map<number, RateLimiterMemory>();
  const redisLimiters = new Map<number, RateLimiterRedis>();

  function getLimiterPair(points: number): { mem: RateLimiterMemory; redis: RateLimiterRedis | null } {
    let mem = memLimiters.get(points);
    if (!mem) {
      if (memLimiters.size > 200) {
        memLimiters.clear();
        redisLimiters.clear();
      }
      mem = new RateLimiterMemory({
        keyPrefix: `rl_${points}`,
        points,
        duration: durationSec,
      });
      memLimiters.set(points, mem);
    }

    let redisLim: RateLimiterRedis | null = null;
    if (opts.redis) {
      redisLim = redisLimiters.get(points) ?? null;
      if (!redisLim) {
        redisLim = new RateLimiterRedis({
          storeClient: opts.redis,
          keyPrefix: `rl_${points}`,
          points,
          duration: durationSec,
          insuranceLimiter: mem,
        });
        redisLimiters.set(points, redisLim);
      }
    }
    return { mem, redis: redisLim };
  }

  return createMiddleware(async (c, next) => {
    const path = c.req.path;
    if (path === '/health' || path === '/health/live' || path === '/health/ready' || path === '/api/openapi.json' || path === '/api/docs') {
      await next();
      return;
    }

    const authHeader = c.req.header('authorization');
    const apiKeyHeader = c.req.header('x-api-key');
    const rawKey = apiKeyHeader?.trim() || (authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '');

    const xRealIp = c.req.header('x-real-ip')?.trim();
    const xff = c.req.header('x-forwarded-for');
    const clientIp = xRealIp || (xff ? xff.split(',')[0]?.trim() : '') || 'local';

    let bucketKey = `ip:${clientIp}`;
    let limit = defaultLimit;

    if (rawKey.startsWith('crm_live_') || (path === '/mcp' && rawKey.startsWith('crm_mcp_'))) {
      const resolved = await authService.resolveApiKeySession(rawKey);
      if (resolved) {
        bucketKey = `apikey:${resolved.apiKey.id}`;
        limit = resolved.apiKey.rateLimitPerMin;
      }
    }

    const { mem, redis } = getLimiterPair(limit);
    const activeLimiter = redis && opts.redis?.status === 'ready' ? redis : mem;

    try {
      const res = await activeLimiter.consume(bucketKey, 1);
      const resetAtSec = Math.ceil((Date.now() + res.msBeforeNext) / 1000);
      c.header('X-RateLimit-Limit', String(limit));
      c.header('X-RateLimit-Remaining', String(Math.max(0, res.remainingPoints)));
      c.header('X-RateLimit-Reset', String(resetAtSec));
    } catch (rej) {
      const rlRes = rej instanceof RateLimiterRes ? rej : null;
      const msBeforeNext = rlRes?.msBeforeNext ?? durationSec * 1000;
      const resetAtSec = Math.ceil((Date.now() + msBeforeNext) / 1000);
      const retryAfterSec = Math.max(1, Math.ceil(msBeforeNext / 1000));
      c.header('X-RateLimit-Limit', String(limit));
      c.header('X-RateLimit-Remaining', '0');
      c.header('X-RateLimit-Reset', String(resetAtSec));
      c.header('Retry-After', String(retryAfterSec));
      return c.json(
        {
          error: 'Rate limit exceeded. Please retry after the current window resets.',
          code: 'RATE_LIMIT_EXCEEDED',
          limit,
          resetAt: new Date(resetAtSec * 1000).toISOString(),
        },
        429,
      );
    }

    await next();
  });
}

const IDEMPOTENCY_EXCLUDED_PREFIXES = [
  '/api/v1/media',
  '/api/v1/reminders',
  '/api/v1/brokerage',
  '/api/v1/editor-drafts/',
  // Always recheck task visibility and workspace consent. Never persist suggestions.
  '/api/v1/assistant',
  '/api/v1/credential-rotations',
  '/api/v1/backups/s3',
  '/api/v1/privacy',
  '/api/v1/auth/',
  '/api/v1/portal/auth/',
  '/api/v1/portal/impersonation/',
  '/api/v1/api-keys',
  '/api/v1/security-audit/',
  '/api/v1/record-access',
  '/api/v1/members/invite',
  '/api/v1/webhooks/endpoints',
  // Preview must reflect current overlaps and must not persist uncommitted bank data.
  '/api/v1/accounting/statements/preview',
  '/api/v1/accounting/settlements/preview',
];

const IDEMPOTENCY_EXCLUDED_SUBSTRINGS = ['/portal/impersonate', '/portal/magic-link'];

/**
 * Idempotency-Key middleware for mutating /api/v1/* endpoints (POST/PUT/PATCH).
 * Replays stored JSON responses for identical actor+key+method+path+body; rejects body conflicts with 409.
 */
export function createIdempotencyMiddleware(platformStore: PlatformStore, authService: AuthService, portalService?: PortalService) {
  return createMiddleware(async (c, next) => {
    const method = c.req.method.toUpperCase();
    if (!['POST', 'PUT', 'PATCH'].includes(method)) {
      await next();
      return;
    }

    const idempotencyKey = c.req.header('idempotency-key')?.trim();
    if (!idempotencyKey) {
      await next();
      return;
    }

    const reqPath = c.req.path;
    if (
      // Never replay an earlier authorization for an exact-version decision or upload.
      /^\/api\/v1\/(?:portal\/)?projects\/[^/]+\/reviews(?:\/[^/]+\/decision)?\/?$/.test(reqPath) ||
      IDEMPOTENCY_EXCLUDED_PREFIXES.some(prefix => reqPath === prefix || reqPath.startsWith(prefix)) ||
      IDEMPOTENCY_EXCLUDED_SUBSTRINGS.some(sub => reqPath.includes(sub))
    ) {
      await next();
      return;
    }

    // Scope idempotency strictly per (workspace, authenticated actor identity, role/scope)
    const authHeader = c.req.header('authorization');
    const apiKeyHeader = c.req.header('x-api-key');
    const cookieHeader = c.req.header('cookie') || '';
    const staffCookieMatch = cookieHeader.match(/(?:^|;\s*)crm_studio_session=([^;]+)/);
    const portalCookieMatch = cookieHeader.match(/(?:^|;\s*)crm_studio_portal_session=([^;]+)/);
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const staffOrApiToken = apiKeyHeader?.trim() || bearerToken || staffCookieMatch?.[1] || '';

    let workspaceId: string | null = null;
    let actorScope: string | null = null;
    let scopeFingerprint = '';

    if (c.get('portalDocument')) {
      const session = c.get('portalDocument').session;
      workspaceId = session.workspace.id;
      actorScope = 'portal:' + session.contact.id + ':' + session.customer.id;
      scopeFingerprint = JSON.stringify(session.contact.permissions);
    } else if (reqPath.startsWith('/api/v1/portal/')) {
      const portalToken = bearerToken || portalCookieMatch?.[1];
      if (portalToken && portalService) {
        const portalSession = await portalService.resolveSession(portalToken);
        if (portalSession) {
          workspaceId = portalSession.workspace.id;
          scopeFingerprint = JSON.stringify(portalSession.contact.permissions);
          actorScope = `portal:${portalSession.contact.id}:${portalSession.customer.id}`;
        }
      }
    } else if (staffOrApiToken.startsWith('crm_live_')) {
      const resolved = await authService.resolveApiKeySession(staffOrApiToken);
      if (resolved) {
        workspaceId = resolved.session.workspace.id;
        actorScope = `api_key:${resolved.apiKey.id}`;
        // Keep the same idempotency slot so a permission change cannot replay old data or repeat a write.
        scopeFingerprint = JSON.stringify([...resolved.apiKey.scopes].sort());
      }
    } else if (staffOrApiToken) {
      const resolved = await authService.resolveSession(staffOrApiToken);
      if (resolved) {
        workspaceId = resolved.workspace.id;
        actorScope = `user:${resolved.user.id}:${resolved.user.role.id}`;
      }
    }

    if (!workspaceId || !actorScope) {
      // Only allow anonymous idempotency caching on intentionally public/webhook endpoints
      if (reqPath.startsWith('/api/v1/public/') || reqPath.startsWith('/api/v1/webhooks/')) {
        workspaceId = 'global';
        actorScope = 'public';
      } else {
        await next();
        return;
      }
    }

    const scopedKey = `${sha256Hex(actorScope).slice(0, 16)}:${idempotencyKey}`;
    const rawBody = await c.req.raw
      .clone()
      .text()
      .catch(() => '');
    const requestHash = sha256Hex(`${method}:${reqPath}:${scopeFingerprint}${rawBody}`);

    const existing = await platformStore.getIdempotencyRecord(workspaceId, scopedKey, method, reqPath);
    if (existing) {
      // A customer or its owner can have moved to another team since this response was cached.
      if (recordAccess())
        return c.json({ error: 'Review the original operation before retrying with current record access.', code: 'IDEMPOTENCY_CONFLICT' }, 409);
      if (existing.requestHash !== requestHash) {
        return c.json(
          {
            error: 'Idempotency-Key was already used with a different request payload or API key scope set.',
            code: 'IDEMPOTENCY_CONFLICT',
          },
          409,
        );
      }
      c.header('Idempotency-Key', idempotencyKey);
      c.header('Idempotency-Replayed', 'true');
      return c.json(existing.responseBody, existing.statusCode as 200);
    }

    await next();

    const contentType = c.res.headers.get('content-type') || '';
    if (c.res.status >= 200 && c.res.status < 500 && c.res.status !== 401 && c.res.status !== 403 && contentType.includes('application/json')) {
      try {
        const cloned = c.res.clone();
        const body = await cloned.json();
        await platformStore.saveIdempotencyRecord({
          workspaceId,
          idempotencyKey: scopedKey,
          method,
          path: reqPath,
          requestHash,
          statusCode: c.res.status,
          responseBody: body,
          expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        });
        c.header('Idempotency-Key', idempotencyKey);
        c.header('Idempotency-Replayed', 'false');
      } catch {
        // Non-JSON or unreadable response body — skip caching safely
      }
    }
  });
}

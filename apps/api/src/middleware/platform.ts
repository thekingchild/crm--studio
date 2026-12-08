import { createMiddleware } from 'hono/factory';
import type { Redis } from 'ioredis';
import { sha256Hex } from '../lib/crypto.js';
import type { AuthService } from '../services/auth-service.js';
import type { PlatformStore } from '../services/platform-store.js';

interface MemoryBucket {
  count: number;
  resetAtMs: number;
}

export interface RateLimiterOptions {
  redis?: Redis;
  defaultLimitPerMin?: number;
  windowMs?: number;
}

/**
 * Redis-backed fixed-window rate limiter with seamless in-memory fallback.
 * Enforces per-API-key rate limits (if Bearer/X-API-Key is present) or per-IP limits.
 */
export function createRateLimitMiddleware(authService: AuthService, opts: RateLimiterOptions = {}) {
  const defaultLimit = opts.defaultLimitPerMin ?? 240;
  const windowMs = opts.windowMs ?? 60_000;
  const memBuckets = new Map<string, MemoryBucket>();

  return createMiddleware(async (c, next) => {
    const path = c.req.path;
    if (path === '/health' || path === '/health/live' || path === '/api/openapi.json' || path === '/api/docs') {
      await next();
      return;
    }

    const authHeader = c.req.header('authorization');
    const apiKeyHeader = c.req.header('x-api-key');
    const rawKey = apiKeyHeader?.trim() || (authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '');

    let bucketKey = `ip:${c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || c.req.header('x-real-ip') || 'local'}`;
    let limit = defaultLimit;

    if (rawKey.startsWith('crm_live_')) {
      const resolved = await authService.resolveApiKeySession(rawKey);
      if (resolved) {
        bucketKey = `apikey:${resolved.apiKey.id}`;
        limit = resolved.apiKey.rateLimitPerMin;
      }
    }

    const now = Date.now();
    const windowSlot = Math.floor(now / windowMs);
    const resetAtSec = Math.ceil(((windowSlot + 1) * windowMs) / 1000);
    let count = 0;

    let usedRedis = false;
    if (opts.redis && opts.redis.status === 'ready') {
      try {
        const rKey = `rl:${bucketKey}:${windowSlot}`;
        count = await opts.redis.incr(rKey);
        if (count === 1) {
          await opts.redis.pexpire(rKey, windowMs);
        }
        usedRedis = true;
      } catch {
        usedRedis = false;
      }
    }

    if (!usedRedis) {
      const mKey = `${bucketKey}:${windowSlot}`;
      let bucket = memBuckets.get(mKey);
      if (!bucket || bucket.resetAtMs <= now) {
        bucket = { count: 0, resetAtMs: (windowSlot + 1) * windowMs };
        memBuckets.set(mKey, bucket);
        // Periodic sweep to keep map bounded
        if (memBuckets.size > 2000) {
          for (const [k, v] of memBuckets.entries()) {
            if (v.resetAtMs <= now) memBuckets.delete(k);
          }
        }
      }
      bucket.count += 1;
      count = bucket.count;
    }

    const remaining = Math.max(0, limit - count);
    c.header('X-RateLimit-Limit', String(limit));
    c.header('X-RateLimit-Remaining', String(remaining));
    c.header('X-RateLimit-Reset', String(resetAtSec));

    if (count > limit) {
      c.header('Retry-After', String(Math.max(1, resetAtSec - Math.floor(now / 1000))));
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

/**
 * Idempotency-Key middleware for mutating /api/v1/* endpoints (POST/PUT/PATCH).
 * Replays stored JSON responses for identical key+method+path+body; rejects body conflicts with 409.
 */
export function createIdempotencyMiddleware(platformStore: PlatformStore, authService: AuthService) {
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

    // Scope idempotency per workspace if authenticated, otherwise per anonymous namespace
    const authHeader = c.req.header('authorization');
    const apiKeyHeader = c.req.header('x-api-key');
    const cookieHeader = c.req.header('cookie') || '';
    const sessionCookieMatch = cookieHeader.match(/(?:^|;\s*)crm_studio_session=([^;]+)/);
    const token = apiKeyHeader?.trim() || (authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '') || sessionCookieMatch?.[1] || '';

    let workspaceId = 'global';
    if (token.startsWith('crm_live_')) {
      const resolved = await authService.resolveApiKeySession(token);
      if (resolved) workspaceId = resolved.session.workspace.id;
    } else if (token) {
      const resolved = await authService.resolveSession(token);
      if (resolved) workspaceId = resolved.workspace.id;
    }

    const reqPath = c.req.path;
    const rawBody = await c.req.raw
      .clone()
      .text()
      .catch(() => '');
    const requestHash = sha256Hex(`${method}:${reqPath}:${rawBody}`);

    const existing = await platformStore.getIdempotencyRecord(workspaceId, idempotencyKey, method, reqPath);
    if (existing) {
      if (existing.requestHash !== requestHash) {
        return c.json(
          {
            error: 'Idempotency-Key was already used with a different request payload.',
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
    if (c.res.status >= 200 && c.res.status < 500 && contentType.includes('application/json')) {
      try {
        const cloned = c.res.clone();
        const body = await cloned.json();
        await platformStore.saveIdempotencyRecord({
          workspaceId,
          idempotencyKey,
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

import { createMiddleware } from 'hono/factory';
import type { Redis } from 'ioredis';
import type { Env } from '../config/env.js';

/**
 * Sets standard production HTTP security headers on every response.
 */
export function createSecurityHeadersMiddleware(env: Env) {
  return createMiddleware(async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');

    if (env.NODE_ENV === 'production') {
      c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    // Allow Scalar interactive API docs CDN on /api/docs; strict CSP elsewhere
    if (!c.req.path.startsWith('/api/docs')) {
      c.header(
        'Content-Security-Policy',
        "default-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'",
      );
    }
  });
}

function extractOrigin(urlOrOrigin: string | undefined): string | null {
  if (!urlOrOrigin) return null;
  try {
    return new URL(urlOrOrigin).origin.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Verifies Origin/Referer on cookie-authenticated state-changing requests (POST/PUT/PATCH/DELETE)
 * to defend against Cross-Site Request Forgery (CSRF).
 * Allows Bearer/X-API-Key clients, public webhooks, and same-origin browser requests cleanly.
 */
export function createCsrfProtectionMiddleware(env: Env) {
  const allowedOrigins = new Set<string>(['http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:4000', 'http://127.0.0.1:4000']);
  const appOrigin = extractOrigin(env.APP_URL);
  if (appOrigin) allowedOrigins.add(appOrigin);

  return createMiddleware(async (c, next) => {
    const method = c.req.method.toUpperCase();
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      await next();
      return;
    }

    // Inbound third-party webhooks & public form submissions are cross-origin by design
    if (c.req.path.startsWith('/api/v1/webhooks/') || c.req.path.startsWith('/api/v1/public/')) {
      await next();
      return;
    }

    // Token-authenticated API clients are immune to cookie CSRF
    if (c.req.header('authorization')?.startsWith('Bearer ') || c.req.header('x-api-key')) {
      await next();
      return;
    }

    const cookie = c.req.header('cookie') || '';
    const hasSessionCookie = cookie.includes('crm_studio_session=') || cookie.includes('crm_portal_session=');
    if (!hasSessionCookie) {
      await next();
      return;
    }

    const reqOrigin = extractOrigin(c.req.header('origin')) ?? extractOrigin(c.req.header('referer'));
    // If browser supplied an Origin or Referer, it MUST match our trusted origins or request Host
    if (reqOrigin) {
      const host = c.req.header('x-forwarded-host') || c.req.header('host');
      const proto = c.req.header('x-forwarded-proto') || 'http';
      const selfOrigin = host ? `${proto}://${host}`.toLowerCase() : null;
      if (!allowedOrigins.has(reqOrigin) && reqOrigin !== selfOrigin) {
        return c.json(
          {
            error: 'Cross-origin request rejected by CSRF protection.',
            code: 'CSRF_ORIGIN_MISMATCH',
          },
          403,
        );
      }
    }

    await next();
  });
}

export interface AuthBruteForceOptions {
  redis?: Redis;
  maxAttempts?: number;
  windowMs?: number;
}

/**
 * Strict brute-force rate limiter for authentication & password-reset endpoints.
 */
export function createAuthBruteForceMiddleware(opts: AuthBruteForceOptions = {}) {
  const maxAttempts = opts.maxAttempts ?? 10;
  const windowMs = opts.windowMs ?? 15 * 60_000;
  const memBuckets = new Map<string, { count: number; resetAtMs: number }>();

  return createMiddleware(async (c, next) => {
    if (c.req.method.toUpperCase() !== 'POST') {
      await next();
      return;
    }

    const ip = c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || c.req.header('x-real-ip') || 'local';
    let emailPart = '';
    try {
      const body = (await c.req.raw.clone().json()) as { email?: string };
      if (typeof body?.email === 'string') emailPart = body.email.trim().toLowerCase();
    } catch {
      /* ignore non-JSON */
    }

    const bucketKey = `authbf:${c.req.path}:${ip}:${emailPart || 'any'}`;
    const now = Date.now();
    const slot = Math.floor(now / windowMs);
    const resetAtSec = Math.ceil(((slot + 1) * windowMs) / 1000);
    let count = 0;

    let usedRedis = false;
    if (opts.redis && opts.redis.status === 'ready') {
      try {
        const rKey = `${bucketKey}:${slot}`;
        count = await opts.redis.incr(rKey);
        if (count === 1) await opts.redis.pexpire(rKey, windowMs);
        usedRedis = true;
      } catch {
        usedRedis = false;
      }
    }

    if (!usedRedis) {
      const mKey = `${bucketKey}:${slot}`;
      let b = memBuckets.get(mKey);
      if (!b || b.resetAtMs <= now) {
        b = { count: 0, resetAtMs: (slot + 1) * windowMs };
        memBuckets.set(mKey, b);
      }
      b.count += 1;
      count = b.count;
    }

    if (count > maxAttempts) {
      c.header('Retry-After', String(Math.max(1, resetAtSec - Math.floor(now / 1000))));
      return c.json(
        {
          error: 'Too many authentication attempts. Please wait before trying again.',
          code: 'TOO_MANY_AUTH_ATTEMPTS',
        },
        429,
      );
    }

    await next();
  });
}

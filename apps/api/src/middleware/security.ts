import { createMiddleware } from 'hono/factory';
import type { Redis } from 'ioredis';
import { RateLimiterMemory, RateLimiterRedis, RateLimiterRes } from 'rate-limiter-flexible';
import type { Env } from '../config/env.js';

/**
 * Sets standard production HTTP security headers on every response.
 */
export function createSecurityHeadersMiddleware(env: Env) {
  return createMiddleware(async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');

    if (env.NODE_ENV === 'production') {
      c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    const isPrintHtmlPreview =
      c.req.path.endsWith('/html') ||
      c.req.path.includes('/templates/') && c.req.path.endsWith('/preview');

    if (isPrintHtmlPreview) {
      c.header('X-Frame-Options', 'SAMEORIGIN');
      c.header(
        'Content-Security-Policy',
        "default-src 'self'; img-src 'self' data: https: http:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'self'",
      );
      return;
    }

    c.header('X-Frame-Options', 'DENY');

    // Allow Scalar interactive API docs CDN on /api/docs; strict CSP with Cloudflare Turnstile & Google Fonts/OAuth elsewhere
    if (!c.req.path.startsWith('/api/docs')) {
      c.header(
        'Content-Security-Policy',
        "default-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self' https://challenges.cloudflare.com; frame-src 'self' https://challenges.cloudflare.com; connect-src 'self' https://challenges.cloudflare.com; frame-ancestors 'none'",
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
 * Verifies Origin/Referer/Sec-Fetch-Site on cookie-authenticated state-changing requests
 * (POST/PUT/PATCH/DELETE) for both Staff and Client Portal sessions to defend against CSRF.
 */
export function createCsrfProtectionMiddleware(env: Env) {
  const allowedOrigins = new Set<string>();
  const appOrigin = extractOrigin(env.APP_URL);
  if (appOrigin) allowedOrigins.add(appOrigin);

  // Only allow localhost origins in non-production environments
  if (env.NODE_ENV !== 'production') {
    allowedOrigins.add('http://localhost:5173');
    allowedOrigins.add('http://127.0.0.1:5173');
    allowedOrigins.add('http://localhost:4000');
    allowedOrigins.add('http://127.0.0.1:4000');
  }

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
    const hasSessionCookie =
      cookie.includes('crm_studio_session=') || cookie.includes('crm_studio_portal_session=') || cookie.includes('crm_portal_session=');
    if (!hasSessionCookie) {
      await next();
      return;
    }

    // Reject explicit cross-site Fetch Metadata headers immediately
    const secFetchSite = (c.req.header('sec-fetch-site') || '').trim().toLowerCase();
    if (secFetchSite === 'cross-site') {
      return c.json(
        {
          error: 'Cross-origin request rejected by CSRF protection.',
          code: 'CSRF_ORIGIN_MISMATCH',
        },
        403,
      );
    }

    const reqOrigin = extractOrigin(c.req.header('origin')) ?? extractOrigin(c.req.header('referer'));

    // In production, cookie-authenticated state-changing requests MUST provide Origin/Referer or safe Sec-Fetch-Site
    if (!reqOrigin) {
      if (env.NODE_ENV === 'production' && secFetchSite !== 'same-origin' && secFetchSite !== 'same-site' && secFetchSite !== 'none') {
        return c.json(
          {
            error: 'Missing Origin or Referer header on authenticated request.',
            code: 'CSRF_ORIGIN_MISMATCH',
          },
          403,
        );
      }
      await next();
      return;
    }

    // Derive self-origin strictly from Host (never blindly from spoofable x-forwarded-host)
    const host = c.req.header('host');
    const proto = env.NODE_ENV === 'production' ? 'https' : c.req.header('x-forwarded-proto') || 'http';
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

    await next();
  });
}

export interface AuthBruteForceOptions {
  redis?: Redis;
  maxAttempts?: number;
  windowMs?: number;
}

/**
 * Standard rate-limiter-flexible brute-force limiter for authentication & password-reset endpoints.
 * Uses atomic Redis Lua scripts when Redis is ready, with automatic TTL-evicting in-memory insurance fallback.
 */
export function createAuthBruteForceMiddleware(opts: AuthBruteForceOptions = {}) {
  const maxAttempts = opts.maxAttempts ?? 10;
  const durationSec = Math.max(1, Math.ceil((opts.windowMs ?? 15 * 60_000) / 1000));

  const memLimiter = new RateLimiterMemory({
    keyPrefix: 'authbf',
    points: maxAttempts,
    duration: durationSec,
  });

  const redisLimiter = opts.redis
    ? new RateLimiterRedis({
        storeClient: opts.redis,
        keyPrefix: 'authbf',
        points: maxAttempts,
        duration: durationSec,
        insuranceLimiter: memLimiter,
      })
    : null;

  return createMiddleware(async (c, next) => {
    if (c.req.method.toUpperCase() !== 'POST') {
      await next();
      return;
    }

    // Prefer X-Real-IP (set by trusted reverse proxy) or rightmost forwarded hop / first value fallback
    const xRealIp = c.req.header('x-real-ip')?.trim();
    const xff = c.req.header('x-forwarded-for');
    const ip = xRealIp || (xff ? xff.split(',')[0]?.trim() : '') || 'local';

    let emailPart = '';
    try {
      const body = (await c.req.raw.clone().json()) as { email?: string };
      if (typeof body?.email === 'string') emailPart = body.email.trim().toLowerCase();
    } catch {
      /* ignore non-JSON */
    }

    const bucketKey = `${c.req.path}:${ip}:${emailPart || 'any'}`;
    const activeLimiter = redisLimiter && opts.redis?.status === 'ready' ? redisLimiter : memLimiter;

    try {
      await activeLimiter.consume(bucketKey, 1);
    } catch (rej) {
      const rlRes = rej instanceof RateLimiterRes ? rej : null;
      const retryAfterSec = rlRes ? Math.max(1, Math.ceil(rlRes.msBeforeNext / 1000)) : durationSec;
      c.header('Retry-After', String(retryAfterSec));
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

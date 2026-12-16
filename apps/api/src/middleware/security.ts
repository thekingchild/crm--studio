import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { Redis } from 'ioredis';
import { RateLimiterMemory, RateLimiterRedis, RateLimiterRes } from 'rate-limiter-flexible';
import type { Env } from '../config/env.js';

/**
 * Extracts client IP preferring reverse-proxy-overwritten `X-Real-IP` before `X-Forwarded-For`
 * to prevent client-supplied `X-Forwarded-For` header spoofing.
 */
export function extractTrustedClientIp(c: Context): string | undefined {
  const xRealIp = c.req.header('x-real-ip')?.trim();
  if (xRealIp) return xRealIp;
  const xff = c.req.header('x-forwarded-for');
  if (xff) {
    const first = xff.split(',')[0]?.trim();
    if (first) return first;
  }
  return undefined;
}

/**
 * Sets standard production HTTP security headers on every response.
 */
export function createSecurityHeadersMiddleware(env: Env) {
  return createMiddleware(async (c, next) => {
    await next();
    if ((c.req.path.startsWith('/api/') || c.req.path === '/mcp') && !c.res.headers.get('cache-control')?.includes('no-store')) {
      c.header('Cache-Control', 'private, no-store');
    }
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');

    if (env.NODE_ENV === 'production') {
      c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    const isPrintHtmlPreview =
      c.req.path.endsWith('/html') ||
      c.req.path.endsWith('/export.html') ||
      c.req.path.endsWith('/pdf') ||
      c.req.path.endsWith('/certificate-pdf') ||
      c.req.path.endsWith('/export.pdf') ||
      c.req.path.endsWith('/preview.pdf') ||
      (c.req.path.includes('/templates/') && c.req.path.endsWith('/preview'));

    // Browsers enforce each CSP. Keep stricter route policies alongside the global defaults.
    if (isPrintHtmlPreview) {
      c.header('X-Frame-Options', 'SAMEORIGIN');
      c.header(
        'Content-Security-Policy',
        "default-src 'self'; img-src 'self' data: blob: https: http:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; script-src 'self'; frame-ancestors 'self'",
        { append: true },
      );
      return;
    }

    c.header('X-Frame-Options', 'DENY');

    // Dedicated strict CSP for Scalar interactive API docs on /api/docs; strict CSP elsewhere
    if (c.req.path.startsWith('/api/docs')) {
      c.header(
        'Content-Security-Policy',
        "default-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://fonts.googleapis.com; font-src 'self' data: https://cdn.jsdelivr.net https://fonts.gstatic.com; script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; connect-src 'self'; frame-ancestors 'none'",
        { append: true },
      );
    } else {
      c.header(
        'Content-Security-Policy',
        "default-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self' https://challenges.cloudflare.com; frame-src 'self' https://challenges.cloudflare.com; connect-src 'self' https://challenges.cloudflare.com; frame-ancestors 'none'",
        { append: true },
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
const INBOUND_WEBHOOK_PATHS = new Set([
  '/api/v1/webhooks/whatsapp',
  '/api/v1/webhooks/paystack',
  '/api/v1/webhooks/flutterwave',
  '/api/v1/webhooks/tickets/email-pipe',
]);
const SESSION_JSON_PATHS = new Set([
  '/api/v1/auth/login',
  '/api/v1/auth/demo',
  '/api/v1/auth/demo/switch',
  '/api/v1/auth/setup',
  '/api/v1/auth/google/token',
  '/api/v1/auth/google/totp',
  '/api/v1/auth/client-register',
  '/api/v1/portal/auth/login',
  '/api/v1/portal/auth/magic-link/verify',
]);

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
    const path = c.req.path.replace(/\/+$/, '');
    if (INBOUND_WEBHOOK_PATHS.has(path) || path.startsWith('/api/v1/public/')) {
      await next();
      return;
    }

    const sessionJson = SESSION_JSON_PATHS.has(path);
    if (sessionJson && c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
      return c.json({ error: 'Session requests require application/json.', code: 'UNSUPPORTED_MEDIA_TYPE' }, 415);
    }
    const cookie = c.req.header('cookie') || '';
    const hasSessionCookie = cookie.includes('crm_studio_session=') || cookie.includes('crm_studio_portal_session=') || cookie.includes('crm_portal_session=');
    if (!hasSessionCookie && !sessionJson && path !== '/api/v1/auth/setup/restore') {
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

    const originHeader = c.req.header('origin');
    const reqOrigin = originHeader === undefined ? extractOrigin(c.req.header('referer')) : extractOrigin(originHeader);
    if (originHeader !== undefined && !reqOrigin) {
      return c.json({ error: 'Invalid browser origin.', code: 'CSRF_ORIGIN_MISMATCH' }, 403);
    }

    // In production, cookie-authenticated state-changing requests MUST provide Origin/Referer or same-origin Sec-Fetch-Site
    if (!reqOrigin) {
      if (
        (hasSessionCookie || path === '/api/v1/auth/setup/restore') &&
        env.NODE_ENV === 'production' &&
        secFetchSite !== 'same-origin' &&
        secFetchSite !== 'none'
      ) {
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
  const maxIpAttempts = Math.max(maxAttempts * 3, 25);
  const durationSec = Math.max(1, Math.ceil((opts.windowMs ?? 15 * 60_000) / 1000));

  const memLimiter = new RateLimiterMemory({
    keyPrefix: 'authbf',
    points: maxAttempts,
    duration: durationSec,
  });

  const memIpLimiter = new RateLimiterMemory({
    keyPrefix: 'authbf_ip',
    points: maxIpAttempts,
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

  const redisIpLimiter = opts.redis
    ? new RateLimiterRedis({
        storeClient: opts.redis,
        keyPrefix: 'authbf_ip',
        points: maxIpAttempts,
        duration: durationSec,
        insuranceLimiter: memIpLimiter,
      })
    : null;

  return createMiddleware(async (c, next) => {
    if (c.req.method.toUpperCase() !== 'POST') {
      await next();
      return;
    }

    const ip = extractTrustedClientIp(c) || 'local';

    let emailPart = '';
    try {
      const body = (await c.req.raw.clone().json()) as { email?: string };
      if (typeof body?.email === 'string') emailPart = body.email.trim().toLowerCase();
    } catch {
      /* ignore non-JSON */
    }

    const bucketKey = `${c.req.path}:${ip}:${emailPart || 'any'}`;
    const ipBucketKey = `${c.req.path}:${ip}`;
    const useRedis = Boolean(opts.redis?.status === 'ready');
    const activeLimiter = useRedis && redisLimiter ? redisLimiter : memLimiter;
    const activeIpLimiter = useRedis && redisIpLimiter ? redisIpLimiter : memIpLimiter;

    try {
      await activeLimiter.consume(bucketKey, 1);
      if (emailPart) {
        // Secondary per-IP cap defeats multi-account password spraying from a single IP
        await activeIpLimiter.consume(ipBucketKey, 1);
      }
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

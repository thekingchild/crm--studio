import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { clientSelfRegisterSchema, reviewClientRegistrationSchema, updateSecuritySettingsSchema } from '@crm-studio/shared';
import type { Env } from '../config/env.js';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import { createRequireAuth, requireAnyPermission, SESSION_COOKIE_NAME, type AuthContextVariables } from '../middleware/auth.js';
import { extractTrustedClientIp } from '../middleware/security.js';
import { AuthError, type AuthService } from '../services/auth-service.js';
import { PORTAL_SESSION_COOKIE_NAME } from '../services/portal-service.js';
import { SecurityAccessError, type GoogleUserProfile, type SecurityAccessService } from '../services/security-access-service.js';

const GOOGLE_OAUTH_COOKIE = 'crm_studio_google_oauth';
const GOOGLE_TOTP_COOKIE = 'crm_studio_google_totp';
const GOOGLE_TOTP_PATH = '/api/v1/auth/google/totp';
type GoogleTotpChallenge = { purpose: string; profile: GoogleUserProfile; expiresAt: number };

function getClientIp(c: Context): string | undefined {
  return extractTrustedClientIp(c);
}

function handleSecError(c: Context, err: unknown) {
  if (err instanceof z.ZodError) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of err.issues) {
      const key = String(issue.path[0] ?? 'form');
      if (!fieldErrors[key]) fieldErrors[key] = issue.message;
    }
    return c.json({ error: err.issues[0]?.message ?? 'Validation failed', code: 'VALIDATION_ERROR', fieldErrors }, 400);
  }
  if (err instanceof SecurityAccessError || err instanceof AuthError) {
    return c.json({ error: err.message, code: err.code }, err.status);
  }
  console.error('[crm-studio/api] Unhandled security/access error:', err);
  return c.json({ error: 'Internal server error', code: 'INTERNAL_ERROR' }, 500);
}

/**
 * Public & Auth-adjacent routes for Google OAuth, Public Auth/Turnstile config, and Client Self-Registration.
 * Mounted at `/api/v1/auth` and `/api/v1/portal`.
 */
export function createPublicAuthAccessRoutes(securityService: SecurityAccessService, env: Env) {
  const router = new Hono();
  const isProd = env.NODE_ENV === 'production';

  function writeStaffSessionCookie(c: Context, token: string, expiresAt: Date) {
    setCookie(c, SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: isProd,
      path: '/',
      expires: expiresAt,
    });
  }

  function writePortalSessionCookie(c: Context, token: string) {
    setCookie(c, PORTAL_SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: isProd,
      path: '/',
      maxAge: 60 * 60 * 24 * 14,
    });
  }

  async function finishStaffGoogle(c: Context, profile: GoogleUserProfile, totpCode?: string) {
    try {
      return await securityService.completeGoogleStaffAuth(profile, { ipAddress: getClientIp(c), userAgent: c.req.header('user-agent') }, totpCode);
    } catch (error) {
      if (!(error instanceof AuthError) || error.code !== 'TOTP_REQUIRED') throw error;
      setCookie(
        c,
        GOOGLE_TOTP_COOKIE,
        encryptSecret(JSON.stringify({ purpose: 'google_totp', profile, expiresAt: Date.now() + 300_000 }), env.SESSION_SECRET),
        { httpOnly: true, sameSite: 'Strict', secure: isProd, path: GOOGLE_TOTP_PATH, maxAge: 300 },
      );
      return null;
    }
  }

  // Non-secret public auth, Turnstile siteKey, Google OAuth availability, and Client Registration config
  router.get('/public-config', async c => {
    try {
      const config = await securityService.getPublicAuthConfig();
      return c.json(config);
    } catch (err) {
      return handleSecError(c, err);
    }
  });

  // Google OAuth 2.0 Start (PKCE + CSRF state cookie)
  router.get('/google/start', async c => {
    try {
      const audience = c.req.query('audience') === 'portal' ? 'portal' : 'staff';
      const mode = c.req.query('mode') === 'register' ? 'register' : 'login';
      const redirectUri = `${env.APP_URL.replace(/\/+$/, '')}/api/v1/auth/google/callback`;
      const { authorizationUrl, state, codeVerifier } = await securityService.startGoogleOAuth({ audience, mode, redirectUri });

      setCookie(c, GOOGLE_OAUTH_COOKIE, Buffer.from(JSON.stringify({ state, codeVerifier, audience, mode }), 'utf8').toString('base64url'), {
        httpOnly: true,
        sameSite: 'Lax',
        secure: isProd,
        path: '/',
        maxAge: 600,
      });

      if (c.req.query('json') === '1') {
        return c.json({ authorizationUrl, state });
      }
      return c.redirect(authorizationUrl, 302);
    } catch (err) {
      return handleSecError(c, err);
    }
  });

  // Google OAuth 2.0 Callback
  router.get('/google/callback', async c => {
    const appBase = env.APP_URL.replace(/\/+$/, '');
    const rawCookie = getCookie(c, GOOGLE_OAUTH_COOKIE);
    deleteCookie(c, GOOGLE_OAUTH_COOKIE, { path: '/' });

    const errorParam = c.req.query('error');
    const code = c.req.query('code');
    const state = c.req.query('state');

    let cookieData: { state?: string; codeVerifier?: string; audience?: 'staff' | 'portal'; mode?: 'login' | 'register' } = {};
    try {
      if (rawCookie) cookieData = JSON.parse(Buffer.from(rawCookie, 'base64url').toString('utf8')) as typeof cookieData;
    } catch {
      cookieData = {};
    }

    const fallbackPath = cookieData.audience === 'portal' ? '/portal' : '/login';
    if (errorParam || !code || !state || !cookieData.state || state !== cookieData.state || !cookieData.codeVerifier) {
      const reason = errorParam || 'Google sign-in state validation failed. Please try again.';
      return c.redirect(`${appBase}${fallbackPath}?auth_error=${encodeURIComponent(reason)}`, 302);
    }

    try {
      const redirectUri = `${appBase}/api/v1/auth/google/callback`;
      const profile = await securityService.resolveGoogleProfileFromCode(code, cookieData.codeVerifier, redirectUri);
      const meta = { ipAddress: getClientIp(c), userAgent: c.req.header('user-agent') };

      if (cookieData.audience === 'portal') {
        const res = await securityService.completeGooglePortalAuth(profile, meta);
        if (res.outcome === 'authenticated') {
          writePortalSessionCookie(c, res.token);
          return c.redirect(`${appBase}/portal`, 302);
        }
        return c.redirect(`${appBase}/portal?registered=pending`, 302);
      }

      const staffRes = await finishStaffGoogle(c, profile);
      if (!staffRes) return c.redirect(`${appBase}/login?google_totp=1`, 302);
      writeStaffSessionCookie(c, staffRes.sessionToken, staffRes.expiresAt);
      return c.redirect(`${appBase}/`, 302);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google authentication failed.';
      return c.redirect(`${appBase}${fallbackPath}?auth_error=${encodeURIComponent(msg)}`, 302);
    }
  });

  // Programmatic / One-Tap Google ID Token authentication (Staff or Portal)
  router.post('/google/token', async c => {
    try {
      const body = z
        .object({
          idToken: z.string().min(10),
          audience: z.enum(['staff', 'portal']).default('staff'),
          totpCode: z
            .string()
            .regex(/^\d{6}$/)
            .optional(),
        })
        .parse(await c.req.json());

      const profile = await securityService.resolveGoogleProfileFromIdToken(body.idToken);
      const meta = { ipAddress: getClientIp(c), userAgent: c.req.header('user-agent') };

      if (body.audience === 'portal') {
        const res = await securityService.completeGooglePortalAuth(profile, meta);
        if (res.outcome === 'authenticated') {
          writePortalSessionCookie(c, res.token);
          return c.json({ status: 'authenticated', session: res.session });
        }
        return c.json({ status: 'pending_approval', registration: res.registration, message: res.message }, 202);
      }

      const staffRes = await finishStaffGoogle(c, profile, body.totpCode);
      if (!staffRes) return c.json({ status: 'totp_required', code: 'TOTP_REQUIRED' }, 202);
      writeStaffSessionCookie(c, staffRes.sessionToken, staffRes.expiresAt);
      return c.json({ status: 'authenticated', created: staffRes.created, session: staffRes.session });
    } catch (err) {
      return handleSecError(c, err);
    }
  });

  router.post('/google/totp', async c => {
    const pending = getCookie(c, GOOGLE_TOTP_COOKIE);
    let challenge: GoogleTotpChallenge | null = null;
    try {
      if (pending) challenge = JSON.parse(decryptSecret(pending, env.SESSION_SECRET)) as GoogleTotpChallenge;
    } catch {
      // Invalid or expired challenges require a fresh Google sign-in.
    }
    if (!challenge || challenge.purpose !== 'google_totp' || !(challenge.expiresAt > Date.now())) {
      return c.json({ error: 'Restart Google sign-in. The verification session expired.', code: 'GOOGLE_TOTP_EXPIRED' }, 401);
    }
    try {
      const { totpCode } = z.object({ totpCode: z.string().regex(/^\d{6}$/) }).parse(await c.req.json());
      const staffRes = await finishStaffGoogle(c, challenge.profile, totpCode);
      if (!staffRes) return c.json({ error: 'Two-factor code required.', code: 'TOTP_REQUIRED' }, 401);
      deleteCookie(c, GOOGLE_TOTP_COOKIE, { path: GOOGLE_TOTP_PATH });
      writeStaffSessionCookie(c, staffRes.sessionToken, staffRes.expiresAt);
      return c.json(staffRes.session);
    } catch (err) {
      return handleSecError(c, err);
    }
  });

  // Client Self-Registration endpoint (Public — Turnstile gated when enabled)
  router.post('/client-register', async c => {
    try {
      const body = clientSelfRegisterSchema.parse(await c.req.json());
      await securityService.assertTurnstileVerified('clientRegistration', body.turnstileToken, 'client_register', getClientIp(c));
      const res = await securityService.submitClientRegistration(body, {
        ipAddress: getClientIp(c),
        userAgent: c.req.header('user-agent'),
      });
      if (res.status === 'approved' && res.portalToken) {
        writePortalSessionCookie(c, res.portalToken);
      }
      return c.json(
        {
          status: res.status,
          registration: res.registration,
          message: res.message,
          ...(res.portalSession ? { session: res.portalSession } : {}),
        },
        res.status === 'approved' ? 201 : 202,
      );
    } catch (err) {
      return handleSecError(c, err);
    }
  });

  return router;
}

/**
 * Staff Admin routes for managing Security Settings (Google OAuth, Turnstile, Client Self-Registration)
 * and approving/rejecting self-registered Client Profiles.
 */
export function createSecurityAdminRoutes(authService: AuthService, securityService: SecurityAccessService, env: Env) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  const requireAuth = createRequireAuth(authService);

  router.use('/security/*', requireAuth);
  router.use('/client-registrations', requireAuth);
  router.use('/client-registrations/*', requireAuth);

  router.get('/security/settings', requireAnyPermission('security:manage', 'workspace:manage'), async c => {
    const { workspace } = c.get('auth');
    const settings = await securityService.getSecuritySettings(workspace.id, env.APP_URL);
    return c.json({ settings });
  });

  router.put('/security/settings', requireAnyPermission('security:manage', 'workspace:manage'), async c => {
    try {
      const { workspace, user } = c.get('auth');
      const body = updateSecuritySettingsSchema.parse(await c.req.json());
      if (body.googleAuth && (c.get('actorType') !== 'user' || user.role.key !== 'owner')) {
        return c.json({ error: 'Only the workspace owner can change Google authentication settings.', code: 'FORBIDDEN' }, 403);
      }
      const settings = await securityService.updateSecuritySettings(workspace.id, body, env.APP_URL);
      c.set('auditChange', { action: 'integration', resource: 'security', resourceId: workspace.id, after: { status: 'updated' } });

      return c.json({ settings });
    } catch (err) {
      return handleSecError(c, err);
    }
  });

  router.get('/client-registrations', requireAnyPermission('client_registrations:manage', 'customers:write', 'workspace:manage'), async c => {
    const { workspace } = c.get('auth');
    const status = c.req.query('status') || undefined;
    const registrations = await securityService.listClientRegistrations(workspace.id, status);
    return c.json({ registrations });
  });

  router.post('/client-registrations/:id/review', requireAnyPermission('client_registrations:manage', 'customers:write', 'workspace:manage'), async c => {
    try {
      const { workspace, user } = c.get('auth');
      const body = reviewClientRegistrationSchema.parse(await c.req.json());
      const registration = await securityService.reviewClientRegistration(workspace.id, c.req.param('id'), user.id, body);
      return c.json({ registration });
    } catch (err) {
      return handleSecError(c, err);
    }
  });

  return router;
}

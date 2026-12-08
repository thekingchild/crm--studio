import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { forgotPasswordSchema, loginSchema, resetPasswordSchema, setupWorkspaceSchema } from '@crm-studio/shared';
import type { Env } from '../config/env.js';
import { createRequireAuth, extractSessionToken, SESSION_COOKIE_NAME, type AuthContextVariables } from '../middleware/auth.js';
import { AuthError, type AuthService } from '../services/auth-service.js';

function handleRouteError(c: Context, err: unknown) {
  if (err instanceof z.ZodError) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of err.issues) {
      const key = String(issue.path[0] ?? 'form');
      if (!fieldErrors[key]) fieldErrors[key] = issue.message;
    }
    return c.json({ error: err.issues[0]?.message ?? 'Validation failed', code: 'VALIDATION_ERROR', fieldErrors }, 400);
  }
  if (err instanceof AuthError) {
    return c.json({ error: err.message, code: err.code }, err.status);
  }
  console.error('[crm-studio/api] Unhandled auth error:', err);
  return c.json({ error: 'Internal server error', code: 'INTERNAL_ERROR' }, 500);
}

export function createAuthRoutes(authService: AuthService, env: Env) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  const requireAuth = createRequireAuth(authService);
  const isProd = env.NODE_ENV === 'production';

  function writeSessionCookie(c: Context, token: string, expiresAt: Date) {
    setCookie(c, SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: isProd,
      path: '/',
      expires: expiresAt,
    });
  }

  router.get('/status', async c => {
    try {
      const status = await authService.getSetupStatus();
      return c.json(status);
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  router.post('/setup', async c => {
    try {
      const body = setupWorkspaceSchema.parse(await c.req.json());
      const result = await authService.completeInitialSetup(body, {
        ipAddress: c.req.header('x-forwarded-for') ?? c.req.header('x-real-ip'),
        userAgent: c.req.header('user-agent'),
      });
      writeSessionCookie(c, result.sessionToken, result.expiresAt);
      return c.json(result.session, 201);
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  router.post('/login', async c => {
    try {
      const body = loginSchema.parse(await c.req.json());
      const result = await authService.login(body, {
        ipAddress: c.req.header('x-forwarded-for') ?? c.req.header('x-real-ip'),
        userAgent: c.req.header('user-agent'),
      });
      writeSessionCookie(c, result.sessionToken, result.expiresAt);
      return c.json(result.session);
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  router.post('/logout', async c => {
    try {
      const token = extractSessionToken(getCookie(c, SESSION_COOKIE_NAME), c.req.header('authorization'));
      if (token) await authService.logout(token);
      deleteCookie(c, SESSION_COOKIE_NAME, { path: '/' });
      return c.json({ ok: true });
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  router.get('/me', requireAuth, c => {
    return c.json(c.get('auth'));
  });

  router.post('/forgot-password', async c => {
    try {
      const body = forgotPasswordSchema.parse(await c.req.json());
      const { resetToken } = await authService.requestPasswordReset(body.email);
      return c.json({
        ok: true,
        message: 'If an account matches that email, a password reset link has been issued.',
        // Only expose raw token in non-production environments until Phase 6 email queue is wired
        ...(env.NODE_ENV !== 'production' && resetToken ? { devResetToken: resetToken } : {}),
      });
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  router.post('/reset-password', async c => {
    try {
      const body = resetPasswordSchema.parse(await c.req.json());
      await authService.resetPassword(body.token, body.password);
      deleteCookie(c, SESSION_COOKIE_NAME, { path: '/' });
      return c.json({ ok: true });
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  router.post('/2fa/setup', requireAuth, async c => {
    try {
      const { user } = c.get('auth');
      const enrollment = await authService.beginTotpEnrollment(user.id);
      return c.json(enrollment);
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  router.post('/2fa/confirm', requireAuth, async c => {
    try {
      const { user } = c.get('auth');
      const { code } = z.object({ code: z.string().regex(/^\d{6}$/, 'Enter a 6-digit code') }).parse(await c.req.json());
      await authService.confirmTotpEnrollment(user.id, code);
      return c.json({ ok: true, totpEnabled: true });
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  router.post('/2fa/disable', requireAuth, async c => {
    try {
      const { user } = c.get('auth');
      const { password } = z.object({ password: z.string().min(1) }).parse(await c.req.json());
      await authService.disableTotp(user.id, password);
      return c.json({ ok: true, totpEnabled: false });
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  return router;
}

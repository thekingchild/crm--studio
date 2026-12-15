import { randomUUID } from 'node:crypto';
import type { OwnerAlerts } from '../services/owner-alerts.js';
import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import { z } from 'zod';
import {
  changeMyPasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  workspaceAccentSchema,
  updateDemoSchema,
  demoSettingsSchema,
  resetPasswordSchema,
  setupWorkspaceSchema,
  updateMyProfileSchema,
} from '@crm-studio/shared';
import type { Env } from '../config/env.js';
import { requirePermission, createRequireAuth, extractSessionToken, SESSION_COOKIE_NAME, type AuthContextVariables } from '../middleware/auth.js';
import { extractTrustedClientIp } from '../middleware/security.js';
import { AuthError, type AuthService } from '../services/auth-service.js';
import type { NotificationService } from '../services/notification-service.js';
import { SecurityAccessError, type SecurityAccessService } from '../services/security-access-service.js';

function handleRouteError(c: Context, err: unknown) {
  if (err instanceof z.ZodError) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of err.issues) {
      const key = String(issue.path[0] ?? 'form');
      if (!fieldErrors[key]) fieldErrors[key] = issue.message;
    }
    return c.json({ error: err.issues[0]?.message ?? 'Validation failed', code: 'VALIDATION_ERROR', fieldErrors }, 400);
  }
  if (err instanceof AuthError || err instanceof SecurityAccessError) {
    return c.json({ error: err.message, code: err.code }, err.status);
  }
  console.error('[crm-studio/api] Unhandled auth error:', err);
  return c.json({ error: 'Internal server error', code: 'INTERNAL_ERROR' }, 500);
}

export function createAuthRoutes(
  authService: AuthService,
  env: Env,
  notificationService?: NotificationService,
  securityService?: SecurityAccessService,
  alerts?: OwnerAlerts,
) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  const requireAuth = createRequireAuth(authService);
  const requireStaffSession = createMiddleware<{ Variables: AuthContextVariables }>(async (c, next) => {
    if (c.get('actorType') !== 'user') return c.json({ error: 'An interactive staff session is required.', code: 'STAFF_SESSION_REQUIRED' }, 403);
    await next();
  });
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

  router.put('/workspace-accent', requireAuth, requireStaffSession, requirePermission('workspace:manage'), async c => {
    const body = workspaceAccentSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Choose a workspace color.' }, 400);
    const { workspace } = c.get('auth');
    await authService.updateWorkspaceSettings(workspace.id, current => ({ ...current, accent: body.data.accent }));
    return c.json(body.data);
  });

  router.put('/demo', requireAuth, requireStaffSession, async c => {
    const { workspace, user } = c.get('auth');
    if (user.role.key !== 'owner') return c.json({ error: 'Owner session required.' }, 403);
    const body = updateDemoSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Choose a reset interval from 5 to 1440 minutes.' }, 400);
    const { enabled, revision, resetMinutes } = body.data;
    let changed = false;
    const updated = await authService.updateWorkspaceSettings(workspace.id, current => {
      const demo = demoSettingsSchema.safeParse(current.demo);
      if (!demo.success || demo.data.revision !== revision) return current;
      changed = true;
      const next = { ...current };
      if (enabled) next.demo = { ...demo.data, resetMinutes, revision: randomUUID() };
      else delete next.demo;
      return next;
    });
    if (!changed) return c.json({ error: 'Demo settings changed. Refresh the page.' }, 409);
    c.set('auditChange', { resource: 'workspace', action: 'privilege', resourceId: workspace.id, after: { enabled, count: resetMinutes } });
    return c.json({ demo: updated?.settingsJson.demo ?? null });
  });

  router.post('/setup', async c => {
    try {
      const body = setupWorkspaceSchema.parse(await c.req.json());
      const result = await authService.completeInitialSetup(body, {
        ipAddress: extractTrustedClientIp(c),
        userAgent: c.req.header('user-agent'),
      });
      writeSessionCookie(c, result.sessionToken, result.expiresAt);
      return c.json(result.session, 201);
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  router.post('/login', async c => {
    let email: string | undefined;
    try {
      const body = loginSchema.parse(await c.req.json());
      email = body.email;
      const clientIp = extractTrustedClientIp(c);
      if (securityService) {
        await securityService.assertTurnstileVerified('staffLogin', body.turnstileToken, 'staff_login', clientIp);
      }
      const result = await authService.login(body, {
        ipAddress: clientIp,
        userAgent: c.req.header('user-agent'),
      });
      writeSessionCookie(c, result.sessionToken, result.expiresAt);
      return c.json(result.session);
    } catch (err) {
      if (email && err instanceof AuthError && ['INVALID_CREDENTIALS', 'INVALID_TOTP', 'TOTP_REPLAYED'].includes(err.code)) await alerts?.failedSignIn(email);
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

  router.get('/me', requireAuth, async c => {
    c.header('Cache-Control', 'no-store');
    return c.json(await authService.withModules(c.get('auth')));
  });

  router.get('/profile', requireAuth, requireStaffSession, async c => {
    try {
      const auth = await authService.withModules(c.get('auth'));
      const token = extractSessionToken(getCookie(c, SESSION_COOKIE_NAME), c.req.header('authorization'));
      const sessions = await authService.listSessions(auth.user.id, token);
      return c.json({
        user: auth.user,
        workspace: auth.workspace,
        sessions,
      });
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  router.patch('/profile', requireAuth, requireStaffSession, async c => {
    try {
      const { user } = c.get('auth');
      const body = updateMyProfileSchema.parse(await c.req.json());
      const session = await authService.updateMyProfile(user.id, body);
      return c.json(await authService.withModules({ ...session, signIn: c.get('auth').signIn }));
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  router.post('/change-password', requireAuth, requireStaffSession, async c => {
    try {
      const { user } = c.get('auth');
      const body = changeMyPasswordSchema.parse(await c.req.json());
      const token = extractSessionToken(getCookie(c, SESSION_COOKIE_NAME), c.req.header('authorization'));
      const result = await authService.changeMyPassword(user.id, body, token);
      return c.json({ ok: true, revokedCount: result.revokedCount });
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  router.get('/sessions', requireAuth, requireStaffSession, async c => {
    try {
      const { user } = c.get('auth');
      const token = extractSessionToken(getCookie(c, SESSION_COOKIE_NAME), c.req.header('authorization'));
      const sessions = await authService.listSessions(user.id, token);
      return c.json({ sessions });
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  router.delete('/sessions/:id', requireAuth, requireStaffSession, async c => {
    try {
      const { user } = c.get('auth');
      const revoked = await authService.revokeSession(user.id, c.req.param('id'));
      if (!revoked) return c.json({ error: 'Session not found', code: 'SESSION_NOT_FOUND' }, 404);
      return c.json({ ok: true });
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  router.post('/sessions/revoke-others', requireAuth, requireStaffSession, async c => {
    try {
      const { user } = c.get('auth');
      const token = extractSessionToken(getCookie(c, SESSION_COOKIE_NAME), c.req.header('authorization'));
      if (!token) return c.json({ error: 'Active session token required', code: 'SESSION_REQUIRED' }, 400);
      const revokedCount = await authService.revokeOtherSessions(user.id, token);
      return c.json({ ok: true, revokedCount });
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  router.post('/forgot-password', async c => {
    try {
      const body = forgotPasswordSchema.parse(await c.req.json());
      const clientIp = extractTrustedClientIp(c);
      if (securityService) {
        await securityService.assertTurnstileVerified('staffForgotPassword', body.turnstileToken, 'forgot_password', clientIp);
      }
      const { resetToken, workspaceId, userName } = await authService.requestPasswordReset(body.email);
      let emailDispatched = false;
      if (resetToken && workspaceId && notificationService) {
        const resetUrl = `${env.APP_URL.replace(/\/$/, '')}/reset-password?token=${encodeURIComponent(resetToken)}`;
        const safeName = (userName || 'there').replace(/[<>&"]/g, '');
        const log = await notificationService
          .sendTransactionalEmail(workspaceId, {
            eventType: 'auth.password_reset',
            to: body.email,
            subject: `Reset your ${env.APP_NAME} password`,
            html: `<p>Hi ${safeName},</p><p>We received a request to reset your ${env.APP_NAME} password. Click the button below within 30 minutes to choose a new password:</p><p><a href="${resetUrl}" style="display:inline-block;padding:10px 18px;background:#4b5bd6;color:#fff;text-decoration:none;border-radius:6px;font-weight:600">Reset Password</a></p><p style="color:#666;font-size:12px">Or copy this link: ${resetUrl}</p><p style="color:#666;font-size:12px">If you did not request this, you can safely ignore this email.</p>`,
            text: `Hi ${safeName},\n\nReset your ${env.APP_NAME} password within 30 minutes using this link:\n${resetUrl}\n\nIf you did not request this, you can safely ignore this email.`,
            publicUrl: resetUrl,
          })
          .catch(() => null);
        emailDispatched = Boolean(log && (log.status === 'sent' || log.status === 'queued'));
      }
      return c.json({
        ok: true,
        message: 'If an account matches that email, a password reset link has been issued.',
        ...(env.NODE_ENV !== 'production' ? { emailDispatched, ...(resetToken ? { devResetToken: resetToken } : {}) } : {}),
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

  router.post('/2fa/setup', requireAuth, requireStaffSession, async c => {
    try {
      const { user } = c.get('auth');
      if (user.totpEnabled && c.get('auth').signIn)
        return c.json({ error: 'Your role requires an authenticator. Contact your workspace owner for recovery.' }, 403);
      const rawBody = (await c.req.json().catch(() => ({}))) as { password?: string } | null;
      const enrollment = await authService.beginTotpEnrollment(user.id, typeof rawBody?.password === 'string' ? rawBody.password : undefined);
      c.header('Cache-Control', 'no-store');
      return c.json(enrollment);
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  router.post('/2fa/confirm', requireAuth, requireStaffSession, async c => {
    try {
      const { user } = c.get('auth');
      const { code } = z.object({ code: z.string().regex(/^\d{6}$/, 'Enter a 6-digit code') }).parse(await c.req.json());
      await authService.confirmTotpEnrollment(user.id, code, c.get('sessionToken'));
      c.set('auditChange', { resource: 'authenticator', action: 'privilege', resourceId: user.id, after: { enabled: true } });
      return c.json({ ok: true, totpEnabled: true });
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  router.post('/2fa/disable', requireAuth, requireStaffSession, async c => {
    try {
      const { user } = c.get('auth');
      const { password } = z.object({ password: z.string().min(1) }).parse(await c.req.json());
      if (c.get('auth').signIn) return c.json({ error: 'Two-factor authentication is required for your role.' }, 403);
      await authService.disableTotp(user.id, password);
      c.set('auditChange', { resource: 'authenticator', action: 'privilege', resourceId: user.id, after: { enabled: false } });
      return c.json({ ok: true, totpEnabled: false });
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  return router;
}

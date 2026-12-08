import { getCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import { hasPermission, type AuthSessionPayload, type Permission } from '@crm-studio/shared';
import type { AuthService } from '../services/auth-service.js';

export const SESSION_COOKIE_NAME = 'crm_studio_session';

export interface AuthContextVariables {
  auth: AuthSessionPayload;
  sessionToken: string;
}

export function extractSessionToken(cookieValue: string | undefined, authHeader: string | undefined): string | null {
  if (cookieValue) return cookieValue;
  if (authHeader?.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }
  return null;
}

export function createRequireAuth(authService: AuthService) {
  return createMiddleware<{ Variables: AuthContextVariables }>(async (c, next) => {
    const token = extractSessionToken(getCookie(c, SESSION_COOKIE_NAME), c.req.header('authorization'));
    if (!token) {
      return c.json({ error: 'Authentication required', code: 'UNAUTHENTICATED' }, 401);
    }
    const session = await authService.resolveSession(token);
    if (!session) {
      return c.json({ error: 'Session expired or invalid', code: 'SESSION_INVALID' }, 401);
    }
    c.set('auth', session);
    c.set('sessionToken', token);
    await next();
  });
}

export function requirePermission(permission: Permission) {
  return createMiddleware<{ Variables: AuthContextVariables }>(async (c, next) => {
    const auth = c.get('auth');
    if (!auth) {
      return c.json({ error: 'Authentication required', code: 'UNAUTHENTICATED' }, 401);
    }
    if (auth.user.role.key === 'owner' || hasPermission(auth.user.role.permissions, permission)) {
      await next();
      return;
    }
    return c.json(
      {
        error: `Missing required permission: ${permission}`,
        code: 'FORBIDDEN',
        requiredPermission: permission,
      },
      403,
    );
  });
}

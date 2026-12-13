import { getCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import { hasAnyPermission, hasPermission, type AuditChange, type AuthSessionPayload, type Permission } from '@crm-studio/shared';
import type { AuthService } from '../services/auth-service.js';

export const SESSION_COOKIE_NAME = 'crm_studio_session';

export interface AuthContextVariables {
  auditChange?: AuditChange;
  restoredWorkspace?: string;
  auth: AuthSessionPayload;
  sessionToken: string;
  actorType: 'user' | 'api_key' | 'mcp_agent';
  apiKey?: {
    id: string;
    name: string;
    keyPrefix: string;
    scopes: Permission[];
    rateLimitPerMin: number;
  };
}

export function extractSessionToken(cookieValue: string | undefined, authHeader: string | undefined, apiKeyHeader?: string | undefined): string | null {
  if (apiKeyHeader?.trim()) return apiKeyHeader.trim();
  if (authHeader?.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }
  if (cookieValue) return cookieValue;
  return null;
}

export function createRequireAuth(authService: AuthService) {
  return createMiddleware<{ Variables: AuthContextVariables }>(async (c, next) => {
    const token = extractSessionToken(getCookie(c, SESSION_COOKIE_NAME), c.req.header('authorization'), c.req.header('x-api-key'));
    if (!token) {
      return c.json({ error: 'Authentication required', code: 'UNAUTHENTICATED' }, 401);
    }

    if (token.startsWith('crm_live_')) {
      const resolved = await authService.resolveApiKeySession(token);
      if (!resolved) {
        return c.json({ error: 'API key invalid, expired, or revoked', code: 'API_KEY_INVALID' }, 401);
      }
      c.set('auth', resolved.session);
      c.set('sessionToken', token);
      c.set('actorType', 'api_key');
      c.set('apiKey', resolved.apiKey);
      await next();
      return;
    }

    const session = await authService.resolveSession(token);
    if (!session) {
      return c.json({ error: 'Session expired or invalid', code: 'SESSION_INVALID' }, 401);
    }
    c.set('auth', session);
    c.set('sessionToken', token);
    c.set('actorType', 'user');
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

export function requireAnyPermission(...permissions: Permission[]) {
  return createMiddleware<{ Variables: AuthContextVariables }>(async (c, next) => {
    const auth = c.get('auth');
    if (!auth) {
      return c.json({ error: 'Authentication required', code: 'UNAUTHENTICATED' }, 401);
    }
    if (auth.user.role.key === 'owner' || hasAnyPermission(auth.user.role.permissions, permissions)) {
      await next();
      return;
    }
    return c.json(
      {
        error: `Missing required permission: ${permissions.join(' or ')}`,
        code: 'FORBIDDEN',
        requiredPermission: permissions[0],
      },
      403,
    );
  });
}

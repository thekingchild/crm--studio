import { Hono, type Context } from 'hono';
import { z } from 'zod';
import {
  CUSTOM_ROLE_PRESETS,
  PERMISSION_CATALOG,
  createRoleSchema,
  deleteRoleSchema,
  inviteMemberSchema,
  updateMemberRoleSchema,
  updateRolePermissionsSchema,
} from '@crm-studio/shared';
import type { Env } from '../config/env.js';
import { createRequireAuth, requireAnyPermission, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import { AuthError, type AuthService } from '../services/auth-service.js';
import type { NotificationService } from '../services/notification-service.js';

function handleRouteError(c: Context, err: unknown) {
  if (err instanceof z.ZodError) {
    return c.json({ error: err.issues[0]?.message ?? 'Validation failed', code: 'VALIDATION_ERROR' }, 400);
  }
  if (err instanceof AuthError) {
    return c.json({ error: err.message, code: err.code }, err.status);
  }
  console.error('[crm-studio/api] Unhandled members/roles error:', err);
  return c.json({ error: 'Internal server error', code: 'INTERNAL_ERROR' }, 500);
}

export function createMemberRoutes(authService: AuthService, notificationService?: NotificationService, env?: Env) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  const requireAuth = createRequireAuth(authService);

  router.use('*', requireAuth);

  router.get('/members', async c => {
    try {
      const { workspace } = c.get('auth');
      const members = await authService.listMembers(workspace.id);
      return c.json({ members });
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  router.post('/members/invite', requirePermission('members:manage'), async c => {
    try {
      const { workspace, user: inviter } = c.get('auth');
      const body = inviteMemberSchema.parse(await c.req.json());
      const result = await authService.inviteMember(workspace.id, body);
      let inviteEmailSent = false;
      if (notificationService) {
        const loginUrl = `${(env?.APP_URL ?? 'http://localhost:5173').replace(/\/$/, '')}/login`;
        const safeName = result.member.name.replace(/[<>&"]/g, '');
        const safeWs = workspace.name.replace(/[<>&"]/g, '');
        const safeInviter = inviter.name.replace(/[<>&"]/g, '');
        const log = await notificationService
          .sendTransactionalEmail(workspace.id, {
            eventType: 'auth.staff_invite',
            to: result.member.email,
            subject: `You're invited to ${workspace.name}`,
            html: `<p>Hi ${safeName},</p><p>${safeInviter} invited you to join <strong>${safeWs}</strong> as <strong>${result.member.role.name}</strong>.</p><p><strong>Sign-in email:</strong> ${result.member.email}<br/><strong>Temporary password:</strong> <code>${result.temporaryPassword}</code></p><p><a href="${loginUrl}" style="display:inline-block;padding:10px 18px;background:#4b5bd6;color:#fff;text-decoration:none;border-radius:6px;font-weight:600">Sign In to ${safeWs}</a></p><p style="color:#666;font-size:12px">Please change your password or enable 2FA after signing in.</p>`,
            text: `Hi ${safeName},\n\n${safeInviter} invited you to join ${workspace.name} as ${result.member.role.name}.\n\nSign in at: ${loginUrl}\nEmail: ${result.member.email}\nTemporary password: ${result.temporaryPassword}\n`,
            publicUrl: loginUrl,
          })
          .catch(() => null);
        inviteEmailSent = Boolean(log && (log.status === 'sent' || log.status === 'queued'));
      }
      return c.json({ ...result, inviteEmailSent }, 201);
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  router.patch('/members/:id/role', requirePermission('members:manage'), async c => {
    try {
      const { workspace } = c.get('auth');
      const memberId = c.req.param('id');
      const body = updateMemberRoleSchema.parse(await c.req.json());
      const member = await authService.updateMemberRole(workspace.id, memberId, body.roleId);
      return c.json({ member });
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  router.get('/roles', async c => {
    try {
      const { workspace } = c.get('auth');
      const roles = await authService.listRoles(workspace.id);
      return c.json({ roles, permissionCatalog: PERMISSION_CATALOG, presets: CUSTOM_ROLE_PRESETS });
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  router.post('/roles', requireAnyPermission('roles:manage', 'members:manage'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = createRoleSchema.parse(await c.req.json());
      const role = await authService.createRole(workspace.id, body);
      return c.json({ role }, 201);
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  router.patch('/roles/:id', requireAnyPermission('roles:manage', 'members:manage'), async c => {
    try {
      const { workspace } = c.get('auth');
      const roleId = c.req.param('id');
      const body = updateRolePermissionsSchema.parse(await c.req.json());
      const role = await authService.updateRolePermissions(workspace.id, roleId, body);
      return c.json({ role });
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  router.delete('/roles/:id', requireAnyPermission('roles:manage', 'members:manage'), async c => {
    try {
      const { workspace } = c.get('auth');
      const roleId = c.req.param('id');
      const rawBody = await c.req.json().catch(() => ({}));
      const body = deleteRoleSchema.parse(rawBody ?? {});
      const result = await authService.deleteRole(workspace.id, roleId, body.reassignRoleId);
      return c.json({ ok: result.deleted, reassignedMembers: result.reassignedMembers });
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  return router;
}

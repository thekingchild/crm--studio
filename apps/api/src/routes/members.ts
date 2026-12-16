import { Hono, type Context } from 'hono';
import { z } from 'zod';
import {
  CUSTOM_ROLE_PRESETS,
  PERMISSION_CATALOG,
  createRoleSchema,
  deleteRoleSchema,
  inviteMemberSchema,
  passwordSchema,
  updateMemberRoleSchema,
  updateRolePermissionsSchema,
} from '@crm-studio/shared';
import { memberLimit } from '../services/auth-store.js';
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
      return c.json({ members: members.filter(m => m.role.key !== 'owner' || (m.id === c.get('auth').user.id && c.get('actorType') === 'user')) });
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  router.put('/members/limit', async c => {
    const { user, workspace } = c.get('auth');
    if (c.get('actorType') !== 'user' || user.role.key !== 'owner') return c.json({ error: 'Owner sign-in required.' }, 403);
    try {
      const { limit } = z.strictObject({ limit: z.int().nonnegative().nullable() }).parse(await c.req.json().catch(() => null));
      let previous: number | null = null;
      const updated = await authService.updateWorkspaceSettings(workspace.id, current => {
        previous = memberLimit(current);
        return { ...current, memberLimit: limit };
      });
      if (!updated) return c.json({ error: 'Workspace not found.' }, 404);
      const audit = (value: number | null) => (value === null ? { enabled: false } : { enabled: true, count: value });
      c.set('auditChange', { action: 'privilege', resource: 'workspace', resourceId: workspace.id, before: audit(previous), after: audit(limit) });
      return c.json({ limit });
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  router.post('/members', requirePermission('members:manage'), async c => {
    if (c.get('actorType') !== 'user') return c.json({ error: 'Staff sign-in required.' }, 403);
    try {
      const { workspace, user } = c.get('auth');
      const { password, ...body } = inviteMemberSchema.extend({ password: passwordSchema }).parse(await c.req.json());
      const { member } = await authService.inviteMember(workspace.id, body, user, password);
      c.set('auditChange', { action: 'privilege', resource: 'member', resourceId: member.id, after: { roleId: member.role.id, status: 'created' } });
      return c.json({ member }, 201);
    } catch (err) {
      return handleRouteError(c, err);
    }
  });
  router.on(['PATCH', 'DELETE'], '/members/:id', requirePermission('members:manage'), async c => {
    if (c.get('actorType') !== 'user') return c.json({ error: 'Staff sign-in required.' }, 403);
    try {
      const status = c.req.method === 'DELETE' ? 'removed' : z.object({ status: z.enum(['active', 'deactivated']) }).parse(await c.req.json()).status;
      const id = z.uuid().parse(c.req.param('id'));
      await authService.changeMemberAccess(c.get('auth').user, id, status);
      c.set('auditChange', {
        action: 'privilege',
        resource: 'member',
        resourceId: id,
        after: { status: status === 'removed' ? 'deleted' : status === 'active' ? 'restored' : 'revoked' },
      });
      return c.json({ status });
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  router.post('/members/invite', requirePermission('members:manage'), async c => {
    try {
      const { workspace, user: inviter } = c.get('auth');
      const body = inviteMemberSchema.parse(await c.req.json());
      const result = await authService.inviteMember(workspace.id, body, inviter);
      c.set('auditChange', {
        action: 'privilege',
        resource: 'member',
        resourceId: result.member.id,
        after: { roleId: result.member.role.id, status: 'created' },
      });
      const { resetToken } = await authService.requestPasswordReset(result.member.email);
      const appBase = (env?.APP_URL ?? 'http://localhost:5173').replace(/\/$/, '');
      const setupUrl = resetToken ? `${appBase}/reset-password?token=${encodeURIComponent(resetToken)}` : `${appBase}/login`;
      let inviteEmailSent = false;
      if (notificationService) {
        const safeName = result.member.name.replace(/[<>&"]/g, '');
        const safeWs = workspace.name.replace(/[<>&"]/g, '');
        const safeInviter = inviter.role.key === 'owner' ? 'Your workspace administrator' : inviter.name.replace(/[<>&"]/g, '');
        const safeRole = result.member.role.name.replace(/[<>&"]/g, '');
        const log = await notificationService
          .sendTransactionalEmail(workspace.id, {
            eventType: 'auth.staff_invite',
            to: result.member.email,
            subject: `You're invited to ${workspace.name}`,
            html: `<p>Hi ${safeName},</p><p>${safeInviter} invited you to join <strong>${safeWs}</strong> as <strong>${safeRole}</strong>.</p><p><strong>Sign-in email:</strong> ${result.member.email}</p><p>Click the one-time link below within 30 minutes to set your password and activate your account:</p><p><a href="${setupUrl}" style="display:inline-block;padding:10px 18px;background:#4b5bd6;color:#fff;text-decoration:none;border-radius:6px;font-weight:600">Set Password &amp; Join ${safeWs}</a></p><p style="color:#666;font-size:12px">Or copy this link: ${setupUrl}</p>`,
            text: `Hi ${safeName},\n\n${safeInviter} invited you to join ${workspace.name} as ${result.member.role.name}.\n\nEmail: ${result.member.email}\nSet your password (valid for 30 minutes): ${setupUrl}\n`,
            publicUrl: setupUrl,
          })
          .catch(() => null);
        inviteEmailSent = Boolean(log && (log.status === 'sent' || log.status === 'queued'));
      }
      // In production when email delivery succeeds, omit plaintext temporaryPassword from the API payload
      const omitTempPassword = env?.NODE_ENV === 'production' && inviteEmailSent;
      return c.json(
        {
          member: result.member,
          inviteEmailSent,
          passwordSetupRequired: true,
          ...(omitTempPassword ? {} : { temporaryPassword: result.temporaryPassword }),
        },
        201,
      );
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  router.patch('/members/:id/role', requirePermission('members:manage'), async c => {
    try {
      const { workspace, user } = c.get('auth');
      const memberId = c.req.param('id');
      const body = updateMemberRoleSchema.parse(await c.req.json());
      const previous = (await authService.listMembers(workspace.id)).find(m => m.id === memberId)?.role.id;
      const member = await authService.updateMemberRole(workspace.id, memberId, body.roleId, user);
      c.set('auditChange', { action: 'privilege', resource: 'member', resourceId: member.id, before: { roleId: previous }, after: { roleId: member.role.id } });
      return c.json({ member });
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  router.get('/roles', async c => {
    try {
      const { workspace } = c.get('auth');
      const roles = await authService.listRoles(workspace.id);
      return c.json({
        roles: c.get('auth').user.role.key === 'owner' ? roles : roles.filter(r => r.key !== 'owner'),
        permissionCatalog: PERMISSION_CATALOG,
        presets: CUSTOM_ROLE_PRESETS,
      });
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  router.post('/roles', requireAnyPermission('roles:manage', 'members:manage'), async c => {
    try {
      const { workspace, user } = c.get('auth');
      const body = createRoleSchema.parse(await c.req.json());
      const role = await authService.createRole(workspace.id, body, user);
      c.set('auditChange', { action: 'privilege', resource: 'role', resourceId: role.id, after: { permissions: role.permissions, status: 'created' } });
      return c.json({ role }, 201);
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  router.patch('/roles/:id', requireAnyPermission('roles:manage', 'members:manage'), async c => {
    try {
      const { workspace, user } = c.get('auth');
      const roleId = c.req.param('id');
      const body = updateRolePermissionsSchema.parse(await c.req.json());
      const previous = (await authService.listRoles(workspace.id)).find(r => r.id === roleId)?.permissions;
      const role = await authService.updateRolePermissions(workspace.id, roleId, body, user);
      c.set('auditChange', {
        action: 'privilege',
        resource: 'role',
        resourceId: role.id,
        before: { permissions: previous },
        after: { permissions: role.permissions },
      });
      return c.json({ role });
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  router.delete('/roles/:id', requireAnyPermission('roles:manage', 'members:manage'), async c => {
    try {
      const { workspace, user } = c.get('auth');
      const roleId = c.req.param('id');
      const rawBody = await c.req.json().catch(() => ({}));
      const body = deleteRoleSchema.parse(rawBody ?? {});
      const previous = (await authService.listRoles(workspace.id)).find(r => r.id === roleId)?.permissions;
      const result = await authService.deleteRole(workspace.id, roleId, body.reassignRoleId, user);
      if (result.deleted)
        c.set('auditChange', {
          action: 'privilege',
          resource: 'role',
          resourceId: roleId,
          before: { permissions: previous },
          after: { status: 'deleted', roleId: body.reassignRoleId, count: result.reassignedMembers },
        });
      return c.json({ ok: result.deleted, reassignedMembers: result.reassignedMembers });
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  return router;
}

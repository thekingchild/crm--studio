import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { inviteMemberSchema, updateMemberRoleSchema, updateRolePermissionsSchema } from '@crm-studio/shared';
import { createRequireAuth, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import { AuthError, type AuthService } from '../services/auth-service.js';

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

export function createMemberRoutes(authService: AuthService) {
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
      const { workspace } = c.get('auth');
      const body = inviteMemberSchema.parse(await c.req.json());
      const result = await authService.inviteMember(workspace.id, body);
      return c.json(result, 201);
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
      return c.json({ roles });
    } catch (err) {
      return handleRouteError(c, err);
    }
  });

  router.patch('/roles/:id', requirePermission('members:manage'), async c => {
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

  return router;
}

import { Hono } from 'hono';
import { z } from 'zod';
import { recordPolicySchema, readRecordPolicy } from '@crm-studio/shared';
import { createRequireAuth, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import type { PmStore } from '../services/pm-store.js';
import type { CrmStore } from '../services/crm-store.js';
import { recordAccess } from '../services/record-access.js';

export function recordAccessRoutes(auth: AuthService, pm: PmStore, crm: CrmStore) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use('*', createRequireAuth(auth), async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (c.req.path.endsWith('/me') && c.req.method === 'GET') return c.json({ rule: recordAccess()?.rule ?? null });
    if (c.get('actorType') !== 'user' || c.get('auth').user.role.key !== 'owner') return c.json({ error: 'Owner session required' }, 403);
    await next();
  });
  const directory = async (ws: string, userId: string) => {
    const [members, roles, teams, workspace] = await Promise.all([
      auth.listMembers(ws),
      auth.listRoles(ws),
      pm.listTeamsForUser(ws, userId),
      auth.getWorkspaceRaw(ws),
    ]);
    return {
      policy: readRecordPolicy(workspace!.settingsJson),
      staff: members.filter(m => m.status === 'active').map(({ id, name }) => ({ id, name })),
      roles: roles.filter(r => r.key !== 'owner').map(({ id, name }) => ({ id, name })),
      teams: await Promise.all(teams.map(async ({ id, name }) => ({ id, name, memberIds: await pm.teamMemberIds(ws, id) }))),
    };
  };
  router.get('/', async c => c.json(await directory(c.get('auth').workspace.id, c.get('auth').user.id)));
  router.put('/', async c => {
    const ws = c.get('auth').workspace.id;
    const parsed = recordPolicySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Invalid CRM access policy' }, 400);
    const { roles, staff } = await directory(ws, c.get('auth').user.id);
    const data = parsed.data;
    if (Object.keys(data.rules).some(id => !roles.some(r => r.id === id)) || Object.keys(data.departments).some(id => !staff.some(m => m.id === id)))
      return c.json({ error: 'Unknown workspace role or member' }, 400);
    const policy = { ...data, revision: data.revision + 1 };
    let saved = false;
    await auth.updateWorkspaceSettings(ws, settings => {
      if (readRecordPolicy(settings).revision !== data.revision) return settings;
      saved = true;
      return { ...settings, recordAccess: policy };
    });
    if (!saved) return c.json({ error: 'Policy changed. Reload before saving.' }, 409);
    c.set('auditChange', { action: 'privilege', resource: 'record_access', resourceId: ws, after: { count: Object.keys(policy.rules).length } });
    return c.json({ policy });
  });
  router.put('/teams/:id', async c => {
    const ws = c.get('auth').workspace.id;
    const parsed = z.strictObject({ memberIds: z.array(z.uuid()) }).safeParse(await c.req.json().catch(() => null));
    const id = c.req.param('id');
    if (!parsed.success || !z.uuid().safeParse(id).success) return c.json({ error: 'Invalid team' }, 400);
    const members = [...new Set(parsed.data.memberIds)];
    const staff = await auth.listMembers(ws);
    if (members.some(id => !staff.some(m => m.status === 'active' && m.id === id)) || !(await pm.setTeamMembers(ws, id, members)))
      return c.json({ error: 'Team or staff unavailable' }, 400);
    c.set('auditChange', { action: 'privilege', resource: 'record_access', resourceId: id, after: { count: members.length } });
    return c.json({ ok: true });
  });
  router.put('/customers/:id', async c => {
    const ws = c.get('auth').workspace.id;
    const id = c.req.param('id');
    const parsed = z.strictObject({ ownerId: z.uuid().nullable() }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success || !z.uuid().safeParse(id).success) return c.json({ error: 'Invalid assignment' }, 400);
    const { ownerId } = parsed.data;
    if (ownerId && !(await auth.listMembers(ws)).some(m => m.id === ownerId && m.status === 'active')) return c.json({ error: 'Unknown staff member' }, 400);
    const customer = await crm.updateCustomer(ws, id, { ownerId });
    if (!customer) return c.json({ error: 'Customer unavailable' }, 404);
    c.set('auditChange', { action: 'privilege', resource: 'record_access', resourceId: id, after: { ownerId } });
    return c.json({ customer });
  });
  return router;
}

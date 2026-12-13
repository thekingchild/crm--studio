import { Hono } from 'hono';
import { z } from 'zod';
import { signInDraftSchema, type SignInDirectory } from '@crm-studio/shared';
import { verifyPassword } from '../lib/crypto.js';
import { createRequireAuth, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import type { AuthStore } from '../services/auth-store.js';
import { connection, planPolicy, readSignIn, signProof, verifyProof } from '../services/sign-in.js';

const saveSchema = z.strictObject({
  draft: signInDraftSchema,
  ticket: z.string().max(100),
  rehearsal: z.string().trim().max(100).optional(),
  confirmedAddress: z.string().trim().max(60).optional(),
});

export function signInRoutes(auth: AuthService, store: AuthStore, key: string) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use('*', createRequireAuth(auth), async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (c.get('actorType') !== 'user' || c.get('auth').user.role.key !== 'owner') return c.json({ error: 'An owner session is required.' }, 403);
    await next();
  });
  async function directory(ws: string): Promise<SignInDirectory> {
    const [workspace, roles, staff] = await Promise.all([store.getWorkspaceById(ws), store.listRoles(ws), auth.listMembers(ws)]);
    if (!workspace) throw new Error('Workspace unavailable');
    return {
      policy: readSignIn(workspace.settingsJson),
      connection: connection(),
      roles: roles.map(({ id, name }) => ({ id, name })),
      members: staff
        .filter(m => m.status !== 'deactivated')
        .map(m => ({ id: m.id, name: m.name, roleId: m.role.id, owner: m.role.key === 'owner', enrolled: m.totpEnabled }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    };
  }
  router.get('/', async c => c.json(await directory(c.get('auth').workspace.id)));
  router.post('/preview', async c => {
    const { user, workspace } = c.get('auth');
    const draft = signInDraftSchema.safeParse(await c.req.json().catch(() => null));
    if (!draft.success)
      return c.json({ error: 'Choose valid roles, 0–30 grace days and up to 64 IPv4 or IPv6 CIDRs. Universal ranges are not accepted.' }, 400);
    const data = await directory(workspace.id);
    if (draft.data.revision !== data.policy.revision) return c.json({ error: 'Policy changed. Reload before previewing.' }, 409);
    if (draft.data.roleIds.some(id => !data.roles.some(r => r.id === id))) return c.json({ error: 'Unknown workspace role.' }, 400);
    const now = Date.now();
    const { impact } = planPolicy(data, draft.data, now);
    const ticket = signProof(key, 'preview', [workspace.id, user.id, draft.data, data.members, data.connection], now);
    return c.json({ ...impact, ticket });
  });
  router.put('/', async c => {
    const {
      user,
      workspace: { id: ws },
    } = c.get('auth');
    const parsed = saveSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Preview your changes before saving.' }, 400);
    const { draft, ticket, rehearsal, confirmedAddress } = parsed.data;
    const data = await directory(ws);
    const at = verifyProof(key, 'preview', [ws, user.id, draft, data.members, data.connection], ticket);
    if (!at || data.policy.revision !== draft.revision || draft.roleIds.some(id => !data.roles.some(r => r.id === id)))
      return c.json({ error: 'Preview expired or staff, connection or policy changed. Preview again.' }, 409);
    const { candidate, impact } = planPolicy(data, draft, at);
    if (impact.problems.length) return c.json({ error: impact.problems[0] }, 400);
    if (draft.networks.length && confirmedAddress !== data.connection.address)
      return c.json({ error: 'Verify the client address and proxy configuration.' }, 400);
    const active = !!(draft.roleIds.length || draft.networks.length);
    if (active && !verifyProof(key, 'rehearsal', [ws, user.id, draft.revision], rehearsal ?? ''))
      return c.json({ error: 'Run the recovery rehearsal on the API server and enter its current proof.' }, 403);
    let saved = false;
    await store.updateWorkspaceSettings(ws, settings => {
      if (readSignIn(settings).revision !== draft.revision) return settings;
      saved = true;
      return { ...settings, staffSignIn: candidate };
    });
    if (!saved) return c.json({ error: 'Another owner saved changes. Reload before saving.' }, 409);
    c.set('auditChange', { action: 'privilege', resource: 'sign_in_policy', resourceId: ws, after: { enabled: active, count: draft.roleIds.length } });
    return c.json({ policy: candidate });
  });
  router.post('/reset/:id', async c => {
    const {
      user,
      workspace: { id: ws },
    } = c.get('auth');
    const body = z.strictObject({ password: z.string().min(1).max(512) }).safeParse(await c.req.json().catch(() => null));
    const id = z.uuid().safeParse(c.req.param('id'));
    if (!body.success || !id.success) return c.json({ error: 'Select a member and enter your current password.' }, 400);
    const owner = await store.getUserById(user.id);
    if (!owner || !(await verifyPassword(body.data.password, owner.passwordHash))) return c.json({ error: 'Incorrect owner password.' }, 403);
    const member = await store.getUserById(id.data);
    const role = member && (await store.getRoleById(member.roleId));
    if (!member || member.workspaceId !== ws || member.status !== 'active' || !role || role.workspaceId !== ws || role.key === 'owner' || !member.totpEnabled)
      return c.json({ error: 'Select an enrolled, active non-owner in this workspace.' }, 400);
    if (!(await store.changeFactor(ws, member.id, member.totpSecretEnc, null))) return c.json({ error: 'Enrollment changed. Reload before retrying.' }, 409);
    c.set('auditChange', { action: 'privilege', resource: 'factor_recovery', resourceId: member.id, after: { enabled: false, status: 'revoked' } });
    return c.json({ ok: true });
  });
  return router;
}

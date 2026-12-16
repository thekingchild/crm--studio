import { AuthError } from './auth-error.js';
import type { PersonalLayouts } from '@crm-studio/shared';
import { randomUUID } from 'node:crypto';
import {
  and,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  ne,
  passwordResetTokens,
  roles,
  sessions,
  sql,
  users,
  workspaces,
  type DbClient,
  type Role,
  type Session,
  type User,
  type Workspace,
} from '@crm-studio/db';

export interface PasswordResetRecord {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
}

export const WORKSPACE_INITIALIZATION_LOCK = 'crm_studio_workspace_initialization';
export class WorkspaceAlreadyInitializedError extends Error {}

// Invitations reserve a place since an invited user can sign in without another approval.
const enabledStatuses = ['active', 'invited'];
export function memberLimit(settings: Record<string, unknown>) {
  const limit = settings.memberLimit;
  return typeof limit === 'number' && Number.isSafeInteger(limit) && limit >= 0 ? limit : null;
}
function checkCapacity(limit: number, used: number, adding: boolean) {
  if (adding && used >= limit) throw new AuthError(409, 'MEMBER_LIMIT_REACHED', 'Team member limit reached. Free a place or ask the owner to raise the limit.');
  if (used > limit) throw new AuthError(409, 'MEMBER_LIMIT_TOO_LOW', 'The limit must cover all active team members and pending invitations.');
}

async function usedPlaces(tx: DbClient, workspaceId: string) {
  const [row] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(users)
    .innerJoin(roles, and(eq(roles.id, users.roleId), eq(roles.workspaceId, workspaceId)))
    .where(and(eq(users.workspaceId, workspaceId), ne(roles.key, 'owner'), inArray(users.status, enabledStatuses)));
  return row!.count;
}

// Take the same row lock as settings changes, then count in a separate statement
// so a concurrent admission sees the previous transaction's committed member.
async function reservePlace(tx: DbClient, workspaceId: string, roleId: string) {
  const [ws] = await tx.select({ settings: workspaces.settingsJson }).from(workspaces).where(eq(workspaces.id, workspaceId)).for('update');
  if (!ws) throw new AuthError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
  const limit = memberLimit(ws.settings);
  if (limit === null) return;
  const [role] = await tx
    .select({ key: roles.key })
    .from(roles)
    .where(and(eq(roles.id, roleId), eq(roles.workspaceId, workspaceId)));
  if (role?.key !== 'owner') checkCapacity(limit, await usedPlaces(tx, workspaceId), true);
}

type PushBinding = Pick<Session, 'pushEndpointHash' | 'pushEndpointEnc'>;
export type AccessChange = 'active' | 'deactivated' | 'removed';
function accessPatch(status: AccessChange, removedRoleId?: string) {
  return status === 'removed'
    ? {
        status,
        name: 'Removed member',
        roleId: removedRoleId,
        title: '',
        email: randomUUID() + '@removed.invalid',
        passwordHash: '',
        googleSub: null,
        avatarUrl: null,
        totpSecretEnc: null,
        totpEnabled: false,
        prefsJson: {},
      }
    : { status };
}
export interface AuthStore {
  changeAccess(member: User, status: AccessChange, removedRoleId?: string): Promise<boolean>;

  setSessionPush(session: Session, binding: PushBinding): Promise<boolean>;
  // Compare the pending secret and revoke old sessions in the same operation.
  changeFactor(workspaceId: string, userId: string, expectedSecret: string | null, keepTokenHash: string | null): Promise<boolean>;
  saveDashboardLayouts(workspaceId: string, userId: string, expected: string | null, value: PersonalLayouts): Promise<boolean>;
  getFirstWorkspace(): Promise<Workspace | null>;
  getWorkspaceById(id: string): Promise<Workspace | null>;
  createWorkspace(input: {
    name: string;
    slug: string;
    defaultCurrency: string;
    timezone: string;
    brandColor?: string;
    demo?: import('@crm-studio/shared').DemoSettings;
    onlyIfEmpty?: boolean;
    restoredId?: string;
  }): Promise<Workspace>;
  updateWorkspaceSettings(workspaceId: string, updater: (current: Record<string, unknown>) => Record<string, unknown>): Promise<Workspace | null>;

  listRoles(workspaceId: string): Promise<Role[]>;
  getRoleById(id: string): Promise<Role | null>;
  createRole(input: { workspaceId: string; key: string; name: string; description: string; permissions: string[]; isSystem: boolean }): Promise<Role>;
  updateRole(id: string, patch: { name?: string; description?: string; permissions: string[] }): Promise<Role | null>;
  deleteRole(workspaceId: string, roleId: string, replacementId?: string): Promise<{ deleted: boolean; reassignedMembers: number }>;

  getUserByEmail(email: string): Promise<User | null>;
  getUserByGoogleSub(googleSub: string): Promise<User | null>;
  getUserById(id: string): Promise<User | null>;
  listUsers(workspaceId: string): Promise<User[]>;
  createUser(input: {
    workspaceId: string;
    roleId: string;
    email: string;
    passwordHash: string;
    name: string;
    title?: string;
    avatarColor?: string;
    avatarUrl?: string | null;
    googleSub?: string | null;
    timezone?: string;
    status?: string;
  }): Promise<User>;
  updateUser(
    id: string,
    patch: Partial<
      Pick<
        User,
        | 'passwordHash'
        | 'roleId'
        | 'status'
        | 'totpSecretEnc'
        | 'totpEnabled'
        | 'lastActiveAt'
        | 'name'
        | 'title'
        | 'googleSub'
        | 'avatarUrl'
        | 'avatarColor'
        | 'timezone'
        | 'prefsJson'
      >
    >,
    requireEnabled?: boolean,
  ): Promise<User | null>;

  createSession(input: { userId: string; tokenHash: string; ipAddress?: string; userAgent?: string; expiresAt: Date }): Promise<Session>;
  getSessionByTokenHash(tokenHash: string): Promise<Session | null>;
  listUserSessions(userId: string): Promise<Session[]>;
  deleteSessionById(userId: string, sessionId: string): Promise<boolean>;
  deleteOtherUserSessions(userId: string, keepTokenHash: string): Promise<number>;
  deleteSessionByTokenHash(tokenHash: string): Promise<void>;
  deleteAllUserSessions(userId: string): Promise<void>;

  createPasswordResetToken(input: { userId: string; tokenHash: string; expiresAt: Date }): Promise<PasswordResetRecord>;
  getPasswordResetTokenByHash(tokenHash: string): Promise<PasswordResetRecord | null>;
  consumePasswordReset(id: string, passwordHash: string): Promise<boolean>;
}

export class DrizzleAuthStore implements AuthStore {
  constructor(private readonly db: DbClient) {}

  async getFirstWorkspace() {
    const [ws] = await this.db.select().from(workspaces).limit(1);
    return ws ?? null;
  }

  async getWorkspaceById(id: string) {
    const [ws] = await this.db.select().from(workspaces).where(eq(workspaces.id, id)).limit(1);
    return ws ?? null;
  }

  async createWorkspace(input: {
    name: string;
    slug: string;
    defaultCurrency: string;
    timezone: string;
    brandColor?: string;
    demo?: import('@crm-studio/shared').DemoSettings;
    onlyIfEmpty?: boolean;
    restoredId?: string;
  }) {
    const insert = async (db: Pick<DbClient, 'insert'>) => {
      const [ws] = await db
        .insert(workspaces)
        .values({
          id: input.restoredId,
          settingsJson: input.demo ? { demo: input.demo } : {},
          name: input.name,
          slug: input.slug,
          defaultCurrency: input.defaultCurrency,
          timezone: input.timezone,
          brandColor: input.brandColor ?? '#4b5bd6',
        })
        .returning();
      if (!ws) throw new Error('Failed to create workspace');
      return ws;
    };
    if (!input.onlyIfEmpty) return insert(this.db);
    return this.db.transaction(async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${WORKSPACE_INITIALIZATION_LOCK}))`);
      if ((await tx.select({ id: workspaces.id }).from(workspaces).limit(1)).length) throw new WorkspaceAlreadyInitializedError();
      return insert(tx);
    });
  }

  async updateWorkspaceSettings(workspaceId: string, updater: (current: Record<string, unknown>) => Record<string, unknown>) {
    return this.db.transaction(async tx => {
      const [ws] = await tx.select().from(workspaces).where(eq(workspaces.id, workspaceId)).for('update').limit(1);
      if (!ws) return null;
      const current = ws.settingsJson ?? {};
      const nextSettings = updater(current);
      if (nextSettings === current) return ws;
      const limit = memberLimit(nextSettings);
      if (limit !== null && limit !== memberLimit(current)) checkCapacity(limit, await usedPlaces(tx, workspaceId), false);
      const [updated] = await tx
        .update(workspaces)
        .set({ settingsJson: nextSettings, updatedAt: new Date() })
        .where(eq(workspaces.id, workspaceId))
        .returning();
      return updated ?? null;
    });
  }

  async listRoles(workspaceId: string) {
    return this.db.select().from(roles).where(eq(roles.workspaceId, workspaceId));
  }

  async getRoleById(id: string) {
    const [role] = await this.db.select().from(roles).where(eq(roles.id, id)).limit(1);
    return role ?? null;
  }

  async createRole(input: { workspaceId: string; key: string; name: string; description: string; permissions: string[]; isSystem: boolean }) {
    const [role] = await this.db.insert(roles).values(input).returning();
    if (!role) throw new Error('Failed to create role');
    return role;
  }

  async updateRole(id: string, patch: { name?: string; description?: string; permissions: string[] }) {
    const [role] = await this.db
      .update(roles)
      .set({
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        permissions: patch.permissions,
        updatedAt: new Date(),
      })
      .where(eq(roles.id, id))
      .returning();
    return role ?? null;
  }

  async deleteRole(workspaceId: string, roleId: string, replacementId?: string) {
    return this.db.transaction(async tx => {
      const updated = replacementId
        ? await tx
            .update(users)
            .set({ roleId: replacementId, updatedAt: new Date() })
            .where(and(eq(users.workspaceId, workspaceId), eq(users.roleId, roleId)))
            .returning({ id: users.id })
        : [];
      const deleted = await tx
        .delete(roles)
        .where(and(eq(roles.workspaceId, workspaceId), eq(roles.id, roleId)))
        .returning({ id: roles.id });
      return { deleted: deleted.length > 0, reassignedMembers: updated.length };
    });
  }

  async getUserByEmail(email: string) {
    const [user] = await this.db.select().from(users).where(eq(users.email, email.toLowerCase())).limit(1);
    return user ?? null;
  }

  async getUserByGoogleSub(googleSub: string) {
    const [user] = await this.db.select().from(users).where(eq(users.googleSub, googleSub)).limit(1);
    return user ?? null;
  }

  async getUserById(id: string) {
    const [user] = await this.db.select().from(users).where(eq(users.id, id)).limit(1);
    return user ?? null;
  }

  async listUsers(workspaceId: string) {
    return this.db.select().from(users).where(eq(users.workspaceId, workspaceId));
  }

  async createUser(input: {
    workspaceId: string;
    roleId: string;
    email: string;
    passwordHash: string;
    name: string;
    title?: string;
    avatarColor?: string;
    avatarUrl?: string | null;
    googleSub?: string | null;
    timezone?: string;
    status?: string;
  }) {
    return this.db.transaction(async tx => {
      if (enabledStatuses.includes(input.status ?? 'active')) await reservePlace(tx, input.workspaceId, input.roleId);
      const [user] = await tx
        .insert(users)
        .values({
          workspaceId: input.workspaceId,
          roleId: input.roleId,
          email: input.email.toLowerCase(),
          passwordHash: input.passwordHash,
          name: input.name,
          title: input.title ?? '',
          avatarColor: input.avatarColor ?? '#4b5bd6',
          avatarUrl: input.avatarUrl ?? null,
          googleSub: input.googleSub ?? null,
          timezone: input.timezone ?? 'UTC',
          status: input.status ?? 'active',
        })
        .returning();
      if (!user) throw new Error('Failed to create user');
      return user;
    });
  }

  async saveDashboardLayouts(workspaceId: string, userId: string, expected: string | null, value: PersonalLayouts) {
    const rows = await this.db
      .update(users)
      .set({
        prefsJson: sql`jsonb_set(${users.prefsJson}, '{dashboardLayouts}', ${JSON.stringify(value)}::jsonb)`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(users.workspaceId, workspaceId),
          eq(users.id, userId),
          sql`${users.prefsJson} #>> '{dashboardLayouts,version}' is not distinct from ${expected}::text`,
        ),
      )
      .returning({ id: users.id });
    return rows.length === 1;
  }

  async changeAccess(member: User, status: AccessChange, removedRoleId?: string) {
    return this.db.transaction(async tx => {
      if (status === 'active') await reservePlace(tx, member.workspaceId, member.roleId);
      const [updated] = await tx
        .update(users)
        .set({ ...accessPatch(status, removedRoleId), updatedAt: new Date() })
        .where(and(eq(users.id, member.id), eq(users.workspaceId, member.workspaceId), eq(users.roleId, member.roleId), eq(users.status, member.status)))
        .returning({ id: users.id });
      if (!updated) return false;
      await tx.delete(sessions).where(eq(sessions.userId, member.id));
      await tx.delete(passwordResetTokens).where(eq(passwordResetTokens.userId, member.id));
      return true;
    });
  }
  async updateUser(
    id: string,
    patch: Partial<
      Pick<
        User,
        | 'passwordHash'
        | 'roleId'
        | 'status'
        | 'totpSecretEnc'
        | 'totpEnabled'
        | 'lastActiveAt'
        | 'name'
        | 'title'
        | 'googleSub'
        | 'avatarUrl'
        | 'avatarColor'
        | 'timezone'
        | 'prefsJson'
      >
    >,
    requireEnabled?: boolean,
  ) {
    const [user] = await this.db
      .update(users)
      .set({ ...patch, ...(patch.prefsJson ? { prefsJson: sql`${users.prefsJson} || ${JSON.stringify(patch.prefsJson)}::jsonb` } : {}), updatedAt: new Date() })
      .where(and(eq(users.id, id), ne(users.status, 'removed'), requireEnabled ? sql`${users.status} in ('active','invited')` : undefined))
      .returning();
    return user ?? null;
  }

  async changeFactor(workspaceId: string, userId: string, expectedSecret: string | null, keepTokenHash: string | null) {
    if (keepTokenHash && !expectedSecret) return false;
    return this.db.transaction(async tx => {
      const [changed] = await tx
        .update(users)
        .set({ totpEnabled: !!keepTokenHash, totpSecretEnc: keepTokenHash ? expectedSecret : null, updatedAt: new Date() })
        .where(
          and(
            eq(users.workspaceId, workspaceId),
            eq(users.id, userId),
            expectedSecret === null ? isNull(users.totpSecretEnc) : eq(users.totpSecretEnc, expectedSecret),
            eq(users.totpEnabled, !keepTokenHash),
          ),
        )
        .returning({ id: users.id });
      if (!changed) return false;
      await tx.delete(sessions).where(and(eq(sessions.userId, userId), keepTokenHash ? ne(sessions.tokenHash, keepTokenHash) : undefined));
      return true;
    });
  }

  async createSession(input: { userId: string; tokenHash: string; ipAddress?: string; userAgent?: string; expiresAt: Date }) {
    // The legacy recovery drill creates its first session before applying migrations.
    // Drizzle's default INSERT names every column, including opt-in fields absent on old servers.
    const [row] = await this.db.execute<{ id: string; created_at: Date }>(sql`
      insert into ${sessions} (user_id, token_hash, ip_address, user_agent, expires_at)
      values (${input.userId}, ${input.tokenHash}, ${input.ipAddress ?? null}, ${input.userAgent ?? null}, ${input.expiresAt.toISOString()})
      returning id, created_at
    `);
    if (!row) throw new Error('Failed to create session');
    return {
      ...input,
      id: row.id,
      createdAt: new Date(row.created_at),
      ipAddress: input.ipAddress ?? null,
      userAgent: input.userAgent ?? null,
      pushEndpointEnc: null,
      pushEndpointHash: null,
    };
  }

  async setSessionPush(session: Session, binding: PushBinding) {
    try {
      const result = await this.db
        .update(sessions)
        .set(binding)
        .where(
          and(
            eq(sessions.id, session.id),
            eq(sessions.userId, session.userId),
            gt(sessions.expiresAt, new Date()),
            session.pushEndpointEnc ? eq(sessions.pushEndpointEnc, session.pushEndpointEnc) : isNull(sessions.pushEndpointEnc),
          ),
        )
        .returning({ id: sessions.id });
      return result.length === 1;
    } catch (error) {
      // A browser subscription cannot be shared between sessions.
      if ((error as { cause?: { code?: string } }).cause?.code === '23505') return false;
      throw error;
    }
  }

  async getSessionByTokenHash(tokenHash: string) {
    const [session] = await this.db.select().from(sessions).where(eq(sessions.tokenHash, tokenHash)).limit(1);
    return session ?? null;
  }

  async listUserSessions(userId: string) {
    return this.db.select().from(sessions).where(eq(sessions.userId, userId)).orderBy(desc(sessions.createdAt));
  }

  async deleteSessionById(userId: string, sessionId: string) {
    const deleted = await this.db
      .delete(sessions)
      .where(and(eq(sessions.userId, userId), eq(sessions.id, sessionId)))
      .returning({ id: sessions.id });
    return deleted.length > 0;
  }

  async deleteOtherUserSessions(userId: string, keepTokenHash: string) {
    const deleted = await this.db
      .delete(sessions)
      .where(and(eq(sessions.userId, userId), ne(sessions.tokenHash, keepTokenHash)))
      .returning({ id: sessions.id });
    return deleted.length;
  }

  async deleteSessionByTokenHash(tokenHash: string) {
    await this.db.delete(sessions).where(eq(sessions.tokenHash, tokenHash));
  }

  async deleteAllUserSessions(userId: string) {
    await this.db.delete(sessions).where(eq(sessions.userId, userId));
  }

  async createPasswordResetToken(input: { userId: string; tokenHash: string; expiresAt: Date }) {
    const [record] = await this.db.insert(passwordResetTokens).values(input).returning();
    if (!record) throw new Error('Failed to create password reset token');
    return record;
  }

  async getPasswordResetTokenByHash(tokenHash: string) {
    const [record] = await this.db
      .select()
      .from(passwordResetTokens)
      .where(and(eq(passwordResetTokens.tokenHash, tokenHash)))
      .limit(1);
    return record ?? null;
  }

  async consumePasswordReset(id: string, passwordHash: string) {
    return this.db.transaction(async tx => {
      const now = new Date();
      // Lock the user first, in the same order as suspension. Two links must not both succeed.
      const [target] = await tx.select({ userId: passwordResetTokens.userId }).from(passwordResetTokens).where(eq(passwordResetTokens.id, id));
      if (!target) return false;
      await tx.select({ id: users.id }).from(users).where(eq(users.id, target.userId)).for('update');
      const [reset] = await tx
        .update(passwordResetTokens)
        .set({ usedAt: now })
        .where(and(eq(passwordResetTokens.id, id), isNull(passwordResetTokens.usedAt), gt(passwordResetTokens.expiresAt, now)))
        .returning({ userId: passwordResetTokens.userId });
      if (!reset) return false;
      const [changed] = await tx
        .update(users)
        .set({ passwordHash, status: 'active', updatedAt: now })
        .where(and(eq(users.id, reset.userId), sql`${users.status} in ('active','invited')`))
        .returning({ id: users.id });
      if (!changed) return false;
      await tx
        .update(passwordResetTokens)
        .set({ usedAt: now })
        .where(and(eq(passwordResetTokens.userId, reset.userId), isNull(passwordResetTokens.usedAt)));
      await tx.delete(sessions).where(eq(sessions.userId, reset.userId));
      return true;
    });
  }
}

/** In-memory AuthStore for deterministic unit and integration testing without a live Postgres instance. */
export class MemoryAuthStore implements AuthStore {
  private usedPlaces(ws: string) {
    const owner = this.rolesList.find(r => r.workspaceId === ws && r.key === 'owner');
    return this.usersList.filter(u => u.workspaceId === ws && u.roleId !== owner?.id && enabledStatuses.includes(u.status)).length;
  }
  private reservePlace(ws: string, roleId: string) {
    const limit = memberLimit(this.workspacesList.find(w => w.id === ws)?.settingsJson ?? {});
    if (limit !== null && !this.rolesList.some(r => r.workspaceId === ws && r.id === roleId && r.key === 'owner'))
      checkCapacity(limit, this.usedPlaces(ws), true);
  }

  async changeAccess(member: User, status: AccessChange, removedRoleId?: string) {
    const row = this.usersList.find(
      u => u.id === member.id && u.workspaceId === member.workspaceId && u.roleId === member.roleId && u.status === member.status,
    );
    if (!row) return false;
    if (status === 'active') this.reservePlace(row.workspaceId, row.roleId);
    Object.assign(row, accessPatch(status, removedRoleId), { updatedAt: new Date() });
    this.sessionsList = this.sessionsList.filter(s => s.userId !== member.id);
    this.resetsList = this.resetsList.filter(r => r.userId !== member.id);
    return true;
  }

  private workspacesList: Workspace[] = [];
  private rolesList: Role[] = [];
  private usersList: User[] = [];
  private sessionsList: Session[] = [];
  private resetsList: PasswordResetRecord[] = [];

  async getFirstWorkspace() {
    return this.workspacesList[0] ?? null;
  }

  async getWorkspaceById(id: string) {
    return this.workspacesList.find(w => w.id === id) ?? null;
  }

  async createWorkspace(input: {
    name: string;
    slug: string;
    defaultCurrency: string;
    timezone: string;
    brandColor?: string;
    demo?: import('@crm-studio/shared').DemoSettings;
    onlyIfEmpty?: boolean;
    restoredId?: string;
  }) {
    if (input.onlyIfEmpty && this.workspacesList.length) throw new WorkspaceAlreadyInitializedError();
    const now = new Date();
    const ws: Workspace = {
      id: input.restoredId ?? randomUUID(),
      name: input.name,
      slug: input.slug,
      brandColor: input.brandColor ?? '#4b5bd6',
      logoUrl: null,
      defaultCurrency: input.defaultCurrency,
      timezone: input.timezone,
      taxId: null,
      addressJson: {},
      settingsJson: input.demo ? { demo: input.demo } : {},
      createdAt: now,
      updatedAt: now,
    };
    this.workspacesList.push(ws);
    return ws;
  }

  async updateWorkspaceSettings(workspaceId: string, updater: (current: Record<string, unknown>) => Record<string, unknown>) {
    const ws = this.workspacesList.find(w => w.id === workspaceId);
    if (!ws) return null;
    const next = updater(ws.settingsJson ?? {});
    if (next === ws.settingsJson) return ws;
    const limit = memberLimit(next);
    if (limit !== null && limit !== memberLimit(ws.settingsJson)) checkCapacity(limit, this.usedPlaces(workspaceId), false);
    if (next.billingBranding !== ws.settingsJson.billingBranding) {
      const branding = next.billingBranding as { logoUrl?: string | null; brandColor?: string; taxId?: string } | undefined;
      ws.logoUrl = branding?.logoUrl ?? null;
      ws.brandColor = branding?.brandColor ?? ws.brandColor;
      ws.taxId = branding?.taxId || null;
    }
    ws.settingsJson = next;
    ws.updatedAt = new Date();
    return ws;
  }

  async listRoles(workspaceId: string) {
    return this.rolesList.filter(r => r.workspaceId === workspaceId);
  }

  async getRoleById(id: string) {
    return this.rolesList.find(r => r.id === id) ?? null;
  }

  async createRole(input: { workspaceId: string; key: string; name: string; description: string; permissions: string[]; isSystem: boolean }) {
    const now = new Date();
    const role: Role = {
      id: randomUUID(),
      ...input,
      createdAt: now,
      updatedAt: now,
    };
    this.rolesList.push(role);
    return role;
  }

  async updateRole(id: string, patch: { name?: string; description?: string; permissions: string[] }) {
    const role = this.rolesList.find(r => r.id === id);
    if (!role) return null;
    if (patch.name !== undefined) role.name = patch.name;
    if (patch.description !== undefined) role.description = patch.description;
    role.permissions = patch.permissions;
    role.updatedAt = new Date();
    return role;
  }

  async deleteRole(workspaceId: string, roleId: string, replacementId?: string) {
    const index = this.rolesList.findIndex(role => role.workspaceId === workspaceId && role.id === roleId);
    if (index === -1) return { deleted: false, reassignedMembers: 0 };
    const members = this.usersList.filter(user => user.workspaceId === workspaceId && user.roleId === roleId);
    if (!replacementId && members.length) return { deleted: false, reassignedMembers: 0 };
    if (replacementId) {
      for (const member of members) {
        member.roleId = replacementId;
        member.updatedAt = new Date();
      }
    }
    this.rolesList.splice(index, 1);
    return { deleted: true, reassignedMembers: members.length };
  }

  async getUserByEmail(email: string) {
    return this.usersList.find(u => u.email === email.toLowerCase()) ?? null;
  }

  async getUserByGoogleSub(googleSub: string) {
    return this.usersList.find(u => u.googleSub === googleSub) ?? null;
  }

  async getUserById(id: string) {
    return this.usersList.find(u => u.id === id) ?? null;
  }

  async listUsers(workspaceId: string) {
    return this.usersList.filter(u => u.workspaceId === workspaceId);
  }

  async createUser(input: {
    workspaceId: string;
    roleId: string;
    email: string;
    passwordHash: string;
    name: string;
    title?: string;
    avatarColor?: string;
    avatarUrl?: string | null;
    googleSub?: string | null;
    timezone?: string;
    status?: string;
  }) {
    const now = new Date();
    if (enabledStatuses.includes(input.status ?? 'active')) this.reservePlace(input.workspaceId, input.roleId);
    const user: User = {
      id: randomUUID(),
      workspaceId: input.workspaceId,
      roleId: input.roleId,
      email: input.email.toLowerCase(),
      passwordHash: input.passwordHash,
      name: input.name,
      title: input.title ?? '',
      avatarColor: input.avatarColor ?? '#4b5bd6',
      avatarUrl: input.avatarUrl ?? null,
      googleSub: input.googleSub ?? null,
      timezone: input.timezone ?? 'UTC',
      status: input.status ?? 'active',
      totpSecretEnc: null,
      totpEnabled: false,
      prefsJson: {},
      lastActiveAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.usersList.push(user);
    return user;
  }

  async saveDashboardLayouts(workspaceId: string, userId: string, expected: string | null, value: PersonalLayouts) {
    const user = this.usersList.find(u => u.id === userId && u.workspaceId === workspaceId);
    if (!user || ((user.prefsJson.dashboardLayouts as PersonalLayouts | undefined)?.version ?? null) !== expected) return false;
    user.prefsJson = { ...user.prefsJson, dashboardLayouts: structuredClone(value) };
    user.updatedAt = new Date();
    return true;
  }

  async updateUser(
    id: string,
    patch: Partial<
      Pick<
        User,
        | 'passwordHash'
        | 'roleId'
        | 'status'
        | 'totpSecretEnc'
        | 'totpEnabled'
        | 'lastActiveAt'
        | 'name'
        | 'title'
        | 'googleSub'
        | 'avatarUrl'
        | 'avatarColor'
        | 'timezone'
        | 'prefsJson'
      >
    >,
    requireEnabled?: boolean,
  ) {
    const user = this.usersList.find(u => u.id === id);
    if (!user || user.status === 'removed' || (requireEnabled && !['active', 'invited'].includes(user.status))) return null;
    Object.assign(user, patch, { ...(patch.prefsJson ? { prefsJson: { ...user.prefsJson, ...patch.prefsJson } } : {}), updatedAt: new Date() });
    return user;
  }

  async changeFactor(workspaceId: string, userId: string, expectedSecret: string | null, keepTokenHash: string | null) {
    if (keepTokenHash && !expectedSecret) return false;
    const user = this.usersList.find(
      u => u.workspaceId === workspaceId && u.id === userId && u.totpSecretEnc === expectedSecret && u.totpEnabled === !keepTokenHash,
    );
    if (!user) return false;
    Object.assign(user, { totpEnabled: !!keepTokenHash, totpSecretEnc: keepTokenHash ? expectedSecret : null, updatedAt: new Date() });
    this.sessionsList = this.sessionsList.filter(s => s.userId !== userId || s.tokenHash === keepTokenHash);
    return true;
  }

  async createSession(input: { userId: string; tokenHash: string; ipAddress?: string; userAgent?: string; expiresAt: Date }) {
    const session: Session = {
      pushEndpointEnc: null,
      pushEndpointHash: null,
      id: randomUUID(),
      userId: input.userId,
      tokenHash: input.tokenHash,
      ipAddress: input.ipAddress ?? null,
      userAgent: input.userAgent ?? null,
      expiresAt: input.expiresAt,
      createdAt: new Date(),
    };
    this.sessionsList.push(session);
    return session;
  }

  async setSessionPush(session: Session, binding: PushBinding) {
    const index = this.sessionsList.findIndex(
      row => row.id === session.id && row.userId === session.userId && row.expiresAt > new Date() && row.pushEndpointEnc === session.pushEndpointEnc,
    );
    if (index < 0 || (binding.pushEndpointHash && this.sessionsList.some(row => row.id !== session.id && row.pushEndpointHash === binding.pushEndpointHash)))
      return false;
    this.sessionsList[index] = { ...session, ...binding };
    return true;
  }

  async getSessionByTokenHash(tokenHash: string) {
    return this.sessionsList.find(s => s.tokenHash === tokenHash) ?? null;
  }

  async listUserSessions(userId: string) {
    return this.sessionsList.filter(s => s.userId === userId).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  async deleteSessionById(userId: string, sessionId: string) {
    const before = this.sessionsList.length;
    this.sessionsList = this.sessionsList.filter(s => !(s.userId === userId && s.id === sessionId));
    return this.sessionsList.length < before;
  }

  async deleteOtherUserSessions(userId: string, keepTokenHash: string) {
    const before = this.sessionsList.length;
    this.sessionsList = this.sessionsList.filter(s => !(s.userId === userId && s.tokenHash !== keepTokenHash));
    return before - this.sessionsList.length;
  }

  async deleteSessionByTokenHash(tokenHash: string) {
    this.sessionsList = this.sessionsList.filter(s => s.tokenHash !== tokenHash);
  }

  async deleteAllUserSessions(userId: string) {
    this.sessionsList = this.sessionsList.filter(s => s.userId !== userId);
  }

  async createPasswordResetToken(input: { userId: string; tokenHash: string; expiresAt: Date }) {
    const record: PasswordResetRecord = {
      id: randomUUID(),
      userId: input.userId,
      tokenHash: input.tokenHash,
      expiresAt: input.expiresAt,
      usedAt: null,
      createdAt: new Date(),
    };
    this.resetsList.push(record);
    return record;
  }

  async getPasswordResetTokenByHash(tokenHash: string) {
    return this.resetsList.find(r => r.tokenHash === tokenHash) ?? null;
  }

  async consumePasswordReset(id: string, passwordHash: string) {
    const record = this.resetsList.find(r => r.id === id);
    const user = this.usersList.find(r => r.id === record?.userId);
    const now = new Date();
    if (!record || !user || !['active', 'invited'].includes(user.status) || record.usedAt || record.expiresAt <= now) return false;
    for (const token of this.resetsList) if (token.userId === user.id && !token.usedAt) token.usedAt = now;
    user.status = 'active';
    user.passwordHash = passwordHash;
    this.sessionsList = this.sessionsList.filter(s => s.userId !== user.id);
    return true;
  }
}

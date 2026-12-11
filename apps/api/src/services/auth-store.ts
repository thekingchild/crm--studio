import { randomUUID } from 'node:crypto';
import {
  and,
  desc,
  eq,
  ne,
  passwordResetTokens,
  roles,
  sessions,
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

export interface AuthStore {
  getFirstWorkspace(): Promise<Workspace | null>;
  getWorkspaceById(id: string): Promise<Workspace | null>;
  createWorkspace(input: { name: string; slug: string; defaultCurrency: string; timezone: string; brandColor?: string }): Promise<Workspace>;
  updateWorkspaceSettings(workspaceId: string, updater: (current: Record<string, unknown>) => Record<string, unknown>): Promise<Workspace | null>;

  listRoles(workspaceId: string): Promise<Role[]>;
  getRoleById(id: string): Promise<Role | null>;
  createRole(input: { workspaceId: string; key: string; name: string; description: string; permissions: string[]; isSystem: boolean }): Promise<Role>;
  updateRole(id: string, patch: { name?: string; description?: string; permissions: string[] }): Promise<Role | null>;
  deleteRole(id: string): Promise<boolean>;
  reassignUsersRole(workspaceId: string, fromRoleId: string, toRoleId: string): Promise<number>;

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
  markPasswordResetUsed(id: string): Promise<void>;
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

  async createWorkspace(input: { name: string; slug: string; defaultCurrency: string; timezone: string; brandColor?: string }) {
    const [ws] = await this.db
      .insert(workspaces)
      .values({
        name: input.name,
        slug: input.slug,
        defaultCurrency: input.defaultCurrency,
        timezone: input.timezone,
        brandColor: input.brandColor ?? '#4b5bd6',
      })
      .returning();
    if (!ws) throw new Error('Failed to create workspace');
    return ws;
  }

  async updateWorkspaceSettings(workspaceId: string, updater: (current: Record<string, unknown>) => Record<string, unknown>) {
    const ws = await this.getWorkspaceById(workspaceId);
    if (!ws) return null;
    const nextSettings = updater((ws.settingsJson ?? {}) as Record<string, unknown>);
    const [updated] = await this.db
      .update(workspaces)
      .set({ settingsJson: nextSettings, updatedAt: new Date() })
      .where(eq(workspaces.id, workspaceId))
      .returning();
    return updated ?? null;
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

  async deleteRole(id: string) {
    const deleted = await this.db.delete(roles).where(eq(roles.id, id)).returning({ id: roles.id });
    return deleted.length > 0;
  }

  async reassignUsersRole(workspaceId: string, fromRoleId: string, toRoleId: string) {
    const updated = await this.db
      .update(users)
      .set({ roleId: toRoleId, updatedAt: new Date() })
      .where(and(eq(users.workspaceId, workspaceId), eq(users.roleId, fromRoleId)))
      .returning({ id: users.id });
    return updated.length;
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
    const [user] = await this.db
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
  ) {
    const [user] = await this.db
      .update(users)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(users.id, id))
      .returning();
    return user ?? null;
  }

  async createSession(input: { userId: string; tokenHash: string; ipAddress?: string; userAgent?: string; expiresAt: Date }) {
    const [session] = await this.db
      .insert(sessions)
      .values({
        userId: input.userId,
        tokenHash: input.tokenHash,
        ipAddress: input.ipAddress ?? null,
        userAgent: input.userAgent ?? null,
        expiresAt: input.expiresAt,
      })
      .returning();
    if (!session) throw new Error('Failed to create session');
    return session;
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

  async markPasswordResetUsed(id: string) {
    await this.db.update(passwordResetTokens).set({ usedAt: new Date() }).where(eq(passwordResetTokens.id, id));
  }
}

/** In-memory AuthStore for deterministic unit and integration testing without a live Postgres instance. */
export class MemoryAuthStore implements AuthStore {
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

  async createWorkspace(input: { name: string; slug: string; defaultCurrency: string; timezone: string; brandColor?: string }) {
    const now = new Date();
    const ws: Workspace = {
      id: randomUUID(),
      name: input.name,
      slug: input.slug,
      brandColor: input.brandColor ?? '#4b5bd6',
      logoUrl: null,
      defaultCurrency: input.defaultCurrency,
      timezone: input.timezone,
      taxId: null,
      addressJson: {},
      settingsJson: {},
      createdAt: now,
      updatedAt: now,
    };
    this.workspacesList.push(ws);
    return ws;
  }

  async updateWorkspaceSettings(workspaceId: string, updater: (current: Record<string, unknown>) => Record<string, unknown>) {
    const ws = this.workspacesList.find(w => w.id === workspaceId);
    if (!ws) return null;
    ws.settingsJson = updater((ws.settingsJson ?? {}) as Record<string, unknown>);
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

  async deleteRole(id: string) {
    const before = this.rolesList.length;
    this.rolesList = this.rolesList.filter(r => r.id !== id);
    return this.rolesList.length < before;
  }

  async reassignUsersRole(workspaceId: string, fromRoleId: string, toRoleId: string) {
    let count = 0;
    for (const u of this.usersList) {
      if (u.workspaceId === workspaceId && u.roleId === fromRoleId) {
        u.roleId = toRoleId;
        u.updatedAt = new Date();
        count += 1;
      }
    }
    return count;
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
  ) {
    const user = this.usersList.find(u => u.id === id);
    if (!user) return null;
    Object.assign(user, patch, { updatedAt: new Date() });
    return user;
  }

  async createSession(input: { userId: string; tokenHash: string; ipAddress?: string; userAgent?: string; expiresAt: Date }) {
    const session: Session = {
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

  async markPasswordResetUsed(id: string) {
    const record = this.resetsList.find(r => r.id === id);
    if (record) record.usedAt = new Date();
  }
}

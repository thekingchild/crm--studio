import { DEFAULT_ROLE_PERMISSIONS, type AuthSessionPayload, type AuthUserSummary, type AuthWorkspaceSummary, type Permission } from '@crm-studio/shared';
import type { Role, User, Workspace } from '@crm-studio/db';
import {
  buildOtpAuthUri,
  decryptSecret,
  encryptSecret,
  generateOpaqueToken,
  generateTotpSecret,
  hashPassword,
  sha256Hex,
  verifyPassword,
  verifyTotpCodeWithStep,
} from '../lib/crypto.js';
import type { AuthStore } from './auth-store.js';

export interface ActiveSessionSummary {
  id: string;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
  expiresAt: string;
  isCurrent: boolean;
}

export class AuthError extends Error {
  constructor(
    public readonly status: 400 | 401 | 403 | 404 | 409,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base || 'crm-studio';
}

function toWorkspaceSummary(ws: Workspace): AuthWorkspaceSummary {
  return {
    id: ws.id,
    name: ws.name,
    slug: ws.slug,
    brandColor: ws.brandColor,
    defaultCurrency: ws.defaultCurrency,
    timezone: ws.timezone,
  };
}

function toUserSummary(user: User, role: Role): AuthUserSummary {
  return {
    id: user.id,
    workspaceId: user.workspaceId,
    email: user.email,
    name: user.name,
    title: user.title,
    avatarColor: user.avatarColor,
    timezone: user.timezone,
    status: user.status,
    totpEnabled: user.totpEnabled,
    role: {
      id: role.id,
      key: role.key,
      name: role.name,
      permissions: role.permissions,
    },
  };
}

export interface ApiKeyResolverFn {
  (plainTextKey: string): Promise<{
    id: string;
    workspaceId: string;
    createdById: string | null;
    name: string;
    keyPrefix: string;
    scopes: Permission[];
    rateLimitPerMin: number;
  } | null>;
}

export class AuthService {
  private apiKeyResolver: ApiKeyResolverFn | null = null;
  // RFC 6238 §5.2 replay protection: tracks last accepted TOTP time step per user on login
  private readonly lastAcceptedTotpStep = new Map<string, number>();

  constructor(
    private readonly store: AuthStore,
    private readonly encryptionKey: string,
    private readonly appName = 'CRM Studio',
  ) {}

  setApiKeyResolver(resolver: ApiKeyResolverFn): void {
    this.apiKeyResolver = resolver;
  }

  async resolveApiKeySession(plainTextKey: string): Promise<{
    session: AuthSessionPayload;
    apiKey: { id: string; name: string; keyPrefix: string; scopes: Permission[]; rateLimitPerMin: number };
  } | null> {
    if (!this.apiKeyResolver || !plainTextKey.startsWith('crm_live_')) return null;
    const resolved = await this.apiKeyResolver(plainTextKey);
    if (!resolved) return null;
    const ws = await this.store.getWorkspaceById(resolved.workspaceId);
    if (!ws) return null;
    const creator = resolved.createdById ? await this.store.getUserById(resolved.createdById) : null;
    return {
      apiKey: {
        id: resolved.id,
        name: resolved.name,
        keyPrefix: resolved.keyPrefix,
        scopes: resolved.scopes,
        rateLimitPerMin: resolved.rateLimitPerMin,
      },
      session: {
        user: {
          id: creator?.id ?? resolved.id,
          workspaceId: resolved.workspaceId,
          email: creator?.email ?? `${resolved.keyPrefix}@api.crm-studio.local`,
          name: `API Key: ${resolved.name}`,
          title: 'API Integration',
          avatarColor: '#4b5bd6',
          timezone: ws.timezone,
          status: 'active',
          totpEnabled: false,
          role: {
            id: `api_key_${resolved.id}`,
            key: 'api_key',
            name: 'Scoped API Key',
            permissions: resolved.scopes,
          },
        },
        workspace: toWorkspaceSummary(ws),
      },
    };
  }

  async getSetupStatus(): Promise<{ needsSetup: boolean; workspace: AuthWorkspaceSummary | null }> {
    const ws = await this.store.getFirstWorkspace();
    return {
      needsSetup: !ws,
      workspace: ws ? toWorkspaceSummary(ws) : null,
    };
  }

  async completeInitialSetup(
    input: {
      workspaceName: string;
      defaultCurrency: string;
      timezone: string;
      adminName: string;
      adminEmail: string;
      password: string;
    },
    meta: { ipAddress?: string; userAgent?: string } = {},
  ): Promise<{ sessionToken: string; expiresAt: Date; session: AuthSessionPayload }> {
    const existingWs = await this.store.getFirstWorkspace();
    if (existingWs) {
      throw new AuthError(409, 'ALREADY_INITIALIZED', 'CRM Studio is already initialized. Please sign in.');
    }

    const ws = await this.store.createWorkspace({
      name: input.workspaceName,
      slug: slugify(input.workspaceName),
      defaultCurrency: input.defaultCurrency.toUpperCase(),
      timezone: input.timezone,
    });

    const ownerRole = await this.store.createRole({
      workspaceId: ws.id,
      key: 'owner',
      name: 'Owner',
      description: 'Full control over workspace settings, billing, CRM, and projects.',
      permissions: [...DEFAULT_ROLE_PERMISSIONS.owner],
      isSystem: true,
    });
    await this.store.createRole({
      workspaceId: ws.id,
      key: 'admin',
      name: 'Admin',
      description: 'Manage team members, projects, CRM, and invoicing.',
      permissions: [...DEFAULT_ROLE_PERMISSIONS.admin],
      isSystem: true,
    });
    await this.store.createRole({
      workspaceId: ws.id,
      key: 'member',
      name: 'Member',
      description: 'Collaborate on projects, tasks, leads, and customer records.',
      permissions: [...DEFAULT_ROLE_PERMISSIONS.member],
      isSystem: true,
    });
    await this.store.createRole({
      workspaceId: ws.id,
      key: 'guest',
      name: 'Guest',
      description: 'Limited view access on assigned projects.',
      permissions: [...DEFAULT_ROLE_PERMISSIONS.guest],
      isSystem: true,
    });

    const user = await this.store.createUser({
      workspaceId: ws.id,
      roleId: ownerRole.id,
      email: input.adminEmail,
      passwordHash: await hashPassword(input.password),
      name: input.adminName,
      title: 'Workspace Owner',
      avatarColor: '#4b5bd6',
      timezone: input.timezone,
      status: 'active',
    });

    const { sessionToken, expiresAt } = await this.issueSession(user.id, true, meta);
    return {
      sessionToken,
      expiresAt,
      session: {
        user: toUserSummary(user, ownerRole),
        workspace: toWorkspaceSummary(ws),
      },
    };
  }

  async login(
    input: { email: string; password: string; rememberMe?: boolean; totpCode?: string },
    meta: { ipAddress?: string; userAgent?: string } = {},
  ): Promise<{ sessionToken: string; expiresAt: Date; session: AuthSessionPayload }> {
    const user = await this.store.getUserByEmail(input.email);
    if (!user || !(await verifyPassword(input.password, user.passwordHash))) {
      throw new AuthError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
    }

    if (user.status === 'deactivated') {
      throw new AuthError(403, 'ACCOUNT_DEACTIVATED', 'This account has been deactivated. Contact an administrator.');
    }

    if (user.totpEnabled && user.totpSecretEnc) {
      if (!input.totpCode) {
        throw new AuthError(401, 'TOTP_REQUIRED', 'Two-factor authentication code is required.');
      }
      const secret = decryptSecret(user.totpSecretEnc, this.encryptionKey);
      const matchedStep = verifyTotpCodeWithStep(secret, input.totpCode);
      if (matchedStep === null) {
        throw new AuthError(401, 'INVALID_TOTP', 'Invalid two-factor authentication code.');
      }
      const prevStep = this.lastAcceptedTotpStep.get(user.id);
      if (prevStep !== undefined && matchedStep <= prevStep) {
        throw new AuthError(401, 'TOTP_REPLAYED', 'This two-factor authentication code has already been used. Wait for the next code.');
      }
      this.lastAcceptedTotpStep.set(user.id, matchedStep);
      if (this.lastAcceptedTotpStep.size > 5000) {
        const oldestKey = this.lastAcceptedTotpStep.keys().next().value;
        if (oldestKey) this.lastAcceptedTotpStep.delete(oldestKey);
      }
    }

    const [role, ws] = await Promise.all([this.store.getRoleById(user.roleId), this.store.getWorkspaceById(user.workspaceId)]);
    if (!role || !ws) {
      throw new AuthError(500 as 400, 'ACCOUNT_MISCONFIGURED', 'User role or workspace not found.');
    }

    await this.store.updateUser(user.id, { lastActiveAt: new Date(), status: 'active' });
    const { sessionToken, expiresAt } = await this.issueSession(user.id, input.rememberMe ?? true, meta);

    return {
      sessionToken,
      expiresAt,
      session: {
        user: toUserSummary({ ...user, status: 'active' }, role),
        workspace: toWorkspaceSummary(ws),
      },
    };
  }

  async logout(sessionToken: string): Promise<void> {
    if (!sessionToken) return;
    await this.store.deleteSessionByTokenHash(sha256Hex(sessionToken));
  }

  async resolveSession(sessionToken: string): Promise<AuthSessionPayload | null> {
    if (!sessionToken) return null;
    const session = await this.store.getSessionByTokenHash(sha256Hex(sessionToken));
    if (!session) return null;
    if (session.expiresAt.getTime() <= Date.now()) {
      await this.store.deleteSessionByTokenHash(session.tokenHash);
      return null;
    }

    const user = await this.store.getUserById(session.userId);
    if (!user || user.status === 'deactivated') return null;

    const [role, ws] = await Promise.all([this.store.getRoleById(user.roleId), this.store.getWorkspaceById(user.workspaceId)]);
    if (!role || !ws) return null;

    return {
      user: toUserSummary(user, role),
      workspace: toWorkspaceSummary(ws),
    };
  }

  async listSessions(userId: string, currentSessionToken?: string | null): Promise<ActiveSessionSummary[]> {
    const currentHash = currentSessionToken ? sha256Hex(currentSessionToken) : null;
    const now = Date.now();
    const rows = await this.store.listUserSessions(userId);
    return rows
      .filter(s => s.expiresAt.getTime() > now)
      .map(s => ({
        id: s.id,
        ipAddress: s.ipAddress,
        userAgent: s.userAgent,
        createdAt: s.createdAt.toISOString(),
        expiresAt: s.expiresAt.toISOString(),
        isCurrent: Boolean(currentHash && s.tokenHash === currentHash),
      }));
  }

  async revokeSession(userId: string, sessionId: string): Promise<boolean> {
    return this.store.deleteSessionById(userId, sessionId);
  }

  async revokeOtherSessions(userId: string, currentSessionToken: string): Promise<number> {
    return this.store.deleteOtherUserSessions(userId, sha256Hex(currentSessionToken));
  }

  async requestPasswordReset(email: string): Promise<{ resetToken: string | null; workspaceId: string | null; userName: string | null }> {
    const user = await this.store.getUserByEmail(email);
    if (!user || user.status === 'deactivated') {
      return { resetToken: null, workspaceId: null, userName: null };
    }
    const rawToken = generateOpaqueToken(32);
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000);
    await this.store.createPasswordResetToken({
      userId: user.id,
      tokenHash: sha256Hex(rawToken),
      expiresAt,
    });
    return { resetToken: rawToken, workspaceId: user.workspaceId, userName: user.name };
  }

  async resetPassword(rawToken: string, newPassword: string): Promise<void> {
    const record = await this.store.getPasswordResetTokenByHash(sha256Hex(rawToken));
    if (!record || record.usedAt || record.expiresAt.getTime() <= Date.now()) {
      throw new AuthError(400, 'INVALID_RESET_TOKEN', 'Reset link is invalid or has expired.');
    }
    await this.store.updateUser(record.userId, { passwordHash: await hashPassword(newPassword) });
    await this.store.markPasswordResetUsed(record.id);
    await this.store.deleteAllUserSessions(record.userId);
  }

  async beginTotpEnrollment(userId: string): Promise<{ secret: string; otpAuthUri: string }> {
    const user = await this.store.getUserById(userId);
    if (!user) throw new AuthError(404, 'USER_NOT_FOUND', 'User not found.');
    const secret = generateTotpSecret();
    await this.store.updateUser(user.id, {
      totpSecretEnc: encryptSecret(secret, this.encryptionKey),
      totpEnabled: false,
    });
    return {
      secret,
      otpAuthUri: buildOtpAuthUri(this.appName, user.email, secret),
    };
  }

  async confirmTotpEnrollment(userId: string, code: string): Promise<void> {
    const user = await this.store.getUserById(userId);
    if (!user || !user.totpSecretEnc) {
      throw new AuthError(400, 'TOTP_NOT_STARTED', 'Two-factor setup has not been started.');
    }
    const secret = decryptSecret(user.totpSecretEnc, this.encryptionKey);
    if (verifyTotpCodeWithStep(secret, code) === null) {
      throw new AuthError(400, 'INVALID_TOTP', 'Verification code did not match.');
    }
    await this.store.updateUser(user.id, { totpEnabled: true });
  }

  async disableTotp(userId: string, password: string): Promise<void> {
    const user = await this.store.getUserById(userId);
    if (!user || !(await verifyPassword(password, user.passwordHash))) {
      throw new AuthError(401, 'INVALID_PASSWORD', 'Current password is incorrect.');
    }
    await this.store.updateUser(user.id, { totpEnabled: false, totpSecretEnc: null });
  }

  async listMembers(workspaceId: string): Promise<AuthUserSummary[]> {
    const [members, rolesList] = await Promise.all([this.store.listUsers(workspaceId), this.store.listRoles(workspaceId)]);
    const roleMap = new Map(rolesList.map(r => [r.id, r]));
    return members.map(m => {
      const role = roleMap.get(m.roleId) ?? {
        id: m.roleId,
        workspaceId,
        key: 'member',
        name: 'Member',
        description: '',
        permissions: [],
        isSystem: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      return toUserSummary(m, role);
    });
  }

  async inviteMember(
    workspaceId: string,
    input: { email: string; name: string; title?: string; roleId: string },
  ): Promise<{ member: AuthUserSummary; temporaryPassword: string }> {
    const existing = await this.store.getUserByEmail(input.email);
    if (existing) {
      throw new AuthError(409, 'EMAIL_EXISTS', 'A member with this email already exists.');
    }
    const role = await this.store.getRoleById(input.roleId);
    if (!role || role.workspaceId !== workspaceId) {
      throw new AuthError(400, 'INVALID_ROLE', 'Selected role does not exist in this workspace.');
    }
    if (role.key === 'owner') {
      throw new AuthError(403, 'OWNER_ROLE_RESTRICTED', 'Cannot directly invite a user as Owner.');
    }

    const temporaryPassword = generateOpaqueToken(12);
    const palette = ['#5A67D8', '#C54B78', '#3B82C4', '#23918A', '#C48A1E', '#8662C9', '#3D8E5F', '#C0612B'];
    const avatarColor = palette[Math.floor(Math.random() * palette.length)] ?? '#4b5bd6';

    const user = await this.store.createUser({
      workspaceId,
      roleId: role.id,
      email: input.email,
      passwordHash: await hashPassword(temporaryPassword),
      name: input.name,
      title: input.title ?? '',
      avatarColor,
      status: 'invited',
    });

    return {
      member: toUserSummary(user, role),
      temporaryPassword,
    };
  }

  async updateMemberRole(workspaceId: string, memberId: string, roleId: string): Promise<AuthUserSummary> {
    const [member, newRole] = await Promise.all([this.store.getUserById(memberId), this.store.getRoleById(roleId)]);
    if (!member || member.workspaceId !== workspaceId) {
      throw new AuthError(404, 'MEMBER_NOT_FOUND', 'Member not found.');
    }
    if (!newRole || newRole.workspaceId !== workspaceId) {
      throw new AuthError(400, 'INVALID_ROLE', 'Role not found.');
    }
    const currentRole = await this.store.getRoleById(member.roleId);
    if (currentRole?.key === 'owner') {
      throw new AuthError(403, 'OWNER_IMMUTABLE', 'Cannot change the role of the workspace Owner.');
    }
    const updated = await this.store.updateUser(member.id, { roleId: newRole.id });
    if (!updated) throw new AuthError(404, 'MEMBER_NOT_FOUND', 'Member not found.');
    return toUserSummary(updated, newRole);
  }

  async listRoles(workspaceId: string): Promise<Role[]> {
    return this.store.listRoles(workspaceId);
  }

  async updateRolePermissions(workspaceId: string, roleId: string, patch: { name?: string; description?: string; permissions: Permission[] }): Promise<Role> {
    const role = await this.store.getRoleById(roleId);
    if (!role || role.workspaceId !== workspaceId) {
      throw new AuthError(404, 'ROLE_NOT_FOUND', 'Role not found.');
    }
    if (role.key === 'owner') {
      throw new AuthError(403, 'OWNER_ROLE_IMMUTABLE', 'Owner role always retains full permissions.');
    }
    const updated = await this.store.updateRole(role.id, patch);
    if (!updated) throw new AuthError(404, 'ROLE_NOT_FOUND', 'Role not found.');
    return updated;
  }

  private async issueSession(userId: string, rememberMe: boolean, meta: { ipAddress?: string; userAgent?: string }) {
    const sessionToken = generateOpaqueToken(32);
    const ttlMs = rememberMe ? 30 * 24 * 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
    const expiresAt = new Date(Date.now() + ttlMs);
    await this.store.createSession({
      userId,
      tokenHash: sha256Hex(sessionToken),
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      expiresAt,
    });
    return { sessionToken, expiresAt };
  }
}

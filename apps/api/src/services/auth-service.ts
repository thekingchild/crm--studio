import { randomUUID } from 'node:crypto';
import { allowedNetwork, readSignIn, enrollment, connection } from './sign-in.js';
import {
  demoSettingsSchema,
  WORKSPACE_ACCENTS,
  type WorkspaceAccent,
  type DemoSetup,
  readRecordPolicy,
  type RecordPolicy,
  DEFAULT_ROLE_PERMISSIONS,
  normalizeUserPreferences,
  PERMISSIONS,
  type AuthSessionPayload,
  type AuthUserSummary,
  type AuthWorkspaceSummary,
  type BrokerageAccess,
  type Permission,
  type RoleDto,
  type UserPreferencesDto,
} from '@crm-studio/shared';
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
import { sanitizeHtml } from '../lib/sanitize.js';
import { WorkspaceAlreadyInitializedError, type AuthStore } from './auth-store.js';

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
  const demo = demoSettingsSchema.safeParse(ws.settingsJson.demo);
  const accent = ws.settingsJson.accent as WorkspaceAccent;
  return {
    ...(demo.success && { demo: demo.data }),
    accent: WORKSPACE_ACCENTS.includes(accent) ? accent : 'indigo',
    id: ws.id,
    name: ws.name,
    slug: ws.slug,
    brandColor: ws.brandColor,
    logoUrl: ws.logoUrl ?? null,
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
    avatarUrl: user.avatarUrl ?? null,
    timezone: user.timezone,
    status: user.status,
    totpEnabled: user.totpEnabled,
    googleConnected: Boolean(user.googleSub),
    prefs: normalizeUserPreferences(user.prefsJson),
    role: {
      id: role.id,
      key: role.key,
      name: role.name,
      permissions: role.key === 'owner' ? [...PERMISSIONS] : role.permissions,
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

  brokerageSummary?: (user: AuthUserSummary) => Promise<BrokerageAccess>;

  async withModules(session: AuthSessionPayload): Promise<AuthSessionPayload> {
    if (!this.brokerageSummary || session.user.role.key === 'api_key' || session.signIn?.enrollmentRequired) return session;
    try {
      const brokerage = await this.brokerageSummary(session.user);
      if (brokerage.permissions.length && session.user.role.key !== 'owner') {
        const ws = await this.store.getWorkspaceById(session.workspace.id);
        if (!ws || readRecordPolicy(ws.settingsJson).rules[session.user.role.id]) return session;
      }
      return { ...session, workspace: { ...session.workspace, brokerage } };
    } catch {
      // A missing migration or unavailable encryption key must not lock staff out of ordinary CRM.
      return session;
    }
  }

  setApiKeyResolver(resolver: ApiKeyResolverFn): void {
    this.apiKeyResolver = resolver;
  }

  async resolveApiKeySession(plainTextKey: string): Promise<{
    session: AuthSessionPayload;
    policy: RecordPolicy;
    roleId: string | null;
    apiKey: { id: string; name: string; keyPrefix: string; scopes: Permission[]; rateLimitPerMin: number };
  } | null> {
    if (!this.apiKeyResolver || !plainTextKey.startsWith('crm_live_')) return null;
    const resolved = await this.apiKeyResolver(plainTextKey);
    if (!resolved) return null;
    const ws = await this.store.getWorkspaceById(resolved.workspaceId);
    if (!ws) return null;
    const creator = resolved.createdById ? await this.store.getUserById(resolved.createdById) : null;
    if (resolved.createdById && (!creator || creator.workspaceId !== ws.id || creator.status !== 'active')) return null;
    let scopes = resolved.scopes;
    const policy = readRecordPolicy(ws.settingsJson);
    if (Object.keys(policy.rules).length) {
      if (!creator || creator.workspaceId !== ws.id || creator.status !== 'active') return null;
      if (policy.rules[creator.roleId]) {
        const role = await this.store.getRoleById(creator.roleId);
        if (!role || role.workspaceId !== ws.id) return null;
        scopes = scopes.filter(p => role.permissions.includes(p));
      }
    }
    return {
      policy,
      roleId: creator?.roleId ?? null,
      apiKey: {
        id: resolved.id,
        name: resolved.name,
        keyPrefix: resolved.keyPrefix,
        scopes,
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
            permissions: scopes,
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
      demo?: DemoSetup;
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

    const ws = await this.store
      .createWorkspace({
        name: input.workspaceName,
        slug: slugify(input.workspaceName),
        defaultCurrency: input.defaultCurrency.toUpperCase(),
        timezone: input.timezone,
        onlyIfEmpty: true,
        demo: input.demo && { ...input.demo, revision: randomUUID() },
      })
      .catch(error => {
        if (error instanceof WorkspaceAlreadyInitializedError)
          throw new AuthError(409, 'ALREADY_INITIALIZED', 'CRM Studio is already initialized. Please sign in.');
        throw error;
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
      session: await this.withModules({
        user: toUserSummary(user, ownerRole),
        workspace: toWorkspaceSummary(ws),
      }),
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

    if (!['active', 'invited'].includes(user.status)) {
      throw new AuthError(403, 'ACCOUNT_DEACTIVATED', 'This account has been deactivated. Contact an administrator.');
    }

    const [role, ws] = await Promise.all([this.store.getRoleById(user.roleId), this.store.getWorkspaceById(user.workspaceId)]);
    if (!role || !ws) {
      throw new AuthError(500 as 400, 'ACCOUNT_MISCONFIGURED', 'User role or workspace not found.');
    }

    const policy = readSignIn(ws.settingsJson);
    if (!allowedNetwork(policy)) throw new AuthError(403, 'STAFF_NETWORK_DENIED', 'This network is not permitted for staff sign-in.');
    const factor = user.totpEnabled ? user.totpSecretEnc : null;
    this.assertLoginTotp(user, input.totpCode);
    if (!(await this.store.updateUser(user.id, { lastActiveAt: new Date(), status: 'active' }, true)))
      throw new AuthError(403, 'ACCOUNT_DEACTIVATED', 'Account unavailable.');
    const { sessionToken, expiresAt } = await this.issueSession(user.id, input.rememberMe ?? true, meta, factor);
    return {
      sessionToken,
      expiresAt,
      session: await this.withModules({
        signIn: enrollment(policy, role.id, user.totpEnabled),
        user: toUserSummary({ ...user, status: 'active' }, role),
        workspace: toWorkspaceSummary(ws),
      }),
    };
  }

  private assertLoginTotp(user: User, code: string | undefined) {
    if (user.totpEnabled) {
      if (!user.totpSecretEnc) {
        throw new AuthError(401, 'TOTP_UNAVAILABLE', 'Two-factor authentication is misconfigured for this account.');
      }
      if (!code) {
        throw new AuthError(401, 'TOTP_REQUIRED', 'Two-factor authentication code is required.');
      }
      const secret = decryptSecret(user.totpSecretEnc, this.encryptionKey);
      const matchedStep = verifyTotpCodeWithStep(secret, code);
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
  }

  async logout(sessionToken: string): Promise<void> {
    if (!sessionToken) return;
    await this.store.deleteSessionByTokenHash(sha256Hex(sessionToken));
  }

  async resolveSession(sessionToken: string): Promise<AuthSessionPayload | null> {
    const identity = await this.resolveStaffRequest(sessionToken);
    return !identity || identity.networkDenied || identity.session.signIn?.enrollmentRequired ? null : identity.session;
  }

  async resolveStaffRequest(sessionToken: string, client = connection()) {
    if (!sessionToken) return null;
    const session = await this.store.getSessionByTokenHash(sha256Hex(sessionToken));
    if (!session) return null;
    if (session.expiresAt.getTime() <= Date.now()) {
      await this.store.deleteSessionByTokenHash(session.tokenHash);
      return null;
    }

    const user = await this.store.getUserById(session.userId);
    if (!user || !['active', 'invited'].includes(user.status)) return null;

    const [role, ws] = await Promise.all([this.store.getRoleById(user.roleId), this.store.getWorkspaceById(user.workspaceId)]);
    if (!role || !ws) return null;

    const signIn = readSignIn(ws.settingsJson);
    return {
      networkDenied: !allowedNetwork(signIn, client),
      session: { user: toUserSummary(user, role), workspace: toWorkspaceSummary(ws), signIn: enrollment(signIn, role.id, user.totpEnabled) },
      roleId: role.id,
      policy: readRecordPolicy(ws.settingsJson),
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
    if (!user || !['active', 'invited'].includes(user.status)) {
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
    if (!(await this.store.consumePasswordReset(record.id, await hashPassword(newPassword)))) {
      throw new AuthError(400, 'INVALID_RESET_TOKEN', 'Reset link is invalid or has expired.');
    }
  }

  async beginTotpEnrollment(userId: string, currentPassword?: string): Promise<{ secret: string; otpAuthUri: string }> {
    const user = await this.store.getUserById(userId);
    if (!user) throw new AuthError(404, 'USER_NOT_FOUND', 'User not found.');
    if (user.totpEnabled) {
      if (!currentPassword) {
        throw new AuthError(403, 'TOTP_ALREADY_ENABLED', 'Two-factor authentication is already enabled. Provide your current password to re-enroll.');
      }
      if (!(await verifyPassword(currentPassword, user.passwordHash))) {
        throw new AuthError(401, 'INVALID_PASSWORD', 'Current password is incorrect.');
      }
    }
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

  async confirmTotpEnrollment(userId: string, code: string, token: string): Promise<void> {
    const user = await this.store.getUserById(userId);
    if (!user || !user.totpSecretEnc) {
      throw new AuthError(400, 'TOTP_NOT_STARTED', 'Two-factor setup has not been started.');
    }
    const secret = decryptSecret(user.totpSecretEnc, this.encryptionKey);
    if (verifyTotpCodeWithStep(secret, code) === null) {
      throw new AuthError(400, 'INVALID_TOTP', 'Verification code did not match.');
    }
    if (!(await this.store.changeFactor(user.workspaceId, userId, user.totpSecretEnc, sha256Hex(token))))
      throw new AuthError(409, 'TOTP_CHANGED', 'Authenticator setup changed. Start again.');
  }

  async disableTotp(userId: string, password: string): Promise<void> {
    const user = await this.store.getUserById(userId);
    if (!user || !(await verifyPassword(password, user.passwordHash))) {
      throw new AuthError(401, 'INVALID_PASSWORD', 'Current password is incorrect.');
    }
    await this.store.updateUser(user.id, { totpEnabled: false, totpSecretEnc: null });
  }

  async updateMyProfile(
    userId: string,
    patch: {
      name?: string;
      title?: string;
      avatarColor?: string;
      timezone?: string;
      prefs?: {
        theme?: UserPreferencesDto['theme'];
        accent?: UserPreferencesDto['accent'];
        density?: UserPreferencesDto['density'];
        sidebarDensity?: UserPreferencesDto['sidebarDensity'];
        defaultLanding?: UserPreferencesDto['defaultLanding'];
        locale?: UserPreferencesDto['locale'];
        dateFormat?: UserPreferencesDto['dateFormat'];
        weekStartsOn?: UserPreferencesDto['weekStartsOn'];
        bio?: string;
        phone?: string;
        helpdeskSignatureHtml?: string;
        helpdeskSignatureAutoInsert?: boolean;
        notifications?: Partial<UserPreferencesDto['notifications']>;
        dashboardWidgets?: Partial<UserPreferencesDto['dashboardWidgets']>;
      };
    },
  ): Promise<AuthSessionPayload> {
    const user = await this.store.getUserById(userId);
    if (!user) throw new AuthError(404, 'USER_NOT_FOUND', 'User not found.');

    const currentPrefs = normalizeUserPreferences(user.prefsJson);
    const sanitizedSig =
      patch.prefs?.helpdeskSignatureHtml !== undefined
        ? patch.prefs.helpdeskSignatureHtml.trim()
          ? sanitizeHtml(patch.prefs.helpdeskSignatureHtml)
          : ''
        : undefined;
    const nextPrefs: UserPreferencesDto = patch.prefs
      ? normalizeUserPreferences({
          ...currentPrefs,
          ...patch.prefs,
          ...(sanitizedSig !== undefined ? { helpdeskSignatureHtml: sanitizedSig } : {}),
          notifications: {
            ...currentPrefs.notifications,
            ...(patch.prefs.notifications ?? {}),
          },
          dashboardWidgets: {
            ...currentPrefs.dashboardWidgets,
            ...(patch.prefs.dashboardWidgets ?? {}),
          },
        })
      : currentPrefs;

    const updated = await this.store.updateUser(user.id, {
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.avatarColor !== undefined ? { avatarColor: patch.avatarColor } : {}),
      ...(patch.timezone !== undefined ? { timezone: patch.timezone } : {}),
      ...(patch.prefs !== undefined ? { prefsJson: nextPrefs as unknown as Record<string, unknown> } : {}),
    });
    if (!updated) throw new AuthError(404, 'USER_NOT_FOUND', 'User not found.');

    const [role, ws] = await Promise.all([this.store.getRoleById(updated.roleId), this.store.getWorkspaceById(updated.workspaceId)]);
    if (!role || !ws) {
      throw new AuthError(500 as 400, 'ACCOUNT_MISCONFIGURED', 'User role or workspace not found.');
    }
    return {
      user: toUserSummary(updated, role),
      workspace: toWorkspaceSummary(ws),
    };
  }

  async changeMyPassword(
    userId: string,
    input: { currentPassword: string; newPassword: string; revokeOtherSessions?: boolean },
    currentSessionToken?: string | null,
  ): Promise<{ revokedCount: number }> {
    const user = await this.store.getUserById(userId);
    if (!user || !(await verifyPassword(input.currentPassword, user.passwordHash))) {
      throw new AuthError(401, 'INVALID_PASSWORD', 'Current password is incorrect.');
    }
    await this.store.updateUser(user.id, { passwordHash: await hashPassword(input.newPassword) });
    let revokedCount = 0;
    if (input.revokeOtherSessions && currentSessionToken) {
      revokedCount = await this.store.deleteOtherUserSessions(user.id, sha256Hex(currentSessionToken));
    }
    return { revokedCount };
  }

  async listMembers(workspaceId: string): Promise<AuthUserSummary[]> {
    const [members, rolesList] = await Promise.all([this.store.listUsers(workspaceId), this.store.listRoles(workspaceId)]);
    const roleMap = new Map(rolesList.map(r => [r.id, r]));
    return members
      .filter(m => m.status !== 'removed')
      .map(m => {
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

  private assertPermissionsWithinCallerScope(
    caller: { id: string; role: { id: string; key: string; permissions: readonly string[] } } | undefined,
    targetPermissions: readonly string[],
  ): void {
    if (!caller || caller.role.key === 'owner') return;
    const held = new Set<string>(caller.role.permissions);
    const disallowed = targetPermissions.filter(p => !held.has(p));
    if (disallowed.length > 0) {
      throw new AuthError(403, 'PRIVILEGE_ESCALATION_DENIED', `Cannot grant or manage permissions you do not hold: ${disallowed.slice(0, 5).join(', ')}.`);
    }
  }

  async inviteMember(
    workspaceId: string,
    input: { email: string; name: string; title?: string; roleId: string },
    caller?: { id: string; role: { id: string; key: string; permissions: readonly string[] } },
    directPassword?: string,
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
    this.assertPermissionsWithinCallerScope(caller, role.permissions);

    const temporaryPassword = generateOpaqueToken(12);
    const palette = ['#5A67D8', '#C54B78', '#3B82C4', '#23918A', '#C48A1E', '#8662C9', '#3D8E5F', '#C0612B'];
    const avatarColor = palette[Math.floor(Math.random() * palette.length)] ?? '#4b5bd6';

    const user = await this.store.createUser({
      workspaceId,
      roleId: role.id,
      email: input.email,
      passwordHash: await hashPassword(directPassword ?? temporaryPassword),
      name: input.name,
      title: input.title ?? '',
      avatarColor,
      status: directPassword ? 'active' : 'invited',
    });

    return {
      member: toUserSummary(user, role),
      temporaryPassword,
    };
  }

  async changeMemberAccess(caller: AuthUserSummary, id: string, status: 'active' | 'deactivated' | 'removed') {
    const member = await this.store.getUserById(id);
    if (!member || member.workspaceId !== caller.workspaceId || member.status === 'removed') throw new AuthError(404, 'MEMBER_NOT_FOUND', 'Member not found.');
    const role = await this.store.getRoleById(member.roleId);
    if (!role || role.workspaceId !== caller.workspaceId || role.key === 'owner' || id === caller.id)
      throw new AuthError(403, 'MEMBER_PROTECTED', 'This account cannot be managed here.');
    this.assertPermissionsWithinCallerScope(caller, role.permissions);
    if (status === 'active' && member.status !== 'deactivated') throw new AuthError(409, 'NOT_SUSPENDED', 'Only suspended members can be restored.');
    const removedRoleId =
      status === 'removed' ? ((await this.store.listRoles(member.workspaceId)).find(r => r.key === 'guest')?.id ?? member.roleId) : undefined;
    if (!(await this.store.changeAccess(member, status, removedRoleId))) throw new AuthError(409, 'MEMBER_CHANGED', 'Member changed. Refresh and retry.');
  }

  async updateMemberRole(
    workspaceId: string,
    memberId: string,
    roleId: string,
    caller?: { id: string; role: { id: string; key: string; permissions: readonly string[] } },
  ): Promise<AuthUserSummary> {
    const [member, newRole] = await Promise.all([this.store.getUserById(memberId), this.store.getRoleById(roleId)]);
    if (!member || member.status === 'removed' || member.workspaceId !== workspaceId) {
      throw new AuthError(404, 'MEMBER_NOT_FOUND', 'Member not found.');
    }
    if (!newRole || newRole.workspaceId !== workspaceId) {
      throw new AuthError(400, 'INVALID_ROLE', 'Role not found.');
    }
    const currentRole = await this.store.getRoleById(member.roleId);
    if (currentRole?.key === 'owner') {
      throw new AuthError(403, 'OWNER_IMMUTABLE', 'Cannot change the role of the workspace Owner.');
    }
    if (newRole.key === 'owner') {
      throw new AuthError(403, 'OWNER_ROLE_RESTRICTED', 'Cannot promote a member directly to the Owner role.');
    }
    if (caller && caller.role.key !== 'owner') {
      if (member.id === caller.id) {
        throw new AuthError(403, 'CANNOT_MODIFY_OWN_ROLE', 'You cannot modify your own role.');
      }
      this.assertPermissionsWithinCallerScope(caller, newRole.permissions);
      if (currentRole) {
        this.assertPermissionsWithinCallerScope(caller, currentRole.permissions);
      }
    }
    const updated = await this.store.updateUser(member.id, { roleId: newRole.id });
    if (!updated) throw new AuthError(404, 'MEMBER_NOT_FOUND', 'Member not found.');
    return toUserSummary(updated, newRole);
  }

  async listRoles(workspaceId: string): Promise<RoleDto[]> {
    const [rolesList, members] = await Promise.all([this.store.listRoles(workspaceId), this.store.listUsers(workspaceId)]);
    const countMap = new Map<string, number>();
    for (const m of members) {
      if (m.status === 'removed') continue;
      countMap.set(m.roleId, (countMap.get(m.roleId) ?? 0) + 1);
    }
    return rolesList.map(r => ({
      id: r.id,
      workspaceId: r.workspaceId,
      key: r.key,
      name: r.name,
      description: r.description,
      permissions: (r.key === 'owner' ? [...PERMISSIONS] : r.permissions) as Permission[],
      isSystem: r.isSystem,
      memberCount: countMap.get(r.id) ?? 0,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  async createRole(
    workspaceId: string,
    input: { name: string; key?: string; description?: string; permissions: Permission[]; cloneFromRoleId?: string },
    caller?: { id: string; role: { id: string; key: string; permissions: readonly string[] } },
  ): Promise<RoleDto> {
    const existingRoles = await this.store.listRoles(workspaceId);
    let key = (input.key || slugify(input.name)).replace(/[^a-z0-9_-]/g, '-').slice(0, 40) || 'custom-role';
    if (['owner', 'admin', 'member', 'guest'].includes(key)) {
      key = `${key}-custom`;
    }
    let suffix = 1;
    const baseKey = key;
    while (existingRoles.some(r => r.key === key)) {
      suffix += 1;
      key = `${baseKey}-${suffix}`;
    }

    let perms = [...new Set(input.permissions)];
    if (input.cloneFromRoleId && perms.length === 0) {
      const source = existingRoles.find(r => r.id === input.cloneFromRoleId);
      if (source) {
        perms = (source.key === 'owner' ? [...PERMISSIONS] : source.permissions) as Permission[];
      }
    }

    this.assertPermissionsWithinCallerScope(caller, perms);

    const created = await this.store.createRole({
      workspaceId,
      key,
      name: input.name,
      description: input.description ?? '',
      permissions: perms,
      isSystem: false,
    });

    return {
      id: created.id,
      workspaceId: created.workspaceId,
      key: created.key,
      name: created.name,
      description: created.description,
      permissions: created.permissions as Permission[],
      isSystem: created.isSystem,
      memberCount: 0,
      createdAt: created.createdAt.toISOString(),
      updatedAt: created.updatedAt.toISOString(),
    };
  }

  async updateRolePermissions(
    workspaceId: string,
    roleId: string,
    patch: { name?: string; description?: string; permissions: Permission[] },
    caller?: { id: string; role: { id: string; key: string; permissions: readonly string[] } },
  ): Promise<RoleDto> {
    const role = await this.store.getRoleById(roleId);
    if (!role || role.workspaceId !== workspaceId) {
      throw new AuthError(404, 'ROLE_NOT_FOUND', 'Role not found.');
    }
    if (role.key === 'owner') {
      throw new AuthError(403, 'OWNER_ROLE_IMMUTABLE', 'Owner role always retains full permissions.');
    }
    if (caller && caller.role.key !== 'owner') {
      if (role.id === caller.role.id) {
        throw new AuthError(403, 'CANNOT_MODIFY_OWN_ROLE', 'You cannot modify the permissions of your own role.');
      }
      this.assertPermissionsWithinCallerScope(caller, role.permissions);
      this.assertPermissionsWithinCallerScope(caller, patch.permissions);
    }
    const updated = await this.store.updateRole(role.id, {
      ...(role.isSystem ? {} : { name: patch.name }),
      description: patch.description,
      permissions: [...new Set(patch.permissions)],
    });
    if (!updated) throw new AuthError(404, 'ROLE_NOT_FOUND', 'Role not found.');
    const members = await this.store.listUsers(workspaceId);
    const memberCount = members.filter(m => m.status !== 'removed' && m.roleId === updated.id).length;
    return {
      id: updated.id,
      workspaceId: updated.workspaceId,
      key: updated.key,
      name: updated.name,
      description: updated.description,
      permissions: updated.permissions as Permission[],
      isSystem: updated.isSystem,
      memberCount,
      createdAt: updated.createdAt.toISOString(),
      updatedAt: updated.updatedAt.toISOString(),
    };
  }

  async deleteRole(workspaceId: string, roleId: string, reassignRoleId: string | undefined, caller: AuthUserSummary) {
    const role = await this.store.getRoleById(roleId);
    if (!role || role.workspaceId !== workspaceId) {
      throw new AuthError(404, 'ROLE_NOT_FOUND', 'Role not found.');
    }
    if (role.isSystem || ['owner', 'admin', 'member', 'guest'].includes(role.key)) {
      throw new AuthError(403, 'SYSTEM_ROLE_IMMUTABLE', 'Built-in system roles cannot be deleted.');
    }
    if (role.id === caller.role.id) {
      throw new AuthError(403, 'CANNOT_MODIFY_OWN_ROLE', 'You cannot delete your own role.');
    }
    this.assertPermissionsWithinCallerScope(caller, role.permissions);
    const members = await this.store.listUsers(workspaceId);
    const assigned = members.filter(m => m.roleId === role.id);
    let targetRoleId: string | undefined;

    if (assigned.length > 0) {
      if (!reassignRoleId) {
        throw new AuthError(409, 'ROLE_IN_USE', `This role is currently assigned to ${assigned.length} member(s). Select a replacement role before deleting.`);
      }
      if (reassignRoleId === role.id) {
        throw new AuthError(400, 'INVALID_REASSIGN_ROLE', 'Replacement role must be different from the role being deleted.');
      }
      const target = await this.store.getRoleById(reassignRoleId);
      if (!target || target.workspaceId !== workspaceId) {
        throw new AuthError(400, 'INVALID_REASSIGN_ROLE', 'Replacement role does not exist in this workspace.');
      }
      if (target.key === 'owner') {
        throw new AuthError(403, 'OWNER_ROLE_RESTRICTED', 'Cannot bulk reassign members into the Owner role.');
      }
      this.assertPermissionsWithinCallerScope(caller, target.permissions);
      targetRoleId = target.id;
    }

    return this.store.deleteRole(workspaceId, role.id, targetRoleId);
  }

  async getFirstWorkspaceRaw(): Promise<Workspace | null> {
    return this.store.getFirstWorkspace();
  }

  async getWorkspaceRaw(workspaceId: string): Promise<Workspace | null> {
    return this.store.getWorkspaceById(workspaceId);
  }

  async updateWorkspaceSettings(workspaceId: string, updater: (current: Record<string, unknown>) => Record<string, unknown>): Promise<Workspace | null> {
    return this.store.updateWorkspaceSettings(workspaceId, updater);
  }

  async loginOrSignupWithGoogle(
    profile: { sub: string; email: string; name: string; picture?: string | null },
    options: { allowSignup: boolean; defaultRoleId?: string | null; allowedDomains?: string[]; totpCode?: string },
    meta: { ipAddress?: string; userAgent?: string } = {},
  ): Promise<{ sessionToken: string; expiresAt: Date; session: AuthSessionPayload; created: boolean }> {
    const email = profile.email.trim().toLowerCase();
    const ws = await this.store.getFirstWorkspace();
    if (!ws) {
      throw new AuthError(400, 'WORKSPACE_NOT_INITIALIZED', 'CRM Studio has not been initialized yet.');
    }

    const policy = readSignIn(ws.settingsJson);
    if (!allowedNetwork(policy)) throw new AuthError(403, 'STAFF_NETWORK_DENIED', 'This network is not permitted for staff sign-in.');
    let user = (await this.store.getUserByGoogleSub(profile.sub)) ?? (await this.store.getUserByEmail(email));
    let created = false;
    const factor = user?.totpEnabled ? user.totpSecretEnc : null;

    if (user) {
      if (user.workspaceId !== ws.id || (user.googleSub && user.googleSub !== profile.sub)) {
        throw new AuthError(403, 'GOOGLE_IDENTITY_MISMATCH', 'The Google identity does not match this staff account.');
      }
      if (!['active', 'invited'].includes(user.status)) {
        throw new AuthError(403, 'ACCOUNT_DEACTIVATED', 'This account has been deactivated. Contact an administrator.');
      }
      this.assertLoginTotp(user, options.totpCode);
      if (
        !(await this.store.updateUser(
          user.id,
          {
            googleSub: profile.sub,
            avatarUrl: profile.picture ?? user.avatarUrl,
            lastActiveAt: new Date(),
            status: 'active',
          },
          true,
        ))
      )
        throw new AuthError(403, 'ACCOUNT_DEACTIVATED', 'Account unavailable.');
    } else {
      if (!options.allowSignup) {
        throw new AuthError(
          403,
          'GOOGLE_SIGNUP_DISABLED',
          'No CRM staff account matches this Google email. Ask an admin to invite you or enable Google signup.',
        );
      }
      const allowedDomains = (options.allowedDomains ?? []).map(d => d.toLowerCase().trim()).filter(Boolean);
      if (allowedDomains.length > 0) {
        const domain = email.split('@')[1]?.toLowerCase() ?? '';
        if (!allowedDomains.includes(domain)) {
          throw new AuthError(403, 'GOOGLE_DOMAIN_NOT_ALLOWED', `Google signup is restricted to approved domains (${allowedDomains.join(', ')}).`);
        }
      }
      const rolesList = await this.store.listRoles(ws.id);
      const targetRole = options.defaultRoleId
        ? rolesList.find(r => r.id === options.defaultRoleId && r.key !== 'owner')
        : rolesList.find(r => r.key === 'member');
      if (!targetRole) {
        throw new AuthError(400, 'NO_SIGNUP_ROLE', 'No default role available for new Google staff accounts.');
      }
      const palette = ['#5A67D8', '#C54B78', '#3B82C4', '#23918A', '#C48A1E', '#8662C9', '#3D8E5F', '#C0612B'];
      const avatarColor = palette[Math.floor(Math.random() * palette.length)] ?? '#4b5bd6';
      user = await this.store.createUser({
        workspaceId: ws.id,
        roleId: targetRole.id,
        email,
        passwordHash: await hashPassword(generateOpaqueToken(24)),
        name: profile.name || email.split('@')[0] || 'Google User',
        title: '',
        avatarColor,
        avatarUrl: profile.picture ?? null,
        googleSub: profile.sub,
        timezone: ws.timezone,
        status: 'active',
      });
      created = true;
    }

    const role = await this.store.getRoleById(user.roleId);
    if (!role) {
      throw new AuthError(500 as 400, 'ACCOUNT_MISCONFIGURED', 'User role not found.');
    }
    const { sessionToken, expiresAt } = await this.issueSession(user.id, true, meta, factor);
    return {
      sessionToken,
      expiresAt,
      created,
      session: await this.withModules({
        signIn: enrollment(policy, role.id, user.totpEnabled),
        user: toUserSummary({ ...user, status: 'active' }, role),
        workspace: toWorkspaceSummary(ws),
      }),
    };
  }

  private async issueSession(userId: string, rememberMe: boolean, meta: { ipAddress?: string; userAgent?: string }, factor: string | null = null) {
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
    // A simultaneous enrollment or reset may have revoked sessions before this insert.
    const current = await this.store.getUserById(userId);
    if (!current || current.status !== 'active' || current.totpEnabled !== !!factor || (factor && current.totpSecretEnc !== factor)) {
      await this.logout(sessionToken);
      throw new AuthError(401, 'SESSION_INVALID', 'Sign-in settings changed. Sign in again.');
    }
    return { sessionToken, expiresAt };
  }
}

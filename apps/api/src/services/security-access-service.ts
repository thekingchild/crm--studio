import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { and, clientRegistrations, desc, eq, type ClientRegistrationRow, type DbClient } from '@crm-studio/db';
import {
  normalizePortalPermissions,
  type ClientRegistrationDto,
  type PortalSessionPayload,
  type PublicAuthConfigDto,
  type SecuritySettingsDto,
  type TurnstileFormsConfig,
} from '@crm-studio/shared';
import type { Env } from '../config/env.js';
import { decryptSecret, encryptSecret, generateOpaqueToken, hashPassword } from '../lib/crypto.js';
import { escapeHtmlText } from '../lib/sanitize.js';
import type { AuthService } from './auth-service.js';
import type { CrmStore } from './crm-store.js';
import type { NotificationService } from './notification-service.js';
import type { PortalService } from './portal-service.js';
import type { WebhookDispatcher } from './webhook-dispatcher.js';

export type TurnstileSurface = keyof TurnstileFormsConfig;

export interface GoogleUserProfile {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string;
  givenName: string;
  familyName: string;
  picture?: string | null;
}

export type GoogleCodeExchangerFn = (params: {
  code: string;
  codeVerifier: string;
  redirectUri: string;
  clientId: string;
  clientSecret: string;
}) => Promise<GoogleUserProfile>;

export type GoogleIdTokenVerifierFn = (idToken: string, expectedClientId: string) => Promise<GoogleUserProfile>;

interface StoredSecuritySettings {
  googleAuth?: {
    enabled?: boolean;
    clientId?: string;
    clientSecretEnc?: string | null;
    allowStaffLogin?: boolean;
    allowStaffSignup?: boolean;
    staffSignupApproved?: boolean;
    defaultStaffRoleId?: string | null;
    allowedStaffDomains?: string[];
    allowClientPortalAuth?: boolean;
  };
  turnstile?: {
    enabled?: boolean;
    siteKey?: string;
    secretKeyEnc?: string | null;
    appearance?: 'always' | 'interaction-only' | 'execute';
    allowedHostnames?: string[];
    forms?: Partial<TurnstileFormsConfig>;
  };
  clientRegistration?: {
    enabled?: boolean;
    approvalMode?: 'auto' | 'manual';
    allowGoogleSignup?: boolean;
    defaultCustomerType?: 'company' | 'individual';
    defaultPortalPermissions?: Record<string, boolean>;
    welcomeMessage?: string;
    notifyAdminOnRegistration?: boolean;
  };
}

const DEFAULT_TURNSTILE_FORMS: TurnstileFormsConfig = {
  staffLogin: true,
  staffForgotPassword: true,
  portalLogin: true,
  clientRegistration: true,
  webToLead: true,
  publicComments: false,
};

const DEFAULT_PORTAL_PERMS: Record<string, boolean> = {
  projects: true,
  proposals: true,
  estimates: true,
  invoices: true,
  credit_notes: true,
  contracts: true,
  tickets: true,
};

function maskSecret(val: string | null | undefined): string {
  if (!val) return '';
  if (val.length <= 8) return '••••••••';
  return `${val.slice(0, 4)}••••${val.slice(-4)}`;
}

export function generatePkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = randomBytes(32).toString('base64url');
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeVerifier, codeChallenge };
}

function toRegistrationDto(row: ClientRegistrationRow): ClientRegistrationDto {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    status: row.status as 'pending' | 'approved' | 'rejected',
    accountType: row.accountType as 'company' | 'individual',
    companyName: row.companyName,
    firstName: row.firstName,
    lastName: row.lastName,
    email: row.email,
    phone: row.phone,
    whatsappPhone: row.whatsappPhone,
    website: row.website,
    taxId: row.taxId,
    address: (row.addressJson ?? {}) as Record<string, string>,
    notes: row.notes,
    viaGoogle: Boolean(row.googleSub),
    customerId: row.customerId ?? null,
    contactId: row.contactId ?? null,
    reviewedById: row.reviewedById ?? null,
    reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : null,
    rejectionReason: row.rejectionReason ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export class SecurityAccessError extends Error {
  constructor(
    public readonly status: 400 | 401 | 403 | 404 | 409,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export class SecurityAccessService {
  private readonly memoryRegistrations: ClientRegistrationRow[] = [];

  privacyRegistrations(ws: string, id?: string) {
    return this.memoryRegistrations.filter(r => r.workspaceId === ws && r.contactId && (!id || r.contactId === id));
  }

  constructor(
    private readonly db: DbClient | undefined,
    private readonly env: Env,
    private readonly authService: AuthService,
    private readonly crmStore: CrmStore,
    private readonly portalService: PortalService,
    private readonly notificationService?: NotificationService,
    private readonly webhookDispatcher?: WebhookDispatcher,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly googleCodeExchanger?: GoogleCodeExchangerFn,
    private readonly googleIdTokenVerifier?: GoogleIdTokenVerifierFn,
  ) {}

  private resolveStoredSecurity(settingsJson: Record<string, unknown> | undefined): StoredSecuritySettings {
    return ((settingsJson?.security ?? {}) as StoredSecuritySettings) || {};
  }

  private getGoogleRuntimeConfig(stored: StoredSecuritySettings): {
    enabled: boolean;
    clientId: string;
    clientSecret: string;
    allowStaffLogin: boolean;
    allowStaffSignup: boolean;
    defaultStaffRoleId: string | null;
    allowedStaffDomains: string[];
    allowClientPortalAuth: boolean;
  } {
    const g = stored.googleAuth ?? {};
    const clientId = g.clientId?.trim() || this.env.GOOGLE_CLIENT_ID?.trim() || '';
    let clientSecret = '';
    if (g.clientSecretEnc) {
      try {
        clientSecret = decryptSecret(g.clientSecretEnc, this.env.ENCRYPTION_KEY);
      } catch {
        clientSecret = '';
      }
    }
    if (!clientSecret && this.env.GOOGLE_CLIENT_SECRET?.trim()) {
      clientSecret = this.env.GOOGLE_CLIENT_SECRET.trim();
    }
    const enabled = Boolean(g.enabled ?? (clientId && clientSecret));
    return {
      enabled: enabled && Boolean(clientId),
      clientId,
      clientSecret,
      allowStaffLogin: g.allowStaffLogin ?? true,
      allowStaffSignup: g.staffSignupApproved === true && g.allowStaffSignup === true,
      defaultStaffRoleId: g.defaultStaffRoleId ?? null,
      allowedStaffDomains: Array.isArray(g.allowedStaffDomains) ? g.allowedStaffDomains : [],
      allowClientPortalAuth: g.allowClientPortalAuth ?? true,
    };
  }

  private getTurnstileRuntimeConfig(stored: StoredSecuritySettings): {
    enabled: boolean;
    siteKey: string;
    secretKey: string;
    appearance: 'always' | 'interaction-only' | 'execute';
    allowedHostnames: string[];
    forms: TurnstileFormsConfig;
  } {
    const t = stored.turnstile ?? {};
    const siteKey = t.siteKey?.trim() || this.env.TURNSTILE_SITE_KEY?.trim() || '';
    let secretKey = '';
    if (t.secretKeyEnc) {
      try {
        secretKey = decryptSecret(t.secretKeyEnc, this.env.ENCRYPTION_KEY);
      } catch {
        secretKey = '';
      }
    }
    if (!secretKey && this.env.TURNSTILE_SECRET_KEY?.trim()) {
      secretKey = this.env.TURNSTILE_SECRET_KEY.trim();
    }
    const envHostnames = (this.env.TURNSTILE_HOSTNAMES ?? '')
      .split(',')
      .map(h => h.trim().toLowerCase())
      .filter(Boolean);
    const allowedHostnames = Array.isArray(t.allowedHostnames) && t.allowedHostnames.length > 0 ? t.allowedHostnames : envHostnames;
    const enabled = Boolean(t.enabled ?? false);
    return {
      enabled: enabled && Boolean(siteKey) && Boolean(secretKey),
      siteKey,
      secretKey,
      appearance: t.appearance ?? 'always',
      allowedHostnames,
      forms: { ...DEFAULT_TURNSTILE_FORMS, ...(t.forms ?? {}) },
    };
  }

  private getClientRegRuntimeConfig(stored: StoredSecuritySettings) {
    const c = stored.clientRegistration ?? {};
    return {
      enabled: c.enabled ?? false,
      approvalMode: (c.approvalMode ?? 'manual') as 'auto' | 'manual',
      allowGoogleSignup: c.allowGoogleSignup ?? true,
      defaultCustomerType: (c.defaultCustomerType ?? 'company') as 'company' | 'individual',
      defaultPortalPermissions: normalizePortalPermissions(c.defaultPortalPermissions ?? DEFAULT_PORTAL_PERMS),
      welcomeMessage: c.welcomeMessage ?? '',
      notifyAdminOnRegistration: c.notifyAdminOnRegistration ?? true,
    };
  }

  async getSecuritySettings(workspaceId: string, appUrl: string): Promise<SecuritySettingsDto> {
    const ws = await this.authService.getWorkspaceRaw(workspaceId);
    const stored = this.resolveStoredSecurity(ws?.settingsJson as Record<string, unknown> | undefined);
    const g = this.getGoogleRuntimeConfig(stored);
    const t = this.getTurnstileRuntimeConfig(stored);
    const c = this.getClientRegRuntimeConfig(stored);
    const base = appUrl.replace(/\/+$/, '');

    return {
      googleAuth: {
        enabled: Boolean(stored.googleAuth?.enabled ?? g.enabled),
        clientId: g.clientId,
        hasClientSecret: Boolean(g.clientSecret),
        clientSecretMasked: maskSecret(g.clientSecret),
        allowStaffLogin: g.allowStaffLogin,
        allowStaffSignup: g.allowStaffSignup,
        defaultStaffRoleId: g.defaultStaffRoleId,
        allowedStaffDomains: g.allowedStaffDomains,
        allowClientPortalAuth: g.allowClientPortalAuth,
        redirectUri: `${base}/api/v1/auth/google/callback`,
      },
      turnstile: {
        enabled: Boolean(stored.turnstile?.enabled ?? false),
        siteKey: t.siteKey,
        hasSecretKey: Boolean(t.secretKey),
        secretKeyMasked: maskSecret(t.secretKey),
        appearance: t.appearance,
        allowedHostnames: t.allowedHostnames,
        forms: t.forms,
      },
      clientRegistration: {
        ...c,
        registrationUrl: `${base}/portal/register`,
      },
    };
  }

  async updateSecuritySettings(
    workspaceId: string,
    patch: {
      googleAuth?: {
        enabled: boolean;
        clientId?: string;
        clientSecret?: string;
        allowStaffLogin?: boolean;
        allowStaffSignup?: boolean;
        defaultStaffRoleId?: string | null;
        allowedStaffDomains?: string[];
        allowClientPortalAuth?: boolean;
      };
      turnstile?: {
        enabled: boolean;
        siteKey?: string;
        secretKey?: string;
        appearance?: 'always' | 'interaction-only' | 'execute';
        allowedHostnames?: string[];
        forms?: Partial<TurnstileFormsConfig>;
      };
      clientRegistration?: {
        enabled: boolean;
        approvalMode?: 'auto' | 'manual';
        allowGoogleSignup?: boolean;
        defaultCustomerType?: 'company' | 'individual';
        defaultPortalPermissions?: Record<string, boolean>;
        welcomeMessage?: string;
        notifyAdminOnRegistration?: boolean;
      };
    },
    appUrl: string,
  ): Promise<SecuritySettingsDto> {
    await this.authService.updateWorkspaceSettings(workspaceId, current => {
      const prevSec = this.resolveStoredSecurity(current);
      const nextSec: StoredSecuritySettings = { ...prevSec };

      if (patch.googleAuth) {
        const prevG = prevSec.googleAuth ?? {};
        let clientSecretEnc = prevG.clientSecretEnc ?? null;
        if (patch.googleAuth.clientSecret !== undefined && patch.googleAuth.clientSecret.trim()) {
          clientSecretEnc = encryptSecret(patch.googleAuth.clientSecret.trim(), this.env.ENCRYPTION_KEY);
        }
        nextSec.googleAuth = {
          enabled: patch.googleAuth.enabled,
          clientId: patch.googleAuth.clientId !== undefined ? patch.googleAuth.clientId.trim() : (prevG.clientId ?? ''),
          clientSecretEnc,
          allowStaffLogin: patch.googleAuth.allowStaffLogin ?? prevG.allowStaffLogin ?? true,
          allowStaffSignup: patch.googleAuth.allowStaffSignup ?? prevG.allowStaffSignup ?? false,
          staffSignupApproved: patch.googleAuth.allowStaffSignup ?? prevG.staffSignupApproved ?? false,
          defaultStaffRoleId:
            patch.googleAuth.defaultStaffRoleId !== undefined
              ? patch.googleAuth.defaultStaffRoleId
              : prevG.staffSignupApproved
                ? (prevG.defaultStaffRoleId ?? null)
                : null,
          allowedStaffDomains: patch.googleAuth.allowedStaffDomains ?? prevG.allowedStaffDomains ?? [],
          allowClientPortalAuth: patch.googleAuth.allowClientPortalAuth ?? prevG.allowClientPortalAuth ?? true,
        };
      }

      if (patch.turnstile) {
        const prevT = prevSec.turnstile ?? {};
        let secretKeyEnc = prevT.secretKeyEnc ?? null;
        if (patch.turnstile.secretKey !== undefined && patch.turnstile.secretKey.trim()) {
          secretKeyEnc = encryptSecret(patch.turnstile.secretKey.trim(), this.env.ENCRYPTION_KEY);
        }
        nextSec.turnstile = {
          enabled: patch.turnstile.enabled,
          siteKey: patch.turnstile.siteKey !== undefined ? patch.turnstile.siteKey.trim() : (prevT.siteKey ?? ''),
          secretKeyEnc,
          appearance: patch.turnstile.appearance ?? prevT.appearance ?? 'always',
          allowedHostnames: patch.turnstile.allowedHostnames ?? prevT.allowedHostnames ?? [],
          forms: { ...DEFAULT_TURNSTILE_FORMS, ...(prevT.forms ?? {}), ...(patch.turnstile.forms ?? {}) },
        };
      }

      if (patch.clientRegistration) {
        const prevC = prevSec.clientRegistration ?? {};
        nextSec.clientRegistration = {
          enabled: patch.clientRegistration.enabled,
          approvalMode: patch.clientRegistration.approvalMode ?? prevC.approvalMode ?? 'manual',
          allowGoogleSignup: patch.clientRegistration.allowGoogleSignup ?? prevC.allowGoogleSignup ?? true,
          defaultCustomerType: patch.clientRegistration.defaultCustomerType ?? prevC.defaultCustomerType ?? 'company',
          defaultPortalPermissions: patch.clientRegistration.defaultPortalPermissions
            ? normalizePortalPermissions(patch.clientRegistration.defaultPortalPermissions)
            : (prevC.defaultPortalPermissions ?? DEFAULT_PORTAL_PERMS),
          welcomeMessage: patch.clientRegistration.welcomeMessage ?? prevC.welcomeMessage ?? '',
          notifyAdminOnRegistration: patch.clientRegistration.notifyAdminOnRegistration ?? prevC.notifyAdminOnRegistration ?? true,
        };
      }

      return { ...current, security: nextSec };
    });

    return this.getSecuritySettings(workspaceId, appUrl);
  }

  async getPublicAuthConfig(): Promise<PublicAuthConfigDto> {
    const ws = await this.authService.getFirstWorkspaceRaw();
    if (!ws) {
      return {
        workspace: null,
        googleAuth: { enabled: false, staffEnabled: false, staffSignupEnabled: false, portalEnabled: false },
        clientRegistration: { enabled: false, approvalMode: 'manual', allowGoogleSignup: false, defaultCustomerType: 'company', welcomeMessage: '' },
        turnstile: { enabled: false, siteKey: '', appearance: 'always', forms: { ...DEFAULT_TURNSTILE_FORMS } },
      };
    }

    const stored = this.resolveStoredSecurity(ws.settingsJson as Record<string, unknown> | undefined);
    const g = this.getGoogleRuntimeConfig(stored);
    const t = this.getTurnstileRuntimeConfig(stored);
    const c = this.getClientRegRuntimeConfig(stored);

    return {
      workspace: {
        name: ws.name,
        logoUrl: ws.logoUrl ?? null,
        brandColor: ws.brandColor,
      },
      googleAuth: {
        enabled: g.enabled && Boolean(g.clientSecret),
        staffEnabled: g.enabled && Boolean(g.clientSecret) && g.allowStaffLogin,
        staffSignupEnabled: g.enabled && Boolean(g.clientSecret) && g.allowStaffLogin && g.allowStaffSignup,
        portalEnabled: g.enabled && Boolean(g.clientSecret) && g.allowClientPortalAuth,
      },
      clientRegistration: {
        enabled: c.enabled,
        approvalMode: c.approvalMode,
        allowGoogleSignup: c.allowGoogleSignup && g.enabled && Boolean(g.clientSecret) && g.allowClientPortalAuth,
        defaultCustomerType: c.defaultCustomerType,
        welcomeMessage: c.welcomeMessage,
      },
      turnstile: {
        enabled: t.enabled,
        siteKey: t.enabled ? t.siteKey : '',
        appearance: t.appearance,
        forms: t.forms,
      },
    };
  }

  /**
   * Canonical server-side Cloudflare Turnstile siteverify check.
   * Fails closed (throws 403 SecurityAccessError) if enabled for the given surface and verification fails.
   */
  async assertTurnstileVerified(surface: TurnstileSurface, token: string | undefined, expectedAction: string, clientIp?: string): Promise<void> {
    const ws = await this.authService.getFirstWorkspaceRaw();
    if (!ws) return;
    const stored = this.resolveStoredSecurity(ws.settingsJson as Record<string, unknown> | undefined);
    const t = this.getTurnstileRuntimeConfig(stored);
    if (!t.enabled || !t.forms[surface]) return;

    if (typeof token !== 'string' || token.trim().length === 0 || token.length > 2048) {
      throw new SecurityAccessError(403, 'TURNSTILE_REQUIRED', 'Please complete the Cloudflare Turnstile security check.');
    }

    let result: { success?: boolean; action?: string; hostname?: string; 'error-codes'?: string[] };
    try {
      const formBody = new URLSearchParams({
        secret: t.secretKey,
        response: token.trim(),
      });
      if (clientIp) formBody.set('remoteip', clientIp);

      const res = await this.fetchImpl('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: formBody,
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        throw new Error(`siteverify HTTP ${res.status}`);
      }
      result = (await res.json()) as typeof result;
    } catch (err) {
      if (err instanceof SecurityAccessError) throw err;
      throw new SecurityAccessError(403, 'TURNSTILE_VERIFICATION_FAILED', 'Security verification failed. Please retry.');
    }

    if (!result?.success) {
      throw new SecurityAccessError(403, 'TURNSTILE_VERIFICATION_FAILED', 'Turnstile verification was rejected or expired. Please try again.');
    }
    if (result.action && expectedAction && result.action !== expectedAction) {
      throw new SecurityAccessError(403, 'TURNSTILE_ACTION_MISMATCH', 'Security challenge action mismatch.');
    }
    if (t.allowedHostnames.length > 0 && result.hostname && !t.allowedHostnames.includes(result.hostname.toLowerCase())) {
      throw new SecurityAccessError(403, 'TURNSTILE_HOSTNAME_MISMATCH', 'Security challenge hostname is not allowed.');
    }
  }

  // ---- Google OAuth 2.0 / OIDC ----

  async startGoogleOAuth(params: {
    audience: 'staff' | 'portal';
    mode: 'login' | 'register';
    redirectUri: string;
  }): Promise<{ authorizationUrl: string; state: string; codeVerifier: string }> {
    const ws = await this.authService.getFirstWorkspaceRaw();
    if (!ws) throw new SecurityAccessError(400, 'WORKSPACE_NOT_INITIALIZED', 'Workspace not initialized.');
    const stored = this.resolveStoredSecurity(ws.settingsJson as Record<string, unknown> | undefined);
    const g = this.getGoogleRuntimeConfig(stored);
    if (!g.enabled || !g.clientId || !g.clientSecret) {
      throw new SecurityAccessError(400, 'GOOGLE_AUTH_DISABLED', 'Google sign-in is not configured for this workspace.');
    }
    if (params.audience === 'staff' && !g.allowStaffLogin) {
      throw new SecurityAccessError(403, 'GOOGLE_STAFF_DISABLED', 'Google sign-in is disabled for staff accounts.');
    }
    if (params.audience === 'portal' && !g.allowClientPortalAuth) {
      throw new SecurityAccessError(403, 'GOOGLE_PORTAL_DISABLED', 'Google sign-in is disabled for the client portal.');
    }

    const state = generateOpaqueToken(24);
    const { codeVerifier, codeChallenge } = generatePkcePair();
    const qs = new URLSearchParams({
      client_id: g.clientId,
      redirect_uri: params.redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      prompt: 'select_account',
      access_type: 'online',
    });

    return {
      authorizationUrl: `https://accounts.google.com/o/oauth2/v2/auth?${qs.toString()}`,
      state,
      codeVerifier,
    };
  }

  async resolveGoogleProfileFromCode(code: string, codeVerifier: string, redirectUri: string): Promise<GoogleUserProfile> {
    const ws = await this.authService.getFirstWorkspaceRaw();
    if (!ws) throw new SecurityAccessError(400, 'WORKSPACE_NOT_INITIALIZED', 'Workspace not initialized.');
    const stored = this.resolveStoredSecurity(ws.settingsJson as Record<string, unknown> | undefined);
    const g = this.getGoogleRuntimeConfig(stored);
    if (!g.enabled || !g.clientId || !g.clientSecret) {
      throw new SecurityAccessError(400, 'GOOGLE_AUTH_DISABLED', 'Google sign-in is not configured.');
    }

    if (this.googleCodeExchanger) {
      return this.googleCodeExchanger({ code, codeVerifier, redirectUri, clientId: g.clientId, clientSecret: g.clientSecret });
    }

    const tokenRes = await this.fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: g.clientId,
        client_secret: g.clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
        code_verifier: codeVerifier,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!tokenRes.ok) {
      throw new SecurityAccessError(401, 'GOOGLE_TOKEN_EXCHANGE_FAILED', 'Unable to verify Google authorization code.');
    }
    const tokenJson = (await tokenRes.json()) as { access_token?: string };
    if (!tokenJson.access_token) {
      throw new SecurityAccessError(401, 'GOOGLE_TOKEN_EXCHANGE_FAILED', 'Google did not return an access token.');
    }

    const userRes = await this.fetchImpl('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${tokenJson.access_token}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!userRes.ok) {
      throw new SecurityAccessError(401, 'GOOGLE_USERINFO_FAILED', 'Unable to fetch Google account profile.');
    }
    const u = (await userRes.json()) as {
      sub?: string;
      email?: string;
      email_verified?: boolean;
      name?: string;
      given_name?: string;
      family_name?: string;
      picture?: string;
    };
    if (!u.sub || !u.email || !u.email_verified) {
      throw new SecurityAccessError(401, 'GOOGLE_UNVERIFIED_EMAIL', 'A verified Google email address is required.');
    }

    return {
      sub: u.sub,
      email: u.email.toLowerCase(),
      emailVerified: true,
      name: u.name || u.email.split('@')[0] || 'User',
      givenName: u.given_name || (u.name ? u.name.split(/\s+/)[0] || '' : u.email.split('@')[0] || 'Client'),
      familyName: u.family_name || (u.name ? u.name.split(/\s+/).slice(1).join(' ') : ''),
      picture: u.picture ?? null,
    };
  }

  async resolveGoogleProfileFromIdToken(idToken: string): Promise<GoogleUserProfile> {
    const ws = await this.authService.getFirstWorkspaceRaw();
    if (!ws) throw new SecurityAccessError(400, 'WORKSPACE_NOT_INITIALIZED', 'Workspace not initialized.');
    const stored = this.resolveStoredSecurity(ws.settingsJson as Record<string, unknown> | undefined);
    const g = this.getGoogleRuntimeConfig(stored);
    if (!g.enabled || !g.clientId) {
      throw new SecurityAccessError(400, 'GOOGLE_AUTH_DISABLED', 'Google sign-in is not configured.');
    }
    if (this.googleIdTokenVerifier) {
      return this.googleIdTokenVerifier(idToken, g.clientId);
    }
    const res = await this.fetchImpl(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new SecurityAccessError(401, 'GOOGLE_INVALID_TOKEN', 'Invalid Google ID token.');
    }
    const u = (await res.json()) as {
      aud?: string;
      sub?: string;
      email?: string;
      email_verified?: string | boolean;
      name?: string;
      given_name?: string;
      family_name?: string;
      picture?: string;
    };
    if (u.aud !== g.clientId || !u.sub || !u.email || (u.email_verified !== true && u.email_verified !== 'true')) {
      throw new SecurityAccessError(401, 'GOOGLE_INVALID_TOKEN', 'Google token audience or email verification failed.');
    }
    return {
      sub: u.sub,
      email: u.email.toLowerCase(),
      emailVerified: true,
      name: u.name || u.email.split('@')[0] || 'User',
      givenName: u.given_name || (u.name ? u.name.split(/\s+/)[0] || '' : 'Client'),
      familyName: u.family_name || (u.name ? u.name.split(/\s+/).slice(1).join(' ') : ''),
      picture: u.picture ?? null,
    };
  }

  async completeGoogleStaffAuth(profile: GoogleUserProfile, meta?: { ipAddress?: string; userAgent?: string }, totpCode?: string) {
    const ws = await this.authService.getFirstWorkspaceRaw();
    if (!ws) throw new SecurityAccessError(400, 'WORKSPACE_NOT_INITIALIZED', 'Workspace not initialized.');
    const stored = this.resolveStoredSecurity(ws.settingsJson as Record<string, unknown> | undefined);
    const g = this.getGoogleRuntimeConfig(stored);
    if (!g.enabled || !g.allowStaffLogin) {
      throw new SecurityAccessError(403, 'GOOGLE_STAFF_DISABLED', 'Google sign-in is disabled for staff.');
    }
    return this.authService.loginOrSignupWithGoogle(
      { sub: profile.sub, email: profile.email, name: profile.name, picture: profile.picture },
      {
        allowSignup: g.allowStaffSignup && totpCode === undefined,
        defaultRoleId: g.defaultStaffRoleId,
        allowedDomains: g.allowedStaffDomains,
        totpCode,
      },
      meta,
    );
  }

  async completeGooglePortalAuth(
    profile: GoogleUserProfile,
    meta?: { ipAddress?: string; userAgent?: string },
  ): Promise<
    | { outcome: 'authenticated'; token: string; session: PortalSessionPayload }
    | { outcome: 'pending_approval'; registration: ClientRegistrationDto; message: string }
  > {
    const ws = await this.authService.getFirstWorkspaceRaw();
    if (!ws) throw new SecurityAccessError(400, 'WORKSPACE_NOT_INITIALIZED', 'Workspace not initialized.');
    const stored = this.resolveStoredSecurity(ws.settingsJson as Record<string, unknown> | undefined);
    const g = this.getGoogleRuntimeConfig(stored);
    const c = this.getClientRegRuntimeConfig(stored);
    if (!g.enabled || !g.allowClientPortalAuth) {
      throw new SecurityAccessError(403, 'GOOGLE_PORTAL_DISABLED', 'Google sign-in is disabled for client portal.');
    }

    const existingContact = await this.portalService.findContactByEmailForPortal(profile.email);
    if (existingContact) {
      if (!existingContact.contact.portalEnabled) {
        throw new SecurityAccessError(403, 'PORTAL_DISABLED', 'Your client portal account is currently disabled.');
      }
      const { token, session } = await this.portalService.issueSessionForContact(
        existingContact.workspaceId,
        existingContact.contact.id,
        existingContact.contact.customerId,
        meta,
      );
      return { outcome: 'authenticated', token, session };
    }

    if (!c.enabled || !c.allowGoogleSignup) {
      throw new SecurityAccessError(
        403,
        'CLIENT_REGISTRATION_DISABLED',
        'No active client portal account matches this Google email, and self-registration via Google is disabled.',
      );
    }

    const regResult = await this.submitClientRegistration(
      {
        accountType: c.defaultCustomerType,
        companyName: profile.name,
        firstName: profile.givenName || profile.name,
        lastName: profile.familyName || '',
        email: profile.email,
        phone: '',
        whatsappPhone: '',
        website: '',
        taxId: '',
        notes: 'Registered via Google Sign-In',
        password: generateOpaqueToken(24),
        googleSub: profile.sub,
      },
      meta,
    );

    if (regResult.status === 'approved' && regResult.portalToken && regResult.portalSession) {
      return { outcome: 'authenticated', token: regResult.portalToken, session: regResult.portalSession };
    }

    return {
      outcome: 'pending_approval',
      registration: regResult.registration,
      message: regResult.message,
    };
  }

  // ---- Client Self-Registration (Auto / Manual Approval) ----

  async submitClientRegistration(
    input: {
      accountType: 'company' | 'individual';
      companyName?: string;
      firstName: string;
      lastName?: string;
      email: string;
      phone?: string;
      whatsappPhone?: string;
      website?: string;
      taxId?: string;
      address?: Record<string, string>;
      notes?: string;
      password: string;
      googleSub?: string | null;
    },
    meta?: { ipAddress?: string; userAgent?: string },
  ): Promise<{
    status: 'approved' | 'pending';
    registration: ClientRegistrationDto;
    message: string;
    portalToken?: string;
    portalSession?: PortalSessionPayload;
  }> {
    const ws = await this.authService.getFirstWorkspaceRaw();
    if (!ws) throw new SecurityAccessError(400, 'WORKSPACE_NOT_INITIALIZED', 'CRM Studio is not initialized.');
    const stored = this.resolveStoredSecurity(ws.settingsJson as Record<string, unknown> | undefined);
    const cfg = this.getClientRegRuntimeConfig(stored);
    if (!cfg.enabled) {
      throw new SecurityAccessError(403, 'CLIENT_REGISTRATION_DISABLED', 'Client self-registration is currently disabled.');
    }

    const email = input.email.trim().toLowerCase();
    const existingPortal = await this.portalService.findContactByEmailForPortal(email);
    if (existingPortal) {
      throw new SecurityAccessError(409, 'EMAIL_ALREADY_REGISTERED', 'An account with this email already exists. Please sign in to the Client Portal.');
    }

    const existingPending = await this.findPendingRegistrationByEmail(ws.id, email);
    if (existingPending) {
      throw new SecurityAccessError(409, 'REGISTRATION_ALREADY_PENDING', 'A registration request for this email is already awaiting administrator approval.');
    }

    const fullName = `${input.firstName} ${input.lastName ?? ''}`.trim();
    const resolvedCompany = input.companyName?.trim() || fullName || email;
    const passwordHash = await hashPassword(input.password);
    const now = new Date();
    const regId = randomUUID();

    const baseRow: ClientRegistrationRow = {
      id: regId,
      workspaceId: ws.id,
      status: cfg.approvalMode === 'auto' ? 'approved' : 'pending',
      accountType: input.accountType,
      companyName: resolvedCompany,
      firstName: input.firstName.trim(),
      lastName: (input.lastName ?? '').trim(),
      email,
      phone: (input.phone ?? '').trim(),
      whatsappPhone: (input.whatsappPhone || input.phone || '').trim(),
      website: (input.website ?? '').trim(),
      taxId: (input.taxId ?? '').trim(),
      addressJson: input.address ?? {},
      notes: (input.notes ?? '').trim(),
      passwordHash,
      googleSub: input.googleSub ?? null,
      customerId: null,
      contactId: null,
      reviewedById: null,
      reviewedAt: cfg.approvalMode === 'auto' ? now : null,
      rejectionReason: null,
      ipAddress: meta?.ipAddress ?? null,
      createdAt: now,
      updatedAt: now,
    };

    if (cfg.approvalMode === 'auto') {
      const provisioned = await this.provisionCustomerAndContactFromRegistration(ws.id, baseRow, {
        portalPermissions: cfg.defaultPortalPermissions,
      });
      baseRow.customerId = provisioned.customerId;
      baseRow.contactId = provisioned.contactId;
      await this.saveRegistrationRow(baseRow);

      const { token, session } = await this.portalService.issueSessionForContact(ws.id, provisioned.contactId, provisioned.customerId, meta);
      const dto = toRegistrationDto(baseRow);

      await this.webhookDispatcher?.emit(ws.id, 'client_registration.submitted', {
        registrationId: dto.id,
        companyName: dto.companyName,
        email: dto.email,
        approvalMode: 'auto',
        status: 'approved',
      });
      await this.webhookDispatcher?.emit(ws.id, 'client_registration.approved', {
        registrationId: dto.id,
        customerId: dto.customerId,
        contactId: dto.contactId,
        companyName: dto.companyName,
        email: dto.email,
        autoApproved: true,
      });

      return {
        status: 'approved',
        registration: dto,
        message: cfg.welcomeMessage || `Welcome to ${ws.name}! Your client account is active.`,
        portalToken: token,
        portalSession: session,
      };
    }

    // Manual approval flow
    await this.saveRegistrationRow(baseRow);
    const dto = toRegistrationDto(baseRow);

    await this.webhookDispatcher?.emit(ws.id, 'client_registration.submitted', {
      registrationId: dto.id,
      companyName: dto.companyName,
      firstName: dto.firstName,
      lastName: dto.lastName,
      email: dto.email,
      approvalMode: 'manual',
      status: 'pending',
    });

    if (cfg.notifyAdminOnRegistration && this.notificationService) {
      const members = await this.authService.listMembers(ws.id).catch(() => []);
      const admins = members.filter(m => m.status === 'active' && (m.role.key === 'owner' || m.role.key === 'admin'));
      const reviewUrl = `${this.env.APP_URL.replace(/\/+$/, '')}/customers`;
      for (const admin of admins.slice(0, 5)) {
        void this.notificationService
          .sendTransactionalEmail(ws.id, {
            eventType: 'custom',
            to: admin.email,
            subject: `New Client Registration Pending Approval: ${dto.companyName}`,
            html: `<p>Hi ${escapeHtmlText(admin.name)},</p><p><strong>${escapeHtmlText(dto.firstName)} ${escapeHtmlText(dto.lastName)}</strong> (${escapeHtmlText(dto.email)}) from <strong>${escapeHtmlText(dto.companyName)}</strong> submitted a client registration request.</p><p><a href="${reviewUrl}" style="display:inline-block;padding:10px 18px;background:#4b5bd6;color:#fff;text-decoration:none;border-radius:6px;font-weight:600">Review &amp; Approve</a></p>`,
            text: `New client registration from ${dto.firstName} ${dto.lastName} (${dto.email}) — ${dto.companyName}. Review at ${reviewUrl}`,
            publicUrl: reviewUrl,
          })
          .catch(() => null);
      }
    }

    return {
      status: 'pending',
      registration: dto,
      message: 'Your profile has been submitted and is pending administrator approval. You will be notified once approved.',
    };
  }

  async listClientRegistrations(workspaceId: string, status?: string): Promise<ClientRegistrationDto[]> {
    if (this.db) {
      const rows = status
        ? await this.db
            .select()
            .from(clientRegistrations)
            .where(and(eq(clientRegistrations.workspaceId, workspaceId), eq(clientRegistrations.status, status)))
            .orderBy(desc(clientRegistrations.createdAt))
        : await this.db.select().from(clientRegistrations).where(eq(clientRegistrations.workspaceId, workspaceId)).orderBy(desc(clientRegistrations.createdAt));
      return rows.map(toRegistrationDto);
    }
    return this.memoryRegistrations
      .filter(r => r.workspaceId === workspaceId && (!status || r.status === status))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map(toRegistrationDto);
  }

  async reviewClientRegistration(
    workspaceId: string,
    registrationId: string,
    reviewerId: string,
    input: { action: 'approve' | 'reject'; rejectionReason?: string; groupId?: string | null; portalPermissions?: Record<string, boolean> },
  ): Promise<ClientRegistrationDto> {
    const existing = await this.getRegistrationRow(workspaceId, registrationId);
    if (!existing) {
      throw new SecurityAccessError(404, 'REGISTRATION_NOT_FOUND', 'Client registration request not found.');
    }
    if (existing.status !== 'pending') {
      throw new SecurityAccessError(409, 'ALREADY_REVIEWED', `This registration has already been ${existing.status}.`);
    }

    const ws = await this.authService.getWorkspaceRaw(workspaceId);
    const stored = this.resolveStoredSecurity(ws?.settingsJson as Record<string, unknown> | undefined);
    const cfg = this.getClientRegRuntimeConfig(stored);
    const now = new Date();

    if (input.action === 'reject') {
      const updated: ClientRegistrationRow = {
        ...existing,
        status: 'rejected',
        reviewedById: reviewerId,
        reviewedAt: now,
        rejectionReason: input.rejectionReason?.trim() || 'Registration declined by administrator.',
        updatedAt: now,
      };
      await this.updateRegistrationRow(updated);
      const dto = toRegistrationDto(updated);
      await this.webhookDispatcher?.emit(workspaceId, 'client_registration.rejected', {
        registrationId: dto.id,
        companyName: dto.companyName,
        email: dto.email,
        rejectionReason: dto.rejectionReason,
      });
      return dto;
    }

    // Approve: provision Customer + Contact with Portal access
    const provisioned = await this.provisionCustomerAndContactFromRegistration(workspaceId, existing, {
      groupId: input.groupId ?? null,
      portalPermissions: input.portalPermissions ?? cfg.defaultPortalPermissions,
      actorUserId: reviewerId,
    });

    const updated: ClientRegistrationRow = {
      ...existing,
      status: 'approved',
      customerId: provisioned.customerId,
      contactId: provisioned.contactId,
      reviewedById: reviewerId,
      reviewedAt: now,
      rejectionReason: null,
      updatedAt: now,
    };
    await this.updateRegistrationRow(updated);
    const dto = toRegistrationDto(updated);

    await this.webhookDispatcher?.emit(workspaceId, 'client_registration.approved', {
      registrationId: dto.id,
      customerId: dto.customerId,
      contactId: dto.contactId,
      companyName: dto.companyName,
      email: dto.email,
      reviewedById: reviewerId,
      autoApproved: false,
    });

    if (this.notificationService) {
      const portalUrl = `${this.env.APP_URL.replace(/\/+$/, '')}/portal`;
      void this.notificationService
        .sendTransactionalEmail(workspaceId, {
          eventType: 'custom',
          to: dto.email,
          subject: `Your ${ws?.name || 'CRM Studio'} Client Account is Approved`,
          html: `<p>Hi ${escapeHtmlText(dto.firstName)},</p><p>Your client account for <strong>${escapeHtmlText(dto.companyName)}</strong> has been approved! You can now sign in to the Client Portal.</p><p><a href="${portalUrl}" style="display:inline-block;padding:10px 18px;background:#4b5bd6;color:#fff;text-decoration:none;border-radius:6px;font-weight:600">Open Client Portal</a></p>`,
          text: `Hi ${dto.firstName}, your client account for ${dto.companyName} has been approved! Sign in at ${portalUrl}`,
          publicUrl: portalUrl,
        })
        .catch(() => null);
    }

    return dto;
  }

  private async provisionCustomerAndContactFromRegistration(
    workspaceId: string,
    reg: ClientRegistrationRow,
    opts: { groupId?: string | null; portalPermissions?: Record<string, boolean>; actorUserId?: string },
  ): Promise<{ customerId: string; contactId: string }> {
    const ws = await this.authService.getWorkspaceRaw(workspaceId);
    const addr = (reg.addressJson ?? {}) as Record<string, string>;
    const normalizedAddr = {
      street: addr.street || '',
      city: addr.city || '',
      state: addr.state || '',
      postalCode: addr.postalCode || '',
      country: addr.country || '',
    };

    const customer = await this.crmStore.createCustomer(workspaceId, opts.actorUserId ?? '', {
      type: reg.accountType === 'individual' ? 'individual' : 'company',
      companyName: reg.companyName,
      code: '',
      email: reg.email,
      phone: reg.phone,
      whatsappPhone: reg.whatsappPhone || reg.phone,
      website: reg.website,
      taxId: reg.taxId,
      currency: ws?.defaultCurrency || 'NGN',
      groupId: opts.groupId ?? null,
      billingAddress: normalizedAddr,
      shippingAddress: normalizedAddr,
      notes: reg.notes ? `[Self-Registered] ${reg.notes}` : '[Self-Registered Client]',
      status: 'active',
      customFields: {},
    });

    const contact = await this.crmStore.createContact(workspaceId, customer.id, {
      firstName: reg.firstName,
      lastName: reg.lastName,
      email: reg.email,
      phone: reg.phone,
      whatsappPhone: reg.whatsappPhone || reg.phone,
      title: reg.accountType === 'individual' ? 'Client' : 'Primary Contact',
      isPrimary: true,
      portalEnabled: true,
      portalPermissions: normalizePortalPermissions(opts.portalPermissions ?? DEFAULT_PORTAL_PERMS),
      emailOptIn: true,
      whatsappOptIn: true,
    });
    if (!contact) throw new Error('Failed to create contact for registered client.');

    await this.portalService.configureContactPortalAccess(workspaceId, contact.id, {
      portalEnabled: true,
      passwordHash: reg.passwordHash,
      permissions: normalizePortalPermissions(opts.portalPermissions ?? DEFAULT_PORTAL_PERMS),
    });

    await this.webhookDispatcher?.emit(workspaceId, 'customer.created', {
      customerId: customer.id,
      companyName: customer.companyName,
      email: customer.email,
      source: 'self_registration',
    });
    await this.webhookDispatcher?.emit(workspaceId, 'contact.created', {
      contactId: contact.id,
      customerId: customer.id,
      firstName: contact.firstName,
      lastName: contact.lastName,
      email: contact.email,
      source: 'self_registration',
    });

    return { customerId: customer.id, contactId: contact.id };
  }

  private async findPendingRegistrationByEmail(workspaceId: string, email: string): Promise<ClientRegistrationRow | null> {
    if (this.db) {
      const [row] = await this.db
        .select()
        .from(clientRegistrations)
        .where(and(eq(clientRegistrations.workspaceId, workspaceId), eq(clientRegistrations.email, email), eq(clientRegistrations.status, 'pending')))
        .limit(1);
      return row ?? null;
    }
    return this.memoryRegistrations.find(r => r.workspaceId === workspaceId && r.email === email && r.status === 'pending') ?? null;
  }

  private async getRegistrationRow(workspaceId: string, id: string): Promise<ClientRegistrationRow | null> {
    if (this.db) {
      const [row] = await this.db
        .select()
        .from(clientRegistrations)
        .where(and(eq(clientRegistrations.workspaceId, workspaceId), eq(clientRegistrations.id, id)))
        .limit(1);
      return row ?? null;
    }
    return this.memoryRegistrations.find(r => r.workspaceId === workspaceId && r.id === id) ?? null;
  }

  private async saveRegistrationRow(row: ClientRegistrationRow): Promise<void> {
    if (this.db) {
      await this.db.insert(clientRegistrations).values(row);
    } else {
      this.memoryRegistrations.unshift(row);
    }
  }

  private async updateRegistrationRow(row: ClientRegistrationRow): Promise<void> {
    if (this.db) {
      await this.db
        .update(clientRegistrations)
        .set({
          status: row.status,
          customerId: row.customerId,
          contactId: row.contactId,
          reviewedById: row.reviewedById,
          reviewedAt: row.reviewedAt,
          rejectionReason: row.rejectionReason,
          updatedAt: row.updatedAt,
        })
        .where(eq(clientRegistrations.id, row.id));
    } else {
      const idx = this.memoryRegistrations.findIndex(r => r.id === row.id);
      if (idx >= 0) this.memoryRegistrations[idx] = row;
    }
  }
}

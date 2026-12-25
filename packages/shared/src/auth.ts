import { z } from 'zod';
import { PERMISSIONS, type Permission, type RoleKey } from './constants.js';

export const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password is too long')
  .regex(/[A-Za-z]/, 'Password must contain at least one letter')
  .regex(/[0-9!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]/, 'Password must contain a number or symbol');

export const demoSetupSchema = z.strictObject({
  scenario: z.enum(['professional', 'insurance']),
  resetMinutes: z.int().min(5).max(1440),
});
export type DemoSetup = z.infer<typeof demoSetupSchema>;
export const demoAccountSchema = z.enum(['staff', 'operations', 'finance', 'admin']);
export type DemoAccount = z.infer<typeof demoAccountSchema>;
export const enterDemoSchema = z.strictObject({ account: demoAccountSchema.optional() });
export const switchDemoSchema = z.strictObject({ account: demoAccountSchema, workspaceId: z.uuid() });
export function demoAccounts(scenario: DemoSetup['scenario']) {
  return {
    staff: { name: 'Tomi Bello', title: scenario === 'insurance' ? 'Insurance broker' : 'Account manager' },
    operations: { name: 'Emeka Idowu', title: scenario === 'insurance' ? 'Risk surveyor' : 'Product designer' },
    finance: { name: 'Maryam Yusuf', title: 'Finance reviewer' },
    admin: { name: 'Nneka Adeyemi', title: 'Demo administrator' },
  } satisfies Record<DemoAccount, { name: string; title: string }>;
}
export const demoSettingsSchema = demoSetupSchema.extend({ revision: z.uuid() });
export const updateDemoSchema = demoSettingsSchema.pick({ revision: true, resetMinutes: true }).extend({ enabled: z.boolean() });
export type DemoSettings = z.infer<typeof demoSettingsSchema>;

export const setupWorkspaceSchema = z.object({
  demo: demoSetupSchema.optional(),
  workspaceName: z.string().trim().min(2, 'Workspace name must be at least 2 characters').max(80),
  defaultCurrency: z.string().trim().length(3).default('NGN'),
  timezone: z.string().trim().min(2).max(64).default('Africa/Lagos'),
  adminName: z.string().trim().min(2, 'Full name is required').max(80),
  adminEmail: z.string().trim().email('Valid email address is required').toLowerCase(),
  password: passwordSchema,
});

export const loginSchema = z.object({
  email: z.string().trim().email('Valid email address is required').toLowerCase(),
  password: z.string().min(1, 'Password is required'),
  rememberMe: z.boolean().optional().default(true),
  totpCode: z
    .string()
    .trim()
    .regex(/^\d{6}$/, '2FA code must be 6 digits')
    .optional(),
  turnstileToken: z.string().max(2048).optional(),
});

export const forgotPasswordSchema = z.object({
  email: z.string().trim().email('Valid email address is required').toLowerCase(),
  turnstileToken: z.string().max(2048).optional(),
});

export const resetPasswordSchema = z.object({
  token: z.string().min(16, 'Invalid reset token'),
  password: passwordSchema,
});

export const inviteMemberSchema = z.object({
  email: z.string().trim().email('Valid email address is required').toLowerCase(),
  name: z.string().trim().min(2, 'Name is required').max(80),
  title: z.string().trim().max(80).optional().default(''),
  roleId: z.string().uuid('Valid role ID is required'),
});

export const updateMemberRoleSchema = z.object({
  roleId: z.string().uuid('Valid role ID is required'),
});

export const createRoleSchema = z.object({
  name: z.string().trim().min(2, 'Role name must be at least 2 characters').max(60),
  key: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9_-]{1,40}$/, 'Role key must use lowercase letters, numbers, hyphens, or underscores')
    .optional(),
  description: z.string().trim().max(240).optional().default(''),
  permissions: z.array(z.enum(PERMISSIONS)).default([]),
  cloneFromRoleId: z.string().uuid().optional(),
});

export const updateRolePermissionsSchema = z.object({
  name: z.string().trim().min(2).max(60).optional(),
  description: z.string().trim().max(240).optional(),
  permissions: z.array(z.enum(PERMISSIONS)),
});

export const deleteRoleSchema = z.object({
  reassignRoleId: z.string().uuid().optional(),
});

export const turnstileFormsConfigSchema = z.object({
  staffLogin: z.boolean().default(true),
  staffForgotPassword: z.boolean().default(true),
  portalLogin: z.boolean().default(true),
  clientRegistration: z.boolean().default(true),
  webToLead: z.boolean().default(true),
  publicComments: z.boolean().default(false),
});

export const updateSecuritySettingsSchema = z.object({
  googleAuth: z
    .object({
      enabled: z.boolean(),
      clientId: z.string().trim().max(300).optional(),
      clientSecret: z.string().trim().max(300).optional(),
      allowStaffLogin: z.boolean().default(true),
      allowStaffSignup: z.boolean().default(false),
      defaultStaffRoleId: z.string().uuid().nullable().optional(),
      allowedStaffDomains: z.array(z.string().trim().toLowerCase().min(2).max(120)).default([]),
      allowClientPortalAuth: z.boolean().default(true),
    })
    .optional(),
  turnstile: z
    .object({
      enabled: z.boolean(),
      siteKey: z.string().trim().max(200).optional(),
      secretKey: z.string().trim().max(200).optional(),
      appearance: z.enum(['always', 'interaction-only', 'execute']).default('always'),
      allowedHostnames: z.array(z.string().trim().toLowerCase().min(1).max(200)).default([]),
      forms: turnstileFormsConfigSchema.optional(),
    })
    .optional(),
  clientRegistration: z
    .object({
      enabled: z.boolean(),
      approvalMode: z.enum(['auto', 'manual']).default('manual'),
      allowGoogleSignup: z.boolean().default(true),
      defaultCustomerType: z.enum(['company', 'individual']).default('company'),
      defaultPortalPermissions: z.record(z.string(), z.boolean()).optional(),
      welcomeMessage: z.string().max(600).default(''),
      notifyAdminOnRegistration: z.boolean().default(true),
    })
    .optional(),
});

export const clientSelfRegisterSchema = z.object({
  accountType: z.enum(['company', 'individual']).default('company'),
  companyName: z.string().trim().max(160).optional().default(''),
  firstName: z.string().trim().min(1, 'First name is required').max(80),
  lastName: z.string().trim().max(80).optional().default(''),
  email: z.string().trim().email('Valid email address is required').toLowerCase(),
  phone: z.string().trim().max(40).optional().default(''),
  whatsappPhone: z.string().trim().max(40).optional().default(''),
  website: z.string().trim().max(240).optional().default(''),
  taxId: z.string().trim().max(80).optional().default(''),
  address: z
    .object({
      street: z.string().trim().max(160).optional().default(''),
      city: z.string().trim().max(80).optional().default(''),
      state: z.string().trim().max(80).optional().default(''),
      postalCode: z.string().trim().max(32).optional().default(''),
      country: z.string().trim().max(80).optional().default(''),
    })
    .optional(),
  notes: z.string().max(2000).optional().default(''),
  password: passwordSchema,
  turnstileToken: z.string().max(2048).optional(),
});

export const reviewClientRegistrationSchema = z.object({
  action: z.enum(['approve', 'reject']),
  rejectionReason: z.string().trim().max(500).optional().default(''),
  groupId: z.string().uuid().nullable().optional(),
  portalPermissions: z.record(z.string(), z.boolean()).optional(),
});

export const DEFAULT_ROLE_PERMISSIONS: Record<RoleKey, Permission[]> = {
  owner: [...PERMISSIONS],
  admin: PERMISSIONS.filter(p => p !== 'workspace:manage'),
  member: [
    'media:read',
    'media:write',
    'media:publish',
    'reminders:personal',
    'projects:read',
    'projects:write',
    'tasks:read',
    'tasks:write',
    'customers:read',
    'leads:read',
    'leads:write',
    'tickets:read',
    'tickets:write',
    'campaigns:read',
  ],
  guest: ['projects:read', 'tasks:read'],
};

export function hasPermission(userPermissions: readonly string[], required: Permission): boolean {
  return userPermissions.includes(required);
}

export function hasAnyPermission(userPermissions: readonly string[], required: readonly Permission[]): boolean {
  return required.some(p => userPermissions.includes(p));
}

export interface RoleDto {
  id: string;
  workspaceId: string;
  key: string;
  name: string;
  description: string;
  permissions: Permission[];
  isSystem: boolean;
  memberCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface TurnstileFormsConfig {
  staffLogin: boolean;
  staffForgotPassword: boolean;
  portalLogin: boolean;
  clientRegistration: boolean;
  webToLead: boolean;
  publicComments: boolean;
}

export interface SecuritySettingsDto {
  googleAuth: {
    enabled: boolean;
    clientId: string;
    hasClientSecret: boolean;
    clientSecretMasked: string;
    allowStaffLogin: boolean;
    allowStaffSignup: boolean;
    defaultStaffRoleId: string | null;
    allowedStaffDomains: string[];
    allowClientPortalAuth: boolean;
    redirectUri: string;
  };
  turnstile: {
    enabled: boolean;
    siteKey: string;
    hasSecretKey: boolean;
    secretKeyMasked: string;
    appearance: 'always' | 'interaction-only' | 'execute';
    allowedHostnames: string[];
    forms: TurnstileFormsConfig;
  };
  clientRegistration: {
    enabled: boolean;
    approvalMode: 'auto' | 'manual';
    allowGoogleSignup: boolean;
    defaultCustomerType: 'company' | 'individual';
    defaultPortalPermissions: Record<string, boolean>;
    welcomeMessage: string;
    notifyAdminOnRegistration: boolean;
    registrationUrl: string;
  };
}

export interface PublicAuthConfigDto {
  workspace: {
    name: string;
    logoUrl: string | null;
    brandColor: string;
  } | null;
  googleAuth: {
    enabled: boolean;
    staffEnabled: boolean;
    staffSignupEnabled: boolean;
    portalEnabled: boolean;
  };
  clientRegistration: {
    enabled: boolean;
    approvalMode: 'auto' | 'manual';
    allowGoogleSignup: boolean;
    defaultCustomerType: 'company' | 'individual';
    welcomeMessage: string;
  };
  turnstile: {
    enabled: boolean;
    siteKey: string;
    appearance: 'always' | 'interaction-only' | 'execute';
    forms: TurnstileFormsConfig;
  };
}

export interface ClientRegistrationDto {
  id: string;
  workspaceId: string;
  status: 'pending' | 'approved' | 'rejected';
  accountType: 'company' | 'individual';
  companyName: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  whatsappPhone: string;
  website: string;
  taxId: string;
  address: Record<string, string>;
  notes: string;
  viaGoogle: boolean;
  customerId: string | null;
  contactId: string | null;
  reviewedById: string | null;
  reviewedAt: string | null;
  rejectionReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export function evaluatePasswordStrength(password: string): { score: 0 | 1 | 2 | 3 | 4; label: string; color: string } {
  if (!password) return { score: 0, label: '', color: 'var(--border)' };
  let score = 0;
  if (password.length >= 8) score++;
  if (password.length >= 12) score++;
  if (/[A-Z]/.test(password) && /[a-z]/.test(password)) score++;
  if (/[0-9]/.test(password) && /[^A-Za-z0-9]/.test(password)) score++;
  const clamped = Math.min(4, Math.max(1, score)) as 1 | 2 | 3 | 4;
  const labels: Record<1 | 2 | 3 | 4, { label: string; color: string }> = {
    1: { label: 'Weak', color: 'var(--red)' },
    2: { label: 'Fair', color: 'var(--amber)' },
    3: { label: 'Good', color: 'var(--blue)' },
    4: { label: 'Strong', color: 'var(--green)' },
  };
  return { score: clamped, ...labels[clamped] };
}

export const USER_THEME_MODES = ['light', 'dark', 'system'] as const;
export type UserThemeMode = (typeof USER_THEME_MODES)[number];

export const WORKSPACE_ACCENTS = ['indigo', 'blue', 'violet', 'teal', 'rose', 'graphite'] as const;
export const workspaceAccentSchema = z.strictObject({ accent: z.enum(WORKSPACE_ACCENTS) });
export type WorkspaceAccent = (typeof WORKSPACE_ACCENTS)[number];
export const USER_ACCENT_KEYS = ['workspace', ...WORKSPACE_ACCENTS] as const;
export type UserAccentKey = (typeof USER_ACCENT_KEYS)[number];

export const USER_DENSITIES = ['comfortable', 'compact'] as const;
export type UserDensity = (typeof USER_DENSITIES)[number];

export const USER_LOCALES = ['en-US', 'fr-FR'] as const;
export type UserLocale = (typeof USER_LOCALES)[number];

export const USER_DATE_FORMATS = ['MMM D, YYYY', 'YYYY-MM-DD', 'DD/MM/YYYY', 'MM/DD/YYYY'] as const;
export type UserDateFormat = (typeof USER_DATE_FORMATS)[number];

export const USER_LANDING_ROUTES = ['home', 'mytasks', 'projects', 'customers', 'leads', 'invoices', 'reports'] as const;
export type UserLandingRoute = (typeof USER_LANDING_ROUTES)[number];

export interface UserNotificationPrefsDto {
  emailMentions: boolean;
  emailTaskAssigned: boolean;
  emailInvoicePaid: boolean;
  emailReminders: boolean;
  emailTickets: boolean;
  dailyDigest: boolean;
  securityAlerts: boolean;
  inAppSounds: boolean;
}

export interface UserDashboardWidgetsPrefsDto {
  showRevenue: boolean;
  showPipeline: boolean;
  showProjects: boolean;
  showTasks: boolean;
  showHelpdesk: boolean;
  showActivity: boolean;
}

export interface UserPreferencesDto {
  locale: UserLocale;
  theme: UserThemeMode;
  accent: UserAccentKey;
  density: UserDensity;
  sidebarDensity: UserDensity;
  defaultLanding: UserLandingRoute;
  dateFormat: UserDateFormat;
  weekStartsOn: 'monday' | 'sunday';
  bio: string;
  phone: string;
  helpdeskSignatureHtml: string;
  helpdeskSignatureAutoInsert: boolean;
  notifications: UserNotificationPrefsDto;
  dashboardWidgets: UserDashboardWidgetsPrefsDto;
}

export const DEFAULT_USER_PREFERENCES: UserPreferencesDto = {
  locale: 'en-US',
  theme: 'system',
  accent: 'workspace',
  density: 'comfortable',
  sidebarDensity: 'comfortable',
  defaultLanding: 'home',
  dateFormat: 'MMM D, YYYY',
  weekStartsOn: 'monday',
  bio: '',
  phone: '',
  helpdeskSignatureHtml: '',
  helpdeskSignatureAutoInsert: true,
  notifications: {
    emailMentions: true,
    emailTaskAssigned: true,
    emailInvoicePaid: true,
    emailReminders: true,
    emailTickets: true,
    dailyDigest: false,
    securityAlerts: true,
    inAppSounds: false,
  },
  dashboardWidgets: {
    showRevenue: true,
    showPipeline: true,
    showProjects: true,
    showTasks: true,
    showHelpdesk: true,
    showActivity: true,
  },
};

export function normalizeUserPreferences(raw?: Record<string, unknown> | null): UserPreferencesDto {
  const src = raw && typeof raw === 'object' ? raw : {};
  const notifSrc = src.notifications && typeof src.notifications === 'object' ? (src.notifications as Record<string, unknown>) : {};
  const widgetsSrc = src.dashboardWidgets && typeof src.dashboardWidgets === 'object' ? (src.dashboardWidgets as Record<string, unknown>) : {};

  return {
    theme: USER_THEME_MODES.includes(src.theme as UserThemeMode) ? (src.theme as UserThemeMode) : DEFAULT_USER_PREFERENCES.theme,
    accent: USER_ACCENT_KEYS.includes(src.accent as UserAccentKey) ? (src.accent as UserAccentKey) : DEFAULT_USER_PREFERENCES.accent,
    density: USER_DENSITIES.includes(src.density as UserDensity) ? (src.density as UserDensity) : DEFAULT_USER_PREFERENCES.density,
    sidebarDensity: USER_DENSITIES.includes(src.sidebarDensity as UserDensity) ? (src.sidebarDensity as UserDensity) : DEFAULT_USER_PREFERENCES.sidebarDensity,
    defaultLanding: USER_LANDING_ROUTES.includes(src.defaultLanding as UserLandingRoute)
      ? (src.defaultLanding as UserLandingRoute)
      : DEFAULT_USER_PREFERENCES.defaultLanding,
    locale: USER_LOCALES.includes(src.locale as UserLocale) ? (src.locale as UserLocale) : DEFAULT_USER_PREFERENCES.locale,
    dateFormat: USER_DATE_FORMATS.includes(src.dateFormat as UserDateFormat) ? (src.dateFormat as UserDateFormat) : DEFAULT_USER_PREFERENCES.dateFormat,
    weekStartsOn: src.weekStartsOn === 'sunday' ? 'sunday' : 'monday',
    bio: typeof src.bio === 'string' ? src.bio.slice(0, 400) : '',
    phone: typeof src.phone === 'string' ? src.phone.slice(0, 40) : '',
    helpdeskSignatureHtml: typeof src.helpdeskSignatureHtml === 'string' ? src.helpdeskSignatureHtml.slice(0, 8000) : '',
    helpdeskSignatureAutoInsert:
      typeof src.helpdeskSignatureAutoInsert === 'boolean' ? src.helpdeskSignatureAutoInsert : DEFAULT_USER_PREFERENCES.helpdeskSignatureAutoInsert,
    notifications: {
      emailMentions: typeof notifSrc.emailMentions === 'boolean' ? notifSrc.emailMentions : DEFAULT_USER_PREFERENCES.notifications.emailMentions,
      emailTaskAssigned:
        typeof notifSrc.emailTaskAssigned === 'boolean' ? notifSrc.emailTaskAssigned : DEFAULT_USER_PREFERENCES.notifications.emailTaskAssigned,
      emailInvoicePaid: typeof notifSrc.emailInvoicePaid === 'boolean' ? notifSrc.emailInvoicePaid : DEFAULT_USER_PREFERENCES.notifications.emailInvoicePaid,
      emailReminders: typeof notifSrc.emailReminders === 'boolean' ? notifSrc.emailReminders : true,
      emailTickets: typeof notifSrc.emailTickets === 'boolean' ? notifSrc.emailTickets : DEFAULT_USER_PREFERENCES.notifications.emailTickets,
      dailyDigest: typeof notifSrc.dailyDigest === 'boolean' ? notifSrc.dailyDigest : DEFAULT_USER_PREFERENCES.notifications.dailyDigest,
      securityAlerts: typeof notifSrc.securityAlerts === 'boolean' ? notifSrc.securityAlerts : DEFAULT_USER_PREFERENCES.notifications.securityAlerts,
      inAppSounds: typeof notifSrc.inAppSounds === 'boolean' ? notifSrc.inAppSounds : DEFAULT_USER_PREFERENCES.notifications.inAppSounds,
    },
    dashboardWidgets: {
      showRevenue: typeof widgetsSrc.showRevenue === 'boolean' ? widgetsSrc.showRevenue : DEFAULT_USER_PREFERENCES.dashboardWidgets.showRevenue,
      showPipeline: typeof widgetsSrc.showPipeline === 'boolean' ? widgetsSrc.showPipeline : DEFAULT_USER_PREFERENCES.dashboardWidgets.showPipeline,
      showProjects: typeof widgetsSrc.showProjects === 'boolean' ? widgetsSrc.showProjects : DEFAULT_USER_PREFERENCES.dashboardWidgets.showProjects,
      showTasks: typeof widgetsSrc.showTasks === 'boolean' ? widgetsSrc.showTasks : DEFAULT_USER_PREFERENCES.dashboardWidgets.showTasks,
      showHelpdesk: typeof widgetsSrc.showHelpdesk === 'boolean' ? widgetsSrc.showHelpdesk : DEFAULT_USER_PREFERENCES.dashboardWidgets.showHelpdesk,
      showActivity: typeof widgetsSrc.showActivity === 'boolean' ? widgetsSrc.showActivity : DEFAULT_USER_PREFERENCES.dashboardWidgets.showActivity,
    },
  };
}

export const userPreferencesPatchSchema = z.object({
  locale: z.enum(USER_LOCALES).optional(),
  theme: z.enum(USER_THEME_MODES).optional(),
  accent: z.enum(USER_ACCENT_KEYS).optional(),
  density: z.enum(USER_DENSITIES).optional(),
  sidebarDensity: z.enum(USER_DENSITIES).optional(),
  defaultLanding: z.enum(USER_LANDING_ROUTES).optional(),
  dateFormat: z.enum(USER_DATE_FORMATS).optional(),
  weekStartsOn: z.enum(['monday', 'sunday']).optional(),
  bio: z.string().trim().max(400).optional(),
  phone: z.string().trim().max(40).optional(),
  helpdeskSignatureHtml: z.string().max(8000).optional(),
  helpdeskSignatureAutoInsert: z.boolean().optional(),
  notifications: z
    .object({
      emailMentions: z.boolean().optional(),
      emailTaskAssigned: z.boolean().optional(),
      emailInvoicePaid: z.boolean().optional(),
      emailReminders: z.boolean().optional(),
      emailTickets: z.boolean().optional(),
      dailyDigest: z.boolean().optional(),
      securityAlerts: z.boolean().optional(),
      inAppSounds: z.boolean().optional(),
    })
    .optional(),
  dashboardWidgets: z
    .object({
      showRevenue: z.boolean().optional(),
      showPipeline: z.boolean().optional(),
      showProjects: z.boolean().optional(),
      showTasks: z.boolean().optional(),
      showHelpdesk: z.boolean().optional(),
      showActivity: z.boolean().optional(),
    })
    .optional(),
});

export const updateMyProfileSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(80).optional(),
  title: z.string().trim().max(80).optional(),
  avatarColor: z
    .string()
    .trim()
    .regex(/^#[0-9a-fA-F]{6}$/, 'Avatar color must be a valid hex color')
    .optional(),
  timezone: z.string().trim().min(2).max(64).optional(),
  prefs: userPreferencesPatchSchema.optional(),
});

export const changeMyPasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: passwordSchema,
  revokeOtherSessions: z.boolean().optional().default(false),
});

export interface AuthUserSummary {
  id: string;
  workspaceId: string;
  email: string;
  name: string;
  title: string;
  avatarColor: string;
  avatarUrl?: string | null;
  timezone: string;
  status: string;
  totpEnabled: boolean;
  googleConnected?: boolean;
  prefs?: UserPreferencesDto;
  role: {
    id: string;
    key: string;
    name: string;
    permissions: string[];
  };
}

export interface AuthWorkspaceSummary {
  accent?: WorkspaceAccent;
  demo?: DemoSettings;
  brokerage?: import('./brokerage.js').BrokerageAccess;
  id: string;
  name: string;
  slug: string;
  brandColor: string;
  logoUrl?: string | null;
  defaultCurrency: string;
  timezone: string;
}

export interface AuthSessionPayload {
  demoVisitor?: { scenario: DemoSetup['scenario']; resetsAt: string; account: DemoAccount };
  signIn?: import('./sign-in.js').StaffSignIn;
  user: AuthUserSummary;
  workspace: AuthWorkspaceSummary;
}

// Device registration is scoped to the current interactive session.
export const taskPushSchema = z
  .object({
    sessionId: z.string().uuid(),
    endpoint: z.string().max(2048).url(),
  })
  .strict();

export interface TaskPushStatus {
  sessionId: string;
  publicKey: string | null;
  allowed: boolean;
  endpointHash: string | null;
  binding: string | null;
}

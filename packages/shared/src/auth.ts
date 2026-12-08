import { z } from 'zod';
import { PERMISSIONS, type Permission, type RoleKey } from './constants.js';

export const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password is too long')
  .regex(/[A-Za-z]/, 'Password must contain at least one letter')
  .regex(/[0-9!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]/, 'Password must contain a number or symbol');

export const setupWorkspaceSchema = z.object({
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
      defaultPortalPermissions: z.record(z.boolean()).optional(),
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
  portalPermissions: z.record(z.boolean()).optional(),
});

export const DEFAULT_ROLE_PERMISSIONS: Record<RoleKey, Permission[]> = {
  owner: [...PERMISSIONS],
  admin: PERMISSIONS.filter(p => p !== 'workspace:manage'),
  member: ['projects:read', 'projects:write', 'tasks:read', 'tasks:write', 'customers:read', 'leads:read', 'leads:write', 'tickets:read', 'tickets:write'],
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

export interface AuthUserSummary {
  id: string;
  workspaceId: string;
  email: string;
  name: string;
  title: string;
  avatarColor: string;
  timezone: string;
  status: string;
  totpEnabled: boolean;
  role: {
    id: string;
    key: string;
    name: string;
    permissions: string[];
  };
}

export interface AuthWorkspaceSummary {
  id: string;
  name: string;
  slug: string;
  brandColor: string;
  logoUrl?: string | null;
  defaultCurrency: string;
  timezone: string;
}

export interface AuthSessionPayload {
  user: AuthUserSummary;
  workspace: AuthWorkspaceSummary;
}

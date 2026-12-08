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
});

export const forgotPasswordSchema = z.object({
  email: z.string().trim().email('Valid email address is required').toLowerCase(),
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

export const updateRolePermissionsSchema = z.object({
  name: z.string().trim().min(2).max(60).optional(),
  description: z.string().trim().max(200).optional(),
  permissions: z.array(z.enum(PERMISSIONS)),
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
  defaultCurrency: string;
  timezone: string;
}

export interface AuthSessionPayload {
  user: AuthUserSummary;
  workspace: AuthWorkspaceSummary;
}

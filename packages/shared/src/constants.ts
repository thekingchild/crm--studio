export const APP_NAME = 'CRM Studio';
export const APP_DESCRIPTION = 'A calm, structured CRM, Project Management, and Invoicing workspace.';

export const DOCUMENT_TYPES = ['invoice', 'estimate', 'proposal', 'credit_note', 'contract', 'payment_receipt'] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

export const NUMBERING_MODES = ['serial', 'random_alnum', 'random_numeric', 'date_serial', 'custom'] as const;
export type NumberingMode = (typeof NUMBERING_MODES)[number];

export const NUMBERING_RESET_CYCLES = ['never', 'yearly', 'monthly'] as const;
export type NumberingResetCycle = (typeof NUMBERING_RESET_CYCLES)[number];

export const ROLE_KEYS = ['owner', 'admin', 'member', 'guest'] as const;
export type RoleKey = (typeof ROLE_KEYS)[number];

export const PERMISSIONS = [
  'workspace:manage',
  'members:manage',
  'projects:read',
  'projects:write',
  'tasks:read',
  'tasks:write',
  'customers:read',
  'customers:write',
  'leads:read',
  'leads:write',
  'invoices:read',
  'invoices:write',
  'invoices:send',
  'estimates:read',
  'estimates:write',
  'proposals:read',
  'proposals:write',
  'credit_notes:read',
  'credit_notes:write',
  'payments:read',
  'payments:write',
  'expenses:read',
  'expenses:write',
  'contracts:read',
  'contracts:write',
  'tickets:read',
  'tickets:write',
  'reports:read',
  'api_keys:manage',
  'migrations:run',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const CURRENCY_META: Record<string, { symbol: string; decimals: number; name: string }> = {
  NGN: { symbol: '₦', decimals: 2, name: 'Nigerian Naira' },
  USD: { symbol: '$', decimals: 2, name: 'US Dollar' },
  GBP: { symbol: '£', decimals: 2, name: 'British Pound' },
  EUR: { symbol: '€', decimals: 2, name: 'Euro' },
  GHS: { symbol: '₵', decimals: 2, name: 'Ghanaian Cedi' },
  KES: { symbol: 'KSh', decimals: 2, name: 'Kenyan Shilling' },
  ZAR: { symbol: 'R', decimals: 2, name: 'South African Rand' },
  UGX: { symbol: 'USh', decimals: 0, name: 'Ugandan Shilling' },
  XOF: { symbol: 'CFA', decimals: 0, name: 'West African CFA Franc' },
  CAD: { symbol: 'CA$', decimals: 2, name: 'Canadian Dollar' },
};

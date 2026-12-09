export const APP_NAME = 'CRM Studio';
export const APP_VERSION = '1.1.1';
export const APP_DESCRIPTION = 'A calm, structured CRM, Project Management, and Invoicing workspace.';

export const DOCUMENT_TYPES = ['invoice', 'estimate', 'proposal', 'credit_note', 'contract', 'payment_receipt', 'ticket'] as const;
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
  'roles:manage',
  'security:manage',
  'backups:manage',
  'projects:read',
  'projects:write',
  'projects:delete',
  'tasks:read',
  'tasks:write',
  'tasks:delete',
  'customers:read',
  'customers:write',
  'customers:delete',
  'customers:export',
  'customers:impersonate',
  'client_registrations:manage',
  'leads:read',
  'leads:write',
  'leads:delete',
  'invoices:read',
  'invoices:write',
  'invoices:send',
  'invoices:delete',
  'estimates:read',
  'estimates:write',
  'estimates:send',
  'estimates:delete',
  'proposals:read',
  'proposals:write',
  'proposals:send',
  'proposals:delete',
  'credit_notes:read',
  'credit_notes:write',
  'credit_notes:apply',
  'credit_notes:delete',
  'payments:read',
  'payments:write',
  'payments:approve',
  'payments:refund',
  'expenses:read',
  'expenses:write',
  'expenses:delete',
  'contracts:read',
  'contracts:write',
  'contracts:send',
  'contracts:delete',
  'tickets:read',
  'tickets:write',
  'tickets:delete',
  'reports:read',
  'api_keys:manage',
  'webhooks:manage',
  'migrations:run',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export interface PermissionCatalogEntry {
  key: Permission;
  group: string;
  label: string;
  description: string;
  risk?: 'normal' | 'elevated';
}

export const PERMISSION_CATALOG: PermissionCatalogEntry[] = [
  // Workspace & Administration
  { key: 'workspace:manage', group: 'Workspace & Administration', label: 'Manage Workspace Settings', description: 'Edit branding, currency, numbering, PDF templates, and core settings', risk: 'elevated' },
  { key: 'members:manage', group: 'Workspace & Administration', label: 'Manage Team Members', description: 'Invite members, change roles, and manage teams', risk: 'elevated' },
  { key: 'roles:manage', group: 'Workspace & Administration', label: 'Manage Custom Roles & Permissions', description: 'Create, edit, and delete custom roles and granular permission matrices', risk: 'elevated' },
  { key: 'security:manage', group: 'Workspace & Administration', label: 'Manage Security & Auth Providers', description: 'Configure Google OAuth, Cloudflare Turnstile, and client self-registration', risk: 'elevated' },
  { key: 'backups:manage', group: 'Workspace & Administration', label: 'Manage Backups & Restore', description: 'Create full backups, configure retention schedules, and restore archives', risk: 'elevated' },
  // Projects & Tasks
  { key: 'projects:read', group: 'Projects & Tasks', label: 'View Projects', description: 'Access project boards, lists, files, and timelines' },
  { key: 'projects:write', group: 'Projects & Tasks', label: 'Create & Edit Projects', description: 'Create, update, archive projects and manage portal visibility' },
  { key: 'projects:delete', group: 'Projects & Tasks', label: 'Delete Projects', description: 'Permanently remove projects', risk: 'elevated' },
  { key: 'tasks:read', group: 'Projects & Tasks', label: 'View Tasks', description: 'Read tasks, subtasks, and comments' },
  { key: 'tasks:write', group: 'Projects & Tasks', label: 'Create & Edit Tasks', description: 'Create, move, assign, and complete tasks' },
  { key: 'tasks:delete', group: 'Projects & Tasks', label: 'Delete Tasks', description: 'Permanently delete tasks' },
  // CRM & Clients
  { key: 'customers:read', group: 'CRM & Clients', label: 'View Customers & Contacts', description: 'Browse customer directory and 360 profiles' },
  { key: 'customers:write', group: 'CRM & Clients', label: 'Create & Edit Customers', description: 'Add/edit customers, contacts, portal access, and vault items' },
  { key: 'customers:delete', group: 'CRM & Clients', label: 'Delete Customers', description: 'Remove customer records', risk: 'elevated' },
  { key: 'customers:export', group: 'CRM & Clients', label: 'Export CRM Data', description: 'Export customers and CRM records to CSV' },
  { key: 'customers:impersonate', group: 'CRM & Clients', label: 'Impersonate Customer Portal', description: 'Temporarily sign in as a customer portal contact for support and verification (audited)', risk: 'elevated' },
  { key: 'client_registrations:manage', group: 'CRM & Clients', label: 'Review Client Registrations', description: 'Approve or reject self-registered client applications' },
  { key: 'leads:read', group: 'CRM & Clients', label: 'View Leads Pipeline', description: 'View leads, pipelines, and web-to-lead forms' },
  { key: 'leads:write', group: 'CRM & Clients', label: 'Manage & Convert Leads', description: 'Create, edit, move, and convert leads to customers' },
  { key: 'leads:delete', group: 'CRM & Clients', label: 'Delete Leads', description: 'Remove lead records' },
  // Billing & Invoicing
  { key: 'invoices:read', group: 'Billing & Invoicing', label: 'View Invoices', description: 'View invoices, recurring schedules, and catalog items' },
  { key: 'invoices:write', group: 'Billing & Invoicing', label: 'Create & Edit Invoices', description: 'Draft, edit, and manage recurring invoices' },
  { key: 'invoices:send', group: 'Billing & Invoicing', label: 'Send Invoices', description: 'Dispatch invoices to clients via email/WhatsApp' },
  { key: 'invoices:delete', group: 'Billing & Invoicing', label: 'Void / Delete Invoices', description: 'Void or permanently remove invoices', risk: 'elevated' },
  { key: 'estimates:read', group: 'Billing & Invoicing', label: 'View Estimates', description: 'View estimates and client responses' },
  { key: 'estimates:write', group: 'Billing & Invoicing', label: 'Create & Edit Estimates', description: 'Create, edit, and convert estimates to invoices' },
  { key: 'estimates:send', group: 'Billing & Invoicing', label: 'Send Estimates', description: 'Dispatch estimates to clients' },
  { key: 'estimates:delete', group: 'Billing & Invoicing', label: 'Delete Estimates', description: 'Remove estimates' },
  { key: 'credit_notes:read', group: 'Billing & Invoicing', label: 'View Credit Notes', description: 'View credit notes and remaining balances' },
  { key: 'credit_notes:write', group: 'Billing & Invoicing', label: 'Create & Edit Credit Notes', description: 'Issue new credit notes' },
  { key: 'credit_notes:apply', group: 'Billing & Invoicing', label: 'Apply Credit Notes', description: 'Apply credit balances against open invoices' },
  { key: 'credit_notes:delete', group: 'Billing & Invoicing', label: 'Delete Credit Notes', description: 'Remove draft credit notes' },
  // Payments & Expenses
  { key: 'payments:read', group: 'Payments & Expenses', label: 'View Payments & Receipts', description: 'View payment ledger and download receipts' },
  { key: 'payments:write', group: 'Payments & Expenses', label: 'Record Payments', description: 'Record manual payments and manage offline bank accounts' },
  { key: 'payments:approve', group: 'Payments & Expenses', label: 'Approve / Reject Offline Proofs', description: 'Verify or reject client-submitted offline transfer proofs', risk: 'elevated' },
  { key: 'payments:refund', group: 'Payments & Expenses', label: 'Issue Payment Refunds', description: 'Process full or partial refunds', risk: 'elevated' },
  { key: 'expenses:read', group: 'Payments & Expenses', label: 'View Expenses', description: 'Browse project and workspace expenses' },
  { key: 'expenses:write', group: 'Payments & Expenses', label: 'Create & Edit Expenses', description: 'Log billable and non-billable expenses' },
  { key: 'expenses:delete', group: 'Payments & Expenses', label: 'Delete Expenses', description: 'Remove expense records' },
  // Proposals & Contracts
  { key: 'proposals:read', group: 'Proposals & Contracts', label: 'View Proposals', description: 'Access block-based proposals and templates' },
  { key: 'proposals:write', group: 'Proposals & Contracts', label: 'Create & Edit Proposals', description: 'Build and customize proposals' },
  { key: 'proposals:send', group: 'Proposals & Contracts', label: 'Send Proposals', description: 'Send interactive proposals to clients' },
  { key: 'proposals:delete', group: 'Proposals & Contracts', label: 'Delete Proposals', description: 'Remove proposals' },
  { key: 'contracts:read', group: 'Proposals & Contracts', label: 'View Contracts', description: 'Read contracts and e-signature certificates' },
  { key: 'contracts:write', group: 'Proposals & Contracts', label: 'Create, Edit & Countersign Contracts', description: 'Draft contracts and countersign agreements' },
  { key: 'contracts:send', group: 'Proposals & Contracts', label: 'Send Contracts', description: 'Send contracts for electronic signature' },
  { key: 'contracts:delete', group: 'Proposals & Contracts', label: 'Delete Contracts', description: 'Remove draft contracts' },
  // Helpdesk & Reports
  { key: 'tickets:read', group: 'Helpdesk & Reports', label: 'View Support Tickets & KB', description: 'Access helpdesk tickets and knowledge base' },
  { key: 'tickets:write', group: 'Helpdesk & Reports', label: 'Reply & Manage Tickets', description: 'Respond to tickets, manage SLA, and publish KB articles' },
  { key: 'tickets:delete', group: 'Helpdesk & Reports', label: 'Delete Tickets & KB Articles', description: 'Remove tickets or knowledge base entries' },
  { key: 'reports:read', group: 'Helpdesk & Reports', label: 'View Analytics & Reports', description: 'Access financial, aging, and profitability reports' },
  // Developer & Migrations
  { key: 'api_keys:manage', group: 'Developer & Migrations', label: 'Manage API Keys & MCP', description: 'Generate and revoke scoped API keys and view audit logs', risk: 'elevated' },
  { key: 'webhooks:manage', group: 'Developer & Migrations', label: 'Manage Outgoing Webhooks', description: 'Register webhook endpoints, trigger pings, and retry deliveries', risk: 'elevated' },
  { key: 'migrations:run', group: 'Developer & Migrations', label: 'Run PerfexCRM Migrations', description: 'Analyze and execute PerfexCRM data imports', risk: 'elevated' },
];

export const CUSTOM_ROLE_PRESETS: Array<{ name: string; description: string; permissions: Permission[] }> = [
  {
    name: 'Accountant / Billing Manager',
    description: 'Full access to invoices, estimates, credit notes, payments, expenses, and financial reports.',
    permissions: [
      'customers:read',
      'invoices:read',
      'invoices:write',
      'invoices:send',
      'estimates:read',
      'estimates:write',
      'estimates:send',
      'credit_notes:read',
      'credit_notes:write',
      'credit_notes:apply',
      'payments:read',
      'payments:write',
      'payments:approve',
      'payments:refund',
      'expenses:read',
      'expenses:write',
      'reports:read',
    ],
  },
  {
    name: 'Sales Executive',
    description: 'Manage leads, customers, proposals, estimates, and contracts without system admin access.',
    permissions: [
      'customers:read',
      'customers:write',
      'client_registrations:manage',
      'leads:read',
      'leads:write',
      'proposals:read',
      'proposals:write',
      'proposals:send',
      'estimates:read',
      'estimates:write',
      'estimates:send',
      'contracts:read',
      'contracts:write',
      'contracts:send',
      'projects:read',
      'tasks:read',
      'tasks:write',
    ],
  },
  {
    name: 'Project Manager',
    description: 'Lead projects, tasks, timelines, expenses, and client communications.',
    permissions: [
      'projects:read',
      'projects:write',
      'tasks:read',
      'tasks:write',
      'tasks:delete',
      'customers:read',
      'expenses:read',
      'expenses:write',
      'tickets:read',
      'tickets:write',
      'reports:read',
    ],
  },
  {
    name: 'Support Specialist',
    description: 'Handle helpdesk tickets, knowledge base, and client onboarding reviews.',
    permissions: ['customers:read', 'client_registrations:manage', 'projects:read', 'tasks:read', 'tickets:read', 'tickets:write'],
  },
  {
    name: 'Read-Only Auditor',
    description: 'View-only access across CRM, billing, payments, projects, and reports.',
    permissions: [
      'projects:read',
      'tasks:read',
      'customers:read',
      'leads:read',
      'invoices:read',
      'estimates:read',
      'proposals:read',
      'credit_notes:read',
      'payments:read',
      'expenses:read',
      'contracts:read',
      'tickets:read',
      'reports:read',
    ],
  },
];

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

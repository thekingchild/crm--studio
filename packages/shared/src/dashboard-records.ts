import type { Permission } from './constants.js';
import { dashboardActionPermissions, type DashboardSectionKey } from './dashboard.js';

function source(title: string, section: DashboardSectionKey, route: string, permission: Permission, period = false) {
  return { title, section, route, permissions: [permission], period, alert: false };
}
function alert(title: string, section: DashboardSectionKey, route: keyof typeof dashboardActionPermissions) {
  return { title, section, route, permissions: dashboardActionPermissions[route], period: false, alert: true };
}

// URLs contain only selection criteria. Every visit resolves membership with the current user's grants.
export const dashboardSources = {
  collections: source('Net collections', 'finance', 'payments', 'payments:read', true),
  expenses: source('Expenses', 'finance', 'expenses', 'expenses:read', true),
  invoiced: source('Invoiced', 'finance', 'invoices', 'invoices:read', true),
  invoices: source('Invoice status', 'finance', 'invoices', 'invoices:read', true),
  receivables: source('Outstanding receivables', 'finance', 'invoices', 'invoices:read'),
  pipeline: source('Pipeline value', 'crm', 'leads', 'leads:read', true),
  coldLeads: source('Cold leads', 'crm', 'leads', 'leads:read'),
  inactiveCustomers: source('Customers to contact', 'crm', 'customers', 'customers:read'),
  closures: source('Expected closures', 'crm', 'leads', 'leads:read'),
  conversion: source('Closed opportunities', 'crm', 'leads', 'leads:read', true),
  customers: source('Active customers', 'crm', 'customers', 'customers:read'),
  deliveries: source('Delivered projects', 'projects', 'projects', 'projects:read', true),
  myWins: source('My won opportunities', 'crm', 'leads', 'leads:read', true),
  projects: source('Active projects', 'projects', 'projects', 'projects:read'),
  tasks: source('Open tasks', 'projects', 'tasks', 'tasks:read'),
  distribution: source('Task distribution', 'projects', 'tasks', 'tasks:read', true),
  tickets: source('Open tickets', 'helpdesk', 'helpdesk', 'tickets:read'),
  proposals: source('Open proposals', 'engagement', 'proposals', 'proposals:read', true),
  contracts: source('Contracts awaiting signature', 'engagement', 'contracts', 'contracts:read', true),
  estimates: source('Open estimates', 'engagement', 'estimates', 'estimates:read', true),
  campaigns: source('Emails sent', 'campaigns', 'campaigns', 'campaigns:read', true),
  'finance-overdue-invoices': alert('Overdue invoices', 'finance', 'invoices'),
  'finance-pending-proofs': alert('Pending payment proofs', 'finance', 'payments'),
  'crm-overdue-followups': alert('Overdue lead follow-ups', 'crm', 'leads'),
  'crm-followups': alert('Lead follow-ups', 'crm', 'leads'),
  'crm-pending-client-regs': alert('Pending client registrations', 'crm', 'settings'),
  'pm-overdue-tasks': alert('Overdue tasks', 'projects', 'tasks'),
  'engagement-expiring-contracts': alert('Expiring contracts', 'engagement', 'contracts'),
  'helpdesk-breached': alert('Overdue support tickets', 'helpdesk', 'helpdesk'),
  'helpdesk-urgent': alert('Urgent support tickets', 'helpdesk', 'helpdesk'),
};

export type DashboardSource = keyof typeof dashboardSources;
export interface DashboardRecord {
  id: string;
  label: string;
  date?: string;
  status?: string;
  amount?: { currency: string; amountMinor: number; baseMinor?: number };
  count?: number;
}
export interface DashboardRecords {
  rows: DashboardRecord[];
  stageName?: string;
  customerName?: string;
  base?: string;
  missingRates: string[];
}

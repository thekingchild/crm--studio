import type { Permission } from './constants.js';
import type { ReportDateRange, ReportType } from './operations.js';

export const REPORT_SOURCE_PERMISSIONS = {
  invoice: 'invoices:read',
  payment: 'payments:read',
  recurring: 'invoices:read',
  expense: 'expenses:read',
  time: 'projects:read',
  lead: 'leads:read',
  proposal: 'proposals:read',
  estimate: 'estimates:read',
} as const satisfies Record<string, Permission>;

export type ReportSourceKind = keyof typeof REPORT_SOURCE_PERMISSIONS;
export type ReportLedgerUnit = 'money' | 'count' | 'minutes' | 'percent' | 'days';
type Metric = { sources: readonly ReportSourceKind[]; unit: ReportLedgerUnit };

export const REPORT_LEDGER_METRICS: Record<ReportType, Readonly<Record<string, Metric>>> = {
  revenue_mrr: {
    invoiced: { sources: ['invoice'], unit: 'money' },
    collected: { sources: ['payment'], unit: 'money' },
    refunds: { sources: ['payment'], unit: 'money' },
    mrr: { sources: ['recurring'], unit: 'money' },
    arr: { sources: ['recurring'], unit: 'money' },
  },
  ar_aging: {
    balance: { sources: ['invoice'], unit: 'money' },
  },
  collections: {
    invoices: { sources: ['invoice', 'payment'], unit: 'count' },
    settled: { sources: ['invoice', 'payment'], unit: 'count' },
    invoiced: { sources: ['invoice', 'payment'], unit: 'money' },
    collected: { sources: ['invoice', 'payment'], unit: 'money' },
    outstanding: { sources: ['invoice', 'payment'], unit: 'money' },
    average_days: { sources: ['invoice', 'payment'], unit: 'days' },
    excluded: { sources: ['invoice', 'payment'], unit: 'count' },
  },
  tax_summary: {
    taxable: { sources: ['invoice'], unit: 'money' },
    vat: { sources: ['invoice'], unit: 'money' },
    withholding: { sources: ['invoice', 'payment'], unit: 'money' },
    liability: { sources: ['invoice'], unit: 'money' },
    rate: { sources: ['invoice', 'payment'], unit: 'money' },
    rate_base: { sources: ['invoice', 'payment'], unit: 'money' },
  },
  income_expenses: {
    income: { sources: ['payment'], unit: 'money' },
    expenses: { sources: ['expense'], unit: 'money' },
    billable_expenses: { sources: ['expense'], unit: 'money' },
    profit: { sources: ['payment', 'expense'], unit: 'money' },
    margin: { sources: ['payment', 'expense'], unit: 'percent' },
  },
  project_profitability: {
    invoiced: { sources: ['invoice'], unit: 'money' },
    collected: { sources: ['payment'], unit: 'money' },
    expenses: { sources: ['expense'], unit: 'money' },
    hours: { sources: ['time'], unit: 'minutes' },
    billable_hours: { sources: ['time'], unit: 'minutes' },
    labor: { sources: ['time'], unit: 'money' },
    profit: { sources: ['invoice', 'payment', 'expense'], unit: 'money' },
    margin: { sources: ['invoice', 'payment', 'expense'], unit: 'percent' },
  },
  timesheet_utilization: {
    hours: { sources: ['time'], unit: 'minutes' },
    billable_hours: { sources: ['time'], unit: 'minutes' },
    non_billable_hours: { sources: ['time'], unit: 'minutes' },
    unbilled_hours: { sources: ['time'], unit: 'minutes' },
    utilization: { sources: ['time'], unit: 'percent' },
    billable_value: { sources: ['time'], unit: 'money' },
  },
  sales_pipeline: {
    leads: { sources: ['lead'], unit: 'count' },
    pipeline: { sources: ['lead'], unit: 'money' },
    weighted: { sources: ['lead'], unit: 'money' },
    conversion: { sources: ['lead'], unit: 'percent' },
    proposals: { sources: ['proposal'], unit: 'count' },
    estimates: { sources: ['estimate'], unit: 'count' },
  },
};

export interface ReportLedgerRow {
  kind: ReportSourceKind;
  id: string;
  label: string;
  date: string;
  context?: string;
  status?: string;
  invoiceId?: string;
  projectId?: string;
  originalMinor?: number;
  originalCurrency?: string;
  refundedMinor?: number;
  contribution: number;
}

export interface ReportLedgerDto {
  currency: string;
  unit: ReportLedgerUnit;
  rowUnit: ReportLedgerUnit;
  range?: ReportDateRange;
  asOfDate?: string;
  total: number | null;
  rowCount: number;
  page: number;
  pageSize: number;
  rows: ReportLedgerRow[];
}

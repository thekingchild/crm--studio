import { z } from 'zod';

export const ACCOUNT_CLASSES = ['asset', 'liability', 'equity', 'income', 'expense'] as const;
export const accountingCurrencySchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/);
const accountNumberSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,31}$/)
  .toUpperCase();
const moneyMinorSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const accountingAccountSchema = z.object({
  number: accountNumberSchema,
  name: z.string().trim().min(1).max(140),
  accountClass: z.enum(ACCOUNT_CLASSES),
  parentId: z.string().uuid().nullable().default(null),
  isGroup: z.boolean().default(false),
  currency: accountingCurrencySchema.nullable().default(null),
  archived: z.boolean().default(false),
});

export const accountingJournalSchema = z.object({
  postingDate: z.iso.date(),
  memo: z.string().trim().max(500).default(''),
  requestId: z.string().uuid(),
  lines: z
    .array(
      z.object({
        accountId: z.string().uuid(),
        debitMinor: moneyMinorSchema.default(0),
        creditMinor: moneyMinorSchema.default(0),
        transactionCurrency: accountingCurrencySchema.optional(),
        transactionMinor: moneyMinorSchema.optional(),
      }),
    )
    .min(2)
    .max(200),
});

export const accountingLedgerFilterSchema = z.object({
  from: z.iso.date(),
  to: z.iso.date(),
  accountId: z.string().uuid().optional(),
  voucher: z.string().trim().max(140).optional(),
  sourceType: z.string().trim().max(48).optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1),
});

export type AccountingAccountInput = z.output<typeof accountingAccountSchema>;
export type AccountingJournalInput = z.output<typeof accountingJournalSchema>;
export type AccountingLedgerFilter = z.output<typeof accountingLedgerFilterSchema>;

export interface AccountingAccountDto extends AccountingAccountInput {
  channelRole?: import('./payment-mapping.js').ChannelRole;
  id: string;
  systemKey: string | null;
  balanceMinor: number;
  currencyBalanceMinor: number | null;
}
export interface AccountingLineDto {
  channelRole?: import('./payment-mapping.js').ChannelRole;
  settlementBankId?: string;
  revaluation?: { currency: string; rateMicros: number; nativeMinor: number; carryingMinor: number };
  accountId: string;
  debitMinor: number;
  creditMinor: number;
  transactionCurrency?: string;
  transactionMinor?: number;
}
export interface AccountingJournalDto {
  id: string;
  requestId: string;
  postingDate: string;
  memo: string;
  status: 'draft' | 'posted';
  currency: string;
  voucher: string;
  sourceType: string;
  sourceId: string | null;
  reversalOfId: string | null;
  createdById: string | null;
  postedById: string | null;
  createdAt: string;
  postedAt: string | null;
  lines: AccountingLineDto[];
}
export interface AccountingLedgerRow {
  id: string;
  journalId: string;
  postingDate: string;
  accountId: string;
  accountNumber: string;
  accountName: string;
  debitMinor: number;
  creditMinor: number;
  balanceMinor: number;
  transactionCurrency?: string;
  transactionMinor?: number;
  voucher: string;
  sourceType: string;
  sourceId: string | null;
  memo: string;
  offsetAccounts: string[];
}
export interface AccountingLedgerDto {
  currency: string;
  openingMinor: number;
  debitMinor: number;
  creditMinor: number;
  closingMinor: number;
  filteredDebitMinor: number;
  filteredCreditMinor: number;
  totalRows: number;
  page: number;
  pageSize: number;
  rows: AccountingLedgerRow[];
}

export const ACCOUNTING_REPORT_TYPES = [
  'trial_balance',
  'profit_loss',
  'balance_sheet',
  'cash_flow',
  'tax_summary',
  'receivables_aging',
  'payables_aging',
] as const;
export type AccountingReportType = (typeof ACCOUNTING_REPORT_TYPES)[number];

export interface AccountingReportDto {
  type: AccountingReportType;
  currency: string;
  from: string;
  to: string;
  rows: Array<{
    section: string;
    accountId: string | null;
    label: string;
    amountMinor: number;
    currency?: string;
    debitMinor?: number;
    creditMinor?: number;
  }>;
}

export const financialYearSchema = z.strictObject({
  name: z.string().trim().min(1).max(60),
  from: z.iso.date().refine(d => d >= '1900-01-01' && d < '9999-01-01' && d.endsWith('-01'), 'Select the first day of a month.'),
});
export type FinancialYear = z.infer<typeof financialYearSchema> & { to: string };
export function financialYearEnd(from: string) {
  const date = new Date(from + 'T00:00:00Z');
  date.setUTCFullYear(date.getUTCFullYear() + 1);
  date.setUTCDate(0);
  return date.toISOString().slice(0, 10);
}
export function financialYears(settings: Record<string, unknown>) {
  return financialYearSchema
    .extend({ to: z.iso.date() })
    .array()
    .parse(settings.financialYears ?? []);
}

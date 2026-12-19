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

export const JOURNAL_TYPES = {
  journal: 'Journal entry',
  bank: 'Bank entry',
  cash: 'Cash entry',
  contra: 'Contra entry',
  debit_note: 'Debit note',
  credit_note: 'Credit note',
  write_off: 'Write-off entry',
  opening: 'Opening entry',
  deferred_revenue: 'Deferred revenue',
  deferred_expense: 'Deferred expense',
} as const;
export type JournalType = keyof typeof JOURNAL_TYPES;
export type JournalPartyType = 'customer' | 'supplier';
export interface JournalParty {
  id: string;
  name: string;
}
export function journalPartyType(key?: string | null): JournalPartyType | undefined {
  if (key === 'receivable' || key === 'customerCredit') return 'customer';
  if (key === 'payable') return 'supplier';
}

export const accountingJournalSchema = z.object({
  entryType: z.enum(Object.keys(JOURNAL_TYPES) as JournalType[]).optional(),
  referenceNumber: z.string().trim().min(1).max(120).optional(),
  referenceDate: z.iso.date().optional(),
  clearanceDate: z.iso.date().optional(),
  postingDate: z.iso.date(),
  memo: z.string().trim().max(500).default(''),
  requestId: z.string().uuid(),
  lines: z
    .array(
      z.object({
        accountId: z.string().uuid(),
        partyType: z.enum(['customer', 'supplier']).optional(),
        partyId: z.string().uuid().optional(),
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
interface JournalPartyLink {
  partyType?: JournalPartyType;
  partyId?: string;
  partyName?: string;
}
export interface AccountingLineDto extends JournalPartyLink {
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
  entryType?: JournalType | null;
  referenceNumber?: string | null;
  referenceDate?: string | null;
  clearanceDate?: string | null;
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
export interface AccountingLedgerRow extends JournalPartyLink {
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

// Shared by the editor and the posting service. Account identity comes from the chart, never the submitted row.
export function journalTypeIssue(
  type: JournalType,
  rows: Array<Pick<AccountingAccountDto, 'id' | 'systemKey' | 'channelRole' | 'accountClass'> & Pick<AccountingLineDto, 'debitMinor' | 'creditMinor'>>,
) {
  const bank = (r: (typeof rows)[number]) => r.systemKey === 'bank' || r.channelRole === 'bank';
  const cash = (r: (typeof rows)[number]) => r.systemKey === 'cash';
  const has = (key: string, side: 'debitMinor' | 'creditMinor') => rows.some(r => r.systemKey === key && r[side] > 0);
  const group = (key: string, side: 'debitMinor' | 'creditMinor') => rows.some(r => r.accountClass === key && r[side] > 0);
  switch (type) {
    case 'bank':
      if (!rows.some(bank)) return 'Include a bank account from Payment mapping.';
      break;
    case 'cash':
      if (!rows.some(cash)) return 'Include the Cash account.';
      break;
    case 'contra':
      if (!rows.every(r => bank(r) || cash(r)) || new Set(rows.map(r => r.id)).size < 2)
        return 'Use only cash and bank accounts for a transfer between two different accounts.';
      break;
    case 'opening':
      if (rows.some(r => r.accountClass === 'income' || r.accountClass === 'expense')) return 'Opening entries use only assets, liabilities and equity.';
      break;
    case 'debit_note':
      if (!has('receivable', 'debitMinor') && !has('payable', 'debitMinor')) return 'Debit a customer receivable or supplier payable.';
      break;
    case 'credit_note':
      if (!has('receivable', 'creditMinor') && !has('payable', 'creditMinor') && !has('customerCredit', 'creditMinor'))
        return 'Credit a customer or supplier account.';
      break;
    case 'write_off':
      if (!(has('receivable', 'creditMinor') && group('expense', 'debitMinor')) && !(has('payable', 'debitMinor') && group('income', 'creditMinor')))
        return 'Offset a receivable against expense or a payable against income.';
      break;
    case 'deferred_revenue':
      if (!group('liability', 'debitMinor') || !group('income', 'creditMinor')) return 'Debit deferred revenue and credit income.';
      break;
    case 'deferred_expense':
      if (!group('expense', 'debitMinor') || !group('asset', 'creditMinor')) return 'Debit expense and credit a prepaid asset.';
      break;
  }
}

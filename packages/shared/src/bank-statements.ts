import { z } from 'zod';
import { accountingCurrencySchema } from './accounting.js';
import { getCurrencyDecimals } from './money.js';

export const statementByteLimit = 512 * 1024;
export const statementRowLimit = 2000;
const column = z.string().trim().min(1).max(100);
const date = z.iso.date().refine(value => !value.startsWith('0000'));
export const workbookByteLimit = 1024 * 1024;
const csvMapping = z.object({
  delimiter: z.enum([',', ';', '\t']),
  dateFormat: z.enum(['YYYY-MM-DD', 'DD/MM/YYYY', 'MM/DD/YYYY']),
  columns: z
    .object({ date: column, reference: column, debit: column, credit: column, currency: column })
    .refine(value => new Set(Object.values(value).map(name => name.toLowerCase())).size === 5, 'Map five distinct CSV columns.'),
});
const workbookMapping = z.object({ format: z.literal('xlsx'), sheet: z.enum(['wallet', 'savings']), dateBasis: z.enum(['value', 'transaction']) });
export const mappingSchema = z.discriminatedUnion('format', [csvMapping.extend({ format: z.literal('csv') }), workbookMapping]);
export type StatementMapping = z.output<typeof mappingSchema>;
export const statementPresetSchema = z.object({ name: z.string().trim().min(1).max(64), mapping: mappingSchema });
export type StatementPreset = z.output<typeof statementPresetSchema> & { id: string };
const account = { accountId: z.uuid(), currency: accountingCurrencySchema };
const csvImport = csvMapping
  .extend({
    ...account,
    format: z.literal('csv').optional(),
    from: date,
    to: date,
    opening: z.string().trim().min(1).max(32),
    closing: z.string().trim().min(1).max(32),
    csv: z.string().min(1).max(statementByteLimit),
  })
  .refine(value => value.from <= value.to, 'The statement end date must follow or equal its start date.');
const workbookImport = workbookMapping.extend({
  ...account,
  currency: z.literal('NGN'),
  xlsx: z
    .string()
    .min(1)
    .max(Math.ceil(workbookByteLimit / 3) * 4)
    .base64(),
});
const fingerprint = z.string().regex(/^[0-9a-f]{64}$/);
export const statementImportSchema = z.discriminatedUnion('format', [csvImport, workbookImport]);
export const statementCommitSchema = z.discriminatedUnion('format', [csvImport.safeExtend({ fingerprint }), workbookImport.extend({ fingerprint })]);
export type StatementImport = z.output<typeof statementImportSchema>;
export type CsvImport = z.output<typeof csvImport>;
export type WorkbookImport = z.output<typeof workbookImport>;

// Statements and reviewer allocations must be representable exactly. Never round input.
export function statementMinor(raw: string, currency: string): number | null {
  const match = /^(-?)(\d{1,16})(?:\.(\d+))?$/.exec(raw);
  const decimals = getCurrencyDecimals(currency);
  if (!match || (match[3]?.length ?? 0) > decimals) return null;
  const amount = Number(match[1]! + match[2]! + (match[3] ?? '').padEnd(decimals, '0'));
  return Number.isSafeInteger(amount) ? amount : null;
}

export interface StatementLine {
  id: string;
  row: number;
  date: string;
  reference: string;
  amountMinor: number;
}
export interface StatementPreview {
  from: string;
  to: string;
  issues: { row: number; reason: string }[];
  overlap?: { id: string; from: string; to: string; repeat: boolean };
  fingerprint: string;
  sourceHash: string;
  lines: StatementLine[];
  rejected: { row: number; reason: string; cells: string[] }[];
  openingMinor: number;
  closingMinor: number;
  calculatedMinor: number;
  error: string | null;
}
export interface StatementSummary {
  source: 'csv' | 'wallet-value' | 'wallet-transaction' | 'savings-value' | 'savings-transaction';
  id: string;
  accountId: string;
  currency: string;
  from: string;
  to: string;
  openingMinor: number;
  closingMinor: number;
  importedBy: string;
  importedAt: string;
  fingerprint: string;
  sourceHash: string;
  status: 'open' | 'signed' | 'void';
  version: number;
}

const reason = z.string().trim().min(1, 'Give a reason for this decision.').max(500);
const lineId = z.string().regex(/^[a-f0-9]{64}$/);
export const statementReviewSchema = z.object({
  version: z.number().int().positive(),
  action: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('match'), lineId, ledgerId: z.string().max(50), amountMinor: z.number().int().positive() }),
    z.object({ kind: z.literal('undo'), matchId: z.uuid(), reason }),
    z.object({ kind: z.literal('flag'), lineId, reason }),
    z.object({ kind: z.literal('resolve'), lineId, reason }),
    z.object({ kind: z.literal('sign') }),
    z.object({ kind: z.literal('reopen'), reason }),
    z.object({ kind: z.literal('void'), reason }),
  ]),
});
export type StatementReview = z.output<typeof statementReviewSchema>;
export type ReviewAction = StatementReview['action'];
export interface ReviewEvent {
  id: string;
  actorId: string;
  at: string;
  action: ReviewAction;
  summary?: { openingMinor: number; closingMinor: number; ledgerLines: number; statementLines: number; matches: number };
}
export interface BankMovement {
  id: string;
  date: string;
  voucher: string;
  memo: string;
  amountMinor: number;
  remainingMinor: number;
}
export type ReviewedLine = StatementLine & { remainingMinor: number; exception: string | null };
export interface Reconciliation {
  statement: StatementSummary;
  lines: ReviewedLine[];
  ledger: BankMovement[];
  history: ReviewEvent[];
  matches: (ReviewEvent & { action: Extract<ReviewAction, { kind: 'match' }> })[];
  openingMinor: number;
  closingMinor: number;
  differenceMinor: number;
  unmatched: number;
  unmatchedLedger: number;
  canSign: boolean;
}

export function suggestMovements(line: ReviewedLine, ledger: BankMovement[]) {
  const reference = line.reference.toLowerCase();
  return ledger
    .filter(row => row.remainingMinor && Math.sign(row.remainingMinor) === Math.sign(line.remainingMinor))
    .map(row => {
      const referenceMatch = !!reference && [row.voucher, row.memo].some(text => text.trim().toLowerCase() === reference);
      const exact = row.remainingMinor === line.remainingMinor;
      const days = Math.abs(Date.parse(row.date) - Date.parse(line.date)) / 86400000;
      return { row, referenceMatch, exact, days };
    })
    .sort(
      (a, b) => Number(b.referenceMatch) - Number(a.referenceMatch) || Number(b.exact) - Number(a.exact) || a.days - b.days || a.row.id.localeCompare(b.row.id),
    );
}

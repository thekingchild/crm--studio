import { bankAccount } from './payment-mapping.js';
import { createHash, randomUUID } from 'node:crypto';
import { parse } from 'csv-parse/sync';
import { z } from 'zod';
import {
  statementMinor,
  statementByteLimit,
  statementRowLimit,
  type StatementImport,
  type CsvImport,
  type StatementPreset,
  type StatementSummary,
  type StatementPreview,
  type StatementReview,
  type Reconciliation,
  type ReviewEvent,
} from '@crm-studio/shared';
import { readStatementWorkbook } from './statement-workbook.js';
import { AccountingError, memoryLedger } from './accounting-service.js';
import type { AccountingState, AccountingStore, StatementRecord } from './accounting-store.js';

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
function validateAccount(state: AccountingState, input: StatementImport) {
  const account = state.accounts.get(input.accountId);
  if (!account || !bankAccount(state, account.id) || account.archived || account.isGroup)
    throw new AccountingError(400, 'Select an active mapped bank account.');
  if (input.currency !== state.settings?.currency || (account.currency && account.currency !== input.currency))
    throw new AccountingError(400, 'The statement must use the bank ledger currency.');
}

function parseDate(raw: string, format: CsvImport['dateFormat']) {
  if (format === 'YYYY-MM-DD') return raw;
  const parts = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw);
  if (!parts) return '';
  return format === 'DD/MM/YYYY' ? parts[3] + '-' + parts[2] + '-' + parts[1] : parts[3] + '-' + parts[1] + '-' + parts[2];
}

function readCsv(input: CsvImport) {
  const { accountId, currency, from, to, csv, delimiter, dateFormat, columns } = input;
  const openingMinor = statementMinor(input.opening, currency);
  const closingMinor = statementMinor(input.closing, currency);
  if (openingMinor === null || closingMinor === null) throw new AccountingError(400, 'Enter exact opening and closing amounts without grouping separators.');
  if (Buffer.byteLength(csv) > statementByteLimit || csv.includes('\0') || csv.includes('\uFFFD'))
    throw new AccountingError(400, 'Use a UTF-8 CSV up to 512 KiB.');
  let rows: string[][];
  try {
    rows = parse(csv, { bom: true, delimiter, trim: true, relax_column_count: true, skip_empty_lines: true, max_record_size: 8192, to: statementRowLimit + 2 });
  } catch {
    throw new AccountingError(400, 'Invalid CSV. Check quotes, delimiter and the 8 KiB record limit.');
  }
  const headers = rows.shift()?.map(name => name.trim().toLowerCase()) ?? [];
  if (!rows.length || rows.length > statementRowLimit) throw new AccountingError(400, 'Use a header and 1 to 2,000 statement rows.');
  if (headers.length > 64 || headers.includes('') || new Set(headers).size !== headers.length)
    throw new AccountingError(400, 'Use up to 64 distinct, non-empty column headers.');
  const indices = Object.values(columns).map(name => headers.indexOf(name.trim().toLowerCase()));
  if (indices.includes(-1) || new Set(indices).size !== indices.length)
    throw new AccountingError(400, 'Map five distinct CSV headers for date, reference, debit, credit and currency.');
  const sourceHash = hash(
    csv
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n')
      .trimEnd(),
  );
  const fingerprint = hash(JSON.stringify([accountId, currency, from, to, openingMinor, closingMinor, sourceHash, delimiter, dateFormat, indices]));
  const movements = rows.map((cells, index) => {
    const field = (key: keyof typeof columns) => cells[headers.indexOf(columns[key].toLowerCase())]?.trim() ?? '';
    return {
      row: index + 2,
      cells,
      date: parseDate(field('date'), dateFormat),
      reference: field('reference'),
      debit: field('debit') || '0',
      credit: field('credit') || '0',
      currency: field('currency').toUpperCase(),
      balance: undefined,
      error: cells.length === headers.length ? undefined : 'Wrong column count',
    };
  });
  return { movements, sourceHash, from, to, openingMinor, closingMinor, fingerprint, totals: undefined };
}

export async function previewStatement(input: StatementImport): Promise<StatementPreview> {
  const data = input.format === 'xlsx' ? await readStatementWorkbook(input) : readCsv(input);
  const { movements, sourceHash, from, to, openingMinor, closingMinor, totals } = data;
  const fingerprint =
    'fingerprint' in data
      ? data.fingerprint
      : hash(JSON.stringify([input.accountId, input.currency, sourceHash, input.format === 'xlsx' ? input.dateBasis : null]));
  const lines: StatementPreview['lines'] = [];
  const rejected: StatementPreview['rejected'] = [];
  const issues: StatementPreview['issues'] = [];
  let total = BigInt(openingMinor);
  let last: number | null = openingMinor;
  const sums = [
    { amount: 0n, count: 0 },
    { amount: 0n, count: 0 },
  ];
  for (const movement of movements) {
    const { row, date, reference, cells, balance } = movement;
    const debit = statementMinor(movement.debit, input.currency);
    const credit = statementMinor(movement.credit, input.currency);
    const previous = last;
    last = balance ?? null;
    const reject = (reason: string) => rejected.push({ row, reason, cells });
    if (movement.error) {
      reject(movement.error);
      continue;
    }
    if (!z.iso.date().safeParse(date).success || date < from || date > to) {
      reject('Invalid date or outside statement period');
      continue;
    }
    if (movement.currency !== input.currency) {
      reject('Missing or mismatched currency');
      continue;
    }
    if (reference.length > 200) {
      reject('Reference exceeds 200 characters');
      continue;
    }
    if (balance === null || debit === null || credit === null || debit < 0 || credit < 0 || Boolean(debit) === Boolean(credit)) {
      reject('Use one positive debit or credit and exact currency precision for all amounts');
      continue;
    }
    const amountMinor = credit - debit;
    const sum = sums[credit ? 1 : 0]!;
    sum.count++;
    sum.amount += BigInt(credit || debit);
    total += BigInt(amountMinor);
    if (totals && balance === undefined) issues.push({ row, reason: 'The printed balance after this movement is missing.' });
    if (balance !== undefined && previous !== null && BigInt(previous) + BigInt(amountMinor) !== BigInt(balance))
      issues.push({ row, reason: 'Balance after this movement differs from the previous printed balance plus the movement.' });
    lines.push({ row, id: hash(sourceHash + ':' + row), date, reference, amountMinor });
  }
  if (totals && !rejected.length) {
    totals.forEach(({ amount, count }, i) => {
      const sum = sums[i]!;
      if (BigInt(amount) !== sum.amount || !/^\d+(?:\.0+)?$/.test(count) || Number(count) !== sum.count)
        issues.push({ row: i + 4, reason: (i ? 'Credit' : 'Debit') + ' total or count differs from the listed movements.' });
    });
  }
  const calculatedMinor = Number(total);
  if (!Number.isSafeInteger(calculatedMinor)) throw new AccountingError(400, 'Calculated balance exceeds the supported range.');
  const error = rejected.length
    ? 'Correct all rejected rows before importing.'
    : calculatedMinor !== closingMinor
      ? 'Opening balance plus movements does not equal the closing balance.'
      : issues.length
        ? 'Review the printed balances, counts and totals before importing.'
        : null;
  return { from, to, issues, fingerprint, sourceHash, openingMinor, closingMinor, calculatedMinor, lines, rejected, error };
}

type Batches = Pick<AccountingState, 'statements'>;
function findOverlap(state: Batches, input: StatementImport, preview: StatementPreview) {
  const rows = [...state.statements.values()].filter(row => row.accountId === input.accountId);
  return (
    rows.find(row => row.fingerprint === preview.fingerprint) ??
    rows.find(row => row.status !== 'void' && (row.sourceHash === preview.sourceHash || (row.from <= preview.to && row.to >= preview.from)))
  );
}

export class BankStatementService {
  constructor(private readonly store: AccountingStore) {}
  async presets(workspaceId: string) {
    return (await this.store.read(workspaceId, 'configuration')).settings?.statementPresets ?? [];
  }
  changePreset(workspaceId: string, change: Omit<StatementPreset, 'id'> | string) {
    return this.store.change(
      workspaceId,
      state => {
        if (!state.settings) throw new AccountingError(409, 'Open the chart of accounts first.');
        const presets = state.settings.statementPresets;
        let next: StatementPreset[];
        if (typeof change === 'string') {
          next = presets.filter(p => p.id !== change);
          if (next.length === presets.length) throw new AccountingError(404, 'Preset not found.');
        } else {
          if (presets.length >= 30) throw new AccountingError(409, 'Remove a preset before adding another. The workspace limit is 30.');
          if (presets.some(p => p.name.toLowerCase() === change.name.toLowerCase())) throw new AccountingError(409, 'Choose a different preset name.');
          next = [...presets, { id: randomUUID(), ...change }];
        }
        state.settings = { ...state.settings, statementPresets: next };
        return next;
      },
      'configuration',
    );
  }
  list(workspaceId: string, page: number) {
    return this.store.statements(workspaceId, page);
  }
  async preview(workspaceId: string, input: StatementImport) {
    const preview = await previewStatement(input);
    const { from, to, sourceHash, fingerprint } = preview;
    const state = await this.store.read(workspaceId, { statementImport: { accountId: input.accountId, from, to, sourceHash, fingerprint } });
    validateAccount(state, input);
    return checkOverlap(state, input, preview);
  }
  async commit(workspaceId: string, actorId: string, input: StatementImport & { fingerprint: string }) {
    const preview = await previewStatement(input);
    const { accountId } = input;
    const { from, to, sourceHash, fingerprint } = preview;
    return this.store.change(
      workspaceId,
      state => {
        validateAccount(state, input);
        const record = importStatement(state, workspaceId, actorId, input, preview);
        state.statements.set(record.id, record);
        return record;
      },
      { statementImport: { accountId, from, to, sourceHash, fingerprint } },
    );
  }

  async detail(workspaceId: string, statementId: string) {
    const state = await this.store.read(workspaceId, { statementId });
    return reconciliation(state, getStatement(state, statementId));
  }

  review(workspaceId: string, actorId: string, statementId: string, { version, action }: StatementReview) {
    return this.store.change(
      workspaceId,
      state => {
        const record = getStatement(state, statementId);
        const before = reconciliation(state, record);
        const lock = state.settings?.closedThrough;
        if (
          lock &&
          record.from <= lock &&
          before.ledger.some(
            r =>
              r.date <= lock &&
              (state.journals.get(r.id.split(':')[0]!)?.sourceType === 'brokerage' ||
                state.bankLedger?.rows.some(l => l.id === r.id && l.sourceType === 'brokerage')),
          )
        )
          throw new AccountingError(409, 'Reopen the closed period before changing a linked office statement.');
        const next = reviewStatement(record, before, actorId, { version, action });
        state.statements.set(statementId, next);
        return reconciliation(state, next);
      },
      { statementId },
    );
  }
}

function getStatement(state: AccountingState, id: string) {
  const record = state.statements.get(id);
  if (!record) throw new AccountingError(404, 'Statement not found.');
  if (record.currency !== state.settings?.currency || !bankAccount(state, record.accountId))
    throw new AccountingError(409, 'Review the statement account and ledger currency.');
  return record;
}

function reconciliation(state: AccountingState, record: StatementRecord): Reconciliation {
  const { from, to, accountId } = record;
  const posted = state.bankLedger ?? memoryLedger(state, new Set([accountId]), { from, to, page: 1 }, true);
  return reconcileRows(record, posted);
}

export function reconcileRows(
  record: StatementRecord,
  posted: {
    openingMinor: number;
    closingMinor: number;
    rows: Pick<NonNullable<AccountingState['bankLedger']>['rows'][number], 'id' | 'postingDate' | 'voucher' | 'memo' | 'debitMinor' | 'creditMinor'>[];
  },
): Reconciliation {
  const { workspaceId: _workspaceId, lines: source, history, ...statement } = record;
  const { openingMinor, closingMinor } = posted;
  const differenceMinor = statement.closingMinor - closingMinor;
  if (!Number.isSafeInteger(differenceMinor)) throw new AccountingError(409, 'Difference exceeds the supported range.');
  // Replay immutable decisions so undo preserves who confirmed each original allocation.
  const active = new Map<string, Reconciliation['matches'][number]>();
  const flags = new Map<string, string>();
  for (const event of history) {
    const { action } = event;
    if (action.kind === 'match') active.set(event.id, { ...event, action });
    if (action.kind === 'undo') active.delete(action.matchId);
    if (action.kind === 'flag') flags.set(action.lineId, action.reason);
    if (action.kind === 'resolve') flags.delete(action.lineId);
  }
  const lines = source.map(row => ({ ...row, remainingMinor: row.amountMinor, exception: flags.get(row.id) ?? null }));
  const ledger = posted.rows.map(({ id, postingDate, voucher, memo, debitMinor, creditMinor }) => {
    const amountMinor = debitMinor - creditMinor;
    return { id, date: postingDate, voucher, memo, amountMinor, remainingMinor: amountMinor };
  });
  const lineIndex = new Map(lines.map(line => [line.id, line]));
  const ledgerIndex = new Map(ledger.map(row => [row.id, row]));
  for (const { action } of active.values()) {
    const line = lineIndex.get(action.lineId);
    const movement = ledgerIndex.get(action.ledgerId);
    if (!line || !movement) throw new AccountingError(409, 'A matched posting is missing. Review the bank ledger.');
    const signed = Math.sign(line.amountMinor) * action.amountMinor;
    line.remainingMinor -= signed;
    movement.remainingMinor -= signed;
  }
  const unmatched = lines.filter(row => row.remainingMinor !== 0).length;
  const unmatchedLedger = ledger.filter(row => row.remainingMinor !== 0).length;
  const canSign = !unmatched && !unmatchedLedger && !flags.size && !differenceMinor && statement.openingMinor === openingMinor;
  return { statement, lines, ledger, history, matches: [...active.values()], openingMinor, closingMinor, differenceMinor, unmatched, unmatchedLedger, canSign };
}

export function checkOverlap(state: Batches, input: StatementImport, preview: StatementPreview) {
  const { fingerprint } = preview;
  const existing = findOverlap(state, input, preview);
  if (existing) {
    const repeat = existing.fingerprint === fingerprint && existing.status !== 'void';
    preview.overlap = { id: existing.id, from: existing.from, to: existing.to, repeat };
    if (!repeat)
      preview.error =
        existing.status === 'void'
          ? 'This statement was voided. Preview a corrected statement.'
          : 'This statement overlaps an existing import. Review the existing statement first.';
  }
  return preview;
}

export function importStatement(
  state: Batches,
  workspaceId: string,
  actorId: string,
  input: StatementImport & { fingerprint: string },
  preview: StatementPreview,
) {
  const { lines, error, openingMinor, closingMinor, fingerprint, sourceHash, from, to } = preview;
  if (error) throw new AccountingError(400, error);
  if (input.fingerprint !== fingerprint) throw new AccountingError(409, 'The statement changed. Preview it again.');
  const { accountId, currency } = input;
  const source: StatementSummary['source'] = input.format === 'xlsx' ? `${input.sheet}-${input.dateBasis}` : 'csv';

  const existing = findOverlap(state, input, preview);
  if (existing?.status === 'void') throw new AccountingError(409, 'This statement was voided. Preview a corrected statement.');
  if (existing?.fingerprint === fingerprint) return existing;
  if (existing) throw new AccountingError(409, 'This file or period overlaps an existing bank statement. Review that statement first.');
  const record: StatementRecord = {
    workspaceId,
    id: randomUUID(),
    accountId,
    from,
    to,
    currency,
    openingMinor,
    closingMinor,
    source,
    sourceHash,
    fingerprint,
    lines,
    importedBy: actorId,
    importedAt: new Date().toISOString(),
    status: 'open',
    version: 1,
    history: [],
  };

  return record;
}

export function reviewStatement(record: StatementRecord, before: Reconciliation, actorId: string, { version, action }: StatementReview): StatementRecord {
  if (version !== record.version) throw new AccountingError(409, 'Another reviewer changed this statement. Refresh before continuing.');
  if (record.status === 'void' || (record.status === 'signed') !== (action.kind === 'reopen'))
    throw new AccountingError(409, 'This action is unavailable for the current statement status.');

  const event: ReviewEvent = { id: randomUUID(), actorId, action, at: new Date().toISOString() };
  let status: StatementRecord['status'] = record.status;
  switch (action.kind) {
    case 'match': {
      const line = before.lines.find(row => row.id === action.lineId);
      const movement = before.ledger.find(row => row.id === action.ledgerId);
      if (
        !line ||
        line.exception ||
        !movement ||
        Math.sign(line.remainingMinor) !== Math.sign(movement.remainingMinor) ||
        action.amountMinor > Math.min(Math.abs(line.remainingMinor), Math.abs(movement.remainingMinor))
      )
        throw new AccountingError(409, 'Choose an available line and a same-direction posting with sufficient remaining amounts.');
      break;
    }
    case 'undo':
      if (!before.matches.some(match => match.id === action.matchId)) throw new AccountingError(409, 'That allocation is no longer active.');
      break;
    case 'flag':
    case 'resolve': {
      const line = before.lines.find(row => row.id === action.lineId);
      if (!line || Boolean(line.exception) !== (action.kind === 'resolve'))
        throw new AccountingError(409, 'Check the statement line and its current exception.');
      break;
    }
    case 'sign':
      if (!before.canSign) throw new AccountingError(409, 'Match all lines, resolve exceptions and reconcile opening and closing balances before sign-off.');
      status = 'signed';
      event.summary = {
        openingMinor: before.openingMinor,
        closingMinor: before.closingMinor,
        ledgerLines: before.ledger.length,
        statementLines: before.lines.length,
        matches: before.matches.length,
      };
      break;
    case 'reopen':
      status = 'open';
      break;
    case 'void':
      if (before.matches.length) throw new AccountingError(409, 'Undo all matches before voiding this statement.');
      status = 'void';
      break;
  }
  const next = { ...record, status, version: version + 1, history: [...record.history, event] };

  return next;
}

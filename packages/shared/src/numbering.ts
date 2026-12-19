import type { DocumentType, NumberingMode, NumberingResetCycle } from './constants.js';

const ALNUM_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // Excludes ambiguous 0/O/1/I
const NUMERIC_ALPHABET = '0123456789';

export interface NumberingConfig {
  mode: NumberingMode;
  prefix: string;
  suffix?: string;
  padding?: number;
  randomLength?: number;
  customPattern?: string;
  resetCycle?: NumberingResetCycle;
}

export const DEFAULT_NUMBERING_CONFIGS: Record<
  DocumentType,
  Required<Pick<NumberingConfig, 'mode' | 'prefix' | 'suffix' | 'padding' | 'randomLength' | 'customPattern' | 'resetCycle'>>
> = {
  invoice: {
    mode: 'serial',
    prefix: 'INV-',
    suffix: '',
    padding: 6,
    randomLength: 6,
    customPattern: '{PREFIX}{YYYY}-{SEQ:6}{SUFFIX}',
    resetCycle: 'never',
  },
  estimate: {
    mode: 'date_serial',
    prefix: 'EST-',
    suffix: '',
    padding: 4,
    randomLength: 6,
    customPattern: '{PREFIX}{YYYY}{MM}-{SEQ:4}{SUFFIX}',
    resetCycle: 'monthly',
  },
  proposal: {
    mode: 'date_serial',
    prefix: 'PROP-',
    suffix: '',
    padding: 4,
    randomLength: 6,
    customPattern: '{PREFIX}{YYYY}-{SEQ:4}{SUFFIX}',
    resetCycle: 'yearly',
  },
  credit_note: {
    mode: 'serial',
    prefix: 'CN-',
    suffix: '',
    padding: 6,
    randomLength: 6,
    customPattern: '{PREFIX}{YYYY}-{SEQ:6}{SUFFIX}',
    resetCycle: 'never',
  },
  contract: {
    mode: 'date_serial',
    prefix: 'CTR-',
    suffix: '',
    padding: 4,
    randomLength: 6,
    customPattern: '{PREFIX}{YYYY}-{SEQ:4}{SUFFIX}',
    resetCycle: 'yearly',
  },
  payment_receipt: {
    mode: 'serial',
    prefix: 'RCP-',
    suffix: '',
    padding: 6,
    randomLength: 6,
    customPattern: '{PREFIX}{YYYY}-{SEQ:6}{SUFFIX}',
    resetCycle: 'never',
  },
  journal: {
    mode: 'custom',
    prefix: 'ACC-JV-',
    suffix: '',
    padding: 5,
    randomLength: 6,
    customPattern: '{PREFIX}{YYYY}-{SEQ}{SUFFIX}',
    resetCycle: 'yearly',
  },
  ticket: {
    mode: 'date_serial',
    prefix: 'TKT-',
    suffix: '',
    padding: 4,
    randomLength: 6,
    customPattern: '{PREFIX}{YYYY}-{SEQ:4}{SUFFIX}',
    resetCycle: 'yearly',
  },
};

export function getResetPeriodKey(cycle: NumberingResetCycle, date: Date = new Date()): string | null {
  if (cycle === 'never') return null;
  const yyyy = String(date.getUTCFullYear());
  if (cycle === 'yearly') return yyyy;
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${yyyy}-${mm}`;
}

export function shouldResetCounter(cycle: NumberingResetCycle, lastResetPeriod: string | null | undefined, date: Date = new Date()): boolean {
  const current = getResetPeriodKey(cycle, date);
  if (!current) return false;
  if (!lastResetPeriod) return false;
  return lastResetPeriod !== current;
}

export interface NumberingContext {
  sequenceNumber?: number;
  date?: Date;
  clientCode?: string;
  randomFn?: (length: number, alphabet: string) => string;
}

export function defaultRandomCode(length: number, alphabet: string): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < length; i++) {
    const idx = (bytes[i] ?? 0) % alphabet.length;
    out += alphabet[idx] ?? '0';
  }
  return out;
}

/** Formats an invoice, estimate, proposal, or credit note number from tenant settings. */
export function formatDocumentNumber(config: NumberingConfig, ctx: NumberingContext = {}): string {
  const now = ctx.date ?? new Date();
  const seq = ctx.sequenceNumber ?? 1;
  const pad = Math.max(1, Math.min(12, config.padding ?? 6));
  const randLen = Math.max(4, Math.min(16, config.randomLength ?? 6));
  const rand = ctx.randomFn ?? defaultRandomCode;
  const suffix = config.suffix ?? '';

  const yyyy = String(now.getUTCFullYear());
  const yy = yyyy.slice(-2);
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(now.getUTCDate()).padStart(2, '0');
  const clientCode = (ctx.clientCode ?? 'GEN').toUpperCase().replace(/[^A-Z0-9]/g, '');

  if (config.mode === 'serial') {
    return `${config.prefix}${String(seq).padStart(pad, '0')}${suffix}`;
  }
  if (config.mode === 'random_alnum') {
    return `${config.prefix}${rand(randLen, ALNUM_ALPHABET)}${suffix}`;
  }
  if (config.mode === 'random_numeric') {
    return `${config.prefix}${rand(randLen, NUMERIC_ALPHABET)}${suffix}`;
  }
  if (config.mode === 'date_serial') {
    return `${config.prefix}${yyyy}${mm}-${String(seq).padStart(pad, '0')}${suffix}`;
  }

  // Custom pattern mode supporting tokens: {PREFIX}, {SUFFIX}, {YYYY}, {YY}, {MM}, {DD}, {SEQ:N}, {RAND:N}, {RAND_NUM:N}, {CLIENT_CODE}
  const pattern = config.customPattern || '{PREFIX}{YYYY}-{SEQ:6}{SUFFIX}';
  return pattern
    .replaceAll('{PREFIX}', config.prefix)
    .replaceAll('{SUFFIX}', suffix)
    .replaceAll('{YYYY}', yyyy)
    .replaceAll('{YY}', yy)
    .replaceAll('{MM}', mm)
    .replaceAll('{DD}', dd)
    .replaceAll('{CLIENT_CODE}', clientCode)
    .replace(/\{SEQ(?::(\d+))?\}/g, (_, n?: string) => String(seq).padStart(n ? Math.min(12, Number(n)) : pad, '0'))
    .replace(/\{RAND(?::(\d+))?\}/g, (_, n?: string) => rand(n ? Math.min(16, Number(n)) : randLen, ALNUM_ALPHABET))
    .replace(/\{RAND_NUM(?::(\d+))?\}/g, (_, n?: string) => rand(n ? Math.min(16, Number(n)) : randLen, NUMERIC_ALPHABET));
}

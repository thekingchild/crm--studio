import type { NumberingMode } from './constants.js';

const ALNUM_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // Excludes ambiguous 0/O/1/I
const NUMERIC_ALPHABET = '0123456789';

export interface NumberingConfig {
  mode: NumberingMode;
  prefix: string;
  suffix?: string;
  padding?: number;
  randomLength?: number;
  customPattern?: string;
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
    .replace(/\{SEQ(?::(\d+))?\}/g, (_, n?: string) => String(seq).padStart(n ? Number(n) : pad, '0'))
    .replace(/\{RAND(?::(\d+))?\}/g, (_, n?: string) => rand(n ? Number(n) : randLen, ALNUM_ALPHABET))
    .replace(/\{RAND_NUM(?::(\d+))?\}/g, (_, n?: string) => rand(n ? Number(n) : randLen, NUMERIC_ALPHABET));
}

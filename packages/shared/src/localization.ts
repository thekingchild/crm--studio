import type { UserDateFormat, UserLocale, UserPreferencesDto } from './auth.js';
import { CURRENCY_META } from './constants.js';
import { statementMinor } from './bank-statements.js';
import { getCurrencyDecimals } from './money.js';
import { french } from './fr-FR.js';

export type RegionalSettings = Partial<Pick<UserPreferencesDto, 'dateFormat' | 'weekStartsOn' | 'locale'>> & { timezone?: string };
type Variables = Record<string, string | number>;

// The English source string is also the fallback for a missing catalog entry.
// Only application labels go through this lookup. Interpolated content stays literal.
export function translate(locale: string, source: string, values: Variables = {}) {
  const message = locale === 'fr-FR' && Object.hasOwn(french, source) ? (french[source] ?? source) : source;
  return message.replace(/\{(\w+)\}/g, (token, key: string) => (Object.hasOwn(values, key) ? String(values[key]) : token));
}

function calendarDate(iso: string, locale: UserLocale, format: UserDateFormat) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return iso;
  const [, year, month, day] = match;
  if (format === 'YYYY-MM-DD') return iso;
  if (format === 'DD/MM/YYYY') return day + '/' + month + '/' + year;
  if (format === 'MM/DD/YYYY') return month + '/' + day + '/' + year;
  const date = new Date(iso + 'T00:00:00Z');
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat(locale, { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' }).format(date)
    : iso;
}

// Convert instants to a civil day exactly once. A document date is already a civil day.
export function localDay(instant: Date, timezone = 'UTC') {
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
  } catch {
    return instant.toISOString().slice(0, 10);
  }
  const parts = formatter.formatToParts(instant);
  return ['year', 'month', 'day'].map(type => parts.find(p => p.type === type)?.value).join('-');
}

// Accept only unambiguous groups for the selected region. Business parsers still
// validate precision and safe integer bounds after separator normalization.
export function canonicalDecimal(text: string, locale: UserLocale) {
  const value = text.trim();
  const fr = locale === 'fr-FR';
  const pattern = fr ? /^-?(?:\d+|\d{1,3}(?:[ \u00a0\u202f]\d{3})+)(?:,\d+)?$/ : /^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/;
  if (!pattern.test(value)) return '';
  return fr ? value.replace(/[ \u00a0\u202f]/g, '').replace(',', '.') : value.replace(/,/g, '');
}

export function createLocalization(settings: RegionalSettings = {}) {
  const locale: UserLocale = settings.locale === 'fr-FR' ? 'fr-FR' : 'en-US';
  const fr = locale === 'fr-FR';
  const dateFormat = settings.dateFormat ?? 'MMM D, YYYY';
  const t = (source: string, values?: Variables) => translate(locale, source, values);
  const number = new Intl.NumberFormat(locale);
  const rules = new Intl.PluralRules(locale);
  function plural(count: number, one: string, other: string) {
    return t(rules.select(count) === 'one' ? one : other, { count: number.format(count) });
  }
  function decimal(minor: number, currency: string, group = false) {
    const precision = getCurrencyDecimals(currency);
    const digits = String(Math.abs(minor)).padStart(precision + 1, '0');
    const whole = precision ? digits.slice(0, -precision) : digits;
    const part = precision ? (fr ? ',' : '.') + digits.slice(-precision) : '';
    return (minor < 0 ? '-' : '') + (group ? number.format(Number(whole)) : whole) + part;
  }
  function money(minor: number, currency: string) {
    const code = currency.toUpperCase(),
      symbol = CURRENCY_META[code]?.symbol;
    const formatted = decimal(Math.abs(minor), code, true);
    const sign = minor < 0 ? '-' : '';
    return sign + (fr ? formatted + '\u00a0' + (symbol ?? code) : (symbol ?? code + ' ') + formatted);
  }
  return {
    locale,
    t,
    plural,
    money,
    decimal,
    parseMoney: (text: string, currency: string) => statementMinor(canonicalDecimal(text, locale), currency),
    date: (iso: string) => calendarDate(iso, locale, dateFormat),
    day: (instant = new Date()) => localDay(instant, settings.timezone),
    weekStartsOn: settings.weekStartsOn ?? 'sunday',
  };
}

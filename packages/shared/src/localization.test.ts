import { expect, it } from 'vitest';
import { normalizeUserPreferences } from './auth.js';
import { canonicalDecimal, createLocalization, translate } from './localization.js';
import { french } from './fr-FR.js';

const fr = createLocalization({ locale: 'fr-FR', timezone: 'Africa/Lagos', dateFormat: 'DD/MM/YYYY' });
const en = createLocalization();
it('falls back to English for legacy preferences and missing messages and preserves variables', () => {
  expect(normalizeUserPreferences({ locale: 'unsupported' }).locale).toBe('en-US');
  expect(translate('de-DE', 'Payments')).toBe('Payments');
  expect(fr.t('Missing {key}', { key: '{count}' })).toBe('Missing {count}');
  expect(fr.t('constructor')).toBe('constructor');
  for (const [key, text] of Object.entries(french)) {
    const tokens = (s: string) => s.match(/\{\w+\}/g)?.sort() ?? [];
    expect(tokens(text), key).toEqual(tokens(key));
  }
});
it('uses locale-specific plural rules including zero', () => {
  const forms = ['{count} transaction', '{count} transactions'] as const;
  expect(en.plural(0, ...forms)).toBe('0 transactions');
  expect(fr.plural(0, ...forms)).toBe('0 opération');
  expect(fr.plural(1, ...forms)).toBe('1 opération');
  expect(fr.plural(2, ...forms)).toBe('2 opérations');
});
it('applies timezones to instants and date preferences to civil days', () => {
  const instant = new Date('2026-12-31T23:30:00Z');
  expect(fr.day(instant)).toBe('2027-01-01');
  expect(en.day(instant)).toBe('2026-12-31');
  expect(fr.date('2026-12-31')).toBe('31/12/2026');
  expect(createLocalization({ locale: 'fr-FR', dateFormat: 'YYYY-MM-DD' }).date('2026-12-31')).toBe('2026-12-31');
});
it('parses localized amounts without rounding or guessing separators', () => {
  expect(fr.money(123456, 'NGN')).toBe('1\u202f234,56\u00a0₦');
  expect(fr.money(1234, 'XOF')).toBe('1\u202f234\u00a0CFA');
  expect(fr.parseMoney('1\u202f234,56', 'NGN')).toBe(123456);
  expect(fr.parseMoney('1 234', 'XOF')).toBe(1234);
  expect(fr.parseMoney('1,00', 'XOF')).toBeNull();
  expect(en.parseMoney('1,234.56', 'NGN')).toBe(123456);
  expect(en.parseMoney('12,50', 'EUR')).toBeNull();
  expect(canonicalDecimal('1,234567', 'fr-FR')).toBe('1.234567');
  for (const invalid of ['1,234.56', '12 34', '1,234', '12.5', '1e3', '90071992547409,92', '']) {
    expect(fr.parseMoney(invalid, 'NGN')).toBeNull();
  }
  for (const region of [en, fr])
    for (const currency of ['XOF', 'NGN'])
      for (const value of [0, 1, -123456, Number.MAX_SAFE_INTEGER]) {
        expect(region.parseMoney(region.decimal(value, currency), currency)).toBe(value);
      }
});

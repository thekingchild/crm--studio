import { z } from 'zod';
import { CURRENCY_META, computeExpenseTax, containsCredentials, statementMinor, type DocumentField, type DocumentProposal } from '@crm-studio/shared';

type Row = { text: string; page: number; ocr: boolean };
function field<T>(value: T | null, row?: Row, review = false): DocumentField<T> {
  return {
    value,
    page: row?.page ?? null,
    evidence: row?.text.slice(0, 160) ?? '',
    confidence: !row ? 'missing' : row.ocr || review || value === null ? 'review' : 'high',
  };
}
function dateValue(raw: string) {
  const iso = raw.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  const local = raw.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (!iso && !local) return null;
  const year = iso ? iso[1] : local![3];
  let [month, day] = iso ? iso.slice(2) : [local![2], local![1]];
  if (local && Number(month) <= 12 && Number(day) <= 12 && Number(day) !== Number(month)) return null;
  if (local && Number(month) > 12) [month, day] = [day, month];
  const result = z.iso.date().safeParse([year, month!.padStart(2, '0'), day!.padStart(2, '0')].join('-'));
  return result.success ? result.data : null;
}
function money(text: string, code: string | null) {
  if (!code) return null;
  const raw = text
    .trim()
    .replace(/^(?:[A-Z]{3}|[₦$€£₵])\s*/i, '')
    .replace(/\s*[A-Z]{3}$/i, '');
  if (!/^(?:\d{1,13}|\d{1,3}(?:,\d{3}){1,4})(?:\.\d{1,2})?$/.test(raw)) return null;
  const n = statementMinor(raw.replaceAll(',', ''), code);
  return n !== null && n <= 10_000_000_000_000 ? n : null;
}
function inferRate(total: number | null, tax: number | null) {
  if (!total || tax === null || tax >= total) return null;
  const net = BigInt(total - tax);
  const bps = Number((BigInt(tax) * 10000n + net / 2n) / net);
  return bps <= 5000 && computeExpenseTax(total, bps, true).taxAmountMinor === tax ? bps : null;
}
export function extractFields(pages: { text: string; ocr: boolean }[]): DocumentProposal {
  if (!pages.length || pages.length > 5 || pages.some(p => p.text.length > 60000)) throw new Error('Document size');
  const rows = pages
    .flatMap(({ text, ocr }, index) =>
      text.split(/\r?\n/).map(line => ({ page: index + 1, ocr, text: line.replace(/[\u202a-\u202e\u2066-\u2069]/g, '').trim() })),
    )
    .filter(row => row.text && row.text.length <= 500 && !containsCredentials(row.text));
  if (rows.length > 1500) throw new Error('Too many rows');
  const warnings: DocumentProposal['warnings'] = [];
  if (pages.some(p => p.ocr)) warnings.push('ocr');
  const codes = new Map<string, Row>();
  for (const row of rows) {
    for (const code of row.text.match(/\b[A-Z]{3}\b/g) ?? []) if (Object.hasOwn(CURRENCY_META, code)) codes.set(code, row);
    for (const [symbol, code] of [
      ['₦', 'NGN'],
      ['€', 'EUR'],
      ['£', 'GBP'],
      ['₵', 'GHS'],
    ] as const)
      if (row.text.includes(symbol)) codes.set(code, row);
  }
  const code = codes.size === 1 ? [...codes.keys()][0]! : null;
  if (!code) warnings.push('currency');
  const currency = field(code, [...codes.values()][0] ?? rows.find(r => r.text.includes('$')));
  const vendorPattern = /^(?:vendor|merchant|supplier|seller|from|fournisseur)\s*[:-]\s*(.+)$/i;
  const label = rows.find(r => vendorPattern.test(r.text));
  const fallback = rows[0] && /\p{L}/u.test(rows[0].text) && !/\b(?:invoice|receipt|tax|date|total|facture)\b|[:@]/i.test(rows[0].text) ? rows[0] : undefined;
  const vendor = field((label?.text.match(vendorPattern)?.[1] ?? fallback?.text)?.slice(0, 160) ?? null, label ?? fallback, !label);
  const refPattern = /^(?:invoice|receipt|reference|ref|facture)(?:\s+(?:no\.?|number|ref))?\s*(?:#|:|-|\s)\s*([a-z0-9][\w./-]{0,119})$/i;
  const ref = rows.find(r => refPattern.test(r.text) && !/\bdate\b/i.test(r.text));
  const reference = field(ref?.text.match(refPattern)?.[1] ?? null, ref);
  const datePattern = /^(?:(?:invoice|receipt|issue|transaction)\s+)?date\s*:?\s*(\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4})\b/i;
  const dates = rows.filter(r => datePattern.test(r.text));
  const date = field(dates.length === 1 ? dateValue(dates[0]!.text.match(datePattern)![1]!) : null, dates[0]);
  if (!date.value && dates.length) warnings.push('ambiguousDate');
  const taxPattern = /^(?:tax|vat|gst|tva|sales tax)(?:\s*\(?(\d{1,2}(?:\.\d{1,2})?)%\)?)?(?:\s*:\s*|\s+)(.+)$/i;
  const totalPattern = /^(?:grand total|total(?: due| amount| payable)?|amount due|balance due)(?:\s*:\s*|\s+)(.+)$/i;
  const taxes = rows.filter(r => taxPattern.test(r.text));
  const totals = rows.filter(r => totalPattern.test(r.text));
  const values = totals.map(r => money(r.text.match(totalPattern)![1]!, code));
  const total = field(values.length && new Set(values).size === 1 ? values[0]! : null, totals[0]);
  const taxMatch = taxes[0]?.text.match(taxPattern);
  const tax = field(taxes.length === 1 ? money(taxMatch![2]!, code) : null, taxes[0]);
  const rateBps = taxMatch?.[1] ? statementMinor(taxMatch[1], 'USD') : inferRate(total.value, tax.value);
  const lines: DocumentProposal['lines'] = [];
  for (const row of rows) {
    if (
      row === label ||
      row === fallback ||
      row === ref ||
      dates.includes(row) ||
      taxes.includes(row) ||
      totals.includes(row) ||
      /^(?:subtotal|sub.total|discount|balance|amount|paid|change|payment|due|cash|card|qty|tel|phone|bank|account|page|currency|tax|vat|total)\b/i.test(
        row.text,
      )
    )
      continue;
    const match = row.text.match(/^(.{1,100}?)\s+(?:(?:[A-Z]{3}|[₦$€£₵])\s*)?([\d,]+(?:\.\d{1,2})?)$/);
    if (!match || !/\p{L}/u.test(match[1]!)) continue;
    const amountMinor = money(match[2]!, code);
    if (!amountMinor) continue;
    if (lines.length === 20) {
      warnings.push('lines');
      break;
    }
    lines.push(field({ description: match[1]!.trim().replace(/\s+/g, ' '), amountMinor }, row, true));
  }
  if (!lines.length) warnings.push('lines');
  const subtotal = rows.find(r => /^sub\s*total\b/i.test(r.text));
  const net = lines.reduce((sum, l) => sum + l.value!.amountMinor, 0);
  if (
    (totals.length > 1 && !total.value) ||
    taxes.length > 1 ||
    (total.value &&
      tax.value !== null &&
      (rateBps === null ||
        rateBps > 5000 ||
        computeExpenseTax(total.value, rateBps, true).taxAmountMinor !== tax.value ||
        (lines.length && net + tax.value !== total.value) ||
        (subtotal && money(subtotal.text.replace(/^sub\s*total\s*:?/i, ''), code) !== total.value - tax.value)))
  ) {
    warnings.push('conflict');
    total.confidence = 'review';
  }
  if (!totals.length && !taxes.length && !dates.length && !lines.length) throw new Error('No usable fields');
  return { vendor, reference, date, currency, tax, total, lines, rateBps, warnings };
}

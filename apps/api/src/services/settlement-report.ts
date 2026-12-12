import { z } from 'zod';
import {
  DEFAULT_GATEWAY_CURRENCIES,
  settlementByteLimit,
  settlementPageLimit,
  statementMinor,
  type SettlementInput,
  type SettlementLine,
  type SettlementReport,
} from '@crm-studio/shared';
import { AccountingError } from './accounting-service.js';

const token = z
  .string()
  .trim()
  .max(160)
  .regex(/^[^\p{Cc}\p{Cs}]*$/u);
const id = token.min(1);
const value = z.string().max(32);
const zero = value.nullish().transform(n => n ?? '0');
const optionalId = token.nullish().transform(v => v ?? '');
const refund = z.object({ id: optionalId, transaction_id: optionalId, reference: optionalId, amount: value, currency: z.string() });
const common = { id, status: z.string(), currency: z.string(), refunds: z.array(refund).max(1000).default([]) };
const transaction = { id: optionalId, currency: z.string(), status: z.string() };
const paystack = z.object({
  settlement: z.object({
    ...common,
    settlement_date: z.string(),
    total_processed: value,
    total_fees: value,
    total_amount: value,
    effective_amount: value,
    deductions: z.union([z.null(), z.array(z.never()).length(0), z.literal('0')]).optional(),
    adjustment: zero,
  }),
  transactions: z
    .array(z.object({ ...transaction, reference: optionalId, amount: value, requested_amount: value.nullish(), fees: value, fees_split: z.null().optional() }))
    .max(1000),
});
const flutterwave = z.object({
  status: z.literal('success'),
  data: z.object({
    ...common,
    processed_date: z.string().nullish(),
    due_date: z.string().nullish(),
    disburse_ref: optionalId,
    gross_amount: value,
    app_fee: value,
    merchant_fee: zero,
    stampduty_charge: zero,
    refund: zero,
    chargeback: zero,
    net_amount: value,
    transaction_count: value,
    transactions: z
      .array(
        z.object({
          ...transaction,
          tx_ref: optionalId,
          charged_amount: value,
          app_fee: value,
          merchant_fee: zero,
          stampduty_charge: zero,
          settlement_amount: value,
          subaccount_settlement: zero,
        }),
      )
      .max(1000),
  }),
});

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new AccountingError(400, message);
}
function exact(n: bigint) {
  const amount = Number(n);
  check(Number.isSafeInteger(amount), 'Settlement amount is outside the supported range.');
  return amount;
}
function sum(values: number[]) {
  return exact(values.reduce((n, v) => n + BigInt(v), 0n));
}
function day(raw: string) {
  const date = raw.slice(0, 10);
  check(
    date >= '0001-01-08' &&
      date <= '9999-12-24' &&
      z.iso.date().safeParse(date).success &&
      (raw === date || z.iso.datetime({ offset: true, local: true }).safeParse(raw.replace(' ', 'T')).success),
    'Invalid settlement date.',
  );
  return date;
}
function checkCurrency(currency: string, provider: SettlementInput['provider']) {
  check(DEFAULT_GATEWAY_CURRENCIES[provider].includes(currency), 'Unsupported settlement currency.');
}
function parseJson(json: string): unknown {
  // Validate before tokenizing. Preserve numeric IDs and decimal spellings through JSON parsing, including on Node 20.
  JSON.parse(json);
  return JSON.parse(json.replace(/"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g, token => (token.startsWith('"') ? token : JSON.stringify(token))));
}
function amountReader(currency: string, minor: boolean) {
  return (raw: string, signed = false) => {
    const n = minor ? (/^-?\d+$/.test(raw) ? Number(raw) : null) : statementMinor(raw, currency);
    check(n !== null && Number.isSafeInteger(n) && (signed || n >= 0), 'Check amount precision, sign and provider units.');
    return n;
  };
}
function refunds(rows: z.output<typeof refund>[], currency: string, amount: ReturnType<typeof amountReader>): SettlementLine[] {
  return rows.map(row => {
    const amountMinor = amount(row.amount);
    check(row.currency === currency && amountMinor > 0, 'Refund currency or amount is invalid.');
    return { kind: 'refund', transactionId: row.transaction_id, reference: row.reference, refundId: row.id, amountMinor, feeMinor: 0, customerFeeMinor: 0 };
  });
}
function finish(report: Omit<SettlementReport, 'differenceMinor'>): SettlementReport {
  const { lines, grossMinor, feesMinor, adjustmentMinor, refundMinor, netMinor } = report;
  const charges = lines.filter(line => line.kind === 'charge');
  check(lines.length <= 1000 && (lines.length || refundMinor || adjustmentMinor), 'Provide a nonempty payout with at most 1,000 movements.');
  check(
    charges.every(line => line.amountMinor > 0 && line.feeMinor <= line.amountMinor),
    'Invalid charge or fee.',
  );
  check(
    sum(charges.map(line => line.amountMinor)) === grossMinor && sum(charges.map(line => line.feeMinor)) === feesMinor,
    'Transaction totals do not match gross receipts and fees. Check for missing pages or split settlements.',
  );
  const calculated = sum([grossMinor, -feesMinor, -refundMinor, adjustmentMinor]);
  const differenceMinor = sum([calculated, -netMinor]);
  lines.sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : JSON.stringify(a) > JSON.stringify(b) ? 1 : 0));
  return { ...report, differenceMinor };
}
// The two endpoints return independent envelopes. Never choose a payout by amount or list position.
const pageNumber = z
  .string()
  .regex(/^\d{1,8}$/)
  .transform(Number);
const paystackSource = z.object({ domain: optionalId, integration: optionalId });
const settlementList = z.object({
  status: z.literal(true),
  data: z.array(paystackSource.extend({ id }).passthrough()).max(1000),
});
const transactionPage = z.object({
  status: z.literal(true),
  data: z.array(paystackSource.extend({ settlement_id: optionalId }).passthrough()).max(1000),
  meta: z.object({ page: pageNumber, pageCount: pageNumber, total: pageNumber, perPage: pageNumber, skipped: pageNumber.optional() }),
});

function combinePaystack(raw: unknown, payoutId: string | undefined, pages: string[]) {
  check(payoutId, 'Enter the Paystack payout ID shown in the settlement list.');
  const matches = settlementList.parse(raw).data.filter(item => item.id === payoutId);
  const settlement = matches[0];
  check(settlement && matches.length === 1, 'The payout ID must appear exactly once in the Paystack list.');
  const seen = new Set<number>();
  let count: number | undefined;
  let size: number | undefined;
  const transactions = pages.flatMap(json => {
    const { data, meta } = transactionPage.parse(parseJson(json));
    const { page, pageCount, total, perPage, skipped } = meta;
    count ??= total;
    size ??= perPage;
    const offset = (page - 1) * perPage;
    check(
      pageCount === pages.length &&
        page >= 1 &&
        page <= pageCount &&
        !seen.has(page) &&
        total === count &&
        total <= 1000 &&
        perPage === size &&
        perPage > 0 &&
        pageCount === Math.ceil(total / perPage) &&
        (skipped === undefined || skipped === offset) &&
        data.length === Math.min(perPage, total - offset),
      'Select every Paystack transactions page exactly once with consistent pagination.',
    );
    seen.add(page);
    for (const row of data) {
      check(!row.settlement_id || row.settlement_id === payoutId, 'A transaction belongs to a different Paystack payout.');
      check(!row.domain || !settlement.domain || row.domain === settlement.domain, 'Paystack domain differs between the settlement and its transactions.');
      check(!row.integration || !settlement.integration || row.integration === settlement.integration, 'Paystack merchant differs between files.');
    }
    return data;
  });
  return { settlement, transactions };
}
function parsePaystack(raw: unknown) {
  const { settlement: s, transactions } = paystack.parse(raw);
  check(s.status === 'success', 'Select a successful Paystack settlement.');
  checkCurrency(s.currency, 'paystack');
  const amount = amountReader(s.currency, true);
  const grossMinor = amount(s.total_processed),
    feesMinor = amount(s.total_fees);
  check(grossMinor - feesMinor === amount(s.total_amount), 'Check the Paystack total before deductions.');
  const lines = transactions.map((row): SettlementLine => {
    check(row.status === 'success' && row.currency === s.currency, 'Paystack charges must be successful and in the payout currency.');
    const amountMinor = amount(row.amount),
      feeMinor = amount(row.fees);
    const customerFeeMinor = row.requested_amount == null ? null : amountMinor - amount(row.requested_amount);
    check(customerFeeMinor === null || customerFeeMinor === 0 || customerFeeMinor === feeMinor, 'Check the requested and charged amounts.');
    return { kind: 'charge', transactionId: row.id, reference: row.reference, refundId: '', amountMinor, feeMinor, customerFeeMinor };
  });
  const returns = refunds(s.refunds, s.currency, amount);
  return finish({
    provider: 'paystack',
    payoutId: s.id,
    reference: s.id,
    date: day(s.settlement_date),
    currency: s.currency,
    grossMinor,
    feesMinor,
    refundMinor: sum(returns.map(r => r.amountMinor)),
    adjustmentMinor: amount(s.adjustment, true),
    netMinor: amount(s.effective_amount, true),
    lines: [...lines, ...returns],
  });
}
function parseFlutterwave(raw: unknown, pages: string[]) {
  const {
    data: { transactions, ...s },
  } = flutterwave.parse(raw);
  // v3 detail files repeat the summary on every page. Count it once.
  const seen = new Set(transactions.map(row => row.id).filter(Boolean));
  for (const json of pages) {
    const {
      data: { transactions: more, ...summary },
    } = flutterwave.parse(parseJson(json));
    check(JSON.stringify(s) === JSON.stringify(summary), 'Every Flutterwave page must describe the same payout with identical totals.');
    check(more.length && !more.some(row => row.id && seen.has(row.id)), 'Empty or repeated Flutterwave transactions page.');
    more.forEach(row => {
      if (row.id) seen.add(row.id);
    });
    transactions.push(...more);
  }
  const date = day(s.processed_date ?? s.due_date ?? '');
  check(s.status.toLowerCase() === 'completed', 'Select a completed Flutterwave settlement.');
  checkCurrency(s.currency, 'flutterwave');
  const amount = amountReader(s.currency, false);
  check(String(transactions.length) === s.transaction_count, 'Include every page of Flutterwave charges.');
  const fees = (row: Pick<typeof s, 'merchant_fee' | 'app_fee'>) => sum([amount(row.app_fee), amount(row.merchant_fee)]);
  const lines = transactions.map((row): SettlementLine => {
    check(
      ['successful', 'success'].includes(row.status.toLowerCase()) && row.currency === s.currency && !amount(row.subaccount_settlement),
      'Select successful, unsplit Flutterwave transactions in the payout currency.',
    );
    const amountMinor = amount(row.charged_amount),
      feeMinor = fees(row);
    check(
      sum([amountMinor, -feeMinor, -amount(row.stampduty_charge)]) === amount(row.settlement_amount, true),
      'Check the Flutterwave transaction net and fees.',
    );
    return { kind: 'charge', transactionId: row.id, reference: row.tx_ref, refundId: '', amountMinor, feeMinor, customerFeeMinor: null };
  });
  check(sum(transactions.map(row => amount(row.stampduty_charge))) === amount(s.stampduty_charge), 'Check stamp duty totals.');
  const returns = refunds(s.refunds, s.currency, amount);
  const refundMinor = amount(s.refund);
  check(!returns.length || sum(returns.map(row => row.amountMinor)) === refundMinor, 'Check the refund breakdown.');
  return finish({
    provider: 'flutterwave',
    payoutId: s.id,
    reference: s.disburse_ref || s.id,
    date,
    ...(s.processed_date == null ? { dateBasis: 'due' as const } : {}),
    currency: s.currency,
    grossMinor: amount(s.gross_amount),
    feesMinor: fees(s),
    refundMinor,
    adjustmentMinor: -sum([amount(s.chargeback), amount(s.stampduty_charge)]),
    netMinor: amount(s.net_amount, true),
    lines: [...lines, ...returns],
  });
}
export function parseSettlement(input: SettlementInput) {
  try {
    const pages = input.pages ?? [];
    check([input.json, ...pages].reduce((n, page) => n + Buffer.byteLength(page), 0) <= settlementByteLimit, 'Upload at most 1 MiB of JSON across all files.');
    const raw = parseJson(input.json);
    if (input.provider === 'flutterwave') {
      check(!input.payoutId && pages.length < settlementPageLimit, 'Use up to 25 Flutterwave detail pages without a Paystack payout ID.');
      return parseFlutterwave(raw, pages);
    }
    check(pages.length <= settlementPageLimit && !!input.payoutId === !!pages.length, 'Supply a Paystack payout ID and up to 25 transaction pages together.');
    return parsePaystack(pages.length ? combinePaystack(raw, input.payoutId, pages) : raw);
  } catch (error) {
    if (error instanceof z.ZodError)
      throw new AccountingError(400, 'Check the ' + input.provider + ' report format at ' + (error.issues[0]?.path.join('.') || 'the root') + '.');
    if (error instanceof SyntaxError) throw new AccountingError(400, 'Select a valid JSON report.');
    throw error;
  }
}

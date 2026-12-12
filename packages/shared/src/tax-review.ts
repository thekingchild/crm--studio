import { z } from 'zod';

const code = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9_.-]{0,31}$/, 'Use letters, numbers, dots, dashes or underscores for codes');
const bps = z.number().int().min(0).max(10000);
const date = z.iso.date();
export const vatTreatments = { exclusive: 'VAT exclusive', inclusive: 'VAT inclusive', zero: 'Zero-rated', exempt: 'Exempt' };
export const taxReviewSchema = z
  .strictObject({
    market: z.literal('NG'),
    currency: z.literal('NGN'),
    effectiveOn: date,
    vatCode: code,
    whtCode: code,
    vatBps: bps.min(1),
    whtBps: bps,
    vatAccount: code,
    whtAccount: code,
    rounding: z.enum(['half-up', 'half-even']),
    invoiceDate: date,
    creditDate: date,
    paymentDate: date,
    reversalDate: date,
    creditBps: bps,
    paymentBps: bps,
    reverse: z.boolean(),
    lines: z
      .array(
        z.strictObject({
          name: z.string().trim().min(1, 'Enter an item name').max(100),
          amountMinor: z.number().int().positive('Enter a positive line amount').max(10_000_000_000_000),
          treatment: z.enum(['exclusive', 'inclusive', 'zero', 'exempt']),
          withhold: z.boolean(),
        }),
      )
      .min(1)
      .max(50),
    notes: z.string().trim().max(500),
  })
  .superRefine((v, ctx) => {
    const error = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (new Set([v.vatCode, v.whtCode, 'ZERO', 'EXEMPT']).size !== 4) error('Use distinct codes for VAT, withholding, ZERO and EXEMPT');
    if (v.vatAccount === v.whtAccount) error('Choose separate accounts for VAT and withholding');
    if (v.invoiceDate < v.effectiveOn) error('The invoice predates this version');
    if (v.creditBps && v.creditDate < v.invoiceDate) error('A credit cannot predate the invoice');
    if (v.paymentBps && v.paymentDate < (v.creditBps ? v.creditDate : v.invoiceDate)) error('Payment must follow the invoice and any credit');
    if (v.reverse && (!v.paymentBps || v.reversalDate < v.paymentDate)) error('A reversal requires an earlier or same-day payment');
    if (v.creditBps === 10000 && v.paymentBps) error('Set payment to zero for a full credit');
  });
export type TaxReviewInput = z.infer<typeof taxReviewSchema>;
export const saveTaxReviewSchema = z.strictObject({
  requestId: z.string().uuid(),
  baseVersion: z.number().int().min(0).max(2147483646),
  input: taxReviewSchema,
});
export type TaxReviewRequest = z.infer<typeof saveTaxReviewSchema>;

// Fictional examples for review only. These values never become billing defaults.
export const sampleTaxReview: TaxReviewInput = {
  market: 'NG',
  currency: 'NGN',
  effectiveOn: '2026-01-01',
  vatCode: 'VAT',
  whtCode: 'WHT',
  vatBps: 750,
  whtBps: 500,
  vatAccount: '2120',
  whtAccount: '1510',
  rounding: 'half-up',
  invoiceDate: '2026-12-01',
  creditDate: '2026-12-02',
  paymentDate: '2026-12-07',
  reversalDate: '2026-12-08',
  creditBps: 0,
  paymentBps: 5000,
  reverse: false,
  notes: '',
  lines: [
    { name: 'Sample service', amountMinor: 10000000, treatment: 'exclusive', withhold: true },
    { name: 'Inclusive price', amountMinor: 10750000, treatment: 'inclusive', withhold: false },
    { name: 'Zero-rated item', amountMinor: 2000000, treatment: 'zero', withhold: false },
    { name: 'Exempt item', amountMinor: 1000000, treatment: 'exempt', withhold: false },
  ],
};
export interface TaxReviewAccounts {
  receivable: string;
  revenue: string;
  returns: string;
  bank: string;
}
interface Entry {
  account: string;
  debitMinor: number;
  creditMinor: number;
}
interface Event {
  date: string;
  name: string;
  entries: Entry[];
  balanceMinor: number;
  vatMinor: number;
  withheldMinor: number;
  cashMinor: number;
}
export function taxPortion(amount: number, rate: number, rounding: TaxReviewInput['rounding'], base = 10000) {
  const n = BigInt(amount) * BigInt(rate),
    d = BigInt(base);
  const q = n / d,
    twice = 2n * (n % d);
  return Number(q) + (twice > d || (twice === d && (rounding === 'half-up' || q % 2n === 1n)) ? 1 : 0);
}
export function computeTaxReview(raw: TaxReviewInput, accounts: TaxReviewAccounts = { receivable: '1300', revenue: '4100', returns: '4200', bank: '1201' }) {
  const v = taxReviewSchema.parse(raw);
  const portion = (a: number, b: number, base = 10000) => taxPortion(a, b, v.rounding, base);
  let netMinor = 0,
    vatMinor = 0,
    creditNetMinor = 0,
    creditVatMinor = 0,
    eligibleMinor = 0;
  const lines = v.lines.map(l => {
    const inclusive = l.treatment === 'inclusive';
    const tax = inclusive ? portion(l.amountMinor, v.vatBps, 10000 + v.vatBps) : l.treatment === 'exclusive' ? portion(l.amountMinor, v.vatBps) : 0;
    const net = l.amountMinor - (inclusive ? tax : 0);
    const creditNet = portion(net, v.creditBps),
      creditTax = portion(tax, v.creditBps);
    netMinor += net;
    vatMinor += tax;
    creditNetMinor += creditNet;
    creditVatMinor += creditTax;
    if (l.withhold) eligibleMinor += net - creditNet;
    return {
      ...l,
      code: l.treatment === 'exempt' ? 'EXEMPT' : l.treatment === 'zero' ? 'ZERO' : v.vatCode,
      netMinor: net,
      vatMinor: tax,
      grossMinor: net + tax,
      creditNetMinor: creditNet,
      creditVatMinor: creditTax,
    };
  });
  const grossMinor = netMinor + vatMinor,
    creditMinor = creditNetMinor + creditVatMinor;
  const outstanding = grossMinor - creditMinor;
  const settledMinor = portion(outstanding, v.paymentBps);
  if (v.creditBps && !creditMinor) throw new Error('The credit rounds to zero. Increase the credit or set it to zero.');
  if (v.paymentBps && !settledMinor) throw new Error('The payment rounds to zero. Increase the payment or set it to zero.');
  // Allocate the actual rounded settlement across the remaining net eligible base.
  const baseMinor = settledMinor ? portion(eligibleMinor, settledMinor, outstanding) : 0;
  const withheldMinor = portion(baseMinor, v.whtBps),
    cashMinor = settledMinor - withheldMinor;
  const events: Event[] = [];
  let balanceMinor = 0;
  function add(date: string, name: string, amounts: [string, number][], vat = 0, withheld = 0, cash = 0) {
    if (amounts.reduce((s, [, a]) => s + a, 0) !== 0) throw new Error('Unbalanced tax example');
    const entries: Entry[] = [];
    for (const [account, a] of amounts) {
      if (!a) continue;
      if (account === accounts.receivable) balanceMinor += a;
      entries.push({ account, debitMinor: Math.max(0, a), creditMinor: Math.max(0, -a) });
    }
    events.push({ date, name, entries, balanceMinor, vatMinor: vat, withheldMinor: withheld, cashMinor: cash });
  }
  add(
    v.invoiceDate,
    'Invoice',
    [
      [accounts.receivable, grossMinor],
      [accounts.revenue, -netMinor],
      [v.vatAccount, -vatMinor],
    ],
    vatMinor,
  );
  if (creditMinor)
    add(
      v.creditDate,
      'Credit applied',
      [
        [accounts.returns, creditNetMinor],
        [v.vatAccount, creditVatMinor],
        [accounts.receivable, -creditMinor],
      ],
      -creditVatMinor,
    );
  if (settledMinor) {
    const payment: [string, number][] = [
      [accounts.bank, cashMinor],
      [v.whtAccount, withheldMinor],
      [accounts.receivable, -settledMinor],
    ];
    add(v.paymentDate, 'Payment', payment, 0, withheldMinor, cashMinor);
    if (v.reverse)
      add(
        v.reversalDate,
        'Payment reversal',
        payment.map(([account, a]) => [account, -a]),
        0,
        -withheldMinor,
        -cashMinor,
      );
  }
  if (balanceMinor !== outstanding - (v.reverse ? 0 : settledMinor)) throw new Error('Check the receivable account mapping');
  return {
    lines,
    accounts,
    netMinor,
    vatMinor,
    grossMinor,
    creditMinor,
    creditVatMinor,
    baseMinor,
    settledMinor,
    withheldMinor,
    cashMinor,
    balanceMinor,
    events,
  };
}
export interface TaxReviewVersion {
  version: number;
  requestId: string;
  createdAt: string;
  createdBy: string;
  input: TaxReviewInput;
  result: ReturnType<typeof computeTaxReview>;
}

export function taxReviewCsv(review: Pick<TaxReviewVersion, 'version' | 'input' | 'result'>, from: string, to: string) {
  const { input: v, result, version } = review;
  const rows: (string | number)[][] = [
    [
      'Sample only',
      'Version',
      'Currency',
      'Date',
      'Event',
      'Account',
      'Debit kobo',
      'Credit kobo',
      'VAT code',
      'WHT code',
      'VAT kobo',
      'WHT kobo',
      'Bank kobo',
      'Closing receivable kobo',
    ],
  ];
  for (const event of result.events) {
    if (event.date < from || event.date > to) continue;
    event.entries.forEach((e, i) =>
      rows.push([
        'UNPOSTED',
        version,
        v.currency,
        event.date,
        event.name,
        e.account,
        e.debitMinor,
        e.creditMinor,
        v.vatCode,
        v.whtCode,
        i ? '' : event.vatMinor,
        i ? '' : event.withheldMinor,
        i ? '' : event.cashMinor,
        i ? '' : event.balanceMinor,
      ]),
    );
  }
  return rows.map(row => row.map(cell => '"' + String(cell).replaceAll('"', '""') + '"').join(',')).join('\r\n') + '\r\n';
}

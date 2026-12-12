// QA and the local import guide use the same invented payouts.
import { readFileSync } from 'node:fs';

function fixture(provider) {
  return JSON.parse(readFileSync(new URL('../../../docs/roadmap/examples/' + provider + '-synthetic.json', import.meta.url), 'utf8'));
}
export const paystackReport = () => fixture('paystack');
export const flutterwaveReport = () => fixture('flutterwave');

export function paystackPages() {
  const { settlement, transactions } = paystackReport();
  return {
    summary: { status: true, data: [{ ...settlement, id: 500 }, settlement] },
    pages: transactions.map((row, index) => ({
      status: true,
      data: [row],
      meta: { total: transactions.length, page: index + 1, pageCount: transactions.length, perPage: 1, skipped: index },
    })),
  };
}

export function flutterwavePages() {
  const { data } = flutterwaveReport();
  return [73, 74].map(id => ({
    status: 'success',
    data: {
      ...data,
      processed_date: null,
      due_date: '2026-01-12T04:00:00.000Z',
      gross_amount: '31.00',
      app_fee: '0.60',
      stampduty_charge: '0.10',
      net_amount: '30.30',
      transaction_count: 2,
      transactions: [{ ...data.transactions[0], id, tx_ref: 'TX-' + id }],
    },
  }));
}

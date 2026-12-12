import { randomUUID } from 'node:crypto';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { MemoryAccountingStore } from './services/accounting-store.js';
import { AccountingService } from './services/accounting-service.js';
import { MemoryPaymentRepository } from './services/payment-repo.js';
import { BankStatementService } from './services/bank-statements.js';
import { MemorySettlementStore } from './services/settlement-store.js';
import { SettlementService } from './services/settlements.js';

import { expect, it } from 'vitest';
import { paystackReport, flutterwaveReport, paystackPages, flutterwavePages } from '../qa/settlement-fixture.mjs';
import { parseSettlement } from './services/settlement-report.js';

const input = (report: unknown, provider: 'paystack' | 'flutterwave' = 'paystack') => ({ provider, json: JSON.stringify(report) });

it('checks net payout by currency from the complete set of charges', () => {
  expect(parseSettlement(input(paystackReport()))).toMatchObject({ currency: 'NGN', grossMinor: 25500, feesMinor: 500, netMinor: 25000, differenceMinor: 0 });
  expect(parseSettlement(input(flutterwaveReport(), 'flutterwave'))).toMatchObject({
    currency: 'USD',
    grossMinor: 1550,
    feesMinor: 30,
    adjustmentMinor: -5,
    netMinor: 1515,
    differenceMinor: 0,
  });
});

async function fixture() {
  const workspace = { id: randomUUID(), defaultCurrency: 'NGN' };
  const actor = randomUUID();
  const repo = new MemoryPaymentRepository();
  const store = new MemoryAccountingStore();
  const accounting = new AccountingService(store);
  const bank = new BankStatementService(store);
  const settlements = new SettlementService(new MemorySettlementStore(repo, store), bank);
  await accounting.chart(workspace, '2026-01-31');
  const save = async (report: ReturnType<typeof input>) => {
    const { fingerprint } = await settlements.preview(workspace.id, report);
    return settlements.commit(workspace.id, actor, { ...report, fingerprint });
  };
  async function post(id: string, amount: number) {
    const event = randomUUID();
    await store.change(workspace.id, state =>
      state.events.set(event, {
        id: event,
        workspaceId: workspace.id,
        sourceType: 'payment',
        sourceId: id,
        currency: 'NGN',
        postingDate: '2026-01-10',
        voucher: 'Test receipt',
        createdAt: new Date().toISOString(),
        effectivePostingDate: null,
        error: null,
        processedAt: null,
        exchangeRateMicros: null,
        effects: [
          { account: 'clearing', amount: String(amount) },
          { account: 'receivable', amount: String(-amount) },
        ],
      }),
    );
    expect((await accounting.processEvents(workspace)).failed).toBe(0);
    expect((await store.read(workspace.id)).journals.get(event)?.status).toBe('posted');
  }
  async function capture(transactionId: string, reference: string, amountMinor: number, feeMinor = 0, customerFeeMinor = 0) {
    return repo.createPayment({
      workspaceId: workspace.id,
      invoiceId: randomUUID(),
      customerId: randomUUID(),
      provider: 'paystack',
      method: 'paystack',
      status: 'succeeded',
      paymentDate: '2026-01-06',
      providerTransactionId: transactionId,
      reference,
      currency: 'NGN',
      amountMinor,
      feeMinor,
      metadata: { gatewayCapture: { chargedMinor: amountMinor + customerFeeMinor, customerFeeMinor } },
    });
  }
  return { id: workspace.id, workspace, actor, settlements, accounting, repo, capture, post, save };
}
it('rechecks references and clearing postings across invoices without recording cash a second time', async () => {
  const { id, workspace, settlements, accounting, repo, capture, post, save } = await fixture();
  const report = input(paystackReport());
  const [first, second] = await Promise.all([save(report), save(report)]);
  expect(second.id).toBe(first.id);
  const review = () => settlements.detail(id, first.id);
  expect((await review()).lines.every(l => l.issues.includes('No payment found'))).toBe(true);
  const a = await capture('71', 'SALE-A', 10000, 0, 100);
  const b = await capture('72', 'SALE-B', 15400, 400);
  expect((await review()).lines[0]?.issues).toContain('No matching posted clearing journal');
  await post(a.id, 10000);
  await post(b.id, 15000);
  const result = await review();
  expect(result).toMatchObject({ differenceMinor: 0, customerFeeMinor: 100, merchantFeeMinor: 400, unclassifiedFeeMinor: 0, issues: [] });
  expect(result.lines.map(l => l.invoiceId).sort()).toEqual([a.invoiceId, b.invoiceId].sort());
  expect(result.lines.every(l => l.journals.length === 1 && !l.issues.length)).toBe(true);
  const retry = paystackReport();
  retry.transactions.reverse();
  expect((await save(input(retry))).id).toBe(first.id);
  expect(await settlements.list(id, 1)).toHaveLength(1);
  expect(await repo.listPayments(id)).toHaveLength(2);
  expect((await accounting.journals(workspace, 1)).total).toBe(2);
});
it('links a later partial refund to its own processed intent and credit journal, even when the original payment is in an earlier report', async () => {
  const { id, settlements, repo, capture, post, save } = await fixture();
  const payment = await capture('71', 'SALE-A', 10000, 0, 100);
  await post(payment.id, 10000);
  const first = await save(input(paystackReport()));
  const refund = {
    settlement: {
      ...paystackReport().settlement,
      id: 503,
      settlement_date: '2026-02-07',
      total_processed: 0,
      total_fees: 0,
      total_amount: 0,
      effective_amount: -1500,
      refunds: [{ id: 'R1', transaction_id: 71, reference: 'SALE-A', currency: 'NGN', amount: 1500 }],
    },
    transactions: [],
  };
  const saved = await save(input(refund));
  const review = () => settlements.detail(id, saved.id);
  expect((await review()).lines[0]?.issues).toContain('Verify processed refund ID and amount');
  await repo.updatePayment(id, payment.id, {
    status: 'partially_refunded',
    refundedMinor: 1500,
    metadata: { ...payment.metadata, refundIntents: { intent: { status: 'processed', amountMinor: 1500, providerRefundId: 'R1' } } },
  });
  await post(payment.id, -1500);
  expect((await review()).lines[0]).toMatchObject({ paymentId: payment.id, issues: [] });
  expect((await settlements.detail(id, first.id)).lines.find(l => l.transactionId === '71')?.issues).toEqual([]);
  refund.settlement.id++;
  expect((await settlements.preview(id, input(refund))).lines[0]?.issues.join()).toContain('Duplicate');
  expect(await repo.listPayments(id)).toHaveLength(1);
});
it('keeps duplicates, conflicting references, unknown fees and provider boundaries visible', async () => {
  const { id, settlements, capture, save } = await fixture();
  const r = paystackReport();
  await capture('71', 'SALE-B', 10000);
  await capture('72', 'SALE-A', 15400);
  const first = await save(input(r));
  const rows = (await settlements.detail(id, first.id)).lines;
  expect(rows.every(l => !l.paymentId && l.issues.includes('Ambiguous payment references'))).toBe(true);
  r.settlement.id++;
  r.transactions[1]!.reference = 'SALE-A';
  const duplicate = await settlements.preview(id, input(r));
  expect(duplicate.lines.every(l => l.issues.join().includes('Duplicate'))).toBe(true);
  const f = flutterwaveReport();
  f.data.transactions[0]!.id = 71;
  f.data.transactions[0]!.tx_ref = 'SALE-A';
  const flw = await settlements.preview(id, input(f, 'flutterwave'));
  expect(flw.lines[0]?.issues).toEqual(['No payment found']);
  expect(flw.unclassifiedFeeMinor).toBe(30);
});
it('separates workspaces, rejects conflicting replays and retains void history', async () => {
  const { id, actor, settlements, save } = await fixture();
  const other = randomUUID(),
    report = paystackReport();
  const first = await save(input(report));
  expect(await settlements.list(other, 1)).toHaveLength(0);
  await expect(settlements.detail(other, first.id)).rejects.toMatchObject({ status: 404 });
  await expect(settlements.void(other, first.id, actor, 'void')).rejects.toMatchObject({ status: 409 });
  report.transactions[0]!.reference = 'changed';
  await expect(save(input(report))).rejects.toMatchObject({ status: 409 });
  await settlements.void(id, first.id, actor, 'Incorrect file');
  await expect(save(input(paystackReport()))).rejects.toMatchObject({ status: 409 });
  const next = await save(input(report));
  expect(next.id).not.toBe(first.id);
  expect((await settlements.detail(id, first.id)).saved?.voided?.reason).toBe('Incorrect file');
  expect((await settlements.detail(id, next.id)).lines.some(l => l.issues.join().includes('Duplicate'))).toBe(false);
});
it('guards raw precision, large identifiers, currency, status, unsupported deductions and incomplete pages', () => {
  const raw = input(flutterwaveReport(), 'flutterwave');
  expect(parseSettlement({ ...raw, json: raw.json.replace('"id":73', '"id":9876543210123456789') }).lines[0]?.transactionId).toBe('9876543210123456789');
  for (const json of [
    raw.json.replace('"15.50"', '15.50000000000000001'),
    raw.json.replace('completed', 'pending'),
    raw.json.replace('USD', 'NGN'),
    raw.json.replace('transaction_count":1', 'transaction_count":2'),
    raw.json.replace('15.15', '15.123'),
    '[',
    ' '.repeat(1048577),
  ]) {
    expect(() => parseSettlement({ ...raw, json })).toThrow();
  }
  const p = input(paystackReport());
  for (const json of [p.json.replace('10100', '10100.1'), p.json.replace('null', '{"unknown":3}'), p.json.replace('25500', '15500')]) {
    expect(() => parseSettlement({ ...p, json })).toThrow();
  }
});
it('checks authorization, fingerprints, net differences and redaction through the API', async () => {
  const app = createApp({ env: loadEnv({ NODE_ENV: 'test' }) });
  const setup = await app.request('/api/v1/auth/setup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      adminName: 'Test Owner',
      adminEmail: 'owner@example.test',
      password: 'StrongPassword1!',
      timezone: 'UTC',
      defaultCurrency: 'NGN',
      workspaceName: 'Test Studio',
    }),
  });
  const cookie = setup.headers.get('set-cookie')!.split(';')[0]!;
  const root = '/api/v1/accounting/settlements';
  const post = (path: string, body: unknown) =>
    app.request(root + path, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const report = paystackReport();
  Object.assign(report.transactions[0]!, { customer: { email: 'private@example.test' } });
  report.settlement.effective_amount = 24000;
  const preview = await (await post('/preview', input(report))).json();
  expect(preview.differenceMinor).toBe(1000);
  expect(JSON.stringify(preview)).not.toContain('private@example.test');
  expect((await post('', { ...input(report), fingerprint: preview.fingerprint })).status).toBe(400);
  report.settlement.effective_amount = 25000;
  expect((await post('', { ...input(report), fingerprint: preview.fingerprint })).status).toBe(409);
  const scopes = ['accounting:read', 'accounting:reconcile', 'payments:read'];
  for (const skip of [...scopes, 'none']) {
    const key = await app.request('/api/v1/api-keys', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Gateway ' + skip, scopes: scopes.filter(scope => scope !== skip), rateLimitPerMin: 10 }),
    });
    const headers = { authorization: 'Bearer ' + (await key.json()).plainTextKey, 'content-type': 'application/json' };
    const status = skip === 'none' ? 200 : 403;
    expect((await app.request(root, { headers })).status).toBe(status);
    expect((await app.request(root + '/preview', { headers, method: 'POST', body: JSON.stringify(input(report)) })).status).toBe(status);
  }
});

it('allocates Flutterwave customer and merchant fees from verified charges and keeps incomplete refunds visible', async () => {
  const { id, repo, save, settlements } = await fixture();
  const report = flutterwaveReport();
  report.data.refund = '1.25';
  report.data.net_amount = '13.90';
  await repo.createPayment({
    workspaceId: id,
    invoiceId: randomUUID(),
    customerId: randomUUID(),
    provider: 'flutterwave',
    method: 'flutterwave',
    status: 'succeeded',
    paymentDate: '2026-01-06',
    providerTransactionId: '73',
    reference: 'SALE-C',
    currency: 'USD',
    amountMinor: 1540,
    feeMinor: 20,
    metadata: { gatewayCapture: { chargedMinor: 1550, customerFeeMinor: 10 } },
  });
  const row = await save(input(report, 'flutterwave'));
  const review = await settlements.detail(id, row.id);
  expect(review).toMatchObject({ customerFeeMinor: 10, merchantFeeMinor: 20, unclassifiedFeeMinor: 0, refundMinor: 125, netMinor: 1390, differenceMinor: 0 });
  expect(review.issues.join()).toContain('refund total');
  expect(review.lines[0]?.issues).toEqual(['No matching posted clearing journal']);
  expect(review.bankLines).toEqual([]);
});
it('queues missing references and every instance of an internally duplicated charge', async () => {
  const { id, settlements } = await fixture();
  const report = paystackReport();
  report.transactions[0].id = report.transactions[1].id;
  delete report.transactions[0].reference;
  const review = await settlements.preview(id, input(report));
  expect(review.lines.every(l => l.issues.join().includes('Duplicate movement'))).toBe(true);
  expect(review.lines.some(l => l.issues.join().includes('Missing processor'))).toBe(true);
});

it('accepts a Paystack list and all native transaction pages in any order and deduplicates the combined format', async () => {
  const { save, id, settlements } = await fixture();
  const { summary, pages } = paystackPages();
  const native = { ...input(summary), payoutId: '501', pages: pages.reverse().map(p => JSON.stringify(p)) };
  expect(parseSettlement(native)).toEqual(parseSettlement(input(paystackReport())));
  const saved = await save(native);
  expect((await save(input(paystackReport()))).id).toBe(saved.id);
  expect(await settlements.list(id, 1)).toHaveLength(1);
});
it('rejects incomplete, unrelated and duplicated Paystack response pages before comparing the net', () => {
  const { summary, pages } = paystackPages();
  const raw = (p = pages, s = summary, payoutId = '501') => ({ ...input(s), payoutId, pages: p.map(page => JSON.stringify(page)) });
  expect(() => parseSettlement(raw(pages, summary, '999'))).toThrow(/payout ID/i);
  expect(() => parseSettlement(raw([pages[0]]))).toThrow(/page/i);
  expect(() => parseSettlement(raw([pages[0], pages[0]]))).toThrow(/page/i);
  pages[1].meta.total = 4;
  expect(() => parseSettlement(raw())).toThrow(/page/i);
  pages[1].meta.total = 2;
  pages[0].data[0].settlement_id = 502;
  expect(() => parseSettlement(raw())).toThrow(/payout/i);
  pages[0].data[0].settlement_id = 501;
  pages[0].data[0].domain = 'test';
  summary.data[1].domain = 'live';
  expect(() => parseSettlement(raw())).toThrow(/domain/i);
  expect(() => parseSettlement({ ...raw(), pages: [...raw().pages, ' '.repeat(1048576)] })).toThrow(/1 MiB/);
});
it('merges Flutterwave detail pages, flags missing processing dates, and rejects inconsistent or repeated pages', async () => {
  const { settlements, id, save } = await fixture();
  const [first, second] = flutterwavePages();
  const report = () => ({ ...input(first, 'flutterwave'), pages: [JSON.stringify(second)] });
  const saved = await save(report());
  const result = await settlements.detail(id, saved.id);
  expect(result).toMatchObject({ date: '2026-01-12', dateBasis: 'due', grossMinor: 3100, netMinor: 3030, differenceMinor: 0, bankLines: [] });
  expect(result.issues.join()).toMatch(/due date/i);
  expect(() => parseSettlement({ ...report(), pages: [JSON.stringify(first)] })).toThrow(/repeat/i);
  second.data.id++;
  expect(() => parseSettlement(report())).toThrow(/same payout/i);
  second.data.id--;
  second.data.net_amount = '30.20';
  expect(() => parseSettlement(report())).toThrow(/same payout/i);
  first.data.processed_date = 'invalid';
  expect(() => parseSettlement(input({ ...first, data: { ...first.data, transaction_count: 1 } }, 'flutterwave'))).toThrow(/date/i);
});

it('totals active payouts by gateway and currency across pages without double counting replays or voids', async () => {
  const { id, actor, save, settlements } = await fixture();
  const report = paystackReport();
  const original = await save(input(report));
  await save(input(report));
  const usd = flutterwaveReport();
  await save(input(usd, 'flutterwave'));
  report.settlement.currency = 'USD';
  report.settlement.id++;
  report.transactions.forEach((t: { id: number; reference: string; currency: string }) => {
    t.currency = 'USD';
    t.id += 10;
    t.reference += '-US';
  });
  await save(input(report));
  expect(await settlements.totals(id)).toHaveLength(3);
  expect(await settlements.totals(randomUUID())).toEqual([]);
  await settlements.void(id, original.id, actor, 'Correction');
  expect(await settlements.totals(id)).toEqual([
    { provider: 'flutterwave', currency: 'USD', payouts: 1, grossMinor: 1550, feesMinor: 30, refundMinor: 0, adjustmentMinor: -5, netMinor: 1515 },
    { provider: 'paystack', currency: 'USD', payouts: 1, grossMinor: 25500, feesMinor: 500, refundMinor: 0, adjustmentMinor: 0, netMinor: 25000 },
  ]);
});

it('posts a reviewed net payout once, and requires reversal before voiding', async () => {
  const { id, actor, workspace, settlements, accounting, capture, post, save } = await fixture();
  const saved = await save(input(paystackReport()));
  const a = await capture('71', 'SALE-A', 10000, 0, 100);
  const b = await capture('72', 'SALE-B', 15400, 400);
  await post(a.id, 10000);
  await post(b.id, 15000);
  const transfer = (await settlements.detail(id, saved.id)).transfer!;
  await expect(settlements.transfer(id, saved.id, actor, 'stale')).rejects.toThrow(/Recheck/);
  const record = () => settlements.transfer(id, saved.id, actor, transfer.token);
  const [first, retry] = await Promise.all([record(), record()]);
  expect(first).toEqual(retry);
  expect((await accounting.journals(workspace, 1)).total).toBe(3);
  const bank = async () => (await accounting.chart(workspace, '2026-01-31')).accounts.find(a => a.id === transfer.bankId)?.balanceMinor;
  expect(await bank()).toBe(25000);
  await expect(settlements.void(id, saved.id, actor, 'Correction')).rejects.toThrow(/Reverse/);
  await accounting.reverse(workspace, actor, saved.id, '2026-01-31', 'Correction');
  await expect(record()).rejects.toThrow(/reversed/);
  expect(await bank()).toBe(0);
  await settlements.void(id, saved.id, actor, 'Correction');
});

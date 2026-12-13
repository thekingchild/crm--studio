import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { createDb, type DbClient } from '@crm-studio/db';
import type { CustomerStatementDto } from '@crm-studio/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';

const cookie = (r: Response) => r.headers.get('set-cookie')!.split(';')[0]!;
async function verify(db?: DbClient) {
  const env = loadEnv({ NODE_ENV: 'test', STORAGE_LOCAL_DIR: await mkdtemp('/tmp/por02-'), ENCRYPTION_KEY: randomUUID() });
  const app = createApp({ env, db, pdfRenderer: async ({ html }) => Buffer.from(html) });
  let owner = '';
  const call = async (path: string, body?: unknown, token = owner, status = 200, method = body ? 'POST' : 'GET') => {
    const r = await app.request('/api/v1/' + path, { method, headers: { cookie: token, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    expect(r.status, path + ' ' + (r.ok ? '' : await r.clone().text())).toBe(status);
    return r;
  };
  const password = 'StrongPassword1!';
  owner = cookie(
    await call(
      'auth/setup',
      { workspaceName: 'Portal', defaultCurrency: 'NGN', timezone: 'UTC', adminName: 'Owner', adminEmail: 'owner@example.test', password },
      '',
      201,
    ),
  );
  const create = async (path: string, body: unknown) => (await call(path, body, owner, 201)).json();
  const { customer } = await create('customers', { companyName: 'Studio', currency: 'NGN' });
  const { contact } = await create('customers/' + customer.id + '/contacts', { firstName: 'Reader', email: 'reader@example.test' });
  let client = '';
  const access = (permissions: Record<string, boolean>) =>
    call('contacts/' + contact.id + '/portal', { portalEnabled: true, permissions, ...(!client ? { password } : {}) }, owner, 200, 'PUT');
  await access({ invoices: true, credit_notes: true, documents: true });
  client = cookie(await call('portal/auth/login', { email: contact.email, password }, ''));
  const get = (path: string, status = 200) => call(path, undefined, client, status);
  const issue = async (currency = 'NGN', status = 'sent') =>
    (
      await create('invoices', {
        customerId: customer.id,
        currency,
        exchangeRateMicros: 1000000,
        issueDate: '2024-01-01',
        dueDate: '2024-01-31',
        status,
        items: [{ name: 'Design', quantity: 1, unitPriceMinor: 10000 }],
      })
    ).invoice;
  const invoice = await issue();
  const usd = await issue('USD');
  const draft = await issue('EUR', 'draft');
  const paymentDate = '2024-02-01';
  const batch = await create('payments/lump-sum', {
    customerId: customer.id,
    method: 'cash',
    totalAmountMinor: 8000,
    currency: 'NGN',
    paymentDate,
    allocations: [{ invoiceId: invoice.id, amountMinor: 6000 }],
    createCreditForOverpayment: true,
  });
  const payment = batch.payments[0];
  const credit = batch.overpaymentCreditNote;
  await call('payments/' + payment.id + '/refund', { amountMinor: 1500, reason: 'staff-only reason' });
  await create('credit-notes/' + credit.id + '/refund', { amountMinor: 500, paymentMode: 'cash', refundDate: '2024-03-01' });
  await create('credit-notes/' + credit.id + '/apply', { invoiceId: invoice.id, amountMinor: 1000, notes: 'private allocation' });
  const invPath = 'public/invoice/portal-' + invoice.id;
  await call(invPath + '/pay/offline', { method: 'bank_transfer', amountMinor: 900, reference: 'PENDING', payerName: 'Example' }, client, 201);
  const statement = async (from: string, to: string, currency = 'NGN') => {
    const path = 'statement?currency=' + currency + '&from=' + from + '&to=' + to;
    const staff = (await (await call('customers/' + customer.id + '/' + path)).json()).statement;
    const portal = (await (await get('portal/' + path)).json()).statement as CustomerStatementDto;
    expect({ ...portal, generatedAt: '' }).toEqual({ ...staff, generatedAt: '' });
    return portal;
  };
  const feb = await statement('2024-02-01', '2024-02-29');
  expect(feb.availableCurrencies.sort()).toEqual(['NGN', 'USD']);
  expect(feb).toMatchObject({
    openingBalanceMinor: 10000,
    paymentsMinor: 6000,
    creditsIssuedMinor: 2000,
    refundsMinor: 0,
    closingBalanceMinor: 2000,
    aging: { totalOutstandingMinor: 4000 },
  });
  const all = await statement('2024-01-01', '2099-12-31');
  expect(all).toMatchObject({
    paymentsMinor: 4500,
    paidMinor: 6000,
    pendingMinor: 900,
    creditsIssuedMinor: 2000,
    refundsMinor: 500,
    totalRefundedMinor: 2000,
    closingBalanceMinor: 4000,
    aging: { totalOutstandingMinor: 4500 },
  });
  expect(all.entries.map(e => e.kind)).toEqual(['invoice', 'payment', 'credit_note', 'credit_refund', 'payment_refund']);
  expect(all.entries[4]).toMatchObject({ invoiceId: invoice.id, paymentId: payment.id, debitMinor: 1500 });
  expect(all.entries[3]).toMatchObject({ creditNoteId: credit.id });
  expect(await statement('2024-03-01', '2099-12-31')).toMatchObject({
    openingBalanceMinor: 2000,
    paidMinor: 0,
    totalRefundedMinor: 2000,
    closingBalanceMinor: 4000,
  });
  expect(await statement('2024-01-01', '2099-12-31', 'USD')).toMatchObject({ closingBalanceMinor: 10000, paymentsMinor: 0, refundsMinor: 0 });
  const data = await (await get('portal/invoices')).json();
  expect(data.balances).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ currency: 'NGN', outstandingMinor: 4500, paidMinor: 6000, pendingMinor: 900, refundedMinor: 2000, availableCreditMinor: 500 }),
      expect.objectContaining({ currency: 'USD', outstandingMinor: 10000, paidMinor: 0, pendingMinor: 0, refundedMinor: 0 }),
    ]),
  );
  expect(data.balances).toHaveLength(2);
  for (const secret of [invoice.publicToken, credit.publicToken, draft.id, 'staff-only reason', 'private allocation'])
    expect(JSON.stringify(data)).not.toContain(secret);
  const dash = await (await get('portal/dashboard')).json();
  expect(dash.summary.outstandingBalanceMinor).toBe(4500);
  const receipt = invPath + '/payments/' + payment.id + '/receipt';
  const creditPath = 'public/credit-note/portal-' + credit.id;
  const statementPath = 'portal/statement/pdf?from=2024-01-01&to=2099-12-31&currency=NGN';
  const downloads = [invPath + '/pdf', receipt, receipt + '/html', receipt + '/pdf', creditPath + '/pdf', statementPath, 'portal/statement/html'];
  for (const path of downloads) {
    const response = await get(path);
    expect(await response.text()).not.toContain(invoice.publicToken);
  }
  await call('auth/profile', { prefs: { locale: 'fr-FR', dateFormat: 'DD/MM/YYYY' }, timezone: 'Africa/Lagos' }, owner, 200, 'PATCH');
  const staffPath = 'customers/' + customer.id + '/statement';
  const period = '?from=2024-01-01&to=2099-12-31&currency=NGN';
  const localized = (await (await call(staffPath + period)).json()).statement as CustomerStatementDto;
  expect(localized).toEqual({
    ...all,
    generatedAt: localized.generatedAt,
    entries: all.entries.map((entry, index) => ({ ...entry, description: localized.entries[index]!.description })),
  });
  expect(localized.entries.some(entry => entry.description.startsWith('Facture '))).toBe(true);
  for (const suffix of ['/html', '/pdf']) {
    const document = await (await call(staffPath + suffix + period)).text();
    expect(document).toContain('RELEVÉ DE COMPTE');
    expect(document).toContain('01/01/2024');
    expect(document).toContain('40,00\u00a0₦');
    expect(document).toContain(all.entries[0]!.reference);
  }
  expect(await (await get(statementPath)).text()).toContain('Payment Refund');
  await call('auth/profile', { prefs: { locale: 'en-US' } }, owner, 200, 'PATCH');
  await get(receipt.replace(invoice.id, usd.id), 404);
  await get('public/invoice/portal-' + draft.id + '/pdf', 404);
  await access({ invoices: true, credit_notes: true });
  for (const path of downloads) await get(path, 403);
  expect(await (await get(invPath)).text()).not.toContain('/receipt/pdf');
  await get('portal/statement?from=2024-01-02&to=2024-01-01', 400);
  await access({ invoices: true, documents: true });
  await get('portal/statement', 403);
  await get(creditPath + '/pdf', 403);
  expect(await (await get(invPath)).text()).not.toContain(credit.id);
  const restricted = await (await get('portal/invoices')).json();
  expect(JSON.stringify(restricted)).not.toContain(credit.id);
  expect(restricted.balances.find((row: { currency: string }) => row.currency === 'NGN')).toMatchObject({ refundedMinor: 1500, availableCreditMinor: 0 });
  await access({ credit_notes: true, documents: true });
  await get(receipt + '/pdf', 403);
  await get('portal/invoices', 403);
  expect(await (await get('portal/credit-notes')).text()).not.toContain(invoice.id);
  expect(await (await get(creditPath)).text()).not.toContain(invoice.id);
  await access({ invoices: true, credit_notes: true, documents: true });
  const pending = data.payments.find((p: { reference: string }) => p.reference === 'PENDING');
  await call('payments/' + pending.id + '/reject', { reason: 'Not received' });
  const remainder = { amountMinor: 4500, requestId: randomUUID(), reason: 'Return remaining payment' };
  for (let i = 0; i < 2; i++) await call('payments/' + payment.id + '/refund', remainder);
  const reversed = await statement('2024-01-01', '2099-12-31');
  expect(reversed).toMatchObject({
    paidMinor: 6000,
    paymentsMinor: 0,
    totalRefundedMinor: 6500,
    pendingMinor: 0,
    closingBalanceMinor: 8500,
    aging: { totalOutstandingMinor: 9000 },
  });
  expect(reversed.entries.filter(e => e.kind === 'payment_refund')).toHaveLength(2);
  await get(receipt + '/pdf');
  await get(invPath + '/payments/' + pending.id + '/receipt/pdf', 404);
}
it('reconciles portal and staff statements and checks every billing download', () => verify(), 30000);
const url = process.env.PORTAL_BILLING_TEST_DATABASE_URL;
it.skipIf(!url)(
  'reconciles portal billing in PostgreSQL',
  async () => {
    const { db, queryClient } = createDb(url!);
    try {
      await verify(db);
    } finally {
      await queryClient.end();
    }
  },
  60000,
);

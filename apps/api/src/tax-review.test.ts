import { expect, it } from 'vitest';
import { sampleTaxReview } from '@crm-studio/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { MemoryTaxReviewStore } from './services/tax-review.js';

async function fixture() {
  const app = createApp({ env: loadEnv({ NODE_ENV: 'test' }) });
  const path = 'accounting/tax-reviews';
  let cookie = '';
  async function send(url: string, body?: unknown, status = 200, auth = cookie) {
    const res = await app.request('/api/v1/' + url, {
      method: body ? 'POST' : 'GET',
      headers: { cookie: auth, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    expect(res.status, JSON.stringify(data).slice(0, 240)).toBe(status);
    return { data, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '' };
  }
  cookie = (
    await send(
      'auth/setup',
      {
        workspaceName: 'Tax test',
        adminName: 'Owner',
        adminEmail: 'owner@example.test',
        password: 'StrongPassword1!',
        timezone: 'Africa/Lagos',
        defaultCurrency: 'NGN',
      },
      201,
    )
  ).cookie;
  const payload = { input: sampleTaxReview, requestId: crypto.randomUUID(), baseVersion: 0 };
  await send(path, undefined, 401, '');
  const roles = (await send('roles')).data.roles as { key: string; id: string }[];
  return { app, path, cookie, send, payload, roles };
}
it('keeps tax examples isolated, versioned and idempotent without changing invoice rates or ledger balances', async () => {
  const { path, send, payload, roles } = await fixture();
  const email = 'guest@example.test';
  const invite = await send('members/invite', { name: 'Guest', email, roleId: roles.find(r => r.key === 'guest')!.id }, 201);
  const guest = (await send('auth/login', { email, password: invite.data.temporaryPassword }, 200, '')).cookie;
  await send(path, undefined, 403, guest);
  await send(path, payload, 403, guest);
  const before = (await send('billing/taxes')).data;
  expect((await send(path)).data).toMatchObject({ latest: 0, postingEnabled: false, review: null });
  await send(path, { ...payload, input: { ...sampleTaxReview, vatAccount: '1300' } }, 400);
  await send(path, { ...payload, postingEnabled: true }, 400);
  const [a, b] = await Promise.all([send(path, payload, 201), send(path, payload, 201)]);
  expect(a.data).toEqual(b.data);
  expect(a.data.review.result.balanceMinor).toBe(12250000);
  await send(path, { ...payload, requestId: crypto.randomUUID() }, 409);
  await send(path, { ...payload, baseVersion: 1 }, 409);
  await send(path, { baseVersion: 1, input: { ...sampleTaxReview, reverse: true }, requestId: crypto.randomUUID() }, 201);
  expect((await send(path)).data.review.result.balanceMinor).toBe(24500000);
  expect((await send(path + '?version=1')).data.review).toEqual(a.data.review);
  await send(path + '?version=3', undefined, 404);
  expect((await send('billing/taxes')).data).toEqual(before);
  expect((await send('accounting/accounts')).data.accounts.every((r: { balanceMinor: number }) => !r.balanceMinor)).toBe(true);
  const store = new MemoryTaxReviewStore();
  await store.append('one', a.data.review);
  expect(await store.get('two')).toBeUndefined();
});

it('requires independent approval and preserves gross balances through withholding, certificates, reversal and credit', async () => {
  const { app, path, cookie, send, payload, roles } = await fixture();
  const { customer } = (await send('customers', { companyName: 'Tax Client', currency: 'NGN' }, 201)).data;
  const body = {
    customerId: customer.id,
    requestId: crypto.randomUUID(),
    version: 1,
    issueDate: '2026-04-01',
    dueDate: '2026-04-30',
    notes: '',
    lines: [sampleTaxReview.lines[0]],
  };
  const create = 'billing/tax-invoices';
  await send(path, payload, 201);
  await send(create, body, 409);
  const decide = (action: string, revision: number, status = 200, auth = cookie) =>
    send(path + '/control', { version: 1, action, revision, reason: 'Tested mapping' }, status, auth);
  await decide('submit', 0);
  await decide('approve', 1, 403);
  await decide('enable', 1, 409);
  const email = 'second@example.test';
  const invite = await send('members/invite', { name: 'Reviewer', email, roleId: roles.find(r => r.key === 'admin')!.id }, 201);
  const second = (await send('auth/login', { email, password: invite.data.temporaryPassword }, 200, '')).cookie;
  await decide('approve', 1, 200, second);
  await send(create, body, 409);
  await decide('enable', 1, 409);
  await decide('enable', 2);
  await send(create, { ...body, version: 2 }, 409);
  const { invoice } = (await send(create, body, 201)).data;
  expect(invoice.totalMinor).toBe(10750000);
  const publicUrl = 'public/invoice/' + invoice.publicToken;
  const publicInvoice = (await send(publicUrl + '?track=0', undefined, 200, '')).data;
  expect(publicInvoice.invoice.liveTax).toBeUndefined();
  expect(publicInvoice.paymentOptions.allowOfflineProof).toBe(false);
  await send(create, { ...body, requestId: crypto.randomUUID(), issueDate: '2025-01-01' }, 400);
  await send(create, body, 409);
  await decide('disable', 3);
  await send(create, { ...body, requestId: crypto.randomUUID() }, 409);
  const receipt = {
    invoiceId: invoice.id,
    method: 'bank_transfer',
    paymentDate: '2026-04-10',
    reference: 'WHT-1',
    amountMinor: 5125000,
    withheldMinor: 250000,
  };
  const pay = 'payments/manual';
  await send(pay, { ...receipt, withheldMinor: 0 }, 409);
  const first = (await send(pay, receipt, 201)).data;
  expect(first.invoice.balanceDueMinor).toBe(5375000);
  await send(pay, receipt, 409);
  const cert = { number: 'CERT-1', date: '2026-04-11' };
  const payment = 'payments/' + first.payment.id;
  await send(payment + '/certificate', cert);
  await send(payment + '/certificate', cert, 409);
  const publicReceipt = (await send(publicUrl + '/payments/' + first.payment.id + '/receipt', undefined, 200, '')).data;
  expect(publicReceipt.payment.withheldMinor).toBe(250000);
  expect(JSON.stringify(publicReceipt)).not.toContain('CERT-1');
  const html = await app.request('/api/v1/' + publicUrl + '/payments/' + first.payment.id + '/receipt/html');
  expect(await html.text()).toContain('Withheld at source');
  const secondPay = (await send(pay, { ...receipt, reference: 'WHT-2' }, 201)).data;
  expect(secondPay.invoice.balanceDueMinor).toBe(0);
  await send('payments/' + secondPay.payment.id + '/certificate', cert, 409);
  async function balances() {
    const rows = (await send('accounting/accounts?asOf=2099-12-31')).data.accounts;
    return Object.fromEntries(rows.map((r: { systemKey: string; balanceMinor: number }) => [r.systemKey, r.balanceMinor]));
  }
  expect(await balances()).toMatchObject({ taxPayable: -750000, taxReceivable: 500000, bank: 10250000, receivable: 0 });
  const refund = { requestId: crypto.randomUUID(), amountMinor: 5125000, reason: 'Undo bank posting' };
  await send(payment + '/refund', { ...refund, amountMinor: 10 }, 409);
  await send(payment + '/refund', refund);
  expect(await balances()).toMatchObject({ taxPayable: -750000, taxReceivable: 250000, bank: 5125000, receivable: 5375000 });
  const credit = { requestId: crypto.randomUUID(), invoiceId: invoice.id, creditBps: 5000, issueDate: '2026-12-12', reason: 'Half returned' };
  const { creditNote } = (await send('billing/tax-credits', credit, 201)).data;
  expect(creditNote.totalMinor).toBe(5375000);
  expect(await balances()).toMatchObject({ taxPayable: -375000 });
  const applied = await send('credit-notes/' + creditNote.id + '/apply', { invoiceId: invoice.id, amountMinor: 5375000 }, 201);
  expect(applied.data.invoice.balanceDueMinor).toBe(0);
  expect(await balances()).toMatchObject({ receivable: 0, customerCredit: 0 });
  expect((await send('accounting/postings/pending')).data.postings).toEqual([]);
  const range = '?from=2026-01-01&to=2099-12-31';
  const summary = (await send('reports/tax-summary' + range)).data.report;
  expect(summary.totals).toMatchObject({ taxableSalesMinor: 5000000, standardTaxMinor: 375000, withholdingTaxMinor: 250000, netTaxMinor: 375000 });
  const statement = (await send('customers/' + customer.id + '/statement' + range)).data.statement;
  expect(statement).toMatchObject({ closingBalanceMinor: 0, paymentsMinor: 5375000, creditsIssuedMinor: 5375000 });
});

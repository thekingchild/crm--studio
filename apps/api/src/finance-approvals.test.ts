import { expect, it } from 'vitest';
import type { FinanceRequest } from '@crm-studio/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';

it('separates discounts, credit issuance and refunds and consumes each exact approval once', async () => {
  const app = createApp({ env: loadEnv({ NODE_ENV: 'test', ENCRYPTION_KEY: 'test-enterprise-upgrades-key-32b' }) });
  const cookie = (r: Response) => r.headers.get('set-cookie')?.split(';')[0] ?? '';
  const request = async (path: string, method = 'GET', data?: unknown, session = owner, expected = 200) => {
    const res = await app.request('/api/v1/' + path, { method, headers: { 'content-type': 'application/json', cookie: session }, body: JSON.stringify(data) });
    expect(res.status, await res.clone().text()).toBe(expected);
    return res;
  };
  const owner: string = cookie(
    await request(
      'auth/setup',
      'POST',
      {
        workspaceName: 'Expense Lab',
        defaultCurrency: 'NGN',
        timezone: 'UTC',
        adminName: 'Owner',
        adminEmail: 'owner@example.test',
        password: 'StrongPassword1!',
      },
      '',
      201,
    ),
  );
  const { roles } = (await (await request('roles')).json()) as { roles: { key: string; id: string }[] };
  const roleId = roles.find(r => r.key === 'admin')!.id;
  async function invite(name: string, assignedRole = roleId) {
    const email = name + '@example.test';
    const { member, temporaryPassword } = (await (await request('members/invite', 'POST', { email, name, roleId: assignedRole }, owner, 201)).json()) as {
      member: { id: string };
      temporaryPassword: string;
    };
    return { id: member.id, session: cookie(await request('auth/login', 'POST', { email, password: temporaryPassword }, '')) };
  }

  const reviewer = await invite('Alice');
  const other = await invite('Bob');
  const { customer } = (await (await request('customers', 'POST', { companyName: 'Approval client', currency: 'NGN' }, owner, 201)).json()) as {
    customer: { id: string };
  };
  const base = 'finance-approvals';
  const rule = { version: 0, bands: [{ currency: 'NGN', fromMinor: 0, reviewHours: 24, steps: [{ kind: 'user', id: reviewer.id }] }] };
  const list = async () => ((await (await request(base, 'GET', undefined, reviewer.session)).json()) as { requests: FinanceRequest[] }).requests;
  const details = async (r: FinanceRequest) => (await request(base + '/' + r.id + '/details', 'GET', undefined, reviewer.session)).json();
  const decide = (r: FinanceRequest, who = reviewer.session, expected = 200) =>
    request(base + '/' + r.id + '/decision', 'POST', { decision: 'approve', token: r.approval.token }, who, expected);
  const pending = async () => (await list()).find(r => r.status === 'pending')!;
  await request(base + '/policies/credit', 'PUT', rule, reviewer.session, 403);
  await request(base + '/policies/credit', 'PUT', rule);
  const items = [{ name: 'Services', quantity: 1, unitPriceMinor: 10000 }];
  const doc = { customerId: customer.id, currency: 'NGN', items };
  const issue = (status = 409) => request('credit-notes', 'POST', doc, owner, status);
  await issue();
  await issue();
  expect(await list()).toHaveLength(1);
  const credit = await pending();
  expect(credit).toMatchObject({ action: 'credit', amountMinor: 10000, customerId: customer.id });
  expect(credit).not.toHaveProperty('command');
  expect(credit).not.toHaveProperty('details');
  const initial = await details(credit);
  expect(initial).toMatchObject({
    status: 'pending',
    details: { pricing: { subtotalMinor: 10000, lines: [{ name: 'Services', quantity: 1, unitPriceMinor: 10000, netMinor: 10000 }] } },
  });
  expect(initial).not.toHaveProperty('command');
  const memberRole = roles.find(r => r.key === 'member')!;
  const staff = await invite('Staff', memberRole.id);
  await request(base + '/' + credit.id + '/details', 'GET', undefined, staff.session, 404);
  await request(base + '/' + credit.id + '/details', 'GET', undefined, '', 401);
  await decide(credit, owner, 403);
  await decide(credit, other.session, 403);
  await decide(credit);
  await decide(credit, reviewer.session, 409);
  const race = await Promise.all(
    [1, 2].map(() =>
      app.request('/api/v1/credit-notes', { method: 'POST', headers: { cookie: owner, 'content-type': 'application/json' }, body: JSON.stringify(doc) }),
    ),
  );
  expect(race.map(r => r.status).sort()).toEqual([201, 409]);
  const { creditNote } = (await race.find(r => r.status === 201)!.json()) as { creditNote: { id: string } };
  const { invoice: target } = (await (await request('invoices', 'POST', { ...doc, status: 'sent' }, owner, 201)).json()) as { invoice: { id: string } };
  const batch = {
    customerId: customer.id,
    method: 'bank_transfer',
    totalAmountMinor: 12000,
    currency: 'NGN',
    paymentDate: '2026-03-01',
    allocations: [{ invoiceId: target.id, amountMinor: 10000 }],
    createCreditForOverpayment: true,
  };
  await request('payments/lump-sum', 'POST', batch, owner, 409);
  const excess = (await list()).find(r => r.operation === 'Overpayment credit')!;
  expect(excess.amountMinor).toBe(2000);
  expect(await details(excess)).toMatchObject({ details: { method: 'bank_transfer', allocations: [{ invoiceId: target.id, amountMinor: 10000 }] } });
  await decide(excess);
  await request('payments/lump-sum', 'POST', batch, owner, 201);
  await request(base + '/policies/refund', 'PUT', rule);
  const refund = (amountMinor: number, expected = 409) => request('credit-notes/' + creditNote.id + '/refund', 'POST', { amountMinor }, owner, expected);
  await refund(1000);
  const refundRequest = (await list()).find(r => r.action === 'refund')!;
  expect(await details(refundRequest)).toMatchObject({ details: { availableMinor: 10000 } });
  await decide(refundRequest);
  await refund(1001);
  await refund(1000, 201);
  await refund(1000);
  await request(base + '/policies/discount', 'PUT', rule);
  const { invoice } = (await (await request('invoices', 'POST', doc, owner, 201)).json()) as { invoice: { id: string } };
  const path = 'invoices/' + invoice.id;
  const discount = { items: [{ ...items[0], discountBps: 500 }], discountType: 'fixed', discountValue: 250 };
  await request(path, 'PATCH', { ...discount, internalNotes: 'private instructions' }, owner, 409);
  const first = (await list()).find(r => r.action === 'discount')!;
  expect(first.amountMinor).toBe(750);
  const submitted = await details(first);
  expect(submitted).toMatchObject({ details: { previousTotalMinor: 10000, pricing: { discountMinor: 250, lines: [{ netMinor: 9500 }] } } });
  expect(JSON.stringify(submitted)).not.toContain('private instructions');
  await decide(first);
  await request(path, 'PATCH', { notes: 'New document version' });
  expect(await details(first)).toMatchObject({ status: 'approved', details: (submitted as { details: unknown }).details });
  const stale = await app.request('/api/v1/' + path, {
    method: 'PATCH',
    headers: { cookie: owner, 'content-type': 'application/json', 'X-Finance-Approval': first.id },
    body: JSON.stringify({ ...discount, internalNotes: 'private instructions' }),
  });
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({ code: 'FINANCE_APPROVAL_CONFLICT' });
  await request(path, 'PATCH', discount, owner, 409);
  const fresh = (await list()).find(r => r.action === 'discount' && r.status === 'pending')!;
  expect(fresh.id).not.toBe(first.id);
  await decide(fresh);
  await request(path, 'PATCH', discount);
  const offer = {
    ...doc,
    status: 'sent',
    autoConvertToInvoice: true,
    discountType: 'fixed',
    discountValue: 100,
    items: [...items, { ...items[0], isOptional: true, isSelected: false }],
  };
  await request('estimates', 'POST', offer, owner, 409);
  await decide((await list()).find(r => r.operation === 'Create estimate')!);
  const { estimate } = (await (await request('estimates', 'POST', offer, owner, 201)).json()) as {
    estimate: { id: string; publicToken: string; items: { id: string }[] };
  };
  const accept = (selectedOptionalItemIds: string[], expected: number) =>
    request(
      'public/estimate/' + estimate.publicToken + '/accept',
      'POST',
      { signerName: 'Sample Client', signerEmail: 'client@example.test', signatureData: 'Sample Client', selectedOptionalItemIds },
      '',
      expected,
    );
  await accept([estimate.items[1]!.id], 409);
  expect(await (await accept([], 200)).json()).toMatchObject({ convertedInvoice: null, estimate: { status: 'accepted' } });
  const convert = 'estimates/' + estimate.id + '/convert';
  await request(convert, 'POST', {}, owner, 409);
  await decide((await list()).find(r => r.operation === 'Create invoice')!);
  await request(convert, 'POST', {}, owner, 201);
  const proposal = {
    customerId: customer.id,
    currency: 'NGN',
    title: 'Proposal discount',
    blocks: [{ id: 'prices', type: 'pricing_table', heading: 'Services', items: [{ ...items[0], id: 'service', discountBps: 1000 }] }],
  };
  await request('proposals', 'POST', proposal, owner, 409);
  const proposed = (await list()).find(r => r.operation === 'Create proposal')!;
  expect(proposed.amountMinor).toBe(1000);
  expect(await details(proposed)).toMatchObject({ details: { pricing: { lines: [{ name: 'Services', netMinor: 9000 }] } } });
  const due = async () =>
    ((await (await request('billing/recurring/run-due', 'POST', { asOfDate: '2026-06-01' })).json()) as { generated: unknown[] }).generated;
  await request(
    'billing/recurring',
    'POST',
    { ...doc, title: 'Subscription', nextRunDate: '2026-06-01', discountType: 'fixed', discountValue: 500 },
    owner,
    201,
  );
  expect(await due()).toHaveLength(0);
  expect(await due()).toHaveLength(0);
  const queued = (await list()).filter(r => r.operation === 'Recurring invoice');
  expect(queued).toHaveLength(1);
  expect(await details(queued[0]!)).toMatchObject({ details: { date: '2026-06-01', pricing: { discountMinor: 500 } } });
  await decide(queued[0]!);
  expect(await due()).toHaveLength(1);
  expect(await due()).toHaveLength(0);
  const { schedule } = (await (await request('billing/recurring', 'POST', { ...doc, title: 'New plan', nextRunDate: '2026-06-01' }, owner, 201)).json()) as {
    schedule: { id: string };
  };
  await request('billing/recurring/' + schedule.id, 'PATCH', { discountType: 'fixed', discountValue: 500 }, reviewer.session);
  expect(await due()).toHaveLength(0);
  const edited = (await list()).find(r => r.documentId === schedule.id)!;
  expect(edited.approval.submitterId).toBe(reviewer.id);
  await decide(edited, reviewer.session, 403);
  await request(base + '/policies/discount', 'PUT', { ...rule, version: 1 });
  await decide(edited, reviewer.session, 409);
  const audit = await (await request('security-audit/events?resource=finance')).json();
  expect(audit.events).toContainEqual(expect.objectContaining({ action: 'approval', after: expect.objectContaining({ decision: 'approve' }) }));
  expect(JSON.stringify(audit)).not.toContain(edited.approval.token);
});

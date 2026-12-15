import { expect, it } from 'vitest';
import type { ExpenseDto, PaymentDto, InvoiceDto, EstimateDto } from '@crm-studio/shared';
import { createDb, accountingEvents, eq } from '@crm-studio/db';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';

async function verifyCorrections(url?: string) {
  const connection = url ? createDb(url) : undefined;
  try {
    const app = createApp({ env: loadEnv({ NODE_ENV: 'test' }), db: connection?.db });
    const cookie = (r: Response) => r.headers.get('set-cookie')?.split(';')[0] ?? '';
    let owner = '';
    async function request(path: string, method = 'GET', input?: unknown, expected = 200, session = owner) {
      const res = await app.request('/api/v1/' + path, {
        method,
        headers: { cookie: session, 'content-type': 'application/json' },
        body: JSON.stringify(input),
      });
      expect(res.status, path + ' ' + (await res.clone().text())).toBe(expected);
      return res;
    }
    owner = cookie(
      await request(
        'auth/setup',
        'POST',
        {
          workspaceName: 'Corrections',
          adminName: 'Book Keeper',
          adminEmail: 'keeper@example.test',
          password: 'StrongPassword1!',
          timezone: 'UTC',
          defaultCurrency: 'NGN',
        },
        201,
      ),
    );
    const { roles } = (await (await request('roles')).json()) as { roles: { key: string; id: string }[] };
    const email = 'reader@example.test';
    const { temporaryPassword } = (await (
      await request('members/invite', 'POST', { email, name: 'Reader', roleId: roles.find(r => r.key === 'member')!.id }, 201)
    ).json()) as { temporaryPassword: string };
    const member = cookie(await request('auth/login', 'POST', { email, password: temporaryPassword }, 200, ''));
    const { customer } = (await (await request('customers', 'POST', { companyName: 'Sample Studio', currency: 'NGN' }, 201)).json()) as {
      customer: { id: string };
    };
    const doc = {
      customerId: customer.id,
      currency: 'NGN',
      issueDate: '2026-12-01',
      status: 'sent',
      items: [{ name: 'Design', quantity: 1, unit: 'day', unitPriceMinor: 10000 }],
    };
    const { invoice } = (await (await request('invoices', 'POST', doc, 201)).json()) as { invoice: InvoiceDto };
    const path = 'invoices/' + invoice.id;
    const balance = async () => ((await (await request(path)).json()) as { invoice: InvoiceDto }).invoice.balanceDueMinor;
    await request(path + '/void', 'POST');
    await request(path + '/unvoid', 'POST', {}, 403, member);
    await request(path + '/unvoid', 'POST');
    expect(await balance()).toBe(10000);
    await request(path + '/unvoid', 'POST', {}, 409);
    const manual = async (amountMinor: number, paymentDate: string) =>
      (
        (await (await request('payments/manual', 'POST', { invoiceId: invoice.id, amountMinor, paymentDate, method: 'cash' }, 201)).json()) as {
          payment: PaymentDto;
        }
      ).payment;
    const first = await manual(6000, '2026-12-02');
    await manual(4000, '2026-12-03');
    const receipt = 'payments/' + first.id;
    const change = { updatedAt: first.updatedAt, reason: 'Correct duplicate entry', amountMinor: 3000, notes: 'Corrected' };
    for (const method of ['PATCH', 'DELETE']) await request(receipt, method, change, 403, member);
    await request(receipt, 'PATCH', { ...change, amountMinor: 7000 }, 409);
    expect(await balance()).toBe(0);
    await request(receipt, 'PATCH', change);
    expect(await balance()).toBe(3000);
    await request(receipt, 'DELETE', change, 409);
    const ledger = (await (await request('payments?from=2026-12-02&to=2026-12-03&pageSize=1&sortBy=amountMinor&sortDir=asc')).json()) as {
      payments: PaymentDto[];
    };
    expect(ledger).toMatchObject({
      meta: { total: 2 },
      payments: [{ id: first.id, amountMinor: 3000 }],
      metrics: { totals: [{ currency: 'NGN', net: 7000, refunded: 0 }] },
    });
    expect(await (await request('payments?from=2026-12-03')).json()).toMatchObject({ meta: { total: 1 }, metrics: { totals: [{ net: 4000 }] } });
    await request(receipt, 'DELETE', { ...change, updatedAt: ledger.payments[0]!.updatedAt });
    expect(await balance()).toBe(6000);
    await request(receipt, 'GET', undefined, 404);
    if (connection) {
      const events = await connection.db.select().from(accountingEvents).where(eq(accountingEvents.sourceId, first.id));
      expect(events).toHaveLength(3);
      expect(
        events
          .flatMap(e => e.effects)
          .filter(l => l.account === 'cash')
          .reduce((n, l) => n + Number(l.amount), 0),
      ).toBe(0);
    }
    const { estimate } = (await (await request('estimates', 'POST', doc, 201)).json()) as { estimate: EstimateDto };
    const ep = 'estimates/' + estimate.id;
    await request(ep, 'PATCH', { notes: 'New terms' }, 403, member);
    await request(ep, 'DELETE', undefined, 403, member);
    await request(ep, 'PATCH', { notes: 'Updated' });
    await request(ep, 'DELETE');
    await request('public/estimate/' + estimate.publicToken, 'GET', undefined, 404, '');
    const read = async (r: Response) => ((await r.json()) as { expense: ExpenseDto }).expense;
    const expense = await read(
      await request(
        'expenses',
        'POST',
        { title: 'Travel', amountMinor: 5000, currency: 'NGN', expenseDate: '2026-12-01', status: 'draft', paymentMode: 'cash' },
        201,
      ),
    );
    const xp = 'expenses/' + expense.id;
    const approved = await read(await request(xp + '/status', 'POST', { status: 'submitted', approveNow: true }));
    const edit = { amountMinor: 2500, revision: { approvedAt: approved.approvedAt, reason: 'Exclude personal travel' } };
    await request(xp, 'PATCH', edit, 403, member);
    await request(xp, 'PATCH', { amountMinor: 2500 }, 409);
    const revised = await read(await request(xp, 'PATCH', edit));
    expect(revised).toMatchObject({ status: 'draft', approvedAt: null, amountMinor: 2500 });
    expect(revised.decisions?.at(-1)).toMatchObject({
      from: 'approved',
      to: 'draft',
      reason: edit.revision.reason,
      revision: { changes: { amountMinor: { before: 5000, after: 2500 } } },
    });
    await request(xp, 'DELETE', undefined, 409);
    await request(xp + '/status', 'POST', { status: 'submitted', approveNow: true });
    if (connection) {
      const events = await connection.db.select().from(accountingEvents).where(eq(accountingEvents.sourceId, expense.id));
      expect(
        events
          .flatMap(e => e.effects)
          .filter(l => l.account === 'expense')
          .reduce((n, l) => n + Number(l.amount), 0),
      ).toBe(2500);
    }
  } finally {
    await connection?.queryClient.end();
  }
}
it('protects corrections and reconciles the ledger, invoices and approved expenses', () => verifyCorrections());
it.skipIf(!process.env.CORRECTION_TEST_DATABASE_URL)(
  'reverses postings atomically on a fresh PostgreSQL fixture',
  () => verifyCorrections(process.env.CORRECTION_TEST_DATABASE_URL),
  30000,
);

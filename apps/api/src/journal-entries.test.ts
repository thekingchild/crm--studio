import { randomUUID } from 'node:crypto';
import { it, expect } from 'vitest';
import { createDb, runMigrations, type DbClient } from '@crm-studio/db';
import type { AccountingAccountDto, AccountingJournalDto } from '@crm-studio/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';

async function exercise(db?: DbClient) {
  const app = createApp({ db, env: loadEnv({ NODE_ENV: 'test' }) });
  let cookie = '';
  const send = async (path: string, body?: object, method = body ? 'POST' : 'GET') =>
    app.request('/api/v1/' + path, { method, headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const request = async (path: string, body?: object, method?: string) => {
    const response = await send(path, body, method);
    const data = await response.json();
    expect(response.ok, path + ' ' + JSON.stringify(data.error)).toBe(true);
    return data;
  };
  const init = await send('auth/setup', {
    workspaceName: 'Financial controls',
    adminName: 'Owner',
    adminEmail: 'owner@example.test',
    password: 'Journal-A1-' + randomUUID(),
  });
  expect(init.status).toBe(201);
  cookie = init.headers.get('set-cookie')!.split(';')[0]!;
  const { accounts } = (await request('accounting/accounts')) as { accounts: AccountingAccountDto[] };
  const account = (key: string) => accounts.find(a => a.systemKey === key)!.id;
  const { customer } = await request('customers', { companyName: 'Calabar Press' });
  const { supplier } = await request('procurement/suppliers', { name: 'Island Supplies', currency: 'NGN' });
  const base = 'accounting/journals';
  const numbering = 'billing/numbering/journal';
  const postingDate = '2026-12-19';
  const dr = { accountId: account('bank'), debitMinor: 14525 };
  const cr = { accountId: account('receivable'), partyType: 'customer', partyId: customer.id, creditMinor: 14525 };
  const input = {
    postingDate,
    requestId: randomUUID(),
    entryType: 'bank',
    referenceNumber: 'REF-01',
    referenceDate: '2026-12-18',
    clearanceDate: postingDate,
    lines: [dr, cr],
  };
  expect((await request('accounting/journal-parties/customer')).parties).toEqual([{ id: customer.id, name: 'Calabar Press' }]);
  expect((await request('accounting/journal-parties/supplier')).parties).toEqual([{ id: supplier.id, name: 'Island Supplies' }]);
  for (const patch of [
    { entryType: 'bogus' },
    { referenceDate: undefined },
    { referenceNumber: ' ' },
    { clearanceDate: '2026-12-17' },
    { lines: [dr, { ...cr, creditMinor: 14524 }] },
    { lines: [dr, { ...cr, partyId: undefined }] },
    { lines: [dr, { ...cr, partyId: randomUUID() }] },
    { lines: [dr, { ...cr, partyId: supplier.id, partyType: 'supplier' }] },
    { lines: [{ ...dr, partyType: 'customer', partyId: customer.id }, cr] },
    { lines: [{ ...dr, accountId: account('expense') }, cr] },
    { entryType: 'contra', clearanceDate: undefined },
    { entryType: 'cash', clearanceDate: undefined },
    { entryType: 'opening', clearanceDate: undefined, lines: [{ ...dr, accountId: account('expense') }, cr] },
  ])
    expect((await send(base, { ...input, ...patch })).status, JSON.stringify(patch)).toBe(400);
  const save = async (body: object) => (await request(base, body)).journal as AccountingJournalDto;
  const [first, replay] = await Promise.all([save(input), save(input)]);
  expect(first!.id).toEqual(replay!.id);
  expect(first).toMatchObject({ status: 'draft', voucher: 'ACC-JV-2026-00001', entryType: 'bank', referenceNumber: 'REF-01', clearanceDate: postingDate });
  expect(first.lines[1]).toMatchObject({ ...cr, partyName: 'Calabar Press' });
  for (const patch of [{ referenceNumber: 'OTHER' }, { entryType: 'journal' }, { lines: [dr, { ...cr, partyId: randomUUID() }] }])
    expect((await send(base, { ...input, ...patch })).status).toBe(409);
  const ledger = 'accounting/ledger?from=' + postingDate + '&to=' + postingDate + '&accountId=' + account('receivable');
  expect((await request(ledger)).ledger.totalRows).toBe(0);
  await request(base + '/' + first.id + '/post', {});
  const posted = (await request(ledger)).ledger;
  expect(posted.closingMinor).toBe(-14525);
  expect(posted.rows[0]).toMatchObject({ partyId: customer.id, partyName: 'Calabar Press' });
  const reversal = await request(base + '/' + first.id + '/reverse', { postingDate, reason: 'Incorrect reference' });
  expect(reversal.journal.lines[1]).toMatchObject({ debitMinor: 14525, partyId: customer.id, partyName: 'Calabar Press' });
  expect((await request(ledger)).ledger.closingMinor).toBe(0);
  const payable = {
    postingDate,
    lines: [
      { ...dr, accountId: account('expense') },
      { ...cr, accountId: account('payable'), partyId: supplier.id, partyType: 'supplier' },
    ],
  };
  const batch = await Promise.all(Array.from({ length: 4 }, () => save({ ...payable, requestId: randomUUID() })));
  expect(batch.map(j => j.voucher).sort()).toEqual([2, 3, 4, 5].map(n => 'ACC-JV-2026-0000' + n));
  expect(batch[0]!.lines[1]!.partyName).toBe('Island Supplies');
  expect((await save({ ...payable, postingDate: '2027-01-01', requestId: randomUUID() })).voucher).toBe('ACC-JV-2027-00001');
  const settings = { mode: 'serial', prefix: 'JV/', padding: 4, nextSequence: 81 };
  await request(numbering, settings, 'PATCH');
  expect((await save({ ...payable, requestId: randomUUID() })).voucher).toBe('JV/0081');
  await request(numbering, settings, 'PATCH');
  expect((await save({ ...payable, requestId: randomUUID() })).voucher).toBe('JV/0082');
  expect((await request(base + '/' + first.id)).journal.voucher).toBe('ACC-JV-2026-00001');
  const stale = await save({ ...input, requestId: randomUUID() });
  await request('customers/' + customer.id, { status: 'inactive' }, 'PATCH');
  expect((await send(base + '/' + stale.id + '/post', {})).status).toBe(400);
}

it('validates manual journal types, party accounts, posting, reversals and numbering in memory', () => exercise(), 30000);
it.skipIf(!process.env.JOURNAL_TEST_DATABASE_URL)(
  'reserves vouchers and verifies parties in the same PostgreSQL transaction',
  async () => {
    const url = process.env.JOURNAL_TEST_DATABASE_URL!;
    const { db, queryClient } = createDb(url);
    try {
      await runMigrations(url);
      await exercise(db);
    } finally {
      await queryClient.end();
    }
  },
  90000,
);

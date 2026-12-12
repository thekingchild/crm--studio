import { walletWorkbook } from '../qa/statement-fixture.mjs';
import { randomUUID } from 'node:crypto';
import { statementMinor, suggestMovements } from '@crm-studio/shared';
import { expect, it } from 'vitest';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';

const root = '/api/v1/accounting/';
const header = 'Posted;Reference;Out;In;Currency\r\n';
const receipt = '02/12/2026;"A;B";;12.34;NGN\r\n';
async function fixture() {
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
  function send(path: string, body?: unknown, auth = cookie, method = body ? 'POST' : 'GET') {
    return app.request(root + path, {
      method,
      headers: { cookie: auth, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }
  async function read(path: string, body?: unknown, status = 200) {
    const response = await send(path, body);
    const result = await response.json();
    expect(response.status, JSON.stringify(result).slice(0, 200)).toBe(status);
    return result;
  }
  const { accounts } = await read('accounts');
  const account = (key: string) => accounts.find((a: { systemKey: string }) => a.systemKey === key).id;
  const input = {
    accountId: account('bank'),
    currency: 'NGN',
    from: '2026-12-01',
    to: '2026-12-31',
    opening: '0',
    closing: '22.68',
    csv: '\uFEFF' + header + receipt + receipt + '03/12/2026;Fee;2.00;0;NGN',
    delimiter: ';',
    dateFormat: 'DD/MM/YYYY',
    columns: { date: 'Posted', reference: 'Reference', debit: 'Out', credit: 'In', currency: 'Currency' },
  };
  return { input, account, read, send, app, cookie };
}

it('stages repeated movements exactly once and never posts on preview or commit', async () => {
  const { input, read, send, account } = await fixture();
  const preview = await read('statements/preview', input);
  expect(preview.lines.map((line: { amountMinor: number }) => line.amountMinor)).toEqual([1234, 1234, -200]);
  expect(new Set(preview.lines.map((line: { id: string }) => line.id)).size).toBe(3);
  expect(preview.lines[0].reference).toBe('A;B');
  expect((await read('statements')).statements).toEqual([]);
  const commit = { ...input, fingerprint: preview.fingerprint };
  await read('statements', { ...commit, csv: input.csv.replace('Fee', 'Other') }, 409);
  const [first, second] = await Promise.all([read('statements', commit), read('statements', commit)]);
  expect(second.statement.id).toBe(first.statement.id);
  expect((await read('statements')).statements).toHaveLength(1);
  expect((await read('journals')).total).toBe(0);
  expect((await send('statements', commit, '')).status).toBe(401);
  await read('statements/preview', { ...input, accountId: account('cash') }, 400);
  await read('statements/preview', { ...input, accountId: randomUUID() }, 400);
  await read('statements/preview', { ...input, currency: 'USD' }, 400);
});

it('rejects ambiguous mapping, malformed records, excess precision, wrong currencies, invalid dates and bad totals atomically', async () => {
  const { input, read } = await fixture();
  const invalid = {
    ...input,
    csv:
      header +
      receipt +
      [
        '31/11/2026;Invalid;;1;NGN',
        '01/01/2027;Outside;;1;NGN',
        '01/12/2026;Currency;;1;USD',
        '01/12/2026;Precision;;1.001;NGN',
        '01/12/2026;Double;1;2;NGN',
        '01/12/2026;Overflow;;90071992547409.92;NGN',
        '01/12/2026;Missing;1;NGN',
        '01/12/2026;Exponent;;1e2;NGN',
      ].join('\r\n'),
  };
  const preview = await read('statements/preview', invalid);
  expect(preview.rejected).toHaveLength(8);
  expect(preview.lines).toHaveLength(1);
  await read('statements', { ...invalid, fingerprint: preview.fingerprint }, 400);
  const mismatch = { ...input, closing: '22.69' };
  const balance = await read('statements/preview', mismatch);
  expect(balance.error).toContain('closing balance');
  await read('statements', { ...mismatch, fingerprint: balance.fingerprint }, 400);
  for (const csv of [header + receipt.repeat(2001), header + 'a;"bad', header.replace('Out', 'In') + receipt, '😀'.repeat(140000)]) {
    await read('statements/preview', { ...input, csv }, 400);
  }
  await read('statements/preview', { ...input, columns: { ...input.columns, debit: 'In' } }, 400);
  expect((await read('statements')).statements).toHaveLength(0);
});

it('denies a staff role without reconciliation permission', async () => {
  const { app, cookie, send, input } = await fixture();
  const { roles } = await (await app.request('/api/v1/roles', { headers: { cookie } })).json();
  const email = 'member@example.test';
  const headers = { cookie, 'content-type': 'application/json' };
  const { temporaryPassword } = await (
    await app.request('/api/v1/members/invite', {
      headers,
      method: 'POST',
      body: JSON.stringify({
        email,
        name: 'Staff Member',
        roleId: roles.find((r: { key: string }) => r.key === 'member').id,
      }),
    })
  ).json();
  const login = await app.request('/api/v1/auth/login', { headers, method: 'POST', body: JSON.stringify({ email, password: temporaryPassword }) });
  const staff = login.headers.get('set-cookie')!.split(';')[0]!;
  for (const path of ['statements', 'statements/preview', 'statements/' + randomUUID() + '/review']) {
    expect((await send(path, input, staff)).status).toBe(403);
  }
  expect((await send('statements', undefined, staff)).status).toBe(403);
});

it('requires explicit allocation of duplicate references, prevents races and signs only a fully explained period', async () => {
  const { account, input, read, send } = await fixture();
  async function post(net: number, memo: string) {
    const { journal } = await read(
      'journals',
      {
        postingDate: '2026-12-02',
        memo,
        requestId: randomUUID(),
        lines: [
          { accountId: account('bank'), debitMinor: Math.max(0, net), creditMinor: Math.max(0, -net) },
          { accountId: account('cash'), debitMinor: Math.max(0, -net), creditMinor: Math.max(0, net) },
        ],
      },
      201,
    );
    await read('journals/' + journal.id + '/post', {});
    return journal.id + ':0';
  }
  const a = await post(1234, 'A;B'),
    b = await post(1234, 'A;B'),
    c = await post(-200, 'Fee');
  const { fingerprint } = await read('statements/preview', input);
  const { statement } = await read('statements', { ...input, fingerprint });
  const path = 'statements/' + statement.id;
  const initial = await read(path);
  expect(initial.ledger).toHaveLength(3);
  expect(initial.unmatched).toBe(3);
  const choices = suggestMovements(initial.lines[0], initial.ledger);
  expect(choices.map(({ row }) => row.id).sort()).toEqual([a, b].sort());
  expect(choices.every(choice => choice.referenceMatch && choice.exact && !choice.days)).toBe(true);
  expect(initial.differenceMinor).toBe(0);
  const [one, two, fee] = statement.lines.map((line: { id: string }) => line.id);
  const match = (lineId: string, ledgerId: string, amountMinor: number) => ({ kind: 'match', lineId, ledgerId, amountMinor });
  const review = (version: number, action: unknown, status = 200) => read(path + '/review', { version, action }, status);
  await review(1, { kind: 'sign' }, 409);
  await review(1, match(one, c, 10), 409);
  await review(1, match(one, a, 1235), 409);
  const concurrent = await Promise.all([a, b].map(ledgerId => send(path + '/review', { version: 1, action: match(one, ledgerId, 1000) })));
  expect(concurrent.map(r => r.status).sort()).toEqual([200, 409]);
  const partial = await read(path);
  expect(partial.lines[0].remainingMinor).toBe(234);
  await review(2, match(one, b, 235), 409);
  await review(2, match(two, partial.matches[0].action.ledgerId, 235), 409);
  await review(2, { kind: 'undo', matchId: partial.matches[0].id, reason: '' }, 400);
  await review(2, { kind: 'undo', matchId: partial.matches[0].id, reason: 'Wrong reference' });
  await review(3, match(one, a, 1000));
  await review(4, match(two, a, 234));
  await review(5, match(one, b, 234));
  await review(6, match(two, b, 1000));
  await review(7, { kind: 'flag', lineId: fee, reason: 'Check receipt' });
  await review(8, match(fee, c, 200), 409);
  await review(8, { kind: 'resolve', lineId: fee, reason: 'Checked receipt' });
  const ready = await review(9, match(fee, c, 200));
  expect(ready.canSign).toBe(true);
  const signed = await review(10, { kind: 'sign' });
  expect(signed.statement.status).toBe('signed');
  expect(signed.history.at(-1).summary).toMatchObject({ closingMinor: 2268, openingMinor: 0 });
  await review(11, { kind: 'undo', matchId: signed.matches[0].id, reason: 'Change' }, 409);
  expect((await read('journals')).total).toBe(3);
  await post(1, 'Late bank item');
  expect((await read(path)).canSign).toBe(false);
  await review(11, { kind: 'reopen', reason: 'Late item' });
  await review(12, { kind: 'sign' }, 409);
});

it('blocks overlapping imports and requires a recorded void before replacement', async () => {
  const { input, read } = await fixture();
  async function commit(csv: string, status = 200) {
    const { fingerprint } = await read('statements/preview', { ...input, csv });
    return read('statements', { ...input, csv, fingerprint }, status);
  }
  const { statement } = await commit(input.csv);
  const correction = input.csv.replace('Fee', 'Bank charge');
  await commit(correction, 409);
  const path = 'statements/' + statement.id + '/review';
  await read(path, { version: 1, action: { kind: 'void', reason: '   ' } }, 400);
  await read(path, { version: 1, action: { kind: 'void', reason: 'Incorrect reference' } });
  await commit(input.csv, 409);
  expect((await commit(correction)).statement.id).not.toBe(statement.id);
  await read('statements/' + randomUUID(), undefined, 404);
});

it('requires both scopes and keeps journal posting separate from reconciliation', async () => {
  const { app, cookie, input } = await fixture();
  for (const scopes of [['accounting:read'], ['accounting:reconcile'], ['accounting:read', 'accounting:reconcile']]) {
    const key = await app.request('/api/v1/api-keys', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Bank fixture ' + scopes.join(' '),
        scopes,
        rateLimitPerMin: 10,
      }),
    });
    expect(key.status).toBe(201);
    const headers = { authorization: 'Bearer ' + (await key.json()).plainTextKey, 'content-type': 'application/json' };
    const expected = scopes.length === 2 ? 200 : 403;
    expect((await app.request(root + 'statements', { headers })).status).toBe(expected);
    expect((await app.request(root + 'statements/preview', { headers, method: 'POST', body: JSON.stringify(input) })).status).toBe(expected);
    expect((await app.request(root + 'journals/' + randomUUID() + '/post', { headers, method: 'POST' })).status).toBe(403);
  }
});

it('converts exact signed and zero-decimal inputs without rounding', () => {
  expect(statementMinor('-0.01', 'NGN')).toBe(-1);
  expect(statementMinor('90071992547409.91', 'NGN')).toBe(Number.MAX_SAFE_INTEGER);
  expect(statementMinor('15', 'UGX')).toBe(15);
  expect(statementMinor('15.01', 'UGX')).toBeNull();
});

it('normalizes the selected Naira sheet like CSV, preserves reference strings and flags cross-format overlap', async () => {
  const { input, read, app, cookie } = await fixture();
  const xlsx = {
    accountId: input.accountId,
    currency: 'NGN',
    format: 'xlsx',
    sheet: 'wallet',
    dateBasis: 'value',
    xlsx: walletWorkbook({ savings: true }).toString('base64'),
  };
  const csv = { ...input, opening: '10', closing: '1008', csv: header + '02/12/2026;000000000000000000000001;;1000;NGN\r\n03/12/2026;FEE;2;;NGN' };
  const repeatPreview = async () =>
    (
      await app.request(root + 'statements/preview', {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json', 'idempotency-key': 'synthetic-preview-01' },
        body: JSON.stringify(csv),
      })
    ).json();
  const expected = await repeatPreview();
  expect(expected.overlap).toBeUndefined();
  const preview = await read('statements/preview', xlsx);
  expect(preview).toMatchObject({ error: null, from: input.from, to: input.to, openingMinor: 1000, closingMinor: 100800 });
  const movements = (rows: typeof preview.lines) =>
    rows.map(({ date, amountMinor, reference }: { date: string; amountMinor: number; reference: string }) => [date, amountMinor, reference]);
  expect(movements(preview.lines)).toEqual(movements(expected.lines));
  expect(preview.lines[0].row).toBe(8);
  expect((await read('statements/preview', { ...xlsx, sheet: 'savings', dateBasis: 'transaction' })).lines[0].date).toBe('2026-12-01');
  const commit = { ...xlsx, fingerprint: preview.fingerprint };
  await read('statements', { ...commit, sheet: 'savings' }, 409);
  const first = await read('statements', commit);
  expect((await read('statements', commit)).statement.id).toBe(first.statement.id);
  expect((await repeatPreview()).overlap.id).toBe(first.statement.id);
  await read('statements', { ...csv, fingerprint: expected.fingerprint }, 409);
  expect((await read('journals')).total).toBe(0);
});

it('rejects unknown or unsafe workbooks and reports ambiguous dates, precision and balance errors before commit', async () => {
  const { input, read } = await fixture();
  const workbook = (options: Record<string, unknown> = {}) => ({
    format: 'xlsx',
    accountId: input.accountId,
    currency: 'NGN',
    sheet: 'wallet',
    dateBasis: 'value',
    xlsx: walletWorkbook(options).toString('base64'),
  });
  for (const payload of [
    { ...workbook(), sheet: 'savings' },
    { ...workbook(), currency: 'USD' },
    { ...workbook(), xlsx: 'YWJj' },
    { ...workbook(), xlsx: Buffer.alloc(1024 * 1024 + 1).toString('base64') },
    workbook({ title: 'Unknown' }),
    workbook({ tail: '<row r="10"><c r="A10"><f>1+2</f><v>3</v></c></row>' }),
    workbook({ extra: { 'xl/vbaProject.bin': 'unsupported' } }),
    workbook({ extra: { 'xl/styles.xml': '<!DOCTYPE styleSheet><styleSheet/>' } }),
    workbook({ extra: { '_rels/.rels': '<Relationships><Relationship TargetMode="External" Target="https://example.invalid" /></Relationships>' } }),
    workbook({ extra: { 'xl/worksheets/sheet3.xml': '<worksheet/>' } }),
  ])
    await read('statements/preview', payload, 400);
  for (const opts of [{ date: '02/03/2026' }, { amount: '1000.001' }, { amount: '10,00.00' }, { balance: '--' }, { balance: '1,020.00' }, { amount: '1001' }]) {
    const payload = workbook(opts);
    const preview = await read('statements/preview', payload);
    expect(preview.error).toBeTruthy();
    expect([...preview.rejected, ...preview.issues].some(item => item.row === 8)).toBe(true);
    await read('statements', { ...payload, fingerprint: preview.fingerprint }, 400);
  }
  expect((await read('statements')).statements).toEqual([]);
});

it('saves and removes reusable workspace mappings without retaining file contents or account details', async () => {
  const { input, read, send } = await fixture();
  const path = 'statements/presets';
  const mapping = { format: 'xlsx', sheet: 'savings', dateBasis: 'transaction' };
  const saved = await read(path, { name: 'Monthly', mapping: { ...mapping, xlsx: 'private', accountId: input.accountId } }, 201);
  expect(saved.presets).toEqual([{ id: expect.any(String), name: 'Monthly', mapping }]);
  await read(path, { name: 'monthly', mapping }, 409);
  const csv = await read(path, { name: 'CSV', mapping: { ...input, format: 'csv' } }, 201);
  expect(csv.presets[1].mapping).toEqual({ format: 'csv', columns: input.columns, delimiter: input.delimiter, dateFormat: input.dateFormat });
  expect((await read(path)).presets).toHaveLength(2);
  const other = await fixture();
  expect((await other.read(path)).presets).toEqual([]);
  const deleted = await send(path + '/' + saved.presets[0].id, undefined, undefined, 'DELETE');
  expect(deleted.status).toBe(200);
  expect((await read(path)).presets).toHaveLength(1);
});

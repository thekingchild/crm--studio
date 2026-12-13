import { extractFields } from './services/document-extraction.js';
import { readDocument } from './services/document-reader.js';
import { readFile } from 'node:fs/promises';
import { expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { createDb, type DbClient } from '@crm-studio/db';

const sample =
  'Vendor: Test Supplies\nInvoice # A-104\nDate: 2026-12-02\nCurrency: NGN\nPaper  2 x 100.00  200.00\nInk  1 x 50.00  50.00\nVAT 10%: 25.00\nTotal: 275.00';
async function fixture(db?: DbClient) {
  const reader = vi.fn(async () => [{ text: sample, ocr: false }]);
  const app = createApp({ db, env: loadEnv({ NODE_ENV: 'test' }), documentReader: reader });
  let cookie = '';
  const request = (path: string, data?: unknown, method = data ? 'POST' : 'GET', token = cookie) =>
    app.request('/api/v1/' + path, {
      method,
      headers: { cookie: token, 'content-type': data instanceof Buffer ? 'application/pdf' : 'application/json' },
      body: data instanceof Buffer ? data : JSON.stringify(data),
    });
  const setup = await request('auth/setup', {
    workspaceName: 'Studio',
    adminName: 'Owner',
    adminEmail: 'owner@example.test',
    password: 'StrongPassword1!',
    timezone: 'UTC',
    defaultCurrency: 'NGN',
  });
  cookie = setup.headers.get('set-cookie')!.split(';')[0]!;
  const extract = (body = '%PDF-1.7\nfixture') => request('assistant/documents/extract', Buffer.from(body));
  const enable = (documentExtraction = true) => request('assistant', { enabled: true, documentExtraction }, 'PUT');
  return { app, reader, request, extract, enable };
}
it('requires owner opt-in before processing a document', async () => {
  const { reader, request, extract } = await fixture();
  await request('assistant', { enabled: true }, 'PUT');
  expect((await extract()).status).toBe(403);
  expect(reader).not.toHaveBeenCalled();
});

const reviewed = {
  confirmed: true,
  taxMinor: 2500,
  lines: [
    { description: 'Paper', amountMinor: 20000 },
    { description: 'Ink', amountMinor: 5000 },
  ],
  expense: {
    vendor: 'Test Supplies',
    title: 'Paper and ink',
    reference: 'A-104',
    amountMinor: 27500,
    currency: 'NGN',
    expenseDate: '2026-12-02',
    taxRateBps: 1000,
    taxInclusive: true,
    paymentMode: 'accounts_payable',
    dueOn: '2026-12-30',
    status: 'draft',
  },
};
async function verifyDraft(db?: DbClient) {
  const { request, extract, enable, reader } = await fixture(db);
  expect((await enable()).status).toBe(200);
  const [one, two] = await Promise.all([extract(), extract()]);
  expect(one.status).toBe(200);
  const result = await one.json();
  expect(await two.json()).toEqual(result);
  expect(result).toMatchObject({
    reference: { value: 'A-104' },
    currency: { value: 'NGN' },
    vendor: { value: 'Test Supplies' },
    total: { value: 27500 },
    tax: { value: 2500 },
    rateBps: 1000,
    warnings: [],
  });
  expect(result.lines.map((l: { value: { amountMinor: number } }) => l.value.amountMinor)).toEqual([20000, 5000]);
  expect(reader).toHaveBeenCalledOnce();
  expect((await (await request('assistant')).json()).used).toBe(1);
  const confirm = (changes = {}) => request('assistant/documents/confirm', { ...reviewed, token: result.token, ...changes });
  for (const changes of [
    { confirmed: false },
    { taxMinor: 0 },
    { lines: [] },
    { expense: { ...reviewed.expense, status: 'approved' } },
    { expense: { ...reviewed.expense, status: 'submitted' } },
    { expense: { ...reviewed.expense, expenseDate: '2026-02-30' } },
    { expense: { ...reviewed.expense, dueOn: '2025-03-03' } },
  ]) {
    expect((await confirm(changes)).status).toBe(400);
  }
  expect((await confirm({ token: 'wrong' })).status).toBe(409);
  const list = async () => (await (await request('expenses')).json()).expenses;
  expect(await list()).toHaveLength(0);
  const attempts = await Promise.all([confirm(), confirm()]);
  expect(attempts.map(r => r.status).sort()).toEqual([201, 409]);
  expect((await extract()).status).toBe(409);
  const possible = await (await extract('%PDF-1.4\nother')).json();
  expect(possible.duplicate).toBe(true);
  expect((await confirm({ token: possible.token })).status).toBe(409);
  const expenses = await list();
  expect(expenses).toHaveLength(1);
  expect(expenses[0]).toMatchObject({ status: 'draft', taxAmountMinor: 2500, amountMinor: 27500, approvedById: null, vendorPayments: [], approval: null });
  expect(expenses[0].notes).toContain('Paper');
}
it('coalesces retries and only confirms one validated draft with reconciled integer amounts', () => verifyDraft());
it.skipIf(!process.env.DOCUMENT_TEST_DATABASE_URL)(
  'serializes duplicate confirmations on disposable PostgreSQL',
  async () => {
    const { db, queryClient } = createDb(process.env.DOCUMENT_TEST_DATABASE_URL!);
    try {
      await verifyDraft(db);
    } finally {
      await queryClient.end();
    }
  },
  30000,
);
it('withholds unauthorized reviews, bounds failed reads and lets a failed job retry', async () => {
  const { reader, request, extract, enable } = await fixture();
  await enable();
  expect((await extract('plain text')).status).toBe(415);
  expect((await request('assistant/documents/extract', Buffer.alloc(5 * 1024 * 1024 + 1))).status).toBe(413);
  expect((await request('assistant/documents/extract', Buffer.from('%PDF-1.4'), 'POST', '')).status).toBe(401);
  expect(reader).not.toHaveBeenCalled();
  reader.mockRejectedValueOnce(new Error('secret OCR error')).mockResolvedValueOnce([{ text: 'unreadable', ocr: true }]);
  const failure = await extract();
  expect(failure.status).toBe(422);
  expect(await failure.text()).not.toContain('secret');
  expect((await extract()).status).toBe(422);
  const result = await (await extract()).json();
  expect(result.token).toBeTruthy();
  await enable(false);
  expect((await request('assistant/documents/confirm', { ...reviewed, token: result.token })).status).toBe(403);
  await enable();
  expect((await request('assistant/documents/confirm', { ...reviewed, token: result.token })).status).toBe(409);
  reader.mockImplementationOnce(async () => {
    await enable(false);
    return [{ text: sample, ocr: false }];
  });
  expect((await extract()).status).toBe(403);
});
it('withholds ambiguous dates and currencies, cites pages and flags contradictory totals', () => {
  const result = extractFields([
    { text: 'Merchant: Studio\nDate: 04/05/2026\nNGN\nService  100.00', ocr: true },
    { text: 'Tax: 0.00\nTotal: 200.00', ocr: false },
  ]);
  expect(result.date).toMatchObject({ value: null, confidence: 'review', page: 1 });
  expect(result.lines[0]?.page).toBe(1);
  expect(result.total).toMatchObject({ value: 20000, page: 2, confidence: 'review' });
  expect(result.warnings).toEqual(expect.arrayContaining(['ambiguousDate', 'conflict', 'ocr']));
  const conflicting = extractFields([{ text: 'Date: 30/04/2026\nTotal: USD 50\nTotal: CAD 40', ocr: false }]);
  expect(conflicting.date.value).toBe('2026-04-30');
  expect(conflicting.currency.value).toBeNull();
  expect(conflicting.total.value).toBeNull();
  const whole = extractFields([{ text: 'Date: 2026-12-02\nTotal: XOF 1,500', ocr: false }]);
  expect(whole.total.value).toBe(1500);
  expect(() => extractFields(Array(6).fill({ text: sample, ocr: false }))).toThrow();
});
it.skipIf(!process.env.DOCUMENT_FIXTURES)(
  'reads actual PDF pages and image text locally',
  async () => {
    for (const file of ['invoice.pdf', 'receipt.png', 'scan.pdf']) {
      const bytes = await readFile(process.env.DOCUMENT_FIXTURES + '/' + file);
      const pages = await readDocument(bytes, file.endsWith('pdf') ? 'pdf' : 'image', AbortSignal.timeout(25000));
      const result = extractFields(pages);
      expect(result.vendor.value).toBe('Test Supplies');
      expect(result.total).toMatchObject({ value: 27500, page: file === 'invoice.pdf' ? 2 : 1 });
      expect(result.tax.value).toBe(2500);
      expect(result.lines).toHaveLength(2);
      expect(result.warnings.includes('ocr')).toBe(file !== 'invoice.pdf');
    }
  },
  30000,
);

it('keeps review operations out of API keys and sessions missing expense write access', async () => {
  const { app, request, enable, reader } = await fixture();
  await enable();
  const { role } = await (await request('roles', { name: 'Reviewer', permissions: ['tasks:read', 'expenses:read'] })).json();
  const email = 'viewer@example.test';
  const { temporaryPassword } = await (await request('members/invite', { name: 'Viewer', email, roleId: role.id })).json();
  const login = await request('auth/login', { email, password: temporaryPassword }, 'POST', '');
  const viewer = login.headers.get('set-cookie')!.split(';')[0]!;
  expect((await request('assistant', { enabled: true, documentExtraction: false }, 'PUT', viewer)).status).toBe(403);
  expect((await request('assistant/documents/extract', Buffer.from('%PDF-1.4'), 'POST', viewer)).status).toBe(403);
  const { plainTextKey } = await (await request('api-keys', { name: 'Reviewer', scopes: ['expenses:read', 'expenses:write'], rateLimitPerMin: 30 })).json();
  expect(plainTextKey).toBeTruthy();
  const response = await app.request('/api/v1/assistant/documents/extract', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + plainTextKey },
    body: Buffer.from('%PDF-1.4'),
  });
  expect(response.status).toBe(403);
  expect(reader).not.toHaveBeenCalled();
  expect((await (await request('security-audit/events')).json()).events).toContainEqual(
    expect.objectContaining({ resource: 'document_extraction', after: { enabled: true } }),
  );
});

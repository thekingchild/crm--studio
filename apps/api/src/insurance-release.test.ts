import { execFileSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { createDb, runMigrations, type DbClient } from '@crm-studio/db';
import type { BrokerageReport, DeliveryDesk, InsuranceDeliveryPreview, PolicyRegister, ClientReport } from '@crm-studio/shared';
import { previewCutover } from '../qa/insurance-cutover.js';
import { settlementFixture } from '../qa/insurance-settlement.js';
import { statementFixture } from '../qa/insurance-statement.js';
import { createApp } from './app.js';
import { EmailTransportRegistry } from './services/email-providers.js';

const opening = async () => JSON.parse(await readFile(new URL('../qa/insurance-opening.json', import.meta.url), 'utf8'));
it('INS12 previews restricted openings without importing sales or recognising commission twice', async () => {
  const schedule = await opening();
  const zero = { ...schedule, policies: [], clientStatementMinor: 0, officeStatementMinor: 0, officeOpeningMinor: 0 };
  expect(previewCutover(zero)).toMatchObject({ clientBankMinor: 0, officeBankMinor: 0, blockers: [] });
  const policy = schedule.policies[0],
    receipt = policy.receipts[0];
  const open = { ...receipt, insurerMinor: 93000000, officeMinor: 5000000, refundMinor: 2000000 };
  const priorEntries = [
    { kind: 'invoice', reference: 'INV-LEGACY' },
    { kind: 'journal', reference: 'J-LEGACY' },
  ];
  const batch = { ...schedule, policies: [{ ...policy, receipts: [open], priorEntries }], commissionReceivableMinor: 5000000 };
  expect(previewCutover(batch).blockers).toEqual([
    'Policy 1 needs reviewed adjustment for prior invoice',
    'Policy 1 needs reviewed adjustment for prior journal',
  ]);
  const reviewed = {
    ...batch,
    policies: [
      { ...batch.policies[0], priorEntries: priorEntries.map((e, i) => ({ ...e, adjustment: { ...schedule.officeApproval, reference: 'ADJ-' + i } })) },
    ],
  };
  const first = previewCutover(reviewed);
  expect(first).toMatchObject({ insurerMinor: 93000000, officeMinor: 5000000, refundMinor: 2000000, blockers: [] });
  expect(previewCutover(reviewed)).toEqual(first);
  const mismatch = previewCutover({
    ...schedule,
    policies: [policy, policy],
    officeApproval: undefined,
    officeOpeningMinor: 1,
    otherFunds: [
      { reference: 'UNMATCHED', kind: 'unapplied', amountMinor: 100, receivedOn: schedule.through },
      { reference: 'R', kind: 'recovery', amountMinor: 200, receivedOn: '2027-01-01' },
    ],
  });
  expect(mismatch.blockers).toEqual(
    expect.arrayContaining([
      'Duplicate receipt reference',
      'Client Bank statement differs',
      'Office Bank statement differs',
      'Office opening needs dated review',
      'Unsupported claims or recoveries need separate resolution',
      'Resolve unapplied funds before cutover',
      'Other funds fall after cutover',
    ]),
  );
  expect(() => previewCutover({ ...schedule, clientStatementMinor: 0.5 })).toThrow();
});

type App = ReturnType<typeof createApp>;
async function tick(app: App, key: string) {
  const ts = String(Date.now());
  const response = await app.request('/api/v1/auth/internal/brokerage/tick', {
    method: 'POST',
    headers: {
      'x-crm-worker-ts': ts,
      'x-crm-worker-sig': createHmac('sha256', key)
        .update('brokerage-tick:' + ts)
        .digest('hex'),
    },
  });
  expect(response.status).toBe(200);
}

async function exercise(dir: string, db?: DbClient, target?: DbClient) {
  const sent = vi.fn(async () => ({ provider: 'resend' as const, messageId: randomUUID() }));
  const emailTransports = new EmailTransportRegistry({ resend: { provider: 'resend', send: sent } });
  const f = await settlementFixture(join(dir, 'original'), db, 'reports', { emailTransports });
  const {
    store,
    workspace,
    call,
    send,
    submit,
    place,
    active,
    action,
    today,
    transfers,
    approve,
    request,
    draft,
    evidence,
    reviewer,
    assigned,
    pdf,
    app,
    cookie,
    config,
    env,
    credentials,
    list,
  } = f;
  const book = (await store.book(workspace.id))!;
  const reportPath = 'brokerage/reports?from=' + today + '&through=' + today + '&combined=1';
  const reviewPath = 'brokerage/reconciliation?through=' + today;
  const handover = 'brokerage/reports/follow-up/export.csv?from=' + today + '&through=' + today;
  const beforeTax = await send('billing/taxes');
  const mapping = await send('accounting/payment-mapping');
  const customerId = assigned.customer.id;
  const { invoice } = await send<{ invoice: { id: string } }>(
    'invoices',
    {
      customerId,
      currency: 'NGN',
      status: 'sent',
      issueDate: today,
      dueDate: today,
      items: [{ name: 'Service', quantity: 1, unitPriceMinor: 20000000, taxRateIds: [] }],
    },
    201,
  );
  await send('payments/manual', { invoiceId: invoice.id, method: 'bank_transfer', amountMinor: 20000000, paymentDate: today, reference: 'INS12-SERVICE' }, 201);
  await send('accounting/accounts');
  const id = await place(true, customerId, today, undefined, new Date().toISOString());
  const initial = await list();
  const receipt = initial.collections[0]!;
  expect(receipt).toMatchObject({ policyId: id, receipt: 'PR-0001', credit: 'ICN-0001', state: 'prepared' });
  const pending = await (await call(handover)).text();
  expect(pending).toContain('pending_notice');
  expect(pending).toContain(receipt.deadlines!.noticeDueAt);
  const path = 'brokerage/collections',
    collectionId = receipt.id;
  expect(await pdf(await call('brokerage/debit-notes/DN-0001'))).toContain('DN-0001');
  expect(await pdf(await call(path + '/' + collectionId + '/receipt.pdf'))).toContain('PR-0001');
  const recipientId = initial.insurers[0]!.recipients[0]!.id;
  await send(path, { ...action('review', 2), collectionId, recipientId });
  expect(await pdf(await call(path + '/' + collectionId + '/notice.pdf'))).toContain('ICN-0001');
  const delivery = { collectionId, at: new Date().toISOString(), evidence: 'Synthetic insurer acknowledgment' };
  await send(path, { ...action('dispatch', 3), ...delivery, channel: 'hand' });
  await send(path, { ...action('delivered', 4), ...delivery, at: new Date().toISOString() });
  const remit = await request(draft('remittance', [id, 95000000]));
  await approve(remit);
  const remitBank = evidence(remit, 'INS12-INSURER');
  await send(transfers, remitBank);
  expect(await pdf(await call(f.advice(remit)))).toContain('RA-0001');
  const transfer = await request(draft('transfer', [id, 5000000]));
  await approve(transfer);
  const investigate = { ...action('uncertain', 2), transferId: transfer.transferId, fingerprint: transfer.fingerprint, evidence: 'Interrupted after debit' };
  await send(transfers, investigate);
  const renewal = await submit({ ...action('renew', 3), policyId: id });
  const openId = await place(false);
  const notices = await (await call(handover)).text();
  expect(notices).toContain('overdue_notice');
  expect(notices).not.toContain('pending_notice');
  expect(notices).not.toContain(collectionId);
  expect(notices).toContain('office_payable');
  expect(notices).toContain('check_uncertain');
  expect(notices).toContain(openId);
  expect(notices).not.toMatch(/Private|ins04.test|0000000123|1234500000|Interrupted after/);
  await call(handover, undefined, 403, reviewer);
  const stop = f.cmd('suspend', 7);
  await call('brokerage/setup', stop, 403, reviewer);
  await send('brokerage/setup', stop);
  await send('brokerage/setup', stop);
  await submit({ ...active, requestId: randomUUID(), setupRevision: 8 }, 403);
  await submit({ ...action('renew', 2), policyId: openId, setupRevision: 8 }, 403);
  await call('brokerage/setup', f.cmd('archive', 8), 409);
  const prior = evidence(transfer, 'INS12-OFFICE', 3);
  await call(transfers, prior, 409);
  const confirm = { ...prior, setupRevision: 8 };
  await call(transfers, { ...confirm, fingerprint: '0'.repeat(64) }, 409);
  await call(transfers, { ...confirm, bank: { ...confirm.bank, amountMinor: 1 } }, 409);
  const settled = await send(transfers, confirm);
  expect(await send(transfers, confirm)).toEqual(settled);
  const client = await statementFixture(send, book.clientBankId, today, [1000000, 1000000, -950000, -50000]);
  await client.sign();
  const office = await statementFixture(send, book.officeAccountId, today, [200000, 50000], true);
  await office.sign();
  const review = await send<ClientReport>(reviewPath);
  expect(review).toMatchObject({ differenceMinor: 0, heldMinor: 100000000, insurerMinor: 100000000, officeMinor: 0, exceptions: [] });
  expect(review.links).toMatchObject([{ clientStatement: client.statement.id, officeStatement: office.statement.id }]);
  const expected = await send<BrokerageReport>(reportPath);
  expect(expected.combined!.office).toMatchObject({
    bankMinor: 25000000,
    totalIncomeMinor: 25000000,
    commissionIncomeMinor: 5000000,
    serviceIncomeMinor: 20000000,
  });
  expect(expected.finance!.movements).toHaveLength(5);
  const schedule = await opening();
  const preview = previewCutover(schedule);
  expect(preview).toMatchObject({
    blockers: [],
    clientBankMinor: review.heldMinor,
    officeBankMinor: expected.combined!.office.bankMinor,
    insurerMinor: review.insurerMinor,
    officeMinor: review.officeMinor,
  });
  expect(preview.policies[0]!.receiptDates).toEqual([(await list()).collections.find(r => r.policyId === openId)!.timing.receivedAt.slice(0, 10)]);
  expect(await send('billing/taxes')).toEqual(beforeTax);
  expect(await send('accounting/payment-mapping')).toEqual(mapping);

  // A raw copy must pair database, files and the original key. The dump
  // target is a new empty database created only by the disposable runner.
  const contents = 'Synthetic INS12 attachment';
  let download = '';
  if (db) {
    const form = new FormData();
    form.set('file', new File([contents], 'ins12.txt', { type: 'text/plain' }));
    const upload = await app.request('/api/v1/files', { method: 'POST', headers: { cookie }, body: form });
    expect(upload.status, await upload.clone().text()).toBe(201);
    const { file } = (await upload.json()) as { file: { id: string } };
    download = 'files/' + file.id + '/download';
    expect(await (await call(download)).text()).toBe(contents);
  }
  const deliveryPath = 'brokerage/delivery';
  async function verify(restored: App, key: string, portable: boolean) {
    const login = await restored.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(credentials),
    });
    expect(login.status).toBe(200);
    const session = login.headers.get('set-cookie')!.split(';')[0]!;
    async function request(route: string, body?: unknown) {
      const r = await restored.request('/api/v1/' + route, {
        method: body ? 'POST' : 'GET',
        headers: { cookie: session, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(r.status, route + ' ' + (r.ok ? '' : (await r.clone().text()).slice(0, 140))).toBe(200);
      return r;
    }
    const get = async <T>(route: string, body?: unknown) => (await request(route, body)).json() as Promise<T>;
    if (download) expect(await (await request(download)).text()).toBe(contents);
    if (portable) {
      // A queued message must require evidence even after concurrent scans.
      await Promise.all([tick(restored, key), tick(restored, key)]);
      const desk = await get<DeliveryDesk>(deliveryPath);
      expect(desk.history.map(h => h.state)).toEqual(['uncertain', 'queued']);
      expect(desk.documents.flatMap(d => d.access).every(a => !a.released)).toBe(true);
      expect(sent).not.toHaveBeenCalled();
    }
    expect(await get('brokerage/setup')).toMatchObject({ status: 'winding_down', revision: 8 });
    // Simulate a lost HTTP response. Replay the exact confirmed cash event.
    expect(await get(transfers, confirm)).toEqual(settled);
    const data = await get<ClientReport>(reviewPath);
    expect(data.trial).toEqual(review.trial);
    expect(data.links).toEqual(review.links);
    expect(data.exceptions).toEqual([]);
    const register = await get<PolicyRegister>('brokerage/policies');
    expect(register.canPlace).toBe(false);
    expect(register.policies.find(p => p.id === renewal.id)).toMatchObject({ renewedFrom: id, notes: [] });
    expect(register.collections.find(c => c.id === collectionId)).toMatchObject({
      state: 'delivered',
      receipt: 'PR-0001',
      credit: 'ICN-0001',
      deadlines: receipt.deadlines,
    });
    const report = await get<BrokerageReport>(reportPath);
    expect(report.finance!.movements).toEqual(expected.finance!.movements);
    expect(report.finance!.aged).toEqual(expected.finance!.aged);
    expect(report.combined!.office).toEqual(expected.combined!.office);
    expect(await (await request(handover)).text()).toContain(openId);
    if (db) {
      expect(report.combined!.service).toEqual(expected.combined!.service);
      expect(await get('billing/taxes')).toEqual(beforeTax);
      expect(await get('accounting/payment-mapping')).toEqual(mapping);
    }
  }
  if (db) {
    const pg = process.env.INS12_PG_CONTAINER!;
    expect(pg).toMatch(/^[a-f0-9]{64}$/);
    const dump = execFileSync('docker', ['exec', pg, 'pg_dump', '-U', 'postgres', '-Fc', '--no-owner', '--no-acl', 'ins12_mixed'], {
      maxBuffer: 32 * 1024 * 1024,
    });
    execFileSync('docker', ['exec', '-i', pg, 'pg_restore', '-U', 'postgres', '--no-owner', '--no-acl', '--exit-on-error', '-d', 'ins12_dump'], {
      input: dump,
    });
    const clone = createDb(cluster + '/ins12_dump');
    try {
      const storage = join(dir, 'copy');
      await cp(join(dir, 'original'), storage, { recursive: true });
      const copy = createApp({ env: { ...env, STORAGE_LOCAL_DIR: storage }, db: clone.db, emailTransports });
      await verify(copy, env.ENCRYPTION_KEY, false);
    } finally {
      await clone.queryClient.end();
    }
  }

  const { contact } = await send<{ contact: { id: string } }>(
    'customers/' + customerId + '/contacts',
    { firstName: 'Reader', email: 'contact@ins12.test', emailOptIn: true },
    201,
  );
  await call(
    'contacts/' + contact.id + '/portal',
    { portalEnabled: true, password: credentials.password, permissions: { documents: true } },
    200,
    cookie,
    'PUT',
  );
  await call(
    'notifications/email-config',
    { provider: 'resend', enabled: true, fromName: 'Test', fromEmail: 'test@ins12.test', apiKey: 're_test_synthetic_123456' },
    200,
    cookie,
    'PUT',
  );
  const documentId = (await send<DeliveryDesk>(deliveryPath)).documents.find(d => d.kind === 'debit' && d.policyId === id)!.id;
  const targetDoc = { documentId, contactId: contact.id, channel: 'email' };
  await send(deliveryPath, { ...action('access', 0), setupRevision: 8, documentId, contactId: contact.id, released: true });
  const message = await send<InsuranceDeliveryPreview>(deliveryPath + '/preview', targetDoc);
  await send(deliveryPath, { ...action('send', 0), setupRevision: 8, target: targetDoc, preview: message.token });
  expect((await send<DeliveryDesk>(deliveryPath)).history[0]!.state).toBe('queued');

  const migrationPassphrase = randomUUID();
  const { run } = await send<{ run: { id: string } }>('backups/run', { includeSecrets: true, includeFiles: true, migrationPassphrase }, 201);
  const bytes = Buffer.from(await (await call('backups/' + run.id + '/download')).arrayBuffer());
  const payload = { archiveBase64: bytes.toString('base64'), migrationPassphrase };
  expect(await send('backups/validate', payload)).toMatchObject({ valid: true, checksumMatched: true });
  const freshEnv = { ...config(), STORAGE_LOCAL_DIR: join(dir, 'fresh') };
  const fresh = createApp({ db: target, env: freshEnv, emailTransports });
  const response = await fresh.request('/api/v1/auth/setup/restore', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  expect(response.status, await response.clone().text()).toBe(201);
  await verify(fresh, freshEnv.ENCRYPTION_KEY, true);
  await call('backups/restore', payload, 403, reviewer);
  await call('backups/restore', { ...payload, migrationPassphrase: randomUUID() }, 400);
  expect((await send<ClientReport>(reviewPath)).trial).toEqual(review.trial);
  await call('backups/restore', payload);
  await verify(app, env.ENCRYPTION_KEY, true);
  // Remove the role the brokerage grants were bound to. Ordinary sales remain visible.
  const owner = (await call('auth/login', credentials, 200, '')).headers.get('set-cookie')!.split(';')[0]!;
  const { role } = (await (
    await call('roles', { name: 'Service reports', permissions: ['reports:read', 'invoices:read', 'payments:read', 'customers:read'] }, 201, owner)
  ).json()) as { role: { id: string } };
  await call('members/' + f.reviewerId + '/role', { roleId: role.id }, 200, owner, 'PATCH');
  const ordinary = (await call('auth/login', f.reviewerLogin, 200, '')).headers.get('set-cookie')!.split(';')[0]!;
  await call('brokerage/policies', undefined, 403, ordinary);
  await call(handover, undefined, 403, ordinary);
  expect(await (await call('reports/revenue-mrr?from=' + today + '&to=' + today, undefined, 200, ordinary)).json()).toMatchObject({
    report: { totals: { invoicedMinor: 20000000, netCollectedMinor: 20000000, invoicesIssuedCount: 1 } },
  });
}
const cluster = process.env.INS01_POSTGRES;
it('INS12 rehearses wind-down and recovery with open client funds in memory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ins12-'));
  try {
    await exercise(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60000);
it.skipIf(!cluster)(
  'INS12 reconciles the mixed rehearsal after fresh, in-place and PostgreSQL dump recovery',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ins12-mixed-'));
    const url = cluster + '/ins12_mixed',
      fresh = cluster + '/ins12_fresh';
    const source = createDb(url),
      target = createDb(fresh);
    try {
      await runMigrations(url);
      await runMigrations(fresh);
      await exercise(dir, source.db, target.db);
    } finally {
      await source.queryClient.end();
      await target.queryClient.end();
      await rm(dir, { recursive: true, force: true });
    }
  },
  120000,
);

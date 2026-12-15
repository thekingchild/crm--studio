import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { createDb, runMigrations, type DbClient } from '@crm-studio/db';
import type { PolicyRegister, AccountingReportDto } from '@crm-studio/shared';
import { createApp } from './app.js';
import { placementFixture } from '../qa/insurance-placement.js';
import { restoreRecords } from './services/brokerage-archive.js';

async function exercise(dir: string, db?: DbClient, target?: DbClient) {
  const {
    config,
    env,
    store,
    renderer,
    pdfRenderer,
    call,
    send,
    cookie,
    credentials,
    workspace,
    path,
    debit,
    list,
    cmd,
    submit,
    customerId,
    contact,
    reviewer,
    approver,
    agreement,
    terms,
    placement,
    pdf,
    instructions,
    head,
    active,
  } = await placementFixture(dir, db, 'policies');
  const attempt = (patch: object, status: number) => submit({ ...active, placement: { ...placement, ...patch } }, status);
  await attempt({ customerId: randomUUID() }, 403);
  await attempt({ insurerId: randomUUID() }, 403);
  await attempt({ commissionBps: 501 }, 400);
  await attempt({ commissionBps: 601, override: { reason: 'Test', authority: 'Test' } }, 409);
  await attempt({ premiumMinor: 0.5 }, 400);
  await attempt({ expiry: '2025-01-01' }, 400);
  const first = await submit(active);
  expect(await submit(active)).toEqual(first);
  await submit({ ...active, placement: { ...placement, risk: 'Changed' } }, 409);
  await call('customers/' + customerId, undefined, 409, cookie, 'DELETE');
  await submit({
    ...terms,
    requestId: randomUUID(),
    setupRevision: 7,
    revision: 2,
    agreement: { ...agreement, commissionBps: 450, terms: 'Signed terms B', effectiveFrom: '2026-01-01' },
  });
  await submit({ ...active, requestId: randomUUID() }, 409);
  const second = await submit({
    ...active,
    requestId: randomUUID(),
    placement: { ...placement, agreementVersion: 2, commissionBps: 425, override: { reason: 'Reviewed', authority: 'Director' } },
  });
  const initial = await list();
  expect(initial.policies.find(p => p.id === first.id)?.agreement).toMatchObject(agreement);
  expect(initial.policies.find(p => p.id === second.id)?.agreement.commissionBps).toBe(450);
  expect(JSON.stringify(initial)).not.toMatch(/1234500000|Private Bank|0000000123/);
  expect((await (await call(path, undefined, 200, reviewer)).json()) as PolicyRegister).toMatchObject({ customers: [], policies: [] });
  const invoice = {
    customerId,
    currency: 'NGN',
    issueDate: '2026-06-01',
    dueDate: '2026-06-30',
    status: 'sent',
    items: [{ name: 'Service', quantity: 1, unitPriceMinor: 20000000 }],
  };
  await send('invoices', invoice, 201);
  const range = '?from=2026-06-01&to=2026-06-30';
  const ordinary = async () => {
    const { report } = await send<{ report: AccountingReportDto }>('accounting/reports/profit_loss' + range);
    const dashboard = await send<{ summary: { finance: { outstandingArMinor: number } } }>('dashboard/summary' + range + '&range=custom&section=finance');
    return {
      invoices: await send('invoices'),
      credit: await send('credit-notes'),
      income: report.rows.find(r => r.label === 'Net income')!.amountMinor,
      ar: dashboard.summary.finance.outstandingArMinor,
    };
  };
  const before = await ordinary();
  expect(before).toMatchObject({ ar: 20000000, income: 20000000 });
  const issue = { ...cmd('issue', 1), setupRevision: 7, policyId: first.id };
  const [one, replay, two] = await Promise.all([submit(issue), submit(issue), submit({ ...issue, requestId: randomUUID(), policyId: second.id })]);
  expect(one).toEqual(replay);
  expect([one.number, two.number].sort()).toEqual(['DN-0001', 'DN-0002']);
  await submit({ ...issue, requestId: randomUUID(), revision: 2 }, 409);
  await call(debit + one.number, undefined, 403, reviewer);
  if (!db) {
    renderer.failed = true;
    await call(debit + one.number, undefined, 503);
    renderer.failed = false;
  }
  const original = await pdf(await call(debit + one.number));
  for (const value of [
    one.number,
    'Test Bank',
    instructions.accountNumber,
    'Sample brokerage',
    'Design Studio',
    '1,000,000.00',
    '2026-05-28',
    '2027-05-31',
    'TMP-',
  ])
    expect(original).toContain(value);
  expect(original).not.toMatch(/Office|commission|1234500000|Signed terms|P-001/);
  const change = (action: string, revision: number) => ({ ...cmd(action, revision), policyId: first.id, setupRevision: 7 });
  await submit({ ...change('number', 2), policyNumber: 'P-001' });
  await submit({ ...change('replace', 3), replaces: two.number, reason: 'Wrong link' }, 409);
  const note = { ...change('replace', 3), replaces: one.number, reason: 'Policy number supplied' };
  await submit(note, 409);
  const corrections = 'brokerage/corrections';
  const { id: caseId } = await send<{ id: string }>(corrections, {
    ...note,
    revision: 0,
    policyRevision: 3,
    eventRevision: 0,
    postingDate: initial.corrections!.today,
    evidence: 'Number confirmed by insurer',
  });
  await call(corrections, { ...cmd('approve', 1), setupRevision: 7, caseId, reason: 'Checked evidence' }, 200, approver);
  const replacement = (await list()).policies.find(p => p.id === first.id)!.notes.at(-1)!;
  expect(replacement.number).toBe('DN-0003');
  const revised = await pdf(await call(debit + replacement.number));
  expect(revised).toContain('P-001');
  expect(revised).toContain('Replaces ' + one.number);
  expect(await pdf(await call(debit + one.number))).toEqual(original);
  expect(await submit(issue)).toEqual(one);
  const delivery = { deliveredAt: '2026-05-23T09:00:00Z', evidence: 'Signed for' };
  await submit({ ...change('riskDelivery', 4), recipientId: randomUUID(), ...delivery }, 403);
  await submit({ ...change('riskDelivery', 4), recipientId: initial.insurers[0]!.recipients[0]!.id, ...delivery });
  expect((await list()).policies.find(p => p.id === first.id)?.cover).toBeUndefined();
  await submit({ ...change('fileCover', 5), kind: 'coverNote', original: 'Secure file CN-1', issuedAt: '2026-05-24T00:00:00Z' });
  await submit({ ...change('coverDelivery', 6), contactId: contact.id, ...delivery }, 409);
  await submit({ ...change('coverDelivery', 6), contactId: randomUUID(), ...delivery, deliveredAt: '2026-05-25T00:00:00Z' }, 403);
  await submit({ ...change('coverDelivery', 6), contactId: contact.id, ...delivery, deliveredAt: '2026-05-25T00:00:00Z' });
  const register = await list();
  expect(register.policies).toHaveLength(2);
  expect(register.policies.find(p => p.id === first.id)).toMatchObject({
    revision: 7,
    policyNumber: 'P-001',
    cover: { delivery: { recipient: 'Reader', recipientId: contact.id } },
    riskDelivery: { ...delivery, recipientId: initial.insurers[0]!.recipients[0]!.id },
    notes: [{ number: one.number }, { number: 'DN-0003', replaces: one.number }],
  });
  expect(await ordinary()).toEqual(before);
  const migrationPassphrase = randomUUID();
  const backup = async (includeSecrets: boolean) => {
    const { run } = await send<{ run: { id: string } }>('backups/run', { includeSecrets, ...(includeSecrets ? { migrationPassphrase } : {}) }, 201);
    const bytes = Buffer.from(await (await call('backups/' + run.id + '/download')).arrayBuffer());
    const json = gunzipSync(bytes).toString();
    expect(json).not.toMatch(/0000000123|Private insurer|Secure file CN-1|Signed terms A/);
    return { bytes, tables: JSON.parse(json).tables };
  };
  const stripped = await backup(false);
  expect(stripped.tables.brokerage_records.every((r: { snapshotEnc: unknown }) => r.snapshotEnc === null)).toBe(true);
  stripped.tables.brokerage_records.find((r: { number: string }) => r.number === 'DN-0003').sequence = 1;
  expect(() =>
    restoreRecords(
      stripped.tables,
      workspace.id,
      stripped.tables.brokerage_records.map((r: { createdAt: string }) => ({ ...r, createdAt: new Date(r.createdAt) })),
      env.ENCRYPTION_KEY,
    ),
  ).toThrow(/archive/);
  const { bytes } = await backup(true);
  const fresh = createApp({ env: config(), db: target, pdfRenderer });
  const post = (route: string, input: object) =>
    fresh.request('/api/v1/auth/' + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) });
  const restore = await post('setup/restore', { archiveBase64: bytes.toString('base64'), migrationPassphrase });
  expect(restore.status, await restore.clone().text()).toBe(201);
  const restored = (await post('login', credentials)).headers.get('set-cookie')!.split(';')[0]!;
  const get = (url: string) => fresh.request('/api/v1/' + url, { headers: { cookie: restored } });
  expect(await pdf(await get(debit + one.number))).toEqual(original);
  expect(((await (await get(path)).json()) as PolicyRegister).policies).toEqual(register.policies);
  // Simulate an upgraded active workspace which lacks the newly required payment instructions.
  const unconfigured = (await store.read(workspace.id, 8)).find(r => r.revision === 5)!;
  const changeAccess = (revision: number, snapshotEnc: string | null) =>
    store.transaction(workspace.id, {}, tx => {
      tx.append = { ...head!, revision, status: 'active', action: 'save', requestId: randomUUID(), snapshotEnc };
    });
  await changeAccess(8, unconfigured.snapshotEnc);
  expect((await list()).canIssue).toBe(false);
  await submit({ ...change('replace', 7), setupRevision: 8, replaces: 'DN-0003', reason: 'Incomplete' }, 409);
  expect(await pdf(await call(debit + one.number))).toEqual(original);
  if (!db) {
    renderer.revoke = () => changeAccess(9, null);
    await call(debit + one.number, undefined, 403);
  }
}
it('INS04 registers insurers, preserves debit notes and restores policy evidence in memory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ins04-'));
  try {
    await exercise(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);
const cluster = process.env.INS01_POSTGRES;
it.skipIf(!cluster)(
  'INS04 serializes concurrent issues on PostgreSQL and preserves rendered debit notes',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ins04-'));
    const url = cluster + '/ins04_policies',
      fresh = cluster + '/ins04_restore';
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
  90000,
);

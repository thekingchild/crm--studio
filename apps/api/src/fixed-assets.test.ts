import { expect, it } from 'vitest';
import { createDb, eq, workspaces } from '@crm-studio/db';
import { depreciationSchedule, type AssetCommand, type AssetRegister, type AssetPost, type AssetEvent, type AccountingAccountDto } from '@crm-studio/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';

it('uses cumulative minor units and handles a leap-year service period', () => {
  const terms = { costMinor: 1100, residualMinor: 100, lifeMonths: 3, inService: '2024-02-15', policy: 'monthly' as const };
  const monthly = depreciationSchedule(terms);
  expect(monthly.map(r => r.chargeMinor)).toEqual([333, 334, 333]);
  const daily = depreciationSchedule({ ...terms, policy: 'daily' });
  expect(daily[0]?.chargeMinor).toBe(167);
  expect(daily.at(-1)).toMatchObject({ date: '2024-05-14', bookMinor: 100 });
  expect(depreciationSchedule({ ...terms, costMinor: Number.MAX_SAFE_INTEGER, lifeMonths: 600 }).at(-1)?.bookMinor).toBe(100);
});
async function exercise(postgres: boolean) {
  const database = postgres ? createDb(process.env.SUPPLEMENT_TEST_DATABASE_URL!) : null;
  const app = createApp({ env: loadEnv({ NODE_ENV: 'test' }), ...(database ? { db: database.db } : {}) });
  let cookie = '',
    ws = '';
  async function send(url: string, body?: unknown, status = 200, auth = cookie) {
    const res = await app.request('/api/v1/' + url, {
      method: !body ? 'GET' : url === 'accounting/period-lock' ? 'PUT' : 'POST',
      headers: { cookie: auth, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    expect(res.status, url + ' ' + JSON.stringify(data).slice(0, 260)).toBe(status);
    return { data, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '' };
  }
  try {
    cookie = (
      await send(
        'auth/setup',
        {
          workspaceName: 'Asset fixture',
          adminName: 'Owner',
          adminEmail: 'owner@example.test',
          password: 'StrongPassword1!',
          timezone: 'Africa/Lagos',
          defaultCurrency: 'NGN',
        },
        201,
      )
    ).cookie;
    ws = (await send('auth/me')).data.workspace.id;
    const path = 'accounting/assets';
    const read = async (): Promise<AssetRegister> => (await send(path)).data;
    await send(path, undefined, 401, '');
    const accounts: AccountingAccountDto[] = (await send('accounting/accounts')).data.accounts;
    const account = (n: string) => accounts.find(a => a.number === n)!.id;
    const acquire = {
      action: 'acquire' as const,
      tag: 'FA-01',
      name: 'Studio equipment',
      evidence: 'Supplier invoice A1',
      policyReference: 'Fixture approval',
      rounding: 'cumulative_half_up' as const,
      costId: account('1740'),
      accumulatedId: account('1780'),
      expenseId: account('5110'),
      acquiredOn: '2026-01-01',
      inService: '2026-01-01',
      costMinor: 130001,
      residualMinor: 10001,
      lifeMonths: 12,
      policy: 'monthly' as const,
      source: { kind: 'purchase' as const, paymentId: account('1201') },
    };
    const preview = async (command: AssetCommand, status = 200) => (await send(path + '/preview', command, status)).data;
    const prepare = async (command: AssetCommand): Promise<AssetPost> => ({ requestId: crypto.randomUUID(), command, token: (await preview(command)).token });
    const post = async (input: AssetPost): Promise<AssetEvent> => (await send(path, input, 201)).data.event;
    const { role } = (await send('roles', { name: 'Asset viewer', permissions: ['accounting:read'] }, 201)).data;
    const email = 'viewer@example.test';
    const { temporaryPassword } = (await send('members/invite', { name: 'Viewer', email, roleId: role.id }, 201)).data;
    const reader = (await send('auth/login', { email, password: temporaryPassword }, 200, '')).cookie;
    const purchase = await prepare(acquire);
    expect((await read()).assets).toHaveLength(0);
    await send(path, purchase, 403, reader);
    await send(path, { ...purchase, command: { ...acquire, costMinor: 130002 } }, 409);
    await preview({ ...acquire, costId: crypto.randomUUID() }, 409);
    await preview({ ...acquire, expenseId: acquire.costId }, 409);
    const [first, retry] = await Promise.all([post(purchase), post(purchase)]);
    expect(first).toEqual(retry);
    await preview(acquire, 409);
    const assetId = first.assetId;
    const dep = { action: 'depreciate' as const, assetId, revision: 1, through: '2026-01-31' };
    const run = await prepare(dep);
    const posted = await post(run);
    expect(posted.depreciationMinor).toBe(10000);
    await send(path, { ...run, requestId: crypto.randomUUID() }, 409);
    await preview({ ...dep, revision: 2 }, 409);
    const disposal = {
      action: 'dispose' as const,
      assetId,
      revision: 2,
      date: '2026-02-14',
      proceedsMinor: 120000,
      cashId: account('1201'),
      gainId: account('4100'),
      lossId: account('5110'),
      reason: 'Sale reference 44',
    };
    expect(await preview(disposal)).toMatchObject({ depreciationMinor: 5000, gainMinor: 4999 });
    const sale = await post(await prepare(disposal));
    expect(sale.journalIds).toHaveLength(2);
    const sold = await read();
    expect(sold.assets[0]).toMatchObject({ status: 'disposed', bookMinor: 0 });
    expect(sold.reconciliation.map(r => r.ledgerMinor)).toEqual([0, 0]);
    await preview({ ...dep, revision: 3 }, 409);
    const reverse = { action: 'reverse' as const, assetId, revision: 3, targetId: sale.requestId, reason: 'Sale cancelled' };
    await preview({ ...reverse, targetId: first.requestId }, 409);
    const correction = await post(await prepare(reverse));
    expect(correction.journalIds).toHaveLength(2);
    const restored = await read();
    expect(restored.assets[0]).toMatchObject({ status: 'active', bookMinor: 120001 });
    expect(restored.reconciliation.map(r => r.ledgerMinor)).toEqual([130001, 10000]);
    expect(restored.reconciliation.every(r => r.differenceMinor === 0)).toBe(true);
    const { report } = (await send('accounting/reports/trial_balance?from=2026-01-01&to=2026-02-28')).data;
    for (const row of restored.reconciliation) {
      const balance = report.rows.find((r: { accountId: string }) => r.accountId === row.accountId);
      expect(row.registerMinor).toBe(row.role === 'cost' ? balance.debitMinor : balance.creditMinor);
    }
    expect(report.rows.at(-1).debitMinor).toBe(report.rows.at(-1).creditMinor);
    const draft = (
      await send(
        'accounting/journals',
        {
          postingDate: acquire.acquiredOn,
          requestId: crypto.randomUUID(),
          memo: 'Second purchase',
          lines: [
            { accountId: acquire.costId, debitMinor: acquire.costMinor },
            { accountId: acquire.source.paymentId, creditMinor: acquire.costMinor },
          ],
        },
        201,
      )
    ).data.journal;
    const journalPath = 'accounting/journals/' + draft.id;
    await send(journalPath + '/post', {});
    expect((await read()).reconciliation[0]?.differenceMinor).toBe(acquire.costMinor);
    const link = { ...acquire, tag: 'FA-02', source: { kind: 'link' as const, journalId: draft.id, line: 0 } };
    const linked = await post(await prepare(link));
    expect(linked.journalIds).toEqual([]);
    expect((await read()).reconciliation[0]?.differenceMinor).toBe(0);
    await preview({ ...link, tag: 'FA-03' }, 409);
    const reversal = { postingDate: acquire.acquiredOn, reason: 'Incorrect purchase' };
    await send(journalPath + '/reverse', reversal, 409);
    await post(await prepare({ ...reverse, assetId: linked.assetId, revision: 1, targetId: linked.requestId }));
    await send(journalPath + '/reverse', reversal);
    const lock = 'accounting/period-lock';
    const through = dep.through;
    const { snapshot, revision } = (await send(lock + '/preview?through=' + through + '&bank=0')).data;
    await send(lock, {
      action: 'close',
      revision,
      token: snapshot.token,
      checkBank: false,
      through,
      reason: 'Close January',
      exceptionNote: 'Bank review separate',
    });
    await preview({ ...reverse, revision: 4, targetId: posted.requestId }, 409);
    await preview({ ...acquire, tag: 'NEW' }, 409);
    expect(await post(run)).toEqual(posted);
    const finish = await post(await prepare({ ...dep, revision: 4, through: '2026-12-31' }));
    expect(finish.journalIds).toHaveLength(11);
    expect((await read()).assets.find(a => a.id === assetId)?.bookMinor).toBe(acquire.residualMinor);
    const retired = await post(await prepare({ ...disposal, revision: 5, date: '2026-12-31', proceedsMinor: 0 }));
    expect(retired.journalIds).toHaveLength(1);
    expect((await read()).reconciliation.every(r => r.ledgerMinor === 0 && r.differenceMinor === 0)).toBe(true);
  } finally {
    if (database) {
      if (ws) await database.db.delete(workspaces).where(eq(workspaces.id, ws));
      await database.queryClient.end();
    }
  }
}
it('keeps purchases, depreciation, disposal, retries and reversal reconciled', () => exercise(false));
it.skipIf(!process.env.SUPPLEMENT_TEST_DATABASE_URL)('serializes asset posting and honors period locks in PostgreSQL', () => exercise(true), 45000);

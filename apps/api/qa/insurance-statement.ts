import { expect } from 'vitest';
import type { Reconciliation, StatementPreview, StatementSummary } from '@crm-studio/shared';

type Send = <T>(path: string, body?: unknown, status?: number) => Promise<T>;
export function statementCsv(accountId: string, date: string, amounts: number[], opening = 0) {
  const csv =
    'date,reference,debit,credit,currency\n' + amounts.map((n, i) => [date, 'Private match ' + i, n < 0 ? -n : '', n > 0 ? n : '', 'NGN'].join(',')).join('\n');
  return {
    accountId,
    currency: 'NGN',
    from: date,
    to: date,
    opening: String(opening),
    closing: String(amounts.reduce((a, b) => a + b, opening)),
    csv,
    delimiter: ',',
    dateFormat: 'YYYY-MM-DD',
    columns: { date: 'date', reference: 'reference', debit: 'debit', credit: 'credit', currency: 'currency' },
  };
}
export async function statementFixture(send: Send, bank: string, date: string, amounts: number[], office = false, opening = 0) {
  const path = (office ? 'accounting' : 'brokerage') + '/statements';
  const input = statementCsv(bank, date, amounts, opening);
  const preview = await send<StatementPreview>(path + '/preview', input);
  const commit = () => send<{ statement: StatementSummary }>(path, { ...input, fingerprint: preview.fingerprint });
  const { statement } = await commit();
  expect((await commit()).statement.id).toBe(statement.id);
  const url = path + '/' + statement.id;
  const get = () => send<Reconciliation>(url);
  const act = (version: number, action: object, status = 200) => send<Reconciliation>(url + '/review', { version, action }, status);
  const match = async () => {
    let detail = await get();
    for (const s of detail.lines) {
      // Use the small transfer legs for a grouped debit before touching a
      // larger remittance. Posting IDs are random even on the same day.
      for (const m of [...detail.ledger].sort((a, b) => Math.abs(a.remainingMinor) - Math.abs(b.remainingMinor))) {
        const amountMinor = Math.min(Math.abs(s.remainingMinor), Math.abs(m.remainingMinor));
        if (!amountMinor || Math.sign(s.remainingMinor) !== Math.sign(m.remainingMinor)) continue;
        detail = await act(detail.statement.version, { kind: 'match', lineId: s.id, ledgerId: m.id, amountMinor });
        s.remainingMinor -= Math.sign(s.remainingMinor) * amountMinor;
      }
    }
    return detail;
  };
  const sign = async () => act((await match()).statement.version, { kind: 'sign' });
  return { get, act, match, sign, url, commit, statement };
}

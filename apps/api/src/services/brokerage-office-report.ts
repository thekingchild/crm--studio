import { planningSum, type OfficeActivity, type BrokerageReportFilter } from '@crm-studio/shared';
import type { BookTransaction } from './brokerage-store.js';
import type { Book } from './brokerage-bank.js';

// The invoice and payment ledgers explain service activity. Only posted income
// accounts contribute to combined income, including credits and reversals.
export function officeActivity(tx: BookTransaction, book: Book, { from, through }: BrokerageReportFilter): OfficeActivity {
  const { accounts } = tx.ledger;
  const trial = [...accounts.values()]
    .filter(a => !a.isGroup)
    .sort((a, b) => a.number.localeCompare(b.number))
    .map(a => ({
      id: a.id,
      label: a.number + ' ' + a.name,
      openingMinor: 0,
      debitMinor: 0,
      creditMinor: 0,
      closingMinor: 0,
    }));
  const byId = new Map(trial.map(a => [a.id, a]));
  const result: OfficeActivity = {
    trial,
    journals: [],
    pendingPostings: [...tx.ledger.events.values()].some(e => !e.processedAt),
    serviceIncomeMinor: 0,
    commissionIncomeMinor: 0,
    otherIncomeMinor: 0,
    totalIncomeMinor: 0,
    bankMinor: 0,
  };
  for (const j of tx.journals) {
    if (j.status !== 'posted' || j.postingDate > through) continue;
    const row = {
      id: j.id,
      date: j.postingDate,
      voucher: j.voucher,
      sourceType: j.sourceType,
      sourceId: j.sourceId,
      serviceMinor: 0,
      commissionMinor: 0,
      otherMinor: 0,
      bankMinor: 0,
    };
    for (const l of j.lines) {
      const a = accounts.get(l.accountId)!;
      const account = byId.get(l.accountId)!;
      const delta = l.debitMinor - l.creditMinor;
      account.closingMinor = planningSum(account.closingMinor, delta);
      if (j.postingDate < from) {
        account.openingMinor = planningSum(account.openingMinor, delta);
        continue;
      }
      account.debitMinor = planningSum(account.debitMinor, l.debitMinor);
      account.creditMinor = planningSum(account.creditMinor, l.creditMinor);
      if (a.id === book.officeAccountId) row.bankMinor = planningSum(row.bankMinor, delta);
      if (a.accountClass !== 'income') continue;
      if (a.id === book.controls.commissionIncome) row.commissionMinor = planningSum(row.commissionMinor, -delta);
      else if (a.systemKey === 'revenue' || a.systemKey === 'return') row.serviceMinor = planningSum(row.serviceMinor, -delta);
      else row.otherMinor = planningSum(row.otherMinor, -delta);
    }
    if (j.postingDate >= from) {
      result.journals.push(row);
      result.serviceIncomeMinor = planningSum(result.serviceIncomeMinor, row.serviceMinor);
      result.commissionIncomeMinor = planningSum(result.commissionIncomeMinor, row.commissionMinor);
      result.otherIncomeMinor = planningSum(result.otherIncomeMinor, row.otherMinor);
    }
  }
  result.journals.sort((a, b) => a.date.localeCompare(b.date) || a.voucher.localeCompare(b.voucher));
  result.bankMinor = byId.get(book.officeAccountId)!.closingMinor;
  result.totalIncomeMinor = planningSum(result.serviceIncomeMinor, result.commissionIncomeMinor, result.otherIncomeMinor);
  return result;
}

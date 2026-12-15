import { planningSum, taxPortion } from '@crm-studio/shared';
import { describe, expect, it } from 'vitest';
import { commissionMinor, examples, levy, placementFor, premiumMinor, vatExamples, withholdingExamples, zero } from '../qa/insurance-fixtures.js';

// Check the arithmetic of the proposed entries independently of either store.
// Later cards can compare observed balances to the same step.after snapshots.
const policy = placementFor('INS01-customer');
const debitNormal = new Set(['clientBank', 'officeBank', 'receivable', 'inTransit']);
describe('INS01 • ' + policy.label, () => {
  for (const [name, steps] of Object.entries(examples)) {
    it('balances each book after every action in ' + name, () => {
      const balances = { ...zero };
      let outstanding = premiumMinor;
      const receipts = new Map<string, string>();
      const notices = new Set<string>();
      let lastReceipt = 0;
      let placed = false;
      for (const step of steps) {
        if (step.rejected) {
          expect(step.client).toBeUndefined();
          expect(step.office).toBeUndefined();
        }
        if (step.attemptedRemittance) expect(step.attemptedRemittance).toBe(balances.insurerPayable + 1);
        if (step.correction) {
          expect(receipts.get(step.correction.bankRef)).toBe(step.correction.original);
          expect(Date.parse(step.correction.date)).toBeGreaterThan(lastReceipt);
        }
        if (step.placementEvidence) placed = true;
        if (step.receipt) {
          const { at, bankRef, notice } = step.receipt;
          expect(Date.parse(at)).toBeGreaterThan(lastReceipt);
          lastReceipt = Date.parse(at);
          expect(receipts.has(bankRef)).toBe(false);
          expect(notices.has(notice)).toBe(false);
          receipts.set(bankRef, step.receipt.number);
          notices.add(notice);
          outstanding = planningSum(outstanding, -step.client!.clientBank!);
          expect(outstanding).toBe(step.receipt.outstanding);
        }
        for (const book of [step.client, step.office]) {
          if (!book) continue;
          expect(planningSum(...Object.values(book)), step.action).toBe(0);
          for (const key of Object.keys(book) as (keyof typeof zero)[]) {
            const signed = (book as Partial<typeof zero>)[key]!;
            balances[key] = planningSum(balances[key], debitNormal.has(key) ? signed : -signed);
            expect(balances[key], step.action).toBeGreaterThanOrEqual(0);
          }
        }
        expect(balances, step.action).toEqual({ ...zero, ...step.after });
        const { clientBank, insurerPayable, dueToOffice, unapplied, refundDue, officeBank, receivable, inTransit, income } = balances;
        expect(clientBank).toBe(planningSum(insurerPayable, dueToOffice, unapplied, refundDue));
        expect(income).toBe(planningSum(officeBank, receivable, inTransit));
        if (outstanding || !placed) expect(income).toBe(0);
      }
    });
  }

  it('rounds cumulative eligibility before subtracting each prior share under separate partial terms', () => {
    const fee = (eligible: number) => taxPortion(eligible, policy.commissionBps, 'half-up');
    expect(fee(policy.premiumMinor)).toBe(commissionMinor);
    let eligible = 0,
      earned = 0;
    const shares = [33_333_333, 33_333_333, 33_333_334].map(part => {
      eligible = planningSum(eligible, part);
      const share = fee(eligible) - earned;
      earned = planningSum(earned, share);
      return share;
    });
    expect(shares).toEqual([1_666_667, 1_666_666, 1_666_667]);
    expect(earned).toBe(commissionMinor);
    expect(fee(9)).toBe(0);
    expect(fee(10)).toBe(1);
  });

  it.each(vatExamples)('separates retained and separately billed consideration for $terms VAT', row => {
    const inclusive = row.terms === 'inclusive';
    const vat = taxPortion(commissionMinor, 750, 'half-up', inclusive ? 10750 : 10000);
    expect(row.vat).toBe(vat);
    expect(row.income).toBe(inclusive ? commissionMinor - vat : commissionMinor);
    expect(planningSum(row.receivable, row.separateVat)).toBe(planningSum(row.income, row.vat));
    expect(row.insurerPayable).toBe(premiumMinor - row.receivable);
    if (row.terms !== 'exclusive, full deduction approved') expect(row.receivable).toBe(commissionMinor);
  });

  it.each(withholdingExamples)('clears the fee with cash and $bps bps reviewed withholding', row => {
    expect(row.recoverable).toBe(taxPortion(commissionMinor, row.bps, 'half-up'));
    expect(planningSum(row.cash, row.recoverable)).toBe(commissionMinor);
    expect(Boolean(row.certificate)).toBe(row.recoverable > 0);
  });

  it('uses the eligible fee for the annual levy', () => {
    expect(levy.base).toBe(commissionMinor);
    expect(taxPortion(levy.base, levy.bps, 'half-up')).toBe(levy.amount);
  });
});

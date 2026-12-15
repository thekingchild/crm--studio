import { planningSum, toCsv, type BrokerageReport, type BrokerageRegister, type ReviewForm } from '@crm-studio/shared';

// Internal mappings only. A review must identify a specific form version
// and cover the entire requested period before its draft label can change.
type Mapping = {
  name: string;
  version: string;
  review?: ReviewForm['review'];
  fields: Record<string, { source: BrokerageRegister; value: (r: BrokerageReport) => number }>;
};
const mappings: Mapping[] = [
  {
    name: 'Premium and client funds',
    version: '1',
    fields: {
      premium_demanded: { source: 'premiums', value: r => r.activity.demandedMinor },
      premium_applied: { source: 'premiums', value: r => r.activity.collectedMinor },
      returns_recognised: { source: 'returns', value: r => r.activity.returnedMinor },
      refunds_paid: { source: 'returns', value: r => r.activity.refundedMinor },
      insurer_remittances: { source: 'insurers', value: r => r.finance!.activity.remittedMinor },
      client_bank_closing: { source: 'movements', value: r => r.finance!.heldMinor },
    },
  },
  {
    name: 'Commission and tax',
    version: '1',
    fields: {
      commission_earned: { source: 'commissions', value: r => r.finance!.activity.earnedMinor },
      commission_income: { source: 'commissions', value: r => r.finance!.activity.incomeMinor },
      ...taxFields(),
    },
  },
];
function taxFields() {
  const fields: Mapping['fields'] = {};
  for (const name of ['vatMinor', 'separateVatMinor', 'withholdingMinor', 'levyBaseMinor', 'levyMinor'] as const)
    fields[name] = { source: 'tax', value: r => r.finance!.commissions.reduce((total, c) => planningSum(total, c[name]), 0) };
  return fields;
}
export function reviewForms(from: string, through: string, complete: boolean): ReviewForm[] {
  return mappings.map(({ name, version, review }) =>
    complete && review && review.from <= from && review.through >= through ? { name, version, status: 'Reviewed', review } : { name, version, status: 'Draft' },
  );
}

type Row = Parameters<typeof toCsv>[1][number];
export function registerCsv(register: BrokerageRegister, r: BrokerageReport) {
  const { from, through, policies, finance } = r;
  const byId = new Map(policies.map(p => [p.id, p]));
  const identity = ['policy_id', 'reference', 'policy_number', 'customer_id', 'customer', 'insurer_id', 'insurer', 'class', 'debit_note'];
  function policy(id: string | null) {
    const p = id && byId.get(id);
    return p ? [p.id, p.reference, p.policyNumber, p.customerId, p.customer, p.insurerId, p.insurer, p.insuranceClass, p.note] : identity.map(() => '');
  }
  function csv(headers: string[], rows: Row[]) {
    return toCsv(
      ['from', 'through', 'currency', 'unit', ...headers],
      rows.map(row => [from, through, 'NGN', 'kobo', ...row]),
    );
  }
  switch (register) {
    case 'premiums':
      return csv(
        [...identity, 'issued', 'due', 'cancelled', 'demanded_period', 'applied_period', 'demand_to_date', 'applied_to_date', 'outstanding', 'receipt_events'],
        policies.map(p => [
          ...policy(p.id),
          p.issuedOn,
          p.due,
          p.cancelledOn,
          p.activity.demandedMinor,
          p.activity.collectedMinor,
          p.demandMinor,
          p.receivedMinor,
          p.outstandingMinor,
          r.receipts
            .filter(e => e.policyId === p.id)
            .map(e => [e.date, e.number, e.id, e.amountMinor].join(' / '))
            .join(' | '),
        ]),
      );
    case 'returns':
      return csv(
        [...identity, 'case_id', 'date', 'stage', 'event_id', 'original_id', 'amount'],
        r.returns.map(e => [...policy(e.policyId), e.caseId, e.date, e.kind, e.id, e.sourceId, e.amountMinor]),
      );
    case 'renewals':
      return csv(
        [...identity, 'expiry', 'inception', 'premium'],
        r.issues
          .filter(e => e.kind === 'renewal')
          .map(e => [...policy(e.policyId), e.date, byId.get(e.policyId)!.inception, byId.get(e.policyId)!.demandMinor]),
      );
    case 'insurers': {
      const rows: Row[] = [];
      for (const i of finance!.insurers) {
        let balance = i.openingMinor;
        rows.push([i.id, i.name, 'opening', from, '', '', '', '', '', balance]);
        for (const e of i.entries) {
          balance = planningSum(balance, e.creditMinor, -e.debitMinor);
          rows.push([i.id, i.name, e.kind, e.date, e.id, e.policyId, byId.get(e.policyId)?.reference, e.debitMinor, e.creditMinor, balance]);
        }
        rows.push([i.id, i.name, 'closing', through, '', '', '', '', '', i.closingMinor]);
      }
      return csv(['insurer_id', 'insurer', 'entry', 'date', 'event_id', 'policy_id', 'reference', 'debit', 'credit', 'balance'], rows);
    }
    case 'commissions':
    case 'tax': {
      const tax = register === 'tax';
      return csv(
        [
          ...identity,
          'date',
          'entry',
          'event_id',
          'source_id',
          'journal_id',
          'rule_version',
          'fee',
          'income',
          'deduction',
          ...(tax ? ['vat', 'separate_vat', 'withholding', 'levy_base', 'levy'] : []),
        ],
        finance!.commissions.map(c => [
          ...policy(c.policyId),
          c.date,
          c.kind,
          c.id,
          c.eventId,
          c.journalId,
          c.ruleVersion,
          c.feeMinor,
          c.incomeMinor,
          c.deductionMinor,
          ...(tax ? [c.vatMinor, c.separateVatMinor, c.withholdingMinor, c.levyBaseMinor, c.levyMinor] : []),
        ]),
      );
    }
    case 'movements': {
      let balance = finance!.trial.find(t => t.account === 'clientBank')!.openingMinor;
      const rows: Row[] = [];
      const boundary = (date: string, entry: string, amount: number): Row => [
        ...policy(null),
        date,
        '',
        entry,
        '',
        '',
        '',
        '',
        '',
        amount,
        '',
        '',
        '',
        '',
        '',
        '',
        '',
      ];
      if (balance || finance!.movements.length) rows.push(boundary(from, 'opening', balance));
      for (const e of finance!.movements) {
        balance = planningSum(balance, e.debitMinor, -e.creditMinor);
        rows.push([
          ...policy(e.policyId),
          e.date,
          e.recordedOn,
          e.kind,
          e.id,
          e.sourceId,
          e.receipt,
          e.debitMinor,
          e.creditMinor,
          balance,
          e.insurerMinor,
          e.officeMinor,
          e.returnMinor,
          e.unappliedMinor,
          e.journalId,
          e.clientStatement,
          e.officeStatement,
        ]);
      }
      if (rows.length) rows.push(boundary(through, 'closing', finance!.heldMinor));
      return csv(
        [
          ...identity,
          'posted',
          'recorded',
          'entry',
          'event_id',
          'source_id',
          'receipt',
          'bank_debit',
          'bank_credit',
          'bank_balance',
          'insurer_change',
          'office_change',
          'return_change',
          'unapplied_change',
          'journal_id',
          'client_statement',
          'office_statement',
        ],
        rows,
      );
    }
    case 'aged':
      return csv(
        [...identity, 'source_id', 'due_on', 'days_overdue', 'outstanding'],
        finance!.aged.map(e => [...policy(e.policyId), e.sourceId, e.dueOn, e.daysOverdue, e.amountMinor]),
      );
    case 'follow-up': {
      // A handover is a queue of items to investigate. A bank exception can
      // concern a payment already in the list. Never total these rows as cash.
      const rows: Row[] = [];
      for (const issue of r.issues) {
        if (issue.kind !== 'notice' && issue.kind !== 'pendingNotice') continue;
        const status = issue.kind === 'notice' ? 'overdue_notice' : 'pending_notice';
        rows.push([...policy(issue.policyId), status, issue.date, issue.dueAt, issue.sourceId, '', '']);
      }
      for (const item of finance!.aged) rows.push([...policy(item.policyId), 'insurer_payable', item.dueOn, '', item.sourceId, item.amountMinor, '']);
      for (const p of policies) {
        const pos = p.finance!.position;
        if (pos.officeMinor) rows.push([...policy(p.id), 'office_payable', '', '', p.id, pos.officeMinor, pos.reservedOfficeMinor]);
        if (pos.returnMinor) rows.push([...policy(p.id), 'refund_due', '', '', p.id, pos.returnMinor, '']);
        if (pos.reservedInsurerMinor) rows.push([...policy(p.id), 'insurer_reservation', '', '', p.id, '', pos.reservedInsurerMinor]);
      }
      for (const item of r.reconciliation?.exceptions ?? [])
        rows.push([...policy(item.policyId ?? null), 'check_' + item.kind, item.date, '', item.sourceId, item.amountMinor, '']);
      return csv([...identity, 'review_only', 'review_date', 'notice_due_utc', 'source_id', 'amount', 'reserved'], rows);
    }
    case 'regulatory':
      return csv(
        ['status', 'form', 'version', 'reviewed_by', 'reviewed_on', 'authority', 'field', 'source_register', 'amount', 'policy_count', 'scope'],
        mappings.flatMap((form, index) => {
          const { status, review } = finance!.forms[index]!;
          return Object.entries(form.fields).map(([field, m]) => [
            status,
            form.name,
            form.version,
            review?.by,
            review?.on,
            review?.source,
            field,
            m.source,
            m.value(r),
            r.policies.length,
            r.scope,
          ]);
        }),
      );
  }
}

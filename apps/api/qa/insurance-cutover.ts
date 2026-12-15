import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { planningSum } from '@crm-studio/shared';
import { z } from 'zod';

// Offline rehearsal only. No workspace credentials, database connection,
// import path or journal posting. All references should be synthetic IDs.
const ref = z.string().trim().min(1).max(100);
const amount = z.int().nonnegative();
const date = z.iso.date();
const adjustment = z.strictObject({ reference: ref, reviewer: ref, reviewedOn: date });
const source = z.strictObject({ reference: ref, kind: z.enum(['invoice', 'journal']), adjustment: adjustment.optional() });
const receipt = z.strictObject({
  reference: ref,
  receivedOn: date,
  amountMinor: amount.positive(),
  remittedMinor: amount,
  transferredMinor: amount,
  refundedMinor: amount,
  insurerMinor: amount,
  officeMinor: amount,
  refundMinor: amount,
  unappliedMinor: amount,
});
const schedule = z.strictObject({
  version: z.literal(1),
  currency: z.literal('NGN'),
  through: date,
  clientStatementMinor: amount,
  officeStatementMinor: z.int(),
  officeOpeningMinor: z.int(),
  commissionReceivableMinor: amount,
  officeApproval: adjustment.optional(),
  policies: z.array(
    z.strictObject({ reference: ref, insurer: ref, premiumMinor: amount.positive(), receipts: z.array(receipt), priorEntries: z.array(source) }),
  ),
  otherFunds: z.array(z.strictObject({ reference: ref, receivedOn: date, amountMinor: amount.positive(), kind: z.enum(['unapplied', 'claim', 'recovery']) })),
});

export function previewCutover(input: unknown) {
  const batch = schedule.parse(input);
  const digest = createHash('sha256').update(JSON.stringify(batch)).digest('hex');
  const blockers: string[] = [];
  const seen = new Set<string>();
  function unique(kind: string, reference: string) {
    const id = kind + ':' + reference.toUpperCase();
    if (seen.has(id)) blockers.push('Duplicate ' + kind + ' reference');
    seen.add(id);
  }
  const { through } = batch;
  if (!batch.officeApproval || batch.officeApproval.reviewedOn > through) blockers.push('Office opening needs dated review');
  let cash = 0,
    insurer = 0,
    office = 0,
    refund = 0,
    unapplied = 0,
    unsupported = 0;
  const policies = batch.policies.map((policy, i) => {
    unique('policy', policy.reference);
    const row = 'Policy ' + (i + 1);
    for (const entry of policy.priorEntries) {
      unique(entry.kind, entry.reference);
      if (!entry.adjustment || entry.adjustment.reviewedOn > through) blockers.push(row + ' needs reviewed adjustment for prior ' + entry.kind);
    }
    let collected = 0,
      held = 0,
      due = 0,
      commission = 0;
    for (const [j, r] of policy.receipts.entries()) {
      unique('receipt', r.reference);
      if (r.receivedOn > through) blockers.push(row + ' receipt ' + (j + 1) + ' falls after cutover');
      const remainder = planningSum(r.amountMinor, -r.remittedMinor, -r.transferredMinor, -r.refundedMinor);
      if (remainder !== planningSum(r.insurerMinor, r.officeMinor, r.refundMinor, r.unappliedMinor))
        blockers.push(row + ' receipt ' + (j + 1) + ' does not balance');
      collected = planningSum(collected, r.amountMinor, -r.unappliedMinor);
      held = planningSum(held, remainder);
      due = planningSum(due, r.insurerMinor);
      commission = planningSum(commission, r.officeMinor);
      refund = planningSum(refund, r.refundMinor);
      unapplied = planningSum(unapplied, r.unappliedMinor);
    }
    if (collected > policy.premiumMinor) blockers.push(row + ' exceeds the premium');
    cash = planningSum(cash, held);
    insurer = planningSum(insurer, due);
    office = planningSum(office, commission);
    return {
      row: i + 1,
      receiptDates: policy.receipts.map(r => r.receivedOn),
      heldMinor: held,
      insurerMinor: due,
      officeMinor: commission,
      priorEntries: policy.priorEntries.length,
    };
  });
  for (const r of batch.otherFunds) {
    unique('receipt', r.reference);
    if (r.receivedOn > through) blockers.push('Other funds fall after cutover');
    cash = planningSum(cash, r.amountMinor);
    if (r.kind === 'unapplied') unapplied = planningSum(unapplied, r.amountMinor);
    else unsupported = planningSum(unsupported, r.amountMinor);
  }
  if (unsupported) blockers.push('Unsupported claims or recoveries need separate resolution');
  if (unapplied) blockers.push('Resolve unapplied funds before cutover');
  if (cash !== batch.clientStatementMinor) blockers.push('Client Bank statement differs');
  if (batch.officeStatementMinor !== batch.officeOpeningMinor) blockers.push('Office Bank statement differs');
  if (batch.commissionReceivableMinor !== office) blockers.push('Office commission receivable differs');
  return {
    mode: 'preview',
    through,
    digest,
    policies,
    clientBankMinor: cash,
    insurerMinor: insurer,
    officeMinor: office,
    refundMinor: refund,
    unappliedMinor: unapplied,
    unsupportedMinor: unsupported,
    officeBankMinor: batch.officeOpeningMinor,
    blockers,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const preview = previewCutover(JSON.parse(await readFile(process.argv[2]!, 'utf8')));
    console.log(JSON.stringify(preview, null, 2));
    if (preview.blockers.length) process.exitCode = 1;
  } catch {
    console.error('Expected a valid NGN rehearsal schedule. Check the input path, fields, dates and integer amounts.');
    process.exitCode = 2;
  }
}

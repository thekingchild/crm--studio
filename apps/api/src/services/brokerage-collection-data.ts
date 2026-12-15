import { z } from 'zod';
import { bankProofSchema, collectionDeadlines, localDay, noticeEntrySchema, type CollectionView, type InsurancePolicy } from '@crm-studio/shared';
import { decryptSecret } from '../lib/crypto.js';
import type { CollectionRecord } from './brokerage-store.js';

const text = z.string().min(1);
const instant = z.iso.datetime();
const money = z.int().nonnegative();
export const collectionSchema = z.strictObject({
  id: z.uuid(),
  policyId: z.uuid().nullable(),
  bank: bankProofSchema,
  timezone: text,
  ownerId: z.uuid(),
  owner: text,
  escalateToId: z.uuid(),
  escalateTo: text,
  verifiedAt: instant.optional(),
  verification: text.optional(),
  allocatedMinor: money,
  reviewMinor: money,
  log: z.array(noticeEntrySchema),
  document: z
    .strictObject({
      receipt: text,
      credit: text.optional(),
      issuedAt: instant,
      firm: text,
      licence: text,
      color: text,
      debit: text,
      reference: text,
      policyNumber: text.optional(),
      customer: text,
      insurer: text,
      commissionBps: z.int().min(0).max(10000),
      proposedMinor: money,
      remainingMinor: money,
    })
    .optional(),
});
export type Collection = z.infer<typeof collectionSchema>;
export function readCollection(row: CollectionRecord, key: string) {
  if (!row.snapshotEnc) throw new Error('Protected receipt data unavailable.');
  const data = collectionSchema.parse(JSON.parse(decryptSecret(row.snapshotEnc, key)));
  if (data.id !== row.collectionId || data.policyId !== row.policyId) throw new Error('Inconsistent receipt identity.');
  return data;
}

export function collectionViews(
  rows: CollectionRecord[],
  policies: Map<string, InsurancePolicy>,
  key: string,
  canVerify: boolean,
  canNotify: boolean,
  settled: Set<string>,
  voided: Set<string>,
  now = new Date(),
) {
  const seen = new Set<string>();
  const views: CollectionView[] = [];
  for (const row of rows) {
    // Resolve the latest revision before filtering. A former unmatched balance
    // must disappear from the review queue even for staff outside its new scope.
    if (seen.has(row.collectionId)) continue;
    seen.add(row.collectionId);
    if (!row.snapshotEnc || (row.policyId ? !policies.has(row.policyId) : !canVerify)) continue;
    const data = readCollection(row, key);
    const { bank, verifiedAt, allocatedMinor, reviewMinor, log, owner, escalateTo, document } = data;
    const deadlines = collectionDeadlines(bank.timing, data.timezone);
    const latest = log.at(-1);
    const state = !verifiedAt ? 'pending' : !data.policyId ? 'unmatched' : !allocatedMinor ? 'reviewOnly' : (latest?.action ?? 'prepared');
    const due = Date.parse(deadlines.noticeDueAt);
    const missed = state !== 'reviewOnly' && (state === 'delivered' ? Date.parse(latest!.at) > due : now.valueOf() > due);
    const lateVerification = !!verifiedAt && Date.parse(verifiedAt) > due;
    const insurerSettled = !!(verifiedAt && allocatedMinor && data.policyId && settled.has(data.policyId));
    const reversed = voided.has(row.collectionId);
    const remittanceAlert = !reversed && !insurerSettled && state !== 'reviewOnly' && localDay(now, data.timezone) >= deadlines.alertOn;
    const escalated = !!reviewMinor || state === 'unmatched' || state === 'failed' || (state !== 'delivered' && missed) || remittanceAlert;
    views.push({
      id: data.id,
      revision: row.revision,
      policyId: data.policyId,
      amountMinor: bank.amountMinor,
      allocatedMinor,
      reviewMinor,
      owner,
      escalateTo,
      reversed,
      escalated: !reversed && escalated,
      timing: bank.timing,
      valueDate: bank.valueDate,
      verifiedAt,
      receipt: document?.receipt,
      credit: document?.credit,
      remainingMinor: document?.remainingMinor,
      ...(canVerify ? { reference: bank.reference, proof: bank.proof, verification: data.verification } : {}),
      deadlines,
      lateVerification,
      missed,
      remittanceAlert,
      insurerSettled,
      state,
      log: canNotify ? log : [],
    });
  }
  return views.sort((a, b) => Number(b.escalated) - Number(a.escalated) || a.deadlines.noticeDueAt.localeCompare(b.deadlines.noticeDueAt));
}

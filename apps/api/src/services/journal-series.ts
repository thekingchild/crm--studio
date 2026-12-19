import { accountingJournals, and, documentNumberingConfigs, eq, type DbClient } from '@crm-studio/db';
import { DEFAULT_NUMBERING_CONFIGS, formatDocumentNumber, getResetPeriodKey, type NumberingConfig, type NumberingResetCycle } from '@crm-studio/shared';

export class JournalSeriesError extends Error {}
export type JournalSeries = NumberingConfig & { nextSequence: number; resetCycle: NumberingResetCycle; lastResetPeriod: string | null };

export function defaultJournalSeries(): JournalSeries {
  return { ...DEFAULT_NUMBERING_CONFIGS.journal, nextSequence: 1, lastResetPeriod: null };
}

// Use the posting date for tokens. A backdated entry must never rewind the active period's counter.
export function* journalNumbers(config: JournalSeries, postingDate: string) {
  const date = new Date(postingDate + 'T00:00:00Z');
  const period = getResetPeriodKey(config.resetCycle, date);
  const previous = config.lastResetPeriod;
  const lastResetPeriod = period && previous && previous > period ? previous : period;
  let sequence = period && previous && previous < period ? 1 : config.nextSequence;
  const random = config.mode === 'random_alnum' || config.mode === 'random_numeric';
  for (let i = 0; i < 25; i++) {
    const voucher = formatDocumentNumber(config, { date, sequenceNumber: sequence });
    if (!voucher.trim() || voucher.length > 140) throw new JournalSeriesError('Check the journal numbering pattern. Use 1 to 140 characters.');
    if (!random) sequence++;
    yield { voucher, nextSequence: sequence, lastResetPeriod };
  }
  throw new JournalSeriesError('Journal number already used. Check the pattern and next sequence in Document Numbering.');
}

export async function allocateJournalNumber(tx: DbClient, workspaceId: string, postingDate: string) {
  const table = documentNumberingConfigs;
  await tx
    .insert(table)
    .values({ workspaceId, documentType: 'journal', ...defaultJournalSeries() })
    .onConflictDoNothing();
  const [config] = await tx
    .select()
    .from(table)
    .where(and(eq(table.workspaceId, workspaceId), eq(table.documentType, 'journal')))
    .for('update');
  if (!config) throw new JournalSeriesError('Journal numbering is unavailable.');
  const j = accountingJournals;
  for (const { voucher, nextSequence, lastResetPeriod } of journalNumbers(config as JournalSeries, postingDate)) {
    const [used] = await tx
      .select({ id: j.id })
      .from(j)
      .where(and(eq(j.workspaceId, workspaceId), eq(j.sourceType, 'journal'), eq(j.voucher, voucher)))
      .limit(1);
    if (used) continue;
    await tx.update(table).set({ nextSequence, lastResetPeriod, updatedAt: new Date() }).where(eq(table.id, config.id));
    return voucher;
  }
  throw new JournalSeriesError('Journal numbering is unavailable.');
}

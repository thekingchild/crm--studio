import {
  accountingAccounts,
  accountingJournals,
  and,
  bankStatements,
  desc,
  eq,
  gatewaySettlements as table,
  gte,
  inArray,
  isNull,
  lte,
  or,
  payments,
  sql,
  type DbClient,
} from '@crm-studio/db';
import type { SettlementReport, SettlementSummary, SettlementTotal } from '@crm-studio/shared';
import { DrizzleAccountingStore, type AccountingState, type AccountingStore } from './accounting-store.js';
import type { PaymentRepository, StoredPayment } from './payment-repo.js';
import { AccountingError } from './accounting-service.js';

export type SettlementRecord = typeof table.$inferSelect;
type LinkedPayment = Pick<
  StoredPayment,
  'id' | 'invoiceId' | 'reference' | 'providerTransactionId' | 'amountMinor' | 'refundedMinor' | 'feeMinor' | 'currency' | 'metadata'
> & { status: string };
type Evidence = {
  receipts: LinkedPayment[];
  clearingId: string | undefined;
  bankId: string | undefined;
  journals: Pick<typeof accountingJournals.$inferSelect, 'id' | 'voucher' | 'sourceId' | 'currency' | 'lines'>[];
  duplicates: Set<string>;
  statements: string[];
};
const amounts = ['grossMinor', 'feesMinor', 'refundMinor', 'adjustmentMinor', 'netMinor'] as const;
type Group = Pick<SettlementTotal, 'provider' | 'currency' | 'payouts'> & Record<(typeof amounts)[number], bigint | string>;
function totals(groups: Group[]): SettlementTotal[] {
  return groups
    .map(group => {
      const read = (field: (typeof amounts)[number]) => {
        const value = Number(group[field]);
        if (!Number.isSafeInteger(value)) throw new AccountingError(409, 'Settlement totals exceed the supported range.');
        return value;
      };
      return {
        provider: group.provider,
        currency: group.currency,
        payouts: group.payouts,
        grossMinor: read('grossMinor'),
        feesMinor: read('feesMinor'),
        refundMinor: read('refundMinor'),
        adjustmentMinor: read('adjustmentMinor'),
        netMinor: read('netMinor'),
      };
    })
    .sort((a, b) => a.provider.localeCompare(b.provider) || a.currency.localeCompare(b.currency));
}
export interface SettlementStore {
  transferState(workspace: string, id: string): Promise<AccountingState>;
  withLedger<T>(workspace: string, id: string, work: (state: AccountingState, row: SettlementRecord) => T): Promise<T>;
  totals(workspace: string): Promise<SettlementTotal[]>;
  list(workspace: string, page: number): Promise<SettlementSummary[]>;
  find(workspace: string, id: string): Promise<SettlementRecord | undefined>;
  prior(workspace: string, report: SettlementReport, fingerprint: string): Promise<SettlementRecord | undefined>;
  save(row: SettlementRecord): Promise<SettlementRecord>;
  void(workspace: string, id: string, voided: NonNullable<SettlementSummary['voided']>): Promise<void>;
  evidence(workspace: string, report: SettlementReport, keys: string[]): Promise<Evidence>;
}
export function summary({ report, id, importedAt, importedBy, provider, payoutId, date, currency, netMinor, voided }: SettlementRecord): SettlementSummary {
  return { dateBasis: report.dateBasis ?? null, id, importedAt, importedBy, provider, payoutId, date, currency, netMinor, voided };
}
function sameReport(row: SettlementRecord, fingerprint: string) {
  if (row.voided) throw new AccountingError(409, 'This report was voided. Select a corrected report.');
  if (row.fingerprint !== fingerprint)
    throw new AccountingError(409, 'This payout already has different figures or references. Review it before importing a correction.');
  return row;
}
export function settlementWindow(date: string) {
  const day = Date.parse(date);
  return { from: new Date(day - 7 * 86400000).toISOString().slice(0, 10), to: new Date(day + 7 * 86400000).toISOString().slice(0, 10) };
}
export class MemorySettlementStore implements SettlementStore {
  private rows = new Map<string, SettlementRecord>();
  constructor(
    private payments: PaymentRepository,
    private accounts: AccountingStore,
  ) {}
  withLedger<T>(workspace: string, id: string, work: (state: AccountingState, row: SettlementRecord) => T) {
    return this.accounts.change(
      workspace,
      state => {
        const row = this.rows.get(id);
        if (!row || row.workspaceId !== workspace || row.voided) throw new AccountingError(409, 'Report unavailable or already voided.');
        return work(state, row);
      },
      { journalId: id, includeReversal: true },
    );
  }
  transferState(workspace: string, id: string) {
    return this.accounts.read(workspace, { journalId: id, includeReversal: true });
  }
  private scoped(workspace: string) {
    return [...this.rows.values()].filter(r => r.workspaceId === workspace);
  }
  async totals(workspace: string) {
    const groups = new Map<string, Group>();
    for (const { provider, currency, voided, report } of this.scoped(workspace)) {
      if (voided) continue;
      const key = provider + ':' + currency;
      const g = groups.get(key) ?? { provider, currency, payouts: 0, grossMinor: 0n, feesMinor: 0n, refundMinor: 0n, adjustmentMinor: 0n, netMinor: 0n };
      g.payouts++;
      for (const field of amounts) g[field] = BigInt(g[field]) + BigInt(report[field]);
      groups.set(key, g);
    }
    return totals([...groups.values()]);
  }
  async list(workspace: string, page: number) {
    return this.scoped(workspace)
      .reverse()
      .slice((page - 1) * 50, page * 50)
      .map(summary);
  }
  async find(workspace: string, id: string) {
    const row = this.rows.get(id);
    return row?.workspaceId === workspace ? row : undefined;
  }
  private existing(workspace: string, report: SettlementReport, fingerprint: string) {
    return this.scoped(workspace).find(
      row => row.fingerprint === fingerprint || (!row.voided && row.provider === report.provider && row.payoutId === report.payoutId),
    );
  }
  async prior(workspace: string, report: SettlementReport, fingerprint: string) {
    const row = this.existing(workspace, report, fingerprint);
    return row && sameReport(row, fingerprint);
  }
  async save(row: SettlementRecord) {
    const existing = this.existing(row.workspaceId, row.report, row.fingerprint);
    if (existing) return sameReport(existing, row.fingerprint);
    this.rows.set(row.id, row);
    return row;
  }
  async void(workspace: string, id: string, voided: NonNullable<SettlementSummary['voided']>) {
    await this.withLedger(workspace, id, (state, row) => {
      assertVoidable(state, id);
      this.rows.set(id, { ...row, voided });
    });
  }
  async evidence(workspace: string, report: SettlementReport, keys: string[]) {
    const state = await this.accounts.read(workspace);
    const { from, to } = settlementWindow(report.date);
    const other = this.scoped(workspace).filter(r => !r.voided && r.provider === report.provider && r.payoutId !== report.payoutId);
    const wanted = new Set(keys);
    return {
      bankId: [...state.accounts.values()].find(a => a.systemKey === 'bank')?.id,
      clearingId: [...state.accounts.values()].find(a => a.systemKey === 'clearing')?.id,
      receipts: await this.payments.listPayments(workspace, { provider: report.provider }),
      journals: [...state.journals.values()].filter(j => j.status === 'posted' && j.sourceType === 'payment'),
      duplicates: new Set(other.flatMap(row => row.movementKeys.filter(key => wanted.has(key)))),
      statements: [...state.statements.values()]
        .filter(s => s.status === 'open' && s.currency === report.currency && s.from <= to && s.to >= from)
        .map(s => s.id),
    };
  }
}
function assertVoidable(state: AccountingState, id: string) {
  if (state.journals.has(id) && ![...state.journals.values()].some(j => j.reversalOfId === id))
    throw new AccountingError(409, 'Reverse the posted settlement transfer before voiding this payout.');
}
const inWorkspace = (workspace: string) => eq(table.workspaceId, workspace);
export class DrizzleSettlementStore implements SettlementStore {
  constructor(private db: DbClient) {}
  transferState(workspace: string, id: string) {
    return new DrizzleAccountingStore(this.db).read(workspace, { journalId: id, includeReversal: true });
  }
  private async locked<T>(workspace: string, id: string, work: (tx: DbClient, row: SettlementRecord) => Promise<T>) {
    return this.db.transaction(async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'accounting:' + workspace},0))`);
      const [row] = await tx
        .select()
        .from(table)
        .where(and(inWorkspace(workspace), eq(table.id, id), isNull(table.voided)))
        .for('update');
      if (!row) throw new AccountingError(409, 'Report unavailable or already voided.');
      return work(tx, row);
    });
  }
  withLedger<T>(workspace: string, id: string, work: (state: AccountingState, row: SettlementRecord) => T) {
    return this.locked(workspace, id, (tx, row) =>
      new DrizzleAccountingStore(tx).change(workspace, state => work(state, row), { journalId: id, includeReversal: true }),
    );
  }
  async totals(workspace: string) {
    const { provider, currency, report } = table;
    const sum = (field: (typeof amounts)[number]) => sql<string>`sum((${report}->>${field})::bigint)::text`;
    return totals(
      await this.db
        .select({
          provider,
          currency,
          payouts: sql<number>`count(*)::int`,
          grossMinor: sum('grossMinor'),
          feesMinor: sum('feesMinor'),
          refundMinor: sum('refundMinor'),
          adjustmentMinor: sum('adjustmentMinor'),
          netMinor: sql<string>`sum(${table.netMinor})::text`,
        })
        .from(table)
        .where(and(inWorkspace(workspace), isNull(table.voided)))
        .groupBy(provider, currency),
    );
  }
  list(workspace: string, page: number) {
    const { id, importedAt, importedBy, provider, payoutId, date, currency, netMinor, voided } = table;
    return this.db
      .select({ id, importedAt, importedBy, provider, payoutId, date, currency, netMinor, voided, dateBasis: sql<'due' | null>`${table.report}->>'dateBasis'` })
      .from(table)
      .where(inWorkspace(workspace))
      .orderBy(desc(importedAt), desc(id))
      .limit(50)
      .offset((page - 1) * 50);
  }
  async find(workspace: string, id: string) {
    return (
      await this.db
        .select()
        .from(table)
        .where(and(inWorkspace(workspace), eq(table.id, id)))
        .limit(1)
    )[0];
  }
  async prior(workspace: string, report: SettlementReport, fingerprint: string) {
    const [row] = await this.db
      .select()
      .from(table)
      .where(
        and(
          inWorkspace(workspace),
          or(eq(table.fingerprint, fingerprint), and(eq(table.provider, report.provider), eq(table.payoutId, report.payoutId), isNull(table.voided))),
        ),
      )
      .limit(1);
    return row && sameReport(row, fingerprint);
  }
  async save(row: SettlementRecord) {
    const [created] = await this.db.insert(table).values(row).onConflictDoNothing().returning();
    const saved = created ?? (await this.prior(row.workspaceId, row.report, row.fingerprint));
    if (!saved) throw new AccountingError(409, 'Payout changed during import. Preview again.');
    return saved;
  }
  async void(workspace: string, id: string, voided: NonNullable<SettlementSummary['voided']>) {
    await this.locked(workspace, id, async tx => {
      await new DrizzleAccountingStore(tx).change(workspace, state => assertVoidable(state, id), { journalId: id, includeReversal: true });
      await tx
        .update(table)
        .set({ voided })
        .where(and(inWorkspace(workspace), eq(table.id, id)));
    });
  }
  async evidence(workspace: string, report: SettlementReport, keys: string[]) {
    const { from, to } = settlementWindow(report.date);
    const p = payments,
      j = accountingJournals,
      b = bankStatements;
    const { id, invoiceId, reference, providerTransactionId, amountMinor, refundedMinor, feeMinor, currency, status } = p;
    const receipts = await this.db
      .select({ id, invoiceId, reference, providerTransactionId, amountMinor, refundedMinor, feeMinor, currency, status, metadata: p.metadataJson })
      .from(p)
      .where(
        and(
          eq(p.workspaceId, workspace),
          eq(p.provider, report.provider),
          or(
            inArray(reference, report.lines.map(l => l.reference).filter(Boolean)),
            inArray(providerTransactionId, report.lines.map(l => l.transactionId).filter(Boolean)),
          ),
        ),
      );
    const [clearing, journals, duplicates, statements] = await Promise.all([
      this.db
        .select({ id: accountingAccounts.id, key: accountingAccounts.systemKey })
        .from(accountingAccounts)
        .where(and(eq(accountingAccounts.workspaceId, workspace), inArray(accountingAccounts.systemKey, ['clearing', 'bank']))),
      this.db
        .select({ id: j.id, sourceId: j.sourceId, voucher: j.voucher, lines: j.lines, currency: j.currency })
        .from(j)
        .where(
          and(
            eq(j.workspaceId, workspace),
            eq(j.status, 'posted'),
            eq(j.sourceType, 'payment'),
            inArray(
              j.sourceId,
              receipts.map(r => r.id),
            ),
          ),
        ),
      this.db.execute<{ key: string }>(sql`select distinct k.key from gateway_settlements s
        cross join lateral jsonb_array_elements_text(s.movement_keys) as k(key)
        where s.workspace_id=${workspace}::uuid and s.provider=${report.provider} and s.voided is null and s.payout_id<>${report.payoutId}
        and s.movement_keys ?| array(select jsonb_array_elements_text(${JSON.stringify(keys)}::jsonb))
        and k.key in (select jsonb_array_elements_text(${JSON.stringify(keys)}::jsonb))`),
      this.db
        .select({ id: b.id })
        .from(b)
        .where(and(eq(b.workspaceId, workspace), eq(b.status, 'open'), eq(b.currency, report.currency), lte(b.from, to), gte(b.to, from))),
    ]);
    return {
      bankId: clearing.find(a => a.key === 'bank')?.id,
      clearingId: clearing.find(a => a.key === 'clearing')?.id,
      receipts,
      journals,
      duplicates: new Set(duplicates.map(row => row.key)),
      statements: statements.map(row => row.id),
    };
  }
}

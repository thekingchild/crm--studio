import { databaseParties, resolveJournalParties, type PartyLookup } from './journal-parties.js';
import { allocateJournalNumber, defaultJournalSeries, journalNumbers, type JournalSeries } from './journal-series.js';
import { routeEvent } from './payment-mapping.js';
import { databasePeriod, memoryPeriod, type PeriodLoad, type PeriodReview, type PeriodWrite } from './period-close.js';
import type { PaymentRepository } from './payment-repo.js';
import {
  accountingAccounts,
  accountingAssetEvents,
  accountingPeriodDecisions,
  accountingEvents,
  accountingJournals,
  accountingSettings,
  bankStatements,
  gte,
  ne,
  and,
  desc,
  eq,
  isNull,
  lte,
  or,
  sql,
  workspaces,
  type DbClient,
} from '@crm-studio/db';
import type {
  AccountingLineDto,
  AssetEvent,
  FxQuery,
  AccountingLedgerDto,
  AccountingLedgerFilter,
  AccountingLedgerRow,
  StatementSummary,
} from '@crm-studio/shared';

export type AccountRecord = typeof accountingAccounts.$inferSelect;
export type AccountingEvent = typeof accountingEvents.$inferSelect;
type StoredJournal = typeof accountingJournals.$inferSelect;
type ManualFields = 'entryType' | 'referenceNumber' | 'referenceDate' | 'clearanceDate';
export type JournalRecord = Omit<StoredJournal, ManualFields> & Partial<Pick<StoredJournal, ManualFields>>;
export type AccountingSettings = typeof accountingSettings.$inferSelect;
export class AccountingPeriodPendingError extends Error {}
export class AccountingLedgerQueryError extends Error {}
export const LEDGER_PAGE_SIZE = 75;
export const LEDGER_EXPORT_LIMIT = 10_000;

export type StatementRecord = typeof bankStatements.$inferSelect;
type StatementLoad = { statementId: string } | { statementImport: Pick<StatementSummary, 'accountId' | 'from' | 'to' | 'fingerprint' | 'sourceHash'> };
export type AccountingLoad =
  | { fx: FxQuery }
  | PeriodLoad
  | StatementLoad
  | 'assets'
  | 'full'
  | 'configuration'
  | 'posting'
  | 'accountUsage'
  | { requestId: string; postingDate: string; lines: AccountingLineDto[] }
  | { journalId: string; includeReversal?: boolean; post?: boolean };

function manualLines(mode: AccountingLoad, journals: Map<string, JournalRecord> | undefined) {
  if (typeof mode !== 'object') return;
  if ('requestId' in mode) return mode.lines;
  if ('journalId' in mode && mode.post) {
    const draft = journals?.get(mode.journalId);
    if (draft?.status === 'draft') return draft.lines;
  }
}

export interface AccountingState {
  nextVoucher?: string;
  partyNames?: Map<string, string>;
  brokerage?: import('./brokerage-store.js').BookRecords;
  assetEvents?: AssetEvent[];
  periodReview?: PeriodReview;
  periodRecords?: PeriodWrite[];
  periodWrite?: PeriodWrite;
  settings: AccountingSettings | null;
  events: Map<string, AccountingEvent>;
  accounts: Map<string, AccountRecord>;
  journals: Map<string, JournalRecord>;
  bankLedger?: AccountingLedgerDto;
  statements: Map<string, StatementRecord>;
  accountUsage?: Map<string, boolean>;
  documentAccountIds?: Set<string>;
}

export interface AccountBalance {
  accountId: string;
  sourceType: string | null;
  transactionCurrency: string | null;
  openingMinor: number;
  movementMinor: number;
  transactionMinor: number;
}

interface AgingBalance {
  label: string;
  dueDate: string;
  currency: string;
  amountMinor: number;
}

export interface AccountingStore {
  journalParties: PartyLookup;
  taxAccountIds(workspaceId: string): Promise<Set<string>>;
  statements(workspaceId: string, page: number): Promise<StatementSummary[]>;
  read(workspaceId: string, mode?: AccountingLoad): Promise<AccountingState>;
  change<T>(workspaceId: string, mutate: (state: AccountingState) => T, mode?: AccountingLoad): Promise<T>;
  queryLedger?(workspaceId: string, currency: string, accounts: Set<string>, filters: AccountingLedgerFilter, allRows: boolean): Promise<AccountingLedgerDto>;
  queryBalances?(workspaceId: string, from: string, to: string, bySource: boolean): Promise<AccountBalance[]>;
  queryJournalPage?(workspaceId: string, page: number): Promise<{ rows: JournalRecord[]; total: number }>;
  querySourceJournals?(workspaceId: string, sourceType: string, sourceId: string): Promise<JournalRecord[]>;
  queryAging?(workspaceId: string, asOf: string, kind: 'receivables_aging' | 'payables_aging'): Promise<AgingBalance[]>;
}

export class DrizzleAccountingStore implements AccountingStore {
  readonly journalParties: PartyLookup;
  constructor(private readonly db: DbClient) {
    this.journalParties = databaseParties(db);
  }

  private documentAccountQuery(workspaceId: string) {
    return sql`
    select posting_account_id as id from invoices where workspace_id=${workspaceId} and posting_account_id is not null
    union select posting_account_id from credit_notes where workspace_id=${workspaceId} and posting_account_id is not null
    union select posting_account_id from recurring_invoices where workspace_id=${workspaceId} and posting_account_id is not null
    union select posting_account_id from expenses where workspace_id=${workspaceId} and posting_account_id is not null`;
  }
  async taxAccountIds(workspaceId: string) {
    const rows = await this.db.execute<{ id: string }>(sql`
      select distinct mapping.id from invoices i
      cross join lateral (values (i.live_tax#>>'{rules,vatAccountId}'),(i.live_tax#>>'{rules,whtAccountId}')) mapping(id)
      where i.workspace_id=${workspaceId}::uuid and i.live_tax is not null`);
    return new Set(rows.map(r => r.id));
  }
  statements(workspaceId: string, page: number) {
    const { id, accountId, currency, from, to, openingMinor, closingMinor, importedBy, importedAt, source, fingerprint, sourceHash, status, version } =
      bankStatements;
    return this.db
      .select({ id, accountId, currency, from, to, openingMinor, closingMinor, importedBy, importedAt, source, fingerprint, sourceHash, status, version })
      .from(bankStatements)
      .where(eq(bankStatements.workspaceId, workspaceId))
      .orderBy(desc(from), desc(id))
      .limit(50)
      .offset((page - 1) * 50);
  }

  private async load(db: Pick<DbClient, 'select' | 'execute'>, workspaceId: string, mode: AccountingLoad): Promise<AccountingState> {
    if (typeof mode === 'object' && 'fx' in mode) {
      const { currency, through } = mode.fx;
      const state = await this.load(db, workspaceId, 'configuration');
      const e = accountingEvents,
        j = accountingJournals;
      const sources = db
        .select({ id: e.id })
        .from(e)
        .where(and(eq(e.workspaceId, workspaceId), eq(e.currency, currency), lte(e.postingDate, through)));
      const events = await db
        .select()
        .from(e)
        .where(and(eq(e.workspaceId, workspaceId), eq(e.currency, currency), lte(e.postingDate, through)));
      const journals = await db
        .select()
        .from(j)
        .where(
          and(
            eq(j.workspaceId, workspaceId),
            lte(j.postingDate, through),
            eq(j.status, 'posted'),
            or(sql`${j.id} in (${sources})`, eq(j.sourceType, 'fx_revaluation'), eq(j.sourceType, 'fx_reversal')),
          ),
        );
      state.events = new Map(events.map(row => [row.id, row]));
      state.journals = new Map(journals.map(row => [row.id, row]));
      return state;
    }
    if (typeof mode === 'object' && 'period' in mode) {
      const state = await this.load(db, workspaceId, 'configuration');
      state.periodReview = await databasePeriod(db, workspaceId, state, mode);
      return state;
    }
    if (typeof mode === 'object' && ('statementId' in mode || 'statementImport' in mode)) {
      const t = bankStatements;
      const filter =
        'statementId' in mode
          ? eq(t.id, mode.statementId)
          : and(
              eq(t.accountId, mode.statementImport.accountId),
              or(
                eq(t.fingerprint, mode.statementImport.fingerprint),
                and(
                  ne(t.status, 'void'),
                  or(eq(t.sourceHash, mode.statementImport.sourceHash), and(lte(t.from, mode.statementImport.to), gte(t.to, mode.statementImport.from))),
                ),
              ),
            );
      const records = await db
        .select()
        .from(t)
        .where(and(eq(t.workspaceId, workspaceId), filter))
        .limit(2);
      const state = await this.load(db, workspaceId, 'configuration');
      state.statements = new Map(records.map(row => [row.id, row]));
      const statement = records[0];
      if (statement && 'statementId' in mode) {
        // Re-read posted lines inside the same accounting lock as the review decision.
        state.bankLedger = await this.queryLedger(
          workspaceId,
          statement.currency,
          new Set([statement.accountId]),
          { from: statement.from, to: statement.to, page: 1 },
          true,
          db,
        );
      }
      return state;
    }
    const pending = db
      .select()
      .from(accountingEvents)
      .where(and(eq(accountingEvents.workspaceId, workspaceId), isNull(accountingEvents.processedAt)))
      .orderBy(sql`case when ${accountingEvents.error} is null then 0 else 1 end`, accountingEvents.createdAt, accountingEvents.id)
      .limit(250);
    const journalWhere =
      typeof mode === 'object'
        ? 'requestId' in mode
          ? eq(accountingJournals.requestId, mode.requestId)
          : or(eq(accountingJournals.id, mode.journalId), mode.includeReversal ? eq(accountingJournals.reversalOfId, mode.journalId) : undefined)
        : mode === 'assets'
          ? and(
              eq(accountingJournals.status, 'posted'),
              sql`exists (
             select 1 from jsonb_array_elements(${accountingJournals.lines}) as l
             where l->>'accountId' in (
               select id::text from accounting_accounts
               where workspace_id=${workspaceId}::uuid and account_class='asset' and system_key is null
             )
           )`,
            )
          : mode === 'posting'
            ? sql`${accountingJournals.id} in (select pending.id from (${pending}) pending)`
            : undefined;
    const [accounts, journals, settings, events, usage, assetRows] = await Promise.all([
      db.select().from(accountingAccounts).where(eq(accountingAccounts.workspaceId, workspaceId)),
      mode === 'configuration' || mode === 'accountUsage'
        ? []
        : db
            .select()
            .from(accountingJournals)
            .where(and(eq(accountingJournals.workspaceId, workspaceId), journalWhere)),
      db.select().from(accountingSettings).where(eq(accountingSettings.workspaceId, workspaceId)).limit(1),
      pending,
      mode === 'accountUsage'
        ? db.execute<{ accountId: string; posted: boolean }>(sql`
            select line->>'accountId' as "accountId", bool_or(j.status = 'posted') as posted
            from accounting_journals j cross join lateral jsonb_array_elements(j.lines) line
            where j.workspace_id = ${workspaceId}::uuid group by line->>'accountId'
          `)
        : undefined,
      mode === 'assets' || mode === 'accountUsage' || (typeof mode === 'object' && 'includeReversal' in mode && mode.includeReversal)
        ? db
            .select({ event: accountingAssetEvents.event })
            .from(accountingAssetEvents)
            .where(eq(accountingAssetEvents.workspaceId, workspaceId))
            .orderBy(accountingAssetEvents.revision)
        : undefined,
    ]);
    return {
      assetEvents: assetRows?.map(r => r.event),
      statements: new Map(),
      accounts: new Map(accounts.map(row => [row.id, row])),
      journals: new Map(journals.map(row => [row.id, row])),
      settings: settings[0] ?? null,
      events: new Map(events.map(row => [row.id, row])),
      accountUsage: usage ? new Map(usage.map(row => [row.accountId, row.posted])) : undefined,
    };
  }

  read(workspaceId: string, mode: AccountingLoad = 'full') {
    return this.db.transaction(
      async tx => {
        await tx.execute(sql`set local statement_timeout = '15s'`);
        return this.load(tx, workspaceId, mode);
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  change<T>(workspaceId: string, mutate: (state: AccountingState) => T, mode: AccountingLoad = 'full'): Promise<T> {
    return this.db.transaction(async tx => {
      await tx.execute(sql`set local statement_timeout = '15s'`);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'accounting:' + workspaceId}, 0))`);
      const [workspace] = await tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
      if (!workspace) throw new Error('Workspace not found');
      const previous = await this.load(tx, workspaceId, mode);
      const state = copyState(previous);
      const lines = manualLines(mode, previous.journals);
      if (lines) state.partyNames = await resolveJournalParties(workspaceId, lines, databaseParties(tx));
      if (typeof mode === 'object' && 'requestId' in mode && !previous.journals.size) {
        state.nextVoucher = await allocateJournalNumber(tx, workspaceId, mode.postingDate);
      }
      if (mode === 'accountUsage') {
        // Read after acquiring the same workspace lock as the document selection trigger.
        const ids = await tx.execute<{ id: string }>(this.documentAccountQuery(workspaceId));
        state.documentAccountIds = new Set(ids.map(row => row.id));
      }
      const result = mutate(state);
      for (const event of state.assetEvents?.slice(previous.assetEvents?.length ?? 0) ?? []) {
        await tx.insert(accountingAssetEvents).values({ workspaceId, assetId: event.assetId, revision: event.revision, requestId: event.requestId, event });
      }
      if (state.periodWrite) {
        const { decision, snapshot } = state.periodWrite;
        await tx.insert(accountingPeriodDecisions).values({ workspaceId, revision: decision.revision, decision, snapshot });
      }
      if (state.settings && state.settings !== previous.settings) {
        const through = state.settings.closedThrough;
        if (through && through !== previous.settings?.closedThrough) {
          const [pending] = await tx
            .select({ id: accountingEvents.id })
            .from(accountingEvents)
            .where(and(eq(accountingEvents.workspaceId, workspaceId), isNull(accountingEvents.processedAt), lte(accountingEvents.postingDate, through)))
            .limit(1);
          if (pending) throw new AccountingPeriodPendingError();
        }
        await tx.insert(accountingSettings).values(state.settings).onConflictDoUpdate({ target: accountingSettings.workspaceId, set: state.settings });
      }
      for (const row of state.statements.values()) {
        const old = previous.statements.get(row.id);
        if (!old) await tx.insert(bankStatements).values(row);
        else if (old !== row)
          await tx
            .update(bankStatements)
            .set({ status: row.status, version: row.version, history: row.history })
            .where(and(eq(bankStatements.workspaceId, workspaceId), eq(bankStatements.id, row.id)));
      }
      const newAccounts = [...state.accounts.values()].filter(row => !previous.accounts.has(row.id));
      if (newAccounts.length) await tx.insert(accountingAccounts).values(newAccounts);
      for (const account of state.accounts.values()) {
        if (previous.accounts.has(account.id) && previous.accounts.get(account.id) !== account) {
          await tx.update(accountingAccounts).set(account).where(eq(accountingAccounts.id, account.id));
        }
      }
      for (const id of previous.accounts.keys()) {
        if (!state.accounts.has(id)) await tx.delete(accountingAccounts).where(eq(accountingAccounts.id, id));
      }
      for (const journal of state.journals.values()) {
        if (!previous.journals.has(journal.id)) await tx.insert(accountingJournals).values(journal);
        else if (previous.journals.get(journal.id) !== journal) {
          await tx.update(accountingJournals).set(journal).where(eq(accountingJournals.id, journal.id));
        }
      }
      for (const event of state.events.values()) {
        if (previous.events.get(event.id) !== event) {
          await tx
            .update(accountingEvents)
            .set({
              processedAt: event.processedAt,
              effectivePostingDate: event.effectivePostingDate,
              error: event.error,
            })
            .where(eq(accountingEvents.id, event.id));
        }
      }
      return result;
    });
  }

  async queryJournalPage(workspaceId: string, page: number) {
    return this.db.transaction(
      async tx => {
        await tx.execute(sql`set local statement_timeout = '15s'`);
        const scoped = eq(accountingJournals.workspaceId, workspaceId);
        const [rows, [total]] = await Promise.all([
          tx
            .select()
            .from(accountingJournals)
            .where(scoped)
            .orderBy(desc(accountingJournals.postingDate), desc(accountingJournals.id))
            .limit(LEDGER_PAGE_SIZE)
            .offset((page - 1) * LEDGER_PAGE_SIZE),
          tx
            .select({ count: sql<number>`count(*)`.mapWith(Number) })
            .from(accountingJournals)
            .where(scoped),
        ]);
        return { rows, total: total!.count };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  async querySourceJournals(workspaceId: string, sourceType: string, sourceId: string) {
    return this.db.transaction(
      async tx => {
        await tx.execute(sql`set local statement_timeout = '15s'`);
        const rows = await tx
          .select()
          .from(accountingJournals)
          .where(and(eq(accountingJournals.workspaceId, workspaceId), eq(accountingJournals.sourceType, sourceType), eq(accountingJournals.sourceId, sourceId)))
          .orderBy(accountingJournals.postingDate, accountingJournals.id)
          .limit(LEDGER_EXPORT_LIMIT + 1);
        if (rows.length > LEDGER_EXPORT_LIMIT)
          throw new AccountingLedgerQueryError('This source has over 10,000 journals. Use the paginated ledger to review it.');
        return rows;
      },
      { accessMode: 'read only' },
    );
  }

  async queryBalances(workspaceId: string, from: string, to: string, bySource: boolean): Promise<AccountBalance[]> {
    return this.db.transaction(
      async tx => {
        await tx.execute(sql`set local statement_timeout = '15s'`);
        const rows = await tx.execute<{
          accountId: string;
          sourceType: string | null;
          transactionCurrency: string | null;
          opening: string;
          movement: string;
          transaction: string;
        }>(sql`
        with lines as (
          select line->>'accountId' as account_id, line->>'transactionCurrency' as transaction_currency,
                 case when ${bySource} then j.source_type end as source_type,
                 (line->>'debitMinor')::bigint - (line->>'creditMinor')::bigint as net,
                 coalesce((line->>'transactionMinor')::bigint, 0) as original,
                 j.posting_date < ${from}::date as opening
          from accounting_journals j cross join lateral jsonb_array_elements(j.lines) line
          where j.workspace_id = ${workspaceId}::uuid and j.status = 'posted' and j.posting_date <= ${to}::date
        )
        select account_id as "accountId", source_type as "sourceType", transaction_currency as "transactionCurrency",
               coalesce(sum(net) filter (where opening), 0)::text as opening,
               coalesce(sum(net) filter (where not opening), 0)::text as movement,
               sum(sign(net) * original)::text as transaction
        from lines group by account_id, source_type, transaction_currency
      `);
        return rows.map(({ opening, movement, transaction, ...row }) => ({
          ...row,
          openingMinor: ledgerInteger(opening),
          movementMinor: ledgerInteger(movement),
          transactionMinor: ledgerInteger(transaction),
        }));
      },
      { accessMode: 'read only' },
    );
  }

  async queryAging(workspaceId: string, asOf: string, kind: 'receivables_aging' | 'payables_aging'): Promise<AgingBalance[]> {
    return this.db.transaction(
      async tx => {
        await tx.execute(sql`set local statement_timeout = '15s'`);
        const projection =
          kind === 'receivables_aging'
            ? sql`select concat(i.invoice_number, ' · ', c.company_name) as label, i.currency,
                     i.due_date::text as "dueDate", i.balance_due_minor::text as amount
              from invoices i left join customers c on c.id = i.customer_id and c.workspace_id = i.workspace_id
              where i.workspace_id = ${workspaceId}::uuid and i.status not in ('draft', 'void')
                and i.balance_due_minor > 0 and i.issue_date <= ${asOf}::date`
            : sql`select concat(e.vendor, ' · ', coalesce(nullif(e.reference, ''), e.title)) as label, e.currency,
                     e.due_on::text as "dueDate", outstanding.amount::text as amount
              from expenses e
              cross join lateral (
                select bool_or((effect->>'amount')::bigint < 0) as has_accrual,
                       coalesce(sum((effect->>'amount')::bigint) filter (
                         where (effect->>'amount')::bigint > 0 and ev.posting_date <= ${asOf}::date
                       ), 0) as captured_on_source_date,
                       coalesce(-sum((effect->>'amount')::bigint) filter (
                         where ev.processed_at is not null and coalesce(ev.effective_posting_date, j.posting_date, ev.posting_date) <= ${asOf}::date
                       ), 0) as amount
                from accounting_events ev
                left join accounting_journals j on j.workspace_id = ev.workspace_id and j.id = ev.id
                cross join lateral jsonb_array_elements(ev.effects) effect
                where ev.workspace_id = e.workspace_id and ev.source_type = 'expense' and ev.source_id = e.id
                  and effect->>'account' = 'payable'
              ) booked
              cross join lateral (
                select case when booked.has_accrual then booked.amount else e.amount_minor - coalesce((
                  select sum((p->>'amountMinor')::bigint) from jsonb_array_elements(e.vendor_payments_json) p
                  where (p->>'postingDate')::date <= ${asOf}::date
                ), 0) + booked.captured_on_source_date + booked.amount end as amount
              ) outstanding
              where e.workspace_id = ${workspaceId}::uuid and e.status = 'approved' and e.payment_mode = 'accounts_payable'
                and e.due_on is not null and (booked.has_accrual or e.expense_date <= ${asOf}::date) and outstanding.amount > 0`;
        const rows = await tx.execute<Omit<AgingBalance, 'amountMinor'> & { amount: string }>(sql`${projection} limit ${LEDGER_EXPORT_LIMIT + 1}`);
        if (rows.length > LEDGER_EXPORT_LIMIT) throw new AccountingLedgerQueryError('Over 10,000 open obligations match this aging report.');
        return rows.map(({ amount, ...row }) => ({ ...row, amountMinor: ledgerInteger(amount) }));
      },
      { accessMode: 'read only' },
    );
  }

  async queryLedger(
    workspaceId: string,
    currency: string,
    accounts: Set<string>,
    filters: AccountingLedgerFilter,
    allRows: boolean,
    transaction?: Pick<DbClient, 'execute'>,
  ): Promise<AccountingLedgerDto> {
    type Totals = 'openingMinor' | 'debitMinor' | 'creditMinor' | 'filteredDebitMinor' | 'filteredCreditMinor' | 'totalRows';
    type Row = Omit<AccountingLedgerRow, 'balanceMinor'> & { balanceMinor: string };
    let result: (Record<Totals, string> & { rows: Row[] }) | undefined;
    try {
      const query = sql`
          with scope as (
            select value::uuid as id from jsonb_array_elements_text(${JSON.stringify([...accounts])}::jsonb)
          ), movements as (
            select j.id, j.posting_date, j.posted_at, j.voucher, j.source_type, l.value as line, l.ord,
                   s.id as account_id, (l.value->>'debitMinor')::bigint as debit, (l.value->>'creditMinor')::bigint as credit
            from accounting_journals j
            cross join lateral jsonb_array_elements(j.lines) with ordinality l(value, ord)
            join scope s on s.id = (l.value->>'accountId')::uuid
            where j.workspace_id = ${workspaceId}::uuid and j.status = 'posted' and j.posting_date <= ${filters.to}::date
          ), running as (
            select *, sum(debit - credit) over (order by posting_date, posted_at, id, ord rows unbounded preceding) as balance,
                   posting_date >= ${filters.from}::date as in_period,
                   strpos(lower(voucher), lower(${filters.voucher ?? ''}::text)) > 0
                     and (${filters.sourceType ?? ''}::text = '' or source_type = ${filters.sourceType ?? ''}::text) as selected
            from movements
          ), totals as (
            select coalesce(sum(debit - credit) filter (where not in_period), 0)::text as "openingMinor",
                   coalesce(sum(debit) filter (where in_period), 0)::text as "debitMinor",
                   coalesce(sum(credit) filter (where in_period), 0)::text as "creditMinor",
                   coalesce(sum(debit) filter (where in_period and selected), 0)::text as "filteredDebitMinor",
                   coalesce(sum(credit) filter (where in_period and selected), 0)::text as "filteredCreditMinor",
                   count(*) filter (where in_period and selected)::text as "totalRows"
            from running
          ), page as (
            select * from running where in_period and selected
            and (${!allRows} or (select "totalRows"::bigint from totals) <= ${LEDGER_EXPORT_LIMIT})
            order by posting_date, posted_at, id, ord
            limit ${allRows ? LEDGER_EXPORT_LIMIT : LEDGER_PAGE_SIZE}
            offset ${allRows ? 0 : (filters.page - 1) * LEDGER_PAGE_SIZE}
          )
          select totals.*, coalesce((
            select jsonb_agg(p.line || jsonb_build_object(
              'id', p.id::text || ':' || (p.ord - 1)::text, 'journalId', p.id,
              'postingDate', to_char(p.posting_date, 'YYYY-MM-DD'), 'accountNumber', a.number, 'accountName', a.name,
              'balanceMinor', p.balance::text, 'voucher', p.voucher, 'sourceType', p.source_type,
              'sourceId', j.source_id, 'memo', j.memo, 'offsetAccounts', coalesce(offsets.numbers, '[]'::jsonb)
            ) order by p.posting_date, p.posted_at, p.id, p.ord)
            from page p
            join accounting_journals j on j.id = p.id and j.workspace_id = ${workspaceId}::uuid
            join accounting_accounts a on a.id = p.account_id and a.workspace_id = j.workspace_id
            left join lateral (
              select jsonb_agg(opposite.number order by opposite.first_ord) as numbers
              from (
                select other_account.number, min(other.ord) as first_ord
                from jsonb_array_elements(j.lines) with ordinality other(value, ord)
                join accounting_accounts other_account on other_account.id = (other.value->>'accountId')::uuid
                  and other_account.workspace_id = j.workspace_id
                where ((other.value->>'debitMinor')::bigint > 0) <> (p.debit > 0)
                group by other_account.number
              ) opposite
            ) offsets on true
          ), '[]'::jsonb) as rows from totals
        `;
      const run = (tx: Pick<DbClient, 'execute'>) => tx.execute<Record<Totals, string> & { rows: Row[] }>(query);
      [result] = transaction
        ? await run(transaction)
        : await this.db.transaction(
            async tx => {
              await tx.execute(sql`set local statement_timeout = '15s'`);
              return run(tx);
            },
            { accessMode: 'read only' },
          );
    } catch (error) {
      const cause = error instanceof Error ? (error.cause ?? error) : error;
      if ((cause as { code?: string } | null)?.code === '57014') {
        throw new AccountingLedgerQueryError('The ledger query timed out. Select an account or shorten the date range.');
      }
      throw error;
    }
    if (!result) throw new Error('The ledger query returned no totals.');
    const minor = ledgerInteger;
    const totalRows = minor(result.totalRows);
    if (allRows && totalRows > LEDGER_EXPORT_LIMIT)
      throw new AccountingLedgerQueryError('Select an account or reduce the date range to export up to 10,000 ledger lines.');
    return {
      currency,
      page: filters.page,
      pageSize: LEDGER_PAGE_SIZE,
      totalRows,
      openingMinor: minor(result.openingMinor),
      debitMinor: minor(result.debitMinor),
      creditMinor: minor(result.creditMinor),
      closingMinor: minor(String(BigInt(result.openingMinor) + BigInt(result.debitMinor) - BigInt(result.creditMinor))),
      filteredDebitMinor: minor(result.filteredDebitMinor),
      filteredCreditMinor: minor(result.filteredCreditMinor),
      rows: result.rows.map(row => ({ ...row, balanceMinor: minor(row.balanceMinor) })),
    };
  }
}

function ledgerInteger(value: string) {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw new AccountingLedgerQueryError('The ledger balance exceeds the supported range.');
  return number;
}

function copyState(state: AccountingState): AccountingState {
  return {
    ...state,
    assetEvents: state.assetEvents?.slice(),
    statements: new Map(state.statements),
    accounts: new Map(state.accounts),
    journals: new Map(state.journals),
    events: new Map(state.events),
  };
}

export class MemoryAccountingStore implements AccountingStore {
  journalParties: PartyLookup = async () => [];
  private readonly series = new Map<string, JournalSeries>();
  journalSeries = (ws: string): JournalSeries => {
    if (!this.series.has(ws)) this.series.set(ws, defaultJournalSeries());
    return this.series.get(ws)!;
  };
  documentAccountIds = async (_workspaceId: string): Promise<Set<string>> => new Set<string>();
  constructor(private readonly paymentRepo?: Pick<PaymentRepository, 'listPayments'>) {}
  clientBook(ws: string) {
    return this.states.get(ws)?.brokerage?.book;
  }

  async taxAccountIds(workspaceId: string) {
    const state = await this.read(workspaceId);
    return new Set([...state.events.values()].flatMap(e => e.effects.filter(l => l.account.startsWith('tax:')).map(l => l.account.slice(4))));
  }

  private readonly states = new Map<string, AccountingState>();
  enqueue(event: AccountingEvent, channel?: string) {
    let state = this.states.get(event.workspaceId);
    if (!state) {
      state = { settings: null, events: new Map(), accounts: new Map(), journals: new Map(), statements: new Map() };
      this.states.set(event.workspaceId, state);
    }
    routeEvent(state, event, channel);
    state.events.set(event.id, event);
  }

  async statements(workspaceId: string, page: number) {
    const state = await this.read(workspaceId);
    return [...state.statements.values()]
      .sort((a, b) => b.from.localeCompare(a.from) || b.id.localeCompare(a.id))
      .slice((page - 1) * 50, page * 50)
      .map(({ workspaceId: _workspaceId, lines: _lines, history: _history, ...summary }) => summary);
  }

  async read(workspaceId: string, mode: AccountingLoad = 'full'): Promise<AccountingState> {
    const state = this.states.get(workspaceId);
    const result: AccountingState = state
      ? copyState(state)
      : { statements: new Map(), accounts: new Map(), journals: new Map(), events: new Map(), settings: null };
    if (typeof mode === 'object' && 'period' in mode) {
      result.periodReview = memoryPeriod(
        result,
        mode,
        result.periodRecords ?? [],
        mode.through ? ((await this.paymentRepo?.listPayments(workspaceId)) ?? []) : [],
      );
    }
    return result;
  }

  async change<T>(workspaceId: string, mutate: (state: AccountingState) => T, mode: AccountingLoad = 'full'): Promise<T> {
    const period = typeof mode === 'object' && 'period' in mode ? mode : null;
    // Resolve external inputs before reading and swapping the current state synchronously.
    const payments = period?.through ? ((await this.paymentRepo?.listPayments(workspaceId)) ?? []) : [];
    const selected = mode === 'accountUsage' ? await this.documentAccountIds(workspaceId) : undefined;
    const lines = manualLines(mode, this.states.get(workspaceId)?.journals);
    const names = lines ? await resolveJournalParties(workspaceId, lines, this.journalParties) : undefined;
    const current = this.states.get(workspaceId) ?? { statements: new Map(), accounts: new Map(), journals: new Map(), events: new Map(), settings: null };
    const state = copyState(current);
    state.documentAccountIds = selected;
    state.partyNames = names;
    let commitNumber: (() => void) | undefined;
    if (typeof mode === 'object' && 'requestId' in mode && ![...state.journals.values()].some(j => j.requestId === mode.requestId)) {
      const config = this.journalSeries(workspaceId);
      const used = new Set([...state.journals.values()].filter(j => j.sourceType === 'journal').map(j => j.voucher));
      for (const { voucher, nextSequence, lastResetPeriod } of journalNumbers(config, mode.postingDate)) {
        if (used.has(voucher)) continue;
        state.nextVoucher = voucher;
        commitNumber = () => Object.assign(config, { nextSequence, lastResetPeriod, updatedAt: new Date().toISOString() });
        break;
      }
    }
    const records = state.periodRecords ?? [];
    if (period) state.periodReview = memoryPeriod(state, period, records, payments);
    const result = mutate(state);
    if (state.periodWrite) state.periodRecords = [structuredClone(state.periodWrite), ...records];
    commitNumber?.();
    delete state.partyNames;
    delete state.nextVoucher;
    delete state.periodReview;
    delete state.periodWrite;
    this.states.set(workspaceId, state);
    return result;
  }
}

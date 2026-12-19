import { sql } from 'drizzle-orm';
import { bigint, integer, date, index, jsonb, pgTable, text, boolean, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { SettlementReport, SettlementSummary, AccountingLineDto, ReviewEvent, StatementLine, StatementSummary, StatementPreset } from '@crm-studio/shared';
import { workspaces } from './core.js';

export const accountingAccounts = pgTable(
  'accounting_accounts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    number: text('number').notNull(),
    name: text('name').notNull(),
    accountClass: text('account_class').notNull().$type<'asset' | 'liability' | 'equity' | 'income' | 'expense'>(),
    parentId: uuid('parent_id'),
    isGroup: boolean('is_group').notNull().default(false),
    currency: text('currency'),
    archived: boolean('archived').notNull().default(false),
    systemKey: text('system_key'),
  },
  table => [
    uniqueIndex('accounting_account_number_uidx').on(table.workspaceId, table.number),
    uniqueIndex('accounting_account_system_uidx').on(table.workspaceId, table.systemKey),
  ],
);

export const accountingJournals = pgTable(
  'accounting_journals',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    requestId: uuid('request_id').notNull(),
    postingDate: date('posting_date').notNull(),
    memo: text('memo').notNull(),
    status: text('status').notNull().$type<'draft' | 'posted'>(),
    currency: text('currency').notNull(),
    voucher: text('voucher').notNull(),
    entryType: text('entry_type').$type<import('@crm-studio/shared').JournalType>(),
    referenceNumber: text('reference_number'),
    referenceDate: date('reference_date'),
    clearanceDate: date('clearance_date'),
    sourceType: text('source_type').notNull(),
    sourceId: uuid('source_id'),
    reversalOfId: uuid('reversal_of_id'),
    createdById: uuid('created_by_id'),
    postedById: uuid('posted_by_id'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
    postedAt: timestamp('posted_at', { withTimezone: true, mode: 'string' }),
    lines: jsonb('lines').notNull().$type<AccountingLineDto[]>(),
  },
  table => [
    uniqueIndex('accounting_manual_voucher_uidx')
      .on(table.workspaceId, table.voucher)
      .where(sql`${table.sourceType} = 'journal'`),
    uniqueIndex('accounting_journal_request_uidx').on(table.workspaceId, table.requestId),
    uniqueIndex('accounting_journal_reversal_uidx').on(table.workspaceId, table.reversalOfId),
    index('accounting_journal_date_idx').on(table.workspaceId, table.postingDate),
  ],
);

export const accountingSettings = pgTable('accounting_settings', {
  workspaceId: uuid('workspace_id')
    .primaryKey()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  currency: text('currency').notNull(),
  channelMap: jsonb('channel_map').$type<import('@crm-studio/shared').PaymentMapping>(),
  closedThrough: date('closed_through'),
  statementPresets: jsonb('statement_presets').notNull().default([]).$type<StatementPreset[]>(),
});

export const accountingEvents = pgTable(
  'accounting_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    sourceId: uuid('source_id').notNull(),
    sourceType: text('source_type').notNull(),
    voucher: text('voucher').notNull(),
    postingDate: date('posting_date').notNull(),
    currency: text('currency').notNull(),
    exchangeRateMicros: text('exchange_rate_micros'),
    effects: jsonb('effects').notNull().$type<
      Array<{
        ledgerId?: string;
        settlementBankId?: string;
        account: string;
        amount: string;
        rateMicros?: string;
        allocationId?: string;
        invoiceId?: string;
        balanceBefore?: string;
        balanceAfter?: string;
      }>
    >(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    processedAt: timestamp('processed_at', { withTimezone: true, mode: 'string' }),
    effectivePostingDate: date('effective_posting_date'),
    error: text('error'),
  },
  table => [
    index('accounting_events_pending_idx').on(table.workspaceId, table.processedAt, table.createdAt),
    index('accounting_events_source_idx').on(table.workspaceId, table.sourceType, table.sourceId),
  ],
);

export const bankStatements = pgTable(
  'bank_statements',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accountingAccounts.id),
    currency: text('currency').notNull(),
    from: date('period_start').notNull(),
    to: date('period_end').notNull(),
    openingMinor: bigint('opening_minor', { mode: 'number' }).notNull(),
    closingMinor: bigint('closing_minor', { mode: 'number' }).notNull(),
    source: text('source').notNull().default('csv').$type<StatementSummary['source']>(),
    sourceHash: text('source_hash').notNull(),
    fingerprint: text('fingerprint').notNull(),
    importedAt: timestamp('imported_at', { withTimezone: true, mode: 'string' }).notNull(),
    importedBy: uuid('imported_by').notNull(),
    status: text('status').notNull().$type<StatementSummary['status']>(),
    version: integer('version').notNull(),
    lines: jsonb('lines').notNull().$type<StatementLine[]>(),
    history: jsonb('history').notNull().$type<ReviewEvent[]>(),
  },
  table => [
    uniqueIndex('bank_statement_fingerprint_uidx').on(table.workspaceId, table.accountId, table.fingerprint),
    index('bank_statement_period_idx').on(table.workspaceId, table.accountId, table.from, table.to),
  ],
);

export const gatewaySettlements = pgTable(
  'gateway_settlements',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull().$type<SettlementReport['provider']>(),
    payoutId: text('payout_id').notNull(),
    date: date('payout_date').notNull(),
    currency: text('currency').notNull(),
    netMinor: bigint('net_minor', { mode: 'number' }).notNull(),
    importedAt: timestamp('imported_at', { withTimezone: true, mode: 'string' }).notNull(),
    importedBy: uuid('imported_by').notNull(),
    fingerprint: text('fingerprint').notNull(),
    report: jsonb('report').notNull().$type<SettlementReport>(),
    movementKeys: jsonb('movement_keys').notNull().$type<string[]>(),
    voided: jsonb('voided').$type<SettlementSummary['voided']>(),
  },
  t => [
    uniqueIndex('gateway_payout_uidx')
      .on(t.workspaceId, t.provider, t.payoutId)
      .where(sql`${t.voided} is null`),
    uniqueIndex('gateway_report_uidx').on(t.workspaceId, t.fingerprint),
    index('gateway_report_history_idx').on(t.workspaceId, t.importedAt),
    index('gateway_movement_keys_idx').using('gin', t.movementKeys),
  ],
);

export const taxReviewVersions = pgTable(
  'tax_review_versions',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    requestId: uuid('request_id').notNull(),
    snapshot: jsonb('snapshot').$type<import('@crm-studio/shared').TaxReviewVersion>().notNull(),
  },
  t => [uniqueIndex('tax_review_version_uidx').on(t.workspaceId, t.version), uniqueIndex('tax_review_request_uidx').on(t.workspaceId, t.requestId)],
);

export const taxPolicies = pgTable('tax_policies', {
  workspaceId: uuid('workspace_id')
    .primaryKey()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  revision: integer('revision').notNull(),
  policy: jsonb('policy').$type<import('@crm-studio/shared').TaxPolicy>().notNull(),
});

export const accountingPeriodDecisions = pgTable(
  'accounting_period_decisions',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    revision: integer('revision').notNull(),
    decision: jsonb('decision').$type<import('@crm-studio/shared').PeriodDecision>().notNull(),
    snapshot: jsonb('snapshot').$type<import('@crm-studio/shared').PeriodSnapshot>(),
  },
  t => [uniqueIndex('accounting_period_revision_uidx').on(t.workspaceId, t.revision)],
);

export const accountingBudgets = pgTable(
  'accounting_budgets',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    month: text('month').notNull(),
    currency: text('currency').notNull(),
    basis: text('basis').notNull(),
    version: integer('version').notNull(),
    requestId: uuid('request_id').notNull(),
    snapshot: jsonb('snapshot').$type<import('@crm-studio/shared').BudgetVersion>().notNull(),
  },
  t => [
    uniqueIndex('budget_version_uidx').on(t.workspaceId, t.month, t.currency, t.basis, t.version),
    uniqueIndex('budget_request_uidx').on(t.workspaceId, t.requestId),
  ],
);

export const accountingAssetEvents = pgTable(
  'accounting_asset_events',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    assetId: uuid('asset_id').notNull(),
    revision: integer('revision').notNull(),
    requestId: uuid('request_id').notNull(),
    event: jsonb('event').notNull().$type<import('@crm-studio/shared').AssetEvent>(),
  },
  t => [uniqueIndex('asset_revision_uidx').on(t.workspaceId, t.assetId, t.revision), uniqueIndex('asset_request_uidx').on(t.workspaceId, t.requestId)],
);

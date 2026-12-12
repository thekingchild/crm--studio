import { date, index, jsonb, pgTable, text, boolean, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { AccountingLineDto } from '@crm-studio/shared';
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
  closedThrough: date('closed_through'),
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
    effects: jsonb('effects').notNull().$type<Array<{ account: string; amount: string; balanceBefore?: string; balanceAfter?: string }>>(),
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

import {
  bigint,
  boolean,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import type {
  PlanPrice,
  SubscriptionState,
  AcceptedSubscriptionChange,
  AppliedLineTaxDto,
  DocumentLineItemInput,
  InvoicePaymentMethodKey,
  PaymentScheduleItemDto,
  TaxBreakdownEntry,
} from '@crm-studio/shared';
import { users, workspaces } from './core.js';
import { customers, expenses, timeEntries } from './crm.js';
import { projects } from './pm.js';

export const documentNumberingConfigs = pgTable(
  'document_numbering_configs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    documentType: text('document_type').notNull(), // invoice | estimate | proposal | credit_note | contract | payment_receipt
    mode: text('mode').default('serial').notNull(), // serial | random_alnum | random_numeric | date_serial | custom
    prefix: text('prefix').default('INV-').notNull(),
    suffix: text('suffix').default('').notNull(),
    padding: integer('padding').default(6).notNull(),
    randomLength: integer('random_length').default(6).notNull(),
    customPattern: text('custom_pattern').default('{PREFIX}{YYYY}-{SEQ:6}{SUFFIX}').notNull(),
    resetCycle: text('reset_cycle').default('never').notNull(), // never | yearly | monthly
    nextSequence: integer('next_sequence').default(1).notNull(),
    lastResetPeriod: text('last_reset_period'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    uniqueIndex('doc_numbering_workspace_type_uidx').on(table.workspaceId, table.documentType),
    index('doc_numbering_workspace_idx').on(table.workspaceId),
  ],
);

export const taxRates = pgTable(
  'tax_rates',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    code: text('code').notNull(),
    rateBps: integer('rate_bps').notNull(), // 750 = 7.50%
    taxType: text('tax_type').default('standard').notNull(), // standard | compound | withholding
    isDefault: boolean('is_default').default(false).notNull(),
    isActive: boolean('is_active').default(true).notNull(),
    description: text('description').default('').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [uniqueIndex('tax_rates_workspace_code_uidx').on(table.workspaceId, table.code), index('tax_rates_workspace_idx').on(table.workspaceId)],
);

export const workspaceCurrencies = pgTable(
  'workspace_currencies',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    code: text('code').notNull(), // NGN, USD, GBP, EUR...
    name: text('name').notNull(),
    symbol: text('symbol').notNull(),
    decimals: integer('decimals').default(2).notNull(),
    exchangeRateMicros: bigint('exchange_rate_micros', { mode: 'number' }).default(1_000_000).notNull(),
    isBase: boolean('is_base').default(false).notNull(),
    isActive: boolean('is_active').default(true).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    uniqueIndex('workspace_currencies_ws_code_uidx').on(table.workspaceId, table.code),
    index('workspace_currencies_workspace_idx').on(table.workspaceId),
  ],
);

export const catalogItems = pgTable(
  'catalog_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    sku: text('sku').default('').notNull(),
    name: text('name').notNull(),
    description: text('description').default('').notNull(),
    unit: text('unit').default('unit').notNull(),
    unitPriceMinor: bigint('unit_price_minor', { mode: 'number' }).default(0).notNull(),
    currency: text('currency').default('NGN').notNull(),
    defaultTaxRateIdsJson: jsonb('default_tax_rate_ids_json').$type<string[]>().default([]).notNull(),
    category: text('category').default('Services').notNull(),
    isActive: boolean('is_active').default(true).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('catalog_items_workspace_idx').on(table.workspaceId)],
);

// Plan names identify an append-only series of prices within a workspace.
export const subscriptionPrices = pgTable(
  'subscription_prices',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    version: integer('version').notNull(),
    currency: text('currency').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    frequency: text('frequency').$type<PlanPrice['frequency']>().notNull(),
    intervalCount: integer('interval_count').notNull(),
    trialDays: integer('trial_days').notNull(),
    renewal: text('renewal').$type<PlanPrice['renewal']>().notNull(),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [uniqueIndex('subscription_price_version').on(table.workspaceId, table.name, table.version)],
);

export const recurringInvoices = pgTable(
  'recurring_invoices',
  {
    postingAccountId: uuid('posting_account_id'),
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    // A subscription shares its schedule's identity. Standalone schedules leave these null.
    renewalConsent: jsonb('renewal_consent').$type<import('@crm-studio/shared').RenewalConsent>(),
    subscriptionState: jsonb('subscription_state').$type<SubscriptionState>(),
    subscriptionPriceId: uuid('subscription_price_id').references(() => subscriptionPrices.id),
    subscriptionStartDate: date('subscription_start_date'),
    firstBillDate: date('first_bill_date'),
    sourceContractId: uuid('source_contract_id'),
    title: text('title').notNull(),
    frequency: text('frequency').default('monthly').notNull(), // weekly | biweekly | monthly | quarterly | yearly
    intervalCount: integer('interval_count').default(1).notNull(),
    nextRunDate: date('next_run_date').notNull(),
    endDate: date('end_date'),
    maxOccurrences: integer('max_occurrences'),
    occurrencesGenerated: integer('occurrences_generated').default(0).notNull(),
    autoSend: boolean('auto_send').default(false).notNull(),
    dueDays: integer('due_days').default(14).notNull(),
    status: text('status').default('active').notNull(), // active | paused | completed
    currency: text('currency').default('NGN').notNull(),
    templateKey: text('template_key').default('studio_minimal').notNull(),
    discountType: text('discount_type').default('none').notNull(),
    discountValue: bigint('discount_value', { mode: 'number' }).default(0).notNull(),
    discountTiming: text('discount_timing').default('before_tax').notNull(),
    adjustmentMinor: bigint('adjustment_minor', { mode: 'number' }).default(0).notNull(),
    notes: text('notes').default('').notNull(),
    terms: text('terms').default('').notNull(),
    itemsJson: jsonb('items_json').$type<DocumentLineItemInput[]>().default([]).notNull(),
    lastGeneratedInvoiceId: uuid('last_generated_invoice_id').references((): AnyPgColumn => invoices.id, { onDelete: 'set null' }),
    lastRunAt: timestamp('last_run_at', { withTimezone: true }),
    editedById: uuid('edited_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    uniqueIndex('subscription_activation').on(table.workspaceId, table.customerId, table.subscriptionPriceId, table.subscriptionStartDate),
    uniqueIndex('subscription_contract').on(table.workspaceId, table.sourceContractId),
    index('recurring_invoices_workspace_idx').on(table.workspaceId),
    index('recurring_invoices_next_run_idx').on(table.status, table.nextRunDate),
  ],
);

export const subscriptionChanges = pgTable(
  'subscription_changes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    scheduleId: uuid('schedule_id')
      .notNull()
      .references(() => recurringInvoices.id, { onDelete: 'cascade' }),
    requestId: uuid('request_id').notNull(),
    accepted: jsonb('accepted').$type<AcceptedSubscriptionChange>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [uniqueIndex('subscription_change_request').on(table.workspaceId, table.scheduleId, table.requestId)],
);

export const invoices = pgTable(
  'invoices',
  {
    postingAccountId: uuid('posting_account_id'),
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'restrict' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    liveTax: jsonb('live_tax').$type<import('@crm-studio/shared').LiveTax>(),
    invoiceNumber: text('invoice_number').notNull(),
    publicToken: text('public_token').notNull().unique(),
    status: text('status').default('draft').notNull(), // draft | sent | viewed | partially_paid | paid | overdue | void
    issueDate: date('issue_date').notNull(),
    dueDate: date('due_date').notNull(),
    currency: text('currency').default('NGN').notNull(),
    exchangeRateMicros: bigint('exchange_rate_micros', { mode: 'number' }).default(1_000_000).notNull(),
    subtotalMinor: bigint('subtotal_minor', { mode: 'number' }).default(0).notNull(),
    discountType: text('discount_type').default('none').notNull(),
    discountValue: bigint('discount_value', { mode: 'number' }).default(0).notNull(),
    discountTiming: text('discount_timing').default('before_tax').notNull(),
    discountMinor: bigint('discount_minor', { mode: 'number' }).default(0).notNull(),
    taxTotalMinor: bigint('tax_total_minor', { mode: 'number' }).default(0).notNull(),
    adjustmentMinor: bigint('adjustment_minor', { mode: 'number' }).default(0).notNull(),
    totalMinor: bigint('total_minor', { mode: 'number' }).default(0).notNull(),
    amountPaidMinor: bigint('amount_paid_minor', { mode: 'number' }).default(0).notNull(),
    creditsAppliedMinor: bigint('credits_applied_minor', { mode: 'number' }).default(0).notNull(),
    balanceDueMinor: bigint('balance_due_minor', { mode: 'number' }).default(0).notNull(),
    taxBreakdownJson: jsonb('tax_breakdown_json').$type<TaxBreakdownEntry[]>().default([]).notNull(),
    paymentScheduleJson: jsonb('payment_schedule_json').$type<PaymentScheduleItemDto[]>().default([]).notNull(),
    notes: text('notes').default('').notNull(),
    terms: text('terms').default('').notNull(),
    internalNotes: text('internal_notes').default('').notNull(),
    templateKey: text('template_key').default('studio_minimal').notNull(),
    allowedPaymentMethodsJson: jsonb('allowed_payment_methods_json')
      .$type<InvoicePaymentMethodKey[]>()
      .default(['paystack', 'flutterwave', 'offline'])
      .notNull(),
    sourceEstimateId: uuid('source_estimate_id').references((): AnyPgColumn => estimates.id, { onDelete: 'set null' }),
    recurringScheduleId: uuid('recurring_schedule_id').references(() => recurringInvoices.id, { onDelete: 'set null' }),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    viewedAt: timestamp('viewed_at', { withTimezone: true }),
    viewCount: integer('view_count').default(0).notNull(),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    pdfCacheKey: text('pdf_cache_key'),
    pdfGeneratedAt: timestamp('pdf_generated_at', { withTimezone: true }),
    pdfVersion: integer('pdf_version').default(1).notNull(),
    lastReminderSentAt: timestamp('last_reminder_sent_at', { withTimezone: true }),
    reminderCount: integer('reminder_count').default(0).notNull(),
    legacyPerfexId: integer('legacy_perfex_id'),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    uniqueIndex('invoices_workspace_number_uidx').on(table.workspaceId, table.invoiceNumber),
    index('invoices_workspace_idx').on(table.workspaceId),
    index('invoices_customer_idx').on(table.customerId),
    index('invoices_project_idx').on(table.projectId),
    index('invoices_status_due_idx').on(table.workspaceId, table.status, table.dueDate),
  ],
);

export const estimates = pgTable(
  'estimates',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'restrict' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    estimateNumber: text('estimate_number').notNull(),
    publicToken: text('public_token').notNull().unique(),
    status: text('status').default('draft').notNull(), // draft | sent | viewed | accepted | declined | expired | invoiced
    issueDate: date('issue_date').notNull(),
    expiryDate: date('expiry_date').notNull(),
    currency: text('currency').default('NGN').notNull(),
    exchangeRateMicros: bigint('exchange_rate_micros', { mode: 'number' }).default(1_000_000).notNull(),
    subtotalMinor: bigint('subtotal_minor', { mode: 'number' }).default(0).notNull(),
    discountType: text('discount_type').default('none').notNull(),
    discountValue: bigint('discount_value', { mode: 'number' }).default(0).notNull(),
    discountTiming: text('discount_timing').default('before_tax').notNull(),
    discountMinor: bigint('discount_minor', { mode: 'number' }).default(0).notNull(),
    taxTotalMinor: bigint('tax_total_minor', { mode: 'number' }).default(0).notNull(),
    adjustmentMinor: bigint('adjustment_minor', { mode: 'number' }).default(0).notNull(),
    totalMinor: bigint('total_minor', { mode: 'number' }).default(0).notNull(),
    depositType: text('deposit_type').default('none').notNull(), // none | percent | fixed
    depositValue: bigint('deposit_value', { mode: 'number' }).default(0).notNull(),
    taxBreakdownJson: jsonb('tax_breakdown_json').$type<TaxBreakdownEntry[]>().default([]).notNull(),
    notes: text('notes').default('').notNull(),
    terms: text('terms').default('').notNull(),
    internalNotes: text('internal_notes').default('').notNull(),
    templateKey: text('template_key').default('studio_minimal').notNull(),
    autoConvertToInvoice: boolean('auto_convert_to_invoice').default(false).notNull(),
    autoCreateProject: boolean('auto_create_project').default(false).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    acceptedByName: text('accepted_by_name'),
    acceptedByEmail: text('accepted_by_email'),
    acceptedSignature: text('accepted_signature'),
    acceptedIp: text('accepted_ip'),
    acceptedUserAgent: text('accepted_user_agent'),
    declinedAt: timestamp('declined_at', { withTimezone: true }),
    declineReason: text('decline_reason'),
    convertedInvoiceId: uuid('converted_invoice_id').references(() => invoices.id, { onDelete: 'set null' }),
    convertedProjectId: uuid('converted_project_id').references(() => projects.id, { onDelete: 'set null' }),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    viewedAt: timestamp('viewed_at', { withTimezone: true }),
    viewCount: integer('view_count').default(0).notNull(),
    pdfCacheKey: text('pdf_cache_key'),
    pdfGeneratedAt: timestamp('pdf_generated_at', { withTimezone: true }),
    pdfVersion: integer('pdf_version').default(1).notNull(),
    legacyPerfexId: integer('legacy_perfex_id'),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    uniqueIndex('estimates_workspace_number_uidx').on(table.workspaceId, table.estimateNumber),
    index('estimates_workspace_idx').on(table.workspaceId),
    index('estimates_customer_idx').on(table.customerId),
  ],
);

export const creditNotes = pgTable(
  'credit_notes',
  {
    postingAccountId: uuid('posting_account_id'),
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'restrict' }),
    sourceInvoiceId: uuid('source_invoice_id').references(() => invoices.id, { onDelete: 'set null' }),
    fundingAccount: text('funding_account').$type<'cash' | 'bank'>(),
    fundingOfflineMethodId: uuid('funding_offline_method_id'),
    liveTax: jsonb('live_tax').$type<import('@crm-studio/shared').LiveTax>(),
    creditNoteNumber: text('credit_note_number').notNull(),
    publicToken: text('public_token').notNull().unique(),
    status: text('status').default('open').notNull(), // draft | open | partially_applied | closed | void
    issueDate: date('issue_date').notNull(),
    currency: text('currency').default('NGN').notNull(),
    exchangeRateMicros: bigint('exchange_rate_micros', { mode: 'number' }).default(1_000_000).notNull(),
    subtotalMinor: bigint('subtotal_minor', { mode: 'number' }).default(0).notNull(),
    discountType: text('discount_type').default('none').notNull(),
    discountValue: bigint('discount_value', { mode: 'number' }).default(0).notNull(),
    discountTiming: text('discount_timing').default('before_tax').notNull(),
    discountMinor: bigint('discount_minor', { mode: 'number' }).default(0).notNull(),
    taxTotalMinor: bigint('tax_total_minor', { mode: 'number' }).default(0).notNull(),
    adjustmentMinor: bigint('adjustment_minor', { mode: 'number' }).default(0).notNull(),
    totalMinor: bigint('total_minor', { mode: 'number' }).default(0).notNull(),
    creditsAppliedMinor: bigint('credits_applied_minor', { mode: 'number' }).default(0).notNull(),
    refundedMinor: bigint('refunded_minor', { mode: 'number' }).default(0).notNull(),
    remainingMinor: bigint('remaining_minor', { mode: 'number' }).default(0).notNull(),
    taxBreakdownJson: jsonb('tax_breakdown_json').$type<TaxBreakdownEntry[]>().default([]).notNull(),
    reason: text('reason').default('').notNull(),
    notes: text('notes').default('').notNull(),
    terms: text('terms').default('').notNull(),
    templateKey: text('template_key').default('studio_minimal').notNull(),
    viewedAt: timestamp('viewed_at', { withTimezone: true }),
    viewCount: integer('view_count').default(0).notNull(),
    pdfCacheKey: text('pdf_cache_key'),
    pdfGeneratedAt: timestamp('pdf_generated_at', { withTimezone: true }),
    pdfVersion: integer('pdf_version').default(1).notNull(),
    legacyPerfexId: integer('legacy_perfex_id'),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    uniqueIndex('credit_notes_workspace_number_uidx').on(table.workspaceId, table.creditNoteNumber),
    index('credit_notes_workspace_idx').on(table.workspaceId),
    index('credit_notes_customer_idx').on(table.customerId),
  ],
);

export const documentLineItems = pgTable(
  'document_line_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    documentType: text('document_type').notNull(), // invoice | estimate | credit_note
    documentId: uuid('document_id').notNull(),
    itemType: text('item_type').default('item').notNull(), // item | section
    catalogItemId: uuid('catalog_item_id').references(() => catalogItems.id, { onDelete: 'set null' }),
    sortOrder: integer('sort_order').default(0).notNull(),
    name: text('name').notNull(),
    description: text('description').default('').notNull(),
    quantity: doublePrecision('quantity').default(1).notNull(),
    unit: text('unit').default('unit').notNull(),
    unitPriceMinor: bigint('unit_price_minor', { mode: 'number' }).default(0).notNull(),
    discountBps: integer('discount_bps').default(0).notNull(),
    taxRateIdsJson: jsonb('tax_rate_ids_json').$type<string[]>().default([]).notNull(),
    taxesJson: jsonb('taxes_json').$type<AppliedLineTaxDto[]>().default([]).notNull(),
    lineSubtotalMinor: bigint('line_subtotal_minor', { mode: 'number' }).default(0).notNull(),
    lineTaxMinor: bigint('line_tax_minor', { mode: 'number' }).default(0).notNull(),
    lineTotalMinor: bigint('line_total_minor', { mode: 'number' }).default(0).notNull(),
    isOptional: boolean('is_optional').default(false).notNull(),
    isSelected: boolean('is_selected').default(true).notNull(),
    sourceTimeEntryId: uuid('source_time_entry_id').references((): AnyPgColumn => timeEntries.id, { onDelete: 'set null' }),
    sourceExpenseId: uuid('source_expense_id').references((): AnyPgColumn => expenses.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('doc_line_items_workspace_idx').on(table.workspaceId), index('doc_line_items_doc_idx').on(table.documentType, table.documentId)],
);

export const creditAllocations = pgTable(
  'credit_allocations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    creditNoteId: uuid('credit_note_id')
      .notNull()
      .references(() => creditNotes.id, { onDelete: 'cascade' }),
    invoiceId: uuid('invoice_id')
      .notNull()
      .references(() => invoices.id, { onDelete: 'cascade' }),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    notes: text('notes').default('').notNull(),
    historicalImport: boolean('historical_import').notNull().default(false),
    allocatedById: uuid('allocated_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    index('credit_allocations_workspace_idx').on(table.workspaceId),
    index('credit_allocations_credit_note_idx').on(table.creditNoteId),
    index('credit_allocations_invoice_idx').on(table.invoiceId),
  ],
);

export const creditRefunds = pgTable(
  'credit_refunds',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    creditNoteId: uuid('credit_note_id')
      .notNull()
      .references(() => creditNotes.id, { onDelete: 'cascade' }),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    refundDate: date('refund_date').notNull(),
    bankAccountId: uuid('bank_account_id'),
    paymentMode: text('payment_mode').default('bank_transfer').notNull(),
    reference: text('reference').default('').notNull(),
    notes: text('notes').default('').notNull(),
    recordedById: uuid('recorded_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('credit_refunds_workspace_idx').on(table.workspaceId), index('credit_refunds_credit_note_idx').on(table.creditNoteId)],
);

export const documentComments = pgTable(
  'document_comments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    documentType: text('document_type').notNull(), // invoice | estimate | credit_note
    documentId: uuid('document_id').notNull(),
    authorType: text('author_type').default('client').notNull(), // staff | client
    authorName: text('author_name').notNull(),
    authorEmail: text('author_email').default('').notNull(),
    body: text('body').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('doc_comments_workspace_idx').on(table.workspaceId), index('doc_comments_doc_idx').on(table.documentType, table.documentId)],
);

export const billingReminders = pgTable(
  'billing_reminders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    invoiceId: uuid('invoice_id')
      .notNull()
      .references(() => invoices.id, { onDelete: 'cascade' }),
    reminderType: text('reminder_type').default('overdue').notNull(), // upcoming | overdue
    daysOffset: integer('days_offset').default(0).notNull(),
    status: text('status').default('queued').notNull(), // queued | sent | failed
    message: text('message').default('').notNull(),
    scheduledAt: timestamp('scheduled_at', { withTimezone: true }).defaultNow().notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('billing_reminders_workspace_idx').on(table.workspaceId), index('billing_reminders_invoice_idx').on(table.invoiceId)],
);

export type DocumentNumberingConfigRow = typeof documentNumberingConfigs.$inferSelect;
export type TaxRateRow = typeof taxRates.$inferSelect;
export type WorkspaceCurrencyRow = typeof workspaceCurrencies.$inferSelect;
export type CatalogItemRow = typeof catalogItems.$inferSelect;
export type RecurringInvoiceRow = typeof recurringInvoices.$inferSelect;
export type InvoiceRow = typeof invoices.$inferSelect;
export type EstimateRow = typeof estimates.$inferSelect;
export type CreditNoteRow = typeof creditNotes.$inferSelect;
export type DocumentLineItemRow = typeof documentLineItems.$inferSelect;
export type CreditAllocationRow = typeof creditAllocations.$inferSelect;
export type CreditRefundRow = typeof creditRefunds.$inferSelect;
export type DocumentCommentRow = typeof documentComments.$inferSelect;
export type BillingReminderRow = typeof billingReminders.$inferSelect;

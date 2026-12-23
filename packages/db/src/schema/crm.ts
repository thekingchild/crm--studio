import type {
  Supplier,
  PurchaseOrder,
  PurchaseLink,
  SalesEntry,
  ExpenseBand,
  ExpenseApproval,
  ExpenseDecisionDto,
  ExpenseVendorPaymentDto,
} from '@crm-studio/shared';
import { bigint, boolean, date, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { invoices } from './billing.js';
import { users, workspaces } from './core.js';
import { projects, tasks } from './pm.js';

export const customerGroups = pgTable(
  'customer_groups',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    color: text('color').default('#5A67D8').notNull(),
    description: text('description').default('').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('customer_groups_workspace_idx').on(table.workspaceId)],
);

export const customers = pgTable(
  'customers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    ownerId: uuid('owner_id').references(() => users.id, { onDelete: 'set null' }),
    type: text('type').default('company').notNull(), // company | individual
    companyName: text('company_name').notNull(),
    code: text('code').default('').notNull(),
    email: text('email').default('').notNull(),
    phone: text('phone').default('').notNull(),
    whatsappPhone: text('whatsapp_phone').default('').notNull(),
    website: text('website').default('').notNull(),
    taxId: text('tax_id').default('').notNull(),
    currency: text('currency').default('NGN').notNull(),
    additionalGroupIds: jsonb('additional_group_ids').$type<string[]>().default([]).notNull(),
    groupId: uuid('group_id').references(() => customerGroups.id, { onDelete: 'set null' }),
    billingAddressJson: jsonb('billing_address_json').$type<Record<string, string>>().default({}).notNull(),
    shippingAddressJson: jsonb('shipping_address_json').$type<Record<string, string>>().default({}).notNull(),
    notes: text('notes').default('').notNull(),
    status: text('status').default('active').notNull(), // active | inactive
    joinedDate: date('joined_date'),
    customFieldsJson: jsonb('custom_fields_json').$type<Record<string, unknown>>().default({}).notNull(),
    legacyPerfexId: integer('legacy_perfex_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('customers_workspace_idx').on(table.workspaceId), index('customers_group_idx').on(table.groupId)],
);

export const contacts = pgTable(
  'contacts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    firstName: text('first_name').notNull(),
    lastName: text('last_name').default('').notNull(),
    email: text('email').notNull(),
    phone: text('phone').default('').notNull(),
    whatsappPhone: text('whatsapp_phone').default('').notNull(),
    title: text('title').default('').notNull(),
    isPrimary: boolean('is_primary').default(false).notNull(),
    portalEnabled: boolean('portal_enabled').default(false).notNull(),
    portalPasswordHash: text('portal_password_hash'),
    googleSub: text('google_sub'),
    portalPermissionsJson: jsonb('portal_permissions_json').$type<Record<string, boolean>>().default({}).notNull(),
    emailOptIn: boolean('email_opt_in').default(true).notNull(),
    whatsappOptIn: boolean('whatsapp_opt_in').default(true).notNull(),
    whatsappVerified: boolean('whatsapp_verified').default(false).notNull(),
    whatsappConsentAt: timestamp('whatsapp_consent_at', { withTimezone: true, mode: 'string' }),
    whatsappConsentSource: text('whatsapp_consent_source'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    index('contacts_workspace_idx').on(table.workspaceId),
    index('contacts_customer_idx').on(table.customerId),
    index('contacts_workspace_email_idx').on(table.workspaceId, table.email),
  ],
);

export const customerVaultItems = pgTable(
  'customer_vault_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    serverAddress: text('server_address').default('').notNull(),
    username: text('username').default('').notNull(),
    secretEnc: text('secret_enc').notNull(),
    notes: text('notes').default('').notNull(),
    visibleToClient: boolean('visible_to_client').default(false).notNull(),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('vault_customer_idx').on(table.customerId)],
);

export const customFieldDefinitions = pgTable(
  'custom_field_definitions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    entityType: text('entity_type').notNull(), // customer | contact | lead | project | invoice
    key: text('key').notNull(),
    label: text('label').notNull(),
    fieldType: text('field_type').default('text').notNull(), // text | textarea | number | currency | date | datetime | select | multiselect | boolean | url | email | phone
    optionsJson: jsonb('options_json').$type<string[]>().default([]).notNull(),
    isRequired: boolean('is_required').default(false).notNull(),
    placeholder: text('placeholder').default('').notNull(),
    helpText: text('help_text').default('').notNull(),
    defaultValue: text('default_value').default('').notNull(),
    showInTable: boolean('show_in_table').default(false).notNull(),
    showInPortal: boolean('show_in_portal').default(false).notNull(),
    showOnPdf: boolean('show_on_pdf').default(false).notNull(),
    isActive: boolean('is_active').default(true).notNull(),
    sortOrder: integer('sort_order').default(0).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    uniqueIndex('custom_fields_workspace_entity_key_uidx').on(table.workspaceId, table.entityType, table.key),
    index('custom_fields_workspace_entity_idx').on(table.workspaceId, table.entityType),
  ],
);

export const leadPipelines = pgTable(
  'lead_pipelines',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    archived: boolean('archived').default(false).notNull(),
    version: integer('version').default(1).notNull(),
    isDefault: boolean('is_default').default(false).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('lead_pipelines_workspace_idx').on(table.workspaceId)],
);

export const leadStages = pgTable(
  'lead_stages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    pipelineId: uuid('pipeline_id')
      .notNull()
      .references(() => leadPipelines.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    color: text('color').default('#5A67D8').notNull(),
    probability: integer('probability').default(20).notNull(),
    sortOrder: integer('sort_order').default(0).notNull(),
    isWon: boolean('is_won').default(false).notNull(),
    isLost: boolean('is_lost').default(false).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('lead_stages_pipeline_idx').on(table.pipelineId)],
);

export const leadSources = pgTable(
  'lead_sources',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('lead_sources_workspace_idx').on(table.workspaceId)],
);

export const leads = pgTable(
  'leads',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    pipelineId: uuid('pipeline_id')
      .notNull()
      .references(() => leadPipelines.id, { onDelete: 'cascade' }),
    stageId: uuid('stage_id')
      .notNull()
      .references(() => leadStages.id, { onDelete: 'restrict' }),
    sourceId: uuid('source_id').references(() => leadSources.id, { onDelete: 'set null' }),
    assignedToId: uuid('assigned_to_id').references(() => users.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    company: text('company').default('').notNull(),
    email: text('email').default('').notNull(),
    phone: text('phone').default('').notNull(),
    whatsappPhone: text('whatsapp_phone').default('').notNull(),
    valueMinor: bigint('value_minor', { mode: 'number' }).default(0).notNull(),
    currency: text('currency').default('NGN').notNull(),
    status: text('status').default('open').notNull(), // open | won | lost
    notes: text('notes').default('').notNull(),
    nextFollowUpAt: timestamp('next_follow_up_at', { withTimezone: true }),
    convertedCustomerId: uuid('converted_customer_id').references(() => customers.id, { onDelete: 'set null' }),
    convertedProjectId: uuid('converted_project_id').references(() => projects.id, { onDelete: 'set null' }),
    customFieldsJson: jsonb('custom_fields_json').$type<Record<string, unknown>>().default({}).notNull(),
    sortOrder: integer('sort_order').default(0).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('leads_workspace_idx').on(table.workspaceId), index('leads_stage_idx').on(table.stageId)],
);

export const webToLeadForms = pgTable(
  'web_to_lead_forms',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    publicToken: text('public_token').notNull().unique(),
    name: text('name').notNull(),
    pipelineId: uuid('pipeline_id')
      .notNull()
      .references(() => leadPipelines.id, { onDelete: 'cascade' }),
    defaultStageId: uuid('default_stage_id')
      .notNull()
      .references(() => leadStages.id, { onDelete: 'restrict' }),
    defaultSourceId: uuid('default_source_id').references(() => leadSources.id, { onDelete: 'set null' }),
    assignedToId: uuid('assigned_to_id').references(() => users.id, { onDelete: 'set null' }),
    successMessage: text('success_message').default('Thank you! We will get back to you shortly.').notNull(),
    isActive: boolean('is_active').default(true).notNull(),
    submissionCount: integer('submission_count').default(0).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('web_forms_workspace_idx').on(table.workspaceId)],
);

export const timeEntries = pgTable(
  'time_entries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id').references(() => tasks.id, { onDelete: 'set null' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    description: text('description').default('').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    durationMinutes: integer('duration_minutes').default(0).notNull(),
    isBillable: boolean('is_billable').default(true).notNull(),
    hourlyRateMinor: bigint('hourly_rate_minor', { mode: 'number' }),
    currency: text('currency').default('NGN').notNull(),
    billedInvoiceId: uuid('billed_invoice_id').references((): AnyPgColumn => invoices.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    index('time_entries_workspace_idx').on(table.workspaceId),
    index('time_entries_project_idx').on(table.projectId),
    index('time_entries_user_idx').on(table.userId),
  ],
);

export const expenseCategories = pgTable(
  'expense_categories',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    color: text('color').default('#C48A1E').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('expense_categories_workspace_idx').on(table.workspaceId)],
);

export const expenseApprovalPolicies = pgTable(
  'expense_approval_policies',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    bands: jsonb('bands').$type<ExpenseBand[]>().notNull(),
    createdBy: uuid('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [uniqueIndex('expense_policy_version_idx').on(table.workspaceId, table.version)],
);

export const suppliers = pgTable(
  'suppliers',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    nameKey: text('name_key').notNull(),
    profile: jsonb('profile').$type<Supplier>().notNull(),
  },
  t => [uniqueIndex('supplier_name_idx').on(t.workspaceId, t.nameKey)],
);
export const purchaseOrders = pgTable(
  'purchase_orders',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    supplierId: uuid('supplier_id')
      .notNull()
      .references(() => suppliers.id),
    requestId: uuid('request_id').notNull(),
    document: jsonb('document').$type<PurchaseOrder>().notNull(),
  },
  t => [uniqueIndex('order_request_idx').on(t.workspaceId, t.requestId)],
);
export const expenses = pgTable(
  'expenses',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    categoryId: uuid('category_id').references(() => expenseCategories.id, { onDelete: 'set null' }),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    vendor: text('vendor').default('').notNull(),
    title: text('title').notNull(),
    notes: text('notes').default('').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    taxRateId: uuid('tax_rate_id'),
    taxName: text('tax_name').default('').notNull(),
    taxRateBps: integer('tax_rate_bps').default(0).notNull(),
    taxAmountMinor: bigint('tax_amount_minor', { mode: 'number' }).default(0).notNull(),
    taxInclusive: boolean('tax_inclusive').default(false).notNull(),
    currency: text('currency').default('NGN').notNull(),
    expenseDate: date('expense_date').notNull(),
    bookedExchangeRateMicros: bigint('booked_exchange_rate_micros', { mode: 'number' }),
    dueOn: date('due_on'),
    purchase: jsonb('purchase_json').$type<PurchaseLink>(),
    vendorPayments: jsonb('vendor_payments_json').$type<ExpenseVendorPaymentDto[]>().notNull().default([]),
    postingAccountId: uuid('posting_account_id'),
    bankAccountId: uuid('bank_account_id'),
    paymentMode: text('payment_mode').default('bank_transfer').notNull(),
    reference: text('reference').default('').notNull(),
    status: text('status').default('approved').notNull(), // draft | submitted | approved | rejected | reimbursed
    isBillable: boolean('is_billable').default(false).notNull(),
    reimbursable: boolean('reimbursable').default(false).notNull(),
    markupBps: integer('markup_bps').default(0).notNull(),
    recurringFrequency: text('recurring_frequency'),
    billedInvoiceId: uuid('billed_invoice_id').references((): AnyPgColumn => invoices.id, { onDelete: 'set null' }),
    receiptFileName: text('receipt_file_name'),
    receiptStorageKey: text('receipt_storage_key'),
    receiptMimeType: text('receipt_mime_type'),
    approval: jsonb('approval_json').$type<ExpenseApproval>(),
    decisions: jsonb('decisions_json').$type<ExpenseDecisionDto[]>().notNull().default([]),
    historicalImport: boolean('historical_import').notNull().default(false),
    approvedById: uuid('approved_by_id').references(() => users.id, { onDelete: 'set null' }),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    rejectionReason: text('rejection_reason').default('').notNull(),
    customFieldsJson: jsonb('custom_fields_json').$type<Record<string, unknown>>().default({}).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    index('expenses_workspace_idx').on(table.workspaceId),
    index('expenses_project_idx').on(table.projectId),
    index('expenses_customer_idx').on(table.customerId),
  ],
);

export const clientRegistrations = pgTable(
  'client_registrations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    status: text('status').default('pending').notNull(), // pending | approved | rejected
    accountType: text('account_type').default('company').notNull(), // company | individual
    companyName: text('company_name').default('').notNull(),
    firstName: text('first_name').notNull(),
    lastName: text('last_name').default('').notNull(),
    email: text('email').notNull(),
    phone: text('phone').default('').notNull(),
    whatsappPhone: text('whatsapp_phone').default('').notNull(),
    website: text('website').default('').notNull(),
    taxId: text('tax_id').default('').notNull(),
    addressJson: jsonb('address_json').$type<Record<string, string>>().default({}).notNull(),
    notes: text('notes').default('').notNull(),
    passwordHash: text('password_hash').notNull(),
    googleSub: text('google_sub'),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'set null' }),
    reviewedById: uuid('reviewed_by_id').references(() => users.id, { onDelete: 'set null' }),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    rejectionReason: text('rejection_reason'),
    ipAddress: text('ip_address'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    index('client_registrations_workspace_idx').on(table.workspaceId),
    index('client_registrations_ws_status_idx').on(table.workspaceId, table.status),
    index('client_registrations_ws_email_idx').on(table.workspaceId, table.email),
  ],
);

export type ClientRegistrationRow = typeof clientRegistrations.$inferSelect;
export type CustomerGroup = typeof customerGroups.$inferSelect;
export type Customer = typeof customers.$inferSelect;
export type Contact = typeof contacts.$inferSelect;
export type CustomerVaultItem = typeof customerVaultItems.$inferSelect;
export type CustomFieldDefinition = typeof customFieldDefinitions.$inferSelect;
export type LeadPipeline = typeof leadPipelines.$inferSelect;
export type LeadStage = typeof leadStages.$inferSelect;
export type LeadSource = typeof leadSources.$inferSelect;
export type Lead = typeof leads.$inferSelect;
export type WebToLeadForm = typeof webToLeadForms.$inferSelect;
export type TimeEntry = typeof timeEntries.$inferSelect;
export type ExpenseCategory = typeof expenseCategories.$inferSelect;
export type Expense = typeof expenses.$inferSelect;

export const salesActivities = pgTable(
  'sales_activities',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    leadId: uuid('lead_id').references(() => leads.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'cascade' }),
    ownerId: uuid('owner_id').references(() => users.id, { onDelete: 'set null' }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    kind: text('kind').$type<'call' | 'meeting' | 'note' | 'follow-up'>().notNull(),
    title: text('title').notNull(),
    dueAt: timestamp('due_at', { withTimezone: true }).notNull(),
    timezone: text('timezone').notNull(),
    reminderMinutes: integer('reminder_minutes'),
    remindAt: timestamp('remind_at', { withTimezone: true }),
    outcome: text('outcome').notNull(),
    status: text('status').$type<'open' | 'completed' | 'cancelled'>().notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    closedBy: uuid('closed_by').references(() => users.id, { onDelete: 'set null' }),
    version: integer('version').notNull().default(1),
  },
  table => [
    index('sales_activities_reminder_idx').on(table.workspaceId, table.ownerId, table.remindAt),
    index('sales_activities_lead_idx').on(table.workspaceId, table.leadId),
    index('sales_activities_customer_idx').on(table.workspaceId, table.customerId),
  ],
);

// Independent, workspace-scoped sales records. Keys are generated by the service.
export const salesEntries = pgTable(
  'sales_entries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    data: jsonb('data').$type<SalesEntry>().notNull(),
  },
  t => [uniqueIndex('sales_entries_workspace_key').on(t.workspaceId, t.key)],
);

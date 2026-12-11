import { bigint, boolean, date, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';
import type { ProposalBlock, TaxBreakdownEntry } from '@crm-studio/shared';
import { estimates, invoices } from './billing.js';
import { users, workspaces } from './core.js';
import { contacts, customers, leads } from './crm.js';
import { ticketDepartments } from './operations.js';
import { projects, tasks } from './pm.js';

export const proposalTemplates = pgTable(
  'proposal_templates',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').default('').notNull(),
    category: text('category').default('General').notNull(),
    currency: text('currency').default('NGN').notNull(),
    blocksJson: jsonb('blocks_json').$type<ProposalBlock[]>().default([]).notNull(),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('proposal_templates_workspace_idx').on(table.workspaceId)],
);

export const proposals = pgTable(
  'proposals',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'restrict' }),
    leadId: uuid('lead_id').references(() => leads.id, { onDelete: 'set null' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    templateId: uuid('template_id').references(() => proposalTemplates.id, { onDelete: 'set null' }),
    proposalNumber: text('proposal_number').notNull(),
    publicToken: text('public_token').notNull().unique(),
    title: text('title').notNull(),
    status: text('status').default('draft').notNull(), // draft | sent | viewed | accepted | declined | expired | converted
    issueDate: date('issue_date').notNull(),
    expiryDate: date('expiry_date').notNull(),
    currency: text('currency').default('NGN').notNull(),
    subtotalMinor: bigint('subtotal_minor', { mode: 'number' }).default(0).notNull(),
    discountType: text('discount_type').default('none').notNull(),
    discountValue: bigint('discount_value', { mode: 'number' }).default(0).notNull(),
    discountTiming: text('discount_timing').default('before_tax').notNull(),
    discountMinor: bigint('discount_minor', { mode: 'number' }).default(0).notNull(),
    taxTotalMinor: bigint('tax_total_minor', { mode: 'number' }).default(0).notNull(),
    adjustmentMinor: bigint('adjustment_minor', { mode: 'number' }).default(0).notNull(),
    totalMinor: bigint('total_minor', { mode: 'number' }).default(0).notNull(),
    taxBreakdownJson: jsonb('tax_breakdown_json').$type<TaxBreakdownEntry[]>().default([]).notNull(),
    notes: text('notes').default('').notNull(),
    templateKey: text('template_key').default('studio_minimal').notNull(),
    blocksJson: jsonb('blocks_json').$type<ProposalBlock[]>().default([]).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    acceptedByName: text('accepted_by_name'),
    acceptedByEmail: text('accepted_by_email'),
    acceptedByTitle: text('accepted_by_title'),
    signatureType: text('signature_type'), // drawn | typed
    signatureData: text('signature_data'),
    acceptedIp: text('accepted_ip'),
    acceptedUserAgent: text('accepted_user_agent'),
    documentHash: text('document_hash'),
    declinedAt: timestamp('declined_at', { withTimezone: true }),
    declineReason: text('decline_reason'),
    convertedEstimateId: uuid('converted_estimate_id').references(() => estimates.id, { onDelete: 'set null' }),
    convertedInvoiceId: uuid('converted_invoice_id').references(() => invoices.id, { onDelete: 'set null' }),
    convertedContractId: uuid('converted_contract_id').references((): AnyPgColumn => contracts.id, { onDelete: 'set null' }),
    convertedProjectId: uuid('converted_project_id').references(() => projects.id, { onDelete: 'set null' }),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    viewedAt: timestamp('viewed_at', { withTimezone: true }),
    viewCount: integer('view_count').default(0).notNull(),
    pdfVersion: integer('pdf_version').default(1).notNull(),
    legacyPerfexId: integer('legacy_perfex_id'),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    uniqueIndex('proposals_workspace_number_uidx').on(table.workspaceId, table.proposalNumber),
    index('proposals_workspace_idx').on(table.workspaceId),
    index('proposals_customer_idx').on(table.customerId),
  ],
);

export const contractTemplates = pgTable(
  'contract_templates',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    contractType: text('contract_type').default('Master Services Agreement').notNull(),
    description: text('description').default('').notNull(),
    bodyHtml: text('body_html').notNull(),
    defaultTerms: text('default_terms').default('').notNull(),
    defaultRenewalNoticeDays: integer('default_renewal_notice_days').default(30).notNull(),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('contract_templates_workspace_idx').on(table.workspaceId)],
);

export const contracts = pgTable(
  'contracts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'restrict' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    sourceProposalId: uuid('source_proposal_id').references(() => proposals.id, { onDelete: 'set null' }),
    templateId: uuid('template_id').references(() => contractTemplates.id, { onDelete: 'set null' }),
    contractNumber: text('contract_number').notNull(),
    publicToken: text('public_token').notNull().unique(),
    title: text('title').notNull(),
    contractType: text('contract_type').default('Master Services Agreement').notNull(),
    status: text('status').default('draft').notNull(), // draft | sent | viewed | signed | active | expiring_soon | expired | terminated
    startDate: date('start_date').notNull(),
    endDate: date('end_date'),
    autoRenew: boolean('auto_renew').default(false).notNull(),
    renewalNoticeDays: integer('renewal_notice_days').default(30).notNull(),
    valueMinor: bigint('value_minor', { mode: 'number' }).default(0).notNull(),
    currency: text('currency').default('NGN').notNull(),
    bodyHtml: text('body_html').notNull(),
    terms: text('terms').default('').notNull(),
    notes: text('notes').default('').notNull(),
    documentHash: text('document_hash').notNull(),
    signedAt: timestamp('signed_at', { withTimezone: true }),
    signedByName: text('signed_by_name'),
    signedByEmail: text('signed_by_email'),
    signedByTitle: text('signed_by_title'),
    signatureType: text('signature_type'), // drawn | typed
    signatureData: text('signature_data'),
    signedIp: text('signed_ip'),
    signedUserAgent: text('signed_user_agent'),
    certificateHash: text('certificate_hash'),
    countersignedByName: text('countersigned_by_name'),
    countersignedByTitle: text('countersigned_by_title'),
    countersignedAt: timestamp('countersigned_at', { withTimezone: true }),
    countersignatureData: text('countersignature_data'),
    renewalAlertSentAt: timestamp('renewal_alert_sent_at', { withTimezone: true }),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    viewedAt: timestamp('viewed_at', { withTimezone: true }),
    viewCount: integer('view_count').default(0).notNull(),
    pdfVersion: integer('pdf_version').default(1).notNull(),
    legacyPerfexId: integer('legacy_perfex_id'),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    uniqueIndex('contracts_workspace_number_uidx').on(table.workspaceId, table.contractNumber),
    index('contracts_workspace_idx').on(table.workspaceId),
    index('contracts_customer_idx').on(table.customerId),
    index('contracts_status_end_idx').on(table.workspaceId, table.status, table.endDate),
  ],
);

export const contractRenewalAlerts = pgTable(
  'contract_renewal_alerts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    contractId: uuid('contract_id')
      .notNull()
      .references(() => contracts.id, { onDelete: 'cascade' }),
    daysBeforeExpiry: integer('days_before_expiry').default(30).notNull(),
    status: text('status').default('queued').notNull(), // queued | sent | dismissed
    message: text('message').default('').notNull(),
    scheduledAt: timestamp('scheduled_at', { withTimezone: true }).defaultNow().notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('contract_renewal_alerts_workspace_idx').on(table.workspaceId), index('contract_renewal_alerts_contract_idx').on(table.contractId)],
);

export const portalSessions = pgTable(
  'portal_sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    contactId: uuid('contact_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    impersonatedByUserId: uuid('impersonated_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    impersonatedByName: text('impersonated_by_name'),
    impersonatedByEmail: text('impersonated_by_email'),
    impersonationReason: text('impersonation_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('portal_sessions_workspace_idx').on(table.workspaceId), index('portal_sessions_contact_idx').on(table.contactId)],
);

export const portalMagicLinks = pgTable(
  'portal_magic_links',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    contactId: uuid('contact_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('portal_magic_links_workspace_idx').on(table.workspaceId), index('portal_magic_links_contact_idx').on(table.contactId)],
);

export const projectDiscussions = pgTable(
  'project_discussions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    authorType: text('author_type').default('staff').notNull(), // staff | client
    authorUserId: uuid('author_user_id').references(() => users.id, { onDelete: 'set null' }),
    authorContactId: uuid('author_contact_id').references(() => contacts.id, { onDelete: 'set null' }),
    authorName: text('author_name').notNull(),
    body: text('body').notNull(),
    visibleToClient: boolean('visible_to_client').default(true).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('project_discussions_workspace_idx').on(table.workspaceId), index('project_discussions_project_idx').on(table.projectId)],
);

export const portalTickets = pgTable(
  'portal_tickets',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'set null' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    departmentId: uuid('department_id').references((): AnyPgColumn => ticketDepartments.id, { onDelete: 'set null' }),
    assignedToId: uuid('assigned_to_id').references(() => users.id, { onDelete: 'set null' }),
    linkedTaskId: uuid('linked_task_id').references(() => tasks.id, { onDelete: 'set null' }),
    ticketNumber: text('ticket_number').notNull(),
    subject: text('subject').notNull(),
    department: text('department').default('General Support').notNull(),
    priority: text('priority').default('medium').notNull(), // low | medium | high | urgent
    status: text('status').default('open').notNull(), // open | in_progress | answered | on_hold | closed
    source: text('source').default('portal').notNull(), // portal | email | staff | api
    emailMessageId: text('email_message_id'),
    emailReferences: text('email_references'),
    emailFrom: text('email_from'),
    emailTo: text('email_to'),
    tagsJson: jsonb('tags_json').$type<string[]>().default([]).notNull(),
    slaPolicyId: uuid('sla_policy_id'),
    slaContractId: uuid('sla_contract_id'),
    slaTierName: text('sla_tier_name').default('').notNull(),
    slaCoverage: text('sla_coverage').default('none').notNull(),
    slaPausedAt: timestamp('sla_paused_at', { withTimezone: true }),
    slaTotalPausedMinutes: integer('sla_total_paused_minutes').default(0).notNull(),
    slaFirstResponseDueAt: timestamp('sla_first_response_due_at', { withTimezone: true }),
    slaResolutionDueAt: timestamp('sla_resolution_due_at', { withTimezone: true }),
    firstResponseAt: timestamp('first_response_at', { withTimezone: true }),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    slaBreached: boolean('sla_breached').default(false).notNull(),
    customFieldsJson: jsonb('custom_fields_json').$type<Record<string, unknown>>().default({}).notNull(),
    description: text('description').notNull(),
    descriptionHtml: text('description_html'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    uniqueIndex('portal_tickets_workspace_number_uidx').on(table.workspaceId, table.ticketNumber),
    index('portal_tickets_workspace_idx').on(table.workspaceId),
    index('portal_tickets_customer_idx').on(table.customerId),
    index('portal_tickets_assigned_idx').on(table.assignedToId),
  ],
);

export const portalTicketReplies = pgTable(
  'portal_ticket_replies',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    ticketId: uuid('ticket_id')
      .notNull()
      .references(() => portalTickets.id, { onDelete: 'cascade' }),
    authorType: text('author_type').default('client').notNull(), // staff | client
    authorUserId: uuid('author_user_id').references(() => users.id, { onDelete: 'set null' }),
    authorContactId: uuid('author_contact_id').references(() => contacts.id, { onDelete: 'set null' }),
    authorName: text('author_name').notNull(),
    body: text('body').notNull(),
    bodyHtml: text('body_html'),
    emailMessageId: text('email_message_id'),
    isInternal: boolean('is_internal').default(false).notNull(),
    source: text('source').default('portal').notNull(), // portal | staff | email
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('portal_ticket_replies_workspace_idx').on(table.workspaceId), index('portal_ticket_replies_ticket_idx').on(table.ticketId)],
);

export type ProposalTemplateRow = typeof proposalTemplates.$inferSelect;
export type ProposalRow = typeof proposals.$inferSelect;
export type ContractTemplateRow = typeof contractTemplates.$inferSelect;
export type ContractRow = typeof contracts.$inferSelect;
export type ContractRenewalAlertRow = typeof contractRenewalAlerts.$inferSelect;
export type PortalSessionRow = typeof portalSessions.$inferSelect;
export type PortalMagicLinkRow = typeof portalMagicLinks.$inferSelect;
export type ProjectDiscussionRow = typeof projectDiscussions.$inferSelect;
export type PortalTicketRow = typeof portalTickets.$inferSelect;
export type PortalTicketReplyRow = typeof portalTicketReplies.$inferSelect;

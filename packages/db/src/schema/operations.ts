import { boolean, date, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { SlaBusinessHoursConfig, SlaPriorityTargetsMap } from '@crm-studio/shared';
import { users, workspaces } from './core.js';
import { contacts, customers } from './crm.js';

export const emailProviderConfigs = pgTable(
  'email_provider_configs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    provider: text('provider').default('smtp').notNull(), // smtp | resend | postmark | ses
    enabled: boolean('enabled').default(false).notNull(),
    authMailApproved: boolean('auth_mail_approved').default(false).notNull(),
    fromName: text('from_name').default('CRM Studio').notNull(),
    fromEmail: text('from_email').default('').notNull(),
    replyTo: text('reply_to').default('').notNull(),
    smtpHost: text('smtp_host').default('').notNull(),
    smtpPort: integer('smtp_port').default(587).notNull(),
    smtpSecure: boolean('smtp_secure').default(false).notNull(),
    smtpUser: text('smtp_user').default('').notNull(),
    smtpPassEnc: text('smtp_pass_enc'),
    apiKeyEnc: text('api_key_enc'),
    sesRegion: text('ses_region').default('us-east-1').notNull(),
    sesAccessKeyId: text('ses_access_key_id').default('').notNull(),
    sesSecretAccessKeyEnc: text('ses_secret_access_key_enc'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [uniqueIndex('email_provider_configs_workspace_uidx').on(table.workspaceId), index('email_provider_configs_workspace_idx').on(table.workspaceId)],
);

export const whatsappConfigs = pgTable(
  'whatsapp_configs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    enabled: boolean('enabled').default(false).notNull(),
    phoneNumberId: text('phone_number_id').default('').notNull(),
    wabaId: text('waba_id').default('').notNull(),
    apiVersion: text('api_version').default('v21.0').notNull(),
    accessTokenEnc: text('access_token_enc'),
    webhookVerifyTokenEnc: text('webhook_verify_token_enc'),
    appSecretEnc: text('app_secret_enc'),
    defaultLanguage: text('default_language').default('en_US').notNull(),
    sendPdfDocuments: boolean('send_pdf_documents').default(true).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [uniqueIndex('whatsapp_configs_workspace_uidx').on(table.workspaceId), index('whatsapp_configs_workspace_idx').on(table.workspaceId)],
);

export const notificationTemplates = pgTable(
  'notification_templates',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    eventType: text('event_type').notNull(),
    channel: text('channel').notNull(), // email | whatsapp
    name: text('name').notNull(),
    subject: text('subject').default('').notNull(),
    bodyHtml: text('body_html').default('').notNull(),
    bodyText: text('body_text').default('').notNull(),
    whatsappTemplateName: text('whatsapp_template_name').default('').notNull(),
    whatsappLanguage: text('whatsapp_language').default('en_US').notNull(),
    whatsappCtaLabel: text('whatsapp_cta_label').default('View Document').notNull(),
    whatsappMapping: jsonb('whatsapp_mapping').$type<import('@crm-studio/shared').WhatsappTemplateMapping>(),
    attachPdf: boolean('attach_pdf').default(true).notNull(),
    isActive: boolean('is_active').default(true).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    uniqueIndex('notification_templates_ws_event_channel_uidx').on(table.workspaceId, table.eventType, table.channel),
    index('notification_templates_workspace_idx').on(table.workspaceId),
  ],
);

export const notificationDeliveryLogs = pgTable(
  'notification_delivery_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'set null' }),
    channel: text('channel').notNull(), // email | whatsapp
    provider: text('provider').notNull(), // smtp | resend | postmark | ses | meta_whatsapp
    eventType: text('event_type').notNull(),
    documentType: text('document_type'),
    documentId: uuid('document_id'),
    recipient: text('recipient').notNull(),
    subject: text('subject').default('').notNull(),
    bodyPreview: text('body_preview').default('').notNull(),
    status: text('status').default('queued').notNull(), // queued | sent | delivered | read | failed
    providerMessageId: text('provider_message_id'),
    attachmentName: text('attachment_name'),
    publicUrl: text('public_url'),
    attempts: integer('attempts').default(0).notNull(),
    maxAttempts: integer('max_attempts').default(3).notNull(),
    errorMessage: text('error_message'),
    payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().default({}).notNull(),
    metadataJson: jsonb('metadata_json').$type<Record<string, unknown>>().default({}).notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    readAt: timestamp('read_at', { withTimezone: true }),
    failedAt: timestamp('failed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    index('notification_logs_workspace_idx').on(table.workspaceId),
    index('notification_logs_customer_idx').on(table.customerId),
    index('notification_logs_provider_msg_idx').on(table.providerMessageId),
    index('notification_logs_ws_channel_status_idx').on(table.workspaceId, table.channel, table.status),
    index('notification_logs_ws_created_idx').on(table.workspaceId, table.createdAt),
  ],
);

export const ticketDepartments = pgTable(
  'ticket_departments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    email: text('email').default('').notNull(),
    fromName: text('from_name').default('').notNull(),
    replyToEmail: text('reply_to_email').default('').notNull(),
    description: text('description').default('').notNull(),
    color: text('color').default('#4b5bd6').notNull(),
    defaultPriority: text('default_priority').default('medium').notNull(), // low | medium | high | urgent
    autoAssignMode: text('auto_assign_mode').default('none').notNull(), // none | specific | round_robin | least_busy
    defaultAssigneeId: uuid('default_assignee_id').references(() => users.id, { onDelete: 'set null' }),
    slaPolicyId: uuid('sla_policy_id'),
    slaFirstResponseMinutes: integer('sla_first_response_minutes').default(240).notNull(),
    slaResolutionMinutes: integer('sla_resolution_minutes').default(2880).notNull(),
    isDefault: boolean('is_default').default(false).notNull(),
    isActive: boolean('is_active').default(true).notNull(),
    isPublic: boolean('is_public').default(true).notNull(),
    autoReplyEnabled: boolean('auto_reply_enabled').default(true).notNull(),
    imapEnabled: boolean('imap_enabled').default(false).notNull(),
    imapHost: text('imap_host').default('').notNull(),
    imapPort: integer('imap_port').default(993).notNull(),
    imapSecure: boolean('imap_secure').default(true).notNull(),
    imapUser: text('imap_user').default('').notNull(),
    imapPasswordEnc: text('imap_password_enc'),
    imapFolder: text('imap_folder').default('INBOX').notNull(),
    imapDeleteAfterImport: boolean('imap_delete_after_import').default(false).notNull(),
    lastPolledAt: timestamp('last_polled_at', { withTimezone: true }),
    lastPollError: text('last_poll_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('ticket_departments_workspace_idx').on(table.workspaceId)],
);

export const cannedReplies = pgTable(
  'canned_replies',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    departmentId: uuid('department_id').references(() => ticketDepartments.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    shortcut: text('shortcut').default('').notNull(),
    body: text('body').notNull(),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('canned_replies_workspace_idx').on(table.workspaceId)],
);

export const emailPipingConfigs = pgTable(
  'email_piping_configs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    enabled: boolean('enabled').default(false).notNull(),
    inboundAddress: text('inbound_address').default('').notNull(),
    webhookSecretEnc: text('webhook_secret_enc'),
    imapHost: text('imap_host').default('').notNull(),
    imapPort: integer('imap_port').default(993).notNull(),
    imapSecure: boolean('imap_secure').default(true).notNull(),
    imapUser: text('imap_user').default('').notNull(),
    imapPasswordEnc: text('imap_password_enc'),
    defaultDepartmentId: uuid('default_department_id').references(() => ticketDepartments.id, { onDelete: 'set null' }),
    lastPolledAt: timestamp('last_polled_at', { withTimezone: true }),
    lastPollError: text('last_poll_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [uniqueIndex('email_piping_configs_workspace_uidx').on(table.workspaceId), index('email_piping_configs_workspace_idx').on(table.workspaceId)],
);

export const kbCategories = pgTable(
  'kb_categories',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    description: text('description').default('').notNull(),
    icon: text('icon').default('book-open').notNull(),
    visibility: text('visibility').default('public').notNull(), // public | internal
    sortOrder: integer('sort_order').default(0).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [uniqueIndex('kb_categories_ws_slug_uidx').on(table.workspaceId, table.slug), index('kb_categories_workspace_idx').on(table.workspaceId)],
);

export const kbArticles = pgTable(
  'kb_articles',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    categoryId: uuid('category_id').references(() => kbCategories.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    slug: text('slug').notNull(),
    summary: text('summary').default('').notNull(),
    bodyHtml: text('body_html').notNull(),
    visibility: text('visibility').default('public').notNull(), // public | internal
    status: text('status').default('published').notNull(), // draft | published
    tagsJson: jsonb('tags_json').$type<string[]>().default([]).notNull(),
    viewCount: integer('view_count').default(0).notNull(),
    helpfulYes: integer('helpful_yes').default(0).notNull(),
    helpfulNo: integer('helpful_no').default(0).notNull(),
    authorId: uuid('author_id').references(() => users.id, { onDelete: 'set null' }),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    uniqueIndex('kb_articles_ws_slug_uidx').on(table.workspaceId, table.slug),
    index('kb_articles_workspace_idx').on(table.workspaceId),
    index('kb_articles_category_idx').on(table.categoryId),
  ],
);

export const kbArticleVotes = pgTable(
  'kb_article_votes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    articleId: uuid('article_id')
      .notNull()
      .references(() => kbArticles.id, { onDelete: 'cascade' }),
    voterFingerprint: text('voter_fingerprint').notNull(),
    helpful: boolean('helpful').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    uniqueIndex('kb_article_votes_article_voter_uidx').on(table.articleId, table.voterFingerprint),
    index('kb_article_votes_workspace_idx').on(table.workspaceId),
    index('kb_article_votes_article_idx').on(table.articleId),
  ],
);

export const slaPolicies = pgTable(
  'sla_policies',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    code: text('code').default('').notNull(),
    description: text('description').default('').notNull(),
    isDefault: boolean('is_default').default(false).notNull(),
    isActive: boolean('is_active').default(true).notNull(),
    businessHoursMode: text('business_hours_mode').default('business_hours').notNull(), // 24x7 | business_hours
    businessHoursJson: jsonb('business_hours_json')
      .$type<SlaBusinessHoursConfig>()
      .default({ timezone: 'UTC', workDays: [1, 2, 3, 4, 5], startHour: 9, endHour: 17 })
      .notNull(),
    targetsJson: jsonb('targets_json')
      .$type<SlaPriorityTargetsMap>()
      .default({
        urgent: { firstResponseMinutes: 60, resolutionMinutes: 240 },
        high: { firstResponseMinutes: 120, resolutionMinutes: 480 },
        medium: { firstResponseMinutes: 240, resolutionMinutes: 1440 },
        low: { firstResponseMinutes: 480, resolutionMinutes: 2880 },
      })
      .notNull(),
    warningThresholdPct: integer('warning_threshold_pct').default(80).notNull(),
    pauseOnStatuses: text('pause_on_statuses').array().default(['on_hold', 'answered']).notNull(),
    escalationNotifyRoles: text('escalation_notify_roles').array().default(['owner', 'admin']).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('sla_policies_workspace_idx').on(table.workspaceId)],
);

export const slaContracts = pgTable(
  'sla_contracts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    slaPolicyId: uuid('sla_policy_id')
      .notNull()
      .references(() => slaPolicies.id, { onDelete: 'restrict' }),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    contractId: uuid('contract_id'),
    name: text('name').notNull(),
    contactIds: text('contact_ids').array().default([]).notNull(),
    startsAt: date('starts_at').notNull(),
    endsAt: date('ends_at').notNull(),
    status: text('status').default('active').notNull(), // active | expiring_soon | expired | suspended
    includedTicketsPerMonth: integer('included_tickets_per_month'),
    includedSupportHours: integer('included_support_hours'),
    autoRenew: boolean('auto_renew').default(false).notNull(),
    notes: text('notes').default('').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    index('sla_contracts_workspace_idx').on(table.workspaceId),
    index('sla_contracts_customer_idx').on(table.customerId),
    index('sla_contracts_policy_idx').on(table.slaPolicyId),
  ],
);

export type SlaPolicyRow = typeof slaPolicies.$inferSelect;
export type SlaContractRow = typeof slaContracts.$inferSelect;
export type EmailProviderConfigRow = typeof emailProviderConfigs.$inferSelect;
export type WhatsappConfigRow = typeof whatsappConfigs.$inferSelect;
export type NotificationTemplateRow = typeof notificationTemplates.$inferSelect;
export type NotificationDeliveryLogRow = typeof notificationDeliveryLogs.$inferSelect;
export type TicketDepartmentRow = typeof ticketDepartments.$inferSelect;
export type CannedReplyRow = typeof cannedReplies.$inferSelect;
export type EmailPipingConfigRow = typeof emailPipingConfigs.$inferSelect;
export type KbCategoryRow = typeof kbCategories.$inferSelect;
export type KbArticleRow = typeof kbArticles.$inferSelect;
export type KbArticleVoteRow = typeof kbArticleVotes.$inferSelect;

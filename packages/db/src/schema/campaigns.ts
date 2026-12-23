import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { CampaignAudienceFilterDto } from '@crm-studio/shared';
import { users, workspaces } from './core.js';
import { contacts, customers, leads } from './crm.js';

export const campaignSenderProfiles = pgTable(
  'campaign_sender_profiles',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    isDefault: boolean('is_default').default(false).notNull(),
    isActive: boolean('is_active').default(true).notNull(),
    transportMode: text('transport_mode').default('dedicated').notNull(), // dedicated | workspace_default
    provider: text('provider').default('smtp').notNull(), // smtp | resend | postmark | ses
    fromName: text('from_name').notNull(),
    fromEmail: text('from_email').notNull(),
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
    dailyLimit: integer('daily_limit').default(2000).notNull(),
    hourlyLimit: integer('hourly_limit').default(300).notNull(),
    batchSize: integer('batch_size').default(50).notNull(),
    throttleMs: integer('throttle_ms').default(150).notNull(),
    companyAddress: text('company_address').default('').notNull(),
    unsubscribeFooterText: text('unsubscribe_footer_text').default('You are receiving this email because you are a valued contact.').notNull(),
    trackOpensDefault: boolean('track_opens_default').default(true).notNull(),
    trackClicksDefault: boolean('track_clicks_default').default(true).notNull(),
    lastTestedAt: timestamp('last_tested_at', { withTimezone: true }),
    lastTestStatus: text('last_test_status'),
    lastTestError: text('last_test_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('campaign_senders_workspace_idx').on(table.workspaceId)],
);

export const campaignLists = pgTable(
  'campaign_lists',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    audience: jsonb('audience').$type<CampaignAudienceFilterDto>().notNull(),
  },
  t => [uniqueIndex('campaign_list_name_idx').on(t.workspaceId, t.name)],
);

export const campaignTemplates = pgTable(
  'campaign_templates',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    category: text('category').default('General').notNull(),
    description: text('description').default('').notNull(),
    subject: text('subject').notNull(),
    previewText: text('preview_text').default('').notNull(),
    bodyHtml: text('body_html').notNull(),
    bodyText: text('body_text').default('').notNull(),
    layoutStyle: text('layout_style').default('simple').notNull(),
    isSystem: boolean('is_system').default(false).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('campaign_templates_workspace_idx').on(table.workspaceId)],
);

export const emailCampaigns = pgTable(
  'email_campaigns',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    subject: text('subject').notNull(),
    previewText: text('preview_text').default('').notNull(),
    senderProfileId: uuid('sender_profile_id').references(() => campaignSenderProfiles.id, { onDelete: 'set null' }),
    templateId: uuid('template_id').references(() => campaignTemplates.id, { onDelete: 'set null' }),
    bodyHtml: text('body_html').notNull(),
    bodyText: text('body_text').default('').notNull(),
    layoutStyle: text('layout_style').default('simple').notNull(),
    status: text('status').default('draft').notNull(), // draft | scheduled | sending | paused | sent | cancelled | failed
    audienceJson: jsonb('audience_json').$type<CampaignAudienceFilterDto>().notNull(),
    trackOpens: boolean('track_opens').default(true).notNull(),
    trackClicks: boolean('track_clicks').default(true).notNull(),
    scheduledAt: timestamp('scheduled_at', { withTimezone: true }),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    pausedAt: timestamp('paused_at', { withTimezone: true }),
    totalRecipients: integer('total_recipients').default(0).notNull(),
    sentCount: integer('sent_count').default(0).notNull(),
    failedCount: integer('failed_count').default(0).notNull(),
    skippedCount: integer('skipped_count').default(0).notNull(),
    uniqueOpenCount: integer('unique_open_count').default(0).notNull(),
    openCount: integer('open_count').default(0).notNull(),
    uniqueClickCount: integer('unique_click_count').default(0).notNull(),
    clickCount: integer('click_count').default(0).notNull(),
    unsubscribeCount: integer('unsubscribe_count').default(0).notNull(),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('email_campaigns_workspace_idx').on(table.workspaceId), index('email_campaigns_ws_status_idx').on(table.workspaceId, table.status)],
);

export const campaignRecipients = pgTable(
  'campaign_recipients',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => emailCampaigns.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    name: text('name').default('').notNull(),
    companyName: text('company_name').default('').notNull(),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'set null' }),
    leadId: uuid('lead_id').references(() => leads.id, { onDelete: 'set null' }),
    trackingToken: text('tracking_token').notNull(),
    status: text('status').default('pending').notNull(), // pending | sent | failed | skipped | unsubscribed
    providerMessageId: text('provider_message_id'),
    errorMessage: text('error_message'),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    firstOpenedAt: timestamp('first_opened_at', { withTimezone: true }),
    lastOpenedAt: timestamp('last_opened_at', { withTimezone: true }),
    openCount: integer('open_count').default(0).notNull(),
    firstClickedAt: timestamp('first_clicked_at', { withTimezone: true }),
    lastClickedAt: timestamp('last_clicked_at', { withTimezone: true }),
    clickCount: integer('click_count').default(0).notNull(),
    clickedUrlsJson: jsonb('clicked_urls_json').$type<string[]>().default([]).notNull(),
    unsubscribedAt: timestamp('unsubscribed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    uniqueIndex('campaign_recipients_token_uidx').on(table.trackingToken),
    index('campaign_recipients_campaign_status_idx').on(table.campaignId, table.status),
    index('campaign_recipients_ws_sent_idx').on(table.workspaceId, table.sentAt),
  ],
);

export const campaignUnsubscribes = pgTable(
  'campaign_unsubscribes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    reason: text('reason').default('').notNull(),
    source: text('source').default('link').notNull(), // link | one_click | manual
    campaignId: uuid('campaign_id').references(() => emailCampaigns.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    uniqueIndex('campaign_unsubscribes_ws_email_uidx').on(table.workspaceId, table.email),
    index('campaign_unsubscribes_workspace_idx').on(table.workspaceId),
  ],
);

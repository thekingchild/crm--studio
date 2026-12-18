import { bigint, boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type {
  ConversationState,
  WorkflowTiming,
  PublishedWorkflow,
  Workflow,
  AutomationAction,
  AutomationCondition,
  PerfexReconciliationReport,
  PerfexTableSummary,
} from '@crm-studio/shared';
import { users, workspaces } from './core.js';

export const apiKeys = pgTable(
  'api_keys',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    keyPrefix: text('key_prefix').notNull(),
    keyHash: text('key_hash').notNull().unique(),
    scopes: text('scopes').array().default([]).notNull(),
    rateLimitPerMin: integer('rate_limit_per_min').default(120).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('api_keys_workspace_idx').on(table.workspaceId)],
);

export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    idempotencyKey: text('idempotency_key').notNull(),
    method: text('method').notNull(),
    path: text('path').notNull(),
    requestHash: text('request_hash').notNull(),
    statusCode: integer('status_code').notNull(),
    responseBodyJson: jsonb('response_body_json').$type<unknown>().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    uniqueIndex('idempotency_keys_ws_key_method_path_uidx').on(table.workspaceId, table.idempotencyKey, table.method, table.path),
    index('idempotency_keys_workspace_idx').on(table.workspaceId),
    index('idempotency_keys_expires_idx').on(table.expiresAt),
  ],
);

export const webhookEndpoints = pgTable(
  'webhook_endpoints',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    url: text('url').notNull(),
    secretEnc: text('secret_enc').notNull(),
    secretPreview: text('secret_preview').default('').notNull(),
    events: text('events').array().default([]).notNull(),
    isActive: boolean('is_active').default(true).notNull(),
    description: text('description').default('').notNull(),
    lastTriggeredAt: timestamp('last_triggered_at', { withTimezone: true }),
    lastStatusCode: integer('last_status_code'),
    failureCount: integer('failure_count').default(0).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('webhook_endpoints_workspace_idx').on(table.workspaceId)],
);

export const webhookDeliveries = pgTable(
  'webhook_deliveries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    endpointId: uuid('endpoint_id')
      .notNull()
      .references(() => webhookEndpoints.id, { onDelete: 'cascade' }),
    eventType: text('event_type').notNull(),
    eventId: text('event_id').notNull(),
    payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().default({}).notNull(),
    signature: text('signature').notNull(),
    status: text('status').default('pending').notNull(), // pending | succeeded | failed
    statusCode: integer('status_code'),
    responseBody: text('response_body').default('').notNull(),
    errorMessage: text('error_message'),
    attempts: integer('attempts').default(0).notNull(),
    maxAttempts: integer('max_attempts').default(5).notNull(),
    nextRetryAt: timestamp('next_retry_at', { withTimezone: true }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    index('webhook_deliveries_workspace_idx').on(table.workspaceId),
    index('webhook_deliveries_endpoint_idx').on(table.endpointId),
    index('webhook_deliveries_status_idx').on(table.workspaceId, table.status),
    index('webhook_deliveries_ws_created_idx').on(table.workspaceId, table.createdAt),
  ],
);

export const migrationJobs = pgTable(
  'migration_jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    sourceType: text('source_type').default('sql_dump').notNull(), // sql_dump | mysql
    status: text('status').default('pending').notNull(), // pending | analyzing | running | completed | failed
    dryRun: boolean('dry_run').default(false).notNull(),
    sourceSummaryJson: jsonb('source_summary_json')
      .$type<{
        tablePrefix: string;
        fileName?: string | null;
        uploadsZipName?: string | null;
        tablesDetected: string[];
        totalSourceRows: number;
        alreadyMappedRows: number;
      }>()
      .default({ tablePrefix: 'tbl', tablesDetected: [], totalSourceRows: 0, alreadyMappedRows: 0 })
      .notNull(),
    tablesJson: jsonb('tables_json').$type<PerfexTableSummary[]>().default([]).notNull(),
    reconciliationJson: jsonb('reconciliation_json').$type<PerfexReconciliationReport | null>().default(null),
    warningsJson: jsonb('warnings_json').$type<string[]>().default([]).notNull(),
    errorMessage: text('error_message'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('migration_jobs_workspace_idx').on(table.workspaceId)],
);

export const migrationIdMaps = pgTable(
  'migration_id_maps',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    jobId: uuid('job_id').references(() => migrationJobs.id, { onDelete: 'set null' }),
    sourceSystem: text('source_system').default('perfex').notNull(),
    sourceTable: text('source_table').notNull(),
    sourceId: text('source_id').notNull(),
    targetTable: text('target_table').notNull(),
    targetId: text('target_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    uniqueIndex('migration_id_maps_ws_sys_tbl_src_uidx').on(table.workspaceId, table.sourceSystem, table.sourceTable, table.sourceId),
    index('migration_id_maps_workspace_idx').on(table.workspaceId),
    index('migration_id_maps_job_idx').on(table.jobId),
  ],
);

export const backupRuns = pgTable(
  'backup_runs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    trigger: text('trigger').default('manual').notNull(), // manual | scheduled
    status: text('status').default('running').notNull(), // running | completed | failed | deleting
    fileName: text('file_name').notNull(),
    storageKey: text('storage_key').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).default(0).notNull(),
    checksumSha256: text('checksum_sha256').default('').notNull(),
    includeFiles: boolean('include_files').default(true).notNull(),
    includeSecrets: boolean('include_secrets').default(true).notNull(),
    portableEncrypted: boolean('portable_encrypted').default(false).notNull(),
    tableCountsJson: jsonb('table_counts_json').$type<Record<string, number>>().default({}).notNull(),
    filesCount: integer('files_count').default(0).notNull(),
    errorMessage: text('error_message'),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('backup_runs_workspace_idx').on(table.workspaceId), index('backup_runs_created_idx').on(table.workspaceId, table.createdAt)],
);

export const conversationStates = pgTable(
  'conversation_states',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    threadId: text('thread_id').notNull(),
    revision: integer('revision').notNull(),
    stateJson: jsonb('state_json').$type<ConversationState>().notNull(),
  },
  table => [uniqueIndex('conversation_states_thread_idx').on(table.workspaceId, table.threadId)],
);

export const automationRules = pgTable(
  'automation_rules',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').default('').notNull(),
    trigger: text('trigger').notNull(),
    version: integer('version').default(1).notNull(),
    revision: integer('revision').default(0).notNull(),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    historyJson: jsonb('history_json').$type<PublishedWorkflow[]>().default([]).notNull(),
    timing: jsonb('timing').$type<WorkflowTiming>(),
    publisherId: uuid('publisher_id'),
    draftJson: jsonb('draft_json').$type<Workflow>(),
    conditionLogic: text('condition_logic').default('all').notNull(), // all | any
    conditionsJson: jsonb('conditions_json').$type<AutomationCondition[]>().default([]).notNull(),
    actionsJson: jsonb('actions_json').$type<AutomationAction[]>().default([]).notNull(),
    isActive: boolean('is_active').default(true).notNull(),
    runCount: integer('run_count').default(0).notNull(),
    lastRunAt: timestamp('last_run_at', { withTimezone: true }),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [index('automation_rules_workspace_idx').on(table.workspaceId), index('automation_rules_trigger_idx').on(table.workspaceId, table.trigger)],
);

export const automationRuns = pgTable(
  'automation_runs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    ruleId: uuid('rule_id')
      .notNull()
      .references(() => automationRules.id, { onDelete: 'cascade' }),
    ruleVersion: integer('rule_version'),
    ruleName: text('rule_name').notNull(),
    trigger: text('trigger').notNull(),
    status: text('status').default('succeeded').notNull(), // succeeded | failed | skipped
    actionsExecuted: integer('actions_executed').default(0).notNull(),
    payloadSummaryJson: jsonb('payload_summary_json').$type<Record<string, unknown>>().default({}).notNull(),
    errorMessage: text('error_message'),
    executedAt: timestamp('executed_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    index('automation_runs_workspace_idx').on(table.workspaceId),
    index('automation_runs_rule_idx').on(table.ruleId),
    index('automation_runs_ws_executed_idx').on(table.workspaceId, table.executedAt),
  ],
);

export type AutomationRuleRecord = typeof automationRules.$inferSelect;
export type AutomationRunRecord = typeof automationRuns.$inferSelect;
export type BackupRunRecord = typeof backupRuns.$inferSelect;
export type ApiKeyRecord = typeof apiKeys.$inferSelect;
export type IdempotencyKeyRecord = typeof idempotencyKeys.$inferSelect;
export type WebhookEndpointRecord = typeof webhookEndpoints.$inferSelect;
export type WebhookDeliveryRecord = typeof webhookDeliveries.$inferSelect;
export type MigrationJobRecord = typeof migrationJobs.$inferSelect;
export type MigrationIdMapRecord = typeof migrationIdMaps.$inferSelect;

// Keep dispatch state on the series so edits and claims can compare the same revision.
export const reminders = pgTable(
  'reminders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    authorId: uuid('author_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    data: jsonb('data').$type<import('@crm-studio/shared').ReminderInput>().notNull(),
    revision: integer('revision').notNull().default(1),
    subscriptionId: uuid('subscription_id'),
    onHold: boolean('on_hold').notNull().default(false),
    voided: boolean('voided').notNull().default(false),
    nextAlert: timestamp('next_alert', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  t => [uniqueIndex('reminder_subscription_idx').on(t.workspaceId, t.authorId, t.subscriptionId), index('reminders_due_idx').on(t.workspaceId, t.nextAlert)],
);

// Live credentials are deliberately excluded from portable backups, like sessions.
export const mcpGrants = pgTable(
  'mcp_grants',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    clientId: text('client_id').notNull(),
    name: text('name').notNull(),
    redirect: text('redirect').notNull(),
    challenge: text('challenge').notNull(),
    scopes: text('scopes').array().notNull(),
    exchangeHash: text('exchange_hash').unique().notNull(),
    accessHash: text('access_hash').unique(),
    accessUntil: timestamp('access_until', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  t => [index('mcp_grants_user_idx').on(t.workspaceId, t.userId)],
);

export const documentActivity = pgTable(
  'document_activity',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    documentId: uuid('document_id').notNull(),
    actorId: uuid('actor_id'),
    action: text('action').notNull(),
    changes: jsonb('changes').$type<import('@crm-studio/shared').DocumentChange[]>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  t => [index('document_activity_lookup').on(t.workspaceId, t.kind, t.documentId, t.createdAt)],
);

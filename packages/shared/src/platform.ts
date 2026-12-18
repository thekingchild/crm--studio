import { SUBSCRIPTION_EVENTS } from './subscription-events.js';
import { z } from 'zod';
import { PERMISSIONS, type Permission } from './constants.js';

// ============================================================
// Phase 7.2 — Scoped API Keys, Idempotency & Outgoing Webhooks
// ============================================================

export const EMAIL_TICKET_CREATED_EVENT_PREFIX = 'evt_email_ticket_created_';
export const REALTIME_REDIS_CHANNEL_PREFIX = 'crm:realtime:';

export const REMINDER_EVENTS = ['reminder.created', 'reminder.updated', 'reminder.voided', 'reminder.restored', 'reminder.deleted', 'reminder.due'] as const;
export const WEBHOOK_EVENT_TYPES = [
  ...REMINDER_EVENTS,
  'customer.created',
  'customer.updated',
  'customer.deleted',
  'contact.created',
  'contact.updated',
  'client_registration.submitted',
  'client_registration.approved',
  'client_registration.rejected',
  'lead.created',
  'lead.updated',
  'lead.converted',
  ...SUBSCRIPTION_EVENTS,
  'invoice.created',
  'invoice.updated',
  'invoice.sent',
  'invoice.paid',
  'invoice.partially_paid',
  'invoice.overdue',
  'invoice.voided',
  'estimate.created',
  'estimate.updated',
  'estimate.sent',
  'estimate.accepted',
  'estimate.declined',
  'estimate.converted',
  'credit_note.created',
  'credit_note.applied',
  'payment.created',
  'payment.succeeded',
  'payment.offline_submitted',
  'payment.rejected',
  'payment.refunded',
  'proposal.created',
  'proposal.sent',
  'proposal.accepted',
  'proposal.declined',
  'contract.created',
  'contract.sent',
  'contract.signed',
  'project.created',
  'task.created',
  'task.completed',
  'ticket.created',
  'ticket.replied',
  'backup.completed',
  'migration.completed',
] as const;

export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];

export const WEBHOOK_EVENT_GROUPS: Array<{ group: string; events: WebhookEventType[] }> = [
  {
    group: 'Customers & Contacts',
    events: [
      'customer.created',
      'customer.updated',
      'customer.deleted',
      'contact.created',
      'contact.updated',
      'client_registration.submitted',
      'client_registration.approved',
      'client_registration.rejected',
    ],
  },
  {
    group: 'Leads Pipeline',
    events: ['lead.created', 'lead.updated', 'lead.converted'],
  },
  { group: 'Reminders', events: [...REMINDER_EVENTS] },
  {
    group: 'Subscriptions',
    events: [...SUBSCRIPTION_EVENTS],
  },
  {
    group: 'Invoices',
    events: ['invoice.created', 'invoice.updated', 'invoice.sent', 'invoice.paid', 'invoice.partially_paid', 'invoice.overdue', 'invoice.voided'],
  },
  {
    group: 'Estimates',
    events: ['estimate.created', 'estimate.updated', 'estimate.sent', 'estimate.accepted', 'estimate.declined', 'estimate.converted'],
  },
  {
    group: 'Credit Notes',
    events: ['credit_note.created', 'credit_note.applied'],
  },
  {
    group: 'Payments & Receipts',
    events: ['payment.created', 'payment.succeeded', 'payment.offline_submitted', 'payment.rejected', 'payment.refunded'],
  },
  {
    group: 'Proposals & Contracts',
    events: ['proposal.created', 'proposal.sent', 'proposal.accepted', 'proposal.declined', 'contract.created', 'contract.sent', 'contract.signed'],
  },
  {
    group: 'Projects, Tasks & Helpdesk',
    events: ['project.created', 'task.created', 'task.completed', 'ticket.created', 'ticket.replied'],
  },
  {
    group: 'System & Backups',
    events: ['backup.completed', 'migration.completed'],
  },
];

// ============================================================
// Full Backup, Migration & Retention Scheduler
// ============================================================

export const BACKUP_FREQUENCIES = ['hourly', 'daily', 'weekly', 'monthly'] as const;
export type BackupFrequency = (typeof BACKUP_FREQUENCIES)[number];

export const BACKUP_DESTINATIONS = ['default', 'local', 's3'] as const;
export type BackupDestination = (typeof BACKUP_DESTINATIONS)[number];
export const MAX_PORTABLE_BACKUP_FILE_MIB = 64;

export const updateBackupSettingsSchema = z.object({
  destination: z.enum(BACKUP_DESTINATIONS).optional(),
  enabled: z.boolean(),
  frequency: z.enum(BACKUP_FREQUENCIES).default('daily'),
  hourUtc: z.coerce.number().int().min(0).max(23).default(2),
  dayOfWeek: z.coerce.number().int().min(0).max(6).default(0), // 0 = Sunday
  dayOfMonth: z.coerce.number().int().min(1).max(28).default(1),
  includeFiles: z.boolean().default(true),
  includeSecrets: z.boolean().default(true),
  retentionCount: z.coerce.number().int().min(1).max(365).default(14),
  retentionDays: z.coerce.number().int().min(1).max(3650).default(30),
  migrationPassphrase: z.string().max(256).optional(),
});

export interface BackupSettingsDto {
  destination?: BackupDestination;
  s3Available?: boolean;
  lastVerifiedAt?: string | null;
  previousFailure?: { at: string; message: string } | null;
  enabled: boolean;
  frequency: BackupFrequency;
  hourUtc: number;
  dayOfWeek: number;
  dayOfMonth: number;
  includeFiles: boolean;
  includeSecrets: boolean;
  retentionCount: number;
  retentionDays: number;
  hasMigrationPassphrase: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastStatus: 'succeeded' | 'failed' | null;
  lastError: string | null;
}

export interface BackupRunDto {
  id: string;
  workspaceId: string;
  trigger: 'manual' | 'scheduled';
  status: 'running' | 'completed' | 'failed' | 'deleting';
  fileName: string;
  storageKey: string;
  sizeBytes: number;
  checksumSha256: string;
  includeFiles: boolean;
  includeSecrets: boolean;
  portableEncrypted: boolean;
  tableCounts: Record<string, number>;
  filesCount: number;
  errorMessage: string | null;
  createdById: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface BackupArchiveManifest {
  format: 'crm-studio-backup/v1';
  checksumVersion?: 2;
  appVersion: string;
  createdAt: string;
  sourceWorkspaceId: string;
  sourceWorkspaceName: string;
  sourceWorkspaceSlug: string;
  includeFiles: boolean;
  includeSecrets: boolean;
  secretsMode: 'passphrase_aes256gcm' | 'raw_encrypted' | 'excluded';
  tableCounts: Record<string, number>;
  totalRows: number;
  filesCount: number;
  checksumSha256: string;
}

export interface BackupValidationResultDto {
  valid: boolean;
  manifest: BackupArchiveManifest;
  checksumMatched: boolean;
  requiresPassphrase: boolean;
  passphraseValid: boolean | null;
  warnings: string[];
}

export interface BackupRestoreResultDto {
  restored: boolean;
  workspaceId: string;
  workspaceName: string;
  tableCounts: Record<string, number>;
  totalRowsRestored: number;
  filesRestored: number;
  secretsReencrypted: number;
  warnings: string[];
}

export const updateApiKeyScopesSchema = z.strictObject({
  scopes: z.array(z.enum(PERMISSIONS)).min(1, 'Select at least one permission scope'),
});

export interface ApiKeyDto {
  id: string;
  workspaceId: string;
  name: string;
  keyPrefix: string;
  scopes: Permission[];
  rateLimitPerMin: number;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdById: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateApiKeyResponseDto {
  apiKey: ApiKeyDto;
  /** Shown once upon creation; never persisted in plaintext */
  plainTextKey: string;
}

export interface WebhookEndpointDto {
  id: string;
  workspaceId: string;
  name: string;
  url: string;
  secretPreview: string;
  events: WebhookEventType[];
  isActive: boolean;
  description: string;
  lastTriggeredAt: string | null;
  lastStatusCode: number | null;
  failureCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateWebhookEndpointResponseDto {
  endpoint: WebhookEndpointDto;
  /** Returned once so caller can configure HMAC-SHA256 verification */
  signingSecret: string;
}

export type WebhookDeliveryStatus = 'pending' | 'succeeded' | 'failed';

export interface WebhookDeliveryDto {
  id: string;
  workspaceId: string;
  endpointId: string;
  endpointName?: string;
  endpointUrl?: string;
  eventType: string;
  eventId: string;
  status: WebhookDeliveryStatus;
  statusCode: number | null;
  responseBody: string;
  errorMessage: string | null;
  attempts: number;
  maxAttempts: number;
  signature: string;
  payloadJson: Record<string, unknown>;
  nextRetryAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
}

export interface AuditLogDto {
  id: string;
  workspaceId: string;
  actorId: string | null;
  actorType: 'user' | 'client' | 'api_key' | 'mcp_agent' | 'system';
  verb: string;
  entityType: string;
  entityId: string | null;
  projectId: string | null;
  metadataJson: Record<string, unknown>;
  createdAt: string;
}

// ============================================================
// Phase 7.1 — PerfexCRM Migration Engine
// ============================================================

export type PerfexSourceType = 'sql_dump' | 'mysql';
export type MigrationJobStatus = 'pending' | 'analyzing' | 'running' | 'completed' | 'failed';

export interface PerfexMysqlConnectionInput {
  host: string;
  port?: number;
  user: string;
  password: string;
  database: string;
  tablePrefix?: string;
  ssl?: boolean;
}

export interface PerfexTableSummary {
  sourceTable: string;
  detectedRows: number;
  importedRows: number;
  skippedRows: number;
}

export interface PerfexCurrencyReconciliation {
  currency: string;
  sourceInvoicedMinor: number;
  importedInvoicedMinor: number;
  sourcePaidMinor: number;
  importedPaidMinor: number;
  sourceCreditNotesMinor: number;
  importedCreditNotesMinor: number;
  sourceCreditsAppliedMinor: number;
  importedCreditsAppliedMinor: number;
  sourceBalanceDueMinor: number;
  importedBalanceDueMinor: number;
  sourceExpensesMinor: number;
  importedExpensesMinor: number;
  discrepancyMinor: number;
  parityPassed: boolean;
}

export interface PerfexInvoiceParityCheck {
  legacyInvoiceId: number;
  invoiceNumber: string;
  currency: string;
  sourceTotalMinor: number;
  importedTotalMinor: number;
  sourceBalanceMinor: number;
  importedBalanceMinor: number;
  deltaMinor: number;
}

export interface PerfexReconciliationReport {
  generatedAt: string;
  parityPassed: boolean;
  totalDiscrepancyMinor: number;
  sourceTotals: {
    invoicesCount: number;
    invoicedMinor: number;
    paidMinor: number;
    creditNotesMinor: number;
    creditsAppliedMinor: number;
    balanceDueMinor: number;
    expensesMinor: number;
  };
  importedTotals: {
    invoicesCount: number;
    invoicedMinor: number;
    paidMinor: number;
    creditNotesMinor: number;
    creditsAppliedMinor: number;
    balanceDueMinor: number;
    expensesMinor: number;
  };
  byCurrency: PerfexCurrencyReconciliation[];
  mismatches: PerfexInvoiceParityCheck[];
  countersFastForwarded: Record<string, number>;
}

export interface MigrationJobDto {
  id: string;
  workspaceId: string;
  sourceType: PerfexSourceType;
  status: MigrationJobStatus;
  dryRun: boolean;
  sourceSummary: {
    tablePrefix: string;
    fileName?: string | null;
    uploadsZipName?: string | null;
    tablesDetected: string[];
    totalSourceRows: number;
    alreadyMappedRows: number;
  };
  tables: PerfexTableSummary[];
  reconciliation: PerfexReconciliationReport | null;
  warnings: string[];
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdById: string | null;
  createdAt: string;
  updatedAt: string;
}

// ============================================================================
// Workspace Custom CSS & Custom JS Injection Settings
// ============================================================================

export interface WorkspaceCustomCodeDto {
  enabled: boolean;
  workspaceCss: string;
  workspaceJs: string;
  workspaceJsEnabled: boolean;
  portalCss: string;
  portalJs: string;
  portalJsEnabled: boolean;
  publicCss: string;
  publicJs: string;
  publicJsEnabled: boolean;
  updatedAt?: string;
}

export const DEFAULT_WORKSPACE_CUSTOM_CODE: WorkspaceCustomCodeDto = {
  enabled: false,
  workspaceCss: '',
  workspaceJs: '',
  workspaceJsEnabled: false,
  portalCss: '',
  portalJs: '',
  portalJsEnabled: false,
  publicCss: '',
  publicJs: '',
  publicJsEnabled: false,
};

export const updateWorkspaceCustomCodeSchema = z.object({
  enabled: z.boolean().optional(),
  workspaceCss: z.string().max(100_000).optional(),
  workspaceJs: z.string().max(100_000).optional(),
  workspaceJsEnabled: z.boolean().optional(),
  portalCss: z.string().max(100_000).optional(),
  portalJs: z.string().max(100_000).optional(),
  portalJsEnabled: z.boolean().optional(),
  publicCss: z.string().max(100_000).optional(),
  publicJs: z.string().max(100_000).optional(),
  publicJsEnabled: z.boolean().optional(),
});

export function normalizeWorkspaceCustomCode(raw?: Record<string, unknown> | null): WorkspaceCustomCodeDto {
  const s = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: Boolean(s.enabled),
    workspaceCss: typeof s.workspaceCss === 'string' ? s.workspaceCss : '',
    workspaceJs: typeof s.workspaceJs === 'string' ? s.workspaceJs : '',
    workspaceJsEnabled: Boolean(s.workspaceJsEnabled),
    portalCss: typeof s.portalCss === 'string' ? s.portalCss : '',
    portalJs: typeof s.portalJs === 'string' ? s.portalJs : '',
    portalJsEnabled: Boolean(s.portalJsEnabled),
    publicCss: typeof s.publicCss === 'string' ? s.publicCss : '',
    publicJs: typeof s.publicJs === 'string' ? s.publicJs : '',
    publicJsEnabled: Boolean(s.publicJsEnabled),
    updatedAt: typeof s.updatedAt === 'string' ? s.updatedAt : undefined,
  };
}

// ============================================================================
// Log Retention, Archiving & Storage Management
// ============================================================================

export const LOG_RETENTION_CATEGORIES = [
  'activity_logs',
  'notification_delivery_logs',
  'webhook_deliveries',
  'automation_runs',
  'billing_reminders',
  'notifications',
  'expired_tokens',
] as const;
export type LogRetentionCategory = (typeof LOG_RETENTION_CATEGORIES)[number];

export interface LogRetentionPolicyDto {
  autoPruneEnabled: boolean;
  activityLogsRetentionDays: number;
  activityLogsMaxRows: number;
  notificationLogsRetentionDays: number;
  notificationLogsMaxRows: number;
  stripNotificationPayloadsAfterDays: number;
  webhookDeliveriesRetentionDays: number;
  webhookDeliveriesMaxRows: number;
  automationRunsRetentionDays: number;
  automationRunsMaxRows: number;
  billingRemindersRetentionDays: number;
  readInAppNotificationsRetentionDays: number;
  pruneExpiredSessionsAndTokens: boolean;
  lastRunAt: string | null;
  lastRunDeletedTotal: number;
  updatedAt?: string;
}

export const DEFAULT_LOG_RETENTION_POLICY: LogRetentionPolicyDto = {
  autoPruneEnabled: true,
  activityLogsRetentionDays: 180,
  activityLogsMaxRows: 100_000,
  notificationLogsRetentionDays: 90,
  notificationLogsMaxRows: 50_000,
  stripNotificationPayloadsAfterDays: 14,
  webhookDeliveriesRetentionDays: 60,
  webhookDeliveriesMaxRows: 50_000,
  automationRunsRetentionDays: 90,
  automationRunsMaxRows: 25_000,
  billingRemindersRetentionDays: 365,
  readInAppNotificationsRetentionDays: 60,
  pruneExpiredSessionsAndTokens: true,
  lastRunAt: null,
  lastRunDeletedTotal: 0,
};

export const updateLogRetentionPolicySchema = z.object({
  autoPruneEnabled: z.boolean().optional(),
  activityLogsRetentionDays: z.coerce.number().int().min(7).max(3650).optional(),
  activityLogsMaxRows: z.coerce.number().int().min(500).max(2_000_000).optional(),
  notificationLogsRetentionDays: z.coerce.number().int().min(7).max(3650).optional(),
  notificationLogsMaxRows: z.coerce.number().int().min(500).max(2_000_000).optional(),
  stripNotificationPayloadsAfterDays: z.coerce.number().int().min(1).max(365).optional(),
  webhookDeliveriesRetentionDays: z.coerce.number().int().min(7).max(3650).optional(),
  webhookDeliveriesMaxRows: z.coerce.number().int().min(500).max(2_000_000).optional(),
  automationRunsRetentionDays: z.coerce.number().int().min(7).max(3650).optional(),
  automationRunsMaxRows: z.coerce.number().int().min(500).max(1_000_000).optional(),
  billingRemindersRetentionDays: z.coerce.number().int().min(30).max(3650).optional(),
  readInAppNotificationsRetentionDays: z.coerce.number().int().min(7).max(730).optional(),
  pruneExpiredSessionsAndTokens: z.boolean().optional(),
});

export const runLogPruneSchema = z.object({
  dryRun: z.boolean().optional().default(false),
  categories: z.array(z.enum(LOG_RETENTION_CATEGORIES)).optional(),
});

export function normalizeLogRetentionPolicy(raw?: Record<string, unknown> | null): LogRetentionPolicyDto {
  const s = raw && typeof raw === 'object' ? raw : {};
  const clampInt = (v: unknown, min: number, max: number, fallback: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
  };
  return {
    autoPruneEnabled: typeof s.autoPruneEnabled === 'boolean' ? s.autoPruneEnabled : DEFAULT_LOG_RETENTION_POLICY.autoPruneEnabled,
    activityLogsRetentionDays: clampInt(s.activityLogsRetentionDays, 7, 3650, DEFAULT_LOG_RETENTION_POLICY.activityLogsRetentionDays),
    activityLogsMaxRows: clampInt(s.activityLogsMaxRows, 500, 2_000_000, DEFAULT_LOG_RETENTION_POLICY.activityLogsMaxRows),
    notificationLogsRetentionDays: clampInt(s.notificationLogsRetentionDays, 7, 3650, DEFAULT_LOG_RETENTION_POLICY.notificationLogsRetentionDays),
    notificationLogsMaxRows: clampInt(s.notificationLogsMaxRows, 500, 2_000_000, DEFAULT_LOG_RETENTION_POLICY.notificationLogsMaxRows),
    stripNotificationPayloadsAfterDays: clampInt(s.stripNotificationPayloadsAfterDays, 1, 365, DEFAULT_LOG_RETENTION_POLICY.stripNotificationPayloadsAfterDays),
    webhookDeliveriesRetentionDays: clampInt(s.webhookDeliveriesRetentionDays, 7, 3650, DEFAULT_LOG_RETENTION_POLICY.webhookDeliveriesRetentionDays),
    webhookDeliveriesMaxRows: clampInt(s.webhookDeliveriesMaxRows, 500, 2_000_000, DEFAULT_LOG_RETENTION_POLICY.webhookDeliveriesMaxRows),
    automationRunsRetentionDays: clampInt(s.automationRunsRetentionDays, 7, 3650, DEFAULT_LOG_RETENTION_POLICY.automationRunsRetentionDays),
    automationRunsMaxRows: clampInt(s.automationRunsMaxRows, 500, 1_000_000, DEFAULT_LOG_RETENTION_POLICY.automationRunsMaxRows),
    billingRemindersRetentionDays: clampInt(s.billingRemindersRetentionDays, 30, 3650, DEFAULT_LOG_RETENTION_POLICY.billingRemindersRetentionDays),
    readInAppNotificationsRetentionDays: clampInt(
      s.readInAppNotificationsRetentionDays,
      7,
      730,
      DEFAULT_LOG_RETENTION_POLICY.readInAppNotificationsRetentionDays,
    ),
    pruneExpiredSessionsAndTokens:
      typeof s.pruneExpiredSessionsAndTokens === 'boolean' ? s.pruneExpiredSessionsAndTokens : DEFAULT_LOG_RETENTION_POLICY.pruneExpiredSessionsAndTokens,
    lastRunAt: typeof s.lastRunAt === 'string' ? s.lastRunAt : null,
    lastRunDeletedTotal: typeof s.lastRunDeletedTotal === 'number' && Number.isFinite(s.lastRunDeletedTotal) ? s.lastRunDeletedTotal : 0,
    updatedAt: typeof s.updatedAt === 'string' ? s.updatedAt : undefined,
  };
}

export interface LogCategoryStatsDto {
  category: LogRetentionCategory;
  label: string;
  description: string;
  rowCount: number;
  eligibleForPruneCount: number;
  oldestAt: string | null;
  newestAt: string | null;
  estimatedSizeBytes: number;
  retentionDays: number | null;
  maxRows: number | null;
}

export interface LogOverviewDto {
  policy: LogRetentionPolicyDto;
  categories: LogCategoryStatsDto[];
  totalRows: number;
  totalEligibleForPrune: number;
  totalEstimatedSizeBytes: number;
}

export interface LogCleanupResultDto {
  dryRun: boolean;
  executedAt: string;
  deletedByCategory: Record<LogRetentionCategory, number>;
  strippedNotificationPayloads: number;
  totalDeleted: number;
}

export const WORKER_HEARTBEAT_KEY = 'crm-studio:worker:heartbeat';
export const WORKER_HEARTBEAT_INTERVAL_MS = 30_000;
export type HealthStatus = 'healthy' | 'degraded' | 'unknown' | 'unconfigured' | 'stale';
export type HealthService = 'postgres' | 'redis' | 'gotenberg' | 'storage' | 'worker' | 'email';
export interface SystemHealthDto {
  checkedAt: string;
  services: Record<HealthService, { status: HealthStatus; observedAt: string | null }>;
}

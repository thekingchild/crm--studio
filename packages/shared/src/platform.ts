import type { Permission } from './constants.js';

// ============================================================
// Phase 7.2 — Scoped API Keys, Idempotency & Outgoing Webhooks
// ============================================================

export const WEBHOOK_EVENT_TYPES = [
  'customer.created',
  'customer.updated',
  'lead.created',
  'lead.converted',
  'invoice.created',
  'invoice.sent',
  'invoice.paid',
  'invoice.overdue',
  'estimate.created',
  'estimate.accepted',
  'estimate.declined',
  'proposal.accepted',
  'contract.signed',
  'payment.succeeded',
  'payment.refunded',
  'credit_note.applied',
  'project.created',
  'task.created',
  'task.completed',
  'ticket.created',
  'ticket.replied',
  'migration.completed',
] as const;

export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];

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

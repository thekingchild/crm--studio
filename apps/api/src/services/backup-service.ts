import type { PeriodWrite } from './period-close.js';
import type { StatementRecord } from './accounting-store.js';
import { restoreOutbox } from './brokerage-outbox.js';
import { openBatch, verifyBatch } from './brokerage-statement-data.js';
import type { ClientBatch, MemoryBrokerageStore } from './brokerage-store.js';
import { brokerageDraftSchema, brokerageStates } from '@crm-studio/shared';
import { readCorrection } from './brokerage-correction-data.js';
import { readTransfer, allocationEvidence } from './brokerage-transfer-data.js';
import { readCollection } from './brokerage-collection-data.js';
import { bankEvidence } from './brokerage-posting.js';
import { restoreBooks, restoreRecords, restoreCollections, restoreCommissions, restoreTransfers, restoreCorrections } from './brokerage-archive.js';
import { readSnapshot } from './brokerage.js';
import { brandImageType, uploadedBrandImage } from './site-branding.js';
import { z } from 'zod';
import { readPrivacy, erasedIds, redactSubject, restorePrivacy } from './privacy-redaction.js';
import { createHash, randomUUID } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  activityLogs,
  accountingAccounts,
  brokerageRevisions,
  brokerageRecords,
  brokerageBooks,
  brokerageEvents,
  brokerageDeliveries,
  brokerageCollections,
  brokerageCommissions,
  brokerageTransfers,
  brokerageCorrections,
  brokerageStatements,
  brokerageOutbox,
  accountingPeriodDecisions,
  accountingBudgets,
  accountingAssetEvents,
  taxPolicies,
  taxReviewVersions,
  bankStatements,
  gatewaySettlements,
  accountingEvents,
  accountingJournals,
  accountingSettings,
  and,
  conversationStates,
  mailboxCursors,
  scheduledReplies,
  workflowReviewPolicies,
  mailReceipts,
  mailFiles,
  workflowExecutions,
  automationRules,
  automationRuns,
  backupRuns,
  billingReminders,
  campaignRecipients,
  campaignSenderProfiles,
  campaignLists,
  campaignTemplates,
  campaignUnsubscribes,
  cannedReplies,
  catalogItems,
  clientRegistrations,
  contacts,
  contractRenewalAlerts,
  contracts,
  contractTemplates,
  creditAllocations,
  creditNotes,
  creditRefunds,
  customerGroups,
  customers,
  customerVaultItems,
  customFieldDefinitions,
  desc,
  documentComments,
  documentLineItems,
  documentNumberingConfigs,
  emailPipingConfigs,
  emailProviderConfigs,
  emailCampaigns,
  eq,
  estimates,
  financeApprovalPolicies,
  financeApprovalRequests,
  purchaseOrders,
  suppliers,
  expenseApprovalPolicies,
  expenseCategories,
  expenses,
  files,
  mediaFiles,
  mediaLimits,
  inArray,
  sql,
  invoices,
  kbArticles,
  kbArticleVotes,
  kbCategories,
  leadPipelines,
  leads,
  salesActivities,
  salesEntries,
  leadSources,
  leadStages,
  migrationIdMaps,
  migrationJobs,
  notificationDeliveryLogs,
  notifications,
  notificationTemplates,
  offlinePaymentMethods,
  paymentGatewayConfigs,
  payments,
  paymentWebhookEvents,
  portalTicketReplies,
  portalTickets,
  projectDiscussions,
  projectMembers,
  projectMilestones,
  projectReviewVersions,
  projects,
  proposals,
  proposalTemplates,
  recurringInvoices,
  subscriptionPrices,
  subscriptionChanges,
  roles,
  savedViews,
  documentActivity,
  reminders,
  reportSchedules,
  slaContracts,
  slaPolicies,
  subtasks,
  taskComments,
  taskDependencies,
  tasks,
  taxRates,
  teamMembers,
  teams,
  ticketDepartments,
  timeEntries,
  users,
  editorDrafts,
  webhookDeliveries,
  webhookEndpoints,
  webToLeadForms,
  whatsappConfigs,
  workspaceCurrencies,
  workspaces,
  type DbClient,
} from '@crm-studio/db';
import type {
  BackupArchiveManifest,
  BackupDestination,
  BackupFrequency,
  BackupRestoreResultDto,
  BackupRunDto,
  BackupSettingsDto,
  BackupValidationResultDto,
} from '@crm-studio/shared';
import { APP_VERSION, MAX_PORTABLE_BACKUP_FILE_MIB, perfexImportLockKey } from '@crm-studio/shared';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import type { AuthService } from './auth-service.js';
import { WORKSPACE_INITIALIZATION_LOCK, type AuthStore } from './auth-store.js';
import { BackupS3, restoreBackupS3, stripBackupS3, type BackupStorage } from './backup-s3.js';
import type { StorageService } from './storage-service.js';
import type { WebhookDispatcher } from './webhook-dispatcher.js';

export interface BackupArchiveFileEntry {
  storageKey: string;
  mimeType: string;
  sizeBytes: number;
  contentBase64: string;
}

export interface BackupArchivePayload {
  manifest: BackupArchiveManifest;
  tables: Record<string, Array<Record<string, unknown>>>;
  files: BackupArchiveFileEntry[];
}

interface StoredBackupSettings {
  destination?: BackupDestination;
  leaseId?: string;
  leaseUntil?: string;
  enabled: boolean;
  frequency: BackupFrequency;
  hourUtc: number;
  dayOfWeek: number;
  dayOfMonth: number;
  includeFiles: boolean;
  includeSecrets: boolean;
  retentionCount: number;
  retentionDays: number;
  migrationPassphraseEnc?: string | null;
  lastRunAt?: string | null;
  lastVerifiedAt?: string | null;
  previousFailure?: { at: string; message: string } | null;
  nextRunAt?: string | null;
  lastStatus?: 'succeeded' | 'failed' | null;
  lastError?: string | null;
}

const DEFAULT_BACKUP_SETTINGS: StoredBackupSettings = {
  enabled: false,
  frequency: 'daily',
  hourUtc: 2,
  dayOfWeek: 0,
  dayOfMonth: 1,
  includeFiles: true,
  includeSecrets: true,
  retentionCount: 14,
  retentionDays: 30,
  migrationPassphraseEnc: null,
  lastRunAt: null,
  nextRunAt: null,
  lastStatus: null,
  lastError: null,
};

const PORTABLE_PREFIX = 'portable::';
const MAX_TOTAL_FILES_BYTES = 100 * 1024 * 1024;
const MAX_SINGLE_FILE_BYTES = MAX_PORTABLE_BACKUP_FILE_MIB * 1024 * 1024;

// Encrypted fields mapped by table name
const ENCRYPTED_COLUMNS: Record<string, string[]> = {
  brokerage_revisions: ['snapshotEnc'],
  brokerage_records: ['snapshotEnc'],
  brokerage_collections: ['snapshotEnc'],
  brokerage_commissions: ['snapshotEnc'],
  brokerage_transfers: ['snapshotEnc'],
  brokerage_corrections: ['snapshotEnc'],
  brokerage_statements: ['snapshotEnc'],
  brokerage_outbox: ['snapshotEnc'],
  users: ['totpSecretEnc'],
  customer_vault_items: ['secretEnc'],
  payment_gateway_configs: ['secretKeyEnc', 'webhookSecretEnc', 'encryptionKeyEnc'],
  email_provider_configs: ['smtpPassEnc', 'apiKeyEnc', 'sesSecretAccessKeyEnc'],
  whatsapp_configs: ['accessTokenEnc', 'webhookVerifyTokenEnc', 'appSecretEnc'],
  email_piping_configs: ['webhookSecretEnc', 'imapPasswordEnc'],
  ticket_departments: ['imapPasswordEnc'],
  webhook_endpoints: ['secretEnc'],
  campaign_sender_profiles: ['smtpPassEnc', 'apiKeyEnc', 'sesSecretAccessKeyEnc'],
};

interface TableDescriptor {
  name: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  table: any;
  scope: 'workspace_self' | 'workspace_id' | 'team_id' | 'project_id' | 'task_id';
}

// Ordered in strict topological dependency order (parents before children)
const BACKUP_TABLES: TableDescriptor[] = [
  { name: 'workspaces', table: workspaces, scope: 'workspace_self' },
  { name: 'roles', table: roles, scope: 'workspace_id' },
  { name: 'users', table: users, scope: 'workspace_id' },
  { name: 'editor_drafts', table: editorDrafts, scope: 'workspace_id' },
  { name: 'teams', table: teams, scope: 'workspace_id' },
  { name: 'team_members', table: teamMembers, scope: 'team_id' },
  { name: 'customer_groups', table: customerGroups, scope: 'workspace_id' },
  { name: 'customers', table: customers, scope: 'workspace_id' },
  { name: 'contacts', table: contacts, scope: 'workspace_id' },
  { name: 'client_registrations', table: clientRegistrations, scope: 'workspace_id' },
  { name: 'customer_vault_items', table: customerVaultItems, scope: 'workspace_id' },
  { name: 'custom_field_definitions', table: customFieldDefinitions, scope: 'workspace_id' },
  { name: 'lead_pipelines', table: leadPipelines, scope: 'workspace_id' },
  { name: 'lead_stages', table: leadStages, scope: 'workspace_id' },
  { name: 'lead_sources', table: leadSources, scope: 'workspace_id' },
  { name: 'projects', table: projects, scope: 'workspace_id' },
  { name: 'project_members', table: projectMembers, scope: 'project_id' },
  { name: 'project_milestones', table: projectMilestones, scope: 'workspace_id' },
  { name: 'project_review_versions', table: projectReviewVersions, scope: 'workspace_id' },
  { name: 'tasks', table: tasks, scope: 'workspace_id' },
  { name: 'subtasks', table: subtasks, scope: 'workspace_id' },
  { name: 'task_comments', table: taskComments, scope: 'workspace_id' },
  { name: 'task_dependencies', table: taskDependencies, scope: 'task_id' },
  { name: 'saved_views', table: savedViews, scope: 'workspace_id' },
  { name: 'document_activity', table: documentActivity, scope: 'workspace_id' },
  { name: 'reminders', table: reminders, scope: 'workspace_id' },
  { name: 'report_schedules', table: reportSchedules, scope: 'workspace_id' },
  { name: 'media_limits', table: mediaLimits, scope: 'workspace_id' },
  { name: 'media_files', table: mediaFiles, scope: 'workspace_id' },
  { name: 'files', table: files, scope: 'workspace_id' },
  { name: 'leads', table: leads, scope: 'workspace_id' },
  { name: 'sales_activities', table: salesActivities, scope: 'workspace_id' },
  { name: 'sales_entries', table: salesEntries, scope: 'workspace_id' },
  { name: 'web_to_lead_forms', table: webToLeadForms, scope: 'workspace_id' },
  { name: 'finance_approval_policies', table: financeApprovalPolicies, scope: 'workspace_id' },
  { name: 'finance_approval_requests', table: financeApprovalRequests, scope: 'workspace_id' },
  { name: 'expense_approval_policies', table: expenseApprovalPolicies, scope: 'workspace_id' },
  { name: 'expense_categories', table: expenseCategories, scope: 'workspace_id' },
  { name: 'accounting_settings', table: accountingSettings, scope: 'workspace_id' },
  { name: 'brokerage_revisions', table: brokerageRevisions, scope: 'workspace_id' },
  { name: 'brokerage_records', table: brokerageRecords, scope: 'workspace_id' },
  { name: 'accounting_period_decisions', table: accountingPeriodDecisions, scope: 'workspace_id' },
  { name: 'accounting_asset_events', table: accountingAssetEvents, scope: 'workspace_id' },
  { name: 'accounting_budgets', table: accountingBudgets, scope: 'workspace_id' },
  { name: 'accounting_accounts', table: accountingAccounts, scope: 'workspace_id' },
  { name: 'bank_statements', table: bankStatements, scope: 'workspace_id' },
  { name: 'gateway_settlements', table: gatewaySettlements, scope: 'workspace_id' },
  { name: 'accounting_journals', table: accountingJournals, scope: 'workspace_id' },
  { name: 'brokerage_books', table: brokerageBooks, scope: 'workspace_id' },
  { name: 'brokerage_events', table: brokerageEvents, scope: 'workspace_id' },
  { name: 'brokerage_deliveries', table: brokerageDeliveries, scope: 'workspace_id' },
  { name: 'brokerage_collections', table: brokerageCollections, scope: 'workspace_id' },
  { name: 'brokerage_commissions', table: brokerageCommissions, scope: 'workspace_id' },
  { name: 'brokerage_transfers', table: brokerageTransfers, scope: 'workspace_id' },
  { name: 'brokerage_corrections', table: brokerageCorrections, scope: 'workspace_id' },
  { name: 'brokerage_outbox', table: brokerageOutbox, scope: 'workspace_id' },
  { name: 'brokerage_statements', table: brokerageStatements, scope: 'workspace_id' },
  { name: 'accounting_events', table: accountingEvents, scope: 'workspace_id' },
  { name: 'document_numbering_configs', table: documentNumberingConfigs, scope: 'workspace_id' },
  { name: 'tax_rates', table: taxRates, scope: 'workspace_id' },
  { name: 'tax_policies', table: taxPolicies, scope: 'workspace_id' },
  { name: 'tax_review_versions', table: taxReviewVersions, scope: 'workspace_id' },
  { name: 'workspace_currencies', table: workspaceCurrencies, scope: 'workspace_id' },
  { name: 'catalog_items', table: catalogItems, scope: 'workspace_id' },
  { name: 'estimates', table: estimates, scope: 'workspace_id' },
  { name: 'subscription_prices', table: subscriptionPrices, scope: 'workspace_id' },
  { name: 'recurring_invoices', table: recurringInvoices, scope: 'workspace_id' },
  { name: 'subscription_changes', table: subscriptionChanges, scope: 'workspace_id' },
  { name: 'invoices', table: invoices, scope: 'workspace_id' },
  { name: 'credit_notes', table: creditNotes, scope: 'workspace_id' },
  { name: 'credit_allocations', table: creditAllocations, scope: 'workspace_id' },
  { name: 'credit_refunds', table: creditRefunds, scope: 'workspace_id' },
  { name: 'document_comments', table: documentComments, scope: 'workspace_id' },
  { name: 'billing_reminders', table: billingReminders, scope: 'workspace_id' },
  { name: 'time_entries', table: timeEntries, scope: 'workspace_id' },
  { name: 'suppliers', table: suppliers, scope: 'workspace_id' },
  { name: 'purchase_orders', table: purchaseOrders, scope: 'workspace_id' },
  { name: 'expenses', table: expenses, scope: 'workspace_id' },
  { name: 'document_line_items', table: documentLineItems, scope: 'workspace_id' },
  { name: 'payment_gateway_configs', table: paymentGatewayConfigs, scope: 'workspace_id' },
  { name: 'offline_payment_methods', table: offlinePaymentMethods, scope: 'workspace_id' },
  { name: 'payments', table: payments, scope: 'workspace_id' },
  { name: 'payment_webhook_events', table: paymentWebhookEvents, scope: 'workspace_id' },
  { name: 'proposal_templates', table: proposalTemplates, scope: 'workspace_id' },
  { name: 'proposals', table: proposals, scope: 'workspace_id' },
  { name: 'contract_templates', table: contractTemplates, scope: 'workspace_id' },
  { name: 'contracts', table: contracts, scope: 'workspace_id' },
  { name: 'contract_renewal_alerts', table: contractRenewalAlerts, scope: 'workspace_id' },
  { name: 'project_discussions', table: projectDiscussions, scope: 'workspace_id' },
  { name: 'ticket_departments', table: ticketDepartments, scope: 'workspace_id' },
  { name: 'sla_policies', table: slaPolicies, scope: 'workspace_id' },
  { name: 'sla_contracts', table: slaContracts, scope: 'workspace_id' },
  { name: 'portal_tickets', table: portalTickets, scope: 'workspace_id' },
  { name: 'portal_ticket_replies', table: portalTicketReplies, scope: 'workspace_id' },
  { name: 'canned_replies', table: cannedReplies, scope: 'workspace_id' },
  { name: 'email_provider_configs', table: emailProviderConfigs, scope: 'workspace_id' },
  { name: 'whatsapp_configs', table: whatsappConfigs, scope: 'workspace_id' },
  { name: 'notification_templates', table: notificationTemplates, scope: 'workspace_id' },
  { name: 'notification_delivery_logs', table: notificationDeliveryLogs, scope: 'workspace_id' },
  { name: 'email_piping_configs', table: emailPipingConfigs, scope: 'workspace_id' },
  { name: 'kb_categories', table: kbCategories, scope: 'workspace_id' },
  { name: 'kb_articles', table: kbArticles, scope: 'workspace_id' },
  { name: 'kb_article_votes', table: kbArticleVotes, scope: 'workspace_id' },
  { name: 'notifications', table: notifications, scope: 'workspace_id' },
  // security_audit_events and security_audit_checkpoints stay on the installation. A portable restore must never replace its own evidence.
  { name: 'activity_logs', table: activityLogs, scope: 'workspace_id' },
  { name: 'webhook_endpoints', table: webhookEndpoints, scope: 'workspace_id' },
  { name: 'webhook_deliveries', table: webhookDeliveries, scope: 'workspace_id' },
  { name: 'conversation_states', table: conversationStates, scope: 'workspace_id' },
  { name: 'scheduled_replies', table: scheduledReplies, scope: 'workspace_id' },
  { name: 'workflow_review_policies', table: workflowReviewPolicies, scope: 'workspace_id' },
  { name: 'mailbox_cursors', table: mailboxCursors, scope: 'workspace_id' },
  { name: 'mail_receipts', table: mailReceipts, scope: 'workspace_id' },
  { name: 'mail_files', table: mailFiles, scope: 'workspace_id' },
  { name: 'workflow_executions', table: workflowExecutions, scope: 'workspace_id' },
  { name: 'automation_rules', table: automationRules, scope: 'workspace_id' },
  { name: 'automation_runs', table: automationRuns, scope: 'workspace_id' },
  { name: 'migration_jobs', table: migrationJobs, scope: 'workspace_id' },
  { name: 'migration_id_maps', table: migrationIdMaps, scope: 'workspace_id' },
  { name: 'campaign_sender_profiles', table: campaignSenderProfiles, scope: 'workspace_id' },
  { name: 'campaign_lists', table: campaignLists, scope: 'workspace_id' },
  { name: 'campaign_templates', table: campaignTemplates, scope: 'workspace_id' },
  { name: 'email_campaigns', table: emailCampaigns, scope: 'workspace_id' },
  { name: 'campaign_recipients', table: campaignRecipients, scope: 'workspace_id' },
  { name: 'campaign_unsubscribes', table: campaignUnsubscribes, scope: 'workspace_id' },
];

export function computeNextBackupRunAt(
  settings: Pick<StoredBackupSettings, 'enabled' | 'frequency' | 'hourUtc' | 'dayOfWeek' | 'dayOfMonth'>,
  from = new Date(),
): string | null {
  if (!settings.enabled) return null;
  const next = new Date(from.getTime());
  next.setUTCMinutes(0, 0, 0);

  if (settings.frequency === 'hourly') {
    next.setUTCHours(next.getUTCHours() + 1);
    return next.toISOString();
  }

  if (settings.frequency === 'daily') {
    next.setUTCHours(settings.hourUtc);
    if (next.getTime() <= from.getTime()) {
      next.setUTCDate(next.getUTCDate() + 1);
    }
    return next.toISOString();
  }

  if (settings.frequency === 'weekly') {
    next.setUTCHours(settings.hourUtc);
    const currentDay = next.getUTCDay();
    let delta = (settings.dayOfWeek - currentDay + 7) % 7;
    if (delta === 0 && next.getTime() <= from.getTime()) delta = 7;
    next.setUTCDate(next.getUTCDate() + delta);
    return next.toISOString();
  }

  // monthly
  next.setUTCDate(Math.min(28, Math.max(1, settings.dayOfMonth)));
  next.setUTCHours(settings.hourUtc);
  if (next.getTime() <= from.getTime()) {
    next.setUTCMonth(next.getUTCMonth() + 1);
  }
  return next.toISOString();
}

const ISO_DATE_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

const brokerageRevisionSchema = z.strictObject({
  workspaceId: z.uuid(),
  revision: z.int().positive(),
  status: z.enum(brokerageStates),
  action: z.enum(['start', 'cancel', 'save', 'activate', 'suspend', 'archive', 'reopen', 'provision', 'verifyBank', 'instructions']),
  actorId: z.uuid(),
  requestId: z.uuid(),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  fields: z.array(z.union([brokerageDraftSchema.keyof(), z.literal('grants')])),
  snapshotEnc: z.string().min(1).nullable(),
  createdAt: z.date(),
});

function reviveDatesForDrizzleRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (typeof v === 'string' && ISO_DATE_TIME_RE.test(v) && (k.endsWith('At') || k === 'nextAlert')) {
      out[k] = new Date(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function serializeRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (v instanceof Date) out[k] = v.toISOString();
    else out[k] = v;
  }
  return out;
}

function transformArchiveWorkspaceSettings(
  settingsJson: Record<string, unknown> | undefined,
  mode: 'export_portable' | 'export_strip' | 'import_portable' | 'preserve_secrets',
  sourceKey: string,
  targetKey: string,
  counter: { count: number },
): Record<string, unknown> {
  if (!settingsJson || typeof settingsJson !== 'object') return {};
  const clone = JSON.parse(JSON.stringify(settingsJson)) as Record<string, unknown>;
  stripBackupS3(clone);
  // Public demo access is an installation choice. Never import it from an archive.
  delete clone.demo;
  delete clone.ownerAlertWindow;
  delete clone.assistant;
  delete clone.credentialRotations;
  const backupObj = clone.backup as Record<string, unknown> | undefined;
  if (backupObj && typeof backupObj === 'object') {
    if (backupObj.lastError) backupObj.lastError = safeFailure(String(backupObj.lastError));
    delete backupObj.previousFailure;
    delete backupObj.leaseId;
    delete backupObj.leaseUntil;
  }
  if (mode === 'preserve_secrets') return clone;

  const paths: Array<[string, string, string]> = [
    ['security', 'googleAuth', 'clientSecretEnc'],
    ['security', 'turnstile', 'secretKeyEnc'],
  ];

  for (const [p1, p2, p3] of paths) {
    const o1 = clone[p1] as Record<string, unknown> | undefined;
    const o2 = o1?.[p2] as Record<string, unknown> | undefined;
    const val = o2?.[p3];
    if (typeof val !== 'string' || !val) continue;

    if (mode === 'export_strip') {
      o2![p3] = null;
    } else if (mode === 'export_portable') {
      try {
        const plain = decryptSecret(val, sourceKey);
        o2![p3] = `${PORTABLE_PREFIX}${encryptSecret(plain, targetKey)}`;
        counter.count += 1;
      } catch {
        // leave untouched if undecryptable
      }
    } else if (mode === 'import_portable' && val.startsWith(PORTABLE_PREFIX)) {
      const plain = decryptSecret(val.slice(PORTABLE_PREFIX.length), sourceKey);
      o2![p3] = encryptSecret(plain, targetKey);
      counter.count += 1;
    }
  }

  // Strip stored backup passphrase on export or transform it
  if (backupObj && typeof backupObj.migrationPassphraseEnc === 'string') {
    if (mode === 'export_strip') {
      backupObj.migrationPassphraseEnc = null;
    } else if (mode === 'export_portable') {
      try {
        const plain = decryptSecret(backupObj.migrationPassphraseEnc, sourceKey);
        backupObj.migrationPassphraseEnc = `${PORTABLE_PREFIX}${encryptSecret(plain, targetKey)}`;
        counter.count += 1;
      } catch {
        backupObj.migrationPassphraseEnc = null;
      }
    } else if (mode === 'import_portable' && backupObj.migrationPassphraseEnc.startsWith(PORTABLE_PREFIX)) {
      const plain = decryptSecret(backupObj.migrationPassphraseEnc.slice(PORTABLE_PREFIX.length), sourceKey);
      backupObj.migrationPassphraseEnc = encryptSecret(plain, targetKey);
      counter.count += 1;
    }
  }

  return clone;
}

function computeArchiveChecksum(archive: BackupArchivePayload): string {
  const { checksumSha256: _checksum, ...manifest } = archive.manifest;
  const payload = JSON.stringify({
    ...(manifest.checksumVersion === 2 ? { manifest } : {}),
    tables: archive.tables,
    files: archive.files,
  });
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

const ARCHIVE_FILE_COLUMNS = [
  { table: 'media_files', key: 'storageKey', mime: 'mimeType' },
  { table: 'files', key: 'storageKey', mime: 'mimeType' },
  { table: 'project_review_versions', key: 'storageKey', mime: 'mimeType' },
  { table: 'payments', key: 'proofFileKey', mime: 'proofFileMime' },
  { table: 'expenses', key: 'receiptStorageKey', mime: 'receiptMimeType' },
] as const;

function missingFilePrefix(workspaceId: string) {
  return `workspaces/${workspaceId}/missing/`;
}

function listArchiveObjects(tables: BackupArchivePayload['tables'], workspaceId: string) {
  const references = new Map<string, { mime: string; rows: Array<{ row: Record<string, unknown>; field: string }> }>();
  const missingPrefix = missingFilePrefix(workspaceId);
  for (const descriptor of ARCHIVE_FILE_COLUMNS) {
    for (const row of tables[descriptor.table] ?? []) {
      const original = row[descriptor.key];
      if (typeof original !== 'string' || !original) continue;
      if (
        (descriptor.table === 'files' || descriptor.table === 'media_files') &&
        original.startsWith(missingPrefix) &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(original.slice(missingPrefix.length))
      )
        continue;
      const key = descriptor.table === 'payments' && !original.includes('/') ? `payment-proofs/${original}` : original;
      const safe =
        key.split('/').every(segment => segment && segment !== '.' && segment !== '..') &&
        !key.includes('\\') &&
        ![...key].some(character => character.charCodeAt(0) < 32);
      const local = key.startsWith(`workspaces/${workspaceId}/`) || key.startsWith(`expense-receipts/${workspaceId}/`);
      const legacyProof = descriptor.table === 'payments' && /^payment-proofs\/[^/]+$/.test(key);
      if (!safe || (!local && !legacyProof)) continue;
      const mime = row[descriptor.mime];
      const reference = references.get(key) ?? { mime: typeof mime === 'string' ? mime : 'application/octet-stream', rows: [] };
      reference.rows.push({ row, field: descriptor.key });
      references.set(key, reference);
    }
  }
  for (const ws of tables.workspaces ?? []) {
    const branding = (ws.settingsJson as Record<string, unknown> | undefined)?.billingBranding;
    for (const row of [ws, branding as Record<string, unknown> | undefined]) {
      for (const field of ['logoUrl', 'faviconUrl']) {
        if (!row) continue;
        const url = uploadedBrandImage(row[field], workspaceId);
        if (!url) continue;
        const key = url.slice('/api/v1/public/'.length);
        const mime = key.endsWith('.jpg') ? 'image/jpeg' : key.endsWith('.webp') ? 'image/webp' : 'image/png';
        const ref = references.get(key) ?? { mime, rows: [] };
        ref.rows.push({ row, field });
        references.set(key, ref);
      }
    }
  }
  return references;
}

const MAX_BACKUP_COMPRESSED_BYTES = 100 * 1024 * 1024; // 100 MB compressed upload cap
const MAX_BACKUP_DECOMPRESSED_BYTES = 150 * 1024 * 1024; // 150 MB decompressed JSON cap (prevents gzip bombs)

function parseArchiveBytes(rawBytes: Uint8Array): BackupArchivePayload {
  if (rawBytes.byteLength > MAX_BACKUP_COMPRESSED_BYTES) {
    throw new Error('Backup archive exceeds maximum allowed size (100 MB).');
  }
  let jsonText: string;
  // Detect gzip magic bytes (0x1f 0x8b)
  if (rawBytes.length >= 2 && rawBytes[0] === 0x1f && rawBytes[1] === 0x8b) {
    try {
      jsonText = gunzipSync(Buffer.from(rawBytes), { maxOutputLength: MAX_BACKUP_DECOMPRESSED_BYTES }).toString('utf8');
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'ERR_BUFFER_TOO_LARGE') {
        throw new Error('Backup archive decompressed payload exceeds maximum allowed safety limit (150 MB).');
      }
      throw err;
    }
  } else {
    if (rawBytes.byteLength > MAX_BACKUP_DECOMPRESSED_BYTES) {
      throw new Error('Backup archive exceeds maximum allowed size.');
    }
    jsonText = Buffer.from(rawBytes).toString('utf8');
  }
  const parsed = JSON.parse(jsonText) as BackupArchivePayload;
  if (!parsed || typeof parsed !== 'object' || !parsed.manifest || parsed.manifest.format !== 'crm-studio-backup/v1') {
    throw new Error('Invalid backup archive format. Expected CRM Studio backup v1 (.crmbackup.json.gz or .json).');
  }
  if (parsed.manifest.checksumVersion !== undefined && parsed.manifest.checksumVersion !== 2) {
    throw new Error('Unsupported backup checksum version.');
  }
  if (!parsed.tables || typeof parsed.tables !== 'object') {
    throw new Error('Backup archive is missing table data.');
  }
  if (!Array.isArray(parsed.files)) {
    parsed.files = [];
  }
  return parsed;
}

// Only these messages may be persisted or returned. Older catalogs can contain raw provider errors.
const backupFailures = {
  passphrase: 'Saved migration passphrase unavailable. Check the server encryption key or replace the scheduled passphrase.',
  attachment: 'Attachment missing or unreadable. Restore the required upload or payment proof before retrying.',
  size: 'Archive size limit reached. Review large attachments and the portable archive limits.',
  storage: 'Storage unavailable. Check the saved destination, free space and write permissions.',
  verification: 'Archive verification failed. Check read access and storage integrity before retrying.',
  creation: 'Archive creation failed. Check database availability and server logs before retrying.',
  deletion: 'Backup object could not be deleted. Verify storage permissions and retry.',
};

function safeFailure(message: string | null | undefined): string {
  if (message && Object.values(backupFailures).includes(message)) return message;
  if (message === 'A required attachment is missing. Existing backups were retained.') return backupFailures.attachment;
  if (message === 'Connect the original S3 backup destination to access this archive') return backupFailures.storage;
  return backupFailures.creation;
}

export class BackupCreationError extends Error {}

export class BackupLeaseUnavailable extends Error {
  constructor() {
    super('A backup is already running or the workspace schedule is no longer due');
  }
}

type BackupCatalogTx = Parameters<Parameters<DbClient['transaction']>[0]>[0];
type BackupRequest = {
  retryLastRunAt?: string;
  trigger: 'manual' | 'scheduled';
  createdById?: string | null;
  includeFiles?: boolean;
  includeSecrets?: boolean;
  migrationPassphrase?: string;
};

export class BackupService {
  readonly s3: BackupS3;
  private readonly memoryRuns: BackupRunDto[] = [];
  private memoryCatalogLock = Promise.resolve();

  constructor(
    private readonly db: DbClient | undefined,
    private readonly authStore: AuthStore,
    private readonly authService: AuthService,
    private readonly storage: StorageService,
    private readonly encryptionKey: string,
    private readonly webhookDispatcher?: WebhookDispatcher,
    private readonly backupStorage?: BackupStorage,
    private readonly memoryBrokerage?: MemoryBrokerageStore,
  ) {
    this.s3 = new BackupS3(authStore, encryptionKey, backupStorage);
  }

  private async withCatalogLock<T>(work: (tx?: BackupCatalogTx) => Promise<T>): Promise<T> {
    if (this.db) {
      return this.db.transaction(async tx => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${WORKSPACE_INITIALIZATION_LOCK}))`);
        return work(tx);
      });
    }
    const scheduled = this.memoryCatalogLock.then(() => work());
    this.memoryCatalogLock = scheduled.then(
      () => {},
      () => {},
    );
    return scheduled;
  }

  private async updateBackupSettings(
    tx: BackupCatalogTx | undefined,
    workspaceId: string,
    update: (settings: StoredBackupSettings) => StoredBackupSettings | null,
  ) {
    const build = (current: Record<string, unknown>) => {
      const next = update(this.extractStoredSettings(current));
      return next ? { ...current, backup: next } : current;
    };
    if (!tx) return this.authService.updateWorkspaceSettings(workspaceId, build);
    const [workspace] = await tx.select().from(workspaces).where(eq(workspaces.id, workspaceId)).for('update');
    if (!workspace) return null;
    const current = workspace.settingsJson ?? {};
    const next = build(current);
    if (next !== current) await tx.update(workspaces).set({ settingsJson: next, updatedAt: new Date() }).where(eq(workspaces.id, workspaceId));
    return workspace;
  }

  private extractStoredSettings(settingsJson: Record<string, unknown> | undefined): StoredBackupSettings {
    const raw = (settingsJson?.backup ?? {}) as Partial<StoredBackupSettings>;
    return {
      ...DEFAULT_BACKUP_SETTINGS,
      ...raw,
      retentionCount: Math.min(365, Math.max(1, Number(raw.retentionCount ?? DEFAULT_BACKUP_SETTINGS.retentionCount) || 14)),
      retentionDays: Math.min(3650, Math.max(1, Number(raw.retentionDays ?? DEFAULT_BACKUP_SETTINGS.retentionDays) || 30)),
      hourUtc: Math.min(23, Math.max(0, Number(raw.hourUtc ?? DEFAULT_BACKUP_SETTINGS.hourUtc) || 0)),
      dayOfWeek: Math.min(6, Math.max(0, Number(raw.dayOfWeek ?? DEFAULT_BACKUP_SETTINGS.dayOfWeek) || 0)),
      dayOfMonth: Math.min(28, Math.max(1, Number(raw.dayOfMonth ?? DEFAULT_BACKUP_SETTINGS.dayOfMonth) || 1)),
    };
  }

  private toSettingsDto(stored: StoredBackupSettings, settings: Record<string, unknown>): BackupSettingsDto {
    return {
      destination: stored.destination ?? 'default',
      s3Available: this.s3.available(settings),
      enabled: stored.enabled,
      frequency: stored.frequency,
      hourUtc: stored.hourUtc,
      dayOfWeek: stored.dayOfWeek,
      dayOfMonth: stored.dayOfMonth,
      includeFiles: stored.includeFiles,
      includeSecrets: stored.includeSecrets,
      retentionCount: stored.retentionCount,
      retentionDays: stored.retentionDays,
      hasMigrationPassphrase: Boolean(stored.migrationPassphraseEnc),
      lastRunAt: stored.lastRunAt ?? null,
      nextRunAt: stored.nextRunAt ?? null,
      lastStatus: stored.lastStatus ?? null,
      lastVerifiedAt: stored.lastVerifiedAt ?? null,
      previousFailure: stored.previousFailure?.at ? { at: stored.previousFailure.at, message: safeFailure(stored.previousFailure.message) } : null,
      lastError: stored.lastStatus === 'failed' ? safeFailure(stored.lastError) : null,
    };
  }

  async getSettings(workspaceId: string): Promise<BackupSettingsDto> {
    const ws = await this.authStore.getWorkspaceById(workspaceId);
    const stored = this.extractStoredSettings(ws?.settingsJson as Record<string, unknown> | undefined);
    return this.toSettingsDto(stored, ws?.settingsJson ?? {});
  }

  async updateSettings(
    workspaceId: string,
    input: {
      enabled: boolean;
      destination?: BackupDestination;
      frequency: BackupFrequency;
      hourUtc: number;
      dayOfWeek: number;
      dayOfMonth: number;
      includeFiles: boolean;
      includeSecrets: boolean;
      retentionCount: number;
      retentionDays: number;
      migrationPassphrase?: string;
    },
  ): Promise<BackupSettingsDto> {
    const ws = await this.authService.updateWorkspaceSettings(workspaceId, current => {
      const prev = this.extractStoredSettings(current);
      if ((input.destination ?? prev.destination) === 's3' && !this.s3.available(current) && (prev.destination !== 's3' || input.enabled)) {
        throw new Error('Ask a workspace owner to configure and verify S3 in Backup & Restore first');
      }
      const nextPassphraseEnc =
        input.migrationPassphrase !== undefined
          ? input.migrationPassphrase.trim()
            ? encryptSecret(input.migrationPassphrase.trim(), this.encryptionKey)
            : null
          : (prev.migrationPassphraseEnc ?? null);

      const next: StoredBackupSettings = {
        ...prev,
        enabled: input.enabled,
        destination: input.destination ?? prev.destination,
        frequency: input.frequency,
        hourUtc: input.hourUtc,
        dayOfWeek: input.dayOfWeek,
        dayOfMonth: input.dayOfMonth,
        includeFiles: input.includeFiles,
        includeSecrets: input.includeSecrets,
        retentionCount: input.retentionCount,
        retentionDays: input.retentionDays,
        migrationPassphraseEnc: nextPassphraseEnc,
        nextRunAt: computeNextBackupRunAt(input),
      };
      return { ...current, backup: next };
    });
    if (!ws) throw new Error('Workspace unavailable');
    return this.toSettingsDto(this.extractStoredSettings(ws.settingsJson), ws.settingsJson);
  }

  async listRuns(workspaceId: string, db: Pick<DbClient, 'select'> | undefined = this.db): Promise<BackupRunDto[]> {
    if (db) {
      const rows = await db.select().from(backupRuns).where(eq(backupRuns.workspaceId, workspaceId)).orderBy(desc(backupRuns.createdAt), desc(backupRuns.id));
      return rows.map(r => ({
        id: r.id,
        workspaceId: r.workspaceId,
        trigger: r.trigger as 'manual' | 'scheduled',
        status: r.status as BackupRunDto['status'],
        fileName: r.fileName,
        storageKey: r.storageKey,
        sizeBytes: r.sizeBytes,
        checksumSha256: r.checksumSha256,
        includeFiles: r.includeFiles,
        includeSecrets: r.includeSecrets,
        portableEncrypted: r.portableEncrypted,
        tableCounts: (r.tableCountsJson ?? {}) as Record<string, number>,
        filesCount: r.filesCount,
        errorMessage: r.status === 'failed' ? safeFailure(r.errorMessage) : r.errorMessage ? backupFailures.deletion : null,
        createdById: r.createdById ?? null,
        createdAt: r.createdAt.toISOString(),
        completedAt: r.completedAt ? r.completedAt.toISOString() : null,
      }));
    }
    return this.memoryRuns.filter(r => r.workspaceId === workspaceId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  private archiveObject(workspaceId: string, storageKey: string, settings: Record<string, unknown>) {
    const managedKey = `backups/${workspaceId}/`;
    const localPrefix = `targets/local/${managedKey}`;
    if (storageKey.startsWith(localPrefix)) {
      const service = this.backupStorage?.local ?? (this.storage.driver === 'local' ? this.storage : undefined);
      if (!service) throw new Error('Local backup storage is unavailable');
      return { service, key: storageKey.slice('targets/local/'.length) };
    }
    if (storageKey.startsWith('targets/s3/')) {
      const id = storageKey.split('/')[2];
      if (!id || !storageKey.startsWith(`targets/s3/${id}/` + managedKey)) throw new Error('Invalid S3 backup key');
      const { service, prefix } = this.s3.resolve(settings, id);
      return { service, key: prefix + '/' + storageKey.slice(`targets/s3/${id}/`.length) };
    }
    if (!storageKey.startsWith(managedKey)) throw new Error('Invalid workspace backup key');
    return { service: this.storage, key: storageKey };
  }

  async testS3(workspaceId: string) {
    await this.s3.testActive(workspaceId);
  }

  private async catalogObject(run: BackupRunDto) {
    // Run ownership can move on restore. Only the server-written catalog preserves the object's original namespace.
    const namespace = /^(?:targets\/(?:local\/|s3\/[^/]+\/))?backups\/([a-f0-9-]{36})\/[^/]+$/i.exec(run.storageKey)?.[1];
    if (!namespace) throw new Error('Invalid backup catalog object key');
    const settings = run.storageKey.startsWith('targets/s3/') ? (await this.authStore.getWorkspaceById(run.workspaceId))?.settingsJson : {};
    return this.archiveObject(namespace, run.storageKey, settings ?? {});
  }

  async getRunArchive(workspaceId: string, runId: string): Promise<{ run: BackupRunDto; bytes: Uint8Array } | null> {
    const runs = await this.listRuns(workspaceId);
    const run = runs.find(r => r.id === runId && r.status === 'completed');
    if (!run) return null;
    const { service, key } = await this.catalogObject(run);
    const bytes = await service.getObject(key);
    if (!bytes) return null;
    const validation = this.validateArchive(bytes);
    if (!validation.checksumMatched || validation.manifest.checksumSha256 !== run.checksumSha256) {
      throw new Error('The stored backup failed checksum verification');
    }
    return { run, bytes };
  }

  private async markDeleting(tx: BackupCatalogTx | undefined, run: BackupRunDto) {
    if (tx) {
      await tx.update(backupRuns).set({ status: 'deleting', errorMessage: null }).where(eq(backupRuns.id, run.id));
    } else {
      run.status = 'deleting';
      run.errorMessage = null;
    }
  }

  private async removeMarkedRun(run: BackupRunDto): Promise<boolean> {
    let removed = false;
    try {
      const { service, key } = await this.catalogObject(run);
      removed = await service.deleteObject(key);
    } catch {
      // The durable marker allows an idempotent retry even if provider completion was ambiguous.
    }
    await this.withCatalogLock(async tx => {
      const errorMessage = 'Backup object could not be deleted. Verify storage permissions and retry.';
      if (tx) {
        const match = and(eq(backupRuns.id, run.id), eq(backupRuns.storageKey, run.storageKey), eq(backupRuns.status, 'deleting'));
        if (removed) await tx.delete(backupRuns).where(match);
        else await tx.update(backupRuns).set({ errorMessage }).where(match);
      } else {
        const index = this.memoryRuns.findIndex(row => row.id === run.id && row.status === 'deleting');
        if (index >= 0) {
          if (removed) this.memoryRuns.splice(index, 1);
          else this.memoryRuns[index]!.errorMessage = errorMessage;
        }
      }
    });
    if (!removed) throw new Error('Backup object could not be deleted. Verify storage permissions and retry.');
    return true;
  }

  async deleteRun(workspaceId: string, runId: string): Promise<boolean> {
    const run = await this.withCatalogLock(async tx => {
      const catalog = await this.listRuns(workspaceId, tx);
      const found = catalog.find(row => row.id === runId && row.status !== 'running');
      if (!found) return null;
      if (
        found.status === 'completed' &&
        catalog.some(row => row.status === 'deleting') &&
        !catalog.some(row => row.id !== found.id && row.status === 'completed')
      ) {
        throw new Error('Wait for pending backup deletions before deleting the last completed archive.');
      }
      await this.catalogObject(found);
      await this.markDeleting(tx, found);
      return found;
    });
    return run ? this.removeMarkedRun(run) : false;
  }

  async createBackup(workspaceId: string, opts: BackupRequest): Promise<BackupRunDto> {
    const leaseId = randomUUID();
    const now = Date.now();
    let acquired = false;
    const workspace = await this.withCatalogLock(tx =>
      this.updateBackupSettings(tx, workspaceId, settings => {
        if (settings.leaseUntil && Date.parse(settings.leaseUntil) > now) return null;
        // Compare inside the lease transaction so even a late duplicate cannot retry a resolved failure.
        if (opts.retryLastRunAt && (settings.lastStatus !== 'failed' || settings.lastRunAt !== opts.retryLastRunAt)) return null;
        if (opts.trigger === 'scheduled' && (!settings.enabled || (settings.nextRunAt && Date.parse(settings.nextRunAt) > now))) return null;
        acquired = true;
        return { ...settings, leaseId, leaseUntil: new Date(now + 20 * 60_000).toISOString() };
      }),
    );
    if (!workspace) throw new Error('Workspace not found');
    if (!acquired) throw new BackupLeaseUnavailable();
    let run: BackupRunDto;
    try {
      run = await this.writeBackup(workspaceId, opts, leaseId);
    } finally {
      await this.withCatalogLock(tx =>
        this.updateBackupSettings(tx, workspaceId, settings => {
          if (settings.leaseId !== leaseId) return null;
          const { leaseId: _leaseId, leaseUntil: _leaseUntil, ...released } = settings;
          return released;
        }),
      ).catch(() => {});
    }
    await this.enforceRetention(workspaceId).catch(() => {});
    return run;
  }

  private async publishRun(run: BackupRunDto, leaseId: string) {
    await this.withCatalogLock(async tx => {
      const finished = new Date(run.completedAt ?? run.createdAt);
      let ownsLease = false;
      await this.updateBackupSettings(tx, run.workspaceId, prev => {
        if (prev.leaseId !== leaseId || !prev.leaseUntil || Date.parse(prev.leaseUntil) <= Date.now()) return null;
        ownsLease = true;
        return {
          ...prev,
          previousFailure: prev.lastStatus === 'failed' && prev.lastRunAt ? { at: prev.lastRunAt, message: safeFailure(prev.lastError) } : prev.previousFailure,
          lastRunAt: finished.toISOString(),
          lastVerifiedAt: run.status === 'completed' ? finished.toISOString() : prev.lastVerifiedAt,
          nextRunAt: computeNextBackupRunAt(prev, finished),
          lastStatus: run.status === 'completed' ? 'succeeded' : 'failed',
          lastError: run.errorMessage,
        };
      });
      if (!ownsLease) throw new BackupLeaseUnavailable();
      if (tx) {
        const { tableCounts, createdAt, completedAt: _completedAt, ...row } = run;
        await tx.insert(backupRuns).values({ ...row, tableCountsJson: tableCounts, createdAt: new Date(createdAt), completedAt: finished });
      } else {
        this.memoryRuns.unshift(run);
      }
    });
  }

  private async writeBackup(workspaceId: string, opts: BackupRequest, leaseId: string): Promise<BackupRunDto> {
    const ws = await this.authStore.getWorkspaceById(workspaceId);
    if (!ws) throw new Error('Workspace not found');

    const storedSettings = this.extractStoredSettings(ws.settingsJson as Record<string, unknown> | undefined);
    const includeFiles = opts.includeFiles ?? storedSettings.includeFiles;
    const includeSecrets = opts.includeSecrets ?? storedSettings.includeSecrets;
    let passphraseUnavailable = false;
    let passphrase = opts.migrationPassphrase?.trim() || '';
    if (!passphrase && storedSettings.migrationPassphraseEnc) {
      try {
        passphrase = decryptSecret(storedSettings.migrationPassphraseEnc, this.encryptionKey);
      } catch {
        passphraseUnavailable = true;
      }
    }

    const runId = randomUUID();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safeSlug = ws.slug.replace(/[^a-z0-9_-]/gi, '-').slice(0, 40) || 'workspace';
    const fileName = `crm-studio-${safeSlug}-${stamp}-${runId.slice(0, 8)}.crmbackup.json.gz`;
    const destination = storedSettings.destination ?? 'default';
    const relativeKey = `backups/${workspaceId}/${fileName}`;
    const storageKey =
      destination === 's3'
        ? `targets/s3/${this.s3.identity(ws.settingsJson)}/${relativeKey}`
        : destination === 'local'
          ? `targets/local/${relativeKey}`
          : relativeKey;
    const secretsMode: BackupArchiveManifest['secretsMode'] = !includeSecrets ? 'excluded' : passphrase ? 'passphrase_aes256gcm' : 'raw_encrypted';
    let failure = backupFailures.creation;
    let uploaded: { service: StorageService; key: string } | undefined;

    try {
      if (passphraseUnavailable && includeSecrets) {
        failure = backupFailures.passphrase;
        throw new Error(failure);
      }
      const tablesData: Record<string, Array<Record<string, unknown>>> = {};
      const tableCounts: Record<string, number> = {};
      const fileEntries: BackupArchiveFileEntry[] = [];
      const secretCounter = { count: 0 };

      if (this.db) {
        await this.db.transaction(
          async tx => {
            const teamIds = (await tx.select({ id: teams.id }).from(teams).where(eq(teams.workspaceId, workspaceId))).map(r => r.id);
            const projectIds = (await tx.select({ id: projects.id }).from(projects).where(eq(projects.workspaceId, workspaceId))).map(r => r.id);
            const taskIds = (await tx.select({ id: tasks.id }).from(tasks).where(eq(tasks.workspaceId, workspaceId))).map(r => r.id);

            for (const descTable of BACKUP_TABLES) {
              let rows: Record<string, unknown>[] = [];
              if (descTable.scope === 'workspace_self') {
                rows = (await tx.select().from(descTable.table).where(eq(descTable.table.id, workspaceId))) as Record<string, unknown>[];
              } else if (descTable.scope === 'workspace_id') {
                rows = (await tx.select().from(descTable.table).where(eq(descTable.table.workspaceId, workspaceId))) as Record<string, unknown>[];
                if (descTable.name === 'editor_drafts') rows = rows.filter(row => row.expiresAt instanceof Date && row.expiresAt.getTime() > Date.now());
              } else if (descTable.scope === 'team_id') {
                rows = teamIds.length
                  ? ((await tx.select().from(descTable.table).where(inArray(descTable.table.teamId, teamIds))) as Record<string, unknown>[])
                  : [];
              } else if (descTable.scope === 'project_id') {
                rows = projectIds.length
                  ? ((await tx.select().from(descTable.table).where(inArray(descTable.table.projectId, projectIds))) as Record<string, unknown>[])
                  : [];
              } else if (descTable.scope === 'task_id') {
                rows = taskIds.length
                  ? ((await tx.select().from(descTable.table).where(inArray(descTable.table.taskId, taskIds))) as Record<string, unknown>[])
                  : [];
              }

              const encCols = ENCRYPTED_COLUMNS[descTable.name] ?? [];
              const processed = rows.map(rawRow => {
                const row = serializeRow(rawRow);
                if (descTable.name === 'media_files') row.publicToken = null;
                if (descTable.name === 'report_schedules') Object.assign(row, { fileEnc: null, expiresAt: null, runId: null });
                if (descTable.name === 'workspaces') {
                  row.settingsJson = transformArchiveWorkspaceSettings(
                    row.settingsJson as Record<string, unknown>,
                    !includeSecrets ? 'export_strip' : passphrase ? 'export_portable' : 'preserve_secrets',
                    this.encryptionKey,
                    passphrase || this.encryptionKey,
                    secretCounter,
                  );
                }
                for (const col of encCols) {
                  const val = row[col];
                  if (typeof val !== 'string' || !val) continue;
                  if (!includeSecrets) {
                    row[col] = null;
                  } else if (passphrase) {
                    try {
                      const plain = decryptSecret(val, this.encryptionKey);
                      row[col] = `${PORTABLE_PREFIX}${encryptSecret(plain, passphrase)}`;
                      secretCounter.count += 1;
                    } catch {
                      // keep as-is if already plain or undecryptable
                    }
                  }
                }
                return row;
              });

              tablesData[descTable.name] = processed;
              tableCounts[descTable.name] = processed.length;
            }
          },
          { isolationLevel: 'repeatable read', accessMode: 'read only' },
        );
      } else {
        // Memory mode backup (for unit/integration tests without live Postgres)
        const [wsRoles, wsUsers] = await Promise.all([this.authStore.listRoles(workspaceId), this.authStore.listUsers(workspaceId)]);
        const wsRow = serializeRow(ws as unknown as Record<string, unknown>);
        wsRow.settingsJson = transformArchiveWorkspaceSettings(
          wsRow.settingsJson as Record<string, unknown>,
          !includeSecrets ? 'export_strip' : passphrase ? 'export_portable' : 'preserve_secrets',
          this.encryptionKey,
          passphrase || this.encryptionKey,
          secretCounter,
        );
        tablesData.workspaces = [wsRow];
        tablesData.roles = wsRoles.map(r => serializeRow(r as unknown as Record<string, unknown>));
        tablesData.users = wsUsers.map(u => {
          const row = serializeRow(u as unknown as Record<string, unknown>);
          if (typeof row.totpSecretEnc === 'string' && row.totpSecretEnc) {
            if (!includeSecrets) row.totpSecretEnc = null;
            else if (passphrase) {
              try {
                const plain = decryptSecret(row.totpSecretEnc, this.encryptionKey);
                row.totpSecretEnc = `${PORTABLE_PREFIX}${encryptSecret(plain, passphrase)}`;
              } catch {
                /* ignore */
              }
            }
          }
          return row;
        });
        const ledger = await this.memoryBrokerage?.archive(workspaceId);
        const revisions = ledger?.brokerage?.revisions;
        if (ledger?.brokerage && revisions?.some(r => r.action === 'provision')) {
          const { book, events, deliveries } = ledger.brokerage;
          const data = {
            brokerage_books: book ? [book] : [],
            brokerage_events: events,
            brokerage_deliveries: deliveries,
            accounting_settings: [ledger.settings!],
            accounting_accounts: [...ledger.accounts.values()],
            accounting_journals: [...ledger.journals.values()],
            bank_statements: [...ledger.statements.values()],
            accounting_period_decisions: (ledger.periodRecords ?? []).map(row => ({ ...row, workspaceId, revision: row.decision.revision })),
          };
          for (const [name, rows] of Object.entries(data)) {
            tablesData[name] = rows.map(row => serializeRow(row));
            tableCounts[name] = rows.length;
          }
        }
        const records = ledger?.brokerage?.records ?? [];
        if (records.length && this.memoryBrokerage?.crm) {
          const clients = this.memoryBrokerage.crm.policyDirectory(workspaceId);
          const ids = new Set(records.map(r => r.customerId));
          tablesData.customers = clients.customers.filter(c => ids.has(c.id)).map(c => ({ ...c, workspaceId }));
          tablesData.contacts = clients.contacts
            .filter(c => ids.has(c.customerId))
            .map(({ id, customerId, firstName, lastName }) => ({ id, customerId, firstName, lastName, workspaceId }));
          tableCounts.customers = tablesData.customers.length;
          tableCounts.contacts = tablesData.contacts.length;
        }
        for (const [name, rows] of [
          ['brokerage_revisions', revisions],
          ['brokerage_records', records],
          ['brokerage_collections', ledger?.brokerage?.collections],
          ['brokerage_commissions', ledger?.brokerage?.commissions],
          ['brokerage_transfers', ledger?.brokerage?.transfers],
          ['brokerage_corrections', ledger?.brokerage?.corrections],
          ['brokerage_outbox', ledger?.brokerage?.outbox],
          ['brokerage_statements', ledger?.brokerage?.batches],
        ] as const) {
          if (!rows?.length) continue;
          tablesData[name] = rows.map(row => {
            const snapshotEnc = !includeSecrets
              ? null
              : row.snapshotEnc && passphrase
                ? PORTABLE_PREFIX + encryptSecret(decryptSecret(row.snapshotEnc, this.encryptionKey), passphrase)
                : row.snapshotEnc;
            return serializeRow({ ...row, snapshotEnc });
          });
          tableCounts[name] = rows.length;
        }
        tableCounts.workspaces = tablesData.workspaces.length;
        tableCounts.roles = tablesData.roles.length;
        tableCounts.users = tablesData.users.length;
      }

      if (includeFiles) {
        let totalFileBytes = 0;
        for (const [key, reference] of listArchiveObjects(tablesData, workspaceId)) {
          failure = backupFailures.attachment;
          const bytes = await this.storage.getObject(key);
          if (!bytes) throw new Error('A required attachment is missing. Existing backups were retained.');
          failure = backupFailures.size;
          if (bytes.byteLength > MAX_SINGLE_FILE_BYTES || totalFileBytes + bytes.byteLength > MAX_TOTAL_FILES_BYTES) {
            throw new Error('Required attachments exceed the archive limits. Existing backups were retained.');
          }
          failure = backupFailures.creation;
          totalFileBytes += bytes.byteLength;
          fileEntries.push({
            storageKey: key,
            mimeType: reference.mime,
            sizeBytes: bytes.byteLength,
            contentBase64: Buffer.from(bytes).toString('base64'),
          });
        }
      }
      const totalRows = Object.values(tableCounts).reduce((sum, n) => sum + n, 0);
      const now = new Date();
      const manifest: BackupArchiveManifest = {
        format: 'crm-studio-backup/v1',
        checksumVersion: 2,
        appVersion: APP_VERSION,
        createdAt: now.toISOString(),
        sourceWorkspaceId: ws.id,
        sourceWorkspaceName: ws.name,
        sourceWorkspaceSlug: ws.slug,
        includeFiles,
        includeSecrets,
        secretsMode,
        tableCounts,
        totalRows,
        filesCount: fileEntries.length,
        checksumSha256: '',
      };

      const archivePayload: BackupArchivePayload = {
        manifest,
        tables: tablesData,
        files: fileEntries,
      };
      const checksumSha256 = computeArchiveChecksum(archivePayload);
      manifest.checksumSha256 = checksumSha256;

      const jsonArchive = Buffer.from(JSON.stringify(archivePayload), 'utf8');
      failure = backupFailures.size;
      if (jsonArchive.byteLength > MAX_BACKUP_DECOMPRESSED_BYTES) throw new Error('Backup exceeds the uncompressed restore limit (150 MB).');
      const compressed = gzipSync(jsonArchive);
      if (compressed.byteLength > MAX_BACKUP_COMPRESSED_BYTES) throw new Error('Backup exceeds the supported compressed restore limit (100 MB).');
      failure = backupFailures.storage;
      const { service, key } = this.archiveObject(workspaceId, storageKey, ws.settingsJson);
      await service.putObject(key, compressed, 'application/gzip');
      uploaded = { service, key };
      failure = backupFailures.verification;
      const downloaded = await service.getObject(key);
      if (!downloaded || !compressed.equals(downloaded)) throw new Error(failure);
      failure = backupFailures.creation;

      const runDto: BackupRunDto = {
        id: runId,
        workspaceId,
        trigger: opts.trigger,
        status: 'completed',
        fileName,
        storageKey,
        sizeBytes: compressed.byteLength,
        checksumSha256,
        includeFiles,
        includeSecrets,
        portableEncrypted: Boolean(passphrase && includeSecrets),
        tableCounts,
        filesCount: fileEntries.length,
        errorMessage: null,
        createdById: opts.createdById ?? null,
        createdAt: now.toISOString(),
        completedAt: new Date().toISOString(),
      };

      await this.publishRun(runDto, leaseId);
      await this.webhookDispatcher
        ?.emit(workspaceId, 'backup.completed', {
          backupId: runDto.id,
          trigger: runDto.trigger,
          fileName: runDto.fileName,
          sizeBytes: runDto.sizeBytes,
          totalRows,
          filesCount: fileEntries.length,
          checksumSha256,
        })
        .catch(() => {});

      return runDto;
    } catch (err) {
      const now = new Date();
      const failedRun: BackupRunDto = {
        id: runId,
        workspaceId,
        trigger: opts.trigger,
        status: 'failed',
        fileName,
        storageKey,
        sizeBytes: 0,
        checksumSha256: '',
        includeFiles,
        includeSecrets,
        portableEncrypted: false,
        tableCounts: {},
        filesCount: 0,
        errorMessage: failure,
        createdById: opts.createdById ?? null,
        createdAt: now.toISOString(),
        completedAt: now.toISOString(),
      };
      if (err instanceof BackupLeaseUnavailable) {
        if (uploaded) await uploaded.service.deleteObject(uploaded.key).catch(() => false);
        throw err;
      }
      await this.publishRun(failedRun, leaseId).catch(() => {});
      throw new BackupCreationError(failure);
    }
  }

  async enforceRetention(workspaceId: string): Promise<{ deletedCount: number }> {
    const select = async (tx?: BackupCatalogTx) => {
      const settings = tx
        ? (await tx.select({ settings: workspaces.settingsJson }).from(workspaces).where(eq(workspaces.id, workspaceId)).for('update'))[0]?.settings
        : (await this.authStore.getWorkspaceById(workspaceId))?.settingsJson;
      const cfg = this.extractStoredSettings(settings);
      const catalog = await this.listRuns(workspaceId, tx);
      const pending = catalog.filter(run => run.status === 'deleting');
      const completed = catalog.filter(run => run.status === 'completed');
      const newest = completed[0];
      const latestFull = completed.find(run => run.includeFiles);
      const cutoff = Date.now() - cfg.retentionDays * 24 * 60 * 60 * 1000;
      const expired = completed.filter(
        (run, index) => run.id !== newest?.id && run.id !== latestFull?.id && (index >= cfg.retentionCount || Date.parse(run.createdAt) < cutoff),
      );
      return { newest, latestFull, expired, pending };
    };
    const plan = await this.withCatalogLock(select);
    if (!plan.newest || (!plan.expired.length && !plan.pending.length)) return { deletedCount: 0 };

    const verifies = async (run: BackupRunDto, requireFiles: boolean) => {
      try {
        const { service, key } = await this.catalogObject(run);
        const bytes = await service.getObject(key);
        if (!bytes) return false;
        const archive = parseArchiveBytes(bytes);
        const checksum = computeArchiveChecksum(archive);
        if (checksum !== run.checksumSha256 || checksum !== archive.manifest.checksumSha256) return false;
        const sourceId = archive.tables.workspaces?.[0]?.id;
        if (typeof sourceId !== 'string' || archive.tables.workspaces?.length !== 1 || sourceId !== archive.manifest.sourceWorkspaceId) return false;
        if (!requireFiles) return true;
        const referenced = listArchiveObjects(archive.tables, sourceId);
        const included = new Set(
          archive.files.filter(file => Buffer.from(file.contentBase64, 'base64').byteLength === file.sizeBytes).map(file => file.storageKey),
        );
        return (
          run.includeFiles &&
          archive.files.length === included.size &&
          included.size === referenced.size &&
          [...referenced.keys()].every(key => included.has(key))
        );
      } catch {
        return false;
      }
    };
    if (!(await verifies(plan.newest, false))) return { deletedCount: 0 };
    const needsFull = [...plan.expired, ...plan.pending].some(run => run.includeFiles);
    const fullArchiveAvailable = !needsFull || Boolean(plan.latestFull && (await verifies(plan.latestFull, true)));
    const planKey = (value: typeof plan) =>
      JSON.stringify([
        value.newest?.id,
        value.newest?.checksumSha256,
        value.latestFull?.id,
        value.latestFull?.checksumSha256,
        value.expired.map(run => run.id),
        value.pending.map(run => run.id),
      ]);
    const verifiedPlan = planKey(plan);
    const candidates = await this.withCatalogLock(async tx => {
      const current = await select(tx);
      if (planKey(current) !== verifiedPlan) return [];
      const removable = current.expired.filter(run => fullArchiveAvailable || !run.includeFiles);
      for (const run of removable) await this.markDeleting(tx, run);
      return [...current.pending.filter(run => fullArchiveAvailable || !run.includeFiles), ...removable];
    });

    let deletedCount = 0;
    for (const run of candidates) {
      if (await this.removeMarkedRun(run).catch(() => false)) deletedCount++;
    }
    return { deletedCount };
  }

  validateArchive(rawBytes: Uint8Array, migrationPassphrase?: string): BackupValidationResultDto {
    const archive = parseArchiveBytes(rawBytes);
    const actualChecksum = computeArchiveChecksum(archive);
    const sourceMatches = archive.tables.workspaces?.length === 1 && archive.tables.workspaces[0]?.id === archive.manifest.sourceWorkspaceId;
    const checksumMatched = actualChecksum === archive.manifest.checksumSha256 && sourceMatches;
    const sample = this.findFirstPortableSecret(archive.tables);
    const requiresPassphrase = Boolean(sample) || archive.manifest.secretsMode === 'passphrase_aes256gcm';
    const warnings: string[] = [];

    if (!checksumMatched) {
      warnings.push('Archive SHA-256 checksum does not match manifest. The file may be corrupted or modified.');
    }

    let passphraseValid: boolean | null = null;
    if (requiresPassphrase) {
      if (!sample) {
        passphraseValid = true;
      } else if (!migrationPassphrase?.trim()) {
        passphraseValid = false;
        warnings.push('This backup contains passphrase-encrypted secrets. Provide the migration passphrase to re-encrypt them on restore.');
      } else {
        try {
          decryptSecret(sample.slice(PORTABLE_PREFIX.length), migrationPassphrase.trim());
          passphraseValid = true;
        } catch {
          passphraseValid = false;
          warnings.push('Provided migration passphrase could not decrypt the protected secrets in this archive.');
        }
      }
    } else if (archive.manifest.secretsMode === 'raw_encrypted') {
      warnings.push(
        'Secrets in this backup were exported with the source ENCRYPTION_KEY. If migrating to a new installation with a different ENCRYPTION_KEY, re-enter provider secrets after restore or create a backup with a migration passphrase.',
      );
    }

    return {
      valid: checksumMatched && passphraseValid !== false,
      manifest: archive.manifest,
      checksumMatched,
      requiresPassphrase,
      passphraseValid,
      warnings,
    };
  }

  private findFirstPortableSecret(tables: Record<string, Array<Record<string, unknown>>>): string | null {
    for (const [tblName, cols] of Object.entries(ENCRYPTED_COLUMNS)) {
      for (const row of tables[tblName] ?? []) {
        for (const col of cols) {
          const val = row[col];
          if (typeof val === 'string' && val.startsWith(PORTABLE_PREFIX)) return val;
        }
      }
    }
    const wsRow = (tables.workspaces ?? [])[0];
    const sec = (wsRow?.settingsJson as Record<string, unknown> | undefined)?.security as Record<string, unknown> | undefined;
    const g = (sec?.googleAuth as Record<string, unknown> | undefined)?.clientSecretEnc;
    if (typeof g === 'string' && g.startsWith(PORTABLE_PREFIX)) return g;
    const t = (sec?.turnstile as Record<string, unknown> | undefined)?.secretKeyEnc;
    if (typeof t === 'string' && t.startsWith(PORTABLE_PREFIX)) return t;
    const backup = (wsRow?.settingsJson as Record<string, unknown> | undefined)?.backup as Record<string, unknown> | undefined;
    const migration = backup?.migrationPassphraseEnc;
    if (typeof migration === 'string' && migration.startsWith(PORTABLE_PREFIX)) return migration;
    return null;
  }

  async restoreArchive(rawBytes: Uint8Array, opts: { migrationPassphrase?: string; targetWorkspaceId?: string | null } = {}): Promise<BackupRestoreResultDto> {
    const validation = this.validateArchive(rawBytes, opts.migrationPassphrase);
    if (!validation.checksumMatched) {
      throw new Error('Cannot restore backup: archive checksum mismatch.');
    }
    if (validation.requiresPassphrase && validation.passphraseValid === false) {
      throw new Error('Cannot restore backup: invalid or missing migration passphrase.');
    }

    const archive = parseArchiveBytes(rawBytes);
    const sourceWsRow = (archive.tables.workspaces ?? [])[0];
    if (
      (archive.tables.workspaces ?? []).length !== 1 ||
      typeof sourceWsRow?.id !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sourceWsRow.id)
    ) {
      throw new Error('Backup archive must contain exactly one valid workspace.');
    }
    const sourceId = sourceWsRow.id;
    for (const descriptor of BACKUP_TABLES) {
      const rows = archive.tables[descriptor.name];
      if (rows === undefined) continue;
      if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object' || (descriptor.scope === 'workspace_id' && row.workspaceId !== sourceId))) {
        throw new Error(`Archive contains invalid workspace rows in ${descriptor.name}`);
      }
      const relations = { team_id: ['teams', 'teamId'], project_id: ['projects', 'projectId'], task_id: ['tasks', 'taskId'] } as const;
      if (descriptor.scope in relations) {
        const [table, field] = relations[descriptor.scope as keyof typeof relations];
        const ids = new Set((archive.tables[table] ?? []).map(row => row.id));
        if (rows.some(row => !ids.has(row[field]))) throw new Error(`Archive contains an out-of-scope relation in ${descriptor.name}`);
      }
    }

    const mediaPrefix = `workspaces/${sourceId}/media/`;
    for (const row of archive.tables.media_files ?? []) {
      const key = row.storageKey;
      if (
        typeof key !== 'string' ||
        ![mediaPrefix, missingFilePrefix(sourceId)].some(prefix => key.startsWith(prefix) && /^[a-f0-9-]{36}$/.test(key.slice(prefix.length))) ||
        !Number.isSafeInteger(row.sizeBytes) ||
        Number(row.sizeBytes) <= 0 ||
        Number(row.sizeBytes) > MAX_SINGLE_FILE_BYTES
      )
        throw new Error('Invalid media reference in backup.');
    }

    const priceIds = new Set((archive.tables.subscription_prices ?? []).map(price => price.id));
    for (const schedule of archive.tables.recurring_invoices ?? []) {
      if (schedule.subscriptionPriceId != null && (!priceIds.has(schedule.subscriptionPriceId) || !schedule.firstBillDate || !schedule.subscriptionStartDate)) {
        throw new Error('Subscription schedule is missing its workspace price or billing dates.');
      }
    }

    const subscriptionIds = new Set((archive.tables.recurring_invoices ?? []).filter(row => row.subscriptionPriceId).map(row => row.id));
    const holdsSchema = z
      .array(
        z.discriminatedUnion('open', [
          z.strictObject({ from: z.iso.date(), open: z.literal(true) }),
          z.strictObject({ from: z.iso.date(), open: z.literal(false), until: z.iso.date() }),
        ]),
      )
      .refine(holds => holds.every((hold, index) => (hold.open ? index === holds.length - 1 : hold.from <= hold.until)));
    for (const row of archive.tables.recurring_invoices ?? []) {
      const state = row.subscriptionState as import('@crm-studio/shared').SubscriptionState | null;
      if (!state) continue;
      if (state.holds !== undefined && !holdsSchema.safeParse(state.holds).success) throw new Error('Invalid subscription suspension history.');
      const pending = state.pending;
      if (
        !subscriptionIds.has(row.id) ||
        (state.currentPriceId && !priceIds.has(state.currentPriceId)) ||
        (pending &&
          (pending.effectiveDate !== row.nextRunDate || ((pending.action === 'upgrade' || pending.action === 'downgrade') && !priceIds.has(pending.price?.id))))
      )
        throw new Error('Subscription change has no matching price or renewal date.');
    }
    for (const change of archive.tables.subscription_changes ?? []) {
      const accepted = change.accepted as import('@crm-studio/shared').AcceptedSubscriptionChange;
      if (!subscriptionIds.has(change.scheduleId) || accepted?.scheduleId !== change.scheduleId || accepted.requestId !== change.requestId)
        throw new Error('Subscription change has no matching workspace schedule.');
    }
    const passphrase = opts.migrationPassphrase?.trim() || '';
    const secretsCounter = { count: 0 };
    const warnings: string[] = [...validation.warnings];
    const restoredCounts: Record<string, number> = {};

    const reencryptRow = (tableName: string, rawRow: Record<string, unknown>): Record<string, unknown> => {
      const row = { ...rawRow };
      if (tableName === 'report_schedules') {
        Object.assign(row, { fileEnc: null, expiresAt: null, runId: null, nextAt: null, config: { ...(row.config as object), paused: true } });
      }
      if (tableName === 'migration_jobs' && ['pending', 'running', 'analyzing'].includes(String(row.status))) {
        row.status = 'failed';
        row.errorMessage = 'Import was interrupted by backup restore. Check the source before starting another import.';
        row.completedAt = new Date().toISOString();
      }
      if (tableName === 'workspaces') {
        row.settingsJson = transformArchiveWorkspaceSettings(
          row.settingsJson as Record<string, unknown>,
          passphrase ? 'import_portable' : 'preserve_secrets',
          passphrase,
          this.encryptionKey,
          secretsCounter,
        );
      }
      const cols = ENCRYPTED_COLUMNS[tableName] ?? [];
      for (const col of cols) {
        const val = row[col];
        if (typeof val === 'string' && val.startsWith(PORTABLE_PREFIX) && passphrase) {
          const plain = decryptSecret(val.slice(PORTABLE_PREFIX.length), passphrase);
          row[col] = encryptSecret(plain, this.encryptionKey);
          secretsCounter.count += 1;
        }
      }
      return row;
    };

    // Validate protected configuration before replacing any workspace data.
    const financial = restoreBooks(archive.tables);
    const batches = (archive.tables.brokerage_statements ?? []).map(raw => {
      const row = reencryptRow('brokerage_statements', raw) as ClientBatch;
      const book = financial?.brokerage.book;
      if (!book || row.workspaceId !== sourceId || !Array.isArray(row.matched)) throw new Error('Missing brokerage statement account.');
      if (row.snapshotEnc) verifyBatch(row, this.encryptionKey, book.clientBankId, financial.brokerage.events);
      return row;
    });
    const records = restoreRecords(
      archive.tables,
      sourceId,
      (archive.tables.brokerage_records ?? []).map(raw => reviveDatesForDrizzleRow(reencryptRow('brokerage_records', raw))),
      this.encryptionKey,
    );
    const outbox = restoreOutbox(
      sourceId,
      (archive.tables.brokerage_outbox ?? []).map(raw => reviveDatesForDrizzleRow(reencryptRow('brokerage_outbox', raw))),
      this.encryptionKey,
      new Set(records.filter(r => r.kind === 'policy').map(r => r.entityId)),
    );
    const collections = restoreCollections(
      archive.tables,
      sourceId,
      (archive.tables.brokerage_collections ?? []).map(raw => reviveDatesForDrizzleRow(reencryptRow('brokerage_collections', raw))),
      this.encryptionKey,
    );
    const commissions = restoreCommissions(
      archive.tables,
      sourceId,
      records,
      (archive.tables.brokerage_commissions ?? []).map(raw => reviveDatesForDrizzleRow(reencryptRow('brokerage_commissions', raw))),
      this.encryptionKey,
    );
    const transfers = restoreTransfers(
      archive.tables,
      sourceId,
      records,
      (archive.tables.brokerage_transfers ?? []).map(raw => reviveDatesForDrizzleRow(reencryptRow('brokerage_transfers', raw))),
      this.encryptionKey,
    );
    const corrections = restoreCorrections(
      archive.tables,
      sourceId,
      records,
      (archive.tables.brokerage_corrections ?? []).map(raw => reviveDatesForDrizzleRow(reencryptRow('brokerage_corrections', raw))),
      this.encryptionKey,
    );
    const revisions = (archive.tables.brokerage_revisions ?? []).map(raw => {
      const row = brokerageRevisionSchema.parse(reviveDatesForDrizzleRow(reencryptRow('brokerage_revisions', raw)));
      const snapshot = readSnapshot(row, this.encryptionKey);
      return { row, snapshot };
    });
    const staged: string[] = [];
    let restoreCommitMayHaveSucceeded = false;
    let filesRestored = 0;
    let resultWorkspaceId = sourceId;
    try {
      const references = listArchiveObjects(archive.tables, sourceId);
      for (const entry of archive.files) {
        if (!entry || typeof entry.storageKey !== 'string' || typeof entry.contentBase64 !== 'string') throw new Error('Invalid archive file');
        const reference = references.get(entry.storageKey);
        if (!reference) throw new Error('Archive file does not belong to a workspace record');
        references.delete(entry.storageKey);
        const bytes = Buffer.from(entry.contentBase64, 'base64');
        if (bytes.byteLength !== entry.sizeBytes || bytes.byteLength > MAX_SINGLE_FILE_BYTES) throw new Error('Invalid archive file size');
        const proofPrefix = `workspaces/${sourceId}/payment-proofs/`;
        let key = `workspaces/${sourceId}/restored/${randomUUID()}`;
        if (entry.storageKey.startsWith(mediaPrefix)) {
          if (reference.rows.some(({ row }) => row.sizeBytes !== bytes.length)) throw new Error('Incorrect media size in backup.');
          key = mediaPrefix + randomUUID();
        }
        if (entry.storageKey.startsWith(`workspaces/${sourceId}/reviews/`)) key = `workspaces/${sourceId}/reviews/${randomUUID()}`;
        if (entry.storageKey.startsWith(proofPrefix)) {
          const invoiceId = entry.storageKey.slice(proofPrefix.length).split('/')[0];
          if (!invoiceId || !(archive.tables.invoices ?? []).some(invoice => invoice.id === invoiceId)) {
            throw new Error('Archived payment proof is missing its invoice reference.');
          }
          key = `${proofPrefix}${invoiceId}/${randomUUID()}`;
        }
        const image = entry.storageKey.startsWith('logos/');
        if (image) {
          const favicon = entry.storageKey.includes('/favicon-');
          const detected = await brandImageType(bytes, favicon);
          if (!detected || detected.mime !== reference.mime) throw new Error('Invalid archived branding image.');
          const imageOwner = this.db ? sourceId : (opts.targetWorkspaceId ?? sourceId);
          key = `logos/${imageOwner}/${favicon ? 'favicon' : 'logo'}-${randomUUID()}.${detected.ext}`;
        }
        staged.push(key);
        await this.storage.putObject(key, bytes, reference.mime);
        for (const { row, field } of reference.rows) row[field] = image ? '/api/v1/public/' + key : key;
        filesRestored++;
      }

      // Imported metadata alone must not point at an arbitrary existing object.
      // Same-workspace restores can reuse scoped uploads; cross-workspace and fresh restores need embedded bytes.
      const embedded = new Set(staged);
      let unavailable = 0;
      if (opts.targetWorkspaceId !== sourceId) {
        for (const [key, ref] of references) {
          if (!key.startsWith('logos/')) continue;
          for (const { row, field } of ref.rows) row[field] = null;
          unavailable++;
        }
      }
      for (const descriptor of ARCHIVE_FILE_COLUMNS) {
        for (const row of archive.tables[descriptor.table] ?? []) {
          const key = row[descriptor.key];
          if (typeof key !== 'string' || !key || embedded.has(key)) continue;
          const scoped = key.startsWith(`workspaces/${sourceId}/`) || key.startsWith(`expense-receipts/${sourceId}/`);
          if (
            opts.targetWorkspaceId === sourceId &&
            scoped &&
            references.has(key) &&
            references.get(key)!.rows.some(reference => reference.row === row && reference.field === descriptor.key)
          )
            continue;
          row[descriptor.key] = descriptor.table === 'files' || descriptor.table === 'media_files' ? `${missingFilePrefix(sourceId)}${randomUUID()}` : null;
          unavailable++;
        }
      }
      if (unavailable) warnings.push(`${unavailable} attachment references had no usable file in the archive or original workspace.`);

      if (this.db) {
        await this.db.transaction(async tx => {
          await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${WORKSPACE_INITIALIZATION_LOCK}))`);
          await tx.execute(sql`select set_config('crm.accounting_skip_capture', 'on', true)`);
          const existingWorkspaces = await tx.select({ id: workspaces.id }).from(workspaces);
          const targetId = opts.targetWorkspaceId;
          let destinationSettings: Record<string, unknown> | undefined;
          if (!targetId && existingWorkspaces.length) throw new Error('CRM Studio is already initialized. Use an owner session.');
          if (targetId && !existingWorkspaces.some(row => row.id === targetId)) throw new Error('Target workspace is no longer available.');
          if (existingWorkspaces.some(row => row.id === sourceId && row.id !== targetId)) throw new Error('The archive belongs to another existing workspace.');
          if (targetId) {
            const [importLock] = await tx.execute<{ acquired: boolean }>(
              sql`select pg_try_advisory_xact_lock(hashtextextended(${perfexImportLockKey(targetId)}, 0)) as acquired`,
            );
            if (!importLock?.acquired) throw new Error('Wait for the current Perfex import to finish before restoring.');
            const [target] = await tx.select({ settings: workspaces.settingsJson }).from(workspaces).where(eq(workspaces.id, targetId)).for('update');
            destinationSettings = target?.settings;
            const { leaseUntil } = this.extractStoredSettings(target?.settings);
            if (leaseUntil && Date.parse(leaseUntil) > Date.now()) throw new Error('Wait for the current backup to finish before restoring.');
          }
          const retainedRuns = targetId ? await tx.select().from(backupRuns).where(eq(backupRuns.workspaceId, targetId)) : [];
          if (targetId) {
            await tx.delete(payments).where(eq(payments.workspaceId, targetId));
            await tx.delete(workspaces).where(eq(workspaces.id, targetId));
          }

          const replay = new Set<string>();
          for (const descTable of BACKUP_TABLES) {
            const rawRows = (archive.tables[descTable.name] ?? []).filter(
              row => descTable.name !== 'editor_drafts' || Date.parse(String(row.expiresAt)) > Date.now(),
            );
            if (rawRows.length === 0) {
              restoredCounts[descTable.name] = 0;
              continue;
            }
            const rowsToInsert =
              descTable.name === 'brokerage_outbox'
                ? outbox
                : rawRows.map((r, index) => {
                    if (descTable.name === 'brokerage_commissions') return commissions[index]!;
                    if (descTable.name === 'brokerage_transfers') return transfers[index]!;
                    if (descTable.name === 'brokerage_statements') return batches[index]!;
                    if (descTable.name === 'brokerage_corrections') return corrections[index]!;
                    if (descTable.name === 'brokerage_collections') return collections[index]!;
                    if (descTable.name === 'brokerage_records') return records[index]!;
                    if (descTable.name === 'brokerage_revisions') return revisions[index]!.row;
                    const row = reviveDatesForDrizzleRow(reencryptRow(descTable.name, r));
                    if (descTable.name === 'workspaces') {
                      const settings = restoreBackupS3(row.settingsJson as Record<string, unknown>, destinationSettings);
                      const merged = restorePrivacy(settings, sourceId === targetId ? destinationSettings : undefined);
                      if (destinationSettings?.demo) merged.demo = destinationSettings.demo;
                      row.settingsJson = merged;
                      for (const id of erasedIds(readPrivacy(merged))) replay.add(id);
                    }
                    // Never revive a public URL that may have been revoked since this snapshot.
                    if (descTable.name === 'media_files') row.publicToken = null;
                    if (descTable.name === 'recurring_invoices') {
                      row.lastGeneratedInvoiceId = null;
                      // A restored snapshot must never re-enable a withdrawn authorization.
                      row.renewalConsent = null;
                      // A snapshot may predate staff withdrawing a portal offer.
                      const state = row.subscriptionState as import('@crm-studio/shared').SubscriptionState | null;
                      if (state?.portalOffers) row.subscriptionState = { ...state, portalOffers: undefined, revision: state.revision + 1 };
                    }
                    return row;
                  });
            // Insert in batches of 200 to stay well under PostgreSQL parameter limits
            for (let i = 0; i < rowsToInsert.length; i += 200) {
              const batch = rowsToInsert.slice(i, i + 200);
              await tx.insert(descTable.table).values(batch);
            }
            restoredCounts[descTable.name] = rowsToInsert.length;
          }
          for (const recurring of archive.tables.recurring_invoices ?? []) {
            if (typeof recurring.id === 'string' && typeof recurring.lastGeneratedInvoiceId === 'string') {
              await tx
                .update(recurringInvoices)
                .set({ lastGeneratedInvoiceId: recurring.lastGeneratedInvoiceId })
                .where(and(eq(recurringInvoices.id, recurring.id), eq(recurringInvoices.workspaceId, sourceId)));
            }
          }
          if (retainedRuns.length) {
            const restoredUserIds = new Set((archive.tables.users ?? []).map(user => user.id));
            await tx.insert(backupRuns).values(
              retainedRuns.map(run => ({
                ...run,
                workspaceId: sourceId,
                createdById: restoredUserIds.has(run.createdById) ? run.createdById : null,
              })),
            );
          }
          // Reapply completed erasures before any restored contact can be read.
          for (const id of replay) await redactSubject(tx, sourceId, id);
          if (replay.size) warnings.push('Completed contact erasures were reapplied. Review external archives and linked systems before reopening access.');
          restoreCommitMayHaveSucceeded = true;
        });
      } else {
        await this.withCatalogLock(async () => {
          // Memory mode restore (supports restoring onto a fresh installation or overwriting in tests)
          const wsData = reencryptRow('workspaces', sourceWsRow);
          let targetWs = opts.targetWorkspaceId ? await this.authStore.getWorkspaceById(opts.targetWorkspaceId) : null;
          if (opts.targetWorkspaceId && !targetWs) throw new Error('Target workspace is no longer available.');
          if (!targetWs) {
            targetWs = await this.authStore.createWorkspace({
              restoredId: sourceId,
              name: String(wsData.name ?? 'Restored Workspace'),
              slug: String(wsData.slug ?? 'restored-workspace'),
              defaultCurrency: String(wsData.defaultCurrency ?? 'NGN'),
              timezone: String(wsData.timezone ?? 'UTC'),
              brandColor: String(wsData.brandColor ?? '#4b5bd6'),
              onlyIfEmpty: true,
            });
          }
          await this.authStore.updateWorkspaceSettings(targetWs.id, current => {
            const { leaseUntil } = this.extractStoredSettings(current);
            if (leaseUntil && Date.parse(leaseUntil) > Date.now()) throw new Error('Wait for the current backup to finish before restoring.');
            const merged = restorePrivacy(
              restoreBackupS3(wsData.settingsJson as Record<string, unknown>, current),
              sourceId === targetWs?.id ? current : undefined,
            );
            if (current.demo) merged.demo = current.demo;
            return merged;
          });
          resultWorkspaceId = targetWs.id;
          restoredCounts.workspaces = 1;

          const roleIdMap = new Map<string, string>();
          const existingRoles = await this.authStore.listRoles(targetWs.id);
          for (const rawRole of archive.tables.roles ?? []) {
            const key = String(rawRole.key ?? 'custom');
            const found = existingRoles.find(r => r.key === key);
            if (found) {
              await this.authStore.updateRole(found.id, {
                name: String(rawRole.name ?? found.name),
                description: String(rawRole.description ?? ''),
                permissions: Array.isArray(rawRole.permissions) ? (rawRole.permissions as string[]) : [],
              });
              roleIdMap.set(String(rawRole.id), found.id);
            } else {
              const created = await this.authStore.createRole({
                workspaceId: targetWs.id,
                key,
                name: String(rawRole.name ?? key),
                description: String(rawRole.description ?? ''),
                permissions: Array.isArray(rawRole.permissions) ? (rawRole.permissions as string[]) : [],
                isSystem: Boolean(rawRole.isSystem),
              });
              roleIdMap.set(String(rawRole.id), created.id);
            }
          }
          restoredCounts.roles = (archive.tables.roles ?? []).length;

          const userIds = new Map<string, string>();
          let usersRestored = 0;
          for (const rawUser of archive.tables.users ?? []) {
            const u = reencryptRow('users', rawUser);
            const email = String(u.email ?? '').toLowerCase();
            if (!email) continue;
            const mappedRoleId = roleIdMap.get(String(u.roleId)) ?? (await this.authStore.listRoles(targetWs.id))[0]?.id;
            if (!mappedRoleId) continue;
            const existingUser = await this.authStore.getUserByEmail(email);
            if (existingUser) {
              userIds.set(String(u.id), existingUser.id);
              await this.authStore.updateUser(existingUser.id, {
                name: String(u.name ?? existingUser.name),
                title: String(u.title ?? ''),
                roleId: mappedRoleId,
                passwordHash: String(u.passwordHash ?? existingUser.passwordHash),
                totpSecretEnc: (u.totpSecretEnc as string | null) ?? null,
                totpEnabled: Boolean(u.totpEnabled),
              });
            } else {
              const created = await this.authStore.createUser({
                workspaceId: targetWs.id,
                roleId: mappedRoleId,
                email,
                passwordHash: String(u.passwordHash ?? ''),
                name: String(u.name ?? email),
                title: String(u.title ?? ''),
                avatarColor: String(u.avatarColor ?? '#4b5bd6'),
                timezone: String(u.timezone ?? 'UTC'),
                status: String(u.status ?? 'active'),
              });
              userIds.set(String(u.id), created.id);
            }
            usersRestored += 1;
          }
          restoredCounts.users = usersRestored;
          // Memory restore allocates new staff/role IDs. Never match by display name.
          if (financial) {
            const remap = (id: string) => userIds.get(id) ?? id;
            const remapStatement = (s: StatementRecord) => ({
              ...s,
              workspaceId: resultWorkspaceId,
              importedBy: remap(s.importedBy),
              history: s.history.map(r => ({ ...r, actorId: remap(r.actorId) })),
            });
            restoredCounts.brokerage_outbox = outbox.length;
            financial.brokerage.outbox = outbox
              .map(row => ({ ...row, workspaceId: resultWorkspaceId, actorId: row.actorId ? remap(row.actorId) : null }))
              .sort((a, b) => b.revision - a.revision);
            financial.brokerage.batches = batches.map(row => ({
              ...row,
              workspaceId: resultWorkspaceId,
              snapshotEnc: row.snapshotEnc ? encryptSecret(JSON.stringify(remapStatement(openBatch(row, this.encryptionKey))), this.encryptionKey) : null,
            }));
            const statements = new Map(
              (archive.tables.bank_statements ?? []).map(raw => {
                const s = remapStatement(raw as StatementRecord);
                return [s.id, s];
              }),
            );
            const periodRecords = ((archive.tables.accounting_period_decisions ?? []) as unknown as PeriodWrite[])
              .map(({ decision, snapshot }) => {
                if (snapshot?.client) {
                  for (const item of [...snapshot.client.obligations, ...snapshot.client.exceptions]) item.ownerId = remap(item.ownerId);
                  for (const item of snapshot.client.signed) item.actorId = remap(item.actorId);
                }
                return { decision: { ...decision, actorId: remap(decision.actorId) }, snapshot };
              })
              .sort((a, b) => b.decision.revision - a.decision.revision);
            Object.assign(financial, { statements, periodRecords });
            financial.brokerage.commissions = commissions.map(row => ({
              ...row,
              workspaceId: resultWorkspaceId,
              actorId: userIds.get(row.actorId) ?? row.actorId,
            }));
            const bankHashes = new Map<string, string>();
            financial.brokerage.corrections = corrections
              .sort((a, b) => b.revision - a.revision)
              .map(row => {
                if (row.snapshotEnc && sourceId !== resultWorkspaceId) {
                  const data = readCorrection(row, this.encryptionKey);
                  if ('bank' in data) bankHashes.set(bankEvidence(sourceId, data.bank.reference), bankEvidence(resultWorkspaceId, data.bank.reference));
                }
                return { ...row, workspaceId: resultWorkspaceId, actorId: userIds.get(row.actorId) ?? row.actorId };
              });
            financial.brokerage.transfers = transfers
              .sort((a, b) => b.revision - a.revision)
              .map(row => {
                if (row.snapshotEnc && row.bankHash && sourceId !== resultWorkspaceId) {
                  const data = readTransfer(row, this.encryptionKey);
                  if (data.action !== 'confirm') throw new Error('Missing transfer evidence.');
                  const hash = bankEvidence(resultWorkspaceId, data.bank.reference);
                  row.allocations.forEach(({ policyId }, i) =>
                    bankHashes.set(allocationEvidence(row.bankHash!, policyId, i), allocationEvidence(hash, policyId, i)),
                  );
                  row.bankHash = hash;
                }
                return { ...row, workspaceId: resultWorkspaceId, actorId: userIds.get(row.actorId) ?? row.actorId };
              });
            financial.brokerage.collections = collections
              .sort((a, b) => b.revision - a.revision)
              .map(row => {
                if (row.snapshotEnc) {
                  const data = readCollection(row, this.encryptionKey);
                  // Overwriting a different memory workspace changes the scope
                  // of both the proof reservation and its verified movement.
                  if (row.bankHash && sourceId !== resultWorkspaceId) {
                    const hash = bankEvidence(resultWorkspaceId, data.bank.reference);
                    bankHashes.set(row.bankHash, hash);
                    row.bankHash = hash;
                  }
                  data.ownerId = userIds.get(data.ownerId) ?? data.ownerId;
                  data.escalateToId = userIds.get(data.escalateToId) ?? data.escalateToId;
                  row.snapshotEnc = encryptSecret(JSON.stringify(data), this.encryptionKey);
                }
                return { ...row, workspaceId: resultWorkspaceId, actorId: userIds.get(row.actorId) ?? row.actorId };
              });
            for (const e of financial.brokerage.events) {
              e.actorId = userIds.get(e.actorId) ?? e.actorId;
              e.evidenceHash = bankHashes.get(e.evidenceHash) ?? e.evidenceHash;
            }
            for (const j of financial.journals.values()) {
              if (j.createdById) j.createdById = userIds.get(j.createdById) ?? j.createdById;
              if (j.postedById) j.postedById = userIds.get(j.postedById) ?? j.postedById;
            }
            for (const row of [
              financial.settings,
              ...financial.accounts.values(),
              ...financial.journals.values(),
              ...(financial.brokerage.book ? [financial.brokerage.book] : []),
              ...financial.brokerage.events,
              ...financial.brokerage.deliveries,
            ])
              row.workspaceId = resultWorkspaceId;
            for (const name of [
              'brokerage_books',
              'brokerage_events',
              'brokerage_deliveries',
              'brokerage_collections',
              'brokerage_commissions',
              'brokerage_transfers',
              'brokerage_corrections',
              'brokerage_statements',
              'bank_statements',
              'accounting_period_decisions',
              'accounting_settings',
              'accounting_accounts',
              'accounting_journals',
            ])
              restoredCounts[name] = archive.tables[name]?.length ?? 0;
          }
          if (records.length) {
            const ids = new Set(records.flatMap(r => (r.customerId ? [r.customerId] : [])));
            await this.memoryBrokerage?.crm?.restorePolicyCustomers(targetWs.id, ids, userIds, archive.tables.customers ?? [], archive.tables.contacts ?? []);
            restoredCounts.brokerage_records = records.length;
          }
          await this.memoryBrokerage?.restore(
            targetWs.id,
            revisions.map(({ row, snapshot }) => {
              const grants = snapshot.grants.map(g => ({ ...g, userId: userIds.get(g.userId) ?? g.userId, roleId: roleIdMap.get(g.roleId) ?? g.roleId }));
              const snapshotEnc = row.snapshotEnc ? encryptSecret(JSON.stringify({ ...snapshot, grants }), this.encryptionKey) : null;
              return { ...row, workspaceId: resultWorkspaceId, actorId: userIds.get(row.actorId) ?? row.actorId, snapshotEnc };
            }),
            financial,
            records.map(r => ({ ...r, workspaceId: targetWs.id, actorId: userIds.get(r.actorId) ?? r.actorId })),
          );
          if (revisions.length) restoredCounts.brokerage_revisions = revisions.length;
        });
      }
    } catch (error) {
      if (!restoreCommitMayHaveSucceeded) await Promise.allSettled(staged.map(key => this.storage.deleteObject(key)));
      throw error;
    }

    const totalRowsRestored = Object.values(restoredCounts).reduce((sum, n) => sum + n, 0);
    return {
      restored: true,
      workspaceId: resultWorkspaceId,
      workspaceName: String(sourceWsRow.name ?? 'CRM Studio'),
      tableCounts: restoredCounts,
      totalRowsRestored,
      filesRestored,
      secretsReencrypted: secretsCounter.count,
      warnings,
    };
  }

  /** Called by the background scheduler (worker) to trigger due scheduled backups and enforce retention. */
  async runDueScheduledBackups(now = new Date()): Promise<{ checked: number; triggered: number; failed: number }> {
    const wsList = this.db
      ? await this.db.select().from(workspaces)
      : [await this.authStore.getFirstWorkspace()].filter((w): w is NonNullable<typeof w> => Boolean(w));
    let triggered = 0;
    let failed = 0;

    for (const ws of wsList) {
      const cfg = this.extractStoredSettings(ws.settingsJson as Record<string, unknown> | undefined);
      if (!cfg.enabled) continue;
      const nextMs = cfg.nextRunAt ? Date.parse(cfg.nextRunAt) : 0;
      if (cfg.nextRunAt && Number.isFinite(nextMs) && nextMs > now.getTime()) continue;
      try {
        await this.createBackup(ws.id, { trigger: 'scheduled', createdById: null });
        triggered += 1;
      } catch (error) {
        if (!(error instanceof BackupLeaseUnavailable)) failed += 1;
      }
    }

    return { checked: wsList.length, triggered, failed };
  }
}

import { createHash, randomUUID } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  activityLogs,
  and,
  automationRules,
  automationRuns,
  backupRuns,
  billingReminders,
  campaignRecipients,
  campaignSenderProfiles,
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
  expenseCategories,
  expenses,
  files,
  inArray,
  invoices,
  kbArticles,
  kbArticleVotes,
  kbCategories,
  leadPipelines,
  leads,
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
  projects,
  proposals,
  proposalTemplates,
  recurringInvoices,
  roles,
  savedViews,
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
  BackupFrequency,
  BackupRestoreResultDto,
  BackupRunDto,
  BackupSettingsDto,
  BackupValidationResultDto,
} from '@crm-studio/shared';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import type { AuthService } from './auth-service.js';
import type { AuthStore } from './auth-store.js';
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
const MAX_SINGLE_FILE_BYTES = 15 * 1024 * 1024;
const MAX_TOTAL_FILES_BYTES = 100 * 1024 * 1024;

// Encrypted fields mapped by table name
const ENCRYPTED_COLUMNS: Record<string, string[]> = {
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
  { name: 'tasks', table: tasks, scope: 'workspace_id' },
  { name: 'subtasks', table: subtasks, scope: 'workspace_id' },
  { name: 'task_comments', table: taskComments, scope: 'workspace_id' },
  { name: 'task_dependencies', table: taskDependencies, scope: 'workspace_id' },
  { name: 'saved_views', table: savedViews, scope: 'workspace_id' },
  { name: 'files', table: files, scope: 'workspace_id' },
  { name: 'leads', table: leads, scope: 'workspace_id' },
  { name: 'web_to_lead_forms', table: webToLeadForms, scope: 'workspace_id' },
  { name: 'expense_categories', table: expenseCategories, scope: 'workspace_id' },
  { name: 'document_numbering_configs', table: documentNumberingConfigs, scope: 'workspace_id' },
  { name: 'tax_rates', table: taxRates, scope: 'workspace_id' },
  { name: 'workspace_currencies', table: workspaceCurrencies, scope: 'workspace_id' },
  { name: 'catalog_items', table: catalogItems, scope: 'workspace_id' },
  { name: 'estimates', table: estimates, scope: 'workspace_id' },
  { name: 'invoices', table: invoices, scope: 'workspace_id' },
  { name: 'credit_notes', table: creditNotes, scope: 'workspace_id' },
  { name: 'document_line_items', table: documentLineItems, scope: 'workspace_id' },
  { name: 'credit_allocations', table: creditAllocations, scope: 'workspace_id' },
  { name: 'credit_refunds', table: creditRefunds, scope: 'workspace_id' },
  { name: 'recurring_invoices', table: recurringInvoices, scope: 'workspace_id' },
  { name: 'document_comments', table: documentComments, scope: 'workspace_id' },
  { name: 'billing_reminders', table: billingReminders, scope: 'workspace_id' },
  { name: 'time_entries', table: timeEntries, scope: 'workspace_id' },
  { name: 'expenses', table: expenses, scope: 'workspace_id' },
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
  { name: 'activity_logs', table: activityLogs, scope: 'workspace_id' },
  { name: 'webhook_endpoints', table: webhookEndpoints, scope: 'workspace_id' },
  { name: 'webhook_deliveries', table: webhookDeliveries, scope: 'workspace_id' },
  { name: 'automation_rules', table: automationRules, scope: 'workspace_id' },
  { name: 'automation_runs', table: automationRuns, scope: 'workspace_id' },
  { name: 'migration_jobs', table: migrationJobs, scope: 'workspace_id' },
  { name: 'migration_id_maps', table: migrationIdMaps, scope: 'workspace_id' },
  { name: 'campaign_sender_profiles', table: campaignSenderProfiles, scope: 'workspace_id' },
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

function reviveDatesForDrizzleRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (typeof v === 'string' && ISO_DATE_TIME_RE.test(v) && (k.endsWith('At') || k === 'expiresAt' || k === 'createdAt' || k === 'updatedAt')) {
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

function transformWorkspaceSettingsSecrets(
  settingsJson: Record<string, unknown> | undefined,
  mode: 'export_portable' | 'export_strip' | 'import_portable',
  sourceKey: string,
  targetKey: string,
  counter: { count: number },
): Record<string, unknown> {
  if (!settingsJson || typeof settingsJson !== 'object') return {};
  const clone = JSON.parse(JSON.stringify(settingsJson)) as Record<string, unknown>;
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
  const backupObj = clone.backup as Record<string, unknown> | undefined;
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

function computeArchiveChecksum(tables: Record<string, Array<Record<string, unknown>>>, filesArr: BackupArchiveFileEntry[]): string {
  const payload = JSON.stringify({ tables, files: filesArr });
  return createHash('sha256').update(payload, 'utf8').digest('hex');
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
  if (!parsed.tables || typeof parsed.tables !== 'object') {
    throw new Error('Backup archive is missing table data.');
  }
  if (!Array.isArray(parsed.files)) {
    parsed.files = [];
  }
  return parsed;
}

export class BackupService {
  private readonly memoryRuns: BackupRunDto[] = [];

  constructor(
    private readonly db: DbClient | undefined,
    private readonly authStore: AuthStore,
    private readonly authService: AuthService,
    private readonly storage: StorageService,
    private readonly encryptionKey: string,
    private readonly webhookDispatcher?: WebhookDispatcher,
  ) {}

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

  private toSettingsDto(stored: StoredBackupSettings): BackupSettingsDto {
    return {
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
      lastError: stored.lastError ?? null,
    };
  }

  async getSettings(workspaceId: string): Promise<BackupSettingsDto> {
    const ws = await this.authStore.getWorkspaceById(workspaceId);
    const stored = this.extractStoredSettings(ws?.settingsJson as Record<string, unknown> | undefined);
    return this.toSettingsDto(stored);
  }

  async updateSettings(
    workspaceId: string,
    input: {
      enabled: boolean;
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
    let resultStored = DEFAULT_BACKUP_SETTINGS;
    await this.authService.updateWorkspaceSettings(workspaceId, current => {
      const prev = this.extractStoredSettings(current);
      const nextPassphraseEnc =
        input.migrationPassphrase !== undefined
          ? input.migrationPassphrase.trim()
            ? encryptSecret(input.migrationPassphrase.trim(), this.encryptionKey)
            : null
          : (prev.migrationPassphraseEnc ?? null);

      const next: StoredBackupSettings = {
        ...prev,
        enabled: input.enabled,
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
      resultStored = next;
      return { ...current, backup: next };
    });
    return this.toSettingsDto(resultStored);
  }

  async listRuns(workspaceId: string): Promise<BackupRunDto[]> {
    if (this.db) {
      const rows = await this.db.select().from(backupRuns).where(eq(backupRuns.workspaceId, workspaceId)).orderBy(desc(backupRuns.createdAt)).limit(100);
      return rows.map(r => ({
        id: r.id,
        workspaceId: r.workspaceId,
        trigger: r.trigger as 'manual' | 'scheduled',
        status: r.status as 'running' | 'completed' | 'failed',
        fileName: r.fileName,
        storageKey: r.storageKey,
        sizeBytes: r.sizeBytes,
        checksumSha256: r.checksumSha256,
        includeFiles: r.includeFiles,
        includeSecrets: r.includeSecrets,
        portableEncrypted: r.portableEncrypted,
        tableCounts: (r.tableCountsJson ?? {}) as Record<string, number>,
        filesCount: r.filesCount,
        errorMessage: r.errorMessage ?? null,
        createdById: r.createdById ?? null,
        createdAt: r.createdAt.toISOString(),
        completedAt: r.completedAt ? r.completedAt.toISOString() : null,
      }));
    }
    return this.memoryRuns.filter(r => r.workspaceId === workspaceId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getRunArchive(workspaceId: string, runId: string): Promise<{ run: BackupRunDto; bytes: Uint8Array } | null> {
    const runs = await this.listRuns(workspaceId);
    const run = runs.find(r => r.id === runId);
    if (!run) return null;
    const bytes = await this.storage.getObject(run.storageKey);
    if (!bytes) return null;
    return { run, bytes };
  }

  async deleteRun(workspaceId: string, runId: string): Promise<boolean> {
    const runs = await this.listRuns(workspaceId);
    const run = runs.find(r => r.id === runId);
    if (!run) return false;
    await this.storage.deleteObject(run.storageKey).catch(() => false);
    if (this.db) {
      await this.db.delete(backupRuns).where(and(eq(backupRuns.workspaceId, workspaceId), eq(backupRuns.id, runId)));
    } else {
      const idx = this.memoryRuns.findIndex(r => r.workspaceId === workspaceId && r.id === runId);
      if (idx >= 0) this.memoryRuns.splice(idx, 1);
    }
    return true;
  }

  async createBackup(
    workspaceId: string,
    opts: {
      trigger: 'manual' | 'scheduled';
      createdById?: string | null;
      includeFiles?: boolean;
      includeSecrets?: boolean;
      migrationPassphrase?: string;
    },
  ): Promise<BackupRunDto> {
    const ws = await this.authStore.getWorkspaceById(workspaceId);
    if (!ws) throw new Error('Workspace not found');

    const storedSettings = this.extractStoredSettings(ws.settingsJson as Record<string, unknown> | undefined);
    const includeFiles = opts.includeFiles ?? storedSettings.includeFiles;
    const includeSecrets = opts.includeSecrets ?? storedSettings.includeSecrets;
    let passphrase = opts.migrationPassphrase?.trim() || '';
    if (!passphrase && storedSettings.migrationPassphraseEnc) {
      try {
        passphrase = decryptSecret(storedSettings.migrationPassphraseEnc, this.encryptionKey);
      } catch {
        passphrase = '';
      }
    }

    const runId = randomUUID();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safeSlug = ws.slug.replace(/[^a-z0-9_-]/gi, '-').slice(0, 40) || 'workspace';
    const fileName = `crm-studio-${safeSlug}-${stamp}.crmbackup.json.gz`;
    const storageKey = `backups/${workspaceId}/${fileName}`;
    const secretsMode: BackupArchiveManifest['secretsMode'] = !includeSecrets ? 'excluded' : passphrase ? 'passphrase_aes256gcm' : 'raw_encrypted';

    try {
      const tablesData: Record<string, Array<Record<string, unknown>>> = {};
      const tableCounts: Record<string, number> = {};
      const fileEntries: BackupArchiveFileEntry[] = [];
      const secretCounter = { count: 0 };

      if (this.db) {
        const teamIds = (await this.db.select({ id: teams.id }).from(teams).where(eq(teams.workspaceId, workspaceId))).map(r => r.id);
        const projectIds = (await this.db.select({ id: projects.id }).from(projects).where(eq(projects.workspaceId, workspaceId))).map(r => r.id);
        const taskIds = (await this.db.select({ id: tasks.id }).from(tasks).where(eq(tasks.workspaceId, workspaceId))).map(r => r.id);

        for (const descTable of BACKUP_TABLES) {
          let rows: Record<string, unknown>[] = [];
          if (descTable.scope === 'workspace_self') {
            rows = (await this.db.select().from(descTable.table).where(eq(descTable.table.id, workspaceId))) as Record<string, unknown>[];
          } else if (descTable.scope === 'workspace_id') {
            rows = (await this.db.select().from(descTable.table).where(eq(descTable.table.workspaceId, workspaceId))) as Record<string, unknown>[];
          } else if (descTable.scope === 'team_id') {
            rows = teamIds.length
              ? ((await this.db.select().from(descTable.table).where(inArray(descTable.table.teamId, teamIds))) as Record<string, unknown>[])
              : [];
          } else if (descTable.scope === 'project_id') {
            rows = projectIds.length
              ? ((await this.db.select().from(descTable.table).where(inArray(descTable.table.projectId, projectIds))) as Record<string, unknown>[])
              : [];
          } else if (descTable.scope === 'task_id') {
            rows = taskIds.length
              ? ((await this.db.select().from(descTable.table).where(inArray(descTable.table.taskId, taskIds))) as Record<string, unknown>[])
              : [];
          }

          const encCols = ENCRYPTED_COLUMNS[descTable.name] ?? [];
          const processed = rows.map(rawRow => {
            const row = serializeRow(rawRow);
            if (descTable.name === 'workspaces') {
              row.settingsJson = transformWorkspaceSettingsSecrets(
                row.settingsJson as Record<string, unknown>,
                !includeSecrets ? 'export_strip' : passphrase ? 'export_portable' : 'export_strip',
                this.encryptionKey,
                passphrase || this.encryptionKey,
                secretCounter,
              );
              if (includeSecrets && !passphrase) {
                // Keep original raw encrypted workspace settings when no passphrase supplied
                row.settingsJson = rawRow.settingsJson;
              }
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

        if (includeFiles) {
          const storageKeys = new Set<string>();
          for (const f of tablesData.files ?? []) {
            if (typeof f.storageKey === 'string' && f.storageKey) storageKeys.add(f.storageKey);
          }
          for (const p of tablesData.payments ?? []) {
            if (typeof p.proofFileKey === 'string' && p.proofFileKey) storageKeys.add(p.proofFileKey);
          }
          let totalFileBytes = 0;
          for (const key of storageKeys) {
            const bytes = await this.storage.getObject(key).catch(() => null);
            if (!bytes) continue;
            if (bytes.byteLength > MAX_SINGLE_FILE_BYTES || totalFileBytes + bytes.byteLength > MAX_TOTAL_FILES_BYTES) continue;
            totalFileBytes += bytes.byteLength;
            fileEntries.push({
              storageKey: key,
              mimeType: 'application/octet-stream',
              sizeBytes: bytes.byteLength,
              contentBase64: Buffer.from(bytes).toString('base64'),
            });
          }
        }
      } else {
        // Memory mode backup (for unit/integration tests without live Postgres)
        const [wsRoles, wsUsers] = await Promise.all([this.authStore.listRoles(workspaceId), this.authStore.listUsers(workspaceId)]);
        const wsRow = serializeRow(ws as unknown as Record<string, unknown>);
        if (!includeSecrets) {
          wsRow.settingsJson = transformWorkspaceSettingsSecrets(
            wsRow.settingsJson as Record<string, unknown>,
            'export_strip',
            this.encryptionKey,
            this.encryptionKey,
            secretCounter,
          );
        } else if (passphrase) {
          wsRow.settingsJson = transformWorkspaceSettingsSecrets(
            wsRow.settingsJson as Record<string, unknown>,
            'export_portable',
            this.encryptionKey,
            passphrase,
            secretCounter,
          );
        }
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
        tableCounts.workspaces = tablesData.workspaces.length;
        tableCounts.roles = tablesData.roles.length;
        tableCounts.users = tablesData.users.length;
      }

      const totalRows = Object.values(tableCounts).reduce((sum, n) => sum + n, 0);
      const checksumSha256 = computeArchiveChecksum(tablesData, fileEntries);
      const now = new Date();
      const manifest: BackupArchiveManifest = {
        format: 'crm-studio-backup/v1',
        appVersion: '1.0.0',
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
        checksumSha256,
      };

      const archivePayload: BackupArchivePayload = {
        manifest,
        tables: tablesData,
        files: fileEntries,
      };

      const compressed = gzipSync(Buffer.from(JSON.stringify(archivePayload), 'utf8'));
      await this.storage.putObject(storageKey, new Uint8Array(compressed), 'application/gzip');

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
        completedAt: now.toISOString(),
      };

      if (this.db) {
        await this.db.insert(backupRuns).values({
          id: runId,
          workspaceId,
          createdById: opts.createdById ?? null,
          trigger: opts.trigger,
          status: 'completed',
          fileName,
          storageKey,
          sizeBytes: compressed.byteLength,
          checksumSha256,
          includeFiles,
          includeSecrets,
          portableEncrypted: runDto.portableEncrypted,
          tableCountsJson: tableCounts,
          filesCount: fileEntries.length,
          completedAt: now,
          createdAt: now,
        });
      } else {
        this.memoryRuns.unshift(runDto);
      }

      await this.authService.updateWorkspaceSettings(workspaceId, current => {
        const prev = this.extractStoredSettings(current);
        return {
          ...current,
          backup: {
            ...prev,
            lastRunAt: now.toISOString(),
            nextRunAt: computeNextBackupRunAt(prev, now),
            lastStatus: 'succeeded',
            lastError: null,
          },
        };
      });

      await this.enforceRetention(workspaceId, storedSettings);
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
      const errMsg = err instanceof Error ? err.message : String(err);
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
        errorMessage: errMsg,
        createdById: opts.createdById ?? null,
        createdAt: now.toISOString(),
        completedAt: now.toISOString(),
      };
      if (this.db) {
        await this.db
          .insert(backupRuns)
          .values({
            id: runId,
            workspaceId,
            createdById: opts.createdById ?? null,
            trigger: opts.trigger,
            status: 'failed',
            fileName,
            storageKey,
            sizeBytes: 0,
            checksumSha256: '',
            includeFiles,
            includeSecrets,
            portableEncrypted: false,
            tableCountsJson: {},
            filesCount: 0,
            errorMessage: errMsg,
            completedAt: now,
            createdAt: now,
          })
          .catch(() => {});
      } else {
        this.memoryRuns.unshift(failedRun);
      }
      await this.authService
        .updateWorkspaceSettings(workspaceId, current => {
          const prev = this.extractStoredSettings(current);
          return {
            ...current,
            backup: {
              ...prev,
              lastRunAt: now.toISOString(),
              nextRunAt: computeNextBackupRunAt(prev, now),
              lastStatus: 'failed',
              lastError: errMsg,
            },
          };
        })
        .catch(() => {});
      throw err;
    }
  }

  async enforceRetention(workspaceId: string, settings?: StoredBackupSettings): Promise<{ deletedCount: number }> {
    const ws = await this.authStore.getWorkspaceById(workspaceId);
    const cfg = settings ?? this.extractStoredSettings(ws?.settingsJson as Record<string, unknown> | undefined);
    const runs = (await this.listRuns(workspaceId)).filter(r => r.status === 'completed');
    const cutoffMs = Date.now() - cfg.retentionDays * 24 * 60 * 60 * 1000;

    let deletedCount = 0;
    for (let i = 0; i < runs.length; i++) {
      const run = runs[i]!;
      const createdMs = Date.parse(run.createdAt);
      const exceedsCount = i >= cfg.retentionCount;
      const exceedsAge = Number.isFinite(createdMs) && createdMs < cutoffMs && i > 0; // always keep at least 1 newest backup
      if (exceedsCount || exceedsAge) {
        const ok = await this.deleteRun(workspaceId, run.id);
        if (ok) deletedCount += 1;
      }
    }
    return { deletedCount };
  }

  validateArchive(rawBytes: Uint8Array, migrationPassphrase?: string): BackupValidationResultDto {
    const archive = parseArchiveBytes(rawBytes);
    const actualChecksum = computeArchiveChecksum(archive.tables, archive.files);
    const checksumMatched = actualChecksum === archive.manifest.checksumSha256;
    const requiresPassphrase = archive.manifest.secretsMode === 'passphrase_aes256gcm';
    const warnings: string[] = [];

    if (!checksumMatched) {
      warnings.push('Archive SHA-256 checksum does not match manifest. The file may be corrupted or modified.');
    }

    let passphraseValid: boolean | null = null;
    if (requiresPassphrase) {
      const sample = this.findFirstPortableSecret(archive.tables);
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
    if (!sourceWsRow || typeof sourceWsRow.id !== 'string') {
      throw new Error('Backup archive does not contain a valid workspace record.');
    }

    const passphrase = opts.migrationPassphrase?.trim() || '';
    const secretsCounter = { count: 0 };
    const warnings: string[] = [...validation.warnings];
    const restoredCounts: Record<string, number> = {};

    const reencryptRow = (tableName: string, rawRow: Record<string, unknown>): Record<string, unknown> => {
      const row = { ...rawRow };
      if (tableName === 'workspaces' && passphrase) {
        row.settingsJson = transformWorkspaceSettingsSecrets(
          row.settingsJson as Record<string, unknown>,
          'import_portable',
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

    if (this.db) {
      await this.db.transaction(async tx => {
        // Delete existing workspace(s) cleanly when migrating into a target installation so UUIDs & slugs never collide
        const existingWorkspaces = await tx.select({ id: workspaces.id }).from(workspaces);
        const idsToReplace = new Set<string>([sourceWsRow.id as string]);
        if (opts.targetWorkspaceId) idsToReplace.add(opts.targetWorkspaceId);
        // Single-deployment CRM: if restoring an entire workspace migration, replace existing workspace row(s)
        for (const existing of existingWorkspaces) {
          idsToReplace.add(existing.id);
        }
        for (const wsId of idsToReplace) {
          await tx.delete(workspaces).where(eq(workspaces.id, wsId));
        }

        for (const descTable of BACKUP_TABLES) {
          const rawRows = archive.tables[descTable.name] ?? [];
          if (rawRows.length === 0) {
            restoredCounts[descTable.name] = 0;
            continue;
          }
          const rowsToInsert = rawRows.map(r => reviveDatesForDrizzleRow(reencryptRow(descTable.name, r)));
          // Insert in batches of 200 to stay well under PostgreSQL parameter limits
          for (let i = 0; i < rowsToInsert.length; i += 200) {
            const batch = rowsToInsert.slice(i, i + 200);
            await tx.insert(descTable.table).values(batch).onConflictDoNothing();
          }
          restoredCounts[descTable.name] = rowsToInsert.length;
        }
      });
    } else {
      // Memory mode restore (supports restoring onto a fresh installation or overwriting in tests)
      const wsData = reencryptRow('workspaces', sourceWsRow);
      let targetWs = await this.authStore.getFirstWorkspace();
      if (!targetWs) {
        targetWs = await this.authStore.createWorkspace({
          name: String(wsData.name ?? 'Restored Workspace'),
          slug: String(wsData.slug ?? 'restored-workspace'),
          defaultCurrency: String(wsData.defaultCurrency ?? 'NGN'),
          timezone: String(wsData.timezone ?? 'UTC'),
          brandColor: String(wsData.brandColor ?? '#4b5bd6'),
        });
      }
      if (wsData.settingsJson && typeof wsData.settingsJson === 'object') {
        await this.authStore.updateWorkspaceSettings(targetWs.id, () => wsData.settingsJson as Record<string, unknown>);
      }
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

      let usersRestored = 0;
      for (const rawUser of archive.tables.users ?? []) {
        const u = reencryptRow('users', rawUser);
        const email = String(u.email ?? '').toLowerCase();
        if (!email) continue;
        const mappedRoleId = roleIdMap.get(String(u.roleId)) ?? (await this.authStore.listRoles(targetWs.id))[0]?.id;
        if (!mappedRoleId) continue;
        const existingUser = await this.authStore.getUserByEmail(email);
        if (existingUser) {
          await this.authStore.updateUser(existingUser.id, {
            name: String(u.name ?? existingUser.name),
            title: String(u.title ?? ''),
            roleId: mappedRoleId,
            passwordHash: String(u.passwordHash ?? existingUser.passwordHash),
            totpSecretEnc: (u.totpSecretEnc as string | null) ?? null,
            totpEnabled: Boolean(u.totpEnabled),
          });
        } else {
          await this.authStore.createUser({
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
        }
        usersRestored += 1;
      }
      restoredCounts.users = usersRestored;
    }

    let filesRestored = 0;
    for (const fileEntry of archive.files) {
      if (!fileEntry.storageKey || !fileEntry.contentBase64) continue;
      const bytes = new Uint8Array(Buffer.from(fileEntry.contentBase64, 'base64'));
      await this.storage.putObject(fileEntry.storageKey, bytes, fileEntry.mimeType || 'application/octet-stream');
      filesRestored += 1;
    }

    const totalRowsRestored = Object.values(restoredCounts).reduce((sum, n) => sum + n, 0);
    return {
      restored: true,
      workspaceId: String(sourceWsRow.id),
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
      } catch {
        failed += 1;
      }
    }

    return { checked: wsList.length, triggered, failed };
  }
}

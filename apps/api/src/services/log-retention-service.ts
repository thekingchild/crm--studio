import { gzipSync } from 'node:zlib';
import {
  activityLogs,
  and,
  automationRuns,
  billingReminders,
  desc,
  eq,
  idempotencyKeys,
  lt,
  notificationDeliveryLogs,
  notifications,
  passwordResetTokens,
  portalMagicLinks,
  portalSessions,
  sessions,
  sql,
  users,
  webhookDeliveries,
  workspaces,
  type DbClient,
} from '@crm-studio/db';
import {
  LOG_RETENTION_CATEGORIES,
  normalizeLogRetentionPolicy,
  type LogCategoryStatsDto,
  type LogCleanupResultDto,
  type LogOverviewDto,
  type LogRetentionCategory,
  type LogRetentionPolicyDto,
} from '@crm-studio/shared';
import { PRIVATE_AUTH_EMAIL_EVENTS } from './notification-store.js';
import type { PlatformStore } from './platform-store.js';

export interface ActivityLogListItem {
  id: string;
  actorId: string | null;
  actorName: string;
  actorType: string;
  verb: string;
  entityType: string;
  entityId: string | null;
  projectId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface ActivityLogQuery {
  page: number;
  pageSize: number;
  search?: string;
  actorType?: string;
  entityType?: string;
  from?: string;
  to?: string;
  includeSecurityAudit?: boolean;
}

const SENSITIVE_AUDIT_VERB_PREFIXES = ['portal.impersonation_', 'api_key.', 'auth.', 'logs.', 'backup.', 'role.', 'member.'];

function isSensitiveAuditVerb(verb: string): boolean {
  const lower = verb.toLowerCase();
  return SENSITIVE_AUDIT_VERB_PREFIXES.some(prefix => lower.startsWith(prefix));
}

export interface LogRetentionService {
  getPolicy(workspaceId: string): Promise<LogRetentionPolicyDto>;
  updatePolicy(workspaceId: string, patch: Partial<LogRetentionPolicyDto>): Promise<LogRetentionPolicyDto>;
  getOverview(workspaceId: string): Promise<LogOverviewDto>;
  runCleanup(workspaceId: string, opts?: { dryRun?: boolean; categories?: LogRetentionCategory[] }): Promise<LogCleanupResultDto>;
  runScheduledForAllWorkspaces(): Promise<{ workspacesChecked: number; totalDeleted: number }>;
  exportCategoryArchive(
    workspaceId: string,
    category: LogRetentionCategory,
    olderThanDays?: number,
  ): Promise<{ filename: string; bytes: Buffer; rowCount: number }>;
  listActivityLogs(
    workspaceId: string,
    query: ActivityLogQuery,
  ): Promise<{ items: ActivityLogListItem[]; total: number; page: number; pageSize: number; totalPages: number }>;
}

const CATEGORY_META: Record<LogRetentionCategory, { label: string; description: string }> = {
  activity_logs: {
    label: 'Activity & Audit Logs',
    description: 'User, client, API key, MCP agent, and system audit trail entries.',
  },
  notification_delivery_logs: {
    label: 'Email & WhatsApp Delivery Logs',
    description: 'Outbound delivery attempts, provider IDs, and cached PDF/HTML payloads.',
  },
  webhook_deliveries: {
    label: 'Webhook Delivery Logs',
    description: 'Outgoing HTTP webhook payloads, signatures, status codes, and retries.',
  },
  automation_runs: {
    label: 'Automation Execution Logs',
    description: 'Rule evaluation outcomes, matched payloads, and action execution counts.',
  },
  billing_reminders: {
    label: 'Billing Reminder History',
    description: 'Scheduled and dispatched overdue/upcoming invoice reminder records.',
  },
  notifications: {
    label: 'Read In-App Notifications',
    description: 'Already-read staff bell notifications (unread notifications are never pruned).',
  },
  expired_tokens: {
    label: 'Expired Sessions & Tokens',
    description: 'Expired staff/portal sessions, password resets, magic links, and idempotency keys.',
  },
};

function daysAgoDate(days: number): Date {
  return new Date(Date.now() - days * 86_400_000);
}

function emptyDeletedMap(): Record<LogRetentionCategory, number> {
  return {
    activity_logs: 0,
    notification_delivery_logs: 0,
    webhook_deliveries: 0,
    automation_runs: 0,
    billing_reminders: 0,
    notifications: 0,
    expired_tokens: 0,
  };
}

export class MemoryLogRetentionService implements LogRetentionService {
  private readonly policies = new Map<string, LogRetentionPolicyDto>();

  constructor(private readonly platformStore?: PlatformStore) {}

  async getPolicy(workspaceId: string): Promise<LogRetentionPolicyDto> {
    return this.policies.get(workspaceId) ?? normalizeLogRetentionPolicy(null);
  }

  async updatePolicy(workspaceId: string, patch: Partial<LogRetentionPolicyDto>): Promise<LogRetentionPolicyDto> {
    const current = await this.getPolicy(workspaceId);
    const next = normalizeLogRetentionPolicy({ ...current, ...patch, updatedAt: new Date().toISOString() });
    this.policies.set(workspaceId, next);
    return next;
  }

  async getOverview(workspaceId: string): Promise<LogOverviewDto> {
    const policy = await this.getPolicy(workspaceId);
    const auditLogs = (await this.platformStore?.listAuditLogs(workspaceId, { limit: 1000 })) ?? [];
    const activityCutoff = daysAgoDate(policy.activityLogsRetentionDays).getTime();
    const eligibleActivity = auditLogs.filter(a => Date.parse(a.createdAt) < activityCutoff).length;

    const categories: LogCategoryStatsDto[] = LOG_RETENTION_CATEGORIES.map(category => {
      const meta = CATEGORY_META[category];
      const isActivity = category === 'activity_logs';
      const rowCount = isActivity ? auditLogs.length : 0;
      const retentionDays =
        category === 'activity_logs'
          ? policy.activityLogsRetentionDays
          : category === 'notification_delivery_logs'
            ? policy.notificationLogsRetentionDays
            : category === 'webhook_deliveries'
              ? policy.webhookDeliveriesRetentionDays
              : category === 'automation_runs'
                ? policy.automationRunsRetentionDays
                : category === 'billing_reminders'
                  ? policy.billingRemindersRetentionDays
                  : category === 'notifications'
                    ? policy.readInAppNotificationsRetentionDays
                    : null;
      const maxRows =
        category === 'activity_logs'
          ? policy.activityLogsMaxRows
          : category === 'notification_delivery_logs'
            ? policy.notificationLogsMaxRows
            : category === 'webhook_deliveries'
              ? policy.webhookDeliveriesMaxRows
              : category === 'automation_runs'
                ? policy.automationRunsMaxRows
                : null;
      return {
        category,
        label: meta.label,
        description: meta.description,
        rowCount,
        eligibleForPruneCount: isActivity ? eligibleActivity : 0,
        oldestAt: isActivity && auditLogs.length > 0 ? auditLogs[auditLogs.length - 1]!.createdAt : null,
        newestAt: isActivity && auditLogs.length > 0 ? auditLogs[0]!.createdAt : null,
        estimatedSizeBytes: rowCount * 640,
        retentionDays,
        maxRows,
      };
    });

    return {
      policy,
      categories,
      totalRows: categories.reduce((s, c) => s + c.rowCount, 0),
      totalEligibleForPrune: categories.reduce((s, c) => s + c.eligibleForPruneCount, 0),
      totalEstimatedSizeBytes: categories.reduce((s, c) => s + c.estimatedSizeBytes, 0),
    };
  }

  async runCleanup(workspaceId: string, opts?: { dryRun?: boolean; categories?: LogRetentionCategory[] }): Promise<LogCleanupResultDto> {
    const dryRun = Boolean(opts?.dryRun);
    const executedAt = new Date().toISOString();
    const deletedByCategory = emptyDeletedMap();
    if (!dryRun) {
      await this.updatePolicy(workspaceId, { lastRunAt: executedAt, lastRunDeletedTotal: 0 });
    }
    return { dryRun, executedAt, deletedByCategory, strippedNotificationPayloads: 0, totalDeleted: 0 };
  }

  async runScheduledForAllWorkspaces(): Promise<{ workspacesChecked: number; totalDeleted: number }> {
    return { workspacesChecked: this.policies.size, totalDeleted: 0 };
  }

  async exportCategoryArchive(workspaceId: string, category: LogRetentionCategory): Promise<{ filename: string; bytes: Buffer; rowCount: number }> {
    const rows = category === 'activity_logs' ? ((await this.platformStore?.listAuditLogs(workspaceId, { limit: 1000 })) ?? []) : [];
    const payload = JSON.stringify({ category, workspaceId, exportedAt: new Date().toISOString(), rowCount: rows.length, rows }, null, 2);
    const stamp = new Date().toISOString().slice(0, 10);
    return {
      filename: `crm-studio-${category}-${stamp}.json.gz`,
      bytes: gzipSync(Buffer.from(payload, 'utf8')),
      rowCount: rows.length,
    };
  }

  async listActivityLogs(
    workspaceId: string,
    query: ActivityLogQuery,
  ): Promise<{ items: ActivityLogListItem[]; total: number; page: number; pageSize: number; totalPages: number }> {
    const all = (await this.platformStore?.listAuditLogs(workspaceId, { limit: 1000 })) ?? [];
    const q = query.search?.trim().toLowerCase();
    const filtered = all.filter(row => {
      if (query.includeSecurityAudit === false && isSensitiveAuditVerb(row.verb)) return false;
      if (query.actorType && row.actorType !== query.actorType) return false;
      if (query.entityType && row.entityType !== query.entityType) return false;
      if (query.from && row.createdAt < query.from) return false;
      if (query.to && row.createdAt > `${query.to}T23:59:59.999Z`) return false;
      if (q) {
        const hay = `${row.verb} ${row.entityType} ${row.actorType} ${JSON.stringify(row.metadataJson)}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / query.pageSize));
    const page = Math.min(Math.max(1, query.page), totalPages);
    const slice = filtered.slice((page - 1) * query.pageSize, page * query.pageSize);
    return {
      items: slice.map(r => ({
        id: r.id,
        actorId: r.actorId,
        actorName: r.actorType === 'system' ? 'System' : r.actorType,
        actorType: r.actorType,
        verb: r.verb,
        entityType: r.entityType,
        entityId: r.entityId,
        projectId: null,
        metadata: r.metadataJson,
        createdAt: r.createdAt,
      })),
      total,
      page,
      pageSize: query.pageSize,
      totalPages,
    };
  }
}

export class DrizzleLogRetentionService implements LogRetentionService {
  constructor(private readonly db: DbClient) {}

  async getPolicy(workspaceId: string): Promise<LogRetentionPolicyDto> {
    const [ws] = await this.db.select({ settingsJson: workspaces.settingsJson }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
    const raw = (ws?.settingsJson as Record<string, unknown> | undefined)?.logRetention as Record<string, unknown> | undefined;
    return normalizeLogRetentionPolicy(raw ?? null);
  }

  async updatePolicy(workspaceId: string, patch: Partial<LogRetentionPolicyDto>): Promise<LogRetentionPolicyDto> {
    const [ws] = await this.db.select({ settingsJson: workspaces.settingsJson }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
    const existingSettings = ((ws?.settingsJson ?? {}) as Record<string, unknown>) || {};
    const current = normalizeLogRetentionPolicy((existingSettings.logRetention as Record<string, unknown> | undefined) ?? null);
    const next = normalizeLogRetentionPolicy({
      ...current,
      ...patch,
      updatedAt: new Date().toISOString(),
    });
    await this.db
      .update(workspaces)
      .set({
        settingsJson: sql`${workspaces.settingsJson} || ${JSON.stringify({ logRetention: next })}::jsonb`,
        updatedAt: new Date(),
      })
      .where(eq(workspaces.id, workspaceId));
    return next;
  }

  private async statTable(
    category: LogRetentionCategory,
    workspaceId: string,
    cutoff: Date | null,
    retentionDays: number | null,
    maxRows: number | null,
  ): Promise<LogCategoryStatsDto> {
    const meta = CATEGORY_META[category];
    const now = new Date();
    let rowCount = 0;
    let eligible = 0;
    let oldestAt: string | null = null;
    let newestAt: string | null = null;
    let estimatedSizeBytes = 0;

    if (category === 'activity_logs') {
      const [s] = await this.db
        .select({
          cnt: sql<number>`count(*)::int`,
          oldest: sql<Date | null>`min(${activityLogs.createdAt})`,
          newest: sql<Date | null>`max(${activityLogs.createdAt})`,
          bytes: sql<number>`coalesce(sum(pg_column_size(${activityLogs.metadataJson}) + 256), 0)::bigint`,
        })
        .from(activityLogs)
        .where(eq(activityLogs.workspaceId, workspaceId));
      rowCount = Number(s?.cnt ?? 0);
      oldestAt = s?.oldest ? new Date(s.oldest).toISOString() : null;
      newestAt = s?.newest ? new Date(s.newest).toISOString() : null;
      estimatedSizeBytes = Number(s?.bytes ?? 0);
      if (cutoff) {
        const [e] = await this.db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(activityLogs)
          .where(and(eq(activityLogs.workspaceId, workspaceId), lt(activityLogs.createdAt, cutoff)));
        eligible = Number(e?.cnt ?? 0);
      }
      if (maxRows && rowCount - eligible > maxRows) eligible = Math.max(eligible, rowCount - maxRows);
    } else if (category === 'notification_delivery_logs') {
      const [s] = await this.db
        .select({
          cnt: sql<number>`count(*)::int`,
          oldest: sql<Date | null>`min(${notificationDeliveryLogs.createdAt})`,
          newest: sql<Date | null>`max(${notificationDeliveryLogs.createdAt})`,
          bytes: sql<number>`coalesce(sum(pg_column_size(${notificationDeliveryLogs.payloadJson}) + 384), 0)::bigint`,
        })
        .from(notificationDeliveryLogs)
        .where(eq(notificationDeliveryLogs.workspaceId, workspaceId));
      rowCount = Number(s?.cnt ?? 0);
      oldestAt = s?.oldest ? new Date(s.oldest).toISOString() : null;
      newestAt = s?.newest ? new Date(s.newest).toISOString() : null;
      estimatedSizeBytes = Number(s?.bytes ?? 0);
      if (cutoff) {
        const [e] = await this.db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(notificationDeliveryLogs)
          .where(and(eq(notificationDeliveryLogs.workspaceId, workspaceId), lt(notificationDeliveryLogs.createdAt, cutoff)));
        eligible = Number(e?.cnt ?? 0);
      }
      if (maxRows && rowCount - eligible > maxRows) eligible = Math.max(eligible, rowCount - maxRows);
    } else if (category === 'webhook_deliveries') {
      const [s] = await this.db
        .select({
          cnt: sql<number>`count(*)::int`,
          oldest: sql<Date | null>`min(${webhookDeliveries.createdAt})`,
          newest: sql<Date | null>`max(${webhookDeliveries.createdAt})`,
          bytes: sql<number>`coalesce(sum(pg_column_size(${webhookDeliveries.payloadJson}) + 384), 0)::bigint`,
        })
        .from(webhookDeliveries)
        .where(eq(webhookDeliveries.workspaceId, workspaceId));
      rowCount = Number(s?.cnt ?? 0);
      oldestAt = s?.oldest ? new Date(s.oldest).toISOString() : null;
      newestAt = s?.newest ? new Date(s.newest).toISOString() : null;
      estimatedSizeBytes = Number(s?.bytes ?? 0);
      if (cutoff) {
        const [e] = await this.db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(webhookDeliveries)
          .where(and(eq(webhookDeliveries.workspaceId, workspaceId), lt(webhookDeliveries.createdAt, cutoff)));
        eligible = Number(e?.cnt ?? 0);
      }
      if (maxRows && rowCount - eligible > maxRows) eligible = Math.max(eligible, rowCount - maxRows);
    } else if (category === 'automation_runs') {
      const [s] = await this.db
        .select({
          cnt: sql<number>`count(*)::int`,
          oldest: sql<Date | null>`min(${automationRuns.executedAt})`,
          newest: sql<Date | null>`max(${automationRuns.executedAt})`,
          bytes: sql<number>`coalesce(sum(pg_column_size(${automationRuns.payloadSummaryJson}) + 256), 0)::bigint`,
        })
        .from(automationRuns)
        .where(eq(automationRuns.workspaceId, workspaceId));
      rowCount = Number(s?.cnt ?? 0);
      oldestAt = s?.oldest ? new Date(s.oldest).toISOString() : null;
      newestAt = s?.newest ? new Date(s.newest).toISOString() : null;
      estimatedSizeBytes = Number(s?.bytes ?? 0);
      if (cutoff) {
        const [e] = await this.db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(automationRuns)
          .where(and(eq(automationRuns.workspaceId, workspaceId), lt(automationRuns.executedAt, cutoff)));
        eligible = Number(e?.cnt ?? 0);
      }
      if (maxRows && rowCount - eligible > maxRows) eligible = Math.max(eligible, rowCount - maxRows);
    } else if (category === 'billing_reminders') {
      const [s] = await this.db
        .select({
          cnt: sql<number>`count(*)::int`,
          oldest: sql<Date | null>`min(${billingReminders.createdAt})`,
          newest: sql<Date | null>`max(${billingReminders.createdAt})`,
        })
        .from(billingReminders)
        .where(eq(billingReminders.workspaceId, workspaceId));
      rowCount = Number(s?.cnt ?? 0);
      oldestAt = s?.oldest ? new Date(s.oldest).toISOString() : null;
      newestAt = s?.newest ? new Date(s.newest).toISOString() : null;
      estimatedSizeBytes = rowCount * 320;
      if (cutoff) {
        const [e] = await this.db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(billingReminders)
          .where(and(eq(billingReminders.workspaceId, workspaceId), lt(billingReminders.createdAt, cutoff)));
        eligible = Number(e?.cnt ?? 0);
      }
    } else if (category === 'notifications') {
      const [s] = await this.db
        .select({
          cnt: sql<number>`count(*)::int`,
          oldest: sql<Date | null>`min(${notifications.createdAt})`,
          newest: sql<Date | null>`max(${notifications.createdAt})`,
        })
        .from(notifications)
        .where(and(eq(notifications.workspaceId, workspaceId), eq(notifications.isRead, true)));
      rowCount = Number(s?.cnt ?? 0);
      oldestAt = s?.oldest ? new Date(s.oldest).toISOString() : null;
      newestAt = s?.newest ? new Date(s.newest).toISOString() : null;
      estimatedSizeBytes = rowCount * 300;
      if (cutoff) {
        const [e] = await this.db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(notifications)
          .where(and(eq(notifications.workspaceId, workspaceId), eq(notifications.isRead, true), lt(notifications.createdAt, cutoff)));
        eligible = Number(e?.cnt ?? 0);
      }
    } else if (category === 'expired_tokens') {
      const [[ps], [ml], [ik]] = await Promise.all([
        this.db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(portalSessions)
          .where(and(eq(portalSessions.workspaceId, workspaceId), lt(portalSessions.expiresAt, now))),
        this.db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(portalMagicLinks)
          .where(and(eq(portalMagicLinks.workspaceId, workspaceId), lt(portalMagicLinks.expiresAt, now))),
        this.db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(idempotencyKeys)
          .where(and(eq(idempotencyKeys.workspaceId, workspaceId), lt(idempotencyKeys.expiresAt, now))),
      ]);
      rowCount = Number(ps?.cnt ?? 0) + Number(ml?.cnt ?? 0) + Number(ik?.cnt ?? 0);
      eligible = rowCount;
      estimatedSizeBytes = rowCount * 256;
    }

    return {
      category,
      label: meta.label,
      description: meta.description,
      rowCount,
      eligibleForPruneCount: eligible,
      oldestAt,
      newestAt,
      estimatedSizeBytes,
      retentionDays,
      maxRows,
    };
  }

  async getOverview(workspaceId: string): Promise<LogOverviewDto> {
    const policy = await this.getPolicy(workspaceId);
    const categories = await Promise.all([
      this.statTable('activity_logs', workspaceId, daysAgoDate(policy.activityLogsRetentionDays), policy.activityLogsRetentionDays, policy.activityLogsMaxRows),
      this.statTable(
        'notification_delivery_logs',
        workspaceId,
        daysAgoDate(policy.notificationLogsRetentionDays),
        policy.notificationLogsRetentionDays,
        policy.notificationLogsMaxRows,
      ),
      this.statTable(
        'webhook_deliveries',
        workspaceId,
        daysAgoDate(policy.webhookDeliveriesRetentionDays),
        policy.webhookDeliveriesRetentionDays,
        policy.webhookDeliveriesMaxRows,
      ),
      this.statTable(
        'automation_runs',
        workspaceId,
        daysAgoDate(policy.automationRunsRetentionDays),
        policy.automationRunsRetentionDays,
        policy.automationRunsMaxRows,
      ),
      this.statTable('billing_reminders', workspaceId, daysAgoDate(policy.billingRemindersRetentionDays), policy.billingRemindersRetentionDays, null),
      this.statTable('notifications', workspaceId, daysAgoDate(policy.readInAppNotificationsRetentionDays), policy.readInAppNotificationsRetentionDays, null),
      this.statTable('expired_tokens', workspaceId, null, null, null),
    ]);

    return {
      policy,
      categories,
      totalRows: categories.reduce((s, c) => s + c.rowCount, 0),
      totalEligibleForPrune: categories.reduce((s, c) => s + c.eligibleForPruneCount, 0),
      totalEstimatedSizeBytes: categories.reduce((s, c) => s + c.estimatedSizeBytes, 0),
    };
  }

  async runCleanup(workspaceId: string, opts?: { dryRun?: boolean; categories?: LogRetentionCategory[] }): Promise<LogCleanupResultDto> {
    const dryRun = Boolean(opts?.dryRun);
    const selected = new Set<LogRetentionCategory>(opts?.categories?.length ? opts.categories : LOG_RETENTION_CATEGORIES);
    const overview = await this.getOverview(workspaceId);
    const policy = overview.policy;
    const executedAt = new Date().toISOString();
    const deletedByCategory = emptyDeletedMap();
    let strippedNotificationPayloads = 0;

    if (dryRun) {
      for (const stat of overview.categories) {
        if (selected.has(stat.category)) {
          deletedByCategory[stat.category] = stat.eligibleForPruneCount;
        }
      }
      const stripCutoff = daysAgoDate(policy.stripNotificationPayloadsAfterDays);
      if (selected.has('notification_delivery_logs')) {
        const [stripCount] = await this.db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(notificationDeliveryLogs)
          .where(
            and(
              eq(notificationDeliveryLogs.workspaceId, workspaceId),
              lt(notificationDeliveryLogs.createdAt, stripCutoff),
              sql`${notificationDeliveryLogs.payloadJson}::text <> '{}'`,
            ),
          );
        strippedNotificationPayloads = Number(stripCount?.cnt ?? 0);
      }
      const totalDeleted = Object.values(deletedByCategory).reduce((a, b) => a + b, 0);
      return { dryRun: true, executedAt, deletedByCategory, strippedNotificationPayloads, totalDeleted };
    }

    // 1. Activity Logs
    if (selected.has('activity_logs')) {
      const cutoff = daysAgoDate(policy.activityLogsRetentionDays);
      const delAge = await this.db
        .delete(activityLogs)
        .where(and(eq(activityLogs.workspaceId, workspaceId), lt(activityLogs.createdAt, cutoff)))
        .returning({ id: activityLogs.id });
      let count = delAge.length;
      const delOverflow = await this.db.execute(sql`
        DELETE FROM activity_logs
        WHERE id IN (
          SELECT id FROM activity_logs
          WHERE workspace_id = ${workspaceId}
          ORDER BY created_at DESC
          OFFSET ${policy.activityLogsMaxRows}
        )
      `);
      count += Number((delOverflow as unknown as { count?: number; rowCount?: number })?.rowCount ?? 0);
      deletedByCategory.activity_logs = count;
    }

    // 2. Notification Delivery Logs (prune old + strip large base64/HTML payloads)
    if (selected.has('notification_delivery_logs')) {
      const cutoff = daysAgoDate(policy.notificationLogsRetentionDays);
      const delAge = await this.db
        .delete(notificationDeliveryLogs)
        .where(and(eq(notificationDeliveryLogs.workspaceId, workspaceId), lt(notificationDeliveryLogs.createdAt, cutoff)))
        .returning({ id: notificationDeliveryLogs.id });
      let count = delAge.length;
      const delOverflow = await this.db.execute(sql`
        DELETE FROM notification_delivery_logs
        WHERE id IN (
          SELECT id FROM notification_delivery_logs
          WHERE workspace_id = ${workspaceId}
          ORDER BY created_at DESC
          OFFSET ${policy.notificationLogsMaxRows}
        )
      `);
      count += Number((delOverflow as unknown as { count?: number; rowCount?: number })?.rowCount ?? 0);
      deletedByCategory.notification_delivery_logs = count;

      const stripCutoff = daysAgoDate(policy.stripNotificationPayloadsAfterDays);
      const stripped = await this.db
        .update(notificationDeliveryLogs)
        .set({ payloadJson: {} })
        .where(
          and(
            eq(notificationDeliveryLogs.workspaceId, workspaceId),
            lt(notificationDeliveryLogs.createdAt, stripCutoff),
            sql`${notificationDeliveryLogs.payloadJson}::text <> '{}'`,
          ),
        )
        .returning({ id: notificationDeliveryLogs.id });
      strippedNotificationPayloads = stripped.length;
    }

    // 3. Webhook Deliveries
    if (selected.has('webhook_deliveries')) {
      const cutoff = daysAgoDate(policy.webhookDeliveriesRetentionDays);
      const delAge = await this.db
        .delete(webhookDeliveries)
        .where(and(eq(webhookDeliveries.workspaceId, workspaceId), lt(webhookDeliveries.createdAt, cutoff)))
        .returning({ id: webhookDeliveries.id });
      let count = delAge.length;
      const delOverflow = await this.db.execute(sql`
        DELETE FROM webhook_deliveries
        WHERE id IN (
          SELECT id FROM webhook_deliveries
          WHERE workspace_id = ${workspaceId}
          ORDER BY created_at DESC
          OFFSET ${policy.webhookDeliveriesMaxRows}
        )
      `);
      count += Number((delOverflow as unknown as { count?: number; rowCount?: number })?.rowCount ?? 0);
      deletedByCategory.webhook_deliveries = count;
    }

    // 4. Automation Runs
    if (selected.has('automation_runs')) {
      const cutoff = daysAgoDate(policy.automationRunsRetentionDays);
      const delAge = await this.db
        .delete(automationRuns)
        .where(and(eq(automationRuns.workspaceId, workspaceId), lt(automationRuns.executedAt, cutoff)))
        .returning({ id: automationRuns.id });
      let count = delAge.length;
      const delOverflow = await this.db.execute(sql`
        DELETE FROM automation_runs
        WHERE id IN (
          SELECT id FROM automation_runs
          WHERE workspace_id = ${workspaceId}
          ORDER BY executed_at DESC
          OFFSET ${policy.automationRunsMaxRows}
        )
      `);
      count += Number((delOverflow as unknown as { count?: number; rowCount?: number })?.rowCount ?? 0);
      deletedByCategory.automation_runs = count;
    }

    // 5. Billing Reminders
    if (selected.has('billing_reminders')) {
      const cutoff = daysAgoDate(policy.billingRemindersRetentionDays);
      const del = await this.db
        .delete(billingReminders)
        .where(and(eq(billingReminders.workspaceId, workspaceId), lt(billingReminders.createdAt, cutoff)))
        .returning({ id: billingReminders.id });
      deletedByCategory.billing_reminders = del.length;
    }

    // 6. Read In-App Notifications
    if (selected.has('notifications')) {
      const cutoff = daysAgoDate(policy.readInAppNotificationsRetentionDays);
      const del = await this.db
        .delete(notifications)
        .where(and(eq(notifications.workspaceId, workspaceId), eq(notifications.isRead, true), lt(notifications.createdAt, cutoff)))
        .returning({ id: notifications.id });
      deletedByCategory.notifications = del.length;
    }

    // 7. Expired Sessions & Tokens
    if (selected.has('expired_tokens') && policy.pruneExpiredSessionsAndTokens) {
      const now = new Date();
      const [dPs, dMl, dIk, dSess, dPrt] = await Promise.all([
        this.db
          .delete(portalSessions)
          .where(and(eq(portalSessions.workspaceId, workspaceId), lt(portalSessions.expiresAt, now)))
          .returning({ id: portalSessions.id }),
        this.db
          .delete(portalMagicLinks)
          .where(and(eq(portalMagicLinks.workspaceId, workspaceId), lt(portalMagicLinks.expiresAt, now)))
          .returning({ id: portalMagicLinks.id }),
        this.db
          .delete(idempotencyKeys)
          .where(and(eq(idempotencyKeys.workspaceId, workspaceId), lt(idempotencyKeys.expiresAt, now)))
          .returning({ id: idempotencyKeys.id }),
        this.db.delete(sessions).where(lt(sessions.expiresAt, now)).returning({ id: sessions.id }),
        this.db.delete(passwordResetTokens).where(lt(passwordResetTokens.expiresAt, now)).returning({ id: passwordResetTokens.id }),
      ]);
      deletedByCategory.expired_tokens = dPs.length + dMl.length + dIk.length + dSess.length + dPrt.length;
    }

    const totalDeleted = Object.values(deletedByCategory).reduce((a, b) => a + b, 0);
    await this.updatePolicy(workspaceId, { lastRunAt: executedAt, lastRunDeletedTotal: totalDeleted });

    return {
      dryRun: false,
      executedAt,
      deletedByCategory,
      strippedNotificationPayloads,
      totalDeleted,
    };
  }

  async runScheduledForAllWorkspaces(): Promise<{ workspacesChecked: number; totalDeleted: number }> {
    const allWs = await this.db.select({ id: workspaces.id, settingsJson: workspaces.settingsJson }).from(workspaces);
    let workspacesChecked = 0;
    let totalDeleted = 0;
    for (const ws of allWs) {
      const raw = (ws.settingsJson as Record<string, unknown> | undefined)?.logRetention as Record<string, unknown> | undefined;
      const policy = normalizeLogRetentionPolicy(raw ?? null);
      if (!policy.autoPruneEnabled) continue;
      workspacesChecked += 1;
      const res = await this.runCleanup(ws.id, { dryRun: false });
      totalDeleted += res.totalDeleted;
    }
    return { workspacesChecked, totalDeleted };
  }

  async exportCategoryArchive(
    workspaceId: string,
    category: LogRetentionCategory,
    olderThanDays?: number,
  ): Promise<{ filename: string; bytes: Buffer; rowCount: number }> {
    const cutoff = olderThanDays && olderThanDays > 0 ? daysAgoDate(olderThanDays) : null;
    let rows: unknown[] = [];

    if (category === 'activity_logs') {
      const conds = [eq(activityLogs.workspaceId, workspaceId)];
      if (cutoff) conds.push(lt(activityLogs.createdAt, cutoff));
      rows = await this.db
        .select()
        .from(activityLogs)
        .where(and(...conds))
        .orderBy(desc(activityLogs.createdAt))
        .limit(50_000);
    } else if (category === 'notification_delivery_logs') {
      const conds = [eq(notificationDeliveryLogs.workspaceId, workspaceId)];
      if (cutoff) conds.push(lt(notificationDeliveryLogs.createdAt, cutoff));
      rows = await this.db
        .select({
          id: notificationDeliveryLogs.id,
          channel: notificationDeliveryLogs.channel,
          provider: notificationDeliveryLogs.provider,
          eventType: notificationDeliveryLogs.eventType,
          recipient: notificationDeliveryLogs.recipient,
          subject: notificationDeliveryLogs.subject,
          status: notificationDeliveryLogs.status,
          errorMessage: sql<string | null>`case
            when ${notificationDeliveryLogs.eventType} in (${sql.join(
              [...PRIVATE_AUTH_EMAIL_EVENTS].map(event => sql`${event}`),
              sql`, `,
            )})
              and ${notificationDeliveryLogs.errorMessage} is not null then 'Authentication email delivery failed.'
            else ${notificationDeliveryLogs.errorMessage} end`,
          createdAt: notificationDeliveryLogs.createdAt,
        })
        .from(notificationDeliveryLogs)
        .where(and(...conds))
        .orderBy(desc(notificationDeliveryLogs.createdAt))
        .limit(50_000);
    } else if (category === 'webhook_deliveries') {
      const conds = [eq(webhookDeliveries.workspaceId, workspaceId)];
      if (cutoff) conds.push(lt(webhookDeliveries.createdAt, cutoff));
      rows = await this.db
        .select()
        .from(webhookDeliveries)
        .where(and(...conds))
        .orderBy(desc(webhookDeliveries.createdAt))
        .limit(50_000);
    } else if (category === 'automation_runs') {
      const conds = [eq(automationRuns.workspaceId, workspaceId)];
      if (cutoff) conds.push(lt(automationRuns.executedAt, cutoff));
      rows = await this.db
        .select()
        .from(automationRuns)
        .where(and(...conds))
        .orderBy(desc(automationRuns.executedAt))
        .limit(50_000);
    } else if (category === 'billing_reminders') {
      const conds = [eq(billingReminders.workspaceId, workspaceId)];
      if (cutoff) conds.push(lt(billingReminders.createdAt, cutoff));
      rows = await this.db
        .select()
        .from(billingReminders)
        .where(and(...conds))
        .orderBy(desc(billingReminders.createdAt))
        .limit(50_000);
    } else if (category === 'notifications') {
      const conds = [eq(notifications.workspaceId, workspaceId), eq(notifications.isRead, true)];
      if (cutoff) conds.push(lt(notifications.createdAt, cutoff));
      rows = await this.db
        .select()
        .from(notifications)
        .where(and(...conds))
        .orderBy(desc(notifications.createdAt))
        .limit(50_000);
    }

    const payload = JSON.stringify(
      {
        format: 'crm-studio-log-archive/v1',
        category,
        workspaceId,
        olderThanDays: olderThanDays ?? null,
        exportedAt: new Date().toISOString(),
        rowCount: rows.length,
        rows,
      },
      null,
      2,
    );
    const stamp = new Date().toISOString().slice(0, 10);
    return {
      filename: `crm-studio-${category}-${stamp}.json.gz`,
      bytes: gzipSync(Buffer.from(payload, 'utf8')),
      rowCount: rows.length,
    };
  }

  async listActivityLogs(
    workspaceId: string,
    query: ActivityLogQuery,
  ): Promise<{ items: ActivityLogListItem[]; total: number; page: number; pageSize: number; totalPages: number }> {
    const conds = [eq(activityLogs.workspaceId, workspaceId)];
    if (query.includeSecurityAudit === false) {
      conds.push(
        sql`NOT (lower(${activityLogs.verb}) LIKE 'portal.impersonation_%' OR lower(${activityLogs.verb}) LIKE 'api_key.%' OR lower(${activityLogs.verb}) LIKE 'auth.%' OR lower(${activityLogs.verb}) LIKE 'logs.%' OR lower(${activityLogs.verb}) LIKE 'backup.%' OR lower(${activityLogs.verb}) LIKE 'role.%' OR lower(${activityLogs.verb}) LIKE 'member.%')`,
      );
    }
    if (query.actorType) conds.push(eq(activityLogs.actorType, query.actorType));
    if (query.entityType) conds.push(eq(activityLogs.entityType, query.entityType));
    if (query.from) {
      const fromDate = new Date(query.from);
      if (Number.isFinite(fromDate.getTime())) conds.push(sql`${activityLogs.createdAt} >= ${fromDate}`);
    }
    if (query.to) {
      const toDate = new Date(`${query.to}T23:59:59.999Z`);
      if (Number.isFinite(toDate.getTime())) conds.push(sql`${activityLogs.createdAt} <= ${toDate}`);
    }
    if (query.search?.trim()) {
      const like = `%${query.search.trim().toLowerCase()}%`;
      conds.push(
        sql`(lower(${activityLogs.verb}) LIKE ${like} OR lower(${activityLogs.entityType}) LIKE ${like} OR lower(${activityLogs.metadataJson}::text) LIKE ${like})`,
      );
    }

    const [countRow] = await this.db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(activityLogs)
      .where(and(...conds));
    const total = Number(countRow?.cnt ?? 0);
    const totalPages = Math.max(1, Math.ceil(total / query.pageSize));
    const page = Math.min(Math.max(1, query.page), totalPages);

    const rows = await this.db
      .select({
        id: activityLogs.id,
        actorId: activityLogs.actorId,
        actorType: activityLogs.actorType,
        verb: activityLogs.verb,
        entityType: activityLogs.entityType,
        entityId: activityLogs.entityId,
        projectId: activityLogs.projectId,
        metadataJson: activityLogs.metadataJson,
        createdAt: activityLogs.createdAt,
        userName: users.name,
      })
      .from(activityLogs)
      .leftJoin(users, eq(activityLogs.actorId, users.id))
      .where(and(...conds))
      .orderBy(desc(activityLogs.createdAt))
      .limit(query.pageSize)
      .offset((page - 1) * query.pageSize);

    return {
      items: rows.map(r => ({
        id: r.id,
        actorId: r.actorId,
        actorName: r.userName || (r.actorType === 'system' ? 'System' : r.actorType),
        actorType: r.actorType,
        verb: r.verb,
        entityType: r.entityType,
        entityId: r.entityId,
        projectId: r.projectId,
        metadata: (r.metadataJson ?? {}) as Record<string, unknown>,
        createdAt: r.createdAt.toISOString(),
      })),
      total,
      page,
      pageSize: query.pageSize,
      totalPages,
    };
  }
}

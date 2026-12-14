import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import cron from 'cron-parser';
import { readRecordPolicy, reportScheduleSchema, type ReportSchedule, type ReportScheduleDetails, type ReportDeliveryStatus } from '@crm-studio/shared';
import type { Role, User } from '@crm-studio/db';
import { encryptSecret, decryptSecret } from '../lib/crypto.js';
import type { AuthStore } from './auth-store.js';
import type { PmStore } from './pm-store.js';
import type { SavedReportStore, StoredReport } from './saved-report-store.js';
import type { ReportScheduleStore, ScheduleRow } from './report-schedule-store.js';
import type { NotificationService } from './notification-service.js';
import type { ReportService } from './report-service.js';
import type { PdfService } from './pdf-service.js';
import { exportCustomReport } from './custom-report-export.js';

export function nextReportTime(config: ReportSchedule, after: Date, occurrence?: Date) {
  const [hour, minute] = config.time.split(':').map(Number);
  const date = config.cadence === 'monthly' ? config.monthDay : '*';
  const day = config.cadence === 'weekly' ? config.weekday : '*';
  const interval = cron.parseExpression(`${minute} ${hour} ${date} * ${day}`, { tz: config.timezone, currentDate: after });
  const next = interval.next().toDate();
  // A late tick during a fall-back hour may otherwise schedule the same local date twice.
  if (occurrence) {
    const calendar = new Intl.DateTimeFormat('en-CA', { timeZone: config.timezone });
    if (calendar.format(next) === calendar.format(occurrence)) return interval.next().toDate();
  }
  return next;
}

function permitted(ws: string, user: User, role?: Role | null) {
  return (
    user.workspaceId === ws &&
    user.status === 'active' &&
    role?.workspaceId === ws &&
    (role.key === 'owner' || ['reports:read', 'invoices:read', 'payments:read'].every(p => role.permissions.includes(p)))
  );
}

export class ReportDelivery {
  constructor(
    private store: ReportScheduleStore,
    private saved: SavedReportStore,
    private auth: AuthStore,
    private pm: PmStore,
    private reports: ReportService,
    private pdf: PdfService,
    private mail: NotificationService,
    private key: string,
    private appUrl: string,
  ) {}

  private async restricted(ws: string, roleId: string) {
    const workspace = await this.auth.getWorkspaceById(ws);
    return !workspace || Boolean(readRecordPolicy(workspace.settingsJson).rules[roleId]);
  }
  private async eligible(report: StoredReport) {
    const { workspaceId: ws, teamId, ownerId } = report;
    const [users, roles, members] = await Promise.all([this.auth.listUsers(ws), this.auth.listRoles(ws), teamId ? this.pm.teamMemberIds(ws, teamId) : []]);
    const allowed = new Set([ownerId, ...members]);
    const byId = new Map(roles.map(r => [r.id, r]));
    const workspace = await this.auth.getWorkspaceById(ws);
    if (!workspace) return [];
    const { rules } = readRecordPolicy(workspace.settingsJson);
    return users.filter(
      user =>
        (user.id === ownerId || byId.get(user.roleId)?.key !== 'owner') &&
        !rules[user.roleId] &&
        allowed.has(user.id) &&
        permitted(ws, user, byId.get(user.roleId)),
    );
  }

  async details(report: StoredReport): Promise<ReportScheduleDetails> {
    const [row, users] = await Promise.all([this.store.get(report.workspaceId, report.id), this.eligible(report)]);
    const recipients = users.map(({ id, name }) => ({ id, name }));
    if (!row) return { recipients, schedule: null };
    const outdated = row.revision !== report.revision;
    const last = row.last;
    if (last && Date.now() - Date.parse(last.at) > 900000) {
      for (const id of Object.keys(last.statuses)) if (last.statuses[id] === 'pending') last.statuses[id] = 'uncertain';
    }
    return {
      recipients,
      schedule: { version: row.version, config: row.config, outdated, nextAt: outdated ? null : (row.nextAt?.toISOString() ?? null), last },
    };
  }

  async configure(report: StoredReport, config: ReportSchedule, version: string | null) {
    const users = await this.eligible(report);
    const ids = new Set(users.map(u => u.id));
    if (!ids.has(report.ownerId)) return false;
    if (config.recipientIds.some(id => !ids.has(id))) {
      // Allow the owner to stop an existing schedule even after access has changed.
      const old = config.paused && (await this.store.get(report.workspaceId, report.id));
      if (!old || config.recipientIds.some(id => !ids.has(id) && !old.config.recipientIds.includes(id))) return false;
    }
    return this.store.save(
      {
        workspaceId: report.workspaceId,
        reportId: report.id,
        revision: report.revision,
        version: randomUUID(),
        config,
        nextAt: config.paused ? null : nextReportTime(config, new Date()),
        runId: null,
        last: null,
        fileEnc: null,
        expiresAt: null,
      },
      version,
    );
  }

  private async authorizedReport(row: ScheduleRow) {
    const [report] = await this.saved.list(row.workspaceId, row.reportId);
    if (!report || report.revision !== row.revision || row.config.paused) return;
    const owner = await this.auth.getUserById(report.ownerId);
    if (owner && !(await this.restricted(row.workspaceId, owner.roleId)) && permitted(row.workspaceId, owner, await this.auth.getRoleById(owner.roleId)))
      return report;
  }

  private async recipient(row: ScheduleRow, id: string) {
    if (!row.config.recipientIds.includes(id)) return;
    const report = await this.authorizedReport(row);
    if (!report) return;
    if (id !== report.ownerId && (!report.teamId || !(await this.pm.teamMemberIds(row.workspaceId, report.teamId)).includes(id))) return;
    const user = await this.auth.getUserById(id);
    if (user && !(await this.restricted(row.workspaceId, user.roleId)) && permitted(row.workspaceId, user, await this.auth.getRoleById(user.roleId)))
      return user;
  }

  private linkId(row: ScheduleRow, id: string) {
    return createHmac('sha256', this.key).update(['scheduled-report', row.workspaceId, row.reportId, row.version, row.runId, id].join(':')).digest('hex');
  }

  async download(ws: string, reportId: string, userId: string, link: string) {
    if (!/^[a-f0-9]{64}$/.test(link)) return;
    const row = await this.store.get(ws, reportId);
    if (
      !row?.runId ||
      !row.expiresAt ||
      row.expiresAt.getTime() <= Date.now() ||
      row.last?.statuses[userId] !== 'sent' ||
      !timingSafeEqual(Buffer.from(link), Buffer.from(this.linkId(row, userId))) ||
      !(await this.recipient(row, userId))
    )
      return;
    const current = await this.store.get(ws, reportId, true);
    if (!current?.fileEnc || current.runId !== row.runId || current.version !== row.version || row.expiresAt.getTime() <= Date.now()) return;
    return { format: row.config.format, bytes: Buffer.from(decryptSecret(current.fileEnc, this.key), 'base64') };
  }

  async tick(ws: string, now = new Date()) {
    let claimed = 0;
    for (const row of await this.store.due(ws, now)) {
      const due = row.nextAt!;
      const valid = reportScheduleSchema.safeParse(row.config);
      const report = valid.success && (await this.authorizedReport(row));
      const statuses: Record<string, ReportDeliveryStatus> = {};
      if (valid.success) for (const id of valid.data.recipientIds) statuses[id] = report ? 'pending' : 'skipped';
      // Advance before rendering. A retry can never claim this same occurrence.
      row.nextAt = report && valid.success ? nextReportTime(valid.data, now, due) : null;
      if (!report) row.config = { ...row.config, paused: true };
      row.runId = randomUUID();
      row.last = { at: now.toISOString(), statuses };
      row.fileEnc = null;
      row.expiresAt = null;
      if (!(await this.store.claim(row, due))) continue;
      claimed++;
      if (!report) continue;
      try {
        const users = await this.eligible(report);
        const recipients = users.filter(u => row.config.recipientIds.includes(u.id));
        for (const id of row.config.recipientIds) if (!recipients.some(u => u.id === id)) statuses[id] = 'skipped';
        if (!recipients.length) {
          await this.store.progress(row, { last: row.last });
          continue;
        }
        const workspace = await this.auth.getWorkspaceById(ws);
        if (!workspace) throw new Error('Workspace unavailable');
        const preview = await this.reports.previewCustomReport(ws, report.query);
        const file = await exportCustomReport(preview, report.query, row.config.format, workspace, this.pdf, report.name);
        const fileEnc = encryptSecret(Buffer.from(file.bytes).toString('base64'), this.key);
        const expiresAt = new Date(now.getTime() + 86400000);
        if (!(await this.store.progress(row, { last: row.last, fileEnc, expiresAt }))) continue;
        for (const user of recipients) {
          statuses[user.id] = await this.send(row, user).catch(() => 'failed' as const);
          if (!(await this.store.progress(row, { last: row.last }))) break;
        }
      } catch {
        for (const id of Object.keys(statuses)) if (statuses[id] === 'pending') statuses[id] = 'failed';
        await this.store.progress(row, { last: row.last });
      }
    }
    return claimed;
  }

  private async send(row: ScheduleRow, user: User): Promise<ReportDeliveryStatus> {
    const { workspaceId: ws, reportId } = row;
    const url = new URL('/api/v1/reports/custom/saved/' + reportId + '/download', this.appUrl);
    url.searchParams.set('link', this.linkId(row, user.id));
    const subject = 'Your scheduled report is ready';
    const instructions = 'Sign in to CRM Studio before opening this link. It expires within 24 hours.';
    const result = await this.mail.sendTransactionalEmail(ws, {
      eventType: 'custom',
      documentType: 'scheduled_report',
      documentId: reportId,
      to: user.email,
      subject,
      text: instructions + '\n' + url.href,
      html: `<p>${instructions}</p><p><a href="${url.href}">Download ${row.config.format.toUpperCase()}</a></p>`,
      enforcePolicy: true,
      authorizeTransientSend: async () => {
        const recipient = await this.recipient(row, user.id);
        const current = await this.store.get(ws, reportId);
        return (
          recipient?.email === user.email &&
          current?.runId === row.runId &&
          current.version === row.version &&
          !!current.expiresAt &&
          current.expiresAt.getTime() > Date.now()
        );
      },
    });
    if (result.status === 'sent') return 'sent';
    if (result.status === 'skipped' || result.status === 'throttled') return 'skipped';
    return result.status === 'failed' ? 'failed' : 'uncertain';
  }
}

import { randomUUID } from 'node:crypto';
import type { BillingStore } from './billing-store.js';
import type { WebhookDispatcher } from './webhook-dispatcher.js';
import { readRecordPolicy, subscriptionRows } from '@crm-studio/shared';
import { and, eq, lte, or, sql, reminders, type DbClient } from '@crm-studio/db';
import {
  lastOccurrence,
  nextNotice,
  occurrences,
  reminderSchema,
  reminderScopes,
  type AuthUserSummary,
  type ReminderDto,
  type ReminderInput,
  type ReminderList,
} from '@crm-studio/shared';
import { writeStructuredLog } from '../lib/logger.js';
import { escapeHtmlText } from '../lib/sanitize.js';
import type { AuthService } from './auth-service.js';
import type { PmStore } from './pm-store.js';
import type { NotificationService } from './notification-service.js';

type Row = typeof reminders.$inferSelect;
interface ReminderStore {
  list(ws: string, due?: Date): Promise<Row[]>;
  insert(row: Row): Promise<void>;
  change(row: Row, next: Row | null): Promise<boolean>;
  claim(row: Row, nextAlert: Date | null): Promise<boolean>;
}
export class MemoryReminderStore implements ReminderStore {
  private rows = new Map<string, Row>();
  async list(ws: string, due?: Date) {
    return [...this.rows.values()].filter(r => r.workspaceId === ws && (!due || r.subscriptionId || (r.nextAlert && r.nextAlert <= due)));
  }
  async insert(row: Row) {
    if (
      row.subscriptionId &&
      [...this.rows.values()].some(r => r.workspaceId === row.workspaceId && r.authorId === row.authorId && r.subscriptionId === row.subscriptionId)
    )
      throw duplicateLink();
    this.rows.set(row.id, row);
  }
  async change(row: Row, next: Row | null) {
    if (this.rows.get(row.id) !== row) return false;
    if (next) this.rows.set(row.id, next);
    else this.rows.delete(row.id);
    return true;
  }
  async claim(row: Row, nextAlert: Date | null) {
    return this.change(row, { ...row, nextAlert });
  }
}
export class DrizzleReminderStore implements ReminderStore {
  constructor(private db: DbClient) {}
  list(ws: string, due?: Date) {
    return this.db
      .select()
      .from(reminders)
      .where(and(eq(reminders.workspaceId, ws), due ? or(lte(reminders.nextAlert, due), sql`${reminders.subscriptionId} is not null`) : undefined));
  }
  async insert(row: Row) {
    if (!(await this.db.insert(reminders).values(row).onConflictDoNothing().returning({ id: reminders.id })).length) throw duplicateLink();
  }
  private match(row: Row) {
    return and(eq(reminders.workspaceId, row.workspaceId), eq(reminders.id, row.id), eq(reminders.revision, row.revision));
  }
  async change(row: Row, next: Row | null) {
    const query = next
      ? this.db.update(reminders).set({ onHold: next.onHold, data: next.data, revision: next.revision, voided: next.voided, nextAlert: next.nextAlert })
      : this.db.delete(reminders);
    return !!(await query.where(this.match(row)).returning()).length;
  }
  async claim(row: Row, nextAlert: Date | null) {
    return !!(
      await this.db
        .update(reminders)
        .set({ nextAlert })
        .where(and(this.match(row), eq(reminders.nextAlert, row.nextAlert!), eq(reminders.voided, false)))
        .returning({ id: reminders.id })
    ).length;
  }
}

export class ReminderError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409 = 400,
  ) {
    super(message);
  }
}
const duplicateLink = () => new ReminderError('You already follow this subscription. Edit the linked reminder instead.', 409);
const canFollow = (actor: ReminderActor) => ['invoices:read', 'reports:read', 'reminders:personal'].every(p => actor.permissions.includes(p));
export type ReminderActor = { workspaceId: string; id: string; permissions: readonly string[] };
export function reminderActor(user: AuthUserSummary): ReminderActor {
  return { workspaceId: user.workspaceId, id: user.id, permissions: user.role.permissions };
}
function can(actor: ReminderActor, audience: ReminderInput['audience']) {
  return actor.permissions.includes(reminderScopes[audience]);
}
function allowed(actor: ReminderActor) {
  return Object.values(reminderScopes).some(p => actor.permissions.includes(p));
}
function asDate(n: number | undefined) {
  return n === undefined ? null : new Date(n);
}
export type ReminderAction = 'create' | 'edit' | 'duplicate' | 'delete' | 'void' | 'unvoid';
export class Reminders {
  constructor(
    private store: ReminderStore,
    private auth: AuthService,
    private pm: PmStore,
    private mail: NotificationService,
    private base: string,
    private billing: BillingStore,
    private hooks: WebhookDispatcher,
  ) {}

  private async emit(row: Row, action: string, occurrence?: number) {
    if (!row.data.webhook) return;
    try {
      // Explicit opt-in. A workspace endpoint must never receive the private title, notes or recipients.
      await this.hooks.emit(row.workspaceId, 'reminder.' + action, {
        reminderId: row.id,
        revision: row.revision,
        kind: row.data.kind,
        audience: row.data.audience,
        linkedToSubscription: !!row.subscriptionId,
        onHold: row.onHold,
        voided: row.voided,
        ...(occurrence !== undefined
          ? { occurrence: new Date(occurrence).toISOString(), scheduledAlert: row.nextAlert?.toISOString() }
          : { nextAlert: row.nextAlert?.toISOString() ?? null }),
      });
    } catch {
      writeStructuredLog('error', 'reminder_webhook_failed', { workspaceId: row.workspaceId, reminderId: row.id });
    }
  }

  private async bills(ws: string) {
    return new Map(subscriptionRows(await this.billing.listRecurringInvoices(ws)).map(r => [r.id, r.nextBill]));
  }

  private async restricted(ws: string) {
    return readRecordPolicy((await this.auth.getWorkspaceRaw(ws))?.settingsJson ?? {}).rules;
  }

  private async reconcile(ws: string, rows: Row[], members: AuthUserSummary[], now: number, viewer?: ReminderActor) {
    if (!rows.some(r => r.subscriptionId && (!viewer || r.authorId === viewer.id))) return rows;
    const [bills, rules] = await Promise.all([this.bills(ws), this.restricted(ws)]);
    const result: Row[] = [];
    for (const row of rows) {
      if (!row.subscriptionId) {
        result.push(row);
        continue;
      }
      const author = members.find(m => m.id === row.authorId);
      if (!author || !canFollow(reminderActor(author)) || rules[author.role.id] || (viewer && (viewer.id !== author.id || !canFollow(viewer)))) continue;
      const date = bills.get(row.subscriptionId);
      const start = date ? date + row.data.start.slice(10) : row.data.start;
      if (row.voided || (start === row.data.start && row.onHold === !date)) {
        result.push(row);
        continue;
      }
      const data = { ...row.data, start };
      const updated = { ...row, data, revision: row.revision + 1, onHold: !date, nextAlert: date ? asDate(nextNotice(data, now)?.at) : null };
      if (await this.store.change(row, updated)) {
        result.push(updated);
        await this.emit(updated, 'updated');
      }
    }
    return result;
  }

  private async directory(actor: ReminderActor) {
    if (!allowed(actor)) throw new ReminderError('Reminder access required.', 403);
    const [members, teams] = await Promise.all([this.auth.listMembers(actor.workspaceId), this.pm.listTeamsForUser(actor.workspaceId, actor.id)]);
    return { members: members.filter(m => m.status === 'active'), teams: teams.filter(t => t.isMember) };
  }

  async list(actor: ReminderActor, now = Date.now()): Promise<ReminderList> {
    const { members, teams } = await this.directory(actor);
    const name = (id: string | null) => members.find(m => m.id === id)?.name ?? 'Former member';
    const ownerId = members.find(m => m.role.key === 'owner')?.id;
    const items: ReminderDto[] = [];
    for (const r of await this.reconcile(actor.workspaceId, await this.store.list(actor.workspaceId), members, now, actor)) {
      const d = r.data;
      const team = teams.find(t => t.id === d.targetId);
      const mine = r.authorId === actor.id;
      const recipient = d.audience === 'workspace' || (d.audience === 'user' && d.targetId === actor.id) || (d.audience === 'team' && !!team);
      if (!(mine && can(actor, d.audience)) && !recipient) continue;
      const audienceName =
        d.audience === 'team' ? (team?.name ?? 'Former team') : d.audience === 'user' ? name(d.targetId) : d.audience === 'workspace' ? 'Everyone' : 'Just me';
      const nextAt = r.onHold ? null : (asDate(occurrences(d, now, Infinity, 1)[0])?.toISOString() ?? null);
      items.push({
        ...d,
        id: r.id,
        revision: r.revision,
        authorId: !mine && ownerId === r.authorId ? null : r.authorId,
        authorName: !mine && ownerId === r.authorId ? 'Workspace administrator' : name(r.authorId),
        audienceName,
        canManage: mine && can(actor, d.audience),
        onHold: r.onHold,
        voided: r.voided,
        nextAt,
        lastAt: nextAt ? null : (asDate(lastOccurrence(d))?.toISOString() ?? null),
        nextAlert: r.nextAlert?.toISOString() ?? null,
      });
    }
    return {
      reminders: items.sort((a, b) => (a.nextAt ?? 'z').localeCompare(b.nextAt ?? 'z')),
      teams: can(actor, 'team') ? teams.map(({ id, name }) => ({ id, name })) : [],
      users: can(actor, 'user')
        ? members.filter(m => m.id !== actor.id && m.role.key !== 'owner' && allowed(reminderActor(m))).map(({ id, name }) => ({ id, name }))
        : [],
    };
  }

  async change(actor: ReminderActor, action: ReminderAction, input: unknown, id?: string, revision?: number, now = Date.now()) {
    const { members, teams } = await this.directory(actor);
    const row = id ? (await this.store.list(actor.workspaceId)).find(r => r.id === id) : undefined;
    if (action !== 'create') {
      if (!row || row.authorId !== actor.id || !can(actor, row.data.audience)) throw new ReminderError('Reminder not found.', 404);
      if (row.subscriptionId && (!canFollow(actor) || (await this.restricted(actor.workspaceId))[members.find(m => m.id === actor.id)?.role.id ?? '']))
        throw new ReminderError('Reminder not found.', 404);
      if (row.revision !== revision) throw new ReminderError('This reminder changed. Refresh and try again.', 409);
    }
    const conflict = () => new ReminderError('This reminder changed. Refresh and try again.', 409);
    if (action === 'delete') {
      if (!(await this.store.change(row!, null))) throw conflict();
      await this.emit(row!, 'deleted');
      return { id: row!.id };
    }
    const parsed = reminderSchema.safeParse(
      action === 'create' || action === 'edit' || (action === 'duplicate' && input && Object.keys(input).length > 0) ? input : row?.data,
    );
    if (!parsed.success) throw new ReminderError(parsed.error.issues[0]?.message ?? 'Invalid reminder.');
    const data = parsed.data;
    if (!can(actor, data.audience)) throw new ReminderError('You cannot schedule for this audience.', 403);
    const fresh = action === 'create' || action === 'duplicate';
    const voided = action === 'void' || (action === 'edit' && row!.voided);
    if (!fresh && action !== 'edit' && voided === row!.voided) throw conflict();
    if (!voided) {
      if (data.audience === 'team' && !teams.some(t => t.id === data.targetId)) throw new ReminderError('Choose a team you belong to.', 403);
      if (data.audience === 'user' && !members.some(m => m.id !== actor.id && m.role.key !== 'owner' && m.id === data.targetId && allowed(reminderActor(m))))
        throw new ReminderError('Choose an active staff member with reminder access.', 403);
    }
    if (action === 'duplicate') delete data.subscriptionId;
    if (!fresh && (data.subscriptionId ?? null) !== row!.subscriptionId) throw new ReminderError('A linked reminder must keep its subscription.');
    let onHold = false;
    if (data.subscriptionId) {
      const member = members.find(m => m.id === actor.id);
      if (!canFollow(actor) || !member || (await this.restricted(actor.workspaceId))[member.role.id])
        throw new ReminderError('Subscription report access is required.', 403);
      const date = (await this.bills(actor.workspaceId)).get(data.subscriptionId);
      if (!date && fresh) throw new ReminderError('Choose a subscription with a scheduled next bill.');
      onHold = !date;
      if (date) data.start = date + data.start.slice(10);
    }
    const notice = voided || onHold ? null : nextNotice(data, now);
    if (!voided && !notice && !data.subscriptionId && action !== 'unvoid') throw new ReminderError('Choose at least one alert in the future.');
    const next: Row = {
      onHold,
      subscriptionId: data.subscriptionId ?? null,
      workspaceId: actor.workspaceId,
      id: fresh ? randomUUID() : row!.id,
      authorId: actor.id,
      createdAt: fresh ? new Date(now) : row!.createdAt,
      revision: fresh ? 1 : row!.revision + 1,
      data,
      voided,
      nextAlert: asDate(notice?.at),
    };
    if (fresh) await this.store.insert(next);
    else if (!(await this.store.change(row!, next))) throw conflict();
    await this.emit(next, fresh ? 'created' : action === 'void' ? 'voided' : action === 'unvoid' ? 'restored' : 'updated');
    return { id: next.id, revision: next.revision, nextAlert: next.nextAlert };
  }

  async tick(ws: string, now = Date.now()) {
    const due = await this.store.list(ws, new Date(now));
    if (!due.length) return 0;
    const members = (await this.auth.listMembers(ws)).filter(m => m.status === 'active' && allowed(reminderActor(m)));
    const emailReady = (await this.mail.getEmailConfig(ws)).enabled;
    let processed = 0;
    for (const row of await this.reconcile(ws, due, members, now)) {
      if (row.onHold || row.voided || !row.nextAlert || +row.nextAlert > now) continue;
      const d = row.data;
      const author = members.find(m => m.id === row.authorId);
      const team = d.audience === 'team' ? await this.pm.teamMemberIds(ws, d.targetId!) : [];
      const valid = author && can(reminderActor(author), d.audience) && (d.audience !== 'team' || team.includes(author.id));
      const recipients = members.filter(
        m => d.audience === 'workspace' || (d.audience === 'team' ? team.includes(m.id) : m.id === (d.targetId ?? row.authorId)),
      );
      // After downtime, skip stale notices without dropping a newer due alert.
      const notice = nextNotice(d, Math.max(row.nextAlert.getTime(), now - 86400000 + 1));
      const next = nextNotice(d, now + 1);
      // Compare and advance before fan-out. Concurrent workers cannot send the same batch twice.
      if (!(await this.store.claim(row, asDate(next?.at))) || !valid || !notice || notice.at > now) continue;
      for (const event of notice.events) {
        await this.emit(row, 'due', event);
        const when = new Date(event).toLocaleString('en-GB', { timeZone: d.timezone, dateStyle: 'medium', timeStyle: 'short' }) + ' ' + d.timezone;
        for (const m of recipients) {
          try {
            await this.pm.createNotification({
              workspaceId: ws,
              recipientId: m.id,
              actorId: author.role.key === 'owner' && author.id !== m.id ? null : row.authorId,
              kind: 'reminder',
              title: d.title,
              body: when,
              entityType: 'reminder',
              entityId: row.id,
            });
            processed++;
            if (d.email && emailReady && m.prefs?.notifications.emailReminders !== false) {
              const link = new URL('/reminders?id=' + row.id, this.base).href;
              await this.mail.sendTransactionalEmail(ws, {
                to: m.email,
                eventType: 'reminder.due',
                subject: 'Scheduled reminder',
                enforcePolicy: true,
                text: d.title + ' · ' + when + ' ' + link,
                html: '<p>' + escapeHtmlText(d.title) + '</p><p>' + escapeHtmlText(when) + '</p><a href="' + escapeHtmlText(link) + '">Open reminder</a>',
                authorizeTransientSend: async () => (await this.store.list(ws)).some(r => r.id === row.id && r.revision === row.revision && !r.voided),
              });
            }
          } catch {
            // A delivery failure must not prevent alerts for the rest of the team.
            writeStructuredLog('error', 'reminder_delivery_failed', { workspaceId: ws, reminderId: row.id });
          }
        }
      }
    }
    return processed;
  }
}

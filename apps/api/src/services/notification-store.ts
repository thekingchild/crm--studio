import { randomUUID } from 'node:crypto';
import {
  and,
  desc,
  emailProviderConfigs,
  eq,
  gte,
  inArray,
  notificationDeliveryLogs,
  notificationTemplates,
  or,
  sql,
  whatsappConfigs,
  workspaces,
  type DbClient,
  type EmailProviderConfigRow,
  type NotificationDeliveryLogRow,
  type NotificationTemplateRow,
  type WhatsappConfigRow,
} from '@crm-studio/db';
import {
  DEFAULT_NOTIFICATION_TEMPLATES,
  normalizeNotificationPolicy,
  type EmailProviderType,
  type NotificationChannel,
  type NotificationDeliveryLogDto,
  type NotificationDeliveryStatus,
  type NotificationEventType,
  type NotificationPolicyDto,
  type NotificationTemplateDto,
} from '@crm-studio/shared';

export interface StoredEmailConfig {
  id: string;
  workspaceId: string;
  provider: EmailProviderType;
  enabled: boolean;
  authMailApproved: boolean;
  fromName: string;
  fromEmail: string;
  replyTo: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  smtpPassEnc: string | null;
  apiKeyEnc: string | null;
  sesRegion: string;
  sesAccessKeyId: string;
  sesSecretAccessKeyEnc: string | null;
  updatedAt: string;
}

export interface StoredWhatsappConfig {
  id: string;
  workspaceId: string;
  enabled: boolean;
  phoneNumberId: string;
  wabaId: string;
  apiVersion: string;
  accessTokenEnc: string | null;
  webhookVerifyTokenEnc: string | null;
  appSecretEnc: string | null;
  defaultLanguage: string;
  sendPdfDocuments: boolean;
  updatedAt: string;
}

export interface CreateDeliveryLogInput {
  deliveryId?: string;
  workspaceId: string;
  customerId?: string | null;
  contactId?: string | null;
  channel: NotificationChannel;
  provider: string;
  eventType: NotificationEventType;
  documentType?: string | null;
  documentId?: string | null;
  recipient: string;
  subject: string;
  bodyPreview: string;
  status?: NotificationDeliveryStatus;
  attachmentName?: string | null;
  publicUrl?: string | null;
  maxAttempts?: number;
  payloadJson?: Record<string, unknown>;
  metadataJson?: Record<string, unknown>;
}

export interface UpdateDeliveryLogInput {
  bodyPreview?: string;
  status?: NotificationDeliveryStatus;
  provider?: string;
  providerMessageId?: string | null;
  attempts?: number;
  errorMessage?: string | null;
  sentAt?: Date | null;
  deliveredAt?: Date | null;
  readAt?: Date | null;
  failedAt?: Date | null;
  metadataJson?: Record<string, unknown>;
}

export interface DeliveryLogWithPayload {
  dto: NotificationDeliveryLogDto;
  workspaceId: string;
  payload: Record<string, unknown>;
}

export type InboxLog = Pick<
  NotificationDeliveryLogDto,
  | 'id'
  | 'customerId'
  | 'contactId'
  | 'channel'
  | 'provider'
  | 'eventType'
  | 'documentType'
  | 'documentId'
  | 'recipient'
  | 'subject'
  | 'bodyPreview'
  | 'status'
  | 'providerMessageId'
  | 'sentAt'
  | 'deliveredAt'
  | 'readAt'
  | 'failedAt'
  | 'createdAt'
  | 'updatedAt'
>;
const inboxEvents: NotificationEventType[] = [
  'ticket.created',
  'ticket.replied',
  'invoice.sent',
  'invoice.upcoming',
  'invoice.overdue',
  'estimate.sent',
  'proposal.sent',
  'credit_note.sent',
  'contract.sent',
  'payment.receipt',
  'custom',
];
export interface NotificationStore {
  listInboxLogs(workspaceId: string): Promise<InboxLog[]>;
  lastEmailSentAt(workspaceId: string): Promise<string | null>;
  getEmailConfig(workspaceId: string): Promise<StoredEmailConfig | null>;
  upsertEmailConfig(workspaceId: string, data: Omit<StoredEmailConfig, 'id' | 'workspaceId' | 'updatedAt'>): Promise<StoredEmailConfig>;

  getWhatsappConfig(workspaceId: string): Promise<StoredWhatsappConfig | null>;
  listAllWhatsappConfigs(): Promise<StoredWhatsappConfig[]>;
  upsertWhatsappConfig(workspaceId: string, data: Omit<StoredWhatsappConfig, 'id' | 'workspaceId' | 'updatedAt'>): Promise<StoredWhatsappConfig>;

  listTemplates(workspaceId: string): Promise<NotificationTemplateDto[]>;
  getTemplate(workspaceId: string, eventType: NotificationEventType, channel: NotificationChannel): Promise<NotificationTemplateDto | null>;
  upsertTemplate(workspaceId: string, data: Omit<NotificationTemplateDto, 'id' | 'updatedAt'>): Promise<NotificationTemplateDto>;

  withWhatsappSendLock<T>(workspaceId: string, run: (store: NotificationStore) => Promise<T>): Promise<T>;
  createDeliveryLog(input: CreateDeliveryLogInput): Promise<DeliveryLogWithPayload>;
  updateDeliveryLog(workspaceId: string, id: string, patch: UpdateDeliveryLogInput, expected?: DeliveryLogVersion): Promise<DeliveryLogWithPayload | null>;
  getDeliveryLog(workspaceId: string, id: string): Promise<DeliveryLogWithPayload | null>;
  findDeliveryLogByProviderMessageId(providerMessageId: string): Promise<DeliveryLogWithPayload | null>;
  listDeliveryLogs(
    workspaceId: string,
    filter?: { customerId?: string; channel?: NotificationChannel; status?: NotificationDeliveryStatus; limit?: number | null },
  ): Promise<NotificationDeliveryLogDto[]>;

  getNotificationPolicy(workspaceId: string): Promise<NotificationPolicyDto>;
  saveNotificationPolicy(workspaceId: string, patch: Partial<NotificationPolicyDto>): Promise<NotificationPolicyDto>;
  countDeliveryLogs(
    workspaceId: string,
    filter: {
      channel?: NotificationChannel;
      recipient?: string;
      eventType?: NotificationEventType;
      documentId?: string;
      statuses?: NotificationDeliveryStatus[];
      since: Date;
    },
  ): Promise<number>;
}

type DeliveryLogVersion = Pick<NotificationDeliveryLogDto, 'status' | 'attempts'>;

function mapEmailRow(r: EmailProviderConfigRow): StoredEmailConfig {
  return {
    id: r.id,
    workspaceId: r.workspaceId,
    provider: r.provider as EmailProviderType,
    enabled: r.enabled,
    authMailApproved: r.authMailApproved,
    fromName: r.fromName,
    fromEmail: r.fromEmail,
    replyTo: r.replyTo,
    smtpHost: r.smtpHost,
    smtpPort: r.smtpPort,
    smtpSecure: r.smtpSecure,
    smtpUser: r.smtpUser,
    smtpPassEnc: r.smtpPassEnc,
    apiKeyEnc: r.apiKeyEnc,
    sesRegion: r.sesRegion,
    sesAccessKeyId: r.sesAccessKeyId,
    sesSecretAccessKeyEnc: r.sesSecretAccessKeyEnc,
    updatedAt: r.updatedAt.toISOString(),
  };
}

function mapWhatsappRow(r: WhatsappConfigRow): StoredWhatsappConfig {
  return {
    id: r.id,
    workspaceId: r.workspaceId,
    enabled: r.enabled,
    phoneNumberId: r.phoneNumberId,
    wabaId: r.wabaId,
    apiVersion: r.apiVersion,
    accessTokenEnc: r.accessTokenEnc,
    webhookVerifyTokenEnc: r.webhookVerifyTokenEnc,
    appSecretEnc: r.appSecretEnc,
    defaultLanguage: r.defaultLanguage,
    sendPdfDocuments: r.sendPdfDocuments,
    updatedAt: r.updatedAt.toISOString(),
  };
}

function mapTemplateRow(r: NotificationTemplateRow): NotificationTemplateDto {
  return {
    id: r.id,
    eventType: r.eventType as NotificationEventType,
    channel: r.channel as NotificationChannel,
    name: r.name,
    subject: r.subject,
    bodyHtml: r.bodyHtml,
    bodyText: r.bodyText,
    whatsappTemplateName: r.whatsappTemplateName,
    whatsappLanguage: r.whatsappLanguage,
    whatsappCtaLabel: r.whatsappCtaLabel,
    attachPdf: r.attachPdf,
    isActive: r.isActive,
    whatsappMapping: r.whatsappMapping,
    updatedAt: r.updatedAt.toISOString(),
  };
}

export const PRIVATE_AUTH_EMAIL_EVENTS: ReadonlySet<string> = new Set(['auth.password_reset', 'auth.staff_invite', 'portal.magic_link']);

function mapLogRow(r: NotificationDeliveryLogRow): DeliveryLogWithPayload {
  const privateAuthEmail = PRIVATE_AUTH_EMAIL_EVENTS.has(r.eventType);
  return {
    workspaceId: r.workspaceId,
    payload: r.payloadJson ?? {},
    dto: {
      id: r.id,
      customerId: r.customerId,
      contactId: r.contactId,
      channel: r.channel as NotificationChannel,
      provider: r.provider,
      eventType: r.eventType as NotificationEventType,
      documentType: r.documentType,
      documentId: r.documentId,
      recipient: r.recipient,
      subject: r.subject,
      bodyPreview: privateAuthEmail ? '' : r.bodyPreview,
      status: r.status as NotificationDeliveryStatus,
      providerMessageId: r.providerMessageId,
      attachmentName: r.attachmentName,
      publicUrl: privateAuthEmail ? null : r.publicUrl,
      attempts: r.attempts,
      maxAttempts: r.maxAttempts,
      errorMessage: privateAuthEmail && r.errorMessage ? 'Authentication email delivery failed.' : r.errorMessage,
      sentAt: r.sentAt ? r.sentAt.toISOString() : null,
      deliveredAt: r.deliveredAt ? r.deliveredAt.toISOString() : null,
      readAt: r.readAt ? r.readAt.toISOString() : null,
      failedAt: r.failedAt ? r.failedAt.toISOString() : null,
      metadata: r.metadataJson ?? {},
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    },
  };
}

export class MemoryNotificationStore implements NotificationStore {
  // Internal, live records for the synchronous memory rotation transaction.
  rotationRows(ws: string) {
    return {
      email: [...this.emailConfigs.values()].filter(r => r.workspaceId === ws),
      whatsapp: [...this.whatsappConfigs.values()].filter(r => r.workspaceId === ws),
    };
  }

  private readonly whatsappLocks = new Map<string, Promise<void>>();

  async withWhatsappSendLock<T>(workspaceId: string, run: (store: NotificationStore) => Promise<T>): Promise<T> {
    const previous = this.whatsappLocks.get(workspaceId) ?? Promise.resolve();
    let release = () => {};
    const current = new Promise<void>(resolve => {
      release = resolve;
    });
    this.whatsappLocks.set(workspaceId, current);
    await previous;
    try {
      return await run(this);
    } finally {
      release();
      if (this.whatsappLocks.get(workspaceId) === current) this.whatsappLocks.delete(workspaceId);
    }
  }

  private readonly emailConfigs = new Map<string, StoredEmailConfig>();
  private readonly whatsappConfigs = new Map<string, StoredWhatsappConfig>();
  private readonly templates = new Map<string, NotificationTemplateDto[]>();
  private readonly logs = new Map<string, DeliveryLogWithPayload>();
  private readonly policies = new Map<string, NotificationPolicyDto>();

  private ensureDefaults(workspaceId: string): NotificationTemplateDto[] {
    let list = this.templates.get(workspaceId);
    if (!list) {
      const now = new Date().toISOString();
      list = DEFAULT_NOTIFICATION_TEMPLATES.map(seed => ({
        id: randomUUID(),
        ...seed,
        isActive: seed.isActive ?? true,
        updatedAt: now,
      }));
      this.templates.set(workspaceId, list);
    }
    return list;
  }

  async lastEmailSentAt(workspaceId: string) {
    let latest: string | null = null;
    for (const { dto, workspaceId: scope } of this.logs.values()) {
      if (scope === workspaceId && dto.channel === 'email' && dto.sentAt && (!latest || dto.sentAt > latest)) latest = dto.sentAt;
    }
    return latest;
  }

  async getEmailConfig(workspaceId: string): Promise<StoredEmailConfig | null> {
    return this.emailConfigs.get(workspaceId) ?? null;
  }

  async upsertEmailConfig(workspaceId: string, data: Omit<StoredEmailConfig, 'id' | 'workspaceId' | 'updatedAt'>): Promise<StoredEmailConfig> {
    const existing = this.emailConfigs.get(workspaceId);
    const saved: StoredEmailConfig = {
      id: existing?.id ?? randomUUID(),
      workspaceId,
      ...data,
      updatedAt: new Date().toISOString(),
    };
    this.emailConfigs.set(workspaceId, saved);
    return saved;
  }

  async getWhatsappConfig(workspaceId: string): Promise<StoredWhatsappConfig | null> {
    return this.whatsappConfigs.get(workspaceId) ?? null;
  }

  async listAllWhatsappConfigs(): Promise<StoredWhatsappConfig[]> {
    return [...this.whatsappConfigs.values()];
  }

  async upsertWhatsappConfig(workspaceId: string, data: Omit<StoredWhatsappConfig, 'id' | 'workspaceId' | 'updatedAt'>): Promise<StoredWhatsappConfig> {
    const existing = this.whatsappConfigs.get(workspaceId);
    const saved: StoredWhatsappConfig = {
      id: existing?.id ?? randomUUID(),
      workspaceId,
      ...data,
      updatedAt: new Date().toISOString(),
    };
    this.whatsappConfigs.set(workspaceId, saved);
    return saved;
  }

  async listTemplates(workspaceId: string): Promise<NotificationTemplateDto[]> {
    return [...this.ensureDefaults(workspaceId)];
  }

  async getTemplate(workspaceId: string, eventType: NotificationEventType, channel: NotificationChannel): Promise<NotificationTemplateDto | null> {
    const list = this.ensureDefaults(workspaceId);
    return list.find(t => t.eventType === eventType && t.channel === channel) ?? null;
  }

  async upsertTemplate(workspaceId: string, data: Omit<NotificationTemplateDto, 'id' | 'updatedAt'>): Promise<NotificationTemplateDto> {
    const list = this.ensureDefaults(workspaceId);
    const idx = list.findIndex(t => t.eventType === data.eventType && t.channel === data.channel);
    const now = new Date().toISOString();
    if (idx >= 0) {
      const updated: NotificationTemplateDto = { ...data, id: list[idx]!.id, updatedAt: now };
      list[idx] = updated;
      return updated;
    }
    const created: NotificationTemplateDto = { ...data, id: randomUUID(), updatedAt: now };
    list.push(created);
    return created;
  }

  async createDeliveryLog(input: CreateDeliveryLogInput): Promise<DeliveryLogWithPayload> {
    if (input.deliveryId && this.logs.has(input.deliveryId)) throw new Error('Delivery already recorded');
    const now = new Date().toISOString();
    const record: DeliveryLogWithPayload = {
      workspaceId: input.workspaceId,
      payload: input.payloadJson ?? {},
      dto: {
        id: input.deliveryId ?? randomUUID(),
        customerId: input.customerId ?? null,
        contactId: input.contactId ?? null,
        channel: input.channel,
        provider: input.provider,
        eventType: input.eventType,
        documentType: input.documentType ?? null,
        documentId: input.documentId ?? null,
        recipient: input.recipient,
        subject: input.subject,
        bodyPreview: input.bodyPreview,
        status: input.status ?? 'queued',
        providerMessageId: null,
        attachmentName: input.attachmentName ?? null,
        publicUrl: input.publicUrl ?? null,
        attempts: 0,
        maxAttempts: input.maxAttempts ?? 3,
        errorMessage: null,
        sentAt: null,
        deliveredAt: null,
        readAt: null,
        failedAt: null,
        metadata: input.metadataJson ?? {},
        createdAt: now,
        updatedAt: now,
      },
    };
    this.logs.set(record.dto.id, record);
    return record;
  }

  async updateDeliveryLog(
    workspaceId: string,
    id: string,
    patch: UpdateDeliveryLogInput,
    expected?: DeliveryLogVersion,
  ): Promise<DeliveryLogWithPayload | null> {
    const existing = this.logs.get(id);
    if (!existing || existing.workspaceId !== workspaceId) return null;
    const d = existing.dto;
    if (expected && (expected.status !== d.status || expected.attempts !== d.attempts)) return null;
    if (patch.bodyPreview !== undefined) d.bodyPreview = patch.bodyPreview;
    if (patch.status !== undefined) d.status = patch.status;
    if (patch.provider !== undefined) d.provider = patch.provider;
    if (patch.providerMessageId !== undefined) d.providerMessageId = patch.providerMessageId;
    if (patch.attempts !== undefined) d.attempts = patch.attempts;
    if (patch.errorMessage !== undefined) {
      d.errorMessage = PRIVATE_AUTH_EMAIL_EVENTS.has(d.eventType) && patch.errorMessage ? 'Authentication email delivery failed.' : patch.errorMessage;
    }
    if (patch.sentAt !== undefined) d.sentAt = patch.sentAt ? patch.sentAt.toISOString() : null;
    if (patch.deliveredAt !== undefined) d.deliveredAt = patch.deliveredAt ? patch.deliveredAt.toISOString() : null;
    if (patch.readAt !== undefined) d.readAt = patch.readAt ? patch.readAt.toISOString() : null;
    if (patch.failedAt !== undefined) d.failedAt = patch.failedAt ? patch.failedAt.toISOString() : null;
    if (patch.metadataJson !== undefined) d.metadata = { ...d.metadata, ...patch.metadataJson };
    d.updatedAt = new Date().toISOString();
    return existing;
  }

  async getDeliveryLog(workspaceId: string, id: string): Promise<DeliveryLogWithPayload | null> {
    const rec = this.logs.get(id);
    return rec && rec.workspaceId === workspaceId ? rec : null;
  }

  async findDeliveryLogByProviderMessageId(providerMessageId: string): Promise<DeliveryLogWithPayload | null> {
    for (const rec of this.logs.values()) {
      if (rec.dto.providerMessageId === providerMessageId) return rec;
      if (rec.dto.metadata?.documentMessageId === providerMessageId) return rec;
    }
    return null;
  }

  async listInboxLogs(workspaceId: string) {
    return [...this.logs.values()]
      .filter(row => row.workspaceId === workspaceId && row.dto.customerId && inboxEvents.includes(row.dto.eventType))
      .map(row => row.dto);
  }

  async listDeliveryLogs(
    workspaceId: string,
    filter?: { customerId?: string; channel?: NotificationChannel; status?: NotificationDeliveryStatus; limit?: number | null },
  ): Promise<NotificationDeliveryLogDto[]> {
    const all = [...this.logs.values()]
      .filter(r => r.workspaceId === workspaceId)
      .filter(r => (!filter?.customerId ? true : r.dto.customerId === filter.customerId))
      .filter(r => (!filter?.channel ? true : r.dto.channel === filter.channel))
      .filter(r => (!filter?.status ? true : r.dto.status === filter.status))
      .sort((a, b) => b.dto.createdAt.localeCompare(a.dto.createdAt))
      .map(r => r.dto);
    return filter?.limit ? all.slice(0, filter.limit) : all;
  }

  async getNotificationPolicy(workspaceId: string): Promise<NotificationPolicyDto> {
    return this.policies.get(workspaceId) ?? normalizeNotificationPolicy(null);
  }

  async saveNotificationPolicy(workspaceId: string, patch: Partial<NotificationPolicyDto>): Promise<NotificationPolicyDto> {
    const current = await this.getNotificationPolicy(workspaceId);
    const next = normalizeNotificationPolicy({
      ...current,
      ...patch,
      updatedAt: new Date().toISOString(),
    });
    this.policies.set(workspaceId, next);
    return next;
  }

  async countDeliveryLogs(
    workspaceId: string,
    filter: {
      channel?: NotificationChannel;
      recipient?: string;
      eventType?: NotificationEventType;
      documentId?: string;
      statuses?: NotificationDeliveryStatus[];
      since: Date;
    },
  ): Promise<number> {
    const sinceMs = filter.since.getTime();
    const normalizeRecipient = (value: string) => (filter.channel === 'whatsapp' ? value.replace(/[^0-9]/g, '') : value.trim().toLowerCase());
    const recipient = filter.recipient ? normalizeRecipient(filter.recipient) : undefined;
    let count = 0;
    for (const entry of this.logs.values()) {
      if (entry.workspaceId !== workspaceId) continue;
      const reservedAt = filter.channel === 'whatsapp' ? entry.dto.metadata.whatsappReservedAt : undefined;
      if (Date.parse(typeof reservedAt === 'string' ? reservedAt : entry.dto.createdAt) < sinceMs) continue;
      if (filter.channel && entry.dto.channel !== filter.channel) continue;
      if (recipient && normalizeRecipient(entry.dto.recipient) !== recipient) continue;
      if (filter.eventType && entry.dto.eventType !== filter.eventType) continue;
      if (filter.documentId && entry.dto.documentId !== filter.documentId) continue;
      if (filter.statuses && !filter.statuses.includes(entry.dto.status)) continue;
      const includesDocument =
        filter.channel === 'whatsapp' && (entry.dto.metadata.whatsappUnits === 2 || typeof entry.dto.metadata.documentMessageId === 'string');
      count += includesDocument ? 2 : 1;
    }
    return count;
  }
}

export class DrizzleNotificationStore implements NotificationStore {
  constructor(private readonly db: DbClient) {}

  async withWhatsappSendLock<T>(workspaceId: string, run: (store: NotificationStore) => Promise<T>): Promise<T> {
    return this.db.transaction(async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'whatsapp-send:' + workspaceId}, 0))`);
      return run(new DrizzleNotificationStore(tx));
    });
  }

  async lastEmailSentAt(workspaceId: string) {
    const [row] = await this.db
      .select({ latest: sql<Date | string | null>`max(${notificationDeliveryLogs.sentAt})` })
      .from(notificationDeliveryLogs)
      .where(and(eq(notificationDeliveryLogs.workspaceId, workspaceId), eq(notificationDeliveryLogs.channel, 'email')));
    return row?.latest ? new Date(row.latest).toISOString() : null;
  }

  async getEmailConfig(workspaceId: string): Promise<StoredEmailConfig | null> {
    const [row] = await this.db.select().from(emailProviderConfigs).where(eq(emailProviderConfigs.workspaceId, workspaceId)).limit(1);
    return row ? mapEmailRow(row) : null;
  }

  async upsertEmailConfig(workspaceId: string, data: Omit<StoredEmailConfig, 'id' | 'workspaceId' | 'updatedAt'>): Promise<StoredEmailConfig> {
    const existing = await this.getEmailConfig(workspaceId);
    if (existing) {
      const [row] = await this.db
        .update(emailProviderConfigs)
        .set({ ...data, updatedAt: new Date() })
        .where(eq(emailProviderConfigs.id, existing.id))
        .returning();
      return mapEmailRow(row!);
    }
    const [row] = await this.db
      .insert(emailProviderConfigs)
      .values({ workspaceId, ...data })
      .returning();
    return mapEmailRow(row!);
  }

  async getWhatsappConfig(workspaceId: string): Promise<StoredWhatsappConfig | null> {
    const [row] = await this.db.select().from(whatsappConfigs).where(eq(whatsappConfigs.workspaceId, workspaceId)).limit(1);
    return row ? mapWhatsappRow(row) : null;
  }

  async listAllWhatsappConfigs(): Promise<StoredWhatsappConfig[]> {
    const rows = await this.db.select().from(whatsappConfigs);
    return rows.map(mapWhatsappRow);
  }

  async upsertWhatsappConfig(workspaceId: string, data: Omit<StoredWhatsappConfig, 'id' | 'workspaceId' | 'updatedAt'>): Promise<StoredWhatsappConfig> {
    const existing = await this.getWhatsappConfig(workspaceId);
    if (existing) {
      const [row] = await this.db
        .update(whatsappConfigs)
        .set({ ...data, updatedAt: new Date() })
        .where(eq(whatsappConfigs.id, existing.id))
        .returning();
      return mapWhatsappRow(row!);
    }
    const [row] = await this.db
      .insert(whatsappConfigs)
      .values({ workspaceId, ...data })
      .returning();
    return mapWhatsappRow(row!);
  }

  private async ensureDefaultTemplates(workspaceId: string): Promise<void> {
    const existing = await this.db
      .select({ eventType: notificationTemplates.eventType, channel: notificationTemplates.channel })
      .from(notificationTemplates)
      .where(eq(notificationTemplates.workspaceId, workspaceId));
    const stored = new Set(existing.map(row => `${row.eventType}:${row.channel}`));
    const seeds = existing.length
      ? DEFAULT_NOTIFICATION_TEMPLATES.filter(seed => seed.eventType === 'ticket.created' && seed.channel === 'whatsapp')
      : DEFAULT_NOTIFICATION_TEMPLATES;
    const missing = seeds.filter(seed => !stored.has(`${seed.eventType}:${seed.channel}`));
    if (!missing.length) return;
    await this.db
      .insert(notificationTemplates)
      .values(
        missing.map(seed => ({
          workspaceId,
          ...seed,
          isActive: seed.isActive ?? true,
        })),
      )
      .onConflictDoNothing();
  }

  async listTemplates(workspaceId: string): Promise<NotificationTemplateDto[]> {
    await this.ensureDefaultTemplates(workspaceId);
    const rows = await this.db.select().from(notificationTemplates).where(eq(notificationTemplates.workspaceId, workspaceId));
    return rows.map(mapTemplateRow);
  }

  async getTemplate(workspaceId: string, eventType: NotificationEventType, channel: NotificationChannel): Promise<NotificationTemplateDto | null> {
    await this.ensureDefaultTemplates(workspaceId);
    const [row] = await this.db
      .select()
      .from(notificationTemplates)
      .where(
        and(eq(notificationTemplates.workspaceId, workspaceId), eq(notificationTemplates.eventType, eventType), eq(notificationTemplates.channel, channel)),
      )
      .limit(1);
    return row ? mapTemplateRow(row) : null;
  }

  async upsertTemplate(workspaceId: string, data: Omit<NotificationTemplateDto, 'id' | 'updatedAt'>): Promise<NotificationTemplateDto> {
    const existing = await this.getTemplate(workspaceId, data.eventType, data.channel);
    if (existing) {
      const [row] = await this.db
        .update(notificationTemplates)
        .set({ ...data, updatedAt: new Date() })
        .where(eq(notificationTemplates.id, existing.id))
        .returning();
      return mapTemplateRow(row!);
    }
    const [row] = await this.db
      .insert(notificationTemplates)
      .values({ workspaceId, ...data })
      .returning();
    return mapTemplateRow(row!);
  }

  async createDeliveryLog(input: CreateDeliveryLogInput): Promise<DeliveryLogWithPayload> {
    const [row] = await this.db
      .insert(notificationDeliveryLogs)
      .values({
        id: input.deliveryId,
        workspaceId: input.workspaceId,
        customerId: input.customerId ?? null,
        contactId: input.contactId ?? null,
        channel: input.channel,
        provider: input.provider,
        eventType: input.eventType,
        documentType: input.documentType ?? null,
        documentId: input.documentId ?? null,
        recipient: input.recipient,
        subject: input.subject,
        bodyPreview: input.bodyPreview,
        status: input.status ?? 'queued',
        attachmentName: input.attachmentName ?? null,
        publicUrl: input.publicUrl ?? null,
        maxAttempts: input.maxAttempts ?? 3,
        payloadJson: input.payloadJson ?? {},
        metadataJson: input.metadataJson ?? {},
      })
      .returning();
    return mapLogRow(row!);
  }

  async updateDeliveryLog(
    workspaceId: string,
    id: string,
    patch: UpdateDeliveryLogInput,
    expected?: DeliveryLogVersion,
  ): Promise<DeliveryLogWithPayload | null> {
    const existing = await this.getDeliveryLog(workspaceId, id);
    if (!existing) return null;
    const [row] = await this.db
      .update(notificationDeliveryLogs)
      .set({
        ...(patch.bodyPreview !== undefined ? { bodyPreview: patch.bodyPreview } : {}),
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.provider !== undefined ? { provider: patch.provider } : {}),
        ...(patch.providerMessageId !== undefined ? { providerMessageId: patch.providerMessageId } : {}),
        ...(patch.attempts !== undefined ? { attempts: patch.attempts } : {}),
        ...(patch.errorMessage !== undefined ? { errorMessage: patch.errorMessage } : {}),
        ...(patch.sentAt !== undefined ? { sentAt: patch.sentAt } : {}),
        ...(patch.deliveredAt !== undefined ? { deliveredAt: patch.deliveredAt } : {}),
        ...(patch.readAt !== undefined ? { readAt: patch.readAt } : {}),
        ...(patch.failedAt !== undefined ? { failedAt: patch.failedAt } : {}),
        ...(patch.metadataJson !== undefined ? { metadataJson: { ...existing.dto.metadata, ...patch.metadataJson } } : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(notificationDeliveryLogs.workspaceId, workspaceId),
          eq(notificationDeliveryLogs.id, id),
          expected ? eq(notificationDeliveryLogs.status, expected.status) : undefined,
          expected ? eq(notificationDeliveryLogs.attempts, expected.attempts) : undefined,
        ),
      )
      .returning();
    return row ? mapLogRow(row) : null;
  }

  async getDeliveryLog(workspaceId: string, id: string): Promise<DeliveryLogWithPayload | null> {
    const [row] = await this.db
      .select()
      .from(notificationDeliveryLogs)
      .where(and(eq(notificationDeliveryLogs.workspaceId, workspaceId), eq(notificationDeliveryLogs.id, id)))
      .limit(1);
    return row ? mapLogRow(row) : null;
  }

  async findDeliveryLogByProviderMessageId(providerMessageId: string): Promise<DeliveryLogWithPayload | null> {
    const [row] = await this.db
      .select()
      .from(notificationDeliveryLogs)
      .where(
        or(
          eq(notificationDeliveryLogs.providerMessageId, providerMessageId),
          sql`${notificationDeliveryLogs.metadataJson}->>'documentMessageId' = ${providerMessageId}`,
        ),
      )
      .limit(1);
    return row ? mapLogRow(row) : null;
  }

  async listInboxLogs(workspaceId: string): Promise<InboxLog[]> {
    // Don't load provider payloads, attachments, public URLs or other delivery metadata.
    const {
      id,
      customerId,
      contactId,
      channel,
      provider,
      eventType,
      documentType,
      documentId,
      recipient,
      subject,
      bodyPreview,
      status,
      providerMessageId,
      sentAt,
      deliveredAt,
      readAt,
      failedAt,
      createdAt,
      updatedAt,
    } = notificationDeliveryLogs;
    const rows = await this.db
      .select({
        id,
        customerId,
        contactId,
        channel,
        provider,
        eventType,
        documentType,
        documentId,
        recipient,
        subject,
        bodyPreview,
        status,
        providerMessageId,
        sentAt,
        deliveredAt,
        readAt,
        failedAt,
        createdAt,
        updatedAt,
      })
      .from(notificationDeliveryLogs)
      .where(
        and(
          eq(notificationDeliveryLogs.workspaceId, workspaceId),
          sql`${notificationDeliveryLogs.customerId} is not null`,
          inArray(notificationDeliveryLogs.eventType, inboxEvents),
        ),
      );
    return rows.map(row => ({
      ...row,
      channel: row.channel as NotificationChannel,
      eventType: row.eventType as NotificationEventType,
      status: row.status as NotificationDeliveryStatus,
      sentAt: row.sentAt?.toISOString() ?? null,
      deliveredAt: row.deliveredAt?.toISOString() ?? null,
      readAt: row.readAt?.toISOString() ?? null,
      failedAt: row.failedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));
  }

  async listDeliveryLogs(
    workspaceId: string,
    filter?: { customerId?: string; channel?: NotificationChannel; status?: NotificationDeliveryStatus; limit?: number | null },
  ): Promise<NotificationDeliveryLogDto[]> {
    const conds = [eq(notificationDeliveryLogs.workspaceId, workspaceId)];
    if (filter?.customerId) conds.push(eq(notificationDeliveryLogs.customerId, filter.customerId));
    if (filter?.channel) conds.push(eq(notificationDeliveryLogs.channel, filter.channel));
    if (filter?.status) conds.push(eq(notificationDeliveryLogs.status, filter.status));
    const q = this.db
      .select()
      .from(notificationDeliveryLogs)
      .where(and(...conds))
      .orderBy(desc(notificationDeliveryLogs.createdAt));
    const rows = await (filter?.limit === null && filter.customerId ? q : q.limit(filter?.limit ?? 100));
    return rows.map(r => mapLogRow(r).dto);
  }

  async getNotificationPolicy(workspaceId: string): Promise<NotificationPolicyDto> {
    const [ws] = await this.db.select({ settingsJson: workspaces.settingsJson }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
    const raw = (ws?.settingsJson as Record<string, unknown> | undefined)?.notificationPolicy as Record<string, unknown> | undefined;
    return normalizeNotificationPolicy(raw ?? null);
  }

  async saveNotificationPolicy(workspaceId: string, patch: Partial<NotificationPolicyDto>): Promise<NotificationPolicyDto> {
    const [ws] = await this.db.select({ settingsJson: workspaces.settingsJson }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
    const existingSettings = ((ws?.settingsJson ?? {}) as Record<string, unknown>) || {};
    const current = normalizeNotificationPolicy((existingSettings.notificationPolicy as Record<string, unknown> | undefined) ?? null);
    const next = normalizeNotificationPolicy({
      ...current,
      ...patch,
      updatedAt: new Date().toISOString(),
    });
    await this.db
      .update(workspaces)
      .set({
        settingsJson: sql`${workspaces.settingsJson} || ${JSON.stringify({ notificationPolicy: next })}::jsonb`,
        updatedAt: new Date(),
      })
      .where(eq(workspaces.id, workspaceId));
    return next;
  }

  async countDeliveryLogs(
    workspaceId: string,
    filter: {
      channel?: NotificationChannel;
      recipient?: string;
      eventType?: NotificationEventType;
      documentId?: string;
      statuses?: NotificationDeliveryStatus[];
      since: Date;
    },
  ): Promise<number> {
    const since =
      filter.channel === 'whatsapp'
        ? sql`coalesce((${notificationDeliveryLogs.metadataJson}->>'whatsappReservedAt')::timestamptz, ${notificationDeliveryLogs.createdAt}) >= ${filter.since.toISOString()}::timestamptz`
        : gte(notificationDeliveryLogs.createdAt, filter.since);
    const conds = [eq(notificationDeliveryLogs.workspaceId, workspaceId), since];
    if (filter.channel) conds.push(eq(notificationDeliveryLogs.channel, filter.channel));
    if (filter.recipient) {
      conds.push(
        filter.channel === 'whatsapp'
          ? sql`regexp_replace(${notificationDeliveryLogs.recipient}, '[^0-9]', '', 'g') = ${filter.recipient.replace(/[^0-9]/g, '')}`
          : sql`lower(${notificationDeliveryLogs.recipient}) = ${filter.recipient.trim().toLowerCase()}`,
      );
    }
    if (filter.eventType) conds.push(eq(notificationDeliveryLogs.eventType, filter.eventType));
    if (filter.documentId) conds.push(eq(notificationDeliveryLogs.documentId, filter.documentId));
    if (filter.statuses && filter.statuses.length > 0) conds.push(inArray(notificationDeliveryLogs.status, filter.statuses));
    const [row] = await this.db
      .select({
        cnt:
          filter.channel === 'whatsapp'
            ? sql<number>`coalesce(sum(case when ${notificationDeliveryLogs.metadataJson}->>'whatsappUnits' = '2'
            or ${notificationDeliveryLogs.metadataJson}->>'documentMessageId' is not null then 2 else 1 end), 0)::int`
            : sql<number>`count(*)::int`,
      })
      .from(notificationDeliveryLogs)
      .where(and(...conds));
    return Number(row?.cnt ?? 0);
  }
}

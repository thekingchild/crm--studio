import { randomBytes, randomUUID } from 'node:crypto';
import { activityLogs, and, apiKeys, desc, eq, idempotencyKeys, isNull, sql, webhookDeliveries, webhookEndpoints, type DbClient } from '@crm-studio/db';
import type {
  ApiKeyDto,
  AuditLogDto,
  CreateApiKeyResponseDto,
  CreateWebhookEndpointResponseDto,
  Permission,
  WebhookDeliveryDto,
  WebhookDeliveryStatus,
  WebhookEndpointDto,
  WebhookEventType,
} from '@crm-studio/shared';
import { decryptSecret, encryptSecret, sha256Hex } from '../lib/crypto.js';

export interface ResolvedApiKeyContext {
  id: string;
  workspaceId: string;
  createdById: string | null;
  name: string;
  keyPrefix: string;
  scopes: Permission[];
  rateLimitPerMin: number;
}

export interface StoredIdempotencyRecord {
  workspaceId: string;
  idempotencyKey: string;
  method: string;
  path: string;
  requestHash: string;
  statusCode: number;
  responseBody: unknown;
  expiresAt: Date;
}

export interface WebhookEndpointWithSecret extends WebhookEndpointDto {
  signingSecret: string;
}

export interface CreateApiKeyInput {
  name: string;
  scopes: Permission[];
  rateLimitPerMin?: number;
  expiresAt?: string | null;
}

export interface CreateWebhookEndpointInput {
  name: string;
  url: string;
  events: WebhookEventType[];
  description?: string;
  isActive?: boolean;
}

export interface UpdateWebhookEndpointInput {
  name?: string;
  url?: string;
  events?: WebhookEventType[];
  description?: string;
  isActive?: boolean;
}

export interface CreateWebhookDeliveryInput {
  workspaceId: string;
  endpointId: string;
  eventType: string;
  eventId: string;
  payloadJson: Record<string, unknown>;
  signature: string;
  status: WebhookDeliveryStatus;
  statusCode: number | null;
  responseBody: string;
  errorMessage: string | null;
  attempts: number;
  maxAttempts?: number;
  nextRetryAt?: Date | null;
  deliveredAt?: Date | null;
}

export interface RecordAuditLogInput {
  workspaceId: string;
  actorId?: string | null;
  actorType: 'user' | 'client' | 'api_key' | 'mcp_agent' | 'system';
  verb: string;
  entityType: string;
  entityId?: string | null;
  projectId?: string | null;
  metadataJson?: Record<string, unknown>;
}

export interface PlatformStore {
  // API Keys
  listApiKeys(workspaceId: string): Promise<ApiKeyDto[]>;
  createApiKey(workspaceId: string, createdById: string | null, input: CreateApiKeyInput): Promise<CreateApiKeyResponseDto>;
  updateApiKeyScopes(workspaceId: string, apiKeyId: string, scopes: Permission[]): Promise<ApiKeyDto | null>;
  revokeApiKey(workspaceId: string, apiKeyId: string): Promise<boolean>;
  resolveApiKey(plainTextKey: string): Promise<ResolvedApiKeyContext | null>;

  // Idempotency
  getIdempotencyRecord(workspaceId: string, key: string, method: string, path: string): Promise<StoredIdempotencyRecord | null>;
  saveIdempotencyRecord(record: StoredIdempotencyRecord): Promise<void>;

  // Outgoing Webhooks
  listWebhookEndpoints(workspaceId: string): Promise<WebhookEndpointDto[]>;
  listActiveWebhookEndpointsForEvent(workspaceId: string, eventType: string): Promise<WebhookEndpointWithSecret[]>;
  getWebhookEndpointWithSecret(workspaceId: string, endpointId: string): Promise<WebhookEndpointWithSecret | null>;
  createWebhookEndpoint(workspaceId: string, createdById: string | null, input: CreateWebhookEndpointInput): Promise<CreateWebhookEndpointResponseDto>;
  updateWebhookEndpoint(workspaceId: string, endpointId: string, patch: UpdateWebhookEndpointInput): Promise<WebhookEndpointDto | null>;
  deleteWebhookEndpoint(workspaceId: string, endpointId: string): Promise<boolean>;
  recordWebhookEndpointOutcome(workspaceId: string, endpointId: string, statusCode: number | null, succeeded: boolean): Promise<void>;

  // Webhook Deliveries
  listWebhookDeliveries(workspaceId: string, endpointId?: string, limit?: number): Promise<WebhookDeliveryDto[]>;
  getWebhookDelivery(workspaceId: string, deliveryId: string): Promise<WebhookDeliveryDto | null>;
  rescheduleExhaustedWebhookDelivery(workspaceId: string, deliveryId: string): Promise<WebhookDeliveryDto | null>;
  createWebhookDelivery(input: CreateWebhookDeliveryInput): Promise<WebhookDeliveryDto>;
  updateWebhookDelivery(
    workspaceId: string,
    deliveryId: string,
    patch: Partial<{
      status: WebhookDeliveryStatus;
      signature: string;
      statusCode: number | null;
      responseBody: string;
      errorMessage: string | null;
      attempts: number;
      nextRetryAt: Date | null;
      deliveredAt: Date | null;
    }>,
  ): Promise<WebhookDeliveryDto | null>;

  // Audit Logs
  recordAuditLog(input: RecordAuditLogInput): Promise<AuditLogDto>;
  listAuditLogs(workspaceId: string, filters?: { actorType?: string; entityType?: string; limit?: number }): Promise<AuditLogDto[]>;
}

function generateApiKeyPlaintext(): { plainTextKey: string; keyPrefix: string; keyHash: string } {
  const token = randomBytes(24).toString('base64url');
  const plainTextKey = `crm_live_${token}`;
  const keyPrefix = plainTextKey.slice(0, 16);
  const keyHash = sha256Hex(plainTextKey);
  return { plainTextKey, keyPrefix, keyHash };
}

function generateWebhookSecret(): { secret: string; preview: string } {
  const secret = `whsec_${randomBytes(24).toString('hex')}`;
  const preview = `${secret.slice(0, 12)}...${secret.slice(-4)}`;
  return { secret, preview };
}

function isUuid(v: string | null | undefined): boolean {
  return Boolean(v && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v));
}

export class MemoryPlatformStore implements PlatformStore {
  hasKeyHash(hash: string) {
    return [...this.keys.values()].some(row => row.keyHash === hash);
  }

  // Internal, live records for the synchronous memory rotation transaction.
  rotationRows(ws: string) {
    return { webhook: [...this.endpoints.values()].filter(r => r.workspaceId === ws), api_key: [...this.keys.values()].filter(r => r.workspaceId === ws) };
  }

  private readonly keys = new Map<string, ApiKeyDto & { keyHash: string }>();
  private readonly idempotency = new Map<string, StoredIdempotencyRecord>();
  private readonly endpoints = new Map<string, WebhookEndpointWithSecret>();
  private readonly deliveries: WebhookDeliveryDto[] = [];
  private readonly audits: AuditLogDto[] = [];

  async listApiKeys(workspaceId: string): Promise<ApiKeyDto[]> {
    return [...this.keys.values()]
      .filter(k => k.workspaceId === workspaceId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(({ keyHash: _h, ...dto }) => dto);
  }

  async createApiKey(workspaceId: string, createdById: string | null, input: CreateApiKeyInput): Promise<CreateApiKeyResponseDto> {
    const { plainTextKey, keyPrefix, keyHash } = generateApiKeyPlaintext();
    const now = new Date().toISOString();
    const record: ApiKeyDto & { keyHash: string } = {
      id: randomUUID(),
      workspaceId,
      name: input.name.trim(),
      keyPrefix,
      keyHash,
      scopes: [...new Set(input.scopes)],
      rateLimitPerMin: Math.max(10, Math.min(6000, input.rateLimitPerMin ?? 120)),
      expiresAt: input.expiresAt ?? null,
      lastUsedAt: null,
      revokedAt: null,
      createdById,
      createdAt: now,
      updatedAt: now,
    };
    this.keys.set(record.id, record);
    const { keyHash: _h, ...dto } = record;
    return { apiKey: dto, plainTextKey };
  }

  async updateApiKeyScopes(workspaceId: string, apiKeyId: string, scopes: Permission[]): Promise<ApiKeyDto | null> {
    const key = this.keys.get(apiKeyId);
    if (!key || key.workspaceId !== workspaceId || key.revokedAt || (key.expiresAt && Date.parse(key.expiresAt) <= Date.now())) return null;
    key.scopes = [...new Set(scopes)];
    key.updatedAt = new Date().toISOString();
    const { keyHash: _hash, ...dto } = key;
    return dto;
  }

  async revokeApiKey(workspaceId: string, apiKeyId: string): Promise<boolean> {
    const found = this.keys.get(apiKeyId);
    if (!found || found.workspaceId !== workspaceId) return false;
    found.revokedAt = new Date().toISOString();
    found.updatedAt = found.revokedAt;
    return true;
  }

  async resolveApiKey(plainTextKey: string): Promise<ResolvedApiKeyContext | null> {
    const hash = sha256Hex(plainTextKey);
    const now = Date.now();
    for (const k of this.keys.values()) {
      if (k.keyHash !== hash) continue;
      if (k.revokedAt) return null;
      if (k.expiresAt && Date.parse(k.expiresAt) < now) return null;
      k.lastUsedAt = new Date().toISOString();
      return {
        id: k.id,
        workspaceId: k.workspaceId,
        createdById: k.createdById,
        name: k.name,
        keyPrefix: k.keyPrefix,
        scopes: k.scopes,
        rateLimitPerMin: k.rateLimitPerMin,
      };
    }
    return null;
  }

  private idempKey(workspaceId: string, key: string, method: string, path: string): string {
    return `${workspaceId}:${method.toUpperCase()}:${path}:${key}`;
  }

  async getIdempotencyRecord(workspaceId: string, key: string, method: string, path: string): Promise<StoredIdempotencyRecord | null> {
    const k = this.idempKey(workspaceId, key, method, path);
    const found = this.idempotency.get(k);
    if (!found) return null;
    if (found.expiresAt.getTime() < Date.now()) {
      this.idempotency.delete(k);
      return null;
    }
    return found;
  }

  async saveIdempotencyRecord(record: StoredIdempotencyRecord): Promise<void> {
    const k = this.idempKey(record.workspaceId, record.idempotencyKey, record.method, record.path);
    this.idempotency.set(k, record);
  }

  async listWebhookEndpoints(workspaceId: string): Promise<WebhookEndpointDto[]> {
    return [...this.endpoints.values()]
      .filter(e => e.workspaceId === workspaceId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(({ signingSecret: _s, ...dto }) => dto);
  }

  async listActiveWebhookEndpointsForEvent(workspaceId: string, eventType: string): Promise<WebhookEndpointWithSecret[]> {
    return [...this.endpoints.values()].filter(
      e => e.workspaceId === workspaceId && e.isActive && (e.events.length === 0 || e.events.includes(eventType as WebhookEventType)),
    );
  }

  async getWebhookEndpointWithSecret(workspaceId: string, endpointId: string): Promise<WebhookEndpointWithSecret | null> {
    const ep = this.endpoints.get(endpointId);
    if (!ep || ep.workspaceId !== workspaceId) return null;
    return ep;
  }

  async createWebhookEndpoint(workspaceId: string, _createdById: string | null, input: CreateWebhookEndpointInput): Promise<CreateWebhookEndpointResponseDto> {
    const { secret, preview } = generateWebhookSecret();
    const now = new Date().toISOString();
    const ep: WebhookEndpointWithSecret = {
      id: randomUUID(),
      workspaceId,
      name: input.name.trim(),
      url: input.url.trim(),
      secretPreview: preview,
      signingSecret: secret,
      events: [...new Set(input.events)],
      isActive: input.isActive ?? true,
      description: input.description?.trim() ?? '',
      lastTriggeredAt: null,
      lastStatusCode: null,
      failureCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.endpoints.set(ep.id, ep);
    const { signingSecret: _s, ...dto } = ep;
    return { endpoint: dto, signingSecret: secret };
  }

  async updateWebhookEndpoint(workspaceId: string, endpointId: string, patch: UpdateWebhookEndpointInput): Promise<WebhookEndpointDto | null> {
    const ep = this.endpoints.get(endpointId);
    if (!ep || ep.workspaceId !== workspaceId) return null;
    if (patch.name !== undefined) ep.name = patch.name.trim();
    if (patch.url !== undefined) ep.url = patch.url.trim();
    if (patch.events !== undefined) ep.events = [...new Set(patch.events)];
    if (patch.description !== undefined) ep.description = patch.description.trim();
    if (patch.isActive !== undefined) ep.isActive = patch.isActive;
    ep.updatedAt = new Date().toISOString();
    const { signingSecret: _s, ...dto } = ep;
    return dto;
  }

  async deleteWebhookEndpoint(workspaceId: string, endpointId: string): Promise<boolean> {
    const ep = this.endpoints.get(endpointId);
    if (!ep || ep.workspaceId !== workspaceId) return false;
    this.endpoints.delete(endpointId);
    return true;
  }

  async recordWebhookEndpointOutcome(workspaceId: string, endpointId: string, statusCode: number | null, succeeded: boolean): Promise<void> {
    const ep = this.endpoints.get(endpointId);
    if (!ep || ep.workspaceId !== workspaceId) return;
    ep.lastTriggeredAt = new Date().toISOString();
    ep.lastStatusCode = statusCode;
    ep.failureCount = succeeded ? 0 : ep.failureCount + 1;
    ep.updatedAt = ep.lastTriggeredAt;
  }

  async listWebhookDeliveries(workspaceId: string, endpointId?: string, limit = 100): Promise<WebhookDeliveryDto[]> {
    return this.deliveries
      .filter(d => d.workspaceId === workspaceId && (!endpointId || d.endpointId === endpointId))
      .slice(0, limit)
      .map(d => {
        const ep = this.endpoints.get(d.endpointId);
        return { ...d, endpointName: ep?.name, endpointUrl: ep?.url };
      });
  }

  async getWebhookDelivery(workspaceId: string, deliveryId: string): Promise<WebhookDeliveryDto | null> {
    const found = this.deliveries.find(d => d.workspaceId === workspaceId && d.id === deliveryId);
    if (!found) return null;
    const ep = this.endpoints.get(found.endpointId);
    return { ...found, endpointName: ep?.name, endpointUrl: ep?.url };
  }

  async createWebhookDelivery(input: CreateWebhookDeliveryInput): Promise<WebhookDeliveryDto> {
    const now = new Date().toISOString();
    const dto: WebhookDeliveryDto = {
      id: randomUUID(),
      workspaceId: input.workspaceId,
      endpointId: input.endpointId,
      eventType: input.eventType,
      eventId: input.eventId,
      status: input.status,
      statusCode: input.statusCode,
      responseBody: input.responseBody,
      errorMessage: input.errorMessage,
      attempts: input.attempts,
      maxAttempts: input.maxAttempts ?? 5,
      signature: input.signature,
      payloadJson: input.payloadJson,
      nextRetryAt: input.nextRetryAt ? input.nextRetryAt.toISOString() : null,
      deliveredAt: input.deliveredAt ? input.deliveredAt.toISOString() : null,
      createdAt: now,
    };
    this.deliveries.unshift(dto);
    const ep = this.endpoints.get(dto.endpointId);
    return { ...dto, endpointName: ep?.name, endpointUrl: ep?.url };
  }

  async updateWebhookDelivery(
    workspaceId: string,
    deliveryId: string,
    patch: Partial<{
      status: WebhookDeliveryStatus;
      signature: string;
      statusCode: number | null;
      responseBody: string;
      errorMessage: string | null;
      attempts: number;
      nextRetryAt: Date | null;
      deliveredAt: Date | null;
    }>,
  ): Promise<WebhookDeliveryDto | null> {
    const found = this.deliveries.find(d => d.workspaceId === workspaceId && d.id === deliveryId);
    if (!found) return null;
    if (patch.signature !== undefined) found.signature = patch.signature;
    if (patch.status !== undefined) found.status = patch.status;
    if (patch.statusCode !== undefined) found.statusCode = patch.statusCode;
    if (patch.responseBody !== undefined) found.responseBody = patch.responseBody;
    if (patch.errorMessage !== undefined) found.errorMessage = patch.errorMessage;
    if (patch.attempts !== undefined) found.attempts = patch.attempts;
    if (patch.nextRetryAt !== undefined) found.nextRetryAt = patch.nextRetryAt ? patch.nextRetryAt.toISOString() : null;
    if (patch.deliveredAt !== undefined) found.deliveredAt = patch.deliveredAt ? patch.deliveredAt.toISOString() : null;
    const ep = this.endpoints.get(found.endpointId);
    return { ...found, endpointName: ep?.name, endpointUrl: ep?.url };
  }

  async rescheduleExhaustedWebhookDelivery(workspaceId: string, deliveryId: string): Promise<WebhookDeliveryDto | null> {
    const found = this.deliveries.find(delivery => delivery.workspaceId === workspaceId && delivery.id === deliveryId);
    if (found?.status === 'failed' && !found.nextRetryAt) {
      found.nextRetryAt = new Date().toISOString();
      found.maxAttempts = Math.max(found.maxAttempts, found.attempts + 1);
    }
    return this.getWebhookDelivery(workspaceId, deliveryId);
  }

  async recordAuditLog(input: RecordAuditLogInput): Promise<AuditLogDto> {
    const dto: AuditLogDto = {
      id: randomUUID(),
      workspaceId: input.workspaceId,
      actorId: input.actorId ?? null,
      actorType: input.actorType,
      verb: input.verb,
      entityType: input.entityType,
      entityId: input.entityId ?? null,
      projectId: input.projectId ?? null,
      metadataJson: input.metadataJson ?? {},
      createdAt: new Date().toISOString(),
    };
    this.audits.unshift(dto);
    return dto;
  }

  async listAuditLogs(workspaceId: string, filters?: { actorType?: string; entityType?: string; limit?: number }): Promise<AuditLogDto[]> {
    const limit = filters?.limit ?? 100;
    return this.audits
      .filter(
        a =>
          a.workspaceId === workspaceId &&
          (!filters?.actorType || a.actorType === filters.actorType) &&
          (!filters?.entityType || a.entityType === filters.entityType),
      )
      .slice(0, limit);
  }
}

export class DrizzlePlatformStore implements PlatformStore {
  constructor(
    private readonly db: DbClient,
    private readonly encryptionKey: string,
  ) {}

  private toApiKeyDto(row: typeof apiKeys.$inferSelect): ApiKeyDto {
    return {
      id: row.id,
      workspaceId: row.workspaceId,
      name: row.name,
      keyPrefix: row.keyPrefix,
      scopes: row.scopes as Permission[],
      rateLimitPerMin: row.rateLimitPerMin,
      expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
      lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
      revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
      createdById: row.createdById ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private toEndpointDto(row: typeof webhookEndpoints.$inferSelect): WebhookEndpointDto {
    return {
      id: row.id,
      workspaceId: row.workspaceId,
      name: row.name,
      url: row.url,
      secretPreview: row.secretPreview,
      events: row.events as WebhookEventType[],
      isActive: row.isActive,
      description: row.description,
      lastTriggeredAt: row.lastTriggeredAt ? row.lastTriggeredAt.toISOString() : null,
      lastStatusCode: row.lastStatusCode ?? null,
      failureCount: row.failureCount,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private toDeliveryDto(row: typeof webhookDeliveries.$inferSelect): WebhookDeliveryDto {
    return {
      id: row.id,
      workspaceId: row.workspaceId,
      endpointId: row.endpointId,
      eventType: row.eventType,
      eventId: row.eventId,
      status: row.status as WebhookDeliveryStatus,
      statusCode: row.statusCode ?? null,
      responseBody: row.responseBody,
      errorMessage: row.errorMessage ?? null,
      attempts: row.attempts,
      maxAttempts: row.maxAttempts,
      signature: row.signature,
      payloadJson: row.payloadJson,
      nextRetryAt: row.nextRetryAt ? row.nextRetryAt.toISOString() : null,
      deliveredAt: row.deliveredAt ? row.deliveredAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async listApiKeys(workspaceId: string): Promise<ApiKeyDto[]> {
    const rows = await this.db.select().from(apiKeys).where(eq(apiKeys.workspaceId, workspaceId)).orderBy(desc(apiKeys.createdAt));
    return rows.map(r => this.toApiKeyDto(r));
  }

  async createApiKey(workspaceId: string, createdById: string | null, input: CreateApiKeyInput): Promise<CreateApiKeyResponseDto> {
    const { plainTextKey, keyPrefix, keyHash } = generateApiKeyPlaintext();
    const [row] = await this.db
      .insert(apiKeys)
      .values({
        workspaceId,
        createdById: isUuid(createdById) ? createdById : null,
        name: input.name.trim(),
        keyPrefix,
        keyHash,
        scopes: [...new Set(input.scopes)],
        rateLimitPerMin: Math.max(10, Math.min(6000, input.rateLimitPerMin ?? 120)),
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
      })
      .returning();
    return { apiKey: this.toApiKeyDto(row!), plainTextKey };
  }

  async updateApiKeyScopes(workspaceId: string, apiKeyId: string, scopes: Permission[]): Promise<ApiKeyDto | null> {
    const [row] = await this.db
      .update(apiKeys)
      .set({ scopes: [...new Set(scopes)], updatedAt: new Date() })
      .where(
        and(
          eq(apiKeys.workspaceId, workspaceId),
          eq(apiKeys.id, apiKeyId),
          isNull(apiKeys.revokedAt),
          sql`(${apiKeys.expiresAt} IS NULL OR ${apiKeys.expiresAt} > now())`,
        ),
      )
      .returning();
    return row ? this.toApiKeyDto(row) : null;
  }

  async revokeApiKey(workspaceId: string, apiKeyId: string): Promise<boolean> {
    const updated = await this.db
      .update(apiKeys)
      .set({ revokedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(apiKeys.workspaceId, workspaceId), eq(apiKeys.id, apiKeyId)))
      .returning({ id: apiKeys.id });
    return updated.length > 0;
  }

  async resolveApiKey(plainTextKey: string): Promise<ResolvedApiKeyContext | null> {
    const hash = sha256Hex(plainTextKey);
    const [row] = await this.db
      .select()
      .from(apiKeys)
      .where(and(eq(apiKeys.keyHash, hash), isNull(apiKeys.revokedAt)))
      .limit(1);
    if (!row) return null;
    if (row.expiresAt && row.expiresAt.getTime() < Date.now()) return null;
    await this.db.update(apiKeys).set({ lastUsedAt: new Date() }).where(eq(apiKeys.id, row.id));
    return {
      id: row.id,
      workspaceId: row.workspaceId,
      createdById: row.createdById ?? null,
      name: row.name,
      keyPrefix: row.keyPrefix,
      scopes: row.scopes as Permission[],
      rateLimitPerMin: row.rateLimitPerMin,
    };
  }

  async getIdempotencyRecord(workspaceId: string, key: string, method: string, path: string): Promise<StoredIdempotencyRecord | null> {
    const [row] = await this.db
      .select()
      .from(idempotencyKeys)
      .where(
        and(
          eq(idempotencyKeys.workspaceId, workspaceId),
          eq(idempotencyKeys.idempotencyKey, key),
          eq(idempotencyKeys.method, method.toUpperCase()),
          eq(idempotencyKeys.path, path),
        ),
      )
      .limit(1);
    if (!row) return null;
    if (row.expiresAt.getTime() < Date.now()) {
      await this.db.delete(idempotencyKeys).where(eq(idempotencyKeys.id, row.id));
      return null;
    }
    return {
      workspaceId: row.workspaceId,
      idempotencyKey: row.idempotencyKey,
      method: row.method,
      path: row.path,
      requestHash: row.requestHash,
      statusCode: row.statusCode,
      responseBody: row.responseBodyJson,
      expiresAt: row.expiresAt,
    };
  }

  async saveIdempotencyRecord(record: StoredIdempotencyRecord): Promise<void> {
    await this.db
      .insert(idempotencyKeys)
      .values({
        workspaceId: record.workspaceId,
        idempotencyKey: record.idempotencyKey,
        method: record.method.toUpperCase(),
        path: record.path,
        requestHash: record.requestHash,
        statusCode: record.statusCode,
        responseBodyJson: record.responseBody,
        expiresAt: record.expiresAt,
      })
      .onConflictDoUpdate({
        target: [idempotencyKeys.workspaceId, idempotencyKeys.idempotencyKey, idempotencyKeys.method, idempotencyKeys.path],
        set: {
          requestHash: record.requestHash,
          statusCode: record.statusCode,
          responseBodyJson: record.responseBody,
          expiresAt: record.expiresAt,
        },
        setWhere: sql`${idempotencyKeys.expiresAt} <= NOW()`,
      });
  }

  async listWebhookEndpoints(workspaceId: string): Promise<WebhookEndpointDto[]> {
    const rows = await this.db.select().from(webhookEndpoints).where(eq(webhookEndpoints.workspaceId, workspaceId)).orderBy(desc(webhookEndpoints.createdAt));
    return rows.map(r => this.toEndpointDto(r));
  }

  async listActiveWebhookEndpointsForEvent(workspaceId: string, eventType: string): Promise<WebhookEndpointWithSecret[]> {
    const rows = await this.db
      .select()
      .from(webhookEndpoints)
      .where(and(eq(webhookEndpoints.workspaceId, workspaceId), eq(webhookEndpoints.isActive, true)));
    return rows
      .filter(r => r.events.length === 0 || r.events.includes(eventType))
      .map(r => ({
        ...this.toEndpointDto(r),
        signingSecret: decryptSecret(r.secretEnc, this.encryptionKey),
      }));
  }

  async getWebhookEndpointWithSecret(workspaceId: string, endpointId: string): Promise<WebhookEndpointWithSecret | null> {
    const [row] = await this.db
      .select()
      .from(webhookEndpoints)
      .where(and(eq(webhookEndpoints.workspaceId, workspaceId), eq(webhookEndpoints.id, endpointId)))
      .limit(1);
    if (!row) return null;
    return {
      ...this.toEndpointDto(row),
      signingSecret: decryptSecret(row.secretEnc, this.encryptionKey),
    };
  }

  async createWebhookEndpoint(workspaceId: string, createdById: string | null, input: CreateWebhookEndpointInput): Promise<CreateWebhookEndpointResponseDto> {
    const { secret, preview } = generateWebhookSecret();
    const [row] = await this.db
      .insert(webhookEndpoints)
      .values({
        workspaceId,
        createdById: isUuid(createdById) ? createdById : null,
        name: input.name.trim(),
        url: input.url.trim(),
        secretEnc: encryptSecret(secret, this.encryptionKey),
        secretPreview: preview,
        events: [...new Set(input.events)],
        isActive: input.isActive ?? true,
        description: input.description?.trim() ?? '',
      })
      .returning();
    return { endpoint: this.toEndpointDto(row!), signingSecret: secret };
  }

  async updateWebhookEndpoint(workspaceId: string, endpointId: string, patch: UpdateWebhookEndpointInput): Promise<WebhookEndpointDto | null> {
    const [row] = await this.db
      .update(webhookEndpoints)
      .set({
        ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
        ...(patch.url !== undefined ? { url: patch.url.trim() } : {}),
        ...(patch.events !== undefined ? { events: [...new Set(patch.events)] } : {}),
        ...(patch.description !== undefined ? { description: patch.description.trim() } : {}),
        ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(webhookEndpoints.workspaceId, workspaceId), eq(webhookEndpoints.id, endpointId)))
      .returning();
    return row ? this.toEndpointDto(row) : null;
  }

  async deleteWebhookEndpoint(workspaceId: string, endpointId: string): Promise<boolean> {
    const deleted = await this.db
      .delete(webhookEndpoints)
      .where(and(eq(webhookEndpoints.workspaceId, workspaceId), eq(webhookEndpoints.id, endpointId)))
      .returning({ id: webhookEndpoints.id });
    return deleted.length > 0;
  }

  async recordWebhookEndpointOutcome(workspaceId: string, endpointId: string, statusCode: number | null, succeeded: boolean): Promise<void> {
    await this.db
      .update(webhookEndpoints)
      .set({
        lastTriggeredAt: new Date(),
        lastStatusCode: statusCode,
        failureCount: succeeded ? 0 : sql`${webhookEndpoints.failureCount} + 1`,
        updatedAt: new Date(),
      })
      .where(and(eq(webhookEndpoints.workspaceId, workspaceId), eq(webhookEndpoints.id, endpointId)));
  }

  async listWebhookDeliveries(workspaceId: string, endpointId?: string, limit = 100): Promise<WebhookDeliveryDto[]> {
    const rows = await this.db
      .select()
      .from(webhookDeliveries)
      .where(
        endpointId
          ? and(eq(webhookDeliveries.workspaceId, workspaceId), eq(webhookDeliveries.endpointId, endpointId))
          : eq(webhookDeliveries.workspaceId, workspaceId),
      )
      .orderBy(desc(webhookDeliveries.createdAt))
      .limit(limit);
    const eps = await this.listWebhookEndpoints(workspaceId);
    const epMap = new Map(eps.map(e => [e.id, e]));
    return rows.map(r => {
      const ep = epMap.get(r.endpointId);
      return { ...this.toDeliveryDto(r), endpointName: ep?.name, endpointUrl: ep?.url };
    });
  }

  async getWebhookDelivery(workspaceId: string, deliveryId: string): Promise<WebhookDeliveryDto | null> {
    const [row] = await this.db
      .select()
      .from(webhookDeliveries)
      .where(and(eq(webhookDeliveries.workspaceId, workspaceId), eq(webhookDeliveries.id, deliveryId)))
      .limit(1);
    return row ? this.toDeliveryDto(row) : null;
  }

  async rescheduleExhaustedWebhookDelivery(workspaceId: string, deliveryId: string): Promise<WebhookDeliveryDto | null> {
    await this.db
      .update(webhookDeliveries)
      .set({
        nextRetryAt: new Date(),
        maxAttempts: sql`greatest(${webhookDeliveries.maxAttempts}, ${webhookDeliveries.attempts} + 1)`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(webhookDeliveries.workspaceId, workspaceId),
          eq(webhookDeliveries.id, deliveryId),
          eq(webhookDeliveries.status, 'failed'),
          isNull(webhookDeliveries.nextRetryAt),
        ),
      );
    return this.getWebhookDelivery(workspaceId, deliveryId);
  }

  async createWebhookDelivery(input: CreateWebhookDeliveryInput): Promise<WebhookDeliveryDto> {
    const [row] = await this.db
      .insert(webhookDeliveries)
      .values({
        workspaceId: input.workspaceId,
        endpointId: input.endpointId,
        eventType: input.eventType,
        eventId: input.eventId,
        payloadJson: input.payloadJson,
        signature: input.signature,
        status: input.status,
        statusCode: input.statusCode,
        responseBody: input.responseBody,
        errorMessage: input.errorMessage,
        attempts: input.attempts,
        maxAttempts: input.maxAttempts ?? 5,
        nextRetryAt: input.nextRetryAt ?? null,
        deliveredAt: input.deliveredAt ?? null,
      })
      .returning();
    return this.toDeliveryDto(row!);
  }

  async updateWebhookDelivery(
    workspaceId: string,
    deliveryId: string,
    patch: Partial<{
      status: WebhookDeliveryStatus;
      signature: string;
      statusCode: number | null;
      responseBody: string;
      errorMessage: string | null;
      attempts: number;
      nextRetryAt: Date | null;
      deliveredAt: Date | null;
    }>,
  ): Promise<WebhookDeliveryDto | null> {
    const [row] = await this.db
      .update(webhookDeliveries)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(webhookDeliveries.workspaceId, workspaceId), eq(webhookDeliveries.id, deliveryId)))
      .returning();
    return row ? this.toDeliveryDto(row) : null;
  }

  async recordAuditLog(input: RecordAuditLogInput): Promise<AuditLogDto> {
    const [row] = await this.db
      .insert(activityLogs)
      .values({
        workspaceId: input.workspaceId,
        actorId: isUuid(input.actorId) ? input.actorId : null,
        actorType: input.actorType,
        verb: input.verb,
        entityType: input.entityType,
        entityId: isUuid(input.entityId) ? input.entityId : null,
        projectId: isUuid(input.projectId) ? input.projectId : null,
        metadataJson: input.metadataJson ?? {},
      })
      .returning();
    return {
      id: row!.id,
      workspaceId: row!.workspaceId,
      actorId: row!.actorId ?? null,
      actorType: row!.actorType as AuditLogDto['actorType'],
      verb: row!.verb,
      entityType: row!.entityType,
      entityId: row!.entityId ?? null,
      projectId: row!.projectId ?? null,
      metadataJson: row!.metadataJson,
      createdAt: row!.createdAt.toISOString(),
    };
  }

  async listAuditLogs(workspaceId: string, filters?: { actorType?: string; entityType?: string; limit?: number }): Promise<AuditLogDto[]> {
    const conds = [eq(activityLogs.workspaceId, workspaceId)];
    if (filters?.actorType) conds.push(eq(activityLogs.actorType, filters.actorType));
    if (filters?.entityType) conds.push(eq(activityLogs.entityType, filters.entityType));
    const rows = await this.db
      .select()
      .from(activityLogs)
      .where(and(...conds))
      .orderBy(desc(activityLogs.createdAt))
      .limit(filters?.limit ?? 100);
    return rows.map(row => ({
      id: row.id,
      workspaceId: row.workspaceId,
      actorId: row.actorId ?? null,
      actorType: row.actorType as AuditLogDto['actorType'],
      verb: row.verb,
      entityType: row.entityType,
      entityId: row.entityId ?? null,
      projectId: row.projectId ?? null,
      metadataJson: row.metadataJson,
      createdAt: row.createdAt.toISOString(),
    }));
  }
}

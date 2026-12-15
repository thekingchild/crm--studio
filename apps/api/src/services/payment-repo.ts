import { guardChannel, type Book } from './brokerage-bank.js';
import { correctionBlock } from './correction-guard.js';
import { randomUUID } from 'node:crypto';
import {
  activityLogs,
  brokerageBooks,
  and,
  desc,
  eq,
  ne,
  inArray,
  notifications,
  invoices,
  offlinePaymentMethods,
  paymentGatewayConfigs,
  paymentWebhookEvents,
  payments,
  sql,
  users,
  type DbClient,
} from '@crm-studio/db';
import type { OfflineMethodType, OfflinePaymentMethodDto, PaymentMethod, PaymentMode, PaymentProvider, PaymentStatus } from '@crm-studio/shared';

export interface StoredGatewayConfig {
  id: string;
  workspaceId: string;
  provider: PaymentProvider;
  enabled: boolean;
  ownerConfirmed: boolean;
  mode: PaymentMode;
  displayName: string;
  publicKey: string;
  secretKeyEnc: string | null;
  webhookSecretEnc: string | null;
  encryptionKeyEnc: string | null;
  supportedCurrencies: string[];
  isDefault: boolean;
  updatedAt: string;
}

export interface UpsertGatewayRowInput {
  enabled: boolean;
  ownerConfirmed: boolean;
  mode: PaymentMode;
  displayName: string;
  publicKey: string;
  secretKeyEnc: string | null;
  webhookSecretEnc: string | null;
  encryptionKeyEnc: string | null;
  supportedCurrencies: string[];
  isDefault: boolean;
}

export interface CreateOfflineMethodInput {
  name: string;
  methodType: OfflineMethodType;
  currency: string;
  bankName: string;
  accountName: string;
  accountNumber: string;
  routingCode: string;
  instructions: string;
  isDefault: boolean;
  isActive: boolean;
}

export interface StoredPayment {
  id: string;
  workspaceId: string;
  invoiceId: string;
  customerId: string;
  offlineMethodId: string | null;
  receiptNumber: string | null;
  provider: PaymentProvider | 'offline' | 'manual';
  method: PaymentMethod;
  status: PaymentStatus;
  amountMinor: number;
  refundedMinor: number;
  feeMinor: number;
  currency: string;
  reference: string;
  providerTransactionId: string | null;
  webhookEventId: string | null;
  payerName: string;
  payerEmail: string;
  paymentDate: string;
  notes: string;
  proofFileKey: string | null;
  proofFileName: string | null;
  proofFileMime: string | null;
  rejectionReason: string | null;
  verifiedById: string | null;
  verifiedAt: string | null;
  refundedAt: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface CreateStoredPaymentInput {
  workspaceId: string;
  invoiceId: string;
  customerId: string;
  offlineMethodId?: string | null;
  receiptNumber?: string | null;
  provider: PaymentProvider | 'offline' | 'manual';
  method: PaymentMethod;
  status: PaymentStatus;
  amountMinor: number;
  refundedMinor?: number;
  feeMinor?: number;
  currency: string;
  reference: string;
  providerTransactionId?: string | null;
  webhookEventId?: string | null;
  payerName?: string;
  payerEmail?: string;
  paymentDate: string;
  notes?: string;
  proofFileKey?: string | null;
  proofFileName?: string | null;
  proofFileMime?: string | null;
  verifiedById?: string | null;
  verifiedAt?: string | null;
  metadata?: Record<string, unknown>;
}

export interface UpdateStoredPaymentInput {
  paymentDate?: string;
  receiptNumber?: string | null;
  status?: PaymentStatus;
  refundedMinor?: number;
  feeMinor?: number;
  providerTransactionId?: string | null;
  webhookEventId?: string | null;
  notes?: string;
  rejectionReason?: string | null;
  verifiedById?: string | null;
  verifiedAt?: string | null;
  refundedAt?: string | null;
  metadata?: Record<string, unknown>;
}

export interface RecordWebhookEventInput {
  workspaceId: string;
  provider: PaymentProvider;
  webhookEventId: string;
  eventType: string;
  reference?: string | null;
  paymentId?: string | null;
  status: 'processed' | 'ignored' | 'failed';
  payload: Record<string, unknown>;
}

export interface PaymentActivityEntry {
  id: string;
  workspaceId: string;
  actorId: string | null;
  verb: string;
  entityType: string;
  entityId: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface PaymentNotificationEntry {
  id: string;
  workspaceId: string;
  title: string;
  body: string;
  entityType: string;
  entityId: string;
  createdAt: string;
}

export class PaymentMutationConflictError extends Error {}

export interface PaymentMutationActivity {
  actorId?: string | null;
  activityVerb?: string;
  metadata?: Record<string, unknown>;
  paidAt?: Date | null;
  verifiedCapture?: boolean;
}

export interface PaymentRepository {
  correctManual(expected: StoredPayment, amountMinor: number | null, notes: string): Promise<void>;
  applyPaymentMutation?(
    workspaceId: string,
    expected: StoredPayment,
    patch: UpdateStoredPaymentInput,
    activity?: PaymentMutationActivity,
  ): Promise<{ payment: StoredPayment; changed: boolean }>;

  getGatewayRows(workspaceId: string): Promise<StoredGatewayConfig[]>;
  getGatewayRow(workspaceId: string, provider: PaymentProvider): Promise<StoredGatewayConfig | null>;
  listAllGatewayRowsByProvider(provider: PaymentProvider): Promise<StoredGatewayConfig[]>;
  upsertGatewayRow(workspaceId: string, provider: PaymentProvider, row: UpsertGatewayRowInput): Promise<StoredGatewayConfig>;

  listOfflineMethods(workspaceId: string, opts?: { currency?: string; activeOnly?: boolean }): Promise<OfflinePaymentMethodDto[]>;
  getOfflineMethod(workspaceId: string, id: string): Promise<OfflinePaymentMethodDto | null>;
  createOfflineMethod(workspaceId: string, input: CreateOfflineMethodInput): Promise<OfflinePaymentMethodDto>;
  updateOfflineMethod(workspaceId: string, id: string, patch: Partial<CreateOfflineMethodInput>): Promise<OfflinePaymentMethodDto | null>;
  deleteOfflineMethod(workspaceId: string, id: string): Promise<boolean>;

  listPayments(workspaceId: string, filters?: { invoiceId?: string; customerId?: string; status?: string; provider?: string }): Promise<StoredPayment[]>;
  getPayment(workspaceId: string, paymentId: string): Promise<StoredPayment | null>;
  findPaymentByReference(reference: string, workspaceId?: string): Promise<StoredPayment | null>;
  findPaymentByProviderTxId(provider: PaymentProvider, providerTransactionId: string, workspaceId?: string): Promise<StoredPayment | null>;
  createPayment(input: CreateStoredPaymentInput): Promise<StoredPayment>;
  findOrCreateGatewayPayment(input: CreateStoredPaymentInput): Promise<StoredPayment>;
  updatePayment(workspaceId: string, paymentId: string, patch: UpdateStoredPaymentInput, expectedStatus?: PaymentStatus): Promise<StoredPayment | null>;
  updateRefundState(workspaceId: string, expected: StoredPayment, patch: UpdateStoredPaymentInput): Promise<StoredPayment | null>;
  recordSettlementException(workspaceId: string, paymentId: string, details: Record<string, unknown>): Promise<void>;

  hasWebhookEvent(provider: PaymentProvider, webhookEventId: string): Promise<boolean>;
  recordWebhookEvent(input: RecordWebhookEventInput): Promise<void>;

  notifyStaff(workspaceId: string, title: string, body: string, entityType: string, entityId: string): Promise<void>;
  logActivity(
    workspaceId: string,
    actorId: string | null,
    verb: string,
    entityType: string,
    entityId: string,
    metadata?: Record<string, unknown>,
  ): Promise<void>;
  listActivities(workspaceId: string, entityId?: string): Promise<PaymentActivityEntry[]>;
  listNotifications(workspaceId: string): Promise<PaymentNotificationEntry[]>;
}

// --- In-Memory Implementation (tests & standalone mode) ---

export class MemoryPaymentRepository implements PaymentRepository {
  // Internal, live records for the synchronous memory rotation transaction.
  rotationRows(ws: string) {
    return { gateway: [...this.gateways.values()].filter(r => r.workspaceId === ws) };
  }

  private gateways = new Map<string, StoredGatewayConfig>();
  clientBook?: (workspaceId: string) => Book | undefined;
  private offlineMethods: Array<OfflinePaymentMethodDto & { workspaceId: string }> = [];
  private paymentsList: StoredPayment[] = [];
  private webhookEvents = new Map<string, RecordWebhookEventInput['status']>();
  private activities: PaymentActivityEntry[] = [];
  private notificationsList: PaymentNotificationEntry[] = [];

  async correctManual(expected: StoredPayment, amountMinor: number | null, notes: string) {
    const row = this.paymentsList.find(p => p.id === expected.id && p.workspaceId === expected.workspaceId);
    if (!row || row.updatedAt !== expected.updatedAt) throw new PaymentMutationConflictError('Payment changed. Refresh and retry.');
    if (amountMinor === null) this.paymentsList = this.paymentsList.filter(p => p !== row);
    else
      Object.assign(row, {
        amountMinor,
        notes,
        metadata: { ...row.metadata, refundRevision: randomUUID() },
        updatedAt: new Date(Math.max(Date.now(), Date.parse(row.updatedAt) + 1)).toISOString(),
      });
  }
  capturePaymentBatchState() {
    return { paymentsList: this.paymentsList, activities: this.activities, notificationsList: this.notificationsList };
  }

  cloneForPaymentBatch() {
    return Object.assign(new MemoryPaymentRepository(), this, structuredClone(this.capturePaymentBatchState()));
  }

  commitPaymentBatch(staged: MemoryPaymentRepository) {
    Object.assign(this, staged.capturePaymentBatchState());
  }

  async getGatewayRows(workspaceId: string): Promise<StoredGatewayConfig[]> {
    return Array.from(this.gateways.values()).filter(g => g.workspaceId === workspaceId);
  }

  async getGatewayRow(workspaceId: string, provider: PaymentProvider): Promise<StoredGatewayConfig | null> {
    return this.gateways.get(`${workspaceId}:${provider}`) ?? null;
  }

  async listAllGatewayRowsByProvider(provider: PaymentProvider): Promise<StoredGatewayConfig[]> {
    return Array.from(this.gateways.values()).filter(g => g.provider === provider);
  }

  async upsertGatewayRow(workspaceId: string, provider: PaymentProvider, input: UpsertGatewayRowInput): Promise<StoredGatewayConfig> {
    if (input.isDefault) {
      for (const gw of this.gateways.values()) {
        if (gw.workspaceId === workspaceId && gw.provider !== provider) {
          gw.isDefault = false;
        }
      }
    }
    const key = `${workspaceId}:${provider}`;
    const existing = this.gateways.get(key);
    const saved: StoredGatewayConfig = {
      id: existing?.id ?? randomUUID(),
      workspaceId,
      provider,
      ...input,
      updatedAt: new Date().toISOString(),
    };
    this.gateways.set(key, saved);
    return saved;
  }

  async listOfflineMethods(workspaceId: string, opts?: { currency?: string; activeOnly?: boolean }): Promise<OfflinePaymentMethodDto[]> {
    const curr = opts?.currency?.toUpperCase();
    return this.offlineMethods
      .filter(m => {
        if (m.workspaceId !== workspaceId) return false;
        if (opts?.activeOnly && !m.isActive) return false;
        if (curr && m.currency !== curr && m.currency !== 'ALL') return false;
        return true;
      })
      .map(({ workspaceId: _w, ...dto }) => dto);
  }

  async getOfflineMethod(workspaceId: string, id: string): Promise<OfflinePaymentMethodDto | null> {
    const found = this.offlineMethods.find(m => m.id === id && m.workspaceId === workspaceId);
    if (!found) return null;
    const { workspaceId: _w, ...dto } = found;
    return dto;
  }

  async createOfflineMethod(workspaceId: string, input: CreateOfflineMethodInput): Promise<OfflinePaymentMethodDto> {
    guardChannel(this.clientBook?.(workspaceId), input);
    if (input.isDefault) {
      for (const m of this.offlineMethods) {
        if (m.workspaceId === workspaceId && m.currency === input.currency) {
          m.isDefault = false;
        }
      }
    }
    const now = new Date().toISOString();
    const row: OfflinePaymentMethodDto & { workspaceId: string } = {
      id: randomUUID(),
      workspaceId,
      ...input,
      currency: input.currency.toUpperCase(),
      createdAt: now,
      updatedAt: now,
    };
    this.offlineMethods.push(row);
    const { workspaceId: _w, ...dto } = row;
    return dto;
  }

  async updateOfflineMethod(workspaceId: string, id: string, patch: Partial<CreateOfflineMethodInput>): Promise<OfflinePaymentMethodDto | null> {
    const found = this.offlineMethods.find(m => m.id === id && m.workspaceId === workspaceId);
    if (!found) return null;
    guardChannel(this.clientBook?.(workspaceId), { ...found, ...patch });
    const nextCurrency = patch.currency ? patch.currency.toUpperCase() : found.currency;
    if (patch.isDefault) {
      for (const m of this.offlineMethods) {
        if (m.workspaceId === workspaceId && m.currency === nextCurrency && m.id !== id) {
          m.isDefault = false;
        }
      }
    }
    Object.assign(found, {
      ...patch,
      currency: nextCurrency,
      updatedAt: new Date().toISOString(),
    });
    const { workspaceId: _w, ...dto } = found;
    return dto;
  }

  async deleteOfflineMethod(workspaceId: string, id: string): Promise<boolean> {
    const before = this.offlineMethods.length;
    this.offlineMethods = this.offlineMethods.filter(m => !(m.id === id && m.workspaceId === workspaceId));
    return this.offlineMethods.length < before;
  }

  async listPayments(workspaceId: string, filters?: { invoiceId?: string; customerId?: string; status?: string; provider?: string }): Promise<StoredPayment[]> {
    return this.paymentsList
      .filter(p => {
        if (p.workspaceId !== workspaceId) return false;
        if (filters?.invoiceId && p.invoiceId !== filters.invoiceId) return false;
        if (filters?.customerId && p.customerId !== filters.customerId) return false;
        if (filters?.status && p.status !== filters.status) return false;
        if (filters?.provider && p.provider !== filters.provider) return false;
        return true;
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getPayment(workspaceId: string, paymentId: string): Promise<StoredPayment | null> {
    const payment = this.paymentsList.find(p => p.id === paymentId && p.workspaceId === workspaceId);
    return payment ? { ...payment } : null;
  }

  async findPaymentByReference(reference: string, workspaceId?: string): Promise<StoredPayment | null> {
    return this.paymentsList.find(p => p.reference === reference && (!workspaceId || p.workspaceId === workspaceId)) ?? null;
  }

  async findPaymentByProviderTxId(provider: PaymentProvider, providerTransactionId: string, workspaceId?: string): Promise<StoredPayment | null> {
    return (
      this.paymentsList.find(
        p => p.provider === provider && p.providerTransactionId === providerTransactionId && (!workspaceId || p.workspaceId === workspaceId),
      ) ?? null
    );
  }

  async findOrCreateGatewayPayment(input: CreateStoredPaymentInput) {
    const existing = this.paymentsList.find(row => row.workspaceId === input.workspaceId && row.reference === input.reference);
    return existing ?? this.createPayment(input);
  }

  async createPayment(input: CreateStoredPaymentInput): Promise<StoredPayment> {
    const now = new Date().toISOString();
    const row: StoredPayment = {
      id: randomUUID(),
      workspaceId: input.workspaceId,
      invoiceId: input.invoiceId,
      customerId: input.customerId,
      offlineMethodId: input.offlineMethodId ?? null,
      receiptNumber: input.receiptNumber ?? null,
      provider: input.provider,
      method: input.method,
      status: input.status,
      amountMinor: input.amountMinor,
      refundedMinor: input.refundedMinor ?? 0,
      feeMinor: input.feeMinor ?? 0,
      currency: input.currency.toUpperCase(),
      reference: input.reference,
      providerTransactionId: input.providerTransactionId ?? null,
      webhookEventId: input.webhookEventId ?? null,
      payerName: input.payerName ?? '',
      payerEmail: input.payerEmail ?? '',
      paymentDate: input.paymentDate,
      notes: input.notes ?? '',
      proofFileKey: input.proofFileKey ?? null,
      proofFileName: input.proofFileName ?? null,
      proofFileMime: input.proofFileMime ?? null,
      rejectionReason: null,
      verifiedById: input.verifiedById ?? null,
      verifiedAt: input.verifiedAt ?? null,
      refundedAt: null,
      metadata: input.metadata ?? {},
      createdAt: now,
      updatedAt: now,
    };
    this.paymentsList.unshift(row);
    return row;
  }

  async updatePayment(workspaceId: string, paymentId: string, patch: UpdateStoredPaymentInput, expectedStatus?: PaymentStatus): Promise<StoredPayment | null> {
    const found = this.paymentsList.find(p => p.id === paymentId && p.workspaceId === workspaceId);
    if (!found || (expectedStatus && found.status !== expectedStatus)) return null;
    Object.assign(found, {
      ...patch,
      updatedAt: new Date().toISOString(),
    });
    return found;
  }

  async updateRefundState(workspaceId: string, expected: StoredPayment, patch: UpdateStoredPaymentInput) {
    const number = (patch.metadata?.withholding as import('@crm-studio/shared').WithholdingReceipt | undefined)?.certificate?.number;
    if (
      number &&
      this.paymentsList.some(
        p =>
          p.workspaceId === workspaceId &&
          p.id !== expected.id &&
          (p.metadata.withholding as import('@crm-studio/shared').WithholdingReceipt | undefined)?.certificate?.number.toLowerCase() === number.toLowerCase(),
      )
    )
      return null;
    const current = this.paymentsList.find(row => row.workspaceId === workspaceId && row.id === expected.id);
    if (
      !current ||
      current.status !== expected.status ||
      current.refundedMinor !== expected.refundedMinor ||
      current.metadata.refundRevision !== expected.metadata.refundRevision
    )
      return null;
    return this.updatePayment(workspaceId, expected.id, patch, expected.status);
  }

  async hasWebhookEvent(provider: PaymentProvider, webhookEventId: string): Promise<boolean> {
    const status = this.webhookEvents.get(`${provider}:${webhookEventId}`);
    return Boolean(status && status !== 'failed');
  }

  async recordWebhookEvent(input: RecordWebhookEventInput): Promise<void> {
    const key = `${input.provider}:${input.webhookEventId}`;
    const status = this.webhookEvents.get(key);
    if (!status || status === 'failed') this.webhookEvents.set(key, input.status);
  }

  async recordSettlementException(workspaceId: string, paymentId: string, details: Record<string, unknown>) {
    const payment = this.paymentsList.find(row => row.workspaceId === workspaceId && row.id === paymentId && row.status === 'pending');
    if (payment) payment.metadata = { ...payment.metadata, settlementException: details };
  }

  async notifyStaff(workspaceId: string, title: string, body: string, entityType: string, entityId: string): Promise<void> {
    this.notificationsList.unshift({
      id: randomUUID(),
      workspaceId,
      title,
      body,
      entityType,
      entityId,
      createdAt: new Date().toISOString(),
    });
  }

  async logActivity(
    workspaceId: string,
    actorId: string | null,
    verb: string,
    entityType: string,
    entityId: string,
    metadata: Record<string, unknown> = {},
  ): Promise<void> {
    this.activities.unshift({
      id: randomUUID(),
      workspaceId,
      actorId,
      verb,
      entityType,
      entityId,
      metadata,
      createdAt: new Date().toISOString(),
    });
  }

  async listActivities(workspaceId: string, entityId?: string): Promise<PaymentActivityEntry[]> {
    return this.activities.filter(a => a.workspaceId === workspaceId && (!entityId || a.entityId === entityId));
  }

  async listNotifications(workspaceId: string): Promise<PaymentNotificationEntry[]> {
    return this.notificationsList.filter(n => n.workspaceId === workspaceId);
  }
}

// --- Drizzle / PostgreSQL Implementation ---

export class DrizzlePaymentRepository implements PaymentRepository {
  constructor(private readonly db: DbClient) {}

  private mapGateway(r: typeof paymentGatewayConfigs.$inferSelect): StoredGatewayConfig {
    return {
      id: r.id,
      workspaceId: r.workspaceId,
      provider: r.provider as PaymentProvider,
      enabled: r.enabled,
      ownerConfirmed: r.ownerConfirmed,
      mode: r.mode as PaymentMode,
      displayName: r.displayName,
      publicKey: r.publicKey,
      secretKeyEnc: r.secretKeyEnc,
      webhookSecretEnc: r.webhookSecretEnc,
      encryptionKeyEnc: r.encryptionKeyEnc,
      supportedCurrencies: r.supportedCurrenciesJson,
      isDefault: r.isDefault,
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  private mapOfflineMethod(r: typeof offlinePaymentMethods.$inferSelect): OfflinePaymentMethodDto {
    return {
      id: r.id,
      name: r.name,
      methodType: r.methodType as OfflineMethodType,
      currency: r.currency,
      bankName: r.bankName,
      accountName: r.accountName,
      accountNumber: r.accountNumber,
      routingCode: r.routingCode,
      instructions: r.instructions,
      isDefault: r.isDefault,
      isActive: r.isActive,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  private mapPayment(r: typeof payments.$inferSelect): StoredPayment {
    return {
      id: r.id,
      workspaceId: r.workspaceId,
      invoiceId: r.invoiceId,
      customerId: r.customerId,
      offlineMethodId: r.offlineMethodId,
      receiptNumber: r.receiptNumber,
      provider: r.provider as StoredPayment['provider'],
      method: r.method as PaymentMethod,
      status: r.status as PaymentStatus,
      amountMinor: r.amountMinor,
      refundedMinor: r.refundedMinor,
      feeMinor: r.feeMinor,
      currency: r.currency,
      reference: r.reference,
      providerTransactionId: r.providerTransactionId,
      webhookEventId: r.webhookEventId,
      payerName: r.payerName,
      payerEmail: r.payerEmail,
      paymentDate: r.paymentDate,
      notes: r.notes,
      proofFileKey: r.proofFileKey,
      proofFileName: r.proofFileName,
      proofFileMime: r.proofFileMime,
      rejectionReason: r.rejectionReason,
      verifiedById: r.verifiedById,
      verifiedAt: r.verifiedAt?.toISOString() ?? null,
      refundedAt: r.refundedAt?.toISOString() ?? null,
      metadata: r.metadataJson,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  async getGatewayRows(workspaceId: string): Promise<StoredGatewayConfig[]> {
    const rows = await this.db.select().from(paymentGatewayConfigs).where(eq(paymentGatewayConfigs.workspaceId, workspaceId));
    return rows.map(r => this.mapGateway(r));
  }

  async getGatewayRow(workspaceId: string, provider: PaymentProvider): Promise<StoredGatewayConfig | null> {
    const [row] = await this.db
      .select()
      .from(paymentGatewayConfigs)
      .where(and(eq(paymentGatewayConfigs.workspaceId, workspaceId), eq(paymentGatewayConfigs.provider, provider)))
      .limit(1);
    return row ? this.mapGateway(row) : null;
  }

  async listAllGatewayRowsByProvider(provider: PaymentProvider): Promise<StoredGatewayConfig[]> {
    const rows = await this.db.select().from(paymentGatewayConfigs).where(eq(paymentGatewayConfigs.provider, provider));
    return rows.map(r => this.mapGateway(r));
  }

  async upsertGatewayRow(workspaceId: string, provider: PaymentProvider, input: UpsertGatewayRowInput): Promise<StoredGatewayConfig> {
    if (input.isDefault) {
      await this.db.update(paymentGatewayConfigs).set({ isDefault: false, updatedAt: new Date() }).where(eq(paymentGatewayConfigs.workspaceId, workspaceId));
    }

    const existing = await this.getGatewayRow(workspaceId, provider);
    if (existing) {
      const [updated] = await this.db
        .update(paymentGatewayConfigs)
        .set({
          enabled: input.enabled,
          ownerConfirmed: input.ownerConfirmed,
          mode: input.mode,
          displayName: input.displayName,
          publicKey: input.publicKey,
          secretKeyEnc: input.secretKeyEnc,
          webhookSecretEnc: input.webhookSecretEnc,
          encryptionKeyEnc: input.encryptionKeyEnc,
          supportedCurrenciesJson: input.supportedCurrencies,
          isDefault: input.isDefault,
          updatedAt: new Date(),
        })
        .where(eq(paymentGatewayConfigs.id, existing.id))
        .returning();
      return this.mapGateway(updated!);
    }

    const [created] = await this.db
      .insert(paymentGatewayConfigs)
      .values({
        workspaceId,
        provider,
        enabled: input.enabled,
        ownerConfirmed: input.ownerConfirmed,
        mode: input.mode,
        displayName: input.displayName,
        publicKey: input.publicKey,
        secretKeyEnc: input.secretKeyEnc,
        webhookSecretEnc: input.webhookSecretEnc,
        encryptionKeyEnc: input.encryptionKeyEnc,
        supportedCurrenciesJson: input.supportedCurrencies,
        isDefault: input.isDefault,
      })
      .returning();
    return this.mapGateway(created!);
  }

  async listOfflineMethods(workspaceId: string, opts?: { currency?: string; activeOnly?: boolean }): Promise<OfflinePaymentMethodDto[]> {
    const rows = await this.db
      .select()
      .from(offlinePaymentMethods)
      .where(eq(offlinePaymentMethods.workspaceId, workspaceId))
      .orderBy(desc(offlinePaymentMethods.isDefault), desc(offlinePaymentMethods.createdAt));

    const curr = opts?.currency?.toUpperCase();
    return rows
      .filter(r => {
        if (opts?.activeOnly && !r.isActive) return false;
        if (curr && r.currency !== curr && r.currency !== 'ALL') return false;
        return true;
      })
      .map(r => this.mapOfflineMethod(r));
  }

  async getOfflineMethod(workspaceId: string, id: string): Promise<OfflinePaymentMethodDto | null> {
    const [row] = await this.db
      .select()
      .from(offlinePaymentMethods)
      .where(and(eq(offlinePaymentMethods.id, id), eq(offlinePaymentMethods.workspaceId, workspaceId)))
      .limit(1);
    return row ? this.mapOfflineMethod(row) : null;
  }

  private async lockChannel(workspaceId: string) {
    await this.db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'accounting:' + workspaceId},0))`);
    return (await this.db.select().from(brokerageBooks).where(eq(brokerageBooks.workspaceId, workspaceId)))[0];
  }
  createOfflineMethod(workspaceId: string, input: CreateOfflineMethodInput) {
    return this.db.transaction(tx => new DrizzlePaymentRepository(tx).insertChannel(workspaceId, input));
  }
  updateOfflineMethod(workspaceId: string, id: string, patch: Partial<CreateOfflineMethodInput>) {
    return this.db.transaction(tx => new DrizzlePaymentRepository(tx).updateChannel(workspaceId, id, patch));
  }
  private async insertChannel(workspaceId: string, input: CreateOfflineMethodInput): Promise<OfflinePaymentMethodDto> {
    guardChannel(await this.lockChannel(workspaceId), input);
    const currency = input.currency.toUpperCase();
    if (input.isDefault) {
      await this.db
        .update(offlinePaymentMethods)
        .set({ isDefault: false, updatedAt: new Date() })
        .where(and(eq(offlinePaymentMethods.workspaceId, workspaceId), eq(offlinePaymentMethods.currency, currency)));
    }
    const [row] = await this.db
      .insert(offlinePaymentMethods)
      .values({
        workspaceId,
        name: input.name,
        methodType: input.methodType,
        currency,
        bankName: input.bankName,
        accountName: input.accountName,
        accountNumber: input.accountNumber,
        routingCode: input.routingCode,
        instructions: input.instructions,
        isDefault: input.isDefault,
        isActive: input.isActive,
      })
      .returning();
    return this.mapOfflineMethod(row!);
  }

  private async updateChannel(workspaceId: string, id: string, patch: Partial<CreateOfflineMethodInput>): Promise<OfflinePaymentMethodDto | null> {
    const book = await this.lockChannel(workspaceId);
    const existing = await this.getOfflineMethod(workspaceId, id);
    if (!existing) return null;
    guardChannel(book, { ...existing, ...patch });
    const nextCurrency = patch.currency ? patch.currency.toUpperCase() : existing.currency;
    if (patch.isDefault) {
      await this.db
        .update(offlinePaymentMethods)
        .set({ isDefault: false, updatedAt: new Date() })
        .where(and(eq(offlinePaymentMethods.workspaceId, workspaceId), eq(offlinePaymentMethods.currency, nextCurrency)));
    }
    const [updated] = await this.db
      .update(offlinePaymentMethods)
      .set({
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.methodType !== undefined ? { methodType: patch.methodType } : {}),
        currency: nextCurrency,
        ...(patch.bankName !== undefined ? { bankName: patch.bankName } : {}),
        ...(patch.accountName !== undefined ? { accountName: patch.accountName } : {}),
        ...(patch.accountNumber !== undefined ? { accountNumber: patch.accountNumber } : {}),
        ...(patch.routingCode !== undefined ? { routingCode: patch.routingCode } : {}),
        ...(patch.instructions !== undefined ? { instructions: patch.instructions } : {}),
        ...(patch.isDefault !== undefined ? { isDefault: patch.isDefault } : {}),
        ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(offlinePaymentMethods.id, id), eq(offlinePaymentMethods.workspaceId, workspaceId)))
      .returning();
    return updated ? this.mapOfflineMethod(updated) : null;
  }

  async deleteOfflineMethod(workspaceId: string, id: string): Promise<boolean> {
    const deleted = await this.db
      .delete(offlinePaymentMethods)
      .where(and(eq(offlinePaymentMethods.id, id), eq(offlinePaymentMethods.workspaceId, workspaceId)))
      .returning({ id: offlinePaymentMethods.id });
    return deleted.length > 0;
  }

  async listPayments(workspaceId: string, filters?: { invoiceId?: string; customerId?: string; status?: string; provider?: string }): Promise<StoredPayment[]> {
    const conds = [eq(payments.workspaceId, workspaceId)];
    if (filters?.invoiceId) conds.push(eq(payments.invoiceId, filters.invoiceId));
    if (filters?.customerId) conds.push(eq(payments.customerId, filters.customerId));
    if (filters?.status) conds.push(eq(payments.status, filters.status));
    if (filters?.provider) conds.push(eq(payments.provider, filters.provider));

    const rows = await this.db
      .select()
      .from(payments)
      .where(and(...conds))
      .orderBy(desc(payments.createdAt));
    return rows.map(r => this.mapPayment(r));
  }

  async getPayment(workspaceId: string, paymentId: string): Promise<StoredPayment | null> {
    const [row] = await this.db
      .select()
      .from(payments)
      .where(and(eq(payments.id, paymentId), eq(payments.workspaceId, workspaceId)))
      .limit(1);
    return row ? this.mapPayment(row) : null;
  }

  async findPaymentByReference(reference: string, workspaceId?: string): Promise<StoredPayment | null> {
    const conds = [eq(payments.reference, reference)];
    if (workspaceId) conds.push(eq(payments.workspaceId, workspaceId));
    const [row] = await this.db
      .select()
      .from(payments)
      .where(and(...conds))
      .limit(1);
    return row ? this.mapPayment(row) : null;
  }

  async findPaymentByProviderTxId(provider: PaymentProvider, providerTransactionId: string, workspaceId?: string): Promise<StoredPayment | null> {
    const conds = [eq(payments.provider, provider), eq(payments.providerTransactionId, providerTransactionId)];
    if (workspaceId) conds.push(eq(payments.workspaceId, workspaceId));
    const [row] = await this.db
      .select()
      .from(payments)
      .where(and(...conds))
      .limit(1);
    return row ? this.mapPayment(row) : null;
  }

  async findOrCreateGatewayPayment(input: CreateStoredPaymentInput) {
    return this.db.transaction(async tx => {
      const key = `gateway-reference:${input.workspaceId}:${input.reference}`;
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
      const [existing] = await tx
        .select()
        .from(payments)
        .where(and(eq(payments.workspaceId, input.workspaceId), eq(payments.reference, input.reference)))
        .limit(1);
      return existing ? this.mapPayment(existing) : this.insertPayment(tx, input);
    });
  }

  async createPayment(input: CreateStoredPaymentInput): Promise<StoredPayment> {
    return this.insertPayment(this.db, input);
  }

  private async insertPayment(db: Pick<DbClient, 'insert'>, input: CreateStoredPaymentInput): Promise<StoredPayment> {
    const [row] = await db
      .insert(payments)
      .values({
        workspaceId: input.workspaceId,
        invoiceId: input.invoiceId,
        customerId: input.customerId,
        offlineMethodId: input.offlineMethodId ?? null,
        receiptNumber: input.receiptNumber ?? null,
        provider: input.provider,
        method: input.method,
        status: input.status,
        amountMinor: input.amountMinor,
        refundedMinor: input.refundedMinor ?? 0,
        feeMinor: input.feeMinor ?? 0,
        currency: input.currency.toUpperCase(),
        reference: input.reference,
        providerTransactionId: input.providerTransactionId ?? null,
        webhookEventId: input.webhookEventId ?? null,
        payerName: input.payerName ?? '',
        payerEmail: input.payerEmail ?? '',
        paymentDate: input.paymentDate,
        notes: input.notes ?? '',
        proofFileKey: input.proofFileKey ?? null,
        proofFileName: input.proofFileName ?? null,
        proofFileMime: input.proofFileMime ?? null,
        verifiedById: input.verifiedById ?? null,
        verifiedAt: input.verifiedAt ? new Date(input.verifiedAt) : null,
        metadataJson: input.metadata ?? {},
      })
      .returning();
    return this.mapPayment(row!);
  }

  async updatePayment(workspaceId: string, paymentId: string, patch: UpdateStoredPaymentInput, expectedStatus?: PaymentStatus): Promise<StoredPayment | null> {
    return this.updatePaymentRow(this.db, workspaceId, paymentId, patch, expectedStatus);
  }

  async updateRefundState(workspaceId: string, expected: StoredPayment, patch: UpdateStoredPaymentInput) {
    return this.updatePaymentRow(this.db, workspaceId, expected.id, patch, expected.status, expected);
  }

  private async updatePaymentRow(
    db: Pick<DbClient, 'update'>,
    workspaceId: string,
    paymentId: string,
    patch: UpdateStoredPaymentInput,
    expectedStatus?: PaymentStatus,
    expectedRefund?: StoredPayment,
  ) {
    const [row] = await db
      .update(payments)
      .set({
        ...(patch.paymentDate !== undefined ? { paymentDate: patch.paymentDate } : {}),
        ...(patch.receiptNumber !== undefined ? { receiptNumber: patch.receiptNumber } : {}),
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.refundedMinor !== undefined ? { refundedMinor: patch.refundedMinor } : {}),
        ...(patch.feeMinor !== undefined ? { feeMinor: patch.feeMinor } : {}),
        ...(patch.providerTransactionId !== undefined ? { providerTransactionId: patch.providerTransactionId } : {}),
        ...(patch.webhookEventId !== undefined ? { webhookEventId: patch.webhookEventId } : {}),
        ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
        ...(patch.rejectionReason !== undefined ? { rejectionReason: patch.rejectionReason } : {}),
        ...(patch.verifiedById !== undefined ? { verifiedById: patch.verifiedById } : {}),
        ...(patch.verifiedAt !== undefined ? { verifiedAt: patch.verifiedAt ? new Date(patch.verifiedAt) : null } : {}),
        ...(patch.refundedAt !== undefined ? { refundedAt: patch.refundedAt ? new Date(patch.refundedAt) : null } : {}),
        ...(patch.metadata !== undefined ? { metadataJson: patch.metadata } : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(payments.id, paymentId),
          eq(payments.workspaceId, workspaceId),
          expectedStatus ? eq(payments.status, expectedStatus) : undefined,
          expectedRefund ? eq(payments.refundedMinor, expectedRefund.refundedMinor) : undefined,
          expectedRefund
            ? sql`(${payments.metadataJson}->>'refundRevision') IS NOT DISTINCT FROM ${expectedRefund.metadata.refundRevision ?? null}::text`
            : undefined,
        ),
      )
      .returning();
    return row ? this.mapPayment(row) : null;
  }

  // Called inside the payment batch transaction, before the invoice delta so the trigger sees the original balance.
  async correctManual(expected: StoredPayment, amountMinor: number | null, notes: string) {
    const { workspaceId, id } = expected;
    const block = await correctionBlock(this.db, workspaceId, 'payment', id, expected.paymentDate);
    if (block) throw new PaymentMutationConflictError(block);
    const scope = and(eq(payments.workspaceId, workspaceId), eq(payments.id, id));
    const [row] = await this.db.select().from(payments).where(scope).for('update');
    if (
      !row ||
      row.updatedAt.toISOString() !== expected.updatedAt ||
      row.amountMinor !== expected.amountMinor ||
      row.status !== expected.status ||
      row.metadataJson.refundRevision !== expected.metadata.refundRevision
    )
      throw new PaymentMutationConflictError('Payment changed. Refresh and retry.');
    await this.db
      .select({ id: invoices.id })
      .from(invoices)
      .where(and(eq(invoices.workspaceId, workspaceId), eq(invoices.id, row.invoiceId)))
      .for('update');
    if (amountMinor === null) await this.db.delete(payments).where(scope);
    else
      await this.db
        .update(payments)
        .set({
          amountMinor,
          notes,
          metadataJson: { ...row.metadataJson, refundRevision: randomUUID() },
          updatedAt: new Date(Math.max(Date.now(), row.updatedAt.getTime() + 1)),
        })
        .where(scope);
  }
  async applyPaymentMutation(workspaceId: string, expected: StoredPayment, patch: UpdateStoredPaymentInput, activity?: PaymentMutationActivity) {
    return this.db.transaction(async tx => {
      if (patch.status === 'succeeded' && patch.providerTransactionId && (expected.provider === 'paystack' || expected.provider === 'flutterwave')) {
        const captureId = patch.providerTransactionId;
        const captureKey = `payment-capture:${workspaceId}:${expected.provider}:${captureId}`;
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${captureKey}, 0))`);
        const [duplicate] = await tx
          .select({ id: payments.id })
          .from(payments)
          .where(
            and(
              eq(payments.workspaceId, workspaceId),
              eq(payments.provider, expected.provider),
              eq(payments.providerTransactionId, captureId),
              inArray(payments.status, ['succeeded', 'partially_refunded', 'refunded']),
              ne(payments.id, expected.id),
            ),
          )
          .limit(1);
        if (duplicate) throw new PaymentMutationConflictError('The provider capture is already recorded against a different payment.');
      }
      const [oldPayment] = await tx
        .select()
        .from(payments)
        .where(and(eq(payments.workspaceId, workspaceId), eq(payments.id, expected.id)))
        .for('update')
        .limit(1);
      if (!oldPayment) throw new PaymentMutationConflictError('Payment is no longer available');
      const financiallySettled = (status: string) => ['succeeded', 'refunded', 'partially_refunded'].includes(status);
      if (patch.status === 'succeeded' && financiallySettled(oldPayment.status)) return { payment: this.mapPayment(oldPayment), changed: false };
      const nextRefund = patch.refundedMinor ?? oldPayment.refundedMinor;
      if (
        oldPayment.status !== expected.status ||
        oldPayment.refundedMinor !== expected.refundedMinor ||
        oldPayment.metadataJson.refundRevision !== expected.metadata.refundRevision ||
        nextRefund < oldPayment.refundedMinor ||
        nextRefund > oldPayment.amountMinor
      ) {
        throw new PaymentMutationConflictError('Payment changed while processing. Refresh and reconcile its current state.');
      }
      const [invoice] = await tx
        .select()
        .from(invoices)
        .where(and(eq(invoices.workspaceId, workspaceId), eq(invoices.id, oldPayment.invoiceId)))
        .for('update')
        .limit(1);
      if (!invoice) {
        throw new PaymentMutationConflictError('The invoice cannot accept this payment change');
      }
      const wasUnapplied = oldPayment.metadataJson.unappliedCapture === true;
      const previousPaid = financiallySettled(oldPayment.status) && !wasUnapplied ? oldPayment.amountMinor - oldPayment.refundedMinor : 0;
      const newPaid = financiallySettled(patch.status ?? oldPayment.status) && !wasUnapplied ? oldPayment.amountMinor - nextRefund : 0;
      const wht = oldPayment.metadataJson.withholding as import('@crm-studio/shared').WithholdingReceipt | undefined;
      if (wht && newPaid > previousPaid && (wht.paidBefore !== invoice.amountPaidMinor || wht.creditBefore !== invoice.creditsAppliedMinor))
        throw new PaymentMutationConflictError('Tax invoice changed. Refresh before recording payment.');
      const delta = newPaid - previousPaid + Math.sign(newPaid - previousPaid) * (wht?.withheldMinor ?? 0);
      const closed = ['draft', 'void', 'cancelled'].includes(invoice.status) || invoice.currency !== oldPayment.currency;
      const excess = delta > 0 && delta > invoice.balanceDueMinor;
      if (wasUnapplied || (activity?.verifiedCapture && patch.status === 'succeeded' && patch.providerTransactionId && (closed || excess))) {
        const captured = wasUnapplied
          ? patch
          : {
              ...patch,
              receiptNumber: null,
              metadata: {
                ...oldPayment.metadataJson,
                ...patch.metadata,
                unappliedCapture: true,
                unappliedReason: closed ? 'invoice_unavailable' : 'insufficient_invoice_balance',
                captureExchangeRateMicros:
                  oldPayment.metadataJson.captureExchangeRateMicros ?? (invoice.currency === oldPayment.currency ? invoice.exchangeRateMicros : null),
              },
            };
        const payment = await this.updatePaymentRow(tx, workspaceId, expected.id, captured);
        if (!payment) throw new PaymentMutationConflictError('Payment is no longer available');
        await tx.insert(activityLogs).values({
          workspaceId,
          actorId: activity?.actorId ?? null,
          actorType: activity?.actorId ? 'user' : 'system',
          verb: wasUnapplied ? (activity?.activityVerb ?? 'updated unapplied capture') : 'recorded unapplied gateway capture',
          entityType: 'payment',
          entityId: payment.id,
          metadataJson: { invoiceId: invoice.id, reference: payment.reference, providerTransactionId: payment.providerTransactionId, ...activity?.metadata },
        });
        return { payment, changed: true };
      }
      const amountPaidMinor = invoice.amountPaidMinor + delta;
      if (closed || !Number.isSafeInteger(amountPaidMinor) || amountPaidMinor < 0 || excess) {
        throw new PaymentMutationConflictError('Payment is outside the current invoice balance. Reconcile any funds already captured before continuing.');
      }
      const balanceDueMinor = Math.max(0, invoice.totalMinor - amountPaidMinor - invoice.creditsAppliedMinor);
      const status =
        balanceDueMinor === 0
          ? 'paid'
          : amountPaidMinor > 0 || invoice.creditsAppliedMinor > 0
            ? 'partially_paid'
            : invoice.dueDate < new Date().toISOString().slice(0, 10)
              ? 'overdue'
              : 'sent';
      const payment = await this.updatePaymentRow(tx, workspaceId, expected.id, patch);
      if (!payment) throw new PaymentMutationConflictError('Payment is no longer available');
      await tx
        .update(invoices)
        .set({
          amountPaidMinor,
          balanceDueMinor,
          status,
          paidAt: balanceDueMinor === 0 ? (activity?.paidAt ?? invoice.paidAt ?? new Date()) : null,
          pdfVersion: invoice.pdfVersion + 1,
          pdfCacheKey: null,
          updatedAt: new Date(),
        })
        .where(and(eq(invoices.workspaceId, workspaceId), eq(invoices.id, invoice.id)));
      await tx.insert(activityLogs).values({
        workspaceId,
        actorId: activity?.actorId ?? null,
        actorType: activity?.actorId ? 'user' : 'system',
        verb: activity?.activityVerb ?? 'applied payment to invoice',
        entityType: 'invoice',
        entityId: invoice.id,
        metadataJson: { name: invoice.invoiceNumber, deltaAmountPaidMinor: delta, nextStatus: status, balanceDueMinor, ...activity?.metadata },
      });
      return { payment, changed: true };
    });
  }

  async hasWebhookEvent(provider: PaymentProvider, webhookEventId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: paymentWebhookEvents.id })
      .from(paymentWebhookEvents)
      .where(
        and(eq(paymentWebhookEvents.provider, provider), eq(paymentWebhookEvents.webhookEventId, webhookEventId), ne(paymentWebhookEvents.status, 'failed')),
      )
      .limit(1);
    return Boolean(row);
  }

  async recordWebhookEvent(input: RecordWebhookEventInput): Promise<void> {
    await this.db
      .insert(paymentWebhookEvents)
      .values({
        workspaceId: input.workspaceId,
        provider: input.provider,
        webhookEventId: input.webhookEventId,
        eventType: input.eventType,
        reference: input.reference ?? null,
        paymentId: input.paymentId ?? null,
        status: input.status,
        payloadJson: input.payload,
      })
      .onConflictDoUpdate({
        target: [paymentWebhookEvents.provider, paymentWebhookEvents.webhookEventId],
        set: { status: input.status, paymentId: input.paymentId ?? null },
        setWhere: and(eq(paymentWebhookEvents.status, 'failed'), eq(paymentWebhookEvents.workspaceId, input.workspaceId)),
      });
  }

  async recordSettlementException(workspaceId: string, paymentId: string, details: Record<string, unknown>) {
    await this.db
      .update(payments)
      .set({
        metadataJson: sql`${payments.metadataJson} || ${JSON.stringify({ settlementException: details })}::jsonb`,
        updatedAt: new Date(),
      })
      .where(and(eq(payments.workspaceId, workspaceId), eq(payments.id, paymentId), eq(payments.status, 'pending')));
  }

  async notifyStaff(workspaceId: string, title: string, body: string, entityType: string, entityId: string): Promise<void> {
    const staff = await this.db.select({ id: users.id }).from(users).where(eq(users.workspaceId, workspaceId));
    if (staff.length === 0) return;
    await this.db.insert(notifications).values(
      staff.map(s => ({
        workspaceId,
        recipientId: s.id,
        type: 'payment',
        title,
        body,
        entityType,
        entityId,
      })),
    );
  }

  async logActivity(
    workspaceId: string,
    actorId: string | null,
    verb: string,
    entityType: string,
    entityId: string,
    metadata: Record<string, unknown> = {},
  ): Promise<void> {
    await this.db.insert(activityLogs).values({
      workspaceId,
      actorId,
      actorType: actorId ? 'user' : 'system',
      verb,
      entityType,
      entityId,
      metadataJson: metadata,
    });
  }

  async listActivities(workspaceId: string, entityId?: string): Promise<PaymentActivityEntry[]> {
    const conds = [eq(activityLogs.workspaceId, workspaceId)];
    if (entityId) conds.push(eq(activityLogs.entityId, entityId));
    const rows = await this.db
      .select()
      .from(activityLogs)
      .where(and(...conds))
      .orderBy(desc(activityLogs.createdAt))
      .limit(50);
    return rows.map(r => ({
      id: r.id,
      workspaceId: r.workspaceId,
      actorId: r.actorId,
      verb: r.verb,
      entityType: r.entityType,
      entityId: r.entityId ?? '',
      metadata: r.metadataJson,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  async listNotifications(workspaceId: string): Promise<PaymentNotificationEntry[]> {
    const rows = await this.db
      .select()
      .from(notifications)
      .where(and(eq(notifications.workspaceId, workspaceId), eq(notifications.type, 'payment')))
      .orderBy(desc(notifications.createdAt))
      .limit(50);
    return rows.map(r => ({
      id: r.id,
      workspaceId: r.workspaceId,
      title: r.title,
      body: r.body,
      entityType: r.entityType ?? 'payment',
      entityId: r.entityId ?? '',
      createdAt: r.createdAt.toISOString(),
    }));
  }
}

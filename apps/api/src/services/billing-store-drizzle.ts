import { restoreInvoiceState } from './billing-helpers.js';
import { correctionBlock } from './correction-guard.js';
import { queueSubscriptionEvent, reconcileSubscriptionHolds, renewalHolds, renewalSuspended, isSubscription } from '@crm-studio/db';
import { activationEvent, renewalEvent, statusEvent, renewalReminderDue, type RenewalConsent } from '@crm-studio/shared';
import type { PortalOffers } from '@crm-studio/shared';
import {
  acceptChange,
  calculateChange,
  checkPortalOffer,
  updateOffers,
  replayChange,
  subscriptionMissing,
  type ChangeRequest,
} from './subscription-changes.js';
import { applyDueSubscription, subscriptionChanges, writeSubscription } from '@crm-studio/db';
import { duplicateSubscription, newPrice, reviewTerms, stalePrice, subscriptionSchedule } from './subscriptions.js';
import { subscriptionDate, type PlanPrice, type PublishPrice, type SubscriptionInput, type SubscriptionActivation } from '@crm-studio/shared';
import { validPaymentBank } from './payment-mapping.js';
import { taxPolicies } from '@crm-studio/db';
import { DrizzleFinanceStore, type FinanceStore } from '@crm-studio/db';
import { governedDiscount, authorizeDocument, checkPublicPricing, checkOccurrence, PendingOccurrence } from './finance-approvals.js';
import { billableExpensePrice } from './billing-helpers.js';
import { randomUUID } from 'node:crypto';
import {
  activityLogs,
  and,
  asc,
  billingReminders,
  catalogItems,
  contracts,
  creditAllocations,
  creditNotes,
  creditRefunds,
  customers,
  desc,
  documentComments,
  documentLineItems,
  documentNumberingConfigs,
  eq,
  estimates,
  expenses,
  inArray,
  invoices,
  isNull,
  or,
  lt,
  lte,
  notifications,
  payments,
  portalTickets,
  proposals,
  recurringInvoices,
  subscriptionPrices,
  sql,
  taxRates,
  timeEntries,
  users,
  workspaceCurrencies,
  workspaces,
  type DbClient,
} from '@crm-studio/db';
import {
  DOCUMENT_TYPES,
  computeEstimateDepositMinor,
  expandRecurringPlaceholders,
  normalizeNotificationPolicy,
  formatDocumentNumber,
  getResetPeriodKey,
  shouldResetCounter,
  type BillingBrandingDto,
  type BillingDocType,
  type BillingReminderDto,
  type CatalogItemDto,
  type CreditAllocationDto,
  type CreditNoteDto,
  type CreditNoteStatus,
  type CreditRefundDto,
  type DiscountTiming,
  type DiscountType,
  type DocumentCommentDto,
  type DocumentLineItemDto,
  type DocumentLineItemInput,
  type DocumentNumberingConfigDto,
  type DocumentType,
  type EstimateDepositType,
  type EstimateDto,
  type EstimateStatus,
  type InvoiceDto,
  type InvoiceStatus,
  type LineItemType,
  type NumberingMode,
  type NumberingResetCycle,
  type OfflinePaymentMethodDto,
  type PaymentScheduleItemDto,
  type PdfTemplateKey,
  type PublicCreditNotePayload,
  type PublicDocumentCustomerDto,
  type PublicDocumentWorkspaceDto,
  type PublicEstimatePayload,
  type PublicInvoicePayload,
  type RecurringFrequency,
  type RecurringInvoiceDto,
  type RecurringStatus,
  type TaxRateDto,
  type TaxType,
  type UnbilledItemsPayload,
  type WorkspaceCurrencyDto,
} from '@crm-studio/shared';
import { generateOpaqueToken } from '../lib/crypto.js';
import type { CrmStore } from './crm-store.js';
import type { PmStore } from './pm-store.js';
import {
  DEFAULT_BILLING_BRANDING,
  DEFAULT_CATALOG_ITEMS,
  DEFAULT_TAX_RATES,
  addDaysIso,
  advanceRecurringDate,
  buildNumberingPreview,
  daysBetweenIso,
  getDefaultCurrenciesForWorkspace,
  getDefaultNumberingConfig,
  resolveLineItemsAndTotals,
  todayIso,
} from './billing-helpers.js';
import {
  BillingError,
  type BillingStore,
  type CreateCreditNoteInput,
  type CreateEstimateInput,
  type CreateInvoiceInput,
  type CreateRecurringInvoiceInput,
  type DocumentRenderEnvelope,
  type UpdateCreditNoteInput,
  type UpdateInvoiceInput,
} from './billing-store.js';

function priceDto({ workspaceId: _ws, createdById: _actor, createdAt: _created, ...price }: typeof subscriptionPrices.$inferSelect): PlanPrice {
  return price;
}

export class DrizzleBillingStore implements BillingStore {
  private offlineMethodsProvider: ((workspaceId: string, currency: string) => Promise<OfflinePaymentMethodDto[]>) | null = null;
  private readonly seedInFlight = new Map<string, Promise<void>>();

  private async runSeedOnce(key: string, fn: () => Promise<void>): Promise<void> {
    const existing = this.seedInFlight.get(key);
    if (existing) {
      await existing;
      return;
    }
    const task = fn().finally(() => {
      this.seedInFlight.delete(key);
    });
    this.seedInFlight.set(key, task);
    await task;
  }

  constructor(
    private readonly db: DbClient,
    private readonly crmStore: CrmStore,
    private readonly pmStore: PmStore,
    readonly finance: FinanceStore = new DrizzleFinanceStore(db),
  ) {}

  setOfflineMethodsProvider(fn: (workspaceId: string, currency: string) => Promise<OfflinePaymentMethodDto[]>): void {
    this.offlineMethodsProvider = fn;
  }

  private async notifyWorkspaceStaff(workspaceId: string, title: string, body: string, entityType: string, entityId: string): Promise<void> {
    const staff = await this.db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.workspaceId, workspaceId), eq(users.status, 'active')))
      .limit(10);
    if (staff.length === 0) return;
    await this.db.insert(notifications).values(
      staff.map(u => ({
        workspaceId,
        recipientId: u.id,
        type: 'billing',
        title,
        body,
        entityType,
        entityId,
      })),
    );
  }

  private async ensureNumberingDefaults(workspaceId: string) {
    const existing = await this.db.select().from(documentNumberingConfigs).where(eq(documentNumberingConfigs.workspaceId, workspaceId));
    const existingTypes = new Set(existing.map(e => e.documentType));
    const missing = DOCUMENT_TYPES.filter(t => !existingTypes.has(t));
    if (missing.length > 0) {
      await this.db
        .insert(documentNumberingConfigs)
        .values(
          missing.map(docType => {
            const def = getDefaultNumberingConfig(docType);
            return {
              workspaceId,
              documentType: docType,
              mode: def.mode,
              prefix: def.prefix,
              suffix: def.suffix,
              padding: def.padding,
              randomLength: def.randomLength,
              customPattern: def.customPattern,
              resetCycle: def.resetCycle,
              nextSequence: 1,
              lastResetPeriod: getResetPeriodKey(def.resetCycle),
            };
          }),
        )
        .onConflictDoNothing();
    }
  }

  private async getWorkspaceRow(workspaceId: string) {
    const [ws] = await this.db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
    return ws ?? null;
  }

  private async getExchangeRate(workspaceId: string, code: string, explicitRate?: number): Promise<number> {
    if (explicitRate && explicitRate > 0) return explicitRate;
    const list = await this.listCurrencies(workspaceId);
    const match = list.find(c => c.code === code.toUpperCase());
    if (!match || match.exchangeRateMicros <= 0) throw new BillingError(400, 'EXCHANGE_RATE_REQUIRED', 'Configure an exchange rate for this currency.');
    return match.exchangeRateMicros;
  }

  private async loadLineItems(workspaceId: string, docType: BillingDocType, docIds: string[]): Promise<Map<string, DocumentLineItemDto[]>> {
    const map = new Map<string, DocumentLineItemDto[]>();
    if (docIds.length === 0) return map;
    const rows = await this.db
      .select()
      .from(documentLineItems)
      .where(and(eq(documentLineItems.workspaceId, workspaceId), eq(documentLineItems.documentType, docType), inArray(documentLineItems.documentId, docIds)))
      .orderBy(asc(documentLineItems.sortOrder));

    for (const r of rows) {
      const list = map.get(r.documentId) ?? [];
      list.push({
        id: r.id,
        itemType: (r.itemType as LineItemType) || 'item',
        catalogItemId: r.catalogItemId,
        sortOrder: r.sortOrder,
        name: r.name,
        description: r.description,
        quantity: r.quantity,
        unit: r.unit,
        unitPriceMinor: r.unitPriceMinor,
        discountBps: r.discountBps,
        taxRateIds: r.taxRateIdsJson,
        taxes: r.taxesJson,
        lineSubtotalMinor: r.lineSubtotalMinor,
        lineTaxMinor: r.lineTaxMinor,
        lineTotalMinor: r.lineTotalMinor,
        isOptional: r.isOptional,
        isSelected: r.isSelected,
        sourceTimeEntryId: r.sourceTimeEntryId,
        sourceExpenseId: r.sourceExpenseId,
      });
      map.set(r.documentId, list);
    }
    return map;
  }

  private async replaceLineItems(
    workspaceId: string,
    docType: BillingDocType,
    documentId: string,
    items: DocumentLineItemDto[],
    writer: Pick<DbClient, 'delete' | 'insert'> = this.db,
  ) {
    await writer
      .delete(documentLineItems)
      .where(and(eq(documentLineItems.workspaceId, workspaceId), eq(documentLineItems.documentType, docType), eq(documentLineItems.documentId, documentId)));
    if (items.length === 0) return;
    await writer.insert(documentLineItems).values(
      items.map(it => ({
        id: it.id,
        workspaceId,
        documentType: docType,
        documentId,
        itemType: it.itemType ?? 'item',
        catalogItemId: it.catalogItemId,
        sortOrder: it.sortOrder,
        name: it.name,
        description: it.description,
        quantity: it.quantity,
        unit: it.unit,
        unitPriceMinor: it.unitPriceMinor,
        discountBps: it.discountBps,
        taxRateIdsJson: it.taxRateIds,
        taxesJson: it.taxes,
        lineSubtotalMinor: it.lineSubtotalMinor,
        lineTaxMinor: it.lineTaxMinor,
        lineTotalMinor: it.lineTotalMinor,
        isOptional: it.isOptional,
        isSelected: it.isSelected,
        sourceTimeEntryId: it.sourceTimeEntryId,
        sourceExpenseId: it.sourceExpenseId,
      })),
    );
  }

  private async getCustomerNameMap(workspaceId: string): Promise<Map<string, string>> {
    const rows = await this.db.select({ id: customers.id, companyName: customers.companyName }).from(customers).where(eq(customers.workspaceId, workspaceId));
    return new Map(rows.map(r => [r.id, r.companyName]));
  }

  private async buildPublicWorkspace(workspaceId: string): Promise<PublicDocumentWorkspaceDto> {
    const [ws, b] = await Promise.all([this.getWorkspaceRow(workspaceId), this.getBillingBranding(workspaceId)]);
    return {
      name: ws?.name ?? 'CRM Studio',
      brandColor: b.brandColor || ws?.brandColor || '#4b5bd6',
      logoUrl: b.logoUrl ?? ws?.logoUrl ?? null,
      companyAddress: b.companyAddress,
      taxId: b.taxId || ws?.taxId || '',
      bankDetails: b.bankDetails,
      footerText: b.footerText,
    };
  }

  private async buildPublicCustomer(workspaceId: string, customerId: string): Promise<PublicDocumentCustomerDto> {
    const cust = await this.crmStore.getCustomerById(workspaceId, customerId);
    if (!cust) return { companyName: 'Customer', email: '', phone: '', taxId: '', billingAddress: {} };
    return {
      companyName: cust.companyName,
      email: cust.email,
      phone: cust.phone,
      taxId: cust.taxId,
      billingAddress: cust.billingAddress as Record<string, string>,
    };
  }

  // --- 3.1 Numbering & Branding ---

  async listNumberingConfigs(workspaceId: string): Promise<DocumentNumberingConfigDto[]> {
    await this.ensureNumberingDefaults(workspaceId);
    const rows = await this.db.select().from(documentNumberingConfigs).where(eq(documentNumberingConfigs.workspaceId, workspaceId));
    const byType = new Map(rows.map(r => [r.documentType, r]));
    return DOCUMENT_TYPES.map(docType => {
      const r = byType.get(docType)!;
      const base = {
        id: r.id,
        documentType: r.documentType as DocumentType,
        mode: r.mode as NumberingMode,
        prefix: r.prefix,
        suffix: r.suffix,
        padding: r.padding,
        randomLength: r.randomLength,
        customPattern: r.customPattern,
        resetCycle: r.resetCycle as NumberingResetCycle,
        nextSequence: r.nextSequence,
        lastResetPeriod: r.lastResetPeriod,
        updatedAt: r.updatedAt.toISOString(),
      };
      return { ...base, preview: buildNumberingPreview(base) };
    });
  }

  async updateNumberingConfig(
    workspaceId: string,
    documentType: DocumentType,
    input: {
      mode: NumberingMode;
      prefix: string;
      suffix: string;
      padding: number;
      randomLength: number;
      customPattern: string;
      resetCycle: NumberingResetCycle;
      nextSequence?: number;
    },
  ): Promise<DocumentNumberingConfigDto> {
    await this.ensureNumberingDefaults(workspaceId);
    const [updated] = await this.db
      .update(documentNumberingConfigs)
      .set({
        mode: input.mode,
        prefix: input.prefix,
        suffix: input.suffix,
        padding: input.padding,
        randomLength: input.randomLength,
        customPattern: input.customPattern,
        resetCycle: input.resetCycle,
        ...(input.nextSequence !== undefined ? { nextSequence: input.nextSequence } : {}),
        lastResetPeriod: getResetPeriodKey(input.resetCycle),
        updatedAt: new Date(),
      })
      .where(and(eq(documentNumberingConfigs.workspaceId, workspaceId), eq(documentNumberingConfigs.documentType, documentType)))
      .returning();
    if (!updated) throw new BillingError(404, 'NUMBERING_NOT_FOUND', 'Numbering config not found');
    const base = {
      id: updated.id,
      documentType: updated.documentType as DocumentType,
      mode: updated.mode as NumberingMode,
      prefix: updated.prefix,
      suffix: updated.suffix,
      padding: updated.padding,
      randomLength: updated.randomLength,
      customPattern: updated.customPattern,
      resetCycle: updated.resetCycle as NumberingResetCycle,
      nextSequence: updated.nextSequence,
      lastResetPeriod: updated.lastResetPeriod,
      updatedAt: updated.updatedAt.toISOString(),
    };
    return { ...base, preview: buildNumberingPreview(base) };
  }

  async allocateDocumentNumber(workspaceId: string, documentType: DocumentType, opts?: { clientCode?: string; date?: Date }): Promise<string> {
    await this.ensureNumberingDefaults(workspaceId);
    const now = opts?.date ?? new Date();

    return this.db.transaction(async tx => {
      // Lock the numbering config row atomically (FOR UPDATE) to prevent concurrent collisions
      const locked = await tx
        .select()
        .from(documentNumberingConfigs)
        .where(and(eq(documentNumberingConfigs.workspaceId, workspaceId), eq(documentNumberingConfigs.documentType, documentType)))
        .for('update')
        .limit(1);

      const cfg = locked[0];
      if (!cfg) throw new BillingError(500, 'NUMBERING_MISSING', 'Numbering configuration missing');

      const resetCycle = cfg.resetCycle as NumberingResetCycle;
      const mode = cfg.mode as NumberingMode;
      const period = getResetPeriodKey(resetCycle, now);
      let seq = cfg.nextSequence;
      let lastPeriod = cfg.lastResetPeriod;

      if (shouldResetCounter(resetCycle, lastPeriod, now)) {
        seq = 1;
        lastPeriod = period;
      } else if (period && !lastPeriod) {
        lastPeriod = period;
      }

      const numberExists = async (candidate: string): Promise<boolean> => {
        if (documentType === 'invoice') {
          const hit = await tx
            .select({ id: invoices.id })
            .from(invoices)
            .where(and(eq(invoices.workspaceId, workspaceId), eq(invoices.invoiceNumber, candidate)))
            .limit(1);
          return hit.length > 0;
        }
        if (documentType === 'estimate') {
          const hit = await tx
            .select({ id: estimates.id })
            .from(estimates)
            .where(and(eq(estimates.workspaceId, workspaceId), eq(estimates.estimateNumber, candidate)))
            .limit(1);
          return hit.length > 0;
        }
        if (documentType === 'credit_note') {
          const hit = await tx
            .select({ id: creditNotes.id })
            .from(creditNotes)
            .where(and(eq(creditNotes.workspaceId, workspaceId), eq(creditNotes.creditNoteNumber, candidate)))
            .limit(1);
          return hit.length > 0;
        }
        if (documentType === 'proposal') {
          const hit = await tx
            .select({ id: proposals.id })
            .from(proposals)
            .where(and(eq(proposals.workspaceId, workspaceId), eq(proposals.proposalNumber, candidate)))
            .limit(1);
          return hit.length > 0;
        }
        if (documentType === 'contract') {
          const hit = await tx
            .select({ id: contracts.id })
            .from(contracts)
            .where(and(eq(contracts.workspaceId, workspaceId), eq(contracts.contractNumber, candidate)))
            .limit(1);
          return hit.length > 0;
        }
        if (documentType === 'payment_receipt') {
          const hit = await tx
            .select({ id: payments.id })
            .from(payments)
            .where(and(eq(payments.workspaceId, workspaceId), eq(payments.receiptNumber, candidate)))
            .limit(1);
          return hit.length > 0;
        }
        if (documentType === 'ticket') {
          const hit = await tx
            .select({ id: portalTickets.id })
            .from(portalTickets)
            .where(and(eq(portalTickets.workspaceId, workspaceId), eq(portalTickets.ticketNumber, candidate)))
            .limit(1);
          return hit.length > 0;
        }
        return false;
      };

      for (let attempt = 0; attempt < 25; attempt++) {
        const candidate = formatDocumentNumber(
          {
            mode,
            prefix: cfg.prefix,
            suffix: cfg.suffix,
            padding: cfg.padding,
            randomLength: cfg.randomLength,
            customPattern: cfg.customPattern,
          },
          { sequenceNumber: seq, date: now, clientCode: opts?.clientCode },
        );

        const exists = await numberExists(candidate);
        if (!exists) {
          const nextSeq = mode === 'random_alnum' || mode === 'random_numeric' ? seq : seq + 1;
          await tx
            .update(documentNumberingConfigs)
            .set({ nextSequence: nextSeq, lastResetPeriod: lastPeriod, updatedAt: new Date() })
            .where(eq(documentNumberingConfigs.id, cfg.id));
          return candidate;
        }
        if (mode !== 'random_alnum' && mode !== 'random_numeric') {
          seq += 1;
        }
      }

      throw new BillingError(409, 'NUMBER_COLLISION', `Unable to allocate unique ${documentType} number`);
    });
  }

  async getBillingBranding(workspaceId: string): Promise<BillingBrandingDto> {
    const ws = await this.getWorkspaceRow(workspaceId);
    const saved = (ws?.settingsJson?.billingBranding ?? {}) as Partial<BillingBrandingDto>;
    return {
      ...DEFAULT_BILLING_BRANDING,
      brandColor: ws?.brandColor ?? DEFAULT_BILLING_BRANDING.brandColor,
      logoUrl: ws?.logoUrl ?? null,
      taxId: ws?.taxId ?? '',
      ...saved,
    };
  }

  async updateBillingBranding(workspaceId: string, patch: Partial<BillingBrandingDto>): Promise<BillingBrandingDto> {
    const current = await this.getBillingBranding(workspaceId);
    const next: BillingBrandingDto = { ...current, ...patch };
    await this.db
      .update(workspaces)
      .set({
        settingsJson: sql`${workspaces.settingsJson} || ${JSON.stringify({ billingBranding: next })}::jsonb`,
        brandColor: next.brandColor,
        logoUrl: next.logoUrl,
        taxId: next.taxId || null,
        updatedAt: new Date(),
      })
      .where(eq(workspaces.id, workspaceId));

    // Invalidate PDF cache across documents in workspace
    await Promise.all([
      this.db
        .update(invoices)
        .set({ pdfVersion: sql`${invoices.pdfVersion} + 1`, pdfCacheKey: null })
        .where(eq(invoices.workspaceId, workspaceId)),
      this.db
        .update(estimates)
        .set({ pdfVersion: sql`${estimates.pdfVersion} + 1`, pdfCacheKey: null })
        .where(eq(estimates.workspaceId, workspaceId)),
      this.db
        .update(creditNotes)
        .set({ pdfVersion: sql`${creditNotes.pdfVersion} + 1`, pdfCacheKey: null })
        .where(eq(creditNotes.workspaceId, workspaceId)),
    ]);

    return next;
  }

  // --- 3.2 Taxes, Currencies, Catalog ---

  async listTaxRates(workspaceId: string): Promise<TaxRateDto[]> {
    let rows = await this.db.select().from(taxRates).where(eq(taxRates.workspaceId, workspaceId)).orderBy(asc(taxRates.name), asc(taxRates.createdAt));
    if (rows.length === 0) {
      await this.runSeedOnce(`taxes:${workspaceId}`, async () => {
        const recheck = await this.db.select({ id: taxRates.id }).from(taxRates).where(eq(taxRates.workspaceId, workspaceId)).limit(1);
        if (recheck.length === 0) {
          await this.db.insert(taxRates).values(DEFAULT_TAX_RATES.map(t => ({ workspaceId, ...t, isActive: true })));
        }
      });
      rows = await this.db.select().from(taxRates).where(eq(taxRates.workspaceId, workspaceId)).orderBy(asc(taxRates.name), asc(taxRates.createdAt));
    }

    // Deduplicate identical default tax rows caused by prior concurrent requests
    const seen = new Set<string>();
    const duplicateIds: string[] = [];
    const uniqueRows = rows.filter(r => {
      const sig = `${r.code.toUpperCase()}:${r.name.toLowerCase()}:${r.rateBps}:${r.taxType}`;
      if (seen.has(sig)) {
        duplicateIds.push(r.id);
        return false;
      }
      seen.add(sig);
      return true;
    });
    if (duplicateIds.length > 0) {
      await this.db.delete(taxRates).where(and(eq(taxRates.workspaceId, workspaceId), inArray(taxRates.id, duplicateIds)));
    }

    return uniqueRows.map(r => ({
      id: r.id,
      name: r.name,
      code: r.code,
      rateBps: r.rateBps,
      taxType: r.taxType as TaxType,
      isDefault: r.isDefault,
      isActive: r.isActive,
      description: r.description,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  async createTaxRate(
    workspaceId: string,
    input: { name: string; code: string; rateBps: number; taxType: TaxType; isDefault: boolean; isActive: boolean; description: string },
  ): Promise<TaxRateDto> {
    if (input.isDefault) {
      await this.db.update(taxRates).set({ isDefault: false }).where(eq(taxRates.workspaceId, workspaceId));
    }
    const [r] = await this.db
      .insert(taxRates)
      .values({ workspaceId, ...input, code: input.code.toUpperCase() })
      .returning();
    if (!r) throw new BillingError(500, 'TAX_CREATE_FAILED', 'Failed to create tax rate');
    return {
      id: r.id,
      name: r.name,
      code: r.code,
      rateBps: r.rateBps,
      taxType: r.taxType as TaxType,
      isDefault: r.isDefault,
      isActive: r.isActive,
      description: r.description,
      createdAt: r.createdAt.toISOString(),
    };
  }

  async updateTaxRate(
    workspaceId: string,
    taxId: string,
    patch: Partial<{ name: string; code: string; rateBps: number; taxType: TaxType; isDefault: boolean; isActive: boolean; description: string }>,
  ): Promise<TaxRateDto | null> {
    if (patch.isDefault) {
      await this.db.update(taxRates).set({ isDefault: false }).where(eq(taxRates.workspaceId, workspaceId));
    }
    const [r] = await this.db
      .update(taxRates)
      .set({
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.code !== undefined ? { code: patch.code.toUpperCase() } : {}),
        ...(patch.rateBps !== undefined ? { rateBps: patch.rateBps } : {}),
        ...(patch.taxType !== undefined ? { taxType: patch.taxType } : {}),
        ...(patch.isDefault !== undefined ? { isDefault: patch.isDefault } : {}),
        ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(taxRates.id, taxId), eq(taxRates.workspaceId, workspaceId)))
      .returning();
    if (!r) return null;
    return {
      id: r.id,
      name: r.name,
      code: r.code,
      rateBps: r.rateBps,
      taxType: r.taxType as TaxType,
      isDefault: r.isDefault,
      isActive: r.isActive,
      description: r.description,
      createdAt: r.createdAt.toISOString(),
    };
  }

  async deleteTaxRate(workspaceId: string, taxId: string): Promise<boolean> {
    const del = await this.db
      .delete(taxRates)
      .where(and(eq(taxRates.id, taxId), eq(taxRates.workspaceId, workspaceId)))
      .returning({ id: taxRates.id });
    return del.length > 0;
  }

  async listCurrencies(workspaceId: string): Promise<WorkspaceCurrencyDto[]> {
    let rows = await this.db
      .select()
      .from(workspaceCurrencies)
      .where(eq(workspaceCurrencies.workspaceId, workspaceId))
      .orderBy(desc(workspaceCurrencies.isBase), asc(workspaceCurrencies.code));
    if (rows.length === 0) {
      await this.runSeedOnce(`currencies:${workspaceId}`, async () => {
        const recheck = await this.db
          .select({ id: workspaceCurrencies.id })
          .from(workspaceCurrencies)
          .where(eq(workspaceCurrencies.workspaceId, workspaceId))
          .limit(1);
        if (recheck.length === 0) {
          const ws = await this.getWorkspaceRow(workspaceId);
          const defaults = getDefaultCurrenciesForWorkspace(ws?.defaultCurrency ?? 'NGN');
          await this.db
            .insert(workspaceCurrencies)
            .values(defaults.map(c => ({ workspaceId, ...c })))
            .onConflictDoNothing();
        }
      });
      rows = await this.db
        .select()
        .from(workspaceCurrencies)
        .where(eq(workspaceCurrencies.workspaceId, workspaceId))
        .orderBy(desc(workspaceCurrencies.isBase), asc(workspaceCurrencies.code));
    }
    return rows.map(r => ({
      id: r.id,
      code: r.code,
      name: r.name,
      symbol: r.symbol,
      decimals: r.decimals,
      exchangeRateMicros: r.exchangeRateMicros,
      isBase: r.isBase,
      isActive: r.isActive,
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  async upsertCurrency(
    workspaceId: string,
    input: { code: string; name: string; symbol: string; decimals: number; exchangeRateMicros: number; isBase: boolean; isActive: boolean },
  ): Promise<WorkspaceCurrencyDto> {
    const code = input.code.toUpperCase();
    if (input.isBase) {
      await this.db.update(workspaceCurrencies).set({ isBase: false }).where(eq(workspaceCurrencies.workspaceId, workspaceId));
    }
    const existing = await this.db
      .select()
      .from(workspaceCurrencies)
      .where(and(eq(workspaceCurrencies.workspaceId, workspaceId), eq(workspaceCurrencies.code, code)))
      .limit(1);

    const rate = input.isBase ? 1_000_000 : input.exchangeRateMicros;
    let row = existing[0];
    if (row) {
      const [u] = await this.db
        .update(workspaceCurrencies)
        .set({
          name: input.name,
          symbol: input.symbol,
          decimals: input.decimals,
          exchangeRateMicros: rate,
          isBase: input.isBase,
          isActive: input.isActive,
          updatedAt: new Date(),
        })
        .where(eq(workspaceCurrencies.id, row.id))
        .returning();
      row = u;
    } else {
      const [ins] = await this.db
        .insert(workspaceCurrencies)
        .values({
          workspaceId,
          code,
          name: input.name,
          symbol: input.symbol,
          decimals: input.decimals,
          exchangeRateMicros: rate,
          isBase: input.isBase,
          isActive: input.isActive,
        })
        .returning();
      row = ins;
    }
    if (!row) throw new BillingError(500, 'CURRENCY_UPSERT_FAILED', 'Failed to save currency');
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      symbol: row.symbol,
      decimals: row.decimals,
      exchangeRateMicros: row.exchangeRateMicros,
      isBase: row.isBase,
      isActive: row.isActive,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async deleteCurrency(workspaceId: string, code: string): Promise<boolean> {
    const upper = code.toUpperCase();
    const [row] = await this.db
      .select()
      .from(workspaceCurrencies)
      .where(and(eq(workspaceCurrencies.workspaceId, workspaceId), eq(workspaceCurrencies.code, upper)))
      .limit(1);
    if (!row) return false;
    if (row.isBase) throw new BillingError(400, 'CANNOT_DELETE_BASE_CURRENCY', 'Cannot delete the workspace base currency');
    await this.db.delete(workspaceCurrencies).where(eq(workspaceCurrencies.id, row.id));
    return true;
  }

  async listCatalogItems(workspaceId: string): Promise<CatalogItemDto[]> {
    let rows = await this.db.select().from(catalogItems).where(eq(catalogItems.workspaceId, workspaceId)).orderBy(desc(catalogItems.createdAt));
    if (rows.length === 0) {
      await this.runSeedOnce(`catalog:${workspaceId}`, async () => {
        const recheck = await this.db.select({ id: catalogItems.id }).from(catalogItems).where(eq(catalogItems.workspaceId, workspaceId)).limit(1);
        if (recheck.length === 0) {
          const [ws, taxes] = await Promise.all([this.getWorkspaceRow(workspaceId), this.listTaxRates(workspaceId)]);
          const defTax = taxes.find(t => t.isDefault);
          await this.db.insert(catalogItems).values(
            DEFAULT_CATALOG_ITEMS.map(item => ({
              workspaceId,
              ...item,
              currency: ws?.defaultCurrency ?? 'NGN',
              defaultTaxRateIdsJson: defTax ? [defTax.id] : [],
              isActive: true,
            })),
          );
        }
      });
      rows = await this.db.select().from(catalogItems).where(eq(catalogItems.workspaceId, workspaceId)).orderBy(desc(catalogItems.createdAt));
    }
    return rows.map(r => ({
      id: r.id,
      sku: r.sku,
      name: r.name,
      description: r.description,
      unit: r.unit,
      unitPriceMinor: r.unitPriceMinor,
      currency: r.currency,
      defaultTaxRateIds: r.defaultTaxRateIdsJson,
      category: r.category,
      isActive: r.isActive,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  async createCatalogItem(
    workspaceId: string,
    input: {
      sku: string;
      name: string;
      description: string;
      unit: string;
      unitPriceMinor: number;
      currency: string;
      defaultTaxRateIds: string[];
      category: string;
      isActive: boolean;
    },
  ): Promise<CatalogItemDto> {
    const [r] = await this.db
      .insert(catalogItems)
      .values({
        workspaceId,
        sku: input.sku,
        name: input.name,
        description: input.description,
        unit: input.unit,
        unitPriceMinor: input.unitPriceMinor,
        currency: input.currency.toUpperCase(),
        defaultTaxRateIdsJson: input.defaultTaxRateIds,
        category: input.category,
        isActive: input.isActive,
      })
      .returning();
    if (!r) throw new BillingError(500, 'CATALOG_CREATE_FAILED', 'Failed to create catalog item');
    return {
      id: r.id,
      sku: r.sku,
      name: r.name,
      description: r.description,
      unit: r.unit,
      unitPriceMinor: r.unitPriceMinor,
      currency: r.currency,
      defaultTaxRateIds: r.defaultTaxRateIdsJson,
      category: r.category,
      isActive: r.isActive,
      createdAt: r.createdAt.toISOString(),
    };
  }

  async updateCatalogItem(
    workspaceId: string,
    itemId: string,
    patch: Partial<{
      sku: string;
      name: string;
      description: string;
      unit: string;
      unitPriceMinor: number;
      currency: string;
      defaultTaxRateIds: string[];
      category: string;
      isActive: boolean;
    }>,
  ): Promise<CatalogItemDto | null> {
    const [r] = await this.db
      .update(catalogItems)
      .set({
        ...(patch.sku !== undefined ? { sku: patch.sku } : {}),
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        ...(patch.unit !== undefined ? { unit: patch.unit } : {}),
        ...(patch.unitPriceMinor !== undefined ? { unitPriceMinor: patch.unitPriceMinor } : {}),
        ...(patch.currency !== undefined ? { currency: patch.currency.toUpperCase() } : {}),
        ...(patch.defaultTaxRateIds !== undefined ? { defaultTaxRateIdsJson: patch.defaultTaxRateIds } : {}),
        ...(patch.category !== undefined ? { category: patch.category } : {}),
        ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(catalogItems.id, itemId), eq(catalogItems.workspaceId, workspaceId)))
      .returning();
    if (!r) return null;
    return {
      id: r.id,
      sku: r.sku,
      name: r.name,
      description: r.description,
      unit: r.unit,
      unitPriceMinor: r.unitPriceMinor,
      currency: r.currency,
      defaultTaxRateIds: r.defaultTaxRateIdsJson,
      category: r.category,
      isActive: r.isActive,
      createdAt: r.createdAt.toISOString(),
    };
  }

  async deleteCatalogItem(workspaceId: string, itemId: string): Promise<boolean> {
    const del = await this.db
      .delete(catalogItems)
      .where(and(eq(catalogItems.id, itemId), eq(catalogItems.workspaceId, workspaceId)))
      .returning({ id: catalogItems.id });
    return del.length > 0;
  }

  // --- 3.3 Invoices & Recurring ---

  private mapInvoiceRow(r: typeof invoices.$inferSelect, items: DocumentLineItemDto[], customerName?: string): InvoiceDto {
    return {
      id: r.id,
      customerId: r.customerId,
      customerName,
      projectId: r.projectId,
      postingAccountId: r.postingAccountId,
      invoiceNumber: r.invoiceNumber,
      publicToken: r.publicToken,
      status: r.status as InvoiceStatus,
      issueDate: r.issueDate,
      dueDate: r.dueDate,
      currency: r.currency,
      exchangeRateMicros: r.exchangeRateMicros,
      subtotalMinor: r.subtotalMinor,
      discountType: r.discountType as DiscountType,
      discountValue: r.discountValue,
      discountTiming: r.discountTiming as DiscountTiming,
      discountMinor: r.discountMinor,
      taxTotalMinor: r.taxTotalMinor,
      adjustmentMinor: r.adjustmentMinor,
      totalMinor: r.totalMinor,
      amountPaidMinor: r.amountPaidMinor,
      creditsAppliedMinor: r.creditsAppliedMinor,
      balanceDueMinor: r.balanceDueMinor,
      liveTax: r.liveTax,
      taxBreakdown: r.taxBreakdownJson,
      paymentSchedule: r.paymentScheduleJson,
      notes: r.notes,
      terms: r.terms,
      internalNotes: r.internalNotes,
      templateKey: r.templateKey as PdfTemplateKey,
      allowedPaymentMethods:
        r.liveTax?.eligibleMinor && r.liveTax.rules.whtBps
          ? []
          : r.allowedPaymentMethodsJson?.length
            ? r.allowedPaymentMethodsJson
            : ['paystack', 'flutterwave', 'offline'],
      sourceEstimateId: r.sourceEstimateId,
      recurringScheduleId: r.recurringScheduleId,
      sentAt: r.sentAt?.toISOString() ?? null,
      viewedAt: r.viewedAt?.toISOString() ?? null,
      viewCount: r.viewCount,
      paidAt: r.paidAt?.toISOString() ?? null,
      voidedAt: r.voidedAt?.toISOString() ?? null,
      pdfVersion: r.pdfVersion,
      lastReminderSentAt: r.lastReminderSentAt?.toISOString() ?? null,
      reminderCount: r.reminderCount,
      items,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  async listInvoices(workspaceId: string, filters?: { customerId?: string; projectId?: string; status?: string }): Promise<InvoiceDto[]> {
    const conds = [eq(invoices.workspaceId, workspaceId)];
    if (filters?.customerId) conds.push(eq(invoices.customerId, filters.customerId));
    if (filters?.projectId) conds.push(eq(invoices.projectId, filters.projectId));
    if (filters?.status) conds.push(eq(invoices.status, filters.status));

    const rows = await this.db
      .select()
      .from(invoices)
      .where(and(...conds))
      .orderBy(desc(invoices.createdAt));
    const [itemsMap, nameMap] = await Promise.all([
      this.loadLineItems(
        workspaceId,
        'invoice',
        rows.map(r => r.id),
      ),
      this.getCustomerNameMap(workspaceId),
    ]);
    return rows.map(r => this.mapInvoiceRow(r, itemsMap.get(r.id) ?? [], nameMap.get(r.customerId)));
  }

  async getInvoice(workspaceId: string, invoiceId: string): Promise<InvoiceDto | null> {
    const [r] = await this.db
      .select()
      .from(invoices)
      .where(and(eq(invoices.id, invoiceId), eq(invoices.workspaceId, workspaceId)))
      .limit(1);
    if (!r) return null;
    const [itemsMap, cust] = await Promise.all([this.loadLineItems(workspaceId, 'invoice', [r.id]), this.crmStore.getCustomerById(workspaceId, r.customerId)]);
    return this.mapInvoiceRow(r, itemsMap.get(r.id) ?? [], cust?.companyName);
  }

  async createInvoice(
    workspaceId: string,
    actorId: string | null,
    input: CreateInvoiceInput,
    occurrence?: Parameters<typeof checkOccurrence>[1],
  ): Promise<InvoiceDto> {
    const customer = await this.crmStore.getCustomerById(workspaceId, input.customerId);
    if (!customer) throw new BillingError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');

    const [branding, taxes, ws] = await Promise.all([this.getBillingBranding(workspaceId), this.listTaxRates(workspaceId), this.getWorkspaceRow(workspaceId)]);

    const currency = (input.currency || customer.currency || ws?.defaultCurrency || 'NGN').toUpperCase();
    const exchangeRateMicros = await this.getExchangeRate(workspaceId, currency, input.exchangeRateMicros);
    const issueDate = input.issueDate || todayIso();
    const dueDate = input.dueDate || addDaysIso(issueDate, 14);
    const invoiceId = randomUUID();

    const combinedItems: DocumentLineItemInput[] = [...(input.items ?? [])];
    const importedTimeEntryIds: string[] = [];
    const importedExpenseIds: string[] = [];

    if (input.importTimeEntryIds?.length) {
      const unbilledEntries = await this.db
        .select()
        .from(timeEntries)
        .where(and(eq(timeEntries.workspaceId, workspaceId), inArray(timeEntries.id, input.importTimeEntryIds), isNull(timeEntries.billedInvoiceId)));
      for (const te of unbilledEntries) {
        importedTimeEntryIds.push(te.id);
        const hours = Number((te.durationMinutes / 60).toFixed(2)) || 0.02;
        combinedItems.push({
          name: te.description || 'Billable Time Entry',
          description: `Logged ${te.durationMinutes} mins (${te.startedAt.toISOString().slice(0, 10)})`,
          quantity: hours,
          unit: 'hr',
          unitPriceMinor: te.hourlyRateMinor ?? 0,
          discountBps: 0,
          taxRateIds: [],
          isOptional: false,
          isSelected: true,
          sourceTimeEntryId: te.id,
        });
      }
    }
    if (input.importExpenseIds?.length) {
      const unbilledExpenses = await this.db
        .select()
        .from(expenses)
        .where(
          and(
            eq(expenses.workspaceId, workspaceId),
            inArray(expenses.id, input.importExpenseIds),
            isNull(expenses.billedInvoiceId),
            eq(expenses.isBillable, true),
            eq(expenses.customerId, input.customerId),
            eq(expenses.currency, currency),
            inArray(expenses.status, ['approved', 'reimbursed']),
          ),
        );
      if (unbilledExpenses.length !== new Set(input.importExpenseIds).size)
        throw new BillingError(409, 'INVALID_BILLABLE_EXPENSE', 'Choose approved, unbilled expenses for this customer and currency');
      for (const exp of unbilledExpenses) {
        importedExpenseIds.push(exp.id);
        combinedItems.push({
          name: exp.title,
          description: `Billable expense (${exp.expenseDate})`,
          quantity: 1,
          unit: 'expense',
          unitPriceMinor: billableExpensePrice(exp.amountMinor, exp.markupBps),
          discountBps: 0,
          taxRateIds: [],
          isOptional: false,
          isSelected: true,
          sourceExpenseId: exp.id,
        });
      }
    }

    if (combinedItems.length === 0) {
      throw new BillingError(400, 'EMPTY_ITEMS', 'Invoice must contain at least one line item or billable time/expense entry');
    }

    const { lineDtos, totals } = resolveLineItemsAndTotals({
      liveTax: input.liveTax,
      items: combinedItems,
      taxRates: taxes,
      discountType: input.discountType,
      discountValue: input.discountValue,
      discountTiming: input.discountTiming,
      adjustmentMinor: input.adjustmentMinor,
      idGenerator: () => randomUUID(),
    });
    if (occurrence) await checkOccurrence(this.finance, occurrence, input.items ?? [], totals);
    else
      await authorizeDocument(this.finance, workspaceId, actorId, {
        type: 'invoice',
        customerId: customer.id,
        currency: currency,
        input: input,
        totals,
        lines: lineDtos,
        description: lineDtos.map(l => l.name).join(', '),
        resolved: { issueDate, exchangeRateMicros, dueDate },
      });

    const invoiceNumber =
      input.documentNumberOverride?.trim() ||
      (await this.allocateDocumentNumber(workspaceId, 'invoice', {
        clientCode: customer.code || customer.companyName.slice(0, 4),
        date: new Date(`${issueDate}T00:00:00Z`),
      }));

    const status = input.status === 'sent' ? 'sent' : 'draft';
    const row = await this.db.transaction(async tx => {
      if (input.liveTax) {
        const [config] = await tx.select().from(taxPolicies).where(eq(taxPolicies.workspaceId, workspaceId)).for('share');
        if (!config?.policy.enabled || config.policy.approved?.version !== input.liveTax.rules.version)
          throw new BillingError(409, 'RULE_CHANGED', 'Refresh the approved tax version');
      }
      const [inserted] = await tx
        .insert(invoices)
        .values({
          id: invoiceId,
          workspaceId,
          customerId: customer.id,
          projectId: input.projectId ?? null,
          postingAccountId: input.postingAccountId ?? null,
          invoiceNumber,
          publicToken: generateOpaqueToken(24),
          status,
          issueDate,
          dueDate,
          currency,
          exchangeRateMicros,
          subtotalMinor: totals.subtotalMinor,
          discountType: input.discountType ?? 'none',
          discountValue: input.discountValue ?? 0,
          discountTiming: input.discountTiming ?? 'before_tax',
          discountMinor: totals.discountMinor,
          taxTotalMinor: totals.taxTotalMinor,
          adjustmentMinor: totals.adjustmentMinor,
          totalMinor: totals.totalMinor,
          amountPaidMinor: 0,
          creditsAppliedMinor: 0,
          balanceDueMinor: totals.totalMinor,
          taxBreakdownJson: totals.taxBreakdown,
          liveTax: input.liveTax,
          paymentScheduleJson: (input.paymentSchedule ?? []).map(s => ({ ...s, id: s.id || randomUUID(), status: s.status ?? 'pending' })),
          notes: input.notes ?? '',
          terms: input.terms ?? branding.defaultInvoiceTerms,
          internalNotes: input.internalNotes ?? '',
          templateKey: input.templateKey ?? branding.defaultTemplate,
          allowedPaymentMethodsJson: input.allowedPaymentMethods ?? ['paystack', 'flutterwave', 'offline'],
          sourceEstimateId: input.sourceEstimateId ?? null,
          recurringScheduleId: input.recurringScheduleId ?? null,
          sentAt: status === 'sent' ? new Date() : null,
          legacyPerfexId: input.legacyPerfexId ?? null,
          createdById: actorId,
        })
        .returning();

      if (!inserted) throw new BillingError(500, 'INVOICE_CREATE_FAILED', 'Failed to create invoice');

      if (lineDtos.length > 0) {
        await tx.insert(documentLineItems).values(
          lineDtos.map(it => ({
            id: it.id,
            workspaceId,
            documentType: 'invoice',
            documentId: inserted.id,
            itemType: it.itemType ?? 'item',
            catalogItemId: it.catalogItemId,
            sortOrder: it.sortOrder,
            name: it.name,
            description: it.description,
            quantity: it.quantity,
            unit: it.unit,
            unitPriceMinor: it.unitPriceMinor,
            discountBps: it.discountBps,
            taxRateIdsJson: it.taxRateIds,
            taxesJson: it.taxes,
            lineSubtotalMinor: it.lineSubtotalMinor,
            lineTaxMinor: it.lineTaxMinor,
            lineTotalMinor: it.lineTotalMinor,
            isOptional: it.isOptional,
            isSelected: it.isSelected,
            sourceTimeEntryId: it.sourceTimeEntryId,
            sourceExpenseId: it.sourceExpenseId,
          })),
        );
      }

      if (importedTimeEntryIds.length > 0) {
        await tx
          .update(timeEntries)
          .set({ billedInvoiceId: inserted.id, updatedAt: new Date() })
          .where(and(eq(timeEntries.workspaceId, workspaceId), inArray(timeEntries.id, importedTimeEntryIds), isNull(timeEntries.billedInvoiceId)));
      }
      if (importedExpenseIds.length > 0) {
        const linked = await tx
          .update(expenses)
          .set({ billedInvoiceId: inserted.id, updatedAt: new Date() })
          .where(
            and(
              eq(expenses.workspaceId, workspaceId),
              inArray(expenses.id, importedExpenseIds),
              isNull(expenses.billedInvoiceId),
              eq(expenses.isBillable, true),
              eq(expenses.customerId, input.customerId),
              eq(expenses.currency, currency),
              inArray(expenses.status, ['approved', 'reimbursed']),
            ),
          )
          .returning({ id: expenses.id });
        if (linked.length !== importedExpenseIds.length)
          throw new BillingError(409, 'EXPENSE_LINK_CHANGED', 'One or more expenses were billed or changed during invoicing');
      }

      await tx.insert(activityLogs).values({
        workspaceId,
        actorId,
        actorType: actorId ? 'user' : 'system',
        verb: 'created invoice',
        entityType: 'invoice',
        entityId: inserted.id,
        metadataJson: { name: inserted.invoiceNumber, customer: customer.companyName },
      });

      return inserted;
    });

    return this.mapInvoiceRow(row, lineDtos, customer.companyName);
  }

  private invoiceWriteVersion(workspaceId: string, invoice: InvoiceDto) {
    return and(
      eq(invoices.workspaceId, workspaceId),
      eq(invoices.id, invoice.id),
      eq(invoices.pdfVersion, invoice.pdfVersion),
      eq(invoices.status, invoice.status),
      eq(invoices.amountPaidMinor, invoice.amountPaidMinor),
      eq(invoices.creditsAppliedMinor, invoice.creditsAppliedMinor),
    );
  }

  async updateInvoice(workspaceId: string, invoiceId: string, patch: UpdateInvoiceInput, actorId?: string): Promise<InvoiceDto | null> {
    const existing = await this.getInvoice(workspaceId, invoiceId);
    if (!existing) return null;
    if (existing.liveTax) throw new BillingError(409, 'TAX_DOCUMENT_FIXED', 'Posted tax documents are immutable. Use a credit or void and reissue.');
    if (existing.status === 'void') throw new BillingError(400, 'INVOICE_VOID', 'Voided invoices cannot be edited');
    if (existing.status !== 'draft' && patch.postingAccountId !== undefined && patch.postingAccountId !== (existing.postingAccountId ?? null))
      throw new BillingError(409, 'POSTING_ACCOUNT_FIXED', 'The posting account is locked after issue.');

    const taxes = await this.listTaxRates(workspaceId);
    const nextCurrency = patch.currency ? patch.currency.toUpperCase() : existing.currency;
    const nextRate =
      patch.exchangeRateMicros ?? (nextCurrency !== existing.currency ? await this.getExchangeRate(workspaceId, nextCurrency) : existing.exchangeRateMicros);

    if (
      existing.status !== 'draft' &&
      (nextCurrency !== existing.currency || nextRate !== existing.exchangeRateMicros || (patch.issueDate && patch.issueDate !== existing.issueDate))
    ) {
      throw new BillingError(409, 'INVOICE_TERMS_POSTED', 'Currency, exchange rate and issue date are fixed after invoice issuance');
    }

    const itemsInput: DocumentLineItemInput[] = patch.items
      ? patch.items
      : existing.items.map(it => ({
          itemType: it.itemType,
          catalogItemId: it.catalogItemId,
          name: it.name,
          description: it.description,
          quantity: it.quantity,
          unit: it.unit,
          unitPriceMinor: it.unitPriceMinor,
          discountBps: it.discountBps,
          taxRateIds: it.taxRateIds,
          isOptional: it.isOptional,
          isSelected: it.isSelected,
          sourceTimeEntryId: it.sourceTimeEntryId,
          sourceExpenseId: it.sourceExpenseId,
        }));

    const { lineDtos, totals } = resolveLineItemsAndTotals({
      items: itemsInput,
      taxRates: taxes,
      discountType: patch.discountType ?? existing.discountType,
      discountValue: patch.discountValue ?? existing.discountValue,
      discountTiming: patch.discountTiming ?? existing.discountTiming,
      adjustmentMinor: patch.adjustmentMinor ?? existing.adjustmentMinor,
      idGenerator: () => randomUUID(),
    });
    await authorizeDocument(this.finance, workspaceId, actorId ?? null, {
      type: 'invoice',
      customerId: existing.customerId,
      currency: nextCurrency,
      input: patch,
      totals,
      lines: lineDtos,
      description: lineDtos.map(l => l.name).join(', '),
      resolved: { nextRate },
      prior: existing,
    });

    const balanceDueMinor = totals.totalMinor - existing.amountPaidMinor - existing.creditsAppliedMinor;
    if (balanceDueMinor < 0)
      throw new BillingError(409, 'INVOICE_TOTAL_BELOW_SETTLEMENT', 'Invoice total cannot be less than its recorded payments and credits.');
    const dueDate = patch.dueDate ?? existing.dueDate;
    const status =
      existing.status === 'draft'
        ? 'draft'
        : balanceDueMinor === 0
          ? 'paid'
          : existing.amountPaidMinor > 0 || existing.creditsAppliedMinor > 0
            ? 'partially_paid'
            : dueDate < todayIso()
              ? 'overdue'
              : 'sent';

    return this.db.transaction(async tx => {
      const [updated] = await tx
        .update(invoices)
        .set({
          postingAccountId: patch.postingAccountId === undefined ? existing.postingAccountId : patch.postingAccountId,
          projectId: patch.projectId !== undefined ? patch.projectId : existing.projectId,
          issueDate: patch.issueDate ?? existing.issueDate,
          dueDate,
          status,
          paidAt: status === 'paid' ? (existing.paidAt ? new Date(existing.paidAt) : new Date()) : null,
          currency: nextCurrency,
          exchangeRateMicros: nextRate,
          discountType: patch.discountType ?? existing.discountType,
          discountValue: patch.discountValue ?? existing.discountValue,
          discountTiming: patch.discountTiming ?? existing.discountTiming,
          subtotalMinor: totals.subtotalMinor,
          discountMinor: totals.discountMinor,
          taxTotalMinor: totals.taxTotalMinor,
          adjustmentMinor: totals.adjustmentMinor,
          totalMinor: totals.totalMinor,
          balanceDueMinor,
          taxBreakdownJson: totals.taxBreakdown,
          paymentScheduleJson: patch.paymentSchedule ?? existing.paymentSchedule,
          notes: patch.notes ?? existing.notes,
          terms: patch.terms ?? existing.terms,
          internalNotes: patch.internalNotes ?? existing.internalNotes,
          templateKey: patch.templateKey ?? existing.templateKey,
          allowedPaymentMethodsJson: patch.allowedPaymentMethods ?? existing.allowedPaymentMethods,
          pdfVersion: existing.pdfVersion + 1,
          pdfCacheKey: null,
          updatedAt: new Date(),
        })
        .where(this.invoiceWriteVersion(workspaceId, existing))
        .returning();

      if (!updated) throw new BillingError(409, 'INVOICE_CHANGED', 'Invoice changed during this operation. Refresh it and retry.');
      await this.replaceLineItems(workspaceId, 'invoice', invoiceId, lineDtos, tx);
      return this.mapInvoiceRow(updated, lineDtos, existing.customerName);
    });
  }

  async sendInvoice(workspaceId: string, invoiceId: string, actorId: string | null): Promise<InvoiceDto | null> {
    const existing = await this.getInvoice(workspaceId, invoiceId);
    if (!existing) return null;
    if (existing.status === 'void') throw new BillingError(400, 'INVOICE_VOID', 'Cannot send a void invoice');
    return this.db.transaction(async tx => {
      const [updated] = await tx
        .update(invoices)
        .set({
          status: existing.status === 'draft' ? 'sent' : existing.status,
          sentAt: existing.sentAt ? new Date(existing.sentAt) : new Date(),
          pdfVersion: existing.pdfVersion + 1,
          pdfCacheKey: null,
          updatedAt: new Date(),
        })
        .where(this.invoiceWriteVersion(workspaceId, existing))
        .returning();
      if (!updated) throw new BillingError(409, 'INVOICE_CHANGED', 'Invoice changed during this operation. Refresh it and retry.');
      await tx.insert(activityLogs).values({
        workspaceId,
        actorId,
        actorType: actorId ? 'user' : 'system',
        verb: 'sent invoice',
        entityType: 'invoice',
        entityId: invoiceId,
        metadataJson: { name: existing.invoiceNumber },
      });
      return this.mapInvoiceRow(updated, existing.items, existing.customerName);
    });
  }

  async deleteEstimate(ws: string, id: string) {
    return this.db.transaction(async tx => {
      const scope = and(eq(estimates.workspaceId, ws), eq(estimates.id, id));
      const [e] = await tx.select().from(estimates).where(scope).for('update');
      if (!e) return false;
      const [link] = await tx.execute<{ linked: boolean }>(
        sql`select exists(select 1 from ${invoices} where ${invoices.sourceEstimateId}=${id}) or exists(select 1 from ${proposals} where ${proposals.convertedEstimateId}=${id}) as linked`,
      );
      if (e.acceptedAt || e.convertedInvoiceId || e.convertedProjectId || ['accepted', 'invoiced'].includes(e.status) || link?.linked)
        throw new BillingError(409, 'ESTIMATE_LINKED', 'Signed, converted or linked estimates must be retained.');
      await this.replaceLineItems(ws, 'estimate', id, [], tx);
      await tx
        .delete(documentComments)
        .where(and(eq(documentComments.workspaceId, ws), eq(documentComments.documentType, 'estimate'), eq(documentComments.documentId, id)));
      await tx.delete(estimates).where(scope);
      return true;
    });
  }
  async unvoidInvoice(ws: string, id: string, actorId: string) {
    const inv = await this.getInvoice(ws, id);
    if (!inv) return null;
    const next = restoreInvoiceState(inv);
    return this.db.transaction(async tx => {
      const block = await correctionBlock(tx, ws, 'invoice', id, inv.issueDate);
      if (block) throw new BillingError(409, 'POSTING_PROTECTED', block);
      const [row] = await tx
        .update(invoices)
        .set({ ...next, pdfCacheKey: null, updatedAt: new Date() })
        .where(this.invoiceWriteVersion(ws, inv))
        .returning();
      if (!row) throw new BillingError(409, 'INVOICE_CHANGED', 'Refresh this invoice and retry.');
      await tx.insert(activityLogs).values({
        workspaceId: ws,
        actorId,
        actorType: 'user',
        verb: 'restored void invoice',
        entityType: 'invoice',
        entityId: id,
        metadataJson: { status: next.status },
      });
      return this.mapInvoiceRow(row, inv.items, inv.customerName);
    });
  }
  async deleteVoidInvoice(workspaceId: string, invoiceId: string) {
    return this.db.transaction(async tx => {
      const scope = and(eq(invoices.id, invoiceId), eq(invoices.workspaceId, workspaceId));
      const [inv] = await tx.select().from(invoices).where(scope).for('update');
      if (!inv) return false;
      if (inv.status !== 'void' || inv.liveTax || inv.recurringScheduleId || inv.sourceEstimateId || inv.amountPaidMinor || inv.creditsAppliedMinor)
        throw new BillingError(409, 'INVOICE_PROTECTED', 'Only standalone void invoices without tax filings or settlements can be removed.');
      const [links] = await tx.execute<{ linked: boolean }>(sql`select (
 exists(select 1 from ${payments} where ${payments.invoiceId}=${invoiceId}) or
 exists(select 1 from ${creditNotes} where ${creditNotes.sourceInvoiceId}=${invoiceId}) or
 exists(select 1 from ${creditAllocations} where ${creditAllocations.invoiceId}=${invoiceId}) or
 exists(select 1 from ${estimates} where ${estimates.convertedInvoiceId}=${invoiceId}) or
 exists(select 1 from ${proposals} where ${proposals.convertedInvoiceId}=${invoiceId}) or
 exists(select 1 from ${timeEntries} where ${timeEntries.billedInvoiceId}=${invoiceId}) or
 exists(select 1 from ${expenses} where ${expenses.billedInvoiceId}=${invoiceId})
 ) as linked`);
      if (links?.linked) throw new BillingError(409, 'INVOICE_LINKED', 'This invoice has linked records. Keep it void for the audit trail.');
      await this.replaceLineItems(workspaceId, 'invoice', invoiceId, [], tx);
      await tx
        .delete(documentComments)
        .where(and(eq(documentComments.workspaceId, workspaceId), eq(documentComments.documentType, 'invoice'), eq(documentComments.documentId, invoiceId)));
      await tx.delete(invoices).where(scope);
      return true;
    });
  }
  async voidInvoice(workspaceId: string, invoiceId: string, actorId: string | null): Promise<InvoiceDto | null> {
    const existing = await this.getInvoice(workspaceId, invoiceId);
    if (!existing) return null;
    if (existing.liveTax && existing.status === 'void') return existing;
    if (existing.amountPaidMinor > 0 || existing.creditsAppliedMinor > 0) {
      throw new BillingError(400, 'INVOICE_HAS_PAYMENTS', 'Cannot void an invoice with payments or credits applied');
    }
    return this.db.transaction(async tx => {
      const [updated] = await tx
        .update(invoices)
        .set({ status: 'void', balanceDueMinor: 0, voidedAt: new Date(), pdfVersion: existing.pdfVersion + 1, pdfCacheKey: null, updatedAt: new Date() })
        .where(this.invoiceWriteVersion(workspaceId, existing))
        .returning();
      if (!updated) throw new BillingError(409, 'INVOICE_CHANGED', 'Invoice changed during this operation. Refresh it and retry.');
      if (existing.liveTax) {
        const [credit] = await tx
          .select({ id: creditNotes.id })
          .from(creditNotes)
          .where(
            and(
              eq(creditNotes.workspaceId, workspaceId),
              eq(creditNotes.sourceInvoiceId, invoiceId),
              sql`${creditNotes.liveTax} IS NOT NULL AND ${creditNotes.status} <> 'void'`,
            ),
          )
          .limit(1);
        if (credit) throw new BillingError(409, 'TAX_CREDIT_EXISTS', 'Resolve the associated tax credit first.');
      }
      await tx.insert(activityLogs).values({
        workspaceId,
        actorId,
        actorType: actorId ? 'user' : 'system',
        verb: 'voided invoice',
        entityType: 'invoice',
        entityId: invoiceId,
        metadataJson: { name: existing.invoiceNumber },
      });
      return this.mapInvoiceRow(updated, existing.items, existing.customerName);
    });
  }

  async duplicateInvoice(workspaceId: string, invoiceId: string, actorId: string | null): Promise<InvoiceDto | null> {
    const src = await this.getInvoice(workspaceId, invoiceId);
    if (!src) return null;
    if (src.liveTax) throw new BillingError(409, 'TAX_DOCUMENT_FIXED', 'Posted tax documents are immutable. Use a credit or void and reissue.');
    return this.createInvoice(workspaceId, actorId, {
      customerId: src.customerId,
      projectId: src.projectId,
      currency: src.currency,
      discountType: src.discountType,
      discountValue: src.discountValue,
      discountTiming: src.discountTiming,
      adjustmentMinor: src.adjustmentMinor,
      notes: src.notes,
      terms: src.terms,
      internalNotes: src.internalNotes,
      templateKey: src.templateKey,
      items: src.items.map(it => ({
        itemType: it.itemType,
        catalogItemId: it.catalogItemId,
        name: it.name,
        description: it.description,
        quantity: it.quantity,
        unit: it.unit,
        unitPriceMinor: it.unitPriceMinor,
        discountBps: it.discountBps,
        taxRateIds: it.taxRateIds,
        isOptional: false,
        isSelected: true,
      })),
      status: 'draft',
    });
  }

  async listPrices(workspaceId: string) {
    const rows = await this.db
      .select()
      .from(subscriptionPrices)
      .where(eq(subscriptionPrices.workspaceId, workspaceId))
      .orderBy(desc(subscriptionPrices.version), asc(subscriptionPrices.name));
    return rows.map(priceDto);
  }

  async publishPrice(workspaceId: string, actorId: string, input: PublishPrice) {
    return this.db.transaction(async tx => {
      const [latest] = await tx
        .select()
        .from(subscriptionPrices)
        .where(and(eq(subscriptionPrices.workspaceId, workspaceId), eq(subscriptionPrices.name, input.name)))
        .orderBy(desc(subscriptionPrices.version))
        .limit(1)
        .for('update');
      const price = newPrice(input, latest);
      const [created] = await tx
        .insert(subscriptionPrices)
        .values({ ...price, workspaceId, createdById: actorId })
        .onConflictDoNothing()
        .returning();
      if (!created) stalePrice();
      return price;
    });
  }

  async reviewSubscription(workspaceId: string, actorId: string, input: SubscriptionInput | SubscriptionActivation) {
    return this.db.transaction(async tx => {
      // Serialize activation against publication on the selected version, then read the latest committed version.
      const [price] = await tx
        .select()
        .from(subscriptionPrices)
        .where(and(eq(subscriptionPrices.workspaceId, workspaceId), eq(subscriptionPrices.id, input.priceId)))
        .for('update');
      if (!price) throw new BillingError(404, 'UNKNOWN_PRICE', 'Plan price not found.');
      const [latest] = await tx
        .select({ id: subscriptionPrices.id })
        .from(subscriptionPrices)
        .where(and(eq(subscriptionPrices.workspaceId, workspaceId), eq(subscriptionPrices.name, price.name)))
        .orderBy(desc(subscriptionPrices.version))
        .limit(1);
      if (latest?.id !== price.id) stalePrice();
      const [customer] = await tx
        .select({ companyName: customers.companyName })
        .from(customers)
        .where(and(eq(customers.workspaceId, workspaceId), eq(customers.id, input.customerId)))
        .for('share');
      const [contract] = input.contractId
        ? await tx
            .select()
            .from(contracts)
            .where(and(eq(contracts.workspaceId, workspaceId), eq(contracts.id, input.contractId), eq(contracts.customerId, input.customerId)))
            .for('share')
        : [];
      const preview = reviewTerms(workspaceId, actorId, input, priceDto(price), customer?.companyName, contract);
      const [existing] = await tx
        .select({ id: recurringInvoices.id })
        .from(recurringInvoices)
        .where(
          and(
            eq(recurringInvoices.workspaceId, workspaceId),
            or(
              input.contractId ? eq(recurringInvoices.sourceContractId, input.contractId) : undefined,
              and(
                eq(recurringInvoices.customerId, input.customerId),
                eq(recurringInvoices.subscriptionPriceId, input.priceId),
                eq(recurringInvoices.subscriptionStartDate, input.startDate),
              ),
            ),
          ),
        )
        .limit(1);
      if (existing) duplicateSubscription();
      if (!('previewToken' in input)) return preview;
      const { items, createdAt, ...schedule } = subscriptionSchedule(input, preview, contract?.projectId);
      const [created] = await tx
        .insert(recurringInvoices)
        .values({ ...schedule, workspaceId, itemsJson: items, createdById: actorId, createdAt: new Date(createdAt), sourceContractId: input.contractId })
        .onConflictDoNothing()
        .returning({ id: recurringInvoices.id });
      if (!created) duplicateSubscription();
      await queueSubscriptionEvent(tx, workspaceId, activationEvent(schedule));
      return { ...preview, scheduleId: created.id };
    });
  }

  async subscriptionChangesForReport(workspaceId: string) {
    const rows = await this.db
      .select({ accepted: subscriptionChanges.accepted })
      .from(subscriptionChanges)
      .where(eq(subscriptionChanges.workspaceId, workspaceId))
      .orderBy(asc(subscriptionChanges.createdAt));
    return rows.map(r => r.accepted);
  }

  async subscriptionHistory(workspaceId: string, scheduleId: string) {
    const [schedule] = await this.db
      .select({ price: recurringInvoices.subscriptionPriceId })
      .from(recurringInvoices)
      .where(and(eq(recurringInvoices.workspaceId, workspaceId), eq(recurringInvoices.id, scheduleId)));
    if (!schedule?.price) subscriptionMissing();
    const rows = await this.db
      .select()
      .from(subscriptionChanges)
      .where(and(eq(subscriptionChanges.workspaceId, workspaceId), eq(subscriptionChanges.scheduleId, scheduleId)))
      .orderBy(desc(subscriptionChanges.createdAt));
    return rows.map(r => r.accepted);
  }

  async setPortalOffers(workspaceId: string, scheduleId: string, actorId: string, input: PortalOffers) {
    await this.db.transaction(async tx => {
      const [row] = await tx
        .select()
        .from(recurringInvoices)
        .where(and(eq(recurringInvoices.workspaceId, workspaceId), eq(recurringInvoices.id, scheduleId)))
        .for('update');
      if (!row?.subscriptionPriceId) subscriptionMissing();
      const prices = await tx.select().from(subscriptionPrices).where(eq(subscriptionPrices.workspaceId, workspaceId));
      const subscriptionState = updateOffers(row, input, prices.map(priceDto));
      await writeSubscription(tx, row, { subscriptionState }, actorId);
    });
  }

  async changeSubscription(request: ChangeRequest) {
    const { workspaceId, scheduleId, input, actorId } = request;
    return this.db.transaction(async tx => {
      const [row] = await tx
        .select()
        .from(recurringInvoices)
        .where(
          and(
            eq(recurringInvoices.workspaceId, workspaceId),
            eq(recurringInvoices.id, scheduleId),
            request.portalCustomerId ? eq(recurringInvoices.customerId, request.portalCustomerId) : undefined,
          ),
        )
        .for('update');
      if (!row?.subscriptionPriceId) subscriptionMissing();
      if ('requestId' in input) {
        const [prior] = await tx
          .select()
          .from(subscriptionChanges)
          .where(
            and(
              eq(subscriptionChanges.workspaceId, workspaceId),
              eq(subscriptionChanges.scheduleId, scheduleId),
              eq(subscriptionChanges.requestId, input.requestId),
            ),
          );
        if (prior) return replayChange(request, prior.accepted);
      }
      checkPortalOffer(request, row);
      const [current] = await tx
        .select()
        .from(subscriptionPrices)
        .where(
          and(eq(subscriptionPrices.workspaceId, workspaceId), eq(subscriptionPrices.id, row.subscriptionState?.currentPriceId ?? row.subscriptionPriceId)),
        );
      if (!current) subscriptionMissing();
      const [target] = input.targetPriceId
        ? await tx
            .select()
            .from(subscriptionPrices)
            .where(and(eq(subscriptionPrices.workspaceId, workspaceId), eq(subscriptionPrices.id, input.targetPriceId)))
            .for('share')
        : [];
      if (target) {
        const [latest] = await tx
          .select({ id: subscriptionPrices.id })
          .from(subscriptionPrices)
          .where(and(eq(subscriptionPrices.workspaceId, workspaceId), eq(subscriptionPrices.name, target.name)))
          .orderBy(desc(subscriptionPrices.version))
          .limit(1);
        if (latest?.id !== target.id) stalePrice();
      }
      const [source] = row.lastGeneratedInvoiceId
        ? await tx
            .select()
            .from(invoices)
            .where(and(eq(invoices.workspaceId, workspaceId), eq(invoices.id, row.lastGeneratedInvoiceId)))
            .for('share')
        : [];
      const { preview, patch } = calculateChange(request, row, priceDto(current), target ? priceDto(target) : null, source ?? null);
      if (!('requestId' in input)) return preview;
      const store = new DrizzleBillingStore(tx, this.crmStore, this.pmStore);
      const accepted = await acceptChange(store, request, row, preview, source ?? null);
      const updated = await writeSubscription(tx, row, patch, request.portalCustomerId ? undefined : actorId);
      const event = statusEvent(row.status, updated, accepted.effectiveDate);
      if (event && (event.data.reason !== 'resume' || !(await renewalSuspended(tx, updated, accepted.effectiveDate))))
        await queueSubscriptionEvent(tx, workspaceId, event);
      await tx.insert(subscriptionChanges).values({ workspaceId, scheduleId, requestId: input.requestId, accepted });
      return accepted;
    });
  }

  async renewalAccounts(workspaceId: string, customerId: string) {
    const rows = await this.db
      .select({ schedule: recurringInvoices, price: subscriptionPrices })
      .from(recurringInvoices)
      .innerJoin(
        subscriptionPrices,
        and(
          eq(subscriptionPrices.workspaceId, recurringInvoices.workspaceId),
          eq(subscriptionPrices.id, sql`coalesce((${recurringInvoices.subscriptionState}->>'currentPriceId')::uuid,${recurringInvoices.subscriptionPriceId})`),
        ),
      )
      .where(and(eq(recurringInvoices.workspaceId, workspaceId), eq(recurringInvoices.customerId, customerId)));
    return rows.map(({ schedule, price }) => ({
      scheduleId: schedule.id,
      price: priceDto(price),
      active: schedule.status === 'active' && !schedule.subscriptionState?.pending,
      consent: schedule.renewalConsent,
    }));
  }
  async saveRenewalConsent(workspaceId: string, customerId: string, scheduleId: string, expected: RenewalConsent | null, next: RenewalConsent) {
    const [row] = await this.db
      .update(recurringInvoices)
      .set({ renewalConsent: next, updatedAt: new Date() })
      .where(
        and(
          eq(recurringInvoices.workspaceId, workspaceId),
          eq(recurringInvoices.customerId, customerId),
          eq(recurringInvoices.id, scheduleId),
          expected ? eq(recurringInvoices.renewalConsent, expected) : isNull(recurringInvoices.renewalConsent),
        ),
      )
      .returning({ id: recurringInvoices.id });
    return !!row;
  }
  async listRecurringInvoices(workspaceId: string, customerId?: string): Promise<RecurringInvoiceDto[]> {
    const [rows, nameMap, holds] = await Promise.all([
      this.db
        .select()
        .from(recurringInvoices)
        .where(and(eq(recurringInvoices.workspaceId, workspaceId), customerId ? eq(recurringInvoices.customerId, customerId) : undefined))
        .orderBy(desc(recurringInvoices.createdAt)),
      customerId ? new Map<string, string>() : this.getCustomerNameMap(workspaceId),
      renewalHolds(this.db, workspaceId, todayIso(), undefined, customerId),
    ]);
    return rows.map(r => ({
      id: r.id,
      recovery: r.subscriptionPriceId && r.status === 'active' ? holds.get(r.id) : undefined,
      subscriptionPriceId: r.subscriptionPriceId,
      subscriptionState: r.subscriptionState,
      subscriptionStartDate: r.subscriptionStartDate,
      firstBillDate: r.firstBillDate,
      customerId: r.customerId,
      customerName: nameMap.get(r.customerId),
      projectId: r.projectId,
      postingAccountId: r.postingAccountId,
      title: r.title,
      frequency: r.frequency as RecurringFrequency,
      intervalCount: r.intervalCount,
      nextRunDate: r.nextRunDate,
      endDate: r.endDate,
      maxOccurrences: r.maxOccurrences,
      occurrencesGenerated: r.occurrencesGenerated,
      autoSend: r.autoSend,
      dueDays: r.dueDays,
      status: r.status as RecurringStatus,
      currency: r.currency,
      templateKey: r.templateKey as PdfTemplateKey,
      discountType: r.discountType as DiscountType,
      discountValue: r.discountValue,
      discountTiming: r.discountTiming as DiscountTiming,
      adjustmentMinor: r.adjustmentMinor,
      notes: r.notes,
      terms: r.terms,
      items: r.itemsJson,
      lastGeneratedInvoiceId: r.lastGeneratedInvoiceId,
      lastRunAt: r.lastRunAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  async createRecurringInvoice(workspaceId: string, actorId: string, input: CreateRecurringInvoiceInput): Promise<RecurringInvoiceDto> {
    const customer = await this.crmStore.getCustomerById(workspaceId, input.customerId);
    if (!customer) throw new BillingError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');
    const branding = await this.getBillingBranding(workspaceId);
    const [r] = await this.db
      .insert(recurringInvoices)
      .values({
        workspaceId,
        customerId: customer.id,
        projectId: input.projectId ?? null,
        postingAccountId: input.postingAccountId ?? null,
        title: input.title,
        frequency: input.frequency,
        intervalCount: input.intervalCount ?? 1,
        nextRunDate: input.nextRunDate,
        endDate: input.endDate ?? null,
        maxOccurrences: input.maxOccurrences ?? null,
        autoSend: Boolean(input.autoSend),
        dueDays: input.dueDays ?? 14,
        status: 'active',
        currency: (input.currency || customer.currency || 'NGN').toUpperCase(),
        templateKey: input.templateKey ?? branding.defaultTemplate,
        discountType: input.discountType ?? 'none',
        discountValue: input.discountValue ?? 0,
        discountTiming: input.discountTiming ?? 'before_tax',
        adjustmentMinor: input.adjustmentMinor ?? 0,
        notes: input.notes ?? '',
        terms: input.terms ?? branding.defaultInvoiceTerms,
        itemsJson: input.items,
        createdById: actorId,
      })
      .returning();
    if (!r) throw new BillingError(500, 'RECURRING_CREATE_FAILED', 'Failed to create recurring invoice');
    return {
      id: r.id,
      customerId: r.customerId,
      customerName: customer.companyName,
      projectId: r.projectId,
      postingAccountId: r.postingAccountId,
      title: r.title,
      frequency: r.frequency as RecurringFrequency,
      intervalCount: r.intervalCount,
      nextRunDate: r.nextRunDate,
      endDate: r.endDate,
      maxOccurrences: r.maxOccurrences,
      occurrencesGenerated: r.occurrencesGenerated,
      autoSend: r.autoSend,
      dueDays: r.dueDays,
      status: r.status as RecurringStatus,
      currency: r.currency,
      templateKey: r.templateKey as PdfTemplateKey,
      discountType: r.discountType as DiscountType,
      discountValue: r.discountValue,
      discountTiming: r.discountTiming as DiscountTiming,
      adjustmentMinor: r.adjustmentMinor,
      notes: r.notes,
      terms: r.terms,
      items: r.itemsJson,
      lastGeneratedInvoiceId: r.lastGeneratedInvoiceId,
      lastRunAt: r.lastRunAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
    };
  }

  async updateRecurringInvoice(
    workspaceId: string,
    scheduleId: string,
    patch: Partial<CreateRecurringInvoiceInput> & { status?: RecurringStatus },
    includeAutoSend = true,
    actorId?: string,
  ): Promise<RecurringInvoiceDto | null> {
    if (!includeAutoSend && patch.autoSend) throw new BillingError(403, 'FORBIDDEN', 'Automatic delivery requires the invoice send permission.');
    const [r] = await this.db
      .update(recurringInvoices)
      .set({
        editedById: actorId,
        ...(patch.customerId !== undefined ? { customerId: patch.customerId } : {}),
        ...(patch.projectId !== undefined ? { projectId: patch.projectId } : {}),
        postingAccountId: patch.postingAccountId,
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.frequency !== undefined ? { frequency: patch.frequency } : {}),
        ...(patch.intervalCount !== undefined ? { intervalCount: patch.intervalCount } : {}),
        ...(patch.nextRunDate !== undefined ? { nextRunDate: patch.nextRunDate } : {}),
        ...(patch.endDate !== undefined ? { endDate: patch.endDate } : {}),
        ...(patch.maxOccurrences !== undefined ? { maxOccurrences: patch.maxOccurrences } : {}),
        ...(patch.autoSend !== undefined ? { autoSend: patch.autoSend } : {}),
        ...(patch.dueDays !== undefined ? { dueDays: patch.dueDays } : {}),
        ...(patch.currency !== undefined ? { currency: patch.currency.toUpperCase() } : {}),
        ...(patch.templateKey !== undefined ? { templateKey: patch.templateKey } : {}),
        ...(patch.discountType !== undefined ? { discountType: patch.discountType } : {}),
        ...(patch.discountValue !== undefined ? { discountValue: patch.discountValue } : {}),
        ...(patch.discountTiming !== undefined ? { discountTiming: patch.discountTiming } : {}),
        ...(patch.adjustmentMinor !== undefined ? { adjustmentMinor: patch.adjustmentMinor } : {}),
        ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
        ...(patch.terms !== undefined ? { terms: patch.terms } : {}),
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.items !== undefined ? { itemsJson: patch.items } : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(recurringInvoices.id, scheduleId),
          isNull(recurringInvoices.subscriptionPriceId),
          eq(recurringInvoices.workspaceId, workspaceId),
          includeAutoSend ? undefined : eq(recurringInvoices.autoSend, false),
        ),
      )
      .returning();
    if (!r) return null;
    const cust = await this.crmStore.getCustomerById(workspaceId, r.customerId);
    return {
      id: r.id,
      customerId: r.customerId,
      customerName: cust?.companyName,
      projectId: r.projectId,
      postingAccountId: r.postingAccountId,
      title: r.title,
      frequency: r.frequency as RecurringFrequency,
      intervalCount: r.intervalCount,
      nextRunDate: r.nextRunDate,
      endDate: r.endDate,
      maxOccurrences: r.maxOccurrences,
      occurrencesGenerated: r.occurrencesGenerated,
      autoSend: r.autoSend,
      dueDays: r.dueDays,
      status: r.status as RecurringStatus,
      currency: r.currency,
      templateKey: r.templateKey as PdfTemplateKey,
      discountType: r.discountType as DiscountType,
      discountValue: r.discountValue,
      discountTiming: r.discountTiming as DiscountTiming,
      adjustmentMinor: r.adjustmentMinor,
      notes: r.notes,
      terms: r.terms,
      items: r.itemsJson,
      lastGeneratedInvoiceId: r.lastGeneratedInvoiceId,
      lastRunAt: r.lastRunAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
    };
  }

  async deleteRecurringInvoice(workspaceId: string, scheduleId: string): Promise<boolean> {
    const del = await this.db
      .delete(recurringInvoices)
      .where(and(eq(recurringInvoices.id, scheduleId), eq(recurringInvoices.workspaceId, workspaceId), isNull(recurringInvoices.subscriptionPriceId)))
      .returning({ id: recurringInvoices.id });
    return del.length > 0;
  }

  async listInvoicesByRecurringSchedule(
    workspaceId: string,
    scheduleId: string,
  ): Promise<{ schedule: RecurringInvoiceDto; invoices: InvoiceDto[]; totalBilledMinor: number; totalCollectedMinor: number } | null> {
    const schedules = await this.listRecurringInvoices(workspaceId);
    const schedule = schedules.find(s => s.id === scheduleId);
    if (!schedule) return null;
    const allInvoices = await this.listInvoices(workspaceId);
    const generated = allInvoices.filter(inv => inv.recurringScheduleId === scheduleId);
    const totalBilledMinor = generated.filter(i => i.status !== 'void').reduce((s, i) => s + i.totalMinor, 0);
    const totalCollectedMinor = generated.reduce((s, i) => s + i.amountPaidMinor + i.creditsAppliedMinor, 0);
    return { schedule, invoices: generated, totalBilledMinor, totalCollectedMinor };
  }

  async listUnbilledItemsForCustomer(workspaceId: string, customerId: string, projectId?: string): Promise<UnbilledItemsPayload> {
    const [boot, allEntries, custExpenses] = await Promise.all([
      this.pmStore.getBootstrap(workspaceId, ''),
      this.crmStore.listTimeEntries(workspaceId, projectId || undefined),
      this.crmStore.listExpenses(workspaceId, { customerId, projectId: projectId || undefined }),
    ]);
    const customerProjects = boot.projects.filter(p => p.customerId === customerId && (!projectId || p.id === projectId));
    const projectMap = new Map(customerProjects.map(p => [p.id, p]));

    const unbilledTime = allEntries
      .filter(te => te.isBillable && !te.billedInvoiceId && te.endedAt && projectMap.has(te.projectId))
      .map(te => {
        const proj = projectMap.get(te.projectId)!;
        const rate = te.hourlyRateMinor ?? proj.hourlyRateMinor ?? 0;
        const hours = Number((te.durationMinutes / 60).toFixed(2)) || 0.02;
        return {
          id: te.id,
          projectId: te.projectId,
          projectName: proj.name,
          taskId: te.taskId,
          description: te.description || 'Billable Time Entry',
          startedAt: te.startedAt,
          durationMinutes: te.durationMinutes,
          hours,
          hourlyRateMinor: rate,
          amountMinor: Math.round(hours * rate),
          currency: te.currency || boot.workspace.defaultCurrency,
        };
      });

    const unbilledExp = custExpenses
      .filter(exp => exp.isBillable && !exp.billedInvoiceId && (exp.status === 'approved' || exp.status === 'reimbursed'))
      .map(exp => ({
        id: exp.id,
        projectId: exp.projectId,
        projectName: exp.projectId ? (boot.projects.find(p => p.id === exp.projectId)?.name ?? null) : null,
        title: exp.title,
        notes: exp.notes,
        expenseDate: exp.expenseDate,
        amountMinor: exp.amountMinor,
        billableAmountMinor: billableExpensePrice(exp.amountMinor, exp.markupBps),
        markupPct: Math.round((exp.markupBps ?? 0) / 100),
        currency: exp.currency || boot.workspace.defaultCurrency,
      }));

    return { timeEntries: unbilledTime, expenses: unbilledExp };
  }

  async runDueRecurringInvoices(workspaceId?: string, asOfDate?: string, includeAutoSend = true): Promise<{ generated: InvoiceDto[] }> {
    const today = asOfDate || todayIso();
    await reconcileSubscriptionHolds(this.db, today, workspaceId);
    const conds = [eq(recurringInvoices.status, 'active'), lte(recurringInvoices.nextRunDate, today)];
    if (workspaceId) conds.push(eq(recurringInvoices.workspaceId, workspaceId));
    if (!includeAutoSend) conds.push(eq(recurringInvoices.autoSend, false));

    const dueRows = await this.db
      .select()
      .from(recurringInvoices)
      .where(and(...conds));
    const generated: InvoiceDto[] = [];

    // The worker uses the same row lock so a manual scan cannot duplicate a scheduled occurrence.
    for (const candidate of dueRows) {
      const invoice = await this.db.transaction(async tx => {
        const [locked] = await tx
          .select()
          .from(recurringInvoices)
          .where(
            and(
              eq(recurringInvoices.id, candidate.id),
              eq(recurringInvoices.workspaceId, candidate.workspaceId),
              eq(recurringInvoices.status, 'active'),
              eq(recurringInvoices.nextRunDate, candidate.nextRunDate),
              includeAutoSend ? undefined : eq(recurringInvoices.autoSend, false),
            ),
          )
          .for('update', { skipLocked: true });
        if (
          !locked ||
          (locked.endDate && locked.nextRunDate > locked.endDate) ||
          (locked.maxOccurrences !== null && locked.occurrencesGenerated >= locked.maxOccurrences)
        )
          return null;
        const rec = await applyDueSubscription(tx, locked);
        if (rec.status !== 'active' || (await renewalSuspended(tx, rec, today))) return null;
        const store = new DrizzleBillingStore(tx, this.crmStore, this.pmStore);
        const issueDate = rec.nextRunDate;
        const dueDate = addDaysIso(issueDate, rec.dueDays);
        const freq = rec.frequency as RecurringFrequency;
        const expandedItems = (rec.itemsJson ?? []).map(item => ({
          ...item,
          name: expandRecurringPlaceholders(item.name, issueDate, freq, rec.intervalCount),
          description: expandRecurringPlaceholders(item.description ?? '', issueDate, freq, rec.intervalCount),
        }));
        const inv = await store
          .createInvoice(
            rec.workspaceId,
            null,
            {
              customerId: rec.customerId,
              projectId: rec.projectId,
              issueDate,
              dueDate,
              currency: rec.currency,
              discountType: rec.discountType as DiscountType,
              discountValue: rec.discountValue,
              discountTiming: rec.discountTiming as DiscountTiming,
              adjustmentMinor: rec.adjustmentMinor,
              notes: expandRecurringPlaceholders(rec.notes || '', issueDate, freq, rec.intervalCount),
              terms: expandRecurringPlaceholders(rec.terms || '', issueDate, freq, rec.intervalCount),
              templateKey: rec.templateKey as PdfTemplateKey,
              items: expandedItems,
              status: rec.autoSend ? 'sent' : 'draft',
              postingAccountId: rec.postingAccountId,
              recurringScheduleId: rec.id,
            },
            rec,
          )
          .catch(err => {
            if (err instanceof PendingOccurrence) return null;
            throw err;
          });
        if (!inv) return null;

        await queueSubscriptionEvent(tx, rec.workspaceId, renewalEvent(rec, inv.id));
        const nextCount = rec.occurrencesGenerated + 1;
        const nextDate = rec.firstBillDate
          ? subscriptionDate(rec, nextCount)
          : advanceRecurringDate(rec.nextRunDate, rec.frequency as RecurringFrequency, rec.intervalCount);
        const completed = (rec.maxOccurrences !== null && nextCount >= rec.maxOccurrences) || (rec.endDate !== null && nextDate > rec.endDate);

        await tx
          .update(recurringInvoices)
          .set({
            occurrencesGenerated: nextCount,
            lastGeneratedInvoiceId: inv.id,
            lastRunAt: new Date(),
            nextRunDate: nextDate,
            status: completed ? 'completed' : 'active',
            updatedAt: new Date(),
          })
          .where(eq(recurringInvoices.id, rec.id));

        return inv;
      });
      if (invoice) generated.push(invoice);
    }

    return { generated };
  }

  async checkOverdueInvoices(workspaceId?: string, asOfDate?: string): Promise<{ flagged: InvoiceDto[]; reminders: BillingReminderDto[] }> {
    const today = asOfDate || todayIso();
    await reconcileSubscriptionHolds(this.db, today, workspaceId);
    const conds = [inArray(invoices.status, ['sent', 'viewed', 'partially_paid', 'overdue']), lt(invoices.dueDate, today)];
    if (workspaceId) conds.push(eq(invoices.workspaceId, workspaceId));

    const rows = await this.db
      .select()
      .from(invoices)
      .where(and(...conds));
    const flagged: InvoiceDto[] = [];
    const createdReminders: BillingReminderDto[] = [];

    const policyCache = new Map<string, ReturnType<typeof normalizeNotificationPolicy>>();
    const getPolicy = async (wsId: string) => {
      let pol = policyCache.get(wsId);
      if (!pol) {
        const [ws] = await this.db.select({ settingsJson: workspaces.settingsJson }).from(workspaces).where(eq(workspaces.id, wsId)).limit(1);
        const raw = (ws?.settingsJson as Record<string, unknown> | undefined)?.notificationPolicy as Record<string, unknown> | undefined;
        pol = normalizeNotificationPolicy(raw ?? null);
        policyCache.set(wsId, pol);
      }
      return pol;
    };

    for (const row of rows) {
      if (row.balanceDueMinor <= 0) continue;
      const daysOverdue = Math.max(1, daysBetweenIso(row.dueDate, today));
      if (row.status !== 'overdue') {
        const [changed] = await this.db
          .update(invoices)
          .set({ status: 'overdue', pdfVersion: row.pdfVersion + 1, pdfCacheKey: null, updatedAt: new Date() })
          .where(
            and(eq(invoices.id, row.id), eq(invoices.workspaceId, row.workspaceId), eq(invoices.status, row.status), eq(invoices.pdfVersion, row.pdfVersion)),
          )
          .returning({ id: invoices.id });
        if (!changed) continue;
        const dto = await this.getInvoice(row.workspaceId, row.id);
        if (dto) flagged.push(dto);
      }

      const policy = await getPolicy(row.workspaceId);
      const subscription = await isSubscription(this.db, row.workspaceId, row.recurringScheduleId);
      if (subscription) {
        if (!renewalReminderDue(daysOverdue, row.reminderCount, row.lastReminderSentAt, today, policy)) continue;
      } else {
        if (!policy.overdueInvoiceRemindersEnabled) continue;
        if (policy.maxRemindersPerInvoice > 0 && row.reminderCount >= policy.maxRemindersPerInvoice) continue;
        if (row.lastReminderSentAt) {
          const daysSinceLast = Math.floor((Date.parse(`${today}T00:00:00Z`) - row.lastReminderSentAt.getTime()) / 86_400_000);
          if (daysSinceLast < policy.minDaysBetweenInvoiceReminders) continue;
        }
      }
      const [claimed] = await this.db
        .update(invoices)
        .set({ reminderCount: row.reminderCount + 1, lastReminderSentAt: subscription ? new Date(today + 'T09:00:00Z') : new Date() })
        .where(
          and(
            eq(invoices.workspaceId, row.workspaceId),
            eq(invoices.id, row.id),
            eq(invoices.status, 'overdue'),
            eq(invoices.reminderCount, row.reminderCount),
            eq(invoices.balanceDueMinor, row.balanceDueMinor),
          ),
        )
        .returning({ id: invoices.id });
      if (!claimed) continue;
      const [rem] = await this.db
        .insert(billingReminders)
        .values({
          workspaceId: row.workspaceId,
          invoiceId: row.id,
          reminderType: 'overdue',
          daysOffset: daysOverdue,
          status: 'queued',
          message: `Invoice ${row.invoiceNumber} is ${daysOverdue} day(s) overdue.`,
          scheduledAt: new Date(`${today}T09:00:00.000Z`),
        })
        .returning();

      if (rem) {
        createdReminders.push({
          id: rem.id,
          invoiceId: rem.invoiceId,
          invoiceNumber: row.invoiceNumber,
          reminderType: 'overdue',
          daysOffset: rem.daysOffset,
          status: rem.status as BillingReminderDto['status'],
          message: rem.message,
          scheduledAt: rem.scheduledAt.toISOString(),
          sentAt: rem.sentAt?.toISOString() ?? null,
        });
      }
    }

    return { flagged, reminders: createdReminders };
  }

  async listReminders(workspaceId: string, invoiceId?: string): Promise<BillingReminderDto[]> {
    const conds = [eq(billingReminders.workspaceId, workspaceId)];
    if (invoiceId) conds.push(eq(billingReminders.invoiceId, invoiceId));
    const rows = await this.db
      .select()
      .from(billingReminders)
      .where(and(...conds))
      .orderBy(desc(billingReminders.createdAt));
    return rows.map(r => ({
      id: r.id,
      invoiceId: r.invoiceId,
      reminderType: r.reminderType as 'upcoming' | 'overdue',
      daysOffset: r.daysOffset,
      status: r.status as BillingReminderDto['status'],
      message: r.message,
      scheduledAt: r.scheduledAt.toISOString(),
      sentAt: r.sentAt?.toISOString() ?? null,
    }));
  }

  // --- 3.4 Estimates ---

  private mapEstimateRow(r: typeof estimates.$inferSelect, items: DocumentLineItemDto[], customerName?: string): EstimateDto {
    const depositType = (r.depositType as EstimateDepositType) || 'none';
    const depositValue = Number(r.depositValue ?? 0);
    return {
      id: r.id,
      customerId: r.customerId,
      customerName,
      projectId: r.projectId,
      estimateNumber: r.estimateNumber,
      publicToken: r.publicToken,
      status: r.status as EstimateStatus,
      issueDate: r.issueDate,
      expiryDate: r.expiryDate,
      currency: r.currency,
      exchangeRateMicros: r.exchangeRateMicros,
      subtotalMinor: r.subtotalMinor,
      discountType: r.discountType as DiscountType,
      discountValue: r.discountValue,
      discountTiming: r.discountTiming as DiscountTiming,
      discountMinor: r.discountMinor,
      taxTotalMinor: r.taxTotalMinor,
      adjustmentMinor: r.adjustmentMinor,
      totalMinor: r.totalMinor,
      depositType,
      depositValue,
      depositMinor: computeEstimateDepositMinor(r.totalMinor, depositType, depositValue),
      taxBreakdown: r.taxBreakdownJson,
      notes: r.notes,
      terms: r.terms,
      internalNotes: r.internalNotes,
      templateKey: r.templateKey as PdfTemplateKey,
      autoConvertToInvoice: r.autoConvertToInvoice,
      autoCreateProject: r.autoCreateProject,
      acceptedAt: r.acceptedAt?.toISOString() ?? null,
      acceptedByName: r.acceptedByName,
      acceptedByEmail: r.acceptedByEmail,
      acceptedSignature: r.acceptedSignature,
      acceptedIp: r.acceptedIp,
      declinedAt: r.declinedAt?.toISOString() ?? null,
      declineReason: r.declineReason,
      convertedInvoiceId: r.convertedInvoiceId,
      convertedProjectId: r.convertedProjectId,
      sentAt: r.sentAt?.toISOString() ?? null,
      viewedAt: r.viewedAt?.toISOString() ?? null,
      viewCount: r.viewCount,
      pdfVersion: r.pdfVersion,
      items,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  async listEstimates(workspaceId: string, filters?: { customerId?: string; status?: string }): Promise<EstimateDto[]> {
    const conds = [eq(estimates.workspaceId, workspaceId)];
    if (filters?.customerId) conds.push(eq(estimates.customerId, filters.customerId));
    if (filters?.status) conds.push(eq(estimates.status, filters.status));
    const rows = await this.db
      .select()
      .from(estimates)
      .where(and(...conds))
      .orderBy(desc(estimates.createdAt));
    const [itemsMap, nameMap] = await Promise.all([
      this.loadLineItems(
        workspaceId,
        'estimate',
        rows.map(r => r.id),
      ),
      this.getCustomerNameMap(workspaceId),
    ]);
    return rows.map(r => this.mapEstimateRow(r, itemsMap.get(r.id) ?? [], nameMap.get(r.customerId)));
  }

  async getEstimate(workspaceId: string, estimateId: string): Promise<EstimateDto | null> {
    const [r] = await this.db
      .select()
      .from(estimates)
      .where(and(eq(estimates.id, estimateId), eq(estimates.workspaceId, workspaceId)))
      .limit(1);
    if (!r) return null;
    const [itemsMap, cust] = await Promise.all([this.loadLineItems(workspaceId, 'estimate', [r.id]), this.crmStore.getCustomerById(workspaceId, r.customerId)]);
    return this.mapEstimateRow(r, itemsMap.get(r.id) ?? [], cust?.companyName);
  }

  async createEstimate(workspaceId: string, actorId: string | null, input: CreateEstimateInput): Promise<EstimateDto> {
    const customer = await this.crmStore.getCustomerById(workspaceId, input.customerId);
    if (!customer) throw new BillingError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');
    const [branding, taxes, ws] = await Promise.all([this.getBillingBranding(workspaceId), this.listTaxRates(workspaceId), this.getWorkspaceRow(workspaceId)]);
    const currency = (input.currency || customer.currency || ws?.defaultCurrency || 'NGN').toUpperCase();
    const exchangeRateMicros = await this.getExchangeRate(workspaceId, currency, input.exchangeRateMicros);
    const issueDate = input.issueDate || todayIso();
    const expiryDate = input.expiryDate || addDaysIso(issueDate, 30);

    const { lineDtos, totals } = resolveLineItemsAndTotals({
      items: input.items,
      taxRates: taxes,
      discountType: input.discountType,
      discountValue: input.discountValue,
      discountTiming: input.discountTiming,
      adjustmentMinor: input.adjustmentMinor,
      idGenerator: () => randomUUID(),
    });
    await authorizeDocument(this.finance, workspaceId, actorId, {
      type: 'estimate',
      customerId: customer.id,
      currency: currency,
      input: input,
      totals,
      lines: lineDtos,
      description: lineDtos.map(l => l.name).join(', '),
      resolved: { issueDate, exchangeRateMicros, expiryDate },
    });

    const estimateNumber =
      input.documentNumberOverride?.trim() ||
      (await this.allocateDocumentNumber(workspaceId, 'estimate', {
        clientCode: customer.code || customer.companyName.slice(0, 4),
        date: new Date(`${issueDate}T00:00:00Z`),
      }));

    const status = input.status === 'sent' ? 'sent' : 'draft';
    const [row] = await this.db
      .insert(estimates)
      .values({
        workspaceId,
        customerId: customer.id,
        projectId: input.projectId ?? null,
        estimateNumber,
        publicToken: generateOpaqueToken(24),
        status,
        issueDate,
        expiryDate,
        currency,
        exchangeRateMicros,
        subtotalMinor: totals.subtotalMinor,
        discountType: input.discountType ?? 'none',
        discountValue: input.discountValue ?? 0,
        discountTiming: input.discountTiming ?? 'before_tax',
        discountMinor: totals.discountMinor,
        taxTotalMinor: totals.taxTotalMinor,
        adjustmentMinor: totals.adjustmentMinor,
        totalMinor: totals.totalMinor,
        depositType: input.depositType ?? 'none',
        depositValue: input.depositValue ?? 0,
        taxBreakdownJson: totals.taxBreakdown,
        notes: input.notes ?? '',
        terms: input.terms ?? branding.defaultEstimateTerms,
        internalNotes: input.internalNotes ?? '',
        templateKey: input.templateKey ?? branding.defaultTemplate,
        autoConvertToInvoice: Boolean(input.autoConvertToInvoice),
        autoCreateProject: Boolean(input.autoCreateProject),
        sentAt: status === 'sent' ? new Date() : null,
        legacyPerfexId: input.legacyPerfexId ?? null,
        createdById: actorId,
      })
      .returning();

    if (!row) throw new BillingError(500, 'ESTIMATE_CREATE_FAILED', 'Failed to create estimate');
    await this.replaceLineItems(workspaceId, 'estimate', row.id, lineDtos);
    return this.mapEstimateRow(row, lineDtos, customer.companyName);
  }

  async updateEstimate(workspaceId: string, estimateId: string, patch: Partial<CreateEstimateInput>, actorId?: string): Promise<EstimateDto | null> {
    const existing = await this.getEstimate(workspaceId, estimateId);
    if (!existing) return null;
    if (existing.acceptedAt || existing.convertedInvoiceId || existing.convertedProjectId)
      throw new BillingError(409, 'SIGNED_ESTIMATE', 'Duplicate this signed or converted estimate to make changes.');
    if (existing.status === 'invoiced') throw new BillingError(400, 'ESTIMATE_INVOICED', 'Converted estimates cannot be edited');

    const taxes = await this.listTaxRates(workspaceId);
    const itemsInput: DocumentLineItemInput[] = patch.items
      ? patch.items
      : existing.items.map(it => ({
          itemType: it.itemType,
          catalogItemId: it.catalogItemId,
          name: it.name,
          description: it.description,
          quantity: it.quantity,
          unit: it.unit,
          unitPriceMinor: it.unitPriceMinor,
          discountBps: it.discountBps,
          taxRateIds: it.taxRateIds,
          isOptional: it.isOptional,
          isSelected: it.isSelected,
        }));

    const { lineDtos, totals } = resolveLineItemsAndTotals({
      items: itemsInput,
      taxRates: taxes,
      discountType: patch.discountType ?? existing.discountType,
      discountValue: patch.discountValue ?? existing.discountValue,
      discountTiming: patch.discountTiming ?? existing.discountTiming,
      adjustmentMinor: patch.adjustmentMinor ?? existing.adjustmentMinor,
      idGenerator: () => randomUUID(),
    });
    await authorizeDocument(this.finance, workspaceId, actorId ?? null, {
      type: 'estimate',
      customerId: existing.customerId,
      currency: patch.currency?.toUpperCase() ?? existing.currency,
      input: patch,
      totals,
      lines: lineDtos,
      description: lineDtos.map(l => l.name).join(', '),
      resolved: undefined,
      prior: existing,
    });

    return this.db.transaction(async tx => {
      const [updated] = await tx
        .update(estimates)
        .set({
          projectId: patch.projectId !== undefined ? patch.projectId : existing.projectId,
          issueDate: patch.issueDate ?? existing.issueDate,
          expiryDate: patch.expiryDate ?? existing.expiryDate,
          currency: patch.currency ? patch.currency.toUpperCase() : existing.currency,
          discountType: patch.discountType ?? existing.discountType,
          discountValue: patch.discountValue ?? existing.discountValue,
          discountTiming: patch.discountTiming ?? existing.discountTiming,
          subtotalMinor: totals.subtotalMinor,
          discountMinor: totals.discountMinor,
          taxTotalMinor: totals.taxTotalMinor,
          adjustmentMinor: totals.adjustmentMinor,
          totalMinor: totals.totalMinor,
          depositType: patch.depositType ?? existing.depositType,
          depositValue: patch.depositValue ?? existing.depositValue,
          taxBreakdownJson: totals.taxBreakdown,
          notes: patch.notes ?? existing.notes,
          terms: patch.terms ?? existing.terms,
          internalNotes: patch.internalNotes ?? existing.internalNotes,
          templateKey: patch.templateKey ?? existing.templateKey,
          autoConvertToInvoice: patch.autoConvertToInvoice ?? existing.autoConvertToInvoice,
          autoCreateProject: patch.autoCreateProject ?? existing.autoCreateProject,
          pdfVersion: existing.pdfVersion + 1,
          pdfCacheKey: null,
          updatedAt: new Date(),
        })
        .where(and(eq(estimates.id, estimateId), eq(estimates.workspaceId, workspaceId), eq(estimates.pdfVersion, existing.pdfVersion)))
        .returning();

      if (!updated) throw new BillingError(409, 'ESTIMATE_CHANGED', 'Estimate changed. Refresh and retry.');
      await this.replaceLineItems(workspaceId, 'estimate', estimateId, lineDtos, tx);
      return this.mapEstimateRow(updated, lineDtos, existing.customerName);
    });
  }

  async sendEstimate(workspaceId: string, estimateId: string, _actorId: string | null): Promise<EstimateDto | null> {
    const existing = await this.getEstimate(workspaceId, estimateId);
    if (!existing) return null;
    const [updated] = await this.db
      .update(estimates)
      .set({
        status: existing.status === 'draft' ? 'sent' : existing.status,
        sentAt: existing.sentAt ? new Date(existing.sentAt) : new Date(),
        pdfVersion: existing.pdfVersion + 1,
        pdfCacheKey: null,
        updatedAt: new Date(),
      })
      .where(and(eq(estimates.id, estimateId), eq(estimates.workspaceId, workspaceId)))
      .returning();
    if (!updated) return null;
    return this.mapEstimateRow(updated, existing.items, existing.customerName);
  }

  async expireEstimate(workspaceId: string, estimateId: string): Promise<EstimateDto | null> {
    const existing = await this.getEstimate(workspaceId, estimateId);
    if (!existing) return null;
    if (['accepted', 'invoiced', 'declined'].includes(existing.status)) {
      throw new BillingError(400, 'ESTIMATE_FINALIZED', `Cannot mark an estimate as expired when it is ${existing.status}`);
    }
    const [updated] = await this.db
      .update(estimates)
      .set({ status: 'expired', pdfVersion: existing.pdfVersion + 1, pdfCacheKey: null, updatedAt: new Date() })
      .where(and(eq(estimates.id, estimateId), eq(estimates.workspaceId, workspaceId)))
      .returning();
    return updated ? this.mapEstimateRow(updated, existing.items, existing.customerName) : null;
  }

  async duplicateEstimate(workspaceId: string, estimateId: string, actorId: string | null): Promise<EstimateDto | null> {
    const src = await this.getEstimate(workspaceId, estimateId);
    if (!src) return null;
    return this.createEstimate(workspaceId, actorId, {
      customerId: src.customerId,
      projectId: src.projectId,
      currency: src.currency,
      discountType: src.discountType,
      discountValue: src.discountValue,
      discountTiming: src.discountTiming,
      adjustmentMinor: src.adjustmentMinor,
      depositType: src.depositType,
      depositValue: src.depositValue,
      notes: src.notes,
      terms: src.terms,
      internalNotes: src.internalNotes,
      templateKey: src.templateKey,
      autoConvertToInvoice: src.autoConvertToInvoice,
      autoCreateProject: src.autoCreateProject,
      items: src.items.map(it => ({
        itemType: it.itemType,
        catalogItemId: it.catalogItemId,
        name: it.name,
        description: it.description,
        quantity: it.quantity,
        unit: it.unit,
        unitPriceMinor: it.unitPriceMinor,
        discountBps: it.discountBps,
        taxRateIds: it.taxRateIds,
        isOptional: it.isOptional,
        isSelected: it.isSelected,
      })),
      status: 'draft',
    });
  }

  async convertEstimateToInvoice(
    workspaceId: string,
    estimateId: string,
    actorId: string | null,
    opts?: {
      createProject?: boolean;
      projectName?: string;
      projectKey?: string;
      dueDays?: number;
      mode?: 'full' | 'deposit' | 'split';
      depositType?: EstimateDepositType;
      depositValue?: number;
    },
  ): Promise<{ estimate: EstimateDto; invoice: InvoiceDto; secondaryInvoice?: InvoiceDto | null; projectId: string | null }> {
    const est = await this.getEstimate(workspaceId, estimateId);
    if (!est) throw new BillingError(404, 'ESTIMATE_NOT_FOUND', 'Estimate not found');
    if (est.convertedInvoiceId) {
      const existingInv = await this.getInvoice(workspaceId, est.convertedInvoiceId);
      if (existingInv) return { estimate: est, invoice: existingInv, secondaryInvoice: null, projectId: est.convertedProjectId };
    }

    const selectedItems = est.items.filter(it => it.itemType === 'section' || it.isSelected !== false);
    if (!selectedItems.some(it => it.itemType !== 'section')) {
      throw new BillingError(400, 'NO_SELECTED_ITEMS', 'Estimate has no selected items');
    }

    let projectId = est.projectId;
    if (opts?.createProject && !projectId) {
      if (await governedDiscount(this.finance, workspaceId, est, selectedItems))
        throw new BillingError(
          409,
          'DISCOUNT_REVIEW',
          'Convert the discounted estimate separately from project creation so staff can review the invoice first.',
        );
      const cust = await this.crmStore.getCustomerById(workspaceId, est.customerId);
      const [firstUser] = await this.db.select({ id: users.id }).from(users).where(eq(users.workspaceId, workspaceId)).limit(1);
      const ownerId = actorId || firstUser?.id || randomUUID();
      const proj = await this.pmStore.createProject(workspaceId, ownerId, {
        name: opts.projectName?.trim() || `${cust?.companyName ?? 'Client'} — ${est.estimateNumber}`,
        key: (opts.projectKey?.trim() || cust?.code || 'PRJ').slice(0, 8).toUpperCase(),
        description: `Created from Estimate ${est.estimateNumber}.`,
        icon: 'folder-kanban',
        color: 'indigo',
        status: 'active',
        billingType: 'fixed_rate',
        fixedRateMinor: est.totalMinor,
        customerId: est.customerId,
        isPrivate: false,
      });
      projectId = proj.id;
    }

    const mode = opts?.mode ?? 'full';
    const effDepositType = opts?.depositType ?? est.depositType;
    const effDepositValue = opts?.depositValue ?? est.depositValue;
    const depositMinor = computeEstimateDepositMinor(est.totalMinor, effDepositType, effDepositValue);
    const issueDate = todayIso();
    const dueDate = addDaysIso(issueDate, opts?.dueDays ?? 14);

    let primaryInvoice: InvoiceDto;
    let secondaryInvoice: InvoiceDto | null = null;

    if ((mode === 'deposit' || mode === 'split') && depositMinor > 0 && depositMinor < est.totalMinor) {
      primaryInvoice = await this.createInvoice(workspaceId, actorId, {
        customerId: est.customerId,
        projectId,
        issueDate,
        dueDate: issueDate,
        currency: est.currency,
        exchangeRateMicros: est.exchangeRateMicros,
        notes: est.notes,
        terms: est.terms,
        internalNotes: `Deposit invoice converted from Estimate ${est.estimateNumber}`,
        templateKey: est.templateKey,
        sourceEstimateId: est.id,
        status: 'sent',
        items: [
          {
            itemType: 'item',
            name: `Deposit for Estimate ${est.estimateNumber}`,
            description: `Initial milestone deposit`,
            quantity: 1,
            unit: 'deposit',
            unitPriceMinor: depositMinor,
            discountBps: 0,
            taxRateIds: [],
          },
        ],
      });
      if (mode === 'split') {
        const balanceMinor = est.totalMinor - depositMinor;
        secondaryInvoice = await this.createInvoice(workspaceId, actorId, {
          customerId: est.customerId,
          projectId,
          issueDate,
          dueDate,
          currency: est.currency,
          exchangeRateMicros: est.exchangeRateMicros,
          notes: est.notes,
          terms: est.terms,
          internalNotes: `Final balance invoice converted from Estimate ${est.estimateNumber}`,
          templateKey: est.templateKey,
          sourceEstimateId: est.id,
          status: 'sent',
          items: [
            {
              itemType: 'item',
              name: `Final Balance for Estimate ${est.estimateNumber}`,
              description: `Remaining project balance after deposit`,
              quantity: 1,
              unit: 'milestone',
              unitPriceMinor: balanceMinor,
              discountBps: 0,
              taxRateIds: [],
            },
          ],
        });
      }
    } else {
      const paymentSchedule: PaymentScheduleItemDto[] =
        depositMinor > 0
          ? [
              { label: 'Deposit Due on Acceptance', dueDate: issueDate, amountMinor: depositMinor, status: 'pending' },
              ...(est.totalMinor - depositMinor > 0
                ? [{ label: 'Final Balance', dueDate, amountMinor: est.totalMinor - depositMinor, status: 'pending' as const }]
                : []),
            ]
          : [];

      primaryInvoice = await this.createInvoice(workspaceId, actorId, {
        customerId: est.customerId,
        projectId,
        issueDate,
        dueDate,
        currency: est.currency,
        exchangeRateMicros: est.exchangeRateMicros,
        discountType: est.discountType,
        discountValue: est.discountValue,
        discountTiming: est.discountTiming,
        adjustmentMinor: est.adjustmentMinor,
        paymentSchedule,
        conversionSource: { id: est.id, pdfVersion: est.pdfVersion },
        notes: est.notes,
        terms: est.terms,
        internalNotes: `Converted from Estimate ${est.estimateNumber}`,
        templateKey: est.templateKey,
        sourceEstimateId: est.id,
        status: 'sent',
        items: selectedItems.map(it => ({
          itemType: it.itemType,
          catalogItemId: it.catalogItemId,
          name: it.name,
          description: it.description,
          quantity: it.quantity,
          unit: it.unit,
          unitPriceMinor: it.unitPriceMinor,
          discountBps: it.discountBps,
          taxRateIds: it.taxRateIds,
          isOptional: false,
          isSelected: true,
        })),
      });
    }

    const [updatedEst] = await this.db
      .update(estimates)
      .set({
        status: 'invoiced',
        convertedInvoiceId: primaryInvoice.id,
        convertedProjectId: projectId,
        pdfVersion: est.pdfVersion + 1,
        pdfCacheKey: null,
        updatedAt: new Date(),
      })
      .where(and(eq(estimates.id, estimateId), eq(estimates.workspaceId, workspaceId)))
      .returning();

    return {
      estimate: updatedEst
        ? this.mapEstimateRow(updatedEst, est.items, est.customerName)
        : { ...est, status: 'invoiced', convertedInvoiceId: primaryInvoice.id },
      invoice: primaryInvoice,
      secondaryInvoice,
      projectId,
    };
  }

  // --- 3.5 Credit Notes ---

  private async hydrateCreditNotes(workspaceId: string, rows: Array<typeof creditNotes.$inferSelect>): Promise<CreditNoteDto[]> {
    if (rows.length === 0) return [];
    const ids = rows.map(r => r.id);
    const [itemsMap, nameMap, allocRows, refundRows] = await Promise.all([
      this.loadLineItems(workspaceId, 'credit_note', ids),
      this.getCustomerNameMap(workspaceId),
      this.db
        .select()
        .from(creditAllocations)
        .where(and(eq(creditAllocations.workspaceId, workspaceId), inArray(creditAllocations.creditNoteId, ids))),
      this.db
        .select()
        .from(creditRefunds)
        .where(and(eq(creditRefunds.workspaceId, workspaceId), inArray(creditRefunds.creditNoteId, ids))),
    ]);

    const invIds = Array.from(new Set(allocRows.map(a => a.invoiceId)));
    const invRows =
      invIds.length > 0
        ? await this.db.select({ id: invoices.id, invoiceNumber: invoices.invoiceNumber }).from(invoices).where(inArray(invoices.id, invIds))
        : [];
    const invNumMap = new Map(invRows.map(i => [i.id, i.invoiceNumber]));
    const cnNumMap = new Map(rows.map(c => [c.id, c.creditNoteNumber]));

    return rows.map(r => ({
      id: r.id,
      customerId: r.customerId,
      customerName: nameMap.get(r.customerId),
      sourceInvoiceId: r.sourceInvoiceId,
      liveTax: r.liveTax,
      creditNoteNumber: r.creditNoteNumber,
      postingAccountId: r.postingAccountId,
      fundingAccount: r.fundingAccount,
      publicToken: r.publicToken,
      status: r.status as CreditNoteStatus,
      issueDate: r.issueDate,
      currency: r.currency,
      exchangeRateMicros: r.exchangeRateMicros,
      subtotalMinor: r.subtotalMinor,
      discountType: r.discountType as DiscountType,
      discountValue: r.discountValue,
      discountTiming: r.discountTiming as DiscountTiming,
      discountMinor: r.discountMinor,
      taxTotalMinor: r.taxTotalMinor,
      adjustmentMinor: r.adjustmentMinor,
      totalMinor: r.totalMinor,
      creditsAppliedMinor: r.creditsAppliedMinor,
      refundedMinor: r.refundedMinor,
      remainingMinor: r.remainingMinor,
      taxBreakdown: r.taxBreakdownJson,
      reason: r.reason,
      notes: r.notes,
      terms: r.terms,
      templateKey: r.templateKey as PdfTemplateKey,
      viewedAt: r.viewedAt?.toISOString() ?? null,
      viewCount: r.viewCount,
      pdfVersion: r.pdfVersion,
      items: itemsMap.get(r.id) ?? [],
      allocations: allocRows
        .filter(a => a.creditNoteId === r.id)
        .map(a => ({
          id: a.id,
          creditNoteId: a.creditNoteId,
          creditNoteNumber: cnNumMap.get(a.creditNoteId),
          invoiceId: a.invoiceId,
          invoiceNumber: invNumMap.get(a.invoiceId),
          amountMinor: a.amountMinor,
          notes: a.notes,
          createdAt: a.createdAt.toISOString(),
        })),
      refunds: refundRows
        .filter(rf => rf.creditNoteId === r.id)
        .map(rf => ({
          id: rf.id,
          creditNoteId: rf.creditNoteId,
          amountMinor: rf.amountMinor,
          refundDate: rf.refundDate,
          bankAccountId: rf.bankAccountId ?? null,
          paymentMode: rf.paymentMode,
          reference: rf.reference,
          notes: rf.notes,
          createdAt: rf.createdAt.toISOString(),
        })),
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  async listCreditNotes(workspaceId: string, filters?: { customerId?: string; status?: string }): Promise<CreditNoteDto[]> {
    const conds = [eq(creditNotes.workspaceId, workspaceId)];
    if (filters?.customerId) conds.push(eq(creditNotes.customerId, filters.customerId));
    if (filters?.status) conds.push(eq(creditNotes.status, filters.status));
    const rows = await this.db
      .select()
      .from(creditNotes)
      .where(and(...conds))
      .orderBy(desc(creditNotes.createdAt));
    return this.hydrateCreditNotes(workspaceId, rows);
  }

  async getCreditNote(workspaceId: string, creditNoteId: string): Promise<CreditNoteDto | null> {
    const rows = await this.db
      .select()
      .from(creditNotes)
      .where(and(eq(creditNotes.id, creditNoteId), eq(creditNotes.workspaceId, workspaceId)))
      .limit(1);
    const hydrated = await this.hydrateCreditNotes(workspaceId, rows);
    return hydrated[0] ?? null;
  }

  async createCreditNote(workspaceId: string, actorId: string | null, input: CreateCreditNoteInput): Promise<CreditNoteDto> {
    const customer = await this.crmStore.getCustomerById(workspaceId, input.customerId);
    if (!customer) throw new BillingError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');
    const [branding, taxes, ws] = await Promise.all([this.getBillingBranding(workspaceId), this.listTaxRates(workspaceId), this.getWorkspaceRow(workspaceId)]);
    const currency = (input.currency || customer.currency || ws?.defaultCurrency || 'NGN').toUpperCase();
    const exchangeRateMicros = await this.getExchangeRate(workspaceId, currency, input.exchangeRateMicros);
    const issueDate = input.issueDate || todayIso();

    const { lineDtos, totals } = resolveLineItemsAndTotals({
      liveTax: input.liveTax,
      items: input.items,
      taxRates: taxes,
      discountType: input.discountType,
      discountValue: input.discountValue,
      discountTiming: input.discountTiming,
      adjustmentMinor: input.adjustmentMinor,
      idGenerator: () => randomUUID(),
    });
    await authorizeDocument(this.finance, workspaceId, actorId, {
      type: 'credit note',
      customerId: customer.id,
      currency,
      input,
      overpayment: input.overpayment,
      totals,
      lines: lineDtos,
      description: input.reason || lineDtos.map(l => l.name).join(', '),
      resolved: { issueDate, exchangeRateMicros },
      issueCredit: (input.status ?? 'open') === 'open',
    });

    const creditNoteNumber =
      input.documentNumberOverride?.trim() ||
      (await this.allocateDocumentNumber(workspaceId, 'credit_note', {
        clientCode: customer.code || customer.companyName.slice(0, 4),
        date: new Date(`${issueDate}T00:00:00Z`),
      }));

    const row = await this.db.transaction(async tx => {
      if (input.liveTax) {
        const [original] = await tx
          .select()
          .from(invoices)
          .where(and(eq(invoices.workspaceId, workspaceId), eq(invoices.id, input.sourceInvoiceId!)))
          .for('update');
        if (!original?.liveTax || original.status === 'void' || original.balanceDueMinor < totals.totalMinor)
          throw new BillingError(409, 'SOURCE_CHANGED', 'Check the invoice balance before issuing a credit');
      }
      const [row] = await tx
        .insert(creditNotes)
        .values({
          workspaceId,
          customerId: customer.id,
          sourceInvoiceId: input.sourceInvoiceId ?? null,
          postingAccountId: input.postingAccountId ?? null,
          fundingAccount: input.fundingAccount,
          fundingOfflineMethodId: input.overpayment?.input.offlineMethodId,
          creditNoteNumber,
          publicToken: generateOpaqueToken(24),
          status: input.status ?? 'open',
          issueDate,
          currency,
          exchangeRateMicros,
          subtotalMinor: totals.subtotalMinor,
          discountType: input.discountType ?? 'none',
          discountValue: input.discountValue ?? 0,
          discountTiming: input.discountTiming ?? 'before_tax',
          discountMinor: totals.discountMinor,
          taxTotalMinor: totals.taxTotalMinor,
          adjustmentMinor: totals.adjustmentMinor,
          totalMinor: totals.totalMinor,
          creditsAppliedMinor: 0,
          refundedMinor: 0,
          remainingMinor: totals.totalMinor,
          taxBreakdownJson: totals.taxBreakdown,
          liveTax: input.liveTax,
          reason: input.reason ?? '',
          notes: input.notes ?? '',
          terms: input.terms ?? branding.defaultCreditNoteTerms,
          templateKey: input.templateKey ?? branding.defaultTemplate,
          legacyPerfexId: input.legacyPerfexId ?? null,
          createdById: actorId,
        })
        .returning();

      if (!row) throw new BillingError(500, 'CREDIT_NOTE_CREATE_FAILED', 'Failed to create credit note');
      await this.replaceLineItems(workspaceId, 'credit_note', row.id, lineDtos, tx);
      return row;
    });
    const hydrated = await this.hydrateCreditNotes(workspaceId, [row]);
    return hydrated[0]!;
  }

  private creditNoteWriteVersion(workspaceId: string, creditNote: CreditNoteDto) {
    return and(
      eq(creditNotes.workspaceId, workspaceId),
      eq(creditNotes.id, creditNote.id),
      eq(creditNotes.pdfVersion, creditNote.pdfVersion),
      eq(creditNotes.status, creditNote.status),
      eq(creditNotes.creditsAppliedMinor, creditNote.creditsAppliedMinor),
      eq(creditNotes.refundedMinor, creditNote.refundedMinor),
    );
  }

  async updateCreditNote(workspaceId: string, creditNoteId: string, _actorId: string | null, input: UpdateCreditNoteInput): Promise<CreditNoteDto | null> {
    const existing = await this.getCreditNote(workspaceId, creditNoteId);
    if (!existing) return null;
    if (existing.liveTax) throw new BillingError(409, 'TAX_DOCUMENT_FIXED', 'Posted tax documents are immutable. Use a credit or void and reissue.');
    if (existing.fundingAccount) throw new BillingError(409, 'FUNDED_CREDIT_FIXED', 'A credit funded by a payment can only be allocated or refunded.');
    if (existing.status !== 'draft' && input.postingAccountId !== undefined && input.postingAccountId !== (existing.postingAccountId ?? null))
      throw new BillingError(409, 'POSTING_ACCOUNT_FIXED', 'The posting account is locked after issue.');
    if (existing.creditsAppliedMinor > 0 || existing.refundedMinor > 0 || existing.status === 'void' || existing.status === 'closed') {
      throw new BillingError(400, 'CREDIT_IN_USE', 'Cannot edit a credit note that is void, closed, or already has allocations/refunds');
    }

    if (existing.status === 'open' && input.status === 'draft') {
      throw new BillingError(409, 'CREDIT_NOTE_ALREADY_ISSUED', 'An issued credit note cannot return to draft.');
    }
    const currency = (input.currency || existing.currency).toUpperCase();
    const exchangeRateMicros =
      input.exchangeRateMicros ?? (currency === existing.currency ? existing.exchangeRateMicros : await this.getExchangeRate(workspaceId, currency));
    const taxes = await this.listTaxRates(workspaceId);
    if (
      existing.status !== 'draft' &&
      (currency !== existing.currency || exchangeRateMicros !== existing.exchangeRateMicros || (input.issueDate && input.issueDate !== existing.issueDate))
    ) {
      throw new BillingError(409, 'CREDIT_TERMS_POSTED', 'Currency, exchange rate and issue date are fixed after credit note issuance');
    }
    const rawItems: DocumentLineItemInput[] =
      input.items ??
      existing.items.map(it => ({
        itemType: it.itemType,
        catalogItemId: it.catalogItemId,
        name: it.name,
        description: it.description,
        quantity: it.quantity,
        unit: it.unit,
        unitPriceMinor: it.unitPriceMinor,
        discountBps: it.discountBps,
        taxRateIds: it.taxRateIds,
        isOptional: it.isOptional,
        isSelected: it.isSelected,
      }));

    const { lineDtos, totals } = resolveLineItemsAndTotals({
      items: rawItems,
      taxRates: taxes,
      discountType: input.discountType ?? existing.discountType,
      discountValue: input.discountValue ?? existing.discountValue,
      discountTiming: input.discountTiming ?? existing.discountTiming,
      adjustmentMinor: input.adjustmentMinor ?? existing.adjustmentMinor,
      idGenerator: () => randomUUID(),
    });
    await authorizeDocument(this.finance, workspaceId, _actorId, {
      type: 'credit note',
      customerId: existing.customerId,
      currency: currency,
      input: input,
      totals,
      lines: lineDtos,
      description: input.reason || lineDtos.map(l => l.name).join(', '),
      resolved: { exchangeRateMicros },
      prior: existing,
      issueCredit: (input.status ?? existing.status) === 'open',
    });

    const nextStatus = input.status ?? existing.status;
    await this.db.transaction(async tx => {
      const [updated] = await tx
        .update(creditNotes)
        .set({
          postingAccountId: input.postingAccountId,
          issueDate: input.issueDate ?? existing.issueDate,
          currency,
          exchangeRateMicros,
          status: nextStatus === 'draft' || nextStatus === 'open' ? nextStatus : existing.status,
          subtotalMinor: totals.subtotalMinor,
          discountType: input.discountType ?? existing.discountType,
          discountValue: input.discountValue ?? existing.discountValue,
          discountTiming: input.discountTiming ?? existing.discountTiming,
          discountMinor: totals.discountMinor,
          taxTotalMinor: totals.taxTotalMinor,
          adjustmentMinor: totals.adjustmentMinor,
          totalMinor: totals.totalMinor,
          remainingMinor: totals.totalMinor,
          taxBreakdownJson: totals.taxBreakdown,
          reason: input.reason ?? existing.reason,
          notes: input.notes ?? existing.notes,
          terms: input.terms ?? existing.terms,
          templateKey: input.templateKey ?? existing.templateKey,
          pdfVersion: existing.pdfVersion + 1,
          pdfCacheKey: null,
          updatedAt: new Date(),
        })
        .where(this.creditNoteWriteVersion(workspaceId, existing))
        .returning({ id: creditNotes.id });
      if (!updated) throw new BillingError(409, 'CREDIT_NOTE_CHANGED', 'Credit note changed during this operation. Refresh it and retry.');

      await this.replaceLineItems(workspaceId, 'credit_note', creditNoteId, lineDtos, tx);
    });
    return this.getCreditNote(workspaceId, creditNoteId);
  }

  async voidCreditNote(workspaceId: string, creditNoteId: string, _actorId: string | null): Promise<CreditNoteDto | null> {
    const existing = await this.getCreditNote(workspaceId, creditNoteId);
    if (!existing) return null;
    if (existing.liveTax && existing.status === 'void') return existing;
    if (existing.fundingAccount) throw new BillingError(409, 'FUNDED_CREDIT_FIXED', 'A credit funded by a payment can only be allocated or refunded.');
    if (existing.creditsAppliedMinor > 0 || existing.refundedMinor > 0) {
      throw new BillingError(400, 'CREDIT_IN_USE', 'Cannot void a credit note with allocations or refunds');
    }
    const [updated] = await this.db
      .update(creditNotes)
      .set({ status: 'void', remainingMinor: 0, pdfVersion: existing.pdfVersion + 1, pdfCacheKey: null, updatedAt: new Date() })
      .where(this.creditNoteWriteVersion(workspaceId, existing))
      .returning({ id: creditNotes.id });
    if (!updated) throw new BillingError(409, 'CREDIT_NOTE_CHANGED', 'Credit note changed during this operation. Refresh it and retry.');
    return this.getCreditNote(workspaceId, creditNoteId);
  }

  async applyCreditNoteToInvoice(
    workspaceId: string,
    creditNoteId: string,
    actorId: string | null,
    input: { invoiceId: string; amountMinor: number; notes?: string; historicalImport?: boolean },
  ): Promise<{ creditNote: CreditNoteDto; invoice: InvoiceDto; allocation: CreditAllocationDto }> {
    const allocRow = await this.db.transaction(async tx => {
      const [cn] = await tx
        .select()
        .from(creditNotes)
        .where(and(eq(creditNotes.id, creditNoteId), eq(creditNotes.workspaceId, workspaceId)))
        .for('update')
        .limit(1);
      if (!cn) throw new BillingError(404, 'CREDIT_NOTE_NOT_FOUND', 'Credit note not found');

      const [inv] = await tx
        .select()
        .from(invoices)
        .where(and(eq(invoices.id, input.invoiceId), eq(invoices.workspaceId, workspaceId)))
        .for('update')
        .limit(1);
      if (!inv) throw new BillingError(404, 'INVOICE_NOT_FOUND', 'Invoice not found');

      if (cn.liveTax && cn.sourceInvoiceId !== inv.id) throw new BillingError(409, 'TAX_CREDIT_SOURCE', 'Apply this tax credit to its original invoice.');
      if (cn.status === 'void' || cn.status === 'closed' || (!input.historicalImport && cn.status === 'draft'))
        throw new BillingError(400, 'CREDIT_NOTE_UNAVAILABLE', 'Credit note has no available credit');
      if (inv.status === 'void' || inv.status === 'paid' || (!input.historicalImport && inv.status === 'draft'))
        throw new BillingError(400, 'INVOICE_NOT_PAYABLE', 'Cannot apply credit to a paid or void invoice');
      if (cn.customerId !== inv.customerId) throw new BillingError(400, 'CUSTOMER_MISMATCH', 'Credit note and invoice must belong to the same customer');
      if (cn.currency !== inv.currency) throw new BillingError(400, 'CURRENCY_MISMATCH', 'Credit note and invoice currencies must match');
      if (input.amountMinor <= 0 || input.amountMinor > cn.remainingMinor) {
        throw new BillingError(400, 'EXCEEDS_CREDIT_BALANCE', 'Allocation exceeds credit note remaining balance');
      }
      if (input.amountMinor > inv.balanceDueMinor) {
        throw new BillingError(400, 'EXCEEDS_INVOICE_DUE', 'Allocation exceeds invoice balance due');
      }

      const [createdAlloc] = await tx
        .insert(creditAllocations)
        .values({
          workspaceId,
          creditNoteId: cn.id,
          invoiceId: inv.id,
          amountMinor: input.amountMinor,
          notes: input.notes ?? '',
          allocatedById: actorId,
          historicalImport: Boolean(input.historicalImport),
        })
        .returning();

      const nextCnRemaining = cn.remainingMinor - input.amountMinor;
      await tx
        .update(creditNotes)
        .set({
          creditsAppliedMinor: cn.creditsAppliedMinor + input.amountMinor,
          remainingMinor: nextCnRemaining,
          status: nextCnRemaining === 0 ? 'closed' : 'partially_applied',
          pdfVersion: cn.pdfVersion + 1,
          pdfCacheKey: null,
          updatedAt: new Date(),
        })
        .where(eq(creditNotes.id, cn.id));

      const nextInvDue = inv.balanceDueMinor - input.amountMinor;
      await tx
        .update(invoices)
        .set({
          creditsAppliedMinor: inv.creditsAppliedMinor + input.amountMinor,
          balanceDueMinor: nextInvDue,
          status: nextInvDue === 0 ? 'paid' : 'partially_paid',
          ...(nextInvDue === 0 ? { paidAt: new Date() } : {}),
          pdfVersion: inv.pdfVersion + 1,
          pdfCacheKey: null,
          updatedAt: new Date(),
        })
        .where(eq(invoices.id, inv.id));

      return { createdAlloc: createdAlloc!, cnNumber: cn.creditNoteNumber, invNumber: inv.invoiceNumber };
    });

    const [creditNote, invoice] = await Promise.all([this.getCreditNote(workspaceId, creditNoteId), this.getInvoice(workspaceId, input.invoiceId)]);

    return {
      creditNote: creditNote!,
      invoice: invoice!,
      allocation: {
        id: allocRow.createdAlloc.id,
        creditNoteId,
        creditNoteNumber: allocRow.cnNumber,
        invoiceId: input.invoiceId,
        invoiceNumber: allocRow.invNumber,
        amountMinor: allocRow.createdAlloc.amountMinor,
        notes: allocRow.createdAlloc.notes,
        createdAt: allocRow.createdAlloc.createdAt.toISOString(),
      },
    };
  }

  async refundCreditNote(
    workspaceId: string,
    creditNoteId: string,
    actorId: string | null,
    input: { amountMinor: number; refundDate?: string; bankAccountId?: string | null; paymentMode: string; reference?: string; notes?: string },
  ): Promise<{ creditNote: CreditNoteDto; refund: CreditRefundDto }> {
    if (!(await validPaymentBank(this.db, workspaceId, input.bankAccountId, input.paymentMode)))
      throw new BillingError(400, 'INVALID_BANK', 'Choose a mapped bank for bank transfers.');
    const cn = await this.getCreditNote(workspaceId, creditNoteId);
    if (!cn) throw new BillingError(404, 'CREDIT_NOTE_NOT_FOUND', 'Credit note not found');
    if (cn.liveTax) throw new BillingError(409, 'TAX_CREDIT_SOURCE', 'Apply this tax credit to its original invoice.');
    if (cn.status === 'void' || cn.status === 'closed' || cn.status === 'draft')
      throw new BillingError(400, 'CREDIT_NOTE_UNAVAILABLE', 'Credit note cannot be refunded');
    if (input.amountMinor <= 0 || input.amountMinor > cn.remainingMinor) {
      throw new BillingError(400, 'EXCEEDS_CREDIT_BALANCE', 'Refund exceeds remaining credit balance');
    }

    const version = cn.pdfVersion;
    await this.finance.authorize(
      workspaceId,
      actorId,
      {
        action: 'refund',
        operation: 'Credit note refund',
        customerId: cn.customerId,
        currency: cn.currency,
        amountMinor: input.amountMinor,
        documentId: cn.id,
        documentVersion: String(version),
        documentTotalMinor: cn.totalMinor,
        description: cn.creditNoteNumber + ' · ' + input.paymentMode + ' · ' + (input.reference || input.notes || ''),
      },
      { input, remaining: cn.remainingMinor, refundDate: input.refundDate || todayIso() },
      {
        details: () => ({
          reference: input.reference || cn.creditNoteNumber,
          method: input.paymentMode,
          date: input.refundDate || todayIso(),
          notes: input.notes,
          availableMinor: cn.remainingMinor,
          invoiceId: cn.sourceInvoiceId,
        }),
      },
    );
    const refundRow = await this.db.transaction(async tx => {
      const [locked] = await tx
        .select()
        .from(creditNotes)
        .where(and(eq(creditNotes.id, creditNoteId), eq(creditNotes.workspaceId, workspaceId)))
        .for('update')
        .limit(1);
      if (!locked || locked.pdfVersion !== version || locked.remainingMinor !== cn.remainingMinor || locked.status !== cn.status)
        throw new BillingError(409, 'CREDIT_NOTE_CHANGED', 'Credit changed. Refresh and retry.');
      const [rf] = await tx
        .insert(creditRefunds)
        .values({
          workspaceId,
          creditNoteId: cn.id,
          amountMinor: input.amountMinor,
          refundDate: input.refundDate || todayIso(),
          bankAccountId: input.bankAccountId ?? null,
          paymentMode: input.paymentMode,
          reference: input.reference ?? '',
          notes: input.notes ?? '',
          recordedById: actorId,
        })
        .returning();

      const nextRemaining = cn.remainingMinor - input.amountMinor;
      await tx
        .update(creditNotes)
        .set({
          refundedMinor: cn.refundedMinor + input.amountMinor,
          remainingMinor: nextRemaining,
          status: nextRemaining === 0 ? 'closed' : 'partially_applied',
          pdfVersion: cn.pdfVersion + 1,
          pdfCacheKey: null,
          updatedAt: new Date(),
        })
        .where(eq(creditNotes.id, cn.id));

      return rf!;
    });

    const creditNote = (await this.getCreditNote(workspaceId, creditNoteId))!;
    return {
      creditNote,
      refund: {
        id: refundRow.id,
        creditNoteId,
        amountMinor: refundRow.amountMinor,
        refundDate: refundRow.refundDate,
        bankAccountId: refundRow.bankAccountId ?? null,
        paymentMode: refundRow.paymentMode,
        reference: refundRow.reference,
        notes: refundRow.notes,
        createdAt: refundRow.createdAt.toISOString(),
      },
    };
  }

  async listInvoiceAllocations(workspaceId: string, invoiceId: string): Promise<CreditAllocationDto[]> {
    const rows = await this.db
      .select()
      .from(creditAllocations)
      .where(and(eq(creditAllocations.workspaceId, workspaceId), eq(creditAllocations.invoiceId, invoiceId)))
      .orderBy(desc(creditAllocations.createdAt));
    if (rows.length === 0) return [];
    const cnIds = Array.from(new Set(rows.map(r => r.creditNoteId)));
    const cnRows = await this.db
      .select({ id: creditNotes.id, creditNoteNumber: creditNotes.creditNoteNumber })
      .from(creditNotes)
      .where(inArray(creditNotes.id, cnIds));
    const cnMap = new Map(cnRows.map(c => [c.id, c.creditNoteNumber]));
    return rows.map(r => ({
      id: r.id,
      creditNoteId: r.creditNoteId,
      creditNoteNumber: cnMap.get(r.creditNoteId),
      invoiceId: r.invoiceId,
      amountMinor: r.amountMinor,
      notes: r.notes,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  // --- 3.6 Public Documents, Comments & PDF Render Data ---

  async getPublicInvoice(token: string, appUrl: string, trackView = true): Promise<PublicInvoicePayload | null> {
    const [row] = await this.db.select().from(invoices).where(eq(invoices.publicToken, token)).limit(1);
    if (!row) return null;

    if (trackView) {
      const firstView = !row.viewedAt;
      await this.db
        .update(invoices)
        .set({
          viewCount: sql`${invoices.viewCount} + 1`,
          viewedAt: sql`coalesce(${invoices.viewedAt}, now())`,
          status: sql`case when ${invoices.status} = 'sent' then 'viewed' else ${invoices.status} end`,
        })
        .where(and(eq(invoices.id, row.id), eq(invoices.workspaceId, row.workspaceId)));
      if (firstView) {
        await this.notifyWorkspaceStaff(
          row.workspaceId,
          `Invoice ${row.invoiceNumber} viewed`,
          'Your client opened the public invoice link.',
          'invoice',
          row.id,
        );
      }
    }

    const [invoice, workspace, customer, allocs, docComments] = await Promise.all([
      this.getInvoice(row.workspaceId, row.id),
      this.buildPublicWorkspace(row.workspaceId),
      this.buildPublicCustomer(row.workspaceId, row.customerId),
      this.listInvoiceAllocations(row.workspaceId, row.id),
      this.listDocumentComments(row.workspaceId, 'invoice', row.id),
    ]);
    if (!invoice) return null;
    const base = appUrl.replace(/\/$/, '');
    return {
      documentType: 'invoice',
      invoice: { ...invoice, postingAccountId: undefined },
      workspace,
      customer,
      allocations: allocs,
      payments: [],
      paymentOptions: {
        gateways: [],
        offlineMethods: [],
        allowOfflineProof: invoice.allowedPaymentMethods.includes('offline'),
        allowPartialPayment: invoice.balanceDueMinor > 0,
      },
      comments: docComments,
      pdfUrl: `${base}/api/v1/public/invoice/${token}/pdf`,
      htmlUrl: `${base}/api/v1/public/invoice/${token}/html`,
    };
  }

  async getPublicEstimate(token: string, appUrl: string, trackView = true): Promise<PublicEstimatePayload | null> {
    const [row] = await this.db.select().from(estimates).where(eq(estimates.publicToken, token)).limit(1);
    if (!row) return null;

    if (trackView) {
      const firstView = !row.viewedAt;
      await this.db
        .update(estimates)
        .set({
          viewCount: row.viewCount + 1,
          viewedAt: row.viewedAt ?? new Date(),
          ...(row.status === 'sent' ? { status: 'viewed' } : {}),
        })
        .where(eq(estimates.id, row.id));
      if (firstView) {
        await this.notifyWorkspaceStaff(
          row.workspaceId,
          `Estimate ${row.estimateNumber} viewed`,
          'Your client opened the public estimate link.',
          'estimate',
          row.id,
        );
      }
    }

    const [estimate, workspace, customer, docComments] = await Promise.all([
      this.getEstimate(row.workspaceId, row.id),
      this.buildPublicWorkspace(row.workspaceId),
      this.buildPublicCustomer(row.workspaceId, row.customerId),
      this.listDocumentComments(row.workspaceId, 'estimate', row.id),
    ]);
    if (!estimate) return null;
    const base = appUrl.replace(/\/$/, '');
    return {
      documentType: 'estimate',
      estimate,
      workspace,
      customer,
      comments: docComments,
      pdfUrl: `${base}/api/v1/public/estimate/${token}/pdf`,
      htmlUrl: `${base}/api/v1/public/estimate/${token}/html`,
    };
  }

  async getPublicCreditNote(token: string, appUrl: string, trackView = true): Promise<PublicCreditNotePayload | null> {
    const [row] = await this.db.select().from(creditNotes).where(eq(creditNotes.publicToken, token)).limit(1);
    if (!row) return null;

    if (trackView) {
      await this.db
        .update(creditNotes)
        .set({ viewCount: row.viewCount + 1, viewedAt: row.viewedAt ?? new Date() })
        .where(eq(creditNotes.id, row.id));
    }

    const [creditNote, workspace, customer, docComments] = await Promise.all([
      this.getCreditNote(row.workspaceId, row.id),
      this.buildPublicWorkspace(row.workspaceId),
      this.buildPublicCustomer(row.workspaceId, row.customerId),
      this.listDocumentComments(row.workspaceId, 'credit_note', row.id),
    ]);
    if (!creditNote) return null;
    const base = appUrl.replace(/\/$/, '');
    return {
      documentType: 'credit_note',
      creditNote: { ...creditNote, postingAccountId: undefined },
      workspace,
      customer,
      comments: docComments,
      pdfUrl: `${base}/api/v1/public/credit-note/${token}/pdf`,
      htmlUrl: `${base}/api/v1/public/credit-note/${token}/html`,
    };
  }

  async acceptPublicEstimate(
    token: string,
    input: { signerName: string; signerEmail: string; signatureData: string; selectedOptionalItemIds?: string[]; ipAddress?: string; userAgent?: string },
  ): Promise<{ estimate: EstimateDto; convertedInvoice: InvoiceDto | null; convertedProjectId: string | null } | null> {
    const [row] = await this.db.select().from(estimates).where(eq(estimates.publicToken, token)).limit(1);
    if (!row) return null;
    const est = await this.getEstimate(row.workspaceId, row.id);
    if (!est) return null;
    if (['accepted', 'invoiced', 'declined'].includes(est.status)) {
      throw new BillingError(400, 'ESTIMATE_FINALIZED', `Estimate has already been ${est.status}`);
    }

    let selectedLines: DocumentLineItemDto[] | undefined;
    let totalsPatch: Partial<typeof estimates.$inferInsert> = {};
    if (input.selectedOptionalItemIds) {
      const selectedSet = new Set(input.selectedOptionalItemIds);
      const taxes = await this.listTaxRates(row.workspaceId);
      const updatedItemsInput: DocumentLineItemInput[] = est.items.map(it => ({
        itemType: it.itemType,
        catalogItemId: it.catalogItemId,
        name: it.name,
        description: it.description,
        quantity: it.quantity,
        unit: it.unit,
        unitPriceMinor: it.unitPriceMinor,
        discountBps: it.discountBps,
        taxRateIds: it.taxRateIds,
        isOptional: it.isOptional,
        isSelected: it.isOptional ? selectedSet.has(it.id) : true,
      }));
      const { lineDtos, totals } = resolveLineItemsAndTotals({
        items: updatedItemsInput,
        taxRates: taxes,
        discountType: est.discountType,
        discountValue: est.discountValue,
        discountTiming: est.discountTiming,
        adjustmentMinor: est.adjustmentMinor,
        idGenerator: () => randomUUID(),
      });
      await checkPublicPricing(this.finance, row, est.items, lineDtos, totals);
      selectedLines = lineDtos;
      totalsPatch = {
        subtotalMinor: totals.subtotalMinor,
        discountMinor: totals.discountMinor,
        taxTotalMinor: totals.taxTotalMinor,
        totalMinor: totals.totalMinor,
        taxBreakdownJson: totals.taxBreakdown,
      };
    }

    await this.db.transaction(async tx => {
      const [signed] = await tx
        .update(estimates)
        .set({
          ...totalsPatch,
          status: 'accepted',
          acceptedAt: new Date(),
          acceptedByName: input.signerName,
          acceptedByEmail: input.signerEmail,
          acceptedSignature: input.signatureData,
          acceptedIp: input.ipAddress ?? '127.0.0.1',
          acceptedUserAgent: input.userAgent ?? '',
          pdfVersion: est.pdfVersion + 1,
          pdfCacheKey: null,
          updatedAt: new Date(),
        })
        .where(and(eq(estimates.id, row.id), eq(estimates.workspaceId, row.workspaceId), eq(estimates.pdfVersion, est.pdfVersion)))
        .returning({ id: estimates.id });
      if (!signed) throw new BillingError(409, 'ESTIMATE_CHANGED', 'The estimate changed. Review it again before signing.');
      if (selectedLines) await this.replaceLineItems(row.workspaceId, 'estimate', row.id, selectedLines, tx);
    });
    await this.notifyWorkspaceStaff(
      row.workspaceId,
      `Estimate ${est.estimateNumber} accepted`,
      `${input.signerName} (${input.signerEmail}) accepted and signed the estimate.`,
      'estimate',
      row.id,
    );

    let convertedInvoice: InvoiceDto | null = null;
    let convertedProjectId: string | null = null;
    const effectiveTotal = typeof totalsPatch.totalMinor === 'number' ? totalsPatch.totalMinor : est.totalMinor;
    const depositMinor = computeEstimateDepositMinor(effectiveTotal, est.depositType, est.depositValue);
    // A signature accepts this estimate. A governed invoice still needs a staff request.
    if ((est.autoConvertToInvoice || depositMinor > 0) && !(await governedDiscount(this.finance, row.workspaceId, est, est.items))) {
      const conv = await this.convertEstimateToInvoice(row.workspaceId, row.id, null, {
        createProject: est.autoCreateProject,
        mode: 'full',
      });
      convertedInvoice = conv.invoice;
      convertedProjectId = conv.projectId;
    }

    const updatedEst = (await this.getEstimate(row.workspaceId, row.id))!;
    return { estimate: updatedEst, convertedInvoice, convertedProjectId };
  }

  async declinePublicEstimate(token: string, reason: string): Promise<EstimateDto | null> {
    const [row] = await this.db.select().from(estimates).where(eq(estimates.publicToken, token)).limit(1);
    if (!row) return null;
    if (['accepted', 'invoiced'].includes(row.status)) {
      throw new BillingError(400, 'ESTIMATE_FINALIZED', 'Accepted or invoiced estimates cannot be declined');
    }
    await this.db
      .update(estimates)
      .set({ status: 'declined', declinedAt: new Date(), declineReason: reason, pdfVersion: row.pdfVersion + 1, pdfCacheKey: null, updatedAt: new Date() })
      .where(eq(estimates.id, row.id));
    await this.notifyWorkspaceStaff(row.workspaceId, `Estimate ${row.estimateNumber} declined`, reason || 'Client declined the estimate.', 'estimate', row.id);
    return this.getEstimate(row.workspaceId, row.id);
  }

  async addPublicDocumentComment(
    docType: BillingDocType,
    token: string,
    input: { authorName: string; authorEmail: string; body: string },
  ): Promise<DocumentCommentDto | null> {
    let workspaceId: string | null = null;
    let docId: string | null = null;
    let docNum = '';
    if (docType === 'invoice') {
      const [r] = await this.db.select().from(invoices).where(eq(invoices.publicToken, token)).limit(1);
      if (r) {
        workspaceId = r.workspaceId;
        docId = r.id;
        docNum = r.invoiceNumber;
      }
    } else if (docType === 'estimate') {
      const [r] = await this.db.select().from(estimates).where(eq(estimates.publicToken, token)).limit(1);
      if (r) {
        workspaceId = r.workspaceId;
        docId = r.id;
        docNum = r.estimateNumber;
      }
    } else {
      const [r] = await this.db.select().from(creditNotes).where(eq(creditNotes.publicToken, token)).limit(1);
      if (r) {
        workspaceId = r.workspaceId;
        docId = r.id;
        docNum = r.creditNoteNumber;
      }
    }
    if (!workspaceId || !docId) return null;

    const [c] = await this.db
      .insert(documentComments)
      .values({
        workspaceId,
        documentType: docType,
        documentId: docId,
        authorType: 'client',
        authorName: input.authorName,
        authorEmail: input.authorEmail,
        body: input.body,
      })
      .returning();
    if (!c) return null;

    await this.notifyWorkspaceStaff(workspaceId, `New comment on ${docNum}`, `${input.authorName}: ${input.body.slice(0, 120)}`, docType, docId);
    return {
      id: c.id,
      documentType: c.documentType as BillingDocType,
      documentId: c.documentId,
      authorType: c.authorType as 'staff' | 'client',
      authorName: c.authorName,
      authorEmail: c.authorEmail,
      body: c.body,
      createdAt: c.createdAt.toISOString(),
    };
  }

  async listDocumentComments(workspaceId: string, docType: BillingDocType, documentId: string): Promise<DocumentCommentDto[]> {
    const rows = await this.db
      .select()
      .from(documentComments)
      .where(and(eq(documentComments.workspaceId, workspaceId), eq(documentComments.documentType, docType), eq(documentComments.documentId, documentId)))
      .orderBy(asc(documentComments.createdAt));
    return rows.map(c => ({
      id: c.id,
      documentType: c.documentType as BillingDocType,
      documentId: c.documentId,
      authorType: c.authorType as 'staff' | 'client',
      authorName: c.authorName,
      authorEmail: c.authorEmail,
      body: c.body,
      createdAt: c.createdAt.toISOString(),
    }));
  }

  private async buildRenderEnvelope(
    workspaceId: string,
    docType: BillingDocType,
    doc: InvoiceDto | EstimateDto | CreditNoteDto,
    appUrl: string,
  ): Promise<DocumentRenderEnvelope> {
    const [workspace, customer, branding] = await Promise.all([
      this.buildPublicWorkspace(workspaceId),
      this.buildPublicCustomer(workspaceId, doc.customerId),
      this.getBillingBranding(workspaceId),
    ]);
    const base = appUrl.replace(/\/$/, '');

    if (docType === 'invoice') {
      const inv = doc as InvoiceDto;
      const offlineMethods =
        inv.allowedPaymentMethods.includes('offline') && this.offlineMethodsProvider ? await this.offlineMethodsProvider(workspaceId, inv.currency) : [];
      return {
        workspaceId,
        documentId: inv.id,
        documentType: 'invoice',
        documentNumber: inv.invoiceNumber,
        pdfVersion: inv.pdfVersion,
        templateKey: inv.templateKey,
        paperSize: branding.paperSize,
        renderInput: {
          templateKey: inv.templateKey,
          paperSize: branding.paperSize,
          documentKind: 'INVOICE',
          documentNumber: inv.invoiceNumber,
          status: inv.status,
          issueDate: inv.issueDate,
          secondaryDateLabel: 'Due Date',
          secondaryDateValue: inv.dueDate,
          currency: inv.currency,
          publicUrl: `${base}/p/invoice/${inv.publicToken}`,
          workspace,
          customer,
          items: inv.items,
          subtotalMinor: inv.subtotalMinor,
          discountMinor: inv.discountMinor,
          taxTotalMinor: inv.taxTotalMinor,
          adjustmentMinor: inv.adjustmentMinor,
          totalMinor: inv.totalMinor,
          amountPaidMinor: inv.amountPaidMinor,
          creditsAppliedMinor: inv.creditsAppliedMinor,
          balanceDueMinor: inv.balanceDueMinor,
          taxBreakdown: inv.taxBreakdown,
          paymentSchedule: inv.paymentSchedule,
          offlinePaymentAccounts: offlineMethods,
          notes: inv.notes,
          terms: inv.terms,
        },
      };
    }

    if (docType === 'estimate') {
      const est = doc as EstimateDto;
      return {
        workspaceId,
        documentId: est.id,
        documentType: 'estimate',
        documentNumber: est.estimateNumber,
        pdfVersion: est.pdfVersion,
        templateKey: est.templateKey,
        paperSize: branding.paperSize,
        renderInput: {
          templateKey: est.templateKey,
          paperSize: branding.paperSize,
          documentKind: 'ESTIMATE',
          documentNumber: est.estimateNumber,
          status: est.status,
          issueDate: est.issueDate,
          secondaryDateLabel: 'Expiry Date',
          secondaryDateValue: est.expiryDate,
          currency: est.currency,
          publicUrl: `${base}/p/estimate/${est.publicToken}`,
          workspace,
          customer,
          items: est.items,
          subtotalMinor: est.subtotalMinor,
          discountMinor: est.discountMinor,
          taxTotalMinor: est.taxTotalMinor,
          adjustmentMinor: est.adjustmentMinor,
          totalMinor: est.totalMinor,
          depositMinor: est.depositMinor,
          taxBreakdown: est.taxBreakdown,
          notes: est.notes,
          terms: est.terms,
          signature:
            est.acceptedAt && est.acceptedByName && est.acceptedSignature
              ? { name: est.acceptedByName, email: est.acceptedByEmail ?? undefined, signedAt: est.acceptedAt, signatureData: est.acceptedSignature }
              : null,
        },
      };
    }

    const cn = doc as CreditNoteDto;
    return {
      workspaceId,
      documentId: cn.id,
      documentType: 'credit_note',
      documentNumber: cn.creditNoteNumber,
      pdfVersion: cn.pdfVersion,
      templateKey: cn.templateKey,
      paperSize: branding.paperSize,
      renderInput: {
        templateKey: cn.templateKey,
        paperSize: branding.paperSize,
        documentKind: 'CREDIT NOTE',
        documentNumber: cn.creditNoteNumber,
        status: cn.status,
        issueDate: cn.issueDate,
        secondaryDateLabel: cn.reason ? 'Reason' : undefined,
        secondaryDateValue: cn.reason || undefined,
        currency: cn.currency,
        publicUrl: `${base}/p/credit-note/${cn.publicToken}`,
        workspace,
        customer,
        items: cn.items,
        subtotalMinor: cn.subtotalMinor,
        discountMinor: cn.discountMinor,
        taxTotalMinor: cn.taxTotalMinor,
        adjustmentMinor: cn.adjustmentMinor,
        totalMinor: cn.totalMinor,
        remainingMinor: cn.remainingMinor,
        taxBreakdown: cn.taxBreakdown,
        notes: cn.notes,
        terms: cn.terms,
      },
    };
  }

  async getPublicDocumentRenderEnvelope(docType: BillingDocType, token: string, appUrl: string): Promise<DocumentRenderEnvelope | null> {
    if (docType === 'invoice') {
      const [row] = await this.db.select({ id: invoices.id, workspaceId: invoices.workspaceId }).from(invoices).where(eq(invoices.publicToken, token)).limit(1);
      if (!row) return null;
      const doc = await this.getInvoice(row.workspaceId, row.id);
      return doc ? this.buildRenderEnvelope(row.workspaceId, 'invoice', doc, appUrl) : null;
    }
    if (docType === 'estimate') {
      const [row] = await this.db
        .select({ id: estimates.id, workspaceId: estimates.workspaceId })
        .from(estimates)
        .where(eq(estimates.publicToken, token))
        .limit(1);
      if (!row) return null;
      const doc = await this.getEstimate(row.workspaceId, row.id);
      return doc ? this.buildRenderEnvelope(row.workspaceId, 'estimate', doc, appUrl) : null;
    }
    const [row] = await this.db
      .select({ id: creditNotes.id, workspaceId: creditNotes.workspaceId })
      .from(creditNotes)
      .where(eq(creditNotes.publicToken, token))
      .limit(1);
    if (!row) return null;
    const doc = await this.getCreditNote(row.workspaceId, row.id);
    return doc ? this.buildRenderEnvelope(row.workspaceId, 'credit_note', doc, appUrl) : null;
  }

  async getPrivateDocumentRenderEnvelope(
    workspaceId: string,
    docType: BillingDocType,
    documentId: string,
    appUrl: string,
  ): Promise<DocumentRenderEnvelope | null> {
    if (docType === 'invoice') {
      const doc = await this.getInvoice(workspaceId, documentId);
      return doc ? this.buildRenderEnvelope(workspaceId, 'invoice', doc, appUrl) : null;
    }
    if (docType === 'estimate') {
      const doc = await this.getEstimate(workspaceId, documentId);
      return doc ? this.buildRenderEnvelope(workspaceId, 'estimate', doc, appUrl) : null;
    }
    const doc = await this.getCreditNote(workspaceId, documentId);
    return doc ? this.buildRenderEnvelope(workspaceId, 'credit_note', doc, appUrl) : null;
  }

  async getInvoiceByPublicToken(token: string): Promise<{ workspaceId: string; invoice: InvoiceDto } | null> {
    const [row] = await this.db.select({ id: invoices.id, workspaceId: invoices.workspaceId }).from(invoices).where(eq(invoices.publicToken, token)).limit(1);
    if (!row) return null;
    const invoice = await this.getInvoice(row.workspaceId, row.id);
    return invoice ? { workspaceId: row.workspaceId, invoice } : null;
  }

  async applyInvoicePaymentDelta(
    workspaceId: string,
    invoiceId: string,
    deltaAmountPaidMinor: number,
    opts?: { paidAt?: Date | null; activityVerb?: string; actorId?: string | null; metadata?: Record<string, unknown> },
  ): Promise<InvoiceDto> {
    const existing = await this.getInvoice(workspaceId, invoiceId);
    if (!existing) throw new BillingError(404, 'INVOICE_NOT_FOUND', 'Invoice not found');
    if (existing.status === 'void') throw new BillingError(400, 'INVOICE_VOID', 'Cannot apply payment to void invoice');

    const nextPaid = existing.amountPaidMinor + deltaAmountPaidMinor;
    if (!Number.isSafeInteger(nextPaid) || nextPaid < 0 || (deltaAmountPaidMinor > 0 && deltaAmountPaidMinor > existing.balanceDueMinor)) {
      throw new BillingError(409, 'INVOICE_PAYMENT_AMOUNT_INVALID', 'Payment is outside the current invoice balance.');
    }
    const nextBalance = Math.max(0, existing.totalMinor - nextPaid - existing.creditsAppliedMinor);
    const nextStatus: InvoiceStatus =
      nextBalance === 0 ? 'paid' : nextPaid > 0 || existing.creditsAppliedMinor > 0 ? 'partially_paid' : existing.dueDate < todayIso() ? 'overdue' : 'sent';
    const nextPaidAt = nextBalance === 0 ? (opts?.paidAt ?? (existing.paidAt ? new Date(existing.paidAt) : new Date())) : null;

    return this.db.transaction(async tx => {
      const [written] = await tx
        .update(invoices)
        .set({
          amountPaidMinor: nextPaid,
          balanceDueMinor: nextBalance,
          status: nextStatus,
          paidAt: nextPaidAt,
          pdfVersion: existing.pdfVersion + 1,
          pdfCacheKey: null,
          updatedAt: new Date(),
        })
        .where(this.invoiceWriteVersion(workspaceId, existing))
        .returning();
      if (!written) throw new BillingError(409, 'INVOICE_CHANGED', 'Invoice changed during this operation. Refresh it and retry.');

      await tx.insert(activityLogs).values({
        workspaceId,
        actorId: opts?.actorId ?? null,
        actorType: opts?.actorId ? 'user' : 'system',
        verb: opts?.activityVerb ?? (deltaAmountPaidMinor >= 0 ? 'recorded payment on invoice' : 'refunded payment on invoice'),
        entityType: 'invoice',
        entityId: invoiceId,
        metadataJson: {
          name: existing.invoiceNumber,
          deltaAmountPaidMinor,
          nextStatus,
          balanceDueMinor: nextBalance,
          ...(opts?.metadata ?? {}),
        },
      });

      return this.mapInvoiceRow(written, existing.items, existing.customerName);
    });
  }
}

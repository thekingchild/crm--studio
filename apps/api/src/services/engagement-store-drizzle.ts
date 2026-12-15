import { governedDiscount, authorizeDocument, checkPublicPricing } from './finance-approvals.js';
import {
  and,
  asc,
  contacts,
  contractRenewalAlerts,
  contracts,
  contractTemplates,
  customers,
  desc,
  documentComments,
  eq,
  gt,
  inArray,
  isNull,
  portalMagicLinks,
  portalSessions,
  portalTicketReplies,
  portalTickets,
  projectDiscussions,
  proposals,
  ne,
  sql,
  proposalTemplates,
  workspaces,
  type ContractRow,
  type DbClient,
  type ProposalRow,
} from '@crm-studio/db';
import {
  formatMoney,
  type ContractDto,
  type ContractRenewalAlertDto,
  type ContractStatus,
  type ContractTemplateDto,
  type DiscountTiming,
  type DiscountType,
  type EngagementCommentDto,
  type EstimateDto,
  type InvoiceDto,
  type MergeFieldContext,
  type PdfTemplateKey,
  type PortalTicketDto,
  type PortalTicketPriority,
  type PortalTicketReplyDto,
  type PortalTicketStatus,
  type ProjectDiscussionDto,
  type ProposalBlock,
  type ProposalDto,
  type ProposalStatus,
  type ProposalTemplateDto,
  type PublicContractPayload,
  type PublicProposalPayload,
} from '@crm-studio/shared';
import { generateOpaqueToken } from '../lib/crypto.js';
import { sanitizeHtml, sanitizeProposalBlocks } from '../lib/sanitize.js';
import type { BillingStore } from './billing-store.js';
import type { CrmStore } from './crm-store.js';
import {
  buildDefaultContractBodyHtml,
  buildDefaultProposalBlocks,
  calculateProposalTotals,
  extractPricingItemsFromBlocks,
  checkedBody,
  resolveRichText,
  computeContractCertificateHash,
  computeContractDocumentHash,
  computeProposalDocumentHash,
  EngagementError,
  formatAddressString,
  formatContractValueForMerge,
  pricingItemsToDocumentLineItems,
  resolveProposalBlocks,
  type AcceptProposalInput,
  type ConvertProposalInput,
  type CountersignContractInput,
  type CreateContractInput,
  type CreateProposalInput,
  type EngagementStore,
  type SignContractInput,
  type StoredPortalMagicLink,
  type StoredPortalSession,
} from './engagement-store.js';
import type { ContractRenderEnvelope, ProposalRenderEnvelope } from './pdf-service.js';
import type { PmStore } from './pm-store.js';

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function addDaysIso(isoDate: string, days: number): string {
  const d = new Date(`${isoDate.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((Date.parse(`${toIso.slice(0, 10)}T00:00:00Z`) - Date.parse(`${fromIso.slice(0, 10)}T00:00:00Z`)) / 86_400_000);
}

function makeProjectKey(title: string): string {
  const clean = title.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return (clean.slice(0, 5) || 'PRJ').padEnd(3, 'X');
}

export class DrizzleEngagementStore implements EngagementStore {
  constructor(
    private readonly db: DbClient,
    private readonly billingStore: BillingStore,
    private readonly crmStore: CrmStore,
    private readonly pmStore: PmStore,
  ) {}

  private async buildMergeContext(
    workspaceId: string,
    customerId: string,
    doc: { number: string; title: string; date: string; expiryDate?: string; total?: string; startDate?: string; endDate?: string; value?: string },
    preloaded?: {
      workspaceName: string;
      workspaceBrandColor: string;
      branding: Awaited<ReturnType<BillingStore['getBillingBranding']>>;
      customerRow?: typeof customers.$inferSelect;
      primaryContact?: { firstName: string; lastName: string; email: string } | null;
    },
  ): Promise<{
    ctx: MergeFieldContext;
    workspace: { name: string; brandColor: string; logoUrl: string | null; companyAddress: string; taxId: string; footerText: string };
    customer: { companyName: string; code: string; email: string; phone: string; taxId: string; billingAddress: Record<string, string> };
  }> {
    let customer: { companyName: string; code: string; email: string; phone: string; taxId: string; billingAddress: Record<string, string> };
    let primaryContact: { firstName: string; lastName: string; email: string } | null | undefined;
    let workspaceName: string;
    let workspaceBrandColor: string;
    let branding: Awaited<ReturnType<BillingStore['getBillingBranding']>>;

    if (preloaded) {
      const cust = preloaded.customerRow;
      customer = {
        companyName: cust?.companyName ?? 'Client',
        code: cust?.code ?? 'CLI',
        email: cust?.email ?? '',
        phone: cust?.phone ?? '',
        taxId: cust?.taxId ?? '',
        billingAddress: (cust?.billingAddressJson ?? {}) as Record<string, string>,
      };
      primaryContact = preloaded.primaryContact;
      workspaceName = preloaded.workspaceName;
      workspaceBrandColor = preloaded.workspaceBrandColor;
      branding = preloaded.branding;
    } else {
      // Targeted 3-query fetch instead of 14-query pmStore.getBootstrap
      const [detail, fetchedBranding, [wsRow]] = await Promise.all([
        this.crmStore.getCustomer360(workspaceId, customerId),
        this.billingStore.getBillingBranding(workspaceId),
        this.db.select({ name: workspaces.name, brandColor: workspaces.brandColor }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1),
      ]);
      const cust = detail?.customer;
      primaryContact = detail?.contacts.find(c => c.isPrimary) ?? detail?.contacts[0];
      customer = {
        companyName: cust?.companyName ?? 'Client',
        code: cust?.code ?? 'CLI',
        email: cust?.email ?? '',
        phone: cust?.phone ?? '',
        taxId: cust?.taxId ?? '',
        billingAddress: (cust?.billingAddress ?? {}) as Record<string, string>,
      };
      workspaceName = wsRow?.name || 'CRM Studio';
      workspaceBrandColor = wsRow?.brandColor || '#4b5bd6';
      branding = fetchedBranding;
    }

    const workspace = {
      name: workspaceName || 'CRM Studio',
      brandColor: branding.brandColor || workspaceBrandColor || '#4b5bd6',
      logoUrl: branding.logoUrl ?? null,
      companyAddress: branding.companyAddress || '',
      taxId: branding.taxId || '',
      footerText: branding.footerText || 'Thank you for your business.',
    };
    const ctx: MergeFieldContext = {
      customer: {
        companyName: customer.companyName,
        email: customer.email,
        phone: customer.phone,
        address: formatAddressString(customer.billingAddress),
        taxId: customer.taxId,
      },
      contact: primaryContact
        ? { name: `${primaryContact.firstName} ${primaryContact.lastName}`.trim(), email: primaryContact.email }
        : { name: customer.companyName, email: customer.email },
      workspace: { name: workspace.name },
      document: {
        number: doc.number,
        title: doc.title,
        date: doc.date,
        expiryDate: doc.expiryDate ?? '',
        total: doc.total ?? '',
      },
      contract: {
        startDate: doc.startDate ?? '',
        endDate: doc.endDate ?? 'Open-ended',
        value: doc.value ?? '',
      },
    };
    return { ctx, workspace, customer };
  }

  private mapProposal(row: ProposalRow, customerName: string): ProposalDto {
    return {
      id: row.id,
      customerId: row.customerId,
      customerName,
      leadId: row.leadId,
      projectId: row.projectId,
      templateId: row.templateId,
      proposalNumber: row.proposalNumber,
      publicToken: row.publicToken,
      title: row.title,
      status: row.status as ProposalStatus,
      issueDate: row.issueDate,
      expiryDate: row.expiryDate,
      currency: row.currency,
      subtotalMinor: row.subtotalMinor,
      discountType: row.discountType as DiscountType,
      discountValue: row.discountValue,
      discountTiming: row.discountTiming as DiscountTiming,
      discountMinor: row.discountMinor,
      taxTotalMinor: row.taxTotalMinor,
      adjustmentMinor: row.adjustmentMinor,
      totalMinor: row.totalMinor,
      taxBreakdown: row.taxBreakdownJson ?? [],
      notes: row.notes,
      templateKey: row.templateKey as PdfTemplateKey,
      blocks: row.blocksJson ?? [],
      acceptedAt: row.acceptedAt?.toISOString() ?? null,
      acceptedByName: row.acceptedByName,
      acceptedByEmail: row.acceptedByEmail,
      acceptedByTitle: row.acceptedByTitle,
      signatureType: (row.signatureType as 'drawn' | 'typed' | null) ?? null,
      signatureData: row.signatureData,
      acceptedIp: row.acceptedIp,
      acceptedUserAgent: row.acceptedUserAgent,
      documentHash: row.documentHash,
      declinedAt: row.declinedAt?.toISOString() ?? null,
      declineReason: row.declineReason,
      convertedEstimateId: row.convertedEstimateId,
      convertedInvoiceId: row.convertedInvoiceId,
      convertedContractId: row.convertedContractId,
      convertedProjectId: row.convertedProjectId,
      sentAt: row.sentAt?.toISOString() ?? null,
      viewedAt: row.viewedAt?.toISOString() ?? null,
      viewCount: row.viewCount,
      pdfVersion: row.pdfVersion,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private async mapContract(
    row: ContractRow,
    customerName?: string,
    preloaded?: {
      workspaceName: string;
      workspaceBrandColor: string;
      branding: Awaited<ReturnType<BillingStore['getBillingBranding']>>;
      customerRow?: typeof customers.$inferSelect;
      primaryContact?: { firstName: string; lastName: string; email: string } | null;
    },
  ): Promise<ContractDto> {
    const { ctx, customer } = await this.buildMergeContext(
      row.workspaceId,
      row.customerId,
      {
        number: row.contractNumber,
        title: row.title,
        date: row.startDate,
        startDate: row.startDate,
        endDate: row.endDate ?? 'Open-ended',
        value: formatContractValueForMerge(row.valueMinor, row.currency),
      },
      preloaded,
    );
    return {
      id: row.id,
      customerId: row.customerId,
      customerName: customerName ?? customer.companyName,
      projectId: row.projectId,
      sourceProposalId: row.sourceProposalId,
      templateId: row.templateId,
      contractNumber: row.contractNumber,
      publicToken: row.publicToken,
      title: row.title,
      contractType: row.contractType,
      status: row.status as ContractStatus,
      startDate: row.startDate,
      endDate: row.endDate,
      autoRenew: row.autoRenew,
      renewalNoticeDays: row.renewalNoticeDays,
      valueMinor: row.valueMinor,
      currency: row.currency,
      bodyHtml: row.bodyHtml,
      resolvedBodyHtml: contractBody(row, ctx),
      terms: row.terms,
      notes: row.notes,
      documentHash: row.documentHash,
      signedAt: row.signedAt?.toISOString() ?? null,
      signedByName: row.signedByName,
      signedByEmail: row.signedByEmail,
      signedByTitle: row.signedByTitle,
      signatureType: (row.signatureType as 'drawn' | 'typed' | null) ?? null,
      signatureData: row.signatureData,
      signedIp: row.signedIp,
      signedUserAgent: row.signedUserAgent,
      certificateHash: row.certificateHash,
      countersignedByName: row.countersignedByName,
      countersignedByTitle: row.countersignedByTitle,
      countersignedAt: row.countersignedAt?.toISOString() ?? null,
      countersignatureData: row.countersignatureData,
      renewalAlertSentAt: row.renewalAlertSentAt?.toISOString() ?? null,
      sentAt: row.sentAt?.toISOString() ?? null,
      viewedAt: row.viewedAt?.toISOString() ?? null,
      viewCount: row.viewCount,
      pdfVersion: row.pdfVersion,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  // ---- 5.1 Proposal Templates ----

  async listProposalTemplates(workspaceId: string): Promise<ProposalTemplateDto[]> {
    let rows = await this.db.select().from(proposalTemplates).where(eq(proposalTemplates.workspaceId, workspaceId)).orderBy(desc(proposalTemplates.createdAt));

    if (rows.length === 0) {
      const [inserted] = await this.db
        .insert(proposalTemplates)
        .values({
          workspaceId,
          name: 'Agency Project Proposal',
          description: 'Complete visual proposal with cover, executive summary, interactive pricing options, delivery milestones, terms, and e-signature.',
          category: 'Agency & Consulting',
          currency: 'NGN',
          blocksJson: buildDefaultProposalBlocks('NGN'),
        })
        .returning();
      if (inserted) rows = [inserted];
    }

    return rows.map(r => ({
      id: r.id,
      name: r.name,
      description: r.description,
      category: r.category,
      currency: r.currency,
      blocks: r.blocksJson ?? [],
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  async createProposalTemplate(
    workspaceId: string,
    actorId: string | null,
    input: { name: string; description: string; category: string; currency: string; blocks: ProposalBlock[] },
  ): Promise<ProposalTemplateDto> {
    const [r] = await this.db
      .insert(proposalTemplates)
      .values({
        workspaceId,
        name: input.name,
        description: input.description,
        category: input.category,
        currency: input.currency.toUpperCase(),
        blocksJson: sanitizeProposalBlocks(input.blocks),
        createdById: actorId,
      })
      .returning();
    if (!r) throw new EngagementError(500, 'CREATE_FAILED', 'Unable to create proposal template');
    return {
      id: r.id,
      name: r.name,
      description: r.description,
      category: r.category,
      currency: r.currency,
      blocks: r.blocksJson ?? [],
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  async updateProposalTemplate(
    workspaceId: string,
    templateId: string,
    patch: Partial<{ name: string; description: string; category: string; currency: string; blocks: ProposalBlock[] }>,
  ): Promise<ProposalTemplateDto | null> {
    const [r] = await this.db
      .update(proposalTemplates)
      .set({
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        ...(patch.category !== undefined ? { category: patch.category } : {}),
        ...(patch.currency !== undefined ? { currency: patch.currency.toUpperCase() } : {}),
        ...(patch.blocks !== undefined ? { blocksJson: sanitizeProposalBlocks(patch.blocks) } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(proposalTemplates.workspaceId, workspaceId), eq(proposalTemplates.id, templateId)))
      .returning();
    if (!r) return null;
    return {
      id: r.id,
      name: r.name,
      description: r.description,
      category: r.category,
      currency: r.currency,
      blocks: r.blocksJson ?? [],
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  async deleteProposalTemplate(workspaceId: string, templateId: string): Promise<boolean> {
    const del = await this.db
      .delete(proposalTemplates)
      .where(and(eq(proposalTemplates.workspaceId, workspaceId), eq(proposalTemplates.id, templateId)))
      .returning({ id: proposalTemplates.id });
    return del.length > 0;
  }

  // ---- 5.1 Proposals ----

  async listProposals(workspaceId: string, filters?: { customerId?: string; status?: string }): Promise<ProposalDto[]> {
    const conditions = [eq(proposals.workspaceId, workspaceId)];
    if (filters?.customerId) conditions.push(eq(proposals.customerId, filters.customerId));
    if (filters?.status) conditions.push(eq(proposals.status, filters.status));

    const [rows, custRows] = await Promise.all([
      this.db
        .select()
        .from(proposals)
        .where(and(...conditions))
        .orderBy(desc(proposals.createdAt)),
      this.db.select({ id: customers.id, companyName: customers.companyName }).from(customers).where(eq(customers.workspaceId, workspaceId)),
    ]);
    const cMap = new Map(custRows.map(c => [c.id, c.companyName]));
    return rows.map(r => this.mapProposal(r, cMap.get(r.customerId) ?? 'Client'));
  }

  async getProposal(workspaceId: string, proposalId: string): Promise<ProposalDto | null> {
    const [row] = await this.db
      .select()
      .from(proposals)
      .where(and(eq(proposals.workspaceId, workspaceId), eq(proposals.id, proposalId)))
      .limit(1);
    if (!row) return null;
    const [cust] = await this.db.select({ companyName: customers.companyName }).from(customers).where(eq(customers.id, row.customerId)).limit(1);
    return this.mapProposal(row, cust?.companyName ?? 'Client');
  }

  async createProposal(workspaceId: string, actorId: string | null, input: CreateProposalInput): Promise<ProposalDto> {
    const detail = await this.crmStore.getCustomer360(workspaceId, input.customerId);
    if (!detail) throw new EngagementError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');
    const taxRates = await this.billingStore.listTaxRates(workspaceId);
    const currency = (input.currency ?? detail.customer.currency ?? 'NGN').toUpperCase();
    const issueDate = input.issueDate || todayIso();
    const expiryDate = input.expiryDate || addDaysIso(issueDate, 14);
    const discountType = input.discountType ?? 'none';
    const discountValue = input.discountValue ?? 0;
    const discountTiming = input.discountTiming ?? 'before_tax';
    const adjustmentMinor = input.adjustmentMinor ?? 0;
    const safeBlocks = sanitizeProposalBlocks(input.blocks);
    const { pricing, ...totals } = calculateProposalTotals(safeBlocks, taxRates, { discountType, discountValue, discountTiming, adjustmentMinor });
    await authorizeDocument(this.billingStore.finance, workspaceId, actorId, {
      type: 'proposal',
      pricing,
      customerId: input.customerId,
      currency,
      input,
      totals,
      description: input.title,
      resolved: { issueDate, expiryDate },
    });
    const proposalNumber = await this.billingStore.allocateDocumentNumber(workspaceId, 'proposal', {
      clientCode: detail.customer.code,
    });
    const status = input.status ?? 'draft';
    const docHash = computeProposalDocumentHash({
      proposalNumber,
      title: input.title,
      customerId: input.customerId,
      currency,
      totalMinor: totals.totalMinor,
      blocks: safeBlocks,
    });

    const [row] = await this.db
      .insert(proposals)
      .values({
        workspaceId,
        customerId: input.customerId,
        leadId: input.leadId ?? null,
        projectId: input.projectId ?? null,
        templateId: input.templateId ?? null,
        proposalNumber,
        publicToken: generateOpaqueToken(24),
        title: input.title,
        status,
        issueDate,
        expiryDate,
        currency,
        subtotalMinor: totals.subtotalMinor,
        discountType,
        discountValue,
        discountTiming,
        discountMinor: totals.discountMinor,
        taxTotalMinor: totals.taxTotalMinor,
        adjustmentMinor,
        totalMinor: totals.totalMinor,
        taxBreakdownJson: totals.taxBreakdown,
        notes: input.notes ?? '',
        templateKey: input.templateKey ?? 'studio_minimal',
        blocksJson: safeBlocks,
        documentHash: docHash,
        sentAt: status === 'sent' ? new Date() : null,
        createdById: actorId,
      })
      .returning();
    if (!row) throw new EngagementError(500, 'CREATE_FAILED', 'Unable to create proposal');
    return this.mapProposal(row, detail.customer.companyName);
  }

  async updateProposal(workspaceId: string, proposalId: string, patch: Partial<CreateProposalInput>, actorId?: string): Promise<ProposalDto | null> {
    const [existing] = await this.db
      .select()
      .from(proposals)
      .where(and(eq(proposals.workspaceId, workspaceId), eq(proposals.id, proposalId)))
      .limit(1);
    if (!existing) return null;
    if (existing.status === 'accepted' || existing.status === 'converted') {
      throw new EngagementError(409, 'PROPOSAL_LOCKED', 'Accepted or converted proposals cannot be modified');
    }

    const nextBlocks = patch.blocks ? sanitizeProposalBlocks(patch.blocks) : (existing.blocksJson ?? []);
    const nextCurrency = (patch.currency ?? existing.currency).toUpperCase();
    const nextTitle = patch.title ?? existing.title;
    const discountType = (patch.discountType ?? existing.discountType) as DiscountType;
    const discountValue = patch.discountValue ?? existing.discountValue;
    const discountTiming = (patch.discountTiming ?? existing.discountTiming) as DiscountTiming;
    const adjustmentMinor = patch.adjustmentMinor ?? existing.adjustmentMinor;
    const taxRates = await this.billingStore.listTaxRates(workspaceId);
    const { pricing, ...totals } = calculateProposalTotals(nextBlocks, taxRates, { discountType, discountValue, discountTiming, adjustmentMinor });
    await authorizeDocument(this.billingStore.finance, workspaceId, actorId ?? null, {
      type: 'proposal',
      pricing,
      customerId: existing.customerId,
      currency: nextCurrency,
      input: patch,
      totals,
      description: patch.title ?? existing.title,
      prior: existing,
    });
    const documentHash = computeProposalDocumentHash({
      proposalNumber: existing.proposalNumber,
      title: nextTitle,
      customerId: existing.customerId,
      currency: nextCurrency,
      totalMinor: totals.totalMinor,
      blocks: nextBlocks,
    });

    const [updated] = await this.db
      .update(proposals)
      .set({
        title: nextTitle,
        issueDate: patch.issueDate ?? existing.issueDate,
        expiryDate: patch.expiryDate ?? existing.expiryDate,
        currency: nextCurrency,
        discountType,
        discountValue,
        discountTiming,
        adjustmentMinor,
        subtotalMinor: totals.subtotalMinor,
        discountMinor: totals.discountMinor,
        taxTotalMinor: totals.taxTotalMinor,
        totalMinor: totals.totalMinor,
        taxBreakdownJson: totals.taxBreakdown,
        notes: patch.notes ?? existing.notes,
        templateKey: patch.templateKey ?? existing.templateKey,
        projectId: patch.projectId !== undefined ? patch.projectId : existing.projectId,
        blocksJson: nextBlocks,
        documentHash,
        pdfVersion: existing.pdfVersion + 1,
        updatedAt: new Date(),
      })
      .where(and(eq(proposals.id, existing.id), eq(proposals.status, existing.status), eq(proposals.pdfVersion, existing.pdfVersion)))
      .returning();
    if (!updated) throw new EngagementError(409, 'DOCUMENT_CONFLICT', 'The document changed. Refresh it before retrying.');
    const [cust] = await this.db.select({ companyName: customers.companyName }).from(customers).where(eq(customers.id, updated.customerId)).limit(1);
    return this.mapProposal(updated, cust?.companyName ?? 'Client');
  }

  async deleteProposal(workspaceId: string, proposalId: string): Promise<boolean> {
    const del = await this.db
      .delete(proposals)
      .where(and(eq(proposals.workspaceId, workspaceId), eq(proposals.id, proposalId), ne(proposals.status, 'accepted'), ne(proposals.status, 'converted')))
      .returning({ id: proposals.id });
    return del.length > 0;
  }

  async sendProposal(workspaceId: string, proposalId: string, _actorId: string | null): Promise<ProposalDto | null> {
    const [existing] = await this.db
      .select()
      .from(proposals)
      .where(and(eq(proposals.workspaceId, workspaceId), eq(proposals.id, proposalId)))
      .limit(1);
    if (!existing) return null;
    const [updated] = await this.db
      .update(proposals)
      .set({
        status: existing.status === 'draft' ? 'sent' : existing.status,
        sentAt: existing.sentAt ?? new Date(),
        pdfVersion: existing.pdfVersion + 1,
        updatedAt: new Date(),
      })
      .where(and(eq(proposals.id, existing.id), eq(proposals.status, existing.status), eq(proposals.pdfVersion, existing.pdfVersion)))
      .returning();
    if (!updated) throw new EngagementError(409, 'DOCUMENT_CONFLICT', 'The document changed. Refresh it before retrying.');
    const [cust] = await this.db.select({ companyName: customers.companyName }).from(customers).where(eq(customers.id, updated.customerId)).limit(1);
    return this.mapProposal(updated, cust?.companyName ?? 'Client');
  }

  async duplicateProposal(workspaceId: string, proposalId: string, actorId: string | null): Promise<ProposalDto | null> {
    const existing = await this.getProposal(workspaceId, proposalId);
    if (!existing) return null;
    return this.createProposal(workspaceId, actorId, {
      customerId: existing.customerId,
      leadId: existing.leadId,
      projectId: existing.projectId,
      templateId: existing.templateId,
      title: `${existing.title} (Copy)`,
      currency: existing.currency,
      discountType: existing.discountType,
      discountValue: existing.discountValue,
      discountTiming: existing.discountTiming,
      adjustmentMinor: existing.adjustmentMinor,
      notes: existing.notes,
      templateKey: existing.templateKey,
      blocks: existing.blocks,
      status: 'draft',
    });
  }

  async convertProposal(
    workspaceId: string,
    proposalId: string,
    actorId: string | null,
    input: ConvertProposalInput,
  ): Promise<{
    proposal: ProposalDto;
    estimate: EstimateDto | null;
    invoice: InvoiceDto | null;
    contract: ContractDto | null;
    projectId: string | null;
  }> {
    const [existing] = await this.db
      .select()
      .from(proposals)
      .where(and(eq(proposals.workspaceId, workspaceId), eq(proposals.id, proposalId)))
      .limit(1);
    if (!existing) throw new EngagementError(404, 'PROPOSAL_NOT_FOUND', 'Proposal not found');

    const blocks = existing.blocksJson ?? [];
    const lineItems = pricingItemsToDocumentLineItems(blocks);
    let projectId = existing.convertedProjectId ?? existing.projectId ?? null;
    let convertedProjectId = existing.convertedProjectId;
    let convertedEstimateId = existing.convertedEstimateId;
    let convertedInvoiceId = existing.convertedInvoiceId;
    let convertedContractId = existing.convertedContractId;
    let estimate: EstimateDto | null = null;
    let invoice: InvoiceDto | null = null;
    let contract: ContractDto | null = null;

    const needsEstimate = input.createEstimate && !existing.convertedEstimateId;
    const needsInvoice = input.createInvoice && !existing.convertedInvoiceId;
    if (
      (needsEstimate || needsInvoice) &&
      ((needsInvoice && needsEstimate) || (input.createProject && !existing.convertedProjectId)) &&
      (await governedDiscount(this.billingStore.finance, workspaceId, existing, lineItems))
    ) {
      throw new EngagementError(409, 'DISCOUNT_REVIEW', 'Convert one discounted document at a time, separately from project creation.');
    }
    if (input.createProject && !convertedProjectId) {
      const pName = input.projectName?.trim() || existing.title;
      const pKey = (input.projectKey?.trim() || makeProjectKey(pName)).toUpperCase();
      const proj = await this.pmStore.createProject(workspaceId, actorId ?? 'system', {
        name: pName,
        key: pKey,
        description: `Created from proposal ${existing.proposalNumber}: ${existing.title}`,
        icon: 'folder-kanban',
        color: 'indigo',
        status: 'active',
        billingType: 'fixed_rate',
        fixedRateMinor: existing.totalMinor,
        customerId: existing.customerId,
        isPrivate: false,
      });
      projectId = proj.id;
      convertedProjectId = proj.id;
      for (const blk of blocks) {
        if (blk.type === 'milestones') {
          for (const ms of blk.items) {
            await this.pmStore.createMilestone(workspaceId, proj.id, { name: ms.title, dueDate: ms.dueDate ?? null });
          }
        }
      }
    }

    if (input.createEstimate && !convertedEstimateId) {
      estimate = await this.billingStore.createEstimate(workspaceId, actorId, {
        conversionSource: { id: existing.id, pdfVersion: existing.pdfVersion },
        customerId: existing.customerId,
        projectId,
        currency: existing.currency,
        discountType: existing.discountType as DiscountType,
        discountValue: existing.discountValue,
        discountTiming: existing.discountTiming as DiscountTiming,
        adjustmentMinor: existing.adjustmentMinor,
        notes: `Converted from Proposal ${existing.proposalNumber}`,
        templateKey: existing.templateKey as PdfTemplateKey,
        items:
          lineItems.length > 0
            ? lineItems
            : [
                {
                  name: existing.title,
                  description: `Scope from ${existing.proposalNumber}`,
                  quantity: 1,
                  unit: 'package',
                  unitPriceMinor: existing.totalMinor,
                  discountBps: 0,
                  taxRateIds: [],
                  isOptional: false,
                  isSelected: true,
                },
              ],
        status: 'sent',
      });
      convertedEstimateId = estimate.id;
    }

    if (input.createInvoice && !convertedInvoiceId) {
      const issueDate = todayIso();
      invoice = await this.billingStore.createInvoice(workspaceId, actorId, {
        conversionSource: { id: existing.id, pdfVersion: existing.pdfVersion },
        customerId: existing.customerId,
        projectId,
        issueDate,
        dueDate: addDaysIso(issueDate, input.invoiceDueDays ?? 14),
        currency: existing.currency,
        discountType: existing.discountType as DiscountType,
        discountValue: existing.discountValue,
        discountTiming: existing.discountTiming as DiscountTiming,
        adjustmentMinor: existing.adjustmentMinor,
        notes: `Generated from Proposal ${existing.proposalNumber}`,
        templateKey: existing.templateKey as PdfTemplateKey,
        items:
          lineItems.length > 0
            ? lineItems
            : [
                {
                  name: existing.title,
                  description: `Scope from ${existing.proposalNumber}`,
                  quantity: 1,
                  unit: 'package',
                  unitPriceMinor: existing.totalMinor,
                  discountBps: 0,
                  taxRateIds: [],
                  isOptional: false,
                  isSelected: true,
                },
              ],
        status: 'sent',
      });
      convertedInvoiceId = invoice.id;
    }

    if (input.createContract && !convertedContractId) {
      const startDate = input.contractStartDate || todayIso();
      const endDate = input.contractEndDate ?? addDaysIso(startDate, 365);
      const termsBlock = blocks.find(b => b.type === 'terms');
      contract = await this.createContract(workspaceId, actorId, {
        customerId: existing.customerId,
        projectId,
        sourceProposalId: existing.id,
        title: input.contractTitle?.trim() || `${existing.title} — Service Agreement`,
        contractType: 'Statement of Work',
        startDate,
        endDate,
        autoRenew: false,
        renewalNoticeDays: 30,
        valueMinor: existing.totalMinor,
        currency: existing.currency,
        bodyHtml:
          buildDefaultContractBodyHtml() + (termsBlock && termsBlock.type === 'terms' ? `<h2>5. Proposal Scope &amp; Terms</h2>${termsBlock.html}` : ''),
        terms: `Converted from accepted Proposal ${existing.proposalNumber}.`,
        status: 'sent',
      });
      convertedContractId = contract.id;
    }

    const [updated] = await this.db
      .update(proposals)
      .set({
        projectId,
        convertedProjectId,
        convertedEstimateId,
        convertedInvoiceId,
        convertedContractId,
        status: convertedEstimateId || convertedInvoiceId || convertedContractId || convertedProjectId ? 'converted' : existing.status,
        pdfVersion: existing.pdfVersion + 1,
        updatedAt: new Date(),
      })
      .where(eq(proposals.id, existing.id))
      .returning();

    const [cust] = await this.db.select({ companyName: customers.companyName }).from(customers).where(eq(customers.id, existing.customerId)).limit(1);
    return {
      proposal: this.mapProposal(updated ?? existing, cust?.companyName ?? 'Client'),
      estimate,
      invoice,
      contract,
      projectId,
    };
  }

  async getPublicProposal(token: string, appUrl: string, trackView = true): Promise<PublicProposalPayload | null> {
    const [row] = await this.db.select().from(proposals).where(eq(proposals.publicToken, token)).limit(1);
    if (!row) return null;
    let current = row;
    if (trackView) {
      const [upd] = await this.db
        .update(proposals)
        .set({
          viewCount: sql`${proposals.viewCount} + 1`,
          viewedAt: new Date(),
          status: sql`case when ${proposals.status} = 'sent' then 'viewed' else ${proposals.status} end`,
        })
        .where(and(eq(proposals.id, row.id), eq(proposals.publicToken, token)))
        .returning();
      if (upd) current = upd;
    }
    const { ctx, workspace, customer } = await this.buildMergeContext(current.workspaceId, current.customerId, {
      number: current.proposalNumber,
      title: current.title,
      date: current.issueDate,
      expiryDate: current.expiryDate,
      total: formatMoney(current.totalMinor, current.currency),
    });
    const taxRates = await this.billingStore.listTaxRates(current.workspaceId);
    const comments = await this.listEngagementComments(current.workspaceId, 'proposal', current.id);
    return {
      proposal: this.mapProposal(current, customer.companyName),
      resolvedBlocks: resolveProposalBlocks(current.blocksJson ?? [], ctx),
      workspace: {
        name: workspace.name,
        brandColor: workspace.brandColor,
        logoUrl: workspace.logoUrl,
        companyAddress: workspace.companyAddress,
        footerText: workspace.footerText,
      },
      customer: {
        companyName: customer.companyName,
        email: customer.email,
        phone: customer.phone,
        billingAddress: customer.billingAddress,
      },
      taxRates: taxRates.map(t => ({ id: t.id, name: t.name, rateBps: t.rateBps, taxType: t.taxType })),
      comments,
      pdfUrl: `${appUrl.replace(/\/$/, '')}/api/v1/public/proposal/${current.publicToken}/pdf`,
      htmlUrl: `${appUrl.replace(/\/$/, '')}/api/v1/public/proposal/${current.publicToken}/html`,
    };
  }

  async acceptPublicProposal(token: string, input: AcceptProposalInput): Promise<ProposalDto | null> {
    const [row] = await this.db.select().from(proposals).where(eq(proposals.publicToken, token)).limit(1);
    if (!row) return null;
    if (row.pdfVersion !== input.documentVersion) {
      throw new EngagementError(409, 'DOCUMENT_CONFLICT', 'The document changed. Refresh and review the current version before responding.');
    }
    if (row.status === 'accepted' || row.status === 'converted') {
      throw new EngagementError(409, 'ALREADY_ACCEPTED', 'This proposal has already been accepted');
    }
    if (row.status === 'declined') {
      throw new EngagementError(409, 'PROPOSAL_DECLINED', 'This proposal was previously declined');
    }

    let nextBlocks = row.blocksJson ?? [];
    let subtotalMinor = row.subtotalMinor;
    let discountMinor = row.discountMinor;
    let taxTotalMinor = row.taxTotalMinor;
    let totalMinor = row.totalMinor;
    let taxBreakdown = row.taxBreakdownJson ?? [];

    if (input.selectedPricingSelections && input.selectedPricingSelections.length > 0) {
      const selMap = new Map(input.selectedPricingSelections.map(s => [`${s.blockId}:${s.itemId}`, s]));
      nextBlocks = nextBlocks.map(blk => {
        if (blk.type !== 'pricing_table') return blk;
        return {
          ...blk,
          items: blk.items.map(item => {
            const sel = selMap.get(`${blk.id}:${item.id}`);
            if (!sel) return item;
            const nextSelected = item.isOptional ? sel.isSelected : true;
            const minQ = item.minQuantity ?? 1;
            const maxQ = item.maxQuantity ?? 1000;
            const nextQty = item.allowQuantityChange || blk.allowQuantityEdit ? Math.min(maxQ, Math.max(minQ, sel.quantity)) : item.quantity;
            return { ...item, isSelected: nextSelected, quantity: nextQty };
          }),
        };
      });
      const taxRates = await this.billingStore.listTaxRates(row.workspaceId);
      const totals = calculateProposalTotals(nextBlocks, taxRates, {
        discountType: row.discountType as DiscountType,
        discountValue: row.discountValue,
        discountTiming: row.discountTiming as DiscountTiming,
        adjustmentMinor: row.adjustmentMinor,
      });
      await checkPublicPricing(
        this.billingStore.finance,
        row,
        extractPricingItemsFromBlocks(row.blocksJson ?? []),
        extractPricingItemsFromBlocks(nextBlocks),
        totals,
      );
      subtotalMinor = totals.subtotalMinor;
      discountMinor = totals.discountMinor;
      taxTotalMinor = totals.taxTotalMinor;
      totalMinor = totals.totalMinor;
      taxBreakdown = totals.taxBreakdown;
    }

    const docHash = computeProposalDocumentHash({
      proposalNumber: row.proposalNumber,
      title: row.title,
      customerId: row.customerId,
      currency: row.currency,
      totalMinor,
      blocks: nextBlocks,
    });

    const [updated] = await this.db
      .update(proposals)
      .set({
        status: 'accepted',
        blocksJson: nextBlocks,
        subtotalMinor,
        discountMinor,
        taxTotalMinor,
        totalMinor,
        taxBreakdownJson: taxBreakdown,
        acceptedAt: new Date(),
        acceptedByName: input.signerName,
        acceptedByEmail: input.signerEmail,
        acceptedByTitle: input.signerTitle ?? '',
        signatureType: input.signatureType ?? 'typed',
        signatureData: input.signatureData,
        acceptedIp: input.ipAddress ?? null,
        acceptedUserAgent: input.userAgent ?? null,
        documentHash: docHash,
        pdfVersion: row.pdfVersion + 1,
        updatedAt: new Date(),
      })
      .where(and(eq(proposals.id, row.id), eq(proposals.status, row.status), eq(proposals.pdfVersion, row.pdfVersion)))
      .returning();

    if (!updated) throw new EngagementError(409, 'DOCUMENT_CONFLICT', 'The proposal changed. Refresh it before retrying.');
    const [cust] = await this.db.select({ companyName: customers.companyName }).from(customers).where(eq(customers.id, row.customerId)).limit(1);
    return this.mapProposal(updated, cust?.companyName ?? 'Client');
  }

  async declinePublicProposal(token: string, reason: string, documentVersion: number): Promise<ProposalDto | null> {
    const [row] = await this.db.select().from(proposals).where(eq(proposals.publicToken, token)).limit(1);
    if (!row) return null;
    if (row.pdfVersion !== documentVersion) {
      throw new EngagementError(409, 'DOCUMENT_CONFLICT', 'The document changed. Refresh and review the current version before responding.');
    }
    if (row.status === 'accepted' || row.status === 'converted') {
      throw new EngagementError(409, 'ALREADY_ACCEPTED', 'Accepted proposals cannot be declined');
    }
    const [updated] = await this.db
      .update(proposals)
      .set({
        status: 'declined',
        declinedAt: new Date(),
        declineReason: reason,
        pdfVersion: row.pdfVersion + 1,
        updatedAt: new Date(),
      })
      .where(and(eq(proposals.id, row.id), eq(proposals.status, row.status), eq(proposals.pdfVersion, row.pdfVersion)))
      .returning();
    if (!updated) throw new EngagementError(409, 'DOCUMENT_CONFLICT', 'The proposal changed. Refresh it before retrying.');
    const [cust] = await this.db.select({ companyName: customers.companyName }).from(customers).where(eq(customers.id, row.customerId)).limit(1);
    return this.mapProposal(updated, cust?.companyName ?? 'Client');
  }

  async addPublicProposalComment(token: string, input: { authorName: string; authorEmail: string; body: string }): Promise<EngagementCommentDto | null> {
    const [row] = await this.db.select().from(proposals).where(eq(proposals.publicToken, token)).limit(1);
    if (!row) return null;
    const [c] = await this.db
      .insert(documentComments)
      .values({
        workspaceId: row.workspaceId,
        documentType: 'proposal',
        documentId: row.id,
        authorType: 'client',
        authorName: input.authorName,
        authorEmail: input.authorEmail,
        body: input.body,
      })
      .returning();
    if (!c) return null;
    return {
      id: c.id,
      authorType: c.authorType as 'staff' | 'client',
      authorName: c.authorName,
      authorEmail: c.authorEmail,
      body: c.body,
      createdAt: c.createdAt.toISOString(),
    };
  }

  async listEngagementComments(workspaceId: string, docType: 'proposal' | 'contract', documentId: string): Promise<EngagementCommentDto[]> {
    const rows = await this.db
      .select()
      .from(documentComments)
      .where(and(eq(documentComments.workspaceId, workspaceId), eq(documentComments.documentType, docType), eq(documentComments.documentId, documentId)))
      .orderBy(asc(documentComments.createdAt));
    return rows.map(c => ({
      id: c.id,
      authorType: c.authorType as 'staff' | 'client',
      authorName: c.authorName,
      authorEmail: c.authorEmail,
      body: c.body,
      createdAt: c.createdAt.toISOString(),
    }));
  }

  private async buildProposalEnvelope(row: ProposalRow, appUrl: string): Promise<ProposalRenderEnvelope> {
    const branding = await this.billingStore.getBillingBranding(row.workspaceId);
    const { ctx, workspace, customer } = await this.buildMergeContext(row.workspaceId, row.customerId, {
      number: row.proposalNumber,
      title: row.title,
      date: row.issueDate,
      expiryDate: row.expiryDate,
      total: formatMoney(row.totalMinor, row.currency),
    });
    return {
      workspaceId: row.workspaceId,
      proposalId: row.id,
      proposalNumber: row.proposalNumber,
      pdfVersion: row.pdfVersion,
      paperSize: branding.paperSize,
      renderInput: {
        paperSize: branding.paperSize,
        proposalNumber: row.proposalNumber,
        title: row.title,
        status: row.status,
        issueDate: row.issueDate,
        expiryDate: row.expiryDate,
        currency: row.currency,
        publicUrl: `${appUrl.replace(/\/$/, '')}/p/proposal/${row.publicToken}`,
        workspace,
        customer,
        blocks: resolveProposalBlocks(row.blocksJson ?? [], ctx),
        subtotalMinor: row.subtotalMinor,
        discountMinor: row.discountMinor,
        taxTotalMinor: row.taxTotalMinor,
        adjustmentMinor: row.adjustmentMinor,
        totalMinor: row.totalMinor,
        taxBreakdown: row.taxBreakdownJson ?? [],
        signature:
          row.acceptedAt && row.acceptedByName && row.signatureData
            ? {
                name: row.acceptedByName,
                email: row.acceptedByEmail ?? undefined,
                title: row.acceptedByTitle ?? undefined,
                signedAt: row.acceptedAt.toISOString(),
                signatureType: (row.signatureType as 'drawn' | 'typed' | null) ?? 'typed',
                signatureData: row.signatureData,
                ipAddress: row.acceptedIp,
                documentHash: row.documentHash,
              }
            : null,
      },
    };
  }

  async getProposalRenderEnvelope(workspaceId: string, proposalId: string, appUrl: string): Promise<ProposalRenderEnvelope | null> {
    const [row] = await this.db
      .select()
      .from(proposals)
      .where(and(eq(proposals.workspaceId, workspaceId), eq(proposals.id, proposalId)))
      .limit(1);
    if (!row) return null;
    return this.buildProposalEnvelope(row, appUrl);
  }

  async getPublicProposalRenderEnvelope(token: string, appUrl: string): Promise<ProposalRenderEnvelope | null> {
    const [row] = await this.db.select().from(proposals).where(eq(proposals.publicToken, token)).limit(1);
    if (!row) return null;
    return this.buildProposalEnvelope(row, appUrl);
  }

  // ---- 5.2 Contract Templates & Contracts ----

  async listContractTemplates(workspaceId: string): Promise<ContractTemplateDto[]> {
    let rows = await this.db.select().from(contractTemplates).where(eq(contractTemplates.workspaceId, workspaceId)).orderBy(desc(contractTemplates.createdAt));

    if (rows.length === 0) {
      const [inserted] = await this.db
        .insert(contractTemplates)
        .values({
          workspaceId,
          name: 'Standard Master Services Agreement',
          contractType: 'Master Services Agreement',
          description: 'Ready-to-sign MSA template with merge fields for client, dates, and contract value.',
          bodyHtml: buildDefaultContractBodyHtml(),
          defaultTerms: 'All notices shall be delivered in writing. Electronic signatures carry full legal weight.',
          defaultRenewalNoticeDays: 30,
        })
        .returning();
      if (inserted) rows = [inserted];
    }

    return rows.map(r => ({
      id: r.id,
      name: r.name,
      contractType: r.contractType,
      description: r.description,
      bodyHtml: r.bodyHtml,
      defaultTerms: r.defaultTerms,
      defaultRenewalNoticeDays: r.defaultRenewalNoticeDays,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  async createContractTemplate(
    workspaceId: string,
    actorId: string | null,
    input: { name: string; contractType: string; description: string; bodyHtml: string; defaultTerms: string; defaultRenewalNoticeDays: number },
  ): Promise<ContractTemplateDto> {
    const [r] = await this.db
      .insert(contractTemplates)
      .values({ workspaceId, ...input, bodyHtml: sanitizeHtml(input.bodyHtml), createdById: actorId })
      .returning();
    if (!r) throw new EngagementError(500, 'CREATE_FAILED', 'Unable to create contract template');
    return {
      id: r.id,
      name: r.name,
      contractType: r.contractType,
      description: r.description,
      bodyHtml: r.bodyHtml,
      defaultTerms: r.defaultTerms,
      defaultRenewalNoticeDays: r.defaultRenewalNoticeDays,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  async updateContractTemplate(
    workspaceId: string,
    templateId: string,
    patch: Partial<{ name: string; contractType: string; description: string; bodyHtml: string; defaultTerms: string; defaultRenewalNoticeDays: number }>,
  ): Promise<ContractTemplateDto | null> {
    const [r] = await this.db
      .update(contractTemplates)
      .set({ ...patch, ...(patch.bodyHtml !== undefined ? { bodyHtml: sanitizeHtml(patch.bodyHtml) } : {}), updatedAt: new Date() })
      .where(and(eq(contractTemplates.workspaceId, workspaceId), eq(contractTemplates.id, templateId)))
      .returning();
    if (!r) return null;
    return {
      id: r.id,
      name: r.name,
      contractType: r.contractType,
      description: r.description,
      bodyHtml: r.bodyHtml,
      defaultTerms: r.defaultTerms,
      defaultRenewalNoticeDays: r.defaultRenewalNoticeDays,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  async deleteContractTemplate(workspaceId: string, templateId: string): Promise<boolean> {
    const del = await this.db
      .delete(contractTemplates)
      .where(and(eq(contractTemplates.workspaceId, workspaceId), eq(contractTemplates.id, templateId)))
      .returning({ id: contractTemplates.id });
    return del.length > 0;
  }

  async listContracts(workspaceId: string, filters?: { customerId?: string; status?: string }): Promise<ContractDto[]> {
    const conditions = [eq(contracts.workspaceId, workspaceId)];
    if (filters?.customerId) conditions.push(eq(contracts.customerId, filters.customerId));
    if (filters?.status) conditions.push(eq(contracts.status, filters.status));

    const [rows, custRows, contactRows, [wsRow], branding] = await Promise.all([
      this.db
        .select()
        .from(contracts)
        .where(and(...conditions))
        .orderBy(desc(contracts.createdAt)),
      this.db.select().from(customers).where(eq(customers.workspaceId, workspaceId)),
      this.db.select().from(contacts).where(eq(contacts.workspaceId, workspaceId)).orderBy(desc(contacts.isPrimary), asc(contacts.firstName)),
      this.db.select({ name: workspaces.name, brandColor: workspaces.brandColor }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1),
      this.billingStore.getBillingBranding(workspaceId),
    ]);
    const custMap = new Map(custRows.map(c => [c.id, c]));
    const primaryContactMap = new Map<string, { firstName: string; lastName: string; email: string }>();
    for (const ct of contactRows) {
      if (!primaryContactMap.has(ct.customerId)) {
        primaryContactMap.set(ct.customerId, { firstName: ct.firstName, lastName: ct.lastName, email: ct.email });
      }
    }
    const workspaceName = wsRow?.name || 'CRM Studio';
    const workspaceBrandColor = wsRow?.brandColor || '#4b5bd6';

    return Promise.all(
      rows.map(r => {
        const custRow = custMap.get(r.customerId);
        return this.mapContract(r, custRow?.companyName ?? 'Client', {
          workspaceName,
          workspaceBrandColor,
          branding,
          customerRow: custRow,
          primaryContact: primaryContactMap.get(r.customerId) ?? null,
        });
      }),
    );
  }

  async getContract(workspaceId: string, contractId: string): Promise<ContractDto | null> {
    const [row] = await this.db
      .select()
      .from(contracts)
      .where(and(eq(contracts.workspaceId, workspaceId), eq(contracts.id, contractId)))
      .limit(1);
    if (!row) return null;
    return this.mapContract(row);
  }

  async createContract(workspaceId: string, actorId: string | null, input: CreateContractInput): Promise<ContractDto> {
    const detail = await this.crmStore.getCustomer360(workspaceId, input.customerId);
    if (!detail) throw new EngagementError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');
    const currency = (input.currency ?? detail.customer.currency ?? 'NGN').toUpperCase();
    const contractNumber = await this.billingStore.allocateDocumentNumber(workspaceId, 'contract', {
      clientCode: detail.customer.code,
    });
    const valueMinor = input.valueMinor ?? 0;
    const endDate = input.endDate ?? null;
    const { ctx } = await this.buildMergeContext(workspaceId, input.customerId, {
      number: contractNumber,
      title: input.title,
      date: input.startDate,
      startDate: input.startDate,
      endDate: endDate ?? 'Open-ended',
      value: formatContractValueForMerge(valueMinor, currency),
    });
    const safeBodyHtml = sanitizeHtml(input.bodyHtml);
    const resolvedBodyHtml = resolveRichText(safeBodyHtml, ctx);
    const terms = input.terms ?? '';
    const contractType = input.contractType ?? 'Master Services Agreement';
    const documentHash = computeContractDocumentHash({
      contractNumber,
      title: input.title,
      contractType,
      customerId: input.customerId,
      startDate: input.startDate,
      endDate,
      valueMinor,
      currency,
      resolvedBodyHtml,
      terms,
    });
    const status = input.status ?? 'draft';

    const [row] = await this.db
      .insert(contracts)
      .values({
        workspaceId,
        customerId: input.customerId,
        projectId: input.projectId ?? null,
        sourceProposalId: input.sourceProposalId ?? null,
        templateId: input.templateId ?? null,
        contractNumber,
        publicToken: generateOpaqueToken(24),
        title: input.title,
        contractType,
        status,
        startDate: input.startDate,
        endDate,
        autoRenew: input.autoRenew ?? false,
        renewalNoticeDays: input.renewalNoticeDays ?? 30,
        valueMinor,
        currency,
        bodyHtml: safeBodyHtml,
        terms,
        notes: input.notes ?? '',
        documentHash,
        sentAt: status === 'sent' ? new Date() : null,
        createdById: actorId,
      })
      .returning();
    if (!row) throw new EngagementError(500, 'CREATE_FAILED', 'Unable to create contract');
    return this.mapContract(row, detail.customer.companyName);
  }

  async updateContract(workspaceId: string, contractId: string, patch: Partial<CreateContractInput>): Promise<ContractDto | null> {
    const [existing] = await this.db
      .select()
      .from(contracts)
      .where(and(eq(contracts.workspaceId, workspaceId), eq(contracts.id, contractId)))
      .limit(1);
    if (!existing) return null;
    if (existing.signedAt || existing.countersignedAt) {
      throw new EngagementError(409, 'CONTRACT_SIGNED', 'Signed contracts are immutable for legal audit integrity');
    }

    const nextTitle = patch.title ?? existing.title;
    const nextType = patch.contractType ?? existing.contractType;
    const nextStart = patch.startDate ?? existing.startDate;
    const nextEnd = patch.endDate !== undefined ? patch.endDate : existing.endDate;
    const nextValue = patch.valueMinor ?? existing.valueMinor;
    const nextCurrency = (patch.currency ?? existing.currency).toUpperCase();
    const nextBody = patch.bodyHtml !== undefined ? sanitizeHtml(patch.bodyHtml) : existing.bodyHtml;
    const nextTerms = patch.terms ?? existing.terms;

    const { ctx } = await this.buildMergeContext(workspaceId, existing.customerId, {
      number: existing.contractNumber,
      title: nextTitle,
      date: nextStart,
      startDate: nextStart,
      endDate: nextEnd ?? 'Open-ended',
      value: formatContractValueForMerge(nextValue, nextCurrency),
    });
    const resolvedBodyHtml = resolveRichText(nextBody, ctx);
    const documentHash = computeContractDocumentHash({
      contractNumber: existing.contractNumber,
      title: nextTitle,
      contractType: nextType,
      customerId: existing.customerId,
      startDate: nextStart,
      endDate: nextEnd,
      valueMinor: nextValue,
      currency: nextCurrency,
      resolvedBodyHtml,
      terms: nextTerms,
    });

    const [updated] = await this.db
      .update(contracts)
      .set({
        title: nextTitle,
        contractType: nextType,
        startDate: nextStart,
        endDate: nextEnd,
        autoRenew: patch.autoRenew ?? existing.autoRenew,
        renewalNoticeDays: patch.renewalNoticeDays ?? existing.renewalNoticeDays,
        valueMinor: nextValue,
        currency: nextCurrency,
        bodyHtml: nextBody,
        terms: nextTerms,
        notes: patch.notes ?? existing.notes,
        projectId: patch.projectId !== undefined ? patch.projectId : existing.projectId,
        documentHash,
        pdfVersion: existing.pdfVersion + 1,
        updatedAt: new Date(),
      })
      .where(and(eq(contracts.id, existing.id), eq(contracts.status, existing.status), eq(contracts.pdfVersion, existing.pdfVersion)))
      .returning();
    if (!updated) throw new EngagementError(409, 'DOCUMENT_CONFLICT', 'The document changed. Refresh it before retrying.');
    return this.mapContract(updated);
  }

  async deleteContract(workspaceId: string, contractId: string): Promise<boolean> {
    const del = await this.db
      .delete(contracts)
      .where(and(eq(contracts.workspaceId, workspaceId), eq(contracts.id, contractId), isNull(contracts.signedAt), isNull(contracts.countersignedAt)))
      .returning({ id: contracts.id });
    return del.length > 0;
  }

  async sendContract(workspaceId: string, contractId: string, _actorId: string | null): Promise<ContractDto | null> {
    const [existing] = await this.db
      .select()
      .from(contracts)
      .where(and(eq(contracts.workspaceId, workspaceId), eq(contracts.id, contractId)))
      .limit(1);
    if (!existing) return null;
    const [updated] = await this.db
      .update(contracts)
      .set({
        status: existing.status === 'draft' ? 'sent' : existing.status,
        sentAt: existing.sentAt ?? new Date(),
        pdfVersion: existing.pdfVersion + 1,
        updatedAt: new Date(),
      })
      .where(and(eq(contracts.id, existing.id), eq(contracts.status, existing.status), eq(contracts.pdfVersion, existing.pdfVersion)))
      .returning();
    if (!updated) throw new EngagementError(409, 'DOCUMENT_CONFLICT', 'The document changed. Refresh it before retrying.');
    return this.mapContract(updated);
  }

  async countersignContract(workspaceId: string, contractId: string, _actorId: string | null, input: CountersignContractInput): Promise<ContractDto | null> {
    const [existing] = await this.db
      .select()
      .from(contracts)
      .where(and(eq(contracts.workspaceId, workspaceId), eq(contracts.id, contractId)))
      .limit(1);
    if (!existing) return null;
    if (existing.countersignedAt || ['expired', 'terminated'].includes(existing.status)) {
      throw new EngagementError(409, 'CONTRACT_CLOSED', 'The contract is already countersigned or closed.');
    }
    const [updated] = await this.db
      .update(contracts)
      .set({
        bodyHtml: checkedBody(await this.mapContract(existing)),
        countersignedByName: input.signerName,
        countersignedByTitle: input.signerTitle ?? 'Authorized Representative',
        countersignedAt: new Date(),
        countersignatureData: input.signatureData,
        status: existing.signedAt && existing.status === 'signed' ? 'active' : existing.status,
        pdfVersion: existing.pdfVersion + 1,
        updatedAt: new Date(),
      })
      .where(and(eq(contracts.id, existing.id), eq(contracts.status, existing.status), eq(contracts.pdfVersion, existing.pdfVersion)))
      .returning();
    if (!updated) throw new EngagementError(409, 'DOCUMENT_CONFLICT', 'The document changed. Refresh it before retrying.');
    return this.mapContract(updated);
  }

  async terminateContract(workspaceId: string, contractId: string, _actorId: string | null): Promise<ContractDto | null> {
    const [existing] = await this.db
      .select()
      .from(contracts)
      .where(and(eq(contracts.workspaceId, workspaceId), eq(contracts.id, contractId)))
      .limit(1);
    if (!existing) return null;
    const [updated] = await this.db
      .update(contracts)
      .set({ status: 'terminated', pdfVersion: existing.pdfVersion + 1, updatedAt: new Date() })
      .where(and(eq(contracts.id, existing.id), eq(contracts.status, existing.status), eq(contracts.pdfVersion, existing.pdfVersion)))
      .returning();
    if (!updated) throw new EngagementError(409, 'DOCUMENT_CONFLICT', 'The document changed. Refresh it before retrying.');
    return this.mapContract(updated);
  }

  async checkContractRenewals(
    workspaceId?: string,
    asOfDate?: string,
  ): Promise<{ expiring: ContractDto[]; expired: ContractDto[]; alerts: ContractRenewalAlertDto[] }> {
    const today = asOfDate || todayIso();
    const conditions = [inArray(contracts.status, ['signed', 'active', 'expiring_soon'])];
    if (workspaceId) conditions.push(eq(contracts.workspaceId, workspaceId));
    const rows = await this.db
      .select()
      .from(contracts)
      .where(and(...conditions));

    const expiring: ContractDto[] = [];
    const expired: ContractDto[] = [];
    const alerts: ContractRenewalAlertDto[] = [];

    for (const row of rows) {
      if (!row.endDate) continue;
      const remaining = daysBetween(today, row.endDate);
      if (remaining < 0) {
        const [upd] = await this.db
          .update(contracts)
          .set({ status: 'expired', updatedAt: new Date() })
          .where(and(eq(contracts.id, row.id), eq(contracts.status, row.status), eq(contracts.pdfVersion, row.pdfVersion)))
          .returning();
        if (upd) expired.push(await this.mapContract(upd));
      } else if (remaining <= row.renewalNoticeDays) {
        const [upd] = await this.db
          .update(contracts)
          .set({ status: 'expiring_soon', renewalAlertSentAt: new Date(), updatedAt: new Date() })
          .where(and(eq(contracts.id, row.id), eq(contracts.status, row.status), eq(contracts.pdfVersion, row.pdfVersion)))
          .returning();
        if (!upd) continue;
        expiring.push(await this.mapContract(upd));

        const existingAlert = await this.db
          .select()
          .from(contractRenewalAlerts)
          .where(and(eq(contractRenewalAlerts.contractId, row.id), inArray(contractRenewalAlerts.status, ['queued', 'sent'])))
          .limit(1);
        if (existingAlert.length === 0) {
          const [inserted] = await this.db
            .insert(contractRenewalAlerts)
            .values({
              workspaceId: row.workspaceId,
              contractId: row.id,
              daysBeforeExpiry: remaining,
              status: 'queued',
              message: `Renewal notice: Contract ${row.contractNumber} ("${row.title}") ends on ${row.endDate} (${remaining} day(s) remaining).`,
              scheduledAt: new Date(),
            })
            .returning();
          if (inserted) {
            alerts.push({
              id: inserted.id,
              contractId: row.id,
              contractNumber: row.contractNumber,
              contractTitle: row.title,
              daysBeforeExpiry: inserted.daysBeforeExpiry,
              status: inserted.status as 'queued' | 'sent' | 'dismissed',
              message: inserted.message,
              scheduledAt: inserted.scheduledAt.toISOString(),
              sentAt: inserted.sentAt?.toISOString() ?? null,
            });
          }
        }
      }
    }

    return { expiring, expired, alerts };
  }

  async listContractRenewalAlerts(workspaceId: string, contractId?: string): Promise<ContractRenewalAlertDto[]> {
    const conditions = [eq(contractRenewalAlerts.workspaceId, workspaceId)];
    if (contractId) conditions.push(eq(contractRenewalAlerts.contractId, contractId));
    const [alertRows, contractRows] = await Promise.all([
      this.db
        .select()
        .from(contractRenewalAlerts)
        .where(and(...conditions))
        .orderBy(desc(contractRenewalAlerts.scheduledAt)),
      this.db
        .select({ id: contracts.id, contractNumber: contracts.contractNumber, title: contracts.title })
        .from(contracts)
        .where(eq(contracts.workspaceId, workspaceId)),
    ]);
    const cMap = new Map(contractRows.map(c => [c.id, c]));
    return alertRows.map(a => ({
      id: a.id,
      contractId: a.contractId,
      contractNumber: cMap.get(a.contractId)?.contractNumber ?? '',
      contractTitle: cMap.get(a.contractId)?.title ?? '',
      daysBeforeExpiry: a.daysBeforeExpiry,
      status: a.status as 'queued' | 'sent' | 'dismissed',
      message: a.message,
      scheduledAt: a.scheduledAt.toISOString(),
      sentAt: a.sentAt?.toISOString() ?? null,
    }));
  }

  async getPublicContract(token: string, appUrl: string, trackView = true): Promise<PublicContractPayload | null> {
    const [row] = await this.db.select().from(contracts).where(eq(contracts.publicToken, token)).limit(1);
    if (!row) return null;
    let current = row;
    if (trackView) {
      const [upd] = await this.db
        .update(contracts)
        .set({
          viewCount: sql`${contracts.viewCount} + 1`,
          viewedAt: new Date(),
          status: sql`case when ${contracts.status} = 'sent' then 'viewed' else ${contracts.status} end`,
        })
        .where(and(eq(contracts.id, row.id), eq(contracts.publicToken, token)))
        .returning();
      if (upd) current = upd;
    }
    const { workspace, customer } = await this.buildMergeContext(current.workspaceId, current.customerId, {
      number: current.contractNumber,
      title: current.title,
      date: current.startDate,
      startDate: current.startDate,
      endDate: current.endDate ?? 'Open-ended',
      value: formatContractValueForMerge(current.valueMinor, current.currency),
    });
    const dto = await this.mapContract(current, customer.companyName);
    const comments = await this.listEngagementComments(current.workspaceId, 'contract', current.id);
    const base = appUrl.replace(/\/$/, '');
    return {
      contract: dto,
      workspace,
      customer: {
        companyName: customer.companyName,
        email: customer.email,
        phone: customer.phone,
        taxId: customer.taxId,
        billingAddress: customer.billingAddress,
      },
      comments,
      pdfUrl: `${base}/api/v1/public/contract/${current.publicToken}/pdf`,
      htmlUrl: `${base}/api/v1/public/contract/${current.publicToken}/html`,
      certificatePdfUrl: current.signedAt ? `${base}/api/v1/public/contract/${current.publicToken}/certificate-pdf` : null,
    };
  }

  async signPublicContract(token: string, input: SignContractInput): Promise<ContractDto | null> {
    const [row] = await this.db.select().from(contracts).where(eq(contracts.publicToken, token)).limit(1);
    if (!row) return null;
    if (row.pdfVersion !== input.documentVersion) {
      throw new EngagementError(409, 'DOCUMENT_CONFLICT', 'The document changed. Refresh and review the current version before responding.');
    }
    if (row.signedAt) {
      throw new EngagementError(409, 'ALREADY_SIGNED', 'This contract has already been electronically signed');
    }
    if (row.status === 'terminated' || row.status === 'expired') {
      throw new EngagementError(409, 'CONTRACT_CLOSED', 'This contract is no longer open for signature');
    }
    const signedAt = new Date();
    const certificateHash = computeContractCertificateHash({
      documentHash: row.documentHash,
      signerName: input.signerName,
      signerEmail: input.signerEmail,
      signedAt: signedAt.toISOString(),
      signatureType: input.signatureType,
      signatureData: input.signatureData,
      signedIp: input.ipAddress ?? null,
    });
    const [updated] = await this.db
      .update(contracts)
      .set({
        bodyHtml: checkedBody(await this.mapContract(row)),
        signedAt,
        signedByName: input.signerName,
        signedByEmail: input.signerEmail,
        signedByTitle: input.signerTitle ?? '',
        signatureType: input.signatureType,
        signatureData: input.signatureData,
        signedIp: input.ipAddress ?? null,
        signedUserAgent: input.userAgent ?? null,
        certificateHash,
        status: row.countersignedAt ? 'active' : 'signed',
        pdfVersion: row.pdfVersion + 1,
        updatedAt: new Date(),
      })
      .where(and(eq(contracts.id, row.id), eq(contracts.status, row.status), eq(contracts.pdfVersion, row.pdfVersion)))
      .returning();
    if (!updated) throw new EngagementError(409, 'DOCUMENT_CONFLICT', 'The contract changed. Refresh it before retrying.');
    return this.mapContract(updated);
  }

  async addPublicContractComment(token: string, input: { authorName: string; authorEmail: string; body: string }): Promise<EngagementCommentDto | null> {
    const [row] = await this.db.select().from(contracts).where(eq(contracts.publicToken, token)).limit(1);
    if (!row) return null;
    const [c] = await this.db
      .insert(documentComments)
      .values({
        workspaceId: row.workspaceId,
        documentType: 'contract',
        documentId: row.id,
        authorType: 'client',
        authorName: input.authorName,
        authorEmail: input.authorEmail,
        body: input.body,
      })
      .returning();
    if (!c) return null;
    return {
      id: c.id,
      authorType: c.authorType as 'staff' | 'client',
      authorName: c.authorName,
      authorEmail: c.authorEmail,
      body: c.body,
      createdAt: c.createdAt.toISOString(),
    };
  }

  private async buildContractEnvelope(row: ContractRow, appUrl: string): Promise<ContractRenderEnvelope> {
    const branding = await this.billingStore.getBillingBranding(row.workspaceId);
    const { ctx, workspace, customer } = await this.buildMergeContext(row.workspaceId, row.customerId, {
      number: row.contractNumber,
      title: row.title,
      date: row.startDate,
      startDate: row.startDate,
      endDate: row.endDate ?? 'Open-ended',
      value: formatContractValueForMerge(row.valueMinor, row.currency),
    });
    return {
      workspaceId: row.workspaceId,
      contractId: row.id,
      contractNumber: row.contractNumber,
      pdfVersion: row.pdfVersion,
      paperSize: branding.paperSize,
      renderInput: {
        paperSize: branding.paperSize,
        contractNumber: row.contractNumber,
        title: row.title,
        contractType: row.contractType,
        status: row.status,
        startDate: row.startDate,
        endDate: row.endDate,
        autoRenew: row.autoRenew,
        valueMinor: row.valueMinor,
        currency: row.currency,
        publicUrl: `${appUrl.replace(/\/$/, '')}/p/contract/${row.publicToken}`,
        workspace,
        customer,
        bodyHtml: contractBody(row, ctx),
        terms: row.terms,
        documentHash: row.documentHash,
        certificateHash: row.certificateHash,
        signature:
          row.signedAt && row.signedByName && row.signedByEmail && row.signatureData
            ? {
                name: row.signedByName,
                email: row.signedByEmail,
                title: row.signedByTitle ?? undefined,
                signedAt: row.signedAt.toISOString(),
                signatureType: (row.signatureType as 'drawn' | 'typed' | null) ?? 'typed',
                signatureData: row.signatureData,
                ipAddress: row.signedIp,
                userAgent: row.signedUserAgent,
              }
            : null,
        countersignature:
          row.countersignedAt && row.countersignedByName && row.countersignatureData
            ? {
                name: row.countersignedByName,
                title: row.countersignedByTitle ?? undefined,
                signedAt: row.countersignedAt.toISOString(),
                signatureData: row.countersignatureData,
              }
            : null,
      },
    };
  }

  async getContractRenderEnvelope(workspaceId: string, contractId: string, appUrl: string): Promise<ContractRenderEnvelope | null> {
    const [row] = await this.db
      .select()
      .from(contracts)
      .where(and(eq(contracts.workspaceId, workspaceId), eq(contracts.id, contractId)))
      .limit(1);
    if (!row) return null;
    return this.buildContractEnvelope(row, appUrl);
  }

  async getPublicContractRenderEnvelope(token: string, appUrl: string): Promise<ContractRenderEnvelope | null> {
    const [row] = await this.db.select().from(contracts).where(eq(contracts.publicToken, token)).limit(1);
    if (!row) return null;
    return this.buildContractEnvelope(row, appUrl);
  }

  // ---- 5.3 Portal Sessions, Magic Links, Project Discussions & Tickets ----

  async revokePortalAccess(workspaceId: string, contactId: string) {
    await this.db.transaction(async tx => {
      for (const table of [portalSessions, portalMagicLinks]) {
        await tx.delete(table).where(and(eq(table.workspaceId, workspaceId), eq(table.contactId, contactId)));
      }
    });
  }

  async createPortalSession(input: {
    workspaceId: string;
    contactId: string;
    customerId: string;
    tokenHash: string;
    expiresAt: Date;
    ipAddress?: string;
    userAgent?: string;
    impersonatedByUserId?: string | null;
    impersonatedByName?: string | null;
    impersonatedByEmail?: string | null;
    impersonationReason?: string | null;
  }): Promise<StoredPortalSession> {
    const [s] = await this.db
      .insert(portalSessions)
      .values({
        workspaceId: input.workspaceId,
        contactId: input.contactId,
        customerId: input.customerId,
        tokenHash: input.tokenHash,
        expiresAt: input.expiresAt,
        ipAddress: input.ipAddress ?? null,
        userAgent: input.userAgent ?? null,
        impersonatedByUserId: input.impersonatedByUserId ?? null,
        impersonatedByName: input.impersonatedByName ?? null,
        impersonatedByEmail: input.impersonatedByEmail ?? null,
        impersonationReason: input.impersonationReason ?? null,
      })
      .returning();
    if (!s) throw new EngagementError(500, 'SESSION_CREATE_FAILED', 'Unable to create portal session');
    return {
      id: s.id,
      workspaceId: s.workspaceId,
      contactId: s.contactId,
      customerId: s.customerId,
      tokenHash: s.tokenHash,
      expiresAt: s.expiresAt.toISOString(),
      impersonatedByUserId: s.impersonatedByUserId ?? null,
      impersonatedByName: s.impersonatedByName ?? null,
      impersonatedByEmail: s.impersonatedByEmail ?? null,
      impersonationReason: s.impersonationReason ?? null,
      createdAt: s.createdAt.toISOString(),
    };
  }

  async findPortalSessionByTokenHash(tokenHash: string): Promise<StoredPortalSession | null> {
    const [s] = await this.db.select().from(portalSessions).where(eq(portalSessions.tokenHash, tokenHash)).limit(1);
    if (!s || s.expiresAt.getTime() <= Date.now()) return null;
    return {
      id: s.id,
      workspaceId: s.workspaceId,
      contactId: s.contactId,
      customerId: s.customerId,
      tokenHash: s.tokenHash,
      expiresAt: s.expiresAt.toISOString(),
      impersonatedByUserId: s.impersonatedByUserId ?? null,
      impersonatedByName: s.impersonatedByName ?? null,
      impersonatedByEmail: s.impersonatedByEmail ?? null,
      impersonationReason: s.impersonationReason ?? null,
      createdAt: s.createdAt.toISOString(),
    };
  }

  async deletePortalSessionByTokenHash(tokenHash: string): Promise<void> {
    await this.db.delete(portalSessions).where(eq(portalSessions.tokenHash, tokenHash));
  }

  async createPortalMagicLink(input: { workspaceId: string; contactId: string; tokenHash: string; expiresAt: Date }): Promise<StoredPortalMagicLink> {
    const [row] = await this.db
      .insert(portalMagicLinks)
      .values({
        workspaceId: input.workspaceId,
        contactId: input.contactId,
        tokenHash: input.tokenHash,
        expiresAt: input.expiresAt,
      })
      .returning();
    if (!row) throw new EngagementError(500, 'MAGIC_LINK_FAILED', 'Unable to create magic link');
    return {
      id: row.id,
      workspaceId: row.workspaceId,
      contactId: row.contactId,
      tokenHash: row.tokenHash,
      expiresAt: row.expiresAt.toISOString(),
      usedAt: row.usedAt?.toISOString() ?? null,
    };
  }

  async consumePortalMagicLink(tokenHash: string): Promise<StoredPortalMagicLink | null> {
    // Atomic single-statement consumption eliminates TOCTOU concurrent redemption race
    const now = new Date();
    const [consumed] = await this.db
      .update(portalMagicLinks)
      .set({ usedAt: now })
      .where(and(eq(portalMagicLinks.tokenHash, tokenHash), isNull(portalMagicLinks.usedAt), gt(portalMagicLinks.expiresAt, now)))
      .returning();
    if (!consumed) return null;
    return {
      id: consumed.id,
      workspaceId: consumed.workspaceId,
      contactId: consumed.contactId,
      tokenHash: consumed.tokenHash,
      expiresAt: consumed.expiresAt.toISOString(),
      usedAt: consumed.usedAt?.toISOString() ?? null,
    };
  }

  async listProjectDiscussions(workspaceId: string, projectId: string, clientOnly = false): Promise<ProjectDiscussionDto[]> {
    const conditions = [eq(projectDiscussions.workspaceId, workspaceId), eq(projectDiscussions.projectId, projectId)];
    if (clientOnly) conditions.push(eq(projectDiscussions.visibleToClient, true));
    const rows = await this.db
      .select()
      .from(projectDiscussions)
      .where(and(...conditions))
      .orderBy(asc(projectDiscussions.createdAt));
    return rows.map(r => ({
      id: r.id,
      projectId: r.projectId,
      authorType: r.authorType as 'staff' | 'client',
      authorName: r.authorName,
      body: r.body,
      visibleToClient: r.visibleToClient,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  async createProjectDiscussion(input: {
    workspaceId: string;
    projectId: string;
    authorType: 'staff' | 'client';
    authorUserId?: string | null;
    authorContactId?: string | null;
    authorName: string;
    body: string;
    visibleToClient: boolean;
  }): Promise<ProjectDiscussionDto> {
    const [r] = await this.db
      .insert(projectDiscussions)
      .values({
        workspaceId: input.workspaceId,
        projectId: input.projectId,
        authorType: input.authorType,
        authorUserId: input.authorUserId ?? null,
        authorContactId: input.authorContactId ?? null,
        authorName: input.authorName,
        body: input.body,
        visibleToClient: input.visibleToClient,
      })
      .returning();
    if (!r) throw new EngagementError(500, 'DISCUSSION_FAILED', 'Unable to post project discussion');
    return {
      id: r.id,
      projectId: r.projectId,
      authorType: r.authorType as 'staff' | 'client',
      authorName: r.authorName,
      body: r.body,
      visibleToClient: r.visibleToClient,
      createdAt: r.createdAt.toISOString(),
    };
  }

  async listPortalTickets(workspaceId: string, filters?: { customerId?: string; status?: string }): Promise<PortalTicketDto[]> {
    const conditions = [eq(portalTickets.workspaceId, workspaceId), isNull(portalTickets.deletedAt)];
    if (filters?.customerId) conditions.push(eq(portalTickets.customerId, filters.customerId));
    if (filters?.status) conditions.push(eq(portalTickets.status, filters.status));

    const rows = await this.db
      .select()
      .from(portalTickets)
      .where(and(...conditions))
      .orderBy(desc(portalTickets.updatedAt));
    if (rows.length === 0) return [];
    const replyRows = await this.db
      .select()
      .from(portalTicketReplies)
      .where(
        and(
          eq(portalTicketReplies.workspaceId, workspaceId),
          inArray(
            portalTicketReplies.ticketId,
            rows.map(r => r.id),
          ),
        ),
      )
      .orderBy(asc(portalTicketReplies.createdAt));

    const replyMap = new Map<string, PortalTicketReplyDto[]>();
    for (const r of replyRows) {
      const list = replyMap.get(r.ticketId) ?? [];
      list.push({
        id: r.id,
        ticketId: r.ticketId,
        authorType: r.authorType as 'staff' | 'client',
        authorName: r.authorName,
        body: r.body,
        createdAt: r.createdAt.toISOString(),
      });
      replyMap.set(r.ticketId, list);
    }

    return rows.map(t => ({
      id: t.id,
      ticketNumber: t.ticketNumber,
      customerId: t.customerId,
      contactId: t.contactId,
      projectId: t.projectId,
      subject: t.subject,
      department: t.department,
      priority: t.priority as PortalTicketPriority,
      status: t.status as PortalTicketStatus,
      description: t.description,
      replies: replyMap.get(t.id) ?? [],
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
    }));
  }

  async getPortalTicket(workspaceId: string, ticketId: string): Promise<PortalTicketDto | null> {
    const [t] = await this.db
      .select()
      .from(portalTickets)
      .where(and(eq(portalTickets.workspaceId, workspaceId), eq(portalTickets.id, ticketId), isNull(portalTickets.deletedAt)))
      .limit(1);
    if (!t) return null;
    const replies = await this.db.select().from(portalTicketReplies).where(eq(portalTicketReplies.ticketId, t.id)).orderBy(asc(portalTicketReplies.createdAt));
    return {
      id: t.id,
      ticketNumber: t.ticketNumber,
      customerId: t.customerId,
      contactId: t.contactId,
      projectId: t.projectId,
      subject: t.subject,
      department: t.department,
      priority: t.priority as PortalTicketPriority,
      status: t.status as PortalTicketStatus,
      description: t.description,
      replies: replies.map(r => ({
        id: r.id,
        ticketId: r.ticketId,
        authorType: r.authorType as 'staff' | 'client',
        authorName: r.authorName,
        body: r.body,
        createdAt: r.createdAt.toISOString(),
      })),
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
    };
  }

  async createPortalTicket(input: {
    workspaceId: string;
    customerId: string;
    contactId?: string | null;
    projectId?: string | null;
    subject: string;
    department: string;
    priority: PortalTicketPriority;
    description: string;
  }): Promise<PortalTicketDto> {
    const cust = await this.crmStore.getCustomerById(input.workspaceId, input.customerId).catch(() => null);
    const rawCode = cust?.code?.trim() || cust?.companyName || '';
    const clientCode = rawCode
      ? rawCode
          .replace(/[^A-Za-z0-9]/g, '')
          .toUpperCase()
          .slice(0, 4)
      : undefined;
    const ticketNumber = await this.billingStore.allocateDocumentNumber(input.workspaceId, 'ticket', { clientCode });
    const [t] = await this.db
      .insert(portalTickets)
      .values({
        workspaceId: input.workspaceId,
        customerId: input.customerId,
        contactId: input.contactId ?? null,
        projectId: input.projectId ?? null,
        ticketNumber,
        subject: input.subject,
        department: input.department,
        priority: input.priority,
        status: 'open',
        description: input.description,
      })
      .returning();
    if (!t) throw new EngagementError(500, 'TICKET_CREATE_FAILED', 'Unable to create support ticket');
    return {
      id: t.id,
      ticketNumber: t.ticketNumber,
      customerId: t.customerId,
      contactId: t.contactId,
      projectId: t.projectId,
      subject: t.subject,
      department: t.department,
      priority: t.priority as PortalTicketPriority,
      status: t.status as PortalTicketStatus,
      description: t.description,
      replies: [],
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
    };
  }

  async replyPortalTicket(input: {
    workspaceId: string;
    ticketId: string;
    authorType: 'staff' | 'client';
    authorUserId?: string | null;
    authorContactId?: string | null;
    authorName: string;
    body: string;
    nextStatus?: PortalTicketStatus;
  }): Promise<PortalTicketReplyDto | null> {
    const [ticket] = await this.db
      .select()
      .from(portalTickets)
      .where(and(eq(portalTickets.workspaceId, input.workspaceId), eq(portalTickets.id, input.ticketId), isNull(portalTickets.deletedAt)))
      .limit(1);
    if (!ticket) return null;
    const [reply] = await this.db
      .insert(portalTicketReplies)
      .values({
        workspaceId: input.workspaceId,
        ticketId: ticket.id,
        authorType: input.authorType,
        authorUserId: input.authorUserId ?? null,
        authorContactId: input.authorContactId ?? null,
        authorName: input.authorName,
        body: input.body,
      })
      .returning();
    await this.db
      .update(portalTickets)
      .set({
        status: input.nextStatus ?? (input.authorType === 'staff' ? 'answered' : 'open'),
        updatedAt: new Date(),
      })
      .where(eq(portalTickets.id, ticket.id));
    if (!reply) return null;
    return {
      id: reply.id,
      ticketId: reply.ticketId,
      authorType: reply.authorType as 'staff' | 'client',
      authorName: reply.authorName,
      body: reply.body,
      createdAt: reply.createdAt.toISOString(),
    };
  }

  async updatePortalTicketStatus(workspaceId: string, ticketId: string, status: PortalTicketStatus): Promise<PortalTicketDto | null> {
    const [updated] = await this.db
      .update(portalTickets)
      .set({ status, updatedAt: new Date() })
      .where(and(eq(portalTickets.workspaceId, workspaceId), eq(portalTickets.id, ticketId), isNull(portalTickets.deletedAt)))
      .returning();
    if (!updated) return null;
    return this.getPortalTicket(workspaceId, updated.id);
  }
}

// After the first signature the body is a snapshot. Older contracts stored the merge template instead.
function contractBody(row: ContractRow, ctx: MergeFieldContext) {
  if (row.signedAt || row.countersignedAt) {
    if (computeContractDocumentHash({ ...row, resolvedBodyHtml: row.bodyHtml }) === row.documentHash) return row.bodyHtml;
  }
  return resolveRichText(row.bodyHtml, ctx);
}

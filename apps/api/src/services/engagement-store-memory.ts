import { governedDiscount, authorizeDocument, checkPublicPricing } from './finance-approvals.js';
import { randomUUID } from 'node:crypto';
import {
  formatMoney,
  type ContractDto,
  type ContractRenewalAlertDto,
  type ContractStatus,
  type ContractTemplateDto,
  type EngagementCommentDto,
  type EstimateDto,
  type InvoiceDto,
  type MergeFieldContext,
  type PortalTicketDto,
  type PortalTicketPriority,
  type PortalTicketReplyDto,
  type PortalTicketStatus,
  type ProjectDiscussionDto,
  type ProposalBlock,
  type ProposalDto,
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

export class MemoryEngagementStore implements EngagementStore {
  private proposalTemplatesList: Array<ProposalTemplateDto & { workspaceId: string }> = [];
  private proposalsList: Array<ProposalDto & { workspaceId: string }> = [];
  private contractTemplatesList: Array<ContractTemplateDto & { workspaceId: string }> = [];
  private contractsList: Array<ContractDto & { workspaceId: string }> = [];
  private renewalAlertsList: Array<ContractRenewalAlertDto & { workspaceId: string }> = [];
  private commentsList: Array<EngagementCommentDto & { workspaceId: string; documentType: 'proposal' | 'contract'; documentId: string }> = [];
  private portalSessionsList: StoredPortalSession[] = [];
  private portalMagicLinksList: StoredPortalMagicLink[] = [];

  privacyAccess(ws: string, id: string) {
    const matches = (r: { workspaceId: string; contactId: string }) => r.workspaceId === ws && r.contactId === id;
    return {
      sessions: this.portalSessionsList.filter(matches).length,
      magicLinks: this.portalMagicLinksList.filter(matches).length,
      revoke: () => {
        this.portalSessionsList = this.portalSessionsList.filter(s => !matches(s));
        this.portalMagicLinksList = this.portalMagicLinksList.filter(s => !matches(s));
      },
    };
  }

  private discussionsList: Array<ProjectDiscussionDto & { workspaceId: string }> = [];
  private ticketsList: Array<PortalTicketDto & { workspaceId: string }> = [];
  private ticketSeq = 1000;

  constructor(
    private readonly billingStore: BillingStore,
    private readonly crmStore: CrmStore,
    private readonly pmStore: PmStore,
  ) {}

  private async ensureDefaultTemplates(workspaceId: string): Promise<void> {
    if (!this.proposalTemplatesList.some(t => t.workspaceId === workspaceId)) {
      const now = new Date().toISOString();
      this.proposalTemplatesList.push({
        id: randomUUID(),
        workspaceId,
        name: 'Agency Project Proposal',
        description: 'Complete visual proposal with cover, executive summary, interactive pricing options, delivery milestones, terms, and e-signature.',
        category: 'Agency & Consulting',
        currency: 'NGN',
        blocks: buildDefaultProposalBlocks('NGN'),
        createdAt: now,
        updatedAt: now,
      });
    }
    if (!this.contractTemplatesList.some(t => t.workspaceId === workspaceId)) {
      const now = new Date().toISOString();
      this.contractTemplatesList.push({
        id: randomUUID(),
        workspaceId,
        name: 'Standard Master Services Agreement',
        contractType: 'Master Services Agreement',
        description: 'Ready-to-sign MSA template with merge fields for client, dates, and contract value.',
        bodyHtml: buildDefaultContractBodyHtml(),
        defaultTerms: 'All notices shall be delivered in writing. Electronic signatures carry full legal weight.',
        defaultRenewalNoticeDays: 30,
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  private async buildMergeContext(
    workspaceId: string,
    customerId: string,
    doc: { number: string; title: string; date: string; expiryDate?: string; total?: string; startDate?: string; endDate?: string; value?: string },
  ): Promise<{
    ctx: MergeFieldContext;
    workspace: { name: string; brandColor: string; logoUrl: string | null; companyAddress: string; taxId: string; footerText: string };
    customer: { companyName: string; code: string; email: string; phone: string; taxId: string; billingAddress: Record<string, string> };
  }> {
    const [detail, branding, boot] = await Promise.all([
      this.crmStore.getCustomer360(workspaceId, customerId),
      this.billingStore.getBillingBranding(workspaceId),
      this.pmStore.getBootstrap(workspaceId, ''),
    ]);
    const cust = detail?.customer;
    const primaryContact = detail?.contacts.find(c => c.isPrimary) ?? detail?.contacts[0];
    const customer = {
      companyName: cust?.companyName ?? 'Client',
      code: cust?.code ?? 'CLI',
      email: cust?.email ?? '',
      phone: cust?.phone ?? '',
      taxId: cust?.taxId ?? '',
      billingAddress: (cust?.billingAddress ?? {}) as Record<string, string>,
    };
    const workspace = {
      name: boot.workspace.name || 'CRM Studio',
      brandColor: branding.brandColor || boot.workspace.brandColor || '#4b5bd6',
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

  // ---- 5.1 Proposal Templates ----

  async listProposalTemplates(workspaceId: string): Promise<ProposalTemplateDto[]> {
    await this.ensureDefaultTemplates(workspaceId);
    return this.proposalTemplatesList.filter(t => t.workspaceId === workspaceId).map(({ workspaceId: _w, ...dto }) => structuredClone(dto));
  }

  async createProposalTemplate(
    workspaceId: string,
    _actorId: string | null,
    input: { name: string; description: string; category: string; currency: string; blocks: ProposalBlock[] },
  ): Promise<ProposalTemplateDto> {
    const now = new Date().toISOString();
    const row = {
      id: randomUUID(),
      workspaceId,
      name: input.name,
      description: input.description,
      category: input.category,
      currency: input.currency.toUpperCase(),
      blocks: sanitizeProposalBlocks(structuredClone(input.blocks)),
      createdAt: now,
      updatedAt: now,
    };
    this.proposalTemplatesList.unshift(row);
    const { workspaceId: _w, ...dto } = row;
    return structuredClone(dto);
  }

  async updateProposalTemplate(
    workspaceId: string,
    templateId: string,
    patch: Partial<{ name: string; description: string; category: string; currency: string; blocks: ProposalBlock[] }>,
  ): Promise<ProposalTemplateDto | null> {
    const row = this.proposalTemplatesList.find(t => t.workspaceId === workspaceId && t.id === templateId);
    if (!row) return null;
    if (patch.name !== undefined) row.name = patch.name;
    if (patch.description !== undefined) row.description = patch.description;
    if (patch.category !== undefined) row.category = patch.category;
    if (patch.currency !== undefined) row.currency = patch.currency.toUpperCase();
    if (patch.blocks !== undefined) row.blocks = sanitizeProposalBlocks(structuredClone(patch.blocks));
    row.updatedAt = new Date().toISOString();
    const { workspaceId: _w, ...dto } = row;
    return structuredClone(dto);
  }

  async deleteProposalTemplate(workspaceId: string, templateId: string): Promise<boolean> {
    const before = this.proposalTemplatesList.length;
    this.proposalTemplatesList = this.proposalTemplatesList.filter(t => !(t.workspaceId === workspaceId && t.id === templateId));
    return this.proposalTemplatesList.length < before;
  }

  // ---- 5.1 Proposals ----

  async listProposals(workspaceId: string, filters?: { customerId?: string; status?: string }): Promise<ProposalDto[]> {
    return this.proposalsList
      .filter(
        p =>
          p.workspaceId === workspaceId && (!filters?.customerId || p.customerId === filters.customerId) && (!filters?.status || p.status === filters.status),
      )
      .map(({ workspaceId: _w, ...dto }) => structuredClone(dto));
  }

  async getProposal(workspaceId: string, proposalId: string): Promise<ProposalDto | null> {
    const row = this.proposalsList.find(p => p.workspaceId === workspaceId && p.id === proposalId);
    if (!row) return null;
    const { workspaceId: _w, ...dto } = row;
    return structuredClone(dto);
  }

  async createProposal(workspaceId: string, _actorId: string | null, input: CreateProposalInput): Promise<ProposalDto> {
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
    const blocks = sanitizeProposalBlocks(structuredClone(input.blocks));
    const { pricing, ...totals } = calculateProposalTotals(blocks, taxRates, { discountType, discountValue, discountTiming, adjustmentMinor });
    await authorizeDocument(this.billingStore.finance, workspaceId, _actorId, {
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
    const now = new Date().toISOString();
    const status = input.status ?? 'draft';
    const docHash = computeProposalDocumentHash({
      proposalNumber,
      title: input.title,
      customerId: input.customerId,
      currency,
      totalMinor: totals.totalMinor,
      blocks,
    });

    const row: ProposalDto & { workspaceId: string } = {
      id: randomUUID(),
      workspaceId,
      customerId: input.customerId,
      customerName: detail.customer.companyName,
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
      taxBreakdown: totals.taxBreakdown,
      notes: input.notes ?? '',
      templateKey: input.templateKey ?? 'studio_minimal',
      blocks,
      acceptedAt: null,
      acceptedByName: null,
      acceptedByEmail: null,
      acceptedByTitle: null,
      signatureType: null,
      signatureData: null,
      acceptedIp: null,
      acceptedUserAgent: null,
      documentHash: docHash,
      declinedAt: null,
      declineReason: null,
      convertedEstimateId: null,
      convertedInvoiceId: null,
      convertedContractId: null,
      convertedProjectId: null,
      sentAt: status === 'sent' ? now : null,
      viewedAt: null,
      viewCount: 0,
      pdfVersion: 1,
      createdAt: now,
      updatedAt: now,
    };
    this.proposalsList.unshift(row);
    const { workspaceId: _w, ...dto } = row;
    return structuredClone(dto);
  }

  async updateProposal(workspaceId: string, proposalId: string, patch: Partial<CreateProposalInput>, actorId?: string): Promise<ProposalDto | null> {
    const existing = this.proposalsList.find(p => p.workspaceId === workspaceId && p.id === proposalId);
    if (!existing) return null;
    const row = structuredClone(existing);
    const { pdfVersion, status } = existing;
    if (row.status === 'accepted' || row.status === 'converted') {
      throw new EngagementError(409, 'PROPOSAL_LOCKED', 'Accepted or converted proposals cannot be modified');
    }
    if (patch.title !== undefined) row.title = patch.title;
    if (patch.issueDate !== undefined) row.issueDate = patch.issueDate;
    if (patch.expiryDate !== undefined) row.expiryDate = patch.expiryDate;
    if (patch.currency !== undefined) row.currency = patch.currency.toUpperCase();
    if (patch.discountType !== undefined) row.discountType = patch.discountType;
    if (patch.discountValue !== undefined) row.discountValue = patch.discountValue;
    if (patch.discountTiming !== undefined) row.discountTiming = patch.discountTiming;
    if (patch.adjustmentMinor !== undefined) row.adjustmentMinor = patch.adjustmentMinor;
    if (patch.notes !== undefined) row.notes = patch.notes;
    if (patch.templateKey !== undefined) row.templateKey = patch.templateKey;
    if (patch.projectId !== undefined) row.projectId = patch.projectId ?? null;
    if (patch.blocks !== undefined) row.blocks = sanitizeProposalBlocks(structuredClone(patch.blocks));

    const taxRates = await this.billingStore.listTaxRates(workspaceId);
    const { pricing, ...totals } = calculateProposalTotals(row.blocks, taxRates, {
      discountType: row.discountType,
      discountValue: row.discountValue,
      discountTiming: row.discountTiming,
      adjustmentMinor: row.adjustmentMinor,
    });
    await authorizeDocument(this.billingStore.finance, workspaceId, actorId ?? null, {
      type: 'proposal',
      pricing,
      customerId: existing.customerId,
      currency: row.currency,
      input: patch,
      totals,
      description: patch.title ?? existing.title,
      prior: existing,
    });
    row.subtotalMinor = totals.subtotalMinor;
    row.discountMinor = totals.discountMinor;
    row.taxTotalMinor = totals.taxTotalMinor;
    row.totalMinor = totals.totalMinor;
    row.taxBreakdown = totals.taxBreakdown;
    row.documentHash = computeProposalDocumentHash({
      proposalNumber: row.proposalNumber,
      title: row.title,
      customerId: row.customerId,
      currency: row.currency,
      totalMinor: row.totalMinor,
      blocks: row.blocks,
    });
    row.pdfVersion += 1;
    row.updatedAt = new Date().toISOString();

    if (!this.proposalsList.includes(existing) || existing.pdfVersion !== pdfVersion || existing.status !== status) {
      throw new EngagementError(409, 'DOCUMENT_CONFLICT', 'The document changed. Refresh it before retrying.');
    }
    Object.assign(existing, row);
    const { workspaceId: _w, ...dto } = row;
    return structuredClone(dto);
  }

  async deleteProposal(workspaceId: string, proposalId: string): Promise<boolean> {
    const before = this.proposalsList.length;
    this.proposalsList = this.proposalsList.filter(
      p => !(p.workspaceId === workspaceId && p.id === proposalId && !['accepted', 'converted'].includes(p.status)),
    );
    return this.proposalsList.length < before;
  }

  async sendProposal(workspaceId: string, proposalId: string, _actorId: string | null): Promise<ProposalDto | null> {
    const row = this.proposalsList.find(p => p.workspaceId === workspaceId && p.id === proposalId);
    if (!row) return null;
    if (row.status === 'draft') row.status = 'sent';
    row.sentAt = row.sentAt ?? new Date().toISOString();
    row.pdfVersion += 1;
    row.updatedAt = new Date().toISOString();
    const { workspaceId: _w, ...dto } = row;
    return structuredClone(dto);
  }

  async duplicateProposal(workspaceId: string, proposalId: string, actorId: string | null): Promise<ProposalDto | null> {
    const row = this.proposalsList.find(p => p.workspaceId === workspaceId && p.id === proposalId);
    if (!row) return null;
    return this.createProposal(workspaceId, actorId, {
      customerId: row.customerId,
      leadId: row.leadId,
      projectId: row.projectId,
      templateId: row.templateId,
      title: `${row.title} (Copy)`,
      currency: row.currency,
      discountType: row.discountType,
      discountValue: row.discountValue,
      discountTiming: row.discountTiming,
      adjustmentMinor: row.adjustmentMinor,
      notes: row.notes,
      templateKey: row.templateKey,
      blocks: structuredClone(row.blocks),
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
    const row = this.proposalsList.find(p => p.workspaceId === workspaceId && p.id === proposalId);
    if (!row) throw new EngagementError(404, 'PROPOSAL_NOT_FOUND', 'Proposal not found');

    const lineItems = pricingItemsToDocumentLineItems(row.blocks);
    let projectId = row.convertedProjectId ?? row.projectId ?? null;
    let estimate: EstimateDto | null = null;
    let invoice: InvoiceDto | null = null;
    let contract: ContractDto | null = null;

    const needsEstimate = input.createEstimate && !row.convertedEstimateId;
    const needsInvoice = input.createInvoice && !row.convertedInvoiceId;
    if (
      (needsEstimate || needsInvoice) &&
      ((needsInvoice && needsEstimate) || (input.createProject && !row.convertedProjectId)) &&
      (await governedDiscount(this.billingStore.finance, workspaceId, row, lineItems))
    ) {
      throw new EngagementError(409, 'DISCOUNT_REVIEW', 'Convert one discounted document at a time, separately from project creation.');
    }
    if (input.createProject && !row.convertedProjectId) {
      const pName = input.projectName?.trim() || row.title;
      const pKey = (input.projectKey?.trim() || makeProjectKey(pName)).toUpperCase();
      const proj = await this.pmStore.createProject(workspaceId, actorId ?? 'system', {
        name: pName,
        key: pKey,
        description: `Created from proposal ${row.proposalNumber}: ${row.title}`,
        icon: 'folder-kanban',
        color: 'indigo',
        status: 'active',
        billingType: 'fixed_rate',
        fixedRateMinor: row.totalMinor,
        customerId: row.customerId,
        isPrivate: false,
      });
      projectId = proj.id;
      row.convertedProjectId = proj.id;
      row.projectId = proj.id;

      // Seed milestones from proposal milestone blocks
      for (const blk of row.blocks) {
        if (blk.type === 'milestones') {
          for (const ms of blk.items) {
            await this.pmStore.createMilestone(workspaceId, proj.id, { name: ms.title, dueDate: ms.dueDate ?? null });
          }
        }
      }
    }

    if (input.createEstimate && !row.convertedEstimateId) {
      estimate = await this.billingStore.createEstimate(workspaceId, actorId, {
        conversionSource: { id: row.id, pdfVersion: row.pdfVersion },
        customerId: row.customerId,
        projectId,
        currency: row.currency,
        discountType: row.discountType,
        discountValue: row.discountValue,
        discountTiming: row.discountTiming,
        adjustmentMinor: row.adjustmentMinor,
        notes: `Converted from Proposal ${row.proposalNumber}`,
        templateKey: row.templateKey,
        items:
          lineItems.length > 0
            ? lineItems
            : [
                {
                  name: row.title,
                  description: `Scope from ${row.proposalNumber}`,
                  quantity: 1,
                  unit: 'package',
                  unitPriceMinor: row.totalMinor,
                  discountBps: 0,
                  taxRateIds: [],
                  isOptional: false,
                  isSelected: true,
                },
              ],
        status: 'sent',
      });
      row.convertedEstimateId = estimate.id;
    }

    if (input.createInvoice && !row.convertedInvoiceId) {
      const issueDate = todayIso();
      invoice = await this.billingStore.createInvoice(workspaceId, actorId, {
        conversionSource: { id: row.id, pdfVersion: row.pdfVersion },
        customerId: row.customerId,
        projectId,
        issueDate,
        dueDate: addDaysIso(issueDate, input.invoiceDueDays ?? 14),
        currency: row.currency,
        discountType: row.discountType,
        discountValue: row.discountValue,
        discountTiming: row.discountTiming,
        adjustmentMinor: row.adjustmentMinor,
        notes: `Generated from Proposal ${row.proposalNumber}`,
        templateKey: row.templateKey,
        items:
          lineItems.length > 0
            ? lineItems
            : [
                {
                  name: row.title,
                  description: `Scope from ${row.proposalNumber}`,
                  quantity: 1,
                  unit: 'package',
                  unitPriceMinor: row.totalMinor,
                  discountBps: 0,
                  taxRateIds: [],
                  isOptional: false,
                  isSelected: true,
                },
              ],
        status: 'sent',
      });
      row.convertedInvoiceId = invoice.id;
    }

    if (input.createContract && !row.convertedContractId) {
      const startDate = input.contractStartDate || todayIso();
      const endDate = input.contractEndDate ?? addDaysIso(startDate, 365);
      const termsBlock = row.blocks.find(b => b.type === 'terms');
      contract = await this.createContract(workspaceId, actorId, {
        customerId: row.customerId,
        projectId,
        sourceProposalId: row.id,
        title: input.contractTitle?.trim() || `${row.title} — Service Agreement`,
        contractType: 'Statement of Work',
        startDate,
        endDate,
        autoRenew: false,
        renewalNoticeDays: 30,
        valueMinor: row.totalMinor,
        currency: row.currency,
        bodyHtml:
          buildDefaultContractBodyHtml() + (termsBlock && termsBlock.type === 'terms' ? `<h2>5. Proposal Scope &amp; Terms</h2>${termsBlock.html}` : ''),
        terms: `Converted from accepted Proposal ${row.proposalNumber}.`,
        status: 'sent',
      });
      row.convertedContractId = contract.id;
    }

    if (row.convertedEstimateId || row.convertedInvoiceId || row.convertedContractId || row.convertedProjectId) {
      row.status = 'converted';
    }
    row.pdfVersion += 1;
    row.updatedAt = new Date().toISOString();
    const { workspaceId: _w, ...proposal } = row;
    return { proposal: structuredClone(proposal), estimate, invoice, contract, projectId };
  }

  async getPublicProposal(token: string, appUrl: string, trackView = true): Promise<PublicProposalPayload | null> {
    const row = this.proposalsList.find(p => p.publicToken === token);
    if (!row) return null;
    if (trackView) {
      row.viewCount += 1;
      row.viewedAt = new Date().toISOString();
      if (row.status === 'sent') row.status = 'viewed';
    }
    const { ctx, workspace, customer } = await this.buildMergeContext(row.workspaceId, row.customerId, {
      number: row.proposalNumber,
      title: row.title,
      date: row.issueDate,
      expiryDate: row.expiryDate,
      total: formatMoney(row.totalMinor, row.currency),
    });
    const resolvedBlocks = resolveProposalBlocks(row.blocks, ctx);
    const taxRates = await this.billingStore.listTaxRates(row.workspaceId);
    const comments = await this.listEngagementComments(row.workspaceId, 'proposal', row.id);
    const { workspaceId: _w, ...proposal } = row;
    return {
      proposal: structuredClone(proposal),
      resolvedBlocks,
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
      pdfUrl: `${appUrl.replace(/\/$/, '')}/api/v1/public/proposal/${row.publicToken}/pdf`,
      htmlUrl: `${appUrl.replace(/\/$/, '')}/api/v1/public/proposal/${row.publicToken}/html`,
    };
  }

  async acceptPublicProposal(token: string, input: AcceptProposalInput): Promise<ProposalDto | null> {
    const existing = this.proposalsList.find(p => p.publicToken === token);
    if (!existing) return null;
    if (existing.pdfVersion !== input.documentVersion) {
      throw new EngagementError(409, 'DOCUMENT_CONFLICT', 'The document changed. Refresh and review the current version before responding.');
    }
    const row = structuredClone(existing);
    const { pdfVersion, status } = existing;
    if (row.status === 'accepted' || row.status === 'converted') {
      throw new EngagementError(409, 'ALREADY_ACCEPTED', 'This proposal has already been accepted');
    }
    if (row.status === 'declined') {
      throw new EngagementError(409, 'PROPOSAL_DECLINED', 'This proposal was previously declined');
    }

    // Apply client pricing selections (optional toggles & allowed quantity adjustments)
    if (input.selectedPricingSelections && input.selectedPricingSelections.length > 0) {
      const selMap = new Map(input.selectedPricingSelections.map(s => [`${s.blockId}:${s.itemId}`, s]));
      row.blocks = row.blocks.map(blk => {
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
      const totals = calculateProposalTotals(row.blocks, taxRates, {
        discountType: row.discountType,
        discountValue: row.discountValue,
        discountTiming: row.discountTiming,
        adjustmentMinor: row.adjustmentMinor,
      });
      await checkPublicPricing(
        this.billingStore.finance,
        row,
        extractPricingItemsFromBlocks(existing.blocks),
        extractPricingItemsFromBlocks(row.blocks),
        totals,
      );
      row.subtotalMinor = totals.subtotalMinor;
      row.discountMinor = totals.discountMinor;
      row.taxTotalMinor = totals.taxTotalMinor;
      row.totalMinor = totals.totalMinor;
      row.taxBreakdown = totals.taxBreakdown;
    }

    const now = new Date().toISOString();
    row.status = 'accepted';
    row.acceptedAt = now;
    row.acceptedByName = input.signerName;
    row.acceptedByEmail = input.signerEmail;
    row.acceptedByTitle = input.signerTitle ?? '';
    row.signatureType = input.signatureType ?? 'typed';
    row.signatureData = input.signatureData;
    row.acceptedIp = input.ipAddress ?? null;
    row.acceptedUserAgent = input.userAgent ?? null;
    row.documentHash = computeProposalDocumentHash({
      proposalNumber: row.proposalNumber,
      title: row.title,
      customerId: row.customerId,
      currency: row.currency,
      totalMinor: row.totalMinor,
      blocks: row.blocks,
    });
    row.pdfVersion += 1;
    row.updatedAt = now;
    if (!this.proposalsList.includes(existing) || existing.pdfVersion !== pdfVersion || existing.status !== status) {
      throw new EngagementError(409, 'DOCUMENT_CONFLICT', 'The document changed. Refresh it before retrying.');
    }
    Object.assign(existing, row);
    const { workspaceId: _w, ...dto } = row;
    return structuredClone(dto);
  }

  async declinePublicProposal(token: string, reason: string, documentVersion: number): Promise<ProposalDto | null> {
    const row = this.proposalsList.find(p => p.publicToken === token);
    if (!row) return null;
    if (row.pdfVersion !== documentVersion) {
      throw new EngagementError(409, 'DOCUMENT_CONFLICT', 'The document changed. Refresh and review the current version before responding.');
    }
    if (row.status === 'accepted' || row.status === 'converted') {
      throw new EngagementError(409, 'ALREADY_ACCEPTED', 'Accepted proposals cannot be declined');
    }
    const now = new Date().toISOString();
    row.status = 'declined';
    row.declinedAt = now;
    row.declineReason = reason;
    row.pdfVersion += 1;
    row.updatedAt = now;
    const { workspaceId: _w, ...dto } = row;
    return structuredClone(dto);
  }

  async addPublicProposalComment(token: string, input: { authorName: string; authorEmail: string; body: string }): Promise<EngagementCommentDto | null> {
    const row = this.proposalsList.find(p => p.publicToken === token);
    if (!row) return null;
    const c = {
      id: randomUUID(),
      workspaceId: row.workspaceId,
      documentType: 'proposal' as const,
      documentId: row.id,
      authorType: 'client' as const,
      authorName: input.authorName,
      authorEmail: input.authorEmail,
      body: input.body,
      createdAt: new Date().toISOString(),
    };
    this.commentsList.push(c);
    return { id: c.id, authorType: c.authorType, authorName: c.authorName, authorEmail: c.authorEmail, body: c.body, createdAt: c.createdAt };
  }

  async listEngagementComments(workspaceId: string, docType: 'proposal' | 'contract', documentId: string): Promise<EngagementCommentDto[]> {
    return this.commentsList
      .filter(c => c.workspaceId === workspaceId && c.documentType === docType && c.documentId === documentId)
      .map(c => ({ id: c.id, authorType: c.authorType, authorName: c.authorName, authorEmail: c.authorEmail, body: c.body, createdAt: c.createdAt }));
  }

  private async buildProposalEnvelope(row: ProposalDto & { workspaceId: string }, appUrl: string): Promise<ProposalRenderEnvelope> {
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
        blocks: resolveProposalBlocks(row.blocks, ctx),
        subtotalMinor: row.subtotalMinor,
        discountMinor: row.discountMinor,
        taxTotalMinor: row.taxTotalMinor,
        adjustmentMinor: row.adjustmentMinor,
        totalMinor: row.totalMinor,
        taxBreakdown: row.taxBreakdown,
        signature:
          row.acceptedAt && row.acceptedByName && row.signatureData
            ? {
                name: row.acceptedByName,
                email: row.acceptedByEmail ?? undefined,
                title: row.acceptedByTitle ?? undefined,
                signedAt: row.acceptedAt,
                signatureType: row.signatureType ?? 'typed',
                signatureData: row.signatureData,
                ipAddress: row.acceptedIp,
                documentHash: row.documentHash,
              }
            : null,
      },
    };
  }

  async getProposalRenderEnvelope(workspaceId: string, proposalId: string, appUrl: string): Promise<ProposalRenderEnvelope | null> {
    const row = this.proposalsList.find(p => p.workspaceId === workspaceId && p.id === proposalId);
    if (!row) return null;
    return this.buildProposalEnvelope(row, appUrl);
  }

  async getPublicProposalRenderEnvelope(token: string, appUrl: string): Promise<ProposalRenderEnvelope | null> {
    const row = this.proposalsList.find(p => p.publicToken === token);
    if (!row) return null;
    return this.buildProposalEnvelope(row, appUrl);
  }

  // ---- 5.2 Contract Templates & Contracts ----

  async listContractTemplates(workspaceId: string): Promise<ContractTemplateDto[]> {
    await this.ensureDefaultTemplates(workspaceId);
    return this.contractTemplatesList.filter(t => t.workspaceId === workspaceId).map(({ workspaceId: _w, ...dto }) => structuredClone(dto));
  }

  async createContractTemplate(
    workspaceId: string,
    _actorId: string | null,
    input: { name: string; contractType: string; description: string; bodyHtml: string; defaultTerms: string; defaultRenewalNoticeDays: number },
  ): Promise<ContractTemplateDto> {
    const now = new Date().toISOString();
    const row = { id: randomUUID(), workspaceId, ...input, bodyHtml: sanitizeHtml(input.bodyHtml), createdAt: now, updatedAt: now };
    this.contractTemplatesList.unshift(row);
    const { workspaceId: _w, ...dto } = row;
    return structuredClone(dto);
  }

  async updateContractTemplate(
    workspaceId: string,
    templateId: string,
    patch: Partial<{ name: string; contractType: string; description: string; bodyHtml: string; defaultTerms: string; defaultRenewalNoticeDays: number }>,
  ): Promise<ContractTemplateDto | null> {
    const row = this.contractTemplatesList.find(t => t.workspaceId === workspaceId && t.id === templateId);
    if (!row) return null;
    Object.assign(row, patch, ...(patch.bodyHtml !== undefined ? [{ bodyHtml: sanitizeHtml(patch.bodyHtml) }] : []), { updatedAt: new Date().toISOString() });
    const { workspaceId: _w, ...dto } = row;
    return structuredClone(dto);
  }

  async deleteContractTemplate(workspaceId: string, templateId: string): Promise<boolean> {
    const before = this.contractTemplatesList.length;
    this.contractTemplatesList = this.contractTemplatesList.filter(t => !(t.workspaceId === workspaceId && t.id === templateId));
    return this.contractTemplatesList.length < before;
  }

  async listContracts(workspaceId: string, filters?: { customerId?: string; status?: string }): Promise<ContractDto[]> {
    return this.contractsList
      .filter(
        c =>
          c.workspaceId === workspaceId && (!filters?.customerId || c.customerId === filters.customerId) && (!filters?.status || c.status === filters.status),
      )
      .map(({ workspaceId: _w, ...dto }) => structuredClone(dto));
  }

  async getContract(workspaceId: string, contractId: string): Promise<ContractDto | null> {
    const row = this.contractsList.find(c => c.workspaceId === workspaceId && c.id === contractId);
    if (!row) return null;
    const { workspaceId: _w, ...dto } = row;
    return structuredClone(dto);
  }

  async createContract(workspaceId: string, _actorId: string | null, input: CreateContractInput): Promise<ContractDto> {
    const detail = await this.crmStore.getCustomer360(workspaceId, input.customerId);
    if (!detail) throw new EngagementError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');
    const currency = (input.currency ?? detail.customer.currency ?? 'NGN').toUpperCase();
    const contractNumber = await this.billingStore.allocateDocumentNumber(workspaceId, 'contract', {
      clientCode: detail.customer.code,
    });
    const valueMinor = input.valueMinor ?? 0;
    const startDate = input.startDate;
    const endDate = input.endDate ?? null;
    const { ctx } = await this.buildMergeContext(workspaceId, input.customerId, {
      number: contractNumber,
      title: input.title,
      date: startDate,
      startDate,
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
      startDate,
      endDate,
      valueMinor,
      currency,
      resolvedBodyHtml,
      terms,
    });

    const now = new Date().toISOString();
    const status: ContractStatus = input.status ?? 'draft';
    const row: ContractDto & { workspaceId: string } = {
      id: randomUUID(),
      workspaceId,
      customerId: input.customerId,
      customerName: detail.customer.companyName,
      projectId: input.projectId ?? null,
      sourceProposalId: input.sourceProposalId ?? null,
      templateId: input.templateId ?? null,
      contractNumber,
      publicToken: generateOpaqueToken(24),
      title: input.title,
      contractType,
      status,
      startDate,
      endDate,
      autoRenew: input.autoRenew ?? false,
      renewalNoticeDays: input.renewalNoticeDays ?? 30,
      valueMinor,
      currency,
      bodyHtml: safeBodyHtml,
      resolvedBodyHtml,
      terms,
      notes: input.notes ?? '',
      documentHash,
      signedAt: null,
      signedByName: null,
      signedByEmail: null,
      signedByTitle: null,
      signatureType: null,
      signatureData: null,
      signedIp: null,
      signedUserAgent: null,
      certificateHash: null,
      countersignedByName: null,
      countersignedByTitle: null,
      countersignedAt: null,
      countersignatureData: null,
      renewalAlertSentAt: null,
      sentAt: status === 'sent' ? now : null,
      viewedAt: null,
      viewCount: 0,
      pdfVersion: 1,
      createdAt: now,
      updatedAt: now,
    };
    this.contractsList.unshift(row);
    const { workspaceId: _w, ...dto } = row;
    return structuredClone(dto);
  }

  async updateContract(workspaceId: string, contractId: string, patch: Partial<CreateContractInput>): Promise<ContractDto | null> {
    const existing = this.contractsList.find(c => c.workspaceId === workspaceId && c.id === contractId);
    if (!existing) return null;
    const row = structuredClone(existing);
    const { pdfVersion, status } = existing;
    if (row.signedAt || row.countersignedAt) {
      throw new EngagementError(409, 'CONTRACT_SIGNED', 'Signed contracts are immutable for legal audit integrity');
    }
    if (patch.title !== undefined) row.title = patch.title;
    if (patch.contractType !== undefined) row.contractType = patch.contractType;
    if (patch.startDate !== undefined) row.startDate = patch.startDate;
    if (patch.endDate !== undefined) row.endDate = patch.endDate ?? null;
    if (patch.autoRenew !== undefined) row.autoRenew = patch.autoRenew;
    if (patch.renewalNoticeDays !== undefined) row.renewalNoticeDays = patch.renewalNoticeDays;
    if (patch.valueMinor !== undefined) row.valueMinor = patch.valueMinor;
    if (patch.currency !== undefined) row.currency = patch.currency.toUpperCase();
    if (patch.bodyHtml !== undefined) row.bodyHtml = sanitizeHtml(patch.bodyHtml);
    if (patch.terms !== undefined) row.terms = patch.terms;
    if (patch.notes !== undefined) row.notes = patch.notes;
    if (patch.projectId !== undefined) row.projectId = patch.projectId ?? null;

    const { ctx } = await this.buildMergeContext(workspaceId, row.customerId, {
      number: row.contractNumber,
      title: row.title,
      date: row.startDate,
      startDate: row.startDate,
      endDate: row.endDate ?? 'Open-ended',
      value: formatContractValueForMerge(row.valueMinor, row.currency),
    });
    row.resolvedBodyHtml = resolveRichText(row.bodyHtml, ctx);
    row.documentHash = computeContractDocumentHash({
      contractNumber: row.contractNumber,
      title: row.title,
      contractType: row.contractType,
      customerId: row.customerId,
      startDate: row.startDate,
      endDate: row.endDate,
      valueMinor: row.valueMinor,
      currency: row.currency,
      resolvedBodyHtml: row.resolvedBodyHtml,
      terms: row.terms,
    });
    row.pdfVersion += 1;
    row.updatedAt = new Date().toISOString();
    if (!this.contractsList.includes(existing) || existing.pdfVersion !== pdfVersion || existing.status !== status) {
      throw new EngagementError(409, 'DOCUMENT_CONFLICT', 'The document changed. Refresh it before retrying.');
    }
    Object.assign(existing, row);
    const { workspaceId: _w, ...dto } = row;
    return structuredClone(dto);
  }

  async deleteContract(workspaceId: string, contractId: string): Promise<boolean> {
    const before = this.contractsList.length;
    this.contractsList = this.contractsList.filter(c => !(c.workspaceId === workspaceId && c.id === contractId && !c.signedAt && !c.countersignedAt));
    return this.contractsList.length < before;
  }

  async sendContract(workspaceId: string, contractId: string, _actorId: string | null): Promise<ContractDto | null> {
    const row = this.contractsList.find(c => c.workspaceId === workspaceId && c.id === contractId);
    if (!row) return null;
    if (row.status === 'draft') row.status = 'sent';
    row.sentAt = row.sentAt ?? new Date().toISOString();
    row.pdfVersion += 1;
    row.updatedAt = new Date().toISOString();
    const { workspaceId: _w, ...dto } = row;
    return structuredClone(dto);
  }

  async countersignContract(workspaceId: string, contractId: string, _actorId: string | null, input: CountersignContractInput): Promise<ContractDto | null> {
    const row = this.contractsList.find(c => c.workspaceId === workspaceId && c.id === contractId);
    if (!row) return null;
    if (row.countersignedAt || ['expired', 'terminated'].includes(row.status)) {
      throw new EngagementError(409, 'CONTRACT_CLOSED', 'The contract is already countersigned or closed.');
    }
    const now = new Date().toISOString();
    row.bodyHtml = checkedBody(row);
    row.countersignedByName = input.signerName;
    row.countersignedByTitle = input.signerTitle ?? 'Authorized Representative';
    row.countersignedAt = now;
    row.countersignatureData = input.signatureData;
    if (row.signedAt && row.status === 'signed') {
      row.status = 'active';
    }
    row.pdfVersion += 1;
    row.updatedAt = now;
    const { workspaceId: _w, ...dto } = row;
    return structuredClone(dto);
  }

  async terminateContract(workspaceId: string, contractId: string, _actorId: string | null): Promise<ContractDto | null> {
    const row = this.contractsList.find(c => c.workspaceId === workspaceId && c.id === contractId);
    if (!row) return null;
    row.status = 'terminated';
    row.pdfVersion += 1;
    row.updatedAt = new Date().toISOString();
    const { workspaceId: _w, ...dto } = row;
    return structuredClone(dto);
  }

  async checkContractRenewals(
    workspaceId?: string,
    asOfDate?: string,
  ): Promise<{ expiring: ContractDto[]; expired: ContractDto[]; alerts: ContractRenewalAlertDto[] }> {
    const today = asOfDate || todayIso();
    const expiring: ContractDto[] = [];
    const expired: ContractDto[] = [];
    const alerts: ContractRenewalAlertDto[] = [];

    for (const row of this.contractsList) {
      if (workspaceId && row.workspaceId !== workspaceId) continue;
      if (!row.endDate) continue;
      if (!['signed', 'active', 'expiring_soon'].includes(row.status)) continue;

      const remaining = daysBetween(today, row.endDate);
      if (remaining < 0) {
        row.status = 'expired';
        row.updatedAt = new Date().toISOString();
        const { workspaceId: _w, ...dto } = row;
        expired.push(structuredClone(dto));
      } else if (remaining <= row.renewalNoticeDays) {
        row.status = 'expiring_soon';
        row.renewalAlertSentAt = new Date().toISOString();
        row.updatedAt = new Date().toISOString();
        const { workspaceId: _w, ...dto } = row;
        expiring.push(structuredClone(dto));

        const alreadyAlerted = this.renewalAlertsList.some(a => a.contractId === row.id && a.status !== 'dismissed');
        if (!alreadyAlerted) {
          const alert: ContractRenewalAlertDto & { workspaceId: string } = {
            id: randomUUID(),
            workspaceId: row.workspaceId,
            contractId: row.id,
            contractNumber: row.contractNumber,
            contractTitle: row.title,
            daysBeforeExpiry: remaining,
            status: 'queued',
            message: `Renewal notice: Contract ${row.contractNumber} ("${row.title}") ends on ${row.endDate} (${remaining} day(s) remaining).`,
            scheduledAt: new Date().toISOString(),
            sentAt: null,
          };
          this.renewalAlertsList.unshift(alert);
          const { workspaceId: _aw, ...alertDto } = alert;
          alerts.push(alertDto);
        }
      }
    }

    return { expiring, expired, alerts };
  }

  async listContractRenewalAlerts(workspaceId: string, contractId?: string): Promise<ContractRenewalAlertDto[]> {
    return this.renewalAlertsList
      .filter(a => a.workspaceId === workspaceId && (!contractId || a.contractId === contractId))
      .map(({ workspaceId: _w, ...dto }) => structuredClone(dto));
  }

  async getPublicContract(token: string, appUrl: string, trackView = true): Promise<PublicContractPayload | null> {
    const row = this.contractsList.find(c => c.publicToken === token);
    if (!row) return null;
    if (trackView) {
      row.viewCount += 1;
      row.viewedAt = new Date().toISOString();
      if (row.status === 'sent') row.status = 'viewed';
    }
    const { workspace, customer } = await this.buildMergeContext(row.workspaceId, row.customerId, {
      number: row.contractNumber,
      title: row.title,
      date: row.startDate,
      startDate: row.startDate,
      endDate: row.endDate ?? 'Open-ended',
      value: formatContractValueForMerge(row.valueMinor, row.currency),
    });
    const comments = await this.listEngagementComments(row.workspaceId, 'contract', row.id);
    const { workspaceId: _w, ...contract } = row;
    const base = appUrl.replace(/\/$/, '');
    return {
      contract: structuredClone(contract),
      workspace,
      customer: {
        companyName: customer.companyName,
        email: customer.email,
        phone: customer.phone,
        taxId: customer.taxId,
        billingAddress: customer.billingAddress,
      },
      comments,
      pdfUrl: `${base}/api/v1/public/contract/${row.publicToken}/pdf`,
      htmlUrl: `${base}/api/v1/public/contract/${row.publicToken}/html`,
      certificatePdfUrl: row.signedAt ? `${base}/api/v1/public/contract/${row.publicToken}/certificate-pdf` : null,
    };
  }

  async signPublicContract(token: string, input: SignContractInput): Promise<ContractDto | null> {
    const row = this.contractsList.find(c => c.publicToken === token);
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
    const now = new Date().toISOString();
    row.bodyHtml = checkedBody(row);
    row.signedAt = now;
    row.signedByName = input.signerName;
    row.signedByEmail = input.signerEmail;
    row.signedByTitle = input.signerTitle ?? '';
    row.signatureType = input.signatureType;
    row.signatureData = input.signatureData;
    row.signedIp = input.ipAddress ?? null;
    row.signedUserAgent = input.userAgent ?? null;
    row.certificateHash = computeContractCertificateHash({
      documentHash: row.documentHash,
      signerName: input.signerName,
      signerEmail: input.signerEmail,
      signedAt: now,
      signatureType: input.signatureType,
      signatureData: input.signatureData,
      signedIp: row.signedIp,
    });
    row.status = row.countersignedAt ? 'active' : 'signed';
    row.pdfVersion += 1;
    row.updatedAt = now;
    const { workspaceId: _w, ...dto } = row;
    return structuredClone(dto);
  }

  async addPublicContractComment(token: string, input: { authorName: string; authorEmail: string; body: string }): Promise<EngagementCommentDto | null> {
    const row = this.contractsList.find(c => c.publicToken === token);
    if (!row) return null;
    const c = {
      id: randomUUID(),
      workspaceId: row.workspaceId,
      documentType: 'contract' as const,
      documentId: row.id,
      authorType: 'client' as const,
      authorName: input.authorName,
      authorEmail: input.authorEmail,
      body: input.body,
      createdAt: new Date().toISOString(),
    };
    this.commentsList.push(c);
    return { id: c.id, authorType: c.authorType, authorName: c.authorName, authorEmail: c.authorEmail, body: c.body, createdAt: c.createdAt };
  }

  private async buildContractEnvelope(row: ContractDto & { workspaceId: string }, appUrl: string): Promise<ContractRenderEnvelope> {
    const branding = await this.billingStore.getBillingBranding(row.workspaceId);
    const { workspace, customer } = await this.buildMergeContext(row.workspaceId, row.customerId, {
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
        bodyHtml: row.resolvedBodyHtml,
        terms: row.terms,
        documentHash: row.documentHash,
        certificateHash: row.certificateHash,
        signature:
          row.signedAt && row.signedByName && row.signedByEmail && row.signatureData
            ? {
                name: row.signedByName,
                email: row.signedByEmail,
                title: row.signedByTitle ?? undefined,
                signedAt: row.signedAt,
                signatureType: row.signatureType ?? 'typed',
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
                signedAt: row.countersignedAt,
                signatureData: row.countersignatureData,
              }
            : null,
      },
    };
  }

  async getContractRenderEnvelope(workspaceId: string, contractId: string, appUrl: string): Promise<ContractRenderEnvelope | null> {
    const row = this.contractsList.find(c => c.workspaceId === workspaceId && c.id === contractId);
    if (!row) return null;
    return this.buildContractEnvelope(row, appUrl);
  }

  async getPublicContractRenderEnvelope(token: string, appUrl: string): Promise<ContractRenderEnvelope | null> {
    const row = this.contractsList.find(c => c.publicToken === token);
    if (!row) return null;
    return this.buildContractEnvelope(row, appUrl);
  }

  // ---- 5.3 Portal Sessions, Magic Links, Project Discussions & Tickets ----

  async revokePortalAccess(workspaceId: string, contactId: string) {
    this.privacyAccess(workspaceId, contactId).revoke();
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
    const s: StoredPortalSession = {
      id: randomUUID(),
      workspaceId: input.workspaceId,
      contactId: input.contactId,
      customerId: input.customerId,
      tokenHash: input.tokenHash,
      expiresAt: input.expiresAt.toISOString(),
      impersonatedByUserId: input.impersonatedByUserId ?? null,
      impersonatedByName: input.impersonatedByName ?? null,
      impersonatedByEmail: input.impersonatedByEmail ?? null,
      impersonationReason: input.impersonationReason ?? null,
      createdAt: new Date().toISOString(),
    };
    this.portalSessionsList.push(s);
    return s;
  }

  async findPortalSessionByTokenHash(tokenHash: string): Promise<StoredPortalSession | null> {
    const s = this.portalSessionsList.find(x => x.tokenHash === tokenHash);
    if (!s) return null;
    if (Date.parse(s.expiresAt) <= Date.now()) return null;
    return s;
  }

  async deletePortalSessionByTokenHash(tokenHash: string): Promise<void> {
    this.portalSessionsList = this.portalSessionsList.filter(x => x.tokenHash !== tokenHash);
  }

  async createPortalMagicLink(input: { workspaceId: string; contactId: string; tokenHash: string; expiresAt: Date }): Promise<StoredPortalMagicLink> {
    const row: StoredPortalMagicLink = {
      id: randomUUID(),
      workspaceId: input.workspaceId,
      contactId: input.contactId,
      tokenHash: input.tokenHash,
      expiresAt: input.expiresAt.toISOString(),
      usedAt: null,
    };
    this.portalMagicLinksList.push(row);
    return row;
  }

  async consumePortalMagicLink(tokenHash: string): Promise<StoredPortalMagicLink | null> {
    const row = this.portalMagicLinksList.find(x => x.tokenHash === tokenHash);
    if (!row || row.usedAt || Date.parse(row.expiresAt) <= Date.now()) return null;
    row.usedAt = new Date().toISOString();
    return { ...row };
  }

  async listProjectDiscussions(workspaceId: string, projectId: string, clientOnly = false): Promise<ProjectDiscussionDto[]> {
    return this.discussionsList
      .filter(d => d.workspaceId === workspaceId && d.projectId === projectId && (!clientOnly || d.visibleToClient))
      .map(({ workspaceId: _w, ...dto }) => structuredClone(dto));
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
    const row = {
      id: randomUUID(),
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      authorType: input.authorType,
      authorName: input.authorName,
      body: input.body,
      visibleToClient: input.visibleToClient,
      createdAt: new Date().toISOString(),
    };
    this.discussionsList.push(row);
    const { workspaceId: _w, ...dto } = row;
    return structuredClone(dto);
  }

  async listPortalTickets(workspaceId: string, filters?: { customerId?: string; status?: string }): Promise<PortalTicketDto[]> {
    return this.ticketsList
      .filter(
        t =>
          t.workspaceId === workspaceId && (!filters?.customerId || t.customerId === filters.customerId) && (!filters?.status || t.status === filters.status),
      )
      .map(({ workspaceId: _w, ...dto }) => structuredClone(dto));
  }

  async getPortalTicket(workspaceId: string, ticketId: string): Promise<PortalTicketDto | null> {
    const row = this.ticketsList.find(t => t.workspaceId === workspaceId && t.id === ticketId);
    if (!row) return null;
    const { workspaceId: _w, ...dto } = row;
    return structuredClone(dto);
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
    const ticketNumber = await this.billingStore
      .allocateDocumentNumber(input.workspaceId, 'ticket', { clientCode })
      .catch(() => `TKT-${String(++this.ticketSeq).padStart(5, '0')}`);
    const now = new Date().toISOString();
    const row = {
      id: randomUUID(),
      workspaceId: input.workspaceId,
      ticketNumber,
      customerId: input.customerId,
      contactId: input.contactId ?? null,
      projectId: input.projectId ?? null,
      subject: input.subject,
      department: input.department,
      priority: input.priority,
      status: 'open' as PortalTicketStatus,
      description: input.description,
      replies: [] as PortalTicketReplyDto[],
      createdAt: now,
      updatedAt: now,
    };
    this.ticketsList.unshift(row);
    const { workspaceId: _w, ...dto } = row;
    return structuredClone(dto);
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
    const ticket = this.ticketsList.find(t => t.workspaceId === input.workspaceId && t.id === input.ticketId);
    if (!ticket) return null;
    const reply: PortalTicketReplyDto = {
      id: randomUUID(),
      ticketId: ticket.id,
      authorType: input.authorType,
      authorName: input.authorName,
      body: input.body,
      createdAt: new Date().toISOString(),
    };
    ticket.replies.push(reply);
    if (input.nextStatus) ticket.status = input.nextStatus;
    else ticket.status = input.authorType === 'staff' ? 'answered' : 'open';
    ticket.updatedAt = new Date().toISOString();
    return structuredClone(reply);
  }

  async updatePortalTicketStatus(workspaceId: string, ticketId: string, status: PortalTicketStatus): Promise<PortalTicketDto | null> {
    const ticket = this.ticketsList.find(t => t.workspaceId === workspaceId && t.id === ticketId);
    if (!ticket) return null;
    ticket.status = status;
    ticket.updatedAt = new Date().toISOString();
    const { workspaceId: _w, ...dto } = ticket;
    return structuredClone(dto);
  }
}

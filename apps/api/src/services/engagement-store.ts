import { escapeHtmlText, sanitizeHtml } from '../lib/sanitize.js';
import { discountAmount, financePricing } from '@crm-studio/db';
import {
  computeDocumentTotals,
  formatMoney,
  resolveMergeFields,
  type ContractDto,
  type ContractRenewalAlertDto,
  type ContractTemplateDto,
  type DiscountTiming,
  type DiscountType,
  type DocumentLineItemInput,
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
  type ProposalPricingItem,
  type ProposalTemplateDto,
  type PublicContractPayload,
  type PublicProposalPayload,
  type TaxBreakdownEntry,
  type TaxRateDto,
} from '@crm-studio/shared';
import { sha256Hex } from '../lib/crypto.js';
import type { ContractRenderEnvelope, ProposalRenderEnvelope } from './pdf-service.js';

export class EngagementError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface CreateProposalInput {
  customerId: string;
  leadId?: string | null;
  projectId?: string | null;
  templateId?: string | null;
  title: string;
  issueDate?: string;
  expiryDate?: string;
  currency?: string;
  discountType?: DiscountType;
  discountValue?: number;
  discountTiming?: DiscountTiming;
  adjustmentMinor?: number;
  notes?: string;
  templateKey?: PdfTemplateKey;
  blocks: ProposalBlock[];
  status?: 'draft' | 'sent';
}

export interface AcceptProposalInput {
  documentVersion: number;
  signerName: string;
  signerEmail: string;
  signerTitle?: string;
  signatureType?: 'drawn' | 'typed';
  signatureData: string;
  selectedPricingSelections?: Array<{ blockId: string; itemId: string; isSelected: boolean; quantity: number }>;
  ipAddress?: string;
  userAgent?: string;
}

export interface ConvertProposalInput {
  createEstimate?: boolean;
  createInvoice?: boolean;
  createContract?: boolean;
  createProject?: boolean;
  projectName?: string;
  projectKey?: string;
  invoiceDueDays?: number;
  contractStartDate?: string;
  contractEndDate?: string;
  contractTitle?: string;
}

export interface CreateContractInput {
  customerId: string;
  projectId?: string | null;
  sourceProposalId?: string | null;
  templateId?: string | null;
  title: string;
  contractType?: string;
  startDate: string;
  endDate?: string | null;
  autoRenew?: boolean;
  renewalNoticeDays?: number;
  valueMinor?: number;
  currency?: string;
  bodyHtml: string;
  terms?: string;
  notes?: string;
  status?: 'draft' | 'sent';
}

export interface SignContractInput {
  documentVersion: number;
  signerName: string;
  signerEmail: string;
  signerTitle?: string;
  signatureType: 'drawn' | 'typed';
  signatureData: string;
  ipAddress?: string;
  userAgent?: string;
}

export interface CountersignContractInput {
  signerName: string;
  signerTitle?: string;
  signatureType?: 'drawn' | 'typed';
  signatureData: string;
}

export interface StoredPortalSession {
  id: string;
  workspaceId: string;
  contactId: string;
  customerId: string;
  tokenHash: string;
  expiresAt: string;
  impersonatedByUserId?: string | null;
  impersonatedByName?: string | null;
  impersonatedByEmail?: string | null;
  impersonationReason?: string | null;
  createdAt?: string;
}

export interface StoredPortalMagicLink {
  id: string;
  workspaceId: string;
  contactId: string;
  tokenHash: string;
  expiresAt: string;
  usedAt: string | null;
}

export interface EngagementStore {
  // 5.1 Proposal Templates & Proposals
  listProposalTemplates(workspaceId: string): Promise<ProposalTemplateDto[]>;
  createProposalTemplate(
    workspaceId: string,
    actorId: string | null,
    input: { name: string; description: string; category: string; currency: string; blocks: ProposalBlock[] },
  ): Promise<ProposalTemplateDto>;
  updateProposalTemplate(
    workspaceId: string,
    templateId: string,
    patch: Partial<{ name: string; description: string; category: string; currency: string; blocks: ProposalBlock[] }>,
  ): Promise<ProposalTemplateDto | null>;
  deleteProposalTemplate(workspaceId: string, templateId: string): Promise<boolean>;

  listProposals(workspaceId: string, filters?: { customerId?: string; status?: string }): Promise<ProposalDto[]>;
  getProposal(workspaceId: string, proposalId: string): Promise<ProposalDto | null>;
  createProposal(workspaceId: string, actorId: string | null, input: CreateProposalInput): Promise<ProposalDto>;
  updateProposal(workspaceId: string, proposalId: string, patch: Partial<CreateProposalInput>, actorId?: string): Promise<ProposalDto | null>;
  deleteProposal(workspaceId: string, proposalId: string): Promise<boolean>;
  sendProposal(workspaceId: string, proposalId: string, actorId: string | null): Promise<ProposalDto | null>;
  duplicateProposal(workspaceId: string, proposalId: string, actorId: string | null): Promise<ProposalDto | null>;
  convertProposal(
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
  }>;

  getPublicProposal(token: string, appUrl: string, trackView?: boolean): Promise<PublicProposalPayload | null>;
  acceptPublicProposal(token: string, input: AcceptProposalInput): Promise<ProposalDto | null>;
  declinePublicProposal(token: string, reason: string, documentVersion: number): Promise<ProposalDto | null>;
  addPublicProposalComment(token: string, input: { authorName: string; authorEmail: string; body: string }): Promise<EngagementCommentDto | null>;
  listEngagementComments(workspaceId: string, docType: 'proposal' | 'contract', documentId: string): Promise<EngagementCommentDto[]>;
  getProposalRenderEnvelope(workspaceId: string, proposalId: string, appUrl: string): Promise<ProposalRenderEnvelope | null>;
  getPublicProposalRenderEnvelope(token: string, appUrl: string): Promise<ProposalRenderEnvelope | null>;

  // 5.2 Contract Templates & Contracts
  listContractTemplates(workspaceId: string): Promise<ContractTemplateDto[]>;
  createContractTemplate(
    workspaceId: string,
    actorId: string | null,
    input: { name: string; contractType: string; description: string; bodyHtml: string; defaultTerms: string; defaultRenewalNoticeDays: number },
  ): Promise<ContractTemplateDto>;
  updateContractTemplate(
    workspaceId: string,
    templateId: string,
    patch: Partial<{ name: string; contractType: string; description: string; bodyHtml: string; defaultTerms: string; defaultRenewalNoticeDays: number }>,
  ): Promise<ContractTemplateDto | null>;
  deleteContractTemplate(workspaceId: string, templateId: string): Promise<boolean>;

  listContracts(workspaceId: string, filters?: { customerId?: string; status?: string }): Promise<ContractDto[]>;
  getContract(workspaceId: string, contractId: string): Promise<ContractDto | null>;
  createContract(workspaceId: string, actorId: string | null, input: CreateContractInput): Promise<ContractDto>;
  updateContract(workspaceId: string, contractId: string, patch: Partial<CreateContractInput>): Promise<ContractDto | null>;
  deleteContract(workspaceId: string, contractId: string): Promise<boolean>;
  sendContract(workspaceId: string, contractId: string, actorId: string | null): Promise<ContractDto | null>;
  countersignContract(workspaceId: string, contractId: string, actorId: string | null, input: CountersignContractInput): Promise<ContractDto | null>;
  terminateContract(workspaceId: string, contractId: string, actorId: string | null): Promise<ContractDto | null>;
  checkContractRenewals(
    workspaceId?: string,
    asOfDate?: string,
  ): Promise<{ expiring: ContractDto[]; expired: ContractDto[]; alerts: ContractRenewalAlertDto[] }>;
  listContractRenewalAlerts(workspaceId: string, contractId?: string): Promise<ContractRenewalAlertDto[]>;

  getPublicContract(token: string, appUrl: string, trackView?: boolean): Promise<PublicContractPayload | null>;
  signPublicContract(token: string, input: SignContractInput): Promise<ContractDto | null>;
  addPublicContractComment(token: string, input: { authorName: string; authorEmail: string; body: string }): Promise<EngagementCommentDto | null>;
  getContractRenderEnvelope(workspaceId: string, contractId: string, appUrl: string): Promise<ContractRenderEnvelope | null>;
  getPublicContractRenderEnvelope(token: string, appUrl: string): Promise<ContractRenderEnvelope | null>;

  // 5.3 Portal Sessions, Magic Links, Project Discussions & Tickets
  revokePortalAccess(workspaceId: string, contactId: string): Promise<void>;

  createPortalSession(input: {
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
  }): Promise<StoredPortalSession>;
  findPortalSessionByTokenHash(tokenHash: string): Promise<StoredPortalSession | null>;
  deletePortalSessionByTokenHash(tokenHash: string): Promise<void>;

  createPortalMagicLink(input: { workspaceId: string; contactId: string; tokenHash: string; expiresAt: Date }): Promise<StoredPortalMagicLink>;
  consumePortalMagicLink(tokenHash: string): Promise<StoredPortalMagicLink | null>;

  listProjectDiscussions(workspaceId: string, projectId: string, clientOnly?: boolean): Promise<ProjectDiscussionDto[]>;
  createProjectDiscussion(input: {
    workspaceId: string;
    projectId: string;
    authorType: 'staff' | 'client';
    authorUserId?: string | null;
    authorContactId?: string | null;
    authorName: string;
    body: string;
    visibleToClient: boolean;
  }): Promise<ProjectDiscussionDto>;

  listPortalTickets(workspaceId: string, filters?: { customerId?: string; status?: string }): Promise<PortalTicketDto[]>;
  getPortalTicket(workspaceId: string, ticketId: string): Promise<PortalTicketDto | null>;
  createPortalTicket(input: {
    workspaceId: string;
    customerId: string;
    contactId?: string | null;
    projectId?: string | null;
    subject: string;
    department: string;
    priority: PortalTicketPriority;
    description: string;
  }): Promise<PortalTicketDto>;
  replyPortalTicket(input: {
    workspaceId: string;
    ticketId: string;
    authorType: 'staff' | 'client';
    authorUserId?: string | null;
    authorContactId?: string | null;
    authorName: string;
    body: string;
    nextStatus?: PortalTicketStatus;
  }): Promise<PortalTicketReplyDto | null>;
  updatePortalTicketStatus(workspaceId: string, ticketId: string, status: PortalTicketStatus): Promise<PortalTicketDto | null>;
}

// ============================================================================
// Shared Engagement Helpers
// ============================================================================

export function extractPricingItemsFromBlocks(blocks: ProposalBlock[]): ProposalPricingItem[] {
  const out: ProposalPricingItem[] = [];
  for (const b of blocks) {
    if (b.type === 'pricing_table') {
      out.push(...b.items);
    }
  }
  return out;
}

export function calculateProposalTotals(
  blocks: ProposalBlock[],
  taxRates: TaxRateDto[],
  opts: { discountType: DiscountType; discountValue: number; discountTiming: DiscountTiming; adjustmentMinor: number },
): {
  pricing: ReturnType<typeof financePricing>;
  discountIncludingLines: number;
  subtotalMinor: number;
  discountMinor: number;
  taxTotalMinor: number;
  totalMinor: number;
  taxBreakdown: TaxBreakdownEntry[];
} {
  const taxMap = new Map(taxRates.map(t => [t.id, t]));
  const items = extractPricingItemsFromBlocks(blocks);
  const calc = computeDocumentTotals({
    items: items.map(i => ({
      quantity: i.quantity,
      unitPriceMinor: i.unitPriceMinor,
      discountBps: i.discountBps ?? 0,
      isOptional: i.isOptional ?? false,
      isSelected: i.isSelected ?? true,
      taxes: (i.taxRateIds ?? [])
        .map(id => taxMap.get(id))
        .filter((t): t is TaxRateDto => Boolean(t))
        .map(t => ({
          name: t.name,
          rateBps: t.rateBps,
          isCompound: t.taxType === 'compound',
          isWithholding: t.taxType === 'withholding',
        })),
    })),
    discountType: opts.discountType,
    discountValue: opts.discountValue,
    discountTiming: opts.discountTiming,
    adjustmentMinor: opts.adjustmentMinor,
  });

  return {
    pricing: financePricing(calc, items),
    discountIncludingLines: discountAmount(calc, items),
    subtotalMinor: calc.subtotalMinor,
    discountMinor: calc.discountMinor,
    taxTotalMinor: calc.taxTotalMinor,
    totalMinor: calc.totalMinor,
    taxBreakdown: calc.taxBreakdown,
  };
}

export function pricingItemsToDocumentLineItems(blocks: ProposalBlock[]): DocumentLineItemInput[] {
  return extractPricingItemsFromBlocks(blocks)
    .filter(i => !i.isOptional || i.isSelected)
    .map(i => ({
      catalogItemId: i.catalogItemId ?? null,
      name: i.name,
      description: i.description ?? '',
      quantity: i.quantity,
      unit: i.unit || 'unit',
      unitPriceMinor: i.unitPriceMinor,
      discountBps: i.discountBps ?? 0,
      taxRateIds: i.taxRateIds ?? [],
      isOptional: false,
      isSelected: true,
    }));
}

export function resolveRichText(html: string, ctx: MergeFieldContext) {
  // Merge values are plain text, even when the field appears in formatted content.
  return sanitizeHtml(html.replace(/\{\{\s*[a-z0-9_.]+\s*\}\}/gi, field => escapeHtmlText(resolveMergeFields(field, ctx))));
}

export function contractIntegrity(c: ContractDto) {
  if (computeContractDocumentHash(c) !== c.documentHash) return 'mismatch';
  if (!c.signedAt) return c.certificateHash ? 'mismatch' : 'unsigned';
  if (!c.signedByName || !c.signedByEmail || !c.signatureData || !c.signatureType) return 'mismatch';
  const hash = computeContractCertificateHash({
    documentHash: c.documentHash,
    signerName: c.signedByName,
    signerEmail: c.signedByEmail,
    signedAt: c.signedAt,
    signatureType: c.signatureType,
    signatureData: c.signatureData,
    signedIp: c.signedIp,
  });
  return hash === c.certificateHash ? 'verified' : 'mismatch';
}
export function checkedBody(c: ContractDto) {
  if (contractIntegrity(c) === 'mismatch')
    throw new EngagementError(409, 'CONTRACT_INTEGRITY', 'The current document differs from its saved fingerprint. Review it before signing.');
  return c.resolvedBodyHtml;
}

export function resolveProposalBlocks(blocks: ProposalBlock[], ctx: MergeFieldContext): ProposalBlock[] {
  return blocks.map(b => {
    if (b.type === 'cover') {
      return {
        ...b,
        title: resolveMergeFields(b.title, ctx),
        subtitle: resolveMergeFields(b.subtitle, ctx),
        preparedFor: resolveMergeFields(b.preparedFor, ctx),
        preparedBy: resolveMergeFields(b.preparedBy, ctx),
      };
    }
    if (b.type === 'rich_text' || b.type === 'terms') {
      return {
        ...b,
        heading: b.heading ? resolveMergeFields(b.heading, ctx) : b.heading,
        html: resolveRichText(b.html, ctx),
      };
    }
    if (b.type === 'pricing_table') {
      return {
        ...b,
        heading: b.heading ? resolveMergeFields(b.heading, ctx) : b.heading,
        description: b.description ? resolveMergeFields(b.description, ctx) : b.description,
      };
    }
    if (b.type === 'signature') {
      return {
        ...b,
        heading: b.heading ? resolveMergeFields(b.heading, ctx) : b.heading,
        prompt: b.prompt ? resolveMergeFields(b.prompt, ctx) : b.prompt,
      };
    }
    return b;
  });
}

export function computeProposalDocumentHash(input: {
  proposalNumber: string;
  title: string;
  customerId: string;
  currency: string;
  totalMinor: number;
  blocks: ProposalBlock[];
}): string {
  return sha256Hex(
    JSON.stringify({
      proposalNumber: input.proposalNumber,
      title: input.title,
      customerId: input.customerId,
      currency: input.currency,
      totalMinor: input.totalMinor,
      blocks: input.blocks,
    }),
  );
}

export function computeContractDocumentHash(input: {
  contractNumber: string;
  title: string;
  contractType: string;
  customerId: string;
  startDate: string;
  endDate: string | null;
  valueMinor: number;
  currency: string;
  resolvedBodyHtml: string;
  terms: string;
}): string {
  return sha256Hex(
    JSON.stringify({
      contractNumber: input.contractNumber,
      title: input.title,
      contractType: input.contractType,
      customerId: input.customerId,
      startDate: input.startDate,
      endDate: input.endDate,
      valueMinor: input.valueMinor,
      currency: input.currency,
      resolvedBodyHtml: input.resolvedBodyHtml,
      terms: input.terms,
    }),
  );
}

export function computeContractCertificateHash(input: {
  documentHash: string;
  signerName: string;
  signerEmail: string;
  signedAt: string;
  signatureType: string;
  signatureData: string;
  signedIp: string | null;
}): string {
  return sha256Hex(JSON.stringify(input));
}

export function formatAddressString(addr?: Record<string, string>): string {
  if (!addr) return '';
  return [addr.street, addr.city, addr.state, addr.postalCode, addr.country].filter(Boolean).join(', ');
}

export function buildDefaultProposalBlocks(currency: string): ProposalBlock[] {
  return [
    {
      id: 'blk_cover',
      type: 'cover',
      title: '{{document.title}}',
      subtitle: 'Tailored strategy, execution roadmap & transparent investment for {{customer.company_name}}',
      preparedFor: '{{customer.company_name}}',
      preparedBy: '{{workspace.name}}',
      badgeText: 'PROPOSAL',
      coverImageUrl: '',
      accentColor: '#4b5bd6',
    },
    {
      id: 'blk_summary',
      type: 'rich_text',
      heading: 'Executive Summary',
      html: '<p>Dear {{contact.name}},</p><p>Thank you for the opportunity to collaborate with <strong>{{customer.company_name}}</strong>. This proposal outlines our recommended scope, delivery milestones, and flexible investment options.</p><ul><li>Dedicated design & engineering delivery team</li><li>Weekly progress demos via the Client Portal</li><li>Transparent fixed milestones and post-launch support</li></ul>',
    },
    {
      id: 'blk_pricing',
      type: 'pricing_table',
      heading: 'Investment & Optional Add-ons',
      description: 'Review the core scope and toggle any optional add-ons below.',
      allowQuantityEdit: true,
      items: [
        {
          id: 'item_core',
          name: 'Core Strategy & Implementation',
          description: 'Discovery workshops, architecture, core build, and QA launch.',
          quantity: 1,
          minQuantity: 1,
          maxQuantity: 10,
          unit: 'package',
          unitPriceMinor: currency === 'NGN' ? 150_000_000 : 500_000,
          discountBps: 0,
          taxRateIds: [],
          isOptional: false,
          isSelected: true,
          allowQuantityChange: false,
        },
        {
          id: 'item_addon',
          name: 'Priority Retainer & Training (Optional)',
          description: 'Monthly optimization hours and team onboarding workshops.',
          quantity: 1,
          minQuantity: 1,
          maxQuantity: 12,
          unit: 'month',
          unitPriceMinor: currency === 'NGN' ? 35_000_000 : 120_000,
          discountBps: 0,
          taxRateIds: [],
          isOptional: true,
          isSelected: false,
          allowQuantityChange: true,
        },
      ],
    },
    {
      id: 'blk_milestones',
      type: 'milestones',
      heading: 'Delivery Milestones',
      items: [
        {
          id: 'ms_1',
          title: 'Discovery & Architecture',
          description: 'Stakeholder interviews, UX wireframes, and technical spec.',
          durationLabel: 'Weeks 1–2',
          deliverable: 'Approved Blueprint',
        },
        {
          id: 'ms_2',
          title: 'Core Build & Integration',
          description: 'Iterative sprints with staging previews in your Client Portal.',
          durationLabel: 'Weeks 3–5',
          deliverable: 'Staging Release',
        },
        {
          id: 'ms_3',
          title: 'Launch & Handover',
          description: 'Production rollout, QA sign-off, and team documentation.',
          durationLabel: 'Week 6',
          deliverable: 'Live Production Launch',
        },
      ],
    },
    {
      id: 'blk_terms',
      type: 'terms',
      heading: 'Terms & Conditions',
      html: '<p><strong>Payment Terms:</strong> 50% deposit upon acceptance, 50% upon launch sign-off. Proposal valid until {{document.expiry_date}}.</p>',
    },
    {
      id: 'blk_sig',
      type: 'signature',
      heading: 'Acceptance & E-Signature',
      prompt: 'By signing below, you authorize {{workspace.name}} to proceed with the selected scope totaling {{document.total}}.',
      requireTypedName: true,
      allowDrawnSignature: true,
      showDate: true,
    },
  ];
}

export function buildDefaultContractBodyHtml(): string {
  return `<h2>1. Parties &amp; Scope of Services</h2>
<p>This Agreement (<strong>{{document.number}}</strong>) is entered into between <strong>{{workspace.name}}</strong> ("Provider") and <strong>{{customer.company_name}}</strong> ("Client") effective <strong>{{contract.start_date}}</strong> through <strong>{{contract.end_date}}</strong>.</p>
<h2>2. Fees &amp; Compensation</h2>
<p>Client agrees to compensate Provider the total contract value of <strong>{{contract.value}}</strong> in accordance with issued invoices and agreed project milestones.</p>
<h2>3. Intellectual Property &amp; Confidentiality</h2>
<p>Upon full settlement of applicable fees, all custom deliverables created specifically for Client shall transfer to Client. Both parties agree to maintain strict confidentiality regarding proprietary information.</p>
<h2>4. Term &amp; Renewal</h2>
<p>This agreement remains in effect for the period stated above and may be renewed or terminated upon written notice prior to the renewal window.</p>`;
}

export function formatContractValueForMerge(valueMinor: number, currency: string): string {
  return formatMoney(valueMinor, currency);
}

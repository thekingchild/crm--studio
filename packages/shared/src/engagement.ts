import { z } from 'zod';
import { partialSchema } from './zod-helpers.js';
import {
  passwordSchema,
  USER_ACCENT_KEYS,
  USER_DATE_FORMATS,
  USER_DENSITIES,
  USER_THEME_MODES,
  type UserAccentKey,
  type UserDateFormat,
  type UserDensity,
  type UserThemeMode,
} from './auth.js';
import type { DiscountTiming, DiscountType, PdfTemplateKey } from './billing.js';
import type { TaxBreakdownEntry } from './money.js';

// ============================================================================
// Merge Fields Engine (Proposals & Contracts)
// ============================================================================

export interface MergeFieldDefinition {
  token: string;
  label: string;
  category: 'Customer' | 'Workspace' | 'Document' | 'Contract';
  example: string;
}

export const MERGE_FIELD_DEFINITIONS: MergeFieldDefinition[] = [
  { token: '{{customer.company_name}}', label: 'Customer Company', category: 'Customer', example: 'Acme Studios Ltd' },
  { token: '{{customer.email}}', label: 'Customer Email', category: 'Customer', example: 'billing@acmestudios.com' },
  { token: '{{customer.phone}}', label: 'Customer Phone', category: 'Customer', example: '+234 801 234 5678' },
  { token: '{{customer.address}}', label: 'Customer Address', category: 'Customer', example: '12 Victoria Island, Lagos, Nigeria' },
  { token: '{{customer.tax_id}}', label: 'Customer Tax ID', category: 'Customer', example: 'TIN-1029384' },
  { token: '{{contact.name}}', label: 'Primary Contact Name', category: 'Customer', example: 'Adaeze Okafor' },
  { token: '{{contact.email}}', label: 'Primary Contact Email', category: 'Customer', example: 'adaeze@acmestudios.com' },
  { token: '{{workspace.name}}', label: 'Workspace / Agency Name', category: 'Workspace', example: 'CRM Studio' },
  { token: '{{document.number}}', label: 'Document Number', category: 'Document', example: 'PROP-2026-0001' },
  { token: '{{document.title}}', label: 'Document Title', category: 'Document', example: 'Brand & Web Platform Redesign' },
  { token: '{{document.date}}', label: 'Issue Date', category: 'Document', example: '2026-12-08' },
  { token: '{{document.expiry_date}}', label: 'Valid Until / Expiry', category: 'Document', example: '2026-12-22' },
  { token: '{{document.total}}', label: 'Total Value', category: 'Document', example: '₦1,500,000.00' },
  { token: '{{contract.start_date}}', label: 'Contract Start Date', category: 'Contract', example: '2027-01-01' },
  { token: '{{contract.end_date}}', label: 'Contract End Date', category: 'Contract', example: '2027-12-31' },
  { token: '{{contract.value}}', label: 'Contract Value', category: 'Contract', example: '₦6,000,000.00' },
];

export interface MergeFieldContext {
  customer?: {
    companyName?: string;
    email?: string;
    phone?: string;
    address?: string;
    taxId?: string;
  };
  contact?: {
    name?: string;
    email?: string;
  };
  workspace?: {
    name?: string;
  };
  document?: {
    number?: string;
    title?: string;
    date?: string;
    expiryDate?: string;
    total?: string;
  };
  contract?: {
    startDate?: string;
    endDate?: string;
    value?: string;
  };
}

export function resolveMergeFields(template: string, ctx: MergeFieldContext): string {
  if (!template || !template.includes('{{')) return template;
  const map: Record<string, string> = {
    'customer.company_name': ctx.customer?.companyName ?? '',
    'customer.email': ctx.customer?.email ?? '',
    'customer.phone': ctx.customer?.phone ?? '',
    'customer.address': ctx.customer?.address ?? '',
    'customer.tax_id': ctx.customer?.taxId ?? '',
    'contact.name': ctx.contact?.name ?? '',
    'contact.email': ctx.contact?.email ?? '',
    'workspace.name': ctx.workspace?.name ?? '',
    'document.number': ctx.document?.number ?? '',
    'document.title': ctx.document?.title ?? '',
    'document.date': ctx.document?.date ?? '',
    'document.expiry_date': ctx.document?.expiryDate ?? '',
    'document.total': ctx.document?.total ?? '',
    'contract.start_date': ctx.contract?.startDate ?? '',
    'contract.end_date': ctx.contract?.endDate ?? '',
    'contract.value': ctx.contract?.value ?? '',
  };
  return template.replace(/\{\{\s*([a-z0-9_.]+)\s*\}\}/gi, (match, key: string) => {
    const k = key.toLowerCase();
    return Object.prototype.hasOwnProperty.call(map, k) ? (map[k] ?? '') : match;
  });
}

// ============================================================================
// 5.1 Block-Based Proposals & Templates
// ============================================================================

export const PROPOSAL_STATUSES = ['draft', 'sent', 'viewed', 'accepted', 'declined', 'expired', 'converted'] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

export const PROPOSAL_BLOCK_TYPES = ['cover', 'rich_text', 'pricing_table', 'milestones', 'image_gallery', 'terms', 'signature'] as const;
export type ProposalBlockType = (typeof PROPOSAL_BLOCK_TYPES)[number];

export const proposalPricingItemSchema = z.object({
  id: z.string().min(1),
  catalogItemId: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2000).optional().default(''),
  quantity: z.number().positive().default(1),
  minQuantity: z.number().positive().optional().default(1),
  maxQuantity: z.number().positive().optional().default(100),
  unit: z.string().max(32).optional().default('unit'),
  unitPriceMinor: z.number().int().min(0).default(0),
  discountBps: z.number().int().min(0).max(10_000).optional().default(0),
  taxRateIds: z.array(z.string()).optional().default([]),
  isOptional: z.boolean().optional().default(false),
  isSelected: z.boolean().optional().default(true),
  allowQuantityChange: z.boolean().optional().default(false),
});
export type ProposalPricingItem = z.infer<typeof proposalPricingItemSchema>;

export const proposalCoverBlockSchema = z.object({
  id: z.string().min(1),
  type: z.literal('cover'),
  title: z.string().max(240).default('Project Proposal'),
  subtitle: z.string().max(400).default('Prepared exclusively for {{customer.company_name}}'),
  preparedFor: z.string().max(200).default('{{customer.company_name}}'),
  preparedBy: z.string().max(200).default('{{workspace.name}}'),
  badgeText: z.string().max(80).optional().default('PROPOSAL'),
  coverImageUrl: z.string().max(1000).optional().default(''),
  accentColor: z.string().max(24).optional().default('#4b5bd6'),
});

export const proposalRichTextBlockSchema = z.object({
  id: z.string().min(1),
  type: z.literal('rich_text'),
  heading: z.string().max(200).optional().default('Executive Summary'),
  html: z.string().max(50_000).default('<p>Describe the scope, goals, and approach for {{customer.company_name}}.</p>'),
});

export const proposalPricingTableBlockSchema = z.object({
  id: z.string().min(1),
  type: z.literal('pricing_table'),
  heading: z.string().max(200).optional().default('Investment & Options'),
  description: z.string().max(1000).optional().default('Toggle optional add-ons or adjust quantities to customize your package.'),
  allowQuantityEdit: z.boolean().optional().default(true),
  items: z.array(proposalPricingItemSchema).default([]),
});

export const proposalMilestoneItemSchema = z.object({
  id: z.string().min(1),
  title: z.string().trim().min(1).max(200),
  description: z.string().max(1000).optional().default(''),
  durationLabel: z.string().max(80).optional().default('Week 1'),
  dueDate: z.string().nullable().optional(),
  deliverable: z.string().max(200).optional().default(''),
});

export const proposalMilestonesBlockSchema = z.object({
  id: z.string().min(1),
  type: z.literal('milestones'),
  heading: z.string().max(200).optional().default('Project Timeline & Milestones'),
  items: z.array(proposalMilestoneItemSchema).default([]),
});

export const proposalImageItemSchema = z.object({
  id: z.string().min(1),
  url: z.string().max(1000),
  caption: z.string().max(240).optional().default(''),
});

export const proposalImageGalleryBlockSchema = z.object({
  id: z.string().min(1),
  type: z.literal('image_gallery'),
  heading: z.string().max(200).optional().default('Visual Showcase'),
  columns: z
    .union([z.literal(2), z.literal(3)])
    .optional()
    .default(2),
  images: z.array(proposalImageItemSchema).default([]),
});

export const proposalTermsBlockSchema = z.object({
  id: z.string().min(1),
  type: z.literal('terms'),
  heading: z.string().max(200).optional().default('Terms & Conditions'),
  html: z.string().max(50_000).default('<p>50% deposit due upon acceptance. Remaining balance due upon completion. Valid until {{document.expiry_date}}.</p>'),
});

export const proposalSignatureBlockSchema = z.object({
  id: z.string().min(1),
  type: z.literal('signature'),
  heading: z.string().max(200).optional().default('Approval & E-Signature'),
  prompt: z.string().max(400).optional().default('Sign below to accept this proposal and authorize commencement of work.'),
  requireTypedName: z.boolean().optional().default(true),
  allowDrawnSignature: z.boolean().optional().default(true),
  showDate: z.boolean().optional().default(true),
});

export const proposalBlockSchema = z.discriminatedUnion('type', [
  proposalCoverBlockSchema,
  proposalRichTextBlockSchema,
  proposalPricingTableBlockSchema,
  proposalMilestonesBlockSchema,
  proposalImageGalleryBlockSchema,
  proposalTermsBlockSchema,
  proposalSignatureBlockSchema,
]);
export type ProposalBlock = z.infer<typeof proposalBlockSchema>;

export const createProposalTemplateSchema = z.object({
  name: z.string().trim().min(1, 'Template name is required').max(160),
  description: z.string().max(500).optional().default(''),
  category: z.string().max(80).optional().default('General'),
  currency: z.string().trim().length(3).optional().default('NGN'),
  blocks: z.array(proposalBlockSchema).min(1, 'At least one block is required'),
});
export const updateProposalTemplateSchema = partialSchema(createProposalTemplateSchema);

export interface ProposalTemplateDto {
  id: string;
  name: string;
  description: string;
  category: string;
  currency: string;
  blocks: ProposalBlock[];
  createdAt: string;
  updatedAt: string;
}

export const createProposalSchema = z.object({
  customerId: z.string().uuid('Customer is required'),
  leadId: z.string().uuid().nullable().optional(),
  projectId: z.string().uuid().nullable().optional(),
  templateId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1, 'Proposal title is required').max(200),
  issueDate: z.string().optional(),
  expiryDate: z.string().optional(),
  currency: z.string().trim().length(3).optional().default('NGN'),
  discountType: z.enum(['none', 'percent', 'fixed']).optional().default('none'),
  discountValue: z.number().int().min(0).optional().default(0),
  discountTiming: z.enum(['before_tax', 'after_tax']).optional().default('before_tax'),
  adjustmentMinor: z.number().int().optional().default(0),
  notes: z.string().max(4000).optional().default(''),
  templateKey: z.enum(['studio_minimal', 'executive_classic', 'bold_brand', 'compact']).optional().default('studio_minimal'),
  blocks: z.array(proposalBlockSchema).min(1, 'At least one block is required'),
  status: z.enum(['draft', 'sent']).optional().default('draft'),
});
export const updateProposalSchema = partialSchema(createProposalSchema);

export const acceptProposalSchema = z.object({
  documentVersion: z.number().int().positive(),
  signerName: z.string().trim().min(2, 'Full name is required').max(140),
  signerEmail: z.string().trim().email('Valid email is required'),
  signerTitle: z.string().trim().max(120).optional().default(''),
  signatureType: z.enum(['drawn', 'typed']).optional().default('typed'),
  signatureData: z.string().trim().min(2, 'Signature is required').max(150_000),
  selectedPricingSelections: z
    .array(
      z.object({
        blockId: z.string(),
        itemId: z.string(),
        isSelected: z.boolean(),
        quantity: z.number().positive(),
      }),
    )
    .optional(),
});

export const declineProposalSchema = z.object({
  documentVersion: z.number().int().positive(),
  reason: z.string().max(1500).optional().default(''),
});

export const convertProposalSchema = z.object({
  createEstimate: z.boolean().optional().default(false),
  createInvoice: z.boolean().optional().default(false),
  createContract: z.boolean().optional().default(false),
  createProject: z.boolean().optional().default(false),
  projectName: z.string().trim().max(120).optional(),
  projectKey: z.string().trim().max(8).optional(),
  invoiceDueDays: z.number().int().min(0).max(365).optional().default(14),
  contractStartDate: z.string().optional(),
  contractEndDate: z.string().optional(),
  contractTitle: z.string().trim().max(200).optional(),
});

export interface ProposalDto {
  id: string;
  customerId: string;
  customerName: string;
  leadId: string | null;
  projectId: string | null;
  templateId: string | null;
  proposalNumber: string;
  publicToken: string;
  title: string;
  status: ProposalStatus;
  issueDate: string;
  expiryDate: string;
  currency: string;
  subtotalMinor: number;
  discountType: DiscountType;
  discountValue: number;
  discountTiming: DiscountTiming;
  discountMinor: number;
  taxTotalMinor: number;
  adjustmentMinor: number;
  totalMinor: number;
  taxBreakdown: TaxBreakdownEntry[];
  notes: string;
  templateKey: PdfTemplateKey;
  blocks: ProposalBlock[];
  acceptedAt: string | null;
  acceptedByName: string | null;
  acceptedByEmail: string | null;
  acceptedByTitle: string | null;
  signatureType: 'drawn' | 'typed' | null;
  signatureData: string | null;
  acceptedIp: string | null;
  acceptedUserAgent: string | null;
  documentHash: string | null;
  declinedAt: string | null;
  declineReason: string | null;
  convertedEstimateId: string | null;
  convertedInvoiceId: string | null;
  convertedContractId: string | null;
  convertedProjectId: string | null;
  sentAt: string | null;
  viewedAt: string | null;
  viewCount: number;
  pdfVersion: number;
  createdAt: string;
  updatedAt: string;
}

export interface EngagementCommentDto {
  id: string;
  authorType: 'staff' | 'client';
  authorName: string;
  authorEmail: string;
  body: string;
  createdAt: string;
}

export interface PublicProposalPayload {
  portalAccess?: { documents: boolean; approvals: boolean };
  proposal: ProposalDto;
  resolvedBlocks: ProposalBlock[];
  workspace: {
    name: string;
    brandColor: string;
    logoUrl: string | null;
    companyAddress: string;
    footerText: string;
  };
  customer: {
    companyName: string;
    email: string;
    phone: string;
    billingAddress: Record<string, string>;
  };
  taxRates: Array<{ id: string; name: string; rateBps: number; taxType: string }>;
  comments: EngagementCommentDto[];
  pdfUrl: string;
  htmlUrl?: string;
}

// ============================================================================
// 5.2 Contracts & Legal E-Signatures
// ============================================================================

export const CONTRACT_STATUSES = ['draft', 'sent', 'viewed', 'signed', 'active', 'expiring_soon', 'expired', 'terminated'] as const;
export type ContractStatus = (typeof CONTRACT_STATUSES)[number];

export const CONTRACT_TYPES = ['Master Services Agreement', 'Retainer', 'Statement of Work', 'NDA', 'Service Level Agreement', 'Custom'] as const;

export const createContractTemplateSchema = z.object({
  name: z.string().trim().min(1, 'Template name is required').max(160),
  contractType: z.string().trim().max(80).optional().default('Master Services Agreement'),
  description: z.string().max(500).optional().default(''),
  bodyHtml: z.string().min(1, 'Contract body is required').max(100_000),
  defaultTerms: z.string().max(10_000).optional().default(''),
  defaultRenewalNoticeDays: z.number().int().min(1).max(365).optional().default(30),
});
export const updateContractTemplateSchema = partialSchema(createContractTemplateSchema);

export interface ContractTemplateDto {
  id: string;
  name: string;
  contractType: string;
  description: string;
  bodyHtml: string;
  defaultTerms: string;
  defaultRenewalNoticeDays: number;
  createdAt: string;
  updatedAt: string;
}

export const createContractSchema = z.object({
  customerId: z.string().uuid('Customer is required'),
  projectId: z.string().uuid().nullable().optional(),
  sourceProposalId: z.string().uuid().nullable().optional(),
  templateId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1, 'Contract title is required').max(200),
  contractType: z.string().trim().max(80).optional().default('Master Services Agreement'),
  startDate: z.string().min(8, 'Start date is required'),
  endDate: z.string().nullable().optional(),
  autoRenew: z.boolean().optional().default(false),
  renewalNoticeDays: z.number().int().min(1).max(365).optional().default(30),
  valueMinor: z.number().int().min(0).optional().default(0),
  currency: z.string().trim().length(3).optional().default('NGN'),
  bodyHtml: z.string().min(1, 'Contract content is required').max(100_000),
  terms: z.string().max(10_000).optional().default(''),
  notes: z.string().max(4000).optional().default(''),
  status: z.enum(['draft', 'sent']).optional().default('draft'),
});
export const updateContractSchema = partialSchema(createContractSchema);

export const signContractSchema = z.object({
  documentVersion: z.number().int().positive(),
  signerName: z.string().trim().min(2, 'Full legal name is required').max(140),
  signerEmail: z.string().trim().email('Valid email is required'),
  signerTitle: z.string().trim().max(120).optional().default(''),
  signatureType: z.enum(['drawn', 'typed']).default('typed'),
  signatureData: z.string().trim().min(2, 'Signature is required').max(150_000),
  agreedToTerms: z.boolean().refine(v => v === true, 'You must confirm agreement to the contract terms'),
});

export const countersignContractSchema = z.object({
  signerName: z.string().trim().min(2).max(140),
  signerTitle: z.string().trim().max(120).optional().default('Authorized Representative'),
  signatureType: z.enum(['drawn', 'typed']).optional().default('typed'),
  signatureData: z.string().trim().min(2).max(150_000),
});

export interface ContractRenewalAlertDto {
  id: string;
  contractId: string;
  contractNumber: string;
  contractTitle: string;
  daysBeforeExpiry: number;
  status: 'queued' | 'sent' | 'dismissed';
  message: string;
  scheduledAt: string;
  sentAt: string | null;
}

export interface ContractDto {
  id: string;
  customerId: string;
  customerName: string;
  projectId: string | null;
  sourceProposalId: string | null;
  templateId: string | null;
  contractNumber: string;
  publicToken: string;
  title: string;
  contractType: string;
  status: ContractStatus;
  startDate: string;
  endDate: string | null;
  autoRenew: boolean;
  renewalNoticeDays: number;
  valueMinor: number;
  currency: string;
  bodyHtml: string;
  resolvedBodyHtml: string;
  terms: string;
  notes: string;
  documentHash: string;
  signedAt: string | null;
  signedByName: string | null;
  signedByEmail: string | null;
  signedByTitle: string | null;
  signatureType: 'drawn' | 'typed' | null;
  signatureData: string | null;
  signedIp: string | null;
  signedUserAgent: string | null;
  certificateHash: string | null;
  countersignedByName: string | null;
  countersignedByTitle: string | null;
  countersignedAt: string | null;
  countersignatureData: string | null;
  renewalAlertSentAt: string | null;
  sentAt: string | null;
  viewedAt: string | null;
  viewCount: number;
  pdfVersion: number;
  createdAt: string;
  updatedAt: string;
}

export interface PublicContractPayload {
  integrity?: 'verified' | 'unsigned' | 'mismatch';
  portalAccess?: { documents: boolean; approvals: boolean };
  contract: ContractDto;
  workspace: {
    name: string;
    brandColor: string;
    logoUrl: string | null;
    companyAddress: string;
    taxId: string;
    footerText: string;
  };
  customer: {
    companyName: string;
    email: string;
    phone: string;
    taxId: string;
    billingAddress: Record<string, string>;
  };
  comments: Array<{ id: string; authorType: 'staff' | 'client'; authorName: string; authorEmail: string; body: string; createdAt: string }>;
  pdfUrl: string;
  htmlUrl?: string;
  certificatePdfUrl: string | null;
}

// ============================================================================
// 5.3 Authenticated Client Portal (/portal)
// ============================================================================

export const PORTAL_PERMISSION_KEYS = [
  'projects',
  'proposals',
  'estimates',
  'invoices',
  'credit_notes',
  'contracts',
  'tickets',
  'documents',
  'approvals',
] as const;
export type PortalPermissionKey = (typeof PORTAL_PERMISSION_KEYS)[number];

export type PortalPermissionsMap = Record<PortalPermissionKey, boolean>;

export const DEFAULT_PORTAL_PERMISSIONS: PortalPermissionsMap = {
  projects: true,
  proposals: true,
  estimates: true,
  invoices: true,
  credit_notes: true,
  contracts: true,
  tickets: true,
  documents: true,
  approvals: true,
};

export const PROJECT_PORTAL_VISIBILITY_KEYS = [
  'visibleInPortal',
  'showTasks',
  'showMilestones',
  'showFiles',
  'showDiscussions',
  'allowClientComments',
] as const;
export type ProjectPortalVisibilityKey = (typeof PROJECT_PORTAL_VISIBILITY_KEYS)[number];
export type ProjectPortalVisibility = Record<ProjectPortalVisibilityKey, boolean>;

export const DEFAULT_PROJECT_PORTAL_VISIBILITY: ProjectPortalVisibility = {
  visibleInPortal: true,
  showTasks: true,
  showMilestones: true,
  showFiles: true,
  showDiscussions: true,
  allowClientComments: true,
};

export function normalizePortalPermissions(raw?: Record<string, boolean> | null): PortalPermissionsMap {
  const out = { ...DEFAULT_PORTAL_PERMISSIONS };
  if (!raw) return out;
  for (const key of PORTAL_PERMISSION_KEYS) {
    if (typeof raw[key] === 'boolean') {
      out[key] = raw[key];
    }
  }
  return out;
}

// Existing records predate explicit document and approval grants. Preserve their
// effective access on read. New secondary assignments are an explicit allowlist.
export function assignedPortalPermissions(raw: Record<string, boolean> = {}): PortalPermissionsMap {
  const out = { ...DEFAULT_PORTAL_PERMISSIONS };
  for (const key of PORTAL_PERMISSION_KEYS) out[key] = raw[key] === true;
  return out;
}

export function portalAccessPreview(contact: { portalEnabled: boolean; isPrimary: boolean; portalPermissions?: Record<string, boolean> }) {
  const raw = contact.portalPermissions;
  const legacy = contact.portalEnabled && PORTAL_PERMISSION_KEYS.some(key => typeof raw?.[key] !== 'boolean');
  const current = normalizePortalPermissions(raw);
  const suggested = contact.isPrimary || contact.portalEnabled || raw?.suspended ? current : assignedPortalPermissions(raw);
  return { legacy, current, suggested };
}

export function normalizeProjectPortalVisibility(raw?: Record<string, boolean> | null): ProjectPortalVisibility {
  const out = { ...DEFAULT_PROJECT_PORTAL_VISIBILITY };
  if (!raw) return out;
  for (const key of PROJECT_PORTAL_VISIBILITY_KEYS) {
    if (typeof raw[key] === 'boolean') {
      out[key] = raw[key];
    }
  }
  return out;
}

export const updateContactPortalAccessSchema = z
  .object({
    portalEnabled: z.boolean(),
    revoke: z.boolean().optional(),
    password: z.string().min(8, 'Password must be at least 8 characters').max(128).optional(),
    permissions: z.record(z.string(), z.boolean()).optional(),
  })
  .refine(v => !v.revoke || (!v.portalEnabled && !v.password && !v.permissions), 'Revocation cannot include sign-in, a password or grants');

export const portalLoginSchema = z.object({
  email: z.string().trim().email('Valid email is required').toLowerCase(),
  password: z.string().min(1, 'Password is required'),
  turnstileToken: z.string().max(2048).optional(),
});

export const portalMagicLinkRequestSchema = z.object({
  email: z.string().trim().email('Valid email is required').toLowerCase(),
  turnstileToken: z.string().max(2048).optional(),
});

export const portalMagicLinkVerifySchema = z.object({
  token: z.string().min(16, 'Invalid magic link token'),
});

export const updateProjectPortalVisibilitySchema = z.object({
  visibleInPortal: z.boolean().optional(),
  showTasks: z.boolean().optional(),
  showMilestones: z.boolean().optional(),
  showFiles: z.boolean().optional(),
  showDiscussions: z.boolean().optional(),
  allowClientComments: z.boolean().optional(),
});

export const createProjectDiscussionSchema = z.object({
  body: z.string().trim().min(1, 'Message is required').max(4000),
  visibleToClient: z.boolean().optional().default(true),
});

export const PORTAL_TICKET_STATUSES = ['open', 'in_progress', 'answered', 'on_hold', 'closed'] as const;
export type PortalTicketStatus = (typeof PORTAL_TICKET_STATUSES)[number];

export const PORTAL_TICKET_PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;
export type PortalTicketPriority = (typeof PORTAL_TICKET_PRIORITIES)[number];

export const createPortalTicketSchema = z.object({
  subject: z.string().trim().min(2, 'Subject is required').max(200),
  departmentId: z.string().uuid().nullable().optional(),
  department: z.string().trim().max(80).optional().default('General Support'),
  priority: z.enum(PORTAL_TICKET_PRIORITIES).optional().default('medium'),
  projectId: z.string().uuid().nullable().optional(),
  description: z.string().trim().min(2, 'Please describe your request').max(15_000),
  descriptionHtml: z.string().max(60_000).optional(),
});

export const createPortalTicketReplySchema = z.object({
  body: z.string().trim().min(1, 'Reply message is required').max(15_000),
  bodyHtml: z.string().max(60_000).optional(),
});

export interface PortalPublicDepartmentDto {
  id: string;
  name: string;
  description: string;
  color: string;
  isDefault: boolean;
}

export const impersonatePortalSchema = z.object({
  contactId: z.string().uuid().optional(),
  reason: z.string().trim().max(300).optional().default(''),
});

export interface PortalImpersonationInfo {
  staffUserId: string;
  staffName: string;
  staffEmail: string;
  reason: string;
  startedAt: string;
  expiresAt: string;
}

export interface ClientPortalPreferencesDto {
  theme: UserThemeMode;
  accent: UserAccentKey;
  density: UserDensity;
  timezone: string;
  dateFormat: UserDateFormat;
  notifyInvoiceIssued: boolean;
  notifyProposalSent: boolean;
  notifyProjectUpdates: boolean;
  notifyTicketReplies: boolean;
}

export const DEFAULT_CLIENT_PORTAL_PREFERENCES: ClientPortalPreferencesDto = {
  theme: 'system',
  accent: 'workspace',
  density: 'comfortable',
  timezone: 'UTC',
  dateFormat: 'MMM D, YYYY',
  notifyInvoiceIssued: true,
  notifyProposalSent: true,
  notifyProjectUpdates: true,
  notifyTicketReplies: true,
};

export function normalizeClientPortalPreferences(raw?: Record<string, unknown> | null): ClientPortalPreferencesDto {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    theme: USER_THEME_MODES.includes(src.theme as UserThemeMode) ? (src.theme as UserThemeMode) : DEFAULT_CLIENT_PORTAL_PREFERENCES.theme,
    accent: USER_ACCENT_KEYS.includes(src.accent as UserAccentKey) ? (src.accent as UserAccentKey) : DEFAULT_CLIENT_PORTAL_PREFERENCES.accent,
    density: USER_DENSITIES.includes(src.density as UserDensity) ? (src.density as UserDensity) : DEFAULT_CLIENT_PORTAL_PREFERENCES.density,
    timezone:
      typeof src.timezone === 'string' && src.timezone.trim().length >= 2 ? src.timezone.trim().slice(0, 64) : DEFAULT_CLIENT_PORTAL_PREFERENCES.timezone,
    dateFormat: USER_DATE_FORMATS.includes(src.dateFormat as UserDateFormat)
      ? (src.dateFormat as UserDateFormat)
      : DEFAULT_CLIENT_PORTAL_PREFERENCES.dateFormat,
    notifyInvoiceIssued: typeof src.notifyInvoiceIssued === 'boolean' ? src.notifyInvoiceIssued : DEFAULT_CLIENT_PORTAL_PREFERENCES.notifyInvoiceIssued,
    notifyProposalSent: typeof src.notifyProposalSent === 'boolean' ? src.notifyProposalSent : DEFAULT_CLIENT_PORTAL_PREFERENCES.notifyProposalSent,
    notifyProjectUpdates: typeof src.notifyProjectUpdates === 'boolean' ? src.notifyProjectUpdates : DEFAULT_CLIENT_PORTAL_PREFERENCES.notifyProjectUpdates,
    notifyTicketReplies: typeof src.notifyTicketReplies === 'boolean' ? src.notifyTicketReplies : DEFAULT_CLIENT_PORTAL_PREFERENCES.notifyTicketReplies,
  };
}

export function contactPortalPreferences(customFields: Record<string, unknown> | undefined, contactId: string) {
  const bag = customFields?.__portalPrefs;
  const raw = bag && typeof bag === 'object' ? (bag as Record<string, unknown>)[contactId] : undefined;
  return normalizeClientPortalPreferences(raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : undefined);
}

interface NoticeContact {
  id: string;
  email: string;
  emailOptIn: boolean;
  portalEnabled: boolean;
  portalPermissions?: Record<string, boolean>;
}
interface PortalNotice {
  contactId?: string | null;
  eventType: string;
  documentType?: string | null;
  recipient: string;
}

// Recheck at delivery (including queue and retry) since preferences and access can change after scheduling.
export function allowsPortalNotice(contact: NoticeContact, fields: Record<string, unknown>, log: PortalNotice) {
  if (log.documentType === 'subscription_change') {
    return (
      contact.portalEnabled &&
      contact.emailOptIn &&
      contact.email.toLowerCase() === log.recipient.toLowerCase() &&
      normalizePortalPermissions(contact.portalPermissions).invoices &&
      contactPortalPreferences(fields, contact.id).notifyInvoiceIssued
    );
  }
  if (log.eventType === 'portal.magic_link') return contact.portalEnabled && contact.email.toLowerCase() === log.recipient.toLowerCase();
  if (!contact.portalEnabled && !contact.portalPermissions?.revoked && !contact.portalPermissions?.suspended) return true;
  const prefs = contactPortalPreferences(fields, contact.id);
  const rights = normalizePortalPermissions(contact.portalPermissions);
  const active = contact.portalEnabled;
  switch (log.eventType) {
    case 'invoice.sent':
    case 'invoice.upcoming':
    case 'invoice.overdue':
    case 'payment.receipt':
      return active && prefs.notifyInvoiceIssued && rights.invoices && rights.documents && (log.documentType !== 'statement' || rights.credit_notes);
    case 'credit_note.sent':
      return active && rights.credit_notes && rights.documents && prefs.notifyInvoiceIssued;
    // A public signing link would otherwise grant approval outside this session.
    case 'proposal.sent':
      return active && rights.proposals && rights.documents && rights.approvals && prefs.notifyProposalSent;
    case 'estimate.sent':
      return active && rights.estimates && rights.documents && rights.approvals && prefs.notifyProposalSent;
    case 'contract.renewal_alert':
    case 'contract.sent':
      return active && rights.contracts && rights.documents && rights.approvals && prefs.notifyProposalSent;
    case 'ticket.created':
      return active && rights.tickets;
    case 'ticket.replied':
      return active && rights.tickets && prefs.notifyTicketReplies;
    default:
      return true;
  }
}

export function allowsPortalEmail(contacts: NoticeContact[], fields: Record<string, unknown>, log: PortalNotice, recipients: string[]) {
  const addresses = new Set(recipients.map(address => address.trim().toLowerCase()));
  if (log.contactId && !contacts.some(contact => contact.id === log.contactId)) return false;
  return contacts.every(contact => {
    const addressed = addresses.has(contact.email.toLowerCase());
    if (!addressed && contact.id !== log.contactId) return true;
    if (addressed && contact.portalEnabled && !contact.emailOptIn && log.eventType !== 'portal.magic_link') return false;
    return allowsPortalNotice(contact, fields, log);
  });
}

const portalAddressPatchSchema = z.object({
  street: z.string().trim().max(160).optional(),
  city: z.string().trim().max(80).optional(),
  state: z.string().trim().max(80).optional(),
  postalCode: z.string().trim().max(32).optional(),
  country: z.string().trim().max(80).optional(),
});

export const updatePortalProfileSchema = z.object({
  firstName: z.string().trim().min(1, 'First name is required').max(80).optional(),
  lastName: z.string().trim().max(80).optional(),
  title: z.string().trim().max(80).optional(),
  phone: z.string().trim().max(40).optional(),
  whatsappPhone: z.string().trim().max(40).optional(),
  emailOptIn: z.boolean().optional(),
  whatsappOptIn: z.boolean().optional(),
  company: z
    .object({
      companyName: z.string().trim().min(1).max(160).optional(),
      email: z.string().trim().email('Valid company email is required').or(z.literal('')).optional(),
      phone: z.string().trim().max(40).optional(),
      whatsappPhone: z.string().trim().max(40).optional(),
      website: z.string().trim().max(240).optional(),
      taxId: z.string().trim().max(80).optional(),
      billingAddress: portalAddressPatchSchema.optional(),
      shippingAddress: portalAddressPatchSchema.optional(),
    })
    .optional(),
  preferences: z
    .object({
      theme: z.enum(USER_THEME_MODES).optional(),
      accent: z.enum(USER_ACCENT_KEYS).optional(),
      density: z.enum(USER_DENSITIES).optional(),
      timezone: z.string().trim().min(2).max(64).optional(),
      dateFormat: z.enum(USER_DATE_FORMATS).optional(),
      notifyInvoiceIssued: z.boolean().optional(),
      notifyProposalSent: z.boolean().optional(),
      notifyProjectUpdates: z.boolean().optional(),
      notifyTicketReplies: z.boolean().optional(),
    })
    .optional(),
});

export const changePortalPasswordSchema = z.object({
  currentPassword: z.string().max(128).optional(),
  newPassword: passwordSchema,
});

export interface PortalProfileDto {
  contact: {
    id: string;
    customerId: string;
    firstName: string;
    lastName: string;
    fullName: string;
    email: string;
    title: string;
    phone: string;
    whatsappPhone: string;
    isPrimary: boolean;
    emailOptIn: boolean;
    whatsappOptIn: boolean;
    hasPassword: boolean;
    permissions: PortalPermissionsMap;
  };
  customer: {
    id: string;
    type: 'company' | 'individual';
    companyName: string;
    email: string;
    phone: string;
    whatsappPhone: string;
    website: string;
    taxId: string;
    currency: string;
    billingAddress: Record<string, string>;
    shippingAddress: Record<string, string>;
  };
  preferences: ClientPortalPreferencesDto;
}

export interface PortalSessionPayload {
  contact: {
    id: string;
    customerId: string;
    firstName: string;
    lastName: string;
    fullName: string;
    email: string;
    title: string;
    phone?: string;
    whatsappPhone?: string;
    isPrimary: boolean;
    emailOptIn?: boolean;
    whatsappOptIn?: boolean;
    hasPassword?: boolean;
    permissions: PortalPermissionsMap;
    preferences?: ClientPortalPreferencesDto;
  };
  customer: {
    id: string;
    companyName: string;
    email: string;
    currency: string;
  };
  workspace: {
    id: string;
    name: string;
    brandColor: string;
    logoUrl?: string | null;
    defaultCurrency: string;
  };
  impersonation?: PortalImpersonationInfo | null;
}

export interface ProjectDiscussionDto {
  id: string;
  projectId: string;
  authorType: 'staff' | 'client';
  authorName: string;
  body: string;
  visibleToClient: boolean;
  createdAt: string;
}

export interface PortalProjectDetailDto {
  pendingReviews?: number;
  id: string;
  key: string;
  name: string;
  description: string;
  color: string;
  status: string;
  startDate: string | null;
  dueDate: string | null;
  visibility: ProjectPortalVisibility;
  taskProgress: { total: number; done: number };
  tasks: Array<{ id: string; key: string; title: string; status: string; priority: string; dueDate: string | null }>;
  milestones: Array<{ id: string; name: string; dueDate: string | null; completedAt: string | null }>;
  files: Array<{ id: string; name: string; mimeType: string; sizeBytes: number; createdAt: string }>;
  discussions: ProjectDiscussionDto[];
}

export interface PortalTicketReplyDto {
  id: string;
  ticketId: string;
  authorType: 'staff' | 'client';
  authorName: string;
  body: string;
  bodyHtml?: string | null;
  createdAt: string;
}

export interface PortalTicketDto {
  id: string;
  ticketNumber: string;
  customerId: string;
  contactId: string | null;
  projectId: string | null;
  departmentId?: string | null;
  subject: string;
  department: string;
  priority: PortalTicketPriority;
  status: PortalTicketStatus;
  description: string;
  descriptionHtml?: string | null;
  replies: PortalTicketReplyDto[];
  createdAt: string;
  updatedAt: string;
}

export interface PortalDashboardPayload {
  summary: {
    activeProjects: number;
    openProposals: number;
    openEstimates: number;
    unpaidInvoicesCount: number;
    outstandingBalanceMinor: number;
    totalPaidMinor: number;
    availableCreditMinor: number;
    activeContracts: number;
    pendingSignatureContracts: number;
    openTickets: number;
    currency: string;
  };
  recentInvoices: Array<{
    id: string;
    invoiceNumber: string;
    publicToken: string;
    status: string;
    dueDate: string;
    currency: string;
    totalMinor: number;
    balanceDueMinor: number;
  }>;
  recentProposals: Array<{
    id: string;
    proposalNumber: string;
    publicToken: string;
    title: string;
    status: ProposalStatus;
    totalMinor: number;
    currency: string;
    expiryDate: string;
  }>;
  recentContracts: Array<{
    id: string;
    contractNumber: string;
    publicToken: string;
    title: string;
    status: ContractStatus;
    startDate: string;
    endDate: string | null;
  }>;
  billingHistory?: Array<{
    month: string;
    label: string;
    invoicedMinor: number;
    paidMinor: number;
  }>;
  invoiceStatusBreakdown?: Array<{
    status: string;
    label: string;
    count: number;
    amountMinor: number;
    color: string;
  }>;
  projectSummaries?: Array<{
    id: string;
    key: string;
    name: string;
    color: string;
    status: string;
    dueDate: string | null;
    totalTasks: number;
    doneTasks: number;
    progressPct: number;
    completedMilestones: number;
    totalMilestones: number;
  }>;
  recentEstimates?: Array<{
    id: string;
    estimateNumber: string;
    publicToken: string;
    status: string;
    expiryDate: string;
    currency: string;
    totalMinor: number;
  }>;
  recentTickets?: Array<{
    id: string;
    ticketNumber: string;
    subject: string;
    priority: PortalTicketPriority;
    status: PortalTicketStatus;
    updatedAt: string;
  }>;
  upcomingMilestones?: Array<{
    id: string;
    projectId: string;
    projectName: string;
    name: string;
    dueDate: string | null;
  }>;
  actionItems?: Array<{
    id: string;
    kind: 'invoice' | 'proposal' | 'contract' | 'estimate' | 'ticket' | 'review';
    severity: 'warning' | 'info' | 'danger';
    title: string;
    subtitle: string;
    href?: string;
    portalRoute?: string;
  }>;
}

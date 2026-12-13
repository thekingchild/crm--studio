import { randomUUID, timingSafeEqual } from 'node:crypto';
import {
  and,
  asc,
  cannedReplies,
  contacts,
  customers,
  desc,
  emailPipingConfigs,
  eq,
  inArray,
  isNull,
  kbArticles,
  kbArticleVotes,
  kbCategories,
  portalTicketReplies,
  portalTickets,
  slaContracts,
  slaPolicies,
  sql,
  ticketDepartments,
  type CannedReplyRow,
  type DbClient,
  type EmailPipingConfigRow,
  type KbArticleRow,
  type KbCategoryRow,
  type PortalTicketReplyRow,
  type PortalTicketRow,
  type SlaContractRow,
  type SlaPolicyRow,
  type TicketDepartmentRow,
} from '@crm-studio/db';
import {
  ACTIVE_HELPDESK_TICKET_STATUSES,
  addSlaMinutes,
  computeEffectiveSlaContractStatus,
  computeTicketSlaState,
  DEFAULT_SLA_POLICY_PRESETS,
  resolveCustomerSlaEntitlement,
  slugifyText,
  type CannedReplyDto,
  type DepartmentAutoAssignMode,
  type EmailPipingConfigDto,
  type HelpdeskQueueCountsDto,
  type HelpdeskTicketDto,
  type HelpdeskTicketReplyDto,
  type KbArticleDto,
  type KbArticleStatus,
  type KbCategoryDto,
  type KbVisibility,
  type PortalPublicDepartmentDto,
  type PortalTicketPriority,
  type PortalTicketStatus,
  type SlaBusinessHoursConfig,
  type SlaBusinessHoursMode,
  type SlaContractDto,
  type SlaContractStatus,
  type SlaPolicyDto,
  type SlaPriorityTargetsMap,
  type TicketDepartmentDto,
  type TicketSource,
} from '@crm-studio/shared';
import type { Env } from '../config/env.js';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import { sanitizeHtml } from '../lib/sanitize.js';
import type { BillingStore } from './billing-store.js';
import type { CrmStore } from './crm-store.js';
import type { PmStore } from './pm-store.js';

export class HelpdeskError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

type ImapEndpoint = {
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  imapUser: string;
};

function requireReplacementImapPassword(
  previous: (ImapEndpoint & { imapPasswordEnc: string | null }) | undefined,
  patch: Partial<ImapEndpoint> & { imapPassword?: string },
) {
  if (!previous?.imapPasswordEnc || patch.imapPassword) return;
  const endpointChanged =
    (patch.imapHost !== undefined && patch.imapHost.trim().toLowerCase() !== previous.imapHost.trim().toLowerCase()) ||
    (patch.imapPort !== undefined && patch.imapPort !== previous.imapPort) ||
    (patch.imapSecure !== undefined && patch.imapSecure !== previous.imapSecure) ||
    (patch.imapUser !== undefined && patch.imapUser.trim() !== previous.imapUser.trim());
  if (endpointChanged) {
    throw new HelpdeskError(400, 'IMAP_PASSWORD_REQUIRED', 'Enter the mailbox password to change its host, port, username, or TLS mode.');
  }
}

function maskSecret(plaintext: string | null): string {
  if (!plaintext) return '';
  if (plaintext.length <= 6) return '••••••';
  return `${plaintext.slice(0, 4)}••••${plaintext.slice(-4)}`;
}

export interface CreateDepartmentInput {
  name: string;
  email?: string;
  fromName?: string;
  replyToEmail?: string;
  description?: string;
  color?: string;
  defaultPriority?: PortalTicketPriority;
  autoAssignMode?: DepartmentAutoAssignMode;
  defaultAssigneeId?: string | null;
  slaPolicyId?: string | null;
  slaFirstResponseMinutes?: number;
  slaResolutionMinutes?: number;
  isDefault?: boolean;
  isActive?: boolean;
  isPublic?: boolean;
  autoReplyEnabled?: boolean;
  imapEnabled?: boolean;
  imapHost?: string;
  imapPort?: number;
  imapSecure?: boolean;
  imapUser?: string;
  imapPassword?: string;
  imapFolder?: string;
  imapDeleteAfterImport?: boolean;
}

export type UpdateDepartmentInput = Partial<CreateDepartmentInput>;

const DEFAULT_DEPARTMENTS: Array<
  Required<
    Pick<
      CreateDepartmentInput,
      | 'name'
      | 'email'
      | 'description'
      | 'color'
      | 'defaultPriority'
      | 'autoAssignMode'
      | 'slaFirstResponseMinutes'
      | 'slaResolutionMinutes'
      | 'isDefault'
      | 'isActive'
      | 'isPublic'
      | 'autoReplyEnabled'
    >
  >
> = [
  {
    name: 'General Support',
    email: '',
    description: 'General client questions, onboarding, and workspace support',
    color: '#4b5bd6',
    defaultPriority: 'medium',
    autoAssignMode: 'none',
    slaFirstResponseMinutes: 240,
    slaResolutionMinutes: 2880,
    isDefault: true,
    isActive: true,
    isPublic: true,
    autoReplyEnabled: true,
  },
  {
    name: 'Billing & Payments',
    email: '',
    description: 'Invoices, payment verification, receipts, and credit notes',
    color: '#16a34a',
    defaultPriority: 'medium',
    autoAssignMode: 'none',
    slaFirstResponseMinutes: 180,
    slaResolutionMinutes: 1440,
    isDefault: false,
    isActive: true,
    isPublic: true,
    autoReplyEnabled: true,
  },
  {
    name: 'Technical Support',
    email: '',
    description: 'Bugs, infrastructure, deployments, and integrations',
    color: '#ea580c',
    defaultPriority: 'high',
    autoAssignMode: 'none',
    slaFirstResponseMinutes: 120,
    slaResolutionMinutes: 1440,
    isDefault: false,
    isActive: true,
    isPublic: true,
    autoReplyEnabled: true,
  },
];

const DEFAULT_CANNED_REPLIES = [
  {
    title: 'Ticket Received Acknowledgement',
    shortcut: '/ack',
    body: 'Thanks for reaching out! We have logged your request and a specialist is reviewing the details now. We will follow up shortly.',
  },
  {
    title: 'Request More Details',
    shortcut: '/info',
    body: 'Could you share any screenshots, steps to reproduce, or the relevant invoice/project reference so we can resolve this quickly?',
  },
  {
    title: 'Issue Resolved Confirmation',
    shortcut: '/resolved',
    body: 'This issue has been resolved and verified on our end. Please let us know if everything looks good on yours or if you need anything else.',
  },
];

export interface CreateHelpdeskTicketInput {
  workspaceId: string;
  customerId: string;
  contactId?: string | null;
  projectId?: string | null;
  departmentId?: string | null;
  department?: string;
  assignedToId?: string | null;
  priority?: PortalTicketPriority;
  subject: string;
  description: string;
  descriptionHtml?: string | null;
  source?: TicketSource;
  emailMessageId?: string | null;
  emailReferences?: string | null;
  emailFrom?: string | null;
  emailTo?: string | null;
  tags?: string[];
  customFields?: Record<string, unknown>;
}

export interface UpdateHelpdeskTicketInput {
  status?: PortalTicketStatus;
  priority?: PortalTicketPriority;
  departmentId?: string | null;
  department?: string;
  assignedToId?: string | null;
  projectId?: string | null;
  linkedTaskId?: string | null;
  tags?: string[];
  customFields?: Record<string, unknown>;
}

export type CreateSlaPolicyInput = Omit<SlaPolicyDto, 'id' | 'createdAt' | 'updatedAt'>;
export type UpdateSlaPolicyInput = Partial<CreateSlaPolicyInput>;
export type CreateSlaContractInput = Omit<SlaContractDto, 'id' | 'slaPolicyName' | 'customerName' | 'effectiveStatus' | 'createdAt' | 'updatedAt'>;
export type UpdateSlaContractInput = Partial<CreateSlaContractInput>;

export interface SlaEntitlementPreview {
  policy: SlaPolicyDto | null;
  contract: SlaContractDto | null;
  coverage: 'contact_contract' | 'customer_contract' | 'default_policy' | 'expired_contract_fallback' | 'none';
  estimatedFirstResponseDueAt: string | null;
  estimatedResolutionDueAt: string | null;
}

export interface ReplyHelpdeskTicketInput {
  workspaceId: string;
  ticketId: string;
  authorType: 'staff' | 'client';
  authorUserId?: string | null;
  authorContactId?: string | null;
  authorName: string;
  body: string;
  bodyHtml?: string | null;
  emailMessageId?: string | null;
  isInternal?: boolean;
  source?: TicketSource;
  nextStatus?: PortalTicketStatus;
}

export interface EmailPipeInput {
  workspaceId?: string;
  fromEmail: string;
  fromName?: string;
  toEmail?: string;
  subject: string;
  bodyText?: string;
  bodyHtml?: string;
  messageId?: string;
  inReplyTo?: string;
  references?: string;
}

interface TicketListFilter {
  customerId?: string;
  status?: string;
  priority?: string;
  departmentId?: string;
  assignedToId?: string;
  search?: string;
  excludeInternalReplies?: boolean;
  deletion?: 'active' | 'trashed' | 'all';
}

export interface HelpdeskStore {
  // Departments
  listDepartments(workspaceId: string): Promise<TicketDepartmentDto[]>;
  listPublicDepartments(workspaceId: string): Promise<PortalPublicDepartmentDto[]>;
  createDepartment(workspaceId: string, data: CreateDepartmentInput): Promise<TicketDepartmentDto>;
  updateDepartment(workspaceId: string, id: string, patch: UpdateDepartmentInput): Promise<TicketDepartmentDto | null>;
  deleteDepartment(workspaceId: string, id: string): Promise<boolean>;
  getDepartmentImapCredentials(
    workspaceId: string,
    id: string,
  ): Promise<{ host: string; port: number; secure: boolean; user: string; password: string; folder: string } | null>;
  getEmailPipingImapCredentials(
    workspaceId: string,
  ): Promise<{ host: string; port: number; secure: boolean; user: string; password: string; folder: string } | null>;

  // SLA Policies (Tiers) & Customer/Contact SLA Contracts
  listSlaPolicies(workspaceId: string): Promise<SlaPolicyDto[]>;
  createSlaPolicy(workspaceId: string, data: CreateSlaPolicyInput): Promise<SlaPolicyDto>;
  updateSlaPolicy(workspaceId: string, id: string, patch: UpdateSlaPolicyInput): Promise<SlaPolicyDto | null>;
  deleteSlaPolicy(workspaceId: string, id: string): Promise<boolean>;
  listSlaContracts(workspaceId: string, filter?: { customerId?: string; status?: string }): Promise<SlaContractDto[]>;
  createSlaContract(workspaceId: string, data: CreateSlaContractInput): Promise<SlaContractDto>;
  updateSlaContract(workspaceId: string, id: string, patch: UpdateSlaContractInput): Promise<SlaContractDto | null>;
  deleteSlaContract(workspaceId: string, id: string): Promise<boolean>;
  previewSlaEntitlement(workspaceId: string, customerId: string, contactId?: string | null, priority?: PortalTicketPriority): Promise<SlaEntitlementPreview>;

  // Canned Replies
  listCannedReplies(workspaceId: string, departmentId?: string): Promise<CannedReplyDto[]>;
  createCannedReply(
    workspaceId: string,
    data: { departmentId?: string | null; title: string; shortcut?: string; body: string; createdById?: string | null },
  ): Promise<CannedReplyDto>;
  updateCannedReply(
    workspaceId: string,
    id: string,
    patch: { departmentId?: string | null; title?: string; shortcut?: string; body?: string },
  ): Promise<CannedReplyDto | null>;
  deleteCannedReply(workspaceId: string, id: string): Promise<boolean>;

  // Email Piping Config
  getEmailPipingConfig(workspaceId: string): Promise<EmailPipingConfigDto>;
  saveEmailPipingConfig(
    workspaceId: string,
    input: {
      enabled: boolean;
      inboundAddress?: string;
      webhookSecret?: string;
      imapHost?: string;
      imapPort?: number;
      imapSecure?: boolean;
      imapUser?: string;
      imapPassword?: string;
      defaultDepartmentId?: string | null;
    },
  ): Promise<EmailPipingConfigDto>;
  verifyEmailPipeSecret(secret: string | undefined, workspaceId?: string): Promise<string | null>;

  // Tickets
  setTicketTrashed(workspaceId: string, ticketId: string, trashed: boolean): Promise<boolean>;
  getTicketQueueCounts(workspaceId: string): Promise<HelpdeskQueueCountsDto>;
  listTickets(workspaceId: string, filter?: TicketListFilter): Promise<HelpdeskTicketDto[]>;
  getTicket(workspaceId: string, ticketId: string, opts?: { excludeInternalReplies?: boolean }): Promise<HelpdeskTicketDto | null>;
  createTicket(input: CreateHelpdeskTicketInput): Promise<HelpdeskTicketDto>;
  updateTicket(workspaceId: string, ticketId: string, patch: UpdateHelpdeskTicketInput): Promise<HelpdeskTicketDto | null>;
  replyTicket(input: ReplyHelpdeskTicketInput): Promise<HelpdeskTicketReplyDto | null>;
  createLinkedTask(
    workspaceId: string,
    ticketId: string,
    actorUserId: string,
    input: { projectId: string; title?: string; assigneeId?: string | null; dueDate?: string | null },
  ): Promise<{ ticket: HelpdeskTicketDto; taskId: string; taskKey: string }>;
  ingestPipedEmail(input: EmailPipeInput, resolvedWorkspaceId: string): Promise<{ action: 'replied' | 'created' | 'duplicate'; ticket: HelpdeskTicketDto }>;

  // Knowledge Base
  listKbCategories(workspaceId: string, visibility?: KbVisibility): Promise<KbCategoryDto[]>;
  createKbCategory(
    workspaceId: string,
    data: { name: string; slug?: string; description?: string; icon?: string; visibility?: KbVisibility; sortOrder?: number },
  ): Promise<KbCategoryDto>;
  updateKbCategory(
    workspaceId: string,
    id: string,
    patch: Partial<{ name: string; slug: string; description: string; icon: string; visibility: KbVisibility; sortOrder: number }>,
  ): Promise<KbCategoryDto | null>;
  deleteKbCategory(workspaceId: string, id: string): Promise<boolean>;

  listKbArticles(
    workspaceId: string,
    filter?: { categoryId?: string; visibility?: KbVisibility; status?: KbArticleStatus; search?: string },
  ): Promise<KbArticleDto[]>;
  getKbArticleBySlug(workspaceId: string, slug: string, opts?: { publicOnly?: boolean; incrementViews?: boolean }): Promise<KbArticleDto | null>;
  getKbArticleById(workspaceId: string, id: string): Promise<KbArticleDto | null>;
  createKbArticle(
    workspaceId: string,
    authorId: string | null,
    data: {
      categoryId?: string | null;
      title: string;
      slug?: string;
      summary?: string;
      bodyHtml: string;
      visibility?: KbVisibility;
      status?: KbArticleStatus;
      tags?: string[];
    },
  ): Promise<KbArticleDto>;
  updateKbArticle(
    workspaceId: string,
    id: string,
    patch: Partial<{
      categoryId: string | null;
      title: string;
      slug: string;
      summary: string;
      bodyHtml: string;
      visibility: KbVisibility;
      status: KbArticleStatus;
      tags: string[];
    }>,
  ): Promise<KbArticleDto | null>;
  deleteKbArticle(workspaceId: string, id: string): Promise<boolean>;
  voteKbArticle(workspaceId: string, slug: string, voterFingerprint: string, helpful: boolean): Promise<KbArticleDto | null>;
  listPublicKb(filter?: {
    categorySlug?: string;
    search?: string;
  }): Promise<{ workspaceId: string | null; categories: KbCategoryDto[]; articles: KbArticleDto[] }>;
  getPublicKbArticle(slug: string): Promise<{ workspaceId: string; article: KbArticleDto } | null>;
}

function stripHtmlToText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTicketNumberFromSubject(subject: string): string | null {
  const bracketed = subject.match(/\[#?([A-Z0-9]{2,12}-[A-Z0-9-]{2,32})\]/i);
  if (bracketed?.[1]) return bracketed[1].toUpperCase();
  const legacy = subject.match(/#?(TKT-[A-Z0-9-]+)/i);
  return legacy?.[1]?.toUpperCase() ?? null;
}

abstract class BaseHelpdeskStore implements HelpdeskStore {
  constructor(
    protected readonly env: Env,
    protected readonly crmStore: CrmStore,
    protected readonly pmStore: PmStore,
    protected readonly billingStore?: BillingStore,
  ) {}

  protected async allocateTicketNumber(workspaceId: string, customerId: string, fallbackSeq: () => string): Promise<string> {
    if (this.billingStore) {
      try {
        const cust = await this.crmStore.getCustomerById(workspaceId, customerId).catch(() => null);
        const rawCode = cust?.code?.trim() || cust?.companyName || '';
        const clientCode = rawCode
          ? rawCode
              .replace(/[^A-Za-z0-9]/g, '')
              .toUpperCase()
              .slice(0, 4)
          : undefined;
        return await this.billingStore.allocateDocumentNumber(workspaceId, 'ticket', { clientCode });
      } catch (err) {
        console.warn('[helpdesk-store] Falling back to sequential ticket number after allocation error:', err);
      }
    }
    return fallbackSeq();
  }

  async previewSlaEntitlement(
    workspaceId: string,
    customerId: string,
    contactId?: string | null,
    priority: PortalTicketPriority = 'medium',
  ): Promise<SlaEntitlementPreview> {
    const [policies, contracts] = await Promise.all([this.listSlaPolicies(workspaceId), this.listSlaContracts(workspaceId, { customerId })]);
    const now = new Date();
    const resolved = resolveCustomerSlaEntitlement({ policies, contracts, customerId, contactId, now });
    if (!resolved.policy) {
      return {
        policy: null,
        contract: null,
        coverage: resolved.coverage,
        estimatedFirstResponseDueAt: null,
        estimatedResolutionDueAt: null,
      };
    }
    const target = resolved.policy.targets[priority] ?? resolved.policy.targets.medium;
    const frDue = addSlaMinutes(now, target.firstResponseMinutes, resolved.policy.businessHoursMode, resolved.policy.businessHours);
    const resDue = addSlaMinutes(now, target.resolutionMinutes, resolved.policy.businessHoursMode, resolved.policy.businessHours);
    return {
      policy: resolved.policy,
      contract: resolved.contract,
      coverage: resolved.coverage,
      estimatedFirstResponseDueAt: frDue.toISOString(),
      estimatedResolutionDueAt: resDue.toISOString(),
    };
  }

  protected async computeSlaPauseUpdate(
    workspaceId: string,
    current: {
      slaPolicyId: string | null;
      status: string;
      slaPausedAt: string | null;
      slaTotalPausedMinutes: number;
      slaResolutionDueAt: string | null;
    },
    nextStatus: PortalTicketStatus,
    now: Date,
  ): Promise<{
    slaPausedAt: string | null;
    slaTotalPausedMinutes: number;
    slaResolutionDueAt: string | null;
  }> {
    let pauseStatuses: PortalTicketStatus[] = ['on_hold', 'answered'];
    if (current.slaPolicyId) {
      const policies = await this.listSlaPolicies(workspaceId);
      const matched = policies.find(p => p.id === current.slaPolicyId);
      if (matched) pauseStatuses = matched.pauseOnStatuses;
    }

    const shouldPause = pauseStatuses.includes(nextStatus);
    const wasPaused = Boolean(current.slaPausedAt);
    let slaPausedAt = current.slaPausedAt;
    let slaTotalPausedMinutes = current.slaTotalPausedMinutes;
    let slaResolutionDueAt = current.slaResolutionDueAt;

    if (shouldPause && !wasPaused && nextStatus !== 'closed') {
      slaPausedAt = now.toISOString();
    } else if (!shouldPause && wasPaused && current.slaPausedAt) {
      const pausedMins = Math.max(0, Math.round((now.getTime() - Date.parse(current.slaPausedAt)) / 60_000));
      slaTotalPausedMinutes += pausedMins;
      if (slaResolutionDueAt && pausedMins > 0) {
        slaResolutionDueAt = new Date(Date.parse(slaResolutionDueAt) + pausedMins * 60_000).toISOString();
      }
      slaPausedAt = null;
    } else if (nextStatus === 'closed') {
      slaPausedAt = null;
    }

    return { slaPausedAt, slaTotalPausedMinutes, slaResolutionDueAt };
  }

  protected decryptSafe(enc: string | null): string {
    if (!enc) return '';
    try {
      return decryptSecret(enc, this.env.ENCRYPTION_KEY);
    } catch {
      return '';
    }
  }

  protected formatPipingDto(
    rec: {
      id: string;
      enabled: boolean;
      inboundAddress: string;
      webhookSecretEnc: string | null;
      imapHost: string;
      imapPort: number;
      imapSecure: boolean;
      imapUser: string;
      imapPasswordEnc: string | null;
      defaultDepartmentId: string | null;
      lastPolledAt: string | null;
      lastPollError: string | null;
      updatedAt: string;
    } | null,
  ): EmailPipingConfigDto {
    const webhookUrl = `${this.env.APP_URL.replace(/\/$/, '')}/api/v1/webhooks/tickets/email-pipe`;
    if (!rec) {
      return {
        id: '',
        enabled: false,
        inboundAddress: '',
        hasWebhookSecret: false,
        webhookSecretMasked: '',
        webhookUrl,
        imapHost: '',
        imapPort: 993,
        imapSecure: true,
        imapUser: '',
        hasImapPassword: false,
        defaultDepartmentId: null,
        lastPolledAt: null,
        lastPollError: null,
        updatedAt: new Date(0).toISOString(),
      };
    }
    const secretPlain = this.decryptSafe(rec.webhookSecretEnc);
    return {
      id: rec.id,
      enabled: rec.enabled,
      inboundAddress: rec.inboundAddress,
      hasWebhookSecret: Boolean(rec.webhookSecretEnc),
      webhookSecretMasked: maskSecret(secretPlain),
      webhookUrl,
      imapHost: rec.imapHost,
      imapPort: rec.imapPort,
      imapSecure: rec.imapSecure,
      imapUser: rec.imapUser,
      hasImapPassword: Boolean(rec.imapPasswordEnc),
      defaultDepartmentId: rec.defaultDepartmentId,
      lastPolledAt: rec.lastPolledAt,
      lastPollError: rec.lastPollError,
      updatedAt: rec.updatedAt,
    };
  }

  async createLinkedTask(
    workspaceId: string,
    ticketId: string,
    actorUserId: string,
    input: { projectId: string; title?: string; assigneeId?: string | null; dueDate?: string | null },
  ): Promise<{ ticket: HelpdeskTicketDto; taskId: string; taskKey: string }> {
    const ticket = await this.getTicket(workspaceId, ticketId);
    if (!ticket) throw new HelpdeskError(404, 'TICKET_NOT_FOUND', 'Ticket not found');
    const createdTask = await this.pmStore.createTask(workspaceId, actorUserId, {
      projectId: input.projectId,
      title: input.title?.trim() || `[${ticket.ticketNumber}] ${ticket.subject}`,
      description: `Linked from Support Ticket ${ticket.ticketNumber}\nCustomer: ${ticket.customerName}\n\n${ticket.description}`,
      status: 'todo',
      priority: ticket.priority === 'urgent' ? 'urgent' : ticket.priority === 'high' ? 'high' : ticket.priority === 'low' ? 'low' : 'medium',
      assigneeId: input.assigneeId ?? ticket.assignedToId ?? null,
      dueDate: input.dueDate ?? null,
      labels: ['support', ticket.ticketNumber.toLowerCase()],
    });
    if (!createdTask) throw new HelpdeskError(404, 'PROJECT_NOT_FOUND', 'Target project not found');
    const updated = await this.updateTicket(workspaceId, ticketId, {
      linkedTaskId: createdTask.id,
      projectId: input.projectId,
    });
    return {
      ticket: updated!,
      taskId: createdTask.id,
      taskKey: createdTask.key,
    };
  }

  async ingestPipedEmail(
    input: EmailPipeInput,
    resolvedWorkspaceId: string,
  ): Promise<{ action: 'replied' | 'created' | 'duplicate'; ticket: HelpdeskTicketDto }> {
    const sanitizedHtml = input.bodyHtml?.trim() ? sanitizeHtml(input.bodyHtml).slice(0, 60_000) : null;
    const body = (input.bodyText?.trim() || (sanitizedHtml ? stripHtmlToText(sanitizedHtml) : '') || '(Empty email body)').slice(0, 30_000);
    const existingTickets = await this.listTickets(resolvedWorkspaceId, { deletion: 'all' });
    if (input.messageId) {
      const duplicate = existingTickets.find(
        ticket => ticket.emailMessageId === input.messageId || ticket.replies.some(reply => reply.emailMessageId === input.messageId),
      );
      if (duplicate) return { action: 'duplicate', ticket: duplicate };
    }

    // 1. Try matching existing ticket by subject tag [#TKT-00001], In-Reply-To, or References
    const subjectTicketNum = extractTicketNumberFromSubject(input.subject);
    let matched: HelpdeskTicketDto | undefined;
    if (subjectTicketNum) {
      matched = existingTickets.find(t => t.ticketNumber.toUpperCase() === subjectTicketNum);
    }
    if (!matched && input.inReplyTo) {
      matched = await this.findTicketByEmailMessageId(resolvedWorkspaceId, input.inReplyTo);
    }
    if (!matched && input.references) {
      const refIds = input.references
        .split(/\s+/)
        .map(s => s.trim())
        .filter(Boolean);
      for (const refId of refIds.reverse()) {
        matched = await this.findTicketByEmailMessageId(resolvedWorkspaceId, refId);
        if (matched) break;
      }
    }

    // 2. Find customer/contact by sender email, or create a customer record if unknown
    const customers = await this.crmStore.listCustomers(resolvedWorkspaceId);
    const lowerFrom = input.fromEmail.trim().toLowerCase();
    let customerId: string | null = null;
    let contactId: string | null = null;

    const portalContact = await this.crmStore.findContactByEmailForPortal(lowerFrom);
    if (portalContact && portalContact.workspaceId === resolvedWorkspaceId) {
      customerId = portalContact.contact.customerId;
      contactId = portalContact.contact.id;
    }

    if (!customerId) {
      const custMatch = customers.find(c => c.email.trim().toLowerCase() === lowerFrom);
      if (custMatch) {
        customerId = custMatch.id;
      }
    }

    if (matched && (matched.customerId === customerId || matched.emailFrom?.toLowerCase() === lowerFrom)) {
      if (matched.deletedAt) return { action: 'duplicate', ticket: matched };
      await this.replyTicket({
        workspaceId: resolvedWorkspaceId,
        ticketId: matched.id,
        authorType: 'client',
        authorContactId: contactId ?? matched.contactId,
        authorName: input.fromName || input.fromEmail,
        body,
        bodyHtml: sanitizedHtml,
        emailMessageId: input.messageId ?? null,
        isInternal: false,
        source: 'email',
        nextStatus: 'open',
      });
      const refreshed = (await this.getTicket(resolvedWorkspaceId, matched.id))!;
      return { action: 'replied', ticket: refreshed };
    }

    if (!customerId) {
      const boot = await this.pmStore.getBootstrap(resolvedWorkspaceId, '').catch(() => null);
      const actorId = boot?.members[0]?.id ?? randomUUID();
      const createdCustomer = await this.crmStore.createCustomer(resolvedWorkspaceId, actorId, {
        companyName: input.fromName?.trim() || input.fromEmail.split('@')[0] || 'Email Support Customer',
        type: 'individual',
        email: lowerFrom,
        currency: boot?.workspace.defaultCurrency || 'NGN',
        notes: 'Auto-created from inbound support email piping.',
      });
      customerId = createdCustomer.id;
    }

    // 3. Match department by toEmail or default department
    const depts = await this.listDepartments(resolvedWorkspaceId);
    const toLower = (input.toEmail || '').trim().toLowerCase();
    const matchedDept =
      (toLower
        ? depts.find(
            d => d.isActive && ((d.email && d.email.trim().toLowerCase() === toLower) || (d.replyToEmail && d.replyToEmail.trim().toLowerCase() === toLower)),
          )
        : undefined) ??
      depts.find(d => d.isDefault && d.isActive) ??
      depts.find(d => d.isActive) ??
      depts[0];

    const created = await this.createTicket({
      workspaceId: resolvedWorkspaceId,
      customerId,
      contactId,
      departmentId: matchedDept?.id ?? null,
      department: matchedDept?.name ?? 'General Support',
      priority: matchedDept?.defaultPriority ?? 'medium',
      subject: input.subject.trim().slice(0, 200),
      description: body,
      descriptionHtml: sanitizedHtml,
      source: 'email',
      emailMessageId: input.messageId ?? null,
      emailReferences: input.references ?? null,
      emailFrom: lowerFrom,
      emailTo: toLower || null,
      tags: ['email'],
    });
    return { action: 'created', ticket: created };
  }

  protected async resolveDepartmentAutoAssignee(
    workspaceId: string,
    dept: TicketDepartmentDto | undefined,
    openTicketsByAssignee: Map<string, number>,
  ): Promise<string | null> {
    if (!dept || dept.autoAssignMode === 'none') return null;
    if (dept.autoAssignMode === 'specific') return dept.defaultAssigneeId ?? null;
    const boot = await this.pmStore.getBootstrap(workspaceId, '').catch(() => null);
    const staffIds = (boot?.members ?? []).map(m => m.id);
    if (staffIds.length === 0) return dept.defaultAssigneeId ?? null;
    if (dept.autoAssignMode === 'least_busy') {
      let bestId = staffIds[0]!;
      let bestCount = openTicketsByAssignee.get(bestId) ?? 0;
      for (const id of staffIds.slice(1)) {
        const count = openTicketsByAssignee.get(id) ?? 0;
        if (count < bestCount) {
          bestCount = count;
          bestId = id;
        }
      }
      return bestId;
    }
    // round_robin: deterministic rotation based on total open ticket count across staff
    let total = 0;
    for (const c of openTicketsByAssignee.values()) total += c;
    return staffIds[total % staffIds.length] ?? staffIds[0] ?? null;
  }

  async listPublicDepartments(workspaceId: string): Promise<PortalPublicDepartmentDto[]> {
    const depts = await this.listDepartments(workspaceId);
    return depts
      .filter(d => d.isActive && d.isPublic)
      .map(d => ({
        id: d.id,
        name: d.name,
        description: d.description,
        color: d.color,
        isDefault: d.isDefault,
      }));
  }

  protected abstract findTicketByEmailMessageId(workspaceId: string, messageId: string): Promise<HelpdeskTicketDto | undefined>;

  abstract listDepartments(workspaceId: string): Promise<TicketDepartmentDto[]>;
  abstract createDepartment(workspaceId: string, data: CreateDepartmentInput): Promise<TicketDepartmentDto>;
  abstract updateDepartment(workspaceId: string, id: string, patch: UpdateDepartmentInput): Promise<TicketDepartmentDto | null>;
  abstract deleteDepartment(workspaceId: string, id: string): Promise<boolean>;
  abstract getDepartmentImapCredentials(
    workspaceId: string,
    id: string,
  ): Promise<{ host: string; port: number; secure: boolean; user: string; password: string; folder: string } | null>;
  abstract getEmailPipingImapCredentials(
    workspaceId: string,
  ): Promise<{ host: string; port: number; secure: boolean; user: string; password: string; folder: string } | null>;
  abstract listSlaPolicies(workspaceId: string): Promise<SlaPolicyDto[]>;
  abstract createSlaPolicy(workspaceId: string, data: CreateSlaPolicyInput): Promise<SlaPolicyDto>;
  abstract updateSlaPolicy(workspaceId: string, id: string, patch: UpdateSlaPolicyInput): Promise<SlaPolicyDto | null>;
  abstract deleteSlaPolicy(workspaceId: string, id: string): Promise<boolean>;
  abstract listSlaContracts(workspaceId: string, filter?: { customerId?: string; status?: string }): Promise<SlaContractDto[]>;
  abstract createSlaContract(workspaceId: string, data: CreateSlaContractInput): Promise<SlaContractDto>;
  abstract updateSlaContract(workspaceId: string, id: string, patch: UpdateSlaContractInput): Promise<SlaContractDto | null>;
  abstract deleteSlaContract(workspaceId: string, id: string): Promise<boolean>;
  abstract listCannedReplies(workspaceId: string, departmentId?: string): Promise<CannedReplyDto[]>;
  abstract createCannedReply(
    workspaceId: string,
    data: { departmentId?: string | null; title: string; shortcut?: string; body: string; createdById?: string | null },
  ): Promise<CannedReplyDto>;
  abstract updateCannedReply(
    workspaceId: string,
    id: string,
    patch: { departmentId?: string | null; title?: string; shortcut?: string; body?: string },
  ): Promise<CannedReplyDto | null>;
  abstract deleteCannedReply(workspaceId: string, id: string): Promise<boolean>;
  abstract getEmailPipingConfig(workspaceId: string): Promise<EmailPipingConfigDto>;
  abstract saveEmailPipingConfig(
    workspaceId: string,
    input: {
      enabled: boolean;
      inboundAddress?: string;
      webhookSecret?: string;
      imapHost?: string;
      imapPort?: number;
      imapSecure?: boolean;
      imapUser?: string;
      imapPassword?: string;
      defaultDepartmentId?: string | null;
    },
  ): Promise<EmailPipingConfigDto>;
  abstract verifyEmailPipeSecret(secret: string | undefined, workspaceId?: string): Promise<string | null>;
  abstract setTicketTrashed(workspaceId: string, ticketId: string, trashed: boolean): Promise<boolean>;
  abstract getTicketQueueCounts(workspaceId: string): Promise<HelpdeskQueueCountsDto>;
  abstract listTickets(workspaceId: string, filter?: TicketListFilter): Promise<HelpdeskTicketDto[]>;
  abstract getTicket(workspaceId: string, ticketId: string, opts?: { excludeInternalReplies?: boolean }): Promise<HelpdeskTicketDto | null>;
  abstract createTicket(input: CreateHelpdeskTicketInput): Promise<HelpdeskTicketDto>;
  abstract updateTicket(workspaceId: string, ticketId: string, patch: UpdateHelpdeskTicketInput): Promise<HelpdeskTicketDto | null>;
  abstract replyTicket(input: ReplyHelpdeskTicketInput): Promise<HelpdeskTicketReplyDto | null>;
  abstract listKbCategories(workspaceId: string, visibility?: KbVisibility): Promise<KbCategoryDto[]>;
  abstract createKbCategory(
    workspaceId: string,
    data: { name: string; slug?: string; description?: string; icon?: string; visibility?: KbVisibility; sortOrder?: number },
  ): Promise<KbCategoryDto>;
  abstract updateKbCategory(
    workspaceId: string,
    id: string,
    patch: Partial<{ name: string; slug: string; description: string; icon: string; visibility: KbVisibility; sortOrder: number }>,
  ): Promise<KbCategoryDto | null>;
  abstract deleteKbCategory(workspaceId: string, id: string): Promise<boolean>;
  abstract listKbArticles(
    workspaceId: string,
    filter?: { categoryId?: string; visibility?: KbVisibility; status?: KbArticleStatus; search?: string },
  ): Promise<KbArticleDto[]>;
  abstract getKbArticleBySlug(workspaceId: string, slug: string, opts?: { publicOnly?: boolean; incrementViews?: boolean }): Promise<KbArticleDto | null>;
  abstract getKbArticleById(workspaceId: string, id: string): Promise<KbArticleDto | null>;
  abstract createKbArticle(
    workspaceId: string,
    authorId: string | null,
    data: {
      categoryId?: string | null;
      title: string;
      slug?: string;
      summary?: string;
      bodyHtml: string;
      visibility?: KbVisibility;
      status?: KbArticleStatus;
      tags?: string[];
    },
  ): Promise<KbArticleDto>;
  abstract updateKbArticle(
    workspaceId: string,
    id: string,
    patch: Partial<{
      categoryId: string | null;
      title: string;
      slug: string;
      summary: string;
      bodyHtml: string;
      visibility: KbVisibility;
      status: KbArticleStatus;
      tags: string[];
    }>,
  ): Promise<KbArticleDto | null>;
  abstract deleteKbArticle(workspaceId: string, id: string): Promise<boolean>;
  abstract voteKbArticle(workspaceId: string, slug: string, voterFingerprint: string, helpful: boolean): Promise<KbArticleDto | null>;
  abstract listPublicKb(filter?: {
    categorySlug?: string;
    search?: string;
  }): Promise<{ workspaceId: string | null; categories: KbCategoryDto[]; articles: KbArticleDto[] }>;
  abstract getPublicKbArticle(slug: string): Promise<{ workspaceId: string; article: KbArticleDto } | null>;

  protected async filterTicketsBySearch(workspaceId: string, hydrated: HelpdeskTicketDto[], search?: string): Promise<HelpdeskTicketDto[]> {
    const q = search?.trim().toLowerCase();
    if (!q) return hydrated;
    const emailMatchedCustomerIds = new Set((await this.crmStore.findCustomersByEmail(workspaceId, q).catch(() => [])).map(c => c.id));
    return hydrated.filter(
      t =>
        emailMatchedCustomerIds.has(t.customerId) ||
        t.subject.toLowerCase().includes(q) ||
        t.ticketNumber.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        t.customerName.toLowerCase().includes(q) ||
        (t.contactName ?? '').toLowerCase().includes(q) ||
        (t.contactEmail ?? '').toLowerCase().includes(q) ||
        (t.emailFrom ?? '').toLowerCase().includes(q),
    );
  }
}

interface MemoryTicketRecord {
  id: string;
  workspaceId: string;
  ticketNumber: string;
  customerId: string;
  contactId: string | null;
  projectId: string | null;
  departmentId: string | null;
  department: string;
  assignedToId: string | null;
  linkedTaskId: string | null;
  source: TicketSource;
  emailMessageId: string | null;
  emailReferences: string | null;
  emailFrom: string | null;
  emailTo: string | null;
  priority: PortalTicketPriority;
  status: PortalTicketStatus;
  subject: string;
  description: string;
  descriptionHtml: string | null;
  tags: string[];
  slaPolicyId: string | null;
  slaContractId: string | null;
  slaTierName: string;
  slaCoverage: 'contact_contract' | 'customer_contract' | 'default_policy' | 'expired_contract_fallback' | 'none';
  slaPausedAt: string | null;
  slaTotalPausedMinutes: number;
  slaFirstResponseDueAt: string | null;
  slaResolutionDueAt: string | null;
  firstResponseAt: string | null;
  resolvedAt: string | null;
  slaBreached: boolean;
  customFields: Record<string, unknown>;
  replies: HelpdeskTicketReplyDto[];
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

interface MemoryPipingRecord {
  id: string;
  workspaceId: string;
  enabled: boolean;
  inboundAddress: string;
  webhookSecretEnc: string | null;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  imapUser: string;
  imapPasswordEnc: string | null;
  defaultDepartmentId: string | null;
  lastPolledAt: string | null;
  lastPollError: string | null;
  updatedAt: string;
}

interface MemoryDeptRecord extends Omit<TicketDepartmentDto, 'hasImapPassword' | 'ticketCount'> {
  imapPasswordEnc: string | null;
}

export class MemoryHelpdeskStore extends BaseHelpdeskStore {
  // Internal, live records for the synchronous memory rotation transaction.
  rotationRows(ws: string) {
    return { department: this.departments.get(ws) ?? [], piping: [...this.piping.values()].filter(r => r.workspaceId === ws) };
  }

  private readonly departments = new Map<string, MemoryDeptRecord[]>();
  private readonly slaPoliciesMap = new Map<string, SlaPolicyDto[]>();
  private readonly slaContractsMap = new Map<string, SlaContractDto[]>();
  private readonly canned = new Map<string, CannedReplyDto[]>();
  private readonly piping = new Map<string, MemoryPipingRecord>();
  private readonly tickets: MemoryTicketRecord[] = [];
  private readonly kbCats = new Map<string, Array<Omit<KbCategoryDto, 'articleCount'>>>();
  private readonly kbArts = new Map<string, Array<Omit<KbArticleDto, 'categoryName'>>>();
  private readonly kbVotes = new Set<string>();
  private ticketSeq = 1;

  private ensureSlaPolicies(workspaceId: string): SlaPolicyDto[] {
    let list = this.slaPoliciesMap.get(workspaceId);
    if (!list) {
      const now = new Date().toISOString();
      list = DEFAULT_SLA_POLICY_PRESETS.map(p => ({
        id: randomUUID(),
        ...p,
        businessHours: { ...p.businessHours, workDays: [...p.businessHours.workDays] },
        targets: {
          urgent: { ...p.targets.urgent },
          high: { ...p.targets.high },
          medium: { ...p.targets.medium },
          low: { ...p.targets.low },
        },
        pauseOnStatuses: [...p.pauseOnStatuses],
        escalationNotifyRoles: [...p.escalationNotifyRoles],
        createdAt: now,
        updatedAt: now,
      }));
      this.slaPoliciesMap.set(workspaceId, list);
    }
    return list;
  }

  async listSlaPolicies(workspaceId: string): Promise<SlaPolicyDto[]> {
    return this.ensureSlaPolicies(workspaceId).map(p => ({ ...p }));
  }

  async createSlaPolicy(workspaceId: string, data: CreateSlaPolicyInput): Promise<SlaPolicyDto> {
    const list = this.ensureSlaPolicies(workspaceId);
    if (data.isDefault) list.forEach(p => (p.isDefault = false));
    const now = new Date().toISOString();
    const created: SlaPolicyDto = {
      id: randomUUID(),
      ...data,
      createdAt: now,
      updatedAt: now,
    };
    list.push(created);
    return { ...created };
  }

  async updateSlaPolicy(workspaceId: string, id: string, patch: UpdateSlaPolicyInput): Promise<SlaPolicyDto | null> {
    const list = this.ensureSlaPolicies(workspaceId);
    const item = list.find(p => p.id === id);
    if (!item) return null;
    if (patch.isDefault) list.forEach(p => (p.isDefault = false));
    Object.assign(item, patch, { updatedAt: new Date().toISOString() });
    return { ...item };
  }

  async deleteSlaPolicy(workspaceId: string, id: string): Promise<boolean> {
    const contracts = this.slaContractsMap.get(workspaceId) ?? [];
    if (contracts.some(c => c.slaPolicyId === id)) {
      throw new HelpdeskError(409, 'SLA_POLICY_IN_USE', 'Cannot delete an SLA policy that is assigned to one or more customer SLA contracts');
    }
    const list = this.ensureSlaPolicies(workspaceId);
    const idx = list.findIndex(p => p.id === id);
    if (idx < 0) return false;
    list.splice(idx, 1);
    return true;
  }

  private async hydrateMemoryContract(workspaceId: string, c: SlaContractDto): Promise<SlaContractDto> {
    const policy = this.ensureSlaPolicies(workspaceId).find(p => p.id === c.slaPolicyId);
    const cust = await this.crmStore.getCustomer360(workspaceId, c.customerId).catch(() => null);
    return {
      ...c,
      slaPolicyName: policy?.name ?? 'SLA Policy',
      customerName: cust?.customer.companyName ?? 'Customer',
      effectiveStatus: computeEffectiveSlaContractStatus(c),
    };
  }

  async listSlaContracts(workspaceId: string, filter?: { customerId?: string; status?: string }): Promise<SlaContractDto[]> {
    const list = this.slaContractsMap.get(workspaceId) ?? [];
    const hydrated = await Promise.all(list.map(c => this.hydrateMemoryContract(workspaceId, c)));
    return hydrated
      .filter(c => (!filter?.customerId ? true : c.customerId === filter.customerId))
      .filter(c => (!filter?.status ? true : c.effectiveStatus === filter.status || c.status === filter.status))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async createSlaContract(workspaceId: string, data: CreateSlaContractInput): Promise<SlaContractDto> {
    if (data.endsAt < data.startsAt) {
      throw new HelpdeskError(400, 'INVALID_SLA_DATES', 'SLA contract end date must be on or after start date');
    }
    const policy = this.ensureSlaPolicies(workspaceId).find(p => p.id === data.slaPolicyId);
    if (!policy) throw new HelpdeskError(404, 'SLA_POLICY_NOT_FOUND', 'SLA policy not found');
    const list = this.slaContractsMap.get(workspaceId) ?? [];
    const now = new Date().toISOString();
    const created: SlaContractDto = {
      id: randomUUID(),
      ...data,
      contactIds: [...(data.contactIds ?? [])],
      effectiveStatus: computeEffectiveSlaContractStatus(data),
      createdAt: now,
      updatedAt: now,
    };
    list.unshift(created);
    this.slaContractsMap.set(workspaceId, list);
    return this.hydrateMemoryContract(workspaceId, created);
  }

  async updateSlaContract(workspaceId: string, id: string, patch: UpdateSlaContractInput): Promise<SlaContractDto | null> {
    const list = this.slaContractsMap.get(workspaceId) ?? [];
    const item = list.find(c => c.id === id);
    if (!item) return null;
    const nextStart = patch.startsAt ?? item.startsAt;
    const nextEnd = patch.endsAt ?? item.endsAt;
    if (nextEnd < nextStart) {
      throw new HelpdeskError(400, 'INVALID_SLA_DATES', 'SLA contract end date must be on or after start date');
    }
    Object.assign(item, patch, { updatedAt: new Date().toISOString() });
    if (patch.contactIds) item.contactIds = [...patch.contactIds];
    return this.hydrateMemoryContract(workspaceId, item);
  }

  async deleteSlaContract(workspaceId: string, id: string): Promise<boolean> {
    const list = this.slaContractsMap.get(workspaceId) ?? [];
    const idx = list.findIndex(c => c.id === id);
    if (idx < 0) return false;
    list.splice(idx, 1);
    return true;
  }

  private ensureDepts(workspaceId: string): MemoryDeptRecord[] {
    let list = this.departments.get(workspaceId);
    if (!list) {
      const now = new Date().toISOString();
      list = DEFAULT_DEPARTMENTS.map(d => ({
        id: randomUUID(),
        name: d.name,
        email: d.email,
        fromName: '',
        replyToEmail: '',
        description: d.description,
        color: d.color,
        defaultPriority: d.defaultPriority,
        autoAssignMode: d.autoAssignMode,
        defaultAssigneeId: null,
        slaPolicyId: null,
        slaFirstResponseMinutes: d.slaFirstResponseMinutes,
        slaResolutionMinutes: d.slaResolutionMinutes,
        isDefault: d.isDefault,
        isActive: d.isActive,
        isPublic: d.isPublic,
        autoReplyEnabled: d.autoReplyEnabled,
        imapEnabled: false,
        imapHost: '',
        imapPort: 993,
        imapSecure: true,
        imapUser: '',
        imapPasswordEnc: null,
        imapFolder: 'INBOX',
        imapDeleteAfterImport: false,
        lastPolledAt: null,
        lastPollError: null,
        createdAt: now,
        updatedAt: now,
      }));
      this.departments.set(workspaceId, list);
    }
    return list;
  }

  private toDeptDto(workspaceId: string, d: MemoryDeptRecord): TicketDepartmentDto {
    const { imapPasswordEnc, ...rest } = d;
    const ticketCount = this.tickets.filter(t => t.workspaceId === workspaceId && !t.deletedAt && t.departmentId === d.id).length;
    return {
      ...rest,
      hasImapPassword: Boolean(imapPasswordEnc),
      ticketCount,
    };
  }

  private ensureCanned(workspaceId: string): CannedReplyDto[] {
    let list = this.canned.get(workspaceId);
    if (!list) {
      const now = new Date().toISOString();
      list = DEFAULT_CANNED_REPLIES.map(c => ({ id: randomUUID(), departmentId: null, ...c, createdAt: now, updatedAt: now }));
      this.canned.set(workspaceId, list);
    }
    return list;
  }

  private async hydrateTicket(rec: MemoryTicketRecord, excludeInternalReplies = false): Promise<HelpdeskTicketDto> {
    const detail = await this.crmStore.getCustomer360(rec.workspaceId, rec.customerId).catch(() => null);
    const contact = rec.contactId ? (detail?.contacts.find(c => c.id === rec.contactId) ?? null) : null;
    const sla = computeTicketSlaState(rec);
    const slaBreached = rec.slaBreached || sla.firstResponseStatus === 'breached' || sla.resolutionStatus === 'breached';
    return {
      id: rec.id,
      ticketNumber: rec.ticketNumber,
      customerId: rec.customerId,
      customerName: detail?.customer.companyName ?? 'Customer',
      contactId: rec.contactId,
      contactName: contact ? `${contact.firstName} ${contact.lastName}`.trim() : null,
      contactEmail: contact?.email ?? detail?.customer.email ?? null,
      projectId: rec.projectId,
      departmentId: rec.departmentId,
      department: rec.department,
      assignedToId: rec.assignedToId,
      linkedTaskId: rec.linkedTaskId,
      source: rec.source,
      priority: rec.priority,
      status: rec.status,
      subject: rec.subject,
      description: rec.description,
      descriptionHtml: rec.descriptionHtml,
      emailMessageId: rec.emailMessageId,
      emailFrom: rec.emailFrom,
      emailTo: rec.emailTo,
      tags: [...rec.tags],
      slaPolicyId: rec.slaPolicyId,
      slaContractId: rec.slaContractId,
      slaTierName: rec.slaTierName,
      slaCoverage: rec.slaCoverage,
      slaPausedAt: rec.slaPausedAt,
      slaTotalPausedMinutes: rec.slaTotalPausedMinutes,
      slaFirstResponseDueAt: rec.slaFirstResponseDueAt,
      slaResolutionDueAt: rec.slaResolutionDueAt,
      firstResponseAt: rec.firstResponseAt,
      resolvedAt: rec.resolvedAt,
      slaBreached,
      sla,
      customFields: { ...rec.customFields },
      replies: excludeInternalReplies ? rec.replies.filter(r => !r.isInternal) : [...rec.replies],
      createdAt: rec.createdAt,
      updatedAt: rec.updatedAt,
      deletedAt: rec.deletedAt,
    };
  }

  async listDepartments(workspaceId: string): Promise<TicketDepartmentDto[]> {
    return this.ensureDepts(workspaceId).map(d => this.toDeptDto(workspaceId, d));
  }

  async createDepartment(workspaceId: string, data: CreateDepartmentInput): Promise<TicketDepartmentDto> {
    const list = this.ensureDepts(workspaceId);
    if (data.isDefault) list.forEach(d => (d.isDefault = false));
    const now = new Date().toISOString();
    const created: MemoryDeptRecord = {
      id: randomUUID(),
      name: data.name,
      email: data.email ?? '',
      fromName: data.fromName ?? '',
      replyToEmail: data.replyToEmail ?? '',
      description: data.description ?? '',
      color: data.color ?? '#4b5bd6',
      defaultPriority: data.defaultPriority ?? 'medium',
      autoAssignMode: data.autoAssignMode ?? 'none',
      defaultAssigneeId: data.defaultAssigneeId ?? null,
      slaPolicyId: data.slaPolicyId ?? null,
      slaFirstResponseMinutes: data.slaFirstResponseMinutes ?? 240,
      slaResolutionMinutes: data.slaResolutionMinutes ?? 2880,
      isDefault: data.isDefault ?? list.length === 0,
      isActive: data.isActive ?? true,
      isPublic: data.isPublic ?? true,
      autoReplyEnabled: data.autoReplyEnabled ?? true,
      imapEnabled: data.imapEnabled ?? false,
      imapHost: data.imapHost ?? '',
      imapPort: data.imapPort ?? 993,
      imapSecure: data.imapSecure ?? true,
      imapUser: data.imapUser ?? '',
      imapPasswordEnc: data.imapPassword ? encryptSecret(data.imapPassword, this.env.ENCRYPTION_KEY) : null,
      imapFolder: data.imapFolder ?? 'INBOX',
      imapDeleteAfterImport: data.imapDeleteAfterImport ?? false,
      lastPolledAt: null,
      lastPollError: null,
      createdAt: now,
      updatedAt: now,
    };
    list.push(created);
    return this.toDeptDto(workspaceId, created);
  }

  async updateDepartment(workspaceId: string, id: string, patch: UpdateDepartmentInput): Promise<TicketDepartmentDto | null> {
    const list = this.ensureDepts(workspaceId);
    const item = list.find(d => d.id === id);
    if (!item) return null;
    requireReplacementImapPassword(item, patch);
    if (patch.isDefault) list.forEach(d => (d.isDefault = false));
    const { imapPassword, ...rest } = patch;
    Object.assign(item, rest, { updatedAt: new Date().toISOString() });
    if (imapPassword !== undefined && imapPassword !== '') {
      item.imapPasswordEnc = encryptSecret(imapPassword, this.env.ENCRYPTION_KEY);
    }
    return this.toDeptDto(workspaceId, item);
  }

  async deleteDepartment(workspaceId: string, id: string): Promise<boolean> {
    const list = this.ensureDepts(workspaceId);
    const idx = list.findIndex(d => d.id === id);
    if (idx < 0) return false;
    const wasDefault = list[idx]!.isDefault;
    list.splice(idx, 1);
    if (wasDefault && list.length > 0) {
      const nextDef = list.find(d => d.isActive) ?? list[0]!;
      nextDef.isDefault = true;
    }
    return true;
  }

  async getDepartmentImapCredentials(
    workspaceId: string,
    id: string,
  ): Promise<{ host: string; port: number; secure: boolean; user: string; password: string; folder: string } | null> {
    const item = this.ensureDepts(workspaceId).find(d => d.id === id);
    if (!item) return null;
    return {
      host: item.imapHost,
      port: item.imapPort,
      secure: item.imapSecure,
      user: item.imapUser,
      password: this.decryptSafe(item.imapPasswordEnc) ?? '',
      folder: item.imapFolder || 'INBOX',
    };
  }

  async getEmailPipingImapCredentials(
    workspaceId: string,
  ): Promise<{ host: string; port: number; secure: boolean; user: string; password: string; folder: string } | null> {
    const rec = this.piping.get(workspaceId);
    if (!rec) return null;
    return {
      host: rec.imapHost,
      port: rec.imapPort,
      secure: rec.imapSecure,
      user: rec.imapUser,
      password: this.decryptSafe(rec.imapPasswordEnc) ?? '',
      folder: 'INBOX',
    };
  }

  async listCannedReplies(workspaceId: string, departmentId?: string): Promise<CannedReplyDto[]> {
    const list = this.ensureCanned(workspaceId);
    return departmentId ? list.filter(c => !c.departmentId || c.departmentId === departmentId) : [...list];
  }

  async createCannedReply(
    workspaceId: string,
    data: { departmentId?: string | null; title: string; shortcut?: string; body: string },
  ): Promise<CannedReplyDto> {
    const list = this.ensureCanned(workspaceId);
    const now = new Date().toISOString();
    const created: CannedReplyDto = {
      id: randomUUID(),
      departmentId: data.departmentId ?? null,
      title: data.title,
      shortcut: data.shortcut ?? '',
      body: data.body,
      createdAt: now,
      updatedAt: now,
    };
    list.unshift(created);
    return created;
  }

  async updateCannedReply(
    workspaceId: string,
    id: string,
    patch: { departmentId?: string | null; title?: string; shortcut?: string; body?: string },
  ): Promise<CannedReplyDto | null> {
    const list = this.ensureCanned(workspaceId);
    const item = list.find(c => c.id === id);
    if (!item) return null;
    Object.assign(item, patch, { updatedAt: new Date().toISOString() });
    return { ...item };
  }

  async deleteCannedReply(workspaceId: string, id: string): Promise<boolean> {
    const list = this.ensureCanned(workspaceId);
    const idx = list.findIndex(c => c.id === id);
    if (idx < 0) return false;
    list.splice(idx, 1);
    return true;
  }

  async getEmailPipingConfig(workspaceId: string): Promise<EmailPipingConfigDto> {
    return this.formatPipingDto(this.piping.get(workspaceId) ?? null);
  }

  async saveEmailPipingConfig(
    workspaceId: string,
    input: {
      enabled: boolean;
      inboundAddress?: string;
      webhookSecret?: string;
      imapHost?: string;
      imapPort?: number;
      imapSecure?: boolean;
      imapUser?: string;
      imapPassword?: string;
      defaultDepartmentId?: string | null;
    },
  ): Promise<EmailPipingConfigDto> {
    const existing = this.piping.get(workspaceId);
    requireReplacementImapPassword(existing, input);
    const saved: MemoryPipingRecord = {
      id: existing?.id ?? randomUUID(),
      workspaceId,
      enabled: input.enabled,
      inboundAddress: input.inboundAddress ?? existing?.inboundAddress ?? '',
      webhookSecretEnc: input.webhookSecret ? encryptSecret(input.webhookSecret, this.env.ENCRYPTION_KEY) : (existing?.webhookSecretEnc ?? null),
      imapHost: input.imapHost ?? existing?.imapHost ?? '',
      imapPort: input.imapPort ?? existing?.imapPort ?? 993,
      imapSecure: input.imapSecure ?? existing?.imapSecure ?? true,
      imapUser: input.imapUser ?? existing?.imapUser ?? '',
      imapPasswordEnc: input.imapPassword ? encryptSecret(input.imapPassword, this.env.ENCRYPTION_KEY) : (existing?.imapPasswordEnc ?? null),
      defaultDepartmentId: input.defaultDepartmentId !== undefined ? input.defaultDepartmentId : (existing?.defaultDepartmentId ?? null),
      lastPolledAt: null,
      lastPollError: null,
      updatedAt: new Date().toISOString(),
    };
    this.piping.set(workspaceId, saved);
    return this.formatPipingDto(saved);
  }

  async verifyEmailPipeSecret(secret: string | undefined, workspaceId?: string): Promise<string | null> {
    if (!secret) return null;
    for (const rec of this.piping.values()) {
      if (workspaceId && rec.workspaceId !== workspaceId) continue;
      if (!rec.enabled) continue;
      const expected = this.decryptSafe(rec.webhookSecretEnc);
      if (expected && expected === secret) return rec.workspaceId;
    }
    return null;
  }

  protected async findTicketByEmailMessageId(workspaceId: string, messageId: string): Promise<HelpdeskTicketDto | undefined> {
    const rec = this.tickets.find(t => t.workspaceId === workspaceId && t.emailMessageId === messageId);
    return rec ? this.hydrateTicket(rec) : undefined;
  }

  async setTicketTrashed(workspaceId: string, ticketId: string, trashed: boolean): Promise<boolean> {
    const ticket = this.tickets.find(row => row.workspaceId === workspaceId && row.id === ticketId);
    if (!ticket || Boolean(ticket.deletedAt) === trashed) return false;
    const now = new Date().toISOString();
    ticket.deletedAt = trashed ? now : null;
    ticket.updatedAt = now;
    return true;
  }

  async getTicketQueueCounts(workspaceId: string): Promise<HelpdeskQueueCountsDto> {
    const counts = { active: 0, waitingOnCustomer: 0 };
    for (const ticket of this.tickets) {
      if (ticket.workspaceId !== workspaceId || ticket.deletedAt) continue;
      if (ticket.status === 'answered') counts.waitingOnCustomer += 1;
      else if (ACTIVE_HELPDESK_TICKET_STATUSES.some(status => status === ticket.status)) counts.active += 1;
    }
    return counts;
  }

  async listTickets(workspaceId: string, filter?: TicketListFilter): Promise<HelpdeskTicketDto[]> {
    const matched = this.tickets
      .filter(t => t.workspaceId === workspaceId)
      .filter(t => filter?.deletion === 'all' || Boolean(t.deletedAt) === (filter?.deletion === 'trashed'))
      .filter(t => (!filter?.customerId ? true : t.customerId === filter.customerId))
      .filter(t => (!filter?.status ? true : t.status === filter.status))
      .filter(t => (!filter?.priority ? true : t.priority === filter.priority))
      .filter(t => (!filter?.departmentId ? true : t.departmentId === filter.departmentId))
      .filter(t => (!filter?.assignedToId ? true : t.assignedToId === filter.assignedToId))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    const hydrated = await Promise.all(matched.map(t => this.hydrateTicket(t, Boolean(filter?.excludeInternalReplies))));
    return this.filterTicketsBySearch(workspaceId, hydrated, filter?.search);
  }

  async getTicket(workspaceId: string, ticketId: string, opts?: { excludeInternalReplies?: boolean }): Promise<HelpdeskTicketDto | null> {
    const rec = this.tickets.find(t => t.workspaceId === workspaceId && t.id === ticketId && !t.deletedAt);
    return rec ? this.hydrateTicket(rec, Boolean(opts?.excludeInternalReplies)) : null;
  }

  async createTicket(input: CreateHelpdeskTicketInput): Promise<HelpdeskTicketDto> {
    const depts = this.ensureDepts(input.workspaceId).map(d => this.toDeptDto(input.workspaceId, d));
    const dept =
      (input.departmentId ? depts.find(d => d.id === input.departmentId) : undefined) ??
      (input.department ? depts.find(d => d.name.toLowerCase() === input.department!.toLowerCase()) : undefined) ??
      depts.find(d => d.isDefault && d.isActive) ??
      depts.find(d => d.isActive) ??
      depts[0];

    const now = new Date();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();
    const priority = input.priority ?? dept?.defaultPriority ?? 'medium';
    const entitlement = await this.previewSlaEntitlement(input.workspaceId, input.customerId, input.contactId ?? null, priority);
    const ticketNumber = await this.allocateTicketNumber(input.workspaceId, input.customerId, () => `TKT-${String(this.ticketSeq++).padStart(5, '0')}`);

    let assignedToId = input.assignedToId ?? null;
    if (!assignedToId && dept && dept.autoAssignMode !== 'none') {
      const openByAssignee = new Map<string, number>();
      for (const t of this.tickets) {
        if (t.workspaceId === input.workspaceId && !t.deletedAt && t.status !== 'closed' && t.assignedToId) {
          openByAssignee.set(t.assignedToId, (openByAssignee.get(t.assignedToId) ?? 0) + 1);
        }
      }
      assignedToId = await this.resolveDepartmentAutoAssignee(input.workspaceId, dept, openByAssignee);
    }

    const sanitizedDescHtml = input.descriptionHtml?.trim() ? sanitizeHtml(input.descriptionHtml) : null;
    const plainDescription = input.description.trim() || (sanitizedDescHtml ? stripHtmlToText(sanitizedDescHtml) : '');

    const frMins = dept?.slaFirstResponseMinutes ?? 240;
    const resMins = dept?.slaResolutionMinutes ?? 2880;
    const priorityFactor = priority === 'urgent' ? 0.25 : priority === 'high' ? 0.5 : 1;
    const slaFirstResponseDueAt = entitlement.estimatedFirstResponseDueAt ?? new Date(nowMs + Math.round(frMins * priorityFactor) * 60_000).toISOString();
    const slaResolutionDueAt = entitlement.estimatedResolutionDueAt ?? new Date(nowMs + Math.round(resMins * priorityFactor) * 60_000).toISOString();

    const rec: MemoryTicketRecord = {
      id: randomUUID(),
      workspaceId: input.workspaceId,
      ticketNumber,
      customerId: input.customerId,
      contactId: input.contactId ?? null,
      projectId: input.projectId ?? null,
      departmentId: dept?.id ?? null,
      department: input.department || dept?.name || 'General Support',
      assignedToId,
      linkedTaskId: null,
      source: input.source ?? 'staff',
      emailMessageId: input.emailMessageId ?? null,
      emailReferences: input.emailReferences ?? null,
      emailFrom: input.emailFrom ?? null,
      emailTo: input.emailTo ?? null,
      priority,
      status: 'open',
      subject: input.subject,
      description: plainDescription,
      descriptionHtml: sanitizedDescHtml,
      tags: input.tags ?? [],
      slaPolicyId: entitlement.policy?.id ?? null,
      slaContractId: entitlement.contract?.id ?? null,
      slaTierName: entitlement.policy?.name ?? '',
      slaCoverage: entitlement.coverage,
      slaPausedAt: null,
      slaTotalPausedMinutes: 0,
      slaFirstResponseDueAt,
      slaResolutionDueAt,
      firstResponseAt: null,
      resolvedAt: null,
      slaBreached: false,
      customFields: { ...(input.customFields ?? {}) },
      replies: [],
      createdAt: nowIso,
      updatedAt: nowIso,
      deletedAt: null,
    };
    this.tickets.unshift(rec);
    return this.hydrateTicket(rec);
  }

  async updateTicket(workspaceId: string, ticketId: string, patch: UpdateHelpdeskTicketInput): Promise<HelpdeskTicketDto | null> {
    const rec = this.tickets.find(t => t.workspaceId === workspaceId && t.id === ticketId && !t.deletedAt);
    if (!rec) return null;
    const now = new Date();
    if (patch.departmentId !== undefined) {
      rec.departmentId = patch.departmentId;
      const dept = this.ensureDepts(workspaceId).find(d => d.id === patch.departmentId);
      if (dept) rec.department = dept.name;
    }
    if (patch.department !== undefined) rec.department = patch.department;
    if (patch.status !== undefined) {
      const pauseUpdate = await this.computeSlaPauseUpdate(workspaceId, rec, patch.status, now);
      rec.slaPausedAt = pauseUpdate.slaPausedAt;
      rec.slaTotalPausedMinutes = pauseUpdate.slaTotalPausedMinutes;
      rec.slaResolutionDueAt = pauseUpdate.slaResolutionDueAt;
      rec.status = patch.status;
      if (patch.status === 'closed' && !rec.resolvedAt) {
        rec.resolvedAt = now.toISOString();
      } else if (patch.status !== 'closed') {
        rec.resolvedAt = null;
      }
    }
    if (patch.priority !== undefined) rec.priority = patch.priority;
    if (patch.assignedToId !== undefined) rec.assignedToId = patch.assignedToId;
    if (patch.projectId !== undefined) rec.projectId = patch.projectId;
    if (patch.linkedTaskId !== undefined) rec.linkedTaskId = patch.linkedTaskId;
    if (patch.tags !== undefined) rec.tags = [...patch.tags];
    if (patch.customFields !== undefined) rec.customFields = { ...patch.customFields };
    rec.updatedAt = now.toISOString();
    return this.hydrateTicket(rec);
  }

  async replyTicket(input: ReplyHelpdeskTicketInput): Promise<HelpdeskTicketReplyDto | null> {
    const rec = this.tickets.find(t => t.workspaceId === input.workspaceId && t.id === input.ticketId && !t.deletedAt);
    if (!rec) return null;
    const nowDate = new Date();
    const now = nowDate.toISOString();
    const sanitizedBodyHtml = input.bodyHtml?.trim() ? sanitizeHtml(input.bodyHtml) : null;
    const plainBody = input.body.trim() || (sanitizedBodyHtml ? stripHtmlToText(sanitizedBodyHtml) : '');
    const reply: HelpdeskTicketReplyDto = {
      id: randomUUID(),
      ticketId: rec.id,
      authorType: input.authorType,
      authorName: input.authorName,
      body: plainBody,
      bodyHtml: sanitizedBodyHtml,
      emailMessageId: input.emailMessageId ?? null,
      isInternal: Boolean(input.isInternal),
      source: input.source ?? (input.authorType === 'staff' ? 'staff' : 'portal'),
      createdAt: now,
    };
    rec.replies.push(reply);
    if (input.authorType === 'staff' && !input.isInternal && !rec.firstResponseAt) {
      rec.firstResponseAt = now;
      if (rec.slaFirstResponseDueAt && Date.parse(now) > Date.parse(rec.slaFirstResponseDueAt)) {
        rec.slaBreached = true;
      }
    }
    if (!input.isInternal) {
      const nextStatus = input.nextStatus ?? (input.authorType === 'staff' ? 'answered' : 'open');
      const pauseUpdate = await this.computeSlaPauseUpdate(input.workspaceId, rec, nextStatus, nowDate);
      rec.slaPausedAt = pauseUpdate.slaPausedAt;
      rec.slaTotalPausedMinutes = pauseUpdate.slaTotalPausedMinutes;
      rec.slaResolutionDueAt = pauseUpdate.slaResolutionDueAt;
      rec.status = nextStatus;
      if (rec.status === 'closed' && !rec.resolvedAt) rec.resolvedAt = now;
    }
    rec.updatedAt = now;
    return reply;
  }

  // ---- Knowledge Base ----
  private getCats(workspaceId: string) {
    let list = this.kbCats.get(workspaceId);
    if (!list) {
      list = [];
      this.kbCats.set(workspaceId, list);
    }
    return list;
  }

  private getArts(workspaceId: string) {
    let list = this.kbArts.get(workspaceId);
    if (!list) {
      list = [];
      this.kbArts.set(workspaceId, list);
    }
    return list;
  }

  async listKbCategories(workspaceId: string, visibility?: KbVisibility): Promise<KbCategoryDto[]> {
    const cats = this.getCats(workspaceId).filter(c => (!visibility ? true : c.visibility === visibility));
    const arts = this.getArts(workspaceId);
    return cats
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
      .map(c => ({
        ...c,
        articleCount: arts.filter(a => a.categoryId === c.id && (!visibility || (a.visibility === visibility && a.status === 'published'))).length,
      }));
  }

  async createKbCategory(
    workspaceId: string,
    data: { name: string; slug?: string; description?: string; icon?: string; visibility?: KbVisibility; sortOrder?: number },
  ): Promise<KbCategoryDto> {
    const cats = this.getCats(workspaceId);
    const baseSlug = slugifyText(data.slug || data.name);
    let slug = baseSlug;
    let i = 2;
    while (cats.some(c => c.slug === slug)) slug = `${baseSlug}-${i++}`;
    const created: Omit<KbCategoryDto, 'articleCount'> = {
      id: randomUUID(),
      name: data.name,
      slug,
      description: data.description ?? '',
      icon: data.icon ?? 'book-open',
      visibility: data.visibility ?? 'public',
      sortOrder: data.sortOrder ?? cats.length,
      createdAt: new Date().toISOString(),
    };
    cats.push(created);
    return { ...created, articleCount: 0 };
  }

  async updateKbCategory(
    workspaceId: string,
    id: string,
    patch: Partial<{ name: string; slug: string; description: string; icon: string; visibility: KbVisibility; sortOrder: number }>,
  ): Promise<KbCategoryDto | null> {
    const cats = this.getCats(workspaceId);
    const item = cats.find(c => c.id === id);
    if (!item) return null;
    if (patch.name !== undefined) item.name = patch.name;
    if (patch.slug !== undefined) item.slug = slugifyText(patch.slug);
    if (patch.description !== undefined) item.description = patch.description;
    if (patch.icon !== undefined) item.icon = patch.icon;
    if (patch.visibility !== undefined) item.visibility = patch.visibility;
    if (patch.sortOrder !== undefined) item.sortOrder = patch.sortOrder;
    const count = this.getArts(workspaceId).filter(a => a.categoryId === id).length;
    return { ...item, articleCount: count };
  }

  async deleteKbCategory(workspaceId: string, id: string): Promise<boolean> {
    const cats = this.getCats(workspaceId);
    const idx = cats.findIndex(c => c.id === id);
    if (idx < 0) return false;
    cats.splice(idx, 1);
    this.getArts(workspaceId).forEach(a => {
      if (a.categoryId === id) a.categoryId = null;
    });
    return true;
  }

  private hydrateArticle(workspaceId: string, a: Omit<KbArticleDto, 'categoryName'>): KbArticleDto {
    const cat = a.categoryId ? this.getCats(workspaceId).find(c => c.id === a.categoryId) : null;
    return { ...a, categoryName: cat?.name ?? null };
  }

  async listKbArticles(
    workspaceId: string,
    filter?: { categoryId?: string; visibility?: KbVisibility; status?: KbArticleStatus; search?: string },
  ): Promise<KbArticleDto[]> {
    const q = filter?.search?.trim().toLowerCase();
    return this.getArts(workspaceId)
      .filter(a => (!filter?.categoryId ? true : a.categoryId === filter.categoryId))
      .filter(a => (!filter?.visibility ? true : a.visibility === filter.visibility))
      .filter(a => (!filter?.status ? true : a.status === filter.status))
      .filter(a =>
        !q
          ? true
          : a.title.toLowerCase().includes(q) ||
            a.summary.toLowerCase().includes(q) ||
            stripHtmlToText(a.bodyHtml).toLowerCase().includes(q) ||
            a.tags.some(t => t.toLowerCase().includes(q)),
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(a => this.hydrateArticle(workspaceId, a));
  }

  async getKbArticleBySlug(workspaceId: string, slug: string, opts?: { publicOnly?: boolean; incrementViews?: boolean }): Promise<KbArticleDto | null> {
    const item = this.getArts(workspaceId).find(a => a.slug === slug);
    if (!item) return null;
    if (opts?.publicOnly && (item.visibility !== 'public' || item.status !== 'published')) return null;
    if (opts?.incrementViews) item.viewCount += 1;
    return this.hydrateArticle(workspaceId, item);
  }

  async getKbArticleById(workspaceId: string, id: string): Promise<KbArticleDto | null> {
    const item = this.getArts(workspaceId).find(a => a.id === id);
    return item ? this.hydrateArticle(workspaceId, item) : null;
  }

  async createKbArticle(
    workspaceId: string,
    authorId: string | null,
    data: {
      categoryId?: string | null;
      title: string;
      slug?: string;
      summary?: string;
      bodyHtml: string;
      visibility?: KbVisibility;
      status?: KbArticleStatus;
      tags?: string[];
    },
  ): Promise<KbArticleDto> {
    const arts = this.getArts(workspaceId);
    const baseSlug = slugifyText(data.slug || data.title);
    let slug = baseSlug;
    let i = 2;
    while (arts.some(a => a.slug === slug)) slug = `${baseSlug}-${i++}`;
    const now = new Date().toISOString();
    const status = data.status ?? 'published';
    const created: Omit<KbArticleDto, 'categoryName'> = {
      id: randomUUID(),
      categoryId: data.categoryId ?? null,
      title: data.title,
      slug,
      summary: data.summary ?? '',
      bodyHtml: sanitizeHtml(data.bodyHtml),
      visibility: data.visibility ?? 'public',
      status,
      tags: data.tags ?? [],
      viewCount: 0,
      helpfulYes: 0,
      helpfulNo: 0,
      authorId,
      publishedAt: status === 'published' ? now : null,
      createdAt: now,
      updatedAt: now,
    };
    arts.unshift(created);
    return this.hydrateArticle(workspaceId, created);
  }

  async updateKbArticle(
    workspaceId: string,
    id: string,
    patch: Partial<{
      categoryId: string | null;
      title: string;
      slug: string;
      summary: string;
      bodyHtml: string;
      visibility: KbVisibility;
      status: KbArticleStatus;
      tags: string[];
    }>,
  ): Promise<KbArticleDto | null> {
    const arts = this.getArts(workspaceId);
    const item = arts.find(a => a.id === id);
    if (!item) return null;
    if (patch.categoryId !== undefined) item.categoryId = patch.categoryId;
    if (patch.title !== undefined) item.title = patch.title;
    if (patch.slug !== undefined) item.slug = slugifyText(patch.slug);
    if (patch.summary !== undefined) item.summary = patch.summary;
    if (patch.bodyHtml !== undefined) item.bodyHtml = sanitizeHtml(patch.bodyHtml);
    if (patch.visibility !== undefined) item.visibility = patch.visibility;
    if (patch.status !== undefined) {
      item.status = patch.status;
      if (patch.status === 'published' && !item.publishedAt) item.publishedAt = new Date().toISOString();
    }
    if (patch.tags !== undefined) item.tags = [...patch.tags];
    item.updatedAt = new Date().toISOString();
    return this.hydrateArticle(workspaceId, item);
  }

  async deleteKbArticle(workspaceId: string, id: string): Promise<boolean> {
    const arts = this.getArts(workspaceId);
    const idx = arts.findIndex(a => a.id === id);
    if (idx < 0) return false;
    arts.splice(idx, 1);
    return true;
  }

  async voteKbArticle(workspaceId: string, slug: string, voterFingerprint: string, helpful: boolean): Promise<KbArticleDto | null> {
    const item = this.getArts(workspaceId).find(a => a.slug === slug);
    if (!item) return null;
    const voteKey = `${item.id}:${voterFingerprint}`;
    if (!this.kbVotes.has(voteKey)) {
      this.kbVotes.add(voteKey);
      if (helpful) item.helpfulYes += 1;
      else item.helpfulNo += 1;
    }
    return this.hydrateArticle(workspaceId, item);
  }

  async listPublicKb(filter?: {
    categorySlug?: string;
    search?: string;
  }): Promise<{ workspaceId: string | null; categories: KbCategoryDto[]; articles: KbArticleDto[] }> {
    const wsId = [...this.kbArts.keys()][0] ?? [...this.kbCats.keys()][0] ?? null;
    if (!wsId) return { workspaceId: null, categories: [], articles: [] };
    const categories = await this.listKbCategories(wsId, 'public');
    const matchedCat = filter?.categorySlug ? categories.find(c => c.slug === filter.categorySlug) : undefined;
    const articles = await this.listKbArticles(wsId, {
      categoryId: matchedCat?.id,
      visibility: 'public',
      status: 'published',
      search: filter?.search,
    });
    return { workspaceId: wsId, categories, articles };
  }

  async getPublicKbArticle(slug: string): Promise<{ workspaceId: string; article: KbArticleDto } | null> {
    for (const wsId of this.kbArts.keys()) {
      const article = await this.getKbArticleBySlug(wsId, slug, { publicOnly: true, incrementViews: true });
      if (article) return { workspaceId: wsId, article };
    }
    return null;
  }
}

function mapDeptRow(r: TicketDepartmentRow, ticketCount?: number): TicketDepartmentDto {
  return {
    id: r.id,
    name: r.name,
    email: r.email,
    fromName: r.fromName ?? '',
    replyToEmail: r.replyToEmail ?? '',
    description: r.description,
    color: r.color ?? '#4b5bd6',
    defaultPriority: (r.defaultPriority || 'medium') as PortalTicketPriority,
    autoAssignMode: (r.autoAssignMode || 'none') as DepartmentAutoAssignMode,
    defaultAssigneeId: r.defaultAssigneeId ?? null,
    slaPolicyId: r.slaPolicyId ?? null,
    slaFirstResponseMinutes: r.slaFirstResponseMinutes,
    slaResolutionMinutes: r.slaResolutionMinutes,
    isDefault: r.isDefault,
    isActive: r.isActive,
    isPublic: r.isPublic ?? true,
    autoReplyEnabled: r.autoReplyEnabled ?? true,
    imapEnabled: r.imapEnabled ?? false,
    imapHost: r.imapHost ?? '',
    imapPort: r.imapPort ?? 993,
    imapSecure: r.imapSecure ?? true,
    imapUser: r.imapUser ?? '',
    hasImapPassword: Boolean(r.imapPasswordEnc),
    imapFolder: r.imapFolder ?? 'INBOX',
    imapDeleteAfterImport: r.imapDeleteAfterImport ?? false,
    lastPolledAt: r.lastPolledAt ? r.lastPolledAt.toISOString() : null,
    lastPollError: r.lastPollError ?? null,
    ...(ticketCount !== undefined ? { ticketCount } : {}),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

function mapCannedRow(r: CannedReplyRow): CannedReplyDto {
  return {
    id: r.id,
    departmentId: r.departmentId,
    title: r.title,
    shortcut: r.shortcut,
    body: r.body,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

function mapSlaPolicyRow(r: SlaPolicyRow): SlaPolicyDto {
  return {
    id: r.id,
    name: r.name,
    code: r.code,
    description: r.description,
    isDefault: r.isDefault,
    isActive: r.isActive,
    businessHoursMode: (r.businessHoursMode || 'business_hours') as SlaBusinessHoursMode,
    businessHours: r.businessHoursJson as SlaBusinessHoursConfig,
    targets: r.targetsJson as SlaPriorityTargetsMap,
    warningThresholdPct: r.warningThresholdPct,
    pauseOnStatuses: (r.pauseOnStatuses ?? ['on_hold', 'answered']) as PortalTicketStatus[],
    escalationNotifyRoles: r.escalationNotifyRoles ?? ['owner', 'admin'],
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

function mapSlaContractRow(r: SlaContractRow, policyName?: string, customerName?: string): SlaContractDto {
  const status = (r.status || 'active') as SlaContractStatus;
  return {
    id: r.id,
    slaPolicyId: r.slaPolicyId,
    slaPolicyName: policyName,
    customerId: r.customerId,
    customerName,
    contractId: r.contractId,
    name: r.name,
    contactIds: r.contactIds ?? [],
    startsAt: r.startsAt,
    endsAt: r.endsAt,
    status,
    effectiveStatus: computeEffectiveSlaContractStatus({ startsAt: r.startsAt, endsAt: r.endsAt, status }),
    includedTicketsPerMonth: r.includedTicketsPerMonth,
    includedSupportHours: r.includedSupportHours,
    autoRenew: r.autoRenew,
    notes: r.notes,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export class DrizzleHelpdeskStore extends BaseHelpdeskStore {
  constructor(
    private readonly db: DbClient,
    env: Env,
    crmStore: CrmStore,
    pmStore: PmStore,
    billingStore?: BillingStore,
  ) {
    super(env, crmStore, pmStore, billingStore);
  }

  private async ensureSlaPolicies(workspaceId: string): Promise<SlaPolicyDto[]> {
    const rows = await this.db.select().from(slaPolicies).where(eq(slaPolicies.workspaceId, workspaceId)).orderBy(asc(slaPolicies.createdAt));
    if (rows.length > 0) return rows.map(mapSlaPolicyRow);
    const inserted = await this.db
      .insert(slaPolicies)
      .values(
        DEFAULT_SLA_POLICY_PRESETS.map(p => ({
          workspaceId,
          name: p.name,
          code: p.code,
          description: p.description,
          isDefault: p.isDefault,
          isActive: p.isActive,
          businessHoursMode: p.businessHoursMode,
          businessHoursJson: p.businessHours,
          targetsJson: p.targets,
          warningThresholdPct: p.warningThresholdPct,
          pauseOnStatuses: p.pauseOnStatuses,
          escalationNotifyRoles: p.escalationNotifyRoles,
        })),
      )
      .returning();
    return inserted.map(mapSlaPolicyRow);
  }

  async listSlaPolicies(workspaceId: string): Promise<SlaPolicyDto[]> {
    return this.ensureSlaPolicies(workspaceId);
  }

  async createSlaPolicy(workspaceId: string, data: CreateSlaPolicyInput): Promise<SlaPolicyDto> {
    if (data.isDefault) {
      await this.db.update(slaPolicies).set({ isDefault: false }).where(eq(slaPolicies.workspaceId, workspaceId));
    }
    const [row] = await this.db
      .insert(slaPolicies)
      .values({
        workspaceId,
        name: data.name,
        code: data.code,
        description: data.description,
        isDefault: data.isDefault,
        isActive: data.isActive,
        businessHoursMode: data.businessHoursMode,
        businessHoursJson: data.businessHours,
        targetsJson: data.targets,
        warningThresholdPct: data.warningThresholdPct,
        pauseOnStatuses: data.pauseOnStatuses,
        escalationNotifyRoles: data.escalationNotifyRoles,
      })
      .returning();
    return mapSlaPolicyRow(row!);
  }

  async updateSlaPolicy(workspaceId: string, id: string, patch: UpdateSlaPolicyInput): Promise<SlaPolicyDto | null> {
    if (patch.isDefault) {
      await this.db.update(slaPolicies).set({ isDefault: false }).where(eq(slaPolicies.workspaceId, workspaceId));
    }
    const setObj: Record<string, unknown> = { updatedAt: new Date() };
    if (patch.name !== undefined) setObj.name = patch.name;
    if (patch.code !== undefined) setObj.code = patch.code;
    if (patch.description !== undefined) setObj.description = patch.description;
    if (patch.isDefault !== undefined) setObj.isDefault = patch.isDefault;
    if (patch.isActive !== undefined) setObj.isActive = patch.isActive;
    if (patch.businessHoursMode !== undefined) setObj.businessHoursMode = patch.businessHoursMode;
    if (patch.businessHours !== undefined) setObj.businessHoursJson = patch.businessHours;
    if (patch.targets !== undefined) setObj.targetsJson = patch.targets;
    if (patch.warningThresholdPct !== undefined) setObj.warningThresholdPct = patch.warningThresholdPct;
    if (patch.pauseOnStatuses !== undefined) setObj.pauseOnStatuses = patch.pauseOnStatuses;
    if (patch.escalationNotifyRoles !== undefined) setObj.escalationNotifyRoles = patch.escalationNotifyRoles;

    const [row] = await this.db
      .update(slaPolicies)
      .set(setObj)
      .where(and(eq(slaPolicies.workspaceId, workspaceId), eq(slaPolicies.id, id)))
      .returning();
    return row ? mapSlaPolicyRow(row) : null;
  }

  async deleteSlaPolicy(workspaceId: string, id: string): Promise<boolean> {
    const linked = await this.db
      .select({ id: slaContracts.id })
      .from(slaContracts)
      .where(and(eq(slaContracts.workspaceId, workspaceId), eq(slaContracts.slaPolicyId, id)))
      .limit(1);
    if (linked.length > 0) {
      throw new HelpdeskError(409, 'SLA_POLICY_IN_USE', 'Cannot delete an SLA policy that is assigned to one or more customer SLA contracts');
    }
    const deleted = await this.db
      .delete(slaPolicies)
      .where(and(eq(slaPolicies.workspaceId, workspaceId), eq(slaPolicies.id, id)))
      .returning({ id: slaPolicies.id });
    return deleted.length > 0;
  }

  async listSlaContracts(workspaceId: string, filter?: { customerId?: string; status?: string }): Promise<SlaContractDto[]> {
    const conds = [eq(slaContracts.workspaceId, workspaceId)];
    if (filter?.customerId) conds.push(eq(slaContracts.customerId, filter.customerId));
    const [rows, policies, custRows] = await Promise.all([
      this.db
        .select()
        .from(slaContracts)
        .where(and(...conds))
        .orderBy(desc(slaContracts.updatedAt)),
      this.ensureSlaPolicies(workspaceId),
      this.db.select({ id: customers.id, companyName: customers.companyName }).from(customers).where(eq(customers.workspaceId, workspaceId)),
    ]);
    const policyMap = new Map(policies.map(p => [p.id, p.name]));
    const custMap = new Map(custRows.map(c => [c.id, c.companyName]));
    const mapped = rows.map(r => mapSlaContractRow(r, policyMap.get(r.slaPolicyId), custMap.get(r.customerId)));
    return filter?.status ? mapped.filter(c => c.effectiveStatus === filter.status || c.status === filter.status) : mapped;
  }

  async createSlaContract(workspaceId: string, data: CreateSlaContractInput): Promise<SlaContractDto> {
    if (data.endsAt < data.startsAt) {
      throw new HelpdeskError(400, 'INVALID_SLA_DATES', 'SLA contract end date must be on or after start date');
    }
    const policies = await this.ensureSlaPolicies(workspaceId);
    const policy = policies.find(p => p.id === data.slaPolicyId);
    if (!policy) throw new HelpdeskError(404, 'SLA_POLICY_NOT_FOUND', 'SLA policy not found');
    const [row] = await this.db
      .insert(slaContracts)
      .values({
        workspaceId,
        slaPolicyId: data.slaPolicyId,
        customerId: data.customerId,
        contractId: data.contractId ?? null,
        name: data.name,
        contactIds: data.contactIds ?? [],
        startsAt: data.startsAt,
        endsAt: data.endsAt,
        status: data.status ?? 'active',
        includedTicketsPerMonth: data.includedTicketsPerMonth ?? null,
        includedSupportHours: data.includedSupportHours ?? null,
        autoRenew: data.autoRenew ?? false,
        notes: data.notes ?? '',
      })
      .returning();
    const cust = await this.crmStore.getCustomer360(workspaceId, data.customerId).catch(() => null);
    return mapSlaContractRow(row!, policy.name, cust?.customer.companyName);
  }

  async updateSlaContract(workspaceId: string, id: string, patch: UpdateSlaContractInput): Promise<SlaContractDto | null> {
    const [existing] = await this.db
      .select()
      .from(slaContracts)
      .where(and(eq(slaContracts.workspaceId, workspaceId), eq(slaContracts.id, id)))
      .limit(1);
    if (!existing) return null;
    const nextStart = patch.startsAt ?? existing.startsAt;
    const nextEnd = patch.endsAt ?? existing.endsAt;
    if (nextEnd < nextStart) {
      throw new HelpdeskError(400, 'INVALID_SLA_DATES', 'SLA contract end date must be on or after start date');
    }
    const setObj: Record<string, unknown> = { updatedAt: new Date() };
    if (patch.slaPolicyId !== undefined) setObj.slaPolicyId = patch.slaPolicyId;
    if (patch.customerId !== undefined) setObj.customerId = patch.customerId;
    if (patch.contractId !== undefined) setObj.contractId = patch.contractId;
    if (patch.name !== undefined) setObj.name = patch.name;
    if (patch.contactIds !== undefined) setObj.contactIds = patch.contactIds;
    if (patch.startsAt !== undefined) setObj.startsAt = patch.startsAt;
    if (patch.endsAt !== undefined) setObj.endsAt = patch.endsAt;
    if (patch.status !== undefined) setObj.status = patch.status;
    if (patch.includedTicketsPerMonth !== undefined) setObj.includedTicketsPerMonth = patch.includedTicketsPerMonth;
    if (patch.includedSupportHours !== undefined) setObj.includedSupportHours = patch.includedSupportHours;
    if (patch.autoRenew !== undefined) setObj.autoRenew = patch.autoRenew;
    if (patch.notes !== undefined) setObj.notes = patch.notes;
    const [row] = await this.db.update(slaContracts).set(setObj).where(eq(slaContracts.id, existing.id)).returning();
    if (!row) return null;
    const policies = await this.ensureSlaPolicies(workspaceId);
    const cust = await this.crmStore.getCustomer360(workspaceId, row.customerId).catch(() => null);
    return mapSlaContractRow(row, policies.find(p => p.id === row.slaPolicyId)?.name, cust?.customer.companyName);
  }

  async deleteSlaContract(workspaceId: string, id: string): Promise<boolean> {
    const deleted = await this.db
      .delete(slaContracts)
      .where(and(eq(slaContracts.workspaceId, workspaceId), eq(slaContracts.id, id)))
      .returning({ id: slaContracts.id });
    return deleted.length > 0;
  }

  private async ensureDepts(workspaceId: string): Promise<TicketDepartmentDto[]> {
    const rows = await this.db.select().from(ticketDepartments).where(eq(ticketDepartments.workspaceId, workspaceId)).orderBy(asc(ticketDepartments.name));
    let finalRows = rows;
    if (finalRows.length === 0) {
      finalRows = await this.db
        .insert(ticketDepartments)
        .values(DEFAULT_DEPARTMENTS.map(d => ({ workspaceId, ...d })))
        .returning();
    }
    const counts = await this.db
      .select({ departmentId: portalTickets.departmentId, cnt: sql<number>`count(*)::int` })
      .from(portalTickets)
      .where(and(eq(portalTickets.workspaceId, workspaceId), isNull(portalTickets.deletedAt)))
      .groupBy(portalTickets.departmentId);
    const countMap = new Map<string, number>();
    for (const c of counts) {
      if (c.departmentId) countMap.set(c.departmentId, Number(c.cnt) || 0);
    }
    return finalRows.map(r => mapDeptRow(r, countMap.get(r.id) ?? 0));
  }

  async listDepartments(workspaceId: string): Promise<TicketDepartmentDto[]> {
    return this.ensureDepts(workspaceId);
  }

  async createDepartment(workspaceId: string, data: CreateDepartmentInput): Promise<TicketDepartmentDto> {
    if (data.isDefault) {
      await this.db.update(ticketDepartments).set({ isDefault: false }).where(eq(ticketDepartments.workspaceId, workspaceId));
    }
    const { imapPassword, ...rest } = data;
    const [row] = await this.db
      .insert(ticketDepartments)
      .values({
        workspaceId,
        name: rest.name,
        email: rest.email ?? '',
        fromName: rest.fromName ?? '',
        replyToEmail: rest.replyToEmail ?? '',
        description: rest.description ?? '',
        color: rest.color ?? '#4b5bd6',
        defaultPriority: rest.defaultPriority ?? 'medium',
        autoAssignMode: rest.autoAssignMode ?? 'none',
        defaultAssigneeId: rest.defaultAssigneeId ?? null,
        slaPolicyId: rest.slaPolicyId ?? null,
        slaFirstResponseMinutes: rest.slaFirstResponseMinutes ?? 240,
        slaResolutionMinutes: rest.slaResolutionMinutes ?? 2880,
        isDefault: rest.isDefault ?? false,
        isActive: rest.isActive ?? true,
        isPublic: rest.isPublic ?? true,
        autoReplyEnabled: rest.autoReplyEnabled ?? true,
        imapEnabled: rest.imapEnabled ?? false,
        imapHost: rest.imapHost ?? '',
        imapPort: rest.imapPort ?? 993,
        imapSecure: rest.imapSecure ?? true,
        imapUser: rest.imapUser ?? '',
        imapPasswordEnc: imapPassword ? encryptSecret(imapPassword, this.env.ENCRYPTION_KEY) : null,
        imapFolder: rest.imapFolder ?? 'INBOX',
        imapDeleteAfterImport: rest.imapDeleteAfterImport ?? false,
      })
      .returning();
    return mapDeptRow(row!, 0);
  }

  async updateDepartment(workspaceId: string, id: string, patch: UpdateDepartmentInput): Promise<TicketDepartmentDto | null> {
    return this.db.transaction(async tx => {
      const scope = and(eq(ticketDepartments.workspaceId, workspaceId), eq(ticketDepartments.id, id));
      const [existing] = await tx.select().from(ticketDepartments).where(scope).for('update').limit(1);
      if (!existing) return null;
      requireReplacementImapPassword(existing, patch);
      if (patch.isDefault) {
        await tx.update(ticketDepartments).set({ isDefault: false }).where(eq(ticketDepartments.workspaceId, workspaceId));
      }
      const { imapPassword, ...rest } = patch;
      const [row] = await tx
        .update(ticketDepartments)
        .set({
          ...rest,
          ...(imapPassword ? { imapPasswordEnc: encryptSecret(imapPassword, this.env.ENCRYPTION_KEY) } : {}),
          updatedAt: new Date(),
        })
        .where(scope)
        .returning();
      return row ? mapDeptRow(row) : null;
    });
  }

  async deleteDepartment(workspaceId: string, id: string): Promise<boolean> {
    const [target] = await this.db
      .select()
      .from(ticketDepartments)
      .where(and(eq(ticketDepartments.workspaceId, workspaceId), eq(ticketDepartments.id, id)))
      .limit(1);
    if (!target) return false;
    const deleted = await this.db
      .delete(ticketDepartments)
      .where(and(eq(ticketDepartments.workspaceId, workspaceId), eq(ticketDepartments.id, id)))
      .returning({ id: ticketDepartments.id });
    if (deleted.length > 0 && target.isDefault) {
      const remaining = await this.db
        .select()
        .from(ticketDepartments)
        .where(eq(ticketDepartments.workspaceId, workspaceId))
        .orderBy(asc(ticketDepartments.name));
      const nextDef = remaining.find(r => r.isActive) ?? remaining[0];
      if (nextDef) {
        await this.db.update(ticketDepartments).set({ isDefault: true }).where(eq(ticketDepartments.id, nextDef.id));
      }
    }
    return deleted.length > 0;
  }

  async getDepartmentImapCredentials(
    workspaceId: string,
    id: string,
  ): Promise<{ host: string; port: number; secure: boolean; user: string; password: string; folder: string } | null> {
    const [row] = await this.db
      .select()
      .from(ticketDepartments)
      .where(and(eq(ticketDepartments.workspaceId, workspaceId), eq(ticketDepartments.id, id)))
      .limit(1);
    if (!row) return null;
    return {
      host: row.imapHost,
      port: row.imapPort,
      secure: row.imapSecure,
      user: row.imapUser,
      password: this.decryptSafe(row.imapPasswordEnc) ?? '',
      folder: row.imapFolder || 'INBOX',
    };
  }

  async getEmailPipingImapCredentials(
    workspaceId: string,
  ): Promise<{ host: string; port: number; secure: boolean; user: string; password: string; folder: string } | null> {
    const [row] = await this.db.select().from(emailPipingConfigs).where(eq(emailPipingConfigs.workspaceId, workspaceId)).limit(1);
    if (!row) return null;
    return {
      host: row.imapHost,
      port: row.imapPort,
      secure: row.imapSecure,
      user: row.imapUser,
      password: this.decryptSafe(row.imapPasswordEnc) ?? '',
      folder: 'INBOX',
    };
  }

  async listCannedReplies(workspaceId: string, departmentId?: string): Promise<CannedReplyDto[]> {
    let rows = await this.db.select().from(cannedReplies).where(eq(cannedReplies.workspaceId, workspaceId)).orderBy(desc(cannedReplies.updatedAt));
    if (rows.length === 0) {
      rows = await this.db
        .insert(cannedReplies)
        .values(DEFAULT_CANNED_REPLIES.map(c => ({ workspaceId, ...c })))
        .returning();
    }
    const mapped = rows.map(mapCannedRow);
    return departmentId ? mapped.filter(c => !c.departmentId || c.departmentId === departmentId) : mapped;
  }

  async createCannedReply(
    workspaceId: string,
    data: { departmentId?: string | null; title: string; shortcut?: string; body: string; createdById?: string | null },
  ): Promise<CannedReplyDto> {
    const [row] = await this.db
      .insert(cannedReplies)
      .values({
        workspaceId,
        departmentId: data.departmentId ?? null,
        title: data.title,
        shortcut: data.shortcut ?? '',
        body: data.body,
        createdById: data.createdById ?? null,
      })
      .returning();
    return mapCannedRow(row!);
  }

  async updateCannedReply(
    workspaceId: string,
    id: string,
    patch: { departmentId?: string | null; title?: string; shortcut?: string; body?: string },
  ): Promise<CannedReplyDto | null> {
    const [row] = await this.db
      .update(cannedReplies)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(cannedReplies.workspaceId, workspaceId), eq(cannedReplies.id, id)))
      .returning();
    return row ? mapCannedRow(row) : null;
  }

  async deleteCannedReply(workspaceId: string, id: string): Promise<boolean> {
    const deleted = await this.db
      .delete(cannedReplies)
      .where(and(eq(cannedReplies.workspaceId, workspaceId), eq(cannedReplies.id, id)))
      .returning({ id: cannedReplies.id });
    return deleted.length > 0;
  }

  private mapPipingRow(r: EmailPipingConfigRow) {
    return {
      id: r.id,
      enabled: r.enabled,
      inboundAddress: r.inboundAddress,
      webhookSecretEnc: r.webhookSecretEnc,
      imapHost: r.imapHost,
      imapPort: r.imapPort,
      imapSecure: r.imapSecure,
      imapUser: r.imapUser,
      imapPasswordEnc: r.imapPasswordEnc,
      defaultDepartmentId: r.defaultDepartmentId,
      lastPolledAt: r.lastPolledAt?.toISOString() ?? null,
      lastPollError: r.lastPollError,
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  async getEmailPipingConfig(workspaceId: string): Promise<EmailPipingConfigDto> {
    const [row] = await this.db.select().from(emailPipingConfigs).where(eq(emailPipingConfigs.workspaceId, workspaceId)).limit(1);
    return this.formatPipingDto(row ? this.mapPipingRow(row) : null);
  }

  async saveEmailPipingConfig(
    workspaceId: string,
    input: {
      enabled: boolean;
      inboundAddress?: string;
      webhookSecret?: string;
      imapHost?: string;
      imapPort?: number;
      imapSecure?: boolean;
      imapUser?: string;
      imapPassword?: string;
      defaultDepartmentId?: string | null;
    },
  ): Promise<EmailPipingConfigDto> {
    return this.db.transaction(async tx => {
      const [existing] = await tx.select().from(emailPipingConfigs).where(eq(emailPipingConfigs.workspaceId, workspaceId)).for('update').limit(1);
      requireReplacementImapPassword(existing, input);
      const payload = {
        enabled: input.enabled,
        inboundAddress: input.inboundAddress ?? existing?.inboundAddress ?? '',
        webhookSecretEnc: input.webhookSecret ? encryptSecret(input.webhookSecret, this.env.ENCRYPTION_KEY) : (existing?.webhookSecretEnc ?? null),
        imapHost: input.imapHost ?? existing?.imapHost ?? '',
        imapPort: input.imapPort ?? existing?.imapPort ?? 993,
        imapSecure: input.imapSecure ?? existing?.imapSecure ?? true,
        imapUser: input.imapUser ?? existing?.imapUser ?? '',
        imapPasswordEnc: input.imapPassword ? encryptSecret(input.imapPassword, this.env.ENCRYPTION_KEY) : (existing?.imapPasswordEnc ?? null),
        defaultDepartmentId: input.defaultDepartmentId !== undefined ? input.defaultDepartmentId : (existing?.defaultDepartmentId ?? null),
        updatedAt: new Date(),
      };
      if (existing) {
        const changedConnection =
          payload.imapHost !== existing.imapHost ||
          payload.imapPort !== existing.imapPort ||
          payload.imapSecure !== existing.imapSecure ||
          payload.imapUser !== existing.imapUser ||
          Boolean(input.imapPassword);
        const [row] = await tx
          .update(emailPipingConfigs)
          .set({ ...payload, ...(changedConnection ? { lastPolledAt: null, lastPollError: null } : {}) })
          .where(eq(emailPipingConfigs.id, existing.id))
          .returning();
        return this.formatPipingDto(this.mapPipingRow(row!));
      }
      const [row] = await tx
        .insert(emailPipingConfigs)
        .values({ workspaceId, ...payload })
        .returning();
      return this.formatPipingDto(this.mapPipingRow(row!));
    });
  }

  async verifyEmailPipeSecret(secret: string | undefined, workspaceId?: string): Promise<string | null> {
    if (!secret) return null;
    const rows = workspaceId
      ? await this.db.select().from(emailPipingConfigs).where(eq(emailPipingConfigs.workspaceId, workspaceId))
      : await this.db.select().from(emailPipingConfigs);
    for (const row of rows) {
      if (!row.enabled) continue;
      const expected = this.decryptSafe(row.webhookSecretEnc);
      if (!expected) continue;
      const a = Buffer.from(expected, 'utf8');
      const b = Buffer.from(secret, 'utf8');
      if (a.length === b.length && timingSafeEqual(a, b)) return row.workspaceId;
    }
    return null;
  }

  private async hydrateTicketRow(
    t: PortalTicketRow,
    replies: PortalTicketReplyRow[],
    excludeInternal = false,
    preloaded?: {
      customerName?: string;
      customerEmail?: string | null;
      contactName?: string | null;
      contactEmail?: string | null;
    },
  ): Promise<HelpdeskTicketDto> {
    let customerName = preloaded?.customerName;
    let contactName = preloaded?.contactName ?? null;
    let contactEmail = preloaded?.contactEmail ?? preloaded?.customerEmail ?? null;

    if (!preloaded) {
      const detail = await this.crmStore.getCustomer360(t.workspaceId, t.customerId).catch(() => null);
      const contact = t.contactId ? (detail?.contacts.find(c => c.id === t.contactId) ?? null) : null;
      customerName = detail?.customer.companyName ?? 'Customer';
      contactName = contact ? `${contact.firstName} ${contact.lastName}`.trim() : null;
      contactEmail = contact?.email ?? detail?.customer.email ?? null;
    }

    const mappedReplies: HelpdeskTicketReplyDto[] = replies
      .filter(r => (!excludeInternal ? true : !r.isInternal))
      .map(r => ({
        id: r.id,
        ticketId: r.ticketId,
        authorType: r.authorType as 'staff' | 'client',
        authorName: r.authorName,
        body: r.body,
        bodyHtml: r.bodyHtml ?? null,
        emailMessageId: r.emailMessageId ?? null,
        isInternal: r.isInternal,
        source: (r.source || 'portal') as TicketSource,
        createdAt: r.createdAt.toISOString(),
      }));
    const slaFirstResponseDueAt = t.slaFirstResponseDueAt ? t.slaFirstResponseDueAt.toISOString() : null;
    const slaResolutionDueAt = t.slaResolutionDueAt ? t.slaResolutionDueAt.toISOString() : null;
    const firstResponseAt = t.firstResponseAt ? t.firstResponseAt.toISOString() : null;
    const resolvedAt = t.resolvedAt ? t.resolvedAt.toISOString() : null;
    const slaPausedAt = t.slaPausedAt ? t.slaPausedAt.toISOString() : null;
    const sla = computeTicketSlaState({
      status: t.status,
      slaFirstResponseDueAt,
      slaResolutionDueAt,
      firstResponseAt,
      resolvedAt,
      slaPausedAt,
    });
    return {
      id: t.id,
      ticketNumber: t.ticketNumber,
      customerId: t.customerId,
      customerName: customerName ?? 'Customer',
      contactId: t.contactId,
      contactName,
      contactEmail,
      projectId: t.projectId,
      departmentId: t.departmentId,
      department: t.department,
      assignedToId: t.assignedToId,
      linkedTaskId: t.linkedTaskId,
      source: (t.source || 'portal') as TicketSource,
      priority: t.priority as PortalTicketPriority,
      status: t.status as PortalTicketStatus,
      subject: t.subject,
      description: t.description,
      descriptionHtml: t.descriptionHtml ?? null,
      emailMessageId: t.emailMessageId ?? null,
      emailFrom: t.emailFrom ?? null,
      emailTo: t.emailTo ?? null,
      tags: t.tagsJson ?? [],
      slaPolicyId: t.slaPolicyId ?? null,
      slaContractId: t.slaContractId ?? null,
      slaTierName: t.slaTierName ?? '',
      slaCoverage: (t.slaCoverage || 'none') as HelpdeskTicketDto['slaCoverage'],
      slaPausedAt,
      slaTotalPausedMinutes: t.slaTotalPausedMinutes ?? 0,
      slaFirstResponseDueAt,
      slaResolutionDueAt,
      firstResponseAt,
      resolvedAt,
      slaBreached: t.slaBreached || sla.firstResponseStatus === 'breached' || sla.resolutionStatus === 'breached',
      sla,
      customFields: (t.customFieldsJson ?? {}) as Record<string, unknown>,
      replies: mappedReplies,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
      deletedAt: t.deletedAt?.toISOString() ?? null,
    };
  }

  protected async findTicketByEmailMessageId(workspaceId: string, messageId: string): Promise<HelpdeskTicketDto | undefined> {
    const [row] = await this.db
      .select()
      .from(portalTickets)
      .where(and(eq(portalTickets.workspaceId, workspaceId), eq(portalTickets.emailMessageId, messageId)))
      .limit(1);
    if (!row) return undefined;
    const replies = await this.db
      .select()
      .from(portalTicketReplies)
      .where(eq(portalTicketReplies.ticketId, row.id))
      .orderBy(asc(portalTicketReplies.createdAt));
    return this.hydrateTicketRow(row, replies);
  }

  async setTicketTrashed(workspaceId: string, ticketId: string, trashed: boolean): Promise<boolean> {
    const now = new Date();
    const [updated] = await this.db
      .update(portalTickets)
      .set({ deletedAt: trashed ? now : null, updatedAt: now })
      .where(
        and(
          eq(portalTickets.workspaceId, workspaceId),
          eq(portalTickets.id, ticketId),
          trashed ? isNull(portalTickets.deletedAt) : sql`${portalTickets.deletedAt} is not null`,
        ),
      )
      .returning({ id: portalTickets.id });
    return Boolean(updated);
  }

  async getTicketQueueCounts(workspaceId: string): Promise<HelpdeskQueueCountsDto> {
    const [counts] = await this.db
      .select({
        active: sql<number>`count(*) filter (where ${inArray(portalTickets.status, [...ACTIVE_HELPDESK_TICKET_STATUSES])})`.mapWith(Number),
        waitingOnCustomer: sql<number>`count(*) filter (where ${eq(portalTickets.status, 'answered')})`.mapWith(Number),
      })
      .from(portalTickets)
      .where(and(eq(portalTickets.workspaceId, workspaceId), isNull(portalTickets.deletedAt)));
    return counts ?? { active: 0, waitingOnCustomer: 0 };
  }

  async listTickets(workspaceId: string, filter?: TicketListFilter): Promise<HelpdeskTicketDto[]> {
    const conds = [eq(portalTickets.workspaceId, workspaceId)];
    if (filter?.deletion === 'trashed') conds.push(sql`${portalTickets.deletedAt} is not null`);
    else if (filter?.deletion !== 'all') conds.push(isNull(portalTickets.deletedAt));
    if (filter?.customerId) conds.push(eq(portalTickets.customerId, filter.customerId));
    if (filter?.status) conds.push(eq(portalTickets.status, filter.status));
    if (filter?.priority) conds.push(eq(portalTickets.priority, filter.priority));
    if (filter?.departmentId) conds.push(eq(portalTickets.departmentId, filter.departmentId));
    if (filter?.assignedToId) conds.push(eq(portalTickets.assignedToId, filter.assignedToId));

    const rows = await this.db
      .select()
      .from(portalTickets)
      .where(and(...conds))
      .orderBy(desc(portalTickets.updatedAt));
    if (rows.length === 0) return [];
    const customerIds = [...new Set(rows.map(r => r.customerId))];
    const contactIds = [...new Set(rows.map(r => r.contactId).filter((id): id is string => Boolean(id)))];
    const [replyRows, custRows, contactRows] = await Promise.all([
      this.db
        .select()
        .from(portalTicketReplies)
        .where(
          inArray(
            portalTicketReplies.ticketId,
            rows.map(r => r.id),
          ),
        )
        .orderBy(asc(portalTicketReplies.createdAt)),
      customerIds.length > 0
        ? this.db
            .select({ id: customers.id, companyName: customers.companyName, email: customers.email })
            .from(customers)
            .where(and(eq(customers.workspaceId, workspaceId), inArray(customers.id, customerIds)))
        : Promise.resolve([]),
      contactIds.length > 0
        ? this.db
            .select({ id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, email: contacts.email })
            .from(contacts)
            .where(and(eq(contacts.workspaceId, workspaceId), inArray(contacts.id, contactIds)))
        : Promise.resolve([]),
    ]);
    const replyMap = new Map<string, PortalTicketReplyRow[]>();
    for (const rr of replyRows) {
      const list = replyMap.get(rr.ticketId) ?? [];
      list.push(rr);
      replyMap.set(rr.ticketId, list);
    }
    const custMap = new Map(custRows.map(c => [c.id, c]));
    const contactMap = new Map(contactRows.map(c => [c.id, c]));
    const hydrated = await Promise.all(
      rows.map(r => {
        const cust = custMap.get(r.customerId);
        const ct = r.contactId ? contactMap.get(r.contactId) : undefined;
        return this.hydrateTicketRow(r, replyMap.get(r.id) ?? [], Boolean(filter?.excludeInternalReplies), {
          customerName: cust?.companyName ?? 'Customer',
          customerEmail: cust?.email ?? null,
          contactName: ct ? `${ct.firstName} ${ct.lastName}`.trim() : null,
          contactEmail: ct?.email ?? cust?.email ?? null,
        });
      }),
    );
    return this.filterTicketsBySearch(workspaceId, hydrated, filter?.search);
  }

  async getTicket(workspaceId: string, ticketId: string, opts?: { excludeInternalReplies?: boolean }): Promise<HelpdeskTicketDto | null> {
    const [row] = await this.db
      .select()
      .from(portalTickets)
      .where(and(eq(portalTickets.workspaceId, workspaceId), eq(portalTickets.id, ticketId), isNull(portalTickets.deletedAt)))
      .limit(1);
    if (!row) return null;
    const replies = await this.db
      .select()
      .from(portalTicketReplies)
      .where(eq(portalTicketReplies.ticketId, row.id))
      .orderBy(asc(portalTicketReplies.createdAt));
    return this.hydrateTicketRow(row, replies, Boolean(opts?.excludeInternalReplies));
  }

  async createTicket(input: CreateHelpdeskTicketInput): Promise<HelpdeskTicketDto> {
    const depts = await this.ensureDepts(input.workspaceId);
    const dept =
      (input.departmentId ? depts.find(d => d.id === input.departmentId) : undefined) ??
      (input.department ? depts.find(d => d.name.toLowerCase() === input.department!.toLowerCase()) : undefined) ??
      depts.find(d => d.isDefault && d.isActive) ??
      depts.find(d => d.isActive) ??
      depts[0];
    const nowMs = Date.now();
    const priority = input.priority ?? dept?.defaultPriority ?? 'medium';
    const entitlement = await this.previewSlaEntitlement(input.workspaceId, input.customerId, input.contactId ?? null, priority);
    const countRows = await this.db
      .select({ id: portalTickets.id, assignedToId: portalTickets.assignedToId, status: portalTickets.status })
      .from(portalTickets)
      .where(eq(portalTickets.workspaceId, input.workspaceId));
    const ticketNumber = await this.allocateTicketNumber(input.workspaceId, input.customerId, () => `TKT-${String(countRows.length + 1).padStart(5, '0')}`);

    let assignedToId = input.assignedToId ?? null;
    if (!assignedToId && dept && dept.autoAssignMode !== 'none') {
      const openByAssignee = new Map<string, number>();
      for (const t of countRows) {
        if (t.status !== 'closed' && t.assignedToId) {
          openByAssignee.set(t.assignedToId, (openByAssignee.get(t.assignedToId) ?? 0) + 1);
        }
      }
      assignedToId = await this.resolveDepartmentAutoAssignee(input.workspaceId, dept, openByAssignee);
    }

    const sanitizedDescHtml = input.descriptionHtml?.trim() ? sanitizeHtml(input.descriptionHtml) : null;
    const plainDescription = input.description.trim() || (sanitizedDescHtml ? stripHtmlToText(sanitizedDescHtml) : '');

    const frMins = dept?.slaFirstResponseMinutes ?? 240;
    const resMins = dept?.slaResolutionMinutes ?? 2880;
    const priorityFactor = priority === 'urgent' ? 0.25 : priority === 'high' ? 0.5 : 1;
    const frDueDate = entitlement.estimatedFirstResponseDueAt
      ? new Date(entitlement.estimatedFirstResponseDueAt)
      : new Date(nowMs + Math.round(frMins * priorityFactor) * 60_000);
    const resDueDate = entitlement.estimatedResolutionDueAt
      ? new Date(entitlement.estimatedResolutionDueAt)
      : new Date(nowMs + Math.round(resMins * priorityFactor) * 60_000);

    const [row] = await this.db
      .insert(portalTickets)
      .values({
        workspaceId: input.workspaceId,
        customerId: input.customerId,
        contactId: input.contactId ?? null,
        projectId: input.projectId ?? null,
        departmentId: dept?.id ?? null,
        assignedToId,
        ticketNumber,
        subject: input.subject,
        department: input.department || dept?.name || 'General Support',
        priority,
        status: 'open',
        source: input.source ?? 'staff',
        emailMessageId: input.emailMessageId ?? null,
        emailReferences: input.emailReferences ?? null,
        emailFrom: input.emailFrom ?? null,
        emailTo: input.emailTo ?? null,
        tagsJson: input.tags ?? [],
        slaPolicyId: entitlement.policy?.id ?? null,
        slaContractId: entitlement.contract?.id ?? null,
        slaTierName: entitlement.policy?.name ?? '',
        slaCoverage: entitlement.coverage,
        slaPausedAt: null,
        slaTotalPausedMinutes: 0,
        slaFirstResponseDueAt: frDueDate,
        slaResolutionDueAt: resDueDate,
        customFieldsJson: input.customFields ?? {},
        description: plainDescription,
        descriptionHtml: sanitizedDescHtml,
      })
      .returning();
    return this.hydrateTicketRow(row!, []);
  }

  async updateTicket(workspaceId: string, ticketId: string, patch: UpdateHelpdeskTicketInput): Promise<HelpdeskTicketDto | null> {
    const [existing] = await this.db
      .select()
      .from(portalTickets)
      .where(and(eq(portalTickets.workspaceId, workspaceId), eq(portalTickets.id, ticketId), isNull(portalTickets.deletedAt)))
      .limit(1);
    if (!existing) return null;

    let departmentName = patch.department;
    if (patch.departmentId && !departmentName) {
      const depts = await this.ensureDepts(workspaceId);
      departmentName = depts.find(d => d.id === patch.departmentId)?.name;
    }

    const now = new Date();
    const updateSet: Record<string, unknown> = { updatedAt: now };
    if (patch.departmentId !== undefined) updateSet.departmentId = patch.departmentId;
    if (departmentName !== undefined) updateSet.department = departmentName;
    if (patch.priority !== undefined) updateSet.priority = patch.priority;
    if (patch.assignedToId !== undefined) updateSet.assignedToId = patch.assignedToId;
    if (patch.projectId !== undefined) updateSet.projectId = patch.projectId;
    if (patch.linkedTaskId !== undefined) updateSet.linkedTaskId = patch.linkedTaskId;
    if (patch.tags !== undefined) updateSet.tagsJson = patch.tags;
    if (patch.customFields !== undefined) updateSet.customFieldsJson = patch.customFields;
    if (patch.status !== undefined) {
      const pauseUpdate = await this.computeSlaPauseUpdate(
        workspaceId,
        {
          slaPolicyId: existing.slaPolicyId ?? null,
          status: existing.status,
          slaPausedAt: existing.slaPausedAt ? existing.slaPausedAt.toISOString() : null,
          slaTotalPausedMinutes: existing.slaTotalPausedMinutes ?? 0,
          slaResolutionDueAt: existing.slaResolutionDueAt ? existing.slaResolutionDueAt.toISOString() : null,
        },
        patch.status,
        now,
      );
      updateSet.slaPausedAt = pauseUpdate.slaPausedAt ? new Date(pauseUpdate.slaPausedAt) : null;
      updateSet.slaTotalPausedMinutes = pauseUpdate.slaTotalPausedMinutes;
      updateSet.slaResolutionDueAt = pauseUpdate.slaResolutionDueAt ? new Date(pauseUpdate.slaResolutionDueAt) : null;
      updateSet.status = patch.status;
      if (patch.status === 'closed' && !existing.resolvedAt) updateSet.resolvedAt = now;
      else if (patch.status !== 'closed') updateSet.resolvedAt = null;
    }

    await this.db
      .update(portalTickets)
      .set(updateSet)
      .where(and(eq(portalTickets.id, existing.id), isNull(portalTickets.deletedAt)));
    return this.getTicket(workspaceId, existing.id);
  }

  async replyTicket(input: ReplyHelpdeskTicketInput): Promise<HelpdeskTicketReplyDto | null> {
    const [ticket] = await this.db
      .select()
      .from(portalTickets)
      .where(and(eq(portalTickets.workspaceId, input.workspaceId), eq(portalTickets.id, input.ticketId), isNull(portalTickets.deletedAt)))
      .limit(1);
    if (!ticket) return null;

    const sanitizedBodyHtml = input.bodyHtml?.trim() ? sanitizeHtml(input.bodyHtml) : null;
    const plainBody = input.body.trim() || (sanitizedBodyHtml ? stripHtmlToText(sanitizedBodyHtml) : '');
    const now = new Date();
    const [reply] = await this.db
      .insert(portalTicketReplies)
      .values({
        workspaceId: input.workspaceId,
        ticketId: ticket.id,
        authorType: input.authorType,
        authorUserId: input.authorUserId ?? null,
        authorContactId: input.authorContactId ?? null,
        authorName: input.authorName,
        body: plainBody,
        bodyHtml: sanitizedBodyHtml,
        emailMessageId: input.emailMessageId ?? null,
        isInternal: Boolean(input.isInternal),
        source: input.source ?? (input.authorType === 'staff' ? 'staff' : 'portal'),
      })
      .returning();

    const ticketPatch: Record<string, unknown> = { updatedAt: now };
    if (input.authorType === 'staff' && !input.isInternal && !ticket.firstResponseAt) {
      ticketPatch.firstResponseAt = now;
      if (ticket.slaFirstResponseDueAt && now.getTime() > ticket.slaFirstResponseDueAt.getTime()) {
        ticketPatch.slaBreached = true;
      }
    }
    if (!input.isInternal) {
      const nextStatus = input.nextStatus ?? (input.authorType === 'staff' ? 'answered' : 'open');
      const pauseUpdate = await this.computeSlaPauseUpdate(
        input.workspaceId,
        {
          slaPolicyId: ticket.slaPolicyId ?? null,
          status: ticket.status,
          slaPausedAt: ticket.slaPausedAt ? ticket.slaPausedAt.toISOString() : null,
          slaTotalPausedMinutes: ticket.slaTotalPausedMinutes ?? 0,
          slaResolutionDueAt: ticket.slaResolutionDueAt ? ticket.slaResolutionDueAt.toISOString() : null,
        },
        nextStatus,
        now,
      );
      ticketPatch.slaPausedAt = pauseUpdate.slaPausedAt ? new Date(pauseUpdate.slaPausedAt) : null;
      ticketPatch.slaTotalPausedMinutes = pauseUpdate.slaTotalPausedMinutes;
      ticketPatch.slaResolutionDueAt = pauseUpdate.slaResolutionDueAt ? new Date(pauseUpdate.slaResolutionDueAt) : null;
      ticketPatch.status = nextStatus;
      if (nextStatus === 'closed' && !ticket.resolvedAt) ticketPatch.resolvedAt = now;
    }
    await this.db.update(portalTickets).set(ticketPatch).where(eq(portalTickets.id, ticket.id));

    return {
      id: reply!.id,
      ticketId: reply!.ticketId,
      authorType: reply!.authorType as 'staff' | 'client',
      authorName: reply!.authorName,
      body: reply!.body,
      bodyHtml: reply!.bodyHtml ?? null,
      emailMessageId: reply!.emailMessageId ?? null,
      isInternal: reply!.isInternal,
      source: (reply!.source || 'portal') as TicketSource,
      createdAt: reply!.createdAt.toISOString(),
    };
  }

  // ---- Knowledge Base (Drizzle) ----
  private mapKbCategory(r: KbCategoryRow, articleCount: number): KbCategoryDto {
    return {
      id: r.id,
      name: r.name,
      slug: r.slug,
      description: r.description,
      icon: r.icon,
      visibility: r.visibility as KbVisibility,
      sortOrder: r.sortOrder,
      articleCount,
      createdAt: r.createdAt.toISOString(),
    };
  }

  private mapKbArticle(r: KbArticleRow, catMap: Map<string, string>): KbArticleDto {
    return {
      id: r.id,
      categoryId: r.categoryId,
      categoryName: r.categoryId ? (catMap.get(r.categoryId) ?? null) : null,
      title: r.title,
      slug: r.slug,
      summary: r.summary,
      bodyHtml: r.bodyHtml,
      visibility: r.visibility as KbVisibility,
      status: r.status as KbArticleStatus,
      tags: r.tagsJson ?? [],
      viewCount: r.viewCount,
      helpfulYes: r.helpfulYes,
      helpfulNo: r.helpfulNo,
      authorId: r.authorId,
      publishedAt: r.publishedAt ? r.publishedAt.toISOString() : null,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  async listKbCategories(workspaceId: string, visibility?: KbVisibility): Promise<KbCategoryDto[]> {
    const conds = [eq(kbCategories.workspaceId, workspaceId)];
    if (visibility) conds.push(eq(kbCategories.visibility, visibility));
    const [cats, arts] = await Promise.all([
      this.db
        .select()
        .from(kbCategories)
        .where(and(...conds))
        .orderBy(asc(kbCategories.sortOrder), asc(kbCategories.name)),
      this.db
        .select({ categoryId: kbArticles.categoryId, visibility: kbArticles.visibility, status: kbArticles.status })
        .from(kbArticles)
        .where(eq(kbArticles.workspaceId, workspaceId)),
    ]);
    return cats.map(c =>
      this.mapKbCategory(c, arts.filter(a => a.categoryId === c.id && (!visibility || (a.visibility === visibility && a.status === 'published'))).length),
    );
  }

  async createKbCategory(
    workspaceId: string,
    data: { name: string; slug?: string; description?: string; icon?: string; visibility?: KbVisibility; sortOrder?: number },
  ): Promise<KbCategoryDto> {
    const existing = await this.db.select({ slug: kbCategories.slug }).from(kbCategories).where(eq(kbCategories.workspaceId, workspaceId));
    const slugs = new Set(existing.map(e => e.slug));
    const base = slugifyText(data.slug || data.name);
    let slug = base;
    let i = 2;
    while (slugs.has(slug)) slug = `${base}-${i++}`;
    const [row] = await this.db
      .insert(kbCategories)
      .values({
        workspaceId,
        name: data.name,
        slug,
        description: data.description ?? '',
        icon: data.icon ?? 'book-open',
        visibility: data.visibility ?? 'public',
        sortOrder: data.sortOrder ?? existing.length,
      })
      .returning();
    return this.mapKbCategory(row!, 0);
  }

  async updateKbCategory(
    workspaceId: string,
    id: string,
    patch: Partial<{ name: string; slug: string; description: string; icon: string; visibility: KbVisibility; sortOrder: number }>,
  ): Promise<KbCategoryDto | null> {
    const [row] = await this.db
      .update(kbCategories)
      .set({
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.slug !== undefined ? { slug: slugifyText(patch.slug) } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
        ...(patch.visibility !== undefined ? { visibility: patch.visibility } : {}),
        ...(patch.sortOrder !== undefined ? { sortOrder: patch.sortOrder } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(kbCategories.workspaceId, workspaceId), eq(kbCategories.id, id)))
      .returning();
    if (!row) return null;
    const arts = await this.db
      .select({ id: kbArticles.id })
      .from(kbArticles)
      .where(and(eq(kbArticles.workspaceId, workspaceId), eq(kbArticles.categoryId, id)));
    return this.mapKbCategory(row, arts.length);
  }

  async deleteKbCategory(workspaceId: string, id: string): Promise<boolean> {
    const deleted = await this.db
      .delete(kbCategories)
      .where(and(eq(kbCategories.workspaceId, workspaceId), eq(kbCategories.id, id)))
      .returning({ id: kbCategories.id });
    return deleted.length > 0;
  }

  async listKbArticles(
    workspaceId: string,
    filter?: { categoryId?: string; visibility?: KbVisibility; status?: KbArticleStatus; search?: string },
  ): Promise<KbArticleDto[]> {
    const conds = [eq(kbArticles.workspaceId, workspaceId)];
    if (filter?.categoryId) conds.push(eq(kbArticles.categoryId, filter.categoryId));
    if (filter?.visibility) conds.push(eq(kbArticles.visibility, filter.visibility));
    if (filter?.status) conds.push(eq(kbArticles.status, filter.status));

    const [rows, cats] = await Promise.all([
      this.db
        .select()
        .from(kbArticles)
        .where(and(...conds))
        .orderBy(desc(kbArticles.updatedAt)),
      this.db.select({ id: kbCategories.id, name: kbCategories.name }).from(kbCategories).where(eq(kbCategories.workspaceId, workspaceId)),
    ]);
    const catMap = new Map(cats.map(c => [c.id, c.name]));
    const q = filter?.search?.trim().toLowerCase();
    return rows
      .filter(a =>
        !q
          ? true
          : a.title.toLowerCase().includes(q) ||
            a.summary.toLowerCase().includes(q) ||
            stripHtmlToText(a.bodyHtml).toLowerCase().includes(q) ||
            (a.tagsJson ?? []).some(t => t.toLowerCase().includes(q)),
      )
      .map(r => this.mapKbArticle(r, catMap));
  }

  async getKbArticleBySlug(workspaceId: string, slug: string, opts?: { publicOnly?: boolean; incrementViews?: boolean }): Promise<KbArticleDto | null> {
    const [row] = await this.db
      .select()
      .from(kbArticles)
      .where(and(eq(kbArticles.workspaceId, workspaceId), eq(kbArticles.slug, slug)))
      .limit(1);
    if (!row) return null;
    if (opts?.publicOnly && (row.visibility !== 'public' || row.status !== 'published')) return null;
    let finalRow = row;
    if (opts?.incrementViews) {
      const [inc] = await this.db
        .update(kbArticles)
        .set({ viewCount: sql`${kbArticles.viewCount} + 1` })
        .where(eq(kbArticles.id, row.id))
        .returning();
      if (inc) finalRow = inc;
    }
    const cats = await this.db.select({ id: kbCategories.id, name: kbCategories.name }).from(kbCategories).where(eq(kbCategories.workspaceId, workspaceId));
    return this.mapKbArticle(finalRow, new Map(cats.map(c => [c.id, c.name])));
  }

  async getKbArticleById(workspaceId: string, id: string): Promise<KbArticleDto | null> {
    const [row] = await this.db
      .select()
      .from(kbArticles)
      .where(and(eq(kbArticles.workspaceId, workspaceId), eq(kbArticles.id, id)))
      .limit(1);
    if (!row) return null;
    const cats = await this.db.select({ id: kbCategories.id, name: kbCategories.name }).from(kbCategories).where(eq(kbCategories.workspaceId, workspaceId));
    return this.mapKbArticle(row, new Map(cats.map(c => [c.id, c.name])));
  }

  async createKbArticle(
    workspaceId: string,
    authorId: string | null,
    data: {
      categoryId?: string | null;
      title: string;
      slug?: string;
      summary?: string;
      bodyHtml: string;
      visibility?: KbVisibility;
      status?: KbArticleStatus;
      tags?: string[];
    },
  ): Promise<KbArticleDto> {
    const existing = await this.db.select({ slug: kbArticles.slug }).from(kbArticles).where(eq(kbArticles.workspaceId, workspaceId));
    const slugs = new Set(existing.map(e => e.slug));
    const base = slugifyText(data.slug || data.title);
    let slug = base;
    let i = 2;
    while (slugs.has(slug)) slug = `${base}-${i++}`;
    const status = data.status ?? 'published';
    const [row] = await this.db
      .insert(kbArticles)
      .values({
        workspaceId,
        categoryId: data.categoryId ?? null,
        title: data.title,
        slug,
        summary: data.summary ?? '',
        bodyHtml: sanitizeHtml(data.bodyHtml),
        visibility: data.visibility ?? 'public',
        status,
        tagsJson: data.tags ?? [],
        authorId,
        publishedAt: status === 'published' ? new Date() : null,
      })
      .returning();
    const cats = await this.db.select({ id: kbCategories.id, name: kbCategories.name }).from(kbCategories).where(eq(kbCategories.workspaceId, workspaceId));
    return this.mapKbArticle(row!, new Map(cats.map(c => [c.id, c.name])));
  }

  async updateKbArticle(
    workspaceId: string,
    id: string,
    patch: Partial<{
      categoryId: string | null;
      title: string;
      slug: string;
      summary: string;
      bodyHtml: string;
      visibility: KbVisibility;
      status: KbArticleStatus;
      tags: string[];
    }>,
  ): Promise<KbArticleDto | null> {
    const [existing] = await this.db
      .select()
      .from(kbArticles)
      .where(and(eq(kbArticles.workspaceId, workspaceId), eq(kbArticles.id, id)))
      .limit(1);
    if (!existing) return null;
    const [row] = await this.db
      .update(kbArticles)
      .set({
        ...(patch.categoryId !== undefined ? { categoryId: patch.categoryId } : {}),
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.slug !== undefined ? { slug: slugifyText(patch.slug) } : {}),
        ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
        ...(patch.bodyHtml !== undefined ? { bodyHtml: sanitizeHtml(patch.bodyHtml) } : {}),
        ...(patch.visibility !== undefined ? { visibility: patch.visibility } : {}),
        ...(patch.status !== undefined
          ? { status: patch.status, ...(patch.status === 'published' && !existing.publishedAt ? { publishedAt: new Date() } : {}) }
          : {}),
        ...(patch.tags !== undefined ? { tagsJson: patch.tags } : {}),
        updatedAt: new Date(),
      })
      .where(eq(kbArticles.id, existing.id))
      .returning();
    if (!row) return null;
    const cats = await this.db.select({ id: kbCategories.id, name: kbCategories.name }).from(kbCategories).where(eq(kbCategories.workspaceId, workspaceId));
    return this.mapKbArticle(row, new Map(cats.map(c => [c.id, c.name])));
  }

  async deleteKbArticle(workspaceId: string, id: string): Promise<boolean> {
    const deleted = await this.db
      .delete(kbArticles)
      .where(and(eq(kbArticles.workspaceId, workspaceId), eq(kbArticles.id, id)))
      .returning({ id: kbArticles.id });
    return deleted.length > 0;
  }

  async voteKbArticle(workspaceId: string, slug: string, voterFingerprint: string, helpful: boolean): Promise<KbArticleDto | null> {
    const [row] = await this.db
      .select()
      .from(kbArticles)
      .where(and(eq(kbArticles.workspaceId, workspaceId), eq(kbArticles.slug, slug)))
      .limit(1);
    if (!row) return null;
    const existingVote = await this.db
      .select({ id: kbArticleVotes.id })
      .from(kbArticleVotes)
      .where(and(eq(kbArticleVotes.articleId, row.id), eq(kbArticleVotes.voterFingerprint, voterFingerprint)))
      .limit(1);
    if (existingVote.length === 0) {
      await this.db.insert(kbArticleVotes).values({ workspaceId, articleId: row.id, voterFingerprint, helpful });
      await this.db
        .update(kbArticles)
        .set(helpful ? { helpfulYes: row.helpfulYes + 1 } : { helpfulNo: row.helpfulNo + 1 })
        .where(eq(kbArticles.id, row.id));
    }
    return this.getKbArticleById(workspaceId, row.id);
  }

  async listPublicKb(filter?: {
    categorySlug?: string;
    search?: string;
  }): Promise<{ workspaceId: string | null; categories: KbCategoryDto[]; articles: KbArticleDto[] }> {
    const [sample] = await this.db
      .select({ workspaceId: kbArticles.workspaceId })
      .from(kbArticles)
      .where(and(eq(kbArticles.visibility, 'public'), eq(kbArticles.status, 'published')))
      .limit(1);
    const [catSample] = !sample
      ? await this.db.select({ workspaceId: kbCategories.workspaceId }).from(kbCategories).where(eq(kbCategories.visibility, 'public')).limit(1)
      : [null];
    const wsId = sample?.workspaceId ?? catSample?.workspaceId ?? null;
    if (!wsId) return { workspaceId: null, categories: [], articles: [] };
    const categories = await this.listKbCategories(wsId, 'public');
    const matchedCat = filter?.categorySlug ? categories.find(c => c.slug === filter.categorySlug) : undefined;
    const articles = await this.listKbArticles(wsId, {
      categoryId: matchedCat?.id,
      visibility: 'public',
      status: 'published',
      search: filter?.search,
    });
    return { workspaceId: wsId, categories, articles };
  }

  async getPublicKbArticle(slug: string): Promise<{ workspaceId: string; article: KbArticleDto } | null> {
    const [row] = await this.db
      .select({ workspaceId: kbArticles.workspaceId })
      .from(kbArticles)
      .where(and(eq(kbArticles.slug, slug), eq(kbArticles.visibility, 'public'), eq(kbArticles.status, 'published')))
      .limit(1);
    if (!row) return null;
    const article = await this.getKbArticleBySlug(row.workspaceId, slug, { publicOnly: true, incrementViews: true });
    return article ? { workspaceId: row.workspaceId, article } : null;
  }
}

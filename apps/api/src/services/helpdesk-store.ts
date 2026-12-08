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
  kbArticles,
  kbArticleVotes,
  kbCategories,
  portalTicketReplies,
  portalTickets,
  sql,
  ticketDepartments,
  type CannedReplyRow,
  type DbClient,
  type EmailPipingConfigRow,
  type KbArticleRow,
  type KbCategoryRow,
  type PortalTicketReplyRow,
  type PortalTicketRow,
  type TicketDepartmentRow,
} from '@crm-studio/db';
import {
  computeTicketSlaState,
  slugifyText,
  type CannedReplyDto,
  type EmailPipingConfigDto,
  type HelpdeskTicketDto,
  type HelpdeskTicketReplyDto,
  type KbArticleDto,
  type KbArticleStatus,
  type KbCategoryDto,
  type KbVisibility,
  type PortalTicketPriority,
  type PortalTicketStatus,
  type TicketDepartmentDto,
  type TicketSource,
} from '@crm-studio/shared';
import type { Env } from '../config/env.js';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import { sanitizeHtml } from '../lib/sanitize.js';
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

function maskSecret(plaintext: string | null): string {
  if (!plaintext) return '';
  if (plaintext.length <= 6) return '••••••';
  return `${plaintext.slice(0, 4)}••••${plaintext.slice(-4)}`;
}

const DEFAULT_DEPARTMENTS: Array<Omit<TicketDepartmentDto, 'id' | 'createdAt'>> = [
  {
    name: 'General Support',
    email: 'support@studio.local',
    description: 'General client questions, onboarding, and workspace support',
    slaFirstResponseMinutes: 240,
    slaResolutionMinutes: 2880,
    isDefault: true,
    isActive: true,
  },
  {
    name: 'Billing & Payments',
    email: 'billing@studio.local',
    description: 'Invoices, payment verification, receipts, and credit notes',
    slaFirstResponseMinutes: 180,
    slaResolutionMinutes: 1440,
    isDefault: false,
    isActive: true,
  },
  {
    name: 'Technical Support',
    email: 'tech@studio.local',
    description: 'Bugs, infrastructure, deployments, and integrations',
    slaFirstResponseMinutes: 120,
    slaResolutionMinutes: 1440,
    isDefault: false,
    isActive: true,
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
  source?: TicketSource;
  emailMessageId?: string | null;
  tags?: string[];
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
}

export interface ReplyHelpdeskTicketInput {
  workspaceId: string;
  ticketId: string;
  authorType: 'staff' | 'client';
  authorUserId?: string | null;
  authorContactId?: string | null;
  authorName: string;
  body: string;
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
}

export interface HelpdeskStore {
  // Departments
  listDepartments(workspaceId: string): Promise<TicketDepartmentDto[]>;
  createDepartment(workspaceId: string, data: Omit<TicketDepartmentDto, 'id' | 'createdAt'>): Promise<TicketDepartmentDto>;
  updateDepartment(workspaceId: string, id: string, patch: Partial<Omit<TicketDepartmentDto, 'id' | 'createdAt'>>): Promise<TicketDepartmentDto | null>;
  deleteDepartment(workspaceId: string, id: string): Promise<boolean>;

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
  listTickets(
    workspaceId: string,
    filter?: {
      customerId?: string;
      status?: string;
      priority?: string;
      departmentId?: string;
      assignedToId?: string;
      search?: string;
      excludeInternalReplies?: boolean;
    },
  ): Promise<HelpdeskTicketDto[]>;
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
  ingestPipedEmail(input: EmailPipeInput, resolvedWorkspaceId: string): Promise<{ action: 'replied' | 'created'; ticket: HelpdeskTicketDto }>;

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
  const m = subject.match(/\[?#?(TKT-\d+)\]?/i);
  return m?.[1]?.toUpperCase() ?? null;
}

abstract class BaseHelpdeskStore implements HelpdeskStore {
  constructor(
    protected readonly env: Env,
    protected readonly crmStore: CrmStore,
    protected readonly pmStore: PmStore,
  ) {}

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

  async ingestPipedEmail(input: EmailPipeInput, resolvedWorkspaceId: string): Promise<{ action: 'replied' | 'created'; ticket: HelpdeskTicketDto }> {
    const body = (input.bodyText?.trim() || (input.bodyHtml ? stripHtmlToText(input.bodyHtml) : '') || '(Empty email body)').slice(0, 8000);
    const existingTickets = await this.listTickets(resolvedWorkspaceId);

    // 1. Try matching existing ticket by subject tag [#TKT-00001] or In-Reply-To message ID
    const subjectTicketNum = extractTicketNumberFromSubject(input.subject);
    let matched: HelpdeskTicketDto | undefined;
    if (subjectTicketNum) {
      matched = existingTickets.find(t => t.ticketNumber.toUpperCase() === subjectTicketNum);
    }
    if (!matched && input.inReplyTo) {
      matched = await this.findTicketByEmailMessageId(resolvedWorkspaceId, input.inReplyTo);
    }

    if (matched) {
      await this.replyTicket({
        workspaceId: resolvedWorkspaceId,
        ticketId: matched.id,
        authorType: 'client',
        authorContactId: matched.contactId,
        authorName: input.fromName || input.fromEmail,
        body,
        isInternal: false,
        source: 'email',
        nextStatus: 'open',
      });
      const refreshed = (await this.getTicket(resolvedWorkspaceId, matched.id))!;
      return { action: 'replied', ticket: refreshed };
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
      (toLower ? depts.find(d => d.email.trim().toLowerCase() === toLower && d.isActive) : undefined) ?? depts.find(d => d.isDefault && d.isActive) ?? depts[0];

    const created = await this.createTicket({
      workspaceId: resolvedWorkspaceId,
      customerId,
      contactId,
      departmentId: matchedDept?.id ?? null,
      department: matchedDept?.name ?? 'General Support',
      priority: 'medium',
      subject: input.subject.trim().slice(0, 200),
      description: body,
      source: 'email',
      emailMessageId: input.messageId ?? null,
      tags: ['email'],
    });
    return { action: 'created', ticket: created };
  }

  protected abstract findTicketByEmailMessageId(workspaceId: string, messageId: string): Promise<HelpdeskTicketDto | undefined>;

  abstract listDepartments(workspaceId: string): Promise<TicketDepartmentDto[]>;
  abstract createDepartment(workspaceId: string, data: Omit<TicketDepartmentDto, 'id' | 'createdAt'>): Promise<TicketDepartmentDto>;
  abstract updateDepartment(
    workspaceId: string,
    id: string,
    patch: Partial<Omit<TicketDepartmentDto, 'id' | 'createdAt'>>,
  ): Promise<TicketDepartmentDto | null>;
  abstract deleteDepartment(workspaceId: string, id: string): Promise<boolean>;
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
  abstract listTickets(
    workspaceId: string,
    filter?: {
      customerId?: string;
      status?: string;
      priority?: string;
      departmentId?: string;
      assignedToId?: string;
      search?: string;
      excludeInternalReplies?: boolean;
    },
  ): Promise<HelpdeskTicketDto[]>;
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
  priority: PortalTicketPriority;
  status: PortalTicketStatus;
  subject: string;
  description: string;
  tags: string[];
  slaFirstResponseDueAt: string | null;
  slaResolutionDueAt: string | null;
  firstResponseAt: string | null;
  resolvedAt: string | null;
  slaBreached: boolean;
  replies: HelpdeskTicketReplyDto[];
  createdAt: string;
  updatedAt: string;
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
  updatedAt: string;
}

export class MemoryHelpdeskStore extends BaseHelpdeskStore {
  private readonly departments = new Map<string, TicketDepartmentDto[]>();
  private readonly canned = new Map<string, CannedReplyDto[]>();
  private readonly piping = new Map<string, MemoryPipingRecord>();
  private readonly tickets: MemoryTicketRecord[] = [];
  private readonly kbCats = new Map<string, Array<Omit<KbCategoryDto, 'articleCount'>>>();
  private readonly kbArts = new Map<string, Array<Omit<KbArticleDto, 'categoryName'>>>();
  private readonly kbVotes = new Set<string>();
  private ticketSeq = 1;

  private ensureDepts(workspaceId: string): TicketDepartmentDto[] {
    let list = this.departments.get(workspaceId);
    if (!list) {
      const now = new Date().toISOString();
      list = DEFAULT_DEPARTMENTS.map(d => ({ id: randomUUID(), ...d, createdAt: now }));
      this.departments.set(workspaceId, list);
    }
    return list;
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
      tags: [...rec.tags],
      slaFirstResponseDueAt: rec.slaFirstResponseDueAt,
      slaResolutionDueAt: rec.slaResolutionDueAt,
      firstResponseAt: rec.firstResponseAt,
      resolvedAt: rec.resolvedAt,
      slaBreached,
      sla,
      replies: excludeInternalReplies ? rec.replies.filter(r => !r.isInternal) : [...rec.replies],
      createdAt: rec.createdAt,
      updatedAt: rec.updatedAt,
    };
  }

  async listDepartments(workspaceId: string): Promise<TicketDepartmentDto[]> {
    return [...this.ensureDepts(workspaceId)];
  }

  async createDepartment(workspaceId: string, data: Omit<TicketDepartmentDto, 'id' | 'createdAt'>): Promise<TicketDepartmentDto> {
    const list = this.ensureDepts(workspaceId);
    if (data.isDefault) list.forEach(d => (d.isDefault = false));
    const created: TicketDepartmentDto = { id: randomUUID(), ...data, createdAt: new Date().toISOString() };
    list.push(created);
    return created;
  }

  async updateDepartment(workspaceId: string, id: string, patch: Partial<Omit<TicketDepartmentDto, 'id' | 'createdAt'>>): Promise<TicketDepartmentDto | null> {
    const list = this.ensureDepts(workspaceId);
    const item = list.find(d => d.id === id);
    if (!item) return null;
    if (patch.isDefault) list.forEach(d => (d.isDefault = false));
    Object.assign(item, patch);
    return { ...item };
  }

  async deleteDepartment(workspaceId: string, id: string): Promise<boolean> {
    const list = this.ensureDepts(workspaceId);
    const idx = list.findIndex(d => d.id === id);
    if (idx < 0) return false;
    list.splice(idx, 1);
    return true;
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

  async listTickets(
    workspaceId: string,
    filter?: {
      customerId?: string;
      status?: string;
      priority?: string;
      departmentId?: string;
      assignedToId?: string;
      search?: string;
      excludeInternalReplies?: boolean;
    },
  ): Promise<HelpdeskTicketDto[]> {
    const q = filter?.search?.trim().toLowerCase();
    const matched = this.tickets
      .filter(t => t.workspaceId === workspaceId)
      .filter(t => (!filter?.customerId ? true : t.customerId === filter.customerId))
      .filter(t => (!filter?.status ? true : t.status === filter.status))
      .filter(t => (!filter?.priority ? true : t.priority === filter.priority))
      .filter(t => (!filter?.departmentId ? true : t.departmentId === filter.departmentId))
      .filter(t => (!filter?.assignedToId ? true : t.assignedToId === filter.assignedToId))
      .filter(t => (!q ? true : t.subject.toLowerCase().includes(q) || t.ticketNumber.toLowerCase().includes(q) || t.description.toLowerCase().includes(q)))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    return Promise.all(matched.map(t => this.hydrateTicket(t, Boolean(filter?.excludeInternalReplies))));
  }

  async getTicket(workspaceId: string, ticketId: string, opts?: { excludeInternalReplies?: boolean }): Promise<HelpdeskTicketDto | null> {
    const rec = this.tickets.find(t => t.workspaceId === workspaceId && t.id === ticketId);
    return rec ? this.hydrateTicket(rec, Boolean(opts?.excludeInternalReplies)) : null;
  }

  async createTicket(input: CreateHelpdeskTicketInput): Promise<HelpdeskTicketDto> {
    const depts = this.ensureDepts(input.workspaceId);
    const dept =
      (input.departmentId ? depts.find(d => d.id === input.departmentId) : undefined) ??
      (input.department ? depts.find(d => d.name.toLowerCase() === input.department!.toLowerCase()) : undefined) ??
      depts.find(d => d.isDefault) ??
      depts[0];

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const frMins = dept?.slaFirstResponseMinutes ?? 240;
    const resMins = dept?.slaResolutionMinutes ?? 2880;
    const priorityFactor = input.priority === 'urgent' ? 0.25 : input.priority === 'high' ? 0.5 : 1;

    const rec: MemoryTicketRecord = {
      id: randomUUID(),
      workspaceId: input.workspaceId,
      ticketNumber: `TKT-${String(this.ticketSeq++).padStart(5, '0')}`,
      customerId: input.customerId,
      contactId: input.contactId ?? null,
      projectId: input.projectId ?? null,
      departmentId: dept?.id ?? null,
      department: input.department || dept?.name || 'General Support',
      assignedToId: input.assignedToId ?? null,
      linkedTaskId: null,
      source: input.source ?? 'staff',
      emailMessageId: input.emailMessageId ?? null,
      priority: input.priority ?? 'medium',
      status: 'open',
      subject: input.subject,
      description: input.description,
      tags: input.tags ?? [],
      slaFirstResponseDueAt: new Date(nowMs + Math.round(frMins * priorityFactor) * 60_000).toISOString(),
      slaResolutionDueAt: new Date(nowMs + Math.round(resMins * priorityFactor) * 60_000).toISOString(),
      firstResponseAt: null,
      resolvedAt: null,
      slaBreached: false,
      replies: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.tickets.unshift(rec);
    return this.hydrateTicket(rec);
  }

  async updateTicket(workspaceId: string, ticketId: string, patch: UpdateHelpdeskTicketInput): Promise<HelpdeskTicketDto | null> {
    const rec = this.tickets.find(t => t.workspaceId === workspaceId && t.id === ticketId);
    if (!rec) return null;
    if (patch.departmentId !== undefined) {
      rec.departmentId = patch.departmentId;
      const dept = this.ensureDepts(workspaceId).find(d => d.id === patch.departmentId);
      if (dept) rec.department = dept.name;
    }
    if (patch.department !== undefined) rec.department = patch.department;
    if (patch.status !== undefined) {
      rec.status = patch.status;
      if (patch.status === 'closed' && !rec.resolvedAt) {
        rec.resolvedAt = new Date().toISOString();
      } else if (patch.status !== 'closed') {
        rec.resolvedAt = null;
      }
    }
    if (patch.priority !== undefined) rec.priority = patch.priority;
    if (patch.assignedToId !== undefined) rec.assignedToId = patch.assignedToId;
    if (patch.projectId !== undefined) rec.projectId = patch.projectId;
    if (patch.linkedTaskId !== undefined) rec.linkedTaskId = patch.linkedTaskId;
    if (patch.tags !== undefined) rec.tags = [...patch.tags];
    rec.updatedAt = new Date().toISOString();
    return this.hydrateTicket(rec);
  }

  async replyTicket(input: ReplyHelpdeskTicketInput): Promise<HelpdeskTicketReplyDto | null> {
    const rec = this.tickets.find(t => t.workspaceId === input.workspaceId && t.id === input.ticketId);
    if (!rec) return null;
    const now = new Date().toISOString();
    const reply: HelpdeskTicketReplyDto = {
      id: randomUUID(),
      ticketId: rec.id,
      authorType: input.authorType,
      authorName: input.authorName,
      body: input.body,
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
      rec.status = input.nextStatus ?? (input.authorType === 'staff' ? 'answered' : 'open');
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

function mapDeptRow(r: TicketDepartmentRow): TicketDepartmentDto {
  return {
    id: r.id,
    name: r.name,
    email: r.email,
    description: r.description,
    slaFirstResponseMinutes: r.slaFirstResponseMinutes,
    slaResolutionMinutes: r.slaResolutionMinutes,
    isDefault: r.isDefault,
    isActive: r.isActive,
    createdAt: r.createdAt.toISOString(),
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

export class DrizzleHelpdeskStore extends BaseHelpdeskStore {
  constructor(
    private readonly db: DbClient,
    env: Env,
    crmStore: CrmStore,
    pmStore: PmStore,
  ) {
    super(env, crmStore, pmStore);
  }

  private async ensureDepts(workspaceId: string): Promise<TicketDepartmentDto[]> {
    const rows = await this.db.select().from(ticketDepartments).where(eq(ticketDepartments.workspaceId, workspaceId)).orderBy(asc(ticketDepartments.name));
    if (rows.length > 0) return rows.map(mapDeptRow);
    const inserted = await this.db
      .insert(ticketDepartments)
      .values(DEFAULT_DEPARTMENTS.map(d => ({ workspaceId, ...d })))
      .returning();
    return inserted.map(mapDeptRow);
  }

  async listDepartments(workspaceId: string): Promise<TicketDepartmentDto[]> {
    return this.ensureDepts(workspaceId);
  }

  async createDepartment(workspaceId: string, data: Omit<TicketDepartmentDto, 'id' | 'createdAt'>): Promise<TicketDepartmentDto> {
    if (data.isDefault) {
      await this.db.update(ticketDepartments).set({ isDefault: false }).where(eq(ticketDepartments.workspaceId, workspaceId));
    }
    const [row] = await this.db
      .insert(ticketDepartments)
      .values({ workspaceId, ...data })
      .returning();
    return mapDeptRow(row!);
  }

  async updateDepartment(workspaceId: string, id: string, patch: Partial<Omit<TicketDepartmentDto, 'id' | 'createdAt'>>): Promise<TicketDepartmentDto | null> {
    if (patch.isDefault) {
      await this.db.update(ticketDepartments).set({ isDefault: false }).where(eq(ticketDepartments.workspaceId, workspaceId));
    }
    const [row] = await this.db
      .update(ticketDepartments)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(ticketDepartments.workspaceId, workspaceId), eq(ticketDepartments.id, id)))
      .returning();
    return row ? mapDeptRow(row) : null;
  }

  async deleteDepartment(workspaceId: string, id: string): Promise<boolean> {
    const deleted = await this.db
      .delete(ticketDepartments)
      .where(and(eq(ticketDepartments.workspaceId, workspaceId), eq(ticketDepartments.id, id)))
      .returning({ id: ticketDepartments.id });
    return deleted.length > 0;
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
    const [existing] = await this.db.select().from(emailPipingConfigs).where(eq(emailPipingConfigs.workspaceId, workspaceId)).limit(1);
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
      const [row] = await this.db.update(emailPipingConfigs).set(payload).where(eq(emailPipingConfigs.id, existing.id)).returning();
      return this.formatPipingDto(this.mapPipingRow(row!));
    }
    const [row] = await this.db
      .insert(emailPipingConfigs)
      .values({ workspaceId, ...payload })
      .returning();
    return this.formatPipingDto(this.mapPipingRow(row!));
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
        isInternal: r.isInternal,
        source: (r.source || 'portal') as TicketSource,
        createdAt: r.createdAt.toISOString(),
      }));
    const slaFirstResponseDueAt = t.slaFirstResponseDueAt ? t.slaFirstResponseDueAt.toISOString() : null;
    const slaResolutionDueAt = t.slaResolutionDueAt ? t.slaResolutionDueAt.toISOString() : null;
    const firstResponseAt = t.firstResponseAt ? t.firstResponseAt.toISOString() : null;
    const resolvedAt = t.resolvedAt ? t.resolvedAt.toISOString() : null;
    const sla = computeTicketSlaState({
      status: t.status,
      slaFirstResponseDueAt,
      slaResolutionDueAt,
      firstResponseAt,
      resolvedAt,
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
      tags: t.tagsJson ?? [],
      slaFirstResponseDueAt,
      slaResolutionDueAt,
      firstResponseAt,
      resolvedAt,
      slaBreached: t.slaBreached || sla.firstResponseStatus === 'breached' || sla.resolutionStatus === 'breached',
      sla,
      replies: mappedReplies,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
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

  async listTickets(
    workspaceId: string,
    filter?: {
      customerId?: string;
      status?: string;
      priority?: string;
      departmentId?: string;
      assignedToId?: string;
      search?: string;
      excludeInternalReplies?: boolean;
    },
  ): Promise<HelpdeskTicketDto[]> {
    const conds = [eq(portalTickets.workspaceId, workspaceId)];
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
    const q = filter?.search?.trim().toLowerCase();
    const filtered = q
      ? rows.filter(r => r.subject.toLowerCase().includes(q) || r.ticketNumber.toLowerCase().includes(q) || r.description.toLowerCase().includes(q))
      : rows;
    if (filtered.length === 0) return [];
    const customerIds = [...new Set(filtered.map(r => r.customerId))];
    const contactIds = [...new Set(filtered.map(r => r.contactId).filter((id): id is string => Boolean(id)))];
    const [replyRows, custRows, contactRows] = await Promise.all([
      this.db
        .select()
        .from(portalTicketReplies)
        .where(
          inArray(
            portalTicketReplies.ticketId,
            filtered.map(r => r.id),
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
    return Promise.all(
      filtered.map(r => {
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
  }

  async getTicket(workspaceId: string, ticketId: string, opts?: { excludeInternalReplies?: boolean }): Promise<HelpdeskTicketDto | null> {
    const [row] = await this.db
      .select()
      .from(portalTickets)
      .where(and(eq(portalTickets.workspaceId, workspaceId), eq(portalTickets.id, ticketId)))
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
      depts.find(d => d.isDefault) ??
      depts[0];
    const nowMs = Date.now();
    const frMins = dept?.slaFirstResponseMinutes ?? 240;
    const resMins = dept?.slaResolutionMinutes ?? 2880;
    const priorityFactor = input.priority === 'urgent' ? 0.25 : input.priority === 'high' ? 0.5 : 1;
    const countRows = await this.db.select({ id: portalTickets.id }).from(portalTickets).where(eq(portalTickets.workspaceId, input.workspaceId));
    const ticketNumber = `TKT-${String(countRows.length + 1).padStart(5, '0')}`;

    const [row] = await this.db
      .insert(portalTickets)
      .values({
        workspaceId: input.workspaceId,
        customerId: input.customerId,
        contactId: input.contactId ?? null,
        projectId: input.projectId ?? null,
        departmentId: dept?.id ?? null,
        assignedToId: input.assignedToId ?? null,
        ticketNumber,
        subject: input.subject,
        department: input.department || dept?.name || 'General Support',
        priority: input.priority ?? 'medium',
        status: 'open',
        source: input.source ?? 'staff',
        emailMessageId: input.emailMessageId ?? null,
        tagsJson: input.tags ?? [],
        slaFirstResponseDueAt: new Date(nowMs + Math.round(frMins * priorityFactor) * 60_000),
        slaResolutionDueAt: new Date(nowMs + Math.round(resMins * priorityFactor) * 60_000),
        description: input.description,
      })
      .returning();
    return this.hydrateTicketRow(row!, []);
  }

  async updateTicket(workspaceId: string, ticketId: string, patch: UpdateHelpdeskTicketInput): Promise<HelpdeskTicketDto | null> {
    const [existing] = await this.db
      .select()
      .from(portalTickets)
      .where(and(eq(portalTickets.workspaceId, workspaceId), eq(portalTickets.id, ticketId)))
      .limit(1);
    if (!existing) return null;

    let departmentName = patch.department;
    if (patch.departmentId && !departmentName) {
      const depts = await this.ensureDepts(workspaceId);
      departmentName = depts.find(d => d.id === patch.departmentId)?.name;
    }

    const updateSet: Record<string, unknown> = { updatedAt: new Date() };
    if (patch.departmentId !== undefined) updateSet.departmentId = patch.departmentId;
    if (departmentName !== undefined) updateSet.department = departmentName;
    if (patch.priority !== undefined) updateSet.priority = patch.priority;
    if (patch.assignedToId !== undefined) updateSet.assignedToId = patch.assignedToId;
    if (patch.projectId !== undefined) updateSet.projectId = patch.projectId;
    if (patch.linkedTaskId !== undefined) updateSet.linkedTaskId = patch.linkedTaskId;
    if (patch.tags !== undefined) updateSet.tagsJson = patch.tags;
    if (patch.status !== undefined) {
      updateSet.status = patch.status;
      if (patch.status === 'closed' && !existing.resolvedAt) updateSet.resolvedAt = new Date();
      else if (patch.status !== 'closed') updateSet.resolvedAt = null;
    }

    await this.db.update(portalTickets).set(updateSet).where(eq(portalTickets.id, existing.id));
    return this.getTicket(workspaceId, existing.id);
  }

  async replyTicket(input: ReplyHelpdeskTicketInput): Promise<HelpdeskTicketReplyDto | null> {
    const [ticket] = await this.db
      .select()
      .from(portalTickets)
      .where(and(eq(portalTickets.workspaceId, input.workspaceId), eq(portalTickets.id, input.ticketId)))
      .limit(1);
    if (!ticket) return null;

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
        body: input.body,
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

import {
  normalizePortalPermissions,
  normalizeProjectPortalVisibility,
  type ContractDto,
  type CreditNoteDto,
  type EstimateDto,
  type InvoiceDto,
  type PaymentDto,
  type PortalDashboardPayload,
  type PortalPermissionKey,
  type PortalProjectDetailDto,
  type PortalSessionPayload,
  type PortalTicketDto,
  type PortalTicketPriority,
  type PortalTicketReplyDto,
  type ProjectDiscussionDto,
  type ProposalDto,
} from '@crm-studio/shared';
import { generateOpaqueToken, hashPassword, sha256Hex, verifyPassword } from '../lib/crypto.js';
import type { BillingStore } from './billing-store.js';
import type { CrmStore } from './crm-store.js';
import { EngagementError, type EngagementStore } from './engagement-store.js';
import type { HelpdeskStore } from './helpdesk-store.js';
import type { NotificationService } from './notification-service.js';
import type { PaymentService } from './payment-service.js';
import type { PmStore } from './pm-store.js';

export const PORTAL_SESSION_COOKIE_NAME = 'crm_studio_portal_session';
const PORTAL_SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 14; // 14 days
const PORTAL_MAGIC_LINK_TTL_MS = 1000 * 60 * 30; // 30 minutes

export class PortalService {
  constructor(
    private readonly engagementStore: EngagementStore,
    private readonly crmStore: CrmStore,
    private readonly pmStore: PmStore,
    private readonly billingStore: BillingStore,
    private readonly paymentService: PaymentService,
    private readonly helpdeskStore?: HelpdeskStore,
    private readonly notificationService?: NotificationService,
  ) {}

  private async buildSessionPayload(workspaceId: string, contactId: string): Promise<PortalSessionPayload | null> {
    const record = await this.crmStore.getContactAuthRecord(workspaceId, contactId);
    if (!record || !record.contact.portalEnabled) return null;

    const [detail, boot, branding] = await Promise.all([
      this.crmStore.getCustomer360(workspaceId, record.contact.customerId),
      this.pmStore.getBootstrap(workspaceId, ''),
      this.billingStore.getBillingBranding(workspaceId).catch(() => null),
    ]);
    if (!detail) return null;

    const c = record.contact;
    return {
      contact: {
        id: c.id,
        customerId: c.customerId,
        firstName: c.firstName,
        lastName: c.lastName,
        fullName: `${c.firstName} ${c.lastName}`.trim() || c.email,
        email: c.email,
        title: c.title,
        isPrimary: c.isPrimary,
        permissions: normalizePortalPermissions(c.portalPermissions),
      },
      customer: {
        id: detail.customer.id,
        companyName: detail.customer.companyName,
        email: detail.customer.email,
        currency: detail.customer.currency,
      },
      workspace: {
        id: boot.workspace.id,
        name: boot.workspace.name,
        brandColor: boot.workspace.brandColor,
        logoUrl: branding?.logoUrl ?? null,
        defaultCurrency: boot.workspace.defaultCurrency,
      },
    };
  }

  async configureContactPortalAccess(
    workspaceId: string,
    contactId: string,
    input: { portalEnabled: boolean; password?: string; passwordHash?: string; permissions?: Record<string, boolean> },
  ) {
    const passwordHash = input.passwordHash ?? (input.password ? await hashPassword(input.password) : undefined);
    const permissions = input.permissions ? normalizePortalPermissions(input.permissions) : undefined;
    const updated = await this.crmStore.updateContactPortalAccess(workspaceId, contactId, {
      portalEnabled: input.portalEnabled,
      ...(passwordHash ? { portalPasswordHash: passwordHash } : {}),
      ...(permissions ? { portalPermissions: permissions } : {}),
    });
    if (!updated) throw new EngagementError(404, 'CONTACT_NOT_FOUND', 'Contact not found');
    return updated;
  }

  async issueSessionForContact(
    workspaceId: string,
    contactId: string,
    customerId: string,
    meta?: { ipAddress?: string; userAgent?: string },
  ): Promise<{ token: string; session: PortalSessionPayload }> {
    const token = generateOpaqueToken(32);
    await this.engagementStore.createPortalSession({
      workspaceId,
      contactId,
      customerId,
      tokenHash: sha256Hex(token),
      expiresAt: new Date(Date.now() + PORTAL_SESSION_TTL_MS),
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
    });
    const session = await this.buildSessionPayload(workspaceId, contactId);
    if (!session) throw new EngagementError(403, 'PORTAL_DISABLED', 'Portal access is disabled for this contact');
    return { token, session };
  }

  async findContactByEmailForPortal(email: string) {
    return this.crmStore.findContactByEmailForPortal(email);
  }

  async loginWithPassword(
    email: string,
    password: string,
    meta?: { ipAddress?: string; userAgent?: string },
  ): Promise<{ token: string; session: PortalSessionPayload }> {
    const record = await this.crmStore.findContactByEmailForPortal(email);
    if (!record || !record.contact.portalEnabled || !record.portalPasswordHash) {
      throw new EngagementError(401, 'INVALID_CREDENTIALS', 'Invalid portal email or password');
    }
    if (!(await verifyPassword(password, record.portalPasswordHash))) {
      throw new EngagementError(401, 'INVALID_CREDENTIALS', 'Invalid portal email or password');
    }

    const token = generateOpaqueToken(32);
    await this.engagementStore.createPortalSession({
      workspaceId: record.workspaceId,
      contactId: record.contact.id,
      customerId: record.contact.customerId,
      tokenHash: sha256Hex(token),
      expiresAt: new Date(Date.now() + PORTAL_SESSION_TTL_MS),
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
    });

    const session = await this.buildSessionPayload(record.workspaceId, record.contact.id);
    if (!session) throw new EngagementError(403, 'PORTAL_DISABLED', 'Portal access is disabled for this contact');
    return { token, session };
  }

  async requestMagicLink(email: string, appUrl: string): Promise<{ sent: true; magicToken?: string; magicUrl?: string }> {
    const record = await this.crmStore.findContactByEmailForPortal(email);
    if (!record || !record.contact.portalEnabled) {
      // Do not leak whether contact exists
      return { sent: true };
    }
    const rawToken = generateOpaqueToken(32);
    await this.engagementStore.createPortalMagicLink({
      workspaceId: record.workspaceId,
      contactId: record.contact.id,
      tokenHash: sha256Hex(rawToken),
      expiresAt: new Date(Date.now() + PORTAL_MAGIC_LINK_TTL_MS),
    });
    const magicUrl = `${appUrl.replace(/\/$/, '')}/portal?magic_token=${encodeURIComponent(rawToken)}`;
    if (this.notificationService) {
      const boot = await this.pmStore.getBootstrap(record.workspaceId, '').catch(() => null);
      await this.notificationService
        .dispatch({
          workspaceId: record.workspaceId,
          eventType: 'portal.magic_link',
          channels: ['email'],
          customerId: record.contact.customerId,
          contactId: record.contact.id,
          recipientEmail: record.contact.email,
          publicUrl: magicUrl,
          attachPdf: false,
          variables: {
            workspace_name: boot?.workspace.name || 'CRM Studio',
            contact_name: `${record.contact.firstName} ${record.contact.lastName}`.trim() || record.contact.email,
            public_url: magicUrl,
          },
        })
        .catch(() => null);
    }
    return { sent: true, magicToken: rawToken, magicUrl };
  }

  async generateMagicLinkForContact(
    workspaceId: string,
    contactId: string,
    appUrl: string,
  ): Promise<{ magicToken: string; magicUrl: string; expiresAt: string }> {
    const record = await this.crmStore.getContactAuthRecord(workspaceId, contactId);
    if (!record) throw new EngagementError(404, 'CONTACT_NOT_FOUND', 'Contact not found');
    if (!record.contact.portalEnabled) {
      throw new EngagementError(400, 'PORTAL_DISABLED', 'Enable portal access on this contact before generating a magic link');
    }
    const rawToken = generateOpaqueToken(32);
    const expiresAt = new Date(Date.now() + PORTAL_MAGIC_LINK_TTL_MS);
    await this.engagementStore.createPortalMagicLink({
      workspaceId,
      contactId,
      tokenHash: sha256Hex(rawToken),
      expiresAt,
    });
    const magicUrl = `${appUrl.replace(/\/$/, '')}/portal?magic_token=${encodeURIComponent(rawToken)}`;
    if (this.notificationService && record.contact.email) {
      const boot = await this.pmStore.getBootstrap(workspaceId, '').catch(() => null);
      await this.notificationService
        .dispatch({
          workspaceId,
          eventType: 'portal.magic_link',
          channels: ['email'],
          customerId: record.contact.customerId,
          contactId: record.contact.id,
          recipientEmail: record.contact.email,
          publicUrl: magicUrl,
          attachPdf: false,
          variables: {
            workspace_name: boot?.workspace.name || 'CRM Studio',
            contact_name: `${record.contact.firstName} ${record.contact.lastName}`.trim() || record.contact.email,
            public_url: magicUrl,
          },
        })
        .catch(() => null);
    }
    return {
      magicToken: rawToken,
      magicUrl,
      expiresAt: expiresAt.toISOString(),
    };
  }

  async verifyMagicLink(rawToken: string, meta?: { ipAddress?: string; userAgent?: string }): Promise<{ token: string; session: PortalSessionPayload }> {
    const consumed = await this.engagementStore.consumePortalMagicLink(sha256Hex(rawToken));
    if (!consumed) {
      throw new EngagementError(401, 'MAGIC_LINK_INVALID', 'Magic link is invalid or has expired');
    }
    const record = await this.crmStore.getContactAuthRecord(consumed.workspaceId, consumed.contactId);
    if (!record || !record.contact.portalEnabled) {
      throw new EngagementError(403, 'PORTAL_DISABLED', 'Portal access is disabled for this contact');
    }

    const sessionToken = generateOpaqueToken(32);
    await this.engagementStore.createPortalSession({
      workspaceId: record.workspaceId,
      contactId: record.contact.id,
      customerId: record.contact.customerId,
      tokenHash: sha256Hex(sessionToken),
      expiresAt: new Date(Date.now() + PORTAL_SESSION_TTL_MS),
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
    });
    const session = await this.buildSessionPayload(record.workspaceId, record.contact.id);
    if (!session) throw new EngagementError(403, 'PORTAL_DISABLED', 'Portal access is disabled');
    return { token: sessionToken, session };
  }

  async resolveSession(rawToken: string): Promise<PortalSessionPayload | null> {
    const stored = await this.engagementStore.findPortalSessionByTokenHash(sha256Hex(rawToken));
    if (!stored) return null;
    return this.buildSessionPayload(stored.workspaceId, stored.contactId);
  }

  async logout(rawToken: string): Promise<void> {
    await this.engagementStore.deletePortalSessionByTokenHash(sha256Hex(rawToken));
  }

  assertPermission(session: PortalSessionPayload, permission: PortalPermissionKey): void {
    if (!session.contact.permissions[permission]) {
      throw new EngagementError(403, 'PORTAL_PERMISSION_DENIED', `Your portal account does not have access to ${permission.replace('_', ' ')}`);
    }
  }

  // ---- Scoped Portal Data Accessors (strictly bound to session.customer.id) ----

  async getDashboard(session: PortalSessionPayload): Promise<PortalDashboardPayload> {
    const wsId = session.workspace.id;
    const custId = session.customer.id;
    const perms = session.contact.permissions;

    const [boot, proposals, estimates, invoices, creditNotes, contracts, tickets] = await Promise.all([
      perms.projects ? this.pmStore.getBootstrap(wsId, '') : Promise.resolve(null),
      perms.proposals ? this.engagementStore.listProposals(wsId, { customerId: custId }) : Promise.resolve([]),
      perms.estimates ? this.billingStore.listEstimates(wsId, { customerId: custId }) : Promise.resolve([]),
      perms.invoices ? this.billingStore.listInvoices(wsId, { customerId: custId }) : Promise.resolve([]),
      perms.credit_notes ? this.billingStore.listCreditNotes(wsId, { customerId: custId }) : Promise.resolve([]),
      perms.contracts ? this.engagementStore.listContracts(wsId, { customerId: custId }) : Promise.resolve([]),
      perms.tickets
        ? this.helpdeskStore
          ? this.helpdeskStore.listTickets(wsId, { customerId: custId, excludeInternalReplies: true })
          : this.engagementStore.listPortalTickets(wsId, { customerId: custId })
        : Promise.resolve([]),
    ]);

    const visibleProjects = (boot?.projects ?? []).filter(
      p => p.customerId === custId && !p.isArchived && normalizeProjectPortalVisibility(p.portalVisibility).visibleInPortal,
    );
    const clientProposals = proposals.filter(p => p.status !== 'draft');
    const clientEstimates = estimates.filter(e => e.status !== 'draft');
    const clientInvoices = invoices.filter(i => i.status !== 'draft');
    const clientContracts = contracts.filter(c => c.status !== 'draft');

    const unpaidInvoices = clientInvoices.filter(i => i.balanceDueMinor > 0 && i.status !== 'void');
    const outstandingBalanceMinor = unpaidInvoices.reduce((s, i) => s + i.balanceDueMinor, 0);
    const totalPaidMinor = clientInvoices.reduce((s, i) => s + i.amountPaidMinor, 0);
    const availableCreditMinor = creditNotes.filter(cn => cn.status !== 'draft' && cn.status !== 'void').reduce((s, cn) => s + cn.remainingMinor, 0);

    return {
      summary: {
        activeProjects: visibleProjects.length,
        openProposals: clientProposals.filter(p => ['sent', 'viewed'].includes(p.status)).length,
        openEstimates: clientEstimates.filter(e => ['sent', 'viewed'].includes(e.status)).length,
        unpaidInvoicesCount: unpaidInvoices.length,
        outstandingBalanceMinor,
        totalPaidMinor,
        availableCreditMinor,
        activeContracts: clientContracts.filter(c => ['signed', 'active', 'expiring_soon'].includes(c.status)).length,
        pendingSignatureContracts: clientContracts.filter(c => ['sent', 'viewed'].includes(c.status)).length,
        openTickets: tickets.filter(t => t.status !== 'closed').length,
        currency: session.customer.currency || session.workspace.defaultCurrency || 'NGN',
      },
      recentInvoices: clientInvoices.slice(0, 5).map(i => ({
        id: i.id,
        invoiceNumber: i.invoiceNumber,
        publicToken: i.publicToken,
        status: i.status,
        dueDate: i.dueDate,
        currency: i.currency,
        totalMinor: i.totalMinor,
        balanceDueMinor: i.balanceDueMinor,
      })),
      recentProposals: clientProposals.slice(0, 5).map(p => ({
        id: p.id,
        proposalNumber: p.proposalNumber,
        publicToken: p.publicToken,
        title: p.title,
        status: p.status,
        totalMinor: p.totalMinor,
        currency: p.currency,
        expiryDate: p.expiryDate,
      })),
      recentContracts: clientContracts.slice(0, 5).map(c => ({
        id: c.id,
        contractNumber: c.contractNumber,
        publicToken: c.publicToken,
        title: c.title,
        status: c.status,
        startDate: c.startDate,
        endDate: c.endDate,
      })),
    };
  }

  async listProjects(session: PortalSessionPayload): Promise<PortalProjectDetailDto[]> {
    this.assertPermission(session, 'projects');
    const boot = await this.pmStore.getBootstrap(session.workspace.id, '');
    const companyProjects = boot.projects.filter(
      p => p.customerId === session.customer.id && !p.isArchived && normalizeProjectPortalVisibility(p.portalVisibility).visibleInPortal,
    );

    const results: PortalProjectDetailDto[] = [];
    for (const p of companyProjects) {
      const visibility = normalizeProjectPortalVisibility(p.portalVisibility);
      const projectTasks = boot.tasks.filter(t => t.projectId === p.id && !t.isArchived);
      const projectFiles = boot.files.filter(f => f.projectId === p.id);
      const discussions = visibility.showDiscussions ? await this.engagementStore.listProjectDiscussions(session.workspace.id, p.id, true) : [];
      results.push({
        id: p.id,
        key: p.key,
        name: p.name,
        description: p.description,
        color: p.color,
        status: p.status,
        startDate: p.startDate,
        dueDate: p.dueDate,
        visibility,
        taskProgress: {
          total: projectTasks.length,
          done: projectTasks.filter(t => t.status === 'done').length,
        },
        tasks: visibility.showTasks
          ? projectTasks.map(t => ({ id: t.id, key: t.key, title: t.title, status: t.status, priority: t.priority, dueDate: t.dueDate }))
          : [],
        milestones: visibility.showMilestones ? p.milestones.map(m => ({ id: m.id, name: m.name, dueDate: m.dueDate, completedAt: m.completedAt })) : [],
        files: visibility.showFiles
          ? projectFiles.map(f => ({ id: f.id, name: f.name, mimeType: f.mimeType, sizeBytes: f.sizeBytes, createdAt: f.createdAt }))
          : [],
        discussions,
      });
    }
    return results;
  }

  async getProjectDetail(session: PortalSessionPayload, projectId: string): Promise<PortalProjectDetailDto | null> {
    const all = await this.listProjects(session);
    return all.find(p => p.id === projectId) ?? null;
  }

  async postProjectDiscussion(session: PortalSessionPayload, projectId: string, body: string): Promise<ProjectDiscussionDto> {
    const project = await this.getProjectDetail(session, projectId);
    if (!project) throw new EngagementError(404, 'PROJECT_NOT_FOUND', 'Project not found');
    if (!project.visibility.showDiscussions || !project.visibility.allowClientComments) {
      throw new EngagementError(403, 'DISCUSSIONS_DISABLED', 'Client discussions are disabled for this project');
    }
    return this.engagementStore.createProjectDiscussion({
      workspaceId: session.workspace.id,
      projectId,
      authorType: 'client',
      authorContactId: session.contact.id,
      authorName: session.contact.fullName,
      body,
      visibleToClient: true,
    });
  }

  async listProposals(session: PortalSessionPayload): Promise<ProposalDto[]> {
    this.assertPermission(session, 'proposals');
    const all = await this.engagementStore.listProposals(session.workspace.id, { customerId: session.customer.id });
    return all.filter(p => p.status !== 'draft');
  }

  async listEstimates(session: PortalSessionPayload): Promise<EstimateDto[]> {
    this.assertPermission(session, 'estimates');
    const all = await this.billingStore.listEstimates(session.workspace.id, { customerId: session.customer.id });
    return all.filter(e => e.status !== 'draft');
  }

  async listInvoicesAndPayments(session: PortalSessionPayload): Promise<{ invoices: InvoiceDto[]; payments: PaymentDto[] }> {
    this.assertPermission(session, 'invoices');
    const [invoices, payments] = await Promise.all([
      this.billingStore.listInvoices(session.workspace.id, { customerId: session.customer.id }),
      this.paymentService.listPayments(session.workspace.id, { customerId: session.customer.id }),
    ]);
    return {
      invoices: invoices.filter(i => i.status !== 'draft'),
      payments,
    };
  }

  async listCreditNotes(session: PortalSessionPayload): Promise<CreditNoteDto[]> {
    this.assertPermission(session, 'credit_notes');
    const all = await this.billingStore.listCreditNotes(session.workspace.id, { customerId: session.customer.id });
    return all.filter(cn => cn.status !== 'draft');
  }

  async listContracts(session: PortalSessionPayload): Promise<ContractDto[]> {
    this.assertPermission(session, 'contracts');
    const all = await this.engagementStore.listContracts(session.workspace.id, { customerId: session.customer.id });
    return all.filter(c => c.status !== 'draft');
  }

  async listTickets(session: PortalSessionPayload): Promise<PortalTicketDto[]> {
    this.assertPermission(session, 'tickets');
    if (this.helpdeskStore) {
      return this.helpdeskStore.listTickets(session.workspace.id, { customerId: session.customer.id, excludeInternalReplies: true });
    }
    return this.engagementStore.listPortalTickets(session.workspace.id, { customerId: session.customer.id });
  }

  async createTicket(
    session: PortalSessionPayload,
    input: { subject: string; department: string; priority: PortalTicketPriority; projectId?: string | null; description: string },
  ): Promise<PortalTicketDto> {
    this.assertPermission(session, 'tickets');
    if (this.helpdeskStore) {
      const created = await this.helpdeskStore.createTicket({
        workspaceId: session.workspace.id,
        customerId: session.customer.id,
        contactId: session.contact.id,
        projectId: input.projectId ?? null,
        subject: input.subject,
        department: input.department,
        priority: input.priority,
        description: input.description,
        source: 'portal',
      });
      if (this.notificationService) {
        void this.notificationService.notifyTicket(session.workspace.id, 'ticket.created', {
          ticketId: created.id,
          ticketNumber: created.ticketNumber,
          ticketSubject: created.subject,
          customerId: created.customerId,
          contactId: created.contactId,
        });
      }
      return created;
    }
    return this.engagementStore.createPortalTicket({
      workspaceId: session.workspace.id,
      customerId: session.customer.id,
      contactId: session.contact.id,
      projectId: input.projectId ?? null,
      subject: input.subject,
      department: input.department,
      priority: input.priority,
      description: input.description,
    });
  }

  async replyTicket(session: PortalSessionPayload, ticketId: string, body: string): Promise<PortalTicketReplyDto> {
    this.assertPermission(session, 'tickets');
    if (this.helpdeskStore) {
      const ticket = await this.helpdeskStore.getTicket(session.workspace.id, ticketId, { excludeInternalReplies: true });
      if (!ticket || ticket.customerId !== session.customer.id) {
        throw new EngagementError(404, 'TICKET_NOT_FOUND', 'Ticket not found');
      }
      const reply = await this.helpdeskStore.replyTicket({
        workspaceId: session.workspace.id,
        ticketId,
        authorType: 'client',
        authorContactId: session.contact.id,
        authorName: session.contact.fullName,
        body,
        isInternal: false,
        source: 'portal',
      });
      if (!reply) throw new EngagementError(404, 'TICKET_NOT_FOUND', 'Ticket not found');
      return reply;
    }
    const ticket = await this.engagementStore.getPortalTicket(session.workspace.id, ticketId);
    if (!ticket || ticket.customerId !== session.customer.id) {
      throw new EngagementError(404, 'TICKET_NOT_FOUND', 'Ticket not found');
    }
    const reply = await this.engagementStore.replyPortalTicket({
      workspaceId: session.workspace.id,
      ticketId,
      authorType: 'client',
      authorContactId: session.contact.id,
      authorName: session.contact.fullName,
      body,
    });
    if (!reply) throw new EngagementError(404, 'TICKET_NOT_FOUND', 'Ticket not found');
    return reply;
  }
}

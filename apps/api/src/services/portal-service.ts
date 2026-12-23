import {
  type PortalChange,
  type ConfirmPortalChange,
  type PortalChangePreview,
  contactPortalPreferences,
  assignedPortalPermissions,
  portalAccessPreview,
  normalizePortalPermissions,
  normalizeProjectPortalVisibility,
  type ClientPortalPreferencesDto,
  type ContractDto,
  type CreditNoteDto,
  type EstimateDto,
  type PmProjectDto,
  type PortalDashboardPayload,
  type PortalInvoicesDto,
  type PortalImpersonationInfo,
  type PortalPermissionKey,
  type PortalProfileDto,
  type PortalProjectDetailDto,
  type PortalPublicDepartmentDto,
  type PortalSessionPayload,
  type PortalTicketDto,
  type PortalTicketPriority,
  type PortalTicketReplyDto,
  type ProjectDiscussionDto,
  type ProposalDto,
} from '@crm-studio/shared';
import { generateOpaqueToken, hashPassword, sha256Hex, verifyPassword } from '../lib/crypto.js';
import { portalTerms } from './subscription-changes.js';
import type { BillingStore } from './billing-store.js';
import type { CrmStore } from './crm-store.js';
import { EngagementError, type EngagementStore } from './engagement-store.js';
import type { FileStore } from './file-store.js';
import type { HelpdeskStore } from './helpdesk-store.js';
import type { NotificationService } from './notification-service.js';
import type { PaymentService } from './payment-service.js';
import { reviewIdentity } from './project-reviews.js';
import { customerBalances } from './statement-service.js';
import type { PmStore } from './pm-store.js';

export const PORTAL_SESSION_COOKIE_NAME = 'crm_studio_portal_session';
const PORTAL_SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 14; // 14 days
const PORTAL_MAGIC_LINK_TTL_MS = 1000 * 60 * 30; // 30 minutes

// A portal URL identifies a document, but is never a public bearer credential.
function portalDocument<T extends { id: string; publicToken: string }>(doc: T): T {
  return { ...doc, publicToken: 'portal-' + doc.id };
}

export function portalCreditNote(note: CreditNoteDto, allowInvoices: boolean): CreditNoteDto {
  return {
    ...portalDocument(note),
    postingAccountId: undefined,
    liveTax: undefined,
    sourceInvoiceId: allowInvoices ? note.sourceInvoiceId : null,
    allocations: allowInvoices ? note.allocations.map(a => ({ ...a, notes: '' })) : [],
    refunds: note.refunds.map(r => ({ ...r, bankAccountId: undefined, notes: '' })),
  };
}

export class PortalService {
  constructor(
    private readonly engagementStore: EngagementStore,
    private readonly crmStore: CrmStore,
    private readonly pmStore: PmStore,
    private readonly billingStore: BillingStore,
    private readonly paymentService: PaymentService,
    private readonly helpdeskStore?: HelpdeskStore,
    private readonly notificationService?: NotificationService,
    private readonly fileStore?: FileStore,
    private readonly revokeInsurance?: (ws: string, contactId: string) => Promise<void>,
    private readonly onAutomationEvent?: (ws: string, trigger: string, payload: Record<string, unknown>) => Promise<void>,
  ) {}

  private async buildSessionPayload(
    workspaceId: string,
    contactId: string,
    impersonation?: PortalImpersonationInfo | null,
  ): Promise<PortalSessionPayload | null> {
    const record = await this.crmStore.getContactAuthRecord(workspaceId, contactId);
    if (!record || !record.contact.portalEnabled) return null;

    const [detail, boot, branding] = await Promise.all([
      this.crmStore.getCustomer360(workspaceId, record.contact.customerId),
      this.pmStore.getBootstrap(workspaceId, ''),
      this.billingStore.getBillingBranding(workspaceId).catch(() => null),
    ]);
    if (!detail) return null;

    const c = record.contact;
    const preferences = contactPortalPreferences(detail.customer.customFields, c.id);
    return {
      contact: {
        id: c.id,
        customerId: c.customerId,
        firstName: c.firstName,
        lastName: c.lastName,
        fullName: `${c.firstName} ${c.lastName}`.trim() || c.email,
        email: c.email,
        title: c.title,
        phone: c.phone,
        whatsappPhone: c.whatsappPhone,
        isPrimary: c.isPrimary,
        emailOptIn: c.emailOptIn,
        whatsappOptIn: c.whatsappOptIn,
        hasPassword: Boolean(record.portalPasswordHash),
        permissions: normalizePortalPermissions(c.portalPermissions),
        preferences,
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
      impersonation: impersonation ?? null,
    };
  }

  async getProfile(session: PortalSessionPayload): Promise<PortalProfileDto> {
    const [record, detail] = await Promise.all([
      this.crmStore.getContactAuthRecord(session.workspace.id, session.contact.id),
      this.crmStore.getCustomer360(session.workspace.id, session.customer.id),
    ]);
    if (!record?.contact.portalEnabled || record.contact.customerId !== session.customer.id || !detail) {
      throw new EngagementError(404, 'PROFILE_NOT_FOUND', 'Client profile not found');
    }
    const c = record.contact;
    const cust = detail.customer;
    const billing = c.isPrimary || session.contact.permissions.invoices || session.contact.permissions.credit_notes;
    return {
      contact: {
        id: c.id,
        customerId: c.customerId,
        firstName: c.firstName,
        lastName: c.lastName,
        fullName: `${c.firstName} ${c.lastName}`.trim() || c.email,
        email: c.email,
        title: c.title,
        phone: c.phone,
        whatsappPhone: c.whatsappPhone,
        isPrimary: c.isPrimary,
        emailOptIn: c.emailOptIn,
        whatsappOptIn: c.whatsappOptIn,
        hasPassword: Boolean(record.portalPasswordHash),
        permissions: normalizePortalPermissions(c.portalPermissions),
      },
      customer: {
        id: cust.id,
        type: cust.type,
        companyName: cust.companyName,
        email: cust.email,
        phone: cust.phone,
        whatsappPhone: cust.whatsappPhone,
        website: cust.website,
        taxId: billing ? cust.taxId : '',
        currency: cust.currency,
        billingAddress: billing ? (cust.billingAddress ?? {}) : {},
        shippingAddress: billing ? (cust.shippingAddress ?? {}) : {},
      },
      preferences: contactPortalPreferences(cust.customFields, c.id),
    };
  }

  async updateProfile(
    session: PortalSessionPayload,
    input: {
      firstName?: string;
      lastName?: string;
      title?: string;
      phone?: string;
      whatsappPhone?: string;
      emailOptIn?: boolean;
      whatsappOptIn?: boolean;
      company?: {
        companyName?: string;
        email?: string;
        phone?: string;
        whatsappPhone?: string;
        website?: string;
        taxId?: string;
        billingAddress?: Record<string, string | undefined>;
        shippingAddress?: Record<string, string | undefined>;
      };
      preferences?: Partial<ClientPortalPreferencesDto>;
    },
  ): Promise<{ profile: PortalProfileDto; session: PortalSessionPayload }> {
    const wsId = session.workspace.id;
    if (input.company && !session.contact.isPrimary)
      throw new EngagementError(403, 'PORTAL_PERMISSION_DENIED', 'Only the primary contact can edit company details.');
    const contactPatch: Record<string, unknown> = {};
    if (input.firstName !== undefined) contactPatch.firstName = input.firstName;
    if (input.lastName !== undefined) contactPatch.lastName = input.lastName;
    if (input.title !== undefined) contactPatch.title = input.title;
    if (input.phone !== undefined) contactPatch.phone = input.phone;
    if (input.whatsappPhone !== undefined) contactPatch.whatsappPhone = input.whatsappPhone;
    if (input.emailOptIn !== undefined) contactPatch.emailOptIn = input.emailOptIn;
    if (input.whatsappOptIn !== undefined) contactPatch.whatsappOptIn = input.whatsappOptIn;

    if (Object.keys(contactPatch).length > 0) {
      await this.crmStore.updateContact(wsId, session.contact.id, contactPatch);
    }

    const detail = await this.crmStore.getCustomer360(wsId, session.customer.id);
    if (!detail) throw new EngagementError(404, 'CUSTOMER_NOT_FOUND', 'Customer account not found');

    const custPatch: Record<string, unknown> = {};
    if (input.company && session.contact.isPrimary) {
      if (input.company.companyName !== undefined) custPatch.companyName = input.company.companyName;
      if (input.company.email !== undefined) custPatch.email = input.company.email;
      if (input.company.phone !== undefined) custPatch.phone = input.company.phone;
      if (input.company.whatsappPhone !== undefined) custPatch.whatsappPhone = input.company.whatsappPhone;
      if (input.company.website !== undefined) custPatch.website = input.company.website;
      if (input.company.taxId !== undefined) custPatch.taxId = input.company.taxId;
      if (input.company.billingAddress) {
        custPatch.billingAddress = {
          ...(detail.customer.billingAddress ?? {}),
          ...Object.fromEntries(Object.entries(input.company.billingAddress).filter(([, v]) => v !== undefined)),
        };
      }
      if (input.company.shippingAddress) {
        custPatch.shippingAddress = {
          ...(detail.customer.shippingAddress ?? {}),
          ...Object.fromEntries(Object.entries(input.company.shippingAddress).filter(([, v]) => v !== undefined)),
        };
      }
    }

    if (input.preferences) {
      await this.crmStore.savePortalPreferences(wsId, session.customer.id, session.contact.id, input.preferences);
    }

    if (Object.keys(custPatch).length > 0) {
      await this.crmStore.updateCustomer(wsId, session.customer.id, custPatch);
    }

    const nextSession = await this.buildSessionPayload(wsId, session.contact.id, session.impersonation);
    if (!nextSession) throw new EngagementError(403, 'PORTAL_DISABLED', 'Portal access is disabled');
    const profile = await this.getProfile(nextSession);
    return { profile, session: nextSession };
  }

  async changePassword(session: PortalSessionPayload, input: { currentPassword?: string; newPassword: string }): Promise<void> {
    if (session.impersonation) {
      throw new EngagementError(403, 'IMPERSONATION_ACTION_BLOCKED', 'Password changes are blocked while impersonating a customer account.');
    }
    const record = await this.crmStore.getContactAuthRecord(session.workspace.id, session.contact.id);
    if (!record) throw new EngagementError(404, 'CONTACT_NOT_FOUND', 'Contact not found');
    if (record.portalPasswordHash) {
      if (!input.currentPassword || !(await verifyPassword(input.currentPassword, record.portalPasswordHash))) {
        throw new EngagementError(401, 'INVALID_PASSWORD', 'Current portal password is incorrect');
      }
    }
    const newHash = await hashPassword(input.newPassword);
    const updated = await this.crmStore.updateContactPortalAccess(session.workspace.id, session.contact.id, {
      portalPasswordHash: newHash,
    });
    if (!updated) throw new EngagementError(403, 'PORTAL_DISABLED', 'Portal access is disabled');
  }

  async configureContactPortalAccess(
    workspaceId: string,
    contactId: string,
    input: { portalEnabled: boolean; revoke?: boolean; password?: string; passwordHash?: string; permissions?: Record<string, boolean> },
  ) {
    const record = await this.crmStore.getContactAuthRecord(workspaceId, contactId);
    if (!record) throw new EngagementError(404, 'CONTACT_NOT_FOUND', 'Contact not found');
    const { contact } = record;
    const passwordHash = input.passwordHash ?? (input.password ? await hashPassword(input.password) : undefined);
    const permissions = input.revoke
      ? assignedPortalPermissions()
      : input.permissions
        ? contact.isPrimary && input.permissions.documents === undefined && input.permissions.approvals === undefined
          ? normalizePortalPermissions(input.permissions)
          : assignedPortalPermissions(input.permissions)
        : portalAccessPreview(contact).suggested;
    if (input.portalEnabled && contact.portalPermissions?.revoked) await this.revokeInsurance?.(workspaceId, contactId);
    // Also purge old credentials before enabling a contact disabled by an older server.
    if (!contact.portalEnabled && input.portalEnabled) await this.engagementStore.revokePortalAccess(workspaceId, contactId);
    const updated = await this.crmStore.updateContactPortalAccess(workspaceId, contactId, {
      portalEnabled: input.portalEnabled,
      portalPasswordHash: input.revoke ? null : passwordHash,
      portalPermissions: {
        ...permissions,
        ...(!input.portalEnabled ? (input.revoke ? { revoked: true } : { suspended: true }) : {}),
      },
    });
    if (!updated) throw new EngagementError(404, 'CONTACT_NOT_FOUND', 'Contact not found');
    if (!input.portalEnabled || (passwordHash && contact.portalEnabled)) await this.engagementStore.revokePortalAccess(workspaceId, contactId);
    if (input.revoke) await this.revokeInsurance?.(workspaceId, contactId);
    return updated;
  }

  async issueSessionForContact(
    workspaceId: string,
    contactId: string,
    customerId: string,
    meta?: { ipAddress?: string; userAgent?: string },
  ): Promise<{ token: string; session: PortalSessionPayload }> {
    const session = await this.buildSessionPayload(workspaceId, contactId);
    if (!session || session.customer.id !== customerId) throw new EngagementError(403, 'PORTAL_DISABLED', 'Portal access is disabled for this contact');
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
    await this.deliverMagicLink(record.workspaceId, record.contact, magicUrl).catch(() => null);
    return { sent: true, magicToken: rawToken, magicUrl };
  }

  async sendMagicLinkToContact(workspaceId: string, contactId: string, appUrl: string): Promise<{ sent: true }> {
    const record = await this.crmStore.getContactAuthRecord(workspaceId, contactId);
    if (!record) throw new EngagementError(404, 'CONTACT_NOT_FOUND', 'Contact not found');
    if (!record.contact.portalEnabled) {
      throw new EngagementError(400, 'PORTAL_DISABLED', 'Enable portal access on this contact before generating a magic link');
    }
    if (!this.notificationService || !record.contact.email) {
      throw new EngagementError(503, 'PORTAL_EMAIL_UNAVAILABLE', 'A configured email provider and contact email are required.');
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
    const delivery = await this.deliverMagicLink(workspaceId, record.contact, magicUrl);
    if (!delivery || !['sent', 'queued', 'delivered'].includes(delivery.status)) {
      throw new EngagementError(503, 'PORTAL_EMAIL_UNAVAILABLE', 'Unable to send a portal sign-in link. Check your email settings.');
    }
    return { sent: true };
  }

  private deliverMagicLink(workspaceId: string, contact: { id: string; customerId: string; email: string }, magicUrl: string) {
    return (
      this.notificationService?.sendTransactionalEmail(workspaceId, {
        eventType: 'portal.magic_link',
        to: contact.email,
        subject: 'Your CRM Studio portal sign-in link',
        html: `<p>Use this one-time link to sign in to your client portal.</p><p><a href="${magicUrl}">Sign in to the client portal</a></p><p>If you did not request this link, you can ignore this message.</p>`,
        text: `Sign in to your client portal: ${magicUrl}\n\nIf you did not request this link, you can ignore this message.`,
        customerId: contact.customerId,
        contactId: contact.id,
      }) ?? Promise.resolve(null)
    );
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

  async startImpersonation(
    workspaceId: string,
    contactId: string,
    staff: { id: string; name: string; email: string },
    opts?: { reason?: string; ipAddress?: string; userAgent?: string; ttlMinutes?: number },
  ): Promise<{ token: string; session: PortalSessionPayload; ttlSeconds: number }> {
    const record = await this.crmStore.getContactAuthRecord(workspaceId, contactId);
    if (!record) throw new EngagementError(404, 'CONTACT_NOT_FOUND', 'Contact not found');
    if (!record.contact.portalEnabled) {
      throw new EngagementError(400, 'PORTAL_DISABLED', 'Enable Client Portal access for this contact before impersonating.');
    }
    const ttlMinutes = Math.min(120, Math.max(10, opts?.ttlMinutes ?? 60));
    const ttlSeconds = ttlMinutes * 60;
    const rawToken = generateOpaqueToken(32);
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    const reason = (opts?.reason ?? '').trim();

    const stored = await this.engagementStore.createPortalSession({
      workspaceId,
      contactId: record.contact.id,
      customerId: record.contact.customerId,
      tokenHash: sha256Hex(rawToken),
      expiresAt,
      ipAddress: opts?.ipAddress,
      userAgent: opts?.userAgent,
      impersonatedByUserId: staff.id,
      impersonatedByName: staff.name,
      impersonatedByEmail: staff.email,
      impersonationReason: reason,
    });

    const impersonation: PortalImpersonationInfo = {
      staffUserId: staff.id,
      staffName: staff.name,
      staffEmail: staff.email,
      reason,
      startedAt: stored.createdAt ?? new Date().toISOString(),
      expiresAt: expiresAt.toISOString(),
    };
    const session = await this.buildSessionPayload(workspaceId, record.contact.id, impersonation);
    if (!session) throw new EngagementError(403, 'PORTAL_DISABLED', 'Portal access is disabled');
    return { token: rawToken, session, ttlSeconds };
  }

  async startCustomerImpersonation(
    workspaceId: string,
    customerId: string,
    staff: { id: string; name: string; email: string },
    opts?: { contactId?: string; reason?: string; ipAddress?: string; userAgent?: string },
  ): Promise<{ token: string; session: PortalSessionPayload; ttlSeconds: number }> {
    const detail = await this.crmStore.getCustomer360(workspaceId, customerId);
    if (!detail) throw new EngagementError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');
    const portalContacts = detail.contacts.filter(c => c.portalEnabled);
    if (portalContacts.length === 0) {
      throw new EngagementError(400, 'NO_PORTAL_CONTACT', 'This customer has no contact with Client Portal access enabled.');
    }
    const target =
      (opts?.contactId ? portalContacts.find(c => c.id === opts.contactId) : undefined) ?? portalContacts.find(c => c.isPrimary) ?? portalContacts[0]!;
    return this.startImpersonation(workspaceId, target.id, staff, opts);
  }

  async resolveSession(rawToken: string): Promise<PortalSessionPayload | null> {
    const stored = await this.engagementStore.findPortalSessionByTokenHash(sha256Hex(rawToken));
    if (!stored) return null;
    const impersonation: PortalImpersonationInfo | null = stored.impersonatedByUserId
      ? {
          staffUserId: stored.impersonatedByUserId,
          staffName: stored.impersonatedByName ?? 'Administrator',
          staffEmail: stored.impersonatedByEmail ?? '',
          reason: stored.impersonationReason ?? '',
          startedAt: stored.createdAt ?? new Date().toISOString(),
          expiresAt: stored.expiresAt,
        }
      : null;
    const session = await this.buildSessionPayload(stored.workspaceId, stored.contactId, impersonation);
    return session?.customer.id === stored.customerId ? session : null;
  }

  async logout(rawToken: string): Promise<{
    workspaceId: string;
    customerId: string;
    contactId: string;
    impersonatedByUserId?: string | null;
    impersonatedByEmail?: string | null;
  } | null> {
    const hash = sha256Hex(rawToken);
    const stored = await this.engagementStore.findPortalSessionByTokenHash(hash);
    await this.engagementStore.deletePortalSessionByTokenHash(hash);
    return stored
      ? {
          workspaceId: stored.workspaceId,
          customerId: stored.customerId,
          contactId: stored.contactId,
          impersonatedByUserId: stored.impersonatedByUserId,
          impersonatedByEmail: stored.impersonatedByEmail,
        }
      : null;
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
    const clientProposals = proposals.filter(p => p.status !== 'draft').map(portalDocument);
    const clientEstimates = estimates
      .filter(e => e.status !== 'draft')
      .map(doc => ({ ...doc, internalNotes: '' }))
      .map(portalDocument);
    const clientInvoices = invoices
      .filter(i => i.status !== 'draft')
      .map(doc => ({ ...doc, internalNotes: '' }))
      .map(portalDocument);
    const clientContracts = contracts.filter(c => c.status !== 'draft').map(portalDocument);

    const unpaidInvoices = clientInvoices.filter(i => i.balanceDueMinor > 0 && i.status !== 'void');
    // The legacy dashboard charts and scalar fields represent one currency.
    const currency = session.customer.currency || session.workspace.defaultCurrency || 'NGN';
    const currencyInvoices = clientInvoices.filter(i => i.currency === currency && i.status !== 'void');
    const outstandingBalanceMinor = currencyInvoices.reduce((s, i) => s + i.balanceDueMinor, 0);
    const totalPaidMinor = currencyInvoices.reduce((s, i) => s + i.amountPaidMinor, 0);
    const availableCreditMinor = creditNotes
      .filter(cn => cn.currency === currency && cn.status !== 'draft' && cn.status !== 'void')
      .reduce((s, cn) => s + cn.remainingMinor, 0);
    const todayStr = new Date().toISOString().slice(0, 10);

    // 6-month billing history for interactive chart
    const monthKeys: string[] = [];
    const now = new Date();
    for (let offset = 5; offset >= 0; offset -= 1) {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - offset, 1));
      monthKeys.push(d.toISOString().slice(0, 7));
    }
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const billingHistory = perms.invoices
      ? monthKeys.map(ym => {
          const [, mm] = ym.split('-');
          const label = monthNames[Math.max(0, Number(mm) - 1)] ?? ym;
          let invoicedMinor = 0;
          let paidMinor = 0;
          for (const inv of currencyInvoices) {
            if (inv.issueDate.slice(0, 7) === ym) {
              invoicedMinor += inv.totalMinor;
              paidMinor += inv.amountPaidMinor;
            }
          }
          return { month: ym, label, invoicedMinor, paidMinor };
        })
      : [];

    // Invoice status breakdown
    const invStatusMeta: Record<string, { label: string; color: string }> = {
      paid: { label: 'Paid', color: 'var(--green)' },
      partially_paid: { label: 'Partial', color: 'var(--blue)' },
      sent: { label: 'Open', color: 'var(--accent)' },
      overdue: { label: 'Overdue', color: 'var(--red)' },
    };
    const invBuckets = new Map<string, { count: number; amountMinor: number }>();
    if (perms.invoices) {
      for (const inv of currencyInvoices) {
        const key = inv.balanceDueMinor > 0 && inv.dueDate < todayStr ? 'overdue' : inv.status === 'viewed' ? 'sent' : inv.status;
        const bucket = invBuckets.get(key) ?? { count: 0, amountMinor: 0 };
        bucket.count += 1;
        bucket.amountMinor += inv.totalMinor;
        invBuckets.set(key, bucket);
      }
    }
    const invoiceStatusBreakdown = Array.from(invBuckets.entries()).map(([status, b]) => ({
      status,
      label: invStatusMeta[status]?.label ?? status,
      count: b.count,
      amountMinor: b.amountMinor,
      color: invStatusMeta[status]?.color ?? 'var(--gray)',
    }));

    // Visible project summaries & upcoming milestones
    const projectSummaries = perms.projects
      ? visibleProjects.slice(0, 6).map(p => {
          const visibility = normalizeProjectPortalVisibility(p.portalVisibility);
          const pTasks = visibility.showTasks ? (boot?.tasks ?? []).filter(t => t.projectId === p.id && !t.isArchived) : [];
          const doneTasks = pTasks.filter(t => t.status === 'done').length;
          const totalMilestones = visibility.showMilestones ? p.milestones.length : 0;
          const completedMilestones = visibility.showMilestones ? p.milestones.filter(m => Boolean(m.completedAt)).length : 0;
          return {
            id: p.id,
            key: p.key,
            name: p.name,
            color: p.color,
            status: p.status,
            dueDate: p.dueDate,
            totalTasks: pTasks.length,
            doneTasks,
            progressPct: pTasks.length > 0 ? Math.round((doneTasks / pTasks.length) * 100) : 0,
            completedMilestones,
            totalMilestones,
          };
        })
      : [];

    const upcomingMilestones = perms.projects
      ? visibleProjects
          .flatMap(p => {
            const vis = normalizeProjectPortalVisibility(p.portalVisibility);
            if (!vis.showMilestones) return [];
            return p.milestones.filter(m => !m.completedAt).map(m => ({ id: m.id, projectId: p.id, projectName: p.name, name: m.name, dueDate: m.dueDate }));
          })
          .sort((a, b) => (a.dueDate ?? '9999-12-31').localeCompare(b.dueDate ?? '9999-12-31'))
          .slice(0, 5)
      : [];

    // Actionable items for client
    const actionItems: NonNullable<PortalDashboardPayload['actionItems']> = [];
    const pending = await this.pendingReviews(session, visibleProjects);
    for (const project of visibleProjects) {
      const count = pending.get(project.id);
      if (count)
        actionItems.push({
          id: 'review-' + project.id,
          kind: 'review',
          severity: 'info',
          title: project.name,
          subtitle: count === 1 ? '1 milestone needs your review' : count + ' milestones need your review',
          portalRoute: 'projects',
        });
    }
    if (perms.invoices) {
      const overdueInvs = unpaidInvoices.filter(i => i.dueDate < todayStr);
      if (overdueInvs.length > 0) {
        actionItems.push({
          id: 'overdue-invoices',
          kind: 'invoice',
          severity: 'danger',
          title: `${overdueInvs.length} overdue invoice${overdueInvs.length === 1 ? '' : 's'}`,
          subtitle: `Oldest due ${overdueInvs[0]!.dueDate}`,
          href: `/p/invoice/${overdueInvs[0]!.publicToken}`,
          portalRoute: 'invoices',
        });
      } else if (unpaidInvoices.length > 0) {
        actionItems.push({
          id: 'open-invoices',
          kind: 'invoice',
          severity: 'warning',
          title: `${unpaidInvoices.length} unpaid invoice${unpaidInvoices.length === 1 ? '' : 's'} awaiting payment`,
          subtitle: `Next due ${unpaidInvoices[0]!.dueDate}`,
          href: `/p/invoice/${unpaidInvoices[0]!.publicToken}`,
          portalRoute: 'invoices',
        });
      }
    }
    if (perms.contracts && perms.approvals) {
      const awaitingSig = clientContracts.filter(c => ['sent', 'viewed'].includes(c.status));
      if (awaitingSig.length > 0) {
        actionItems.push({
          id: 'pending-contracts',
          kind: 'contract',
          severity: 'warning',
          title: `${awaitingSig.length} contract${awaitingSig.length === 1 ? '' : 's'} awaiting your signature`,
          subtitle: awaitingSig[0]!.title,
          href: `/p/contract/${awaitingSig[0]!.publicToken}`,
          portalRoute: 'contracts',
        });
      }
    }
    if (perms.proposals && perms.approvals) {
      const awaitingProp = clientProposals.filter(p => ['sent', 'viewed'].includes(p.status));
      if (awaitingProp.length > 0) {
        actionItems.push({
          id: 'open-proposals',
          kind: 'proposal',
          severity: 'info',
          title: `${awaitingProp.length} proposal${awaitingProp.length === 1 ? '' : 's'} ready for review`,
          subtitle: awaitingProp[0]!.title,
          href: `/p/proposal/${awaitingProp[0]!.publicToken}`,
          portalRoute: 'proposals',
        });
      }
    }
    if (perms.estimates && perms.approvals) {
      const awaitingEst = clientEstimates.filter(e => ['sent', 'viewed'].includes(e.status));
      if (awaitingEst.length > 0) {
        actionItems.push({
          id: 'open-estimates',
          kind: 'estimate',
          severity: 'info',
          title: `${awaitingEst.length} estimate${awaitingEst.length === 1 ? '' : 's'} awaiting approval`,
          subtitle: awaitingEst[0]!.estimateNumber,
          href: `/p/estimate/${awaitingEst[0]!.publicToken}`,
          portalRoute: 'estimates',
        });
      }
    }
    if (perms.tickets) {
      const answeredTickets = tickets.filter(t => t.status === 'answered');
      if (answeredTickets.length > 0) {
        actionItems.push({
          id: 'answered-tickets',
          kind: 'ticket',
          severity: 'info',
          title: `${answeredTickets.length} support ticket${answeredTickets.length === 1 ? '' : 's'} answered by our team`,
          subtitle: answeredTickets[0]!.subject,
          portalRoute: 'tickets',
        });
      }
    }

    return {
      summary: {
        activeProjects: visibleProjects.length,
        openProposals: clientProposals.filter(p => ['sent', 'viewed'].includes(p.status)).length,
        openEstimates: clientEstimates.filter(e => ['sent', 'viewed'].includes(e.status)).length,
        unpaidInvoicesCount: currencyInvoices.filter(i => i.balanceDueMinor > 0).length,
        outstandingBalanceMinor,
        totalPaidMinor,
        availableCreditMinor,
        activeContracts: clientContracts.filter(c => ['signed', 'active', 'expiring_soon'].includes(c.status)).length,
        pendingSignatureContracts: clientContracts.filter(c => ['sent', 'viewed'].includes(c.status)).length,
        openTickets: tickets.filter(t => t.status !== 'closed').length,
        currency,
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
      billingHistory,
      invoiceStatusBreakdown,
      projectSummaries,
      recentEstimates: perms.estimates
        ? clientEstimates.slice(0, 5).map(e => ({
            id: e.id,
            estimateNumber: e.estimateNumber,
            publicToken: e.publicToken,
            status: e.status,
            expiryDate: e.expiryDate,
            currency: e.currency,
            totalMinor: e.totalMinor,
          }))
        : [],
      recentTickets: perms.tickets
        ? tickets.slice(0, 5).map(t => ({
            id: t.id,
            ticketNumber: t.ticketNumber,
            subject: t.subject,
            priority: t.priority,
            status: t.status,
            updatedAt: t.updatedAt,
          }))
        : [],
      upcomingMilestones,
      actionItems,
    };
  }

  private async pendingReviews(session: PortalSessionPayload, projects: PmProjectDto[]) {
    const counts = new Map<string, number>();
    const permissions = session.contact.permissions;
    if (session.impersonation || !permissions.projects || !permissions.documents || !permissions.approvals) return counts;
    const ids = projects
      .filter(p => {
        const vis = normalizeProjectPortalVisibility(p.portalVisibility);
        return vis.visibleInPortal && vis.showMilestones && vis.showFiles;
      })
      .map(p => p.id);
    if (!ids.length) return counts;
    const hash = reviewIdentity(session.contact);
    for (const head of await this.pmStore.reviewHeads(session.workspace.id, ids)) {
      if (head.status === 'pending' && head.customerId === session.customer.id && head.reviewerId === session.contact.id && head.reviewerHash === hash)
        counts.set(head.projectId, (counts.get(head.projectId) ?? 0) + 1);
    }
    return counts;
  }

  async listProjects(session: PortalSessionPayload): Promise<PortalProjectDetailDto[]> {
    this.assertPermission(session, 'projects');
    const boot = await this.pmStore.getBootstrap(session.workspace.id, '');
    const companyProjects = boot.projects.filter(
      p => p.customerId === session.customer.id && !p.isArchived && normalizeProjectPortalVisibility(p.portalVisibility).visibleInPortal,
    );

    const pending = await this.pendingReviews(session, companyProjects);
    const results: PortalProjectDetailDto[] = [];
    for (const p of companyProjects) {
      const visibility = normalizeProjectPortalVisibility(p.portalVisibility);
      const projectTasks = visibility.showTasks ? boot.tasks.filter(t => t.projectId === p.id && !t.isArchived) : [];
      visibility.showFiles &&= session.contact.permissions.documents;
      const projectFiles =
        visibility.showFiles && this.fileStore
          ? (await this.fileStore.listFiles(session.workspace.id, { projectId: p.id })).filter(
              f => !f.taskId && f.storageKey.startsWith('workspaces/' + session.workspace.id + '/files/'),
            )
          : [];
      const discussions = visibility.showDiscussions ? await this.engagementStore.listProjectDiscussions(session.workspace.id, p.id, true) : [];
      results.push({
        pendingReviews: pending.get(p.id),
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
    return all.filter(p => p.status !== 'draft').map(portalDocument);
  }

  async listEstimates(session: PortalSessionPayload): Promise<EstimateDto[]> {
    this.assertPermission(session, 'estimates');
    const all = await this.billingStore.listEstimates(session.workspace.id, { customerId: session.customer.id });
    return all
      .filter(e => e.status !== 'draft')
      .map(doc => ({ ...doc, internalNotes: '' }))
      .map(portalDocument);
  }

  async listSubscriptions(session: PortalSessionPayload) {
    this.assertPermission(session, 'invoices');
    const [schedules, prices] = await Promise.all([
      this.billingStore.listRecurringInvoices(session.workspace.id, session.customer.id),
      this.billingStore.listPrices(session.workspace.id),
    ]);
    return portalTerms(schedules, prices, !session.impersonation && session.contact.permissions.approvals);
  }

  async changeSubscription(session: PortalSessionPayload, scheduleId: string, input: PortalChange | ConfirmPortalChange): Promise<PortalChangePreview> {
    this.assertPermission(session, 'invoices');
    this.assertPermission(session, 'approvals');
    if (session.impersonation) throw new EngagementError(403, 'IMPERSONATION_ACTION_BLOCKED', 'Subscription changes require the billing contact to sign in.');
    const result = await this.billingStore.changeSubscription({
      workspaceId: session.workspace.id,
      portalCustomerId: session.customer.id,
      actorId: session.contact.id,
      scheduleId,
      input,
      canCredit: false,
    });
    if ('acceptedAt' in result && !('replayed' in result)) {
      // The billing transaction has committed. Delivery failures must not invite a second decision.
      await this.notificationService
        ?.notifySubscriptionChange(session.workspace.id, session.customer.id, result)
        .catch(() => console.warn('[portal] Subscription confirmation email failed', result.requestId));
    }
    const { current, target, effectiveDate, nextBillDate, nextAmountMinor, previewToken } = result;
    return { current, target, effectiveDate, nextBillDate, nextAmountMinor, previewToken };
  }

  async decideRenewal(session: PortalSessionPayload, id: string, input: import('@crm-studio/shared').RenewalDecision) {
    return this.paymentService.renewals.decide(session, id, input);
  }
  async listInvoicesAndPayments(session: PortalSessionPayload): Promise<PortalInvoicesDto> {
    this.assertPermission(session, 'invoices');
    const [all, credits] = await Promise.all([
      this.billingStore.listInvoices(session.workspace.id, { customerId: session.customer.id }),
      session.contact.permissions.credit_notes ? this.listCreditNotes(session) : Promise.resolve([]),
    ]);
    const invoices = all
      .filter(i => i.status !== 'draft')
      .map(i => portalDocument({ ...i, postingAccountId: undefined, internalNotes: '', liveTax: undefined }));
    const payments = await this.paymentService.listCustomerPayments(session.workspace.id, session.customer.id, invoices);
    const invoiceIds = new Set(invoices.map(i => i.id));
    const appliedCredits = credits.flatMap(c =>
      c.allocations
        .filter(a => invoiceIds.has(a.invoiceId))
        .map(a => ({
          invoiceId: a.invoiceId,
          creditNoteId: c.id,
          creditNoteNumber: c.creditNoteNumber,
          amountMinor: a.amountMinor,
        })),
    );
    const renewals = await this.paymentService.renewals.options(session, invoices);
    return { invoices, payments, renewals, balances: customerBalances(invoices, payments, credits), appliedCredits };
  }

  async listCreditNotes(session: PortalSessionPayload): Promise<CreditNoteDto[]> {
    this.assertPermission(session, 'credit_notes');
    const all = await this.billingStore.listCreditNotes(session.workspace.id, { customerId: session.customer.id });
    return all.filter(cn => cn.status !== 'draft').map(cn => portalCreditNote(cn, session.contact.permissions.invoices));
  }

  async listContracts(session: PortalSessionPayload): Promise<ContractDto[]> {
    this.assertPermission(session, 'contracts');
    const all = await this.engagementStore.listContracts(session.workspace.id, { customerId: session.customer.id });
    return all.filter(c => c.status !== 'draft').map(portalDocument);
  }

  async listTickets(session: PortalSessionPayload): Promise<PortalTicketDto[]> {
    this.assertPermission(session, 'tickets');
    if (this.helpdeskStore) {
      return this.helpdeskStore.listTickets(session.workspace.id, { customerId: session.customer.id, excludeInternalReplies: true });
    }
    return this.engagementStore.listPortalTickets(session.workspace.id, { customerId: session.customer.id });
  }

  async listPublicDepartments(session: PortalSessionPayload): Promise<PortalPublicDepartmentDto[]> {
    this.assertPermission(session, 'tickets');
    if (this.helpdeskStore) {
      return this.helpdeskStore.listPublicDepartments(session.workspace.id);
    }
    return [{ id: 'general', name: 'General Support', description: 'General client questions', color: '#4b5bd6', isDefault: true }];
  }

  async createTicket(
    session: PortalSessionPayload,
    input: {
      subject: string;
      departmentId?: string | null;
      department: string;
      priority: PortalTicketPriority;
      projectId?: string | null;
      description: string;
      descriptionHtml?: string;
    },
  ): Promise<PortalTicketDto> {
    this.assertPermission(session, 'tickets');
    if (input.projectId && !(await this.getProjectDetail(session, input.projectId))) throw new EngagementError(404, 'PROJECT_NOT_FOUND', 'Project not found');
    if (this.helpdeskStore) {
      const created = await this.helpdeskStore.createTicket({
        workspaceId: session.workspace.id,
        customerId: session.customer.id,
        contactId: session.contact.id,
        projectId: input.projectId ?? null,
        departmentId: input.departmentId ?? null,
        subject: input.subject,
        department: input.department,
        priority: input.priority,
        description: input.description,
        descriptionHtml: input.descriptionHtml ?? null,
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

  async replyTicket(session: PortalSessionPayload, ticketId: string, body: string, bodyHtml?: string): Promise<PortalTicketReplyDto> {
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
        bodyHtml: bodyHtml ?? null,
        isInternal: false,
        source: 'portal',
      });
      if (!reply) throw new EngagementError(404, 'TICKET_NOT_FOUND', 'Ticket not found');
      if (!session.impersonation)
        await this.onAutomationEvent?.(session.workspace.id, 'ticket.replied', {
          ticketId,
          ticketNumber: ticket.ticketNumber,
          subject: ticket.subject,
          department: ticket.department,
          status: ticket.status,
          priority: ticket.priority,
          customerId: ticket.customerId,
          customerName: session.customer.companyName,
          contactId: session.contact.id,
          email: session.contact.email,
          replyId: reply.id,
          source: 'portal',
          viaImap: false,
          authorType: 'client',
          isInternal: false,
        });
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

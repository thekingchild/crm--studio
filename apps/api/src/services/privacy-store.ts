import { randomUUID } from 'node:crypto';
import {
  and,
  eq,
  sql,
  contacts,
  workspaces,
  clientRegistrations,
  campaignRecipients,
  portalMagicLinks,
  portalSessions,
  invoices,
  type DbClient,
} from '@crm-studio/db';
import type { ContactDto, PrivacyAction, PrivacyState } from '@crm-studio/shared';
import type { AuthStore } from './auth-store.js';
import type { MemoryCrmStore } from './crm-store.js';
import type { MemoryBillingStore } from './billing-store-memory.js';
import type { MemoryEngagementStore } from './engagement-store-memory.js';
import type { MemoryCampaignStore } from './campaign-store.js';
import type { SecurityAccessService } from './security-access-service.js';
import { anonymousAddress, contactRedaction, readPrivacy, recipientRedaction, redactSubject, registrationRedaction } from './privacy-redaction.js';

type Profile = Pick<
  ContactDto,
  'id' | 'customerId' | 'firstName' | 'lastName' | 'phone' | 'whatsappPhone' | 'title' | 'email' | 'emailOptIn' | 'whatsappOptIn' | 'portalEnabled'
> & { createdAt: string | Date };
export interface PrivacyRows {
  contacts: Profile[];
  registrations: { id: string; contactId: string | null; createdAt: Date; status: string }[];
  recipients: { id: string; createdAt: string | Date; status: string }[];
  invoices: { id: string; invoiceNumber: string }[];
  sessions: number;
  magicLinks: number;
}
export type PrivacyResult = { body: object; save?: boolean; erase?: string; download?: string };
type Decide = (state: PrivacyState, rows: PrivacyRows) => PrivacyResult;
export interface PrivacyStore {
  run(ws: string, action: PrivacyAction | undefined, decide: Decide): Promise<PrivacyResult>;
}

function subject(state: PrivacyState, action?: PrivacyAction) {
  if (!action) return;
  if ('contactId' in action) return action.contactId;
  if ('id' in action) return state.requests.find(r => r.id === action.id)?.contactId;
}

export class DrizzlePrivacyStore implements PrivacyStore {
  constructor(private db: DbClient) {}
  async run(ws: string, action: PrivacyAction | undefined, decide: Decide) {
    return this.db.transaction(async tx => {
      const writing = action && !['forecast', 'review', 'preview'].includes(action.action);
      const workspaceQuery = tx.select({ settings: workspaces.settingsJson }).from(workspaces).where(eq(workspaces.id, ws));
      const [workspace] = await (writing ? workspaceQuery.for('update') : workspaceQuery);
      if (!workspace) throw new Error('Workspace unavailable');
      const state = readPrivacy(workspace.settings);
      const id = subject(state, action);
      const { customerId, email, firstName, lastName, phone, whatsappPhone, title, emailOptIn, whatsappOptIn, portalEnabled, createdAt } = contacts;
      const profilesQuery = tx
        .select({ id: contacts.id, customerId, email, firstName, lastName, phone, whatsappPhone, title, emailOptIn, whatsappOptIn, portalEnabled, createdAt })
        .from(contacts)
        .where(and(eq(contacts.workspaceId, ws), id ? eq(contacts.id, id) : undefined));
      const profiles = await (id && writing ? profilesQuery.for('update') : profilesQuery);
      const registration = clientRegistrations;
      const registrationsQuery = tx
        .select({ id: registration.id, contactId: registration.contactId, status: registration.status, createdAt: registration.createdAt })
        .from(registration)
        .where(and(eq(registration.workspaceId, ws), id ? eq(registration.contactId, id) : sql`${registration.contactId} is not null`));
      const registrations = await (id && writing ? registrationsQuery.for('update') : registrationsQuery);
      const rows: PrivacyRows = { contacts: profiles, registrations, recipients: [], invoices: [], sessions: 0, magicLinks: 0 };
      if (id && profiles[0]) {
        const recipient = campaignRecipients;
        const recipientQuery = tx
          .select({ id: recipient.id, createdAt: recipient.createdAt, status: recipient.status })
          .from(recipient)
          .where(and(eq(recipient.workspaceId, ws), eq(recipient.contactId, id)));
        rows.recipients = await (writing ? recipientQuery.for('update') : recipientQuery);
        rows.invoices = await tx
          .select({ id: invoices.id, invoiceNumber: invoices.invoiceNumber })
          .from(invoices)
          .where(and(eq(invoices.workspaceId, ws), eq(invoices.customerId, profiles[0].customerId)));
        rows.sessions = (
          await tx
            .select({ id: portalSessions.id })
            .from(portalSessions)
            .where(and(eq(portalSessions.workspaceId, ws), eq(portalSessions.contactId, id)))
        ).length;
        rows.magicLinks = (
          await tx
            .select({ id: portalMagicLinks.id })
            .from(portalMagicLinks)
            .where(and(eq(portalMagicLinks.workspaceId, ws), eq(portalMagicLinks.contactId, id)))
        ).length;
      }
      const result = decide(state, rows);
      if (result.erase) await redactSubject(tx, ws, result.erase);
      if (result.save)
        await tx
          .update(workspaces)
          .set({ settingsJson: { ...workspace.settings, privacy: state }, updatedAt: new Date() })
          .where(eq(workspaces.id, ws));
      return result;
    });
  }
}

export class MemoryPrivacyStore implements PrivacyStore {
  constructor(
    private auth: AuthStore,
    private crm: MemoryCrmStore,
    private billing: MemoryBillingStore,
    private campaigns: MemoryCampaignStore,
    private portal: MemoryEngagementStore,
    private security: SecurityAccessService,
  ) {}
  async run(ws: string, action: PrivacyAction | undefined, decide: Decide) {
    let result: PrivacyResult | undefined;
    // All reads, the review check and the mutation occur in one synchronous memory-store operation.
    await this.auth.updateWorkspaceSettings(ws, settings => {
      const state = readPrivacy(settings);
      const id = subject(state, action);
      const profiles = this.crm.privacyContacts(ws, id);
      const profile = profiles[0];
      const registrations = this.security.privacyRegistrations(ws, id);
      const recipients = id ? this.campaigns.privacyRecipients(ws, id) : [];
      const access = id ? this.portal.privacyAccess(ws, id) : null;
      result = decide(state, {
        contacts: profiles,
        registrations,
        recipients,
        invoices: id && profile ? this.billing.privacyInvoices(ws, profile.customerId) : [],
        sessions: access?.sessions ?? 0,
        magicLinks: access?.magicLinks ?? 0,
      });
      if (result.erase && profile && id === result.erase) {
        const email = anonymousAddress();
        Object.assign(profile, contactRedaction, { email, portalPermissions: {}, hasPortalPassword: false });
        access?.revoke();
        for (const row of registrations) Object.assign(row, registrationRedaction, { email, updatedAt: new Date() });
        for (const row of recipients)
          Object.assign(row, recipientRedaction, {
            email,
            trackingToken: randomUUID(),
            clickedUrls: [],
            status: row.status === 'pending' ? 'skipped' : row.status,
          });
      }
      return result.save ? { ...settings, privacy: state } : settings;
    });
    if (!result) throw new Error('Workspace unavailable');
    return result;
  }
}

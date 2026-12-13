import { randomUUID } from 'node:crypto';
import { and, eq, contacts, clientRegistrations, campaignRecipients, portalMagicLinks, portalSessions, type DbClient } from '@crm-studio/db';
import { privacyState, type PrivacyState } from '@crm-studio/shared';

export const contactRedaction = {
  firstName: 'Erased',
  lastName: '',
  phone: '',
  whatsappPhone: '',
  title: '',
  portalEnabled: false,
  portalPasswordHash: null,
  googleSub: null,
  isPrimary: false,
  emailOptIn: false,
  whatsappOptIn: false,
  whatsappVerified: false,
  whatsappConsentAt: null,
  whatsappConsentSource: null,
};
export const registrationRedaction = {
  firstName: 'Erased',
  lastName: '',
  phone: '',
  whatsappPhone: '',
  companyName: '',
  website: '',
  taxId: '',
  addressJson: {},
  notes: '',
  passwordHash: '',
  googleSub: null,
  ipAddress: null,
  rejectionReason: null,
};
export const recipientRedaction = {
  name: '',
  companyName: '',
  providerMessageId: null,
  errorMessage: null,
  firstOpenedAt: null,
  lastOpenedAt: null,
  firstClickedAt: null,
  lastClickedAt: null,
  openCount: 0,
  clickCount: 0,
};
export const anonymousAddress = () => 'erased-' + randomUUID() + '@example.invalid';

export async function redactSubject(tx: DbClient, ws: string, id: string) {
  const email = anonymousAddress();
  const updatedAt = new Date();
  const changed = await tx
    .update(contacts)
    .set({ ...contactRedaction, email, portalPermissionsJson: {}, updatedAt })
    .where(and(eq(contacts.workspaceId, ws), eq(contacts.id, id)))
    .returning({ id: contacts.id });
  if (!changed.length) return;
  await tx.delete(portalSessions).where(and(eq(portalSessions.workspaceId, ws), eq(portalSessions.contactId, id)));
  await tx.delete(portalMagicLinks).where(and(eq(portalMagicLinks.workspaceId, ws), eq(portalMagicLinks.contactId, id)));
  await tx
    .update(clientRegistrations)
    .set({ ...registrationRedaction, email, updatedAt })
    .where(and(eq(clientRegistrations.workspaceId, ws), eq(clientRegistrations.contactId, id)));
  const recipients = await tx
    .select({ id: campaignRecipients.id, status: campaignRecipients.status })
    .from(campaignRecipients)
    .where(and(eq(campaignRecipients.workspaceId, ws), eq(campaignRecipients.contactId, id)))
    .for('update');
  for (const row of recipients)
    await tx
      .update(campaignRecipients)
      .set({
        ...recipientRedaction,
        email,
        trackingToken: randomUUID(),
        clickedUrlsJson: [],
        updatedAt,
        status: row.status === 'pending' ? 'skipped' : row.status,
      })
      .where(and(eq(campaignRecipients.workspaceId, ws), eq(campaignRecipients.id, row.id)));
}

export function readPrivacy(settings: Record<string, unknown> | undefined) {
  return privacyState.parse(settings?.privacy === undefined ? {} : settings.privacy);
}
export function erasedIds(state: PrivacyState) {
  return new Set(state.requests.filter(r => r.kind === 'erase' && r.status === 'completed').map(r => r.contactId));
}
// Keep target decisions only for a restore of the very same workspace. Never revive an approval ticket.
export function restorePrivacy(source: Record<string, unknown>, destination?: Record<string, unknown>) {
  if (source.privacy === undefined && destination?.privacy === undefined) return source;
  const archived = readPrivacy(source);
  const current = destination?.privacy === undefined ? archived : readPrivacy(destination);
  const decisions = new Map(current.requests.map(r => [r.id, r]));
  for (const r of archived.requests) {
    if (!decisions.has(r.id) || (r.status === 'completed' && r.kind === 'erase')) decisions.set(r.id, r);
  }
  const requests = [...decisions.values()].map(r => (r.status === 'pending' ? { ...r, status: 'cancelled' as const, fingerprint: undefined } : r));
  return { ...source, privacy: { ...current, revision: Math.max(archived.revision, current.revision) + 1, requests } };
}

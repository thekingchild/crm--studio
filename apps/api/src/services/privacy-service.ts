import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { PrivacyAction, PrivacyDirectory, PrivacyPeriods, PrivacyState } from '@crm-studio/shared';
import { erasedIds } from './privacy-redaction.js';
import type { PrivacyRows, PrivacyResult } from './privacy-store.js';

export class PrivacyError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409 = 409,
  ) {
    super(message);
  }
}
const stale = () => new PrivacyError('The preview expired or the records changed. Refresh and preview again.');
const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
export function forecastPrivacy(state: PrivacyState, rows: PrivacyRows, periods: PrivacyPeriods) {
  const erased = erasedIds(state);
  const eligible = new Set(rows.contacts.filter(p => !erased.has(p.id)).map(p => p.id));
  const old = (at: Date | string, days: number | null) => days !== null && new Date(at).getTime() <= Date.now() - days * 86400000;
  const contacts = rows.contacts.filter(r => eligible.has(r.id) && old(r.createdAt, periods.contacts));
  const registrations = rows.registrations.filter(r => r.contactId && eligible.has(r.contactId) && old(r.createdAt, periods.registrations));
  const due = new Set([...contacts.map(r => r.id), ...registrations.map(r => r.contactId!)]);
  let held = 0;
  for (const h of state.holds) if (due.delete(h.contactId)) held++;
  return { contacts: contacts.length, registrations: registrations.length, held, due: [...due].sort() };
}
export function decidePrivacy(
  state: PrivacyState,
  rows: PrivacyRows,
  action: PrivacyAction | undefined,
  ws: string,
  actor: string,
  key: string,
): PrivacyResult {
  const now = new Date().toISOString();
  const save = (body: object, erase?: string, download?: string) => {
    state.revision++;
    return { save: true, body, erase, download };
  };
  const hash = (data: unknown) =>
    createHmac('sha256', key)
      .update(JSON.stringify(['crm-privacy-v1', ws, data]))
      .digest('hex');
  const ticket = (data: unknown, at = Date.now()) => at + '.' + hash([actor, state.revision, at, data]);
  const check = (data: unknown, proof: string) => {
    const at = Number(proof.split('.')[0]);
    if (!Number.isSafeInteger(at) || at > Date.now() || Date.now() - at > 600000) throw stale();
    const expected = Buffer.from(ticket(data, at)),
      received = Buffer.from(proof);
    if (expected.length !== received.length || !timingSafeEqual(expected, received)) throw stale();
  };
  const erased = erasedIds(state);
  if (!action) {
    const body: PrivacyDirectory = {
      ...state,
      requests: state.requests.map(({ fingerprint: _, ...r }) => r),
      contacts: rows.contacts
        .filter(p => !erased.has(p.id))
        .map(p => ({ id: p.id, label: p.firstName + ' ' + p.lastName + ' · ' + p.email }))
        .sort((a, b) => a.label.localeCompare(b.label)),
      due: forecastPrivacy(state, rows, state.periods).due,
    };
    return { body };
  }
  if (action.action === 'forecast' || action.action === 'policy') {
    const counts = forecastPrivacy(state, rows, action.periods);
    const data = ['policy', action.periods, counts];
    if (action.action === 'forecast') return { body: { ...counts, ticket: ticket(data) } };
    check(data, action.ticket);
    state.periods = action.periods;
    state.approvedAt = now;
    state.approvedBy = actor;
    return save({ ok: true });
  }
  const request = 'id' in action ? state.requests.find(r => r.id === action.id) : undefined;
  if ('id' in action && (!request || request.status !== 'pending')) throw new PrivacyError('This request is no longer pending.');
  if (request?.submittedBy === actor) throw new PrivacyError('A different reviewer is required.', 403);
  if (action.action === 'reject' && request) {
    Object.assign(request, { status: 'rejected', reviewedBy: actor, reviewedAt: now });
    delete request.fingerprint;
    return save({ ok: true });
  }
  const contactId = 'contactId' in action ? action.contactId : request?.contactId;
  const p = rows.contacts.find(c => c.id === contactId);
  if (!contactId || !p || erased.has(contactId)) throw new PrivacyError('Contact unavailable.', 404);
  const held = state.holds.some(h => h.contactId === contactId);
  if (action.action === 'hold') {
    if (state.revision !== action.revision) throw stale();
    state.holds = state.holds.filter(h => h.contactId !== contactId);
    if (action.reason) {
      state.holds.push({ contactId, reason: action.reason, by: actor, at: now });
      for (const r of state.requests)
        if (r.contactId === contactId && r.kind === 'erase' && r.status === 'pending') {
          r.status = 'cancelled';
          delete r.fingerprint;
        }
    }
    return save({ ok: true });
  }
  const kind = 'kind' in action ? action.kind : request!.kind;
  // Only these subject fields can leave the workspace. No free-form content, credentials or customer-level data.
  const personal = {
    profile: {
      firstName: p.firstName,
      lastName: p.lastName,
      title: p.title,
      email: p.email,
      phone: p.phone,
      whatsappPhone: p.whatsappPhone,
      createdAt: p.createdAt,
    },
    preferences: { portalEnabled: p.portalEnabled, emailOptIn: p.emailOptIn, whatsappOptIn: p.whatsappOptIn },
    registrations: rows.registrations.sort(byId).map(({ status, createdAt }) => ({ status, createdAt })),
    deliveries: rows.recipients.sort(byId).map(({ status, createdAt }) => ({ status, createdAt })),
  };
  const impact = {
    kind,
    contactId,
    held,
    registrations: rows.registrations.length,
    recipients: rows.recipients.length,
    sessions: rows.sessions,
    magicLinks: rows.magicLinks,
    invoices: rows.invoices.sort(byId),
  };
  const fingerprint = hash([personal, impact, p.customerId, rows.registrations.map(r => r.id), rows.recipients.map(r => r.id)]);
  const proof = [request?.id ?? 'new', fingerprint];
  if (action.action === 'preview' || action.action === 'review') {
    if (request && request.fingerprint !== fingerprint)
      throw new PrivacyError('Contact or linked records changed. Reject this request and start a fresh review.');
    return { body: { ...impact, ticket: ticket(proof) } };
  }
  if (kind === 'erase' && held) throw new PrivacyError('Release the hold before erasure.');
  if (action.action === 'submit') {
    check(proof, action.ticket);
    if (state.requests.some(r => r.contactId === contactId && r.status === 'pending')) throw new PrivacyError('Review the existing request first.');
    const id = randomUUID();
    state.requests.unshift({ id, contactId, kind, identity: action.identity, submittedBy: actor, submittedAt: now, status: 'pending', fingerprint });
    return save({ id });
  }
  if (action.action !== 'approve' || !request || request.fingerprint !== fingerprint) throw stale();
  check(proof, action.ticket);
  Object.assign(request, { status: 'completed', reviewedBy: actor, reviewedAt: now });
  delete request.fingerprint;
  return kind === 'erase' ? save({ ok: true }, contactId) : save(personal, undefined, request.id);
}

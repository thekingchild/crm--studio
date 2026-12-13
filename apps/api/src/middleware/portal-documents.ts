import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import type { PortalPermissionKey, PortalSessionPayload } from '@crm-studio/shared';
import type { BillingStore } from '../services/billing-store.js';
import type { EngagementStore } from '../services/engagement-store.js';
import { portalCreditNote, PORTAL_SESSION_COOKIE_NAME, type PortalService } from '../services/portal-service.js';
import { extractSessionToken } from './auth.js';

const rights = new Map<string, PortalPermissionKey>([
  ['invoice', 'invoices'],
  ['credit-note', 'credit_notes'],
  ['credit_note', 'credit_notes'],
  ['estimate', 'estimates'],
  ['proposal', 'proposals'],
  ['contract', 'contracts'],
]);

interface DocumentAccess {
  token: string;
  alias: string;
  session: PortalSessionPayload;
}

// Resolve aliases only after authorization. Never redirect a browser to the underlying bearer URL.
export function documentToken(c: Context): string {
  return (c.get('portalDocument') as DocumentAccess | undefined)?.token ?? c.req.param('token')!;
}

export function portalRender<T extends object>(c: Context, envelope: T): T {
  const access: DocumentAccess | undefined = c.get('portalDocument');
  if (!access) return envelope;
  // Render inputs include absolute links. Isolate their cached PDFs from public copies.
  const safe = JSON.parse(JSON.stringify(envelope).replaceAll(access.token, access.alias));
  for (const key of ['documentId', 'paymentId', 'proposalId', 'contractId']) if (safe[key]) safe[key] = 'portal-' + safe[key];
  return safe;
}

export function portalDocuments(portal: PortalService, billing: BillingStore, engagement: EngagementStore) {
  return createMiddleware(async (c, next) => {
    const type = c.req.param('type');
    const token = c.req.param('token');
    if (!type || !token) return next();
    const right = rights.get(type);
    if (!right) return next();
    const alias = token.startsWith('portal-');
    const credential = extractSessionToken(getCookie(c, PORTAL_SESSION_COOKIE_NAME), c.req.header('authorization'));
    // Independently issued public links continue to work outside the portal.
    if (!alias && !credential) return next();
    const session = credential && (await portal.resolveSession(credential));
    if (!session) return c.json({ error: 'Sign in to the client portal to open this document.' }, 401);
    const perms = session.contact.permissions;
    const action = c.req.path.split('/').at(-1) ?? '';
    if (
      !perms[right] ||
      (['accept', 'decline', 'sign'].includes(action) && !perms.approvals) ||
      (['pdf', 'html', 'certificate-pdf', 'receipt'].includes(action) && !perms.documents)
    )
      return c.json({ error: 'Your contact does not have permission for this action.' }, 403);
    const ws = session.workspace.id;
    const id = token.slice('portal-'.length);
    const scope = { customerId: session.customer.id };
    const missing = () => c.json({ error: 'Document not found' }, 404);
    if (alias && !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id)) return missing();
    const find = async <T extends { publicToken: string }>(get: () => Promise<T | null>, list: () => Promise<T[]>) =>
      alias ? get() : (await list()).find(row => row.publicToken === token);
    const doc = await (() => {
      switch (right) {
        case 'invoices':
          return find(
            () => billing.getInvoice(ws, id),
            () => billing.listInvoices(ws, scope),
          );
        case 'credit_notes':
          return find(
            () => billing.getCreditNote(ws, id),
            () => billing.listCreditNotes(ws, scope),
          );
        case 'estimates':
          return find(
            () => billing.getEstimate(ws, id),
            () => billing.listEstimates(ws, scope),
          );
        case 'proposals':
          return find(
            () => engagement.getProposal(ws, id),
            () => engagement.listProposals(ws, scope),
          );
        case 'contracts':
          return find(
            () => engagement.getContract(ws, id),
            () => engagement.listContracts(ws, scope),
          );
      }
    })();
    if (!doc || doc.customerId !== session.customer.id || doc.status === 'draft') return missing();
    const access: DocumentAccess = { token: doc.publicToken, alias: 'portal-' + doc.id, session };
    c.set('portalDocument', access);
    await next();
    c.header('Cache-Control', 'private, no-store');
    if (c.res.headers.get('content-type')?.includes('application/json') && c.res.ok) {
      const payload = JSON.parse((await c.res.text()).replaceAll(access.token, access.alias));
      if (payload.documentType === 'credit_note' && payload.creditNote) payload.creditNote = portalCreditNote(payload.creditNote, perms.invoices);
      if (payload.documentType === 'invoice') {
        payload.allocations = perms.credit_notes ? payload.allocations.map((a: { notes: string }) => ({ ...a, notes: '' })) : [];
        if (!perms.documents)
          for (const payment of payload.payments) {
            payment.receiptPdfUrl = null;
            payment.receiptHtmlUrl = null;
            payment.publicReceiptUrl = null;
          }
      }
      if (payload.convertedInvoice) {
        if (!perms.invoices) payload.convertedInvoice = null;
        else payload.convertedInvoice.publicToken = 'portal-' + payload.convertedInvoice.id;
      }
      payload.portalAccess = { approvals: perms.approvals, documents: perms.documents };
      c.res = c.json(payload, c.res.status as 200 | 201);
    }
  });
}

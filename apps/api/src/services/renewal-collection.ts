import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  COLLECTION_DAYS,
  RENEWAL_GRACE_DAYS,
  normalizePortalPermissions,
  overdueDays,
  openTerm,
  type InvoiceDto,
  type PortalSessionPayload,
  type PortalRenewal,
  type RenewalConsent,
  type RenewalDecision,
} from '@crm-studio/shared';
import type { BillingStore } from './billing-store.js';
import type { CrmStore } from './crm-store.js';
import type { GatewayCredentials, PaymentGatewayRegistry } from './payment-gateways.js';
import type { PaymentRepository, StoredGatewayConfig, StoredPayment } from './payment-repo.js';
import type { RenewalAccount } from './subscriptions.js';
import { EngagementError } from './engagement-store.js';
import { todayIso } from './billing-helpers.js';

function conflict(message = 'Collection details changed. Refresh invoices and try again.'): never {
  throw new EngagementError(409, 'RENEWAL_CONFLICT', message);
}
function eligible(session: PortalSessionPayload) {
  return !session.impersonation && session.contact.isPrimary && session.contact.permissions.invoices;
}

function sourceMatches(p: StoredPayment, account: RenewalAccount, invoice: InvoiceDto | undefined, contact: { id: string; email: string }) {
  return (
    invoice?.recurringScheduleId === account.scheduleId &&
    invoice.status === 'paid' &&
    invoice.customerId === p.customerId &&
    p.provider === 'paystack' &&
    p.status === 'succeeded' &&
    p.metadata.unappliedCapture !== true &&
    !!p.providerTransactionId &&
    p.metadata.portalPayer === contact.id &&
    p.payerEmail.toLowerCase() === contact.email.toLowerCase() &&
    p.amountMinor === account.price.amountMinor &&
    p.currency === account.price.currency &&
    (!account.consent?.withdrawnAt || p.createdAt > account.consent.withdrawnAt)
  );
}

const reusableCard = z.object({
  status: z.literal('success'),
  reference: z.string(),
  currency: z.string(),
  id: z.union([z.string(), z.number()]),
  customer: z.object({ email: z.string().email() }),
  authorization: z.object({ channel: z.literal('card'), reusable: z.literal(true), authorization_code: z.string().regex(/^AUTH_[A-Za-z0-9]+$/) }),
});

export class RenewalCollection {
  constructor(
    private readonly billing: BillingStore,
    private readonly crm: CrmStore,
    private readonly repo: PaymentRepository,
    private readonly gateways: PaymentGatewayRegistry,
    private readonly credentials: (row: StoredGatewayConfig) => GatewayCredentials,
    private readonly enabled: boolean,
  ) {}

  private async gateway(ws: string) {
    if (!this.enabled) return null;
    const row = await this.repo.getGatewayRow(ws, 'paystack');
    return row?.enabled && row.ownerConfirmed && row.secretKeyEnc && row.publicKey && this.gateways.get('paystack').chargeAuthorization ? row : null;
  }

  async options(session: PortalSessionPayload, invoices: InvoiceDto[]): Promise<PortalRenewal[]> {
    if (!eligible(session)) return [];
    const ws = session.workspace.id,
      customerId = session.customer.id;
    const accounts = await this.billing.renewalAccounts(ws, customerId);
    if (!accounts.length) return [];
    const gateway = await this.gateway(ws);
    const sources = gateway ? await this.repo.listPayments(ws, { customerId, provider: 'paystack', status: 'succeeded' }) : [];
    const byId = new Map(invoices.map(i => [i.id, i]));
    const result: PortalRenewal[] = [];
    for (const account of accounts) {
      const { price, scheduleId, consent } = account;
      const { name, currency, amountMinor, intervalCount, frequency } = price;
      const details = { name, scheduleId, priceId: price.id, currency, amountMinor, intervalCount, frequency };
      if (consent && !consent.withdrawnAt) {
        result.push({ ...details, amountMinor: consent.amountMinor, currency: consent.currency, consentId: consent.id });
      } else if (account.active && session.contact.permissions.approvals && gateway) {
        const source = sources.find(p => p.metadata.mode === gateway.mode && sourceMatches(p, account, byId.get(p.invoiceId), session.contact));
        if (source) result.push({ ...details, paymentId: source.id, invoiceNumber: byId.get(source.invoiceId)!.invoiceNumber });
      }
    }
    return result;
  }

  // Obtain the code only in memory from a new server-to-server verification.
  private async verifyCard(row: StoredGatewayConfig, p: StoredPayment) {
    const adapter = this.gateways.get('paystack');
    if (
      p.metadata.mode !== row.mode ||
      !adapter.supportedCurrencies.includes(p.currency) ||
      (row.supportedCurrencies.length && !row.supportedCurrencies.includes(p.currency))
    )
      return null;
    const result = await adapter.verify(this.credentials(row), { reference: p.reference });
    const data = reusableCard.safeParse(result.raw?.data);
    if (
      !data.success ||
      result.status !== 'succeeded' ||
      result.amountMinor !== p.amountMinor ||
      data.data.currency !== p.currency ||
      data.data.reference !== p.reference ||
      String(data.data.id) !== p.providerTransactionId ||
      data.data.customer.email.toLowerCase() !== p.payerEmail.toLowerCase()
    )
      return null;
    return { email: data.data.customer.email, code: data.data.authorization.authorization_code };
  }

  async decide(session: PortalSessionPayload, scheduleId: string, input: RenewalDecision) {
    if (!eligible(session) || (input.action === 'authorize' && !session.contact.permissions.approvals))
      throw new EngagementError(403, 'FORBIDDEN', 'Only an authorized primary contact can manage automatic payments.');
    const ws = session.workspace.id,
      customerId = session.customer.id;
    const account = (await this.billing.renewalAccounts(ws, customerId)).find(a => a.scheduleId === scheduleId);
    if (!account) throw new EngagementError(404, 'NOT_FOUND', 'Subscription unavailable.');
    const { price, consent } = account;
    let next: RenewalConsent;
    if (input.action === 'withdraw') {
      if (!consent || consent.id !== input.consentId) conflict();
      if (consent.withdrawnAt) return;
      next = { ...consent, withdrawnAt: new Date().toISOString() };
    } else {
      if (
        !account.active ||
        (consent && !consent.withdrawnAt) ||
        price.id !== input.priceId ||
        price.amountMinor !== input.amountMinor ||
        price.currency !== input.currency
      )
        conflict();
      const row = await this.gateway(ws);
      const p = await this.repo.getPayment(ws, input.paymentId);
      if (
        !row ||
        !p ||
        p.customerId !== customerId ||
        !sourceMatches(p, account, (await this.billing.getInvoice(ws, p.invoiceId)) ?? undefined, session.contact)
      )
        conflict();
      const card = await this.verifyCard(row, p).catch(() => null);
      if (!card) conflict('Paystack could not verify a reusable card for this payment. Automatic payments remain off. You can still pay by invoice.');
      next = {
        id: randomUUID(),
        contactId: session.contact.id,
        paymentId: p.id,
        priceId: price.id,
        amountMinor: price.amountMinor,
        currency: price.currency,
        grantedAt: new Date().toISOString(),
      };
    }
    if (!(await this.billing.saveRenewalConsent(ws, customerId, scheduleId, consent, next))) conflict();
  }

  private async authorization(ws: string, invoice: InvoiceDto) {
    const row = await this.gateway(ws);
    if (!row || !openTerm(invoice) || !invoice.allowedPaymentMethods.includes('paystack')) return null;
    const account = (await this.billing.renewalAccounts(ws, invoice.customerId)).find(a => a.scheduleId === invoice.recurringScheduleId);
    const consent = account?.consent;
    if (
      !account?.active ||
      !consent ||
      consent.withdrawnAt ||
      consent.priceId !== account.price.id ||
      invoice.issueDate <= consent.grantedAt.slice(0, 10) ||
      invoice.currency !== consent.currency ||
      invoice.totalMinor !== consent.amountMinor ||
      invoice.balanceDueMinor !== consent.amountMinor
    )
      return null;
    const contact = (await this.crm.getContactAuthRecord(ws, consent.contactId))?.contact;
    const perms = normalizePortalPermissions(contact?.portalPermissions);
    if (!contact?.portalEnabled || !contact.isPrimary || contact.customerId !== invoice.customerId || !perms.invoices || !perms.approvals) return null;
    const p = await this.repo.getPayment(ws, consent.paymentId);
    if (!p || p.customerId !== invoice.customerId || !sourceMatches(p, account, (await this.billing.getInvoice(ws, p.invoiceId)) ?? undefined, contact))
      return null;
    return { row, p, consent };
  }

  async attempt(
    ws: string,
    invoice: InvoiceDto,
    history: StoredPayment[],
    reconcile: (reference: string) => ReturnType<import('./payment-service.js').PaymentService['verifyPublicOnlinePayment']>,
  ) {
    const attempts = history.filter(p => p.metadata.renewalAttempt).sort((a, b) => a.reference.localeCompare(b.reference));
    const day = overdueDays(invoice.dueDate, todayIso());
    const due = COLLECTION_DAYS[attempts.length];
    if (due === undefined || day < due || day > RENEWAL_GRACE_DAYS || history.some(p => !['failed', 'rejected'].includes(p.status))) return;
    const previous = attempts.at(-1);
    if (previous && (previous.status !== 'failed' || previous.paymentDate >= todayIso())) return;
    const auth = await this.authorization(ws, invoice);
    if (!auth) return;
    // A delayed success can supersede a recorded decline. Require fresh
    // failure evidence for that same reference before creating another.
    if (previous) {
      const latest = await reconcile(previous.reference);
      if (latest.payment.status !== 'failed') return latest;
    }
    const { row, p, consent } = auth;
    const adapter = this.gateways.get('paystack');
    const card = await this.verifyCard(row, p);
    if (!card || !adapter.chargeAuthorization) return;
    // The repository serializes by workspace and reference. Only the creator's
    // nonce can submit. A crash leaves a pending reference for verification.
    const nonce = randomUUID();
    const reference = 'REN-' + invoice.id + '-' + (attempts.length + 1);
    const claim = await this.repo.findOrCreateGatewayPayment({
      workspaceId: ws,
      customerId: invoice.customerId,
      invoiceId: invoice.id,
      provider: 'paystack',
      method: 'paystack',
      status: 'pending',
      reference,
      amountMinor: invoice.balanceDueMinor,
      currency: invoice.currency,
      paymentDate: todayIso(),
      payerName: p.payerName,
      payerEmail: card.email,
      metadata: { renewalAttempt: attempts.length + 1, nonce, consentId: consent.id, mode: row.mode, captureExchangeRateMicros: invoice.exchangeRateMicros },
    });
    if (claim.metadata.nonce !== nonce || claim.status !== 'pending') return;
    const current = await this.billing.getInvoice(ws, invoice.id);
    const others = await this.repo.listPayments(ws, { invoiceId: invoice.id });
    const checked = current && (await this.authorization(ws, current));
    if (
      !checked ||
      checked.consent.id !== consent.id ||
      checked.row.updatedAt !== row.updatedAt ||
      current?.pdfVersion !== invoice.pdfVersion ||
      others.some(other => other.id !== claim.id && !['failed', 'rejected'].includes(other.status))
    ) {
      await this.repo.updatePayment(ws, claim.id, { status: 'rejected', rejectionReason: 'Authorization or invoice changed before collection.' }, 'pending');
      return;
    }
    await adapter.chargeAuthorization(this.credentials(row), { ...card, reference, amountMinor: claim.amountMinor, currency: claim.currency });
  }
}

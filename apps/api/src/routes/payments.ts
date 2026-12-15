import { RestrictedBankError } from '../services/brokerage-bank.js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { documentToken, portalRender } from '../middleware/portal-documents.js';
import { FinanceConflict } from '@crm-studio/db';
import { runFinanceCommand, financeError } from '../services/finance-approvals.js';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { buildCustomerEmailMap, customerMatchesEmail, customerSearchTokens } from '../lib/customer-search.js';
import { applyListQuery, parseListQuery } from '../lib/pagination.js';
import {
  certificateSchema,
  editPaymentSchema,
  paymentCorrectionSchema,
  PAYMENT_PROVIDERS,
  approveOfflinePaymentSchema,
  createOfflinePaymentMethodSchema,
  hasPermission,
  initializeOnlinePaymentSchema,
  recordLumpSumPaymentSchema,
  recordManualPaymentSchema,
  refundPaymentSchema,
  reconcilePaymentRefundSchema,
  rejectOfflinePaymentSchema,
  reportOfflinePaymentSchema,
  updateOfflinePaymentMethodSchema,
  upsertPaymentGatewaySchema,
  verifyOnlinePaymentSchema,
  type PortalSessionPayload,
  type InvoiceDto,
  type PaymentDto,
  type PaymentProvider,
} from '@crm-studio/shared';
import type { Env } from '../config/env.js';
import { createRequireAuth, requireAnyPermission, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import type { CrmStore } from '../services/crm-store.js';
import { BillingError } from '../services/billing-store.js';
import type { NotificationService } from '../services/notification-service.js';
import { PaymentError, PaymentGatewayError, type PaymentService } from '../services/payment-service.js';
import type { PdfService } from '../services/pdf-service.js';
import type { WebhookDispatcher } from '../services/webhook-dispatcher.js';

function handlePaymentError(c: Context, err: unknown) {
  if (err instanceof RestrictedBankError) return c.json({ error: err.message }, 409);
  if (['tax_certificate_number', 'payments_ws_reference_uidx'].includes((err as { cause?: { constraint_name?: string } })?.cause?.constraint_name ?? ''))
    return c.json({ error: 'This reference has already been recorded' }, 409);
  if (err instanceof FinanceConflict) return financeError(c, err);
  if (err instanceof PaymentError || err instanceof PaymentGatewayError || err instanceof BillingError) {
    return c.json({ error: err.message, code: err.code }, err.status as 400 | 401 | 403 | 404 | 409 | 429 | 500 | 502 | 503);
  }
  if (err instanceof z.ZodError) {
    return c.json({ error: err.issues[0]?.message ?? 'Validation failed', code: 'VALIDATION_ERROR' }, 400);
  }
  console.error('[crm-studio/api] Unhandled Payment error:', err);
  return c.json({ error: 'Internal server error', code: 'INTERNAL_ERROR' }, 500);
}

function parseProvider(raw: string): PaymentProvider | null {
  return (PAYMENT_PROVIDERS as readonly string[]).includes(raw) ? (raw as PaymentProvider) : null;
}

async function emitOnlineSettlement(dispatcher: WebhookDispatcher, workspaceId: string, payment: PaymentDto, invoice: InvoiceDto) {
  await dispatcher.emit(workspaceId, 'payment.succeeded', {
    paymentId: payment.id,
    receiptNumber: payment.receiptNumber,
    invoiceId: payment.invoiceId,
    invoiceNumber: invoice.invoiceNumber,
    customerId: payment.customerId,
    amountMinor: payment.amountMinor,
    currency: payment.currency,
    provider: payment.provider,
    reference: payment.reference,
  });
  if (invoice.status === 'paid') {
    await dispatcher.emit(workspaceId, 'invoice.paid', {
      invoiceId: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      totalMinor: invoice.totalMinor,
      currency: invoice.currency,
    });
  } else if (invoice.status === 'partially_paid') {
    await dispatcher.emit(workspaceId, 'invoice.partially_paid', {
      invoiceId: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      amountPaidMinor: invoice.amountPaidMinor,
      balanceDueMinor: invoice.balanceDueMinor,
      currency: invoice.currency,
    });
  }
}

export function createPaymentWebhookRoutes(paymentService: PaymentService, env: Env, webhookDispatcher?: WebhookDispatcher) {
  const router = new Hono();

  router.post('/:provider', async c => {
    try {
      const provider = parseProvider(c.req.param('provider'));
      if (!provider) return c.json({ error: 'Unsupported payment provider' }, 404);
      const rawBody = await c.req.text();
      const headers: Record<string, string | undefined> = {
        'x-paystack-signature': c.req.header('x-paystack-signature'),
        'verif-hash': c.req.header('verif-hash'),
      };
      const { refundNotification, settlementNotification, ...result } = await paymentService.processGatewayWebhook(provider, rawBody, headers, env.APP_URL);
      if (settlementNotification && webhookDispatcher) {
        const { workspaceId, payment, invoice } = settlementNotification;
        await emitOnlineSettlement(webhookDispatcher, workspaceId, payment, invoice);
      }
      if (refundNotification && webhookDispatcher) {
        const { workspaceId, payment } = refundNotification;
        await webhookDispatcher.emit(workspaceId, 'payment.refunded', {
          paymentId: payment.id,
          invoiceId: payment.invoiceId,
          refundedMinor: payment.refundedMinor,
          amountMinor: payment.amountMinor,
          currency: payment.currency,
          status: payment.status,
        });
      }
      return c.json({ ok: true, ...result });
    } catch (err) {
      return handlePaymentError(c, err);
    }
  });

  return router;
}

export function createPublicPaymentRoutes(paymentService: PaymentService, pdfService: PdfService, env: Env, webhookDispatcher?: WebhookDispatcher) {
  const router = new Hono();

  router.post('/invoice/:token/pay/initialize', async c => {
    try {
      const body = initializeOnlinePaymentSchema.parse(await c.req.json());
      const portal = ((c as Context).get('portalDocument') as { session: PortalSessionPayload } | undefined)?.session;
      const payer = portal && !portal.impersonation && portal.contact.isPrimary && portal.contact.permissions.approvals ? portal.contact : undefined;
      const res = await paymentService.initializePublicOnlinePayment(documentToken(c), body, env.APP_URL, c.req.param('token'), payer?.id);
      return c.json(res, 201);
    } catch (err) {
      return handlePaymentError(c, err);
    }
  });

  router.post('/invoice/:token/pay/verify', async c => {
    try {
      const body = verifyOnlinePaymentSchema.parse(await c.req.json());
      const res = await paymentService.verifyPublicOnlinePayment(documentToken(c), body, env.APP_URL);
      if (webhookDispatcher && res.settledWorkspaceId) {
        await emitOnlineSettlement(webhookDispatcher, res.settledWorkspaceId, res.payment, res.invoice);
      }
      const {
        metadata: _metadata,
        unresolvedRefund: _unresolvedRefund,
        verifiedById: _verifiedById,
        notes: _notes,
        feeMinor: _merchantFee,
        webhookEventId: _eventId,
        ...payment
      } = res.payment;
      const { internalNotes: _internalNotes, liveTax: _liveTax, ...invoice } = res.invoice;
      return c.json({ payment, invoice, unappliedCapture: res.payment.metadata.unappliedCapture === true });
    } catch (err) {
      return handlePaymentError(c, err);
    }
  });

  router.post('/invoice/:token/pay/offline', async c => {
    try {
      const body = reportOfflinePaymentSchema.parse(await c.req.json());
      const res = await paymentService.reportPublicOfflinePayment(documentToken(c), body);
      if (webhookDispatcher) {
        const envp = await paymentService.getPublicReceiptRenderEnvelope(documentToken(c), res.payment.id, env.APP_URL);
        const wsId = envp?.workspaceId;
        if (wsId) {
          await webhookDispatcher.emit(wsId, 'payment.offline_submitted', {
            paymentId: res.payment.id,
            invoiceId: res.payment.invoiceId,
            customerId: res.payment.customerId,
            amountMinor: res.payment.amountMinor,
            currency: res.payment.currency,
            reference: res.payment.reference,
            payerName: res.payment.payerName,
          });
        }
      }
      return c.json(res, 201);
    } catch (err) {
      return handlePaymentError(c, err);
    }
  });

  router.get('/invoice/:token/payments/:paymentId/receipt', async c => {
    const payload = await paymentService.getPublicReceiptPayload(documentToken(c), c.req.param('paymentId'), env.APP_URL);
    if (!payload) return c.json({ error: 'Receipt not found' }, 404);
    return c.json(payload);
  });

  router.get('/invoice/:token/payments/:paymentId/receipt/html', async c => {
    const envp = await paymentService.getPublicReceiptRenderEnvelope(documentToken(c), c.req.param('paymentId'), env.APP_URL);
    if (!envp) return c.json({ error: 'Receipt not found' }, 404);
    return c.html(pdfService.renderReceiptHtml(portalRender(c, envp)));
  });

  router.get('/invoice/:token/payments/:paymentId/receipt/pdf', async c => {
    const envp = await paymentService.getPublicReceiptRenderEnvelope(documentToken(c), c.req.param('paymentId'), env.APP_URL);
    if (!envp) return c.json({ error: 'Receipt not found' }, 404);
    try {
      const { bytes, filename, cacheHit } = await pdfService.renderReceiptPdf(portalRender(c, envp));
      return new Response(Buffer.from(bytes), {
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-disposition': `inline; filename="${filename}"`,
          'x-pdf-cache': cacheHit ? 'HIT' : 'MISS',
        },
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'PDF engine unavailable', code: 'PDF_ENGINE_UNAVAILABLE' }, 503);
    }
  });

  return router;
}

export function createPaymentRoutes(
  authService: AuthService,
  paymentService: PaymentService,
  pdfService: PdfService,
  env: Env,
  notificationService?: NotificationService,
  webhookDispatcher?: WebhookDispatcher,
  crmStore?: CrmStore,
) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  const requireAuth = createRequireAuth(authService);

  router.use('*', requireAuth);

  // --- 4.1 Payment Gateway Configs ---

  router.get('/payments/gateways', requireAnyPermission('payments:read', 'workspace:manage'), async c => {
    const { workspace } = c.get('auth');
    const gateways = await paymentService.listGatewayConfigs(workspace.id, env.APP_URL);
    return c.json({ gateways });
  });

  router.put('/payments/gateways/:provider', requirePermission('workspace:manage'), async c => {
    try {
      const { workspace, user } = c.get('auth');
      if (c.get('actorType') !== 'user' || user.role.key !== 'owner') {
        return c.json({ error: 'An owner session is required to change payment gateway settings.' }, 403);
      }
      const provider = parseProvider(c.req.param('provider'));
      if (!provider) return c.json({ error: 'Unsupported payment provider' }, 400);
      const body = upsertPaymentGatewaySchema.parse(await c.req.json());
      const gateway = await paymentService.upsertGatewayConfig(workspace.id, provider, body, env.APP_URL);
      c.set('auditChange', { action: 'integration', resource: 'gateway', resourceId: gateway.id, after: { enabled: gateway.enabled, provider } });
      return c.json({ gateway });
    } catch (err) {
      return handlePaymentError(c, err);
    }
  });

  // --- 4.4 Offline Payment Accounts / Instructions ---

  router.get('/payments/offline-methods', async c => {
    const { workspace } = c.get('auth');
    const methods = await paymentService.listOfflineMethods(workspace.id, {
      currency: c.req.query('currency') || undefined,
      activeOnly: c.req.query('activeOnly') === '1',
    });
    return c.json({ methods });
  });

  router.post('/payments/offline-methods', requirePermission('workspace:manage'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = createOfflinePaymentMethodSchema.parse(await c.req.json());
      const method = await paymentService.createOfflineMethod(workspace.id, body);
      return c.json({ method }, 201);
    } catch (err) {
      return handlePaymentError(c, err);
    }
  });

  router.patch('/payments/offline-methods/:id', requirePermission('workspace:manage'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = updateOfflinePaymentMethodSchema.parse(await c.req.json());
      const method = await paymentService.updateOfflineMethod(workspace.id, c.req.param('id'), body);
      if (!method) return c.json({ error: 'Offline payment method not found' }, 404);
      return c.json({ method });
    } catch (err) {
      return handlePaymentError(c, err);
    }
  });

  router.delete('/payments/offline-methods/:id', requirePermission('workspace:manage'), async c => {
    try {
      const { workspace } = c.get('auth');
      const ok = await paymentService.deleteOfflineMethod(workspace.id, c.req.param('id'));
      if (!ok) return c.json({ error: 'Offline payment method not found' }, 404);
      return c.json({ ok: true });
    } catch (err) {
      return handlePaymentError(c, err);
    }
  });

  // --- Immutable Payments Ledger ---

  router.get('/payments', requirePermission('payments:read'), async c => {
    const { workspace } = c.get('auth');
    const q = (c.req.query('q') || c.req.query('search') || '').trim();
    const emailFilter = (c.req.query('email') || '').trim().toLowerCase();
    const needEmailMap = Boolean(q || emailFilter);
    const [allPayments, custEmailMap] = await Promise.all([
      paymentService.listPayments(workspace.id, {
        invoiceId: c.req.query('invoiceId') || undefined,
        customerId: c.req.query('customerId') || undefined,
        status: c.req.query('status') || undefined,
        provider: c.req.query('provider') || undefined,
      }),
      needEmailMap ? buildCustomerEmailMap(crmStore, workspace.id) : Promise.resolve(new Map()),
    ]);
    const all = emailFilter ? allPayments.filter(p => customerMatchesEmail(custEmailMap.get(p.customerId), emailFilter)) : allPayments;
    const dates = z.object({ from: z.iso.date().optional(), to: z.iso.date().optional() }).safeParse(c.req.query());
    if (!dates.success) return c.json({ error: 'Invalid payment date range' }, 400);
    const { from, to } = dates.data;
    if (from && to && from > to) return c.json({ error: 'Choose an end date on or after the start date.' }, 400);
    const { items, meta, matched } = applyListQuery(
      all.filter(p => (!from || p.paymentDate >= from) && (!to || p.paymentDate <= to)),
      parseListQuery(c),
      {
        searchFields: p => [
          p.receiptNumber,
          p.reference,
          p.providerTransactionId,
          p.customerName,
          p.invoiceNumber,
          p.provider,
          p.status,
          ...customerSearchTokens(custEmailMap, p.customerId),
        ],
        sortAccessors: {
          customerName: p => p.customerName,
          receiptNumber: p => p.receiptNumber ?? p.reference,
          paymentDate: p => p.paymentDate,
          createdAt: p => p.createdAt,
          amountMinor: p => p.amountMinor,
        },
      },
    );
    const totals = new Map<string, { currency: string; net: number; refunded: number }>();
    let online = 0,
      pending = 0;
    for (const p of matched) {
      if (p.status === 'pending_verification') pending++;
      if (!['succeeded', 'partially_refunded', 'refunded'].includes(p.status)) continue;
      const row = totals.get(p.currency) ?? { currency: p.currency, net: 0, refunded: 0 };
      row.net += p.amountMinor - p.refundedMinor;
      row.refunded += p.refundedMinor;
      if (!Number.isSafeInteger(row.net) || !Number.isSafeInteger(row.refunded))
        return c.json({ error: 'Narrow the date range to calculate totals safely.' }, 422);
      totals.set(p.currency, row);
      if (['paystack', 'flutterwave'].includes(p.provider)) online++;
    }
    return c.json({ payments: items, meta, metrics: { totals: [...totals.values()], pending, online } });
  });

  router.get('/payments/activity', requirePermission('payments:read'), async c => {
    const { workspace } = c.get('auth');
    const [activities, notifications] = await Promise.all([
      paymentService.listActivities(workspace.id, c.req.query('entityId') || undefined),
      paymentService.listNotifications(workspace.id),
    ]);
    return c.json({ activities, notifications });
  });

  router.post('/payments/:id/certificate', requirePermission('payments:write'), requirePermission('payments:read'), async c => {
    try {
      const { workspace, user } = c.get('auth');
      const { number, date } = certificateSchema.parse(await c.req.json());
      return c.json(await paymentService.certificate(workspace.id, z.string().uuid().parse(c.req.param('id')), user.id, number, date));
    } catch (err) {
      return handlePaymentError(c, err);
    }
  });
  for (const method of ['patch', 'delete'] as const) {
    router[method](
      '/payments/:id',
      requirePermission('payments:read'),
      requirePermission(method === 'patch' ? 'payments:edit' : 'payments:delete'),
      async c => {
        try {
          const { user, workspace } = c.get('auth');
          const input = (method === 'patch' ? editPaymentSchema : paymentCorrectionSchema).parse(await c.req.json().catch(() => null));
          const { deleted } = await paymentService.correctManualPayment(workspace.id, user.id, z.uuid().parse(c.req.param('id')), input);
          return c.json({ deleted });
        } catch (err) {
          return handlePaymentError(c, err);
        }
      },
    );
  }

  router.post('/payments/manual', requirePermission('payments:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = recordManualPaymentSchema.parse(await c.req.json());
      const res = await paymentService.recordManualPayment(workspace.id, user.id, { ...body, ledgerCurrency: workspace.defaultCurrency }, env.APP_URL);
      if (notificationService && res.payment.status === 'succeeded') {
        await notificationService.notifyPaymentReceipt(workspace.id, res.payment.id);
      }
      if (webhookDispatcher && res.payment.status === 'succeeded') {
        await webhookDispatcher.emit(workspace.id, 'payment.created', {
          paymentId: res.payment.id,
          receiptNumber: res.payment.receiptNumber,
          invoiceId: res.payment.invoiceId,
          customerId: res.payment.customerId,
          amountMinor: res.payment.amountMinor,
          currency: res.payment.currency,
          method: res.payment.method,
          reference: res.payment.reference,
        });
        await webhookDispatcher.emit(workspace.id, 'payment.succeeded', {
          paymentId: res.payment.id,
          receiptNumber: res.payment.receiptNumber,
          invoiceId: res.payment.invoiceId,
          invoiceNumber: res.invoice.invoiceNumber,
          customerId: res.payment.customerId,
          amountMinor: res.payment.amountMinor,
          currency: res.payment.currency,
        });
        if (res.invoice.status === 'paid') {
          await webhookDispatcher.emit(workspace.id, 'invoice.paid', {
            invoiceId: res.invoice.id,
            invoiceNumber: res.invoice.invoiceNumber,
            totalMinor: res.invoice.totalMinor,
            currency: res.invoice.currency,
          });
        } else if (res.invoice.status === 'partially_paid') {
          await webhookDispatcher.emit(workspace.id, 'invoice.partially_paid', {
            invoiceId: res.invoice.id,
            invoiceNumber: res.invoice.invoiceNumber,
            amountPaidMinor: res.invoice.amountPaidMinor,
            balanceDueMinor: res.invoice.balanceDueMinor,
            currency: res.invoice.currency,
          });
        }
      }
      return c.json(res, 201);
    } catch (err) {
      return handlePaymentError(c, err);
    }
  });

  router.post('/payments/lump-sum', requirePermission('payments:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = recordLumpSumPaymentSchema.parse(await c.req.json());
      const canIssueCredit = user.role.key === 'owner' || hasPermission(user.role.permissions, 'credit_notes:write');
      const res = await runFinanceCommand(c, body, () =>
        paymentService.recordLumpSumPayment(workspace.id, user.id, { ...body, ledgerCurrency: workspace.defaultCurrency }, env.APP_URL, canIssueCredit),
      );
      const deliveryFailed = () => console.warn('[crm-studio/payments] Post-settlement delivery failed for batch', res.batchId);
      for (let i = 0; i < res.payments.length; i++) {
        const pay = res.payments[i]!;
        const inv = res.invoices[i];
        if (notificationService && pay.status === 'succeeded') {
          await notificationService.notifyPaymentReceipt(workspace.id, pay.id).catch(deliveryFailed);
        }
        if (webhookDispatcher && pay.status === 'succeeded') {
          await webhookDispatcher
            .emit(workspace.id, 'payment.succeeded', {
              paymentId: pay.id,
              receiptNumber: pay.receiptNumber,
              invoiceId: pay.invoiceId,
              invoiceNumber: inv?.invoiceNumber,
              customerId: pay.customerId,
              amountMinor: pay.amountMinor,
              currency: pay.currency,
              batchId: res.batchId,
            })
            .catch(deliveryFailed);
          if (inv?.status === 'paid') {
            await webhookDispatcher
              .emit(workspace.id, 'invoice.paid', {
                invoiceId: inv.id,
                invoiceNumber: inv.invoiceNumber,
                totalMinor: inv.totalMinor,
                currency: inv.currency,
              })
              .catch(deliveryFailed);
          } else if (inv?.status === 'partially_paid') {
            await webhookDispatcher
              .emit(workspace.id, 'invoice.partially_paid', {
                invoiceId: inv.id,
                invoiceNumber: inv.invoiceNumber,
                amountPaidMinor: inv.amountPaidMinor,
                balanceDueMinor: inv.balanceDueMinor,
                currency: inv.currency,
              })
              .catch(deliveryFailed);
          }
        }
      }
      if (webhookDispatcher && res.overpaymentCreditNote) {
        await webhookDispatcher
          .emit(workspace.id, 'credit_note.created', {
            creditNoteId: res.overpaymentCreditNote.id,
            creditNoteNumber: res.overpaymentCreditNote.creditNoteNumber,
            customerId: res.overpaymentCreditNote.customerId,
            totalMinor: res.overpaymentCreditNote.totalMinor,
            currency: res.overpaymentCreditNote.currency,
          })
          .catch(deliveryFailed);
      }
      return c.json(res, 201);
    } catch (err) {
      return handlePaymentError(c, err);
    }
  });

  router.get('/payments/:id', requirePermission('payments:read'), async c => {
    const { workspace } = c.get('auth');
    const payment = await paymentService.getPayment(workspace.id, c.req.param('id'));
    if (!payment) return c.json({ error: 'Payment not found' }, 404);
    return c.json({ payment });
  });

  router.post('/payments/:id/approve', requirePermission('payments:approve'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = approveOfflinePaymentSchema.parse(await c.req.json().catch(() => ({})));
      const res = await paymentService.approveOfflinePayment(workspace.id, c.req.param('id'), user.id, body.notes, env.APP_URL);
      c.set('auditChange', { action: 'approval', resource: 'payment', resourceId: res.payment.id, after: { decision: 'approve' } });

      if (notificationService && res.payment.status === 'succeeded') {
        await notificationService.notifyPaymentReceipt(workspace.id, res.payment.id);
      }
      if (webhookDispatcher && res.payment.status === 'succeeded') {
        await webhookDispatcher.emit(workspace.id, 'payment.created', {
          paymentId: res.payment.id,
          receiptNumber: res.payment.receiptNumber,
          invoiceId: res.payment.invoiceId,
          customerId: res.payment.customerId,
          amountMinor: res.payment.amountMinor,
          currency: res.payment.currency,
          method: res.payment.method,
          reference: res.payment.reference,
        });
        await webhookDispatcher.emit(workspace.id, 'payment.succeeded', {
          paymentId: res.payment.id,
          receiptNumber: res.payment.receiptNumber,
          invoiceId: res.payment.invoiceId,
          invoiceNumber: res.invoice.invoiceNumber,
          customerId: res.payment.customerId,
          amountMinor: res.payment.amountMinor,
          currency: res.payment.currency,
        });
        if (res.invoice.status === 'paid') {
          await webhookDispatcher.emit(workspace.id, 'invoice.paid', {
            invoiceId: res.invoice.id,
            invoiceNumber: res.invoice.invoiceNumber,
            totalMinor: res.invoice.totalMinor,
            currency: res.invoice.currency,
          });
        } else if (res.invoice.status === 'partially_paid') {
          await webhookDispatcher.emit(workspace.id, 'invoice.partially_paid', {
            invoiceId: res.invoice.id,
            invoiceNumber: res.invoice.invoiceNumber,
            amountPaidMinor: res.invoice.amountPaidMinor,
            balanceDueMinor: res.invoice.balanceDueMinor,
            currency: res.invoice.currency,
          });
        }
      }
      return c.json(res);
    } catch (err) {
      return handlePaymentError(c, err);
    }
  });

  router.post('/payments/:id/reject', requirePermission('payments:approve'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = rejectOfflinePaymentSchema.parse(await c.req.json());
      const res = await paymentService.rejectOfflinePayment(workspace.id, c.req.param('id'), user.id, body.reason);
      c.set('auditChange', { action: 'approval', resource: 'payment', resourceId: res.payment.id, after: { decision: 'reject' } });

      await webhookDispatcher?.emit(workspace.id, 'payment.rejected', {
        paymentId: res.payment.id,
        invoiceId: res.payment.invoiceId,
        amountMinor: res.payment.amountMinor,
        currency: res.payment.currency,
        reason: body.reason,
      });
      return c.json(res);
    } catch (err) {
      return handlePaymentError(c, err);
    }
  });

  router.post('/payments/:id/refund', requirePermission('payments:refund'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = refundPaymentSchema.parse(await c.req.json().catch(() => ({})));
      const res = await runFinanceCommand(c, body, () => paymentService.refundPayment(workspace.id, c.req.param('id'), user.id, body, env.APP_URL));
      if (res.refundApplied)
        await webhookDispatcher?.emit(workspace.id, 'payment.refunded', {
          paymentId: res.payment.id,
          invoiceId: res.payment.invoiceId,
          refundedMinor: res.payment.refundedMinor,
          amountMinor: res.payment.amountMinor,
          currency: res.payment.currency,
          status: res.payment.status,
        });
      return c.json(res, res.refund.status === 'processed' || res.refund.status === 'failed' ? 200 : 202);
    } catch (err) {
      return handlePaymentError(c, err);
    }
  });

  router.post('/payments/:id/refund/reconcile', requirePermission('payments:refund'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = reconcilePaymentRefundSchema.parse(await c.req.json().catch(() => ({})));
      const res = await paymentService.reconcilePaymentRefund(workspace.id, c.req.param('id'), body.providerRefundId);
      if (res.refundApplied)
        await webhookDispatcher?.emit(workspace.id, 'payment.refunded', {
          paymentId: res.payment.id,
          invoiceId: res.payment.invoiceId,
          refundedMinor: res.payment.refundedMinor,
          amountMinor: res.payment.amountMinor,
          currency: res.payment.currency,
          status: res.payment.status,
        });
      return c.json(res);
    } catch (err) {
      return handlePaymentError(c, err);
    }
  });

  router.post('/payments/:id/refund/no-transfer', requirePermission('payments:refund'), async c => {
    const { user, workspace } = c.get('auth');
    if (c.get('actorType') !== 'user' || user.role.key !== 'owner') {
      return c.json({ error: 'Only the workspace owner can record a processor no-transfer decision.', code: 'FORBIDDEN' }, 403);
    }
    try {
      const body = z.object({ requestId: z.uuid(), processorCaseReference: z.string().trim().min(4).max(128) }).parse(await c.req.json());
      return c.json(await paymentService.recordRefundNoTransfer(workspace.id, c.req.param('id'), user.id, body.requestId, body.processorCaseReference));
    } catch (err) {
      return handlePaymentError(c, err);
    }
  });

  router.get('/payments/:id/proof', requirePermission('payments:read'), async c => {
    const { workspace } = c.get('auth');
    const file = await paymentService.getPaymentProofFile(workspace.id, c.req.param('id'));
    if (!file) return c.json({ error: 'Proof of payment file not found' }, 404);
    const safeMime = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf'].includes(file.mime.toLowerCase())
      ? file.mime
      : 'application/octet-stream';
    return new Response(Buffer.from(file.bytes), {
      status: 200,
      headers: {
        'content-type': safeMime,
        'content-disposition': `attachment; filename="${file.filename.replace(/"/g, '')}"`,
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox",
      },
    });
  });

  router.get('/payments/:id/receipt/html', requirePermission('payments:read'), async c => {
    const { workspace } = c.get('auth');
    const envp = await paymentService.getReceiptRenderEnvelope(workspace.id, c.req.param('id'), env.APP_URL);
    if (!envp) return c.json({ error: 'Receipt not found' }, 404);
    return c.html(pdfService.renderReceiptHtml(envp));
  });

  router.get('/payments/:id/receipt/pdf', requirePermission('payments:read'), async c => {
    const { workspace } = c.get('auth');
    const envp = await paymentService.getReceiptRenderEnvelope(workspace.id, c.req.param('id'), env.APP_URL);
    if (!envp) return c.json({ error: 'Receipt not found' }, 404);
    try {
      const { bytes, filename, cacheHit } = await pdfService.renderReceiptPdf(envp);
      return new Response(Buffer.from(bytes), {
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-disposition': `attachment; filename="${filename}"`,
          'x-pdf-cache': cacheHit ? 'HIT' : 'MISS',
        },
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'PDF engine unavailable', code: 'PDF_ENGINE_UNAVAILABLE' }, 503);
    }
  });

  return router;
}

export function renewalWorkerRoutes(service: PaymentService, env: Env, dispatcher: WebhookDispatcher) {
  const router = new Hono();
  router.post('/internal/renewals', async c => {
    const ts = c.req.header('x-crm-worker-ts') ?? '';
    const sig = c.req.header('x-crm-worker-sig') ?? '';
    const body = await c.req.text();
    const expected = createHmac('sha256', env.ENCRYPTION_KEY)
      .update('renewals:' + ts + ':' + body)
      .digest();
    if (!/^\d{13}$/.test(ts) || Math.abs(Date.now() - Number(ts)) > 60000 || !/^[0-9a-f]{64}$/.test(sig) || !timingSafeEqual(expected, Buffer.from(sig, 'hex')))
      return c.json({ error: 'Invalid worker credentials' }, 401);
    const input = z.strictObject({ workspaceId: z.uuid(), invoiceId: z.uuid() }).safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: 'Invalid renewal job' }, 400);
    try {
      const res = await service.recoverRenewal(input.data.workspaceId, input.data.invoiceId);
      if (res?.settledWorkspaceId) await emitOnlineSettlement(dispatcher, res.settledWorkspaceId, res.payment, res.invoice);
      return c.json({ ok: true });
    } catch {
      return c.json({ error: 'Renewal requires reconciliation.' }, 503);
    }
  });
  return router;
}

import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { applyListQuery, parseListQuery } from '../lib/pagination.js';
import {
  VALID_DOCUMENT_TYPES,
  acceptEstimateSchema,
  applyCreditNoteSchema,
  billingBrandingSchema,
  convertEstimateSchema,
  createCatalogItemSchema,
  createCreditNoteSchema,
  createDocumentCommentSchema,
  createEstimateSchema,
  createInvoiceSchema,
  createRecurringInvoiceSchema,
  createTaxRateSchema,
  declineEstimateSchema,
  formatDocumentNumber,
  previewNumberingSchema,
  refundCreditNoteSchema,
  updateCatalogItemSchema,
  updateEstimateSchema,
  updateInvoiceSchema,
  updateNumberingConfigSchema,
  updateRecurringInvoiceSchema,
  updateTaxRateSchema,
  upsertCurrencySchema,
  type BillingDocType,
  type DocumentType,
} from '@crm-studio/shared';
import type { Env } from '../config/env.js';
import { createRequireAuth, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import { BillingError, type BillingStore } from '../services/billing-store.js';
import type { NotificationService } from '../services/notification-service.js';
import type { PaymentService } from '../services/payment-service.js';
import type { PdfService } from '../services/pdf-service.js';
import type { WebhookDispatcher } from '../services/webhook-dispatcher.js';

function handleBillingError(c: Context, err: unknown) {
  if (err instanceof BillingError) {
    return c.json({ error: err.message, code: err.code }, err.status as 400 | 404 | 409 | 500);
  }
  if (err instanceof z.ZodError) {
    return c.json({ error: err.issues[0]?.message ?? 'Validation failed', code: 'VALIDATION_ERROR' }, 400);
  }
  console.error('[crm-studio/api] Unhandled Billing error:', err);
  return c.json({ error: 'Internal server error', code: 'INTERNAL_ERROR' }, 500);
}

function parsePublicDocType(raw: string): BillingDocType | null {
  if (raw === 'invoice') return 'invoice';
  if (raw === 'estimate') return 'estimate';
  if (raw === 'credit-note' || raw === 'credit_note') return 'credit_note';
  return null;
}

export function createPublicBillingRoutes(
  billingStore: BillingStore,
  pdfService: PdfService,
  env: Env,
  paymentService?: PaymentService,
  webhookDispatcher?: WebhookDispatcher,
) {
  const router = new Hono();

  // Branded Public Invoice JSON
  router.get('/invoice/:token', async c => {
    const token = c.req.param('token');
    const track = c.req.query('track') !== '0';
    const payload = await billingStore.getPublicInvoice(token, env.APP_URL, track);
    if (!payload) return c.json({ error: 'Invoice not found' }, 404);
    if (paymentService) {
      const ref = await billingStore.getInvoiceByPublicToken(token);
      if (ref) {
        const [paymentOptions, payments] = await Promise.all([
          paymentService.getPublicInvoicePaymentOptions(ref.workspaceId, payload.invoice),
          paymentService.listPublicInvoicePayments(ref.workspaceId, payload.invoice.id, token, env.APP_URL),
        ]);
        payload.paymentOptions = paymentOptions;
        payload.payments = payments;
      }
    }
    return c.json(payload);
  });

  // Branded Public Estimate JSON
  router.get('/estimate/:token', async c => {
    const track = c.req.query('track') !== '0';
    const payload = await billingStore.getPublicEstimate(c.req.param('token'), env.APP_URL, track);
    if (!payload) return c.json({ error: 'Estimate not found' }, 404);
    return c.json(payload);
  });

  // Client Accept Estimate (with optional add-on toggles, e-signature, IP/UA audit, optional auto-convert)
  router.post('/estimate/:token/accept', async c => {
    try {
      const body = acceptEstimateSchema.parse(await c.req.json());
      const ip = c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || c.req.header('x-real-ip') || '127.0.0.1';
      const userAgent = c.req.header('user-agent') || '';
      const result = await billingStore.acceptPublicEstimate(c.req.param('token'), {
        ...body,
        ipAddress: ip,
        userAgent,
      });
      if (!result) return c.json({ error: 'Estimate not found' }, 404);
      if (webhookDispatcher) {
        const wsRef = await billingStore.getPublicDocumentRenderEnvelope('estimate', c.req.param('token'), env.APP_URL);
        if (wsRef?.workspaceId) {
          await webhookDispatcher.emit(wsRef.workspaceId, 'estimate.accepted', {
            estimateId: result.estimate.id,
            estimateNumber: result.estimate.estimateNumber,
            convertedInvoiceId: result.convertedInvoice?.id ?? null,
          });
        }
      }
      return c.json(result);
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  // Client Decline Estimate
  router.post('/estimate/:token/decline', async c => {
    try {
      const body = declineEstimateSchema.parse(await c.req.json());
      const estimate = await billingStore.declinePublicEstimate(c.req.param('token'), body.reason);
      if (!estimate) return c.json({ error: 'Estimate not found' }, 404);
      return c.json({ estimate });
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  // Branded Public Credit Note JSON
  router.get('/credit-note/:token', async c => {
    const track = c.req.query('track') !== '0';
    const payload = await billingStore.getPublicCreditNote(c.req.param('token'), env.APP_URL, track);
    if (!payload) return c.json({ error: 'Credit note not found' }, 404);
    return c.json(payload);
  });

  // Public Client Comments on any document
  router.post('/:type/:token/comments', async c => {
    try {
      const docType = parsePublicDocType(c.req.param('type'));
      if (!docType) return c.json({ error: 'Invalid document type' }, 400);
      const body = createDocumentCommentSchema.parse(await c.req.json());
      const comment = await billingStore.addPublicDocumentComment(docType, c.req.param('token'), body);
      if (!comment) return c.json({ error: 'Document not found' }, 404);
      return c.json({ comment }, 201);
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  // Print-ready HTML preview (works standalone and as print fallback)
  router.get('/:type/:token/html', async c => {
    const docType = parsePublicDocType(c.req.param('type'));
    if (!docType) return c.json({ error: 'Invalid document type' }, 400);
    const envelope = await billingStore.getPublicDocumentRenderEnvelope(docType, c.req.param('token'), env.APP_URL);
    if (!envelope) return c.json({ error: 'Document not found' }, 404);
    const html = pdfService.renderHtml(envelope);
    return c.html(html);
  });

  // Gotenberg Cached PDF Download
  router.get('/:type/:token/pdf', async c => {
    const docType = parsePublicDocType(c.req.param('type'));
    if (!docType) return c.json({ error: 'Invalid document type' }, 400);
    const envelope = await billingStore.getPublicDocumentRenderEnvelope(docType, c.req.param('token'), env.APP_URL);
    if (!envelope) return c.json({ error: 'Document not found' }, 404);
    try {
      const { bytes, filename, cacheHit } = await pdfService.renderPdf(envelope);
      return new Response(Buffer.from(bytes), {
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-disposition': `inline; filename="${filename}"`,
          'x-pdf-cache': cacheHit ? 'HIT' : 'MISS',
        },
      });
    } catch (err) {
      return c.json(
        {
          error: err instanceof Error ? err.message : 'PDF rendering engine unavailable',
          code: 'PDF_ENGINE_UNAVAILABLE',
        },
        503,
      );
    }
  });

  return router;
}

export function createBillingRoutes(
  authService: AuthService,
  billingStore: BillingStore,
  pdfService: PdfService,
  env: Env,
  paymentService?: PaymentService,
  notificationService?: NotificationService,
  webhookDispatcher?: WebhookDispatcher,
) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  const requireAuth = createRequireAuth(authService);

  router.use('*', requireAuth);

  // --- 3.1 Document Numbering & PDF Branding ---

  router.get('/billing/numbering', async c => {
    const { workspace } = c.get('auth');
    const [configs, branding] = await Promise.all([billingStore.listNumberingConfigs(workspace.id), billingStore.getBillingBranding(workspace.id)]);
    return c.json({ configs, branding });
  });

  router.patch('/billing/numbering/:documentType', requirePermission('workspace:manage'), async c => {
    try {
      const { workspace } = c.get('auth');
      const docType = c.req.param('documentType');
      if (!VALID_DOCUMENT_TYPES.has(docType)) return c.json({ error: 'Invalid document type' }, 400);
      const body = updateNumberingConfigSchema.parse(await c.req.json());
      const config = await billingStore.updateNumberingConfig(workspace.id, docType as DocumentType, body);
      return c.json({ config });
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.post('/billing/numbering/preview', async c => {
    try {
      const body = previewNumberingSchema.parse(await c.req.json());
      const preview = formatDocumentNumber(
        {
          mode: body.mode,
          prefix: body.prefix,
          suffix: body.suffix,
          padding: body.padding,
          randomLength: body.randomLength,
          customPattern: body.customPattern,
        },
        { sequenceNumber: body.sequenceNumber, clientCode: body.clientCode },
      );
      return c.json({ preview });
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.get('/billing/branding', async c => {
    const { workspace } = c.get('auth');
    return c.json({ branding: await billingStore.getBillingBranding(workspace.id) });
  });

  router.patch('/billing/branding', requirePermission('workspace:manage'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = billingBrandingSchema.partial().parse(await c.req.json());
      const branding = await billingStore.updateBillingBranding(workspace.id, body);
      return c.json({ branding });
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  // --- 3.2 Tax Rates, Currencies & Catalog Items ---

  router.get('/billing/taxes', async c => {
    const { workspace } = c.get('auth');
    return c.json({ taxes: await billingStore.listTaxRates(workspace.id) });
  });

  router.post('/billing/taxes', requirePermission('invoices:write'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = createTaxRateSchema.parse(await c.req.json());
      return c.json({ tax: await billingStore.createTaxRate(workspace.id, body) }, 201);
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.patch('/billing/taxes/:id', requirePermission('invoices:write'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = updateTaxRateSchema.parse(await c.req.json());
      const tax = await billingStore.updateTaxRate(workspace.id, c.req.param('id'), body);
      if (!tax) return c.json({ error: 'Tax rate not found' }, 404);
      return c.json({ tax });
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.delete('/billing/taxes/:id', requirePermission('invoices:write'), async c => {
    const { workspace } = c.get('auth');
    const ok = await billingStore.deleteTaxRate(workspace.id, c.req.param('id'));
    if (!ok) return c.json({ error: 'Tax rate not found' }, 404);
    return c.json({ ok: true });
  });

  router.get('/billing/currencies', async c => {
    const { workspace } = c.get('auth');
    return c.json({ currencies: await billingStore.listCurrencies(workspace.id) });
  });

  router.put('/billing/currencies', requirePermission('workspace:manage'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = upsertCurrencySchema.parse(await c.req.json());
      return c.json({ currency: await billingStore.upsertCurrency(workspace.id, body) });
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.delete('/billing/currencies/:code', requirePermission('workspace:manage'), async c => {
    try {
      const { workspace } = c.get('auth');
      const ok = await billingStore.deleteCurrency(workspace.id, c.req.param('code'));
      if (!ok) return c.json({ error: 'Currency not found' }, 404);
      return c.json({ ok: true });
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.get('/billing/catalog', async c => {
    const { workspace } = c.get('auth');
    return c.json({ items: await billingStore.listCatalogItems(workspace.id) });
  });

  router.post('/billing/catalog', requirePermission('invoices:write'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = createCatalogItemSchema.parse(await c.req.json());
      return c.json({ item: await billingStore.createCatalogItem(workspace.id, body) }, 201);
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.patch('/billing/catalog/:id', requirePermission('invoices:write'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = updateCatalogItemSchema.parse(await c.req.json());
      const item = await billingStore.updateCatalogItem(workspace.id, c.req.param('id'), body);
      if (!item) return c.json({ error: 'Catalog item not found' }, 404);
      return c.json({ item });
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.delete('/billing/catalog/:id', requirePermission('invoices:write'), async c => {
    const { workspace } = c.get('auth');
    const ok = await billingStore.deleteCatalogItem(workspace.id, c.req.param('id'));
    if (!ok) return c.json({ error: 'Catalog item not found' }, 404);
    return c.json({ ok: true });
  });

  // --- 3.3 Invoices & Recurring Billing ---

  router.get('/invoices', requirePermission('invoices:read'), async c => {
    const { workspace } = c.get('auth');
    const all = await billingStore.listInvoices(workspace.id, {
      customerId: c.req.query('customerId') || undefined,
      projectId: c.req.query('projectId') || undefined,
      status: c.req.query('status') || undefined,
    });
    const { items, meta } = applyListQuery(all, parseListQuery(c), {
      searchFields: i => [i.invoiceNumber, i.customerName, i.status, i.currency, i.notes],
      sortAccessors: {
        issueDate: i => i.issueDate,
        dueDate: i => i.dueDate,
        totalMinor: i => i.totalMinor,
        balanceDueMinor: i => i.balanceDueMinor,
        invoiceNumber: i => i.invoiceNumber,
      },
    });
    return c.json({ invoices: items, meta });
  });

  router.get('/invoices/:id', requirePermission('invoices:read'), async c => {
    const { workspace } = c.get('auth');
    const id = c.req.param('id');
    const invoice = await billingStore.getInvoice(workspace.id, id);
    if (!invoice) return c.json({ error: 'Invoice not found' }, 404);
    const [allocations, comments, reminders, payments] = await Promise.all([
      billingStore.listInvoiceAllocations(workspace.id, id),
      billingStore.listDocumentComments(workspace.id, 'invoice', id),
      billingStore.listReminders(workspace.id, id),
      paymentService ? paymentService.listPayments(workspace.id, { invoiceId: id }) : Promise.resolve([]),
    ]);
    return c.json({ invoice, allocations, comments, reminders, payments });
  });

  router.post('/invoices', requirePermission('invoices:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = createInvoiceSchema.parse(await c.req.json());
      const invoice = await billingStore.createInvoice(workspace.id, user.id, body);
      await webhookDispatcher?.emit(workspace.id, 'invoice.created', {
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        totalMinor: invoice.totalMinor,
        currency: invoice.currency,
      });
      return c.json({ invoice }, 201);
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.patch('/invoices/:id', requirePermission('invoices:write'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = updateInvoiceSchema.parse(await c.req.json());
      const invoice = await billingStore.updateInvoice(workspace.id, c.req.param('id'), body);
      if (!invoice) return c.json({ error: 'Invoice not found' }, 404);
      return c.json({ invoice });
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.post('/invoices/:id/send', requirePermission('invoices:send'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const invoice = await billingStore.sendInvoice(workspace.id, c.req.param('id'), user.id);
      if (!invoice) return c.json({ error: 'Invoice not found' }, 404);
      const deliveries = notificationService ? await notificationService.notifyInvoice(workspace.id, invoice.id) : [];
      return c.json({ invoice, deliveries });
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.post('/invoices/:id/void', requirePermission('invoices:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const invoice = await billingStore.voidInvoice(workspace.id, c.req.param('id'), user.id);
      if (!invoice) return c.json({ error: 'Invoice not found' }, 404);
      return c.json({ invoice });
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.post('/invoices/:id/duplicate', requirePermission('invoices:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const invoice = await billingStore.duplicateInvoice(workspace.id, c.req.param('id'), user.id);
      if (!invoice) return c.json({ error: 'Invoice not found' }, 404);
      return c.json({ invoice }, 201);
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.get('/billing/recurring', requirePermission('invoices:read'), async c => {
    const { workspace } = c.get('auth');
    return c.json({ schedules: await billingStore.listRecurringInvoices(workspace.id) });
  });

  router.post('/billing/recurring', requirePermission('invoices:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = createRecurringInvoiceSchema.parse(await c.req.json());
      const schedule = await billingStore.createRecurringInvoice(workspace.id, user.id, body);
      return c.json({ schedule }, 201);
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.patch('/billing/recurring/:id', requirePermission('invoices:write'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = updateRecurringInvoiceSchema.parse(await c.req.json());
      const schedule = await billingStore.updateRecurringInvoice(workspace.id, c.req.param('id'), body);
      if (!schedule) return c.json({ error: 'Recurring schedule not found' }, 404);
      return c.json({ schedule });
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.delete('/billing/recurring/:id', requirePermission('invoices:write'), async c => {
    const { workspace } = c.get('auth');
    const ok = await billingStore.deleteRecurringInvoice(workspace.id, c.req.param('id'));
    if (!ok) return c.json({ error: 'Recurring schedule not found' }, 404);
    return c.json({ ok: true });
  });

  router.post('/billing/recurring/run-due', requirePermission('invoices:write'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = (await c.req.json().catch(() => ({}))) as { asOfDate?: string };
      const res = await billingStore.runDueRecurringInvoices(workspace.id, body.asOfDate);
      return c.json(res);
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.post('/billing/invoices/check-overdue', requirePermission('invoices:write'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = (await c.req.json().catch(() => ({}))) as { asOfDate?: string };
      const res = await billingStore.checkOverdueInvoices(workspace.id, body.asOfDate);
      if (notificationService && res.reminders.length > 0) {
        for (const rem of res.reminders) {
          await notificationService.notifyInvoice(workspace.id, rem.invoiceId, {
            eventType: 'invoice.overdue',
            daysOverdue: rem.daysOffset,
          });
        }
      }
      return c.json(res);
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.get('/billing/reminders', requirePermission('invoices:read'), async c => {
    const { workspace } = c.get('auth');
    return c.json({ reminders: await billingStore.listReminders(workspace.id, c.req.query('invoiceId') || undefined) });
  });

  // --- 3.4 Estimates ---

  router.get('/estimates', requirePermission('estimates:read'), async c => {
    const { workspace } = c.get('auth');
    const all = await billingStore.listEstimates(workspace.id, {
      customerId: c.req.query('customerId') || undefined,
      status: c.req.query('status') || undefined,
    });
    const { items, meta } = applyListQuery(all, parseListQuery(c), {
      searchFields: e => [e.estimateNumber, e.customerName, e.status, e.notes],
      sortAccessors: {
        issueDate: e => e.issueDate,
        expiryDate: e => e.expiryDate,
        totalMinor: e => e.totalMinor,
      },
    });
    return c.json({ estimates: items, meta });
  });

  router.get('/estimates/:id', requirePermission('estimates:read'), async c => {
    const { workspace } = c.get('auth');
    const id = c.req.param('id');
    const estimate = await billingStore.getEstimate(workspace.id, id);
    if (!estimate) return c.json({ error: 'Estimate not found' }, 404);
    const comments = await billingStore.listDocumentComments(workspace.id, 'estimate', id);
    return c.json({ estimate, comments });
  });

  router.post('/estimates', requirePermission('estimates:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = createEstimateSchema.parse(await c.req.json());
      const estimate = await billingStore.createEstimate(workspace.id, user.id, body);
      return c.json({ estimate }, 201);
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.patch('/estimates/:id', requirePermission('estimates:write'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = updateEstimateSchema.parse(await c.req.json());
      const estimate = await billingStore.updateEstimate(workspace.id, c.req.param('id'), body);
      if (!estimate) return c.json({ error: 'Estimate not found' }, 404);
      return c.json({ estimate });
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.post('/estimates/:id/send', requirePermission('estimates:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const estimate = await billingStore.sendEstimate(workspace.id, c.req.param('id'), user.id);
      if (!estimate) return c.json({ error: 'Estimate not found' }, 404);
      const deliveries = notificationService ? await notificationService.notifyEstimate(workspace.id, estimate.id) : [];
      return c.json({ estimate, deliveries });
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.post('/estimates/:id/convert', requirePermission('invoices:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = convertEstimateSchema.parse(await c.req.json().catch(() => ({})));
      const res = await billingStore.convertEstimateToInvoice(workspace.id, c.req.param('id'), user.id, body);
      return c.json(res, 201);
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  // --- 3.5 Credit Notes ---

  router.get('/credit-notes', requirePermission('credit_notes:read'), async c => {
    const { workspace } = c.get('auth');
    const all = await billingStore.listCreditNotes(workspace.id, {
      customerId: c.req.query('customerId') || undefined,
      status: c.req.query('status') || undefined,
    });
    const { items, meta } = applyListQuery(all, parseListQuery(c), {
      searchFields: cn => [cn.creditNoteNumber, cn.customerName, cn.status, cn.notes],
      sortAccessors: {
        issueDate: cn => cn.issueDate,
        totalMinor: cn => cn.totalMinor,
      },
    });
    return c.json({ creditNotes: items, meta });
  });

  router.get('/credit-notes/:id', requirePermission('credit_notes:read'), async c => {
    const { workspace } = c.get('auth');
    const id = c.req.param('id');
    const creditNote = await billingStore.getCreditNote(workspace.id, id);
    if (!creditNote) return c.json({ error: 'Credit note not found' }, 404);
    const comments = await billingStore.listDocumentComments(workspace.id, 'credit_note', id);
    return c.json({ creditNote, comments });
  });

  router.post('/credit-notes', requirePermission('credit_notes:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = createCreditNoteSchema.parse(await c.req.json());
      const creditNote = await billingStore.createCreditNote(workspace.id, user.id, body);
      return c.json({ creditNote }, 201);
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.post('/credit-notes/:id/send', requirePermission('credit_notes:write'), async c => {
    try {
      const { workspace } = c.get('auth');
      const creditNote = await billingStore.getCreditNote(workspace.id, c.req.param('id'));
      if (!creditNote) return c.json({ error: 'Credit note not found' }, 404);
      const deliveries = notificationService ? await notificationService.notifyCreditNote(workspace.id, creditNote.id) : [];
      return c.json({ creditNote, deliveries });
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.post('/credit-notes/:id/void', requirePermission('credit_notes:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const creditNote = await billingStore.voidCreditNote(workspace.id, c.req.param('id'), user.id);
      if (!creditNote) return c.json({ error: 'Credit note not found' }, 404);
      return c.json({ creditNote });
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.post('/credit-notes/:id/apply', requirePermission('credit_notes:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = applyCreditNoteSchema.parse(await c.req.json());
      const res = await billingStore.applyCreditNoteToInvoice(workspace.id, c.req.param('id'), user.id, body);
      return c.json(res, 201);
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.post('/credit-notes/:id/refund', requirePermission('credit_notes:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = refundCreditNoteSchema.parse(await c.req.json());
      const res = await billingStore.refundCreditNote(workspace.id, c.req.param('id'), user.id, body);
      return c.json(res, 201);
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  // --- Authenticated PDF & HTML Downloads ---

  router.get('/billing/documents/:type/:id/html', async c => {
    const { workspace } = c.get('auth');
    const docType = parsePublicDocType(c.req.param('type'));
    if (!docType) return c.json({ error: 'Invalid document type' }, 400);
    const envelope = await billingStore.getPrivateDocumentRenderEnvelope(workspace.id, docType, c.req.param('id'), env.APP_URL);
    if (!envelope) return c.json({ error: 'Document not found' }, 404);
    return c.html(pdfService.renderHtml(envelope));
  });

  router.get('/billing/documents/:type/:id/pdf', async c => {
    const { workspace } = c.get('auth');
    const docType = parsePublicDocType(c.req.param('type'));
    if (!docType) return c.json({ error: 'Invalid document type' }, 400);
    const envelope = await billingStore.getPrivateDocumentRenderEnvelope(workspace.id, docType, c.req.param('id'), env.APP_URL);
    if (!envelope) return c.json({ error: 'Document not found' }, 404);
    try {
      const { bytes, filename, cacheHit } = await pdfService.renderPdf(envelope);
      return new Response(Buffer.from(bytes), {
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-disposition': `attachment; filename="${filename}"`,
          'x-pdf-cache': cacheHit ? 'HIT' : 'MISS',
        },
      });
    } catch (err) {
      return c.json(
        {
          error: err instanceof Error ? err.message : 'PDF rendering engine unavailable',
          code: 'PDF_ENGINE_UNAVAILABLE',
        },
        503,
      );
    }
  });

  return router;
}

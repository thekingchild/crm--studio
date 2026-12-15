import { localDay } from '@crm-studio/shared';
import { brandImageType, cleanIntroduction, uploadedBrandImage } from '../services/site-branding.js';
import type { EngagementStore } from '../services/engagement-store.js';
import {
  portalOffersSchema,
  subscriptionChangeSchema,
  acceptSubscriptionChangeSchema,
  publishPriceSchema,
  subscriptionSchema,
  activateSubscriptionSchema,
} from '@crm-studio/shared';
import { documentToken, portalRender } from '../middleware/portal-documents.js';
import type { TaxReviews } from '../services/tax-review.js';
import { AccountingError } from '../services/accounting-service.js';
import { taxInvoiceSchema, taxCreditSchema, liveInvoiceTax, liveCreditTax, withholdingFor } from '@crm-studio/shared';
import { FinanceConflict } from '@crm-studio/db';
import { runFinanceCommand, financeError } from '../services/finance-approvals.js';
import { randomUUID } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { renderBillingDocumentHtml } from '@crm-studio/pdf-templates';
import { applyListQuery, parseListQuery } from '../lib/pagination.js';
import {
  PDF_TEMPLATES,
  VALID_DOCUMENT_TYPES,
  acceptEstimateSchema,
  applyCreditNoteSchema,
  billingBrandingSchema,
  bulkEstimateActionSchema,
  bulkInvoiceActionSchema,
  partialSchema,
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
  hasPermission,
  previewNumberingSchema,
  refundCreditNoteSchema,
  sendDocumentOptionsSchema,
  updateCatalogItemSchema,
  updateCreditNoteSchema,
  updateEstimateSchema,
  updateInvoiceSchema,
  updateNumberingConfigSchema,
  updateRecurringInvoiceSchema,
  updateTaxRateSchema,
  upsertCurrencySchema,
  type BillingDocType,
  type BulkActionResultDto,
  type DocumentType,
  type PdfTemplateKey,
} from '@crm-studio/shared';
import type { Env } from '../config/env.js';
import { createRequireAuth, requireAnyPermission, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import { BillingError, type BillingStore } from '../services/billing-store.js';
import { buildCustomerEmailMap, customerMatchesEmail, customerSearchTokens } from '../lib/customer-search.js';
import type { CrmStore } from '../services/crm-store.js';
import type { NotificationService } from '../services/notification-service.js';
import type { PaymentService } from '../services/payment-service.js';
import type { PdfService } from '../services/pdf-service.js';
import type { StatementService } from '../services/statement-service.js';
import type { StorageService } from '../services/storage-service.js';
import type { WebhookDispatcher } from '../services/webhook-dispatcher.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATEMENT_HTML_CSP = "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self' https: data:; frame-ancestors 'self'";

function handleBillingError(c: Context, err: unknown) {
  if (err instanceof AccountingError) return c.json({ error: err.message }, err.status);
  if ((err as { cause?: { constraint_name?: string } })?.cause?.constraint_name?.startsWith('tax_'))
    return c.json({ error: 'A matching tax document already exists.' }, 409);
  if (err instanceof FinanceConflict) return financeError(c, err);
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
  storageService?: StorageService,
) {
  const router = new Hono();

  // CSP-safe same-origin print toolbar script (works under strict script-src 'self' with zero inline JS)
  router.get('/print-toolbar.js', () => {
    const js = `(function(){
  document.addEventListener('click', function(e){
    var el = e.target && e.target.closest ? e.target.closest('[data-print-trigger]') : null;
    if (el) { e.preventDefault(); window.print(); }
  });
  try {
    var params = new URLSearchParams(window.location.search);
    if (params.get('autoprint') === '1') {
      window.addEventListener('load', function(){ setTimeout(function(){ window.print(); }, 250); });
    }
  } catch (_) {}
})();`;
    return new Response(js, {
      status: 200,
      headers: {
        'content-type': 'application/javascript; charset=utf-8',
        'cache-control': 'public, max-age=86400',
      },
    });
  });

  // Publicly serve uploaded workspace logos for public documents, portal, and print views
  router.get('/logos/:workspaceId/:filename', async c => {
    if (!storageService) return c.json({ error: 'Storage unavailable' }, 404);
    const wsId = c.req.param('workspaceId').replace(/[^a-zA-Z0-9-]/g, '');
    const file = c.req.param('filename').replace(/[^a-zA-Z0-9._-]/g, '');
    if (!wsId || !file) return c.json({ error: 'Invalid logo path' }, 400);
    const bytes = await storageService.getObject(`logos/${wsId}/${file}`);
    if (!bytes) return c.json({ error: 'Logo not found' }, 404);
    const ext = file.split('.').pop()?.toLowerCase() ?? 'png';
    if (ext === 'svg') {
      return new Response(Buffer.from(bytes), {
        status: 200,
        headers: {
          'content-type': 'application/octet-stream',
          'content-disposition': `attachment; filename="${file}"`,
          'cache-control': 'public, max-age=31536000, immutable',
          'x-content-type-options': 'nosniff',
          'content-security-policy': "default-src 'none'; sandbox",
        },
      });
    }
    const contentType = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png';
    return new Response(Buffer.from(bytes), {
      status: 200,
      headers: {
        'content-type': contentType,
        'cache-control': 'public, max-age=31536000, immutable',
        'x-content-type-options': 'nosniff',
      },
    });
  });

  // Branded Public Invoice JSON
  router.get('/invoice/:token', async c => {
    const token = documentToken(c);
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
    return c.json({ ...payload, invoice: { ...payload.invoice, liveTax: undefined, internalNotes: '' } });
  });

  // Branded Public Estimate JSON
  router.get('/estimate/:token', async c => {
    const track = c.req.query('track') !== '0';
    const payload = await billingStore.getPublicEstimate(documentToken(c), env.APP_URL, track);
    if (!payload) return c.json({ error: 'Estimate not found' }, 404);
    return c.json({ ...payload, estimate: { ...payload.estimate, internalNotes: '' } });
  });

  // Client Accept Estimate (with optional add-on toggles, e-signature, IP/UA audit, optional auto-convert)
  router.post('/estimate/:token/accept', async c => {
    try {
      const body = acceptEstimateSchema.parse(await c.req.json());
      const ip = c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || c.req.header('x-real-ip') || '127.0.0.1';
      const userAgent = c.req.header('user-agent') || '';
      const result = await billingStore.acceptPublicEstimate(documentToken(c), {
        ...body,
        ipAddress: ip,
        userAgent,
      });
      if (!result) return c.json({ error: 'Estimate not found' }, 404);
      if (webhookDispatcher) {
        const wsRef = await billingStore.getPublicDocumentRenderEnvelope('estimate', documentToken(c), env.APP_URL);
        if (wsRef?.workspaceId) {
          await webhookDispatcher.emit(wsRef.workspaceId, 'estimate.accepted', {
            estimateId: result.estimate.id,
            estimateNumber: result.estimate.estimateNumber,
            customerId: result.estimate.customerId,
            totalMinor: result.estimate.totalMinor,
            currency: result.estimate.currency,
            acceptedByName: result.estimate.acceptedByName,
            acceptedByEmail: result.estimate.acceptedByEmail,
            convertedInvoiceId: result.convertedInvoice?.id ?? null,
          });
          if (result.convertedInvoice) {
            await webhookDispatcher.emit(wsRef.workspaceId, 'invoice.created', {
              invoiceId: result.convertedInvoice.id,
              invoiceNumber: result.convertedInvoice.invoiceNumber,
              customerId: result.convertedInvoice.customerId,
              totalMinor: result.convertedInvoice.totalMinor,
              currency: result.convertedInvoice.currency,
              sourceEstimateId: result.estimate.id,
            });
          }
        }
      }
      return c.json({
        ...result,
        estimate: { ...result.estimate, internalNotes: '' },
        convertedInvoice: result.convertedInvoice ? { ...result.convertedInvoice, internalNotes: '' } : null,
      });
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  // Client Decline Estimate
  router.post('/estimate/:token/decline', async c => {
    try {
      const body = declineEstimateSchema.parse(await c.req.json());
      const estimate = await billingStore.declinePublicEstimate(documentToken(c), body.reason);
      if (!estimate) return c.json({ error: 'Estimate not found' }, 404);
      if (webhookDispatcher) {
        const wsRef = await billingStore.getPublicDocumentRenderEnvelope('estimate', documentToken(c), env.APP_URL);
        if (wsRef?.workspaceId) {
          await webhookDispatcher.emit(wsRef.workspaceId, 'estimate.declined', {
            estimateId: estimate.id,
            estimateNumber: estimate.estimateNumber,
            customerId: estimate.customerId,
            reason: body.reason ?? '',
          });
        }
      }
      return c.json({ estimate: { ...estimate, internalNotes: '' } });
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  // Branded Public Credit Note JSON
  router.get('/credit-note/:token', async c => {
    const track = c.req.query('track') !== '0';
    const payload = await billingStore.getPublicCreditNote(documentToken(c), env.APP_URL, track);
    if (!payload) return c.json({ error: 'Credit note not found' }, 404);
    return c.json({ ...payload, creditNote: { ...payload.creditNote, liveTax: undefined } });
  });

  // Public Client Comments on any document
  router.post('/:type/:token/comments', async c => {
    try {
      const docType = parsePublicDocType(c.req.param('type'));
      if (!docType) return c.json({ error: 'Invalid document type' }, 400);
      const body = createDocumentCommentSchema.parse(await c.req.json());
      const comment = await billingStore.addPublicDocumentComment(docType, documentToken(c), body);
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
    const envelope = await billingStore.getPublicDocumentRenderEnvelope(docType, documentToken(c), env.APP_URL);
    if (!envelope) return c.json({ error: 'Document not found' }, 404);
    const html = pdfService.renderHtml(portalRender(c, envelope));
    return c.html(html);
  });

  // Gotenberg Cached PDF Download
  router.get('/:type/:token/pdf', async c => {
    const docType = parsePublicDocType(c.req.param('type'));
    if (!docType) return c.json({ error: 'Invalid document type' }, 400);
    const envelope = await billingStore.getPublicDocumentRenderEnvelope(docType, documentToken(c), env.APP_URL);
    if (!envelope) return c.json({ error: 'Document not found' }, 404);
    try {
      const { bytes, filename, cacheHit } = await pdfService.renderPdf(portalRender(c, envelope));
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

const issuedRange = z
  .object({
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    currency: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{3}$/)
      .optional(),
  })
  .refine(r => !r.from || !r.to || r.from <= r.to);
function issuedWithin(doc: { issueDate: string; currency: string }, range: z.infer<typeof issuedRange>) {
  return (!range.currency || doc.currency === range.currency) && (!range.from || doc.issueDate >= range.from) && (!range.to || doc.issueDate <= range.to);
}
export function createBillingRoutes(
  authService: AuthService,
  engagement: EngagementStore,
  billingStore: BillingStore,
  pdfService: PdfService,
  env: Env,
  paymentService?: PaymentService,
  notificationService?: NotificationService,
  webhookDispatcher?: WebhookDispatcher,
  storageService?: StorageService,
  statementService?: StatementService,
  crmStore?: CrmStore,
  reviews?: TaxReviews,
) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  const requireAuth = createRequireAuth(authService);

  router.use('*', requireAuth);

  router.get('/billing/tax-rules', requirePermission('invoices:read'), async c => {
    const state = await reviews?.policy(c.get('auth').workspace.id);
    c.header('Cache-Control', 'no-store');
    return c.json({ rules: state?.enabled ? state.approved : null });
  });
  router.post('/billing/tax-invoices', requirePermission('invoices:write'), requirePermission('invoices:read'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = taxInvoiceSchema.parse(await c.req.json());
      if (!reviews) throw new BillingError(409, 'TAX_DISABLED', 'Live tax unavailable');
      const rules = await reviews.active(workspace, body.version);
      const liveTax = liveInvoiceTax(rules, body);
      const totalMinor = liveTax.lines.reduce((sum, line) => sum + line.grossMinor, 0);
      if (withholdingFor({ liveTax, totalMinor, amountPaidMinor: 0 }, totalMinor) >= totalMinor)
        throw new BillingError(400, 'NO_BANK_RECEIPT', 'The withholding leaves no bank receipt. Check the rate and line amounts.');
      const invoice = await billingStore.createInvoice(workspace.id, user.id, {
        liveTax,
        customerId: body.customerId,
        issueDate: body.issueDate,
        dueDate: body.dueDate,
        notes: body.notes,
        currency: 'NGN',
        status: 'sent',
        allowedPaymentMethods: liveTax.eligibleMinor && rules.whtBps ? [] : ['paystack', 'flutterwave', 'offline'],
        items: liveTax.lines.map(l => ({ name: l.name, quantity: 1, unitPriceMinor: l.netMinor })),
      });
      return c.json({ invoice }, 201);
    } catch (err) {
      return handleBillingError(c, err);
    }
  });
  router.post('/billing/tax-credits', requirePermission('credit_notes:write'), requirePermission('invoices:read'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = taxCreditSchema.parse(await c.req.json());
      const source = await billingStore.getInvoice(workspace.id, body.invoiceId);
      if (!source?.liveTax || source.status === 'void' || source.issueDate > body.issueDate)
        throw new BillingError(409, 'INVALID_SOURCE', 'Check the original tax invoice and credit date');
      const liveTax = liveCreditTax(source.liveTax, body.requestId, body.creditBps);
      if (!liveTax.lines.length || liveTax.lines.reduce((s, l) => s + l.grossMinor, 0) > source.balanceDueMinor)
        throw new BillingError(409, 'INVALID_CREDIT', 'Credit must fit the outstanding invoice balance');
      const creditNote = await runFinanceCommand(c, body, () =>
        billingStore.createCreditNote(workspace.id, user.id, {
          liveTax,
          sourceInvoiceId: source.id,
          customerId: source.customerId,
          issueDate: body.issueDate,
          reason: body.reason,
          currency: 'NGN',
          status: 'open',
          items: liveTax.lines.map(l => ({ name: l.name, quantity: 1, unitPriceMinor: l.netMinor })),
        }),
      );
      return c.json({ creditNote }, 201);
    } catch (err) {
      return handleBillingError(c, err);
    }
  });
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
      const body = partialSchema(billingBrandingSchema).parse(await c.req.json());
      if (body.faviconUrl && (!uploadedBrandImage(body.faviconUrl, workspace.id) || !body.faviconUrl.includes('/favicon-')))
        return c.json({ error: 'Upload a favicon for this workspace.' }, 400);
      if (body.shareHtml !== undefined) {
        body.shareHtml = cleanIntroduction(body.shareHtml);
        if (body.shareHtml.length > 4000) return c.json({ error: 'Shorten the shared introduction.' }, 400);
      }
      const branding = await billingStore.updateBillingBranding(workspace.id, body);
      return c.json({ branding });
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.on('POST', ['/billing/branding/logo', '/billing/branding/favicon'], requirePermission('workspace:manage'), async c => {
    if (!storageService) return c.json({ error: 'Storage service unavailable' }, 503);
    try {
      const { workspace } = c.get('auth');
      const favicon = c.req.path.endsWith('/favicon');
      const ct = (c.req.header('content-type') || '').toLowerCase();
      let bytes: Uint8Array;
      let mimeType = 'image/png';

      if (ct.includes('multipart/form-data')) {
        const form = await c.req.formData();
        const file = form.get('file');
        if (!(file instanceof File)) return c.json({ error: 'Logo image file is required' }, 400);
        if (file.size > 2 * 1024 * 1024) return c.json({ error: 'Logo file must be 2 MB or smaller' }, 400);
        mimeType = file.type || 'image/png';
        bytes = new Uint8Array(await file.arrayBuffer());
      } else {
        const body = z
          .object({
            dataUrl: z.string().min(10).max(3_000_000),
          })
          .parse(await c.req.json());
        const m = body.dataUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,([a-zA-Z0-9+/=\s]+)$/i);
        if (!m?.[1] || !m?.[2]) {
          return c.json({ error: 'Unsupported image format. Upload PNG, JPG, or WebP.' }, 400);
        }
        mimeType = m[1].toLowerCase();
        bytes = new Uint8Array(Buffer.from(m[2], 'base64'));
        if (bytes.byteLength > 2 * 1024 * 1024) return c.json({ error: 'Logo file must be 2 MB or smaller' }, 400);
      }

      const expected = mimeType.toLowerCase().split(';')[0]!.trim().replace('image/jpg', 'image/jpeg');
      const detected = await brandImageType(bytes, favicon);
      if (!detected || detected.mime !== expected)
        return c.json({ error: favicon ? 'Use a square PNG, 16–1024 pixels and at most 256 KB.' : 'Upload a valid PNG, JPEG or WebP image.' }, 400);
      const finalMime = detected.mime;
      const fileName = `${favicon ? 'favicon' : 'logo'}-${randomUUID()}.${detected.ext}`;
      const storageKey = `logos/${workspace.id}/${fileName}`;
      await storageService.putObject(storageKey, bytes, finalMime);
      const logoUrl = `/api/v1/public/logos/${workspace.id}/${fileName}`;
      if (favicon) {
        const branding = await billingStore.updateBillingBranding(workspace.id, { faviconUrl: logoUrl });
        return c.json({ faviconUrl: logoUrl, branding }, 201);
      }
      const branding = await billingStore.updateBillingBranding(workspace.id, { logoUrl });
      return c.json({ logoUrl, branding }, 201);
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  // Live visual template preview (distinct HTML preview of any of the 4 PDF templates; supports unsaved branding overrides via POST)
  const buildSamplePreviewHtml = async (
    workspace: { id: string; name: string; brandColor?: string | null; defaultCurrency?: string | null },
    rawKey: string,
    overrides?: Partial<{
      paperSize: 'A4' | 'Letter';
      brandColor: string;
      logoUrl: string | null;
      companyAddress: string;
      taxId: string;
      bankDetails: string;
      footerText: string;
      defaultInvoiceTerms: string;
    }>,
  ) => {
    const templateKey = (PDF_TEMPLATES as readonly string[]).includes(rawKey) ? (rawKey as PdfTemplateKey) : 'studio_minimal';
    const branding = await billingStore.getBillingBranding(workspace.id);
    const paperSize = overrides?.paperSize ?? branding.paperSize;
    const cur = workspace.defaultCurrency || 'USD';
    const html = renderBillingDocumentHtml({
      templateKey,
      paperSize,
      documentKind: 'INVOICE',
      documentNumber: 'INV-2026-0042',
      status: 'sent',
      watermark: null,
      issueDate: new Date().toISOString().slice(0, 10),
      secondaryDateLabel: 'Due Date',
      secondaryDateValue: new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10),
      currency: cur,
      publicUrl: `${env.APP_URL.replace(/\/$/, '')}/p/invoice/sample-preview`,
      workspace: {
        name: workspace.name,
        brandColor: overrides?.brandColor || branding.brandColor || workspace.brandColor || '#4b5bd6',
        logoUrl: overrides?.logoUrl !== undefined ? overrides.logoUrl : (branding.logoUrl ?? null),
        companyAddress: overrides?.companyAddress ?? (branding.companyAddress || '14 Admiralty Way, Victoria Island, Lagos'),
        taxId: overrides?.taxId ?? (branding.taxId || 'TIN-88410293'),
        bankDetails: overrides?.bankDetails ?? (branding.bankDetails || 'Bank: Zenith Bank\nAccount Name: ' + workspace.name + '\nAccount Number: 1012345678'),
        footerText: overrides?.footerText ?? (branding.footerText || 'Thank you for your business.'),
      },
      customer: {
        companyName: 'Meridian Technologies Ltd',
        email: 'finance@meridian.example',
        phone: '+234 809 555 0142',
        taxId: 'VAT-440219',
        billingAddress: { street: '28 Broad Street', city: 'Lagos', country: 'Nigeria' },
      },
      items: [
        {
          name: 'Brand Identity & Design System',
          description: 'Logo architecture, typography scale, and responsive UI tokens',
          quantity: 1,
          unit: 'pkg',
          unitPriceMinor: 450_000_00,
          lineSubtotalMinor: 450_000_00,
          lineTaxMinor: 33_750_00,
          lineTotalMinor: 483_750_00,
          taxes: [{ name: 'VAT 7.5%', rateBps: 750 }],
        },
        {
          name: 'Full-Stack Web Platform Implementation',
          description: 'Customer portal, billing engine, and webhook automation',
          quantity: 40,
          unit: 'hrs',
          unitPriceMinor: 25_000_00,
          discountBps: 500,
          lineSubtotalMinor: 950_000_00,
          lineTaxMinor: 71_250_00,
          lineTotalMinor: 1_021_250_00,
          taxes: [{ name: 'VAT 7.5%', rateBps: 750 }],
        },
      ],
      subtotalMinor: 1_400_000_00,
      discountMinor: 0,
      taxTotalMinor: 105_000_00,
      adjustmentMinor: 0,
      totalMinor: 1_505_000_00,
      amountPaidMinor: 500_000_00,
      balanceDueMinor: 1_005_000_00,
      taxBreakdown: [{ name: 'VAT 7.5%', rateBps: 750, amountMinor: 105_000_00, isCompound: false, isWithholding: false }],
      notes: 'Thank you for partnering with us on this milestone.',
      terms: overrides?.defaultInvoiceTerms ?? (branding.defaultInvoiceTerms || 'Payment due within 14 days of invoice date.'),
    });
    return { html, paperSize, templateKey };
  };

  const previewTemplateOverridesSchema = z.object({
    paperSize: z.enum(['A4', 'Letter']).optional(),
    brandColor: z
      .string()
      .trim()
      .regex(/^#[0-9a-fA-F]{3,8}$/, 'Brand color must be a hex color')
      .optional(),
    logoUrl: z
      .string()
      .trim()
      .max(500_000)
      .refine(
        val => val === '' || val.startsWith('/api/v1/public/branding/') || /^https:\/\//i.test(val) || /^data:image\/(png|jpeg|jpg|webp);base64,/i.test(val),
        'Logo URL must be a workspace asset, HTTPS URL, or PNG/JPEG/WebP data URI',
      )
      .nullable()
      .optional(),
    companyAddress: z.string().max(1000).optional(),
    taxId: z.string().max(120).optional(),
    bankDetails: z.string().max(2000).optional(),
    footerText: z.string().max(1000).optional(),
    defaultInvoiceTerms: z.string().max(4000).optional(),
  });

  router.get('/billing/templates/:templateKey/preview', requirePermission('invoices:read'), async c => {
    const { workspace } = c.get('auth');
    const { html } = await buildSamplePreviewHtml(workspace, c.req.param('templateKey'));
    c.header('Cache-Control', 'no-store');
    return c.html(html);
  });

  router.post('/billing/templates/:templateKey/preview', requirePermission('invoices:read'), async c => {
    const { workspace } = c.get('auth');
    const raw = await c.req.json().catch(() => ({}));
    const parsed = previewTemplateOverridesSchema.safeParse(raw ?? {});
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid preview overrides' }, 400);
    }
    const { html } = await buildSamplePreviewHtml(workspace, c.req.param('templateKey'), parsed.data);
    c.header('Cache-Control', 'no-store');
    return c.html(html);
  });

  router.get('/billing/templates/:templateKey/preview.pdf', requirePermission('invoices:read'), async c => {
    const { workspace } = c.get('auth');
    const { html, paperSize, templateKey } = await buildSamplePreviewHtml(workspace, c.req.param('templateKey'));
    try {
      const bytes = await pdfService.renderSampleHtmlToPdf(html, paperSize);
      const disp = c.req.query('download') === '1' ? 'attachment' : 'inline';
      return new Response(Buffer.from(bytes), {
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-disposition': `${disp}; filename="sample-${templateKey}.pdf"`,
          'cache-control': 'no-store',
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
    const range = issuedRange.safeParse(c.req.query());
    if (!range.success) return c.json({ error: 'Check currency and issue date range.' }, 400);
    const { workspace } = c.get('auth');
    const q = (c.req.query('q') || c.req.query('search') || '').trim();
    const emailFilter = (c.req.query('email') || '').trim().toLowerCase();
    const needEmailMap = Boolean(q || emailFilter);
    const today = localDay(new Date(), workspace.timezone);
    const overdue = (invoice: { status: string; balanceDueMinor: number; dueDate: string }) =>
      !['draft', 'void'].includes(invoice.status) && invoice.balanceDueMinor > 0 && invoice.dueDate < today;
    const overdueOnly = c.req.query('status') === 'overdue';
    const [allInvoices, custEmailMap] = await Promise.all([
      billingStore.listInvoices(workspace.id, {
        customerId: c.req.query('customerId') || undefined,
        projectId: c.req.query('projectId') || undefined,
        status: overdueOnly ? undefined : c.req.query('status') || undefined,
      }),
      needEmailMap ? buildCustomerEmailMap(crmStore, workspace.id) : Promise.resolve(new Map()),
    ]);
    const all = (emailFilter ? allInvoices.filter(i => customerMatchesEmail(custEmailMap.get(i.customerId), emailFilter)) : allInvoices).filter(
      doc => issuedWithin(doc, range.data) && (!overdueOnly || overdue(doc)),
    );
    const { items, meta, matched } = applyListQuery(all, parseListQuery(c), {
      searchFields: i => [i.invoiceNumber, i.customerName, i.status, i.currency, i.notes, ...customerSearchTokens(custEmailMap, i.customerId)],
      sortAccessors: {
        issueDate: i => i.issueDate,
        dueDate: i => i.dueDate,
        totalMinor: i => i.totalMinor,
        balanceDueMinor: i => i.balanceDueMinor,
        invoiceNumber: i => i.invoiceNumber,
      },
    });
    const summary = new Map<string, { outstanding: number; paid: number; overdue: number; drafts: number; overdueCount: number; draftCount: number }>();
    for (const invoice of matched) {
      if (invoice.status === 'void') continue;
      const totals = summary.get(invoice.currency) ?? { outstanding: 0, paid: 0, overdue: 0, drafts: 0, overdueCount: 0, draftCount: 0 };
      if (invoice.status !== 'draft') totals.outstanding += invoice.balanceDueMinor;
      totals.paid += invoice.amountPaidMinor;
      if (overdue(invoice)) {
        totals.overdue += invoice.balanceDueMinor;
        totals.overdueCount++;
      }
      if (invoice.status === 'draft') {
        totals.drafts += invoice.totalMinor;
        totals.draftCount++;
      }
      summary.set(invoice.currency, totals);
    }
    return c.json({ invoices: items, meta, summary: Object.fromEntries(summary) });
  });

  router.get('/invoices/:id', requirePermission('invoices:read'), async c => {
    const { workspace } = c.get('auth');
    const id = c.req.param('id');
    const invoice = await billingStore.getInvoice(workspace.id, id);
    if (!invoice) return c.json({ error: 'Invoice not found' }, 404);
    const [allocations, comments, reminders, payments, custCreditNotes] = await Promise.all([
      billingStore.listInvoiceAllocations(workspace.id, id),
      billingStore.listDocumentComments(workspace.id, 'invoice', id),
      billingStore.listReminders(workspace.id, id),
      paymentService ? paymentService.listPayments(workspace.id, { invoiceId: id }) : Promise.resolve([]),
      billingStore.listCreditNotes(workspace.id, { customerId: invoice.customerId }),
    ]);
    const availableCreditNotes = custCreditNotes
      .filter(
        cn =>
          (!cn.liveTax || cn.sourceInvoiceId === invoice.id) &&
          cn.currency === invoice.currency &&
          cn.remainingMinor > 0 &&
          (cn.status === 'open' || cn.status === 'partially_applied'),
      )
      .map(cn => ({
        id: cn.id,
        creditNoteNumber: cn.creditNoteNumber,
        remainingMinor: cn.remainingMinor,
        currency: cn.currency,
      }));
    const customerAvailableCreditMinor = availableCreditNotes.reduce((sum, cn) => sum + cn.remainingMinor, 0);
    return c.json({ invoice, allocations, comments, reminders, payments, customerAvailableCreditMinor, availableCreditNotes });
  });

  router.post('/invoices', requirePermission('invoices:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = createInvoiceSchema.parse(await c.req.json());
      if (body.importExpenseIds.length && user.role.key !== 'owner' && !hasPermission(user.role.permissions, 'expenses:read')) {
        return c.json({ error: 'Permission to read expenses is required for rebilling' }, 403);
      }
      const invoice = await runFinanceCommand(c, body, () => billingStore.createInvoice(workspace.id, user.id, body));
      await webhookDispatcher?.emit(workspace.id, 'invoice.created', {
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        customerId: invoice.customerId,
        customerName: invoice.customerName,
        status: invoice.status,
        totalMinor: invoice.totalMinor,
        balanceDueMinor: invoice.balanceDueMinor,
        currency: invoice.currency,
        dueDate: invoice.dueDate,
        publicUrl: `${env.APP_URL.replace(/\/$/, '')}/p/invoice/${invoice.publicToken}`,
      });
      if (invoice.status === 'sent') {
        await webhookDispatcher?.emit(workspace.id, 'invoice.sent', {
          invoiceId: invoice.id,
          invoiceNumber: invoice.invoiceNumber,
          customerId: invoice.customerId,
          totalMinor: invoice.totalMinor,
          currency: invoice.currency,
        });
      }
      return c.json({ invoice }, 201);
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.patch('/invoices/:id', requirePermission('invoices:write'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = updateInvoiceSchema.parse(await c.req.json());
      const invoice = await runFinanceCommand(c, body, () => billingStore.updateInvoice(workspace.id, c.req.param('id'), body, c.get('auth').user.id));
      if (!invoice) return c.json({ error: 'Invoice not found' }, 404);
      await webhookDispatcher?.emit(workspace.id, 'invoice.updated', {
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        customerId: invoice.customerId,
        status: invoice.status,
        totalMinor: invoice.totalMinor,
        balanceDueMinor: invoice.balanceDueMinor,
        currency: invoice.currency,
      });
      return c.json({ invoice });
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.post('/invoices/bulk', requireAnyPermission('invoices:send', 'invoices:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = bulkInvoiceActionSchema.parse(await c.req.json());
      const reqPerm = body.action === 'void' ? 'invoices:write' : 'invoices:send';
      if (user.role.key !== 'owner' && !hasPermission(user.role.permissions, reqPerm)) {
        return c.json({ error: `Missing required permission: ${reqPerm}`, code: 'FORBIDDEN' }, 403);
      }
      const result: BulkActionResultDto = { action: body.action, succeededIds: [], failed: [] };
      for (const id of body.ids) {
        try {
          if (body.action === 'send') {
            const inv = await billingStore.sendInvoice(workspace.id, id, user.id);
            if (!inv) {
              result.failed.push({ id, error: 'Invoice not found' });
              continue;
            }
            const deliveries = await notificationService?.notifyInvoice(workspace.id, inv.id);
            const failed = deliveries?.find(log => log.status === 'failed' || log.status === 'uncertain');
            if (failed) result.failed.push({ id, error: failed.errorMessage || 'Invoice delivery failed' });
            else result.succeededIds.push(id);
          } else if (body.action === 'remind') {
            const inv = await billingStore.getInvoice(workspace.id, id);
            if (!inv) {
              result.failed.push({ id, error: 'Invoice not found' });
              continue;
            }
            if (inv.status === 'void' || inv.balanceDueMinor <= 0) {
              result.failed.push({ id, error: `Cannot remind ${inv.invoiceNumber} (${inv.status})` });
              continue;
            }
            if (notificationService) {
              await notificationService.notifyInvoice(workspace.id, inv.id, { eventType: 'invoice.overdue' });
            }
            result.succeededIds.push(id);
          } else {
            const inv = await billingStore.voidInvoice(workspace.id, id, user.id);
            if (!inv) {
              result.failed.push({ id, error: 'Invoice not found' });
              continue;
            }
            result.succeededIds.push(id);
          }
        } catch (err) {
          result.failed.push({ id, error: err instanceof Error ? err.message : 'Action failed' });
        }
      }
      return c.json(result);
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.get('/invoices/:id/send-preview', requirePermission('invoices:send'), async c => {
    const { workspace } = c.get('auth');
    const preview = await notificationService?.previewInvoiceEmail(workspace.id, c.req.param('id'));
    return preview ? c.json(preview) : c.json({ error: 'Invoice email preview not found' }, 404);
  });

  router.post('/invoices/:id/send', requirePermission('invoices:send'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const rawBody = await c.req.json().catch(() => ({}));
      const parsedOpts = sendDocumentOptionsSchema.safeParse(rawBody ?? {});
      if (!parsedOpts.success) return c.json({ error: parsedOpts.error.issues[0]?.message ?? 'Invalid send options' }, 400);
      const sendOpts = parsedOpts.data;
      const invoice = await billingStore.sendInvoice(workspace.id, c.req.param('id'), user.id);
      if (!invoice) return c.json({ error: 'Invoice not found' }, 404);
      const deliveries = notificationService
        ? await notificationService.notifyInvoice(workspace.id, invoice.id, {
            channels: sendOpts.channels,
            recipientEmail: sendOpts.recipientEmail || undefined,
            ccEmails: sendOpts.ccEmails,
            bccEmails: sendOpts.bccEmails,
            recipientPhone: sendOpts.recipientPhone || undefined,
            subject: sendOpts.subject || undefined,
            customMessage: sendOpts.customMessage || undefined,
            attachPdf: typeof rawBody?.attachPdf === 'boolean' ? sendOpts.attachPdf : undefined,
          })
        : [];
      await webhookDispatcher?.emit(workspace.id, 'invoice.sent', {
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        customerId: invoice.customerId,
        customerName: invoice.customerName,
        totalMinor: invoice.totalMinor,
        currency: invoice.currency,
        dueDate: invoice.dueDate,
        publicUrl: `${env.APP_URL.replace(/\/$/, '')}/p/invoice/${invoice.publicToken}`,
      });
      return c.json({ invoice, deliveries });
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.delete('/invoices/:id', requirePermission('invoices:delete'), async c => {
    try {
      const { workspace, user } = c.get('auth');
      if (c.get('actorType') !== 'user' || !['owner', 'admin'].includes(user.role.key))
        return c.json({ error: 'An administrator with invoice deletion permission is required.' }, 403);
      const id = z.uuid().parse(c.req.param('id'));
      if ((await paymentService?.listPayments(workspace.id, { invoiceId: id }))?.length)
        return c.json({ error: 'Keep invoices with payment history void.' }, 409);
      if (!(await billingStore.deleteVoidInvoice(workspace.id, id))) return c.json({ error: 'Invoice not found' }, 404);
      c.set('auditChange', { action: 'retention', resource: 'finance', resourceId: id, after: { dataset: 'invoices', status: 'deleted' } });
      return c.json({ deleted: true });
    } catch (err) {
      return handleBillingError(c, err);
    }
  });
  router.post('/invoices/:id/unvoid', requirePermission('invoices:write'), requirePermission('invoices:read'), async c => {
    try {
      const { workspace, user } = c.get('auth');
      const invoice = await billingStore.unvoidInvoice(workspace.id, z.uuid().parse(c.req.param('id')), user.id);
      return invoice ? c.json({ invoice }) : c.json({ error: 'Invoice not found' }, 404);
    } catch (err) {
      return handleBillingError(c, err);
    }
  });
  router.post('/invoices/:id/void', requirePermission('invoices:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const invoice = await billingStore.voidInvoice(workspace.id, c.req.param('id'), user.id);
      if (!invoice) return c.json({ error: 'Invoice not found' }, 404);
      await webhookDispatcher?.emit(workspace.id, 'invoice.voided', {
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        customerId: invoice.customerId,
        totalMinor: invoice.totalMinor,
        currency: invoice.currency,
      });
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

  router.get('/billing/plans', requirePermission('invoices:read'), async c => {
    return c.json({ prices: await billingStore.listPrices(c.get('auth').workspace.id) });
  });

  router.post('/billing/plans', requirePermission('invoices:read'), requirePermission('invoices:write'), async c => {
    try {
      const { workspace, user } = c.get('auth');
      const input = publishPriceSchema.parse(await c.req.json().catch(() => null));
      return c.json({ price: await billingStore.publishPrice(workspace.id, user.id, input) }, 201);
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  for (const action of ['preview', 'activate'] as const) {
    router.post(
      '/billing/subscriptions/' + action,
      requirePermission('invoices:read'),
      requirePermission('invoices:write'),
      requirePermission('customers:read'),
      async c => {
        try {
          const { workspace, user } = c.get('auth');
          const schema = action === 'activate' ? activateSubscriptionSchema : subscriptionSchema;
          const input = schema.parse(await c.req.json().catch(() => null));
          if (input.contractId && user.role.key !== 'owner' && !hasPermission(user.role.permissions, 'contracts:read')) {
            return c.json({ error: 'Contract access required.' }, 403);
          }
          const result = await billingStore.reviewSubscription(workspace.id, user.id, input, engagement);
          return c.json(result, action === 'activate' ? 201 : 200);
        } catch (err) {
          return handleBillingError(c, err);
        }
      },
    );
  }

  router.put(
    '/billing/subscriptions/:id/portal',
    requirePermission('invoices:read'),
    requirePermission('invoices:write'),
    requirePermission('customers:read'),
    async c => {
      try {
        const { workspace, user } = c.get('auth');
        const input = portalOffersSchema.parse(await c.req.json().catch(() => null));
        await billingStore.setPortalOffers(workspace.id, z.uuid().parse(c.req.param('id')), user.id, input);
        return c.json({ ok: true });
      } catch (err) {
        return handleBillingError(c, err);
      }
    },
  );

  const changes = '/billing/subscriptions/:id/changes';
  router.get(changes, requirePermission('invoices:read'), requirePermission('credit_notes:read'), requirePermission('customers:read'), async c => {
    try {
      return c.json({ changes: await billingStore.subscriptionHistory(c.get('auth').workspace.id, z.uuid().parse(c.req.param('id'))) });
    } catch (err) {
      return handleBillingError(c, err);
    }
  });
  for (const step of ['preview', 'accept'] as const) {
    router.post(changes + '/' + step, requirePermission('invoices:read'), requirePermission('invoices:write'), requirePermission('customers:read'), async c => {
      try {
        const { workspace, user } = c.get('auth');
        const schema = step === 'preview' ? subscriptionChangeSchema : acceptSubscriptionChangeSchema;
        const input = schema.parse(await c.req.json().catch(() => null));
        const canCredit =
          user.role.key === 'owner' ||
          (hasPermission(user.role.permissions, 'credit_notes:write') && hasPermission(user.role.permissions, 'credit_notes:read'));
        const result = await billingStore.changeSubscription({
          workspaceId: workspace.id,
          actorId: user.id,
          scheduleId: z.uuid().parse(c.req.param('id')),
          input,
          canCredit,
        });
        return c.json(result);
      } catch (err) {
        return handleBillingError(c, err);
      }
    });
  }

  router.get('/billing/recurring', requirePermission('invoices:read'), async c => {
    const { workspace } = c.get('auth');
    return c.json({ schedules: await billingStore.listRecurringInvoices(workspace.id) });
  });

  router.post('/billing/recurring', requirePermission('invoices:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = createRecurringInvoiceSchema.parse(await c.req.json());
      if (body.autoSend && user.role.key !== 'owner' && !hasPermission(user.role.permissions, 'invoices:send')) {
        return c.json({ error: 'Automatic delivery requires the invoice send permission.', code: 'FORBIDDEN' }, 403);
      }
      const schedule = await billingStore.createRecurringInvoice(workspace.id, user.id, body);
      return c.json({ schedule }, 201);
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.patch('/billing/recurring/:id', requirePermission('invoices:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = updateRecurringInvoiceSchema.parse(await c.req.json());
      const canSend = user.role.key === 'owner' || hasPermission(user.role.permissions, 'invoices:send');
      const schedule = await billingStore.updateRecurringInvoice(workspace.id, c.req.param('id'), body, canSend, user.id);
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

  router.get('/billing/recurring/:id/invoices', requirePermission('invoices:read'), async c => {
    const { workspace } = c.get('auth');
    const history = await billingStore.listInvoicesByRecurringSchedule(workspace.id, c.req.param('id'));
    if (!history) return c.json({ error: 'Recurring schedule not found' }, 404);
    return c.json(history);
  });

  router.get('/billing/unbilled', requirePermission('invoices:read'), async c => {
    const { workspace, user } = c.get('auth');
    const customerId = c.req.query('customerId')?.trim();
    if (!customerId) return c.json({ error: 'customerId query parameter is required' }, 400);
    if (!UUID_RE.test(customerId)) return c.json({ error: 'Invalid customerId' }, 400);
    const projectId = c.req.query('projectId')?.trim() || undefined;
    if (projectId && !UUID_RE.test(projectId)) return c.json({ error: 'Invalid projectId' }, 400);
    const unbilled = await billingStore.listUnbilledItemsForCustomer(workspace.id, customerId, projectId);
    return c.json(user.role.key === 'owner' || hasPermission(user.role.permissions, 'expenses:read') ? unbilled : { ...unbilled, expenses: [] });
  });

  router.post('/billing/recurring/run-due', requirePermission('invoices:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = z.object({ asOfDate: z.iso.date().optional() }).parse(await c.req.json().catch(() => ({})));
      const canSend = user.role.key === 'owner' || hasPermission(user.role.permissions, 'invoices:send');
      const res = await billingStore.runDueRecurringInvoices(workspace.id, body.asOfDate, canSend);
      const results = await Promise.allSettled(
        res.generated.filter(invoice => invoice.status === 'sent').map(invoice => notificationService?.notifyInvoice(workspace.id, invoice.id)),
      );
      const notificationErrors = results.filter(result => result.status === 'rejected').length;
      return c.json({ ...res, notificationErrors });
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.post('/billing/invoices/check-overdue', requirePermission('invoices:write'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = z.object({ asOfDate: z.iso.date().optional() }).parse(await c.req.json().catch(() => ({})));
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
    const q = (c.req.query('q') || c.req.query('search') || '').trim();
    const emailFilter = (c.req.query('email') || '').trim().toLowerCase();
    const needEmailMap = Boolean(q || emailFilter);
    const [allEstimates, custEmailMap] = await Promise.all([
      billingStore.listEstimates(workspace.id, {
        customerId: c.req.query('customerId') || undefined,
        status: c.req.query('status') || undefined,
      }),
      needEmailMap ? buildCustomerEmailMap(crmStore, workspace.id) : Promise.resolve(new Map()),
    ]);
    const all = emailFilter ? allEstimates.filter(e => customerMatchesEmail(custEmailMap.get(e.customerId), emailFilter)) : allEstimates;
    const { items, meta } = applyListQuery(all, parseListQuery(c), {
      searchFields: e => [e.estimateNumber, e.customerName, e.status, e.notes, ...customerSearchTokens(custEmailMap, e.customerId)],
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
      const estimate = await runFinanceCommand(c, body, () => billingStore.createEstimate(workspace.id, user.id, body));
      await webhookDispatcher?.emit(workspace.id, 'estimate.created', {
        estimateId: estimate.id,
        estimateNumber: estimate.estimateNumber,
        customerId: estimate.customerId,
        customerName: estimate.customerName,
        status: estimate.status,
        totalMinor: estimate.totalMinor,
        currency: estimate.currency,
        expiryDate: estimate.expiryDate,
        publicUrl: `${env.APP_URL.replace(/\/$/, '')}/p/estimate/${estimate.publicToken}`,
      });
      return c.json({ estimate }, 201);
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.delete('/estimates/:id', requirePermission('estimates:delete'), requirePermission('estimates:read'), async c => {
    try {
      const id = z.uuid().parse(c.req.param('id'));
      if (!(await billingStore.deleteEstimate(c.get('auth').workspace.id, id))) return c.json({ error: 'Estimate not found' }, 404);
      c.set('auditChange', { action: 'retention', resource: 'finance', resourceId: id, after: { dataset: 'estimates', status: 'deleted' } });
      return c.json({ deleted: true });
    } catch (err) {
      return handleBillingError(c, err);
    }
  });
  router.patch('/estimates/:id', requirePermission('estimates:write'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = updateEstimateSchema.parse(await c.req.json());
      const estimate = await runFinanceCommand(c, body, () => billingStore.updateEstimate(workspace.id, c.req.param('id'), body, c.get('auth').user.id));
      if (!estimate) return c.json({ error: 'Estimate not found' }, 404);
      await webhookDispatcher?.emit(workspace.id, 'estimate.updated', {
        estimateId: estimate.id,
        estimateNumber: estimate.estimateNumber,
        customerId: estimate.customerId,
        status: estimate.status,
        totalMinor: estimate.totalMinor,
        currency: estimate.currency,
      });
      return c.json({ estimate });
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.post('/estimates/:id/send', requirePermission('estimates:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const rawBody = await c.req.json().catch(() => ({}));
      const parsedOpts = sendDocumentOptionsSchema.safeParse(rawBody ?? {});
      if (!parsedOpts.success) return c.json({ error: parsedOpts.error.issues[0]?.message ?? 'Invalid send options' }, 400);
      const sendOpts = parsedOpts.data;
      const estimate = await billingStore.sendEstimate(workspace.id, c.req.param('id'), user.id);
      if (!estimate) return c.json({ error: 'Estimate not found' }, 404);
      const deliveries = notificationService
        ? await notificationService.notifyEstimate(workspace.id, estimate.id, {
            channels: sendOpts.channels,
            recipientEmail: sendOpts.recipientEmail || undefined,
            ccEmails: sendOpts.ccEmails,
            bccEmails: sendOpts.bccEmails,
            recipientPhone: sendOpts.recipientPhone || undefined,
            attachPdf: sendOpts.attachPdf,
          })
        : [];
      await webhookDispatcher?.emit(workspace.id, 'estimate.sent', {
        estimateId: estimate.id,
        estimateNumber: estimate.estimateNumber,
        customerId: estimate.customerId,
        totalMinor: estimate.totalMinor,
        currency: estimate.currency,
        publicUrl: `${env.APP_URL.replace(/\/$/, '')}/p/estimate/${estimate.publicToken}`,
      });
      return c.json({ estimate, deliveries });
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.post('/estimates/bulk', requirePermission('estimates:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = bulkEstimateActionSchema.parse(await c.req.json());
      const result: BulkActionResultDto = { action: body.action, succeededIds: [], failed: [] };
      for (const id of body.ids) {
        try {
          if (body.action === 'send') {
            const est = await billingStore.sendEstimate(workspace.id, id, user.id);
            if (!est) {
              result.failed.push({ id, error: 'Estimate not found' });
              continue;
            }
            if (notificationService) await notificationService.notifyEstimate(workspace.id, est.id);
            result.succeededIds.push(id);
          } else if (body.action === 'mark_expired') {
            const est = await billingStore.expireEstimate(workspace.id, id);
            if (!est) {
              result.failed.push({ id, error: 'Estimate not found' });
              continue;
            }
            result.succeededIds.push(id);
          } else {
            const dup = await billingStore.duplicateEstimate(workspace.id, id, user.id);
            if (!dup) {
              result.failed.push({ id, error: 'Estimate not found' });
              continue;
            }
            result.succeededIds.push(dup.id);
          }
        } catch (err) {
          result.failed.push({ id, error: err instanceof Error ? err.message : 'Action failed' });
        }
      }
      return c.json(result);
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.post('/estimates/:id/duplicate', requirePermission('estimates:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const estimate = await billingStore.duplicateEstimate(workspace.id, c.req.param('id'), user.id);
      if (!estimate) return c.json({ error: 'Estimate not found' }, 404);
      return c.json({ estimate }, 201);
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.post('/estimates/:id/convert', requirePermission('invoices:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = convertEstimateSchema.parse(await c.req.json().catch(() => ({})));
      const res = await billingStore.convertEstimateToInvoice(workspace.id, c.req.param('id'), user.id, body);
      await webhookDispatcher?.emit(workspace.id, 'estimate.converted', {
        estimateId: res.estimate.id,
        estimateNumber: res.estimate.estimateNumber,
        invoiceId: res.invoice.id,
        invoiceNumber: res.invoice.invoiceNumber,
        totalMinor: res.invoice.totalMinor,
        currency: res.invoice.currency,
      });
      await webhookDispatcher?.emit(workspace.id, 'invoice.created', {
        invoiceId: res.invoice.id,
        invoiceNumber: res.invoice.invoiceNumber,
        customerId: res.invoice.customerId,
        totalMinor: res.invoice.totalMinor,
        currency: res.invoice.currency,
        sourceEstimateId: res.estimate.id,
      });
      return c.json(res, 201);
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  // --- 3.5 Credit Notes ---

  router.get('/credit-notes', requirePermission('credit_notes:read'), async c => {
    const range = issuedRange.safeParse(c.req.query());
    if (!range.success) return c.json({ error: 'Check currency and issue date range.' }, 400);
    const { workspace } = c.get('auth');
    const q = (c.req.query('q') || c.req.query('search') || '').trim();
    const emailFilter = (c.req.query('email') || '').trim().toLowerCase();
    const needEmailMap = Boolean(q || emailFilter);
    const [allCn, custEmailMap] = await Promise.all([
      billingStore.listCreditNotes(workspace.id, {
        customerId: c.req.query('customerId') || undefined,
        status: c.req.query('status') || undefined,
      }),
      needEmailMap ? buildCustomerEmailMap(crmStore, workspace.id) : Promise.resolve(new Map()),
    ]);
    const all = (emailFilter ? allCn.filter(cn => customerMatchesEmail(custEmailMap.get(cn.customerId), emailFilter)) : allCn).filter(doc =>
      issuedWithin(doc, range.data),
    );
    const { items, meta, matched } = applyListQuery(all, parseListQuery(c), {
      searchFields: cn => [cn.creditNoteNumber, cn.customerName, cn.status, cn.notes, ...customerSearchTokens(custEmailMap, cn.customerId)],
      sortAccessors: {
        issueDate: cn => cn.issueDate,
        totalMinor: cn => cn.totalMinor,
      },
    });
    const summary = new Map<string, { issued: number; available: number; applied: number; refunded: number }>();
    for (const note of matched) {
      if (note.status === 'void' || note.status === 'draft') continue;
      const totals = summary.get(note.currency) ?? { issued: 0, available: 0, applied: 0, refunded: 0 };
      totals.issued += note.totalMinor;
      totals.available += note.remainingMinor;
      totals.applied += note.creditsAppliedMinor;
      totals.refunded += note.refundedMinor;
      summary.set(note.currency, totals);
    }
    return c.json({ creditNotes: items, meta, summary: Object.fromEntries(summary) });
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
      if (body.sourceInvoiceId && (await billingStore.getInvoice(workspace.id, body.sourceInvoiceId))?.liveTax)
        throw new BillingError(409, 'USE_TAX_CREDIT', 'Issue a tax credit from the original invoice.');
      const creditNote = await runFinanceCommand(c, body, () => billingStore.createCreditNote(workspace.id, user.id, body));
      await webhookDispatcher?.emit(workspace.id, 'credit_note.created', {
        creditNoteId: creditNote.id,
        creditNoteNumber: creditNote.creditNoteNumber,
        customerId: creditNote.customerId,
        customerName: creditNote.customerName,
        totalMinor: creditNote.totalMinor,
        remainingMinor: creditNote.remainingMinor,
        currency: creditNote.currency,
        publicUrl: `${env.APP_URL.replace(/\/$/, '')}/p/credit-note/${creditNote.publicToken}`,
      });
      return c.json({ creditNote }, 201);
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.patch('/credit-notes/:id', requirePermission('credit_notes:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = updateCreditNoteSchema.parse(await c.req.json());
      const creditNote = await runFinanceCommand(c, body, () => billingStore.updateCreditNote(workspace.id, c.req.param('id'), user.id, body));
      if (!creditNote) return c.json({ error: 'Credit note not found' }, 404);
      return c.json({ creditNote });
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.post('/credit-notes/:id/send', requirePermission('credit_notes:write'), async c => {
    try {
      const { workspace } = c.get('auth');
      const rawBody = await c.req.json().catch(() => ({}));
      const parsedOpts = sendDocumentOptionsSchema.safeParse(rawBody ?? {});
      if (!parsedOpts.success) return c.json({ error: parsedOpts.error.issues[0]?.message ?? 'Invalid send options' }, 400);
      const sendOpts = parsedOpts.data;
      const creditNote = await billingStore.getCreditNote(workspace.id, c.req.param('id'));
      if (!creditNote) return c.json({ error: 'Credit note not found' }, 404);
      const deliveries = notificationService
        ? await notificationService.notifyCreditNote(workspace.id, creditNote.id, {
            channels: sendOpts.channels,
            recipientEmail: sendOpts.recipientEmail || undefined,
            ccEmails: sendOpts.ccEmails,
            bccEmails: sendOpts.bccEmails,
            recipientPhone: sendOpts.recipientPhone || undefined,
            subject: sendOpts.subject || undefined,
            customMessage: sendOpts.customMessage || undefined,
            attachPdf: sendOpts.attachPdf,
          })
        : [];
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

  router.post('/credit-notes/:id/apply', requirePermission('credit_notes:apply'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = applyCreditNoteSchema.parse(await c.req.json());
      const res = await billingStore.applyCreditNoteToInvoice(workspace.id, c.req.param('id'), user.id, body);
      await webhookDispatcher?.emit(workspace.id, 'credit_note.applied', {
        creditNoteId: res.creditNote.id,
        creditNoteNumber: res.creditNote.creditNoteNumber,
        invoiceId: res.invoice.id,
        invoiceNumber: res.invoice.invoiceNumber,
        amountMinor: res.allocation.amountMinor,
        remainingCreditMinor: res.creditNote.remainingMinor,
        invoiceBalanceDueMinor: res.invoice.balanceDueMinor,
        currency: res.creditNote.currency,
      });
      return c.json(res, 201);
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  router.post('/credit-notes/:id/refund', requirePermission('credit_notes:apply'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = refundCreditNoteSchema.parse(await c.req.json());
      const res = await runFinanceCommand(c, body, () => billingStore.refundCreditNote(workspace.id, c.req.param('id'), user.id, body));
      return c.json(res, 201);
    } catch (err) {
      return handleBillingError(c, err);
    }
  });

  // --- Authenticated PDF & HTML Downloads ---

  router.get('/billing/documents/:type/:id/html', async c => {
    const { workspace, user } = c.get('auth');
    const docType = parsePublicDocType(c.req.param('type'));
    if (!docType) return c.json({ error: 'Invalid document type' }, 400);
    const reqPerm = docType === 'invoice' ? 'invoices:read' : docType === 'estimate' ? 'estimates:read' : 'credit_notes:read';
    if (!user.role.permissions.includes(reqPerm)) {
      return c.json({ error: `Missing required permission: ${reqPerm}` }, 403);
    }
    const envelope = await billingStore.getPrivateDocumentRenderEnvelope(workspace.id, docType, c.req.param('id'), env.APP_URL);
    if (!envelope) return c.json({ error: 'Document not found' }, 404);
    c.header('Cache-Control', 'no-store');
    return c.html(pdfService.renderHtml(envelope));
  });

  router.get('/billing/documents/:type/:id/pdf', async c => {
    const { workspace, user } = c.get('auth');
    const docType = parsePublicDocType(c.req.param('type'));
    if (!docType) return c.json({ error: 'Invalid document type' }, 400);
    const reqPerm = docType === 'invoice' ? 'invoices:read' : docType === 'estimate' ? 'estimates:read' : 'credit_notes:read';
    if (!user.role.permissions.includes(reqPerm)) {
      return c.json({ error: `Missing required permission: ${reqPerm}` }, 403);
    }
    const envelope = await billingStore.getPrivateDocumentRenderEnvelope(workspace.id, docType, c.req.param('id'), env.APP_URL);
    if (!envelope) return c.json({ error: 'Document not found' }, 404);
    try {
      const { bytes, filename, cacheHit } = await pdfService.renderPdf(envelope);
      const disp = c.req.query('disposition') === 'inline' ? 'inline' : 'attachment';
      return new Response(Buffer.from(bytes), {
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-disposition': `${disp}; filename="${filename}"`,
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

  // --- Customer Statements ---

  router.get('/customers/:id/statement', requirePermission('invoices:read'), async c => {
    if (!statementService) return c.json({ error: 'Statement service unavailable' }, 503);
    const customerId = c.req.param('id');
    if (!UUID_RE.test(customerId)) return c.json({ error: 'Invalid customerId' }, 400);
    const { workspace, user } = c.get('auth');
    const statement = await statementService.buildCustomerStatement(workspace.id, customerId, {
      regional: { locale: user.prefs?.locale, dateFormat: user.prefs?.dateFormat, timezone: user.timezone },
      fromDate: c.req.query('from') || undefined,
      toDate: c.req.query('to') || undefined,
      currency: c.req.query('currency') || undefined,
    });
    if (!statement) return c.json({ error: 'Customer not found' }, 404);
    return c.json({ statement });
  });

  router.get('/customers/:id/statement/html', requirePermission('invoices:read'), async c => {
    if (!statementService) return c.json({ error: 'Statement service unavailable' }, 503);
    const customerId = c.req.param('id');
    if (!UUID_RE.test(customerId)) return c.json({ error: 'Invalid customerId' }, 400);
    const { workspace, user } = c.get('auth');
    const data = await statementService.getStatementRenderInput(workspace.id, customerId, {
      regional: { locale: user.prefs?.locale, dateFormat: user.prefs?.dateFormat, timezone: user.timezone },
      fromDate: c.req.query('from') || undefined,
      toDate: c.req.query('to') || undefined,
      currency: c.req.query('currency') || undefined,
    });
    if (!data) return c.json({ error: 'Customer not found' }, 404);
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Content-Security-Policy', STATEMENT_HTML_CSP);
    return c.html(pdfService.renderCustomerStatementHtml(data.renderInput));
  });

  router.get('/customers/:id/statement/pdf', requirePermission('invoices:read'), async c => {
    if (!statementService) return c.json({ error: 'Statement service unavailable' }, 503);
    const customerId = c.req.param('id');
    if (!UUID_RE.test(customerId)) return c.json({ error: 'Invalid customerId' }, 400);
    const { workspace, user } = c.get('auth');
    const data = await statementService.getStatementRenderInput(workspace.id, customerId, {
      regional: { locale: user.prefs?.locale, dateFormat: user.prefs?.dateFormat, timezone: user.timezone },
      fromDate: c.req.query('from') || undefined,
      toDate: c.req.query('to') || undefined,
      currency: c.req.query('currency') || undefined,
    });
    if (!data) return c.json({ error: 'Customer not found' }, 404);
    try {
      const { bytes, filename } = await pdfService.renderCustomerStatementPdf(
        data.renderInput,
        `Statement_${data.statement.customerName}_${data.statement.fromDate}_${data.statement.toDate}`,
      );
      const disp = c.req.query('disposition') === 'inline' ? 'inline' : 'attachment';
      return new Response(Buffer.from(bytes), {
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-disposition': `${disp}; filename="${filename}"`,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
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

  router.post('/customers/:id/statement/send', requirePermission('invoices:send'), async c => {
    if (!statementService) return c.json({ error: 'Statement service unavailable' }, 503);
    const customerId = c.req.param('id');
    if (!UUID_RE.test(customerId)) return c.json({ error: 'Invalid customerId' }, 400);
    const { workspace } = c.get('auth');
    const rawBody = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const parsedOpts = sendDocumentOptionsSchema.safeParse(rawBody ?? {});
    if (!parsedOpts.success) return c.json({ error: parsedOpts.error.issues[0]?.message ?? 'Invalid send options' }, 400);
    const sendOpts = parsedOpts.data;
    const data = await statementService.getStatementRenderInput(workspace.id, customerId, {
      fromDate: typeof rawBody.fromDate === 'string' ? rawBody.fromDate : undefined,
      toDate: typeof rawBody.toDate === 'string' ? rawBody.toDate : undefined,
      currency: typeof rawBody.currency === 'string' ? rawBody.currency : undefined,
    });
    if (!data) return c.json({ error: 'Customer not found' }, 404);
    const deliveries = notificationService
      ? await notificationService.notifyCustomerStatement(workspace.id, data.statement, data.renderInput, {
          channels: sendOpts.channels,
          recipientEmail: sendOpts.recipientEmail || undefined,
          ccEmails: sendOpts.ccEmails,
          bccEmails: sendOpts.bccEmails,
          recipientPhone: sendOpts.recipientPhone || undefined,
          subject: sendOpts.subject || undefined,
          customMessage: sendOpts.customMessage || undefined,
          attachPdf: sendOpts.attachPdf,
        })
      : [];
    return c.json({ statement: data.statement, deliveries });
  });

  return router;
}

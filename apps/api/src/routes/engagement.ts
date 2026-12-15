import { documentToken, portalRender } from '../middleware/portal-documents.js';
import { FinanceConflict } from '@crm-studio/db';
import { runFinanceCommand, financeError } from '../services/finance-approvals.js';
import { Hono, type Context } from 'hono';
import { buildCustomerEmailMap, customerMatchesEmail, customerSearchTokens } from '../lib/customer-search.js';
import { applyListQuery, parseListQuery } from '../lib/pagination.js';
import {
  acceptProposalSchema,
  convertProposalSchema,
  countersignContractSchema,
  createContractSchema,
  createContractTemplateSchema,
  createDocumentCommentSchema,
  createProposalSchema,
  createProposalTemplateSchema,
  declineProposalSchema,
  signContractSchema,
  updateContractSchema,
  updateContractTemplateSchema,
  updateProposalSchema,
  updateProposalTemplateSchema,
} from '@crm-studio/shared';
import type { Env } from '../config/env.js';
import { createRequireAuth, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import type { CrmStore } from '../services/crm-store.js';
import { contractIntegrity, EngagementError, type EngagementStore } from '../services/engagement-store.js';
import type { NotificationService } from '../services/notification-service.js';
import type { PdfService } from '../services/pdf-service.js';
import type { WebhookDispatcher } from '../services/webhook-dispatcher.js';

function handleEngagementError(c: Context, err: unknown) {
  if (err instanceof FinanceConflict) return financeError(c, err);
  if (err instanceof EngagementError) {
    return c.json({ error: err.message, code: err.code }, err.status as 400 | 401 | 403 | 404 | 409 | 500);
  }
  const msg = err instanceof Error ? err.message : 'Unexpected engagement error';
  return c.json({ error: msg, code: 'ENGAGEMENT_ERROR' }, 500);
}

function getClientIp(c: Context): string | undefined {
  return c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || c.req.header('x-real-ip') || undefined;
}

export function createEngagementRoutes(
  authService: AuthService,
  store: EngagementStore,
  pdfService: PdfService,
  env: Env,
  notificationService?: NotificationService,
  webhookDispatcher?: WebhookDispatcher,
  crmStore?: CrmStore,
) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use('*', createRequireAuth(authService));

  // ---- 5.1 Proposal Templates ----
  router.get('/proposal-templates', requirePermission('proposals:read'), async c => {
    const auth = c.get('auth');
    const templates = await store.listProposalTemplates(auth.workspace.id);
    return c.json({ templates });
  });

  router.post('/proposal-templates', requirePermission('proposals:write'), async c => {
    const parsed = createProposalTemplateSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid template payload' }, 400);
    const auth = c.get('auth');
    try {
      const template = await store.createProposalTemplate(auth.workspace.id, auth.user.id, parsed.data);
      return c.json({ template }, 201);
    } catch (err) {
      return handleEngagementError(c, err);
    }
  });

  router.patch('/proposal-templates/:id', requirePermission('proposals:write'), async c => {
    const parsed = updateProposalTemplateSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid update payload' }, 400);
    const auth = c.get('auth');
    const template = await store.updateProposalTemplate(auth.workspace.id, c.req.param('id'), parsed.data);
    if (!template) return c.json({ error: 'Proposal template not found' }, 404);
    return c.json({ template });
  });

  router.delete('/proposal-templates/:id', requirePermission('proposals:write'), async c => {
    const auth = c.get('auth');
    const ok = await store.deleteProposalTemplate(auth.workspace.id, c.req.param('id'));
    if (!ok) return c.json({ error: 'Proposal template not found' }, 404);
    return c.json({ ok: true });
  });

  // ---- 5.1 Proposals ----
  router.get('/proposals', requirePermission('proposals:read'), async c => {
    const auth = c.get('auth');
    const q = (c.req.query('q') || c.req.query('search') || '').trim();
    const emailFilter = (c.req.query('email') || '').trim().toLowerCase();
    const needEmailMap = Boolean(q || emailFilter);
    const [allProposals, custEmailMap] = await Promise.all([
      store.listProposals(auth.workspace.id, {
        customerId: c.req.query('customerId') || undefined,
        status: c.req.query('status') || undefined,
      }),
      needEmailMap ? buildCustomerEmailMap(crmStore, auth.workspace.id) : Promise.resolve(new Map()),
    ]);
    const all = emailFilter ? allProposals.filter(p => customerMatchesEmail(custEmailMap.get(p.customerId), emailFilter)) : allProposals;
    const { items, meta } = applyListQuery(all, parseListQuery(c), {
      searchFields: p => [p.proposalNumber, p.title, p.customerName, p.status, ...customerSearchTokens(custEmailMap, p.customerId)],
      sortAccessors: {
        issueDate: p => p.issueDate,
        totalMinor: p => p.totalMinor,
      },
    });
    return c.json({ proposals: items, meta });
  });

  router.get('/proposals/:id', requirePermission('proposals:read'), async c => {
    const auth = c.get('auth');
    const proposal = await store.getProposal(auth.workspace.id, c.req.param('id'));
    if (!proposal) return c.json({ error: 'Proposal not found' }, 404);
    const comments = await store.listEngagementComments(auth.workspace.id, 'proposal', proposal.id);
    return c.json({ proposal, comments });
  });

  router.post('/proposals', requirePermission('proposals:write'), async c => {
    const parsed = createProposalSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid proposal payload' }, 400);
    const auth = c.get('auth');
    try {
      const proposal = await runFinanceCommand(c, parsed.data, () => store.createProposal(auth.workspace.id, auth.user.id, parsed.data));
      await webhookDispatcher?.emit(auth.workspace.id, 'proposal.created', {
        proposalId: proposal.id,
        proposalNumber: proposal.proposalNumber,
        title: proposal.title,
        customerId: proposal.customerId,
        totalMinor: proposal.totalMinor,
        currency: proposal.currency,
      });
      return c.json({ proposal }, 201);
    } catch (err) {
      return handleEngagementError(c, err);
    }
  });

  router.patch('/proposals/:id', requirePermission('proposals:write'), async c => {
    const parsed = updateProposalSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid proposal update' }, 400);
    const auth = c.get('auth');
    try {
      const proposal = await runFinanceCommand(c, parsed.data, () => store.updateProposal(auth.workspace.id, c.req.param('id'), parsed.data, auth.user.id));
      if (!proposal) return c.json({ error: 'Proposal not found' }, 404);
      return c.json({ proposal });
    } catch (err) {
      return handleEngagementError(c, err);
    }
  });

  router.delete('/proposals/:id', requirePermission('proposals:write'), async c => {
    const auth = c.get('auth');
    const ok = await store.deleteProposal(auth.workspace.id, c.req.param('id'));
    if (!ok) return c.json({ error: 'Proposal not found' }, 404);
    return c.json({ ok: true });
  });

  router.post('/proposals/:id/send', requirePermission('proposals:send'), async c => {
    const auth = c.get('auth');
    const proposal = await store.sendProposal(auth.workspace.id, c.req.param('id'), auth.user.id);
    if (!proposal) return c.json({ error: 'Proposal not found' }, 404);
    const deliveries = notificationService ? await notificationService.notifyProposal(auth.workspace.id, proposal.id) : [];
    await webhookDispatcher?.emit(auth.workspace.id, 'proposal.sent', {
      proposalId: proposal.id,
      proposalNumber: proposal.proposalNumber,
      title: proposal.title,
      customerId: proposal.customerId,
      totalMinor: proposal.totalMinor,
      currency: proposal.currency,
    });
    return c.json({ proposal, deliveries });
  });

  router.post('/proposals/:id/duplicate', requirePermission('proposals:write'), async c => {
    const auth = c.get('auth');
    try {
      const proposal = await store.duplicateProposal(auth.workspace.id, c.req.param('id'), auth.user.id);
      if (!proposal) return c.json({ error: 'Proposal not found' }, 404);
      return c.json({ proposal }, 201);
    } catch (err) {
      return handleEngagementError(c, err);
    }
  });

  router.post('/proposals/:id/convert', requirePermission('proposals:write'), async c => {
    const parsed = convertProposalSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid conversion options' }, 400);
    const auth = c.get('auth');
    try {
      const result = await store.convertProposal(auth.workspace.id, c.req.param('id'), auth.user.id, parsed.data);
      return c.json(result, 201);
    } catch (err) {
      return handleEngagementError(c, err);
    }
  });

  router.get('/proposals/:id/pdf', requirePermission('proposals:read'), async c => {
    const auth = c.get('auth');
    const envp = await store.getProposalRenderEnvelope(auth.workspace.id, c.req.param('id'), env.APP_URL);
    if (!envp) return c.json({ error: 'Proposal not found' }, 404);
    if (c.req.query('format') === 'html') {
      c.header('Cache-Control', 'no-store');
      return c.html(pdfService.renderProposalHtml(envp));
    }
    try {
      const { bytes, filename, cacheHit } = await pdfService.renderProposalPdf(envp);
      return new Response(Buffer.from(bytes), {
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-disposition': `inline; filename="${filename}"`,
          'x-pdf-cache': cacheHit ? 'hit' : 'miss',
        },
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'PDF rendering engine unavailable', code: 'PDF_ENGINE_UNAVAILABLE' }, 503);
    }
  });

  // ---- 5.2 Contract Templates ----
  router.get('/contract-templates', requirePermission('contracts:read'), async c => {
    const auth = c.get('auth');
    const templates = await store.listContractTemplates(auth.workspace.id);
    return c.json({ templates });
  });

  router.post('/contract-templates', requirePermission('contracts:write'), async c => {
    const parsed = createContractTemplateSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid template payload' }, 400);
    const auth = c.get('auth');
    const template = await store.createContractTemplate(auth.workspace.id, auth.user.id, parsed.data);
    return c.json({ template }, 201);
  });

  router.patch('/contract-templates/:id', requirePermission('contracts:write'), async c => {
    const parsed = updateContractTemplateSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid update payload' }, 400);
    const auth = c.get('auth');
    const template = await store.updateContractTemplate(auth.workspace.id, c.req.param('id'), parsed.data);
    if (!template) return c.json({ error: 'Contract template not found' }, 404);
    return c.json({ template });
  });

  router.delete('/contract-templates/:id', requirePermission('contracts:write'), async c => {
    const auth = c.get('auth');
    const ok = await store.deleteContractTemplate(auth.workspace.id, c.req.param('id'));
    if (!ok) return c.json({ error: 'Contract template not found' }, 404);
    return c.json({ ok: true });
  });

  // ---- 5.2 Contracts ----
  router.get('/contracts', requirePermission('contracts:read'), async c => {
    const auth = c.get('auth');
    const q = (c.req.query('q') || c.req.query('search') || '').trim();
    const emailFilter = (c.req.query('email') || '').trim().toLowerCase();
    const needEmailMap = Boolean(q || emailFilter);
    const [allContracts, renewalAlerts, custEmailMap] = await Promise.all([
      store.listContracts(auth.workspace.id, {
        customerId: c.req.query('customerId') || undefined,
        status: c.req.query('status') || undefined,
      }),
      store.listContractRenewalAlerts(auth.workspace.id),
      needEmailMap ? buildCustomerEmailMap(crmStore, auth.workspace.id) : Promise.resolve(new Map()),
    ]);
    const all = emailFilter ? allContracts.filter(ctr => customerMatchesEmail(custEmailMap.get(ctr.customerId), emailFilter)) : allContracts;
    const { items, meta } = applyListQuery(all, parseListQuery(c), {
      searchFields: ctr => [
        ctr.contractNumber,
        ctr.title,
        ctr.customerName,
        ctr.contractType,
        ctr.status,
        ...customerSearchTokens(custEmailMap, ctr.customerId),
      ],
      sortAccessors: {
        startDate: ctr => ctr.startDate,
        endDate: ctr => ctr.endDate,
        valueMinor: ctr => ctr.valueMinor,
      },
    });
    return c.json({ contracts: items, renewalAlerts, meta });
  });

  router.post('/contracts/check-renewals', requirePermission('contracts:write'), async c => {
    const body = (await c.req.json().catch(() => ({}))) as { asOfDate?: string };
    const auth = c.get('auth');
    const res = await store.checkContractRenewals(auth.workspace.id, body.asOfDate);
    return c.json(res);
  });

  router.get('/contracts/:id', requirePermission('contracts:read'), async c => {
    const auth = c.get('auth');
    const contract = await store.getContract(auth.workspace.id, c.req.param('id'));
    if (!contract) return c.json({ error: 'Contract not found' }, 404);
    const [comments, alerts] = await Promise.all([
      store.listEngagementComments(auth.workspace.id, 'contract', contract.id),
      store.listContractRenewalAlerts(auth.workspace.id, contract.id),
    ]);
    return c.json({ contract, comments, renewalAlerts: alerts });
  });

  router.post('/contracts', requirePermission('contracts:write'), async c => {
    const parsed = createContractSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid contract payload' }, 400);
    const auth = c.get('auth');
    try {
      const contract = await store.createContract(auth.workspace.id, auth.user.id, parsed.data);
      await webhookDispatcher?.emit(auth.workspace.id, 'contract.created', {
        contractId: contract.id,
        contractNumber: contract.contractNumber,
        title: contract.title,
        customerId: contract.customerId,
        valueMinor: contract.valueMinor,
        currency: contract.currency,
      });
      return c.json({ contract }, 201);
    } catch (err) {
      return handleEngagementError(c, err);
    }
  });

  router.patch('/contracts/:id', requirePermission('contracts:write'), async c => {
    const parsed = updateContractSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid contract update' }, 400);
    const auth = c.get('auth');
    try {
      const contract = await store.updateContract(auth.workspace.id, c.req.param('id'), parsed.data);
      if (!contract) return c.json({ error: 'Contract not found' }, 404);
      return c.json({ contract });
    } catch (err) {
      return handleEngagementError(c, err);
    }
  });

  router.delete('/contracts/:id', requirePermission('contracts:write'), async c => {
    const auth = c.get('auth');
    const ok = await store.deleteContract(auth.workspace.id, c.req.param('id'));
    if (!ok) return c.json({ error: 'Contract not found' }, 404);
    return c.json({ ok: true });
  });

  router.post('/contracts/:id/send', requirePermission('contracts:send'), async c => {
    const auth = c.get('auth');
    const contract = await store.sendContract(auth.workspace.id, c.req.param('id'), auth.user.id);
    if (!contract) return c.json({ error: 'Contract not found' }, 404);
    const deliveries = notificationService ? await notificationService.notifyContract(auth.workspace.id, contract.id) : [];
    await webhookDispatcher?.emit(auth.workspace.id, 'contract.sent', {
      contractId: contract.id,
      contractNumber: contract.contractNumber,
      title: contract.title,
      customerId: contract.customerId,
    });
    return c.json({ contract, deliveries });
  });

  router.post('/contracts/:id/countersign', requirePermission('contracts:write'), async c => {
    const parsed = countersignContractSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid countersign payload' }, 400);
    const auth = c.get('auth');
    const contract = await store.countersignContract(auth.workspace.id, c.req.param('id'), auth.user.id, parsed.data);
    if (!contract) return c.json({ error: 'Contract not found' }, 404);
    return c.json({ contract });
  });

  router.post('/contracts/:id/terminate', requirePermission('contracts:write'), async c => {
    const auth = c.get('auth');
    const contract = await store.terminateContract(auth.workspace.id, c.req.param('id'), auth.user.id);
    if (!contract) return c.json({ error: 'Contract not found' }, 404);
    return c.json({ contract });
  });

  router.get('/contracts/:id/pdf', requirePermission('contracts:read'), async c => {
    const auth = c.get('auth');
    const envp = await store.getContractRenderEnvelope(auth.workspace.id, c.req.param('id'), env.APP_URL);
    if (!envp) return c.json({ error: 'Contract not found' }, 404);
    if (c.req.query('format') === 'html') {
      c.header('Cache-Control', 'no-store');
      return c.html(pdfService.renderContractHtml(envp));
    }
    try {
      const { bytes, filename, cacheHit } = await pdfService.renderContractPdf(envp);
      return new Response(Buffer.from(bytes), {
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-disposition': `inline; filename="${filename}"`,
          'x-pdf-cache': cacheHit ? 'hit' : 'miss',
        },
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'PDF rendering engine unavailable', code: 'PDF_ENGINE_UNAVAILABLE' }, 503);
    }
  });

  router.get('/contracts/:id/certificate-pdf', requirePermission('contracts:read'), async c => {
    const auth = c.get('auth');
    const envp = await store.getContractRenderEnvelope(auth.workspace.id, c.req.param('id'), env.APP_URL);
    if (!envp) return c.json({ error: 'Contract not found' }, 404);
    const source = await store.getContract(auth.workspace.id, c.req.param('id'));
    if (!source || source.pdfVersion !== envp.pdfVersion || contractIntegrity(source) !== 'verified')
      return c.json({ error: 'A verified signature is required for a certificate.' }, 409);
    if (c.req.query('format') === 'html') {
      c.header('Cache-Control', 'no-store');
      return c.html(pdfService.renderContractCertificateHtml(envp));
    }
    try {
      const { bytes, filename, cacheHit } = await pdfService.renderContractCertificatePdf(envp);
      return new Response(Buffer.from(bytes), {
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-disposition': `inline; filename="${filename}"`,
          'x-pdf-cache': cacheHit ? 'hit' : 'miss',
        },
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'PDF rendering engine unavailable', code: 'PDF_ENGINE_UNAVAILABLE' }, 503);
    }
  });

  return router;
}

export function createPublicEngagementRoutes(store: EngagementStore, pdfService: PdfService, env: Env, webhookDispatcher?: WebhookDispatcher) {
  const router = new Hono();

  // ---- Public Proposal URLs ----
  router.get('/proposal/:token', async c => {
    const track = c.req.query('track') !== '0';
    const payload = await store.getPublicProposal(documentToken(c), env.APP_URL, track);
    if (!payload) return c.json({ error: 'Proposal not found' }, 404);
    return c.json(payload);
  });

  router.post('/proposal/:token/accept', async c => {
    const parsed = acceptProposalSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid acceptance details' }, 400);
    try {
      const proposal = await store.acceptPublicProposal(documentToken(c), {
        ...parsed.data,
        ipAddress: getClientIp(c),
        userAgent: c.req.header('user-agent'),
      });
      if (!proposal) return c.json({ error: 'Proposal not found' }, 404);
      if (webhookDispatcher) {
        const envp = await store.getPublicProposalRenderEnvelope(documentToken(c), env.APP_URL);
        if (envp?.workspaceId) {
          await webhookDispatcher.emit(envp.workspaceId, 'proposal.accepted', {
            proposalId: proposal.id,
            proposalNumber: proposal.proposalNumber,
            title: proposal.title,
          });
        }
      }
      return c.json({ proposal });
    } catch (err) {
      return handleEngagementError(c, err);
    }
  });

  router.post('/proposal/:token/decline', async c => {
    const parsed = declineProposalSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid decline payload' }, 400);
    try {
      const proposal = await store.declinePublicProposal(documentToken(c), parsed.data.reason, parsed.data.documentVersion);
      if (!proposal) return c.json({ error: 'Proposal not found' }, 404);
      if (webhookDispatcher) {
        const envp = await store.getPublicProposalRenderEnvelope(documentToken(c), env.APP_URL);
        if (envp?.workspaceId) {
          await webhookDispatcher.emit(envp.workspaceId, 'proposal.declined', {
            proposalId: proposal.id,
            proposalNumber: proposal.proposalNumber,
            title: proposal.title,
            reason: parsed.data.reason ?? '',
          });
        }
      }
      return c.json({ proposal });
    } catch (err) {
      return handleEngagementError(c, err);
    }
  });

  router.post('/proposal/:token/comments', async c => {
    const parsed = createDocumentCommentSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid comment' }, 400);
    const comment = await store.addPublicProposalComment(documentToken(c), parsed.data);
    if (!comment) return c.json({ error: 'Proposal not found' }, 404);
    return c.json({ comment }, 201);
  });

  router.get('/proposal/:token/html', async c => {
    const envp = await store.getPublicProposalRenderEnvelope(documentToken(c), env.APP_URL);
    if (!envp) return c.json({ error: 'Proposal not found' }, 404);
    return c.html(pdfService.renderProposalHtml(portalRender(c, envp)));
  });

  router.get('/proposal/:token/pdf', async c => {
    const envp = await store.getPublicProposalRenderEnvelope(documentToken(c), env.APP_URL);
    if (!envp) return c.json({ error: 'Proposal not found' }, 404);
    if (c.req.query('format') === 'html') {
      return c.html(pdfService.renderProposalHtml(portalRender(c, envp)));
    }
    try {
      const { bytes, filename, cacheHit } = await pdfService.renderProposalPdf(portalRender(c, envp));
      return new Response(Buffer.from(bytes), {
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-disposition': `inline; filename="${filename}"`,
          'x-pdf-cache': cacheHit ? 'hit' : 'miss',
        },
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'PDF rendering engine unavailable', code: 'PDF_ENGINE_UNAVAILABLE' }, 503);
    }
  });

  // ---- Public Contract URLs ----
  router.get('/contract/:token', async c => {
    const track = c.req.query('track') !== '0';
    const payload = await store.getPublicContract(documentToken(c), env.APP_URL, track);
    if (!payload) return c.json({ error: 'Contract not found' }, 404);
    const integrity = contractIntegrity(payload.contract);
    return c.json({
      ...payload,
      integrity,
      certificatePdfUrl: integrity === 'verified' ? payload.certificatePdfUrl : null,
      contract: { ...payload.contract, notes: '', signedUserAgent: null },
    });
  });

  router.post('/contract/:token/sign', async c => {
    const parsed = signContractSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid signature payload' }, 400);
    try {
      const contract = await store.signPublicContract(documentToken(c), {
        documentVersion: parsed.data.documentVersion,
        signerName: parsed.data.signerName,
        signerEmail: parsed.data.signerEmail,
        signerTitle: parsed.data.signerTitle,
        signatureType: parsed.data.signatureType,
        signatureData: parsed.data.signatureData,
        ipAddress: getClientIp(c),
        userAgent: c.req.header('user-agent'),
      });
      if (!contract) return c.json({ error: 'Contract not found' }, 404);
      if (webhookDispatcher) {
        const envp = await store.getPublicContractRenderEnvelope(documentToken(c), env.APP_URL);
        if (envp?.workspaceId) {
          await webhookDispatcher.emit(envp.workspaceId, 'contract.signed', {
            contractId: contract.id,
            contractNumber: contract.contractNumber,
            title: contract.title,
          });
        }
      }
      return c.json({ contract: { ...contract, notes: '', signedUserAgent: null } });
    } catch (err) {
      return handleEngagementError(c, err);
    }
  });

  router.post('/contract/:token/comments', async c => {
    const parsed = createDocumentCommentSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid comment' }, 400);
    const comment = await store.addPublicContractComment(documentToken(c), parsed.data);
    if (!comment) return c.json({ error: 'Contract not found' }, 404);
    return c.json({ comment }, 201);
  });

  router.get('/contract/:token/html', async c => {
    const envp = await store.getPublicContractRenderEnvelope(documentToken(c), env.APP_URL);
    if (!envp) return c.json({ error: 'Contract not found' }, 404);
    return c.html(pdfService.renderContractHtml(portalRender(c, envp)));
  });

  router.get('/contract/:token/pdf', async c => {
    const envp = await store.getPublicContractRenderEnvelope(documentToken(c), env.APP_URL);
    if (!envp) return c.json({ error: 'Contract not found' }, 404);
    if (c.req.query('format') === 'html') {
      return c.html(pdfService.renderContractHtml(portalRender(c, envp)));
    }
    try {
      const { bytes, filename, cacheHit } = await pdfService.renderContractPdf(portalRender(c, envp));
      return new Response(Buffer.from(bytes), {
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-disposition': `inline; filename="${filename}"`,
          'x-pdf-cache': cacheHit ? 'hit' : 'miss',
        },
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'PDF rendering engine unavailable', code: 'PDF_ENGINE_UNAVAILABLE' }, 503);
    }
  });

  router.get('/contract/:token/certificate-pdf', async c => {
    const envp = await store.getPublicContractRenderEnvelope(documentToken(c), env.APP_URL);
    if (!envp) return c.json({ error: 'Contract not found' }, 404);
    const source = (await store.getPublicContract(documentToken(c), env.APP_URL, false))?.contract;
    if (!source || source.pdfVersion !== envp.pdfVersion || contractIntegrity(source) !== 'verified')
      return c.json({ error: 'A verified signature is required for a certificate.' }, 409);
    if (c.req.query('format') === 'html') {
      return c.html(pdfService.renderContractCertificateHtml(portalRender(c, envp)));
    }
    try {
      const { bytes, filename, cacheHit } = await pdfService.renderContractCertificatePdf(portalRender(c, envp));
      return new Response(Buffer.from(bytes), {
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-disposition': `inline; filename="${filename}"`,
          'x-pdf-cache': cacheHit ? 'hit' : 'miss',
        },
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'PDF rendering engine unavailable', code: 'PDF_ENGINE_UNAVAILABLE' }, 503);
    }
  });

  return router;
}

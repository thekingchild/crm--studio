import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import {
  changePortalPasswordSchema,
  createPortalTicketReplySchema,
  createPortalTicketSchema,
  createProjectDiscussionSchema,
  impersonatePortalSchema,
  normalizeProjectPortalVisibility,
  portalLoginSchema,
  portalMagicLinkRequestSchema,
  portalMagicLinkVerifySchema,
  updateContactPortalAccessSchema,
  updatePortalProfileSchema,
  updateProjectPortalVisibilitySchema,
  type PortalSessionPayload,
} from '@crm-studio/shared';
import type { Env } from '../config/env.js';
import { createRequireAuth, extractSessionToken, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import { extractTrustedClientIp } from '../middleware/security.js';
import type { AuthService } from '../services/auth-service.js';
import { EngagementError, type EngagementStore } from '../services/engagement-store.js';
import type { PlatformStore } from '../services/platform-store.js';
import type { PdfService } from '../services/pdf-service.js';
import type { PmStore } from '../services/pm-store.js';
import { PORTAL_SESSION_COOKIE_NAME, type PortalService } from '../services/portal-service.js';
import type { RealtimeEventBus } from '../services/realtime-bus.js';
import { SecurityAccessError, type SecurityAccessService } from '../services/security-access-service.js';
import type { StatementService } from '../services/statement-service.js';

function handlePortalError(c: Context, err: unknown) {
  if (err instanceof EngagementError || err instanceof SecurityAccessError) {
    return c.json({ error: err.message, code: err.code }, err.status as 400 | 401 | 403 | 404 | 409 | 500);
  }
  const msg = err instanceof Error ? err.message : 'Unexpected portal error';
  return c.json({ error: msg, code: 'PORTAL_ERROR' }, 500);
}

function getClientIp(c: Context): string | undefined {
  return extractTrustedClientIp(c);
}

interface PortalContextVariables {
  portal: PortalSessionPayload;
  portalToken: string;
}

function createRequirePortalAuth(portalService: PortalService) {
  return createMiddleware<{ Variables: PortalContextVariables }>(async (c, next) => {
    const token = extractSessionToken(getCookie(c, PORTAL_SESSION_COOKIE_NAME), c.req.header('authorization'));
    if (!token) {
      return c.json({ error: 'Portal authentication required', code: 'PORTAL_UNAUTHENTICATED' }, 401);
    }
    const session = await portalService.resolveSession(token);
    if (!session) {
      return c.json({ error: 'Portal session expired or invalid', code: 'PORTAL_SESSION_INVALID' }, 401);
    }
    c.set('portal', session);
    c.set('portalToken', token);
    await next();
  });
}

function setPortalCookie(c: Context, token: string, env: Env, maxAgeSeconds = 60 * 60 * 24 * 14) {
  setCookie(c, PORTAL_SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: env.NODE_ENV === 'production',
    path: '/',
    maxAge: maxAgeSeconds,
  });
}

/** Staff-side management routes for Contact Portal access, Project Portal visibility & discussions, and Support Tickets. */
export function createStaffPortalManagementRoutes(
  authService: AuthService,
  portalService: PortalService,
  engagementStore: EngagementStore,
  pmStore: PmStore,
  env: Env,
  platformStore?: PlatformStore,
) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use('*', createRequireAuth(authService));

  router.put('/contacts/:id/portal', requirePermission('customers:impersonate'), async c => {
    const parsed = updateContactPortalAccessSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid portal access settings' }, 400);
    const auth = c.get('auth');
    if (c.get('actorType') !== 'user') {
      return c.json({ error: 'Portal identity settings require an interactive staff session.', code: 'FORBIDDEN' }, 403);
    }
    try {
      const contact = await portalService.configureContactPortalAccess(auth.workspace.id, c.req.param('id'), parsed.data);
      return c.json({ contact });
    } catch (err) {
      return handlePortalError(c, err);
    }
  });

  router.post('/contacts/:id/portal/magic-link', requirePermission('customers:write'), async c => {
    const auth = c.get('auth');
    try {
      const result = await portalService.sendMagicLinkToContact(auth.workspace.id, c.req.param('id'), env.APP_URL);
      return c.json(result, 201);
    } catch (err) {
      return handlePortalError(c, err);
    }
  });

  // Privileged Admin Customer Portal Impersonation (audited, short-lived, preserves staff session)
  router.post('/contacts/:id/portal/impersonate', requirePermission('customers:impersonate'), async c => {
    if (c.get('actorType') !== 'user') {
      return c.json({ error: 'Impersonation is only allowed for interactive administrator sessions.', code: 'FORBIDDEN_ACTOR' }, 403);
    }
    const parsed = impersonatePortalSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid impersonation request' }, 400);
    const auth = c.get('auth');
    try {
      const ipAddress = getClientIp(c);
      const { token, session, ttlSeconds } = await portalService.startImpersonation(
        auth.workspace.id,
        c.req.param('id'),
        { id: auth.user.id, name: auth.user.name, email: auth.user.email },
        { reason: parsed.data.reason, ipAddress, userAgent: c.req.header('user-agent') },
      );
      setPortalCookie(c, token, env, ttlSeconds);
      await platformStore?.recordAuditLog({
        workspaceId: auth.workspace.id,
        actorType: 'user',
        actorId: auth.user.id,
        verb: 'portal.impersonation_started',
        entityType: 'contact',
        entityId: session.contact.id,
        metadataJson: {
          staffName: auth.user.name,
          staffEmail: auth.user.email,
          customerId: session.customer.id,
          customerName: session.customer.companyName,
          contactName: session.contact.fullName,
          contactEmail: session.contact.email,
          reason: parsed.data.reason || '',
          ipAddress: ipAddress ?? null,
          expiresAt: session.impersonation?.expiresAt ?? null,
        },
      });
      return c.json({ session, portalUrl: '/portal' }, 201);
    } catch (err) {
      return handlePortalError(c, err);
    }
  });

  router.post('/customers/:id/portal/impersonate', requirePermission('customers:impersonate'), async c => {
    if (c.get('actorType') !== 'user') {
      return c.json({ error: 'Impersonation is only allowed for interactive administrator sessions.', code: 'FORBIDDEN_ACTOR' }, 403);
    }
    const parsed = impersonatePortalSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid impersonation request' }, 400);
    const auth = c.get('auth');
    try {
      const ipAddress = getClientIp(c);
      const { token, session, ttlSeconds } = await portalService.startCustomerImpersonation(
        auth.workspace.id,
        c.req.param('id'),
        { id: auth.user.id, name: auth.user.name, email: auth.user.email },
        { contactId: parsed.data.contactId, reason: parsed.data.reason, ipAddress, userAgent: c.req.header('user-agent') },
      );
      setPortalCookie(c, token, env, ttlSeconds);
      await platformStore?.recordAuditLog({
        workspaceId: auth.workspace.id,
        actorType: 'user',
        actorId: auth.user.id,
        verb: 'portal.impersonation_started',
        entityType: 'customer',
        entityId: session.customer.id,
        metadataJson: {
          staffName: auth.user.name,
          staffEmail: auth.user.email,
          customerId: session.customer.id,
          customerName: session.customer.companyName,
          contactId: session.contact.id,
          contactName: session.contact.fullName,
          contactEmail: session.contact.email,
          reason: parsed.data.reason || '',
          ipAddress: ipAddress ?? null,
          expiresAt: session.impersonation?.expiresAt ?? null,
        },
      });
      return c.json({ session, portalUrl: '/portal' }, 201);
    } catch (err) {
      return handlePortalError(c, err);
    }
  });

  router.patch('/projects/:id/portal-visibility', requirePermission('projects:write'), async c => {
    const parsed = updateProjectPortalVisibilitySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid portal visibility settings' }, 400);
    const auth = c.get('auth');
    const boot = await pmStore.getBootstrap(auth.workspace.id, auth.user.id);
    const existing = boot.projects.find(p => p.id === c.req.param('id'));
    if (!existing) return c.json({ error: 'Project not found' }, 404);
    const merged = normalizeProjectPortalVisibility({ ...(existing.portalVisibility ?? {}), ...parsed.data });
    const updated = await pmStore.updateProject(auth.workspace.id, existing.id, auth.user.id, { portalVisibility: merged });
    return c.json({ project: updated, portalVisibility: merged });
  });

  router.get('/projects/:id/discussions', requirePermission('projects:read'), async c => {
    const auth = c.get('auth');
    const discussions = await engagementStore.listProjectDiscussions(auth.workspace.id, c.req.param('id'), false);
    return c.json({ discussions });
  });

  router.post('/projects/:id/discussions', requirePermission('projects:write'), async c => {
    const parsed = createProjectDiscussionSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid message' }, 400);
    const auth = c.get('auth');
    const discussion = await engagementStore.createProjectDiscussion({
      workspaceId: auth.workspace.id,
      projectId: c.req.param('id'),
      authorType: 'staff',
      authorUserId: auth.user.id,
      authorName: auth.user.name,
      body: parsed.data.body,
      visibleToClient: parsed.data.visibleToClient,
    });
    return c.json({ discussion }, 201);
  });

  return router;
}

/** Client Portal authentication & authenticated portal views (/api/v1/portal/*). */
export function createPortalRoutes(
  portalService: PortalService,
  env: Env,
  securityService?: SecurityAccessService,
  platformStore?: PlatformStore,
  statementService?: StatementService,
  pdfService?: PdfService,
  realtimeBus?: RealtimeEventBus,
) {
  const router = new Hono();

  // ---- Portal Auth (unauthenticated) ----
  router.post('/auth/login', async c => {
    const parsed = portalLoginSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid credentials' }, 400);
    try {
      if (securityService) {
        await securityService.assertTurnstileVerified('portalLogin', parsed.data.turnstileToken, 'portal_login', getClientIp(c));
      }
      const { token, session } = await portalService.loginWithPassword(parsed.data.email, parsed.data.password, {
        ipAddress: getClientIp(c),
        userAgent: c.req.header('user-agent'),
      });
      setPortalCookie(c, token, env);
      return c.json({ session });
    } catch (err) {
      return handlePortalError(c, err);
    }
  });

  router.post('/auth/magic-link', async c => {
    const parsed = portalMagicLinkRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Valid email is required' }, 400);
    try {
      if (securityService) {
        await securityService.assertTurnstileVerified('portalLogin', parsed.data.turnstileToken, 'portal_login', getClientIp(c));
      }
      const result = await portalService.requestMagicLink(parsed.data.email, env.APP_URL);
      // Include preview token/link in non-production environments (or when SMTP isn't configured) for frictionless testing/self-hosted dev
      const includeDevPreview = env.NODE_ENV !== 'production';
      return c.json({
        ok: true,
        message: 'If your portal email is active, a one-time magic sign-in link has been prepared.',
        ...(includeDevPreview && result.magicUrl ? { devMagicUrl: result.magicUrl, devMagicToken: result.magicToken } : {}),
      });
    } catch (err) {
      return handlePortalError(c, err);
    }
  });

  router.post('/auth/magic-link/verify', async c => {
    const parsed = portalMagicLinkVerifySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid magic token' }, 400);
    try {
      const { token, session } = await portalService.verifyMagicLink(parsed.data.token, {
        ipAddress: getClientIp(c),
        userAgent: c.req.header('user-agent'),
      });
      setPortalCookie(c, token, env);
      return c.json({ session });
    } catch (err) {
      return handlePortalError(c, err);
    }
  });

  const endPortalSession = async (c: Context) => {
    const token = extractSessionToken(getCookie(c, PORTAL_SESSION_COOKIE_NAME), c.req.header('authorization'));
    const ended = token ? await portalService.logout(token) : null;
    deleteCookie(c, PORTAL_SESSION_COOKIE_NAME, { path: '/' });
    if (ended?.impersonatedByUserId) {
      await platformStore?.recordAuditLog({
        workspaceId: ended.workspaceId,
        actorType: 'user',
        actorId: ended.impersonatedByUserId,
        verb: 'portal.impersonation_ended',
        entityType: 'customer',
        entityId: ended.customerId,
        metadataJson: {
          contactId: ended.contactId,
          staffEmail: ended.impersonatedByEmail ?? null,
        },
      });
    }
    return c.json({
      ok: true,
      wasImpersonating: Boolean(ended?.impersonatedByUserId),
      returnUrl: ended?.impersonatedByUserId ? `/customers/${ended.customerId}` : '/portal',
    });
  };

  router.post('/auth/logout', endPortalSession);
  router.post('/impersonation/exit', endPortalSession);

  // ---- Authenticated Portal Routes ----
  const authed = new Hono<{ Variables: PortalContextVariables }>();
  authed.use('*', createRequirePortalAuth(portalService));

  authed.get('/auth/me', c => c.json({ session: c.get('portal') }));

  authed.get('/profile', async c => {
    try {
      const profile = await portalService.getProfile(c.get('portal'));
      return c.json({ profile });
    } catch (err) {
      return handlePortalError(c, err);
    }
  });

  authed.patch('/profile', async c => {
    const parsed = updatePortalProfileSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid profile update' }, 400);
    try {
      const result = await portalService.updateProfile(c.get('portal'), parsed.data);
      return c.json(result);
    } catch (err) {
      return handlePortalError(c, err);
    }
  });

  authed.post('/profile/password', async c => {
    const parsed = changePortalPasswordSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid password request' }, 400);
    try {
      await portalService.changePassword(c.get('portal'), parsed.data);
      return c.json({ ok: true });
    } catch (err) {
      return handlePortalError(c, err);
    }
  });

  authed.get('/dashboard', async c => {
    try {
      const data = await portalService.getDashboard(c.get('portal'));
      return c.json(data);
    } catch (err) {
      return handlePortalError(c, err);
    }
  });

  authed.get('/projects', async c => {
    try {
      const projects = await portalService.listProjects(c.get('portal'));
      return c.json({ projects });
    } catch (err) {
      return handlePortalError(c, err);
    }
  });

  authed.get('/projects/:id', async c => {
    try {
      const project = await portalService.getProjectDetail(c.get('portal'), c.req.param('id'));
      if (!project) return c.json({ error: 'Project not found' }, 404);
      return c.json({ project });
    } catch (err) {
      return handlePortalError(c, err);
    }
  });

  authed.post('/projects/:id/discussions', async c => {
    const parsed = createProjectDiscussionSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid discussion message' }, 400);
    try {
      const discussion = await portalService.postProjectDiscussion(c.get('portal'), c.req.param('id'), parsed.data.body);
      return c.json({ discussion }, 201);
    } catch (err) {
      return handlePortalError(c, err);
    }
  });

  authed.get('/proposals', async c => {
    try {
      const proposals = await portalService.listProposals(c.get('portal'));
      return c.json({ proposals });
    } catch (err) {
      return handlePortalError(c, err);
    }
  });

  authed.get('/estimates', async c => {
    try {
      const estimates = await portalService.listEstimates(c.get('portal'));
      return c.json({ estimates });
    } catch (err) {
      return handlePortalError(c, err);
    }
  });

  authed.get('/invoices', async c => {
    try {
      const result = await portalService.listInvoicesAndPayments(c.get('portal'));
      return c.json(result);
    } catch (err) {
      return handlePortalError(c, err);
    }
  });

  authed.get('/credit-notes', async c => {
    try {
      const creditNotes = await portalService.listCreditNotes(c.get('portal'));
      return c.json({ creditNotes });
    } catch (err) {
      return handlePortalError(c, err);
    }
  });

  authed.get('/contracts', async c => {
    try {
      const contracts = await portalService.listContracts(c.get('portal'));
      return c.json({ contracts });
    } catch (err) {
      return handlePortalError(c, err);
    }
  });

  authed.get('/departments', async c => {
    try {
      const departments = await portalService.listPublicDepartments(c.get('portal'));
      return c.json({ departments });
    } catch (err) {
      return handlePortalError(c, err);
    }
  });

  authed.get('/tickets', async c => {
    try {
      const tickets = await portalService.listTickets(c.get('portal'));
      return c.json({ tickets });
    } catch (err) {
      return handlePortalError(c, err);
    }
  });

  authed.post('/tickets', async c => {
    const parsed = createPortalTicketSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid ticket payload' }, 400);
    try {
      const portal = c.get('portal');
      const ticket = await portalService.createTicket(portal, parsed.data);
      realtimeBus?.publish({ workspaceId: portal.workspace.id, channel: 'helpdesk', action: 'portal_ticket_created', actorId: null, path: '/api/v1/tickets' });
      return c.json({ ticket }, 201);
    } catch (err) {
      return handlePortalError(c, err);
    }
  });

  authed.post('/tickets/:id/replies', async c => {
    const parsed = createPortalTicketReplySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid reply' }, 400);
    try {
      const portal = c.get('portal');
      const reply = await portalService.replyTicket(portal, c.req.param('id'), parsed.data.body, parsed.data.bodyHtml);
      realtimeBus?.publish({ workspaceId: portal.workspace.id, channel: 'helpdesk', action: 'portal_ticket_replied', actorId: null, path: '/api/v1/tickets' });
      return c.json({ reply }, 201);
    } catch (err) {
      return handlePortalError(c, err);
    }
  });

  authed.get('/statement', async c => {
    const portal = c.get('portal');
    if (!portal.contact.permissions.invoices) {
      return c.json({ error: 'Missing portal permission: invoices', code: 'FORBIDDEN' }, 403);
    }
    if (!statementService) return c.json({ error: 'Statement service unavailable' }, 503);
    const statement = await statementService.buildCustomerStatement(portal.workspace.id, portal.customer.id, {
      fromDate: c.req.query('from') || undefined,
      toDate: c.req.query('to') || undefined,
      currency: c.req.query('currency') || undefined,
    });
    if (!statement) return c.json({ error: 'Customer not found' }, 404);
    return c.json({ statement });
  });

  authed.get('/statement/html', async c => {
    const portal = c.get('portal');
    if (!portal.contact.permissions.invoices) {
      return c.json({ error: 'Missing portal permission: invoices', code: 'FORBIDDEN' }, 403);
    }
    if (!statementService || !pdfService) return c.json({ error: 'Statement service unavailable' }, 503);
    const data = await statementService.getStatementRenderInput(portal.workspace.id, portal.customer.id, {
      fromDate: c.req.query('from') || undefined,
      toDate: c.req.query('to') || undefined,
      currency: c.req.query('currency') || undefined,
    });
    if (!data) return c.json({ error: 'Customer not found' }, 404);
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self' https: data:; frame-ancestors 'self'",
    );
    return c.html(pdfService.renderCustomerStatementHtml(data.renderInput));
  });

  authed.get('/statement/pdf', async c => {
    const portal = c.get('portal');
    if (!portal.contact.permissions.invoices) {
      return c.json({ error: 'Missing portal permission: invoices', code: 'FORBIDDEN' }, 403);
    }
    if (!statementService || !pdfService) return c.json({ error: 'Statement service unavailable' }, 503);
    const data = await statementService.getStatementRenderInput(portal.workspace.id, portal.customer.id, {
      fromDate: c.req.query('from') || undefined,
      toDate: c.req.query('to') || undefined,
      currency: c.req.query('currency') || undefined,
    });
    if (!data) return c.json({ error: 'Customer not found' }, 404);
    try {
      const { bytes, filename } = await pdfService.renderCustomerStatementPdf(
        data.renderInput,
        `Statement_${data.statement.fromDate}_${data.statement.toDate}`,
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
      return c.json({ error: err instanceof Error ? err.message : 'PDF engine unavailable', code: 'PDF_ENGINE_UNAVAILABLE' }, 503);
    }
  });

  router.route('/', authed);
  return router;
}

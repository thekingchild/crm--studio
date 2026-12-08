import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import {
  createPortalTicketReplySchema,
  createPortalTicketSchema,
  createProjectDiscussionSchema,
  normalizeProjectPortalVisibility,
  PORTAL_TICKET_STATUSES,
  portalLoginSchema,
  portalMagicLinkRequestSchema,
  portalMagicLinkVerifySchema,
  updateContactPortalAccessSchema,
  updateProjectPortalVisibilitySchema,
  type PortalSessionPayload,
  type PortalTicketStatus,
} from '@crm-studio/shared';
import type { Env } from '../config/env.js';
import { createRequireAuth, extractSessionToken, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import { EngagementError, type EngagementStore } from '../services/engagement-store.js';
import type { PmStore } from '../services/pm-store.js';
import { PORTAL_SESSION_COOKIE_NAME, type PortalService } from '../services/portal-service.js';

function handlePortalError(c: Context, err: unknown) {
  if (err instanceof EngagementError) {
    return c.json({ error: err.message, code: err.code }, err.status as 400 | 401 | 403 | 404 | 409 | 500);
  }
  const msg = err instanceof Error ? err.message : 'Unexpected portal error';
  return c.json({ error: msg, code: 'PORTAL_ERROR' }, 500);
}

function getClientIp(c: Context): string | undefined {
  return c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || c.req.header('x-real-ip') || undefined;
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

function setPortalCookie(c: Context, token: string, env: Env) {
  setCookie(c, PORTAL_SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: env.NODE_ENV === 'production',
    path: '/',
    maxAge: 60 * 60 * 24 * 14,
  });
}

/** Staff-side management routes for Contact Portal access, Project Portal visibility & discussions, and Support Tickets. */
export function createStaffPortalManagementRoutes(
  authService: AuthService,
  portalService: PortalService,
  engagementStore: EngagementStore,
  pmStore: PmStore,
  env: Env,
) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use('*', createRequireAuth(authService));

  router.put('/contacts/:id/portal', requirePermission('customers:write'), async c => {
    const parsed = updateContactPortalAccessSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid portal access settings' }, 400);
    const auth = c.get('auth');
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
      const result = await portalService.generateMagicLinkForContact(auth.workspace.id, c.req.param('id'), env.APP_URL);
      return c.json(result, 201);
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

  // Staff access to client support tickets (for Customer 360° & Helpdesk continuity)
  router.get('/tickets', requirePermission('tickets:read'), async c => {
    const auth = c.get('auth');
    const tickets = await engagementStore.listPortalTickets(auth.workspace.id, {
      customerId: c.req.query('customerId') || undefined,
      status: c.req.query('status') || undefined,
    });
    return c.json({ tickets });
  });

  router.post('/tickets/:id/replies', requirePermission('tickets:write'), async c => {
    const parsed = createPortalTicketReplySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid reply' }, 400);
    const auth = c.get('auth');
    const reply = await engagementStore.replyPortalTicket({
      workspaceId: auth.workspace.id,
      ticketId: c.req.param('id'),
      authorType: 'staff',
      authorUserId: auth.user.id,
      authorName: auth.user.name,
      body: parsed.data.body,
      nextStatus: 'answered',
    });
    if (!reply) return c.json({ error: 'Ticket not found' }, 404);
    return c.json({ reply }, 201);
  });

  router.patch('/tickets/:id/status', requirePermission('tickets:write'), async c => {
    const body = (await c.req.json().catch(() => ({}))) as { status?: string };
    if (!body.status || !PORTAL_TICKET_STATUSES.includes(body.status as PortalTicketStatus)) {
      return c.json({ error: 'Invalid ticket status' }, 400);
    }
    const auth = c.get('auth');
    const ticket = await engagementStore.updatePortalTicketStatus(auth.workspace.id, c.req.param('id'), body.status as PortalTicketStatus);
    if (!ticket) return c.json({ error: 'Ticket not found' }, 404);
    return c.json({ ticket });
  });

  return router;
}

/** Client Portal authentication & authenticated portal views (/api/v1/portal/*). */
export function createPortalRoutes(portalService: PortalService, env: Env) {
  const router = new Hono();

  // ---- Portal Auth (unauthenticated) ----
  router.post('/auth/login', async c => {
    const parsed = portalLoginSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid credentials' }, 400);
    try {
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

  router.post('/auth/logout', async c => {
    const token = extractSessionToken(getCookie(c, PORTAL_SESSION_COOKIE_NAME), c.req.header('authorization'));
    if (token) await portalService.logout(token);
    deleteCookie(c, PORTAL_SESSION_COOKIE_NAME, { path: '/' });
    return c.json({ ok: true });
  });

  // ---- Authenticated Portal Routes ----
  const authed = new Hono<{ Variables: PortalContextVariables }>();
  authed.use('*', createRequirePortalAuth(portalService));

  authed.get('/auth/me', c => c.json({ session: c.get('portal') }));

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
      const ticket = await portalService.createTicket(c.get('portal'), parsed.data);
      return c.json({ ticket }, 201);
    } catch (err) {
      return handlePortalError(c, err);
    }
  });

  authed.post('/tickets/:id/replies', async c => {
    const parsed = createPortalTicketReplySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid reply' }, 400);
    try {
      const reply = await portalService.replyTicket(c.get('portal'), c.req.param('id'), parsed.data.body);
      return c.json({ reply }, 201);
    } catch (err) {
      return handlePortalError(c, err);
    }
  });

  router.route('/', authed);
  return router;
}

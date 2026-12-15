import { z } from 'zod';
import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import {
  portalChangeSchema,
  confirmPortalChangeSchema,
  renewalConsentSchema,
  MAX_PORTABLE_BACKUP_FILE_MIB,
  projectReviewSchema,
  reviewDecisionSchema,
  reviewCommentSchema,
  reviewMilestoneSchema,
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
import { BillingError } from '../services/billing-store.js';
import type { Env } from '../config/env.js';
import { createRequireAuth, extractSessionToken, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import { extractTrustedClientIp } from '../middleware/security.js';
import type { FileStore } from '../services/file-store.js';
import type { StorageService } from '../services/storage-service.js';
import type { AuthService } from '../services/auth-service.js';
import { EngagementError, type EngagementStore } from '../services/engagement-store.js';
import type { PlatformStore } from '../services/platform-store.js';
import type { PdfService } from '../services/pdf-service.js';
import type { PmStore } from '../services/pm-store.js';
import { PORTAL_SESSION_COOKIE_NAME, type PortalService } from '../services/portal-service.js';
import type { RealtimeEventBus } from '../services/realtime-bus.js';
import { SecurityAccessError, type SecurityAccessService } from '../services/security-access-service.js';
import { sanitizeFileName, validateUpload } from './files.js';
import type { ProjectReviews } from '../services/project-reviews.js';
import type { InsuranceDelivery } from '../services/brokerage-delivery.js';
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
    c.header('Cache-Control', 'private, no-store');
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

async function reviewResponse(c: Context, action: () => Promise<unknown>, status: 200 | 201 = 200) {
  if (!z.uuid().safeParse(c.req.param('id')).success) return c.json({ error: 'Invalid project ID.' }, 400);
  c.header('Cache-Control', 'private, no-store');
  try {
    const result = await action();
    if (result instanceof Response) return result;
    return c.json(result as object, status);
  } catch (e) {
    if (e instanceof z.ZodError) return c.json({ error: e.issues[0]?.message || 'Invalid review.' }, 400);
    if (e instanceof EngagementError) return handlePortalError(c, e);
    return c.json({ error: 'The review service is unavailable. Refresh and try again.' }, 503);
  }
}

function reviewAttachment({ bytes, name }: { bytes: Uint8Array; name: string }) {
  return new Response(Buffer.from(bytes), {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(name),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    },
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
  reviews?: ProjectReviews,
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

  router.post('/projects/:id/milestones', requirePermission('projects:write'), c =>
    reviewResponse(c, async () => {
      const { workspace, user } = c.get('auth');
      const id = c.req.param('id');
      const input = reviewMilestoneSchema.parse(await c.req.json().catch(() => null));
      const project = (await pmStore.getBootstrap(workspace.id, user.id)).projects.find(p => p.id === id && !p.isArchived);
      if (!project) return c.json({ error: 'Project not found.' }, 404);
      const milestone = await pmStore.createMilestone(workspace.id, id, input);
      return c.json({ milestone }, 201);
    }),
  );
  if (reviews) {
    const staff = (c: Context<{ Variables: AuthContextVariables }>) => ({
      workspaceId: c.get('auth').workspace.id,
      staffId: c.get('auth').user.id,
      projectId: c.req.param('id')!,
    });
    router.use('/projects/:id/reviews/*', requirePermission('projects:read'), requirePermission('customers:read'));
    router.get('/projects/:id/reviews', c => reviewResponse(c, () => reviews.list(staff(c))));
    router.get('/projects/:id/reviews/:reviewId/download', c =>
      reviewResponse(c, async () => reviewAttachment(await reviews.download(staff(c), c.req.param('reviewId')))),
    );
    router.post('/projects/:id/reviews', requirePermission('projects:write'), c =>
      reviewResponse(
        c,
        async () => {
          const form = await c.req.formData().catch(() => null);
          const file = form?.get('file');
          if (!form || !(file instanceof File)) return c.json({ error: 'Choose a file to review.' }, 400);
          const input = projectReviewSchema.parse({
            milestoneId: form.get('milestoneId'),
            reviewerId: form.get('reviewerId'),
            replacesId: form.get('replacesId') ?? undefined,
            message: form.get('message') ?? '',
          });
          const limit = Math.min(env.MAX_UPLOAD_MB, MAX_PORTABLE_BACKUP_FILE_MIB);
          if (file.size > limit * 1024 * 1024) return c.json({ error: 'File exceeds the upload limit.' }, 400);
          const name = sanitizeFileName(file.name);
          const bytes = new Uint8Array(await file.arrayBuffer());
          const mimeType = file.type || 'application/octet-stream';
          const error = await validateUpload(name, mimeType, bytes, limit);
          if (error) return c.json({ error }, 400);
          const review = await reviews.publish(staff(c), input, { bytes, name, mimeType });
          return { review };
        },
        201,
      ),
    );
    router.post('/projects/:id/reviews/:reviewId/comments', requirePermission('projects:write'), c =>
      reviewResponse(c, async () => reviews.comment(staff(c), c.req.param('reviewId'), reviewCommentSchema.parse(await c.req.json().catch(() => null))), 201),
    );
  }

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
  files?: FileStore,
  storage?: StorageService,
  reviews?: ProjectReviews,
  insurance?: InsuranceDelivery,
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

  authed.get('/insurance', async c => {
    c.header('Cache-Control', 'private, no-store');
    return c.json({ documents: (await insurance?.portal(c.get('portal'))) ?? [] });
  });
  authed.get('/insurance/:id', async c => {
    c.header('Cache-Control', 'private, no-store');
    try {
      const bytes = await insurance?.download(c.get('portal'), c.req.param('id'));
      if (bytes)
        return c.body(new Uint8Array(bytes), 200, {
          'Content-Type': 'application/pdf',
          'Content-Disposition': 'attachment; filename="insurance.pdf"',
          'X-Content-Type-Options': 'nosniff',
        });
    } catch {
      /* Never reveal another contact's document or rendering context. */
    }
    return c.json({ error: 'Document unavailable.' }, 404);
  });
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

  if (reviews) {
    const client = (c: Context<{ Variables: PortalContextVariables }>) => ({
      workspaceId: c.get('portal').workspace.id,
      portal: c.get('portal'),
      projectId: c.req.param('id')!,
    });
    authed.get('/projects/:id/reviews', c => reviewResponse(c, () => reviews.list(client(c))));
    authed.get('/projects/:id/reviews/:reviewId/download', c =>
      reviewResponse(c, async () => reviewAttachment(await reviews.download(client(c), c.req.param('reviewId')))),
    );
    authed.post('/projects/:id/reviews/:reviewId/comments', c =>
      reviewResponse(c, async () => reviews.comment(client(c), c.req.param('reviewId'), reviewCommentSchema.parse(await c.req.json().catch(() => null))), 201),
    );
    authed.post('/projects/:id/reviews/:reviewId/decision', c =>
      reviewResponse(c, async () => reviews.decide(client(c), c.req.param('reviewId'), reviewDecisionSchema.parse(await c.req.json().catch(() => null)))),
    );
  }

  authed.get('/projects/:id/files/:fileId/download', async c => {
    try {
      const session = c.get('portal');
      portalService.assertPermission(session, 'documents');
      const project = await portalService.getProjectDetail(session, c.req.param('id'));
      const fileId = c.req.param('fileId');
      if (!project?.files.some(f => f.id === fileId)) return c.json({ error: 'Shared file not found' }, 404);
      const file = await files?.getFile(session.workspace.id, fileId);
      if (!file || file.projectId !== project.id || file.taskId || !file.storageKey.startsWith('workspaces/' + session.workspace.id + '/files/'))
        return c.json({ error: 'Shared file not found' }, 404);
      const bytes = await storage?.getObject(file.storageKey);
      if (!bytes) return c.json({ error: 'Stored file unavailable' }, 404);
      return new Response(Buffer.from(bytes), {
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(file.name),
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'private, no-store',
        },
      });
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

  function subscriptionError(c: Context, err: unknown) {
    if (err instanceof EngagementError) return handlePortalError(c, err);
    if (err instanceof BillingError) return c.json({ error: err.message, code: err.code }, err.status as 400 | 403 | 404 | 409);
    return c.json({ error: 'Subscription service unavailable. Please try again.' }, 503);
  }
  authed.get('/subscriptions', async c => {
    try {
      return c.json({ subscriptions: await portalService.listSubscriptions(c.get('portal')) });
    } catch (err) {
      return subscriptionError(c, err);
    }
  });
  for (const step of ['preview', 'accept'] as const) {
    authed.post('/subscriptions/:id/changes/' + step, async c => {
      const schema = step === 'preview' ? portalChangeSchema : confirmPortalChangeSchema;
      const parsed = schema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success || !z.uuid().safeParse(c.req.param('id')).success || (parsed.data.action === 'cancel') === !!parsed.data.targetPriceId)
        return c.json({ error: 'Choose an available change and confirm the reviewed terms.' }, 400);
      try {
        return c.json(await portalService.changeSubscription(c.get('portal'), c.req.param('id')!, parsed.data));
      } catch (err) {
        return subscriptionError(c, err);
      }
    });
  }

  authed.post('/renewals/:id', async c => {
    const parsed = renewalConsentSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success || !z.uuid().safeParse(c.req.param('id')).success) return c.json({ error: 'Invalid collection decision.' }, 400);
    try {
      await portalService.decideRenewal(c.get('portal'), c.req.param('id'), parsed.data);
      return c.json({ ok: true });
    } catch (err) {
      if (err instanceof EngagementError) return handlePortalError(c, err);
      return c.json({ error: 'Unable to save automatic payment settings. Refresh invoices and try again.' }, 503);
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

  authed.use('/statement/*', async (c, next) => {
    const { permissions } = c.get('portal').contact;
    if (!permissions.invoices || !permissions.credit_notes || (!c.req.path.endsWith('/statement') && !permissions.documents)) {
      return c.json({ error: 'Statements require invoices and credit notes. Downloads also require documents.', code: 'FORBIDDEN' }, 403);
    }
    const parsed = z
      .object({
        from: z.iso.date().optional(),
        to: z.iso.date().optional(),
        currency: z
          .string()
          .regex(/^[a-z]{3}$/i)
          .optional(),
      })
      .safeParse(c.req.query());
    if (!parsed.success || (parsed.data.from && parsed.data.from > (parsed.data.to ?? new Date().toISOString().slice(0, 10)))) {
      return c.json({ error: 'Choose a valid statement period and currency.' }, 400);
    }
    c.header('Cache-Control', 'private, no-store');
    await next();
  });

  authed.get('/statement', async c => {
    const portal = c.get('portal');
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
        `Statement_${data.statement.currency}_${data.statement.fromDate}_${data.statement.toDate}`,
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

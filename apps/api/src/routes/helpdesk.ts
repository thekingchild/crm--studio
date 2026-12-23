import { Hono, type Context } from 'hono';
import { applyListQuery, parseListQuery } from '../lib/pagination.js';
import {
  ACTIVE_HELPDESK_TICKET_STATUSES,
  createCannedReplySchema,
  createKbArticleSchema,
  createKbCategorySchema,
  createSlaContractSchema,
  createSlaPolicySchema,
  createStaffTicketReplySchema,
  createStaffTicketSchema,
  createTicketDepartmentSchema,
  createTicketLinkedTaskSchema,
  emailPipeInboundSchema,
  hasPermission,
  PORTAL_TICKET_PRIORITIES,
  PORTAL_TICKET_STATUSES,
  updateCannedReplySchema,
  updateKbArticleSchema,
  updateKbCategorySchema,
  updateSlaContractSchema,
  updateSlaPolicySchema,
  updateStaffTicketSchema,
  updateTicketDepartmentSchema,
  upsertEmailPipingConfigSchema,
  voteKbArticleSchema,
  type KbArticleStatus,
  type KbVisibility,
  type PortalTicketPriority,
  type PortalTicketStatus,
} from '@crm-studio/shared';
import { buildCustomerEmailMap, customerMatchesEmail, customerSearchTokens } from '../lib/customer-search.js';
import { sha256Hex } from '../lib/crypto.js';
import { testImapConnection } from '../lib/imap-test.js';
import { sanitizeHtml } from '../lib/sanitize.js';
import { createRequireAuth, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import type { CrmStore } from '../services/crm-store.js';
import { HelpdeskError, type HelpdeskStore } from '../services/helpdesk-store.js';
import type { NotificationService } from '../services/notification-service.js';
import type { HelpdeskQueueDispatcher } from '../services/queue-producers.js';
import type { RealtimeEventBus } from '../services/realtime-bus.js';
import type { WebhookDispatcher } from '../services/webhook-dispatcher.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function handleHelpdeskError(c: Context, err: unknown) {
  if (err instanceof HelpdeskError) {
    return c.json({ error: err.message, code: err.code }, err.status as 400 | 401 | 403 | 404 | 409);
  }
  throw err;
}

export function createHelpdeskWebhookRoutes(
  helpdeskStore: HelpdeskStore,
  notificationService?: NotificationService,
  webhookDispatcher?: WebhookDispatcher,
  realtimeBus?: RealtimeEventBus,
  onAutomationEvent?: (ws: string, trigger: string, payload: Record<string, unknown>) => Promise<void>,
) {
  const router = new Hono();

  // Inbound Email Piping Webhook (from SendGrid Inbound Parse, Mailgun, Postmark Inbound, Cloudflare Email Workers, or IMAP bridge)
  router.post('/tickets/email-pipe', async c => {
    const parsed = emailPipeInboundSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid inbound email payload' }, 400);

    const secret = c.req.header('x-email-pipe-secret') ?? c.req.query('secret');
    const workspaceId = await helpdeskStore.verifyEmailPipeSecret(secret, parsed.data.workspaceId);
    if (!workspaceId) {
      return c.json({ error: 'Invalid or disabled email piping secret' }, 401);
    }

    try {
      const result = await helpdeskStore.ingestPipedEmail(parsed.data, workspaceId);
      if (notificationService && result.action === 'created') {
        void notificationService.notifyTicket(workspaceId, 'ticket.created', {
          ticketId: result.ticket.id,
          ticketNumber: result.ticket.ticketNumber,
          ticketSubject: result.ticket.subject,
          customerId: result.ticket.customerId,
          contactId: result.ticket.contactId,
        });
      }
      if (result.action !== 'duplicate') {
        realtimeBus?.publish({ workspaceId, channel: 'helpdesk', action: 'email_imported', actorId: null, path: '/api/v1/tickets' });
      }
      if (result.action === 'created') {
        const { id, ticketNumber, subject, customerId, customerName, department, priority, status, slaTierName, slaCoverage } = result.ticket;
        await webhookDispatcher?.emit(workspaceId, 'ticket.created', {
          ticketId: id,
          ticketNumber,
          subject,
          customerId,
          customerName,
          department,
          priority,
          status,
          source: 'email',
          viaImap: false,
          slaTierName: slaTierName || 'Standard',
          slaCoverage: slaCoverage || 'none',
        });
      }
      if (result.action === 'replied') {
        const ticket = result.ticket;
        const reply = ticket.replies
          .slice()
          .reverse()
          .find(
            r => r.authorType === 'client' && !r.isInternal && r.source === 'email' && (!parsed.data.messageId || r.emailMessageId === parsed.data.messageId),
          );
        if (reply)
          await onAutomationEvent?.(workspaceId, 'ticket.replied', {
            ticketId: ticket.id,
            ticketNumber: ticket.ticketNumber,
            subject: ticket.subject,
            department: ticket.department,
            status: ticket.status,
            priority: ticket.priority,
            customerId: ticket.customerId,
            customerName: ticket.customerName,
            email: parsed.data.fromEmail,
            replyId: reply.id,
            source: 'email',
            viaImap: false,
            authorType: 'client',
            isInternal: false,
            emailMessageId: parsed.data.messageId,
          });
      }
      return c.json(result, result.action === 'created' ? 201 : 200);
    } catch (err) {
      return handleHelpdeskError(c, err);
    }
  });

  return router;
}

export function createPublicKbRoutes(helpdeskStore: HelpdeskStore) {
  const router = new Hono();

  router.get('/kb', async c => {
    const category = c.req.query('category') || undefined;
    const search = c.req.query('q') || undefined;
    const result = await helpdeskStore.listPublicKb({ categorySlug: category, search });
    return c.json({ categories: result.categories, articles: result.articles });
  });

  router.get('/kb/articles/:slug', async c => {
    const found = await helpdeskStore.getPublicKbArticle(c.req.param('slug'));
    if (!found) return c.json({ error: 'Article not found' }, 404);
    return c.json({ article: found.article });
  });

  router.post('/kb/articles/:slug/vote', async c => {
    const parsed = voteKbArticleSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Invalid vote payload' }, 400);
    const found = await helpdeskStore.getPublicKbArticle(c.req.param('slug'));
    if (!found) return c.json({ error: 'Article not found' }, 404);
    const ip = c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || c.req.header('x-real-ip') || 'anon';
    const ua = c.req.header('user-agent') || '';
    const fingerprint = sha256Hex(`${ip}:${ua}:${c.req.param('slug')}`);
    const article = await helpdeskStore.voteKbArticle(found.workspaceId, c.req.param('slug'), fingerprint, parsed.data.helpful);
    return c.json({ article });
  });

  return router;
}

export function createHelpdeskRoutes(
  authService: AuthService,
  helpdeskStore: HelpdeskStore,
  notificationService?: NotificationService,
  webhookDispatcher?: WebhookDispatcher,
  onAutomationEvent?: (workspaceId: string, trigger: string, payload: Record<string, unknown>) => Promise<void> | void,
  helpdeskQueueDispatcher?: HelpdeskQueueDispatcher,
  crmStore?: CrmStore,
) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use('*', createRequireAuth(authService));

  // ---- Ticket Departments ----
  router.get('/tickets/departments', requirePermission('tickets:read'), async c => {
    const { workspace } = c.get('auth');
    const departments = await helpdeskStore.listDepartments(workspace.id);
    return c.json({ departments });
  });

  router.post('/tickets/departments', requirePermission('tickets:write'), async c => {
    const input = await c.req.json().catch(() => null);
    const parsed = createTicketDepartmentSchema.safeParse(input);
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid department' }, 400);
    const { user, workspace } = c.get('auth');
    if (Object.keys(input).some(key => key.startsWith('imap')) && user.role.key !== 'owner' && !hasPermission(user.role.permissions, 'workspace:manage')) {
      return c.json({ error: 'Mailbox settings require workspace management permission.', code: 'FORBIDDEN' }, 403);
    }
    const department = await helpdeskStore.createDepartment(workspace.id, parsed.data);
    return c.json({ department }, 201);
  });

  router.patch('/tickets/departments/:id', requirePermission('tickets:write'), async c => {
    const parsed = updateTicketDepartmentSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid department update' }, 400);
    const { user, workspace } = c.get('auth');
    if (
      Object.keys(parsed.data).some(key => key.startsWith('imap')) &&
      user.role.key !== 'owner' &&
      !hasPermission(user.role.permissions, 'workspace:manage')
    ) {
      return c.json({ error: 'Mailbox settings require workspace management permission.', code: 'FORBIDDEN' }, 403);
    }
    try {
      const department = await helpdeskStore.updateDepartment(workspace.id, c.req.param('id'), parsed.data);
      if (!department) return c.json({ error: 'Department not found' }, 404);
      return c.json({ department });
    } catch (error) {
      return handleHelpdeskError(c, error);
    }
  });

  router.delete('/tickets/departments/:id', requirePermission('tickets:write'), async c => {
    const { workspace } = c.get('auth');
    const deleted = await helpdeskStore.deleteDepartment(workspace.id, c.req.param('id'));
    if (!deleted) return c.json({ error: 'Department not found' }, 404);
    return c.json({ ok: true });
  });

  router.post('/tickets/departments/:id/test-imap', requirePermission('workspace:manage'), async c => {
    const { workspace } = c.get('auth');
    const override = (await c.req.json().catch(() => ({}))) as {
      imapHost?: string;
      imapPort?: number;
      imapSecure?: boolean;
      imapUser?: string;
      imapPassword?: string;
      imapFolder?: string;
    };
    const saved = await helpdeskStore.getDepartmentImapCredentials(workspace.id, c.req.param('id'));
    if (!saved) return c.json({ error: 'Department not found' }, 404);
    const targetHost = override.imapHost?.trim() || saved.host;
    const targetPort = override.imapPort ?? saved.port;
    const targetUser = override.imapUser?.trim() || saved.user;
    const targetSecure = override.imapSecure ?? saved.secure;
    // Prevent credential exfiltration: never send stored password if host/port/user was overridden
    const targetChanged =
      targetHost.toLowerCase() !== saved.host.trim().toLowerCase() ||
      Number(targetPort) !== Number(saved.port) ||
      targetUser !== saved.user.trim() ||
      targetSecure !== saved.secure;
    const password = override.imapPassword || (targetChanged ? '' : saved.password);
    if (targetChanged && !override.imapPassword) {
      return c.json(
        {
          ok: false,
          message: 'Enter the IMAP password when testing a different host, port, username, or TLS mode.',
          latencyMs: 0,
        },
        400,
      );
    }
    const result = await testImapConnection({
      host: targetHost,
      port: targetPort,
      secure: targetSecure,
      user: targetUser,
      password,
      folder: override.imapFolder?.trim() || saved.folder,
    });
    return c.json(result, result.ok ? 200 : 400);
  });

  // Trigger immediate IMAP inbox sync via worker for a single department or all workspace IMAP mailboxes
  router.post('/tickets/departments/:id/poll-imap', requirePermission('tickets:write'), async c => {
    const deptId = c.req.param('id');
    if (!UUID_RE.test(deptId)) return c.json({ error: 'Invalid department ID' }, 400);
    const { workspace } = c.get('auth');
    const saved = await helpdeskStore.getDepartmentImapCredentials(workspace.id, deptId);
    if (!saved) return c.json({ error: 'Department not found' }, 404);
    if (!saved.host || !saved.user) {
      return c.json({ error: 'Configure and save IMAP host and username on this department first.' }, 400);
    }
    if (!helpdeskQueueDispatcher) {
      return c.json({ error: 'Background worker queue is not enabled in this environment.' }, 503);
    }
    const result = await helpdeskQueueDispatcher.triggerImapPoll({
      workspaceId: workspace.id,
      departmentId: deptId,
    });
    return c.json(result, result.errors && result.errors.length > 0 ? 400 : 200);
  });

  router.post('/tickets/imap/backfill', requirePermission('workspace:manage'), async c => {
    if (!helpdeskQueueDispatcher) return c.json({ error: 'Background worker queue is not enabled' }, 503);
    const result = await helpdeskQueueDispatcher.triggerImapPoll({ workspaceId: c.get('auth').workspace.id, backfill: true });
    return c.json(result, result.errors?.length ? 400 : 200);
  });

  router.post('/tickets/imap/poll', requirePermission('tickets:write'), async c => {
    const { workspace } = c.get('auth');
    if (!helpdeskQueueDispatcher) {
      return c.json({ error: 'Background worker queue is not enabled in this environment.' }, 503);
    }
    const result = await helpdeskQueueDispatcher.triggerImapPoll({ workspaceId: workspace.id });
    return c.json(result, result.errors && result.errors.length > 0 ? 400 : 200);
  });

  // ---- SLA Policies (Tiers) ----
  router.get('/tickets/sla-policies', requirePermission('tickets:read'), async c => {
    const { workspace } = c.get('auth');
    const policies = await helpdeskStore.listSlaPolicies(workspace.id);
    return c.json({ policies });
  });

  router.post('/tickets/sla-policies', requirePermission('tickets:write'), async c => {
    const parsed = createSlaPolicySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid SLA policy' }, 400);
    const { workspace } = c.get('auth');
    const policy = await helpdeskStore.createSlaPolicy(workspace.id, parsed.data);
    return c.json({ policy }, 201);
  });

  router.patch('/tickets/sla-policies/:id', requirePermission('tickets:write'), async c => {
    const parsed = updateSlaPolicySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid SLA policy update' }, 400);
    const { workspace } = c.get('auth');
    const policy = await helpdeskStore.updateSlaPolicy(workspace.id, c.req.param('id'), parsed.data);
    if (!policy) return c.json({ error: 'SLA policy not found' }, 404);
    return c.json({ policy });
  });

  router.delete('/tickets/sla-policies/:id', requirePermission('tickets:write'), async c => {
    const { workspace } = c.get('auth');
    try {
      const deleted = await helpdeskStore.deleteSlaPolicy(workspace.id, c.req.param('id'));
      if (!deleted) return c.json({ error: 'SLA policy not found' }, 404);
      return c.json({ ok: true });
    } catch (err) {
      return handleHelpdeskError(c, err);
    }
  });

  // ---- Customer & Contact SLA Contracts ----
  router.get('/tickets/sla-contracts', requirePermission('tickets:read'), async c => {
    const { workspace } = c.get('auth');
    const contracts = await helpdeskStore.listSlaContracts(workspace.id, {
      customerId: c.req.query('customerId') || undefined,
      status: c.req.query('status') || undefined,
    });
    return c.json({ contracts });
  });

  router.post('/tickets/sla-contracts', requirePermission('tickets:write'), async c => {
    const parsed = createSlaContractSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid SLA contract' }, 400);
    const { workspace } = c.get('auth');
    try {
      const contract = await helpdeskStore.createSlaContract(workspace.id, parsed.data);
      return c.json({ contract }, 201);
    } catch (err) {
      return handleHelpdeskError(c, err);
    }
  });

  router.patch('/tickets/sla-contracts/:id', requirePermission('tickets:write'), async c => {
    const parsed = updateSlaContractSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid SLA contract update' }, 400);
    const { workspace } = c.get('auth');
    try {
      const contract = await helpdeskStore.updateSlaContract(workspace.id, c.req.param('id'), parsed.data);
      if (!contract) return c.json({ error: 'SLA contract not found' }, 404);
      return c.json({ contract });
    } catch (err) {
      return handleHelpdeskError(c, err);
    }
  });

  router.delete('/tickets/sla-contracts/:id', requirePermission('tickets:write'), async c => {
    const { workspace } = c.get('auth');
    const deleted = await helpdeskStore.deleteSlaContract(workspace.id, c.req.param('id'));
    if (!deleted) return c.json({ error: 'SLA contract not found' }, 404);
    return c.json({ ok: true });
  });

  router.get('/tickets/sla-preview', requirePermission('tickets:read'), async c => {
    const customerId = c.req.query('customerId');
    if (!customerId) return c.json({ error: 'customerId is required' }, 400);
    const contactId = c.req.query('contactId') || null;
    const rawPriority = c.req.query('priority') || 'medium';
    const priority = PORTAL_TICKET_PRIORITIES.includes(rawPriority as PortalTicketPriority) ? (rawPriority as PortalTicketPriority) : 'medium';
    const { workspace } = c.get('auth');
    const preview = await helpdeskStore.previewSlaEntitlement(workspace.id, customerId, contactId, priority);
    return c.json({ preview });
  });

  // ---- Canned Replies ----
  router.get('/tickets/canned-replies', requirePermission('tickets:read'), async c => {
    const { workspace } = c.get('auth');
    const cannedReplies = await helpdeskStore.listCannedReplies(workspace.id, c.req.query('departmentId') || undefined);
    return c.json({ cannedReplies });
  });

  router.post('/tickets/canned-replies', requirePermission('tickets:write'), async c => {
    const parsed = createCannedReplySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid canned reply' }, 400);
    const { workspace, user } = c.get('auth');
    const cannedReply = await helpdeskStore.createCannedReply(workspace.id, { ...parsed.data, createdById: user.id });
    return c.json({ cannedReply }, 201);
  });

  router.patch('/tickets/canned-replies/:id', requirePermission('tickets:write'), async c => {
    const parsed = updateCannedReplySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid canned reply' }, 400);
    const { workspace } = c.get('auth');
    const cannedReply = await helpdeskStore.updateCannedReply(workspace.id, c.req.param('id'), parsed.data);
    if (!cannedReply) return c.json({ error: 'Canned reply not found' }, 404);
    return c.json({ cannedReply });
  });

  router.delete('/tickets/canned-replies/:id', requirePermission('tickets:write'), async c => {
    const { workspace } = c.get('auth');
    const deleted = await helpdeskStore.deleteCannedReply(workspace.id, c.req.param('id'));
    if (!deleted) return c.json({ error: 'Canned reply not found' }, 404);
    return c.json({ ok: true });
  });

  // ---- Email Piping Config ----
  router.get('/tickets/email-piping', requirePermission('tickets:read'), async c => {
    const { workspace } = c.get('auth');
    const config = await helpdeskStore.getEmailPipingConfig(workspace.id);
    return c.json({ config });
  });

  router.put('/tickets/email-piping', requirePermission('workspace:manage'), async c => {
    const parsed = upsertEmailPipingConfigSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid email piping config' }, 400);
    const { workspace } = c.get('auth');
    try {
      const config = await helpdeskStore.saveEmailPipingConfig(workspace.id, parsed.data);
      c.set('auditChange', { action: 'integration', resource: 'email_piping', after: { enabled: config.enabled } });
      return c.json({ config });
    } catch (error) {
      return handleHelpdeskError(c, error);
    }
  });

  router.post('/tickets/email-piping/test-imap', requirePermission('workspace:manage'), async c => {
    const { workspace } = c.get('auth');
    const override = (await c.req.json().catch(() => ({}))) as {
      imapHost?: string;
      imapPort?: number;
      imapSecure?: boolean;
      imapUser?: string;
      imapPassword?: string;
      imapFolder?: string;
    };
    const saved = await helpdeskStore.getEmailPipingImapCredentials(workspace.id);
    const savedHost = saved?.host || '';
    const savedPort = saved?.port ?? 993;
    const savedUser = saved?.user || '';
    const targetHost = override.imapHost?.trim() || savedHost;
    const targetPort = override.imapPort ?? savedPort;
    const targetUser = override.imapUser?.trim() || savedUser;
    const targetSecure = override.imapSecure ?? saved?.secure ?? true;
    const targetChanged =
      !saved ||
      targetHost.toLowerCase() !== savedHost.trim().toLowerCase() ||
      Number(targetPort) !== Number(savedPort) ||
      targetUser !== savedUser.trim() ||
      targetSecure !== saved.secure;
    if (targetChanged && !override.imapPassword) {
      return c.json(
        {
          ok: false,
          message: 'Enter the IMAP password when testing a different host, port, username, or TLS mode.',
          latencyMs: 0,
        },
        400,
      );
    }
    const result = await testImapConnection({
      host: targetHost,
      port: targetPort,
      secure: targetSecure,
      user: targetUser,
      password: override.imapPassword || (targetChanged ? '' : saved?.password || ''),
      folder: override.imapFolder?.trim() || saved?.folder || 'INBOX',
    });
    return c.json(result, result.ok ? 200 : 400);
  });

  // ---- Support Tickets ----
  router.get('/tickets/queue-counts', requirePermission('tickets:read'), async c => {
    const { workspace } = c.get('auth');
    return c.json(await helpdeskStore.getTicketQueueCounts(workspace.id));
  });

  router.get('/tickets/trash', requirePermission('tickets:read'), requirePermission('tickets:delete'), async c => {
    const { workspace } = c.get('auth');
    const rows = await helpdeskStore.listTickets(workspace.id, { deletion: 'trashed' });
    return c.json({ tickets: rows.map(({ id, ticketNumber, subject, customerName, deletedAt }) => ({ id, ticketNumber, subject, customerName, deletedAt })) });
  });

  router.get('/tickets', requirePermission('tickets:read'), async c => {
    const { workspace, user } = c.get('auth');
    const view = c.req.query('view');
    if (view && !['mine', 'unassigned', 'needs_reply', 'sla_at_risk'].includes(view)) return c.json({ error: 'Invalid ticket view' }, 400);
    const q = (c.req.query('q') || c.req.query('search') || '').trim();
    const emailFilter = (c.req.query('email') || '').trim().toLowerCase();
    const needEmailMap = Boolean(q || emailFilter);
    const [allTickets, custEmailMap] = await Promise.all([
      helpdeskStore.listTickets(workspace.id, {
        customerId: c.req.query('customerId') || undefined,
        status: c.req.query('status') || undefined,
        priority: c.req.query('priority') || undefined,
        departmentId: c.req.query('departmentId') || undefined,
        assignedToId: c.req.query('assignedToId') || undefined,
      }),
      needEmailMap ? buildCustomerEmailMap(crmStore, workspace.id) : Promise.resolve(new Map()),
    ]);
    const visible = allTickets.filter(ticket => {
      if (!view) return true;
      if (!ACTIVE_HELPDESK_TICKET_STATUSES.some(status => status === ticket.status)) return false;
      if (view === 'mine') return ticket.assignedToId === user.id;
      if (view === 'unassigned') return ticket.assignedToId === null;
      if (view === 'needs_reply') {
        const latestReply = ticket.replies.filter(reply => !reply.isInternal).at(-1);
        return ticket.status !== 'on_hold' && latestReply?.authorType !== 'staff';
      }
      return [ticket.sla.firstResponseStatus, ticket.sla.resolutionStatus].some(status => status === 'at_risk' || status === 'breached');
    });
    const all = emailFilter
      ? visible.filter(
          t =>
            customerMatchesEmail(custEmailMap.get(t.customerId), emailFilter) ||
            (t.contactEmail ?? '').toLowerCase().includes(emailFilter) ||
            (t.emailFrom ?? '').toLowerCase().includes(emailFilter),
        )
      : visible;
    const { items, meta } = applyListQuery(all, parseListQuery(c), {
      searchFields: t => [
        t.ticketNumber,
        t.subject,
        t.customerName,
        t.contactEmail,
        t.emailFrom,
        t.department,
        t.status,
        t.priority,
        ...customerSearchTokens(custEmailMap, t.customerId),
      ],
      sortAccessors: {
        createdAt: t => t.createdAt,
        updatedAt: t => t.updatedAt,
        priority: t => t.priority,
      },
    });
    return c.json({ tickets: items, meta });
  });

  router.post('/tickets', requirePermission('tickets:write'), async c => {
    const parsed = createStaffTicketSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid ticket payload' }, 400);
    const { workspace } = c.get('auth');
    const ticket = await helpdeskStore.createTicket({
      workspaceId: workspace.id,
      ...parsed.data,
      source: 'staff',
    });
    if (notificationService) {
      void notificationService.notifyTicket(workspace.id, 'ticket.created', {
        ticketId: ticket.id,
        ticketNumber: ticket.ticketNumber,
        ticketSubject: ticket.subject,
        customerId: ticket.customerId,
        contactId: ticket.contactId,
        slaTier: ticket.slaTierName || 'Standard',
      });
    }
    await webhookDispatcher?.emit(workspace.id, 'ticket.created', {
      ticketId: ticket.id,
      ticketNumber: ticket.ticketNumber,
      subject: ticket.subject,
      customerId: ticket.customerId,
      customerName: ticket.customerName,
      department: ticket.department,
      priority: ticket.priority,
      source: 'staff',
      viaImap: false,
      status: ticket.status,
      slaTierName: ticket.slaTierName || 'Standard',
      slaCoverage: ticket.slaCoverage || 'none',
    });
    return c.json({ ticket }, 201);
  });

  router.get('/tickets/:id', requirePermission('tickets:read'), async c => {
    const { workspace } = c.get('auth');
    const ticket = await helpdeskStore.getTicket(workspace.id, c.req.param('id'));
    if (!ticket) return c.json({ error: 'Ticket not found' }, 404);
    return c.json({ ticket });
  });

  router.delete('/tickets/:id', requirePermission('tickets:delete'), async c => {
    const { workspace } = c.get('auth');
    const id = c.req.param('id');
    if (!UUID_RE.test(id) || !(await helpdeskStore.setTicketTrashed(workspace.id, id, true))) {
      return c.json({ error: 'Ticket not found' }, 404);
    }
    return c.json({ ok: true });
  });

  router.post('/tickets/:id/restore', requirePermission('tickets:delete'), async c => {
    const { workspace } = c.get('auth');
    const id = c.req.param('id');
    if (!UUID_RE.test(id) || !(await helpdeskStore.setTicketTrashed(workspace.id, id, false))) {
      return c.json({ error: 'Ticket not found in Trash' }, 404);
    }
    return c.json({ ok: true });
  });

  router.patch('/tickets/:id', requirePermission('tickets:write'), async c => {
    const parsed = updateStaffTicketSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid ticket update' }, 400);
    const { workspace } = c.get('auth');
    const ticket = await helpdeskStore.updateTicket(workspace.id, c.req.param('id'), parsed.data);
    if (!ticket) return c.json({ error: 'Ticket not found' }, 404);
    if (parsed.data.status === 'closed') {
      await onAutomationEvent?.(workspace.id, 'ticket.closed', {
        ticket_id: ticket.id,
        ticket_number: ticket.ticketNumber,
        ticket_subject: ticket.subject,
        customer_id: ticket.customerId,
        customer_name: ticket.customerName,
        priority: ticket.priority,
        sla_tier: ticket.slaTierName || 'Standard',
      });
    }
    return c.json({ ticket });
  });

  // Backwards-compatible status endpoint from Phase 5
  router.patch('/tickets/:id/status', requirePermission('tickets:write'), async c => {
    const body = (await c.req.json().catch(() => ({}))) as { status?: string };
    if (!body.status || !PORTAL_TICKET_STATUSES.includes(body.status as PortalTicketStatus)) {
      return c.json({ error: 'Invalid ticket status' }, 400);
    }
    const { workspace } = c.get('auth');
    const ticket = await helpdeskStore.updateTicket(workspace.id, c.req.param('id'), { status: body.status as PortalTicketStatus });
    if (!ticket) return c.json({ error: 'Ticket not found' }, 404);
    return c.json({ ticket });
  });

  router.post('/tickets/:id/replies', requirePermission('tickets:write'), async c => {
    const parsed = createStaffTicketReplySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid reply' }, 400);
    const { workspace, user } = c.get('auth');

    const rawSigHtml = !parsed.data.isInternal && parsed.data.includeSignature ? (user.prefs?.helpdeskSignatureHtml?.trim() ?? '') : '';
    const sigHtml = rawSigHtml ? sanitizeHtml(rawSigHtml) : '';
    const sigText = sigHtml
      ? sigHtml
          .replace(/<br\s*\/?>/gi, '\n')
          .replace(/<\/p>/gi, '\n')
          .replace(/<[^>]+>/g, '')
          .replace(/\n{3,}/g, '\n\n')
          .trim()
      : '';

    const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\n/g, '<br/>');

    const baseHtml = parsed.data.bodyHtml?.trim() ? sanitizeHtml(parsed.data.bodyHtml) : `<p>${escapeHtml(parsed.data.body)}</p>`;
    const finalBodyHtml = sigHtml
      ? `${baseHtml}<div class="ticket-signature" data-signature="true" style="margin-top:14px;padding-top:10px;border-top:1px solid #e5e7eb;color:#6b7280;font-size:12.5px;">${sigHtml}</div>`
      : parsed.data.bodyHtml?.trim()
        ? baseHtml
        : null;
    const finalBodyText = sigText ? `${parsed.data.body.trim()}\n\n--\n${sigText}` : parsed.data.body.trim();

    const reply = await helpdeskStore.replyTicket({
      workspaceId: workspace.id,
      ticketId: c.req.param('id'),
      authorType: 'staff',
      authorUserId: user.id,
      authorName: user.name,
      body: finalBodyText,
      bodyHtml: finalBodyHtml,
      isInternal: parsed.data.isInternal,
      source: 'staff',
      nextStatus: parsed.data.nextStatus ?? (parsed.data.isInternal ? undefined : 'answered'),
    });
    if (!reply) return c.json({ error: 'Ticket not found' }, 404);

    // Private replies must never reach webhook subscribers or customer-facing automations.
    if (parsed.data.isInternal) return c.json({ reply }, 201);
    if (notificationService) {
      const ticket = await helpdeskStore.getTicket(workspace.id, c.req.param('id'));
      if (ticket) {
        const depts = await helpdeskStore.listDepartments(workspace.id);
        const dept = depts.find(d => d.id === ticket.departmentId) ?? depts.find(d => d.name === ticket.department);
        const piping = await helpdeskStore.getEmailPipingConfig(workspace.id).catch(() => null);
        const replyToAddress = dept?.replyToEmail || dept?.email || piping?.inboundAddress || undefined;
        void notificationService.notifyTicket(workspace.id, 'ticket.replied', {
          ticketId: ticket.id,
          ticketNumber: ticket.ticketNumber,
          ticketSubject: ticket.subject,
          customerId: ticket.customerId,
          contactId: ticket.contactId,
          replyBody: finalBodyText,
          replyBodyHtml: finalBodyHtml ?? `<p>${escapeHtml(finalBodyText)}</p>`,
          fromNameOverride: dept?.fromName || undefined,
          replyToOverride: replyToAddress,
          inReplyTo: ticket.emailMessageId || undefined,
        });
      }
    }

    const ticketAfterReply = await helpdeskStore.getTicket(workspace.id, c.req.param('id'));
    await webhookDispatcher?.emit(workspace.id, 'ticket.replied', {
      ticketId: c.req.param('id'),
      ticketNumber: ticketAfterReply?.ticketNumber,
      subject: ticketAfterReply?.subject,
      customerId: ticketAfterReply?.customerId,
      customerName: ticketAfterReply?.customerName,
      priority: ticketAfterReply?.priority,
      replyId: reply.id,
      replyBody: finalBodyText,
      source: 'staff',
      viaImap: false,
      authorType: reply.authorType,
      isInternal: parsed.data.isInternal,
    });

    return c.json({ reply }, 201);
  });

  router.post('/tickets/:id/link-task', requirePermission('tickets:write'), async c => {
    const parsed = createTicketLinkedTaskSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid task link request' }, 400);
    const { workspace, user } = c.get('auth');
    try {
      const result = await helpdeskStore.createLinkedTask(workspace.id, c.req.param('id'), user.id, parsed.data);
      return c.json(result, 201);
    } catch (err) {
      return handleHelpdeskError(c, err);
    }
  });

  // ---- Knowledge Base (Staff Management) ----
  router.get('/kb/categories', async c => {
    const { workspace } = c.get('auth');
    const vis = c.req.query('visibility') as KbVisibility | undefined;
    const categories = await helpdeskStore.listKbCategories(workspace.id, vis === 'public' || vis === 'internal' ? vis : undefined);
    return c.json({ categories });
  });

  router.post('/kb/categories', requirePermission('tickets:write'), async c => {
    const parsed = createKbCategorySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid category' }, 400);
    const { workspace } = c.get('auth');
    const category = await helpdeskStore.createKbCategory(workspace.id, parsed.data);
    return c.json({ category }, 201);
  });

  router.patch('/kb/categories/:id', requirePermission('tickets:write'), async c => {
    const parsed = updateKbCategorySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid category update' }, 400);
    const { workspace } = c.get('auth');
    const category = await helpdeskStore.updateKbCategory(workspace.id, c.req.param('id'), parsed.data);
    if (!category) return c.json({ error: 'Category not found' }, 404);
    return c.json({ category });
  });

  router.delete('/kb/categories/:id', requirePermission('tickets:write'), async c => {
    const { workspace } = c.get('auth');
    const deleted = await helpdeskStore.deleteKbCategory(workspace.id, c.req.param('id'));
    if (!deleted) return c.json({ error: 'Category not found' }, 404);
    return c.json({ ok: true });
  });

  router.get('/kb/articles', async c => {
    const { workspace } = c.get('auth');
    const vis = c.req.query('visibility') as KbVisibility | undefined;
    const status = c.req.query('status') as KbArticleStatus | undefined;
    const articles = await helpdeskStore.listKbArticles(workspace.id, {
      categoryId: c.req.query('categoryId') || undefined,
      visibility: vis === 'public' || vis === 'internal' ? vis : undefined,
      status: status === 'draft' || status === 'published' ? status : undefined,
      search: c.req.query('q') || undefined,
    });
    return c.json({ articles });
  });

  router.post('/kb/articles', requirePermission('tickets:write'), async c => {
    const parsed = createKbArticleSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid article' }, 400);
    const { workspace, user } = c.get('auth');
    const article = await helpdeskStore.createKbArticle(workspace.id, user.id, parsed.data);
    return c.json({ article }, 201);
  });

  router.patch('/kb/articles/:id', requirePermission('tickets:write'), async c => {
    const parsed = updateKbArticleSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid article update' }, 400);
    const { workspace } = c.get('auth');
    const article = await helpdeskStore.updateKbArticle(workspace.id, c.req.param('id'), parsed.data);
    if (!article) return c.json({ error: 'Article not found' }, 404);
    return c.json({ article });
  });

  router.delete('/kb/articles/:id', requirePermission('tickets:write'), async c => {
    const { workspace } = c.get('auth');
    const deleted = await helpdeskStore.deleteKbArticle(workspace.id, c.req.param('id'));
    if (!deleted) return c.json({ error: 'Article not found' }, 404);
    return c.json({ ok: true });
  });

  return router;
}

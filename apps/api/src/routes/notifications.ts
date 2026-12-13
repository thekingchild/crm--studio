import { createHmac, timingSafeEqual } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import {
  dispatchDocumentNotificationSchema,
  NOTIFICATION_CHANNELS,
  NOTIFICATION_EVENT_TYPES,
  NOTIFICATION_STATUSES,
  notificationPolicySchema,
  previewNotificationTemplateSchema,
  sendTestNotificationSchema,
  upsertEmailProviderConfigSchema,
  upsertNotificationTemplateSchema,
  upsertWhatsappConfigSchema,
  whatsappMappingPreviewSchema,
  whatsappMetaIdPattern,
  type NotificationChannel,
  type NotificationDeliveryStatus,
  type NotificationEventType,
} from '@crm-studio/shared';
import { createRequireAuth, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import { NotificationError, type NotificationService } from '../services/notification-service.js';
import { WhatsAppTemplateError } from '../services/whatsapp-template.js';

function handleNotifError(c: Context, err: unknown) {
  if (err instanceof WhatsAppTemplateError) return c.json({ error: err.message, code: 'WHATSAPP_TEMPLATE_INVALID' }, 400);
  if (err instanceof NotificationError) {
    return c.json({ error: err.message, code: err.code }, err.status as 400 | 401 | 403 | 404 | 409);
  }
  throw err;
}

export function createNotificationWebhookRoutes(notificationService: NotificationService) {
  const router = new Hono();

  // Meta WhatsApp Cloud API webhook verification handshake
  router.get('/whatsapp', async c => {
    const mode = c.req.query('hub.mode');
    const token = c.req.query('hub.verify_token');
    const challenge = c.req.query('hub.challenge');
    const ok = await notificationService.verifyMetaWebhook(mode, token, challenge);
    if (!ok) return c.text('Forbidden', 403);
    return c.text(ok, 200);
  });

  // Meta WhatsApp Cloud API delivery/read/failed status updates
  router.post('/whatsapp', async c => {
    const rawBody = await c.req.text();
    const signature = c.req.header('x-hub-signature-256') ?? undefined;
    try {
      const result = await notificationService.handleMetaWebhook(rawBody, signature);
      return c.json({ ok: true, ...result });
    } catch (err) {
      return handleNotifError(c, err);
    }
  });

  return router;
}

export function createInternalNotificationRoutes(notificationService: NotificationService, encryptionKey: string) {
  const router = new Hono();
  const sendJob = z.object({ workspaceId: z.uuid(), logId: z.uuid() });
  router.post('/internal/notifications/whatsapp/send', async c => {
    const timestamp = c.req.header('x-crm-worker-ts') ?? '';
    const signature = c.req.header('x-crm-worker-sig') ?? '';
    if (!/^\d{13}$/.test(timestamp) || Math.abs(Date.now() - Number(timestamp)) > 5 * 60_000 || !/^[a-f0-9]{64}$/.test(signature)) {
      return c.json({ error: 'Invalid worker signature.' }, 401);
    }
    const body = await c.req.text();
    const expected = createHmac('sha256', encryptionKey).update(`whatsapp-delivery:${timestamp}:${body}`).digest();
    if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) return c.json({ error: 'Invalid worker signature.' }, 401);
    let payload: unknown;
    try {
      payload = JSON.parse(body);
    } catch {
      return c.json({ error: 'Invalid WhatsApp delivery job.' }, 400);
    }
    const parsed = sendJob.safeParse(payload);
    if (!parsed.success) return c.json({ error: 'Invalid WhatsApp delivery job.' }, 400);
    try {
      const { workspaceId, logId } = parsed.data;
      const { status, providerMessageId } = await notificationService.executeWhatsappDelivery(workspaceId, logId);
      return c.json({ status, providerMessageId });
    } catch (err) {
      return handleNotifError(c, err);
    }
  });
  router.post('/internal/notifications/invoice/send', async c => {
    const timestamp = c.req.header('x-crm-worker-ts') ?? '';
    const signature = c.req.header('x-crm-worker-sig') ?? '';
    if (!/^\d{13}$/.test(timestamp) || Math.abs(Date.now() - Number(timestamp)) > 5 * 60_000 || !/^[a-f0-9]{64}$/.test(signature)) {
      return c.json({ error: 'Invalid worker signature' }, 401);
    }
    const body = await c.req.text();
    const expected = createHmac('sha256', encryptionKey).update(`scheduled-invoice-delivery:${timestamp}:${body}`).digest();
    if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) return c.json({ error: 'Invalid worker signature' }, 401);
    let data: unknown;
    try {
      data = JSON.parse(body);
    } catch {
      return c.json({ error: 'Invalid scheduled invoice notification job' }, 400);
    }
    const input = z
      .object({
        workspaceId: z.uuid(),
        invoiceId: z.uuid(),
        eventType: z.enum(['invoice.sent', 'invoice.overdue']),
        channels: z.array(z.enum(NOTIFICATION_CHANNELS)).min(1).max(2),
        daysOverdue: z.number().int().min(0).optional(),
      })
      .safeParse(data);
    if (!input.success) return c.json({ error: 'Invalid scheduled invoice notification job' }, 400);
    const { workspaceId, invoiceId, ...options } = input.data;
    const deliveries = await notificationService.notifyInvoice(workspaceId, invoiceId, options);
    return c.json({ statuses: deliveries.map(delivery => delivery.status) });
  });

  return router;
}

export function createNotificationRoutes(authService: AuthService, notificationService: NotificationService) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use('*', createRequireAuth(authService));

  // ---- Email Provider Settings ----
  router.get('/notifications/email-config', requirePermission('workspace:manage'), async c => {
    const { workspace } = c.get('auth');
    const config = await notificationService.getEmailConfig(workspace.id);
    return c.json({ config });
  });

  router.put('/notifications/email-config', requirePermission('workspace:manage'), async c => {
    const parsed = upsertEmailProviderConfigSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid email provider config' }, 400);
    const { workspace, user } = c.get('auth');
    if (user.role.key !== 'owner' || c.get('actorType') !== 'user') {
      return c.json({ error: 'Only the workspace owner can change the email provider.', code: 'FORBIDDEN' }, 403);
    }
    const previous = await notificationService.getEmailConfig(workspace.id);
    const config = await notificationService.saveEmailConfig(workspace.id, parsed.data);
    c.set('auditChange', {
      action: 'integration',
      resource: 'email',
      resourceId: config.id,
      before: { enabled: previous.enabled },
      after: { enabled: config.enabled },
    });

    return c.json({ config });
  });

  // ---- Meta WhatsApp Cloud API Settings ----
  router.get('/notifications/whatsapp-config', requirePermission('workspace:manage'), async c => {
    const { workspace } = c.get('auth');
    const config = await notificationService.getWhatsappConfig(workspace.id);
    return c.json({ config });
  });

  router.put('/notifications/whatsapp-config', requirePermission('workspace:manage'), async c => {
    const parsed = upsertWhatsappConfigSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid WhatsApp config' }, 400);
    const { workspace } = c.get('auth');
    try {
      const previous = await notificationService.getWhatsappConfig(workspace.id);
      const config = await notificationService.saveWhatsappConfig(workspace.id, parsed.data);
      c.set('auditChange', {
        action: 'integration',
        resource: 'whatsapp',
        resourceId: config.id,
        before: { enabled: previous.enabled },
        after: { enabled: config.enabled },
      });

      return c.json({ config });
    } catch (err) {
      return handleNotifError(c, err);
    }
  });

  router.post('/notifications/whatsapp-config/check', requirePermission('workspace:manage'), async c => {
    const { workspace } = c.get('auth');
    try {
      return c.json({ check: await notificationService.checkWhatsappConnection(workspace.id) });
    } catch (err) {
      return handleNotifError(c, err);
    }
  });

  router.get('/notifications/whatsapp-templates', requirePermission('workspace:manage'), async c => {
    const after = c.req.query('after');
    if (after && after.length > 2048) return c.json({ error: 'Invalid pagination cursor.' }, 400);
    try {
      const { workspace } = c.get('auth');
      return c.json(await notificationService.listWhatsappCatalog(workspace.id, after));
    } catch (err) {
      return handleNotifError(c, err);
    }
  });

  router.post('/notifications/whatsapp-templates/document-defaults', requirePermission('workspace:manage'), async c => {
    const parsed = z.object({ wabaId: z.string().regex(whatsappMetaIdPattern), confirm: z.literal(true) }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Confirm the intended WhatsApp Business Account' }, 400);
    try {
      const { workspace } = c.get('auth');
      return c.json({ results: await notificationService.provisionWhatsappDocumentTemplates(workspace.id, parsed.data.wabaId) });
    } catch (error) {
      return handleNotifError(c, error);
    }
  });

  router.post('/notifications/whatsapp-templates/preview', requirePermission('workspace:manage'), async c => {
    const parsed = whatsappMappingPreviewSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid WhatsApp template mapping.' }, 400);
    try {
      const { workspace } = c.get('auth');
      return c.json({ preview: await notificationService.previewWhatsappMapping(workspace.id, parsed.data.eventType, parsed.data.mapping) });
    } catch (err) {
      return handleNotifError(c, err);
    }
  });

  router.post('/notifications/whatsapp-templates/test', requirePermission('workspace:manage'), async c => {
    const parsed = whatsappMappingPreviewSchema.required({ recipient: true }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid WhatsApp test request.' }, 400);
    try {
      const { workspace } = c.get('auth');
      const { eventType, mapping, recipient } = parsed.data;
      return c.json({ log: await notificationService.sendWhatsappMappingTest(workspace.id, eventType, mapping, recipient) }, 201);
    } catch (err) {
      return handleNotifError(c, err);
    }
  });

  // ---- Notification Anti-Spam Policy, Reminder Cadence & WhatsApp Cost Caps ----
  router.get('/notifications/policy', requirePermission('workspace:manage'), async c => {
    const { workspace } = c.get('auth');
    const policy = await notificationService.getNotificationPolicy(workspace.id);
    return c.json({ policy });
  });

  router.put('/notifications/policy', requirePermission('workspace:manage'), async c => {
    const parsed = notificationPolicySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid notification policy' }, 400);
    const { workspace } = c.get('auth');
    const policy = await notificationService.saveNotificationPolicy(workspace.id, parsed.data);
    return c.json({ policy });
  });

  router.get('/notifications/usage', requirePermission('workspace:manage'), async c => {
    const { workspace } = c.get('auth');
    const usage = await notificationService.getUsageStats(workspace.id);
    return c.json({ usage });
  });

  // ---- Editable Templates & Live Merge-Tag Preview ----
  router.get('/notifications/templates', async c => {
    const { workspace } = c.get('auth');
    const templates = await notificationService.listTemplates(workspace.id);
    return c.json({ templates });
  });

  router.put('/notifications/templates', requirePermission('workspace:manage'), async c => {
    const parsed = upsertNotificationTemplateSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid template payload' }, 400);
    const { workspace } = c.get('auth');
    try {
      const template = await notificationService.upsertTemplate(workspace.id, parsed.data);
      return c.json({ template });
    } catch (err) {
      return handleNotifError(c, err);
    }
  });

  router.post('/notifications/templates/preview', async c => {
    const parsed = previewNotificationTemplateSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid preview payload' }, 400);
    const { workspace } = c.get('auth');
    const preview = await notificationService.previewTemplate(workspace.id, parsed.data);
    return c.json(preview);
  });

  router.post('/notifications/templates/reset', requirePermission('workspace:manage'), async c => {
    const body = (await c.req.json().catch(() => ({}))) as { all?: boolean; eventType?: string; channel?: string };
    const { workspace } = c.get('auth');
    if (body.all) {
      const templates = await notificationService.resetAllTemplates(workspace.id);
      return c.json({ templates });
    }
    if (
      !body.eventType ||
      !NOTIFICATION_EVENT_TYPES.includes(body.eventType as NotificationEventType) ||
      !body.channel ||
      !NOTIFICATION_CHANNELS.includes(body.channel as NotificationChannel)
    ) {
      return c.json({ error: 'Valid eventType and channel (or all: true) are required' }, 400);
    }
    const template = await notificationService.resetTemplate(workspace.id, body.eventType as NotificationEventType, body.channel as NotificationChannel);
    if (!template) return c.json({ error: 'Default template not found for this event/channel' }, 404);
    return c.json({ template });
  });

  // ---- Test Dispatch ----
  router.post('/notifications/test', requirePermission('workspace:manage'), async c => {
    const parsed = sendTestNotificationSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid test notification request' }, 400);
    const { workspace } = c.get('auth');
    try {
      const log = await notificationService.sendTestNotification(workspace.id, parsed.data);
      return c.json({ log }, 201);
    } catch (err) {
      return handleNotifError(c, err);
    }
  });

  // ---- Delivery Logs & Retries ----
  router.get('/notifications/logs', requirePermission('workspace:manage'), async c => {
    const { workspace } = c.get('auth');
    const channelParam = c.req.query('channel');
    const statusParam = c.req.query('status');
    const customerId = c.req.query('customerId') || undefined;
    const limitParam = Number(c.req.query('limit') || 100);
    const channel = NOTIFICATION_CHANNELS.includes(channelParam as NotificationChannel) ? (channelParam as NotificationChannel) : undefined;
    const status = NOTIFICATION_STATUSES.includes(statusParam as NotificationDeliveryStatus) ? (statusParam as NotificationDeliveryStatus) : undefined;
    const logs = await notificationService.listDeliveryLogs(workspace.id, {
      customerId,
      channel,
      status,
      limit: Number.isFinite(limitParam) && limitParam > 0 ? Math.min(limitParam, 500) : 100,
    });
    return c.json({ logs });
  });

  router.post('/notifications/logs/:id/retry', requirePermission('workspace:manage'), async c => {
    const { workspace } = c.get('auth');
    try {
      const log = await notificationService.retryDelivery(workspace.id, c.req.param('id'));
      return c.json({ log });
    } catch (err) {
      return handleNotifError(c, err);
    }
  });

  // ---- Explicit Document Multi-Channel Dispatch ----
  router.post('/notifications/dispatch/invoice/:id', requirePermission('invoices:send'), async c => {
    const parsed = dispatchDocumentNotificationSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid dispatch options' }, 400);
    const { workspace } = c.get('auth');
    const logs = await notificationService.notifyInvoice(workspace.id, c.req.param('id'), parsed.data);
    return c.json({ logs }, 201);
  });

  router.post('/notifications/dispatch/estimate/:id', requirePermission('estimates:write'), async c => {
    const parsed = dispatchDocumentNotificationSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid dispatch options' }, 400);
    const { workspace } = c.get('auth');
    const logs = await notificationService.notifyEstimate(workspace.id, c.req.param('id'), parsed.data);
    return c.json({ logs }, 201);
  });

  router.post('/notifications/dispatch/proposal/:id', requirePermission('proposals:write'), async c => {
    const parsed = dispatchDocumentNotificationSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid dispatch options' }, 400);
    const { workspace } = c.get('auth');
    const logs = await notificationService.notifyProposal(workspace.id, c.req.param('id'), parsed.data);
    return c.json({ logs }, 201);
  });

  router.post('/notifications/dispatch/credit-note/:id', requirePermission('credit_notes:write'), async c => {
    const parsed = dispatchDocumentNotificationSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid dispatch options' }, 400);
    const { workspace } = c.get('auth');
    const logs = await notificationService.notifyCreditNote(workspace.id, c.req.param('id'), parsed.data);
    return c.json({ logs }, 201);
  });

  router.post('/notifications/dispatch/contract/:id', requirePermission('contracts:write'), async c => {
    const parsed = dispatchDocumentNotificationSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid dispatch options' }, 400);
    const { workspace } = c.get('auth');
    const logs = await notificationService.notifyContract(workspace.id, c.req.param('id'), parsed.data);
    return c.json({ logs }, 201);
  });

  router.post('/notifications/dispatch/payment/:id', requirePermission('payments:write'), async c => {
    const parsed = dispatchDocumentNotificationSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid dispatch options' }, 400);
    const { workspace } = c.get('auth');
    const logs = await notificationService.notifyPaymentReceipt(workspace.id, c.req.param('id'), parsed.data);
    return c.json({ logs }, 201);
  });

  return router;
}

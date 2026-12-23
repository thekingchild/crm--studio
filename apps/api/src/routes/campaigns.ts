import { createHmac, timingSafeEqual } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import {
  addUnsubscribeSchema,
  campaignAudienceSchema,
  campaignListSchema,
  createCampaignSchema,
  createCampaignSenderSchema,
  createCampaignTemplateSchema,
  dispatchCampaignSchema,
  previewCampaignSchema,
  scheduleCampaignSchema,
  sendTestCampaignSchema,
  testCampaignSenderSchema,
  updateCampaignSchema,
  updateCampaignSenderSchema,
  updateCampaignTemplateSchema,
} from '@crm-studio/shared';
import { applyListQuery, parseListQuery } from '../lib/pagination.js';
import { escapeHtmlText } from '../lib/sanitize.js';
import { createRequireAuth, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import { CampaignError, type CampaignService } from '../services/campaign-service.js';

const TRANSPARENT_GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function handleCampaignError(c: Context, err: unknown) {
  if (err instanceof CampaignError) {
    return c.json({ error: err.message, code: err.code }, err.status as 400 | 401 | 403 | 404 | 409 | 500);
  }
  if (err instanceof z.ZodError) {
    return c.json({ error: err.issues[0]?.message ?? 'Validation failed', code: 'VALIDATION_ERROR' }, 400);
  }
  console.error('[crm-studio/api] Unhandled Campaign error:', err);
  return c.json({ error: err instanceof Error ? err.message : 'Unexpected campaign error', code: 'CAMPAIGN_ERROR' }, 500);
}

export function createPublicCampaignRoutes(campaignService: CampaignService) {
  const router = new Hono();

  router.get('/campaigns/o/:token', async c => {
    const token = c.req.param('token');
    if (token && token.length <= 120) {
      await campaignService.recordOpen(token).catch(() => false);
    }
    return new Response(TRANSPARENT_GIF, {
      status: 200,
      headers: {
        'content-type': 'image/gif',
        'cache-control': 'no-store, no-cache, must-revalidate, max-age=0',
        'x-content-type-options': 'nosniff',
      },
    });
  });

  router.get('/campaigns/c/:token', async c => {
    try {
      const token = c.req.param('token');
      const rawUrl = c.req.query('u') || '';
      const sig = c.req.query('s') || '';
      const dest = await campaignService.verifyAndRecordClick(token, rawUrl, sig);
      c.header('Cache-Control', 'no-store');
      c.header('Referrer-Policy', 'no-referrer');
      return c.redirect(dest, 302);
    } catch (err) {
      return handleCampaignError(c, err);
    }
  });

  router.get('/campaigns/unsubscribe/:token', async c => {
    const token = c.req.param('token');
    const res = await campaignService.processUnsubscribe(token, { source: 'link', reason: 'Clicked unsubscribe link' });
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
    const safeEmail = escapeHtmlText(res.email || 'your email address');
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Unsubscribed</title>
</head>
<body style="margin:0;padding:48px 20px;background:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;color:#1f2328;">
  <div style="max-width:520px;margin:0 auto;">
    <h1 style="margin:0 0 12px;font-size:20px;font-weight:700;color:#111827;">${res.ok ? 'You have been unsubscribed' : 'Unsubscribe link not recognized'}</h1>
    <p style="margin:0 0 16px;font-size:15px;line-height:1.65;color:#374151;">
      ${
        res.ok
          ? `<strong>${safeEmail}</strong> has been removed from future marketing and campaign emails.`
          : 'This unsubscribe link is invalid or has already expired.'
      }
    </p>
    <p style="margin:0;font-size:13px;color:#71717a;">You may close this window.</p>
  </div>
</body>
</html>`;
    return c.html(html, res.ok ? 200 : 404);
  });

  router.post('/campaigns/unsubscribe/:token', async c => {
    const token = c.req.param('token');
    const res = await campaignService.processUnsubscribe(token, { source: 'one_click', reason: 'RFC 8058 One-Click Unsubscribe' });
    if (!res.ok) return c.json({ error: 'Unsubscribe token not found' }, 404);
    return c.json({ ok: true, email: res.email });
  });

  return router;
}

export function createInternalCampaignRoutes(campaignService: CampaignService, encryptionKey: string) {
  const router = new Hono();

  router.post('/internal/campaigns/dispatch-scheduled', async c => {
    const ts = c.req.header('x-crm-worker-ts') || '';
    const sig = c.req.header('x-crm-worker-sig') || '';
    const tsMs = Number(ts);
    if (!ts || !sig || !Number.isFinite(tsMs) || Math.abs(Date.now() - tsMs) > 5 * 60_000) {
      return c.json({ error: 'Invalid or expired worker signature timestamp' }, 401);
    }
    const expected = createHmac('sha256', encryptionKey).update(`campaigns-dispatch-cron:${ts}`).digest('hex');
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      return c.json({ error: 'Invalid worker HMAC signature' }, 401);
    }
    const summary = await campaignService.dispatchDueScheduledCampaigns();
    return c.json({ ok: true, ...summary });
  });

  return router;
}

export function createCampaignRoutes(authService: AuthService, campaignService: CampaignService) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use('*', createRequireAuth(authService));

  // Overview KPIs
  router.get('/campaigns/overview', requirePermission('campaigns:read'), async c => {
    const { workspace } = c.get('auth');
    return c.json({ overview: await campaignService.getOverviewStats(workspace.id) });
  });

  // Dedicated Campaign Sending Profiles
  router.get('/campaigns/senders', requirePermission('campaigns:read'), async c => {
    const { workspace } = c.get('auth');
    return c.json({ senders: await campaignService.listSenderProfiles(workspace.id) });
  });

  router.post('/campaigns/senders', requirePermission('workspace:manage'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = createCampaignSenderSchema.parse(await c.req.json());
      const sender = await campaignService.createSenderProfile(workspace.id, body);
      return c.json({ sender }, 201);
    } catch (err) {
      return handleCampaignError(c, err);
    }
  });

  router.patch('/campaigns/senders/:id', requirePermission('workspace:manage'), async c => {
    try {
      const id = c.req.param('id');
      if (!UUID_RE.test(id)) return c.json({ error: 'Invalid sender ID' }, 400);
      const { workspace } = c.get('auth');
      const body = updateCampaignSenderSchema.parse(await c.req.json());
      const sender = await campaignService.updateSenderProfile(workspace.id, id, body);
      if (!sender) return c.json({ error: 'Sender profile not found' }, 404);
      return c.json({ sender });
    } catch (err) {
      return handleCampaignError(c, err);
    }
  });

  router.delete('/campaigns/senders/:id', requirePermission('workspace:manage'), async c => {
    const id = c.req.param('id');
    if (!UUID_RE.test(id)) return c.json({ error: 'Invalid sender ID' }, 400);
    const { workspace } = c.get('auth');
    const ok = await campaignService.deleteSenderProfile(workspace.id, id);
    if (!ok) return c.json({ error: 'Sender profile not found' }, 404);
    return c.json({ ok: true });
  });

  router.post('/campaigns/senders/:id/test', requirePermission('workspace:manage'), async c => {
    try {
      const id = c.req.param('id');
      if (!UUID_RE.test(id)) return c.json({ error: 'Invalid sender ID' }, 400);
      const { workspace } = c.get('auth');
      const body = testCampaignSenderSchema.parse(await c.req.json());
      const result = await campaignService.testSenderProfile(workspace.id, id, body);
      return c.json(result);
    } catch (err) {
      return handleCampaignError(c, err);
    }
  });

  // Templates
  router.get('/campaigns/lists', requirePermission('campaigns:read'), async c => c.json({ lists: await campaignService.lists(c.get('auth').workspace.id) }));
  router.post('/campaigns/lists', requirePermission('campaigns:write'), async c => {
    try {
      const input = campaignListSchema.parse(await c.req.json());
      return c.json({ list: await campaignService.addList(c.get('auth').workspace.id, input) }, 201);
    } catch (err) {
      return handleCampaignError(c, err);
    }
  });
  router.delete('/campaigns/lists/:id', requirePermission('campaigns:delete'), async c => {
    const id = c.req.param('id');
    if (!UUID_RE.test(id) || !(await campaignService.deleteList(c.get('auth').workspace.id, id))) return c.json({ error: 'List not found' }, 404);
    return c.json({ ok: true });
  });
  router.get('/campaigns/templates', requirePermission('campaigns:read'), async c => {
    const { workspace } = c.get('auth');
    return c.json({ templates: await campaignService.listTemplates(workspace.id) });
  });

  router.post('/campaigns/templates', requirePermission('campaigns:write'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = createCampaignTemplateSchema.parse(await c.req.json());
      const template = await campaignService.createTemplate(workspace.id, body);
      return c.json({ template }, 201);
    } catch (err) {
      return handleCampaignError(c, err);
    }
  });

  router.patch('/campaigns/templates/:id', requirePermission('campaigns:write'), async c => {
    try {
      const id = c.req.param('id');
      if (!UUID_RE.test(id)) return c.json({ error: 'Invalid template ID' }, 400);
      const { workspace } = c.get('auth');
      const body = updateCampaignTemplateSchema.parse(await c.req.json());
      const template = await campaignService.updateTemplate(workspace.id, id, body);
      if (!template) return c.json({ error: 'Template not found' }, 404);
      return c.json({ template });
    } catch (err) {
      return handleCampaignError(c, err);
    }
  });

  router.delete('/campaigns/templates/:id', requirePermission('campaigns:delete'), async c => {
    const id = c.req.param('id');
    if (!UUID_RE.test(id)) return c.json({ error: 'Invalid template ID' }, 400);
    const { workspace } = c.get('auth');
    const ok = await campaignService.deleteTemplate(workspace.id, id);
    if (!ok) return c.json({ error: 'Template not found' }, 404);
    return c.json({ ok: true });
  });

  // Audience Preview
  router.post('/campaigns/audience/preview', requirePermission('campaigns:read'), async c => {
    try {
      const { workspace } = c.get('auth');
      const filter = campaignAudienceSchema.parse(await c.req.json());
      return c.json({ preview: await campaignService.previewAudience(workspace.id, filter) });
    } catch (err) {
      return handleCampaignError(c, err);
    }
  });

  router.get('/campaigns/dispatch-readiness', requirePermission('campaigns:read'), async c => {
    try {
      const senderId = c.req.query('senderId') || null;
      if (senderId && !UUID_RE.test(senderId)) return c.json({ error: 'Invalid sender ID' }, 400);
      const { workspace } = c.get('auth');
      return c.json({ sender: await campaignService.dispatchReadiness(workspace.id, senderId) });
    } catch (err) {
      return handleCampaignError(c, err);
    }
  });

  // Unsubscribe / Suppression List
  router.get('/campaigns/unsubscribes', requirePermission('campaigns:read'), async c => {
    const { workspace } = c.get('auth');
    return c.json({ unsubscribes: await campaignService.listUnsubscribes(workspace.id) });
  });

  router.post('/campaigns/unsubscribes', requirePermission('campaigns:write'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = addUnsubscribeSchema.parse(await c.req.json());
      const entry = await campaignService.addUnsubscribe(workspace.id, body);
      return c.json({ entry }, 201);
    } catch (err) {
      return handleCampaignError(c, err);
    }
  });

  router.delete('/campaigns/unsubscribes/:id', requirePermission('campaigns:write'), async c => {
    const id = c.req.param('id');
    if (!UUID_RE.test(id)) return c.json({ error: 'Invalid unsubscribe ID' }, 400);
    const { workspace } = c.get('auth');
    const ok = await campaignService.removeUnsubscribe(workspace.id, id);
    if (!ok) return c.json({ error: 'Suppression entry not found' }, 404);
    return c.json({ ok: true });
  });

  // Campaigns CRUD & Actions
  router.get('/campaigns', requirePermission('campaigns:read'), async c => {
    const { workspace } = c.get('auth');
    const all = await campaignService.listCampaigns(workspace.id, { status: c.req.query('status') || undefined });
    const { items, meta } = applyListQuery(all, parseListQuery(c), {
      searchFields: camp => [camp.name, camp.subject, camp.status, camp.senderProfileName, camp.senderFromEmail],
      sortAccessors: {
        updatedAt: camp => camp.updatedAt,
        createdAt: camp => camp.createdAt,
        sentCount: camp => camp.sentCount,
        name: camp => camp.name,
      },
    });
    return c.json({ campaigns: items, meta });
  });

  router.post('/campaigns', requirePermission('campaigns:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = createCampaignSchema.parse(await c.req.json());
      const campaign = await campaignService.createCampaign(workspace.id, user.id, body);
      return c.json({ campaign }, 201);
    } catch (err) {
      return handleCampaignError(c, err);
    }
  });

  router.post('/campaigns/preview-draft', requirePermission('campaigns:read'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = previewCampaignSchema.parse(await c.req.json().catch(() => ({})));
      const preview = await campaignService.previewCampaign(workspace.id, null, body);
      return c.json(preview);
    } catch (err) {
      return handleCampaignError(c, err);
    }
  });

  router.get('/campaigns/:id', requirePermission('campaigns:read'), async c => {
    const id = c.req.param('id');
    if (!UUID_RE.test(id)) return c.json({ error: 'Invalid campaign ID' }, 400);
    const { workspace } = c.get('auth');
    const detail = await campaignService.getCampaignDetail(workspace.id, id);
    if (!detail) return c.json({ error: 'Campaign not found' }, 404);
    return c.json(detail);
  });

  router.patch('/campaigns/:id', requirePermission('campaigns:write'), async c => {
    try {
      const id = c.req.param('id');
      if (!UUID_RE.test(id)) return c.json({ error: 'Invalid campaign ID' }, 400);
      const { workspace } = c.get('auth');
      const body = updateCampaignSchema.parse(await c.req.json());
      const campaign = await campaignService.updateCampaign(workspace.id, id, body);
      if (!campaign) return c.json({ error: 'Campaign not found' }, 404);
      return c.json({ campaign });
    } catch (err) {
      return handleCampaignError(c, err);
    }
  });

  router.delete('/campaigns/:id', requirePermission('campaigns:delete'), async c => {
    try {
      const id = c.req.param('id');
      if (!UUID_RE.test(id)) return c.json({ error: 'Invalid campaign ID' }, 400);
      const { workspace } = c.get('auth');
      const ok = await campaignService.deleteCampaign(workspace.id, id);
      if (!ok) return c.json({ error: 'Campaign not found' }, 404);
      return c.json({ ok: true });
    } catch (err) {
      return handleCampaignError(c, err);
    }
  });

  router.post('/campaigns/:id/duplicate', requirePermission('campaigns:write'), async c => {
    try {
      const id = c.req.param('id');
      if (!UUID_RE.test(id)) return c.json({ error: 'Invalid campaign ID' }, 400);
      const { user, workspace } = c.get('auth');
      const campaign = await campaignService.duplicateCampaign(workspace.id, id, user.id);
      return c.json({ campaign }, 201);
    } catch (err) {
      return handleCampaignError(c, err);
    }
  });

  router.post('/campaigns/:id/preview', requirePermission('campaigns:read'), async c => {
    try {
      const id = c.req.param('id');
      if (!UUID_RE.test(id)) return c.json({ error: 'Invalid campaign ID' }, 400);
      const { workspace } = c.get('auth');
      const body = previewCampaignSchema.parse(await c.req.json().catch(() => ({})));
      const preview = await campaignService.previewCampaign(workspace.id, id, body);
      return c.json(preview);
    } catch (err) {
      return handleCampaignError(c, err);
    }
  });

  router.post('/campaigns/:id/test', requirePermission('campaigns:send'), async c => {
    try {
      const id = c.req.param('id');
      if (!UUID_RE.test(id)) return c.json({ error: 'Invalid campaign ID' }, 400);
      const { workspace } = c.get('auth');
      const body = sendTestCampaignSchema.parse(await c.req.json());
      const res = await campaignService.sendTestEmail(workspace.id, id, body.toEmail);
      return c.json(res);
    } catch (err) {
      return handleCampaignError(c, err);
    }
  });

  router.post('/campaigns/:id/send', requirePermission('campaigns:send'), async c => {
    try {
      const id = c.req.param('id');
      if (!UUID_RE.test(id)) return c.json({ error: 'Invalid campaign ID' }, 400);
      const { workspace } = c.get('auth');
      const raw = await c.req.text();
      let input: unknown = {};
      try {
        if (raw.trim()) input = JSON.parse(raw);
      } catch {
        return c.json({ error: 'Use JSON to submit the reviewed audience.' }, 400);
      }
      const { reviewToken } = dispatchCampaignSchema.parse(input);
      const campaign = await campaignService.sendCampaignNow(workspace.id, id, { reviewToken });
      return c.json({ campaign });
    } catch (err) {
      return handleCampaignError(c, err);
    }
  });

  router.post('/campaigns/:id/schedule', requirePermission('campaigns:send'), async c => {
    try {
      const id = c.req.param('id');
      if (!UUID_RE.test(id)) return c.json({ error: 'Invalid campaign ID' }, 400);
      const { workspace } = c.get('auth');
      const body = scheduleCampaignSchema.parse(await c.req.json());
      const campaign = await campaignService.scheduleCampaign(workspace.id, id, body.scheduledAt, body.reviewToken);
      return c.json({ campaign });
    } catch (err) {
      return handleCampaignError(c, err);
    }
  });

  router.post('/campaigns/:id/pause', requirePermission('campaigns:send'), async c => {
    try {
      const id = c.req.param('id');
      if (!UUID_RE.test(id)) return c.json({ error: 'Invalid campaign ID' }, 400);
      const { workspace } = c.get('auth');
      const campaign = await campaignService.pauseCampaign(workspace.id, id);
      return c.json({ campaign });
    } catch (err) {
      return handleCampaignError(c, err);
    }
  });

  router.post('/campaigns/:id/resume', requirePermission('campaigns:send'), async c => {
    try {
      const id = c.req.param('id');
      if (!UUID_RE.test(id)) return c.json({ error: 'Invalid campaign ID' }, 400);
      const { workspace } = c.get('auth');
      const campaign = await campaignService.sendCampaignNow(workspace.id, id, { resumeOnly: true });
      return c.json({ campaign });
    } catch (err) {
      return handleCampaignError(c, err);
    }
  });

  router.post('/campaigns/:id/cancel', requirePermission('campaigns:send'), async c => {
    try {
      const id = c.req.param('id');
      if (!UUID_RE.test(id)) return c.json({ error: 'Invalid campaign ID' }, 400);
      const { workspace } = c.get('auth');
      const campaign = await campaignService.cancelCampaign(workspace.id, id);
      return c.json({ campaign });
    } catch (err) {
      return handleCampaignError(c, err);
    }
  });

  return router;
}

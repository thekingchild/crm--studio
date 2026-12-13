import { createHmac, timingSafeEqual } from 'node:crypto';
import type { ReportDelivery } from '../services/report-delivery.js';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  customReportSchema,
  dashboardDateSchema,
  measureSchema,
  saveReportSchema,
  reportReferenceSchema,
  scheduleReportRequestSchema,
  type AuthSessionPayload,
  type SavedReport,
} from '@crm-studio/shared';
import { requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import { resolveRange } from '../services/dashboard-service.js';
import { ReportLimitError } from '../services/collections-report.js';
import { reportLibrary, type SavedReportStore } from '../services/saved-report-store.js';
import type { PmStore } from '../services/pm-store.js';
import type { ReportService } from '../services/report-service.js';
import type { PdfService } from '../services/pdf-service.js';
import { exportCustomReport, exportTypes } from '../services/custom-report-export.js';

const sourceSchema = z.union([z.strictObject({ query: customReportSchema }), reportReferenceSchema]);
const updateSchema = saveReportSchema.extend({ revision: z.uuid() });
const selectionSchema = z.object({
  group: z.string().max(100),
  metric: measureSchema,
  page: z.coerce.number().int().min(1).max(1000).default(1),
});

export function customReportRoutes(reports: ReportService, store: SavedReportStore, pm: PmStore, pdf: PdfService, delivery: ReportDelivery) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use('*', requirePermission('reports:read'), requirePermission('invoices:read'), requirePermission('payments:read'), async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });

  async function teamsFor({ workspace, user }: AuthSessionPayload) {
    return pm.listTeamsForUser(workspace.id, user.id);
  }
  // Personal definitions belong to staff identities. An API key does not inherit its creator's library.
  router.use('/saved/*', async (c, next) => {
    if (c.get('actorType') !== 'user') return c.json({ error: 'Staff session required' }, 403);
    await next();
  });
  router.get('/saved', async c => c.json(await reportLibrary(store, pm, c.get('auth'))));
  router.post('/saved', async c => {
    const parsed = saveReportSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Check the report name, filters and measures.' }, 400);
    const auth = c.get('auth');
    if (parsed.data.teamId && !(await teamsFor(auth)).some(t => t.id === parsed.data.teamId)) return c.json({ error: 'Unknown team' }, 400);
    const report = await store.save(auth.workspace.id, auth.user.id, parsed.data);
    return c.json({ report }, 201);
  });
  router.put('/saved/:id', async c => {
    const parsed = updateSchema.safeParse(await c.req.json().catch(() => null));
    const id = c.req.param('id');
    if (!parsed.success || !z.uuid().safeParse(id).success) return c.json({ error: 'Invalid report update' }, 400);
    const { revision, ...definition } = parsed.data;
    const auth = c.get('auth');
    if (definition.teamId && !(await teamsFor(auth)).some(t => t.id === definition.teamId)) return c.json({ error: 'Unknown team' }, 400);
    const report = await store.save(auth.workspace.id, auth.user.id, definition, { id, revision });
    if (!report) return c.json({ error: 'Report unavailable or changed. Reload the library.' }, 409);
    return c.json({ report });
  });
  router.delete('/saved/:id', async c => {
    const parsed = reportReferenceSchema.safeParse({ id: c.req.param('id'), revision: c.req.query('revision') });
    if (!parsed.success) return c.json({ error: 'Invalid report reference' }, 400);
    const { workspace, user } = c.get('auth');
    if (!(await store.remove(workspace.id, user.id, parsed.data))) return c.json({ error: 'Report unavailable or changed. Reload the library.' }, 409);
    return c.json({ ok: true });
  });

  async function owned(auth: AuthSessionPayload, id: string, revision: string | undefined) {
    if (!z.uuid().safeParse(id).success || !revision) return;
    const [report] = await store.list(auth.workspace.id, id);
    if (report?.ownerId === auth.user.id && report.revision === revision) return report;
  }
  router.get('/saved/:id/schedule', async c => {
    const report = await owned(c.get('auth'), c.req.param('id'), c.req.query('revision'));
    if (!report) return c.json({ error: 'Report unavailable or changed. Reload the library.' }, 404);
    return c.json(await delivery.details(report));
  });
  router.put('/saved/:id/schedule', async c => {
    const input = scheduleReportRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: 'Check the delivery time, time zone and recipients.' }, 400);
    const { revision, version, config } = input.data;
    const report = await owned(c.get('auth'), c.req.param('id'), revision);
    if (!report) return c.json({ error: 'Report unavailable or changed. Reload the library.' }, 404);
    if (!(await delivery.configure(report, config, version)))
      return c.json({ error: 'Schedule or recipient access changed. Reload and check recipients.' }, 409);
    return c.json(await delivery.details(report));
  });
  router.get('/saved/:id/download', async c => {
    const { workspace, user } = c.get('auth');
    const id = c.req.param('id');
    const file = z.uuid().safeParse(id).success && (await delivery.download(workspace.id, id, user.id, c.req.query('link') ?? ''));
    if (!file) return c.json({ error: 'Report unavailable or link expired.' }, 404);
    c.set('auditChange', { action: 'export', resource: 'custom_report', resourceId: id, after: { format: file.format } });
    c.header('Content-Type', exportTypes[file.format]);
    c.header('Content-Disposition', `attachment; filename="collections_${id}.${file.format}"`);
    return c.body(new Uint8Array(file.bytes));
  });

  router.get('/:action', async c => {
    const action = c.req.param('action');
    if (!['preview', 'ledger', 'export.csv', 'export.xlsx', 'export.html', 'export.pdf'].includes(action))
      return c.json({ error: 'Unknown report action' }, 404);
    const raw = c.req.query('source');
    if (!raw || raw.length > 2048) return c.json({ error: 'Missing or oversized report definition' }, 400);
    let source: unknown;
    try {
      source = JSON.parse(raw);
    } catch {
      return c.json({ error: 'Invalid report definition' }, 400);
    }
    const parsed = sourceSchema.safeParse(source);
    if (!parsed.success) return c.json({ error: 'Invalid report definition. Check the dates, measures, grouping and sort.' }, 400);
    const auth = c.get('auth');
    const { workspace } = auth;
    const ref = parsed.data;
    let definition: SavedReport | undefined;
    if ('id' in ref) {
      if (c.get('actorType') !== 'user') return c.json({ error: 'Staff session required' }, 403);
      definition = (await reportLibrary(store, pm, auth, ref.id)).reports.find(row => row.revision === ref.revision);
      if (!definition) return c.json({ error: 'Report unavailable or changed. Reload the library.' }, 404);
    }
    let custom = 'query' in ref ? ref.query : definition!.query;
    if (action === 'preview' && definition && c.req.query('range')) {
      const { source: _source, ...query } = c.req.query();
      const dates = dashboardDateSchema.safeParse(query);
      if (!dates.success || dates.data.range === 'global') return c.json({ error: 'Invalid widget dates' }, 400);
      const { from, to } = resolveRange(dates.data, auth.user.timezone || workspace.timezone);
      const adjusted = customReportSchema.safeParse({ ...custom, range: { from, to } });
      if (!adjusted.success) return c.json({ error: 'Invalid issue dates' }, 400);
      custom = adjusted.data;
    }
    try {
      if (action === 'ledger') {
        const selection = selectionSchema.safeParse(c.req.query());
        if (!selection.success || !custom.measures.includes(selection.data.metric)) return c.json({ error: 'Invalid report figure' }, 400);
        const { metric, group, page } = selection.data;
        const [period, currency, dimension, ...extra] = group.split(':');
        const validPeriod = period === 'current' || (custom.comparison === 'previous' && period === 'previous');
        const validDimension =
          custom.groupBy === 'currency'
            ? dimension === undefined
            : custom.groupBy === 'customer'
              ? z.uuid().safeParse(dimension).success
              : /^\d{4}-(0[1-9]|1[0-2])$/.test(dimension ?? '');
        if (!validPeriod || !validDimension || !/^[A-Z]{3}$/.test(currency ?? '') || (custom.currency && currency !== custom.currency) || extra.length)
          return c.json({ error: 'Invalid group for this report' }, 400);
        return c.json({ ledger: await reports.getReportLedger(workspace.id, 'collections', metric, group, page, { custom }) });
      }
      const report = await reports.previewCustomReport(workspace.id, custom);
      if (action === 'preview') return c.json({ report });
      const format = action.slice('export.'.length) as keyof typeof exportTypes;
      try {
        const { filename, bytes } = await exportCustomReport(report, custom, format, workspace, pdf, definition?.name);
        c.set('auditChange', { action: 'export', resource: 'custom_report', resourceId: definition?.id, after: { format } });
        c.header('Content-Type', exportTypes[format]);
        if (format !== 'html') c.header('Content-Disposition', `attachment; filename="${filename}"`);
        return c.body(new Uint8Array(bytes));
      } catch (error) {
        if (format === 'pdf') return c.json({ error: 'PDF rendering engine unavailable' }, 503);
        throw error;
      }
    } catch (error) {
      if (error instanceof ReportLimitError) return c.json({ error: error.message }, 422);
      throw error;
    }
  });
  return router;
}

export function internalReportRoutes(delivery: ReportDelivery, key: string, workspaceIds: () => Promise<string[]>) {
  const router = new Hono();
  router.post('/internal/reports/tick', async c => {
    const ts = c.req.header('x-crm-worker-ts') ?? '';
    const sig = c.req.header('x-crm-worker-sig') ?? '';
    if (
      !key ||
      !/^\d{13}$/.test(ts) ||
      Math.abs(Date.now() - Number(ts)) > 60000 ||
      !/^[a-f0-9]{64}$/.test(sig) ||
      !timingSafeEqual(
        createHmac('sha256', key)
          .update('report-tick:' + ts)
          .digest(),
        Buffer.from(sig, 'hex'),
      )
    )
      return c.json({ error: 'Invalid worker credentials' }, 401);
    let processed = 0;
    for (const id of await workspaceIds()) processed += await delivery.tick(id);
    return c.json({ processed });
  });
  return router;
}

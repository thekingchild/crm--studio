import type { ReportDelivery } from '../services/report-delivery.js';
import { customReportRoutes } from './custom-reports.js';
import type { SavedReportStore } from '../services/saved-report-store.js';
import type { PmStore } from '../services/pm-store.js';
import { z } from 'zod';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import { collectionRangeSchema, hasPermission, REPORT_LEDGER_METRICS, REPORT_SOURCE_PERMISSIONS, REPORT_TYPES, type ReportType } from '@crm-studio/shared';
import { createRequireAuth, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import type { PdfService } from '../services/pdf-service.js';
import type { ReportService } from '../services/report-service.js';

function isReportType(val: string): val is ReportType {
  return REPORT_TYPES.includes(val as ReportType);
}

export function createReportRoutes(
  authService: AuthService,
  reportService: ReportService,
  pdfService: PdfService,
  savedReports: SavedReportStore,
  pm: PmStore,
  delivery: ReportDelivery,
) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use('*', createRequireAuth(authService));

  router.route('/reports/custom', customReportRoutes(reportService, savedReports, pm, pdfService, delivery));

  const revenueDates = z.object({ from: z.iso.date().optional(), to: z.iso.date().optional() }).refine(({ from, to }) => !from || !to || from <= to);
  const checkRevenue = createMiddleware<{ Variables: AuthContextVariables }>(async (c, next) => {
    const type = c.req.param('type');
    if (type && type.replace(/-/g, '_') !== 'revenue_mrr') return next();
    if (!revenueDates.safeParse(c.req.query()).success) return c.json({ error: 'Choose valid revenue dates in chronological order.' }, 400);
    c.header('Cache-Control', 'no-store');
    await next();
  });

  const checkCollections = createMiddleware<{ Variables: AuthContextVariables }>(async (c, next) => {
    const type = c.req.param('type');
    if (type && type !== 'collections') return next();
    const { user } = c.get('auth');
    if (user.role.key !== 'owner' && (!hasPermission(user.role.permissions, 'invoices:read') || !hasPermission(user.role.permissions, 'payments:read')))
      return c.json({ error: 'Invoice and payment access required', code: 'FORBIDDEN' }, 403);
    if (!collectionRangeSchema.safeParse(c.req.query()).success)
      return c.json({ error: 'Select a valid issue date range with an earlier comparison period.' }, 400);
    c.header('Cache-Control', 'no-store');
    await next();
  });

  router.get('/reports/subscriptions', requirePermission('reports:read'), requirePermission('invoices:read'), async c =>
    c.json({ rows: await reportService.subscriptions(c.get('auth').workspace.id) }),
  );
  router.get('/reports/collections', requirePermission('reports:read'), checkCollections, async c => {
    const report = await reportService.getCollectionsReport(c.get('auth').workspace.id, c.req.query());
    return c.json({ report });
  });

  router.get('/reports/revenue-mrr', requirePermission('reports:read'), checkRevenue, async c => {
    const { workspace } = c.get('auth');
    const report = await reportService.getRevenueMrrReport(workspace.id, { from: c.req.query('from'), to: c.req.query('to') });
    return c.json({ report });
  });

  router.get('/reports/ar-aging', requirePermission('reports:read'), async c => {
    const { workspace } = c.get('auth');
    const report = await reportService.getArAgingReport(workspace.id, { asOfDate: c.req.query('asOfDate') });
    return c.json({ report });
  });

  router.get('/reports/tax-summary', requirePermission('reports:read'), async c => {
    const { workspace } = c.get('auth');
    const report = await reportService.getTaxSummaryReport(workspace.id, { from: c.req.query('from'), to: c.req.query('to') });
    return c.json({ report });
  });

  router.get('/reports/income-expenses', requirePermission('reports:read'), async c => {
    const { workspace } = c.get('auth');
    const report = await reportService.getIncomeVsExpensesReport(workspace.id, { from: c.req.query('from'), to: c.req.query('to') });
    return c.json({ report });
  });

  router.get('/reports/project-profitability', requirePermission('reports:read'), async c => {
    const { workspace } = c.get('auth');
    const report = await reportService.getProjectProfitabilityReport(workspace.id, { from: c.req.query('from'), to: c.req.query('to') });
    return c.json({ report });
  });

  router.get('/reports/timesheet-utilization', requirePermission('reports:read'), async c => {
    const { workspace } = c.get('auth');
    const report = await reportService.getTimesheetUtilizationReport(workspace.id, { from: c.req.query('from'), to: c.req.query('to') });
    return c.json({ report });
  });

  router.get('/reports/sales-pipeline', requirePermission('reports:read'), async c => {
    const { workspace } = c.get('auth');
    const report = await reportService.getSalesPipelineReport(workspace.id, { from: c.req.query('from'), to: c.req.query('to') });
    return c.json({ report });
  });

  router.get('/reports/:type/ledger', requirePermission('reports:read'), checkRevenue, checkCollections, async c => {
    const type = c.req.param('type').replace(/-/g, '_');
    const metric = c.req.query('metric') ?? '';
    if (!isReportType(type) || !Object.hasOwn(REPORT_LEDGER_METRICS[type], metric)) {
      return c.json({ error: 'Unknown report figure' }, 400);
    }
    const { user, workspace } = c.get('auth');
    const definition = REPORT_LEDGER_METRICS[type][metric]!;
    if (user.role.key !== 'owner' && definition.sources.some(source => !hasPermission(user.role.permissions, REPORT_SOURCE_PERMISSIONS[source]))) {
      return c.json({ error: 'Permission to read the source records is required', code: 'FORBIDDEN' }, 403);
    }
    const page = Number(c.req.query('page') ?? 1);
    const group = c.req.query('group') || undefined;
    if (type === 'collections' && !/^(current|previous):[A-Z]{3}$/.test(group ?? '')) return c.json({ error: 'Select a collection period and currency' }, 400);
    if (!Number.isSafeInteger(page) || page < 1 || page > 100_000 || (group && group.length > 320)) {
      return c.json({ error: 'Invalid ledger filter' }, 400);
    }
    const ledger = await reportService.getReportLedger(workspace.id, type, metric, group, page, {
      from: c.req.query('from'),
      to: c.req.query('to'),
      asOfDate: c.req.query('asOfDate'),
    });
    return c.json({ ledger });
  });

  router.get('/reports/:type/export.csv', requirePermission('reports:read'), checkRevenue, checkCollections, async c => {
    const rawType = c.req.param('type').replace(/-/g, '_');
    if (!isReportType(rawType)) return c.json({ error: 'Unknown report type' }, 400);
    const { workspace } = c.get('auth');
    const { filename, csv } = await reportService.exportReportCsv(workspace.id, rawType, {
      from: c.req.query('from'),
      to: c.req.query('to'),
      asOfDate: c.req.query('asOfDate'),
    });
    c.set('auditChange', { action: 'export', resource: 'report', after: { format: 'csv', dataset: rawType } });
    return new Response(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
      },
    });
  });

  router.get('/reports/:type/export.html', requirePermission('reports:read'), checkRevenue, checkCollections, async c => {
    const rawType = c.req.param('type').replace(/-/g, '_');
    if (!isReportType(rawType)) return c.json({ error: 'Unknown report type' }, 400);
    const { workspace } = c.get('auth');
    const { input } = await reportService.buildReportPdfInput(workspace.id, rawType, {
      from: c.req.query('from'),
      to: c.req.query('to'),
      asOfDate: c.req.query('asOfDate'),
    });
    c.header('Cache-Control', 'no-store');
    c.set('auditChange', { action: 'export', resource: 'report', after: { format: 'html', dataset: rawType } });
    return c.html(pdfService.renderReportHtml(input));
  });

  router.get('/reports/:type/export.pdf', requirePermission('reports:read'), checkRevenue, checkCollections, async c => {
    const rawType = c.req.param('type').replace(/-/g, '_');
    if (!isReportType(rawType)) return c.json({ error: 'Unknown report type' }, 400);
    const { workspace } = c.get('auth');
    const { filenameBase, input } = await reportService.buildReportPdfInput(workspace.id, rawType, {
      from: c.req.query('from'),
      to: c.req.query('to'),
      asOfDate: c.req.query('asOfDate'),
    });
    try {
      const { bytes, filename } = await pdfService.renderReportPdf(input, filenameBase);
      const body = new Uint8Array(bytes.byteLength);
      body.set(bytes);
      const disp = c.req.query('disposition') === 'inline' ? 'inline' : 'attachment';
      c.set('auditChange', { action: 'export', resource: 'report', after: { format: 'pdf', dataset: rawType } });
      return new Response(body, {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `${disp}; filename="${filename}"`,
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

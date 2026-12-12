import { Hono } from 'hono';
import { z } from 'zod';
import {
  customReportSchema,
  measureSchema,
  saveReportSchema,
  reportReferenceSchema,
  toCsv,
  type AuthSessionPayload,
  type ReportLibrary,
  type SavedReport,
} from '@crm-studio/shared';
import { requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import { customTable, ReportLimitError } from '../services/collections-report.js';
import type { SavedReportStore } from '../services/saved-report-store.js';
import type { PmStore } from '../services/pm-store.js';
import type { ReportService } from '../services/report-service.js';
import type { PdfService } from '../services/pdf-service.js';
import { reportWorkbook } from '../services/report-workbook.js';

const sourceSchema = z.union([z.strictObject({ query: customReportSchema }), reportReferenceSchema]);
const updateSchema = saveReportSchema.extend({ revision: z.uuid() });
const selectionSchema = z.object({
  group: z.string().max(100),
  metric: measureSchema,
  page: z.coerce.number().int().min(1).max(1000).default(1),
});

export function customReportRoutes(reports: ReportService, store: SavedReportStore, pm: PmStore, pdf: PdfService) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use('*', requirePermission('reports:read'), requirePermission('invoices:read'), requirePermission('payments:read'), async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });

  async function teamsFor({ workspace, user }: AuthSessionPayload) {
    return (await pm.getBootstrap(workspace.id, user.id)).teams;
  }
  async function library(auth: AuthSessionPayload, id?: string): Promise<ReportLibrary> {
    const [teams, stored] = await Promise.all([teamsFor(auth), store.list(auth.workspace.id, id)]);
    const memberships = new Set(teams.filter(t => t.memberIds.includes(auth.user.id)).map(t => t.id));
    const visible: SavedReport[] = [];
    for (const { ownerId, workspaceId, ...row } of stored) {
      const owned = ownerId === auth.user.id;
      if (workspaceId === auth.workspace.id && (owned || (row.teamId && memberships.has(row.teamId)))) visible.push({ ...row, owned });
    }
    return { reports: visible.sort((a, b) => a.name.localeCompare(b.name)), teams: teams.map(({ id, name }) => ({ id, name })) };
  }

  // Personal definitions belong to staff identities. An API key does not inherit its creator's library.
  router.use('/saved/*', async (c, next) => {
    if (c.get('actorType') !== 'user') return c.json({ error: 'Staff session required' }, 403);
    await next();
  });
  router.get('/saved', async c => c.json(await library(c.get('auth'))));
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
      definition = (await library(auth, ref.id)).reports.find(row => row.revision === ref.revision);
      if (!definition) return c.json({ error: 'Report unavailable or changed. Reload the library.' }, 404);
    }
    const custom = 'query' in ref ? ref.query : definition!.query;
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
      const { columns, rows, coverage } = customTable(report, custom);
      const base = `collections_${report.range.from}_${report.range.to}`;
      if (action === 'export.csv') {
        c.header('Content-Disposition', `attachment; filename="${base}.csv"`);
        c.header('Content-Type', 'text/csv; charset=utf-8');
        return c.body(toCsv([...columns, 'Observation'], rows.length ? rows.map(row => [...row, coverage]) : [[...columns.map(() => ''), coverage]]));
      }
      if (action === 'export.xlsx') {
        c.header('Content-Disposition', `attachment; filename="${base}.xlsx"`);
        c.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        return c.body(new Uint8Array(reportWorkbook(report, custom, columns, coverage)));
      }
      const input = {
        workspaceName: workspace.name,
        brandColor: workspace.brandColor,
        generatedAt: new Date().toISOString(),
        title: definition?.name ?? 'Custom collections report',
        subtitle: `${report.range.from} to ${report.range.to} · ${coverage}`,
        kpis: [],
        columns,
        rows,
        footnote: 'Amounts use invoice currency, net of completed refunds. Average days includes only full payments through day 30.',
      };
      if (action === 'export.html') return c.html(pdf.renderReportHtml(input));
      try {
        const { bytes, filename } = await pdf.renderReportPdf(input, base);
        c.header('Content-Type', 'application/pdf');
        c.header('Content-Disposition', `attachment; filename="${filename}"`);
        return c.body(new Uint8Array(bytes));
      } catch {
        return c.json({ error: 'PDF rendering engine unavailable' }, 503);
      }
    } catch (error) {
      if (error instanceof ReportLimitError) return c.json({ error: error.message }, 422);
      throw error;
    }
  });
  return router;
}

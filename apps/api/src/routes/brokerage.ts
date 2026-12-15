import type { BrokerageReports } from '../services/brokerage-reports.js';
import { registerCsv } from '../services/brokerage-exports.js';
import type { InsuranceDelivery } from '../services/brokerage-delivery.js';
import { z } from 'zod';
import {
  brokerageReportFilter,
  brokerageRegisters,
  closingDateSchema,
  statementImportSchema,
  statementCommitSchema,
  statementReviewSchema,
} from '@crm-studio/shared';
import type { ClientStatementService } from '../services/brokerage-statements.js';
import type { CorrectionService } from '../services/brokerage-corrections.js';
import type { TransferService } from '../services/brokerage-transfers.js';
import type { CommissionService } from '../services/brokerage-commissions.js';
import type { CollectionService } from '../services/brokerage-receipts.js';
import { AccountingError } from '../services/accounting-service.js';
import type { PolicyService } from '../services/brokerage-policies.js';
import { Hono } from 'hono';
import { createRequireAuth, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import { BrokerageError, type BrokerageService } from '../services/brokerage.js';

export function brokerageRoutes(
  auth: AuthService,
  service: BrokerageService,
  policies: PolicyService,
  collections: CollectionService,
  commissions: CommissionService,
  transfers: TransferService,
  corrections: CorrectionService,
  statements: ClientStatementService,
  deliveries: InsuranceDelivery,
  reports: BrokerageReports,
) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use('*', createRequireAuth(auth), async (c, next) => {
    c.header('Cache-Control', 'private, no-store');
    if (c.get('actorType') !== 'user') return c.json({ error: 'A staff session is required.' }, 403);
    await next();
  });
  router.onError((err, c) => {
    if (err instanceof z.ZodError || err instanceof SyntaxError) return c.json({ error: 'Check the statement, review or date.' }, 400);
    if (err instanceof BrokerageError || err instanceof AccountingError) return c.json({ error: err.message }, err.status);
    return c.json({ error: 'Brokerage operation unavailable. Retry later.' }, 503);
  });
  router.get('/reports', async c => {
    const { workspace, user } = c.get('auth');
    const filter = brokerageReportFilter.parse(c.req.query());
    return c.json(await reports.report(workspace.id, user.id, filter));
  });
  router.get('/reports/:register/export.csv', async c => {
    const { workspace, user } = c.get('auth');
    const filter = brokerageReportFilter.parse(c.req.query());
    const register = z.enum(brokerageRegisters).parse(c.req.param('register'));
    const report = await reports.report(workspace.id, user.id, filter, register);
    const draft = register === 'regulatory' && report.finance?.forms.some(f => f.status === 'Draft') ? 'DRAFT-' : '';
    const csv = registerCsv(register, report);
    c.set('auditChange', { action: 'export', resource: 'report', after: { format: 'csv', dataset: 'brokerage' } });
    return c.body(csv, 200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="' + draft + register + '-' + filter.from + '-' + filter.through + '.csv"',
      'X-Content-Type-Options': 'nosniff',
    });
  });
  router.get('/delivery', async c => {
    const { workspace, user } = c.get('auth');
    return c.json(await deliveries.list(workspace.id, user.id));
  });
  router.post('/delivery/preview', async c => {
    const { workspace, user } = c.get('auth');
    return c.json(await deliveries.preview(workspace.id, user.id, await c.req.json()));
  });
  router.post('/delivery', async c => {
    const { workspace, user } = c.get('auth');
    return c.json(await deliveries.command(workspace.id, user.id, await c.req.json()));
  });
  router.get('/delivery/:id', async c => {
    const { workspace, user } = c.get('auth');
    const bytes = await deliveries.staffPdf(workspace.id, user.id, c.req.param('id'));
    return c.body(new Uint8Array(bytes), 200, {
      'Content-Type': 'application/pdf',
      'Content-Disposition': 'attachment; filename="insurance.pdf"',
      'X-Content-Type-Options': 'nosniff',
    });
  });
  router.get('/reconciliation', async c => {
    const { workspace, user } = c.get('auth');
    return c.json(await statements.report(workspace.id, user.id, closingDateSchema.parse(c.req.query('through'))));
  });
  router.get('/statements', async c => {
    const { workspace, user } = c.get('auth');
    return c.json({
      statements: await statements.list(
        workspace.id,
        user.id,
        z.coerce
          .number()
          .int()
          .positive()
          .max(100000)
          .parse(c.req.query('page') ?? 1),
      ),
    });
  });
  router.post('/statements/preview', async c => {
    const { workspace, user } = c.get('auth');
    return c.json(await statements.preview(workspace.id, user.id, statementImportSchema.parse(await c.req.json())));
  });
  router.post('/statements', async c => {
    const { workspace, user } = c.get('auth');
    return c.json({ statement: await statements.commit(workspace.id, user.id, statementCommitSchema.parse(await c.req.json())) });
  });
  router.get('/statements/:id', async c => {
    const { workspace, user } = c.get('auth');
    return c.json(await statements.detail(workspace.id, user.id, z.uuid().parse(c.req.param('id'))));
  });
  router.post('/statements/:id/review', async c => {
    const { workspace, user } = c.get('auth');
    return c.json(await statements.detail(workspace.id, user.id, z.uuid().parse(c.req.param('id')), statementReviewSchema.parse(await c.req.json())));
  });
  router.post('/corrections', async c => {
    const { user, workspace } = c.get('auth');
    return c.json(await corrections.command(workspace.id, user.id, await c.req.json().catch(() => null)));
  });
  router.post('/transfers/preview', async c => {
    const { user, workspace } = c.get('auth');
    return c.json(await transfers.preview(workspace.id, user.id, await c.req.json().catch(() => null)));
  });
  router.post('/transfers', async c => {
    const { user, workspace } = c.get('auth');
    return c.json(await transfers.command(workspace.id, user.id, await c.req.json().catch(() => null)));
  });
  router.get('/transfers/:id/advice.pdf', async c => {
    const { user, workspace } = c.get('auth');
    const bytes = await transfers.pdf(workspace.id, user.id, c.req.param('id'));
    return c.body(new Uint8Array(bytes), 200, { 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="remittance-advice.pdf"' });
  });
  router.post('/commissions/preview', async c => {
    const { user, workspace } = c.get('auth');
    return c.json(await commissions.preview(workspace.id, user.id, await c.req.json().catch(() => null)));
  });
  router.post('/commissions', async c => {
    const { user, workspace } = c.get('auth');
    return c.json(await commissions.command(workspace.id, user.id, await c.req.json().catch(() => null)));
  });
  router.post('/collections', async c => {
    const { user, workspace } = c.get('auth');
    return c.json(await collections.command(workspace.id, user.id, await c.req.json().catch(() => null)));
  });
  for (const kind of ['receipt', 'notice'] as const) {
    router.get('/collections/:id/' + kind + '.pdf', async c => {
      const { user, workspace } = c.get('auth');
      const bytes = await collections.pdf(workspace.id, user.id, c.req.param('id')!, kind);
      return c.body(new Uint8Array(bytes), 200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'attachment; filename="premium-' + kind + '.pdf"',
      });
    });
  }
  router.get('/policies', async c => {
    const { user, workspace } = c.get('auth');
    return c.json(await policies.list(workspace.id, user.id));
  });
  router.post('/policies', async c => {
    const { user, workspace } = c.get('auth');
    return c.json(await policies.command(workspace.id, user.id, await c.req.json().catch(() => null)));
  });
  router.post('/policies/preview.pdf', async c => {
    const { user, workspace } = c.get('auth');
    const bytes = await policies.pdf(workspace.id, user.id, { preview: await c.req.json().catch(() => null) });
    return c.body(new Uint8Array(bytes), 200, { 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="debit-preview.pdf"' });
  });
  router.get('/debit-notes/:number', async c => {
    const { user, workspace } = c.get('auth');
    const number = c.req.param('number');
    if (!/^[A-Z0-9-]{1,32}$/.test(number)) throw new BrokerageError(400, 'Invalid debit note.');
    const bytes = await policies.pdf(workspace.id, user.id, { number });
    return c.body(new Uint8Array(bytes), 200, { 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="' + number + '.pdf"' });
  });
  router.get('/setup', async c => {
    const { user, workspace } = c.get('auth');
    return c.json(await service.setup(workspace.id, user.id));
  });
  router.post('/books/preview', async c => {
    const { user, workspace } = c.get('auth');
    return c.json(await service.preview(workspace.id, user.id, await c.req.json().catch(() => null)));
  });
  router.post('/setup', async c => {
    const { user, workspace } = c.get('auth');
    return c.json(await service.command(workspace.id, user.id, await c.req.json().catch(() => null)));
  });
  router.get('/preview.pdf', async c => {
    const { user, workspace } = c.get('auth');
    const bytes = await service.renderPreview({ workspaceId: workspace.id, userId: user.id, revision: Number(c.req.query('revision')) });
    return c.body(new Uint8Array(bytes), 200, { 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="synthetic-preview.pdf"' });
  });
  return router;
}

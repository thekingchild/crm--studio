import { createHmac, timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import {
  containsCredentials,
  localDay,
  reportQuestionSchema,
  runQuestionSchema,
  overdueReviewSchema,
  type CustomReportQuery,
  type CollectionsOptions,
  type ReportPlan,
} from '@crm-studio/shared';
import { createRequireAuth, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import type { ReportService } from '../services/report-service.js';
import type { BillingStore } from '../services/billing-store.js';
import type { PaymentService } from '../services/payment-service.js';
import { assistantState, reserveReview } from '../services/assistant.js';
import { collectionWindows, ReportLimitError } from '../services/collections-report.js';
import { overdueEvaluation, prioritizeInvoices } from '../services/overdue-review.js';
import { planQuestion } from '../services/report-question.js';
import { digest } from '../services/sales-rules.js';

export function collectionsAssistantRoutes(
  auth: AuthService,
  reports: Pick<ReportService, 'previewCustomReport'>,
  billing: Pick<BillingStore, 'listInvoices'>,
  payments: Pick<PaymentService, 'listPayments'>,
  secret: string,
) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  const read = async (ws: string) => {
    const s = assistantState((await auth.getWorkspaceRaw(ws))?.settingsJson);
    return {
      revision: s.revision,
      reportQuestions: s.enabled && s.reportQuestions,
      overdueReview: s.enabled && s.overdueReview && overdueEvaluation.passed,
    } satisfies CollectionsOptions;
  };
  router.use(
    '*',
    createRequireAuth(auth),
    requirePermission('reports:read'),
    requirePermission('invoices:read'),
    requirePermission('payments:read'),
    async (c, next) => {
      c.header('Cache-Control', 'no-store');
      if (c.get('actorType') !== 'user') return c.json({ error: 'Staff session required.' }, 403);
      await next();
    },
  );
  router.onError((error, c) =>
    error instanceof ReportLimitError ? c.json({ error: error.message }, 422) : c.json({ error: 'Collections assistant unavailable.' }, 503),
  );
  router.get('/', async c => c.json(await read(c.get('auth').workspace.id)));
  router.post('/:action', async c => {
    const action = c.req.param('action');
    if (!['preview', 'run', 'priorities'].includes(action)) return c.json({ error: 'Unknown operation.' }, 404);
    const { user, workspace } = c.get('auth');
    const ws = workspace.id;
    const state = await read(ws);
    const denied = () => c.json({ error: 'Assistant disabled or access changed.' }, 403);
    if (action === 'priorities' ? !state.overdueReview : !state.reportQuestions) return denied();
    const current = async () => {
      const fresh = await auth.resolveStaffRequest(c.get('sessionToken'));
      return (
        fresh &&
        !fresh.networkDenied &&
        !fresh.session.signIn?.enrollmentRequired &&
        fresh.session.user.id === user.id &&
        fresh.session.workspace.id === ws &&
        (fresh.session.user.role.key === 'owner' || !fresh.policy.rules[fresh.roleId]) &&
        digest(fresh.session.user.role) === digest(user.role) &&
        (await read(ws)).revision === state.revision
      );
    };
    const raw = await c.req.json().catch(() => null);
    // Match the report service's UTC observation cutoff. Do not allow a preview
    // to silently expand at midnight or after an owner changes assistant settings.
    const today = new Date().toISOString().slice(0, 10);
    const sign = (query: CustomReportQuery, expires: string) =>
      createHmac('sha256', secret)
        .update(JSON.stringify(['collections', ws, user.id, state.revision, today, expires, query]))
        .digest('hex');
    if (action === 'run') {
      const input = runQuestionSchema.safeParse(raw);
      if (!input.success) return c.json({ error: 'Confirm a valid report preview.' }, 400);
      const { query, token } = input.data;
      const [expires, signature] = token.split('.');
      const expired = () => c.json({ error: 'Preview changed or expired. Check the question again.' }, 409);
      if (Number(expires) <= Date.now() || !timingSafeEqual(Buffer.from(signature!), Buffer.from(sign(query, expires!)))) return expired();
      const report = await reports.previewCustomReport(ws, query);
      if (!(await current())) return denied();
      if (new Date().toISOString().slice(0, 10) !== today) return expired();
      return c.json({ report });
    }
    let plan: ReportPlan | undefined;
    if (action === 'preview') {
      const input = reportQuestionSchema.safeParse(raw);
      if (!input.success || containsCredentials(input.data.question)) return c.json({ error: 'Enter a short question without credentials.' }, 400);
      const result = planQuestion(input.data.question, today);
      if ('error' in result) return c.json(result, 422);
      const { query } = result;
      const { current, previous, requestedDays, comparableDays } = collectionWindows(query.range, today);
      if (!current) return c.json({ error: 'Choose earlier issue dates. Collections needs 30 complete days of follow-up.' }, 422);
      const expires = String(Date.now() + 600000);
      plan = {
        query,
        current,
        previous: query.comparison === 'previous' ? previous : null,
        requestedDays,
        comparableDays,
        token: expires + '.' + sign(query, expires),
      };
    } else if (!overdueReviewSchema.safeParse(raw).success) return c.json({ error: 'Invalid review request.' }, 400);
    const reservation = await reserveReview(auth, ws, state.revision);
    if (reservation === 'limit') return c.json({ error: 'Workspace review limit reached.', code: 'ASSISTANT_LIMIT' }, 429);
    if (reservation !== 'reserved') return denied();
    if (plan) return (await current()) ? c.json(plan) : denied();
    const [invoices, receipts] = await Promise.all([billing.listInvoices(ws), payments.listPayments(ws)]);
    if (!(await current())) return denied();
    return c.json(prioritizeInvoices(invoices, receipts, localDay(new Date(), workspace.timezone), workspace.timezone));
  });
  return router;
}

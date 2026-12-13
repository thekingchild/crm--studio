import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { documentConfirmationSchema, documentMaxBytes, formatMoney, matchesDocument, type DocumentProposal, type DocumentReview } from '@crm-studio/shared';
import { createRequireAuth, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import type { CrmStore } from '../services/crm-store.js';
import { assistantState, reserveReview } from '../services/assistant.js';
import { ExpenseWorkflowError } from '../services/expense-approvals.js';
import { digest } from '../services/sales-rules.js';
import { readDocument, documentType, type DocumentReader } from '../services/document-reader.js';
import { extractFields } from '../services/document-extraction.js';

const lifetime = 10 * 60 * 1000;
type JobResult = { proposal: DocumentProposal; pages: number; token: string };
function expenseId(ws: string, hash: string) {
  // Stable per workspace and file, even when a retry changes the reviewed fields.
  const hex = digest(['document-expense', ws, hash]);
  return [hex.slice(0, 8), hex.slice(8, 12), '5' + hex.slice(13, 16), 'a' + hex.slice(17, 20), hex.slice(20, 32)].join('-');
}
export function documentAssistantRoutes(auth: AuthService, crm: CrmStore, secret: string, reader: DocumentReader = readDocument) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  const jobs = new Map<string, Promise<JobResult>>();
  const completed = new Map<string, { result: JobResult; timer: NodeJS.Timeout }>();
  // This scope keeps request bodies and Hono contexts out of the expiry timers.
  function cache(key: string, result: JobResult) {
    if (completed.size >= 32) {
      const oldest = completed.keys().next().value!;
      clearTimeout(completed.get(oldest)!.timer);
      completed.delete(oldest);
    }
    completed.set(key, { result, timer: setTimeout(() => completed.delete(key), lifetime).unref() });
  }
  const read = async (ws: string) => assistantState((await auth.getWorkspaceRaw(ws))?.settingsJson);
  const signature = (scope: string, hash: string, expires: string) =>
    createHmac('sha256', secret)
      .update(JSON.stringify(['document-review', scope, hash, expires]))
      .digest('hex');
  router.use('*', createRequireAuth(auth), requirePermission('expenses:read'), requirePermission('expenses:write'), async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (c.get('actorType') !== 'user') return c.json({ error: 'Staff session required.' }, 403);
    await next();
  });
  router.onError((error, c) =>
    error instanceof ExpenseWorkflowError ? c.json({ error: error.message }, error.status) : c.json({ error: 'Document review unavailable.' }, 503),
  );
  router.get('/', async c => {
    const state = await read(c.get('auth').workspace.id);
    return c.json({ enabled: state.enabled && state.documentExtraction });
  });
  router.post('/:action', async c => {
    const action = c.req.param('action');
    const {
      user,
      workspace: { id: ws },
    } = c.get('auth');
    const state = await read(ws);
    const denied = () => c.json({ error: 'Document review disabled or access changed.' }, 403);
    if (!state.enabled || !state.documentExtraction) return denied();
    const scope = digest([ws, user.id, state.revision]);
    async function current() {
      const fresh = await auth.resolveStaffRequest(c.get('sessionToken'));
      const latest = await read(ws);
      return (
        fresh &&
        !fresh.networkDenied &&
        !fresh.session.signIn?.enrollmentRequired &&
        fresh.session.workspace.id === ws &&
        fresh.session.user.id === user.id &&
        (fresh.session.user.role.key === 'owner' || !fresh.policy.rules[fresh.roleId]) &&
        digest(fresh.session.user.role) === digest(user.role) &&
        latest.enabled &&
        latest.documentExtraction &&
        latest.revision === state.revision
      );
    }
    if (action === 'extract') {
      const bytes = Buffer.from(await c.req.arrayBuffer());
      if (bytes.length > documentMaxBytes) return c.json({ error: 'Choose a document up to 5 MB.' }, 413);
      const kind = documentType(bytes);
      if (!kind) return c.json({ error: 'Choose a PDF, JPEG or PNG.' }, 415);
      const hash = createHash('sha256').update(bytes).digest('hex');
      const key = scope + hash;
      const id = expenseId(ws, hash);
      if (await crm.getExpense(ws, id)) return c.json({ error: 'This file already has an expense. Check the expense list.' }, 409);
      const previous = completed.get(key);
      let job = previous ? Promise.resolve(previous.result) : jobs.get(key);
      if (!job) {
        if (jobs.size >= 2) return c.json({ error: 'Document readers busy. Retry shortly.' }, 429);
        job = (async () => {
          const reservation = await reserveReview(auth, ws, state.revision);
          if (reservation === 'disabled') throw new ExpenseWorkflowError(403, 'Document extraction disabled.');
          if (reservation === 'limit') throw new ExpenseWorkflowError(409, 'Daily review limit reached.');
          const pages = await reader(bytes, kind, AbortSignal.timeout(25000));
          const proposal = extractFields(pages);
          const expires = String(Date.now() + lifetime);
          return { proposal, pages: pages.length, token: [hash, expires, signature(scope, hash, expires)].join('.') };
        })();
        jobs.set(key, job);
        void job.then(
          result => {
            jobs.delete(key);
            cache(key, result);
          },
          () => jobs.delete(key),
        );
      }
      let result: JobResult;
      try {
        result = await job;
      } catch (error) {
        if (error instanceof ExpenseWorkflowError) {
          if (error.status === 409) return c.json({ error: error.message, code: 'ASSISTANT_LIMIT' }, 429);
          return denied();
        }
        if (error instanceof Error && error.message === 'Decoder unavailable')
          return c.json({ error: 'Install the local document readers or enter details manually.' }, 503);
        return c.json({ error: 'Could not read this document. Use a clear image or a PDF of up to five pages, or enter details manually.' }, 422);
      }
      const { proposal: p, pages, token } = result;
      const duplicate = (await crm.listExpenses(ws)).some(
        e => e.id === id || matchesDocument(e, p.vendor.value ?? '', p.reference.value ?? '', p.date.value ?? '', p.currency.value ?? '', p.total.value),
      );
      if (!(await current())) return denied();
      return c.json({ ...p, duplicate, pages, token } satisfies DocumentReview);
    }
    if (action !== 'confirm') return c.json({ error: 'Unknown operation.' }, 404);
    const input = documentConfirmationSchema.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: 'Confirm a draft with valid details, net lines, tax and total.' }, 400);
    const { token, expense, lines } = input.data;
    const parts = /^([a-f0-9]{64})\.(\d{13})\.([a-f0-9]{64})$/.exec(token);
    if (!parts || Number(parts[2]) <= Date.now() || !timingSafeEqual(Buffer.from(parts[3]!), Buffer.from(signature(scope, parts[1]!, parts[2]!))))
      return c.json({ error: 'Review expired or settings changed. Read the document again.' }, 409);
    if (expense.customerId || expense.projectId || expense.taxRateId || expense.isBillable)
      return c.json({ error: 'Link customers or projects after saving the draft.' }, 400);
    const id = expenseId(ws, parts[1]!);
    const notes = [expense.notes, ...lines.map(l => l.description + ' · ' + formatMoney(l.amountMinor, expense.currency) + ' net')].filter(Boolean).join('\n');
    if (notes.length > 4000) return c.json({ error: 'Shorten the notes or line descriptions.' }, 400);
    const saved = await crm.purchaseTransaction(ws, async ({ store }) => {
      if (!(await current())) throw new ExpenseWorkflowError(403, 'Document review access changed.');
      if (expense.categoryId && !(await store.listExpenseCategories(ws)).some(item => item.id === expense.categoryId))
        throw new ExpenseWorkflowError(400, 'Choose an expense category from this workspace.');
      const existing = await store.listExpenses(ws);
      if (existing.some(e => e.id === id || matchesDocument(e, expense.vendor, expense.reference, expense.expenseDate, expense.currency, expense.amountMinor)))
        throw new ExpenseWorkflowError(409, 'Possible duplicate. Check existing expenses and vendor bills.');
      return store.createExpense(ws, user.id, { ...expense, documentDraftId: id, notes, status: 'draft' });
    });
    return c.json({ expense: saved }, 201);
  });
  return router;
}

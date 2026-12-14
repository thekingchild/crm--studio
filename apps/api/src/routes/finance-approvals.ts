import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import { FinanceConflict, type FinanceStore } from '@crm-studio/db';
import {
  expensePolicySchema,
  financeActions,
  financeDecisionSchema,
  type AuthUserSummary,
  type FinanceAction,
  type FinanceInbox,
  type FinanceRequest,
} from '@crm-studio/shared';
import { createRequireAuth, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import type { CrmStore } from '../services/crm-store.js';
import { can } from '../services/sales-rules.js';
import { candidates, reserveSteps } from '../services/expense-approvals.js';
import { financeError } from '../services/finance-approvals.js';

function eligible(members: AuthUserSummary[]) {
  return members
    .filter(m => m.status === 'active' && can(m, 'finance:approve'))
    .map(m => ({ id: m.id, name: m.name, roleId: m.role.id, roleName: m.role.name }));
}
function assigned(r: FinanceRequest, pool: FinanceInbox['reviewers']) {
  return candidates({ userId: r.approval.submitterId, approval: r.approval }, pool).assigned;
}
export function financeRoutes(auth: AuthService, store: FinanceStore, crm: CrmStore) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use('/finance-approvals/*', createRequireAuth(auth));
  router.onError((err, c) => {
    if (err instanceof FinanceConflict) return financeError(c, err);
    if (err instanceof z.ZodError) return c.json({ error: err.issues[0]?.message }, 400);
    throw err;
  });
  router.get('/finance-approvals', async c => {
    const { user, workspace } = c.get('auth');
    const ws = workspace.id;
    const manager = can(user, 'workspace:manage');
    const reviewer = can(user, 'finance:approve');
    const [members, requests, policies, customers] = await Promise.all([
      auth.listMembers(ws),
      store.list(ws),
      Promise.all(financeActions.map(async a => [a, await store.policy(ws, a)] as const)),
      can(user, 'customers:read') ? crm.listCustomers(ws) : [],
    ]);
    const pool = eligible(members);
    const names = new Map(customers.map(customer => [customer.id, customer.companyName]));
    const current = Object.fromEntries(policies) as FinanceInbox['policies'];
    const result: FinanceInbox = {
      reviewers: manager || reviewer ? pool.filter(r => user.role.key === 'owner' || !members.some(m => m.id === r.id && m.role.key === 'owner')) : [],
      policies: manager
        ? current
        : {
            discount: { version: current.discount.version, bands: [] },
            credit: { version: current.credit.version, bands: [] },
            refund: { version: current.refund.version, bands: [] },
          },
      requests: requests
        .filter(r => manager || reviewer || r.approval.submitterId === user.id)
        .map(r => {
          const own = r.approval.submitterId === user.id;
          const valid = r.approval.version === current[r.action].version;
          const reviewers = valid && r.status === 'pending' ? assigned(r, pool) : [];
          return {
            ...r,
            details: undefined,
            customerName: r.customerId ? names.get(r.customerId) : undefined,
            command: own && valid && r.status === 'approved' ? r.command : undefined,
            reviewerUnavailable: valid && r.status === 'pending' && !reviewers.length,
            canDecide: reviewer && reviewers.some(m => m.id === user.id),
          };
        }),
    };
    return c.json(result);
  });
  router.get('/finance-approvals/:id/details', async c => {
    const { user, workspace } = c.get('auth');
    const row = await store.get(workspace.id, z.string().uuid().parse(c.req.param('id')));
    if (!row || !(can(user, 'workspace:manage') || can(user, 'finance:approve') || row.request.approval.submitterId === user.id))
      return c.json({ error: 'Request not found' }, 404);
    const { details, approval, status } = row.request;
    return c.json({ details: details ?? null, token: approval.token, status });
  });
  router.put('/finance-approvals/policies/:action', requirePermission('workspace:manage'), async c => {
    const { user, workspace } = c.get('auth');
    const action: FinanceAction = z.enum(financeActions).parse(c.req.param('action'));
    const policy = expensePolicySchema.parse(await c.req.json());
    const pool = eligible(await auth.listMembers(workspace.id));
    if (policy.bands.some(b => !reserveSteps(b.steps, pool))) throw new FinanceConflict('Choose distinct active finance reviewers for every step.');
    return c.json({ policy: await store.savePolicy(workspace.id, user.id, action, policy) });
  });
  router.post('/finance-approvals/:id/decision', requirePermission('finance:approve'), async c => {
    const { user, workspace } = c.get('auth');
    const ws = workspace.id;
    const input = financeDecisionSchema.parse(await c.req.json());
    const row = await store.get(ws, z.string().uuid().parse(c.req.param('id')));
    if (!row) return c.json({ error: 'Request not found' }, 404);
    const r = row.request;
    const a = r.approval;
    if (r.status !== 'pending' || a.token !== input.token || a.version !== (await store.policy(ws, r.action)).version)
      throw new FinanceConflict('Review changed. Refresh the inbox.');
    if (!assigned(r, eligible(await auth.listMembers(ws))).some(m => m.id === user.id))
      return c.json({ error: 'Only an independent assigned reviewer may decide.' }, 403);
    if (input.decision === 'reject' && !input.reason) return c.json({ error: 'Enter a rejection reason.' }, 400);
    r.decisions.push({ actorId: user.id, at: new Date().toISOString(), decision: input.decision, reason: input.reason });
    a.token = randomUUID();
    if (input.decision === 'reject') r.status = 'rejected';
    else {
      a.approvedBy.push(user.id);
      if (a.approvedBy.length === a.band.steps.length) r.status = 'approved';
      else a.dueAt = new Date(Date.now() + a.band.reviewHours * 3600000).toISOString();
    }
    if (!(await store.replace(ws, row.revision, r))) throw new FinanceConflict('Another reviewer already decided. Refresh the inbox.');
    c.set('auditChange', {
      action: 'approval',
      resource: 'finance',
      resourceId: c.req.param('id'),
      before: { status: 'pending' },
      after: { status: r.status, decision: input.decision },
    });
    return c.json({ request: { ...r, command: undefined, details: undefined } });
  });
  return router;
}

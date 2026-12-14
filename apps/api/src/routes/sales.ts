import { allowsOwner, maskDeal, recordAccess, deniedFields } from '../services/record-access.js';
import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  bulkSchema,
  customerMergePermissions,
  createSalesActivitySchema,
  dealSchema,
  defaultRouting,
  editSalesActivitySchema,
  leadScore,
  mergeSchema,
  moveLeadSchema,
  pipelineEditSchema,
  routingSchema,
  targetSchema,
  transitionSchema,
  viewSchema,
  type AuthUserSummary,
  type Opportunity,
  type SalesOverview,
  type SalesEntry,
  type SalesActivityList,
} from '@crm-studio/shared';
import { createRequireAuth, requirePermission, requireAnyPermission, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import type { CrmStore } from '../services/crm-store.js';
import type { BillingStore } from '../services/billing-store.js';
import type { PaymentService } from '../services/payment-service.js';
import type { EngagementStore } from '../services/engagement-store.js';
import type { HelpdeskStore } from '../services/helpdesk-store.js';
import type { PmStore } from '../services/pm-store.js';
import type { NotificationStore } from '../services/notification-store.js';
import { activityChanges, type SalesStore } from '../services/sales-store.js';
import { SalesConflict, can, canViewDeal, chooseOwner, ensure, pipelineChange, staff, stageState, digest } from '../services/sales-rules.js';
import { customerTimeline, timelineQuery } from '../services/customer-timeline.js';
import { bulkUpdate, mergeCustomers } from '../services/sales-review.js';

export interface SalesDependencies {
  auth: AuthService;
  crm: CrmStore;
  billing: BillingStore;
  payments: PaymentService;
  engagement: EngagementStore;
  helpdesk: HelpdeskStore;
  pm: PmStore;
  notifications: NotificationStore;
  sales: SalesStore;
}
const uuid = z.string().uuid();
const read = (u: AuthUserSummary, lead: unknown) => can(u, lead ? 'leads:read' : 'customers:read');
const write = (u: AuthUserSummary, lead: unknown) => read(u, lead) && can(u, lead ? 'leads:write' : 'customers:write');
const manager = (u: AuthUserSummary) => can(u, 'workspace:manage');
const deals = (list: SalesEntry[]) => list.filter(r => r.kind === 'deal');
const key = (id: string) => 'deal:' + id;
const rulesPreview = z.object({ rule: routingSchema, activate: z.string().optional() });

export function createSalesRoutes(deps: SalesDependencies) {
  const { auth, crm, sales, pm } = deps;
  const router = new Hono<{ Variables: AuthContextVariables }>();
  router.use('*', createRequireAuth(auth), requireAnyPermission('leads:read', 'customers:read'));
  router.onError((e, c) => {
    if (e instanceof z.ZodError || e instanceof SyntaxError)
      return c.json({ error: e instanceof z.ZodError ? e.issues[0]?.message : 'Malformed request' }, 400);
    if (e instanceof SalesConflict) return c.json({ error: e.message }, 409);
    throw e;
  });
  async function people(ws: string, showOwner = true) {
    return staff((await auth.listMembers(ws)).filter(m => showOwner || m.role.key !== 'owner'));
  }
  async function validOwner(ws: string, ownerId: string | null, lead: unknown) {
    return !ownerId || (await people(ws)).some(u => u.id === ownerId && (lead ? u.leads : u.customers));
  }
  router.get('/activities', async c => {
    const {
      user,
      workspace: { id: ws },
    } = c.get('auth');
    const q = z
      .object({ leadId: uuid.optional(), customerId: uuid.optional(), queue: z.enum(['today', 'overdue', 'unassigned', 'upcoming', 'reminders']).optional() })
      .parse(c.req.query());
    if ([q.leadId, q.customerId, q.queue].filter(Boolean).length !== 1) return c.json({ error: 'Select one queue or record' }, 400);
    if ((q.leadId || q.customerId) && !read(user, q.leadId)) return c.json({ error: 'Access denied' }, 403);
    const now = new Date();
    const directory = q.queue === 'reminders' ? [] : await auth.listMembers(ws);
    const eligible = staff(directory);
    const owners = staff(directory.filter(m => user.role.key === 'owner' || m.role.key !== 'owner'));
    const rows = await sales.list(ws, {
      leadId: q.leadId,
      customerId: q.customerId,
      remindersFor: q.queue === 'reminders' ? user.id : undefined,
      openOnly: !!q.queue,
    });
    const activities = rows
      .filter(a => {
        if (!read(user, a.leadId)) return false;
        if (!q.queue) return true;
        if (q.queue === 'unassigned') return !eligible.some(o => o.id === a.ownerId && (a.leadId ? o.leads : o.customers));
        if (a.ownerId !== user.id) return false;
        if (q.queue === 'reminders') return true;
        if (q.queue === 'overdue') return new Date(a.dueAt) < now;
        const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: a.timezone });
        const today = fmt.format(now) === fmt.format(new Date(a.dueAt));
        return q.queue === 'today' ? today : !today && new Date(a.dueAt) > now;
      })
      .sort((a, b) => Number(a.status !== 'open') - Number(b.status !== 'open') || a.dueAt.localeCompare(b.dueAt));
    return c.json({ activities, owners } satisfies SalesActivityList);
  });
  router.post('/activities', async c => {
    const {
      user,
      workspace: { id: ws },
    } = c.get('auth');
    const { leadId, customerId, ...body } = createSalesActivitySchema.parse(await c.req.json());
    if (!write(user, leadId)) return c.json({ error: 'Access denied' }, 403);
    if (customerId) ensure(!(await crm.salesEntry(ws, 'merge:' + customerId)), 'Use the surviving customer');
    const found = customerId ? await crm.getCustomerById(ws, customerId) : (await crm.getPipelineBootstrap(ws)).leads.find(l => l.id === leadId);
    if (!found) return c.json({ error: 'Record unavailable' }, 404);
    ensure(await validOwner(ws, body.ownerId, leadId), 'Select an active owner with access');
    const id = await sales.create(ws, user.id, { leadId, customerId }, activityChanges(body, user.id));
    return c.json({ id }, 201);
  });
  router.patch('/activities/:id', async c => {
    const {
      user,
      workspace: { id: ws },
    } = c.get('auth');
    const id = uuid.parse(c.req.param('id'));
    const { version, ...body } = editSalesActivitySchema.parse(await c.req.json());
    const [a] = await sales.list(ws, { id });
    if (!a || !write(user, a.leadId)) return c.json({ error: 'Activity unavailable' }, 404);
    ensure(await validOwner(ws, body.ownerId, a.leadId), 'Select an active owner with access');
    ensure(await sales.update(ws, id, version, activityChanges(body, user.id)), 'Activity changed or closed. Refresh to continue.');
    return c.json({ id });
  });
  router.get('/timeline/:id', requirePermission('customers:read'), async c => {
    const session = c.get('auth');
    const id = uuid.parse(c.req.param('id'));
    if (!(await crm.getCustomerById(session.workspace.id, id))) return c.json({ error: 'Customer unavailable' }, 404);
    return c.json(await customerTimeline(deps, session, id, timelineQuery.parse(c.req.query())));
  });
  router.get('/overview', async c => {
    const {
      user,
      workspace: { id: ws },
    } = c.get('auth');
    const all = await crm.allSalesEntries(ws);
    const lead = can(user, 'leads:read');
    const rules = all.find(r => r.kind === 'rules');
    const boot = manager(user) || (can(user, 'projects:read') && deals(all).some(d => d.deal.projectId)) ? await pm.getBootstrap(ws, user.id) : null;
    const visibleProjects = new Set(boot?.projects.filter(p => !p.isPrivate || p.memberIds.includes(user.id)).map(p => p.id));
    const access = recordAccess(ws);
    const result: SalesOverview = {
      ...(access ? { access: access.rule } : {}),
      people: await people(ws, user.role.key === 'owner'),
      teams: manager(user) && boot ? boot.teams.map(({ id, name }) => ({ id, name })) : [],
      deals: deals(all)
        .map(r => r.deal)
        .filter(d => canViewDeal(user, d))
        .map(d => ({
          ...maskDeal(d),
          projectId: !access && d.projectId && can(user, 'projects:read') && visibleProjects.has(d.projectId) ? d.projectId : null,
          proposalId: !access && can(user, 'proposals:read') ? d.proposalId : null,
        })),
      targets: lead
        ? all
            .filter(r => r.kind === 'target')
            .map(r => r.target)
            .filter(t => manager(user) || t.ownerId === user.id)
        : [],
      views: all
        .filter(r => r.kind === 'view')
        .map(r => r.view)
        .filter(v => can(user, v.entity === 'leads' ? 'leads:read' : 'customers:read') && (v.scope === 'team' || v.userId === user.id)),
      labels: all.filter(r => r.kind === 'labels').filter(r => read(user, r.entity === 'leads')),
      aliases: !access && customerMergePermissions.every(p => can(user, p)) ? all.filter(r => r.kind === 'merge') : [],
      routing: lead && rules ? { ...rules.rule, routes: manager(user) ? rules.rule.routes : [] } : defaultRouting,
      assignments: lead ? all.filter(r => r.kind === 'assignment') : [],
    };
    return c.json(result);
  });
  const leadWrite = [requirePermission('leads:read'), requirePermission('leads:write')] as const;
  router.post('/pipelines', ...leadWrite, async c => {
    const ws = c.get('auth').workspace.id;
    const { name } = z.object({ name: z.string().trim().min(1).max(100) }).parse(await c.req.json());
    const id = await crm.salesTransaction(ws, tx => tx.createPipeline(ws, name));
    return c.json({ id }, 201);
  });
  router.put('/pipelines', ...leadWrite, async c => {
    const {
      user,
      workspace: { id: ws },
    } = c.get('auth');
    const input = pipelineEditSchema.parse(await c.req.json());
    await crm.salesTransaction(ws, async tx => {
      const boot = await tx.getPipelineBootstrap(ws);
      const records = deals(await tx.allSalesEntries(ws));
      const change = pipelineChange(boot, input, records);
      for (const { deal } of records) {
        const stageId = change.replacements[deal.stageId];
        if (!stageId) continue;
        ensure(canViewDeal(user, deal), 'A manager must move deals owned by other staff');
        await tx.saveSalesEntry(ws, key(deal.id), {
          kind: 'deal',
          deal: {
            ...deal,
            stageId,
            version: deal.version + 1,
            history: [...deal.history, { stageId, name: change.stages.find(s => s.id === stageId)?.name, by: user.id, at: new Date().toISOString() }],
          },
        });
      }
      await tx.applyPipeline(ws, change);
    });
    return c.json({ id: input.id });
  });
  router.post('/move', ...leadWrite, async c => {
    const ws = c.get('auth').workspace.id;
    const input = moveLeadSchema.parse(await c.req.json());
    await crm.salesTransaction(ws, async tx => {
      const b = await tx.getPipelineBootstrap(ws);
      const stage = b.stages.find(s => s.pipelineId === input.pipelineId && s.id === input.stageId);
      const lead = b.leads.find(l => l.id === input.id);
      ensure(
        stage && lead && b.pipelines.some(p => p.id === input.pipelineId && !p.archived) && !lead.convertedCustomerId,
        'Invalid move destination or converted lead',
      );
      ensure(await tx.moveLead(ws, input.id, input.fromStageId, stage), 'Lead changed. Refresh before moving.');
    });
    return c.json({ id: input.id });
  });
  router.post('/deals', ...leadWrite, async c => {
    const {
      user,
      workspace: { id: ws },
    } = c.get('auth');
    const raw = await c.req.json();
    const access = recordAccess(ws);
    if (access?.rule.fields.lossReason && raw && Object.hasOwn(raw, 'lossReason')) return c.json({ error: 'Loss reason is restricted' }, 403);
    const data = dealSchema.parse(raw);
    if (access && (access.rule.fields.valueMinor || !allowsOwner(access.dealOwners, data.ownerId) || data.leadId || data.projectId || data.proposalId))
      return c.json({ error: 'Opportunity field or owner unavailable' }, 403);
    if ((!manager(user) && data.ownerId !== user.id) || (data.customerId && !can(user, 'customers:read'))) return c.json({ error: 'Access denied' }, 403);
    const deal = await crm.salesTransaction(ws, async tx => {
      const b = await tx.getPipelineBootstrap(ws);
      const stage = b.stages.find(s => s.id === data.stageId);
      ensure(stage && stageState(stage) === 'open' && b.pipelines.some(p => p.id === stage.pipelineId && !p.archived), 'Select an open stage');
      const lead = b.leads.find(l => l.id === data.leadId);
      const customerId = data.customerId ?? lead?.convertedCustomerId;
      if (customerId) ensure(!(await tx.salesEntry(ws, 'merge:' + customerId)), 'Use the surviving customer');
      ensure(data.leadId ? lead : customerId && (await tx.getCustomerById(ws, customerId)), 'Invalid customer or lead');
      ensure(
        (await auth.listMembers(ws)).some(
          u => u.status === 'active' && u.id === data.ownerId && write(u, true) && (!data.customerId || can(u, 'customers:read')),
        ),
        'Select an active owner with access to this deal',
      );
      if (data.projectId)
        ensure(
          customerId &&
            can(user, 'projects:read') &&
            (await pm.getBootstrap(ws, user.id)).projects.some(
              p => p.customerId === customerId && p.id === data.projectId && (!p.isPrivate || p.memberIds.includes(user.id)),
            ),
          'Select a visible project for this customer',
        );
      if (data.proposalId)
        ensure(
          customerId && can(user, 'proposals:read') && (await deps.engagement.listProposals(ws, { customerId })).some(p => p.id === data.proposalId),
          'Select a proposal for this customer',
        );
      const createdAt = new Date().toISOString();
      const deal: Opportunity = {
        ...data,
        id: randomUUID(),
        sourceId: lead?.sourceId ?? null,
        pipelineId: stage.pipelineId,
        status: 'new',
        version: 1,
        createdAt,
        closedAt: null,
        lossReason: '',
        history: [{ stageId: stage.id, name: stage.name, at: createdAt, by: user.id }],
      };
      await tx.saveSalesEntry(ws, key(deal.id), { kind: 'deal', deal });
      return deal;
    });
    return c.json({ deal: maskDeal(deal) }, 201);
  });
  router.patch('/deals/:id', ...leadWrite, async c => {
    const {
      user,
      workspace: { id: ws },
    } = c.get('auth');
    const raw = await c.req.json();
    if (deniedFields(raw)) return c.json({ error: 'Opportunity field is restricted' }, 403);
    const input = transitionSchema.parse(raw);
    const id = uuid.parse(c.req.param('id'));
    await crm.salesTransaction(ws, async tx => {
      const r = await tx.salesEntry(ws, key(id));
      ensure(r?.kind === 'deal' && canViewDeal(user, r.deal) && r.deal.version === input.version, 'Deal unavailable or changed');
      const deal = r.deal;
      ensure(!recordAccess(ws)?.rule.fields.lossReason || (input.action !== 'lose' && !deal.lossReason), 'Loss reason is restricted');
      const boot = await tx.getPipelineBootstrap(ws);
      const stage = boot.stages.find(s => s.id === input.stageId && s.pipelineId === deal.pipelineId);
      const status = input.action === 'win' ? 'won' : input.action === 'lose' ? 'lost' : 'qualified';
      ensure(
        stage && stageState(stage) === (status === 'qualified' ? 'open' : status) && boot.pipelines.some(p => p.id === deal.pipelineId && !p.archived),
        'Invalid stage for action',
      );
      ensure(
        Boolean(deal.closedAt) === (input.action === 'reopen') &&
          (input.action !== 'qualify' || deal.status === 'new') &&
          (input.action !== 'advance' || deal.status === 'qualified'),
        'Invalid transition',
      );
      ensure(status !== 'lost' || input.lossReason, 'Provide a loss reason');
      const at = new Date().toISOString();
      const updated: Opportunity = {
        ...deal,
        status,
        stageId: stage.id,
        version: deal.version + 1,
        closedAt: status === 'qualified' ? null : at,
        lossReason: status === 'lost' ? input.lossReason : '',
        history: stage.id === deal.stageId ? deal.history : [...deal.history, { stageId: stage.id, name: stage.name, at, by: user.id }],
      };
      await tx.saveSalesEntry(ws, key(id), { kind: 'deal', deal: updated });
    });
    return c.json({ id });
  });
  router.put('/targets', ...leadWrite, requirePermission('workspace:manage'), async c => {
    const ws = c.get('auth').workspace.id;
    const t = targetSchema.parse(await c.req.json());
    ensure(t.start.endsWith('-01') && (t.period === 'month' || ['01', '04', '07', '10'].includes(t.start.slice(5, 7))), 'Select the first day of the period');
    ensure(await validOwner(ws, t.ownerId, true), 'Invalid owner');
    await crm.saveSalesEntry(ws, ['target', t.ownerId, t.currency, t.period, t.start].join(':'), { kind: 'target', target: t });
    return c.json({ ok: true });
  });
  router.post('/routing', ...leadWrite, requirePermission('workspace:manage'), async c => {
    const {
      user,
      workspace: { id: ws },
    } = c.get('auth');
    const { rule, activate } = rulesPreview.parse(await c.req.json());
    const result = await crm.salesTransaction(ws, async tx => {
      const b = await tx.getPipelineBootstrap(ws);
      const current = await tx.salesEntry(ws, 'routing');
      const members = await auth.listMembers(ws);
      const teams = (await pm.getBootstrap(ws, user.id)).teams;
      ensure(new Set(rule.routes.map(r => r.sourceId)).size === rule.routes.length, 'Use one route per source');
      for (const r of rule.routes)
        ensure(
          (!r.sourceId || b.sources.some(s => s.id === r.sourceId)) &&
            (!r.teamId || teams.some(t => t.id === r.teamId)) &&
            r.members.every(id => members.some(m => m.id === id)),
          'Unknown source, team or member',
        );
      const cursors = {};
      const sample = b.leads.length
        ? b.leads.slice(0, 50)
        : b.sources.map(s => ({ name: s.name, sourceId: s.id, valueMinor: 0, email: '', phone: '', company: '' }));
      const rows = sample.map(l => ({ name: l.name, ...leadScore(l, rule), ...chooseOwner(rule, cursors, l.sourceId, teams, members) }));
      const revision = current?.kind === 'rules' ? current.revision + 1 : 1;
      const token = digest({ rule, revision, rows });
      if (activate) {
        ensure(token === activate, 'Preview changes again before activating');
        await tx.saveSalesEntry(ws, 'routing', { kind: 'rules', rule, cursors: {}, revision });
      }
      return { rows, token };
    });
    return c.json(result);
  });
  router.post('/views', async c => {
    const {
      user,
      workspace: { id: ws },
    } = c.get('auth');
    const data = viewSchema.parse(await c.req.json());
    if (!read(user, data.entity === 'leads') || (data.scope === 'team' && !manager(user))) return c.json({ error: 'Access denied' }, 403);
    const view = { ...data, id: randomUUID(), userId: user.id };
    await crm.saveSalesEntry(ws, 'view:' + view.id, { kind: 'view', view });
    return c.json({ view }, 201);
  });
  router.post('/bulk', async c => {
    const {
      user,
      workspace: { id: ws },
    } = c.get('auth');
    const input = bulkSchema.parse(await c.req.json());
    if (!write(user, input.entity === 'leads')) return c.json({ error: 'Access denied' }, 403);
    if (input.action.kind === 'assign') ensure(await validOwner(ws, input.action.ownerId, input.entity === 'leads'), 'Invalid owner');
    return c.json({ results: await crm.salesTransaction(ws, tx => bulkUpdate(tx, ws, user.id, input)) });
  });
  router.post('/merge', requirePermission('workspace:manage'), requirePermission('customers:read'), requirePermission('customers:write'), async c => {
    const session = c.get('auth');
    if (!customerMergePermissions.every(p => can(session.user, p))) return c.json({ error: 'Insufficient permissions for relationship review' }, 403);
    const input = mergeSchema.parse(await c.req.json());
    return c.json(await crm.salesTransaction(session.workspace.id, tx => mergeCustomers({ ...deps, crm: tx }, session, input)));
  });
  return router;
}

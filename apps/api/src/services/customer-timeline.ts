import { timelineKinds, type AuthSessionPayload, type CustomerTimelineEvent, type CustomerTimelinePage, type Permission } from '@crm-studio/shared';
import { z } from 'zod';
import { can, digest } from './sales-rules.js';
import type { SalesDependencies } from '../routes/sales.js';

export const timelineQuery = z.object({
  page: z.coerce.number().int().positive().default(1),
  size: z.coerce.number().int().min(1).max(100).default(20),
  kind: z.enum(timelineKinds).optional(),
  actor: z.union([z.string().uuid(), z.literal('unknown')]).optional(),
  from: z.string().date().optional(),
  to: z.string().date().optional(),
});

const docPermissions: Record<string, Permission> = {
  invoice: 'invoices:read',
  payment: 'payments:read',
  payment_receipt: 'payments:read',
  ticket: 'tickets:read',
  proposal: 'proposals:read',
  contract: 'contracts:read',
  estimate: 'estimates:read',
  credit_note: 'credit_notes:read',
  expense: 'expenses:read',
};

export async function customerActivities(deps: SalesDependencies, session: AuthSessionPayload, customerId: string) {
  const rows = await deps.sales.list(session.workspace.id, { customerId });
  return rows.filter(a => !a.leadId || can(session.user, 'leads:read'));
}

export async function customerTimeline(
  deps: SalesDependencies,
  session: AuthSessionPayload,
  customerId: string,
  q: z.infer<typeof timelineQuery>,
): Promise<CustomerTimelinePage> {
  const {
    user,
    workspace: { id: ws },
  } = session;
  const allowed = (p: Permission) => can(user, p);
  const wants = (kind: CustomerTimelineEvent['kind']) => !q.kind || q.kind === kind;
  const filter = { customerId };
  const [activities, invoices, payments, proposals, contracts, tickets, logs, projects, members] = await Promise.all([
    wants('activity') ? customerActivities(deps, session, customerId) : [],
    wants('invoice') && allowed('invoices:read') ? deps.billing.listInvoices(ws, filter) : [],
    wants('payment') && allowed('payments:read') ? deps.payments.listPayments(ws, filter) : [],
    wants('proposal') && allowed('proposals:read') ? deps.engagement.listProposals(ws, filter) : [],
    wants('contract') && allowed('contracts:read') ? deps.engagement.listContracts(ws, filter) : [],
    wants('ticket') && allowed('tickets:read') ? deps.helpdesk.listTickets(ws, filter) : [],
    wants('communication') && allowed('workspace:manage') ? deps.notifications.listDeliveryLogs(ws, { customerId, limit: null }) : [],
    wants('milestone') && allowed('projects:read') ? deps.pm.getBootstrap(ws, user.id).then(b => b.projects) : [],
    deps.auth.listMembers(ws),
  ]);
  const events = new Map<string, CustomerTimelineEvent>();
  function add(
    kind: CustomerTimelineEvent['kind'],
    key: string,
    time: string | null,
    title: string,
    detail: string,
    href: string | null,
    actorId: string | null = null,
  ) {
    if (!time || !Number.isFinite(Date.parse(time))) return;
    const at = new Date(time).toISOString();
    if ((q.from && at.slice(0, 10) < q.from) || (q.to && at.slice(0, 10) > q.to)) return;
    const id = kind + ':' + key;
    events.set(id, { id, kind, at, title, detail, href, actorId });
  }
  for (const a of activities) {
    const link = a.leadId ? '/leads?id=' + a.leadId : '/customers/' + customerId + '?tab=activities';
    add('activity', a.id, a.createdAt, a.title, a.kind + ' · ' + a.status, link, a.createdBy);
    if (a.completedAt) add('activity', a.id + ':completed', a.completedAt, 'Completed · ' + a.title, a.outcome, link, a.closedBy);
  }
  for (const r of invoices) add('invoice', r.id, r.createdAt, r.invoiceNumber, r.status, '/invoices/' + r.id);
  for (const r of payments) add('payment', r.id, r.verifiedAt ?? r.createdAt, r.receiptNumber ?? 'Payment', r.status, '/payments?id=' + r.id, r.verifiedById);
  for (const r of tickets) add('ticket', r.id, r.createdAt, r.ticketNumber + ' · ' + r.subject, r.status, '/helpdesk/' + r.id);
  for (const r of contracts) add('contract', r.id, r.createdAt, r.contractNumber + ' · ' + r.title, r.status, '/contracts?id=' + r.id);
  for (const r of proposals) add('proposal', r.id, r.createdAt, r.proposalNumber + ' · ' + r.title, r.status, '/proposals?id=' + r.id);
  for (const p of projects) {
    if (p.customerId !== customerId || (p.isPrivate && !p.memberIds.includes(user.id))) continue;
    for (const m of p.milestones)
      add('milestone', m.id, m.completedAt ?? m.dueDate, m.name, p.name + ' · ' + (m.completedAt ? 'Completed' : 'Due'), '/projects/' + p.id + '/timeline');
  }
  const seen = new Set<string>();
  for (const log of logs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))) {
    const domain = log.eventType.split('.')[0]!;
    if (domain === 'auth' || domain === 'portal' || [domain, log.documentType].some(d => d && docPermissions[d] && !allowed(docPermissions[d]))) continue;
    const key = log.providerMessageId ? [log.channel, log.provider, log.providerMessageId].join(':') : log.id;
    if (seen.has(key)) continue;
    seen.add(key);
    add('communication', digest(key), log.sentAt ?? log.createdAt, log.channel + ' · ' + log.eventType, log.status, '/customers/' + customerId + '?tab=comms');
  }
  const all = [...events.values()];
  const actors = members
    .filter(m => (user.role.key === 'owner' || m.role.key !== 'owner') && all.some(e => e.actorId === m.id))
    .map(({ id, name }) => ({ id, name }));
  const filtered = all.filter(e => !q.actor || q.actor === (e.actorId ?? 'unknown')).sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
  return {
    events: filtered.slice((q.page - 1) * q.size, q.page * q.size),
    total: filtered.length,
    page: q.page,
    pages: Math.ceil(filtered.length / q.size),
    actors,
  };
}

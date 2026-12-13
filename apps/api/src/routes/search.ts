import { recordAccess } from '../services/record-access.js';
import { Hono } from 'hono';
import { formatMoney, hasAnyPermission, hasPermission } from '@crm-studio/shared';
import { customerSearchTokens, type CustomerEmailInfo } from '../lib/customer-search.js';
import { createRequireAuth, type AuthContextVariables } from '../middleware/auth.js';
import type { AuthService } from '../services/auth-service.js';
import type { BillingStore } from '../services/billing-store.js';
import type { CrmStore } from '../services/crm-store.js';
import type { EngagementStore } from '../services/engagement-store.js';
import type { HelpdeskStore } from '../services/helpdesk-store.js';
import type { PmStore } from '../services/pm-store.js';

export interface GlobalSearchResultItem {
  id: string;
  entityType: 'project' | 'task' | 'customer' | 'lead' | 'invoice' | 'estimate' | 'proposal' | 'contract' | 'ticket';
  title: string;
  subtitle: string;
  badge?: string;
  route: string;
  params: Record<string, string>;
}

function matchesQuery(q: string, ...values: Array<string | number | null | undefined>): boolean {
  if (!q) return true;
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hay = values
    .filter(v => v !== null && v !== undefined)
    .map(v => String(v).toLowerCase())
    .join(' ');
  return terms.every(t => hay.includes(t));
}

export function createSearchRoutes(deps: {
  authService: AuthService;
  pmStore: PmStore;
  crmStore: CrmStore;
  billingStore: BillingStore;
  engagementStore: EngagementStore;
  helpdeskStore: HelpdeskStore;
}) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  const requireAuth = createRequireAuth(deps.authService);
  router.use('/search', requireAuth);

  router.get('/search', async c => {
    const { user, workspace } = c.get('auth');
    const q = (c.req.query('q') ?? '').trim();
    const limit = Math.min(15, Math.max(1, Number.parseInt(c.req.query('limit') || '6', 10) || 6));
    const perms = recordAccess() ? user.role.permissions.filter(p => p === 'customers:read') : user.role.permissions;

    const canReadProjects = hasPermission(perms, 'projects:read');
    const canReadTasks = hasPermission(perms, 'tasks:read');
    const canReadCustomers = hasPermission(perms, 'customers:read');
    const canResolveCustomerEmails =
      canReadCustomers || hasAnyPermission(perms, ['invoices:read', 'estimates:read', 'proposals:read', 'contracts:read', 'tickets:read', 'projects:read']);

    const [boot, allCustomers, pipeline, invoices, estimates, proposals, contracts, tickets] = await Promise.all([
      canReadProjects || canReadTasks ? deps.pmStore.getBootstrap(workspace.id, user.id).catch(() => null) : Promise.resolve(null),
      canResolveCustomerEmails ? deps.crmStore.listCustomers(workspace.id).catch(() => []) : Promise.resolve([]),
      hasPermission(perms, 'leads:read') ? deps.crmStore.getPipelineBootstrap(workspace.id).catch(() => null) : Promise.resolve(null),
      hasPermission(perms, 'invoices:read') ? deps.billingStore.listInvoices(workspace.id).catch(() => []) : Promise.resolve([]),
      hasPermission(perms, 'estimates:read') ? deps.billingStore.listEstimates(workspace.id).catch(() => []) : Promise.resolve([]),
      hasPermission(perms, 'proposals:read') ? deps.engagementStore.listProposals(workspace.id).catch(() => []) : Promise.resolve([]),
      hasPermission(perms, 'contracts:read') ? deps.engagementStore.listContracts(workspace.id).catch(() => []) : Promise.resolve([]),
      hasPermission(perms, 'tickets:read') ? deps.helpdeskStore.listTickets(workspace.id).catch(() => []) : Promise.resolve([]),
    ]);

    const customerEmailMap = new Map<string, CustomerEmailInfo>();
    for (const cust of allCustomers) {
      customerEmailMap.set(cust.id, {
        email: cust.email || '',
        contactEmails: cust.contactEmails ?? [],
        contactNames: cust.contactNames ?? [],
      });
    }

    const qLower = q.toLowerCase();
    const groups: Record<string, GlobalSearchResultItem[]> = {
      customers: (canReadCustomers ? allCustomers : [])
        .filter(cust =>
          matchesQuery(
            q,
            cust.companyName,
            cust.code,
            cust.email,
            ...(cust.contactEmails ?? []),
            ...(cust.contactNames ?? []),
            cust.phone,
            cust.website,
            cust.taxId,
          ),
        )
        .slice(0, limit)
        .map(cust => {
          const matchedContactEmail = qLower
            ? (cust.contactEmails ?? []).find(e => e.toLowerCase().includes(qLower) && e.toLowerCase() !== (cust.email || '').toLowerCase())
            : undefined;
          return {
            id: cust.id,
            entityType: 'customer',
            title: cust.companyName,
            subtitle:
              [cust.email, matchedContactEmail ? `Contact: ${matchedContactEmail}` : undefined, cust.phone, cust.website].filter(Boolean).join(' · ') ||
              'Customer',
            badge: cust.code,
            route: 'customer',
            params: { id: cust.id },
          };
        }),
      leads: (pipeline?.leads ?? [])
        .filter(lead => matchesQuery(q, lead.name, lead.company, lead.email, lead.phone, lead.status))
        .slice(0, limit)
        .map(lead => ({
          id: lead.id,
          entityType: 'lead',
          title: lead.name,
          subtitle: [lead.company, lead.email, formatMoney(lead.valueMinor, lead.currency)].filter(Boolean).join(' · '),
          badge: lead.status,
          route: 'leads',
          params: { id: lead.id },
        })),
      invoices: invoices
        .filter(inv => matchesQuery(q, inv.invoiceNumber, inv.customerName, inv.status, inv.notes, ...customerSearchTokens(customerEmailMap, inv.customerId)))
        .slice(0, limit)
        .map(inv => ({
          id: inv.id,
          entityType: 'invoice',
          title: `${inv.invoiceNumber} — ${inv.customerName}`,
          subtitle: `${formatMoney(inv.totalMinor, inv.currency)} · Due ${inv.dueDate}`,
          badge: inv.status,
          route: 'invoices',
          params: { id: inv.id },
        })),
      estimates: estimates
        .filter(est => matchesQuery(q, est.estimateNumber, est.customerName, est.status, ...customerSearchTokens(customerEmailMap, est.customerId)))
        .slice(0, limit)
        .map(est => ({
          id: est.id,
          entityType: 'estimate',
          title: `${est.estimateNumber} — ${est.customerName}`,
          subtitle: `${formatMoney(est.totalMinor, est.currency)} · Expires ${est.expiryDate}`,
          badge: est.status,
          route: 'estimates',
          params: { id: est.id },
        })),
      proposals: proposals
        .filter(p => matchesQuery(q, p.proposalNumber, p.title, p.customerName, p.status, ...customerSearchTokens(customerEmailMap, p.customerId)))
        .slice(0, limit)
        .map(p => ({
          id: p.id,
          entityType: 'proposal',
          title: `${p.proposalNumber} — ${p.title}`,
          subtitle: `${p.customerName} · ${formatMoney(p.totalMinor, p.currency)}`,
          badge: p.status,
          route: 'proposals',
          params: { id: p.id },
        })),
      contracts: contracts
        .filter(ctr =>
          matchesQuery(
            q,
            ctr.contractNumber,
            ctr.title,
            ctr.customerName,
            ctr.contractType,
            ctr.status,
            ...customerSearchTokens(customerEmailMap, ctr.customerId),
          ),
        )
        .slice(0, limit)
        .map(ctr => ({
          id: ctr.id,
          entityType: 'contract',
          title: `${ctr.contractNumber} — ${ctr.title}`,
          subtitle: `${ctr.customerName} · ${ctr.contractType}`,
          badge: ctr.status,
          route: 'contracts',
          params: { id: ctr.id },
        })),
      tickets: tickets
        .filter(t =>
          matchesQuery(
            q,
            t.ticketNumber,
            t.subject,
            t.customerName,
            t.contactEmail,
            t.emailFrom,
            t.department,
            t.status,
            ...customerSearchTokens(customerEmailMap, t.customerId),
          ),
        )
        .slice(0, limit)
        .map(t => ({
          id: t.id,
          entityType: 'ticket',
          title: `${t.ticketNumber} — ${t.subject}`,
          subtitle: `${t.customerName} · ${t.department}`,
          badge: t.status,
          route: 'helpdesk',
          params: { id: t.id },
        })),
      projects: (canReadProjects ? (boot?.projects ?? []) : [])
        .filter(p => !p.isArchived && matchesQuery(q, p.name, p.key, p.description, ...customerSearchTokens(customerEmailMap, p.customerId)))
        .slice(0, limit)
        .map(p => ({
          id: p.id,
          entityType: 'project',
          title: p.name,
          subtitle: p.description || p.status,
          badge: p.key,
          route: 'project',
          params: { id: p.id, tab: 'board' },
        })),
      tasks: (canReadTasks ? (boot?.tasks ?? []) : [])
        .filter(t => !t.isArchived && matchesQuery(q, t.key, t.title, t.description, ...(t.labels ?? [])))
        .slice(0, limit)
        .map(t => ({
          id: t.id,
          entityType: 'task',
          title: t.title,
          subtitle: `${t.status} · ${t.priority}`,
          badge: t.key,
          route: 'tasks',
          params: { task: t.id },
        })),
    };

    const total = Object.values(groups).reduce((sum, list) => sum + list.length, 0);
    return c.json({ query: q, total, groups });
  });

  return router;
}

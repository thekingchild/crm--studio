import { recordAccess, deniedFields } from '../services/record-access.js';
import type { PortalService } from '../services/portal-service.js';
import { fxMinor, assignedPortalPermissions, normalizePortalPermissions } from '@crm-studio/shared';
import { Procurement } from '../services/procurement.js';
import { orderDecisionSchema, purchaseOrderSchema, receiptSchema, supplierInvoiceSchema, supplierSchema } from '@crm-studio/shared';
import { expenseInbox, candidates, reviewers } from '../services/expense-approvals.js';
import { can, SalesConflict, digest, ensure } from '../services/sales-rules.js';
import { randomUUID } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { customerMatchesEmail } from '../lib/customer-search.js';
import { applyListQuery, parseListQuery } from '../lib/pagination.js';
import {
  convertLeadSchema,
  createContactSchema,
  createCustomerGroupSchema,
  createCustomerSchema,
  createCustomFieldSchema,
  createExpenseCategorySchema,
  createExpenseSchema,
  expenseStatusPermission,
  expensePolicySchema,
  delegateExpenseSchema,
  expenseVendorPaymentSchema,
  hasPermission,
  createLeadSchema,
  createLeadStageSchema,
  createTimeEntrySchema,
  createVaultItemSchema,
  createWebToLeadFormSchema,
  publicWebLeadSubmitSchema,
  startTimerSchema,
  updateContactSchema,
  updateCustomerSchema,
  updateCustomFieldSchema,
  updateExpenseSchema,
  updateExpenseStatusSchema,
  updateLeadSchema,
  type CustomFieldEntity,
  type ExpenseStatus,
} from '@crm-studio/shared';
import { createRequireAuth, requirePermission, type AuthContextVariables } from '../middleware/auth.js';
import { extractTrustedClientIp } from '../middleware/security.js';
import type { AuthService } from '../services/auth-service.js';
import type { BillingStore } from '../services/billing-store.js';
import { PortalIdentityPermissionError } from '../services/crm-store.js';
import { ExpenseWorkflowError, type CrmStore } from '../services/crm-store.js';
import { SecurityAccessError, type SecurityAccessService } from '../services/security-access-service.js';
import type { StorageService } from '../services/storage-service.js';
import type { WebhookDispatcher } from '../services/webhook-dispatcher.js';

function handleCrmError(c: Context, err: unknown) {
  if (err instanceof SalesConflict) return c.json({ error: err.message }, 409);
  if (err instanceof ExpenseWorkflowError) return c.json({ error: err.message }, err.status);
  if (err instanceof Error && (err.cause as { constraint_name?: string } | undefined)?.constraint_name === 'expense_booked_exchange_rate_required') {
    return c.json({ error: 'Configure an exchange rate for this expense currency before approval or payment.' }, 409);
  }
  if (err instanceof SecurityAccessError) {
    return c.json({ error: err.message, code: err.code }, err.status);
  }
  if (err instanceof z.ZodError) {
    return c.json({ error: err.issues[0]?.message ?? 'Validation failed', code: 'VALIDATION_ERROR' }, 400);
  }
  console.error('[crm-studio/api] Unhandled CRM error:', err);
  return c.json({ error: 'Internal server error', code: 'INTERNAL_ERROR' }, 500);
}

export function createPublicCrmRoutes(crmStore: CrmStore, securityService?: SecurityAccessService, webhookDispatcher?: WebhookDispatcher) {
  const router = new Hono();

  router.get('/forms/:token', async c => {
    const form = await crmStore.getPublicWebForm(c.req.param('token'));
    if (!form) return c.json({ error: 'Form not found or inactive' }, 404);
    return c.json({ form });
  });

  router.post('/forms/:token/submit', async c => {
    try {
      const body = publicWebLeadSubmitSchema.parse(await c.req.json());
      const ip = extractTrustedClientIp(c);
      if (securityService) {
        await securityService.assertTurnstileVerified('webToLead', body.turnstileToken, 'web_to_lead', ip);
      }
      const res = await crmStore.submitPublicWebForm(c.req.param('token'), {
        ...body,
        requestId: z.string().max(128).optional().parse(c.req.header('Idempotency-Key')),
      });
      if (!res) return c.json({ error: 'Form not found or inactive' }, 404);
      const wsId = (res.lead as { workspaceId?: string })?.workspaceId;
      if (wsId && webhookDispatcher) {
        await webhookDispatcher.emit(wsId, 'lead.created', {
          leadId: res.lead.id,
          name: res.lead.name,
          company: res.lead.company,
          email: res.lead.email,
          source: 'web_to_lead',
        });
      }
      return c.json(res, 201);
    } catch (err) {
      return handleCrmError(c, err);
    }
  });

  return router;
}

export function createCrmRoutes(
  authService: AuthService,
  crmStore: CrmStore,
  webhookDispatcher?: WebhookDispatcher,
  storageService?: StorageService,
  billingStore?: BillingStore,
  onAutomationEvent?: (workspaceId: string, trigger: string, payload: Record<string, unknown>) => void,
  portalService?: PortalService,
) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  const requireAuth = createRequireAuth(authService);

  router.use('*', requireAuth);

  const purchasing = new Hono<{ Variables: AuthContextVariables }>();
  purchasing.use('*', requirePermission('expenses:read'));
  purchasing.onError((err, c) => handleCrmError(c, err));
  purchasing.get('/', async c => {
    const { workspace, user } = c.get('auth');
    const data = await crmStore.procurementData(workspace.id);
    const pool = can(user, 'expenses:approve') ? reviewers(await authService.listMembers(workspace.id)) : [];
    const reviewableOrderIds = data.orders.filter(o => o.status === 'submitted' && candidates(o, pool).assigned.some(m => m.id === user.id)).map(o => o.id);
    return c.json({ ...data, reviewableOrderIds });
  });
  purchasing.post('/suppliers', requirePermission('expenses:write'), async c => {
    const { workspace, user } = c.get('auth');
    const supplier = await new Procurement(crmStore, workspace.id, user.id).supplier(supplierSchema.parse(await c.req.json()));
    return c.json({ supplier }, 201);
  });
  purchasing.post('/orders', requirePermission('expenses:write'), async c => {
    const { workspace, user } = c.get('auth');
    const order = await new Procurement(crmStore, workspace.id, user.id).order(
      purchaseOrderSchema.parse(await c.req.json()),
      await authService.listMembers(workspace.id),
    );
    return c.json({ order }, 201);
  });
  purchasing.post('/orders/:id/decision', requirePermission('expenses:approve'), async c => {
    const { workspace, user } = c.get('auth');
    const order = await new Procurement(crmStore, workspace.id, user.id).decide(
      c.req.param('id'),
      orderDecisionSchema.parse(await c.req.json()),
      await authService.listMembers(workspace.id),
    );
    c.set('auditChange', { action: 'approval', resource: 'order', resourceId: order.id, before: { status: 'submitted' }, after: { status: order.status } });

    return c.json({ order });
  });
  purchasing.post('/orders/:id/receipts', requirePermission('expenses:write'), async c => {
    const { workspace, user } = c.get('auth');
    const order = await new Procurement(crmStore, workspace.id, user.id).receive(c.req.param('id'), receiptSchema.parse(await c.req.json()));
    return c.json({ order }, 201);
  });
  purchasing.post('/orders/:id/bills', requirePermission('expenses:write'), async c => {
    const { workspace, user } = c.get('auth');
    const { expense, created } = await new Procurement(crmStore, workspace.id, user.id).bill(
      c.req.param('id'),
      supplierInvoiceSchema.parse(await c.req.json()),
    );
    if (created) onAutomationEvent?.(workspace.id, 'expense.submitted', expense as unknown as Record<string, unknown>);
    return c.json({ expense }, created ? 201 : 200);
  });
  router.route('/procurement', purchasing);

  // Customer Groups
  router.get('/customer-groups', requirePermission('customers:read'), async c => {
    const { workspace } = c.get('auth');
    return c.json({ groups: await crmStore.listCustomerGroups(workspace.id) });
  });

  router.post('/customer-groups', requirePermission('customers:write'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = createCustomerGroupSchema.parse(await c.req.json());
      if ((await crmStore.listCustomerGroups(workspace.id)).some(g => g.name.toLowerCase() === body.name.toLowerCase()))
        return c.json({ error: 'Group already exists' }, 409);
      return c.json({ group: await crmStore.createCustomerGroup(workspace.id, body) }, 201);
    } catch (err) {
      return handleCrmError(c, err);
    }
  });

  // Customers & Customer 360
  router.get('/customers', requirePermission('customers:read'), async c => {
    const { workspace } = c.get('auth');
    const groupId = c.req.query('groupId');
    const groupNames = new Map((await crmStore.listCustomerGroups(workspace.id)).map(g => [g.id, g.name]));
    const statusFilter = c.req.query('status');
    const emailFilter = (c.req.query('email') ?? '').trim().toLowerCase();
    const aliases = (await crmStore.allSalesEntries(workspace.id)).filter(r => r.kind === 'merge');
    const all = (await crmStore.listCustomers(workspace.id))
      .filter(r => !aliases.some(a => a.duplicateId === r.id))
      .filter(r => !groupId || r.groupIds?.includes(groupId))
      .filter(r => !statusFilter || r.status === statusFilter)
      .filter(r => (!emailFilter ? true : customerMatchesEmail(r, emailFilter)));
    const { items, meta } = applyListQuery(all, parseListQuery(c), {
      searchFields: r => [
        r.companyName,
        ...(recordAccess() ? [] : aliases.filter(a => a.survivorId === r.id).flatMap(a => a.aliases)),
        r.code,
        r.email,
        ...(r.contactEmails ?? []),
        ...(r.contactNames ?? []),
        r.phone,
        r.whatsappPhone,
        r.website,
        r.taxId,
        r.status,
        r.notes,
      ],
      sortAccessors: {
        groups: r =>
          r.groupIds
            ?.map(id => groupNames.get(id))
            .sort()
            .join(', ') ?? '',
        companyName: r => r.companyName,
        code: r => r.code,
        currency: r => r.currency,
        ...(!recordAccess()
          ? {
              contacts: (r: (typeof all)[number]) => r.contactCount,
              projects: (r: (typeof all)[number]) => r.projectCount,
            }
          : {}),
        status: r => r.status,
        joinedDate: r => r.joinedDate,
        createdAt: r => r.createdAt,
      },
    });
    return c.json({ customers: items, meta });
  });

  router.get('/customers/:id', requirePermission('customers:read'), async c => {
    const { workspace, user } = c.get('auth');
    const detail = await crmStore.getCustomer360(workspace.id, c.req.param('id'));
    if (!detail) return c.json({ error: 'Customer not found' }, 404);
    return c.json(user.role.key === 'owner' || hasPermission(user.role.permissions, 'expenses:read') ? detail : { ...detail, expenses: [] });
  });

  router.post('/customers', requirePermission('customers:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const raw = await c.req.json();
      if (deniedFields(raw)) return c.json({ error: 'A customer field is restricted.' }, 403);
      const body = createCustomerSchema.parse(raw);
      const customer = await crmStore.createCustomer(workspace.id, user.id, body);
      await webhookDispatcher?.emit(workspace.id, 'customer.created', {
        customerId: customer.id,
        companyName: customer.companyName,
        email: customer.email,
        phone: customer.phone,
        type: customer.type,
        currency: customer.currency,
      });
      return c.json({ customer }, 201);
    } catch (err) {
      return handleCrmError(c, err);
    }
  });

  router.patch('/customers/:id', requirePermission('customers:write'), async c => {
    try {
      const { workspace } = c.get('auth');
      const raw = await c.req.json();
      if (deniedFields(raw)) return c.json({ error: 'A customer field is restricted.' }, 403);
      const body = updateCustomerSchema.parse(raw);
      ensure(!(await crmStore.salesEntry(workspace.id, 'merge:' + c.req.param('id'))), 'Edit the surviving customer instead');
      const customer = await crmStore.updateCustomer(workspace.id, c.req.param('id'), body);
      if (!customer) return c.json({ error: 'Customer not found' }, 404);
      await webhookDispatcher?.emit(workspace.id, 'customer.updated', {
        customerId: customer.id,
        companyName: customer.companyName,
        email: customer.email,
        status: customer.status,
      });
      return c.json({ customer });
    } catch (err) {
      return handleCrmError(c, err);
    }
  });

  router.delete('/customers/:id', requirePermission('customers:write'), async c => {
    const { workspace } = c.get('auth');
    const id = c.req.param('id');
    const ok = await crmStore.salesTransaction(workspace.id, async tx => {
      if (
        (await tx.allSalesEntries(workspace.id)).some(
          e => (e.kind === 'deal' && e.deal.customerId === id) || (e.kind === 'merge' && (e.duplicateId === id || e.survivorId === id)),
        )
      )
        return 'linked';
      await tx.lockCustomers(workspace.id, [id]);
      if (await tx.hasPolicies(workspace.id, [id])) return 'protected';
      return tx.deleteCustomer(workspace.id, id);
    });
    if (ok === 'protected') return c.json({ error: 'Review protected customer records before deleting.' }, 409);
    if (ok === 'linked') return c.json({ error: 'Customer has linked deals or merge history' }, 409);
    if (!ok) return c.json({ error: 'Customer not found' }, 404);
    await webhookDispatcher?.emit(workspace.id, 'customer.deleted', {
      customerId: c.req.param('id'),
    });
    return c.json({ ok: true });
  });

  // Contacts
  router.post('/customers/:id/contacts', requirePermission('customers:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const managePortal = c.get('actorType') === 'user' && (user.role.key === 'owner' || hasPermission(user.role.permissions, 'customers:impersonate'));
      const { whatsappConsentRecorded, ...body } = createContactSchema.parse(await c.req.json());
      if (!managePortal && (body.portalEnabled || body.portalPermissions)) {
        return c.json({ error: 'Changing portal access requires interactive impersonation permission.', code: 'FORBIDDEN' }, 403);
      }
      if ((body.whatsappVerified || whatsappConsentRecorded) && !/^\+[1-9]\d{6,14}$/.test(body.whatsappPhone)) {
        return c.json({ error: 'Confirm an international WhatsApp number before enabling ticket acknowledgments.' }, 400);
      }
      const contact = await crmStore.createContact(workspace.id, c.req.param('id'), {
        ...body,
        ...(body.portalEnabled || body.portalPermissions
          ? { portalPermissions: body.isPrimary ? normalizePortalPermissions(body.portalPermissions) : assignedPortalPermissions(body.portalPermissions) }
          : {}),
        ...(whatsappConsentRecorded ? { whatsappConsentAt: new Date().toISOString(), whatsappConsentSource: 'staff' } : {}),
      });
      if (!contact) return c.json({ error: 'Customer not found' }, 404);
      await webhookDispatcher?.emit(workspace.id, 'contact.created', {
        contactId: contact.id,
        customerId: contact.customerId,
        firstName: contact.firstName,
        lastName: contact.lastName,
        email: contact.email,
        phone: contact.phone,
        isPrimary: contact.isPrimary,
      });
      return c.json({ contact }, 201);
    } catch (err) {
      return handleCrmError(c, err);
    }
  });

  router.patch('/contacts/:id', requirePermission('customers:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const managePortal = c.get('actorType') === 'user' && (user.role.key === 'owner' || hasPermission(user.role.permissions, 'customers:impersonate'));
      const { whatsappConsentRecorded, ...body } = updateContactSchema.parse(await c.req.json());
      if (!managePortal && (body.portalEnabled !== undefined || body.portalPermissions)) {
        return c.json({ error: 'Changing portal access requires interactive impersonation permission.', code: 'FORBIDDEN' }, 403);
      }
      if ((body.whatsappVerified || whatsappConsentRecorded) && !/^\+[1-9]\d{6,14}$/.test(body.whatsappPhone ?? '')) {
        return c.json({ error: 'Confirm an international WhatsApp number before enabling ticket acknowledgments.' }, 400);
      }
      const { portalEnabled, portalPermissions, ...profile } = body;
      const prior = body.email !== undefined ? await crmStore.getContactAuthRecord(workspace.id, c.req.param('id')) : null;
      const changedIdentity =
        prior && prior.contact.email !== body.email && (prior.contact.portalEnabled || prior.portalPasswordHash || prior.contact.portalPermissions?.suspended);
      if (changedIdentity && !managePortal) throw new PortalIdentityPermissionError();
      if (changedIdentity && portalService)
        await portalService.configureContactPortalAccess(workspace.id, prior.contact.id, { portalEnabled: false, revoke: true });
      let contact = await crmStore.updateContact(
        workspace.id,
        c.req.param('id'),
        {
          ...profile,
          ...(whatsappConsentRecorded !== undefined
            ? {
                whatsappConsentAt: whatsappConsentRecorded ? new Date().toISOString() : null,
                whatsappConsentSource: whatsappConsentRecorded ? 'staff' : null,
              }
            : {}),
        },
        !managePortal,
      );
      if (!contact) return c.json({ error: 'Contact not found' }, 404);
      if (portalService && !changedIdentity && (portalEnabled !== undefined || portalPermissions)) {
        contact = await portalService.configureContactPortalAccess(workspace.id, contact.id, {
          portalEnabled: portalEnabled ?? contact.portalEnabled,
          permissions: portalPermissions,
        });
      }
      await webhookDispatcher?.emit(workspace.id, 'contact.updated', {
        contactId: contact.id,
        customerId: contact.customerId,
        firstName: contact.firstName,
        lastName: contact.lastName,
        email: contact.email,
        portalEnabled: contact.portalEnabled,
      });
      return c.json({ contact });
    } catch (err) {
      if (err instanceof PortalIdentityPermissionError) {
        return c.json({ error: 'Changing a portal sign-in email requires interactive impersonation permission.', code: 'FORBIDDEN' }, 403);
      }
      return handleCrmError(c, err);
    }
  });

  router.delete('/contacts/:id', requirePermission('customers:write'), async c => {
    const { workspace } = c.get('auth');
    const ok = await crmStore.deleteContact(workspace.id, c.req.param('id'));
    if (!ok) return c.json({ error: 'Contact not found' }, 404);
    return c.json({ ok: true });
  });

  // Customer Vault (AES-256-GCM encrypted)
  router.post('/customers/:id/vault', requirePermission('customers:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = createVaultItemSchema.parse(await c.req.json());
      const item = await crmStore.createVaultItem(workspace.id, c.req.param('id'), user.id, body);
      if (!item) return c.json({ error: 'Customer not found' }, 404);
      return c.json({ item }, 201);
    } catch (err) {
      return handleCrmError(c, err);
    }
  });

  router.post('/vault/:id/reveal', requirePermission('customers:write'), async c => {
    const { workspace } = c.get('auth');
    const res = await crmStore.revealVaultSecret(workspace.id, c.req.param('id'));
    if (!res) return c.json({ error: 'Vault entry not found' }, 404);
    return c.json(res);
  });

  router.delete('/vault/:id', requirePermission('customers:write'), async c => {
    const { workspace } = c.get('auth');
    const ok = await crmStore.deleteVaultItem(workspace.id, c.req.param('id'));
    if (!ok) return c.json({ error: 'Vault entry not found' }, 404);
    return c.json({ ok: true });
  });

  // Custom Fields
  router.get('/custom-fields', async c => {
    const { workspace } = c.get('auth');
    const entity = c.req.query('entity') as CustomFieldEntity | undefined;
    return c.json({ fields: await crmStore.listCustomFields(workspace.id, entity) });
  });

  router.post('/custom-fields', requirePermission('workspace:manage'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = createCustomFieldSchema.parse(await c.req.json());
      return c.json({ field: await crmStore.createCustomField(workspace.id, body) }, 201);
    } catch (err) {
      return handleCrmError(c, err);
    }
  });

  router.patch('/custom-fields/:id', requirePermission('workspace:manage'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = updateCustomFieldSchema.parse(await c.req.json());
      const field = await crmStore.updateCustomField(workspace.id, c.req.param('id'), body);
      if (!field) return c.json({ error: 'Custom field not found' }, 404);
      return c.json({ field });
    } catch (err) {
      return handleCrmError(c, err);
    }
  });

  router.delete('/custom-fields/:id', requirePermission('workspace:manage'), async c => {
    const { workspace } = c.get('auth');
    const ok = await crmStore.deleteCustomField(workspace.id, c.req.param('id'));
    if (!ok) return c.json({ error: 'Custom field not found' }, 404);
    return c.json({ ok: true });
  });

  // Leads & Sales Pipeline
  router.get('/leads/pipeline', requirePermission('leads:read'), async c => {
    const { workspace } = c.get('auth');
    const pipeline = await crmStore.getPipelineBootstrap(workspace.id);
    return c.json(recordAccess() ? { ...pipeline, leads: [], forms: [] } : pipeline);
  });

  router.post('/lead-stages', requirePermission('leads:write'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = createLeadStageSchema.parse(await c.req.json());
      return c.json({ stage: await crmStore.createLeadStage(workspace.id, body) }, 201);
    } catch (err) {
      return handleCrmError(c, err);
    }
  });

  router.post('/leads', requirePermission('leads:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = createLeadSchema.parse(await c.req.json());
      const requestId = z.string().max(128).optional().parse(c.req.header('Idempotency-Key'));
      let repeated = false;
      const lead = await crmStore.salesTransaction(workspace.id, async tx => {
        const key = 'submission:' + digest([user.id, requestId]);
        const previous = requestId ? await tx.salesEntry(workspace.id, key) : null;
        if (previous?.kind === 'submission') {
          ensure(previous.fingerprint === digest(body), 'Idempotency key already used for another submission');
          repeated = true;
          return (await tx.getPipelineBootstrap(workspace.id)).leads.find(l => l.id === previous.leadId);
        }
        const created = await tx.createLead(workspace.id, user.id, body);
        if (created && requestId) await tx.saveSalesEntry(workspace.id, key, { kind: 'submission', fingerprint: digest(body), leadId: created.id });
        return created;
      });
      if (repeated && lead) return c.json({ lead });
      if (!lead) return c.json({ error: 'Lead stage not found' }, 404);
      await webhookDispatcher?.emit(workspace.id, 'lead.created', {
        leadId: lead.id,
        name: lead.name,
        valueMinor: lead.valueMinor,
        currency: lead.currency,
      });
      return c.json({ lead }, 201);
    } catch (err) {
      return handleCrmError(c, err);
    }
  });

  router.patch('/leads/:id', requirePermission('leads:write'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = updateLeadSchema.parse(await c.req.json());
      if (body.assignedToId)
        ensure(
          (await authService.listMembers(workspace.id)).some(
            m => m.id === body.assignedToId && m.status === 'active' && (m.role.key === 'owner' || hasPermission(m.role.permissions, 'leads:read')),
          ),
          'Unknown or inactive owner',
        );
      const lead = await crmStore.updateLead(workspace.id, c.req.param('id'), body);
      if (!lead) return c.json({ error: 'Lead not found' }, 404);
      await webhookDispatcher?.emit(workspace.id, 'lead.updated', {
        leadId: lead.id,
        name: lead.name,
        stageId: lead.stageId,
        status: lead.status,
        valueMinor: lead.valueMinor,
        currency: lead.currency,
      });
      return c.json({ lead });
    } catch (err) {
      return handleCrmError(c, err);
    }
  });

  router.delete('/leads/:id', requirePermission('leads:write'), async c => {
    const { workspace } = c.get('auth');
    const id = c.req.param('id');
    const ok = await crmStore.salesTransaction(workspace.id, async tx => {
      if (
        (await tx.allSalesEntries(workspace.id)).some(e => e.kind === 'deal' && e.deal.leadId === id) ||
        (await tx.getPipelineBootstrap(workspace.id)).leads.some(l => l.id === id && l.convertedCustomerId)
      )
        return 'linked';
      return tx.deleteLead(workspace.id, id);
    });
    if (ok === 'linked') return c.json({ error: 'Lead has linked deals or conversion history' }, 409);
    if (!ok) return c.json({ error: 'Lead not found' }, 404);
    return c.json({ ok: true });
  });

  router.post('/leads/:id/convert', requirePermission('customers:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = convertLeadSchema.parse(await c.req.json().catch(() => ({})));
      const result = await crmStore.convertLead(workspace.id, c.req.param('id'), user.id, body);
      if (!result) return c.json({ error: 'Lead not found' }, 404);
      if (result.repeated) return c.json(result, 200);
      await webhookDispatcher?.emit(workspace.id, 'lead.converted', {
        leadId: c.req.param('id'),
        customerId: result.customer.id,
        projectId: result.projectId,
      });
      return c.json(result, 201);
    } catch (err) {
      return handleCrmError(c, err);
    }
  });

  router.post('/web-to-lead-forms', requirePermission('leads:write'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = createWebToLeadFormSchema.parse(await c.req.json());
      const form = await crmStore.createWebToLeadForm(workspace.id, body);
      return c.json({ form }, 201);
    } catch (err) {
      return handleCrmError(c, err);
    }
  });

  // Time Tracking / Timesheets
  router.get('/time-entries', requirePermission('projects:read'), async c => {
    const { workspace } = c.get('auth');
    const projectId = c.req.query('projectId');
    return c.json({ entries: await crmStore.listTimeEntries(workspace.id, projectId) });
  });

  router.post('/time-entries/start', requirePermission('tasks:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = startTimerSchema.parse(await c.req.json());
      const entry = await crmStore.startTimer(workspace.id, user.id, body);
      if (!entry) return c.json({ error: 'Project not found' }, 404);
      return c.json({ entry }, 201);
    } catch (err) {
      return handleCrmError(c, err);
    }
  });

  router.post('/time-entries/:id/stop', requirePermission('tasks:write'), async c => {
    const { user, workspace } = c.get('auth');
    const entry = await crmStore.stopTimer(workspace.id, user.id, c.req.param('id'));
    if (!entry) return c.json({ error: 'Running timer not found' }, 404);
    return c.json({ entry });
  });

  router.post('/time-entries', requirePermission('tasks:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = createTimeEntrySchema.parse(await c.req.json());
      const entry = await crmStore.createManualTimeEntry(workspace.id, user.id, body);
      if (!entry) return c.json({ error: 'Project not found' }, 404);
      return c.json({ entry }, 201);
    } catch (err) {
      return handleCrmError(c, err);
    }
  });

  router.delete('/time-entries/:id', requirePermission('tasks:write'), async c => {
    const { workspace } = c.get('auth');
    const ok = await crmStore.deleteTimeEntry(workspace.id, c.req.param('id'));
    if (!ok) return c.json({ error: 'Time entry not found' }, 404);
    return c.json({ ok: true });
  });

  // Expenses & Categories
  router.get('/expense-categories', requirePermission('expenses:read'), async c => {
    const { workspace } = c.get('auth');
    return c.json({ categories: await crmStore.listExpenseCategories(workspace.id) });
  });

  router.post('/expense-categories', requirePermission('expenses:write'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = createExpenseCategorySchema.parse(await c.req.json());
      return c.json({ category: await crmStore.createExpenseCategory(workspace.id, body) }, 201);
    } catch (err) {
      return handleCrmError(c, err);
    }
  });

  router.get('/expenses', requirePermission('expenses:read'), async c => {
    const { workspace } = c.get('auth');
    const projectId = c.req.query('projectId');
    const customerId = c.req.query('customerId');
    const status = c.req.query('status') as ExpenseStatus | undefined;
    const all = await crmStore.listExpenses(workspace.id, { projectId, customerId, status });
    const { items, meta } = applyListQuery(all, parseListQuery(c), {
      searchFields: e => [e.title, e.vendor, e.reference, e.paymentMode, e.notes, e.currency, e.status],
      sortAccessors: {
        expenseDate: e => e.expenseDate,
        amountMinor: e => e.amountMinor,
        title: e => e.title,
        vendor: e => e.vendor,
        status: e => e.status,
      },
    });
    return c.json({ expenses: items, meta });
  });

  router.get('/expenses/approvals', requirePermission('expenses:read'), async c => {
    const { workspace, user } = c.get('auth');
    const manager = can(user, 'workspace:manage');
    if (!manager && !can(user, 'expenses:approve')) return c.json({ error: 'Approval permission required' }, 403);
    const [policy, members, expenses] = await Promise.all([
      crmStore.getExpensePolicy(workspace.id),
      authService.listMembers(workspace.id),
      crmStore.listExpenses(workspace.id, { status: 'submitted' }),
    ]);
    const inbox = expenseInbox(policy, members, expenses, user.id, manager);
    if (user.role.key !== 'owner') inbox.reviewers = inbox.reviewers.filter(r => !members.some(m => m.id === r.id && m.role.key === 'owner'));
    return c.json(inbox);
  });

  router.put('/expenses/approvals/policy', requirePermission('workspace:manage'), async c => {
    try {
      const { workspace, user } = c.get('auth');
      const policy = expensePolicySchema.parse(await c.req.json());
      return c.json({ policy: await crmStore.saveExpensePolicy(workspace.id, user.id, policy) });
    } catch (err) {
      return handleCrmError(c, err);
    }
  });

  router.post('/expenses/:id/delegate', requirePermission('expenses:approve'), requirePermission('expenses:read'), async c => {
    try {
      const { workspace, user } = c.get('auth');
      const { reviewToken, delegateId, reason } = delegateExpenseSchema.parse(await c.req.json());
      const result = await crmStore.updateExpenseStatus(workspace.id, c.req.param('id'), user.id, 'submitted', reason, reviewToken, delegateId);
      if (!result) return c.json({ error: 'Expense not found' }, 404);
      return c.json({ expense: result.expense });
    } catch (err) {
      return handleCrmError(c, err);
    }
  });

  router.get('/expenses/:id', requirePermission('expenses:read'), async c => {
    const { workspace } = c.get('auth');
    const expense = await crmStore.getExpense(workspace.id, c.req.param('id'));
    if (!expense) return c.json({ error: 'Expense not found' }, 404);
    return c.json({ expense });
  });

  router.post('/expenses', requirePermission('expenses:write'), async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = createExpenseSchema.parse(await c.req.json());
      if (body.status !== 'draft' && body.status !== 'submitted') return c.json({ error: 'Create the expense as a draft or submit for approval' }, 400);
      const expense = await crmStore.createExpense(workspace.id, user.id, body);
      if (expense.status === 'submitted') {
        onAutomationEvent?.(workspace.id, 'expense.submitted', expense as unknown as Record<string, unknown>);
      }
      return c.json({ expense }, 201);
    } catch (err) {
      return handleCrmError(c, err);
    }
  });

  router.patch('/expenses/:id', requirePermission('expenses:write'), async c => {
    try {
      const { workspace } = c.get('auth');
      const body = updateExpenseSchema.parse(await c.req.json());
      const existing = await crmStore.getExpense(workspace.id, c.req.param('id'));
      if (!existing) return c.json({ error: 'Expense not found' }, 404);
      if (body.status !== undefined && body.status !== existing.status) return c.json({ error: 'Use the expense approval action to change status' }, 400);
      const { revision, ...patch } = body;
      if (
        revision &&
        (c.get('actorType') !== 'user' ||
          (c.get('auth').user.role.key !== 'owner' &&
            (!hasPermission(c.get('auth').user.role.permissions, 'expenses:approve') || !hasPermission(c.get('auth').user.role.permissions, 'expenses:read'))))
      )
        return c.json({ error: 'Expense read and approval permissions are required for a revision.' }, 403);
      if ((!revision && existing.status === 'approved') || existing.status === 'reimbursed') return c.json({ error: 'Posted expenses cannot be edited' }, 409);
      delete patch.status;
      const expense = await crmStore.updateExpense(workspace.id, c.req.param('id'), patch, c.get('auth').user.id, revision);
      if (!expense) return c.json({ error: 'Expense not found' }, 404);
      return c.json({ expense });
    } catch (err) {
      return handleCrmError(c, err);
    }
  });

  router.post('/expenses/:id/status', async c => {
    try {
      const { user, workspace } = c.get('auth');
      const body = updateExpenseStatusSchema.parse(await c.req.json());
      if (body.approveNow && (c.get('actorType') !== 'user' || !can(user, 'expenses:approve') || !can(user, 'expenses:read') || !can(user, 'expenses:write')))
        return c.json({ error: 'Submit and approve requires write and approval permissions.' }, 403);

      if (user.role.key !== 'owner' && !hasPermission(user.role.permissions, expenseStatusPermission(body.status))) {
        return c.json({ error: 'Missing permission for this expense action' }, 403);
      }
      const outcome = await crmStore.updateExpenseStatus(
        workspace.id,
        c.req.param('id'),
        user.id,
        body.status,
        body.rejectionReason,
        body.reviewToken,
        undefined,
        body.varianceReason,
        body.approveNow,
      );
      if (!outcome) return c.json({ error: 'Expense not found' }, 404);
      const { expense, changed } = outcome;
      if (changed) c.set('auditChange', { action: 'approval', resource: 'expense', resourceId: expense.id, after: { status: expense.status } });

      if (changed && expense.status === 'submitted' && body.status === 'submitted') {
        onAutomationEvent?.(workspace.id, 'expense.submitted', expense as unknown as Record<string, unknown>);
      } else if (changed && expense.status === 'approved') {
        onAutomationEvent?.(workspace.id, 'expense.approved', expense as unknown as Record<string, unknown>);
      }
      return c.json({ expense });
    } catch (err) {
      return handleCrmError(c, err);
    }
  });

  router.post('/expenses/:id/vendor-payments', requirePermission('expenses:reimburse'), async c => {
    const { workspace, user } = c.get('auth');
    try {
      const input = expenseVendorPaymentSchema.parse(await c.req.json());
      if (input.settlementRateMicros) {
        const bill = await crmStore.getExpense(workspace.id, c.req.param('id'));
        if (
          bill &&
          (bill.currency === workspace.defaultCurrency ||
            !Number.isSafeInteger(Number(fxMinor(BigInt(input.amountMinor), BigInt(input.settlementRateMicros), bill.currency, workspace.defaultCurrency))))
        )
          return c.json({ error: 'Check the foreign bill amount and settlement rate.' }, 400);
      }
      const expense = await crmStore.recordExpenseVendorPayment(workspace.id, c.req.param('id'), user.id, input);
      return expense ? c.json({ expense }, 201) : c.json({ error: 'Expense not found' }, 404);
    } catch (error) {
      return handleCrmError(c, error);
    }
  });

  router.post('/expenses/:id/receipt', requirePermission('expenses:write'), async c => {
    if (!storageService) return c.json({ error: 'File storage unavailable' }, 503);
    const { workspace } = c.get('auth');
    const exp = await crmStore.getExpense(workspace.id, c.req.param('id'));
    if (!exp) return c.json({ error: 'Expense not found' }, 404);
    try {
      let fileName = 'receipt.pdf';
      let mimeType = 'application/pdf';
      let bytes: Uint8Array;
      const ct = (c.req.header('content-type') || '').toLowerCase();
      if (ct.includes('multipart/form-data')) {
        const form = await c.req.formData();
        const file = form.get('file');
        if (!(file instanceof File)) return c.json({ error: 'Receipt file is required in "file" field' }, 400);
        fileName = file.name.replace(/[^a-zA-Z0-9._ -]/g, '_').slice(0, 140) || 'receipt.bin';
        mimeType = file.type || 'application/octet-stream';
        bytes = new Uint8Array(await file.arrayBuffer());
      } else {
        const raw = (await c.req.json().catch(() => null)) as { fileName?: string; mimeType?: string; dataBase64?: string } | null;
        if (!raw?.dataBase64) return c.json({ error: 'Provide multipart "file" or JSON "dataBase64"' }, 400);
        fileName = (raw.fileName || 'receipt.png').replace(/[^a-zA-Z0-9._ -]/g, '_').slice(0, 140);
        mimeType = raw.mimeType || 'image/png';
        const cleaned = raw.dataBase64.replace(/^data:[^;]+;base64,/, '');
        bytes = new Uint8Array(Buffer.from(cleaned, 'base64'));
      }
      if (bytes.byteLength === 0 || bytes.byteLength > 10 * 1024 * 1024) {
        return c.json({ error: 'Receipt must be between 1 byte and 10 MB' }, 400);
      }
      const allowed = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf'];
      if (!allowed.includes(mimeType.split(';')[0]!.trim().toLowerCase())) {
        return c.json({ error: 'Receipts must be PNG, JPEG, WebP, GIF, or PDF' }, 400);
      }
      const storageKey = `expense-receipts/${workspace.id}/${exp.id}-${randomUUID()}`;
      await storageService.putObject(storageKey, bytes, mimeType);
      const updated = await crmStore
        .attachExpenseReceipt(workspace.id, exp.id, { fileName, storageKey, mimeType, actorId: c.get('auth').user.id })
        .catch(async err => {
          await storageService.deleteObject(storageKey);
          throw err;
        });
      if (!updated) {
        await storageService.deleteObject(storageKey);
        return c.json({ error: 'Expense not found' }, 404);
      }
      return c.json({ expense: updated });
    } catch (err) {
      return handleCrmError(c, err);
    }
  });

  router.get('/expenses/:id/receipt', requirePermission('expenses:read'), async c => {
    if (!storageService) return c.json({ error: 'File storage unavailable' }, 503);
    const { workspace } = c.get('auth');
    const meta = await crmStore.getExpenseReceiptMeta(workspace.id, c.req.param('id'));
    if (!meta) return c.json({ error: 'Receipt not found' }, 404);
    const bytes = await storageService.getObject(meta.storageKey);
    if (!bytes) return c.json({ error: 'Receipt file missing in storage' }, 404);
    const body = new Uint8Array(bytes.byteLength);
    body.set(bytes);
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': meta.mimeType,
        'Content-Disposition': `inline; filename="${meta.fileName}"`,
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  router.post('/expenses/:id/convert-to-invoice', requirePermission('invoices:write'), requirePermission('expenses:read'), async c => {
    if (!billingStore) return c.json({ error: 'Billing store unavailable' }, 503);
    const { user, workspace } = c.get('auth');
    const exp = await crmStore.getExpense(workspace.id, c.req.param('id'));
    if (!exp) return c.json({ error: 'Expense not found' }, 404);
    if (!exp.isBillable || (exp.status !== 'approved' && exp.status !== 'reimbursed') || !exp.customerId) {
      return c.json({ error: 'Choose an approved, billable expense assigned to a customer' }, 400);
    }
    if (exp.billedInvoiceId) return c.json({ error: 'This expense has already been billed on an invoice' }, 409);
    const invoice = await billingStore.createInvoice(workspace.id, user.id, {
      customerId: exp.customerId,
      projectId: exp.projectId,
      currency: exp.currency,
      status: 'draft',
      importExpenseIds: [exp.id],
    });
    return c.json({ invoice, expense: await crmStore.getExpense(workspace.id, exp.id) }, 201);
  });

  router.delete('/expenses/:id', requirePermission('expenses:delete'), async c => {
    const { workspace } = c.get('auth');
    try {
      const ok = await crmStore.deleteExpense(workspace.id, c.req.param('id'));
      return ok ? c.json({ ok: true }) : c.json({ error: 'Expense not found' }, 404);
    } catch (error) {
      return handleCrmError(c, error);
    }
  });

  // Project Financials & Billables Summary
  router.get('/projects/:id/financials', requirePermission('projects:read'), async c => {
    const { workspace } = c.get('auth');
    const summary = await crmStore.getProjectFinancials(workspace.id, c.req.param('id'));
    if (!summary) return c.json({ error: 'Project not found' }, 404);
    return c.json({ summary });
  });

  return router;
}

import {
  duplicateFields,
  type AuthSessionPayload,
  type BulkRequest,
  type BulkResult,
  type MergeReview,
  type CustomerDto,
  type mergeSchema,
} from '@crm-studio/shared';
import type { z } from 'zod';
import type { SalesDependencies } from '../routes/sales.js';
import type { CrmStore } from './crm-store.js';
import { digest, ensure, stageState } from './sales-rules.js';

export async function bulkUpdate(crm: CrmStore, ws: string, actor: string, { entity, ids, action, preview }: BulkRequest) {
  const results: BulkResult[] = [];
  const selected = [...new Set(ids)];
  if (entity === 'customers') await crm.lockCustomers(ws, selected);
  const boot = entity === 'leads' ? await crm.getPipelineBootstrap(ws) : null;
  const rows = boot?.leads ?? (await crm.listCustomers(ws));
  for (const id of selected) {
    const row = rows.find(r => r.id === id);
    const key = 'labels:' + entity + ':' + id;
    const entry = await crm.salesEntry(ws, key);
    const labels = entry?.kind === 'labels' ? entry : { kind: 'labels' as const, entity, recordId: id, ownerId: null, tags: [] as string[] };
    if (!row || (entity === 'customers' && (await crm.salesEntry(ws, 'merge:' + id)))) {
      results.push({ id, name: 'Unavailable', result: 'unavailable' });
      continue;
    }
    const name = 'name' in row ? row.name : row.companyName;
    const token = digest({ ws, actor, entity, action, row, labels });
    if (preview && preview[id] !== token) {
      results.push({ id, name, result: 'stale' });
      continue;
    }
    const lead = 'stageId' in row ? row : null;
    const stage = action.kind === 'status' && lead ? boot?.stages.find(s => s.pipelineId === lead.pipelineId && stageState(s) === action.status) : null;
    if (
      (lead && boot?.pipelines.some(p => p.id === lead.pipelineId && p.archived)) ||
      (action.kind === 'status' && (lead ? !stage || lead.convertedCustomerId : !['active', 'inactive'].includes(action.status)))
    ) {
      results.push({ id, name, result: 'invalid' });
      continue;
    }
    if (!preview) {
      const previous = action.kind === 'tag' ? labels.tags.join(', ') : action.kind === 'assign' ? (lead ? lead.assignedToId : labels.ownerId) : row.status;
      results.push({ id, name, result: 'ready', token, previous });
      continue;
    }
    let updated = true;
    if (action.kind === 'tag') {
      labels.tags = [...new Set([...labels.tags, action.tag])];
      await crm.saveSalesEntry(ws, key, labels);
    } else if (action.kind === 'assign') {
      if (lead) updated = !!(await crm.updateLead(ws, id, { assignedToId: action.ownerId }));
      else await crm.saveSalesEntry(ws, key, { ...labels, ownerId: action.ownerId });
    } else if (lead && stage) updated = !!(await crm.updateLead(ws, id, { stageId: stage.id }));
    else if (action.status === 'active' || action.status === 'inactive') updated = !!(await crm.updateCustomer(ws, id, { status: action.status }));
    results.push({ id, name, result: updated ? 'updated' : 'unavailable' });
  }
  return results;
}

// Retain the original identity as an inactive alias. Never transfer a portal grant,
// consent, signature, posted amount or document to a different customer.
export async function mergeCustomers(
  deps: SalesDependencies,
  { user, workspace: { id: ws } }: AuthSessionPayload,
  input: z.infer<typeof mergeSchema>,
): Promise<MergeReview> {
  const { crm } = deps;
  const { survivorId, duplicateId, fields, preview } = input;
  ensure(survivorId !== duplicateId, 'Choose two different records');
  await crm.lockCustomers(ws, [survivorId, duplicateId]);
  const key = 'merge:' + duplicateId;
  const existing = await crm.salesEntry(ws, key);
  if (existing?.kind === 'merge') {
    ensure(existing.survivorId === survivorId, 'This customer was already merged elsewhere');
    return { counts: existing.counts, blockers: [], preview: '', merged: true };
  }
  const survivor = await crm.getCustomer360(ws, survivorId);
  const duplicate = await crm.getCustomer360(ws, duplicateId);
  ensure(duplicate && survivor, 'Customer unavailable');
  const a = survivor.customer,
    b = duplicate.customer;
  ensure(duplicateFields(a, b).length, 'No matching identifiers');
  const filter = { customerId: duplicateId };
  const [invoices, payments, contracts, proposals, tickets, estimates, credits, activities, entries, boot] = await Promise.all([
    deps.billing.listInvoices(ws, filter),
    deps.payments.listPayments(ws, filter),
    deps.engagement.listContracts(ws, filter),
    deps.engagement.listProposals(ws, filter),
    deps.helpdesk.listTickets(ws, filter),
    deps.billing.listEstimates(ws, filter),
    deps.billing.listCreditNotes(ws, filter),
    deps.sales.list(ws, filter),
    crm.allSalesEntries(ws),
    crm.getPipelineBootstrap(ws),
  ]);
  const linkedDeals = entries
    .filter(e => e.kind === 'deal')
    .map(e => e.deal)
    .filter(d => d.customerId === duplicateId);
  const counts = {
    contacts: duplicate.contacts.length,
    projects: duplicate.projects.length,
    expenses: duplicate.expenses.length,
    vault: duplicate.vaultItems.length,
    invoices: invoices.length,
    payments: payments.length,
    contracts: contracts.length,
    proposals: proposals.length,
    tickets: tickets.length,
    estimates: estimates.length,
    credits: credits.length,
    activities: activities.length,
    leads: boot.leads.filter(l => l.convertedCustomerId === duplicateId).length,
    deals: linkedDeals.length,
  };
  const blockers = Object.entries(counts)
    .filter(([kind, n]) => n && kind !== 'activities' && kind !== 'deals')
    .map(([label]) => 'Review linked ' + label);
  if (await crm.hasPolicies(ws, [survivorId, duplicateId])) blockers.push('Review protected customer records');
  if (entries.some(e => e.kind === 'merge' && (e.duplicateId === survivorId || e.survivorId === duplicateId))) blockers.push('Existing customer aliases');
  if (linkedDeals.some(d => d.projectId || d.proposalId)) blockers.push('Review documents attached to deals');
  if (a.currency !== b.currency) blockers.push('Currency mismatch');
  if (a.taxId && b.taxId && !duplicateFields(a, b).includes('taxId')) blockers.push('Tax identity mismatch');
  if (fields.includes('email') && a.email !== b.email && survivor.contacts.length) blockers.push('Review contact consent before changing email');
  const token = digest({ ws, user: user.id, a, b, fields, counts, related: [...activities, ...linkedDeals].map(r => r.id + ':' + r.version).sort() });
  if (preview) {
    ensure(preview === token && !blockers.length, 'Merge blocked or records changed. Review again.');
    const changes: Partial<CustomerDto> = Object.fromEntries(fields.map(k => [k, b[k]]));
    if (fields.length) ensure(await crm.updateCustomer(ws, a.id, changes), 'Survivor changed');
    ensure(await crm.updateCustomer(ws, b.id, { status: 'inactive' }), 'Duplicate changed');
    await crm.moveCustomerActivities(ws, b.id, a.id);
    for (const deal of linkedDeals)
      await crm.saveSalesEntry(ws, 'deal:' + deal.id, { kind: 'deal', deal: { ...deal, customerId: a.id, version: deal.version + 1 } });
    await crm.saveSalesEntry(ws, key, {
      kind: 'merge',
      duplicateId,
      survivorId,
      fields,
      counts,
      actorId: user.id,
      at: new Date().toISOString(),
      aliases: [b.companyName, b.email, b.phone, b.taxId].filter(Boolean),
    });
  }
  return { counts, blockers, preview: token, merged: !!preview };
}

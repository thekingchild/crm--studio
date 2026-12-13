import { randomUUID } from 'node:crypto';
import { describe, it, expect, vi } from 'vitest';
import {
  defaultRouting,
  forecast,
  leadScore,
  stageDurations,
  duplicateFields,
  type Opportunity,
  type LeadStageDto,
  type CustomerTimelineEvent,
  type SalesActivityDto,
} from '@crm-studio/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { MemoryAuthStore } from './services/auth-store.js';
import { MemoryCrmStore } from './services/crm-store.js';
import { MemoryPmStore } from './services/pm-store.js';
import { MemoryNotificationStore } from './services/notification-store.js';
import { chooseOwner } from './services/sales-rules.js';

async function fixture() {
  const notifications = new MemoryNotificationStore();
  const app = createApp({
    env: loadEnv({ NODE_ENV: 'test', ENCRYPTION_KEY: 'phase-two-test-key-32bytes' }),
    authStore: new MemoryAuthStore(),
    notificationStore: notifications,
  });
  const setup = await app.request('/api/v1/auth/setup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      adminName: 'Test Owner',
      adminEmail: 'owner@example.test',
      password: 'StrongPassword1!',
      timezone: 'UTC',
      defaultCurrency: 'NGN',
      workspaceName: 'Test Studio',
    }),
  });
  const { user, workspace } = await setup.json();
  function client(cookie: string) {
    return async (path: string, body?: unknown, method = body ? 'POST' : 'GET', expected?: number, key?: string) => {
      const response = await app.request('/api/v1/' + path, {
        method,
        headers: { cookie, 'content-type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) },
        body: JSON.stringify(body),
      });
      const result = await response.json();
      expect(expected ? response.status === expected : response.ok, path + ' ' + response.status + ' ' + JSON.stringify(result).slice(0, 180)).toBe(true);
      return result;
    };
  }
  const request = client(setup.headers.get('set-cookie')!.split(';')[0]!);
  const boot = await request('leads/pipeline');
  const leadBody = { name: 'First lead', stageId: boot.stages[0].id, pipelineId: boot.pipeline.id };
  async function member() {
    const email = 'member@example.test';
    const { roles } = await request('roles');
    const { temporaryPassword } = await request('members/invite', {
      email,
      name: 'Staff Member',
      roleId: roles.find((r: { key: string }) => r.key === 'member').id,
    });
    const login = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: temporaryPassword }),
    });
    return { staff: client(login.headers.get('set-cookie')!.split(';')[0]!), id: (await login.json()).user.id };
  }
  return { notifications, request, user, workspace, boot, leadBody, member };
}

describe('Phase 2 sales workflows', () => {
  it('reschedules only the current owner, closes reminders and preserves activity history across concurrent conversion retries', async () => {
    const { request, user, leadBody, member } = await fixture();
    const { staff, id } = await member();
    const { lead } = await request('leads', leadBody);
    const input = {
      title: 'Meet client',
      kind: 'meeting',
      ownerId: user.id,
      timezone: 'Africa/Lagos',
      dueAt: '2025-01-01T00:00:00.000Z',
      status: 'open',
      reminderMinutes: 15,
      outcome: '',
    };
    const target = { leadId: lead.id, customerId: null };
    await request('sales/activities', { ...input, ...target, timezone: 'Invalid/Zone' }, 'POST', 400);
    await request('sales/activities', { ...input, ...target, ownerId: randomUUID() }, 'POST', 409);
    const { id: activity } = await request('sales/activities', { ...input, ...target });
    const reminders = 'sales/activities?queue=reminders';
    expect((await request(reminders)).activities).toHaveLength(1);
    const path = 'sales/activities/' + activity;
    await request(path, { ...input, version: 1, dueAt: '2099-12-01T00:00:00.000Z' }, 'PATCH');
    expect((await request(reminders)).activities).toHaveLength(0);
    await request(path, { ...input, version: 2, ownerId: id }, 'PATCH');
    await request(path, { ...input, version: 2 }, 'PATCH', 409);
    expect((await request(reminders)).activities).toHaveLength(0);
    expect((await staff(reminders)).activities[0].id).toBe(activity);
    await staff(path, { ...input, version: 3, status: 'completed', ownerId: id, outcome: 'Approved' }, 'PATCH');
    expect((await staff(reminders)).activities).toHaveLength(0);
    const converted = await Promise.all([1, 2].map(() => request('leads/' + lead.id + '/convert', { createProject: true })));
    expect(converted[0].customer.id).toBe(converted[1].customer.id);
    expect(converted[0].projectId).toBe(converted[1].projectId);
    expect((await request('customers')).customers).toHaveLength(1);
    const customerId = converted[0].customer.id;
    const items: SalesActivityDto[] = (await request('sales/activities?customerId=' + customerId)).activities;
    expect(items[0]?.outcome).toBe('Approved');
    expect((await request('sales/timeline/' + customerId + '?actor=' + id)).total).toBe(1);
    const cancelled = await request('sales/activities', { ...input, customerId, leadId: null });
    await request('sales/activities/' + cancelled.id, { ...input, status: 'cancelled', version: 1 }, 'PATCH');
    expect((await request(reminders)).activities).toHaveLength(0);
  });
  it('orders timestamp ties, deduplicates delivery retries, and removes restricted finance data before pagination', async () => {
    const { request, member, notifications } = await fixture();
    const { staff } = await member();
    const { customer } = await request('customers', { companyName: 'Client' });
    const { invoice } = await request('invoices', {
      customerId: customer.id,
      status: 'sent',
      currency: 'NGN',
      items: [{ name: 'Services', quantity: 1, unit: 'day', unitPriceMinor: 25000 }],
    });
    await request('payments/manual', { invoiceId: invoice.id, method: 'cash', amountMinor: 25000, reference: 'QA-receipt' });
    const log = {
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      channel: 'email',
      provider: 'smtp',
      providerMessageId: 'test-id',
      eventType: 'invoice.sent',
      documentType: 'invoice',
      documentId: randomUUID(),
      status: 'sent',
      bodyPreview: 'Private text',
    };
    vi.spyOn(notifications, 'listDeliveryLogs').mockResolvedValue([
      { ...log, id: 'a' },
      { ...log, id: 'b' },
      { ...log, id: 'c', providerMessageId: null },
    ] as Awaited<ReturnType<typeof notifications.listDeliveryLogs>>);
    const path = 'sales/timeline/' + customer.id;
    const timeline = await request(path);
    expect(timeline.total).toBe(4);
    expect(JSON.stringify(timeline)).not.toContain('Private text');
    const pages = await Promise.all([1, 2].map(page => request(path + '?kind=communication&from=2026-01-01&to=2026-01-01&size=1&page=' + page)));
    expect(pages[0].total).toBe(2);
    expect(pages[0].events[0].id).not.toBe(pages[1].events[0].id);
    expect(timeline.events.map((r: CustomerTimelineEvent) => r.kind)).toContain('payment');
    expect(await staff(path)).toMatchObject({ total: 0, events: [], actors: [] });
    await staff('sales/timeline/' + randomUUID(), undefined, 'GET', 404);
  });
  it('requires explicit stage mapping, keeps forms routed and rejects stale edits, cross-pipeline patches and unsafe archives', async () => {
    const { request, boot, leadBody } = await fixture();
    const { lead } = await request('leads', leadBody);
    const { form } = await request('web-to-lead-forms', { name: 'Website', pipelineId: boot.pipeline.id, defaultStageId: lead.stageId });
    const { id } = await request('sales/pipelines', { name: 'Renewals' });
    const next = await request('leads/pipeline');
    const stages = next.stages.filter((s: LeadStageDto) => s.pipelineId === id);
    expect(next.leads[0].id).toBe(lead.id);
    await request('leads/' + lead.id, { stageId: stages[0].id }, 'PATCH', 404);
    const edit = { ...boot.pipelines[0], stages: boot.stages.slice(1), replacements: {} };
    await request('sales/pipelines', edit, 'PUT', 409);
    const update = { ...edit, replacements: { [lead.stageId]: boot.stages[1].id } };
    await Promise.all([request('sales/pipelines', update, 'PUT'), request('sales/pipelines', update, 'PUT', 409)]);
    const current = await request('leads/pipeline');
    expect(current.forms[0].defaultStageId).toBe(boot.stages[1].id);
    const submitted = await request('public/forms/' + form.publicToken + '/submit', { name: 'New client', email: 'test@example.org' });
    expect(submitted.lead.stageId).toBe(boot.stages[1].id);
    await request('sales/move', { id: lead.id, fromStageId: boot.stages[1].id, stageId: stages[0].id, pipelineId: id });
    await request('sales/pipelines', { id, version: 1, archived: true, name: 'Renewals', stages, replacements: {} }, 'PUT', 409);
  });
  it('independently qualifies, loses and reopens deals, and reconciles mixed currencies, target zero and UTC boundaries', async () => {
    const { request, user, boot, member } = await fixture();
    const { staff } = await member();
    const { customer } = await request('customers', { companyName: 'Sample' });
    const data = {
      customerId: customer.id,
      leadId: null,
      projectId: null,
      proposalId: null,
      name: 'Contract',
      stageId: boot.stages[0].id,
      expectedClose: '2026-02-01',
      valueMinor: 10001,
      currency: 'NGN',
      ownerId: user.id,
    };
    const { deal } = await request('sales/deals', data);
    await request('sales/deals', { ...data, name: 'Another' });
    const path = 'sales/deals/' + deal.id;
    await request(path, { version: 1, action: 'qualify', stageId: boot.stages[1].id }, 'PATCH');
    await request(path, { version: 2, action: 'lose', stageId: boot.stages[5].id, lossReason: 'Timing' }, 'PATCH');
    const closed = (await request('sales/overview')).deals.find((d: Opportunity) => d.id === deal.id);
    const day = closed.closedAt.slice(0, 10);
    const window = 'range=custom&from=' + day + '&to=' + day;
    const summary = 'dashboard/summary?section=crm&' + window;
    const rows = 'dashboard/records?dashboard=conversion&bucket=' + day.slice(0, 7) + '&' + window;
    expect((await request(summary)).summary.crm.conversion).toEqual([{ month: day.slice(0, 7), won: 0, lost: 1 }]);
    expect((await request(rows)).rows).toMatchObject([{ id: deal.id, status: 'lost' }]);
    expect((await staff(summary)).summary.crm.conversion).toEqual([]);
    expect((await staff(rows)).rows).toEqual([]);
    await request(path, { version: 3, action: 'reopen', stageId: boot.stages[1].id }, 'PATCH');
    expect((await request(summary)).summary.crm.conversion).toEqual([]);
    expect((await request(rows)).rows).toEqual([]);
    const { deals } = await request('sales/overview');
    expect(deals).toHaveLength(2);
    const reopened = deals.find((d: Opportunity) => d.id === deal.id);
    expect(reopened).toMatchObject({ status: 'qualified', lossReason: '', closedAt: null });
    const target = { ownerId: user.id, amountMinor: 0, start: '2026-02-01', period: 'month' as const, currency: 'NGN' };
    await request('sales/targets', target, 'PUT');
    await staff('sales/targets', target, 'PUT', 403);
    expect((await staff('sales/overview')).deals).toHaveLength(0);
    const result = forecast([...deals, { ...reopened, currency: 'USD' }, { ...reopened, expectedClose: '2026-03-01' }], boot.stages, target);
    expect(result).toMatchObject({ open: 20002, weighted: 4000, attainment: null, winRate: null });
    const quarter = forecast(
      [
        { ...reopened, closedAt: '2026-03-31T23:59:59Z', status: 'won' },
        { ...reopened, closedAt: '2026-01-01T00:00:00Z', status: 'lost' },
        { ...reopened, closedAt: '2026-04-01T00:00:00Z', status: 'won' },
      ],
      boot.stages,
      { ...target, start: '2026-01-01', period: 'quarter', amountMinor: 20002 },
    );
    expect(quarter).toMatchObject({ won: 10001, lost: 10001, winRate: 0.5, attainment: 0.5 });
    expect(
      stageDurations({ ...reopened, history: [{ at: '2026-01-01T00:00:00Z' }, { at: '2026-01-04T00:00:00Z' }] }, Date.parse('2026-01-06T00:00:00Z')).map(
        r => r.days,
      ),
    ).toEqual([3, 2]);
    await request(path, { version: 4, action: 'win', stageId: boot.stages[4].id }, 'PATCH');
    expect((await request('sales/overview')).deals.filter((d: Opportunity) => d.status === 'won')).toHaveLength(1);
  });
  it('serializes automatic routing, respects manual owners, rejects changed previews and deduplicates retries', async () => {
    const { request, member, user, leadBody, boot } = await fixture();
    const { id } = await member();
    const rule = { ...defaultRouting, enabled: true, routes: [{ sourceId: null, members: [user.id, id], teamId: null }] };
    const preview = await request('sales/routing', { rule });
    await request('sales/routing', { rule: { ...rule, enabled: false }, activate: preview.token }, 'POST', 409);
    await request('sales/routing', { rule, activate: preview.token });
    const rows = await Promise.all(['key-1', 'key-2', 'key-1'].map(key => request('leads', leadBody, 'POST', undefined, key)));
    expect(new Set(rows.map(r => r.lead.assignedToId)).size).toBe(2);
    expect(rows[0].lead.id).toBe(rows[2].lead.id);
    expect((await request('leads', { ...leadBody, assignedToId: id })).lead.assignedToId).toBe(id);
    expect((await request('sales/overview')).assignments).toHaveLength(2);
    expect(chooseOwner(rule, {}, null, [], [{ ...user, status: 'inactive' }]).ownerId).toBeNull();
    const updated = { ...rule, weights: { ...rule.weights, email: 60 }, routes: [{ sourceId: boot.sources[0].id, teamId: null, members: [id] }] };
    const next = await request('sales/routing', { rule: updated });
    await request('sales/routing', { rule: updated, activate: next.token });
    const { form } = await request('web-to-lead-forms', {
      name: 'New routing',
      pipelineId: boot.pipeline.id,
      defaultStageId: leadBody.stageId,
      defaultSourceId: boot.sources[0].id,
    });
    const submit = 'public/forms/' + form.publicToken + '/submit';
    const input = { name: 'Form lead', email: 'form@example.test' };
    const [first, retry] = await Promise.all([1, 2].map(() => request(submit, input, 'POST', 201, 'form-retry')));
    expect(first.lead.id).toBe(retry.lead.id);
    expect(first.lead.assignedToId).toBe(id);
    expect(leadScore(first.lead, updated)).toEqual({ score: 60, reasons: [{ field: 'email', points: 60 }] });
    await request(submit, { ...input, name: 'Different' }, 'POST', 409, 'form-retry');
    expect((await request('leads/pipeline')).forms[0].submissionCount).toBe(1);
    const traces = (await request('sales/overview')).assignments;
    expect(traces.filter((a: { revision: number }) => a.revision === 2)).toHaveLength(1);
    expect(traces.filter((a: { revision: number }) => a.revision === 1)).toHaveLength(2);
  });
  it('merges only reviewed matching profiles, preserves aliases and rolls back interrupted writes', async () => {
    const { request, member } = await fixture();
    const { staff } = await member();
    const { customer: a } = await request('customers', { companyName: 'Firm Ltd', phone: '+234 800 100 0000' });
    const { customer: b } = await request('customers', { companyName: 'FIRM LTD.', phone: '002348001000000', website: 'https://example.test' });
    expect(duplicateFields(a, b)).toEqual(['phone', 'companyName']);
    const data = { survivorId: a.id, duplicateId: b.id, fields: ['website'] };
    await staff('sales/merge', data, 'POST', 403);
    const { id: activityId } = await request('sales/activities', {
      leadId: null,
      customerId: b.id,
      kind: 'call',
      title: 'Preserve this call',
      status: 'open',
      dueAt: new Date().toISOString(),
      timezone: 'UTC',
      ownerId: null,
      reminderMinutes: null,
      outcome: '',
    });
    const { preview, counts } = await request('sales/merge', data);
    expect(counts.activities).toBe(1);
    await request('sales/merge', { ...data, fields: [], preview }, 'POST', 409);
    for (const _ of [1, 2]) expect((await request('sales/merge', { ...data, preview })).merged).toBe(true);
    expect((await request('customers')).customers).toHaveLength(1);
    expect((await request('customers/' + a.id)).customer.website).toBe(b.website);
    expect((await request('sales/overview')).aliases).toHaveLength(1);
    expect((await request('sales/activities?customerId=' + a.id)).activities[0].id).toBe(activityId);
    await request('customers/' + b.id, { status: 'active' }, 'PATCH', 409);
    const imported = await request('data/import/customers', {
      dryRun: true,
      csvText: 'Company Name,Phone\nFirm Ltd,+2348001000000',
      mapping: { companyName: 'Company Name', phone: 'Phone' },
    });
    expect(imported.matches.length).toBeGreaterThan(0);
    const crm = new MemoryCrmStore(new MemoryPmStore(), 'test');
    await expect(
      crm.salesTransaction('ws', async tx => {
        await tx.createPipeline('ws', 'Interrupted');
        throw Error('Interrupted');
      }),
    ).rejects.toThrow('Interrupted');
    expect((await crm.getPipelineBootstrap('ws')).pipelines).toHaveLength(1);
  });
  it('keeps customer portal identities, consent and posted balances intact when review blocks a merge', async () => {
    const { request } = await fixture();
    const { customer: a } = await request('customers', { companyName: 'Protected' });
    const { customer: b } = await request('customers', { companyName: 'PROTECTED.' });
    const { contact } = await request('customers/' + b.id + '/contacts', { firstName: 'Client', email: 'protected@example.test', emailOptIn: false });
    await request('contacts/' + contact.id + '/portal', { portalEnabled: true, password: 'StrongPassword1!', permissions: { invoices: true } }, 'PUT');
    const { invoice } = await request('invoices', {
      customerId: b.id,
      status: 'sent',
      currency: 'NGN',
      items: [{ name: 'Service', quantity: 1, unit: 'day', unitPriceMinor: 25000 }],
    });
    const input = { survivorId: a.id, duplicateId: b.id, fields: [] };
    const review = await request('sales/merge', input);
    expect(review.counts).toMatchObject({ contacts: 1, invoices: 1 });
    await request('sales/merge', { ...input, preview: review.preview }, 'POST', 409);
    expect((await request('customers/' + a.id)).contacts).toHaveLength(0);
    expect((await request('customers/' + b.id)).contacts[0]).toMatchObject({ id: contact.id, emailOptIn: false, portalEnabled: true });
    expect((await request('invoices/' + invoice.id)).invoice).toMatchObject({ customerId: b.id, balanceDueMinor: invoice.balanceDueMinor });
  });
  it('protects private views and limits partial retries to unchanged selected records', async () => {
    const { request, member } = await fixture();
    const { staff } = await member();
    const view = { entity: 'customers', name: 'My list', scope: 'personal', search: '', status: '', sort: 'name', columns: ['status'] };
    await request('sales/views', view);
    const layout = { version: 1, widths: { name: 212, status: 120 }, sortBy: 'status', sortDir: 'desc' };
    await request('sales/views', { ...view, scope: 'team', layout, columns: ['status', 'email'] });
    expect((await staff('sales/overview')).views).toMatchObject([{ layout, columns: ['status', 'email'] }]);
    await staff('sales/views', { ...view, scope: 'team', layout }, 'POST', 403);
    await request('sales/views', { ...view, layout: { ...layout, widths: { notes: 180 } } }, 'POST', 400);
    await request('sales/views', { ...view, layout: { ...layout, version: 2 } }, 'POST', 400);
    const ids = await Promise.all(
      ['First', 'Second'].map(async (companyName, i) => (await request('customers', { companyName, code: i ? 'A01' : 'Z01' })).customer.id),
    );
    expect((await request('customers?sortBy=code&sortDir=asc&pageSize=1')).customers).toMatchObject([{ id: ids[1] }]);
    const change = { entity: 'customers', ids, action: { kind: 'status', status: 'inactive' } };
    await staff('sales/bulk', change, 'POST', 403);
    const { results } = await request('sales/bulk', change);
    await request('customers/' + ids[0], { companyName: 'Edited' }, 'PATCH');
    const { customer } = await request('customers', { companyName: 'Added later' });
    const preview = Object.fromEntries(results.map((r: { id: string; token: string }) => [r.id, r.token]));
    const updated = await request('sales/bulk', { ...change, ids: [...ids, customer.id], preview });
    expect(updated.results.map((r: { result: string }) => r.result)).toEqual(['stale', 'updated', 'stale']);
    expect((await request('customers?status=active')).customers).toHaveLength(2);
    const retry = await request('sales/bulk', { ...change, ids: [ids[0]] });
    expect((await request('sales/bulk', { ...change, ids: [ids[0]], preview: { [ids[0]]: retry.results[0].token } })).results[0].result).toBe('updated');
  });
});

import { MemoryPlatformStore } from './services/platform-store.js';
import { WebhookDispatcher } from './services/webhook-dispatcher.js';
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { type ConversationThread, type AutomationRuleDto, type Workflow } from '@crm-studio/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { MemoryNotificationStore } from './services/notification-store.js';
import { AutomationService, MemoryAutomationStore } from './services/automation-service.js';
import { MemoryPmStore } from './services/pm-store.js';

async function setup() {
  const logs = new MemoryNotificationStore();
  const app = createApp({ env: loadEnv({ NODE_ENV: 'test' }), notificationStore: logs });
  let cookie = '';
  async function call(path: string, body?: unknown, status = 200, token = cookie, method = body ? 'POST' : 'GET') {
    const response = await app.request('/api/v1/' + path, {
      method,
      headers: { 'content-type': 'application/json', cookie: token },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    expect(response.status, path + ' ' + JSON.stringify(data).slice(0, 220)).toBe(status);
    return { data, cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '' };
  }
  const password = 'StrongPassword1!';
  cookie = (
    await call(
      'auth/setup',
      { workspaceName: 'Studio', adminName: 'Test Owner', adminEmail: 'owner@example.test', password, timezone: 'UTC', defaultCurrency: 'NGN' },
      201,
    )
  ).cookie;
  const { workspace, user } = (await call('auth/me')).data;
  const { customer } = (await call('customers', { companyName: 'Example', currency: 'NGN' }, 201)).data;
  const { role } = (await call('roles', { name: 'Inbox reader', permissions: ['tickets:read'] }, 201)).data;
  const email = 'agent@example.test';
  const { temporaryPassword } = (await call('members/invite', { name: 'Reader', email, roleId: role.id }, 201)).data;
  const reader = (await call('auth/login', { email, password: temporaryPassword }, 200, '')).cookie;
  const readerId = (await call('auth/me', undefined, 200, reader)).data.user.id;
  return { call, customer, workspace, user, reader, readerId, logs, password };
}

it('projects customer messages without replay, resolves ambiguous contacts, orders receipts and fences stale assignments', async () => {
  const { call, logs, customer, workspace, user, reader, readerId } = await setup();
  const phone = '+234 803 555 1234';
  const contacts = [];
  for (const firstName of ['Alice', 'Sam']) {
    contacts.push(
      (await call('customers/' + customer.id + '/contacts', { firstName, lastName: 'Case', email: firstName + '@example.test', phone }, 201)).data.contact,
    );
  }
  const base = {
    workspaceId: workspace.id,
    customerId: customer.id,
    channel: 'whatsapp' as const,
    provider: 'fixture',
    eventType: 'invoice.sent' as const,
    recipient: phone.replaceAll(' ', ''),
    subject: 'Invoice',
    bodyPreview: 'Statement ready',
    metadataJson: { secret: 'metadata-only' },
    payloadJson: { secret: 'payload-only' },
  };
  const { dto } = await logs.createDeliveryLog(base);
  await logs.updateDeliveryLog(workspace.id, dto.id, { status: 'read', providerMessageId: 'remote-1', readAt: new Date(Date.now() + 3000) });
  await logs.updateDeliveryLog(workspace.id, dto.id, { status: 'delivered', deliveredAt: new Date(Date.now() + 2000), sentAt: new Date(Date.now() + 1000) });
  await logs.createDeliveryLog({ ...base, eventType: 'auth.password_reset', bodyPreview: 'auth-only' });
  await logs.createDeliveryLog({ ...base, workspaceId: randomUUID(), bodyPreview: 'other workspace' });
  const list = async (): Promise<ConversationThread[]> => (await call('conversations')).data.threads;
  expect((await call('conversations', undefined, 200, reader)).data.threads).toEqual([]);
  const [thread] = await list();
  expect(thread!.contactId).toBeNull();
  expect(thread!.candidates).toHaveLength(2);
  expect(thread!.messages).toHaveLength(1);
  expect(thread!.messages[0]?.providerMessageId).toBe('remote-1');
  expect(thread!.messages[0]?.delivery?.map(event => event.status)).toEqual(['created', 'sent', 'delivered', 'read']);
  expect(JSON.stringify(await list())).not.toMatch(/metadata-only|payload-only|auth-only|other workspace/);
  const patch = (body: unknown, status = 200, token?: string) => call('conversations/' + thread!.id, body, status, token, 'PATCH');
  await patch({ revision: 0, assignedToId: user.id }, 403, reader);
  await patch({ revision: 0, contactId: randomUUID() }, 400);
  await patch({ revision: 0, note: { body: 'x', mentions: [randomUUID()] } }, 400);
  const { team } = (await call('teams', { name: 'Accounts' }, 201)).data;
  await patch({ revision: 0, contactId: contacts[1].id, teamId: team.id, assignedToId: user.id });
  await patch({ revision: 1, assignedToId: readerId, status: 'waiting', note: { body: 'Review privately', mentions: [user.id] } });
  await patch({ revision: 1, assignedToId: user.id }, 409);
  expect((await list())[0]).toMatchObject({ revision: 2, contactId: contacts[1].id, teamId: team.id, assignedToId: readerId, status: 'waiting' });
  expect((await logs.listDeliveryLogs(workspace.id)).filter(l => l.eventType === 'invoice.sent')).toHaveLength(1);
});

it('keeps shared inbox notes out of portal, ticket replies and personal notifications', async () => {
  const { call, customer, user, password } = await setup();
  const email = 'client@example.test';
  const { contact } = (await call('customers/' + customer.id + '/contacts', { firstName: 'Alice', lastName: 'Case', email }, 201)).data;
  await call('contacts/' + contact.id + '/portal', { portalEnabled: true, password, permissions: { tickets: true } }, 200, undefined, 'PUT');
  const portal = (await call('portal/auth/login', { email, password })).cookie;
  const { ticket } = (await call('tickets', { customerId: customer.id, subject: 'Account help', description: 'Need assistance' }, 201)).data;
  const [thread] = (await call('conversations')).data.threads;
  await call('automations', { ...workflow, trigger: 'ticket.replied', conditions: [] }, 201);
  await call('tickets/' + ticket.id + '/replies', { body: 'private ticket annotation', isInternal: true }, 201);
  const before = (await call('notifications/inbox')).data;
  await call('conversations/' + thread.id, { revision: 0, note: { body: 'staff-only example', mentions: [user.id] } }, 200, undefined, 'PATCH');
  expect((await call('conversations')).data.threads[0].messages).toContainEqual(
    expect.objectContaining({ kind: 'internal', body: 'staff-only example', mentions: [user.id] }),
  );
  expect((await call('notifications/inbox')).data).toEqual(before);
  const visible = (await call('portal/tickets', undefined, 200, portal)).data;
  expect(visible.tickets[0].id).toBe(ticket.id);
  expect(JSON.stringify(visible)).not.toMatch(/staff-only example|private ticket annotation/);
  expect((await call('automations/runs')).data.runs).toEqual([]);
  expect(JSON.stringify((await call('tickets')).data)).not.toContain('staff-only example');
  await call('conversations', undefined, 401, portal);
});

const workflow: Workflow = {
  name: 'Urgent queue',
  description: '',
  trigger: 'ticket.created',
  conditionLogic: 'all',
  conditions: [{ field: 'priority', operator: 'equals', value: 'urgent' }],
  actions: [{ type: 'notify_staff', config: { title: 'Hello {{ticket_number}}' } }],
};
it('simulates all actions without side effects, gates access, isolates drafts and restores previous definitions', async () => {
  const { call, reader, logs, workspace, customer } = await setup();
  const draft: AutomationRuleDto = (await call('automations/drafts', workflow, 201)).data.rule;
  const versions = 'automations/' + draft.id + '/versions';
  const publish = { action: 'publish', revision: 0 };
  await call(versions, publish, 403, reader);
  expect(draft).toMatchObject({ version: 0, isActive: false });
  await call('automations/' + draft.id + '/test', {}, 404);
  const { ticket } = (await call('tickets', { customerId: customer.id, subject: 'Help me', priority: 'urgent', description: 'Account help' }, 201)).data;
  const before = (await call('notifications/inbox')).data;
  const samplePayload = { ticketId: ticket.id, priority: 'urgent', ticketNumber: 'ABC', email: 'client@example.test', phone: '+1234' };
  const sample = {
    workflow: {
      ...workflow,
      actions: [
        ...workflow.actions,
        { type: 'send_email', config: { body: 'Ticket {{ticketNumber}}' } },
        { type: 'send_whatsapp' },
        { type: 'update_ticket', config: { status: 'closed' } },
        { type: 'create_task' },
        { type: 'trigger_webhook' },
      ],
    },
    samplePayload,
  };
  await call('automations/simulate', sample, 403, reader);
  const preview = (await call('automations/simulate', sample)).data;
  expect(preview.matched).toBe(true);
  expect(preview.actions).toHaveLength(6);
  expect(preview.actions[0]).toMatchObject({ recipients: ['Test Owner <owner@example.test>'], preview: { title: 'Hello ABC' } });
  expect(preview.actions[1]).toMatchObject({ recipients: ['client@example.test'], preview: { body: 'Ticket ABC' } });
  expect(preview.actions[2].recipients).toEqual(['+1234']);
  const miss = (await call('automations/simulate', { workflow, samplePayload: { priority: 'low' } })).data;
  expect(miss.results[0].passed).toBe(false);
  expect(miss.actions[0].skip).toBeTruthy();
  expect((await call('notifications/inbox')).data).toEqual(before);
  expect((await call('tickets')).data.tickets[0].status).toBe('open');
  expect((await logs.listDeliveryLogs(workspace.id)).filter(l => l.eventType === 'custom')).toEqual([]);
  expect((await call('automations/runs')).data.runs).toEqual([]);
  expect((await call(versions, publish)).data.rule).toMatchObject({ isActive: true, version: 1, draft: null });
  await call(versions, publish, 409);
  const next = { ...workflow, name: 'Escalate' };
  expect((await call(versions, { action: 'draft', revision: 1, workflow: next })).data.rule).toMatchObject({ name: workflow.name, draft: next });
  await call(versions, { action: 'publish', revision: 2 });
  const restored = (await call(versions, { action: 'rollback', version: 1, revision: 3 })).data.rule;
  expect(restored).toMatchObject({
    version: 3,
    name: workflow.name,
    history: [
      { version: 1, workflow },
      { version: 2, workflow: next },
    ],
  });
});

it('pins an in-flight run to its legacy definition across publication', async () => {
  const pm = new MemoryPmStore();
  const store = new MemoryAutomationStore();
  const service = new AutomationService(store, { pmStore: pm });
  const rule = await service.createRule('ws', workflow);
  const waiting = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const get = pm.getBootstrap.bind(pm);
  vi.spyOn(pm, 'getBootstrap').mockImplementationOnce(async (...args) => {
    waiting.resolve();
    await release.promise;
    return get(...args);
  });
  const dispatch = service.dispatch('ws', workflow.trigger, { priority: 'urgent' });
  await waiting.promise;
  const updated = await service.updateRule('ws', rule.id, { name: 'Revised', actions: [...workflow.actions, ...workflow.actions] });
  release.resolve();
  expect(updated?.history[0]?.workflow).toEqual(workflow);
  expect(await dispatch).toMatchObject([{ ruleName: workflow.name, ruleVersion: 1, actionsExecuted: 1 }]);
  expect(await service.dispatch('ws', workflow.trigger, { priority: 'urgent' })).toMatchObject([{ ruleName: 'Revised', ruleVersion: 2, actionsExecuted: 2 }]);
  expect(await service.listRuns('ws')).toHaveLength(2);
  expect(await service.getRule('other', rule.id)).toBeNull();
});

it('previews only active webhook subscriber names and does not dispatch or create tasks', async () => {
  const pmStore = new MemoryPmStore();
  const platform = new MemoryPlatformStore();
  const webhookDispatcher = new WebhookDispatcher(platform);
  const endpoint = { name: 'Support desk', events: ['ticket.created' as const], url: 'https://example.test/private' };
  const { signingSecret } = await platform.createWebhookEndpoint('workspace', null, endpoint);
  await platform.createWebhookEndpoint('workspace', null, { ...endpoint, name: 'Paused', isActive: false });
  await platform.createWebhookEndpoint('elsewhere', null, { ...endpoint, name: 'Other workspace' });
  const service = new AutomationService(new MemoryAutomationStore(), { pmStore, webhookDispatcher });
  const emit = vi.spyOn(webhookDispatcher, 'emit');
  const create = vi.spyOn(pmStore, 'createTask');
  const preview = await service.simulate(
    'workspace',
    {
      ...workflow,
      actions: [
        { type: 'trigger_webhook', config: {} },
        { type: 'create_task', config: {} },
      ],
    },
    { priority: 'urgent' },
  );
  expect(preview.actions[0]?.recipients).toEqual(['Support desk']);
  expect(JSON.stringify(preview)).not.toContain(signingSecret);
  expect(JSON.stringify(preview)).not.toContain(endpoint.url);
  expect(emit).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
  expect(await platform.listWebhookDeliveries('workspace')).toEqual([]);
});

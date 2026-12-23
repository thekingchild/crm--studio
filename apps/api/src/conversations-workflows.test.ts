import { MemoryPlatformStore } from './services/platform-store.js';
import { WebhookDispatcher } from './services/webhook-dispatcher.js';
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { AUTOMATION_PRESETS, ALL_GROUP, type ConversationThread, type AutomationRuleDto, type Workflow } from '@crm-studio/shared';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { MemoryNotificationStore } from './services/notification-store.js';
import { AutomationService, MemoryAutomationStore } from './services/automation-service.js';
import { MemoryPmStore } from './services/pm-store.js';

import { EmailTransportRegistry, type EmailSendRequest } from './services/email-providers.js';
async function setup() {
  const send = vi.fn(async (_config: unknown, _request: EmailSendRequest) => ({ provider: 'smtp' as const, messageId: '<reply@example.test>' }));
  const emailTransports = new EmailTransportRegistry({ smtp: { provider: 'smtp', send } });
  const logs = new MemoryNotificationStore();
  const app = createApp({ env: loadEnv({ NODE_ENV: 'test' }), notificationStore: logs, emailTransports });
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
  return { call, customer, workspace, user, reader, readerId, logs, password, send };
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

it('sends only the public reply, enforces consent and deduplicates retries', async () => {
  const { call, logs, workspace, customer, reader, send } = await setup();
  await logs.upsertEmailConfig(workspace.id, {
    provider: 'smtp',
    enabled: true,
    authMailApproved: false,
    fromName: 'Studio',
    fromEmail: 'support@example.test',
    replyTo: '',
    smtpHost: '93.184.216.34',
    smtpPort: 465,
    smtpSecure: true,
    smtpUser: '',
    smtpPassEnc: null,
    apiKeyEnc: null,
    sesRegion: '',
    sesAccessKeyId: '',
    sesSecretAccessKeyEnc: null,
  });
  for (const emailOptIn of [true, false]) {
    const recipient = String(emailOptIn) + '@example.test';
    const { contact } = (await call('customers/' + customer.id + '/contacts', { firstName: 'Test', lastName: 'User', email: recipient, emailOptIn }, 201)).data;
    await logs.createDeliveryLog({
      workspaceId: workspace.id,
      customerId: customer.id,
      contactId: contact.id,
      channel: 'email',
      provider: 'smtp',
      eventType: 'invoice.sent',
      recipient,
      subject: 'Invoice',
      bodyPreview: 'Previous message',
    });
    const thread = (await call('conversations')).data.threads.find((t: ConversationThread) => t.replyEmail === recipient);
    const path = 'conversations/' + thread.id;
    await call(path, { revision: 0, note: { body: 'Private note' } }, 200, undefined, 'PATCH');
    const body = { requestId: randomUUID(), body: 'Public <one>' };
    await call(path + '/email', body, 403, reader);
    if (!emailOptIn) {
      await call(path + '/email', body, 409);
      continue;
    }
    for (let i = 0; i < 2; i++) expect((await call(path + '/email', body)).data.status).toBe('sent');
  }
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]?.[1]).toMatchObject({ to: 'true@example.test', text: 'Public <one>', subject: expect.stringContaining('[crm:') });
  expect(send.mock.calls[0]?.[1].html).not.toMatch(/Private note|<one>/);
});
it('starts published timed rules from ticket events and restricts review and cancellation', async () => {
  const { call, reader, customer } = await setup();
  const draft = (
    await call(
      'automations/drafts',
      {
        ...workflow,
        conditions: [],
        timing: { timezone: 'Africa/Lagos', opens: 0, closes: 24, days: [1, 2] },
        actions: [{ ...workflow.actions[0], delayMinutes: 5 }],
      },
      201,
    )
  ).data.rule;
  await call('automations/' + draft.id + '/versions', { action: 'publish', revision: 0 });
  await call('tickets', { customerId: customer.id, subject: 'Follow up', description: 'Testing wait' }, 201);
  const list = 'automations/executions';
  await call(list, undefined, 403, reader);
  const [run] = (await call(list)).data.executions;
  expect(run).toMatchObject({ state: 'waiting', version: 1, revision: 0 });
  await call(list + '/' + run.id + '/cancel', { revision: 0 });
  await call(list + '/' + run.id + '/cancel', { revision: 0 }, 409);
  expect((await call(list)).data.executions[0].state).toBe('cancelled');
});

it('converts each record once, preserves the assignee and never copies private notes to the ticket', async () => {
  const { call, logs, customer, workspace, reader, user } = await setup();
  const { project } = (await call('projects', { name: 'Delivery', key: 'DLV' }, 201)).data;
  const { dto } = await logs.createDeliveryLog({
    workspaceId: workspace.id,
    customerId: customer.id,
    channel: 'email',
    provider: 'smtp',
    eventType: 'invoice.sent',
    recipient: 'one@example.test',
    subject: 'Plan revisions',
    bodyPreview: 'Public preview',
  });
  const thread = async () => ((await call('conversations')).data.threads as ConversationThread[]).find(t => t.messages.some(m => m.id === dto.id))!;
  const t = await thread();
  const path = 'conversations/' + t.id;
  await call(path, { revision: 0, assignedToId: user.id, note: { body: 'Private detail' } }, 200, undefined, 'PATCH');
  await call(path + '/convert', { kind: 'lead', messageId: dto.id, revision: 1 }, 403, reader);
  const note = (await thread()).messages.find(m => m.kind === 'internal')!;
  await call(path + '/convert', { kind: 'ticket', messageId: note.id, revision: 1 }, 409);
  for (const kind of ['lead', 'task', 'ticket']) {
    const input = { kind, revision: (await thread()).revision, messageId: dto.id, projectId: project.id };
    const [a, b] = await Promise.all([call(path + '/convert', input), call(path + '/convert', input)]);
    expect(a.data.link).toEqual(b.data.link);
    expect(a.data.link).toMatchObject({ kind, messageId: dto.id, assignedToId: user.id });
  }
  expect((await thread()).links).toHaveLength(3);
  const { tickets } = (await call('tickets')).data;
  expect(tickets).toHaveLength(1);
  expect(tickets[0].assignedToId).toBe(user.id);
  expect(JSON.stringify(tickets)).not.toContain('Private detail');
  expect((await thread()).messages).toContainEqual(expect.objectContaining({ body: 'Private detail' }));
});
it('protects policy versions and refuses self-approval at publication or legacy execution', async () => {
  const { call, reader, user } = await setup();
  const path = 'automations/review-policies';
  const input = { name: 'Ticket follow-up', reviewerId: user.id, version: 0, onReject: 'cancel', timeoutHours: 2 };
  await call(path, input, 403, reader);
  const { policy } = (await call(path, input, 201)).data;
  const guarded = {
    ...workflow,
    timing: { timezone: 'UTC', opens: 0, closes: 24, days: [1] },
    actions: [{ ...workflow.actions[0], approval: { policyId: policy.id, version: 1, request: 'Review' } }],
  };
  await call('automations', { ...guarded, timing: null }, 400);
  const { rule } = (await call('automations/drafts', guarded, 201)).data;
  await call('automations/' + rule.id + '/versions', { action: 'publish', revision: 0 }, 409);
  const edit = { ...input, version: 1, id: policy.id };
  await call(path, edit, 201);
  await call(path, edit, 409);
  expect((await call(path)).data.policies).toHaveLength(1);
});

it('restores a private reply without sending mail, scheduling, or exposing it to an inbox reader', async () => {
  const { call, reader, logs, customer, workspace, send } = await setup();
  const recipient = 'case@example.test';
  await logs.createDeliveryLog({
    workspaceId: workspace.id,
    customerId: customer.id,
    channel: 'email',
    provider: 'fixture',
    eventType: 'invoice.sent',
    recipient,
    subject: 'Example',
    bodyPreview: 'Earlier message',
  });
  const [thread] = (await call('conversations')).data.threads;
  const path = 'editor-drafts/email/' + thread.id;
  const data = { version: 1, kind: 'email', recipient, when: '2032-09-01T11:30', body: 'Private reply', later: true };
  const save = (payload: unknown, status = 200) => call(path, { revision: null, data: payload }, status, undefined, 'PUT');
  await save({ ...data, smtpPassword: 'no' }, 400);
  await save({ ...data, recipient: 'other@example.test' }, 404);
  await save(data);
  await call(path, undefined, 403, reader);
  expect((await call(path)).data.draft.data).toEqual(data);
  const list = (await call('conversations')).data.threads;
  expect(list[0].scheduled ?? []).toEqual([]);
  expect(JSON.stringify(list)).not.toContain(data.body);
  expect(send).not.toHaveBeenCalled();
});

it('preserves default membership and resolves saved list filters against current workspace memberships', async () => {
  const { call, reader, customer } = await setup();
  expect(customer.groupIds).toEqual([ALL_GROUP.id]);
  await call('customer-groups', { name: 'all group' }, 400);
  const first = (await call('customer-groups', { name: 'Agency' }, 201)).data.group.id;
  const second = (await call('customer-groups', { name: 'Renewals' }, 201)).data.group.id;
  const patch = (groupIds: string[], status = 200) => call('customers/' + customer.id, { groupIds, email: 'member@example.test' }, status, undefined, 'PATCH');
  await patch([randomUUID()], 409);
  expect((await patch([first, second, first])).data.customer).toMatchObject({ groupIds: [ALL_GROUP.id, first, second], groupId: first });
  await call('customers', { companyName: 'Other', email: 'other@example.test' }, 201);
  expect((await call('customers?groupId=' + second)).data.customers).toHaveLength(1);
  expect((await call('customers?groupId=' + ALL_GROUP.id)).data.customers).toHaveLength(2);
  const path = 'campaigns/lists';
  await call(path, undefined, 403, reader);
  await call(path, { name: 'All Group', audience: {} }, 400);
  await call(path, { name: 'Other workspace', audience: { customerGroupIds: [randomUUID()] } }, 400);
  const list = (await call(path, { name: 'Renewal reminders', audience: { customerGroupIds: [second] } }, 201)).data.list;
  await call(path, { name: 'Another', audience: { customerGroupIds: [first, second] } }, 201);
  const { lists } = (await call(path)).data;
  expect(lists).toHaveLength(3);
  expect(lists[0].name).toBe('All Group');
  const preview = async (index: number) => (await call('campaigns/audience/preview', lists[index].audience)).data.preview.deliverableCount;
  expect(await preview(0)).toBe(2);
  expect(await preview(1)).toBe(1);
  expect(await preview(2)).toBe(1);
  await patch([]);
  expect(await preview(1)).toBe(0);
  expect(await preview(0)).toBe(2);
  await call(path + '/' + ALL_GROUP.id, undefined, 404, undefined, 'DELETE');
  await call(path + '/' + list.id, undefined, 200, undefined, 'DELETE');
  expect((await call(path)).data.lists).toHaveLength(2);
});

it('acknowledges public portal replies using the actual sender, branded content and automatic response headers', async () => {
  const { call, logs, workspace, send, customer, password } = await setup();
  await logs.upsertEmailConfig(workspace.id, {
    provider: 'smtp',
    enabled: true,
    authMailApproved: false,
    fromName: 'Studio',
    fromEmail: 'support@example.test',
    replyTo: '',
    smtpHost: '93.184.216.34',
    smtpPort: 465,
    smtpSecure: true,
    smtpUser: '',
    smtpPassEnc: null,
    apiKeyEnc: null,
    sesRegion: '',
    sesAccessKeyId: '',
    sesSecretAccessKeyEnc: null,
  });

  const email = 'portal@example.test';
  const { contact } = (await call('customers/' + customer.id + '/contacts', { firstName: 'Portal', email }, 201)).data;
  await call('contacts/' + contact.id + '/portal', { portalEnabled: true, password, permissions: { tickets: true } }, 200, undefined, 'PUT');
  const portal = (await call('portal/auth/login', { email, password })).cookie;
  const { ticket } = (await call('tickets', { customerId: customer.id, subject: 'Support inquiry', description: 'Help please' }, 201)).data;
  for (const preset of AUTOMATION_PRESETS.filter(p => p.key.startsWith('acknowledge_'))) await call('automations', preset, 201);
  send.mockClear();
  const path = 'tickets/' + ticket.id + '/replies';
  await call(path, { body: 'Internal note', isInternal: true }, 201);
  expect(send).not.toHaveBeenCalled();
  await call('portal/' + path, { body: 'Another detail' }, 201, portal);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]![1]).toMatchObject({
    to: email,
    subject: '[' + ticket.ticketNumber + '] We received your reply',
    headers: { 'Auto-Submitted': 'auto-replied' },
  });
  expect(send.mock.calls[0]![1].html).toContain('<strong>' + ticket.ticketNumber + '</strong>');
  expect(send.mock.calls[0]![1].html).toContain('Studio');
});

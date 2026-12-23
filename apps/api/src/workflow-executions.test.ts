import { expect, it, vi } from 'vitest';
import { AUTOMATION_PRESETS, workflowSchema, type AutomationAction, type MailReceipt } from '@crm-studio/shared';
import { AutomationService, MemoryAutomationStore } from './services/automation-service.js';
import { MemoryExecutionStore, WorkflowExecutions, localWindow } from './services/workflow-executions.js';

const timing = { timezone: 'UTC', days: [0, 1, 2, 3, 4, 5, 6], opens: 0, closes: 24, stopOnReply: true, stopOnClose: true, holidays: [] as string[], limit: 2 };
const begin = new Date('2026-11-01T05:30:00Z');
const later = (minutes: number) => new Date(begin.getTime() + minutes * 60000);
const email: AutomationAction = { type: 'send_email', config: {}, delayMinutes: 10 };
async function fixture(actions: AutomationAction[], calendar = timing) {
  const mail: MailReceipt[] = [];
  const rules = new MemoryAutomationStore(),
    store = new MemoryExecutionStore(mail);
  const draft = await rules.createRule(
    'w',
    { name: 'Check in', trigger: 'ticket.created', conditions: [{ field: 'priority', operator: 'equals', value: 'high' }], timing: calendar, actions },
    true,
  );
  const rule = (await rules.updateRule('w', draft.id, { action: 'publish', revision: 0 }, 'author'))!;
  const ticket = { id: 'ticket', customerId: 'c', contactEmail: 'a@test.com', status: 'open', replies: [] as object[] };
  const author = { id: 'author', status: 'active', role: { key: 'owner' } };
  const reviewer = { id: 'reviewer', name: 'Manager', role: { key: 'owner' }, status: 'active' };
  const contact = { id: 'p', customerId: 'c', email: 'a@test.com', emailOptIn: true };
  const execute = vi.fn(async () => ({ status: 'sent', id: 'sent-log' }));
  const engine = () =>
    new WorkflowExecutions(store, rules, {
      auth: { listMembers: async () => [author, reviewer] as never },
      crm: { listInboxContacts: async () => [contact] as never },
      helpdesk: { getTicket: async () => ticket as never },
      pm: { getBootstrap: async () => ({}) as never },
      plan: async () => ({ recipients: [contact.email], preview: {}, execute }),
    });
  const start = (priority = 'high') => engine().start('w', rule, { ticketId: ticket.id, priority }, begin);
  const current = async () => (await engine().list('w'))[0];
  return { rules, reviewer, mail, engine, execute, author, contact, ticket, start, current, rule, store };
}

it('pins the else path, resumes after restart and claims each action once across duplicate ticks', async () => {
  const f = await fixture([email, { ...email, branch: 'else' }, { ...email, branch: 'always', delayMinutes: 2 }]);
  expect(await f.start('low')).toBe(true);
  expect(await f.start('low')).toBe(false);
  await f.engine().tick('w', later(9));
  expect(f.execute).not.toHaveBeenCalled();
  await Promise.all([f.engine().tick('w', later(10)), f.engine().tick('w', later(10))]);
  expect(await f.current()).toMatchObject({ state: 'waiting', path: [1, 2], cursor: 1, dueAt: later(12).toISOString() });
  await f.engine().tick('w', later(12));
  expect(f.execute).toHaveBeenCalledTimes(2);
  const done = await f.current();
  expect(done).toMatchObject({ state: 'completed', completed: [done!.id + ':1', done!.id + ':2'] });
  expect(done).not.toHaveProperty('payload');
  expect(await f.engine().list('other')).toEqual([]);
});
it.each(['reply', 'closed', 'permissions', 'consent'])('stops before dispatch on %s', async reason => {
  const f = await fixture([email]);
  await f.start();
  if (reason === 'reply') f.ticket.replies.push({ authorType: 'client', id: 'r', createdAt: later(1).toISOString() });
  if (reason === 'closed') f.ticket.status = 'closed';
  if (reason === 'permissions') f.author.status = 'inactive';
  if (reason === 'consent') f.contact.emailOptIn = false;
  await f.engine().tick('w', later(10));
  expect((await f.current())?.state).toBe('cancelled');
  expect(f.execute).not.toHaveBeenCalled();
});
it.each(['uncertain', 'held', 'interrupted'])('never resends a %s step and requires the latest revision to close', async status => {
  const f = await fixture([email]);
  await f.start();
  f.execute.mockResolvedValue({ status, id: 'log' });
  if (status === 'interrupted') {
    const [run] = await f.store.list('w');
    await f.store.save('w', { ...run!, state: 'running', revision: 1 });
  }
  await f.engine().tick('w', later(10));
  await f.engine().tick('w', later(20));
  const run = (await f.current())!;
  expect(run.state).toBe(status === 'held' ? 'failed' : 'review');
  expect(f.execute).toHaveBeenCalledTimes(status === 'interrupted' ? 0 : 1);
  expect(await f.engine().cancel('w', run.id, 0)).toBe(false);
  expect(await f.engine().cancel('w', run.id, run.revision)).toBe(true);
});
it('honors holidays, local calendar time, the repeated DST hour and recurrence limit', async () => {
  const calendar = { ...timing, timezone: 'America/New_York', recurringAt: '01:30', holidays: ['2026-11-02'] };
  expect(localWindow(begin, calendar).time).toBe('01:30');
  expect(localWindow(later(60), calendar).time).toBe('01:30');
  const f = await fixture([{ type: 'notify_staff', branch: 'always', config: {} }], calendar);
  for (const minutes of [-1, 0, 60, 1500, 2940, 4380]) await f.engine().tick('w', later(minutes));
  expect(f.execute).toHaveBeenCalledTimes(2);
  expect((await f.engine().list('w')).map(r => r.startedAt)).toEqual([later(2940).toISOString(), begin.toISOString()]);
});
it('rejects invalid references, oversized paths and unusable calendars', async () => {
  const { rule } = await fixture([email]);
  for (const actions of [
    Array(21).fill(email),
    [{ type: 'create_task', config: { projectId: 'missing' } }],
    [{ type: 'update_ticket', config: { status: 'bad' } }],
  ]) {
    expect(workflowSchema.safeParse({ ...rule, actions }).success).toBe(false);
  }
  expect(workflowSchema.safeParse({ ...rule, timing: { ...timing, timezone: 'Fake/City' } }).success).toBe(false);
});

it('stops follow-ups on replies to a specific earlier workflow email', async () => {
  const f = await fixture([email, email]);
  await f.engine().start('w', f.rule, { priority: 'high', eventId: 'event' }, begin);
  await f.engine().tick('w', later(10));
  f.mail.push({
    workspaceId: 'w',
    id: 'reply',
    logId: 'sent-log',
    messageId: '<reply@test>',
    ticketId: null,
    event: 'email.reply',
    sender: f.contact.email,
    receivedAt: later(11),
    body: 'OK',
    subject: 'Re: Test',
    files: [],
  });
  await f.engine().tick('w', later(20));
  expect(f.execute).toHaveBeenCalledTimes(1);
  expect(await f.current()).toMatchObject({ state: 'cancelled', reason: 'Customer replied' });
});

it('consumes a mailbox event once across concurrent scans and stops after the next customer reply', async () => {
  const f = await fixture([{ ...email, branch: 'always' }]);
  const receivedAt = new Date(Date.parse(f.rule.publishedAt!) + 1000);
  f.mail.push({
    workspaceId: 'w',
    id: 'receipt',
    messageId: '<event@test>',
    ticketId: f.ticket.id,
    logId: null,
    event: 'ticket.created',
    sender: f.contact.email,
    receivedAt,
    body: '',
    subject: 'Help',
    files: [],
  });
  await Promise.all([f.engine().tick('w', receivedAt), f.engine().tick('w', receivedAt)]);
  expect(await f.store.pending('w')).toHaveLength(0);
  expect(await f.engine().list('w')).toHaveLength(1);
  expect(await f.current()).toMatchObject({ state: 'waiting', startedAt: receivedAt.toISOString() });
  f.ticket.replies.push({ authorType: 'client', id: 'answer', createdAt: new Date(receivedAt.getTime() + 60000).toISOString() });
  await f.engine().tick('w', new Date(receivedAt.getTime() + 600000));
  expect(await f.current()).toMatchObject({ state: 'cancelled', reason: 'Customer replied' });
  expect(f.execute).not.toHaveBeenCalled();
});

async function gated(onReject: 'cancel' | 'skip' = 'cancel') {
  const f = await fixture([email]);
  const policy = (await f.engine().setPolicy('w', 'author', { name: 'Review customer reply', reviewerId: 'reviewer', version: 0, onReject, timeoutHours: 1 }))!;
  const actions = [{ ...email, approval: { policyId: policy.id, version: 1, request: 'Check follow-up' } }];
  const rule = { ...f.rule, actions };
  await f.engine().start('w', rule, { priority: 'high', ticketId: f.ticket.id }, begin);
  await f.engine().tick('w', later(10));
  const pending = (await f.current())!;
  expect(pending).toMatchObject({
    state: 'approval',
    cursor: 0,
    reviews: [{ request: 'Check follow-up', expiresAt: later(70).toISOString(), policy, recipients: [f.contact.email] }],
  });
  const decide = (minutes = 12, actor = 'reviewer', decision: 'approve' | 'reject' = 'approve') =>
    f
      .engine()
      .decide('w', pending.id, actor, { requestId: pending.reviews![0]!.id, revision: pending.revision, decision, comment: 'Verified' }, later(minutes));
  return { ...f, decide, policy };
}
it('requires an independent reviewer and resumes once after competing decisions and duplicate ticks', async () => {
  const f = await gated();
  expect(await f.decide(11, 'author')).toBe(403);
  expect((await Promise.all([f.decide(), f.decide()])).sort()).toEqual([200, 409]);
  expect(f.execute).not.toHaveBeenCalled();
  await Promise.all([f.engine().tick('w', later(13)), f.engine().tick('w', later(13))]);
  expect(f.execute).toHaveBeenCalledTimes(1);
  expect(await f.current()).toMatchObject({ state: 'completed', reviews: [{ decision: 'approve', decidedBy: 'reviewer', comment: 'Verified' }] });
  expect(await f.decide()).toBe(409);
});
it.each(['expired', 'clock', 'ticket', 'reviewer', 'author', 'policy', 'after approval', 'recipient'])('cancels an invalid request on %s', async reason => {
  const f = await gated();
  if (reason === 'clock') await f.engine().tick('w', later(70));
  if (reason === 'ticket') f.ticket.status = 'answered';
  if (reason === 'reviewer') f.reviewer.status = 'disabled';
  if (reason === 'author') f.author.status = 'disabled';
  if (reason === 'policy') expect(await f.engine().setPolicy('w', 'author', { ...f.policy, timeoutHours: 2 })).toMatchObject({ version: 2 });
  if (reason === 'recipient') f.contact.email = 'changed@test.com';
  if (reason === 'after approval') {
    expect(await f.decide()).toBe(200);
    f.contact.emailOptIn = false;
  } else expect(await f.decide(reason === 'expired' ? 70 : 12)).toBe(409);
  await f.engine().tick('w', later(80));
  expect(await f.current()).toMatchObject({ state: 'cancelled' });
  expect(f.execute).not.toHaveBeenCalled();
});
it.each(['cancel', 'skip'] as const)('applies the pinned rejection outcome %s', async mode => {
  const f = await gated(mode);
  expect(await f.decide(12, 'reviewer', 'reject')).toBe(200);
  await f.engine().tick('w', later(15));
  expect(f.execute).not.toHaveBeenCalled();
  expect(await f.current()).toMatchObject({ state: mode === 'skip' ? 'completed' : 'cancelled', completed: [], reviews: [{ decision: 'reject' }] });
});

it('runs each IMAP acknowledgement once, escapes ticket fields and rejects invalid recipients', async () => {
  const f = await fixture([email]);
  const send = vi.fn(async () => ({ status: 'sent' }));
  const service = new AutomationService(f.rules, { pmStore: {} as never, notificationService: { sendTransactionalEmail: send } as never });
  const ticket = {
    ...f.ticket,
    ticketNumber: 'TKT-0001',
    customerName: '<b>Client</b>',
    subject: 'A & B',
    replies: [{ id: 'reply', isInternal: false, authorType: 'client', emailMessageId: '<reply@test>' }],
  };
  const engine = new WorkflowExecutions(f.store, f.rules, {
    auth: {} as never,
    pm: {} as never,
    crm: {} as never,
    helpdesk: { getTicket: async () => ticket as never },
    plan: async () => ({ recipients: [], preview: {} }),
    immediate: (ws, rule, payload) => service.executeRule(ws, rule, payload, false),
  });
  for (const preset of AUTOMATION_PRESETS.filter(p => p.key.startsWith('acknowledge_'))) await service.createRule('w', preset);
  await service.dispatch('w', 'ticket.created', { viaImap: false, email: f.contact.email });
  expect(send).not.toHaveBeenCalled();
  const receivedAt = new Date(Date.now() + 500);
  for (const event of ['ticket.created', 'ticket.replied'] as const) {
    f.mail.push({
      event,
      id: event,
      workspaceId: 'w',
      ticketId: ticket.id,
      logId: null,
      messageId: event === 'ticket.created' ? '<new@test>' : '<reply@test>',
      sender: f.contact.email,
      receivedAt,
      body: '',
      subject: 'Test',
      files: [],
    });
  }
  await Promise.all([engine.tick('w', receivedAt), engine.tick('w', receivedAt)]);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledWith(
    'w',
    expect.objectContaining({
      to: f.contact.email,
      inReplyTo: '<new@test>',
      html: expect.stringContaining('&lt;b&gt;Client&lt;/b&gt;'),
      subject: '[TKT-0001] We received your request',
    }),
  );
  expect(send).toHaveBeenCalledWith('w', expect.objectContaining({ to: f.contact.email, inReplyTo: '<reply@test>', autoReply: true }));
  await service.dispatch('w', 'ticket.created', { viaImap: true, email: 'a@example.test\r\nBcc:b@example.test' });
  expect(send).toHaveBeenCalledTimes(2);
});

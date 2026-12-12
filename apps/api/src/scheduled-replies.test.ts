import { randomUUID } from 'node:crypto';
import { it, expect, vi } from 'vitest';
import type { AuthSessionPayload, EmailProviderType } from '@crm-studio/shared';
import { MemoryReplyStore } from './services/scheduled-replies.js';
import { Conversations, MemoryConversationStore } from './services/conversations.js';
import { MemoryNotificationStore } from './services/notification-store.js';
import { MemoryPmStore } from './services/pm-store.js';
import { MemoryHelpdeskStore } from './services/helpdesk-store.js';
import { MemoryCrmStore } from './services/crm-store.js';
import { NotificationService } from './services/notification-service.js';
import { EmailTransportRegistry, type EmailSendRequest } from './services/email-providers.js';
import { loadEnv } from './config/env.js';

async function setup(provider: EmailProviderType) {
  const ws = randomUUID();
  const sender = { id: randomUUID(), status: 'active', role: { key: 'owner', permissions: [] } } as unknown as AuthSessionPayload['user'];
  const session = { workspace: { id: ws }, user: sender };
  const directory = { listMembers: async () => [sender] };
  const env = loadEnv({ NODE_ENV: 'test' });
  const logs = new MemoryNotificationStore();
  const pm = new MemoryPmStore();
  const crm = new MemoryCrmStore(pm, env.ENCRYPTION_KEY);
  const helpdesk = new MemoryHelpdeskStore(env, crm, pm);
  const recipient = 'one@example.test';
  const customerId = randomUUID();
  const contact = { id: randomUUID(), customerId, email: recipient, emailOptIn: true, phone: '', whatsappPhone: '' };
  vi.spyOn(crm, 'getCustomer360').mockImplementation(async () => ({ customer: { email: recipient }, contacts: [contact] }) as never);
  vi.spyOn(crm, 'listInboxContacts').mockImplementation(async () => [contact] as never);
  await logs.upsertEmailConfig(ws, {
    provider,
    enabled: true,
    authMailApproved: false,
    fromEmail: 'sender@example.test',
    fromName: 'Studio',
    smtpHost: '93.184.216.34',
    smtpPort: 465,
    smtpSecure: true,
    smtpUser: '',
    smtpPassEnc: null,
    apiKeyEnc: null,
    sesSecretAccessKeyEnc: null,
    replyTo: '',
    sesAccessKeyId: '',
    sesRegion: '',
  });
  await logs.createDeliveryLog({
    workspaceId: ws,
    customerId,
    contactId: contact.id,
    recipient,
    subject: 'Sample',
    bodyPreview: 'Example',
    channel: 'email',
    provider,
    eventType: 'invoice.sent',
  });
  const send = vi.fn(async (_cfg: unknown, _mail: EmailSendRequest) => ({ provider, messageId: 'message' }));
  const service = new NotificationService(logs, env, new EmailTransportRegistry({ [provider]: { provider, send } }));
  const store = new MemoryReplyStore();
  const inbox = () => new Conversations(new MemoryConversationStore(), helpdesk, logs, crm, pm, service, store);
  const [thread] = await inbox().list(session);
  const input = { recipient, sendAt: new Date(Date.now() + 60000).toISOString(), requestId: randomUUID(), body: 'A scheduled reply' };
  const submit = () => inbox().schedule(session, thread!.id, input);
  const reply = (await submit()).reply!;
  const tick = () => inbox().dispatchDue(ws, directory, new Date(Date.now() + 61000));
  return { inbox, submit, session, thread: thread!, reply, send, tick, contact, sender, stored: () => store.get(ws, reply.id) };
}
it.each(['smtp', 'resend', 'postmark', 'ses'] as const)('schedules once on the %s adapter after restart with concurrent worker checks', async provider => {
  const f = await setup(provider);
  expect((await f.submit()).reply?.id).toBe(f.reply.id);
  expect(f.send).not.toHaveBeenCalled();
  await Promise.all([f.tick(), f.tick()]);
  expect(f.send).toHaveBeenCalledTimes(1);
  expect(f.send.mock.calls[0]?.[1]).toMatchObject({ to: f.contact.email, text: 'A scheduled reply' });
  expect((await f.stored())?.state).toBe('sent');
  expect(await f.inbox().cancelReply(f.session, f.thread.id, f.reply.id)).toBe(false);
});
it.each(['cancelled', 'permissions', 'recipient', 'consent', 'reassigned contact'])('prevents delivery after changes to %s', async reason => {
  const f = await setup('smtp');
  if (reason === 'cancelled') expect(await f.inbox().cancelReply(f.session, f.thread.id, f.reply.id)).toBe(true);
  if (reason === 'permissions') f.sender.role.key = 'member';
  if (reason === 'consent') f.contact.emailOptIn = false;
  if (reason === 'recipient') f.contact.email = 'other@example.test';
  if (reason === 'reassigned contact') f.contact.id = randomUUID();
  await f.tick();
  expect((await f.stored())?.state).toBe(reason === 'cancelled' ? 'cancelled' : 'blocked');
  expect(f.send).not.toHaveBeenCalled();
});

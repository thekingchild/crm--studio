import { MemoryReplyStore, type ReplyStore } from './scheduled-replies.js';
import type { AuthService } from './auth-service.js';
import type { ScheduleReplyInput, ScheduledReply, ConvertConversation, ConversationLink } from '@crm-studio/shared';
import { z } from 'zod';
import { escapeHtmlText } from '../lib/sanitize.js';
import type { NotificationService } from './notification-service.js';
import { createHash, randomUUID } from 'node:crypto';
import { and, mailFiles, mailReceipts, conversationStates, eq, type DbClient } from '@crm-studio/db';
import {
  hasPermission,
  type AuthSessionPayload,
  type ConversationChange,
  type ConversationMessage,
  type ConversationState,
  type ConversationThread,
  type Permission,
  type MailReceipt,
} from '@crm-studio/shared';
import type { CrmStore, InboxContact } from './crm-store.js';
import type { HelpdeskStore } from './helpdesk-store.js';
import type { InboxLog, NotificationStore } from './notification-store.js';
import type { PmStore } from './pm-store.js';
import { normalizeWhatsAppPhone } from './whatsapp-provider.js';

type Actor = { user: AuthSessionPayload['user']; workspace: { id: string } };
const sendGrants: Permission[] = ['tickets:read', 'tickets:write', 'customers:read', 'conversations:outbound'];
export class InboxConflict extends Error {}
interface Entry {
  threadId: string;
  revision: number;
  stateJson: ConversationState;
}
interface ConversationStore {
  receipts(ws: string): Promise<MailReceipt[]>;
  file(ws: string, id: string, position: number): Promise<string | null>;
  list(ws: string): Promise<Entry[]>;
  save(ws: string, threadId: string, revision: number, state: ConversationState): Promise<boolean>;
}

export class MemoryConversationStore implements ConversationStore {
  constructor(
    private mail: MailReceipt[] = [],
    private parts = new Map<string, string>(),
  ) {}
  async receipts(ws: string) {
    return this.mail.filter(m => m.workspaceId === ws);
  }
  async file(ws: string, id: string, position: number) {
    return this.parts.get([ws, id, position].join(':')) ?? null;
  }
  private data = new Map<string, Map<string, Entry>>();
  async list(ws: string) {
    return structuredClone([...(this.data.get(ws)?.values() ?? [])]);
  }
  async save(ws: string, threadId: string, revision: number, stateJson: ConversationState) {
    const rows = this.data.get(ws) ?? new Map<string, Entry>();
    if ((rows.get(threadId)?.revision ?? 0) !== revision) return false;
    rows.set(threadId, { threadId, revision: revision + 1, stateJson: structuredClone(stateJson) });
    this.data.set(ws, rows);
    return true;
  }
}
export class DrizzleConversationStore implements ConversationStore {
  constructor(private db: DbClient) {}
  receipts(ws: string) {
    return this.db.select().from(mailReceipts).where(eq(mailReceipts.workspaceId, ws));
  }
  async file(ws: string, id: string, position: number) {
    const [part] = await this.db
      .select({ content: mailFiles.content })
      .from(mailFiles)
      .where(and(eq(mailFiles.workspaceId, ws), eq(mailFiles.receiptId, id), eq(mailFiles.position, position)))
      .limit(1);
    return part?.content ?? null;
  }
  list(ws: string) {
    return this.db.select().from(conversationStates).where(eq(conversationStates.workspaceId, ws));
  }
  async save(workspaceId: string, threadId: string, revision: number, stateJson: ConversationState) {
    const t = conversationStates;
    const update = { revision: revision + 1, stateJson };
    const rows =
      revision === 0
        ? await this.db
            .insert(t)
            .values({ workspaceId, threadId, ...update })
            .onConflictDoNothing()
            .returning({ id: t.id })
        : await this.db
            .update(t)
            .set(update)
            .where(and(eq(t.workspaceId, workspaceId), eq(t.threadId, threadId), eq(t.revision, revision)))
            .returning({ id: t.id });
    return rows.length === 1;
  }
}

function delivery(log: InboxLog) {
  const events = [{ status: 'created', at: log.createdAt }];
  for (const [status, at] of [
    ['sent', log.sentAt],
    ['delivered', log.deliveredAt],
    ['read', log.readAt],
    ['failed', log.failedAt],
  ] as const) {
    if (at) events.push({ status, at });
  }
  if (!events.some(event => event.status === log.status)) events.push({ status: log.status, at: log.updatedAt });
  return events.sort((a, b) => a.at.localeCompare(b.at));
}

function email(value: string) {
  return value.trim().toLowerCase();
}
function contactIndex(contacts: InboxContact[]) {
  const index = new Map<string, InboxContact[]>();
  for (const contact of contacts) {
    for (const address of new Set([email(contact.email), normalizeWhatsAppPhone(contact.whatsappPhone), normalizeWhatsAppPhone(contact.phone)])) {
      if (!address) continue;
      const key = contact.customerId + ':' + address;
      const rows = index.get(key) ?? [];
      rows.push(contact);
      index.set(key, rows);
    }
  }
  return index;
}

function can(auth: Actor, permission: Permission) {
  const role = auth.user.role;
  return role.key === 'owner' || hasPermission(role.permissions, permission);
}

export class Conversations {
  constructor(
    private store: ConversationStore,
    private helpdesk: HelpdeskStore,
    private notifications: NotificationStore,
    private crm: CrmStore,
    private pm: PmStore,
    private sender?: NotificationService,
    private outbox: ReplyStore = new MemoryReplyStore(),
  ) {}
  private async project(auth: Actor) {
    const ws = auth.workspace.id;
    const [tickets, logs, contacts, entries, receipts] = await Promise.all([
      this.helpdesk.listTickets(ws),
      can(auth, 'conversations:outbound') ? this.notifications.listInboxLogs(ws) : [],
      can(auth, 'customers:read') ? this.crm.listInboxContacts(ws) : [],
      this.store.list(ws),
      this.store.receipts(ws),
    ]);
    const states = new Map(entries.map(entry => [entry.threadId, entry]));
    const index = contactIndex(contacts);
    const threads = new Map<string, ConversationThread>();
    const destinations = new Map<string, { documentId: string | null; documentType: string | null; contactId: string | null }>();
    const logThreads = new Map<string, ConversationThread>();
    function add(
      base: Pick<ConversationThread, 'id' | 'subject' | 'customerId' | 'ticketId' | 'participants' | 'status' | 'assignedToId' | 'messages'>,
      address: string,
      contactId: string | null,
    ) {
      const entry = states.get(base.id);
      const state = entry?.stateJson;
      const candidates = (index.get(base.customerId + ':' + address) ?? []).map(c => ({
        id: c.id,
        name: [c.firstName, c.lastName].join(' ').trim(),
        email: c.email,
      }));
      const selected = state?.contactId !== undefined ? state.contactId : (contactId ?? (candidates.length === 1 ? candidates[0]!.id : null));
      const thread: ConversationThread = {
        ...base,
        links: state?.links?.filter(l => can(auth, l.kind === 'lead' ? 'leads:read' : l.kind === 'task' ? 'tasks:read' : 'tickets:read')),
        revision: entry?.revision ?? 0,
        teamId: state?.teamId ?? null,
        assignedToId: state?.assignedToId === undefined ? base.assignedToId : state.assignedToId,
        status: state?.status ?? base.status,
        candidates,
        contactId: candidates.some(c => c.id === selected) ? selected : null,
      };
      for (const note of state?.notes ?? [])
        thread.messages.push({ id: note.id, author: note.author, at: note.at, body: note.body, kind: 'internal', channel: 'note', mentions: note.mentions });
      threads.set(base.id, thread);
      return thread;
    }
    for (const t of tickets) {
      const messages: ConversationMessage[] = [
        {
          id: t.id,
          at: t.createdAt,
          author: t.source === 'staff' ? 'Staff' : t.contactName || t.customerName,
          body: t.description,
          kind: t.source === 'staff' ? 'outgoing' : 'incoming',
          channel: t.source,
          providerMessageId: t.emailMessageId,
        },
      ];
      for (const r of t.replies)
        messages.push({
          id: r.id,
          at: r.createdAt,
          author: r.authorName,
          body: r.body,
          kind: r.isInternal ? 'internal' : r.authorType === 'client' ? 'incoming' : 'outgoing',
          channel: r.source,
          providerMessageId: r.emailMessageId,
        });
      const from = t.emailFrom || t.contactEmail || '';
      const thread = add(
        {
          id: 'ticket-' + t.id,
          ticketId: t.id,
          subject: t.ticketNumber + ' · ' + t.subject,
          customerId: t.customerId,
          participants: [t.customerName, t.contactName ?? '', from, ...messages.filter(m => m.kind !== 'internal').map(m => m.author)].filter(Boolean),
          status: t.status === 'closed' ? 'closed' : t.status === 'answered' || t.status === 'on_hold' ? 'waiting' : 'open',
          assignedToId: t.assignedToId,
          messages,
        },
        email(from),
        t.contactId,
      );
      if (from && can(auth, 'conversations:outbound')) {
        thread.replyEmail = from;
        destinations.set(thread.id, { documentId: t.id, documentType: 'ticket', contactId: t.contactId });
      }
    }
    for (const log of logs.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))) {
      const address = log.channel === 'email' ? email(log.recipient) : normalizeWhatsAppPhone(log.recipient);
      const isTicket = log.documentType === 'ticket';
      const id = isTicket
        ? 'ticket-' + log.documentId
        : 'out-' +
          createHash('sha256')
            .update(JSON.stringify([log.customerId, log.channel, address, log.documentType, log.documentId, log.contactId]))
            .digest('hex');
      let thread = threads.get(id);
      if (isTicket && (!thread || thread.customerId !== log.customerId)) continue;
      thread ??= add(
        { id, customerId: log.customerId, subject: log.subject || log.eventType, participants: [], status: 'open', assignedToId: null, messages: [] },
        address,
        log.contactId,
      );
      logThreads.set(log.id, thread);
      if (!isTicket && log.channel === 'email') {
        thread.replyEmail = log.recipient;
        destinations.set(id, { documentId: log.documentId, documentType: log.documentType, contactId: log.contactId });
      }
      thread.participants.push(log.recipient);
      thread.messages.push({
        id: log.id,
        kind: 'outgoing',
        at: log.createdAt,
        author: 'To ' + log.recipient,
        body: log.bodyPreview,
        channel: log.channel,
        provider: log.provider,
        providerMessageId: log.providerMessageId,
        delivery: delivery(log),
      });
    }
    for (const receipt of receipts) {
      const t = receipt.ticketId ? threads.get('ticket-' + receipt.ticketId) : receipt.logId ? logThreads.get(receipt.logId) : null;
      if (!t) continue;
      const at = receipt.receivedAt.toISOString();
      if (receipt.event === 'bounce' || receipt.event === 'delivered') {
        const message = t.messages.find(m => m.id === receipt.logId);
        if (message?.delivery && !message.delivery.some(e => e.status === receipt.event)) {
          message.delivery.push({ status: receipt.event, at });
          message.delivery.sort((a, b) => a.at.localeCompare(b.at));
        }
        continue;
      }
      const attachments = receipt.files.map(f => ({ ...f, receiptId: receipt.id }));
      if (receipt.event === 'email.reply') {
        t.messages.push({
          id: receipt.id,
          author: receipt.sender,
          body: receipt.body,
          kind: 'incoming',
          channel: 'email',
          at,
          providerMessageId: receipt.messageId,
          attachments,
        });
      } else {
        const message = t.messages.find(m => m.providerMessageId === receipt.messageId && m.kind !== 'internal');
        if (message) message.attachments = attachments;
      }
    }
    for (const thread of threads.values()) {
      thread.participants = [...new Set(thread.participants)];
      thread.messages.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
    }
    return { threads, states, destinations };
  }
  async list(auth: Actor) {
    const { threads } = await this.project(auth);
    if (sendGrants.every(p => can(auth, p)))
      for (const item of await this.outbox.list(auth.workspace.id)) {
        const t = threads.get(item.threadId);
        if (t && (item.authorId === auth.user.id || can(auth, 'workspace:manage'))) (t.scheduled ??= []).push(item);
      }
    return [...threads.values()].sort((a, b) => b.messages.at(-1)!.at.localeCompare(a.messages.at(-1)!.at) || a.id.localeCompare(b.id));
  }
  async download(auth: Actor, id: string, receiptId: string, position: number) {
    const thread = (await this.project(auth)).threads.get(id);
    const file = thread?.messages.find(m => m.attachments?.[position]?.receiptId === receiptId)?.attachments?.[position];
    if (!file || file.error) return null;
    const content = await this.store.file(auth.workspace.id, receiptId, position);
    return content ? { name: file.name, bytes: Buffer.from(content, 'base64') } : null;
  }
  async emailEnabled(ws: string) {
    return !!(await this.notifications.getEmailConfig(ws))?.enabled;
  }
  private async prepare(auth: Actor, id: string) {
    if (auth.user.status !== 'active' || !sendGrants.every(p => can(auth, p))) return { error: 'Sender access revoked' } as const;
    const ws = auth.workspace.id;
    const { threads, destinations } = await this.project(auth);
    const thread = threads.get(id);
    const destination = destinations.get(id);
    if (!thread?.replyEmail || !destination || !thread.customerId || !this.sender) return { error: 'Email replies are unavailable for this thread' } as const;
    const address = email(thread.replyEmail);
    if (!z.string().email().safeParse(address).success) return { error: 'Invalid conversation address' } as const;
    const customer = await this.crm.getCustomer360(ws, thread.customerId);
    const matches = customer?.contacts.filter(c => email(c.email) === address) ?? [];
    const contact = matches.find(c => c.id === (thread.contactId ?? destination.contactId)) ?? (matches.length === 1 ? matches[0] : null);
    if (
      !customer ||
      (!contact && email(customer.customer.email) !== address) ||
      (matches.length > 1 && !contact) ||
      (contact && !contact.emailOptIn) ||
      (!contact && matches.length)
    )
      return { error: 'Review the current customer address, contact match and email consent before sending' } as const;
    if (!(await this.emailEnabled(ws))) return { error: 'Email delivery is disabled' } as const;
    return { thread, destination, address, customerId: thread.customerId, contactId: contact?.id ?? null };
  }
  // Reuse the normal email recipient, permission and consent checks without dispatching anything.
  async draftContext(auth: Actor, id: string) {
    const target = await this.prepare(auth, id);
    if ('error' in target) return null;
    return {
      customerId: target.customerId,
      contactId: target.contactId,
      address: target.address,
      messages: target.thread.messages.filter(m => m.kind === 'incoming' && m.channel !== 'whatsapp').map(({ id, body, at }) => ({ id, body, at })),
    };
  }
  async schedule(auth: Actor, id: string, input: ScheduleReplyInput) {
    const ws = auth.workspace.id;
    const target = await this.prepare(auth, id);
    if ('error' in target) return { error: target.error };
    if (email(input.recipient) !== target.address) return { error: 'Recipient changed. Refresh and review the email.' };
    const key = createHash('sha256')
      .update(JSON.stringify([ws, auth.user.id, id, input.requestId]))
      .digest('hex')
      .slice(0, 32)
      .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
    const reply: ScheduledReply = {
      ...input,
      id: key,
      authorId: auth.user.id,
      threadId: id,
      recipient: target.address,
      customerId: target.customerId,
      contactId: target.contactId,
      subject: target.thread.subject,
      state: 'scheduled',
      reason: '',
    };
    if (Date.parse(input.sendAt) <= Date.now()) return { error: 'Choose a future time' };
    if (await this.outbox.save(ws, reply)) return { reply };
    const prior = await this.outbox.get(ws, key);
    if (!prior || prior.body !== reply.body || prior.sendAt !== reply.sendAt || prior.recipient !== reply.recipient)
      return { error: 'Request already used for another reply' };
    return { reply: prior };
  }
  async cancelReply(auth: Actor, id: string, key: string) {
    const ws = auth.workspace.id;
    const reply = await this.outbox.get(ws, key);
    if (
      !reply ||
      reply.threadId !== id ||
      (auth.user.id !== reply.authorId && !can(auth, 'workspace:manage')) ||
      !['scheduled', 'review', 'blocked'].includes(reply.state)
    )
      return false;
    if (!(await this.project(auth)).threads.has(id)) return false;
    return this.outbox.save(ws, { ...reply, state: 'cancelled', reason: 'Closed by ' + auth.user.id }, reply.state);
  }
  async dispatchDue(ws: string, auth: Pick<AuthService, 'listMembers'>, now = new Date()) {
    const due = await this.outbox.list(ws, now);
    if (!due.length) return 0;
    for (const item of due) {
      const finish = (state: ScheduledReply['state'], reason: string) => this.outbox.save(ws, { ...item, state, reason }, 'sending');
      if (item.state === 'sending') {
        await finish('review', 'Interrupted send. Check delivery logs.');
        continue;
      }
      if (!(await this.outbox.save(ws, { ...item, state: 'sending' }, 'scheduled'))) continue;
      try {
        const user = (await auth.listMembers(ws)).find(m => m.id === item.authorId && m.status === 'active');
        if (!user) {
          await finish('blocked', 'Sender unavailable');
          continue;
        }
        const result = await this.reply({ user, workspace: { id: ws } }, item.threadId, item, item);
        if (result.error) {
          await finish('blocked', result.error);
          continue;
        }
        const status = result.status ?? 'unknown';
        await finish(
          ['sent', 'delivered', 'read'].includes(status) ? 'sent' : ['held', 'skipped', 'throttled'].includes(status) ? 'blocked' : 'review',
          'Delivery ' + status,
        );
      } catch {
        await finish('review', 'Could not confirm delivery. Check delivery logs.');
      }
    }
    return due.length;
  }
  async reply(auth: Actor, id: string, input: { body: string; requestId: string }, scheduled?: ScheduledReply) {
    const ws = auth.workspace.id;
    const target = await this.prepare(auth, id);
    if ('error' in target) return { error: target.error } as const;
    const { address, thread, destination } = target;
    if (!this.sender) return { error: 'Email service unavailable' } as const;
    if (
      scheduled &&
      (scheduled.recipient !== address ||
        scheduled.customerId !== target.customerId ||
        scheduled.contactId !== target.contactId ||
        scheduled.subject !== thread.subject)
    )
      return { error: 'Recipient or conversation changed' } as const;
    const deliveryId = createHash('sha256')
      .update(JSON.stringify([ws, id, auth.user.id, input.requestId]))
      .digest('hex')
      .slice(0, 32)
      .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
    const previous = await this.notifications.getDeliveryLog(ws, deliveryId);
    if (previous) return { status: previous.dto.status };
    const last = thread.messages.filter(m => m.kind === 'incoming' && m.providerMessageId).at(-1)?.providerMessageId;
    const inReplyTo = last && /^<[^<>\s]+>$/.test(last) ? last : undefined;
    const dept = thread.ticketId ? (await this.helpdesk.getTicket(ws, thread.ticketId))?.departmentId : null;
    const queue = dept ? (await this.helpdesk.listDepartments(ws)).find(d => d.id === dept) : undefined;
    const replyToOverride = queue?.replyToEmail || queue?.email || (await this.helpdesk.getEmailPipingConfig(ws)).inboundAddress || undefined;
    const log = await this.sender
      .sendTransactionalEmail(ws, {
        eventType: 'custom',
        deliveryId,
        documentType: destination.documentType,
        documentId: destination.documentId,
        contactId: destination.contactId,
        customerId: thread.customerId,
        to: address,
        subject:
          'Re: ' +
          thread.subject
            .replace(/^(Re: *)+/i, '')
            .replace(/\[crm:[a-f0-9-]+\]/gi, '')
            .trim()
            .slice(0, 180) +
          ' [crm:' +
          deliveryId +
          ']',
        html: '<p>' + escapeHtmlText(input.body).replace(/\n/g, '<br>') + '</p>',
        text: input.body,
        enforcePolicy: true,
        inReplyTo,
        replyToOverride,
        inline: true,
      })
      .catch(async err => {
        const prior = await this.notifications.getDeliveryLog(ws, deliveryId);
        if (prior) return prior.dto;
        throw err;
      });
    return { status: log.status };
  }
  // Call within the per-thread transaction, so both the target and the link commit together.
  async convert(auth: AuthSessionPayload, id: string, input: ConvertConversation): Promise<ConversationLink> {
    const ws = auth.workspace.id;
    const { threads, states } = await this.project(auth);
    const t = threads.get(id);
    if (!t?.customerId) throw new InboxConflict('Conversation unavailable');
    const state = states.get(id)?.stateJson ?? { notes: [] };
    const existing = state.links?.find(l => l.kind === input.kind);
    if (existing) return existing;
    const message = t.messages.find(m => m.kind !== 'internal' && m.id === input.messageId);
    if (!message || input.revision !== t.revision) throw new InboxConflict('Refresh and select a public message');
    const title =
      t.subject
        .replace(/\[crm:[0-9a-f-]+\]/gi, '')
        .trim()
        .slice(0, 160) || 'Inbox follow-up';
    const source = 'Shared inbox · ' + id + ' · message ' + message.id;
    const assignedToId = t.assignedToId;
    const link: ConversationLink = {
      kind: input.kind,
      id: '',
      label: title,
      messageId: message.id,
      assignedToId,
      createdBy: auth.user.id,
      createdAt: new Date().toISOString(),
    };
    const boot = await this.pm.getBootstrap(ws, auth.user.id);
    if (assignedToId && !boot.members.some(m => m.id === assignedToId && m.status === 'active'))
      throw new InboxConflict('Reassign the conversation to an active member');
    if (input.kind === 'lead') {
      const pipeline = await this.crm.getPipelineBootstrap(ws);
      const stage = pipeline.stages.find(s => !s.isLost && !s.isWon);
      const customer = await this.crm.getCustomer360(ws, t.customerId);
      if (!stage || !customer) throw new InboxConflict('Choose an active sales pipeline with an open stage');
      const contact = customer.contacts.find(c => c.id === t.contactId);
      const lead = await this.crm.createLead(ws, auth.user.id, {
        stageId: stage.id,
        assignedToId,
        name: contact ? [contact.firstName, contact.lastName].join(' ') : customer.customer.companyName,
        company: customer.customer.companyName,
        email: contact?.email || customer.customer.email || '',
        phone: contact?.phone ?? '',
        whatsappPhone: contact?.whatsappPhone ?? '',
        valueMinor: 0,
        currency: customer.customer.currency,
        notes: title + '\n' + source,
        customFields: {},
      });
      if (!lead) throw new InboxConflict('Lead could not be created');
      link.id = lead.id;
      link.label = lead.name;
    } else if (input.kind === 'task') {
      const prior = t.ticketId ? (await this.helpdesk.getTicket(ws, t.ticketId))?.linkedTaskId : null;
      const project = boot.projects.find(p => p.id === input.projectId && !p.isArchived && (!p.customerId || p.customerId === t.customerId));
      if (prior) {
        link.id = prior;
        link.label = boot.tasks.find(r => r.id === prior)?.key ?? 'Linked task';
      } else {
        if (!project) throw new InboxConflict('Choose an active project for this customer');
        const task = await this.pm.createTask(ws, auth.user.id, {
          projectId: project.id,
          title,
          description: source,
          status: 'todo',
          priority: 'medium',
          assigneeId: assignedToId,
          labels: ['inbox'],
        });
        if (!task) throw new InboxConflict('Task could not be created');
        link.id = task.id;
        link.label = task.key;
        if (t.ticketId) await this.helpdesk.updateTicket(ws, t.ticketId, { linkedTaskId: task.id, projectId: project.id });
      }
    } else {
      if (t.ticketId) link.id = t.ticketId;
      else {
        // The ticket can be visible in the portal. Never copy staff notes or provider metadata.
        const ticket = await this.helpdesk.createTicket({
          workspaceId: ws,
          customerId: t.customerId,
          contactId: t.contactId,
          assignedToId,
          source: 'staff',
          subject: title,
          description: 'Follow-up requested for ' + title,
        });
        link.id = ticket.id;
        link.label = ticket.ticketNumber;
      }
    }
    if (!(await this.store.save(ws, id, t.revision, { ...state, links: [...(state.links ?? []), link] })))
      throw new InboxConflict('Conversation changed. Refresh and retry.');
    return link;
  }
  async change(auth: Actor, id: string, change: ConversationChange) {
    const ws = auth.workspace.id;
    const { threads, states } = await this.project(auth);
    const thread = threads.get(id);
    if (!thread) return { error: 'Conversation unavailable', status: 404 } as const;
    const conflict = { error: 'Conversation changed. Refresh and try again.', status: 409 } as const;
    if (thread.revision !== change.revision) return conflict;
    const state = states.get(id)?.stateJson ?? { notes: [] };
    const { revision, note, ...patch } = change;
    if (
      patch.contactId !== undefined &&
      (!can(auth, 'customers:read') || (!thread.candidates.some(c => c.id === patch.contactId) && patch.contactId !== null))
    ) {
      return { error: 'Choose a matching contact for this customer', status: 400 } as const;
    }
    if (patch.assignedToId || patch.teamId || note?.mentions.length) {
      const { members, teams } = await this.pm.getBootstrap(ws, '');
      const active = new Set(members.filter(m => m.status === 'active').map(m => m.id));
      if (
        (patch.assignedToId && !active.has(patch.assignedToId)) ||
        (patch.teamId && !teams.some(t => t.id === patch.teamId)) ||
        note?.mentions.some(userId => !active.has(userId))
      )
        return { error: 'Choose an active workspace member or team', status: 400 } as const;
    }
    if (note)
      state.notes.push({
        id: randomUUID(),
        authorId: auth.user.id,
        author: auth.user.name,
        at: new Date().toISOString(),
        body: note.body,
        mentions: [...new Set(note.mentions)],
      });
    if (!(await this.store.save(ws, id, revision, { ...state, ...patch }))) return conflict;
    return { revision: revision + 1 };
  }
}

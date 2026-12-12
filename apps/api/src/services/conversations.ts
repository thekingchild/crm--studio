import { createHash, randomUUID } from 'node:crypto';
import { and, conversationStates, eq, type DbClient } from '@crm-studio/db';
import {
  hasPermission,
  type AuthSessionPayload,
  type ConversationChange,
  type ConversationMessage,
  type ConversationState,
  type ConversationThread,
  type Permission,
} from '@crm-studio/shared';
import type { CrmStore, InboxContact } from './crm-store.js';
import type { HelpdeskStore } from './helpdesk-store.js';
import type { InboxLog, NotificationStore } from './notification-store.js';
import type { PmStore } from './pm-store.js';
import { normalizeWhatsAppPhone } from './whatsapp-provider.js';

interface Entry {
  threadId: string;
  revision: number;
  stateJson: ConversationState;
}
interface ConversationStore {
  list(ws: string): Promise<Entry[]>;
  save(ws: string, threadId: string, revision: number, state: ConversationState): Promise<boolean>;
}

export class MemoryConversationStore implements ConversationStore {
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

function can(auth: AuthSessionPayload, permission: Permission) {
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
  ) {}
  private async project(auth: AuthSessionPayload) {
    const ws = auth.workspace.id;
    const [tickets, logs, contacts, entries] = await Promise.all([
      this.helpdesk.listTickets(ws),
      can(auth, 'conversations:outbound') ? this.notifications.listInboxLogs(ws) : [],
      can(auth, 'customers:read') ? this.crm.listInboxContacts(ws) : [],
      this.store.list(ws),
    ]);
    const states = new Map(entries.map(entry => [entry.threadId, entry]));
    const index = contactIndex(contacts);
    const threads = new Map<string, ConversationThread>();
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
      add(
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
    for (const thread of threads.values()) {
      thread.participants = [...new Set(thread.participants)];
      thread.messages.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
    }
    return { threads, states };
  }
  async list(auth: AuthSessionPayload) {
    const { threads } = await this.project(auth);
    return [...threads.values()].sort((a, b) => b.messages.at(-1)!.at.localeCompare(a.messages.at(-1)!.at) || a.id.localeCompare(b.id));
  }
  async change(auth: AuthSessionPayload, id: string, change: ConversationChange) {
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

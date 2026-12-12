import { z } from 'zod';

export const conversationStatuses = ['open', 'waiting', 'closed'] as const;
export const conversationChangeSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    teamId: z.string().uuid().nullable().optional(),
    assignedToId: z.string().uuid().nullable().optional(),
    contactId: z.string().uuid().nullable().optional(),
    status: z.enum(conversationStatuses).optional(),
    note: z.object({ body: z.string().trim().min(1).max(4000), mentions: z.array(z.string().uuid()).max(30).default([]) }).optional(),
  })
  .strict()
  .refine(data => Object.keys(data).length > 1, 'Choose a change first');
export type ConversationChange = z.infer<typeof conversationChangeSchema>;
export interface ConversationNote {
  id: string;
  author: string;
  authorId: string;
  body: string;
  mentions: string[];
  at: string;
}
export interface ConversationState {
  links?: ConversationLink[];
  teamId?: string | null;
  assignedToId?: string | null;
  contactId?: string | null;
  status?: (typeof conversationStatuses)[number];
  notes: ConversationNote[];
}
export interface ConversationMessage {
  id: string;
  at: string;
  author: string;
  body: string;
  kind: 'incoming' | 'outgoing' | 'internal';
  channel: string;
  providerMessageId?: string | null;
  provider?: string;
  attachments?: (MailFile & { receiptId: string })[];
  delivery?: { status: string; at: string }[];
  mentions?: string[];
}
export interface ConversationThread {
  links?: ConversationLink[];
  scheduled?: ScheduledReply[];
  id: string;
  revision: number;
  subject: string;
  customerId: string | null;
  participants: string[];
  ticketId?: string;
  replyEmail?: string;
  messages: ConversationMessage[];
  teamId: string | null;
  assignedToId: string | null;
  status: (typeof conversationStatuses)[number];
  contactId: string | null;
  candidates: { id: string; name: string; email: string }[];
}

export const inboxEmailSchema = z.object({ requestId: z.string().uuid(), body: z.string().trim().min(1).max(20000) }).strict();
export interface MailFile {
  name: string;
  size: number;
  error?: string;
}
export interface MailReceipt {
  id: string;
  workspaceId: string;
  messageId: string;
  ticketId: string | null;
  logId: string | null;
  sender: string;
  subject: string;
  body: string;
  files: MailFile[];
  receivedAt: Date;
  event: 'ticket.created' | 'ticket.replied' | 'email.reply' | 'bounce' | 'delivered';
}

export const scheduleReplySchema = inboxEmailSchema.extend({ sendAt: z.string().datetime(), recipient: z.string().email() });
export type ScheduleReplyInput = z.infer<typeof scheduleReplySchema>;
export interface ScheduledReply extends ScheduleReplyInput {
  id: string;
  threadId: string;
  authorId: string;
  customerId: string;
  contactId: string | null;
  subject: string;
  state: 'scheduled' | 'sending' | 'sent' | 'cancelled' | 'review' | 'blocked';
  reason: string;
}
export const convertConversationSchema = z
  .object({
    kind: z.enum(['lead', 'task', 'ticket']),
    messageId: z.string().min(1).max(200),
    projectId: z.string().uuid().optional(),
    revision: z.number().int().nonnegative(),
  })
  .strict();
export type ConvertConversation = z.infer<typeof convertConversationSchema>;
export interface ConversationLink {
  kind: ConvertConversation['kind'];
  id: string;
  label: string;
  messageId: string;
  assignedToId: string | null;
  createdBy: string;
  createdAt: string;
}

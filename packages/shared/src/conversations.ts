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
  delivery?: { status: string; at: string }[];
  mentions?: string[];
}
export interface ConversationThread {
  id: string;
  revision: number;
  subject: string;
  customerId: string | null;
  participants: string[];
  ticketId?: string;
  messages: ConversationMessage[];
  teamId: string | null;
  assignedToId: string | null;
  status: (typeof conversationStatuses)[number];
  contactId: string | null;
  candidates: { id: string; name: string; email: string }[];
}

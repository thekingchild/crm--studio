import { index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { FlowExecution, MailFile, MailReceipt } from '@crm-studio/shared';
import { workspaces } from './core.js';
const scoped = () => ({
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
});
export const mailboxCursors = pgTable(
  'mailbox_cursors',
  {
    ...scoped(),
    mailbox: text('mailbox').notNull(),
    validity: text('validity').notNull(),
    lastUid: text('last_uid').notNull(),
  },
  t => [uniqueIndex('mailbox_cursor_key').on(t.workspaceId, t.mailbox)],
);
export const mailReceipts = pgTable(
  'mail_receipts',
  {
    ...scoped(),
    messageId: text('message_id').notNull(),
    ticketId: uuid('ticket_id'),
    logId: uuid('log_id'),
    sender: text('sender').notNull(),
    subject: text('subject').notNull(),
    body: text('body').notNull(),
    files: jsonb('files').$type<MailFile[]>().notNull().default([]),
    event: text('event').$type<MailReceipt['event']>().notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).defaultNow().notNull(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
  },
  t => [uniqueIndex('mail_receipt_identity').on(t.workspaceId, t.messageId), index('mail_receipt_pending').on(t.workspaceId, t.processedAt)],
);
export const mailFiles = pgTable(
  'mail_files',
  {
    ...scoped(),
    receiptId: uuid('receipt_id')
      .notNull()
      .references(() => mailReceipts.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    content: text('content').notNull(),
  },
  t => [uniqueIndex('mail_file_part').on(t.workspaceId, t.receiptId, t.position)],
);
export const workflowExecutions = pgTable(
  'workflow_executions',
  {
    ...scoped(),
    identity: text('identity').notNull(),
    revision: integer('revision').notNull(),
    dueAt: timestamp('due_at', { withTimezone: true }),
    execution: jsonb('execution').$type<FlowExecution>().notNull(),
  },
  t => [uniqueIndex('workflow_execution_identity').on(t.workspaceId, t.identity), index('workflow_execution_due').on(t.workspaceId, t.dueAt)],
);

export const scheduledReplies = pgTable(
  'scheduled_replies',
  {
    ...scoped(),
    reply: jsonb('reply').$type<import('@crm-studio/shared').ScheduledReply>().notNull(),
    dueAt: timestamp('due_at', { withTimezone: true }),
  },
  t => [index('scheduled_replies_due').on(t.workspaceId, t.dueAt)],
);
export const workflowReviewPolicies = pgTable(
  'workflow_review_policies',
  {
    ...scoped(),
    policyId: uuid('policy_id').notNull(),
    version: integer('version').notNull(),
    policy: jsonb('policy').$type<import('@crm-studio/shared').ReviewPolicy>().notNull(),
  },
  t => [uniqueIndex('workflow_review_version').on(t.workspaceId, t.policyId, t.version)],
);

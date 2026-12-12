import type { ExpenseBand, FinanceAction, FinanceRequest } from '@crm-studio/shared';
import { pgTable, uuid, text, jsonb, integer, timestamp, uniqueIndex, index } from 'drizzle-orm/pg-core';
import { workspaces } from './core.js';

export const financeApprovalPolicies = pgTable(
  'finance_approval_policies',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    action: text('action').$type<FinanceAction>().notNull(),
    version: integer('version').notNull(),
    bands: jsonb('bands').$type<ExpenseBand[]>().notNull(),
    createdBy: uuid('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  t => [uniqueIndex('finance_policy_version_idx').on(t.workspaceId, t.action, t.version)],
);

export const financeApprovalRequests = pgTable(
  'finance_approval_requests',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    activeKey: text('active_key'),
    revision: integer('revision').notNull().default(0),
    request: jsonb('request').$type<FinanceRequest>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  t => [uniqueIndex('finance_open_request_idx').on(t.workspaceId, t.activeKey), index('finance_review_idx').on(t.workspaceId, t.createdAt)],
);

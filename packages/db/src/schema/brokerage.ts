import { integer, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { BrokerageCommand, BrokerageState } from '@crm-studio/shared';
import { workspaces } from './core.js';

// Append-only. The highest revision is the current setup. Absence means off.
// Actor identifiers outlive membership. Secret-free archives omit the private snapshot.
export const brokerageRevisions = pgTable(
  'brokerage_revisions',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    revision: integer('revision').notNull(),
    status: text('status').$type<BrokerageState>().notNull(),
    action: text('action').$type<BrokerageCommand['action']>().notNull(),
    actorId: uuid('actor_id').notNull(),
    requestId: uuid('request_id').notNull(),
    digest: text('digest').notNull(),
    fields: text('fields').array().notNull(),
    snapshotEnc: text('snapshot_enc'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  t => [primaryKey({ columns: [t.workspaceId, t.revision] }), uniqueIndex('brokerage_request_uidx').on(t.workspaceId, t.requestId)],
);

import { bigint, index, integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { teams, users, workspaces } from './core.js';

export const mediaLimits = pgTable('media_limits', {
  workspaceId: uuid('workspace_id')
    .primaryKey()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  limitBytes: bigint('limit_bytes', { mode: 'number' }),
});
export const mediaFiles = pgTable(
  'media_files',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    teamId: uuid('team_id').references(() => teams.id, { onDelete: 'set null' }),
    publicToken: uuid('public_token').unique(),
    name: text('name').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    storageKey: text('storage_key').notNull().unique(),
    revision: integer('revision').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  t => [
    index('media_workspace_date_idx').on(t.workspaceId, t.createdAt),
    index('media_owner_idx').on(t.workspaceId, t.ownerId),
    index('media_team_idx').on(t.workspaceId, t.teamId),
  ],
);

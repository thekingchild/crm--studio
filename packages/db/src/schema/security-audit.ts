import { integer, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';

// Installation evidence survives workspace replacement. Never cascade from workspaces
// or import these rows from a portable archive.
export const securityAuditEvents = pgTable(
  'security_audit_events',
  {
    workspaceId: uuid('workspace_id').notNull(),
    sequence: integer('sequence').notNull(),
    payload: text('payload').notNull(),
    digest: text('digest').notNull(),
  },
  t => [primaryKey({ columns: [t.workspaceId, t.sequence] })],
);

export const securityAuditCheckpoints = pgTable('security_audit_checkpoints', {
  workspaceId: uuid('workspace_id').primaryKey(),
  payload: text('payload').notNull(),
  signature: text('signature').notNull(),
});

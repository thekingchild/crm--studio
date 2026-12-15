import { bigint, jsonb, date, index, integer, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { BrokerageCommand, BrokerageState, BrokerageControl, BrokerageDocument, BrokerageKind, ClientLine } from '@crm-studio/shared';
import { workspaces } from './core.js';
import { customers } from './crm.js';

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

const workspace = () =>
  uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' });
// No client account ID ever enters accounting_accounts or an office mapping.
export const brokerageBooks = pgTable('brokerage_books', {
  workspaceId: workspace().primaryKey(),
  clientBankId: uuid('client_bank_id').notNull().unique(),
  clientFingerprint: text('client_fingerprint').notNull(),
  officeFingerprint: text('office_fingerprint').notNull(),
  officeAccountId: uuid('office_account_id').notNull(),
  controls: jsonb('controls').notNull().$type<Record<BrokerageControl, string>>(),
  currency: text('currency').notNull(),
  setupRevision: integer('setup_revision').notNull(),
});

// One immutable event allocates its entire amount to one placement. The three
// client accounts are subledgers by customer, policy and insurer, never pooled.
export const brokerageEvents = pgTable(
  'brokerage_events',
  {
    id: uuid('id').primaryKey(),
    workspaceId: workspace(),
    clientBankId: uuid('client_bank_id').notNull(),
    setupRevision: integer('setup_revision').notNull(),
    policyId: uuid('policy_id').notNull(),
    customerId: uuid('customer_id').notNull(),
    insurerId: uuid('insurer_id').notNull(),
    revision: integer('revision').notNull(),
    requestId: uuid('request_id').notNull(),
    digest: text('digest').notNull(),
    evidenceHash: text('evidence_hash').notNull(),
    actorId: uuid('actor_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
    postingDate: date('posting_date').notNull(),
    kind: text('kind').notNull().$type<BrokerageKind>(),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    lines: jsonb('lines').notNull().$type<ClientLine[]>(),
    journalId: uuid('journal_id'),
    document: jsonb('document').$type<BrokerageDocument>(),
  },
  t => [
    uniqueIndex('brokerage_post_request_uidx').on(t.workspaceId, t.requestId),
    uniqueIndex('brokerage_evidence_uidx').on(t.workspaceId, t.evidenceHash),
    uniqueIndex('brokerage_policy_revision_uidx').on(t.workspaceId, t.policyId, t.revision),
    index('brokerage_insurer_idx').on(t.workspaceId, t.insurerId, t.policyId),
    index('brokerage_effective_idx').on(t.workspaceId, t.postingDate),
  ],
);
export const brokerageDeliveries = pgTable(
  'brokerage_deliveries',
  {
    workspaceId: workspace(),
    eventId: uuid('event_id')
      .primaryKey()
      .references(() => brokerageEvents.id, { onDelete: 'cascade' }),
    documentId: uuid('document_id').notNull(),
    version: integer('version').notNull(),
    status: text('status').notNull().$type<'pending'>(),
  },
  t => [uniqueIndex('brokerage_document_version_uidx').on(t.workspaceId, t.documentId, t.version)],
);

// One append per accepted command. Issued documents live with the exact
// placement revision that produced them. Stripped archives reserve numbers.
export const brokerageRecords = pgTable(
  'brokerage_records',
  {
    workspaceId: workspace(),
    entityId: uuid('entity_id').notNull(),
    revision: integer('revision').notNull(),
    kind: text('kind').$type<'policy' | 'insurer'>().notNull(),
    setupRevision: integer('setup_revision').notNull(),
    customerId: uuid('customer_id').references(() => customers.id),
    requestId: uuid('request_id').notNull(),
    actorId: uuid('actor_id').notNull(),
    digest: text('digest').notNull(),
    action: text('action').$type<import('@crm-studio/shared').PolicyCommand['action']>().notNull(),
    sequence: integer('sequence'),
    number: text('number'),
    snapshotEnc: text('snapshot_enc'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  t => [
    primaryKey({ columns: [t.workspaceId, t.entityId, t.revision] }),
    uniqueIndex('brokerage_record_request_uidx').on(t.workspaceId, t.requestId),
    uniqueIndex('brokerage_debit_sequence_uidx').on(t.workspaceId, t.sequence),
    uniqueIndex('brokerage_debit_number_uidx').on(t.workspaceId, t.number),
    index('brokerage_customer_idx').on(t.workspaceId, t.customerId),
  ],
);

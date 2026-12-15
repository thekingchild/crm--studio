import { sql } from 'drizzle-orm';
import { check, bigint, jsonb, date, index, integer, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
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

// Keep client statements and allocations out of ordinary accounting ledgers.
// Only the active event IDs are needed to protect a source from reversal.
export const brokerageStatements = pgTable(
  'brokerage_statements',
  {
    workspaceId: workspace(),
    id: uuid('id').primaryKey(),
    fingerprint: text('fingerprint').notNull(),
    matched: uuid('matched').array().notNull(),
    snapshotEnc: text('snapshot_enc'),
  },
  t => [uniqueIndex('brokerage_statement_file_uidx').on(t.workspaceId, t.fingerprint)],
);

// A verified bank movement is either held pending identification or allocated
// to a single placement. Only an allocation can consume the original hold.
export const brokerageEvents = pgTable(
  'brokerage_events',
  {
    id: uuid('id').primaryKey(),
    workspaceId: workspace(),
    clientBankId: uuid('client_bank_id').notNull(),
    setupRevision: integer('setup_revision').notNull(),
    policyId: uuid('policy_id'),
    customerId: uuid('customer_id'),
    insurerId: uuid('insurer_id'),
    originId: uuid('origin_id'),
    adjustment: jsonb('adjustment').$type<{ caseId: string; officeMinor: number; earnedMinor: number }>(),
    settlement: jsonb('settlement').$type<{ transferId: string; disputedMinor: number }>(),
    commission: jsonb('commission').$type<import('@crm-studio/shared').CommissionAmounts>(),
    allocatedMinor: bigint('allocated_minor', { mode: 'number' }),
    revision: integer('revision').notNull(),
    requestId: uuid('request_id').notNull(),
    digest: text('digest').notNull(),
    evidenceHash: text('evidence_hash').notNull(),
    actorId: uuid('actor_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
    postingDate: date('posting_date').notNull(),
    kind: text('kind').notNull().$type<BrokerageKind | 'allocation' | 'unmatched' | import('@crm-studio/shared').CorrectionKind>(),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    lines: jsonb('lines').notNull().$type<ClientLine[]>(),
    journalId: uuid('journal_id'),
    document: jsonb('document').$type<BrokerageDocument>(),
  },
  t => [
    check(
      'brokerage_allocation_scope',
      sql`(${t.kind}='unmatched' and ${t.policyId} is null and ${t.customerId} is null and ${t.insurerId} is null)
      or (${t.kind}<>'unmatched' and ${t.policyId} is not null and ${t.customerId} is not null and ${t.insurerId} is not null)`,
    ),
    uniqueIndex('brokerage_allocation_origin_uidx').on(t.workspaceId, t.originId),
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

// Immutable proof, verification and manual delivery history. Only the row
// creating a reservation carries its bank identity or document numbers.
export const brokerageCollections = pgTable(
  'brokerage_collections',
  {
    workspaceId: workspace(),
    collectionId: uuid('collection_id').notNull(),
    revision: integer('revision').notNull(),
    setupRevision: integer('setup_revision').notNull(),
    policyId: uuid('policy_id'),
    requestId: uuid('request_id').notNull(),
    digest: text('digest').notNull(),
    actorId: uuid('actor_id').notNull(),
    action: text('action').$type<import('@crm-studio/shared').CollectionCommand['action']>().notNull(),
    bankHash: text('bank_hash'),
    eventId: uuid('event_id').references(() => brokerageEvents.id, { onDelete: 'cascade' }),
    receipt: text('receipt'),
    credit: text('credit'),
    snapshotEnc: text('snapshot_enc'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  t => [
    primaryKey({ columns: [t.workspaceId, t.collectionId, t.revision] }),
    uniqueIndex('brokerage_collection_request_uidx').on(t.workspaceId, t.requestId),
    uniqueIndex('brokerage_bank_reference_uidx').on(t.workspaceId, t.bankHash),
    uniqueIndex('brokerage_receipt_number_uidx').on(t.workspaceId, t.receipt),
    uniqueIndex('brokerage_credit_number_uidx').on(t.workspaceId, t.credit),
    uniqueIndex('brokerage_collection_event_uidx').on(t.workspaceId, t.eventId),
    index('brokerage_collection_policy_idx').on(t.workspaceId, t.policyId),
  ],
);

// Rule proposals and independent decisions have a workspace revision stream.
// Each placement has its own dispute and recognition history.
export const brokerageCommissions = pgTable(
  'brokerage_commissions',
  {
    workspaceId: workspace(),
    policyId: uuid('policy_id'),
    revision: integer('revision').notNull(),
    setupRevision: integer('setup_revision').notNull(),
    requestId: uuid('request_id').notNull(),
    actorId: uuid('actor_id').notNull(),
    digest: text('digest').notNull(),
    action: text('action').$type<import('@crm-studio/shared').CommissionCommand['action']>().notNull(),
    ruleVersion: integer('rule_version'),
    effectiveOn: date('effective_on').notNull(),
    eventId: uuid('event_id').references(() => brokerageEvents.id, { onDelete: 'cascade' }),
    snapshotEnc: text('snapshot_enc'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  t => [
    primaryKey({ columns: [t.workspaceId, t.requestId] }),
    uniqueIndex('brokerage_rule_revision_uidx')
      .on(t.workspaceId, t.revision)
      .where(sql`${t.policyId} is null`),
    uniqueIndex('brokerage_commission_revision_uidx').on(t.workspaceId, t.policyId, t.revision),
    uniqueIndex('brokerage_commission_event_uidx').on(t.workspaceId, t.eventId),
  ],
);

// Append-only decisions. Retain the reservation and links even in a stripped archive.
export const brokerageTransfers = pgTable(
  'brokerage_transfers',
  {
    workspaceId: workspace(),
    transferId: uuid('transfer_id').notNull(),
    revision: integer('revision').notNull(),
    requestId: uuid('request_id').notNull(),
    actorId: uuid('actor_id').notNull(),
    setupRevision: integer('setup_revision').notNull(),
    action: text('action').notNull().$type<import('@crm-studio/shared').TransferCommand['action']>(),
    kind: text('kind').notNull().$type<import('@crm-studio/shared').TransferKind>(),
    fingerprint: text('fingerprint').notNull(),
    digest: text('digest').notNull(),
    allocations: jsonb('allocations').notNull().$type<{ policyId: string; amountMinor: number; disputedMinor: number }[]>(),
    bankHash: text('bank_hash'),
    advice: text('advice'),
    snapshotEnc: text('snapshot_enc'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  t => [
    primaryKey({ columns: [t.workspaceId, t.transferId, t.revision] }),
    uniqueIndex('brokerage_transfer_request_uidx').on(t.workspaceId, t.requestId),
    uniqueIndex('brokerage_transfer_bank_uidx').on(t.workspaceId, t.bankHash),
    uniqueIndex('brokerage_advice_uidx').on(t.workspaceId, t.advice),
  ],
);

// Each case has an immutable decision chain. Private instructions and evidence
// are encrypted separately from the allocation and journal links.
export const brokerageCorrections = pgTable(
  'brokerage_corrections',
  {
    workspaceId: workspace(),
    caseId: uuid('case_id').notNull(),
    revision: integer('revision').notNull(),
    policyId: uuid('policy_id').notNull(),
    setupRevision: integer('setup_revision').notNull(),
    requestId: uuid('request_id').notNull(),
    actorId: uuid('actor_id').notNull(),
    action: text('action').notNull().$type<import('@crm-studio/shared').CorrectionCommand['action']>(),
    digest: text('digest').notNull(),
    plan: jsonb('plan').$type<import('@crm-studio/shared').CorrectionPlan>(),
    eventIds: uuid('event_ids').array().notNull(),
    snapshotEnc: text('snapshot_enc'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  t => [
    primaryKey({ columns: [t.workspaceId, t.caseId, t.revision] }),
    uniqueIndex('brokerage_correction_request_uidx').on(t.workspaceId, t.requestId),
    index('brokerage_correction_policy_idx').on(t.workspaceId, t.policyId),
  ],
);

// Immutable, versioned releases, private originals, delivery attempts and renewal reminders.
export const brokerageOutbox = pgTable(
  'brokerage_outbox',
  {
    workspaceId: workspace(),
    stream: text('stream').notNull(),
    revision: integer('revision').notNull(),
    requestId: uuid('request_id').notNull(),
    actorId: uuid('actor_id'),
    digest: text('digest').notNull(),
    snapshotEnc: text('snapshot_enc'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  t => [primaryKey({ columns: [t.workspaceId, t.stream, t.revision] }), uniqueIndex('brokerage_outbox_request_uidx').on(t.workspaceId, t.requestId)],
);

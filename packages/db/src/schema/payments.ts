import { bigint, boolean, date, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { invoices } from './billing.js';
import { users, workspaces } from './core.js';
import { customers } from './crm.js';

export const paymentGatewayConfigs = pgTable(
  'payment_gateway_configs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(), // paystack | flutterwave
    enabled: boolean('enabled').default(false).notNull(),
    ownerConfirmed: boolean('owner_confirmed').default(false).notNull(),
    mode: text('mode').default('test').notNull(), // test | live
    displayName: text('display_name').notNull(),
    publicKey: text('public_key').default('').notNull(),
    secretKeyEnc: text('secret_key_enc'),
    webhookSecretEnc: text('webhook_secret_enc'),
    encryptionKeyEnc: text('encryption_key_enc'),
    supportedCurrenciesJson: jsonb('supported_currencies_json').$type<string[]>().default([]).notNull(),
    isDefault: boolean('is_default').default(false).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    uniqueIndex('payment_gateways_ws_provider_uidx').on(table.workspaceId, table.provider),
    index('payment_gateways_workspace_idx').on(table.workspaceId),
  ],
);

export const offlinePaymentMethods = pgTable(
  'offline_payment_methods',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    methodType: text('method_type').default('bank_transfer').notNull(), // bank_transfer | cash | cheque | mobile_money
    currency: text('currency').default('NGN').notNull(),
    bankName: text('bank_name').default('').notNull(),
    accountName: text('account_name').default('').notNull(),
    accountNumber: text('account_number').default('').notNull(),
    routingCode: text('routing_code').default('').notNull(),
    instructions: text('instructions').default('').notNull(),
    isDefault: boolean('is_default').default(false).notNull(),
    isActive: boolean('is_active').default(true).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    index('offline_payment_methods_workspace_idx').on(table.workspaceId),
    index('offline_payment_methods_ws_currency_idx').on(table.workspaceId, table.currency),
  ],
);

export const payments = pgTable(
  'payments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    invoiceId: uuid('invoice_id')
      .notNull()
      .references(() => invoices.id, { onDelete: 'restrict' }),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'restrict' }),
    offlineMethodId: uuid('offline_method_id').references(() => offlinePaymentMethods.id, { onDelete: 'set null' }),
    receiptNumber: text('receipt_number'),
    provider: text('provider').notNull(), // paystack | flutterwave | offline | manual
    method: text('method').notNull(), // paystack | flutterwave | bank_transfer | cash | cheque | mobile_money | other
    status: text('status').default('pending').notNull(), // pending | pending_verification | succeeded | failed | rejected | refunded | partially_refunded
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    refundedMinor: bigint('refunded_minor', { mode: 'number' }).default(0).notNull(),
    feeMinor: bigint('fee_minor', { mode: 'number' }).default(0).notNull(),
    currency: text('currency').default('NGN').notNull(),
    reference: text('reference').notNull(),
    providerTransactionId: text('provider_transaction_id'),
    webhookEventId: text('webhook_event_id'),
    payerName: text('payer_name').default('').notNull(),
    payerEmail: text('payer_email').default('').notNull(),
    paymentDate: date('payment_date').notNull(),
    notes: text('notes').default('').notNull(),
    proofFileKey: text('proof_file_key'),
    proofFileName: text('proof_file_name'),
    proofFileMime: text('proof_file_mime'),
    rejectionReason: text('rejection_reason'),
    verifiedById: uuid('verified_by_id').references(() => users.id, { onDelete: 'set null' }),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    refundedAt: timestamp('refunded_at', { withTimezone: true }),
    metadataJson: jsonb('metadata_json').$type<Record<string, unknown>>().default({}).notNull(),
    legacyPerfexId: integer('legacy_perfex_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    uniqueIndex('payments_ws_reference_uidx').on(table.workspaceId, table.reference),
    uniqueIndex('payments_webhook_event_uidx').on(table.webhookEventId),
    index('payments_workspace_idx').on(table.workspaceId),
    index('payments_invoice_idx').on(table.invoiceId),
    index('payments_customer_idx').on(table.customerId),
    index('payments_ws_status_idx').on(table.workspaceId, table.status),
  ],
);

export const paymentWebhookEvents = pgTable(
  'payment_webhook_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(), // paystack | flutterwave
    webhookEventId: text('webhook_event_id').notNull(),
    eventType: text('event_type').notNull(),
    reference: text('reference'),
    paymentId: uuid('payment_id').references(() => payments.id, { onDelete: 'set null' }),
    status: text('status').default('processed').notNull(), // processed | ignored | failed
    payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().default({}).notNull(),
    processedAt: timestamp('processed_at', { withTimezone: true }).defaultNow().notNull(),
  },
  table => [
    uniqueIndex('payment_webhook_events_provider_event_uidx').on(table.provider, table.webhookEventId),
    index('payment_webhook_events_workspace_idx').on(table.workspaceId),
  ],
);

export type PaymentGatewayConfigRow = typeof paymentGatewayConfigs.$inferSelect;
export type OfflinePaymentMethodRow = typeof offlinePaymentMethods.$inferSelect;
export type PaymentRow = typeof payments.$inferSelect;
export type PaymentWebhookEventRow = typeof paymentWebhookEvents.$inferSelect;

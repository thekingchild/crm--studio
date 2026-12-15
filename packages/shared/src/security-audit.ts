import { rotationKinds } from './credential-rotation.js';
import { z } from 'zod';
import { PERMISSIONS } from './constants.js';
import { REPORT_TYPES } from './operations.js';

export const auditActions = ['privilege', 'restore', 'export', 'approval', 'integration', 'retention'] as const;
export const auditChannels = ['staff', 'api_key', 'mcp', 'setup'] as const;
export const auditResources = [
  'role',
  'member',
  'api_key',
  'workspace',
  'backup',
  'report',
  'custom_report',
  'data',
  'logs',
  'finance',
  'expense',
  'order',
  'payment',
  'workflow',
  'email',
  'email_piping',
  'whatsapp',
  'gateway',
  'webhook',
  's3',
  'credential_rotation',
  'security',
  'audit',
  'record_access',
  'sign_in_policy',
  'assistant',
  'assistant_provider',
  'customer_summaries',
  'report_questions',
  'overdue_review',
  'document_extraction',
  'reply_suggestions',
  'proposal_drafts',
  'knowledge_answers',
  'privacy',
  'factor_recovery',
  'authenticator',
  'ledger',
  'tax',
] as const;

// Strip unknown properties at every boundary. No free-form strings, user content or opaque metadata.
const values = z.object({
  credentialKind: z.enum(rotationKinds).optional(),
  permissions: z.array(z.enum(PERMISSIONS)).optional(),
  roleId: z.uuid().optional(),
  ownerId: z.uuid().nullable().optional(),
  enabled: z.boolean().optional(),
  status: z
    .enum(['created', 'updated', 'deleted', 'revoked', 'retired', 'restored', 'pending', 'approved', 'rejected', 'submitted', 'draft', 'reimbursed'])
    .optional(),
  decision: z.enum(['approve', 'reject']).optional(),
  format: z.enum(['csv', 'html', 'pdf', 'xlsx', 'gzip', 'json']).optional(),
  dataset: z.enum([...REPORT_TYPES, 'brokerage', 'customers', 'leads', 'catalog', 'expenses', 'invoices', 'estimates']).optional(),
  provider: z.enum(['paystack', 'flutterwave', 'offline']).optional(),
  count: z.int().nonnegative().optional(),
  through: z.int().nonnegative().optional(),
  cutoff: z.iso.datetime().optional(),
});
export const auditChangeSchema = z.object({
  action: z.enum(auditActions),
  resource: z.enum(auditResources),
  resourceId: z.uuid().nullable().default(null),
  before: values.nullable().default(null),
  after: values.nullable().default(null),
});
export type AuditChange = z.input<typeof auditChangeSchema>;
export const auditEventSchema = auditChangeSchema.extend({
  workspaceId: z.uuid(),
  actorId: z.uuid().nullable(),
  channel: z.enum(auditChannels),
  correlationId: z.uuid(),
  timestamp: z.iso.datetime(),
  sequence: z.int().positive(),
});
export type SecurityAuditEvent = z.output<typeof auditEventSchema>;
export const auditQuerySchema = z
  .strictObject({
    actorId: z.uuid().optional(),
    channel: z.enum(auditChannels).optional(),
    action: z.enum(auditActions).optional(),
    resource: z.enum(auditResources).optional(),
    resourceId: z.uuid().optional(),
    correlationId: z.uuid().optional(),
    from: z.iso.datetime().optional(),
    to: z.iso.datetime().optional(),
    beforeSequence: z.coerce.number().int().positive().optional(),
  })
  .refine(q => !q.from || !q.to || Date.parse(q.from) <= Date.parse(q.to));
export type AuditQuery = z.output<typeof auditQuerySchema>;
export const auditCheckpointSchema = z.strictObject({
  workspaceId: z.uuid(),
  payload: z.string().max(1024),
  signature: z.string().regex(/^[0-9a-f]{64}$/),
});
export type AuditCheckpoint = z.output<typeof auditCheckpointSchema>;
export interface AuditPage {
  events: SecurityAuditEvent[];
  next: number | null;
  checkpoint: AuditCheckpoint | null;
  through: number;
  sequence: number;
}
export const auditRetentionSchema = z
  .strictObject({
    cutoff: z.iso.datetime(),
    confirm: z.literal('PRUNE').optional(),
    checkpoint: auditCheckpointSchema.optional(),
  })
  .refine(v => !!v.confirm === !!v.checkpoint);

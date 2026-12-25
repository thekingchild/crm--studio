import { Hono } from 'hono';
import { z } from 'zod';
import {
  mediaQuery,
  reminderSchema,
  reportQuestionSchema,
  runQuestionSchema,
  overdueReviewSchema,
  communicationSelectionSchema,
  documentConfirmationSchema,
  communicationCheckSchema,
  customerDraftSchema,
  confirmCustomerDraftSchema,
  assistantConnectionSchema,
  assistantSettingsSchema,
  assistantReviewSchema,
  portalChangeSchema,
  confirmPortalChangeSchema,
  portalOffersSchema,
  renewalConsentSchema,
  subscriptionChangeSchema,
  acceptSubscriptionChangeSchema,
  publishPriceSchema,
  subscriptionSchema,
  activateSubscriptionSchema,
  auditQuerySchema,
  auditRetentionSchema,
  auditCheckpointSchema,
  APP_DESCRIPTION,
  APP_VERSION,
  setupWorkspaceSchema,
  updateDemoSchema,
  enterDemoSchema,
  switchDemoSchema,
  workspaceAccentSchema,
  APP_NAME,
  updateApiKeyScopesSchema,
  updateContactPortalAccessSchema,
  PORTAL_PERMISSION_KEYS,
  projectReviewSchema,
  reviewCommentSchema,
  reviewMilestoneSchema,
  reviewDecisionSchema,
  PERMISSIONS,
  layoutCommandSchema,
  backupS3DraftSchema,
  backupS3ActivationSchema,
  templateSchema,
  scheduleReportRequestSchema,
  WEBHOOK_EVENT_TYPES,
} from '@crm-studio/shared';
import type { Env } from '../config/env.js';

export function buildOpenApiSpec(appUrl: string) {
  const mediaOperation = (summary: string) => ({
    summary,
    tags: ['Media library'],
    security: [{ sessionCookie: [] }, { bearerApiKey: [] }, { apiKeyHeader: [] }],
    responses: {
      '200': { description: summary },
      '403': { description: 'Insufficient media access' },
      '404': { description: 'File unavailable' },
      '409': { description: 'Revision conflict or storage limit reached' },
    },
  });
  const mediaId = { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } };
  const sharing = { visibility: { type: 'string', enum: ['private', 'team', 'public'] }, teamId: { type: 'string', format: 'uuid' } };
  const revision = { type: 'integer', minimum: 1 };
  const reminderOperation = (summary: string, versioned = false, body = false) => ({
    summary,
    tags: ['Reminders'],
    description: 'Visible reminders only. Creation and edits require the relevant audience permission. Only the author can modify a series.',
    ...(versioned
      ? {
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
            { name: 'revision', in: 'query', required: true, schema: { type: 'integer', minimum: 1 } },
          ],
        }
      : {}),
    ...(body ? { requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(reminderSchema, { io: 'input' }) } } } } : {}),
    responses: {
      [!versioned && body ? '201' : '200']: { description: summary },
      '403': { description: 'Insufficient access' },
      '409': { description: 'Refresh the series and retry' },
    },
  });
  const collectionsOperation = (summary: string, schema?: z.ZodType) => ({
    summary,
    tags: ['Reports'],
    security: [{ sessionCookie: [] }],
    description:
      'Requires staff report, invoice and payment read access. Preview and priority requests each reserve a workspace review. Run requires the exact signed preview within ten minutes. No sharing, delivery or export actions.',
    ...(schema ? { requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(schema, { io: 'input' }) } } } } : {}),
    responses: {
      '200': { description: summary },
      '400': { description: 'Invalid request' },
      '403': { description: 'Disabled or denied' },
      '409': { description: 'Preview changed or expired' },
      '422': { description: 'Clarify question or narrow scope' },
      '429': { description: 'Review limit reached' },
      '503': { description: 'Review unavailable' },
    },
  });
  const customerAssistantOperation = (summary: string, schema?: z.ZodType) => ({
    tags: ['CRM'],
    summary,
    security: [{ sessionCookie: [] }],
    description:
      'Requires customer summaries enabled and a staff session with customers:read. Confirming an edited note requires customers:write. Tasks require projects:read, tasks:read and tasks:write for an active linked project. Each draft can be confirmed once before midnight UTC.',
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
    ...(schema ? { requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(schema, { io: 'input' }) } } } } : {}),
    responses: {
      [schema === confirmCustomerDraftSchema ? '201' : '200']: { description: summary },
      '400': { description: 'Invalid selection or missing confirmation' },
      '403': { description: 'Unavailable or access denied' },
      '404': { description: 'Record unavailable' },
      '409': { description: 'Expired, changed or used draft' },
      '429': { description: 'Workspace limit reached' },
      '503': { description: 'Assistant unavailable' },
    },
  });
  const communicationOperation = (summary: string, schema?: z.ZodType) => ({
    summary,
    tags: ['Helpdesk'],
    security: [{ sessionCookie: [] }],
    description:
      'Requires staff inbox and outbound email permissions, a valid email recipient and per-action owner opt-in. Proposal drafts also require proposal read, write and send permissions. No operation sends or schedules messages.',
    parameters: [{ name: 'thread', in: 'path', required: true, schema: { type: 'string' } }],
    ...(schema ? { requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(schema) } } } } : {}),
    responses: {
      '200': { description: summary },
      '400': { description: 'Invalid selection' },
      '403': { description: 'Access denied or action disabled' },
      '404': { description: 'Source unavailable' },
      '409': { description: 'Check email consent or refresh sources' },
      '429': { description: 'Workspace limit reached' },
      '503': { description: 'Draft unavailable' },
    },
  });
  const subscriptionOperation = (summary: string, schema?: z.ZodType) => ({
    summary,
    tags: ['Billing'],
    description:
      'Requires invoices:read. Writes require invoices:write. Preview and activation also require customers:read and, for conversion, contracts:read. Return the preview token unchanged with the same inputs to activate. Only draft invoices are generated.',
    ...(schema ? { requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(schema, { io: 'input' }) } } } } : {}),
    responses: {
      [schema && schema !== subscriptionSchema ? '201' : '200']: { description: summary },
      '400': { description: 'Invalid terms or unconfirmed conversion' },
      '403': { description: 'Insufficient access' },
      '404': { description: 'Source unavailable' },
      '409': { description: 'Already activated or terms changed' },
    },
  });
  const changeOperation = (summary: string, schema?: z.ZodType) => ({
    ...subscriptionOperation(summary, schema),
    description:
      'Requires invoices:read and customers:read. History requires credit_notes:read. Preview and acceptance require invoices:write. Positive credits also require credit_notes:read and credit_notes:write. Send the preview token and a stable requestId to accept.',
    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
    responses: {
      '200': { description: summary },
      '400': { description: 'Invalid change' },
      '403': { description: 'Insufficient access' },
      '404': { description: 'Unknown subscription or price' },
      '409': { description: 'Conflicting change or stale preview' },
    },
  });
  const portalChangeOperation = (summary: string, schema: z.ZodType) => ({
    post: {
      ...changeOperation(summary, schema),
      tags: ['Engagement & Portal'],
      security: [{ portalCookie: [] }],
      description:
        'Requires invoices and approvals without impersonation. Use an offered target price for an upgrade or downgrade, or omit it for cancellation. Renewal only. Confirm with the same inputs, previewToken, a stable UUID requestId and confirm set to true. Refresh and preview again after a conflict.',
    },
  });
  const auditParams = Object.entries(auditQuerySchema.shape).map(([name, schema]) => ({ name, in: 'query', schema: z.toJSONSchema(schema, { io: 'input' }) }));
  const auditOperation = (summary: string, schema?: z.ZodType) => ({
    summary,
    tags: ['Platform & Webhooks'],
    description: 'Requires a workspace manager staff session. Retention requires the owner.',
    ...(schema
      ? { requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(schema, { io: 'input' }) } } } }
      : { parameters: auditParams }),
    responses: {
      '200': { description: 'Verified workspace result' },
      '400': { description: 'Invalid request' },
      '403': { description: 'Insufficient access' },
      '409': { description: 'Integrity failure or stale retention request' },
    },
  });
  const portalRead = (summary: string, description: string, statement = false) => ({
    get: {
      tags: ['Engagement & Portal'],
      summary,
      description,
      security: [{ portalCookie: [] }],
      ...(statement
        ? {
            parameters: ['from', 'to', 'currency'].map(name => ({
              name,
              in: 'query',
              schema: name === 'currency' ? { type: 'string', pattern: '^[A-Za-z]{3}$' } : { type: 'string', format: 'date' },
            })),
          }
        : {}),
      responses: {
        '200': { description: 'Customer billing result' },
        '400': { description: 'Invalid statement period or currency' },
        '401': { description: 'Portal login required' },
        '403': { description: 'Contact permissions required' },
      },
    },
  });
  const reviewOperation = (summary: string, portal: boolean, version: boolean, schema?: z.ZodType, created = false) => ({
    summary,
    tags: ['Engagement & Portal'],
    security: portal ? [{ portalCookie: [] }] : [{ sessionCookie: [] }, { apiKeyHeader: [] }, { bearerApiKey: [] }],
    description: portal
      ? 'Requires the assigned contact with projects, documents and approvals. Staff impersonation is excluded.'
      : schema === reviewMilestoneSchema
        ? 'Creating a milestone requires projects:write.'
        : 'Review access requires projects:read and customers:read. Changes require projects:write.',
    parameters: (version ? ['id', 'reviewId'] : ['id']).map(name => ({ name, in: 'path', required: true, schema: { type: 'string', format: 'uuid' } })),
    ...(schema
      ? {
          requestBody: {
            required: true,
            content:
              schema === projectReviewSchema
                ? {
                    'multipart/form-data': {
                      schema: {
                        type: 'object',
                        properties: { ...z.toJSONSchema(projectReviewSchema, { io: 'input' }).properties, file: { type: 'string', format: 'binary' } },
                        required: ['milestoneId', 'reviewerId', 'file'],
                      },
                    },
                  }
                : { 'application/json': { schema: z.toJSONSchema(schema, { io: 'input' }) } },
          },
        }
      : {}),
    responses: {
      [created ? '201' : '200']: { description: summary },
      '400': { description: 'Invalid input' },
      '403': { description: 'Insufficient access' },
      '404': { description: 'Review not visible' },
      '409': { description: 'Review changed or file unavailable' },
    },
  });
  const baseUrl = appUrl.replace(/\/+$/, '');
  return {
    openapi: '3.1.0',
    info: {
      title: `${APP_NAME} REST API`,
      version: APP_VERSION,
      description: `${APP_DESCRIPTION} Authenticate with an HTTP-only session cookie, a scoped API Key (\`Authorization: Bearer crm_live_...\` or \`X-API-Key\`), or connect AI agents via Streamable HTTP MCP at \`/mcp\`.`,
    },
    servers: [
      { url: baseUrl, description: 'Primary CRM Studio Deployment' },
      { url: 'http://localhost:4000', description: 'Local Development API' },
    ],
    tags: [
      { name: 'System', description: 'Health probes, metadata, and OpenAPI docs' },
      { name: 'Auth', description: 'First-run setup, sessions, password reset, 2FA/TOTP, members & RBAC' },
      { name: 'Projects & Tasks', description: 'Projects, milestones, tasks, subtasks, comments, teams' },
      { name: 'CRM', description: 'Customers 360°, contacts, vault, custom fields, leads pipeline, web-to-lead, timesheets, expenses' },
      { name: 'Billing', description: 'Numbering, catalog, taxes, currencies, invoices, recurring schedules, estimates, credit notes, PDFs' },
      { name: 'Payments', description: 'Paystack, Flutterwave, offline payment verification, refunds, receipts' },
      { name: 'Engagement & Portal', description: 'Block-based proposals, legal e-sign contracts, client portal' },
      { name: 'Notifications & Helpdesk', description: 'Email, Meta WhatsApp Cloud API, support tickets, knowledge base' },
      { name: 'Reports', description: 'Revenue/MRR, AR Aging, Collections, Custom reports, Tax Summary, P&L, Project Profitability, Utilization, Pipeline' },
      { name: 'Platform & Webhooks', description: 'Scoped API Keys, Idempotency-Key, Outgoing HMAC-SHA256 Webhooks, Audit Logs' },
      { name: 'Migrations', description: 'PerfexCRM migration engine (SQL dump, MySQL, uploads ZIP) & financial reconciliation' },
      { name: 'MCP', description: 'Native Model Context Protocol Streamable HTTP server at /mcp' },
    ],
    components: {
      securitySchemes: {
        bearerApiKey: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'crm_live_*',
          description: 'Scoped API key created in Settings → API & Webhooks',
        },
        apiKeyHeader: {
          type: 'apiKey',
          in: 'header',
          name: 'X-API-Key',
          description: 'Alternative header for Scoped API keys (crm_live_...)',
        },
        portalCookie: { type: 'apiKey', in: 'cookie', name: 'crm_studio_portal_session' },
        sessionCookie: {
          type: 'apiKey',
          in: 'cookie',
          name: 'crm_studio_session',
        },
      },
      parameters: {
        IdempotencyKey: {
          name: 'Idempotency-Key',
          in: 'header',
          required: false,
          description: 'Optional unique key for safe retries on POST/PUT/PATCH requests (24h TTL).',
          schema: { type: 'string', minLength: 8, maxLength: 128 },
        },
      },
      schemas: {
        ErrorResponse: {
          type: 'object',
          required: ['error'],
          properties: {
            error: { type: 'string' },
            code: { type: 'string' },
          },
        },
        ApiKey: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            name: { type: 'string' },
            keyPrefix: { type: 'string', example: 'crm_live_abc1234' },
            scopes: { type: 'array', items: { type: 'string', enum: [...PERMISSIONS] } },
            rateLimitPerMin: { type: 'integer', example: 120 },
            expiresAt: { type: ['string', 'null'], format: 'date-time' },
            lastUsedAt: { type: ['string', 'null'], format: 'date-time' },
            revokedAt: { type: ['string', 'null'], format: 'date-time' },
            createdAt: { type: 'string', format: 'date-time' },
          },
        },
        WebhookEndpoint: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            name: { type: 'string' },
            url: { type: 'string', format: 'uri' },
            secretPreview: { type: 'string' },
            events: { type: 'array', items: { type: 'string', enum: [...WEBHOOK_EVENT_TYPES] } },
            isActive: { type: 'boolean' },
            lastStatusCode: { type: ['integer', 'null'] },
            failureCount: { type: 'integer' },
          },
        },
        CustomerInput: {
          type: 'object',
          required: ['companyName'],
          properties: {
            companyName: { type: 'string' },
            customerType: { type: 'string', enum: ['company', 'individual'] },
            email: { type: 'string', format: 'email' },
            phone: { type: 'string' },
            currency: { type: 'string', example: 'NGN' },
            vatNumber: { type: 'string' },
          },
        },
        InvoiceInput: {
          type: 'object',
          required: ['customerId', 'items'],
          properties: {
            customerId: { type: 'string', format: 'uuid' },
            projectId: { type: ['string', 'null'], format: 'uuid' },
            currency: { type: 'string', example: 'NGN' },
            issueDate: { type: 'string', format: 'date' },
            dueDate: { type: 'string', format: 'date' },
            status: { type: 'string', enum: ['draft', 'sent'] },
            items: {
              type: 'array',
              items: {
                type: 'object',
                required: ['name', 'quantity', 'unitPriceMinor'],
                properties: {
                  name: { type: 'string' },
                  description: { type: 'string' },
                  quantity: { type: 'number' },
                  unitPriceMinor: { type: 'integer', description: 'Price in minor units (kobo/cents)' },
                },
              },
            },
          },
        },
        MigrationJob: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            sourceType: { type: 'string', enum: ['sql_dump', 'mysql'] },
            status: { type: 'string', enum: ['pending', 'analyzing', 'running', 'completed', 'failed'] },
            dryRun: { type: 'boolean' },
            reconciliation: { type: ['object', 'null'] },
          },
        },
      },
    },
    security: [{ bearerApiKey: [] }, { apiKeyHeader: [] }, { sessionCookie: [] }],
    paths: {
      '/health/live': {
        get: {
          tags: ['System'],
          security: [],
          summary: 'Liveness probe',
          responses: { '200': { description: 'Container is alive' } },
        },
      },
      '/health': {
        get: {
          tags: ['System'],
          security: [],
          summary: 'Readiness probe (PostgreSQL, Redis, Gotenberg, Storage)',
          responses: { '200': { description: 'All dependencies ready' }, '503': { description: 'One or more dependencies degraded' } },
        },
      },
      '/api/v1/system/health': {
        get: {
          tags: ['System'],
          security: [{ sessionCookie: [] }],
          summary: 'Workspace administrator health checks, worker heartbeat and last email activity',
          responses: {
            '200': { description: 'Checks and observed timestamps by service' },
            '401': { description: 'Authentication required' },
            '403': { description: 'Staff session with workspace:manage required' },
          },
        },
      },
      '/api/v1/meta': {
        get: {
          tags: ['System'],
          security: [],
          summary: 'Instance capabilities and metadata',
          responses: { '200': { description: 'Platform metadata' } },
        },
      },
      '/api/v1/auth/setup': {
        post: {
          tags: ['Auth'],
          security: [],
          summary: 'Initialize an empty installation with optional prospect demos',
          requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(setupWorkspaceSchema, { io: 'input' }) } } },
          responses: { '201': { description: 'Owner session' }, '409': { description: 'Already initialized' } },
        },
      },
      '/api/v1/auth/demo': {
        post: {
          tags: ['Auth'],
          security: [],
          summary: 'Enter a disposable sample workspace with a sample account',
          requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(enterDemoSchema) } } },
          responses: {
            '200': { description: 'Visitor session and reset time' },
            '403': { description: 'Demo unavailable' },
            '409': { description: 'Sign out first' },
            '429': { description: 'Admission limit reached' },
          },
        },
        put: {
          tags: ['Auth'],
          security: [{ sessionCookie: [] }],
          summary: 'Change the reset interval or permanently deactivate demo access',
          requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(updateDemoSchema) } } },
          responses: {
            '200': { description: 'Updated demo configuration' },
            '403': { description: 'Owner session required' },
            '409': { description: 'Configuration changed or disabled' },
          },
        },
      },
      '/api/v1/auth/demo/switch': {
        post: {
          tags: ['Auth'],
          security: [{ sessionCookie: [] }],
          summary: 'Switch demo accounts in the current sample workspace without restarting its timer',
          requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(switchDemoSchema) } } },
          responses: {
            '200': { description: 'Selected sample account and original reset time' },
            '401': { description: 'The demo has ended' },
            '403': { description: 'An active demo and a valid account in this sample workspace are required' },
            '409': { description: 'The sample data has reset' },
          },
        },
      },
      '/api/v1/auth/workspace-accent': {
        put: {
          tags: ['Auth'],
          security: [{ sessionCookie: [] }],
          summary: 'Set the workspace interface color',
          requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(workspaceAccentSchema) } } },
          responses: { '200': { description: 'Saved color' }, '403': { description: 'Staff session with workspace:manage required' } },
        },
      },
      '/api/v1/auth/login': {
        post: {
          tags: ['Auth'],
          security: [],
          summary: 'Authenticate staff user with email & password (+ optional TOTP)',
          responses: { '200': { description: 'Authenticated session' }, '401': { description: 'Invalid credentials' } },
        },
      },
      '/api/v1/bootstrap': {
        get: {
          tags: ['Projects & Tasks'],
          summary: 'Fetch workspace, projects, tasks, teams, notifications, and activity',
          responses: { '200': { description: 'Workspace bootstrap payload' } },
        },
      },
      '/api/v1/projects': {
        post: {
          tags: ['Projects & Tasks'],
          summary: 'Create project',
          parameters: [{ $ref: '#/components/parameters/IdempotencyKey' }],
          responses: { '201': { description: 'Project created' } },
        },
      },
      '/api/v1/assistant': {
        get: {
          tags: ['Projects & Tasks'],
          security: [{ sessionCookie: [] }],
          summary: 'Read task assistant availability. Owners also see daily workspace usage.',
          responses: { '200': { description: 'Assistant status' }, '403': { description: 'Staff task access required' } },
        },
        put: {
          tags: ['Projects & Tasks'],
          security: [{ sessionCookie: [] }],
          summary: 'Enable or disable the task assistant for the workspace',
          requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(assistantSettingsSchema) } } },
          responses: { '200': { description: 'Assistant status and daily usage' }, '403': { description: 'Owner session required' } },
        },
      },
      '/api/v1/assistant/provider': {
        put: {
          tags: ['Projects & Tasks'],
          security: [{ sessionCookie: [] }],
          summary: 'Test and connect a Chat Completions model or switch to the local mock',
          description: 'Owner only. Connecting consumes one daily review. The key is write-only and must be supplied again when changing connections.',
          requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(assistantConnectionSchema) } } },
          responses: {
            '200': { description: 'Assistant status without credentials' },
            '400': { description: 'Invalid configuration' },
            '403': { description: 'Owner session or assistant opt-in required' },
            '409': { description: 'Settings changed' },
            '429': { description: 'Daily review limit reached' },
            '502': { description: 'Connection test failed' },
          },
        },
      },
      '/api/v1/assistant/collections': { get: collectionsOperation('Check collections assistant availability') },
      '/api/v1/assistant/collections/preview': {
        post: collectionsOperation('Interpret a collections question without reading financial records', reportQuestionSchema),
      },
      '/api/v1/assistant/collections/run': { post: collectionsOperation('Run a confirmed custom collections report', runQuestionSchema) },
      '/api/v1/assistant/collections/priorities': { post: collectionsOperation('Review up to five overdue invoices', overdueReviewSchema) },
      '/api/v1/assistant/documents': {
        get: {
          tags: ['CRM'],
          security: [{ sessionCookie: [] }],
          summary: 'Check invoice and receipt extraction availability',
          responses: { '200': { description: 'Owner opt-in state' }, '403': { description: 'Expense read and write grants required' } },
        },
      },
      '/api/v1/assistant/documents/extract': {
        post: {
          tags: ['CRM'],
          security: [{ sessionCookie: [] }],
          summary: 'Read an invoice or receipt locally for review',
          description:
            'Raw PDF, JPEG or PNG, up to 5 MB and five pages. Expense read and write grants and owner opt-in required. Returns proposed fields, confidence, source excerpts, warnings and a ten-minute review token.',
          requestBody: { required: true, content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } },
          responses: {
            '200': { description: 'Review only' },
            '403': { description: 'Disabled or forbidden' },
            '409': { description: 'Duplicate document' },
            '413': { description: 'File too large' },
            '415': { description: 'Unsupported file' },
            '422': { description: 'Unreadable document' },
            '429': { description: 'Reader busy or daily allowance used' },
            '503': { description: 'Reader unavailable' },
          },
        },
      },
      '/api/v1/assistant/documents/confirm': {
        post: {
          tags: ['CRM'],
          security: [{ sessionCookie: [] }],
          summary: 'Save an explicitly confirmed, reconciled expense draft',
          requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(documentConfirmationSchema, { io: 'input' }) } } },
          responses: {
            '201': { description: 'Expense draft saved' },
            '400': { description: 'Invalid or unbalanced draft' },
            '403': { description: 'Disabled or forbidden' },
            '409': { description: 'Duplicate or expired review' },
          },
        },
      },
      '/api/v1/assistant/communications/{thread}': { get: communicationOperation('List eligible sources and actions for an inbox email') },
      '/api/v1/assistant/communications/{thread}/draft': {
        post: communicationOperation('Suggest editable email text with sources and review warnings', communicationSelectionSchema),
      },
      '/api/v1/assistant/communications/{thread}/check': {
        post: communicationOperation('Recheck the selected sources and consent before preview', communicationCheckSchema),
      },
      '/api/v1/assistant/customers/{id}': { get: customerAssistantOperation('List eligible meetings without their notes') },
      '/api/v1/assistant/customers/{id}/draft': {
        post: customerAssistantOperation('Prepare a dated customer summary with next actions, gaps and sources', customerDraftSchema),
      },
      '/api/v1/assistant/customers/{id}/confirm': {
        post: customerAssistantOperation('Save the reviewed note or create a project task and return its link', confirmCustomerDraftSchema),
      },
      '/api/v1/assistant/review': {
        post: {
          tags: ['Projects & Tasks'],
          security: [{ sessionCookie: [] }],
          summary: 'Request a read-only suggestion for one accessible task',
          description:
            'Requires tasks:read and workspace opt-in. Each provider attempt counts against the daily limit, including retries. Review suggestions manually.',
          requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(assistantReviewSchema) } } },
          responses: {
            '200': { description: 'Suggestion code, cited task ID and key, and mandatory review flag' },
            '400': { description: 'Invalid task selection' },
            '403': { description: 'Assistant disabled or access denied' },
            '404': { description: 'Task unavailable' },
            '409': { description: 'Task changed' },
            '429': { description: 'Review limit reached' },
            '503': { description: 'Assistant unavailable' },
          },
        },
      },
      '/api/v1/tasks': {
        post: {
          tags: ['Projects & Tasks'],
          summary: 'Create task',
          parameters: [{ $ref: '#/components/parameters/IdempotencyKey' }],
          responses: { '201': { description: 'Task created' } },
        },
      },
      '/api/v1/customers': {
        get: {
          tags: ['CRM'],
          summary: 'List CRM customers',
          responses: { '200': { description: 'Array of customers' } },
        },
        post: {
          tags: ['CRM'],
          summary: 'Create customer',
          parameters: [{ $ref: '#/components/parameters/IdempotencyKey' }],
          requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/CustomerInput' } } } },
          responses: { '201': { description: 'Customer created' } },
        },
      },
      '/api/v1/customers/{id}': {
        get: {
          tags: ['CRM'],
          summary: 'Get Customer 360° profile',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          responses: { '200': { description: 'Customer 360° payload' }, '404': { description: 'Not found' } },
        },
      },
      '/api/v1/projects/{id}/milestones': { post: reviewOperation('Create a project milestone', false, false, reviewMilestoneSchema, true) },
      '/api/v1/projects/{id}/reviews': {
        get: reviewOperation('List reviews and eligible reviewers', false, false),
        post: reviewOperation('Request review with a new private upload. Supply replacesId for replacements.', false, false, projectReviewSchema, true),
      },
      '/api/v1/projects/{id}/reviews/{reviewId}/download': { get: reviewOperation('Download a private review version', false, true) },
      '/api/v1/projects/{id}/reviews/{reviewId}/comments': {
        post: reviewOperation('Add a reviewer comment or staff note', false, true, reviewCommentSchema, true),
      },
      '/api/v1/portal/projects/{id}/reviews': { get: reviewOperation('Read assigned reviews and shared comments', true, false) },
      '/api/v1/portal/projects/{id}/reviews/{reviewId}/download': { get: reviewOperation('Download the current version', true, true) },
      '/api/v1/portal/projects/{id}/reviews/{reviewId}/comments': {
        post: reviewOperation('Comment on the current request', true, true, reviewCommentSchema.pick({ body: true }), true),
      },
      '/api/v1/portal/projects/{id}/reviews/{reviewId}/decision': {
        post: reviewOperation('Approve or request changes to the specified version', true, true, reviewDecisionSchema),
      },
      '/api/v1/portal/subscriptions': portalRead(
        'List subscription terms and estimated invoices',
        'Requires invoices. Only approving contacts can see staff-approved options.',
      ),
      '/api/v1/portal/subscriptions/{id}/changes/preview': portalChangeOperation('Preview a change at renewal', portalChangeSchema),
      '/api/v1/portal/subscriptions/{id}/changes/accept': portalChangeOperation('Confirm a change at renewal', confirmPortalChangeSchema),
      '/api/v1/portal/renewals/{id}': {
        post: {
          ...changeOperation('Authorize or withdraw Paystack renewal payments', renewalConsentSchema),
          tags: ['Engagement & Portal'],
          security: [{ portalCookie: [] }],
          description:
            'Primary portal contact with invoice access. Authorization also requires approvals and an eligible verified payment from portal invoices. Impersonation is denied. Use the schedule ID and exact terms returned by GET /portal/invoices.',
        },
      },
      '/api/v1/portal/invoices': portalRead(
        'List invoices and payment history',
        'Requires invoices access. Returns balances per currency, payments and permitted credit allocations. Paid is gross. Pending payments have no effect on outstanding amounts.',
      ),
      '/api/v1/portal/credit-notes': portalRead('List credits and refunds', 'Requires credit notes access. Linked allocations also require invoices access.'),
      '/api/v1/portal/statement': portalRead(
        'Read an account statement',
        'Requires invoice and credit note access. The selected period is inclusive. paidMinor and totalRefundedMinor are gross period amounts. pendingMinor is excluded from the balance.',
        true,
      ),
      '/api/v1/portal/statement/html': portalRead('Preview a statement', 'Requires invoice, credit note and document access.', true),
      '/api/v1/portal/statement/pdf': portalRead('Download a statement', 'Requires invoice, credit note and document access.', true),
      '/api/v1/contacts/{id}/portal': {
        put: {
          tags: ['Engagement & Portal'],
          summary: 'Set, suspend or revoke contact portal access',
          security: [{ sessionCookie: [] }],
          description:
            'Interactive staff with customers:impersonate. Send a complete permission map using ' +
            PORTAL_PERMISSION_KEYS.join(', ') +
            '. Set portalEnabled to false for suspension. Add revoke=true to remove credentials and grants.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(updateContactPortalAccessSchema, { io: 'input' }) } } },
          responses: {
            '200': { description: 'Contact with saved grants' },
            '400': { description: 'Invalid access request' },
            '403': { description: 'Insufficient access' },
          },
        },
      },
      '/api/v1/contacts/{id}/portal/magic-link': {
        post: {
          tags: ['Engagement & Portal'],
          summary: 'Email an enabled contact a one-time portal invitation',
          description: 'Requires customers:write. Link expires after 30 minutes.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          responses: {
            '201': { description: 'Invitation accepted for delivery' },
            '400': { description: 'Sign-in disabled' },
            '503': { description: 'Email unavailable' },
          },
        },
      },
      '/api/v1/leads': {
        get: { tags: ['CRM'], summary: 'Get sales pipeline and leads', responses: { '200': { description: 'Pipeline payload' } } },
        post: {
          tags: ['CRM'],
          summary: 'Create lead',
          parameters: [{ $ref: '#/components/parameters/IdempotencyKey' }],
          responses: { '201': { description: 'Lead created' } },
        },
      },
      '/api/v1/time-entries': {
        get: { tags: ['CRM'], summary: 'List time entries', responses: { '200': { description: 'Time entries' } } },
        post: {
          tags: ['CRM'],
          summary: 'Log manual time entry',
          parameters: [{ $ref: '#/components/parameters/IdempotencyKey' }],
          responses: { '201': { description: 'Time entry recorded' } },
        },
      },
      '/api/v1/expenses': {
        get: {
          tags: ['Expenses'],
          summary: 'List expenses with status, category, customer, project, and billable filters',
          responses: { '200': { description: 'Expenses list' } },
        },
        post: {
          tags: ['Expenses'],
          summary: 'Create an expense with vendor, tax inclusive/exclusive calculation, markup %, and custom fields',
          parameters: [{ $ref: '#/components/parameters/IdempotencyKey' }],
          responses: { '201': { description: 'Expense created' } },
        },
      },
      '/api/v1/billing/plans': {
        get: subscriptionOperation('List plan price versions'),
        post: subscriptionOperation('Publish a new plan or price version', publishPriceSchema),
      },
      '/api/v1/billing/subscriptions/preview': { post: subscriptionOperation('Review subscription terms', subscriptionSchema) },
      '/api/v1/billing/subscriptions/activate': { post: subscriptionOperation('Activate one invoice schedule', activateSubscriptionSchema) },
      '/api/v1/billing/subscriptions/{id}/portal': {
        put: {
          ...changeOperation('Set portal options for this subscription', portalOffersSchema),
          description:
            'Requires invoices:read, invoices:write and customers:read. Send the subscription state revision (initially 0), allowed latest price IDs and whether cancellation is offered. Empty IDs and false withdraw all offers.',
        },
      },
      '/api/v1/billing/subscriptions/{id}/changes': { get: changeOperation('List accepted changes') },
      '/api/v1/billing/subscriptions/{id}/changes/preview': { post: changeOperation('Preview a subscription change', subscriptionChangeSchema) },
      '/api/v1/billing/subscriptions/{id}/changes/accept': { post: changeOperation('Accept a reviewed subscription change', acceptSubscriptionChangeSchema) },
      '/api/v1/invoices': {
        get: { tags: ['Billing'], summary: 'List invoices', responses: { '200': { description: 'Invoices array' } } },
        post: {
          tags: ['Billing'],
          summary: 'Create invoice (with automatic configurable numbering)',
          parameters: [{ $ref: '#/components/parameters/IdempotencyKey' }],
          requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/InvoiceInput' } } } },
          responses: { '201': { description: 'Invoice created' } },
        },
      },
      '/api/v1/estimates': {
        get: { tags: ['Billing'], summary: 'List estimates', responses: { '200': { description: 'Estimates array' } } },
        post: {
          tags: ['Billing'],
          summary: 'Create estimate',
          parameters: [{ $ref: '#/components/parameters/IdempotencyKey' }],
          responses: { '201': { description: 'Estimate created' } },
        },
      },
      '/api/v1/estimates/{id}/convert': {
        post: {
          tags: ['Billing'],
          summary: 'Convert estimate into a linked invoice (+ optional project)',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          responses: { '200': { description: 'Converted invoice' } },
        },
      },
      '/api/v1/credit-notes': {
        get: { tags: ['Billing'], summary: 'List credit notes', responses: { '200': { description: 'Credit notes' } } },
        post: {
          tags: ['Billing'],
          summary: 'Create credit note',
          parameters: [{ $ref: '#/components/parameters/IdempotencyKey' }],
          responses: { '201': { description: 'Credit note created' } },
        },
      },
      '/api/v1/credit-notes/{id}/apply': {
        post: {
          tags: ['Billing'],
          summary: 'Atomically apply credit note balance to an invoice',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          responses: { '200': { description: 'Updated credit note & invoice' } },
        },
      },
      '/api/v1/payments': {
        get: { tags: ['Payments'], summary: 'List payments ledger', responses: { '200': { description: 'Payments array' } } },
        post: {
          tags: ['Payments'],
          summary: 'Record offline / manual payment against an invoice',
          parameters: [{ $ref: '#/components/parameters/IdempotencyKey' }],
          responses: { '201': { description: 'Payment recorded' } },
        },
      },
      '/api/v1/proposals': {
        get: { tags: ['Engagement & Portal'], summary: 'List visual proposals', responses: { '200': { description: 'Proposals' } } },
        post: { tags: ['Engagement & Portal'], summary: 'Create block-based proposal', responses: { '201': { description: 'Proposal created' } } },
      },
      '/api/v1/contracts': {
        get: { tags: ['Engagement & Portal'], summary: 'List contracts', responses: { '200': { description: 'Contracts' } } },
        post: { tags: ['Engagement & Portal'], summary: 'Create contract', responses: { '201': { description: 'Contract created' } } },
      },
      '/api/v1/tickets': {
        get: { tags: ['Notifications & Helpdesk'], summary: 'List support tickets', responses: { '200': { description: 'Tickets' } } },
        post: { tags: ['Notifications & Helpdesk'], summary: 'Create support ticket', responses: { '201': { description: 'Ticket created' } } },
      },
      '/api/v1/backups/s3': {
        get: {
          tags: ['Backups'],
          security: [{ sessionCookie: [] }],
          summary: 'Read S3 destinations and verification status as the workspace owner',
          responses: { '200': { description: 'Connection metadata without credentials' }, '403': { description: 'Owner session required' } },
        },
      },
      '/api/v1/backups/s3/test': {
        post: {
          tags: ['Backups'],
          security: [{ sessionCookie: [] }],
          summary: 'Test a workspace or deployment connection before activation',
          requestBody: {
            required: true,
            content: { 'application/json': { schema: z.toJSONSchema(z.strictObject({ draft: backupS3DraftSchema }), { io: 'input' }) } },
          },
          responses: {
            '200': { description: 'Single-use testId and verifiedAt for this exact draft, valid for ten minutes' },
            '400': { description: 'Invalid draft' },
            '403': { description: 'Owner session required' },
            '409': { description: 'Stale draft' },
            '502': { description: 'Object test failed' },
          },
        },
      },
      '/api/v1/backups/s3/activate': {
        post: {
          tags: ['Backups'],
          security: [{ sessionCookie: [] }],
          summary: 'Activate the tested S3 draft for manual and scheduled archives',
          requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(backupS3ActivationSchema, { io: 'input' }) } } },
          responses: {
            '200': { description: 'Updated connection metadata' },
            '403': { description: 'Owner session required' },
            '409': { description: 'Stale, changed or untested draft' },
          },
        },
      },
      '/api/v1/dashboard/layouts': {
        get: {
          tags: ['Reports'],
          security: [{ sessionCookie: [] }],
          summary: 'Read your layouts, role default and permitted widgets and reports',
          responses: { '200': { description: 'Dashboard layouts with current version' } },
        },
        put: {
          tags: ['Reports'],
          security: [{ sessionCookie: [] }],
          summary: 'Save, select or delete a personal layout',
          description: 'Use the version from GET. Select a null ID to return to the role default. Save a null ID to create a layout.',
          requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(layoutCommandSchema, { io: 'input' }) } } },
          responses: { '200': { description: 'Updated' }, '400': { description: 'Invalid layout' }, '409': { description: 'Conflict or unavailable widget' } },
        },
      },
      '/api/v1/dashboard/templates/{roleId}': {
        parameters: [{ name: 'roleId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        put: {
          tags: ['Reports'],
          security: [{ sessionCookie: [] }],
          summary: 'Publish a role default using built-in widgets or clear it with null',
          requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(templateSchema, { io: 'input' }) } } },
          responses: { '200': { description: 'Updated' }, '400': { description: 'Invalid template' }, '403': { description: 'Role or widgets unavailable' } },
        },
      },
      '/api/v1/reports/custom/saved': {
        get: {
          tags: ['Reports'],
          summary: 'List personal and shared collection reports and workspace teams',
          responses: { '200': { description: 'Report library' } },
        },
        post: {
          tags: ['Reports'],
          summary: 'Save a collection report for yourself or a team',
          responses: { '201': { description: 'Saved definition with revision' } },
        },
      },
      '/api/v1/reports/custom/saved/{id}': {
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        put: {
          tags: ['Reports'],
          summary: 'Update your saved report using its current revision',
          responses: { '200': { description: 'Updated definition' }, '409': { description: 'Stale or unavailable report' } },
        },
        delete: {
          tags: ['Reports'],
          summary: 'Remove your saved report',
          parameters: [{ name: 'revision', in: 'query', required: true, schema: { type: 'string', format: 'uuid' } }],
          responses: { '200': { description: 'Removed' } },
        },
      },
      '/api/v1/reports/custom/saved/{id}/schedule': {
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        get: {
          tags: ['Reports'],
          security: [{ sessionCookie: [] }],
          summary: 'List eligible recipients, delivery settings and latest status for a report you own',
          parameters: [{ name: 'revision', in: 'query', required: true, schema: { type: 'string', format: 'uuid' } }],
          responses: { '200': { description: 'Recipients and optional schedule' }, '404': { description: 'Unavailable or changed report' } },
        },
        put: {
          tags: ['Reports'],
          security: [{ sessionCookie: [] }],
          summary: 'Create, replace, pause or resume scheduled delivery',
          description: 'Use a null version on creation, then the returned schedule version. Supply a local time, IANA time zone and eligible staff IDs.',
          requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(scheduleReportRequestSchema, { io: 'input' }) } } },
          responses: {
            '200': { description: 'Updated schedule and recipients' },
            '400': { description: 'Invalid schedule' },
            '404': { description: 'Unavailable or changed report' },
            '409': { description: 'Stale schedule or ineligible recipients' },
          },
        },
      },
      '/api/v1/reports/custom/saved/{id}/download': {
        get: {
          tags: ['Reports'],
          security: [{ sessionCookie: [] }],
          summary: 'Download the latest scheduled export as its intended recipient',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
            { name: 'link', in: 'query', required: true, schema: { type: 'string', pattern: '^[a-f0-9]{64}$' } },
          ],
          responses: {
            '200': { description: 'CSV, XLSX or PDF attachment' },
            '403': { description: 'Staff session and source permissions required' },
            '404': { description: 'Expired or unavailable download' },
          },
        },
      },
      '/api/v1/reports/custom/{action}': {
        get: {
          tags: ['Reports'],
          summary: 'Run a custom collections report with current viewer permissions',
          parameters: [
            {
              name: 'action',
              in: 'path',
              required: true,
              schema: { type: 'string', enum: ['preview', 'ledger', 'export.csv', 'export.html', 'export.pdf', 'export.xlsx'] },
            },
            {
              name: 'source',
              in: 'query',
              required: true,
              description: 'JSON containing query or saved id and revision',
              schema: { type: 'string', maxLength: 2048 },
            },
            {
              name: 'range',
              in: 'query',
              description: 'Override issue dates on a saved report preview',
              schema: { type: 'string', enum: ['7d', '30d', '90d', 'mtd', 'ytd', '12m', 'all', 'custom'] },
            },
            ...['from', 'to'].map(name => ({
              name,
              in: 'query',
              schema: { type: 'string', format: 'date' },
              description: 'Required with custom preview dates',
            })),
            ...['metric', 'group', 'page'].map(name => ({ name, in: 'query', schema: { type: 'string' }, description: 'Source ledger only' })),
          ],
          responses: {
            '200': { description: 'Preview, ledger or export' },
            '400': { description: 'Invalid query' },
            '403': { description: 'Missing source access' },
            '404': { description: 'Report unavailable' },
            '422': { description: 'Result limit exceeded' },
          },
        },
      },
      '/api/v1/reports/collections': {
        get: {
          tags: ['Reports'],
          summary: 'Compare invoice collections through day 30 by currency',
          parameters: ['from', 'to'].map(name => ({ name, in: 'query', required: true, schema: { type: 'string', format: 'date' } })),
          responses: {
            '200': { description: 'Matched invoice periods and collection measures' },
            '400': { description: 'Invalid range' },
            '403': { description: 'Report, invoice and payment access required' },
          },
        },
      },
      '/api/v1/reports/ar-aging': {
        get: { tags: ['Reports'], summary: 'Accounts Receivable (AR) Aging report (30/60/90+ days)', responses: { '200': { description: 'AR Aging report' } } },
      },
      '/api/v1/reports/revenue-mrr': {
        get: {
          tags: ['Reports'],
          summary: 'Revenue & Recurring MRR report',
          description:
            'Current MRR and ARR in workspace currency, recurringByCurrency for subscriptions and standalone schedules, and subscriptionMovements for the inclusive period through today in original currency minor units.',
          responses: { '200': { description: 'Revenue & MRR report' } },
        },
      },
      '/api/v1/api-keys': {
        get: { tags: ['Platform & Webhooks'], summary: 'List scoped API keys', responses: { '200': { description: 'API keys list' } } },
        post: {
          tags: ['Platform & Webhooks'],
          summary: 'Create a scoped API key (plaintext shown once)',
          responses: { '201': { description: 'API key created' } },
        },
      },
      '/api/v1/api-keys/{id}': {
        patch: {
          tags: ['Platform & Webhooks'],
          summary: 'Replace active API key scopes without rotating the secret',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(updateApiKeyScopesSchema, { io: 'input' }) } } },
          responses: {
            '200': { description: 'Updated API key metadata without the secret' },
            '400': { description: 'Invalid ID or scopes' },
            '403': { description: 'Requires api_keys:manage and each requested scope' },
            '404': { description: 'Active API key not found' },
          },
        },
        delete: {
          tags: ['Platform & Webhooks'],
          summary: 'Revoke an API key',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          responses: { '200': { description: 'API key revoked' } },
        },
      },
      '/api/v1/webhooks/endpoints': {
        get: { tags: ['Platform & Webhooks'], summary: 'List outgoing webhook endpoints', responses: { '200': { description: 'Endpoints list' } } },
        post: {
          tags: ['Platform & Webhooks'],
          summary: 'Register an HMAC-SHA256 outgoing webhook endpoint',
          responses: { '201': { description: 'Endpoint created with signing secret' } },
        },
      },
      '/api/v1/webhooks/deliveries': {
        get: { tags: ['Platform & Webhooks'], summary: 'List outgoing webhook delivery logs', responses: { '200': { description: 'Deliveries list' } } },
      },
      '/api/v1/webhooks/deliveries/{id}/retry': {
        post: {
          tags: ['Platform & Webhooks'],
          summary: 'Retry a delivery or replay a delivered subscription event',
          description:
            'Subscription replays preserve the event ID and payload, recheck endpoint status and event selection, and sign the body again. A pending delivery stays queued.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          responses: { '200': { description: 'Delivery status' }, '404': { description: 'Delivery or endpoint unavailable' } },
        },
      },
      '/api/v1/security-audit/events': { get: auditOperation('Filter verified events, 50 per page') },
      '/api/v1/security-audit/export': { get: auditOperation('Download up to 1,000 filtered events and the signed checkpoint as JSON') },
      '/api/v1/security-audit/verify': {
        post: auditOperation('Check the chain against a saved checkpoint or null', z.strictObject({ checkpoint: auditCheckpointSchema.nullable() })),
      },
      '/api/v1/security-audit/retention': {
        post: auditOperation('Preview by cutoff, then confirm with PRUNE and the current checkpoint', auditRetentionSchema),
      },
      '/api/v1/audit-logs': {
        get: {
          tags: ['Platform & Webhooks'],
          summary: 'Query audit logs (filterable by actorType=mcp_agent|api_key|user)',
          responses: { '200': { description: 'Audit log entries' } },
        },
      },
      '/api/v1/migrations/jobs': {
        get: {
          tags: ['Migrations'],
          summary: 'List PerfexCRM migration jobs and reconciliation reports',
          responses: { '200': { description: 'Migration jobs' } },
        },
      },
      '/api/v1/migrations/perfex/dry-run': {
        post: {
          tags: ['Migrations'],
          summary: 'Analyze a PerfexCRM SQL dump or read-only MySQL connection without writing records',
          responses: { '200': { description: 'Dry-run preview report' } },
        },
      },
      '/api/v1/migrations/perfex/run': {
        post: {
          tags: ['Migrations'],
          summary: 'Run idempotent PerfexCRM import with verbatim numbers, counter fast-forward, and financial reconciliation',
          responses: { '201': { description: 'Migration completed or queued' } },
        },
      },
      '/api/v1/expenses/{id}': {
        get: { tags: ['Expenses'], summary: 'Get expense detail', responses: { '200': { description: 'Expense detail' } } },
        patch: { tags: ['Expenses'], summary: 'Update expense details', responses: { '200': { description: 'Expense updated' } } },
        delete: { tags: ['Expenses'], summary: 'Delete expense', responses: { '200': { description: 'Expense deleted' } } },
      },
      '/api/v1/expenses/{id}/status': {
        post: {
          tags: ['Expenses'],
          summary: 'Transition expense status (draft → submitted → approved/rejected → reimbursed)',
          responses: { '200': { description: 'Expense status updated' } },
        },
      },
      '/api/v1/expenses/{id}/receipt': {
        post: { tags: ['Expenses'], summary: 'Upload expense receipt file (PDF/image)', responses: { '200': { description: 'Receipt attached' } } },
        get: { tags: ['Expenses'], summary: 'Download expense receipt attachment', responses: { '200': { description: 'Receipt binary stream' } } },
      },
      '/api/v1/expenses/{id}/convert-to-invoice': {
        post: {
          tags: ['Expenses'],
          summary: 'Convert a billable expense (with optional markup %) into a customer draft invoice',
          responses: { '201': { description: 'Draft invoice created' } },
        },
      },
      '/api/v1/tickets/sla-policies': {
        get: {
          tags: ['Helpdesk & SLA'],
          summary: 'List SLA tiers/policies (24x7 vs business hours & per-priority targets)',
          responses: { '200': { description: 'SLA policies' } },
        },
        post: { tags: ['Helpdesk & SLA'], summary: 'Create an SLA policy tier', responses: { '201': { description: 'SLA policy created' } } },
      },
      '/api/v1/tickets/sla-contracts': {
        get: {
          tags: ['Helpdesk & SLA'],
          summary: 'List customer & contact SLA contracts with validity periods',
          responses: { '200': { description: 'SLA contracts' } },
        },
        post: {
          tags: ['Helpdesk & SLA'],
          summary: 'Assign an SLA tier to a customer (and optional specific contacts) for a contract period',
          responses: { '201': { description: 'SLA contract created' } },
        },
      },
      '/api/v1/tickets/sla-preview': {
        get: {
          tags: ['Helpdesk & SLA'],
          summary: 'Resolve effective SLA entitlement and deadlines for a customer/contact/priority',
          responses: { '200': { description: 'SLA entitlement preview' } },
        },
      },
      '/api/v1/custom-fields': {
        get: {
          tags: ['Custom Fields'],
          summary: 'List custom field definitions across all 11 application areas',
          responses: { '200': { description: 'Custom field definitions' } },
        },
        post: {
          tags: ['Custom Fields'],
          summary: 'Create a custom field definition (12 field types supported)',
          responses: { '201': { description: 'Custom field created' } },
        },
      },
      '/api/v1/custom-fields/{id}': {
        patch: { tags: ['Custom Fields'], summary: 'Update a custom field definition', responses: { '200': { description: 'Custom field updated' } } },
        delete: { tags: ['Custom Fields'], summary: 'Delete a custom field definition', responses: { '200': { description: 'Custom field deleted' } } },
      },
      '/api/v1/conversations': {
        get: {
          tags: ['Helpdesk'],
          summary: 'List shared conversations and staff-only notes',
          responses: { '200': { description: 'Threads visible to the caller' } },
        },
      },
      '/api/v1/conversations/{id}': {
        patch: {
          tags: ['Helpdesk'],
          summary: 'Update assignment, contact, status or private note with the current revision',
          responses: { '200': { description: 'New revision' }, '409': { description: 'Stale revision' } },
        },
      },
      '/api/v1/conversations/{id}/schedule': {
        post: {
          tags: ['Helpdesk'],
          summary: 'Schedule an email with requestId, body, recipient and UTC sendAt',
          responses: { '201': { description: 'Scheduled reply' }, '409': { description: 'Recipient or request changed' } },
        },
      },
      '/api/v1/conversations/{id}/schedule/{key}/cancel': {
        post: {
          tags: ['Helpdesk'],
          summary: 'Cancel an unclaimed email or dismiss a delivery warning',
          responses: { '200': { description: 'Closed' }, '409': { description: 'Already claimed or unavailable' } },
        },
      },
      '/api/v1/conversations/{id}/convert': {
        post: {
          tags: ['Helpdesk'],
          summary: 'Link one lead, task or ticket using messageId, kind, revision and optional projectId',
          responses: { '200': { description: 'New or existing link' }, '409': { description: 'Refresh the conversation' } },
        },
      },
      '/api/v1/automations/review-policies': {
        get: {
          tags: ['Automations'],
          summary: 'List current approval policies and eligible reviewers',
          responses: { '200': { description: 'Policy options' } },
        },
        post: {
          tags: ['Automations'],
          summary: 'Publish a policy using the previous version or zero for a new policy',
          responses: { '201': { description: 'New policy version' }, '409': { description: 'Version conflict or inactive reviewer' } },
        },
      },
      '/api/v1/automations/executions/{id}/decision': {
        post: {
          tags: ['Automations'],
          summary: 'Approve or reject a specific requestId and execution revision',
          responses: {
            '200': { description: 'Decision accepted' },
            '403': { description: 'Independent reviewer required' },
            '409': { description: 'Request changed or expired' },
          },
        },
      },
      '/api/v1/conversations/{id}/email': {
        post: {
          tags: ['Helpdesk'],
          summary: 'Reply by email with a body and a unique requestId',
          responses: { '200': { description: 'Delivery status' }, '409': { description: 'Check thread identity or consent' } },
        },
      },
      '/api/v1/conversations/{id}/files/{receipt}/{part}': {
        get: {
          tags: ['Helpdesk'],
          summary: 'Download a visible email attachment by zero-based position',
          responses: { '200': { description: 'Attachment bytes' }, '404': { description: 'File unavailable' } },
        },
      },
      '/api/v1/tickets/imap/backfill': {
        post: {
          tags: ['Helpdesk'],
          summary: 'Import the most recent 25 messages per enabled mailbox',
          responses: { '200': { description: 'Sync result' }, '503': { description: 'Worker queue unavailable' } },
        },
      },
      '/api/v1/automations/executions': {
        get: {
          tags: ['Automations'],
          summary: 'Inspect the latest 100 timed workflow runs',
          responses: { '200': { description: 'Step progress and review status' } },
        },
      },
      '/api/v1/automations/executions/{id}/cancel': {
        post: {
          tags: ['Automations'],
          summary: 'Cancel a waiting run or close a review at its current revision',
          responses: { '200': { description: 'Cancelled' }, '409': { description: 'Execution changed or already finished' } },
        },
      },
      '/api/v1/automations/drafts': {
        post: { tags: ['Automations'], summary: 'Save a new inactive workflow draft', responses: { '201': { description: 'Draft' } } },
      },
      '/api/v1/automations/{id}/versions': {
        post: {
          tags: ['Automations'],
          summary: 'Save draft, discard, publish or roll back using the current revision',
          responses: { '200': { description: 'Updated workflow' }, '409': { description: 'Stale or unavailable version' } },
        },
      },
      '/api/v1/automations/simulate': {
        post: {
          tags: ['Automations'],
          summary: 'Preview workflow conditions, recipients and actions using a samplePayload without executing',
          responses: { '200': { description: 'Simulation results' } },
        },
      },
      '/api/v1/automations': {
        get: { tags: ['Automations'], summary: 'List workspace workflow automation rules', responses: { '200': { description: 'Automation rules' } } },
        post: { tags: ['Automations'], summary: 'Create an event-driven automation rule', responses: { '201': { description: 'Automation rule created' } } },
      },
      '/api/v1/automations/{id}/test': {
        post: {
          tags: ['Automations'],
          summary: 'Execute a published rule with real side effects. Use simulate for previews',
          responses: { '200': { description: 'Automation run result' } },
        },
      },
      '/api/v1/automations/runs': {
        get: { tags: ['Automations'], summary: 'List recent automation execution history', responses: { '200': { description: 'Automation runs' } } },
      },
      '/api/v1/settings/custom-code': {
        get: {
          tags: ['Platform & Webhooks'],
          summary: 'Get workspace Custom CSS & JS settings (Workspace, Portal, Public scopes)',
          responses: { '200': { description: 'Custom CSS/JS config' } },
        },
        put: {
          tags: ['Platform & Webhooks'],
          summary: 'Save workspace Custom CSS & JS settings',
          responses: { '200': { description: 'Updated custom CSS/JS config' } },
        },
      },
      '/api/v1/public/custom-code': {
        get: {
          tags: ['Platform & Webhooks'],
          summary: 'Fetch active scoped Custom CSS & JS for runtime injection',
          responses: { '200': { description: 'Scoped CSS/JS payload' } },
        },
      },
      '/api/v1/reports/subscriptions': {
        get: {
          tags: ['Reports'],
          summary: 'Next bills by subscription. Requires reports:read and invoices:read.',
          responses: { '200': { description: 'Subscription rows by currency' } },
        },
      },
      '/api/v1/media': {
        get: {
          ...mediaOperation('List accessible media, team choices and usage'),
          parameters: Object.entries(mediaQuery.shape).map(([name, field]) => ({ name, in: 'query', schema: z.toJSONSchema(field) })),
        },
        post: {
          ...mediaOperation('Upload one file, private by default'),
          requestBody: {
            required: true,
            content: {
              'multipart/form-data': { schema: { type: 'object', required: ['file'], properties: { ...sharing, file: { type: 'string', format: 'binary' } } } },
            },
          },
          responses: {
            '201': { description: 'Uploaded media item' },
            '409': { description: 'Storage limit reached' },
            '413': { description: 'File too large' },
          },
        },
      },
      '/api/v1/media/{id}': {
        patch: {
          ...mediaOperation('Change access or replace the public link for your file'),
          parameters: [mediaId],
          requestBody: {
            required: true,
            content: { 'application/json': { schema: { type: 'object', required: ['visibility', 'revision'], properties: { ...sharing, revision } } } },
          },
        },
        delete: { ...mediaOperation('Delete your file'), parameters: [mediaId, { name: 'revision', in: 'query', required: true, schema: revision }] },
      },
      '/api/v1/media/limit': {
        put: {
          ...mediaOperation('Set the workspace cap in bytes, or null for unlimited'),
          security: [{ sessionCookie: [] }],
          description: 'Workspace owner session only.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { type: 'object', required: ['limitBytes'], properties: { limitBytes: { type: ['integer', 'null'], minimum: 0 } } },
              },
            },
          },
        },
      },
      '/api/v1/media/{id}/content': {
        get: {
          ...mediaOperation('Download an accessible file or image thumbnail'),
          parameters: [mediaId, { name: 'preview', in: 'query', schema: { type: 'integer', enum: [1] } }],
        },
      },
      '/api/v1/public/media/{token}': { get: { ...mediaOperation('Open a published file'), security: [], parameters: [{ ...mediaId, name: 'token' }] } },
      '/api/v1/reminders': { get: reminderOperation('List visible reminders and recipients'), post: reminderOperation('Schedule a reminder', false, true) },
      '/api/v1/reminders/{id}': { put: reminderOperation('Replace a series', true, true), delete: reminderOperation('Delete a series', true) },
      '/api/v1/reminders/{id}/void': { post: reminderOperation('Void a series', true) },
      '/api/v1/reminders/{id}/unvoid': { post: reminderOperation('Restore a series', true) },
      '/api/v1/reminders/{id}/duplicate': { post: reminderOperation('Duplicate a series', true) },
      '/api/v1/auth/connections/mine': {
        get: {
          tags: ['MCP'],
          summary: 'List my API keys and MCP grants',
          security: [{ sessionCookie: [] }],
          responses: { '200': { description: 'Connection metadata only' } },
        },
      },
      '/api/v1/auth/connections/keys': {
        post: {
          tags: ['MCP'],
          summary: 'Create an expiring personal key with a subset of my permissions',
          security: [{ sessionCookie: [] }],
          responses: { '201': { description: 'One-time key display' } },
        },
      },
      '/mcp': {
        post: {
          tags: ['MCP'],
          summary: 'Native Model Context Protocol (MCP) Streamable HTTP endpoint (OAuth or scoped API key, role limits enforced)',
          responses: {
            '200': { description: 'MCP JSON-RPC / Streamable HTTP response' },
            '401': { description: 'OAuth discovery challenge or invalid API key' },
          },
        },
      },
    },
  };
}

export function createOpenApiRoutes(env: Env) {
  const router = new Hono();
  const docsEnabled = env.ENABLE_API_DOCS ?? true;

  router.get('/openapi.json', c => {
    if (!docsEnabled) return c.json({ error: 'API documentation is disabled on this instance.' }, 404);
    // Always derive server origin from validated APP_URL (never spoofable X-Forwarded-Host)
    return c.json(buildOpenApiSpec(env.APP_URL));
  });

  router.get('/docs', c => {
    if (!docsEnabled) return c.json({ error: 'API documentation is disabled on this instance.' }, 404);
    const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${APP_NAME} — API Reference</title>
    <style>
      body { margin: 0; font-family: system-ui, -apple-system, sans-serif; }
    </style>
  </head>
  <body>
    <script
      id="api-reference"
      data-url="/api/openapi.json"
      data-configuration='${JSON.stringify({ theme: 'default', layout: 'modern', hideClientButton: false })}'>
    </script>
    <script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.28.11" crossorigin="anonymous"></script>
  </body>
</html>`;
    return c.html(html);
  });

  return router;
}

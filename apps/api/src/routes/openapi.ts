import { Hono } from 'hono';
import { APP_DESCRIPTION, APP_NAME, PERMISSIONS, WEBHOOK_EVENT_TYPES } from '@crm-studio/shared';
import type { Env } from '../config/env.js';

export function buildOpenApiSpec(appUrl: string) {
  const baseUrl = appUrl.replace(/\/+$/, '');
  return {
    openapi: '3.1.0',
    info: {
      title: `${APP_NAME} REST API`,
      version: '1.0.0',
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
      { name: 'Reports', description: 'Revenue/MRR, AR Aging, Tax Summary, P&L, Project Profitability, Utilization, Pipeline' },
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
      '/api/v1/reports/ar-aging': {
        get: { tags: ['Reports'], summary: 'Accounts Receivable (AR) Aging report (30/60/90+ days)', responses: { '200': { description: 'AR Aging report' } } },
      },
      '/api/v1/reports/revenue-mrr': {
        get: { tags: ['Reports'], summary: 'Revenue & Recurring MRR report', responses: { '200': { description: 'Revenue & MRR report' } } },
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
      '/mcp': {
        post: {
          tags: ['MCP'],
          summary: 'Native Model Context Protocol (MCP) Streamable HTTP endpoint (API-key authenticated, RBAC-enforced)',
          responses: { '200': { description: 'MCP JSON-RPC / Streamable HTTP response' }, '401': { description: 'Invalid or missing API key' } },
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

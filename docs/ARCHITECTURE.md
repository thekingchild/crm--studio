# CRM Studio — System Architecture

## 1. High-Level Topology

```text
                        ┌─────────────────────────────────────────┐
  Internet / HTTPS ───► │  web (Nginx + React 19 Vite SPA :80)    │
                        │    /           -> Static SPA + fallback │
                        │    /api/*      -> proxy api:4000        │
                        │    /health*    -> proxy api:4000        │
                        │    /mcp        -> proxy api:4000        │
                        └───────────────────┬─────────────────────┘
                                            │
                        ┌───────────────────▼─────────────────────┐
                        │  api (Node 22 + Hono :4000)             │
                        │  - REST API v1 + OpenAPI 3.1 / Scalar   │
                        │  - Auth (Staff + Client Portal + OAuth) │
                        │  - Permission-Aware Dashboards          │
                        │  - SSE Live Sync (/api/v1/realtime)     │
                        │  - Native MCP Server (/mcp)             │
                        └──┬──────────┬──────────┬──────────┬─────┘
                           │          │          │          │
             ┌─────────────▼──┐  ┌────▼────┐  ┌──▼──────┐  ┌▼──────────────┐
             │ PostgreSQL 16  │  │ Redis 7 │  │Gotenberg│  │ Local Volume  │
             │ (Drizzle ORM)  │  │ BullMQ  │  │ 8 (PDF) │  │ or S3 / R2    │
             └─────────────▲──┘  └────▲────┘  └──▲──────┘  └▲──────────────┘
                           │          │          │          │
                        ┌──┴──────────┴──────────┴──────────┴─────┐
                        │  worker (BullMQ Background Processors)  │
                        │  - Email / Meta WhatsApp / Webhooks     │
                        │  - PDF Caching / Recurring Invoices     │
                        │  - Overdue Reminders / Contract Alerts  │
                        │  - IMAP Ticket Piping / Perfex Imports  │
                        │  - Scheduled Workspace Backups          │
                        └─────────────────────────────────────────┘
```

## 2. Backend Route Map (`apps/api/src/routes/`)

| Module                 | Base Path                                                                                                                  | Responsibility                                                                                                                 |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `auth.ts`              | `/api/v1/auth/*`                                                                                                           | Setup wizard, login/logout, `/me`, `/profile` (GET/PATCH), `/change-password`, 2FA TOTP, sessions, password reset              |
| `security-access.ts`   | `/api/v1/auth/*`, `/api/v1/security/*`, `/api/v1/client-registrations/*`                                                   | Public auth config, Google OAuth flows, Cloudflare Turnstile, Client Self-Registration & approval queue                        |
| `dashboard.ts`         | `/api/v1/dashboard/summary`                                                                                                | Permission-aware executive dashboard aggregation (Finance, CRM, Engagement, Projects, Helpdesk, Action Center)                 |
| `members.ts`           | `/api/v1/members/*`, `/api/v1/roles/*`                                                                                     | Team invites, role assignment, granular custom RBAC role CRUD                                                                  |
| `pm.ts`                | `/api/v1/workspace`, `/api/v1/projects/*`, `/api/v1/tasks/*`, `/api/v1/notifications/*`                                    | Workspace bootstrap, projects, tasks, subtasks, dependencies, milestones, comments, saved views, activity                      |
| `crm.ts`               | `/api/v1/customers/*`, `/api/v1/leads/*`, `/api/v1/time-entries/*`, `/api/v1/expenses/*`, `/api/v1/procurement/*`          | Customer 360°, contacts, encrypted credential vault, custom fields, lead pipelines, web-to-lead, timers, expenses, procurement |
| `billing.ts`           | `/api/v1/invoices/*`, `/api/v1/estimates/*`, `/api/v1/credit-notes/*`, `/api/v1/recurring-invoices/*`, `/api/v1/billing/*` | Invoicing, multi-currency FX, tax rules, document numbering, PDF templates, catalog, recurring schedules                       |
| `accounting.ts`        | `/api/v1/accounting/*`                                                                                                     | Ledger, statements, settlements and NGN tax approvals and controls                                                             |
| `brokerage.ts`         | `/api/v1/brokerage/{setup,books/preview,preview.pdf,policies,policies/preview.pdf,debit-notes/:number}`                    | Staff setup, role-bound grants, insurers, placements and versioned debit notes                                                 |
| `finance-approvals.ts` | `/api/v1/finance-approvals/*`                                                                                              | Independent discount, credit and refund policies, reviewer decisions and one-time authorizations                               |
| `payments.ts`          | `/api/v1/payments/*`, `/api/v1/webhooks/:provider`                                                                         | Paystack & Flutterwave online checkout + signed webhooks, offline bank proof approval, refunds, receipts                       |
| `engagement.ts`        | `/api/v1/proposals/*`, `/api/v1/contracts/*`, `/api/v1/public/*`                                                           | Block-based proposal builder, legal contracts & SHA-256 e-signature certificates, public share links (`/p/*`)                  |
| `portal.ts`            | `/api/v1/portal/*`                                                                                                         | Client Portal auth (password/magic link), enriched dashboard, profile/preferences/password, projects, billing, tickets         |
| `conversations.ts`     | `/api/v1/conversations`                                                                                                    | Staff-only projection of tickets and customer delivery logs with revision-checked team routing, contact review and notes       |
| `automations.ts`       | `/api/v1/automations/*`                                                                                                    | Versioned workflow definitions, active rules, drafts, read-only simulation and run history                                     |
| `helpdesk.ts`          | `/api/v1/helpdesk/*`, `/api/v1/kb/*`, `/api/v1/public/kb/*`                                                                | Support ticketing, SLA tracking, canned replies, IMAP email piping, Knowledge Base                                             |
| `notifications.ts`     | `/api/v1/notifications/*`                                                                                                  | SMTP/Resend/Postmark/SES email providers, Meta WhatsApp Cloud API templates & delivery logs                                    |
| `reports.ts`           | `/api/v1/reports/*`                                                                                                        | 7 ledger-reconciled financial/CRM/productivity reports with CSV & PDF exports                                                  |
| `backups.ts`           | `/api/v1/backups/*`, `/api/v1/auth/setup/restore*`                                                                         | Portable workspace backups, retention policies, checksum validation, fresh-install restore                                     |
| `platform.ts`          | `/api/v1/api-keys/*`, `/api/v1/webhooks/*`, `/api/v1/audit-logs`                                                           | Scoped API keys (`crm_live_*`), outgoing webhooks with retries, audit log                                                      |
| `migrations.ts`        | `/api/v1/migrations/perfex/*`                                                                                              | PerfexCRM SQL + uploads migration engine & financial reconciliation                                                            |
| `mcp-server.ts`        | `/mcp`                                                                                                                     | Native Streamable HTTP Model Context Protocol server                                                                           |
| `realtime.ts`          | `/api/v1/realtime/events`                                                                                                  | Server-Sent Events (SSE) live workspace synchronization (Redis pub/sub backed)                                                 |

## 3. Background Queues (`apps/worker/src/index.ts`)

| Queue            | Purpose                                                                          |
| ---------------- | -------------------------------------------------------------------------------- |
| `crm-email`      | Asynchronous transactional email delivery with retries & delivery logs           |
| `crm-whatsapp`   | Meta WhatsApp Cloud API message dispatch                                         |
| `crm-pdf`        | Gotenberg HTML-to-PDF rendering & storage caching                                |
| `crm-billing`    | Recurring invoice generation, overdue invoice reminders, contract renewal alerts |
| `crm-helpdesk`   | Scheduled IMAP inbox polling to convert emails into support tickets              |
| `crm-migrations` | Background PerfexCRM SQL/uploads import jobs                                     |
| `crm-webhooks`   | Signed outgoing webhook delivery with exponential backoff & SSRF validation      |

## 4. Database Schema Modules (`packages/db/src/schema/`)

- **Insurance brokerage** uses `brokerage_revisions` (0055). The latest workspace revision determines the state. An empty history means off. Staff sessions receive only effective state, revision and permission names. `GET /api/v1/brokerage/setup` projects configuration and up to 50 changes according to those permissions. Each POST supplies a UUID `requestId`, the expected `revision` and an action from [the shared contract](../packages/shared/src/brokerage.ts). The store serializes changes under the accounting lock, checks the current role and matches retries by actor and command digest. Private snapshots contain the encrypted draft and grants. No generic response cache, public link, notification or worker scan is involved. Preview rendering checks staff access and the requested revision before rendering and again before returning bytes.
- **Brokerage books** use migration 0056. An owner posts proposed numbers to `/api/v1/brokerage/books/preview`, then submits the preview token, numbers, revision and request ID to the setup endpoint with action `provision`. Separate `verifyBank` decisions retain evidence in the encrypted revision. `brokerage_books` binds one restricted register to an existing Office Bank and protected commission and tax accounts. The Client Bank ID never enters the chart. Ordinary channel edits and provisioning take the same accounting lock.
- **Insurers and policies** use [shared commands](../packages/shared/src/brokerage-policies.ts) and [PolicyService](../apps/api/src/services/brokerage-policies.ts). Migration 0057 adds `brokerage_records`. Each command appends one encrypted revision under the workspace accounting lock. The latest revision per entity supplies the register. The request ID, actor, payload digest, setup revision and entity revision protect retries and concurrent edits. Customer deletion and merges check for protected references. Broker access requires an explicit read grant and a current customer assignment. The owner may read all customers with that grant.
- **Debit notes** use the workspace debit prefix and a dedicated sequence. Unique constraints cover both sequence and displayed number. Each issued revision freezes the placement, brand, verified Client Bank instructions and template version. Replacement requires the current note and a reason. The staff download endpoint checks access before and after rendering the requested revision. A failed render can be retried without issuing a number. Setup previews use the same renderer with payment details omitted. The [verification notes](roadmap/phase-seven-checks.md#ins04--insurers-and-policy-debit-notes) cover recovery and invoice isolation.
- **Client movements** enter through the internal [posting service](../apps/api/src/services/brokerage-posting.ts). The caller must resolve an authorised placement and approved limits within the transaction. No generic posting endpoint exists. An immutable `brokerage_events` row carries the actor, date, request and evidence digests, one placement allocation, balanced client lines and any document version or office journal ID. The office journal references the event without bank, customer or policy details. A pending `brokerage_deliveries` row is committed with its document. Period reviews fingerprint the client event IDs without returning client balances. See [the verification notes](roadmap/phase-seven-checks.md#ins03--separate-client-and-office-books).
- **`core.ts`**: `workspaces`, `roles`, `users` (including `prefsJson`, `totpSecretEnc`, `googleSub`), `sessions`, `passwordResetTokens`, `teams`, `teamMembers`
- **`pm.ts`**: `projects`, `projectMembers`, `projectMilestones`, `tasks`, `subtasks`, `taskDependencies`, `taskComments`, `savedViews`, `files`, `notifications`, `activityLogs`
- **Payment channels** use a revisioned workspace map on `accounting_settings`. Migration 0042 and the memory store capture account IDs on source effects before processing. The original system role remains available for FX, tax and reconciliation. Refunds inherit the original effects. Bank, fee and clearing IDs retain their roles after remapping. The payout journal uses the settlement ID as its retry key and the captured bank and clearing IDs as its two accounts. Report import and journal posting are independent.
- **Fixed assets** use the accounting store and workspace posting lock. Migration 0041 adds append-only asset events with unique request and revision keys. The API rechecks the preview, account mappings, revision, balance and open periods before committing the event and its journals together. Memory and PostgreSQL replay the same events. A registration links one manual journal debit or creates a purchase journal. Corrections append reversals and retain original evidence. Register reconciliation compares each mapped asset account against its posted lines.
- **Budgets and cash forecasts** use the planning service and matching memory and Drizzle stores. Migration 0040 adds append-only budget snapshots keyed by workspace, month, currency, basis and version. A separate workspace request key protects retries. The shared comparison function allocates posted income and expense lines in integer minor units. Cash forecasts read open invoices, approved payables and posted cash balances independently of budget targets. The PostgreSQL store reads each set of sources in a repeatable-read transaction. Scenario inputs are transient.
- **Foreign exchange** uses the original currency and rate on each accounting event. Migration 0039 preserves separate allocation rates and balance intervals on individual effects. The shared posting path translates both legs with integer arithmetic. `foreign-exchange.ts` aggregates native source amounts and posted control balances by currency, then checks the preview under the workspace lock before inserting a base-only revaluation and linked reversal. Journal lines retain the closing rate and original carrying amount. Portable backups retain these fields through the existing journal and event tables.
- **`accountingPeriodDecisions`** retains each workspace's numbered closes, snapshots and reopenings. Migration 0038 adds the history table. The existing trigger from migration 0021 serializes incoming accounting events against the workspace posting lock. The store recomputes the checklist under that lock, checks the revision and review token, then writes the decision and date boundary together. Both stores use the same minor-unit trial balance calculation in `period-close.ts`. The portable archive includes decision history.
- **`accounting.ts`** includes `taxReviewVersions`. Each workspace has immutable numbered review snapshots. `taxPolicies` tracks independent approval, activation and history by revision. Invoices and credits retain versioned rates, line treatments and mapped IDs in `live_tax`. Payment metadata preserves the gross settlement, withholding and certificate. Migration 0037 splits posting events for these sources. Memory storage generates the matching journal effects.
- **`finance-approvals.ts`** stores policy versions and review records. Billing, engagement, payments and the recurring worker use the same authorization logic. The active fingerprint includes the workspace, requester, policy version, operation and calculated terms. A conditional revision update claims the approval before execution. Processor reconciliation uses the existing refund intent.
- **`crm.ts`**: `customerGroups`, `customers`, `contacts`, `customerVaultItems`, `customFieldDefinitions`, `leadPipelines`, `leadStages`, `leadSources`, `leads`, `webToLeadForms`, `timeEntries`, `expenseCategories`, `expenseApprovalPolicies`, `suppliers`, `purchaseOrders`, `expenses`, `clientRegistrations`
- **`billing.ts`**: `workspaceCurrencies`, `taxRates`, `catalogItems`, `documentNumberingConfigs`, `estimates`, `invoices`, `creditNotes`, `creditAllocations`, `creditRefunds`, `documentLineItems`, `recurringInvoices`, `billingReminders`
- **`payments.ts`**: `paymentGatewayConfigs`, `offlinePaymentMethods`, `payments`, `paymentWebhookEvents`
- **`engagement.ts`**: `proposalTemplates`, `proposals`, `contractTemplates`, `contracts`, `contractRenewalAlerts`, `documentComments`, `portalSessions`, `portalMagicLinks`, `projectDiscussions`, `portalTickets`, `portalTicketReplies`
- **`operations.ts`**: `emailProviderConfigs`, `whatsappConfigs`, `notificationTemplates`, `notificationDeliveryLogs`, `ticketDepartments`, `cannedReplies`, `kbCategories`, `kbArticles`, `kbArticleVotes`, `emailPipingConfigs`
- **`platform.ts`**: `apiKeys`, `webhookEndpoints`, `webhookDeliveries`, `auditLogs`, `migrationJobs`, `migrationIdMaps`, `backupRuns`

# Changelog

All notable changes to **CRM Studio** are documented in this file.
This project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.13.0] — 2026-12-25

### Media library

- Upload images and documents privately, share with a team, or publish a revocable URL. Browse previews in grid and list views with search, filters, file sizes and sorting.
- Track personal and workspace usage. Owners can set a workspace storage cap or pause uploads.
- Access media through REST and five scoped MCP tools. Portable backups include media and quota settings. Restores make public files private.
- Apply migration `0068` and review publishing permissions for system roles. See the [upgrade steps](docs/OPERATIONS.md#upgrading-from-v1120-to-v1130) and [media guide](docs/MEDIA.md).

## [1.12.0] — 2026-12-23

### Customers and campaigns

- Create and assign multiple groups in the customer editor. Sort or filter the customer table by group. Every customer belongs to **All Group** automatically.
- Save audiences under **Campaigns → Campaign lists**. New campaigns start with All Group and the existing active-customer and email consent filters. Preview recipients before dispatch.
- Compose messages with reorderable rich text, headline, image, linked video, button, callout and divider blocks. Use HTTPS links for hosted media.

### Helpdesk and documents

- Enable the **Acknowledge new IMAP tickets** and **Acknowledge customer replies** presets in Automations. Customize the recipient, subject and rich text with placeholders such as `{{email}}`, `{{ticketNumber}}`, `{{ticketId}}` and `{{subject}}`. Automatic responses use workspace branding.
- Choose **Folio** or **Slate Ledger** in the PDF print settings. Both designs use muted colors and retain your logo.

### Upgrade

Back up the workspace, apply migration `0067` and deploy matching API, worker and web builds. Review active ticket rules before resuming the worker. The worker uses a patched version of domutils for inbound email parsing. See [Operations](https://github.com/thekingchild/crm--studio/blob/v1.12.0/docs/OPERATIONS.md).

## [1.11.3] — 2026-12-19

### Journals

- Choose from ten manual entry types, including bank, cash, contra, opening and write-off entries. Enter amounts in the displayed currency, review totals and fill the difference on a line you choose. Foreign accounts also show their own currency amount.
- Link receivables and customer credits to customers and payables to suppliers. Review the party on the journal, reversal and general ledger, including the CSV export. A bank entry requires a reference number and date.
- Set the journal series in **Settings → Numbering & PDF → Document Numbering → Journal Entries**. The default starts at `ACC-JV-2026-00001` for 2026. Saving a draft reserves its number. Posting updates the ledger. Use payments and credit notes for invoice settlement.

### Prospect demos

- Open client-facing views, preview and print sample invoices, estimates, credit notes, receipts, proposals and contracts in the same demo browser. Save a PDF through the browser print dialog. Each visitor's links expire with the sample workspace.
- Both sample businesses include a posted cash transfer and customer and supplier drafts to review. Staff and demo administrators can create, post and reverse manual entries.

### Security

- The API and worker images now require patched BusyBox packages for CVE-2026-124747. Rebuild both images when upgrading.

### Upgrade

Back up the workspace before applying migration `0066`. Deploy the matching API, worker and web builds. Existing vouchers keep their numbers. See [Operations](https://github.com/thekingchild/crm--studio/blob/v1.11.3/docs/OPERATIONS.md) for verification and recovery steps.

## [1.11.2] — 2026-12-18

### Renewal alerts and reminder integrations

- Open **Reports → Subscriptions** and choose **Remind me**. After you opt in, the personal alert follows each next bill, pauses when billing stops and resumes with a new date. Choose your local time, advance notices and optional email.
- Opt in per reminder to signed creation, update, due, void, restore and deletion webhooks. Private titles, notes, customer names and recipient identities stay out of reminder payloads.

### Document history, help and accounting

- See recent staff actions, timestamps, price and total changes on invoices, estimates, credit notes, expenses, proposals and contracts. Expand a trail to see up to twelve entries. Older invoice events may have summaries only.
- Choose an eligible income or expense account on an invoice, recurring invoice schedule, credit note or expense. Existing defaults remain in effect when no override is selected. Issued billing documents keep their posting account.
- Search contextual workspace and customer portal guides from **Help**. Try both updated demo workspaces for linked alerts, sample accounts and a two-person invoice edit.

### Upgrade

Back up first. Apply migration `0065` before starting the matching API, worker and web builds. Review accounting and reminder permissions. See [Operations](https://github.com/thekingchild/crm--studio/blob/v1.11.2/docs/OPERATIONS.md) for verification and recovery steps.

## [1.11.1] — 2026-12-16

### Team member limits and demo reminders

- Owners can set or clear a team member limit in **Members & Teams**. Active staff and pending invitations use places. The owner and portal contacts are excluded. A warning appears at capacity, and new accounts, invitations and reactivations pause until a place is available.
- Both prospect demos include seven reminders scheduled relative to each visit. Switch accounts to explore private follow-ups, assigned work, team meetings and workspace countdowns.
- Existing workspaces remain unlimited by default. Deploy matching web, API and worker versions. No database migration is required from v1.11.0.

## [1.11.0] — 2026-12-16

### Reminders and reports

- Schedule one-time or recurring reminders, meetings, events and countdowns for yourself, a colleague, a team or the workspace. Combine advance alerts, including 90, 30, 15 and 7 days, with in-app and optional email delivery.
- View upcoming reminders on the dashboard and Calendar. Filter and export occurrences, edit a series, duplicate it, void or restore it, or delete it.
- Review upcoming subscription bills by date, customer, plan, status and currency. Sort the schedule and export filtered results.

### Personal connections and branding

- Connect an OAuth-capable MCP client at `/mcp` with browser approval, or issue an expiring personal key in **Profile → API keys & MCP**. Access follows current role and record restrictions. Manage reminders through MCP.
- Installed app icons use the uploaded workspace logo with built-in fallback icons.

### Upgrade

- Deploy matching web, API and worker versions and apply migration `0064`. Preserve application secrets and check the public HTTPS origin and OAuth discovery routes. Replace keys without an active creator. Review custom reminder permissions and email settings.

## [1.10.1] — 2026-12-16

### Prospect demos

- Explore six full months of financial history plus the current month in both demos. Each includes 17 service invoices, 14 payments, 15 expenses, estimates, credit notes, sales opportunities, projects and time entries.
- Choose **Insurance broker** to follow a premium from collection through commission and insurer remittance. Review a policy renewal and two reconciled bank statements.
- Choose one of four sample accounts at sign-in without a password. Switch roles to submit and approve an expense in the same private workspace. The demo administrator cannot change the owner's settings.
- A persistent **Demo mode** banner counts down to the reset and highlights the final minute. Switching roles preserves the reset deadline.

### Upgrade

- Upgrade the web, API and worker together. No new database migration is required from v1.10.0. Upgrading preserves the existing demo setting. Restarting the API clears temporary demo visits. Live insurance brokerage activation remains on hold.

## [1.10.0] — 2026-12-16

### Appearance and demos

- Set a workspace accent for sign-in, staff and the client portal. Save a personal override or return to the workspace color. New profiles follow the device theme. Existing saved choices are preserved.
- Fresh installations can offer private, resettable professional services or insurance broker demos. Visitors enter from sign-in without staff credentials. Only the signed-in owner can change the interval or permanently deactivate demos. Visitor edits stay in memory and disappear on reset, exit or API restart.

### Insurance brokerage rehearsal

- Rehearse insurer agreements, policy placement, debit notes, receipts, commission, transfers, corrections, separate client money accounting, reconciliation, delivery, renewals and reporting with synthetic data. Live activation remains blocked pending independent business, finance, compliance and provider review.

### Security

- Updated BullMQ’s pinned `semver` dependency to 7.8.6 for [GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6).

### Upgrade

- Back up the database, files and keys. Upgrade the web, API and worker together. Apply migrations `0055`–`0063` from v1.9.0. Existing installations remain private. Use a dedicated new installation for prospect access.

## [1.9.0] — 2026-12-15

### Accounting and permissions

- Owners can grant payment edit and delete permissions separately. Eligible manual receipts require a correction reason. Invoice balances and ledger postings update together. Closed periods, matched entries, refunds, provider transactions and batch allocations stay protected.
- Workspace managers can edit existing offline bank and mobile payment details in Settings. Updated instructions appear on shared invoices and newly generated PDFs.
- The Payments Ledger supports sorting, rolling and calendar periods, custom dates and filtered totals by currency across all pages.
- Restore eligible void invoices. Edit or delete unsigned, unconverted estimates with the appropriate permissions. Estimate emails use the configured subject and body.
- Users with expense read, write and approval permissions can revise eligible approved expenses. The original posting is reversed, the changes and reason are recorded and the revised draft requires fresh approval.

### Documents and settings

- Add and reorder contract clauses. Signing freezes the terms. Shared contracts check the stored document and client signature hashes before issuing a certificate.
- Shared document introductions reflect the current document and recipient. Four redesigned print styles retain scannable QR codes and omit the printed web addresses.
- Find settings with grouped navigation, search and mobile controls.

### Import reliability

- Perfex imports preserve decimal values and large identifiers, validate financial records and currency references before import, and read live MySQL data in a consistent snapshot. Run a dry run and review the financial reconciliation before using imported records.

## [1.8.0] — 2026-12-14

### Accounting and expenses

- Users with expense read, write and approval permissions can choose **Submit and approve**. Configured approval bands and purchase reviews still require independent decisions. Other users can save a draft or submit for review.
- **Accounting → Payment accounts** shows how receipts, clearing balances and fees reach the ledger. Inactive methods cannot be remapped until reactivated. Manual payments check outstanding balances, and batch payments require explicit confirmation to issue a credit for unallocated money.
- Create named, non-overlapping financial years starting in any month. Apply a year to the general ledger and financial reports. Posting locks remain under Period close. Ledger exports now distinguish filtered totals from period totals.
- **Invoices & Credits** supports rolling windows, calendar periods and custom dates. Totals use the full filtered result by currency. Drafts no longer inflate receivables. Overdue balances use the workspace date.
- Administrators with invoice deletion permission can remove standalone void invoices. Linked records, settlements, tax history and recurring invoices remain protected. Posted accounting history and the audit trail are retained.

### Members and customer support

- Staff with member management permission can create accounts directly, suspend access, restore access and remove accounts within their permission scope. Removal revokes access and anonymizes the member record while preserving business history.
- Other users no longer see owner accounts in member lists, assignment pickers or reviewer directories. Invitation links open password setup and activate the account when the password is saved.
- Customers can format ticket descriptions and replies in the portal. Rich text is sanitized and accompanied by plain text.

### Security and upgrade

- Retains route-specific content security policies, unifies production secret validation and updates esbuild. Suspended and removed accounts lose access through sessions and user-linked API keys.
- Back up the workspace and encryption key before upgrading. Deploy matching API, worker and web builds. No new database migration is required for this version. Verify the public APP_URL before sending invitations.

## [1.7.0] — 2026-12-13

### Added

- Owners can configure and test S3 backups, diagnose failed runs, and check service and worker health. The repository includes browser and recovery rehearsals.
- Sales teams can track customer activity, manage opportunities across pipelines, assign follow-ups, and review forecasts.
- Finance teams can reconcile bank statements and gateway reports, review expenses and financial approvals, manage purchase orders and supplier bills, and close or reopen accounting periods. New tools cover foreign exchange, budgets, cash forecasts, fixed assets, and payment channel mapping.
- The shared inbox supports two-way email, scheduled replies, and conversation follow-up. Teams can simulate versioned workflows, review approvals, and schedule custom collections reports.
- Client portal controls cover individual access, statements, billing, and milestone reviews. Invoice subscriptions support plan changes, proration, renewal recovery, signed events, and revenue reporting by currency.
- Staff Home adds personal and team priorities, configurable layouts, and links to underlying records. The installable app supports encrypted offline task titles, optional task alerts, and public link branding. Selected workflows include French translations.
- Optional assistants support task suggestions, customer summaries, reviewed inbox drafts, local invoice and receipt extraction, collections questions, and overdue invoice review.

### Security

- Owners can edit API key scopes, verify signed audit history, restrict customer and opportunity access by role and field, set staff sign-in policies, review privacy requests, and rotate integration credentials.
- Updated the spreadsheet export dependency `fflate` to 0.8.3 to address [GHSA-px8p-9vwx-vf98](https://github.com/advisories/GHSA-px8p-9vwx-vf98).

### Upgrade and rollout

Follow the [v1.7.0 upgrade guide](docs/OPERATIONS.md#upgrading-to-v170) before applying migrations `0027` through `0054`. Keep automatic collection off until provider checks and customer authorization are complete.

Hosted S3 recovery, Flutterwave refunds, and gateway settlement field matching still need provider verification. Live Nigerian tax posting requires business rules and reviewer sign-off. See the [roadmap status](docs/roadmap/scope.json) for deferred work and outstanding checks.

## [1.6.0] — 2026-12-12

### Added

- Double-entry accounting with a numbered Chart of Accounts tree, General Ledger, journals, and scoped MCP tools. Invoices, payments, credit notes, approved expenses, and reimbursements post to the ledger.
- Expense approval and reimbursement permissions, plus a Perfex CRM import workflow with reconciliation and retry checks.
- S3-compatible backup storage with archive verification, catalog restore, and scheduled retention.
- WhatsApp event mappings for proposal, contract, and estimate templates, including a separate mapping for each dynamic button. Delivery requires recorded contact consent.

### Fixed

- The invoice send dialog opens with the rendered email template subject. Email attachments include the invoice PDF when enabled.
- Gateway settlement applies the invoice principal separately from customer and merchant fees. Refunds update the invoice and ledger after verified processor completion.

### Staging limitations

- S3 backup, restore, and retention passed against a local S3-compatible service. Hosted bucket behavior remains unverified. Run the destination probe and a restore drill against your chosen provider before relying on remote backups.
- Flutterwave payment capture passed in sandbox. The sandbox rejected refund requests, so refund initiation and reconciliation were verified with processor-response fixtures. Live Flutterwave refund behavior remains unverified.

See [Upgrade and Recovery](docs/OPERATIONS.md#upgrading-to-v160) before updating.

## [1.5.0] — 2026-12-11

### Added

- WhatsApp sender and template checks, event-to-template mapping, message previews, and provider acceptance IDs. CRM Studio can send while Chatwoot continues to handle inbound conversations.
- Helpdesk queue counts, triage views, reversible ticket Trash, mailbox health, and signed webhooks for tickets created from inbound email.
- Source ledgers for reports, with links to invoices, payments, expenses, time entries, and leads.
- An audience, message, and review flow for campaigns, with personalized previews, test sends, and a saved audience for scheduled deliveries.
- Project task summaries, shared task filters, copyable task links, and navigable week and month timelines with milestones, dependencies, and undated tasks.

### Fixed

- Mobile layouts for contacts, customers, invoices, credit notes, proposals, contracts, and recurring schedules.
- Accurate unread counts and paginated notifications, duplicate email job protection, and delivery feedback for proposal and contract sends.
- Recurring invoice duplication across simultaneous runs, workspace billing totals by currency, and permission checks for customer-facing sends.
- Mailbox credentials require a replacement when connection details change. WhatsApp ticket acknowledgments require a confirmed contact number and opt-in. Provider send limits include separately sent WhatsApp PDFs.
- The web image uses a maintained Nginx base. The API and worker runtime images include Node.js and the app’s production dependencies.

See [Upgrade and Recovery](docs/OPERATIONS.md#upgrading-to-v150) before updating.

## [1.4.0] — 2026-12-10

### Added

- **Simple Tally-Inspired Outgoing Email Layout**:
  - Updated `renderBrandedEmailHtml` in `packages/shared/src/email-layout.ts` with a crisp white canvas, top left-aligned workspace logo (via `resolveEmailLogoUrl`), clean system sans-serif typography, hairline summary tables, and minimal CTAs (`layoutStyle: 'simple' | 'branded' | 'plain'`, defaulting to `'simple'`).
  - Simplified `DEFAULT_NOTIFICATION_TEMPLATES` in `packages/shared/src/operations.ts` (and removed duplicate `invoice.upcoming` seed entries); unified worker alert emails (`apps/worker/src/index.ts`) on `renderBrandedEmailHtml`.
- **Site-Wide Customer & Contact Email Searchability**:
  - Aggregated `contactEmails` and `contactNames` onto `CustomerDto` (`packages/shared/src/crm.ts`, `DrizzleCrmStore`, `MemoryCrmStore`) with shared matching helpers (`apps/api/src/lib/customer-search.ts`).
  - Searching by a company or individual customer's primary email OR any associated contact's email now works across Customers, Invoices, Estimates, Credit Notes, Proposals, Contracts, Payments, Helpdesk Tickets, Global Search (`GET /api/v1/search`), and MCP tools (`search_customers`, `get_customer_360`, `list_invoices`, `list_tickets`).
- **Professional Email Campaigns & Dedicated Sending Email Setup**:
  - Dedicated campaign sender profiles (`campaign_sender_profiles`, **Campaigns → Sender Setup**, and **Notifications** quick link) supporting Workspace Default or isolated SMTP / Resend / Postmark / Amazon SES credentials with daily/hourly caps, batch size, throttle delay, and test delivery.
  - Visual Campaign Builder (`CampaignBuilderModal.tsx`) with TipTap composer, merge tokens (`{{first_name}}`, `{{company}}`, `{{unsubscribe_url}}`, etc.), starter Tally-inspired templates (`campaign_templates`), audience segmentation & preview (`customer_statuses`, `contact_opt_in_only`, `lead_statuses`, `tags`, `manual_emails`), live sandboxed preview, immediate send, cron scheduling (`* * * * *` `campaigns:dispatch-scheduled` worker job), pause/resume/cancel, and duplicate actions.
  - Per-campaign engagement analytics (`CampaignAnalyticsModal.tsx`), 1x1 open tracking pixel, HMAC-signed click tracking redirects, RFC 8058 One-Click unsubscribe & suppression list (`campaign_unsubscribes`), granular RBAC (`campaigns:read|write|send|delete`), MCP tools (`list_campaigns`, `get_campaign_stats`, `create_campaign_draft`), and encrypted backup/restore coverage (`packages/db/drizzle/0012_high_ultimates.sql`).
- **Dashboard Widget Date Range Filters**:
  - Expanded global range selector (`7d`, `30d`, `90d`, `mtd`, `ytd`, `12m`, `all`, `custom` with interactive `<DatePicker />` From/To bounds) and added independent per-widget range overrides (`GET /api/v1/dashboard/staff?section=...&range=...&from=...&to=...`) across Finance, Pipeline, Tasks, Helpdesk (`createdInRange`), and a new Email Campaigns overview KPI card.

### Fixed

- **Saved Helpdesk Ticket Numbering Persistence & Application**:
  - Wired `document_numbering_configs` (`documentType = 'ticket'`) consistently across Staff ticket creation, Client Portal ticket creation (`engagement-store-drizzle.ts`, `engagement-store-memory.ts`), and background IMAP email polling (`allocateWorkerTicketNumber` in `apps/worker/src/imap-poller.ts`).
  - Extended `allocateDocumentNumber` collision checking in `billing-store-drizzle.ts` to cover `proposal`, `contract`, `payment_receipt`, and `ticket`.
  - Added `suffix`, `randomLength`, live preview, and immediate React Query cache invalidation/sync in `HelpdeskSlaPanel.tsx` and `BillingSettingsSection.tsx`.

### Security

- **Campaign SSRF, Credential Isolation & Tracking Integrity**: Enforced DNS-resolving `assertSafeHost` on dedicated SMTP sender hosts, prevented stored credential replay when host/user/provider/key overrides are supplied during sender test requests, added CRLF header sanitization across all transports, enforced `http:`/`https:`-only protocol checks on HMAC-verified click tracking redirects and `safeHttpUrl()` checks in `renderBrandedEmailHtml`, locked sandboxed preview iframes (`sandbox=""`), added CSP + `escapeHtmlText` on public unsubscribe pages, and enforced HMAC-SHA256 worker-to-API authentication on `/internal/campaigns/dispatch-scheduled`.
- **Verification**: `pnpm audit --prod` reports 0 vulnerabilities; added `apps/api/src/v14-features.test.ts` and custom ticket numbering IMAP coverage in `apps/worker/src/worker.test.ts`.

## [1.3.0] — 2026-12-10

### Added

- **Pro Billing Phase 1 — Modern Billing UX & Global Date Picker Card**:
  - Replaced all native browser date inputs across Staff & Portal pages with an interactive `<DatePicker />` calendar popover (quick presets, month/year switcher, clear/today actions, keyboard support).
  - Live Quick-Stats KPI ribbons, inline payment progress bars, quick-filter chips, 1-click **Pull Unbilled Time & Expenses** (`GET /api/v1/billing/unbilled`), **Recurring Invoice Generation History** (`GET /api/v1/billing/recurring/:id/invoices`), enhanced Send modals (CC/BCC, custom email body, PDF attachment toggle), and upgraded Credit Note invoice allocation & cash refund workflows.
- **Pro Billing Phase 2 — Split-Screen Live Editor, Sections, Lump-Sum Payments, Statements & Deposits**:
  - **Split-Screen Live Document Editor**: Real-time side-by-side preview (`<BillingDocumentLivePreview />`) synchronized with invoice/estimate line items, discounts, adjustments, deposits, notes, and PDF template selection.
  - **Line Item Section Headers**: Group line items cleanly under styled `itemType: 'section'` dividers with zero pricing impact in subtotal/tax calculations and rendered PDFs/HTML.
  - **Estimate Deposits & Split Invoicing**: Configure percentage or fixed deposits (`depositType`, `depositValue`, `depositMinor`) with Deposit-Only & Split (Deposit + Balance) conversion modes (`POST /api/v1/estimates/:id/convert`) and automatic 2-stage deposit payment schedules on public estimate acceptance.
  - **Multi-Invoice Lump-Sum Payments**: `POST /api/v1/payments/lump-sum` and `<LumpSumPaymentModal />` supporting manual allocation, FIFO oldest-first auto-allocation, and optional automatic overpayment Credit Note creation.
  - **Branded Customer Statements & 5-Bucket AR Aging**: Running-balance AR ledger and aging summary (Current, 1–30, 31–60, 61–90, 90+ days) across Staff (`GET /api/v1/customers/:id/statement*`, email delivery) and Client Portal (`GET /api/v1/portal/statement*`), with dedicated statement HTML/PDF template (`statement-template.ts`).
  - **Bulk Actions & CSV Export**: Batch Send, Record Lump Sum / Remind / Void / Duplicate / Mark Expired across Invoices and Estimates with partial-failure reporting and CSV export (`POST /api/v1/invoices/bulk`, `POST /api/v1/estimates/bulk`).
  - **Database Migration**: Added `packages/db/drizzle/0011_petite_daredevil.sql` for line-item `item_type` and estimate deposit columns.

### Fixed

- **Helpdesk IMAP Sync Reliability (`cb4ef79`)**: Automatically create individual customer records for unknown external IMAP senders, added `Message-ID` deduplication and auto-responder/self-loop guards in `apps/worker/src/imap-poller.ts`, and added instant **Sync IMAP Now** endpoints (`POST /api/v1/tickets/departments/:id/poll-imap`, `POST /api/v1/tickets/imap/poll`).

### Security

- **Worker IMAP SSRF Guard**: Added DNS-resolving `assertSafeImapHost()` in `ImapFlowClient.connect()` blocking loopback, RFC 1918 private ranges, link-local/metadata IPs, ULA IPv6, and single-label internal service hostnames, plus UUID validation on `POST /api/v1/tickets/departments/:id/poll-imap`.
- **CSV Formula Injection Prevention (CWE-1236)**: Added `csvCell()` / `buildCsv()` in `apps/web/src/lib/csv.ts` neutralizing leading `=`, `+`, `-`, `@`, tab, and carriage-return triggers across bulk Invoice and Estimate CSV exports.
- **PDF/HTML CSS Color Injection Defense-in-Depth**: Enforced `safeCssHexColor()` across all `brandColor` / `coverAccent` interpolations in `statement-template.ts`, `templates.ts`, `report-templates.ts`, `engagement-templates.ts`, and `studio-minimal.ts`; replaced inline `onclick` in `statement-template.ts` with CSP-safe `print-toolbar.js`.
- **Statement Input Validation, Headers & Lump-Sum Bounds**: Added strict `YYYY-MM-DD` calendar-date and 3-letter currency validation in `StatementService`, UUID parameter checks on `/billing/unbilled` and `/customers/:id/statement*`, `Cache-Control: no-store` & `X-Content-Type-Options: nosniff` headers across staff/portal statement HTML & PDF endpoints, and upper caps (`MAX_MONEY_MINOR`, max 200 allocations) on `recordLumpSumPaymentSchema`.
- **Verification**: `pnpm audit --prod` reports 0 vulnerabilities; expanded `apps/api/src/billing-phase2.test.ts` and `apps/worker/src/worker.test.ts` with automated security regression tests.

## [1.2.0] — 2026-12-09

### Added

- **Professional Helpdesk Departments & Per-Department IMAP Routing**: Full CRUD panel (`Settings → Helpdesk Departments` and Helpdesk), email identity (`fromName`, `replyToEmail`, color swatch), default priority, SLA policy targets, auto-assignment modes (`none`, `specific`, `round_robin`, `least_busy`), Client Portal visibility (`isPublic`), safe default reassignment on delete, encrypted per-department IMAP credentials (`backup-service.ts`), and zero-dependency live IMAP connection testing (`POST /api/v1/tickets/departments/:id/test-imap`).
- **Notification Limits, Anti-Spam & WhatsApp Cost Regulation**: Workspace notification policy (`GET/PUT /api/v1/notifications/policy`) and live usage meters (`GET /api/v1/notifications/usage`) regulating per-recipient and workspace Email & WhatsApp daily/hourly/monthly caps, per-event cooldowns, WhatsApp event allowlists, invoice reminder channels, reminder spacing/max counts, quiet hours, contact opt-in enforcement, and `throttled`/`skipped` delivery logs.
- **Privileged Admin Customer Portal Impersonation**: Granular `customers:impersonate` RBAC permission, audited 60-minute impersonation sessions (`POST /api/v1/customers/:id/portal/impersonate`, `POST /api/v1/contacts/:id/portal/impersonate`, `POST /api/v1/portal/impersonation/exit`) that preserve the admin's staff session, block API key/MCP actors and portal password changes during impersonation, and render a sticky amber exit banner in the Client Portal.
- **Searchable, Filterable & Sortable Entity Pickers**: Portal-rendered `<SearchableSelect />` and `<CustomerSelect />` with live search, `A→Z` / `Z→A` / `Default` sorting, keyboard navigation, subtitles, and badges across Invoices, Estimates, Line Items catalog, Payments, Expenses, Project Financials, Helpdesk Tickets, SLA Contracts, Proposals, Contracts, and Project/Task modals.
- **Visual Automation Condition Builder**: Trigger-aware field catalog across all 19 triggers (`GET /api/v1/automations/schema`), 14 operators (`in`, `not_in`, `starts_with`, `ends_with`, `is_empty`, `is_not_empty`, etc.), Match ALL/ANY (`conditionLogic`) toggles, Edit Rule support, plain-English rule summaries, and per-condition test previews.
- **Helpdesk HTML Email & Rich Conversation Support**: Sanitized HTML preservation across IMAP polling (`apps/worker/src/imap-poller.ts`), inbound email piping, DB storage, outbound threading headers (`In-Reply-To`/`References`), and Staff + Client Portal rich-text composers (`<RichTextEditor />`) and renderers (`<SafeHtml />`).
- **Helpdesk Agent Signatures**: Per-agent sanitized rich-text signatures (`helpdeskSignatureHtml`, `helpdeskSignatureAutoInsert`) configurable in **My Profile** and Helpdesk quick modal, automatically appended server-side to public ticket replies and outbound emails (never internal notes).
- **Log Growth & Retention Management**: Composite DB indexes (`0010_medical_doctor_octopus.sql`), dual-store retention policies (`GET /api/v1/logs/overview`, `PUT /api/v1/logs/policy`), hard row caps, notification payload compaction, expired session/token sweeps, dry-run/manual pruning, `.json.gz` archive exports, paginated/searchable activity logs (`GET /api/v1/logs/activity`), daily worker cron (`15 3 * * *`), and **Settings → Logs & Retention** UI.

### Fixed

- **PDF & Print Previews Across the Application**: Moved Nginx `X-Frame-Options: DENY` / `frame-ancestors 'none'` out of the `server {}` block so `/api/` framing headers are not overridden; introduced `<DocumentPreviewModal />` with live unsaved template preview (`POST /api/v1/billing/templates/:key/preview`), report HTML preview (`GET /api/v1/reports/:type/export.html`), and graceful `503 PDF_ENGINE_UNAVAILABLE` handling across Billing, Proposals, Contracts, Certificates, Payments, Receipts, and Reports.

### Security

- **IMAP SSRF & Credential Exfiltration Prevention**: Enforced DNS-resolving `assertSafeHost()` and 64 KB buffer limits in `testImapConnection()`; blocked sending stored IMAP passwords whenever `imapHost`, `imapPort`, or `imapUser` is overridden during connection testing.
- **Preview & Input Validation**: Added strict Zod validation (hex `brandColor`, safe `logoUrl` allowlist) and `invoices:read` RBAC on live PDF template previews, plus `sandbox="allow-same-origin allow-modals"` (scripts disabled) on `<DocumentPreviewModal />` iframes.
- **Audit Log RBAC, Impersonation Idempotency & Defense-in-Depth**: Filtered sensitive security/impersonation audit verbs on `GET /api/v1/logs/activity` unless caller has `workspace:manage` or `api_keys:manage`, excluded `/portal/impersonate`, `/portal/impersonation/`, and `/portal/magic-link` from idempotency caching, blocked `__proto__`/`constructor`/`prototype` traversal in automation condition path resolution, stripped CRLF characters from SMTP/MIME headers, and hardened the worker inbound HTML sanitizer against `<svg>`, `<math>`, `<template>`, and `srcdoc`.
- **Verification**: `pnpm audit --prod` reports 0 vulnerabilities; added 8 end-to-end feature & security regression tests in `apps/api/src/v1-improvements.test.ts` (all 18 API test files / 58 tests green).

## [1.1.1] — 2026-12-09

### Security

- **RBAC Privilege Escalation Fixes**: Blocked promoting members directly to `owner` in `PATCH /api/v1/members/:id/role`, prevented non-owners from modifying their own role, and enforced strict permission-subset checks (`requested ⊆ caller`) across `inviteMember`, `updateMemberRole`, `createRole`, `updateRolePermissions`, and `POST /api/v1/api-keys`.
- **Upload & Inline Rendering Hardening**: Added MIME/extension allowlists, `file-type` magic-byte verification, and active HTML/SVG/XML markup rejection to public offline payment proof uploads (`POST /api/v1/public/invoice/:token/pay/offline`) and branding logo uploads (`POST /api/v1/billing/branding/logo`); switched `GET /api/v1/payments/:id/proof` to `Content-Disposition: attachment` with `nosniff` and `Content-Security-Policy: default-src 'none'; sandbox`; capped public invoice proof uploads to 5 per invoice.
- **Actor-Scoped Idempotency Cache**: Scoped `Idempotency-Key` records by authenticated actor identity & role/scope (including Client Portal sessions) and excluded auth and secret-minting endpoints from response caching.
- **SSRF Protection**: Added DNS-resolving `assertSafeHost()` validation to PerfexCRM MySQL migration connections; hardened `isSafePdfImageSrc()` across PDF templates (blocking single-label Docker hostnames, numeric/hex/private IPs, and SVG data URIs); configured Gotenberg 8 with `--chromium-deny-list`.
- **Auth, 2FA, CSRF & Brute-Force Hardening**: Required current password verification before re-enrolling already-enabled TOTP 2FA on `/api/v1/auth/2fa/setup`; added secondary per-IP password-spraying brute-force limits and extended coverage to `/auth/google/token`, `/auth/2fa/*`, `/auth/change-password`, and `/auth/setup/restore*`; standardized trusted `X-Real-IP` extraction; removed `emailDispatched` enumeration oracle from production `/forgot-password` responses; tightened production missing-Origin CSRF fallback to `Sec-Fetch-Site: same-origin` only; replaced plaintext staff invite passwords in emails with single-use `/reset-password?token=` links; escaped client self-registration fields in HTML emails.
- **DoS & Resource Protection**: Capped backup `gunzipSync()` decompressed output to 150 MB (100 MB compressed), mounted route-aware Hono `bodyLimit` middleware across `/api/v1/*` and `/mcp`, and added pre-buffering multipart `file.size` checks.
- **RBAC Read Guards & Custom Code Access**: Guarded `GET /api/v1/notifications/logs` (`workspace:manage`) and `GET /api/v1/payments/gateways` (`payments:read` / `workspace:manage`); required authentication for `scope=workspace` and `scope=portal` on `/api/v1/public/custom-code`; gated Custom JS editing to `owner` + `ALLOW_CUSTOM_JS` (default `false` in production).
- **Infrastructure, Headers, OpenAPI & CI**: Fixed Nginx `add_header` inheritance in `deploy/nginx.conf` so `/index.html` and `/assets/` always emit security headers + SPA CSP; switched `deploy/Dockerfile.web` to `nginxinc/nginx-unprivileged:1.27-alpine` (port 8080); required `POSTGRES_PASSWORD` & `REDIS_PASSWORD` (`--requirepass`) with `no-new-privileges` and `cap_drop: [ALL]` in `deploy/docker-compose.yml`; pinned Scalar `/api/docs` with CSP, `ENABLE_API_DOCS` toggle, and fixed OpenAPI `APP_URL` origin; added `pnpm audit --prod`, Gitleaks, and Trivy Docker scanning to `.github/workflows/ci.yml`.
- **Dependencies**: Upgraded `drizzle-orm` (`^0.45.4`), `zod` (`^4.6.7`, with Zod v4-safe `partialSchema()`), `@hono/node-server` (`^2.1.11`), `vitest` (`^4.1.12`), and `drizzle-kit` (`^0.31.11`), achieving 0 production advisories in `pnpm audit --prod`.
- **Tests**: Added 9 automated security regression tests in `apps/api/src/security-remediations.test.ts`.

## [1.1.0] — 2026-12-09

### Fixed

- **Public Invoice & Standalone Document Scrolling & Mobile Layout**: Unlocked vertical scrolling on standalone public routes (`/p/invoice/*`, `/p/estimate/*`, `/p/proposal/*`, `/p/contract/*`, `/p/receipt/*`, `/kb/*`) via `:root[data-public-page='true']` override and multi-page `@media print` rules; added mobile-responsive card layout for invoice line items (`<= 640px`) and stacked two-column headers (`<= 720px`).

### Added

- **Professional Expense Management (`apps/web/src/features/crm/ExpensesPage.tsx`, `/api/v1/expenses/*`)**:
  - Vendor/merchant tracking, tax-inclusive & tax-exclusive reclaimable tax engine, receipt file upload/download (`POST/GET /api/v1/expenses/:id/receipt`), approval workflow (`draft → submitted → approved/rejected → reimbursed`), reimbursable staff tracking, recurring expense schedules, billable markup %, 1-click **Convert to Draft Invoice**, custom fields, CSV export, and 5 live KPI cards.
- **Enterprise ITIL Helpdesk — Configurable Ticket Numbering & Customer/Contact SLA Contracts**:
  - Added `'ticket'` to the enterprise document numbering engine (`PATCH /api/v1/billing/numbering/ticket`) with configurable prefix, format modes (`serial`, `date_serial`, `year_serial`, `custom`), `{CLIENT_CODE}` tokens, padding, and reset cycles.
  - Added **SLA Tiers/Policies** (`sla_policies`, `/api/v1/tickets/sla-policies`) supporting 24×7 vs timezone-aware Business Hours calendars, per-priority first-response & resolution targets, automatic SLA clock pause/resume on `on_hold`/`answered`, and auto-seeded ITIL presets (`Standard`, `Business Priority`, `Enterprise 24×7`).
  - Added **Customer & Contact SLA Contracts** (`sla_contracts`, `/api/v1/tickets/sla-contracts`, `/api/v1/tickets/sla-preview`) binding SLA tiers to customers or specific VIP contacts with explicit contract validity periods (`startsAt` → `endsAt`), monthly ticket & support hour allowances, auto-renew flags, and automatic precedence resolution (`contact_contract > customer_contract > default_policy`).
- **Branded Styled HTML Email Notification Templates**:
  - Responsive, email-client-safe branded HTML email wrapper (`packages/shared/src/email-layout.ts`) automatically applied across transactional and event-driven emails with workspace logo/monogram, brand accent color, summary cards, and CTA buttons.
  - Added Desktop/Mobile sandboxed `<iframe>` live preview and **Reset Default** (`POST /api/v1/notifications/templates/reset`) in **Settings → Email & WhatsApp**.
- **Scoped Custom CSS & JavaScript (`Settings → Custom CSS & JS`)**:
  - Independently configurable CSS and explicitly opted-in JS across **Workspace App**, **Client Portal**, and **Public Document/KB Pages** (`GET/PUT /api/v1/settings/custom-code`, `GET /api/v1/public/custom-code?scope=...`) with master kill-switch and per-scope JS safety toggles.
- **Application-Wide Custom Fields (`Settings → Custom Fields`)**:
  - Expanded custom field definitions across all 11 application areas (`customer`, `contact`, `lead`, `project`, `task`, `invoice`, `estimate`, `proposal`, `contract`, `expense`, `ticket`) and 12 field types (`text`, `textarea`, `number`, `currency`, `date`, `datetime`, `select`, `multiselect`, `boolean`, `url`, `email`, `phone`) with table/portal/PDF visibility flags and reusable `<CustomFieldsInputs>` renderer.
- **Event-Driven Workflow Automations (`Settings → Automations`)**:
  - Full automation engine (`automation_rules`, `automation_runs`, `/api/v1/automations/*`) supporting 19 application triggers, multi-condition evaluation, 6 action types (`notify_staff`, `send_email`, `send_whatsapp`, `create_task`, `update_ticket`, `trigger_webhook`), 6 one-click presets, manual test runs, and execution history.
- **OpenAPI 3.1 & Native MCP Server Expansion**:
  - Documented all new Expenses, Helpdesk SLA, Custom Fields, Automations, and Custom Code endpoints in `/api/openapi.json` & `/api/docs`.
  - Added 10 new RBAC-scoped MCP tools on `/mcp`: `list_expenses`, `create_expense`, `update_expense_status`, `list_custom_fields`, `list_tickets`, `create_ticket`, `reply_ticket`, `list_sla_policies`, `list_sla_contracts`, and `list_automations`.
- **Database Migration**: Added `packages/db/drizzle/0009_needy_elektra.sql` and registered new tables in `BackupService`.

## [1.0.0] — 2026-12-09

First production release of **CRM Studio** — a complete single-deployment, self-hosted CRM, Project Management, Invoicing, Payments, Client Portal, Helpdesk, and AI/MCP platform.

### Added

- **User & Client Profile Pages with Persistent Preferences & Settings**:
  - Staff Profile (`/profile`): Identity & bio, avatar accent palette, timezone, role & granular permission inspector, persistent theme/accent/table-density/sidebar-density/landing-page/date-format settings, dashboard widget preferences, granular notification preferences, password change (with strength meter & other-device sign-out), RFC 6238 TOTP 2FA, and active session management (`GET/PATCH /api/v1/auth/profile`, `POST /api/v1/auth/change-password`).
  - Client Portal Profile (`/portal` → Profile & Settings): Personal contact details, primary-contact company & billing address management, portal module permissions overview, persistent display theme/accent/density/timezone/date-format & email/WhatsApp alert preferences, and self-service portal password setup/change (`GET/PATCH /api/v1/portal/profile`, `POST /api/v1/portal/profile/password`).
- **Interactive Permission-Aware Landing Dashboards**:
  - Staff Command Center (`GET /api/v1/dashboard/summary`): Strictly permission-scoped Finance, CRM, Engagement, Projects & Helpdesk aggregation with interactive range toggles (`30D`, `90D`, `YTD`, `12M`), Action Center attention strip, clickable KPI cards, interactive SVG grouped bar charts (Revenue vs. Collections vs. Expenses with toggleable series & hover tooltips), interactive donut charts (Invoice Status & Task Status/Priority), interactive Sales Pipeline Funnel, quick-complete Tasks widget, Project Health bars, Open Receivables, Support Queue, Activity Feed, and inline widget customization.
  - Client Portal Dashboard (`GET /api/v1/portal/dashboard`): Permission-scoped client overview with Action Required strip, KPI summary cards, 6-month Billing & Payment History interactive bar chart, Invoice Status interactive donut chart, Project Delivery Progress cards, Upcoming Milestones tracker, and quick panels for Invoices, Proposals, Contracts, Estimates, and Support Tickets.
- **AI Agent & Operations Documentation**:
  - Added [AGENT.md](AGENT.md), [AGENTS.md](AGENTS.md), [docs/OPERATIONS.md](docs/OPERATIONS.md), and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) detailing installation, environment variables, dual-store patterns, portable & PostgreSQL backup/restore procedures, server-to-server migration, security/RBAC, and troubleshooting.
- **Complete Platform Capabilities Included in v1.0.0**:
  - Workspace Auth, Setup Wizard, Custom Granular Roles & RBAC, Google OAuth, Cloudflare Turnstile, Client Self-Registration with manual/auto approval.
  - CRM Customer 360°, Encrypted Vault, Contacts, Custom Fields, Leads Pipeline & Web-to-Lead Forms.
  - Project Management (Board, List, Table, Calendar, Timeline, Milestones, Files, Time Tracking, Expenses).
  - Visual Block-Based Proposals, Contracts with Legal E-Signatures, Estimates, Invoices, Credit Notes, Multi-Currency FX, Recurring Billing & 4 Gotenberg PDF Templates.
  - Pluggable Payments (Paystack, Flutterwave, Offline Proof Verification, Refunds & Public Receipts).
  - Unified Email & Meta WhatsApp Cloud API Notifications, Helpdesk with SLA & IMAP Piping, Public Knowledge Base & 7 Ledger-Reconciled Analytics Reports (CSV/PDF).
  - Full Portable Workspace Backup & Restore (with Migration Passphrase & Fresh-Install Restore), Automated PostgreSQL Backup/Restore scripts, PerfexCRM Migration Engine, OpenAPI 3.1/Scalar Docs, Scoped API Keys, Outgoing Webhooks, Realtime SSE Sync, Native MCP Server (`/mcp` + `@crm-studio/mcp-stdio`), and Coolify/Easypanel Docker Compose blueprints.

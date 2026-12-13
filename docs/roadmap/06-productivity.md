# Phase 6 · Usability, staff dashboard, mobile access and assisted work

Suggested target **2.1** for optional capabilities. Pull any UX task forward. Apply accessibility, responsive layout and clear errors to every phase from the first change.

**Start here** · [UI components](../../apps/web/src/components/ui.tsx), [theme tokens](../../apps/web/src/styles/tokens.css), [app shell](../../apps/web/src/App.tsx), [billing editor](../../apps/web/src/features/billing/InvoicesPage.tsx), [MCP](../../apps/api/src/services/mcp-server.ts), [engagement](../../apps/web/src/features/engagement/ProposalsPage.tsx).

### UX01 Standardize interaction states

Needs none

- Inventory loading, empty, unavailable, unauthorized and retry states in settings, sales and billing. Create shared accessible patterns for reasons, setup links, guided first actions and field errors.
- Pilot on one settings page and one list. Preserve existing design tokens, density, dark mode and focus on retry. Extend to remaining screens in separately tracked batches.
- Verify keyboard and screen reader access, contrast, focus return and mobile layout. A failed request cannot appear as an empty successful result.

### UX02 Improve tables and keyboard use

Needs none

- Add reusable column visibility, resize, reorder, reset and sorting. Store per-user preferences with schema versions. Keep row actions reachable on narrow screens.
- Add discoverable shortcuts, accessible dialogs and a keyboard equivalent for drag interactions. Integrate CRM08 saved views where enabled.
- Verify a removed column, permission change, keyboard-only operation and compact mode. Hidden data is never fetched solely to preserve a layout.

### UX03 Protect unsaved work

Needs none

- Pilot versioned server drafts and unsaved-change warnings in invoice, proposal and email editors. Separate drafts from issued documents and queued messages.
- Offer recovery after interruption, discard and conflict comparison. Exclude secrets and sensitive provider forms. Purge drafts under a documented policy.
- Verify two tabs editing one draft, validation errors and expired sessions. Recovery cannot send mail, issue a document or overwrite a newer edit.

### UX04 Localize the interface

Needs none

- Inventory hard-coded strings. Introduce translation catalogs, fallback and pluralization. Reuse existing profile locale, regional date, timezone and monetary preferences.
- Pilot one requested language across navigation, forms, validation, notifications and PDFs. Keep stored amounts, document numbers and canonical dates stable.
- Verify missing translations, long labels, locale-specific input and zero-decimal currencies. Compare screen and PDF totals.

## Staff dashboard enhancements

Complete these four batches on staff Home before MOB01. Preserve [REP04 layouts and permissions](phase-five-checks.md#rep04--dashboard-layouts), saved reports and personal overrides. Start with the [dashboard](../../apps/web/src/features/dashboard/StaffDashboardPage.tsx), [layout editor](../../apps/web/src/features/dashboard/LayoutEditor.tsx) and [summary service](../../apps/api/src/services/dashboard-service.ts). Reuse existing measures and check access on the server for every total, record and destination.

**Batch 1 · Priorities and navigation**

### DASH01 Prioritize the dashboard and KPI cards

Needs REP04 UX01

- Group Home into urgent work, primary indicators and supporting detail. For owners, lead with net collections, outstanding receivables, pipeline value, net profit and active customers. Adapt the selection to each role.
- Keep secondary metrics available. Give each primary card a clear unit, time basis and source link. Distinguish zero, unavailable and restricted data. Add comparisons in DASH04.
- Verify the first screen with busy, empty and restricted workspaces. Check long names, large amounts, dark mode and existing saved layouts.

### DASH02 Turn alerts into a Today panel

Needs DASH01 CRM01

- Extend the action center with overdue invoices, payment proofs awaiting review, lead follow-ups, overdue tasks, expiring contracts and breached support deadlines. Separate personal work from team responsibilities.
- Sort by urgency and due date. Show permitted amounts by currency, counts, next actions and links. Keep approval and communication in the existing review flows.
- Verify two overdue invoices totalling ₦430,000 among three open invoices totalling ₦750,000. Check timezone boundaries, duplicate alerts, completed work and revoked access.

### DASH03 Open the records behind each indicator

Needs DASH02 UX02

- Carry status, pipeline stage, period, currency and relevant scope from alerts, cards and chart selections into filtered lists or reports. Open individual tickets, tasks and documents by ID.
- Preserve the active dashboard, filters, scroll position and keyboard focus on return. Handle stale links and permission changes without exposing hidden records.
- Verify the DASH02 alert opens only the two overdue invoices. Reconcile chart selections with destination totals and test Back, keyboard activation and direct links.

**Batch 2 · Comparisons, finance and charts**

### DASH04 Compare reporting periods

Needs DASH03 REP01

- Define previous windows for rolling, calendar and custom dates. Show the exact periods compared. Label current balances separately and compare snapshots only where history exists.
- Show absolute change, percentage change and a small trend chart on eligible indicators. Explain whether an increase is favourable. Handle zero baselines, partial periods and missing history explicitly.
- Verify month ends, leap years, user timezones, date overrides and currency boundaries against the underlying reports. Never report a missing comparison as zero growth.

### DASH05 Improve financial indicators and forecasts

Needs DASH04 FIN11 SUB05

- Show revenue, expenses, receivables aging, recurring revenue and churn using the existing report definitions. Link 30, 60 and 90-day cash forecasts to FIN11 assumptions and distinguish forecasts from actuals.
- Separate receipts during a period from the share of invoices issued in that period that have been settled. Explain the denominator and treatment of older invoices, credits and refunds. Label missing exchange rates and preserve original currencies.
- Verify an older invoice paid this month, partial receipts, reversals, zero-decimal currencies and missing rates. Reconcile amounts in integer minor units with the relevant ledgers and forecasts.

### DASH06 Make charts readable and interactive

Needs DASH05

- Improve revenue, expense, invoice status, pipeline and conversion charts. Move legends below narrow charts, keep monetary values intact and display category names, units and dates.
- Provide exact values and record links on focus, tap and pointer interaction. Offer a tabular alternative and avoid relying on colour alone.
- Verify long labels, large amounts, empty and single-point series, keyboard use and screen reader output. Match chart totals and selections to DASH03 destinations.

**Batch 3 · Personal layouts, operations and goals**

### DASH07 Personalize layouts and individual indicators

Needs DASH06

- Extend REP04 to pin, hide and reorder individual indicators. Reuse widget drag, resize and keyboard controls. Support saved date preferences and separate narrow and wide placements.
- Offer starter layouts for owners, finance, sales, project managers and support. Preserve existing personal choices when a role template changes and provide a clear reset.
- Verify old layouts, concurrent edits, role changes, keyboard reordering, narrow-screen overrides and backup restoration. Hidden indicators must respect current permissions.

### DASH08 Surface sales and customer follow-ups

Needs DASH07 CRM06

- Show top customers by revenue, concentration, inactivity and retention. Define the comparison period, active customer criteria and currency basis.
- Show leads going cold, expected closures and sales conversion trends. Reuse CRM activity and forecast rules, explain thresholds and link to the contributing records.
- Verify repeat deals, reopened leads, customers without activity, mixed currencies and restricted customer access. Reconcile conversion and forecast figures with CRM06.

### DASH09 Show project risks and team workload

Needs DASH07

- Highlight at-risk projects, upcoming milestones, overdue deliverables and today’s tasks and meetings. Show the reason for each risk and link to the relevant work.
- Summarize team workload and billable versus non-billable time using permitted assignments and time entries. Distinguish missing estimates from zero effort.
- Verify shared assignments, unassigned work, completed and archived projects, overdue boundaries and limited team visibility. Reconcile totals without double counting.

### DASH10 Track business goals

Needs DASH08 DASH09

- Show monthly revenue, collections, sales conversion, project delivery and customer retention against targets. Reuse CRM06 targets and FIN11 budgets where definitions match.
- Define who can set targets, their period, scope, unit and currency. Show actuals, remaining gap and progress with links to sources. Distinguish unset targets from zero.
- Verify target edits, period rollover, overachievement, missing targets, restricted access and reconciliation with the underlying sales, finance and delivery figures.

**Batch 4 · Mobile access and localization**

### DASH11 Improve mobile layout and accessibility

Needs DASH10

- Collapse the date choices into a period selector on narrow screens. Consolidate creation actions under Create and move layout controls into a secondary menu. Keep urgent work, deadlines and compact indicators near the top.
- Support touch, keyboard and screen reader use throughout. Use native links and buttons for interactive rows, visible focus, accessible names and alternatives to hover and drag.
- Verify at 360 and 390 pixels and on desktop with zoom, long labels, dark mode and slow loading. Complete the overdue invoice journey and return without losing context or requiring horizontal page scrolling.

### DASH12 Localize the staff dashboard

Needs DASH10 UX04

- Extend the UX04 English and French (France) catalog to dashboard headings, dates, alerts, chart labels, tooltips, layout controls, goals, empty states, errors and accessible names.
- Use profile locale, date format, timezone and week start. Preserve user-defined names, document references, stored filters, canonical dates and monetary values.
- Verify language switching, fallback, plural forms, long French labels, month boundaries, NGN and XOF on desktop and mobile. Compare dashboard and linked report totals in both languages.

**Dashboard exit** · Repeat the Today → filtered invoices → Home journey in both languages on desktop and mobile. Record role coverage, reconciled totals, keyboard and screen reader checks, saved-layout compatibility and rollback guidance in the [phase handoff](phase-six-checks.md).

## Mobile access

### MOB01 Make the application installable

Needs DASH11 DASH12

- Add a manifest, icons, update prompt and offline shell. Cache only versioned public assets by default. Keep private responses and generated files out of shared caches.
- Test the main journeys on narrow screens, slow connections and installed mode. Add opt-in push notifications with minimal content, device revocation and permission checks on open.
- Verify update, sign-out, shared device and revoked notification access. No previous user's information appears offline.

### MOB02 Recover selected offline drafts

Needs MOB01 UX03

- Select a low-sensitivity form first. Define local data limits, device opt-in, account isolation, expiry and an explicit discard path before adding offline storage.
- Synchronize drafts with version checks and a user-visible conflict flow. Keep financial posting, sending and approvals online.
- Verify network changes, conflicting revisions, logout and workspace switching. Reconnection cannot submit a draft automatically.

## Assisted work

### AI01 Establish a permission-aware assistant

Needs none

- Choose an approved provider and document cost limits, data handling and workspace opt-in. Start with a mock and a read-only allowlist using existing service permissions.
- Minimize context, exclude secrets, treat retrieved text as untrusted and cite authorized records. Add a disable switch, usage accounting and explicit human review for proposed actions.
- Verify unauthorized sources stay absent, disabling the feature stops requests and provider failure leaves ordinary workflows available. No model output directly invokes a write.

### AI02 Summarize customer and meeting history

Needs AI01

- Gather permitted dated customer records and approved meeting notes. Use CRM02 if available. Return a summary, next actions and links to supporting records.
- Show a reviewable draft and require confirmation to save a note or task through existing services.
- Verify missing information is identified, source links are accurate and records hidden from the current user are excluded.

### AI03 Draft communications and answer knowledge questions

Needs AI01

- Add separate opt-in actions for reply suggestions, proposal drafts and knowledge base answers. Start with one editor and approved context.
- Display sources, allow edits and pass accepted text to the existing preview and send flow. Preserve opt-in and template restrictions.
- Verify unsupported claims are flagged for review, draft generation cannot send and internal-only articles stay out of customer-facing answers.

### AI04 Extract invoice and receipt data

Needs AI01

- Use a bounded document processing job to propose vendor, date, currency, tax, totals and line items with confidence and source-page references.
- Require human correction of uncertain fields, duplicate detection and validation through existing expense or bill forms. Save only an explicitly confirmed draft.
- Verify ambiguous dates, unreadable files, conflicting totals and retried jobs. No automatic approval, payment or journal posting occurs.

### AI05 Answer reporting questions

Needs AI01 REP02

- Translate a question into an allowlisted report definition. Preview dates, filters, measures and currency before running the existing reporting service.
- Cite underlying reports and identify ambiguous requests. Keep export and sharing permissions independent.
- Verify against known totals, unsupported measures and restricted reports. No model-generated database query is executed.

### AI06 Prioritize work for review

Needs AI01

- Select one use case per iteration from lead qualification, overdue collections, project risk and duplicate suggestions. Define a deterministic baseline and a reviewed example set.
- Show contributing facts, confidence and a dismiss option. Compare usefulness, omissions, incorrect flags and cost against the baseline.
- Verify suggestions cannot change lead ownership, merge records, contact customers or change balances. Disable use cases that fail their agreed evaluation.

**Exit** · Compare the selected workflow with its original manual path. Show recovery from interruption and verify that disabling optional services leaves core CRM work available.

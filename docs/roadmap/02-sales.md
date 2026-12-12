# Phase 2 · CRM and sales

Suggested target **1.7**. A small team can choose follow-ups and the timeline alone. Add opportunity tracking when customers have multiple active deals.

**Start here** · [Lead board](../../apps/web/src/features/crm/LeadsPage.tsx), [Customer 360°](../../apps/web/src/features/crm/CustomersPage.tsx), [CRM store](../../apps/api/src/services/crm-store.ts), [contracts](../../packages/shared/src/crm.ts), [dashboard](../../apps/api/src/services/dashboard-service.ts).

### CRM01 Track sales activities and next actions

Needs none

- Add owner, due time, timezone, outcome and completion to calls, notes, meetings and follow-ups linked to leads or customers. Preserve the link on conversion.
- Add quick actions to both screens and a Today, Overdue and Unassigned queue. Schedule reminders with cancellation and rescheduling.
- Verify conversion preserves history, a completed task emits no reminder, and reassignment moves visibility and future reminders to the new owner.

### CRM02 Unify the customer timeline

Needs none

- Project existing communications, tickets, proposals, contracts, invoices, payments and project milestones into one paginated feed. Use stable source IDs, timestamps and permission-filtered links.
- Add date, type and actor filters. Include CRM01 activities when present. Keep existing tabs and omit private vault details.
- Verify identical timestamps, duplicate delivery events, missing source records and a user without finance access. Neither counts nor previews disclose restricted events.

### CRM03 Manage multiple sales pipelines

Needs none

- Add pipeline creation, stage ordering, probabilities, won and lost states and archive rules. Map existing leads to their original pipeline without losing IDs.
- Add pipeline switching, saved preference and explicit stage mapping before moving leads or retiring a stage. Retain form and automation routing.
- Verify a legacy import, invalid cross-pipeline move, concurrent stage edit and an archived pipeline with active leads.

### CRM04 Manage repeat opportunities

Needs CRM03

- Add opportunities linked to a lead or existing customer, with owner, stage, currency, value, expected close, loss reason and related documents. Keep leads distinct from qualified deals.
- Support create, qualify, win, lose and reopen. Make conversion idempotent and link existing proposals or projects without creating duplicate customers.
- Verify two independent deals on one customer, repeated conversion and a lost deal reopened. Exclude converted lead value from double counting.

### CRM05 Score and route leads

Needs none

- Configure weighted qualification rules with an explanation per score. Preview distribution using sample records before activation.
- Assign eligible staff by source, team or round robin. Preserve manual overrides and use an unassigned queue when nobody qualifies.
- Verify simultaneous submissions, retries, inactive agents and rule changes. Every auto-assignment has one traceable reason.

### CRM06 Forecast sales and track targets

Needs CRM04

- Define monthly or quarterly targets by owner and currency. Calculate open, probability-weighted, won and lost totals by expected or actual close date.
- Add win rate, time in stage, conversion by source and loss reasons. Link every figure to its contributing deals.
- Verify known totals for mixed currencies, reopened deals, zero targets and period boundaries. Restrict team comparisons by permission.

### CRM07 Detect and merge duplicates

Needs none

- Normalize email, phone and company identifiers. Show likely matches on creation and import, with side-by-side conflict review and a dry-run relationship count.
- Implement an audited merge with a survivor, aliases and transaction rollback. Keep conflicting portal identities, consent, legal documents and posted financial references under explicit review.
- Verify interrupted merges leave both records intact, repeated requests are safe and no contact gains access to another customer. Confirm before and after balances agree.

### CRM08 Save views and apply bulk actions

Needs none

- Extend customer and lead lists with saved filters, sort, visible columns, personal or team scope and explicit selection across pages.
- Add bulk reassignment, tagging and status changes with a preview, server-side authorization and per-record outcomes. Preserve filters after refresh.
- Verify a stale selection, mixed permissions and partial retry. Unselected records and records added after preview stay unchanged.

**Exit** · Walk a lead through the selected workflows. Show who owns the next action, the associated history and how the displayed totals reconcile with source records.

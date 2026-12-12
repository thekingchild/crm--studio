# Phase 5 · Reporting, access, client portal and subscriptions

Suggested target **2.0**. These four tracks can ship independently. Choose individual tasks. A team needing customer statements does not need to adopt subscriptions or SSO.

## Reporting

**Start here** · [Report service](../../apps/api/src/services/report-service.ts), [reports](../../apps/web/src/features/reports/ReportsPage.tsx), [source ledgers](../../packages/shared/src/report-ledgers.ts), [dashboard](../../apps/api/src/routes/dashboard.ts).

### REP01 Define comparable measures

Needs none

- Inventory current reports and define each selected metric's date, numerator, denominator, currency, exclusions and drill-down source. Start with one family per iteration.
- Offer receivables and collection time, sales conversion, customer retention and lifetime value, project margin and utilization, or SLA response and resolution. Label missing costs or incomplete observation periods.
- Verify a known cohort, empty denominator, partial refund, mixed currency and restricted user. Totals reconcile to accessible records and period comparisons use like intervals.

### REP02 Build and save custom reports

Needs REP01

- Expose allowlisted measures, groupings, date comparisons, filters and bounded sorting through a validated query contract. Reuse existing exports and source-ledger links.
- Add previews, saved definitions, team sharing and XLSX export with values handled as data. Recheck permissions when viewing or exporting a shared definition.
- Verify large-result limits, revoked access and identical totals in preview, drill-down and export. A saved report cannot expand its viewer's scope.

### REP03 Schedule report delivery

Needs REP02

- Add timezone, cadence, authorized recipients, format and pause controls. Default to access-checked links. Record delivery status without retaining sensitive payloads in logs.
- Generate each occurrence once through the worker. Recheck owner and recipient rights at execution and download.
- Verify duplicate triggers, stale links and removal of a recipient before dispatch using a test mailbox.

### REP04 Customize dashboards

Needs none

- Extend existing widgets with drag, resize, keyboard reorder, per-widget dates, saved layouts and reset. Offer REP02 reports only when available.
- Add responsive placement and role-aware layout templates. Preserve individual overrides on template updates.
- Verify narrow screens, permission removal and a deleted source report. No inaccessible numbers remain cached on screen.

## Security and administration

**Start here** · [Permissions](../../packages/shared/src/constants.ts), [auth](../../apps/api/src/routes/auth.ts), [access settings](../../apps/api/src/services/security-access-service.ts), [retention](../../apps/api/src/services/log-retention-service.ts), [MCP](../../apps/api/src/services/mcp-server.ts).

### SEC01 Extend the audit trail

Needs none

- Define actor, channel, workspace, resource, correlation ID, timestamp and allowlisted before and after values. Cover privilege changes, restore, exports, approvals and integration changes.
- Add scoped filtering, export, tamper-evident verification with a separately protected checkpoint and explicit retention behavior. Exclude credentials, tokens and raw message bodies.
- Verify redaction, cross-workspace denial, and detection of an altered synthetic test record. Confirm authorized retention leaves an auditable checkpoint.

### SEC02 Add team, record and field access policies

Needs none

- Define role, team, department, ownership and field rules with compatibility defaults for existing workspaces. Pilot on customers and opportunities if enabled.
- Enforce policy in stores, commands, search, counts, dashboards, exports, realtime events, API keys and MCP. Extend one resource family at a time and publish a coverage matrix.
- Verify denied fields are absent from responses and aggregates, edits are rejected server-side and a team change takes effect on the next request.

### SEC03 Enforce workspace sign-in policies

Needs none

- Extend TOTP enrollment with role-based enforcement, grace periods, audited recovery and session re-evaluation. Make network restrictions an independent, optional policy.
- Preview policy impact, verify proxy configuration and exercise an owner recovery procedure before activation.
- Verify an unenrolled member, a revoked session, an exempt recovery path and a misconfigured policy on an isolated deployment. Preserve portal isolation.

### SEC04 Add enterprise identity providers

Needs none

- Choose OIDC or SAML for a named test provider. Define verified identity mapping, invitation rules, role defaults, provisioning and deactivation. Keep owner recovery independent.
- Add setup validation, staged activation, logout and rollback. Preserve current Google and local login for workspaces that have not opted in.
- Verify account linking conflicts, deactivated staff, expired sessions and owner recovery in a test tenant. Repeat separately for a second protocol.

### SEC05 Manage privacy requests and retention

Needs SEC01

- Map personal data, document retention decisions and approved exceptions by workspace. Extend existing log retention with previewable policies for selected record types.
- Add reviewed export and erasure requests, identity confirmation, holds, redaction and a dry run. Account for archived copies and restored records.
- Verify a synthetic request across linked records, a held invoice and a restored backup. No unrelated person's data appears in the export.

### SEC06 Rotate integration credentials and alert owners

Needs SEC01

- Inventory secret-bearing providers and add replacement, test, cutover and revocation states. Support rollback while the old connection remains valid.
- Add deduplicated notifications for policy changes, new privileged grants, repeated sign-in failures and failed rotations. Reuse current notification preferences.
- Verify failed rotation keeps the previous configuration usable. Logs, alerts, audit diffs and browser responses never contain credentials.

## Client portal

**Start here** · [Portal routes](../../apps/api/src/routes/portal.ts), [portal UI](../../apps/web/src/features/portal/PortalApp.tsx), [statements](../../apps/api/src/services/statement-service.ts), [project views](../../apps/web/src/features/pm/ProjectViews.tsx).

### POR01 Give contacts individual permissions

Needs none

- Extend existing portal contacts with scoped billing, project, document and approval rights. Preserve existing primary-contact behavior and provide a migration preview.
- Add invitation, suspension, revocation and per-contact notification preferences. Enforce rights on lists, downloads, direct links and active sessions.
- Verify two contacts with different rights, an unrelated customer and a revoked session. Hidden resources stay inaccessible by direct URL.

### POR02 Improve billing self-service

Needs none

- Audit existing statement, receipt, payment and balance screens. Fill missing links between statement periods, invoice details, credits, payments and PDF downloads.
- Reuse the statement service and verified payment allocations. Display outstanding, pending, paid and refunded amounts per currency.
- Verify portal totals against staff statements for partial payment, overpayment and refund. Contact restrictions apply to every download.

### POR03 Offer installment plans

Needs POR02

- Model approved due dates, deposit and installment amounts with deterministic remainder allocation. Define reschedule, partial, late and refund behavior.
- Present upcoming amounts, permitted payment actions and downloadable receipts. Use existing gateway verification and server-side balance checks.
- Verify uneven splits, concurrent payments, duplicate callbacks and early payoff. Allocations never exceed the balance and reminders stop on settlement.

### POR04 Exchange documents and approve milestones

Needs POR01

- Link private file versions and milestones to visible projects. Add review requests, comments and explicit approve or request-changes decisions.
- Bind decisions to contact and exact version. Require fresh review on replacement. Publish only customer-visible history.
- Verify restricted downloads, a replaced file, revoked reviewer and simultaneous decisions. Only the intended current version is approved.

### POR05 Offer appointment booking and feedback

Needs none

- Add selectable availability, timezone display, reservation expiry, rescheduling and cancellation. Integrate CRM01 activities only if selected.
- Offer an optional post-appointment or resolved-ticket survey with one response per request and configurable reminders.
- Verify concurrent slot requests, timezone boundaries, cancellation and feedback opt-out. A double submission creates one reservation.

### POR06 Brand the portal and support custom domains

Needs none

- Extend workspace branding to login, navigation, emails and PDFs. Keep domain setup separate from styling. Document DNS ownership, TLS provisioning and fallback host.
- Map only verified hostnames to the correct workspace. Review login redirects, session boundaries, public links and certificate renewal behavior.
- Verify an unrecognized host, two workspaces, failed certificate provisioning and return to the standard domain in staging.

## Subscriptions

**Start here** · [Billing routes](../../apps/api/src/routes/billing.ts), [payment service](../../apps/api/src/services/payment-service.ts), [worker schedules](../../apps/worker/src/index.ts), [webhooks](../../apps/api/src/services/webhook-dispatcher.ts).

### SUB01 Add plans and subscription terms

Needs none

- Model versioned prices, currency, trial, billing interval, start date and renewal policy. Link a subscription to one recurring schedule and preserve standalone schedules.
- Add staff preview and activation with explicit conversion for existing contracts. Start with invoice-based renewals.
- Verify trial expiry, month-end renewal, price changes and repeated worker execution. Exactly one invoice exists per billable term.

### SUB02 Manage changes and proration

Needs SUB01

- Add upgrade, downgrade, pause, resume, cancel and renewal options. Preview effective date, credits, charges, taxes and rounding before commitment.
- Record the accepted calculation and use existing invoice and credit services. Prevent overlapping conflicting changes.
- Verify a mid-cycle downgrade, cancellation at renewal, duplicate request and zero-value credit. Preview matches posted amounts.

### SUB03 Recover failed renewals

Needs SUB01

- Define reminder cadence, retry limits, grace period and suspension rules. Support manual payment links independently of optional automatic collection.
- Enable automatic collection only for a provider with verified customer authorization and supported reusable references. Reconcile uncertain outcomes before retry.
- Verify a late success stops reminders and suspension, repeated callbacks cannot charge twice and withdrawn authorization stops future collections.

### SUB04 Add portal subscription controls

Needs SUB02 POR01

- Let authorized contacts view terms, preview changes and explicitly confirm permitted plan changes or cancellation. Preserve staff-only operations.
- Record confirmation, notify billing contacts and display the next invoice estimate and effective date.
- Verify a restricted contact, changed price during checkout and simultaneous staff change. Stale previews require a fresh decision.

### SUB05 Publish lifecycle events and revenue metrics

Needs SUB01

- Extend signed webhook events for activation, renewal, suspension and cancellation with stable IDs for provisioning consumers.
- Reconcile existing recurring revenue reporting with subscriptions. Define recurring revenue, expansion, contraction and churn by period and currency.
- Verify replay to a test receiver, a migrated schedule and a canceled plan. A converted subscription contributes once to recurring revenue.

**Exit** · Demonstrate the selected tracks with permitted and restricted accounts. Prove access changes take effect across direct links, exports and queued operations. Reconcile any reported or recurring amounts.

# Phase 5 · Reporting

## REP01 · Receivables and collection time

Open **Reports → Collections**. Choose an inclusive range of invoice issue dates or use **Latest 30 complete dates**. The shortcut selects the most recent 30 issue dates for which every invoice has had a full 30 days to collect. Select a figure to see its source ledger. Invoice and payment links open the underlying records.

The report requires `reports:read`, `invoices:read` and `payments:read` together. The API checks all three for the summary, every ledger, CSV, preview and PDF. All data comes from the signed-in workspace. The feature uses the existing invoice and payment stores and needs no migration or worker.

### Which report to use

| Report                  | Date and source                                                                     | What it measures                                                                                                                       |
| ----------------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Revenue & MRR           | Invoice issue dates, receipt payment dates and currently active recurring schedules | Period billing, receipts net of refunds and current monthly or annual run rate                                                         |
| AR Aging                | Current open invoice balances, bucketed by due date against the chosen aging date   | How late today's outstanding invoices are relative to a date. Changing that date does not reconstruct historical balances.             |
| Collections             | Invoice issue dates and linked receipts through each invoice's day 30               | How much of comparable invoice groups was collected and how long full collection took                                                  |
| Tax Summary             | Invoice issues and, for live tax, credit issues, withholding receipts and reversals | Tax bases, VAT and withholding by rate                                                                                                 |
| Income vs Expenses      | Receipt and expense dates                                                           | Net receipts less recorded expenses                                                                                                    |
| Project Profitability   | Project invoice, payment, expense and time-entry dates                              | Positive net collections or otherwise invoiced value less expenses. Labor value is shown separately and missing rates contribute zero. |
| Timesheet Utilization   | Time-entry start dates                                                              | Billable share of recorded minutes and estimated billable value                                                                        |
| Sales Pipeline          | Lead creation and proposal or estimate issue dates                                  | Current outcomes, counts and pipeline values for those records                                                                         |
| Staff dashboard finance | Invoice and payment dates plus current open invoices                                | Period cash flow, current balances and a capped collection rate. Receipts may belong to earlier invoices.                              |

The seven existing report tabs and dashboard keep their existing definitions. For example, a February receipt for a January invoice can appear in February revenue and January Collections.

### Comparable periods

Day zero is the invoice issue date. Day 30 is included. Dates use UTC, and the last complete observation day is yesterday. The previous period spans the same number of calendar days immediately before the requested start. When recent issue dates lack a full observation window, both periods drop the same number of trailing dates. The page and exports show coverage. If no dates qualify, there is no comparison.

For example, on March 31, 2024, selecting February 28 through March 2 includes February 28 and 29. The comparison uses February 24 and 25, the first two dates of the preceding four-day interval.

### Measures

Group by original invoice currency and period. Money uses integer minor units throughout aggregation. No exchange rate or combined currency total is used. An absent currency in one period gets a matching empty row. An empty selection has no rows.

| Figure                        | Calculation                                                                                                                                                     | Source ledger                                                                                                                                    |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Invoices and billed           | Count eligible invoices and sum their full totals                                                                                                               | `invoiced` has one entry per invoice                                                                                                             |
| Net collected                 | Sum succeeded and partially refunded receipts dated from day 0 through day 30, less completed refunds                                                           | `collected` links each payment to its invoice and shows original and refunded amounts                                                            |
| Open at day 30                | Sum each eligible invoice total less its net receipts through day 30                                                                                            | `outstanding` lists positive balances. The current status can be paid if a later receipt settled the balance.                                    |
| Paid in full and average days | Count invoices with zero remaining at day 30. Divide the sum of elapsed calendar days to each final retained receipt by that count. Round once to two decimals. | `average_days` lists one duration per settled invoice. Same-day settlement counts as zero. Empty denominators produce JSON null and display N/A. |
| Excluded                      | Count otherwise eligible invoices with an applied credit, receipt withholding, mismatched currency, invalid timing or unreconciled net payments                 | `excluded` links the invoice and explains the exclusion                                                                                          |

Drafts, voids and nonpositive invoices are outside the population. Pending, failed and fully refunded payments contribute no cash. Completed refunds reduce the original receipt even when processed after day 30. A later refund, credit or correction can therefore change an earlier comparison. This is a live analysis of retained receipts. Use a saved period close for frozen accounting figures.

### Verification

- [API tests](../../apps/api/src/collections-report.test.ts) exercise leap day, incomplete periods, both date boundaries, out-of-order installments, same-day payment, a partial refund, late payment, credits, separate currencies, empty averages, source links and a restricted reviewer. The PDF endpoint uses a fixture renderer. The HTML preview and CSV use the actual report values.
- In the March 1–3 fixture the three eligible NGN invoices total 30,000 kobo. Net receipts of 28,766 leave 1,234 open. The two settled invoices took zero and 30 days, averaging 15. The USD invoice paid on day 31 still shows its full day-30 balance.
- [Browser journey](../../apps/api/qa/browser.mjs) checks the incomplete-period notice, the date shortcut and the source invoice for a four-day payment. A reviewer with payment and report access alone sees no Collections tab and receives HTTP 403 on the direct URL. Run `CHROME_CHANNEL=chrome node apps/api/qa/browser.mjs` after a production build.
- To reproduce the API comparison, request `GET /api/v1/reports/collections?from=2024-03-01&to=2024-03-03`. Append `/ledger` to the path and add `metric=collected&group=current:NGN` to the query. Use `previous:NGN` for the prior period. The same dates apply to `/export.csv`, `/export.html` and `/export.pdf`.

Local checks passed on December 12, 2026 with the in-memory API and Chrome, along with workspace typechecking, tests, lint, formatting and the production build. Live PostgreSQL data and Gotenberg rendering were outside this run.

## REP02 · Custom collection reports

Open **Reports → Custom reports**. The editor uses the seven REP01 measures and defaults to the latest 30 issue dates with complete observation. Select an issue range, group by customer, issue month or currency, and optionally compare the preceding period. Invoice currency always separates rows. A customer filter matches part of the company name, ignoring case. Select **Preview report** after changing the query. A figure opens its source ledger with the same grouping and filters.

- Sort by group name or one selected measure, ascending or descending, within currency and period. Missing averages sort last. Customer and currency groups include empty counterparts in comparison mode. Month grouping shows only months with activity.
- **Save report** saves a definition with fixed dates. Reopening or exporting reruns the calculation against current data. **Only me** is the default. Pick an existing team to share a read-only definition. The creator can change the name, filters and team with **Save changes** or delete the definition. Choose **New report** in the saved reports menu to start again.
- Every operation checks `reports:read`, `invoices:read` and `payments:read`. Recipients must still belong to the selected team. Sharing grants no additional record permissions. A scoped API key with all three permissions may run an ad hoc query. Personal and team definitions require a staff session.
- An edit creates a new revision. Old links stop working after an edit, deletion or access change. Use **Reload library** to fetch the latest revision. The server rejects stale writes to prevent one editor from silently overwriting another.
- Results are limited to 200 grouped rows, including comparison rows, and 50,000 matching invoices and settled payment records combined. A larger request fails with HTTP 422. Narrow the filters or group by currency. The existing source stores still load workspace invoices and payments before filtering. The limits apply to results and sorting. Database reads can still grow with the workspace.
- CSV, HTML, PDF and XLSX use the preview's ordered measures. XLSX stores text as explicit strings, currency amounts in major units, and counts and days as numbers. Values beyond Excel's 15-digit precision are kept as text. No spreadsheet formula is generated.

### API and storage

Use the [validated query contract](../../packages/shared/src/custom-reports.ts). For a draft, URL-encode the following JSON as the `source` parameter on `GET /api/v1/reports/custom/preview`.

```json
{
  "query": {
    "range": { "from": "2024-03-01", "to": "2024-03-31" },
    "measures": ["invoiced", "collected", "outstanding", "average_days"],
    "groupBy": "customer",
    "comparison": "previous",
    "currency": "NGN",
    "sort": { "by": "collected", "direction": "desc" }
  }
}
```

For a saved report, supply only the returned `id` and `revision` in the JSON object. Replace `preview` with `ledger` and add the row's `group`, a selected `metric` and optional `page`. Downloads use `export.csv`, `export.xlsx`, `export.html` or `export.pdf` with the same source.

Use `GET /api/v1/reports/custom/saved` for the library and teams. Post `name`, `teamId` (null for private) and `query` to that path. Update with `PUT /api/v1/reports/custom/saved/{id}` and include the current revision in the body. Delete with `DELETE /api/v1/reports/custom/saved/{id}?revision=...`.

The [saved report stores](../../apps/api/src/services/saved-report-store.ts) use workspace-scoped, project-free `saved_views` rows with type `collections_report_v1` or an in-memory equivalent. The table is already part of portable backups. No migration or new worker is required.

### REP02 checks

- [API tests](../../apps/api/src/custom-reports.test.ts) cover invalid definitions, filters, sorting, preview and source totals, downloads, literal spreadsheet text, scope changes and the row limit.
- [Chrome](../../apps/api/qa/browser.mjs) exercises the editor, saving to a team, reloading, opening a source invoice, downloading XLSX, deleting and restricted access.
- [PostgreSQL recovery](../../apps/api/qa/recovery.mjs) checks concurrent edits, stale deletion, workspace isolation and the restored definition, owner and revision after portable and dump recovery.

On December 12, 2026, workspace typechecking, tests, lint, formatting and build passed. The full Chrome journey and PostgreSQL 16 recovery drill passed, including both restore formats and a concurrent update. LibreOffice opened the generated XLSX with numeric amounts and the literal customer name `=2+2`. The PDF test uses a fixture renderer. Live Gotenberg output was not checked.

## REP03 · Scheduled delivery

Open **Reports → Custom reports**, select a report you own, then expand **Scheduled delivery** below the preview. Choose a daily, weekly or monthly schedule, local time, time zone, download format and recipients. Monthly schedules offer days 1–28 so every month has the chosen day. The default is Monday at 09:00 in the workspace time zone, Excel format and delivery to yourself.

- Save one schedule per report. It runs the saved query with its fixed issue dates against current records. For example, a weekly schedule for March invoices continues to track March as more payments and refunds arrive. Save a new report revision and review its schedule to change dates.
- A private report can go only to its owner. Share the report with a team to include its eligible staff. Choose up to 25 active recipients, including yourself if desired. The owner and each recipient need report, invoice and payment read access. The API rechecks the report revision, membership, active accounts and permissions during execution, before dispatch and at download. API keys cannot manage schedules or open links.
- Each recipient receives a separate email. Sign in to the same workspace and open the link in that browser. It downloads the XLSX, CSV or PDF generated for the run. The link works only for that recipient and expires within 24 hours. A newer run, schedule change, pause, report edit or deletion invalidates it sooner. Editing the report suspends delivery until the owner saves its schedule again.
- **Refresh delivery status** shows the next local time and the latest run for the current schedule. **Sent** means the provider accepted the message. **Skipped** covers lost access and workspace mail limits. **Failed** covers export and mail errors. Pending results older than 15 minutes show as **uncertain**. Check the provider before acting on an uncertain result. **Pause delivery** stops the saved schedule. **Resume delivery** schedules the next future occurrence.

### API and worker

Use a staff session with `GET /api/v1/reports/custom/saved/{id}/schedule?revision=...` for eligible recipients and the current schedule. Send `PUT` to the same path without the query string. Include the report revision, the schedule version (null on creation) and the [validated configuration](../../packages/shared/src/custom-reports.ts). For example, substitute IDs from the library and eligible recipient list in this request.

```json
{
  "revision": "<report revision>",
  "version": null,
  "config": {
    "cadence": "weekly",
    "weekday": 1,
    "time": "09:00",
    "timezone": "Africa/Lagos",
    "recipientIds": ["<staff ID>"],
    "format": "xlsx",
    "paused": false
  }
}
```

Sunday is weekday 0. Use `monthDay` for monthly delivery. A stale schedule version or ineligible recipient returns HTTP 409. Refresh and review before saving again.

BullMQ runs `reports:tick` every minute on `crm-billing`. A signed API call checks up to 25 due schedules per workspace. The worker advances the due time atomically before generating a file. After downtime, one catch-up run replaces missed occurrences. A repeated local hour runs once. A skipped hour moves forward with the clock change. Worker retries cannot repeat a claimed run. An interruption can therefore leave a run incomplete.

The latest file is encrypted using the deployment key. The next worker check after expiry clears the file. Only the signed-in recipient can retrieve it via the emailed download URL. Notification records keep the recipient address, generic subject, report ID and delivery metadata. The file, report name, message body, link and raw provider errors stay out of delivery logs. Queue jobs carry no report data.

### Deployment and recovery

Apply [migration 0046](../../packages/db/drizzle/0046_zippy_blackheart.sql). Deploy the updated web, API and worker together. Check the public `APP_URL`, internal API URL, matching encryption keys, Redis, email provider, workspace notification limits and Gotenberg for PDF. No schedule is created automatically.

Portable archives preserve schedule settings and omit temporary files and link identities. Restores pause schedules. Older archives start without schedules. Database dumps preserve the state at backup time. Keep the worker stopped until you reconcile any sends since the dump and pause schedules that could repeat them. Retain the encryption key. For rollback, pause deliveries, let active jobs finish, stop the updated worker and remove only the `scheduled-reports` scheduler from the billing queue via BullMQ. Keep the additive table in place when reverting the app. Preserve the pre-upgrade archive and database dump.

### REP03 checks

- [API and mailbox tests](../../apps/api/src/report-delivery.test.ts) exercise duplicate triggers, time zone changes, revoked access, removal during rendering, expired and forwarded links, pause, competing saves and mail log redaction.
- [Browser journey](../../apps/api/qa/browser.mjs) saves monthly delivery and checks the restored controls, pause and resume.
- [PostgreSQL and Redis recovery](../../apps/api/qa/recovery.mjs) races claims and restores both archive formats. Run `WORKFLOW_QUEUE_QA=1 node apps/api/qa/recovery.mjs` after a production build to start a disposable Redis worker and verify two triggers produce one test mailbox entry after restart.

On December 13, 2026, the local implementation on `main` (base `6bc922d`, Node 24.14.0) passed 16 focused report and platform tests, including the OpenAPI contract. Workspace typechecking, tests, lint, production build, formatting and the five planner tests passed. Chrome covered keyboard setup, a theme switch, the 390-pixel layout, reload, pause and resume. PostgreSQL 16 applied 47 migrations and restored both archive formats. The Redis 7 restart drill delivered one message for two report jobs. The mailbox and PDF renderer were test doubles. No live email, Gotenberg rendering or production migration was attempted. Eight optional finance database cases were skipped without `SUPPLEMENT_TEST_DATABASE_URL`.

## REP04 · Dashboard layouts

Open **Home → Customize**. Drag a handle, focus it and press Alt + ↑ or ↓, or use the move buttons. Choose one third, half, two thirds or full width. Cards stack in the same order on small screens. A layout can contain up to 20 distinct widgets. Use **Save layout** to create or update one of ten personal layouts, or change the name and choose **Save as new**. **Reset to role default** switches back without deleting the named layout. **Cancel** discards the preview.

The dashboard dates apply to period measures by default. Current balances, alerts and workspace status remain current. Project health, tasks and receivables can filter by due date. Activity uses the event date. For a saved collections report, the initial window uses its saved invoice issue dates. A dashboard override affects that preview alone. Revenue charts group older amounts under **Earlier** for long date windows.

Staff with `roles:manage` can use **Manage role templates** to publish the built-in widgets a role can access. A manager cannot publish for a more privileged role. The owner can manage all roles. Existing profile visibility switches still apply to the default. Personal layouts keep their own widget order, visibility, widths and dates when a template changes.

### Access and storage

- Staff sessions read and update `/api/v1/dashboard/layouts` with GET and PUT. Use the version returned by GET for every save, selection or deletion. HTTP 409 means the layout, name or available widgets need review. Role templates use PUT `/api/v1/dashboard/templates/{roleId}`. Send `{"widgets":null}` to clear a template.
- Finance panels require the corresponding invoice, payment or expense permissions. A saved report requires report, invoice and payment read access plus ownership or current team membership. Layouts store references. The server filters the library and checks the current report revision again when rendering. Access changes and report deletion trigger a dashboard refresh through the event stream. The dashboard also checks its catalog on focus and every 30 seconds while active.
- Personal layouts use `users.prefs_json.dashboardLayouts`. Defaults use `workspaces.settings_json.dashboardTemplates`. Both backup formats include these settings. Older backups without them use the existing profile choices. No new migration, queue or worker is required for REP04. Deploy the API before the web app. For rollback, keep a current backup and revert the web app before the API. Older profile editors can replace preferences, so retain the backup until rollout is complete.

### REP04 checks

- [API tests](../../apps/api/src/dashboard-layouts.test.ts) cover visibility, template changes, personal overrides, invalid inputs, conflicting saves, private and deleted reports, permission changes and date windows.
- [Chrome journey](../../apps/api/qa/dashboard.mjs) runs against the built app with synthetic staff accounts. Run `CHROME_CHANNEL=chrome node apps/api/qa/dashboard.mjs` from the repository root.
- [PostgreSQL recovery](../../apps/api/qa/recovery.mjs) checks competing saves, workspace isolation, profile updates, role templates and both restore paths.

On December 13, 2026, the local implementation on `main` (base `6bc922d`, Node 24.14.0) passed 19 focused tests and the workspace typecheck, tests, lint and production build. Eight optional finance database cases were skipped without `SUPPLEMENT_TEST_DATABASE_URL`. Chrome verified drag and keyboard ordering, width changes, custom issue dates, reload, a theme switch, the 390-pixel layout and reset. Deleting a report and revoking finance access removed its figures while the page stayed open. Publishing a role template preserved the selected personal layout. PostgreSQL 16 passed the upgrade and both restore paths with 47 migrations. All data and accounts were synthetic.

## SEC01 · Security audit

[Operating and recovery procedure](../OPERATIONS.md#security-audit-and-recovery) · [Contracts](../../packages/shared/src/security-audit.ts) · [Verification and retention](../../apps/api/src/services/security-audit.ts)

The installation starts recording after migration 0047. Existing activity logs remain separate. Each workspace has its own ordered SHA-256 chain, signed head and retention boundary. PostgreSQL serializes appends and pruning per workspace and commits both tables together. Verification reads batches of 500 and checks the full retained chain even when filters are narrow. A long history can delay concurrent appends during verification.

| Action      | Selected successful operations                                                                                               |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Privilege   | Invite, member role assignment, role creation, permissions and deletion, API key creation, scope change and revocation       |
| Restore     | Owner workspace restore and initial setup restore                                                                            |
| Export      | Data CSV, reports, custom and scheduled report downloads, ledger CSV, backup downloads, log archives and security audit JSON |
| Approval    | Finance and workflow decisions, purchase orders, expense status including MCP, offline payment decisions and tax approvals   |
| Integration | Email, WhatsApp, helpdesk email piping, gateway, webhook endpoint, backup settings, S3 activation and access settings        |
| Retention   | Owner-confirmed prefix deletion and checkpoint advance                                                                       |

Actor IDs identify the staff member or API key. Initial setup uses a null actor. The server supplies the correlation UUID returned as `X-Request-Id`. Allowlisted values include permissions, role IDs, status, decision, enablement, provider, format, dataset, counts and retention boundary. Unavailable values are omitted or null. Before values reflect the last observed state and can be stale during concurrent business edits. No historical backfill, failed-request logging, raw content, URLs, tokens or credentials enter the new chain.

Authenticated workspace managers use `GET /api/v1/security-audit/events` (50) and `/export` (1,000) with optional `actorId`, `channel`, `action`, `resource`, `resourceId`, `correlationId`, UTC `from` and `to`, and exclusive `beforeSequence` from `next`. API keys cannot read this history. POST `/verify` with `{"checkpoint":null}` or the saved object as the checkpoint value. POST `/retention` as owner with a UTC `cutoff` for preview. Repeat with the same cutoff, returned checkpoint and `"confirm":"PRUNE"` for deletion.

Local verification used base `fdb4f47` with the API scope editor, Node 24.22.3 and PostgreSQL 16.16. A fresh database applied 48 migrations twice without duplication. An existing 0046 database upgraded successfully. [Regression tests](../../apps/api/src/security-audit.test.ts) cover redaction, workspace isolation, filtered export, access checks, stale confirmation, prefix removal, tampering, rollback and concurrent writes. Set `AUDIT_TEST_DATABASE_URL` to a migrated disposable database for the PostgreSQL case. Restore, approval, platform and guest checks ran alongside it (24 tests). Headless Chromium checked filtering, checkpoint download and comparison, JSON export and a 390-pixel retention preview. No production data, external checkpoint storage or live integration was used.

## SEC02 · Customer and opportunity access

### SEC02.1 · Owner setup

In **Settings → Roles & Permissions → CRM record access**, select a role, enable the CRM pilot and save. Start with a dedicated role that has `customers:read`. Add customer write, lead read and lead write permissions as needed. The browser shows a customer list, search, creation, editing, export, details and linked opportunities according to these permissions. **Enabling the pilot limits the entire role and its API integrations to supported operations.** Leave it off for staff who need other modules. Owners retain full access.

A workspace starts with no rules. Customer creators become owners of new records. Older customers have no owner until assigned from their detail page. A workspace owner can assign active staff or clear an assignment. Opportunities keep their existing owners.

| Visibility            | Included owners                                                                    |
| --------------------- | ---------------------------------------------------------------------------------- |
| Own                   | The signed-in person or current API key creator                                    |
| Team                  | Self and members of any shared workspace team                                      |
| Department            | Self and staff with the same nonempty, trimmed, case-sensitive CRM department name |
| All permitted records | Everyone in the workspace, including unassigned records                            |

Choose the visibility of customers and opportunities separately. Access must also satisfy existing role permissions, API scopes and opportunity rules. Viewing another person's opportunity still requires workspace management permission. A customer link must be visible, including a link through a converted lead. Team membership is shared with other features, including reports. Department names are independent of helpdesk queues.

Each field can follow normal permissions, be read only or be hidden. Protected fields cannot be submitted even with unchanged values. Customer controls cover billing email, phone, WhatsApp number, website, tax ID, billing address, shipping address, notes and the complete custom field collection. The opportunity controls cover value and loss reason. Treat separate fields independently, including phone and WhatsApp. Rules cannot redact copies of sensitive information entered into other fields or previously downloaded files.

### SEC02.2 · Coverage matrix

| Surface                            | Restricted role behavior                                                                                                                                                                                                                                                                                   |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Memory and PostgreSQL stores       | Customer ownership is checked on reads and writes. Sales entries are filtered by owner and linked customer. Hidden fields are omitted from customer and opportunity responses.                                                                                                                             |
| Customer commands and direct links | Create and edit require write permission. Out-of-scope customers return 404. Protected fields return 403. Deletion, merges, imports, contacts, vault, linked finance, project data and bulk operations are unavailable.                                                                                    |
| Opportunities                      | Sales overview and transitions use scoped deals. Stage choices are available without lead records. A protected value prevents creation. A protected loss reason prevents losing a deal or reopening a lost one. Mixed links, targets and workspace forecasts are unavailable.                              |
| Search, paging and dashboard       | Search sees permitted customer fields. Counts use visible rows. Dashboard CRM results include total, active and new customers. Other dashboard sections and mixed reports are unavailable.                                                                                                                 |
| Exports and delivery               | Customer CSV filters rows and omits hidden columns. Report schedules recheck owners and recipients before delivery. Existing download links require current authorization.                                                                                                                                 |
| Realtime and retries               | Live and replayed CRM events signal refresh without record or actor IDs. Role, assignment and membership changes refresh browser queries. Requests re-evaluate access independently of the stream. Replaying a stored mutation as a restricted user returns 409. Check the current record before retrying. |
| API keys and MCP                   | Keys follow their creator's current role, membership and scopes. With rules enabled, an inactive or missing creator invalidates access. Restricted MCP clients can use customer search, detail and creation subject to key scopes. Other tools and resources are unavailable.                              |
| Other surfaces                     | The pilot permits staff account endpoints and necessary metadata. Other staff operations are denied by default. Public links and separately authenticated portal sessions retain their existing access rules.                                                                                              |

The owner session reads `GET /api/v1/record-access` and sends the complete policy to `PUT /api/v1/record-access`. Supply the returned revision, role-ID keyed rules and user-ID keyed departments. The server increments the revision and rejects stale edits with 409. Reload and reapply changes. Each rule specifies `customers` and `opportunities` as `own`, `team`, `department` or `all`. Its `fields` map contains only `hidden` and `readOnly` overrides. Omit a role to restore its usual access.

Under the same base path, use `PUT /teams/{id}` with the complete `memberIds` list and `PUT /customers/{id}` with a nullable `ownerId`. Staff and API keys can read their own effective rule at `GET /me`. Successful policy, assignment and membership changes produce SEC01 privilege events under `record_access`.

### SEC02.3 · Verification and recovery

- Started from clean checkout `3437c26` with Node 24 and pnpm 10. Existing customer records had no ownership field. Verified unrestricted defaults, then opted an existing role into the pilot.
- Run `pnpm --filter @crm-studio/api exec vitest run src/record-access.test.ts src/report-delivery.test.ts`. Set `RECORD_TEST_DATABASE_URL` to an empty disposable PostgreSQL database to repeat the access suite with Drizzle. The test initializes a workspace and leaves fixtures in that database.
- The access suite covers role validation, stale saves, invalid team members, next-request removal, department sharing, assignment, denied and allowed edits, protected opportunity fields, counts, search, CSV, cached mutations, realtime redaction, API keys and an MCP SDK client. The scheduled report test uses fake mail and checks a previous download and the next delivery.
- Local PostgreSQL 16 checks covered upgrading an existing installation and applying 49 migrations twice on a fresh database. A portable restore recovered settings and ownership. A simulated older archive without the new fields returned to unrestricted defaults and null owners. See the [operations guide](../OPERATIONS.md#crm-record-access) before restoring older data.
- Chromium checks used synthetic owner and staff sessions. The owner toggled a rule by keyboard, saved at mobile width in dark mode and assigned an active user. Staff edited a permitted field, saw read-only notes and lost the open detail view after reassignment. The direct link also denied access on reload. No external mail, hosted services or production data were used.

## SEC03 · Staff sign-in requirements

### SEC03.1 · Enforcement

Started on clean checkout `b6309d6` with Node 24 and pnpm 10. Password and Google sign-in already supported voluntary authenticator enrollment. The workspace now stores role deadlines and optional network restrictions under `settingsJson.staffSignIn`. Existing installations have no deadlines or network restrictions by default. No schema change or background job is needed.

| Context                         | Expected behavior                                                                                                                                                                                                             |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unenrolled staff during grace   | Show the deadline and let staff enroll immediately or continue temporarily.                                                                                                                                                   |
| Unenrolled staff after deadline | Allow session identification, authenticator setup, confirmation and sign-out. Deny workspace access before idempotency replay, including for restricted CRM roles.                                                            |
| Already enrolled staff          | Require the existing code at sign-in. Prevent disabling and restarting setup while the role requires a factor. Enrollment invalidates other interactive sessions.                                                             |
| Staff outside approved networks | Reject password and Google staff sign-in. End a staff session on the next protected request from a disallowed address.                                                                                                        |
| Open session                    | Load current role, factor and policy on each request. Recheck the subscriber's session and connection before realtime deliveries and at heartbeat. Refresh the browser on focus, deadline, access errors and periodic checks. |
| Staff recovery                  | Require an owner session and current owner password. Remove the selected non-owner's factor and revoke sessions atomically. The role deadline remains in force.                                                               |
| Installation operator           | Rehearse or perform audited owner recovery using the server CLI and PostgreSQL. There is no public recovery endpoint.                                                                                                         |
| Other identities                | The client portal, public links, API keys and MCP keep their separate authentication and authorization rules.                                                                                                                 |

### SEC03.2 · Configuration and recovery

Follow the [operations procedure](../OPERATIONS.md#staff-sign-in-policy-and-recovery) for proxy verification, activation, rollback and owner recovery. Use **Settings → 2FA & Sessions** with a workspace owner. Verify the client address independently before accepting a network restriction. TOTP enforcement can run without a network policy.

The following routes under `/api/v1/auth/sign-in-policy` require an owner session.

- `GET /` returns the revision, deadlines, networks, role list, enrollment status and current connection diagnostics.
- `POST /preview` accepts `revision`, `roleIds`, `graceDays` and `networks`. It returns a signed preview ticket with enrollment impact, proposed deadlines and blocking conditions. Empty arrays turn off the corresponding requirement.
- `PUT /` accepts the same object as `draft` plus the preview `ticket`, a `rehearsal` proof for active restrictions and the `confirmedAddress` when using networks. Refresh expired previews and retry stale edits against the latest revision. Existing deadlines do not slide.
- `POST /reset/{memberId}` requires the current owner's `password`. Success clears the member's factor and revokes all of their interactive sessions. Changes are logged under `sign_in_policy`, `authenticator` and `factor_recovery` without codes, secrets or proof strings.

### SEC03.3 · Local verification

Run `pnpm --filter @crm-studio/api exec vitest run src/sign-in.test.ts`. The PostgreSQL case requires `SIGN_IN_TEST_DATABASE_URL` pointing at an **empty disposable database**. It initializes the workspace, advances the test clock and performs an actual owner reset on synthetic data.

- Memory and PostgreSQL 16 checks covered grace expiry, existing sessions, stream closure, mandatory enrollment, password and simulated Google sign-in, factor replacement denial, staff recovery, session revocation and redacted audit history.
- Network tests covered direct and mapped IPv4, IPv6, missing or incorrect proxy configuration, conflicting addresses, stale previews, expired proofs, owner lockout prevention and a client portal login outside the staff allowlist.
- PostgreSQL checks exercised the rollback rehearsal, refused recovery for a non-owner, restored owner access from a disallowed address using the CLI recovery function and verified the recovery audit event. The portable backup drill restored role deadlines, network source and allowed ranges. Removing the policy from a legacy fixture restored the compatibility defaults.
- Chromium used separate synthetic owner and staff sessions. Checked the mobile settings panel in dark mode, the compiled recovery rehearsal command, immediate enforcement, deferring and returning during grace, keyboard enrollment, QR and manual setup, permitted customer access, member reset and rejection of the previous session.

Live Google credentials, production proxies and external deployments were outside the local checks.

## SEC04 · Deferred

The Keycloak OIDC pilot is preserved separately against `aa8fcf0`. SEC04 was deferred by request before the SAML pass. Resume from the saved pilot, reconcile shared settings and roadmap files with later changes, then run both providers' checks. SEC05 has no dependency on this pilot.

## SEC05 · Contact privacy and retention

Started from SEC03 commit `aa8fcf0` with Node 24 and pnpm 10. The initial regression received HTTP 404 for the privacy endpoint. The [operations guide](../OPERATIONS.md#contact-privacy-and-retention) maps data, exceptions, identity confirmation, retention, manual follow-up, rollback and recovery.

### SEC05.1 · Retention

Owners preview and approve separate contact and linked registration age thresholds. The default is off. Due contacts appear in the workspace queue. Held contacts are excluded. The existing log overview includes owner-only counts and links to the review workflow. Automated log pruning does not remove contact data. No duration was assumed for a particular jurisdiction.

### SEC05.2 · Reviewed requests

GET `/api/v1/privacy` returns the workspace directory and decisions. POST accepts the strict shared `privacyAction` contract. The surface requires an administrator or owner staff session with customer read and write, invoice read and security management access. Record restrictions still apply. No key, MCP or portal access is granted.

- Administrators use `preview` and `submit` with the verified identity method. A separate owner uses `review` and `approve` or `reject`. Owner actions also include `hold`, `forecast` and `policy`. Signed previews are bound to actor, workspace, revision and impact. The server rechecks the data on approval. The JSON export bypasses idempotency storage.
- Decisions are stored in workspace settings. The PostgreSQL transaction serializes decisions and applies redaction and portal revocation with the decision. Memory mode uses a synchronous workspace update. Archive recovery preserves same-workspace decisions, cancels pending reviews and reapplies completed erasures. No new tables, scheduled jobs or migration steps are required.

### SEC05.3 · Verification

Run `pnpm --filter @crm-studio/api exec vitest run src/privacy.test.ts`. For the database case, set `PRIVACY_TEST_DATABASE_URL` to a migrated **empty disposable PostgreSQL database**. The test performs an actual restore of synthetic records.

- Memory and PostgreSQL 16 passed denied staff and API key checks, identity confirmation, dry run, age previews, stale and expired tickets, hold and release, pending cancellation, independent review, duplicate approvals and redacted audit checks. The export omitted a sibling contact, shared customer data, invoice notes and credentials. Pending campaign redaction was exercised in memory.
- Two migration runs left 49 applied migrations. PostgreSQL verified portal session and magic link revocation. Restoring a passphrase-protected archive created before erasure preserved the sibling, protected invoice, subsequent hold and review periods. It reapplied contact and registration redaction.
- Chromium used separate owner and administrator sessions, keyboard controls, dark mode and a 390-pixel viewport. Checked policy preview and save, holds, JSON download isolation, approval, erasure, protected records and Logs & Retention. No production data or provider records were changed.

## SEC06 · Credential rotation and owner alerts

Base `7ef941a`, Node 24, PostgreSQL 16. The existing S3 setup could test and activate a draft but had no fallback for a key change on the same destination. The new owner-only route initially returned 404. The existing API scope editor remains independent. SEC04 remains deferred.

### Credential inventory

| Surface                                            | Managed values                                                                                       | Test and recovery                                                                                                       |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Workspace backup S3                                | Access key pair by endpoint, bucket and prefix                                                       | Write, compare and delete an object. Keep one encrypted fallback and the original location.                             |
| Paystack and Flutterwave                           | Gateway secret, callback secret and encryption key where configured                                  | Read account balances for an API secret. Confirm callback and encryption changes with the provider.                     |
| Transactional email and dedicated campaign senders | SMTP password, Resend or Postmark API key, SES key pair                                              | Authenticate over TLS or use provider read access. Shared senders use the workspace connection.                         |
| Email piping and ticket departments                | IMAP passwords and inbound webhook secret                                                            | Authenticate over TLS and coordinate inbound secret verification with the sender.                                       |
| WhatsApp and outbound webhooks                     | Access token, verification token, app secret and per-endpoint signing secret                         | Read the configured Meta phone ID, confirm shared values and send a signed test to an HTTPS receiver.                   |
| Google OAuth and Turnstile                         | Workspace client secret and challenge secret                                                         | Encrypted round trip plus owner confirmation of a separate provider check. Preserve independent sign-in access.         |
| API and MCP clients                                | API key hash and prefix                                                                              | Validate format and uniqueness. Swap the hash on the existing ID. Verify a client request before retiring the fallback. |
| Deployment services                                | Upload storage, deployment backup defaults, database, Redis, OAuth defaults and dump job credentials | Operators rotate these through the deployment secret store and verify dependent processes.                              |

Session, encryption and audit signing keys require separate recovery procedures. Authenticators and customer vault entries belong to their account and vault workflows. See [rotation procedures](../OPERATIONS.md#rotate-integration-credentials), [backup connections](../OPERATIONS.md#store-portable-archives-off-site) and [owner preferences](../OPERATIONS.md#owner-security-alerts).

### Contracts and checks

- GET `/api/v1/credential-rotations` returns owner-visible targets, field names, verification instructions, opaque versions and states. POST uses the [shared contract](../../packages/shared/src/credential-rotation.ts). Test and activate require the exact replacement values. The test proof binds the user, workspace, target, configuration, draft and ticket. Activation expires after ten minutes. Cancel clears a pending test or obsolete recovery data. Rollback swaps the active and fallback values. Retirement removes the fallback locally. The server never requests provider-wide revocation.
- Workspace backup S3 uses its existing draft ticket. POST `/api/v1/backups/s3/rotation` takes the current version, target ID, action (`rollback` or `retire`) and explicit confirmation. It probes the pair to keep and rechecks the version and backup lease before saving.
- Owner notifications cover sign-in, record access and security policies, factor recovery, elevated role, membership and API key grants, failed rotations and five invalid local staff sign-ins in ten minutes. Matching alerts share a ten-minute window. The workspace holds timestamps and up to 256 hashed event keys. PostgreSQL commits the reservation and inbox writes atomically. The signed audit contains only allowlisted metadata.
- No schema migration or worker job is required. Provider changes and encrypted fallback data commit in a workspace transaction with the selected row locked. Portable archives exclude approvals, fallbacks and alert windows. For application rollback, stop new rotations, finish or cancel outstanding tests and choose the working credentials before reverting. Earlier releases read the same active credential columns. Keep the encryption key and a tested recovery copy separately.
- Run `pnpm --filter @crm-studio/api exec vitest run src/credential-rotation.test.ts src/security-rotation.test.ts src/backup-s3.test.ts src/security-audit.test.ts`. For database coverage, run each rotation file separately with `ROTATION_TEST_DATABASE_URL` pointing to its own empty migrated database. The audit file uses `AUDIT_TEST_DATABASE_URL`. Run only on disposable instances.
- Synthetic checks cover failed tests, active credential availability, encrypted rollback, duplicate keys, API scope preservation, expired or edited drafts, concurrent decisions, retirement, stale versions, owner-only access, redaction, preference changes and alert deduplication. Chromium covered desktop, keyboard controls, a 390-pixel dark layout, invalid input, switching, rollback, reactivation, retirement, the owner inbox and preference persistence.
- Local verification uses simulated providers. Live account permissions, old archive access, callback acceptance, Google sign-in, Turnstile challenge completion and revocation at external providers require operator verification with the intended accounts.

## POR01 · Individual portal access

Started on clean main at `c77ee46`, Node 24.14.0 and pnpm 10.32.1. The original secondary-contact test returned 200 for projects when staff had specified invoices and estimates only. Old portal responses also contained permanent public document tokens.

### POR01.1 · Review access

Open **Customers → Customer → Contacts → Portal Access**. The staff editor requires customer write and impersonation permissions. Existing primary contacts retain company editing. Configure the defaults for new registrations separately in client registration settings. Existing sparse permission maps keep their defaults until reviewed. The migration preview shows the current grants and a summary of proposed changes without writing data. New secondary contacts start with profile access only.

| Grant                           | Scope                                                                                                  |
| ------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Invoices and payments           | Customer invoices, payments and checkout. Statements also require credit notes.                        |
| Credit notes                    | Customer credit notes.                                                                                 |
| Projects                        | Visible, unarchived customer projects, subject to each project's visibility settings.                  |
| Proposals, estimates, contracts | Each section can be enabled separately for review.                                                     |
| Documents and files             | Downloads in permitted sections, receipts, print views and shared project files when Show Files is on. |
| Approvals and signing           | Accept or decline permitted proposals and estimates, or sign permitted contracts.                      |
| Support tickets                 | Customer tickets, departments and replies. Staff-only replies stay private.                            |

### POR01.2 · Contact lifecycle and links

- Use an interactive staff session with `customers:impersonate` for `PUT /api/v1/contacts/:id/portal`. Send `portalEnabled` and a complete boolean map under `permissions`. An omitted map keeps the saved grants. Legacy primary maps retain the old defaults. Existing customers and contacts need no database rewrite.
- Enable sign-in, save the selections and reopen the editor to email a one-time invitation. The existing `POST /api/v1/contacts/:id/portal/magic-link` route needs `customers:write` and an approved email provider. The link expires after 30 minutes. The staff response contains delivery status only.
- Disable sign-in to suspend and invalidate sessions and unused links. Resume keeps the password and grants. To revoke, send `{"portalEnabled":false,"revoke":true}`. Revocation clears the password and grants. A change to an active or suspended sign-in address requires a fresh access review.
- Portal document references use `portal-<id>`. The server checks the current workspace, customer, section, document status and requested action. Print and PDF renders use separate cache entries. An independently distributed public link still works outside the portal. Revoking a contact cannot retract a previously shared public URL, email attachment or downloaded copy.
- **Profile → Preferences & Alerts** stores contact preferences separately. Email and WhatsApp delivery check the current contact's applicable permissions and preferences. Document emails that would share unrestricted signing or download links are skipped when the contact lacks those rights. Ticket replies use the ticket contact. These changes do not add new project notification events or subscribe every contact to company mail.

### POR01.3 · Verification and rollback

- Run `pnpm --filter @crm-studio/api exec vitest run src/portal-access.test.ts`. Set `PORTAL_TEST_DATABASE_URL` only for a migrated, **empty disposable database**. Memory and PostgreSQL 16 passed primary and secondary rights, unrelated customer and direct URL isolation, statement and project downloads, estimate decisions, impersonation, suspension, revocation, one-time links, simultaneous preference saves and fake email delivery. PostgreSQL also exercised a passphrase-protected restore. PDF rendering used a test renderer.
- Shared tests cover the legacy preview. Worker tests recheck suspension, preference changes and permission removal on queued email and replay. After building, run `CHROME_CHANNEL=chrome node apps/api/qa/portal-access.mjs` with the existing QA dependencies. Chrome covered separate staff and portal sessions, keyboard activation, restricted navigation, theme switching, 390-pixel layout, suspension, resume and revocation.
- Deploy the web app, API and worker together. Review shared project files and permissions before rollout. The existing contacts and customer custom fields carry grants and preferences in archives. Sessions and magic links are excluded. No schema change or new queue is required. Before rollback, pause deliveries, suspend contacts who rely on the new restrictions, and review pending messages. Older releases ignore the new download and signing restrictions. Keep those contacts disabled until compatible enforcement is available. When restoring an earlier archive, reapply subsequent suspensions, revocations and permission changes before reopening the portal.

## POR02 · Billing self-service

Started on main at `c77ee46` with the local POR01 implementation in place, Node 24.14.0 and pnpm 10.32.1. The original portal payment history had no receipt links. Its dashboard combined currencies, and the statement service included drafts and used today's invoice balance for historical aging. The first regression run returned EUR in the selector for a customer whose only EUR invoice was a draft.

### POR02.1 · Follow a payment

- Open **Invoices & Payments** to review each currency. Select a currency's statement for the year to date, or select a month beside an invoice, receipt or credit note for that calendar month. Switch dates or currency in **Account Statement**. The PDF and preview use the same inclusive dates and currency. The dashboard cards and charts use the customer's currency. The invoice list covers all currencies.
- Open a ledger reference to see its invoice, receipt or credit note. Payments and payment refunds also link to the invoice. A credit refund opens its originating credit note. Select a refund date in the payment or credit list to review that month. Follow allocations between the invoice and credit lists. Links open in another tab to preserve the selected period. On narrow screens, **Open menu** exposes the same permission-filtered navigation.
- A contact needs invoices and credit notes for a statement. Viewing an individual section requires that section's grant. Opening receipts, print views or PDFs also requires documents. The server rechecks the contact and ownership when opening each link. Previously downloaded copies and separately distributed public links follow the [POR01 rules](#por01--individual-portal-access).

### POR02.2 · Reconcile the figures

Amounts are integer minor units. The invoice page shows current balances, while a statement shows activity within its period and open invoices as of its end. **Paid** counts verified allocations before refunds, including withholding. **Pending** includes open checkout attempts and transfers awaiting review in the selected period. It is informational and uses current payment status. Failed, rejected and unapplied captures cannot reduce a balance.

**Refunded** includes processed payment reversals, reversed withholding and permitted credit refunds. A payment reversal uses the processor's effective date or the recorded confirmation or offline submission date. For older imports without individual refund dates, the unitemized remainder uses the last refund date, falling back to the payment date when necessary. Historical credit allocations use the stored allocation timestamp. Unavailable historical dates cannot be reconstructed.

**Outstanding** is the sum due on individual invoices. Unallocated overpayments appear once as credit notes. Issuing credit reduces the account balance. Applying it to an invoice reduces that invoice's outstanding amount without a second account credit. Closing balance equals opening balance plus invoices and refunds, less gross paid and credits issued. A negative result is a net credit.

The staff and portal statement endpoints share `StatementService`. The API retains net `paymentsMinor` and credit-only `refundsMinor`. New fields are `paidMinor`, `pendingMinor` and `totalRefundedMinor`. The ledger adds `payment_refund` and document IDs. The portal invoice endpoint returns `balances`, `appliedCredits` and a customer-safe payment projection without internal processing data, staff notes or proof URLs.

### POR02.3 · Verification and rollback

- Run `pnpm --filter @crm-studio/api exec vitest run src/portal-billing.test.ts src/portal-access.test.ts src/billing-phase2.test.ts src/tax-review.test.ts src/payments.test.ts`. For PostgreSQL 16 set `PORTAL_BILLING_TEST_DATABASE_URL` only for a fresh, migrated, disposable database and run the billing file separately. The API test compares the entire staff and client statement except generation time and checks explicit totals.
- The NGN example starts with a 100.00 invoice, 60.00 allocated and 20.00 issued as overpayment credit. A payment refund of 15.00, credit refund of 5.00 and credit allocation of 10.00 leave 45.00 outstanding and 5.00 unused credit. The closing balance is 40.00. A pending transfer for 9.00 and a USD invoice for 100.00 have no effect on that NGN balance. After rejection of the transfer and a refund of the remaining 45.00, a repeated refund request left the closing balance at 85.00 with 90.00 outstanding. Both memory and PostgreSQL 16 passed. The worker test skipped queued statements and receipts on first delivery and replay after the relevant permission was removed.
- After building, run `CHROME_CHANNEL=chrome node apps/api/qa/portal-access.mjs`. Desktop and 390-pixel Chrome passed keyboard navigation, theme switching, switching currency, receipt links, refund dates, leap-year month boundaries and loss of download access. The checks use synthetic staff and contact accounts, a test PDF renderer and local payments. No processor, live email provider or production PDF service is required.
- Release the API, web app and shared templates together. No schema, archive or queue changes are needed. Roll back those components together to the POR01 version. Earlier statements use the previous refund timing and aging rules and can show drafts. Review historical exports and restrict statement access before reverting. No transaction reversal is needed.

## POR04 · Milestone reviews

Started on main at `c77ee46` with the local POR01 and POR02 changes, Node 24.14.0 and pnpm 10.32.1. The initial regression test received 404 when staff tried to list project reviews. POR03 remains deferred.

### POR04.1 · Request a review

1. Link an unarchived project to a customer. Enable portal visibility, milestones and files. Give the intended contact active portal access with projects, documents and approvals. Staff need `projects:read` and `customers:read` to open reviews and `projects:write` to publish or comment.
2. Open **Projects → Project → Overview → Milestone reviews**. Choose an existing milestone or create one. Select one reviewer, upload a file, add an optional message and choose **Request review**. The request appears on the reviewer's dashboard and project card. No email is sent.
3. Sign in directly as the contact. Open **Projects**, select the project and download the current version. Staff impersonation cannot open reviews. Staff notes stay internal unless **Share with reviewer** is selected. Shared discussion requires project discussions to be visible. Posting as the reviewer also requires client comments to be enabled.
4. Choose **Request changes** and describe the change, or choose **Approve milestone** and confirm. Approval completes the milestone. To revise the file or change reviewer, publish a replacement. This reopens the milestone and requires another decision.

### POR04.2 · Version and access rules

The staff upload endpoint `POST /api/v1/projects/:id/reviews` accepts multipart fields `milestoneId`, `reviewerId`, `file` and optional `message`. To replace a version, include its ID as `replacesId`. Each version has a separate private object outside the shared project file list. Downloads and decisions verify the file's SHA-256 digest. A missing or altered file requires recovery or replacement.

The portal decision endpoint `POST /api/v1/portal/projects/:id/reviews/:reviewId/decision` accepts the version number, `approve` or `request_changes` as the decision, and a comment required for changes. A stale decision or replacement returns 409. Refresh before retrying. Only the current reviewer can see their own shared history, matched by contact ID and sign-in address. Only staff can download historical versions. Previously downloaded copies cannot be recalled.

### POR04.3 · Verification and rollback

- Run `pnpm --filter @crm-studio/api exec vitest run src/project-reviews.test.ts`. Set `REVIEW_TEST_DATABASE_URL` only for an empty, migrated, disposable database. The PostgreSQL test restores an encrypted archive with attachments. It invalidates the previous session and checks the restored approval history and current file after sign-in.
- In memory and PostgreSQL 16, verify wrong-contact and wrong-customer access, staff API permissions, hidden notes, file integrity, disabled visibility, revocation, replacement and reassignment. Two simultaneous decisions must produce one approval and one conflict. Two simultaneous replacements must produce one pending version and one conflict.
- After building, run `CHROME_CHANNEL=chrome node apps/api/qa/portal-access.mjs` with the existing QA dependencies. The synthetic staff and client sessions exercise a change request, a replacement, denial of an old download, mobile approval and shared history. File checks use local storage.
- Before rollout, follow the [operations guide](../OPERATIONS.md#deploy-milestone-reviews). To roll back, pause reviews and take a backup with files. Retain the table and stored versions. The earlier release retains milestone completion dates but cannot show review details or back them up. Restore review archives on a compatible release. Reconcile subsequent decisions, replacements and access changes before reopening the portal.

## SUB01 · Invoice subscriptions

Started on clean main at `9574148` with Node 24.14.0 and pnpm 10.32.1. POR05 and POR06 are deferred. Previously staff could create standalone recurring schedules. There was no plan price history or subscription activation, and advancing from a short month could change the billing day.

### SUB01.1 · Publish terms

Open **Invoices → Recurring → New plan**. Enter the price per term in the selected currency. Choose the interval, number of intervals per term, trial days and either repeated invoicing or a single term. Plan names identify a series within the workspace. **New price version** appends a version. Existing subscriptions retain the original currency, price in integer minor units, trial and cadence.

Each subscription uses one recurring schedule as its identity. The start date plus the trial in calendar days gives the first bill date. Later runs use the original billing day, clamped to the final day of a shorter month. Subscription schedules show history but cannot be changed through standalone schedule editing or deletion. Standalone schedules retain their controls and calendar rules. Existing monthly revenue estimates exclude single-term subscriptions and subscriptions before the first bill date.

### SUB01.2 · Preview and activate

1. Select the plan and choose **New subscription**. Select a customer and start date. Optionally select a signed, active or expiring contract for that customer. The plan currency must match the contract. Billing starts within its date range and stops after its recorded end date, inclusive. Conversion records the source contract and project without modifying the agreement. Later contract edits or termination do not change the schedule.
2. Use **Preview subscription**. Check the version, amount, dates and existing schedules. A backdated start can create overdue drafts. Confirm conversion for a selected contract, then choose **Activate subscription**. A stale preview requires another review. Each customer, price version and start date may be activated once. Each source contract can be converted only once.
3. Review drafts under **Invoices** or use **History** on the schedule. The existing worker or a manual scan issues one due term per schedule per scan. Invoices are due in 14 days. Staff handle delivery. This workflow creates no automatic payment or notification. Lifecycle changes, proration, portal controls and provider collections remain separate tasks.

Under `/api/v1/billing`, reading `GET /plans` requires `invoices:read`. Publishing through `POST /plans` also requires `invoices:write`. Include the current `previousPriceId` for a new version. Both `POST /subscriptions/preview` and `POST /subscriptions/activate` additionally require `customers:read`, plus `contracts:read` when supplying a contract. Send the same inputs with the returned `previewToken` and, for conversion, `confirmConversion: true`. A successful activation returns the schedule ID. A duplicate returns 409. Check history before retrying. See the request schemas in `/api/docs`.

### SUB01.3 · Verification and rollback

- [Calendar checks](../../packages/shared/src/subscriptions.test.ts) cover leap dates, short months, multi-week terms and revenue eligibility. [API checks](../../apps/api/src/subscriptions.test.ts) exercise staff and scoped keys, customer isolation, stale terms, simultaneous activation, contract confirmation, price changes and standalone edits. Run `pnpm --filter @crm-studio/api test subscriptions.test.ts` with `SUBSCRIPTION_TEST_DATABASE_URL` set only for an empty, migrated disposable PostgreSQL database to include the worker races and restore tests.
- In memory and PostgreSQL 16, seven trial days from 24 January 2028 produced no invoice on 30 January. Invoices on 31 January, 29 February and 31 March totaled 37,365 NGN minor units at version 1. Version 2 billed 18,000 once. Repeated workers and a competing manual scan produced exactly one invoice per term. Fresh and upgraded databases reached 51 migrations. Restoring an older archive retained its standalone schedule. Restoring the new archive recovered both prices, history and the 30 April renewal.
- After building, run `CHROME_CHANNEL=chrome node apps/api/qa/browser.mjs`. The [subscription journey](../../apps/api/qa/subscriptions.mjs) checks keyboard navigation, desktop and 390-pixel layouts, theme switching, conversion confirmation, a second price and restricted staff. All checks use synthetic data.
- Before rollback, stop the worker and disable manual billing runs and subscription writes. Take a compatible backup and retain migration 0050, including `subscription_prices` and all schedule columns. Older releases can mistake subscriptions for standalone schedules and cannot preserve their terms in portable backups. Keep billing writes and scans suspended on an older release. Restore archives on a compatible version. Compare each schedule's history, generated count and next date against invoices issued since the snapshot before resuming scans.

## SUB02 · Subscription changes

Continued on main at `9574148` with the local SUB01 changes, Node 24.14.0 and pnpm 10.32.1. The starting schedule supported activation and invoice history. It had no way to change the price or stop renewal through the subscription workflow. This batch covers staff-managed billing with synthetic records.

### SUB02.1 · Preview and confirm

In **Invoices → Recurring**, open **Manage subscription** on a subscription. Select a change and choose **Preview change**. Compare the effective date, remaining days, credit, charge, tax and next draft. **Confirm change** saves the calculation and any adjustment reference under **Accepted changes**.

- Upgrade or downgrade to the latest published version of a plan in the same currency. A different billing interval must start at renewal. Switching prices keeps the initial trial date. The chosen version remains fixed even if a newer price is published before renewal.
- Pause immediately or at renewal. A pause stops future invoices without crediting the current term. Resume keeps a future billing date. After a missed date, billing restarts today and skips missed periods.
- Cancel immediately to credit unused days, or cancel at renewal to prevent the next invoice. A scheduled cancellation can be withdrawn through **Renewal options** before its effective date. Resume similarly withdraws a scheduled pause. Other changes must wait until the scheduled change takes effect.
- Choose one more invoice or repeated invoicing within the recorded contract dates. Run overdue schedules before changing an active subscription. A completed term can be renewed through its next billing date. Cancellation is final once effective.

### SUB02.2 · Calculations and access

For an immediate change during a billed term, multiply the difference in prices by the unused UTC calendar days and divide by total term days. Include the effective day and exclude the next billing date. Use zero as the new price for cancellation. Round once to integer minor units, with exact halves rounded away from zero. SUB01 prices have no tax lines. Check the source invoice manually if it was voided, repriced or taxed. Changes before the first invoice, changes at renewal and adjustments rounding to zero create no adjustment document.

Positive adjustments create a draft invoice. Negative adjustments create a draft credit note linked to the term invoice. Check **Invoices** or **Credit notes → Issue draft** and follow existing approval and release procedures. Draft credits are unavailable for application or refund. No money is collected or refunded automatically.

Under `/api/v1/billing/subscriptions/:id/changes`, send the action and timing to `POST /preview`. To confirm, send the same inputs, returned `previewToken` and a new UUID `requestId` to `POST /accept`. Retry an uncertain result with the same body and actor. A stale or conflicting change returns 409. Check history and preview again. Both endpoints require invoice read and write plus customer read access. A positive credit also requires credit note read and write. Reading history with `GET` on the base path requires invoice, customer and credit note read access.

### SUB02.3 · Verification and rollback

- Use the [SUB01 test commands](#sub013--verification-and-rollback) with an empty disposable database. The [subscription tests](../../apps/api/src/subscriptions.test.ts) exercise both stores. From 31 March to 30 April 2028, a 15 April downgrade from 12,455 to 6,000 NGN minor units credited 3,228. Issuing the draft preserved the preview total. An upgrade to 10,001 charged 2,001. A reduction of one minor unit on 29 April produced no credit note. A duplicate confirmation returned the same adjustment.
- Fresh installation and upgrade from migration 0050 both reached 52 migrations on PostgreSQL 16. The portable archive restored the accepted calculations, retry result and scheduled cancellation. Repeated worker and manual scans produced no invoice for the canceled renewal. Also check a price change at renewal, a missed billing date during a pause, one more invoice and a withdrawn cancellation.
- The [browser journey](../../apps/api/qa/subscriptions.mjs) passed in desktop and 390-pixel Chrome with synthetic records. It covered cancellation at renewal, history, withdrawal, pause, resume and restricted access. Upgrading before the first invoice changed the next draft to ₦150.00 with no adjustment.
- Workspace typecheck, tests, lint, build and formatting passed. The two focused API cases passed with PostgreSQL enabled. The competing confirmations with distinct request IDs returned one success and one conflict in each store.
- Follow the [deployment procedure](../OPERATIONS.md#deploy-subscription-changes). Before rollback, suspend all billing writes and scans and take a backup. Preserve `subscription_changes` and `recurring_invoices.subscription_state`. Restore on a compatible release. Compare pending changes, draft references, issued credits and invoices against any activity after the snapshot before resuming the worker.

## SUB03 · Renewal recovery

Started on clean main at `c65370c` with Node 24.14.0 and pnpm 10.32.1. SUB01 generated drafts and SUB02 managed changes. An issued, unpaid term could continue generating drafts indefinitely. The starting revenue check counted a suspended subscription. This batch covers invoice recovery and optional Paystack reusable cards. Flutterwave and offline methods retain their existing manual workflows.

### SUB03.1 · Invoice recovery

Send the draft through the existing invoice workflow. The oldest outstanding issued term determines the hold. Staff can use **Invoices → Recurring → History → Copy payment link**. Workspace notification policy controls automatic reminders through day 14 inclusive. The default days are 1, 7 and 14. Automated reminder creation checks the schedule, spacing and cap. Delivery rechecks that the invoice remains open and overdue.

Starting on day 15, manual and worker scans suspend new invoices for that subscription. The API returns the overdue invoice number, due date and suspension flag in `schedule.recovery`. This billing hold excludes the schedule from recurring revenue. It does not revoke portal access or change a manual pause, contract end, pending cancellation or billing anchor. Paying, crediting or voiding the balance clears the hold once all remaining invoices are within grace. Standalone recurring schedules and unsent drafts do not trigger suspension.

### SUB03.2 · Authorization and retries

Follow [deployment and rollback](../OPERATIONS.md#deploy-renewal-recovery). Eligible primary contacts use `GET /api/v1/portal/invoices` and `POST /api/v1/portal/renewals/{id}` with the schedule ID. Authorization requires explicit confirmation of the payment, price version, amount and currency. Withdrawal uses the consent ID and remains available with invoice access. The server checks customer ownership, portal identity and approval rights. It verifies the original successful Paystack transaction, reference, ID, currency, amount, email and reusable card before enabling collection and again before submitting. The reusable code stays out of the database and webhook archive.

The hourly billing scan queues only workspace and invoice IDs. A signed job can collect a future issued term at the authorized full amount from the due date, with at most two retries from days 3 and 7. Missed attempts can run later within grace, at most one per UTC date. A changed price, paused schedule, pending change, withdrawn authorization, lost contact permission, partial payment or pending checkout prevents a new charge. The ledger reserves a distinct stable reference per attempt before submission. Only the creator submits it. Signed success callbacks or server verification settle through the normal invoice ledger. Unknown results only trigger verification. A retry requires reconfirming the previous failure. Stopping automatic payments leaves a previously submitted charge subject to reconciliation.

### SUB03.3 · Verification and rollback

- [Recovery checks](../../apps/api/src/renewal-collection.test.ts) passed in memory and PostgreSQL 16. They cover a restricted contact, unsigned worker input, non-reusable authorization, stale amounts, concurrent collection, a lost response, three distinct attempts at most, repeated callbacks, a delayed success before retry, withdrawal and manual checkout. A 12,000 NGN minor-unit renewal accrued reminders on days 1, 7 and 14. The worker and manual day-7 scans created one reminder between them. On day 15 both billing paths held the next draft. A late success settled once, removed the hold and suppressed the queued reminder. [Revenue coverage](../../packages/shared/src/subscriptions.test.ts) checks the suspended amount is excluded.
- Run `pnpm --filter @crm-studio/api test subscriptions.test.ts renewal-collection.test.ts` with `SUBSCRIPTION_TEST_DATABASE_URL` and `RENEWAL_TEST_DATABASE_URL` pointing to two separate, empty, migrated disposable databases. A fresh installation and an upgrade from 0051 both recorded 53 migrations after a repeat run. The portable restore rehearsal cleared consent even when restoring a snapshot taken before withdrawal. The existing legacy archive checks passed.
- After building, run `CHROME_CHANNEL=chrome node apps/api/qa/browser.mjs`. The [browser journey](../../apps/api/qa/renewals.mjs) covered the suspended state, payment link, portal payment, explicit keyboard confirmation, 390-pixel withdrawal and cleared hold. All provider responses were simulated. Live Paystack behavior, external delivery and production scheduling remain unverified.
- Use the [operations procedure](../OPERATIONS.md#deploy-renewal-recovery) to disable collection, reconcile uncertain attempts and drain billing jobs before rollback. Keep the ledger and migration in place.

## SUB04 · Portal subscription controls

Started on main at `c65370c` with local SUB03 work, Node 24.14.0 and pnpm 10.32.1. Staff could already change terms. The portal showed invoices and eligible payment settings. The first regression run reached the staff authentication fallback for the missing subscription list.

### SUB04.1 · Choose and review options

- Staff need invoice read and write plus customer read. Open **Invoices → Recurring → Manage subscription → Client portal options**. Choose cancellation, individual prices or both. Save to replace the available options. An empty selection withdraws them. Only the latest version in the subscription currency with a higher or lower price per term qualifies. A replacement price needs a fresh offer. The rest of the catalog stays private.
- Under **Invoices & Payments → Subscriptions**, invoice readers see their customer's terms, status, pending change and estimated next invoice. Approvers with invoice access can select an offered change, preview it, check the confirmation box and confirm. Impersonation permits viewing only. A change takes effect at the next scheduled invoice date, including the first invoice during a trial. A different interval starts on that date. The original trial does not restart.
- Staff retain immediate changes, proration, pause, resume, renewal settings and withdrawal of a scheduled cancellation. Existing amounts remain due. Portal confirmation never creates an adjustment or grants automatic collection authority. A confirmed change consumes the available options. Staff can offer new choices after it takes effect.

### SUB04.2 · Confirmation and notification

Under `/api/v1`, staff use `PUT /billing/subscriptions/{id}/portal` with the current `revision` (initially zero), `allowCancel` and `targetPriceIds`. The client reads `GET /portal/subscriptions`. Under `/portal/subscriptions/{id}/changes`, send `POST /preview` with `timing` set to `renewal` and action `upgrade`, `downgrade` or `cancel`. Include a target price ID only for a plan change. For `POST /accept`, repeat the inputs with `confirm` set to true, the returned `previewToken` and a new UUID `requestId`. Retry an uncertain response with the same body and contact. A conflict requires refreshing terms and reviewing again.

**Accepted changes** records the customer, contact, timestamp, price calculation and effective date. Confirmation emails use the existing delivery log and queue with document type `subscription_change`. Each eligible address receives one notice per new decision, subject to workspace delivery policy, invoice access, email opt-in and invoice notification preferences. Access and address checks run again on delivery. Email dispatch follows the billing commit. Check delivery logs for failures and confirm the saved decision before retrying.

### SUB04.3 · Verification and recovery

- Run `pnpm --filter @crm-studio/api test portal-subscriptions.test.ts` with `PORTAL_SUBSCRIPTION_TEST_DATABASE_URL` pointing to an empty, migrated disposable database to exercise both stores. The [checks](../../apps/api/src/portal-subscriptions.test.ts) cover customer isolation, restricted and impersonated accounts, exact confirmation, actor binding, price replacement, offer withdrawal, competing staff changes, retries, email delivery and portable restore.
- After building, run `CHROME_CHANNEL=chrome node apps/api/qa/browser.mjs` with the QA dependencies. The [portal journey](../../apps/api/qa/portal-subscriptions.mjs) exercises keyboard access, view-only billing, stale plan confirmation, theme switching and cancellation at 390 pixels.
- Follow the [operations procedure](../OPERATIONS.md#deploy-portal-subscription-controls) before rollback. Portable restore preserves confirmed changes and clears unaccepted offers. No live payment or email provider is needed for these checks.

The focused tests passed in memory and PostgreSQL 16. Replacing the offered 18,000 NGN minor-unit price invalidated the preview. A fresh confirmation for 20,000 produced one decision and a matching draft. Withdrawing the downgrade blocked the earlier preview. Concurrent staff pause and client cancellation produced one success and one conflict. The worker skipped revoked and deleted contacts and delivered once to an eligible reader through a simulated provider, including a repeat run. Portable restore retained the contact decision and removed an unused offer. Desktop and 390-pixel Chrome passed, including rejection after a price change from ₦350 to ₦450 and a separately confirmed cancellation for 1 April 2032. External delivery remains unverified.

Workspace typecheck, tests, lint, production build, formatting and roadmap planner checks passed. The focused PostgreSQL run used a fresh disposable database. No additional SUB04 migration was required.

## SUB05 · Subscription events and revenue

Started on clean main at `8a90116` with Node 24.14.0 and pnpm 10.32.1. The existing event catalog had no subscription events. The dashboard converted before monthly rounding, the report rounded before conversion and neither reported changes by subscription currency.

### SUB05.1 · Provisioning events

Configure an endpoint with `webhooks:manage` or `api_keys:manage`. The same permissions apply to delivery history and replay. An activation transaction, a change or a billing scan writes one delivery per matching active endpoint. The API and worker share schedule locks in PostgreSQL. Existing plans do not send retroactive activation events.

| Event                    | When to expect it                                                                                                                                                    |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `subscription.activated` | Activation saves the schedule, including a trial or future start. Check `effectiveDate` before provisioning. Reasons include `activation`, `resume` and `recovered`. |
| `subscription.renewed`   | The second or later term produces an invoice. The event includes the one-based term and invoice ID. An invoice can still be a draft. Check payment separately.       |
| `subscription.suspended` | A staff pause takes effect or a billing scan observes an issued renewal more than 14 UTC days overdue. Reasons are `pause` and `overdue`.                            |
| `subscription.canceled`  | An immediate cancellation commits or a due scan applies the scheduled cancellation. Previewing or withdrawing a cancellation sends nothing.                          |

Each JSON envelope carries `id`, `event`, `workspaceId`, `createdAt` and `data`. The data includes `scheduleId`, `customerId`, `priceId`, `currency`, `firstBillDate`, `effectiveDate` and `reason`. The schedule ID identifies the subscription throughout price changes. The event ID identifies a single transition. Treat delivery as at least once. Check the timestamp for freshness and verify `X-CRM-Signature-256` against `sha256=` plus the hex HMAC-SHA256 of the timestamp, a dot and the original HTTP body using the endpoint secret. Match `X-CRM-Delivery` to `id` and `X-CRM-Event` to `event`. Deduplicate by workspace and event ID. Reconcile late or out-of-order events with current terms before changing service.

Use `GET /api/v1/webhooks/deliveries` to find the delivery row. Send `POST /api/v1/webhooks/deliveries/{id}/retry` with that row’s ID. Replays keep the original payload and event ID and sign the request again. Pending deliveries stay queued. Both worker dispatch and replay recheck the endpoint and selected events. The worker normally attempts delivery up to five times with exponential backoff.

### SUB05.2 · Reconcile recurring revenue

Open **Reports → Revenue & MRR** or request `GET /api/v1/reports/revenue-mrr?from=2028-04-01&to=2028-04-30` with `reports:read`. The same grant controls CSV, HTML preview and PDF export. Opening the schedule ledger also requires invoice read access.

- **Active MRR** is today’s estimate. Each eligible schedule contributes once. A contract conversion uses the subscription’s own schedule. The signed agreement contributes no additional amount. A separate standalone schedule keeps its own contribution. Review any existing schedule covering the same work before converting a contract.
- **Calculation** uses the cycle total in minor units. Multiply by 52 for weekly, 26 for biweekly, 12 for monthly, 4 for quarterly or 1 for annual terms. Divide by 12 times the interval count and round half up per schedule before currency conversion. ARR is twelve times MRR. The dashboard and report use current workspace rates. Missing rates exclude those schedules from converted MRR and ARR. The report shows their original amounts in `recurringByCurrency`.
- **Subscription movements** use the selected inclusive UTC dates through today and the original plan currency. Opening MRR is the balance immediately before the first date. New MRR starts on the first billable date of a repeating plan. An increase in normalized MRR is expansion and a decrease to another positive amount is contraction. A temporary pause or overdue hold removes active MRR. Resumption adds it back at the applicable price. Churn is active MRR lost to cancellation or completion. A previously suspended amount cannot be deducted twice.
- **Closing MRR** equals opening plus new, expansion and resumed amounts, less contraction, suspended amounts and churn. The API returns these amounts as positive magnitudes in `subscriptionMovements`. A change counts on its effective date after application. Proration, adjustments, draft invoice totals and collections do not add recurring amounts. Standalone schedules have no subscription change history and appear only in the current breakdown.
- **Historical limits** apply to overdue balances. The first qualifying scan records the hold from day 15 and the first scan observing recovery records the release. Current MRR uses the live balance. A hold cleared entirely between scans, or before this release, cannot be reconstructed from the current balance alone.

### SUB05.3 · Verification and recovery

Run `pnpm --filter @crm-studio/api test subscriptions.test.ts renewal-collection.test.ts` with `SUBSCRIPTION_TEST_DATABASE_URL`, `RENEWAL_TEST_DATABASE_URL` and `PORTAL_SUBSCRIPTION_TEST_DATABASE_URL` each pointing to a separate empty, migrated disposable PostgreSQL database. After a production build, run `CHROME_CHANNEL=chrome node apps/api/qa/browser.mjs` with the QA dependencies. Use the [deployment and rollback procedure](../OPERATIONS.md#deploy-subscription-events-and-revenue-reporting) to pause delivery and reconcile restored subscriptions.

The [subscription checks](../../apps/api/src/subscriptions.test.ts), [renewal checks](../../apps/api/src/renewal-collection.test.ts) and portal checks passed in memory and PostgreSQL 16, six cases in total. A simulated receiver verified both HMAC signatures and the unchanged activation ID and payload on replay. Competing workers delivered once. Changing event selection blocked a queued delivery, disabling the endpoint blocked replay and an invoice-only key could neither replay nor open the report or its exports. The queue test used a simulated BullMQ queue and invoked the delivery worker directly. Live receivers and production scheduling remain unverified.

On 15 July 2028 the converted contract contributed 6,000 NGN minor units once alongside a restored standalone schedule worth 42. The annual USD price of 12,006 normalized to 1,001 before conversion. At the fixture rate of 1,600 the dashboard and report both showed 1,607,642 NGN minor units. Adding a CAD plan without a rate preserved its original amount and left the converted total unchanged. Cancellation removed 10,000 on 30 April while the March closing balance stayed at 12,455. The recovery test restored a closed suspension interval from the portable archive. The [Chrome journey](../../apps/api/qa/browser.mjs) passed desktop, 390-pixel, theme and keyboard checks for the report and subscription event choices.

Workspace typecheck, tests, lint, production build, formatting and all five planner tests passed. SUB05 uses the existing schema and backup graph. There is no additional migration. The selected batch ends here. Existing deferrals and finance blockers remain unchanged.

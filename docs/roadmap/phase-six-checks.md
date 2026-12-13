# Phase 6 checks

## UX01 · Interaction states

The pilot covers **Settings → Custom Fields** and the **Estimates list**. Initial checkout was clean on `main` at `6c715f6` with Node 24.14.0 and pnpm 10.32.1. Local Chrome with synthetic API responses reproduced both false empty states. Returning HTTP 503 to the reads below showed “All Areas (0)” and “No custom fields configured yet”, or “No estimates yet” and zero summary figures.

### UX01.1 · Inventory and follow-up batches

These are the pre-pilot behaviors. Each remaining batch can be reviewed independently against the pilot checks below.

| Area and batch                                                     | Loading and empty                                                                                                         | Unavailable, denied and recovery                                                                                                                                            |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Settings pilot · Custom Fields                                     | Missing data defaults to an empty array, including while loading. Area filters have no separate empty result.             | A failed GET looks empty. Write controls require workspace management. Save errors disappear with the toast.                                                                |
| Settings A · Logs, API keys, webhooks, billing configuration       | Logs can stay on loading without an overview. Other lists use empty fallbacks.                                            | Refresh Stats is unreachable on initial failure. Separate read failures from missing setup and explain management permissions.                                              |
| Settings B · Backups, system health, automations                   | Backups and workflows have loading and empty states. Health reports progress and service-specific reasons.                | Existing refresh, retry and setup links are useful. Check focus, denied reads and cached data after a refresh failure. Keep archive creation separate from retrying a read. |
| Sales A · Customers, leads, activities                             | Customer list distinguishes pending, filtered and first use. Leads wait for pipeline data.                                | Customer, pipeline and activity reads offer retry. Test revoked access on cached results and focus after recovery.                                                          |
| Sales B · Saved lists, opportunities and customer detail tabs      | Missing customer data can become zero rows. Opportunities can disappear while unavailable. Related tabs use empty arrays. | Explain missing dependencies and permission limits. Retry only the failed source without losing filters or selections.                                                      |
| Billing pilot · Estimates                                          | Missing list data and filtered pages show the first-use prompt. Summary falls back to current rows.                       | No read retry. Create is offered even without write access or a customer.                                                                                                   |
| Billing A · Invoices, recurring schedules, credit notes, approvals | Main lists distinguish loading, error and empty. Schedule history can fall back to no invoices.                           | Preserve existing list retries. Check denied access, history failures and focus return.                                                                                     |
| Billing B · Subscriptions, estimate detail and document editors    | Price versions distinguish loading and error. Detail and editor lookups can disappear or default to empty.                | Keep independent retries for customers, contracts and prices. Cover unavailable editor dependencies, field errors and dialog keyboard behavior separately.                  |

### UX01.2 · Pilot behavior

- Open `/settings/custom_fields`. Staff can read definitions. Only users with `workspace:manage` see mutation controls. After a successful read, choose **Create first field** or filter by area. **Show all areas** returns focus to the filter. Invalid fields have visible labels and linked errors. Correct the highlighted field and submit again. A failed save leaves the form open.
- Open `/estimates` with `estimates:read`. The list and summary load independently. Retry only the failed read. A denied estimates request hides both results. Search, status, customer, date and page selections have a separate no-match state. **Clear filters** returns focus to search. Dates still filter the current page and the summary still uses the existing 200-row request.
- Creating estimates needs `estimates:write` and an available customer. The picker requires `customers:read`. The setup link appears only for staff who can also add customers, after a successful empty customer response. Invoice conversion requires `invoices:write`.
- A connection failure offers **Retry**. An offline read waits for reconnection. Sign in again after a 401. Ask an administrator to review permissions after a 403. A retry never resubmits a write.

### UX01.3 · Reproduction and verification

Use a disposable staff session with synthetic records. Intercept GET requests to `/api/v1/custom-fields`, `/api/v1/estimates` (list and summary separately) and `/api/v1/customers`. Delay a response, return 503 twice, then return 200 with an empty array. Repeat with a populated response, a read-only role and denied access.

1. Check the loading status, error alert and named retry buttons. No failed read should display a first-use prompt or a zero count for that source. Use Enter and Space. Retry keeps focus while busy and after another failure. Success focuses the recovered region if focus stayed on Retry.
2. Check setup with and without customer permissions. Filter results and clear the filter. Open and cancel a new field, edit a field, submit a blank label and deny a save. Check the invalid input description, retained draft and focus return. Open and dismiss the first estimate editor.
3. Repeat at narrow width and with dark theme and compact density. Check contrast, wrapping and keyboard focus. The data tables scroll inside their panels.

Run `pnpm --filter @crm-studio/web test` for the regression suite in `InteractionState.test.tsx`. The pilot uses the existing services and schemas. To roll back, restore the preceding web bundle. No database, worker, backup format or provider changes are required.

### Local results

- All seven web tests passed. Chrome with intercepted API responses reproduced the original failure and verified repeated retry, successful recovery, separate summary failure, first use, filter reset, populated lists, permission denial, validation and focus return. Pressing Escape inside the date picker previously dismissed the editor too. The shell now respects a handled key event. In Chrome the first press dismissed the calendar and the second returned focus to **Create first estimate**.
- At 1280 × 800 and 360 × 800 the checked content fit its container. Axe reported no violations in the sampled pilot regions, including dark compact validation and estimate error states. The desktop and narrow checks used the default accent. Other accent choices and physical devices were not tested.
- Orca in an isolated Chrome session recorded speech output for the failed estimates read. On Custom Fields its event log identified the focused retry button, the invalid label input and the linked live error description. Chrome accessibility snapshots also exposed the labeled filters and retry controls. The check used logs. Audio playback and other screen readers remain unverified.

## UX02 · Tables and keyboard use

Work started on `main` at `6c715f6` with the UX01 changes already in the working tree. The selected tables are Customers, Leads → Table and their CRM08 saved views. Board movement covers leads and project tasks. Other lists and editors retain their existing controls.

Previously, the main lists used fixed columns and board users dragged cards to change stages or statuses. The main lists now reload the last applied layout after an interruption. They remain usable without opening CRM08, including when a record policy disables saved views. The board dialogs offer the same moves without dragging.

### UX02.1 · Table preferences

- Open **Columns**, choose visible fields, drag a grip or use the up and down buttons. The record name stays first. CRM08 needs at least one additional field. Use the width sliders or drag a column boundary. **Apply** saves the layout. **Reset** followed by **Apply** restores defaults, including sort order. **Cancel** or Escape discards the draft.
- Use a sortable header or the sort selector. Customer ordering applies before server pagination. Lead values sort by currency, then by integer minor units. No exchange rate is implied. At narrow widths rows show labels, links and actions together. The sort selector remains available.
- Each workspace, staff member and table has a separate browser preference. Version 1 records column IDs, widths in pixels and sorting. Missing storage leaves the controls usable for the current page. Unknown versions use defaults. The current permitted definitions determine which columns, saved widths and sort keys survive. A layout never triggers a field lookup. The normal list response may still contain permitted fields the user chose to hide.

### UX02.2 · Keyboard and saved views

- Outside an editor or dialog, **Alt + Shift + C** opens Columns and **Alt + Shift + S** focuses sorting. Tab to a header divider and press Left or Right to resize by eight pixels. Use the dialog sliders for finer changes. The column dialog lists the shortcuts.
- On the lead or task board, choose **Move lead** or **Move task**, choose the record and destination, then activate **Move**. Keyboard and drag changes share the same write permission and mutation. An archived pipeline or a converted lead cannot be moved. The toolbar button retains focus after the dialog closes.
- In **Saved views**, apply a view, change its layout and choose **Save as new view**. Personal and team views use the existing CRM08 access rules. Only workspace managers can save team views. The API retains the ordered `columns` and legacy `sort` fields alongside an optional versioned `layout` with widths and precise sorting. Existing views remain readable. This is separate from the main table's local preference.

### UX02.3 · Verification and rollback

1. Run `pnpm --filter @crm-studio/web test`. The five table cases in `RecordTable.test.tsx` cover user and workspace isolation, removed fields, stale versions, bounded widths, access changes, ordering and legacy view compatibility. In `apps/api/src/phase-two.test.ts`, the saved-view case reproduced dropped layout fields before the fix. It checks team visibility, denied writes, invalid versions and keys, and paginated code ordering.
2. With synthetic data in Chrome, resize, reorder, hide, reload, cancel, reset and sort. Focus stayed on the sorted customer header through the request. Opening customer and lead dialogs and dismissing them with Escape returned focus to their controls. Keyboard moves produced one PATCH per board and announced the result. A legacy CRM08 view and a new one with reordered columns, an adjusted width and descending email order both reopened correctly.
3. Repeat as a reader with hidden email, WhatsApp and tax ID. The customer list dropped the restricted data, counts and write actions. Its request log showed no extra field or overview lookup. Removing customer read access suppressed the list request entirely. Lead saved views made no customer request.
4. Chrome checks used intercepted API responses, desktop widths of 1280 and 1366 pixels, and a 360 × 800 dark compact viewport. Axe reported no violations in the sampled tables, saved views, column and move dialogs, customer editor, custom fields dialog, lead drawer, creation and capture forms. Physical devices and other browsers were not tested.
5. A separate PostgreSQL 16 check ran migrations on an empty disposable instance, created a personal legacy view and a team view with a version 1 layout through the API, then recreated the app and read both back. Column ordering, widths, sort and visibility survived. Sorting codes A01 and Z01 before pagination returned A01 on the first one-row page.

Roll back the web and API bundles with their matching shared library. Older clients read the legacy columns and sort fallback and ignore the extra layout detail. Browser preferences are local. Server views remain in the existing `sales_entries` JSON data. No new migration, archive format, worker job or external service is involved.

## UX03 · Protect unsaved work

Started on `main` at `6c715f6` with the UX01 and UX02 changes in the working tree. Node 24.14.0 and pnpm 10.32.1. Before this change, editing and leaving these forms lost the input. The first API regression returned a missing route for the recovery read.

### UX03.1 · Private copies

- The pilot covers new and edited invoices, new and edited proposals, and **Helpdesk → Shared inbox → Reply by email**. Recurring invoices, estimates, templates, campaigns, bulk sends and provider configuration are outside this pilot.
- Open the same editor to find its recovery copy. Each staff member has one new-invoice slot and one new-proposal slot per workspace, plus a separate slot for each existing document or email thread. An edit schedules an autosave after 850 ms of inactivity. **Save recovery copy** saves immediately. While changes are pending, leaving the editor, changing workspace pages or closing the browser prompts a warning.
- The manual actions still create or update the actual document, send the proposal, or send or schedule the reply. The editor checks the revision before submission. Success removes only that revision. A failed submission leaves the input available. If the outcome is uncertain, check the document list or delivery history before submitting again.
- The version 1 payload contains only the selected form inputs. Invoice numeric text stays editable until explicit submission uses the existing money conversion. Proposal pricing uses integer minor units. The reply includes the intended recipient, message, send-later choice and local time. Preview approval, send request IDs, provider fields, signatures and authentication data are excluded. The shared validator rejects common credential patterns. Staff must keep credentials out of free text.

### UX03.2 · Recovery and conflict handling

1. Choose **Compare versions** to see differing inputs, then **Recover** to populate the editor or **Discard copy** to delete the copy after confirmation. Recovery has no send, schedule, issue or document-write action. A recovered scheduled reply needs a fresh preview. Check the recipient, local timezone and date again.
2. If another tab saves first, autosave and submission pause. Compare this tab with the saved version. Copy any edits you want to keep before choosing **Use saved version**. Reapply them manually. When another tab discarded the copy or it expired, starting a new copy requires a separate choice. If the original document changed, reopen it and compare before reapplying any edits.
3. On validation failure, correct the inputs and retry. On a connection failure, keep the editor open. After session expiry, sign back in as the same staff member and reopen the editor. Only acknowledged saves can be recovered after a reload. There is no local storage fallback.
4. See [operations and rollback](../OPERATIONS.md#editor-recovery-copies) for access rules, expiry and archive handling.

### UX03.3 · Verification

- `apps/api/src/editor-drafts.test.ts` checks incomplete inputs, invalid versions and credentials, scope isolation, expired sessions, competing creates and updates, stale deletion, original proposal changes, expiry and separation from invoice and proposal creation. `apps/api/src/conversations-workflows.test.ts` checks a denied reader, mismatched recipient and zero delivery or scheduling with a fake transport. `apps/web/src/components/EditorDraft.test.tsx` checks the field comparison and credential exclusions.
- Run `pnpm --filter @crm-studio/api exec vitest run src/editor-drafts.test.ts` with `EDITOR_TEST_DATABASE_URL` pointing only to a disposable database. The integration case initializes a workspace and replaces it during restore. Local PostgreSQL 16 checks covered an empty database and an upgrade from 0052. In both, one of two competing writes succeeded. The other returned 409. Recreating the app preserved the winner. A simulated older archive without the new table restored with no copies. A current archive restored both copies. Advancing the cleanup time beyond seven days removed them.
- Chrome used intercepted responses and synthetic records. Reload and recovery in each pilot emitted only draft writes. Two proposal tabs retained both versions for comparison. Canceling navigation kept the unsaved editor open. An empty title, a rejected document save, a simulated 401 and a full sign-out preserved the last acknowledged revision. Recovering a scheduled reply restored the text and time and left scheduling disabled pending preview. Discard reset the form.
- Checked the recovery region in light mode at 1280 × 800 and dark compact mode at 360 × 800. Axe reported no violations in the sampled recovery panels. A narrow invoice starts with its optional preview collapsed. These checks used desktop Chrome emulation, without physical devices or live email providers.
- Repository checks passed with `pnpm typecheck`, `pnpm test`, `pnpm lint`, `pnpm build` and `pnpm format:check`. The separate PostgreSQL run selected four recovery cases across two test files. All four passed. No production workspace or external sender was used.

## UX04 · Localize the interface

Started on `main` at `6c715f6` with UX01–03 in the working tree. Node 24.14.0 and pnpm 10.32.1. The first profile test saved `fr-FR` and received an undefined locale. The existing profile had a timezone, date format and week start. The locale field was missing.

### UX04.1 · Inventory and shared behavior

The pre-pilot TypeScript syntax tree scan counted **5,211** occurrences in `apps/web/src`. It includes JSX text with at least two consecutive English letters and literal `aria-label`, `placeholder`, `title` and `alt` attributes in non-test TSX. Repeats count separately. Counts exclude computed text, service responses, emails and PDF markup.

| Area          | Occurrences | Area       | Occurrences |
| ------------- | ----------: | ---------- | ----------: |
| App           |          65 | Components |          97 |
| Accounting    |         593 | Auth       |         198 |
| Billing       |         723 | Campaigns  |         205 |
| CRM           |         690 | Dashboard  |          98 |
| Engagement    |         246 | Helpdesk   |         342 |
| Notifications |         180 | Payments   |         261 |
| Platform      |         602 | PM         |         350 |
| Portal        |         285 | Profile    |          76 |
| Reports       |         200 |            |             |

The manual review also covered menu titles, profile option arrays, payment errors, feedback messages, statement event descriptions and the HTML/PDF template. The [shared helpers](../../packages/shared/src/localization.ts) use English source messages as keys and fallback. The [French catalog](../../packages/shared/src/fr-FR.ts) uses named placeholders. Keep document numbers, customer input and project names out of key lookup. Plural rules come from the locale. Numeric dates follow the selected format. A timezone applies only when turning an instant into a calendar day.

### UX04.2 · Pilot

- Staff choose English (United States) or French (France) in My Profile → Preferences & Layout. The shell, sidebar and mobile navigation, preference forms, personal notification settings, manual payment form, payment ledger controls, feedback and staff customer statements use that choice. Shared calendar and preview controls follow the staff locale.
- `PATCH /api/v1/auth/profile` accepts `prefs.locale` of `en-US` or `fr-FR`. Old or unknown stored values read as English. The current profile JSON and backup path already cover this preference. No database migration, new grant, job or external service is required. Switch back to English or redeploy the previous web and API versions for rollback.
- A staff user needs the existing payments write grant to record a payment and invoices read grant to retrieve a statement. Staff JSON, HTML and PDF reads use the signed-in profile. Query dates, file identifiers and references stay canonical. Currency follows the invoice or selected statement. Parsing rejects ambiguous separators, overprecision and unsafe integers before submission.
- This pilot leaves other screens, raw server errors, historical notification bodies, outgoing email, the client portal and other document types in their existing language. The language of a manually downloaded staff PDF follows its creator.

### UX04.3 · Verification

- Shared regression tests cover missing messages, unknown locales, named placeholders, French zero and singular forms, midnight in Lagos, numeric dates, localized grouping and round trips through the maximum safe integer for NGN and XOF.
- Chrome with synthetic API responses at 1320 and 360 pixels exercised the English to French profile switch, page title and language, long labels, dark compact layout, Monday-first calendar, date range validation, payment feedback and English fallback. The mobile manual payment and statement dialogs had no axe violations on the final run. Screen reader speech was not tested.
- The manual form rejected `1.234,56` for French NGN and `1 234,00` for XOF. It submitted `1 234,56` as 123456 NGN minor units and `1 234` as 1234 XOF minor units, with ISO payment dates. No payment or email left the fixtures.
- The same two-entry fixture in Chrome and a rasterized A4 PDF showed 2 234,56 ₦ invoiced, 1 000,00 ₦ paid and 1 234,56 ₦ closing. The rows retained `INV-2026-0001` and `REC-2026-0002`. The PDF used headless Chrome. The route tests captured renderer HTML. No external Gotenberg deployment was exercised.
- The focused profile and statement suites passed all four tests with a disposable PostgreSQL 16 database enabled. The tests cover profile persistence, rejected locale updates, unchanged financial fields and references, localized staff HTML and PDF input, portal isolation and permission checks. The PostgreSQL test is opt-in during the ordinary workspace run.
- Workspace type checking, tests, lint, production build, formatting, diff checks and the five planner tests passed. The [staff dashboard plan](06-productivity.md#staff-dashboard-enhancements) now follows UX04. Complete DASH01–DASH12 before MOB01.

## DASH01 · Staff Home priorities

Verified locally on `main` at `6c715f6` with Node 24.14.0 and pnpm 10.32.1. Existing Phase 6 edits, including the interaction components, localization and roadmap changes, remain in the working tree. These checks use the built staff app and an in-memory API with synthetic records.

### DASH01.1 · Priorities and layouts

The default Home view puts urgent work first, then **Key figures** and supporting charts and lists. Previously all indicators competed for space and net profit appeared only in the revenue panel. Owners now see the following five cards in order.

| Figure                  | Basis                                                        | Source                |
| ----------------------- | ------------------------------------------------------------ | --------------------- |
| Net collections         | Receipts less refunds by payment date in the selected period | Payments              |
| Outstanding receivables | Current unpaid balances, excluding drafts and void invoices  | Invoices              |
| Pipeline value          | Leads created in the period in open pipeline stages          | Leads                 |
| Net profit              | Net collections less expenses dated in the period            | Payments and Expenses |
| Active customers        | Current customers with active status                         | Customers             |

Home uses the first five permitted measures. For example, a guest sees active projects and open tasks. **More figures** opens the secondary measures. Existing templates, hidden widgets, personal layouts, widths, widget dates and saved reports retain their settings. DASH02 renames the existing **Action center** widget to **Today**.

### DASH01.2 · Access and recovery

The [summary service](../../apps/api/src/services/dashboard-service.ts) returns permitted `indicators` and failed sections in `unavailable`. [Key figures](../../apps/web/src/features/dashboard/KeyFigures.tsx) checks both the current layout permissions and the summary before showing values and source links. Profit requires payment and expense read access. A valid zero stays visible. Failed sections offer retry and cannot produce an empty alert queue confirmation. Restricted roles see an access notice.

Source links open the relevant module. Filtered destinations follow in DASH03, comparisons in DASH04 and financial reconciliation in DASH05. Deploy the API before the web app. For rollback revert the web app first, then the API. There is no new storage, migration, backup change, external provider or background job.

### DASH01.3 · Checks

- [API tests](../../apps/api/src/dashboard-layouts.test.ts) cover role changes, partial finance permissions and recovery from a failed pipeline read. [Web tests](../../apps/web/src/features/dashboard/KeyFigures.test.tsx) check guest priorities, permission changes arriving in either order, zero, losses and unavailable data.
- Run `CHROME_CHANNEL=chrome node apps/api/qa/dashboard.mjs` after building. Set `DASHBOARD_SCREENSHOTS=output/playwright/dash01` to retain the [Chrome journey](../../apps/api/qa/dashboard.mjs) captures. Checked empty, busy and restricted Home views at 1366 × 900 and narrow layouts at 390 × 844, including dark mode, a 70-character first name and a ₦1,234,567,890,123.45 balance.
- Checked ₦550,000 received, ₦80,000 in expenses, ₦470,000 profit, ₦980,000 pipeline and one active customer. Verified keyboard access to secondary figures and Customers, retry after a simulated finance outage, a saved one-third-width widget with a 30-day period, live permission removal, report deletion and role template changes.

## DASH02 · Today

Implemented on `main` after checkpoint `0b11ab4` with Node 24.14.0 and pnpm 10.32.1. The prior action center showed up to six alerts and omitted scheduled lead work. [Today](../../apps/web/src/features/dashboard/TodayPanel.tsx) uses the same `attention` widget, preserving its layout position, width and visibility.

### DASH02.1 · Responsibilities

- **My work** shows assigned overdue tasks, lead activities due today or earlier and assigned tickets needing attention. **Team work** shows other permitted assignments, unassigned work and shared queues. A record appears in only one group.
- Invoices and tasks become overdue after their due date in the workspace timezone. Signed, active and expiring contracts ending today through day 30 use the same calendar. Changing the dashboard reporting period leaves these alerts current.
- CRM01 activities use their scheduled timezone and owner. A matching activity supersedes the lead's older follow-up field, even after completion or cancellation. Closed leads and customer-only activities stay out. A support ticket with two missed deadlines counts once, under the earliest outstanding deadline. A finished first response or paused resolution does not create a new breach. Other urgent tickets and pending client registrations remain available.

### DASH02.2 · Order and access

The [summary](../../apps/api/src/services/dashboard-service.ts) returns grouped counts, earliest dates and [totals by original currency](../../apps/api/src/services/today-actions.ts). Overdue work comes first, then pending reviews, urgent tickets and same-day follow-ups, then upcoming renewals. The dashboard breaks ties by date and stable group ID. It displays two rows per group initially. Expand the remaining alerts with the keyboard or pointer.

The server checks the source permissions before returning an alert. Payment proof review requires both `payments:read` and `payments:approve`. The browser rechecks role access while layouts refresh. Today links to existing screens. Approvals, messages and other changes require the existing review steps. A failed section offers retry and suppresses the all-clear message. DASH03 will carry filters into the destination lists.

### DASH02.3 · Verification and rollback

- [API tests](../../apps/api/src/dashboard-layouts.test.ts) passed with the in-memory stores and the opt-in lead schedule check on a disposable PostgreSQL 16 database. The latter uses `DASHBOARD_TEST_DATABASE_URL` pointing to an empty migrated test database. Covered Lagos midnight, a partial payment, excluded paid invoices, duplicate reminders, completed work, access removal, separate NGN and USD amounts, contract expiry and support deadlines. The proof, support and contract cases use mock records.
- [Web tests](../../apps/web/src/features/dashboard/TodayPanel.test.tsx) cover revoked permissions and partial outages. The [Chrome journey](../../apps/api/qa/dashboard.mjs) checked two overdue invoices of ₦180,000 and ₦250,000 against ₦750,000 outstanding including a ₦320,000 future invoice. Verified the seven-day switch, keyboard navigation, additional alerts, live access removal, saved layouts and narrow dark mode. Reproduce after building with `CHROME_CHANNEL=chrome DASHBOARD_SCREENSHOTS=output/playwright/dash02 node apps/api/qa/dashboard.mjs`.
- Deploy the API first. Roll back the web app before the API. The [sales stores](../../apps/api/src/services/sales-store.ts) only read existing records. No new table, migration, backup change or worker job is required. All records were synthetic. No provider, approval or outbound communication was needed.

## DASH03 · Open contributing records

The [record report](../../apps/web/src/features/dashboard/DashboardRecordsPage.tsx) uses the original module path with a `dashboard` query. Home sources carry the selected window, chart bucket, stage, status, assignment and currency where applicable. Today and current balances stay independent of reporting dates. Net profit links to its two inputs. Rows open the underlying record, with registration decisions remaining in the access review queue.

The staff-only `GET /api/v1/dashboard/records` rechecks source permissions, rejects unknown filters and reuses the summary calculation. A settled invoice or reassigned task leaves its old selection on refresh. Browser history stores selection criteria and view state only. Back restores the reporting dates, expanded panels, focus and scroll under the current user's layout. A changed workspace currency requires reopening the selection.

[Focused tests](../../apps/api/src/dashboard-layouts.test.ts) checked two overdue invoices totalling ₦430,000 against ₦750,000 outstanding, settlement, permission removal, chart totals, leap-day invoices, assignment scope and stage filtering. [Web tests](../../apps/web/src/features/dashboard/dashboard-links.test.ts) checked direct links and current versus period filters. Deploy the API before the web app and roll back the web app first. No migration, persistent report or external action is required.

## DASH04 · Reporting periods

The Key figures panel shows the exact dates for net collections, expenses, net profit and campaign emails sent. Its small charts show cumulative totals at up to seven dates. Each chart has an accessible name with the actual dates and amounts. Current balances, open records and other statuses have no historical snapshots. Home shows which records fall in the selected period and omits comparisons for these figures.

- The [comparison windows](../../apps/api/src/services/dashboard-comparisons.ts) use the profile timezone with the workspace timezone as fallback. Rolling days and custom dates use an equally long preceding interval. Month to date uses the preceding month through the same day. Year to date and the last 12 months shift back one year. A missing day clamps to month end. The current day is marked incomplete. All time and ranges extending into the future have no comparison.
- The API uses the same authorized payment and expense rows, payment dates, refund treatment and conversion rules as Income vs Expenses. Prior totals use the same rates as current totals. Missing exchange rates in either window suppress the affected comparison. A source with no qualifying records on or before the previous end date has unknown history. Prior inactivity after observed activity counts as zero. Profit needs both sources.
- Change uses the absolute size of the previous amount as its denominator so a smaller loss reads as an improvement. A zero baseline shows the amount change without a percentage. Campaign volume has no favourable direction.
- [API tests](../../apps/api/src/dashboard-comparisons.test.ts) reconcile February 27–29, 2024 and March 1–3 with the income report. The synthetic NGN figures show 275 and 390 minor units collected, 300 and 90 spent, and profits of −25 and 300. Tests cover a profile date boundary, daylight saving, leap years, custom overrides, NGN and XOF, missing rates and restricted inputs. [Web tests](../../apps/web/src/features/dashboard/FigureComparison.test.tsx) cover negative and zero baselines, unavailable history, accessible trend labels and French dates.
- Deploy the API before the web client. To roll back, revert the web client first. There is no new storage or background job.

## DASH05 · Finance and cash forecasts

The revenue widget uses issue dates for billing and expense dates for costs. Net receipts include older invoices paid during the selected dates. Each completed refund reduces the original receipt. The settlement percentage counts positive, non-draft, non-void invoices issued in the selected period that have zero balance today. Applied credits can settle invoices without adding cash. Refunds can reopen balances. No eligible invoices means no percentage. This live count is separate from REP01’s day-30 collection study.

- [Finance details](../../apps/web/src/features/dashboard/FinanceDetails.tsx) splits open balances by due date against the current workspace day. Recurring revenue uses the active schedules and UTC valuation date in Revenue & MRR. Churn uses SUB05’s effective subscription events in the selected period and excludes suspensions.
- Original currency figures stay visible. [Conversion and aging](../../apps/api/src/services/report-finance.ts) are shared with Revenue & MRR, AR Aging and Income vs Expenses. Amounts convert from major-unit rates with integer arithmetic and currency-specific precision. Missing rates exclude the affected amounts from base totals and display warnings. These reports use current workspace rates even when an invoice was booked at its own rate.
- Staff with accounting, invoice and expense read access see [FIN11 projections](../../apps/api/src/services/dashboard-finance.ts) for 30, 60 and 90 days including today. Each link opens the matching Accounting horizon with the ledger opening balance, 100% collection, no delay and approved supplier bills with due dates. Pending postings and unscheduled bills are flagged. A failed forecast leaves actuals available.
- [In-memory API checks](../../apps/api/src/dashboard-finance.test.ts) reconcile two of eight March invoices settled, ₦20,600 billed, ₦327.66 net receipts, ₦10 costs and ₦317.66 profit against individual report ledger rows. They include an older receipt, partial payment, refund, credit, XOF conversion, excluded CAD, no eligible invoices, role restrictions and all three FIN11 forecasts. [Subscription tests](../../apps/api/src/subscriptions.test.ts) compare native churn and monthly revenue with SUB05. [Web checks](../../apps/web/src/features/dashboard/FinanceDetails.test.tsx) cover both languages, date and horizon links, currencies and permission removal.
- Deploy the API before the web client. Revert the web client first to roll back. The previous API restores its older conversion and collection-rate definitions. No schema, archive or job changes are required.

## DASH06 · Interactive charts

Select a cash flow column by touch, pointer or keyboard. Left and right arrows change the period. Home and End jump to the first and last period. Follow an amount below the chart to see the matching rows. The patterned legend can hide series. **Show data table** retains every permitted series, full amounts and exact dates. Invoice and task distributions place their labelled links below the ring on narrow screens.

The pipeline groups leads by stage and creation date. The separate opportunity chart counts won and lost deals by actual UTC closing month within the selected dates. Each month links to both outcomes. The table also links to each outcome separately. Months with no decisions are omitted. Reopening a deal removes it from the closed count.

The [chart tests](../../apps/web/src/features/dashboard/DashboardCharts.test.tsx) cover long names, large NGN and XOF amounts, missing rates, leap day, French output, empty and single-point series, changing grants and links. The CRM06 regression checks the rows before and after reopening and another user's access. Chrome verified the conversion link, individual opportunity and keyboard focus on return. The portal keeps its existing charts. Roll back the staff web bundle before removing the record and conversion endpoints.

## DASH07 · Personal layouts and indicators

Open **Customize → Key figures → Arrange indicators**. Use a drag handle, the arrow buttons or Alt + ↑ and Alt + ↓ to reorder cards. Choose **Pinned**, **More figures** or **Hidden** for each indicator. Single, double and full widths adapt to the available space. **Reset indicators** restores the first five permitted measures. Owner, Finance, Sales, Project manager and Support starters replace the current draft view. Save as new to keep the original layout.

- The saved dashboard period applies when opening a layout. Individual widget periods still take precedence. A return from a record restores the selected period. **Customize narrow screens** starts a separate copy for viewports up to 760 pixels wide. Disable it to follow the wide arrangement again. Publishing a role template uses only permitted built-in widgets from the wide arrangement. **Reset to role default** selects that template without deleting personal layouts.
- [Layout schemas](../../packages/shared/src/dashboard-layouts.ts) extend existing user preferences and template JSON. Existing layouts need no conversion. The API validates both arrangements, filters revoked indicators even if hidden, and uses one version for the entire save. [API checks](../../apps/api/src/dashboard-layouts.test.ts) cover conflicting saves, role changes, malformed options and legacy layouts. [Web checks](../../apps/web/src/features/dashboard/LayoutEditor.test.tsx) cover starters, French controls, hidden details and access changes.
- The Chrome check saved a 30-day period, reordered cards by keyboard, verified a double-width card and hid an amount on a narrow screen. The recovery drill restored the updated layout. No migration is needed. Before downgrading to a version with the older strict schema, preserve a backup of the new preferences. Older clients and APIs may ignore layouts containing new fields or widget IDs.

## DASH08 · Sales and customer follow-ups

[Sales and customer follow-ups](../../apps/web/src/features/dashboard/FollowUps.tsx) shows the five largest invoiced customers and each customer's share of invoiced revenue by original currency. A customer counts once per currency with a positive invoice issued in the window, excluding drafts and voids. Retention divides the number invoiced in both windows by the number invoiced in the previous DASH04 window. An empty prior cohort has no rate. Open the current total, a customer amount or the previous period to inspect the underlying invoices. Both customer and invoice read access are required.

- As of today in the profile timezone, an open, unconverted lead needs contact after 14 days. An active customer account needs contact after 90 days. The [activity calculation](../../apps/api/src/services/dashboard-followups.ts) uses completed CRM activities, falling back to creation or joining for records without activity. Converted leads contribute only when the user may read them. A failed activity read shows an unavailable message.
- Expected closures cover today through day 29, independently of the reporting period. CRM06 permissions apply to each opportunity. Workspace managers see permitted team opportunities and other staff see their own. CRM06 weights each opportunity at its stage probability and rounds it in minor units before aggregation. Each currency has its own total. Conversion counts wins divided by wins plus losses, by actual close date in UTC. A reopened deal leaves the closed set. Select a conversion rate or a forecast to see its records.
- [Focused checks](../../apps/api/src/dashboard-followups.test.ts) covered distinct customers, NGN, USD and XOF, inactivity at midnight, absent history and two open opportunities of 101 minor units each at 50% probability. They total 202 with a weighted amount of 102. [Route checks](../../apps/api/src/dashboard-layouts.test.ts) covered revoked customer and invoice access, owner scope and invoice reconciliation. [Web checks](../../apps/web/src/features/dashboard/FollowUps.test.tsx) covered visible roles, concentration and filtered links.
- This widget uses the existing sales and invoice stores. Roll back the web app before the API. No new table, data migration or background process is required.

## DASH09 · Project risks and team workload

[Project risks and workload](../../apps/web/src/features/dashboard/Workload.tsx) shows active, permitted projects flagged at risk, past due or with overdue milestones, tasks or subtasks. Each project counts once, including when several reasons apply. Deadlines use the workspace day and show unfinished milestones through day 14, overdue work and tasks or subtasks due today. Open meetings assigned to the viewer use the profile day and timezone. Links open the project, milestone timeline, task or CRM activity. Meetings require the corresponding lead or customer permission.

- [Assignments and time](../../apps/api/src/services/dashboard-workload.ts) exclude archived and completed projects. Private projects require membership. Task readers see current assignments, including unassigned work. Each parent task owns its estimate once, even when a colleague owns a subtask. Use **Task → Schedule** to enter minutes. A blank estimate stays unknown and zero is a recorded estimate.
- Project readers see billable and non-billable minutes by time-entry author, using the UTC start date for the selected period. The timesheet report can include additional historical projects. Workload covers active visible projects only. A missing meeting source leaves the rest of the widget usable.
- [API checks](../../apps/api/src/dashboard-workload.test.ts) cover workspace midnight in Lagos, profile midnight in New York, reassignment across subtasks, private, archived and completed projects, role changes, missing estimates, duplicate risk reasons and the milestone cutoff. Two entries reconcile to 75 billable and 15 non-billable minutes in the timesheet report. [Web checks](../../apps/web/src/features/dashboard/Workload.test.tsx) cover revoked sources, direct links, localized meeting times and zero versus missing estimates.
- The task estimate uses the existing nullable database column and portable backups. Deploy the API before the web app and revert the web app first for rollback.

## DASH10 · Monthly goals

[Goals](../../apps/web/src/features/dashboard/Goals.tsx) uses the workspace’s current calendar month and default currency independently of the dashboard period. Staff see only metrics for sources they can read. Edits require both source access and `workspace:manage`. Targets are shared across the workspace. The [service](../../apps/api/src/services/dashboard-goals.ts) stores monthly targets in workspace settings under `dashboardGoals[YYYY-MM:CCC]`, rejects stale versions, and preserves explicit zero separately from unset. A new month or currency starts with no targets. Roll back the web client first, then the API. Older versions ignore this settings key. No migration is required.

- Revenue sums issued invoices excluding drafts and voids. Collections sum successful receipts net of refunds by payment date, including payments against earlier invoices. Both use native minor units month to date.
- Conversion measures visible wins among won and lost opportunities by CRM06 close date across currencies. Retention measures the share of the previous comparable invoice cohort invoiced again in the same currency, using DASH08. Rates use basis points and show no result for an empty denominator.
- Delivery counts visible, unarchived projects marked complete and due this month. Projects lack historical completion timestamps. CRM06 personal monthly won value and FIN11 native monthly posted income retain their own targets and source links. Project and department budgets are independent views of the same postings.

[API checks](../../apps/api/src/dashboard-goals.test.ts) reconcile ₦200 issued, ₦20 collected, 1 of 2 deals won, 1 of 2 customers retained, one project delivered, ₦150 won against ₦100 and FIN11 postings against ₦300. They also cover Lagos rollover, stale edits, permission changes and API key denial. [UI checks](../../apps/web/src/features/dashboard/Goals.test.tsx) cover French XOF formatting, missing baselines, unset and zero targets, and progress above 100%.

## DASH11 · Mobile controls and accessibility

At 760 pixels and below, [Home](../../apps/web/src/features/dashboard/DashboardControls.tsx) replaces the period buttons with a native selector. **Create** opens the available invoice, lead, project and task actions. **Layout options** contains the saved layout selector and **Customize**. Escape closes either group and returns focus to its button. Each creation shortcut requires read and write access. Opening a form does not submit it.

- The built-in narrow arrangement puts **Today**, **Key figures** and **Tasks & deadlines** first, subject to permissions and visibility. Personal arrangements and published role templates keep their order. The web app checks an optional `publishedTemplate` flag from the API. If the flag is absent, the web app preserves the supplied order. This flag needs no data migration.
- [Responsive styles](../../apps/web/src/features/dashboard/dashboard.css) give touch controls more space, wrap long names, expand long indicator values across the grid and show keyboard focus. The active period and task filter expose their selection. The layout editor supports buttons and keyboard controls alongside drag handles.
- [Control tests](../../apps/web/src/features/dashboard/DashboardControls.test.tsx) check permissions, English and French names, custom dates, saved names and priority ordering. [Browser checks](../../apps/api/qa/dashboard.mjs) cover the mobile menus, focus return, dark mode, narrow layouts and the overdue invoice journey.

## DASH12 · English and French staff dashboards

Change the language, date format, timezone or first day of the week in the staff profile. The dashboard uses the [shared regional settings](../../packages/shared/src/localization.ts) for both the main and per-widget date pickers. The greeting uses the profile clock, falling back to UTC for an invalid zone. Calendar dates remain on the recorded day. Rolling reporting intervals, workspace deadlines and UTC report boundaries retain their original definitions.

- The [French catalog](../../packages/shared/src/dashboard-fr.ts) covers alert plurals, card details, report measures, status messages, errors and accessible names. Unknown labels fall back to English. Saved layouts, custom role names, report and customer names, task titles and document numbers remain literal. Only labels change when switching languages. Drill-down URLs retain the same canonical filters.
- [Dashboard localization checks](../../apps/web/src/features/dashboard/dashboard-localization.test.tsx) verify every widget, record source and report measure, the January–February boundary in Lagos, invalid timezone fallback, singular and plural alerts and unchanged source URLs. The same 123456 NGN minor units display as ₦1,234.56 or 1 234,56 ₦. XOF uses zero decimal places in both languages. [Layout checks](../../apps/web/src/features/dashboard/LayoutEditor.test.tsx) exercise French controls and custom dates with a user-defined report title.
- The layout response adds optional role keys and report grouping metadata so the client can distinguish built-in labels from names. Deploy the API first and revert the web app first for rollback. Localization requires no changes to saved filters, stored amounts, layouts or database schema.

## Dashboard exit

The December 13, 2026 checks used synthetic records. After building the workspace, run `CHROME_CHANNEL=chrome node apps/api/qa/dashboard.mjs` with the QA Playwright dependency installed. Set `AXE_PATH` to a local copy of `axe.min.js` for accessibility scans and optionally set `DASHBOARD_SCREENSHOTS` to an output directory.

- **Owner and analyst**. The owner opened source documents, edited a monthly target, changed layouts and published a template. An analyst with report, invoice and payment access kept their personal layout when the role template changed. Reducing the role to reports alone removed the financial indicators and links. API tests also covered personal and team access, private project membership and revoked permissions.
- **English and French**. At 1366, 390 and 360 CSS pixels, Enter on the Today alert opened two overdue invoices for ₦180,000 and ₦250,000. The ₦320,000 invoice due later appeared only in the ₦750,000 open balance, which matched the aging report. Back restored the selected period, focus and scroll position. A separate check matched the 12,345 XOF alert, total and source record in both languages. Keyboard selection of the cash flow chart opened ₦550,000 in net collections.
- **Accessibility**. The browser checks exercised dark mode, long names, delayed loading, unavailable figures, keyboard reordering, mobile creation menus and Escape. Axe reported no violations in the scanned dashboard and filtered list regions. A separate Chrome run at 200% zoom reduced the viewport from 1366 to 683 CSS pixels. Both languages completed the invoice journey without horizontal page scrolling. Orca speech logs from muted Chrome in a virtual display included the overdue count, amount, due date, link, invoice number and chart values. These checks used desktop Chrome with resized viewports. Physical phones and audio playback were outside the run.
- **Persistence and rollback**. All 17 layout suite tests passed with `DASHBOARD_TEST_DATABASE_URL` pointing to a migrated disposable PostgreSQL 16 database. The [recovery drill](../../apps/api/qa/recovery.mjs) restored legacy and new layouts, role templates and monthly targets, including zero. No new migration is required. Back up preferences and settings before a downgrade, then revert the web client before the API. Avoid resaving new layouts with older clients that cannot represent their settings.

## MOB01 · Installable application

Started on clean `main` at `328e98c` with Node 24.14.0 and pnpm 10.32.1. The planner selected MOB01 after DASH11 and DASH12. The previous production build had a favicon and no install manifest, service worker or device registration. The following checks used synthetic records on December 13, 2026.

### MOB01.1 · Installation and offline access

The [production build](../../apps/web/vite.config.ts) emits a root-scoped worker, a content-addressed reconnect page and the existing CRM Studio mark in three PNG sizes. The [worker](../../apps/web/sw.js) fetches the public page without credentials and verifies its digest before caching it. It never stores navigations, API responses, public document links, PDFs or uploaded files. Private API responses use `no-store`. The [update prompt](../../apps/web/src/components/AppAvailability.tsx) offers immediate reload or postponement. An open workspace is hidden on disconnect. A matching staff session can resume after a brief interruption. Cold launch requires connectivity for any workspace content. Offline draft storage remains outside this task.

### MOB01.2 · Staff task alerts

The [profile controls](../../apps/web/src/features/profile/TaskPush.tsx) require a user action to request browser permission. The [sender](../../apps/api/src/services/task-push.ts) selects new assignments to other staff from the task creation route. It checks the recipient’s workspace, status, role, enrollment, project membership and active sessions. Providers receive an empty signal. A generic alert opens **My Tasks** only after checking current browser permission, subscription, session binding and server access again. Turning alerts off, signing out or revoking the session invalidates the binding. The ordinary inbox and task creation remain available with delivery disabled.

### MOB01.3 · Verification and rollback

- After building, run `CHROME_CHANNEL=chrome CHECK_INSTALL=1 HEADED=1 xvfb-run -a node apps/api/qa/mobile.mjs` with the QA Playwright dependency installed. The [Chrome check](../../apps/api/qa/mobile.mjs) installed, launched and uninstalled the application in an isolated profile. Home → overdue invoices → Back passed in standalone mode and at 390 CSS pixels with 250 ms latency and 600,000 bytes/s download. The 360-pixel profile supported keyboard opt-in and device revocation. The browser permission was real. Subscription, display, click and provider delivery used local stand-ins.
- Chrome postponed a worker update, accepted it on the next visit and removed the superseded cache. The only cache entry was the hashed reconnect page. The generated invoice PDF carried `no-store` and failed offline. Open and reloaded pages hid customer, owner and balance information. Reconnection recovered Home. A failed sign-out kept the session visible for retry. Successful sign-out cleared the other tab’s dashboard. A second staff account started with alerts off. Denied browser permission, a revoked binding, a replacement binding and loss of task read access prevented the affected actions.
- All four [push checks](../../apps/api/src/task-push.test.ts) passed with `PUSH_TEST_DATABASE_URL` pointing to a new, migrated disposable PostgreSQL 16 database. The normal memory run skips the database case. Coverage includes VAPID signature verification, no payload, encrypted storage, duplicate registration, stale updates, private projects, unexpected endpoints, API keys, provider failure and session revocation.
- Fresh installation, upgrade from 0053, repeated migrations and the [recovery drill](../../apps/api/qa/recovery.mjs) passed with 55 migrations. A pre-upgrade session started with alerts off. Portable archives and fresh restoration contained no sessions or push registrations. The nullable columns belong to sessions and remain in PostgreSQL dumps. See [installation, key management and rollback](../OPERATIONS.md#install-crm-studio-and-enable-task-alerts).
- Workspace type checking, tests, lint and production build passed. Physical phones, other browser engines, hosted HTTPS and live provider delivery remain external checks. No provider credentials were used and nothing was deployed.

## MOB02 · Offline task titles

The planner selected MOB02 after UX03 and MOB01 on December 13, 2026. This change builds on the MOB01 work in the same checkout. No further migration is required. See [operations and rollback](../OPERATIONS.md#new-task-title-recovery).

### MOB02.1 · Limits and recovery

The original **New task** workflow required the user to retype the title after a reload. The same online creation form still works without device storage. The optional [title editor](../../apps/web/src/features/pm/TaskTitleRecovery.tsx) saves one non-sensitive title, up to 200 characters, after explicit opt-in and **Save on device**. The other fields stay in memory. Cold offline starts remain locked. Opening **New task** online again offers the saved title for review.

- The [device copy](../../apps/web/src/lib/taskCopy.ts) uses AES-GCM with a fresh nonce and authenticated expiry. A staff session supplies a key scoped to that session, workspace and member. The browser stores ciphertext, nonce and expiry. Web Locks protect competing device writes and deletes. The [device tests](../../apps/web/src/lib/taskCopy.test.ts) cover isolation, title length, expiry, competing edits, discard and sign-out cleanup.
- **Sync draft** uses the [editor draft route](../../apps/api/src/routes/editor-drafts.ts). It verifies the current workspace and member, task read and write access, the new-task target, allowed fields and the expected revision. Conflicts show both titles and require a choice. Sync, discard and task creation remain separate operations. A successful task creation clears only the revisions used by that editor. Reconnection does not replay mutations. Posting, approvals and sending remain online.
- The [Chrome check](../../apps/api/qa/mobile.mjs) created a task with device storage blocked. With storage enabled, a 360-pixel offline editor saved the changed title. Reconnection and reload left task counts unchanged. Selecting the device copy restored the title. A competing server edit remained intact through conflict review until an explicit second sync. Both discard paths, a simulated workspace change during reconnection, sign-out in another tab and a second staff identity were checked.
- The [API tests](../../apps/api/src/editor-drafts.test.ts) exercise memory and PostgreSQL 16 with a disposable database selected through `EDITOR_TEST_DATABASE_URL`. They reject extra fields, credential-like input, stale writes and deletes, missing or mismatched owner headers and existing-task targets.

### MOB02.2 · Application and shared link branding

- The [branding settings](../../apps/web/src/features/billing/BillingSettingsSection.tsx) use the existing manager permission. The Chrome check uploaded both images, saved an application title, entered bold text and verified the tab, favicon and formatted introduction on the knowledge base. Clearing the fields and removing both images restored the defaults. The reader role could not edit branding.
- The [public response](../../apps/api/src/services/site-branding.ts) contains only the configured title, uploaded image paths, sanitized introduction and plain excerpt. Tests checked escaping, stripped markup, rejection of invalid uploads, exclusion of bank details and recovery of both image files under fresh URLs from a portable backup.
- A disposable local Nginx instance served the production web build with a synthetic metadata response. Invoice and knowledge base requests contained the preview in the initial HTML. The internal request contained no document path or query. Staff settings retained the ordinary application shell. External messaging services, live HTTPS, other browser engines and physical devices remain untested.
- Workspace type checking, tests, lint, production build, formatting, diff checks and all six planner tests passed. The final Chrome run included installation and removal in an isolated profile.

## AI01 · Task assistant

AI01 had no prerequisites. Work started on a clean `main` at `3428ab8` on December 13, 2026 with Node 24.14 and pnpm 10.32.1. The initial regression check returned 404 for the missing assistant endpoint. See the [operating instructions](../OPERATIONS.md#task-assistant) for activation, limits, data retention and rollback.

### AI01.1 · Provider and opt-in

The owner enables the built-in [local mock](../../apps/api/src/services/assistant.ts) under **Settings → Workspace**. The mock selects a suggestion from fixed rules for one task. The mock is free. An owner can optionally [connect a model](../OPERATIONS.md#connect-a-model) that may charge for requests. Tests and reviews share 100 attempts per UTC day. The existing memory and PostgreSQL workspace settings updates serialize reservations. The owner sees the daily count and the security audit records the switch. No new migration or worker is required.

### AI01.2 · Source and review

The [staff routes](../../apps/api/src/routes/assistant.ts) accept a single task UUID. Both [PM stores](../../apps/api/src/services/pm-store.ts) scope the lookup by workspace, exclude archived tasks and apply project visibility. The provider receives only two enumerated values and two booleans. Free text, including instructions embedded in a title or description, cannot enter the context. Only a recognized suggestion code can return. The API rechecks access, opt-in and source facts before attaching its own citation. No idempotency response is saved.

The [task drawer](../../apps/web/src/features/pm/TaskAssistant.tsx) provides **Suggest next step**, a source check and a choice to mark reviewed or dismiss. To compare with the manual path, open an unassigned task and inspect its assignee. Request a suggestion, verify the cited task and close the suggestion. The assignee and task history should be unchanged. An authorized person can still use the ordinary task form independently.

### AI01.3 · Verification

- Run `pnpm --filter @crm-studio/api exec vitest run src/assistant.test.ts`. Set `ASSISTANT_TEST_DATABASE_URL` to an empty, migrated, disposable PostgreSQL database to include the integration case. The [API suite](../../apps/api/src/assistant.test.ts) tests private sources, role changes, malformed inputs, hostile output, provider failure, manual edits, replay, stale results, concurrent limits, reset and portable restore.
- After building and installing the existing QA dependencies, run `CHROME_CHANNEL=chrome node apps/api/qa/assistant.mjs`. The [Chrome check](../../apps/api/qa/assistant.mjs) uses a synthetic owner and an isolated in-memory API. It exercises keyboard review, a simulated outage and retry, usage, the French mobile layout and disabling.
- All nine focused checks passed with PostgreSQL 16 enabled. Of three concurrent requests for the final slot, only one reached the mock. Revoking access or disabling the assistant during review withheld the result. Fresh and in-place portable restores cleared consent and usage in memory.
- Headless Chrome passed the desktop keyboard flow in English and the 360-pixel dark layout in French. Both review and dismissal left the task unchanged. The owner saw the expected count and disabling removed the control on reopening. Workspace type checking, tests, lint, build, formatting and all six planner checks passed.
- No hosted service, physical device or production installation was used. AI02–AI06 remain outside the selected batch.

## AI02 · Customer and meeting history

The planner selected AI02 on December 13, 2026 with AI01 complete. Work started on `main` at `3428ab8` with the AI01 changes in the working tree. The first draft request returned 404 before implementation. The [operations guide](../OPERATIONS.md#customer-summaries) covers opt-in, access, recovery and rollback.

### AI02.1 · Customer history and meeting approval

[Customer 360 → Timeline](../../apps/web/src/features/crm/CustomerAssistant.tsx) offers a summary only after separate owner opt-in. A completed meeting has an outcome but no persistent approval field. The reviewer explicitly selects eligible meetings for each draft. The [local implementation](../../apps/api/src/services/customer-assistant.ts) shares CRM02 activity filtering, limits the digest to direct customer activities and quotes only selected meeting outcomes. Open work is ordered by due date. Missing data is labelled. The summary ignores timeline pagination and filters. Separate CRM02 invoice and ticket links require the corresponding source permissions.

### AI02.2 · Review and save

The [API](../../apps/api/src/routes/customer-assistant.ts) issues a one-use confirmation for each preview. Under the existing workspace settings lock, the daily allowance and a hash of the token, reviewer, settings revision, selection and source-backed draft are recorded together. Confirmation recalculates the digest and removes its hash before creating a record. Discarding a draft or leaving the page saves nothing. No text or source identifiers are persisted in assistant settings. Unused hashes become invalid at the next UTC day and are dropped on the next update. Revoking the feature clears them immediately.

The ordinary customer activity form still works with the assistant off. Saving a reviewed note creates a completed customer activity through the sales store. Project task creation shares the existing task creation and webhook path. Both PM stores check project membership, customer association and project status. A note uses the edited text. A task uses only the reviewed title. No database migration is needed.

### AI02.3 · Verification

- Run `pnpm --filter @crm-studio/api exec vitest run src/customer-assistant.test.ts` with `CUSTOMER_ASSISTANT_TEST_DATABASE_URL` pointing to an empty migrated PostgreSQL database for the additional persistence case. The [tests](../../apps/api/src/customer-assistant.test.ts) cover missing history, meeting approval, cross-customer source selection, credentials, role changes, private projects, replay and concurrent requests.
- After building, run `CHROME_CHANNEL=chrome node apps/api/qa/assistant.mjs` with the QA dependencies installed. The [browser check](../../apps/api/qa/assistant.mjs) uses synthetic records and a local API.
- All five focused checks passed with PostgreSQL 16 enabled. A customer reader saw no restricted invoice or lead sources. Two concurrent confirmations produced one completed note. An unrelated project and a private project without membership were rejected. The saved task contained only the approved title. Disabling summaries, changing source facts or losing access prevented confirmation.
- Headless Chrome passed the English keyboard flow and the 360-pixel French dark layout. The check selected one meeting, omitted another, verified the exact activity link and opened the saved note at the correct record. Editing after review required a fresh check. The French task flow selected the linked project, created one task and opened the correct drawer. Disabling the task assistant also disabled summaries.
- Workspace type checking, tests, lint and production build passed. No external model, production workspace or physical phone was used. AI03–AI06 remain unselected.

### Optional Chat Completions provider

The [owner form](../../apps/web/src/features/pm/AssistantProviderSettings.tsx) tests a synthetic task before saving a connection. The [connector](../../apps/api/src/services/assistant-provider.ts) limits task recommendations to choices consistent with the supplied facts. For AI02 it uses counts to recommend a follow-up. The dated digest, meeting excerpts, citations and confirmations remain local.

The assistant tests inject a simulated transport. Check owner access, rejected URLs, encrypted storage, redacted status and errors, portable restore, failed replacement, disabling during a test, source privacy and confirmation after disconnect. The Chrome check uses synthetic credentials and verifies the connection survives a reload with an empty key field, works in both assistants and can be removed from the French mobile layout.

All 17 assistant checks passed with disposable PostgreSQL 16 databases. Chrome verified the owner connection, both review paths and disconnect. A rejected replacement key cleared the French mobile form’s password field and left the active model unchanged. Workspace type checking, tests, lint, formatting, production build and all six planner tests passed. No live provider credentials or external model calls were used.

## AI03 · Shared inbox drafting

The planner selected AI03 with AI01 complete. Work began on clean `main` at `4007943` on December 13, 2026. The first regression test returned 404 for the missing communication assistant. The [operations guide](../OPERATIONS.md#shared-inbox-drafts) covers opt-in, permissions, usage, recovery and rollback.

### AI03.1 · Approved context

The owner can enable reply suggestions, proposal drafts and knowledge base answers independently. Each setting uses the existing workspace settings lock and records a security audit event. The [staff API](../../apps/api/src/routes/communication-assistant.ts) uses the inbox’s recipient, permission and consent checks. Only an explicitly selected incoming message can supply context. The [draft service](../../apps/api/src/services/communication-assistant.ts) uses a topic-based clarification, a selected template’s scope or a passage from a selected public article. It excludes articles in private categories, unpublished articles and private notes. A connected model can choose the approach using categorical data only. Neither model output nor source text can invoke an action.

### AI03.2 · Editor and review

The [draft panel](../../apps/web/src/features/helpdesk/InboxDraftAssistant.tsx) displays sources, flags uncertain claims and asks the reviewer to check the recipient. Editing clears approval. A fingerprint binds the selected sources, recipient, session user and settings revision. The server rechecks them before insertion. The reviewer can append the text to the existing email and preview it, or discard it. The inbox remains responsible for delivery, scheduling and ordinary draft recovery. The assistant does not store communication drafts.

### AI03.3 · Verification

- Run `pnpm --filter @crm-studio/api exec vitest run src/communication-assistant.test.ts` with `COMMUNICATION_ASSISTANT_TEST_DATABASE_URL` set to an empty migrated disposable PostgreSQL database for the persistence check. All five [tests](../../apps/api/src/communication-assistant.test.ts) passed with PostgreSQL 16 enabled. They verify opt-outs, separate permissions, public sources, changed visibility, stale selections, provider failures and absence of delivery or proposal creation.
- After building, run `CHROME_CHANNEL=chrome node apps/api/qa/assistant.mjs`. The [Chrome test](../../apps/api/qa/assistant.mjs) uses synthetic records, a simulated model and an in-memory email adapter. No external delivery or live provider credentials are required.
- Chrome verified reply discard, the public article link, review reset after editing and insertion into a nonempty email. The test adapter received only the final edited message after a separate send action. The French proposal preview fit the 360-pixel dark layout and discarding it triggered no delivery.
- Workspace type checking, tests, lint, formatting, production build and all six planner checks passed. A focused recheck confirmed that withdrawing consent after generation prevents insertion. No production installation, physical device or live model was tested.

## AI04 · Invoice and receipt extraction

The planner selected AI04 after AI01. Work began on December 13, 2026 on `main` at `4007943` with AI03 in the working tree. The initial regression test returned 404 for the missing extraction endpoint. See the [operations guide](../OPERATIONS.md#invoice-and-receipt-extraction) for dependencies, limits, review and rollback.

### AI04.1 · Document processing

The [local reader](../../apps/api/src/services/document-reader.ts) runs bounded child processes for PDF text extraction, page rendering and OCR. The [field parser](../../apps/api/src/services/document-extraction.ts) returns page references, short source excerpts, confidence labels and warnings for unresolved information. Each new job reserves a workspace review. The [staff API](../../apps/api/src/routes/document-assistant.ts) requires owner opt-in and expense permissions, shares concurrent retries and rechecks access after decoding. The external model connection receives no files or extracted text.

### AI04.2 · Correction and confirmation

The [review panel](../../apps/web/src/features/crm/DocumentReview.tsx) populates the existing expense form. A reviewer can correct the source fields and reconcile net lines, tax and the gross amount before explicitly confirming. The server validates the signed token and [draft schema](../../packages/shared/src/document-assistant.ts), then checks duplicates under the existing purchasing lock. A workspace-specific expense ID derived from the file prevents duplicate creation on a retry. Both stores preserve the reviewed breakdown in existing expense notes. Payment, journal posting, approval and recurring schedules are outside this operation. No database migration is needed.

### AI04.3 · Verification

- Run `pnpm --filter @crm-studio/api exec vitest run src/document-assistant.test.ts`. Use `DOCUMENT_TEST_DATABASE_URL` for an empty migrated disposable database. For native reader checks, set `DOCUMENT_FIXTURES` to a directory containing a two-page `invoice.pdf`, a single-page `receipt.png` and an image-only `scan.pdf` with the synthetic Test Supplies fields from the [test](../../apps/api/src/document-assistant.test.ts). Put totals on page two for the text PDF.
- The PostgreSQL 16 test submitted two confirmations simultaneously. Responses were 201 and 409. A direct database check found one draft for 27,500 minor units including 2,500 tax, an empty vendor payment list, no approval timestamp and zero journals. The local reader recognized both lines and the correct source page on the three synthetic files. Separate tests cover unauthorized sessions, API keys, invalid dates, conflicting totals, currency precision, disabled reviews, rejected files and failed retries.
- Run `CHROME_CHANNEL=chrome node apps/api/qa/document-assistant.mjs` after building with the existing QA dependencies. The [browser test](../../apps/api/qa/document-assistant.mjs) generates its own two-page PDF and uses a local, in-memory workspace.
- Chrome verified owner opt-in, unreadable file handling, extraction across two pages and confirmation reset after a net amount edit. A confirmed save created a draft and a repeated upload triggered a duplicate warning. The ambiguous date review fit a 360-pixel viewport. These checks used synthetic documents and local tools. No hosted model or production deployment was involved.
- Workspace type checking, tests, lint, formatting, production build and all six planner checks passed. The OCR check used temporary English recognition tools on Linux. The updated API container image was not built.

## AI05 · Collections questions

The planner selected AI05 and AI06 on December 13, 2026 at `36a120d` on `main`. AI01 and REP02 had passed. The first [integration test](../../apps/api/src/collections-assistant.test.ts) returned 404 before the API route existed. See the [operations guide](../OPERATIONS.md#collections-assistant) for setup, examples and disabling either tool.

### AI05.1 · Definition and report

The [question parser](../../apps/api/src/services/report-question.ts) translates a small English and French vocabulary into the strict REP02 definition. It rejects unknown terms and competing date ranges, groups and currencies. The [staff route](../../apps/api/src/routes/collections-assistant.ts) calculates the comparable issue window before accessing any invoice. It signs the exact definition for one reviewer, workspace, settings revision and UTC day for up to ten minutes. A confirmed run calls the same `previewCustomReport` service as the manual report. The [review screen](../../apps/web/src/features/reports/CollectionsAssistant.tsx) uses the existing results table and source ledger. No query language, provider prompt, saved definition, export, delivery or sharing operation is accepted.

### AI05.2 · Verification

- Run `pnpm --filter @crm-studio/api exec vitest run src/collections-assistant.test.ts src/services/overdue-review.test.ts`. Set `COLLECTIONS_ASSISTANT_TEST_DATABASE_URL` only for an empty migrated disposable PostgreSQL database. All seven checks passed with PostgreSQL 16 enabled.
- The manual and assisted reports returned the same amounts on a March 2024 invoice, 12,500 NGN minor units billed and 3,500 collected. Tests confirm no report ran before confirmation. Invalid dates, unsupported measures, modified filters, extra fields, a different reviewer, missing read permissions and API keys were rejected. Turning the feature off during execution withheld the result. The original report remained available.

## AI06 · Overdue invoice review

The first use case is overdue collections. The [ranking function](../../apps/api/src/services/overdue-review.ts) uses the existing invoice and payment stores with read access only. It excludes closed, zero-balance and recent invoices. Recent reminders and net successful payments defer review for seven days. The oldest eligible invoices come first. Amounts are shown in their original currencies. Confidence is a rule based on elapsed days. Dismissal only changes the current screen.

### AI06.1 · Baseline and evaluation

The [regression set](../../apps/api/src/services/overdue-review.test.ts) checks a synthetic queue of eight overdue invoices as of March 31, 2026. With five available slots, the expected choices were invoices 63, 38, 27, 14 and 7 days late. The two oldest already had a reminder yesterday or a payment six days ago. The newest was only six days late. The 27-day invoice reached the seven-day reminder boundary. These labels are engineering examples. They have not been evaluated on live customer outcomes.

| Five review slots                     | Useful | Missed | Incorrect | External calls |
| ------------------------------------- | -----: | -----: | --------: | -------------: |
| Oldest first                          |      3 |      2 |         2 |              0 |
| Oldest eligible after activity checks |      5 |      0 |         0 |              0 |

The API enables the shortlist only if it improves useful selections without increasing misses, incorrect flags or external calls. Both approaches run locally. Each requested shortlist uses one workspace review. Tests exercise each failure threshold, workspace time zones, settled and failed payments, positive balances, status exclusions and the five-item limit.

### AI06.2 · Side effects and recovery

The same PostgreSQL test checked the invoice list before and after the review. A direct database query confirmed the remaining 9,000 minor units and zero reminders. The route accepts only an empty object for priorities and receives no lead, merge, contact or payment mutation methods. It cannot assign ownership or initiate collections. No database migration is required.

### AI05 and AI06 exit checks

Run `CHROME_CHANNEL=chrome node apps/api/qa/collections-assistant.mjs` after building. The [Chrome check](../../apps/api/qa/collections-assistant.mjs) uses synthetic data and an in-memory workspace. It verifies both owner controls, an unclear period, invalidation after editing, the confirmed report and a linked ledger with 3,500 minor units. Dismissing and restoring the invoice leaves its balance untouched. Reloading removes the question and list. The French dark layout fits a 360-pixel screen. Disabling the assistant leaves the manual report accessible.

The ordinary workflow requires selecting filters and measures in Custom reports, then reading the ledger. AI05 prepares the filters and uses that same ledger after review. AI06 narrows the initial overdue list while the ordinary invoice list remains the place to check every balance and make decisions. Neither feature uses a remote provider. Workspace type checking, tests, lint, formatting and production build passed. No live records, physical mobile device or production deployment were used.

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

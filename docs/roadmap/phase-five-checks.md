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

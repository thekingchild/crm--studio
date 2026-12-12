# Phase 2 · Sales workflow and local verification

All eight [sales tasks](02-sales.md) passed local verification on 12 December 2026. The [scope file](scope.json) retains the previous batch and deferrals.

The workspace typecheck, tests, lint, build and formatting checks passed. The focused suite passed all eight scenarios. Chrome completed the desktop and mobile journeys, confirmed a duplicate merge and tagged exactly two customers on separate pages. The disposable PostgreSQL 16 drill applied 29 migrations, verified rollback of both customer changes, the activity move and the audit insert, and recovered both archive formats and a database dump. The drill removed its fixtures after 28.1 seconds. No application database was migrated during these checks.

## Try the workflow

1. Open **Leads**, choose a pipeline and open a lead. Set the lead owner and add a call or follow-up. The activity can have a different owner. Dates use the scheduling browser's time zone, shown alongside the input.
2. Check **Follow-ups** for today's work, overdue items, upcoming work and unassigned activities. **Unassigned leads** filters the board separately. Due reminders appear in the bell and inbox while open. The web app polls every 30 seconds. Reassigning, rescheduling, completing or cancelling updates the next result. Delivery is in-app only.
3. Convert the lead. Open **Customer 360 → Activities** for its history and **Timeline** for related records. Converted lead activities retain lead permissions. Timeline date filters use UTC. Events without a recorded actor appear under **Unrecorded**.
4. Create another opportunity on the customer, optionally selecting an existing project or proposal. Use an open stage to qualify or advance, a won or lost stage to close, or an open stage to reopen. Record a reason for a loss.
5. In **Forecast**, select the owner, period and currency. Open deals use expected close, closed deals use actual close in UTC. Click a metric to inspect the rows. The stage probability weights each open amount, rounded to the nearest minor unit. For example, 10,001 minor units at 10% and another 10,001 at 30% produce 20,002 open and 4,000 weighted. Lead values are excluded. A zero target leaves attainment undefined.
6. In **Pipelines**, map every retired stage to a retained stage. A stage in use must keep its outcome. The default pipeline stays active. Open deals, open leads and active forms block archival.
7. In **Routing**, preview the first 50 leads or the workspace's sources if there are no leads. Activation applies to subsequent submissions. A source-specific rule takes priority over the default pool. Only active staff with lead read and write access participate in the rotation. Explicit assignments take precedence. API and public form clients can reuse an `Idempotency-Key` header for a retry of the same submission.
8. Under **Customers**, review likely matches when creating a customer or previewing a CSV. Open **Duplicates** on the customer to keep. Review field choices and counts before confirming. The duplicate remains an inactive alias. Its directly linked activities and independent opportunities move to the survivor in the same transaction. A portal identity, contacts, financial records, signatures, documents and other protected relationships require separate review and block the automatic merge. Existing portal grants stay with the original identity.
9. In either list, open **Saved views** to filter, sort, choose columns and save a personal or team view. Select up to 200 specific records across pages. Check the preview before applying. Changed or unavailable records stay selected for a fresh preview. The last filters and selected pipeline are browser preferences scoped to user and workspace.

## Access and rollout

The API enforces the underlying read and write permissions. Workspace managers can configure routing, share team views, set targets and compare owners. Other users see their own deals and targets. Merge reviewers need customer and lead write access plus read access to the relationship categories they inspect. See [shared permissions and contracts](../../packages/shared/src/sales.ts).

Two additive migrations introduce sales activities, pipeline archive and version fields, and workspace sales records. Existing pipeline IDs stay intact. Apply migrations 0027 and 0028 through the normal application upgrade process before serving the new API. The repository migration command is `pnpm db:migrate`. Keep the pre-upgrade backup and its encryption key. The local drill runs only on disposable databases.

## Reproduce the checks

Run from the repository root with dependencies and the [QA harness prerequisites](phase-one-checks.md) installed.

```sh
pnpm --filter @crm-studio/shared build
pnpm typecheck && pnpm test && pnpm lint && pnpm build
pnpm format:check
pnpm --filter @crm-studio/api exec vitest run src/phase-two.test.ts
CHROME_CHANNEL=chrome node apps/api/qa/browser.mjs
node apps/api/qa/recovery.mjs
node docs/roadmap/plan.mjs
```

| Task  | Evidence in the [sales tests](../../apps/api/src/phase-two.test.ts) and QA harnesses                                                                                                         |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CRM01 | Reschedule, reassignment, stale edit, cancellation, completion and two simultaneous conversions. The [browser journey](../../apps/api/qa/browser.mjs) completes an activity at mobile width. |
| CRM02 | Stable timestamp ties, duplicate deliveries, absent source IDs, actor and date filters, and a member whose response excludes finance counts, actors and previews.                            |
| CRM03 | Existing IDs, explicit retirement mapping, web form routing, concurrent edits, cross-pipeline rejection and archive blocking. Chrome reloads a saved pipeline.                               |
| CRM04 | Separate deals, loss, reopening and win. Repeated conversion returns the same customer and project.                                                                                          |
| CRM05 | Round robin under concurrent submissions, retries, changed previews, manual ownership and inactive candidates.                                                                               |
| CRM06 | Mixed currencies, month and quarter boundaries, weighting, zero target and restricted team views. Chrome opens the underlying deal list.                                                     |
| CRM07 | Match normalization, CSV dry run, stale merge, aliases, repeated confirmation and activity transfer. Protected contacts and invoice balances remain unchanged.                               |
| CRM08 | Personal and shared views, access denial, stale and newly added records, partial retry and cross-page tagging in Chrome.                                                                     |

The [PostgreSQL 16 drill](../../apps/api/qa/recovery.mjs) also exercises concurrent conversion and interrupted writes, upgrades from the legacy schema, and verifies activity history, a pipeline and a sales target after portable and dump recovery. The S3 fixture runs on loopback. Hosted CI, production deployment and a large-workspace load test are outside these local results. Timeline pagination currently combines the permitted customer records in the API before slicing the requested page.

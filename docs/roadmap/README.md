# CRM Studio implementation roadmap

Use this backlog to give a coding agent a bounded assignment. The seven phases group **100 selectable tasks**. Version numbers are suggestions. A phase can ship in parts, and later phases can start as soon as their selected dependencies are met.

**Phase 1** · The [local results and handoff](phase-one-checks.md) cover the first five tasks and owner-managed S3 setup in BAK04 and BAK05. The [off-site backup guide](../OPERATIONS.md#store-portable-archives-off-site) explains testing, activation, rotation and recovery. Hosted provider verification remains separate.

**Phase 2** · See the [sales workflow and verification guide](phase-two-checks.md) for all eight CRM tasks, access requirements, migration notes and local checks.

**Phase 3** · The [bank reconciliation guide](phase-three-checks.md) covers CSV and Wallet or Savings XLSX imports, reviewer decisions, permissions and recovery checks for FIN01 through FIN03. The [FIN04 guide](phase-three-checks.md#fin04--gateway-settlements) includes test reports and pending provider checks. The [FIN05 guide](phase-three-checks.md#fin05--expense-approvals) covers expense policies, delegation, escalation and resubmission. The [FIN06 guide](phase-three-checks.md#fin06--financial-approvals) covers discount, credit and refund review and execution. The [FIN07 guide](phase-three-checks.md#fin07--procurement-and-supplier-history) covers purchase orders, partial deliveries, bill review and supplier balances. The [FIN08 guide](phase-three-checks.md#fin08--nigeria-tax-review) covers Nigerian tax examples, independent approval, live posting, certificates and reversals. The [FIN09 guide](phase-three-checks.md#fin09--period-close-and-reopening) covers closing checks, saved balances, late adjustments and authorized reopening. The [FIN10 guide](phase-three-checks.md#fin10--foreign-exchange) explains settlement rates, gains and losses, rounding, revaluation and reversals. The [FIN11 guide](phase-three-checks.md#fin11--budgets-and-cash-forecast) covers monthly targets, allocation of posted activity and cash assumptions. The [FIN12 guide](phase-three-checks.md#fin12--fixed-assets) covers acquisition evidence, depreciation, disposal, reversal and reconciliation. The [FIN13 guide](phase-three-checks.md#fin13--payment-channel-mapping) covers bank and gateway mappings, receipt journals and settlement transfers.

**Phase 4** · The [shared inbox and workflow guide](phase-four-checks.md) covers MSG01, MSG02, MSG04, AUT01, AUT02 and AUT04. It includes two-way email, scheduling, conversation conversion, workflow simulation, approval policies and recovery.

**Phase 5** · The [reporting guide](phase-five-checks.md) inventories the existing reports and covers REP01 receivables and collection time plus REP02 custom reports, team sharing, exports, REP03 scheduled delivery and REP04 dashboard layouts. The [security audit guide](phase-five-checks.md#sec01--security-audit) covers SEC01 verification and retention. The [portal access guide](phase-five-checks.md#por01--individual-portal-access) covers POR01 grants, invitations, suspension, revocation and recovery. The [billing guide](phase-five-checks.md#por02--billing-self-service) covers POR02 statement links, currency balances and refunds. The [milestone review guide](phase-five-checks.md#por04--milestone-reviews) covers POR04 private files, reviewer access and version history. The [subscription guide](phase-five-checks.md#sub01--invoice-subscriptions) covers SUB01 price versions, contract conversion, draft invoices and recovery. The [change guide](phase-five-checks.md#sub02--subscription-changes) covers SUB02 proration, pauses, cancellations and renewal options. The [renewal guide](phase-five-checks.md#sub03--renewal-recovery) covers SUB03 payment links, overdue holds, optional Paystack consent and reconciliation. The [portal subscription guide](phase-five-checks.md#sub04--portal-subscription-controls) covers SUB04 offers, confirmations and billing emails. The [subscription events and revenue guide](phase-five-checks.md#sub05--subscription-events-and-revenue) covers SUB05 signed delivery, replay and recurring revenue by currency.

**Phase 6** · The [interaction state guide](phase-six-checks.md) covers the UX01 inventory, the Custom Fields and Estimates pilot, accessibility checks and follow-up batches. The [UX02 guide](phase-six-checks.md#ux02--tables-and-keyboard-use) covers table preferences, keyboard controls, saved views and board movement. The [UX03 guide](phase-six-checks.md#ux03--protect-unsaved-work) covers private recovery copies, conflicts and expiry. The [UX04 guide](phase-six-checks.md#ux04--localize-the-interface) records the string inventory, French pilot and screen-to-PDF checks.

### Staff dashboard before MOB01

The [dashboard plan](06-productivity.md#staff-dashboard-enhancements) follows UX04. The [DASH01 checks](phase-six-checks.md#dash01--staff-home-priorities) cover Home priorities, source links and role changes. The [DASH02 checks](phase-six-checks.md#dash02--today) cover personal and team alerts, overdue balances and access to review queues. The [dashboard exit checks](phase-six-checks.md#dashboard-exit) cover DASH03–DASH12, including the overdue invoice journey in English and French. The [MOB01 checks](phase-six-checks.md#mob01--installable-application) cover installation, offline privacy, updates and opt-in staff task alerts. Selecting MOB01 alone also resolves the twelve dashboard tasks. The [MOB02 checks](phase-six-checks.md#mob02--offline-task-titles) cover encrypted device copies, manual sync, conflict handling and the accompanying public link branding controls. The [AI01 checks](phase-six-checks.md#ai01--task-assistant) cover the opt-in task assistant, access boundaries, usage and manual review. The [AI02 checks](phase-six-checks.md#ai02--customer-and-meeting-history) cover customer summaries, selected meeting outcomes and confirmed notes or tasks. The [AI03 checks](phase-six-checks.md#ai03--shared-inbox-drafting) cover reviewed email replies, proposal outlines and answers from public articles. The [AI04 checks](phase-six-checks.md#ai04--invoice-and-receipt-extraction) cover local document extraction, corrections and draft-only expense creation. The [AI05 checks](phase-six-checks.md#ai05--collections-questions) compare reviewed questions with manual collections reports. The [AI06 checks](phase-six-checks.md#ai06--overdue-invoice-review) compare overdue invoice suggestions with an oldest-first queue.

| Batch | Tasks         | Outcome                                                                              |
| ----- | ------------- | ------------------------------------------------------------------------------------ |
| 1     | DASH01–DASH03 | Prioritize key figures, organize today’s work and open the records behind each alert |
| 2     | DASH04–DASH06 | Compare periods, reconcile financial indicators and make charts accessible           |
| 3     | DASH07–DASH10 | Personalize layouts and track sales, customers, projects, workload and goals         |
| 4     | DASH11–DASH12 | Verify mobile and keyboard access and English and French dashboard flows             |

### Phase 7 · Optional insurance brokerage

The [implementation plan](07-insurance-brokerage.md) covers INS01–INS12. See the [regression baseline and synthetic accounting examples](phase-seven-checks.md#ins01--regression-baseline), [workspace setup and access checks](phase-seven-checks.md#ins02--workspace-setup-and-access), [client and office book checks](phase-seven-checks.md#ins03--separate-client-and-office-books), [policy and debit note checks](phase-seven-checks.md#ins04--insurers-and-policy-debit-notes), [receipt and insurer notice checks](phase-seven-checks.md#ins05--premium-receipts-and-insurer-notices), [commission and rule checks](phase-seven-checks.md#ins06--commission-and-reviewed-tax-rules), [insurer and office transfer checks](phase-seven-checks.md#ins07--insurer-and-office-transfers), [correction and return checks](phase-seven-checks.md#ins08--corrections-and-returned-premiums), [client reconciliation checks](phase-seven-checks.md#ins09--client-reconciliation-and-period-close), [private delivery and renewal checks](phase-seven-checks.md#ins10--private-delivery-and-renewals), [dashboard and export checks](phase-seven-checks.md#ins11--dashboard-and-review-exports) and [adoption and recovery results](phase-seven-checks.md#ins12--adoption-and-recovery). Run `node docs/roadmap/plan.mjs docs/roadmap/insurance-scope.json` to preview the [brokerage selection](insurance-scope.json) without changing the current batch.

## Choose an outcome

| Phase | Open the task list                                                        | First useful result                                                       | Defer until needed                                      |
| ----- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------- |
| 1     | [Reliability and administration](01-reliability.md) · 14                  | Explain S3, diagnose failed backups, monitor health and exercise recovery | Job controls and external provider trials               |
| 2     | [CRM and sales](02-sales.md) · 8                                          | Give staff a next action and a chronological customer history             | Multiple pipelines, scoring and forecasts               |
| 3     | [Finance and approvals](03-finance.md) · 13                               | Reconcile one bank account from CSV                                       | Extra formats, procurement, tax, FX, budgets and assets |
| 4     | [Conversations and automation](04-communications.md) · 8                  | Assign conversations or simulate a workflow safely                        | Extra channels, branching, visual editing and approvals |
| 5     | [Reporting, access, portal and subscriptions](05-business.md) · 21        | Choose one track such as customer billing self-service                    | Enterprise identity, domains and automatic collections  |
| 6     | [Usability, dashboard, mobile and assisted work](06-productivity.md) · 24 | Prioritize daily work on staff Home and prepare for mobile use            | Offline storage, push and AI                            |
| 7     | [Optional insurance brokerage](07-insurance-brokerage.md) · 12            | Record a premium and notify the insurer without recognising a sale        | Co-insurance, gateway collection and direct filing      |

## Select the work

The [scope file](scope.json) records the selected batch and verification history. The [planner](plan.mjs) only reads files and prints a work order. It never starts implementation, changes CRM settings or deploys anything. Run from the repository root with Node.

```sh
node docs/roadmap/plan.mjs --list
node docs/roadmap/plan.mjs
```

Use the following rules for each batch.

1. Put exact task IDs in `include`, in priority order. The planner adds required ancestors and deduplicates them. Unselected work stays out of scope unless required by a selected task. Review the resolved work order before giving it to an agent.
2. Add a reason and review trigger under `defer` to postpone a task even when another task needs it. Only dependent goals become **HELD**. The planner skips prerequisites that serve only a held goal. Select one separately if it remains useful.
3. Use `blocked` for an active task that cannot proceed. Record the missing input, work already completed and exact resume step. Continue independent work. **WAITING** means a prerequisite can still be completed in this batch.
4. Use `done` only after verification. Provide a short reference to the evidence, such as a test name and a reviewed change or local handoff file. Keep prerequisite evidence when switching batches. A task can have only one of these three recorded states.
5. To resume, remove its defer or block entry and include the task or its dependent goal. Rerun the planner. To pause a partly implemented feature, preserve the branch or working changes, record the remaining subtasks and keep incomplete paths disabled. Never remove user work to defer a task.

Only **READY** tasks can start. Use the first one for a single-task assignment. The tool checks IDs, dependencies and state consistency. It cannot verify evidence or authorize external operations. Use a separate JSON file for a different batch and pass its path as the first argument.

### Suggested selections

Replace the `include` array with one row below. Remove any corresponding deferrals when ready. Combine rows if useful.

| Goal                         | Include                                   | Result                                                                     |
| ---------------------------- | ----------------------------------------- | -------------------------------------------------------------------------- |
| Quick S3 explanation         | `["BAK01"]`                               | No new credential storage                                                  |
| Recommended first batch      | `["BAK01","BAK02","OPS01","QA01","QA02"]` | Backup diagnostics, retries, health view and regression checks             |
| In-app S3 setup              | `["BAK05"]`                               | Adds BAK01 and BAK04 automatically. Schedule BAK06 for hosted verification |
| Sales team                   | `["CRM01","CRM02","CRM04","CRM08"]`       | Includes pipeline management through CRM03                                 |
| Finance team                 | `["FIN02","FIN04","FIN05"]`               | Includes CSV import, matching, gateway settlements and approvals           |
| Service desk                 | `["MSG02","MSG04","AUT01"]`               | Email inbox, agent actions and workflow simulation                         |
| Reporting                    | `["REP03","REP04"]`                       | Custom reports, delivery and dashboards                                    |
| Portal without subscriptions | `["POR01","POR02","POR04"]`               | Contact access, statements and approvals                                   |
| Invoice-based subscriptions  | `["SUB01","SUB02","SUB05"]`               | No automatic charging                                                      |
| Usability only               | `["UX01","UX02","UX03"]`                  | Clear controls, flexible tables and recoverable drafts                     |
| Dashboard first batch        | `["DASH03"]`                              | Includes DASH01 and DASH02                                                 |
| Complete staff dashboard     | `["DASH11","DASH12"]`                     | Includes all four batches and stops before MOB01                           |
| Brokerage receipt demo       | `["INS05"]`                               | Setup, policy, debit note, client receipt and insurer notice               |
| Full brokerage pilot         | `["INS12"]`                               | Includes settlement, reconciliation, reporting, portal and recovery        |

### Worked deferral

Save this example as a separate scope file to try it. It requests sales forecasts and follow-ups while postponing the opportunity model.

```json
{
  "include": ["CRM06", "CRM01"],
  "defer": { "CRM04": "Revisit when the sales team needs repeat deals." },
  "blocked": {},
  "done": {}
}
```

CRM06 is held. CRM01 is ready. CRM03 stays out because its only purpose in this selection was to support CRM04. Removing the deferral brings CRM03, CRM04 and CRM06 back in order.

## Prompts for a coding agent

**Plan only**

> Read AGENTS.md, AGENT.md and docs/roadmap/README.md. Run node docs/roadmap/plan.mjs and inspect the current implementation of the selected tasks. Report the first ready task, existing behavior, expected file changes, risks, tests and any prerequisites added by the planner. Do not change files.

**Implement one task**

> Follow docs/roadmap/README.md and the repository instructions. Implement only the first READY task in docs/roadmap/scope.json after resolving dependencies with node docs/roadmap/plan.mjs. Work through that task's bullets in order. Keep existing behavior for unselected features. Run the task checks and repository checks, record evidence and update its status. Report changes, remaining limitations and the next ready ID. Stop after this task.

**Complete the selected batch**

> Follow docs/roadmap/README.md. Process READY tasks in planner order, one at a time. Rerun the planner after each status change. If a task is blocked, record the exact blocker and continue unrelated tasks. Do not implement deferred work or expand scope. Finish with the evidence, selected phase exit checks, outstanding blockers, rollback notes and the next decision. Do not publish, deploy or use live services.

**Defer and resume**

> Defer BAK04 until workspace-managed credentials are needed. Preserve any in-progress work and progress notes. Show the revised work order and continue the remaining selected tasks. When I later request in-app S3 setup, remove that deferral, select BAK05 and resume from the recorded evidence.

## Phase 0 · Preflight for every assignment

- Read [AGENTS.md](../../AGENTS.md), [AGENT.md](../../AGENT.md), the selected card and the relevant [operations instructions](../OPERATIONS.md). Record the actual checkout, local changes, runtime version if relevant and selected provider or workflow. Preserve unrelated edits.
- Inspect routes, UI, stores, schemas, tests and migration history. Verify existing behavior before adding anything. If it already meets the check, document the evidence and close the task without duplicating it.
- Identify a reproducible example, permitted and denied roles, data affected, rollback path and any external dependency. Use disposable services, synthetic records and fake transports by default. Record external acceptance separately from fixture results.
- Treat each card's bullets as numbered subtasks, for example FIN02.1, FIN02.2 and FIN02.3. For multi-provider or multi-screen work, name the selected variants and record exclusions. Keep partial work in the handoff. A parent task stays open until its selected checks pass.

## Implementation and release checks

Apply these steps to each selected change. Deferring a feature never waives the checks required for work that ships.

1. **Specify behavior.** Add a failing regression test or a before-state reproduction. Define empty, unavailable, loading, success, invalid, denied and retry states as applicable.
2. **Implement the data path.** Reuse shared Zod contracts, ESM imports ending in .js and existing services. Implement store changes in both Drizzle and Memory. Use integer minor units and [money helpers](../../packages/shared/src/money.ts). Generate schema migrations with `pnpm db:generate` and include new workspace data in [backup and restore](../../apps/api/src/services/backup-service.ts). Test existing archives, fresh install and upgrade. Preserve old reads during rollout.
3. **Enforce access and retries.** Scope by workspace, customer and contact as appropriate. Enforce permissions at the server across UI, API, workers and MCP. Preserve sanitization, outbound URL controls and secret protection. Test duplicate requests, worker restart and concurrency for side effects.
4. **Finish the user path.** Use existing theme tokens and responsive components. Check keyboard, mobile, light and dark modes. Explain unavailable actions. Update relevant API, settings and operating instructions. A deferred integration must leave its existing fallback usable.
5. **Verify.** Run focused tests, then the checks below. Rebuild affected workspace libraries before downstream tests. Include PostgreSQL integration evidence for persistence changes. Distinguish failed, skipped, blocked and passed checks. Test the planner when editing this backlog.
6. **Prepare rollback.** State how to disable the change, drain or cancel new jobs, preserve access to prior archives and restore compatible data. Rehearse on disposable data for migration or recovery changes. Keep production restore, real money movement, external sends and publication outside a planning assignment.
7. **Close the batch.** Compare the selected phase exit criteria with evidence from the same candidate. Report deferred IDs, unverified providers and residual risks. Perform a focused access and data review for sensitive changes. Follow project release procedures only when release is requested.

```sh
# After changing packages, rebuild affected libraries first
pnpm build
pnpm typecheck && pnpm test && pnpm lint && pnpm build
pnpm format:check

# Roadmap checks
node docs/roadmap/plan.test.mjs
node docs/roadmap/plan.mjs
```

## Handoff for the next agent

Keep this information in the task report or a linked work log. Store a concise evidence reference or blocker in the active scope file. Never include secrets, customer records or live access links.

```text
Task ID and selected variants
Checkout and changed files
Completed subtasks and remaining steps
Behavior before and after
Tests and results, including skips
Migration, backup compatibility and rollback
Deferred or blocked IDs, reasons and review triggers
Next READY task
```

To extend the plan, use a numbered phase file, a unique level-three heading with an uppercase prefix and two digits, a Needs line listing space-separated prerequisite IDs or none, and a final bullet beginning with Verify. Rerun the planner tests after changes.

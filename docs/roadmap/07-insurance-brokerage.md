# Phase 7 · Optional insurance brokerage

**Implementation plan · 15 December 2026 · Proposed**

**First assignment** · INS01. **Release check** · INS12. [Accounting examples and acceptance tests](phase-seven-checks.md) · [Separate planner selection](insurance-scope.json)

## What the firm will see

An owner opens **Settings → Business Modules → Insurance Brokerage** once, confirms the firm's details, identifies its two bank accounts, reviews defaults and assigns staff. No insurance setup appears during ordinary CRM onboarding. A firm that leaves the module off keeps its existing navigation, documents, permissions, accounting and reports.

For a broker, **New policy** starts from an existing customer. Choosing the insurer and class fills in agreed terms. Staff enter the risk, dates and premium once. The same screen shows the next action, documents, money held, amount due to the insurer, commission available for transfer and renewal date. Staff confirm real events. The system calculates balances, prepares documents and posts the journals.

**Release example.** A ₦1,000,000 receipt creates ₦1,000,000 of client money and zero office income. Under the example agreement, confirmed placement earns ₦50,000 before tax adjustments. Remitting ₦950,000 and transferring ₦50,000 clears the client balance. A separate ₦200,000 service invoice still follows the existing billing workflow. Together they produce ₦250,000 of income in the tax-neutral test.

## Delivery order

| Batch                        | Tasks       | What staff can demonstrate                                                                                         |
| ---------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------ |
| 1. Setup and safeguards      | INS01–INS03 | Compare an unchanged general workspace with a configured brokerage and two separate books.                         |
| 2. Policy and collection     | INS04–INS05 | Issue a debit note, record a bank receipt and prepare the insurer's credit note from one policy.                   |
| 3. Commission and settlement | INS06–INS08 | Confirm entitlement, approve transfers, settle with the insurer and correct a mistake without erasing history.     |
| 4. Daily operations          | INS09–INS11 | Reconcile both banks, deliver client documents, follow renewals and explain every report total.                    |
| 5. Release rehearsal         | INS12       | Upgrade and restore a mixed workspace, then switch off new brokerage business with existing obligations protected. |

INS04 can begin alongside INS03. INS10 can begin after INS05 while finance work continues. Keep incomplete work unavailable for live posting. A successful demonstration in a disposable workspace is a development milestone.

**Proposed first release.** Support NGN books, one insurer per placement, verified bank transfers, split receipts and remittances, and insurer agreements that allow retention of earned commission. Include both orders of payment, insurer first or office first. Keep an allocation record for every movement. Handle funds received outside this scope as exceptions for review. Never offer an ordinary invoice or Office Bank as a fallback.

**Later extensions.** Multiple insurers sharing a risk, separately paid brokerage, foreign currency, full claims administration, direct bank initiation, gateway collections and electronic regulatory filing each need separate acceptance examples. Record and reconcile any other client funds already held, including claims or recoveries, before cutover. Limit the pilot to firms whose existing obligations can be represented and reconciled. Independent companies still use separate installations.

## Select the work

```sh
node docs/roadmap/plan.mjs docs/roadmap/insurance-scope.json
```

The selection requests INS12 and resolves the complete dependency chain. It retains relevant prerequisite evidence from [the existing scope](scope.json) at checkout `1f5ad92`. Keep the two selections independent. Record brokerage progress in the brokerage selection only. For a smaller batch, select INS05 for the receipt demonstration or INS08 through settlement and corrections.

## Task cards

### INS01 Establish the financial examples and regression baseline

Needs none

- Turn the [worked examples](phase-seven-checks.md#money-and-posting-examples) into deterministic fixtures for both stores. Use the same customer for a service invoice and an insurance placement. Record expected balances after each action, including the period before commission is earned.
- Capture today's ordinary issue, receipt, credit, refund, dashboard, cash forecast, tax report, portal, PDF and backup results. Fix time, workspace currency and test identities. Include a non-NGN workspace that never opts in.
- Document which dated decisions the broker, accountant and compliance lead must supply before live use. Use synthetic terms for development and label them in previews.
- Verify the current application reproduces the ordinary baseline. Demonstrate that treating the premium as a sale fails the proposed income and cash checks. Keep the failing example out of production data.

### INS02 Add workspace controls, access checks and guided setup

Needs INS01 SEC02

- Add the module lifecycle and scoped permissions in shared contracts, the authenticated workspace response, API guards, settings, navigation and router. Default to off when configuration is absent. Only the owner sees the activation control initially.
- Guide the owner through licence and firm details, account selection, tax and commission defaults, reviewers and document prefixes. Show a sample transaction and missing setup items. Save drafts without changing the chart, issuing documents or scheduling work. Connect account creation in INS03.
- Enforce the [access matrix](phase-seven-checks.md#access-and-module-states) in services. Recheck grants after a role change, on download and at job execution. Add access and configuration history. Introduce migrations, backup coverage and both stores with each new record type.
- Verify fresh setup, upgrade, setup cancellation, repeated saves, stale sessions, denied direct requests and another workspace's IDs. Existing staff, keys and portal contacts receive no new grants automatically.

### INS03 Separate client money from the office books

Needs INS02 FIN09 FIN13

- Implement the [two-book design](phase-seven-checks.md#storage-and-transaction-boundaries). Provision a restricted Client Bank register, per-insurer liabilities and commission awaiting transfer. Reuse an eligible Office Bank. Create or map distinct commission income, commission receivable and tax controls. Preview mappings and detect conflicts before committing once.
- Validate distinct bank identities and currency. Exclude the client register from payment channels, manual journals, spending, settlement, fixed assets, budgets, forecasts and office bank pickers. Require separate account verification before accepting live receipts.
- Implement one atomic command for the policy event, balanced client entries, any office journal, allocations, audit trail and pending delivery records. Share the accounting period lock and reject duplicate or conflicting commands.
- Verify both books balance independently. Inject a failure between writes and race duplicate posts and period close. A failed action leaves neither a partial journal nor an orphan document. Ordinary mappings remain unchanged.

### INS04 Register insurers and issue policy debit notes

Needs INS02

- Add insurers, authorised recipients and versioned agreements by class and effective date. Keep bank details private. Link a placement to its customer, insurer, risk information, original terms, premium, inception, due and expiry dates. Use a temporary reference until the insurer supplies its policy number.
- Build the policy screen and insurance navigation. Show separate collection, placement, cover, notification, settlement and renewal states. Pre-fill commission, show any rate restriction and require a reason and authority for changes.
- Generate a branded, separately numbered debit note with the Client Bank details from completed setup. Preserve issued versions and link replacements. Preview only while setup is incomplete. Record delivery of risk information and the insurer-issued policy or cover note independently.
- Verify repeat issue, concurrent numbering and insurer term changes. An unpaid debit note appears only in the premium register. Existing invoices, receivables, credit balances and income remain unchanged.

### INS05 Record receipts and notify the insurer

Needs INS03 INS04

- Record verified Client Bank value, actual receipt timestamp, bank reference, proof and allocation. Support partial receipts and unmatched funds. Keep unverified proof pending. Route overpayments to a restricted review balance.
- Generate a client receipt for the amount received. Separately prepare the [insurer credit note and written notice](phase-seven-checks.md#document-examples) with a deadline, owner and escalation. Track preparation, dispatch, evidence and delivery failures independently of cash settlement. Provide a reviewed PDF and manual delivery log even when messaging is unavailable.
- Store the [deadline inputs](phase-seven-checks.md#rules-to-confirm-before-live-use). Keep the remittance clock visible while placement, policy paperwork or notice delivery is pending. Capture the insurer's document and evidence of client delivery without automatically asserting cover.
- Verify a full receipt, split receipts, late verification, a repeated reference under a new request ID, a failed PDF retry and a missed notification. A notice neither pays the insurer nor awards commission.

### INS06 Recognise earned commission and apply reviewed tax rules

Needs INS05

- Display expected, earned, reserved for transfer and transferred amounts separately. Require evidence of placement, risk disclosure and entitlement under the saved agreement. Calculate any deduction from collected, eligible funds. Keep disputed amounts on hold.
- Reuse integer tax helpers with an independently approved brokerage rule version. Handle inclusive and exclusive VAT, separately billed VAT, applicable withholding and certificate tracking, and a period levy schedule. Preserve applied rules through reversals. Provide an accountant preview before posting.
- Post linked entries in both books exactly once. Distinguish gross consideration, commission income, VAT, tax recoverable and available cash. Prevent cumulative earnings or deductions above approved limits. Give expiring or missing rules an exception queue without hiding money received.
- Verify the full, inclusive, exclusive and partial examples, a denied commission, rule changes and one-kobo rounding. Changing brokerage defaults leaves ordinary invoice taxes untouched.

### INS07 Approve and record insurer and office transfers

Needs INS06 FIN06

- Offer two distinct actions, **Remit to insurer** and **Transfer earned commission**. Pre-fill eligible balances. Show the beneficiary, source bank, policy allocations, tax effects and amount remaining. Support partial remittances and one insurer payment covering multiple policies. If commission is disputed or unearned, allow remittance of the full liability. Never delay an insurer payment to await commission.
- Reuse approval patterns with distinct brokerage actions. Bind approval to the exact version, amount, allocations, accounts and beneficiary. Reserve pending amounts, release rejected or expired reservations and revalidate under lock. Separate requester and reviewer for client outflows.
- Require bank evidence for the actual movement. Generate remittance advice with actual date and reference after confirmation. Record an uncertain outcome as pending investigation and retain the reservation until resolved. Approval, document generation and retries cannot initiate bank payments.
- Verify either payment order, split and grouped amounts, changed beneficiary, self-approval, competing transfers and duplicate bank evidence. A transfer clears the office receivable without recognising income again.

### INS08 Handle corrections, cancellations and returned premiums

Needs INS07

- Allow draft edits. After issue or posting, use a linked cancellation, replacement or compensating entry with reason, evidence and reviewer. Maintain a return-premium register and show the original and remaining allocations.
- Distinguish a mistaken bookkeeping entry from an actual refund. Before settlement, release only eligible funds. After settlement, track recoveries from the insurer and any office commission clawback before authorising a client refund. Preserve tax, certificate and original-date history.
- Prevent use of another policy's balance. Resolve dependent transfers and reconciliations before reversing a source. Apply the closed-period correction policy and retain a record of prior approvals.
- Verify cancellation before collection, after receipt and after both transfers, including a partial return, insufficient recovered funds, duplicate refund and a locked period.

### INS09 Reconcile client accounts and close the period

Needs INS08

- Reuse statement parsing and matching with a dedicated client register adapter. Compare bank lines to confirmed movements, support grouped matches and preserve independent client and office sign-off. Reconcile both sides of the same commission transfer.
- Produce a client trial balance and statement of financial position, insurer statements and unmatched-item queue. Explain the difference between money held, liabilities, commission awaiting transfer and other restricted balances. Link each exception to its source and owner.
- Add brokerage checks to period close only for workspaces with brokerage history. Freeze separately identified client totals and outstanding obligations. Reject unexplained differences and incomplete linked entries. Carry legitimate unpaid liabilities forward with due dates.
- Verify statement replay creates no posting, a missing line blocks sign-off, an open payable survives close, and authorised reopening retains the previous snapshot. General workspaces retain their existing close checklist.

### INS10 Deliver documents and manage renewals

Needs INS05 POR01

- Add a client portal section with explicit contact rights for the insured's debit notes, receipts and released policy files. Keep insurer credit notes, advice, commission and internal notes outside client responses. Use recipient-specific templates and private downloads.
- Connect the document queue to existing PDF, email and configured WhatsApp services, with preview, explicit send authority, consent checks and manual evidence. Recheck recipients and access at dispatch. Deduplicate retries and surface uncertain delivery.
- Schedule configurable staff reminders, initially 30, 60 and 90 days before expiry. Start a linked renewal draft from the prior policy, refresh terms, clear earlier references and payments, and stop superseded reminders.
- Verify two contacts with different rights, revocation after queueing, policy replacement, duplicate worker runs, failed delivery and a renewed or cancelled policy. A renewal reminder creates no invoice, cover or collection.

### INS11 Build the brokerage dashboard and review exports

Needs INS09

- Show premium demanded, collected and outstanding, insurer balances and remittances, earned commission and reserved or available transfers. Separate period activity from balances at a date. Add overdue notices, missing documents, reconciliation exceptions and upcoming renewals.
- Provide drill-down by insurer, policy, customer, class and date. Export insurer statements, premium and return registers, commission and tax schedules, client account movements, aged outstanding remittances and renewal lists. Map regulatory extracts to reviewed forms with version and period. Label unapproved forms as drafts.
- Trace general service reports to existing invoices and payments. Trace office income to posted journals. Show an explicit breakdown where the firm wants combined income. Guard customer timelines, reports, scheduled sends, search and assistant answers against disclosure and double counting.
- Verify the mixed example, as-of dates, cancellations, late postings and least-privilege exports. Tie every figure to its permitted rows, both trial balances and the relevant statement.

### INS12 Rehearse adoption, recovery and release

Needs INS10 INS11

- Run the [release checklist](phase-seven-checks.md#release-and-recovery) on a clean install, an upgraded general firm and a mixed firm. Rehearse cutover of open policies and balances, fresh-server and in-place restore, interrupted jobs and stopping new business.
- Deliver a short setup guide, role guide, worked first policy, daily exception checklist, month-end procedures, API changes, backup instructions and rollback runbook. Have a broker and finance reviewer walk the full case without entering manual journals.
- Record test results and unresolved provider or professional reviews separately. Require dated sign-off on applicable posting and timing rules before activating real transactions. Keep existing billing tax and payment channel preferences intact.
- Verify zero unexplained differences, no duplicate sends or cash movements after recovery, and no ordinary-workflow regressions. Record a release decision with remaining exclusions and a tested rollback path.

**Exit** · A broker can trace one client receipt through the insurer notice, commission, remittance, office transfer, both bank statements and renewal. A general user can repeat the pre-upgrade workflow unchanged. No release or live financial action is authorised by this plan.

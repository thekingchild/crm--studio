# Insurance brokerage adoption and recovery

**Decision on 15 December 2026 — hold live use.** Use synthetic data in an isolated installation. No live activation, bank instruction, client message, filing or deployment is authorised. The public activation route remains closed even if setup looks complete. See [INS12 results](roadmap/phase-seven-checks.md#ins12--adoption-and-recovery) and the [release checklist](roadmap/phase-seven-checks.md#release-and-recovery).

## Prepare an installation

1. Identify the exact API, web, worker and migration revisions. Pause the worker and outbound transports. Back up the database, matching file objects and secrets before upgrades. Practise recovery on a separate host first. Apply migrations through `0063_first_gwen_stacy` together. There is no INS12 migration.
2. In a general firm, leave brokerage off. Save a comparison copy of invoice and receipt numbers, balances, tax rates, channel routes, recurring schedules, sales and ageing exports. Repeat these checks after migration. Preserve every non-default route.
3. In **Settings → Business Modules → Insurance Brokerage**, the owner starts setup, enters firm details, chooses the existing NGN Office Bank and enters a distinct Client Bank. Preview the four account mappings before provisioning. Verify each mandate separately, then check the private Client Bank payment instructions against the original. Follow the [setup procedure](OPERATIONS.md#insurance-brokerage-setup).
4. Grant each person only their assigned responsibilities. Enter the insurer, beneficiary, authorised recipient and versioned class terms. Review the unnumbered sample. A clean rehearsal starts with both client money and client liabilities at zero. Stop if records, bank routes or opening balances disagree.

| Responsibility       | Access and boundary                                                                                                                                                                                              |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owner                | Start setup, verify mandates, assign grants and stop new business. Owner status alone grants no payment authority.                                                                                               |
| Broker               | Customer read, brokerage read, placement, documents, notices and renewal for assigned customers. Release only the reviewed version to the intended contact.                                                      |
| Finance              | Verify bank value, recognise commission and request or record settlements with appropriate accounting permissions. Check entitlement, disputes, recoveries and linked bank evidence.                             |
| Independent reviewer | Review rules and payment requests with accounting read and corresponding grants. A requester cannot approve their own outflow. Reconciliation also requires accounting reconciliation and the complete register. |
| Auditor              | Read and export only within scope. Financial downloads also require accounting read. A staff role change requires fresh brokerage grants.                                                                        |
| General user         | Ordinary sales, receipts and portal permissions stay separate. No brokerage entitlement via an API key, search or scheduled report.                                                                              |

## Check open policies before adoption

Prepare a copy of the [synthetic opening schedule](../apps/api/qa/insurance-opening.json) with the proposed cutoff. Use integer kobo and synthetic references only. Match each open policy and receipt to the insurer records, source bank line and original receipt date. Search prior invoices and posted journals for the same policy, deposit or commission and list every match under `priorEntries`. A match requires an independent, dated adjustment reference. Keep the original sale and its history.

From the repository root run the following commands.

```sh
pnpm --filter @crm-studio/shared build
pnpm --filter @crm-studio/api exec tsx qa/insurance-cutover.ts qa/insurance-opening.json
```

The [offline preview](../apps/api/qa/insurance-cutover.ts) prints a digest, receipt dates, balances and blockers. Exit codes are 0 for a balanced preview, 1 for unresolved items and 2 for invalid input. It reads one local file and cannot import or post anything. Repeating the same input produces the same digest. Recheck source completeness and reviewer authority independently.

- For each receipt, subtract confirmed remittances, office transfers and cash refunds from the deposit. The remainder must equal insurer payable, due to office, refunds due and unapplied money. Match the total held to the Client Bank closing statement and outstanding retained commission to the office receivable.
- Include other restricted funds. Claims, recoveries and unapplied cash require resolution before adoption. Reconcile the Office Bank separately to its approved opening balance. Never add office cash to client cash.
- Preserve the reviewed schedule, statement IDs and digest. Never post an ordinary invoice or manual income journal to bridge a discrepancy. An external opening import is outside this rehearsal. Keep existing funds on the reconciled source system until a supported cutover has been reviewed.

## Walk the first policy together

Use the [disposable runner](../apps/api/qa/insurance-baseline.sh) for the full workflow below. The [prospect demo](DEMO-AND-APPEARANCE.md) provides a separate, limited example in memory. Neither activates brokerage in the host workspace. Use these checkpoints for the broker and independent finance reviewer. No manual journal is needed.

| Step | Operator action                                                                                                                                                                              | Expected observation                                                                                                                                   |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1    | Issue and collect a separate ₦200,000 design invoice. Place the insured risk for ₦1,000,000 at the example 5% rate. Issue DN-0001 and record risk delivery.                                  | Service revenue is ₦200,000. The policy creates no sales invoice.                                                                                      |
| 2    | Record proof, actual receipt time and bank value date. Finance verifies ₦1,000,000 into Client Bank.                                                                                         | PR-0001 is for the client. ICN-0001 goes to the insurer. Client cash and insurer liability each equal ₦1,000,000 before recognition.                   |
| 3    | Review the insurer recipient, credit note and deadlines. Record dispatch and delivery with evidence. Finance checks the reviewed rule, placement and entitlement.                            | In this tax-neutral example, the earned amount is ₦50,000. Insurer payable falls to ₦950,000. Office income reaches ₦250,000.                          |
| 4    | Request the remittance. A different user approves the exact beneficiary and amount. Confirm the bank debit and inspect RA-0001. Request and independently approve the ₦50,000 transfer.      | The remittance clears the insurer liability. Only confirmation of the office credit and matching client debit clears the retained commission.          |
| 5    | Link a renewal draft, leave a second ₦1,000,000 receipt open, and rehearse suspension during investigation of the approved transfer. Confirm the original movement with fresh bank evidence. | No duplicate debit or renewal invoice. Office cash reaches ₦250,000. The first policy clears. The second receipt remains fully payable to its insurer. |
| 6    | Match and sign the Client Bank and Office Bank statements independently. Open the dashboard and compare both trial balances and the transfer links.                                          | Client cash equals the second liability of ₦1,000,000. Both statements agree. No unexplained difference.                                               |

For individual document and settlement actions see [policy issuance](OPERATIONS.md#policy-and-debit-note-rehearsal), [delivery and renewals](OPERATIONS.md#private-delivery-and-renewal-rehearsal) and [reporting](OPERATIONS.md#brokerage-dashboard-and-review-exports). For timetable, tax and entitlement questions use the [review register](roadmap/phase-seven-checks.md#rules-to-confirm-before-live-use). The example rates are synthetic.

## Daily and month-end checks

**Daily.** Review unmatched deposits, proof awaiting verification, missing risk or cover evidence, notices due, dispatch failures, renewal reminders, held commission, approval expiry, refunds and uncertain bank movements. Check original receipt times and both displayed remittance dates. Give each unresolved item an owner. Compare against bank and provider evidence before any retry.

**Month end.** Choose the cutoff, match both statements, review insurer balances and aged items, verify all journal links and compare sales, posted commission, taxes, transfers and outstanding deposits to their permitted sources. Resolve all blockers and pending postings. Recheck late entries before signing and closing. Keep both statements, trial balances, review exports, the close snapshot and the backup together. Regulatory extracts remain drafts.

## API and manual handover

Use authenticated staff routes under `/api/v1/brokerage`. Use a new request ID per intent and reuse that ID with the identical body after a lost response. Reload after a conflict. Never create a replacement transfer to test whether the first succeeded.

- Read `GET /setup` and send the owner command `POST /setup` with `action=suspend`, current `revision` and a `requestId` to stop new business. `activate` and premature `archive` remain blocked.
- Existing `/policies`, `/collections`, `/commissions`, `/transfers`, `/corrections`, `/delivery`, `/statements` and `/reconciliation` retain separate grants. After suspension reload the latest setup revision. An already approved transfer may be confirmed across that one suspension only when the original intent and current permissions still match. A stale approval request needs review again.
- Use **Dashboard → Download CSV → Notices and payments for review** or `GET /reports/follow-up/export.csv?from=2026-12-01&through=2026-12-15`. Replace both dates and clear drill-down filters for handover. Use a reconciler with full register visibility and export access. Check both pending and overdue notices. Read the notice deadline in UTC, amounts in kobo and the source IDs. The same debit may appear as both an obligation and an investigation. Do not total the rows or use the file to initiate payments. Keep the file private and check pending proof and delivery queues separately.

## Back up, restore and roll back

1. Stop new business, pause workers and provider dispatch, and stop other writers. Record the cutoff, software revisions, pending approvals, unsettled references, statements, issued numbers and delivery history. Export the follow-up file. Preserve later bank and provider evidence separately.
2. Use **Settings → Backup & Restore** with files and secrets included. Safeguard the encryption key separately or use a Migration Passphrase. Validate the checksum and passphrase. A stripped archive cannot reconstruct protected documents. For a database backup take a PostgreSQL custom dump and copy the matching object storage and original key while writes remain paused. See [operations](OPERATIONS.md) and [deployment recovery](../deploy/README.md).
3. Rehearse the portable archive through fresh **Server Restore** on an empty installation with a new key. For in-place restore use the owner on an isolated compatible copy, with a separate rollback snapshot. A raw PostgreSQL restore needs the original key, matching files and an empty target. Never overwrite subsequent real activity with an older snapshot.
4. Keep dispatch paused. Sign in again and compare attachments, grants, deadlines, payment references, both trial balances, signed statement links and office journals. Portable recovery withdraws document access and marks queued or interrupted sends uncertain. Verify actual provider outcomes. A raw dump preserves queue state, so manually check every pending item before restarting. Reauthorise releases individually.
5. If adoption fails, stay in **Stop new business** on a compatible version that understands all recorded postings. Retain authorised reads, reconciliation and existing obligations. Reject or re-review stale requests. Investigate ambiguous debits against both banks. Use the private handover list for manual follow-up. Never delete brokerage tables or reverse valid cash simply to roll back software.
6. Resume only after comparing all activity since backup, clearing blockers, testing retries and receiving a separate release decision. This candidate does not enable live activation.

## Required review record

Record the candidate revision, fixture and schedule digest, effective interval, source version, reviewer identity, review date, decision, exceptions and evidence location in the firm's protected review record. A witnessed walkthrough and dated approvals remain outstanding. Never record real customer details or credentials in this repository.

| Reviewer         | Evidence still required                                                                                                              | Status  |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------- |
| Broker           | Walk steps 1–6, verify insurer agreement, original dates, recipients, document samples and bank mandates.                            | Pending |
| Finance reviewer | Independently walk the same case, inspect both opening statements, posting rules, tax, recoveries, permissions and closing balances. | Pending |
| Compliance lead  | Date and approve applicable notice and remittance timing, holiday conventions, licence, client-money controls and form versions.     | Pending |
| Provider owners  | Confirm live delivery outcomes and separately validate gateway settlement destinations, fees, reversals and evidence.                | Pending |

No real provider was exercised. Gateway premium checkout, automatic bank initiation, foreign-currency brokerage, multi-insurer risks, claims administration and electronic filing remain outside this candidate. Existing FIN04 gateway evidence and FIN08 tax review stay open.

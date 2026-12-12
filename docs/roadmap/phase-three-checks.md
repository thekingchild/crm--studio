# Phase 3 · Bank reconciliation and expense approvals

The first batch covers one operating bank account, CSV statements in the ledger currency and the Wallet and Savings XLSX export in NGN. It started on main at 72b8f94 with Node 24.14.0 and pnpm 10.32.1. Existing finance roadmap edits, audit PDFs and supplementary validation notes are unrelated.

## FIN01 · Import

Open **Accounting → Bank reconciliation → Import file → CSV**. Choose a UTF-8 file with a header and up to 2,000 records, 512 KiB total. The default columns are Date, Reference, Debit, Credit and Currency. Adjust the column names, date format and delimiter for the export. Use exact decimal amounts without grouping. Credits increase bank balance and debits reduce it. Enter the inclusive statement dates and both balances. Preview, download any rejected records, correct the file and preview again. A formatting error that prevents parsing rejects the whole file.

The import keeps normalized movements, source and preview fingerprints, actor and time. It never posts. Repeated amounts retain distinct record IDs. Concurrent retries return one batch. Active statement periods cannot overlap.

The [API tests](../../apps/api/src/bank-statements.test.ts) check validation, duplicate rows, retries and access. The [Chrome journey](../../apps/api/qa/browser.mjs) downloads rejected records, then imports a corrected file at mobile width using the keyboard. The [PostgreSQL 16 drill](../../apps/api/qa/recovery.mjs) verified concurrent import and recovery through portable archives and a dump with 31 migrations.

## FIN02 · Review and sign

Open **Review** on the saved statement. Choose a record and compare the available posted entries. Suggestions rank exact voucher or memo matches, remaining amounts and date proximity in that order. The amounts use the ledger currency. Every allocation requires confirmation. To split a movement or group multiple receipts, enter a smaller positive amount and confirm each pair in turn.

Flag uncertain rows and record a reason. Resolve exceptions with a note. Undo a mistaken match with a reason. To replace an incorrect file, reopen it if signed, undo its matches, void it and preview a corrected statement. Its prior history remains available. A voided fingerprint cannot be reused.

Compare opening and closing balances, unmatched records and unmatched ledger postings. Review the posting queue first. Adjustments require a separately authorized journal in **Accounting → Journals**. Sign-off records the reviewer, time, balances and match counts. It requires zero difference, fully allocated lines on both sides and no unresolved exceptions. A later posting can change the live ledger. Open the review to see the warning and reopen with a reason. Sign-off does not lock the accounting period.

The API suite covers simultaneous reviewers, split and grouped matches, duplicate references, both allocation limits, reasons, exceptions and a late posting. Chrome exercised the theme toggle, mobile review, confirmation, sign-off and reload. The test server allows 600 requests per minute because all synthetic users share one loopback address. The application default is unchanged.

The disposable database drill created an NGN 250 invoice and settled it by bank transfer. The statement matched the posted bank debit of 25,000 minor units. Two concurrent reviewers produced one successful match and one conflict. The trial balance agreed, the signed difference was zero and only the invoice and receipt journals existed. The two portable archive formats and the database dump retained the signed history. A simulated older archive without bank statements restored an empty list.

## FIN03 · Wallet and Savings workbooks

1. In **Accounting → Bank reconciliation → Import file**, choose **Wallet or Savings XLSX** for an NGN ledger. Select the original workbook and the account sheet corresponding to the operating bank. The two sheets have independent balances. A single ledger account cannot accept both for overlapping dates.
2. Select **Value Date** (default) or **Trans. Date**. The importer reads the printed date without timezone conversion. It takes the period and summary from rows 3–5 and the eight Naira column headings from row 7. Data begins on row 8. Text references keep all digits. A double dash in a debit or credit column means no movement in that direction.
3. Optionally save a named **Workspace preset**. The workspace can hold 30 presets. For CSV the preset stores column names, delimiter and date format. For XLSX it stores sheet and date choice. It excludes the uploaded file, account details, dates, amounts and transactions. Reviewers can reuse or delete shared presets.
4. Preview against the printed totals and counts, each running balance and the closing balance. The preview lists workbook row numbers. Download rejected rows or balance issues to investigate. Missing balances, unexplained differences, invalid dates and excess precision block import. Request a corrected statement when an export disagrees with its summary. The importer never fabricates a balancing line.
5. Review the link to any matching or overlapping batch before proceeding. The server rechecks the file, sheet, date choice and overlap at commit. A repeated commit returns the original batch. A saved statement records its source and date choice. Only normalized movements from the selected sheet enter staging.

The XLSX reader accepts the supported export with one or both account sheets, up to 2,000 movements per sheet, 1 MiB compressed, 12 package parts, 4 MiB per expanded part and 8 MiB expanded overall. Other layouts, hidden rows or sheets, numeric transaction references, formulas, macros, external links, encryption and embedded files are unsupported.

The [synthetic workbook](../../apps/api/qa/statement-fixture.mjs) exercises shared strings and inline text. Tests compare the normalized movements against CSV and verify unsupported content and cross-format overlap. Chrome saves and reloads a preset, downloads the balance issues report, imports a corrected workbook and opens the duplicate warning. PostgreSQL recovery checks include sheet provenance, presets, and an older archive without presets.

## FIN04 · Gateway settlements

The implementation started on main at `fc887af` with Node 24.14.0 and pnpm 10.32.1. The existing edit in the finance backlog, audit PDFs and supplementary validation notes are unrelated. Both adapters have been checked against synthetic fixtures and the financial fields in the providers’ published examples. **Provider acceptance is pending for each gateway.** Keep use to test reports until verified.

### Review one payout

1. Open **Accounting → Settlements → Import payout**. Choose the gateway and the UTF-8 JSON files for one payout in one currency. Include up to 25 transaction pages, 1 MiB combined and 1,000 movements. Remove secrets, customer details, bank details and authorization objects first. Keep transaction IDs and references as text.
2. Preview the payout. Check the gross charged to customers, including customer-paid fees. Subtract customer and merchant fees once, subtract refunds and add signed adjustments. Any fee whose allocation cannot be established appears as unallocated and still reduces net. The calculated net must agree exactly with the provider net before saving. Each payout uses its own currency without conversion.
3. **Save for review** retains normalized movements, totals, source identifiers, a fingerprint and the importer. The original JSON is discarded. Opening the payout checks current payments and posted clearing journals. Use **Show only unresolved movements** to investigate missing, ambiguous or repeated references. Follow the payment and voucher links and use **Recheck links** after correcting source records or processing pending postings. Saving or rechecking never creates a payment, refund, transfer or journal.
4. Verify the payout reference before selecting a bank line. Suggestions show unallocated, unflagged lines of the exact signed net and currency within seven calendar days on either side of the payout date. Use **Browse statements** for other dates. A suggestion only opens the existing FIN02 review. Confirm the match against a separately authorized clearing transfer. Never record a second receipt. Bank sign-off and provider review are independent.
5. **Active payouts by currency** shows all saved payouts across all history pages. Each line covers one provider and currency. Unresolved reports are included. Voiding a report removes its amounts from these totals.
6. Replaying the same movements returns the saved report, including after reordering. A changed report with the same provider and payout ID conflicts. Use **Correct a report** and give a reason to void it before importing a correction. The void retains its actor, timestamp, reason and original report. Bank decisions remain in FIN02.

### Report formats and acceptance

**Paystack** · Choose **Settlement list and transaction pages**. Enter the payout ID, upload the [settlement list response](https://paystack.com/docs/api/settlement/) containing that ID and select all the transaction response files for the same payout. Preserve each page's `meta` fields. Page order does not matter. The importer checks page counts, ranges, totals and any supplied settlement, domain and merchant identifiers. Where the transaction response omits the settlement ID, confirm the source of the files yourself. The older [combined JSON example](examples/paystack-synthetic.json) still works. Both formats use integer minor units.

The adapter expects total amount before deductions and effective amount after them. An optional signed `settlement.adjustment` records an evidenced adjustment. Nonempty native deductions and split charges are unsupported. In the published example, gross of 10,000 minor units minus fees of 390 gave 9,610 and zero difference. A redacted test payout with its corresponding transaction responses is still needed to verify the actual deduction fields and the dashboard amount.

**Flutterwave** · Select all the JSON pages for one [v3 Get a settlement response](https://developer.flutterwave.com/api/settlements/get-a-settlement) together. See the [single-page USD example](examples/flutterwave-synthetic.json). Provide major units with the currency's exact precision. The importer checks that each page repeats the same summary, counts that summary once and checks the transaction count. A completed report with a null processing date and a valid due date is labeled **Due**. It stays available for review without automatic bank suggestions.

The adapter treats app and merchant fees as additive deductions and accounts for stamp duty and chargebacks as negative adjustments. It checks the per-transaction net and the overall payout. The five published example charges totaled NGN 50,800, with NGN 950 in fees and NGN 49,850 net. The calculated difference was zero. A completed redacted test payout is still needed to verify fee allocation, stamp duty, refund details and the actual net credited.

Both formats allow a supplemental `refunds` array inside the Paystack settlement or Flutterwave data object. Each entry contains `id`, `transaction_id`, `reference`, `currency` and a positive `amount` in that provider's units. A refund can appear in a later payout. The refund ID distinguishes it from the original receipt. Check the processed refund intent and clearing credit separately. A Flutterwave summary refund without supporting detail stays flagged. Never derive an adjustment from a difference just to balance a report.

### Check a capture offline

The [local verifier](../../apps/api/qa/check-settlement.mjs) reads files directly with the built API parser. It does not connect to a database or send the files to any service. Enter the expected dashboard net in major units, including for Paystack. The output contains aggregate minor-unit amounts, counts and check results. It omits references, filenames and customer details. Keep real captures outside the repository.

```sh
pnpm --filter @crm-studio/api build
node apps/api/qa/check-settlement.mjs --provider paystack --currency NGN --net 250.00 docs/roadmap/examples/paystack-synthetic.json
node apps/api/qa/check-settlement.mjs --provider flutterwave --currency USD --net 15.15 docs/roadmap/examples/flutterwave-synthetic.json
```

For native Paystack responses add `--payout-id` with the payout ID, then pass the list file followed by each transaction page. For Flutterwave pass all detail files together. Exit code 0 means the input balances and agrees with the supplied currency and net. Code 1 means a mismatch. Code 2 means the files or arguments need correction. A successful arithmetic check cannot establish the source of a file, the identity of a customer, or a bank match.

### Local evidence

The [settlement tests](../../apps/api/src/settlements.test.ts) cover retry races, workspace isolation, permissions, safe integer precision, mixed currencies, both fee payers, duplicate references, void history and late refunds. The mobile browser journey checks missing and reordered Paystack pages, duplicate recognition across formats, the Flutterwave due-date warning, bank sign-off and currency totals. The PostgreSQL drill links two invoices to one NGN payout, checks repeated imports and restores both payment links through portable backups and a dump. A legacy archive without the settlement table restores an empty history.

## FIN05 · Expense approvals

Work started on main at 978ff26. Only the expense workflow is selected. Existing roadmap edits, audit reports and supplementary notes were left alone.

### FIN05.1 · Configure and submit

Open **Expenses → Approval inbox → Configure policy** with `workspace:manage`. Add a zero minimum for each currency, then higher minimums as needed. For example, choose a finance role from NGN 0 and a named reviewer followed by finance from NGN 100.00. A total of 9,999 kobo uses the first band. Exactly 10,000 kobo including tax uses the second. No exchange rate is applied. Unconfigured currencies and legacy submissions keep the single independent reviewer path.

Each save creates a workspace version. The expense keeps its selected band, version, submitter and current deadline. Roles resolve against current active members with expense read and approval access. Each reviewer must be independent of the creator, submitter and previous approvers. A reviewer reserved by a later step cannot consume an earlier role slot. If the full sequence cannot be staffed, keep the expense in draft and check memberships.

### FIN05.2 · Review and escalate

Choose **View** in the expense list or **Approval inbox** to inspect amounts, tax, linked records, notes, receipt and decision history. Closing the window leaves the status unchanged. Eligible reviewers can act inside the window or use the shortcuts in the inbox. Enter a reason to reject or delegate. Delegation retains the original deadline. Managers can reassign an unavailable reviewer to an eligible colleague. The signed accounting worker checks overdue reviews every minute. It sends an in-app notice once per assignment to current reviewers and workspace managers who can read expenses. It never approves an expense automatically.

Saving a submitted expense or changing its receipt under a policy returns it to draft. Resubmit to apply the latest policy from step one. Rejections and earlier decisions remain in history. Posted amounts stay locked. An intermediate approval keeps the status submitted and cannot trigger reimbursement, vendor payment, invoicing or a final approval event.

### FIN05.3 · Verification and rollback

The [API regression](../../apps/api/src/expense-approvals.test.ts) covers inclusive thresholds, version conflicts, changed permissions, delegation, concurrent decisions, stale tokens, editing, resubmission and billing gates. The [browser journey](../../apps/api/qa/browser.mjs) saves a policy by keyboard, reviews at phone width and completes approval with a different account. The [PostgreSQL drill](../../apps/api/qa/recovery.mjs) races two decisions and two reminder runs, checks that no intermediate journal posts, restores the pending step through portable and dump recovery and completes it after restore. A legacy archive omits the new table and snapshot column.

To disable new policies, save an empty set of bands. Finish pending reviews or return them to draft before downgrading. Stop writes and the accounting scheduler during rollback. An older API cannot enforce pending steps. Keep a current dump with the version and decision history. No extra queue needs draining.

## FIN06 · Financial approvals

### Set up independent policies

Apply migrations 0033 and 0034. Update the API, worker and web app together. In **Finance approvals**, managers with `workspace:manage` can configure **Discounts**, **Credit issuance** and **Refunds** separately. Each starts off. Grant `finance:approve` to the appropriate reviewers in existing workspaces. Grant transaction permissions separately. Start each covered currency at zero and add inclusive minimums and sequential reviewers as needed. Currencies without a band keep their existing behavior.

The amount is the combined selected line and document discount, the issued credit total including overpayment credit, or the requested refund. For example, a NGN 5.00 line discount and a NGN 2.50 document discount require review against 750 kobo. Credit note refunds and payment refunds share the refund policy. Opening a draft credit requires the credit policy.

### Review and execute

1. Submit the transaction normally. A request awaiting review returns HTTP 409 and `FINANCE_APPROVAL_REQUIRED`. In **Finance approvals → Awaiting my review**, choose **View**. The window shows the submitted amounts, customer, references and review history. Depending on the request, it also shows item quantities and prices, discounts, tax, invoice allocations or the balance before and after a refund. Earlier requests without saved details show their original summary. Close the window without changing the request, or decide inside it.
2. Choose **Approve step** or give a reason and **Reject**. The requester and prior reviewers cannot approve. If no eligible reviewer remains, restore reviewer access or correct the policy and resubmit. Saving a new policy version invalidates outstanding requests for that action.
3. After the last step, the requester can choose **My submissions → Execute approved action → Confirm execution** for supported web actions. For MCP, duplication and conversion, repeat the exact original operation. Changing the amount, currency, customer, source version or other bound terms requires a new review. A changed default date may also require resubmission.
4. Check the source record for the result. **Approval used** means the authorization was claimed. If an operation fails after that point, check the source before requesting another approval. An uncertain gateway result requires reconciliation in Payments. Keep the original refund request ID and never create a replacement while its result is unknown.

A customer who changes reviewed pricing must ask the sender to update it. A customer can accept unchanged pricing. Convert a governed discounted estimate manually after acceptance. Convert discounted documents one at a time and create projects separately. A recurring discount waits for its own review on each due date. The last editor, or the original creator for an unedited schedule, is the requester. A rejected occurrence stays blocked until the schedule or policy changes. Subsequent scans execute an approved occurrence once.

### Verification and rollback

The [API checks](../../apps/api/src/finance-approvals.test.ts) cover concurrent execution, stale versions, overpayments, customer selections, proposal discounts and recurring edits. [MCP](../../apps/api/src/mcp.test.ts) repeats a credit after review. The [payment test](../../apps/api/src/payments.test.ts) simulates a lost Paystack response and counts submissions. [Chrome](../../apps/api/qa/browser.mjs) uses separate requester and reviewer sessions. The [database drill](../../apps/api/qa/recovery.mjs) restores policies and an approved occurrence, then races two worker scans.

Pause scheduled work and transaction writes before rollback. Review outstanding requests and reconcile processor outcomes. Saving empty bands removes the review requirement for that action, including any waiting schedules. Older releases cannot enforce these policies. Preserve a current dump and restrict archive access because requests can contain original transaction details.

## FIN07 · Procurement and supplier history

Apply migration 0035 before updating the API and web app. In **Procurement**, select a supplier to see its orders, bills and statement. Grant `expenses:read` for viewing, `expenses:write` for supplier creation, orders, receipts and bills, `expenses:approve` for decisions and `expenses:reimburse` for vendor payments.

1. Add a supplier, select its joining date and choose a currency from the customer currency list. Billing email and international phone are optional. Older profiles without a joining date show no date. Create an order in the supplier’s currency. Use whole quantities and final unit prices. Each order captures the applicable FIN05 approval steps at submission. Without a matching band the order is approved immediately. Assigned reviewers use **Review order**. Delegation and reminders apply to expenses only.
2. Use **Receive items** on an approved order. Record each delivery with a distinct reference. Outstanding quantities decrease with each receipt. A delivery cannot exceed the remaining quantity. Neither orders nor deliveries post expenses.
3. Use **New bill** to link a supplier invoice to the order. The API checks for an existing non-rejected invoice with the same supplier and reference, ignoring case and extra spaces. It compares cumulative billed quantities, including pending bills, against both ordered and received quantities. Excess quantities and changed unit prices appear in **Bills → View**.
4. Each bill follows expense approval independently of its order. A variance stays on the submitted bill even if later deliveries arrive. Each approving reviewer must explain acceptance. To correct a linked bill, reject it and submit a replacement from the order. The original remains in the history.
5. Final approval records the expense and payable once. **Go to payment** opens the vendor payment workflow in Expenses. Payments reduce the payable. The statement lists approved bills and payments by date with separate running balances per currency. Older unlinked vendor bills match by supplier name, ignoring case and extra spaces. Check for unrelated vendors sharing a name before relying on this history.

The [API test](../../apps/api/src/procurement.test.ts) checks reviewer eligibility, partial receipts, conflicting deliveries, duplicate invoices, payment retries and variance decisions. [Chrome](../../apps/api/qa/browser.mjs) exercises the order through payment at desktop and phone widths. [PostgreSQL recovery](../../apps/api/qa/recovery.mjs) checks concurrent submissions, ledger movements and restored supplier records.

Before rollback, pause purchasing and bill decisions. Preserve a dump and review pending orders and held invoices. Earlier releases cannot enforce purchase links or variance checks.

## FIN08 · Nigeria tax review

**Nigeria (NGN) · 12 December 2026.** Apply migrations 0036 and 0037 with the API, worker and web release. Live posting starts disabled for each workspace. Saving an example creates an immutable review version. Only a separately approved and enabled version can be used to issue an NGN tax invoice.

### Existing billing behavior

- [Billing defaults](../../apps/api/src/services/billing-helpers.ts) include VAT, WHT and a zero rate. Billing settings manage mutable standard, compound and withholding rates. [Document calculations](../../packages/shared/src/money.ts) treat line amounts as exclusive and subtract withholding from tax at invoice time. They also handle discounts and adjustments. A zero rate alone cannot distinguish an exemption.
- [Billing storage](../../apps/api/src/services/billing-store-drizzle.ts) saves applied line taxes and document breakdowns. [PDFs](../../packages/pdf-templates/src/templates.ts) render breakdowns. [Reporting](../../apps/api/src/services/report-service.ts) uses invoice breakdowns and looks up current tax codes. [Customer statements](../../apps/api/src/services/statement-service.ts) draw on invoices, payments and credits.
- [Accounting capture](../../packages/db/drizzle/0023_supplementary_posting_integrity.sql) uses aggregate tax for invoices and credit notes. Payment capture records money received. Applying a new payment-time withholding model on top of invoice-time deductions could deduct the same tax twice. The [live posting trigger](../../packages/db/drizzle/0037_conscious_bastion.sql) splits only events backed by the new document snapshots. Existing documents keep their original treatment.

### References and assumptions

The [National Assembly copy of the Nigeria Tax Act 2025](https://nass.gov.ng/documents/download/11249#page=91), effective 1 January 2026, gives the general 7.5% rate and consideration rule in sections 147–148. Sections 185–186 distinguish exempt and zero-rated supplies. Verify classification for the actual transaction. The [Joint Revenue Board’s 2026 guidelines](https://www.jtb.gov.ng/assets/2026-pit-guidelines-TJG3n9-T.pdf#page=4) reference the 2024 withholding regulations. The [Finance Ministry notice of 30 November 2026](https://www.finance.gov.ng/post?slug=FEDERAL+GOVERNMENT+APPROVES) announces revised VAT and withholding provisions for 1 January 2027. Recheck the applicable instruments and dates before live use.

The sample 5% withholding, selected line eligibility, proportional allocation, account numbers and rounding choices are test assumptions. A version's effective date constrains the example invoice date. It never schedules a rate change. Do not enter customer details or infer a supplier's tax status from the examples.

### Review exercise

1. With `accounting:read`, open the tax tab. Enter a sample invoice or inspect the latest saved version. Managers with `accounting:accounts` can save and start another version. The editor uses the existing chart's liability and asset choices. A workspace without a chart uses an in-memory copy of the starter accounts. The review does not initialize a live chart or run the posting queue.
2. For an exclusive price, multiply the line amount by the VAT rate. For an inclusive price, extract VAT as gross × rate ÷ (1 + rate). Round the VAT portion to kobo per line, either half up or half to even. Keep zero-rated and exempt classifications distinct. The example supports one VAT rate and one withholding rate. Discounts, compound taxes, FX, taxpayer eligibility and multiple payment schedules are outside the review.
3. Apply a credit proportionally to the original net and VAT on each line, rounded separately. The example applies the credit immediately against receivables. Set payment to zero for a full credit. For a partial payment, allocate the settled share of the outstanding gross amount to eligible net sales. Withholding reduces bank receipts and increases the mapped tax asset. A payment reversal inverts every payment entry using the saved amounts.
4. Compare the invoice breakdown, customer statement and unposted journal. **Export sample CSV** uses inclusive dates and kobo. Each row is a journal leg. Event totals and closing receivables appear once per event. **Print / Save PDF** uses the complete example, independent of the CSV filter. Version 0 means an unsaved draft.

| Sample                                                                     | Expected result                                                                                                           |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| ₦100,000 exclusive, ₦107,500 inclusive, ₦20,000 zero-rated, ₦10,000 exempt | ₦230,000 net plus ₦15,000 VAT gives ₦245,000 gross                                                                        |
| Only the first line eligible, payment 50%, WHT 5%                          | ₦122,500 settled as ₦120,000 bank and ₦2,500 withholding, leaving ₦122,500 outstanding                                    |
| Apply a 20% credit first, then pay 50% and reverse                         | ₦49,000 credit including ₦3,000 VAT. ₦96,000 bank and ₦2,000 withholding reverse exactly. The balance returns to ₦196,000 |
| 20 kobo exclusive at 7.5% with half up                                     | 2 kobo VAT                                                                                                                |

### Live posting and correction

1. Save the proposed version with dated examples in **Accounting → Tax & withholding**. Review the applicable scope, eligibility, thresholds, exemptions, VAT and withholding bases, rounding, effective date, payment timing, evidence and account mappings. The sample rates are illustrative. Staff choose the applicable treatment and withholding eligibility for each real line. The software does not determine legal eligibility or file or remit tax.
2. Enter a decision reason and choose **Request approval**. Submitting initializes the NGN chart if necessary and resolves account numbers to IDs. A staff member with `accounting:read` and `finance:approve` who neither authored nor submitted the version must approve it. A manager with `accounting:read` and `workspace:manage` can then enable live posting on that version. Every decision stores the actor, time and reason. A newer draft has no effect on the active rules. Disable before approving a replacement.
3. Choose **Invoices → NGN tax invoice**. Check the customer, dates, line treatments, gross total, expected bank amount and withholding. Issuing creates an outstanding invoice and queues the journal. Send separately. The issue date must be on or after the rule's effective date. Standard billing retains its existing calculation. Use only one workflow per transaction.
4. On a withholding invoice, choose **Record Payment** and enter the gross balance being settled. Verify both the bank transfer and the withheld amount before confirming. Use a unique bank reference. For the sample ₦100,000 exclusive service, ₦107,500 clears receivables with ₦102,500 in bank and ₦5,000 in recoverable tax. Partial payments allocate eligible net proportionally and round cumulatively. Online payment, customer proof and lump-sum settlement are unavailable for these invoices.
5. Open **Payments → View** to record a unique certificate number and date. The payments ledger exports all certificates, including pending and reversed entries, in kobo. The bank receipt, withholding and combined settlement appear on the receipt. Customer statements show separate credits. **Reports → Tax Summary** uses document and payment dates, versioned codes, credit reductions and reversal dates. Payment withholding is a recoverable asset and leaves VAT payable unchanged. Use the accounting tax summary and ledger export for posted periods. Late entries follow the existing first-open-period rule.
6. Reverse the complete withholding receipt with a reason before recording a corrected settlement. This reverses both legs and retains the certificate history. A manual reversal records a bookkeeping entry only. Issue one proportional tax credit against an outstanding invoice using the original rules, follow any FIN06 approval, then apply it to that invoice under **Credit Notes**. Void an unused credit before replacing it. An invoice without payments, allocations or active tax credits can be voided and reissued. Disabling posting stops new tax invoices and preserves corrections and settlements on existing documents.

### Verification and rollout

The [calculation tests](../../packages/shared/src/tax-review.test.ts) cover classifications, inclusive VAT, rounding, credits, withholding and reversals. [API tests](../../apps/api/src/tax-review.test.ts) cover isolation, independent review, stale requests, duplicate references, partial payments, certificate history, credits and statement and report balances. [Chrome](../../apps/api/qa/browser.mjs) exercises sample review, mobile widths, print and CSV output, independent approval, issue, payment, certificate recording and disabling. [Recovery](../../apps/api/qa/recovery.mjs) tests concurrent saves, portable and dump restore, older archives, journal totals and reversals on a disposable database.

Keep production disabled until the responsible reviewer has validated the dated rules and reconciled worked examples for the actual transactions. For rollback, disable new issues, pause writes, resolve pending postings and retain a verified database dump and file backup. Earlier binaries cannot safely process live documents. Older archives without review or policy tables restore with no active policy.

## FIN09 · Period close and reopening

1. Open **Accounting → Period close**. Choose the last day to include. Select bank reconciliation to check imported statements if you have `accounting:reconcile`. A missing statement is not proof that the bank is reconciled. Check coverage against your bank records.
2. Select **Run checklist**. Compare each account's opening balance, debits, credits and closing balance. The opening includes postings through the previous lock. Resolve draft journals, pending or failed source postings and any invalid or unbalanced journals before proceeding. Run the check again after corrections.
3. Review outstanding payments, unconfirmed refunds, unapplied captures and open statements. Resolve them or document the exceptions and follow-up in the review note. Enter a closing reason and choose **Close period**. The server repeats the review and rejects stale submissions. Refresh before trying again.
4. Use **View snapshot** for the original figures and **Export snapshot** for a CSV in minor units. History records the reviewer, time, reason and date change. Current reports use live data. A late automatic posting uses the first open day and preserves its source date in the journal memo. Manual postings and reversals require an open date.
5. Reopen only the most recent close with a reason. The previous boundary returns. Earlier snapshots and existing late adjustments stay intact. Check the ledger before correcting entries, then close again to save a new revision.

All operations require `accounting:read`. Signed-in staff need `accounting:post` to close or `accounting:reopen` to reopen. Review existing roles explicitly. Payment references require `payments:read` and bank details require `accounting:reconcile`. Keep private information out of decision notes visible to accounting readers.

Under `/api/v1/accounting/period-lock`, GET returns the current revision, boundary, reopening target and history. GET `/preview?through=YYYY-MM-DD&bank=1` returns a review token and snapshot. Set `bank=0` to omit bank checks. PUT now requires `action`, `revision`, `through` and `reason`. For `close`, send the preview's `token` and `checkBank` plus `exceptionNote` for outstanding items. For `reopen`, use the returned `reopenTo` as `through`. The former date-only update is rejected. GET `/snapshots/:revision` reads a saved close.

Older archives retain their existing lock without fabricating historical balances. Reopening a legacy boundary removes that lock. Before downgrading, pause writes and preserve a current dump. Older clients cannot perform the new review and older servers lack its safeguards.

[API tests](../../apps/api/src/period-close.test.ts) cover stale reviews, access, exceptions and offsetting errors. [Chrome](../../apps/api/qa/browser.mjs) checked desktop and mobile review, restricted reopening and CSV export. [PostgreSQL recovery](../../apps/api/qa/recovery.mjs) exercised concurrent posting and close, duplicate requests, a late processor event, reopening, reversal, repeat close and restored snapshots.

## FIN10 · Foreign exchange

### Settlement and review

Use **Record Payment**, the lump-sum payment form or **Expenses → Record vendor payment**. For foreign balances enter the actual rate in base currency per unit of the document currency. Use up to six decimal places. For example, enter `1600` when one USD settles for NGN 1,600. The document and payment retain the same native currency. A credit from the same customer and currency may have a different booked rate. Compare both rates before applying it.

1. Open **Accounting → Foreign exchange**, choose the foreign currency and the inclusive date, and enter the closing rate. Resolve posting errors first. **Preview revaluation** shows open balances and the latest 100 allocations. Expand a settlement to check the source amount, both rates, realized result, rounding and journal.
2. Compare each account's native balance with the supporting documents. Review the proposed debits and credits. Positive amounts are debits on the control account and gains in profit or loss. Negative amounts are credits on the control account and losses.
3. Enter the source of the rate and the reason. **Post revaluation and reversal** posts both journals together. The second journal exactly reverses the first on the following calendar day. Check **Revaluation history** and the period trial balance before closing. A changed balance requires a new preview. A rate correction on an open date posts only the difference. A repeat at the same rate and balance needs no entry.
4. To correct a receipt, use the existing refund approval and reversal workflow, then record the correct receipt. A complete refund returns the original base cash and exchange effect even after several partial refunds. Avoid another payment if only the closing rate was wrong.

### Calculation policy and worked checks

The design uses transaction rates, closing rates for monetary balances and profit or loss for exchange differences. See [IAS 21, paragraphs 21, 23 and 28](https://www.ifrs.org/content/dam/ifrs/publications/pdf-standards/english/2024/issued/part-a/ias-21-the-effects-of-changes-in-foreign-exchange-rates.pdf?bypass=on#page=9). The following are synthetic checks for business review. Confirm the source of rates, the monetary classification of customer credits, account mapping and the next-day reversal policy before production use.

| Transaction                                          | Native due | Base result in NGN                                                               |
| ---------------------------------------------------- | ---------: | -------------------------------------------------------------------------------- |
| Invoice USD 100 at 1,500                             |    USD 100 | Receivable 150,000                                                               |
| Receive USD 40 at 1,600                              |     USD 60 | Bank 64,000, release 60,000, gain 4,000                                          |
| Receive USD 10 at 1,400                              |     USD 50 | Bank 14,000, release 15,000, loss 1,000                                          |
| Apply USD 10 credit booked at 1,550                  |     USD 40 | Clear customer credit 15,500, release 15,000, gain 500                           |
| Reverse the first receipt in USD 12.34 and USD 27.66 |     USD 80 | Return 64,000 and reverse the 4,000 gain. Receivable 120,000                     |
| Revalue at 1,600                                     |     USD 80 | Receivable 128,000, unrealized gain 8,000                                        |
| Correct to 1,550 on the same date                    |     USD 80 | Reduce receivable and gain by 4,000. Both reversals restore 120,000 the next day |

For a USD 10 supplier bill at 1,600, paying USD 5 at 1,650 releases NGN 8,000 against NGN 8,250 cash. The loss is NGN 250. NGN 8,000 remains payable. In a separate rounding check, two one-cent allocations of a single receipt at 0.5 together contribute one base cent.

All calculations use integer minor units, currency scales and millionths for rates. Translation rounds halves away from zero. The booked release is the difference of the translated balances before and after allocation. Each split receipt uses a cumulative interval, starting after any funded excess. Refunds release the original interval in reverse. The realized result compares the settling interval translated at the two rates. Any remaining imbalance goes to **Foreign Exchange Rounding**. A movement that rounds to zero still contributes its native amount to the review. Income accounts for net realized and unrealized gains or losses are created when first needed, starting at 4300 and 4301 and skipping occupied numbers.

### Scope and rollout

Revaluation groups automatically posted receivables, customer credits, supplier payables and staff reimbursements by control account and currency. It excludes manual opening journals, bank balances, gateway clearing and transactions without source events. No rate feed is connected. Existing gateway flows, credit refunds and older integrations that omit a settlement rate keep their booked-rate behavior. No third-currency conversion is performed. Use a separate review for any balances outside this scope.

Apply migration 0039 and upgrade the API and worker together with writes paused. The migration updates capture triggers for new events. It leaves existing journals and prior snapshots intact. Preserve the database and files before upgrading. Do not process new rate-bearing events with an older posting service. To roll back, stop writes, reconcile all activity since cutover and restore a matching application and backup.

`POST /api/v1/accounting/fx/preview` accepts `currency`, `through` and `rateMicros` with `accounting:read`. Posting to `/api/v1/accounting/fx/revalue` also needs the returned `token`, a nonempty `reason`, and a signed-in staff member with `accounting:post`. A stale preview, pending posting, closed period or unchanged balance prevents posting. New manual, batch and supplier payment requests can carry `settlementRateMicros`.

The [API checks](../../apps/api/src/foreign-exchange.test.ts) exercise both stores, receipt and credit rates, partial refunds, split rounding, vendor retries, permissions, stale previews and period locks. Run the PostgreSQL variant with `SUPPLEMENT_TEST_DATABASE_URL` pointing to an empty migrated disposable database. [Chrome](../../apps/api/qa/browser.mjs) checks desktop and mobile review and journal access. The [recovery drill](../../apps/api/qa/recovery.mjs) races two posts and compares restored calculations and reversals.

## FIN11 · Budgets and cash forecast

### Compare a monthly budget

Open **Accounting → Budgets** with `accounting:read` and `projects:read`. Staff with `accounting:budgets` can save a version. Choose a month and currency. The default includes only journals in that transaction currency. Select **All currencies at booked rates** in the ledger currency to include amounts recorded at posting. Each basis has its own targets, splits and version history.

1. Add income targets and spending limits by project or department. Departments are workspace teams. The two views summarize the same actuals independently. Adding the two totals together would double count activity.
2. Review posted journals for the month with **View journal**. A source project rolls up to its team. Unlinked activity remains unassigned. Use **Allocate** to split a journal between destinations. Shares must total 100%. A direct department share stays unassigned in the project view. A reversal in the same plan inherits the original split unless overridden.
3. Check the preview and enter a version note. For example, splitting ₦100.01 equally assigns ₦50.01 and ₦50.00. The calculation rounds cumulative shares in integer minor units. Allocations leave the ledger unchanged.
4. Save and select an earlier version to review its targets, names, team membership and allocations against current posted activity. The latest view follows current projects and teams. A concurrent save requires a refresh before the next revision. Review unprocessed postings before relying on the variances.

### Forecast cash

Open **Accounting → Cash forecast** with `accounting:read`, `invoices:read` and `expenses:read`. The horizon starts today in the workspace time zone. By default, opening cash sums posted Cash, Operating Bank and mapped bank balances through today. Enter a manual opening balance to model a scenario. Other currencies require their own opening balance. The forecast never converts between currencies.

- Expected receipts use sent, viewed, overdue and partially paid invoices. Payments and credits reduce the earliest outstanding installments first. The remaining schedule is capped at the outstanding balance. Any uncovered balance uses the invoice due date. Enter a collection percentage and delay in days to adjust receipts after withholding.
- Approved supplier bills on accounts payable use unpaid amounts after vendor payments. Bills without a due date are counted separately and excluded. The projection excludes draft invoices and future transactions without an existing invoice or approved bill.
- Overdue amounts use the original due date and the outstanding amount before assumptions for rows inside the horizon. Past expected dates move to today. Bills precede receipts on the same day. **Overdue only** filters the table while retaining the running balance of all movements.
- Review pending postings, then refresh after recording payments. A fully paid invoice drops out of expected receipts. Forecast inputs are temporary and create no journals or payments.

The [planning tests](../../apps/api/src/planning.test.ts) cover versions, retries, permissions, conservation of splits, paid invoices, partial bills and currency separation in memory and PostgreSQL. The [browser journey](../../apps/api/qa/browser.mjs) covers split entry, department totals, mobile layout and forecast changes. [Recovery checks](../../apps/api/qa/recovery.mjs) exercise competing saves, restored versions and older archives.

## FIN12 · Fixed assets

Open **Accounting → Fixed assets** with `accounting:read`. Signed-in staff need `accounting:post` to register assets or confirm journals. All values use the ledger currency. Before rollout, document the business owner's choices for account mappings, useful lives, residual values, service dates, rounding and disposal. The register records the policy reference supplied by the poster. It does not independently verify approval.

### Record a purchase

1. Choose **Add asset**. Enter a unique asset tag, name, purchase reference and the approved policy reference. Keep the original invoice with the purchase records.
2. For an immediate cash or bank purchase, enter the cost and choose the payment account. For an existing purchase, link a whole debit line from a posted, unreversed manual journal. The register takes its booked cost, account and date from the line. A debit can be linked only once. Linking creates no additional journal.
3. Choose distinct asset accounts for original cost and accumulated depreciation. Choose an expense account for depreciation. Set the in-service date, useful life of 1–600 months and residual value below cost. Review the schedule and acquisition lines before confirming. The acquisition posts only the purchase, even when the schedule includes past dates.

### Review and post

Use **View** to inspect the source, policy, scheduled charges, actual posting history and individual journals. **Run depreciation** previews charges due through a selected date. Each nonzero amount posts as a separate debit to expense and credit to accumulated depreciation. Confirming a run is manual. A retry with the same request ID returns the saved event. A new run through an already posted date has no charges to post.

- **Monthly straight-line** counts the in-service month in full. Disposal prorates the final month by calendar days through the disposal day.
- **Daily straight-line** counts actual days from service through the day before the useful-life anniversary. The anniversary uses the last available day for shorter months. Charges post at month ends and at the final day of service.
- Both policies round cumulative depreciation half up in minor units and post the difference. For example, a ₦10.00 depreciable amount over three full months yields ₦3.33, ₦3.34 and ₦3.33. The final scheduled book value equals the residual value.

**Dispose asset** previews outstanding charges through the disposal date, removal of cost and accumulated depreciation, proceeds and any gain or loss. Enter zero proceeds for a write-off. **Reverse latest** offsets the most recent live action on its original dates. Reverse subsequent events first. Reversing a linked registration releases the source debit without reversing the source journal. Closed dates block the entire action. History and original journals remain available.

Compare active asset balances with all posted activity on each mapped cost and accumulated depreciation account. The register includes future-dated entries if posted. Use the same end date when checking the trial balance. Investigate differences before close, including unlinked debits and manual adjustments. Reconciliation never creates an adjustment.

[API tests](../../apps/api/src/fixed-assets.test.ts) compare both stores with the trial balance and cover leap dates, exact final charges, disposal, reversal, retries and locks. The [browser check](../../apps/api/qa/browser.mjs) covers mobile previews, posting and corrected disposal. The [recovery drill](../../apps/api/qa/recovery.mjs) checks history, balances, retry after restoration and legacy archives.

## FIN13 · Payment channel mapping

1. In **Accounting → Chart of Accounts**, create an asset posting account for each bank and each gateway clearing balance. Create expense accounts for processing fees. Use the ledger currency. Keep bank, clearing and fixed asset accounts separate.
2. In **Settings → Payments & Gateways**, add the offline channels and open **Account mapping**. Select a default bank and any channel overrides. Set each gateway’s clearing account, fee expense and settlement bank. Enter a reason, review and save. Staff need `workspace:manage`, `accounting:read` and `accounting:accounts` to save. A stale revision requires a reload.
3. Check a manual payment under **Payment Details → Posted accounts** with both payment and accounting read access. The named channel overrides the default. Cash retains its system account. Receipts captured before setup keep their system accounts. A refund against a payment follows the original posting even after remapping. Independent credit refunds, expenses, supplier payments and asset purchases use the selected bank where applicable.
4. With synthetic gateway data, check a ₦154 receipt with a ₦4 merchant fee. Clearing increases by ₦150 and fee expense by ₦4. Receivables decrease by ₦154. A second receipt of ₦100 with a ₦1 customer-paid fee adds ₦100 to clearing. The [sample payout](examples/paystack-synthetic.json) totals ₦250 net.
5. In **Accounting → Settlements**, verify each payment and its clearing journal. Saving a report posts nothing. For a verified payout in the ledger currency with one route, an actual payout date and no unresolved movements, check that no manual transfer already exists. Staff with the settlement permissions plus `accounting:post` can confirm **Post settlement transfer**. This debits the captured bank and credits clearing once. No funds move externally. Reverse the transfer in Journals before voiding its report.
6. In **Bank reconciliation**, select the bank and match the deposit against the transfer. The cash forecast includes mapped banks and excludes clearing balances. Old bank accounts remain available for reconciliation. To remove an offline channel or change its currency or type, return its mapping to Default first.

## Rollout and limits

Apply migrations 0029 through 0042 before serving the updated API. Settlements also require `payments:read`. Review grants for both `accounting:read` and `accounting:reconcile`. Owners have access. Existing custom roles and API keys need explicit grants. The new permission does not authorize journal posting. Imported references can contain sensitive data. Limit backup access accordingly.

Use non-overlapping periods per bank with up to 10,000 posted bank lines each. Only postings dated within the statement period can be matched. Each reconciled bank uses the accounting base currency. This workflow has no automatic adjustments, cross-period matching, external calls or new background jobs. FIN04 awaits separate provider verification. FIN08 production activation awaits reviewed examples.

Before upgrading, keep a verified workspace archive, its encryption key or migration passphrase, and a database dump. To roll back, stop new reviews and revert the application together. Keep the additive tables and a current dump for review history. An older application may omit the new tables from portable backups. Use the matching pre-upgrade backup for full database rollback only after accounting for subsequent writes.

## Local verification

On 12 December 2026, workspace typechecking, tests, lint, the production build and formatting passed. All ten [bank statement tests](../../apps/api/src/bank-statements.test.ts), fourteen [settlement tests](../../apps/api/src/settlements.test.ts) and five planner tests passed. The latest disposable PostgreSQL run applied 43 migrations. The browser and PostgreSQL checks used synthetic data. The database drill removed its fixtures. No production migrations, external bank connections, deployment or hosted CI were run.

## Reproduce locally

Run the [repository checks](README.md#implementation-and-release-checks) and the following with the [QA prerequisites](phase-one-checks.md) installed. Only the drill applies migrations to disposable databases.

```sh
pnpm --filter @crm-studio/api exec vitest run src/bank-statements.test.ts src/settlements.test.ts src/expense-approvals.test.ts src/finance-approvals.test.ts src/procurement.test.ts src/tax-review.test.ts src/period-close.test.ts src/foreign-exchange.test.ts src/planning.test.ts src/fixed-assets.test.ts src/payment-mapping.test.ts src/payments.test.ts src/mcp.test.ts
pnpm --filter @crm-studio/shared exec vitest run src/tax-review.test.ts
CHROME_CHANNEL=chrome node apps/api/qa/browser.mjs
node apps/api/qa/recovery.mjs
```

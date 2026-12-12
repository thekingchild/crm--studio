# Phase 3 · Bank reconciliation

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

## Rollout and limits

Apply additive migrations 0029 through 0031 before serving the updated API. Settlements also require `payments:read`. Review grants for both `accounting:read` and `accounting:reconcile`. Owners have access. Existing custom roles and API keys need explicit grants. The new permission does not authorize journal posting. Imported references can contain sensitive data. Limit backup access accordingly.

Use non-overlapping periods with up to 10,000 posted bank lines each. Only postings dated within the statement period can be matched. The operating bank uses the accounting base currency. This workflow has no automatic adjustments, cross-period matching, external calls or new background jobs. FIN04 awaits separate provider verification. FIN05 through FIN12 remain outside this batch.

Before upgrading, keep a verified workspace archive, its encryption key or migration passphrase, and a database dump. To roll back, stop new reviews and revert the application together. Keep the additive tables and a current dump for review history. An older application may omit the new tables from portable backups. Use the matching pre-upgrade backup for full database rollback only after accounting for subsequent writes.

## Local verification

On 12 December 2026, workspace typechecking, tests, lint, the production build and formatting passed. All ten [bank statement tests](../../apps/api/src/bank-statements.test.ts), thirteen [settlement tests](../../apps/api/src/settlements.test.ts) and five planner tests passed. The latest disposable PostgreSQL run applied 32 migrations. The browser and PostgreSQL checks used synthetic data. The database drill removed its fixtures. No production migrations, external bank connections, deployment or hosted CI were run.

## Reproduce locally

Run the [repository checks](README.md#implementation-and-release-checks) and the following with the [QA prerequisites](phase-one-checks.md) installed. Only the drill applies migrations to disposable databases.

```sh
pnpm --filter @crm-studio/api exec vitest run src/bank-statements.test.ts src/settlements.test.ts
CHROME_CHANNEL=chrome node apps/api/qa/browser.mjs
node apps/api/qa/recovery.mjs
```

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

## Rollout and limits

Apply additive migrations 0029 and 0030 before serving the updated API. Review grants for both `accounting:read` and `accounting:reconcile`. Owners have access. Existing custom roles and API keys need explicit grants. The new permission does not authorize journal posting. Imported references can contain sensitive data. Limit backup access accordingly.

Use non-overlapping periods with up to 10,000 posted bank lines each. Only postings dated within the statement period can be matched. The operating bank uses the accounting base currency. This workflow has no automatic adjustments, cross-period matching, external calls or new background jobs. FIN04 through FIN12 remain outside this batch. FIN04 requires captured test settlement reports from a selected provider.

Before upgrading, keep a verified workspace archive, its encryption key or migration passphrase, and a database dump. To roll back, stop new reviews and revert the application together. Keep the additive table and a current dump for review history. An older application cannot export the new table. Use the matching pre-upgrade backup for full database rollback only after accounting for subsequent writes.

## Local verification

On 12 December 2026, workspace typechecking, tests, lint, the production build and formatting passed. All ten [focused tests](../../apps/api/src/bank-statements.test.ts) and five planner tests passed. The browser and PostgreSQL checks used synthetic data. The database drill removed its fixtures. No production migrations, external bank connections, deployment or hosted CI were run.

## Reproduce locally

Run the [repository checks](README.md#implementation-and-release-checks) and the following with the [QA prerequisites](phase-one-checks.md) installed. Only the drill applies migrations to disposable databases.

```sh
pnpm --filter @crm-studio/api exec vitest run src/bank-statements.test.ts
CHROME_CHANNEL=chrome node apps/api/qa/browser.mjs
node apps/api/qa/recovery.mjs
```

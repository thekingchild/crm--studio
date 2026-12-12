# CRM Studio supplementary implementation plan

Prepared 11 December 2026 against `v1.5.0` (`88296cd`). Proposed release `v1.6.0`, subject to functional acceptance and a Grade A security review of the release candidate.

## Delivery sequence

| Stage                 | Tasks                        | Exit condition                                                                                                                                                   |
| --------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Start in parallel     | T01–T06, T07.1, T09.1, T10.1 | Invoice fixes verified, Meta templates submitted early, backup and accounting designs agreed, current expense and import behavior covered by regression fixtures |
| Build and integrate   | T07–T10                      | Accounting, billing, expense approval, MCP, imports, and backup restore work together on new and upgraded workspaces                                             |
| Qualify the candidate | T11, T12                     | Functionality passes on the release candidate and the reviewer signs off on Grade A                                                                              |
| Release               | T13                          | Versioned build is published from the approved commit and post-release smoke checks pass                                                                         |

All task and subtask IDs are suitable for tracking. Dependencies below refer to implementation dependencies. Feature work stays eligible for the same release only when its acceptance checks pass.

## T01 · S3-compatible backup, restore, and retention

**Starting point.** Portable archives already use the shared file-storage driver, which supports S3. The PostgreSQL backup script can upload dumps off-site and rotates its local files. In-app run deletion currently discards its catalog entry even when object deletion fails. [Backup service](../apps/api/src/services/backup-service.ts) · [Storage service](../apps/api/src/services/storage-service.ts) · [PostgreSQL backup script](../deploy/scripts/backup-postgres.sh)

- [ ] **T01.1 Configure a backup destination.** Extend Settings → Backup & Restore with Local and S3-compatible targets for portable archives, independently of upload storage. Support bucket, region, prefix, optional endpoint, path-style addressing and deployment-provided credentials or encrypted workspace credentials. Add a connection test with actionable errors. Validate endpoints and redirects, and make an internal MinIO endpoint an explicit deployment configuration. Restrict credentials to the managed backup prefix and never return secrets to the browser.
- [ ] **T01.2 Catalog verified archives.** Store destination identity, object key, checksum, size, archive version and status per run. Make manual and scheduled runs use the same archival path. Make retries and overlapping scheduler runs safe, verify object integrity before marking a run restorable, and preserve access to archives after configuration changes. Require private storage and encryption at rest for remote archives. Keep the current archive limits and key or migration-passphrase checks on both storage paths.
- [ ] **T01.3 Apply retention to the objects and the catalog.** Expire verified runs beyond the configured count or age and always keep the newest verified run. Serialize pruning against creation and restore. Keep failed deletions visible and retryable, record deleted and externally missing objects accurately, and scope operations to the workspace's managed prefix. Document provider lifecycle coordination, including noncurrent versions, delete markers and object-lock behavior. [Amazon S3 lifecycle expiration](https://docs.aws.amazon.com/AmazonS3/latest/userguide/lifecycle-expire-general-considerations.html)
- [ ] **T01.4 Restore from the catalog and after total server loss.** Support selecting a verified remote run for download, dry-run validation and restore. On a fresh installation with an empty database, support recovering from an archive downloaded from the bucket using deployment credentials, then using the existing setup restore flow. Document server-to-server restore, file recovery, passphrase storage and how to distinguish portable archives from PostgreSQL dumps.
- [ ] **T01.5 Cover deployment compatibility.** Exercise AWS S3, Cloudflare R2 and MinIO with the documented configurations. Verify existing local archives still open, and document bucket lifecycle retention for PostgreSQL dumps in deployments using the optional off-site copy.

**Done when** a manual and scheduled archive can be verified and restored, including files and recoverable secrets, over the supported S3 configurations. A fresh installation restores after the original database and backup catalog are gone. Count and age retention apply to actual remote objects, and denied deletion or a failed upload leaves a recoverable backup and actionable history.

## T02 · Default the invoice send subject from the email template

**Starting point.** The shared Send Document modal generates its own subject and offers Personal Cover Message. The notification service can already render template variables and accepts an optional subject override. [Send Document modal](../apps/web/src/features/billing/SendDocumentModal.tsx) · [Invoice send route](../apps/api/src/routes/billing.ts)

- [ ] **T02.1 Resolve the preview on the server.** Use the active workspace template for the actual email event, normally `invoice.sent`, and the same variable context and fallback as delivery. Provide the rendered subject through a workspace-scoped preview available to staff who can send the invoice.
- [ ] **T02.2 Update the invoice menu's Send Invoice dialog.** Pre-fill the resolved subject. Preserve edits when preview data refreshes and send a subject override only when the user changes it. Remove Personal Cover Message from the invoice dialog and its payload. Preserve the existing send contract for other forms and API consumers.
- [ ] **T02.3 Add regression coverage.** Verify a customized template with merge fields, seeded fallback, reopening for a different invoice, user-entered subject, and unchanged recipients and CC/BCC.

**Done when** the subject shown by default matches the delivered template subject and the invoice dialog has no Personal Cover Message field.

## T03 · Repair PDF attachments on invoice email

**Starting point.** The invoice notification flow attempts PDF rendering before dispatch and currently suppresses renderer exceptions. Both inline and queued mail paths already have attachment handling. [Notification service](../apps/api/src/services/notification-service.ts) · [Email worker](../apps/worker/src/index.ts)

- [ ] **T03.1 Reproduce and trace the reported failure.** Follow the checkbox, API options, template precedence, invoice render envelope, Gotenberg/cache, delivery payload and actual provider message. Capture evidence for checked, unchecked and template-default sends.
- [ ] **T03.2 Fix rendering and delivery.** Apply the explicit checkbox over the template default. Carry the correct bytes, filename and `application/pdf` content type through each supported mail transport. For a requested attachment that cannot be rendered or sent, surface a retryable delivery failure and prevent a silent attachment-free email. Ensure a retry keeps invoice state and delivery history consistent and avoids duplicate notifications.
- [ ] **T03.3 Verify the received message.** Inspect decoded attachments for SMTP, Resend, Postmark and SES through their supported paths, including queued production dispatch and inline fallback. Cover worker restart/retry, unavailable renderer, attachment size limits, unchecked sends and existing invoice bulk and automated actions that use invoice email templates.

**Done when** a checked Send Invoice produces one email with the correct, openable invoice PDF, an unchecked send has no PDF, and rendering or provider failure is visible and recoverable.

## T04 · Create three defaults in WhatsApp Manager

**Starting point.** CRM Studio already seeds template names for the three events. The corresponding templates must exist and be approved in the intended WhatsApp Business Account (WABA). [CRM Studio template defaults](../packages/shared/src/operations.ts) · [Meta template creation](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview/)

Use the existing `en_US` default. The button pattern uses the workspace's public HTTPS domain and a sample value without live customer data. In each body, bind `{{1}}` to contact name, `{{2}}` to document number and `{{3}}` to workspace name, with a suitable recipient-name fallback.

| Event           | Meta template       | Suggested body                                                | Button and URL pattern                                |
| --------------- | ------------------- | ------------------------------------------------------------- | ----------------------------------------------------- |
| `proposal.sent` | `crm_proposal_sent` | Hi {{1}}, proposal {{2}} from {{3}} is ready for your review. | View Proposal · `https://<crm-host>/p/proposal/{{1}}` |
| `contract.sent` | `crm_contract_sent` | Hi {{1}}, contract {{2}} from {{3}} is ready for your review. | View Contract · `https://<crm-host>/p/contract/{{1}}` |
| `estimate.sent` | `crm_estimate_sent` | Hi {{1}}, estimate {{2}} from {{3}} is ready for your review. | View Estimate · `https://<crm-host>/p/estimate/{{1}}` |

- [ ] **T04.1 Create and submit.** The WABA administrator checks the catalog for each name/language and creates or submits the three templates in WhatsApp Manager. Request the applicable category for the actual use case, beginning with Utility for document updates tied to a specific customer transaction. Record Meta's assigned category, approval status and required copy changes. [Meta template fundamentals](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview/)
- [ ] **T04.2 Activate approved templates in CRM Studio.** Refresh the catalog, bind each name/language to its event, and enable the corresponding event allowlist entries. Handle pending, rejected or paused states visibly. Complete the production activation after T05 and T06 pass.
- [ ] **T04.3 Test each template end to end.** Send representative staging documents to opted-in test recipients. Record Meta acceptance IDs and check in a handset that each CTA opens the correct document.

**Done when** all three approved templates are visible in WhatsApp Manager and usable from their separate CRM Studio events. Meta approval and access to the intended WABA are external dependencies.

## T05 · Make dynamic WhatsApp button mapping explicit

**Starting point.** The editor lists buttons and automatically binds a supported dynamic URL to the document link. The API validates the template prefix and builds the indexed Meta button payload. [Mapping editor](../apps/web/src/features/notifications/WhatsAppTemplateMappingEditor.tsx) · [Template builder](../apps/api/src/services/whatsapp-template.ts)

- [ ] **T05.1 Add an editable Buttons section.** Show each button's position, label, format, approved URL prefix and variable. Default dynamic document buttons to **Public document link** and show the selected source, resolved destination and suffix. Keep static URL and phone buttons read-only. Explain how to configure a dynamic endpoint in WhatsApp Manager when the catalog contains only a fixed button.
- [ ] **T05.2 Save and validate button mappings.** Store settings per template and Meta button index with backward-compatible defaults for existing mappings. Share validation across save, preview, test and dispatch. Limit selectable sources to event-specific URL values and require an exact HTTPS origin and approved prefix before constructing the suffix. Flag catalog changes and unsupported button types before a send. Meta supports a single variable appended to the approved URL for this button type. [Meta URL button components](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/components/)
- [ ] **T05.3 Verify real and legacy mappings.** Use a representative CRM document with the preview, test static and dynamic buttons in the same template, and assert the provider receives the correct zero-based index and suffix. Cover shifted indexes, wrong workspace/domain and missing values.

**Done when** an administrator can choose and verify the document-link source from the UI, existing mappings still work, and an invalid destination blocks the send with an actionable error.

## T06 · Default WhatsApp notifications for eligible contacts

**Starting point.** Shared contact validation and the database already default `whatsappOptIn` to `true`, while Perfex imports set it to `false`. WhatsApp requires a recipient-provided destination and opt-in permission. [Contact schema](../packages/shared/src/crm.ts) · [Perfex import](../apps/api/src/services/perfex-migration-service.ts) · [WhatsApp Business Messaging Policy](https://whatsappbusiness.com/policy/)

- [ ] **T06.1 Separate the default preference from send eligibility.** Default the transactional WhatsApp preference to enabled when a contact is created. Record consent status, timestamp and source independently, and make the UI distinguish pending consent, eligible and opted out. Keep existing destination verification requirements.
- [ ] **T06.2 Apply the rule across entry points.** Cover staff create, API, portal signup, Perfex and other import paths. Backfill only verifiable historical consent, keep explicit opt-outs, and provide an audited bulk action for imported evidence. Keep marketing preferences independent.
- [ ] **T06.3 Enforce immediately before sending.** Use the shared eligibility rule for manual documents, tests with real contacts, automatic sends, campaigns and the worker. Honor opt-out changes for queued sends and add regression cases for phone-only contacts, imported consent, explicit opt-out and an eligible contact.

**Done when** eligible contacts are subscribed by default, contacts without recorded permission stay pending, and existing or newly recorded opt-outs are honored across send paths.

## T07 · Deliver integrated double-entry accounting

**Dependencies.** T09 approval rules inform expense posting. T01 and T10 verify ledger recovery and migration. Existing reports can link to transaction sources, which can be reused for drill-down. Use the supplied Chart of Accounts and General Ledger screenshots as references for report behavior. Use generic accounts and synthetic amounts in fixtures and examples. [Existing report ledger UI](../apps/web/src/features/reports/ReportLedgerModal.tsx)

- [ ] **T07.1 Define accounting policies and defaults.** Confirm the workspace base currency, opening-balance date, fiscal periods, supported sales events, tax/cash/clearing account mapping, recognition dates and FX rounding with the finance owner. Use accrual posting with an editable neutral starter chart and mappings as the proposed default. Specify how credits, refunds, discounts, deposits, gateway fees and reimbursables post before implementing them.
- [ ] **T07.2 Build the chart of accounts.** Create workspace-scoped accounts with a unique number, name, class, normal balance, optional account currency, explicit parent, group or posting type, and archive state. Seed the chart and system mappings idempotently for fresh installs and upgrades. Implement the tree, balance and action behavior below, with search, filters and CSV import/export. Validate parentage and prevent cycles, including during CSV import.
- [ ] **T07.3 Build the journal and ledger engine.** Add fiscal periods, journal headers and lines with source references and immutable application-level posting history. Support manual draft, review, post and date-aware reversal. Require balanced nonzero debits and credits, atomic posting, open-period validation, stable event-based idempotency and workspace isolation. Keep all amounts in integer minor units, track transaction and base currency, and preserve the FX rate and rounding used at posting. Implement Drizzle and Memory stores through the same business rules.
- [ ] **T07.4 Connect invoices, sales and payments.** Post at the agreed issuance/recognition event. Keep drafts and unconverted estimates/proposals financially inert. Integrate manual and gateway receipts, partial/lump-sum allocations, deposits, failed payments, refunds, gateway fees and any standalone sales source identified in T07.1. Link entries back to the source, and reconcile customer balances with the receivables control account. Repeated webhooks, scheduled invoice runs and resends must never post sales twice.
- [ ] **T07.5 Connect credit notes, bills, and expenses.** Cover invoice-linked and standalone credit issuance, allocation, cash refunds and reversals, with a documented control-account treatment for unapplied credit. Cover direct-paid expenses, vendor bills and settlement, tax and reimbursements, with posting gated by T09 where approvals apply. Define how converting a billable expense to a draft invoice links the records without duplicating recognition. Use an atomic transaction or a durable outbox with retry and reconciliation for source-to-ledger posting, with a visible queue for any unresolved posting.
- [ ] **T07.6 Ship Accounting screens and financial reports.** Provide Chart of Accounts and Journals screens and link them to the General Ledger in T07.8. Add trial balance, profit and loss, balance sheet, cash flow, receivables/payables aging and tax summary from posted lines and reconciled subledgers. Include bank/cash reconciliation, period close/reopen with an audit trail, and role-appropriate access to all reports and exports.
- [ ] **T07.7 Enable upgrades and disaster recovery.** Provide a preview and reconciliation of opening balances and optional historical backfill with a documented cutover date. Select one historical representation per period so imported history and opening balances cannot overlap. Version the schema and portable archive manifest, include the chart, mappings, periods, journals, lines, reconciliation data and audit history, and verify old archives upgrade. Confirm rollback or recovery procedure with an upgrade rehearsal.
- [ ] **T07.8 Build the General Ledger report.** Use the posted journal lines from T07.3 to implement the grid, filtering, balances, drill-downs and CSV export described below. Share the report query and balance calculation across UI, REST, export and MCP.

### Chart of accounts tree

- **Tree rows.** Show account number and name together. Use expandable folders for group rows and indented leaf rows for posting accounts. Sort siblings by account number and preserve their hierarchy during search by showing the ancestors of each match. Support keyboard operation and show the expanded or collapsed state clearly.
- **Balances.** Right-align each row's posted balance as of the selected date. Label debit and credit balances `Dr` or `Cr` and display zero clearly. On a foreign-currency posting account show the account-currency amount and its booked workspace-currency equivalent. Calculate each group balance by netting the posted debit and credit amounts of all descendants in workspace currency, including collapsed rows. Use booked amounts so the tree and ledger reconcile to the same date.
- **Row actions.** Offer **Edit**, **Add Child**, **View Ledger** and **Archive** where permissions and account type allow. **Add Child** preselects the selected group. Permit permanent deletion only for unused accounts without children or system mappings. Keep archived accounts available in historical reports. Only posting accounts receive journal lines.
- **Ledger drill-down.** Open the General Ledger filtered to the selected posting account or to all descendant posting accounts for a group. Carry the balance date into the ledger and show opening balance, debits, credits and closing balance with links to the journal and source transaction.

Example starter hierarchy based on the reference. Individual bank accounts are created per workspace and can use different currencies.

```text
1000 Assets
  1100 Cash in Hand
    1110 Cash
  1200 Bank Accounts
    1201 Operating Bank · workspace currency
    1202 Foreign Currency Bank · EUR
  1300 Accounts Receivable
  1400 Stock Assets
    1410 Stock in Hand
  1500 Tax Assets
  1600 Loans and Advances
    1610 Employee Advances
  1650 Securities and Deposits
    1651 Security Deposits
  1700 Fixed Assets
    1705 Motor Vehicles
    1740 Office Equipment
    1780 Accumulated Depreciation
2000 Liabilities
  2100 Current Liabilities
    2110 Accounts Payable
    2120 Tax Payable
3000 Equity
4000 Income
  4100 Sales Revenue
5000 Expenses
  5100 Operating Expenses
    5110 Office Expenses
```

### General Ledger report

- **Report filters.** Provide an inclusive posting-date range, account or account group, and voucher number. Offer voucher type/subtype, party type/party, project and cost center filters where those dimensions are recorded. Default to the workspace's primary finance book and show a finance-book selector when additional books are configured. Keep each report scoped to one book.
- **Core columns.** Show posting date, account number and name, debit, credit, running balance, voucher type, voucher subtype, and voucher number. Label money columns with their currency. Pin the date and account columns on wide reports and allow horizontal scrolling to reach the remaining fields.
- **Transaction context.** Show the offset account or accounts, party, project, cost center and linked voucher type/number when available. For a journal with multiple offset lines, link to the journal detail so users can see all lines. Link the voucher to the posted journal and the originating invoice, payment, credit note or expense where available, subject to access permissions.
- **Balance calculation.** Show an **Opening** row for posted activity before the start date, then dated journal lines in stable posting order, followed by period debit and credit totals and a **Closing** row. Calculate the running balance as opening plus cumulative debits less credits, using booked workspace-currency amounts. Keep opening and closing rows visible for a date range with no activity. When filtering by voucher or another transaction detail, retain the account's actual running balances and label any totals computed from matching rows.
- **Chart drill-down and export.** Carry the selected account or group and balance date into the report. For groups, show the descendant account on each row and calculate the opening and closing balances across those posting accounts. Provide paginated results and a CSV export with the same filters. Include posted transaction currency and amounts where recorded.

**Done when** a newly initialized workspace can issue an invoice, receive payment, issue a credit and record an approved expense using seeded accounts without manual mapping. Every posted entry balances and reports reconcile by period and currency. A user can open the ledger from either an account or a group, follow a voucher to its source, and reconcile the opening, movements and closing balance. The closing balance agrees with the Chart of Accounts for the same date, including groups with foreign-currency accounts. An upgraded workspace can reconcile pre-existing balances without double counting.

## T08 · Expose accounting to AI agents through MCP

**Dependency.** T07 service and reporting contracts, plus T09 workflow rules. The native `/mcp` server already exposes invoice, credit, payment and expense tools. [MCP tool registry](../apps/api/src/services/mcp-server.ts) · [Stdio bridge](../packages/mcp-stdio/README.md)

- [ ] **T08.1 Expose scoped reads.** Add typed, paginated tools for chart hierarchy, journal entries, general ledger, trial balance and financial reports. Return stable account/journal/source IDs, date filters, posting state, currency and minor-unit balances.
- [ ] **T08.2 Add safe accounting writes.** Add account maintenance, draft journal creation, validation/preview, post and reversal through the same services as the UI and REST. Separate read, draft/edit and post/reverse scopes. Use explicit confirmation for privileged actions, idempotency for writes and the same closed-period and approval rules for API keys as for staff. Split existing expense status actions by the scopes defined in T09.
- [ ] **T08.3 Connect billing tools.** Provide source-to-journal navigation and clear pending/posted/rejected results for invoice, payment, credit note and expense workflows. Return structured errors with remediation hints, log actor/key and source references, and update MCP docs and examples for native HTTP and stdio.

**Done when** a read-only agent can reconcile an invoice through payment and ledger without write permissions, and an authorized agent can draft, preview and post through the normal controls. Retrying a successful write returns the original result without a duplicate posting. Cross-workspace access is denied.

## T09 · Extend expense approval management

**Starting point.** Expenses already have draft, submitted, approved, rejected and reimbursed states. The current REST status endpoint and MCP status tool use the general expense-write scope. [Expense routes](../apps/api/src/routes/crm.ts) · [Expense UI](../apps/web/src/features/crm/ExpensesPage.tsx)

- [ ] **T09.1 Define and enforce approval rules.** Add distinct submit, approve/reject and reimburse permissions. Default to one approver and allow amount-based approver assignments or a second approval where configured. Separate requesters and approvers, define rejected-item edit/resubmit behavior, and require a reason for rejection. Make rules apply to create/PATCH, recurring expenses, bulk operations, REST and MCP, and handle overlapping decisions with a single recorded transition.
- [ ] **T09.2 Add an approval inbox and history.** Show assigned reviewers, pending work, receipt, category, amount and audit timeline. Notify the next approver and requester when action is needed. Retain who decided and when.
- [ ] **T09.3 Integrate posting and reimbursement.** Define the posting event for approved expenses and settlement for reimbursements. Block posting or reimbursement before the required approval, preserve existing status history and link decisions to journal entries.

**Done when** a requester can submit, an authorized reviewer can approve or reject, and an authorized payer can record reimbursement once. A requester cannot approve their own expense, and a permission or workflow bypass through a different entry point is rejected.

## T10 · Preserve Perfex CRM import and reconciliation

**Starting point.** The wizard and CLI share an importer with dry-run, uploads, legacy document numbers, financial reconciliation and idempotent resume. [Import service](../apps/api/src/services/perfex-migration-service.ts) · [Existing regression suite](../apps/api/src/perfex.test.ts)

- [ ] **T10.1 Pin the existing contract.** Record the supported fixture versions and entities. Run the existing 19-table fixture, uploads, legacy number and counter, taxes, discounts and rounding scenarios on both fresh and upgraded databases. Exercise wizard and CLI with equivalent inputs.
- [ ] **T10.2 Reconcile accounting cutover.** Extend dry-run with proposed account mappings, opening balances or historical posting coverage, and unresolved cases. Preserve legacy IDs and document numbers, resumability, financial parity and attachment links. Suppress outbound notifications and ordinary automatic posting during import. Use the explicit T07 cutover path to create approved historical postings or opening balances. Surface missing WhatsApp consent under T06.
- [ ] **T10.3 Verify failure handling.** Rerun a completed import, resume after interruption, and test malformed input, archives with invalid paths, duplicate keys and missing uploads. Compare source and CRM counts, balances, receipts and credits by currency, then check trial balance and receivables/payables totals. Include fixture results and known unsupported entities in the operator runbook.

**Done when** dry-run leaves domain records untouched, the live import reconciles supported data, and resuming or repeating it creates no duplicate documents, files or journals.

## T11 · Functionality check

- [ ] **T11.1 Run the repository checks.** Rebuild changed workspace packages and run `pnpm typecheck`, `pnpm test`, `pnpm lint`, `pnpm format:check` and `pnpm build`. Build production web, API and worker containers. Use both zero-database tests and integration tests on PostgreSQL/Redis with Gotenberg.
- [ ] **T11.2 Complete the staging matrix.** Verify fresh install and upgrade from `v1.5.0`, both archive restore paths, retention failure and recovery, email subject and actual attachment delivery, all approved WhatsApp templates and buttons, consent/opt-out, staff expense decisions, end-to-end accounting, scoped MCP, and Perfex wizard and CLI import. Exercise retries, competing workers, partial provider failures and permission denies through ordinary UI/API/MCP entry points. Use a financial fixture with expected journal lines and period balances for sales, partial payment, credit, refund, expense, reimbursement, reversal and FX rounding.
  - Verify nested account creation, keyboard expansion, search within collapsed groups, mixed debit and credit balances, foreign-currency display, group-to-ledger rollup parity and protection for accounts with posted entries.
  - Verify ledger opening and closing balances at date boundaries, empty periods, same-day posting order across pages, voucher filtering, permission-aware source links and agreement between the report, export and MCP. Test book isolation when multiple books are configured.
- [ ] **T11.3 Record acceptance.** Record commit SHA, migrated schema and images, fixture outcomes, provider acceptance evidence, financial reconciliation and restore drill results. Have finance review the posting examples and balances, and have QA sign off on T01–T10 acceptance criteria. Fix functional blockers and rerun affected checks on the final candidate.

**Done when** the complete matrix and repository checks pass for the immutable release candidate, with evidence attached to the release record.

## T12 · Security review and Grade A gate

**Dependencies.** Review design as implementation proceeds, then assess the exact candidate qualified under T11. The repository's internal `v1.4.0` report used a weighted eight-domain scorecard and recorded Grade A at 96.5/100. Use the same weights to make the new review comparable. The Grade A threshold below is a proposed release policy for this plan.

| Review domain                       | Weight |
| ----------------------------------- | -----: |
| Cryptography and secrets            |    15% |
| Authentication and sessions         |    15% |
| Authorization and RBAC              |    15% |
| Input validation, XSS and injection |    15% |
| Network, SSRF and resilience        |    10% |
| Supply chain and dependencies       |    10% |
| Infrastructure and headers          |    10% |
| DevSecOps and data protection       |    10% |

- [ ] **T12.1 Review high-risk boundaries.** Check S3 credentials, endpoint validation, restore authorization and retention isolation, PDF and email data, WhatsApp consent and approved URL prefixes, cross-workspace reads and exports, finance permissions and journal integrity, API-key and MCP scopes, and SQL/ZIP import validation. Review encryption, audit completeness and sensitive-data redaction.
- [ ] **T12.2 Run defensive checks and retests.** Run the existing CI security jobs, production dependency audit, Gitleaks and Trivy on the candidate images. Review changed code and verify that unauthorized requests are denied and transaction invariants hold. Record findings, remediation commits and regression evidence, and repeat affected checks after fixes.
- [ ] **T12.3 Issue a candidate-specific grade.** Record reviewer, commit SHA, image digests, evidence for each domain, weighted score and any residual Low findings with named owners. Use Grade A only at **95/100 or higher**, with **zero open Critical, High, or Medium findings**, passing required CI and scan gates, and signed reviewer approval. Requalify any candidate changed after sign-off.

**Done when** the signed security review gives the same candidate that passed T11 a Grade A. A lower score or failed gate returns the candidate to remediation and retest.

## T13 · Create the release after the gates pass

- [ ] **T13.1 Prepare the release candidate metadata.** Use `v1.6.0` for the backward-compatible feature release. Sync root `package.json`, shared `APP_VERSION`, `/api/v1/meta`, changelog and release documentation. The root package is currently `1.5.0` and shared `APP_VERSION` is `1.4.0`. Review deployment metadata and version policy if implementation introduces a breaking change. Include upgrade steps, backup and restore instructions, accounting cutover, WhatsApp setup and Perfex compatibility in the release notes.
- [ ] **T13.2 Publish the approved candidate.** Match the source SHA and image digests to the signed T11 and T12 evidence. Only after both gates pass, create the version tag and GitHub release and publish the approved artifacts through the release process. Keep the signed review and operational evidence with the release record.
- [ ] **T13.3 Verify the published release.** Check the tag, artifact digests and runtime version. Smoke-test readiness and key new flows on the deployed release. Use the rehearsed recovery path if upgrade or post-release checks fail.

**Done when** the versioned release and artifacts point to the exact Grade A candidate, the runtime version matches the published version, and post-release smoke checks pass.

## Request-to-task index

| Request                                                          | Task        |
| ---------------------------------------------------------------- | ----------- |
| 1. S3 backup, restore and retention                              | T01         |
| 2. Invoice send subject and cover message                        | T02         |
| 3. Invoice email PDF attachment                                  | T03         |
| 4. Proposal, contract and estimate templates in WhatsApp Manager | T04         |
| 5. Dynamic WhatsApp button mapping                               | T05         |
| 6. Default contact WhatsApp subscription                         | T06         |
| 7. Integrated accounting and numbered account hierarchy          | T07         |
| 8. Accounting and billing via MCP                                | T08         |
| 9. Expense approvals                                             | T09         |
| 10. Perfex CRM import                                            | T10         |
| 11. Functionality check and security review                      | T11 and T12 |
| 12. New release after Grade A                                    | T13         |

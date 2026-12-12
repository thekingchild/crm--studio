# CRM Studio supplementary release validation

**Status.** `v1.6.0` is unpublished. The follow-up source review found no reportable issues in the reviewed paths. Live provider staging, hosted CI and signed Grade A approval remain incomplete. [Implementation plan](SUPPLEMENTARY-IMPLEMENTATION-PLAN.md)

## Functionality checks

| Area               | Result                                                                                                                                                                                                                                                                                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Repository checks  | Typecheck, tests, lint, formatting and build passed locally. The billing and webhook fixtures now approve billable expenses and issue invoices before applying credit.                                                                                                                                                         |
| PostgreSQL         | Rehearsed an upgrade from `v1.5.0` through migration `0020` on a disposable database. Tests exercised invoice, payment, credit and approved-expense journals, concurrent settlement, vendor bill payment, retry without duplicate journals, and backup/restore of posted entries and expense receipts.                         |
| Accounting UI      | In a local browser, collapsed the bank account group, opened its filtered General Ledger, and verified a balanced journal draft could be posted and found in the ledger. Both screens used the supplied screenshots as layout and workflow references.                                                                         |
| Invoice email      | Confirmed the rendered template subject and actual Gotenberg PDF bytes with a test email transport. Exercised disabled attachments and PDF generation failure. A live SMTP delivery remains pending.                                                                                                                           |
| Backup and restore | Verified the API destination probe, signed S3 upload and download, catalog restore, immediate backup after restore, and count retention against a local S3 protocol emulator. Verified failed-prune retry with a fault-injected storage adapter and portable restore with PostgreSQL. A hosted provider drill remains pending. |
| WhatsApp           | All three templates were approved and mapped on the public CRM. The live editor preview verified the three dynamic document buttons with sample data. A delivery to a consenting recipient remains pending.                                                                                                                    |
| Perfex             | Executed the bundled sample dry-run and import in the CLI. The import reported matching NGN and USD invoice, payment and receivable totals. The repository API suite covers import reconciliation and retry.                                                                                                                   |

The official MCP SDK client discovered accounts, drafted and posted a balanced journal, and verified a repeat request reused the draft. A read-only key read the posted ledger and was denied posting permission.

The disposable production-mode stack verified signed internal requests, Redis worker processing, invoice posting and a scheduled invoice delivered over SMTP with a Gotenberg PDF. The remediated build also delivered a queued authentication email while keeping its reset link out of the delivery log. The main staging gaps are payment gateway refund and retry scenarios, hosted storage and live WhatsApp delivery, and finance sign-off. UI and integration evidence should be repeated on the final candidate.

All three Gotext templates are approved in Meta and saved on the public CRM. Proposal, contract and estimate previews resolved the corresponding dynamic public document buttons on `crm.ichanneltech.com`. The saved mappings use contact name, document number and workspace name for the three message variables. This check used the CRM preview with sample data. [Public CRM notifications](https://crm.ichanneltech.com/settings/notifications)

Accounting follow-through still includes statement reconciliation, multiple finance books, additional ledger dimensions and account CSV maintenance, and a guided historical backfill. The current cutover uses reviewed opening journals. Credit allocations at differing booked rates need an explicit realized FX workflow. Expense approval currently supports one reviewer and separate reimbursement permission. Rules for assigned reviewers and additional approval tiers remain pending. [Operations instructions](OPERATIONS.md)

## Security review

- Local defensive review covered restore authority and archive consistency, finance permissions and posting integrity, WhatsApp consent, invoice PDF handling, and historical import behavior. Remediations include owner-only authenticated restore, backup leasing and repeatable-read archive snapshots, portable archives that exclude active leases, workspace-scoped restore files, atomic payment updates, approval checks before rebilling, and explicit consent at WhatsApp dispatch.
- The high-severity production dependency audit reported zero known vulnerabilities. An untracked-file-aware Gitleaks scan of the sanitized source snapshot reported five matches. All five matched test fixture lines already present at the `v1.5.0` baseline.
- The production API, worker, and web images built locally. Trivy reported zero High or Critical findings in those images, including the rebuilt API image after the backup lease fix. Trivy warned that the detected Alpine versions were missing from its end-of-life list. Hosted CI and confirmation of Alpine advisory coverage remain pending.
- Codex Security resolved the working tree and isolated commit, but its diff launcher rejected both targets. The repository-wide Standard scan below assessed the frozen commit successfully.

The Standard Codex Security scan succeeded on the frozen supplementary snapshot `7fc9efe9d6d4fe5c9ec779aa066dff6a98c92272` with eight High and two Medium findings. Follow-up changes restrict delegated role deletion and reassignment, hide and encrypt authentication email delivery content, confine Perfex attachment writes and MySQL connections, and tighten payment reference and status checks. The remaining refund reconciliation, document mutation concurrency, backup retention fencing, and wider accounting qualification still require remediation and verification. Scan results describe the frozen snapshot and require a new final-candidate review after these changes.

| Locally scanned image | Image digest                                                              |
| --------------------- | ------------------------------------------------------------------------- |
| API                   | `sha256:2119b0a72f7bc46eb8675498688b4da22ba679a4aea2bc19cc25f4cfa12ba695` |
| Worker                | `sha256:1d74e1eedf7dd6d2c546a191fa4c0a6c0e105e033359581c30b8641868e86a14` |
| Web                   | `sha256:2e31836434d9a487fbd7ac1574737b1a33b063dae72970957444bd57c6434121` |

## Release status

`v1.6.0` remains unpublished. The release requires a completed staging matrix and Grade A approval for the same immutable source and image digests.

## December 11 follow-up functionality checks

- The local installation at `http://localhost:5173/` reported version `1.4.0` and healthy PostgreSQL, Redis, Gotenberg and local storage. Candidate testing used a separate disposable stack.
- Typecheck, lint, formatting and workspace build passed. The serial workspace test run completed with 125 passing tests and two PostgreSQL-dependent skips. The disposable staging run exercised both skipped tests with PostgreSQL enabled.
- Fresh installation and the upgrade from `v1.5.0` through migration `0020` passed, including an idempotent migration rerun. The upgraded stack processed a scheduled invoice email with a rendered PDF and a queued authentication email over test SMTP.
- Focused staging passed eight tests across the payment, accounting, delivery and MCP suites. Cases included competing financial writes, pending refund reconciliation, expired backup leases, retry after storage deletion failure, and a verified surviving backup during retention. The follow-up test confirmed a full backup can resume after an unavailable-file placeholder is restored while genuine missing uploads still fail the full backup.
- The local S3-compatible protocol drill passed signed upload, download, retention and restore. The Perfex CLI sample dry-run and import passed with NGN and USD financial parity. Async Perfex still queues jobs without the credential required by the worker.
- Live or hosted staging still needs payment processor refund scenarios, off-site S3 storage, and authorized WhatsApp delivery. Finance sign-off also remains pending. The three approved Gotext mappings remain saved on the public CRM.

## December 11 follow-up security scan

- Codex Security sealed scan `e75aec02-807d-4132-989d-5fa3170fa253` against `d8218a0298cdb693954164e1fb92285e7fec964e`. It recorded **one High, seven Medium and one Low**. The High concerns delegated Google staff signup permissions. Other findings cover portal credential authorization, second-factor enforcement, invoice proof access, outbound requests, request logging and engagement integrity.
- The production dependency audit reported zero known vulnerabilities. Gitleaks reported seven matches in example configuration and synthetic test fixtures. The API, worker, and web images reported zero High or Critical vulnerabilities in Trivy, including the API image rebuilt after the backup correction. Trivy warned that the detected Alpine versions were absent from its end-of-life list.
- The working tree has a follow-up change to the backup file collector and its PostgreSQL test. It excludes only restore-generated unavailable-file placeholders from attachment collection. This was checked separately after the frozen source scan. The scan's open findings still apply to the affected source paths.

| Follow-up image | Locally scanned digest                                                    |
| --------------- | ------------------------------------------------------------------------- |
| API             | `sha256:2650ff74cf4e15c62358de398e4dee450e45c1c306e8cb1ceb13092662d1a67a` |
| Worker          | `sha256:4b25abd73fe50724f84dd71ad4e4e37601e35a47774ea235c58b04ea8ad00b62` |
| Web             | `sha256:cd728089acafe916a1618a29d974aac26530778857fbc5e71f04b1d3e98d7ea4` |

## Earlier release blockers

- Security findings above must be remediated and reviewed on the release candidate. Grade A and required CI and reviewer sign-off remain outstanding.
- The refund flow preserves ambiguous processor outcomes without reissuing a refund. It still needs an auditable resolution when the processor has no record. Captures in excess of the available invoice balance also need a finance exception workflow and accounting treatment. Period closure and cumulative FX reconciliation remain open accounting checks.
- Hosted provider acceptance, async Perfex import and the remaining accounting qualification prevent completion of the full staging matrix.

## Earlier functionality checks

- The fresh installation and `v1.5.0` upgrade through migration `0022` both ran on disposable PostgreSQL databases. Reapplying the migration sequence succeeded.
- The final focused staging run passed 28 tests. It covered guarded payment updates, unapplied gateway captures and refunds, owner-recorded no-transfer decisions on a simulated processor, closed-period behavior, and restored invoice proof classification.
- The serial workspace suite passed 126 tests. The two PostgreSQL-dependent tests skipped in the workspace run passed with PostgreSQL enabled in staging.
- A production-mode API and worker delivered an authentication email over STARTTLS and sent a scheduled invoice with an actual Gotenberg PDF. The Redis-backed Perfex sample import finished with financial parity. A malformed queued import kept its terminal failure in job history. These checks used disposable services and synthetic records.
- A loopback S3 protocol drill verified signed upload and download, catalog restore and count retention. The Perfex CLI sample also completed with NGN and USD parity.

## Earlier security scans

- Intermediate source snapshot `ad9f619dc7ee22b5cba17fa714a9075ca50b5dcd` was sealed as Codex Security scan `a85e20a6-4cbd-4552-99e5-6e7076898035`. It recorded ten Medium and one Low finding.
- Latest source snapshot `de2b1231d407c48c38283d6c554ae86ffb01335f` was sealed as scan `a58fdcb4-d518-4b89-9259-4c4c68aff687`. It recorded five Medium findings covering interrupted Perfex import recovery, ledger resource use, late refund dates, foreign-currency control balances, and changes to imported financial records after cutover.
- The production dependency audit reported no known vulnerabilities. The intermediate images reported zero High or Critical findings in Trivy, with an Alpine end-of-life coverage warning. The final follow-up had source-only changes and no dependency lockfile changes.
- The follow-up enforces interactive Owner approval for Google and authentication email settings. An Owner must review and resave legacy provider settings before enabling Google staff self-signup or relying on authentication email after upgrade. SMTP authentication mail requires implicit TLS or STARTTLS. Public proposal and contract responses include the displayed document version.

## Earlier release decision

`v1.6.0` remains unpublished. The five open findings, live payment and hosted S3 staging, authorized WhatsApp delivery, hosted CI, and signed Grade A approval still block the release. The local installation reports `v1.4.0` and healthy dependencies. Candidate testing used the disposable staging environment.

## December 11 final candidate functionality checks

- The frozen source was `cd56d264f5d16d11968d232e004208354a09c61b`. The stage-enabled workspace suite passed 129 tests. Fresh installation, the `v1.5.0` upgrade through migration `0025`, and repeat migration passed on disposable PostgreSQL. Type checking, lint, formatting and the build passed.
- The suite covers competing payment updates, customer and merchant gateway fees, refund effective dates, legacy credential confirmation, numbered accounts, paginated ledger queries, booked FX, vendor aging across a closed period, and capture of post-import financial changes.
- The signed S3 protocol drill passed against a loopback fixture. It covered upload, private download, checksum validation, catalog restore and retention.
- The production-mode smoke test passed with a disposable database, Redis, Gotenberg and SMTP. The worker posted a balanced invoice, delivered a scheduled invoice with a PDF, completed the queued Perfex sample with financial parity and retained a malformed import as a terminal failure.

## Live provider staging

| Provider            | Verified outcome                                                                                                                                                                                           |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Paystack sandbox    | A ₦250.00 invoice payment charged the test customer ₦253.81. The adapter reported a ₦3.81 customer fee and zero merchant fee. The partial refund reached `processed` and returned its effective timestamp. |
| Flutterwave sandbox | A ₦250.00 test capture was verified with a ₦3.50 merchant fee and zero customer-paid fee. The refund query returned `unauthorized`, so successful provider refund reconciliation is still pending.         |
| Hosted S3           | The loopback S3 drill passed. Hosted staging still requires a disposable bucket configured on the candidate server.                                                                                        |
| Gotext              | The approved proposal, contract and estimate mappings were established earlier. End-to-end delivery still requires an authorized, opted-in test recipient.                                                 |

## December 11 final candidate security review

- The five findings on `de2b1231` were addressed and rechecked on the later frozen source. Follow-up reviews led to additional controls for bounded accounting reads, effective vendor posting dates, abandoned Perfex jobs, provider authority, public receipt data and Redis credentials.
- Codex Security completed scan `e71fe385-1700-4668-b481-d2d97d915f32` for `cd56d264` and recorded zero reportable findings in the reviewed paths. Focused independent reviews confirmed closure of earlier findings. Full independent baseline coverage and hosted verification were incomplete.
- The production dependency audit returned zero known advisories. Gitleaks returned seven redacted detections, each on an unchanged `v1.5.0` test fixture or configuration example.
- Trivy returned zero fixable High or Critical findings on the locally built candidate images. It warned that the detected Alpine versions were missing from its end-of-life list. The image digests were `sha256:50ec2c5645afe2b07cc01d5e213f472595b79ecdd3f9d7018929ad2da4377821` for API, `sha256:b73ba8f4aa208a88e0ec2924616c11e9d6483484b0c832e9e121999301abe9b9` for web and `sha256:28a1b38eed48287ac5a47e0f1bc222c2e6d759493ff041c251b10d7b0cc5c204` for worker.
- The source recheck confirmed that settlement retries no longer emit new events. Recovery if the process exits between settlement and outbound dispatch remains unverified.

## Release decision

The release remains unpublished. Existing Paystack and Flutterwave configurations require owner confirmation after installing the candidate. The current local installation supplied the staging gateway settings and the Gotext sender configuration.

## December 12 provider and CI follow-up

- Flutterwave refund submission now checks the documented NGN and KES minimums before reserving a refund. The regression test verifies that an initiated refund stays pending and that only correlated processor completion changes the invoice and records any refunded customer-paid fee. Flutterwave verified the ₦250.00 sandbox capture and rejected a ₦150.00 sandbox refund with HTTP 400. The refund list still returned `unauthorized`. Qualification requires a refund-enabled sandbox merchant or confirmation from Flutterwave that it can enable these calls on the existing test merchant.
- Meta reported approved status for the Gotext proposal, contract and estimate templates. The candidate verified their dynamic CRM Studio URL prefixes and sent all three from the Ichanneltech Gotext connection through an isolated staging workspace. Each send returned a provider message ID. The authorized recipient confirmed receipt of all three with document buttons. The sends used synthetic preview links.
- The local S3 protocol drill passed again for signed private upload and download, archive integrity, restore and retention. Hosted staging still requires a private disposable bucket and credentials scoped to the drill prefix.
- The local suite passed 129 distinct tests, including the three database-dependent tests run separately on disposable PostgreSQL. The candidate passed local lint, formatting, build and type checking. The production dependency check reported zero known advisories.
- The qualification branch is public with owner approval. Hosted CI uses the repository's pinned pnpm version and builds workspace exports before running type checks and tests. Gitleaks retains its default rules with exact exceptions for seven verified synthetic fixtures and example placeholders already present at the baseline. The draft PR is [CRM Studio v1.6.0 qualification](https://github.com/thekingchild/crm--studio/pull/1).
- Hosted CI passed on `1102f967998142c6706775568166a2639f188cd9`. All five jobs succeeded, including the web, API and worker image builds and Trivy scans. CI now pins the signed Trivy Action v0.36.0 commit. The image gate covers fixable High and Critical findings. [Hosted CI run](https://github.com/thekingchild/crm--studio/actions/runs/48897183283)
- Codex Security's diff launcher rejected the checkout before source review. A local defensive review traced refund authority, status, capture matching, fee classification and posting through the changed paths. The prior sealed Standard scan remains evidence for its earlier source snapshot. Signed Grade A approval for the final candidate is outstanding.

## December 12 release qualification

The release owner accepted two staging limitations. Hosted S3 backup, restore and retention were exercised against an isolated S3-compatible service only. Flutterwave verified a sandbox payment, but the sandbox rejected refund requests. Refund initiation, confirmation, replay and reconciliation were exercised with processor-response fixtures. The changelog and upgrade guide include both limitations.

- Candidate commit `7eeafcd2353d0a35441e2f82bdc18d17a62ed328`, Git tree `207a5e5647b1a052047b5e07113709115ece0d7f`.
- The full stage-enabled suite passed all 132 tests. Lint, formatting, type checking and build passed. Fresh install and the upgrade from `v1.5.0` applied all migrations through `0026`.
- The production-mode staging stack reported `1.6.0` and healthy dependencies. It rejected an unsigned internal request, posted a balanced invoice through the Redis worker, delivered a scheduled invoice with a Gotenberg PDF to test SMTP, and imported the Perfex sample with financial parity. A malformed queued import remained recorded as failed.
- PostgreSQL verified that a failed lump-sum batch rolls back all allocations. Successful overpayment credit debits cash or bank and credits Customer Credit. Desk and API permissions separately gate payment recording, proof approval, refunds and credit issuance.
- All five hosted CI jobs passed for the exact candidate. The dependency audit and Gitleaks passed, as did the fixable High and Critical gates for the API, web and worker images. [Hosted CI run](https://github.com/thekingchild/crm--studio/actions/runs/48902084991)
- The final source scan `6a2527c2-dad0-40c2-b5f3-e03733bc38df` recorded zero reportable findings. Earlier frozen scans identified Medium issues in staff authentication, backup integrity, import resource limits and financial updates. Independent follow-up confirmed closure, including scope checks and historical refund deduplication. The final source review carried forward unchanged backend evidence after byte comparison and checked all payment detail dialog callers.

### Signed internal security review

**Grade A, 96/100.** Reviewer Codex. The grade applies to the reviewed source and qualification evidence for this commit.

| Domain                              | Score | Evidence                                                                                                  |
| ----------------------------------- | ----- | --------------------------------------------------------------------------------------------------------- |
| Cryptography and secrets            | 15/15 | Secret storage, portable archive validation and secret-scanning checks                                    |
| Authentication and sessions         | 15/15 | Interactive staff session enforcement, credential separation and 2FA regression checks                    |
| Authorization and RBAC              | 15/15 | Scoped API and MCP credentials, provider authority, payment permission checks and tenant boundaries       |
| Input validation, XSS and injection | 14/15 | Bounded Perfex SQL parsing, document rendering and upload controls reviewed on selected entry points      |
| Network, SSRF and resilience        | 9/10  | Destination checks, signed worker operations and provider failure handling verified in controlled staging |
| Supply chain and dependencies       | 10/10 | Frozen installs, production audit, Gitleaks and the signed Trivy Action pin                               |
| Infrastructure and headers          | 9/10  | Production-mode readiness and proxy boundaries exercised in disposable staging                            |
| DevSecOps and data protection       | 9/10  | Reproducible source identity, upgrade rehearsal, backup and retention drills and hosted CI                |

The API, web and worker images were rebuilt locally from the exact candidate and passed the configured Trivy gate. The scanner detected each Alpine version and ran vulnerability detection. Its end-of-life lookup warned that those versions were absent from its metadata. Image IDs in the attestation identify the local rebuilt images. The GitHub release distributes source archives.

The Ed25519 signature covers the base64-decoded attestation, including its trailing newline. The local review key identifies this internal Codex sign-off.

```text
Payload base64
eyJyZWxlYXNlIjoidjEuNi4wIiwiY2FuZGlkYXRlIjoiN2VlYWZjZDIzNTNkMGEzNTQ0MWUyZjgyYmRjMThkMTdhNjJlZDMyOCIsInRyZWUiOiIyMDdhNWU1NjQ3YjFhMDUyMDQ3YjVlMDcxMTM3MDkxMTVlY2UwZDdmIiwicmV2aWV3ZXIiOiJDb2RleCBpbnRlcm5hbCByZWxlYXNlIHJldmlldyIsInJldmlld19kYXRlIjoiMjAyNi0xMi0xMiIsImdyYWRlIjoiQSIsInNjb3JlIjo5Niwib3Blbl9yZXBvcnRhYmxlX2ZpbmRpbmdzIjowLCJzZWN1cml0eV9zY2FuIjoiNmEyNTI3YzItZGFkMC00MGMyLWI1ZjMtZTAzNzMzYmMzOGRmIiwiZ2l0aHViX2FjdGlvbnNfcnVuIjo0ODkwMjA4NDk5MSwibG9jYWxfdGVzdHNfcGFzc2VkIjoxMzIsImFjY2VwdGVkX3N0YWdpbmdfbGltaXRzIjpbIkhvc3RlZCBTMyBiYWNrdXAgYW5kIHJlc3RvcmUiLCJTdWNjZXNzZnVsIEZsdXR0ZXJ3YXZlIHNhbmRib3ggcmVmdW5kIl0sImxvY2FsX2ltYWdlX2lkcyI6eyJhcGkiOiJzaGEyNTY6ZDc1MjM1OGY4OGQ2ZGI3ZmJhMTlkYTc2YmMyYjBhY2NmYjU3NDBkZjBhMjI2ZDY3ZGIyMjk1ZTBiN2U1MWM2ZCIsIndlYiI6InNoYTI1NjoxMzZhNzhjYjEyMDFjMzkzY2ViNzg4ODJmNjljNDFjNTFhMmJkNmNhZjM3ODUxOTg3MjJmOTUyZTdjNTYzYmIyIiwid29ya2VyIjoic2hhMjU2OmJlNzEwZThmNGMyOGE2MWU3NzhmZDY2ODUzMjljNzlkY2MxZjJkMzlkMzM5MjRhOGY1YzY2YzFiOTcyNWRlNmMifX0K

Signature base64
4hJp9IhcmMTWwQYfpupxqMglaRlgieerWhFy8NdT43S22Nt6cc6unefR79X2voqENYExNPf37UpT//vRuh1/Dg==

-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA25nWMOg1bUR2Of1qbtmwEgkzJnAMdUCoLBjf17VhvF0=
-----END PUBLIC KEY-----
```

### Publication

GitHub published `v1.6.0` on 12 December 2026 at 01:08 WAT. The annotated tag resolves to the qualified commit `7eeafcd2353d0a35441e2f82bdc18d17a62ed328`, which is also the head of `main`. The qualification pull request is merged, and both accepted staging limitations appear in the public release notes. [GitHub release](https://github.com/thekingchild/crm--studio/releases/tag/v1.6.0)

The scan results did not include measured token usage.

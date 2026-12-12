# Phase 1 · Reliability and administration

Suggested target **1.6.1** for fixes. Ship larger opt-in administration features in a later minor release if needed. Start with the disabled destination and a recoverable failed backup. Local-only installations can finish this phase without storing cloud credentials.

**Start here** · [Backup UI](../../apps/web/src/features/platform/BackupRestoreSection.tsx), [routes](../../apps/api/src/routes/backups.ts), [archive service](../../apps/api/src/services/backup-service.ts), [storage](../../apps/api/src/services/storage-service.ts), [API assembly](../../apps/api/src/app.ts), [worker](../../apps/worker/src/index.ts), [operations guide](../OPERATIONS.md).

### BAK01 Explain unavailable backup destinations

Needs none

- Trace GET /api/v1/backups through the settings query. Distinguish loading, request failure, missing configuration and configured but untested storage. Keep the last saved selection visible.
- Beside the selector, explain the disabled S3 option and link to setup instructions for BACKUP_S3_BUCKET, region, endpoint and credentials. Show Test S3 only when available. Keep scheduling independent.
- Verify with an owner and a restricted member, with and without a bucket, and with a failed settings request. Keyboard users can find the explanation. No secret or misleading success appears.

### BAK02 Explain failed runs and support safe retries

Needs BAK01

- Trace last-run metadata and the catalog separately. Reproduce a failed last run with zero listed archives. Show timestamp, sanitized failure category, remedy, last verified success and retained archive size.
- Add a permission-checked retry using existing creation and locking logic. Preserve the original failure, reject concurrent attempts, and distinguish retrying creation from retrying retention.
- Verify a missing attachment, unavailable destination, double click and denied deletion. A corrected retry produces one verified archive. Failed pruning keeps the last verified copy.

### BAK03 Alert owners to missed and failed backups

Needs BAK02

- Compare expected schedule windows with verified completions. Use an independent health check for a stalled scheduler. Allow a grace period and recipient preferences.
- Deduplicate overdue and failed alerts per incident. Link to the affected run and issue one recovery notice. Use a fake clock and test transport.
- Verify a stopped worker, manual success, disabled scheduler and repeated checks. Document which external monitor covers a total service outage.

### BAK04 Support optional workspace-managed S3 settings

Needs BAK01

- Keep deployment configuration as the default. Design an opt-in owner-only override with a write-only credential pair, encrypted versioned storage, redacted audit events and explicit precedence. Keep provider endpoints constrained by deployment policy. Inventory how archives and credentials can be recovered after server loss.
- Resolve the correct destination per workspace and archive across manual, scheduled, restore and retention paths. Keep prior destination references usable. Exclude active destination secrets from portable exports and document reconnection on a fresh server.
- Verify isolation with two workspaces, credential rotation, legacy archives, fallback to deployment settings by explicit choice and a failed configuration change. Never silently redirect a failed remote backup to local storage.

### BAK05 Add the owner setup and rotation screens

Needs BAK04

- Add Configure S3 beside the explanation. Offer deployment defaults or a workspace draft with region, bucket, prefix, approved endpoint and addressing mode. Preserve unchanged secrets on edit.
- Test a draft in an isolated prefix before activation. Bind the test result to that draft. Show last verification time, rotation, rollback and reconnection guidance.
- Verify failed and stale probes cannot replace a working configuration. Restore an older archive after switching destinations. Restricted users cannot edit or read credentials.

### BAK06 Rehearse hosted S3 recovery

Needs none

- Use an authorized, isolated provider bucket and synthetic workspace. Record provider, build, configuration mode and test prefix. A local emulator remains useful for development.
- Exercise manual and scheduled backup, checksum, restore to an empty installation, file recovery, migration passphrase, count and age pruning, and failed deletion recovery. Confine cleanup to the test prefix.
- Verify restored counts, file hashes and financial totals. Record elapsed time and recovered-through timestamp per provider. Leave untested providers explicitly unverified. Repeat for workspace mode if selected.

### OPS01 Give administrators a health overview

Needs none

- Reuse /health/ready checks for database, Redis, Gotenberg and storage. Add a worker heartbeat and last successful mail activity without sending probes. Separate unknown, unconfigured, stale and degraded states.
- Expose details only to authorized staff. Show timestamps, likely impact, links to remedies and a manual refresh with a bounded timeout.
- Verify a stopped worker, unavailable renderer and stale observations. Existing public health responses remain compatible and free of private configuration.

### OPS02 Centralize integration status and setup

Needs OPS01

- Index existing email, WhatsApp, payment, storage and webhook settings by capability, permission and configuration source. Deep-link to the existing editor and reuse its test action.
- Add searchable settings and a dismissible first-run checklist for company, currency, numbering, email, backups and optional providers. Distinguish tests that deliver messages from read-only checks.
- Verify partial setup survives reload, unavailable services explain the next step and restricted staff see only permitted entries. Skipping optional setup leaves core actions usable.

### OPS03 Inspect and retry background jobs

Needs OPS01

- Add workspace-scoped job summaries with safe error codes, attempts, age, next run and correlation ID. Keep infrastructure-wide metrics separate from workspace records.
- Allow audited retries for explicitly idempotent jobs. Route ambiguous sends and monetary operations to review. Do not expose raw job payloads.
- Verify queue unavailability, concurrent retries, exhausted attempts and cross-workspace denial. A duplicated retry cannot send or charge twice.

### OPS04 Show version and upgrade guidance

Needs none

- Display running API, worker and web versions, flag mismatches and link to matching release notes and upgrade instructions. Make remote version checks optional.
- Include pre-upgrade backup, migration and rollback steps. Keep installation under operator control.
- Verify offline operation, version mismatch and a deployment with checks disabled. No automatic upgrade runs.

### QA01 Put critical browser journeys in CI

Needs none

- Add a browser test harness with an isolated seed, owner, restricted staff, portal contacts and fake providers. Extend the existing CI pipeline with stable failure artifacts.
- Cover lead conversion, invoicing and payment, portal isolation, backup validation and an unavailable S3 target. Include desktop, narrow viewport and keyboard navigation.
- Verify an intentional assertion failure fails the job, remove that change and repeat on a clean database. Mask credentials, customer data and session artifacts.

### QA02 Automate upgrade and disaster recovery rehearsals

Needs none

- Build an isolated CI job for fresh installation, previous-release upgrade, repeat migration, portable restore with a new key and PostgreSQL dump restore with the original key and files.
- Include legacy local archives and a test S3 service. Check attachment hashes, ledger totals, ownership and archived secrets using synthetic fixtures. Prevent restored jobs from contacting real providers.
- Verify a corrupted archive fails before replacement. Record duration, recovery point and cleanup. Keep the hosted drill in BAK06 distinct.

### QA03 Measure performance and monitor failures

Needs none

- Seed representative small and large workspaces. Benchmark search, lists, dashboard, ledger, exports and scheduled work. Record dataset size, concurrency, p95 latency, memory and queue delay before selecting regression limits.
- Add redacted error aggregation and actionable alerts with correlation IDs. Review slow queries, pagination and indexes. Schedule dependency and image checks using existing CI gates.
- Verify under the same load. Compare limits and demonstrate an alert with a synthetic outage. Record any unmeasured paths.

### PAY01 Verify Flutterwave refund outcomes

Needs none

- Reuse payment fixtures to test success, rejection, uncertain response, late confirmation and duplicate callbacks. Compare payment, invoice, credit and ledger effects.
- With an authorized provider sandbox and eligible test payment, capture a successful refund through reconciliation. Do not substitute a live charge or refund.
- Verify exactly one refund and one financial effect after retry. If the provider rejects the attempt, retain sanitized evidence and mark this task blocked while other work proceeds.

**Exit** · Demonstrate selected fixes on a clean and upgraded workspace. List each provider and mode actually tested, the latest recoverable archive and the operator action for any remaining failure.

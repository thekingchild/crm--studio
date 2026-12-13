# Phase 1 verification and handoff

This batch implements the five tasks selected in [scope.json](scope.json). The working tree includes the 1.6.0 functionality, including accounting and backup changes that are separate from the roadmap commit. Keep those changes intact when reviewing or preparing a release.

## Evidence by task

| ID    | Check                                                                                                                                               | Expected result                                                                                                                                                                                                                                                      |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| BAK01 | [Browser journeys](../../apps/api/qa/browser.mjs) with keyboard, restricted member, simulated settings failure and configured or unavailable bucket | Setup guidance is reachable by keyboard. A failed request offers retry. A vanished destination remains selected.                                                                                                                                                     |
| BAK02 | [API tests](../../apps/api/src/phase-one.test.ts), [retention tests](../../apps/api/src/supplementary-delivery.test.ts) and recovery drill          | Empty history still shows the last failure. A duplicate retry gets 409. An unreadable file blocks creation until repaired. Failed pruning preserves the replacement.                                                                                                 |
| OPS01 | API and browser suites                                                                                                                              | Staff access is enforced. Absent, current and stale heartbeats, a renderer failure, last-send isolation and bounded checks are covered. Worker age tests use simulated observations.                                                                                 |
| QA01  | [Browser CI job](../../.github/workflows/reliability.yml)                                                                                           | Boot a fresh in-memory workspace on loopback with synthetic users. Test backup creation and validation, lead conversion, an issued invoice and manual settlement, portal isolation, mobile and keyboard access.                                                      |
| QA02  | [Recovery drill](../../apps/api/qa/recovery.mjs)                                                                                                    | Use a disposable PostgreSQL 16 instance, isolated local storage and a loopback S3 fixture. Verify recovery under a replacement key, dump recovery under the original key, attachment digest, ownership, ledger amounts, encrypted settings and corruption rejection. |

## Local run on 12 December 2026

The final Chrome journeys passed. The disposable PostgreSQL drill applied 27 migrations, verified the synthetic backup taken at 07:30:35 UTC and took 23.75 seconds before cleanup. It recovered the owner created on the previous schema, restored both checksum formats, rejected a corrupted replacement, and verified the attachment, secret and equal debit and credit totals of 25,000 minor units. The test container and temporary files were removed. This timestamp describes test data only.

## Reproduce locally

Run from the repository root with the project's Node version. The browser runner has its own locked dependencies. The recovery runner needs Docker, tar and the local v1.5.0 tag.

```sh
pnpm build
pnpm --filter @crm-studio/api exec vitest run src/phase-one.test.ts src/supplementary-delivery.test.ts
npm ci --prefix apps/api/qa --ignore-scripts
apps/api/qa/node_modules/.bin/playwright install chromium
node apps/api/qa/browser.mjs
node apps/api/qa/recovery.mjs
```

Set `CHROME_CHANNEL=chrome` to use installed Chrome. The browser harness creates lead and invoice fixtures and records a synthetic cash payment through the API. It checks conversion, invoice status and both portal views in the browser. A temporary inverted assertion produced a nonzero exit and a sanitized failure artifact under `output/playwright/`. The assertion was removed and the clean run passed.

The recovery job prints the recovery point, elapsed time and migration count. It uses a synthetic legacy checksum archive, creates the source from the v1.5.0 schema, upgrades twice, and checks a fresh installation. No worker is started. No production database, hosted bucket or payment provider is required. The loopback fixture exercises SDK requests and does not certify a specific provider.

## Rollout and rollback

Deploy the API, worker and web builds together. There is no new database migration. The extra backup metadata uses optional fields in existing workspace settings. During rollback, drain active backup work and restore the previous matching builds. Retain the storage configuration, archives and encryption key. The heartbeat entry expires automatically.

Hosted CI execution, a real off-site recovery drill and processor acceptance are separate from these local checks. BAK06 and PAY01 remain deferred until their recorded triggers. BAK03, OPS02–OPS04 and QA03 remain unselected.

## BAK04 and BAK05 · Owner-managed S3 backups

The [operator guide](../OPERATIONS.md#store-portable-archives-off-site) covers setup, credentials, switching destinations, retention and server recovery. An owner can configure S3 in the browser with no deployment bucket, credentials or restart. Other staff with `backups:manage` can still use the configured destination. API keys cannot read or modify the connection settings.

The [connection service](../../apps/api/src/services/backup-s3.ts) uses the existing workspace settings transaction. Its encrypted credential pair stays server-side after activation. A test creates a random object under a separate probe folder and verifies write, download and removal. The single-use result binds the workspace, owner, configuration version and exact draft for ten minutes. Starting another probe invalidates the previous one. Audit entries record actor, operation and outcome. Connection history follows the receiving installation on in-place restore and stays out of portable archives. Backups on an unreachable target fail without switching to local storage.

For rollback, pause schedules and wait for running backups to finish. Download and verify required archives first. Switch to a destination supported by the previous release and confirm it works. Keep the encryption key, original buckets and a current database dump. Older releases cannot resolve workspace S3 archive references. No new migration or queue is needed.

- [API and memory checks](../../apps/api/src/backup-s3.test.ts) cover role and API key denial, isolation, redaction, stale probes, key rotation, switching, scheduled runs, retention and restore.
- [Browser checks](../../apps/api/qa/browser.mjs) cover keyboard access, narrow screens, failed credentials, edits after testing, activation, reload, reuse of saved keys and archive validation.
- [Recovery checks](../../apps/api/qa/recovery.mjs) race activations against PostgreSQL, keep legacy runs accessible and verify both restore formats using a signed loopback S3 fixture. Hosted recovery remains a separate BAK06 drill.

The local run on December 13, 2026 used Node 24.14.0 on `main` (base `6bc922d`). All 12 focused tests passed. Workspace type checking, tests, lint, build, formatting, the five planner tests and Chrome journeys passed. Eight optional finance database tests were skipped without `SUPPLEMENT_TEST_DATABASE_URL`. The PostgreSQL 16 recovery drill applied 47 migrations, accepted one of two simultaneous activations, retained access to the deployment archive and recovered workspace S3 access after dump restore. The fresh portable restore required reconnection. The browser used synthetic keys at 390 pixels. The S3 fixture ran on loopback. No hosted bucket or production configuration was used.

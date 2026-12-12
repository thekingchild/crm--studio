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

Hosted CI execution, a real off-site recovery drill and processor acceptance are separate from these local checks. Keep BAK04, BAK06 and PAY01 deferred until their recorded triggers. BAK05 requires BAK04. BAK03, OPS02–OPS04 and QA03 remain unselected.

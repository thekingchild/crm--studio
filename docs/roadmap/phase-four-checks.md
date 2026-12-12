# Phase 4 · Shared inbox and workflow versions

This batch covers MSG01 and AUT01 on local main, starting at `91364cc`. It uses existing tickets, customer delivery logs and synthetic events. It adds no mailbox, WhatsApp connector, outbound queue or scheduled worker.

## MSG01 · Shared inbox

Open **Helpdesk → Shared inbox**. Search by text, participant or provider message ID. Select a team, unassigned work, your assignments, mentions or contacts awaiting review. Use **Open ticket** for the existing reply flow.

- `tickets:read` gives staff access to ticket threads, including internal notes. Grant `tickets:write` for assignment, team routing, status changes and private notes. A mention puts the thread in the teammate’s **Mentions of me** queue if they have access. It never grants access or sends a notification.
- Grant `conversations:outbound` separately to staff who may see customer delivery previews, recipient addresses and delivery history, including billing messages. Authentication messages, staff alerts, provider payloads and standalone personal notifications stay outside this view.
- `customers:read` allows contact review. When two contacts share an address or number within the same customer and there is no explicit link, choose one or leave the thread unlinked. The choice only affects this inbox. It does not change consent, the original document or a portal identity.
- Ticket assignment and status supply initial values. An inbox override remains independent of the ticket and its SLA. Team queues organize work for authorized staff. They do not restrict visibility.
- `GET /api/v1/conversations` builds the visible threads from current records. `PATCH /api/v1/conversations/:id` takes the current revision and changes to `teamId`, `assignedToId`, `status`, `contactId` or `note`. A note has a text body and optional array of member IDs in `mentions`. On HTTP 409, refresh and review the latest changes before resubmitting.
- Outbound ticket notifications join the matching ticket. Other customer history groups by customer, recipient, channel, source document and source contact. Delivery details show timestamps available in the original log. Older previews may be truncated. The browser filters the full permitted list, so check load on high-volume workspaces.

## AUT01 · Drafts, simulation and publishing

Open **Settings → Automations** with `workspace:manage`. Create or edit a workflow, expand the simulation, adjust the sample JSON and run it. Check the condition results, recipients, rendered fields and skipped actions. A simulation never calls a provider, writes a business record or adds a run. It predicts recipients before live delivery policy and provider checks.

1. Save a draft. A previously published rule keeps running its current version. First publication enables a new draft. Publishing a paused rule keeps it paused.
2. Inspect the saved draft with **Simulate saved draft**. Publish once. On a stale revision, reload and review the other editor’s changes before saving again.
3. Check **Execution History** for the version used when dispatch began. Older runs without a recorded version display **Legacy**.
4. To reverse an edit, open **Version history** and restore a previous definition. This creates a new publication and preserves any draft. It does not undo earlier effects. Pause to prevent new automatic runs. Deleting a rule can remove its history.

`POST /api/v1/automations/simulate` accepts `workflow` and `samplePayload`. Create inactive rules with `POST /api/v1/automations/drafts`. Send `action` and `revision` to `POST /api/v1/automations/:id/versions`. Use `draft` with a complete workflow, `publish`, `discard`, or `rollback` with the requested version. Presets and the legacy create and edit routes still publish directly. A pause or enable operation only changes activation.

**The legacy POST /api/v1/automations/:id/test endpoint executes real actions.** Use the simulation endpoint for previews.

## Upgrade and rollback

Back up the database and portable workspace, safeguard the encryption key or migration passphrase, pause writes and apply migration 0043 after 0042. Upgrade the API, worker and web together. Existing rules become version 1 without replay. Old archives default to empty inbox overrides and no prior versions.

To roll back, stop writes and disable automatic rules as needed. Preserve the upgraded database and a new backup. Roll back the applications together and leave additive columns and tables in place. Avoid editing workflows on the old version, which cannot record new revisions or preserve new fields in portable exports. Reconcile later writes before restoring a pre-upgrade backup.

## Local verification

Run the [repository checks](README.md#implementation-and-release-checks), then use the built API and web applications for the disposable checks.

```sh
pnpm --filter @crm-studio/api exec vitest run src/conversations-workflows.test.ts
CHROME_CHANNEL=chrome node apps/api/qa/browser.mjs
node apps/api/qa/recovery.mjs
```

The API fixtures cover shared phone numbers, out-of-order delivery timestamps, reassignment, stale revisions, role and portal isolation, private notes, all six action previews, immutable history and publication during dispatch. Chrome exercises queue navigation, private mentions at narrow width in dark mode, simulation, publication, rollback and pause. The PostgreSQL drill upgrades a legacy rule, races two writes at one revision, restores both backup formats and reads an archive without the new fields.

MSG02, MSG03, MSG04 and AUT02 through AUT04 remain outside this batch. The full phase exit check for restart and cancellation of delayed runs belongs with AUT02.

On 12 December 2026, the workspace type checks, default test suite, lint, build and formatting passed. All five focused API checks and five planner tests passed. The optional finance cases gated by `SUPPLEMENT_TEST_DATABASE_URL` were skipped. Chrome passed with synthetic records. The separate PostgreSQL 16 recovery drill applied 44 migrations, verified a portable restore and a dump restore, and removed its fixtures. No production migration, external delivery, deployment or hosted CI was run.

# Phase 4 · Shared inbox and workflow versions

MSG01 and AUT01 introduced the shared inbox and versioned workflows. MSG02 and AUT02 build on commit `c7ed5e4` with two-way email and durable workflow runs. Two-way WhatsApp and the visual workflow editor remain deferred.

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

## MSG02 · Two-way email

1. Configure inbound IMAP in Helpdesk and outbound delivery in **Settings → Email & WhatsApp**. Set the department reply address or workspace inbound address to a monitored mailbox. Check the provider reply address if both are empty. A department connection takes precedence over a duplicate workspace connection for the same host, user and folder. Keep just one configuration per mailbox.
2. Open **Helpdesk → Shared inbox**. Workspace managers can **Reconnect and sync email**. The worker polls every five minutes and fetches up to 25 messages per mailbox per poll. First connection and UID validity changes start with unread mail. Subsequent polls use the saved UID and include newer messages opened in another client. The database commits the cursor and messages together before the worker marks or deletes mail.
3. **Import recent email** reads up to 25 recent messages per mailbox, including read mail. It can create customers, tickets and replies. It leaves flags, deletions and the normal cursor alone and skips new automation triggers and ticket webhooks. Review the affected conversations after import.
4. Open **Reply by email** to send the entered text. This requires `tickets:read`, `tickets:write`, `customers:read` and `conversations:outbound`. Review ambiguous matches and the recipient first. The service checks the current address, contact preferences and delivery policy. The reply excludes private notes. For API retries reuse the UUID `requestId` and `body` at `POST /api/v1/conversations/:id/email`. Check delivery history before composing another message after a timeout.
5. The poller deduplicates Message-IDs, prioritizes the nearest reply reference and checks the sender against the customer or original recipient. A subject token helps match replies when the provider rewrites IDs. Delivery status reports with a matching recipient and original ID add a bounce or delivered event. Unmatched reports stay out of customer threads. A new customer message without a recognized parent can open a ticket.
6. Inbound attachments support PDF, JPEG, PNG, TXT and CSV with up to ten files and 5 MiB total per message. The inbox flags unsupported or empty files and keeps the original message on the server. Download access follows thread visibility. Treat attachments as untrusted. File contents are stored in the database and increase backup size.

## AUT02 · Timed workflows

In **Settings → Automations**, choose **Enable branches and waits**. For each action choose **If conditions match**, **Else** or **Always**. Conditions select the path once at the start. The run keeps its published version and executes up to 20 ordered steps. Waits are measured in elapsed minutes before each step. The worker checks the saved local time zone, weekdays, holidays and opening hours before dispatch. The last selected step ends the run.

- Event workflows can stop on a closed ticket, a customer reply on the ticket or a reply to an earlier email in that run. The worker checks received messages at dispatch. An email still waiting on the mail server cannot stop a send until it has been imported.
- A daily schedule replaces the event trigger. Use fixed recipients or the `scheduledDate` and `timezone` variables. Each eligible local date can trigger once per published version during opening hours, up to the configured limit of 1–365 runs. Missed dates are skipped. Publishing again starts a new allowance.
- Use a staff session to publish. A timed run rechecks the publisher’s permissions, the target and recipient consent before dispatch. Use a unique opted-in CRM contact for timed sends. The existing test endpoint rejects timed workflows. Use simulation for previews.
- **Execution History** shows the latest 100 timed runs with their version, step, next check and outcome. Cancel a waiting run to prevent remaining actions. A failed step stops execution. If a dispatch outcome is uncertain or a worker stops after claiming the step, verify the destination and delivery logs before closing the review. The worker checks interrupted steps after five minutes and never automatically repeats that dispatch. Closing a review leaves completed effects intact.
- `GET /api/v1/automations/executions` returns progress without the trigger payload. `POST /api/v1/automations/executions/:id/cancel` requires its current `revision`. Refresh after a conflict.

## MSG04 · Inbox actions

In **Helpdesk → Shared inbox**, open **Reply by email** and insert a response from the Helpdesk canned reply library. Edit the message and use **Preview reply** to check the recipient and public text. For **Send later**, select a future time in the displayed browser time zone and preview it before scheduling. The worker uses UTC and checks each minute. WhatsApp history stays read-only.

- Scheduling requires a staff session and the email permissions above. The sender or a workspace manager with the same access can cancel before a worker claims the reply. When delivery is uncertain, check the provider and delivery log before sending again. Dismissing a warning never sends mail.
- The worker checks current staff status, permissions, provider availability, customer, contact, address, subject and delivery policy. A disabled account or withdrawn consent blocks the send. Keep Redis, the API and worker running. Check pending replies after any downtime.
- **Convert conversation** lets staff choose a public source message. Ticket editing and customer access are required. Lead and task conversion also require read and write access to the target. Choose an active project for a task. Leads start in an open sales stage. Existing tickets and linked ticket tasks are reused. Each thread has at most one link of each kind. The inbox preserves the original history and assignment. Private notes and provider data stay out of the new record.
- Use `POST /api/v1/conversations/:id/schedule` with a UUID `requestId`, `recipient`, `body` and UTC `sendAt`. Cancel with `POST /api/v1/conversations/:id/schedule/:key/cancel`. For `POST /api/v1/conversations/:id/convert`, supply `kind`, `messageId`, the conversation `revision` and a task `projectId` when needed.

## AUT04 · Workflow approvals

1. In **Settings → Automations → Workflow approval policies**, a workspace manager names a reviewer, a deadline of 1–720 hours and the rejection outcome. Choose either cancellation of the whole run or skipping only the reviewed action. An expired request always cancels the run. New admin roles include `workflows:approve`. For existing roles grant **Review Workflow Actions** explicitly, or select another workspace manager.
2. Enable branches and waits. Choose **Approval before this action** on each protected action and enter the request. Save and publish as a different person from the reviewer. The workflow binds to that policy version. A replacement policy requires updating and republishing the affected workflow.
3. After its wait, the action pauses. The reviewer opens **Settings → Automations** to see assigned requests. Managers use **Execution History**. Check the rendered action, recipients, policy version, request and deadline before deciding. Reviewers only see their own pending requests unless they also manage the workspace.
4. Approval releases one action for the next eligible worker check. The execution revision and request ID prevent duplicate decisions. Changes to the published rule, policy version, reviewer access, ticket or rendered action can invalidate the request. Check the run history for the decision and reason. Approval never changes permission checks or authorizes a payment, refund, expense or ledger posting.
5. Read current policies and eligible reviewers at `GET /api/v1/automations/review-policies`. Publish versions with POST to the same route. Send `requestId`, `revision`, `decision` and an optional `comment` to `POST /api/v1/automations/executions/:id/decision`. A conflict requires refreshing the request.

## Upgrade and rollback

Back up the database and portable workspace, safeguard the encryption key or migration passphrase, pause writes and apply migrations 0043 through 0045 in order. Upgrade the API, worker and web together. Existing rules become version 1 without replay. Old archives default to empty inbox overrides, mailbox state and timed runs. The worker needs Redis, a reachable `INTERNAL_API_URL` and the same `ENCRYPTION_KEY` as the API. BullMQ schedules a signed check every minute on `crm-helpdesk`. Up to 100 due runs per workspace advance one step per check.

To roll back, pause timed rules, cancel pending runs and scheduled email, disable mailbox polling and stop the worker before reverting. Keep approval and timing rules disabled on older releases that cannot interpret their waits and branches. After a restore, reconcile pending runs with real deliveries before restarting the worker. Preserve the upgraded database and a new backup. Roll back the applications together and leave additive columns and tables in place. Avoid editing workflows on the old version, which cannot record new revisions or preserve new fields in portable exports. Reconcile later writes before restoring a pre-upgrade backup.

## Local verification

Run the [repository checks](README.md#implementation-and-release-checks), then use the built API and web applications for the disposable checks.

```sh
pnpm --filter @crm-studio/api exec vitest run src/conversations-workflows.test.ts src/workflow-executions.test.ts src/scheduled-replies.test.ts
pnpm --filter @crm-studio/worker test
CHROME_CHANNEL=chrome node apps/api/qa/browser.mjs
WORKFLOW_QUEUE_QA=1 node apps/api/qa/recovery.mjs
```

The API fixtures cover shared phone numbers, out-of-order delivery timestamps, reassignment, stale revisions, role and portal isolation, private notes, all six action previews, immutable history and publication during dispatch. Chrome exercises queue navigation, private mentions at narrow width in dark mode, simulation, publication, rollback and pause. The PostgreSQL drill upgrades a legacy rule, races two writes at one revision, restores both backup formats and reads an archive without the new fields.

The email fixtures cover a shared department mailbox, replay, competing references, bounce parsing, blocked attachments, permission checks, opt-out and duplicate send requests. The workflow fixtures cover a reply during a wait, consent and access changes, conflicting workers, clock changes, holidays, repeat limits and uncertain sends. Chrome opens the reply composer and cancels a waiting run. The recovery drill restores message identity, a file and a waiting step, then races signed worker requests. Set `WORKFLOW_QUEUE_QA=1` to include a disposable Redis 7 container and restart the built worker against the restored database.

These checks use synthetic data and local transports. Before activating a mailbox, verify reply threading, bounce reports and delivery with that provider and an authorized test recipient.

On 12 December 2026, 41 focused API tests, the worker suite and five planner tests passed. Chrome inserted a canned response, previewed and cancelled a scheduled email, created a linked lead and approved an action in a separate reviewer session. The scheduled send tests used synthetic SMTP, Resend, Postmark and SES adapters. PostgreSQL 16 applied 46 migrations and restored the portable archive and database dump. The drill checks that the restored approval accepts one of two competing decisions and blocks a scheduled reply to an unavailable recipient. The Redis 7 drill stopped and restarted the worker, completed the waiting step and verified that duplicate ticks left the completed revision unchanged. The optional finance tests requiring `SUPPLEMENT_TEST_DATABASE_URL` were skipped. No production migration, external email or deployment was performed.

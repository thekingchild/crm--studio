# Phase 4 · Conversations and automation

Suggested target **1.9**. Pick the channels the team actually uses. Existing helpdesk and notification workflows should continue working with every new connector disabled.

**Current scope** · All six tasks in the [active plan](scope.json) are complete locally. See [verification and rollout](phase-four-checks.md) for MSG01, MSG02, MSG04, AUT01, AUT02 and AUT04. Two-way WhatsApp (MSG03) and the visual workflow editor (AUT03) are deferred beyond Phase 4.

**Start here** · [Helpdesk](../../apps/web/src/features/helpdesk/HelpdeskPage.tsx), [IMAP poller](../../apps/worker/src/imap-poller.ts), [notification service](../../apps/api/src/services/notification-service.ts), [automation engine](../../apps/api/src/services/automation-service.ts), [rule editor](../../apps/web/src/features/platform/AutomationsSettingsSection.tsx), [trigger definitions](../../packages/shared/src/automations.ts).

### MSG01 Build a shared conversation inbox

Needs none

- Model threads, participants, provider message IDs, delivery history, assignments and internal notes. Project existing helpdesk threads and outbound history without replaying sends.
- Add team queues, search, status, mentions and a contact match review for ambiguous identities. Keep personal staff notifications separate.
- Verify two contacts sharing a phone number, reassignment, out-of-order events and a private note. No internal content reaches a customer.

### MSG02 Synchronize two-way email

Needs MSG01

- Extend mailbox polling with per-mailbox cursors, message identity, reply references, attachment handling and loop prevention. Assign each mailbox one ingestion owner to avoid duplicate tickets.
- Send through existing email providers. Associate replies, bounces and delivery updates with the correct thread. Support reconnect and bounded backfill.
- Verify replay after restart, a forked thread, a failed attachment and a mailbox already used by helpdesk. Each incoming message appears once.

### MSG03 Connect two-way WhatsApp

Needs MSG01

- Choose **one** inbound owner per number. Prefer Chatwoot for existing Chatwoot installations or implement a native connector when direct ownership is required. Record the choice in scope notes.
- Map authenticated provider events, media, replies and delivery states to threads. Reuse template approval, opt-in, suppression and sending limits. Recheck current provider rules for outbound replies.
- Verify duplicate and out-of-order events, withdrawn consent and handoff to an agent with fixtures. Record a separate authorized test for each activated connector.

### MSG04 Add agent productivity actions

Needs MSG01

- Add canned responses, scheduled replies, preview and cancellation for connected channels. Disable unsupported actions with an explanation. Recheck permissions and consent at dispatch.
- Convert a thread to a linked lead, task or ticket while preserving history, assignment and the original message reference.
- Verify repeated conversion creates one linked record. A canceled message or revoked recipient cannot be sent. Test scheduling on each enabled adapter.

### AUT01 Version and simulate workflows

Needs none

- Extend the existing trigger, condition, action and run models with immutable published versions, editable drafts and rollback. Map legacy rules to equivalent initial versions.
- Add side-effect-free simulation with sample events, evaluated branches, expected recipients and an action preview. Preserve existing presets and run history.
- Verify legacy rules yield matching actions, simulation performs no sends or writes to business records and an in-flight run retains its original version.

### AUT02 Execute delayed and branching workflows

Needs AUT01

- Add bounded if/else paths, waits, recurring triggers, business calendars, stop conditions and an explicit end state. Validate references and cap repeat execution.
- Persist a run cursor and per-step execution identity. Resume through BullMQ after restart. Recheck permissions, consent and stop conditions before dispatch. Expose failed-step review.
- Verify a reply during a wait cancels the follow-up, duplicate delivery executes one step, timezone changes work and an uncertain send enters review.

### AUT03 Provide a visual workflow editor

Needs AUT02

- Add a visual canvas and equivalent keyboard-accessible ordered editor. Support templates, branching, wait nodes, validation, version comparison and publishing.
- Display a simulated path and live step status. Provide pause, resume, cancel and safe retry with an audit history.
- Verify save and reopen preserves branches, invalid cycles cannot publish and a simple legacy rule remains editable.

### AUT04 Pause workflows for approval

Needs AUT02 FIN05

- Add an approval step referencing a versioned policy. Persist the exact request, responsible reviewer, timeout and rejection path.
- Resume once on a valid decision. Cancel on stale input, withdrawn permission or expiration.
- Verify duplicate decisions, timeout and self-approval denial. Workflow approval cannot override financial service checks.

**Exit** · Trace an incoming message or synthetic trigger through a full selected flow, including restart and cancellation. Demonstrate exactly one intended outcome and show how an operator recovers from failure.

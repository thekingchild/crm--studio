# Phase 6 · Usability, mobile access and assisted work

Suggested target **2.1** for optional capabilities. Pull any UX task forward. Apply accessibility, responsive layout and clear errors to every phase from the first change.

**Start here** · [UI components](../../apps/web/src/components/ui.tsx), [theme tokens](../../apps/web/src/styles/tokens.css), [app shell](../../apps/web/src/App.tsx), [billing editor](../../apps/web/src/features/billing/InvoicesPage.tsx), [MCP](../../apps/api/src/services/mcp-server.ts), [engagement](../../apps/web/src/features/engagement/ProposalsPage.tsx).

### UX01 Standardize interaction states

Needs none

- Inventory loading, empty, unavailable, unauthorized and retry states in settings, sales and billing. Create shared accessible patterns for reasons, setup links, guided first actions and field errors.
- Pilot on one settings page and one list. Preserve existing design tokens, density, dark mode and focus on retry. Extend to remaining screens in separately tracked batches.
- Verify keyboard and screen reader access, contrast, focus return and mobile layout. A failed request cannot appear as an empty successful result.

### UX02 Improve tables and keyboard use

Needs none

- Add reusable column visibility, resize, reorder, reset and sorting. Store per-user preferences with schema versions. Keep row actions reachable on narrow screens.
- Add discoverable shortcuts, accessible dialogs and a keyboard equivalent for drag interactions. Integrate CRM08 saved views where enabled.
- Verify a removed column, permission change, keyboard-only operation and compact mode. Hidden data is never fetched solely to preserve a layout.

### UX03 Protect unsaved work

Needs none

- Pilot versioned server drafts and unsaved-change warnings in invoice, proposal and email editors. Separate drafts from issued documents and queued messages.
- Offer recovery after interruption, discard and conflict comparison. Exclude secrets and sensitive provider forms. Purge drafts under a documented policy.
- Verify two tabs editing one draft, validation errors and expired sessions. Recovery cannot send mail, issue a document or overwrite a newer edit.

### UX04 Localize the interface

Needs none

- Inventory hard-coded strings. Introduce translation catalogs, fallback and pluralization. Reuse existing profile locale, regional date, timezone and monetary preferences.
- Pilot one requested language across navigation, forms, validation, notifications and PDFs. Keep stored amounts, document numbers and canonical dates stable.
- Verify missing translations, long labels, locale-specific input and zero-decimal currencies. Compare screen and PDF totals.

### MOB01 Make the application installable

Needs none

- Add a manifest, icons, update prompt and offline shell. Cache only versioned public assets by default. Keep private responses and generated files out of shared caches.
- Test the main journeys on narrow screens, slow connections and installed mode. Add opt-in push notifications with minimal content, device revocation and permission checks on open.
- Verify update, sign-out, shared device and revoked notification access. No previous user's information appears offline.

### MOB02 Recover selected offline drafts

Needs MOB01 UX03

- Select a low-sensitivity form first. Define local data limits, device opt-in, account isolation, expiry and an explicit discard path before adding offline storage.
- Synchronize drafts with version checks and a user-visible conflict flow. Keep financial posting, sending and approvals online.
- Verify network changes, conflicting revisions, logout and workspace switching. Reconnection cannot submit a draft automatically.

### AI01 Establish a permission-aware assistant

Needs none

- Choose an approved provider and document cost limits, data handling and workspace opt-in. Start with a mock and a read-only allowlist using existing service permissions.
- Minimize context, exclude secrets, treat retrieved text as untrusted and cite authorized records. Add a disable switch, usage accounting and explicit human review for proposed actions.
- Verify unauthorized sources stay absent, disabling the feature stops requests and provider failure leaves ordinary workflows available. No model output directly invokes a write.

### AI02 Summarize customer and meeting history

Needs AI01

- Gather permitted dated customer records and approved meeting notes. Use CRM02 if available. Return a summary, next actions and links to supporting records.
- Show a reviewable draft and require confirmation to save a note or task through existing services.
- Verify missing information is identified, source links are accurate and records hidden from the current user are excluded.

### AI03 Draft communications and answer knowledge questions

Needs AI01

- Add separate opt-in actions for reply suggestions, proposal drafts and knowledge base answers. Start with one editor and approved context.
- Display sources, allow edits and pass accepted text to the existing preview and send flow. Preserve opt-in and template restrictions.
- Verify unsupported claims are flagged for review, draft generation cannot send and internal-only articles stay out of customer-facing answers.

### AI04 Extract invoice and receipt data

Needs AI01

- Use a bounded document processing job to propose vendor, date, currency, tax, totals and line items with confidence and source-page references.
- Require human correction of uncertain fields, duplicate detection and validation through existing expense or bill forms. Save only an explicitly confirmed draft.
- Verify ambiguous dates, unreadable files, conflicting totals and retried jobs. No automatic approval, payment or journal posting occurs.

### AI05 Answer reporting questions

Needs AI01 REP02

- Translate a question into an allowlisted report definition. Preview dates, filters, measures and currency before running the existing reporting service.
- Cite underlying reports and identify ambiguous requests. Keep export and sharing permissions independent.
- Verify against known totals, unsupported measures and restricted reports. No model-generated database query is executed.

### AI06 Prioritize work for review

Needs AI01

- Select one use case per iteration from lead qualification, overdue collections, project risk and duplicate suggestions. Define a deterministic baseline and a reviewed example set.
- Show contributing facts, confidence and a dismiss option. Compare usefulness, omissions, incorrect flags and cost against the baseline.
- Verify suggestions cannot change lead ownership, merge records, contact customers or change balances. Disable use cases that fail their agreed evaluation.

**Exit** · Compare the selected workflow with its original manual path. Show recovery from interruption and verify that disabling optional services leaves core CRM work available.

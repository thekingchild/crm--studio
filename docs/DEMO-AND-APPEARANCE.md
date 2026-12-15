# Appearance and prospect demos

## Implementation plan for 1.10

1. Define a workspace accent and an explicit “Use workspace color” preference. Resolve the personal choice first, then the workspace color, then Indigo. Default new profiles and sign-in to the device theme. Keep stored choices and invoice branding intact.
2. Add an optional demo choice to new setup. Persist only its scenario, revision and reset schedule with installation settings. Keep normal setup, upgrades and server restore private by default. Restrict changes to a signed-in owner.
3. Give each visitor a private, disposable copy of a fictional business. Use normal CRM workflows to populate it. Constrain operations and resources on the server. Keep visitor data, delivery and insurance simulations separate from the host database, workers and storage.
4. Show the reset deadline. Discard expired copies and start again from the original scenario. Test owner continuity, visitor separation, revocation, both data sets, profile persistence and device changes.
5. Review authorization and side effects, run repository and browser checks, then tag and publish the tested release. Keep live brokerage activation closed pending the [separate adoption checks](INSURANCE-REHEARSAL.md).

## Host a prospect demonstration

1. Use a dedicated hostname, an empty database, separate storage and a separate Redis instance. Set the correct HTTPS `APP_URL` and unique secrets. Keep the setup page behind operator-only access until the first owner has signed in. Leave live providers disconnected. Use one API process or sticky routing to the same process for each visitor.
2. On **Initialize CRM Studio**, create the real owner and choose **Activate demo mode?**. The default keeps demo access off. Choose **Professional services** for client projects, tasks and service invoices or **Insurance broker** for motor policies, a sample premium receipt and policy work in progress. Both examples use NGN and dates relative to the visit. The host keeps its own currency.
3. Start with a 60-minute visit. Use 15 minutes for a short walkthrough or 120 for a workshop. The owner can set any whole number of minutes from 5 to 1,440 under **Settings → Workspace → Demo mode**. Saving a new interval ends existing visits. The owner can permanently deactivate access here. Activation is available only during new setup. No upgrade or portable restore turns it on.
4. Protect the owner with two-factor authentication. Open a private browser window and use **Try the demo** on the sign-in page. Share the installation URL with prospects. Never share an owner password. Everyone who reaches this page can start a demo while it is enabled. For an invitation-only evaluation, restrict access at the reverse proxy.
5. Ask visitors to use fictional information. The banner shows the reset time in their local timezone. Try adding a customer, moving a task and reviewing the pipeline. For insurance, compare the three placements and inspect the premium receipt. The sample uses simulated bank evidence. Never issue real payment instructions from a demo.

### What resets

The server creates a separate in-memory application for each visitor session. Tabs sharing one browser session see the same edits. Other browsers start with their own data. Staff continue using the real database. Visitors have limited staff permissions and an allowlist of local actions. Account security, uploads, message delivery, external integrations, payment processing, backup and PDF generation are outside the demo. Some actions in shared screens can show an unavailable message.

At the deadline the server rejects requests to the expired copy. An open tab requests a newly seeded copy. A visitor returning after the 90-second refresh window can start again from sign-in. Logging out discards the copy. An API restart also clears visitor sessions. The owner, staff, stored settings and host records survive all demo resets. A portable archive carries the workspace color but excludes demo access. An in-place restore retains the destination’s demo setting. A raw database dump includes it, so check access before exposing a restored server.

Each API process supports up to 24 concurrent copies. Admission is limited to six starts per minute per client address. Each copy accepts up to 250 edits of 16 KiB each. Configure the proxy to overwrite incoming client IP headers. Monitor memory and response times during campaigns. For a larger event, rehearse expected concurrency first.

## Choose colors

A staff member with workspace management permission can set **Settings → Appearance → Workspace color**. The color also applies on sign-in and in the client portal. Choose **My accent color** to override it, or **Use workspace color** to inherit future changes. Settings saves selections immediately. In staff and portal profiles, use **Save preferences** after previewing. **Device** follows the operating system, including changes while the page is open. Existing saved choices, including explicit Light and Indigo, remain in place. Document branding and avatar colors are independent.

## Acceptance checks

Run `pnpm build`, then `node apps/api/qa/demo.mjs` from the repository root with the QA Playwright dependencies installed. Set `CHROME_CHANNEL=chrome` for system Chrome. Run `bash apps/api/qa/insurance-baseline.sh` with Docker for the disposable PostgreSQL, document and recovery checks.

Before sharing the URL, open two browser profiles and edit a record in just one. Check that the other profile and owner cannot see it. After reset, verify the original names, amounts and task counts return. Confirm that the owner’s session, settings and any host records are unchanged. Rehearse permanent deactivation on a disposable install.

## Release checks for 1.10.0

On 16 December 2026 the Chrome walkthrough passed on desktop and at a 390-pixel viewport. It covered setup, color persistence, device changes, portal preferences, broker demo navigation and deactivation. The disposable PostgreSQL and PDF run passed all 53 tests across 14 files, including the two sample businesses, backup and recovery.

The code review covered session isolation, owner authorization, cross-origin requests, reset and revocation, archive settings, external services, broker grants, transfer approvals and report access. The tests exercise denials for managers, API keys and demo visitors. The production dependency audit reported no known vulnerabilities after the `semver` update. The automated Codex Security review could not resolve the local Git worktree and produced no report. Independent business, finance, compliance and provider reviews remain pending for live brokerage.

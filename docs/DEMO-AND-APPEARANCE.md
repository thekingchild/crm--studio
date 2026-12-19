# Appearance and prospect demos

## Implementation plan for 1.10

1. Define a workspace accent and an explicit “Use workspace color” preference. Resolve the personal choice first, then the workspace color, then Indigo. Default new profiles and sign-in to the device theme. Keep stored choices and invoice branding intact.
2. Add an optional demo choice to new setup. Persist only its scenario, revision and reset schedule with installation settings. Keep normal setup, upgrades and server restore private by default. Restrict changes to a signed-in owner.
3. Give each visitor a private, disposable copy of a fictional business. Use normal CRM workflows to populate it. Constrain operations and resources on the server. Keep visitor data, delivery and insurance simulations separate from the host database, workers and storage.
4. Show the reset deadline. Discard expired copies and start again from the original scenario. Test owner continuity, visitor separation, revocation, both data sets, profile persistence and device changes.
5. Review authorization and side effects, run repository and browser checks, then tag and publish the tested release. Keep live brokerage activation closed pending the [separate adoption checks](INSURANCE-REHEARSAL.md).

## Host a prospect demonstration

1. Use a dedicated hostname, an empty database, separate storage and a separate Redis instance. Set the correct HTTPS `APP_URL` and unique secrets. Keep the setup page behind operator-only access until the first owner has signed in. Leave live providers disconnected. Use one API process or sticky routing to the same process for each visitor.
2. On **Initialize CRM Studio**, create the real owner and choose **Activate demo mode?**. The default keeps demo access off. Choose **Professional services** for a digital studio or **Insurance broker** for a firm with service fees, motor policies and a separate client money book. Both examples use NGN and dates relative to the visit. The host keeps its own currency.
3. Start with a 60-minute visit. Use 15 minutes for a short walkthrough or 120 for a workshop. The owner can set any whole number of minutes from 5 to 1,440 under **Settings → Workspace → Demo mode**. Saving a new interval ends existing visits. The owner can permanently deactivate access here. Activation is available only during new setup. No upgrade or portable restore turns it on.
4. Protect the owner with two-factor authentication. Open a private browser window and use **Try the demo** on the sign-in page. Share the installation URL with prospects. Never share an owner password. Everyone who reaches this page can start a demo while it is enabled. For an invitation-only evaluation, restrict access at the reverse proxy.
5. Ask visitors to use fictional information. The **Demo mode** banner counts down in hours, minutes and seconds. It highlights the last minute before edits are cleared. The sample uses simulated bank evidence. Never issue real payment instructions from a demo.

### Try different accounts

Choose **Demo account** above the staff sign-in form and press **Try the professional services demo** or **Try the insurance broker demo**. No email or password is required. Use **Switch account** in the banner to change roles. All four accounts share your private sample records and the same reset deadline.

| Account       | Professional services | Insurance broker   | Suggested walkthrough                                                                                                                      |
| ------------- | --------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Tomi Bello    | Account manager       | Insurance broker   | Follow up a lead, review service invoices and check overdue balances. As broker, open Insurance Brokerage for policies and reconciliation. |
| Emeka Idowu   | Product designer      | Risk surveyor      | Open an assigned task, log time and submit a travel expense.                                                                               |
| Maryam Yusuf  | Finance reviewer      | Finance reviewer   | Find the submitted expense, review it and check the financial reports.                                                                     |
| Nneka Adeyemi | Demo administrator    | Demo administrator | Create a team, review expenses and record a simulated manual receipt against an outstanding invoice.                                       |

Policy access follows the assigned broker. Choose **Insurance broker** to inspect the sample policies and reconciliation. The demo administrator cannot sign in to the host, change the reset interval, deactivate the demo, invite members or change access rights. The installation owner signs in separately using the staff form. Use a separate browser profile for a simultaneous owner session.

### Document previews and journals

Open a sample invoice, estimate, credit note, receipt, proposal or contract in the account that can read it. Public links open a client view within your current browser session. They stop working after a reset or when opened in another visitor’s session. Choose **Full Print View** where available, then print or choose **Save as PDF** in your browser. Customer statements, report print layouts and authorized insurance documents also support browser printing.

Use the staff or administrator account for **Accounting → Journals**. Review the bank deposit and supplier accrual drafts or open the posted petty cash transfer. Create a journal and choose Accounts Receivable to select a customer, or Accounts Payable to select a supplier. Review the difference, save the draft and post it to see the change in the general ledger. These are fictional ledger adjustments. Use the invoice workflow for customer payments.

### Sample records

Both scenarios cover six full calendar months plus the current month. They include six customers and contacts, six leads, five opportunities, two teams, four projects, twelve tasks and ten time entries. Explore 17 service invoices, 14 manual payments, three estimates, two credit notes, 15 expenses and a purchase order. Compare paid, partially paid, overdue and upcoming invoices. Find the monthly software costs and the submitted courier expense.

Open **Reminders** or **Calendar** to explore seven schedules across the four accounts. Tomi has a private client follow-up and shares a weekly review with Emeka and Nneka. Emeka has a private project task. Maryam sees a monthly subscription check and a courier expense review assigned by Nneka. Everyone sees a monthly event and a countdown to the Palm Court portal launch or the Coastline fleet renewal. Dates follow the visit in Lagos time. The samples send no external email.

In the insurance broker account, follow the ₦1,000,000 fleet premium to the ₦950,000 insurer remittance and the ₦50,000 commission transfer. Inspect the linked renewal and the two signed bank statements. The ₦640,000 clinic premium remains in the client account. Premiums stay separate from ordinary service invoices.

### What resets

The server creates a separate in-memory application for each visitor session. Tabs sharing one browser session see the same edits. Other browsers start with their own data. Staff continue using the real database. Visitors have limited staff permissions and an allowlist of local actions. Account security, uploads, message delivery, external integrations, payment processing, backup and server-side PDF generation are outside the demo. Some actions in shared screens can show an unavailable message.

At the deadline the server rejects requests to the expired copy. An open tab requests a fresh copy with the same selected role. A visitor returning after the 90-second refresh window can start again from sign-in. **Exit demo** discards the copy. An API restart also clears visitor sessions. The owner, staff, stored settings and host records survive all demo resets. A portable archive carries the workspace color but excludes demo access. An in-place restore retains the destination’s demo setting. A raw database dump includes it, so check access before exposing a restored server.

Each API process supports up to 24 concurrent copies. Admission is limited to six starts per minute per client address. Each copy accepts up to 250 edits of 16 KiB each. Configure the proxy to overwrite incoming client IP headers. Monitor memory and response times during campaigns. For a larger event, rehearse expected concurrency first.

## Choose colors

A staff member with workspace management permission can set **Settings → Appearance → Workspace color**. The color also applies on sign-in and in the client portal. Choose **My accent color** to override it, or **Use workspace color** to inherit future changes. Settings saves selections immediately. In staff and portal profiles, use **Save preferences** after previewing. **Device** follows the operating system, including changes while the page is open. Existing saved choices, including explicit Light and Indigo, remain in place. Document branding and avatar colors are independent.

## Acceptance checks

Run `pnpm build`, then `node apps/api/qa/demo.mjs` from the repository root with the QA Playwright dependencies installed. Set `CHROME_CHANNEL=chrome` for system Chrome. Run `bash apps/api/qa/insurance-baseline.sh` with Docker for the disposable PostgreSQL, document and recovery checks.

Before sharing the URL, open two browser profiles and edit a record in just one. Check that the other profile and owner cannot see it. After reset, verify the original names, amounts and task counts return. Confirm that the owner’s session, settings and any host records are unchanged. Rehearse permanent deactivation on a disposable install.

## Release checks for 1.10.0

On 16 December 2026 the Chrome walkthrough passed on desktop and at a 390-pixel viewport. It covered setup, color persistence, device changes, portal preferences, broker demo navigation and deactivation. The disposable PostgreSQL and PDF run passed all 53 tests across 14 files, including the two sample businesses, backup and recovery.

The code review covered session isolation, owner authorization, cross-origin requests, reset and revocation, archive settings, external services, broker grants, transfer approvals and report access. The tests exercise denials for managers, API keys and demo visitors. The production dependency audit reported no known vulnerabilities after the `semver` update. The automated Codex Security review could not resolve the local Git worktree and produced no report. Independent business, finance, compliance and provider reviews remain pending for live brokerage.

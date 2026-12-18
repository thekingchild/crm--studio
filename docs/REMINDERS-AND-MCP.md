# Reminders, subscriptions and personal connections

## Schedule a reminder

Open **Reminders → New reminder**. Type “Client sync tomorrow at 5pm” and press **Tab** to apply the suggestion. The shortcut understands today or tomorrow with a time. You can also set the date and time directly.

1. Choose Reminder, Event, Meeting or Countdown. Use **Notes & time zone** to add a location or agenda and choose the time zone of the event.
2. Pick **Once**, **Daily**, **Weekly**, **Monthly** or **Yearly**. An optional end date includes that day. A monthly series starting on 31 January uses the last day of February and returns to 31 March. The schedule follows local time through daylight saving changes.
3. Choose the audience, category and one or more alerts. For a lease renewal, select 90d, 30d, 15d, 7d and On time. Whole-day alerts use the event's local time. Leave at least one alert in the future.
4. Check **Email too** to request an email in addition to the in-app notification. Save the reminder.

Use **Upcoming** to see the next occurrence of each series, the calendar to open a particular day, or **Report** to list and export individual occurrences including repeats. Search by title, notes or person and filter by category and audience. The staff dashboard and workspace Calendar link back to the same reminder.

**Edit** changes the series. **Duplicate** starts a separate schedule. **Void** stops delivery and moves the series out of the calendar. **Unvoid** resumes future alerts. **Delete** permanently removes the series. Previously delivered notifications and emails cannot be recalled.

### Who can see and change reminders?

| Permission            | Scheduling audience                                                                    |
| --------------------- | -------------------------------------------------------------------------------------- |
| `reminders:personal`  | Just me                                                                                |
| `reminders:team`      | A team I belong to                                                                     |
| `reminders:assign`    | Another active staff member with reminder access, excluding the hidden workspace owner |
| `reminders:workspace` | Everyone in the workspace with reminder access                                         |

Owners and admins have all four permissions by default. Members start with personal reminders. Grant custom roles the permissions they need. Staff with at least one reminder permission can read reminders addressed to them. Only the author with the relevant permission can manage a series. Personal reminders stay private in the application, including from other administrators. Protect database and portable backups as sensitive data.

The worker checks for due reminders every minute. It checks active membership, the author's permissions and team membership at delivery time. Email also requires an enabled workspace provider and the recipient's **Profile → Notifications → Scheduled reminders** preference. Workspace delivery policy applies. If the worker was offline, it skips alerts more than a day old and coalesces missed alerts for a series. Workers claim each batch before sending to prevent duplicates. A crash during delivery can leave a partially delivered batch. Check worker health and API logs for `reminder_delivery_failed` if delivery is interrupted.

## Send a reminder webhook

Select events in the workspace webhook settings and enable **Send timing and status to workspace webhooks** on the reminder. Both choices are required. The events are `reminder.created`, `reminder.updated`, `reminder.due`, `reminder.voided`, `reminder.restored` and `reminder.deleted`. Disabling delivery stops further events, including the disabling edit.

Verify signatures against the original body and timestamp using the endpoint secret. Deduplicate replays by delivery event ID. A due payload carries the occurrence and scheduled alert times in UTC. Other events include the next alert when available. Routing metadata includes the reminder ID, revision, kind, audience type and state flags. The title, notes, recipient identifiers and subscription ID are omitted.

## Review upcoming subscriptions

Open **Reports → Subscriptions** with both `reports:read` and `invoices:read`. Start with the next 30 days, choose a different window, or clear the dates to include paused, suspended and ended subscriptions. Search by customer or plan, filter by status or currency, and click a column heading to change the sort order. **Export CSV** uses the visible rows and expresses amounts in integer minor units.

With personal reminder access, choose **Remind me** on a scheduled bill. Select the local time and alerts, then save. This creates one personal reminder per member and subscription. **Following** opens the linked reminder. The workspace checks the current billing date when reading the schedule and during the minute worker scan. Changing the time or advance notices preserves the link. Pausing or ending billing puts the reminder on hold. Voiding keeps it off until restored, and deleting stops following. Duplicates are independent reminders.

When using the reminder API or MCP, provide `subscriptionId` with personal audience and `repeat` set to `once`. Billing controls the date and the supplied local time stays in effect. Include the same subscription ID on edits. Set `webhook` to true only when the workspace endpoints should receive event metadata. Access to renewal alerts follows the current role and record restrictions.

Each row projects the next scheduled bill for one subscription, including a scheduled change effective by that date. It excludes independent recurring invoice schedules. Totals stay separate by currency and represent scheduled billing, not collected revenue.

## Connect an MCP client

1. Open **Profile → API keys & MCP** at `/profile/connections`. Copy the server URL, typically `https://crm.example.com/mcp`.
2. In a ChatGPT app, Claude custom connector or other client with remote Streamable HTTP and OAuth support, supply the URL and choose OAuth. Use the client’s own connection flow. For Codex CLI, substitute your own host below.

   ```sh
   codex mcp add crm-studio --url https://crm.example.com/mcp
   codex mcp login crm-studio
   ```

3. Sign in to CRM Studio. Check the account, workspace and callback origin before approving. Anyone can register a display name. Deny unexpected requests. A local client may use an HTTP loopback callback.
4. Try “Show my reminders for the next seven days” or “Set a monthly team planning meeting starting tomorrow at 09:00 Africa/Lagos and remind us 15 minutes before.” Use **Disconnect** on your profile to revoke the connection.

The server exposes OAuth metadata under `/.well-known/oauth-protected-resource/mcp` and `/.well-known/oauth-authorization-server`. Dynamic registration supports public clients and client secrets sent with Basic authentication or in the token request body. Authorization uses a single-use code, S256 PKCE and explicit consent. Access tokens work only on `/mcp` for up to one hour. Refresh tokens rotate on use. A connection expires after 90 days.

The client can use the available MCP tools with the permissions approved at connection time, limited by the staff member's current role and record access. Reconnect to approve added permissions. `list_reminders` returns visible schedules, revisions and eligible recipients. Use `create_reminder`, `edit_reminder`, `duplicate_reminder`, `void_reminder`, `unvoid_reminder` and `delete_reminder` for changes. Supply the current ID and revision when changing an existing schedule.

### Personal API keys

For scripts or bearer-token clients, create a named key in **Profile → API keys & MCP**. Select only required permissions and choose an expiry. Copy the key once into a secret manager. Pass it as an Authorization bearer token. Keep it out of prompts, source code and URLs. Revoke unused keys in your profile. To rotate a key, create and test a replacement before revoking the original.

### Hosting checks

Set `APP_URL` to the public HTTPS origin and serve the web, API, OAuth metadata and MCP endpoint on that origin. Forward `/.well-known/oauth-*`, `/api/` and `/mcp` to the API. Serve `/connect/mcp` through the SPA. Preserve Authorization and WWW-Authenticate headers. A request without credentials to `/mcp` should return 401 with the resource metadata URL. Check staff network restrictions and authenticator enrollment if the client cannot connect. A hosted client may originate requests from a different network than the staff member.

Use the [upgrade runbook](OPERATIONS.md#upgrading-from-v1101-to-v1110) before deploying. Portable backups include reminder schedules. Reconnect clients after a portable restore.

# CRM Studio — Operations, Installation, Backup & Disaster Recovery Runbook

This runbook covers production installation, upgrades, automated/manual backups, server-to-server migrations, and disaster recovery for **CRM Studio**.

---

## Upgrading from v1.12.0 to v1.13.0

1. Verify the database and uploads backup. Apply migration `0068` with the startup migrator or `pnpm db:migrate`. It creates the media tables and grants media read, write and publish permissions to owner, admin and member system roles. Review those grants before opening access.
2. Deploy matching web, worker and API builds. Verify version `1.13.0` at `/api/v1/meta`, configure the public HTTPS origin and keep storage private. Set the workspace cap under **Media library → Storage limit**.
3. Test a private image, a team document and a public URL. Revoke the URL and verify it returns 404. Follow the [media backup guidance](MEDIA.md#administration) for recovery and storage sizing. Portable restore removes public links.
4. For rollback, retain newly uploaded objects and restore the verified database, uploads and matching previous builds together.

## Upgrading from v1.11.3 to v1.12.0

1. Pause writes and workers. Verify the database dump, uploads and portable archive and keep your encryption keys. Apply migration `0067` with the API startup migrator or `pnpm db:migrate`. It preserves existing customer group links and adds additional memberships and campaign lists.
2. Deploy the matching API, worker and web builds. Verify readiness and version `1.12.0` at `/api/v1/meta`. Check the group filter and campaign audience preview in a test workspace. Saved lists copy their filters into the campaign, so deleting a list leaves existing drafts intact.
3. Review existing ticket automations before restarting workers. Immediate rules now receive IMAP events and public customer replies. To restrict creation acknowledgements to IMAP, set **Fetched via IMAP** to **Yes**. The two new presets are opt-in. Check for duplicate rules, use simulation, then test with a controlled mailbox. Verify sender and department reply-to settings. Backfills skip acknowledgements.
4. For rollback, preserve new records for reconciliation and restore the verified backup and previous application versions together.

## Upgrading from v1.11.2 to v1.11.3

1. Pause writes and workers. Verify the workspace backup, PostgreSQL dump and uploads, and retain encryption and signing keys. Apply migration `0066` with the API startup migrator or `pnpm db:migrate`. It adds optional journal fields and a unique index for manual vouchers within a workspace. Existing drafts retain their previous posting rules.
2. Deploy matching API, worker and web builds. Verify `/health/ready` and version `1.11.3` at `/api/v1/meta`. Review **Settings → Numbering & PDF → Document Numbering → Journal Entries**. The default series uses the posting year and resets yearly. Backdated entries do not rewind the active counter.
3. Check `accounting:read`, `accounting:draft` and `accounting:post` separately. Selecting a customer also requires `customers:read`. Selecting a supplier requires `expenses:read`. Ledger readers can see the selected party name and ID. In a test workspace, save a balanced draft, post it, check the ledger and reverse it. Confirm that both lines reverse under the same party where applicable. Manual adjustments do not allocate payments, change invoice balances or update bill aging.
4. Start a new demo session to load the refreshed records. Test the client view and full print view in the same browser. For rollback, preserve any new postings for reconciliation and restore the verified backup with the matching previous application version.

## Upgrading from v1.11.1 to v1.11.2

1. Pause writes and workers. Verify the database dump, uploaded files and portable archive. Retain encryption and signing keys. Run migration `0065` once with the API startup migrator or `pnpm db:migrate`. It adds nullable document routing, linked reminders and the document activity table. Existing postings stay intact.
2. Deploy matching API, worker and web builds. Check `/health/ready` and version `1.11.2` at `/api/v1/meta`. Prior to reopening writes, check a draft invoice, expense and chart in a test workspace. Verify that a default and custom posting reach the intended general ledger accounts, leaving tax and cash movements separate.
3. Review accounting rights. Choosing a posting account requires the normal document write access, `accounting:read` and either `accounting:post` or `accounting:accounts`. Only active, unreserved posting accounts of the appropriate class in the base currency qualify. Make corrections through the existing revision or reversal process.
4. Check **Reports → Subscriptions** and the reminder worker. Confirm the selected webhook events and test redacted payloads on an internal endpoint. Existing reminders have webhook delivery disabled. Refresh both demos before checking their new sample records.
5. For rollback, stop writes and workers, preserve post-upgrade activity for reconciliation, and restore the verified pre-upgrade backup and matching application version together. Older workers cannot safely process new posting overrides or linked reminders.

## Upgrading from v1.11.0 to v1.11.1

1. Verify backups and deploy the matching web, API and worker versions. This patch adds no database migrations. Confirm readiness at `/health/ready` and version `1.11.1` at `/api/v1/meta`.
2. Sign in as the owner and open **Members & Teams**. Enter a whole number in **Member limit** and save. Leave it blank for unlimited members, the default. Zero closes admission when there are no active or invited teammates. The limit cannot be lower than current usage.
3. Active staff and pending invitations each use one place. The owner, client portal contacts and suspended accounts are excluded. At capacity, suspend or remove a teammate, or raise the limit before adding or restoring another. Allow enough places before importing active Perfex staff or enabling Google signup. Existing users can still sign in.
4. On a demo installation start a fresh visit and check [sample reminders](DEMO-AND-APPEARANCE.md#sample-records). Rolling back to v1.11.0 disables limit enforcement.

## Upgrading from v1.10.1 to v1.11.0

1. Pause writes and workers. Verify a PostgreSQL dump, uploaded files and a portable archive. Retain the original encryption, audit and session secrets. Inventory integrations and replace any API keys without an active staff creator. Keys now require current role access, permitted networks and required authenticator enrollment.
2. Deploy the matching web, API and worker release. Run migration `0064` with the API startup migrator or `pnpm db:migrate` before starting workers. This adds reminder schedules and OAuth grants and updates built-in owner, admin and member permissions. Review custom roles separately.
3. Check `/health/ready` and confirm `/api/v1/meta` reports `1.11.0`. Set `APP_URL` to the public HTTPS origin. Update external proxies for the [OAuth routes](REMINDERS-AND-MCP.md#hosting-checks). Verify sign-in, connection approval and revocation using a limited staff account.
4. Check the installed app icon and subscription schedule. Schedule a personal alert a few minutes ahead and verify the inbox and, if enabled, email delivery. Confirm Redis and the billing worker are processing the minute schedule.
5. For rollback, pause writes and workers again. Preserve later activity for reconciliation. Restore the matching pre-upgrade database, files, secrets and images on an isolated target. Verify balances and staff access before moving traffic back.

## Upgrading from v1.10.0 to v1.10.1

1. Verify your backups and retain the original keys. Let demo visitors know that restarting the API ends their temporary sessions.
2. Deploy the web, API and worker from the same v1.10.1 tag. This patch adds no database migrations or configuration keys. Existing installations keep their demo setting and reset interval.
3. Check `/health/ready` and confirm `/api/v1/meta` reports `1.10.1`. On a demo installation, use a private browser window to [switch sample accounts](DEMO-AND-APPEARANCE.md#try-different-accounts) and verify the countdown continues. On a private installation, verify the sign-in page still has no demo option.
4. If needed, roll back all three services together to v1.10.0. No schema downgrade is needed for this patch.

## Upgrading from v1.9.0 to v1.10.0

1. Pause writes and workers. Verify a database dump, uploaded files, portable archive and the original encryption and audit keys. Rehearse recovery on an isolated host.
2. Deploy matching web, API and worker images from v1.10.0. Apply migrations `0055` through `0063` before starting workers. Keep [live brokerage activation on hold](INSURANCE-REHEARSAL.md).
3. Check `/health/ready` and the version from `/api/v1/meta`. Reconcile existing invoices and accounts. Verify sign-in and portal colors. Upgrades retain saved preferences and keep demo mode off. See [prospect hosting and reset controls](DEMO-AND-APPEARANCE.md) for a separate new installation.
4. For rollback, keep writes paused and restore the matching pre-upgrade database, files, keys and images on an isolated target. Verify balances and account access before redirecting traffic. Preserve later activity for reconciliation.

## Upgrading to v1.7.0

1. Pause scheduled billing, outbound delivery, and writes. Verify a PostgreSQL dump and a portable archive with uploads. Preserve the current `ENCRYPTION_KEY`, migration passphrase, and any existing audit signing key outside the database.
2. Review the [audit signing configuration](#security-audit-and-recovery) before first use. Keep `PAYSTACK_RENEWALS=false`. Check [staff sign-in recovery](#staff-sign-in-policy-and-recovery) before enabling network or authenticator requirements.
3. Upgrade the web, API, and worker from the same tag. Rebuild the API image for [local document extraction](#invoice-and-receipt-extraction). With the old workers stopped, apply migrations `0027` through `0054` from v1.6.0. Use the API's automatic migration on startup or run `pnpm db:migrate` before starting the services.
4. Verify `/health/ready` and confirm `/api/v1/meta` reports `1.7.0`. Check staff and portal access, save an audit checkpoint, reconcile account balances, and review outstanding invoices and [renewal holds](#deploy-renewal-recovery) before resuming scheduled work.
5. If rollback is necessary, stop writes and workers, preserve the upgraded data and audit history, and restore the verified pre-upgrade database and uploads in isolation with the matching application version and keys. Reconcile payments and deliveries since the backup before returning to service.

## Upgrading to v1.6.0

1. Verify a PostgreSQL backup and a portable workspace archive before upgrading. Safeguard the current `ENCRYPTION_KEY` and any migration passphrase.
2. Upgrade the API, web, and worker together. Apply pending PostgreSQL migrations through `0026`, then check `/health/ready` and confirm `/api/v1/meta` reports `1.6.0`.
3. Reconcile opening balances and review accounting permissions before posting new financial activity. Confirm gateway credentials and WhatsApp mappings before enabling delivery. See the [accounting cutover](#accounting-cutover-and-perfex-imports).
4. Confirm invoice email subjects and PDF attachments with a test recipient. Confirm that each approved WhatsApp document button opens the intended document for an opted-in contact.

Hosted S3 staging remains unverified. Follow the [backup procedures](#3-backup-strategies) to test your destination, restore into a disposable installation, and verify retention before relying on hosted backups.

Flutterwave refund initiation and reconciliation passed with processor-response fixtures. The sandbox rejected refund requests. If a refund is pending or its response is uncertain, reconcile it against the processor before submitting another request.

## Upgrading to v1.5.0

1. Create and verify a database backup. Keep the current `ENCRYPTION_KEY` and include uploaded files and encrypted secrets in a portable backup if you plan to move servers.
2. Upgrade the API, web, and worker together. Apply the repository’s pending PostgreSQL migrations before exposing the new API and worker.
3. Check `/health/ready`, then verify report drill-downs, helpdesk intake, and local outbound delivery with test recipients before enabling automatic notifications.
4. Keep the existing Chatwoot callback. CRM Studio sends through the configured WhatsApp API, and delivery receipts remain optional. Confirm each contact’s destination and consent in CRM Studio before enabling automatic WhatsApp ticket acknowledgments.

If a saved IMAP connection changes host, port, username, or TLS mode, enter the mailbox password again. Review staff roles for workspace mailbox management and the separate invoice, proposal, and contract send permissions.

## 1. Fresh Production Installation

### Option A: Docker Compose (VPS / Bare Metal)

```bash
git clone <repo-url> crm-studio
cd crm-studio
cp .env.example .env
```

Edit `.env` and set production secrets:

```bash
# Generate cryptographically strong 64-char hex secrets:
openssl rand -hex 32   # -> SESSION_SECRET
openssl rand -hex 32   # -> ENCRYPTION_KEY
openssl rand -base64 24 # -> POSTGRES_PASSWORD
```

Set `APP_URL=https://crm.yourdomain.com` and launch the stack:

```bash
docker compose -f deploy/docker-compose.yml up -d --build
```

Verify health:

```bash
curl -fsS http://localhost:8080/health/live
curl -fsS http://localhost:8080/health/ready
```

Open `https://crm.yourdomain.com` in your browser to complete the **First-Run Setup Wizard** (or click **Restore from Backup Archive** to hydrate from an existing deployment).

### Option B: Coolify

1. Create a **Docker Compose** resource pointing to this repository with Compose path `deploy/docker-compose.yml`.
2. Attach your HTTPS domain to the `web` service on port `80` (do NOT expose `api`, `postgres`, `redis`, or `gotenberg`).
3. Configure `APP_URL`, `POSTGRES_PASSWORD`, `SESSION_SECRET`, and `ENCRYPTION_KEY`.
4. Deploy and check `https://crm.yourdomain.com/health/ready`.

### Option C: Easypanel

1. Import `deploy/easypanel-template.json` or create a Compose app from `deploy/docker-compose.yml`.
2. Expose only `web` (port `80`) behind Easypanel's automatic TLS proxy.
3. Configure secrets and deploy.

---

## 2. Upgrading CRM Studio Safely

Always take a backup **before** pulling a new release:

```bash
# 1. Trigger a verified PostgreSQL backup (or trigger an in-app backup in Settings → Backup & Restore)
docker compose -f deploy/docker-compose.yml exec -T postgres \
  pg_dump -U "${POSTGRES_USER:-crmstudio}" -d "${POSTGRES_DB:-crmstudio}" --format=custom --compress=9 \
  > "./backups/pre_upgrade_$(date -u +%Y%m%d_%H%M%S).dump"

# 2. Pull the release tag
git fetch --tags
git checkout v1.7.0

# 3. Rebuild & restart services (AUTO_MIGRATE=true applies Drizzle migrations automatically on API boot)
docker compose -f deploy/docker-compose.yml up -d --build

# 4. Verify readiness
curl -fsS https://crm.yourdomain.com/health/ready
```

---

## 3. Backup Strategies

### Strategy 1: In-App Full Workspace Backups (Recommended for Portability & Cloud Independence)

- Go to **Settings → Backup & Restore**.
- Enable **Scheduled Backups** (`daily`, `weekly`, or `monthly`), set retention (`retentionCount` & `retentionDays`), enable **Include Uploaded Files** and **Include Encrypted Secrets**, and set a **Migration Passphrase** (stored encrypted; keep a copy in your password manager!).
- Archives are `.json.gz` bundles containing all workspace tables, uploaded files, and AES-256-GCM passphrase-wrapped secrets with SHA-256 checksum verification.
- Can be restored onto **any** CRM Studio server regardless of `ENCRYPTION_KEY` differences!

### Store portable archives off-site

Sign in as the workspace owner and open **Settings → Backup & Restore → Scheduler & Retention → Configure S3**. Setup works without backup environment variables or an API restart. The separate upload driver and PostgreSQL dump job keep their own settings.

1. Create a private bucket with encryption at rest. Restrict its key pair to object write, read and delete under `<prefix>/backups/<workspace-id>/`, including the `.probes/` folder.
2. Choose **New workspace connection**. Enter the bucket name, region, folder prefix and both keys. For AWS S3, leave the endpoint blank. For a compatible service, supply its public HTTPS origin without a path or query string. Choose virtual hosted or path style as required by the provider.
3. Select **Test connection**. The server writes, reads, compares and deletes a temporary object. Select **Activate S3** within ten minutes. Changes to the draft require a new test. Activation selects S3 for both manual and scheduled backups. Save any separate schedule edits with **Save Scheduler & Retention Settings**.
4. Create a full backup. In **Restore / Migrate**, validate the stored archive with its migration passphrase. A failed S3 write leaves the configured destination in place. Pause the schedule or explicitly select another destination if needed.

**Rotate workspace keys for the same bucket and folder**

1. Issue a dedicated replacement pair at the provider. Leave the original pair valid. Reopen the current connection, keep the endpoint, bucket and prefix, and enter both replacement values. Leaving both fields empty reuses the saved pair.
2. Select **Test connection** and **Activate S3**. Failed tests preserve the current pair. After activation, CRM Studio retains one encrypted fallback for that destination. Wait for running backups to finish before switching.
3. Create a backup and validate access to an older archive. The temporary object test cannot establish access to historical objects. If needed, choose **Roll back keys**. Choose **Restore replacement** to switch forward again. Each switch tests the selected keys before saving.
4. After verification, choose **Retire previous keys** or, following rollback, **Retire replacement**. This tests the retained pair and removes the fallback from this connection. Finish this step before another rotation. **Revoke unused keys at the storage provider separately** after checking any other connections that use them. Old database dumps can contain encrypted keys.

Changing the endpoint, bucket or folder selects a separate destination. Keep the original destination accessible for historic downloads and pruning. Select a previous connection, test it and activate it to switch back. Restoring an older archive in place preserves the receiving installation’s connection history.

**Recovery**. Keep the key pair, provider details, migration passphrase and server encryption key in a separate secure location. Portable archives exclude S3 credentials even when encrypted secrets are included. After server loss, retrieve the archive directly from the bucket and use the initial Setup screen. Reconnect S3 and validate a new backup. A PostgreSQL dump retains encrypted connections and requires the original `ENCRYPTION_KEY`.

**Compatibility**. Existing `BACKUP_S3_*` deployment settings remain the default until an owner activates a workspace connection. Choose **Deployment S3 defaults** to test and return to that setup explicitly. Existing private endpoints require an exact operator-approved `BACKUP_S3_ENDPOINT` and path style. HTTP requires explicit `BACKUP_S3_ALLOW_HTTP=true` on an isolated network. Normal workspace setup accepts public HTTPS endpoints on the standard port.

Application retention prunes the oldest completed objects above the configured count or age and keeps the newest verified archive. A failed object deletion stays in the catalog for retry. For a versioned bucket, configure an appropriate lifecycle for noncurrent versions and delete markers. Keep the original destination configuration available when changing buckets or prefixes so earlier runs can still be located. The PostgreSQL dump bucket and its lifecycle are configured independently.

### Diagnose a backup failure

On **Settings → Backup & Restore**, compare **Last verified backup** with **Retained**. Verification records the last successful byte-for-byte read after writing. The retained count and size come from completed catalog entries. Check the archive again in **Restore / Migrate** before recovery. Older runs can predate verification tracking. A failed attempt may appear even when the catalog is empty.

- **Missing attachment** — Recover the missing upload or payment proof from storage. Check that the API can read it. Omitting files produces an incomplete recovery set.
- **Storage unavailable** — Check the saved destination, mount space and credentials. If a saved S3 bucket is missing, reconnect it or explicitly select a different destination. You can pause scheduling while retaining the selection.
- **Verification failed** — Check read access and object integrity. Failed runs do not qualify as retained backups.
- **Retry backup** creates a new manual snapshot with the displayed options and the saved destination. Re-enter a one-time migration passphrase. An outdated retry returns HTTP 409. Refresh before trying again.
- **Retry retention** attempts pending deletions and applies the current retention policy. Check delete permissions and the newest readable replacement first. Retrying retention does not create a snapshot.

### Check service health

Open **Settings → System health** using a staff session with `workspace:manage`. **Refresh** checks PostgreSQL, Redis, Gotenberg and deployment file storage, with a three-second limit per check. Use the separate S3 test for a dedicated backup destination. The public readiness endpoints keep their existing service names and HTTP statuses, with generic errors.

The worker publishes to the deployment Redis instance every 30 seconds. A heartbeat older than 90 seconds is stale. If it is absent, check that the updated worker runs against the same Redis database as the API. The heartbeat is deployment-wide and does not verify individual queues. Email shows the workspace's last recorded successful send. A timestamp older than 24 hours can mean there has been no traffic. Refresh never sends mail. Use an external uptime monitor for complete service outages.

### Confirm payment gateways after upgrade

A workspace owner must re-enter the Paystack or Flutterwave secret key from the provider dashboard and save the gateway before using its stored configuration after upgrade. Re-enter any provider webhook secret the workspace uses. Existing payment and refund records remain available while the gateway awaits confirmation.

Payments apply the invoice principal, show the customer’s total charge and fee, and post the fee borne by the merchant to the ledger. A verified full refund that includes a returned customer fee reopens only the invoice principal.

### Strategy 2: Automated PostgreSQL Sidecar + Volume Backups (Recommended for Infrastructure DR)

Enable the `backups` Compose profile:

```bash
docker compose -f deploy/docker-compose.yml --profile backups up -d
```

- Runs `deploy/scripts/backup-postgres.sh` daily at `03:00 UTC`.
- Produces PostgreSQL custom-format archives (`crmstudio_YYYYMMDD_HHMMSS.dump`) in the `pg_backups` volume.
- Verifies archive integrity via `pg_restore --list` before pruning archives older than `BACKUP_RETENTION_DAYS` (default `14`).
- If `S3_BACKUP_BUCKET` (plus `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`) is configured and `aws` CLI is present, automatically uploads an off-site copy to `s3://<bucket>/postgres/<filename>`.

### Backing Up Uploaded Files (`STORAGE_DRIVER=local`)

If using local storage instead of S3/R2, archive the `uploads_data` volume alongside DB dumps:

```bash
docker run --rm \
  -v crm-studio_uploads_data:/source:ro \
  -v "$(pwd)/backups":/dest \
  alpine tar czf "/dest/uploads_$(date -u +%Y%m%d_%H%M%S).tar.gz" -C /source .
```

For zero-maintenance file durability, set `STORAGE_DRIVER=s3` with Cloudflare R2 or AWS S3.

---

## 4. Restore & Server-to-Server Migration Procedures

### Scenario A: Restore onto a Brand-New CRM Studio Server (Portable Archive)

1. Provision the new server with `docker compose -f deploy/docker-compose.yml up -d --build` (do **not** complete the normal setup wizard).
2. Open the new instance in your browser (or call `POST /api/v1/auth/setup/restore/validate` and `POST /api/v1/auth/setup/restore`).
3. Upload the `.json.gz` archive and provide the **Migration Passphrase**.
4. CRM Studio validates the checksum & schema, restores all workspace records and files, re-encrypts secrets under the new server's `ENCRYPTION_KEY`, and activates your existing accounts immediately.

### Scenario B: Restore an Existing Workspace In-Place (Portable Archive)

1. Sign in as Workspace Owner (or a role with `backups:manage`).
2. Go to **Settings → Backup & Restore → Restore Archive**.
3. Upload the archive → click **Validate Archive** → confirm restore.

### Scenario C: Full PostgreSQL Disaster Recovery (`.dump` or `.sql.gz`)

> **Important**: Ensure `.env` on the recovery host contains the **exact original `ENCRYPTION_KEY`** so encrypted gateway keys, SMTP credentials, TOTP secrets, and customer vault items remain decryptable.

```bash
# 1. Stop API and Worker so no active connections conflict with pg_restore --clean
docker compose -f deploy/docker-compose.yml stop api worker

# 2. Restore atomically inside a single transaction
DATABASE_URL="postgresql://crmstudio:${POSTGRES_PASSWORD}@localhost:5432/crmstudio" \
  ./deploy/scripts/restore-postgres.sh ./backups/crmstudio_20261208_030000.dump

# 3. (If using local uploads) Restore uploads_data volume
docker run --rm \
  -v crm-studio_uploads_data:/dest \
  -v "$(pwd)/backups":/source:ro \
  alpine sh -c "rm -rf /dest/* && tar xzf /source/uploads_20261208_030000.tar.gz -C /dest"

# 4. Restart API and Worker
docker compose -f deploy/docker-compose.yml start api worker

# 5. Verify full readiness
curl -fsS http://localhost:8080/health/ready
```

---

## 5. Troubleshooting Checklist

| Symptom                                      | Likely Cause                                            | Resolution                                                                                          |
| -------------------------------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `/health/ready` returns `503`                | Postgres, Redis, Gotenberg, or Storage unreachable      | Inspect JSON `services` object returned by `/health/ready` to identify the exact failing dependency |
| `CSRF_ORIGIN_MISMATCH` (`403`) on login/POST | `APP_URL` does not match browser origin (`https://...`) | Set `APP_URL` to exact public HTTPS URL (no trailing slash) and restart `api`                       |
| PDF generation fails or times out            | `gotenberg` container stopped or OOM                    | Check `docker compose logs gotenberg`; ensure >= 512MB RAM available to Gotenberg                   |
| Decryption error after DB restore            | `ENCRYPTION_KEY` changed between old and new server     | Restore original `ENCRYPTION_KEY` OR re-export using a portable backup with Migration Passphrase    |
| Emails/Webhooks stuck in `queued`            | `worker` container not running or Redis memory evicted  | Check `docker compose logs worker`; verify Redis has `--maxmemory-policy noeviction`                |
| Google OAuth callback error                  | Redirect URI mismatch                                   | Copy exact callback URL from **Settings → Google, Turnstile & Clients** into Google Cloud Console   |

## Insurance brokerage setup

Back up the workspace and preserve `ENCRYPTION_KEY`. Apply migrations `0055_cuddly_tyger_tiger`, `0056_eager_dormammu`, `0057_milky_war_machine`, `0058_daffy_iron_monger`, `0059_simple_sersi`, `0060_worried_nick_fury`, `0061_numerous_marvel_apes`, `0062_romantic_lifeguard` and `0063_first_gwen_stacy` before starting matching API, web and worker builds. An installation without brokerage history starts with the module off. Use synthetic data. Live activation remains blocked. Follow the [adoption and recovery guide](INSURANCE-REHEARSAL.md) for the opening preview, staff responsibilities, first policy, routine checks and rollback. Record the witnessed review and dated [rule approvals](roadmap/phase-seven-checks.md#rules-to-confirm-before-live-use) before reconsidering live use.

1. An owner opens **Settings → Business Modules → Insurance Brokerage** at `/settings/modules` and chooses **Start setup**. Under **Banks**, enter the bank names and last four digits only. Choose **Load office accounts** if necessary. This initialises the ordinary accounting chart on first use. Choose an existing eligible NGN Office Bank and save the draft.
2. Choose **Preview mappings**. Resolve number conflicts and any match between the Client Bank and a payment channel. Choose **Set up separate books** once the preview is correct. This reserves a private register and creates or reuses four protected office controls. The office payment routes remain unchanged. Draft saves and previews do not create accounts.
3. Check the actual bank mandates, NGN currency, statements and routing separately for both accounts. Enter a distinct private evidence reference for each and choose **Confirm verification**. The application compares normalised names and last four digits. Only a person with the bank records can verify the destination. Once the Client Bank is verified, the owner enters the account holder and ten-digit NGN account number in **Client Bank payment instructions**. Check every digit against the mandate. The suffix must match the locked selection. No gateway or bank is contacted.
4. Grant individual staff access under **Staff**. Editing setup, downloading a synthetic preview and reading history are separate rights. Choose distinct requesters and reviewers. Review grants after role changes. Restricted CRM roles remain outside setup. Save to apply a revocation. Reload a conflicting draft before continuing.
5. To correct a locked selection before posting, **Cancel setup** and start again. Cancellation clears the draft, verification and grants. It retains insurer records, history and the protected office controls for reuse. Posted client funds prevent cancellation. Preserve both books and pending deliveries when rolling back. Keep a compatible build, stop writers and restore a verified pre-upgrade copy in isolation before any downgrade. The brokerage worker skips setup and off workspaces.
6. Include secrets in portable backups to retain drafts, grants, bank evidence, insurer agreements, policies, debit notes, bank proof references, receipts, notice logs, commission rule versions and entitlement evidence. A stripped archive preserves allocated numbers but cannot reproduce the documents. Preserve the original key or use a Migration Passphrase when changing keys. Secrets-excluded exports still contain financial history. Restrict access accordingly. After restoring, reconcile both books, review assignments, check the bank mappings and account for pending deliveries before resuming work.

### Policy and debit note rehearsal

Open **Insurance Brokerage → Insurers** at `/brokerage`. A manager can register the insurer and authorised recipients. Record a class agreement with its effective date, agreed commission, reviewed class limit and supporting terms. Use a new version for a change. A later version for the same date takes precedence for new placements. A beneficiary entered here is private and does not authorise a transfer.

Choose **New policy** with an existing active NGN customer, insurer and class. Enter risk information, inception, expiry, premium due date and gross premium. Check the selected agreement. Record both authority and reason for a rate change within the limit. Setup permits unnumbered previews only. Use example data. The preview omits payment instructions and leaves the register unchanged.

In an active test fixture, grant **Read policies** and the relevant **Place policies** or **Prepare client documents** permissions. Staff see their assigned customers. Save the placement and issue from the premium register. Keep the temporary reference when linking the insurer's number. Use **Edit draft** before issuing, numbering or recording delivery or cover. For a replacement, follow the [correction review](#correction-and-return-premium-rehearsal). If rendering fails, download the same number again. Keep the insurer-issued file in controlled storage. Log its reference and actual issue time, client delivery and risk disclosure separately. These entries send no messages, confirm no cover and post no money.

Before rolling back, stop writes, retain a full encrypted archive and reconcile every issued number and replacement against a compatible restore. There are no new delivery jobs to drain. See the [disposable recovery checks](roadmap/phase-seven-checks.md#ins04--insurers-and-policy-debit-notes).

### Premium receipt and insurer notice rehearsal

Use an active disposable fixture only. Staff need **Read policies** and the relevant individual grants. Keep originals in controlled storage and enter private references for proof and delivery evidence.

1. Open an issued placement and choose **Record payment proof**. Staff with **Prepare client documents** or **Verify receipts** enter the bank reference, amount, actual receipt time in their local time zone, bank value date and proof reference. Supply known cover dates and the example holiday list. Review the saved inputs before confirming. The notice clock starts at actual receipt, even while proof is pending.
2. With **Verify receipts**, check the Client Bank statement against the proof and enter a separate statement reference. Choose **Confirm Client Bank value** once. Check existing proofs before retrying a repeated reference. Record unidentified payments under **Receipts and notices → Record unmatched deposit** and verify there. When the correct debit note exists, match the deposit once. Excess stays restricted for review.
3. With **Prepare client documents**, download the numbered receipt for the client. With **Notify insurers**, review the separate credit note and written notice, select an authorised recipient and confirm review. Download the reviewed PDF. Record actual dispatch and its outcome separately. Check evidence before retrying a failed delivery. A render failure only requires another download.
4. Monitor **Receipts and notices** for missed deadlines, failures, restricted funds and the earlier of both provisional remittance dates. Alerts appear in the register. No background message or payment is sent. Keep a separate record of the insurer's original and delivery to the client on the placement. Neither document proves cover.

Before downgrading, stop writes and preserve the encrypted archive and the referenced files. Check every allocated number, unmatched deposit, restriction, pending notice and Client Bank total against a compatible restore. Earlier builds cannot interpret unmatched entries. See [recovery checks](roadmap/phase-seven-checks.md#ins05--premium-receipts-and-insurer-notices).

### Commission and tax rehearsal

Use synthetic records in an active disposable fixture. Live activation remains blocked. In addition to **Read policies**, grant the accountant **Recognise commission** and a different member **Review commission rules**. The accountant needs accounting read and posting rights. The reviewer needs accounting read rights. Staff see only their authorised placements.

1. Open **Insurance Brokerage → Commission review**. Propose a rule from today or later with an expiry, the authority for deductions, the rounding method, VAT treatment, withholding rate and annual levy base and rate. Enter zero rates explicitly when appropriate. The separate reviewer checks the proposal and records an approval or rejection with evidence. A missing or expired rule pauses recognition. Review the exceptions for any version expiring within 30 days.
2. Record verified receipts and delivery of risk information on the placement. Full payment is required unless the original agreement explicitly allows pro rata commission. Place disputed amounts on hold and record the resolution separately. Insurer remittance remains a separate obligation.
3. Enter placement confirmation and evidence of entitlement under the saved agreement. Supply the payer and certificate reference for a nonzero withholding amount. Choose **Preview commission** and check the amount to retain, separate VAT, tax recoverable, levy and insurer balance. Only the authorised exclusive VAT treatment increases the deduction by VAT. Check the current workspace posting date before choosing **Post both books**. A changed preview requires a fresh review.
4. Match the journal voucher to the policy entry. Reconcile the annual schedule by rule and calendar year for the visible placements. The rehearsal uses income before VAT as the withholding base and rounds the levy by policy, year and rule. Any separately billed VAT has a distinct line on the commission receivable control. The schedule initiates no payment. See the [transfer rehearsal](#insurer-and-office-transfer-rehearsal) for reservations and bank settlement.

For rollback, stop writers and preserve a full portable backup with its key or Migration Passphrase. Keep the original evidence files. No commission worker needs draining. On a compatible isolated restore check rule approvals, holds, each linked journal and certificate, available balances and the levy schedule before resuming. Earlier builds cannot validate the new journal breakdowns. See [recovery checks](roadmap/phase-seven-checks.md#ins06--commission-and-reviewed-tax-rules).

### Insurer and office transfer rehearsal

Use synthetic data in the isolated active fixture. Run `bash apps/api/qa/insurance-baseline.sh` for the [PostgreSQL and document checks](roadmap/phase-seven-checks.md#ins07--insurer-and-office-transfers). Leave live activation disabled.

1. Give the requester, an independent reviewer and the staff member recording bank outcomes the read grant and their respective request, approve and settle grants. Check customer assignments for every policy in a group. A manager can save or update private insurer bank details under **Insurers**. Verify any beneficiary change independently and record the reason.
2. Under **Insurance Brokerage → Transfers**, choose **Remit to insurer** or **Transfer earned commission**. Check the prefilled amount and edit it for a partial payment. Group only policies for the same insurer. Remit the full eligible balance when commission is unearned or disputed. Unapplied money remains restricted.
3. Choose **Preview payment**. Check the masked source, beneficiary, deductions, tax amounts and remainder for each allocation. Choose **Request approval**. A different reviewer records a decision and reason. The reservation lasts 24 hours from the request, including time spent awaiting a decision. Rejection releases it immediately. If approved details change, check the bank before requesting a replacement.
4. Record the actual bank outcome. A confirmed payment needs the amount, value date, reference and Client Bank evidence. An office transfer also needs separate credit evidence. For an ambiguous result or one-sided clearance, record **Pending investigation** before the reservation expires. Preserve both statements and the outstanding difference. The reservation then has no expiry. Resolve with verified payment evidence or confirmation of no debit. If a changed approval or closed period prevents matching an actual movement, retain the investigation and escalate for correction. Never repeat a payment to resolve a recording error.
5. After confirmation, download the remittance advice from **Payment history** with the settle or notify grant. Check the actual bank date, reference and allocations. Retrying a document only renders the original advice. For an office transfer, verify the reduction of commission receivable against Office Bank. Review any disputed commission returned to an insurer separately before correcting earnings.

For rollback, stop writers, save both bank statements and preserve the full encrypted backup with its key or Migration Passphrase. Use a compatible build that understands grouped movements. Restore in isolation and reconcile approvals, unresolved reservations, reference identities, every allocation, both books and advice numbers before resuming. Retain new bank evidence since the backup. A stripped archive cannot recover private details or resolve investigations.

### Correction and return-premium rehearsal

Use the isolated brokerage fixture with synthetic policies and bank records. Run `bash apps/api/qa/insurance-baseline.sh` to repeat the [INS08 checks](roadmap/phase-seven-checks.md#ins08--corrections-and-returned-premiums).

1. Open **Insurance Brokerage → Returns and corrections** and select an issued policy. Staff need read access and assignment to that customer. Give the proposer the correction grant and an independent reviewer the approval grant. Replacing a debit note also requires document access. Keep the original number, date and file.
2. For a mistaken posting, check the bank and resolve dependent payment requests and reconciliation matches first. Work backwards from the latest effective posting. Escalate grouped payments and allocations of unidentified deposits for separate review. A reversal records an accounting correction and leaves the original evidence in place. Use an open date on or after the latest posting. Never reopen a period just to backdate a correction.
3. For cancellation, enter the insurer-agreed return against the allocated premium. Before any receipt the amount is zero. Check the retained balance, tax credits, insurer recovery and office clawback. Give the reason and evidence for review. A different reviewer must approve or reject the proposal. Other movements against the policy stay on hold while the case is open.
4. With the settle grant, record each cleared recovery using its actual value date, unique bank reference and Client Bank evidence. For the office clawback include separate Office Bank debit evidence. Never use a different policy's funds. When fully funded, a requester verifies the client's mandate and submits the refund instructions for independent approval.
5. Record the exact bank debit once. If the outcome is uncertain, retain the reservation and investigate before any further action. Evidence of no debit allows a fresh request. Check the history, remaining allocations, both books and original tax certificates. The application records bank activity only.

For rollback, stop writers, retain bank evidence and save a full encrypted backup with its key or Migration Passphrase. Restore in isolation on a build that understands correction history. Reconcile the original and compensating entries, replacements, outstanding recoveries, approvals and uncertain refunds before resuming. Preserve bank activity since the backup and never repeat a payment to recreate evidence.

### Client reconciliation and close rehearsal

Use the isolated brokerage fixture. The [INS09 tests](roadmap/phase-seven-checks.md#ins09--client-reconciliation-and-period-close) exercise this workflow with synthetic statements.

1. Give a staff reviewer the accounting read and reconciliation rights and the brokerage read and reconciliation grants. Check assignment to the whole register. Use the authorised owner for unidentified deposits.
2. In **Insurance Brokerage → Reconciliation**, select the review date. Compare Client Bank holdings with insurer balances, commission awaiting transfer, return premiums and unapplied receipts. Review the original receipt dates and insurer deadlines. Keep sufficient client funds for every liability.
3. Under **Client Bank statements**, preview the CSV or supported workbook. Check dates, currency and opening and closing balances. Import once, allocate each line to its confirmed movements and resolve flagged exceptions. Multiple same-direction movements may share a bank line. Never post cash to clear a matching difference.
4. Sign the client statement when both lists and both balances agree. In **Accounting → Bank statements**, separately reconcile the Office Bank. Check that each commission transfer or recovery has a matching debit and credit. Revisit the exception queue after either ledger changes.
5. In **Accounting → Period close**, run the checklist again before closing. A missing bank line, unexplained difference or broken journal link blocks close even when the optional office statement check is off. Legitimate unpaid liabilities carry forward with their review dates. Only staff with reopening authority can move the lock back. Record the reason, reopen affected statements, review corrected matches and sign again. Earlier snapshots stay available.

For rollback, stop writes and preserve both source statements, a full encrypted backup and the key or Migration Passphrase. Restore on a compatible build in isolation. Check both match histories, the period boundary, saved snapshots and open obligations against the originals. Keep any later bank evidence. A stripped archive cannot recover the private client statement.

### Private delivery and renewal rehearsal

Use synthetic contacts and fake transports in the [isolated fixture](roadmap/phase-seven-checks.md#ins10--private-delivery-and-renewals). Keep the API, worker and web on matching builds.

1. Enable portal sign-in for two contacts at the same customer. Give an assigned broker **read** and **documents**. In **Delivery and renewals**, select an issued document and review the PDF. For insurer paperwork, file the original reference and issue time on the policy first. Upload the corresponding PDF (up to 5 MB). Verify its contents and audience before release.
2. Choose a named contact and **Release in portal**. Sign in as that contact and open **Insurance**. Verify the second contact cannot list or download the document. Revoke one release or replace the original and check the previous download again. Each replacement needs new releases. Full portal revocation clears insurance grants for that identity.
3. Assign **notify** separately for send authority. Check email opt-in or recorded WhatsApp consent and phone number. For WhatsApp, enable the private insurance document event under notification limits and map an approved template to the contact name, document title and portal sign-in URL. Use **Preview message**, verify the destination and text, then **Authorise send**. The minute worker checks the configured transport and current permissions. Inbox links open the authenticated portal. Use the insurer notice and advice workflows for insurer correspondence.
4. For manual delivery, record the actual time and evidence. After a blocked or failed attempt, correct the problem and preview again. A send interrupted for five minutes needs investigation. Compare an uncertain attempt with provider evidence and record the outcome. Only a confirmed unsent message may be tried again. Provider acceptance alone does not prove the client received a policy.
5. Grant **renew** for staff reminders. Managers can change the comma-separated day offsets or leave the list blank to pause them. The closest due threshold appears in **Delivery and renewals**. **Start renewal draft** uses the next day after expiry, the same duration and premium, and the effective class agreement. Review the dates, premium, terms and risk before issuing a new debit note. Draft editing requires placement authority.

Before rollback or recovery, pause workers, retain current delivery evidence and take a full encrypted backup including secrets. Preserve the key or Migration Passphrase. Restore in isolation with a compatible build. Portable restore retains the history, withdraws active document releases and flags pending sends for provider review. Reconcile any activity since the snapshot before reauthorising access and resuming workers. Stripped backups cannot recover private PDFs or delivery evidence.

### Brokerage dashboard and review exports

Use **Insurance Brokerage → Dashboard** in the synthetic rehearsal. Off and setup workspaces have no business report. During wind-down and archival, permitted readers can still review history. No dashboard operation posts a transaction or sends a document.

1. Select **From** and **Through** in the workspace calendar. Both days are included. Narrow the report by insurer, customer, class or policy. Reset returns to the current month through today. A policy link opens the current record. A later entry with an earlier value date can change a prior report. Compare **Posted** and **Recorded** and check statement sign-off again.
2. Review **Period activity**. The first issued debit note creates demand once. Applied premiums include allocations, exclude unapplied money and reverse on the correction date. A cancellation removes outstanding demand. An approved cancellation, a funded return and a cleared refund are distinct stages in the return register. Never sum the stages as a single cash flow.
3. Compare **Balances at** with the client trial balance, insurer statements and aged remittances. Balances include opening entries. The oldest applicable receipt determines the review date of each remaining insurer amount. Reservations, disputes and unresolved corrections can limit transfers. Open the follow-up list for pending and overdue notices, missing policy numbers, cover and risk delivery, and unsuperseded renewals within 90 days. Review unresolved bank matches in **Reconciliation**.
4. Clear policy filters to include firm-wide office income and service activity. Check the posted service, commission and other income lines against office journals. Resolve pending postings in Accounting. Invoices and net payments explain sales separately. A client receipt, remittance or office transfer creates no additional income. Check missing currency rates before relying on service amounts.
5. Download the filtered CSVs for review. Amounts are integer NGN kobo. For manual handover, choose **Notices and payments for review** with accounting read and export permission. Clear filters and use a reconciler with the full register to include bank exceptions. Review overlapping items individually. Preserve the period, filters and source references with each extract. The version 1 regulatory mappings are internal drafts. No reviewed form is installed. Do not file them. The scope column distinguishes workspace, assigned and filtered rows. Only a complete register can use a reviewed mapping. It requires a form version, authority, named reviewer, date and an effective interval covering the entire period.

The API accepts staff sessions at `GET /api/v1/brokerage/reports` and `GET /api/v1/brokerage/reports/:register/export.csv`. Supply `from` and `through` as ISO dates. Optional filters are `insurerId`, `policyId`, `customerId` and `insuranceClass`. Use `combined=1` only for the unfiltered dashboard. Download names come from the response's `exports` list. Every download rechecks the current grants and is withheld if the export audit fails.

| View                                                                                       | Required access                                                                           |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| Premium, return and renewal registers                                                      | Brokerage read with customer read. Non-owners see their assigned customers only.          |
| Insurer statements, client movements, aged remittances, commission, tax and draft mappings | Also accounting read.                                                                     |
| Statement matches and reconciliation exceptions                                            | Also brokerage reconcile with full register visibility.                                   |
| Firm-wide breakdown                                                                        | Complete customer and register visibility, accounting, reports, invoice and payment read. |
| CSV                                                                                        | The corresponding view and the separate brokerage export grant.                           |

## Accounting cutover and Perfex imports

Open **Accounting → Chart of Accounts** to initialize and review the numbered starter chart. **View Ledger** on a group includes every descendant account. Financial reports use posted journals. Review the posting queue before closing a period and retry blocked entries after fixing the accounting date or currency configuration.

For an existing workspace, choose a cutover date and reconcile the receivables, payables, cash, tax, and other opening balances against the previous books. Record balanced opening entries in **Accounting → Journals** and post them before relying on financial statements. Existing and Perfex-imported historical invoices, expenses, payments, and allocations use the import and cutover workflow. Include their balances once in the opening journal and reconcile them to the import report by currency.

To track an approved supplier invoice as payable, select **Vendor bill (pay later)** when recording the expense and enter the supplier and due date. Record actual payments on the bill as they occur. Payables aging uses outstanding bills and their recorded partial payments. Receivables aging reports the current invoice balances.

### Fixed assets

Apply additive migration 0041 before starting the new API. Preserve `accounting_asset_events` with the chart and journals in every backup. Older archives start with an empty register. If you downgrade, retain a current dump because earlier application versions can omit asset events and the protections on linked purchases.

Before the first posting, record the owner's policy, prepare distinct cost and accumulated depreciation accounts and check the expense, proceeds, gain and loss mappings. Grant `accounting:post` only to authorized staff. Review the [FIN12 procedure](roadmap/phase-three-checks.md#fin12--fixed-assets) before posting, disposing of assets or closing a period. Check that each mapped balance agrees with the trial balance after restore.

### Budgets and cash forecasts

Apply additive migration 0040 before deploying the updated API. Include `accounting_budgets` in protected backups. Restoring an older archive without this table starts with empty budget history. Keep a current backup before downgrading because older versions omit these snapshots.

Review existing grants. Budget readers need accounting and project read access. Staff saving a version also need `accounting:budgets`. Cash forecasts require accounting, invoice and expense read access. Check the posting queue, workspace time zone and due dates before comparing a forecast with cash on hand. See the [FIN11 guide](roadmap/phase-three-checks.md#fin11--budgets-and-cash-forecast) for calculations and operating limits.

### Foreign exchange review

Apply 0039 with posting workers and writes paused. Deploy the corresponding API and worker together. Verify the document, payment and ledger currencies, booked rates and source of closing rates. In **Accounting → Foreign exchange**, review settlements and open balances, then preview and post any required adjustment before period close. Each adjustment already includes the next-day reversal. Confirm the journal pair in the ledger. The [FX guide](roadmap/phase-three-checks.md#fin10--foreign-exchange) covers calculation examples, exclusions, rounding and rollback.

### Closing and reopening an accounting period

Apply migration 0038 before upgrading the API. Grant `accounting:read` and `accounting:post` to closing staff. Review `accounting:reopen` separately. Check the posting queue, then run **Accounting → Period close → Run checklist** for the inclusive last day. Resolve blocking items and document any outstanding payments or open statements. Save the close and use **View snapshot → Export snapshot** to retain the reviewed trial balance.

To correct a closed date, an authorized staff member can reopen the latest period with a reason. Check the displayed boundary first. Reopening the first close removes the date lock. Review any late postings already recorded on the first open day before making corrections. Run the checklist again and compare both snapshots. See the [period guide](roadmap/phase-three-checks.md#fin09--period-close-and-reopening) for access, recovery and API changes.

### Nigeria tax review

Apply migrations 0036 and 0037 before updating the API, worker and web app. In **Accounting → Tax & withholding**, follow the [review, activation and correction procedure](roadmap/phase-three-checks.md#live-posting-and-correction). Each workspace starts with live posting disabled. Saving examples and approving a version each leave posting disabled until a manager enables it. Keep sample data separate from customer records.

`GET /api/v1/accounting/tax-reviews` requires `accounting:read`. Omit `version` to get the latest example or supply a positive version number. Saving with `POST` also requires `accounting:accounts`. Send a UUID `requestId`, the current `baseVersion` (initially 0) and the [review input](../packages/shared/src/tax-review.ts) in `input`. Use integer kobo and basis points. Retry identical submissions with the same ID. For a conflict, reload the latest version and compare the inputs. Every save appends a snapshot of rules, mappings, inputs and computed results.

Staff use `POST /api/v1/accounting/tax-reviews/control` with a revision, version, action and reason. The [live tax schemas](../packages/shared/src/live-tax.ts) define the command bodies. Read `/api/v1/billing/tax-rules` before issuing via `POST /api/v1/billing/tax-invoices`. Use `POST /api/v1/billing/tax-credits` for a proportional adjustment. For withholding, `POST /api/v1/payments/manual` uses the net bank amount in `amountMinor` and the deduction in `withheldMinor`. The server verifies the sum against the invoice. Record evidence at `POST /api/v1/payments/:id/certificate`. Disabling stops new issues and leaves existing obligations in place.

### Procurement and supplier balances

Apply migration 0035 before updating the API and web app. Review expense permissions and approval bands with the workspace manager. Check historical vendor names before creating supplier profiles. See the [procurement guide](roadmap/phase-three-checks.md#fin07--procurement-and-supplier-history) for grants, matching rules and rollback.

`GET /api/v1/procurement` returns suppliers, orders, vendor bills and the orders the caller can review. Under that route, use `POST /suppliers` and `POST /orders` to create records. Use `POST /orders/:id/decision` with the current review token. Submit deliveries to `POST /orders/:id/receipts` and invoices to `POST /orders/:id/bills`. Use integer minor units for prices and reuse the original UUID `requestId` when retrying an order, delivery or bill. Review bills through the expense status endpoint. Approving a flagged invoice requires `varianceReason`. Record payments through the existing vendor payment endpoint.

### Configure expense approvals

Apply migration 0032 and update the API and web app together. In **Expenses → Approval inbox → Configure policy**, a workspace manager can set amount bands and sequential reviewers. Use the [expense review guide](roadmap/phase-three-checks.md#fin05--expense-approvals) for currency rules, escalation and rollback. Keep the worker running for overdue in-app reminders.

Under `/api/v1/expenses`, `GET /approvals` returns eligible reviews, active approvers and the latest policy. Reviewers need `expenses:read` and `expenses:approve`. Managers with `workspace:manage` save the current version and replacement bands with `PUT /approvals/policy`. The [shared schema](../packages/shared/src/expense-approvals.ts) uses inclusive integer minor units. Each step has a user or role ID.

For a governed approval or rejection, send the current `expense.approval.token` as `reviewToken` to `POST /:id/status` or MCP `update_expense_status`. Include `rejectionReason` for a rejection. For delegation, send `reviewToken`, `delegateId` and `reason` to `POST /:id/delegate`. After a conflict, refresh the inbox and check the saved decision before trying again. Only a returned status of `approved` completes approval.

### Require review for discounts, credit issuance and refunds

Apply migrations 0033 and 0034 and roll out the API, web app and worker together. Grant `finance:approve` to reviewers. A workspace manager can enable each action and currency separately in **Finance approvals**. See the [review and execution guide](roadmap/phase-three-checks.md#fin06--financial-approvals) for scheduled invoices, conversions and rollback.

Under `/api/v1/finance-approvals`, use `GET` for the inbox, `GET /:id/details` for the saved transaction breakdown, `PUT /policies/:action` for versioned bands and `POST /:id/decision` with the current token, decision and any rejection reason. A decision cannot move funds. After approval, repeat the original operation under the same identity and permissions. Include the request ID in `X-Finance-Approval` on supported web actions to reject stale retries. Use the original payment refund request ID for reconciliation. If the processor response is uncertain, check the gateway and reconcile the existing record before taking further action.

### Reconcile the operating bank

After migrations 0029 and 0030, grant reviewers both `accounting:read` and `accounting:reconcile`. Open **Accounting → Bank reconciliation** to preview a CSV or a supported Wallet or Savings XLSX, download rejected rows and stage a validated statement. Use the [review workflow and rollback notes](roadmap/phase-three-checks.md) before sign-off. No statement action posts a journal or moves funds.

The API root is `/api/v1/accounting/statements`. Use `GET` to list statements by page and `GET /:id` for details. Send the [import fields](../packages/shared/src/bank-statements.ts) to `POST /preview`, then send the same fields with the returned fingerprint to `POST` at the root. Use `POST /:id/review` with the current version and action. After a conflict, reload the statement and check the saved decisions before retrying.

For an NGN workbook, supply `format` set to `xlsx`, the base64 content in `xlsx`, `accountId`, `currency` set to `NGN`, `sheet` set to `wallet` or `savings`, and `dateBasis` set to `value` or `transaction`. The workbook provides dates and balances. Use `GET /presets`, `POST /presets` with a name and mapping, and `DELETE /presets/:id` under the same API root to manage shared mappings. See the [supported format and verification checks](roadmap/phase-three-checks.md#fin03--wallet-and-savings-workbooks).

### Map payment channels

Back up the database and workspace, pause writes and posting workers, apply migration 0042 after 0041, and upgrade the API and workers together. Older archives without mappings retain system defaults. The migration does not reclassify existing entries. Check balances and active mappings after restoration. Preserve the new schema and event data on rollback. Older versions cannot interpret the extra account IDs.

Follow the [FIN13 review](roadmap/phase-three-checks.md#fin13--payment-channel-mapping) before saving a mapping. For eligible payouts, staff with the settlement grants and `accounting:post` can submit the current review token to `POST /api/v1/accounting/settlements/:id/transfer`. This records a ledger transfer only. Check for manual entries before posting. Reverse a posted transfer before voiding its report.

### Review gateway settlements

Apply migration 0031 after the bank statement migrations. Require `accounting:read`, `accounting:reconcile` and `payments:read` together. Open **Accounting → Settlements**. Follow the [test report guide](roadmap/phase-three-checks.md#fin04--gateway-settlements) for Paystack and Flutterwave. Both formats await verification against redacted sandbox captures. The reviewer works offline with an uploaded report. No gateway credentials or external calls are needed.

Use `GET /api/v1/accounting/settlements?page=1` for history and `GET /api/v1/accounting/settlements/totals` for active report totals grouped by gateway and currency, including unresolved payouts. Under the settlements root send `provider` and `json` (a UTF-8 file as text) to `POST /preview`. For separate Paystack files use the list response in `json`, a numeric string in `payoutId` and all transaction responses as strings in `pages`. For Flutterwave use the first detail response in `json` and any remaining responses in `pages`. Send the same fields with the returned `fingerprint` to `POST` at the root. `GET /:id` rechecks links and bank candidates. `POST /:id/void` requires a nonempty `reason` before a corrected report can replace a saved payout. Keep backups private because processor references and financial amounts remain in normalized reports.

### Connect an accounting agent

Give a reporting agent an API key scoped to `accounting:read`. Use `list_accounts` to find numbered accounts, `get_general_ledger` and `get_accounting_report` to report by period, and `get_transaction_journals` to reconcile a billing or expense record with its posted journals. Pair this scope with the applicable billing read scopes to look up the source records.

Use `accounting:draft` for creating journals and reuse the same `requestId` after a retry. Review the entries with `get_journal_entry`. Posting and reversing require `accounting:post` and `confirm: true`. Chart maintenance has its own `accounting:accounts` scope. These tools work on the native `/mcp` endpoint and through the stdio bridge. [Stdio setup](../packages/mcp-stdio/README.md)

## Provision WhatsApp document templates

Save the intended WhatsApp Business Account ID and a token with template management permission in **Settings → Email & WhatsApp**. Use **Submit default document templates** to request Meta review for the proposal, contract, and estimate defaults. This uses the public HTTPS `APP_URL` for dynamic document buttons. Check the returned status in the template catalog, select the approved template for each event, inspect the button mapping, and enable the event in Notification Limits. Test with a consenting recipient before enabling routine sends. [Meta template documentation](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview/)

## Shared inbox and workflows

Apply migrations 0043 through 0045 before serving the updated API. Upgrade the worker and web app together with the API. Keep Redis available and check that the worker can reach `INTERNAL_API_URL` with the same `ENCRYPTION_KEY`. Reconcile pending sends before resuming a restored workspace. Review staff grants for `tickets:read`, `tickets:write`, `customers:read` and the new `conversations:outbound` permission. Grant `workflows:approve` to designated reviewers. Keep approval workflows disabled on older releases. Check scheduled email and pending workflow decisions after recovery. Verify that a private note stays out of the portal and that staff-only replies no longer trigger outgoing webhooks. Use **Settings → Automations** to simulate a sample event before publishing. The legacy test endpoint performs real actions on untimed rules. See the [Phase 4 guide](roadmap/phase-four-checks.md) for activation, verification, backups and rollback.

## Scheduled custom reports

Apply migration 0046 before upgrading the API, web app and worker. Check the public `APP_URL`, worker access to `INTERNAL_API_URL`, matching `ENCRYPTION_KEY`, Redis, the workspace email provider and Gotenberg for PDF delivery. The worker checks schedules every minute. A report owner can pause delivery or review the last run under **Reports → Custom reports → Scheduled delivery**.

Portable restores pause schedules and discard temporary downloads. After a database dump restore, keep the worker stopped until you check for sends that happened after the backup. See the [scheduled delivery guide](roadmap/phase-five-checks.md#rep03--scheduled-delivery) for access rules, recovery and rollback.

## Staff dashboard layouts

Deploy the API before the web app. Staff can save personal views in **Home → Customize**. Role managers can publish built-in widget defaults from the same editor. To undo a role change, choose **Manage role templates → Clear template**. Staff can return to their default without deleting saved layouts.

On **Home → Today**, review **My work** for your assignments and **Team work** for shared queues and other visible assignments. Expand additional alerts in each group. Today refreshes every minute while visible. Review proofs in Payments and contact customers from the existing record screens. For deadlines, currency totals and access requirements see the [Today guide](roadmap/phase-six-checks.md#dash02--today).

On **Home**, expand **More figures** to see secondary metrics. A restricted card requires a role review. For unavailable data, retry the affected figures or alerts. A source failure can leave other sections usable. See [Staff Home priorities](roadmap/phase-six-checks.md#dash01--staff-home-priorities) for the time basis, source permissions and rollout order.

REP04 uses existing user preferences and workspace settings. Both restore paths preserve them. No extra database migration or queue is needed. Keep the events stream working so access changes reach open dashboards. See the [dashboard guide](roadmap/phase-five-checks.md#rep04--dashboard-layouts) for widget dates, access checks and rollback.

## Change API key permissions

Open **Settings → API, Webhooks & MCP → API Keys**. Find the integration by name and prefix, choose **Edit scopes**, adjust the selected permissions and choose **Save scopes**. Cancel discards the draft. New requests use the updated permissions with the same secret, expiry and rate limit. If the secret was exposed, revoke the key.

The API accepts `PATCH /api/v1/api-keys/{id}` with the complete desired list, for example `{"scopes":["customers:read","invoices:read"]}`. The key must be active in the current workspace. You need `api_keys:manage` and every permission you assign. At least one scope is required. The audit log records the resulting scopes. To undo a change, edit the key again and restore the previous selection.

Reusing an idempotency key after a scope change can return HTTP 409. This also applies to cached API key requests made before this upgrade, which lack scope information. Verify the original write before retrying with a new idempotency key.

## Rotate integration credentials

Open **Settings → Credential rotation** at `/settings/credentials` with a workspace owner session. For backup keys, use [Configure S3](#store-portable-archives-off-site). For a new provider, configure the connection first.

1. Keep the old credential valid. Prepare the replacement in the provider console or your secret manager. For shared secrets, arrange for the other side to accept both values during the change. Preserve a working owner session and an independent sign-in method when changing authentication settings.
2. Select a connection. Enter only the values to replace. Always change both SES keys together. Confirm that the intended provider or client is ready. Select **Test replacement**. Check the verification details below before approving a test. The saved connection stays active.
3. Select **Activate replacement** within ten minutes from the same form. Closing the form loses the draft. Choose **Cancel test** to clear an outstanding approval and start again. If the connection was edited separately, reload it and verify which credential is active before discarding obsolete recovery data.
4. Verify the integration end to end. Check callbacks, any queued deliveries, and existing clients. Use **Roll back** while the old credential works. **Restore replacement** switches forward again. Both options repeat the applicable checks.
5. Select **Retire fallback** only after verifying the pair or value to keep. This removes recovery data for this connection. Revoke the unused credential at its provider, including any copies used by other clients, after verifying that they have migrated. Older database dumps may contain encrypted copies. A failed provider check preserves the current credential and any existing fallback.

### Verification by provider

- **Payments and WhatsApp.** Paystack and Flutterwave use a read-only balance request. Meta checks the configured phone ID. Confirm account identity, mode and callback verification with the provider. Do not rotate the public application identity using this form.
- **Mail.** SMTP verifies authentication over TLS. IMAP checks the mailbox over TLS. SES checks account access, Resend reads domains and Postmark checks the server. These probes send no email. Restricted send-only keys can fail the read check. Preserve least privilege and keep the old connection until a supported check succeeds.
- **Webhooks.** Outbound endpoints receive a signed `webhook.test` on each check. Require signature verification at the receiver. Use a fresh signing secret of at least 32 characters. The receiver must return HTTP 2xx. Inbound shared secrets, WhatsApp verification and app secrets, payment webhook and encryption secrets, Google OAuth and Turnstile require independent provider verification. CRM checks encrypted storage for these values. A successful storage check alone cannot confirm a callback, sign-in or challenge.
- **API and MCP.** Prepare a new key in a secret manager using `crm_live_` followed by 24 random bytes encoded as 32 base64url characters. Use a unique value for each client. CRM checks the key format and hash. Activation keeps the key ID, expiry, scopes and rate limit. Only the active key authenticates. Coordinate switching with client configuration, then verify a permitted request. For uninterrupted overlap, issue a separate key and revoke the original after migration. To edit permissions alone, use the existing API scope editor.

Portable archives omit rotation approvals and fallback credentials. After a restore verify each active connection, revoke superseded credentials and initiate any unfinished rotation again. Deployment credentials stay under deployment secret management.

## Owner security alerts

Active owners receive in-app notifications by default. Each owner can change **My Profile → Notifications → Workspace security alerts** and save notification preferences. Check the inbox for policy or factor recovery changes, new elevated permissions, failed credential checks and repeated staff sign-in failures. The threshold is five invalid password or authenticator attempts across known staff accounts in one workspace within ten minutes.

Matching alerts are grouped for ten minutes. Review the security audit for individual changes and rejected credential probes. Sign-in alerts contain no staff identifiers. Alert delivery is best effort. Check server logs for `security_alert_unavailable` if delivery fails.

## Security audit and recovery

Apply migration `0047` before starting the updated API. Set a stable random `AUDIT_SIGNING_KEY` on every API replica before first use. Keep it in a secret manager outside the database. If omitted, the API derives a separate signing key from `ENCRYPTION_KEY`. Preserve the original key material when restoring. Changing it without a migration stops verification and appends.

1. Open **Settings → Logs & Retention → Security audit** in a staff session with `workspace:manage`. Use the filters and **Export filtered JSON** to download up to 1,000 events from the current cursor. Continue to the next batch if offered. An export records its own event after reading the selected history.
2. Choose **Save checkpoint** after significant changes and before a database backup. Keep dated copies on separately administered, write-protected storage. The signed checkpoint covers the workspace chain at capture time. It does not authenticate an independently edited JSON export. Protect exported files separately.
3. After recovery, verify against the saved file using the file picker. The API checks the entire retained chain and compares the saved position. A local check alone cannot detect replacement of both records and checkpoint with a consistent earlier backup. Investigate any unexpected mismatch before resuming privileged work. Preserve both copies, check the signing configuration and compare with an isolated known-good restore. Never reset the checkpoint to clear an error.
4. History stays indefinitely by default. Ordinary log cleanup never touches it. Only the owner can preview and confirm permanent removal of a contiguous prefix older than a UTC cutoff. The last 24 hours are protected. Export first, review the count across **all** filters, and confirm only if retention policy allows it. A concurrent append requires a new preview. Pruning preserves the boundary digest and writes a signed retention event with actor, cutoff, count and sequence range. Save a new checkpoint afterward. Older checkpoints predating the retained boundary can no longer be compared.
5. PostgreSQL dumps include both audit tables. Portable archives deliberately leave installation evidence in place. A fresh installation starts its own history with a setup restore event. To roll back the application, preserve both tables and the signing secret, suspend privileged operations, and verify against the last saved checkpoint on upgrade. Older releases do not record these events.

Alert on `security_audit_append_failed` and `X-Audit-Status: failed`. The HTTP audit writer runs after the business operation. An unavailable audit store blocks delivery of covered HTTP exports. A completed mutation can survive a failed append or process interruption. Reconcile the affected resource using the request ID and independent records before deciding whether to retry. Verification checks recorded events and cannot establish that every operation was recorded.

## CRM record access

1. Back up the workspace and retain the encryption key. Apply migration `0048_silly_rictor` before starting the updated API. It adds nullable customer ownership. Upgrade all API replicas and workers before enabling any rules.
2. Review the [coverage matrix](roadmap/phase-five-checks.md#sec022--coverage-matrix). Use a dedicated CRM role. Assign existing customers from their detail pages. Review shared teams, CRM departments and API key creators, then enable the pilot under **Settings → Roles & Permissions → CRM record access**.
3. Check a restricted session and an existing key against known visible and excluded customers. Check the customer CSV and dashboard totals. Remove a team member and repeat the requests. Review **Security audit** for privilege changes.
4. To disable the pilot, clear the checkbox for the role and save. This restores normal role permissions. Revert shared team changes separately. There are no new queues to drain. Preserve the owner column and settings if rolling back code. Older versions cannot enforce these rules, so suspend affected sessions, keys and scheduled reports before reverting.
5. Portable backups include the policy in workspace settings, team membership and customer owners. Restoring data from before SEC02 leaves the pilot disabled and older customers unassigned. Keep restricted users and integrations offline until an owner has verified and reapplied the intended access.

## Contact privacy and retention

Open **Settings → Privacy requests** at `/settings/privacy`. Use separate administrator and owner accounts. The workflow covers a single CRM contact identified by its workspace and contact ID. A shared customer, a name or an email match does not establish identity.

### Review periods and holds

The owner sets review periods in days for contact profiles and directly linked client registrations. Both start off. Use **Preview retention** to inspect the counts before saving. Age starts at creation, using 24-hour days. A contact is due when either period is reached. The queue counts the person once and excludes active holds. **Logs & Retention** shows owners the counts separately from ordinary log cleanup. No scheduled job erases contacts. Leave either period blank to turn it off.

Choose periods using the workspace's documented business purpose, jurisdiction and retention obligations. The owner records the decision by saving the preview. To preserve a contact for a dispute, investigation or legal obligation, select the contact, choose the reason and **Place hold**. This cancels pending erasure and removes the contact from the due list. A reviewed export is still possible. Release only when the obligation ends and submit a new request. Holds here govern this privacy workflow. Coordinate other deletion paths, staff access, provider retention and litigation preservation separately.

### Respond to a request

1. An administrator verifies identity in person or through a previously verified channel. Confirm the contact on the correct customer account and resolve duplicates before proceeding. The recorded method is a staff attestation. Keep supporting evidence in an approved restricted system. Never paste identity documents into CRM notes.
2. Choose **Export** or **Erasure** and **Preview impact**. Check the selected contact, linked rows, financial holds, portal credentials and external records. Select the verification method and **Submit for review**. Only one request per contact can be pending.
3. A different person signed in as owner opens **Review export** or **Review erasure**. Independently confirm identity, authority, holds and scope. Reject disputed or changed requests. A preview expires after ten minutes. Refresh and preview again after another decision. If the underlying records changed, reject and have the administrator resubmit.
4. Approve an export to download a single JSON file. Inspect it before securely delivering it to the verified requester. The service does not email the file or save a reusable download URL. A failed or lost download requires checking the decision and, if completed, submitting a new request. For an erasure, pause affected sends and imports, then confirm permanent redaction. Refresh other open CRM screens.
5. Review **Past decisions** and the `privacy` security audit events. Record outstanding manual work in the external case file. A completed CRM action covers only the scope below.

### Data map and exceptions

| Records                                                                                                      | Export and erasure handling                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Contact profile, opt-ins and portal access                                                                   | Export contact details, creation date and preferences. Erasure replaces names and addresses, clears contact details and authentication data, disables opt-ins and portal access, and revokes sessions and magic links.                                    |
| Linked registration and campaign recipient                                                                   | Export only creation dates and statuses. Redact registration details and credentials, recipient addresses and tracking data. Skip pending recipients. Already dispatched messages and independent suppression records require separate handling.          |
| Customer, other contacts, leads, projects, invoices, tax and payment history                                 | Excluded from the export. All customer invoices are protected by the financial retention rule. Only staff see invoice references in the preview. Preserve accounting evidence and review any personal fields separately, especially individual customers. |
| Tickets, correspondence, free text, custom fields, documents, files, processor copies and downloaded exports | Separate review for personal information and third-party content. Use the applicable retention and redaction process for each system.                                                                                                                     |
| Logs, audits and decision history                                                                            | Existing log policies and signed audit retention remain separate. The workspace retains contact IDs, actor IDs, verification method, times and outcomes for review and restore. Limit access and review the need to keep this evidence.                   |

### Recovery and rollback

Existing archives can contain earlier personal data. Restrict access, track copies and expire them under the approved archive policy. The application does not rewrite old archives. Same-workspace PostgreSQL portable restores retain current decisions and holds, cancel pending requests and reapply completed erasures inside the restore transaction. An archive restored into a fresh installation only contains decisions known at backup time. A raw database restore bypasses application replay.

Keep a separate protected register of completed erasures, outstanding holds and archive dates. Before fresh-install, cross-workspace or raw database recovery, isolate the restored system, keep sends and external access disabled, reconcile the register, reapply missing restrictions and confirm redactions before reopening. Review imported and provider data again after recovery.

To suspend the workflow, clear the periods, reject pending requests and stop submitting new ones. Preserve the decision register before rolling back application code. Older builds cannot enforce replay. Approved erasure is irreversible through the UI. No migration or worker drain is needed for this feature.

## Staff sign-in policy and recovery

Workspace owners manage this under **Settings → 2FA & Sessions → Workspace sign-in policy** at `/settings/security`. Both controls start off. Choose roles for authenticator enforcement, a network allowlist for all staff, or both. This covers password and Google staff sign-in and current interactive sessions. API keys, MCP, client portal sessions and public links use separate credentials and access rules.

### Prepare the deployment

1. Update every API replica and the web bundle. Preserve the encryption and audit signing keys. There is no new database migration. Ensure an installation operator can run the API container command against the same PostgreSQL database. Retain the workspace and active owner UUIDs from the rehearsal command in a protected operations record.
2. Check the owner's password and enroll an authenticator before requiring one for the owner role. Keep the second factor and account recovery information separately. A role's first preview sets the proposed deadline in UTC. Choose 0 to enforce immediately or 1–30 days for a grace period. Saving changes to other roles or networks preserves the existing deadlines. New and reassigned staff inherit their role's deadline.
3. For network restrictions, list only approved IPv4 or IPv6 CIDRs, up to 64. Use a /32 or /128 for an individual address. The current operator must be on an allowed network. Confirm other people's egress addresses independently. The preview can verify only the current connection.
4. For a direct connection leave `STAFF_TRUSTED_PROXIES` unset. The server uses the socket peer. Forwarding headers without a configured proxy prevent network activation. For a proxied deployment, set this variable on every API replica to the comma-separated CIDRs of the immediate trusted proxies and restart the API before preview. Restrict API ingress to those proxies. Use narrow ranges and stable addresses. The final proxy must overwrite `X-Real-IP` with one validated client address outside the proxy ranges. Staff network policy ignores `X-Forwarded-For` as an address source.
5. The supplied Nginx configuration sets `X-Real-IP` to `$remote_addr`. If another proxy sits in front of Nginx, configure trusted real IP processing there first. Compare the displayed socket peer, source and client address with independently verified values. Stop if the client address belongs to a gateway shared by other users. The API cannot prove what an upstream proxy actually overwrites. A missing address, untrusted peer or change between direct and proxied access blocks staff once a network policy is active.

### Preview and activate

Select **Preview impact**. Review the role counts, names awaiting enrollment, deadlines, immediate restrictions and connection diagnostics. Rehearse with the displayed IDs inside the API container. From the repository root a Compose installation can use the following command with the two placeholders replaced.

```sh
docker compose -f deploy/docker-compose.yml exec api node dist/recover-owner.js rehearse WORKSPACE_ID OWNER_ID
```

The command checks the selected active owner, exercises the recovery writes and audit append in a transaction, then rolls it back. It prints a temporary proof. Keep it private. Paste it in Settings and confirm the client address when using a network allowlist. The preview and proof expire after 15 minutes. Preview again if the policy revision, staff, draft or connection changes. **Save sign-in policy** applies the new revision. Any save retaining an active control requires a rehearsal. A preview is sufficient to turn both controls off.

Test in a separate browser session. During grace, staff can defer enrollment or scan the QR code and verify a six-digit code. After the deadline they must enroll to access the workspace. Verification revokes other interactive sessions. An active role requirement prevents disabling or replacing the factor through account settings. A disallowed network ends the affected session. A web page that was already open can take up to a minute to refresh while active. The server checks every new staff request.

### Recovery and rollback

**Lost staff authenticator.** Verify identity separately. An owner opens **Recover a staff authenticator**, selects the enrolled non-owner, confirms the owner's password and revokes all of the member's sessions. The role deadline still applies. Check the `factor_recovery` entry in **Security audit**. HTTP changes use the existing audit failure alerting and reconciliation procedure.

**Owner locked out.** Restrict application ingress while recovering. Obtain operator authorization and independently verify the target workspace and owner IDs. Only the installation operator should run the following command. It commits changes and has no HTTP equivalent.

```sh
docker compose -f deploy/docker-compose.yml exec api node dist/recover-owner.js recover WORKSPACE_ID OWNER_ID
```

This disables **both staff requirements workspace-wide**, clears only the specified active owner's authenticator and revokes that owner's sessions. It leaves passwords, other staff authenticators and portal access unchanged. The audit event and changes commit together. A database or audit failure rolls back the operation. Sign in with the owner's password, enroll a replacement authenticator, repair the network configuration, review the audit entry and repeat preview and rehearsal before reopening access.

**Restore or downgrade.** Portable archives contain the policy and its original deadlines in workspace settings. Verify the destination proxy configuration and signing keys before allowing traffic. Archives excluding secrets can leave enrolled users without usable authenticator secrets. Use operator recovery for owners and owner-assisted recovery for members. Older archives without this policy start with both controls off. To roll back while signed in, clear all selected roles and network restrictions, preview and save. Preserve existing authenticators. Older binaries cannot enforce the policy. Keep affected traffic restricted until controls are restored. No additional queue or scheduled job requires draining.

## Manage individual client portal access

Upgrade the web app, API and worker together. Review project visibility and existing shared files first. Under **Customers → Customer → Contacts → Portal Access**, review the migration preview and select the sections each contact needs. Grant downloads and signing separately. Save, reopen the editor and choose **Email one-time invitation**. Confirm that the intended contact can open the link and that a restricted contact cannot open a copied portal URL.

Clear **Enable portal sign-in** and choose **Suspend access** to stop access temporarily. **Revoke access** also clears the password and grants. Check any independently shared public links separately. See the [POR01 access matrix and recovery procedure](roadmap/phase-five-checks.md#por01--individual-portal-access) before rollback or restoring a backup made before a permission change.

## Review portal billing

Open **Invoices & Payments** in the client portal to check balances separately by currency. Use a month link to open the matching statement, then follow a ledger reference to the underlying document. Compare it with **Customers → Customer → Sales → Account Statement & AR Aging** for the same dates and currency. Check unused credit before comparing invoice totals with the account balance. Pending transfers do not reduce the balance. See the [billing reconciliation guide](roadmap/phase-five-checks.md#por02--billing-self-service) for refund dates, access requirements and rollback.

## Deploy milestone reviews

Take a backup with attachments, apply migration `0049_warm_zodiak` with `pnpm db:migrate` and release the API and web app together. This adds `project_review_versions`. No new worker queue is required. Include files in portable backups and preserve the private `workspaces/<workspace-id>/reviews/` objects alongside database dumps. A database dump alone cannot recover review files.

Check **Projects → Project → Overview → Milestone reviews** with a test customer. Confirm that the designated contact can download the file, another contact cannot, and replacing an approved version reopens the milestone. See the [review workflow and rollback checks](roadmap/phase-five-checks.md#por04--milestone-reviews) before reverting or restoring.

## Deploy invoice subscriptions

Pause recurring scans and staff billing writes. Take a verified backup, apply migration `0050_rare_victor_mancha` with `pnpm db:migrate` and upgrade the API, worker and web app together. The existing daily billing job generates draft invoices. Review and send them through the normal invoice workflow. There is no new queue or gateway configuration.

In **Invoices → Recurring → Subscription plans**, check the currency, first billing date and renewal preview with a test customer. Check for any existing schedule covering the same work before activation. Contract conversion preserves existing schedules and the signed agreement. See the [billing checks and rollback procedure](roadmap/phase-five-checks.md#sub01--invoice-subscriptions) before restoring or reverting.

## Deploy subscription changes

Suspend staff billing writes and both manual and worker scans. Back up the database, apply migration `0051_medical_gamora` with `pnpm db:migrate` and release the API, worker and web app together. Older workers ignore pending changes and can invoice a canceled subscription. Keep scans suspended during a rollback.

Under **Invoices → Recurring → Manage subscription**, preview a change on a test subscription. Compare the accepted calculation with the adjustment in **Invoices** or **Credit notes** before issuing it. The existing recurring job applies scheduled changes before generating the next invoice. See the [subscription change guide](roadmap/phase-five-checks.md#sub02--subscription-changes) for proration, permissions and recovery.

## Deploy renewal recovery

Stop billing scans and writes, take a verified backup, apply `0052_renewal_consent` with `pnpm db:migrate` and upgrade the API, worker and web app together. Review existing issued subscription invoices before restarting. Balances more than 14 UTC days overdue put new drafts on hold immediately. Check **Invoices → Recurring → History** for the affected invoice and its payment link. A manual pause or cancellation remains in force after payment.

**Invoice payments work with the default settings.** The worker uses the workspace overdue reminder days, spacing, limits and channels during the grace period. Defaults give reminders 1, 7 and 14 days after the due date. A suspended subscription drops out of recurring revenue estimates. Settlement, credit or void releases the hold when no qualifying balance remains. The schedule retains its billing anchor. Review any catch-up drafts before sending.

**Optional Paystack collection** starts disabled. Configure an owner-confirmed Paystack test gateway, its signed webhook and matching worker and API encryption keys. Enable `PAYSTACK_RENEWALS=true` on the API only for a reviewed installation. Verify with a test account before considering live mode. The primary contact needs invoice and approval access. From the portal, pay a subscription invoice in full with Paystack using the contact's email, return to **Invoices & Payments**, refresh, review the amount and authorize the card. Use **Stop automatic payments** to withdraw. Re-enrollment requires a new eligible payment. Impersonation cannot grant consent. See the [renewal checks](roadmap/phase-five-checks.md#sub03--renewal-recovery) and [Paystack recurring charges documentation](https://paystack.com/docs/payments/recurring-charges/).

**Uncertain results** stay pending. Compare the payment reference beginning with `REN-` in Payments with Paystack. The hourly worker verifies pending references even after withdrawal. Do not resubmit, manually mark a payment failed or collect elsewhere while the outcome is unknown. For an unresolved or missing reference, keep collection off and investigate with the provider. Resolve any unapplied capture before requesting another payment.

**Rollback and restore** — Set `PAYSTACK_RENEWALS=false` and restart the API to block new charges. Allow pending verification to finish, then stop billing workers and writes. Remove the `renewal-collection` scheduler and drain or cancel queued `billing:renewals` and `billing:collect` jobs before reverting. Keep the column and payment ledger. Older workers ignore holds. Keep their scans disabled until balances are reconciled. Portable restore clears collection authority. For a database dump, keep collection off and clear restored consent before enabling it again. Compare all invoice and payment references with provider activity since the snapshot and obtain fresh authorization.

## Deploy portal subscription controls

Upgrade the API, worker and web app together after [renewal recovery](#deploy-renewal-recovery). SUB04 uses the existing subscription state and change history. It needs no additional migration. Check the workspace email provider and delivery policy. Existing subscriptions start with no portal change options.

Under **Invoices → Recurring → Manage subscription → Client portal options**, offer specific price versions or cancellation. Use a test customer to compare the next invoice estimate against the draft at renewal. Check the contact's invoice and approval grants before enabling options. See the [portal subscription guide](roadmap/phase-five-checks.md#sub04--portal-subscription-controls) for API access and verification.

To disable changes on a subscription, clear every option and save. Accepted changes remain scheduled. For rollback, block portal subscription writes, pause billing scans and take a backup. Drain or cancel queued subscription emails before reverting the worker. Earlier workers lack the subscription email access checks. Keep the existing subscription tables and use a release that handles pending changes and collection holds. After a portable restore, review accepted changes, payment activity and invoices since the snapshot. Staff must offer any choices again. After a database dump restore, review and clear outdated offers before reopening the portal.

## Deploy subscription events and revenue reporting

Upgrade the API, worker and web app together after SUB01 through SUB04. SUB05 uses the existing subscription state, change history and webhook delivery tables. It requires no additional database migration. Review endpoints that subscribe to all events before rollout. They receive new subscription events automatically.

Under **Settings → API, Webhooks & MCP → Outgoing Webhooks**, choose the subscription events needed by your receiver. An empty event selection subscribes to every event. Store the signing secret securely. Test with a synthetic subscription. Check the worker and Redis if deliveries stay pending. The worker scans for pending deliveries every minute. The recurring and overdue billing scans record holds and recoveries even between renewals. See the [event contract and MRR definitions](roadmap/phase-five-checks.md#sub05--subscription-events-and-revenue).

Use **Payload** to check the schedule, reason and effective date. Use **Retry** after a failed delivery or **Replay** to repeat a successful subscription delivery. Compare the event ID with the receiver’s processing log before repeating a side effect. Pausing an endpoint stops dispatch. Re-enabling it can release previously queued deliveries. Events that occur while the endpoint is inactive are not queued for that endpoint.

Before rollback, suspend subscription writes and billing scans. Drain subscription deliveries or pause the affected endpoints, stop the worker and take a verified backup. Keep the subscription state, accepted changes, invoices and webhook deliveries together. Older workers cannot dispatch pending subscription events. After a restore, keep delivery paused until the receiver’s event IDs and current provisioning state have been reconciled with CRM. Check active schedules and overdue balances against activity since the snapshot before resuming scans.

## Editor recovery copies

Apply migration `0053_colossal_ezekiel.sql` before deploying matching API, web and shared packages. Verify that the API can read and write `editor_drafts`. A staff session with read and write access to the editor can retrieve only its own copies. Inbox replies also require customer read access and outbound conversation access. API keys, public links and MCP agents cannot retrieve these copies.

The private endpoint is `/api/v1/editor-drafts/{invoice|proposal|email}/{target}`. Use `new` or the document UUID for a document, and the conversation ID for email. GET reads a copy. PUT accepts versioned editor data and a revision, with a null revision only for creation. DELETE requires the exact revision. HTTP 409 requires checking the latest copy or original document before proceeding. None of these requests performs delivery or document issuance. See the [editor recovery guide](roadmap/phase-six-checks.md#ux03--protect-unsaved-work).

Copies expire seven days after the last successful save. Reads and revision updates exclude expired rows immediately. The API purges expired rows on startup and hourly. Investigate any **Editor draft cleanup failed** log entry and verify database connectivity and migration state. If the API is offline, the next startup resumes cleanup. A staff member can discard a copy early. Staff or workspace deletion cascades to its copies.

Treat recovery text as confidential customer data. Portable archives include unexpired copies even when provider secrets are excluded. Restore skips expired copies and accepts older archives without this table. Discarding a copy does not rewrite existing archives or database dumps. Protect those files under the workspace backup retention policy. Never enter credentials in editor text.

To roll back, retain a verified database dump and restore the previous API and web bundles with their matching shared package. Leave the additive table in place. Earlier versions ignore it and omit recovery copies from new portable archives. If the older API remains in service, arrange equivalent hourly cleanup of expired rows with `DELETE FROM editor_drafts WHERE expires_at <= now()`. No worker queue needs draining. After re-enabling the feature, reopen a synthetic draft and verify that recovery creates no document or outbound message.

## Staff language and regional formats

In **My Profile → Preferences & Layout**, select **Français (France)** under **Language** and save. To return to English, choose **Mon profil → Préférences et affichage → Langue → English (United States)** and save. The same page controls the date format and first day of the week. The time zone is under **Profile & Role**.

The [UX04 pilot](roadmap/phase-six-checks.md#ux04--localize-the-interface) includes manual payments and staff statement downloads. In French use a comma for decimals, for example `1 234,56` for NGN. Enter whole units for XOF. The language setting leaves invoice currency, identifiers and ledger amounts unchanged. Check the language before sharing a downloaded statement. Customer email and portal documents keep their existing language.

## Install CRM Studio and enable task alerts

Apply migration 0054 before upgrading the API, then publish the web build at the root of the same HTTPS origin. Set `APP_URL` to that origin. Serve `/sw.js` as JavaScript and `/manifest.webmanifest` as a web manifest with revalidation enabled. Keep API, MCP and generated files out of proxy and CDN caches. The [Nginx configuration](../deploy/nginx.conf) serves the static files. Development mode skips worker registration.

Open CRM Studio online and choose **Install** or **Add to Home Screen** in the browser. Launching the icon opens Home. When **Update available** appears, save any edits before choosing **Update now**. **Later** keeps the current tab open. Only the tab accepting the update reloads. A cold offline launch shows a public reconnect page. A brief disconnect hides an open workspace. Reconnect before reloading if you have unsaved edits. A reload discards edits you have not saved on the device or server.

### New task title recovery

1. Open **New task** online with task read and write access. Use a private device with HTTPS, Web Crypto, Web Locks and site storage enabled. Opt in for this task. Enter a short, non-sensitive title and choose **Save on device**. You can continue editing the title during a disconnect while this editor stays open. Close the editor or clear the checkbox to stop offline editing. Use **Discard device copy** to erase a saved copy.
2. The browser stores one encrypted title of up to 200 characters with its revision and expiry. The key depends on the workspace, staff member and sign-in session. The copy expires 24 hours after the latest device save. The app removes expired data on startup or access and clears copies on confirmed sign-out. A new sign-in cannot unlock a previous session’s copy. Keep names, credentials and other sensitive information out of the title. The project, description, due date and assignee stay out of device storage.
3. Reopen **New task** online in the same session and select **Use device title**. A cold offline launch still shows only the reconnect page. Recheck the project and other fields. **Sync draft** saves a private server copy for seven days. This also updates an active device copy when offline editing is enabled. Staff can use the server copy from another signed-in browser. If a revision changed or expired, compare the titles and select a version. Select **Sync draft** again to replace the server version. **Discard synced draft** removes only that version.
4. Only **Create task** posts the task. Reconnecting never syncs or posts it. If device storage is unavailable, use the online form. Before downgrading, finish or discard copies and sign out. Roll back the web app before the API. There is no additional migration after 0054. Server drafts use the existing editor draft table and cleanup schedule.

### Application and public link branding

Workspace managers can open **Settings → Billing → PDF & Branding**. Upload a company logo (PNG, JPEG or WebP, up to 2 MB) and a square PNG favicon (16–1024 pixels, up to 256 KB). Uploads apply immediately. Set the browser title and format the public introduction, then choose **Save branding**. Clear text or remove images and save to restore the defaults. The installed app icon and name remain those in the static web manifest.

Treat the introduction, title and images as public. The introduction supports paragraphs, headings, lists, quotes and emphasis. Shared documents and knowledge base pages show the formatted text. Link previews use a plain excerpt of up to 200 characters and the uploaded logo, falling back to the favicon or default icon. Exclude customer and document details. Removing an image from branding does not revoke old image URLs or third-party cached previews.

Deploy the API, web build and [Nginx configuration](../deploy/nginx.conf) together. Set the public HTTPS origin in `APP_URL` for absolute preview images. The production proxy serves `share.html` for `/p/*` and `/kb` pages and uses a server-side include for `/api/v1/public/site-branding/head`. An alternative proxy must provide equivalent HTML processing for crawlers. Verify the title, description and image in the initial HTML on a test link. The preview endpoint requires no document token. Include files in portable backups to carry the current uploaded images to a new server.

### Optional staff task alerts

1. Leave `VAPID_PRIVATE_KEY` empty to keep delivery off. To enable it, generate a dedicated P-256 key once in a secure environment and put its private scalar in the API secret store. Use the same key on every replica. One way to generate the value is `node -e "process.stdout.write(require('node:crypto').generateKeyPairSync('ec',{namedCurve:'prime256v1'}).privateKey.export({format:'jwk'}).d)"`. Keep the output out of logs, tickets and source control. Restart the API.
2. Allow outbound HTTPS to the push providers used by your browsers. The API accepts supported subscription paths on `fcm.googleapis.com`, `updates.push.services.mozilla.com` and `web.push.apple.com`. It uses [VAPID](https://www.rfc-editor.org/rfc/rfc8292.html) to sign a [Web Push](https://www.rfc-editor.org/rfc/rfc8030.html) request with an empty body and 60-second lifetime. Providers receive the subscription address, timing and server identity. Delivery is best effort. A network failure does not undo task creation or retry the alert.
3. In **My Profile → Notifications**, select **Turn on alerts** and grant browser permission. Have another staff member create a task assigned to you in a visible project. Expect **CRM Studio · New activity**. Opening the alert checks the current subscription and staff access before opening **My Tasks**. This pilot covers assignments made during task creation through `POST /api/v1/tasks`. Reassignments, self-assignments, portal accounts and other notification categories are outside the pilot.
4. Use **Turn off alerts** on this device or revoke the corresponding session under **Password, 2FA & Sessions** from another device. Sign out online and wait for confirmation before sharing a device. If permission is denied, change the browser permission and reopen the profile. After session expiry or a provider rejection of an expired subscription, opt in again.

The staff-cookie endpoint `/api/v1/auth/task-push` supports GET for status, PUT with the current `sessionId` and subscription `endpoint`, and DELETE to revoke. PUT requires task read access. The endpoint URL is encrypted under `ENCRYPTION_KEY`. The status response contains fingerprints and the public key. Never log subscription URLs. Portable archives exclude sessions. PostgreSQL dumps retain sessions and their encrypted subscriptions.

**Disable or roll back.** Clear `VAPID_PRIVATE_KEY` and restart all API replicas. No new queue needs draining. Before enabling push after a key rotation or database dump restore, clear the restored registrations with `UPDATE sessions SET push_endpoint_enc = NULL, push_endpoint_hash = NULL WHERE push_endpoint_hash IS NOT NULL` and have staff opt in again. Revert the web build before the API and leave the nullable columns in place. To retire a previously installed worker, unregister it in the browser’s site settings and remove only the `crm-studio-shell-` caches. Removing the app icon alone can leave the worker registered.

## Task assistant

The workspace owner can turn on **Settings → Workspace → Workspace assistant → Enable task assistant**. Fresh installs and upgrades start with it off. The default local mock uses fixed rules, requires no credentials, makes no external calls and has no provider fees. Connecting an external model is optional.

1. A staff member with `tasks:read` opens a non-archived task and selects **Suggest next step**. Private projects require membership. CRM-only record policies, API keys, MCP and portal sessions cannot use this feature.
2. Choose **Check source** to return to the fields on the cited task. Verify the suggestion, then choose **Mark reviewed** or **Dismiss suggestion**. Both decisions stay in the open drawer. Make any changes through the ordinary task controls with the required permissions.
3. Owners can check usage in the same settings panel. The workspace shares 100 attempts per UTC day. The counter resets at midnight UTC. Timeouts, errors and manual retries count. Access denials and invalid input consume no attempts. Turning the feature off and on preserves the count. If the assistant fails, continue working manually or retry later.

**Data handling.** The provider receives task status, priority and two yes/no values for assignment and due date. It receives no identifiers, task text, names, dates, files, contacts, messages or secrets. The server supplies the citation separately. Workspace settings hold the opt-in, revision, UTC day and count. The security audit records switch changes. The assistant stores no prompt, result or review history. Customer draft confirmation uses the short-lived hashes described below.

**API.** Staff sessions can read availability at `GET /api/v1/assistant`. The owner can send `PUT` with `{"enabled":true}` or `{"enabled":false}`. Send only `{"taskId":"<uuid>"}` to `POST /api/v1/assistant/review`. The response includes a fixed suggestion code, the task ID and key, and `reviewRequired: true`. Repeated calls are fresh reviews even with the same idempotency key. Reopen the task if its details or access change. See the [verification notes](roadmap/phase-six-checks.md#ai01--task-assistant).

**Disable and rollback.** Select **Disable task assistant**. New reviews stop and pending results are withheld. Close any open drawer to clear an already displayed suggestion. Disabling preserves any saved connection. Disconnect separately to remove the saved key. Revert web and API together if necessary. Portable restores clear the setting and counter. PostgreSQL dumps preserve both, so check the switch before reopening a restored installation to staff.

### Connect a model

1. As owner, enable the assistant and choose **Connect a model**. Enter the provider’s public HTTPS API base URL, such as `https://api.openai.com/v1`, and the exact model ID. The server appends `/chat/completions`. Use a trusted endpoint without embedded credentials, query parameters or fragments. Private addresses, localhost and redirects are blocked.
2. Enter the provider’s API key. Leave it blank only for an endpoint without authentication. The server uses bearer authentication. Use `max_completion_tokens` for [OpenAI Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) or select `max_tokens` for a compatible provider that requires it. The model must accept a single user message and return a non-streaming text choice in `choices[0].message.content`. Responses-only models and custom authentication schemes are unsupported.
3. Choose **Test and connect**. This sends a synthetic task. Only a valid suggestion activates the model. If the test fails, the previous connection stays active. Check the base URL, model access, key, token parameter and provider availability. The HTTP request times out after 10 seconds. Unexpected output, including extra instructions, fails the review.
4. Check the displayed model and endpoint. Tests and reviews can incur provider fees. Each attempt consumes one of the 100 daily workspace reviews and requests a maximum of 512 completion tokens. Set spending controls with the provider. Review its data retention terms before connecting. The model can choose a suggested action. It receives no customer or task text and has no tools or write access.

**Change or disconnect.** Use **Change connection** and re-enter the key, even when only changing the model. The owner can use **Disconnect and use local mock** while the assistant is enabled or disabled. Connecting or disconnecting invalidates pending customer drafts. The server encrypts the saved key with `ENCRYPTION_KEY` and never returns it. Rotate or revoke the key with its issuer when retiring it. Portable restores clear the connection. PostgreSQL dumps preserve the encrypted key and endpoint.

**Owner API.** Send `PUT /api/v1/assistant/provider` with `provider` set to `openai-compatible`, plus `baseUrl`, `model`, `tokenParameter` and optional `apiKey`. Send `{"provider":"local"}` to remove the connection. Only owners see the connection details and key presence in `GET /api/v1/assistant`.

## Customer summaries

**Opt in.** The owner enables the task assistant under **Settings → Workspace → Workspace assistant**, then selects **Allow customer summaries**. Existing task assistant settings leave customer summaries off. Each generated draft counts toward the same 100 daily reviews, even if discarded. Viewing the choices and saving do not consume a review. The server assembles the dated digest locally. When connected, the model can suggest a follow-up based on the counts of completed activities, approved meetings and open actions in the draft. The API rechecks access and sources after the call. Confirmation makes no additional model request.

1. Open **Customers → a customer → Timeline → Summarize history**. This uses recent history independently of the visible timeline filters. Only staff sessions with `customers:read` can use it. CRM-only record policies that exclude the timeline remain excluded.
2. Use **Review meeting** to inspect a completed meeting in a new tab. Check up to three of the 20 latest eligible outcomes to approve them for this draft. Nothing is preselected. Approval applies only to the current request. Leave a meeting unchecked if it contains confidential material.
3. Select **Generate draft**. Check the three most recent completed non-meeting activities, selected meeting excerpts and up to three open actions ordered by due date. Dates use the staff profile. Times on source records retain their original time zone. The assistant flags missing history, unselected notes and missing follow-ups. With no next action it suggests checking with the customer.
4. Verify the linked records. Only direct customer activities are eligible. Cancelled items, converted lead history, files, vault data and correspondence stay outside this summary. The credential check excludes recognizable credentials but cannot identify every secret. Up to two recent invoices and two tickets appear as separate references when authorized. Their contents are excluded from the proposed note and task.
5. Edit **Customer note** or choose **Project task** and a linked project. Review the destination and check **I reviewed the content and destination**. Editing the text or switching destinations clears the check. Confirm once. A note requires `customers:write` and appears as a completed activity. A task requires `projects:read`, `tasks:read` and `tasks:write`, plus access to the linked project. Only the title carries over to the unassigned task. Ordinary task creation webhooks still apply. Discarding or closing the preview makes no business record.

**API and recovery.** Use `GET /api/v1/assistant/customers/{id}` for eligible meetings. POST `approvedMeetingIds` to `/draft` below that path. POST the same selection, the returned `reviewToken`, `confirmed: true` and an action to `/confirm`. Use `{kind: "note", text}` or `{kind: "task", title, projectId}`. See the OpenAPI definitions for request schemas. Draft text stays in the open browser tab. Workspace settings hold only one-way hashes for pending confirmations, valid until midnight UTC. The server checks the user, customer, approved selection and current draft before claiming a confirmation once. If the response is interrupted, check **Activities** or the project before generating a new draft. A failed write may have consumed the confirmation.

**Rollback.** Select **Disable customer summaries** to keep task suggestions available, or **Disable task assistant** to stop both. Either change invalidates pending drafts. A portable restore requires fresh opt-in. For a database dump restore, disable the feature before reopening staff access to invalidate restored confirmations. No schema migration or worker change is required. Previously confirmed activities and tasks remain ordinary records. See the [AI02 checks](roadmap/phase-six-checks.md#ai02--customer-and-meeting-history).

## Shared inbox drafts

An owner enables the assistant under **Settings → Workspace → Workspace assistant** and checks individual actions under **Shared inbox drafts**. All three start off. Staff need `tickets:read`, `tickets:write`, `customers:read` and `conversations:outbound`. Use a staff session with an enabled email provider and a linked recipient who passes the current inbox consent checks.

1. Open **Helpdesk → Shared inbox**, select a conversation and expand **Reply by email**. Select **Draft assistant**. Pick an action and an incoming message. The picker shows up to 30 recent eligible messages. Internal notes, outgoing messages, attachments and WhatsApp are excluded.
2. For **Reply suggestions**, check the proposed clarification against the message. For **Proposal drafts**, choose a proposal template. The email outline uses up to three short paragraphs or milestones. Pricing tables, terms blocks, signatures and unresolved merge fields are excluded. Review any commercial claims in the text. This action also requires proposal read, write and send grants. Use the proposal designer for formal documents.
3. For **Knowledge base answers**, select a published public article. Articles in internal categories are excluded. The assistant quotes a short passage with matching words or asks for clarification. Open the cited article and check that the wording answers the actual question. Matching words cannot establish accuracy.
4. Choose **Generate draft**. Review the selected sources, unsupported claims, recipient and proposed text. Editing the draft clears approval. Check the review box and choose **Insert and preview**. This rechecks consent and sources and appends the accepted text to your existing email. Confirm the complete message in preview. Editing again requires a fresh preview. Sending or scheduling is a separate inbox action.
5. **Discard draft** keeps your previous email. If sources or permissions change, reopen the assistant and select current sources. Manual replies remain available when drafting fails. Accepted text follows the inbox editor’s existing draft recovery rules.

The server constructs the text locally. A connected provider can choose between a focused question and broader feedback using only the action, topic category and a match flag. Source and recipient text stay local during generation. Each generation attempt counts toward the shared 100 daily reviews. Checking sources and inserting a draft use no extra reviews. A connected provider may charge for generation.

**API and rollback.** Owners update one action with `PUT /api/v1/assistant` and `{"enabled":true,"communication":{"kind":"reply","enabled":true}}`. The other kinds are `proposal` and `knowledge`. Read eligible sources at `GET /api/v1/assistant/communications/{thread}`. Under that path, POST the selection to `/draft` and the selection with its source fingerprint to `/check`. Neither endpoint sends, schedules or saves a message. Uncheck one action to revoke it or disable the assistant to clear all three opt-ins. Settings changes invalidate outstanding reviews. Messages already inserted in the editor and scheduled emails remain under normal inbox controls. No migration or queue change is needed.

## Invoice and receipt extraction

The workspace owner enables the assistant and selects **Settings → Workspace → Workspace assistant → Allow document extraction**. It starts off. Staff need `expenses:read` and `expenses:write`. API keys, portal sessions and roles restricted to CRM records cannot use the reader.

### Runtime and limits

Rebuild the API image for this release. It includes Poppler utilities and Tesseract with English recognition data. On a Linux host outside Docker, install `poppler-utils`, `tesseract-ocr` and English OCR data (on Ubuntu, `tesseract-ocr-eng`). Check that the API user can run `pdftotext`, `pdftoppm` and `tesseract`. The reader uses a POSIX shell with CPU and address-space limits. The standard manual expense form remains available if a tool is missing.

Processing runs on the API host, including when an external assistant model is connected. The reader accepts a PDF of up to five pages, a JPEG or a PNG. Each upload is limited to 5 MiB. The API admits two jobs per process. Each decoder has a 512 MiB address-space limit, eight CPU seconds, a ten-second timeout and bounded output. The job has 25 seconds for document decoding. Text pages use layout-preserving extraction. Pages with little text and image uploads use OCR. Use a clear, upright copy with legible labels.

### Review and save

1. Open **Expenses → Read invoice or receipt**. Pick one document. Review source excerpts, page numbers and confidence labels against the original. High confidence indicates a recognized field pattern. It does not establish accuracy. OCR fields and inferred lines require particular care.
2. Verify vendor, reference, date and currency. Enter an ambiguous date manually. Several currencies or an unqualified dollar symbol leave the currency unresolved. Use a supported three-letter code and enter amounts with the appropriate decimal places.
3. Check up to 20 net line descriptions and amounts. Add missing lines and remove stray entries. Enter the tax amount and rate, or zero for both when exempt. The amount field holds the gross total including tax. The existing single-rate expense calculation and the sum of net lines plus tax must agree exactly. Use the ordinary workflow if multiple rates, credits or unusual rounding cannot be represented.
4. Select the payment method. For a supplier invoice payable later, choose **Vendor bill (pay later)** and enter its due date. Use procurement separately for purchase-order matching. Choose **Attach Receipt** if you want to keep the original. Reading alone creates no attachment.
5. Check the confirmation box, then choose **Confirm and save draft**. Editing clears the check. The draft includes reviewed lines in its accounting notes. It has no approval, vendor payment or accounting posting. Review and submit separately through Expenses.

### Recovery and API

Each new processing attempt uses one of the shared 100 daily reviews. Identical retries by the same staff member within the same settings revision can reuse an in-flight job or a recent result on that API instance. The API caches up to 32 results with source excerpts in process memory for ten minutes. A failed job can be retried. No raw document is added to storage unless the reviewer attaches it.

The server checks the original file digest and normalized vendor and reference. Without a reference it also checks vendor, date, currency and total. If a retry reports an existing expense or an attachment upload fails after saving, inspect **Expenses** before trying again. A duplicate warning requires manual investigation. Choose **Close** to discard an unsaved review. Disable document extraction to invalidate open reviews. Saved drafts and attachments follow existing expense permissions and backup rules.

Use `PUT /api/v1/assistant` with `{"enabled":true,"documentExtraction":true}` to opt in. Under `/api/v1/assistant/documents`, GET reports availability, POST raw file bytes to `/extract` for proposals and POST the corrected fields, net lines, tax, signed review token and explicit confirmation to `/confirm`. See OpenAPI for the strict draft schema. Tokens expire after ten minutes and are scoped to the reviewer, workspace and settings revision.

## Collections assistant

Enable the workspace assistant under **Settings → Workspace → Workspace assistant**. The owner can turn on **Allow report questions** and **Allow overdue invoice review** independently. Open **Reports → Collections assistant** as a staff member with `reports:read`, `invoices:read` and `payments:read`. API keys and CRM-only roles cannot use this tab.

Both tools run locally, even with a connected model. Neither sends questions, customer names or balances to a provider. Each valid question preview and each overdue list uses one of the 100 daily workspace reviews. Asking for clarification, running the reviewed report and dismissing a suggestion use no further reviews. The allowance resets at midnight UTC.

### Ask about collections

1. Choose an example or enter a question such as “How much did we bill and collect in NGN by customer in March 2024?” Use a calendar month and year, a year, an ISO range such as “2024-03-01 to 2024-03-31” or “last 30 complete dates”. A phrase such as `for "Acme"` matches part of the customer name. Check for multiple matches. A missing currency keeps separate totals for each currency.
2. Choose **Preview definition**. Check the issue dates, customer filter, grouping, currency, measures and comparison. The source is the custom collections report. It measures receipts through day 30 after invoice issue. Recent issue dates without that much follow-up are excluded from both comparison periods. “Open at day 30” can differ from the balance today. Use **AR Aging** for a dated receivables view.
3. Choose **Run reviewed report**. Open any available figure to inspect its source ledger and follow invoice or payment links. The assistant cannot save, share, schedule or export a report. Use **Custom reports** for the ordinary controls and their existing permissions.

Questions use a limited English and French vocabulary. Unsupported wording or an ambiguous date, currency or grouping requires clarification. Edits clear the preview. Previews expire after ten minutes, on a UTC date change or after assistant settings change. If interrupted, reopen the tab and preview the question again. No question history is saved.

### Review overdue invoices

Choose **Review overdue invoices**. The list shows the five oldest eligible open invoices with positive balances, using the workspace calendar day. An invoice must be at least seven days overdue. A reminder or net successful payment within the past seven days pauses its suggestion. High confidence means at least 30 days overdue. Medium confidence means 7–29 days. These labels reflect age, not a prediction of payment. Amounts retain the invoice currency and never determine order.

Check each linked invoice for disputes, arrangements or recent activity before deciding what to do. **Dismiss** hides a row from the current list. Restore dismissed rows or run a fresh review to see current eligibility. Reviewing never sends a reminder, modifies a balance, assigns leads or merges records. A built-in check disables suggestions when the rules fail the [synthetic comparison](roadmap/phase-six-checks.md#ai06--overdue-invoice-review). Owners can turn either tool off immediately. Disabling the whole assistant clears both opt-ins. The ordinary reports and invoice pages remain available.

The staff API exposes availability at `GET /api/v1/assistant/collections`. Under that path, POST a question to `/preview`, then the returned query and token with `confirmed` set to true to `/run`. POST an empty JSON object to `/priorities` for a fresh review. See OpenAPI for request schemas.

# CRM Studio — Operations, Installation, Backup & Disaster Recovery Runbook

This runbook covers production installation, upgrades, automated/manual backups, server-to-server migrations, and disaster recovery for **CRM Studio**.

---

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
git checkout v1.0.0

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

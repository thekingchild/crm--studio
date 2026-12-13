# Deploying CRM Studio (Docker / Coolify / Easypanel)

CRM Studio ships as a single-deployment Docker Compose stack where **only the `web` container** needs to be exposed via your reverse proxy. Nginx serves the React frontend and proxies `/api` (including `/api/docs` Scalar UI and `/api/openapi.json`), `/health`, and `/mcp` internally to the Hono API.

## Services Included

- `web`: Nginx + React 19 Vite SPA (port `80`)
- `api`: Node.js 22 + Hono REST API, OpenAPI 3.1/Scalar docs & Streamable HTTP MCP Server (internal port `4000`)
- `worker`: BullMQ background processor (PDFs, Email, Meta WhatsApp Cloud API, Outgoing Webhooks, Recurring Invoices, PerfexCRM Imports)
- `postgres`: PostgreSQL 16 (persistent `pg_data` volume)
- `redis`: Redis 7 with AOF persistence (`redis_data` volume)
- `gotenberg`: Gotenberg 8 Chromium HTML-to-PDF sidecar (internal only)
- `pg_backup` _(optional profile `backups`)_: Automated nightly `pg_dump` with retention rotation & optional S3/R2 upload

## Deploying on Coolify (< 5 minutes)

1. Create a new **Docker Compose** resource pointing to this Git repository and set the Compose file path to `deploy/docker-compose.yml`.
2. In Coolify's **Domains** section, attach your HTTPS domain (e.g., `https://crm.yourdomain.com`) to the `web` service (port `80`).
3. Set required Environment Variables:
   - `APP_URL=https://crm.yourdomain.com`
   - `POSTGRES_PASSWORD=<strong-random-password>`
   - `SESSION_SECRET=<64-char-hex>` (generate via `openssl rand -hex 32`)
   - `ENCRYPTION_KEY=<64-char-hex>` (generate via `openssl rand -hex 32`)
4. Click **Deploy**. Verify readiness at:
   - Liveness: `https://crm.yourdomain.com/health/live`
   - Full Readiness (DB, Redis, Gotenberg, Storage): `https://crm.yourdomain.com/health/ready`
   - Interactive OpenAPI 3.1 / Scalar API Docs: `https://crm.yourdomain.com/api/docs`

## Deploying on Easypanel (< 5 minutes)

1. Import `deploy/easypanel-template.json` (or create a **Compose** service using `deploy/docker-compose.yml`).
2. Expose only the `web` service on port `80` with your custom domain and automatic SSL.
3. Configure `APP_URL`, `POSTGRES_PASSWORD`, `SESSION_SECRET`, and `ENCRYPTION_KEY`, then deploy.

## Workspace backups

Owners can configure off-site backups under **Settings → Backup & Restore → Scheduler & Retention → Configure S3**. The API encrypts the key pair with `ENCRYPTION_KEY`. No backup bucket credentials are required in Compose. Keep the server key and a recovery copy of the bucket credentials separately. See the [off-site recovery instructions](../docs/OPERATIONS.md#store-portable-archives-off-site).

## Automated PostgreSQL Backups & Restore

Enable the nightly backup sidecar container (runs daily at 03:00 UTC with 14-day retention):

```bash
docker compose -f deploy/docker-compose.yml --profile backups up -d
```

Manual backup & restore:

```bash
# Run on-demand backup
DATABASE_URL="postgresql://..." ./deploy/scripts/backup-postgres.sh

# Restore from a gzipped backup
DATABASE_URL="postgresql://..." ./deploy/scripts/restore-postgres.sh ./backups/crmstudio_20261208_030000.sql.gz
```

## PerfexCRM Migration (Web Wizard or CLI)

- **Web Wizard:** Go to **Settings → PerfexCRM Import** to upload a `.sql` dump + `uploads/` ZIP or connect directly to a read-only MySQL instance, run a dry-run preview, execute idempotent import, and inspect the Financial Reconciliation Report.
- **CLI:**
  ```bash
  # Dry-run preview
  pnpm --filter @crm-studio/api perfex:migrate -- --sql /path/to/perfex.sql --uploads /path/to/uploads.zip --dry-run

  # Live idempotent import
  pnpm --filter @crm-studio/api perfex:migrate -- --sql /path/to/perfex.sql --uploads /path/to/uploads.zip
  ```

## Connecting AI Agents via Native MCP

Create a scoped API key in **Settings → API, Webhooks & MCP**, then connect:

- **Streamable HTTP (native):** `https://crm.yourdomain.com/mcp` with `Authorization: Bearer crm_live_...`
- **Desktop Stdio Bridge (`@crm-studio/mcp-stdio`):**
  ```json
  {
    "mcpServers": {
      "crm-studio": {
        "command": "npx",
        "args": ["-y", "@crm-studio/mcp-stdio"],
        "env": {
          "CRM_STUDIO_URL": "https://crm.yourdomain.com",
          "CRM_STUDIO_API_KEY": "crm_live_..."
        }
      }
    }
  }
  ```

## Local Development with Docker Services Only

```bash
docker compose -f deploy/docker-compose.yml up -d postgres redis gotenberg
cp .env.example .env
pnpm dev
```

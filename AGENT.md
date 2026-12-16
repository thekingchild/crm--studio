# AGENT.md — AI Agent Guide for CRM Studio

This document is the authoritative technical reference for AI coding agents, DevOps automation agents, and MCP clients operating on **CRM Studio** (`v1.0.0`). Read this file before modifying code, installing, backing up, restoring, or deploying the application.

---

## 1. Application Overview

**CRM Studio** is a single-deployment, self-hosted **CRM, Project Management, Invoicing, Payments, Client Portal, Helpdesk & Analytics** platform designed for agencies, studios, and B2B teams.

### Tech Stack

- **Frontend (`apps/web`)**: React 19 + TypeScript + Vite 6 SPA, `@tanstack/react-query`, Lucide icons, TipTap rich text editor, custom Gr8r Studio CSS token system (`apps/web/src/styles/tokens.css`).
- **API (`apps/api`)**: Node.js 22 + Hono REST API (`/api/v1/*`), OpenAPI 3.1 + Scalar docs (`/api/docs`), Server-Sent Events (`/api/v1/realtime/events`), Public client links (`/p/*`, `/kb/*`), Authenticated Client Portal (`/api/v1/portal/*`), Native Streamable HTTP MCP Server (`/mcp`).
- **Background Worker (`apps/worker`)**: BullMQ + Redis 7 processor running 7 queues (`crm-email`, `crm-whatsapp`, `crm-pdf`, `crm-billing`, `crm-helpdesk`, `crm-migrations`, `crm-webhooks`) plus scheduled crons (recurring invoices, overdue reminders, contract renewals, IMAP piping, scheduled backups).
- **Database (`packages/db`)**: PostgreSQL 16 + Drizzle ORM (`drizzle-orm`, `postgres`), SQL migrations in `packages/db/drizzle/`.
- **Shared Contracts (`packages/shared`)**: Zod validation schemas, DTO interfaces, integer minor-unit money math (`money.ts`), document numbering (`numbering.ts`), RBAC permissions (`constants.ts`, `auth.ts`), dashboard types (`dashboard.ts`).
- **PDF Engine (`packages/pdf-templates`)**: HTML/CSS invoice, estimate, proposal, contract, receipt & report templates rendered to PDF via Gotenberg 8 Chromium sidecar.
- **MCP Stdio Bridge (`packages/mcp-stdio`)**: Local desktop stdio-to-HTTP bridge for connecting Claude Desktop / IDE agents to `/mcp`.

---

## 2. Monorepo Layout & Key Files

```text
apps/
  api/
    src/app.ts                     # Hono app assembly, middleware order, route mounts
    src/config/env.ts              # Zod-validated environment variables
    src/routes/                    # Route modules (auth, dashboard, portal, crm, pm, billing, payments, engagement, helpdesk, reports, backups, platform, migrations, files, search, realtime, security-access)
    src/services/                  # Business logic & dual stores (Drizzle*Store + Memory*Store)
    src/cli/perfex-migrate.ts      # CLI PerfexCRM SQL + uploads migration tool
  web/
    src/App.tsx                    # WorkspaceShell, public route matcher, theme/accent/density hydration
    src/lib/router.ts              # Clean URL path routing (/profile, /settings/:section, /projects/:id/:tab, etc.)
    src/components/Charts.tsx      # Interactive SVG grouped bar, donut & pipeline funnel charts
    src/features/dashboard/        # Permission-aware StaffDashboardPage
    src/features/profile/          # Staff UserProfilePage (identity, prefs, notifications, 2FA/sessions)
    src/features/portal/           # Client PortalApp, ClientDashboard, ClientProfilePage
    src/features/                  # Feature modules (auth, crm, pm, billing, payments, engagement, helpdesk, notifications, reports, platform)
    src/styles/tokens.css          # Gr8r Studio design tokens (light/dark, accent, compact density)
  worker/
    src/index.ts                   # BullMQ workers & recurring schedules
    src/imap-poller.ts             # Inbound email-to-ticket IMAP poller
packages/
  db/
    src/schema/                    # Drizzle tables (core, pm, crm, billing, payments, engagement, operations, platform)
    src/migrate.ts                 # Programmatic migration runner (called when AUTO_MIGRATE=true)
    src/seed.ts                    # Optional development seeder
    drizzle/                       # Versioned SQL migrations
  shared/
    src/constants.ts               # APP_NAME, APP_VERSION, PERMISSIONS catalog, CURRENCY_META
    src/auth.ts                    # Auth, RBAC, UserPreferencesDto, profile schemas
    src/dashboard.ts               # StaffDashboardSummaryDto
    src/engagement.ts              # Proposals, Contracts, PortalSessionPayload, ClientPortalPreferencesDto
    src/money.ts                   # Integer minor-unit math & FX conversion (NEVER use floats for money)
  pdf-templates/                   # Gotenberg client & 4 distinct PDF templates
  mcp-stdio/                       # Stdio bridge for /mcp
deploy/
  docker-compose.yml               # Production single-deployment stack (+ optional `backups` profile)
  Dockerfile.api / .web / .worker  # Multi-stage production builds
  nginx.conf                       # SPA static host + /api, /health, /mcp reverse proxy
  easypanel-template.json          # One-click Easypanel blueprint
  scripts/backup-postgres.sh       # Verified pg_dump custom format + rotation + optional S3/R2 upload
  scripts/restore-postgres.sh      # Atomic pg_restore (--single-transaction) for .dump and .sql.gz
docs/
  OPERATIONS.md                    # Full install, upgrade, backup, restore & disaster recovery runbook
  ARCHITECTURE.md                  # Deep system design, queues, security & data flow
```

---

## 3. Installation & Running

### Prerequisites

- **Node.js >= 20** (Node 22 LTS recommended; see `.nvmrc`)
- **pnpm 10+** (`packageManager: pnpm@10.32.1`)
- **Docker & Docker Compose** (for PostgreSQL 16, Redis 7, Gotenberg 8 in local dev or full production deploy)

### Local Development Setup

```bash
# 1. Install workspace dependencies
pnpm install

# 2. Create environment file
cp .env.example .env
# Generate strong secrets for SESSION_SECRET and ENCRYPTION_KEY:
# openssl rand -hex 32

# 3. Start backing infrastructure containers (Postgres, Redis, Gotenberg)
docker compose -f deploy/docker-compose.yml up -d postgres redis gotenberg

# 4. Build workspace packages (required before API/web if shared/db changed)
pnpm --filter @crm-studio/shared build
pnpm --filter @crm-studio/db build
pnpm --filter @crm-studio/pdf-templates build

# 5. Run database migrations (API also runs them automatically when AUTO_MIGRATE=true)
pnpm db:migrate

# 6. Start API + Web (or include Worker with dev:all)
pnpm dev          # API (:4000) + Web (:5173)
pnpm dev:all      # API (:4000) + Worker + Web (:5173)
```

### Production Single-Deployment (Docker / Coolify / Easypanel)

Only the `web` service (port `80`, mapped to `${APP_PORT:-8080}`) should be exposed publicly. Nginx serves the built SPA and proxies `/api`, `/health`, and `/mcp` internally to `api:4000`.

```bash
# Required env vars in production:
#   APP_URL=https://crm.yourdomain.com
#   POSTGRES_PASSWORD=<strong-password>
#   SESSION_SECRET=<64-char-hex>
#   ENCRYPTION_KEY=<64-char-hex>

docker compose -f deploy/docker-compose.yml up -d --build

# Enable automated nightly PostgreSQL backups (03:00 UTC, 14-day retention):
docker compose -f deploy/docker-compose.yml --profile backups up -d
```

### Health & Verification Endpoints

- **Liveness**: `GET /health/live` → `200 OK` (fast process check)
- **Readiness**: `GET /health/ready` or `GET /health` → checks PostgreSQL, Redis, Gotenberg, and File Storage (`200` when all healthy, `503` if degraded)
- **Metadata**: `GET /api/v1/meta` → version, capabilities, deployment mode
- **OpenAPI / Scalar UI**: `GET /api/docs` and `GET /api/openapi.json`

---

## 4. Critical Environment Variables

| Variable                                                                            | Required     | Default                  | Purpose                                                                                                                                                                            |
| ----------------------------------------------------------------------------------- | ------------ | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `APP_URL`                                                                           | Yes (prod)   | `http://localhost:5173`  | Public origin used for CORS, CSRF validation, OAuth callbacks, public links & emails                                                                                               |
| `DATABASE_URL`                                                                      | Yes          | —                        | PostgreSQL 16 connection URI                                                                                                                                                       |
| `REDIS_URL`                                                                         | Yes          | `redis://localhost:6379` | Redis 7 URL for BullMQ queues, rate limits, brute-force guard, SSE pub/sub                                                                                                         |
| `GOTENBERG_URL`                                                                     | Yes          | `http://localhost:3000`  | Internal Gotenberg 8 Chromium PDF renderer                                                                                                                                         |
| `SESSION_SECRET`                                                                    | Yes (prod)   | dev fallback             | 64-char hex secret for session/CSRF signing                                                                                                                                        |
| `ENCRYPTION_KEY`                                                                    | **CRITICAL** | dev fallback             | 64-char hex AES-256-GCM master key encrypting all stored secrets (SMTP, WhatsApp, Paystack/Flutterwave, Google OAuth, Turnstile, Customer Vault, TOTP). **Back this up securely!** |
| `AUTO_MIGRATE`                                                                      | No           | `true`                   | Runs Drizzle SQL migrations on API startup                                                                                                                                         |
| `STORAGE_DRIVER`                                                                    | No           | `local`                  | `local` (Docker volume `uploads_data`) or `s3` (Cloudflare R2 / MinIO / AWS S3)                                                                                                    |
| `STORAGE_LOCAL_DIR`                                                                 | When `local` | `./uploads`              | Local upload directory (`/app/uploads` in Docker)                                                                                                                                  |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | When `s3`    | —                        | S3-compatible object storage credentials                                                                                                                                           |

> **WARNING on `ENCRYPTION_KEY`**: Losing `ENCRYPTION_KEY` makes encrypted secrets inside PostgreSQL backups unreadable. When migrating to a new server with a different `ENCRYPTION_KEY`, always use an **in-app portable backup archive with a Migration Passphrase** (Section 5.1) — or carry over the exact same `ENCRYPTION_KEY`.

---

## 5. Backup, Restore & Disaster Recovery (Vitals)

CRM Studio provides **two complementary backup & restore systems**. See [docs/OPERATIONS.md](docs/OPERATIONS.md) for complete step-by-step runbooks.

### 5.1 In-App Portable Workspace Backups (Server-to-Server Migration Ready)

- **UI**: **Settings → Backup & Restore** (requires `backups:manage`).
- **API Endpoints**:
  - `GET /api/v1/backups` — list backup runs & schedule settings
  - Owner-only **Scheduler & Retention → Configure S3** uses `GET /api/v1/backups/s3` and POST to `/test` and `/activate` under that path. This selects S3 for manual and scheduled runs without a restart. Preserve encrypted connection history on in-place restore. Exclude it from portable archives and reconnect on a fresh server.
  - `PUT /api/v1/backups/settings` — configure automated schedule (`daily` / `weekly` / `monthly`), retention count & days, include files, include encrypted secrets, default migration passphrase
  - `POST /api/v1/backups/run` — trigger on-demand full workspace archive (`.json.gz` with SHA-256 checksum header `X-Backup-Checksum`)
  - `GET /api/v1/backups/:id/download` — download verified archive
  - `POST /api/v1/backups/validate` — dry-run integrity & passphrase check before restoring
  - `POST /api/v1/backups/restore` — restore archive into an existing workspace
  - `POST /api/v1/backups/retention/run` — prune expired runs
- **Fresh-Install Direct Restore (Moving to a Brand-New Server)**:
  - Active **ONLY** when `needsSetup === true` (before first-run setup):
    - `POST /api/v1/auth/setup/restore/validate`
    - `POST /api/v1/auth/setup/restore`
  - Also accessible directly in the first-run Setup Wizard UI ("Restore from Backup Archive").
  - Supply the **Migration Passphrase** used when creating the backup so secrets are re-encrypted seamlessly under the destination server's `ENCRYPTION_KEY`.

### 5.2 PostgreSQL-Level Backups & Atomic Restore

- **Automated Nightly Sidecar**:
  ```bash
  docker compose -f deploy/docker-compose.yml --profile backups up -d
  ```
  Runs `./deploy/scripts/backup-postgres.sh` daily at `03:00 UTC`, writes `pg_dump --format=custom --compress=9`, verifies archive TOC with `pg_restore --list` before pruning old backups (`BACKUP_RETENTION_DAYS=14`), and optionally uploads to `S3_BACKUP_BUCKET`.
- **Manual Backup**:
  ```bash
  DATABASE_URL="postgresql://user:pass@host:5432/crmstudio" ./deploy/scripts/backup-postgres.sh
  ```
- **Manual Atomic Restore** (supports `.dump` and legacy `.sql.gz`):
  ```bash
  # Stop worker & api first to avoid write contention
  docker compose -f deploy/docker-compose.yml stop api worker
  DATABASE_URL="postgresql://user:pass@host:5432/crmstudio" ./deploy/scripts/restore-postgres.sh ./backups/crmstudio_YYYYMMDD_HHMMSS.dump
  docker compose -f deploy/docker-compose.yml start api worker
  ```
- **Uploaded Files**: When `STORAGE_DRIVER=local`, also back up the Docker volume `uploads_data` (`/app/uploads`). When `STORAGE_DRIVER=s3`, configure bucket versioning/replication on R2/S3.

### 5.3 PerfexCRM Migration Engine

- **Web Wizard**: **Settings → PerfexCRM Import** (`migrations:run`).
- **CLI**:
  ```bash
  pnpm --filter @crm-studio/api perfex:migrate -- --sql /path/to/perfex.sql --uploads /path/to/uploads.zip --dry-run
  pnpm --filter @crm-studio/api perfex:migrate -- --sql /path/to/perfex.sql --uploads /path/to/uploads.zip
  ```

---

## 6. Security, Authentication & Permissions Model

- **Staff Auth (`/api/v1/auth/*`)**:
  - Password hashing: `scrypt` (`apps/api/src/lib/crypto.ts`).
  - Sessions: HTTP-only `crm_studio_session` cookie (SHA-256 hashed in `sessions` table), multi-device session listing/revocation, RFC 6238 TOTP 2FA with replay protection, Google OAuth, Cloudflare Turnstile, brute-force rate limiting, Origin/Referer CSRF protection.
  - Self-service Profile & Preferences: `GET /api/v1/auth/profile`, `PATCH /api/v1/auth/profile`, `POST /api/v1/auth/change-password`.
- **Client Portal Auth (`/api/v1/portal/*`)**:
  - Separate `crm_studio_portal_session` cookie strictly bound to `(workspaceId, customerId, contactId)`.
  - Supports password login, one-time Magic Links, Google OAuth, and configurable Client Self-Registration (`/portal/register`) with `auto` or `manual` approval.
  - Self-service Profile & Preferences: `GET /api/v1/portal/profile`, `PATCH /api/v1/portal/profile`, `POST /api/v1/portal/profile/password` (only `isPrimary` contacts can edit company billing details).
- **RBAC Permissions**:
  - Authoritative list lives in `packages/shared/src/constants.ts` (`PERMISSIONS` + `PERMISSION_CATALOG`).
  - System roles: `owner` (always full permissions, immutable), `admin`, `member`, `guest`, plus unlimited custom roles via `roles:manage`.
  - Both API routes (`requirePermission(...)` / `requireAnyPermission(...)`) AND dashboards (`GET /api/v1/dashboard/summary`, `GET /api/v1/portal/dashboard`) enforce strict server-side permission filtering.
- **API Keys & MCP (`/api/v1/*`, `/mcp`)**:
  - [Remote OAuth and personal connections](docs/REMINDERS-AND-MCP.md) use live staff permissions and record access. Forward OAuth discovery metadata to the API. The billing worker checks for reminder alerts every minute.
  - Scoped keys (`crm_live_*`) passed as `Authorization: Bearer crm_live_...`, subject to per-key scopes, rate limits, and `Idempotency-Key` deduplication.
  - Outgoing webhooks are HMAC-SHA256 signed and guarded by DNS/IP SSRF protection (`apps/api/src/lib/ssrf.ts`).

---

## 7. Engineering Rules & Conventions for AI Agents

When modifying CRM Studio, **always follow these invariants**:

1. **Rebuild Workspace Libraries After Editing `packages/*`**:
   `apps/api`, `apps/worker`, and `apps/web` import compiled types/code from `packages/shared/dist`, `packages/db/dist`, and `packages/pdf-templates/dist`. Whenever you edit `packages/shared`, `packages/db`, or `packages/pdf-templates`, run:
   ```bash
   pnpm --filter @crm-studio/shared build
   ```
   (or `pnpm build`) before typechecking or testing downstream apps.
2. **ESM Relative Imports Use `.js` Extensions**:
   TypeScript uses NodeNext/ESM resolution — internal relative imports in `packages/*` and `apps/*` must end in `.js` (e.g., `import { foo } from './bar.js';`).
3. **Dual-Store Architecture for Testability**:
   Every API store has both a `Drizzle*Store` (PostgreSQL) and a `Memory*Store` (in-memory for fast deterministic Vitest runs without Docker). Any new store method MUST be implemented in **both** Drizzle and Memory implementations!
4. **Integer Minor-Unit Money Math Only**:
   All monetary amounts are stored and computed in integer minor units (e.g., kobo/cents: `bigint` in Postgres, `number` in TS) using helpers in `packages/shared/src/money.ts`. Never store currency amounts as floating-point decimals.
5. **Preserve Security Guards**:
   - Sanitize all rendered HTML (`apps/api/src/lib/sanitize.ts` and `apps/web/src/components/SafeHtml.tsx`).
   - Validate outbound webhook URLs through `ssrf.ts`.
   - Never log secrets, `ENCRYPTION_KEY`, `SESSION_SECRET`, or decrypted credentials.
   - Always scope queries by `workspaceId` (and `customerId` in Client Portal).
6. **Preserve the Gr8r Studio Design System**:
   Use CSS variables from `apps/web/src/styles/tokens.css` (`--surface`, `--surface-2`, `--border`, `--text`, `--accent`, `--green`, `--amber`, `--red`) so Light, Dark, Accent Swatch, and Compact Density preferences work seamlessly everywhere.
7. **Schema Changes Require Drizzle Migrations**:
   When adding/altering columns in `packages/db/src/schema/*`, generate a migration with `pnpm db:generate` and ensure `apps/api/src/services/backup-service.ts` includes any new workspace tables in its export/restore graph!

---

## 8. Standard Verification Commands

Always run these before committing or releasing:

```bash
pnpm build        # Builds all packages and production web bundle
pnpm typecheck    # Strict TypeScript check across all 7 workspace projects
pnpm test         # Vitest suite across shared, db, pdf-templates, mcp-stdio, worker, api
pnpm lint         # ESLint across the entire repo
pnpm format:check # Prettier formatting check
```

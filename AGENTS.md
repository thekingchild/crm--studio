# AGENTS.md

> **Primary AI Agent Guide**: See [AGENT.md](./AGENT.md) for the complete architecture, installation, backup/restore, security, RBAC, and engineering reference.

## Quick Reference for Coding & Ops Agents

- **Monorepo**: pnpm workspaces (`apps/web`, `apps/api`, `apps/worker`, `packages/shared`, `packages/db`, `packages/pdf-templates`, `packages/mcp-stdio`).
- **Build shared packages after editing `packages/*`**: `pnpm --filter @crm-studio/shared build` (or `pnpm build`).
- **Verify changes**: `pnpm typecheck && pnpm test && pnpm lint && pnpm build`.
- **Dual-store rule**: Implement store changes in both `Drizzle*Store` and `Memory*Store` so zero-DB Vitest suites remain green.
- **Money rule**: Integer minor units only (`packages/shared/src/money.ts`).
- **Backup & Restore**:
  - In-app portable encrypted archives (including Fresh-Install Server Restore): **Settings → Backup & Restore** (`/api/v1/backups/*` and `/api/v1/auth/setup/restore`).
  - PostgreSQL custom-format dumps: `./deploy/scripts/backup-postgres.sh` & `./deploy/scripts/restore-postgres.sh` (or `docker compose -f deploy/docker-compose.yml --profile backups up -d`).
  - Always safeguard `ENCRYPTION_KEY` or export with a Migration Passphrase.
- **Deep Docs**:
  - [AGENT.md](./AGENT.md) — Full agent handbook
  - [docs/OPERATIONS.md](./docs/OPERATIONS.md) — Installation, upgrades, backup, restore & DR runbook
  - [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) — System architecture, API modules, queues & portal security
  - [deploy/README.md](./deploy/README.md) — Docker / Coolify / Easypanel deployment guide

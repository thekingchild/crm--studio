# CRM Studio

A calm, structured **CRM, Project Management, Invoicing, Payments, Client Portal & Helpdesk** workspace — preserving Gr8r Studio's visual design system in React 19 + TypeScript with a Hono API, PostgreSQL 16, Redis/BullMQ, and Gotenberg PDF engine.

Designed for **single-deployment self-hosting** on **Docker, Coolify, and Easypanel** (with clean future SaaS extensibility).

## Highlights

- **[Media library](docs/MEDIA.md)** supports private uploads, team sharing, revocable public URLs, workspace quotas, grid and list galleries and scoped MCP tools.
- **[Reminders and personal connections](docs/REMINDERS-AND-MCP.md)** covers recurring alerts, subscription reports, OAuth for remote MCP clients and personal API keys.
- **[Prospect demos and appearance](docs/DEMO-AND-APPEARANCE.md)** offer isolated professional services and insurance broker examples, scheduled resets, workspace colors and personal overrides.
- **[Insurance brokerage rehearsal](docs/INSURANCE-REHEARSAL.md)** covers placements, premium collections, client money and reconciliation with synthetic records. Live activation remains disabled.
- **[Contact privacy requests](docs/OPERATIONS.md#contact-privacy-and-retention)** support reviewed exports and erasure, retention previews, holds and same-workspace restore protection.
- **Staff sign-in policies** support required authenticators by role, grace periods, optional network restrictions and [audited recovery](docs/OPERATIONS.md#staff-sign-in-policy-and-recovery).
- **CRM record access** lets owners limit selected roles to customers and opportunities by ownership, team or department. Review the [pilot coverage and field controls](docs/roadmap/phase-five-checks.md#sec02--customer-and-opportunity-access) before enabling it.
- **Interactive Permission-Aware Dashboards**: Executive command center for staff (revenue/cashflow charts, invoice status breakdown, sales pipeline funnel, task velocity, project health, support queue, action center & widget customization) and a dedicated Client Portal dashboard with billing charts, project milestones, and one-click actions.
- **User & Client Profiles + Preferences**: Self-service staff profile (`/profile`) and client portal profile with persistent theme, accent color, interface/sidebar density, regional formatting, granular notification preferences, password management, TOTP 2FA, and active session controls.
- **Full CRM, PM & Engagement Suite**: Customer 360°, encrypted credential vault, leads Kanban pipeline, web-to-lead forms, projects (Board/List/Table/Calendar/Timeline/Files/Financials), block-based proposals, contracts with legal e-signatures, estimates, invoices, credit notes, recurring billing, expenses & time tracking.
- **Payments, Helpdesk & AI/Developer Platform**: Paystack, Flutterwave & offline bank proof verification; Helpdesk with SLA tracking & Knowledge Base; Unified Email & Meta WhatsApp notifications; OpenAPI 3.1/Scalar docs (`/api/docs`), scoped API keys, outgoing webhooks, PerfexCRM migration engine, full portable Backup & Restore, and native MCP server (`/mcp`).

## Monorepo Structure

```text
apps/
  web/                React 19 + TypeScript + Vite SPA (Gr8r Studio CSS design system)
  api/                Hono REST API (/api/v1), Public URLs (/p/*), Webhooks, MCP Server (/mcp)
  worker/             BullMQ background workers (PDFs, Email, Meta WhatsApp, Billing, Helpdesk, Migrations)
packages/
  db/                 PostgreSQL 16 + Drizzle ORM schema, migrations, seeders
  shared/             Shared types, integer minor-unit money math, document numbering, RBAC permissions
  pdf-templates/      HTML/CSS print templates + Gotenberg Chromium PDF client
  mcp-stdio/          Stdio bridge for desktop AI clients connecting to /mcp
deploy/
  docker-compose.yml  Coolify & Easypanel single-deployment stack (+ nightly backup profile)
  Dockerfile.*        Multi-stage production images
  nginx.conf          SPA + /api, /health, /mcp reverse proxy
  scripts/            Verified PostgreSQL backup & atomic restore scripts
```

## Quick Start (Local Development)

Requires Node.js 20+ and pnpm 10+.

```bash
pnpm install
cp .env.example .env

# Start Postgres, Redis, and Gotenberg via Docker
docker compose -f deploy/docker-compose.yml up -d postgres redis gotenberg

# Build shared workspace packages and run migrations
pnpm build
pnpm db:migrate

# Run API + Web in parallel (or `pnpm dev:all` to include background worker)
pnpm dev
```

## Verification Commands

```bash
pnpm typecheck
pnpm test
pnpm lint
pnpm build
```

## Documentation & Guides

- [AI implementation roadmap](docs/roadmap/README.md) lists phased tasks, acceptance checks and instructions for selecting or deferring features.
- **AI Agent Handbook**: [AGENT.md](AGENT.md) (and [AGENTS.md](AGENTS.md)) — Complete technical guide for AI coding agents & MCP integrations.
- **Operations, Backup & Restore Runbook**: [docs/OPERATIONS.md](docs/OPERATIONS.md) — Production installation, upgrades, portable archives, PostgreSQL dumps & disaster recovery.
- **System Architecture**: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — Topology, API route map, BullMQ queues & database schema overview.
- **Deployment Blueprints**: [deploy/README.md](deploy/README.md) — Coolify, Easypanel & Docker Compose instructions.
- **Release History**: [CHANGELOG.md](CHANGELOG.md)

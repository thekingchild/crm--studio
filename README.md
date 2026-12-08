# CRM Studio

A calm, structured **CRM, Project Management, and Invoicing** workspace — preserving Gr8r Studio's visual design system in React 19 + TypeScript with a Hono API, PostgreSQL 16, Redis/BullMQ, and Gotenberg PDF engine.

Designed for **single-deployment self-hosting** on **Docker, Coolify, and Easypanel** (with clean future SaaS extensibility).

## Monorepo Structure

```text
apps/
  web/                React 19 + TypeScript + Vite SPA (Gr8r Studio CSS design system intact)
  api/                Hono REST API (/api/v1), Public URLs (/p/*), Webhooks, MCP Server (/mcp)
  worker/             BullMQ background workers (PDFs, Email, Meta WhatsApp Cloud API, Recurring Billing, Perfex Import)
packages/
  db/                 PostgreSQL 16 + Drizzle ORM schema, migrations, seeders
  shared/             Shared types, integer minor-unit money math, document numbering engine, RBAC permissions
  pdf-templates/      HTML/CSS print templates + Gotenberg Chromium PDF client
deploy/
  docker-compose.yml  Coolify & Easypanel single-deployment stack
  Dockerfile.*        Multi-stage production images
  nginx.conf          SPA + /api, /health, /mcp reverse proxy
```

## Quick Start (Local Development)

Requires Node.js 20+ and pnpm 10+.

```bash
pnpm install
cp .env.example .env

# Start Postgres, Redis, and Gotenberg via Docker (optional for UI/API unit tests)
docker compose -f deploy/docker-compose.yml up -d postgres redis gotenberg

# Run API + Web in parallel
pnpm dev
```

## Verification Commands

```bash
pnpm typecheck
pnpm test
pnpm lint
pnpm build
```

## Deployment (Coolify & Easypanel)

See [deploy/README.md](deploy/README.md) for step-by-step instructions.

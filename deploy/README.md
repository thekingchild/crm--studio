# Deploying CRM Studio (Docker / Coolify / Easypanel)

CRM Studio ships as a single-deployment Docker Compose stack where **only the `web` container** needs to be exposed via your reverse proxy. Nginx serves the React frontend and proxies `/api`, `/health`, and `/mcp` internally to the Hono API.

## Services Included

- `web`: Nginx + React 19 Vite SPA (port `80`)
- `api`: Node.js 22 + Hono REST API & MCP Server (internal port `4000`)
- `worker`: BullMQ background processor (PDFs, Email, Meta WhatsApp Cloud API, Recurring Invoices, PerfexCRM Imports)
- `postgres`: PostgreSQL 16 (persistent `pg_data` volume)
- `redis`: Redis 7 with AOF persistence (`redis_data` volume)
- `gotenberg`: Gotenberg 8 Chromium HTML-to-PDF sidecar (internal only)

## Deploying on Coolify

1. Create a new **Docker Compose** resource pointing to this Git repository and set the Compose file path to `deploy/docker-compose.yml`.
2. In Coolify's **Domains** section, attach your HTTPS domain (e.g., `https://crm.yourdomain.com`) to the `web` service (port `80`).
3. Set required Environment Variables:
   - `APP_URL=https://crm.yourdomain.com`
   - `POSTGRES_PASSWORD=<strong-random-password>`
   - `SESSION_SECRET=<64-char-hex>`
   - `ENCRYPTION_KEY=<64-char-hex>`
4. Deploy. Verify readiness at `https://crm.yourdomain.com/health`.

## Deploying on Easypanel

1. Create a new **Compose** service using `deploy/docker-compose.yml`.
2. Expose only the `web` service on port `80` with your custom domain and automatic SSL.
3. Configure the same environment variables (`APP_URL`, `POSTGRES_PASSWORD`, `SESSION_SECRET`, `ENCRYPTION_KEY`) and deploy.

## Local Development with Docker Services Only

To run Postgres, Redis, and Gotenberg in Docker while running `pnpm dev` locally:

```bash
docker compose -f deploy/docker-compose.yml up -d postgres redis gotenberg
cp .env.example .env
pnpm dev
```

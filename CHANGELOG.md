# Changelog

All notable changes to **CRM Studio** are documented in this file.
This project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] — 2026-12-09

First production release of **CRM Studio** — a complete single-deployment, self-hosted CRM, Project Management, Invoicing, Payments, Client Portal, Helpdesk, and AI/MCP platform.

### Added
- **User & Client Profile Pages with Persistent Preferences & Settings**:
  - Staff Profile (`/profile`): Identity & bio, avatar accent palette, timezone, role & granular permission inspector, persistent theme/accent/table-density/sidebar-density/landing-page/date-format settings, dashboard widget preferences, granular notification preferences, password change (with strength meter & other-device sign-out), RFC 6238 TOTP 2FA, and active session management (`GET/PATCH /api/v1/auth/profile`, `POST /api/v1/auth/change-password`).
  - Client Portal Profile (`/portal` → Profile & Settings): Personal contact details, primary-contact company & billing address management, portal module permissions overview, persistent display theme/accent/density/timezone/date-format & email/WhatsApp alert preferences, and self-service portal password setup/change (`GET/PATCH /api/v1/portal/profile`, `POST /api/v1/portal/profile/password`).
- **Interactive Permission-Aware Landing Dashboards**:
  - Staff Command Center (`GET /api/v1/dashboard/summary`): Strictly permission-scoped Finance, CRM, Engagement, Projects & Helpdesk aggregation with interactive range toggles (`30D`, `90D`, `YTD`, `12M`), Action Center attention strip, clickable KPI cards, interactive SVG grouped bar charts (Revenue vs. Collections vs. Expenses with toggleable series & hover tooltips), interactive donut charts (Invoice Status & Task Status/Priority), interactive Sales Pipeline Funnel, quick-complete Tasks widget, Project Health bars, Open Receivables, Support Queue, Activity Feed, and inline widget customization.
  - Client Portal Dashboard (`GET /api/v1/portal/dashboard`): Permission-scoped client overview with Action Required strip, KPI summary cards, 6-month Billing & Payment History interactive bar chart, Invoice Status interactive donut chart, Project Delivery Progress cards, Upcoming Milestones tracker, and quick panels for Invoices, Proposals, Contracts, Estimates, and Support Tickets.
- **AI Agent & Operations Documentation**:
  - Added [AGENT.md](AGENT.md), [AGENTS.md](AGENTS.md), [docs/OPERATIONS.md](docs/OPERATIONS.md), and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) detailing installation, environment variables, dual-store patterns, portable & PostgreSQL backup/restore procedures, server-to-server migration, security/RBAC, and troubleshooting.
- **Complete Platform Capabilities Included in v1.0.0**:
  - Workspace Auth, Setup Wizard, Custom Granular Roles & RBAC, Google OAuth, Cloudflare Turnstile, Client Self-Registration with manual/auto approval.
  - CRM Customer 360°, Encrypted Vault, Contacts, Custom Fields, Leads Pipeline & Web-to-Lead Forms.
  - Project Management (Board, List, Table, Calendar, Timeline, Milestones, Files, Time Tracking, Expenses).
  - Visual Block-Based Proposals, Contracts with Legal E-Signatures, Estimates, Invoices, Credit Notes, Multi-Currency FX, Recurring Billing & 4 Gotenberg PDF Templates.
  - Pluggable Payments (Paystack, Flutterwave, Offline Proof Verification, Refunds & Public Receipts).
  - Unified Email & Meta WhatsApp Cloud API Notifications, Helpdesk with SLA & IMAP Piping, Public Knowledge Base & 7 Ledger-Reconciled Analytics Reports (CSV/PDF).
  - Full Portable Workspace Backup & Restore (with Migration Passphrase & Fresh-Install Restore), Automated PostgreSQL Backup/Restore scripts, PerfexCRM Migration Engine, OpenAPI 3.1/Scalar Docs, Scoped API Keys, Outgoing Webhooks, Realtime SSE Sync, Native MCP Server (`/mcp` + `@crm-studio/mcp-stdio`), and Coolify/Easypanel Docker Compose blueprints.

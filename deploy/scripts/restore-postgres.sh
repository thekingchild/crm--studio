#!/bin/sh
# =====================================================================
# CRM Studio — PostgreSQL 16 Restore Script
# Usage:
#   DATABASE_URL=postgres://... ./deploy/scripts/restore-postgres.sh backups/crmstudio_20261208_030000.sql.gz
# =====================================================================
set -eu

if [ "$#" -lt 1 ]; then
  echo "Usage: $0 <path-to-backup.sql.gz>" >&2
  exit 1
fi

ARCHIVE="$1"
if [ ! -f "${ARCHIVE}" ]; then
  echo "Error: Backup file not found: ${ARCHIVE}" >&2
  exit 1
fi

echo "[crm-studio/restore] Verifying gzip integrity for ${ARCHIVE}..."
gzip -t "${ARCHIVE}"

echo "[crm-studio/restore] Restoring database from ${ARCHIVE}..."
if [ -n "${DATABASE_URL:-}" ]; then
  gunzip -c "${ARCHIVE}" | psql "${DATABASE_URL}" -v ON_ERROR_STOP=1
else
  gunzip -c "${ARCHIVE}" | psql -v ON_ERROR_STOP=1
fi

echo "[crm-studio/restore] Restore completed cleanly."

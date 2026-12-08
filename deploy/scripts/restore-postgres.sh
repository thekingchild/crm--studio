#!/bin/sh
# =====================================================================
# CRM Studio — PostgreSQL 16 Restore Script (.dump custom format & legacy .sql.gz)
# Usage:
#   DATABASE_URL=postgres://... ./deploy/scripts/restore-postgres.sh backups/crmstudio_20261208_030000.dump
# =====================================================================
set -eu

if [ "$#" -lt 1 ]; then
  echo "Usage: $0 <path-to-backup.dump|backup.sql.gz>" >&2
  exit 1
fi

ARCHIVE="$1"
if [ ! -f "${ARCHIVE}" ]; then
  echo "Error: Backup file not found: ${ARCHIVE}" >&2
  exit 1
fi

case "${ARCHIVE}" in
  *.dump)
    echo "[crm-studio/restore] Verifying custom-format archive ${ARCHIVE}..."
    pg_restore --list "${ARCHIVE}" >/dev/null
    echo "[crm-studio/restore] Restoring database atomically from ${ARCHIVE}..."
    if [ -n "${DATABASE_URL:-}" ]; then
      pg_restore --dbname="${DATABASE_URL}" --clean --if-exists --no-owner --no-acl --single-transaction "${ARCHIVE}"
    else
      pg_restore --clean --if-exists --no-owner --no-acl --single-transaction "${ARCHIVE}"
    fi
    ;;
  *.sql.gz)
    echo "[crm-studio/restore] Verifying legacy gzip archive ${ARCHIVE}..."
    gzip -t "${ARCHIVE}"
    echo "[crm-studio/restore] Restoring database from ${ARCHIVE}..."
    if [ -n "${DATABASE_URL:-}" ]; then
      gunzip -c "${ARCHIVE}" | psql "${DATABASE_URL}" --single-transaction -v ON_ERROR_STOP=1
    else
      gunzip -c "${ARCHIVE}" | psql --single-transaction -v ON_ERROR_STOP=1
    fi
    ;;
  *)
    echo "Error: Unsupported backup format (expected .dump or .sql.gz): ${ARCHIVE}" >&2
    exit 1
    ;;
esac

echo "[crm-studio/restore] Restore completed cleanly."

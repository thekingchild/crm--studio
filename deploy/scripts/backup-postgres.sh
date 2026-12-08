#!/bin/sh
# =====================================================================
# CRM Studio — Automated PostgreSQL 16 Backup Script (with Rotation)
# Usage:
#   DATABASE_URL=postgres://... ./deploy/scripts/backup-postgres.sh
#   or PGHOST/PGUSER/PGPASSWORD/PGDATABASE inside Docker backup sidecar.
# =====================================================================
set -eu

BACKUP_DIR="${BACKUP_DIR:-./backups}"
BACKUP_RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
TIMESTAMP="$(date -u +%Y%m%d_%H%M%S)"
FILENAME="crmstudio_${TIMESTAMP}.sql.gz"
TARGET="${BACKUP_DIR}/${FILENAME}"

mkdir -p "${BACKUP_DIR}"

echo "[crm-studio/backup] Starting PostgreSQL backup -> ${TARGET}"

if [ -n "${DATABASE_URL:-}" ]; then
  pg_dump "${DATABASE_URL}" --no-owner --no-acl --clean --if-exists | gzip -9 > "${TARGET}"
else
  pg_dump --no-owner --no-acl --clean --if-exists | gzip -9 > "${TARGET}"
fi

# Verify archive integrity
gzip -t "${TARGET}"
SIZE="$(du -h "${TARGET}" | cut -f1)"
echo "[crm-studio/backup] Backup verified (${SIZE}): ${TARGET}"

# Optional S3 / Cloudflare R2 off-site upload when AWS CLI & S3_BACKUP_BUCKET are configured
if [ -n "${S3_BACKUP_BUCKET:-}" ] && command -v aws >/dev/null 2>&1; then
  ENDPOINT_ARG=""
  if [ -n "${S3_ENDPOINT:-}" ]; then
    ENDPOINT_ARG="--endpoint-url ${S3_ENDPOINT}"
  fi
  # shellcheck disable=SC2086
  aws s3 cp "${TARGET}" "s3://${S3_BACKUP_BUCKET}/postgres/${FILENAME}" ${ENDPOINT_ARG}
  echo "[crm-studio/backup] Uploaded off-site copy to s3://${S3_BACKUP_BUCKET}/postgres/${FILENAME}"
fi

# Prune backups older than retention window
find "${BACKUP_DIR}" -type f -name "crmstudio_*.sql.gz" -mtime +"${BACKUP_RETENTION_DAYS}" -delete
echo "[crm-studio/backup] Pruned backups older than ${BACKUP_RETENTION_DAYS} days."

#!/bin/sh
# =====================================================================
# CRM Studio — Automated PostgreSQL 16 Backup Script (Custom Format + Rotation)
# Usage:
#   DATABASE_URL=postgres://... ./deploy/scripts/backup-postgres.sh
#   or PGHOST/PGUSER/PGPASSWORD/PGDATABASE inside Docker backup sidecar.
# =====================================================================
set -eu

BACKUP_DIR="${BACKUP_DIR:-./backups}"
BACKUP_RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
TIMESTAMP="$(date -u +%Y%m%d_%H%M%S)"
FILENAME="crmstudio_${TIMESTAMP}.dump"
TARGET="${BACKUP_DIR}/${FILENAME}"
TMP_TARGET="${TARGET}.tmp"

cleanup() {
  rm -f "${TMP_TARGET}"
}
trap cleanup EXIT INT TERM

mkdir -p "${BACKUP_DIR}"

echo "[crm-studio/backup] Starting PostgreSQL custom-format backup -> ${TARGET}"

# Write directly via pg_dump -Fc -f (no shell pipe that could mask pg_dump failure)
if [ -n "${DATABASE_URL:-}" ]; then
  pg_dump "${DATABASE_URL}" --format=custom --compress=9 --no-owner --no-acl -f "${TMP_TARGET}"
else
  pg_dump --format=custom --compress=9 --no-owner --no-acl -f "${TMP_TARGET}"
fi

# Verify backup archive readability & non-empty TOC via pg_restore --list
if [ ! -s "${TMP_TARGET}" ]; then
  echo "[crm-studio/backup] ERROR: Backup file is empty; aborting without pruning older backups." >&2
  exit 1
fi
pg_restore --list "${TMP_TARGET}" >/dev/null

# Atomically promote verified backup into place
mv "${TMP_TARGET}" "${TARGET}"
SIZE="$(du -h "${TARGET}" | cut -f1)"
echo "[crm-studio/backup] Backup verified (${SIZE}): ${TARGET}"

# Optional S3 / Cloudflare R2 off-site upload when AWS CLI & S3_BACKUP_BUCKET are configured
if [ -n "${S3_BACKUP_BUCKET:-}" ]; then
  if command -v aws >/dev/null 2>&1; then
    ENDPOINT_ARG=""
    if [ -n "${S3_ENDPOINT:-}" ]; then
      ENDPOINT_ARG="--endpoint-url ${S3_ENDPOINT}"
    fi
    # shellcheck disable=SC2086
    aws s3 cp "${TARGET}" "s3://${S3_BACKUP_BUCKET}/postgres/${FILENAME}" ${ENDPOINT_ARG}
    echo "[crm-studio/backup] Uploaded off-site copy to s3://${S3_BACKUP_BUCKET}/postgres/${FILENAME}"
  else
    echo "[crm-studio/backup] WARNING: S3_BACKUP_BUCKET is set but aws CLI is not installed in this container." >&2
  fi
fi

# Prune verified backups older than retention window only after the new backup succeeded
find "${BACKUP_DIR}" -type f \( -name "crmstudio_*.dump" -o -name "crmstudio_*.sql.gz" \) -mtime +"${BACKUP_RETENTION_DAYS}" -delete
echo "[crm-studio/backup] Pruned backups older than ${BACKUP_RETENTION_DAYS} days."

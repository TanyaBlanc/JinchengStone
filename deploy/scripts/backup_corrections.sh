#!/usr/bin/env bash
# Daily hot backup for corrections.sqlite3 on Alibaba Cloud ECS.
# Safe for active WAL-mode SQLite databases; prunes backups older than 14 days
# to protect the 20 GB system disk.
#
# Install via root crontab (daily at 03:30):
#   30 3 * * * /srv/jincheng/app/backup_corrections.sh >> /var/log/jincheng-backup.log 2>&1
set -euo pipefail

DB="/srv/jincheng/private/corrections.sqlite3"
BACKUP_DIR="/srv/jincheng/backups"
KEEP_DAYS="${KEEP_DAYS:-14}"

if [[ ! -f "$DB" ]]; then
  echo "[$(date -Is)] Skip: $DB does not exist yet."
  exit 0
fi

mkdir -p "$BACKUP_DIR"
STAMP="$(date +%Y%m%d_%H%M%S)"
TMP_OUT="${BACKUP_DIR}/corrections_${STAMP}.sqlite3.tmp"
FINAL_OUT="${BACKUP_DIR}/corrections_${STAMP}.sqlite3.gz"

sqlite3 "$DB" ".timeout 5000" ".backup '${TMP_OUT}'"
gzip -9 -c "$TMP_OUT" > "${FINAL_OUT}.part"
rm -f "$TMP_OUT"
mv -f "${FINAL_OUT}.part" "$FINAL_OUT"
chmod 600 "$FINAL_OUT"
chown jincheng:jincheng "$FINAL_OUT" 2>/dev/null || true

# Prune backups older than KEEP_DAYS
find "$BACKUP_DIR" -maxdepth 1 -type f -name 'corrections_*.sqlite3.gz' -mtime +"$KEEP_DAYS" -delete

SIZE="$(du -h "$FINAL_OUT" | awk '{print $1}')"
AVAIL="$(df -h "$BACKUP_DIR" | awk 'NR==2 {print $4}')"
echo "[$(date -Is)] Backup OK: ${FINAL_OUT} (${SIZE}), disk free: ${AVAIL}"

#!/usr/bin/env bash
# Local macOS -> Alibaba Cloud atomic incremental deployment script.
# Only syncs the PUBLIC site dist/, DEM tiles, and production backend modules.
# NEVER syncs review site, raw SQLite core DB, work/, or local secret files.
#
# Usage:
#   SERVER="root@你的服务器IP" ./deploy/scripts/deploy_release.sh
#   SERVER="root@你的服务器IP" ./deploy/scripts/deploy_release.sh --dry-run
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
PUBLIC_DIST="${REPO_ROOT}/sites/jincheng-inscriptions-public/dist"
DEM_DIR="${REPO_ROOT}/sites/dem_tiles"
SITES_DIR="${REPO_ROOT}/sites"

SERVER="${SERVER:-}"
KEEP_RELEASES="${KEEP_RELEASES:-2}"
DRY_RUN=0

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    *)
      echo "未知参数: $arg" >&2
      exit 1
      ;;
  esac
done

if [[ -z "$SERVER" ]]; then
  echo "请先指定服务器 SSH 地址，例如：" >&2
  echo "  SERVER='root@1.2.3.4' $0" >&2
  exit 1
fi

if [[ ! -f "${PUBLIC_DIST}/index.html" || ! -f "${PUBLIC_DIST}/data.json" ]]; then
  echo "错误: 找不到 ${PUBLIC_DIST}/index.html 或 data.json，请先运行 build_public.py。" >&2
  exit 1
fi

# Verify data.json is valid JSON before uploading
python3 - "$PUBLIC_DIST/data.json" <<'PY'
import json, sys
meta = json.load(open(sys.argv[1], encoding="utf-8"))
assert meta.get("total", 0) > 0 and meta.get("parts"), "data.json 缺少有效条目或 parts 字段"
print(f"本地数据校验通过: total={meta['total']}, updated={meta.get('updated')}, parts={meta['parts']}")
PY

STAMP="$(date +%Y%m%d_%H%M%S)"
REMOTE_RELEASE="/srv/jincheng/releases/${STAMP}"

RSYNC_COMMON=(-az --human-readable --stats --exclude='.DS_Store' --exclude='__pycache__/' --exclude='*.pyc' --exclude='images 2/' --exclude='vendor 2/')
if [[ "$DRY_RUN" -eq 1 ]]; then
  RSYNC_COMMON+=(--dry-run)
  echo "==> [DRY RUN] 仅预演传输，不修改服务器状态。"
fi

echo "==> 1. 同步生产后端脚本（不含任何密钥与审核版前端）"
rsync "${RSYNC_COMMON[@]}" \
  "${SITES_DIR}/prod_server.py" \
  "${SITES_DIR}/corrections.py" \
  "${SITES_DIR}/photo_submissions.py" \
  "${SITES_DIR}/new_entries.py" \
  "${SITES_DIR}/receipts.py" \
  "${SITES_DIR}/tdt.py" \
  "${SITES_DIR}/correction_review.html" \
  "${SERVER}:/srv/jincheng/app/sites/"

rsync "${RSYNC_COMMON[@]}" \
  "${REPO_ROOT}/deploy/scripts/backup_corrections.sh" \
  "${SERVER}:/srv/jincheng/app/"

echo "==> 2. 增量同步 DEM 地形瓦片"
if [[ -d "$DEM_DIR" ]]; then
  rsync "${RSYNC_COMMON[@]}" --delete "${DEM_DIR}/" "${SERVER}:/srv/jincheng/dem_tiles/"
fi

echo "==> 3. 增量同步公开版静态站点到 ${REMOTE_RELEASE}（硬链接复用未变图片）"
if [[ "$DRY_RUN" -eq 1 ]]; then
  rsync "${RSYNC_COMMON[@]}" --delete "${PUBLIC_DIST}/" "${SERVER}:/srv/jincheng/releases/_dry_run_preview/"
  echo "==> [DRY RUN] 预演结束。"
  exit 0
fi

ssh "$SERVER" "mkdir -p '${REMOTE_RELEASE}'"
PREV_LINK="$(ssh "$SERVER" "if [ -L /srv/jincheng/current ]; then readlink -f /srv/jincheng/current; fi")"

RSYNC_DIST=("${RSYNC_COMMON[@]}" --delete)
if [[ -n "$PREV_LINK" ]]; then
  RSYNC_DIST+=(--link-dest="${PREV_LINK}")
fi
rsync "${RSYNC_DIST[@]}" "${PUBLIC_DIST}/" "${SERVER}:${REMOTE_RELEASE}/"

echo "==> 4. 远端校验、原子切换软链接、重启后端并清理旧版本（仅保留最近 ${KEEP_RELEASES} 版）"
ssh "$SERVER" bash -s -- "$REMOTE_RELEASE" "$KEEP_RELEASES" <<'REMOTE'
set -euo pipefail
NEW_REL="$1"
KEEP="$2"

test -f "${NEW_REL}/index.html"
test -f "${NEW_REL}/data.json"
chmod +x /srv/jincheng/app/backup_corrections.sh

# Ensure nginx (www-data) and backend (jincheng) can read release & app files
chmod -R a+rX /srv/jincheng/app/sites "${NEW_REL}" /srv/jincheng/dem_tiles

# Atomic symlink flip
ln -sfn "${NEW_REL}" /srv/jincheng/current.next
mv -Tf /srv/jincheng/current.next /srv/jincheng/current

# Keep compatibility symlink for new_entries.py intact
mkdir -p /srv/jincheng/app/sites/jincheng-inscriptions-public
ln -sfn /srv/jincheng/current /srv/jincheng/app/sites/jincheng-inscriptions-public/dist

# Restart API service if installed
if systemctl list-unit-files | grep -q '^jincheng-api\.service'; then
  systemctl restart jincheng-api
  sleep 1
  curl -fsS http://127.0.0.1:8876/__health && echo
fi

# Prune old releases beyond KEEP (preserves disk on 20 GB ECS)
mapfile -t OLD < <(ls -1dt /srv/jincheng/releases/* 2>/dev/null | tail -n +"$((KEEP + 1))")
if [[ ${#OLD[@]} -gt 0 ]]; then
  echo "清理旧版本: ${OLD[*]}"
  rm -rf "${OLD[@]}"
fi

df -h /srv/jincheng
REMOTE

echo "==> 发布完成！如需立即刷新所有边缘缓存，可清理 Cloudflare 上的 index.html 和 data.json 缓存。"

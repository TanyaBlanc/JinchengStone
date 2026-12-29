#!/usr/bin/env bash
# One-time Ubuntu 22.04 server initialization for jincheng.archay.cc.
# Run as root or via sudo on the Alibaba Cloud ECS.
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "请使用 sudo 运行此脚本。" >&2
  exit 1
fi

echo "==> 1. 安装基础依赖 (python3-pil, sqlite3, rsync, apache2-utils)"
apt-get update
apt-get install -y python3 python3-pil sqlite3 rsync apache2-utils

echo "==> 2. 创建低权限系统用户 jincheng"
if ! id -u jincheng >/dev/null 2>&1; then
  useradd --system --no-create-home --shell /usr/sbin/nologin jincheng
fi

echo "==> 3. 创建目录结构 (/srv/jincheng)"
mkdir -p \
  /srv/jincheng/app/sites/jincheng-inscriptions-public \
  /srv/jincheng/releases \
  /srv/jincheng/dem_tiles \
  /srv/jincheng/private \
  /srv/jincheng/backups \
  /srv/jincheng/cache/tdt

# Compatibility symlink so sites/new_entries.py finds vendor/opencc/characters.js under current release
ln -sfn /srv/jincheng/current /srv/jincheng/app/sites/jincheng-inscriptions-public/dist

# Permissions: private dir owned strictly by jincheng:jincheng (700)
chown -R jincheng:jincheng /srv/jincheng/private /srv/jincheng/backups
chmod 700 /srv/jincheng/private
chmod 750 /srv/jincheng/backups

# Nginx owns tile cache dir
chown -R www-data:www-data /srv/jincheng/cache/tdt
chmod 750 /srv/jincheng/cache/tdt

echo "==> 4. 生成环境变量模板 /srv/jincheng/private/prod.env（不覆盖已有文件）"
if [[ ! -f /srv/jincheng/private/prod.env ]]; then
  cat >/srv/jincheng/private/prod.env <<'EOF'
JINCHENG_PUBLIC_ORIGIN=https://jincheng.archay.cc
JINCHENG_PUBLIC_ROOT=/srv/jincheng/current
JINCHENG_PRIVATE_DIR=/srv/jincheng/private
JINCHENG_AMAP_KEY_FILE=/srv/jincheng/private/amap.key
JINCHENG_TIANDITU_KEY_FILE=/srv/jincheng/private/tianditu.key
JINCHENG_SMTP_FILE=/srv/jincheng/private/smtp.json
JINCHENG_TURNSTILE_SECRET_FILE=/srv/jincheng/private/turnstile.secret
JINCHENG_TURNSTILE_HOSTNAMES=jincheng.archay.cc
JINCHENG_ALLOW_NO_TURNSTILE=0
JINCHENG_MIN_FREE_MB=2048
JINCHENG_PUBLIC_BIND=127.0.0.1:8876
JINCHENG_REVIEW_BIND=127.0.0.1:8877
EOF
  chown jincheng:jincheng /srv/jincheng/private/prod.env
  chmod 600 /srv/jincheng/private/prod.env
fi

echo "==> 初始化完成！请继续按 deploy/README.md 放入密钥文件并部署。"

#!/usr/bin/env bash
# Open a secure local SSH tunnel to the isolated production review console
# (127.0.0.1:8877) and launch the browser automatically.
#
# Usage:
#   SERVER="root@你的服务器IP" ./deploy/scripts/open_review_tunnel.sh
set -euo pipefail

SERVER="${SERVER:-}"
LOCAL_PORT="${LOCAL_PORT:-8877}"
REMOTE_PORT="${REMOTE_PORT:-8877}"

if [[ -z "$SERVER" ]]; then
  echo "请先指定服务器 SSH 地址，例如：" >&2
  echo "  SERVER='root@1.2.3.4' $0" >&2
  exit 1
fi

echo "==> 正在通过 SSH 读取审核密钥并建立本机转发 (127.0.0.1:${LOCAL_PORT} -> 远端 127.0.0.1:${REMOTE_PORT})..."
REVIEW_KEY="$(ssh "$SERVER" "cat /srv/jincheng/private/review.key" | tr -d '[:space:]')"
if [[ ${#REVIEW_KEY} -lt 32 ]]; then
  echo "错误: 未能读取到有效的 /srv/jincheng/private/review.key，请确认 jincheng-api 服务已启动。" >&2
  exit 1
fi

ssh -N -L "127.0.0.1:${LOCAL_PORT}:127.0.0.1:${REMOTE_PORT}" \
  -o ExitOnForwardFailure=yes \
  -o ServerAliveInterval=30 \
  "$SERVER" &
SSH_PID=$!

cleanup() {
  if kill -0 "$SSH_PID" 2>/dev/null; then
    kill "$SSH_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

sleep 1
if ! kill -0 "$SSH_PID" 2>/dev/null; then
  echo "错误: SSH 隧道启动失败，请检查端口 ${LOCAL_PORT} 是否已被占用。" >&2
  exit 1
fi

URL="http://127.0.0.1:${LOCAL_PORT}/__review#${REVIEW_KEY}"
echo "==> 审核隧道已建立！按 Ctrl+C 结束审核并关闭隧道。"
if command -v open >/dev/null 2>&1; then
  open "$URL"
else
  echo "请在浏览器打开: http://127.0.0.1:${LOCAL_PORT}/__review#<已获取密钥>"
fi

wait "$SSH_PID"

# 晋城石刻数据库 · 阿里云 + Cloudflare Tunnel 上线与运维手册

本目录仅包含面向生产环境（`https://jincheng.archay.cc`）的独立配置与运维脚本，不影响本机开发与检测用的 `sites/local_preview.py`。

## 目录结构

- `sites/prod_server.py`：生产后端（复用 `corrections.py`、`photo_submissions.py`、`new_entries.py`、`receipts.py`、`tdt.py`）
  - 公开接口：`127.0.0.1:8876`（仅由本机 Nginx 转发）
  - 隔离审核台：`127.0.0.1:8877`（绝不接入 Nginx，仅通过本机 SSH 隧道访问）
- `deploy/nginx/jincheng.archay.cc.conf`：阿里云生产 Nginx 配置（静态缓存 + 512 MB 天地图磁盘缓存 + 限流 + 安全头）
- `deploy/systemd/jincheng-api.service`：后端守护进程（非 root `jincheng` 用户运行）
- `deploy/scripts/server_init.sh`：阿里云 Ubuntu 22.04 一次性初始化脚本
- `deploy/scripts/backup_corrections.sh`：服务器每日 SQLite 在线热备份脚本（滚动保留 14 天）
- `deploy/scripts/deploy_release.sh`：Mac 本地一键增量发布脚本（`rsync --link-dest` 原子切换，仅保留最近 2 版）
- `deploy/scripts/open_review_tunnel.sh`：Mac 本地一键打开 SSH 审核隧道脚本

---

## 一、阿里云服务器一次性初始化（不涉及数据，可随时先做）

### 1. 上传并运行初始化脚本
在阿里云 ECS 上安装依赖、创建 `jincheng` 低权限用户与 `/srv/jincheng` 目录：

```bash
# 在 Mac 本地把初始化脚本和配置传到服务器 /tmp
SERVER="root@你的服务器IP"
scp deploy/scripts/server_init.sh \
    deploy/systemd/jincheng-api.service \
    deploy/nginx/jincheng.archay.cc.conf \
    "$SERVER:/tmp/"

# 登录阿里云执行初始化并安装 systemd 单元
ssh "$SERVER" "sudo bash /tmp/server_init.sh \
  && sudo cp /tmp/jincheng-api.service /etc/systemd/system/jincheng-api.service \
  && sudo systemctl daemon-reload \
  && sudo systemctl enable jincheng-api"
```

### 2. 放入生产密钥（权限均为 `600`，归属 `jincheng:jincheng`）

在阿里云服务器上写入以下密钥文件（请不要提交到 Git）：

| 文件路径 | 内容说明 | 是否必需 |
|---|---|---|
| `/srv/jincheng/private/turnstile.secret` | Cloudflare Turnstile `jincheng-archay-cc` 的 **Secret Key**（仅一行纯文本） | 上线后必需 |
| `/srv/jincheng/private/tianditu.key` | 天地图 API Token（仅一行纯文本，需在天地图控制台加 `jincheng.archay.cc` 白名单） | 启用天地图时必需 |
| `/srv/jincheng/private/amap.key` | JSON：`{"key":"高德Key","security":"高德安全密钥"}`（需在高德控制台加域名白名单） | 启用高德时必需 |
| `/srv/jincheng/private/smtp.json` | JSON：`{"host":"smtp.xxx.com","port":465,"sender":"a@b.com","username":"a@b.com","password":"授权码"}` | 启用自动邮件回执时配置 |

写入后统一收紧权限：
```bash
sudo chown -R jincheng:jincheng /srv/jincheng/private
sudo chmod 700 /srv/jincheng/private
sudo chmod 600 /srv/jincheng/private/*
```

### 3. 安装每日定时备份任务
在阿里云执行 `sudo crontab -e`，添加一行（每天凌晨 03:30 自动热备份投稿库）：
```cron
30 3 * * * /srv/jincheng/app/backup_corrections.sh >> /var/log/jincheng-backup.log 2>&1
```

---

## 二、正式上线与日常更新流程

1. 本地核校并构建最新公开版：
   ```bash
   python3 sites/jincheng-inscriptions-public/build_public.py
   ```
2. 本地增量同步发布（首次可先加 `--dry-run` 预演）：
   ```bash
   SERVER="root@你的服务器IP" ./deploy/scripts/deploy_release.sh
   ```
3. 首次切换正式站点时，在阿里云启用生产 Nginx 配置（替代之前的占位页配置）：
   ```bash
   sudo cp /tmp/jincheng.archay.cc.conf /etc/nginx/sites-available/jincheng.archay.cc
   sudo nginx -t && sudo systemctl reload nginx
   ```
   *(如果想先自己验收再公开，可取消 `jincheng.archay.cc.conf` 中 `auth_basic` 两行注释并用 `sudo htpasswd -c /srv/jincheng/private/staging.htpasswd admin` 设临时密码，验收完注释掉并 reload 即可正式公开。)*

---

## 三、通过 SSH 隧道审核公众投稿

审核后台绝不暴露在公网。需要审核纠错、照片或新增石刻时，在 Mac 终端运行：

```bash
SERVER="root@你的服务器IP" ./deploy/scripts/open_review_tunnel.sh
```

脚本会自动建立本机加密转发并在浏览器打开审核工作台；审完后在终端按 `Ctrl + C` 即可关闭隧道。

---

## 四、把线上投稿备份定期拉回本地

建议每次审核前后或每周执行一次，把阿里云上的投稿库备份同步回本机：

```bash
rsync -az "root@你的服务器IP:/srv/jincheng/backups/" ./work/private-corrections/server-backups/
```

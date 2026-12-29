# 晋城石刻数据库（公开版代码与数据发布仓库）

Jincheng Stone Inscriptions Database — Public Static Web GIS, Production Backend, QC Suite, and International Standards Samples (`v2026.12.29`).

## 仓库内容

- `sites/jincheng-inscriptions-public/`：公开版零构建静态 Web GIS 前端（Leaflet + MapLibre GL + 本地 DEM 山影支持）与构建脚本 `build_public.py`。
- `sites/`：生产后端（`prod_server.py`）、本地预览与隔离投稿收件箱（`local_preview.py`、`corrections.py`、`new_entries.py`、`photo_submissions.py`、`receipts.py`、`tdt.py`、`transcript_proof.py`）及单元测试（`test_corrections.py`）。
- `deploy/`：阿里云 ECS + Nginx + systemd + Cloudflare Tunnel 部署配置、增量发布脚本与 SQLite 热备份脚本。
- `scripts/`：92 项自动化质控审计脚本（`qc_audit.py`）、59 条学术检索召回基准、双版地图地理回归脚本、坐标偏移最小二乘反演脚本与国际标准样例导出脚本。
- `standards_samples/`：12 组代表性石刻的 **TEI/EpiDoc XML** 与 **CIDOC-CRM JSON-LD** 国际标准映射样例。

## GitHub Release 附件（`v2026.12.29`）

公开版静态数据集通过 GitHub Release 附件分发，保持代码仓库轻量：

- `data_part1.json.gz`（8.1 MB，SHA-256: `ed6892289e61e6e57ddaba842634b1d3bd96d2dd25b2c6a7d3f10307b3096ddf`）：公开版完整静态数据（共 7,568 条晋城石刻记录，不含内部审核字段、原始备份或本机路径）。
- `data.json`：公开版数据分片清单。
- `jincheng-standards-samples-v2026.12.29.tar.gz`：TEI/EpiDoc XML 与 CIDOC-CRM JSON-LD 样例打包。
- `SHA256SUMS.txt`：全部发布文件校验和。

## 本地运行（公开版）

1. 从本仓库 Releases 下载 `data.json` 与 `data_part1.json.gz`，放入 `sites/jincheng-inscriptions-public/dist/`。
2. 启动本地预览或单元测试：
   ```bash
   python3 -m unittest discover -s sites -p 'test_*.py'
   ```

## 数据边界与许可说明

- 本仓库仅包含**公开版**代码、公开版只读静态投影数据与国际标准样例；不包含内部审核版数据、原始 SQLite 核心库、未公开田野摄影原片及任何密钥文件。

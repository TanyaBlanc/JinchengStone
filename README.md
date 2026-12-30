# 晋城石刻数据库公开数据集（Jincheng Stone Inscriptions Database）

[![License: CC BY-NC-SA 4.0](https://img.shields.io/badge/License-CC_BY--NC--SA_4.0-lightgrey.svg)](https://creativecommons.org/licenses/by-nc-sa/4.0/)

本仓库用于公开发布 **晋城石刻数据库（Jincheng Stone Inscriptions Database）** 的结构化公开数据集、国际标准映射样例（TEI/EpiDoc XML、CIDOC-CRM JSON-LD）及数据质量核验脚本。

数据覆盖山西省晋城市现行 6 个县级行政区（城区、泽州县、高平市、阳城县、陵川县、沁水县），整合自 13 部金石文献与文物调查成果，经多轮去重、年代干支核校、WGS-84 地理坐标标准化、正交双维度分类（形制 × 题材）、录文标点投影与多版本会校，并通过 92 项自动化质控规则与三阶段零重叠分层盲抽（$N=240$）验证。

---

## 一、版本与数据下载（GitHub Releases）

参照 [CBDB SQLite 数据发布方式](https://github.com/cbdb-project/cbdb_sqlite)，公开版完整数据包通过本仓库 **GitHub Releases** 分发（不直接放入 Git 提交历史，以保持仓库轻量）：

- **当前版本**：`v2026.12.30`
- **下载地址**：[Releases · v2026.12.30](https://github.com/TanyaBlanc/JinchengStone/releases/tag/v2026.12.30)
- **Release 附件清单**：
  - `data_part1.json.gz`（8.1 MB，公开版全量结构化记录 **7,566** 条，UTF-8 JSON 经 gzip 压缩）
    - SHA-256: `327cc66ed59a1d3ee068e2ebcf02a435209192a8db2a6f8c3a1cf062a2cd6035`
  - `data.json`（公开版分片清单）
  - `jincheng-standards-samples-v2026.12.30.tar.gz`（12 组 TEI/EpiDoc XML + CIDOC-CRM JSON-LD 国际标准样例打包）
  - `SHA256SUMS.txt`（全部发布文件的 SHA-256 校验和）

### 快速读取示例（Python）

```python
import gzip
import json

with gzip.open("data_part1.json.gz", "rt", encoding="utf-8") as f:
    inscriptions = json.load(f)

print("Total records:", len(inscriptions))
print("Sample record:", inscriptions[0]["id"], inscriptions[0]["title"], inscriptions[0]["dating"])
```

校验下载完整性：

```bash
shasum -a 256 -c SHA256SUMS.txt
```

---

## 二、当前版本数据规模（`v2026.12.30`）

| 指标 | 数量 / 覆盖率 | 说明 |
| :--- | ---: | :--- |
| 公开石刻/刻面条目 (`id`) | **7,566** | 仅含今晋城市 6 区县范围公开条目（按数据边界剔除域外及待定条目） |
| 有效断代区间 (`notBefore`/`notAfter`) | **7,147** (94.5%) | 其中精确公元纪年 (`year`) **6,405** 条 (84.7%)；年代不详条目留空字符串 `""` |
| 县级以上参考坐标 (`lon`/`lat`) | **7,239** (95.7%) | 具体地点 **3,292**、村级参考 **3,731**、乡镇参考 **216** |
| 区县参考坐标 (`precisionLevel="区县参考"`) | **327** (4.3%) | 仅按区县统计（全部 7,566 条均含 WGS-84 坐标字段） |
| 原址/迁址记录 (`originalPlace`) | **426** | 记录迁藏博物馆、出土或移址石刻的原址线索（含双坐标 **106** 条） |
| 碑文录文 (`transcripts`) | **6,345** (83.9%) | 其中含正文录文 **6,335** 条，两版及以上 **2,079** 条，保留缺字符号 `□` (`U+25A1`) |
| 多版本会校定本 (`collationText`) | **1,995** (26.4%) | 针对多文献著录条目生成的互校定本 |
| 统一重组简介 (`intro`) | **7,553** (99.8%) | 综合年代、地点、形制与主要内容 |
| 著录出处 (`bibliography`) | **7,566** (100.0%) | 每条记录均保留可追溯的来源书目信息 |
| 关联关系 (`relations`) | **292** | 共 **502** 条语义关联边（同文异碑、重刻原刻、石窟群、并立碑、碑阳碑阴等） |

### 相比 `v2026.12.29` 主要更新

- 完成行政区划、寺庙地址及剩余坐标核校与同名地点合并，县级以上有效定位（具体地点/村级参考/乡镇参考）覆盖率进一步提升，并补全双坐标记录（现存地与原址同时有坐标由 56 条增至 **106** 条）。
- 统一四档定位精度口径：`具体地点`、`村级参考`、`乡镇参考`、`区县参考`（原 `未定位` 统一标注为 `区县参考`）。
- 修正 README 统计口径：准确区分整型 `year`/`notBefore`/`notAfter` 与空字符串 `""`（此前版本将 `""` 计入非空导致百分比虚高）。
- 同步修正公开展示版与审核版“关于数据库”页面中对 GitHub 开源发布内容的说明，与实际 Release 附件保持一致。

---

## 三、公开版 JSON 字段字典

`data_part1.json.gz` 解压后为 JSON 数组，每条对象对应一通石刻或独立刻面，主要字段如下：

### 1. 标识与题名
- `id` (`string`)：公开条目标识（如 `JC-00001`）。
- `monumentId` (`string`)：物理载体标识（多面碑/同载体多刻面共享同一 `monumentId`）。
- `title` (`string`)：规范化简体显示题名。
- `originalTitle` (`string`)：原始文献题名。
- `titleAliases` (`list[string]`)：异名或别名列表。
- `face` (`string`)：刻面标识（如 `碑阳`、`碑阴`、`主体/未分面` 等）。

### 2. 年代与断代
- `period` (`string`)：历史时期/朝代归类。
- `dating` (`string`)：原始纪年表述（年号、干支等）。
- `year` (`int | ""`)：精确公元年份（仅在文献明确可定年时为整数，否则为空字符串 `""`）。
- `notBefore` / `notAfter` (`int | ""`)：ISO 风格断代起止公元年区间（未定年时为空字符串 `""`）。
- `datingPrecision` (`string`)：断代精度标签。
- `dateBasis` / `eventDates`：特殊纪年依据与多事件纪年记录（如有）。

### 3. 地理与空间定位（统一 WGS-84）
- `county` / `town` / `village` (`string`)：现行行政区划（区县、乡镇/街道、村/社区）。
- `originalCounty` (`string`)：原文献所载区县名。
- `temple` / `site` / `specificSpot` (`string`)：寺院庙宇、遗址建筑与具体安置位置。
- `place` / `referencePlace` (`string`)：综合现存地与定位参考点名称。
- `lon` / `lat` (`float | null`)：现存地 WGS-84 经纬度。
- `precision` / `precisionLevel` / `coordRole` (`string`)：定位精度说明与四档等级（`具体地点` / `村级参考` / `乡镇参考` / `区县参考`）。
- `originalPlace` / `origCounty` / `origTown` / `origVillage` / `origLon` / `origLat` / `origPrecision` / `origPrecisionLevel`：迁藏/出土/亡佚石刻的原址信息与原址坐标。

### 4. 分类、物理属性与存佚
- `objectType` (`string`)：形制类别（12 类受控词表，映射 Getty AAT / EAGLE）。
- `inscriptionType` (`string`)：题材类别（12 类受控词表，映射 Getty AAT / EAGLE）。
- `material` / `materialRaw` (`string`)：标准化石材类别与原载材质。
- `size` / `heightCm` / `widthCm` / `depthCm` / `heightType` / `subpartsSizeNote`：原始尺寸记录与结构化高、宽、厚（厘米）。
- `status` (`string`)：存佚状态（`存在` / `不存` / `未知`）。
- `condition` / `conditionRaw` (`string`)：标准化保存状况（5 级）与原载状况。
- `grottoInfo` (`dict`)：石窟类条目专有形制与造像信息（如有）。

### 5. 文本、著录与关联
- `intro` (`string`)：统一重组简介。
- `transcripts` (`list[dict]`)：多版本碑文录文（含标点与 `□` 缺字符号）。
- `collationText` (`string`)：多版本会校定本（如有）。
- `bibliography` (`list[dict]`)：著录书目与出处列表。
- `relations` (`list[dict]`)：与其他石刻条目的语义关联边。
- `images` (`list[dict]`)：关联图版/照片元数据索引（本公开仓库不包含受版权或档案限制的图像原文件）。

---

## 四、仓库目录结构

```text
.
├── LICENSE                        # CC BY-NC-SA 4.0 许可声明
├── README.md                      # 数据发布说明与字段字典
├── SHA256SUMS.txt                 # Release 附件校验和清单
├── scripts/
│   ├── qc_audit.py                # 92 项自动化数据质量核验脚本
│   ├── export_standards_samples.py # TEI/EpiDoc & CIDOC-CRM 导出脚本
│   └── reverse_offset_coordinates.py # 坐标偏移最小二乘反演脚本
└── standards_samples/
    ├── epidoc_xml/                # 12 组代表性石刻 TEI/EpiDoc XML 样例
    └── cidoc_crm_jsonld/          # 12 组代表性石刻 CIDOC-CRM JSON-LD 样例
```

---

## 五、数据边界说明

- 本仓库仅公开发布**公开版只读数据投影**、国际标准映射样例与数据质量核验脚本。
- 不包含内部审核库、未公开原始扫描/田野摄影原片、服务端运维与部署配置或任何本机路径/密钥信息。

---

## 六、引用格式（Citation）

如在学术研究、论文或数字人文项目中使用本数据集，建议按如下格式引用：

> 晋城石刻数据库（Jincheng Stone Inscriptions Database），版本 `v2026.12.30`，https://github.com/TanyaBlanc/JinchengStone，许可协议：CC BY-NC-SA 4.0。

---

## 七、许可协议（License）

本数据集、说明文档及国际标准映射样例采用 **[知识共享 署名-非商业性使用-相同方式共享 4.0 国际许可协议（CC BY-NC-SA 4.0）](https://creativecommons.org/licenses/by-nc-sa/4.0/deed.zh-hans)** 发布。

- **署名（BY）**：您必须给出适当的署名，提供指向本许可协议的链接，同时标明是否对原始数据作了修改。
- **非商业性使用（NC）**：您不得将本数据集用于商业目的。
- **相同方式共享（SA）**：如果您再混合、转换或者基于本数据集进行创作，您必须基于与原先许可协议相同的许可协议分发您的贡献。

详情请参阅仓库根目录的 [LICENSE](LICENSE) 文件。

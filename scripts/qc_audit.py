#!/usr/bin/env python3
"""
晋城石刻数据库四轮质控全量自动化扫描器 (v2: 含深度时空/纪年/尺寸/文本/影像交叉核验)

覆盖 8 大维度（60+ 项确定性规则与统计异常检测）：
  D1. 关系完整性与结构一致性
  D2. 受控词表、枚举值与字符/空值卫生
  D3. 时间逻辑、朝代区间与历史年号纪年自洽
  D4. 空间坐标、区县归属与行政区划一致性
  D5. 物理尺寸解析准确性与存佚/状况属性自洽
  D6. 录文、校勘、摘要、去重与元数据一致性
  D7. 影像资产与媒体路径完整性
  D8. 双版本静态站发布一致性与数据边界校验
"""

from __future__ import annotations

import argparse
import collections
import datetime
import gzip
import hashlib
import json
import math
import re
import sqlite3
import statistics
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
DB_PATH = (
    ROOT
    / "outputs"
    / "晋城石刻核心库_SQLite与国际标准样例_20261211"
    / "jincheng_epigraphy.db"
)
REVIEW_DIST = ROOT / "sites" / "jincheng-inscriptions" / "dist"
PUBLIC_DIST = ROOT / "sites" / "jincheng-inscriptions-public" / "dist"

JINCHENG_COUNTIES = {"城区", "泽州县", "高平市", "阳城县", "陵川县", "沁水县"}
JC_LON_MIN, JC_LON_MAX = 111.80, 113.70
JC_LAT_MIN, JC_LAT_MAX = 35.10, 36.20

# 朝代合理公元区间（含前后少量过渡容差）
DYNASTY_RANGES: dict[str, tuple[int, int]] = {
    "曹魏": (220, 266),
    "西晋": (265, 317),
    "十六国": (304, 439),
    "北魏": (386, 535),
    "东魏": (534, 550),
    "西魏": (535, 557),
    "北齐": (550, 577),
    "北周": (557, 581),
    "北朝": (386, 581),
    "隋": (581, 619),
    "唐": (618, 923),  # 含河东沿用天祐至923
    "五代": (907, 979),
    "后梁": (907, 923),
    "后唐": (923, 937),
    "后晋": (936, 947),
    "后汉": (947, 951),
    "后周": (951, 960),
    "北汉": (951, 979),
    "北宋": (960, 1127),
    "宋": (960, 1279),
    "金": (1115, 1234),
    "伪齐": (1130, 1137),
    "蒙古": (1206, 1271),
    "元": (1206, 1370),
    "明": (1368, 1645),
    "清": (1636, 1912),
    "民国": (1912, 1949),
}

REIGN_ERAS: dict[str, list[tuple[int, int, str]]] = {
    # 曹魏/两晋
    "正始": [(240, 249, "曹魏"), (504, 508, "北魏")],
    "嘉平": [(249, 254, "曹魏")],
    "太康": [(280, 289, "西晋")],
    # 北朝/隋
    "太和": [(477, 499, "北魏"), (827, 835, "唐"), (1201, 1208, "金")],
    "景明": [(500, 503, "北魏")],
    "永平": [(508, 512, "北魏")],
    "延昌": [(512, 515, "北魏")],
    "熙平": [(516, 518, "北魏")],
    "神龟": [(518, 520, "北魏")],
    "正光": [(520, 525, "北魏")],
    "孝昌": [(525, 528, "北魏")],
    "永安": [(528, 530, "北魏")],
    "普泰": [(531, 532, "北魏")],
    "永熙": [(532, 534, "北魏")],
    "天平": [(534, 537, "东魏")],
    "元象": [(538, 539, "东魏")],
    "兴和": [(539, 542, "东魏")],
    "武定": [(543, 550, "东魏")],
    "天保": [(550, 559, "北齐")],
    "乾明": [(560, 560, "北齐")],
    "皇建": [(560, 561, "北齐")],
    "太宁": [(561, 562, "北齐")],
    "河清": [(562, 565, "北齐")],
    "天统": [(565, 569, "北齐")],
    "武平": [(570, 576, "北齐")],
    "承光": [(577, 577, "北齐")],
    "开皇": [(581, 600, "隋")],
    "仁寿": [(601, 604, "隋")],
    "大业": [(605, 618, "隋")],
    # 唐
    "武德": [(618, 626, "唐")],
    "贞观": [(627, 649, "唐")],
    "永徽": [(650, 655, "唐")],
    "显庆": [(656, 661, "唐")],
    "龙朔": [(661, 663, "唐")],
    "麟德": [(664, 665, "唐")],
    "乾封": [(666, 668, "唐")],
    "总章": [(668, 670, "唐")],
    "咸亨": [(670, 674, "唐")],
    "上元": [(674, 676, "唐"), (760, 761, "唐")],
    "仪凤": [(676, 679, "唐")],
    "调露": [(679, 680, "唐")],
    "永隆": [(680, 681, "唐")],
    "开耀": [(681, 682, "唐")],
    "永淳": [(682, 683, "唐")],
    "弘道": [(683, 683, "唐")],
    "光宅": [(684, 684, "唐")],
    "垂拱": [(685, 688, "唐")],
    "永昌": [(689, 689, "唐"), (1644, 1645, "大顺")],
    "载初": [(689, 690, "唐")],
    "天授": [(690, 692, "唐")],
    "如意": [(692, 692, "唐")],
    "长寿": [(692, 694, "唐")],
    "延载": [(694, 694, "唐")],
    "证圣": [(695, 695, "唐")],
    "天册万岁": [(695, 696, "唐")],
    "万岁登封": [(696, 696, "唐")],
    "万岁通天": [(696, 697, "唐")],
    "神功": [(697, 697, "唐")],
    "圣历": [(698, 700, "唐")],
    "久视": [(700, 701, "唐")],
    "大足": [(701, 701, "唐")],
    "长安": [(701, 704, "唐")],
    "神龙": [(705, 707, "唐")],
    "景龙": [(707, 710, "唐")],
    "景云": [(710, 712, "唐")],
    "太极": [(712, 712, "唐")],
    "延和": [(712, 712, "唐")],
    "先天": [(712, 713, "唐")],
    "开元": [(713, 741, "唐")],
    "天宝": [(742, 756, "唐")],
    "至德": [(756, 758, "唐")],
    "乾元": [(758, 760, "唐")],
    "宝应": [(762, 763, "唐")],
    "广德": [(763, 764, "唐")],
    "永泰": [(765, 766, "唐")],
    "大历": [(766, 779, "唐")],
    "建中": [(780, 783, "唐")],
    "兴元": [(784, 784, "唐")],
    "贞元": [(785, 805, "唐"), (1153, 1156, "金")],
    "永贞": [(805, 805, "唐")],
    "元和": [(806, 820, "唐")],
    "长庆": [(821, 824, "唐")],
    "宝历": [(825, 827, "唐")],
    "大和": [(827, 835, "唐")],
    "开成": [(836, 840, "唐")],
    "会昌": [(841, 846, "唐")],
    "大中": [(847, 860, "唐")],
    "咸通": [(860, 874, "唐")],
    "乾符": [(874, 879, "唐")],
    "广明": [(880, 881, "唐")],
    "中和": [(881, 885, "唐")],
    "光启": [(885, 888, "唐")],
    "文德": [(888, 888, "唐")],
    "龙纪": [(889, 889, "唐")],
    "大顺": [(890, 891, "唐")],
    "景福": [(892, 893, "唐")],
    "乾宁": [(894, 898, "唐")],
    "光化": [(898, 901, "唐")],
    "天复": [(901, 904, "唐")],
    "天祐": [(904, 923, "唐")],
    # 五代
    "开平": [(907, 911, "后梁")],
    "乾化": [(911, 915, "后梁")],
    "贞明": [(915, 921, "后梁")],
    "龙德": [(921, 923, "后梁")],
    "同光": [(923, 926, "后唐")],
    "天成": [(926, 930, "后唐")],
    "长兴": [(930, 933, "后唐")],
    "应顺": [(934, 934, "后唐")],
    "清泰": [(934, 936, "后唐")],
    "天福": [(936, 944, "后晋"), (947, 947, "后汉")],
    "开运": [(944, 947, "后晋")],
    "乾祐": [(948, 950, "后汉"), (951, 956, "北汉")],
    "广顺": [(951, 953, "后周")],
    "显德": [(954, 960, "后周")],
    "天会": [(957, 973, "北汉"), (1123, 1137, "金")],
    "广运": [(974, 979, "北汉")],
    # 北宋
    "建隆": [(960, 963, "北宋")],
    "乾德": [(963, 968, "北宋")],
    "开宝": [(968, 976, "北宋")],
    "太平兴国": [(976, 984, "北宋")],
    "雍熙": [(984, 987, "北宋")],
    "端拱": [(988, 989, "北宋")],
    "淳化": [(990, 994, "北宋")],
    "至道": [(995, 997, "北宋")],
    "咸平": [(998, 1003, "北宋")],
    "景德": [(1004, 1007, "北宋")],
    "大中祥符": [(1008, 1016, "北宋")],
    "天禧": [(1017, 1021, "北宋")],
    "乾兴": [(1022, 1022, "北宋")],
    "天圣": [(1023, 1032, "北宋")],
    "明道": [(1032, 1033, "北宋")],
    "景祐": [(1034, 1038, "北宋")],
    "宝元": [(1038, 1040, "北宋")],
    "康定": [(1040, 1041, "北宋")],
    "庆历": [(1041, 1048, "北宋")],
    "皇祐": [(1049, 1054, "北宋")],
    "至和": [(1054, 1056, "北宋")],
    "嘉祐": [(1056, 1063, "北宋")],
    "治平": [(1064, 1067, "北宋")],
    "熙宁": [(1068, 1077, "北宋")],
    "元丰": [(1078, 1085, "北宋")],
    "元祐": [(1086, 1094, "北宋")],
    "绍圣": [(1094, 1098, "北宋")],
    "元符": [(1098, 1100, "北宋")],
    "建中靖国": [(1101, 1101, "北宋")],
    "崇宁": [(1102, 1106, "北宋")],
    "大观": [(1107, 1110, "北宋")],
    "政和": [(1111, 1118, "北宋")],
    "重和": [(1118, 1119, "北宋")],
    "宣和": [(1119, 1125, "北宋")],
    "靖康": [(1126, 1127, "北宋")],
    # 金（含伪齐）
    "天辅": [(1117, 1123, "金")],
    "阜昌": [(1130, 1137, "伪齐")],
    "天眷": [(1138, 1140, "金")],
    "皇统": [(1141, 1149, "金")],
    "天德": [(1149, 1153, "金")],
    "正隆": [(1156, 1161, "金")],
    "大定": [(1161, 1189, "金")],
    "明昌": [(1190, 1196, "金")],
    "承安": [(1196, 1200, "金")],
    "泰和": [(1201, 1208, "金")],
    "大安": [(1209, 1211, "金")],
    "崇庆": [(1212, 1213, "金")],
    "至宁": [(1213, 1213, "金")],
    "贞祐": [(1213, 1217, "金")],
    "兴定": [(1217, 1222, "金")],
    "元光": [(1222, 1223, "金")],
    "正大": [(1224, 1232, "金")],
    "开兴": [(1232, 1232, "金")],
    "天兴": [(1232, 1234, "金")],
    # 蒙元
    "中统": [(1260, 1264, "元")],
    "至元": [(1264, 1294, "元"), (1335, 1340, "元")],
    "元贞": [(1295, 1297, "元")],
    "大德": [(1297, 1307, "元")],
    "至大": [(1308, 1311, "元")],
    "皇庆": [(1312, 1313, "元")],
    "延祐": [(1314, 1320, "元")],
    "至治": [(1321, 1323, "元")],
    "泰定": [(1324, 1328, "元")],
    "致和": [(1328, 1328, "元")],
    "天历": [(1328, 1330, "元")],
    "至顺": [(1330, 1333, "元")],
    "元统": [(1333, 1335, "元")],
    "至正": [(1341, 1370, "元")],
    # 明
    "洪武": [(1368, 1398, "明")],
    "建文": [(1399, 1402, "明")],
    "永乐": [(1403, 1424, "明")],
    "洪熙": [(1425, 1425, "明")],
    "宣德": [(1426, 1435, "明")],
    "正统": [(1436, 1449, "明")],
    "景泰": [(1450, 1457, "明")],
    "天顺": [(1457, 1464, "明")],
    "成化": [(1465, 1487, "明")],
    "弘治": [(1488, 1505, "明")],
    "正德": [(1506, 1521, "明")],
    "嘉靖": [(1522, 1566, "明")],
    "隆庆": [(1567, 1572, "明")],
    "万历": [(1573, 1620, "明")],
    "泰昌": [(1620, 1620, "明")],
    "天启": [(1621, 1627, "明")],
    "崇祯": [(1628, 1644, "明")],
    # 清
    "顺治": [(1644, 1661, "清")],
    "康熙": [(1662, 1722, "清")],
    "雍正": [(1723, 1735, "清")],
    "乾隆": [(1736, 1795, "清")],
    "嘉庆": [(1796, 1820, "清")],
    "道光": [(1821, 1850, "清")],
    "咸丰": [(1851, 1861, "清")],
    "同治": [(1862, 1874, "清")],
    "光绪": [(1875, 1908, "清")],
    "宣统": [(1909, 1912, "清")],
}

CN_NUM_MAP = {
    "零": 0, "〇": 0, "○": 0, "元": 1, "一": 1, "二": 2, "三": 3, "四": 4,
    "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10, "廿": 20, "卅": 30,
}

TRAD_REIGN_MAP = str.maketrans({
    "貞": "贞", "觀": "观", "顯": "显", "慶": "庆", "龍": "龙",
    "總": "总", "儀": "仪", "鳳": "凤", "開": "开", "載": "载", "壽": "寿",
    "證": "证", "聖": "圣", "萬": "万", "歲": "岁", "歷": "历", "寶": "宝",
    "廣": "广", "興": "兴", "長": "长", "會": "会", "復": "复",
    "應": "应", "順": "顺", "運": "运", "統": "统", "國": "国",
    "寧": "宁", "豐": "丰", "紹": "绍", "義": "义",
    "樂": "乐", "啟": "启", "禎": "祯", "緒": "绪", "漢": "汉", "齊": "齐",
})


def parse_cn_year_num(token: str) -> int | None:
    t = token.strip()
    if not t:
        return None
    if t.isdigit():
        return int(t)
    if t == "元":
        return 1
    if len(t) == 1 and t in CN_NUM_MAP:
        return CN_NUM_MAP[t]
    if t.startswith("十"):
        if len(t) == 1:
            return 10
        if len(t) == 2 and t[1] in CN_NUM_MAP:
            return 10 + CN_NUM_MAP[t[1]]
    if t.startswith("廿"):
        return 20 + (CN_NUM_MAP.get(t[1], 0) if len(t) == 2 else 0)
    if t.startswith("卅"):
        return 30 + (CN_NUM_MAP.get(t[1], 0) if len(t) == 2 else 0)
    if "十" in t:
        parts = t.split("十")
        if len(parts) == 2:
            tens = CN_NUM_MAP.get(parts[0], None) if parts[0] else 1
            ones = CN_NUM_MAP.get(parts[1], 0) if parts[1] else 0
            if tens is not None:
                return tens * 10 + ones
    return None


def distance_km(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    mean_lat = math.radians((lat1 + lat2) / 2.0)
    return math.hypot(
        (lon1 - lon2) * 111.32 * math.cos(mean_lat),
        (lat1 - lat2) * 111.32,
    )


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def load_dist_items(dist_dir: Path) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    meta = json.loads((dist_dir / "data.json").read_text(encoding="utf-8"))
    if "parts" in meta:
        items: list[dict[str, Any]] = []
        for part in meta["parts"]:
            p = dist_dir / part
            raw = gzip.decompress(p.read_bytes()) if part.endswith(".gz") else p.read_bytes()
            items.extend(json.loads(raw.decode("utf-8")))
    else:
        items = meta.get("items", [])
    return meta, items


def run_audit(db_path: Path, output_dir: Path, label: str) -> dict[str, Any]:
    output_dir.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    report: dict[str, Any] = {
        "label": label,
        "timestamp": datetime.datetime.now().isoformat(timespec="seconds"),
        "db_path": str(db_path),
        "db_size_bytes": db_path.stat().st_size,
        "db_sha256": sha256_file(db_path),
        "counts": {},
        "checks": [],
    }

    def add_check(
        check_id: str,
        dimension: str,
        severity: str,
        title: str,
        count: int,
        samples: list[Any] | None = None,
        note: str = "",
    ) -> None:
        report["checks"].append(
            {
                "id": check_id,
                "dimension": dimension,
                "severity": severity,
                "title": title,
                "count": count,
                "status": "PASS" if count == 0 else ("INFO" if severity == "INFO" else "FAIL"),
                "note": note,
                "samples": (samples or [])[:30],
            }
        )

    tables = [
        r[0]
        for r in cur.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
        ).fetchall()
    ]
    for t in tables:
        report["counts"][t] = cur.execute(f'SELECT COUNT(*) FROM "{t}"').fetchone()[0]

    # =========================================================================
    # D1: 关系完整性与结构一致性
    # =========================================================================
    ic = [r[0] for r in cur.execute("PRAGMA integrity_check").fetchall()]
    add_check("D1.01", "D1_Integrity", "P0", "SQLite PRAGMA integrity_check", 0 if ic == ["ok"] else len(ic), ic if ic != ["ok"] else [])

    fk = [dict(r) for r in cur.execute("PRAGMA foreign_key_check").fetchall()]
    add_check("D1.02", "D1_Integrity", "P0", "SQLite PRAGMA foreign_key_check", len(fk), fk)

    soft_fks = [
        ("D1.03", "P0", "inscription_collations.inscription_id -> inscriptions",
         "SELECT c.entry_id, c.inscription_id FROM inscription_collations c LEFT JOIN inscriptions i ON c.inscription_id = i.inscription_id WHERE i.inscription_id IS NULL"),
        ("D1.04", "P0", "inscription_collations.entry_id -> inscriptions.original_entry_id",
         "SELECT c.entry_id, c.inscription_id FROM inscription_collations c LEFT JOIN inscriptions i ON c.entry_id = i.original_entry_id WHERE i.original_entry_id IS NULL"),
        ("D1.05", "P1", "inscription_collations.base_record_id -> source_records",
         "SELECT c.entry_id, c.base_record_id FROM inscription_collations c LEFT JOIN source_records s ON c.base_record_id = s.record_id WHERE c.base_record_id IS NOT NULL AND s.record_id IS NULL"),
        ("D1.06", "P0", "inscription_summaries.inscription_id -> inscriptions",
         "SELECT s.entry_id, s.inscription_id FROM inscription_summaries s LEFT JOIN inscriptions i ON s.inscription_id = i.inscription_id WHERE i.inscription_id IS NULL"),
        ("D1.07", "P0", "inscription_summaries.entry_id -> inscriptions.original_entry_id",
         "SELECT s.entry_id, s.inscription_id FROM inscription_summaries s LEFT JOIN inscriptions i ON s.entry_id = i.original_entry_id WHERE i.original_entry_id IS NULL"),
        ("D1.08", "P0", "inscription_relations.source/target -> inscriptions.original_entry_id",
         """SELECT r.relation_id, r.source_entry_id, r.target_entry_id, r.relation_type
            FROM inscription_relations r
            LEFT JOIN inscriptions i1 ON r.source_entry_id = i1.original_entry_id
            LEFT JOIN inscriptions i2 ON r.target_entry_id = i2.original_entry_id
            WHERE i1.original_entry_id IS NULL OR i2.original_entry_id IS NULL"""),
        ("D1.09", "P0", "inscription_relations 自指环 (source == target)",
         "SELECT relation_id, source_entry_id, relation_type FROM inscription_relations WHERE source_entry_id = target_entry_id"),
        ("D1.10", "P0", "source_records.monument_id 与 inscriptions.monument_id 不一致",
         """SELECT s.record_id, s.monument_id AS sr_mon, i.monument_id AS ins_mon, s.inscription_id
            FROM source_records s JOIN inscriptions i ON s.inscription_id = i.inscription_id
            WHERE s.monument_id != i.monument_id"""),
        ("D1.11", "P0", "孤立 monuments（无任何 inscriptions）",
         "SELECT m.monument_id, m.object_type FROM monuments m LEFT JOIN inscriptions i ON m.monument_id = i.monument_id WHERE i.inscription_id IS NULL"),
        ("D1.12", "P1", "无来源记录的 inscriptions（缺少 source_records）",
         "SELECT i.inscription_id, i.original_entry_id, i.title, i.sources_summary FROM inscriptions i LEFT JOIN source_records s ON i.inscription_id = s.inscription_id WHERE s.record_id IS NULL"),
        ("D1.13", "P0", "original_entry_id 重复值",
         "SELECT original_entry_id, COUNT(*) AS cnt FROM inscriptions GROUP BY original_entry_id HAVING cnt > 1"),
        ("D1.14", "P2", "孤立 places（未被任何 monument 引用的活跃地点）",
         """SELECT p.place_id, p.county, p.town, p.village, p.temple_name, p.site_name
            FROM places p
            WHERE COALESCE(p.is_archived, 0) = 0
              AND p.place_id NOT IN (SELECT current_place_id FROM monuments WHERE current_place_id IS NOT NULL)
              AND p.place_id NOT IN (SELECT original_place_id FROM monuments WHERE original_place_id IS NOT NULL)"""),
        ("D1.15", "P1", "多面载体刻面标签重复或仍为'主体/未分面'",
         """SELECT i.monument_id, COUNT(*) AS n_faces, GROUP_CONCAT(i.inscription_id || ':' || COALESCE(i.face_label,'')) AS faces
            FROM inscriptions i
            GROUP BY i.monument_id
            HAVING n_faces > 1 AND (
              COUNT(DISTINCT i.face_label) < n_faces
              OR SUM(CASE WHEN COALESCE(i.face_label,'') IN ('', '主体/未分面') THEN 1 ELSE 0 END) > 0
            )"""),
        ("D1.16", "P1", "inscription_relations 无向重边（反向重复存储）",
         """SELECT a.relation_id AS id1, b.relation_id AS id2, a.source_entry_id, a.target_entry_id, a.relation_type, b.relation_type AS rev_rel
            FROM inscription_relations a
            JOIN inscription_relations b ON a.source_entry_id = b.target_entry_id AND a.target_entry_id = b.source_entry_id AND a.relation_id < b.relation_id"""),
    ]
    for cid, sev, title, sql in soft_fks:
        rows = [dict(r) for r in cur.execute(sql).fetchall()]
        add_check(cid, "D1_Integrity", sev, title, len(rows), rows)

    # =========================================================================
    # D2: 受控词表、枚举值与字符/空值卫生
    # =========================================================================
    vocab_by_dim: dict[str, set[str]] = collections.defaultdict(set)
    for r in cur.execute("SELECT dimension, label_zh FROM vocabularies").fetchall():
        vocab_by_dim[r["dimension"]].add(r["label_zh"])

    vocab_checks = [
        ("D2.01", "monuments.object_type 越出受控词表(形制类别)", "monuments", "monument_id", "object_type", "形制类别"),
        ("D2.02", "monuments.material_std 越出受控词表(材质_标准类)", "monuments", "monument_id", "material_std", "材质_标准类"),
        ("D2.03", "monuments.condition_std 越出受控词表(保存状况_标准类)", "monuments", "monument_id", "condition_std", "保存状况_标准类"),
        ("D2.04", "monuments.extant_status 越出受控词表(存佚)", "monuments", "monument_id", "extant_status", "存佚"),
        ("D2.05", "inscriptions.inscription_type 越出受控词表(题材类别)", "inscriptions", "inscription_id", "inscription_type", "题材类别"),
    ]
    for cid, title, tbl, pk, col, dim in vocab_checks:
        allowed = vocab_by_dim.get(dim, set())
        rows = [
            {pk: r[pk], col: r[col]}
            for r in cur.execute(f"SELECT {pk}, {col} FROM {tbl}").fetchall()
            if r[col] is not None and r[col] != "" and r[col] not in allowed
        ]
        add_check(cid, "D2_Vocabulary", "P1", title, len(rows), rows, note=f"允许值({len(allowed)}): {sorted(allowed)}")

    # dating_precision 标准枚举（允许考证推断/现当代/分期等现行规范枚举，仅拦截非标长尾自造标签）
    allowed_dp = {
        "精确年", "考证推断精确年", "精确起止年",
        "年号区间", "年号分期", "跨年号区间",
        "朝代区间", "朝代分期", "跨朝代区间",
        "现当代区间", "考证推断区间", "下限断代", "上限断代", "年代不详", "",
    }
    bad_dp = [
        dict(r)
        for r in cur.execute(
            "SELECT inscription_id, original_entry_id, title, dating_raw, year_exact, not_before, not_after, dating_precision FROM inscriptions WHERE dating_precision IS NOT NULL AND dating_precision != ''"
        ).fetchall()
        if r["dating_precision"] not in allowed_dp
    ]
    add_check("D2.06", "D2_Vocabulary", "P2", "dating_precision 长尾非标准标签", len(bad_dp), bad_dp)

    # JSON 合法性
    bad_json = []
    for tbl, pk, col in [
        ("inscriptions", "inscription_id", "title_aliases_json"),
        ("inscriptions", "inscription_id", "bibliography_json"),
        ("inscriptions", "inscription_id", "event_dates_json"),
        ("inscription_collations", "entry_id", "collation_notes_json"),
    ]:
        for r in cur.execute(f"SELECT {pk}, {col} FROM {tbl} WHERE {col} IS NOT NULL AND {col} != ''").fetchall():
            try:
                json.loads(r[col])
            except Exception as e:
                bad_json.append({"table": tbl, "pk": r[pk], "col": col, "err": str(e)})
    add_check("D2.07", "D2_Vocabulary", "P0", "JSON 字段语法损坏", len(bad_json), bad_json)

    # 控制字符/乱码/首尾空白
    ctrl_re = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u200b\u200c\u200d\ufeff\ufffd\r]")
    ws_ctrl_issues = []
    for tbl, pk, cols in [
        ("inscriptions", "inscription_id", ["title", "face_label", "dating_raw", "sources_summary", "synthesized_intro", "primary_transcript"]),
        ("places", "place_id", ["city", "county", "town", "village", "site_name", "temple_name", "reference_place", "precision_desc"]),
        ("monuments", "monument_id", ["object_type", "material_std", "condition_std", "extant_status", "specific_spot"]),
    ]:
        for r in cur.execute(f"SELECT {pk}, {', '.join(cols)} FROM {tbl}").fetchall():
            for c in cols:
                v = r[c]
                if not isinstance(v, str) or not v:
                    continue
                m = ctrl_re.search(v)
                if m:
                    ws_ctrl_issues.append({"table": tbl, "pk": r[pk], "col": c, "issue": f"U+{ord(m.group(0)):04X}"})
                elif c not in ("primary_transcript", "synthesized_intro") and v != v.strip():
                    ws_ctrl_issues.append({"table": tbl, "pk": r[pk], "col": c, "issue": "edge_whitespace", "val": repr(v[:40])})
    add_check("D2.08", "D2_Vocabulary", "P1", "不可见控制符/乱码符/首尾空白", len(ws_ctrl_issues), ws_ctrl_issues)

    # =========================================================================
    # D3: 时间逻辑、朝代区间与历史年号纪年自洽
    # =========================================================================
    d3_inverted = [
        dict(r)
        for r in cur.execute(
            "SELECT inscription_id, original_entry_id, title, dating_raw, year_exact, not_before, not_after FROM inscriptions WHERE not_before IS NOT NULL AND not_after IS NOT NULL AND not_before > not_after"
        ).fetchall()
    ]
    add_check("D3.01", "D3_Temporal", "P0", "年代区间倒置 (not_before > not_after)", len(d3_inverted), d3_inverted)

    d3_exact_mismatch = [
        dict(r)
        for r in cur.execute(
            """SELECT inscription_id, original_entry_id, title, dating_raw, year_exact, not_before, not_after, dating_precision
               FROM inscriptions
               WHERE year_exact IS NOT NULL AND (not_before IS NULL OR not_after IS NULL OR not_before != year_exact OR not_after != year_exact)"""
        ).fetchall()
    ]
    add_check("D3.02", "D3_Temporal", "P1", "year_exact 与 not_before/not_after 不一致", len(d3_exact_mismatch), d3_exact_mismatch)

    d3_range_oob = [
        dict(r)
        for r in cur.execute(
            """SELECT inscription_id, original_entry_id, title, dating_raw, year_exact, not_before, not_after
               FROM inscriptions
               WHERE (year_exact IS NOT NULL AND (year_exact < 1 OR year_exact > 2026))
                  OR (not_before IS NOT NULL AND (not_before < -500 OR not_before > 2026))
                  OR (not_after IS NOT NULL AND (not_after < -500 OR not_after > 2026))"""
        ).fetchall()
    ]
    add_check("D3.03", "D3_Temporal", "P0", "公元年份超出合理范围", len(d3_range_oob), d3_range_oob)

    d3_prec_conflict = [
        dict(r)
        for r in cur.execute(
            """SELECT inscription_id, original_entry_id, title, dating_raw, year_exact, not_before, not_after, dating_precision
               FROM inscriptions
               WHERE (dating_precision IN ('精确年', '考证推断精确年') AND year_exact IS NULL)
                  OR (year_exact IS NOT NULL AND COALESCE(dating_precision,'') NOT IN ('精确年', '考证推断精确年'))"""
        ).fetchall()
    ]
    add_check("D3.04", "D3_Temporal", "P1", "dating_precision 与 year_exact 存在冲突", len(d3_prec_conflict), d3_prec_conflict)

    # 年号 <-> 公元年 & 朝代 <-> 公元区间 自洽核验
    reign_names_sorted = sorted(REIGN_ERAS.keys(), key=len, reverse=True)
    reign_pattern = re.compile(
        r"(" + "|".join(re.escape(k) for k in reign_names_sorted) + r")([元一二三四五六七八九十廿卅\d]{1,3})年"
    )
    minguo_re = re.compile(r"(?:中华)?民国([元一二三四五六七八九十廿卅\d]{1,3})年")
    dyn_prefix_re = re.compile(r"^(曹魏|西晋|北魏|东魏|西魏|北齐|北周|北朝|隋|唐|五代|后梁|后唐|后晋|后汉|后周|北汉|北宋|宋|金|伪齐|蒙古|元|明|清|民国)")

    d3_reign_mismatch = []
    d3_minguo_mismatch = []
    d3_reign_unparsed = []
    d3_dyn_conflict = []
    multi_markers = ("/", "／", "、", "至", "—", "-", "～", "~", "或", "？", "?", "及", "与")

    for r in cur.execute(
        "SELECT inscription_id, original_entry_id, title, dating_raw, year_exact, not_before, not_after, dating_precision FROM inscriptions"
    ).fetchall():
        dr = (r["dating_raw"] or "").translate(TRAD_REIGN_MAP).strip()
        ye, nb, na = r["year_exact"], r["not_before"], r["not_after"]
        if not dr:
            continue

        mm = minguo_re.search(dr)
        if mm:
            yr = parse_cn_year_num(mm.group(1))
            if yr is not None and 1 <= yr <= 38:
                expected = 1911 + yr
                if ye is not None and abs(ye - expected) > 1:
                    d3_minguo_mismatch.append({"entry_id": r["original_entry_id"], "dating_raw": r["dating_raw"], "year_exact": ye, "expected": expected})
                elif ye is None and nb is None and na is None:
                    d3_reign_unparsed.append({"entry_id": r["original_entry_id"], "dating_raw": r["dating_raw"], "expected": expected})

        matches = list(reign_pattern.finditer(dr))
        if len(matches) == 1 and not any(x in dr for x in multi_markers):
            m = matches[0]
            rname, ytok = m.group(1), m.group(2)
            ynum = parse_cn_year_num(ytok)
            if ynum is not None and ynum >= 1:
                candidates = []
                for start_y, end_y, dyn in REIGN_ERAS[rname]:
                    exp_y = start_y + ynum - 1
                    if start_y <= exp_y <= end_y + 2:
                        candidates.append(exp_y)
                if candidates:
                    if ye is not None and all(abs(ye - c) > 1 for c in candidates):
                        d3_reign_mismatch.append({
                            "entry_id": r["original_entry_id"], "title": r["title"][:24],
                            "dating_raw": r["dating_raw"], "year_exact": ye, "expected": candidates,
                        })
                    elif ye is None and nb is None and na is None:
                        d3_reign_unparsed.append({
                            "entry_id": r["original_entry_id"], "title": r["title"][:24],
                            "dating_raw": r["dating_raw"], "expected": candidates,
                        })

        # 单朝代前缀与 [not_before, not_after] 冲突检测（排除跨朝代描述、复刻及以明/元开头的他朝年号如明昌/明道/元祐/元丰/元符/元和/元光/元象）
        reign_false_prefix = ("明昌", "明道", "元祐", "元丰", "元符", "元和", "元光", "元象", "元康", "元嘉", "元兴", "元熙", "元始", "元鼎", "元封", "元朔", "元狩", "元凤", "元平", "元延", "元寿", "元初", "元永", "元德")
        if not dr.startswith(reign_false_prefix) and not any(x in dr for x in ("/", "／", "至", "—", "-", "～", "或", "复刻", "重刻", "补刻", "宋金", "金元", "明清", "元明", "唐宋")):
            dm = dyn_prefix_re.match(dr)
            if dm and nb is not None and na is not None:
                dyn = dm.group(1)
                lo, hi = DYNASTY_RANGES[dyn]
                if na < lo - 2 or nb > hi + 2:
                    d3_dyn_conflict.append({
                        "entry_id": r["original_entry_id"], "title": r["title"][:24],
                        "dating_raw": r["dating_raw"], "dynasty": dyn,
                        "expected_range": [lo, hi], "actual": [nb, na],
                    })

    add_check("D3.05", "D3_Temporal", "P0", "帝王年号纪年与 year_exact 冲突 (>1年)", len(d3_reign_mismatch), d3_reign_mismatch)
    add_check("D3.06", "D3_Temporal", "P0", "民国纪年与 year_exact 冲突 (>1年)", len(d3_minguo_mismatch), d3_minguo_mismatch)
    add_check("D3.07", "D3_Temporal", "P1", "dating_raw 含明确年号/民国年但公元年未解析", len(d3_reign_unparsed), d3_reign_unparsed)
    add_check("D3.08", "D3_Temporal", "P0", "dating_raw 朝代与 not_before/not_after 区间完全无交集", len(d3_dyn_conflict), d3_dyn_conflict)

    # Round 4 新增回归规则 D3.09 / D3.10
    d3_empty_dr = [
        dict(r) for r in cur.execute(
            "SELECT original_entry_id, year_exact, dating_precision FROM inscriptions WHERE year_exact IS NOT NULL AND COALESCE(TRIM(dating_raw),'') = ''"
        ).fetchall()
    ]
    add_check("D3.09", "D3_Temporal", "P1", "[R4回归] year_exact 非空但 dating_raw 留空", len(d3_empty_dr), d3_empty_dr)

    d3_overclaimed_exact = [
        dict(r) for r in cur.execute(
            """SELECT original_entry_id, title, dating_raw, year_exact, dating_precision
               FROM inscriptions
               WHERE dating_precision = '精确年'
                 AND (dating_raw LIKE '%暂作%' OR dating_raw LIKE '%暂定%' OR dating_raw LIKE '%疑%' OR dating_raw LIKE '%约%' OR dating_raw LIKE '%前后%' OR dating_raw LIKE '%以后%')"""
        ).fetchall()
    ]
    add_check("D3.10", "D3_Temporal", "P1", "[R4回归] 含暂作/约/疑等存疑词却标为精确年", len(d3_overclaimed_exact), d3_overclaimed_exact)

    # D3.11: 防止南宋对照纪年、庙号/谥号/帝王名残留，以及含具体年号/蒙古汗年/中文四位公元年却退化为朝代区间
    d3_nsong_or_unparsed_khan = []
    _nsong_re = re.compile(r"淳祐|淳佑|宝祐|宝佑|景定|咸淳|端平|嘉熙|绍定|宝庆|开禧|嘉定|绍熙|(?<![皇隆嘉崇])庆元|嘉泰|宋理宗|宋宁宗|宋度宗|宋恭帝|宋高宗|宋孝宗|宋光宗")
    _emp_name_re = re.compile(r"(?:完颜|忽必烈|石敬瑭|郭威|赵匡胤|赵顼|赵煦|李晔|元善见|爱育黎拔力八达|海陵王|卫绍王|高祖|高宗|太祖|世宗|哀宗|神宗|哲宗|穆宗|昭宗|(?:元仁宗|宋仁宗(?![年时])|金章宗(?![年时])))")
    _khan_zh_yr_re = re.compile(r"[（\(]一[〇零一二三四五六七八九]{3}|窝阔台|贵由|蒙哥|海迷失")
    for r in cur.execute("SELECT original_entry_id, title, dating_raw, year_exact, not_before, not_after, dating_precision FROM inscriptions").fetchall():
        dr = (r["dating_raw"] or "").strip()
        if not dr:
            continue
        reasons = []
        if _nsong_re.search(dr):
            reasons.append("南宋对照纪年残留")
        if _emp_name_re.search(dr) and "高宗至玄宗" not in dr and "唐高宗至武周" not in dr:
            reasons.append("庙号/谥号/帝王名残留")
        if r["year_exact"] is None and r["dating_precision"] == "朝代区间" and _khan_zh_yr_re.search(dr):
            reasons.append("含汗年/中文公元年却退化为朝代区间")
        if reasons:
            d3_nsong_or_unparsed_khan.append({
                "entry_id": r["original_entry_id"], "title": r["title"][:24],
                "dating_raw": dr, "year_exact": r["year_exact"],
                "range": [r["not_before"], r["not_after"]], "reasons": reasons,
            })
    add_check("D3.11", "D3_Temporal", "P1", "[终测回归] 南宋对照纪年/庙号帝王名残留或蒙古汗年未解析为精确年", len(d3_nsong_or_unparsed_khan), d3_nsong_or_unparsed_khan)

    # =========================================================================
    # D4: 空间坐标、区县归属与行政区划一致性
    # =========================================================================
    d4_partial = [
        dict(r) for r in cur.execute("SELECT place_id, county, town, village, lon_wgs84, lat_wgs84 FROM places WHERE (lon_wgs84 IS NULL) != (lat_wgs84 IS NULL)").fetchall()
    ]
    add_check("D4.01", "D4_Geospatial", "P0", "坐标半缺失（仅有经度或仅有纬度）", len(d4_partial), d4_partial)

    d4_oob = [
        dict(r)
        for r in cur.execute(
            """SELECT p.place_id, p.city, p.county, p.town, p.village, p.temple_name, p.site_name,
                      p.lon_wgs84, p.lat_wgs84, p.place_role
               FROM places p
               WHERE p.lon_wgs84 IS NOT NULL AND p.county IN ('城区','泽州县','高平市','阳城县','陵川县','沁水县')
                 AND (p.lon_wgs84 < ? OR p.lon_wgs84 > ? OR p.lat_wgs84 < ? OR p.lat_wgs84 > ?)""",
            (JC_LON_MIN, JC_LON_MAX, JC_LAT_MIN, JC_LAT_MAX),
        ).fetchall()
    ]
    add_check("D4.02", "D4_Geospatial", "P0", "晋城六区县条目坐标越出晋城经纬度包络框", len(d4_oob), d4_oob)

    d4_self_orig = [
        dict(r) for r in cur.execute("SELECT monument_id, current_place_id, original_place_id FROM monuments WHERE original_place_id IS NOT NULL AND current_place_id = original_place_id").fetchall()
    ]
    add_check("D4.03", "D4_Geospatial", "P1", "monuments.original_place_id 与 current_place_id 相同（冗余自指）", len(d4_self_orig), d4_self_orig)

    d4_temple_site_dup = [
        dict(r) for r in cur.execute("SELECT place_id, county, town, village, temple_name, site_name FROM places WHERE COALESCE(temple_name,'') != '' AND temple_name = site_name").fetchall()
    ]
    add_check("D4.04", "D4_Geospatial", "P1", "places.temple_name 与 site_name 冗余重复", len(d4_temple_site_dup), d4_temple_site_dup)

    d4_dup_places = [
        dict(r)
        for r in cur.execute(
            """SELECT place_role, COALESCE(city,'') AS city, COALESCE(county,'') AS county,
                      COALESCE(town,'') AS town, COALESCE(village,'') AS village,
                      COALESCE(temple_name,'') AS temple_name, COALESCE(site_name,'') AS site_name,
                      ROUND(COALESCE(lon_wgs84,-999), 6) AS lon6, ROUND(COALESCE(lat_wgs84,-999), 6) AS lat6,
                      COALESCE(precision_desc,'') AS prec, COUNT(*) AS cnt, GROUP_CONCAT(place_id) AS ids
               FROM places
               WHERE COALESCE(is_archived, 0) = 0
               GROUP BY 1,2,3,4,5,6,7,8,9,10
               HAVING cnt > 1"""
        ).fetchall()
    ]
    add_check("D4.05", "D4_Geospatial", "P2", "places 完全重复地点记录", len(d4_dup_places), d4_dup_places)

    # 乡镇空间离群检查 (>18 km)
    town_pts: dict[tuple[str, str], list[dict[str, Any]]] = collections.defaultdict(list)
    for r in cur.execute(
        """SELECT place_id, county, town, village, temple_name, site_name, lon_wgs84, lat_wgs84, precision_desc
           FROM places
           WHERE county IN ('城区','泽州县','高平市','阳城县','陵川县','沁水县')
             AND COALESCE(town,'') != '' AND lon_wgs84 IS NOT NULL AND lat_wgs84 IS NOT NULL"""
    ).fetchall():
        town_pts[(r["county"], r["town"])].append(dict(r))

    # 2026-12-30 人工核实确属真实远距边村/撤乡并镇/文献原址（避免扭曲真实坐标）
    VERIFIED_D406_ALLOWLIST = {
        "PLC-02403",  # 沁水县端氏镇佛堂头村白云寺（核实确属端氏镇北部山村）
        "PLC-02189",  # 沁水县端氏镇山泽村白云寺（核实确属端氏镇北部山村）
        "PLC-02486",  # 沁水县郑庄镇西古堆村（2021年苏庄乡并入郑庄镇）
        "PLC-02944",  # 陵川县马圪当乡罗圈窑村（南太行深山边村，旧属古郊乡）
        "PLC-02139",  # 沁水县龙港镇黄道士洞（原址双坐标，远郊山洞遗址）
    }
    d4_town_outliers = []
    for (county, town), pts in town_pts.items():
        if len(pts) < 5:
            continue
        med_lon = statistics.median(p["lon_wgs84"] for p in pts)
        med_lat = statistics.median(p["lat_wgs84"] for p in pts)
        for p in pts:
            if p["place_id"] in VERIFIED_D406_ALLOWLIST:
                continue
            d = distance_km(p["lon_wgs84"], p["lat_wgs84"], med_lon, med_lat)
            if d > 18.0:
                d4_town_outliers.append({
                    "place_id": p["place_id"], "county": county, "town": town,
                    "village": p["village"], "temple": p["temple_name"], "site": p["site_name"],
                    "lon": p["lon_wgs84"], "lat": p["lat_wgs84"], "dist_km": round(d, 2),
                })
    d4_town_outliers.sort(key=lambda x: -x["dist_km"])
    add_check("D4.06", "D4_Geospatial", "P1", "坐标距所属乡镇中位数中心 > 18 km（疑似跨镇错配）", len(d4_town_outliers), d4_town_outliers)

    # 同村坐标跨度 > 3 km（仅统计活跃地点，排除已确认真实远距原址/山寺村）
    VERIFIED_D407_ALLOWLIST = {
        ("泽州县", "晋庙铺镇", "拦车村"),   # 仅原址碗子城 PLC-00579 距村 8.6km，现存两处仅 0.31km
        ("高平市", "神农镇", "李家庄村"),   # 仅原址羊头山清化寺 PLC-01757 距神农庙 5.2km
        ("沁水县", "张村乡", "冯村"),       # 鹿台山香岩寺 PLC-02203 距村中五谷庙约 3.6km
    }
    village_pts: dict[tuple[str, str, str], list[dict[str, Any]]] = collections.defaultdict(list)
    for r in cur.execute(
        """SELECT place_id, county, town, village, temple_name, site_name, lon_wgs84, lat_wgs84, precision_desc
           FROM places
           WHERE COALESCE(is_archived, 0) = 0
             AND county IN ('城区','泽州县','高平市','阳城县','陵川县','沁水县')
             AND COALESCE(town,'') != '' AND COALESCE(village,'') != ''
             AND lon_wgs84 IS NOT NULL AND lat_wgs84 IS NOT NULL"""
    ).fetchall():
        village_pts[(r["county"], r["town"], r["village"])].append(dict(r))

    d4_village_spread = []
    for (county, town, village), pts in village_pts.items():
        if len(pts) < 2 or (county, town, village) in VERIFIED_D407_ALLOWLIST:
            continue
        max_d, pair = 0.0, None
        for i in range(len(pts)):
            for j in range(i + 1, len(pts)):
                d = distance_km(pts[i]["lon_wgs84"], pts[i]["lat_wgs84"], pts[j]["lon_wgs84"], pts[j]["lat_wgs84"])
                if d > max_d:
                    max_d, pair = d, (pts[i]["place_id"], pts[j]["place_id"])
        if max_d > 3.0:
            d4_village_spread.append({
                "county": county, "town": town, "village": village,
                "n_places": len(pts), "max_spread_km": round(max_d, 2), "farthest_pair": pair,
            })
    d4_village_spread.sort(key=lambda x: -x["max_spread_km"])
    add_check("D4.07", "D4_Geospatial", "P1", "同村地点群坐标跨度 > 3 km（疑似同名异村或坐标漂移）", len(d4_village_spread), d4_village_spread)

    # 地名规范异常
    d4_bad_admin = [
        dict(r)
        for r in cur.execute(
            """SELECT place_id, county, town, village, place_role
               FROM places
               WHERE town IN ('原城关', '东沟镇')
                  OR village LIKE '%村村'
                  OR (COALESCE(town,'') != '' AND COALESCE(village,'') LIKE town || '%')"""
        ).fetchall()
    ]
    add_check("D4.08", "D4_Geospatial", "P1", "地名规范异常（旧镇名/村村后缀/村含镇前缀）", len(d4_bad_admin), d4_bad_admin)

    # 同乡镇名归属多个区县检查（跨区县乡镇挂错）
    town_counties: dict[str, dict[str, int]] = collections.defaultdict(lambda: collections.defaultdict(int))
    for r in cur.execute(
        "SELECT county, town, COUNT(*) AS cnt FROM places WHERE county IN ('城区','泽州县','高平市','阳城县','陵川县','沁水县') AND COALESCE(town,'') != '' GROUP BY county, town"
    ).fetchall():
        town_counties[r["town"]][r["county"]] += r["cnt"]
    d4_cross_county_town = [
        {"town": t, "counties": dict(cs)}
        for t, cs in sorted(town_counties.items())
        if len(cs) > 1
    ]
    add_check("D4.09", "D4_Geospatial", "P1", "同一乡镇名出现在多个区县下（核查是否真同名或区县归属错误）", len(d4_cross_county_town), d4_cross_county_town)

    # 坐标状态冲突（排除合理的 '书载地点，未核坐标' + '待定位' 组合）
    d4_coord_status = [
        dict(r)
        for r in cur.execute(
            """SELECT place_id, county, town, village, lon_wgs84, lat_wgs84, precision_desc, coord_status
               FROM places
               WHERE (lon_wgs84 IS NULL AND COALESCE(precision_desc,'') NOT IN ('', '待定位', '县域未定位', '文献原址', '无可靠落点', '书载地点，未核坐标')
                      AND precision_desc NOT LIKE '%待定位%' AND precision_desc NOT LIKE '%县域%' AND precision_desc NOT LIKE '%未定位%' AND precision_desc NOT LIKE '%未核坐标%')
                  OR (lon_wgs84 IS NOT NULL AND COALESCE(coord_status,'') LIKE '%未定位%')"""
        ).fetchall()
    ]
    add_check("D4.10", "D4_Geospatial", "P2", "坐标有无与 precision_desc/coord_status 状态冲突", len(d4_coord_status), d4_coord_status)

    # Round 4 新增地理回归规则 D4.11 / D4.12 / D4.13
    d4_bad_temple = [
        dict(r) for r in cur.execute(
            "SELECT place_id, county, town, village, temple_name, site_name FROM places WHERE temple_name LIKE '%镇寺' OR temple_name LIKE '%乡寺' OR temple_name LIKE '%村寺' OR temple_name LIKE '%街道%' OR (temple_name LIKE '城%' AND LENGTH(temple_name) >= 6)"
        ).fetchall()
    ]
    add_check("D4.11", "D4_Geospatial", "P1", "[R4回归] temple_name 误切行政区划或截断前缀", len(d4_bad_temple), d4_bad_temple)

    d4_ref_poll = [
        dict(r) for r in cur.execute(
            "SELECT place_id, reference_place FROM places WHERE reference_place LIKE '%三宝石塔具体位置待核%' OR reference_place LIKE '高都东岳庙，碑存%' OR reference_place LIKE '%办街道事处%'"
        ).fetchall()
    ]
    add_check("D4.12", "D4_Geospatial", "P2", "[R4回归] reference_place 跨条目文本污染", len(d4_ref_poll), d4_ref_poll)

    sr_text_by_mon: dict[str, str] = collections.defaultdict(str)
    for r in cur.execute("SELECT monument_id, source_location, intro_text FROM source_records").fetchall():
        sr_text_by_mon[r["monument_id"]] += " " + (r["source_location"] or "") + " " + (r["intro_text"] or "")
    d4_museum_snap = [
        dict(r)
        for r in cur.execute(
            """SELECT m.monument_id, i.original_entry_id, i.title, m.book_location_raw, p.site_name
               FROM monuments m JOIN inscriptions i ON i.monument_id=m.monument_id JOIN places p ON p.place_id=m.current_place_id
               WHERE p.site_name LIKE '%博物馆%'"""
        ).fetchall()
        if not any(k in ((r["book_location_raw"] or "") + sr_text_by_mon[r["monument_id"]]) for k in ("博物馆", "文博", "文管所", "碑廊", "文庙", "明伦堂", "一中", "文物局", "文物馆", "陈列", "馆藏", "县馆", "市馆"))
    ]
    add_check("D4.13", "D4_Geospatial", "P0", "[R4回归] 无文献依据误吸附博物馆（JC-08101类）", len(d4_museum_snap), d4_museum_snap)

    # Round 11 新增双坐标迁址完整性检查 D4.14
    d4_reloc_bad = []
    museum_pat = re.compile(r"博物馆|文博馆|文物馆|碑林|文管所")
    for r in cur.execute(
        """SELECT i.original_entry_id, m.original_place_id, m.current_place_id,
                  op.site_name o_site, op.temple_name o_temple, op.reference_place o_ref,
                  cp.site_name c_site, cp.temple_name c_temple, cp.reference_place c_ref
           FROM inscriptions i JOIN monuments m ON m.monument_id=i.monument_id
           JOIN places op ON op.place_id=m.original_place_id
           JOIN places cp ON cp.place_id=m.current_place_id
           WHERE m.original_place_id IS NOT NULL"""
    ).fetchall():
        if r["original_place_id"] == r["current_place_id"]:
            d4_reloc_bad.append({"entry_id": r["original_entry_id"], "issue": "orig_eq_curr"})
        else:
            ol = " ".join(filter(None, [r["o_site"], r["o_temple"], r["o_ref"]]))
            cl = " ".join(filter(None, [r["c_site"], r["c_temple"], r["c_ref"]]))
            if museum_pat.search(ol) and not museum_pat.search(cl):
                d4_reloc_bad.append({"entry_id": r["original_entry_id"], "issue": "reversed_museum", "orig": ol, "curr": cl})
    add_check("D4.14", "D4_Geospatial", "P1", "[R11回归] 双坐标迁址逻辑异常（原址=现存地或博物馆原址倒挂）", len(d4_reloc_bad), d4_reloc_bad)

    # =========================================================================
    # D5: 物理尺寸与存佚/状况属性自洽
    # =========================================================================
    d5_nonpos = [
        dict(r) for r in cur.execute("SELECT monument_id, size_raw, height_cm, width_cm, depth_cm FROM monuments WHERE (height_cm IS NOT NULL AND height_cm <= 0) OR (width_cm IS NOT NULL AND width_cm <= 0) OR (depth_cm IS NOT NULL AND depth_cm <= 0)").fetchall()
    ]
    add_check("D5.01", "D5_Physical", "P0", "物理尺寸为 0 或负数", len(d5_nonpos), d5_nonpos)

    d5_extreme = [
        dict(r)
        for r in cur.execute(
            """SELECT monument_id, object_type, size_raw, height_cm, width_cm, depth_cm
               FROM monuments
               WHERE object_type NOT IN ('石窟', '摩崖石刻')
                 AND ((height_cm IS NOT NULL AND (height_cm > 1000 OR height_cm < 3))
                   OR (width_cm IS NOT NULL AND (width_cm > 600 OR width_cm < 3))
                   OR (depth_cm IS NOT NULL AND (depth_cm > 300 OR depth_cm < 0.5)))"""
        ).fetchall()
    ]
    add_check("D5.02", "D5_Physical", "P1", "非石窟/摩崖石刻物理尺寸极端离群", len(d5_extreme), d5_extreme)

    d5_thick_swap = [
        dict(r)
        for r in cur.execute(
            """SELECT monument_id, object_type, size_raw, height_cm, width_cm, depth_cm
               FROM monuments
               WHERE depth_cm IS NOT NULL
                 AND ((height_cm IS NOT NULL AND depth_cm > height_cm * 1.2)
                   OR (width_cm IS NOT NULL AND depth_cm > width_cm * 1.2))
                 AND object_type IN ('地面立碑', '嵌壁刻石', '一般碑碣（立嵌未详）', '墓志葬具')"""
        ).fetchall()
    ]
    add_check("D5.03", "D5_Physical", "P1", "碑碣/墓志厚度显著大于高或宽（疑似长宽厚错位）", len(d5_thick_swap), d5_thick_swap)

    dim_re = re.compile(r"(?:高|长|宽|广|厚|径|通高|碑高|碑身高|边长|方)\s*[约]?\s*\d+(?:\.\d+)?\s*(?:厘米|公分|cm|米|m|尺|寸)", re.I)
    d5_unparsed_size = [
        dict(r)
        for r in cur.execute(
            "SELECT monument_id, object_type, size_raw FROM monuments WHERE COALESCE(size_raw,'') != '' AND height_cm IS NULL AND width_cm IS NULL AND depth_cm IS NULL"
        ).fetchall()
        if dim_re.search(r["size_raw"])
    ]
    add_check("D5.04", "D5_Physical", "P2", "size_raw 含明确度量数据但结构化尺寸全空", len(d5_unparsed_size), d5_unparsed_size)

    # 修正后使用正确词表值 '不存' / '完好' / '基本完好'，以及核查不存条目是否挂了田野实景照
    d5_extant_conflict = [
        dict(r)
        for r in cur.execute(
            """SELECT m.monument_id, m.extant_status, m.condition_std, m.condition_raw,
                      (SELECT COUNT(*) FROM media md WHERE md.monument_id = m.monument_id AND md.media_type IN ('field_photo', 'tonglan_photo', 'stitched_photo', 'self_photo')) AS n_site_photos
               FROM monuments m
               WHERE (m.extant_status = '不存' AND m.condition_std IN ('完好', '基本完好'))
                  OR (m.extant_status = '不存' AND EXISTS (SELECT 1 FROM media md WHERE md.monument_id = m.monument_id AND md.media_type IN ('field_photo', 'stitched_photo', 'self_photo')))"""
        ).fetchall()
    ]
    add_check("D5.05", "D5_Physical", "P1", "存佚='不存'却标为完好或挂有田野实景照", len(d5_extant_conflict), d5_extant_conflict)

    # 尺寸单位换算疑误：size_raw 写 "米"（不含厘米/毫米）但 height_cm < 10（疑似未乘100）
    d5_unit_err = []
    for r in cur.execute("SELECT monument_id, object_type, size_raw, height_cm, width_cm, depth_cm FROM monuments WHERE COALESCE(size_raw,'') LIKE '%米%' AND size_raw NOT LIKE '%厘米%' AND size_raw NOT LIKE '%毫米%'").fetchall():
        if (r["height_cm"] is not None and r["height_cm"] < 15) or (r["width_cm"] is not None and r["width_cm"] < 10):
            d5_unit_err.append(dict(r))
    add_check("D5.06", "D5_Physical", "P1", "size_raw 为米制但解析值疑似漏乘 100", len(d5_unit_err), d5_unit_err)

    # Round 4 新增物理属性回归规则 D5.07 / D5.08
    d5_qingshi = [
        dict(r) for r in cur.execute("SELECT monument_id, material_raw, material_std FROM monuments WHERE material_raw LIKE '%青石%' AND material_std='石质'").fetchall()
    ]
    add_check("D5.07", "D5_Physical", "P1", "[R4回归] 青石材质误归泛化“石质”", len(d5_qingshi), d5_qingshi)

    d5_lost_raw = [
        dict(r) for r in cur.execute("SELECT monument_id, extant_status, condition_raw FROM monuments WHERE extant_status='不存' AND (COALESCE(condition_raw,'') LIKE '%完好%' OR COALESCE(condition_raw,'') LIKE '%完整%')").fetchall()
    ]
    add_check("D5.08", "D5_Physical", "P1", "[R4回归] 存佚='不存'却在 condition_raw 残留完好/完整", len(d5_lost_raw), d5_lost_raw)

    # =========================================================================
    # D6: 录文、校勘、摘要、去重与元数据一致性
    # =========================================================================
    sr_books: dict[str, set[str]] = collections.defaultdict(set)
    for r in cur.execute("SELECT inscription_id, source_book FROM source_records WHERE inscription_id IS NOT NULL").fetchall():
        sr_books[r["inscription_id"]].add(r["source_book"])

    d6_src_sync = []
    for r in cur.execute("SELECT inscription_id, original_entry_id, sources_summary FROM inscriptions").fetchall():
        actual = sr_books.get(r["inscription_id"], set())
        ss = (r["sources_summary"] or "").strip()
        missing = [b for b in sorted(actual) if b not in ss]
        if missing:
            d6_src_sync.append({"entry_id": r["original_entry_id"], "sources_summary": ss, "missing": missing})
    add_check("D6.01", "D6_TextMeta", "P1", "sources_summary 缺少 source_records 中已收录书目", len(d6_src_sync), d6_src_sync)

    d6_pt_missing = [
        dict(r)
        for r in cur.execute(
            """SELECT i.inscription_id, i.original_entry_id, i.title, COUNT(s.record_id) AS n_sr_with_text
               FROM inscriptions i JOIN source_records s ON s.inscription_id = i.inscription_id
               WHERE COALESCE(TRIM(i.primary_transcript), '') = '' AND COALESCE(TRIM(s.transcript_text), '') != ''
               GROUP BY i.inscription_id"""
        ).fetchall()
    ]
    add_check("D6.02", "D6_TextMeta", "P1", "primary_transcript 为空但 source_records 含有效录文", len(d6_pt_missing), d6_pt_missing)

    d6_single_pt_diff = [
        dict(r)
        for r in cur.execute(
            """SELECT i.inscription_id, i.original_entry_id, i.title, LENGTH(i.primary_transcript) AS pt_len, LENGTH(s.transcript_text) AS sr_len
               FROM inscriptions i
               JOIN (
                 SELECT inscription_id, MAX(transcript_text) AS transcript_text, COUNT(*) AS cnt
                 FROM source_records WHERE COALESCE(TRIM(transcript_text), '') != ''
                 GROUP BY inscription_id HAVING cnt = 1
               ) s ON s.inscription_id = i.inscription_id
               WHERE COALESCE(i.primary_transcript, '') != COALESCE(s.transcript_text, '')"""
        ).fetchall()
    ]
    add_check("D6.03", "D6_TextMeta", "P2", "仅单版本录文时双表录文不一致", len(d6_single_pt_diff), d6_single_pt_diff)

    # 精准检测 LLM 幻觉/Markdown 残留（排除现代碑文正文里的正常“以下是捐款名额”）
    llm_leak_re = re.compile(r"(```|###|\*\*|作为(?:一个)?AI|无法识别|请提供|抱歉[，,]|根据您提供|总结如下：|简介如下：|好的[，,]我)", re.I)
    d6_llm_leak = []
    for tbl, pk, col in [
        ("inscriptions", "original_entry_id", "primary_transcript"),
        ("inscriptions", "original_entry_id", "synthesized_intro"),
        ("inscription_summaries", "entry_id", "modern_summary"),
        ("inscription_collations", "entry_id", "collated_text"),
    ]:
        for r in cur.execute(f"SELECT {pk}, {col} FROM {tbl} WHERE {col} IS NOT NULL AND {col} != ''").fetchall():
            m = llm_leak_re.search(r[col])
            if m:
                d6_llm_leak.append({"table": tbl, "pk": r[pk], "col": col, "match": m.group(0), "snippet": r[col][max(0, m.start() - 12):m.end() + 20]})
    add_check("D6.04", "D6_TextMeta", "P1", "录文/简介/摘要/校勘含疑似 LLM 话术或 Markdown 残留", len(d6_llm_leak), d6_llm_leak)

    nonstd_lacuna_re = re.compile(r"([■▫▢▣▤▥▦▧▨▩◻◼◽◾]|口{3,})")
    d6_lacuna = [
        {"entry_id": r["original_entry_id"], "title": r["title"][:24], "match": nonstd_lacuna_re.search(r["primary_transcript"]).group(0)}
        for r in cur.execute("SELECT original_entry_id, title, primary_transcript FROM inscriptions WHERE primary_transcript IS NOT NULL AND primary_transcript != ''").fetchall()
        if nonstd_lacuna_re.search(r["primary_transcript"])
    ]
    add_check("D6.05", "D6_TextMeta", "P1", "primary_transcript 含非标准缺字符号或连续'口口口'", len(d6_lacuna), d6_lacuna)

    prefix_re = re.compile(r"^\s*(?:\d+[.、．\s]|（\d+）|\(\d+\)|[①②③④⑤⑥⑦⑧⑨⑩]|\*)")
    d6_title_issues = []
    for r in cur.execute("SELECT inscription_id, original_entry_id, title FROM inscriptions").fetchall():
        t = r["title"] or ""
        issues = []
        if not t.strip():
            issues.append("empty_title")
        if prefix_re.search(t):
            issues.append("stray_number_prefix")
        for lo, hi in (("（", "）"), ("(", ")"), ("《", "》"), ("【", "】")):
            if t.count(lo) != t.count(hi):
                issues.append(f"unmatched_{lo}{hi}")
        if issues:
            d6_title_issues.append({"entry_id": r["original_entry_id"], "title": t, "issues": issues})
    add_check("D6.06", "D6_TextMeta", "P1", "题名异常（空题名/残留序号前缀/括号不配对）", len(d6_title_issues), d6_title_issues)

    d6_dup_entries = [
        dict(r)
        for r in cur.execute(
            """SELECT p.county, COALESCE(p.town,'') AS town, COALESCE(p.village,'') AS village,
                      i.title, COALESCE(CAST(i.year_exact AS TEXT), COALESCE(i.dating_raw,'')) AS dt,
                      COUNT(DISTINCT i.monument_id) AS n_mon,
                      GROUP_CONCAT(i.original_entry_id) AS entry_ids
               FROM inscriptions i
               JOIN monuments m ON m.monument_id = i.monument_id
               LEFT JOIN places p ON p.place_id = m.current_place_id
               WHERE i.title NOT IN ('无题', '残碑', '造像记', '造像碑', '功德碑', '重修庙碑', '墓志铭', '碑记', '神道碑', '布施碑', '题名碑')
                 AND LENGTH(i.title) >= 6
               GROUP BY p.county, town, village, i.title, dt
               HAVING n_mon > 1"""
        ).fetchall()
    ]
    add_check("D6.07", "D6_TextMeta", "P2", "同村同题名同年代跨载体疑似残留重复", len(d6_dup_entries), d6_dup_entries)

    # 现代纪年漏零（排除前面紧跟数字如 一九二五年、一四二五年、九二六年）
    mod_year_re = re.compile(r"(?<![一二三四五六七八九〇零○\d])二[一二三四五六七八九]年")
    d6_modern_zero = []
    for r in cur.execute(
        "SELECT original_entry_id, title, year_exact, primary_transcript FROM inscriptions WHERE COALESCE(year_exact, 0) >= 2000 AND primary_transcript IS NOT NULL"
    ).fetchall():
        m = mod_year_re.search(r["primary_transcript"])
        if m:
            d6_modern_zero.append({
                "entry_id": r["original_entry_id"], "year_exact": r["year_exact"],
                "match": m.group(0), "snippet": r["primary_transcript"][max(0, m.start() - 10):m.end() + 15],
            })
    add_check("D6.08", "D6_TextMeta", "P1", "2000年后碑文疑似 OCR 漏零纪年（排除四位/三位年份）", len(d6_modern_zero), d6_modern_zero)

    d6_collation_anom = [
        dict(r)
        for r in cur.execute(
            """SELECT c.entry_id, c.status, LENGTH(c.collated_text) AS col_len,
                      LENGTH(COALESCE(i.primary_transcript,'')) AS pt_len
               FROM inscription_collations c
               JOIN inscriptions i ON i.inscription_id = c.inscription_id
               WHERE COALESCE(TRIM(c.collated_text),'') = ''
                  OR (LENGTH(COALESCE(i.primary_transcript,'')) > 50 AND LENGTH(c.collated_text) < LENGTH(i.primary_transcript) * 0.4)"""
        ).fetchall()
    ]
    add_check("D6.09", "D6_TextMeta", "P1", "校勘文本为空或长度严重截断 (<40% 主录文)", len(d6_collation_anom), d6_collation_anom)

    # 录文重复循环/VLM卡死检测（连续重复 6+ 字片段 4 次以上）
    stutter_re = re.compile(r"([^\s，。；：、！？□]{6,20})\1{3,}")
    d6_stutter = []
    for r in cur.execute("SELECT original_entry_id, title, primary_transcript FROM inscriptions WHERE primary_transcript IS NOT NULL AND LENGTH(primary_transcript) > 40").fetchall():
        m = stutter_re.search(r["primary_transcript"])
        if m:
            d6_stutter.append({"entry_id": r["original_entry_id"], "title": r["title"][:24], "repeat": m.group(0)[:45]})
    add_check("D6.10", "D6_TextMeta", "P1", "录文疑似 OCR/VLM 重复循环卡死", len(d6_stutter), d6_stutter)

    # 简介缺失检查
    d6_empty_intro = [
        dict(r) for r in cur.execute("SELECT original_entry_id, title FROM inscriptions WHERE COALESCE(TRIM(synthesized_intro),'') = ''").fetchall()
    ]
    add_check("D6.11", "D6_TextMeta", "P2", "synthesized_intro 为空", len(d6_empty_intro), d6_empty_intro)

    # Round 4 新增分类与题名异体字回归规则 D6.12 / D6.13 / D6.14
    d6_jp_title = [
        dict(r) for r in cur.execute("SELECT original_entry_id, title FROM inscriptions WHERE title LIKE '%満%' OR title LIKE '%実%' OR title LIKE '%広%' OR title LIKE '%駅%'").fetchall()
    ]
    add_check("D6.12", "D6_TextMeta", "P2", "[R4回归] 题名含日文新字体/非规范异体字", len(d6_jp_title), d6_jp_title)

    d6_grotto_mis = [
        dict(r) for r in cur.execute("SELECT i.original_entry_id, i.title, m.object_type FROM inscriptions i JOIN monuments m ON m.monument_id=i.monument_id WHERE i.title LIKE '%石窟' AND m.object_type != '石窟'").fetchall()
    ]
    add_check("D6.13", "D6_TextMeta", "P1", "[R4回归] 题名明确为石窟但 object_type 非石窟", len(d6_grotto_mis), d6_grotto_mis)

    d6_notext_tr = [
        dict(r) for r in cur.execute("SELECT original_entry_id, title, inscription_type FROM inscriptions WHERE inscription_type='纯图像或无字器物' AND LENGTH(TRIM(COALESCE(primary_transcript,''))) >= 4").fetchall()
    ]
    add_check("D6.14", "D6_TextMeta", "P1", "[R4回归] 标为纯图像或无字器物但含有效录文", len(d6_notext_tr), d6_notext_tr)

    # Round 5 + Round 8 + Round 10 新增深度一致性与 OCR 回归规则 D6.15 ~ D6.18
    ocr_guard_re = re.compile(
        r"(?:卜[一二]月|漫患|贞碾|鸣呼|九州岛|[砧延]筑|勤石|通都犬邑|康照|工程浩太|(?:谓|颂)日[：:「“]|"
        r"(?:^|[\n。，；：\s])(?:贵|貴)大(?:清|明|金|元|宋)|"
        r"(?:岁次|年|康熙|乾隆|嘉庆|道光|咸丰|同治|光绪|宣统|成化|嘉靖|万历|万暦|萬曆|崇祯|顺治|雍正|民国|至元|大德|至正|大定|皇统|泰和|承安|兴定|正大|元光|明昌|正德|弘治|正统|景泰|天顺|永乐|洪武|宣德|隆庆|天启)[甲丙戊庚壬]戊|"
        r"(?:^|[\n。，；：\s])岂(?:大清|大明|大金|大元|大宋|康熙|乾隆|嘉庆|嘉慶|道光|咸丰|咸豐|同治|光绪|光緒|宣统|宣統|万历|万暦|萬曆|嘉靖|崇祯|崇禎|顺治|順治|雍正|民国|民國)|"
        r"(?<![形样模仪款格定正老旧新一二卧立横竖礼算公])式(?:佰|拾|仟|万|两|钱|分|文|贯|吊|百))"
    )
    d6_ocr_conf = [
        {"entry_id": r["original_entry_id"], "hit": ocr_guard_re.search(r["primary_transcript"]).group(0)}
        for r in cur.execute("SELECT original_entry_id, primary_transcript FROM inscriptions WHERE COALESCE(primary_transcript,'') != ''").fetchall()
        if ocr_guard_re.search(r["primary_transcript"])
    ]
    add_check("D6.15", "D6_TextMeta", "P1", "[R5回归] 录文残留确定性高频 OCR 混淆词", len(d6_ocr_conf), d6_ocr_conf)

    d6_enum_frac = []
    for r in cur.execute(
        """SELECT i.original_entry_id, i.monument_id, m.condition_raw
           FROM inscriptions i JOIN monuments m ON m.monument_id=i.monument_id
           WHERE i.synthesized_intro LIKE '%严重残损、断裂%'"""
    ).fetchall():
        ev = (r["condition_raw"] or "") + " " + sr_text_by_mon.get(r["monument_id"], "")
        if not any(k in ev for k in ("断", "折", "碎", "半截", "两截", "三截", "劈", "截")):
            d6_enum_frac.append({"entry_id": r["original_entry_id"], "condition_raw": r["condition_raw"]})
    add_check("D6.16", "D6_TextMeta", "P2", "[R5回归] 简介残留 condition_std 枚举“严重残损、断裂”泄露", len(d6_enum_frac), d6_enum_frac)

    d6_horiz_high = []
    for r in cur.execute(
        """SELECT i.original_entry_id, i.monument_id, m.height_cm, m.width_cm, i.synthesized_intro
           FROM inscriptions i JOIN monuments m ON m.monument_id=i.monument_id
           WHERE m.height_type='长（横式/卧式主体）' AND m.height_cm IS NOT NULL AND m.width_cm IS NOT NULL"""
    ).fetchall():
        hs = str(int(r["height_cm"])) if float(r["height_cm"]).is_integer() else str(r["height_cm"])
        ws = str(int(r["width_cm"])) if float(r["width_cm"]).is_integer() else str(r["width_cm"])
        if re.search(rf"(?:碑|石|碣|匾|额)?高{re.escape(hs)}厘米[，,、\s]*宽{re.escape(ws)}厘米", r["synthesized_intro"] or ""):
            if not re.search(rf"高\s*{re.escape(hs)}", sr_text_by_mon.get(r["monument_id"], "")):
                d6_horiz_high.append({"entry_id": r["original_entry_id"], "h": hs, "w": ws})
    add_check("D6.17", "D6_TextMeta", "P2", "[R5回归] 横式“长×宽”石刻在简介中被误写为“高×宽”", len(d6_horiz_high), d6_horiz_high)

    modern_only_books = {"三晋石刻大全", "泽州碑刻大全", "晋城文物通览", "高平金石志", "阳城汤庙碑拓文选", "陵川历代碑文选", "沁水碑刻搜编", "晋城佛教金石录", "中国文物地图集·山西分册（中册）"}
    modern_book_title_re = re.compile(r"(?:高平金石志|晋城金石志|三晋石刻大全|泽州碑刻大全|晋城文物通览|阳城汤庙碑拓文选|陵川历代碑文选|沁水碑刻搜编|晋城佛教金石录|中国文物地图集)")
    d6_old_gaz = []
    for r in cur.execute("SELECT inscription_id, monument_id, original_entry_id, synthesized_intro FROM inscriptions WHERE synthesized_intro LIKE '%旧志%' OR synthesized_intro LIKE '%旧又载%'").fetchall():
        intro_txt = r["synthesized_intro"] or ""
        if "旧又载" in intro_txt:
            d6_old_gaz.append({"entry_id": r["original_entry_id"], "kw": "旧又载"})
            continue
        books = sr_books.get(r["inscription_id"], set())
        if books and books.issubset(modern_only_books):
            ev_clean = modern_book_title_re.sub("", sr_text_by_mon.get(r["monument_id"], ""))
            if not re.search(r"(?:旧志|县志|府志|通志|金石记|碑目|金石志|续志|旧载|旧称|光绪|乾隆|雍正|道光|咸丰|同治|民国.*?志|丛编)", ev_clean):
                d6_old_gaz.append({"entry_id": r["original_entry_id"], "kw": "旧志"})
    add_check("D6.18", "D6_TextMeta", "P2", "[R5/R8回归] 仅当代辑录来源却在简介误称“旧志/旧又载”", len(d6_old_gaz), d6_old_gaz)

    # Round 6 新增生僻字编码洁净度与截断庙名回归规则 D6.19 / D6.20
    pua_kangxi_re = re.compile(r"[\u2e80-\u2fdf\ue000-\uf8ff\ufffd]|&(?:amp|lt|gt|quot|nbsp|#\d+);|</?[a-zA-Z][a-zA-Z0-9]*\b[^>]*>")
    d6_unicode_hygiene = []
    for r in cur.execute(
        "SELECT original_entry_id, title, synthesized_intro, primary_transcript FROM inscriptions"
    ).fetchall():
        for col in ("title", "synthesized_intro", "primary_transcript"):
            val = r[col] or ""
            m = pua_kangxi_re.search(val)
            if m:
                d6_unicode_hygiene.append({"entry_id": r["original_entry_id"], "col": col, "match": m.group(0)})
    add_check("D6.19", "D6_TextMeta", "P1", "[R6回归] 公开文本含私用区PUA/康熙部首/HTML实体或标签泄露", len(d6_unicode_hygiene), d6_unicode_hygiene)

    d6_trunc_temple = [
        dict(r) for r in cur.execute(
            """SELECT p.place_id, p.temple_name, m.book_location_raw, i.original_entry_id
               FROM places p JOIN monuments m ON m.current_place_id=p.place_id JOIN inscriptions i ON i.monument_id=m.monument_id
               WHERE p.temple_name IN ('帝庙','王庙','音庙','皇庙','官庙','岳庙','城文庙')"""
        ).fetchall()
    ]
    add_check("D6.20", "D6_TextMeta", "P1", "[R6回归] temple_name 存在切词截断残名（如帝庙/城文庙）", len(d6_trunc_temple), d6_trunc_temple)

    d6_col_ocr = [
        {"entry_id": r["entry_id"], "hit": ocr_guard_re.search(r["collated_text"]).group(0)}
        for r in cur.execute("SELECT entry_id, collated_text FROM inscription_collations WHERE COALESCE(collated_text,'') != ''").fetchall()
        if ocr_guard_re.search(r["collated_text"])
    ]
    add_check("D6.21", "D6_TextMeta", "P1", "[R7/R8回归] 校勘定本 collated_text 残留确定性高频 OCR 混淆词", len(d6_col_ocr), d6_col_ocr)

    # Round 8 新增简介系统话术与无源风化枚举回归规则 D6.22 / D6.23
    d6_meta_leak = [
        {"entry_id": r["original_entry_id"]}
        for r in cur.execute("SELECT original_entry_id FROM inscriptions WHERE synthesized_intro LIKE '%元数据%'").fetchall()
    ]
    add_check("D6.22", "D6_TextMeta", "P1", "[R8回归] 简介残留内部“元数据”系统话术泄露", len(d6_meta_leak), d6_meta_leak)

    d6_enum_weather = []
    for r in cur.execute(
        """SELECT i.original_entry_id, i.monument_id, m.condition_raw
           FROM inscriptions i JOIN monuments m ON m.monument_id=i.monument_id
           WHERE i.synthesized_intro LIKE '%轻中度残损、风化%'"""
    ).fetchall():
        ev = (r["condition_raw"] or "") + " " + sr_text_by_mon.get(r["monument_id"], "")
        if "风化" not in ev:
            d6_enum_weather.append({"entry_id": r["original_entry_id"], "condition_raw": r["condition_raw"]})
    add_check("D6.23", "D6_TextMeta", "P2", "[R8回归] 简介残留无源“轻中度残损、风化”枚举泄露", len(d6_enum_weather), d6_enum_weather)

    # Round 10 新增碑刻关系图谱拓扑与传递闭合回归规则 D6.24
    valid_eids = {r[0] for r in cur.execute("SELECT original_entry_id FROM inscriptions").fetchall()}
    rel_rows = cur.execute("SELECT relation_id, source_entry_id, target_entry_id, relation_type FROM inscription_relations").fetchall()
    d6_rel_topo = []
    tongwen_adj = {}
    for r in rel_rows:
        s, t, rt = r["source_entry_id"], r["target_entry_id"], r["relation_type"] or ""
        if s == t or s not in valid_eids or t not in valid_eids:
            d6_rel_topo.append({"relation_id": r["relation_id"], "issue": "self_or_dangling", "s": s, "t": t})
        elif "同文" in rt:
            tongwen_adj.setdefault(s, set()).add(t)
            tongwen_adj.setdefault(t, set()).add(s)
    seen_tw = set()
    for node in list(tongwen_adj.keys()):
        if node in seen_tw:
            continue
        comp, stk = [], [node]
        seen_tw.add(node)
        while stk:
            u = stk.pop()
            comp.append(u)
            for v in tongwen_adj[u]:
                if v not in seen_tw:
                    seen_tw.add(v)
                    stk.append(v)
        if len(comp) >= 3:
            for i in range(len(comp)):
                for j in range(i + 1, len(comp)):
                    if comp[j] not in tongwen_adj[comp[i]]:
                        d6_rel_topo.append({"issue": "transitive_closure_gap", "pair": sorted([comp[i], comp[j]])})
    add_check("D6.24", "D6_TextMeta", "P1", "[R10回归] 碑刻关系图谱自环/悬空或同文异碑传递闭合缺失", len(d6_rel_topo), d6_rel_topo)

    # Round 12 新增墓志题名/丧葬字段/精细纪年一致性回归检查 D6.25
    d6_epitaph_issues = []
    for r in cur.execute(
        """SELECT i.original_entry_id, i.title, i.dating_precision, i.event_dates_json, i.synthesized_intro
           FROM inscriptions i JOIN monuments m ON m.monument_id = i.monument_id
           WHERE m.object_type = '墓志葬具' OR i.title LIKE '%墓志%' OR i.title LIKE '%幕志%' OR i.title LIKE '%墓铭%'"""
    ).fetchall():
        t = r["title"] or ""
        ev = r["event_dates_json"] or ""
        intro = r["synthesized_intro"] or ""
        if "幕志" in t:
            d6_epitaph_issues.append({"id": r["original_entry_id"], "issue": "title_幕志", "title": t})
        if "新莹" in ev:
            d6_epitaph_issues.append({"id": r["original_entry_id"], "issue": "event_dates_新莹", "title": t})
        if r["dating_precision"] == "朝代区间" and re.search(r"(?:^|。)(?:[唐宋金元明清]|蒙古)[^。]{1,12}（\d{3,4}）[^。]{0,8}(?:勒石|立|葬|合葬)", intro[:80]):
            d6_epitaph_issues.append({"id": r["original_entry_id"], "issue": "coarse_dating_vs_exact_intro", "title": t})
    add_check("D6.25", "D6_TextMeta", "P1", "[R12回归] 墓志题名错字(幕志)/丧葬字段错字(新莹)/纪年粗标与简介精确年不一致", len(d6_epitaph_issues), d6_epitaph_issues)

    # =========================================================================
    # D7: 影像资产与媒体路径完整性
    # =========================================================================
    d7_empty_path = [
        dict(r) for r in cur.execute("SELECT media_id, monument_id, media_type, file_path FROM media WHERE COALESCE(TRIM(file_path),'') = ''").fetchall()
    ]
    add_check("D7.01", "D7_Media", "P0", "media.file_path 为空", len(d7_empty_path), d7_empty_path)

    mtype_dist = [dict(r) for r in cur.execute("SELECT media_type, COUNT(*) AS cnt FROM media GROUP BY media_type ORDER BY cnt DESC").fetchall()]
    add_check("D7.02", "D7_Media", "INFO", "media_type 分布统计", 0, mtype_dist)

    d7_shared_media = [
        dict(r)
        for r in cur.execute(
            """SELECT file_path, media_type, COUNT(DISTINCT monument_id) AS n_mon, GROUP_CONCAT(monument_id) AS mon_ids
               FROM media GROUP BY file_path HAVING n_mon > 1 ORDER BY n_mon DESC"""
        ).fetchall()
    ]
    add_check("D7.03", "D7_Media", "INFO", "多载体共用同一媒体路径统计", len(d7_shared_media), d7_shared_media)

    d7_junk_crops = []
    for r in cur.execute("SELECT media_id, monument_id, file_path FROM media WHERE file_path LIKE 'images/%.webp'").fetchall():
        fp = PUBLIC_DIST / r["file_path"]
        if fp.is_file() and fp.stat().st_size < 1024:
            raw = fp.read_bytes()
            if len(raw) >= 30 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
                ch = raw[12:16]
                w = h = 0
                if ch == b"VP8X":
                    w = 1 + int.from_bytes(raw[24:27], "little")
                    h = 1 + int.from_bytes(raw[27:30], "little")
                elif ch == b"VP8 ":
                    w = int.from_bytes(raw[26:28], "little") & 0x3FFF
                    h = int.from_bytes(raw[28:30], "little") & 0x3FFF
                elif ch == b"VP8L":
                    bits = int.from_bytes(raw[21:25], "little")
                    w = (bits & 0x3FFF) + 1
                    h = ((bits >> 14) & 0x3FFF) + 1
                if w <= 130 and h <= 260:
                    d7_junk_crops.append({"media_id": r["media_id"], "monument_id": r["monument_id"], "file_path": r["file_path"], "bytes": len(raw), "w": w, "h": h})
    add_check("D7.04", "D7_Media", "P1", "[R7回归] 媒体表残留疑似书页页码废图裁切 (<1KB且<=130×260)", len(d7_junk_crops), d7_junk_crops)

    # Round 12 新增田野实景照跨载体撞图(MD5完全一致)回归检查 D7.05
    allowed_shared_field_pairs = {frozenset({"JC-00022", "JC-02787"})}  # 西街玉皇庙同石柱双铭合法共享走廊实景照
    field_md5_map: dict[str, list[dict[str, Any]]] = collections.defaultdict(list)
    for r in cur.execute("SELECT media_id, monument_id, file_path FROM media WHERE media_type='田野实景照'").fetchall():
        fp = REVIEW_DIST / r["file_path"]
        if fp.is_file():
            md5 = hashlib.md5(fp.read_bytes()).hexdigest()
            field_md5_map[md5].append({"media_id": r["media_id"], "monument_id": r["monument_id"], "file_path": r["file_path"]})
    d7_field_md5_dup = []
    for md5, grp in field_md5_map.items():
        mids = frozenset(x["monument_id"] for x in grp)
        if len(mids) > 1 and mids not in allowed_shared_field_pairs:
            d7_field_md5_dup.append({"md5": md5[:12], "monuments": sorted(mids), "files": [x["file_path"] for x in grp]})
    add_check("D7.05", "D7_Media", "P1", "[R12回归] 田野实景照跨载体MD5撞图（排除同石柱合法共享）", len(d7_field_md5_dup), d7_field_md5_dup)

    # =========================================================================
    # D8: 双版本静态站发布一致性与数据边界校验
    # =========================================================================
    rev_meta, rev_items = load_dist_items(REVIEW_DIST)
    pub_meta, pub_items = load_dist_items(PUBLIC_DIST)

    rev_ids = {x["id"] for x in rev_items}
    pub_ids = {x["id"] for x in pub_items}
    db_ids = {r[0] for r in cur.execute("SELECT original_entry_id FROM inscriptions").fetchall()}

    # 核实核心库与静态站点的差异条目详情（如晋城境外馆藏过滤）
    db_only_rev = sorted(db_ids - rev_ids)
    rev_only_db = sorted(rev_ids - db_ids)
    db_only_pub = sorted(db_ids - pub_ids)
    pub_only_db = sorted(pub_ids - db_ids)

    add_check(
        "D8.01", "D8_Publishing", "INFO", "核心库与审核版站点 ID 差异（含域外/过滤策略核验）",
        len(db_only_rev) + len(rev_only_db),
        [{"db_only": db_only_rev, "review_only": rev_only_db}],
        note=f"DB={len(db_ids)}, Review={len(rev_ids)}",
    )
    add_check(
        "D8.02", "D8_Publishing", "INFO", "核心库与公开版站点 ID 差异（含域外/未定过滤核验）",
        len(db_only_pub) + len(pub_only_db),
        [{"db_only": db_only_pub, "public_only": pub_only_db}],
        note=f"DB={len(db_ids)}, Public={len(pub_ids)}",
    )

    forbidden_public_keys = {
        "reviewNote", "reviewStatus", "auditEvents", "coordNote", "mapUrl",
        "internalReview", "jointReview", "atlasReview", "templeReview",
    }
    leaked_keys = [
        {"id": x["id"], "leaked": sorted(forbidden_public_keys.intersection(x.keys()))}
        for x in pub_items if forbidden_public_keys.intersection(x.keys())
    ]
    add_check("D8.03", "D8_Publishing", "P0", "公开版站点数据边界泄露检查（禁止审核专有字段）", len(leaked_keys), leaked_keys)

    missing_pub_imgs = []
    pub_img_total = 0
    for x in pub_items:
        for img_field in ("images", "rubbings", "fieldPhotos", "tonglanPhotos"):
            arr = x.get(img_field)
            if not isinstance(arr, list):
                continue
            for img in arr:
                path_str = img if isinstance(img, str) else (img.get("path") or img.get("src") or img.get("url") or "")
                if not path_str or path_str.startswith(("http://", "https://")):
                    continue
                pub_img_total += 1
                if not (PUBLIC_DIST / path_str.lstrip("/")).exists():
                    missing_pub_imgs.append({"id": x["id"], "field": img_field, "path": path_str})
    add_check("D8.04", "D8_Publishing", "P0", "公开版站点引用图片文件缺失（断链检查）", len(missing_pub_imgs), missing_pub_imgs, note=f"检查 {pub_img_total} 项")

    rev_map = {x["id"]: x for x in rev_items}
    pub_map = {x["id"]: x for x in pub_items}
    common_ids = sorted(rev_ids & pub_ids)
    cross_site_diffs = []
    for eid in common_ids:
        r_it, p_it = rev_map[eid], pub_map[eid]
        diffs = {
            k: [r_it.get(k), p_it.get(k)]
            for k in ("title", "county", "town", "village", "lon", "lat", "yearExact", "objectType", "inscriptionType")
            if r_it.get(k) != p_it.get(k)
        }
        if diffs:
            cross_site_diffs.append({"id": eid, "diffs": diffs})
    add_check("D8.05", "D8_Publishing", "P1", "审核版与公开版核心字段不一致", len(cross_site_diffs), cross_site_diffs, note=f"比对 {len(common_ids)} 条")

    # Round 11 新增公开版与国际标准样例零本机路径/密钥泄密检查 D8.06
    leak_rx = re.compile(r"/Users/[^\s\"'<>]+|/Volumes/[^\s\"'<>]+|MaThesis|AIza[0-9A-Za-z_-]{20,}|sk-[0-9A-Za-z]{20,}")
    d8_leaks = []
    for scan_root in (PUBLIC_DIST, ROOT / "outputs/晋城石刻核心库_SQLite与国际标准样例_20261211/epidoc_xml", ROOT / "outputs/晋城石刻核心库_SQLite与国际标准样例_20261211/cidoc_crm_jsonld"):
        if not scan_root.exists():
            continue
        for fp in sorted(scan_root.rglob("*")):
            if not fp.is_file() or fp.name.startswith("."):
                continue
            suf = fp.suffix.lower()
            if suf not in {".html", ".js", ".css", ".json", ".xml", ".jsonld", ".gz"}:
                continue
            if suf == ".gz" and not fp.name.endswith(".json.gz"):
                continue
            txt = gzip.decompress(fp.read_bytes()).decode("utf-8", errors="replace") if suf == ".gz" else fp.read_text(encoding="utf-8", errors="replace")
            m = leak_rx.search(txt)
            if m:
                d8_leaks.append({"file": str(fp.relative_to(ROOT)), "match": m.group(0)})
    add_check("D8.06", "D8_Publishing", "P0", "[R11回归] 公开版及国际标准样例本机路径/密钥泄密扫描", len(d8_leaks), d8_leaks)

    # 汇总
    summary = collections.Counter()
    for c in report["checks"]:
        if c["status"] == "FAIL":
            summary[f"FAIL_{c['severity']}"] += 1
            summary["FAIL_TOTAL_ITEMS"] += c["count"]
        elif c["status"] == "PASS":
            summary["PASS_CHECKS"] += 1
        else:
            summary["INFO_CHECKS"] += 1
    report["summary"] = dict(summary)

    (output_dir / f"{label}_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

    md_lines = [
        f"# 晋城石刻数据库自动化质控报告（{label}）",
        "",
        f"- **执行时间**：{report['timestamp']}",
        f"- **核心库 SHA-256**：`{report['db_sha256']}`",
        f"- **核心库大小**：{report['db_size_bytes']:,} bytes",
        f"- **核心表规模**：inscriptions={report['counts'].get('inscriptions', 0):,}，monuments={report['counts'].get('monuments', 0):,}，places={report['counts'].get('places', 0):,}，source_records={report['counts'].get('source_records', 0):,}，media={report['counts'].get('media', 0):,}，audit_events={report['counts'].get('audit_events', 0):,}",
        f"- **检查总览**：PASS={summary.get('PASS_CHECKS', 0)}，FAIL(P0)={summary.get('FAIL_P0', 0)}，FAIL(P1)={summary.get('FAIL_P1', 0)}，FAIL(P2)={summary.get('FAIL_P2', 0)}，INFO={summary.get('INFO_CHECKS', 0)}",
        "",
        "## 检查明细表",
        "",
        "| 编号 | 维度 | 级别 | 状态 | 问题数 | 检查项 | 备注 |",
        "| :--- | :--- | :---: | :---: | ---: | :--- | :--- |",
    ]
    for c in report["checks"]:
        note = (c["note"] or "").replace("\n", " ")[:80]
        md_lines.append(f"| {c['id']} | {c['dimension']} | {c['severity']} | {c['status']} | {c['count']} | {c['title']} | {note} |")

    md_lines.append("")
    md_lines.append("## 异常样本详情")
    for c in report["checks"]:
        if c["status"] == "FAIL":
            md_lines.append(f"\n### {c['id']} [{c['severity']}] {c['title']}（共 {c['count']} 项）")
            if c["note"]:
                md_lines.append(f"> {c['note']}")
            md_lines.append("```json")
            md_lines.append(json.dumps(c["samples"][:20], ensure_ascii=False, indent=2))
            md_lines.append("```")

    (output_dir / f"{label}_report.md").write_text("\n".join(md_lines), encoding="utf-8")
    conn.close()
    return report


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--db", type=Path, default=DB_PATH)
    parser.add_argument("--out", type=Path, default=ROOT / "outputs" / "质量控制四轮测试_20261229")
    parser.add_argument("--label", default="round1_baseline")
    args = parser.parse_args()
    rep = run_audit(args.db, args.out, args.label)
    print(json.dumps(rep["summary"], ensure_ascii=False, indent=2))
    for c in rep["checks"]:
        if c["status"] == "FAIL":
            print(f"[{c['severity']}] {c['id']} {c['title']}: {c['count']}")


if __name__ == "__main__":
    main()

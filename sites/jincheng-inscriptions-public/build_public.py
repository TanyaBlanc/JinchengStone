"""直接从晋城石刻 SQLite 核心库（jincheng_epigraphy.db）生成可公开发布的静态网站数据包。"""

from __future__ import annotations

import datetime
import gzip
import json
import math
import re
import shutil
import sqlite3
import sys
from collections import Counter, defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from transcript_proof import annotate as annotate_proof

ROOT = Path(__file__).resolve().parent
PROJECT_ROOT = ROOT.parent.parent
REVIEW_DIST = ROOT.parent / "jincheng-inscriptions" / "dist"
PUBLIC_DIST = ROOT / "dist"

DEFAULT_DB_PATH = (
    PROJECT_ROOT
    / "outputs"
    / "晋城石刻核心库_SQLite与国际标准样例_20261211"
    / "jincheng_epigraphy.db"
)

JINCHENG_CITY = "晋城市"
JINCHENG_COUNTIES = ("城区", "泽州县", "高平市", "阳城县", "陵川县", "沁水县")

# 确保缺字符号 □ (U+25A1) 与 CJK 扩展 B/C/E 生僻字跨平台稳定渲染的字体回退规则（保持思源宋体优先）
LACUNA_FONT_CSS = (
    '\n/* 确保缺字符号 □ (U+25A1) 与 CJK 扩展生僻字跨平台正常显示 */\n'
    'body,.transcript-body{font-family:var(--page-font)}\n'
)


def classify_period(year_exact: int | None, not_before: int | None, dating_raw: str) -> str:
    d = (dating_raw or "").strip()
    if year_exact is not None:
        y = year_exact
        if y < 618:
            return "隋及以前"
        if y < 907:
            return "唐"
        if y < 960:
            return "五代"
        if y < 1127:
            return "北宋"
        if y < 1234:
            return "金"
        if y < 1368:
            return "蒙元"
        if y < 1644:
            return "明"
        if y < 1912:
            return "清"
        if y < 1949:
            return "民国"
        return "当代"
    if any(k in d for k in ("宋金", "宋元", "金元")):
        return "未详"
    if "蒙古" in d:
        return "蒙元"
    if d in ("金", "金代") or d.startswith("金"):
        return "金"
    if any(k in d for k in ("五代", "后梁", "后唐", "后晋", "后汉", "后周")):
        return "五代"
    if not_before is not None:
        y = not_before
        if y < 618:
            return "隋及以前"
        if y < 907:
            return "唐"
        if y < 960:
            return "五代"
        if y < 1127:
            return "北宋"
        if y < 1234:
            return "金"
        if y < 1368:
            return "蒙元"
        if y < 1644:
            return "明"
        if y < 1912:
            return "清"
        if y < 1949:
            return "民国"
        return "当代"
    if any(k in d for k in ("北齐", "北魏", "东魏", "西魏", "北周", "北朝", "南北朝", "隋", "汉")):
        return "隋及以前"
    if "唐" in d:
        return "唐"
    if "宋" in d:
        return "北宋"
    if "金" in d:
        return "金"
    if "元" in d:
        return "蒙元"
    if "明" in d:
        return "明"
    if "清" in d:
        return "清"
    if "民国" in d:
        return "民国"
    if "当代" in d or "20世纪" in d:
        return "当代"
    return "未详"


def classify_precision_level(
    lon: float | None, lat: float | None, prec_desc: str, village: str = ""
) -> str:
    """将来源表的细分精度按实际情况归入四级：景区、山体、自然地名等视同村级参考，县域兜底归入未定位。"""
    if lon is None or lat is None:
        return "未定位"
    p = (prec_desc or "").strip()
    if not p or "待定位" in p or "县域" in p:
        return "未定位"
    if p == "村内已知建筑参考":
        return "具体地点"
    if re.search(
        r"村级|自然村|社区|小区|旧村名|并入村|历史村|历史聚落|村落|景区|山体|山岭|山麓|自然地名|邻近地标",
        p,
    ):
        return "村级参考"
    if re.search(r"乡镇|镇区|历史城区|历史街区|古镇|行政", p):
        return "乡镇参考"
    if re.search(r"街区|街巷", p):
        return "村级参考"
    if re.search(
        r"建筑|馆址|校址|文物点|石窟|寺址|庙址|门牌|场所|桥址|历史地标|同地参考|同址|同组|陵园",
        p,
    ):
        return "具体地点"
    return "村级参考" if (village or "").strip() else "乡镇参考"


# 针对已核实搬迁／移藏条目补全原址参考坐标及跨区县原址归属（允许乡镇／区县级参考）
ORIG_PLACE_OVERRIDES: dict[str, dict[str, object]] = {
    "JC-01193": {
        "origCounty": "泽州县",
        "origTown": "金村镇",
        "origVillage": "寺南庄村",
        "origPrecision": "原址建筑参考",
    },
    "JC-03990": {
        "origCounty": "高平市",
        "origTown": "南城街道",
        "origVillage": "",
        "origPrecision": "原址建筑参考",
    },
    "JC-01785": {
        "origCounty": "泽州县",
        "origTown": "金村镇",
        "origVillage": "",
        "origLon": 112.918907,
        "origLat": 35.504779,
        "origPrecision": "乡镇范围参考",
    },
    "JC-04348": {
        "origCounty": "高平市",
        "origTown": "南城街道",
        "origVillage": "崔庄村",
        "origLon": 112.920065,
        "origLat": 35.785501,
        "origPrecision": "乡镇范围参考",
    },
}


def classify_orig_precision_level(
    orig_lon: float | None, orig_lat: float | None, orig_prec: str, orig_site: str
) -> str:
    if orig_lon is None or orig_lat is None:
        return "未定位"
    p = (orig_prec or "").strip()
    if p and p not in ("原址双坐标", "文献原址"):
        return classify_precision_level(orig_lon, orig_lat, p, "")
    s = (orig_site or "").strip()
    if any(k in s for k in ("庙", "寺", "宫", "观", "祠", "堂", "鼓楼", "文庙", "县衙", "石油公司", "碗子城", "洞")):
        return "具体地点"
    if s in ("沁水县城", "高平县城"):
        return "乡镇参考"
    return "村级参考"


def village_identity(value: str) -> str:
    name = (value or "").strip()
    while len(name) > 2 and name.endswith("村村"):
        name = name[:-1]
    return name


def distance_km(first: tuple[float, float], second: tuple[float, float]) -> float:
    mean_lat = math.radians((first[1] + second[1]) / 2)
    return math.hypot(
        (first[0] - second[0]) * 111.32 * math.cos(mean_lat),
        (first[1] - second[1]) * 111.32,
    )


def clean_public_dating_precision(value: str) -> str:
    s = (value or "").strip()
    if s == "精确年（本轮补算）":
        return "精确年"
    return s


def fmt_coord(value: float | None) -> str:
    if value is None:
        return ""
    return f"{value:.7f}".rstrip("0").rstrip(".")


def clean_num(value: float | None) -> int | float | None:
    if value is None:
        return None
    if float(value).is_integer():
        return int(value)
    return round(float(value), 2)


def ensure_lacuna_css(css_path: Path) -> None:
    if not css_path.exists():
        return
    css = css_path.read_text(encoding="utf-8")
    if "U+25A1" not in css:
        css_path.write_text(css + LACUNA_FONT_CSS, encoding="utf-8")


def unify_shared_map_points(items: list[dict]) -> None:
    """为同村近邻点（<=1 km）与同建筑近邻点（<=250 m）设置共享地图展示坐标，保留原坐标。"""
    village_groups: dict[tuple[str, str, str], list[dict]] = defaultdict(list)
    for item in items:
        if (
            item["precisionLevel"] == "村级参考"
            and item["village"]
            and item["lon"] is not None
            and item["lat"] is not None
        ):
            village_groups[(item["county"], item["town"], village_identity(item["village"]))].append(
                item
            )

    for group in village_groups.values():
        coordinates = Counter((item["lon"], item["lat"]) for item in group)
        if len(coordinates) < 2:
            continue
        lons = sorted(item["lon"] for item in group)
        lats = sorted(item["lat"] for item in group)
        mid_lon, mid_lat = lons[len(lons) // 2], lats[len(lats) // 2]
        lon, lat = min(
            coordinates,
            key=lambda pt: (
                -coordinates[pt],
                (pt[0] - mid_lon) ** 2 + (pt[1] - mid_lat) ** 2,
                pt,
            ),
        )
        for item in group:
            if distance_km((item["lon"], item["lat"]), (lon, lat)) <= 1.0:
                item["mapLon"], item["mapLat"] = lon, lat

    exact_groups: dict[tuple[str, str, str, str], list[dict]] = defaultdict(list)
    for item in items:
        name = (item["temple"] or item["site"]).strip()
        if (
            item["precisionLevel"] == "具体地点"
            and item["village"]
            and len(name) >= 3
            and not name.endswith(("村", "镇"))
            and item["lon"] is not None
            and item["lat"] is not None
        ):
            exact_groups[
                (item["county"], item["town"], village_identity(item["village"]), name)
            ].append(item)

    for group in exact_groups.values():
        coordinates = Counter((item["lon"], item["lat"]) for item in group)
        if len(group) < 2 or len(coordinates) < 2:
            continue
        points = list(coordinates)
        if any(distance_km(a, b) > 0.25 for a in points for b in points):
            continue
        anchor = sorted(coordinates, key=lambda pt: (-coordinates[pt], pt))[0]
        for item in group:
            item["mapLon"], item["mapLat"] = anchor


ZEZHOU_PDF_OFFSETS = {"第1册": 66, "第2册": 39, "第3册": 40, "第4册": 43}


def load_public_image_meta() -> dict[str, dict[str, object]]:
    """仅读取图像公开元数据（书名、卷册、页码），不复制任何审核辅助字段。"""
    review_site = ROOT.parent / "jincheng-inscriptions"
    meta_by_path: dict[str, dict[str, object]] = {}
    for name in ("image_manifest.json", "reviewed_image_manifest.json", "buddhist_image_manifest.json"):
        p = review_site / name
        if not p.exists():
            continue
        manifest = json.loads(p.read_text(encoding="utf-8"))
        for imgs in manifest.values():
            for im in imgs:
                path = (im.get("path") or "").strip()
                if not path or path in meta_by_path:
                    continue
                obj: dict[str, object] = {}
                if im.get("book"):
                    obj["book"] = im["book"]
                if im.get("volume"):
                    obj["volume"] = im["volume"]
                printed = im.get("printedPage")
                pdf_page = im.get("pdfPage")
                if (
                    not printed
                    and im.get("book") == "泽州碑刻大全"
                    and isinstance(pdf_page, int)
                    and im.get("volume") in ZEZHOU_PDF_OFFSETS
                ):
                    pp = pdf_page - ZEZHOU_PDF_OFFSETS[im["volume"]]
                    if pp >= 1:
                        printed = pp
                if printed:
                    obj["printedPage"] = printed
                if pdf_page:
                    obj["pdfPage"] = pdf_page
                meta_by_path[path] = obj
    return meta_by_path


def load_items_from_sqlite(
    db_path: Path, public_images_dir: Path
) -> tuple[list[dict], dict[str, int]]:
    if not db_path.exists():
        raise FileNotFoundError(f"未找到 SQLite 核心库：{db_path}")

    image_meta_by_path = load_public_image_meta()

    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    # 预加载所有公开站可访问的图像（仅保留已存在于 dist/images 的相对路径，避免泄露本地磁盘路径）
    media_by_monument: dict[str, list[dict]] = {}
    for m in cur.execute(
        "SELECT monument_id, media_type, file_path, source_book, pdf_page, caption FROM media ORDER BY media_id"
    ).fetchall():
        rel_path = (m["file_path"] or "").strip()
        if not rel_path.startswith("images/"):
            continue
        if not (public_images_dir / rel_path.removeprefix("images/")).exists():
            continue
        img_obj: dict[str, object] = {"path": rel_path}
        meta = image_meta_by_path.get(rel_path)
        if meta:
            img_obj.update(meta)
        else:
            if m["media_type"]:
                img_obj["mediaType"] = m["media_type"]
            if m["source_book"]:
                img_obj["book"] = m["source_book"]
            if m["caption"]:
                img_obj["caption"] = m["caption"]
            if m["pdf_page"]:
                try:
                    img_obj["pdfPage"] = int(m["pdf_page"])
                except ValueError:
                    img_obj["pdfPage"] = m["pdf_page"]
        media_by_monument.setdefault(m["monument_id"], []).append(img_obj)

    # 预加载所有多书著录与录文（按 inscription_id 归组，完整保留缺字符号 □）
    # Keep the source order stable except where a reviewer chose a primary text.
    reviewed_ids = {row[0] for row in cur.execute(
        "SELECT DISTINCT monument_id FROM audit_events WHERE event_type='review_primary'"
    )}
    sources_by_ins: dict[str, list[dict]] = {}
    for s in cur.execute(
        """SELECT inscription_id, source_book, source_title, intro_text, transcript_text
           FROM source_records ORDER BY record_id"""
    ).fetchall():
        iid = s["inscription_id"]
        if not iid:
            continue
        body = (s["transcript_text"] or "").strip()
        intro = (s["intro_text"] or "").strip()
        if not body and not intro:
            continue
        tr_obj = {
            "title": (s["source_title"] or "").strip(),
            "body": body,
            "intro": intro,
        }
        sources_by_ins.setdefault(iid, []).append(tr_obj)

    ins_cols = {row[1] for row in cur.execute("PRAGMA table_info(inscriptions)").fetchall()}

    epitaph_rel_roles = {
        "合葬续志",
        "所据前志",
        "迁葬续志",
        "原合葬志",
        "配套墓表/神道碑",
        "对应墓志",
        "子辈墓刻",
        "父辈墓刻",
    }
    relations_by_entry: dict[str, list[dict]] = {}
    has_rel_table = cur.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='inscription_relations'"
    ).fetchone()
    if has_rel_table:
        for rel in cur.execute(
            """SELECT source_entry_id, target_entry_id, relation_type, location_slot, reverse_type
               FROM inscription_relations ORDER BY sort_order, relation_id"""
        ).fetchall():
            src_id = (rel["source_entry_id"] or "").strip()
            tgt_id = (rel["target_entry_id"] or "").strip()
            slot = (rel["location_slot"] or "").strip()
            rtype = (rel["relation_type"] or "").strip()
            rev_type = (rel["reverse_type"] or "").strip()
            if src_id and tgt_id:
                relations_by_entry.setdefault(src_id, []).append(
                    {
                        "id": tgt_id,
                        "group": slot or rtype,
                        "role": rtype,
                    }
                )
                is_epitaph_pair = rtype in epitaph_rel_roles or rev_type in epitaph_rel_roles
                relations_by_entry.setdefault(tgt_id, []).append(
                    {
                        "id": src_id,
                        "group": (slot or rev_type or "关联条目") if is_epitaph_pair else (rev_type or "关联条目"),
                        "role": (rev_type or slot) if is_epitaph_pair else (slot or rev_type),
                    }
                )

    collation_text_by_ins: dict[str, str] = {}
    has_col_table = cur.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='inscription_collations'"
    ).fetchone()
    if has_col_table:
        for col in cur.execute(
            """SELECT inscription_id, collated_text
               FROM inscription_collations
               WHERE status = 'PASS_COLLATED'
                 AND trim(coalesce(collated_text, '')) != ''"""
        ).fetchall():
            collation_text_by_ins[col["inscription_id"]] = (col["collated_text"] or "").strip()
    syn_select = (
        "i.synthesized_intro, i.intro_mode,"
        if "synthesized_intro" in ins_cols and "intro_mode" in ins_cols
        else "NULL AS synthesized_intro, 'versioned' AS intro_mode,"
    )
    bib_select = (
        "i.bibliography_json,"
        if "bibliography_json" in ins_cols
        else "NULL AS bibliography_json,"
    )
    date_meta_select = (
        "i.date_basis, i.event_dates_json,"
        if "date_basis" in ins_cols and "event_dates_json" in ins_cols
        else "'' AS date_basis, '' AS event_dates_json,"
    )
    grotto_select = (
        "i.grotto_info_json,"
        if "grotto_info_json" in ins_cols
        else "'' AS grotto_info_json,"
    )

    # 仅查询位于今晋城市范围（六区县）以内的碑铭，剔除市外条目
    county_placeholders = ",".join("?" for _ in JINCHENG_COUNTIES)
    rows = cur.execute(
        f"""
        SELECT
            i.inscription_id, i.original_entry_id, i.monument_id, i.face_label,
            i.title, i.title_aliases_json, i.inscription_type, i.dating_raw,
            i.year_exact, i.not_before, i.not_after, i.dating_precision, {date_meta_select} {grotto_select}
            i.primary_transcript, {syn_select} {bib_select} i.catalog_status,
            m.object_type, m.material_raw, m.material_std, m.size_raw,
            m.height_cm, m.width_cm, m.depth_cm, m.height_type, m.subparts_size_note,
            m.condition_raw, m.condition_std, m.extant_status,
            m.specific_spot, m.original_county_raw, m.book_location_raw,
            p.city, p.county, p.town, p.village, p.site_name, p.temple_name,
            p.place_role, p.reference_place, p.lon_wgs84, p.lat_wgs84,
            p.precision_desc,
            op.county AS orig_county, op.town AS orig_town, op.village AS orig_village,
            op.site_name AS orig_site_name, op.reference_place AS orig_ref_place,
            op.lon_wgs84 AS orig_lon_wgs84, op.lat_wgs84 AS orig_lat_wgs84,
            op.precision_desc AS orig_precision_desc
        FROM inscriptions i
        JOIN monuments m ON i.monument_id = m.monument_id
        JOIN places p ON m.current_place_id = p.place_id
        LEFT JOIN places op ON m.original_place_id = op.place_id
        WHERE p.city = ? AND p.county IN ({county_placeholders})
          AND COALESCE(i.catalog_status, '') <> '分存待核'
        ORDER BY i.original_entry_id
        """,
        (JINCHENG_CITY, *JINCHENG_COUNTIES),
    ).fetchall()

    items: list[dict] = []
    county_counts: Counter[str] = Counter()

    for r in rows:
        entry_id = r["original_entry_id"]
        county = (r["county"] or "").strip()
        if county not in JINCHENG_COUNTIES:
            continue
        county_counts[county] += 1

        aliases = []
        if r["title_aliases_json"]:
            try:
                aliases = json.loads(r["title_aliases_json"])
            except Exception:
                aliases = []

        bibliography = []
        if r["bibliography_json"]:
            try:
                bibliography = json.loads(r["bibliography_json"])
            except Exception:
                bibliography = []

        lon = r["lon_wgs84"]
        lat = r["lat_wgs84"]
        prec_desc = (r["precision_desc"] or "").strip()
        village = (r["village"] or "").strip()
        prec_level = classify_precision_level(lon, lat, prec_desc, village)
        period = classify_period(r["year_exact"], r["not_before"], r["dating_raw"])

        is_unified_intro = (r["intro_mode"] or "versioned") == "unified"
        raw_sources = sources_by_ins.get(r["inscription_id"], [])
        if r["monument_id"] in reviewed_ids and r["primary_transcript"]:
            primary = r["primary_transcript"].strip()
            raw_sources = sorted(raw_sources, key=lambda rec: rec["body"] != primary)
        if is_unified_intro:
            transcripts = [
                {"title": s["title"], "body": s["body"]}
                for s in raw_sources
                if s["body"]
            ]
        else:
            transcripts = raw_sources
        if not transcripts and (r["primary_transcript"] or "").strip():
            tr_fallback: dict[str, str] = {
                "title": r["title"],
                "body": r["primary_transcript"].strip(),
            }
            if not is_unified_intro:
                tr_fallback["intro"] = ""
            transcripts = [tr_fallback]

        mat_std = (r["material_std"] or "").strip()
        mat_raw = (r["material_raw"] or "").strip()
        material = mat_std or mat_raw
        material_raw_extra = mat_raw if (mat_raw and mat_raw != material and mat_raw not in material) else ""

        cond_std = (r["condition_std"] or "").strip()
        cond_raw = (r["condition_raw"] or "").strip()
        condition = cond_std or cond_raw
        condition_raw_extra = cond_raw if (cond_raw and cond_raw != condition) else ""

        orig_place = (r["orig_site_name"] or r["orig_ref_place"] or "").strip()
        orig_county = (r["orig_county"] or "").strip()
        orig_town = (r["orig_town"] or "").strip()
        orig_village = (r["orig_village"] or "").strip()
        orig_lon = r["orig_lon_wgs84"]
        orig_lat = r["orig_lat_wgs84"]
        orig_prec = (r["orig_precision_desc"] or "").strip()
        ov = ORIG_PLACE_OVERRIDES.get(entry_id)
        if ov:
            orig_county = str(ov.get("origCounty", orig_county))
            orig_town = str(ov.get("origTown", orig_town))
            orig_village = str(ov.get("origVillage", orig_village))
            if "origLon" in ov:
                orig_lon = float(ov["origLon"])
            if "origLat" in ov:
                orig_lat = float(ov["origLat"])
            if "origPrecision" in ov:
                orig_prec = str(ov["origPrecision"])
        orig_prec_level = classify_orig_precision_level(orig_lon, orig_lat, orig_prec, orig_place)

        item: dict[str, object] = {
            "id": entry_id,
            "monumentId": r["monument_id"],
            "face": (r["face_label"] or "主体/未分面").strip(),
            "title": r["title"],
            "originalTitle": r["title"],
            "titleAliases": aliases,
            "county": county,
            "originalCounty": (r["original_county_raw"] or "").strip(),
            "dating": (r["dating_raw"] or "").strip(),
            "year": r["year_exact"] if r["year_exact"] is not None else "",
            "notBefore": r["not_before"] if r["not_before"] is not None else "",
            "notAfter": r["not_after"] if r["not_after"] is not None else "",
            "datingPrecision": clean_public_dating_precision(r["dating_precision"]),
            "period": period,
            "objectType": (r["object_type"] or "").strip(),
            "inscriptionType": (r["inscription_type"] or "").strip(),
            "place": (r["book_location_raw"] or "").strip(),
            "town": (r["town"] or "").strip(),
            "village": village,
            "site": (r["site_name"] or "").strip(),
            "temple": (r["temple_name"] or "").strip(),
            "specificSpot": (r["specific_spot"] or "").strip(),
            "originalPlace": orig_place,
            "status": (r["extant_status"] or "").strip(),
            "catalogStatus": (r["catalog_status"] or "").strip(),
            "bibliography": bibliography,
            "material": material,
            "materialRaw": material_raw_extra,
            "heightCm": clean_num(r["height_cm"]),
            "widthCm": clean_num(r["width_cm"]),
            "depthCm": clean_num(r["depth_cm"]),
            "heightType": (r["height_type"] or "").strip(),
            "subpartsSizeNote": (r["subparts_size_note"] or "").strip(),
            "size": (r["size_raw"] or "").strip(),
            "condition": condition,
            "conditionRaw": condition_raw_extra,
            "coordRole": (r["place_role"] or "").strip(),
            "referencePlace": (r["reference_place"] or "").strip(),
            "lon": lon,
            "lat": lat,
            "lonDisplay": fmt_coord(lon),
            "latDisplay": fmt_coord(lat),
            "origCounty": orig_county,
            "origTown": orig_town,
            "origVillage": orig_village,
            "origLon": orig_lon,
            "origLat": orig_lat,
            "origLonDisplay": fmt_coord(orig_lon),
            "origLatDisplay": fmt_coord(orig_lat),
            "origPrecision": orig_prec,
            "origPrecisionLevel": orig_prec_level,
            "precision": prec_desc,
            "precisionLevel": prec_level,
            "images": media_by_monument.get(r["monument_id"], []),
            "transcripts": transcripts,
        }
        if is_unified_intro:
            item["intro"] = (r["synthesized_intro"] or "").strip()
        if entry_id in relations_by_entry:
            item["relations"] = relations_by_entry[entry_id]
        if (r["inscription_type"] or "").strip() == "墓葬哀祭":
            dbasis = (r["date_basis"] or "").strip()
            if dbasis:
                item["dateBasis"] = dbasis
            ed_raw = (r["event_dates_json"] or "").strip()
            if ed_raw:
                try:
                    ed_list = [
                        {"label": str(e.get("label") or "").strip(), "value": str(e.get("value") or "").strip()}
                        for e in json.loads(ed_raw)
                        if isinstance(e, dict) and str(e.get("label") or "").strip() not in ("", "原书系年")
                    ]
                    if ed_list:
                        item["eventDates"] = ed_list
                except Exception:
                    pass
        if r["inscription_id"] in collation_text_by_ins and len([t for t in transcripts if (t.get("body") or "").strip()]) >= 2:
            item["collationText"] = collation_text_by_ins[r["inscription_id"]]
        gi_raw = (r["grotto_info_json"] or "").strip()
        if gi_raw:
            try:
                gi = json.loads(gi_raw)
                if isinstance(gi, dict) and any(str(v or "").strip() for v in gi.values()):
                    item["grottoInfo"] = gi
            except Exception:
                pass
        items.append(item)

    annotate_proof(items, conn, review=False)
    conn.close()
    unify_shared_map_points(items)
    ordered_counties = {c: county_counts.get(c, 0) for c in JINCHENG_COUNTIES}
    assert sum(ordered_counties.values()) == len(items), "县区统计合计必须等于总条目数"
    return items, ordered_counties


def build(data_only: bool = False, db_path: Path = DEFAULT_DB_PATH) -> None:
    if data_only:
        if not (PUBLIC_DIST / "images").is_dir() or not (PUBLIC_DIST / "vendor").is_dir():
            raise RuntimeError("增量构建需要已有公开版图像和依赖；请先运行完整构建。")
    else:
        if PUBLIC_DIST.exists():
            shutil.rmtree(PUBLIC_DIST)
        PUBLIC_DIST.mkdir()

        for name in ("favicon.svg", "style.css", "admin_seats.json"):
            shutil.copy2(REVIEW_DIST / name, PUBLIC_DIST / name)
        for name in ("vendor", "images"):
            shutil.copytree(REVIEW_DIST / name, PUBLIC_DIST / name)

    # 同步刷新前端样式、脚本与标题（若存在审核版目录）
    shutil.copy2(REVIEW_DIST / "osm.js", PUBLIC_DIST / "osm.js")
    if (REVIEW_DIST / "local-maps.js").exists():
        shutil.copy2(REVIEW_DIST / "local-maps.js", PUBLIC_DIST / "local-maps.js")
    shutil.copytree(REVIEW_DIST / "vendor/osm", PUBLIC_DIST / "vendor/osm", dirs_exist_ok=True)
    if (REVIEW_DIST / "style.css").exists():
        shutil.copy2(REVIEW_DIST / "style.css", PUBLIC_DIST / "style.css")
    shutil.copy2(REVIEW_DIST / "new-entry.js", PUBLIC_DIST / "new-entry.js")
    shutil.copy2(REVIEW_DIST / "corrections.js", PUBLIC_DIST / "corrections.js")
    if (REVIEW_DIST / "app.js").exists():
        app = (REVIEW_DIST / "app.js").read_text(encoding="utf-8")
        marker = "const SITE_VARIANT = 'review';"
        if app.count(marker) == 1:
            (PUBLIC_DIST / "app.js").write_text(
                app.replace(marker, "const SITE_VARIANT = 'public';"), encoding="utf-8"
            )
    if (REVIEW_DIST / "index.html").exists():
        index = (REVIEW_DIST / "index.html").read_text(encoding="utf-8")
        index = index.replace("晋城石刻数据库｜审核版", "晋城石刻数据库｜公开展示版")
        (PUBLIC_DIST / "index.html").write_text(index, encoding="utf-8")

    # 确保 CSS 中具备缺字符号 □ (U+25A1) 的可靠字体回退
    ensure_lacuna_css(PUBLIC_DIST / "style.css")

    items, counties = load_items_from_sqlite(db_path, PUBLIC_DIST / "images")

    data = {
        "updated": datetime.date.today().isoformat(),
        "total": len(items),
        "counties": counties,
        "items": [],
        "parts": ["data_part1.json.gz"],
    }
    (PUBLIC_DIST / "data.json").write_text(
        json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
    )
    raw_text = json.dumps(items, ensure_ascii=False, separators=(",", ":"))
    if "\ufffd" in raw_text:
        raise ValueError("检测到非法替换字符 U+FFFD，请检查编码！")
    lacuna_count = raw_text.count("□")

    raw = raw_text.encode("utf-8")
    (PUBLIC_DIST / data["parts"][0]).write_bytes(gzip.compress(raw, compresslevel=9, mtime=0))

    body_count = sum(sum(bool(t.get("body", "").strip()) for t in x["transcripts"]) for x in items)
    unified_intro_cnt = sum(bool((x.get("intro") or "").strip()) for x in items if "intro" in x)
    intro_only = sum(
        sum(not t.get("body", "").strip() and bool(t.get("intro", "").strip()) for t in x["transcripts"])
        for x in items
    )
    img_count = sum(len(x["images"]) for x in items)
    prec_counts = dict(Counter(x["precisionLevel"] for x in items))
    intro_stat = (
        f"{unified_intro_cnt} 条统一重组简介"
        if any("intro" in x for x in items)
        else f"{intro_only} 份仅有简介（分版本模式）"
    )
    print(
        f"公开版已从 SQLite 生成（仅含今晋城市范围）：{len(items)} 条，{img_count} 张图像，"
        f"{body_count} 份录文，{intro_stat}，完整保留缺字符号 □ 共 {lacuna_count:,} 个。"
        f" 定位级别：{prec_counts}"
    )


if __name__ == "__main__":
    args = sys.argv[1:]
    data_only_flag = "--data-only" in args
    custom_db = DEFAULT_DB_PATH
    if "--db" in args:
        idx = args.index("--db")
        if idx + 1 < len(args):
            custom_db = Path(args[idx + 1])
    build(data_only=data_only_flag, db_path=custom_db)

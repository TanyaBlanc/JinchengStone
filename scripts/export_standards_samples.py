#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
从 7 表 SQLite 核心库（jincheng_epigraphy.db）一键导出：
  1. TEI / EpiDoc XML 标准样例（epidoc_xml/*.xml）
  2. CIDOC-CRM (ISO 21127) + CRMtex JSON-LD 知识图谱样例（cidoc_crm_jsonld/*.jsonld 与合集 bundle）
支持任意指定全集ID列表，默认精选 10 通涵盖不同形制、多书录文、多部件尺寸、双坐标与目验溯源的代表性晋城石刻。
"""

import json
import re
import sqlite3
import xml.etree.ElementTree as ET
from pathlib import Path
from xml.dom import minidom

BASE_DIR = Path(__file__).resolve().parents[1]
OUT_DIR = BASE_DIR / "outputs/晋城石刻核心库_SQLite与国际标准样例_20261211"
DB_PATH = OUT_DIR / "jincheng_epigraphy.db"
EPIDOC_DIR = OUT_DIR / "epidoc_xml"
CRM_DIR = OUT_DIR / "cidoc_crm_jsonld"

TEI_NS = "http://www.tei-c.org/ns/1.0"
XML_NS = "http://www.w3.org/XML/1998/namespace"
ET.register_namespace("", TEI_NS)

# 精选 12 通代表性晋城石刻（含同石双面跨朝代碑 JC-01787/JC-01800 与多面刻石 JC-00192）
SAMPLE_IDS = [
    "JC-00001",  # 北齐造像石（造像及造像碑、早期精确年560、含录文+通览简介+配图）
    "JC-00002",  # 唐仪凤元年经幢（经幢石塔、双卷通览合并+配图）
    "JC-00003",  # 武周长安三年崔志墓志（墓志葬具、精确尺寸+录文）
    "JC-00020",  # 含碑座部件尺寸 + 多维测量
    "JC-00192",  # 太和寨鸣凤班修路碑记（单条目内含显式碑阳+碑阴双刻面标记）
    "JC-00403",  # 本轮 OCR 尺寸核正样例（地面立碑 + audit_events）
    "JC-01787",  # 青莲寺古德高僧记（唐833碑阳）+ 赐额福岩之院牒（北宋978碑阴，原JC-01800）同石双面！
    "JC-03626",  # 含碑首+碑身+碑座完整三部件尺寸 + OCR 核正
    "JC-03922",  # 安贞堡“翠拥金瓯”匾（匾额楹联 + OCR 核正）
    "JC-06946",  # 浮山摩崖（摩崖石刻 + 双卷通览）
    "JC-00495",  # 赵才墓志铭（唐高宗上元元年甲戌674，跨三书干支历法考订86年误差代表样例）
    "JC-07622",  # 大井头造像碑（隋代造像风格 + 后人伪刻“唐天历七年”题记，CRMtex 经典案例）
]

CRM_CONTEXT = {
    "crm": "http://www.cidoc-crm.org/cidoc-crm/",
    "crmtex": "http://www.cidoc-crm.org/extensions/crmtex/",
    "rdfs": "http://www.w3.org/2000/01/rdf-schema#",
    "skos": "http://www.w3.org/2004/02/skos/core#",
    "geo": "http://www.opengis.net/ont/geosparql#",
    "aat": "http://vocab.getty.edu/aat/",
    "eagle": "http://www.eagle-network.eu/voc/",
    "jc": "https://jincheng-epigraphy.org/",
}


def fetch_full_record(conn: sqlite3.Connection, mid: str) -> dict:
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    mon = cur.execute("SELECT * FROM monuments WHERE monument_id = ?", (mid,)).fetchone()
    if not mon:
        raise ValueError(f"Monument {mid} not found")
    mon = dict(mon)

    cur_place = None
    if mon["current_place_id"]:
        p = cur.execute("SELECT * FROM places WHERE place_id = ?", (mon["current_place_id"],)).fetchone()
        cur_place = dict(p) if p else None

    orig_place = None
    if mon["original_place_id"]:
        p = cur.execute("SELECT * FROM places WHERE place_id = ?", (mon["original_place_id"],)).fetchone()
        orig_place = dict(p) if p else None

    inscriptions = [
        dict(r) for r in cur.execute("SELECT * FROM inscriptions WHERE monument_id = ?", (mid,)).fetchall()
    ]
    sources = [
        dict(r) for r in cur.execute("SELECT * FROM source_records WHERE monument_id = ?", (mid,)).fetchall()
    ]
    media = [
        dict(r) for r in cur.execute("SELECT * FROM media WHERE monument_id = ?", (mid,)).fetchall()
    ]
    audits = [
        dict(r) for r in cur.execute("SELECT * FROM audit_events WHERE monument_id = ?", (mid,)).fetchall()
    ]

    # 词表映射字典
    vocabs = {}
    for v in cur.execute("SELECT * FROM vocabularies").fetchall():
        vocabs[(v["dimension"], v["label_zh"])] = dict(v)

    return {
        "monument": mon,
        "current_place": cur_place,
        "original_place": orig_place,
        "inscriptions": inscriptions,
        "sources": sources,
        "media": media,
        "audits": audits,
        "vocabs": vocabs,
    }


def tei_el(tag: str, attrib=None, text=None):
    el = ET.Element(f"{{{TEI_NS}}}{tag}", attrib or {})
    if text is not None:
        el.text = str(text)
    return el


def tei_sub(parent, tag: str, attrib=None, text=None):
    el = ET.SubElement(parent, f"{{{TEI_NS}}}{tag}", attrib or {})
    if text is not None:
        el.text = str(text)
    return el


def append_clean_epigraphic_text(ab_el, clean_text: str):
    """不引入原始 OCR 书页伪换行（不生成虚假 <lb/>），仅将 □ 缺字转为标准 EpiDoc <gap reason='lost'/>"""
    clean_text = re.sub(r"\s*[\r\n]+\s*", "", clean_text or "").strip()
    parts = re.split(r"(□+)", clean_text)
    prev = None
    for part in parts:
        if not part:
            continue
        if part.startswith("□"):
            gap = tei_sub(ab_el, "gap", {
                "reason": "lost",
                "quantity": str(len(part)),
                "unit": "character",
            })
            prev = gap
        else:
            if prev is None:
                ab_el.text = (ab_el.text or "") + part
            else:
                prev.tail = (prev.tail or "") + part


def build_epidoc_xml(rec: dict) -> str:
    mon = rec["monument"]
    ins = rec["inscriptions"][0]
    cur_p = rec["current_place"]
    orig_p = rec["original_place"]
    vocabs = rec["vocabs"]

    root = tei_el("TEI", {f"{{{XML_NS}}}lang": "zh"})
    header = tei_sub(root, "teiHeader")
    file_desc = tei_sub(header, "fileDesc")

    # 1. titleStmt
    title_stmt = tei_sub(file_desc, "titleStmt")
    tei_sub(title_stmt, "title", text=ins["title"])
    tei_sub(title_stmt, "respStmt")
    tei_sub(title_stmt[-1], "resp", text="Digital Epigraphy Standardization")
    tei_sub(title_stmt[-1], "name", text="晋城碑刻数据库项目组")

    # 2. publicationStmt
    pub_stmt = tei_sub(file_desc, "publicationStmt")
    tei_sub(pub_stmt, "authority", text="晋城碑刻数据库")
    tei_sub(pub_stmt, "idno", {"type": "filename"}, text=mon["monument_id"])
    tei_sub(pub_stmt, "idno", {"type": "URI"}, text=mon["persistent_uri"])
    avail = tei_sub(pub_stmt, "availability")
    tei_sub(avail, "licence", {"target": "https://creativecommons.org/licenses/by-sa/4.0/"}, text="CC BY-SA 4.0")

    # 3. sourceDesc -> msDesc
    src_desc = tei_sub(file_desc, "sourceDesc")
    ms_desc = tei_sub(src_desc, "msDesc")

    # 3a. msIdentifier
    ms_id = tei_sub(ms_desc, "msIdentifier")
    if cur_p:
        repo_parts = [cur_p.get("city"), cur_p.get("county"), cur_p.get("town"), cur_p.get("site_name") or cur_p.get("reference_place")]
        repo_str = "".join([x for x in repo_parts if x])
        tei_sub(ms_id, "repository", text=repo_str)
    tei_sub(ms_id, "idno", {"type": "localID"}, text=mon["monument_id"])

    # 3b. msContents (题材分类)
    ms_contents = tei_sub(ms_desc, "msContents")
    typ_v = vocabs.get(("题材类别", ins["inscription_type"]), {})
    typ_ref = typ_v.get("eagle_uri") or typ_v.get("getty_aat_uri") or ""
    ms_item = tei_sub(ms_contents, "msItem", {"class": typ_ref} if typ_ref else {})
    tei_sub(ms_item, "note", {"type": "inscriptionType"}, text=ins["inscription_type"])

    # 3c. physDesc -> objectDesc -> supportDesc
    phys = tei_sub(ms_desc, "physDesc")
    obj_desc = tei_sub(phys, "objectDesc")
    sup_desc = tei_sub(obj_desc, "supportDesc")
    sup = tei_sub(sup_desc, "support")

    obj_v = vocabs.get(("形制类别", mon["object_type"]), {})
    obj_ref = obj_v.get("getty_aat_uri") or obj_v.get("eagle_uri") or ""
    tei_sub(sup, "objectType", {"ref": obj_ref} if obj_ref else {}, text=mon["object_type"])

    if mon["material_std"]:
        mat_v = vocabs.get(("材质_标准类", mon["material_std"]), {})
        mat_ref = mat_v.get("getty_aat_uri") or mat_v.get("eagle_uri") or ""
        tei_sub(sup, "material", {"ref": mat_ref} if mat_ref else {}, text=mon["material_std"])

    if any(mon[k] is not None for k in ("height_cm", "width_cm", "depth_cm")):
        dim_el = tei_sub(sup, "dimensions", {"type": "body", "unit": "cm"})
        if mon["height_cm"] is not None:
            tei_sub(dim_el, "height", {"type": mon["height_type"] or "height"}, text=mon["height_cm"])
        if mon["width_cm"] is not None:
            tei_sub(dim_el, "width", text=mon["width_cm"])
        if mon["depth_cm"] is not None:
            tei_sub(dim_el, "depth", text=mon["depth_cm"])

    if mon["subparts_size_note"]:
        tei_sub(sup, "note", {"type": "subpartsDimensions"}, text=mon["subparts_size_note"])

    if mon["condition_std"] or mon["condition_raw"]:
        cnd_v = vocabs.get(("保存状况_标准类", mon["condition_std"]), {})
        cnd_ref = cnd_v.get("eagle_uri") or cnd_v.get("getty_aat_uri") or ""
        cnd_el = tei_sub(sup_desc, "condition", {"ana": cnd_ref} if cnd_ref else {})
        tei_sub(cnd_el, "p", text=f"{mon['condition_std']}（原录：{mon['condition_raw']}；存佚：{mon['extant_status']}）")

    # 3d. history (origin + provenance)
    hist = tei_sub(ms_desc, "history")
    origin = tei_sub(hist, "origin")
    if orig_p:
        op = tei_sub(origin, "origPlace", text=orig_p.get("site_name") or orig_p.get("reference_place") or "")
        if orig_p.get("lat_wgs84") is not None and orig_p.get("lon_wgs84") is not None:
            tei_sub(op, "geo", text=f"{orig_p['lat_wgs84']} {orig_p['lon_wgs84']}")

    date_attrib = {}
    if ins["not_before"] is not None:
        date_attrib["notBefore"] = f"{ins['not_before']:04d}"
    if ins["not_after"] is not None:
        date_attrib["notAfter"] = f"{ins['not_after']:04d}"
    if ins["dating_precision"]:
        date_attrib["evidence"] = ins["dating_precision"]
    tei_sub(origin, "origDate", date_attrib, text=ins["dating_raw"] or "年代不详")

    if cur_p:
        prov = tei_sub(hist, "provenance", {"type": "observed"})
        p_txt = cur_p.get("reference_place") or cur_p.get("site_name") or ""
        if cur_p.get("lat_wgs84") is not None and cur_p.get("lon_wgs84") is not None:
            p_txt += f" (WGS84: {cur_p['lat_wgs84']}, {cur_p['lon_wgs84']}; 精度: {cur_p.get('precision_desc', '')})"
        tei_sub(prov, "p", text=p_txt)

    # 4. facsimile (关联影像：仅导出安全相对公开路径，严禁泄露本机绝对路径)
    safe_media = [
        m for m in rec["media"]
        if (m["file_path"] or "").strip().startswith("images/")
    ]
    if safe_media:
        facs = tei_sub(root, "facsimile")
        for idx_m, m in enumerate(safe_media, 1):
            surf = tei_sub(facs, "surface", {"n": str(idx_m), "type": m["media_type"]})
            tei_sub(surf, "graphic", {"url": m["file_path"]})
            if m["caption"]:
                tei_sub(surf, "desc", text=m["caption"])

    # 5. text -> body (edition + bibliography + commentary，支持一碑多面 textpart)
    text_el = tei_sub(root, "text")
    body_el = tei_sub(text_el, "body")

    ed_div = tei_sub(body_el, "div", {"type": "edition"})
    if len(rec["inscriptions"]) > 1:
        for ins_item in rec["inscriptions"]:
            tp = tei_sub(ed_div, "div", {
                "type": "textpart",
                "subtype": "face",
                "n": ins_item["face_label"],
            })
            tei_sub(tp, "head", text=f"{ins_item['title']}（{ins_item['face_label']}；{ins_item['dating_raw']}）")
            ab_el = tei_sub(tp, "ab")
            if ins_item["primary_transcript"]:
                append_clean_epigraphic_text(ab_el, ins_item["primary_transcript"])
            else:
                tei_sub(ab_el, "note", text="（尚无全文录文，待后续补录）")
    else:
        ab_el = tei_sub(ed_div, "ab", {"n": ins["face_label"]})
        if ins["primary_transcript"]:
            append_clean_epigraphic_text(ab_el, ins["primary_transcript"])
        else:
            tei_sub(ab_el, "note", text="（尚无全文录文，待后续补录）")

    # bibliography
    bib_div = tei_sub(body_el, "div", {"type": "bibliography"})
    for ins_item in rec["inscriptions"]:
        tei_sub(bib_div, "p", {"n": ins_item["face_label"]}, text=ins_item["sources_summary"])

    # commentary (通览简介 + 考证目验记录，全部单行无伪换行)
    comm_div = tei_sub(body_el, "div", {"type": "commentary"})
    for s in rec["sources"]:
        if s["intro_text"]:
            tei_sub(comm_div, "p", {"source": s["source_book"]}, text=re.sub(r"\s*[\r\n]+\s*", "", s["intro_text"]))
    for a in rec["audits"]:
        tei_sub(comm_div, "p", {"type": f"audit:{a['event_type']}"}, text=f"[{a['event_date']}] {a['conclusion']}；依据：{a['evidence']}")

    raw_bytes = ET.tostring(root, encoding="utf-8", xml_declaration=True)
    # 校验 XML 良构性
    ET.fromstring(raw_bytes)
    pretty = minidom.parseString(raw_bytes).toprettyxml(indent="  ", encoding="utf-8").decode("utf-8")
    return pretty


def build_crm_jsonld(rec: dict) -> dict:
    mon = rec["monument"]
    ins = rec["inscriptions"][0]
    cur_p = rec["current_place"]
    orig_p = rec["original_place"]
    vocabs = rec["vocabs"]

    mid = mon["monument_id"]
    mon_uri = mon["persistent_uri"]
    prod_uri = f"{mon_uri}/event/production"

    obj_v = vocabs.get(("形制类别", mon["object_type"]), {})
    mat_v = vocabs.get(("材质_标准类", mon["material_std"]), {})

    graph = []
    text_feat_refs = [
        {"@id": f"{mon_uri}/text-feature/{x['inscription_id']}"}
        for x in rec["inscriptions"]
    ]

    # 1. E22_Human-Made_Object (物理石碑载体 — 可承载多面刻铭)
    e22 = {
        "@id": mon_uri,
        "@type": "crm:E22_Human-Made_Object",
        "rdfs:label": f"{ins['title']}（石质载体）",
        "crm:P1_is_identified_by": {
            "@type": "crm:E42_Identifier",
            "crm:P190_has_symbolic_content": mid,
        },
        "crm:P2_has_type": {
            "@id": obj_v.get("getty_aat_uri") or f"jc:vocab/{obj_v.get('vocab_code', 'OBJ')}",
            "@type": "crm:E55_Type",
            "rdfs:label": mon["object_type"],
            "skos:exactOrBroadMatch": obj_v.get("eagle_uri") or None,
        },
        "crm:P56_bears_feature": text_feat_refs if len(text_feat_refs) > 1 else text_feat_refs[0],
        "crm:P108i_was_produced_by": {"@id": prod_uri},
    }
    if mon["material_std"]:
        e22["crm:P45_consists_of"] = {
            "@id": mat_v.get("getty_aat_uri") or f"jc:vocab/{mat_v.get('vocab_code', 'MAT')}",
            "@type": "crm:E57_Material",
            "rdfs:label": mon["material_std"],
        }
    dims = []
    for k, label in [("height_cm", mon["height_type"] or "高"), ("width_cm", "宽"), ("depth_cm", "厚")]:
        if mon[k] is not None:
            dims.append({
                "@type": "crm:E54_Dimension",
                "rdfs:label": label,
                "crm:P90_has_value": mon[k],
                "crm:P91_has_unit": "cm",
            })
    if dims:
        e22["crm:P43_has_dimension"] = dims
    if mon["condition_std"]:
        e22["crm:P44_has_condition"] = {
            "@type": "crm:E3_Condition_State",
            "rdfs:label": mon["condition_std"],
            "crm:P3_has_note": mon["condition_raw"],
        }
    if cur_p:
        e22["crm:P55_has_current_location"] = {"@id": f"jc:place/{cur_p['place_id']}"}
    graph.append(e22)

    # 2-4. 为该载体上的每一刻面生成独立的 TX1_Written_Text / E33 / TX2_Writing
    earliest_ts = None
    for ins_item in rec["inscriptions"]:
        tf_uri = f"{mon_uri}/text-feature/{ins_item['inscription_id']}"
        lg_uri = f"{mon_uri}/linguistic/{ins_item['inscription_id']}"
        wr_uri = f"{mon_uri}/event/writing/{ins_item['inscription_id']}"
        typ_v = vocabs.get(("题材类别", ins_item["inscription_type"]), {})

        ts = {
            "@type": "crm:E52_Time-Span",
            "rdfs:label": ins_item["dating_raw"] or "年代不详",
            "crm:P3_has_note": ins_item["dating_precision"],
        }
        if ins_item["not_before"] is not None:
            ts["crm:P82a_begin_of_the_begin"] = f"{ins_item['not_before']:04d}-01-01"
        if ins_item["not_after"] is not None:
            ts["crm:P82b_end_of_the_end"] = f"{ins_item['not_after']:04d}-12-31"
        if earliest_ts is None:
            earliest_ts = ts

        graph.append({
            "@id": tf_uri,
            "@type": "crmtex:TX1_Written_Text",
            "rdfs:label": f"{ins_item['title']}（刻面：{ins_item['face_label']}）",
            "crm:P2_has_type": ins_item["face_label"],
            "crm:P56i_is_found_on": {"@id": mon_uri},
            "crm:P128_carries": {"@id": lg_uri},
            "crmtex:TXP1i_was_written_by": {"@id": wr_uri},
        })

        graph.append({
            "@id": lg_uri,
            "@type": "crm:E33_Linguistic_Object",
            "rdfs:label": ins_item["title"],
            "crm:P1_is_identified_by": ins_item["original_entry_id"],
            "crm:P2_has_type": {
                "@id": typ_v.get("eagle_uri") or typ_v.get("getty_aat_uri") or f"jc:vocab/{typ_v.get('vocab_code', 'TYP')}",
                "@type": "crm:E55_Type",
                "rdfs:label": ins_item["inscription_type"],
            },
            "crm:P190_has_symbolic_content": ins_item["primary_transcript"] or "（待补录全文）",
        })

        graph.append({
            "@id": wr_uri,
            "@type": "crmtex:TX2_Writing",
            "rdfs:label": f"镌刻事件（{ins_item['face_label']} / {ins_item['dating_raw']}）",
            "crmtex:TXP1_used_writing_system": "汉字（Chinese Script）",
            "crmtex:TXP2_produced": {"@id": tf_uri},
            "crm:P4_has_time-span": ts,
        })

    # E12_Production (石碑初立雕造事件，取最早刻面年代)
    prod_ev = {
        "@id": prod_uri,
        "@type": "crm:E12_Production",
        "crm:P108_has_produced": {"@id": mon_uri},
        "crm:P4_has_time-span": earliest_ts,
    }
    if orig_p:
        prod_ev["crm:P7_took_place_at"] = {"@id": f"jc:place/{orig_p['place_id']}"}
    graph.append(prod_ev)

    txt_feat_uri = f"{mon_uri}/text-feature/{ins['inscription_id']}"

    # 5. E53_Place (原址与现存地空间实体)
    for pl in [orig_p, cur_p]:
        if not pl:
            continue
        p_node = {
            "@id": f"jc:place/{pl['place_id']}",
            "@type": "crm:E53_Place",
            "rdfs:label": pl.get("reference_place") or pl.get("site_name") or pl.get("county"),
            "crm:P2_has_type": pl.get("place_role"),
            "crm:P3_has_note": f"{pl.get('city', '')}{pl.get('county', '')}{pl.get('town', '')} | 精度：{pl.get('precision_desc', '')}",
        }
        if pl.get("lon_wgs84") is not None and pl.get("lat_wgs84") is not None:
            p_node["crm:P168_place_is_defined_by"] = f"POINT({pl['lon_wgs84']} {pl['lat_wgs84']})"
        graph.append(p_node)

    # 6. TX5_Reading / Autopsy (学术目验、视觉识别与核正事件 — CRMtex 核心亮点)
    for a in rec["audits"]:
        tx5 = {
            "@id": f"{mon_uri}/audit/{a['event_id']}",
            "@type": "crmtex:TX5_Reading",
            "rdfs:label": a["event_type"],
            "crmtex:TXP4_examined": {"@id": txt_feat_uri},
            "crm:P4_has_time-span": {"@type": "crm:E52_Time-Span", "rdfs:label": a["event_date"]},
            "crm:P3_has_note": f"结论：{a['conclusion']}；依据：{a['evidence']}（置信度：{a['confidence']}）",
        }
        graph.append(tx5)

    return {
        "@context": CRM_CONTEXT,
        "@graph": graph,
    }


def main():
    EPIDOC_DIR.mkdir(parents=True, exist_ok=True)
    CRM_DIR.mkdir(parents=True, exist_ok=True)

    conn = sqlite3.connect(DB_PATH)
    bundle_graph = []

    for mid in SAMPLE_IDS:
        rec = fetch_full_record(conn, mid)

        # 导出 EpiDoc XML
        xml_str = build_epidoc_xml(rec)
        xml_path = EPIDOC_DIR / f"{mid}.xml"
        xml_path.write_text(xml_str, encoding="utf-8")

        # 导出 CIDOC-CRM + CRMtex JSON-LD
        crm_doc = build_crm_jsonld(rec)
        json_path = CRM_DIR / f"{mid}.jsonld"
        json_path.write_text(json.dumps(crm_doc, ensure_ascii=False, indent=2), encoding="utf-8")
        bundle_graph.extend(crm_doc["@graph"])

        print(f"Exported {mid} ({rec['inscriptions'][0]['title']}) -> XML & JSON-LD OK")

    # 导出 10 通合集知识图谱 bundle
    bundle_path = CRM_DIR / "jincheng_10_samples_bundle.jsonld"
    bundle_path.write_text(
        json.dumps({"@context": CRM_CONTEXT, "@graph": bundle_graph}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    conn.close()
    print(f"\nAll {len(SAMPLE_IDS)} EpiDoc XML & CIDOC-CRM/CRMtex JSON-LD samples validated and exported!")


if __name__ == "__main__":
    main()

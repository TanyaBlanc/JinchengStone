"""核对网页各版本与本地点校稿。仅添加版本说明，保留后续校订和分面。"""
import json
import re
from pathlib import Path

RESULTS = Path(__file__).resolve().parents[1] / 'outputs/碑文点校_working/punctuated_versions.jsonl'


def normalized(text):
    # 第173轮去除脚注、订正地名，第174轮拆分刻面标题。
    text = text.replace('*此碑文原题缺字此题为编者加。', '').replace('*坡村', '柒坡村')
    return re.sub(r'[\s①②③④²*]', '', text)


def annotate(items, conn, *, review):
    if not RESULTS.exists():
        return
    with RESULTS.open(encoding='utf-8') as f:
        latest = {r['record_id']: r for r in map(json.loads, f)}
    proofs = {i: r for i, r in latest.items() if r.get('model') == 'deepseek-flash'
              and r['status'] in ('PASS_EXACT', 'PASS_PROJECTED') and r.get('punctuated_text', '').strip()}
    # 第171轮拆分的诗文仍采用原来源的点校文字。
    split_sources = {15419: 3959, 15420: 3962, 15421: 3962}
    matched = set()
    for rid, eid, key, body in conn.execute("""
        SELECT s.record_id, i.original_entry_id, s.source_key, s.transcript_text
        FROM source_records s JOIN inscriptions i USING(inscription_id)
        WHERE trim(s.transcript_text) != ''
    """):
        proof = proofs.get(rid) or proofs.get(split_sources.get(rid))
        if not proof or proof['source_key'] != key:
            continue
        text = proof['punctuated_text'].strip()
        body = body.strip()
        if (body == text or (body.startswith('（碑额）') and body.endswith(text))
                or (rid in (3959, 3962, 12265, *split_sources) and body in text)
                or normalized(re.sub(r'^（碑额）.*?\n\n(?:（碑阳）\n)?', '', body, flags=re.S)) == normalized(text)
                or normalized(re.sub(r'^（碑额）.*?\n\n', '', body, flags=re.S)) == normalized(text)):
            matched.add((eid, body))
    # 部分原条目保留主录文，来源记录已移至另条。
    for item in items:
        for t in item['transcripts']:
            body = t.get('body', '').strip()
            if not body:
                continue
            verified = (item['id'], body) in matched
            if item['id'] == 'JC-06594' and 12313 in proofs:
                verified |= body.endswith(proofs[12313]['punctuated_text'].strip())
            if verified and review:
                t.update(provenance='deepseek-flash 点校稿', version='含后续整理')
            elif not verified and not re.fullmatch(r'（碑额）\n[^\n]+', body):
                t['proofPending'] = True

"""Check a proposed stone against public records before accepting it for review."""
import hashlib
import json
import math
import re
import secrets
import unicodedata
from pathlib import Path

import photo_submissions as photos

SCHEMA = """
CREATE TABLE IF NOT EXISTS new_entries(
 submission INTEGER PRIMARY KEY REFERENCES submissions(id),
 fingerprint TEXT NOT NULL, details TEXT NOT NULL, matches TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS entry_fingerprint ON new_entries(fingerprint);
"""
COUNTIES = ('城区','泽州县','高平市','阳城县','陵川县','沁水县')
LIMITS = dict(title=160, county=10, place=250, dating=80, face=50, lon=30, lat=30,
              source=2000, transcript=12000, author=60, difference=1500, material=80, size=100)
mapping = Path(__file__).parent/'jincheng-inscriptions-public/dist/vendor/opencc/characters.js'
CHARS = str.maketrans(json.loads(mapping.read_text().split('const simplifiedChars=',1)[1].strip().rstrip(';')))


def norm(text):
    text = unicodedata.normalize('NFKC',str(text or '')).translate(CHARS).lower()
    return re.sub(r'[\W_]+','',text)


def grams(text):
    # Formulaic openings and endings alone do not identify a stone.
    return set(zip(text,text[1:])) - {('重','修'),('碑','记'),('之','记'),('重','建')}


def parse(data):
    fields = {}
    for name,limit in LIMITS.items():
        value = data.get(name,'')
        if not isinstance(value,str) or len(value)>limit:
            raise photos.PhotoError('请检查各项字数。')
        fields[name] = value.strip()
    if fields['county'] not in COUNTIES or not norm(fields['title']) or not norm(fields['place']):
        raise photos.PhotoError('请填写题名、县区和具体地点。')
    if fields['lon'] or fields['lat']:
        try:
            if not (0 < float(fields['lon']) <= 180 and 0 < float(fields['lat']) <= 90):
                raise ValueError()
        except ValueError:
            raise photos.PhotoError('请成对填写有效的 WGS84 经度和纬度。')
    return fields


def index(rows):
    for row in rows:
        names = dict.fromkeys(norm(v) for v in [row['title'],row.get('originalTitle'),*(row.get('titleAliases') or [])] if v)
        places = [norm(row.get(k)) for k in ('place','originalPlace','village','site','temple','referencePlace')]
        yield row, [(name,grams(name)) for name in names if name], [p for p in places if len(p)>=2], norm(row.get('dating'))


def match(inbox, fields):
    inbox.record('')
    with inbox.lock:
        if getattr(inbox,'match_version',None) != inbox.cache:
            inbox.match_index = list(index(inbox.rows.values()))
            inbox.match_version = inbox.cache
        records = inbox.match_index
    title, place, dating = [norm(fields[k]) for k in ('title','place','dating')]
    pairs = grams(title)
    found = []
    for r,names,places,era in records:
        best,reason = 0,''
        for i,(name,g) in enumerate(names):
            if name==title:
                points,label = 70,'题名相同' if not i else '别名相同'
            elif min(len(name),len(title))>=3 and (name in title or title in name):
                points,label = 48,'题名包含'
            else:
                sim = 2*len(pairs & g)/max(1,len(pairs)+len(g))
                points,label = (round(60*sim),'题名相近') if sim>=.48 else (0,'')
            if points>best:
                best,reason = points,label
        reasons = [reason] if reason else []
        same = r.get('county')==fields['county']
        local = any(p in place or place in p for p in places)
        near = False
        if fields['lon']:
            for x,y in [('lon','lat'),('origLon','origLat')]:
                if r.get(x) and r.get(y):
                    distance=math.hypot((float(fields['lon'])-float(r[x]))*90600,
                                        (float(fields['lat'])-float(r[y]))*111200)
                    if distance<=300:
                        near=True
                        reasons.append('距参考点约 %d 米'%round(distance))
                        break
        year = dating and ((era and (dating==era or len(dating)>=3 and dating in era)) or
                           (r.get('year') and dating.rstrip('年')==str(r['year'])))
        if local: reasons.append('地点或原址重合')
        if year: reasons.append('年代相符')
        if not (best>=60 or reason=='题名包含' or near or local and (same or best) or same and (best>=48 or best and year)):
            continue
        score=best+35*local+30*near+20*bool(year)+10*same
        strong = (best>=48 and (local or near or same and year)) or (best and local and year and same)
        item={k:r.get(k) for k in ('id','title','face','monumentId','county','place','originalPlace','dating')}
        item.update(reasons=reasons,strong=bool(strong))
        found.append((score,item))
    found.sort(key=lambda pair:(pair[1]['strong'],pair[0]),reverse=True)
    revision=hashlib.sha256(json.dumps([fields[k] for k in ('title','county','place','dating','lon','lat','face')]+
                                        [inbox.match_version],ensure_ascii=False).encode()).hexdigest()
    return dict(matches=[x for _,x in found[:max(20,sum(item['strong'] for _,item in found))]],total=len(found),checked=len(records),revision=revision)


def handle(inbox,db,data,raw,preview):
    f=parse(data)
    result=match(inbox,f)
    if preview:
        return 200,result
    if not f['source'] or data.get('confirmed') is not True or data.get('revision')!=result['revision']:
        raise photos.PhotoError('请填写来源，并重新查重确认。')
    if any(m['strong'] for m in result['matches']) and not f['difference']:
        raise photos.PhotoError('请说明与高度相似条目的区别。')
    image=None
    if raw:
        if data.get('consent') is not True:
            raise photos.PhotoError('请确认照片授权。')
        image=photos.normalize(raw)
    key=hashlib.sha256(json.dumps([norm(f[k]) for k in ('county','title','place','dating','face','difference')]).encode()).hexdigest()
    db.execute('BEGIN IMMEDIATE')
    if db.execute("""SELECT 1 FROM new_entries n JOIN submissions s ON n.submission=s.id
                     WHERE n.fingerprint=? AND s.status NOT IN ('不采纳','需补证')""",(key,)).fetchone():
        raise photos.PhotoError('相同登记信息已提交。如确为另一方石刻，请补充区别说明。')
    receipt=secrets.token_hex(6).upper()
    entry='NEW-'+receipt
    sub=db.execute("""INSERT INTO submissions(receipt,entry,title,face,field,original,suggestion,evidence,author)
                      VALUES(?,?,?,?,'new','',?,?,?)""",
                   (receipt,entry,f['title'],f['face'] or '未分面',f['place'],f['source'],f['author'])).lastrowid
    db.execute('INSERT INTO new_entries VALUES(?,?,?,?)',(sub,key,json.dumps(f),json.dumps(result)))
    if image:
        w,h,picture,thumb=image
        db.execute("""INSERT INTO photos(submission,entry,digest,taken,permission,width,height,picture,thumbnail)
                      VALUES(?,?,?,'',?,?,?,?,?)""",
                   (sub,entry,hashlib.sha256(picture).hexdigest(),'确认有权提供并同意审核后在本数据库公开展示',w,h,picture,thumb))
    return 201,dict(receipt=receipt,entry=entry)

"""Local correction inbox. Never writes to the catalogue or either dist directory."""
import gzip
import receipts
import new_entries
from urllib.parse import unquote
import photo_submissions as photos
import json
import secrets
import sqlite3
import threading
from contextlib import closing
from pathlib import Path

FIELDS = {'title','dating','place','originalPlace','county','town','village','temple','site',
          'specificSpot','status','material','size','condition','intro','lon','lat','origLon','origLat',
          'objectType','inscriptionType','bibliography','face'}
STATES = ('待审核','需补证','已采纳','部分采纳','不采纳')


class Inbox:
    def __init__(self, root, directory):
        self.root = root
        self.directory = directory
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.db = directory / 'corrections.sqlite3'
        self.outbox = receipts.Outbox(self.db)
        self.lock = threading.Lock()
        self.cache = None
        key = directory / 'review.key'
        if not key.exists():
            key.write_text(secrets.token_urlsafe(32))
        self.token = key.read_text().strip()
        if len(self.token) < 32:
            raise ValueError('审核密钥不完整')
        launcher = directory / '打开纠错审核.html'
        launcher.write_text('<meta charset=utf-8><title>纠错审核</title>'
                            '<script>location.replace("http://127.0.0.1:8876/__review#'
                            + self.token + '")</script>')
        with closing(sqlite3.connect(self.db)) as db:
            db.executescript(receipts.SCHEMA)
            db.executescript(photos.SCHEMA)
            db.executescript(new_entries.SCHEMA)
            db.executescript("""
            CREATE TABLE IF NOT EXISTS submissions(
                id INTEGER PRIMARY KEY, receipt TEXT UNIQUE NOT NULL, created TEXT DEFAULT CURRENT_TIMESTAMP,
                entry TEXT, title TEXT, face TEXT, field TEXT, original TEXT,
                suggestion TEXT, evidence TEXT, author TEXT, status TEXT DEFAULT '待审核',
                revision INTEGER DEFAULT 0);
            CREATE TABLE IF NOT EXISTS history(
                submission INTEGER REFERENCES submissions(id), at TEXT DEFAULT CURRENT_TIMESTAMP,
                status TEXT, note TEXT, reviewer TEXT);
            """)

    def record(self, entry):
        with self.lock:
            manifest = self.root / 'data.json'
            meta = json.loads(manifest.read_text())
            parts = [self.root / name for name in meta['parts']]
            signature = tuple(p.stat().st_mtime_ns for p in [manifest, *parts])
            if signature != self.cache:
                rows = {}
                for part in parts:
                    with gzip.open(part) as f:
                        for x in json.load(f):
                            rows[x['id']] = x
                self.rows, self.cache = rows, signature
            return self.rows.get(entry)

    def submit(self, db, data):
        def read(name, limit, optional=False):
            value = data.get(name, '')
            if not isinstance(value, str) or len(value) > limit or (not optional and not value.strip()):
                raise ValueError('请检查投稿字段和字数')
            return value.strip()
        entry, field = read('entry', 100), read('field', 80)
        suggestion, evidence, author = read('suggestion', 4000), read('evidence', 2000), read('author', 60, True)
        x = self.record(entry)
        if not x:
            raise ValueError('找不到公开条目，请刷新后重试')
        if field == 'collation':
            col = x.get('collationText')
            if col is None and isinstance(x.get('collation'), dict):
                col = x['collation'].get('text')
            if not (isinstance(col, str) and col.strip()):
                raise ValueError('该条目无会校版本')
            original = col
        elif field.startswith('transcript-') and field[11:].isdecimal():
            index = int(field[11:])
            versions = x.get('transcripts') or []
            if index >= len(versions):
                raise ValueError('录文版本不存在')
            original = versions[index].get('body') or ''
        elif field == 'bibliography':
            original = '\n'.join(b['text'] for b in x.get(field, []))
        elif field in FIELDS:
            original = '' if x.get(field) is None else str(x[field])
        else:
            raise ValueError('请选择有效字段')
        if data.get('original') != original and not (
                field in ('lon','lat','origLon','origLat') and isinstance(x.get(field), (float,int))
                and float(data.get('original','')) == x[field]):
            raise ValueError('条目内容已变，请刷新后重新核对')
        if suggestion == original.strip():
            raise ValueError('建议内容与原值相同')
        receipt = secrets.token_hex(6).upper()
        db.execute('''INSERT INTO submissions(receipt,entry,title,face,field,original,suggestion,evidence,author)
                    VALUES(?,?,?,?,?,?,?,?,?)''',
                   (receipt,entry,x['title'],x.get('face',''),field,original,suggestion,evidence,author))
        return {'receipt': receipt}

    def handle(self, path, data, token, raw=b''):
        if path not in ('/__corrections','/__photos','/__new','/__match') and not secrets.compare_digest(token.encode(), self.token.encode()):
            return 403, {'error':'请从本机审核入口重新打开'}
        with closing(sqlite3.connect(self.db)) as db, db:
            db.row_factory = sqlite3.Row
            if path == '/__mail':
                self.outbox.configure(data)
                return 200, {'ok':True}
            if path == '/__retry':
                db.execute("UPDATE receipts SET state='待发送',attempts=0,due=0,error='' WHERE id=? AND state='发送失败'",(data['id'],))
                return 200, {'ok':True}
            if path == '/__match':
                return new_entries.handle(self,db,data,raw,True)
            if path in ('/__new','/__photos','/__corrections'):
                email=receipts.address(data.get('email',''))
                if path=='/__new':
                    _,result=new_entries.handle(self,db,data,raw,False)
                elif path=='/__photos':
                    result=photos.submit(self,db,data,raw)
                else:
                    result=self.submit(db,data)
                if email:
                    sid=db.execute('SELECT id FROM submissions WHERE receipt=?',(result['receipt'],)).fetchone()[0]
                    db.execute('INSERT INTO contacts VALUES(?,?)',(sid,email))
                    receipts.queue(db,sid,0,'待审核')
                    result['mail']='回执已排队。' if self.outbox.config else '回执已登记，管理员启用发信后发送。'
                return 201,result
            if path == '/__picture':
                column = 'picture' if data.get('full') is True else 'thumbnail'
                result = db.execute(f'SELECT {column} FROM photos WHERE submission=?',(data['id'],)).fetchone()
                return (200,result[0]) if result else (404,{'error':'找不到照片'})
            if path == '/__decide':
                state, note, reviewer = [data[k].strip() for k in ('status','note','reviewer')]
                if state not in STATES or not 0 < len(note) <= 2000 or not 0 < len(reviewer) <= 60:
                    raise ValueError('请填写审核人和处理意见')
                change = db.execute('UPDATE submissions SET status=?, revision=revision+1 WHERE id=? AND revision=?',
                                    (state,data['id'],data['revision']))
                if change.rowcount != 1:
                    return 409, {'error':'记录已更新，请刷新后重新核对'}
                db.execute('INSERT INTO history(submission,status,note,reviewer) VALUES(?,?,?,?)',
                           (data['id'],state,note,reviewer))
                receipts.queue(db,data['id'],int(data['revision'])+1,state,data.get('reply',''))
                return 200, {'ok':True}
            db.execute('BEGIN')
            rows = [dict(r) for r in db.execute('SELECT s.*,c.email,n.details,n.matches,p.taken,p.permission,p.width,p.height FROM submissions s LEFT JOIN contacts c ON c.submission=s.id LEFT JOIN new_entries n ON n.submission=s.id LEFT JOIN photos p ON p.submission=s.id ORDER BY s.id DESC')]
            history = [dict(r) for r in db.execute('SELECT * FROM history ORDER BY rowid')]
            mail=[dict(r) for r in db.execute('SELECT * FROM receipts ORDER BY id')]
            cfg=self.outbox.config
            return 200, {'sender':cfg[2] if cfg else '', 'mail':mail, 'rows':rows, 'history':history, 'states':STATES}


def api(handler, inbox):
    if not handler.local_config_request() or handler.headers.get('Origin') != 'http://127.0.0.1:8876':
        return handler.send_error(403)
    length = handler.headers.get('Content-Length', '')
    upload = handler.path == '/__photos'
    limit = photos.LIMIT if upload else 1024*1024
    if handler.path == '/__new':
        limit = photos.LIMIT + 128*1024
    if not length.isdecimal() or not 0 < int(length) <= limit:
        return handler.send_error(413)
    try:
        raw = handler.rfile.read(int(length))
        if handler.path == '/__new':
            header, sep, raw = raw.partition(b'\n')
            if not sep or len(header)>128*1024:
                raise ValueError()
            data = json.loads(header)
        else:
            data = json.loads(unquote(handler.headers.get('X-Photo-Info','')) if upload else raw)
        if not isinstance(data,dict):
            raise ValueError()
        status, result = inbox.handle(handler.path, data, handler.headers.get('X-Review-Key',''), raw)
    except photos.PhotoError as exc:
        status, result = 400, {'error':str(exc)}
    except (ValueError, KeyError, TypeError, AttributeError, OverflowError, RecursionError):
        status, result = 400, {'error':'请核对字段、原文和建议内容，必要时刷新条目再试。'}
    except (sqlite3.Error, OSError):
        status, result = 503, {'error':'本地资料暂时不可用，请稍后重试'}
    picture = isinstance(result, bytes)
    body = result if picture else json.dumps(result, ensure_ascii=False).encode()
    handler.send_response(status)
    handler.send_header('Content-Type','image/jpeg' if picture else 'application/json; charset=utf-8')
    handler.send_header('Content-Length',str(len(body)))
    handler.end_headers()
    handler.wfile.write(body)

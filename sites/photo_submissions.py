"""Private photo intake for the local catalogue."""
import hashlib
import secrets
import sqlite3
import threading
from datetime import date
from io import BytesIO

from PIL import Image, ImageOps

LIMIT = 15 * 1024 * 1024
VIEWS = ('碑阳全景','碑阴','碑侧','文字局部','周边环境','其他')
decode_lock = threading.Lock()
SCHEMA = """
CREATE TABLE IF NOT EXISTS photos(
 submission INTEGER PRIMARY KEY REFERENCES submissions(id),
 entry TEXT NOT NULL, digest TEXT NOT NULL, taken TEXT, permission TEXT NOT NULL,
 width INTEGER, height INTEGER, picture BLOB NOT NULL, thumbnail BLOB NOT NULL,
 UNIQUE(entry,digest));
"""


class PhotoError(ValueError):
    pass


def jpeg(image, quality):
    buf = BytesIO()
    image.save(buf, format='JPEG', quality=quality)
    return buf.getvalue()


def normalize(raw):
    if not 0 < len(raw) <= LIMIT:
        raise PhotoError('照片须在 15 MB 以内。')
    try:
        with decode_lock, Image.open(BytesIO(raw), formats=['JPEG','PNG','WEBP']) as image:
            if image.width * image.height > 50_000_000 or max(image.size) > 16000:
                raise PhotoError('照片超过 5000 万像素或长边超过 16000 像素，请缩小后重试。')
            if getattr(image, 'is_animated', False):
                raise PhotoError('请选择静态照片。')
            ImageOps.exif_transpose(image, in_place=True)
            rgb = image.convert('RGB')
            rgb.info.clear()
            full = jpeg(rgb, 95)
            rgb.thumbnail((1000, 1000))
            return image.width, image.height, full, jpeg(rgb, 85)
    except PhotoError:
        raise
    except (Image.DecompressionBombError, OSError, ValueError, SyntaxError, OverflowError):
        raise PhotoError('照片无法读取，请选择有效的 JPG、PNG 或 WebP 文件。')


def submit(inbox, db, data, raw):
    def field(key, length):
        value = data.get(key, '')
        if not isinstance(value, str) or len(value) > length:
            raise PhotoError('请检查照片信息和字数。')
        return value.strip()
    entry, view = field('entry',100), field('view',20)
    author, note, taken = field('author',60), field('note',1000), field('taken',10)
    if data.get('consent') is not True or view not in VIEWS:
        raise PhotoError('请选择拍摄部位并确认照片授权。')
    if taken:
        try:
            day = date.fromisoformat(taken)
        except ValueError:
            raise PhotoError('拍摄日期无效。')
        if day > date.today():
            raise PhotoError('拍摄日期不能晚于今天。')
    row = inbox.record(entry)
    if not row:
        raise PhotoError('未找到对应的公开条目。')
    width, height, picture, thumb = normalize(raw)
    digest = hashlib.sha256(picture).hexdigest()
    receipt = secrets.token_hex(6).upper()
    sub = db.execute("""INSERT INTO submissions
        (receipt,entry,title,face,field,original,suggestion,evidence,author)
        VALUES(?,?,?,?,'photo','',?,?,?)""",
        (receipt,entry,row['title'],row.get('face',''),view,note,author))
    try:
        db.execute("""INSERT INTO photos
            (submission,entry,digest,taken,permission,width,height,picture,thumbnail)
            VALUES(?,?,?,?,?,?,?,?,?)""",
            (sub.lastrowid,entry,digest,taken,'确认有权提供并同意审核后在本数据库公开展示',
             width,height,picture,thumb))
    except sqlite3.IntegrityError:
        raise PhotoError('该条目已收到相同照片，请勿重复提交。')
    return {'receipt':receipt}

"""Transactional, private email receipts. SMTP credentials live only in memory."""
import re
import smtplib
import sqlite3
import ssl
import threading
from contextlib import closing
from email.message import EmailMessage
from email.utils import formatdate

from photo_submissions import PhotoError

SCHEMA = """
CREATE TABLE IF NOT EXISTS contacts(
 submission INTEGER PRIMARY KEY REFERENCES submissions(id), email TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS receipts(
 id INTEGER PRIMARY KEY, submission INTEGER NOT NULL REFERENCES submissions(id),
 revision INTEGER NOT NULL, outcome TEXT NOT NULL, reply TEXT NOT NULL,
 state TEXT DEFAULT '待发送', attempts INTEGER DEFAULT 0, due INTEGER DEFAULT 0,
 error TEXT DEFAULT '', sent TEXT, UNIQUE(submission,revision));
"""
HOST = re.compile(r'(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}')


def address(value):
    if not isinstance(value, str) or len(value)>254:
        raise PhotoError('请检查回执邮箱。')
    value=value.strip()
    if not value:
        return ''
    user,_,host=value.partition('@')
    if not (1<=len(user)<=64 and re.fullmatch(r"[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+",user)
            and not user.startswith('.') and not user.endswith('.') and '..' not in user
            and HOST.fullmatch(host)):
        raise PhotoError('请填写一个有效邮箱，或留空。')
    return user+'@'+host.lower()


def queue(db,submission,revision,outcome,reply=''):
    if not isinstance(reply,str) or len(reply)>2000:
        raise PhotoError('给投稿人的回复请控制在 2000 字以内。')
    db.execute("""INSERT INTO receipts(submission,revision,outcome,reply)
               SELECT submission,?,?,? FROM contacts WHERE submission=?""",
               (revision,outcome,reply.strip(),submission))


def message(row,sender):
    kind={'new':'新增石刻','photo':'补充照片'}.get(row['field'],'信息纠错')
    stage='审核结果' if row['revision'] else '投稿回执'
    msg=EmailMessage()
    msg['From']=sender
    msg['To']=row['email']
    msg['Date']=formatdate(localtime=True)
    msg['Subject']=f"【晋城石刻数据库】{stage} · {row['receipt']}"
    msg['Message-ID']=f"<jc.{row['receipt']}.{row['revision']}@{sender.split('@')[1]}>"
    body=['您好！','感谢您参与晋城石刻数据库共建。','',
          '投稿类型　'+kind,'投稿编号　'+row['receipt'],'条目编号　'+row['entry'],
          '审核状态　'+row['outcome']]
    if row['reply']:
        body.extend(['','编辑回复',row['reply']])
    if not row['revision']:
        body.extend(['','我们已收到您的投稿。请保留编号，审核后会再次发送邮件。'])
    elif row['outcome'] in ('已采纳','部分采纳'):
        body.extend(['','采纳内容将由编辑核校后另行编目。'])
    body.extend(['','如需补充资料，请回复此邮件并保留投稿编号。','晋城石刻数据库编辑组'])
    msg.set_content('\n'.join(body))
    return msg


def smtp(config,msg=None):
    host,port,sender,user,password=config
    ctx=ssl.create_default_context()
    if port==465:
        client=smtplib.SMTP_SSL(host,port,timeout=15,context=ctx)
    else:
        client=smtplib.SMTP(host,port,timeout=15)
    try:
        if port==587:
            client.starttls(context=ctx)
        client.login(user,password)
        if msg is not None:
            client.send_message(msg)
    finally:
        client.close()


class Outbox:
    def __init__(self,path):
        self.path=path
        self.config=None
        self.wake=threading.Event()

    def configure(self,data):
        if data.get('pause') is True:
            self.config=None
            return
        sender=address(data.get('sender'))
        host=data['host'].strip()
        user=data.get('username','').strip() or sender
        password=data['password']
        port=int(data['port'])
        if not (sender and HOST.fullmatch(host) and password and port in (465,587)):
            raise PhotoError('请检查发件邮箱、服务器、端口和授权码。')
        config=(host,port,sender,user,password)
        try:
            smtp(config)
        except (OSError,smtplib.SMTPException,UnicodeError):
            raise PhotoError('SMTP 验证失败，请检查服务器、加密方式和授权码。')
        self.config=config
        self.wake.set()

    def send_one(self):
        config=self.config
        if not config:
            return False
        with closing(sqlite3.connect(self.path)) as db, db:
            db.row_factory=sqlite3.Row
            row=db.execute("""SELECT r.*,s.entry,s.field,s.receipt,c.email FROM receipts r
                JOIN submissions s ON s.id=r.submission JOIN contacts c ON c.submission=r.submission
                WHERE r.state='待发送' AND r.due<=strftime('%s','now')
                AND NOT EXISTS (SELECT 1 FROM receipts o WHERE o.submission=r.submission
                  AND o.revision<r.revision AND o.state='待发送')
                ORDER BY r.id LIMIT 1""").fetchone()
            if row is None:
                return False
            try:
                smtp(config,message(row,config[2]))
            except (OSError,smtplib.SMTPException,ValueError) as exc:
                attempts=row['attempts']+1
                db.execute("""UPDATE receipts SET state=?,attempts=?,error=?,
                    due=strftime('%s','now')+? WHERE id=?""",
                    ('发送失败' if attempts>=3 else '待发送',attempts,type(exc).__name__,
                     60 if attempts==1 else 300,row['id']))
            else:
                db.execute("UPDATE receipts SET state='已发送',sent=CURRENT_TIMESTAMP,error='' WHERE id=?",(row['id'],))
        return True

    def run(self):
        while True:
            try:
                if self.send_one():
                    continue
            except sqlite3.Error:
                pass
            self.wake.wait(4)
            self.wake.clear()

"""Run with python3 -m unittest discover -s sites -p test_corrections.py."""
import gzip
import json
import tempfile
import unittest
from pathlib import Path

from corrections import Inbox


class CorrectionsTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        (self.root / 'data.json').write_text('{"parts":["one.gz"]}')
        row = {'id':'JC-1','title':'测试碑','place':'甲村',
               'collationText':'会校原文',
               'transcripts':[{'body':'甲'},{'body':'乙'}]}
        with gzip.open(self.root / 'one.gz','wt') as output:
            json.dump([row], output)
        self.inbox = Inbox(self.root, self.root / 'private')
        self.data = dict(entry='JC-1',field='transcript-1',original='乙',
                         suggestion='丙',evidence='原碑照片')

    def test_source_and_field_guard(self):
        for change in [dict(field='transcript-0'),dict(entry='JC-2'),dict(field='auditEvents'),
                       dict(original='过期'),dict(suggestion='乙'),dict(evidence='  ')]:
            with self.assertRaises(ValueError):
                self.inbox.handle('/__corrections', self.data | change, '')
        self.assertEqual(self.inbox.handle('/__inbox',{},'')[0],403)
        self.assertEqual(self.inbox.handle('/__decide',{},'')[0],403)
        self.assertEqual(self.inbox.handle('/__inbox',{},self.inbox.token)[1]['rows'],[])
        # collation field supported when collationText exists
        col_data = dict(entry='JC-1',field='collation',original='会校原文',
                        suggestion='会校修订',evidence='原拓核对')
        self.assertEqual(self.inbox.handle('/__corrections', col_data, '')[0], 201)

    def test_history_and_conflict(self):
        status, result = self.inbox.handle('/__corrections',self.data,'')
        self.assertEqual(status,201)
        reopened = Inbox(self.root, self.root / 'private')
        def call(path, values):
            return reopened.handle(path,values,self.inbox.token)
        row = call('/__inbox',{})[1]['rows'][0]
        self.assertEqual(row['receipt'],result['receipt'])
        self.assertEqual(row['original'],'乙')
        decision = dict(id=row['id'],revision=0,status='需补证',note='核对',reviewer='编辑')
        self.assertEqual(call('/__decide',decision)[0],200)
        self.assertEqual(call('/__decide',decision)[0],409)
        self.assertEqual(call('/__decide',decision | dict(revision=1,status='已采纳'))[0],200)
        self.assertEqual([r['status'] for r in call('/__inbox',{})[1]['history']],['需补证','已采纳'])
        self.assertEqual(reopened.record('JC-1')['transcripts'][1]['body'],'乙')

    def test_photo(self):
        from PIL import Image
        from io import BytesIO
        source = BytesIO()
        exif = Image.Exif()
        exif[274] = 6
        exif[270] = 'private'
        Image.new('RGB',(1200,500)).save(source,format='JPEG',exif=exif)
        info = dict(entry='JC-1',view='碑阴',consent=True)
        def upload(data, raw=source.getvalue()):
            return self.inbox.handle('/__photos',data,'',raw)
        for change in [dict(consent=False),dict(view=''),dict(taken='2999-01-01'),dict(entry='unknown')]:
            with self.assertRaises(ValueError):
                upload(info | change)
        with self.assertRaises(ValueError):
            upload(info,b'bad file')
        self.assertEqual(upload(info)[0],201)
        with self.assertRaises(ValueError):
            upload(info)
        key = self.inbox.token
        rows = self.inbox.handle('/__inbox',{},key)[1]['rows']
        self.assertEqual(len(rows),1)
        request = {'id':rows[0]['id']}
        self.assertEqual(self.inbox.handle('/__picture',request,'')[0],403)
        for full,size in [(False,(417,1000)),(True,(500,1200))]:
            status,raw = self.inbox.handle('/__picture',request | dict(full=full),key)
            self.assertEqual(status,200)
            with Image.open(BytesIO(raw)) as saved:
                self.assertEqual(saved.size,size)
                self.assertFalse(saved.getexif())

    def test_new_stone(self):
        fields=dict(title='測試碑',county='泽州县',place='甲村',source='现场',confirmed=True)
        def submit():
            return self.inbox.handle('/__new',fields,'')
        checked=self.inbox.handle('/__match',fields,'')[1]
        self.assertEqual(checked['matches'][0]['id'],'JC-1')
        self.assertTrue(checked['matches'][0]['strong'])
        fields['revision']=checked['revision']
        with self.assertRaises(ValueError):
            submit()
        fields['difference']='另一通'
        fields['place']='乙村'
        with self.assertRaises(ValueError):
            submit()
        fields['place']='甲村'
        self.assertEqual(submit()[0],201)
        with self.assertRaises(ValueError):
            submit()
        self.assertEqual(len(self.inbox.handle('/__inbox',{},self.inbox.token)[1]['rows']),1)

    def test_alias_and_location(self):
        row = dict(id='JC-2', title='甲碑', titleAliases=['玉皇行宫之记'], county='泽州县',
                   originalPlace='府城村',place='馆藏',origLon=112.9,origLat=35.6,year=1076)
        with gzip.open(self.root / 'one.gz','wt') as output:
            json.dump([row], output)
        values = dict(title='《玉皇行宮之記》',county='泽州县',place='府城村',dating='1076年')
        hit=self.inbox.handle('/__match',values,'')[1]['matches'][0]
        self.assertTrue(hit['strong'])
        self.assertIn('别名相同',hit['reasons'])
        self.assertIn('年代相符',hit['reasons'])
        values.update(title='另一方碑',place='未知地点',lon='112.901',lat='35.6')
        near=self.inbox.handle('/__match',values,'')[1]['matches'][0]
        self.assertFalse(near['strong'])
        self.assertIn('距参考点',near['reasons'][0])

    def test_receipts(self):
        from unittest.mock import patch
        import sqlite3
        import smtplib
        key=self.inbox.token
        for invalid in ('bad','one@example.org\nBcc:other@example.org','a@b.org,c@b.org'):
            with self.assertRaises(ValueError):
                self.inbox.handle('/__corrections',self.data | {'email':invalid},'')
        self.inbox.handle('/__corrections',self.data,'')
        self.inbox.handle('/__corrections',self.data | {'email':'reader@example.org'},'')
        def review(path,values={}):
            return self.inbox.handle(path,values,key)
        row=review('/__inbox')[1]['rows'][0]
        self.assertEqual(len(review('/__inbox')[1]['mail']),1)
        self.assertEqual(self.inbox.handle('/__mail',{},'')[0],403)
        decision=dict(id=row['id'],revision=0,status='需补证',reviewer='编辑',note='内部记录',reply='请补照片')
        self.assertEqual(review('/__decide',decision)[0],200)
        self.assertEqual(review('/__decide',decision)[0],409)
        self.assertEqual(len(review('/__inbox')[1]['mail']),2)
        self.assertFalse(self.inbox.outbox.send_one())
        reopened=Inbox(self.root,self.root/'private')
        settings=dict(host='smtp.example.org',port='465',sender='editor@example.org',password='fake')
        with patch('receipts.smtplib.SMTP_SSL') as factory:
            client=factory.return_value
            reopened.handle('/__mail',settings,key)
            client.send_message.side_effect=smtplib.SMTPException('test')
            for _ in range(3):
                with sqlite3.connect(reopened.db) as db:
                    db.execute("UPDATE receipts SET due=0")
                self.assertTrue(reopened.outbox.send_one())
            failed=review('/__inbox')[1]['mail'][0]
            self.assertEqual(failed['state'],'发送失败')
            review('/__retry',{'id':failed['id']})
            client.send_message.side_effect=None
            for expected in ['待审核','需补证']:
                self.assertTrue(reopened.outbox.send_one())
                msg=client.send_message.call_args.args[0]
                self.assertEqual(msg['To'],'reader@example.org')
                self.assertEqual(msg['From'],settings['sender'])
                self.assertIn(expected,msg.get_content())
                self.assertNotIn('内部记录',msg.get_content())
            self.assertIn('请补照片',msg.get_content())
            self.assertFalse(reopened.outbox.send_one())
            self.assertTrue(all(m['state']=='已发送' for m in review('/__inbox')[1]['mail']))

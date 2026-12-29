"""Read-only TianDiTu relay. No upstream URLs, headers or errors reach the client."""
import json
import re
from http.client import HTTPSConnection, HTTPException
from urllib.parse import urlencode, parse_qs
from pathlib import Path

KEY_FILE = Path(__file__).with_name('.tianditu-key')
LIMIT = 4 * 1024 * 1024


def request_spec(path, query):
    tile = re.fullmatch(r'/__tdt/(vec|img|cva|cia)/(\d{1,2})/(\d{1,6})/(\d{1,6})', path)
    if tile and not query:
        layer = tile[1]
        z, x, y = map(int, tile.groups()[1:])
        if not (1 <= z <= 18 and max(x,y) < 2**z):
            raise ValueError
        return f't{(x+y)%8}.tianditu.gov.cn', f'/{layer}_w/wmts', dict(
            SERVICE='WMTS', REQUEST='GetTile', VERSION='1.0.0', LAYER=layer,
            STYLE='default', TILEMATRIXSET='w', FORMAT='tiles', TILEMATRIX=z,
            TILECOL=x, TILEROW=y), 'image'
    names = re.fullmatch(r'/__tdt/names/(\d{1,2}),(\d{1,5}),(\d{1,5})',path)
    if names and not query:
        z,x,y = map(int,names.groups())
        if not (1<=z<=15 and x<2**z and y<2**(z-1)):
            raise ValueError
        return 't0.tianditu.gov.cn','/mapservice/GetTiles',dict(lxys=names[0].split('/')[-1], VERSION='1.0.0'),'names'
    if path=='/__tdt/search' and len(query)<1024:
        args=parse_qs(query,strict_parsing=True,max_num_fields=1)
        p=json.loads(args.get('postStr',[''])[0])
        if not isinstance(p,dict) or p.get('keyWord') not in ('庙','寺','公园','学校','医院'):
            raise ValueError
        if type(p.get('level')) is not int or not 13<=p['level']<=19:
            raise ValueError
        bounds=p.get('mapBound')
        if not isinstance(bounds,str) or not re.fullmatch(r'-?\d{1,3}\.\d{4}(,-?\d{1,3}\.\d{4}){3}',bounds):
            raise ValueError
        payload=dict(queryType=2,keyWord=p['keyWord'],mapBound=bounds,level=p['level'],start=0,count=100,show=1)
        return 'api.tianditu.gov.cn','/v2/search',dict(postStr=json.dumps(payload,ensure_ascii=False),type='query'),'search'
    raise ValueError


def relay(path,query,tls,origin):
    try:
        key=KEY_FILE.read_bytes().strip()
    except OSError:
        key=b''
    if not re.fullmatch(rb'[A-Za-z0-9_-]{16,128}',key):
        return 503,'text/plain',b''
    if path=='/__tdt/status':
        return 200,'application/json',b'{"available":true}'
    try:
        host,endpoint,args,kind=request_spec(path,query)
    except (ValueError,RecursionError):
        return 400,'text/plain',b''
    conn=HTTPSConnection(host,timeout=9,context=tls)
    try:
        conn.request('GET',endpoint+'?'+urlencode(dict(args,tk=key)),headers={'Referer':origin+'/','User-Agent':'Mozilla/5.0 (compatible; JinchengMap/1.0)'})
        response=conn.getresponse()
        data=response.read(LIMIT+1)
        if len(data)>LIMIT or key in data:
            return 502,'text/plain',b''
        if data.startswith(b'\x89PNG\r\n\x1a\n'):
            mime='image/png'
        elif data.startswith(b'\xff\xd8\xff'):
            mime='image/jpeg'
        elif data[:4]==b'RIFF' and data[8:12]==b'WEBP':
            mime='image/webp'
        else:
            mime=None
        if response.status==200 and kind=='image' and mime:
            return 200,mime,data
        if not mime and re.search(r'额度|配额|日.{0,12}(超限|上限|用尽)|访问量.{0,10}(超|限)|quota.{0,20}(exceed|exhaust)|daily limit',data[:4096].decode('utf8','ignore'),re.I):
            return 429,'text/plain',b'daily limit'
        if response.status==429:
            return 429,'text/plain',b''
        if response.status==200 and kind=='names' and not data.lstrip().startswith((b'<',b'{')):
            return 200,'application/octet-stream',data
        if response.status==200 and kind=='search':
            payload=json.loads(data)
            pois=[{k:p.get(k) for k in ('name','lonlat')} for p in payload.get('pois',[]) if isinstance(p,dict)]
            body=json.dumps(dict(pois=pois,status=dict(infocode=payload.get('status',{}).get('infocode','1000')))).encode()
            if key not in body:
                return 200,'application/json',body
    except (HTTPException,OSError,ValueError,AttributeError,TypeError,RecursionError):
        pass
    finally:
        conn.close()
    return 502,'text/plain',b''

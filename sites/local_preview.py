"""Serve only the public site on loopback, with automatic tab refresh."""
import json
import threading
from corrections import Inbox, api
import ssl
from http.client import HTTPSConnection, HTTPException
from urllib.parse import parse_qsl, urlencode
import os
import re
from tempfile import NamedTemporaryFile
from functools import partial
from hashlib import sha256
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent / 'jincheng-inscriptions-public' / 'dist'


from tdt import relay
AMAP_FILE = Path(__file__).resolve().parent / '.amap-key'
DEM = Path(__file__).resolve().parent / 'dem_tiles'
HOST = '127.0.0.1:8876'
TLS = ssl.create_default_context()
if Path('/etc/ssl/cert.pem').is_file():
    TLS.load_verify_locations('/etc/ssl/cert.pem')


def amap_config():
    try:
        return json.loads(AMAP_FILE.read_text())
    except (OSError, ValueError):
        return {}


def store_private(path, data):
    with NamedTemporaryFile(dir=path.parent, prefix=path.name+'-', delete=False) as tmp:
        tmp.write(data)
    os.replace(tmp.name, path)



def revision():
    files = sorted(p for p in ROOT.iterdir() if p.is_file() and not p.name.startswith('.'))
    return sha256(str([(p.name, p.stat().st_mtime_ns, p.stat().st_size) for p in files]).encode()).hexdigest()


class Preview(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def local_config_request(self):
        return (self.headers.get('Host') == HOST
                and self.headers.get('X-Local-Preview') == '1'
                and self.headers.get('Origin', 'http://' + HOST) == 'http://' + HOST
                and self.headers.get('Sec-Fetch-Site', 'same-origin') == 'same-origin')

    def do_POST(self):
        if self.path in ('/__corrections','/__inbox','/__decide','/__photos','/__picture','/__new','/__match','/__mail','/__retry'):
            return api(self, inbox)
        if self.path != '/__amap' or not self.local_config_request() or self.headers.get('Origin') != 'http://' + HOST:
            return self.send_error(403)
        size = self.headers.get('Content-Length', '')
        if not size.isdecimal() or not 1 <= int(size) <= 512:
            return self.send_error(400)
        raw = self.rfile.read(int(size)).strip()
        try:
            if self.path == '/__amap':
                config = json.loads(raw)
                if not isinstance(config, dict) or not all(isinstance(config.get(k), str) and
                        re.fullmatch(r'[a-zA-Z0-9_-]{16,128}', config[k]) for k in ('key','security')):
                    return self.send_error(400)
                store_private(AMAP_FILE, json.dumps({k:config[k] for k in ('key','security')}).encode())
        except ValueError:
            return self.send_error(400)
        except OSError:
            return self.send_error(500)
        self.send_response(204)
        self.end_headers()

    def amap_request(self):
        # JS API serviceHost. Never include the private security code in responses or logs.
        req = urlsplit(self.path)
        path = req.path[len('/_AMapService'):]
        if (self.headers.get('Host') != HOST or self.headers.get('Sec-Fetch-Site') != 'same-origin'
                or not re.fullmatch(r'/[a-zA-Z0-9_./-]+', path) or '..' in path or '//' in path):
            return self.send_error(403)
        cfg = amap_config()
        args = dict(parse_qsl(req.query, keep_blank_values=True))
        if not cfg or args.get('key') != cfg['key']:
            return self.send_error(403)
        args['jscode'] = cfg['security']
        host = 'webapi.amap.com' if path == '/v4/map/styles' else 'restapi.amap.com'
        conn = HTTPSConnection(host, timeout=12, context=TLS)
        try:
            conn.request('GET', path+'?'+urlencode(args),headers={'Referer':'http://'+HOST+'/'})
            response = conn.getresponse()
            data = response.read()
            if cfg['security'].encode() in data:
                return self.send_error(502)
            self.send_response(response.status)
            self.send_header('Content-Type',response.getheader('Content-Type','application/json'))
            self.send_header('Content-Length',str(len(data)))
            self.end_headers()
            return BytesIO(data)
        except (OSError,HTTPException):
            return self.send_error(502)
        finally:
            conn.close()

    def send_head(self):
        path = urlsplit(self.path).path
        if path == '/__review':
            if self.headers.get('Host') != HOST:
                return self.send_error(403)
            body = Path(__file__).with_name('correction_review.html').read_bytes()
            self.send_response(200)
            self.send_header('Content-Type','text/html; charset=utf-8')
            self.send_header('Content-Length',str(len(body)))
            self.send_header('X-Frame-Options','DENY')
            self.send_header('Referrer-Policy','no-referrer')
            self.end_headers()
            return BytesIO(body)
        if path.startswith('/_AMapService/'):
            return self.amap_request()
        if re.fullmatch(r'/__dem/[0-9]{1,2}/[0-9]{1,5}/[0-9]{1,5}\.webp',path):
            try:
                body = (DEM / path.removeprefix('/__dem/')).read_bytes()
            except FileNotFoundError:
                return self.send_error(404)
            self.send_response(200)
            self.send_header('Content-Type','image/webp')
            self.send_header('Content-Length',str(len(body)))
            self.send_header('Cross-Origin-Resource-Policy','same-origin')
            self.end_headers()
            return BytesIO(body)
        if path == '/__tianditu':
            return self.send_error(404)
        if path.startswith('/__tdt/'):
            if self.headers.get('Host')!=HOST or self.headers.get('Sec-Fetch-Site','same-origin')!='same-origin':
                return self.send_error(403)
            status,mime,body=relay(path,urlsplit(self.path).query,TLS,'http://'+HOST)
            self.send_response(status)
            self.send_header('Content-Type',mime)
            self.send_header('Content-Length',str(len(body)))
            self.send_header('Cross-Origin-Resource-Policy','same-origin')
            self.send_header('X-Content-Type-Options','nosniff')
            self.end_headers()
            return BytesIO(body)
        if path=='/__amap':
            if not self.local_config_request():
                return self.send_error(403)
            try:
                body = amap_config().get('key','').encode()
            except FileNotFoundError:
                body = b''
            self.send_response(200)
            self.send_header('Content-Type', 'text/plain')
            self.send_header('Cross-Origin-Resource-Policy', 'same-origin')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            return BytesIO(body)
        if path not in ('/', '/index.html', '/__revision'):
            del self.headers['If-Modified-Since']
            return super().send_head()
        try:
            version = revision()
            if path == '/__revision':
                body = version.encode()
                mime = 'text/plain'
            else:
                watch = """<script>
(() => {
  const version = '%s';
  let pending = '';
  async function check() {
    try {
      const response = await fetch('/__revision', {cache:'no-store'});
      if (response.ok) {
        const next = await response.text();
        if (next !== version && pending === next) return location.reload();
        pending = next;
      }
    } catch {}
    setTimeout(check, 1500);
  }
  setTimeout(check, 1500);
})();
</script>""" % version
                html = (ROOT / 'index.html').read_text(encoding='utf-8')
                body = html.replace('</body>', watch + '</body>').encode()
                mime = 'text/html; charset=utf-8'
        except FileNotFoundError:
            return self.send_error(503)
        self.send_response(200)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        return BytesIO(body)

    def log_request(self, code='-', size='-'):
        if not self.path.startswith(('/__revision','/__tdt/','/_AMapService','/__dem/','/__amap')):
            super().log_request(code, size)


if __name__ == '__main__':
    inbox = Inbox(ROOT, Path(__file__).resolve().parents[1] / "work/private-corrections")
    handler = partial(Preview, directory=str(ROOT))
    with ThreadingHTTPServer(('127.0.0.1', 8876), handler) as server:
        threading.Thread(target=inbox.outbox.run,daemon=True).start()
        server.serve_forever()

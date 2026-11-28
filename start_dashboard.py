"""Windows/PC only. Serve the dashboard and relay its API to the Pico AP."""
import argparse
import json
import urllib.request
import urllib.error
from pathlib import Path
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit
import webbrowser
import threading

ROOT = Path(__file__).resolve().parent / 'dashboard'
ROUTES = {'GET': {'/api/status', '/api/info'}, 'POST': {'/api/fan', '/api/heater'}}


def make_handler(pico_ip):
    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(ROOT), **kwargs)

        def send_json(self, code, payload):
            self.reply(code, json.dumps(payload).encode())

        def reply(self, code, body):
            self.send_response(code)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def proxy(self, method):
            path = urlsplit(self.path).path
            if path not in ROUTES[method]:
                return self.send_json(404, {'error': 'Unknown API endpoint'})
            body = None
            if method == 'POST':
                # No cross-origin browser commands; local dashboard only.
                origin = self.headers.get('Origin')
                if origin and origin != 'http://127.0.0.1:8000':
                    return self.send_json(403, {'error': 'Open dashboard at http://127.0.0.1:8000'})
                try:
                    length = int(self.headers.get('Content-Length', 0))
                    if not 1 <= length <= 256:
                        raise ValueError()
                    self.connection.settimeout(2)
                    value = json.loads(self.rfile.read(length))
                    if not isinstance(value.get('state'), bool):
                        raise ValueError()
                    body = json.dumps({'state': value['state']}).encode()
                    if path == '/api/heater' and value['state']:
                        return self.send_json(409, {'error': 'Heater locked OFF during setup'})
                except Exception:
                    return self.send_json(400, {'error': 'Expected JSON boolean state'})
            req = urllib.request.Request('http://' + pico_ip + path, data=body,
                                         method=method, headers={'Content-Type': 'application/json'})
            try:
                # Bypass Windows system proxy: this is a local device.
                opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
                with opener.open(req, timeout=2.5) as response:
                    data = response.read(8192)
                    json.loads(data)
                    self.reply(response.status, data)
            except urllib.error.HTTPError as e:
                self.reply(e.code, e.read(8192))
            except Exception as e:
                self.send_json(503, {'error': 'Pico unreachable: ' + str(e)})

        def do_GET(self):
            if urlsplit(self.path).path.startswith('/api/'):
                return self.proxy('GET')
            return super().do_GET()

        def do_POST(self):
            return self.proxy('POST')
    return Handler


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--pico-ip', default='192.168.4.1')
    parser.add_argument('--no-browser', action='store_true')
    args = parser.parse_args()
    import ipaddress
    ip = str(ipaddress.IPv4Address(args.pico_ip))
    server = ThreadingHTTPServer(('127.0.0.1', 8000), make_handler(ip))
    url = 'http://127.0.0.1:8000/#pi-settings'
    print('Dashboard:', url, '\nPico API:', 'http://' + ip + '/api/status', '\nKeep this window open. Ctrl+C to stop.', flush=True)
    if not args.no_browser:
        threading.Timer(0.4, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()

if __name__ == '__main__':
    main()

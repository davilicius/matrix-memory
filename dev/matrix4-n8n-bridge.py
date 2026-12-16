"""Disposable loopback bridge for the single n8n OAuth MCP fixture."""
import hashlib
import json
import os
import re
import secrets
import socket
import sqlite3
import time
import uuid
from contextlib import closing
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

root = Path(os.environ['MATRIX4_BRIDGE_DIR']).resolve(strict=True)
if root.parent.parent != Path('/tmp') or not root.parent.name.startswith('matrix4-oauth-dev.'):
    raise SystemExit('disposable_bridge_dir_required')
db_path = root / 'replay.sqlite'
ttl = 300

def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('duplicate_json_key')
        result[key] = value
    return result

class UnixConnection(HTTPConnection):
    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.connect(str(root / 'backend.sock'))

def log_event(**event):
    # Never log headers, UUIDs, request bodies, nonces, backend responses or tokens.
    with (root / 'events.jsonl').open('a') as stream:
        stream.write(json.dumps(event, sort_keys=True) + '\n')

def connect_db():
    db = sqlite3.connect(db_path, timeout=5, isolation_level=None)
    db.execute('pragma busy_timeout=5000')
    return db

with closing(connect_db()) as db:
    db.execute('create table if not exists requests ('
               'request_id text primary key, nonce text unique not null, '
               'user_id text not null, operation text not null, body_sha256 text not null, '
               'expires_at integer not null, consumed integer not null default 0)')
    db.execute('delete from requests where expires_at < ?', (int(time.time()),))
os.chmod(db_path, 0o600)

class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    def log_message(self, *_):
        pass

    def reply(self, status, body=b'', location=None):
        self.send_response(status)
        if location is not None:
            self.send_header('Location', location)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        if body:
            self.wfile.write(body)

    def do_POST(self):
        if self.path != '/call' and not self.path.startswith('/commit/'):
            self.reply(404); return
        try:
            length = int(self.headers.get('Content-Length', ''))
        except ValueError:
            self.reply(400); return
        if length < 1 or length > 8192:
            self.reply(413); return
        raw = self.rfile.read(length)
        try:
            config = json.loads((root / 'config.json').read_text())
            user = self.headers.get('X-N8n-User', '')
            op = self.headers.get('X-Operation', '')
            entry = config['users'].get(user)
            authorized = (secrets.compare_digest(self.headers.get('X-Bridge-Secret', ''),
                                                 config['secret']) and entry is not None
                          and entry.get('active') is True
                          and op in ('remember', 'search', 'fetch')
                          and str(uuid.UUID(user)) == user
                          and str(uuid.UUID(entry['owner'])) == entry['owner']
                          and re.fullmatch(r'mx4_[A-Za-z0-9_-]{43}', entry['token']) is not None)
        except (OSError, ValueError, TypeError, KeyError, AttributeError):
            authorized = False; entry = None; op = ''
        if not authorized:
            log_event(status=403, label=entry.get('label') if entry else None,
                      operation=op, backend_attempt=False)
            self.reply(403); return
        try:
            arguments = json.loads(raw, object_pairs_hook=unique_object)
            expected = {'remember': {'title', 'content'}, 'search': {'query'}, 'fetch': {'id'}}[op]
            valid = (isinstance(arguments, dict) and set(arguments) == expected
                     and all(isinstance(v, str) and 0 < len(v) <= 1000
                             for v in arguments.values()))
            if op == 'fetch' and valid:
                valid = str(uuid.UUID(arguments['id'])) == arguments['id']
        except (ValueError, TypeError, KeyError):
            valid = False
        if not valid:
            log_event(status=400, label=entry['label'], operation=op, backend_attempt=False)
            self.reply(400); return
        request_id = self.headers.get('X-Bridge-Request-Id', '')
        try:
            stamp, random_part, suffix = request_id.split(':', 2)
            now_ms = int(time.time() * 1000)
            valid_id = (20 <= len(request_id) <= 128 and suffix == user
                        and re.fullmatch(r'[a-z0-9]{8,16}', random_part) is not None
                        and now_ms - ttl * 1000 <= int(stamp) <= now_ms + 2000)
        except (ValueError, TypeError):
            valid_id = False
        if not valid_id:
            log_event(status=408, label=entry['label'], operation=op, backend_attempt=False)
            self.reply(408); return
        body_hash = hashlib.sha256(raw).hexdigest()
        now = int(time.time())
        if self.path == '/call':
            nonce = secrets.token_urlsafe(32)  # Server-side CSPRNG; never client chosen.
            try:
                with closing(connect_db()) as db:
                    db.execute('begin immediate')
                    db.execute('delete from requests where expires_at < ?', (now,))
                    db.execute('insert into requests '
                               '(request_id,nonce,user_id,operation,body_sha256,expires_at) '
                               'values (?,?,?,?,?,?)',
                               (request_id, nonce, user, op, body_hash, now + ttl + 3))
                    db.commit()
            except sqlite3.IntegrityError:
                log_event(status=409, label=entry['label'], operation=op,
                          backend_attempt=False, replay_rejected=True)
                self.reply(409); return
            self.reply(307, location='/commit/' + nonce); return
        nonce = self.path.removeprefix('/commit/')
        if len(nonce) != 43 or any(c not in 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_' for c in nonce):
            self.reply(404); return
        with closing(connect_db()) as db:
            db.execute('begin immediate')
            changed = db.execute('update requests set consumed=1 where nonce=? and '
                                 'request_id=? and user_id=? and operation=? and '
                                 'body_sha256=? and expires_at>=? and consumed=0',
                                 (nonce, request_id, user, op, body_hash, now)).rowcount
            db.commit()
        if changed != 1:
            log_event(status=409, label=entry['label'], operation=op,
                      backend_attempt=False, replay_rejected=True)
            self.reply(409); return
        if op == 'remember':
            arguments = {'event_key': 'dev-' + str(uuid.uuid4()), 'memory_type': 'fact',
                         'title': arguments['title'], 'content': arguments['content'],
                         'source': {'type': 'note', 'title': 'Synthetic fixture'}}
        elif op == 'search':
            arguments = {'query': arguments['query'], 'limit': 10, 'hops': 0}
        call = json.dumps({'operation': op, 'arguments': arguments})
        conn = UnixConnection('localhost', timeout=8)
        try:
            conn.request('POST', '/v1/call', body=call,
                         headers={'Authorization': 'Bearer ' + entry['token'],
                                  'Content-Type': 'application/json'})
            response = conn.getresponse()
            data = response.read(65537)
            status = response.status
            if len(data) > 65536: raise ValueError('oversize_backend_response')
        except Exception:
            log_event(status=503, label=entry['label'], operation=op, backend_attempt=True)
            self.reply(503); return
        finally:
            conn.close()
        log_event(status=status, label=entry['label'], operation=op, backend_attempt=True)
        self.reply(status, data if status == 200 else b'{"error":"operation_failed"}')

ThreadingHTTPServer(('127.0.0.1', 8090), Handler).serve_forever()

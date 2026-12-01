# SPDX-License-Identifier: AGPL-3.0-or-later
"""Store of business cards of the keepers `files` and `web` (Freedom F16d.1, SPEC §3.4c п. 2-5).

THIS FILE IS THE SAME, BYTE FOR BYTE, IN modules/files/home/ AND modules/web/home/ (modules are independent, SPEC §3.4c п. 2.2;
a test compares the two copies). It holds what both keepers share: the SQLite schema, the transaction, the idempotency of
events, ids, links in the format of the core with the rule of the pair, the feed of changes, the card fields that do not depend
on the kind, the limits, and the secret filter of SPEC §3.4b п. 4.2 (a Python twin of co_catalog_secret in
co-agent/web/agent/catalog-extract-lib.php). What differs - locators, versions of a file or a page, names - is in keeper.py.

Rules kept here:
  * one event = one transaction BEGIN IMMEDIATE; the same event_id with the same content gives the same answer and changes
    nothing, with other content `event_conflict` (п. 4.3);
  * an object id is 26 Crockford base32 characters from 128 random bits, issued here, never taken from a client (п. 3.1);
  * an event refused for a secret writes NOTHING: no row, no journal line, no text of it in an error (п. 3.4);
  * links: the pair rule of the secretary - any row between two ends, a rejected one too, blocks a new automatic one (п. 5.3).
"""
from __future__ import annotations

import sys

sys.dont_write_bytecode = True  # this folder is part of the signed module

import contextlib  # noqa: E402
import hashlib  # noqa: E402
import html  # noqa: E402
import json  # noqa: E402
import re  # noqa: E402
import secrets  # noqa: E402
import sqlite3  # noqa: E402
import time  # noqa: E402
import unicodedata  # noqa: E402
import urllib.parse  # noqa: E402
from pathlib import Path  # noqa: E402

CONTRACT = 1
MAX_BATCH = 100               # events in one package (п. 2.4)
MAX_BATCH_BYTES = 512 * 1024  # bytes of one package
MAX_EVENTS = 200_000          # events per keeper
MAX_OBJECTS = 50_000          # objects per keeper
PAGE_MAX = 200
VERSIONS_IN_CARD = 10
PURPOSE_MAX = 300
TYPES = ('discover', 'read', 'use', 'write')
ACTORS = ('agent', 'person', 'tool')
VIAS = ('catalog', 'adapter', 'agent-claim')
LEVELS = {'discover': 1, 'read-fragment': 2, 'read': 3, 'use': 4}
_CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
ID_RE = re.compile(r'[0-9A-HJKMNP-TV-Z]{26}')
ENV_RE = re.compile(r'[a-z0-9][a-z0-9_-]{0,39}')
EVENT_ID_RE = re.compile(r'[0-9a-f]{32}')
TS_RE = re.compile(r'(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?Z')
TOKEN_RE = re.compile(r'[A-Za-z0-9._:-]{1,64}')
CHAT_ADDR = re.compile(r'aiwb://([a-z0-9][a-z0-9_-]{0,39})/co/chat/(CHAT-\d{14}-[A-Z0-9]{4})(?:/msg/(\d{1,9}))?')
LINK_ID = re.compile(r'lnk_[0-9A-HJKMNP-TV-Z]{26}')
FRAGMENT_KEYS = ('pages', 'lines', 'chars', 'sheet', 'range', 'selector')


class Refused(ValueError):
    """An item of a package or a call is refused. str() is ONLY the code - never a path, a URL or a title."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


# --- secret filter (SPEC §3.4b п. 4.2; twin of catalog-extract-lib.php) ---------------------------------------------------
SECRET_PARAMS = frozenset(['token', 'access_token', 'refresh_token', 'id_token', 'client_secret', 'key', 'apikey', 'api_key', 'sig',
                           'signature', 'policy', 'key-pair-id', 'code', 'password', 'pass', 'pwd', 'secret', 'auth', 'session', 'sid',
                           'otp', 'jwt', 'ticket', 'nonce', 'resourcekey'])
_RE_USERINFO = re.compile(r'://[^/\s?#@]+@')
_RE_URL = re.compile(r'https?://[^\s<>"\'`]+', re.I)
_RE_BARE = re.compile(r'(?<![\w@./\-])(?:[a-z0-9\-]+\.)+[a-z]{2,}(?::\d+)?(?:/[^\s?#<>"\']*)?[?#]([^\s<>"\']+)', re.I)
_RE_TOKEN = re.compile(r'\b(?:sk-[A-Za-z0-9_\-]{8,}|gh[po]_[A-Za-z0-9]{8,}|xox[abp]-[A-Za-z0-9\-]{8,}|AKIA[0-9A-Z]{12,}'
                       r'|eyJ[A-Za-z0-9_\-]{5,}\.[A-Za-z0-9_\-]{5,}\.[A-Za-z0-9_\-]{5,})')
_RE_HOOK = re.compile(r'(?:hooks\.slack\.com/services|api\.telegram\.org/bot|discord(?:app)?\.com/api/webhooks|outlook\.office\.com/webhook)', re.I)
_RE_BLOB = re.compile(r'[A-Za-z0-9+/=_\-]{33,}')
_RE_UESC = re.compile(r'\\u([0-9a-fA-F]{4})')


def _uesc(m):
    n = int(m.group(1), 16)
    return '' if 0xD800 <= n <= 0xDFFF else chr(n)


def decode_variants(s: str) -> list:
    """The forms a text can be read in: as it is and decoded again and again (entities, \\uXXXX, percent-encoding) until nothing
    changes, at most three times: "%74oken", "%2574oken" and "&#116;oken" are one and the same word."""
    out, cur = [s], s
    for _ in range(3):
        nxt = urllib.parse.unquote(_RE_UESC.sub(_uesc, html.unescape(cur)))
        if nxt == cur:
            break
        out.append(nxt)
        cur = nxt
    return out


def _params_secret(q: str) -> bool:
    for kv in re.split(r'[&;?#]', q):
        if not kv or '=' not in kv:
            continue
        name = urllib.parse.unquote(kv.split('=', 1)[0]).lower()
        if name in SECRET_PARAMS or name.startswith(('x-amz-', 'x-goog-')):
            return True
    return False


def _secret_plain(s: str):
    if _RE_USERINFO.search(s):
        return 'userinfo'
    for u in _RE_URL.findall(s):
        q = ''
        for sep in ('?', '#'):
            p = u.find(sep)
            if p >= 0:
                q += '&' + u[p + 1:]
        if _params_secret(q):
            return 'url_param'
    for q in _RE_BARE.findall(s):
        if _params_secret('&' + q):
            return 'url_param'
    if _RE_TOKEN.search(s):
        return 'token'
    if _RE_HOOK.search(s):
        return 'webhook'
    for run in _RE_BLOB.findall(s):
        if len(re.findall(r'[0-9]', run)) >= 2 and len(re.findall(r'[A-Za-z]', run)) >= 2 and '//' not in run:
            return 'blob'
    return None


def secret_reason(s: str):
    """A reason code when the text - or any decoded form of it - looks like a secret, else None (SPEC §3.4b п. 4.2)."""
    for v in decode_variants(s):
        r = _secret_plain(v)
        if r:
            return r
    return None


def norm_text(s: str) -> str:
    """SPEC §3.4b п. 3.5: NFC, lower case, every run of white space one space, trimmed."""
    return re.sub(r'\s+', ' ', unicodedata.normalize('NFC', str(s)).lower()).strip()


# --- small helpers ---------------------------------------------------------------------------------------------------------
def new_id() -> str:
    n = secrets.randbits(128)
    return ''.join(_CROCKFORD[(n >> (5 * i)) & 31] for i in range(25, -1, -1))


def now_utc() -> str:
    t = time.time()
    return time.strftime('%Y-%m-%dT%H:%M:%S', time.gmtime(t)) + '.%06dZ' % int((t % 1) * 1e6)


def norm_ts(value, code='bad_time') -> str:
    """UTC time 2026-12-01T10:00:00[.ffffff]Z -> always six fraction digits, so that strings compare as times."""
    m = TS_RE.fullmatch(value) if isinstance(value, str) else None
    if not m:
        raise Refused(code)
    return '%s.%sZ' % (m.group(1), (m.group(2) or '').ljust(6, '0'))


def token(value, code: str, maxlen: int = 64, optional: bool = False):
    if value is None and optional:
        return None
    if not isinstance(value, str) or not TOKEN_RE.fullmatch(value) or len(value) > maxlen:
        raise Refused(code)
    return value


def canonical(obj) -> str:
    return json.dumps(obj, sort_keys=True, separators=(',', ':'), ensure_ascii=False)


def current_keys(rows) -> set:
    """Keys of the current version (SPEC §3.4c п. 3.3): the greatest modified_utc at the source, not the last one received; equal
    times hold both; versions without a time are never current unless nothing has a time - then the last observed."""
    timed = [r for r in rows if r['modified_utc']]
    if timed:
        top = max(r['modified_utc'] for r in timed)
        return {r['version_key'] for r in timed if r['modified_utc'] == top}
    if rows:
        return {max(rows, key=lambda r: r['observed_utc'])['version_key']}
    return set()


class CardStore:
    SCHEMA = """
    CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS objects(
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, identity TEXT NOT NULL, state TEXT NOT NULL, title TEXT NOT NULL DEFAULT '',
        norm_title TEXT NOT NULL DEFAULT '', scope TEXT NOT NULL DEFAULT '', place TEXT NOT NULL DEFAULT '', props TEXT NOT NULL DEFAULT '{}',
        tainted INTEGER NOT NULL DEFAULT 0, first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, created TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS objects_title ON objects(norm_title);
    CREATE TABLE IF NOT EXISTS locators(
        id INTEGER PRIMARY KEY AUTOINCREMENT, obj_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE, type TEXT NOT NULL,
        key TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'active', data TEXT NOT NULL DEFAULT '{}', created TEXT NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS locators_active ON locators(type, key) WHERE state = 'active';
    CREATE UNIQUE INDEX IF NOT EXISTS locators_drive ON locators(key) WHERE type = 'drive';
    CREATE INDEX IF NOT EXISTS locators_obj ON locators(obj_id);
    CREATE TABLE IF NOT EXISTS versions(
        obj_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE, version_key TEXT NOT NULL, strength TEXT NOT NULL,
        modified_utc TEXT, observed_utc TEXT NOT NULL, data TEXT NOT NULL DEFAULT '{}', PRIMARY KEY(obj_id, version_key));
    CREATE TABLE IF NOT EXISTS events(
        seq INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE, digest TEXT NOT NULL, type TEXT NOT NULL,
        obj_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE, version_key TEXT, observed_utc TEXT NOT NULL, tool TEXT NOT NULL,
        tool_version TEXT NOT NULL, actor TEXT NOT NULL, via TEXT NOT NULL, job_id TEXT, chat TEXT, message TEXT, fragment TEXT,
        purpose TEXT, flags TEXT NOT NULL DEFAULT '[]', response TEXT NOT NULL, at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS events_obj ON events(obj_id);
    CREATE TABLE IF NOT EXISTS page_aliases(
        obj_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE, kind TEXT NOT NULL, norm_url TEXT NOT NULL, observed_utc TEXT NOT NULL,
        PRIMARY KEY(obj_id, kind, norm_url));
    CREATE TABLE IF NOT EXISTS links(
        id TEXT PRIMARY KEY, from_addr TEXT NOT NULL, to_addr TEXT NOT NULL, from_end TEXT NOT NULL, to_end TEXT NOT NULL, type TEXT NOT NULL,
        base TEXT NOT NULL, by_who TEXT NOT NULL, rule TEXT, state TEXT NOT NULL DEFAULT 'proposed', rev INTEGER NOT NULL DEFAULT 1,
        at TEXT NOT NULL, w REAL NOT NULL DEFAULT 0.5, deleted INTEGER NOT NULL DEFAULT 0, change_seq INTEGER NOT NULL, updated TEXT NOT NULL,
        UNIQUE(from_addr, to_addr, type));
    CREATE INDEX IF NOT EXISTS links_from ON links(from_end);
    CREATE INDEX IF NOT EXISTS links_to ON links(to_end);
    CREATE INDEX IF NOT EXISTS links_seq ON links(change_seq);
    CREATE TABLE IF NOT EXISTS errors(code TEXT PRIMARY KEY, n INTEGER NOT NULL, last_utc TEXT NOT NULL);
    """

    def __init__(self, root, env: str, module: str, kind: str, limits: dict | None = None):
        if not ENV_RE.fullmatch(env or ''):
            raise Refused('not_bound')
        self.root, self.env, self.module, self.kind = Path(root), env, module, kind
        self.limits = {'batch': MAX_BATCH, 'bytes': MAX_BATCH_BYTES, 'events': MAX_EVENTS, 'objects': MAX_OBJECTS, **(limits or {})}
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.db = sqlite3.connect(str(self.root / 'cards.sqlite3'), timeout=10, isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.db.execute('PRAGMA busy_timeout=10000')
        self.db.execute('PRAGMA foreign_keys=ON')
        self.db.execute('PRAGMA journal_mode=DELETE')
        self.db.execute('PRAGMA secure_delete=ON')   # forget really erases: freed pages are zeroed
        self.db.executescript(self.SCHEMA)
        self.db.execute("INSERT OR IGNORE INTO meta(k, v) VALUES('env', ?)", (env,))
        if self.db.execute("SELECT v FROM meta WHERE k='env'").fetchone()[0] != env:
            self.db.close()
            raise Refused('bad_binding')  # this file belongs to another environment

    def close(self):
        self.db.close()

    @contextlib.contextmanager
    def tx(self):
        self.db.execute('BEGIN IMMEDIATE')
        try:
            yield self.db
            self.db.execute('COMMIT')
        except BaseException:
            if self.db.in_transaction:
                self.db.execute('ROLLBACK')
            raise

    # --- addresses -----------------------------------------------------------------------------------------------------------
    def addr(self, obj_id: str) -> str:
        return f'aiwb://{self.env}/{self.module}/{self.kind}/{obj_id}'

    def parse_addr(self, addr, code='bad_addr') -> tuple:
        """-> (object id, version key or None) of an address of THIS keeper in THIS environment, else Refused."""
        m = re.fullmatch(r'aiwb://([a-z0-9][a-z0-9_-]{0,39})/([a-z0-9-]+)/([a-z0-9-]+)/([0-9A-Z]{26})(?:@([A-Za-z0-9:._-]{1,120}))?',
                         addr if isinstance(addr, str) else '')
        if not m or m.group(1) != self.env or m.group(2) != self.module or m.group(3) != self.kind or not ID_RE.fullmatch(m.group(4)):
            raise Refused(code)
        return m.group(4), m.group(5)

    def chat_ref(self, addr, code='bad_chat'):
        m = CHAT_ADDR.fullmatch(addr if isinstance(addr, str) else '')
        if not m or m.group(1) != self.env:
            raise Refused(code)
        return addr

    # --- the envelope of an event (п. 4.2) -----------------------------------------------------------------------------------
    def check_event(self, raw, forced: dict | None = None) -> dict:
        """The part of an event that does not depend on the kind. Returns a clean dict, or raises Refused(code)."""
        if not isinstance(raw, dict):
            raise Refused('bad_event')
        raw = {**raw, **(forced or {})}
        if raw.get('contract') != CONTRACT:
            raise Refused('bad_contract')
        eid = raw.get('event_id')
        if not isinstance(eid, str) or not EVENT_ID_RE.fullmatch(eid):
            raise Refused('bad_event_id')
        etype = raw.get('type')
        if etype not in TYPES:
            raise Refused('bad_type')
        via = raw.get('via', 'adapter')
        actor = raw.get('actor')
        if via not in VIAS or actor not in ACTORS:
            raise Refused('bad_event')
        if via == 'catalog' and etype != 'discover':
            raise Refused('bad_event')   # the register of mentions only discovers (п. 4.3)
        ev = {'event_id': eid, 'type': etype, 'via': via, 'actor': actor, 'observed_utc': norm_ts(raw.get('observed_utc')),
              'tool': token(raw.get('tool'), 'bad_tool'), 'tool_version': token(raw.get('tool_version'), 'bad_tool', 32),
              'job_id': token(raw.get('job_id'), 'bad_job', 64, optional=True), 'chat': None, 'message': None, 'fragment': None,
              'purpose': None}
        for f in ('chat', 'message'):
            if raw.get(f) is not None:
                ev[f] = self.chat_ref(raw[f], 'bad_' + f)
        if raw.get('purpose') is not None:
            if etype != 'use' or not isinstance(raw['purpose'], str) or len(raw['purpose']) > PURPOSE_MAX:
                raise Refused('bad_purpose')
            if secret_reason(raw['purpose']):
                raise Refused('refused_secret')
            ev['purpose'] = raw['purpose']
        if etype == 'use' and not (ev['chat'] or ev['message']):
            raise Refused('use_needs_chat')
        if raw.get('fragment') is not None:
            ev['fragment'] = self._fragment(raw['fragment'])
        if raw.get('gone') is not None:
            if raw['gone'] is not True or etype != 'discover':
                raise Refused('bad_event')
            ev['gone'] = True
        return ev

    @staticmethod
    def _fragment(f):
        """Typed fragment: pages / lines / chars [a, b]; sheet (+ range "A1:C9"); selector."""
        def span(v):
            return isinstance(v, list) and len(v) == 2 and all(type(n) is int and 0 <= n < 10**9 for n in v) and v[0] <= v[1]

        def text(v, n=200):
            return isinstance(v, str) and 0 < len(v) <= n
        if not isinstance(f, dict) or not f or set(f) - set(FRAGMENT_KEYS):
            raise Refused('bad_fragment')
        for k, v in f.items():
            ok = span(v) if k in ('pages', 'lines', 'chars') else text(v, 60 if k == 'range' else 200)
            if not ok or (k == 'range' and 'sheet' not in f):
                raise Refused('bad_fragment')
        if secret_reason(canonical(f)):
            raise Refused('refused_secret')
        return f

    # --- observe: idempotent events, one transaction each (п. 4.3) --------------------------------------------------------------
    def observe(self, events, process, forced: dict | None = None) -> list:
        """Package of 1..batch events -> [{i, ok, addr?, version?, code?}]. process(store, ev, raw) runs INSIDE the transaction
        of the item and returns {'obj': id, 'version': key|None, 'flags': [...], plus keeper notes}; it raises Refused for the
        item. An error of an item is only its code. Nothing of a refused item is written."""
        if not isinstance(events, list) or not 1 <= len(events) <= self.limits['batch']:
            raise Refused('bad_batch')
        if len(canonical(events).encode('utf-8')) > self.limits['bytes']:
            raise Refused('batch_too_big')
        return [self._one(i, raw, process, forced) for i, raw in enumerate(events)]

    def _one(self, i: int, raw, process, forced) -> dict:
        try:
            ev = self.check_event(raw, forced)
            digest = hashlib.sha256(canonical({**raw, **(forced or {})}).encode('utf-8')).hexdigest()
            with self.tx():
                prior = self.db.execute('SELECT digest, response FROM events WHERE event_id=?', (ev['event_id'],)).fetchone()
                if prior:
                    if prior['digest'] != digest:
                        raise Refused('event_conflict')
                    return {'i': i, **json.loads(prior['response'])}
                if self.db.execute('SELECT COUNT(*) FROM events').fetchone()[0] >= self.limits['events']:
                    raise Refused('history_full')
                res = process(self, ev, raw)
                resp = {'ok': True, 'addr': self.addr(res['obj'])}
                if res.get('version'):
                    resp['version'] = res['version']
                for k in ('identity', 'link', 'flags', 'possibly_same'):
                    if res.get(k):
                        resp[k] = res[k]
                self.db.execute(
                    'INSERT INTO events(event_id, digest, type, obj_id, version_key, observed_utc, tool, tool_version, actor, via, job_id,'
                    ' chat, message, fragment, purpose, flags, response, at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
                    (ev['event_id'], digest, ev['type'], res['obj'], res.get('version'), ev['observed_utc'], ev['tool'], ev['tool_version'],
                     ev['actor'], ev['via'], ev['job_id'], ev['chat'], ev['message'],
                     canonical(ev['fragment']) if ev['fragment'] else None, ev['purpose'], json.dumps(res.get('flags') or []),
                     json.dumps(resp), now_utc()))
                self.db.execute('UPDATE objects SET last_seen=MAX(last_seen, ?), first_seen=MIN(first_seen, ?) WHERE id=?',
                                (ev['observed_utc'], ev['observed_utc'], res['obj']))
                return {'i': i, **resp}
        except Refused as exc:
            self.count_error(exc.code)
            return {'i': i, 'ok': False, 'code': exc.code}
        except sqlite3.Error:
            self.count_error('db_error')
            return {'i': i, 'ok': False, 'code': 'db_error'}
        except (TypeError, KeyError, AttributeError, ValueError, OverflowError):
            self.count_error('bad_event')
            return {'i': i, 'ok': False, 'code': 'bad_event'}

    def count_error(self, code: str):
        try:
            self.db.execute('INSERT INTO errors(code, n, last_utc) VALUES(?,1,?) ON CONFLICT(code) DO UPDATE SET n=n+1, last_utc=excluded.last_utc',
                            (code, now_utc()))
        except sqlite3.Error:
            pass

    def new_object(self, kind: str, identity: str, state: str, observed: str, **fields) -> str:
        if self.db.execute('SELECT COUNT(*) FROM objects').fetchone()[0] >= self.limits['objects']:
            raise Refused('history_full')
        oid = new_id()
        self.db.execute(
            'INSERT INTO objects(id, kind, identity, state, title, norm_title, scope, place, props, tainted, first_seen, last_seen, created)'
            ' VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
            (oid, kind, identity, state, fields.get('title', ''), norm_text(fields.get('title', '')), fields.get('scope', ''),
             fields.get('place', ''), json.dumps(fields.get('props') or {}), 1 if fields.get('tainted') else 0, observed, observed, now_utc()))
        return oid

    def add_version(self, obj_id: str, key: str, strength: str, modified, observed: str, data: dict):
        self.db.execute('INSERT OR IGNORE INTO versions(obj_id, version_key, strength, modified_utc, observed_utc, data) VALUES(?,?,?,?,?,?)',
                        (obj_id, key, strength, modified, observed, json.dumps(data, sort_keys=True)))

    def versions(self, obj_id: str) -> list:
        return self.db.execute('SELECT * FROM versions WHERE obj_id=?', (obj_id,)).fetchall()

    # --- links (п. 5.3) ----------------------------------------------------------------------------------------------------------
    def _next_seq(self) -> int:
        return (self.db.execute('SELECT COALESCE(MAX(change_seq), 0) FROM links').fetchone()[0] or 0) + 1

    @staticmethod
    def _end(addr: str) -> str:
        return addr.split('@', 1)[0]

    def put_link(self, frm: str, to: str, type_: str, base: str, by: str, rule: str, state: str = 'proposed', w: float = 0.5) -> str:
        """Inside a write transaction. -> 'created' | 'exists' (a live row between the ends) | 'blocked' (a rejected row between them).
        The pair rule of the secretary: ANY row between the two ends, in any direction and of any type, blocks a new automatic link."""
        fe, te = self._end(frm), self._end(to)
        row = self.db.execute('SELECT state FROM links WHERE deleted=0 AND ((from_end=? AND to_end=?) OR (from_end=? AND to_end=?))'
                              ' ORDER BY (state=\'rejected\') DESC LIMIT 1', (fe, te, te, fe)).fetchone()
        if row:
            return 'blocked' if row['state'] == 'rejected' else 'exists'
        now = now_utc()
        self.db.execute('INSERT INTO links(id, from_addr, to_addr, from_end, to_end, type, base, by_who, rule, state, rev, at, w, deleted,'
                        ' change_seq, updated) VALUES(?,?,?,?,?,?,?,?,?,?,1,?,?,0,?,?)',
                        ('lnk_' + new_id(), frm, to, fe, te, type_, base, by, rule, state, now, w, self._next_seq(), now))
        return 'created'

    def link_state(self, link_id, state, by: str = 'person') -> dict:
        """The person's confirmation or rejection (the page of the module); an agent has no way here (п. 5.3)."""
        if not isinstance(link_id, str) or not LINK_ID.fullmatch(link_id) or state not in ('confirmed', 'rejected'):
            raise Refused('bad_request')
        with self.tx():
            r = self.db.execute('SELECT * FROM links WHERE id=? AND deleted=0', (link_id,)).fetchone()
            if not r:
                raise Refused('not_found')
            self.db.execute('UPDATE links SET state=?, w=?, by_who=?, rev=rev+1, change_seq=?, updated=? WHERE id=?',
                            (state, 1.0 if state == 'confirmed' else 0.0, 'person:' + by, self._next_seq(), now_utc(), link_id))
        return {'ok': True, 'id': link_id, 'state': state}

    @staticmethod
    def _link_view(r) -> dict:
        return {'id': r['id'], 'from': r['from_addr'], 'to': r['to_addr'], 'type': r['type'], 'base': r['base'], 'by': r['by_who'],
                'rule': r['rule'], 'state': r['state'], 'rev': r['rev'], 'at': r['at'], 'w': r['w'], 'deleted': bool(r['deleted'])}

    def _link_addr(self, addr):
        """An address links may be asked about: an object of this keeper, or a chat / message of this environment."""
        addr = addr if isinstance(addr, str) else ''
        m = CHAT_ADDR.fullmatch(addr)
        if m and m.group(1) == self.env:
            return addr, bool(m.group(3) is None)
        self.parse_addr(addr)
        return addr, False

    def links(self, addr, direction='both', limit=200, live=False, before=None) -> dict:
        """obj_links in the format of the core (as concierge-mail objlinks.links): newest first by change_seq, rejected ones
        included unless live (then left out BEFORE the limit), more = the page is cut, cursor = change_seq of the last row."""
        addr, is_chat = self._link_addr(addr)
        end = self._end(addr)
        if direction not in ('out', 'in', 'both'):
            raise Refused('bad_dir')
        limit = max(1, min(int(limit or PAGE_MAX), PAGE_MAX))
        where = ' AND deleted=0' + (" AND state<>'rejected'" if live else '')
        args = ()
        if before is not None:
            where += ' AND change_seq<?'
            args = (max(0, int(before)),)
        rows = []
        for d, col in (('out', 'from_end'), ('in', 'to_end')):
            if direction not in (d, 'both'):
                continue
            cond, val = (f'({col}=? OR {col} LIKE ?)', (end, end + '/msg/%')) if is_chat and d == 'in' else (f'{col}=?', (end,))
            rows += [dict(self._link_view(r), dir=d, seq=r['change_seq']) for r in self.db.execute(
                f'SELECT * FROM links WHERE {cond}{where} ORDER BY change_seq DESC LIMIT ?', val + args + (limit + 1,))]
        rows.sort(key=lambda r: r['seq'], reverse=True)
        more = len(rows) > limit
        rows = rows[:limit]
        return {'addr': addr, 'links': rows, 'more': more, 'cursor': rows[-1]['seq'] if rows else None}

    def changes(self, since=0, limit=200) -> dict:
        """obj_changes: links with change_seq > since in commit order; a deleted one is {id, deleted, seq} without its ends."""
        since = max(0, int(since or 0))
        limit = max(1, min(int(limit or PAGE_MAX), PAGE_MAX))
        out = []
        for r in self.db.execute('SELECT * FROM links WHERE change_seq > ? ORDER BY change_seq LIMIT ?', (since, limit)):
            out.append({'id': r['id'], 'deleted': True, 'seq': r['change_seq']} if r['deleted'] else dict(self._link_view(r), seq=r['change_seq']))
        return {'links': out, 'cursor': out[-1]['seq'] if out else since, 'more': len(out) == limit}

    # --- the card (п. 5.1) ---------------------------------------------------------------------------------------------------------
    def card(self, addr, extra=None) -> dict:
        oid, at_ver = self.parse_addr(addr)
        o = self.db.execute('SELECT * FROM objects WHERE id=?', (oid,)).fetchone()
        if not o:
            raise Refused('not_found')
        vers = self.versions(oid)
        cur = current_keys(vers)
        shown = sorted(vers, key=lambda r: (r['modified_utc'] or '', r['observed_utc']), reverse=True)[:VERSIONS_IN_CARD]
        hist = {t: 0 for t in TYPES}
        best_known = best_unknown = 0
        for e in self.db.execute('SELECT type, version_key, fragment FROM events WHERE obj_id=?', (oid,)):
            hist[e['type']] += 1
            lvl = 1 if e['type'] == 'discover' else 4 if e['type'] == 'use' else 3 if e['type'] in ('read', 'write') else 0
            if e['type'] == 'read' and e['fragment']:
                lvl = 2
            if e['version_key'] is None and e['type'] != 'discover':
                best_unknown = max(best_unknown, lvl)
            elif e['type'] == 'discover' or e['version_key'] in cur:
                best_known = max(best_known, lvl)
        names = {v: k for k, v in LEVELS.items()}
        card = {'addr': self.addr(oid), 'kind': f'{self.module}.{self.kind}', 'fn': o['title'] or oid, 'status': 'live', 'level': 4,
                'title': o['title'], 'identity': o['identity'], 'state': o['state'], 'place': o['place'],
                'versions': [{'key': v['version_key'], 'strength': v['strength'], 'modified_utc': v['modified_utc'],
                              'observed_utc': v['observed_utc'], 'current': v['version_key'] in cur} for v in shown],
                'version_known': bool(vers),
                'familiarity': {'level': names.get(best_known, 'none'),
                                'unversioned': names.get(best_unknown) if best_unknown else None},
                'history': hist, 'first_seen': o['first_seen'], 'last_seen': o['last_seen'], 'tainted': bool(o['tainted']),
                'untrusted': True}
        if at_ver:   # the address of a link end (object@version_key): the card says which version the end meant
            card['addr'] = f'{self.addr(oid)}@{at_ver}'
            card['at_version'] = {'key': at_ver, 'known': any(v['version_key'] == at_ver for v in vers), 'current': at_ver in cur}
        card.update(extra or {})
        return card

    def status(self) -> dict:
        """Counters, limits and error codes - never a path, a URL or a title."""
        q = lambda sql: self.db.execute(sql).fetchone()[0]  # noqa: E731
        return {'bound': True, 'objects': q('SELECT COUNT(*) FROM objects'), 'events': q('SELECT COUNT(*) FROM events'),
                'versions': q('SELECT COUNT(*) FROM versions'), 'links': q('SELECT COUNT(*) FROM links WHERE deleted=0'),
                'limits': {'batch': self.limits['batch'], 'bytes': self.limits['bytes'], 'events': self.limits['events'],
                           'objects': self.limits['objects']},
                'errors': {r['code']: {'n': r['n'], 'last': r['last_utc']} for r in self.db.execute('SELECT * FROM errors')}}

    def recent(self, limit=20) -> list:
        return [{'addr': self.addr(r['id']), 'title': r['title'], 'state': r['state'], 'last_seen': r['last_seen']}
                for r in self.db.execute('SELECT id, title, state, last_seen FROM objects ORDER BY last_seen DESC LIMIT ?', (max(1, min(limit, 50)),))]

    def forget(self, addr) -> dict:
        """Operation of the hub CLI (п. 7): the object, its locators, versions, events, aliases and links are deleted; a link stays
        only as a tombstone {id, deleted, seq} in the feed, without ends."""
        oid, _ = self.parse_addr(addr)
        end = self.addr(oid)
        with self.tx():
            if not self.db.execute('SELECT 1 FROM objects WHERE id=?', (oid,)).fetchone():
                raise Refused('not_found')
            n = 0
            for r in self.db.execute('SELECT id FROM links WHERE deleted=0 AND (from_end=? OR to_end=?)', (end, end)).fetchall():
                self.db.execute("UPDATE links SET deleted=1, from_addr=?, to_addr=?, from_end=?, to_end=?, rev=rev+1, change_seq=?, updated=? WHERE id=?",
                                ('aiwb://-/deleted/' + r['id'], 'aiwb://-/deleted/' + r['id'], '', '', self._next_seq(), now_utc(), r['id']))
                n += 1
            self.db.execute('DELETE FROM objects WHERE id=?', (oid,))   # locators, versions, events, aliases go with it (ON DELETE CASCADE)
        return {'ok': True, 'forgotten': oid, 'links': n}

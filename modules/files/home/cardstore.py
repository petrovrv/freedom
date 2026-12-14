# SPDX-License-Identifier: AGPL-3.0-or-later
"""Store of business cards of the keepers `files` and `web` (Freedom F16d.1, SPEC §3.4c п. 2-5).

THIS FILE IS THE SAME, BYTE FOR BYTE, IN modules/files/home/ AND modules/web/home/ (modules are independent, SPEC §3.4c п. 2.2;
a test compares the two copies). It holds what both keepers share: the SQLite schema (objects, versions, events, links), the
transaction, the idempotency of events, ids, links in the format of the core with the pair rule, the change feed, the fields of the
card that do not depend on the kind, the limits and the filter of free text for secrets (SPEC §3.4b п. 4.2). What differs - the
locators of a file, the pages and their URL filter, names, versions - is in keeper.py (it adds its own tables with `extra_schema`).

Rules kept here:
  * one event = one transaction BEGIN IMMEDIATE; the same event_id with the same payload hash gives the same answer and changes
    nothing, with another payload `event_conflict`; a refused event is not written at all (п. 4.4);
  * an object id is 26 Crockford base32 characters from 128 random bits, issued here (п. 3.1);
  * origin comes from the CALL PATH (`agent` | `page` | `cli`), never from the fields of the event: actor, via and job_id of the event
    are only stored as claimed_* (п. 4.2);
  * links: `UNIQUE(end_a, end_b, base)` over the unordered pair of ends (the pair rule of the secretary, п. 5.3);
  * an item of an answer carries only a code from a closed list and the item number - never a path, a URL or a name (п. 4.6).
"""
from __future__ import annotations
import aiwb_objaddr
import link_decay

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
MAX_BATCH = 100               # events in one package (п. 2.5)
MAX_BATCH_CHARS = 65_536      # characters of the `events` / `items` string (the relay counts characters)
MAX_EVENTS = 200_000          # events per keeper
MAX_OBJECTS = 50_000          # objects per keeper
PAGE_MAX = 200
VERSIONS_IN_CARD = 10
PURPOSE_MAX = 300
ERROR_DAYS = 7
TYPES = ('discover', 'read', 'use', 'write')
INTERNAL_TYPES = ('bind',)    # written only by catalog_bind of the keeper itself: not history, not familiarity, no state, no last_seen
ERRORS_KEPT = 2000           # rows of the error log (an agent cannot flood it)
LEVELS = {'discover': 1, 'read-fragment': 2, 'read': 3, 'use': 4}
# the closed list of codes of an item (п. 4.6); everything else a caller can do wrong is `bad_event`
CODES = ('excluded', 'bad_event', 'bad_locator', 'refused_secret', 'event_conflict', 'history_full', 'skipped_ambiguous', 'skipped_unknown',
         'skipped_generic', 'skipped_partial', 'skipped_hook', 'skipped_truncated')
_CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
ID_RE = re.compile(r'[0-9A-HJKMNP-TV-Z]{26}')
ENV_RE = re.compile(r'[a-z0-9][a-z0-9_-]{0,39}')
EVENT_ID_RE = re.compile(r'[0-9a-f]{32}')
TS_RE = re.compile(r'(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?Z')
TOKEN_RE = re.compile(r'[A-Za-z0-9._:-]{1,64}')
CHAT_RE = re.compile(r'aiwb://([a-z0-9][a-z0-9_-]{0,39})/co/chat/(CHAT-\d{14}-[A-Z0-9]{4})(?:/msg/(0|[1-9]\d{0,8}))?')
LINK_ID = re.compile(r'lnk_[0-9A-HJKMNP-TV-Z]{26}')
FRAGMENT_KEYS = ('pages', 'lines', 'chars', 'sheet', 'range', 'selector')


class Refused(ValueError):
    """A call or an item is refused. str() is ONLY the code - never a path, a URL or a name."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


# --- filter of free text (titles, purposes; SPEC §3.4b п. 4.2, twin of co_catalog_secret) -----------------------------------------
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
    changes, at most three times."""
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


def token_like(s: str, blob=_RE_BLOB):
    """The string patterns of secrets that need no URL structure: userinfo, sk-/ghp_/xox/AKIA/JWT, webhooks, long base64/hex (the run pattern `blob`)."""
    if _RE_USERINFO.search(s):
        return 'userinfo'
    if _RE_TOKEN.search(s):
        return 'token'
    if _RE_HOOK.search(s):
        return 'webhook'
    for run in blob.findall(s):
        if len(re.findall(r'[0-9]', run)) >= 2 and len(re.findall(r'[A-Za-z]', run)) >= 2 and '//' not in run:
            return 'blob'
    return None


def _secret_plain(s: str):
    r = token_like(s)
    if r:
        return r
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
    return None


def secret_reason(s: str):
    """A reason code when the text - or any decoded form of it - looks like a secret, else None (SPEC §3.4b п. 4.2)."""
    for v in decode_variants(s):
        r = _secret_plain(v)
        if r:
            return r
    return None


def clean_title(title: str) -> str:
    """A name or title that the filter of free text recognizes as a secret is not stored and not returned: it becomes neutral (`файл .pdf`: the
    extension only; no extension: `файл`). Used on the way in (set_title, new_object) and on the way out (card, recent)."""
    title = title or ''
    if not title or not secret_reason(title):
        return title
    ext = re.search(r'\.[A-Za-z0-9]{1,8}$', title)
    return 'файл ' + ext.group(0).lower() if ext and not secret_reason(ext.group(0)) else 'файл'


def norm_text(s: str) -> str:
    """SPEC §3.4b п. 3.5: NFC, lower case, every run of white space one space, trimmed."""
    return re.sub(r'\s+', ' ', unicodedata.normalize('NFC', str(s)).lower()).strip()


# --- small helpers ---------------------------------------------------------------------------------------------------------------
def new_id() -> str:
    n = secrets.randbits(128)
    return ''.join(_CROCKFORD[(n >> (5 * i)) & 31] for i in range(25, -1, -1))


def now_utc() -> str:
    t = time.time()
    return time.strftime('%Y-%m-%dT%H:%M:%S', time.gmtime(t)) + '.%06dZ' % int((t % 1) * 1e6)


def norm_ts(value, code='bad_event') -> str:
    """UTC time 2026-12-01T10:00:00[.ffffff]Z -> always six fraction digits, so that strings compare as times."""
    m = TS_RE.fullmatch(value) if isinstance(value, str) else None
    if not m:
        raise Refused(code)
    return '%s.%sZ' % (m.group(1), (m.group(2) or '').ljust(6, '0'))


def token(value, maxlen: int = 64, optional: bool = False):
    if value is None and optional:
        return None
    if not isinstance(value, str) or not TOKEN_RE.fullmatch(value) or len(value) > maxlen:
        raise Refused('bad_event')
    return value


def canonical(obj) -> str:
    return json.dumps(obj, sort_keys=True, separators=(',', ':'), ensure_ascii=False)


def current_keys(rows) -> set:
    """Keys of the current version (SPEC §3.4c п. 3.4): of the versions that were seen in a full-state event (read, write, discover
    with a version) the one with the greatest observed_utc (the future is cut to the receipt time when the event is stored); equal
    time: the greater modified_utc; equal again: both are current. A late delivery of an old event does not roll it back."""
    seen = [r for r in rows if r['observed_utc']]
    if not seen:
        return set()
    def rank(r):   # the source's own time: modified_utc (Drive), else mtime_utc (a local file) / fetched_utc (a page)
        return (r['observed_utc'], r['modified_utc'] or r['mtime_utc'] or '',
                r['mtime_ns'] if 'mtime_ns' in r.keys() and r['mtime_ns'] is not None and not r['modified_utc'] else -(2**63))
    top = max(rank(r) for r in seen)
    return {r['version_key'] for r in seen if rank(r) == top}


BASE_SCHEMA = """
CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS objects(
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', title_src TEXT NOT NULL DEFAULT '', norm_title TEXT NOT NULL DEFAULT '',
    identity TEXT NOT NULL, state TEXT NOT NULL, state_at TEXT NOT NULL DEFAULT '', partial INTEGER NOT NULL DEFAULT 0, scope TEXT NOT NULL DEFAULT '',
    first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, current_version TEXT, rev INTEGER NOT NULL DEFAULT 1);
CREATE INDEX IF NOT EXISTS objects_title ON objects(norm_title);
CREATE TABLE IF NOT EXISTS versions(
    object_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE, version_key TEXT NOT NULL, strength TEXT NOT NULL,
    size INTEGER, mtime_utc TEXT, mtime_ns INTEGER, sha256 TEXT, md5 TEXT, revision TEXT, modified_utc TEXT, observed_utc TEXT,
    truncated INTEGER, chars INTEGER, repr TEXT, etag TEXT, last_modified TEXT, PRIMARY KEY(object_id, version_key));
CREATE TABLE IF NOT EXISTS events(
    event_id TEXT PRIMARY KEY, payload_sha256 TEXT NOT NULL, object_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
    type TEXT NOT NULL, path TEXT NOT NULL, claimed_actor TEXT, claimed_via TEXT, claimed_job TEXT, observed_utc TEXT NOT NULL,
    received_utc TEXT NOT NULL, version_key TEXT, fragment_json TEXT, purpose TEXT, target TEXT, result_json TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS events_obj ON events(object_id);
CREATE TABLE IF NOT EXISTS links(
    id TEXT PRIMARY KEY, end_a TEXT NOT NULL, end_b TEXT NOT NULL, from_addr TEXT NOT NULL, to_addr TEXT NOT NULL, type TEXT NOT NULL,
    base TEXT NOT NULL, by_who TEXT NOT NULL, rule TEXT, state TEXT NOT NULL DEFAULT 'proposed', stale INTEGER NOT NULL DEFAULT 0,
    version_key TEXT, rev INTEGER NOT NULL DEFAULT 1, at TEXT NOT NULL, w REAL NOT NULL DEFAULT 0.5, deleted INTEGER NOT NULL DEFAULT 0,
    change_seq INTEGER NOT NULL, UNIQUE(end_a, end_b, base));
CREATE INDEX IF NOT EXISTS links_from ON links(from_addr);
CREATE INDEX IF NOT EXISTS links_to ON links(to_addr);
CREATE INDEX IF NOT EXISTS links_seq ON links(change_seq);
CREATE TABLE IF NOT EXISTS descriptions(
    id TEXT PRIMARY KEY, object_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
    rev INTEGER NOT NULL, payload_sha256 TEXT NOT NULL, text TEXT NOT NULL, language TEXT NOT NULL,
    topics_json TEXT NOT NULL, coverage TEXT NOT NULL, fragment_json TEXT,
    version_key TEXT, effective_version_key TEXT, version_json TEXT,
    source TEXT NOT NULL, author TEXT NOT NULL, at TEXT NOT NULL, UNIQUE(object_id, rev));
CREATE INDEX IF NOT EXISTS descriptions_object ON descriptions(object_id, rev);
CREATE TABLE IF NOT EXISTS errors(id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL, at TEXT NOT NULL);
"""


class CardStore:
    def __init__(self, root, env: str, module: str, kind: str, extra_schema: str = '', limits: dict | None = None):
        if not ENV_RE.fullmatch(env or ''):
            raise Refused('bad_binding')
        self.root, self.env, self.module, self.kind = Path(root), env, module, kind
        self.limits = {'batch': MAX_BATCH, 'chars': MAX_BATCH_CHARS, 'events': MAX_EVENTS, 'objects': MAX_OBJECTS, **(limits or {})}
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.db = sqlite3.connect(str(self.root / 'cards.sqlite3'), timeout=10, isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.db.execute('PRAGMA busy_timeout=10000')
        self.db.execute('PRAGMA foreign_keys=ON')
        self.db.execute('PRAGMA journal_mode=DELETE')
        self.db.execute('PRAGMA secure_delete=ON')   # forget really erases: freed pages are zeroed
        self.db.executescript(BASE_SCHEMA + extra_schema)
        self.db.execute("INSERT OR IGNORE INTO meta(k, v) VALUES('env', ?)", (env,))
        if self.db.execute("SELECT v FROM meta WHERE k='env'").fetchone()[0] != env:
            self.db.close()
            raise Refused('bad_binding')  # this file belongs to another environment

        self.db.create_function('decay_w', 4, lambda p,s,at,state: link_decay.values({'p0':p,'stability':s,'at':at,'state':state}, time.time())[3])
        # Additive migration under the same writer lock used for observations.
        with self.tx():
            link_decay.migrate(self.db)
            day = now_utc()[:10]
            swept = self.db.execute("SELECT v FROM meta WHERE k='link_decay_day'").fetchone()
            if int(now_utc()[11:13]) < 7 and (not swept or swept[0] < day):
                link_decay.sweep(self.db, time.time(), self._next_seq)
                self.db.execute("INSERT OR REPLACE INTO meta(k,v) VALUES('link_decay_day',?)", (day,))
            if 'mtime_ns' not in {r['name'] for r in self.db.execute('PRAGMA table_info(versions)')}:
                self.db.execute('ALTER TABLE versions ADD COLUMN mtime_ns INTEGER')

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

    # --- addresses (canonical form only, §3.4a п. 1.3a) ---------------------------------------------------------------------------------
    @staticmethod
    def normal_addr(addr):
        try:
            return aiwb_objaddr.normalize(addr)
        except (ValueError, TypeError):
            raise Refused('not_found') from None

    def addr(self, obj_id: str) -> str:
        return f'aiwb://{self.env}/{self.module}/{self.kind}/{obj_id}'

    def parse_addr(self, addr) -> str:
        """Object id of an address of THIS keeper in THIS environment in canonical form, else Refused('not_found') - the same answer as
        for an object that does not exist (a card is never an oracle)."""
        addr = self.normal_addr(addr)
        m = re.fullmatch(r'aiwb://([a-z0-9][a-z0-9_-]{0,39})/([a-z0-9-]+)/([a-z0-9-]+)/([0-9A-Z]{26})', addr if isinstance(addr, str) else '')
        if not m or m.group(1) != self.env or m.group(2) != self.module or m.group(3) != self.kind or not ID_RE.fullmatch(m.group(4)):
            raise Refused('not_found')
        return m.group(4)

    def chat_ref(self, addr):
        """A chat or message address of this environment in canonical form, else Refused('bad_event')."""
        addr = self.normal_addr(addr)
        m = CHAT_RE.fullmatch(addr if isinstance(addr, str) else '')
        if not m or m.group(1) != self.env:
            raise Refused('bad_event')
        return addr

    def msg_ref(self, addr):
        """A MESSAGE address (`.../msg/N`) of this environment; a chat alone is not enough for a mention."""
        addr = self.normal_addr(addr)
        m = CHAT_RE.fullmatch(addr if isinstance(addr, str) else '')
        if not m or m.group(1) != self.env or m.group(3) is None:
            raise Refused('bad_event')
        return addr

    # --- the envelope of an event (п. 4.3) ---------------------------------------------------------------------------------------------
    def check_event(self, raw, internal=False) -> dict:
        """The part of an event that does not depend on the kind. Raises Refused('bad_event' | 'refused_secret')."""
        if not isinstance(raw, dict) or raw.get('contract') != CONTRACT:
            raise Refused('bad_event')
        eid = raw.get('event_id')
        if not isinstance(eid, str) or not EVENT_ID_RE.fullmatch(eid) or raw.get('type') not in TYPES + (INTERNAL_TYPES if internal else ()):
            raise Refused('bad_event')
        ev = {'event_id': eid, 'type': raw['type'], 'observed_utc': norm_ts(raw.get('observed_utc')),
              'tool': token(raw.get('tool')), 'tool_version': token(raw.get('tool_version'), 32),
              'actor': token(raw.get('actor'), 32, optional=True), 'via': token(raw.get('via'), 32, optional=True),
              'job_id': token(raw.get('job_id'), 64, optional=True), 'chat': None, 'message': None, 'fragment': None, 'purpose': None}
        for f in ('chat', 'message'):
            if raw.get(f) is not None:
                ev[f] = self.chat_ref(raw[f])
        if raw.get('purpose') is not None:
            if ev['type'] != 'use' or not isinstance(raw['purpose'], str) or len(raw['purpose']) > PURPOSE_MAX:
                raise Refused('bad_event')
            if secret_reason(raw['purpose']):
                raise Refused('refused_secret')
            ev['purpose'] = raw['purpose']
        if ev['type'] == 'use' and not (ev['chat'] or ev['message']):
            raise Refused('bad_event')
        if raw.get('fragment') is not None:
            ev['fragment'] = self._fragment(raw['fragment'])
        if raw.get('gone') is not None:
            if raw['gone'] is not True or ev['type'] != 'discover':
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
            raise Refused('bad_event')
        for k, v in f.items():
            ok = span(v) if k in ('pages', 'lines', 'chars') else text(v, 60 if k == 'range' else 200)
            if not ok or (k == 'range' and 'sheet' not in f):
                raise Refused('bad_event')
        if secret_reason(canonical(f)):
            raise Refused('refused_secret')
        return f

    # --- observe: idempotent events, one transaction each (п. 4.4) -------------------------------------------------------------------------
    def parse_batch(self, text, name):
        """The flat argument `events` / `items`: a string of a JSON array, at most `chars` characters and 100 elements."""
        if not isinstance(text, str):
            raise Refused('bad_batch')
        if len(text) > self.limits['chars']:
            raise Refused('batch_too_large')
        try:
            items = json.loads(text)
        except ValueError:
            raise Refused('bad_batch')   # never the parser's message: it may quote the text
        if not isinstance(items, list) or not 1 <= len(items) <= self.limits['batch']:
            raise Refused('batch_too_large' if isinstance(items, list) and items else 'bad_batch')
        return items

    def observe(self, events: list, process, path: str, internal=False) -> dict:
        """events: the list of an already parsed package -> {results: [{i, ok, addr, version_key, dup, link?, flags?} | {i, ok:false, code}],
        counts}. process(store, ev, raw, path) runs INSIDE the transaction of the item and returns {'obj', 'version_key', 'link', 'flags'};
        it raises Refused with a code of the closed list. Nothing of a refused item is written. internal: the keeper's own events (catalog_bind),
        which may have the type `bind` and whose id is deterministic: a second one with the same id is a repeat, never a conflict."""
        return {'results': (results := [self._one(i, raw, process, path, internal) for i, raw in enumerate(events)]), 'counts': self.tally(results)}

    @staticmethod
    def tally(results) -> dict:
        counts = {'ok': 0, 'dup': 0, 'failed': 0}
        for r in results:
            if r['ok']:
                counts['ok'] += 1
                counts['dup'] += 1 if r.get('dup') else 0
            else:
                counts['failed'] += 1
                counts[r['code']] = counts.get(r['code'], 0) + 1
        return counts

    def _one(self, i: int, raw, process, path: str, internal=False) -> dict:
        try:
            ev = self.check_event(raw, internal)
            digest = hashlib.sha256(canonical(raw).encode('utf-8')).hexdigest()
            with self.tx():
                if hasattr(self, 'policy'):
                    self.policy.guard(raw)   # current policy also precedes duplicate receipts
                prior = self.db.execute('SELECT payload_sha256, result_json FROM events WHERE event_id=?', (ev['event_id'],)).fetchone()
                if prior:
                    if prior['payload_sha256'] != digest and not internal:
                        raise Refused('event_conflict')
                    return {'i': i, 'ok': True, **json.loads(prior['result_json']), 'dup': True}
                if self.db.execute('SELECT COUNT(*) FROM events').fetchone()[0] >= self.limits['events']:
                    raise Refused('history_full')
                received = now_utc()
                ev['observed_utc'] = min(ev['observed_utc'], received)   # the future is cut to the receipt time (п. 3.4)
                ev['received_utc'] = received
                res = process(self, ev, raw, path)
                out = {'addr': self.addr(res['obj']), 'version_key': res.get('version_key')}
                if res.get('link'):
                    out['link'] = res['link']
                if res.get('flags'):
                    out['flags'] = res['flags']
                self.db.execute(
                    'INSERT INTO events(event_id, payload_sha256, object_id, type, path, claimed_actor, claimed_via, claimed_job, observed_utc,'
                    ' received_utc, version_key, fragment_json, purpose, target, result_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
                    (ev['event_id'], digest, res['obj'], ev['type'], path, ev['actor'], ev['via'], ev['job_id'], ev['observed_utc'], received,
                     res.get('version_key'), canonical(ev['fragment']) if ev['fragment'] else None, ev['purpose'], ev['message'] or ev['chat'],
                     json.dumps(out)))
                if ev['type'] != 'bind':   # a bind only writes a link and its journal line: the object is not touched
                    self.db.execute('UPDATE objects SET last_seen=MAX(last_seen, ?), first_seen=MIN(first_seen, ?), rev=rev+1 WHERE id=?',
                                    (ev['observed_utc'], ev['observed_utc'], res['obj']))
                    self.refresh_current(res['obj'])
                return {'i': i, 'ok': True, **out, 'dup': False}
        except Refused as exc:
            code = exc.code if exc.code in CODES else 'bad_event'
            self.count_error(code)
            return {'i': i, 'ok': False, 'code': code}
        except sqlite3.OperationalError as exc:
            if 'locked' in str(exc) or 'busy' in str(exc):
                raise Refused('worker_busy')   # a call-level error: the client can tell a busy store from a bad event and retry
            self.count_error('bad_event')
            return {'i': i, 'ok': False, 'code': 'bad_event'}
        except sqlite3.Error:
            self.count_error('bad_event')
            return {'i': i, 'ok': False, 'code': 'bad_event'}
        except (TypeError, KeyError, AttributeError, ValueError, OverflowError):
            self.count_error('bad_event')
            return {'i': i, 'ok': False, 'code': 'bad_event'}

    def count_error(self, code: str):
        try:
            self.db.execute('INSERT INTO errors(code, at) VALUES(?,?)', (code, now_utc()))
            self.db.execute('DELETE FROM errors WHERE id <= (SELECT MAX(id) FROM errors) - ?', (ERRORS_KEPT,))
        except sqlite3.Error:
            pass

    # --- objects and versions ---------------------------------------------------------------------------------------------------------------
    def new_object(self, identity: str, state: str, observed: str, title='', title_src='', partial=0, scope='') -> str:
        title = clean_title(title)
        if self.db.execute('SELECT COUNT(*) FROM objects').fetchone()[0] >= self.limits['objects']:
            raise Refused('history_full')
        oid = new_id()
        self.db.execute('INSERT INTO objects(id, kind, title, title_src, norm_title, identity, state, state_at, partial, scope, first_seen, last_seen)'
                        ' VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
                        (oid, f'{self.module}.{self.kind}', title, title_src, norm_text(title), identity, state, observed if state != 'unknown' else '',
                         partial, scope, observed, observed))
        return oid

    def apply_state(self, oid: str, state: str, observed: str):
        """live / missing from an observation, by the ORDER OF OBSERVATIONS: it applies only if it is not older than the one that set the state
        (a late old read does not revive what a newer `gone` marked missing, a late old `gone` does not hide a live object). Equal time: the later
        delivery wins."""
        self.db.execute('UPDATE objects SET state=?, state_at=? WHERE id=? AND state_at <= ?', (state, observed, oid, observed))

    def set_title(self, oid: str, title: str, src: str):
        title = clean_title(title)
        if title:
            self.db.execute('UPDATE objects SET title=?, title_src=?, norm_title=? WHERE id=?', (title, src, norm_text(title), oid))

    def versions(self, oid: str) -> list:
        return self.db.execute('SELECT * FROM versions WHERE object_id=?', (oid,)).fetchall()

    def add_version(self, oid: str, v: dict, state_observed: str | None):
        """v: version_key, strength and any columns of `versions`. state_observed: the time of a full-state event (read, write, discover
        with a version) - only such an event makes a version a candidate for current; a `use` only records that it was seen."""
        cols = ('size', 'mtime_utc', 'mtime_ns', 'sha256', 'md5', 'revision', 'modified_utc', 'truncated', 'chars', 'repr', 'etag', 'last_modified')
        self.db.execute('INSERT OR IGNORE INTO versions(object_id, version_key, strength) VALUES(?,?,?)', (oid, v['version_key'], v['strength']))
        sets = ', '.join(f'{c}=COALESCE(?, {c})' for c in cols)
        self.db.execute(f'UPDATE versions SET {sets} WHERE object_id=? AND version_key=?', tuple(v.get(c) for c in cols) + (oid, v['version_key']))
        if state_observed:
            self.db.execute('UPDATE versions SET observed_utc=MAX(COALESCE(observed_utc, ?), ?) WHERE object_id=? AND version_key=?',
                            (state_observed, state_observed, oid, v['version_key']))

    def rekey_version(self, oid: str, old: str, new: str):
        """A weak version is promoted (п. 3.3): its key changes in the versions, the events and the links in one transaction; when the new
        key already exists the events move to it and the old row goes."""
        rows = {r['version_key']: r for r in self.versions(oid) if r['version_key'] in (old, new)}
        if new in rows and old in rows:
            seen = [t for t in (rows[old]['observed_utc'], rows[new]['observed_utc']) if t]
            self.db.execute('UPDATE versions SET observed_utc=? WHERE object_id=? AND version_key=?', (max(seen) if seen else None, oid, new))
            self.db.execute('DELETE FROM versions WHERE object_id=? AND version_key=?', (oid, old))
        elif old in rows:
            self.db.execute('UPDATE versions SET version_key=?, strength=? WHERE object_id=? AND version_key=?', (new, 'strong', oid, old))
        self.db.execute('UPDATE events SET version_key=? WHERE object_id=? AND version_key=?', (new, oid, old))
        # Keep the original description key/snapshot immutable; only its proven identity mapping follows promotion.
        self.db.execute('UPDATE descriptions SET effective_version_key=? WHERE object_id=? AND effective_version_key=?', (new, oid, old))
        if hasattr(self, 'enrichment'):
            self.db.execute('UPDATE enrichment_jobs SET effective_version_key=? WHERE object_id=? AND effective_version_key=?', (new, oid, old))
        end = self.addr(oid)
        for r in self.db.execute('SELECT id FROM links WHERE deleted=0 AND version_key=? AND (from_addr=? OR to_addr=?)', (old, end, end)).fetchall():
            # a link whose version was promoted is a change: rev and change_seq move, so obj_changes shows it to a consumer
            self.db.execute('UPDATE links SET version_key=?, at=?, rev=rev+1, change_seq=? WHERE id=?', (new, now_utc(), self._next_seq(), r['id']))

    def refresh_current(self, oid: str):
        keys = sorted(current_keys(self.versions(oid)))
        self.db.execute('UPDATE objects SET current_version=? WHERE id=?', (keys[-1] if keys else None, oid))

    # --- links (п. 5.3) -------------------------------------------------------------------------------------------------------------------
    def _next_seq(self) -> int:
        return (self.db.execute('SELECT COALESCE(MAX(change_seq), 0) FROM links').fetchone()[0] or 0) + 1

    def put_link(self, frm: str, to: str, type_: str, base: str, by: str, rule: str, version_key=None, bump=False, w=0.55):
        """Inside a write transaction. The pair rule: UNIQUE(end_a, end_b, base) over the UNORDERED pair; a row in any state, a rejected one
        too, blocks a new automatic link of that base and a rejected one never comes back. -> (id, 'created' | 'updated' | 'exists' | 'blocked').
        bump: the same pair used again with another version updates version_key, at and rev, it does not make a second link."""
        frm, to = self.normal_addr(frm), self.normal_addr(to)
        a, b = sorted((frm, to))
        row = self.db.execute('SELECT * FROM links WHERE end_a=? AND end_b=? AND base=?', (a, b, base)).fetchone()
        now = now_utc()
        if row:
            if row['state'] == 'rejected' or row['deleted']:
                return row['id'], 'blocked'
            if bump and version_key and row['version_key'] != version_key:
                self.db.execute('UPDATE links SET version_key=?, at=?, rev=rev+1, change_seq=? WHERE id=?', (version_key, now, self._next_seq(), row['id']))
                return row['id'], 'updated'
            return row['id'], 'exists'
        lid = 'lnk_' + new_id()
        self.db.execute('INSERT INTO links(id, end_a, end_b, from_addr, to_addr, type, base, by_who, rule, state, stale, version_key, rev, at, w, deleted,'
                        ' change_seq) VALUES(?,?,?,?,?,?,?,?,?,?,0,?,1,?,?,0,?)',
                        (lid, a, b, frm, to, type_, base, by, rule, 'proposed', version_key, now, w, self._next_seq()))
        self.db.execute('UPDATE links SET p0=?,stability=?,last_event_at=? WHERE id=?', (w,14 if w>=.8 else 7,now,lid))
        return lid, 'created'

    def link_follow(self, link_id) -> dict:
        """Authenticated page action only; observation actor fields never grant this capability."""
        if not isinstance(link_id, str) or not LINK_ID.fullmatch(link_id):
            raise Refused('bad_request')
        with self.tx():
            r = self.db.execute('SELECT * FROM links WHERE id=? AND deleted=0', (link_id,)).fetchone()
            if not r or r['state'] == 'rejected':
                raise Refused('not_found')
            for addr in (r['from_addr'], r['to_addr']):
                if addr.startswith(self.addr('')):
                    self.policy.guard({'object': {'addr': addr}})
            return {'ok': True, 'raised': link_decay.event(self.db, link_id, 'human_follow', time.time())}

    def link_mention(self, object_addr, message, rule, observed_at):
        """Independent message evidence; only decay tombstones of this rule may return."""
        chat = message.rsplit('/msg/', 1)[0]
        now = time.time()
        rows = self.db.execute("SELECT * FROM links WHERE state='proposed' AND (from_addr=? OR to_addr=?)",
                               (object_addr, object_addr)).fetchall()
        for r in rows:
            source = r['to_addr'] if r['from_addr'] == object_addr else r['from_addr']
            if source != chat and not source.startswith(chat + '/msg/'):
                continue
            # The source message itself is not independent evidence, even after an edit.
            if source == message:
                continue
            if self.db.execute('SELECT 1 FROM link_decay_evidence WHERE link_id=? AND evidence=?', (r['id'], message)).fetchone():
                continue
            if r['deleted']:
                if '/msg/' in source and int(message.rsplit('/', 1)[1]) <= int(source.rsplit('/', 1)[1]):
                    continue
                if (not r['decay_deleted'] or r['rule'] != rule or r['by_who'].startswith('person:')
                        or not r['decay_deleted_at'] or link_decay.epoch(observed_at) <= link_decay.epoch(r['decay_deleted_at'])):
                    continue
                self.db.execute('UPDATE links SET deleted=0,decay_deleted=0,decay_deleted_at=NULL,hidden_since=NULL,budget_hidden=0,rev=rev+1,change_seq=? WHERE id=?',
                                (self._next_seq(), r['id']))
            link_decay.event(self.db, r['id'], 'co_mention', now, message)

    def link_decide(self, link_id, state) -> dict:
        """Only a person's click on the page of the module (п. 4.2): the one place where `by: person:<env>` is written."""
        if not isinstance(link_id, str) or not LINK_ID.fullmatch(link_id) or state not in ('confirmed', 'rejected'):
            raise Refused('bad_request')
        with self.tx():
            r = self.db.execute('SELECT * FROM links WHERE id=? AND deleted=0', (link_id,)).fetchone()
            if not r:
                raise Refused('not_found')
            self.db.execute('UPDATE links SET state=?, w=?, by_who=?, rev=rev+1, change_seq=?, at=? WHERE id=?',
                            (state, 1.0 if state == 'confirmed' else 0.0, 'person:' + self.env, self._next_seq(), now_utc(), link_id))
            rev = self.db.execute('SELECT rev FROM links WHERE id=?', (link_id,)).fetchone()['rev']
        return {'id': link_id, 'state': state, 'rev': rev}

    @staticmethod
    def _link_view(r) -> dict:
        return {'id': r['id'], 'from': r['from_addr'], 'to': r['to_addr'], 'type': r['type'], 'base': r['base'], 'by': r['by_who'],
                'rule': r['rule'], 'state': r['state'], 'rev': r['rev'], 'at': r['at'], 'w': round(link_decay.values(r, time.time())[3], 4), 'version_key': r['version_key'],
                'stale': bool(r['stale']), 'deleted': bool(r['deleted'])}

    def link_addr(self, addr):
        """An address links may be asked about: an object of this keeper, or a chat / message of this environment (canonical form)."""
        addr = self.normal_addr(addr)
        m = CHAT_RE.fullmatch(addr if isinstance(addr, str) else '')
        if m and m.group(1) == self.env:
            return addr, m.group(3) is None
        try:
            self.parse_addr(addr)
        except Refused:
            raise Refused('bad_addr')
        return addr, False

    def links(self, addr, direction='both', limit=200, live=False, before=None, state=None, show_hidden=False) -> dict:
        """obj_links in the format of the core (as concierge-mail): newest first by change_seq. By the address of a CHAT the links of its
        messages (`<chat>/msg/N`) at either end come too. state: only links in that state; live: rejected ones are left out BEFORE the limit.
        items and links are the same list (toolbox reads `links`, SPEC §3.4c п. 4.6 names `items`)."""
        addr, is_chat = self.link_addr(addr)
        if direction not in ('out', 'in', 'both'):
            raise Refused('bad_request')
        if state is not None and state not in ('proposed', 'confirmed', 'rejected'):
            raise Refused('bad_request')
        limit = max(1, min(int(limit or PAGE_MAX), PAGE_MAX))
        where = ' AND deleted=0' + (" AND state<>'rejected'" if live else '') + (' AND state=?' if state else '')
        if not show_hidden:
            where += " AND (state<>'proposed' OR (budget_hidden=0 AND decay_w(COALESCE(p0,w),stability,COALESCE(last_event_at,at),state)>=.3))"
        extra = (state,) if state else ()
        if before is not None:
            where += ' AND change_seq<?'
            extra += (max(0, int(before)),)
        rows = []
        for d, col in (('out', 'from_addr'), ('in', 'to_addr')):
            if direction not in (d, 'both'):
                continue
            cond, val = (f'({col}=? OR {col} LIKE ?)', (addr, addr + '/msg/%')) if is_chat else (f'{col}=?', (addr,))
            rows += [dict(self._link_view(r), dir=d, seq=r['change_seq']) for r in self.db.execute(
                f'SELECT * FROM links WHERE {cond}{where} ORDER BY change_seq DESC LIMIT ?', val + extra + (limit + 1,))]
        rows.sort(key=lambda r: r['seq'], reverse=True)
        more = len(rows) > limit
        rows = rows[:limit]
        return {'addr': addr, 'items': rows, 'links': rows, 'more': more, 'cursor': rows[-1]['seq'] if rows else None}

    def changes(self, after=0, limit=200) -> dict:
        """obj_changes: links with change_seq > after in commit order; a deleted one is {id, deleted, seq} without its ends."""
        after = max(0, int(after or 0))
        limit = max(1, min(int(limit or PAGE_MAX), PAGE_MAX))
        out = []
        for r in self.db.execute('SELECT * FROM links WHERE change_seq > ? ORDER BY change_seq LIMIT ?', (after, limit)):
            out.append({'id': r['id'], 'deleted': True, 'seq': r['change_seq']} if r['deleted'] else dict(self._link_view(r), seq=r['change_seq']))
        return {'items': out, 'next': out[-1]['seq'] if out else after}

    # --- explicit person descriptions: separate from observations and future generated proposals ---
    def annotate(self, args):
        allowed = {'addr', 'request_id', 'expected_rev', 'text', 'version_key', 'coverage', 'fragment', 'language', 'topics'}
        if set(args) - allowed or not isinstance(args.get('request_id'), str) or not re.fullmatch(r'[0-9a-f]{32}', args['request_id']):
            raise Refused('bad_request')
        oid = self.parse_addr(args.get('addr'))
        text, language = args.get('text'), args.get('language', '')
        version, coverage = args.get('version_key'), args.get('coverage')
        if (not isinstance(text, str) or len(text) > 4000 or not isinstance(language, str) or
                not re.fullmatch(r'[A-Za-z0-9-]{0,35}', language) or
                not isinstance(version, str) or len(version) > 200 or
                coverage not in ('unknown', 'whole', 'fragment') or type(args.get('expected_rev')) is not int or args['expected_rev'] < 0):
            raise Refused('bad_request')
        try:
            topics = json.loads(args.get('topics', '[]'))
            fragment = json.loads(args.get('fragment', 'null'))
        except (ValueError, TypeError):
            raise Refused('bad_request')
        if not isinstance(topics, list) or len(topics) > 10 or any(not isinstance(t, str) or not 1 <= len(t) <= 60 for t in topics):
            raise Refused('bad_request')
        if coverage == 'fragment':
            fragment = self._fragment(fragment)
        elif fragment is not None:
            raise Refused('bad_request')
        if secret_reason(canonical([text, language, topics, fragment])):
            raise Refused('refused_secret')
        digest = hashlib.sha256(canonical(args).encode()).hexdigest()
        with self.tx():
            if not self.db.execute('SELECT 1 FROM objects WHERE id=?', (oid,)).fetchone():
                raise Refused('not_found')
            old = self.db.execute('SELECT * FROM descriptions WHERE id=?', (args['request_id'],)).fetchone()
            if old:
                if old['object_id'] != oid or old['payload_sha256'] != digest:
                    raise Refused('description_conflict')
                return {'rev': old['rev'], 'dup': True}
            rev = self.db.execute('SELECT COALESCE(MAX(rev),0) FROM descriptions WHERE object_id=?', (oid,)).fetchone()[0]
            if rev != args['expected_rev']:
                raise Refused('description_conflict')
            if rev >= 100 or self.db.execute('SELECT COUNT(*) FROM descriptions').fetchone()[0] >= 100000:
                raise Refused('history_full')
            v = self.db.execute('SELECT * FROM versions WHERE object_id=? AND version_key=?', (oid, version)).fetchone() if version else None
            if version and not v:
                raise Refused('not_found')
            if v and v['truncated'] and coverage == 'whole':
                raise Refused('bad_request')  # partial source cannot silently become a full description
            self.db.execute('INSERT INTO descriptions(id,object_id,rev,payload_sha256,text,language,topics_json,coverage,fragment_json,version_key,effective_version_key,version_json,source,author,at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
                            (args['request_id'], oid, rev + 1, digest, text, language, canonical(topics), coverage,
                             canonical(fragment) if fragment else None, version or None, version or None,
                             canonical(dict(v)) if v else None, 'user', 'person:' + self.env, now_utc()))
            self.db.execute('UPDATE objects SET rev=rev+1 WHERE id=?', (oid,))
        return {'rev': rev + 1, 'dup': False}

    def description_history(self, args):
        oid = self.parse_addr(args.get('addr'))
        if not self.db.execute('SELECT 1 FROM objects WHERE id=?', (oid,)).fetchone():
            raise Refused('not_found')
        before = args.get('before', 101)
        if type(before) is not int or before < 1:
            raise Refused('bad_request')
        cur = current_keys(self.versions(oid))
        rows = self.db.execute('SELECT * FROM descriptions WHERE object_id=? AND rev<? ORDER BY rev DESC LIMIT 11', (oid, before)).fetchall()
        def view(row):
            r = dict(row)
            for k in ('payload_sha256', 'object_id'): r.pop(k)
            r['topics'] = json.loads(r.pop('topics_json'))
            r['fragment'] = json.loads(r.pop('fragment_json') or 'null')
            r['version'] = json.loads(r.pop('version_json') or 'null')
            r['freshness'] = ('unknown' if not r['effective_version_key'] or not cur else
                              'stale' if r['effective_version_key'] not in cur else
                              'ambiguous' if len(cur) > 1 else 'current')
            r['withdrawn'] = not bool(r['text'])
            return r
        return {'items': [view(r) for r in rows[:10]], 'more': len(rows) > 10,
                'next': rows[9]['rev'] if len(rows) > 10 else None}

    # --- the card (п. 5.1) ------------------------------------------------------------------------------------------------------------------
    def card(self, addr, extra=None) -> dict:
        addr = self.normal_addr(addr)
        distant = aiwb_objaddr.remote(addr)
        if distant is not None: return distant
        oid = self.parse_addr(addr)
        o = self.db.execute('SELECT * FROM objects WHERE id=?', (oid,)).fetchone()
        if not o:
            raise Refused('not_found')
        vers = self.versions(oid)
        cur = current_keys(vers)
        shown = sorted(vers, key=lambda r: (r['observed_utc'] or '', r['modified_utc'] or r['mtime_utc'] or '',
                       r['mtime_ns'] if r['mtime_ns'] is not None and not r['modified_utc'] else -(2**63)), reverse=True)[:VERSIONS_IN_CARD]
        hist = {t: 0 for t in TYPES}
        best_known = best_unknown = 0
        for e in self.db.execute('SELECT type, version_key, fragment_json FROM events WHERE object_id=?', (oid,)):
            if e['type'] not in hist:   # `bind` is not history
                continue
            hist[e['type']] += 1
            lvl = 1 if e['type'] == 'discover' else 4 if e['type'] == 'use' else 3
            if e['type'] == 'read' and e['fragment_json']:
                lvl = 2
            if e['version_key'] is None and e['type'] != 'discover':
                best_unknown = max(best_unknown, lvl)
            elif e['type'] == 'discover' or e['version_key'] in cur:
                best_known = max(best_known, lvl)
        names = {v: k for k, v in LEVELS.items()}
        card = {'addr': addr, 'level': 4, 'kind': o['kind'], 'fn': clean_title(o['title']) or oid, 'rev': o['rev'], 'title': clean_title(o['title']),
                'identity': o['identity'], 'state': o['state'],
                'versions': [{'key': v['version_key'], 'strength': v['strength'], 'modified_utc': v['modified_utc'],
                              'observed_utc': v['observed_utc'], 'current': v['version_key'] in cur} for v in shown],
                'version_known': bool(vers),
                'familiarity': {'level': names.get(best_known, 'none'), 'unversioned': names.get(best_unknown) if best_unknown else None},
                'history': hist, 'first_seen': o['first_seen'], 'last_seen': o['last_seen'], 'tainted': o['kind'] == 'web.page',
                'untrusted': True}
        card['descriptions'] = self.description_history({'addr': addr})
        card['description_rev'] = self.db.execute('SELECT COALESCE(MAX(rev),0) FROM descriptions WHERE object_id=?', (oid,)).fetchone()[0]
        card['enrichment'] = self.enrichment.card(oid) if hasattr(self, 'enrichment') else {'enabled': False, 'state': 'unavailable'}
        card.update(extra or {})
        return card

    def status(self) -> dict:
        """Counters, limits and error codes of the last 7 days - never a path, a URL or a name."""
        q = lambda sql: self.db.execute(sql).fetchone()[0]  # noqa: E731
        cut = time.strftime('%Y-%m-%dT%H:%M:%S', time.gmtime(time.time() - ERROR_DAYS * 86400))
        self.db.execute('DELETE FROM errors WHERE at < ?', (cut,))
        return {'exclusions': q('SELECT COUNT(*) FROM exclusions') if hasattr(self, 'policy') else 0, 'objects': q('SELECT COUNT(*) FROM objects'), 'events': q('SELECT COUNT(*) FROM events'),
                'links': q('SELECT COUNT(*) FROM links WHERE deleted=0'),
                'links_by_state': {s: q(f"SELECT COUNT(*) FROM links WHERE deleted=0 AND state='{s}'") for s in ('proposed', 'confirmed', 'rejected')},
                'last_event_utc': q('SELECT MAX(observed_utc) FROM events') or None, 'last_received_utc': q('SELECT MAX(received_utc) FROM events') or None,
                'limits': {'batch': self.limits['batch'], 'chars': self.limits['chars'], 'events': self.limits['events'], 'objects': self.limits['objects']},
                'errors': {r['code']: r['n'] for r in self.db.execute('SELECT code, COUNT(*) AS n FROM errors GROUP BY code')}}

    def recent(self, limit=20) -> list:
        """Objects by last sighting, newest first (page action `recent`): title, kind, state, last_seen, last_event (the newest event of the object),
        links (not rejected) and proposed (links waiting for the person). Titles are untrusted data, clean_title only."""
        pre = self.addr('')
        rows = self.db.execute(
            'SELECT o.id, o.kind, o.title, o.state, o.last_seen, (SELECT MAX(observed_utc) FROM events e WHERE e.object_id=o.id) AS last_event,'
            " (SELECT COUNT(*) FROM links l WHERE l.deleted=0 AND l.state<>'rejected' AND (l.state<>'proposed' OR (l.budget_hidden=0 AND decay_w(COALESCE(l.p0,l.w),l.stability,COALESCE(l.last_event_at,l.at),l.state)>=.3)) AND (l.from_addr=?||o.id OR l.to_addr=?||o.id)) AS links,"
            " (SELECT COUNT(*) FROM links l WHERE l.deleted=0 AND l.state='proposed' AND l.budget_hidden=0 AND decay_w(COALESCE(l.p0,l.w),l.stability,COALESCE(l.last_event_at,l.at),l.state)>=.3 AND (l.from_addr=?||o.id OR l.to_addr=?||o.id)) AS proposed"
            ' FROM objects o ORDER BY o.last_seen DESC, o.id DESC LIMIT ?', (pre, pre, pre, pre, max(1, min(int(limit or 20), 50)))).fetchall()
        return [{'addr': self.addr(r['id']), 'kind': r['kind'], 'title': clean_title(r['title']), 'state': r['state'], 'last_seen': r['last_seen'],
                 'last_event': r['last_event'], 'links': r['links'], 'proposed': r['proposed']} for r in rows]

    def proposed(self, limit=50) -> dict:
        """Links in state `proposed` (page action `proposed`, the confirmation list), newest change first, each with the title of the object
        of this keeper at its end. The same link view as obj_links."""
        limit = max(1, min(int(limit or 50), PAGE_MAX))
        out = []
        for r in self.db.execute("SELECT * FROM links WHERE deleted=0 AND state='proposed' AND budget_hidden=0 AND decay_w(COALESCE(p0,w),stability,COALESCE(last_event_at,at),state)>=.3 ORDER BY change_seq DESC LIMIT ?", (limit + 1,)):
            v = dict(self._link_view(r), seq=r['change_seq'])
            mine = next((a for a in (r['from_addr'], r['to_addr']) if a.split('@')[0].startswith(self.addr(''))), None)
            o = self.db.execute('SELECT title FROM objects WHERE id=?', (mine.split('@')[0][len(self.addr('')):],)).fetchone() if mine else None
            v['object'] = mine.split('@')[0] if mine else None
            v['title'] = clean_title(o['title']) if o else ''
            out.append(v)
        return {'items': out[:limit], 'more': len(out) > limit}

    def forget(self, addr) -> dict:
        """Operation of the hub CLI (п. 7): the object, its locators, versions, events and links go; a link stays only as a tombstone
        {id, deleted, seq} in the feed, without its ends."""
        oid = self.parse_addr(addr)
        end = self.addr(oid)
        with self.tx():
            if not self.db.execute('SELECT 1 FROM objects WHERE id=?', (oid,)).fetchone():
                raise Refused('not_found')
            if hasattr(self, 'policy'):
                self.policy.exclude_object(oid)   # deletion never grants re-registration
            n = 0
            for r in self.db.execute('SELECT id FROM links WHERE deleted=0 AND (from_addr=? OR to_addr=?)', (end, end)).fetchall():
                dead = 'aiwb://-/deleted/' + r['id']
                self.db.execute('UPDATE links SET deleted=1, from_addr=?, to_addr=?, end_a=?, end_b=?, version_key=NULL, rev=rev+1, change_seq=? WHERE id=?',
                                (dead, dead, dead + '/a', dead + '/b', self._next_seq(), r['id']))
                n += 1
            self.db.execute('DELETE FROM objects WHERE id=?', (oid,))   # locators, pages, versions, events go with it (ON DELETE CASCADE)
        if hasattr(self, 'enrichment'): self.enrichment.prune_inputs()
        return {'ok': True, 'links': n}

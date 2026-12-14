# SPDX-License-Identifier: AGPL-3.0-or-later
"""Keeper of the business cards of FILES at home (module files 0.2.0; SPEC §3.4c, stage F16d.1).

The canonical card of a file: a permanent opaque id, where it lies (Drive, a device volume, a path), which versions were seen, what was
done with it (discover / read / use / write) and the links. One SQLite file per person on the home server; the channel of the module
home-relay is encrypted, so the store, indexes, journals and error texts stay at home.

  python keeper.py --root /srv/data/aiwb-files/<slug> relay-handler     handler of the relay worker (JSON lines on stdin/stdout)
  python keeper.py --root ... observe FILE|-                            a package of events (path: cli)
  python keeper.py --root ... catalog-bind FILE|-                       items of the register (path: cli)
  python keeper.py --root ... resolve '{"path": ..., "device": ...}' | get ADDR | links ADDR [--dir D] | changes [--after N] | status
  python keeper.py --root ... forget ADDR                               delete an object with all it holds (SPEC §3.4c п. 7)

Origin of a write comes from the call path: the agent actions go to `observe_agent` / `catalog_bind_agent` (relayctl.agent_rules handlers),
which write `by: module:files` with the rule suffix `.agent`; `observe` is not a page action. `by: person:<env>` is written only by
`link_decide`, the person's click on the page. The fields actor / via / job_id of an event are stored only as claimed_*.

The environment comes only from AIWB_ENV (the env file of the hub); HOME_RELAY_ENV of the worker must be the same, else every call is
`bad_binding`. The environment is never an argument.

Fields of an event (all flat arguments of the relay are strings; `events` is a JSON array in a string of at most 65 536 characters):
  event_id (32 hex), contract 1, type discover|read|use|write, observed_utc, tool, tool_version, [actor, via, job_id = claims],
  [chat | message = canonical aiwb://<env>/co/chat/CHAT-.../[msg/N]], [fragment], [purpose, use only], [gone: true, discover only],
  object: {addr} or {name?, drive: {account, provider_id}, local: {device, volume, file_id, created_utc?}, path: {device, path}},
  version: {revision? | sha256?, md5?, size?, mtime_utc?, modified_utc?}.
Flat arguments of `resolve`: account, provider_id, device, volume, file_id, created_utc, path.
"""
from __future__ import annotations

import sys

sys.dont_write_bytecode = True  # this folder is part of the signed module

from datetime import datetime, timedelta, timezone

import argparse  # noqa: E402
import fnmatch  # noqa: E402
import hashlib  # noqa: E402
import json  # noqa: E402
import os  # noqa: E402
import re  # noqa: E402
import unicodedata  # noqa: E402
from pathlib import Path  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent))
from cardstore import CardStore, Refused, canonical, current_keys, norm_text, norm_ts, now_utc, secret_reason  # noqa: E402

from enrichment import Enrichment
import embedded
from exclusions import Exclusions, folder_key

MODULE, KIND = 'files', 'file'
AGENT_ACTIONS = ('observe', 'catalog_bind', 'resolve', 'obj_get', 'obj_links', 'obj_changes', 'status')   # SPEC §3.4c п. 4.1
AGENT_HANDLERS = {'observe': 'observe_agent', 'catalog_bind': 'catalog_bind_agent'}
PAGE_ACTIONS = ('resolve', 'obj_get', 'obj_links', 'obj_changes', 'status', 'link_follow', 'link_decide', 'recent', 'proposed', 'exclusion_list', 'exclusion_set', 'exclusion_remove', 'annotate', 'description_history', 'enrichment_status', 'enrichment_pause', 'enrichment_retry')   # no observe: п. 4.2; recent, proposed: only the page (0.3.0)
RELAY_HANDLERS = PAGE_ACTIONS + tuple(AGENT_HANDLERS.values())
ACCOUNT_RE = re.compile(r'[0-9a-f]{12}')
PROVIDER_RE = re.compile(r'[A-Za-z0-9_-]{1,128}')
DEVICE_RE = re.compile(r'[A-Za-z0-9._:-]{1,64}')
SHA_RE = re.compile(r'[0-9a-f]{64}')
MD5_RE = re.compile(r'[0-9a-fA-F]{32}')
NAME_MAX, PATH_MAX = 255, 1024
# names too common to stand for one file (п. 6.2); normalized, fnmatch patterns
GENERIC_NAMES = ('readme.md', 'readme.txt', 'readme', 'report.docx', 'report.pdf', 'image.png', 'image.jpg', 'image.jpeg', 'document.pdf', 'document.docx',
                 'document.doc', 'untitled*', 'scan*', 'img_*', 'img-*', 'screenshot*', 'new document*', 'notes.txt', 'notes.md', 'book1.xlsx',
                 'presentation.pptx', 'photo*.jpg', 'dsc*', 'copy of *', 'index.html', 'data.csv', 'test.txt')
SCHEMA = """
CREATE TABLE IF NOT EXISTS file_provenance(
    source_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
    output_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
    link_id TEXT NOT NULL REFERENCES links(id) ON DELETE CASCADE,
    source_event TEXT NOT NULL, output_event TEXT NOT NULL,
    source_version TEXT NOT NULL, output_version TEXT NOT NULL,
    fragment_json TEXT, message TEXT NOT NULL, purpose TEXT NOT NULL,
    claimed_job TEXT, event_id TEXT NOT NULL, path TEXT NOT NULL,
    UNIQUE(source_event, output_event, message, purpose));
CREATE INDEX IF NOT EXISTS fp_link ON file_provenance(link_id);
CREATE TABLE IF NOT EXISTS file_locators(
    id INTEGER PRIMARY KEY AUTOINCREMENT, object_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE, type TEXT NOT NULL,
    account TEXT, provider_id TEXT, device TEXT, volume TEXT, file_id TEXT, created_utc TEXT, path_key TEXT, path_show TEXT,
    active INTEGER NOT NULL DEFAULT 1, since TEXT NOT NULL, until TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS fl_drive ON file_locators(account, provider_id) WHERE active=1 AND type='drive';
CREATE UNIQUE INDEX IF NOT EXISTS fl_local ON file_locators(device, volume, file_id) WHERE active=1 AND type='local';
CREATE INDEX IF NOT EXISTS fl_path ON file_locators(device, path_key);
CREATE INDEX IF NOT EXISTS fl_obj ON file_locators(object_id);
"""


def path_key(path: str) -> str:
    """NFC, `\\` -> `/`, no trailing `/`; lower case on Windows (a drive letter or a UNC path), SPEC §3.4c п. 2.6."""
    p = unicodedata.normalize('NFC', str(path)).replace('\\', '/')
    p = re.sub(r'(?<=.)/+$', '', p)
    return p.casefold() if re.match(r'^(?:[A-Za-z]:|//)', p) else p


def _str(v, rx, maxlen=None, code='bad_locator'):
    if not isinstance(v, str) or not v or (maxlen and len(v) > maxlen) or (rx and not rx.fullmatch(v)):
        raise Refused(code)
    return v


def exact_time(ns, utc, code):
    """Optional signed int64 Unix nanoseconds; legacy UTC is its truncated microsecond view.
    No float conversion. Reject inconsistent dual fields instead of choosing an identity.
    """
    stamp = norm_ts(utc, code) if utc is not None else None
    if ns is None:
        return None, stamp
    if type(ns) is not int or not -(2**63) <= ns < 2**63:
        raise Refused(code)
    sec, fraction = divmod(ns, 1_000_000_000)
    date = datetime(1970, 1, 1, tzinfo=timezone.utc) + timedelta(seconds=sec)
    derived = date.strftime('%Y-%m-%dT%H:%M:%S') + '.%06dZ' % (fraction // 1000)
    if stamp is not None and stamp != derived:
        raise Refused(code)
    return ns, derived


def weak_key(v):
    if v.get('mtime_ns') is not None:
        return f"meta-ns:{v['size']}:{v['mtime_ns']}"
    return f"meta:{v['size']}:{v.get('mtime_utc') or v.get('modified_utc')}"


def parse_locators(obj: dict) -> dict:
    """{drive: {account, provider_id}, local: {device, volume, file_id, created_utc}, path: {device, key, show}} of what the event names."""
    # Reject identities rather than masking them. Check all supplied textual components,
    # including optional/unknown ones, before locate can create or mutate any row.
    def check(value):
        if isinstance(value, str) and secret_reason(value):
            raise Refused('refused_secret')
        if isinstance(value, dict):
            for key, part in value.items():
                check(key)
                check(part)
        elif isinstance(value, list):
            for part in value:
                check(part)
    for key in ('addr', 'drive', 'local', 'path'):
        check(obj.get(key))
    out = {}
    d = obj.get('drive')
    if d is not None:
        if not isinstance(d, dict):
            raise Refused('bad_locator')
        out['drive'] = {'account': _str(d.get('account'), ACCOUNT_RE), 'provider_id': _str(d.get('provider_id'), PROVIDER_RE)}
    lo = obj.get('local')
    if lo is not None:
        if not isinstance(lo, dict):
            raise Refused('bad_locator')
        ns, stamp = exact_time(lo.get('created_ns'), lo.get('created_utc'), 'bad_locator')
        out['local'] = {'device': _str(lo.get('device'), DEVICE_RE), 'volume': _str(lo.get('volume'), DEVICE_RE), 'file_id': _str(lo.get('file_id'), DEVICE_RE),
                        'created_utc': stamp, 'created_ns': ns}
    pa = obj.get('path')
    if pa is not None:
        if not isinstance(pa, dict):
            raise Refused('bad_locator')
        show = _str(pa.get('path'), None, PATH_MAX)
        out['path'] = {'device': _str(pa.get('device'), DEVICE_RE), 'key': path_key(show), 'show': show}
    return out


def parse_version(v):
    """version of an event -> dict for `versions` (version_key, strength, columns) or None (an unknown version is allowed, п. 3.3)."""
    if v is None:
        return None
    if not isinstance(v, dict):
        raise Refused('bad_event')
    out = {}
    if v.get('size') is not None:
        if type(v['size']) is not int or v['size'] < 0:
            raise Refused('bad_event')
        out['size'] = v['size']
    for k in ('mtime_utc', 'modified_utc'):
        if v.get(k) is not None:
            out[k] = norm_ts(v[k])
    if v.get('mtime_ns') is not None:
        out['mtime_ns'], out['mtime_utc'] = exact_time(v['mtime_ns'], v.get('mtime_utc'), 'bad_event')
    if v.get('sha256') is not None:
        out['sha256'] = _str(v['sha256'], SHA_RE, code='bad_event')
    if v.get('md5') is not None:
        out['md5'] = _str(v['md5'], MD5_RE, code='bad_event').lower()
    if v.get('revision') is not None:
        out['revision'] = _str(v['revision'], PROVIDER_RE, code='bad_event')
    mtime = out.get('mtime_utc') or out.get('modified_utc')
    if 'revision' in out:
        out['version_key'], out['strength'] = 'drive:' + out['revision'], 'strong'
    elif 'sha256' in out:
        out['version_key'], out['strength'] = 'sha256:' + out['sha256'], 'strong'
    elif 'size' in out and mtime:
        out['version_key'], out['strength'] = weak_key(out), 'weak'
    else:
        return None
    return out


class Files:
    def __init__(self, store: CardStore):
        self.s = store
        self.db = store.db
        with store.tx():
            if 'created_ns' not in {r['name'] for r in self.db.execute('PRAGMA table_info(file_locators)')}:
                self.db.execute('ALTER TABLE file_locators ADD COLUMN created_ns INTEGER')

    # --- locators -----------------------------------------------------------------------------------------------------------------------
    def _drive(self, d):
        return self.db.execute("SELECT * FROM file_locators WHERE type='drive' AND active=1 AND account=? AND provider_id=?", (d['account'], d['provider_id'])).fetchone()

    def _local(self, lo):
        return self.db.execute("SELECT * FROM file_locators WHERE type='local' AND active=1 AND device=? AND volume=? AND file_id=?",
                               (lo['device'], lo['volume'], lo['file_id'])).fetchone()

    def _path(self, pa):
        return self.db.execute("SELECT * FROM file_locators WHERE type='path' AND active=1 AND device=? AND path_key=?", (pa['device'], pa['key'])).fetchone()

    def _bind(self, oid, ltype, loc, now):
        if ltype == 'drive':
            args = (oid, 'drive', loc['account'], loc['provider_id'], None, None, None, None, None, None)
        elif ltype == 'local':
            args = (oid, 'local', None, None, loc['device'], loc['volume'], loc['file_id'], loc['created_utc'], None, None)
        else:
            args = (oid, 'path', None, None, loc['device'], None, None, None, loc['key'], loc['show'])
        self.db.execute('INSERT INTO file_locators(object_id, type, account, provider_id, device, volume, file_id, created_utc, path_key, path_show,'
                        ' active, since, created_ns) VALUES(?,?,?,?,?,?,?,?,?,?,1,?,?)', args + (now, loc.get('created_ns')))

    def _history(self, oid, loc, now, until):
        """An observation OLDER than the active locator of that kind (a delayed delivery) is written into the history of the locators (active=0,
        since..until) and changes nothing that is active: the move A -> B is not undone by a late sighting at A."""
        if not self.db.execute("SELECT 1 FROM file_locators WHERE object_id=? AND type='path' AND device=? AND path_key=? AND since=?",
                               (oid, loc['device'], loc['key'], now)).fetchone():
            self.db.execute('INSERT INTO file_locators(object_id, type, device, path_key, path_show, active, since, until) VALUES(?,?,?,?,?,0,?,?)',
                            (oid, 'path', loc['device'], loc['key'], loc['show'], now, until))

    def _close(self, row, now):
        self.db.execute('UPDATE file_locators SET active=0, until=? WHERE id=?', (now, row['id']))

    def _identity(self, oid):
        strong = self.db.execute("SELECT 1 FROM file_locators WHERE object_id=? AND active=1 AND (type='drive' OR (type='local' AND created_utc IS NOT NULL))", (oid,)).fetchone()
        self.db.execute('UPDATE objects SET identity=? WHERE id=?', ('stable' if strong else 'provisional', oid))

    def _same(self, a, b):
        """The keeper's own doubt: files.possibly-same, never a merge (п. 3.2)."""
        if a != b:
            self.s.put_link(self.s.addr(a), self.s.addr(b), 'files.possibly-same', 'related', 'module:files', 'files.identity.v1')

    def _last_version(self, oid):
        rows = self.s.versions(oid)
        keys = current_keys(rows)
        pick = [r for r in rows if r['version_key'] in keys] or sorted(rows, key=lambda r: r['modified_utc'] or '')[-1:]
        return pick[0] if pick else None

    @staticmethod
    def _matches(last, ver) -> bool:
        """Size and sha256/md5 equal (п. 3.2). If a hash exists on EITHER side, a hash must be comparable and equal: a stable identity is not
        given for the size alone. Without any hash the sizes must be present on both sides and equal."""
        if last is None or ver is None:
            return False
        for k in ('size', 'sha256', 'md5'):
            if last[k] is not None and ver.get(k) is not None and last[k] != ver[k]:
                return False
        hashes = [k for k in ('sha256', 'md5') if last[k] is not None or ver.get(k) is not None]
        if hashes:
            return any(last[k] is not None and ver.get(k) is not None for k in hashes)
        return last['size'] is not None and ver.get('size') is not None

    def locate(self, ev: dict, obj: dict, ver, create=True):
        """-> object id (or None for create=False when nothing is known). The rules of SPEC §3.4c п. 3.2."""
        s, now = self.s, ev['observed_utc']
        locs = parse_locators(obj)
        if obj.get('addr') is not None:
            if any(k in obj for k in ('drive', 'local', 'path')):
                raise Refused('bad_locator')
            try:
                oid = s.parse_addr(obj['addr'])
            except Refused:
                raise Refused('bad_event')
            if not self.db.execute('SELECT 1 FROM objects WHERE id=?', (oid,)).fetchone():
                raise Refused('bad_event')
            return oid
        if not locs:
            raise Refused('bad_locator')
        drive, local, path = locs.get('drive'), locs.get('local'), locs.get('path')
        A = self._drive(drive) if drive else None
        B = self._local(local) if local else None
        P = self._path(path) if path else None
        strong = bool(drive) or bool(local and local['created_utc'])
        target, reused = None, None
        if A:
            target = A['object_id']
        elif B:
            if ((local['created_ns'] is not None and B['created_ns'] is not None and local['created_ns'] != B['created_ns'])
                    or (local['created_utc'] and B['created_utc'] and local['created_utc'] != B['created_utc'])):
                reused = B                                    # the OS gave the file_id to another file (п. 3.2)
            else:
                target = B['object_id']
        if target is None and not reused and P is not None:
            owner = self.db.execute('SELECT identity FROM objects WHERE id=?', (P['object_id'],)).fetchone()['identity']
            if not strong:
                target = P['object_id']                       # the same path again, nothing stronger in the event
            elif owner == 'provisional' and self._matches(self._last_version(P['object_id']), ver):
                target = P['object_id']                       # a provisional object takes the stronger locator only if size/hash agree
        if not create:
            return target
        if target is None:
            if reused:
                self._close(reused, now)
                self._identity(reused['object_id'])
            target = s.new_object('stable' if strong else 'provisional', 'live', now)
            for t, loc in (('drive', drive), ('local', local)):
                if loc:
                    self._bind(target, t, loc, now)
            late = P is not None and now < P['since']        # the holder of the path was observed there later than this event
            if P is not None and not late:
                self._close(P, now)                           # the path now belongs to the new file
                self._same(target, P['object_id'])
            if path:
                if late:
                    self._history(target, path, now, P['since'])
                else:
                    self._bind(target, 'path', path, now)
            if reused:
                self._same(target, reused['object_id'])
            self._identity(target)
            return target
        # an existing object: bind what the event brings and what is free
        if drive and not A:
            self._bind(target, 'drive', drive, now)
        if local:
            if B is None and not reused:
                self._bind(target, 'local', local, now)
            elif B is not None and B['object_id'] != target:
                self._same(target, B['object_id'])   # drive -> A, local -> B: no merge (п. 3.2)
            elif B is not None:
                # Upgrade old precision in place; a legacy observation never erases exact birth time.
                self.db.execute('UPDATE file_locators SET created_utc=COALESCE(created_utc, ?), created_ns=COALESCE(created_ns, ?) WHERE id=?',
                                (local['created_utc'], local['created_ns'], B['id']))
        if path:
            mine = self.db.execute("SELECT * FROM file_locators WHERE object_id=? AND type='path' AND active=1 AND device=?", (target, path['device'])).fetchall()
            newer = [o['since'] for o in mine if o['since'] > now]       # the file was already seen elsewhere LATER than this event
            if P is None:
                if newer:
                    self._history(target, path, now, min(newer))         # a delayed sighting at the old place: history only
                else:
                    for old in mine:
                        self._close(old, now)         # a file lives at one path per device: it moved
                    self._bind(target, 'path', path, now)
            elif P['object_id'] != target:
                if now < P['since'] or newer:
                    self._history(target, path, now, min(newer + [P['since']]))   # older than who holds the path / than our own position: no change
                else:
                    self._close(P, now)
                    self._same(target, P['object_id'])
                    self._identity(P['object_id'])
                    for old in mine:
                        self._close(old, now)
                    self._bind(target, 'path', path, now)
        self._identity(target)
        return target

    # --- the event (п. 4.4) ------------------------------------------------------------------------------------------------------------------
    def process(self, store, ev, raw, path):
        return self._apply(store, ev, raw, path, 'use')

    def process_bind(self, store, ev, raw, path):
        return self._apply(store, ev, raw, path, 'bind')

    def _apply(self, store, ev, raw, path, mode):
        embedded_card = None
        if 'embedded' in raw:
            if mode != 'use' or ev['type'] not in ('discover', 'read', 'write') or 'result' in raw:
                raise Refused('bad_event')
            embedded_card = embedded.validate(raw['embedded'])
            # In-file identity is never a locator; require the independently observed place.
            if not isinstance(raw.get('object'), dict) or raw['object'].get('addr') is not None:
                raise Refused('bad_event')
        if 'result' in raw:
            return self._result(store, ev, raw, path)
        obj = raw.get('object')
        if not isinstance(obj, dict) or len(canonical(obj)) > 4096:
            raise Refused('bad_event')
        if mode == 'bind':   # only a link: the card is not touched (no state, title, version, last_seen, history)
            oid = self.locate(ev, obj, None)
            store.link_mention(store.addr(oid), ev['message'], f'files.catalog-bind.{"agent." if path == "agent" else ""}v1', ev['observed_utc'])
            link, st = store.put_link(ev['message'], store.addr(oid), 'files.mentions', 'mentions', 'module:' + MODULE,
                                      f'files.catalog-bind.{"agent." if path == "agent" else ""}v1')
            return {'obj': oid, 'version_key': None, 'link': None if st == 'blocked' else link, 'flags': []}
        ver = parse_version(raw.get('version'))
        if raw.get('version') is not None and ver is None and not isinstance(raw.get('version'), dict):
            raise Refused('bad_event')
        oid = self.locate(ev, obj, ver)
        db, now = self.db, ev['observed_utc']
        store.apply_state(oid, 'missing' if ev.get('gone') else 'live', now)
        name = obj.get('name')
        if isinstance(name, str) and name.strip():
            store.set_title(oid, re.sub(r'\s+', ' ', name).strip()[:NAME_MAX], 'name')
        elif 'path' in obj:
            row = db.execute('SELECT title_src FROM objects WHERE id=?', (oid,)).fetchone()
            if row['title_src'] != 'name':
                show = parse_locators({'path': obj['path']})['path']['show']
                store.set_title(oid, show.replace('\\', '/').rstrip('/').rsplit('/', 1)[-1][:NAME_MAX], 'path')
        key = None
        if ver:
            key = ver['version_key']
            if key.startswith(('meta:', 'meta-ns:')):   # a weak event after the hash version of the same size and time: it is that version (no second one)
                strong = db.execute('SELECT version_key FROM versions WHERE object_id=? AND sha256 IS NOT NULL AND size=? AND mtime_utc=? AND mtime_ns IS ?',
                                    (oid, ver['size'], ver.get('mtime_utc') or ver.get('modified_utc'), ver.get('mtime_ns'))).fetchone()
                if strong:
                    key = ver['version_key'] = strong['version_key']
                    ver['strength'] = 'strong'
            if key.startswith('sha256:') and 'size' in ver and (ver.get('mtime_utc') or ver.get('modified_utc')):
                weak = weak_key(ver)
                if db.execute('SELECT 1 FROM versions WHERE object_id=? AND version_key=?', (oid, weak)).fetchone():
                    store.rekey_version(oid, weak, key)    # a weak version is promoted, not duplicated (п. 3.3)
            store.add_version(oid, ver, now if ev['type'] in ('read', 'write', 'discover') else None)
        if embedded_card is not None:
            embedded.ingest(store, oid, embedded_card, path)
        link, flags = None, []
        by, agent = 'module:' + MODULE, path == 'agent'
        if ev['type'] == 'use':
            to = ev['message'] or ev['chat']
            link, st = store.put_link(store.addr(oid), to, 'files.used-in', 'related', by, f'files.use.{"agent." if agent else ""}v1', version_key=key, bump=True)
            if st == 'blocked':
                link = None   # a rejected pair: the agent must not think that a link was put
            if not key or not db.execute("SELECT 1 FROM events WHERE object_id=? AND type IN ('read','write') AND version_key=?", (oid, key)).fetchone():
                flags.append('unverified_version')
        return {'obj': oid, 'version_key': key, 'link': link, 'flags': flags}

    def _result(self, store, ev, raw, path):
        """Immutable evidence, referenced by already recorded events in this environment only.
        No locator, identity, version or last-read update is inferred from this explicit use.
        """
        refs = raw.get('result')
        if (ev['type'] != 'use' or not ev['purpose'] or not ev['message'] or
                not isinstance(refs, dict) or set(refs) != {'source_event', 'output_event'} or
                any(k in raw for k in ('object', 'version', 'fragment', 'gone'))):
            raise Refused('bad_event')
        store.msg_ref(ev['message'])
        rows = []
        for name, kind in (('source_event', 'read'), ('output_event', 'write')):
            eid = refs[name]
            if not isinstance(eid, str) or not re.fullmatch(r'[0-9a-f]{32}', eid):
                raise Refused('bad_event')
            row = self.db.execute('SELECT e.* FROM events e JOIN objects o ON o.id=e.object_id WHERE e.event_id=?', (eid,)).fetchone()
            if not row or row['type'] != kind or not row['version_key']:
                raise Refused('bad_event')
            rows.append(row)
        source, output = rows
        if source['object_id'] == output['object_id']:
            raise Refused('bad_event')  # in-place derivation needs a separate version-to-version contract
        frm, to = store.addr(output['object_id']), store.addr(source['object_id'])
        a, b = sorted((frm, to))
        existing = self.db.execute("SELECT type, from_addr, to_addr FROM links WHERE end_a=? AND end_b=? AND base='related' AND deleted=0", (a, b)).fetchone()
        if existing and (existing['type'] != 'files.derived-from' or existing['from_addr'] != frm or existing['to_addr'] != to):
            raise Refused('bad_event')  # never steal a possibly-same/other pair
        link, state = store.put_link(frm, to, 'files.derived-from', 'related', 'module:files',
                                     'files.result.' + ('agent.' if path == 'agent' else '') + 'v1')
        if state != 'blocked':
            prior = self.db.execute('SELECT 1 FROM file_provenance WHERE source_event=? AND output_event=? AND message=? AND purpose=?',
                                    (source['event_id'], output['event_id'], ev['message'], ev['purpose'])).fetchone()
            if not prior and self.db.execute('SELECT COUNT(*) FROM file_provenance WHERE link_id=?', (link,)).fetchone()[0] >= 100:
                raise Refused('history_full')
            inserted = self.db.execute('INSERT OR IGNORE INTO file_provenance VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
                            (source['object_id'], output['object_id'], link, source['event_id'], output['event_id'],
                             source['version_key'], output['version_key'], source['fragment_json'], ev['message'],
                             ev['purpose'], ev['job_id'], ev['event_id'], path)).rowcount
            if inserted and state != 'created':
                self.db.execute('UPDATE links SET rev=rev+1, change_seq=? WHERE id=?', (store._next_seq(), link))
        ev['fragment'] = json.loads(source['fragment_json'] or 'null')
        return {'obj': source['object_id'], 'version_key': source['version_key'],
                'link': link if state != 'blocked' else None, 'flags': []}

    @staticmethod
    def _flat(args: dict) -> dict:
        """The flat arguments of `resolve` -> the locators of an event."""
        obj = {}
        if args.get('account') is not None or args.get('provider_id') is not None:
            obj['drive'] = {'account': args.get('account'), 'provider_id': args.get('provider_id')}
        if args.get('volume') is not None or args.get('file_id') is not None:
            obj['local'] = {'device': args.get('device'), 'volume': args.get('volume'), 'file_id': args.get('file_id'), 'created_utc': args.get('created_utc'), 'created_ns': args.get('created_ns')}
        if args.get('path') is not None:
            obj['path'] = {'device': args.get('device'), 'path': args.get('path')}
        return obj

    def resolve(self, args: dict) -> dict:
        oid = self.locate({'observed_utc': ''}, self._flat(args), None, create=False)
        if not oid:
            return {'addr': None, 'identity': None, 'state': None}
        row = self.db.execute('SELECT identity, state FROM objects WHERE id=?', (oid,)).fetchone()
        return {'addr': self.s.addr(oid), 'identity': row['identity'], 'state': row['state']}

    def place(self, oid) -> dict:
        rows = self.db.execute('SELECT * FROM file_locators WHERE object_id=? AND active=1', (oid,)).fetchall()
        by = {r['type']: r for r in rows}
        if 'path' in by:
            show = by['path']['path_show']
            place = f"{by['path']['device']}:" + ('(путь скрыт)' if secret_reason(show) else show)   # a path that looks like a secret is not returned
        elif 'drive' in by:
            place = 'drive:' + by['drive']['account']
        elif 'local' in by:
            place = 'local:' + by['local']['device']
        else:
            place = ''
        return {'place': place}

    # --- catalog_bind (п. 6.2, 6.4) ---------------------------------------------------------------------------------------------------------
    @staticmethod
    def generic(name: str) -> bool:
        return any(fnmatch.fnmatchcase(name, p) for p in GENERIC_NAMES)

    def catalog_bind(self, items: list, path: str, now: str | None = None) -> dict:
        """items: [{ev_id, msg_addr, kind, name}]. A name does not make an object. files.mentions (message -> file) is written only when the
        keeper has exactly ONE live object of that name and the name is not a common one. Answer as `observe`."""
        now = now or now_utc()
        results = []
        for i, it in enumerate(items):
            if not isinstance(it, dict) or it.get('kind') != 'file' or not isinstance(it.get('name'), str) or not isinstance(it.get('ev_id'), str) \
                    or not it['ev_id'] or len(it['ev_id']) > 200:
                results.append({'i': i, 'ok': False, 'code': 'bad_event'})
                continue
            try:
                self.s.msg_ref(it.get('msg_addr'))
            except Refused:
                results.append({'i': i, 'ok': False, 'code': 'bad_event'})
                continue
            name = norm_text(it['name'])
            if not name or self.generic(name):
                results.append({'i': i, 'ok': False, 'code': 'skipped_generic'})
                continue
            eid = hashlib.sha256(f"catalog-bind\n{it['ev_id']}\n{MODULE}".encode()).hexdigest()[:32]
            prior = self.db.execute('SELECT result_json FROM events WHERE event_id=?', (eid,)).fetchone()
            if prior:                                             # replay still obeys current exclusions
                try:
                    self.s.policy.guard({'object': {'addr': json.loads(prior['result_json'])['addr']}})
                except Refused as exc:
                    results.append({'i': i, 'ok': False, 'code': exc.code})
                    continue
                results.append({'i': i, 'ok': True, **json.loads(prior['result_json']), 'dup': True})
                continue
            hits = self.db.execute("SELECT id FROM objects WHERE norm_title=? AND state='live'", (name,)).fetchall()
            if len(hits) != 1:
                results.append({'i': i, 'ok': False, 'code': 'skipped_ambiguous' if hits else 'skipped_unknown'})
                continue
            evt = {'contract': 1, 'event_id': eid, 'type': 'bind', 'observed_utc': now, 'tool': 'catalog-bind', 'tool_version': '1',
                   'message': it['msg_addr'], 'object': {'addr': self.s.addr(hits[0]['id'])}}
            r = self.s.observe([evt], self.process_bind, path, internal=True)['results'][0]
            r['i'] = i
            results.append(r)
        for r in results:
            if not r['ok'] and r['code'].startswith('skipped'):
                self.s.count_error(r['code'])
        return {'results': results, 'counts': self.s.tally(results)}


# --- relay handler -----------------------------------------------------------------------------------------------------------------------
class Keeper:
    def __init__(self, root, env: str, limits=None):
        self.store = CardStore(root, env, MODULE, KIND, SCHEMA + embedded.SCHEMA, limits)
        self.files = Files(self.store)
        self.policy = Exclusions(self)
        self.enrichment = Enrichment(self.store, self.policy)
        self.store.enrichment = self.enrichment

    def exclusion_keys(self, obj):
        locs = parse_locators(obj)
        keys, ids = [], set()
        if obj.get('addr') is not None:
            ids.add(self.store.parse_addr(obj['addr']))
        for kind, loc in locs.items():
            if kind == 'path':
                keys.append(['path', loc['device'], folder_key(loc['key'])])
                row = self.files._path(loc)
            elif kind == 'drive':
                keys.append(['drive', loc['account'], loc['provider_id']])
                row = self.files._drive(loc)
            else:
                keys.append(['local', loc['device'], loc['volume'], loc['file_id']])
                row = self.files._local(loc)
            if row:
                ids.add(row['object_id'])
        for oid in ids:
            keys.append(['object', oid])
            for row in self.store.db.execute('SELECT * FROM file_locators WHERE object_id=?', (oid,)):
                if row['type'] == 'path':
                    keys.append(['path', row['device'], folder_key(row['path_key'])])
                elif row['type'] == 'drive':
                    keys.append(['drive', row['account'], row['provider_id']])
                else:
                    keys.append(['local', row['device'], row['volume'], row['file_id']])
        return keys

    def exclusion_rule(self, args):
        if args.get('kind') != 'folder':
            raise Refused('bad_request')
        loc = parse_locators({'path': {'device': args.get('device'), 'path': args.get('value')}})['path']
        key = folder_key(loc['key'])
        if not (key.startswith('/') or re.match(r'^[a-z]:/', key)) or key in ('/', '//') or re.fullmatch(r'[a-z]:/?', key):
            raise Refused('bad_locator')
        return 'folder', [loc['device'], key]

    def exclusion_list(self, args):
        return self.policy.list()

    def exclusion_set(self, args):
        return self.policy.set(args)

    def exclusion_remove(self, args):
        return self.policy.remove(args)

    def close(self):
        self.store.close()

    def _observe(self, args, path):
        return self.store.observe(self.store.parse_batch(args.get('events'), 'events'), self.files.process, path)

    def observe_agent(self, args):
        return self._observe(args, 'agent')

    def catalog_bind_agent(self, args):
        return self.files.catalog_bind(self.store.parse_batch(args.get('items'), 'items'), 'agent')

    def resolve(self, args):
        return self.files.resolve(args)

    def enrichment_status(self, args):
        return self.enrichment.status(args)

    def enrichment_pause(self, args):
        return self.enrichment.pause(args)

    def enrichment_retry(self, args):
        return self.enrichment.retry(args)

    def annotate(self, args):
        return self.store.annotate(args)

    def description_history(self, args):
        return self.store.description_history(args)

    def obj_get(self, args):
        addr = self.store.normal_addr(args.get('addr'))
        from aiwb_objaddr import remote
        distant = remote(addr)
        if distant is not None: return distant
        oid = self.store.parse_addr(addr)
        card = self.store.card(addr, self.files.place(oid))
        card['embedded_proposals'] = embedded.proposals(self.store, oid)
        if card['embedded_proposals']['items']:
            card['tainted'] = True
        return card

    def obj_links(self, args):
        result = self.store.links(args.get('addr'), str(args.get('dir') or 'both'), args.get('limit'), live=args.get('live') is True,
                                before=args.get('before'), state=args.get('state'), show_hidden=args.get('showHidden') is True)
        self._evidence(result['items'])
        return result

    def _evidence(self, items):
        embedded.mark_links(self.store, items)
        for item in items:
            if item.get('type') != 'files.derived-from':
                continue
            rows = self.store.db.execute('SELECT source_event, output_event, source_version, output_version, fragment_json, message, purpose, claimed_job, event_id, path FROM file_provenance WHERE link_id=? ORDER BY rowid LIMIT 101', (item['id'],)).fetchall()
            item['evidence_more'] = len(rows) > 100
            item['evidence'] = []
            for row in rows[:100]:
                ev = dict(row)
                ev['fragment'] = json.loads(ev.pop('fragment_json') or 'null')
                item['evidence'].append(ev)

    def obj_changes(self, args):
        result = self.store.changes(args.get('after'), args.get('limit'))
        self._evidence(result['items'])
        return result

    def status(self, args=None):
        return self.store.status()

    def recent(self, args):
        items = self.store.recent(args.get('limit') or 30)
        for item in items:
            try:
                self.policy.guard({'object': {'addr': item['addr']}})
                item['excluded'] = False
            except Refused as exc:
                if exc.code != 'excluded': raise
                item['excluded'] = True
        return {'items': items}

    def proposed(self, args):
        result = self.store.proposed(args.get('limit') or 50)
        embedded.mark_links(self.store, result['items'])
        return result

    def link_follow(self, args):
        return self.store.link_follow(args.get('id'))

    def link_decide(self, args):
        return self.store.link_decide(args.get('id'), args.get('state'))

    def handle(self, request) -> dict:
        action = request.get('action') if isinstance(request, dict) else None
        args = request.get('args') if isinstance(request, dict) else None
        args = args if isinstance(args, dict) else {}
        if action in RELAY_HANDLERS:
            return getattr(self, action)(args)
        raise Refused('bad_request')   # `observe` (page / cli) and everything else is not reachable through the relay


def handle_line(keeper, bound: bool, raw) -> dict:
    """One JSON line of the relay worker -> one answer dict. An error is only a code."""
    try:
        req = json.loads(raw)
    except ValueError:
        return {'ok': False, 'error': 'bad_request'}
    op = req.get('op') if isinstance(req, dict) else None
    if op == 'status':
        if not bound:
            return {'status': {'bound': False}}
        st = keeper.status()
        return {'status': {'bound': True, 'objects': st['objects'], 'events': st['events'], 'links': st['links']}}
    if op != 'call':
        return {'ok': False, 'error': 'bad_request'}
    if not bound:
        return {'ok': False, 'error': 'bad_binding'}
    try:
        return {'ok': True, 'result': keeper.handle({'action': req.get('action'), 'args': req.get('args') or {}})}
    except Refused as exc:
        return {'ok': False, 'error': exc.code}
    except (ValueError, LookupError, TypeError):
        return {'ok': False, 'error': 'bad_request'}
    except Exception:
        return {'ok': False, 'error': 'worker_error'}


def is_bound(environ) -> bool:
    return bool(environ.get('AIWB_ENV')) and environ.get('AIWB_ENV') == environ.get('HOME_RELAY_ENV')


def _read_text(path, stdin):
    data = stdin.read() if path == '-' else Path(path).read_bytes()
    try:
        return data.decode('utf-8')
    except UnicodeDecodeError:
        raise Refused('bad_batch')


def main(argv=None, environ=None, stdin=None, stdout=None) -> int:
    environ = os.environ if environ is None else environ
    ap = argparse.ArgumentParser(prog='keeper.py', allow_abbrev=False)
    ap.add_argument('--root', required=True)
    sub = ap.add_subparsers(dest='cmd', required=True)
    sub.add_parser('relay-handler')
    sub.add_parser('status')
    sub.add_parser('observe').add_argument('file')
    sub.add_parser('catalog-bind').add_argument('file')
    sub.add_parser('resolve').add_argument('args')
    sub.add_parser('get').add_argument('addr')
    lk = sub.add_parser('links')
    lk.add_argument('addr')
    lk.add_argument('--dir', default='both')
    ch = sub.add_parser('changes')
    ch.add_argument('--after', type=int, default=0)
    sub.add_parser('forget').add_argument('addr')
    a = ap.parse_args(argv)
    stdin, stdout = stdin or sys.stdin.buffer, stdout or sys.stdout.buffer
    bound = is_bound(environ)
    if a.cmd == 'relay-handler':
        if not bound:
            print('keeper: this store does not belong to the environment of the worker', file=sys.stderr, flush=True)
        keeper = Keeper(a.root, environ['AIWB_ENV']) if bound else None   # an unbound worker never opens (or creates) the store
        for raw in iter(stdin.readline, b''):
            stdout.write(json.dumps(handle_line(keeper, bound, raw), ensure_ascii=False, separators=(',', ':')).encode() + b'\n')
            stdout.flush()
        return 0
    if not environ.get('AIWB_ENV'):
        print(json.dumps({'ok': False, 'error': 'bad_binding'}))
        return 1
    keeper = None
    try:
        keeper = Keeper(a.root, environ['AIWB_ENV'])
        if a.cmd == 'observe':
            out = keeper._observe({'events': _read_text(a.file, stdin)}, 'cli')
        elif a.cmd == 'catalog-bind':
            out = keeper.files.catalog_bind(keeper.store.parse_batch(_read_text(a.file, stdin), 'items'), 'cli')
        elif a.cmd == 'resolve':
            try:
                args = json.loads(a.args)
            except ValueError:
                raise Refused('bad_request')
            out = keeper.resolve(args if isinstance(args, dict) else {})
        elif a.cmd == 'get':
            out = keeper.obj_get({'addr': a.addr})
        elif a.cmd == 'links':
            out = keeper.obj_links({'addr': a.addr, 'dir': a.dir})
        elif a.cmd == 'changes':
            out = keeper.obj_changes({'after': a.after})
        elif a.cmd == 'forget':
            out = keeper.store.forget(a.addr)
        else:
            out = keeper.status()
    except Refused as exc:
        print(json.dumps({'ok': False, 'error': exc.code}))
        return 1
    finally:
        if keeper is not None:
            keeper.close()
    print(json.dumps(out, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    sys.exit(main())

# SPDX-License-Identifier: AGPL-3.0-or-later
"""Keeper of the business cards of FILES at home (module files 0.1.0; SPEC §3.4c, stage F16d.1).

The canonical card of a file: a permanent opaque id, where it lies (Drive, a device volume, a path), which versions were seen,
what was done with it (discover / read / use / write) and the links. It lives in one SQLite file per person on the home server;
the site carries only end-to-end encrypted envelopes of the module home-relay and never sees a path or a name (§3.4a п. 4.4).

  python keeper.py --root /srv/data/files/<slug> relay-handler        handler of the relay worker (JSON lines on stdin/stdout)
  python keeper.py --root ... observe FILE|-                          a package of events (JSON list) -> result per item
  python keeper.py --root ... resolve '{"path": {...}}'               find without creating
  python keeper.py --root ... get ADDR | links ADDR [--dir D] | changes [--since N] | status
  python keeper.py --root ... forget ADDR                             delete an object with all it holds (SPEC §3.4c п. 7)
  python keeper.py --root ... catalog-bind FILE|-                     candidates of the register (catalog_job_list items) -> links

The environment comes only from AIWB_ENV (the env file of the hub); the worker's HOME_RELAY_ENV must be the same, else every
call is `not_bound` (the relay handler answers `bad_binding`-class refusals; SPEC §3.4c п. 2.3). The environment is never an argument.

Locators (п. 3.2): drive {account, provider_id}; local {device, volume, file_id, [ctime_utc]}; path {device, path} - the path is a
TEMPORARY key: an object that has only it is `identity: provisional`. No auto-merge by name, path or hash: a doubt is the link
`files.possibly-same` in state proposed. Everything that comes from a file or an adapter is untrusted data.
"""
from __future__ import annotations

import sys

sys.dont_write_bytecode = True  # this folder is part of the signed module

import argparse  # noqa: E402
import hashlib  # noqa: E402
import io  # noqa: E402
import json  # noqa: E402
import os  # noqa: E402
import re  # noqa: E402
from pathlib import Path  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent))
from cardstore import CardStore, Refused, canonical, current_keys, norm_text, norm_ts, now_utc  # noqa: E402

MODULE, KIND = 'files', 'file'
ACTIONS = ('observe', 'resolve', 'obj_get', 'obj_links', 'obj_changes', 'status')   # the six of the manifest (SPEC §3.4c п. 4.1)
PAGE_ACTIONS = ACTIONS + ('link_state',)          # the person's page may also confirm or reject a link (п. 5.3)
AGENT_ACTIONS = ACTIONS
AGENT_HANDLERS = {'observe': 'agent_observe'}     # an agent's observe is always an agent's claim (п. 4.4)
ACCOUNT_RE = re.compile(r'[0-9a-f]{12}')
PROVIDER_RE = re.compile(r'[A-Za-z0-9_-]{1,128}')
DEVICE_RE = re.compile(r'[A-Za-z0-9._:-]{1,64}')
SHA_RE = re.compile(r'[0-9a-f]{64}')
NAME_MAX, PATH_MAX = 255, 1024
RULE_USE, RULE_SAME, RULE_CATALOG = 'files.use.v1', 'files.possibly-same.v1', 'files.catalog.v1'


def norm_path(path: str) -> str:
    """`\\` -> `/`, no trailing `/`; on Windows (drive letter or UNC) case is not significant (SPEC §3.4c п. 3.2)."""
    p = str(path).replace('\\', '/')
    p = re.sub(r'(?<=.)/+$', '', p)
    return p.casefold() if re.match(r'^(?:[A-Za-z]:|//)', p) else p


def _str(v, rx, code, maxlen=None):
    if not isinstance(v, str) or not v or (maxlen and len(v) > maxlen) or (rx and not rx.fullmatch(v)):
        raise Refused(code)
    return v


def locators_of(obj: dict) -> dict:
    """The locators an event names -> {type: (key, data)}. Keys are canonical strings; raises Refused('bad_locator')."""
    out = {}
    d = obj.get('drive')
    if d is not None:
        if not isinstance(d, dict):
            raise Refused('bad_locator')
        out['drive'] = (f"{_str(d.get('account'), ACCOUNT_RE, 'bad_locator')}:{_str(d.get('provider_id'), PROVIDER_RE, 'bad_locator')}", {})
    lo = obj.get('local')
    if lo is not None:
        if not isinstance(lo, dict):
            raise Refused('bad_locator')
        data = {}
        if lo.get('ctime_utc') is not None:
            data['ctime_utc'] = norm_ts(lo['ctime_utc'], 'bad_locator')
        out['local'] = (':'.join((_str(lo.get('device'), DEVICE_RE, 'bad_locator'), _str(lo.get('volume'), DEVICE_RE, 'bad_locator'),
                                  _str(lo.get('file_id'), DEVICE_RE, 'bad_locator'))), data)
    pa = obj.get('path')
    if pa is not None:
        if not isinstance(pa, dict):
            raise Refused('bad_locator')
        dev = _str(pa.get('device'), DEVICE_RE, 'bad_locator')
        out['path'] = (dev + '|' + norm_path(_str(pa.get('path'), None, 'bad_locator', PATH_MAX)), {})
    return out


def version_of(v, observed: str):
    """version of an event -> (key, strength, modified_utc, data) or None (unknown version is allowed, SPEC §3.4c п. 3.3)."""
    if v is None:
        return None
    if not isinstance(v, dict):
        raise Refused('bad_version')
    mod = norm_ts(v['modified_utc'], 'bad_version') if v.get('modified_utc') is not None else (
        norm_ts(v['mtime_utc'], 'bad_version') if v.get('mtime_utc') is not None else None)
    size = v.get('size')
    if size is not None and (type(size) is not int or size < 0):
        raise Refused('bad_version')
    data = {k: v[k] for k in ('md5',) if isinstance(v.get(k), str) and re.fullmatch(r'[0-9a-fA-F]{32}', v[k])}
    if size is not None:
        data['size'] = size
    if v.get('revision') is not None:
        return 'drive:' + _str(v['revision'], PROVIDER_RE, 'bad_version'), 'strong', mod, data
    if v.get('sha256') is not None:
        return 'sha256:' + _str(v['sha256'], SHA_RE, 'bad_version'), 'strong', mod, {**data, 'sha256': v['sha256']}
    if size is not None and mod:
        return f'meta:{size}:{mod}', 'weak', mod, data
    return None


class Files:
    def __init__(self, store: CardStore):
        self.s = store

    # --- locator work ---------------------------------------------------------------------------------------------------------
    def _holder(self, ltype: str, key: str):
        r = self.s.db.execute("SELECT * FROM locators WHERE type=? AND key=? AND state='active'", (ltype, key)).fetchone()
        if r is None and ltype == 'drive':
            r = self.s.db.execute("SELECT * FROM locators WHERE type='drive' AND key=?", (key,)).fetchone()
        return r

    def _bind(self, oid, ltype, key, data, now):
        self.s.db.execute('INSERT INTO locators(obj_id, type, key, state, data, created) VALUES(?,?,?,?,?,?)', (oid, ltype, key, 'active', json.dumps(data), now))

    def _strong(self, oid) -> bool:
        return bool(self.s.db.execute("SELECT 1 FROM locators WHERE obj_id=? AND type IN ('drive','local') AND state='active'", (oid,)).fetchone())

    def _recompute(self, oid):
        """identity: stable while an active strong locator exists; provisional only for path-only objects."""
        ident = 'stable' if self._strong(oid) else 'provisional'
        self.s.db.execute('UPDATE objects SET identity=? WHERE id=?', (ident, oid))

    def _reused(self, holder, lo_data: dict, event_version) -> bool:
        """A local file_id handed out again by the OS (п. 3.2): size AND creation time both given and both differ from the
        last known - another file. Without either of them there is no proof and the object stays the same."""
        old = json.loads(holder['data'] or '{}')
        if not event_version or 'size' not in event_version[3] or 'ctime_utc' not in lo_data or 'ctime_utc' not in old:
            return False
        cur = self.s.versions(holder['obj_id'])
        keys = current_keys(cur)
        sizes = {json.loads(v['data']).get('size') for v in cur if v['version_key'] in keys}
        sizes.discard(None)
        if not sizes:
            return False
        return event_version[3]['size'] not in sizes and lo_data['ctime_utc'] != old['ctime_utc']

    @staticmethod
    def _keep(notes: dict, value):
        if value == 'created' or 'possibly_same' not in notes:
            notes['possibly_same'] = value

    def _possibly_same(self, new_id, old_id):
        return self.s.put_link(self.s.addr(new_id), self.s.addr(old_id), 'files.possibly-same', 'related', 'module:files', RULE_SAME)

    def _path_missing(self, oid, key):
        self.s.db.execute("UPDATE locators SET state='missing' WHERE obj_id=? AND type='path' AND key=? AND state='active'", (oid, key))

    # --- the identity of an object of an event ---------------------------------------------------------------------------------
    def resolve_obj(self, ev: dict, obj: dict, version, create=True):
        """-> (object id or None, notes). Inside the transaction. create=False is `resolve`: nothing is written."""
        s, now, notes = self.s, ev['observed_utc'], {}
        if obj.get('addr') is not None:
            oid, _ = s.parse_addr(obj['addr'])
            if not s.db.execute('SELECT 1 FROM objects WHERE id=?', (oid,)).fetchone():
                raise Refused('not_found')
            if create:
                for t, (key, data) in locators_of({k: v for k, v in obj.items() if k in ('drive', 'local', 'path')}).items():
                    h = self._holder(t, key)
                    if h is None:
                        self._bind(oid, t, key, data, now)
                    elif h['obj_id'] != oid:
                        raise Refused('locator_conflict')
                self._recompute(oid)
            return oid, notes
        locs = locators_of(obj)
        if not locs:
            raise Refused('no_locator')
        drive, local, path = (locs.get(t) for t in ('drive', 'local', 'path'))
        hd = self._holder('drive', drive[0]) if drive else None
        hl = self._holder('local', local[0]) if local else None
        hp = self._holder('path', path[0]) if path else None
        if hd and hl and hd['obj_id'] != hl['obj_id']:
            raise Refused('locator_conflict')           # two objects claim one file: a person merges, never the keeper
        found = hd or hl
        reused_from = None
        if hl and not hd and self._reused(hl, local[1], version):
            reused_from, found = hl['obj_id'], None     # the OS gave the file_id to another file: a new object + possibly-same
            if create:
                s.db.execute("UPDATE locators SET state='released' WHERE id=?", (hl['id'],))
                self._recompute(reused_from)
                hl = None
        if not create:
            if found:
                return found['obj_id'], notes
            return (hp['obj_id'] if hp and not (drive or local) else None), notes
        if found:
            oid = found['obj_id']
            for t, h, loc in (('drive', hd, drive), ('local', hl, local), ('path', hp, path)):
                if not loc:
                    continue
                if h is None:
                    self._bind(oid, t, loc[0], loc[1], now)
                elif h['obj_id'] != oid:
                    if t == 'path':       # the path now belongs to this file; the other object keeps only its own strong locators
                        self._path_missing(h['obj_id'], loc[0])
                        self._bind(oid, t, loc[0], loc[1], now)
                        self._keep(notes, self._possibly_same(oid, h['obj_id']))
                        self._recompute(h['obj_id'])
                    else:
                        raise Refused('locator_conflict')
                elif t == 'local' and loc[1]:
                    s.db.execute('UPDATE locators SET data=? WHERE id=?', (json.dumps({**json.loads(h['data']), **loc[1]}), h['id']))
            self._recompute(oid)
            return oid, notes
        # no strong locator is known yet
        if hp and not (drive or local):
            return hp['obj_id'], notes                  # the same path again, nothing stronger in the event
        if hp and not reused_from and not self._strong(hp['obj_id']):   # a provisional object of this path takes the stronger locator
            oid = hp['obj_id']
            for t, loc in (('drive', drive), ('local', local)):
                if loc:
                    self._bind(oid, t, loc[0], loc[1], now)
            self._recompute(oid)
            return oid, notes
        oid = s.new_object(KIND, 'stable' if (drive or local) else 'provisional', 'live', now,
                           title=self._title(obj, path), place=self._place(drive, local, path))
        for t, loc in (('drive', drive), ('local', local)):
            if loc:
                self._bind(oid, t, loc[0], loc[1], now)
        if hp:                                          # same path, another strong locator: the old holder keeps only what is its own
            self._path_missing(hp['obj_id'], path[0])
            self._recompute(hp['obj_id'])
            self._keep(notes, self._possibly_same(oid, hp['obj_id']))
        if path:
            self._bind(oid, 'path', path[0], path[1], now)
        if reused_from:
            self._keep(notes, self._possibly_same(oid, reused_from))
            s.db.execute("UPDATE objects SET state='missing' WHERE id=? AND NOT EXISTS (SELECT 1 FROM locators WHERE obj_id=? AND type='drive')", (reused_from, reused_from))
        return oid, notes

    @staticmethod
    def _title(obj: dict, path) -> str:
        name = obj.get('name')
        if isinstance(name, str) and name.strip():
            return re.sub(r'\s+', ' ', name).strip()[:NAME_MAX]
        if path:
            return path[0].split('|', 1)[1].rsplit('/', 1)[-1][:NAME_MAX]
        return ''

    @staticmethod
    def _place(drive, local, path) -> str:
        if path:
            return path[0].replace('|', ':', 1)
        if drive:
            return 'drive:' + drive[0].split(':', 1)[0]
        return 'local:' + local[0].rsplit(':', 1)[0] if local else ''

    # --- the event ---------------------------------------------------------------------------------------------------------------
    def process(self, store, ev: dict, raw: dict) -> dict:
        obj = raw.get('object')
        if not isinstance(obj, dict) or len(canonical(obj)) > 4096:
            raise Refused('bad_object')
        ver = version_of(raw.get('version'), ev['observed_utc'])
        oid, notes = self.resolve_obj(ev, obj, ver)
        db = store.db
        flags = []
        if ev.get('gone'):
            db.execute("UPDATE objects SET state='missing' WHERE id=?", (oid,))   # the locators stay: the file may come back
        else:
            db.execute("UPDATE objects SET state='live' WHERE id=? AND state<>'live'", (oid,))
        title = self._title(obj, locators_of(obj).get('path') if 'path' in obj else None)
        if title and (obj.get('name') or not db.execute('SELECT title FROM objects WHERE id=?', (oid,)).fetchone()[0]):
            db.execute('UPDATE objects SET title=?, norm_title=? WHERE id=?', (title, norm_text(title), oid))
        key = None
        if ver:
            key, strength, mod, data = ver
            store.add_version(oid, key, strength, mod, ev['observed_utc'], data)
        link = None
        if ev['type'] == 'use' or (ev['via'] == 'catalog' and (ev['message'] or ev['chat'])):
            to = ev['message'] or ev['chat']
            if ev['via'] == 'catalog':
                link = store.put_link(store.addr(oid), to, 'files.mentioned-in', 'mentions', 'catalog', RULE_CATALOG)
            else:
                frm = store.addr(oid) + ('@' + key if key else '')
                link = store.put_link(frm, to, 'files.used-in', 'related', 'agent' if ev['actor'] == 'agent' else 'person', RULE_USE)
                if not key or not db.execute("SELECT 1 FROM events WHERE obj_id=? AND type IN ('read','write') AND version_key=?", (oid, key)).fetchone():
                    flags.append('unverified_version')
        ident = db.execute('SELECT identity FROM objects WHERE id=?', (oid,)).fetchone()[0]
        out = {'obj': oid, 'version': key, 'identity': ident, 'flags': flags, 'link': link}
        if notes.get('possibly_same'):
            out['possibly_same'] = notes['possibly_same']
        return out

    @staticmethod
    def _flat(args: dict) -> dict:
        """The flat arguments of the agent action (account, provider_id, device, volume, file_id, path) -> the locators of an event."""
        obj = {k: v for k, v in args.items() if k in ('drive', 'local', 'path') and isinstance(v, dict)}
        if 'account' in args or 'provider_id' in args:
            obj['drive'] = {'account': args.get('account'), 'provider_id': args.get('provider_id')}
        if 'volume' in args or 'file_id' in args:
            obj['local'] = {'device': args.get('device'), 'volume': args.get('volume'), 'file_id': args.get('file_id')}
        if isinstance(args.get('path'), str):
            obj['path'] = {'device': args.get('device'), 'path': args['path']}
        return obj

    def resolve(self, args: dict) -> dict:
        obj = self._flat(args)
        ev = {'observed_utc': ''}
        oid, _ = self.resolve_obj(ev, obj, None, create=False)
        if not oid:
            return {'addr': None, 'identity': None}
        row = self.s.db.execute('SELECT identity FROM objects WHERE id=?', (oid,)).fetchone()
        return {'addr': self.s.addr(oid), 'identity': row['identity']}

    # --- catalog-bind (п. 6.2) ----------------------------------------------------------------------------------------------------
    def catalog_bind(self, items, now: str) -> dict:
        """Candidates of the register (catalog_job_list items, kind file only). A name does not make an object; it binds only when
        the keeper has exactly ONE live object of that name: files.mentioned-in from it to the message of the evidence."""
        out = {'candidates': 0, 'replayed': 0, 'linked': 0, 'exists': 0, 'blocked': 0, 'ambiguous': 0, 'unknown': 0, 'no_addr': 0, 'refused': 0}
        for c in items if isinstance(items, list) else []:
            if not isinstance(c, dict) or c.get('kind') != 'file' or not isinstance(c.get('name'), str):
                continue
            out['candidates'] += 1
            hits = self.s.db.execute("SELECT id FROM objects WHERE norm_title=? AND state='live'", (norm_text(c['name']),)).fetchall()
            if not hits:
                out['unknown'] += 1
                continue
            if len(hits) > 1:
                out['ambiguous'] += 1
                continue
            for e in c.get('evidence') or []:
                addr, ev_id = (e or {}).get('addr'), (e or {}).get('id')
                if not isinstance(addr, str) or not isinstance(ev_id, str):
                    out['no_addr'] += 1
                    continue
                eid = hashlib.sha256('\x1f'.join(('catalog-bind', ev_id, MODULE)).encode()).hexdigest()[:32]
                if self.s.db.execute('SELECT 1 FROM events WHERE event_id=?', (eid,)).fetchone():
                    out['replayed'] += 1       # the same evidence was bound before: nothing is written again
                    continue
                res = self.s.observe([{'contract': 1, 'event_id': eid, 'type': 'discover', 'observed_utc': now, 'tool': 'catalog-bind',
                                       'tool_version': '1', 'actor': 'tool', 'via': 'catalog', 'message': addr,
                                       'object': {'addr': self.s.addr(hits[0]['id'])}}], self.process)[0]
                if not res['ok']:
                    out['refused'] += 1
                    continue
                link = res.get('link')
                out['linked' if link == 'created' else 'blocked' if link == 'blocked' else 'exists'] += 1
        return out


# --- relay handler ------------------------------------------------------------------------------------------------------------------
class Keeper:
    def __init__(self, root, env: str, limits=None):
        self.store = CardStore(root, env, MODULE, KIND, limits)
        self.files = Files(self.store)

    def close(self):
        self.store.close()

    def _observe(self, args, forced=None):
        events = args.get('events')
        if isinstance(events, str):                  # the flat schema of an agent action carries the package as a JSON string
            try:
                events = json.loads(events)
            except ValueError:
                raise Refused('bad_batch')
        return {'results': self.store.observe(events, self.files.process, forced)}

    def observe(self, args):
        return self._observe(args)

    def agent_observe(self, args):
        return self._observe(args, {'actor': 'agent', 'via': 'agent-claim'})

    def resolve(self, args):
        return self.files.resolve(args)

    def obj_get(self, args):
        return self.store.card(args.get('addr'))

    def obj_links(self, args):
        return self.store.links(args.get('addr'), str(args.get('dir') or 'both'), args.get('limit'), live=args.get('live') is True, before=args.get('before'))

    def obj_changes(self, args):
        return self.store.changes(args.get('since'), args.get('limit'))

    def status(self, args=None):
        return self.store.status()

    def link_state(self, args):
        return self.store.link_state(args.get('id'), args.get('state'))

    def handle(self, request) -> dict:
        action = request.get('action') if isinstance(request, dict) else None
        args = request.get('args') if isinstance(request, dict) else None
        args = args if isinstance(args, dict) else {}
        if action in PAGE_ACTIONS or action in AGENT_HANDLERS.values():
            return getattr(self, action)(args)
        raise Refused('unknown action')


def handle_line(keeper, bound: bool, raw) -> dict:
    """One JSON line of the relay worker -> one answer dict. An error is only a code."""
    try:
        req = json.loads(raw)
    except ValueError:
        return {'ok': False, 'error': 'bad_request'}
    op = req.get('op') if isinstance(req, dict) else None
    if op == 'status':
        return {'status': {'bound': True, **{k: v for k, v in keeper.status().items() if k in ('objects', 'events', 'links')}} if bound else {'bound': False}}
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


def _read_json(path, stdin):
    data = stdin.read() if path == '-' else Path(path).read_bytes()
    try:
        return json.loads(data.decode('utf-8'))
    except (ValueError, UnicodeDecodeError):
        raise Refused('bad_json')   # not the parser's message: it may quote the text


def main(argv=None, environ=None, stdin=None, stdout=None) -> int:
    environ = os.environ if environ is None else environ
    ap = argparse.ArgumentParser(prog='keeper.py', allow_abbrev=False)
    ap.add_argument('--root', required=True)
    sub = ap.add_subparsers(dest='cmd', required=True)
    sub.add_parser('relay-handler')
    sub.add_parser('status')
    sub.add_parser('observe').add_argument('file')
    sub.add_parser('resolve').add_argument('args')
    sub.add_parser('get').add_argument('addr')
    lk = sub.add_parser('links')
    lk.add_argument('addr')
    lk.add_argument('--dir', default='both')
    ch = sub.add_parser('changes')
    ch.add_argument('--since', type=int, default=0)
    sub.add_parser('forget').add_argument('addr')
    sub.add_parser('catalog-bind').add_argument('file')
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
        print(json.dumps({'ok': False, 'error': 'not_bound'}))
        return 1
    keeper = None
    try:
        keeper = Keeper(a.root, environ['AIWB_ENV'])
        if a.cmd == 'observe':
            out = {'results': keeper.store.observe(_read_json(a.file, stdin), keeper.files.process)}
        elif a.cmd == 'resolve':
            out = keeper.resolve(_read_json('-', io.BytesIO(a.args.encode())))
        elif a.cmd == 'get':
            out = keeper.obj_get({'addr': a.addr})
        elif a.cmd == 'links':
            out = keeper.obj_links({'addr': a.addr, 'dir': a.dir})
        elif a.cmd == 'changes':
            out = keeper.obj_changes({'since': a.since})
        elif a.cmd == 'forget':
            out = keeper.store.forget(a.addr)
        elif a.cmd == 'catalog-bind':
            out = keeper.files.catalog_bind(_read_json(a.file, stdin), now_utc())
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

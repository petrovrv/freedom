# SPDX-License-Identifier: AGPL-3.0-or-later
"""Keeper of the business cards of WEB PAGES at home (module web 0.1.0; SPEC §3.4c, stage F16d.1).

The canonical card of a page: a permanent opaque id, the normalized address, which representations (versions) were seen, what was
done with the page (discover / read / use / write) and the links. It lives in one SQLite file per person on the home server; the
site carries only end-to-end encrypted envelopes of the module home-relay and never sees a URL (§3.4a п. 4.4, §3.4b п. 1.2).
A page is always `tainted`: everything from it and from an adapter is untrusted data.

  python keeper.py --root /srv/data/web/<slug> relay-handler          handler of the relay worker (JSON lines on stdin/stdout)
  python keeper.py --root ... observe FILE|-                          a package of events (JSON list) -> result per item
  python keeper.py --root ... resolve '{"url": "...", "scope": "public"}'    find without creating
  python keeper.py --root ... get ADDR | links ADDR [--dir D] | changes [--since N] | status
  python keeper.py --root ... forget ADDR                             delete an object with all it holds (SPEC §3.4c п. 7)
  python keeper.py --root ... catalog-bind FILE|-                     candidates of the register (catalog_job_list items) -> links

The environment comes only from AIWB_ENV (the env file of the hub); HOME_RELAY_ENV of the worker must be the same, else every call
is refused (SPEC §3.4c п. 2.3). The environment is never an argument.

Secrets (п. 3.4): the filter of SPEC §3.4b п. 4.2 runs on the URL after one and two rounds of percent-decoding (path, parameters,
fragment, userinfo). A hit refuses the WHOLE event as `refused_secret`: the URL is written nowhere - not into the database, not into
a journal, not into the text of an error - and the answer holds only the code and the number of the item in the package. All URLs
of an event are checked before the first write.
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
import urllib.parse  # noqa: E402
from pathlib import Path  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent))
from cardstore import CardStore, Refused, canonical, norm_text, norm_ts, now_utc, secret_reason  # noqa: E402

MODULE, KIND = 'web', 'page'
ACTIONS = ('observe', 'resolve', 'obj_get', 'obj_links', 'obj_changes', 'status')   # the six of the manifest (SPEC §3.4c п. 4.1)
PAGE_ACTIONS = ACTIONS + ('link_state',)          # the person's page may also confirm or reject a link (п. 5.3)
AGENT_ACTIONS = ACTIONS
AGENT_HANDLERS = {'observe': 'agent_observe'}     # an agent's observe is always an agent's claim (п. 4.4)
SCOPE_RE = re.compile(r'public|[0-9a-f]{12}')
TRACKERS = frozenset(['fbclid', 'gclid', 'dclid', 'msclkid', 'mc_cid', 'mc_eid', '_ga', '_gl', 'igshid', 'yclid', 'ref_src'])
DEFAULT_PORTS = {'http': 80, 'https': 443}
URL_MAX, TITLE_MAX = 8192, 200
RULE_USE, RULE_CATALOG = 'web.use.v1', 'web.catalog.v1'
REPRS = ('text', 'html', 'snapshot')


def _is_tracker(name: str) -> bool:
    n = urllib.parse.unquote(name).lower()
    return n.startswith('utm_') or n in TRACKERS


def normalize(url) -> str:
    """SPEC §3.4c п. 3.4: conservative normalization -> norm_url. Raises Refused('bad_url') / Refused('refused_secret').
    Scheme and host lower case, IDN as punycode, default port off, empty path -> `/`; only the parameters of the tracker list
    (utm_*, fbclid, gclid, dclid, msclkid, mc_cid, mc_eid, _ga, _gl, igshid, yclid, ref_src) go, the order and values of the others
    stay; the fragment goes unless it is `#!…` or `#/…` (an application route). The secret filter sees the URL with the fragment."""
    if not isinstance(url, str) or not url or len(url) > URL_MAX or re.search(r'[\x00-\x20\x7f]', url):
        raise Refused('bad_url')
    try:
        p = urllib.parse.urlsplit(url)
        port = p.port
        host = p.hostname
    except ValueError:
        raise Refused('bad_url')
    scheme = p.scheme.lower()
    if scheme not in DEFAULT_PORTS or not host:
        raise Refused('bad_url')
    if '@' in p.netloc:
        raise Refused('refused_secret')                       # userinfo
    kept = [q for q in p.query.split('&') if q and not _is_tracker(q.split('=', 1)[0])]
    query = '&'.join(kept)
    frag = p.fragment
    # the filter reads everything that could be kept or was sent: path, kept parameters AND the fragment (a JWT after `#` is refused)
    probe = f'{scheme}://{p.netloc}{p.path}' + ('?' + query if query else '') + ('#' + frag if frag else '')
    if secret_reason(probe):
        raise Refused('refused_secret')
    try:
        host = host.encode('idna').decode('ascii')
    except UnicodeError:
        raise Refused('bad_url')
    host = host.lower()
    if ':' in host:
        host = '[' + host + ']'
    out = f'{scheme}://{host}' + ('' if port in (None, DEFAULT_PORTS[scheme]) else f':{port}') + (p.path or '/')
    if query:
        out += '?' + query
    if frag.startswith(('!', '/')):
        out += '#' + frag
    return out


def _clean_title(t):
    if t is None:
        return None
    if not isinstance(t, str):
        raise Refused('bad_title')
    t = re.sub(r'\s+', ' ', re.sub(r'[\x00-\x1f\x7f]', ' ', t)).strip()[:TITLE_MAX].strip()
    if secret_reason(t):
        raise Refused('refused_secret')
    return t


def version_of(v, observed: str):
    """version of an event -> (key, strength, modified_utc = fetched_utc, data) or None. The text of the page is never kept."""
    if v is None:
        return None
    if not isinstance(v, dict) or v.get('fetched_utc') is None:
        raise Refused('bad_version')
    fetched = norm_ts(v['fetched_utc'], 'bad_version')
    data = {}
    if v.get('repr') is not None:
        if v['repr'] not in REPRS:
            raise Refused('bad_version')
        data['repr'] = v['repr']
    if v.get('truncated') is not None:
        if type(v['truncated']) is not bool:
            raise Refused('bad_version')
        data['truncated'] = v['truncated']
    if v.get('chars') is not None:
        if type(v['chars']) is not int or v['chars'] < 0:
            raise Refused('bad_version')
        data['chars'] = v['chars']
    for k in ('etag', 'last_modified'):
        if v.get(k) is not None:
            if not isinstance(v[k], str):
                raise Refused('bad_version')
            data[k] = v[k][:200]
    if v.get('sha256') is not None:
        if not isinstance(v['sha256'], str) or not re.fullmatch(r'[0-9a-f]{64}', v['sha256']):
            raise Refused('bad_version')
        return 'sha256:' + v['sha256'], 'strong', fetched, {**data, 'sha256': v['sha256']}
    return 'fetched:' + fetched, 'weak', fetched, data


class Web:
    def __init__(self, store: CardStore):
        self.s = store

    def _scope(self, obj: dict) -> str:
        scope = obj.get('scope', 'public')
        if not isinstance(scope, str) or not SCOPE_RE.fullmatch(scope):
            raise Refused('bad_scope')
        return scope

    def _holder(self, scope: str, norm: str):
        return self.s.db.execute("SELECT * FROM locators WHERE type='url' AND key=? AND state='active'", (scope + '|' + norm,)).fetchone()

    def process(self, store, ev: dict, raw: dict) -> dict:
        obj = raw.get('object')
        if not isinstance(obj, dict) or len(canonical(obj)) > 3 * URL_MAX or ev.get('gone'):
            raise Refused('bad_object')
        # everything that carries a URL or a title is checked BEFORE the first write (a refusal writes nothing)
        norm = scope = None
        if obj.get('addr') is None:
            norm, scope = normalize(obj.get('url')), self._scope(obj)
        aliases = [(k, normalize(obj[k])) for k in ('redirect', 'canonical') if obj.get(k) is not None]
        title = _clean_title(obj.get('title'))
        ver = version_of(raw.get('version'), ev['observed_utc'])
        db, now = store.db, ev['observed_utc']
        catalog = ev['via'] == 'catalog'
        partial = obj.get('uri_partial') is True
        if obj.get('addr') is not None:
            oid, _ = store.parse_addr(obj['addr'])
            if not db.execute('SELECT 1 FROM objects WHERE id=?', (oid,)).fetchone():
                raise Refused('not_found')
        else:
            h = self._holder(scope, norm)
            if h:
                oid = h['obj_id']
            else:
                oid = store.new_object(KIND, 'stable', 'unknown' if catalog else 'live', now, title=title or '', scope=scope, place=norm,
                                       props={'uri_partial': True} if partial else {}, tainted=True)
                db.execute("INSERT INTO locators(obj_id, type, key, state, data, created) VALUES(?,?,?,?,?,?)",
                           (oid, 'url', scope + '|' + norm, 'active', '{}', now))
        if not catalog:
            db.execute("UPDATE objects SET state='live', props='{}' WHERE id=? AND state<>'live'", (oid,))
        if title:
            db.execute('UPDATE objects SET title=?, norm_title=? WHERE id=?', (title, norm_text(title), oid))
        for kind, a_norm in aliases:
            db.execute('INSERT OR IGNORE INTO page_aliases(obj_id, kind, norm_url, observed_utc) VALUES(?,?,?,?)', (oid, kind, a_norm, now))
        key = None
        if ver:
            key, strength, mod, data = ver
            store.add_version(oid, key, strength, mod, now, data)
        link, flags = None, []
        if ev['type'] == 'use' or (catalog and (ev['message'] or ev['chat'])):
            to = ev['message'] or ev['chat']
            if catalog:
                link = store.put_link(store.addr(oid), to, 'web.mentioned-in', 'mentions', 'catalog', RULE_CATALOG)
            else:
                frm = store.addr(oid) + ('@' + key if key else '')
                link = store.put_link(frm, to, 'web.used-in', 'related', 'agent' if ev['actor'] == 'agent' else 'person', RULE_USE)
                if not key or not db.execute("SELECT 1 FROM events WHERE obj_id=? AND type IN ('read','write') AND version_key=?", (oid, key)).fetchone():
                    flags.append('unverified_version')
        return {'obj': oid, 'version': key, 'identity': 'stable', 'flags': flags, 'link': link}

    def resolve(self, args: dict) -> dict:
        h = self._holder(self._scope(args), normalize(args.get('url')))
        return {'addr': self.s.addr(h['obj_id']) if h else None, 'identity': 'stable' if h else None}

    # --- catalog-bind (п. 6.3) ----------------------------------------------------------------------------------------------------
    def catalog_bind(self, items, now: str) -> dict:
        """Candidates of the register (catalog_job_list items, kind web only). The trimmed address of the register already passed the
        filter; a path with `…` is partial and skipped. Otherwise `discover` via catalog (scope public, uri_partial) and
        web.mentioned-in to the message of every evidence. An existing page of the same norm_url in `public` gets the link."""
        out = {'candidates': 0, 'replayed': 0, 'created': 0, 'known': 0, 'linked': 0, 'exists': 0, 'blocked': 0, 'partial': 0, 'no_addr': 0, 'refused': 0}
        for c in items if isinstance(items, list) else []:
            if not isinstance(c, dict) or c.get('kind') != 'web' or not isinstance(c.get('name'), str):
                continue
            out['candidates'] += 1
            if '…' in c['name']:
                out['partial'] += 1
                continue
            try:
                known = self.resolve({'url': c['name'], 'scope': 'public'})['addr'] is not None
            except Refused:
                out['refused'] += 1
                continue
            counted = False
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
                                       'object': {'url': c['name'], 'scope': 'public', 'uri_partial': True}}], self.process)[0]
                if not res['ok']:
                    out['refused'] += 1
                    continue
                if not counted:
                    out['known' if known else 'created'] += 1
                    counted = True
                link = res.get('link')
                out['linked' if link == 'created' else 'blocked' if link == 'blocked' else 'exists'] += 1
        return out


# --- relay handler ------------------------------------------------------------------------------------------------------------------
class Keeper:
    def __init__(self, root, env: str, limits=None):
        self.store = CardStore(root, env, MODULE, KIND, limits)
        self.web = Web(self.store)

    def close(self):
        self.store.close()

    def _observe(self, args, forced=None):
        events = args.get('events')
        if isinstance(events, str):                  # the flat schema of an agent action carries the package as a JSON string
            try:
                events = json.loads(events)
            except ValueError:
                raise Refused('bad_batch')
        return {'results': self.store.observe(events, self.web.process, forced)}

    def observe(self, args):
        return self._observe(args)

    def agent_observe(self, args):
        return self._observe(args, {'actor': 'agent', 'via': 'agent-claim'})

    def resolve(self, args):
        return self.web.resolve(args)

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
            out = {'results': keeper.store.observe(_read_json(a.file, stdin), keeper.web.process)}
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
            out = keeper.web.catalog_bind(_read_json(a.file, stdin), now_utc())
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

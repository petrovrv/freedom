# SPDX-License-Identifier: AGPL-3.0-or-later
"""Keeper of the business cards of WEB PAGES at home (module web 0.2.0; SPEC §3.4c, stage F16d.1).

The canonical card of a page: a permanent opaque id, the normalized address (never the raw one), the representations (versions) seen,
what was done with the page and its links. One SQLite file per person on the home server; the channel of the module home-relay is
encrypted, so the store, indexes, journals and error texts stay at home. A page is always `tainted`. It is a different object from
`cordyceps-browser/page`: the two keepers are independent.

  python keeper.py --root /srv/data/aiwb-web/<slug> relay-handler       handler of the relay worker (JSON lines on stdin/stdout)
  python keeper.py --root ... observe FILE|-                            a package of events (path: cli)
  python keeper.py --root ... catalog-bind FILE|-                       items of the register (path: cli)
  python keeper.py --root ... resolve '{"url": "...", "scope": "public"}' | get ADDR | links ADDR [--dir D] | changes [--after N] | status
  python keeper.py --root ... forget ADDR                               delete an object with all it holds (SPEC §3.4c п. 7)

Origin of a write comes from the call path: the agent actions go to `observe_agent` / `catalog_bind_agent` (relayctl.agent_rules handlers),
which write `by: module:web` with the rule suffix `.agent`; `observe` is not a page action. `by: person:<env>` is written only by
`link_decide`, the person's click on the page. The fields actor / via / job_id of an event are stored only as claimed_*.

The environment comes only from AIWB_ENV (the env file of the hub); HOME_RELAY_ENV of the worker must be the same, else every call is
`bad_binding`. The environment is never an argument.

Fields of an event (all arguments of the relay are flat strings; `events` is a JSON array in a string of at most 65 536 characters):
  event_id (32 hex), contract 1, type discover|read|use|write, observed_utc, tool, tool_version, [actor, via, job_id = claims],
  [chat | message = canonical aiwb://<env>/co/chat/CHAT-.../[msg/N]], [fragment], [purpose, use only], [gone: not for pages],
  object: {addr} or {url, scope?: public|<12 hex>, partial?: bool, title?, redirect?, canonical?},
  version: {fetched_utc, sha256?, repr?: text|html|snapshot, truncated?, chars?, etag?, last_modified?} (the text itself is never kept).
Flat arguments of `resolve`: url, scope, partial.

Secrets (п. 3.5): the filter reads the URL as it is and after one and two rounds of percent-decoding: userinfo, parameter names that CONTAIN
token/secret/pass/pwd/auth/sess/sid/sig/key/code/otp/nonce/ticket/saml/jwt/cred/hash/invite/magic/reset/verify/confirm/oob/state/x-amz-/
x-goog-/policy (also `;`-parameters of the path), "random" values and path segments, sk-/ghp_/xox/AKIA/JWT strings, long base64/hex, and a nested
URL in a value (recursively). A hit refuses the whole event (`refused_secret`): the URL is written nowhere and the answer has only the code and
the number of the item. Known limits: short tokens in a path (`/invite/Ab12Cd`) are not caught; Google Docs/Drive addresses (an id of about 44
characters) and many invitation links are always refused - use the `drive` locator of the module files for documents.
"""
from __future__ import annotations

import sys

sys.dont_write_bytecode = True  # this folder is part of the signed module

import argparse  # noqa: E402
import collections  # noqa: E402
import hashlib  # noqa: E402
import json  # noqa: E402
import math  # noqa: E402
import os  # noqa: E402
import re  # noqa: E402
import urllib.parse  # noqa: E402
from pathlib import Path  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent))
from cardstore import CardStore, Refused, canonical, norm_ts, now_utc, secret_reason, token_like  # noqa: E402

from enrichment import Enrichment
from exclusions import Exclusions

MODULE, KIND = 'web', 'page'
AGENT_ACTIONS = ('observe', 'catalog_bind', 'resolve', 'obj_get', 'obj_links', 'obj_changes', 'status')   # SPEC §3.4c п. 4.1
AGENT_HANDLERS = {'observe': 'observe_agent', 'catalog_bind': 'catalog_bind_agent'}
PAGE_ACTIONS = ('resolve', 'obj_get', 'obj_links', 'obj_changes', 'status', 'link_follow', 'link_decide', 'recent', 'proposed', 'exclusion_list', 'exclusion_set', 'exclusion_remove', 'annotate', 'description_history', 'enrichment_status', 'enrichment_pause', 'enrichment_retry')   # no observe: п. 4.2; recent, proposed: only the page (0.3.0)
RELAY_HANDLERS = PAGE_ACTIONS + tuple(AGENT_HANDLERS.values())
SCOPE_RE = re.compile(r'public|[0-9a-f]{12}')
TRACKERS = frozenset(['fbclid', 'gclid', 'dclid', 'msclkid', 'mc_cid', 'mc_eid', '_ga', '_gl', 'igshid', 'yclid', 'ref_src'])
DEFAULT_PORTS = {'http': 80, 'https': 443}
# a parameter whose name CONTAINS one of these is refused (п. 3.5)
NAME_PARTS = ('token', 'secret', 'pass', 'pwd', 'auth', 'sess', 'sid', 'sig', 'key', 'code', 'otp', 'nonce', 'ticket', 'saml', 'jwt', 'cred', 'hash',
              'invite', 'magic', 'reset', 'verify', 'confirm', 'oob', 'state', 'x-amz-', 'x-goog-', 'policy')
URL_MAX, TITLE_MAX, NAME_MAX = 8192, 200, 120
# a run of plain base64 / hex longer than 32: `-` and `_` are not in it, so a long slug of words is not a blob (its random parts are caught by random_like)
_RE_BLOB_URL = re.compile(r'[A-Za-z0-9+/=]{33,}')
_RE_BLOB_SAFE = re.compile(r'[A-Za-z0-9_-]{33,}')
REPRS = ('text', 'html', 'snapshot')
SCHEMA = """
CREATE TABLE IF NOT EXISTS pages(
    object_id TEXT PRIMARY KEY REFERENCES objects(id) ON DELETE CASCADE, scope TEXT NOT NULL, norm_url TEXT NOT NULL, partial INTEGER NOT NULL DEFAULT 0,
    UNIQUE(scope, norm_url, partial));
CREATE TABLE IF NOT EXISTS page_aliases(
    object_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE, kind TEXT NOT NULL, norm_url TEXT NOT NULL, at TEXT NOT NULL,
    PRIMARY KEY(object_id, kind, norm_url));
"""


def _is_tracker(name: str) -> bool:
    n = urllib.parse.unquote(name).lower()
    return n.startswith('utm_') or n in TRACKERS


def _name_secret(name: str) -> bool:
    n = urllib.parse.unquote(name).lower()
    return any(p in n for p in NAME_PARTS)


def _entropy(s: str) -> float:
    n = len(s)
    return -sum(c / n * math.log2(c / n) for c in collections.Counter(s).values())


def random_like(s: str) -> bool:
    """A whole path segment or parameter value (before any splitting) of a "random" look. Alphabet [A-Za-z0-9_-], at least 16 characters and one of:
    (1) three classes of characters mixed (upper case, lower case, digits) - base62, base64url, most API tokens;
    (2) at least 2 digits and at least len/4 changes between a letter and a digit side by side - hex and lower-case base36 ("a1b2c3...");
    (3) no `-`/`_` inside, a digit or an upper-case letter present, and entropy of at least 3.5 bits per character.
    (4) 16+ hex characters containing digits and letters a-f.
    A slug of lower-case words ("how-to-build-a-2024-guide") has no such look: no upper case, its digits are cut off by hyphens, it has hyphens."""
    if len(s) < 16 or not re.fullmatch(r'[A-Za-z0-9_-]+', s):
        return False
    up, lo, dg = (re.search(p, s) is not None for p in ('[A-Z]', '[a-z]', '[0-9]'))
    if up and lo and dg:
        return True
    if len(re.findall(r'[0-9]', s)) >= 2:
        flips = sum(1 for x, y in zip(s, s[1:]) if (x.isdigit() and y.isalpha()) or (x.isalpha() and y.isdigit()))
        if flips >= len(s) / 4:
            return True
    if dg and re.fullmatch(r'[0-9a-fA-F]+', s) and re.search(r'[a-fA-F]', s):
        return True   # (4) a hex string with at least one digit and one letter a-f
    return not re.search(r'[-_]', s) and (dg or up) and _entropy(s) >= 3.5


def _tok_bad(s: str) -> bool:
    """A segment or value as a whole, then its pieces cut at the characters that are not in the alphabet of a token (`/ + = : , . ~`)."""
    if random_like(s):
        return True
    return any(random_like(piece) for piece in re.split(r'[/+=:,.~]', s) if piece and piece != s)


def _value_bad(val: str, depth: int) -> bool:
    if _tok_bad(val):
        return True
    dec = urllib.parse.unquote(val)
    if '://' in dec and depth < 3:
        return _form_bad(dec, depth + 1)   # a nested URL is checked the same way, recursively
    return False


def _params_bad(blob: str, depth: int, is_fragment=False) -> bool:
    for kv in re.split(r'[&;]', blob):
        if not kv:
            continue
        name, eq, val = kv.partition('=')
        if not eq:
            # an element without `=` is a value (?Ab12Cd34...), in a fragment a route (#/a/b)
            if _tok_bad(name) or any(_tok_bad(seg) for seg in name.split('/')) or (not is_fragment and _name_secret(name)):
                return True
            continue
        if _name_secret(name) or _value_bad(val, depth):
            return True
    return False


def _form_bad(form: str, depth: int = 0) -> bool:
    if token_like(form, blob=_RE_BLOB_URL):
        return True
    if any(_three_classes(run) for run in _RE_BLOB_SAFE.findall(form)):
        return True   # base64url with `-` and `_`, 33+ characters, three classes (a long slug of words has no upper case or digits mixed)
    try:
        p = urllib.parse.urlsplit(form)
    except ValueError:
        return True
    if '@' in p.netloc:
        return True
    for seg in p.path.split('/'):
        parts = seg.split(';')
        if _tok_bad(parts[0]):
            return True
        for prm in parts[1:]:                                   # `;jsessionid=...` in the path
            name, _, val = prm.partition('=')
            if _name_secret(name) or _value_bad(val, depth):
                return True
    return _params_bad(p.query, depth) or _params_bad(p.fragment, depth, is_fragment=True)


def _three_classes(s: str) -> bool:
    return all(re.search(p, s) for p in ('[A-Z]', '[a-z]', '[0-9]'))


def url_refused(probe: str) -> bool:
    """The secret filter of SPEC §3.4c п. 3.5 over every form of the URL: as it is, after one and after two rounds of percent-decoding."""
    forms, cur = [probe], probe
    for _ in range(2):
        cur = urllib.parse.unquote(cur)
        if cur not in forms:
            forms.append(cur)
    return any(_form_bad(f) for f in forms)


def normalize(url) -> str:
    """SPEC §3.4c п. 3.5: conservative normalization -> norm_url. Raises Refused('bad_event') / Refused('refused_secret').
    Scheme and host lower case, IDN as punycode, default port off, empty path -> `/`; only trackers (utm_*, fbclid, gclid, dclid, msclkid, mc_cid,
    mc_eid, _ga, _gl, igshid, yclid, ref_src) go, the order and values of the other parameters stay; the fragment goes unless it is `#!...` or
    `#/...`. The filter sees the URL with the fragment (a JWT after `#` is refused) and without the trackers (a long click id is dropped anyway)."""
    if not isinstance(url, str) or not url or len(url) > URL_MAX or re.search(r'[\x00-\x20\x7f]', url):
        raise Refused('bad_event')
    try:
        p = urllib.parse.urlsplit(url)
        port = p.port
        host = p.hostname
    except ValueError:
        raise Refused('bad_event')
    scheme = p.scheme.lower()
    if scheme not in DEFAULT_PORTS or not host:
        raise Refused('bad_event')
    if '@' in p.netloc:
        raise Refused('refused_secret')                       # userinfo
    kept = [q for q in p.query.split('&') if q and not _is_tracker(q.split('=', 1)[0])]
    query, frag = '&'.join(kept), p.fragment
    probe = f'{scheme}://{p.netloc}{p.path}' + ('?' + query if query else '') + ('#' + frag if frag else '')
    if url_refused(probe):
        raise Refused('refused_secret')
    try:
        host = host.encode('idna').decode('ascii')
    except UnicodeError:
        raise Refused('bad_event')
    host = host.lower()
    if ':' in host:
        host = '[' + host + ']'
    out = f'{scheme}://{host}' + ('' if port in (None, DEFAULT_PORTS[scheme]) else f':{port}') + (p.path or '/')
    if query:
        out += '?' + query
    if frag.startswith(('!', '/')):
        out += '#' + frag
    return out


def hook_url(name: str) -> bool:
    """Hosts of webhooks and bots (the constant CO_CATALOG_HOOK_HOSTS of the site, SPEC §3.4c п. 6.3)."""
    try:
        p = urllib.parse.urlsplit(name)
    except ValueError:
        return False
    host, path = (p.hostname or '').lower(), p.path.lower()
    return host in ('hooks.slack.com', 'api.telegram.org') or (host == 'discord.com' and path.startswith('/api/webhooks')) \
        or (host == 'outlook.office.com' and path.startswith('/webhook'))


def _clean_title(t):
    """A title of 200 characters through the filter of free text; when it fires the title is empty and the event is accepted (п. 3.6)."""
    if t is None:
        return ''
    if not isinstance(t, str):
        raise Refused('bad_event')
    t = re.sub(r'\s+', ' ', re.sub(r'[\x00-\x1f\x7f]', ' ', t)).strip()[:TITLE_MAX].strip()
    return '' if secret_reason(t) else t


def parse_version(v):
    """version of an event -> dict for `versions` or None. fetched_utc is kept in mtime_utc. The text of the page is never kept."""
    if v is None:
        return None
    if not isinstance(v, dict) or v.get('fetched_utc') is None:
        raise Refused('bad_event')
    out = {'mtime_utc': norm_ts(v['fetched_utc'])}
    if v.get('repr') is not None:
        if v['repr'] not in REPRS:
            raise Refused('bad_event')
        out['repr'] = v['repr']
    if v.get('truncated') is not None:
        if type(v['truncated']) is not bool:
            raise Refused('bad_event')
        out['truncated'] = int(v['truncated'])
    if v.get('chars') is not None:
        if type(v['chars']) is not int or v['chars'] < 0:
            raise Refused('bad_event')
        out['chars'] = v['chars']
    for k in ('etag', 'last_modified'):
        if v.get(k) is not None:
            if not isinstance(v[k], str):
                raise Refused('bad_event')
            if not (secret_reason(v[k][:200]) or token_like(v[k][:200])):   # free text from a server: dropped when it looks like a secret
                out[k] = v[k][:200]
    if v.get('sha256') is not None:
        if not isinstance(v['sha256'], str) or not re.fullmatch(r'[0-9a-f]{64}', v['sha256']):
            raise Refused('bad_event')
        out.update(sha256=v['sha256'], version_key='sha256:' + v['sha256'], strength='strong')
    else:
        out.update(version_key='fetched:' + out['mtime_utc'], strength='weak')
    return out


class Web:
    def __init__(self, store: CardStore):
        self.s = store
        self.db = store.db

    @staticmethod
    def _scope(obj: dict) -> str:
        scope = obj.get('scope', 'public')
        if not isinstance(scope, str) or not SCOPE_RE.fullmatch(scope):
            raise Refused('bad_event')
        return scope

    @staticmethod
    def _partial(obj: dict) -> int:
        p = obj.get('partial', False)
        if type(p) is not bool:
            raise Refused('bad_event')
        return int(p)

    def _holder(self, scope, norm, partial):
        return self.db.execute('SELECT object_id FROM pages WHERE scope=? AND norm_url=? AND partial=?', (scope, norm, partial)).fetchone()

    @staticmethod
    def _base(norm: str) -> str:
        """norm_url without query and fragment: what a partial address is."""
        return re.split(r'[?#]', norm, maxsplit=1)[0]

    def _twins(self, scope: str, norm: str, partial: int) -> list:
        """Pages of the other kind with the same address: for a partial one the full pages whose address, cut at the query, is it (`/a?id=1`
        for `/a`); for a full one the partial page of its cut address."""
        base = self._base(norm)
        if partial:
            rows = self.db.execute("SELECT object_id, norm_url FROM pages WHERE scope=? AND partial=0 AND substr(norm_url, 1, ?)=?", (scope, len(norm), norm)).fetchall()
            return [r['object_id'] for r in rows if self._base(r['norm_url']) == norm]
        row = self._holder(scope, base, 1)
        return [row['object_id']] if row else []

    def _same(self, a, b):
        if a != b:
            self.s.put_link(self.s.addr(a), self.s.addr(b), 'web.possibly-same', 'related', 'module:web', 'web.identity.v1')

    def process(self, store, ev, raw, path):
        return self._apply(store, ev, raw, path, 'use')

    def process_bind(self, store, ev, raw, path):
        return self._apply(store, ev, raw, path, 'bind')

    def _apply(self, store, ev, raw, path, mode):
        obj = raw.get('object')
        if not isinstance(obj, dict) or len(canonical(obj)) > 3 * URL_MAX:
            raise Refused('bad_event')
        # everything that carries a URL or a title is checked BEFORE the first write (a refusal writes nothing)
        norm = scope = None
        partial = 0
        if obj.get('addr') is None:
            norm, scope, partial = normalize(obj.get('url')), self._scope(obj), self._partial(obj)
        elif any(k in obj for k in ('url', 'scope', 'partial')):
            raise Refused('bad_event')
        aliases = [(k, normalize(obj[k])) for k in ('redirect', 'canonical') if obj.get(k) is not None]
        title = _clean_title(obj.get('title'))
        ver = parse_version(raw.get('version'))
        db, now = self.db, ev['observed_utc']
        catalog = mode == 'bind'
        if obj.get('addr') is not None:
            try:
                oid = store.parse_addr(obj['addr'])
            except Refused:
                raise Refused('bad_event')
            if not db.execute('SELECT 1 FROM objects WHERE id=?', (oid,)).fetchone():
                raise Refused('bad_event')
        else:
            h = self._holder(scope, norm, partial)
            if h:
                oid = h['object_id']
            else:
                oid = store.new_object('stable', 'unknown' if catalog else 'live', now, title=title, title_src='page' if title else '', partial=partial, scope=scope)
                db.execute('INSERT INTO pages(object_id, scope, norm_url, partial) VALUES(?,?,?,?)', (oid, scope, norm, partial))
                for twin in self._twins(scope, norm, partial):   # a partial and a full page never merge; only a doubt (п. 3.5)
                    self._same(oid, twin)
        if ev.get('gone'):
            store.apply_state(oid, 'missing', now)     # discover with gone: the page is not there (п. 4.4); an older observation does not override a newer one
        elif not catalog:
            store.apply_state(oid, 'live', now)
        store.set_title(oid, title, 'page')
        for kind, a_norm in aliases:
            db.execute('INSERT INTO page_aliases(object_id, kind, norm_url, at) VALUES(?,?,?,?) ON CONFLICT(object_id, kind, norm_url) DO UPDATE SET at=MIN(at, excluded.at)',
                       (oid, kind, a_norm, now))   # an alias is an observation: a delayed older one moves its time back, it replaces nothing
        key = None
        if ver:
            key = ver['version_key']
            store.add_version(oid, ver, now if ev['type'] in ('read', 'write', 'discover') else None)
        link, flags = None, []
        by, agent = 'module:' + MODULE, path == 'agent'
        if mode == 'bind':
            store.link_mention(store.addr(oid), ev['message'], f'web.catalog-bind.{"agent." if agent else ""}v1', ev['observed_utc'])
            link, st = store.put_link(ev['message'], store.addr(oid), 'web.mentions', 'mentions', by, f'web.catalog-bind.{"agent." if agent else ""}v1')
            if st == 'blocked':
                link = None
        elif ev['type'] == 'use':
            to = ev['message'] or ev['chat']
            link, st = store.put_link(store.addr(oid), to, 'web.used-in', 'related', by, f'web.use.{"agent." if agent else ""}v1', version_key=key, bump=True)
            if st == 'blocked':
                link = None   # a rejected pair: the agent must not think that a link was put
            if not key or not db.execute("SELECT 1 FROM events WHERE object_id=? AND type IN ('read','write') AND version_key=?", (oid, key)).fetchone():
                flags.append('unverified_version')
        return {'obj': oid, 'version_key': key, 'link': link, 'flags': flags}

    def resolve(self, args: dict) -> dict:
        h = self._holder(self._scope(args), normalize(args.get('url')), self._partial(args))
        if not h:
            return {'addr': None, 'identity': None, 'state': None}
        row = self.db.execute('SELECT identity, state FROM objects WHERE id=?', (h['object_id'],)).fetchone()
        return {'addr': self.s.addr(h['object_id']), 'identity': row['identity'], 'state': row['state']}

    def place(self, oid) -> dict:
        r = self.db.execute('SELECT norm_url, partial FROM pages WHERE object_id=?', (oid,)).fetchone()
        return {'place': (r['norm_url'] + (' (адрес урезан)' if r['partial'] else '')) if r else '', 'partial': bool(r and r['partial'])}

    # --- catalog_bind (п. 6.3, 6.4) -----------------------------------------------------------------------------------------------------------
    def catalog_bind(self, items: list, path: str, now: str | None = None) -> dict:
        """items: [{ev_id, msg_addr, kind, name}]; name is the trimmed address of the register. Skipped: a path with `…`, hosts of webhooks and
        bots, a name of 120 characters or more (may be cut). The rest: `discover` with scope public and partial 1, and web.mentions (message
        -> page). A full page with the same norm_url is never merged, at most web.possibly-same."""
        now = now or now_utc()
        results = []
        for i, it in enumerate(items):
            if not isinstance(it, dict) or it.get('kind') != 'web' or not isinstance(it.get('name'), str) or not isinstance(it.get('ev_id'), str) \
                    or not it['ev_id'] or len(it['ev_id']) > 200:
                results.append({'i': i, 'ok': False, 'code': 'bad_event'})
                continue
            try:
                self.s.msg_ref(it.get('msg_addr'))
            except Refused:
                results.append({'i': i, 'ok': False, 'code': 'bad_event'})
                continue
            name = it['name']
            code = 'skipped_truncated' if len(name) >= NAME_MAX else 'skipped_partial' if '…' in name else 'skipped_hook' if hook_url(name) else None
            if code:
                results.append({'i': i, 'ok': False, 'code': code})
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
            evt = {'contract': 1, 'event_id': eid, 'type': 'discover', 'observed_utc': now, 'tool': 'catalog-bind', 'tool_version': '1',
                   'message': it['msg_addr'], 'object': {'url': name, 'scope': 'public', 'partial': True}}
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
        self.store = CardStore(root, env, MODULE, KIND, SCHEMA, limits)
        self.web = Web(self.store)
        self.policy = Exclusions(self)
        self.enrichment = Enrichment(self.store, self.policy)
        self.store.enrichment = self.enrichment

    def exclusion_keys(self, obj):
        keys, ids = [], set()
        if obj.get('addr') is not None:
            ids.add(self.store.parse_addr(obj['addr']))
        elif obj.get('url') is not None:
            url, scope, partial = normalize(obj['url']), self.web._scope(obj), self.web._partial(obj)
            keys.append(['url', scope, url])
            row = self.web._holder(scope, url, partial)
            if row:
                ids.add(row['object_id'])
        for name in ('redirect','canonical'):
            if obj.get(name) is not None:
                keys.append(['url', self.web._scope(obj), normalize(obj[name])])
        for oid in ids:
            keys.append(['object', oid])
            for row in self.store.db.execute('SELECT scope,norm_url FROM pages WHERE object_id=?', (oid,)):
                keys.append(['url', row['scope'], row['norm_url']])
                for alias in self.store.db.execute('SELECT norm_url FROM page_aliases WHERE object_id=?', (oid,)):
                    keys.append(['url', row['scope'], alias[0]])
        return keys

    def exclusion_rule(self, args):
        if args.get('kind') != 'site' or args.get('device') is not None:
            raise Refused('bad_request')
        url = normalize(args.get('value'))
        return 'site', urllib.parse.urlsplit(url).hostname.rstrip('.').lower()

    def exclusion_list(self, args):
        return self.policy.list()

    def exclusion_set(self, args):
        return self.policy.set(args)

    def exclusion_remove(self, args):
        return self.policy.remove(args)

    def close(self):
        self.store.close()

    def _observe(self, args, path):
        return self.store.observe(self.store.parse_batch(args.get('events'), 'events'), self.web.process, path)

    def observe_agent(self, args):
        return self._observe(args, 'agent')

    def catalog_bind_agent(self, args):
        return self.web.catalog_bind(self.store.parse_batch(args.get('items'), 'items'), 'agent')

    def resolve(self, args):
        return self.web.resolve(args)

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
        return self.store.card(addr, self.web.place(oid))

    def obj_links(self, args):
        return self.store.links(args.get('addr'), str(args.get('dir') or 'both'), args.get('limit'), live=args.get('live') is True,
                                before=args.get('before'), state=args.get('state'), show_hidden=args.get('showHidden') is True)

    def obj_changes(self, args):
        return self.store.changes(args.get('after'), args.get('limit'))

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
        return self.store.proposed(args.get('limit') or 50)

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
            out = keeper.web.catalog_bind(keeper.store.parse_batch(_read_text(a.file, stdin), 'items'), 'cli')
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

# SPDX-License-Identifier: AGPL-3.0-or-later
"""Untrusted in-file card proposals; never an identity or authorization source."""
import hashlib
import json
import aiwb_objaddr
import re
from cardstore import Refused, canonical, now_utc, secret_reason

SCHEMA = """
CREATE TABLE IF NOT EXISTS file_embedded_proposals(
    object_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
    digest TEXT NOT NULL, payload_json TEXT NOT NULL, at TEXT NOT NULL,
    by_who TEXT NOT NULL DEFAULT 'file', state TEXT NOT NULL DEFAULT 'proposed',
    tainted INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(object_id,digest));
CREATE TABLE IF NOT EXISTS file_embedded_links(
    link_id TEXT PRIMARY KEY REFERENCES links(id) ON DELETE CASCADE,
    object_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
    tainted INTEGER NOT NULL DEFAULT 1);
"""
# Explicit syntax, not URL parsing: @ is installation authority, never userinfo.
ADDRESS = re.compile(r'aiwb://([a-z0-9][a-z0-9_-]{0,39})(?:@([a-z0-9][a-z0-9._-]{0,127}))?/([a-z0-9-]{1,60})/([a-z0-9.-]{1,60})/([A-Za-z0-9_-]{1,128})(?:/msg/[1-9][0-9]{0,15})?')
TOKEN = re.compile(r'[\w.-]{1,80}', re.UNICODE)


def address(value):
    if not isinstance(value, str) or not ADDRESS.fullmatch(value):
        raise Refused('bad_event')
    # An aiwb address has typed components, not URL userinfo. Scan each
    # component independently: joining host/path/id lets the generic blob
    # detector consume a legitimate random object id together with its path.
    if any(secret_reason(part) for part in ADDRESS.fullmatch(value).groups() if part):
        raise Refused('refused_secret')
    return value


def validate(raw):
    if not isinstance(raw, dict) or len(canonical(raw)) > 24000:
        raise Refused('bad_event')
    # Unknown provenance fields are discarded, but still scanned for secrets.
    scanned = dict(raw)
    if 'addr' in scanned:
        address(scanned.pop('addr'))
    if isinstance(scanned.get('links'), list):
        checked_links = []
        for item in scanned['links']:
            if isinstance(item, dict):
                item = dict(item)
                address(item.pop('to', None))
            checked_links.append(item)
        scanned['links'] = checked_links
    if secret_reason(canonical(scanned)):
        raise Refused('refused_secret')
    if type(raw.get('v')) is not int or raw['v'] != 1 or raw.get('kind') not in ('file', 'files.file'):
        raise Refused('bad_event')
    names = raw.get('fn')
    if isinstance(names, dict):
        if not 1 <= len(names) <= 10 or any(not re.fullmatch(r'[A-Za-z0-9-]{1,35}', k) for k in names):
            raise Refused('bad_event')
        names = list(names.values())
    else:
        names = [names]
    if any(not isinstance(name, str) or len(name) > 255 for name in names):
        raise Refused('bad_event')
    if not isinstance(raw.get('at'), str) or len(raw['at']) > 64:
        raise Refused('bad_event')
    if type(raw.get('rev')) not in (int, str) or len(str(raw['rev'])) > 200:
        raise Refused('bad_event')
    links = raw.get('links')
    if not isinstance(links, list) or len(links) > 100:
        raise Refused('bad_event')
    source = ADDRESS.fullmatch(address(raw.get('addr')))
    if source[3] != 'files' or source[4] != 'file' or not re.fullmatch(r'[0-9A-Z]{26}', source[5]):
        raise Refused('bad_event')
    clean = {k: raw[k] for k in ('v', 'addr', 'kind', 'fn', 'rev', 'at')}
    clean['links'] = []
    for link in links:
        if not isinstance(link, dict) or not TOKEN.fullmatch(str(link.get('type', ''))):
            raise Refused('bad_event')
        base = link.get('base') or ''
        if not isinstance(base, str) or (base and not TOKEN.fullmatch(base)):
            raise Refused('bad_event')
        clean['links'].append({'type': link['type'], 'base': base, 'to': address(link.get('to')),
                               'by': 'file', 'state': 'proposed', 'tainted': True})
    for field in ('note', 'abstract'):
        if field in raw:
            value = raw[field]
            # Text or index-style variants; never accept claimed author/state.
            values = value if isinstance(value, list) else [value]
            if len(values) > 10:
                raise Refused('bad_event')
            clean[field] = []
            for variant in values:
                text = variant.get('text') if isinstance(variant, dict) else variant
                if not isinstance(text, str) or len(text) > 1500:
                    raise Refused('bad_event')
                clean[field].append({'text': text, 'by': 'file', 'state': 'proposed', 'tainted': True})
    return clean


def local_address(store, addr):
    """Normalize own authority with the shared installation identity resolver."""
    return aiwb_objaddr.normalize(addr)



def ingest(store, oid, clean, path):
    payload = canonical(clean)
    digest = hashlib.sha256(payload.encode()).hexdigest()
    if store.db.execute('SELECT 1 FROM file_embedded_proposals WHERE object_id=? AND digest=?', (oid, digest)).fetchone():
        return
    if (store.db.execute('SELECT COUNT(*) FROM file_embedded_proposals WHERE object_id=?', (oid,)).fetchone()[0] >= 100 or
            store.db.execute('SELECT COUNT(*) FROM file_embedded_proposals').fetchone()[0] >= 100000):
        raise Refused('history_full')
    store.db.execute('INSERT INTO file_embedded_proposals(object_id,digest,payload_json,at) VALUES(?,?,?,?)', (oid, digest, payload, now_utc()))
    frm = store.addr(oid)
    links = list(clean['links'])
    origin = local_address(store, clean['addr'])
    if origin != frm:
        # A foreign/unresolved origin remains an untrusted outgoing claim, never
        # resolved over the network and never promoted to local authority.
        links.append({'to': origin, 'type': 'files.copy-of', 'base': 'copy-of'})
    for item in links:
        to = local_address(store, item['to'])
        if to == frm:
            continue
        lid, result = store.put_link(frm, to, item['type'], item['base'], 'file',
                                     'files.embedded.' + ('agent.' if path == 'agent' else '') + 'v1')
        if result == 'created':
            store.db.execute('INSERT INTO file_embedded_links(link_id,object_id) VALUES(?,?)', (lid, oid))


def proposals(store, oid):
    rows = store.db.execute('SELECT * FROM file_embedded_proposals WHERE object_id=? ORDER BY rowid DESC LIMIT 11', (oid,)).fetchall()
    return {'items': [{'card': json.loads(r['payload_json']), 'by': 'file', 'state': 'proposed',
                       'tainted': True, 'untrusted': True, 'at': r['at']} for r in rows[:10]], 'more': len(rows) > 10}


def mark_links(store, items):
    for item in items:
        if store.db.execute('SELECT 1 FROM file_embedded_links WHERE link_id=?', (item['id'],)).fetchone():
            item['tainted'] = True  # Human confirmation cannot clear source taint.
            item['untrusted'] = True

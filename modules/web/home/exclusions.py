# SPDX-License-Identifier: AGPL-3.0-or-later
"""Local deny rules. Page-only policy; no filesystem/network traversal."""
import hashlib
import json
import posixpath
import urllib.parse
from cardstore import Refused, canonical, now_utc

class Exclusions:
    def __init__(self, keeper):
        self.store, self.keys, self.normalize_rule = keeper.store, keeper.exclusion_keys, keeper.exclusion_rule
        self.store.db.execute('CREATE TABLE IF NOT EXISTS exclusions(id TEXT PRIMARY KEY, kind TEXT NOT NULL, selector TEXT NOT NULL, at TEXT NOT NULL, UNIQUE(kind,selector))')
        self.store.policy = self

    def list(self):
        return {'items': [dict(r) for r in self.store.db.execute('SELECT id,kind,selector,at FROM exclusions ORDER BY at,id')]}

    def _put(self, kind, selector):
        text = canonical(selector)
        rid = hashlib.sha256((kind + ':' + text).encode()).hexdigest()
        if not self.store.db.execute('SELECT 1 FROM exclusions WHERE id=?', (rid,)).fetchone():
            count, size = self.store.db.execute('SELECT COUNT(*), COALESCE(SUM(length(CAST(selector AS BLOB))),0) FROM exclusions').fetchone()
            if count >= 1000 or size + len(text.encode('utf-8')) > 512 * 1024:
                raise Refused('history_full')  # no eviction; full list stays below relay response limit
        self.store.db.execute('INSERT OR IGNORE INTO exclusions VALUES(?,?,?,?)', (rid,kind,text,now_utc()))
        return {'ok': True, 'id': rid}

    def exclude_object(self, oid):
        keys = self.keys({'addr': self.store.addr(oid)})
        return self._put('object', {'addr':self.store.addr(oid), 'keys':sorted({self.digest(k) for k in keys})})

    def set(self, args):
        if not isinstance(args, dict) or set(args) - {'kind','value','device','addr'}:
            raise Refused('bad_request')
        with self.store.tx():
            if args.get('kind') == 'object':
                oid = self.store.parse_addr(args.get('addr'))
                if not self.store.db.execute('SELECT 1 FROM objects WHERE id=?', (oid,)).fetchone():
                    raise Refused('not_found')
                return self.exclude_object(oid)
            kind, selector = self.normalize_rule(args)
            return self._put(kind, selector)

    def remove(self, args):
        if not isinstance(args, dict) or set(args) != {'id'} or not isinstance(args['id'], str):
            raise Refused('bad_request')
        with self.store.tx():
            self.store.db.execute('DELETE FROM exclusions WHERE id=?', (args['id'],))
        return {'ok': True}

    @staticmethod
    def digest(key):
        return hashlib.sha256(canonical(key).encode()).hexdigest()

    def guard(self, raw):
        keys = []
        if 'result' in raw:
            if not isinstance(raw['result'], dict):
                raise Refused('bad_event')
            for field in ('source_event','output_event'):
                row = self.store.db.execute('SELECT object_id FROM events WHERE event_id=?', (raw['result'].get(field),)).fetchone()
                if row:
                    keys.extend(self.keys({'addr': self.store.addr(row[0])}))
        else:
            keys = self.keys(raw.get('object') or {})
        hashes = {self.digest(k) for k in keys}
        for rule in self.store.db.execute('SELECT kind,selector FROM exclusions'):
            selector = json.loads(rule['selector'])
            if rule['kind'] == 'object' and hashes.intersection(selector['keys']):
                raise Refused('excluded')
            if rule['kind'] == 'folder':
                device, folder = selector
                if any(k[0] == 'path' and k[1] == device and (k[2] == folder or k[2].startswith(folder.rstrip('/') + '/')) for k in keys):
                    raise Refused('excluded')
            if rule['kind'] == 'site' and any(k[0] == 'url' and urllib.parse.urlsplit(k[2]).hostname.rstrip('.').lower() == selector for k in keys):
                raise Refused('excluded')

def folder_key(path):
    return posixpath.normpath(path)  # lexical only, no symlink or Drive parent inference

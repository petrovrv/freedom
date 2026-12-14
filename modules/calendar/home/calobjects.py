# SPDX-License-Identifier: AGPL-3.0-or-later
"""Private calendar object keeper: local projection, random IDs, no provider calls.
One object per series; instances and moved exceptions resolve to that series.
"""
from __future__ import annotations
import aiwb_objaddr
import json
import re
import secrets
from datetime import datetime, timezone

ENV = re.compile(r'[a-z0-9][a-z0-9-]{0,39}')
ID = r'[0-9A-HJKMNP-TV-Z]{26}'
READS = ('obj_resolve', 'obj_get', 'obj_links', 'obj_changes')
SCHEMA = '''
CREATE TABLE IF NOT EXISTS calendar_objects (
 id TEXT PRIMARY KEY, locator TEXT NOT NULL UNIQUE, card TEXT NOT NULL,
 rev INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS calendar_obj_links (
 id TEXT PRIMARY KEY, source TEXT NOT NULL, target TEXT NOT NULL, type TEXT NOT NULL,
 base TEXT NOT NULL, state TEXT NOT NULL, rev INTEGER NOT NULL, deleted INTEGER NOT NULL,
 at TEXT NOT NULL, actor TEXT NOT NULL DEFAULT 'person',
 direction TEXT NOT NULL DEFAULT 'in', UNIQUE(source,target,type,direction));
CREATE TABLE IF NOT EXISTS calendar_source_visibility (source TEXT PRIMARY KEY, visible INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS calendar_stone_visibility (id TEXT PRIMARY KEY, visible INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS calendar_links_target ON calendar_obj_links(target);
CREATE TABLE IF NOT EXISTS calendar_obj_changes (
 seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, id TEXT NOT NULL, rev INTEGER NOT NULL);
'''


def opaque():
    n = secrets.randbits(128)
    alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
    return ''.join(alphabet[(n >> (5*i)) & 31] for i in range(25, -1, -1))


def stamp():
    return datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def locator(row):
    return json.dumps([row['provider'], row['account'], row['cal_id'], row['recurring_id'] or row['id']], separators=(',', ':'))


class CalendarObjects:
    def __init__(self, store, env, account, source_visible=None):
        if not ENV.fullmatch(env or '') or not account:
            raise LookupError('not_found')
        self.source_visible = source_visible or (lambda addr: False)
        self.store, self.db, self.env, self.account = store, store.db, env, account
        self.prefix = f'aiwb://{env}/calendar/event/'
        self.db.executescript(SCHEMA)
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            columns = {r[1] for r in self.db.execute('PRAGMA table_info(calendar_obj_links)')}
            if 'actor' not in columns:
                self.db.execute("ALTER TABLE calendar_obj_links ADD COLUMN actor TEXT NOT NULL DEFAULT 'person'")
            if 'direction' not in columns:
                self.db.execute("ALTER TABLE calendar_obj_links ADD COLUMN direction TEXT NOT NULL DEFAULT 'in'")
            # SQLite cannot drop a table UNIQUE constraint. Rebuild under the same
            # write transaction, preserving columns, rows, indexes and triggers.
            table_sql = self.db.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='calendar_obj_links'").fetchone()[0]
            upgraded, changed = re.subn(r'UNIQUE\s*\(\s*source\s*,\s*target\s*,\s*type\s*\)',
                                       'UNIQUE(source,target,type,direction)', table_sql, flags=re.I)
            if changed:
                extras = [r[0] for r in self.db.execute("SELECT sql FROM sqlite_master WHERE tbl_name='calendar_obj_links' AND type IN ('index','trigger') AND sql IS NOT NULL")]
                self.db.execute(upgraded.replace('calendar_obj_links', 'calendar_obj_links_direction_v2', 1))
                fields = ','.join('"'+r[1].replace('"','""')+'"' for r in self.db.execute('PRAGMA table_info(calendar_obj_links)'))
                self.db.execute(f'INSERT INTO calendar_obj_links_direction_v2 ({fields}) SELECT {fields} FROM calendar_obj_links')
                self.db.execute('DROP TABLE calendar_obj_links')
                self.db.execute('ALTER TABLE calendar_obj_links_direction_v2 RENAME TO calendar_obj_links')
                for sql in extras:
                    self.db.execute(sql)
        binding = json.dumps([env, account], separators=(',', ':'))
        with self.db:
            self.db.execute("INSERT OR IGNORE INTO meta(key,value) VALUES('calendar_objects_binding',?)", (binding,))
        if self.store.meta('calendar_objects_binding') != binding:
            raise LookupError('not_found')

    def _change(self, kind, oid, rev):
        self.db.execute('INSERT INTO calendar_obj_changes(kind,id,rev) VALUES(?,?,?)', (kind, oid, rev))
        if kind == 'object':
            # Invalidate linked index entries on permission/deletion changes as well.
            for link in self.db.execute('SELECT id,rev FROM calendar_obj_links WHERE target=? OR source=?', (self.prefix+oid,self.prefix+oid)).fetchall():
                self.db.execute('INSERT INTO calendar_obj_changes(kind,id,rev) VALUES(?,?,?)', ('link',link['id'],link['rev']))

    def refresh(self):
        """Idempotent local projection; revoked/gone calendars become tombstones.
        Never projects descriptions, attendees, URLs, UID or provider IDs.
        """
        self.db.execute('BEGIN IMMEDIATE')
        try:
            seen = set()
            rows = self.db.execute("SELECT e.* FROM events e JOIN calendars c ON "
                "c.provider=e.provider AND c.account=e.account AND c.id=e.cal_id "
                "WHERE e.account=? AND c.gone=0 AND c.access_blocked=0 AND c.role IN ('owner','writer','reader') AND e.recurring_id='' AND ?=''",
                (self.account, self.store.meta('auth_error'))).fetchall()
            for row in rows:
                loc = locator(row)
                old = self.db.execute('SELECT * FROM calendar_objects WHERE locator=?', (loc,)).fetchone()
                # 1 is a permanent cancellation stone; 2 is unavailable access.
                # Retire the locator, never reuse the address or its old links.
                if old and old['deleted'] == 1 and row['status'] != 'cancelled':
                    self.db.execute('UPDATE calendar_objects SET locator=? WHERE id=?',
                                    (json.dumps(json.loads(old['locator'])+['tombstone',old['id']]), old['id']))
                    old = None
                oid = old['id'] if old else opaque()
                seen.add(oid)
                deleted = row['status'] == 'cancelled'
                previous = json.loads(old['card']) if old else {}
                data = ({'fn': previous.get('fn', row['summary'][:500]),
                         'born': previous.get('born', stamp()), 'died': previous.get('died', stamp()),
                         'reason': 'deleted', 'by': 'module:calendar'} if deleted else {
                    'fn': row['summary'][:500], 'start': row['start_utc'], 'end': row['end_utc'],
                    'date': row['start_date'], 'endDate': row['end_date'], 'allDay': bool(row['all_day']),
                    'series': bool(json.loads(row['recurrence'] or '[]')), 'tz': row['tz'],
                    'tainted': True, 'untrusted': True, 'born': previous.get('born', stamp())})
                body = json.dumps(data, sort_keys=True, ensure_ascii=False)
                if old and old['card'] == body and old['deleted'] == deleted:
                    continue
                rev = old['rev'] + 1 if old else 1
                self.db.execute('INSERT INTO calendar_objects VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET '
                                'card=excluded.card, rev=excluded.rev, deleted=excluded.deleted', (oid, loc, body, rev, deleted))
                self._change('object', oid, rev)
                if deleted:
                    # Incoming links belong to other objects, even when stored here.
                    # Only this event's own ordinary outgoing links die with it.
                    for link in self.db.execute("SELECT id,rev FROM calendar_obj_links WHERE ((target=? AND direction='out') OR (source=? AND direction='in')) AND deleted=0", (self.prefix+oid,self.prefix+oid)).fetchall():
                        self.db.execute('UPDATE calendar_obj_links SET deleted=1,rev=rev+1 WHERE id=?', (link['id'],))
                        self._change('link', link['id'], link['rev']+1)
            for old in self.db.execute('SELECT * FROM calendar_objects WHERE deleted=0').fetchall():
                if old['id'] not in seen:
                    self.db.execute("UPDATE calendar_objects SET deleted=2, card='{}', rev=rev+1 WHERE id=?", (old['id'],))
                    self._change('object', old['id'], old['rev']+1)
            for stone in self.db.execute('SELECT * FROM calendar_objects WHERE deleted=1').fetchall():
                allowed = self._stone_visible(stone)
                previous = self.db.execute('SELECT visible FROM calendar_stone_visibility WHERE id=?', (stone['id'],)).fetchone()
                if previous is not None and bool(previous[0]) != allowed:
                    self.db.execute('UPDATE calendar_objects SET rev=rev+1 WHERE id=?', (stone['id'],))
                    self._change('object', stone['id'], stone['rev']+1)
                self.db.execute('INSERT OR REPLACE INTO calendar_stone_visibility VALUES(?,?)', (stone['id'],allowed))
            self.db.commit()
        except BaseException:
            self.db.rollback()
            raise

    def _object(self, addr, live=True):
        try: addr = aiwb_objaddr.normalize(addr)
        except ValueError: raise LookupError('not_found') from None
        if not isinstance(addr, str) or not re.fullmatch(re.escape(self.prefix) + ID, addr):
            raise LookupError('not_found')
        row = self.db.execute('SELECT * FROM calendar_objects WHERE id=?', (addr[len(self.prefix):],)).fetchone()
        if not row or (live and row['deleted']):
            raise LookupError('not_found')
        return row

    def get(self, addr):
        try:
            addr = aiwb_objaddr.normalize(addr)
            distant = aiwb_objaddr.remote(addr)
        except ValueError: raise LookupError('not_found') from None
        if distant is not None: return distant
        row = self._object(addr, live=False)
        if row['deleted']:
            # Only the owning account with current calendar access sees its stone.
            if not self._stone_visible(row):
                raise LookupError('not_found')
            return dict(json.loads(row['card']), addr=addr, kind='calendar.event', type='calendar.event',
                        module='calendar', level=1, rev=row['rev'], state='tombstone', tainted=True, untrusted=True)
        return dict(json.loads(row['card']), addr=addr, kind='calendar.event', type='calendar.event', module='calendar',
                    level=4, rev=row['rev'], state='live')

    def _stone_visible(self, row):
        try: provider, account, cid = json.loads(row['locator'])[:3]
        except (ValueError, TypeError): return False
        cal = self.db.execute('SELECT * FROM calendars WHERE provider=? AND account=? AND id=?', (provider,account,cid)).fetchone()
        return bool(row['deleted']==1 and cal and not cal['gone'] and not cal['access_blocked']
                    and cal['role'] in ('owner','writer','reader') and not self.store.meta('auth_error'))

    def resolve(self, args):
        from calstore import parse_ref
        if args.get('ref'):
            h, _ = parse_ref(args['ref'])
            row = self.store.event_by_hash(h)
        else:
            row = self.store.event(str(args.get('key') or '').split('~', 1)[0])
        if not row or row['account'] != self.account:
            raise LookupError('not_found')
        obj = self.db.execute('SELECT id FROM calendar_objects WHERE locator=?', (locator(row),)).fetchone()
        if not obj:
            raise LookupError('not_found')
        return self.get(self.prefix + obj['id'])

    def _source(self, addr):
        addr = aiwb_objaddr.normalize(addr)
        if aiwb_objaddr.remote(addr) is not None: return addr
        tail = r'(?:co/chat/CHAT-[0-9]{14}-[A-Z0-9]{4}(?:/msg/[1-9][0-9]*)?|concierge-mail/thread/[0-9a-f]{12}\.[A-Za-z0-9_-]{1,64})'
        if not isinstance(addr, str) or not re.fullmatch(re.escape(f'aiwb://{self.env}/') + tail, addr):
            raise ValueError('bad_source')
        if '/concierge-mail/' in addr:
            import hashlib
            key = hashlib.sha256(self.account.strip().lower().encode()).hexdigest()[:12]
            if not addr.startswith(f'aiwb://{self.env}/concierge-mail/thread/{key}.'):
                raise ValueError('bad_source')
        return addr

    def link(self, args):
        """Person-only local page operation: exact selection, never text inference.
        Agent registration excludes this handler. Actor cannot be supplied in args.
        """
        try:
            source = self._source(args.get('source'))
        except ValueError:
            raise LookupError('not_found') from None
        try:
            visible = aiwb_objaddr.remote(source) is not None or self.source_visible(source) is True
        except Exception:
            visible = False
        if not visible:
            raise LookupError('not_found')
        target = aiwb_objaddr.normalize(args.get('addr'))
        self._object(target)
        typ, base = ('calendar.invitation', 'scheduled-for') if '/concierge-mail/' in source else ('calendar.about', 'about')
        state = args.get('state', 'confirmed')
        if state not in ('confirmed', 'rejected', 'deleted'):
            raise ValueError('bad_state')
        expect = args.get('expectRev')
        if type(expect) is not int or expect < 0:
            raise ValueError('bad_revision')
        self.db.execute('BEGIN IMMEDIATE')
        try:
            old = self.db.execute('SELECT * FROM calendar_obj_links WHERE source=? AND target=? AND type=? AND direction=?', (source,target,typ,'in')).fetchone()
            if expect != (old['rev'] if old else 0):
                raise ValueError('revision_conflict')
            deleted = state == 'deleted'
            stored_state = 'confirmed' if deleted else state
            if old and old['state'] == stored_state and old['deleted'] == deleted:
                self.db.commit()
                return self._link_view(old)
            oid, rev = (old['id'], old['rev']+1) if old else ('lnk_'+opaque(), 1)
            self.db.execute('INSERT INTO calendar_obj_links(id,source,target,type,base,state,rev,deleted,at) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET '
                'state=excluded.state, rev=excluded.rev, deleted=excluded.deleted, at=excluded.at',
                (oid,source,target,typ,base,stored_state,rev,deleted,stamp()))
            self._change('link',oid,rev)
            self.db.commit()
            return self._link_view(self.db.execute('SELECT * FROM calendar_obj_links WHERE id=?', (oid,)).fetchone())
        except BaseException:
            self.db.rollback()
            raise

    def _link_view(self, r):
        source, target = (r['source'], r['target']) if r['direction']=='in' else (r['target'], r['source'])
        return {'id':r['id'], 'from':source, 'to':target, 'type':r['type'], 'base':r['base'],
                'by':'person:'+self.env if r['actor']=='person' else 'module:calendar',
                'rule':'calendar.selection.v1' if r['actor']=='person' else 'calendar.external.v1', 'state':r['state'], 'rev':r['rev'],
                'deleted':bool(r['deleted']), 'at':r['at']}

    def sources(self):
        return [r[0] for r in self.db.execute('SELECT DISTINCT source FROM calendar_obj_links')]

    def _visible_source(self, addr):
        try:
            from aiwb_external import address
            if not address(addr, self.env): self._source(addr)
            if addr.startswith(self.prefix):
                # The same keeper can check its own event ACL directly after refresh.
                self.get(addr)
                return True
            return aiwb_objaddr.remote(addr) is not None or self.source_visible(addr) is True
        except Exception:
            return False

    def _refresh_sources(self):
        # Request-scoped checks, persisted only to invalidate previously issued projections.
        visible = {source: self._visible_source(source) for source in self.sources()}
        with self.db:
            for source, allowed in visible.items():
                old = self.db.execute('SELECT visible FROM calendar_source_visibility WHERE source=?', (source,)).fetchone()
                if bool(old[0] if old else True) != allowed:
                    for row in self.db.execute('SELECT id,rev FROM calendar_obj_links WHERE source=?', (source,)).fetchall():
                        self.db.execute('UPDATE calendar_obj_links SET rev=rev+1 WHERE id=?', (row['id'],))
                        self._change('link', row['id'], row['rev']+1)
                self.db.execute('INSERT OR REPLACE INTO calendar_source_visibility VALUES(?,?)', (source, allowed))
        return visible

    def links(self, args):
        visible = self._refresh_sources()
        addr = aiwb_objaddr.normalize(args.get('addr'))
        if isinstance(addr, str) and addr.startswith(self.prefix):
            self.get(addr)
        else:
            if not self._visible_source(addr):
                raise LookupError('not_found')
        direction = args.get('dir', 'both')
        if direction not in ('in','out','both'):
            raise ValueError('bad_dir')
        limit = max(1,min(500,int(args.get('limit') or 200)))
        before = str(args.get('before') or '~')
        out = []
        # Visibility is checked before pagination, including role revocation.
        for r in self.db.execute('SELECT l.* FROM calendar_obj_links l JOIN calendar_objects o '
                'ON l.target=? || o.id WHERE o.deleted IN (0,1) AND l.deleted=0 AND l.id<? ORDER BY l.id DESC', (self.prefix,before)):
            try:
                self.get(r['target'])
            except LookupError:
                continue
            if not visible.get(r['source'], False):
                continue
            if args.get('live') and r['state']=='rejected':
                continue
            view = self._link_view(r)
            mine = view['from']==addr or view['from'].startswith(addr+'/msg/')
            if (mine and direction in ('out','both')) or (view['to']==addr and direction in ('in','both')):
                out.append(dict(view, dir='out' if mine else 'in'))
                if len(out)>limit:
                    break
        return {'addr':addr,'links':out[:limit],'more':len(out)>limit,'cursor':out[min(len(out),limit)-1]['id'] if out else None}

    def changes(self, args):
        sources = self._refresh_sources()
        since = max(0,int(args.get('since') or 0))
        limit = max(1,min(500,int(args.get('limit') or 200)))
        rows = self.db.execute('SELECT * FROM calendar_obj_changes WHERE seq>? ORDER BY seq LIMIT ?', (since,limit+1)).fetchall()
        out = []
        for change in rows[:limit]:
            item = dict(change)
            if change['kind']=='object':
                addr = self.prefix+change['id']
                try:
                    item['card'] = self.get(addr)
                except LookupError:
                    item.update(addr=addr,deleted=True)
            else:
                link = self.db.execute('SELECT * FROM calendar_obj_links WHERE id=?', (change['id'],)).fetchone()
                try:
                    self.get(link['target'])
                    visible = not link['deleted'] and sources.get(link['source'], False)
                except LookupError:
                    visible = False
                if visible:
                    item['link'] = self._link_view(link)
                else:
                    item['deleted'] = True
            out.append(item)
        return {'changes':out,'cursor':out[-1]['seq'] if out else since,'more':len(rows)>limit}

    def handle(self, action, args):
        self.refresh()
        if action=='obj_get': return self.get(args.get('addr'))
        if action=='obj_resolve': return self.resolve(args)
        if action=='obj_links': return self.links(args)
        if action=='obj_changes': return self.changes(args)
        if action=='obj_link': return self.link(args)
        raise ValueError('unknown_action')

    def import_metadata(self):
        count = 0
        with self.db:
            for row in self.db.execute("SELECT * FROM events WHERE account=? AND status!='cancelled' AND recurring_id=''", (self.account,)).fetchall():
                obj = self.db.execute('SELECT * FROM calendar_objects WHERE locator=? AND deleted=0', (locator(row),)).fetchone()
                if not obj: continue
                addr = self.prefix+obj['id']
                count += self.import_properties(addr, json.loads(row['private_properties']))
        return count

    def import_properties(self, addr, properties):
        from aiwb_external import decode
        self._object(addr)
        data = decode(properties, self.env)
        # External identity is only evidence; never bind/reassign our opaque ID.
        incoming = data['links']
        if data['addr'] and data['addr'] != addr:
            incoming = incoming + [{'addr':data['addr'], 'type':'copy-of', 'dir':'out'}]
        count = 0
        with self.db:
            for link in incoming:
                if link['addr'] == addr: continue
                old = self.db.execute('SELECT id FROM calendar_obj_links WHERE source=? AND target=? AND type=? AND direction=?',
                                      (link['addr'],addr,link['type'],link['dir'])).fetchone()
                if not old and link['addr'].startswith(self.prefix):
                    # Metadata exported at the other owned endpoint is the same link,
                    # not independent evidence that can bypass a local decision.
                    opposite = 'out' if link['dir']=='in' else 'in'
                    old = self.db.execute('SELECT id FROM calendar_obj_links WHERE source=? AND target=? AND type=? AND direction=?',
                                          (addr,link['addr'],link['type'],opposite)).fetchone()
                if old: continue  # never revive rejected/deleted or downgrade confirmation
                oid = 'lnk_'+opaque()
                self.db.execute('INSERT INTO calendar_obj_links(id,source,target,type,base,state,rev,deleted,at,actor,direction) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
                    (oid,link['addr'],addr,link['type'],'related','proposed',1,0,stamp(),'module:calendar',link['dir']))
                self._change('link',oid,1)
                count += 1
        return count

    def export_metadata(self, addr, additional=()):
        from aiwb_external import encode
        self._object(addr)
        # Both endpoints may be owned events. Reverse the direction when exporting
        # the source end; storage's target is only its canonical local anchor.
        rows = self.db.execute('SELECT * FROM calendar_obj_links WHERE target=? OR source=?', (addr,addr)).fetchall()
        links = []
        for r in rows:
            anchored = r['target'] == addr
            links.append(dict(addr=r['source'] if anchored else r['target'], type=r['type'],
                dir=r['direction'] if anchored else ('out' if r['direction']=='in' else 'in'),
                state=r['state'], deleted=r['deleted'],
                w=r['w'] if 'w' in r.keys() else (1 if r['state']=='confirmed' else .5)))
        decisions = {(r['addr'], r['type'], r['dir']) for r in links}
        links += [link for link in additional if (link['addr'],link['type'],link.get('dir','out')) not in decisions]
        return encode(addr, links, self.env)

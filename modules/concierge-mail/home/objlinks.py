"""Links of the mail store in the format of the core (Freedom F16a-3, SPEC §3.4a п. 3.9, 4.2).

The home server is the keeper of the person's mail, so a link "chat about mail thread" lives here, next to the thread,
not on the site (п. 4.2). Table obj_links has the minimal storage contract of the core (co-agent/db/schema.sql `links`):
a stable id, both ends as canonical aiwb:// addresses, type/base, by, rule, state, rev, a deletion mark and a change
number for list(since) by cursor (deletions included).

Transition (п. 3.9): chat_links (0.12.0) stays the one source of truth; obj_links is its projection. link/unlink of
the Mail page and of `chat-mail --link` write both in one transaction, and migrate() reconciles the projection with
chat_links again (repeatable: run at the start of the relay handler and by `mailcli obj-migrate`). Readers of the
correspondence keep reading chat_links until the new table is accepted.

Addresses (SPEC §3.4a п. 1.3, uniqueness of a thread): a Gmail thread id is unique only inside one mailbox, so the id of
a thread carries a short key of the account - aiwb://<env>/concierge-mail/thread/<acct>.<thread>, acct = the first 12
hex digits of sha256 of the lower-case address (no address in clear). Both parts use only unreserved characters, so no
percent-encoding is needed (п. 1.3a).

SQLite has one writer at a time: each write takes BEGIN IMMEDIATE, so the change number taken inside the transaction is
in commit order and a reader by cursor never skips a row.
"""
from __future__ import annotations

import hashlib
import os
import re
import secrets
import time

ENV = re.compile(r'[a-z0-9][a-z0-9-]{0,39}')
CHAT_ADDR = re.compile(r'aiwb://([a-z0-9][a-z0-9-]{0,39})/co/chat/(CHAT-\d{14}-[A-Z0-9]{4})')
THREAD_ADDR = re.compile(r'aiwb://([a-z0-9][a-z0-9-]{0,39})/concierge-mail/thread/([0-9a-f]{12})\.([A-Za-z0-9_-]{1,64})')
RULE = 'concierge-mail.chat-links'   # rows that mirror chat_links (migrate() owns only these)
TYPE = 'about'                        # base "about": the chat is about the thread (SPEC §3.4a п. 3.3)
LINK_ID = re.compile(r'lnk_[0-9A-Z]{26}')
PAGE_MAX = 500
_CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'


def ensure(db):
    db.execute('CREATE TABLE IF NOT EXISTS obj_links(id TEXT PRIMARY KEY, from_addr TEXT NOT NULL, to_addr TEXT NOT NULL,'
               ' type TEXT NOT NULL, base TEXT, by_who TEXT NOT NULL, rule TEXT, state TEXT NOT NULL DEFAULT \'proposed\','
               ' rev INTEGER NOT NULL DEFAULT 1, deleted INTEGER NOT NULL DEFAULT 0, at TEXT NOT NULL,'
               ' change_seq INTEGER NOT NULL, updated TEXT NOT NULL, UNIQUE(from_addr, to_addr, type))')
    db.execute('CREATE INDEX IF NOT EXISTS obj_links_to ON obj_links(to_addr)')
    db.execute('CREATE INDEX IF NOT EXISTS obj_links_seq ON obj_links(change_seq)')
    db.commit()


def account_key(account):
    return hashlib.sha256(str(account).strip().lower().encode()).hexdigest()[:12]


def thread_addr(env, account, thread):
    return f'aiwb://{env}/concierge-mail/thread/{account_key(account)}.{thread}'


def chat_addr(env, chat):
    return f'aiwb://{env}/co/chat/{chat}'


def env_of(environ=None):
    """The environment of this mailbox (AIWB_ENV of its env file), or '' when there is none or it is malformed."""
    env = (os.environ if environ is None else environ).get('AIWB_ENV', '').strip()
    return env if ENV.fullmatch(env) else ''


def _ulid():
    n = (int(time.time() * 1000) << 80) | secrets.randbits(80)
    return ''.join(_CROCKFORD[(n >> (5 * i)) & 31] for i in range(25, -1, -1))


def _now():
    return time.strftime('%Y-%m-%dT%H:%M:%S', time.gmtime()) + '.%03dZ' % (int(time.time() * 1000) % 1000)


def begin(db):
    """BEGIN IMMEDIATE: the write lock before the change number is read (the store commits after every write, so a
    transaction still open here holds nothing of another caller)."""
    if db.in_transaction:
        db.commit()
    db.execute('BEGIN IMMEDIATE')


def _next_seq(db):
    return (db.execute('SELECT COALESCE(MAX(change_seq), 0) FROM obj_links').fetchone()[0] or 0) + 1


def _view(r):
    return {'id': r['id'], 'from': r['from_addr'], 'to': r['to_addr'], 'type': r['type'], 'base': r['base'], 'by': r['by_who'],
            'rule': r['rule'], 'state': r['state'], 'rev': r['rev'], 'at': r['at'], 'deleted': bool(r['deleted'])}


def _put(db, frm, to, by, state):
    """Live link frm -about-> to (inside the caller's write transaction). An existing live link keeps its author and
    state (the person's confirmation is not undone by a later agent's link); a deleted one is set anew."""
    old = db.execute('SELECT * FROM obj_links WHERE from_addr=? AND to_addr=? AND type=?', (frm, to, TYPE)).fetchone()
    if old and old['rule'] != RULE:   # a link of another rule (live or deleted) is not ours to change
        return 'foreign'
    if old and not old['deleted']:
        if state == 'confirmed' and old['state'] == 'proposed':   # the person now puts it in themselves
            db.execute('UPDATE obj_links SET state=?, by_who=?, rev=rev+1, change_seq=?, updated=? WHERE id=?',
                       ('confirmed', by, _next_seq(db), _now(), old['id']))
            return 'updated'
        return 'same'
    now = _now()
    if old:
        db.execute('UPDATE obj_links SET base=?, by_who=?, rule=?, state=?, deleted=0, rev=rev+1, at=?, change_seq=?, updated=?'
                   ' WHERE id=?', (TYPE, by, RULE, state, now, _next_seq(db), now, old['id']))
        return 'updated'
    db.execute('INSERT INTO obj_links(id, from_addr, to_addr, type, base, by_who, rule, state, rev, deleted, at, change_seq, updated)'
               ' VALUES(?,?,?,?,?,?,?,?,1,0,?,?,?)', ('lnk_' + _ulid(), frm, to, TYPE, TYPE, by, RULE, state, now, _next_seq(db), now))
    return 'inserted'


def _delete(db, frm, to):
    old = db.execute('SELECT id FROM obj_links WHERE from_addr=? AND to_addr=? AND type=? AND rule=? AND deleted=0',
                     (frm, to, TYPE, RULE)).fetchone()
    if not old:
        return 'same'
    db.execute('UPDATE obj_links SET deleted=1, rev=rev+1, change_seq=?, updated=? WHERE id=?', (_next_seq(db), _now(), old['id']))
    return 'deleted'


def linked(db, env, account, thread, chat, by):
    """chat_links got (thread, chat): project it. by = person:<env> (the Mail page, confirmed) or agent:<who> (proposed,
    SPEC §3.4a п. 3.6). Called inside the write transaction of chat_links; no env, no projection."""
    if not env:
        return None
    state = 'confirmed' if by.startswith('person:') else 'proposed'
    return _put(db, chat_addr(env, chat), thread_addr(env, account, thread), by, state)


def unlinked(db, env, account, thread, chat):
    if not env:
        return None
    return _delete(db, chat_addr(env, chat), thread_addr(env, account, thread))


def migrate(db, env, account):
    """Repeatable reconciliation chat_links -> obj_links for one mailbox: missing links are added (by module, confirmed:
    the person put them there before links had authors), links of this rule without a chat_links row are marked deleted.
    Touches only rows of RULE whose thread belongs to this account. Returns counters."""
    if not env or not account:
        return {'ok': False, 'error': 'no_env'}
    prefix = f'aiwb://{env}/concierge-mail/thread/{account_key(account)}.'
    out = {'ok': True, 'env': env, 'inserted': 0, 'updated': 0, 'deleted': 0, 'same': 0, 'foreign': 0}
    begin(db)
    try:
        want = {(chat_addr(env, r['chat_id']), thread_addr(env, account, r['thread_id']))
                for r in db.execute('SELECT thread_id, chat_id FROM chat_links WHERE account=?', (account,))}
        have = {(r['from_addr'], r['to_addr']) for r in db.execute(
            'SELECT from_addr, to_addr FROM obj_links WHERE rule=? AND type=? AND deleted=0 AND substr(to_addr, 1, ?)=?',
            (RULE, TYPE, len(prefix), prefix))}
        for frm, to in sorted(want - have):
            out[_put(db, frm, to, 'module:concierge-mail', 'confirmed')] += 1
        for frm, to in sorted(have - want):
            out[_delete(db, frm, to)] += 1
        out['same'] += len(want & have)
        db.commit()
    except BaseException:
        db.rollback()
        raise
    return out


def _check_addr(addr, env):
    addr = str(addr or '')
    m = CHAT_ADDR.fullmatch(addr) or THREAD_ADDR.fullmatch(addr)
    if not m or m.group(1) != env:
        raise ValueError('bad addr')
    return addr


def links(db, env, addr, direction='both', limit=200, live=False, before=None):
    """obj_links of one address of this environment, newest first (change_seq descending). Rejected ones are included with
    their state, unless live: then they are left out BEFORE the limit. limit+1 rows are read, so more says whether the
    page is cut; cursor = change_seq of the last row returned (pass it back as before for the next page)."""
    if not env:
        raise LookupError('no env')
    addr = _check_addr(addr, env)
    if direction not in ('out', 'in', 'both'):
        raise ValueError('bad dir')
    limit = max(1, min(int(limit or 200), PAGE_MAX))
    where = ' AND deleted=0' + (" AND state<>'rejected'" if live else '')
    args = ()
    if before is not None:
        where += ' AND change_seq<?'
        args = (max(0, int(before)),)
    rows = []
    for d, col in (('out', 'from_addr'), ('in', 'to_addr')):
        if direction in (d, 'both'):
            rows += [dict(_view(r), dir=d, seq=r['change_seq']) for r in db.execute(
                'SELECT * FROM obj_links WHERE %s=?%s ORDER BY change_seq DESC LIMIT ?' % (col, where), (addr,) + args + (limit + 1,))]
    rows.sort(key=lambda r: r['seq'], reverse=True)
    more = len(rows) > limit
    rows = rows[:limit]
    return {'addr': addr, 'links': rows, 'more': more, 'cursor': rows[-1]['seq'] if rows else None}


def changes(db, env, since=0, limit=200):
    """list(since) for an indexer of this environment: links with change_seq > since in commit order; a deleted link
    comes as {id, deleted, seq} without its ends. cursor = the last change_seq returned (since again when nothing new)."""
    if not env:
        raise LookupError('no env')
    since = max(0, int(since or 0))
    limit = max(1, min(int(limit or 200), PAGE_MAX))
    out = []
    for r in db.execute('SELECT * FROM obj_links WHERE change_seq > ? ORDER BY change_seq LIMIT ?', (since, limit)):
        out.append({'id': r['id'], 'deleted': True, 'seq': r['change_seq']} if r['deleted'] else dict(_view(r), seq=r['change_seq']))
    return {'links': out, 'cursor': out[-1]['seq'] if out else since, 'more': len(out) == limit}

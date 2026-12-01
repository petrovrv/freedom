# SPDX-License-Identifier: AGPL-3.0-or-later
"""Keeper of the WhatsApp message-card drafts at home (module whatsapp 0.7.0).

Until 0.6.x the drafts (recipient, text, purpose) lay in clear in state/modules/whatsapp/drafts.json on the site. Now they
live only here, on the home server (homehub), in one SQLite file per person, and the site carries only end-to-end encrypted
envelopes of the module home-relay: the card page and the agent's app action reach this handler through the person's relay
worker (modules/home-relay/home/relayd.py). The site sees an opaque card id in a chat line and flat counters.

  python keeper.py --root /srv/data/whatsapp/<slug> relay-handler   handler of the relay worker (JSON lines on stdin/stdout)
  python keeper.py --root ... outbox                                what is due, claimed (queued -> sending): one JSON line
  python keeper.py --root ... done --id ID --result sent|failed|unknown|not_sent [--error E] [--to NAME]
  python keeper.py --root ... status                                counters only

Relay policy (hub/wactl.py registers it, home-relay denies everything else):
  page   (the person's card)  wa_draft_get / wa_draft_save / wa_draft_send / wa_draft_cancel / wa_draft_discard
  agent  wa_draft_create (alias agent_wa_draft_create), never send: a message leaves only after the person's Send click
`outbox` / `done` are not handler actions: the home PC (home/outbox.py, where the WhatsApp service runs) reaches them over SSH
(hub/wactl.py) and sends through the library tool whatsapp-agent. The 10 s of Cancel and the Send click are checked here:
outbox hands out only a draft that was queued by wa_draft_send and whose delay is over.
"""
from __future__ import annotations

import sys

sys.dont_write_bytecode = True  # this folder is part of the signed module

import argparse  # noqa: E402
import json  # noqa: E402
import os  # noqa: E402
import re  # noqa: E402
import secrets  # noqa: E402
import sqlite3  # noqa: E402
import time  # noqa: E402
from pathlib import Path  # noqa: E402

UNDO_S = 10             # visible delay with Cancel after the person's click
KEEP = 100              # drafts kept
OPEN_MAX = 20           # open (draft/queued) drafts
TTL_S = 14 * 86400
CLAIM_STALE_S = 600     # `sending` without a report from the PC for this long becomes `unknown`
QUEUE_STALE_S = 900     # queued and not taken by the PC this long after its delay: failed, never sent late
TO_MAX, TEXT_MAX, PURPOSE_MAX, ERROR_MAX = 120, 4000, 300, 200

PAGE_ACTIONS = ('wa_draft_get', 'wa_draft_save', 'wa_draft_send', 'wa_draft_cancel', 'wa_draft_discard')
AGENT_ACTIONS = ('wa_draft_create',)
AGENT_HANDLERS = {'wa_draft_create': 'agent_wa_draft_create'}  # the alias no page action reaches
ID_RE = re.compile(r'^[A-Za-z0-9]{12,32}$')
RESULTS = ('sent', 'failed', 'unknown', 'not_sent')


def line(value, limit: int) -> str:
    """One line of text: control characters out, spaces collapsed, cut at limit."""
    return re.sub(r'\s+', ' ', re.sub(r'[\x00-\x08\x0b-\x1f\x7f]', ' ', str(value or ''))).strip()[:limit] if isinstance(value, (str, int, float)) or value is None else ''


def text_of(value, limit: int) -> str:
    """A message text: line breaks stay, other control characters go, trailing space trimmed, cut at limit."""
    if not isinstance(value, str):
        return ''
    return re.sub(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]', '', value.replace('\r\n', '\n').replace('\r', '\n')).strip()[:limit]


class Keeper:
    def __init__(self, root, env: str):
        self.root = Path(root)
        self.env = env
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.db = sqlite3.connect(str(self.root / 'drafts.sqlite3'), timeout=10, isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.db.execute('PRAGMA busy_timeout=10000')
        self.db.execute('CREATE TABLE IF NOT EXISTS drafts(id TEXT PRIMARY KEY, recipient TEXT NOT NULL, text TEXT NOT NULL,'
                        ' purpose TEXT NOT NULL, state TEXT NOT NULL, rev INTEGER NOT NULL, created INTEGER NOT NULL,'
                        ' updated INTEGER NOT NULL, send_after INTEGER NOT NULL DEFAULT 0, claimed INTEGER NOT NULL DEFAULT 0,'
                        ' sent_at INTEGER NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT "", sent_to TEXT NOT NULL DEFAULT "")')

    # --- every operation is one transaction that first settles what went stale and prunes -----------------------------
    def _tx(self, fn, now=None):
        now = int(time.time() if now is None else now)
        self.db.execute('BEGIN IMMEDIATE')
        try:
            self.db.execute("UPDATE drafts SET state='unknown', text='', purpose='', error='no answer from the home PC', updated=?"
                            " WHERE state='sending' AND ? - claimed > ?", (now, now, CLAIM_STALE_S))
            self.db.execute("UPDATE drafts SET state='failed', text='', purpose='', error='service_offline', updated=?"
                            " WHERE state='queued' AND ? - send_after > ?", (now, now, QUEUE_STALE_S))
            self.db.execute('DELETE FROM drafts WHERE ? - updated > ?', (now, TTL_S))
            self.db.execute('DELETE FROM drafts WHERE id NOT IN (SELECT id FROM drafts ORDER BY created DESC, rowid DESC LIMIT ?)', (KEEP,))
            out = fn(now)
            self.db.execute('COMMIT')
            return out
        except BaseException:
            self.db.execute('ROLLBACK')
            raise

    def _finish(self, id_: str, state: str, error: str, now: int):
        """A final state: the person's text and the purpose are not kept any longer."""
        self.db.execute("UPDATE drafts SET state=?, text='', purpose='', error=?, updated=? WHERE id=?", (state, error, now, id_))

    @staticmethod
    def _view(r, now: int) -> dict:
        return {'id': r['id'], 'to': r['recipient'], 'text': r['text'], 'purpose': r['purpose'], 'state': r['state'], 'rev': r['rev'],
                'undo': max(0, r['send_after'] - now) if r['state'] == 'queued' else 0, 'created': r['created'], 'updated': r['updated'],
                'sentAt': r['sent_at'], 'reason': r['error'], 'sentTo': r['sent_to']}

    @staticmethod
    def _fields(args: dict):
        to, text = line(args.get('to'), TO_MAX), text_of(args.get('text'), TEXT_MAX)
        if not to:
            raise ValueError('no_recipient')
        if not text:
            raise ValueError('empty_text')
        return to, text, line(args.get('purpose'), PURPOSE_MAX)

    def _row(self, args: dict):
        id_ = args.get('id')
        if not isinstance(id_, str) or not ID_RE.match(id_):
            raise ValueError('bad_id')
        r = self.db.execute('SELECT * FROM drafts WHERE id=?', (id_,)).fetchone()
        if r is None:
            raise ValueError('not_found')
        if 'rev' in args and args['rev'] is not None and int(args['rev']) != r['rev']:
            raise ValueError('conflict')
        return r

    # --- agent ----------------------------------------------------------------------------------------------------------
    def agent_wa_draft_create(self, args: dict) -> dict:
        to, text, purpose = self._fields(args)

        def go(now):
            if self.db.execute("SELECT COUNT(*) FROM drafts WHERE state IN ('draft','queued')").fetchone()[0] >= OPEN_MAX:
                raise ValueError('too_many_drafts')
            id_ = 'D' + ''.join(secrets.choice('ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789') for _ in range(15))
            self.db.execute("INSERT INTO drafts(id, recipient, text, purpose, state, rev, created, updated) VALUES(?,?,?,?, 'draft', 1, ?, ?)",
                            (id_, to, text, purpose, now, now))
            return {'id': id_, 'state': 'draft', 'card': f'[[card whatsapp/draft id={id_}]]',
                    'note': 'A draft only: the owner edits it in the card and sends it with their own click (10 s to cancel).'}
        return self._tx(go)

    # --- rollout 0.6 -> 0.7: drafts the site still held -------------------------------------------------------------------
    def import_old(self, items, now=None) -> dict:
        """Open drafts exported by the site (host op wa_drafts_export). Only this store's environment; the same id, so the
        card already in the chat finds it. A queued one comes back as a draft (rev + 1): its 10 s window ran on the site,
        the person clicks Send once more - nothing goes out by itself. -> {ok, ids: kept here (new or already), skipped}."""
        def go(now):
            ids, skipped = [], 0
            for it in items if isinstance(items, list) else []:
                try:
                    if not isinstance(it, dict) or it.get('env') != self.env or it.get('state') not in ('draft', 'queued'):
                        raise ValueError('foreign')
                    id_ = it.get('id')
                    if not isinstance(id_, str) or not ID_RE.match(id_):
                        raise ValueError('bad_id')
                    to, text, purpose = self._fields(it)
                except ValueError:
                    skipped += 1
                    continue
                if self.db.execute('SELECT 1 FROM drafts WHERE id=?', (id_,)).fetchone():
                    ids.append(id_)
                    continue
                if self.db.execute("SELECT COUNT(*) FROM drafts WHERE state IN ('draft','queued')").fetchone()[0] >= OPEN_MAX:
                    skipped += 1
                    continue
                rev = max(1, int(it.get('rev') or 1)) + 1
                created = int(it.get('created') or now) or now
                self.db.execute("INSERT INTO drafts(id, recipient, text, purpose, state, rev, created, updated)"
                                " VALUES(?,?,?,?, 'draft', ?, ?, ?)", (id_, to, text, purpose, rev, min(created, now), now))
                ids.append(id_)
            return {'ok': True, 'ids': ids, 'skipped': skipped}
        return self._tx(go, now)

    # --- the person's card ----------------------------------------------------------------------------------------------
    def wa_draft_get(self, args: dict) -> dict:
        return self._tx(lambda now: self._view(self._row(args), now))

    def wa_draft_save(self, args: dict) -> dict:
        to, text, purpose = self._fields(args)

        def go(now):
            r = self._row(args)
            if r['state'] != 'draft':
                raise ValueError('not_a_draft')
            rev = r['rev'] + (1 if (to, text, purpose) != (r['recipient'], r['text'], r['purpose']) else 0)
            self.db.execute('UPDATE drafts SET recipient=?, text=?, purpose=?, rev=?, updated=? WHERE id=?', (to, text, purpose, rev, now, r['id']))
            return self._view(self._row({'id': r['id']}), now)
        return self._tx(go)

    def wa_draft_send(self, args: dict) -> dict:
        """The person's Send click: queues the draft for UNDO_S seconds (Cancel until then). The revision is required."""
        if args.get('rev') is None:
            raise ValueError('conflict')

        def go(now):
            r = self._row(args)
            if r['state'] != 'draft':
                raise ValueError('not_a_draft')
            self.db.execute("UPDATE drafts SET state='queued', send_after=?, error='', updated=? WHERE id=?", (now + UNDO_S, now, r['id']))
            return self._view(self._row({'id': r['id']}), now)
        return self._tx(go)

    def wa_draft_cancel(self, args: dict) -> dict:
        def go(now):
            r = self._row(args)
            if r['state'] != 'queued':
                raise ValueError('not_queued')
            if now >= r['send_after']:
                raise ValueError('too_late')
            self.db.execute("UPDATE drafts SET state='draft', send_after=0, updated=? WHERE id=?", (now, r['id']))
            return self._view(self._row({'id': r['id']}), now)
        return self._tx(go)

    def wa_draft_discard(self, args: dict) -> dict:
        def go(now):
            r = self._row(args)
            if r['state'] != 'draft':
                raise ValueError('not_a_draft')
            self._finish(r['id'], 'discarded', '', now)
            return self._view(self._row({'id': r['id']}), now)
        return self._tx(go)

    # --- the home PC (over SSH, not a relay action) ---------------------------------------------------------------------
    def outbox(self, now=None) -> dict:
        """Claims the drafts whose delay is over (queued -> sending), at most 5. Handed out once: what the PC does not
        report turns `unknown` after CLAIM_STALE_S. -> {items [{id, to, text, purpose}]}"""
        def go(now):
            out = []
            for r in self.db.execute("SELECT * FROM drafts WHERE state='queued' AND send_after <= ? ORDER BY send_after LIMIT 5", (now,)).fetchall():
                self.db.execute("UPDATE drafts SET state='sending', claimed=?, updated=? WHERE id=?", (now, now, r['id']))
                out.append({'id': r['id'], 'to': r['recipient'], 'text': r['text'], 'purpose': r['purpose']})
            return {'items': out}
        return self._tx(go, now)

    def done(self, id_: str, result: str, error: str = '', to: str = '') -> dict:
        if not isinstance(id_, str) or not ID_RE.match(id_):
            raise ValueError('bad_id')
        if result not in RESULTS:
            raise ValueError('bad_result')
        error, to = line(error, ERROR_MAX), line(to, TO_MAX)

        def go(now):
            r = self.db.execute('SELECT * FROM drafts WHERE id=?', (id_,)).fetchone()
            if r is None or r['state'] not in ('sending', 'unknown'):
                raise ValueError('not_sending')
            if result == 'not_sent':  # nothing was handed to WhatsApp: the draft is the person's again with its text
                self.db.execute("UPDATE drafts SET state='draft', send_after=0, claimed=0, error=?, updated=? WHERE id=?",
                                (error or 'not sent', now, id_))
                return {'ok': True}
            self._finish(id_, result, error, now)
            if result == 'sent':
                self.db.execute('UPDATE drafts SET sent_at=?, sent_to=? WHERE id=?', (now, to, id_))
            return {'ok': True}
        return self._tx(go)

    def status(self) -> dict:
        """Flat counters for the tray; never a recipient or a text."""
        def go(now):
            n = dict(self.db.execute('SELECT state, COUNT(*) FROM drafts GROUP BY state').fetchall())
            return {'bound': True, 'open': n.get('draft', 0), 'queued': n.get('queued', 0), 'sending': n.get('sending', 0)}
        return self._tx(go)

    def handle(self, request) -> dict:
        action = request.get('action') if isinstance(request, dict) else None
        args = request.get('args') if isinstance(request, dict) else None
        if not isinstance(args, dict):
            args = {}
        if action in PAGE_ACTIONS or action in AGENT_HANDLERS.values():
            return getattr(self, action)(args)
        raise ValueError('unknown action')  # outbox / done and everything else are not reachable through the relay


def handle_line(keeper, bound: bool, raw) -> dict:
    """One JSON line of the relay worker -> one answer dict."""
    try:
        req = json.loads(raw)
    except ValueError:
        return {'ok': False, 'error': 'bad_request'}
    op = req.get('op') if isinstance(req, dict) else None
    if op == 'status':
        return {'status': keeper.status() if bound else {'bound': False}}
    if op != 'call':
        return {'ok': False, 'error': 'bad_request'}
    if not bound:
        return {'ok': False, 'error': 'not_bound'}
    try:
        return {'ok': True, 'result': keeper.handle({'action': req.get('action'), 'args': req.get('args') or {}})}
    except (ValueError, LookupError, TypeError) as exc:
        return {'ok': False, 'error': str(exc)[:100]}
    except Exception:
        return {'ok': False, 'error': 'worker_error'}


def is_bound(environ) -> bool:
    return bool(environ.get('AIWB_ENV')) and environ.get('AIWB_ENV') == environ.get('HOME_RELAY_ENV')


def main(argv=None, environ=None, stdin=None, stdout=None) -> int:
    environ = os.environ if environ is None else environ
    ap = argparse.ArgumentParser(prog='keeper.py', allow_abbrev=False)
    ap.add_argument('--root', required=True)
    sub = ap.add_subparsers(dest='cmd', required=True)
    sub.add_parser('relay-handler')
    sub.add_parser('outbox')
    sub.add_parser('status')
    sub.add_parser('import')  # stdin: JSON list from the site's wa_drafts_export (rollout 0.7.0)
    d = sub.add_parser('done')
    d.add_argument('--id', required=True)
    d.add_argument('--result', required=True)
    d.add_argument('--error', default='')
    d.add_argument('--to', default='')
    a = ap.parse_args(argv)
    stdin, stdout = stdin or sys.stdin.buffer, stdout or sys.stdout.buffer
    bound = is_bound(environ)
    if not bound:
        print('keeper: this store does not belong to the environment of the worker', file=sys.stderr, flush=True)
    if a.cmd == 'relay-handler':
        keeper = Keeper(a.root, environ.get('AIWB_ENV', ''))
        for raw in iter(stdin.readline, b''):
            stdout.write(json.dumps(handle_line(keeper, bound, raw), ensure_ascii=False, separators=(',', ':')).encode() + b'\n')
            stdout.flush()
        return 0
    # CLI of the PC: the env file of the person is loaded by wactl (systemd EnvironmentFile), AIWB_ENV must be there
    if not environ.get('AIWB_ENV'):
        print(json.dumps({'ok': False, 'error': 'not_bound'}))
        return 1
    keeper = Keeper(a.root, environ['AIWB_ENV'])
    try:
        if a.cmd == 'outbox':
            out = keeper.outbox()
        elif a.cmd == 'done':
            out = keeper.done(a.id, a.result, a.error, a.to)
        elif a.cmd == 'import':
            out = keeper.import_old(json.loads(stdin.read().decode('utf-8') or '[]'))
        else:
            out = keeper.status()
    except ValueError as exc:
        print(json.dumps({'ok': False, 'error': str(exc)[:100]}))
        return 1
    print(json.dumps(out, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    sys.exit(main())

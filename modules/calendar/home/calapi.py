"""Calendar handler of one person for the home relay (module home-relay): answers the person's Calendar page and tray.

The worker home-relay@<slug> opens the sealed requests of the person's pages and hands the ones for this module to this
handler (`calcli.py relay-handler`, one long-lived process, JSON lines on stdin/stdout, see
modules/home-relay/home/relayd.py). Binding: the handler serves this calendar only when it belongs to the environment
the worker serves (AIWB_ENV of /etc/calendar/<slug>.env == HOME_RELAY_ENV); otherwise every call gets `not_bound`.

Read only towards the provider (calendar 0.1). The only thing a call may change is our own view setting of a
calendar (shown / counts as busy), which never goes to the provider.
"""
from __future__ import annotations

import html
import json
import os
import re
import sys
from datetime import timedelta

from calstore import UTC, counts_busy, iso, mark_conflicts, now_utc, parse_ref, parse_utc, public, ref_of  # noqa: F401  (re-exported for calcli)

RANGE_MAX_DAYS = 45      # one view (a week, a month of agenda) per call; the relay answer must stay well under 8 MB
DESCRIPTION_MAX = 20000
LINK = re.compile(r'''(?i)href\s*=\s*["']((?:https|mailto):[^"'\s<>]+)["']''')


def text_of(description):
    """Event description (Google allows some HTML) -> plain text + its https/mailto links; the page shows only text."""
    raw = description or ''
    links = []
    for u in LINK.findall(raw):
        u = html.unescape(u)
        if u not in links:
            links.append(u)
    t = re.sub(r'(?i)<br\s*/?>|</p\s*>|</div\s*>|</li\s*>', '\n', raw)
    t = re.sub(r'<[^>]*>', '', t)
    t = html.unescape(t)
    t = re.sub(r'[ \t\r\f\v]+', ' ', t)
    t = re.sub(r'\n\s*\n\s*\n+', '\n\n', t).strip()
    for u in re.findall(r'(?:https|mailto):[^\s<>"\')\]]+', t):
        if u not in links:
            links.append(u)
    return t[:DESCRIPTION_MAX], links[:50]


def _when(args, name):
    v = str(args.get(name) or '')
    try:
        return parse_utc(v)
    except ValueError:
        raise ValueError('bad_' + name)


class CalApi:
    def __init__(self, store, account, reader_factory=None, writer_factory=None, env=None):
        self.store, self.account = store, account
        self.env = os.environ.get("AIWB_ENV", "") if env is None else env
        import calwrite
        self.reader_factory = reader_factory or (lambda: calwrite.provider(False, account))
        self.writer_factory = writer_factory or (lambda: calwrite.provider(True, account))

    # --- tray ---------------------------------------------------------------------------------------------------
    def status(self):
        """At most 20 flat values, no event content: the site sees them (home-relay status is not sealed)."""
        now = now_utc()
        auth = self.store.meta('auth_error')
        items = self.store.instances(now - timedelta(hours=12), now + timedelta(days=7))
        nxt = next((i for i in items if not i['allDay'] and i['_e'] > now and i['my'] != 'declined'
                    and i['_s'] < now + timedelta(hours=24)), None)
        conflicts = sum(1 for i in items if i['conflict'] and i['_e'] > now)
        return {'bound': True, 'account': self.account, 'synced': self.store.meta('synced'),
                'auth': 'needs_consent' if auth else ('ok' if self.store.meta('synced') else 'never'),
                'metadata': json.loads(self.store.meta('metadata_status', '{}')).get('status', 'off'),
                'next_start': nxt['start'] if nxt else '', 'next_end': nxt['end'] if nxt else '',
                'conflicts': conflicts, 'calendars': len(self.store.calendars())}

    # --- page ---------------------------------------------------------------------------------------------------
    def handle(self, request):
        action, args = request.get('action'), request.get('args') or {}
        if not isinstance(args, dict):
            raise ValueError('bad_args')
        if action in ('obj_resolve', 'obj_get', 'obj_links', 'obj_changes', 'obj_link'):
            from calobjects import CalendarObjects
            proof = request.get('_source_verified')
            visible = lambda addr: proof == {'env': self.env, 'addr': addr} or (isinstance(proof, dict) and proof.get('env') == self.env and addr in proof.get('addrs', []))
            return CalendarObjects(self.store, self.env, self.account, visible).handle(action, args)
        if action == 'edit_event':
            import calwrite
            return calwrite.editable(self, args)
        if action in ('event_change', 'agent_event_change'):
            import calwrite
            return calwrite.change(self, args)
        if action == 'overview':
            return self.overview()
        if action == 'range':
            return self.range(args)
        if action == 'event':
            return self.event(args)
        if action == 'upcoming':
            return self.upcoming(args)
        if action == 'calendar_set':
            return self.calendar_set(args)
        raise ValueError('unknown_action')

    def overview(self):
        cals = [{'provider': c['provider'], 'account': c['account'], 'id': c['id'], 'title': c['title'],
                 'color': c['color'], 'role': c['role'], 'primary': bool(c['is_primary']), 'tz': c['tz'],
                 'show': bool(c['show']), 'busy': bool(c['busy']), 'synced': c['synced'], 'error': c['error']}
                for c in self.store.calendars()]
        return {'account': self.account, 'synced': self.store.meta('synced'), 'authError': self.store.meta('auth_error'),
                'calendars': cals, 'capabilities': {'read': True, 'write': True}}

    def range(self, args):
        start, end = _when(args, 'from'), _when(args, 'to')
        if end <= start or end - start > timedelta(days=RANGE_MAX_DAYS):
            raise ValueError('bad_range')
        return {'from': iso(start), 'to': iso(end), 'synced': self.store.meta('synced'),
                'items': public(self.store.instances(start, end))}

    def upcoming(self, args):
        """The tray's popover: next 3 meetings today/tomorrow and the conflicts of the next 7 days (titles: sealed)."""
        now = now_utc()
        items = self.store.instances(now - timedelta(hours=12), now + timedelta(days=7))
        nxt = [i for i in items if not i['allDay'] and i['_e'] > now and i['my'] != 'declined'][:3]
        conflicts = [i for i in items if i['conflict'] and i['_e'] > now][:10]
        return {'next': public(nxt), 'conflicts': public(conflicts), 'synced': self.store.meta('synced')}

    def event(self, args):
        if args.get('ref') and not args.get('key'):
            return self.card(args)
        key = str(args.get('key') or '')
        base, _, occurrence = key.rpartition('~') if '~' in key else (key, '', '')
        row = self.store.event(base)
        if row is None:
            raise LookupError('not_found')
        text, links = text_of(row['description'])
        attendees = json.loads(row['attendees'] or '[]')
        return {'key': key, 'ref': ref_of(key), 'summary': row['summary'], 'location': row['location'], 'description': text, 'links': links,
                'status': row['status'], 'allDay': bool(row['all_day']), 'start': row['start_utc'], 'end': row['end_utc'],
                'date': row['start_date'], 'endDate': row['end_date'], 'occurrence': occurrence, 'tz': row['tz'],
                'organizer': row['organizer'], 'organizerSelf': bool(row['organizer_self']), 'attendees': attendees[:200],
                'my': row['my_response'], 'video': row['video'] if row['video'].startswith('https:') else '',
                'htmlLink': row['html_link'] if row['html_link'].startswith('https://www.google.com/calendar/') else '',
                'transparency': row['transparency'], 'series': bool(json.loads(row['recurrence'] or '[]')) or bool(row['recurring_id']),
                'tainted': bool(row['tainted']), 'guard': row['guard'], 'updated': row['updated']}

    def card(self, args):
        """Event by `ref` (message card `[[card calendar/event id=<ref>]]`): the event (or its occurrence) in full, with what it collides with.
        Read only; `ref` comes from range / upcoming / event. A series without an occurrence in the ref shows its next one."""
        h, occ = parse_ref(args.get('ref'))
        row = self.store.event_by_hash(h)
        if row is None:
            raise LookupError('not_found')
        base = '|'.join([row['provider'], row['account'], row['cal_id'], row['id']])
        key = base + ('~' + occ if occ else '')
        ev = self.event({'key': key})
        now = now_utc()
        if occ:
            anchor = parse_utc(occ if 'T' in occ else occ + 'T00:00:00Z')
            start, end = anchor - timedelta(days=1), anchor + timedelta(days=2)
        elif ev['series']:
            start, end = now - timedelta(hours=12), now + timedelta(days=RANGE_MAX_DAYS)
        else:
            s0 = ev['start'] or (ev['date'] + 'T00:00:00Z')
            anchor = parse_utc(s0)
            start, end = anchor - timedelta(days=1), anchor + timedelta(days=3)
        items = self.store.instances(start, end)
        mine = next((i for i in items if i['key'] == key or (not occ and i['key'].split('~')[0] == base)), None)
        if mine is None:
            # a calendar the person hides: its instances are shown here all the same (no collisions are listed for them)
            mine = next((i for i in self.store.instances(start, end, only_shown=False)
                         if i['key'] == key or (not occ and i['key'].split('~')[0] == base)), None)
        if mine is None:
            if occ:
                # the occurrence is gone from the series (cancelled or moved): never the master's own dates as a meeting
                return dict(ev, key=key, ref=ref_of(key), status='cancelled', start='', end='', date='', endDate='', allDay=False,
                            conflict=False, conflicts=[], synced=self.store.meta('synced'))
            if ev['status'] == 'cancelled' and not ev['series']:
                return dict(ev, key=key, ref=ref_of(key), conflict=False, conflicts=[], synced=self.store.meta('synced'))
            raise LookupError('not_found')  # a series without a coming occurrence, or an event without a time
        out = dict(ev, key=mine['key'] if mine else key, ref=ref_of(mine['key'] if mine else key))
        if mine:
            for k in ('start', 'end', 'date', 'endDate', 'allDay', 'conflict', 'softConflict', 'cal', 'calTitle', 'color'):
                if k in mine:
                    out[k] = mine[k]
        out['conflicts'] = []
        if mine and '_s' in mine and not mine['allDay'] and counts_busy(mine):
            for i in items:
                if i['key'] != mine['key'] and not i['allDay'] and counts_busy(i) and i['_s'] < mine['_e'] and i['_e'] > mine['_s']:
                    out['conflicts'].append({k: i[k] for k in ('key', 'summary', 'start', 'end') if k in i})
        out['conflicts'] = out['conflicts'][:10]
        out['synced'] = self.store.meta('synced')
        return out

    def calendar_set(self, args):
        """Our own view of a calendar (never sent to the provider): shown, counts as busy."""
        cal = next((c for c in self.store.calendars() if c['id'] == args.get('id')
                    and c['provider'] == args.get('provider', 'google') and c['account'] == self.account), None)
        if cal is None:
            raise LookupError('not_found')
        self.store.set_calendar(cal['provider'], cal['account'], cal['id'],
                                show=args.get('show') if isinstance(args.get('show'), bool) else None,
                                busy=args.get('busy') if isinstance(args.get('busy'), bool) else None)
        return self.overview()


def handle_line(api, bound, line):
    """One JSON line of the relay worker -> one answer dict."""
    try:
        req = json.loads(line)
    except ValueError:
        return {'ok': False, 'error': 'bad_request'}
    op = req.get('op') if isinstance(req, dict) else None
    if op == 'status':
        if not bound:
            return {'status': {'bound': False}}
        try:
            return {'status': api.status()}
        except Exception:
            return {'status': {'bound': True, 'error': 'status_failed'}}
    if op != 'call':
        return {'ok': False, 'error': 'bad_request'}
    if not bound:
        return {'ok': False, 'error': 'not_bound'}
    try:
        if req.get('action') == '_obj_sources':
            from calobjects import CalendarObjects
            return {'ok': True, 'result': CalendarObjects(api.store, api.env, api.account).sources()}
        return {'ok': True, 'result': api.handle({'action': req.get('action'), 'args': req.get('args') or {}, '_source_verified': req.get('_source_verified')})}
    except PermissionError:
        return {'ok': False, 'error': 'calendar_write_consent_required'}
    except (ValueError, LookupError) as exc:
        return {'ok': False, 'error': str(exc)[:100]}
    except Exception:
        return {'ok': False, 'error': 'worker_error'}


def handler_main(store, stdin=None, stdout=None, environ=None):
    """Entry of `calcli.py relay-handler` (started by the home-relay worker with the person's calendar env file)."""
    environ = os.environ if environ is None else environ
    stdin, stdout = stdin or sys.stdin.buffer, stdout or sys.stdout.buffer
    account = environ.get('ACCOUNT', '').strip().lower()
    bound = bool(account) and bool(environ.get('AIWB_ENV')) and environ.get('AIWB_ENV') == environ.get('HOME_RELAY_ENV')
    if not bound:
        print('relay-handler: this calendar does not belong to the environment of the worker', file=sys.stderr, flush=True)
    store.db.execute('PRAGMA busy_timeout=10000')
    api = CalApi(store, account, env=environ.get("AIWB_ENV", ""))
    for line in iter(stdin.readline, b''):
        out = handle_line(api, bound, line)
        stdout.write(json.dumps(out, ensure_ascii=False, separators=(',', ':')).encode() + b'\n')
        stdout.flush()

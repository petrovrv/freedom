# SPDX-License-Identifier: AGPL-3.0-or-later
"""Reviewed Google event snapshots and conditional writes for page and agent routes."""
import json
import uuid
from datetime import datetime
from urllib.parse import quote
from zoneinfo import ZoneInfo

from calstore import parse_ref, parse_utc
from providers.google import Google, event, _time

FIELDS = {'summary', 'location', 'description', 'start', 'end', 'recurrence', 'attendees',
          'reminders', 'transparency', 'visibility', 'colorId', 'guestsCanModify',
          'guestsCanInviteOthers', 'guestsCanSeeOtherGuests'}


def provider(write=False, account=None):
    import accounts
    return Google(accounts.TokenSource(accounts.credential_path(),
                  capabilities=['calendar.read', 'calendar.write'] if write else ['calendar.read'], require_account=account))


def path(cal, eid=''):
    return '/calendars/' + quote(cal, safe='') + '/events' + ('/' + quote(eid, safe='') if eid else '')


def calendar(api, cid):
    cal = next((c for c in api.store.calendars() if c['id'] == cid and c['account'] == api.account
                and c['provider'] == 'google'), None)
    if not cal:
        raise ValueError('calendar_not_found')
    return cal


def editable(api, args):
    """Resolve a generated occurrence through Google; never guess its provider ID."""
    key = args.get('key', '')
    if args.get('ref') and not key:
        h, occ = parse_ref(args['ref'])
        row = api.store.event_by_hash(h)
        if row is None:
            raise ValueError('event_not_found')
        key = '|'.join(row[k] for k in ('provider', 'account', 'cal_id', 'id')) + ('~' + occ if occ else '')
    base, _, occ = key.rpartition('~') if '~' in key else (key, '', '')
    row = api.store.event(base)
    if not row or row['account'] != api.account or row['provider'] != 'google':
        raise ValueError('event_not_found')
    cal = calendar(api, row['cal_id'])
    scope = args.get('scope', 'instance')
    if scope not in ('instance', 'series'):
        raise ValueError('bad_scope')
    prov = api.reader_factory()
    eid = row['recurring_id'] if scope == 'series' and row['recurring_id'] else row['id']
    if occ and scope == 'instance' and json.loads(row['recurrence'] or '[]'):
        params = {'originalStart': occ, 'showDeleted': 'true', 'maxResults': 2500}
        matches = []
        while True:
            data = prov.get(path(cal['id'], eid) + '/instances', **params)
            for i in data.get('items', []):
                utc, date, _ = _time(i.get('originalStartTime'))
                if (utc or date) == occ:
                    matches.append(i)
            if not data.get('nextPageToken'):
                break
            params['pageToken'] = data['nextPageToken']
        if len(matches) != 1:
            raise ValueError('instance_not_found_reload')
        eid = matches[0]['id']
    raw = prov.get(path(cal['id'], eid))
    if raw.get('status') == 'cancelled':
        raise ValueError('event_cancelled')
    return {'calendar_id': cal['id'], 'role': cal['role'], 'scope': scope,
            'snapshot': json.dumps(raw, ensure_ascii=False), 'event_id': eid, 'etag': raw.get('etag', '')}


def validate_body(body, create=False):
    if not isinstance(body, dict) or set(body) - FIELDS:
        raise ValueError('unsupported_event_fields')
    for key in ('summary', 'location', 'description'):
        if key in body and (not isinstance(body[key], str) or len(body[key]) > 20000):
            raise ValueError('bad_' + key)
    if create and not {'start', 'end'} <= set(body):
        raise ValueError('start_and_end_required')
    if ('start' in body) != ('end' in body):
        raise ValueError('start_and_end_required')
    if 'start' in body:
        times = []
        kinds = []
        for part in ('start', 'end'):
            value = body[part]
            if not isinstance(value, dict) or set(value) - {'date', 'dateTime', 'timeZone'}:
                raise ValueError('bad_time')
            if ('date' in value) == ('dateTime' in value):
                raise ValueError('bad_time')
            if value.get('timeZone'):
                ZoneInfo(value['timeZone'])
            if 'date' in value:
                times.append(datetime.strptime(value['date'], '%Y-%m-%d'))
                kinds.append('date')
            else:
                dt = datetime.fromisoformat(value['dateTime'].replace('Z', '+00:00'))
                if dt.tzinfo is None:
                    raise ValueError('time_offset_required')
                times.append(dt); kinds.append('dateTime')
        if kinds[0] != kinds[1] or times[1] <= times[0]:
            raise ValueError('end_must_follow_start')
    if 'attendees' in body:
        if not isinstance(body['attendees'], list) or len(body['attendees']) > 200:
            raise ValueError('bad_attendees')
        for a in body['attendees']:
            if not isinstance(a, dict) or not isinstance(a.get('email'), str) or '@' not in a['email']:
                raise ValueError('bad_attendee_email')
    if 'recurrence' in body:
        if not isinstance(body['recurrence'], list) or any(not isinstance(x, str) or len(x) > 2000
                                                        for x in body['recurrence']):
            raise ValueError('bad_recurrence')
    return body


def change(api, args):
    operation = args.get('operation')
    if operation not in ('create', 'update', 'delete', 'respond', 'move'):
        raise ValueError('bad_operation')
    notify = args.get('send_updates')
    if notify not in ('all', 'externalOnly', 'none'):
        raise ValueError('notification_choice_required')
    cal = calendar(api, args.get('calendar_id'))
    if cal['role'] not in ('owner', 'writer'):
        raise ValueError('calendar_read_only')
    try:
        body = json.loads(args.get('changes') or '{}')
        snapshot = json.loads(args.get('snapshot') or '{}')
    except (ValueError, TypeError):
        raise ValueError('invalid_json')
    if not isinstance(snapshot, dict):
        raise ValueError('invalid_snapshot')
    if operation in ('create', 'update'):
        validate_body(body, create=operation == 'create')
    elif body:
        raise ValueError('unexpected_changes')
    eid, etag = snapshot.get('id'), snapshot.get('etag')
    if operation != 'create' and (not isinstance(eid, str) or not eid or not isinstance(etag, str) or not etag):
        raise ValueError('reviewed_snapshot_required')
    if operation == 'create' and snapshot:
        raise ValueError('unexpected_snapshot')
    if operation == 'move':
        dest = calendar(api, args.get('destination'))
        if dest['role'] not in ('writer', 'owner'):
            raise ValueError('destination_read_only')
        if dest['id'] == cal['id']:
            raise ValueError('same_calendar')
    if operation == 'respond' and args.get('response') not in ('accepted', 'declined', 'tentative'):
        raise ValueError('bad_response')
    prov = api.writer_factory()
    current = None
    if operation != 'create':
        current = prov.get(path(cal['id'], eid))
        # Full snapshot is the human-readable immutable preview, and cannot lie about what the etag names.
        if current != snapshot or current.get('status') == 'cancelled':
            raise ValueError('event_changed_reload')
    query = {'sendUpdates': notify}
    target = path(cal['id'], eid or '')
    if operation == 'create':
        body['id'] = uuid.uuid4().hex  # base32hex-compatible; no automatic replay
        raw = prov.change('POST', path(cal['id']), body, **query)
    elif operation == 'delete':
        prov.change('DELETE', target, etag=etag, **query)
        raw = dict(current, status='cancelled')
    elif operation == 'respond':
        attendees = current.get('attendees', [])
        mine = next((a for a in attendees if a.get('self')), None)
        if mine is None:
            raise ValueError('not_an_invitee')
        mine['responseStatus'] = args['response']
        raw = prov.change('PATCH', target, {'attendees': attendees}, etag=etag, **query)
    elif operation == 'move':
        raw = prov.change('POST', target + '/move', etag=etag, destination=dest['id'], **query)
    else:
        if not body:
            raise ValueError('no_changes')
        raw = prov.change('PATCH', target, body, etag=etag, **query)
    # The provider has committed. Cache failure must not masquerade as a failed write.
    warning = ''
    try:
        if operation == 'move':
            api.store.apply('google', api.account, cal['id'], [event(dict(current, status='cancelled'), cal['tz'])], cal['sync_token'])
            api.store.apply('google', api.account, dest['id'], [event(raw, dest['tz'])], dest['sync_token'])
        else:
            api.store.apply('google', api.account, cal['id'], [event(raw, cal['tz'])], cal['sync_token'])
    except Exception:
        warning = 'saved_at_google_local_copy_needs_sync'
    return {'saved': True, 'operation': operation, 'event_id': raw.get('id', eid), 'warning': warning}

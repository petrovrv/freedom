# SPDX-License-Identifier: AGPL-3.0-or-later
"""Keeper-only private metadata sync. Never changes event content or deletes events."""
import json
from urllib.parse import quote
from aiwb_external import Conflict, conditional
from calobjects import CalendarObjects, locator


def write_event(prov, cal_id, event_id, calculate):
    path = '/calendars/'+quote(cal_id, safe='')+'/events/'+quote(event_id, safe='')
    status = {'status': 'unchanged'}

    def build(fresh):
        # Recheck ACL and event permissions on every 412 retry.
        cal = prov.get('/users/me/calendarList/'+quote(cal_id, safe=''))
        if (cal.get('accessRole') not in ('owner', 'writer') or fresh.get('status') == 'cancelled'
                or not ((fresh.get('organizer') or {}).get('self') or fresh.get('guestsCanModify') is True)):
            status['status'] = 'read_only'
            return None
        if not fresh.get('etag'):
            status['status'] = 'missing_etag'
            return None
        desired = calculate(fresh)
        ext = fresh.get('extendedProperties') or {}
        private = ext.get('private') or {}
        if all(private.get(k) == v for k,v in desired.items()): return None
        merged = dict(private, **desired)
        props = list(merged.items()) + list((ext.get('shared') or {}).items())
        if len(props) > 300 or sum(len(k.encode())+len(v.encode()) for k,v in props) > 32768:
            status['status'] = 'property_capacity'
            return None
        # PATCH only our keys; unrelated private/shared values remain at Google.
        return {'extendedProperties': {'private': desired}}

    def write(fresh, patch):
        try: prov.change('PATCH', path, patch, etag=fresh['etag'], sendUpdates='none')
        except ValueError as exc:
            if str(exc) == 'event_changed_reload': raise Conflict() from None
            raise
        return {'status': 'written'}

    result = conditional(lambda: prov.get(path), build, write)
    return status if result['status']=='unchanged' else result


def synchronize(store, account, env, writer_factory=None):
    if not env: return {'status':'unbound', 'imported':0}
    keeper = CalendarObjects(store, env, account)
    keeper.refresh()
    imported = keeper.import_metadata() if store.meta('metadata_import', '1') == '1' else 0
    result = {'status':'off', 'imported':imported, 'written':0, 'skipped':0}
    if store.meta('metadata_writeback', '0') != '1': return result
    try:
        if writer_factory is None:
            from calwrite import provider
            writer_factory = lambda: provider(write=True, account=account)
        prov = writer_factory()
        # Force consent validation once even if there are no eligible events.
        prov.token()
    except (PermissionError, ValueError):
        result['status'] = 'reconnect_required'
        return result
    result['status'] = 'ok'
    rows = store.db.execute("SELECT e.* FROM events e JOIN calendars c ON c.provider=e.provider AND c.account=e.account AND c.id=e.cal_id "
        "WHERE e.provider='google' AND e.account=? AND e.status!='cancelled' AND e.recurring_id='' AND c.gone=0 AND c.access_blocked=0 AND c.role IN ('owner','writer')", (account,)).fetchall()
    for row in rows:
        obj = store.db.execute('SELECT id FROM calendar_objects WHERE locator=? AND deleted=0', (locator(row),)).fetchone()
        if not obj: continue  # our deleted card never deletes anything outside
        try:
            def calculate(fresh):
                addr = keeper.prefix+obj['id']
                # Import the fresh remote version before recalculating, including on 412.
                # Concurrent links become proposals instead of being overwritten.
                if store.meta('metadata_import','1') == '1':
                    result['imported'] += keeper.import_properties(addr, (fresh.get('extendedProperties') or {}).get('private', {}))
                    return keeper.export_metadata(addr)
                # Import disabled: preserve valid concurrent remote links on the wire
                # without storing proposals, still respecting existing local decisions.
                from aiwb_external import decode
                remote = decode((fresh.get('extendedProperties') or {}).get('private', {}), env)
                return keeper.export_metadata(addr, additional=remote['links'])
            written = write_event(prov, row['cal_id'], row['id'], calculate)
            if written['status']=='written': result['written'] += 1
            else:
                result['skipped'] += 1
                if written['status'] not in ('unchanged','read_only'): result['status'] = written['status']
        except (PermissionError, ValueError) as exc:
            result['status'] = 'reconnect_required' if isinstance(exc, PermissionError) or 'consent' in str(exc) else 'metadata_failed'
            result['skipped'] += 1
        except Exception:
            # Do not log event text, provider error bodies or identifiers.
            result['status'] = 'metadata_failed'
            result['skipped'] += 1
    return result

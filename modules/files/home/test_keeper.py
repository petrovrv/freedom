# SPDX-License-Identifier: AGPL-3.0-or-later
"""Tests of the keeper of files (SPEC §3.4c, acceptance п. 8) on synthetic data. Run: python -m unittest test_keeper (in this folder)."""
import io
import json
import multiprocessing
import os
import sqlite3
import tempfile
import unittest
from pathlib import Path

import cardstore
import keeper

HERE = Path(__file__).resolve().parent
ENV = 'alice'
CHAT = 'aiwb://alice/co/chat/CHAT-20261201000000-AB12'
MSG = CHAT + '/msg/7'
T0 = '2026-12-01T10:00:00Z'
ACC = 'a' * 12


def ev(n, type_='discover', obj=None, version=None, **kw):
    e = {'contract': 1, 'event_id': '%032x' % n, 'type': type_, 'observed_utc': T0, 'tool': 'test-adapter', 'tool_version': '1',
         'actor': 'tool', 'object': obj or {}}
    if version is not None:
        e['version'] = version
    e.update(kw)
    return e


def path_obj(path='C:\\Docs\\Report.docx', device='pc-1', **kw):
    return {'path': {'device': device, 'path': path}, **kw}


def drive_obj(pid='FILEID1', **kw):
    return {'drive': {'account': ACC, 'provider_id': pid}, **kw}


def local_obj(fid='100', vol='V1', ctime=None, **kw):
    lo = {'device': 'pc-1', 'volume': vol, 'file_id': fid}
    if ctime:
        lo['ctime_utc'] = ctime
    return {'local': lo, **kw}


def _worker(args):
    root, n = args
    k = keeper.Keeper(root, ENV)
    res = k.store.observe([ev(1, 'read', drive_obj('SAME'), version={'revision': 'r1', 'modified_utc': T0})], k.files.process)[0]
    k.close()
    return res


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name) / 'files'
        self.k = keeper.Keeper(self.root, ENV)
        self.addCleanup(self.tmp.cleanup)
        self.addCleanup(lambda: self.k.store.close())

    def obs(self, *events):
        return self.k.store.observe(list(events), self.k.files.process)

    def one(self, e):
        return self.obs(e)[0]

    def card(self, res):
        return self.k.obj_get({'addr': res['addr']})

    def count(self, table):
        return self.k.store.db.execute(f'SELECT COUNT(*) FROM {table}').fetchone()[0]


class Identity(Base):
    def test_repeat_and_idempotency(self):  # п. 8.1
        e = ev(1, 'read', drive_obj(), version={'revision': 'r1', 'modified_utc': T0})
        a, b = self.one(e), self.one(e)
        self.assertTrue(a['ok'])
        self.assertEqual(a, b)
        self.assertEqual((self.count('objects'), self.count('events')), (1, 1))
        self.assertEqual(self.card(a)['history']['read'], 1)

    def test_same_event_id_other_content_is_a_conflict(self):
        self.one(ev(1, 'read', drive_obj()))
        res = self.one(ev(1, 'read', drive_obj('OTHER')))
        self.assertEqual((res['ok'], res['code']), (False, 'event_conflict'))
        self.assertEqual((self.count('objects'), self.count('events')), (1, 1))

    def test_parallel_observe_of_one_file_id(self):  # п. 8.1: threads
        import threading
        out, errs = [], []

        def run(n):
            try:
                k = keeper.Keeper(self.root, ENV)
                out.append(k.store.observe([ev(10 + n, 'read', drive_obj('PAR'), version={'revision': 'r1', 'modified_utc': T0})], k.files.process)[0])
                k.store.close()
            except Exception as exc:   # pragma: no cover
                errs.append(exc)
        ts = [threading.Thread(target=run, args=(n,)) for n in range(6)]
        [t.start() for t in ts]
        [t.join() for t in ts]
        self.assertEqual(errs, [])
        self.assertTrue(all(r['ok'] for r in out), out)
        self.assertEqual(len({r['addr'] for r in out}), 1)
        self.assertEqual((self.count('objects'), self.count('events')), (1, 6))

    def test_parallel_observe_processes(self):  # п. 8.1: processes, the same event_id
        with multiprocessing.get_context('spawn').Pool(3) as pool:
            res = pool.map(_worker, [(str(self.root), n) for n in range(6)])
        self.assertTrue(all(r['ok'] for r in res), res)
        self.assertEqual(len({r['addr'] for r in res}), 1)
        self.assertEqual((self.count('objects'), self.count('events')), (1, 1))

    def test_id_is_26_crockford_issued_by_the_keeper(self):
        res = self.one(ev(1, 'discover', drive_obj()))
        oid = res['addr'].rsplit('/', 1)[1]
        self.assertRegex(oid, r'^[0-9A-HJKMNP-TV-Z]{26}$')
        self.assertEqual(res['addr'], f'aiwb://alice/files/file/{oid}')
        # a client cannot choose the id: an unknown address is not_found, nothing is created
        bad = self.one(ev(2, 'discover', {'addr': 'aiwb://alice/files/file/' + '0' * 26}))
        self.assertEqual(bad['code'], 'not_found')
        self.assertEqual(self.count('objects'), 1)

    def test_path_then_drive_one_object_stable(self):  # п. 8.2
        a = self.one(ev(1, 'discover', path_obj()))
        self.assertEqual(a['identity'], 'provisional')
        b = self.one(ev(2, 'read', {**path_obj(), **drive_obj()}))
        self.assertEqual(a['addr'], b['addr'])
        self.assertEqual(self.card(b)['identity'], 'stable')
        self.assertEqual(self.count('objects'), 1)

    def test_same_path_other_file_id_two_objects_possibly_same(self):  # п. 8.2
        a = self.one(ev(1, 'discover', {**path_obj(), **drive_obj('ONE')}))
        b = self.one(ev(2, 'discover', {**path_obj(), **drive_obj('TWO')}))
        self.assertNotEqual(a['addr'], b['addr'])
        self.assertEqual(self.count('objects'), 2)
        links = self.k.obj_links({'addr': b['addr']})['links']
        self.assertEqual([(l['type'], l['state'], l['base']) for l in links], [('files.possibly-same', 'proposed', 'related')])
        self.assertEqual(links[0]['from'], b['addr'])
        self.assertEqual(links[0]['to'], a['addr'])
        # the old holder lost its path locator (missing), the new one holds it
        states = dict(self.k.store.db.execute("SELECT obj_id, state FROM locators WHERE type='path'").fetchall())
        self.assertEqual(sorted(states.values()), ['active', 'missing'])

    def test_path_case_insensitive_on_windows_only(self):
        a = self.one(ev(1, 'discover', path_obj('C:\\Docs\\A.txt')))
        b = self.one(ev(2, 'discover', path_obj('c:/docs/a.TXT')))
        self.assertEqual(a['addr'], b['addr'])
        c = self.one(ev(3, 'discover', path_obj('/home/x/A.txt', 'srv')))
        d = self.one(ev(4, 'discover', path_obj('/home/x/a.txt', 'srv')))
        self.assertNotEqual(c['addr'], d['addr'])

    def test_no_auto_merge_by_name_or_hash(self):
        a = self.one(ev(1, 'discover', {**drive_obj('A1'), 'name': 'plan.pdf'}, version={'sha256': 'a' * 64}))
        b = self.one(ev(2, 'discover', {**drive_obj('B1'), 'name': 'plan.pdf'}, version={'sha256': 'a' * 64}))
        self.assertNotEqual(a['addr'], b['addr'])
        self.assertEqual(self.k.obj_links({'addr': a['addr']})['links'], [])

    def test_two_strong_locators_of_two_objects_conflict(self):
        self.one(ev(1, 'discover', drive_obj('D1')))
        self.one(ev(2, 'discover', local_obj('9')))
        res = self.one(ev(3, 'discover', {**drive_obj('D1'), **local_obj('9')}))
        self.assertEqual(res['code'], 'locator_conflict')
        self.assertEqual(self.count('objects'), 2)

    def test_local_file_id_reused_by_the_os(self):
        v1 = {'size': 100, 'mtime_utc': T0}
        a = self.one(ev(1, 'read', {**local_obj('55', ctime='2026-01-01T00:00:00Z'), **path_obj('/d/a.txt', 'pc-1')}, version=v1))
        # same file again: nothing changes
        same = self.one(ev(2, 'read', local_obj('55', ctime='2026-01-01T00:00:00Z'), version={'size': 120, 'mtime_utc': '2026-12-02T10:00:00Z'}))
        self.assertEqual(a['addr'], same['addr'])
        # the OS hands file_id 55 to another file: size and creation time both differ
        b = self.one(ev(3, 'read', local_obj('55', ctime='2026-12-03T00:00:00Z'), version={'size': 7, 'mtime_utc': '2026-12-03T10:00:00Z'}))
        self.assertNotEqual(a['addr'], b['addr'])
        links = self.k.obj_links({'addr': b['addr']})['links']
        self.assertEqual([l['type'] for l in links], ['files.possibly-same'])
        self.assertEqual(self.card(a)['state'], 'missing')
        self.assertEqual(self.card(b)['state'], 'live')

    def test_local_without_ctime_is_not_declared_reused(self):
        a = self.one(ev(1, 'read', local_obj('55'), version={'size': 100, 'mtime_utc': T0}))
        b = self.one(ev(2, 'read', local_obj('55'), version={'size': 5, 'mtime_utc': '2026-12-03T10:00:00Z'}))
        self.assertEqual(a['addr'], b['addr'])

    def test_gone_marks_missing_and_reappearance_makes_live(self):
        a = self.one(ev(1, 'discover', {**local_obj('3'), **path_obj('/d/x.txt', 'pc-1')}))
        self.assertEqual(self.card(a)['state'], 'live')
        self.one(ev(2, 'discover', local_obj('3'), gone=True))
        self.assertEqual(self.card(a)['state'], 'missing')
        # a device that was not reachable is not "missing": no event, state unchanged (nothing to test but the card stays)
        self.one(ev(3, 'read', local_obj('3')))
        self.assertEqual(self.card(a)['state'], 'live')

    def test_gone_only_for_discover(self):
        res = self.one(ev(1, 'read', drive_obj(), gone=True))
        self.assertEqual(res['code'], 'bad_event')


class Versions(Base):
    def test_late_old_version_does_not_roll_back_current(self):  # п. 8.3
        new = self.one(ev(1, 'read', drive_obj(), version={'revision': 'r2', 'modified_utc': '2026-12-02T10:00:00Z'}))
        self.one(ev(2, 'read', drive_obj(), version={'revision': 'r1', 'modified_utc': '2026-12-01T10:00:00Z'}, observed_utc='2026-12-03T00:00:00Z'))
        vs = self.card(new)['versions']
        self.assertEqual({v['key']: v['current'] for v in vs}, {'drive:r2': True, 'drive:r1': False})

    def test_equal_times_hold_both(self):
        a = self.one(ev(1, 'read', drive_obj(), version={'sha256': 'a' * 64, 'size': 1, 'mtime_utc': T0}))
        self.one(ev(2, 'read', drive_obj(), version={'sha256': 'b' * 64, 'size': 1, 'mtime_utc': T0}))
        self.assertEqual([v['current'] for v in self.card(a)['versions']], [True, True])

    def test_version_keys_and_strength(self):
        a = self.one(ev(1, 'read', drive_obj(), version={'revision': 'rev9', 'md5': 'a' * 32, 'modified_utc': T0}))
        self.assertEqual(a['version'], 'drive:rev9')
        b = self.one(ev(2, 'read', local_obj('1'), version={'sha256': 'c' * 64, 'mtime_utc': T0}))
        self.assertEqual(b['version'], 'sha256:' + 'c' * 64)
        c = self.one(ev(3, 'read', local_obj('2'), version={'size': 10, 'mtime_utc': T0}))
        self.assertEqual(c['version'], 'meta:10:2026-12-01T10:00:00.000000Z')
        self.assertEqual(self.card(c)['versions'][0]['strength'], 'weak')

    def test_read_without_version_is_allowed_and_not_current(self):
        a = self.one(ev(1, 'read', drive_obj()))
        card = self.card(a)
        self.assertFalse(card['version_known'])
        self.assertEqual(card['familiarity'], {'level': 'none', 'unversioned': 'read'})

    def test_familiarity_by_current_version(self):
        a = self.one(ev(1, 'read', drive_obj(), version={'revision': 'r1', 'modified_utc': T0}, fragment={'pages': [1, 3]}))
        self.assertEqual(self.card(a)['familiarity']['level'], 'read-fragment')
        self.one(ev(2, 'read', drive_obj(), version={'revision': 'r1', 'modified_utc': T0}))
        self.assertEqual(self.card(a)['familiarity']['level'], 'read')
        self.one(ev(3, 'use', drive_obj(), version={'revision': 'r1', 'modified_utc': T0}, chat=CHAT))
        self.assertEqual(self.card(a)['familiarity']['level'], 'use')
        # a newer version resets it: the new version was only seen
        self.one(ev(4, 'discover', drive_obj(), version={'revision': 'r2', 'modified_utc': '2026-12-05T00:00:00Z'}))
        self.assertEqual(self.card(a)['familiarity']['level'], 'discover')

    def test_card_fields(self):
        a = self.one(ev(1, 'write', {**drive_obj(), 'name': 'Plan.pdf'}, version={'revision': 'r1', 'modified_utc': T0}))
        c = self.card(a)
        for k in ('addr', 'kind', 'title', 'place', 'identity', 'state', 'versions', 'familiarity', 'history', 'first_seen', 'last_seen', 'tainted'):
            self.assertIn(k, c)
        self.assertEqual((c['level'], c['kind'], c['title'], c['tainted']), (4, 'files.file', 'Plan.pdf', False))
        self.assertEqual(c['history'], {'discover': 0, 'read': 0, 'use': 0, 'write': 1})

    def test_only_ten_versions_in_card(self):
        a = None
        for i in range(12):
            a = self.one(ev(i + 1, 'read', drive_obj(), version={'revision': 'r%d' % i, 'modified_utc': '2026-12-01T10:%02d:00Z' % i}))
        self.assertEqual(len(self.card(a)['versions']), 10)


class Events(Base):
    def test_use_needs_chat_or_message_and_links(self):
        self.assertEqual(self.one(ev(1, 'use', drive_obj()))['code'], 'use_needs_chat')
        a = self.one(ev(2, 'use', drive_obj(), version={'revision': 'r1', 'modified_utc': T0}, message=MSG, actor='person', purpose='summarize'))
        self.assertEqual(a['flags'], ['unverified_version'])     # no read of that version before
        link = self.k.obj_links({'addr': a['addr']})['links'][0]
        self.assertEqual((link['type'], link['base'], link['by'], link['state'], link['w'], link['rule']),
                         ('files.used-in', 'related', 'person', 'proposed', 0.5, 'files.use.v1'))
        self.assertEqual(link['from'], a['addr'] + '@drive:r1')
        self.assertEqual(link['to'], MSG)
        self.one(ev(3, 'read', drive_obj(), version={'revision': 'r1', 'modified_utc': T0}))
        b = self.one(ev(4, 'use', drive_obj(), version={'revision': 'r1', 'modified_utc': T0}, chat=CHAT))
        self.assertNotIn('flags', b)

    def test_links_found_by_chat_and_message_address(self):
        a = self.one(ev(1, 'use', drive_obj(), message=MSG))
        self.assertEqual([l['dir'] for l in self.k.obj_links({'addr': MSG})['links']], ['in'])
        self.assertEqual(len(self.k.obj_links({'addr': CHAT})['links']), 1)        # a chat sees the links to its messages
        self.assertEqual(len(self.k.obj_links({'addr': a['addr'], 'dir': 'in'})['links']), 0)

    def test_pair_rule_rejected_blocks_new_automatic_link(self):
        a = self.one(ev(1, 'use', drive_obj(), message=MSG))
        lid = self.k.obj_links({'addr': a['addr']})['links'][0]['id']
        self.k.link_state({'id': lid, 'state': 'rejected'})
        res = self.one(ev(2, 'use', drive_obj(), version={'revision': 'r2', 'modified_utc': T0}, message=MSG))
        self.assertEqual(res['link'], 'blocked')
        self.assertEqual(self.count('links'), 1)
        self.assertEqual(self.k.obj_links({'addr': a['addr'], 'live': True})['links'], [])
        # a second use of the same pair does not duplicate a live link either
        b = self.one(ev(3, 'use', drive_obj('OTHER'), message=MSG))
        self.assertEqual(self.one(ev(4, 'use', drive_obj('OTHER'), message=MSG))['link'], 'exists')
        self.assertEqual(self.count('links'), 2)
        self.assertTrue(b['ok'])

    def test_agent_has_no_page_action(self):
        self.assertNotIn('link_state', keeper.AGENT_ACTIONS)
        self.assertNotIn('link_state', keeper.AGENT_HANDLERS)

    def test_agent_observe_is_an_agent_claim(self):
        r = self.k.handle({'action': 'agent_observe', 'args': {'events': json.dumps([ev(1, 'use', drive_obj(), chat=CHAT, actor='person')])}})
        self.assertTrue(r['results'][0]['ok'])
        row = self.k.store.db.execute('SELECT actor, via FROM events').fetchone()
        self.assertEqual((row['actor'], row['via']), ('agent', 'agent-claim'))
        self.assertEqual(self.k.obj_links({'addr': r['results'][0]['addr']})['links'][0]['by'], 'agent')

    def test_catalog_discover_does_not_raise_familiarity_and_needs_discover(self):
        self.assertEqual(self.one(ev(1, 'read', drive_obj(), via='catalog'))['code'], 'bad_event')

    def test_fragment_types(self):
        good = ({'pages': [1, 2]}, {'sheet': 'S1', 'range': 'A1:B2'}, {'lines': [1, 9]}, {'chars': [0, 100]}, {'selector': '#a'})
        for n, frag in enumerate(good):
            self.assertTrue(self.one(ev(100 + n, 'read', drive_obj(), fragment=frag))['ok'], frag)
        for n, frag in enumerate(({'pages': [3, 1]}, {'pages': 'x'}, {'range': 'A1'}, {'nonsense': 1}, {})):
            self.assertEqual(self.one(ev(900 + n, 'read', drive_obj(), fragment=frag))['code'], 'bad_fragment', frag)

    def test_envelope_validation(self):
        for patch, code in (({'contract': 2}, 'bad_contract'), ({'event_id': 'xyz'}, 'bad_event_id'), ({'type': 'delete'}, 'bad_type'),
                            ({'observed_utc': 'yesterday'}, 'bad_time'), ({'actor': 'root'}, 'bad_event'),
                            ({'chat': 'aiwb://bob/co/chat/CHAT-20261201000000-AB12'}, 'bad_chat'),
                            ({'message': 'https://example.org/x'}, 'bad_message'), ({'purpose': 'x'}, 'bad_purpose')):
            e = ev(1, 'discover', drive_obj())
            e.update(patch)
            self.assertEqual(self.one(e)['code'], code, patch)
        self.assertEqual(self.count('objects'), 0)

    def test_purpose_goes_through_the_secret_filter(self):
        res = self.one(ev(1, 'use', drive_obj(), chat=CHAT, purpose='use key sk-abcdefghijkl1234'))
        self.assertEqual(res['code'], 'refused_secret')
        self.assertEqual(self.count('objects'), 0)

    def test_package_limits(self):
        with self.assertRaises(cardstore.Refused):
            self.k.store.observe([], self.k.files.process)
        with self.assertRaises(cardstore.Refused):
            self.k.store.observe([ev(i + 1, 'discover', drive_obj('P%d' % i)) for i in range(101)], self.k.files.process)
        big = ev(1, 'discover', drive_obj(), junk='x' * (512 * 1024))
        with self.assertRaises(cardstore.Refused) as c:
            self.k.store.observe([big], self.k.files.process)
        self.assertEqual(c.exception.code, 'batch_too_big')

    def test_history_full_is_explicit(self):
        k = keeper.Keeper(Path(self.tmp.name) / 'small', ENV, limits={'events': 3, 'objects': 2})
        self.addCleanup(k.store.close)
        r = k.store.observe([ev(i + 1, 'discover', drive_obj('F%d' % i)) for i in range(4)], k.files.process)
        self.assertEqual([x['ok'] for x in r], [True, True, False, False])
        self.assertEqual(r[2]['code'], 'history_full')     # objects: 2 reached, nothing evicted
        self.assertEqual(k.store.db.execute('SELECT COUNT(*) FROM objects').fetchone()[0], 2)

    def test_partial_failure_of_a_package_does_not_stop_the_rest(self):
        r = self.obs(ev(1, 'discover', drive_obj('A')), ev(2, 'bogus', drive_obj('B')), ev(3, 'discover', drive_obj('C')))
        self.assertEqual([x['ok'] for x in r], [True, False, True])
        self.assertEqual([x['i'] for x in r], [0, 1, 2])

    def test_malformed_event_is_an_item_error_not_a_crash(self):
        r = self.obs(ev(1, 'discover', {'drive': 'oops'}), ev(2, 'discover', {'drive': {'account': 5}}), 'string', ev(3, 'discover', None))
        self.assertEqual([x['ok'] for x in r], [False] * 4)


class VersionedCard(Base):
    def test_card_of_a_versioned_address_names_the_version(self):
        a = self.one(ev(1, 'use', drive_obj(), version={'revision': 'r1', 'modified_utc': T0}, message=MSG))
        self.one(ev(2, 'read', drive_obj(), version={'revision': 'r2', 'modified_utc': '2026-12-02T10:00:00Z'}))
        old = self.k.obj_get({'addr': a['addr'] + '@drive:r1'})
        self.assertEqual((old['addr'], old['at_version']), (a['addr'] + '@drive:r1', {'key': 'drive:r1', 'known': True, 'current': False}))
        self.assertEqual(self.k.obj_get({'addr': a['addr'] + '@drive:zz'})['at_version'], {'key': 'drive:zz', 'known': False, 'current': False})
        self.assertNotIn('at_version', self.k.obj_get({'addr': a['addr']}))


class Relay(Base):
    def line(self, action, args, bound=True):
        return keeper.handle_line(self.k, bound, json.dumps({'op': 'call', 'action': action, 'args': args}).encode())

    def test_foreign_relay_env_is_refused_on_every_call(self):  # п. 8.6
        env = {'AIWB_ENV': 'alice', 'HOME_RELAY_ENV': 'bob'}
        self.assertFalse(keeper.is_bound(env))
        for action in keeper.PAGE_ACTIONS:
            self.assertEqual(self.line(action, {}, bound=False), {'ok': False, 'error': 'bad_binding'})
        self.assertEqual(keeper.handle_line(self.k, False, b'{"op":"status"}'), {'status': {'bound': False}})
        self.assertTrue(keeper.is_bound({'AIWB_ENV': 'alice', 'HOME_RELAY_ENV': 'alice'}))
        self.assertFalse(keeper.is_bound({'HOME_RELAY_ENV': 'alice'}))

    def test_unbound_handler_never_creates_the_store(self):
        root = Path(self.tmp.name) / 'never'
        out = io.BytesIO()
        err = io.StringIO()
        old, sys_err = None, None
        import sys
        old, sys.stderr = sys.stderr, err
        try:
            keeper.main(['--root', str(root), 'relay-handler'], environ={'AIWB_ENV': 'alice', 'HOME_RELAY_ENV': 'bob'},
                        stdin=io.BytesIO(b'{"op":"call","action":"status","args":{}}\n'), stdout=out)
        finally:
            sys.stderr = old
        self.assertEqual(json.loads(out.getvalue()), {'ok': False, 'error': 'bad_binding'})
        self.assertFalse((root / 'cards.sqlite3').exists())

    def test_store_of_another_environment_is_refused(self):
        self.k.store.close()
        with self.assertRaises(cardstore.Refused) as c:
            keeper.Keeper(self.root, 'bob')
        self.assertEqual(c.exception.code, 'bad_binding')
        self.k = keeper.Keeper(self.root, ENV)

    def test_environment_is_never_an_argument(self):
        r = self.line('observe', {'env': 'bob', 'events': [ev(1, 'discover', drive_obj())]})
        self.assertTrue(r['ok'])
        self.assertEqual(self.k.store.env, 'alice')
        foreign = self.line('obj_get', {'addr': 'aiwb://bob/files/file/' + '0' * 26})
        self.assertEqual(foreign, {'ok': False, 'error': 'bad_addr'})

    def test_unknown_and_internal_actions_are_refused(self):
        for action in ('forget', 'catalog_bind', 'agent_observe_', '__init__', 'store', 'outbox'):
            self.assertEqual(self.line(action, {})['ok'], False, action)

    def test_all_six_actions_over_the_relay(self):
        r = self.line('observe', {'events': [ev(1, 'use', drive_obj('RX'), version={'revision': 'r1', 'modified_utc': T0}, message=MSG)]})
        addr = r['result']['results'][0]['addr']
        self.assertEqual(self.line('resolve', {'account': ACC, 'provider_id': 'RX'})['result'], {'addr': addr, 'identity': 'stable'})
        self.assertEqual(self.line('resolve', {'account': ACC, 'provider_id': 'NONE'})['result'], {'addr': None, 'identity': None})
        self.assertEqual(self.line('obj_get', {'addr': addr})['result']['addr'], addr)
        self.assertEqual(len(self.line('obj_links', {'addr': addr})['result']['links']), 1)
        ch = self.line('obj_changes', {'since': 0})['result']
        self.assertEqual(len(ch['links']), 1)
        self.assertEqual(self.line('obj_changes', {'since': ch['cursor']})['result']['links'], [])
        st = self.line('status', {})['result']
        self.assertEqual((st['objects'], st['events'], st['links']), (1, 1, 1))
        self.assertEqual(keeper.handle_line(self.k, True, b'{"op":"status"}'), {'status': {'bound': True, 'objects': 1, 'events': 1, 'links': 1}})

    def test_status_has_no_paths(self):
        self.one(ev(1, 'discover', path_obj('C:\\Secret Folder\\plan.docx')))
        self.assertNotIn('Secret', json.dumps(self.k.status()))

    def test_agent_actions_match_the_manifest(self):
        m = json.loads((HERE.parent / 'module.json').read_text(encoding='utf-8'))
        declared = {a['op']: a for a in m['provides']['actions']}
        self.assertEqual(set(declared), set(keeper.AGENT_ACTIONS))
        self.assertTrue(all(a['via'] == 'home-relay' and a['outward'] is False for a in declared.values()))
        self.assertNotIn('link_state', declared)


class Changes(Base):
    def test_feed_by_cursor_and_forget_tombstone(self):
        a = self.one(ev(1, 'use', drive_obj('G1'), message=MSG))
        self.one(ev(2, 'use', drive_obj('G2'), chat=CHAT))
        feed = self.k.obj_changes({'since': 0})
        self.assertEqual([l['seq'] for l in feed['links']], [1, 2])
        out = self.k.store.forget(a['addr'])
        self.assertEqual(out['links'], 1)
        feed = self.k.obj_changes({'since': 2})
        self.assertEqual(len(feed['links']), 1)
        self.assertEqual(set(feed['links'][0]), {'id', 'deleted', 'seq'})
        for t in ('objects', 'locators', 'versions', 'events', 'page_aliases'):
            self.assertEqual(self.count(t), 1 if t in ('objects', 'locators', 'events') else 0, t)
        with self.assertRaises(cardstore.Refused):
            self.k.obj_get({'addr': a['addr']})

    def test_links_pagination_and_cursor(self):
        for i in range(5):
            self.one(ev(i + 1, 'use', drive_obj('P%d' % i), chat=CHAT))
        page = self.k.obj_links({'addr': CHAT, 'limit': 2})
        self.assertEqual((len(page['links']), page['more']), (2, True))
        nxt = self.k.obj_links({'addr': CHAT, 'limit': 10, 'before': page['cursor']})
        self.assertEqual((len(nxt['links']), nxt['more']), (3, False))


class CatalogBind(Base):
    def cand(self, name, evid, addr=MSG, kind='file'):
        return {'id': 1, 'kind': kind, 'name': name, 'evidence': [{'id': evid, 'eventId': 'e', 'addr': addr, 'quote': 'x'}]}

    def test_one_name_links_two_same_names_do_not_repeat_is_idempotent(self):  # п. 8.7
        a = self.one(ev(1, 'discover', {**drive_obj('K1'), 'name': 'Budget 2026.xlsx'}))
        self.one(ev(2, 'discover', {**drive_obj('K2'), 'name': 'Plan.docx'}))
        self.one(ev(3, 'discover', {**drive_obj('K3'), 'name': 'plan.DOCX'}))
        items = [self.cand('budget  2026.XLSX', 'ev-1'), self.cand('Plan.docx', 'ev-2'), self.cand('missing.pdf', 'ev-3'),
                 self.cand('https://x.org/a', 'ev-4', kind='web')]
        r = self.k.files.catalog_bind(items, T0)
        self.assertEqual((r['candidates'], r['linked'], r['ambiguous'], r['unknown']), (3, 1, 1, 1))
        links = self.k.obj_links({'addr': a['addr']})['links']
        self.assertEqual([(l['type'], l['base'], l['by'], l['state'], l['w'], l['to']) for l in links],
                         [('files.mentioned-in', 'mentions', 'catalog', 'proposed', 0.5, MSG)])
        before = (self.count('events'), self.count('links'))
        again = self.k.files.catalog_bind(items, T0)
        self.assertEqual((self.count('events'), self.count('links')), before)       # no duplicates
        self.assertEqual((again['linked'], again['replayed']), (0, 1))
        self.assertEqual(self.count('objects'), 3)                                  # a name never creates an object

    def test_missing_object_is_not_a_match_and_no_address_is_skipped(self):
        a = self.one(ev(1, 'discover', {**local_obj('1'), 'name': 'gone.txt'}))
        self.one(ev(2, 'discover', local_obj('1'), gone=True))
        r = self.k.files.catalog_bind([self.cand('gone.txt', 'e1')], T0)
        self.assertEqual(r['unknown'], 1)
        self.assertEqual(self.card(a)['state'], 'missing')
        self.one(ev(3, 'read', local_obj('1')))
        r = self.k.files.catalog_bind([{**self.cand('gone.txt', 'e1'), 'evidence': [{'id': 'e1', 'addr': None}]}], T0)
        self.assertEqual((r['no_addr'], r['linked']), (1, 0))
        self.assertTrue(a['ok'])

    def test_catalog_event_id_is_deterministic(self):
        import hashlib
        self.one(ev(1, 'discover', {**drive_obj('K1'), 'name': 'a.txt'}))
        self.k.files.catalog_bind([self.cand('a.txt', 'EVID')], T0)
        want = hashlib.sha256('\x1f'.join(('catalog-bind', 'EVID', 'files')).encode()).hexdigest()[:32]
        self.assertIsNotNone(self.k.store.db.execute('SELECT 1 FROM events WHERE event_id=?', (want,)).fetchone())

    def test_pair_rule_respected_by_catalog(self):
        a = self.one(ev(1, 'discover', {**drive_obj('K1'), 'name': 'a.txt'}))
        self.k.files.catalog_bind([self.cand('a.txt', 'E1')], T0)
        lid = self.k.obj_links({'addr': a['addr']})['links'][0]['id']
        self.k.link_state({'id': lid, 'state': 'rejected'})
        r = self.k.files.catalog_bind([self.cand('a.txt', 'E2')], T0)
        self.assertEqual((r['linked'], r['blocked']), (0, 1))


class Cli(Base):
    def run_cli(self, argv, stdin=b'', env=None):
        out = io.BytesIO()
        rc = keeper.main(['--root', str(self.root)] + argv, environ=env or {'AIWB_ENV': ENV}, stdin=io.BytesIO(stdin), stdout=out)
        return rc

    def test_cli_needs_env(self):
        self.assertEqual(self.run_cli(['status'], env={'OTHER': '1'}), 1)

    def test_cli_observe_resolve_get_links_forget(self):
        import contextlib
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            self.assertEqual(self.run_cli(['observe', '-'], json.dumps([ev(1, 'use', drive_obj('CL'), message=MSG)]).encode()), 0)
            res = json.loads(buf.getvalue())['results'][0]
            buf.truncate(0), buf.seek(0)
            self.assertEqual(self.run_cli(['resolve', json.dumps({'account': ACC, 'provider_id': 'CL'})]), 0)
            self.assertEqual(json.loads(buf.getvalue())['addr'], res['addr'])
            self.assertEqual(self.run_cli(['get', res['addr']]), 0)
            self.assertEqual(self.run_cli(['links', res['addr']]), 0)
            self.assertEqual(self.run_cli(['changes']), 0)
            self.assertEqual(self.run_cli(['status']), 0)
            self.assertEqual(self.run_cli(['forget', res['addr']]), 0)
            self.assertEqual(self.run_cli(['get', res['addr']]), 1)
        self.assertEqual(self.count('objects'), 0)

    def test_cli_bad_json_prints_no_input(self):
        import contextlib
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            self.assertEqual(self.run_cli(['observe', '-'], b'[{"secret-ish": '), 1)
        self.assertEqual(json.loads(buf.getvalue()), {'ok': False, 'error': 'bad_json'})


class SameCopy(unittest.TestCase):
    def test_cardstore_is_byte_identical_in_both_modules(self):  # п. 8.9
        a = (HERE / 'cardstore.py').read_bytes()
        b = (HERE.parent.parent / 'web' / 'home' / 'cardstore.py').read_bytes()
        self.assertEqual(a, b)


if __name__ == '__main__':
    unittest.main()

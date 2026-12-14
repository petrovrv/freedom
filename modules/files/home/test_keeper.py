# SPDX-License-Identifier: AGPL-3.0-or-later
"""Tests of the keeper of files (SPEC §3.4c, acceptance п. 8) on synthetic data. Run: python -m unittest test_keeper (in this folder)."""
import contextlib
import hashlib
import io
import json
import multiprocessing
import sys
import tempfile
import threading
import unittest
from pathlib import Path

import cardstore
import keeper

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent.parent / 'home-relay' / 'home'))
sys.path.insert(0, str(HERE.parent.parent / 'home-relay' / 'home' / 'hub'))
sys.path.insert(0, str(HERE.parent.parent / 'provider-accounts' / 'home' / 'hub'))
import relayctl  # noqa: E402
import relayd  # noqa: E402
ENV = 'alice'
CHAT = 'aiwb://alice/co/chat/CHAT-20261201000000-AB12'
MSG = CHAT + '/msg/7'
T0 = '2026-12-01T10:00:00Z'
T1 = '2026-12-01T11:00:00Z'
ACC = 'a' * 12
H1, H2 = 'a' * 64, 'b' * 64


def ev(n, type_='discover', obj=None, version=None, **kw):
    e = {'contract': 1, 'event_id': '%032x' % n, 'type': type_, 'observed_utc': T0, 'tool': 'test-adapter', 'tool_version': '1', 'object': obj or {}}
    if version is not None:
        e['version'] = version
    e.update(kw)
    return e


def path_obj(path='C:\\Docs\\Report.docx', device='pc-1', **kw):
    return {'path': {'device': device, 'path': path}, **kw}


def drive_obj(pid='FILEID1', **kw):
    return {'drive': {'account': ACC, 'provider_id': pid}, **kw}


def local_obj(fid='100', vol='V1', created=None, **kw):
    lo = {'device': 'pc-1', 'volume': vol, 'file_id': fid}
    if created:
        lo['created_utc'] = created
    return {'local': lo, **kw}


def _worker(args):
    root, n = args
    k = keeper.Keeper(root, ENV)
    res = k.store.observe([ev(1, 'read', drive_obj('SAME'), version={'revision': 'r1', 'modified_utc': T0})], k.files.process, 'agent')['results'][0]
    k.close()
    return res


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name) / 'aiwb-files'
        self.k = keeper.Keeper(self.root, ENV)
        self.addCleanup(self.tmp.cleanup)
        self.addCleanup(lambda: self.k.close())

    def obs(self, *events, path='agent'):
        return self.k.store.observe(list(events), self.k.files.process, path)['results']

    def one(self, e, path='agent'):
        return self.obs(e, path=path)[0]

    def card(self, res):
        return self.k.obj_get({'addr': res['addr']})

    def count(self, table, where=''):
        return self.k.store.db.execute(f'SELECT COUNT(*) FROM {table} {where}').fetchone()[0]

    def links(self, addr, **kw):
        return self.k.obj_links({'addr': addr, **kw})['items']


class Nanoseconds(Base):
    NS = 1800000000123456001

    def obj(self, ns=None, utc=None):
        obj = local_obj(created=utc)
        if ns is not None:
            obj['local']['created_ns'] = ns
        return obj

    def test_foreign_installation_card(self):
        remote = self.k.obj_get({'addr': 'aiwb://peer@OTHER.example/co/chat/X'})
        self.assertEqual(remote['status'], 'remote')
        self.assertEqual(remote['install'], 'other.example')
        self.assertEqual(remote['fn'], '')

    def test_exact_versions_current_and_hash_promotion(self):
        a = self.one(ev(101, 'read', drive_obj(), {'size': 7, 'mtime_ns': self.NS}))
        b = self.one(ev(102, 'read', drive_obj(), {'size': 7, 'mtime_ns': self.NS + 1}))
        self.assertNotEqual(a['version_key'], b['version_key'])
        self.assertEqual([v['key'] for v in self.card(b)['versions'] if v['current']], [b['version_key']])
        # A hash for the first nanosecond must not consume the neighbouring version.
        c = self.one(ev(103, 'read', drive_obj(), {'size': 7, 'mtime_ns': self.NS, 'sha256': H1}))
        self.assertEqual(c['version_key'], 'sha256:' + H1)
        self.assertEqual(self.count('versions'), 2)
        self.assertEqual(self.one(ev(104, 'read', drive_obj(), {'size': 7, 'mtime_ns': self.NS}))['version_key'], c['version_key'])
        self.assertEqual(self.one(ev(105, 'read', drive_obj(), {'size': 7, 'mtime_ns': self.NS + 1}))['version_key'], b['version_key'])
        rows = self.k.store.db.execute('SELECT mtime_ns, typeof(mtime_ns) FROM versions ORDER BY mtime_ns').fetchall()
        self.assertEqual([tuple(r) for r in rows], [(self.NS, 'integer'), (self.NS + 1, 'integer')])

    def test_legacy_birth_enrichment_no_downgrade_and_reuse(self):
        stamp = keeper.exact_time(self.NS, None, 'bad_locator')[1]
        a = self.one(ev(1, obj=self.obj(utc=stamp)))
        b = self.one(ev(2, obj=self.obj(self.NS, stamp)))
        self.assertEqual(a['addr'], b['addr'])
        self.one(ev(3, obj=self.obj(utc=stamp)))
        self.assertEqual(self.k.store.db.execute("SELECT created_ns FROM file_locators WHERE active=1").fetchone()[0], self.NS)
        c = self.one(ev(4, obj=self.obj(self.NS + 1, stamp)))
        self.assertNotEqual(b['addr'], c['addr'])
        self.assertEqual(self.card(c)['identity'], 'stable')
        self.assertIsNone(self.k.resolve({'device': 'pc-1', 'volume': 'V1', 'file_id': '100', 'created_ns': self.NS})['addr'])
        self.assertEqual(self.k.resolve({'device': 'pc-1', 'volume': 'V1', 'file_id': '100', 'created_ns': self.NS + 1})['addr'], c['addr'])

    def test_invalid_exact_fields_never_write_and_legacy_still_works(self):
        for i, bad in enumerate([True, 1.5, str(self.NS), 2**63, -(2**63)-1]):
            self.assertEqual(self.one(ev(100+i, obj=drive_obj(), version={'size': 1, 'mtime_ns': bad}))['code'], 'bad_event')
            self.assertEqual(self.one(ev(200+i, obj=self.obj(bad)))['code'], 'bad_locator')
        self.assertEqual(self.one(ev(301, obj=self.obj(self.NS, T0)))['code'], 'bad_locator')
        self.assertEqual(self.one(ev(302, obj=drive_obj(), version={'size': 1, 'mtime_ns': self.NS, 'mtime_utc': T0}))['code'], 'bad_event')
        self.assertEqual(self.count('objects'), 0)
        self.assertEqual(self.count('events'), 0)
        self.assertEqual(self.one(ev(303, obj=drive_obj(), version={'size': 1, 'mtime_utc': T0}))['version_key'], 'meta:1:2026-12-01T10:00:00.000000Z')
        self.assertEqual(keeper.exact_time(-1, None, 'bad_event'), (-1, '1969-12-31T23:59:59.999999Z'))

    def test_old_database_migration_and_reopen(self):
        a = self.one(ev(1, obj=self.obj(utc=T0), version={'size': 1, 'mtime_utc': T0}))
        # Reconstruct a pre-upgrade schema with real persisted old rows.
        self.k.store.db.execute('ALTER TABLE versions DROP COLUMN mtime_ns')
        self.k.store.db.execute('ALTER TABLE file_locators DROP COLUMN created_ns')
        self.k.close()
        self.k = keeper.Keeper(self.root, ENV)
        self.assertEqual(self.card(a)['addr'], a['addr'])
        exact = keeper.exact_time(self.NS, None, 'bad_event')[1]
        b = self.one(ev(2, obj=self.obj(self.NS, exact), version={'size': 2, 'mtime_ns': self.NS}))
        self.assertTrue(b['ok'])
        self.k.close()
        self.k = keeper.Keeper(self.root, ENV)
        self.assertEqual(self.k.store.db.execute('SELECT mtime_ns FROM versions WHERE version_key=?', (b['version_key'],)).fetchone()[0], self.NS)


class Identity(Base):
    def test_repeat_and_idempotency(self):  # 8.1
        e = ev(1, 'read', drive_obj(), version={'revision': 'r1', 'modified_utc': T0})
        a, b = self.one(e), self.one(e)
        self.assertTrue(a['ok'] and not a['dup'])
        self.assertTrue(b['dup'])
        self.assertEqual({k: v for k, v in a.items() if k != 'dup'}, {k: v for k, v in b.items() if k != 'dup'})
        self.assertEqual((self.count('objects'), self.count('events')), (1, 1))
        self.assertEqual(self.card(a)['history']['read'], 1)

    def test_same_event_id_other_content_is_a_conflict(self):  # 8.1
        self.one(ev(1, 'read', drive_obj()))
        res = self.one(ev(1, 'read', drive_obj('OTHER')))
        self.assertEqual((res['ok'], res['code']), (False, 'event_conflict'))
        self.assertEqual((self.count('objects'), self.count('events')), (1, 1))

    def test_parallel_threads(self):
        out, errs = [], []

        def run(n):
            try:
                k = keeper.Keeper(self.root, ENV)
                out.append(k.store.observe([ev(10 + n, 'read', drive_obj('PAR'), version={'revision': 'r1', 'modified_utc': T0})], k.files.process, 'agent')['results'][0])
                k.close()
            except Exception as exc:   # pragma: no cover
                errs.append(exc)
        ts = [threading.Thread(target=run, args=(n,)) for n in range(6)]
        [t.start() for t in ts]
        [t.join() for t in ts]
        self.assertEqual(errs, [])
        self.assertTrue(all(r['ok'] for r in out), out)
        self.assertEqual(len({r['addr'] for r in out}), 1)
        self.assertEqual((self.count('objects'), self.count('events')), (1, 6))

    def test_parallel_processes_one_event_two_processes(self):  # 8.1: two processes
        with multiprocessing.get_context('spawn').Pool(2) as pool:
            res = pool.map(_worker, [(str(self.root), n) for n in range(6)])
        self.assertTrue(all(r['ok'] for r in res), res)
        self.assertEqual(len({r['addr'] for r in res}), 1)
        self.assertEqual((self.count('objects'), self.count('events')), (1, 1))
        self.assertEqual(sum(1 for r in res if not r['dup']), 1)

    def test_id_is_issued_by_the_keeper_and_the_address_is_exact(self):
        res = self.one(ev(1, 'discover', drive_obj()))
        oid = res['addr'].rsplit('/', 1)[1]
        self.assertRegex(oid, r'^[0-9A-HJKMNP-TV-Z]{26}$')
        self.assertEqual(res['addr'], f'aiwb://alice/files/file/{oid}')
        self.assertEqual(self.one(ev(2, 'discover', {'addr': 'aiwb://alice/files/file/' + '0' * 26}))['code'], 'bad_event')
        self.assertEqual(self.count('objects'), 1)
        for bad in (res['addr'].lower(), res['addr'] + '@drive:r1', res['addr'] + '/', 'aiwb://bob/files/file/' + oid, res['addr'].replace('/files/', '/web/')):
            with self.assertRaises(cardstore.Refused) as c:
                self.k.obj_get({'addr': bad})
            self.assertEqual(c.exception.code, 'not_found', bad)

    def test_path_then_drive_with_the_same_size_and_hash_is_one_object(self):  # 8.2
        v = {'size': 10, 'sha256': H1, 'mtime_utc': T0}
        a = self.one(ev(1, 'read', path_obj(), version=v))
        self.assertEqual(self.card(a)['identity'], 'provisional')
        b = self.one(ev(2, 'read', {**path_obj(), **drive_obj()}, version={'revision': 'r1', 'size': 10, 'sha256': H1, 'modified_utc': T0}))
        self.assertEqual(a['addr'], b['addr'])
        self.assertEqual(self.card(b)['identity'], 'stable')
        self.assertEqual(self.count('objects'), 1)

    def test_path_then_drive_with_another_hash_or_no_proof_are_two_objects(self):  # 8.2
        a = self.one(ev(1, 'read', path_obj(), version={'size': 10, 'sha256': H1, 'mtime_utc': T0}))
        b = self.one(ev(2, 'read', {**path_obj(), **drive_obj()}, version={'revision': 'r2', 'size': 10, 'sha256': H2, 'modified_utc': T1}))
        self.assertNotEqual(a['addr'], b['addr'])
        link = self.links(b['addr'])[0]
        self.assertEqual((link['type'], link['state'], link['base'], link['by'], link['rule']),
                         ('files.possibly-same', 'proposed', 'related', 'module:files', 'files.identity.v1'))
        self.assertEqual(self.card(a)['identity'], 'provisional')
        act = self.k.store.db.execute("SELECT active FROM file_locators WHERE type='path' AND object_id=?", (a['addr'].rsplit('/', 1)[1],)).fetchone()[0]
        self.assertEqual(act, 0)                                  # the path locator of the old object is closed
        c = self.one(ev(3, 'read', {**path_obj('/other/x.txt'), **drive_obj('NO-PROOF')}))   # nothing to compare: not attached
        d = self.one(ev(4, 'read', {**path_obj('/other/x.txt'), **drive_obj('NO-PROOF-2')}))
        self.assertNotEqual(c['addr'], d['addr'])

    def test_drive_on_a_and_local_on_b_in_one_event_do_not_merge(self):  # 8.2
        a = self.one(ev(1, 'discover', drive_obj('D1')))
        b = self.one(ev(2, 'discover', local_obj('9', created=T0)))
        res = self.one(ev(3, 'read', {**drive_obj('D1'), **local_obj('9', created=T0)}))
        self.assertEqual(res['addr'], a['addr'])                  # the event is written on A (drive is stronger)
        self.assertEqual(self.count('objects'), 2)
        link = self.links(a['addr'])[0]
        self.assertEqual({link['from'], link['to']}, {a['addr'], b['addr']})
        self.assertEqual(link['type'], 'files.possibly-same')

    def test_local_without_created_is_provisional_with_created_is_stable(self):  # 8.2
        a = self.one(ev(1, 'discover', local_obj('1')))
        self.assertEqual(self.card(a)['identity'], 'provisional')
        b = self.one(ev(2, 'discover', local_obj('2', created=T0)))
        self.assertEqual(self.card(b)['identity'], 'stable')
        again = self.one(ev(3, 'discover', local_obj('1', created=T0)))   # a later event with created strengthens it
        self.assertEqual(again['addr'], a['addr'])
        self.assertEqual(self.card(a)['identity'], 'stable')

    def test_reused_file_id_with_another_created_is_a_new_object(self):  # п. 3.2
        a = self.one(ev(1, 'read', local_obj('55', created='2026-01-01T00:00:00Z'), version={'size': 100, 'mtime_utc': T0}))
        same = self.one(ev(2, 'read', local_obj('55', created='2026-01-01T00:00:00Z'), version={'size': 120, 'mtime_utc': T1}))
        self.assertEqual(a['addr'], same['addr'])
        b = self.one(ev(3, 'read', local_obj('55', created='2026-12-03T00:00:00Z'), version={'size': 7, 'mtime_utc': T1}))
        self.assertNotEqual(a['addr'], b['addr'])
        self.assertEqual([l['type'] for l in self.links(b['addr'])], ['files.possibly-same'])
        rows = self.k.store.db.execute("SELECT object_id, active FROM file_locators WHERE type='local' ORDER BY id").fetchall()
        self.assertEqual([r['active'] for r in rows], [0, 1])     # the old locator is closed

    def test_a_file_moves_to_another_path(self):
        a = self.one(ev(1, 'discover', {**local_obj('3', created=T0), **path_obj('/d/a.txt', 'pc-1')}))
        b = self.one(ev(2, 'discover', {**local_obj('3', created=T0), **path_obj('/d/b.txt', 'pc-1')}))
        self.assertEqual(a['addr'], b['addr'])
        self.assertEqual(self.count('file_locators', "WHERE type='path' AND active=1"), 1)
        self.assertIn('/d/b.txt', self.card(b)['place'])

    def test_path_case_insensitive_on_windows_only(self):
        a = self.one(ev(1, 'discover', path_obj('C:\\Docs\\A.txt')))
        b = self.one(ev(2, 'discover', path_obj('c:/docs/a.TXT')))
        self.assertEqual(a['addr'], b['addr'])
        c = self.one(ev(3, 'discover', path_obj('/home/x/A.txt', 'srv')))
        d = self.one(ev(4, 'discover', path_obj('/home/x/a.txt', 'srv')))
        self.assertNotEqual(c['addr'], d['addr'])
        row = self.k.store.db.execute("SELECT path_key, path_show FROM file_locators WHERE path_show LIKE 'C:%'").fetchone()
        self.assertEqual((row['path_key'], row['path_show']), ('c:/docs/a.txt', 'C:\\Docs\\A.txt'))   # path_show is as it came

    def test_no_auto_merge_by_name_or_hash(self):
        a = self.one(ev(1, 'discover', {**drive_obj('A1'), 'name': 'plan.pdf'}, version={'sha256': H1}))
        b = self.one(ev(2, 'discover', {**drive_obj('B1'), 'name': 'plan.pdf'}, version={'sha256': H1}))
        self.assertNotEqual(a['addr'], b['addr'])
        self.assertEqual(self.links(a['addr']), [])

    def test_gone_marks_missing_and_a_later_read_makes_live(self):
        a = self.one(ev(1, 'discover', {**local_obj('3', created=T0), **path_obj('/d/x.txt')}))
        self.one(ev(2, 'discover', local_obj('3', created=T0), gone=True))
        self.assertEqual(self.card(a)['state'], 'missing')
        self.one(ev(3, 'read', local_obj('3', created=T0)))
        self.assertEqual(self.card(a)['state'], 'live')
        self.assertEqual(self.one(ev(4, 'read', drive_obj(), gone=True))['code'], 'bad_event')


class Versions(Base):
    def test_late_old_version_does_not_roll_back_current(self):  # 8.3
        new = self.one(ev(1, 'read', drive_obj(), version={'revision': 'r2', 'modified_utc': T1}, observed_utc='2026-12-02T10:00:00Z'))
        self.one(ev(2, 'read', drive_obj(), version={'revision': 'r1', 'modified_utc': T0}, observed_utc='2026-12-01T10:00:00Z'))
        self.assertEqual({v['key']: v['current'] for v in self.card(new)['versions']}, {'drive:r2': True, 'drive:r1': False})

    def test_future_observed_utc_is_cut_to_the_receipt_time(self):  # 8.3
        a = self.one(ev(1, 'read', drive_obj(), version={'revision': 'r1', 'modified_utc': T0}, observed_utc='2999-01-01T00:00:00Z'))
        row = self.k.store.db.execute('SELECT observed_utc, received_utc FROM events').fetchone()
        self.assertLessEqual(row['observed_utc'], row['received_utc'])
        self.assertLess(self.card(a)['last_seen'], '2100')
        # a real later event now wins over the cut one
        b = self.one(ev(2, 'read', drive_obj(), version={'revision': 'r2', 'modified_utc': T1}, observed_utc=cardstore.now_utc()))
        self.assertEqual([v['key'] for v in self.card(b)['versions'] if v['current']], ['drive:r2'])

    def test_equal_observation_decided_by_modified_utc_then_both(self):
        a = self.one(ev(1, 'read', drive_obj(), version={'sha256': H1, 'size': 1, 'mtime_utc': T0}))
        self.one(ev(2, 'read', drive_obj(), version={'sha256': H2, 'size': 1, 'mtime_utc': T1}))
        self.assertEqual([v['key'][7:9] for v in self.card(a)['versions'] if v['current']], ['bb'])
        self.one(ev(3, 'read', drive_obj(), version={'revision': 'rz', 'modified_utc': T1}))
        self.assertEqual(sum(v['current'] for v in self.card(a)['versions']), 2)    # equal on both: both are current

    def test_weak_version_is_promoted_without_a_duplicate(self):  # 8.3
        a = self.one(ev(1, 'read', local_obj('7', created=T0), version={'size': 10, 'mtime_utc': T0}))
        self.assertEqual(a['version_key'], 'meta:10:2026-12-01T10:00:00.000000Z')
        self.one(ev(2, 'use', local_obj('7', created=T0), version={'size': 10, 'mtime_utc': T0}, message=MSG))
        b = self.one(ev(3, 'read', local_obj('7', created=T0), version={'size': 10, 'mtime_utc': T0, 'sha256': H1}))
        self.assertEqual(b['version_key'], 'sha256:' + H1)
        self.assertEqual([(v['key'], v['strength']) for v in self.card(b)['versions']], [('sha256:' + H1, 'strong')])
        keys = {r[0] for r in self.k.store.db.execute('SELECT version_key FROM events')}
        self.assertEqual(keys, {'sha256:' + H1})                  # the events moved to the new key
        self.assertEqual(self.links(a['addr'])[0]['version_key'], 'sha256:' + H1)
        # the sha256 version already exists: the events of the weak one move to it, the weak row goes
        self.one(ev(4, 'read', local_obj('8', created=T0), version={'size': 5, 'mtime_utc': T1}))
        c = self.one(ev(5, 'read', local_obj('8', created=T0), version={'size': 5, 'mtime_utc': T1, 'sha256': H2}))
        d = self.one(ev(6, 'read', local_obj('8', created=T0), version={'size': 5, 'mtime_utc': T1, 'sha256': H2}))
        self.assertEqual(len(self.card(d)['versions']), 1)
        self.assertEqual(c['addr'], d['addr'])

    def test_version_keys(self):
        a = self.one(ev(1, 'read', drive_obj(), version={'revision': 'rev9', 'md5': 'a' * 32, 'modified_utc': T0}))
        self.assertEqual(a['version_key'], 'drive:rev9')
        self.assertEqual(self.one(ev(2, 'read', local_obj('1', created=T0), version={'sha256': 'c' * 64}))['version_key'], 'sha256:' + 'c' * 64)
        c = self.one(ev(3, 'read', local_obj('2', created=T0), version={'size': 10, 'mtime_utc': T0}))
        self.assertEqual(self.card(c)['versions'][0]['strength'], 'weak')

    def test_read_without_version_is_allowed_and_not_current(self):
        card = self.card(self.one(ev(1, 'read', drive_obj())))
        self.assertFalse(card['version_known'])
        self.assertEqual(card['familiarity'], {'level': 'none', 'unversioned': 'read'})

    def test_familiarity_by_current_version(self):
        a = self.one(ev(1, 'read', drive_obj(), version={'revision': 'r1', 'modified_utc': T0}, fragment={'pages': [1, 3]}))
        self.assertEqual(self.card(a)['familiarity']['level'], 'read-fragment')
        self.one(ev(2, 'read', drive_obj(), version={'revision': 'r1', 'modified_utc': T0}))
        self.assertEqual(self.card(a)['familiarity']['level'], 'read')
        self.one(ev(3, 'use', drive_obj(), version={'revision': 'r1', 'modified_utc': T0}, chat=CHAT))
        self.assertEqual(self.card(a)['familiarity']['level'], 'use')
        self.one(ev(4, 'discover', drive_obj(), version={'revision': 'r2', 'modified_utc': T1}, observed_utc='2026-12-05T00:00:00Z'))
        self.assertEqual(self.card(a)['familiarity']['level'], 'discover')

    def test_card_fields(self):  # п. 5.1
        a = self.one(ev(1, 'write', {**drive_obj(), 'name': 'Plan.pdf'}, version={'revision': 'r1', 'modified_utc': T0}))
        c = self.card(a)
        for k in ('addr', 'level', 'kind', 'fn', 'rev', 'place', 'identity', 'state', 'versions', 'familiarity', 'history', 'first_seen', 'last_seen', 'tainted'):
            self.assertIn(k, c)
        self.assertEqual((c['addr'], c['level'], c['kind'], c['fn'], c['tainted']), (a['addr'], 4, 'files.file', 'Plan.pdf', False))
        self.assertEqual(c['history'], {'discover': 0, 'read': 0, 'use': 0, 'write': 1})
        self.assertEqual(c['place'], 'drive:' + ACC)
        rev = c['rev']
        self.one(ev(2, 'read', drive_obj()))
        self.assertGreater(self.card(a)['rev'], rev)

    def test_only_ten_versions_in_card(self):
        a = None
        for i in range(12):
            a = self.one(ev(i + 1, 'read', drive_obj(), version={'revision': 'r%d' % i, 'modified_utc': '2026-12-01T10:%02d:00Z' % i}))
        self.assertEqual(len(self.card(a)['versions']), 10)


class Events(Base):
    def test_use_needs_chat_or_message_and_the_origin_is_the_path(self):  # 8.6
        self.assertEqual(self.one(ev(1, 'use', drive_obj()))['code'], 'bad_event')
        a = self.one(ev(2, 'use', drive_obj(), version={'revision': 'r1', 'modified_utc': T0}, message=MSG, actor='person', via='catalog', job_id='J1', purpose='summarize'))
        self.assertEqual(a['flags'], ['unverified_version'])
        link = self.links(a['addr'])[0]
        # actor / via from the event are claims; the agent path gives by module:files and a rule with .agent
        self.assertEqual((link['type'], link['base'], link['by'], link['state'], link['w'], link['rule'], link['to'], link['from'], link['version_key']),
                         ('files.used-in', 'related', 'module:files', 'proposed', 0.55, 'files.use.agent.v1', MSG, a['addr'], 'drive:r1'))
        row = self.k.store.db.execute('SELECT path, claimed_actor, claimed_via, claimed_job FROM events').fetchone()
        self.assertEqual(tuple(row), ('agent', 'person', 'catalog', 'J1'))
        # the CLI path: by module:files, rule without .agent
        b = self.one(ev(3, 'use', drive_obj('B'), chat=CHAT), path='cli')
        link = self.links(b['addr'])[0]
        self.assertEqual((link['by'], link['rule']), ('module:files', 'files.use.v1'))

    def test_observe_is_not_a_page_action_and_not_reachable_through_the_relay(self):  # 8.6
        self.assertNotIn('observe', keeper.PAGE_ACTIONS)
        self.assertNotIn('observe_agent', keeper.PAGE_ACTIONS)
        self.assertNotIn('catalog_bind', keeper.PAGE_ACTIONS)
        self.assertIn('link_decide', keeper.PAGE_ACTIONS)
        self.assertNotIn('link_decide', keeper.AGENT_ACTIONS)
        self.assertEqual(keeper.AGENT_HANDLERS, {'observe': 'observe_agent', 'catalog_bind': 'catalog_bind_agent'})
        r = keeper.handle_line(self.k, True, json.dumps({'op': 'call', 'action': 'observe', 'args': {'events': json.dumps([ev(1, 'discover', drive_obj())])}}).encode())
        self.assertEqual(r, {'ok': False, 'error': 'bad_request'})
        self.assertEqual(self.count('objects'), 0)

    def test_link_pair_rule_and_updates(self):  # 8.9
        a = self.one(ev(1, 'use', drive_obj(), version={'revision': 'r1', 'modified_utc': T0}, message=MSG))
        lid = a['link']
        b = self.one(ev(2, 'use', drive_obj(), version={'revision': 'r2', 'modified_utc': T1}, message=MSG))
        self.assertEqual(b['link'], lid)                          # the second use updates, it does not make a second link
        link = self.links(a['addr'])[0]
        self.assertEqual((self.count('links'), link['version_key'], link['rev']), (1, 'drive:r2', 2))
        # mentions (message -> file) and used-in (file -> message) are different bases: they do not block each other
        m = self.k.files.catalog_bind([{'ev_id': 'E1', 'msg_addr': MSG, 'kind': 'file', 'name': 'x'}], 'agent')
        self.assertEqual(m['results'][0]['code'], 'skipped_unknown')
        self.one(ev(3, 'discover', {**drive_obj(), 'name': 'plan.pdf'}))
        m = self.k.files.catalog_bind([{'ev_id': 'E2', 'msg_addr': MSG, 'kind': 'file', 'name': 'plan.pdf'}], 'agent')
        self.assertTrue(m['results'][0]['ok'] and m['results'][0]['link'])
        self.assertEqual(self.count('links'), 2)
        # a person rejects used-in: it never comes back, a new use does not change it
        self.k.link_decide({'id': lid, 'state': 'rejected'})
        c = self.one(ev(4, 'use', drive_obj(), version={'revision': 'r3', 'modified_utc': T1}, message=MSG))
        self.assertNotIn('link', c)                               # blocked: the agent is not told that a link was put
        row = self.k.store.db.execute('SELECT state, version_key FROM links WHERE id=?', (lid,)).fetchone()
        self.assertEqual((row['state'], row['version_key']), ('rejected', 'drive:r2'))
        self.assertEqual(self.count('links'), 2)

    def test_link_decide_is_the_only_person_write(self):
        a = self.one(ev(1, 'use', drive_obj(), message=MSG))
        out = self.k.link_decide({'id': a['link'], 'state': 'confirmed'})
        self.assertEqual((out['state'], out['rev']), ('confirmed', 2))
        link = self.links(a['addr'])[0]
        self.assertEqual((link['by'], link['w'], link['state']), ('person:alice', 1.0, 'confirmed'))
        for bad in ({'id': 'lnk_X', 'state': 'confirmed'}, {'id': a['link'], 'state': 'proposed'}, {'id': 'lnk_' + '0' * 26, 'state': 'rejected'}):
            with self.assertRaises(cardstore.Refused):
                self.k.link_decide(bad)

    def test_links_by_chat_address_include_the_links_of_its_messages(self):  # 8.10
        a = self.one(ev(1, 'use', drive_obj(), message=MSG))
        b = self.one(ev(2, 'use', drive_obj('B'), chat=CHAT))
        self.assertEqual({l['from'] for l in self.links(CHAT)}, {a['addr'], b['addr']})
        self.assertEqual([l['to'] for l in self.links(MSG)], [MSG])
        self.assertEqual(len(self.links(a['addr'], dir='in')), 0)
        self.assertEqual(len(self.links(CHAT, state='confirmed')), 0)
        self.assertEqual(len(self.links(CHAT, state='proposed')), 2)
        with self.assertRaises(cardstore.Refused):
            self.k.obj_links({'addr': 'aiwb://bob/co/chat/CHAT-20261201000000-AB12'})
        with self.assertRaises(cardstore.Refused):
            self.k.obj_links({'addr': CHAT + '/msg/07'})            # not canonical

    def test_pagination_and_changes_feed(self):
        for i in range(5):
            self.one(ev(i + 1, 'use', drive_obj('P%d' % i), chat=CHAT))
        page = self.k.obj_links({'addr': CHAT, 'limit': 2})
        self.assertEqual((len(page['items']), page['more'], page['links'], ), (2, True, page['items']))
        nxt = self.k.obj_links({'addr': CHAT, 'limit': 10, 'before': page['cursor']})
        self.assertEqual((len(nxt['items']), nxt['more']), (3, False))
        feed = self.k.obj_changes({'after': 0, 'limit': 3})
        self.assertEqual(([l['seq'] for l in feed['items']], feed['next']), ([1, 2, 3], 3))
        self.assertEqual(self.k.obj_changes({'after': 5})['items'], [])

    def test_fragment_types(self):
        good = ({'pages': [1, 2]}, {'sheet': 'S1', 'range': 'A1:B2'}, {'lines': [1, 9]}, {'chars': [0, 100]}, {'selector': '#a'})
        for n, frag in enumerate(good):
            self.assertTrue(self.one(ev(100 + n, 'read', drive_obj(), fragment=frag))['ok'], frag)
        for n, frag in enumerate(({'pages': [3, 1]}, {'pages': 'x'}, {'range': 'A1'}, {'nonsense': 1}, {})):
            self.assertEqual(self.one(ev(900 + n, 'read', drive_obj(), fragment=frag))['code'], 'bad_event', frag)

    def test_envelope_validation_codes_are_from_the_closed_list(self):
        for patch in ({'contract': 2}, {'event_id': 'xyz'}, {'type': 'delete'}, {'observed_utc': 'yesterday'}, {'tool': 'a b'},
                      {'chat': 'aiwb://bob/co/chat/CHAT-20261201000000-AB12'}, {'message': 'https://example.org/x'}, {'purpose': 'x'}):
            e = ev(1, 'discover', drive_obj())
            e.update(patch)
            self.assertEqual(self.one(e)['code'], 'bad_event', patch)
        self.assertEqual(self.one(ev(2, 'discover', {'drive': 'oops'}))['code'], 'bad_locator')
        self.assertEqual(self.one(ev(3, 'discover', {}))['code'], 'bad_locator')
        self.assertEqual(self.one(ev(4, 'discover', {'drive': {'account': 5}}))['code'], 'bad_locator')
        self.assertEqual(self.count('objects'), 0)
        for code in self.k.store.status()['errors']:
            self.assertIn(code, cardstore.CODES)

    def test_a_result_never_repeats_the_path_or_the_name(self):  # п. 4.6
        res = self.obs(ev(1, 'discover', {**path_obj('C:\\Secret Folder\\plan.docx'), 'name': 'Private Name.docx'}), ev(2, 'bogus', path_obj('C:\\Secret Folder\\x')))
        text = json.dumps(res) + json.dumps(self.k.status())
        for w in ('Secret', 'Private', 'plan.docx'):
            self.assertNotIn(w, text)

    def test_purpose_goes_through_the_secret_filter(self):
        res = self.one(ev(1, 'use', drive_obj(), chat=CHAT, purpose='use key sk-abcdefghijkl1234'))
        self.assertEqual(res['code'], 'refused_secret')
        self.assertEqual((self.count('objects'), self.count('events')), (0, 0))

    def test_limits_and_the_flat_string_argument(self):  # 8.7
        st = self.k.store
        for bad, code in (([ev(1)], 'bad_batch'), (None, 'bad_batch'), ('not json', 'bad_batch'), ('{"a": 1}', 'bad_batch'), ('[]', 'bad_batch'),
                          (json.dumps([ev(i + 1) for i in range(101)]), 'batch_too_large'), ('[' + ' ' * 65_536 + ']', 'batch_too_large')):
            with self.assertRaises(cardstore.Refused) as c:
                st.parse_batch(bad, 'events')
            self.assertEqual(c.exception.code, code)
        r = keeper.handle_line(self.k, True, json.dumps({'op': 'call', 'action': 'observe_agent', 'args': {'events': [ev(1, 'discover', drive_obj())]}}).encode())
        self.assertEqual(r, {'ok': False, 'error': 'bad_batch'})   # an array in args is refused (and by the relay schema first)
        ok = keeper.handle_line(self.k, True, json.dumps({'op': 'call', 'action': 'observe_agent', 'args': {'events': json.dumps([ev(1, 'discover', drive_obj())])}}).encode())
        self.assertTrue(ok['ok'] and ok['result']['counts'] == {'ok': 1, 'dup': 0, 'failed': 0})

    def test_history_full_is_explicit(self):
        k = keeper.Keeper(Path(self.tmp.name) / 'small', ENV, limits={'events': 3, 'objects': 2})
        self.addCleanup(k.close)
        r = k.store.observe([ev(i + 1, 'discover', drive_obj('F%d' % i)) for i in range(4)], k.files.process, 'agent')['results']
        self.assertEqual([x['ok'] for x in r], [True, True, False, False])
        self.assertEqual(r[2]['code'], 'history_full')
        self.assertEqual(k.store.db.execute('SELECT COUNT(*) FROM objects').fetchone()[0], 2)

    def test_partial_failure_of_a_package_does_not_stop_the_rest(self):
        r = self.obs(ev(1, 'discover', drive_obj('A')), ev(2, 'bogus', drive_obj('B')), ev(3, 'discover', drive_obj('C')), 'string')
        self.assertEqual([x['ok'] for x in r], [True, False, True, False])
        self.assertEqual([x['i'] for x in r], [0, 1, 2, 3])


class Relay(Base):
    def line(self, action, args, bound=True):
        return keeper.handle_line(self.k, bound, json.dumps({'op': 'call', 'action': action, 'args': args}).encode())

    def test_foreign_relay_env_is_bad_binding(self):  # 8.6
        self.assertFalse(keeper.is_bound({'AIWB_ENV': 'alice', 'HOME_RELAY_ENV': 'bob'}))
        self.assertTrue(keeper.is_bound({'AIWB_ENV': 'alice', 'HOME_RELAY_ENV': 'alice'}))
        self.assertFalse(keeper.is_bound({'HOME_RELAY_ENV': 'alice'}))
        for action in keeper.RELAY_HANDLERS:
            self.assertEqual(self.line(action, {}, bound=False), {'ok': False, 'error': 'bad_binding'})
        self.assertEqual(keeper.handle_line(self.k, False, b'{"op":"status"}'), {'status': {'bound': False}})
        root = Path(self.tmp.name) / 'never'
        out, err = io.BytesIO(), io.StringIO()
        with contextlib.redirect_stderr(err):
            keeper.main(['--root', str(root), 'relay-handler'], environ={'AIWB_ENV': 'alice', 'HOME_RELAY_ENV': 'bob'},
                        stdin=io.BytesIO(b'{"op":"call","action":"status","args":{}}\n'), stdout=out)
        self.assertEqual(json.loads(out.getvalue()), {'ok': False, 'error': 'bad_binding'})
        self.assertFalse((root / 'cards.sqlite3').exists())

    def test_store_of_another_environment_is_refused(self):
        self.k.close()
        with self.assertRaises(cardstore.Refused) as c:
            keeper.Keeper(self.root, 'bob')
        self.assertEqual(c.exception.code, 'bad_binding')
        self.k = keeper.Keeper(self.root, ENV)

    def test_the_environment_is_never_an_argument(self):
        r = self.line('observe_agent', {'env': 'bob', 'events': json.dumps([ev(1, 'discover', drive_obj())])})
        self.assertTrue(r['ok'])
        self.assertEqual(self.k.store.env, 'alice')

    def test_the_actions_over_the_relay(self):
        r = self.line('observe_agent', {'events': json.dumps([ev(1, 'use', drive_obj('RX'), version={'revision': 'r1', 'modified_utc': T0}, message=MSG)])})
        addr = r['result']['results'][0]['addr']
        self.assertEqual(self.line('resolve', {'account': ACC, 'provider_id': 'RX'})['result'], {'addr': addr, 'identity': 'stable', 'state': 'live'})
        self.assertEqual(self.line('resolve', {'account': ACC, 'provider_id': 'NONE'})['result'], {'addr': None, 'identity': None, 'state': None})
        self.assertEqual(self.line('resolve', {'device': 'pc-1', 'path': '/none'})['result']['addr'], None)
        self.assertEqual(self.line('obj_get', {'addr': addr})['result']['level'], 4)
        self.assertEqual(self.line('obj_get', {'addr': addr.lower()}), {'ok': False, 'error': 'not_found'})
        self.assertEqual(len(self.line('obj_links', {'addr': MSG})['result']['items']), 1)
        ch = self.line('obj_changes', {})['result']
        self.assertEqual((len(ch['items']), ch['next']), (1, 1))
        st = self.line('status', {})['result']
        self.assertEqual((st['objects'], st['events'], st['links']), (1, 1, 1))
        self.assertEqual(keeper.handle_line(self.k, True, b'{"op":"status"}'), {'status': {'bound': True, 'objects': 1, 'events': 1, 'links': 1}})
        d = self.line('link_decide', {'id': r['result']['results'][0]['link'], 'state': 'confirmed'})['result']
        self.assertEqual(d['state'], 'confirmed')

    def test_internal_actions_are_refused(self):
        for action in ('forget', 'close', 'store', 'observe', 'catalog_bind', '__init__'):
            self.assertFalse(self.line(action, {})['ok'], action)

    def test_manifest_and_policy_agree_and_the_relay_schema_takes_a_string_not_an_array(self):  # 8.7
        manifest = json.loads((HERE.parent / 'module.json').read_text(encoding='utf-8'))
        declared = {a['op']: a for a in manifest['provides']['actions']}
        self.assertEqual(set(declared), set(keeper.AGENT_ACTIONS))
        self.assertTrue(all(a['via'] == 'home-relay' and a['outward'] is False for a in declared.values()))
        self.assertNotIn('link_decide', declared)
        self.assertEqual([a['op'] for a in manifest['pageActions']], ['status', 'recent', 'proposed', 'link_follow', 'link_decide', 'exclusion_list', 'exclusion_set', 'exclusion_remove', 'annotate', 'description_history', 'enrichment_status', 'enrichment_pause', 'enrichment_retry'])
        rules = relayctl.agent_rules(HERE.parent / 'module.json', keeper.AGENT_ACTIONS, keeper.AGENT_HANDLERS)
        self.assertEqual(rules['observe']['action'], 'observe_agent')
        self.assertEqual(rules['catalog_bind']['action'], 'catalog_bind_agent')
        schema = rules['observe']['args']
        text = json.dumps([ev(1, 'discover', drive_obj())])
        self.assertTrue(relayd.app_args_valid(schema, {'events': text}))
        self.assertTrue(relayd.app_args_valid(schema, {'events': 'x' * 65_536}))
        self.assertFalse(relayd.app_args_valid(schema, {'events': 'x' * 65_537}))
        self.assertFalse(relayd.app_args_valid(schema, {'events': [ev(1, 'discover', drive_obj())]}))   # an array is refused by the relay
        self.assertFalse(relayd.app_args_valid(schema, {}))
        self.assertTrue(relayd.app_args_valid(rules['catalog_bind']['args'], {'items': '[]'}))
        self.assertFalse(relayd.app_args_valid(rules['catalog_bind']['args'], {'items': []}))
        self.assertTrue(relayd.app_args_valid(rules['resolve']['args'], {'account': ACC, 'provider_id': 'X'}))
        self.assertFalse(relayd.app_args_valid(rules['resolve']['args'], {'account': ACC, 'unknown': 'X'}))


class PageKeeperPages(Base):
    """The module page (0.3.0): what it asks the keeper through the relay (status, recent, proposed, link_decide) and what an unknown address
    answers. The page and the agent reach the same handler; the allowlists of the relay decide who may call what."""

    def line(self, action, args):
        return keeper.handle_line(self.k, True, json.dumps({'op': 'call', 'action': action, 'args': args}).encode())

    def use(self, n, name, key=None):   # key: the object (default: one object per event number)
        r = self.line('observe_agent', {'events': json.dumps([ev(n, 'use', drive_obj('F%d' % (key or n), name=name), version={'revision': 'r1', 'modified_utc': T0}, message=MSG)])})
        return r['result']['results'][0]

    def test_unknown_forgotten_and_foreign_addresses_are_one_answer_not_found(self):   # bug keeper-not-found-as-relay-error
        a = self.use(1, 'Plan')
        gone = a['addr']
        self.assertTrue(self.line('obj_get', {'addr': gone})['ok'])
        self.k.store.forget(gone)
        want = {'ok': False, 'error': 'not_found'}
        for bad in (gone, 'aiwb://alice/files/file/' + '0' * 26, 'aiwb://bob/files/file/' + gone[-26:], gone.lower(), gone + ' ', 5, None, ''):
            self.assertEqual(self.line('obj_get', {'addr': bad}), want, bad)
        # a plain code of the relay and nothing else: it reaches the page, and (home-relay 0.2.7) the agent, as `not_found`
        self.assertEqual(set(self.line('obj_get', {'addr': gone})), {'ok', 'error'})

    def test_page_lists_proposed_links_and_the_person_decides(self):
        a = self.use(1, 'Plan')
        b = self.use(2, 'Other')
        page = self.line('proposed', {'limit': 10})['result']
        self.assertEqual((len(page['items']), page['more']), (2, False))
        first = page['items'][0]                                  # newest change first: the second object
        self.assertEqual((first['id'], first['object'], first['title'], first['state'], first['by'], first['w']),
                         (b['link'], b['addr'], 'Other', 'proposed', 'module:files', 0.55))
        self.assertIn(MSG, (first['from'], first['to']))
        self.assertEqual(self.line('proposed', {'limit': 1})['result']['more'], True)
        recent = {r['addr']: r for r in self.line('recent', {})['result']['items']}
        self.assertEqual((recent[a['addr']]['links'], recent[a['addr']]['proposed'], recent[a['addr']]['title'], recent[a['addr']]['kind']),
                         (1, 1, 'Plan', 'files.file'))
        self.assertTrue(recent[a['addr']]['last_event'].startswith('2026-12-01T10:00:00'))
        done = self.line('link_decide', {'id': a['link'], 'state': 'confirmed'})
        self.assertEqual((done['ok'], done['result']['state'], done['result']['rev']), (True, 'confirmed', 2))
        link = self.line('obj_links', {'addr': a['addr']})['result']['items'][0]
        self.assertEqual((link['state'], link['by'], link['w']), ('confirmed', 'person:alice', 1.0))
        self.assertEqual([i['id'] for i in self.line('proposed', {})['result']['items']], [b['link']])
        recent = {r['addr']: r for r in self.line('recent', {})['result']['items']}
        self.assertEqual((recent[a['addr']]['links'], recent[a['addr']]['proposed']), (1, 0))
        # a rejected link leaves the list and counts no more; the same sighting does not bring it back
        self.assertEqual(self.line('link_decide', {'id': b['link'], 'state': 'rejected'})['result']['state'], 'rejected')
        self.assertEqual(self.line('proposed', {})['result']['items'], [])
        self.use(3, 'Other', key=2)                               # the same file seen again
        self.assertEqual(self.line('proposed', {})['result']['items'], [])
        recent = {r['addr']: r for r in self.line('recent', {})['result']['items']}
        self.assertEqual((recent[b['addr']]['links'], recent[b['addr']]['proposed']), (0, 0))
        # a wrong id, a wrong state: codes only
        self.assertEqual(self.line('link_decide', {'id': 'lnk_' + 'A' * 26, 'state': 'confirmed'}), {'ok': False, 'error': 'not_found'})
        for bad in ({'id': a['link'], 'state': 'proposed'}, {'id': 5, 'state': 'confirmed'}, {'state': 'confirmed'}, {'id': 'x; DROP', 'state': 'rejected'}):
            self.assertEqual(self.line('link_decide', bad), {'ok': False, 'error': 'bad_request'}, bad)

    def test_status_for_the_page_has_states_and_times_and_no_names(self):
        st = self.line('status', {})['result']
        self.assertEqual((st['objects'], st['links_by_state'], st['last_event_utc'], st['last_received_utc']),
                         (0, {'proposed': 0, 'confirmed': 0, 'rejected': 0}, None, None))
        a = self.use(1, 'Secret Name')
        self.line('link_decide', {'id': a['link'], 'state': 'confirmed'})
        self.use(2, 'Other')
        st = self.line('status', {})['result']
        self.assertEqual((st['objects'], st['events'], st['links'], st['links_by_state']), (2, 2, 2, {'proposed': 1, 'confirmed': 1, 'rejected': 0}))
        self.assertTrue(st['last_event_utc'].startswith('2026-12-01T10:00:00'))
        self.assertRegex(st['last_received_utc'], r'^\d{4}-\d\d-\d\dT')
        self.assertNotIn('Secret', json.dumps(st))
        # the short status of the worker (what the site sees) stays counters only
        self.assertEqual(keeper.handle_line(self.k, True, b'{"op":"status"}'), {'status': {'bound': True, 'objects': 2, 'events': 2, 'links': 2}})

    def test_the_new_page_reads_are_not_agent_actions_and_are_declared(self):
        manifest = json.loads((HERE.parent / 'module.json').read_text(encoding='utf-8'))
        rules = relayctl.agent_rules(HERE.parent / 'module.json', keeper.AGENT_ACTIONS, keeper.AGENT_HANDLERS)
        for op in ('recent', 'proposed', 'link_decide'):
            self.assertIn(op, keeper.PAGE_ACTIONS)
            self.assertNotIn(op, keeper.AGENT_ACTIONS)
            self.assertNotIn(op, rules)
            self.assertNotIn(op, [a['op'] for a in manifest['provides']['actions']])
        self.assertEqual([a['op'] for a in manifest['pageActions']], ['status', 'recent', 'proposed', 'link_follow', 'link_decide', 'exclusion_list', 'exclusion_set', 'exclusion_remove', 'annotate', 'description_history', 'enrichment_status', 'enrichment_pause', 'enrichment_retry'])
        self.assertTrue({a['op'] for a in manifest['pageActions']} <= set(keeper.PAGE_ACTIONS))
        self.assertEqual(manifest['server']['ops']['user'], ['files_status', 'files_call'])


class CatalogBind(Base):
    def item(self, name, evid, addr=MSG, kind='file'):
        return {'ev_id': evid, 'msg_addr': addr, 'kind': kind, 'name': name}

    def bind(self, *items, path='agent'):
        return self.k.files.catalog_bind(list(items), path)

    def test_one_name_links_two_same_names_or_a_common_name_do_not(self):  # 8.8
        a = self.one(ev(1, 'discover', {**drive_obj('K1'), 'name': 'Budget 2026.xlsx'}))
        self.one(ev(2, 'discover', {**drive_obj('K2'), 'name': 'Plan.docx'}))
        self.one(ev(3, 'discover', {**drive_obj('K3'), 'name': 'plan.DOCX'}))
        self.one(ev(4, 'discover', {**drive_obj('K4'), 'name': 'readme.md'}))
        r = self.bind(self.item('budget  2026.XLSX', 'e1'), self.item('Plan.docx', 'e2'), self.item('missing.pdf', 'e3'), self.item('README.md', 'e4'),
                      self.item('https://x.org/a', 'e5', kind='web'), self.item('x', 'e6', addr='https://example.org'))
        self.assertEqual([x.get('code') for x in r['results']],
                         [None, 'skipped_ambiguous', 'skipped_unknown', 'skipped_generic', 'bad_event', 'bad_event'])
        self.assertEqual(r['counts']['ok'], 1)
        link = self.links(a['addr'])[0]
        # message -> file, base mentions, written by the keeper through the agent path
        self.assertEqual((link['type'], link['base'], link['by'], link['state'], link['w'], link['rule'], link['from'], link['to']),
                         ('files.mentions', 'mentions', 'module:files', 'proposed', 0.55, 'files.catalog-bind.agent.v1', MSG, a['addr']))
        before = (self.count('events'), self.count('links'), self.count('objects'))
        again = self.bind(self.item('budget  2026.XLSX', 'e1'))
        self.assertTrue(again['results'][0]['dup'])
        self.assertEqual((self.count('events'), self.count('links'), self.count('objects')), before)   # no duplicates
        self.assertEqual(self.count('objects'), 4)                    # a name never creates an object

    def test_the_event_id_is_deterministic(self):
        self.one(ev(1, 'discover', {**drive_obj('K1'), 'name': 'a.txt'}))
        self.bind(self.item('a.txt', 'EVID'))
        want = hashlib.sha256('catalog-bind\nEVID\nfiles'.encode()).hexdigest()[:32]
        row = self.k.store.db.execute('SELECT type, path FROM events WHERE event_id=?', (want,)).fetchone()
        self.assertEqual(tuple(row), ('bind', 'agent'))

    def test_missing_object_is_not_a_match_and_there_is_no_first_seen_rule(self):
        self.one(ev(1, 'discover', {**local_obj('1', created=T0), 'name': 'gone.txt'}))
        self.one(ev(2, 'discover', local_obj('1', created=T0), gone=True))
        self.assertEqual(self.bind(self.item('gone.txt', 'e1'))['results'][0]['code'], 'skipped_unknown')
        self.one(ev(3, 'read', local_obj('1', created=T0)))
        self.assertTrue(self.bind(self.item('gone.txt', 'e1'))['results'][0]['ok'])

    def test_a_rejected_pair_is_not_revived(self):
        a = self.one(ev(1, 'discover', {**drive_obj('K1'), 'name': 'a.txt'}))
        lid = self.bind(self.item('a.txt', 'E1'))['results'][0]['link']
        self.k.link_decide({'id': lid, 'state': 'rejected'})
        r = self.bind(self.item('a.txt', 'E2'))['results'][0]
        self.assertNotIn('link', r)
        self.assertEqual(self.links(a['addr'], live=True), [])

    def test_through_the_relay_handler_and_the_cli_path(self):
        self.one(ev(1, 'discover', {**drive_obj('K1'), 'name': 'a.txt'}))
        r = keeper.handle_line(self.k, True, json.dumps({'op': 'call', 'action': 'catalog_bind_agent', 'args': {'items': json.dumps([self.item('a.txt', 'E1')])}}).encode())
        self.assertEqual(r['result']['counts']['ok'], 1)
        c = self.k.files.catalog_bind([self.item('a.txt', 'E9', addr=CHAT + '/msg/8')], 'cli')
        rules = {l['rule'] for l in self.links(c['results'][0]['addr'])}
        self.assertEqual(rules, {'files.catalog-bind.agent.v1', 'files.catalog-bind.v1'})


class Cli(Base):
    def run_cli(self, argv, stdin=b'', env=None):
        out = io.BytesIO()
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = keeper.main(['--root', str(self.root)] + argv, environ={'AIWB_ENV': ENV} if env is None else env, stdin=io.BytesIO(stdin), stdout=out)
        return rc, buf.getvalue()

    def test_cli_needs_env(self):
        self.assertEqual(self.run_cli(['status'], env={'OTHER': '1'})[0], 1)

    def test_cli_observe_resolve_get_links_forget(self):
        rc, out = self.run_cli(['observe', '-'], json.dumps([ev(1, 'use', drive_obj('CL'), message=MSG)]).encode())
        res = json.loads(out)['results'][0]
        self.assertEqual(rc, 0)
        self.assertEqual(self.k.store.db.execute('SELECT path FROM events').fetchone()[0], 'cli')
        self.assertEqual(json.loads(self.run_cli(['resolve', json.dumps({'account': ACC, 'provider_id': 'CL'})])[1])['addr'], res['addr'])
        for cmd in (['get', res['addr']], ['links', res['addr']], ['changes'], ['status']):
            self.assertEqual(self.run_cli(cmd)[0], 0, cmd)
        self.assertEqual(self.run_cli(['forget', res['addr']])[0], 0)
        self.assertEqual(self.run_cli(['get', res['addr']])[0], 1)
        self.assertEqual(self.count('objects'), 0)
        self.assertEqual(self.count('links', 'WHERE deleted=0'), 0)
        self.assertEqual(self.k.obj_changes({})['items'][-1].keys(), {'id': 1, 'deleted': 1, 'seq': 1}.keys())

    def test_cli_bad_json_prints_no_input(self):
        rc, out = self.run_cli(['observe', '-'], b'[{"secret-ish": ')
        self.assertEqual((rc, json.loads(out)), (1, {'ok': False, 'error': 'bad_batch'}))

    def test_forget_erases_the_text_from_the_file(self):
        a = self.one(ev(1, 'discover', {**path_obj('C:\\Unique Folder Name\\plan.docx'), 'name': 'UniqueNameXYZ.docx'}))
        self.k.store.forget(a['addr'])
        self.k.close()
        blob = b''.join(p.read_bytes() for p in self.root.rglob('*') if p.is_file())
        self.assertNotIn(b'UniqueNameXYZ', blob)
        self.assertNotIn(b'unique folder name', blob)
        self.k = keeper.Keeper(self.root, ENV)


class ReviewFixes(Base):
    """Review 1 of the code (P2-3, P3 4-12)."""

    def item(self, name, evid, addr=MSG):
        return {'ev_id': evid, 'msg_addr': addr, 'kind': 'file', 'name': name}

    def test_a_bind_does_not_move_the_object_and_missing_stays_missing(self):   # P2-3
        a = self.one(ev(1, 'discover', {**local_obj('1', created=T0), 'name': 'gone.txt'}, version={'size': 3, 'mtime_utc': T0}))
        self.one(ev(2, 'discover', local_obj('1', created=T0), gone=True))
        before = self.card(a)
        # a live twin with the same name makes the name ambiguous, so use another way: bring the file back, bind, then lose it again
        self.one(ev(3, 'read', local_obj('1', created=T0), version={'size': 3, 'mtime_utc': T0}))
        self.one(ev(4, 'discover', local_obj('1', created=T0), gone=True))
        self.assertEqual(self.card(a)['state'], 'missing')
        self.assertEqual(self.k.files.catalog_bind([self.item('gone.txt', 'E1')], 'agent')['results'][0]['code'], 'skipped_unknown')
        # now a live file: a bind changes neither its history, nor familiarity, nor last_seen, nor rev, nor state
        b = self.one(ev(5, 'read', {**drive_obj('B1'), 'name': 'b.txt'}, version={'revision': 'r1', 'modified_utc': T0}, observed_utc=T0))
        c0 = self.card(b)
        r = self.k.files.catalog_bind([self.item('b.txt', 'E2')], 'agent')['results'][0]
        self.assertTrue(r['ok'] and r['link'])
        c1 = self.card(b)
        for k in ('history', 'familiarity', 'last_seen', 'first_seen', 'rev', 'state', 'versions'):
            self.assertEqual(c0[k], c1[k], k)
        self.assertEqual(self.k.store.db.execute('SELECT type FROM events WHERE event_id=?', (hashlib.sha256('catalog-bind\nE2\nfiles'.encode()).hexdigest()[:32],)).fetchone()[0], 'bind')
        self.assertEqual(before['state'], 'missing')

    def test_bind_is_not_an_external_event_type(self):
        self.assertEqual(self.one(ev(1, 'bind', drive_obj()))['code'], 'bad_event')
        self.assertEqual(self.count('events'), 0)

    def test_a_chat_address_is_not_a_message_for_a_mention(self):   # P3-5
        self.one(ev(1, 'discover', {**drive_obj('K1'), 'name': 'a.txt'}))
        r = self.k.files.catalog_bind([self.item('a.txt', 'E1', addr=CHAT)], 'agent')['results'][0]
        self.assertEqual(r['code'], 'bad_event')
        self.assertEqual(self.count('links'), 0)

    def test_parallel_binds_of_one_evidence_are_a_repeat_not_a_conflict(self):   # P3-4
        self.one(ev(1, 'discover', {**drive_obj('K1'), 'name': 'a.txt'}))
        eid = hashlib.sha256('catalog-bind\nEV\nfiles'.encode()).hexdigest()[:32]

        def evt(now):
            return {'contract': 1, 'event_id': eid, 'type': 'bind', 'observed_utc': now, 'tool': 'catalog-bind', 'tool_version': '1', 'message': MSG,
                    'object': {'addr': self.one(ev(9, 'discover', drive_obj('K1')))['addr']}}
        a = self.k.store.observe([evt('2026-12-02T10:00:00Z')], self.k.files.process_bind, 'agent', internal=True)['results'][0]
        b = self.k.store.observe([evt('2026-12-02T10:00:05Z')], self.k.files.process_bind, 'agent', internal=True)['results'][0]
        self.assertEqual((a['ok'], a['dup'], b['ok'], b['dup']), (True, False, True, True))
        # an outside event with a reused id still conflicts
        self.assertEqual(self.one(ev(77, 'read', drive_obj('X')))['ok'], True)
        self.assertEqual(self.one(ev(77, 'read', drive_obj('Y')))['code'], 'event_conflict')

    def test_the_error_log_is_capped(self):   # P3-6
        for i in range(cardstore.ERRORS_KEPT + 300):
            self.k.store.count_error('bad_event')
        self.assertLessEqual(self.count('errors'), cardstore.ERRORS_KEPT)

    def test_a_busy_store_is_a_call_error_not_a_bad_event(self):   # P3-8
        import sqlite3
        self.k.store.db.execute('PRAGMA busy_timeout=50')
        other = sqlite3.connect(str(self.root / 'cards.sqlite3'), isolation_level=None)
        other.execute('BEGIN IMMEDIATE')
        try:
            with self.assertRaises(cardstore.Refused) as c:
                self.obs(ev(1, 'discover', drive_obj()))
            self.assertEqual(c.exception.code, 'worker_busy')
            r = keeper.handle_line(self.k, True, json.dumps({'op': 'call', 'action': 'observe_agent', 'args': {'events': json.dumps([ev(1, 'discover', drive_obj())])}}).encode())
            self.assertEqual(r, {'ok': False, 'error': 'worker_busy'})
        finally:
            other.execute('ROLLBACK')
            other.close()
        self.assertTrue(self.obs(ev(1, 'discover', drive_obj()))[0]['ok'])

    def test_a_weak_event_after_the_hash_version_is_that_version(self):   # P3-10
        a = self.one(ev(1, 'read', local_obj('7', created=T0), version={'size': 10, 'mtime_utc': T0, 'sha256': H1}))
        b = self.one(ev(2, 'read', local_obj('7', created=T0), version={'size': 10, 'mtime_utc': T0}))
        self.assertEqual((b['version_key'], len(self.card(a)['versions'])), ('sha256:' + H1, 1))

    def test_the_size_alone_does_not_make_an_object_stable(self):   # P3-11
        a = self.one(ev(1, 'read', path_obj(), version={'size': 10, 'mtime_utc': T0}))
        b = self.one(ev(2, 'read', {**path_obj(), **drive_obj()}, version={'revision': 'r1', 'size': 10, 'sha256': H1, 'modified_utc': T0}))
        self.assertNotEqual(a['addr'], b['addr'])                 # a hash on one side only: nothing to compare
        c = self.one(ev(3, 'read', path_obj('/x/y.txt'), version={'size': 5, 'mtime_utc': T0}))
        d = self.one(ev(4, 'read', {**path_obj('/x/y.txt'), **drive_obj('Z')}, version={'revision': 'r1', 'size': 5, 'modified_utc': T0}))
        self.assertEqual(c['addr'], d['addr'])                    # no hash anywhere: equal sizes are enough
        e = self.one(ev(5, 'read', path_obj('/x/w.txt'), version={'sha256': H1, 'size': 4}))
        f = self.one(ev(6, 'read', {**path_obj('/x/w.txt'), **drive_obj('W')}, version={'revision': 'r1', 'sha256': H2, 'size': 4, 'modified_utc': T0}))
        self.assertNotEqual(e['addr'], f['addr'])

    def test_a_blocked_use_gives_no_link(self):   # P3-12
        a = self.one(ev(1, 'use', drive_obj(), message=MSG))
        self.k.link_decide({'id': a['link'], 'state': 'rejected'})
        b = self.one(ev(2, 'use', drive_obj(), version={'revision': 'r2', 'modified_utc': T1}, message=MSG))
        self.assertTrue(b['ok'])
        self.assertNotIn('link', b)


class GateFixes(Base):
    """Codex gate 1 (P1 secrets in names, P2 link changes, P2 order of observations)."""
    TOKEN = 'sk-ABCDEFGH12345678'

    def everything_returned(self, addr):
        parts = [json.dumps(self.k.obj_get({'addr': addr})), json.dumps(self.k.obj_links({'addr': addr})), json.dumps(self.k.obj_changes({})),
                 json.dumps(self.k.store.recent()), json.dumps(self.k.store.status())]
        return ' '.join(parts)

    def test_a_secret_in_a_name_is_neither_stored_as_a_title_nor_returned(self):   # P1
        a = self.one(ev(1, 'use', {**drive_obj('S1'), 'name': self.TOKEN + '.PDF'}, message=MSG))
        c = self.card(a)
        self.assertEqual((c['title'], c['fn']), ('файл .pdf', 'файл .pdf'))
        self.assertNotIn(self.TOKEN, self.everything_returned(a['addr']))
        row = self.k.store.db.execute('SELECT title, norm_title FROM objects').fetchone()
        self.assertNotIn(self.TOKEN.lower(), (row['title'] + row['norm_title']).lower())
        # a name without an extension is neutral too; a normal name stays
        b = self.one(ev(2, 'discover', {**drive_obj('S2'), 'name': self.TOKEN}))
        self.assertEqual(self.card(b)['title'], 'файл')
        self.assertEqual(self.card(self.one(ev(3, 'discover', {**drive_obj('S3'), 'name': 'plan.pdf'})))['title'], 'plan.pdf')

    def test_secret_locators_are_rejected_before_writes_and_never_retained(self):
        token = 'ghp_Abcd1234Efgh5678'  # synthetic, never a credential
        objects = [path_obj('C:/synthetic/' + token + '/report.pdf'),
                   path_obj('C:/synthetic/' + token + '.pdf'),
                   path_obj('/synthetic/%67hp_Abcd1234Efgh5678/report.pdf'),
                   path_obj(device=token), drive_obj(token),
                   {'drive': {'account': token, 'provider_id': 'SAFE'}},
                   {'addr': token}]
        for field in ('device', 'volume', 'file_id', 'created_utc'):
            obj = local_obj()
            obj['local'][field] = token
            objects.append(obj)
        objects.append({**drive_obj('SAFE'), **path_obj('/synthetic/' + token + '/file.pdf')})
        sql, replies = [], []
        self.k.store.db.set_trace_callback(sql.append)
        stdout, stderr = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            for i, obj in enumerate(objects, 1):
                with self.subTest(obj=i):
                    request = {'op': 'call', 'action': 'observe_agent',
                               'args': {'events': json.dumps([ev(i, obj=obj)])}}
                    reply = keeper.handle_line(self.k, True, json.dumps(request))
                    replies.append(reply)
                    self.assertEqual(reply['result']['results'],
                                     [{'i': 0, 'ok': False, 'code': 'refused_secret'}])
                    # No object, identity, version, event or link was even transiently written.
                    writes = [q for q in sql if q.lstrip().upper().startswith(('INSERT', 'UPDATE', 'REPLACE', 'DELETE'))]
                    self.assertTrue(all('errors' in q for q in writes), writes)
            replies.append(keeper.handle_line(self.k, True, json.dumps(
                {'op': 'call', 'action': 'resolve', 'args': {'device': 'pc', 'path': '/synthetic/' + token}})))
            self.assertEqual(replies[-1], {'ok': False, 'error': 'refused_secret'})
        self.k.store.db.set_trace_callback(None)
        for table in ('objects', 'file_locators', 'events', 'versions', 'links'):
            self.assertEqual(self.count(table), 0)
        observed = json.dumps(replies) + stdout.getvalue() + stderr.getvalue() + '\n'.join(sql)
        observed += '\n'.join(self.k.store.db.iterdump())
        self.assertNotIn(token.lower(), observed.lower())
        for f in self.root.rglob('*'):
            if f.is_file():
                self.assertNotIn(token.lower().encode(), f.read_bytes().lower(), str(f))
        # A refusal does not consume event_id; a corrected envelope can be accepted.
        self.assertTrue(self.one(ev(1, obj=path_obj()))['ok'])

    def test_an_old_row_with_a_secret_title_is_cleaned_on_the_way_out(self):   # the card filters again before it returns
        a = self.one(ev(1, 'discover', {**drive_obj('S9'), 'name': 'plan.pdf'}))
        self.k.store.db.execute('UPDATE objects SET title=?', (self.TOKEN + '.pdf',))
        self.assertNotIn(self.TOKEN, self.everything_returned(a['addr']))

    def test_version_promotion_is_a_link_change_for_obj_changes(self):   # P2
        a = self.one(ev(1, 'use', local_obj('7', created=T0), version={'size': 10, 'mtime_utc': T0}, message=MSG))
        cursor = self.k.obj_changes({})['next']
        link = self.links(a['addr'])[0]
        self.assertEqual((link['version_key'][:5], link['rev']), ('meta:', 1))
        self.one(ev(2, 'read', local_obj('7', created=T0), version={'size': 10, 'mtime_utc': T0, 'sha256': H1}))
        feed = self.k.obj_changes({'after': cursor})
        self.assertEqual([(l['id'], l['version_key'], l['rev']) for l in feed['items']], [(link['id'], 'sha256:' + H1, 2)])
        self.assertGreater(feed['next'], cursor)

    def test_a_late_old_read_does_not_revive_a_missing_file_and_a_late_old_gone_does_not_hide_a_live_one(self):   # P2, both ways
        loc = local_obj('3', created=T0)
        a = self.one(ev(1, 'discover', loc, observed_utc='2026-12-01T10:00:00Z'))
        self.one(ev(2, 'discover', loc, gone=True, observed_utc='2026-12-01T12:00:00Z'))
        self.assertEqual(self.card(a)['state'], 'missing')
        self.one(ev(3, 'read', loc, observed_utc='2026-12-01T11:00:00Z'))        # delivered late, older than the gone
        self.assertEqual(self.card(a)['state'], 'missing')
        self.one(ev(4, 'read', loc, observed_utc='2026-12-01T13:00:00Z'))        # newer: the file is back
        self.assertEqual(self.card(a)['state'], 'live')
        self.one(ev(5, 'discover', loc, gone=True, observed_utc='2026-12-01T12:30:00Z'))   # an old gone arrives late
        self.assertEqual(self.card(a)['state'], 'live')
        self.one(ev(6, 'discover', loc, gone=True, observed_utc='2026-12-01T14:00:00Z'))
        self.assertEqual(self.card(a)['state'], 'missing')

    def test_a_new_object_has_the_time_of_its_first_observation(self):
        a = self.one(ev(1, 'discover', drive_obj('N1'), observed_utc='2026-12-01T12:00:00Z'))
        self.one(ev(2, 'discover', drive_obj('N1'), gone=True, observed_utc='2026-12-01T11:00:00Z'))   # older than the first sighting
        self.assertEqual(self.card(a)['state'], 'live')


class MoveOrder(Base):
    """Codex gate (V2e): a delayed observation of a file at its OLD path does not undo the move."""
    FILE = drive_obj('MV1')

    def resolve_path(self, p, device='pc-1'):
        return self.k.files.resolve({'device': device, 'path': p})['addr']

    def moved(self):
        a = self.one(ev(1, 'discover', {**self.FILE, **path_obj('/d/a.txt')}, observed_utc='2026-12-01T10:00:00Z'))
        b = self.one(ev(2, 'discover', {**self.FILE, **path_obj('/d/b.txt')}, observed_utc='2026-12-01T12:00:00Z'))
        self.assertEqual(a['addr'], b['addr'])
        return a['addr']

    def test_a_late_sighting_at_the_old_path_does_not_undo_the_move(self):
        addr = self.moved()
        self.assertEqual((self.resolve_path('/d/b.txt'), self.resolve_path('/d/a.txt')), (addr, None))
        late = self.one(ev(3, 'read', {**self.FILE, **path_obj('/d/a.txt')}, observed_utc='2026-12-01T11:00:00Z'))   # older than the move
        self.assertEqual(late['addr'], addr)
        self.assertEqual((self.resolve_path('/d/b.txt'), self.resolve_path('/d/a.txt')), (addr, None))     # B stays active, A stays closed
        self.assertIn('/d/b.txt', self.card(late)['place'])
        rows = self.k.store.db.execute("SELECT path_show, active FROM file_locators WHERE type='path' ORDER BY since").fetchall()
        self.assertEqual([(r['path_show'], r['active']) for r in rows], [('/d/a.txt', 0), ('/d/a.txt', 0), ('/d/b.txt', 1)])   # the late sighting is history
        self.assertEqual(self.card(late)['history']['read'], 1)                                      # and the event is still recorded
        again = self.one(ev(3, 'read', {**self.FILE, **path_obj('/d/a.txt')}, observed_utc='2026-12-01T11:00:00Z'))
        self.assertTrue(again['dup'])
        self.assertEqual(self.count('file_locators', "WHERE type='path'"), 3)

    def test_a_newer_sighting_at_the_old_path_is_a_real_move_back(self):
        addr = self.moved()
        self.one(ev(3, 'read', {**self.FILE, **path_obj('/d/a.txt')}, observed_utc='2026-12-01T13:00:00Z'))
        self.assertEqual((self.resolve_path('/d/a.txt'), self.resolve_path('/d/b.txt')), (addr, None))

    def test_a_late_sighting_does_not_take_the_path_from_the_object_that_holds_it(self):
        holder = self.one(ev(1, 'discover', path_obj('/d/p.txt'), observed_utc='2026-12-01T15:00:00Z'))
        other = self.one(ev(2, 'read', {**drive_obj('OLD1'), **path_obj('/d/p.txt')}, version={'revision': 'r1', 'modified_utc': T0}, observed_utc='2026-12-01T09:00:00Z'))
        self.assertNotEqual(holder['addr'], other['addr'])             # no proof it is the same file: a new object
        self.assertEqual(self.resolve_path('/d/p.txt'), holder['addr'])  # the holder keeps its path: the other sighting is older
        # an existing object seen with an older sighting at a path that another object holds since later
        x = self.one(ev(3, 'discover', {**drive_obj('X1'), **path_obj('/d/x.txt')}, observed_utc='2026-12-01T10:00:00Z'))
        y = self.one(ev(4, 'discover', path_obj('/d/y.txt'), observed_utc='2026-12-01T15:00:00Z'))
        self.one(ev(5, 'read', {**drive_obj('X1'), **path_obj('/d/y.txt')}, observed_utc='2026-12-01T12:00:00Z'))   # X seen at Y's path, but earlier than Y
        self.assertEqual((self.resolve_path('/d/y.txt'), self.resolve_path('/d/x.txt')), (y['addr'], x['addr']))

    def test_a_sighting_between_two_moves_is_history_the_latest_position_wins(self):
        addr = self.moved()
        self.one(ev(3, 'discover', {**self.FILE, **path_obj('/d/c.txt')}, observed_utc='2026-12-01T14:00:00Z'))
        self.one(ev(4, 'discover', {**self.FILE, **path_obj('/d/b.txt')}, observed_utc='2026-12-01T13:00:00Z'))   # late: older than the move to C
        self.assertEqual((self.resolve_path('/d/c.txt'), self.resolve_path('/d/b.txt')), (addr, None))


class SameCopy(unittest.TestCase):
    def test_cardstore_is_byte_identical_in_both_modules(self):  # 8.11
        self.assertEqual((HERE / 'cardstore.py').read_bytes(), (HERE.parent.parent / 'web' / 'home' / 'cardstore.py').read_bytes())



class ExclusionPolicy(Base):
    def test_object_forget_replay_and_explicit_restore(self):
        event = self.event(1)
        original = self.one(event)
        self.assertTrue(original['ok'])
        before = self.card(original)
        rule = self.k.exclusion_set({'kind':'object','addr':original['addr']})
        self.assertEqual(self.one(event)['code'], 'excluded')
        self.assertEqual(self.one(self.event(2))['code'], 'excluded')
        self.assertEqual(self.card(original), before)
        self.k.store.forget(original['addr'])
        self.assertEqual(self.count('objects'), 0)
        self.assertEqual(self.one(event)['code'], 'excluded')
        self.k.close(); self.k = keeper.Keeper(self.root, ENV)
        self.assertEqual(self.one(self.event(3))['code'], 'excluded')
        self.k.exclusion_remove({'id':rule['id']})
        new = self.one(self.event(4))
        self.assertTrue(new['ok']); self.assertNotEqual(new['addr'], original['addr'])

    def test_forget_alone_creates_no_reregister_tombstone(self):
        original = self.one(self.event(1))
        self.k.store.forget(original['addr'])
        self.assertEqual(self.one(self.event(2))['code'], 'excluded')
        self.assertEqual(self.k.status()['exclusions'], 1)
        rule = self.k.exclusion_list({})['items'][0]
        self.assertEqual(rule['kind'], 'object')
        self.assertNotIn('example.org', rule['selector'])
        self.assertNotIn('Report', rule['selector'])

    def test_foreign_policy_and_agent_actions_refused(self):
        r = self.one(self.event(1))
        for args in ({'kind':'object','addr':r['addr'].replace('/alice/', '/bob/')},
                     {'kind':'object','addr':r['addr'],'env':'bob'}):
            with self.assertRaises(cardstore.Refused): self.k.exclusion_set(args)
        self.assertEqual(self.k.exclusion_list({})['items'], [])
        for op in ('exclusion_list','exclusion_set','exclusion_remove'):
            self.assertIn(op, keeper.PAGE_ACTIONS)
            self.assertNotIn(op, keeper.AGENT_ACTIONS)
            self.assertNotIn(op, keeper.AGENT_HANDLERS.values())
            result = keeper.handle_line(self.k, False, json.dumps({'op':'call','action':op,'args':{}}))
            self.assertEqual(result['error'], 'bad_binding')



    def test_secret_rule_never_reaches_database_response_or_log(self):
        import io, contextlib
        token = 'ghp_Abcd1234Efgh5678'  # synthetic
        args = {'kind':'folder','device':'pc-1','value':'C:/private/'+token}
        sql, output = [], io.StringIO()
        self.k.store.db.set_trace_callback(sql.append)
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
            reply = keeper.handle_line(self.k, True, json.dumps({'op':'call','action':'exclusion_set','args':args}))
        self.k.store.db.set_trace_callback(None)
        self.assertEqual(reply, {'ok':False,'error':'refused_secret'})
        self.assertEqual(self.k.exclusion_list({})['items'], [])
        self.assertNotIn(token, json.dumps(reply) + output.getvalue() + '\n'.join(sql) + '\n'.join(self.k.store.db.iterdump()))
        for path in self.root.rglob('*'):
            if path.is_file(): self.assertNotIn(token.encode(), path.read_bytes())

    def test_policy_quota_never_evicts_or_implicitly_unblocks(self):
        original = self.one(self.event(1))
        rule = self.k.exclusion_set({'kind':'object','addr':original['addr']})
        with self.k.store.tx():
            self.k.store.db.executemany('INSERT INTO exclusions VALUES(?,?,?,?)',
                [(str(n),'site',json.dumps('synthetic%d.test'%n),T0) for n in range(999)])
        self.assertEqual(self.k.exclusion_set({'kind':'object','addr':original['addr']}), rule)
        with self.assertRaises(cardstore.Refused):
            self.k.exclusion_set({'kind':'folder','device':'pc-1','value':'C:/Other'})
        self.assertEqual(self.one(self.event(2))['code'], 'excluded')
        self.assertEqual(len(self.k.exclusion_list({})['items']),1000)


    def test_isolated_store_and_overlapping_rules(self):
        event = self.event(1)
        original = self.one(event)
        object_rule = self.k.exclusion_set({'kind':'object','addr':original['addr']})
        broad = self.k.exclusion_set({'kind':'folder','device':'pc-1','value':'C:/Docs'})
        self.k.exclusion_remove({'id':object_rule['id']})
        self.assertEqual(self.one(event)['code'], 'excluded')
        other = keeper.Keeper(self.root.parent / 'other-env', 'bob')
        try:
            self.assertEqual(other.exclusion_list({})['items'], [])
            other.exclusion_remove({'id':broad['id']})
            self.assertTrue(other.store.observe([event], other.files.process, 'agent')['results'][0]['ok'])
            self.assertEqual(self.one(event)['code'], 'excluded')
        finally:
            other.close()
        self.k.exclusion_remove({'id':broad['id']})
        self.assertTrue(self.one(event)['dup'])

    def test_agent_dispatch_never_exposes_exclusion_actions(self):
        import sys
        sys.path.insert(0, str(HERE.parent.parent / 'home-relay' / 'home'))
        import relayd, hashlib
        sys.path.insert(0, str(HERE.parent.parent / 'home-relay' / 'home' / 'hub'))
        import relayctl
        class Handler:
            agent_actions = relayctl.agent_rules(HERE.parent / 'module.json', keeper.AGENT_ACTIONS, keeper.AGENT_HANDLERS)
            outward_actions = []
            def call(self, *args):
                raise AssertionError('policy write reached handler')
        for action in ('exclusion_list','exclusion_set','exclusion_remove'):
            dispatch = {'kind':'app-action-v1','actor':'agent','outward':False,'env':ENV,
                'module':keeper.MODULE,'jobId':'SYNTHETIC','action':action,
                'envelopeHash':hashlib.sha256(b'\n\n\n').hexdigest()}
            with self.assertRaisesRegex(ValueError, 'app_action_not_enabled'):
                relayd.app_dispatch(Handler(), ENV, keeper.MODULE, {'dispatch':dispatch},
                    {'_app':{'version':'test'},'action':action,'args':{}})

    def test_catalog_bind_duplicate_and_new_event_are_denied(self):
        original = self.one(ev(1, obj={**path_obj('C:/Docs/Budget 2026.xlsx'), 'name':'Budget 2026.xlsx'}))
        name = 'Budget 2026.xlsx'
        target = self.k.files
        item = {'ev_id':'POLICY1','msg_addr':MSG,'kind':'file','name':name}
        bound = target.catalog_bind([item], 'agent')['results'][0]
        self.assertTrue(bound['ok'], bound)
        before = self.card(original)
        links = self.k.obj_links({'addr':original['addr']})
        self.k.exclusion_set({'kind':'object','addr':original['addr']})
        for raw in (item, {**item,'ev_id':'POLICY2'}):
            result = target.catalog_bind([raw], 'agent')['results'][0]
            self.assertEqual(result['code'], 'excluded')
        self.assertEqual(before, self.card(original))
        self.assertEqual(links, self.k.obj_links({'addr':original['addr']}))
        self.assertTrue(self.k.recent({})['items'][0]['excluded'])

    def event(self, n):
        return ev(n, 'read', path_obj(), {'size':7,'mtime_ns':1800000000123456001})

    def test_folder_boundaries_devices_dot_segments_and_secret(self):
        rule = self.k.exclusion_set({'kind':'folder','device':'pc-1','value':'C:/DOCS/'})
        for i,path in enumerate(['c:/docs/a.pdf','C:/Docs/sub/../a.pdf','C:/Docs']):
            self.assertEqual(self.one(ev(i+1, obj=path_obj(path)))['code'],'excluded')
        for i,path in enumerate(['C:/Docs2/a.pdf','C:/doc/a.pdf']):
            self.assertTrue(self.one(ev(i+10,obj=path_obj(path)))['ok'])
        self.assertTrue(self.one(ev(20,obj=path_obj('C:/Docs/a.pdf','other-pc')))['ok'])
        with self.assertRaises(cardstore.Refused):
            self.k.exclusion_set({'kind':'folder','device':'pc-1','value':'C:/synthetic/ghp_Abcd1234Efgh5678'})
        self.k.exclusion_remove({'id':rule['id']})
        self.assertTrue(self.one(ev(30,obj=path_obj('C:/Docs/a.pdf')))['ok'])


    def test_exclusion_preserves_exact_source_provenance(self):
        source = self.event(1)
        a = self.one(source)
        output = ev(2, 'write', path_obj('C:/Outputs/extract.txt'), {'size':3,'mtime_ns':1800000000123456002})
        b = self.one(output)
        result = ev(3, 'use', message=MSG, purpose='synthetic extraction')
        result.pop('object', None)
        result['result'] = {'source_event':source['event_id'],'output_event':output['event_id']}
        used = self.one(result)
        self.assertTrue(used['ok'], used)
        tables = ('objects','versions','events','links','file_provenance')
        snapshot = lambda: {t:[tuple(r) for r in self.k.store.db.execute('SELECT * FROM '+t)] for t in tables}
        before = snapshot()
        rule = self.k.exclusion_set({'kind':'object','addr':b['addr']})
        self.assertEqual(self.one(result)['code'], 'excluded')
        self.assertEqual(self.one({**result,'event_id':'%032x'%4})['code'], 'excluded')
        self.assertEqual(snapshot(), before)
        self.k.exclusion_remove({'id':rule['id']})
        self.assertTrue(self.one(result)['dup'])
        self.assertEqual(snapshot(), before)

    def test_known_identity_cannot_bypass_folder_with_addr_or_drive(self):
        obj = drive_obj('SYNTHETIC', **path_obj())
        a = self.one(ev(1,obj=obj))
        self.k.exclusion_set({'kind':'folder','device':'pc-1','value':'C:/Docs'})
        for e in [ev(2,obj={'addr':a['addr']}), ev(3,obj=drive_obj('SYNTHETIC'))]:
            self.assertEqual(self.one(e)['code'],'excluded')


if __name__ == '__main__':
    unittest.main()

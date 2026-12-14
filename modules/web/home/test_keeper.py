# SPDX-License-Identifier: AGPL-3.0-or-later
"""Tests of the keeper of web pages (SPEC §3.4c, acceptance п. 8) on synthetic data. Run: python -m unittest test_keeper (in this folder)."""
import contextlib
import hashlib
import io
import base64
import json
import multiprocessing
import random
import string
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
SHA = 'a' * 64


def ev(n, type_='discover', url='https://example.org/page', **kw):
    obj = kw.pop('obj', None)
    e = {'contract': 1, 'event_id': '%032x' % n, 'type': type_, 'observed_utc': T0, 'tool': 'test-adapter', 'tool_version': '1',
         'object': obj if obj is not None else {'url': url}}
    e.update(kw)
    return e


def _worker(args):
    root, n = args
    k = keeper.Keeper(root, ENV)
    res = k.store.observe([ev(1, 'read', 'https://example.org/shared')], k.web.process, 'agent')['results'][0]
    k.close()
    return res


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name) / 'aiwb-web'
        self.k = keeper.Keeper(self.root, ENV)
        self.addCleanup(self.tmp.cleanup)
        self.addCleanup(lambda: self.k.close())

    def obs(self, *events, path='agent'):
        return self.k.store.observe(list(events), self.k.web.process, path)['results']

    def one(self, e, path='agent'):
        return self.obs(e, path=path)[0]

    def card(self, res):
        return self.k.obj_get({'addr': res['addr']})

    def count(self, table, where=''):
        return self.k.store.db.execute(f'SELECT COUNT(*) FROM {table} {where}').fetchone()[0]

    def links(self, addr, **kw):
        return self.k.obj_links({'addr': addr, **kw})['items']


class RemoteCard(Base):
    def test_foreign_installation_card(self):
        remote = self.k.obj_get({'addr': 'aiwb://peer@OTHER.example/co/chat/X'})
        self.assertEqual(remote['status'], 'remote')
        self.assertEqual(remote['install'], 'other.example')
        self.assertEqual(remote['fn'], '')


class Normalize(unittest.TestCase):
    def test_tracker_stripped_other_params_keep_order_and_values(self):  # 8.5
        n = keeper.normalize
        self.assertEqual(n('https://example.org/p?utm_source=x&id=42&page=2'), 'https://example.org/p?id=42&page=2')
        self.assertEqual(n('https://example.org/p?page=2&id=42&utm_medium=m&fbclid=zz'), 'https://example.org/p?page=2&id=42')
        self.assertEqual(n('https://example.org/p?b=2&a=1&a=0'), 'https://example.org/p?b=2&a=1&a=0')
        for t in ('utm_campaign', 'fbclid', 'gclid', 'dclid', 'msclkid', 'mc_cid', 'mc_eid', '_ga', '_gl', 'igshid', 'yclid', 'ref_src'):
            self.assertEqual(n(f'https://example.org/?{t}=1&q=7'), 'https://example.org/?q=7', t)
        self.assertEqual(n('https://example.org/?%75tm_source=1&q=1'), 'https://example.org/?q=1')

    def test_long_click_id_is_not_a_secret_when_it_is_dropped(self):
        self.assertEqual(keeper.normalize('https://example.org/a?gclid=' + 'Cj0KCQjw' + 'x1' * 30), 'https://example.org/a')

    def test_fragment_only_for_application_routes(self):  # 8.5
        n = keeper.normalize
        self.assertEqual(n('https://example.org/app#/route/1'), 'https://example.org/app#/route/1')
        self.assertEqual(n('https://example.org/app#!/route'), 'https://example.org/app#!/route')
        self.assertEqual(n('https://example.org/app#section-2'), 'https://example.org/app')
        self.assertEqual(n('https://example.org#/r'), 'https://example.org/#/r')

    def test_scheme_host_port_idn_empty_path(self):
        n = keeper.normalize
        self.assertEqual(n('HTTP://Example.ORG'), 'http://example.org/')
        self.assertEqual(n('https://example.org:443/a'), 'https://example.org/a')
        self.assertEqual(n('http://example.org:80/a'), 'http://example.org/a')
        self.assertEqual(n('https://example.org:8443/a'), 'https://example.org:8443/a')
        self.assertEqual(n('https://bücher.example/Ä'), 'https://xn--bcher-kva.example/Ä')
        self.assertEqual(n('https://example.org/A/b%20c'), 'https://example.org/A/b%20c')
        self.assertEqual(n('http://[::1]:8080/x'), 'http://[::1]:8080/x')

    def test_bad_urls(self):
        for u in ('', 'ftp://example.org/', 'javascript:alert(1)', 'https://', '//example.org/x', 'example.org', 'https://exa mple.org',
                  'https://example.org:99999/', None, 5, 'https://example.org/' + 'a/' * 5000):
            with self.assertRaises(cardstore.Refused) as c:
                keeper.normalize(u)
            self.assertEqual(c.exception.code, 'bad_event')

    def test_ordinary_slugs_and_long_titles_pass(self):  # п. 3.5: the "random" rule works on the parts of a segment
        for u in ('https://example.org/blog/how-to-build-a-2024-guide', 'https://example.org/docs/page-1?id=42&page=2',
                  'https://example.org/2026/12/01/a-very-long-title-about-heating-systems-and-heat-pumps-in-2026',
                  'https://example.org/search?q=heat+pump&lang=en', 'https://example.org/a/b/c#/x', 'https://example.org/?utm_source=news',
                  'https://en.wikipedia.org/wiki/Heat_pump', 'https://example.org/files/report_2026-12_final.pdf'):
            keeper.normalize(u)
        self.assertFalse(keeper.random_like('how-to-build-a-2024-guide'))
        self.assertTrue(keeper.random_like('a1b2c3d4e5f6g7h8i9j0'))
        self.assertTrue(keeper.random_like('page-a1b2c3d4e5f6g7h8i9j0-x'))


SECRET_URLS = [
    'https://example.org/page?token=SECRETVALUE1',
    'https://example.org/page?auth_token=SECRETVALUE2',
    'https://example.org/page;jsessionid=SECRETVALUE3',
    'https://example.org/page?oobCode=SECRETVALUE4',
    'https://example.org/page?%74oken=SECRETVALUE5',              # one round of percent-decoding
    'https://example.org/page?%2574oken=SECRETVALUE6',            # two rounds
    'https://user:PASSWORD7@example.org/page',
    'https://example.org/page#eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.SIGNATUREPART8',   # JWT in the fragment
    'https://example.org/page?X-Amz-Signature=SIGVALUE9&id=1',
    'https://example.org/reset/a1b2c3d4e5f6g7h8i9j0',
    'https://example.org/page?next=https%3A%2F%2Fother.org%2Fx%3Ftoken%3DNESTEDSECRET10',   # a nested URL with a token
    'https://example.org/page?next=https://other.org/?access_token=NESTEDSECRET11',
    'https://example.org/sk-ABCDEFGH12345678',
    'https://example.org/page?utm_source=a&access_token=SECRETVALUE12',
    'https://example.org/page#access_token=SECRETVALUE13',
    'https://example.org/page?a=1;password=SECRETVALUE14',
    'https://example.org/page?API_KEY=SECRETVALUE15',
    'https://example.org/page?session_id=SECRETVALUE16',          # substring of the name
    'https://example.org/page?myhash=SECRETVALUE17',
    'https://hooks.slack.com/services/T000/B000/XXXX',
    'https://example.org/dl?id=0123456789abcdef0123456789abcdef0123',
    'https://example.org/p?x=%26token%3DSECRETVALUE18',           # an encoded separator inside a value
    'https://example.org/p?v=a1b2c3d4e5f6g7h8i9j0k1',             # a random value
]
LEAK = ('SECRETVALUE', 'PASSWORD7', 'SIGNATUREPART8', 'SIGVALUE9', 'NESTEDSECRET', 'ABCDEFGH12345678', 'T000/B000', 'a1b2c3d4e5f6g7h8i9j0',
        '0123456789abcdef0123456789abcdef', 'jsessionid', 'oobCode', 'eyJhbGci', 'example.org', 'other.org')


class Secrets(Base):
    def assertNothingOnDisk(self):
        self.k.close()
        blob = b''.join(p.read_bytes() for p in self.root.rglob('*') if p.is_file()).lower()
        self.assertTrue(blob.startswith(b'sqlite format 3'))
        for part in LEAK:
            self.assertNotIn(part.lower().encode(), blob, part)
        self.k = keeper.Keeper(self.root, ENV)

    def test_every_secret_url_is_refused_and_nothing_stays(self):  # 8.4
        for i, url in enumerate(SECRET_URLS):
            res = self.one(ev(100 + i, 'read', url))
            self.assertEqual(res, {'i': 0, 'ok': False, 'code': 'refused_secret'}, url)
        self.assertEqual([self.count(t) for t in ('objects', 'events', 'pages', 'page_aliases', 'versions', 'links')], [0] * 6)
        self.assertNothingOnDisk()

    def test_nothing_in_stdout_stderr_of_the_cli(self):  # 8.4
        out, err, raw = io.StringIO(), io.StringIO(), io.BytesIO()
        text = json.dumps([ev(300 + i, 'read', u) for i, u in enumerate(SECRET_URLS)])
        self.k.close()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            rc = keeper.main(['--root', str(self.root), 'observe', '-'], environ={'AIWB_ENV': ENV}, stdin=io.BytesIO(text.encode()), stdout=raw)
        shown = (out.getvalue() + err.getvalue() + raw.getvalue().decode()).lower()
        self.assertEqual(rc, 0)
        results = json.loads(out.getvalue())['results']
        self.assertEqual({r['code'] for r in results}, {'refused_secret'})
        self.assertEqual([r['i'] for r in results], list(range(len(SECRET_URLS))))   # only the code and the number of the item
        for part in LEAK:
            self.assertNotIn(part.lower(), shown, part)
        self.k = keeper.Keeper(self.root, ENV)
        self.assertNothingOnDisk()

    def test_nothing_in_the_relay_answer_and_the_error_log(self):
        r = keeper.handle_line(self.k, True, json.dumps({'op': 'call', 'action': 'observe_agent', 'args': {'events': json.dumps([ev(1, 'read', SECRET_URLS[0])])}}).encode())
        text = json.dumps(r) + json.dumps(self.k.status())
        for part in LEAK:
            self.assertNotIn(part, text)
        self.assertEqual(self.k.status()['errors'], {'refused_secret': 1})
        bad = keeper.handle_line(self.k, True, json.dumps({'op': 'call', 'action': 'resolve', 'args': {'url': SECRET_URLS[4]}}).encode())
        self.assertEqual(bad, {'ok': False, 'error': 'refused_secret'})

    def test_secret_in_any_part_refuses_the_whole_event_before_any_write(self):
        clean = 'https://example.org/clean'
        for i, obj in enumerate(({'url': clean, 'redirect': SECRET_URLS[0]}, {'url': clean, 'canonical': SECRET_URLS[6]})):
            self.assertEqual(self.one(ev(10 + i, 'read', obj=obj))['code'], 'refused_secret')
        self.assertEqual(self.one(ev(20, 'use', clean, chat=CHAT, purpose='token=' + 'A1' * 20))['code'], 'refused_secret')
        self.assertEqual((self.count('objects'), self.count('events'), self.count('page_aliases')), (0, 0, 0))

    def test_a_title_with_a_secret_is_emptied_and_the_event_accepted(self):  # п. 3.6
        res = self.one(ev(1, 'read', obj={'url': 'https://example.org/t', 'title': 'my key sk-ABCDEFGH12345678'}))
        self.assertTrue(res['ok'])
        self.assertEqual(self.card(res)['title'], '')
        self.k.close()
        self.assertNotIn(b'sk-abcdefgh', (self.root / 'cards.sqlite3').read_bytes().lower())
        self.k = keeper.Keeper(self.root, ENV)

    def test_a_refused_event_is_not_remembered(self):
        e = ev(5, 'read', SECRET_URLS[0])
        self.assertEqual(self.one(e)['code'], 'refused_secret')
        self.assertEqual(self.one(e)['code'], 'refused_secret')       # not event_conflict
        self.assertEqual(self.count('events'), 0)

    def test_known_limits(self):  # п. 3.5: documented, not hidden
        keeper.normalize('https://example.org/invite/Ab12Cd')      # a short token in a path is not caught
        with self.assertRaises(cardstore.Refused):
            keeper.normalize('https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfGh/edit')


class Identity(Base):
    def test_same_url_one_object_idempotent_repeat(self):
        e = ev(1, 'read', 'https://Example.org/page?utm_source=a', version={'fetched_utc': T0, 'sha256': SHA, 'repr': 'text'})
        a, b = self.one(e), self.one(e)
        self.assertTrue(b['dup'] and not a['dup'])
        c = self.one(ev(2, 'read', 'https://example.org:443/page'))
        self.assertEqual(c['addr'], a['addr'])
        self.assertEqual((self.count('objects'), self.count('events')), (1, 2))
        self.assertNotIn('utm_source', json.dumps([dict(r) for r in self.k.store.db.execute('SELECT * FROM pages')]))   # the raw URL is not kept

    def test_scope_and_partial_separate_pages(self):
        a = self.one(ev(1, obj={'url': 'https://example.org/x', 'scope': 'public'}))
        b = self.one(ev(2, obj={'url': 'https://example.org/x', 'scope': 'b' * 12}))
        c = self.one(ev(3, obj={'url': 'https://example.org/x'}))
        d = self.one(ev(4, obj={'url': 'https://example.org/x', 'partial': True}))
        self.assertNotEqual(a['addr'], b['addr'])
        self.assertEqual(a['addr'], c['addr'])
        self.assertNotEqual(a['addr'], d['addr'])                 # partial and full never merge
        self.assertEqual([l['type'] for l in self.links(d['addr'])], ['web.possibly-same'])   # at most a doubt
        for bad in ({'scope': 'Public'}, {'scope': 'me@example.org'}, {'partial': 'yes'}):
            self.assertEqual(self.one(ev(10 + len(str(bad)), obj={'url': 'https://example.org/x', **bad}))['code'], 'bad_event')
        card = self.card(d)
        self.assertIn('адрес урезан', card['place'])
        self.assertTrue(card['partial'])

    def test_event_conflict(self):
        self.one(ev(1, 'read', 'https://example.org/a'))
        self.assertEqual(self.one(ev(1, 'read', 'https://example.org/b'))['code'], 'event_conflict')
        self.assertEqual(self.count('objects'), 1)

    def test_parallel_threads_one_object(self):
        out, errs = [], []

        def run(n):
            try:
                k = keeper.Keeper(self.root, ENV)
                out.append(k.store.observe([ev(10 + n, 'read', 'https://example.org/par?utm_source=%d' % n)], k.web.process, 'agent')['results'][0])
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

    def test_parallel_processes_same_event(self):  # 8.1
        with multiprocessing.get_context('spawn').Pool(2) as pool:
            res = pool.map(_worker, [(str(self.root), n) for n in range(6)])
        self.assertTrue(all(r['ok'] for r in res), res)
        self.assertEqual(len({r['addr'] for r in res}), 1)
        self.assertEqual((self.count('objects'), self.count('events')), (1, 1))

    def test_address_shape(self):
        a = self.one(ev(1))
        self.assertRegex(a['addr'], r'^aiwb://alice/web/page/[0-9A-HJKMNP-TV-Z]{26}$')
        self.assertEqual(self.one(ev(2, obj={'addr': 'aiwb://alice/files/file/' + '0' * 26}))['code'], 'bad_event')
        self.assertEqual(self.one(ev(3, obj={'addr': 'aiwb://bob/web/page/' + '0' * 26}))['code'], 'bad_event')
        for bad in (a['addr'].lower(), a['addr'] + '@sha256:x', a['addr'] + '/'):
            with self.assertRaises(cardstore.Refused) as c:
                self.k.obj_get({'addr': bad})
            self.assertEqual(c.exception.code, 'not_found')



class Versions(Base):
    def test_representation_version_and_truncation_flag(self):
        a = self.one(ev(1, 'read', version={'fetched_utc': T0, 'sha256': SHA, 'repr': 'html', 'truncated': True, 'chars': 5000, 'etag': 'W/"1"', 'last_modified': 'Mon, 01 Dec 2026 10:00:00 GMT'}))
        self.assertEqual(a['version_key'], 'sha256:' + SHA)
        v = self.k.store.versions(a['addr'].rsplit('/', 1)[1])[0]
        self.assertEqual((v['repr'], v['truncated'], v['chars'], v['etag']), ('html', 1, 5000, 'W/"1"'))
        self.assertEqual(self.card(a)['versions'][0]['strength'], 'strong')

    def test_latest_observation_is_current_and_a_late_old_one_does_not_roll_back(self):  # 8.3
        self.one(ev(1, 'read', version={'fetched_utc': T1, 'sha256': 'b' * 64}, observed_utc=T1))
        a = self.one(ev(2, 'read', version={'fetched_utc': T0, 'sha256': SHA}, observed_utc=T0))
        self.assertEqual({v['key'][7:10]: v['current'] for v in self.card(a)['versions']}, {'bbb': True, 'aaa': False})

    def test_bad_versions(self):
        for n, v in enumerate(({'sha256': SHA}, {'fetched_utc': T0, 'sha256': 'zz'}, {'fetched_utc': T0, 'repr': 'pdf'}, {'fetched_utc': T0, 'truncated': 'yes'})):
            self.assertEqual(self.one(ev(50 + n, 'read', version=v))['code'], 'bad_event', v)

    def test_redirect_and_canonical_are_aliases_not_merges(self):
        a = self.one(ev(1, 'read', obj={'url': 'https://example.org/old', 'redirect': 'https://Example.org/new?utm_source=1', 'canonical': 'https://example.org/canon'}))
        rows = self.k.store.db.execute('SELECT kind, norm_url FROM page_aliases ORDER BY kind').fetchall()
        self.assertEqual([(r['kind'], r['norm_url']) for r in rows], [('canonical', 'https://example.org/canon'), ('redirect', 'https://example.org/new')])
        b = self.one(ev(2, 'read', 'https://example.org/new'))
        self.assertNotEqual(a['addr'], b['addr'])
        self.assertEqual(self.count('objects'), 2)

    def test_title_and_tainted(self):
        a = self.one(ev(1, 'read', obj={'url': 'https://example.org/t', 'title': '  A   page \n title  '}))
        c = self.card(a)
        self.assertEqual((c['title'], c['tainted'], c['kind'], c['place'], c['level'], c['state']), ('A page title', True, 'web.page', 'https://example.org/t', 4, 'live'))
        self.assertTrue(c['untrusted'])
        self.assertEqual(len(self.card(self.one(ev(2, 'read', obj={'url': 'https://example.org/t2', 'title': 'x ' * 300})))['title']), 199)


class Links(Base):
    def test_use_link_origin_and_pair_rule(self):  # 8.6, 8.9
        a = self.one(ev(1, 'use', 'https://example.org/u', version={'fetched_utc': T0, 'sha256': SHA}, message=MSG, actor='person', via='catalog', purpose='quoted for the report'))
        self.assertEqual(a['flags'], ['unverified_version'])
        link = self.links(a['addr'])[0]
        self.assertEqual((link['type'], link['base'], link['by'], link['state'], link['w'], link['rule'], link['to'], link['version_key']),
                         ('web.used-in', 'related', 'module:web', 'proposed', 0.55, 'web.use.agent.v1', MSG, 'sha256:' + SHA))
        self.assertEqual(self.k.store.db.execute('SELECT claimed_actor, claimed_via, path FROM events').fetchone()[:], ('person', 'catalog', 'agent'))
        b = self.one(ev(2, 'use', 'https://example.org/u', version={'fetched_utc': T1, 'sha256': 'b' * 64}, message=MSG))
        self.assertEqual(b['link'], a['link'])
        self.assertEqual((self.count('links'), self.links(a['addr'])[0]['version_key'][:10]), (1, 'sha256:bbb'))
        self.k.link_decide({'id': a['link'], 'state': 'rejected'})
        self.one(ev(3, 'use', 'https://example.org/u', version={'fetched_utc': T1, 'sha256': 'c' * 64}, message=MSG))
        self.assertEqual(self.k.store.db.execute('SELECT state, version_key FROM links').fetchone()[:], ('rejected', 'sha256:' + 'b' * 64))

    def test_observe_is_not_a_page_action(self):  # 8.6
        self.assertNotIn('observe', keeper.PAGE_ACTIONS)
        self.assertNotIn('link_decide', keeper.AGENT_ACTIONS)
        r = keeper.handle_line(self.k, True, json.dumps({'op': 'call', 'action': 'observe', 'args': {'events': '[]'}}).encode())
        self.assertEqual(r, {'ok': False, 'error': 'bad_request'})

    def test_link_decide_is_the_only_person_write(self):
        a = self.one(ev(1, 'use', message=MSG))
        self.assertEqual(self.k.link_decide({'id': a['link'], 'state': 'confirmed'})['state'], 'confirmed')
        link = self.links(a['addr'])[0]
        self.assertEqual((link['by'], link['w']), ('person:alice', 1.0))

    def test_the_manifest_and_the_relay_schema(self):  # 8.7
        manifest = json.loads((HERE.parent / 'module.json').read_text(encoding='utf-8'))
        self.assertEqual({a['op'] for a in manifest['provides']['actions']}, set(keeper.AGENT_ACTIONS))
        self.assertEqual([a['op'] for a in manifest['pageActions']], ['status', 'recent', 'proposed', 'link_follow', 'link_decide', 'exclusion_list', 'exclusion_set', 'exclusion_remove', 'annotate', 'description_history', 'enrichment_status', 'enrichment_pause', 'enrichment_retry'])
        rules = relayctl.agent_rules(HERE.parent / 'module.json', keeper.AGENT_ACTIONS, keeper.AGENT_HANDLERS)
        self.assertEqual((rules['observe']['action'], rules['catalog_bind']['action']), ('observe_agent', 'catalog_bind_agent'))
        schema = rules['observe']['args']
        text = json.dumps([ev(1)])
        self.assertTrue(relayd.app_args_valid(schema, {'events': text}))
        self.assertTrue(relayd.app_args_valid(schema, {'events': 'x' * 65_536}))
        self.assertFalse(relayd.app_args_valid(schema, {'events': 'x' * 65_537}))
        self.assertFalse(relayd.app_args_valid(schema, {'events': [ev(1)]}))
        self.assertTrue(relayd.app_args_valid(rules['resolve']['args'], {'url': 'https://example.org/', 'scope': 'public', 'partial': False}))
        self.assertFalse(relayd.app_args_valid(rules['resolve']['args'], {'url': ['x']}))

    def test_chat_address_finds_the_links_of_its_messages(self):  # 8.10
        a = self.one(ev(1, 'use', 'https://example.org/a', message=MSG))
        b = self.one(ev(2, 'use', 'https://example.org/b', chat=CHAT))
        self.assertEqual({l['from'] for l in self.links(CHAT)}, {a['addr'], b['addr']})


class Relay(Base):
    def line(self, action, args, bound=True):
        return keeper.handle_line(self.k, bound, json.dumps({'op': 'call', 'action': action, 'args': args}).encode())

    def test_foreign_relay_env(self):  # 8.6
        self.assertFalse(keeper.is_bound({'AIWB_ENV': 'alice', 'HOME_RELAY_ENV': 'bob'}))
        for action in keeper.RELAY_HANDLERS:
            self.assertEqual(self.line(action, {}, bound=False), {'ok': False, 'error': 'bad_binding'})
        root = Path(self.tmp.name) / 'never'
        out, err = io.BytesIO(), io.StringIO()
        with contextlib.redirect_stderr(err):
            keeper.main(['--root', str(root), 'relay-handler'], environ={'AIWB_ENV': 'alice', 'HOME_RELAY_ENV': 'bob'},
                        stdin=io.BytesIO(b'{"op":"call","action":"status","args":{}}\n'), stdout=out)
        self.assertEqual(json.loads(out.getvalue()), {'ok': False, 'error': 'bad_binding'})
        self.assertFalse((root / 'cards.sqlite3').exists())

    def test_other_environment_store(self):
        self.k.close()
        with self.assertRaises(cardstore.Refused) as c:
            keeper.Keeper(self.root, 'bob')
        self.assertEqual(c.exception.code, 'bad_binding')
        self.k = keeper.Keeper(self.root, ENV)

    def test_the_actions(self):
        r = self.line('observe_agent', {'events': json.dumps([ev(1, 'use', 'https://example.org/six', version={'fetched_utc': T0, 'sha256': SHA}, message=MSG)])})
        addr = r['result']['results'][0]['addr']
        self.assertEqual(self.line('resolve', {'url': 'https://example.org/six?utm_x=1'})['result'], {'addr': addr, 'identity': 'stable', 'state': 'live'})
        self.assertEqual(self.line('resolve', {'url': 'https://example.org/none'})['result']['addr'], None)
        self.assertEqual(self.line('obj_get', {'addr': addr})['result']['level'], 4)
        self.assertEqual(len(self.line('obj_links', {'addr': MSG})['result']['items']), 1)
        self.assertEqual(self.line('obj_changes', {})['result']['next'], 1)
        self.assertEqual(self.line('status', {})['result']['objects'], 1)
        for action in ('forget', 'catalog_bind', 'close', 'store', 'observe'):
            self.assertFalse(self.line(action, {})['ok'], action)


class CatalogBind(Base):
    def item(self, name, evid, addr=MSG, kind='web'):
        return {'ev_id': evid, 'msg_addr': addr, 'kind': kind, 'name': name}

    def bind(self, *items, path='agent'):
        return self.k.web.catalog_bind(list(items), path)

    def test_creates_partial_pages_links_message_to_page_and_skips(self):  # 8.8
        items = [self.item('https://example.org/new', 'E1'), self.item('https://example.org/…/x', 'E2'), self.item('https://hooks.slack.com', 'E3'),
                 self.item('https://discord.com/api/webhooks', 'E4'), self.item('https://api.telegram.org', 'E5'),
                 self.item('https://example.org/' + 'a' * 120, 'E6'), self.item('report.pdf', 'E7', kind='file'), self.item('https://example.org/x', 'E8', addr='bad')]
        r = self.bind(*items)
        self.assertEqual([x.get('code') for x in r['results']], [None, 'skipped_partial', 'skipped_hook', 'skipped_hook', 'skipped_hook', 'skipped_truncated', 'bad_event', 'bad_event'])
        self.assertEqual(self.count('objects'), 1)
        page = self.k.web.resolve({'url': 'https://example.org/new', 'partial': True})
        self.assertEqual((page['identity'], page['state']), ('stable', 'unknown'))     # nobody has read it
        self.assertIsNone(self.k.web.resolve({'url': 'https://example.org/new'})['addr'])   # the full page is not there
        link = self.links(page['addr'])[0]
        self.assertEqual((link['type'], link['base'], link['by'], link['state'], link['w'], link['rule'], link['from'], link['to']),
                         ('web.mentions', 'mentions', 'module:web', 'proposed', 0.55, 'web.catalog-bind.agent.v1', MSG, page['addr']))
        self.assertTrue(self.card(page)['partial'])
        before = (self.count('events'), self.count('links'), self.count('objects'))
        again = self.bind(self.item('https://example.org/new', 'E1'))
        self.assertTrue(again['results'][0]['dup'])
        self.assertEqual((self.count('events'), self.count('links'), self.count('objects')), before)   # no duplicates
        want = hashlib.sha256('catalog-bind\nE1\nweb'.encode()).hexdigest()[:32]
        self.assertEqual(self.k.store.db.execute('SELECT type, path FROM events WHERE event_id=?', (want,)).fetchone()[:], ('discover', 'agent'))

    def test_a_partial_page_is_not_merged_with_the_full_one(self):  # 8.8
        full = self.one(ev(1, 'read', 'https://example.org/doc', version={'fetched_utc': T0, 'sha256': SHA}))
        r = self.bind(self.item('https://example.org/doc', 'E1'))
        part = r['results'][0]
        self.assertNotEqual(part['addr'], full['addr'])
        self.assertEqual(self.count('objects'), 2)
        self.assertEqual(sorted(l['type'] for l in self.links(part['addr'])), ['web.mentions', 'web.possibly-same'])
        self.assertEqual(self.card(full)['state'], 'live')

    def test_a_secret_in_a_name_is_refused_and_not_stored(self):
        r = self.bind(self.item('https://example.org/x?token=SECRETVALUE', 'E9'))
        self.assertEqual((r['results'][0]['code'], self.count('objects'), self.count('events')), ('refused_secret', 0, 0))
        self.assertNotIn('SECRETVALUE', json.dumps(r))

    def test_through_the_relay_handler(self):
        r = keeper.handle_line(self.k, True, json.dumps({'op': 'call', 'action': 'catalog_bind_agent', 'args': {'items': json.dumps([self.item('https://example.org/n', 'E1')])}}).encode())
        self.assertEqual(r['result']['counts']['ok'], 1)


class Misc(Base):
    def test_forget_removes_everything_of_the_page(self):
        a = self.one(ev(1, 'use', obj={'url': 'https://example.org/forgetme', 'redirect': 'https://example.org/forgetme2'}, version={'fetched_utc': T0, 'sha256': SHA}, message=MSG))
        self.k.store.forget(a['addr'])
        for t in ('objects', 'pages', 'versions', 'events', 'page_aliases'):
            self.assertEqual(self.count(t), 0, t)
        self.assertEqual([set(x) for x in self.k.obj_changes({})['items']], [{'id', 'deleted', 'seq'}])
        self.k.close()
        self.assertNotIn(b'forgetme', (self.root / 'cards.sqlite3').read_bytes())
        self.k = keeper.Keeper(self.root, ENV)

    def test_limits(self):
        small = keeper.Keeper(Path(self.tmp.name) / 'small', ENV, limits={'events': 2, 'objects': 5})
        self.addCleanup(small.close)
        r = small.store.observe([ev(i + 1, url='https://example.org/%d' % i) for i in range(3)], small.web.process, 'agent')['results']
        self.assertEqual([x.get('code') for x in r], [None, None, 'history_full'])

    def test_cli_resolve(self):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = keeper.main(['--root', str(self.root), 'resolve', json.dumps({'url': 'https://example.org/q'})], environ={'AIWB_ENV': ENV}, stdout=io.BytesIO())
        self.assertEqual((rc, json.loads(buf.getvalue())), (0, {'addr': None, 'identity': None, 'state': None}))


class ReviewFixes(Base):
    """Review 1 of the code (P1, P2-2, P3 4-12)."""

    def test_gone_makes_a_page_missing_and_a_read_brings_it_back(self):   # P2-2
        a = self.one(ev(1, 'read', 'https://example.org/g', version={'fetched_utc': T0, 'sha256': SHA}))
        self.assertEqual(self.card(a)['state'], 'live')
        self.assertTrue(self.one(ev(2, 'discover', 'https://example.org/g', gone=True))['ok'])
        self.assertEqual(self.card(a)['state'], 'missing')
        self.assertEqual(self.k.web.resolve({'url': 'https://example.org/g'})['state'], 'missing')
        self.assertEqual(self.one(ev(3, 'read', gone=True))['code'], 'bad_event')      # gone is for discover only
        self.one(ev(4, 'read', 'https://example.org/g'))
        self.assertEqual(self.card(a)['state'], 'live')

    def test_etag_and_last_modified_go_through_the_filter(self):   # P3-7
        a = self.one(ev(1, 'read', version={'fetched_utc': T0, 'sha256': SHA, 'etag': 'sk-ABCDEFGH12345678', 'last_modified': 'Mon, 01 Dec 2026'}))
        v = self.k.store.versions(a['addr'].rsplit('/', 1)[1])[0]
        self.assertEqual((v['etag'], v['last_modified']), (None, 'Mon, 01 Dec 2026'))

    def test_a_partial_page_meets_the_full_page_with_a_query(self):   # P3-9
        full = self.one(ev(1, 'read', 'https://example.org/a?id=1', version={'fetched_utc': T0, 'sha256': SHA}))
        part = self.bind('https://example.org/a', 'E1')
        self.assertEqual(sorted(l['type'] for l in self.links(part['addr'])), ['web.mentions', 'web.possibly-same'])
        self.assertNotEqual(part['addr'], full['addr'])
        # and the other way round: a full page that comes second finds the partial one
        self.bind('https://example.org/b', 'E2')
        full2 = self.one(ev(2, 'read', 'https://example.org/b?x=1&y=2'))
        self.assertEqual([l['type'] for l in self.links(full2['addr'])], ['web.possibly-same'])
        other = self.one(ev(3, 'read', 'https://example.org/ab?x=1'))                     # another path: no doubt
        self.assertEqual(self.links(other['addr']), [])

    def bind(self, url, evid):
        return self.k.web.catalog_bind([{'ev_id': evid, 'msg_addr': MSG, 'kind': 'web', 'name': url}], 'agent')['results'][0]

    def test_a_chat_address_is_not_a_message_for_a_mention(self):   # P3-5
        r = self.k.web.catalog_bind([{'ev_id': 'E1', 'msg_addr': CHAT, 'kind': 'web', 'name': 'https://example.org/n'}], 'agent')['results'][0]
        self.assertEqual(r['code'], 'bad_event')
        self.assertEqual(self.count('objects'), 0)

    def test_a_blocked_use_gives_no_link_and_the_error_log_is_capped(self):   # P3-12, P3-6
        a = self.one(ev(1, 'use', message=MSG))
        self.k.link_decide({'id': a['link'], 'state': 'rejected'})
        self.assertNotIn('link', self.one(ev(2, 'use', version={'fetched_utc': T1, 'sha256': 'b' * 64}, message=MSG)))
        for _ in range(cardstore.ERRORS_KEPT + 50):
            self.k.store.count_error('bad_event')
        self.assertLessEqual(self.count('errors'), cardstore.ERRORS_KEPT)

    def test_a_busy_store_is_worker_busy(self):   # P3-8
        import sqlite3
        self.k.store.db.execute('PRAGMA busy_timeout=50')
        other = sqlite3.connect(str(self.root / 'cards.sqlite3'), isolation_level=None)
        other.execute('BEGIN IMMEDIATE')
        try:
            r = keeper.handle_line(self.k, True, json.dumps({'op': 'call', 'action': 'observe_agent', 'args': {'events': json.dumps([ev(1)])}}).encode())
            self.assertEqual(r, {'ok': False, 'error': 'worker_busy'})
        finally:
            other.execute('ROLLBACK')
            other.close()

    def test_parallel_binds_of_one_evidence_are_a_repeat(self):   # P3-4
        eid = hashlib.sha256('catalog-bind\nEV\nweb'.encode()).hexdigest()[:32]

        def evt(now):
            return {'contract': 1, 'event_id': eid, 'type': 'discover', 'observed_utc': now, 'tool': 'catalog-bind', 'tool_version': '1', 'message': MSG,
                    'object': {'url': 'https://example.org/p', 'scope': 'public', 'partial': True}}
        a = self.k.store.observe([evt('2026-12-02T10:00:00Z')], self.k.web.process_bind, 'agent', internal=True)['results'][0]
        b = self.k.store.observe([evt('2026-12-02T10:00:05Z')], self.k.web.process_bind, 'agent', internal=True)['results'][0]
        self.assertEqual((a['ok'], a['dup'], b['ok'], b['dup']), (True, False, True, True))


class RandomLookFilter(unittest.TestCase):
    """Review 1, P1: tokens made by a generator (fixed seed), not one hand-picked sample. secrets.token_urlsafe cannot be seeded, so the same
    generators are driven by random.Random(seed): token_urlsafe(32) = base64url of 32 random bytes."""
    N = 1000
    CONTEXTS = {'reset': 'https://example.org/reset/%s', 'id': 'https://example.org/p?id=%s', 'path': 'https://example.org/a/%s/b',
                'bare': 'https://example.org/p?%s', 'fragment': 'https://example.org/p#/t/%s'}

    @staticmethod
    def gens(rng):
        b62 = string.ascii_letters + string.digits
        return {
            'base62 16-32': lambda: ''.join(rng.choice(b62) for _ in range(rng.randint(16, 32))),
            'token_urlsafe(32)': lambda: base64.urlsafe_b64encode(rng.randbytes(32)).decode().rstrip('='),
            'base64url 43': lambda: base64.urlsafe_b64encode(rng.randbytes(32)).decode().rstrip('=')[:43],
            'hex 16-32': lambda: rng.randbytes(rng.randint(8, 16)).hex(),
        }

    def test_refusal_rate_on_generated_tokens_is_at_least_99_percent(self):
        rng = random.Random(20261202)
        rates = {}
        for kind, gen in self.gens(rng).items():
            for ctx, tpl in self.CONTEXTS.items():
                bad = 0
                for _ in range(self.N):
                    try:
                        keeper.normalize(tpl % gen())
                    except cardstore.Refused as exc:
                        bad += exc.code == 'refused_secret'
                rates[(kind, ctx)] = bad / self.N
        print('refusal rates:', {f'{k[0]} {k[1]}': v for k, v in rates.items()})
        for key, rate in rates.items():
            self.assertGreaterEqual(rate, 0.99, key)

    def test_the_hand_picked_sample_stays(self):
        for u in ('https://example.org/reset/a1b2c3d4e5f6g7h8i9j0', 'https://example.org/p?v=a1b2c3d4e5f6g7h8i9j0k1'):
            with self.assertRaises(cardstore.Refused):
                keeper.normalize(u)

    def test_long_base64url_with_dashes_and_underscores_is_a_blob(self):
        tok = 'Ab3_dE-fG7hI9jK1lM-nO5pQ_rS8tU0vW2xY4zA6bC'          # 42 characters, three classes, `-` and `_`
        for u in ('https://example.org/x/' + tok, 'https://example.org/x?' + tok, 'https://example.org/x?a=1#' + tok):
            with self.assertRaises(cardstore.Refused):
                keeper.normalize(u)

    def test_a_value_without_equals_is_checked_like_a_value(self):
        with self.assertRaises(cardstore.Refused):
            keeper.normalize('https://example.org/p?Ab12Cd34Ef56Gh78Ij90')
        keeper.normalize('https://example.org/p?page&sort')

    SLUGS = [
        'how-to-build-a-2024-guide', 'heat-pump-installation-guide-for-belgium-2026', 'the-quick-brown-fox-jumps-over-the-lazy-dog',
        'a-very-long-title-about-heating-systems-and-heat-pumps-in-2026', 'ten-best-solar-panels-for-your-home-in-2025',
        'why-we-moved-our-servers-to-a-small-box-under-the-stairs', 'what-is-new-in-the-latest-release-notes-for-version-3',
        'comparison-of-condensing-boilers-and-air-water-heat-pumps', 'step-by-step-guide-to-insulating-an-old-attic-roof',
        'annual-report-2026-summary-of-energy-consumption-and-costs', 'frequently-asked-questions-about-the-new-tariff-system',
        'how-to-read-your-electricity-meter-and-check-the-bill', 'weekly-newsletter-issue-42-heating-season-is-here',
        'installing-underfloor-heating-in-a-small-bathroom-2024', 'guide-to-choosing-a-thermostat-for-radiators-and-floors',
        'notes-on-hydraulic-balancing-of-a-two-pipe-heating-system', 'opening-hours-and-contact-details-of-the-service-desk',
        'cheap-ways-to-reduce-your-gas-use-this-winter-season-2026', 'privacy-policy-and-terms-of-use-for-the-customer-portal',
        'release-notes-for-the-spring-update-of-the-mobile-application', 'tips-for-planting-tomatoes-in-a-small-greenhouse-in-march',
        'local-news-the-town-council-approves-the-new-cycle-path-plan', 'recipes-for-a-quick-dinner-with-seasonal-vegetables-and-rice',
    ]

    def test_long_slugs_of_lower_case_words_are_not_refused(self):
        self.assertGreaterEqual(len(self.SLUGS), 20)
        for slug in self.SLUGS:
            keeper.normalize('https://example.org/blog/' + slug)
            keeper.normalize('https://example.org/search?topic=' + slug)
        rng = random.Random(3)
        words = 'heat pump install guide belgium energy solar panel battery price review comparison best system home winter summer kitchen garden design cost tips plan'.split()
        bad = 0
        for _ in range(1000):
            slug = '-'.join(rng.choice(words) for _ in range(rng.randint(3, 9))) + ('-%d' % rng.randint(2000, 2030) if rng.random() < .5 else '')
            try:
                keeper.normalize('https://example.org/blog/' + slug)
            except cardstore.Refused:
                bad += 1
        self.assertEqual(bad, 0)


class GateFixes(Base):
    """Codex gate 1 (P1 secret in a title, P2 order of observations)."""

    def test_a_secret_in_a_page_title_is_not_stored_or_returned(self):   # P1
        token = 'sk-ABCDEFGH12345678'
        a = self.one(ev(1, 'read', obj={'url': 'https://example.org/t', 'title': 'my key ' + token}))
        again = self.one(ev(2, 'read', obj={'url': 'https://example.org/t', 'title': token + ' page'}))
        self.assertEqual(a['addr'], again['addr'])
        everything = ' '.join([json.dumps(self.card(a)), json.dumps(self.k.obj_links({'addr': a['addr']})), json.dumps(self.k.obj_changes({})),
                               json.dumps(self.k.store.recent()), json.dumps(self.k.store.status())])
        self.assertNotIn(token, everything)
        self.assertEqual(self.card(a)['title'], '')
        self.k.store.db.execute('UPDATE objects SET title=?', (token,))        # an old row is cleaned on the way out as well
        self.assertNotIn(token, json.dumps(self.card(a)) + json.dumps(self.k.store.recent()))

    def test_a_late_old_read_does_not_revive_a_gone_page_and_a_late_old_gone_does_not_hide_a_live_one(self):   # P2, both ways
        u = 'https://example.org/o'
        a = self.one(ev(1, 'read', u, observed_utc='2026-12-01T10:00:00Z'))
        self.one(ev(2, 'discover', u, gone=True, observed_utc='2026-12-01T12:00:00Z'))
        self.assertEqual(self.card(a)['state'], 'missing')
        self.one(ev(3, 'read', u, observed_utc='2026-12-01T11:00:00Z'))
        self.assertEqual(self.card(a)['state'], 'missing')
        self.one(ev(4, 'read', u, observed_utc='2026-12-01T13:00:00Z'))
        self.assertEqual(self.card(a)['state'], 'live')
        self.one(ev(5, 'discover', u, gone=True, observed_utc='2026-12-01T12:30:00Z'))
        self.assertEqual(self.card(a)['state'], 'live')

    def test_a_catalog_page_is_unknown_until_any_observation(self):
        r = self.k.web.catalog_bind([{'ev_id': 'E1', 'msg_addr': MSG, 'kind': 'web', 'name': 'https://example.org/c'}], 'agent')['results'][0]
        self.assertEqual(self.card(r)['state'], 'unknown')
        self.one(ev(1, 'read', obj={'url': 'https://example.org/c', 'partial': True}, observed_utc='2020-01-01T00:00:00Z'))
        self.assertEqual(self.card(r)['state'], 'live')                        # unknown has no time: any observation sets it


class LateObservations(Base):
    """V2e: a page has one locator (scope, norm_url); a delayed older observation changes no identity, it only adds an observation."""

    def test_a_late_older_alias_changes_neither_the_page_nor_its_address(self):
        a = self.one(ev(1, 'read', obj={'url': 'https://example.org/p', 'canonical': 'https://example.org/c'}, observed_utc='2026-12-01T12:00:00Z'))
        self.one(ev(2, 'read', obj={'url': 'https://example.org/p', 'canonical': 'https://example.org/c', 'redirect': 'https://example.org/r'},
                    observed_utc='2026-12-01T10:00:00Z'))
        self.assertEqual(self.k.web.resolve({'url': 'https://example.org/p'})['addr'], a['addr'])
        self.assertIsNone(self.k.web.resolve({'url': 'https://example.org/c'})['addr'])          # an alias is not a locator
        rows = {(r['kind'], r['norm_url']): r['at'] for r in self.k.store.db.execute('SELECT kind, norm_url, at FROM page_aliases')}
        self.assertEqual(rows[('canonical', 'https://example.org/c')][:13], '2026-12-01T10')   # the older observation moves the time back
        self.assertEqual(self.count('objects'), 1)
        self.assertEqual(self.card(a)['place'], 'https://example.org/p')


class SameCopy(unittest.TestCase):
    def test_cardstore_is_byte_identical_in_both_modules(self):  # 8.11
        self.assertEqual((HERE / 'cardstore.py').read_bytes(), (HERE.parent.parent / 'files' / 'home' / 'cardstore.py').read_bytes())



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
        args = {'kind':'site','value':'https://example.org/'+token}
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
            self.k.exclusion_set({'kind':'site','value':'https://other.example.org'})
        self.assertEqual(self.one(self.event(2))['code'], 'excluded')
        self.assertEqual(len(self.k.exclusion_list({})['items']),1000)


    def test_isolated_store_and_overlapping_rules(self):
        event = self.event(1)
        original = self.one(event)
        object_rule = self.k.exclusion_set({'kind':'object','addr':original['addr']})
        broad = self.k.exclusion_set({'kind':'site','value':'https://example.org'})
        self.k.exclusion_remove({'id':object_rule['id']})
        self.assertEqual(self.one(event)['code'], 'excluded')
        other = keeper.Keeper(self.root.parent / 'other-env', 'bob')
        try:
            self.assertEqual(other.exclusion_list({})['items'], [])
            other.exclusion_remove({'id':broad['id']})
            self.assertTrue(other.store.observe([event], other.web.process, 'agent')['results'][0]['ok'])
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
        original = self.one(self.event(1))
        name = 'https://example.org/doc'
        target = self.k.web
        item = {'ev_id':'POLICY1','msg_addr':MSG,'kind':'web','name':name}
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
        return ev(n, 'read', 'https://example.org/doc', version={'sha256':SHA,'fetched_utc':T0})


    def test_site_idna_normalization_preserves_other_hosts(self):
        rule = self.k.exclusion_set({'kind':'site','value':'https://bücher.example/a/../b?ordinary=1'})
        self.assertEqual(json.loads(self.k.exclusion_list({})['items'][0]['selector']), 'xn--bcher-kva.example')
        self.assertEqual(self.one(ev(1,url='http://xn--bcher-kva.example:8080/other'))['code'], 'excluded')
        self.assertTrue(self.one(ev(2,url='https://sub.xn--bcher-kva.example/other'))['ok'])

    def test_exact_host_all_paths_schemes_ports_not_subdomain(self):
        rule = self.k.exclusion_set({'kind':'site','value':'HTTPS://EXAMPLE.ORG:443/private/a'})
        for i,url in enumerate(['https://example.org/other?a=1','http://example.org:8080/a/../b','https://example.org./doc']):
            self.assertEqual(self.one(ev(i+1,url=url))['code'],'excluded')
        for i,url in enumerate(['https://sub.example.org/doc','https://example.org.evil.test/doc']):
            self.assertTrue(self.one(ev(i+10,url=url))['ok'])
        self.k.exclusion_remove({'id':rule['id']})
        self.assertTrue(self.one(ev(30,url='https://example.org/doc'))['ok'])

    def test_secret_rule_and_alias_refused(self):
        with self.assertRaises(cardstore.Refused):
            self.k.exclusion_set({'kind':'site','value':'https://example.org/?token=syntheticpw'})
        self.assertEqual(self.k.exclusion_list({})['items'], [])
        self.k.exclusion_set({'kind':'site','value':'https://example.org/'})
        self.assertEqual(self.one(ev(1,obj={'url':'https://other.test/a','canonical':'https://example.org/a'}))['code'],'excluded')


if __name__ == '__main__':
    unittest.main()


class PageKeeperPages(Base):
    """The module page (0.3.0): what it asks the keeper through the relay (status, recent, proposed, link_decide) and what an unknown address
    answers. The page and the agent reach the same handler; the allowlists of the relay decide who may call what."""

    def line(self, action, args):
        return keeper.handle_line(self.k, True, json.dumps({'op': 'call', 'action': action, 'args': args}).encode())

    def use(self, n, name, key=None):   # key: the object (default: one object per event number)
        r = self.line('observe_agent', {'events': json.dumps([ev(n, 'use', 'https://example.org/p%d' % (key or n), obj={'url': 'https://example.org/p%d' % (key or n), 'title': name}, version={'fetched_utc': T0, 'sha256': SHA}, message=MSG)])})
        return r['result']['results'][0]

    def test_unknown_forgotten_and_foreign_addresses_are_one_answer_not_found(self):   # bug keeper-not-found-as-relay-error
        a = self.use(1, 'Plan')
        gone = a['addr']
        self.assertTrue(self.line('obj_get', {'addr': gone})['ok'])
        self.k.store.forget(gone)
        want = {'ok': False, 'error': 'not_found'}
        for bad in (gone, 'aiwb://alice/web/page/' + '0' * 26, 'aiwb://bob/web/page/' + gone[-26:], gone.lower(), gone + ' ', 5, None, ''):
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
                         (b['link'], b['addr'], 'Other', 'proposed', 'module:web', 0.55))
        self.assertIn(MSG, (first['from'], first['to']))
        self.assertEqual(self.line('proposed', {'limit': 1})['result']['more'], True)
        recent = {r['addr']: r for r in self.line('recent', {})['result']['items']}
        self.assertEqual((recent[a['addr']]['links'], recent[a['addr']]['proposed'], recent[a['addr']]['title'], recent[a['addr']]['kind']),
                         (1, 1, 'Plan', 'web.page'))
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
        self.assertEqual(manifest['server']['ops']['user'], ['webkeeper_status', 'webkeeper_call'])

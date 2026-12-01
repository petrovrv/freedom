# SPDX-License-Identifier: AGPL-3.0-or-later
"""Tests of the keeper of web pages (SPEC §3.4c, acceptance п. 8) on synthetic data. Run: python -m unittest test_keeper (in this folder)."""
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
ENV = 'alice'
CHAT = 'aiwb://alice/co/chat/CHAT-20261201000000-AB12'
MSG = CHAT + '/msg/7'
T0 = '2026-12-01T10:00:00Z'
SHA = 'a' * 64


def ev(n, type_='discover', url='https://example.org/page', **kw):
    obj = kw.pop('obj', None)
    e = {'contract': 1, 'event_id': '%032x' % n, 'type': type_, 'observed_utc': T0, 'tool': 'test-adapter', 'tool_version': '1',
         'actor': 'tool', 'object': obj if obj is not None else {'url': url}}
    e.update(kw)
    return e


def _worker(args):
    root, n = args
    k = keeper.Keeper(root, ENV)
    res = k.store.observe([ev(1, 'read', 'https://example.org/shared')], k.web.process)[0]
    k.close()
    return res


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name) / 'web'
        self.k = keeper.Keeper(self.root, ENV)
        self.addCleanup(self.tmp.cleanup)
        self.addCleanup(lambda: self.k.close())

    def obs(self, *events):
        return self.k.store.observe(list(events), self.k.web.process)

    def one(self, e):
        return self.obs(e)[0]

    def card(self, res):
        return self.k.obj_get({'addr': res['addr']})

    def count(self, table):
        return self.k.store.db.execute(f'SELECT COUNT(*) FROM {table}').fetchone()[0]


class Normalize(unittest.TestCase):
    def test_tracker_stripped_other_params_keep_order_and_values(self):  # п. 8.5
        n = keeper.normalize
        self.assertEqual(n('https://example.org/p?utm_source=x&id=42&page=2'), 'https://example.org/p?id=42&page=2')
        self.assertEqual(n('https://example.org/p?page=2&id=42&utm_medium=m&fbclid=zz'), 'https://example.org/p?page=2&id=42')
        self.assertEqual(n('https://example.org/p?b=2&a=1&a=0'), 'https://example.org/p?b=2&a=1&a=0')
        for t in ('utm_campaign', 'fbclid', 'gclid', 'dclid', 'msclkid', 'mc_cid', 'mc_eid', '_ga', '_gl', 'igshid', 'yclid', 'ref_src'):
            self.assertEqual(n(f'https://example.org/?{t}=1&q=7'), 'https://example.org/?q=7', t)
        self.assertEqual(n('https://example.org/?UTM_Source=1'), 'https://example.org/')
        self.assertEqual(n('https://example.org/?%75tm_source=1&q=1'), 'https://example.org/?q=1')

    def test_long_click_id_is_not_a_blob_when_it_is_dropped(self):
        long_id = 'Cj0KCQjw' + 'x1' * 30
        self.assertEqual(keeper.normalize(f'https://example.org/a?gclid={long_id}'), 'https://example.org/a')

    def test_fragment_only_for_application_routes(self):  # п. 8.5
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
        self.assertEqual(n('https://example.org/A/b%20c'), 'https://example.org/A/b%20c')    # path case and encoding untouched
        self.assertEqual(n('http://[::1]:8080/x'), 'http://[::1]:8080/x')

    def test_bad_urls(self):
        for u in ('', 'ftp://example.org/', 'javascript:alert(1)', 'https://', '//example.org/x', 'example.org', 'https://exa mple.org',
                  'https://example.org:99999/', None, 5, 'https://example.org/' + 'a/' * 5000):
            with self.assertRaises(cardstore.Refused) as c:
                keeper.normalize(u)
            self.assertEqual(c.exception.code, 'bad_url', u if not isinstance(u, str) else u[:30])


SECRET_URLS = [
    'https://example.org/page?token=SECRETVALUE1',
    'https://example.org/page?%74oken=SECRETVALUE2',              # one round of percent-decoding
    'https://example.org/page?%2574oken=SECRETVALUE3',            # two rounds
    'https://user:PASSWORD4@example.org/page',
    'https://example.org/page#eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.SIGNATUREPART5',   # JWT in the fragment
    'https://example.org/page?X-Amz-Signature=SIGVALUE6&id=1',
    'https://example.org/sk-ABCDEFGH12345678',
    'https://example.org/page?utm_source=a&access_token=SECRETVALUE7',
    'https://example.org/page#access_token=SECRETVALUE8',          # parameter in the fragment (dropped anyway, still refused)
    'https://example.org/page?a=1;password=SECRETVALUE9',
    'https://example.org/page?API_KEY=SECRETVALUE10',
    'https://hooks.slack.com/services/T000/B000/XXXX',
    'https://example.org/page?sig=SECRETVALUE11',
    'https://example.org/dl?id=0123456789abcdef0123456789abcdef0123',   # long hex run
    'https://example.org/p?x=%26token%3DSECRETVALUE12',            # encoded separator inside a value
]


class Secrets(Base):
    def test_every_secret_url_is_refused_and_nothing_stays(self):  # п. 8.4
        for i, url in enumerate(SECRET_URLS):
            res = self.one(ev(100 + i, 'read', url))
            self.assertEqual(res, {'i': 0, 'ok': False, 'code': 'refused_secret'}, url)
        self.assertEqual((self.count('objects'), self.count('events'), self.count('locators'), self.count('page_aliases')), (0, 0, 0, 0))
        self.k.close()
        self.assertNothingOfUrlsOnDisk(SECRET_URLS)
        self.k = keeper.Keeper(self.root, ENV)

    def assertNothingOfUrlsOnDisk(self, urls):
        blob = b''.join(p.read_bytes() for p in self.root.rglob('*') if p.is_file())
        self.assertTrue(blob.startswith(b'SQLite format 3') or blob, 'database exists')
        for url in urls:
            for part in self.parts(url):
                self.assertNotIn(part.encode(), blob, part)

    @staticmethod
    def parts(url):
        """Pieces a leak would show: the whole URL and its secret-looking words."""
        words = {url}
        for w in ('SECRETVALUE', 'PASSWORD4', 'SIGNATUREPART5', 'SIGVALUE6', 'ABCDEFGH12345678', 'T000/B000', '0123456789abcdef0123456789abcdef'):
            if w in url:
                words.add(w)
        return words

    def test_nothing_in_stdout_stderr_of_the_cli(self):
        out, err = io.StringIO(), io.StringIO()
        raw = io.BytesIO()
        events = [ev(300 + i, 'read', u) for i, u in enumerate(SECRET_URLS)]
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            rc = keeper.main(['--root', str(self.root), 'observe', '-'], environ={'AIWB_ENV': ENV},
                             stdin=io.BytesIO(json.dumps(events).encode()), stdout=raw)
        shown = out.getvalue() + err.getvalue() + raw.getvalue().decode()
        results = json.loads(out.getvalue())['results']
        self.assertEqual(rc, 0)
        self.assertEqual({r['code'] for r in results}, {'refused_secret'})
        self.assertEqual([r['i'] for r in results], list(range(len(SECRET_URLS))))        # only the code and the item number
        for u in SECRET_URLS:
            for part in self.parts(u):
                self.assertNotIn(part, shown)
        self.assertNotIn('example.org', shown)
        self.k.close()
        self.assertNothingOfUrlsOnDisk(SECRET_URLS)
        self.k = keeper.Keeper(self.root, ENV)

    def test_nothing_in_the_relay_answer_and_errors_table(self):
        raw = keeper.handle_line(self.k, True, json.dumps({'op': 'call', 'action': 'observe', 'args': {'events': [ev(1, 'read', SECRET_URLS[0])]}}).encode())
        text = json.dumps(raw) + json.dumps(self.k.status())
        self.assertNotIn('SECRETVALUE', text)
        self.assertNotIn('example.org', text)
        self.assertEqual(self.k.status()['errors']['refused_secret']['n'], 1)
        # resolve / obj_get never echo a URL either
        bad = keeper.handle_line(self.k, True, json.dumps({'op': 'call', 'action': 'resolve', 'args': {'url': SECRET_URLS[1]}}).encode())
        self.assertEqual(bad, {'ok': False, 'error': 'refused_secret'})

    def test_secret_in_any_part_refuses_the_whole_event_and_writes_nothing_first(self):
        # the page itself is clean, the redirect / canonical / title / purpose carries the secret: nothing of the event is written
        clean = 'https://example.org/clean'
        for i, obj in enumerate(({'url': clean, 'redirect': SECRET_URLS[0]}, {'url': clean, 'canonical': SECRET_URLS[3]},
                                 {'url': clean, 'title': 'my key sk-ABCDEFGH12345678'})):
            self.assertEqual(self.one(ev(10 + i, 'read', obj=obj))['code'], 'refused_secret')
        self.assertEqual(self.one(ev(20, 'use', clean, chat=CHAT, purpose='token=' + 'A1' * 20))['code'], 'refused_secret')
        self.assertEqual((self.count('objects'), self.count('events'), self.count('page_aliases')), (0, 0, 0))

    def test_secret_event_id_is_not_remembered(self):
        e = ev(5, 'read', SECRET_URLS[0])
        self.assertEqual(self.one(e)['code'], 'refused_secret')
        self.assertEqual(self.one(e)['code'], 'refused_secret')       # still refused, not event_conflict, nothing stored
        self.assertEqual(self.count('events'), 0)

    def test_clean_urls_are_not_false_positives(self):
        for i, u in enumerate(('https://example.org/', 'https://example.org/docs/page-1?id=42&page=2', 'https://example.org/a/b/c#/x',
                               'https://example.org/search?q=heat+pump&lang=en', 'https://example.org/?utm_source=news')):
            self.assertTrue(self.one(ev(40 + i, 'discover', u))['ok'], u)


class Identity(Base):
    def test_same_url_one_object_idempotent_repeat(self):
        e = ev(1, 'read', 'https://Example.org/page?utm_source=a', version={'fetched_utc': T0, 'sha256': SHA, 'repr': 'text'})
        a, b = self.one(e), self.one(e)
        self.assertEqual(a, b)
        c = self.one(ev(2, 'read', 'https://example.org:443/page'))
        self.assertEqual(c['addr'], a['addr'])
        self.assertEqual((self.count('objects'), self.count('events')), (1, 2))

    def test_scope_separates_pages(self):
        a = self.one(ev(1, obj={'url': 'https://example.org/x', 'scope': 'public'}))
        b = self.one(ev(2, obj={'url': 'https://example.org/x', 'scope': 'b' * 12}))
        c = self.one(ev(3, obj={'url': 'https://example.org/x'}))
        self.assertNotEqual(a['addr'], b['addr'])
        self.assertEqual(a['addr'], c['addr'])
        self.assertEqual(self.one(ev(4, obj={'url': 'https://example.org/x', 'scope': 'Public'}))['code'], 'bad_scope')
        self.assertEqual(self.one(ev(5, obj={'url': 'https://example.org/x', 'scope': 'me@example.org'}))['code'], 'bad_scope')

    def test_event_conflict(self):
        self.one(ev(1, 'read', 'https://example.org/a'))
        self.assertEqual(self.one(ev(1, 'read', 'https://example.org/b'))['code'], 'event_conflict')
        self.assertEqual(self.count('objects'), 1)

    def test_parallel_threads_one_object(self):
        out, errs = [], []

        def run(n):
            try:
                k = keeper.Keeper(self.root, ENV)
                out.append(k.store.observe([ev(10 + n, 'read', 'https://example.org/par?utm_source=%d' % n)], k.web.process)[0])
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

    def test_parallel_processes_same_event(self):
        with multiprocessing.get_context('spawn').Pool(3) as pool:
            res = pool.map(_worker, [(str(self.root), n) for n in range(6)])
        self.assertTrue(all(r['ok'] for r in res), res)
        self.assertEqual(len({r['addr'] for r in res}), 1)
        self.assertEqual((self.count('objects'), self.count('events')), (1, 1))

    def test_address_shape(self):
        a = self.one(ev(1))
        self.assertRegex(a['addr'], r'^aiwb://alice/web/page/[0-9A-HJKMNP-TV-Z]{26}$')
        self.assertEqual(self.one(ev(2, obj={'addr': 'aiwb://alice/files/file/' + '0' * 26}))['code'], 'bad_addr')
        self.assertEqual(self.one(ev(3, obj={'addr': 'aiwb://bob/web/page/' + '0' * 26}))['code'], 'bad_addr')

    def test_gone_is_not_a_web_thing(self):
        self.assertEqual(self.one(ev(1, gone=True))['code'], 'bad_object')


class Versions(Base):
    def test_representation_version_and_truncation_flag(self):
        a = self.one(ev(1, 'read', version={'fetched_utc': T0, 'sha256': SHA, 'repr': 'html', 'truncated': True, 'chars': 5000, 'etag': 'W/"1"', 'last_modified': 'Mon, 01 Dec 2026 10:00:00 GMT'}))
        self.assertEqual(a['version'], 'sha256:' + SHA)
        v = self.k.store.versions(a['addr'].rsplit('/', 1)[1])[0]
        data = json.loads(v['data'])
        self.assertEqual((data['repr'], data['truncated'], data['chars'], data['etag']), ('html', True, 5000, 'W/"1"'))
        self.assertNotIn('text', json.dumps(data))
        self.assertEqual(self.card(a)['versions'][0]['strength'], 'strong')

    def test_latest_fetch_is_current_late_older_does_not_roll_back(self):
        self.one(ev(1, 'read', version={'fetched_utc': '2026-12-02T10:00:00Z', 'sha256': 'b' * 64, 'repr': 'text'}))
        a = self.one(ev(2, 'read', version={'fetched_utc': '2026-12-01T10:00:00Z', 'sha256': SHA, 'repr': 'text'}, observed_utc='2026-12-05T00:00:00Z'))
        self.assertEqual({v['key'][:10]: v['current'] for v in self.card(a)['versions']}, {'sha256:bbb': True, 'sha256:aaa': False})

    def test_bad_versions(self):
        for v in ({'sha256': SHA}, {'fetched_utc': T0, 'sha256': 'zz'}, {'fetched_utc': T0, 'repr': 'pdf'}, {'fetched_utc': T0, 'truncated': 'yes'}):
            self.assertEqual(self.one(ev(abs(hash(json.dumps(v))) % 10**8, 'read', version=v))['code'], 'bad_version', v)

    def test_redirect_and_canonical_are_aliases_not_merges(self):
        a = self.one(ev(1, 'read', obj={'url': 'https://example.org/old', 'redirect': 'https://Example.org/new?utm_source=1', 'canonical': 'https://example.org/canon'}))
        rows = self.k.store.db.execute('SELECT kind, norm_url FROM page_aliases ORDER BY kind').fetchall()
        self.assertEqual([(r['kind'], r['norm_url']) for r in rows], [('canonical', 'https://example.org/canon'), ('redirect', 'https://example.org/new')])
        b = self.one(ev(2, 'read', 'https://example.org/new'))
        self.assertNotEqual(a['addr'], b['addr'])                      # an alias does not merge objects
        self.assertEqual(self.count('objects'), 2)
        self.one(ev(3, 'read', obj={'url': 'https://example.org/old', 'redirect': 'https://example.org/new'}))
        self.assertEqual(self.count('page_aliases'), 2)

    def test_title_and_tainted(self):
        a = self.one(ev(1, 'read', obj={'url': 'https://example.org/t', 'title': '  A   page \n title  '}))
        c = self.card(a)
        self.assertEqual((c['title'], c['tainted'], c['kind'], c['place']), ('A page title', True, 'web.page', 'https://example.org/t'))
        self.assertTrue(c['untrusted'])
        self.assertEqual(c['state'], 'live')
        long = self.one(ev(2, 'read', obj={'url': 'https://example.org/t2', 'title': 'x ' * 300}))
        self.assertEqual(len(self.card(long)['title']), 200 - 1)


class Links(Base):
    def test_use_links_and_pair_rule(self):
        a = self.one(ev(1, 'use', 'https://example.org/u', version={'fetched_utc': T0, 'sha256': SHA}, message=MSG, actor='agent', purpose='quoted for the report'))
        self.assertEqual(a['flags'], ['unverified_version'])
        link = self.k.obj_links({'addr': a['addr']})['links'][0]
        self.assertEqual((link['type'], link['base'], link['by'], link['state'], link['w'], link['rule'], link['to']),
                         ('web.used-in', 'related', 'agent', 'proposed', 0.5, 'web.use.v1', MSG))
        self.assertTrue(link['from'].endswith('@sha256:' + SHA))
        self.k.link_state({'id': link['id'], 'state': 'rejected'})
        self.assertEqual(self.one(ev(2, 'use', 'https://example.org/u', message=MSG))['link'], 'blocked')
        self.assertEqual(self.count('links'), 1)

    def test_agent_cannot_confirm_or_reject(self):
        self.assertNotIn('link_state', keeper.AGENT_ACTIONS)
        r = keeper.handle_line(self.k, True, json.dumps({'op': 'call', 'action': 'agent_link_state', 'args': {}}).encode())
        self.assertFalse(r['ok'])

    def test_agent_observe_is_a_claim(self):
        r = self.k.handle({'action': 'agent_observe', 'args': {'events': json.dumps([ev(1, 'use', chat=CHAT, actor='person')])}})
        row = self.k.store.db.execute('SELECT actor, via FROM events').fetchone()
        self.assertEqual((row['actor'], row['via']), ('agent', 'agent-claim'))
        self.assertTrue(r['results'][0]['ok'])

    def test_manifest_matches_agent_actions(self):
        m = json.loads((HERE.parent / 'module.json').read_text(encoding='utf-8'))
        self.assertEqual({a['op'] for a in m['provides']['actions']}, set(keeper.AGENT_ACTIONS))
        self.assertEqual(m['provides']['objects']['keeper'], 'home-relay')


class VersionedCard(Base):
    def test_card_of_a_versioned_address_names_the_version(self):
        a = self.one(ev(1, 'use', version={'fetched_utc': T0, 'sha256': SHA}, message=MSG))
        c = self.k.obj_get({'addr': a['addr'] + '@sha256:' + SHA})
        self.assertEqual((c['addr'], c['at_version']['current']), (a['addr'] + '@sha256:' + SHA, True))


class Relay(Base):
    def line(self, action, args, bound=True):
        return keeper.handle_line(self.k, bound, json.dumps({'op': 'call', 'action': action, 'args': args}).encode())

    def test_foreign_relay_env(self):  # п. 8.6
        self.assertFalse(keeper.is_bound({'AIWB_ENV': 'alice', 'HOME_RELAY_ENV': 'bob'}))
        for action in keeper.PAGE_ACTIONS:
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

    def test_all_six_actions(self):
        r = self.line('observe', {'events': [ev(1, 'use', 'https://example.org/six', version={'fetched_utc': T0, 'sha256': SHA}, message=MSG)]})
        addr = r['result']['results'][0]['addr']
        self.assertEqual(self.line('resolve', {'url': 'https://example.org/six?utm_x=1'})['result'], {'addr': addr, 'identity': 'stable'})
        self.assertEqual(self.line('resolve', {'url': 'https://example.org/none'})['result'], {'addr': None, 'identity': None})
        self.assertEqual(self.line('obj_get', {'addr': addr})['result']['level'], 4)
        self.assertEqual(len(self.line('obj_links', {'addr': MSG})['result']['links']), 1)
        self.assertEqual(len(self.line('obj_changes', {})['result']['links']), 1)
        self.assertEqual(self.line('status', {})['result']['objects'], 1)

    def test_internal_actions_refused(self):
        for action in ('forget', 'catalog_bind', 'close', 'store'):
            self.assertFalse(self.line(action, {})['ok'], action)


class CatalogBind(Base):
    def cand(self, name, evid, addr=MSG, kind='web'):
        return {'id': 1, 'kind': kind, 'name': name, 'evidence': [{'id': evid, 'eventId': 'e', 'addr': addr, 'quote': 'x'}]}

    def test_links_created_partial_skipped_repeat_without_duplicates(self):  # п. 8.7
        existing = self.one(ev(1, 'read', 'https://example.org/known', version={'fetched_utc': T0, 'sha256': SHA}))
        items = [self.cand('https://example.org/new', 'E1'), self.cand('https://example.org/known', 'E2'),
                 self.cand('https://example.org/…/x', 'E3'), self.cand('report.pdf', 'E4', kind='file')]
        r = self.k.web.catalog_bind(items, T0)
        self.assertEqual((r['candidates'], r['created'], r['known'], r['linked'], r['partial']), (3, 1, 1, 2, 1))
        self.assertEqual(self.count('objects'), 2)                         # the partial one made nothing
        new = self.k.web.resolve({'url': 'https://example.org/new'})
        link = self.k.obj_links({'addr': new['addr']})['links'][0]
        self.assertEqual((link['type'], link['base'], link['by'], link['state'], link['w'], link['to']),
                         ('web.mentioned-in', 'mentions', 'catalog', 'proposed', 0.5, MSG))
        self.assertEqual(self.card({'addr': new['addr']})['state'], 'unknown')      # nobody has read it
        self.assertEqual(self.card({'addr': new['addr']})['familiarity']['level'], 'discover')
        self.assertEqual(len(self.k.obj_links({'addr': existing['addr']})['links']), 1)    # a link to the page that was already there
        before = (self.count('events'), self.count('links'), self.count('objects'))
        again = self.k.web.catalog_bind(items, T0)
        self.assertEqual((self.count('events'), self.count('links'), self.count('objects')), before)
        self.assertEqual((again['linked'], again['replayed']), (0, 2))

    def test_deterministic_event_id_and_discover_only(self):
        self.k.web.catalog_bind([self.cand('https://example.org/d', 'EVID')], T0)
        want = hashlib.sha256('\x1f'.join(('catalog-bind', 'EVID', 'web')).encode()).hexdigest()[:32]
        row = self.k.store.db.execute('SELECT type, via, actor FROM events WHERE event_id=?', (want,)).fetchone()
        self.assertEqual((row['type'], row['via'], row['actor']), ('discover', 'catalog', 'tool'))

    def test_later_real_read_makes_the_page_live(self):
        self.k.web.catalog_bind([self.cand('https://example.org/d', 'E')], T0)
        a = self.one(ev(9, 'read', 'https://example.org/d', version={'fetched_utc': T0, 'sha256': SHA}))
        self.assertEqual(self.card(a)['state'], 'live')
        self.assertEqual(self.count('objects'), 1)

    def test_secret_in_candidate_name_is_refused_not_stored(self):
        r = self.k.web.catalog_bind([self.cand('https://example.org/x?token=SECRETVALUE', 'E9')], T0)
        self.assertEqual((r['refused'], self.count('objects'), self.count('events')), (1, 0, 0))

    def test_no_address_skipped(self):
        r = self.k.web.catalog_bind([{**self.cand('https://example.org/z', 'E'), 'evidence': [{'id': 'E', 'addr': None}]}], T0)
        self.assertEqual((r['no_addr'], r['linked']), (1, 0))


class Misc(Base):
    def test_forget_removes_everything_of_the_page(self):
        a = self.one(ev(1, 'use', obj={'url': 'https://example.org/f', 'redirect': 'https://example.org/f2'}, version={'fetched_utc': T0, 'sha256': SHA}, message=MSG))
        self.k.store.forget(a['addr'])
        for t in ('objects', 'locators', 'versions', 'events', 'page_aliases'):
            self.assertEqual(self.count(t), 0, t)
        feed = self.k.obj_changes({})['links']
        self.assertEqual([set(x) for x in feed], [{'id', 'deleted', 'seq'}])
        self.k.close()
        self.assertEqual(self.k.store.db and 0, 0) if False else None
        self.k = keeper.Keeper(self.root, ENV)
        self.assertNotIn(b'example.org/f', (self.root / 'cards.sqlite3').read_bytes())

    def test_limits(self):
        with self.assertRaises(cardstore.Refused):
            self.k.store.observe([ev(i + 1, url='https://example.org/%d' % i) for i in range(101)], self.k.web.process)
        small = keeper.Keeper(Path(self.tmp.name) / 'small', ENV, limits={'events': 2, 'objects': 5})
        self.addCleanup(small.close)
        r = small.store.observe([ev(i + 1, url='https://example.org/%d' % i) for i in range(3)], small.web.process)
        self.assertEqual([x.get('code') for x in r], [None, None, 'history_full'])

    def test_cli_resolve_and_status(self):
        out, buf = io.BytesIO(), io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = keeper.main(['--root', str(self.root), 'resolve', json.dumps({'url': 'https://example.org/q'})], environ={'AIWB_ENV': ENV}, stdout=out)
        self.assertEqual((rc, json.loads(buf.getvalue())), (0, {'addr': None, 'identity': None}))


class SameCopy(unittest.TestCase):
    def test_cardstore_is_byte_identical_in_both_modules(self):  # п. 8.9
        self.assertEqual((HERE / 'cardstore.py').read_bytes(), (HERE.parent.parent / 'files' / 'home' / 'cardstore.py').read_bytes())


if __name__ == '__main__':
    unittest.main()

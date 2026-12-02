import tempfile
import unittest
from datetime import datetime
from pathlib import Path

import deliver


class FakeSite:
    def __init__(self, found=None):
        self.found = found if found is not None else [
            {'id': 'devices', 'kind': 'core', 'title': 'CO push', 'ready': True, 'devices': 2},
            {'id': 'chatapp/say', 'kind': 'module', 'module': 'chatapp', 'title': 'Chat app', 'ready': False, 'note': 'turn it on'},
            {'id': 'speaker/out', 'kind': 'module', 'module': 'speaker', 'title': 'Speaker', 'ready': None},
        ]
        self.sent = []

    def channels(self, env):
        return self.found

    def notify(self, env, title, body, channels):
        self.sent.append((env, title, body, channels))
        return {'sent': 1 if 'devices' in channels else 0, 'modules': {c: True for c in channels if c != 'devices'}}


class DeliverTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.site = FakeSite()
        self.lines = ['Your turn (2): a; b', 'Drafts waiting (1): c']
        self.briefing = lambda accounts, lang: list(self.lines)

    def tearDown(self):
        self.temp.cleanup()

    def test_channels_suggests_only_ready(self):
        r = deliver.channels(self.site, 'me')
        self.assertEqual(r['suggested'], ['devices'])
        self.assertEqual(len(r['channels']), 3)

    def test_nothing_is_sent_before_a_choice(self):
        self.assertFalse(deliver.send(self.root, self.site, self.briefing)['sent'])
        self.assertFalse(deliver.tick(self.root, self.site, self.briefing, now=datetime(2026, 11, 21, 8, 0))['sent'])
        self.assertEqual(self.site.sent, [])

    def test_set_checks_channels_and_warns_not_ready(self):
        with self.assertRaises(ValueError):
            deliver.configure(self.root, self.site, 'me', chosen=['nope/x'])
        r = deliver.configure(self.root, self.site, 'me', chosen=['devices', 'chatapp/say'], at='07:15', lang='ru')
        self.assertEqual(r['config']['channels'], ['devices', 'chatapp/say'])
        self.assertTrue(r['config']['enabled'])
        self.assertEqual(len(r['warnings']), 1)
        self.assertIn('turn it on', r['warnings'][0])
        with self.assertRaises(ValueError):
            deliver.configure(self.root, self.site, 'me', at='7h')

    def test_send_goes_only_to_chosen_channels(self):
        deliver.configure(self.root, self.site, 'me', chosen=['speaker/out'], lang='ru')
        synced = []
        r = deliver.send(self.root, self.site, self.briefing, sync=synced.append)
        self.assertTrue(r['sent'])
        self.assertEqual(self.site.sent, [('me', 'Почта утром', '\n'.join(self.lines), ['speaker/out'])])
        self.assertEqual(synced, [])  # no accounts chosen: nothing synced

    def test_dry_run_sends_nothing(self):
        deliver.configure(self.root, self.site, 'me', chosen=['devices'], accounts=['a@example.org'])
        synced = []
        r = deliver.send(self.root, self.site, self.briefing, sync=synced.append, dry_run=True)
        self.assertFalse(r['sent'])
        self.assertEqual(synced, ['a@example.org'])
        self.assertEqual(self.site.sent, [])

    def test_failed_sync_still_briefs(self):
        deliver.configure(self.root, self.site, 'me', chosen=['devices'], accounts=['a@example.org'])

        def boom(account):
            raise OSError('imap down')
        r = deliver.send(self.root, self.site, self.briefing, sync=boom)
        self.assertTrue(r['sent'])
        self.assertIn('sync failed', r['synced'][0])

    def test_tick_once_a_day_in_window(self):
        deliver.configure(self.root, self.site, 'me', chosen=['devices'], at='07:30')
        tick = lambda h, m, d=21: deliver.tick(self.root, self.site, self.briefing, now=datetime(2026, 11, d, h, m))
        self.assertFalse(tick(7, 29)['sent'])
        self.assertTrue(tick(7, 40)['sent'])
        self.assertFalse(tick(8, 0)['sent'])
        self.assertFalse(tick(11, 0, 22)['sent'])  # PC woke up too late: skip the stale day
        self.assertTrue(tick(7, 31, 23)['sent'])
        self.assertEqual(len(self.site.sent), 2)

    def test_window_across_midnight(self):
        deliver.configure(self.root, self.site, 'me', chosen=['devices'], at='23:59')
        tick = lambda d, h, m: deliver.tick(self.root, self.site, self.briefing, now=datetime(2026, 11, d, h, m))
        self.assertFalse(tick(21, 23, 55)['sent'])
        self.assertTrue(tick(22, 0, 5)['sent'])
        self.assertFalse(tick(22, 0, 15)['sent'])
        self.assertTrue(tick(22, 23, 59)['sent'])

    def test_set_during_send_is_kept(self):
        deliver.configure(self.root, self.site, 'me', chosen=['devices'], accounts=['a@example.org'])
        off = lambda account: deliver.configure(self.root, self.site, 'me', off=True)
        self.assertTrue(deliver.send(self.root, self.site, self.briefing, sync=off)['sent'])
        self.assertFalse(deliver.load(self.root)['enabled'])

    def test_off_keeps_choice(self):
        deliver.configure(self.root, self.site, 'me', chosen=['devices'])
        cfg = deliver.configure(self.root, self.site, 'me', off=True)['config']
        self.assertEqual(cfg['channels'], ['devices'])
        self.assertFalse(cfg['enabled'])
        self.assertFalse(deliver.tick(self.root, self.site, self.briefing, now=datetime(2026, 11, 21, 7, 45))['sent'])

    def test_failed_device_push_is_retried(self):
        deliver.configure(self.root, self.site, 'me', chosen=['devices'], at='07:30')
        self.site.notify = lambda *a: {'sent': 0, 'failed': 1}
        tick = lambda m: deliver.tick(self.root, self.site, self.briefing, now=datetime(2026, 11, 21, 7, m))
        self.assertFalse(tick(40)['sent'])
        self.site.notify = lambda *a: {'sent': 1}
        self.assertTrue(tick(50)['sent'])

    def test_module_channel_not_ready_is_retried(self):
        deliver.configure(self.root, self.site, 'me', chosen=['chatapp/say'], at='07:30')
        self.site.notify = lambda *a: {'sent': 0, 'modules': {'chatapp/say': True}}
        tick = lambda m: deliver.tick(self.root, self.site, self.briefing, now=datetime(2026, 11, 21, 7, m))
        self.assertFalse(tick(40)['sent'])  # chatapp/say says ready False
        self.site.found[1]['ready'] = True
        self.assertTrue(tick(50)['sent'])

    def test_failed_module_hook_is_retried(self):
        deliver.configure(self.root, self.site, 'me', chosen=['speaker/out'], at='07:30')
        self.site.notify = lambda *a: {'sent': 0, 'modules': {'speaker/out': False}}
        self.assertFalse(deliver.tick(self.root, self.site, self.briefing, now=datetime(2026, 11, 21, 7, 40))['sent'])

    def test_set_without_env_keeps_the_recipient(self):
        deliver.configure(self.root, self.site, 'kid', chosen=['devices'])
        cfg = deliver.configure(self.root, self.site, deliver.load(self.root).get('env'), at='08:00')['config']
        self.assertEqual(cfg['env'], 'kid')

    def test_body_fits_a_push(self):
        lines = [f'line {i} ' + 'x' * 200 for i in range(6)]
        text = deliver.body(lines)
        self.assertLessEqual(len(text), deliver.BODY_MAX)
        self.assertTrue(text.startswith('line 0'))
        self.assertTrue(text.endswith('… +4'))
        self.assertEqual(deliver.body(['short']), 'short')


class WatchedSite(FakeSite):
    """FakeSite that also takes the watcher calls of the core."""

    def __init__(self, paused=False, down=False):
        super().__init__()
        self.paused, self.down, self.reports, self.state_calls = paused, down, [], []

    def watcher_state(self, env):
        self.state_calls.append(env)
        if self.down:
            raise OSError('site down')
        return {'ok': True, 'paused': self.paused}

    def watcher_report(self, env, status, summary, text='', next_utc=None):
        if self.down:
            raise OSError('site down')
        self.reports.append((env, status, summary, text, next_utc))
        return {'ok': True, 'paused': self.paused}


class WatcherTests(unittest.TestCase):
    """The delivery as a watcher of the core (SPEC section 3.6b item 7, module.json provides.watchers)."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.briefing = lambda accounts, lang: ['Your turn (2): a; b']
        self.at = datetime(2026, 11, 21, 7, 40)

    def tearDown(self):
        self.temp.cleanup()

    def run_tick(self, site, now=None):
        return deliver.watched_tick(self.root, site, self.briefing, now=now or self.at)

    def test_the_manifest_schedules_no_briefing(self):
        # 0.23.0: the briefing is no longer a scheduled service nor a watcher of the module (the morning summary is a project
        # schedule of the person); deliver tick stays for a scheduler of the person's own choice
        import json
        man = json.loads((Path(__file__).resolve().parents[1] / 'module.json').read_text(encoding='utf-8'))
        self.assertNotIn('watchers', man['provides'])
        self.assertNotIn('briefing', [s.get('id') for s in man['provides'].get('services', [])])
        self.assertEqual(deliver.TICK.total_seconds(), 600)
        self.assertEqual(deliver.WATCHER['module'], man['id'])

    def test_a_sent_briefing_is_reported_by_counters_only(self):
        site = WatchedSite()
        deliver.configure(self.root, site, 'me', chosen=['devices'])
        self.assertTrue(self.run_tick(site)['sent'])
        env, status, summary, text, nxt = site.reports[-1]
        self.assertEqual((env, status, summary, text), ('me', 'ok', 'Briefing sent to devices', 'Sent: 1 lines to devices'))
        self.assertRegex(nxt, r'^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$')

    def test_not_due_is_a_heartbeat_without_text(self):
        site = WatchedSite()
        deliver.configure(self.root, site, 'me', chosen=['devices'], at='09:00')
        self.assertFalse(self.run_tick(site, datetime(2026, 11, 21, 8, 0))['sent'])
        self.assertEqual(site.reports[-1][1:4], ('ok', 'Waiting for 09:00', ''))

    def test_delivery_off_says_so(self):
        site = WatchedSite()
        deliver.configure(self.root, site, 'me', chosen=['devices'], off=True)
        self.run_tick(site)
        self.assertEqual(site.reports[-1][1:3], ('ok', 'Delivery is off'))

    def test_a_briefing_nobody_took_is_a_warning(self):
        site = WatchedSite()
        deliver.configure(self.root, site, 'me', chosen=['chatapp/say'])
        site.notify = lambda *a: {'sent': 0, 'modules': {}}
        self.assertFalse(self.run_tick(site)['sent'])
        self.assertEqual(site.reports[-1][1], 'warn')
        self.assertIn('no chosen channel accepted', site.reports[-1][3])

    def test_a_crash_is_reported_and_still_raised(self):
        site = WatchedSite()
        deliver.configure(self.root, site, 'me', chosen=['devices'])

        def boom(accounts, lang):
            raise RuntimeError('imap down')
        with self.assertRaises(RuntimeError):
            deliver.watched_tick(self.root, site, boom, now=self.at)
        self.assertEqual(site.reports[-1][1:3], ('fail', 'RuntimeError'))
        self.assertNotIn('imap down', repr(site.reports))

    def test_nothing_of_the_mail_reaches_the_site(self):
        # the briefing lines are who wrote and about what; an exception text may hold an address or a path
        secret = ['Anna Verhoeven: Offer for Kerkstraat 12', 'bob@example.org wants the invoice', '/home/me/mail.db']
        site = WatchedSite()
        deliver.configure(self.root, site, 'me', chosen=['devices'], accounts=['me@example.org'])
        lines = secret + ['x' * 50]
        deliver.watched_tick(self.root, site, lambda a, lang: list(lines), sync=lambda acc: None, now=self.at)

        def boom(accounts, lang):
            raise OSError('cannot open /home/me/mail.db for me@example.org')
        deliver.configure(self.root, site, 'me', chosen=['devices'])
        cfg = deliver.load(self.root)
        cfg.pop('lastSent', None)
        deliver.save(self.root, cfg)
        with self.assertRaises(OSError):
            deliver.watched_tick(self.root, site, boom, now=self.at)
        sent = repr(site.reports) + repr(site.state_calls)
        for word in ('Anna', 'Verhoeven', 'Kerkstraat', 'bob@', 'invoice', 'mail.db', 'me@example.org', 'Users'):
            self.assertNotIn(word, sent)
        self.assertIn('Sent: 4 lines to devices; 1 account(s) synced', repr(site.reports))

    def test_a_missed_briefing_stays_yellow_until_made_up(self):
        site = WatchedSite()
        deliver.configure(self.root, site, 'me', chosen=['chatapp/say'])
        site.notify = lambda *a: {'sent': 0, 'modules': {}}
        self.run_tick(site)                                  # 07:40: nobody took it -> warn
        self.assertEqual(site.reports[-1][1], 'warn')
        self.run_tick(site, datetime(2026, 11, 21, 11, 0))    # past the window: not due, but still yellow
        self.assertEqual(site.reports[-1][1], 'warn')
        self.assertIn('2026-11-21', site.reports[-1][2])
        site.notify = lambda *a: {'sent': 1, 'modules': {'chatapp/say': True}}
        site.found[1]['ready'] = True
        self.assertTrue(self.run_tick(site, datetime(2026, 11, 22, 7, 40))['sent'])   # the next day goes out
        self.assertEqual(site.reports[-1][1], 'ok')
        self.run_tick(site, datetime(2026, 11, 22, 12, 0))
        self.assertEqual(site.reports[-1][1:3], ('ok', 'Waiting for 07:30'))

    def test_a_missed_day_is_reported_with_text_once(self):
        site = WatchedSite()
        deliver.configure(self.root, site, 'me', chosen=['chatapp/say'])
        site.notify = lambda *a: {'sent': 0, 'modules': {}}
        for h, m in ((7, 40), (7, 50), (8, 0), (11, 0), (12, 0)):   # retries in the window, then ticks past it
            self.run_tick(site, datetime(2026, 11, 21, h, m))
        warns = [r for r in site.reports if r[1] == 'warn']
        self.assertEqual(len(warns), 5)
        self.assertTrue(all(r[1] == 'warn' for r in site.reports))
        self.assertEqual([bool(r[3]) for r in warns], [True, False, False, False, False])   # one text for the day, then heartbeats

    def test_a_skipped_day_is_not_green(self):
        site = WatchedSite()
        deliver.configure(self.root, site, 'me', chosen=['devices'])
        self.assertTrue(self.run_tick(site)['sent'])         # the 21st went out
        self.run_tick(site, datetime(2026, 11, 22, 12, 0))   # the PC was off at 07:30 of the 22nd
        self.assertEqual(site.reports[-1][1], 'warn')
        self.assertIn('2026-11-22', site.reports[-1][2])
        self.assertTrue(self.run_tick(site, datetime(2026, 11, 23, 7, 40))['sent'])
        self.assertEqual(site.reports[-1][1], 'ok')

    def test_the_first_day_is_not_a_miss(self):
        site = WatchedSite()
        deliver.configure(self.root, site, 'me', chosen=['devices'])
        self.run_tick(site, datetime(2026, 11, 21, 12, 0))   # set up after the window of the day
        self.assertEqual(site.reports[-1][1:3], ('ok', 'Waiting for 07:30'))

    def test_the_site_is_asked_with_a_short_timeout(self):
        calls = []
        s = deliver.Site(url='https://x.example', key='k')
        s.call = lambda payload, timeout=None: calls.append((payload['op'], timeout)) or {}
        s.watcher_state('me')
        s.watcher_report('me', 'ok', 'x')
        self.assertEqual(calls, [('watcher_state', 5), ('watcher_report', 5)])

    def test_paused_does_nothing(self):
        site = WatchedSite(paused=True)
        deliver.configure(self.root, site, 'me', chosen=['devices'])
        r = self.run_tick(site)
        self.assertFalse(r['sent'])
        self.assertEqual((r['reason'], site.sent, site.reports), ('paused by the person', [], []))
        site.paused = False
        self.assertTrue(self.run_tick(site)['sent'])  # nothing was lost: the day is still due

    def test_a_silent_site_does_not_stop_the_briefing(self):
        site = WatchedSite(down=True)
        deliver.configure(self.root, site, 'me', chosen=['devices'])
        self.assertTrue(self.run_tick(site)['sent'])

    def test_no_env_means_no_watching(self):
        site = WatchedSite()
        self.assertFalse(self.run_tick(site)['sent'])
        self.assertEqual(site.reports, [])


if __name__ == '__main__':
    unittest.main()

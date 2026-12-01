import json
import tempfile
import unittest
from pathlib import Path

import gmailsync
import objlinks
import relay
from mailstore import Store
from test_gmailsync import FakeGmail
from test_mailstore import message

ENV = 'person-a'
CHAT, OTHER = 'CHAT-20261125100000-AB12', 'CHAT-20261125100000-CD34'


class ObjLinksTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.store = Store(self.root / 'store')
        cred = self.root / 'cred.json'
        cred.write_text(json.dumps({'client_id': 'c', 'client_secret': 's', 'refresh_token': 'r', 'account': 'me@example.org'}))
        api = FakeGmail()
        api.add('a1', message(subject='Heat pump', body='Offer', mid='<a1@x>').as_bytes(), labels=('INBOX',))
        api.add('a2', message(subject='Report', body='Weekly', mid='<a2@x>').as_bytes(), labels=('INBOX',))
        gmailsync.sync_gmail(self.store, gmailsync.TokenSource(cred, request=api), request=api)
        self.mail = relay.MailApi(self.store, 'me@example.org', env=ENV)
        threads = self.mail.list({'label': 'INBOX'})['threads']
        self.heat = next(t['thread'] for t in threads if t['subject'] == 'Heat pump')
        self.report = next(t['thread'] for t in threads if t['subject'] == 'Report')
        self.thread_addr = objlinks.thread_addr(ENV, 'me@example.org', self.heat)
        self.chat_addr = objlinks.chat_addr(ENV, CHAT)

    def tearDown(self):
        self.store.close()
        self.temp.cleanup()

    def ask(self, action, args=None, api=None):
        return relay.handle_line(api or self.mail, True, json.dumps({'op': 'call', 'action': action, 'args': args or {}}).encode())

    def rows(self):
        return [dict(r) for r in self.store.db.execute('SELECT * FROM obj_links ORDER BY change_seq')]

    def test_address_of_a_thread(self):
        self.assertRegex(self.thread_addr, r'^aiwb://person-a/concierge-mail/thread/[0-9a-f]{12}\.' + self.heat + '$')
        self.assertNotIn('example', self.thread_addr)
        self.assertEqual(objlinks.account_key('Me@Example.org '), objlinks.account_key('me@example.org'))
        self.assertNotEqual(objlinks.thread_addr(ENV, 'other@example.org', self.heat), self.thread_addr)

    def test_link_and_unlink_write_the_projection(self):
        self.ask('link', {'thread': self.heat, 'chat': CHAT, 'title': 'Heat', 'project': 'Home'})
        [r] = self.rows()
        self.assertEqual((r['from_addr'], r['to_addr'], r['type'], r['base'], r['by_who'], r['state'], r['rule'], r['deleted']),
                         (self.chat_addr, self.thread_addr, 'about', 'about', 'person:' + ENV, 'confirmed', objlinks.RULE, 0))
        self.assertRegex(r['id'], r'^lnk_[0-9A-Z]{26}$')
        # linking again (title refresh) changes nothing in the projection
        self.ask('link', {'thread': self.heat, 'chat': CHAT, 'title': 'Heat 2', 'project': 'Home'})
        self.assertEqual([(x['rev'], x['change_seq']) for x in self.rows()], [(1, 1)])
        got = self.ask('obj_links', {'addr': self.chat_addr})['result']
        self.assertEqual([(l['to'], l['dir'], l['state']) for l in got['links']], [(self.thread_addr, 'out', 'confirmed')])
        self.assertEqual(self.ask('obj_links', {'addr': self.thread_addr, 'dir': 'in'})['result']['links'][0]['from'], self.chat_addr)
        self.ask('unlink', {'thread': self.heat, 'chat': CHAT})
        [r] = self.rows()
        self.assertEqual((r['deleted'], r['rev'], r['change_seq']), (1, 2, 2))
        self.assertEqual(self.ask('obj_links', {'addr': self.chat_addr})['result']['links'], [])
        # set again: the same id comes back alive with a new change number
        self.ask('link', {'thread': self.heat, 'chat': CHAT, 'title': 'Heat', 'project': 'Home'})
        [r2] = self.rows()
        self.assertEqual((r2['id'], r2['deleted'], r2['change_seq']), (r['id'], 0, 3))

    def test_links_newest_first_live_and_paged(self):
        db = self.store.db
        for i in range(31):
            objlinks.linked(db, ENV, 'me@example.org', 't%02d' % i, CHAT, 'person:' + ENV)
        db.execute("UPDATE obj_links SET state='rejected' WHERE to_addr LIKE '%.t03'")   # the 4th oldest
        db.commit()
        page = objlinks.links(db, ENV, self.chat_addr, 'both', 30)
        self.assertEqual(len(page['links']), 30)
        self.assertTrue(page['more'])
        self.assertTrue(page['links'][0]['to'].endswith('.t30'))          # the newest comes first
        self.assertEqual(page['cursor'], page['links'][-1]['seq'])
        live = objlinks.links(db, ENV, self.chat_addr, 'both', 30, live=True)
        self.assertEqual(len(live['links']), 30)                          # rejected left out before the limit
        self.assertNotIn('rejected', {l['state'] for l in live['links']})
        self.assertFalse(live['more'])                                    # 30 live ones fit exactly
        self.assertTrue(objlinks.links(db, ENV, self.chat_addr, 'both', 29, live=True)['more'])
        rest = objlinks.links(db, ENV, self.chat_addr, 'both', 30, live=True, before=live['cursor'])
        self.assertEqual((len(rest['links']), rest['more']), (0, False))
        self.assertEqual(len(objlinks.links(db, ENV, self.chat_addr, 'both', 31, live=True)['links']), 30)
        full = objlinks.links(db, ENV, self.chat_addr, 'both', 31)
        self.assertEqual((len(full['links']), full['more']), (31, False))

    def test_changes_by_cursor_include_deletions_without_ends(self):
        self.ask('link', {'thread': self.heat, 'chat': CHAT, 'title': 'Heat', 'project': 'Home'})
        self.ask('link', {'thread': self.report, 'chat': CHAT, 'title': 'Heat', 'project': 'Home'})
        first = self.ask('obj_changes', {'limit': 1})['result']
        self.assertEqual((len(first['links']), first['cursor'], first['more']), (1, 1, True))
        rest = self.ask('obj_changes', {'since': first['cursor']})['result']
        self.assertEqual((len(rest['links']), rest['cursor'], rest['more']), (1, 2, False))
        self.ask('unlink', {'thread': self.heat, 'chat': CHAT})
        gone = self.ask('obj_changes', {'since': rest['cursor']})['result']
        self.assertEqual(gone['links'], [{'id': first['links'][0]['id'], 'deleted': True, 'seq': 3}])
        self.assertEqual(self.ask('obj_changes', {'since': 3})['result'], {'links': [], 'cursor': 3, 'more': False})

    def test_agent_link_is_proposed_until_the_person_links(self):
        agent = relay.MailApi(self.store, 'me@example.org', env=ENV, by='agent:JOB-1')
        agent.link({'thread': self.heat, 'chat': CHAT, 'title': 'Heat', 'project': 'Home'})
        [r] = self.rows()
        self.assertEqual((r['by_who'], r['state']), ('agent:JOB-1', 'proposed'))
        self.ask('link', {'thread': self.heat, 'chat': CHAT, 'title': 'Heat', 'project': 'Home'})
        [r] = self.rows()
        self.assertEqual((r['by_who'], r['state'], r['rev']), ('person:' + ENV, 'confirmed', 2))
        # a later agent link does not undo the person's confirmation
        agent.link({'thread': self.heat, 'chat': CHAT, 'title': 'Heat', 'project': 'Home'})
        self.assertEqual(self.rows()[0]['state'], 'confirmed')

    def test_migration_is_repeatable_and_reconciles(self):
        db = self.store.db
        # chat_links of 0.12-0.19 written without a projection (no environment then)
        plain = relay.MailApi(self.store, 'me@example.org', env='')
        plain.link({'thread': self.heat, 'chat': CHAT, 'title': 'Heat', 'project': 'Home'})
        plain.link({'thread': self.report, 'chat': OTHER, 'title': 'Other', 'project': 'Home'})
        self.assertEqual(self.rows(), [])
        got = objlinks.migrate(db, ENV, 'me@example.org')
        self.assertEqual((got['inserted'], got['deleted'], got['same']), (2, 0, 0))
        self.assertEqual({(r['by_who'], r['state']) for r in self.rows()}, {('module:concierge-mail', 'confirmed')})
        again = objlinks.migrate(db, ENV, 'me@example.org')
        self.assertEqual((again['inserted'], again['deleted'], again['same']), (0, 0, 2))
        self.assertEqual(max(r['change_seq'] for r in self.rows()), 2)
        # a row removed from chat_links behind its back is marked deleted; other accounts are not touched
        db.execute('DELETE FROM chat_links WHERE chat_id=?', (OTHER,))
        db.commit()
        foreign = objlinks.thread_addr(ENV, 'other@example.org', 'ffff')
        db.execute("INSERT INTO obj_links VALUES('lnk_0000000000000000000000000X',?,?,'about','about','module:concierge-mail',?,"
                   "'confirmed',1,0,'t',9,'t')", (self.chat_addr, foreign, objlinks.RULE))
        db.commit()
        third = objlinks.migrate(db, ENV, 'me@example.org')
        self.assertEqual((third['inserted'], third['deleted'], third['same']), (0, 1, 1))
        self.assertEqual(db.execute('SELECT deleted FROM obj_links WHERE to_addr=?', (foreign,)).fetchone()[0], 0)
        self.assertEqual(objlinks.migrate(db, '', 'me@example.org'), {'ok': False, 'error': 'no_env'})

    def test_migration_leaves_links_of_other_rules(self):
        db = self.store.db
        db.execute("INSERT INTO obj_links VALUES('lnk_0000000000000000000000000Y',?,?,'about','about','person:person-a','other.rule',"
                   "'confirmed',1,0,'t',1,'t')", (self.chat_addr, self.thread_addr))
        db.commit()
        self.ask('link', {'thread': self.heat, 'chat': CHAT, 'title': 'Heat', 'project': 'Home'})
        self.ask('unlink', {'thread': self.heat, 'chat': CHAT})
        objlinks.migrate(db, ENV, 'me@example.org')
        [r] = self.rows()
        self.assertEqual((r['rule'], r['deleted'], r['rev']), ('other.rule', 0, 1))
        # a deleted link of another rule is not brought back either (Codex review F16a-3)
        db.execute("UPDATE obj_links SET deleted=1")
        db.commit()
        self.ask('link', {'thread': self.heat, 'chat': CHAT, 'title': 'Heat', 'project': 'Home'})
        self.assertEqual(objlinks.migrate(db, ENV, 'me@example.org')['foreign'], 1)
        [r] = self.rows()
        self.assertEqual((r['rule'], r['deleted'], r['rev'], r['by_who']), ('other.rule', 1, 1, 'person:person-a'))

    def test_bad_addresses_and_no_env_are_refused(self):
        for bad in ('aiwb://other/co/chat/' + CHAT, 'aiwb://person-a/co/chat/CHAT-1', "aiwb://person-a/co/chat/' OR 1=1",
                    'aiwb://person-a/concierge-mail/thread/abc.' + self.heat, 'https://example.org/', ''):
            self.assertFalse(self.ask('obj_links', {'addr': bad})['ok'], bad)
        self.assertFalse(self.ask('obj_links', {'addr': self.chat_addr, 'dir': 'up'})['ok'])
        none = relay.MailApi(self.store, 'me@example.org', env='')
        self.assertFalse(self.ask('obj_links', {'addr': self.chat_addr}, api=none)['ok'])
        self.assertFalse(self.ask('obj_changes', {}, api=none)['ok'])
        # without an environment link/unlink still work (chat_links is the source of truth), no projection
        none.link({'thread': self.heat, 'chat': CHAT, 'title': 'Heat', 'project': 'Home'})
        self.assertEqual(self.rows(), [])

    def test_failed_link_leaves_nothing(self):
        for i in range(relay.CHATS_PER_THREAD):
            self.ask('link', {'thread': self.heat, 'chat': f'CHAT-20261125100000-A{i:03d}', 'title': 't', 'project': 'Home'})
        n = len(self.rows())
        self.assertFalse(self.ask('link', {'thread': self.heat, 'chat': CHAT, 'title': 't', 'project': 'Home'})['ok'])
        self.assertFalse(self.store.db.in_transaction)
        self.assertEqual(len(self.rows()), n)

    def test_env_of(self):
        self.assertEqual(objlinks.env_of({'AIWB_ENV': 'person-a'}), 'person-a')
        for bad in ('', 'Upper', 'a/b', '-x', 'a' * 41):
            self.assertEqual(objlinks.env_of({'AIWB_ENV': bad}), '')


if __name__ == '__main__':
    unittest.main()

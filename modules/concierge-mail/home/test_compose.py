import base64
import hashlib
import json
import sqlite3
import tempfile
import threading
import unittest
import urllib.parse
from email import policy
from email.message import EmailMessage
from email.parser import BytesParser
from pathlib import Path
from unittest import mock

import compose
import gmailsync
import relay
from mailstore import Store
from test_gmailsync import FakeGmail


class FakeWrite:
    """Gmail write calls: drafts, send, thread modify/trash, sendAs."""

    def __init__(self):
        self.drafts, self.sent, self.calls, self.n = {}, [], [], 0
        self.fail_send, self.send_calls = None, 0

    def mid(self, did):  # Gmail gives a draft a new message id on every change
        return 'm' + did.replace(':', '') + hashlib.md5(self.drafts[did].get('raw', '').encode()).hexdigest()[:6]

    def __call__(self, method, url, headers, body=None):
        assert headers['Authorization'] == 'Bearer tok'
        path = urllib.parse.urlparse(url).path.split('/users/me/')[1]
        assert ':' not in path, path  # a draft id like s:123 goes into the path percent-encoded
        path = urllib.parse.unquote(path)
        data = json.loads(body) if body else None
        self.calls.append((method, path, data))
        if path == 'settings/sendAs':
            return 200, {'sendAs': [{'sendAsEmail': 'me@example.org', 'displayName': 'Me Person',
                                     'signature': '<div>Me<br><a href="https://me.example">me.example</a></div>'}]}
        if path == 'drafts' and method == 'POST':
            self.n += 1
            did = 'd%d' % self.n
            self.drafts[did] = data['message']
            return 200, {'id': did, 'message': {'id': self.mid(did), 'threadId': data['message'].get('threadId', 't' + did)}}
        if path.startswith('drafts/') and method == 'PUT':
            did = path.split('/')[1]
            if did not in self.drafts:
                return 404, {}
            self.drafts[did] = data['message']
            return 200, {'id': did, 'message': {'id': self.mid(did), 'threadId': data['message'].get('threadId', 't' + did)}}
        if path.startswith('drafts/') and method == 'DELETE':
            self.drafts.pop(path.split('/')[1], None)
            return 204, {}
        if path == 'drafts/send':
            self.send_calls += 1
            if self.fail_send == 'lost':  # sent, but the answer never came
                self.sent.append(self.drafts.pop(data['id']))
                raise TimeoutError('read timed out')
            if self.fail_send:
                return self.fail_send, {}
            self.sent.append(self.drafts.pop(data['id']))
            return 200, {'id': 'sent1', 'threadId': 't'}
        if path.startswith('messages/') and method == 'GET':
            return 200, {'id': path.split('/')[1], 'threadId': 't', 'raw': self.sent[-1]['raw'],
                         'labelIds': ['SENT'], 'internalDate': '1000000'}
        if path == 'messages' and method == 'GET':
            q = urllib.parse.parse_qs(urllib.parse.urlparse(url).query)['q'][0]
            mid = '<' + q.split('rfc822msgid:')[1] + '>'
            hits = [m for m in self.sent if raw_of(m)['Message-ID'] == mid]
            return 200, ({'messages': [{'id': 'x', 'threadId': 't'}]} if hits else {})
        if path.startswith('threads/'):
            return 200, {}
        if path.startswith('drafts/') and method == 'GET':
            did = path.split('/')[1]
            if did not in self.drafts:
                return 404, {}
            m = self.drafts[did]
            return 200, {'id': did, 'message': {'id': self.mid(did), 'threadId': m.get('threadId', 't' + did), 'raw': m.get('raw', ''),
                                                'snippet': 'snip &amp; more', 'internalDate': '5',
                                                'payload': {'headers': [{'name': 'Subject', 'value': 'S ' + did}]}}}
        if path.startswith('drafts'):
            return 200, {'drafts': [{'id': k, 'message': {'id': self.mid(k)}} for k in self.drafts]}
        return 400, {}


def raw_of(draft):
    return BytesParser(policy=policy.default).parsebytes(base64.urlsafe_b64decode(draft['raw']))


class ComposeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.store = Store(self.root / 'store')
        cred = self.root / 'cred.json'
        cred.write_text(json.dumps({'client_id': 'c', 'client_secret': 's', 'refresh_token': 'r', 'account': 'me@example.org'}))
        self.api = api = FakeGmail()
        self.cred = cred
        m = EmailMessage()
        m['From'], m['To'], m['Cc'] = 'Alice <alice@example.org>', 'me@example.org, bob@example.org', 'carol@example.org'
        m['Subject'], m['Message-ID'], m['References'] = 'Pump offer', '<a1@x>', '<a0@x>'
        m.set_content('Can you check the pump?\nThanks')
        m.add_attachment(b'%PDF-1.4 tiny', maintype='application', subtype='pdf', filename='offer.pdf')
        api.add('a1', m.as_bytes(), labels=('INBOX', 'UNREAD'))
        gmailsync.sync_gmail(self.store, gmailsync.TokenSource(cred, request=api), request=api)
        self.now = [1000.0]
        self.write = FakeWrite()
        self.c = compose.Composer(self.store, 'me@example.org', token=lambda: 'tok', request=self.write,
                                  clock=lambda: self.now[0], sleep=lambda s: None)

    def tearDown(self):
        self.store.close()
        self.temp.cleanup()

    def prepare_filing(self):
        patch = mock.patch.dict('os.environ', {'AIWB_ENV': 'test'})
        patch.start()
        self.addCleanup(patch.stop)
        relay.MailApi(self.store, 'me@example.org')
        return {'chat': 'CHAT-20260101000000-TEST', 'project': 'project-a', 'title': 'A chat'}

    def queue_filing(self, context):
        draft = self.c.handle('compose_start', {'kind': 'new'})
        self.c.handle('compose_send', {'key': draft['key'], 'fields': {**draft['fields'], 'to': 'a@example.org'},
                                       'chat_context': context})
        return draft['key']

    def test_sent_thread_filed_with_project_confirmed_and_no_duplicate(self):
        context = self.prepare_filing()
        key = self.queue_filing(context)
        self.c.link_sent(self.store.db)
        self.assertEqual(self.store.db.execute('SELECT count(*) FROM chat_links').fetchone()[0], 0)
        self.now[0] += 11
        self.c.send_due(self.store.db)
        # A fresh Composer and connection stand in for closing the card / restarting the handler.
        other = sqlite3.connect(self.store.root / 'mail.sqlite3')
        other.row_factory = sqlite3.Row
        try:
            self.c.link_sent(other)
            self.c.link_sent(other)
        finally:
            other.close()
        row = self.store.db.execute('SELECT * FROM chat_links').fetchone()
        self.assertEqual((row['thread_id'], row['chat_id'], row['project_id']), ('t', context['chat'], 'project-a'))
        self.assertEqual(self.store.db.execute('SELECT count(*) FROM chat_links').fetchone()[0], 1)
        obj = self.store.db.execute('SELECT * FROM obj_links').fetchone()
        self.assertEqual((obj['by_who'], obj['state']), ('person:test', 'confirmed'))
        self.assertEqual(self.write.send_calls, 1)
        threads = relay.MailApi(self.store, 'me@example.org').chat_threads({'chat': context['chat']})
        self.assertEqual([x['thread'] for x in threads['threads']], ['t'])

    def test_filing_retries_without_resending_and_card_reports_pending(self):
        context = self.prepare_filing()
        key = self.queue_filing(context)
        did = self.store.db.execute('SELECT draft_id FROM outbox WHERE key=?', (key,)).fetchone()[0]
        self.now[0] += 11
        self.c.send_due(self.store.db)
        with mock.patch.object(relay, 'store_link', side_effect=sqlite3.OperationalError('busy')):
            self.c.link_sent(self.store.db)
        self.assertEqual(self.c.card({'draft': did})['filing'], 'pending')
        self.c.send_due(self.store.db)
        self.c.link_sent(self.store.db)
        self.assertEqual(self.c.card({'draft': did})['filing'], 'linked')
        self.assertEqual(self.write.send_calls, 1)

    def test_cancelled_and_failed_sends_never_link(self):
        context = self.prepare_filing()
        key = self.queue_filing(context)
        self.c.unsend({'key': key})
        self.now[0] += 11
        self.c.send_due(self.store.db)
        self.c.link_sent(self.store.db)
        self.assertEqual(self.store.db.execute('SELECT count(*) FROM chat_links').fetchone()[0], 0)
        self.queue_filing(context)
        self.write.fail_send = 400
        self.now[0] += 11
        self.c.send_due(self.store.db)
        self.c.link_sent(self.store.db)
        self.assertEqual(self.store.db.execute('SELECT count(*) FROM chat_links').fetchone()[0], 0)

    def test_uncertain_send_links_only_after_provider_reconciliation(self):
        context = self.prepare_filing()
        self.queue_filing(context)
        self.write.fail_send = 'lost'
        self.now[0] += 11
        self.c.send_due(self.store.db)
        self.c.link_sent(self.store.db)
        self.assertEqual(self.store.db.execute('SELECT count(*) FROM chat_links').fetchone()[0], 0)
        self.now[0] += compose.RECONCILE + 1
        self.c.reconcile(self.store.db)
        self.c.link_sent(self.store.db)
        self.assertEqual(self.store.db.execute('SELECT thread_id FROM chat_links').fetchone()[0], 't')
        self.assertEqual(self.write.send_calls, 1)

    def test_manual_sent_confirmation_uses_final_provider_thread(self):
        context = self.prepare_filing()
        key = self.queue_filing(context)
        self.write.fail_send = 'lost'
        self.now[0] += 11
        self.c.send_due(self.store.db)
        self.now[0] += compose.GRACE + 1
        self.c.resolve({'key': key, 'sent': True})
        self.c.link_sent(self.store.db)
        self.assertEqual(self.store.db.execute('SELECT thread_id FROM chat_links').fetchone()[0], 't')

    def test_invalid_filing_context_refused_before_any_draft_write(self):
        self.prepare_filing()
        for context in ({}, {'chat': '../bad', 'project': 'p'}, {'chat': 'CHAT-20260101000000-TEST', 'project': '../bad'}, []):
            with self.assertRaisesRegex(ValueError, 'bad chat context'):
                self.c.send({'key': 'abc', 'fields': {'to': 'a@example.org'}, 'chat_context': context})
        self.assertEqual(self.write.calls, [])

    def test_filing_does_not_read_another_accounts_pending_rows(self):
        context = self.prepare_filing()
        key = self.queue_filing(context)
        self.now[0] += 11
        self.c.send_due(self.store.db)
        with self.store.db:
            self.store.db.execute('UPDATE outbox SET account=? WHERE key=?', ('other@example.org', key))
        self.c.link_sent(self.store.db)
        self.assertEqual(self.store.db.execute('SELECT count(*) FROM chat_links').fetchone()[0], 0)

    def test_outbox_chat_filter_recovers_only_linked_replies_and_forwards(self):
        relay.ensure_links(self.store.db)
        self.store.db.execute('INSERT INTO chat_links(account,thread_id,chat_id,chat_title,project_id) VALUES(?,?,?,?,?)',
                              ('me@example.org', 'ta1', 'chat-a', 'Test', 'test'))
        self.store.db.execute('INSERT INTO chat_links(account,thread_id,chat_id,chat_title,project_id) VALUES(?,?,?,?,?)',
                              ('other@example.org', 'ta1', 'other-account', 'Test', 'test'))
        self.store.db.commit()
        keys = []
        for kind in ('reply', 'forward', 'new'):
            d = self.c.handle('compose_start', {'kind': kind, **({'of': 'a1'} if kind != 'new' else {})})
            self.c.handle('compose_send', {'key': d['key'], 'fields': {**d['fields'], 'to': 'test@example.org'},
                                          'pending': d.get('pending', [])})
            keys.append(d['key'])
        self.assertEqual({i['key'] for i in self.c.outbox({'chat': 'chat-a'})['items']}, set(keys[:2]))
        self.assertEqual(len(self.c.outbox({})['items']), 3)
        self.assertEqual(self.c.outbox({'chat': 'other-chat'})['items'], [])
        self.assertEqual(self.c.outbox({'chat': 'other-account'})['items'], [])
        for bad in ('', None, '../chat-a'):
            with self.assertRaises(ValueError):
                self.c.outbox({'chat': bad})
        self.store.db.execute('DROP TABLE chat_links')
        self.assertEqual(self.c.outbox({'chat': 'chat-a'})['items'], [])

    def test_reply_all_builds_threaded_draft_with_signature_and_quote(self):
        start = self.c.handle('compose_start', {'kind': 'replyall', 'of': 'a1'})
        f = start['fields']
        self.assertEqual(f['subject'], 'Re: Pump offer')
        self.assertEqual(f['to'], 'Alice <alice@example.org>')
        self.assertEqual(f['cc'], 'bob@example.org, carol@example.org')  # never the account itself
        out = self.c.handle('compose_save', {'key': start['key'], 'fields': {**f, 'text': 'Checked: OK https://x.example/a'}})
        self.assertEqual(out['draft'], 'd1')
        draft = self.write.drafts['d1']
        self.assertEqual(draft['threadId'], 'ta1')
        mail = raw_of(draft)
        self.assertEqual(mail['In-Reply-To'], '<a1@x>')
        stored = self.store.db.execute('SELECT mid FROM compose WHERE key=?', (start['key'],)).fetchone()[0]
        self.assertEqual(stored, mail['Message-ID'])  # the reply's own id, never the original's
        self.assertNotEqual(stored, '<a1@x>')
        self.assertEqual(mail['References'], '<a0@x> <a1@x>')
        self.assertEqual(mail['From'], 'Me Person <me@example.org>')
        text = mail.get_body(('plain',)).get_content()
        self.assertIn('Checked: OK', text)
        self.assertIn('> Can you check the pump?', text)
        html = mail.get_body(('html',)).get_content()
        self.assertIn('<a href="https://x.example/a">', html)
        self.assertIn('https://me.example', html)  # the Gmail signature keeps its link

    def test_forward_keeps_attachments_and_upload_adds_one(self):
        start = self.c.handle('compose_start', {'kind': 'forward', 'of': 'a1'})
        self.assertEqual(start['fields']['subject'], 'Fwd: Pump offer')
        self.assertEqual(start['fields']['to'], '')
        key = start['key']
        self.c.handle('compose_save', {'key': key, 'fields': {**start['fields'], 'to': 'dan@example.org'}, 'pending': start['pending']})
        up = 'ab' * 8
        part1 = self.c.handle('compose_upload', {'key': key, 'upload': up, 'name': 'a/b.txt', 'type': 'text/plain', 'offset': 0,
                                                 'data': base64.b64encode(b'hello ').decode()})
        self.assertEqual(part1['received'], 6)
        with self.assertRaises(ValueError):
            self.c.handle('compose_upload', {'key': key, 'upload': up, 'offset': 0, 'data': base64.b64encode(b'x').decode()})
        done = self.c.handle('compose_upload', {'key': key, 'upload': up, 'offset': 6, 'last': True,
                                                'data': base64.b64encode(b'world').decode()})
        self.assertEqual([a['name'] for a in done['attachments']], ['offer.pdf', 'a_b.txt'])
        mail = raw_of(self.write.drafts['d1'])
        names = sorted(p.get_filename() for p in mail.iter_attachments())
        self.assertEqual(names, ['a_b.txt', 'offer.pdf'])
        self.assertIn('Forwarded message', mail.get_body(('plain',)).get_content())
        sha = next(a['sha'] for a in done['attachments'] if a['name'] == 'a_b.txt')
        after = self.c.handle('compose_detach', {'key': key, 'sha': sha})
        self.assertEqual([a['name'] for a in after['attachments']], ['offer.pdf'])

    def test_send_waits_for_undo_then_sends_once(self):
        start = self.c.handle('compose_start', {'kind': 'new'})
        key = start['key']
        with self.assertRaises(ValueError):
            self.c.handle('compose_send', {'key': key, 'fields': {'kind': 'new', 'subject': 'x', 'text': 'y'}})  # no recipients
        q = self.c.handle('compose_send', {'key': key, 'fields': {'kind': 'new', 'to': 'dan@example.org', 'subject': 'Hi', 'text': 'Yo'}})
        self.assertEqual((q['state'], q['undo']), ('wait', 10))
        with self.assertRaises(ValueError):
            self.c.handle('compose_save', {'key': key, 'fields': {'text': 'changed'}})
        self.c.send_due(self.store.db)
        self.assertEqual(self.write.sent, [])  # not yet due
        self.now[0] += 11
        self.c.send_due(self.store.db)
        self.c.send_due(self.store.db)
        self.assertEqual(len(self.write.sent), 1)
        self.assertEqual(self.c.handle('compose_unsend', {'key': key})['cancelled'], False)
        self.assertEqual(self.c.handle('compose_outbox', {})['items'][0]['state'], 'sent')

    def test_unsend_in_time_keeps_the_draft(self):
        key = self.c.handle('compose_start', {'kind': 'new'})['key']
        self.c.handle('compose_send', {'key': key, 'fields': {'kind': 'new', 'to': 'dan@example.org', 'subject': 'Hi', 'text': 'Yo'}})
        self.assertTrue(self.c.handle('compose_unsend', {'key': key})['cancelled'])
        self.now[0] += 60
        self.c.send_due(self.store.db)
        self.assertEqual(self.write.sent, [])
        self.assertIn('d1', self.write.drafts)
        self.assertEqual([d['key'] for d in self.c.handle('compose_drafts', {})['drafts']], [key])
        # sending again after a cancel works
        self.c.handle('compose_send', {'key': key})
        self.now[0] += 11
        self.c.send_due(self.store.db)
        self.assertEqual(len(self.write.sent), 1)

    def test_failed_send_is_reported_and_draft_stays(self):
        self.write.fail_send = 400
        key = self.c.handle('compose_start', {'kind': 'new'})['key']
        self.c.handle('compose_send', {'key': key, 'fields': {'kind': 'new', 'to': 'dan@example.org', 'subject': 'Hi', 'text': 'Yo'}})
        self.now[0] += 11
        self.c.send_due(self.store.db)
        item = self.c.handle('compose_outbox', {})['items'][0]
        self.assertEqual(item['state'], 'failed')
        self.assertIn('d1', self.write.drafts)

    def queue(self):
        key = self.c.handle('compose_start', {'kind': 'new'})['key']
        self.c.handle('compose_send', {'key': key, 'fields': {'kind': 'new', 'to': 'dan@example.org', 'subject': 'Hi', 'text': 'Yo'}})
        return key

    def test_lost_answer_is_never_sent_twice(self):
        self.write.fail_send = 'lost'
        key = self.queue()
        self.now[0] += 11
        self.c.send_due(self.store.db)
        self.assertEqual(self.c.handle('compose_outbox', {})['items'][0]['state'], 'unknown')
        with self.assertRaises(ValueError):  # no new Send / save while the outcome is unknown
            self.c.handle('compose_send', {'key': key, 'fields': {'text': 'again'}})
        self.now[0] += compose.RECONCILE + 1
        self.c.reconcile(self.store.db)
        self.assertEqual(self.c.handle('compose_outbox', {})['items'][0]['state'], 'sent')
        self.assertEqual((self.write.send_calls, len(self.write.sent)), (1, 1))

    def test_5xx_then_draft_still_there_allows_sending_again(self):
        self.write.fail_send = 503
        key = self.queue()
        self.now[0] += 11
        self.c.send_due(self.store.db)
        self.assertEqual(self.write.send_calls, 1)  # a 5xx of a send is not retried
        self.now[0] += compose.RECONCILE + 1
        self.c.reconcile(self.store.db)
        self.assertEqual(self.c.handle('compose_outbox', {})['items'][0]['state'], 'unknown')  # not in Sent yet, within the grace
        with self.assertRaises(ValueError):  # too early to ask the person
            self.c.handle('compose_resolve', {'key': key, 'sent': False})
        self.now[0] += compose.GRACE
        self.c.reconcile(self.store.db)
        item = self.c.handle('compose_outbox', {})['items'][0]
        self.assertEqual((item['state'], item['ask']), ('unknown', True))  # time alone never settles it
        self.assertEqual(self.c.handle('compose_resolve', {'key': key, 'sent': False})['state'], 'failed')
        self.write.fail_send = None
        self.c.handle('compose_send', {'key': key})
        self.now[0] += 11
        self.c.send_due(self.store.db)
        self.assertEqual(len(self.write.sent), 1)

    def test_restart_mid_send_is_reconciled_not_resent(self):
        key = self.queue()
        self.store.db.execute("UPDATE outbox SET state='sending' WHERE key=?", (key,))
        self.store.db.commit()
        stop = threading.Event()
        stop.set()
        self.c.run_sender(self.store.root / 'mail.sqlite3', stop)
        self.assertEqual(self.store.db.execute('SELECT state FROM outbox WHERE key=?', (key,)).fetchone()[0], 'unknown')
        self.assertEqual(self.write.send_calls, 0)

    def test_cancel_and_send_again_restarts_the_undo_window(self):
        key = self.queue()
        self.now[0] += 11
        due_rows = self.store.db.execute("SELECT key FROM outbox WHERE state='wait'").fetchall()
        self.assertEqual(len(due_rows), 1)
        self.c.handle('compose_unsend', {'key': key})
        self.c.handle('compose_send', {'key': key})  # a new 10 s window from now
        self.c.send_due(self.store.db)
        self.assertEqual(self.write.send_calls, 0)

    def test_draft_written_elsewhere_keeps_its_html_until_the_text_changes(self):
        d = EmailMessage()
        d['From'], d['To'], d['Subject'], d['Message-ID'] = 'me@example.org', 'eve@example.org', 'Plan', '<dx@x>'
        d.set_content('See the plan')
        d.add_alternative('<p>See <a href="https://plan.example/p">the plan</a></p>', subtype='html')
        d.add_attachment(b'GIF89a...', maintype='image', subtype='gif', filename='p.gif')
        inner = EmailMessage(); inner['Subject'] = 'Inner'; inner.set_content('inner body')
        d.add_attachment(inner, filename='inner.eml')
        self.write.drafts['dx'] = {'raw': base64.urlsafe_b64encode(d.as_bytes()).decode()}
        listed = self.c.handle('compose_gmail_drafts', {})['drafts']
        self.assertEqual([(x['draft'], x['subject'], x['snippet'], x['key']) for x in listed], [('dx', 'S dx', 'snip & more', '')])
        opened = self.c.handle('compose_open', {'draft': 'dx'})
        self.assertNotIn('base', opened['fields'])  # the original stays on the home server
        self.assertEqual((opened['fields']['to'], opened['fields']['text'].strip()), ('eve@example.org', 'See the plan'))
        self.assertEqual([a['name'] for a in opened['attachments']], ['p.gif', 'inner.eml'])
        self.assertTrue(all(a['size'] > 0 for a in opened['attachments']))
        key = opened['key']
        self.assertEqual(self.c.handle('compose_open', {'draft': 'dx'})['key'], key)
        self.c.handle('compose_save', {'key': key, 'fields': {**opened['fields'], 'to': 'eve@example.org, dan@example.org'}})
        mail = raw_of(self.write.drafts['dx'])
        self.assertIn('href="https://plan.example/p"', mail.get_body(('html',)).get_content())
        self.assertEqual(mail['To'], 'eve@example.org, dan@example.org')
        self.assertNotEqual(mail['Message-ID'], '<dx@x>')
        self.c.handle('compose_save', {'key': key, 'fields': {**opened['fields'], 'text': 'New plan'}})
        mail = raw_of(self.write.drafts['dx'])
        self.assertIn('New plan', mail.get_body(('plain',)).get_content())
        self.assertNotIn('plan.example', mail.get_body(('html',)).get_content())
        self.assertEqual([p.get_filename() for p in mail.iter_attachments()], ['p.gif', 'inner.eml'])
        self.assertIn('inner body', [p for p in mail.iter_attachments()][1].get_content().get_body().get_content())
    def test_db_error_after_a_send_never_allows_a_resend(self):
        key = self.queue()
        self.now[0] += 11
        real = self.store.db.execute

        class Db:  # the sent mark fails once, after Gmail took the letter
            def __getattr__(s, name):
                return getattr(self.store.db, name)

            def execute(s, sql, *a):
                if sql.startswith("UPDATE outbox SET state='sent'"):
                    raise sqlite3.OperationalError('disk I/O error')
                return real(sql, *a)

            def __enter__(s):
                return self.store.db.__enter__()

            def __exit__(s, *e):
                return self.store.db.__exit__(*e)
        with self.assertRaises(sqlite3.OperationalError):
            self.c.send_due(Db())
        self.assertEqual(len(self.write.sent), 1)
        state = self.store.db.execute('SELECT state FROM outbox WHERE key=?', (key,)).fetchone()[0]
        self.assertEqual(state, 'sending')  # the loop turns it into unknown; never failed
        stop = threading.Event(); stop.set()
        self.c.run_sender(self.store.root / 'mail.sqlite3', stop)
        self.assertEqual(self.store.db.execute('SELECT state FROM outbox WHERE key=?', (key,)).fetchone()[0], 'unknown')
        with self.assertRaises(ValueError):
            self.c.handle('compose_send', {'key': key})

    def test_draft_changed_in_gmail_is_taken_again(self):
        d = EmailMessage()
        d['From'], d['To'], d['Subject'], d['In-Reply-To'], d['References'] = 'me@example.org', 'eve@example.org', 'Re: X', '<p@x>', '<o@x> <p@x>'
        d.set_content('first')
        self.write.drafts['dz'] = {'raw': base64.urlsafe_b64encode(d.as_bytes()).decode()}
        first = self.c.handle('compose_open', {'draft': 'dz'})
        self.c.handle('compose_save', {'key': first['key'], 'fields': {**first['fields'], 'text': 'edited here'}})
        mail = raw_of(self.write.drafts['dz'])
        self.assertEqual((mail['In-Reply-To'], mail['References']), ('<p@x>', '<o@x> <p@x>'))  # reply headers kept
        self.assertEqual(self.c.handle('compose_open', {'draft': 'dz'})['fields']['text'], 'edited here')  # unchanged: ours
        d.replace_header('To', 'zed@example.org')
        self.write.drafts['dz'] = {'raw': base64.urlsafe_b64encode(d.as_bytes()).decode()}
        self.write.n_msg = True
        again = self.c.handle('compose_open', {'draft': 'dz'})
        self.assertEqual(again['fields']['to'], 'zed@example.org')
        self.assertNotEqual(again['key'], first['key'])

    def test_sender_survives_a_database_error(self):
        key = self.queue()
        calls = {'n': 0}
        real = self.c.send_due

        def flaky(db):
            calls['n'] += 1
            if calls['n'] == 1:
                raise sqlite3.OperationalError('database is locked')
            real(db)
            stop.set()
        self.c.send_due = flaky
        stop = threading.Event()
        self.now[0] += 11
        with mock.patch.object(self.c._wake, 'wait', lambda t: None):
            self.c.run_sender(self.store.root / 'mail.sqlite3', stop)
        self.assertEqual((calls['n'], len(self.write.sent)), (2, 1))

    def test_header_injection_and_bad_addresses_refused(self):
        key = self.c.handle('compose_start', {'kind': 'new'})['key']
        for fields in ({'to': 'a@example.org\r\nBcc: evil@example.org'}, {'subject': 'x\nBcc: e@x.org'}, {'to': 'not an address'}):
            with self.assertRaises(ValueError):
                self.c.handle('compose_save', {'key': key, 'fields': {'kind': 'new', **fields}})
        with self.assertRaises(ValueError):
            self.c.handle('compose_save', {'key': '../../x', 'fields': {}})

    def test_mark_changes_provider_and_store(self):
        self.c.handle('mark', {'thread': 'ta1', 'mark': 'read'})
        self.c.handle('mark', {'thread': 'ta1', 'mark': 'archive'})
        labels = json.loads(self.store.db.execute("SELECT labels FROM gmail_messages WHERE gmail_id='a1'").fetchone()[0])
        self.assertNotIn('UNREAD', labels)
        self.assertNotIn('INBOX', labels)
        self.assertIn(('POST', 'threads/ta1/modify', {'addLabelIds': [], 'removeLabelIds': ['UNREAD']}), self.write.calls)
        self.c.handle('mark', {'thread': 'ta1', 'mark': 'trash'})
        self.assertIn(('POST', 'threads/ta1/trash', None), self.write.calls)
        with self.assertRaises(ValueError):
            self.c.handle('mark', {'thread': 'ta1', 'mark': 'delete-forever'})

    def test_without_consent_writes_answer_needs_consent(self):
        c = compose.Composer(self.store, 'me@example.org')
        key = c.handle('compose_start', {'kind': 'new'})['key']
        with self.assertRaisesRegex(ValueError, 'needs_consent'):
            c.handle('compose_save', {'key': key, 'fields': {'kind': 'new', 'to': 'dan@example.org'}})

        def refused():
            raise PermissionError('Not granted yet: mail.compose')
        c = compose.Composer(self.store, 'me@example.org', token=refused, request=self.write)
        with self.assertRaisesRegex(ValueError, 'needs_consent'):
            c.handle('mark', {'thread': 'ta1', 'mark': 'read'})

    def test_relay_dispatches_compose_actions(self):
        api = relay.MailApi(self.store, 'me@example.org', composer=self.c)
        out = relay.handle_line(api, True, json.dumps({'op': 'call', 'action': 'compose_start', 'args': {'kind': 'new'}}).encode())
        self.assertTrue(out['ok'])
        api = relay.MailApi(self.store, 'me@example.org')
        out = relay.handle_line(api, True, json.dumps({'op': 'call', 'action': 'compose_start', 'args': {}}).encode())
        self.assertEqual(out['error'], 'unknown action')

    def test_sender_thread_runs_and_stops(self):
        stop = threading.Event()
        t = threading.Thread(target=self.c.run_sender, args=(self.store.root / 'mail.sqlite3', stop))
        t.start()
        stop.set()
        self.c._wake.set()
        t.join(5)
        self.assertFalse(t.is_alive())

    # -- 0.17.0 message card: live draft with a revision

    def agent_draft(self, did='dc', to='eve@example.org', text='Agent text'):
        d = EmailMessage()
        d['From'], d['To'], d['Subject'] = 'me@example.org', to, 'Re: Pump offer'
        d.set_content(text)
        self.write.drafts[did] = {'raw': base64.urlsafe_b64encode(d.as_bytes()).decode(), 'threadId': 'tq'}
        return did

    def test_card_opens_a_draft_with_its_revision_and_thread(self):
        did = self.agent_draft()
        card = self.c.handle('compose_card', {'draft': did})
        self.assertEqual((card['state'], card['revision'], card['thread']), ('draft', self.write.mid(did), 'tq'))
        self.assertEqual(card['fields']['text'].strip(), 'Agent text')
        self.assertEqual(self.c.handle('compose_card', {'draft': did, 'rev': card['revision']})['state'], 'draft')
        saved = self.c.handle('compose_save', {'key': card['key'], 'rev': card['revision'], 'fields': {**card['fields'], 'text': 'Mine'}})
        self.assertEqual(saved['revision'], self.write.mid(did))
        self.assertNotEqual(saved['revision'], card['revision'])
        self.c.handle('compose_save', {'key': card['key'], 'rev': saved['revision'], 'fields': {**card['fields'], 'text': 'Mine 2'}})

    def test_card_never_overwrites_deletes_or_queues_a_draft_changed_outside(self):
        did = self.agent_draft()
        card = self.c.handle('compose_card', {'draft': did})
        self.agent_draft(did, text='Edited in Gmail')
        peek = self.c.handle('compose_card', {'draft': did, 'rev': card['revision']})
        self.assertEqual(peek['state'], 'changed')
        before = dict(self.write.drafts)
        for action in ('compose_save', 'compose_send', 'compose_discard'):
            with self.assertRaises(ValueError) as e:
                self.c.handle(action, {'key': card['key'], 'rev': card['revision'], 'fields': {**card['fields'], 'text': 'Mine'}})
            self.assertEqual(str(e.exception), 'conflict')
        self.assertEqual(self.write.drafts, before)
        self.assertFalse(self.store.db.execute('SELECT 1 FROM outbox').fetchone())
        # the person loads the current version (provider wins) and goes on from it
        again = self.c.handle('compose_card', {'draft': did})
        self.assertEqual((again['revision'], again['fields']['text'].strip()), (peek['revision'], 'Edited in Gmail'))

    def test_card_draft_gone_is_unavailable_never_sent(self):
        did = self.agent_draft()
        card = self.c.handle('compose_card', {'draft': did})
        del self.write.drafts[did]
        self.assertEqual(self.c.handle('compose_card', {'draft': did, 'rev': card['revision']})['state'], 'unavailable')
        self.assertEqual(self.c.handle('compose_card', {'draft': did})['state'], 'unavailable')
        with self.assertRaises(ValueError) as e:
            self.c.handle('compose_save', {'key': card['key'], 'rev': card['revision'], 'fields': {'text': 'x'}})
        self.assertEqual(str(e.exception), 'draft gone')
        self.assertEqual(self.write.drafts, {})  # not brought back as a new draft

    def test_card_send_with_cancel_window_and_sent_state(self):
        did = self.agent_draft()
        card = self.c.handle('compose_card', {'draft': did})
        out = self.c.handle('compose_send', {'key': card['key'], 'rev': card['revision']})
        self.assertEqual((out['state'], out['undo']), ('wait', 10))
        self.assertEqual(self.c.handle('compose_card', {'draft': did})['state'], 'wait')
        self.assertEqual(self.write.send_calls, 0)
        self.now[0] += 11
        self.c.send_due(self.store.db)
        state = self.c.handle('compose_card', {'draft': did})
        self.assertEqual((state['state'], state['thread'], state['sent']), ('sent', 't', 'sent1'))
        self.assertEqual(self.write.send_calls, 1)

    def test_sender_refuses_a_draft_changed_after_queueing(self):
        did = self.agent_draft()
        card = self.c.handle('compose_card', {'draft': did})
        self.c.handle('compose_send', {'key': card['key'], 'rev': card['revision']})
        self.agent_draft(did, to='mallory@example.org')  # changed in Gmail during the 10 s
        self.now[0] += 11
        self.c.send_due(self.store.db)
        self.assertEqual(self.write.send_calls, 0)
        state = self.store.db.execute('SELECT state, error FROM outbox').fetchone()
        self.assertEqual(tuple(state), ('failed', 'changed outside'))
        self.assertEqual(self.c.handle('compose_card', {'draft': did}).get('failed'), 'changed outside')

    def test_card_by_message_id_of_an_imap_draft_follows_the_draft(self):
        did = self.agent_draft()
        first = self.write.mid(did)  # what gmail-draft (IMAP) knows: the message id
        card = self.c.handle('compose_card', {'draft': first})
        self.assertEqual((card['state'], card['draft']), ('draft', did))
        self.c.handle('compose_save', {'key': card['key'], 'rev': card['revision'], 'fields': {**card['fields'], 'text': 'Mine'}})
        self.assertNotEqual(self.write.mid(did), first)
        again = self.c.handle('compose_card', {'draft': first})  # the old message id still finds the draft
        self.assertEqual((again['draft'], again['fields']['text'].strip()), (did, 'Mine'))
        self.c.handle('compose_send', {'key': card['key'], 'rev': again['revision']})
        self.now[0] += 11
        self.c.send_due(self.store.db)
        self.assertEqual(self.c.handle('compose_card', {'draft': first})['state'], 'sent')
        self.assertEqual(self.c.handle('compose_card', {'draft': 'ffff0000'})['state'], 'unavailable')

    def test_draft_ids_of_the_newer_s_form_open_save_and_send(self):
        # Gmail also gives draft ids like s:11731501244363072041 (seen 07.12.2026: ✉ said "bad draft", the card "gone")
        did = self.agent_draft('s:11731501244363072041')
        listed = self.c.handle('compose_gmail_drafts', {})['drafts']
        self.assertEqual([x['draft'] for x in listed], [did])
        opened = self.c.handle('compose_open', {'draft': did})
        self.assertEqual((opened['draft'], opened['fields']['text'].strip()), (did, 'Agent text'))
        card = self.c.handle('compose_card', {'draft': self.write.mid(did)})  # the card names the message id
        self.assertEqual((card['state'], card['draft']), ('draft', did))
        self.c.handle('compose_save', {'key': card['key'], 'rev': card['revision'], 'fields': {**card['fields'], 'text': 'Mine'}})
        self.assertIn('Mine', raw_of(self.write.drafts[did]).get_body(('plain',)).get_content())
        self.c.handle('compose_send', {'key': card['key'], 'rev': self.write.mid(did)})
        self.now[0] += 11
        self.c.send_due(self.store.db)
        self.assertEqual(len(self.write.sent), 1)
        for bad in ('s:12a', 'x:1', 's:', 's:1/../2'):
            with self.assertRaises(ValueError):
                self.c.handle('compose_open', {'draft': bad})

    def test_card_rejects_bad_ids(self):
        for args in ({'draft': '../x'}, {'draft': 'a b'}, {'draft': 'dc', 'rev': 5}):
            with self.assertRaises(ValueError):
                self.c.handle('compose_card', args)


if __name__ == '__main__':
    unittest.main()

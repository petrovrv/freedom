"""Web consent service (accountd.py) and the home-relay handler (relay_handler.py), without a host or network."""
import io
import json
import socket
import struct
import sys
import unittest
import urllib.parse
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import accountd  # noqa: E402
import relay_handler  # noqa: E402

CLIENT = {'client_id': 'web-id', 'client_secret': 'web-secret', 'redirect_uri': 'https://site.example.org/x/provider-accounts/connect'}
CAL = 'https://www.googleapis.com/auth/calendar.readonly'
CALW = 'https://www.googleapis.com/auth/calendar.events'
MAIL = 'https://www.googleapis.com/auth/gmail.readonly'


class FakeHost:
    def __init__(self, record=None):
        self.record = record or {}
        self.jobs = []

    def __call__(self, job):
        self.jobs.append(job)
        if job['op'] == 'read':
            return json.loads(json.dumps(self.record))
        if job['op'] == 'save':
            if self.record.get('rev', 0) != job['rev']:
                raise accountd.Refused('changed')
            self.record = {**self.record, 'env': self.record.get('env') or job['env'], 'account': job['account'],
                           'rev': self.record.get('rev', 0) + 1, 'providers': {job['provider']: job['entry']}}
            return self.record
        raise AssertionError(job['op'])


def http_for(scopes, email='me@example.org', refresh='r-1'):
    calls = []

    def request(method, url, headers, body=None):
        calls.append((method, url, body))
        if url.endswith('/token'):
            form = urllib.parse.parse_qs(body.decode())
            assert form['client_secret'] == ['web-secret'] and form['code_verifier'][0]
            assert form['redirect_uri'] == [CLIENT['redirect_uri']]
            return 200, {'access_token': 'a', 'refresh_token': refresh, 'scope': ' '.join(scopes)} if refresh else \
                {'access_token': 'a', 'scope': ' '.join(scopes)}
        return 200, {'email': email, 'email_verified': True}
    request.calls = calls
    return request


EXPECTED = {'env': 'env-a', 'account': 'me@example.org', 'rev': 1}


def service(record=None, http=None, files=(), env='env-a', saved=None):
    host = FakeHost(dict(EXPECTED) if record is None else record)
    clock = [1000.0]
    svc = accountd.Service(host=host, client=lambda p: dict(CLIENT), env_of=lambda slug: env, http=http,
                           exists=lambda path: path in files, saved=saved or (lambda slug, prov: None), clock=lambda: clock[0])
    return svc, host, clock


def state_of(url):
    return urllib.parse.parse_qs(urllib.parse.urlparse(url).query)['state'][0]


class ServiceTest(unittest.TestCase):
    def test_first_connect_from_any_device(self):
        saved = []
        svc, host, _ = service(http=http_for(['openid', 'email', CAL, CALW]), saved=lambda s, p: saved.append((s, p)))
        out = svc.handle('anna', {'op': 'start', 'want': ['calendar.read', 'calendar.write']})
        q = urllib.parse.parse_qs(urllib.parse.urlparse(out['url']).query)
        self.assertEqual(q['redirect_uri'], [CLIENT['redirect_uri']])
        self.assertEqual(q['client_id'], ['web-id'])
        self.assertNotIn('web-secret', out['url'])
        done = svc.handle('anna', {'op': 'finish', 'state': state_of(out['url']), 'code': '4/abcdefgh'})
        self.assertEqual(done, {'account': 'me@example.org', 'capabilities': ['calendar.read', 'calendar.write'], 'refused': []})
        job = host.jobs[-1]
        self.assertEqual((job['op'], job['slug'], job['env'], job['rev']), ('save', 'anna', 'env-a', 1))
        self.assertEqual(job['cred']['refresh_token'], 'r-1')
        self.assertEqual(job['cred']['client_id'], 'web-id')
        self.assertEqual(saved, [('anna', 'google')])

    def test_code_is_one_use_and_bound_to_the_person(self):
        svc, host, _ = service(http=http_for(['openid', 'email', CAL]))
        url = svc.handle('anna', {'op': 'start', 'want': ['calendar.read']})['url']
        with self.assertRaises(accountd.Refused) as e:
            svc.handle('bert', {'op': 'finish', 'state': state_of(url), 'code': '4/abcdefgh'})
        self.assertEqual(str(e.exception), 'no_consent')
        with self.assertRaises(accountd.Refused):
            svc.handle('anna', {'op': 'finish', 'state': 'x' * 22, 'code': '4/abcdefgh'})
        # a wrong state closes the open consent too: the right one is no longer accepted
        with self.assertRaises(accountd.Refused) as e:
            svc.handle('anna', {'op': 'finish', 'state': state_of(url), 'code': '4/abcdefgh'})
        self.assertEqual(str(e.exception), 'no_consent')
        self.assertFalse([j for j in host.jobs if j['op'] == 'save'])

    def test_expired(self):
        svc, _, clock = service(http=http_for(['openid', 'email', CAL]))
        url = svc.handle('anna', {'op': 'start', 'want': ['calendar.read']})['url']
        clock[0] += accountd.PENDING_TTL + 1
        with self.assertRaises(accountd.Refused) as e:
            svc.handle('anna', {'op': 'finish', 'state': state_of(url), 'code': '4/abcdefgh'})
        self.assertEqual(str(e.exception), 'expired')

    def test_known_account_only(self):
        record = {'env': 'env-a', 'account': 'me@example.org', 'rev': 3}
        svc, host, _ = service(record, http=http_for(['openid', 'email', CAL], email='other@example.org'))
        out = svc.handle('anna', {'op': 'start', 'want': ['calendar.read']})
        self.assertIn('login_hint=me%40example.org', out['url'])
        with self.assertRaises(accountd.Refused) as e:
            svc.handle('anna', {'op': 'finish', 'state': state_of(out['url']), 'code': '4/abcdefgh'})
        self.assertEqual(str(e.exception), 'wrong_account')
        self.assertFalse([j for j in host.jobs if j['op'] == 'save'])

    def test_incremental_keeps_earlier_grants(self):
        cred = '/etc/credstore.encrypted/account.anna.google.cred'
        record = {'env': 'env-a', 'account': 'me@example.org', 'rev': 1,
                  'providers': {'google': {'account': 'me@example.org', 'scopes': ['openid', 'email', MAIL]}}}
        svc, _, _ = service(record, http=http_for(['openid', 'email', CAL]), files={cred})
        out = svc.handle('anna', {'op': 'start', 'want': ['calendar.read']})
        self.assertEqual(out['request'], ['calendar.read', 'mail.read'])
        with self.assertRaises(accountd.Refused) as e:  # Google gave calendar only: the mail grant would be lost
            svc.handle('anna', {'op': 'finish', 'state': state_of(out['url']), 'code': '4/abcdefgh'})
        self.assertEqual(str(e.exception), 'scopes_lost')
        self.assertTrue(svc.handle('anna', {'op': 'start', 'want': ['mail.read']})['already'])

    def test_first_connect_needs_the_account_named_at_home(self):
        # whoever controls the site can act as a page: it must not bind its own Google account to a person
        svc, host, _ = service({}, http=http_for(['openid', 'email', CAL], email='attacker@example.org'))
        with self.assertRaises(accountd.Refused) as e:
            svc.handle('anna', {'op': 'start', 'want': ['calendar.read']})
        self.assertEqual(str(e.exception), 'not_expected')
        self.assertFalse(svc.pending)

    def test_reconnect_asks_again(self):
        cred = '/etc/credstore.encrypted/account.anna.google.cred'
        record = {'env': 'env-a', 'account': 'me@example.org', 'rev': 2,
                  'providers': {'google': {'account': 'me@example.org', 'scopes': ['openid', 'email', CAL]}}}
        svc, host, _ = service(record, http=http_for(['openid', 'email', CAL]), files={cred})
        self.assertTrue(svc.handle('anna', {'op': 'start', 'want': ['calendar.read']})['already'])
        out = svc.handle('anna', {'op': 'start', 'want': ['calendar.read'], 'reconnect': True})
        self.assertEqual(out['request'], ['calendar.read'])
        done = svc.handle('anna', {'op': 'finish', 'state': state_of(out['url']), 'code': '4/abcdefgh'})
        self.assertEqual(done['capabilities'], ['calendar.read'])
        self.assertEqual(host.jobs[-1]['rev'], 2)

    def test_other_environment_refused(self):
        svc, _, _ = service({'env': 'env-b'}, http=http_for([]))
        with self.assertRaises(accountd.Refused) as e:
            svc.handle('anna', {'op': 'start', 'want': ['calendar.read']})
        self.assertEqual(str(e.exception), 'not_bound')

    def test_bad_input(self):
        svc, _, _ = service(http=http_for([]))
        for want in ([], ['calendar.nope'], 'calendar.read', ['x' * 200]):
            with self.assertRaises(accountd.Refused):
                svc.handle('anna', {'op': 'start', 'want': want})
        with self.assertRaises(accountd.Refused):
            svc.handle('anna', {'op': 'finish', 'state': 'abc', 'code': 'bad code\n'})
        with self.assertRaises(accountd.Refused):
            svc.handle('anna', {'op': 'start', 'provider': 'microsoft', 'want': ['calendar.read']})

    def test_no_refresh_token_saves_nothing(self):
        svc, host, _ = service(http=http_for(['openid', 'email', CAL], refresh=None))
        url = svc.handle('anna', {'op': 'start', 'want': ['calendar.read']})['url']
        with self.assertRaises(accountd.Refused) as e:
            svc.handle('anna', {'op': 'finish', 'state': state_of(url), 'code': '4/abcdefgh'})
        self.assertEqual(str(e.exception), 'no_refresh_token')
        self.assertFalse([j for j in host.jobs if j['op'] == 'save'])

    def test_rate_limit(self):
        svc, _, _ = service(http=http_for([]))
        for _ in range(accountd.STARTS_PER_HOUR):
            svc.handle('anna', {'op': 'start', 'want': ['calendar.read']})
        with self.assertRaises(accountd.Refused) as e:
            svc.handle('anna', {'op': 'start', 'want': ['calendar.read']})
        self.assertEqual(str(e.exception), 'too_many')

    def test_status_has_no_secrets(self):
        cred = '/etc/credstore.encrypted/account.anna.google.cred'
        record = {'env': 'env-a', 'providers': {'google': {'account': 'me@example.org', 'scopes': ['openid', CAL]}}}
        svc, _, _ = service(record, files={cred})
        out = svc.handle('anna', {'op': 'status'})
        self.assertEqual((out['connected'], out['capabilities'], out['web']), (True, ['calendar.read'], True))
        self.assertNotIn('secret', json.dumps(out))

    def test_serve_one_needs_a_person(self):
        svc, _, _ = service()
        self.assertEqual(accountd.serve_one(svc, None, b'{"op":"status"}'), {'ok': False, 'error': 'forbidden'})
        self.assertEqual(accountd.serve_one(svc, 'anna', b'[1]'), {'ok': False, 'error': 'bad_request'})
        self.assertTrue(accountd.serve_one(svc, 'anna', b'{"op":"status"}')['ok'])


class PeerTest(unittest.TestCase):
    def test_peer_slug(self):
        class Sock:
            def getsockopt(self, *a):
                return struct.pack('3i', 1, 1234, 1234)

        class Pw:
            def __init__(self, name):
                self.pw_name = name
        self.assertEqual(accountd.peer_slug(Sock(), lambda uid: Pw('aiwb-anna')), 'anna')
        self.assertIsNone(accountd.peer_slug(Sock(), lambda uid: Pw('www-data')))
        self.assertIsNone(accountd.peer_slug(Sock(), lambda uid: Pw('root')))

        def missing(uid):
            raise KeyError(uid)
        self.assertIsNone(accountd.peer_slug(Sock(), missing))

    def test_web_client_redirect_checked(self):
        orig = accountd.os.path.exists
        accountd.os.path.exists = lambda p: True
        try:
            self.assertEqual(accountd.web_client('google', read=lambda p, n: dict(CLIENT))['client_id'], 'web-id')
            for bad in (dict(CLIENT, redirect_uri='https://evil.example.org/callback'),
                        dict(CLIENT, redirect_uri='http://site.example.org/x/provider-accounts/connect'),
                        dict(CLIENT, client_secret='')):
                with self.assertRaises(accountd.Refused):
                    accountd.web_client('google', read=lambda p, n, bad=bad: bad)
        finally:
            accountd.os.path.exists = orig


class HandlerTest(unittest.TestCase):
    def test_forwards_only_known_fields(self):
        seen = []

        def asker(req):
            seen.append(req)
            return {'ok': True, 'result': {'url': 'https://accounts.google.com/x'}}
        lines = io.BytesIO(b'{"op":"status"}\n{"op":"call","action":"start","args":{"want":["calendar.read"],"slug":"bert"}}\n'
                           b'{"op":"call","action":"disconnect","args":{}}\n')
        out = io.BytesIO()
        relay_handler.main(lines, out, asker)
        got = [json.loads(x) for x in out.getvalue().splitlines()]
        self.assertEqual(got[0], {'status': {'webConsent': 1}})
        self.assertEqual(got[1]['ok'], True)
        self.assertEqual(seen, [{'op': 'start', 'want': ['calendar.read']}])
        self.assertEqual(got[2], {'ok': False, 'error': 'bad_request'})

    def test_service_down(self):
        def asker(req):
            raise OSError('no socket')
        self.assertEqual(relay_handler.call('status', {}, asker), {'ok': False, 'error': 'service_down'})

    @unittest.skipUnless(hasattr(socket, 'AF_UNIX') and sys.platform != 'win32', 'unix sockets')
    def test_socket_roundtrip(self):
        import os
        import tempfile
        import threading
        path = os.path.join(tempfile.mkdtemp(), 's')
        srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        srv.bind(path)
        srv.listen(1)

        def one():
            conn, _ = srv.accept()
            conn.recv(1000)
            conn.sendall(b'{"ok": true, "result": 1}\n')
            conn.close()
        threading.Thread(target=one, daemon=True).start()
        self.assertEqual(relay_handler.ask({'op': 'status'}, path=path), {'ok': True, 'result': 1})


if __name__ == '__main__':
    unittest.main()

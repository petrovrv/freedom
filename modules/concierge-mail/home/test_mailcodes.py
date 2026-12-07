import base64
import json
import unittest
from email.message import EmailMessage

import mailcodes
import relay

NOW = 1_800_000_000.0


def mail(sender, subject, body, auth='dmarc=pass (p=REJECT) header.from={d}', html=False):
    m = EmailMessage()
    m['From'], m['To'], m['Subject'] = sender, 'me@example.org', subject
    domain = sender.rpartition('@')[2].rstrip('>')
    if auth:
        m['Authentication-Results'] = 'mx.google.com; ' + auth.format(d=domain)
    if html:
        m.set_content('see html')
        m.add_alternative(body, subtype='html')
    else:
        m.set_content(body)
    return m.as_bytes()


class Extract(unittest.TestCase):
    def test_codes(self):
        self.assertEqual(mailcodes.extract('Your verification code', 'Your verification code is 482913. It expires in 10 minutes.'), '482913')
        self.assertEqual(mailcodes.extract('123456 is your Slack confirmation code', ''), '123456')
        self.assertEqual(mailcodes.extract('G-734512 is your Google verification code', ''), '734512')
        self.assertEqual(mailcodes.extract('Login', 'Uw verificatiecode: 551 204'), '551204')
        self.assertEqual(mailcodes.extract('Код подтверждения', 'Ваш код: 7731'), '7731')
        self.assertEqual(mailcodes.extract('Sign in', 'Enter this code to sign in: K7P2QX'), 'K7P2QX')

    def test_year_like_codes(self):  # review: "code is 2026" is a code, "© 2026" is not
        self.assertEqual(mailcodes.extract('Verify', 'Your verification code is 2026.'), '2026')
        self.assertEqual(mailcodes.extract('Verify', 'Code: 1999'), '1999')
        self.assertEqual(mailcodes.extract('Sign in', '© 2026 Example Inc. Use the code we sent before 2027.'), '')

    def test_no_code(self):
        self.assertEqual(mailcodes.extract('Reset your password', 'Click the link to reset your password.'), '')
        self.assertEqual(mailcodes.extract('Code of conduct', 'Updated in 2026 for all members'), '')

    def test_html(self):
        raw = mail('Shop <no-reply@shop.example>', 'Sign-in', '<p>Your one-time code</p><p><b>90 21 77</b>... <b>902177</b></p>', html=True)
        got = mailcodes.scan([(raw, None)], 'shop.example', now_ms=int(NOW * 1000))
        self.assertEqual(got['codes'][0]['code'], '902177')


class Domains(unittest.TestCase):
    def test_registrable(self):
        self.assertEqual(mailcodes.registrable('www.login.example.co.uk'), 'example.co.uk')
        self.assertEqual(mailcodes.registrable('accounts.shop.example'), 'shop.example')
        self.assertEqual(mailcodes.registrable('localhost'), '')
        self.assertEqual(mailcodes.registrable('bad host'), '')

    def test_tenants_of_shared_hosts_differ(self):  # review: Public Suffix List with its private section
        self.assertEqual(mailcodes.registrable('victim.github.io'), 'victim.github.io')
        self.assertNotEqual(mailcodes.registrable('attacker.github.io'), mailcodes.registrable('victim.github.io'))
        self.assertEqual(mailcodes.registrable('github.io'), '')
        raw = mail('Pages <noreply@victim.github.io>', 'Your verification code', 'Your verification code is 135790')
        got = mailcodes.scan([(raw, None)], 'attacker.github.io')
        self.assertFalse(got['codes'][0]['match'])
        self.assertNotIn('code', got['codes'][0])

    def test_denied(self):
        for d in ('www.kbc.be', 'login.itsme-id.com', 'eservices.minfin.fgov.be', 'irs.gov', 'service.gov.uk',
                  'accounts.google.com', 'mybank.example', 'evisa.gov.et', 'chase.com', 'hsbc.com', 'hsbc.co.uk', 'gmx.com',
                  'gmx.net', 'yahoo.co.uk', 'protonmail.ch', 'web.de', 'secure.paypal.de', 'my.gov.au', 'canada.gc.ca'):
            self.assertTrue(mailcodes.denied(d), d)
        for d in ('2dehands.be', 'www.notion.so', 'github.com', 'shop.example'):
            self.assertFalse(mailcodes.denied(d), d)


class Scan(unittest.TestCase):
    def test_match_gives_code(self):
        raw = mail('GitHub <noreply@github.com>', '[GitHub] Please verify your device', 'Verification code: 418273')
        got = mailcodes.scan([(raw, str(int(NOW * 1000) - 30_000))], 'github.com', now_ms=int(NOW * 1000))
        self.assertEqual(got['codes'], [{'domain': 'github.com', 'name': 'GitHub', 'age': 30, 'verified': True, 'match': True, 'code': '418273'}])

    def test_other_site_only_announced_until_revealed(self):
        raw = mail('Amazon <account-update@amazon.com>', 'Your Amazon verification code', 'Your one-time code is 662211')
        got = mailcodes.scan([(raw, None)], 'amazon-login.top', now_ms=int(NOW * 1000))
        self.assertNotIn('code', got['codes'][0])
        self.assertFalse(got['codes'][0]['match'])
        got = mailcodes.scan([(raw, None)], 'amazon-login.top', reveal='amazon.com', now_ms=int(NOW * 1000))
        self.assertEqual(got['codes'][0]['code'], '662211')

    def test_unverified_sender_is_not_a_match(self):
        raw = mail('GitHub <noreply@github.com>', 'Verify', 'Your verification code is 111222', auth='dmarc=fail header.from={d}; spf=softfail')
        got = mailcodes.scan([(raw, None)], 'github.com', now_ms=int(NOW * 1000))
        self.assertFalse(got['codes'][0]['verified'])
        self.assertNotIn('code', got['codes'][0])
        raw = mail('GitHub <noreply@github.com>', 'Verify', 'Your verification code is 111222', auth='dkim=pass header.i=@github.com header.s=pf2023')
        self.assertTrue(mailcodes.scan([(raw, None)], 'github.com')['codes'][0]['match'])
        raw = mail('GitHub <noreply@github.com>', 'Verify', 'Your verification code is 111222', auth='dkim=pass header.i=@evil.example')
        self.assertFalse(mailcodes.scan([(raw, None)], 'github.com')['codes'][0]['match'])

    def test_only_gmails_own_topmost_result_counts(self):  # review: a header that came with the message proves nothing
        m = EmailMessage()
        m['Authentication-Results'] = 'mx.google.com; dkim=fail header.i=@github.com; dmarc=fail (p=REJECT) header.from=github.com'
        m['Authentication-Results'] = 'attacker.example; dmarc=pass header.from=github.com'
        m['From'], m['To'], m['Subject'] = 'GitHub <noreply@github.com>', 'me@example.org', 'Verify'
        m.set_content('Your verification code is 246810')
        self.assertFalse(mailcodes.verified(m, 'github.com'))
        m = EmailMessage()
        m['Authentication-Results'] = 'attacker.example; dmarc=pass header.from=github.com'
        m['Authentication-Results'] = 'mx.google.com; dmarc=fail header.from=github.com'
        self.assertFalse(mailcodes.verified(m, 'github.com'))  # the top one is not Gmail's
        m = EmailMessage()
        m['Authentication-Results'] = 'mx.google.com; dmarc=pass (p=NONE)'  # no aligned identity
        self.assertFalse(mailcodes.verified(m, 'github.com'))
        m = EmailMessage()
        m['Authentication-Results'] = 'mx.google.com; dmarc=pass header.from=evil.example'
        self.assertFalse(mailcodes.verified(m, 'github.com'))
        m = EmailMessage()
        m['Authentication-Results'] = 'mx.google.com; dkim=pass header.d=github.com header.s=pf2023; spf=pass'
        self.assertTrue(mailcodes.verified(m, 'github.com'))

    def test_bank_sender_withheld(self):
        raw = mail('KBC <noreply@kbc.be>', 'Your verification code', 'Your verification code is 998877')
        got = mailcodes.scan([(raw, None)], 'shop.example', reveal='kbc.be')
        self.assertEqual(got['codes'], [])
        self.assertEqual(got['withheld'], 1)

    def test_ordinary_mail_ignored(self):
        raw = mail('Shop <shop@shop.example>', 'Your order 554433', 'Order number 554433 ships tomorrow')
        self.assertEqual(mailcodes.scan([(raw, None)], 'shop.example')['codes'], [])


class FakeHttp:
    def __init__(self, raws):
        self.raws, self.urls = raws, []

    def __call__(self, method, url, headers, body=None, timeout=60):
        self.urls.append(url)
        if '/messages?' in url:
            return 200, {'messages': [{'id': k} for k in self.raws]}
        gid = url.split('/messages/')[1].split('?')[0]
        return 200, {'id': gid, 'internalDate': str(int(NOW * 1000) - 5000),
                     'raw': base64.urlsafe_b64encode(self.raws[gid]).decode().rstrip('=')}


class Action(unittest.TestCase):
    def test_reads_fresh_mail_only(self):
        http = FakeHttp({'m1': mail('Notion <notify@mail.notion.so>', 'Your Notion signup code', 'Your login code is 304050')})
        codes = mailcodes.Codes(lambda: 'tok', http, clock=lambda: NOW)
        got = codes({'site': 'www.notion.so'})
        self.assertEqual(got['codes'][0]['code'], '304050')
        q = http.urls[0]
        self.assertIn('after%3A' + str(int(NOW) - 600), q)
        self.assertIn('-in%3Aspam', q)

    def test_limits(self):
        codes = mailcodes.Codes(lambda: 'tok', FakeHttp({}), clock=lambda: NOW)
        self.assertTrue(codes({'site': 'www.belfius.be'})['blocked'])
        with self.assertRaises(ValueError):
            codes({'site': 'not a host'})
        for _ in range(mailcodes.RATE):
            codes({'site': 'github.com'})
        with self.assertRaisesRegex(ValueError, 'rate_limited'):
            codes({'site': 'github.com'})
        with self.assertRaisesRegex(ValueError, 'no_mail_access'):
            mailcodes.Codes(None, FakeHttp({}))({'site': 'github.com'})

    def test_relay_route(self):
        api = relay.MailApi.__new__(relay.MailApi)
        api.composer, api.codes = None, mailcodes.Codes(lambda: 'tok', FakeHttp({}), clock=lambda: NOW)
        self.assertEqual(api.handle({'action': 'codes', 'args': {'site': 'github.com'}})['codes'], [])
        api.codes = None
        out = relay.handle_line(api, True, json.dumps({'op': 'call', 'action': 'codes', 'args': {'site': 'github.com'}}))
        self.assertEqual(out, {'ok': False, 'error': 'no_mail_access'})


if __name__ == '__main__':
    unittest.main()

"""One-time codes from fresh mail for the person's own browser (SPEC-concierge-mail section 11), relay action `codes`.

The store never keeps a code (mailstore: authentication mail is a redacted stub). When the person's Cordyceps tab shows a
one-time-code field it asks for `codes` with the site's host; this module then reads the newest messages straight from
Gmail (read only, the last few minutes, never spam or trash), finds the authentication mail among them and pulls the code
out in memory. Nothing is written: not the code, not the message, not a log line with the code.

A code is given only for its own site: the sender's registrable domain must equal the site's and Gmail must have
verified the sender (DMARC pass, or a DKIM signature of that domain). Any other code is announced by its sender domain
only; the code itself follows after the person asked for exactly that sender (`reveal`, the browser shows a warning).
Banks, itsme, government, mail providers and password managers are never served, neither as site nor as sender.
"""
from __future__ import annotations

import re
import time
from email import policy
from email.parser import BytesParser
from email.utils import parseaddr, parsedate_to_datetime
from html import unescape

import mailstore
import psl

WINDOW_MIN = 10          # how far back (minutes) a code counts as fresh
WINDOW_MAX = 15
SCAN = 8                 # newest messages looked at per call
RATE = 60                # calls per RATE_SPAN seconds (one browser polls every 5 s for 2 minutes)
RATE_SPAN = 600
HOST = re.compile(r'(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+')

# never served, as site or as sender (section 11): banks, payment and crypto, identity (itsme), government, mail providers,
# password managers. Brand names count under any public suffix (chase.com, hsbc.co.uk, gmx.net, yahoo.co.uk ...); the
# list is a heuristic, not a register of every bank: a code of another site is shown only after a native confirmation.
_DENY = {'itsme-id.com', 'belgium.be', 'fgov.be', 'csam.be', 'myminfin.be', 'mypension.be', 'socialsecurity.be',
         'vlaanderen.be', 'wallonie.be', 'brussels.be', 'bosa.be', 'ebox-enterprise.be', 'mijnoverheid.nl', 'overheid.nl',
         'digid.nl', 'government.nl', 'rijksoverheid.nl', 'service-public.fr', 'impots.gouv.fr', 'ameli.fr', 'elster.de',
         'web.de', 't-online.de', 'mail.ru', 'me.com', 'mailbox.org', 'skynet.be', 'telenet.be', 'proximus.be', 'ukr.net'}
_DENY_BRANDS = set("""
itsme kbc cbc belfius ing bnpparibas bnpparibasfortis fortis hellobank argenta crelan keytrade keytradebank beobank vdk
triodos axa axabank bpost bpostbank nagelmackers revolut wise transferwise n26 bunq abnamro rabobank snsbank asn knab
paypal payconiq bancontact chase jpmorgan hsbc barclays santander citi citibank wellsfargo bankofamerica usbank pnc
capitalone lloyds natwest rbs halifax nationwide monzo starling unicredit intesasanpaolo bbva caixabank creditagricole
credit-agricole societegenerale lcl boursorama labanquepostale ubs credit-suisse postfinance raiffeisen erste rbc td
scotiabank bmo chime americanexpress amex visa mastercard klarna stripe adyen worldpay coinbase binance kraken bitvavo
bitpanda degiro saxo bolero etoro trading212 schwab fidelity vanguard
google gmail googlemail microsoft live outlook hotmail msn office365 apple icloud yahoo aol gmx proton protonmail tutanota
tuta zoho fastmail yandex posteo
bitwarden 1password lastpass dashlane keeper nordpass
""".split())
_DENY_LABEL = re.compile(r'bank|banque|banca|banco|sparkasse|volksbank|itsme|bancaire|kasse')
_DENY_SUFFIX = re.compile(r'(?:^|\.)(?:gov|gouv|gob|gv|mil|govt|government|gc\.ca|bund\.de|admin\.ch|overheid\.nl|europa\.eu)(?:\.[a-z]{2,3})?$')


# a code: 4-8 digits (maybe "123 456" / "123-456"), or 5-10 letters and digits with both, near a code word
_WORD = re.compile(r'(?i)\b(?:code|codes|otp|pin|passcode|password|token|kode|código|codice|cod|verificatiecode|beveiligingscode|'
                   r'inlogcode|bevestigingscode|aanmeldcode|toegangscode|bestätigungscode|sicherheitscode|anmeldecode|'
                   r'verifizierungscode|einmalcode|einmalpasswort|kod|код\w*|парол\w*)\b')
_DIGITS = re.compile(r'(?<![\w.,/:-])(\d{3}[ -]\d{3}|\d{4,8})(?![\w.,/:-]*\d)')
_ALNUM = re.compile(r'(?<![\w-])((?=[A-Z0-9]{5,10}\b)(?=[A-Z]*\d)(?=\d*[A-Z])[A-Z0-9]{5,10})(?![\w-])')
_PREFIXED = re.compile(r'\b[A-Z]{1,3}-(\d{4,8})\b')    # Google-style "G-123456"
_YEAR = re.compile(r'(?:19|20)\d\d$')
_RIGHT_AFTER = re.compile(r'(?i)[\s:=#-]*(?:is|est|ist|es|è)?[\s:=#-]*')


def registrable(host):
    """example.co.uk for www.login.example.co.uk, victim.github.io for victim.github.io (Public Suffix List with its
    private section: tenants of a shared host are different sites); '' for a bare suffix or an invalid name."""
    host = str(host or '').strip().lower().rstrip('.')
    if not HOST.fullmatch(host):
        return ''
    return psl.registrable(host)


def denied(domain):
    """A site or sender whose codes the browser never gets (banks, itsme, government, mail, password managers)."""
    d = registrable(domain)
    if not d:
        return True
    label = d.split('.')[0]
    return (d in _DENY or label in _DENY_BRANDS or bool(_DENY_LABEL.search(label))
            or bool(_DENY_SUFFIX.search(str(domain).strip().lower().rstrip('.'))))


def _text(mail):
    out = []
    for part in mail.walk():
        if part.is_multipart() or part.get_content_maintype() != 'text':
            continue
        payload = part.get_payload(decode=True) or b''
        try:
            s = payload.decode(part.get_content_charset() or 'utf-8', errors='replace')
        except LookupError:
            s = payload.decode('utf-8', errors='replace')
        if part.get_content_subtype() == 'html':
            s = re.sub(r'(?is)<(style|script|head)\b[^>]*>.*?</\1\s*>', ' ', s)
            s = re.sub(r'(?i)<br\s*/?>|</(?:p|div|tr|td|h\d|li)>', '\n', s)
            s = unescape(re.sub(r'<[^>]*>', ' ', s))
        out.append(s)
    return '\n'.join(out)


def extract(subject, body):
    """The one-time code of an authentication mail, or ''. The subject first ("123456 is your code"), then the body;
    a candidate counts only within 120 characters after (or 40 before) a code word."""
    for text in (str(subject or ''), str(body or '')[:20000]):
        text = re.sub(r'[ \t ]+', ' ', text)
        m = _PREFIXED.search(text)
        if m and _WORD.search(text[max(0, m.start() - 160):m.end() + 60]):
            return m.group(1)
        for w in _WORD.finditer(text):
            near = text[max(0, w.start() - 40):w.end() + 120]
            for rx in (_DIGITS, _ALNUM):
                for c in rx.finditer(near):
                    code = c.group(1)
                    digits = re.sub(r'[ -]', '', code)
                    after = w.end() - max(0, w.start() - 40)  # the code word's end inside `near`
                    if rx is _DIGITS and len(digits) == 4 and _YEAR.match(digits) and not (
                            c.start() >= after and _RIGHT_AFTER.fullmatch(near[after:c.start()])):
                        continue  # a year ("© 2026", "until 12 May 2026") unless the code word stands right before it
                    return digits if rx is _DIGITS else code
    return ''


def verified(mail, domain):
    """Gmail checked that the sender's domain really sent it. Only the topmost Authentication-Results counts and only when
    Gmail wrote it (authserv-id mx.google.com): headers further down come with the message and anyone can write them.
    Pass: dmarc=pass with header.from of this domain, or dkim=pass whose signing domain (header.d / header.i) is this
    domain; anything ambiguous is not verified."""
    results = mail.get_all('authentication-results') or []
    if not results:
        return False
    top = str(results[0]).strip().lower()[:4000]
    if not re.match(r'mx\.google\.com\s*;', top):
        return False
    for clause in top.split(';')[1:]:
        clause = clause.strip()
        m = re.match(r'dmarc=pass\b', clause)
        if m:
            hf = re.search(r'\bheader\.from=([a-z0-9.-]+)', clause)
            if hf and registrable(hf.group(1)) == domain:
                return True
            continue
        if re.match(r'dkim=pass\b', clause):
            for sd in re.findall(r'\bheader\.(?:d=|i=[^@\s]*@)([a-z0-9.-]+)', clause):
                if registrable(sd) == domain:
                    return True
    return False


def scan(raws, site, reveal='', now_ms=None):
    """Codes of the given raw messages (newest first) for the site: [{domain, name, age, verified, match, code?}]."""
    now_ms = int(time.time() * 1000) if now_ms is None else now_ms
    want, reveal = registrable(site), registrable(reveal)
    out, withheld, seen = [], 0, set()
    for raw, internal_ms in raws:
        mail = BytesParser(policy=policy.default).parsebytes(raw)
        subject, body = str(mail.get('subject', '')), _text(mail)
        if not (mailstore.is_authentication(subject + '\n' + body) or mailstore.is_authentication(subject)):
            continue
        name, addr = parseaddr(str(mail.get('from', '')))
        domain = registrable(addr.rpartition('@')[2])
        code = extract(subject, body)
        if not domain or not code:
            continue
        if denied(domain):
            withheld += 1
            continue
        if (domain, code) in seen:
            continue
        seen.add((domain, code))
        ok = verified(mail, domain)
        match = ok and domain == want
        try:
            when = int(internal_ms) if internal_ms else int(parsedate_to_datetime(str(mail.get('date'))).timestamp() * 1000)
        except (TypeError, ValueError, IndexError):
            when = now_ms
        item = {'domain': domain, 'name': re.sub(r'\s+', ' ', name).strip()[:60], 'age': max(0, (now_ms - when) // 1000),
                'verified': ok, 'match': match}
        if match or (reveal and domain == reveal):
            item['code'] = code
        out.append(item)
    return {'site': want, 'codes': out, 'withheld': withheld}


class Codes:
    """The relay action `codes` of one handler: Gmail read token made on first use, calls limited per process."""

    def __init__(self, token, http, clock=time.time):
        self._token, self._http, self._clock, self._calls = token, http, clock, []

    def __call__(self, args):
        site = str(args.get('site') or '').strip().lower()
        reveal = str(args.get('reveal') or '').strip().lower()
        if not registrable(site) or (reveal and not registrable(reveal)):
            raise ValueError('bad site')
        if denied(site):
            return {'site': registrable(site), 'codes': [], 'withheld': 0, 'blocked': True}
        if self._token is None:
            raise ValueError('no_mail_access')
        now = self._clock()
        self._calls = [t for t in self._calls if now - t < RATE_SPAN]
        if len(self._calls) >= RATE:
            raise ValueError('rate_limited')
        self._calls.append(now)
        minutes = max(1, min(int(args.get('minutes') or WINDOW_MIN), WINDOW_MAX))
        import gmailsync  # the handler's module, imported late: the tests give their own http

        def no_wait(_seconds):  # the relay gives a call 30 s: a rate-limited Gmail is an answer, not a wait
            raise ValueError('mail_busy')
        gmail = gmailsync.Gmail(self._token, request=self._http, sleep=no_wait)
        q = f'after:{int(now) - minutes * 60} -in:sent -in:drafts -in:spam -in:trash -in:chats'
        listed = gmail.get('messages', q=q, maxResults=SCAN, includeSpamTrash='false')
        raws = []
        for m in (listed.get('messages') or [])[:SCAN]:
            try:
                got = gmail.raw(str(m.get('id', '')))
            except LookupError:  # deleted meanwhile
                continue
            raws.append((got['raw'], got.get('internalDate')))
        return scan(raws, site, reveal, int(now * 1000))

"""Writing mail from the Mail page: drafts at the provider, sending with a 10-second undo, marks (read, archive, trash, star).

Everything here happens only on the person's click in the page (home-relay action of that page); an agent never reaches
it. The provider (Gmail API) is the transport: a letter being written is a Gmail draft from its first save, so it is not
lost when the page closes, and it shows in Gmail as well. Sending queues the draft in the outbox for UNDO_SECONDS; the
handler's sender thread then sends it (drafts.send) unless the person pressed "Cancel" in time, which leaves the draft.

The local state of a letter being written (fields and attachments) lives in the person's store (tables compose and
outbox, attachments as blobs), so an autosave sends only the fields and the draft is rebuilt here with its attachments.

Token: only mail.compose + mail.modify of the person's shared account (module provider-accounts, narrowed refresh);
without that consent every write answers `needs_consent` and nothing else changes.
"""
from __future__ import annotations

import base64
import html as htmllib
import json
import re
import secrets
import sqlite3
import sys
import threading
import time
import urllib.parse
from email import policy
from email.message import EmailMessage
from email.parser import BytesParser
from email.utils import formataddr, getaddresses, make_msgid, formatdate

API = 'https://gmail.googleapis.com/gmail/v1/users/me/'
UPLOAD = 'https://gmail.googleapis.com/upload/gmail/v1/users/me/'
CAPABILITIES = ['mail.compose', 'mail.modify']
UNDO_SECONDS = 10
RECONCILE = 20                       # seconds between provider checks of a send with an unknown outcome
GRACE = 180                          # seconds after an unclear send before "not in Sent" counts as not sent
ATTACH_TOTAL = 20 * 1024 * 1024      # Gmail takes 25 MB per letter, encoding included
CHUNK_MAX = 512 * 1024               # bytes of one upload piece from the page (the site takes ~1 MB per sealed request)
FIELD_MAX = 512 * 1024               # characters of the text of a letter
RCPT_MAX = 100
MARKS = {'read': ([], ['UNREAD']), 'unread': (['UNREAD'], []), 'archive': ([], ['INBOX']), 'inbox': (['INBOX'], []),
         'star': (['STARRED'], []), 'unstar': ([], ['STARRED']), 'spam': (['SPAM'], ['INBOX']), 'notspam': (['INBOX'], ['SPAM'])}
ID_RE = re.compile(r'[A-Za-z0-9_-]{1,64}')
# Gmail draft ids: the classic r-123… and the newer s:123… (Gmail gives both); quoted into the API path (_did)
DRAFT_RE = re.compile(r'[A-Za-z0-9_-]{1,64}|s:[0-9]{1,40}')
SHA_RE = re.compile(r'[0-9a-f]{64}')


def schema(db):
    db.executescript('''
    CREATE TABLE IF NOT EXISTS compose(key TEXT PRIMARY KEY, account TEXT NOT NULL, draft_id TEXT, message_id TEXT,
        thread_id TEXT, fields TEXT NOT NULL DEFAULT '{}', attachments TEXT NOT NULL DEFAULT '[]', updated REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS compose_upload(key TEXT NOT NULL, upload TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL,
        size INTEGER NOT NULL, PRIMARY KEY(key, upload));
    CREATE TABLE IF NOT EXISTS card_alias(account TEXT NOT NULL, card TEXT NOT NULL, draft_id TEXT NOT NULL, PRIMARY KEY(account, card));
    CREATE TABLE IF NOT EXISTS outbox(key TEXT PRIMARY KEY, account TEXT NOT NULL, draft_id TEXT NOT NULL, due REAL NOT NULL,
        state TEXT NOT NULL, error TEXT NOT NULL DEFAULT '', sent_id TEXT NOT NULL DEFAULT '', updated REAL NOT NULL);
    ''')
    # the Message-ID of the letter as saved in its draft: how a send with an unknown outcome is found in Sent
    # 0.17.0 outbox.rev: the Gmail message id of the draft as queued (the sender refuses a draft changed after that);
    # outbox.thread: where a letter sent from a message card is shown
    for table, column, ddl in (('compose', 'mid', "TEXT NOT NULL DEFAULT ''"), ('outbox', 'mid', "TEXT NOT NULL DEFAULT ''"),
                               ('outbox', 'since', 'REAL NOT NULL DEFAULT 0'), ('outbox', 'rev', "TEXT NOT NULL DEFAULT ''"),
                               ('outbox', 'thread', "TEXT NOT NULL DEFAULT ''"),
                               ('outbox', 'chat_context', "TEXT NOT NULL DEFAULT ''"),
                               ('outbox', 'linked', 'INTEGER NOT NULL DEFAULT 0'),
                               # 0.21.1: who made the letter: '' = the person (page, or opened from Gmail), 'agent' = an agent's draft
                               ('compose', 'origin', "TEXT NOT NULL DEFAULT ''")):
        if column not in {r[1] for r in db.execute(f'PRAGMA table_info({table})')}:
            db.execute(f'ALTER TABLE {table} ADD COLUMN {column} {ddl}')
    db.commit()


class NeedsConsent(Exception):
    pass


class Uncertain(Exception):
    """The provider may or may not have done it (no answer, 5xx): a send is reconciled, never repeated blindly."""


class GmailWrite:
    """The few write calls of the Gmail API the page needs; retries rate limits, one re-auth on 401."""

    def __init__(self, token, request, sleep=time.sleep):
        self.token, self._request, self._sleep = token, request, sleep

    def call(self, method, path, body=None, upload=False, once=False):
        """once: a call that must not be repeated after an unclear outcome (sending) — a 5xx or a lost answer raises
        Uncertain instead of retrying; 401 (re-auth) and 429 (refused before work) are still retried."""
        url = (UPLOAD if upload else API) + path
        data, ctype = None, None
        if body is not None:
            data, ctype = json.dumps(body).encode(), 'application/json'
        retried = False
        for attempt in range(5):
            try:
                access = self.token()
            except PermissionError as exc:
                raise NeedsConsent(str(exc)) from exc
            headers = {'Authorization': 'Bearer ' + access}
            if ctype:
                headers['Content-Type'] = ctype
            try:
                status, out = self._request(method, url, headers, data)
            except Exception as exc:  # noqa: BLE001 - a lost connection or timeout
                if once:
                    raise Uncertain(type(exc).__name__) from exc
                if attempt == 4:
                    raise RuntimeError('provider unreachable') from exc
                self._sleep(min(16, 2 ** attempt))
                continue
            if status == 401 and not retried:
                retried = True
                invalidate = getattr(self.token, 'invalidate', None)
                if callable(invalidate):
                    invalidate(access)
                continue
            if status in (200, 204):
                return out if isinstance(out, dict) else {}
            if status == 403 and 'insufficient' in json.dumps(out).lower():
                raise NeedsConsent('the account did not allow writing mail')
            if status == 404:
                raise LookupError('gone at the provider')
            if once and status >= 500:
                raise Uncertain(f'provider {status}')
            if status in (429, 500, 502, 503, 504) or (status == 403 and 'rate' in json.dumps(out).lower()):
                self._sleep(min(16, 2 ** attempt))
                continue
            raise RuntimeError(f'provider {status}')
        raise RuntimeError('provider busy')

    @staticmethod
    def _did(draft_id):
        return urllib.parse.quote(draft_id, safe='')

    def draft_put(self, draft_id, raw, thread_id):
        msg = {'raw': base64.urlsafe_b64encode(raw).decode()}
        if thread_id:
            msg['threadId'] = thread_id
        if draft_id:
            return self.call('PUT', 'drafts/' + self._did(draft_id), {'id': draft_id, 'message': msg})
        return self.call('POST', 'drafts', {'message': msg})

    def draft_delete(self, draft_id):
        return self.call('DELETE', 'drafts/' + self._did(draft_id))

    def draft_send(self, draft_id):
        return self.call('POST', 'drafts/send', {'id': draft_id}, once=True)

    def sent_message(self, mid):
        """Provider identity of a sent letter; no write and no retry of sending."""
        q = urllib.parse.urlencode({'q': 'in:sent rfc822msgid:' + mid.strip('<>'), 'maxResults': 1})
        hits = self.call('GET', 'messages?' + q).get('messages') or []
        return hits[0] if hits else {}

    def find_sent(self, mid):
        """True when a sent letter with this Message-ID exists (Gmail search rfc822msgid)."""
        return bool(self.sent_message(mid))

    def draft_exists(self, draft_id):
        try:
            self.call('GET', 'drafts/' + self._did(draft_id) + '?format=minimal')
            return True
        except LookupError:
            return False

    def drafts(self, limit=50):
        data = self.call('GET', 'drafts?' + urllib.parse.urlencode({'maxResults': max(1, min(int(limit), 100))}))
        return data.get('drafts') or []

    def draft_meta(self, draft_id):
        q = urllib.parse.urlencode([('format', 'metadata'), ('metadataHeaders', 'To'), ('metadataHeaders', 'Subject')])
        return self.call('GET', f'drafts/{self._did(draft_id)}?' + q).get('message') or {}

    def draft_rev(self, draft_id):
        """The message id of the draft now (Gmail gives a draft a new one on every change); LookupError when gone."""
        return (self.call('GET', f'drafts/{self._did(draft_id)}?format=minimal').get('message') or {}).get('id') or ''

    def draft_raw(self, draft_id):
        return self.call('GET', f'drafts/{self._did(draft_id)}?format=raw')

    def modify(self, thread_id, add, remove):
        return self.call('POST', f'threads/{thread_id}/modify', {'addLabelIds': add, 'removeLabelIds': remove})

    def trash(self, thread_id, undo=False):
        return self.call('POST', f'threads/{thread_id}/{"untrash" if undo else "trash"}')

    def send_as(self):
        return self.call('GET', 'settings/sendAs').get('sendAs') or []


def _addresses(value, field):
    text = str(value or '')
    if re.search(r'[\r\n\x00]', text):
        raise ValueError('bad ' + field)
    out = []
    for name, addr in getaddresses([text]):
        addr = addr.strip()
        if not addr:
            continue
        if not re.fullmatch(r'[^@\s<>",;]+@[^@\s<>",;]+\.[^@\s<>",;]+', addr):
            raise ValueError('bad address: ' + addr[:80])
        out.append(formataddr((name.strip(), addr)) if name.strip() else addr)
    if len(out) > RCPT_MAX:
        raise ValueError('too many recipients')
    return out


def _page(fields):
    """The fields the page sees and sends back (the base* of a draft written elsewhere stay on the home server)."""
    return {k: v for k, v in fields.items() if not k.startswith('base')}


def _text_of_html(html):
    text = re.sub(r'(?is)<(script|style)\b.*?</\1\s*>', '', html or '')
    text = re.sub(r'(?i)<br\s*/?>|</(p|div|tr|li|h\d)>', '\n', text)
    text = re.sub(r'<[^>]+>', '', text)
    return re.sub(r'\n{3,}', '\n\n', htmllib.unescape(text)).strip()


def _html_of_text(text):
    out = []
    for part in re.split(r'(https?://[^\s<>"]+)', text):
        if re.match(r'https?://', part):
            out.append(f'<a href="{htmllib.escape(part, quote=True)}">{htmllib.escape(part)}</a>')
        else:
            out.append(htmllib.escape(part))
    return ''.join(out).replace('\n', '<br>\n')


class Composer:
    """State and actions of the letters a person writes; one per relay handler process."""

    def __init__(self, store, account, token=None, request=None, clock=time.time, sleep=time.sleep):
        self.store, self.db, self.account = store, store.db, account
        self.token, self._request, self.clock = token, request, clock
        self._gmail = GmailWrite(token, request, sleep) if token and request else None
        self._identity = None
        self._wake = threading.Event()
        schema(self.db)

    # -- helpers

    def gmail(self):
        if not self._gmail:
            raise NeedsConsent('writing is not set up for this mailbox')
        return self._gmail

    def identity(self):
        """(display name, signature html) of the account's own address (Gmail settings), cached per process."""
        if self._identity is None:
            name, sig = '', ''
            try:
                for one in self.gmail().send_as():
                    if str(one.get('sendAsEmail', '')).lower() == self.account:
                        name, sig = one.get('displayName') or '', one.get('signature') or ''
            except (RuntimeError, LookupError):
                pass
            self._identity = (name, sig)
        return self._identity

    def _row(self, key):
        if not isinstance(key, str) or not re.fullmatch(r'[a-f0-9]{32}', key):
            raise ValueError('bad letter')
        return self.db.execute('SELECT * FROM compose WHERE key=? AND account=?', (key, self.account)).fetchone()

    def _original(self, gid):
        if not gid:
            return None
        if not ID_RE.fullmatch(str(gid)):
            raise ValueError('bad message')
        row = self.db.execute('SELECT g.gmail_id, g.thread_id, m.* FROM gmail_messages g JOIN messages m ON m.id=g.message_id'
                              ' WHERE g.account=? AND g.gmail_id=?', (self.account, gid)).fetchone()
        if not row:
            raise LookupError('no message')
        if row['sensitive']:
            raise ValueError('protected message')
        return row

    def _headers_of(self, row):
        try:
            return BytesParser(policy=policy.default).parsebytes(self.store.read_blob(row['raw_sha256']), headersonly=True)
        except (OSError, ValueError):
            return {}

    # -- building the letter

    def build(self, fields, attachments):
        """(MIME bytes, own Message-ID) of the letter: text/plain + text/html (the text, the account's Gmail signature,
        the quote) — or, for a draft written elsewhere whose text and files are untouched, its original MIME with new
        address lines, subject, date and Message-ID."""
        if fields.get('base') and fields.get('text') == fields.get('base_text') and \
                sorted(a['sha'] for a in attachments) == sorted(fields.get('base_atts') or []):
            try:
                return self._rebuild_base(fields)
            except (OSError, ValueError):
                pass  # the original is unreadable: build anew from the text
        msg = EmailMessage(policy=policy.SMTP)
        name, sig = self.identity()
        msg['From'] = formataddr((name, self.account)) if name else self.account
        for field in ('to', 'cc', 'bcc'):
            addrs = _addresses(fields.get(field), field)
            if addrs:
                msg[field.capitalize()] = ', '.join(addrs)
        subject = str(fields.get('subject') or '')
        if re.search(r'[\r\n\x00]', subject):
            raise ValueError('bad subject')
        msg['Subject'] = subject[:500]
        msg['Date'] = formatdate(localtime=True)
        mid = make_msgid(domain=self.account.split('@')[-1])
        msg['Message-ID'] = mid
        text = str(fields.get('text') or '')[:FIELD_MAX]
        quote_text, quote_html = '', ''
        orig = self._original(fields.get('of')) if fields.get('of') else None
        if orig is not None:
            head = self._headers_of(orig)
            parent = orig['message_id'] or head.get('Message-ID', '')  # the letter answered (never this letter's own mid)
            if fields.get('kind') in ('reply', 'replyall') and parent:
                refs = ' '.join(x for x in [str(head.get('References') or '').strip(), parent] if x)
                msg['In-Reply-To'] = parent
                msg['References'] = refs[-4000:]
            when = orig['date'] or ''
            body = orig['body'] or _text_of_html(orig['html'])
            if fields.get('kind') == 'forward':
                block = (f"---------- Forwarded message ---------\nFrom: {orig['sender']}\nDate: {when}\n"
                         f"Subject: {orig['subject']}\nTo: {orig['recipients']}\n\n")
                quote_text = '\n\n' + block + body
                quote_html = ('<br><br><div>' + _html_of_text(block) + '</div>' +
                              ('<div>' + orig['html'] + '</div>' if orig['html'] else _html_of_text(body)))
            elif fields.get('quote', True):
                lead = f"{when}, {orig['sender']}:"
                quote_text = '\n\n' + lead + '\n' + '\n'.join('> ' + line for line in body.splitlines())
                quote_html = ('<br><br><div>' + htmllib.escape(lead) + '</div><blockquote style="margin:0 0 0 .8ex;'
                              'border-left:1px solid #ccc;padding-left:1ex">' + (orig['html'] or _html_of_text(body)) + '</blockquote>')
        if orig is None and fields.get('base_irt') and not re.search(r'[\r\n\x00]', fields['base_irt'] + fields.get('base_refs', '')):
            # a reply written elsewhere and edited here keeps its place in the conversation
            msg['In-Reply-To'] = fields['base_irt']
            if fields.get('base_refs'):
                msg['References'] = fields['base_refs'][-4000:]
        sig_text = ('\n\n-- \n' + _text_of_html(sig)) if sig and fields.get('signature', True) else ''
        sig_html = ('<br><br><div>' + sig + '</div>') if sig and fields.get('signature', True) else ''
        msg.set_content(text + sig_text + quote_text)
        msg.add_alternative('<div dir="auto">' + _html_of_text(text) + '</div>' + sig_html + quote_html, subtype='html')
        for att in attachments:
            data = self.store.read_blob(att['sha'])
            maintype, _, subtype = (att.get('type') or 'application/octet-stream').partition('/')
            if (maintype, subtype) == ('message', 'rfc822'):  # an attached letter goes as a letter, whole
                msg.add_attachment(BytesParser(policy=policy.default).parsebytes(data), filename=att.get('name') or 'message.eml')
            else:
                msg.add_attachment(data, maintype=maintype or 'application', subtype=subtype or 'octet-stream',
                                   filename=att.get('name') or 'file')
        return msg.as_bytes(), mid

    def _rebuild_base(self, fields):
        msg = BytesParser(policy=policy.SMTP).parsebytes(self.store.read_blob(fields['base']))
        name, _ = self.identity()
        for h in ('From', 'To', 'Cc', 'Bcc', 'Subject', 'Date', 'Message-ID'):
            del msg[h]
        msg['From'] = formataddr((name, self.account)) if name else self.account
        for field in ('to', 'cc', 'bcc'):
            addrs = _addresses(fields.get(field), field)
            if addrs:
                msg[field.capitalize()] = ', '.join(addrs)
        subject = str(fields.get('subject') or '')
        if re.search(r'[\r\n\x00]', subject):
            raise ValueError('bad subject')
        msg['Subject'] = subject[:500]
        msg['Date'] = formatdate(localtime=True)
        mid = make_msgid(domain=self.account.split('@')[-1])
        msg['Message-ID'] = mid
        return msg.as_bytes(), mid

    def _save(self, key, row, fields, attachments, origin=''):
        raw, mid = self.build(fields, attachments)
        orig = self._original(fields.get('of')) if fields.get('of') else None
        thread = row['thread_id'] if row and row['thread_id'] else (orig['thread_id'] if orig is not None and
                                                                     fields.get('kind') in ('reply', 'replyall') else None)
        try:
            out = self.gmail().draft_put(row['draft_id'] if row else None, raw, thread)
        except LookupError:  # deleted in Gmail meanwhile: a new draft
            out = self.gmail().draft_put(None, raw, thread)
        draft = out.get('id') or ''
        message = (out.get('message') or {}).get('id') or ''
        thread = (out.get('message') or {}).get('threadId') or thread or ''
        with self.db:
            self.db.execute('INSERT INTO compose(key,account,draft_id,message_id,thread_id,fields,attachments,updated,mid,origin) VALUES(?,?,?,?,?,?,?,?,?,?)'
                            ' ON CONFLICT(key) DO UPDATE SET draft_id=excluded.draft_id, message_id=excluded.message_id,'
                            ' thread_id=excluded.thread_id, fields=excluded.fields, attachments=excluded.attachments,'
                            ' updated=excluded.updated, mid=excluded.mid, origin=excluded.origin',  # any save names who made it last
                            (key, self.account, draft, message, thread, json.dumps(fields, ensure_ascii=False),
                             json.dumps(attachments), self.clock(), mid, origin))
        return {'key': key, 'draft': draft, 'thread': thread, 'attachments': self._public(attachments), 'saved': self.clock(),
                'revision': message}

    @staticmethod
    def _public(attachments):
        return [{'sha': a['sha'], 'name': a['name'], 'type': a['type'], 'size': a['size']} for a in attachments]

    def _check_rev(self, row, args):
        """0.17.0 (message card): `rev` = the Gmail message id of the draft the person sees. A draft changed or removed
        in Gmail or ✉ since is never overwritten, deleted or queued: `conflict` / `draft gone`, the page loads it again.
        Gmail has no conditional write (no compare-and-set): an outside change made between this check and the write
        is overwritten by it. The window is one request long; it is narrowed, not closed."""
        if 'rev' not in args:
            return
        rev = args['rev']
        if not row or not row['draft_id'] or not isinstance(rev, str) or not ID_RE.fullmatch(rev):
            raise ValueError('bad rev')
        try:
            now = self.gmail().draft_rev(row['draft_id'])
        except LookupError:
            raise ValueError('draft gone') from None
        if now != rev or row['message_id'] != rev:
            raise ValueError('conflict')

    def _waiting(self, key):
        row = self.db.execute("SELECT state FROM outbox WHERE key=?", (key,)).fetchone()
        return row and row['state'] in ('wait', 'sending', 'unknown', 'sent')

    # -- actions of the page

    def start(self, args):
        """A new letter: empty, or a reply / reply all / forward of a stored message (fields prepared here)."""
        kind = str(args.get('kind') or 'new')
        if kind not in ('new', 'reply', 'replyall', 'forward'):
            raise ValueError('bad kind')
        key = secrets.token_hex(16)
        fields = {'kind': kind, 'to': '', 'cc': '', 'bcc': '', 'subject': '', 'text': ''}
        attachments = []
        if kind != 'new':
            orig = self._original(args.get('of'))
            head = self._headers_of(orig)
            fields['of'] = orig['gmail_id']
            subject = orig['subject'] or ''
            if kind == 'forward':
                fields['subject'] = subject if re.match(r'(?i)^(fwd?|пересл)\s*:', subject) else 'Fwd: ' + subject
                attachments = [{'sha': a['sha256'], 'name': a['filename'], 'type': a['content_type'], 'size': a['size']}
                               for a in self.db.execute('SELECT sha256,filename,content_type,size FROM attachments WHERE message_id=?',
                                                        (orig['id'],))]
            else:
                fields['subject'] = subject if re.match(r'(?i)^(re|отв)\s*:', subject) else 'Re: ' + subject
                reply_to = str(head.get('Reply-To') or '') or orig['sender']
                mine = bool(orig['is_sent']) or any(a.lower() == self.account for _, a in getaddresses([orig['sender']]))
                to = [orig['recipients'] if mine else reply_to]
                fields['to'] = ', '.join(a for a in _addresses(', '.join(to), 'to'))
                if kind == 'replyall':
                    others = _addresses(', '.join([orig['recipients'], str(head.get('Cc') or '')]), 'cc')
                    taken = {getaddresses([a])[0][1].lower() for a in _addresses(fields['to'], 'to')} | {self.account}
                    fields['cc'] = ', '.join(a for a in others if getaddresses([a])[0][1].lower() not in taken)
        # forwarded attachments: the page hands their shas back with the first save
        return {'key': key, 'fields': fields, 'attachments': self._public(attachments), 'draft': '', 'saved': 0,
                'pending': [a['sha'] for a in attachments]}

    def save(self, args, origin=''):
        """Autosave / save: the fields of the page; the draft at the provider is created or replaced. `origin` is who saved
        it: '' the person (every save of the page makes the draft theirs), 'agent' only from relay.agent_compose_save."""
        key = str(args.get('key') or '')
        row = self._row(key)
        if self._waiting(key):
            raise ValueError('already sending')
        self._check_rev(row, args)
        given = args.get('fields') or {}
        if not isinstance(given, dict):
            raise ValueError('bad fields')
        fields = json.loads(row['fields']) if row else {}
        for k in ('kind', 'of', 'to', 'cc', 'bcc', 'subject', 'text', 'quote', 'signature'):
            if k in given:
                if k in ('kind', 'of') and row:  # what a letter answers is fixed at its first save
                    continue
                fields[k] = given[k] if isinstance(given[k], bool) else str(given[k])[:FIELD_MAX]
        if fields.get('kind') not in ('new', 'reply', 'replyall', 'forward'):
            raise ValueError('bad kind')
        attachments = json.loads(row['attachments']) if row else []
        if not row and isinstance(args.get('pending'), list):
            # the attachments of a forwarded message (shas of this mailbox only)
            for sha in args['pending'][:50]:
                one = self.db.execute('SELECT a.sha256,a.filename,a.content_type,a.size FROM attachments a JOIN messages m ON m.id=a.message_id'
                                      ' WHERE a.sha256=? AND m.account=? AND m.sensitive=0 LIMIT 1', (str(sha), self.account)).fetchone()
                if one:
                    attachments.append({'sha': one[0], 'name': one[1], 'type': one[2], 'size': one[3]})
        return self._save(key, row, fields, attachments, origin)

    def upload(self, args):
        """One piece of a file the person attaches (pieces in order); the last piece adds it to the draft."""
        key, upload = str(args.get('key') or ''), str(args.get('upload') or '')
        row = self._row(key)
        if not row:
            raise ValueError('save first')
        if self._waiting(key) or not re.fullmatch(r'[a-f0-9]{16}', upload):
            raise ValueError('bad upload')
        if args.get('last'):  # the last piece writes the draft
            self._check_rev(row, args)
        piece = base64.b64decode(str(args.get('data') or ''), validate=True)
        if len(piece) > CHUNK_MAX:
            raise ValueError('piece too big')
        name = re.sub(r'[\x00-\x1f\\/:*?"<>|]', '_', str(args.get('name') or 'file'))[:180] or 'file'
        ctype = str(args.get('type') or 'application/octet-stream')
        if not re.fullmatch(r'[a-z0-9.+-]+/[a-z0-9.+-]+', ctype.lower()):
            ctype = 'application/octet-stream'
        attachments = json.loads(row['attachments'])
        used = sum(a['size'] for a in attachments)
        with self.db:
            self.db.execute('INSERT OR IGNORE INTO compose_upload(key,upload,name,type,size) VALUES(?,?,?,?,0)', (key, upload, name, ctype))
        cur = self.db.execute('SELECT name,type,size FROM compose_upload WHERE key=? AND upload=?', (key, upload)).fetchone()
        part = self._part(key, upload)
        if int(args.get('offset', -1)) != cur['size']:
            raise ValueError('bad offset')
        if used + cur['size'] + len(piece) > ATTACH_TOTAL:
            self._drop_upload(key, upload)
            raise ValueError('too big')
        part.parent.mkdir(mode=0o700, exist_ok=True)
        with open(part, 'ab') as fh:
            if fh.tell() != cur['size']:  # the file and the row disagree (a crash between them): start this file again
                fh.close()
                self._drop_upload(key, upload)
                raise ValueError('bad offset')
            fh.write(piece)
        with self.db:
            self.db.execute('UPDATE compose_upload SET size=size+? WHERE key=? AND upload=?', (len(piece), key, upload))
        if not args.get('last'):
            return {'key': key, 'upload': upload, 'received': cur['size'] + len(piece)}
        sha = self.store._blob(part.read_bytes())
        attachments.append({'sha': sha, 'name': cur['name'], 'type': cur['type'], 'size': cur['size'] + len(piece)})
        self._drop_upload(key, upload)
        return self._save(key, row, json.loads(row['fields']), attachments)

    def _part(self, key, upload):
        return self.store.root / 'uploads' / f'{key}-{upload}.part'

    def _drop_upload(self, key, upload=None):
        with self.db:
            if upload:
                self.db.execute('DELETE FROM compose_upload WHERE key=? AND upload=?', (key, upload))
            else:
                self.db.execute('DELETE FROM compose_upload WHERE key=?', (key,))
        for part in (self.store.root / 'uploads').glob(f'{key}-{upload or "*"}.part'):
            try:
                part.unlink()
            except OSError:
                pass

    def detach(self, args):
        key, sha = str(args.get('key') or ''), str(args.get('sha') or '')
        row = self._row(key)
        if not row or not SHA_RE.fullmatch(sha) or self._waiting(key):
            raise ValueError('bad attachment')
        self._check_rev(row, args)
        attachments = [a for a in json.loads(row['attachments']) if a['sha'] != sha]
        return self._save(key, row, json.loads(row['fields']), attachments)

    def discard(self, args):
        key = str(args.get('key') or '')
        row = self._row(key)
        if self._waiting(key):
            raise ValueError('already sending')
        self._check_rev(row, args)
        if row and row['draft_id']:
            try:
                self.gmail().draft_delete(row['draft_id'])
            except LookupError:
                pass
        with self.db:
            self.db.execute('DELETE FROM compose WHERE key=?', (key,))
        self._drop_upload(key)
        return {'key': key, 'discarded': True}

    def send(self, args):
        """Save the last fields, then queue the draft: it goes out after UNDO_SECONDS unless `unsend` comes first."""
        # Only the human page supplies this; the relay never exposes compose_send to agents.
        context = args.get('chat_context')
        if context is not None:
            import relay
            import objlinks
            if (not isinstance(context, dict) or not objlinks.env_of()
                    or not relay.CHAT_ID.fullmatch(str(context.get('chat') or ''))
                    or not relay.PROJECT_ID.fullmatch(str(context.get('project') or ''))):
                raise ValueError('bad chat context')
            context = {'chat': context['chat'], 'project': context['project'],
                       'title': relay._chat_title(context.get('title'))}
        key = str(args.get('key') or '')
        saved = self.save(args) if args.get('fields') else None
        row = self._row(key)
        if not saved:
            self._check_rev(row, args)
        if not row or not row['draft_id']:
            raise ValueError('save first')
        fields = json.loads(row['fields'])
        if not (_addresses(fields.get('to'), 'to') or _addresses(fields.get('cc'), 'cc') or _addresses(fields.get('bcc'), 'bcc')):
            raise ValueError('no recipients')
        due = self.clock() + UNDO_SECONDS
        with self.db:
            cur = self.db.execute("INSERT INTO outbox(key,account,draft_id,due,state,updated,mid,rev,thread,chat_context) VALUES(?,?,?,?, 'wait', ?, ?, ?, ?, ?)"
                                  " ON CONFLICT(key) DO UPDATE SET draft_id=excluded.draft_id, due=excluded.due, state='wait',"
                                  " error='', updated=excluded.updated, mid=excluded.mid, rev=excluded.rev, thread=excluded.thread,"
                                  " chat_context=excluded.chat_context, linked=0"
                                  " WHERE outbox.state IN ('cancelled','failed')",
                                  (key, self.account, row['draft_id'], due, self.clock(), row['mid'] or '', row['message_id'] or '',
                                   row['thread_id'] or '', json.dumps(context) if context else ''))
            if not cur.rowcount:
                raise ValueError('already sending')
        self._wake.set()
        return {'key': key, 'state': 'wait', 'due': due, 'undo': UNDO_SECONDS,
                **({'draft': saved['draft'], 'revision': saved['revision']} if saved else {})}

    def unsend(self, args):
        key = str(args.get('key') or '')
        self._row(key)
        with self.db:
            cur = self.db.execute("UPDATE outbox SET state='cancelled', updated=? WHERE key=? AND account=? AND state='wait'",
                                  (self.clock(), key, self.account))
        state = self.db.execute('SELECT state FROM outbox WHERE key=?', (key,)).fetchone()
        return {'key': key, 'cancelled': bool(cur.rowcount), 'state': state['state'] if state else 'none'}

    def outbox(self, args):
        where, params = '', [self.account, self.clock() - 3600]
        if 'chat' in args:
            chat = args['chat']
            if not isinstance(chat, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,80}', chat):
                raise ValueError('bad chat')
            # Links may not exist in an older standalone archive. Never broaden a scoped request.
            if not self.db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chat_links'").fetchone():
                return {'items': []}
            # The original message also covers forwards, whose new Gmail thread differs from the source.
            where = (' AND EXISTS (SELECT 1 FROM compose c JOIN chat_links l ON l.account=c.account'
                     ' WHERE c.key=o.key AND c.account=o.account AND l.chat_id=? AND (l.thread_id=c.thread_id'
                     " OR l.thread_id IN (SELECT g.thread_id FROM gmail_messages g WHERE g.account=c.account"
                     " AND g.gmail_id=json_extract(c.fields,'$.of'))))")
            params.append(chat)
        rows = self.db.execute('SELECT o.key,o.state,o.error,o.due,o.updated,o.since FROM outbox o WHERE o.account=?'
                               " AND (o.state IN ('wait','sending','unknown') OR o.updated > ?)" + where +
                               ' ORDER BY o.updated DESC LIMIT 50', params).fetchall()
        now = self.clock()
        # ask: an unknown send the person may now settle by looking at Sent (compose_resolve)
        return {'items': [{**dict(r), 'ask': r['state'] == 'unknown' and now - (r['since'] or 0) >= GRACE} for r in rows]}

    def drafts(self, args):
        """Letters being written here (newest first), so the page can go on with one."""
        rows = self.db.execute('SELECT c.key, c.fields, c.attachments, c.draft_id, c.message_id, c.updated, c.origin FROM compose c'
                               ' LEFT JOIN outbox o ON o.key=c.key WHERE c.account=? AND (o.state IS NULL OR o.state IN'
                               " ('cancelled','failed')) ORDER BY c.updated DESC LIMIT 100", (self.account,)).fetchall()
        return {'drafts': [{'key': r['key'], 'fields': _page(json.loads(r['fields'])), 'attachments': self._public(json.loads(r['attachments'])),
                            'draft': r['draft_id'], 'message': r['message_id'], 'revision': r['message_id'], 'saved': r['updated'],
                            'origin': r['origin'] or 'page'} for r in rows]}

    def gmail_drafts(self, args):
        """The Drafts folder (drafts are not synced into the store): the newest drafts at the provider with their
        subject, recipients and snippet; `key` when the letter is being written here."""
        ours = {r['draft_id']: r['key'] for r in self.db.execute('SELECT draft_id, key FROM compose WHERE account=?', (self.account,))}
        items = []
        for d in self.gmail().drafts(limit=int(args.get('limit') or 50)):
            try:
                m = self.gmail().draft_meta(d['id'])
            except LookupError:
                continue
            head = {h.get('name', '').lower(): h.get('value', '') for h in (m.get('payload') or {}).get('headers') or []}
            items.append({'draft': d['id'], 'key': ours.get(d['id'], ''), 'subject': head.get('subject', ''), 'to': head.get('to', ''),
                          'snippet': htmllib.unescape(m.get('snippet') or ''), 'date': int(m.get('internalDate') or 0),
                          'thread': m.get('threadId') or ''})
        return {'drafts': items}

    def open_draft(self, args):
        """A draft from Gmail's Drafts (also one written elsewhere): its fields, to go on writing it here. While its text
        and files stay untouched, the original MIME (html, links, inline pictures) is what is saved and sent."""
        did = str(args.get('draft') or '')
        if not DRAFT_RE.fullmatch(did):
            raise ValueError('bad draft')
        row = self.db.execute('SELECT * FROM compose WHERE account=? AND draft_id=?', (self.account, did)).fetchone()
        data = self.gmail().draft_raw(did)
        message = data.get('message') or {}
        if row and row['message_id'] and row['message_id'] == message.get('id'):
            # the draft at the provider is still the one saved from here
            return {'key': row['key'], 'fields': _page(json.loads(row['fields'])), 'attachments': self._public(json.loads(row['attachments'])),
                    'draft': row['draft_id'], 'saved': row['updated'], 'revision': row['message_id'], 'thread': row['thread_id'] or ''}
        if row:
            # changed in Gmail since (every save there makes a new message): the provider's version wins
            if self._waiting(row['key']):
                raise ValueError('already sending')
            self._drop_upload(row['key'])
            with self.db:
                self.db.execute('DELETE FROM compose WHERE key=?', (row['key'],))
        raw = base64.urlsafe_b64decode((message.get('raw') or '') + '==')
        if not raw:
            raise LookupError('no draft')
        mail = BytesParser(policy=policy.default).parsebytes(raw)
        base = self.store._blob(raw)
        attachments = []
        for part in mail.iter_attachments():
            if part.get_content_maintype() in ('message', 'multipart'):
                payload = part.get_payload()[0].as_bytes() if part.get_content_type() == 'message/rfc822' and part.get_payload() \
                    else part.as_bytes()  # an attached letter keeps its whole MIME
                name, ctype = part.get_filename() or 'message.eml', 'message/rfc822'
            else:
                payload = part.get_payload(decode=True) or b''
                name, ctype = part.get_filename() or 'file', part.get_content_type()
            attachments.append({'sha': self.store._blob(payload), 'name': name, 'type': ctype, 'size': len(payload)})
        body = mail.get_body(('plain', 'html'))
        text = ''
        if body is not None:
            text = body.get_content() if body.get_content_type() == 'text/plain' else _text_of_html(body.get_content())
        # base*: kept here only (never sent to the page)
        fields = {'kind': 'new', 'to': str(mail.get('To') or ''), 'cc': str(mail.get('Cc') or ''), 'bcc': str(mail.get('Bcc') or ''),
                  'subject': str(mail.get('Subject') or ''), 'text': text, 'quote': False, 'signature': False,
                  'base': base, 'base_text': text, 'base_atts': sorted(a['sha'] for a in attachments),
                  'base_irt': str(mail.get('In-Reply-To') or '').strip(), 'base_refs': str(mail.get('References') or '').strip()}
        key = secrets.token_hex(16)
        with self.db:
            self.db.execute('INSERT INTO compose(key,account,draft_id,message_id,thread_id,fields,attachments,updated) VALUES(?,?,?,?,?,?,?,?)',
                            (key, self.account, did, message.get('id') or '', message.get('threadId') or '',
                             json.dumps(fields, ensure_ascii=False), json.dumps(attachments), self.clock()))
        return {'key': key, 'fields': _page(fields), 'attachments': self._public(attachments), 'draft': did, 'saved': self.clock(),
                'revision': message.get('id') or '', 'thread': message.get('threadId') or ''}

    def card(self, args):
        """0.17.0 live state of a draft shown as a message card (ui.messageCard): a send of it from here (wait / sending
        / unknown / sent), else the draft at the provider. With `rev` only a check (nothing changes here): `draft` while
        unchanged, `changed` (with the new `revision`) after an edit in Gmail or ✉. Without `rev` the draft is opened for
        writing (compose_open). A draft gone without a send from here is `unavailable` (deleted, or sent outside CO):
        it is never reported as sent."""
        did = str(args.get('draft') or '')
        if not DRAFT_RE.fullmatch(did):
            raise ValueError('bad draft')
        if 'rev' in args and (not isinstance(args['rev'], str) or not ID_RE.fullmatch(args['rev'])):
            raise ValueError('bad rev')
        did = self._card_draft(did)
        o = self.db.execute('SELECT key,state,error,due,updated,sent_id,thread,chat_context,linked FROM outbox WHERE account=? AND draft_id=?'
                            ' ORDER BY updated DESC LIMIT 1', (self.account, did)).fetchone()
        if o and o['state'] in ('wait', 'sending', 'unknown', 'sent'):
            return {'state': o['state'], 'key': o['key'], 'draft': did, 'due': o['due'], 'updated': o['updated'],
                    'thread': o['thread'], 'sent': o['sent_id'],
                    'filing': ('linked' if o['linked'] else 'pending') if o['chat_context'] else ''}
        failed = {'failed': o['error'] or 'failed'} if o and o['state'] == 'failed' else {}
        try:
            if 'rev' in args:
                now = self.gmail().draft_rev(did)
                return {'state': 'draft' if now == args['rev'] else 'changed', 'draft': did, 'revision': now, **failed}
            return {'state': 'draft', **self.open_draft({'draft': did}), **failed}
        except LookupError:
            return {'state': 'unavailable', 'draft': did}

    def _card_draft(self, ident):
        """The Gmail draft of a card: the marker names the draft id, or the Gmail message id of the draft as written by
        the agent (gmail-draft over IMAP knows only that). A message id is resolved once through the Drafts list and
        remembered here, since every save of the draft gives it a new message id while its draft id stays."""
        hit = self.db.execute('SELECT draft_id FROM card_alias WHERE account=? AND card=?', (self.account, ident)).fetchone()
        if hit:
            return hit[0]
        if self.db.execute('SELECT 1 FROM outbox WHERE account=? AND draft_id=? UNION SELECT 1 FROM compose WHERE account=? AND draft_id=?',
                           (self.account, ident, self.account, ident)).fetchone():
            return ident
        try:
            self.gmail().draft_rev(ident)
            return ident
        except LookupError:
            pass
        for d in self.gmail().drafts(limit=100):
            if (d.get('message') or {}).get('id') == ident and DRAFT_RE.fullmatch(str(d.get('id') or '')):
                with self.db:
                    self.db.execute('INSERT OR IGNORE INTO card_alias(account, card, draft_id) VALUES(?,?,?)', (self.account, ident, d['id']))
                return d['id']
        return ident  # not found: the card says the draft is gone

    def mark(self, args):
        """read / unread / archive / inbox / star / unstar / spam / notspam / trash / untrash of a whole thread."""
        tid, what = str(args.get('thread') or ''), str(args.get('mark') or '')
        if not ID_RE.fullmatch(tid):
            raise ValueError('bad thread')
        if what in ('trash', 'untrash'):
            self.gmail().trash(tid, undo=what == 'untrash')
            add, remove = (['TRASH'], ['INBOX']) if what == 'trash' else ([], ['TRASH'])
        elif what in MARKS:
            add, remove = MARKS[what]
            self.gmail().modify(tid, add, remove)
        else:
            raise ValueError('bad mark')
        # the store follows at once; the next sync confirms it from the provider
        with self.db:
            for r in self.db.execute('SELECT gmail_id, labels FROM gmail_messages WHERE account=? AND thread_id=? AND gone=0',
                                     (self.account, tid)).fetchall():
                labels = [l for l in json.loads(r['labels'] or '[]') if l not in remove]
                labels += [l for l in add if l not in labels]
                if what == 'untrash' and 'INBOX' not in labels and 'SENT' not in labels:
                    labels.append('INBOX')
                self.db.execute('UPDATE gmail_messages SET labels=? WHERE account=? AND gmail_id=?',
                                (json.dumps(labels), self.account, r['gmail_id']))
        return {'thread': tid, 'mark': what}

    # -- the sender (own thread and SQLite connection)

    def run_sender(self, db_path, stop=None):
        db = sqlite3.connect(db_path, timeout=10)
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA busy_timeout=10000')
        stop = stop or threading.Event()

        def recover():
            # a letter caught mid-send (a restart, or a database error after the claim) is never sent again blindly:
            # only this thread sends, so any 'sending' row here is stale and its fate is asked first
            with db:
                db.execute("UPDATE outbox SET state='unknown', error='interrupted', since=updated, updated=0"
                           " WHERE state='sending' AND account=?", (self.account,))
        try:
            recover()
            stale = False
        except Exception:  # noqa: BLE001 - tried again in the loop
            stale = True
        while not stop.is_set():
            wait = 30.0
            try:
                if stale:
                    recover()
                    stale = False
                self.send_due(db)
                self.reconcile(db)
                self.link_sent(db)
                nxt = db.execute("SELECT MIN(due) FROM outbox WHERE state='wait' AND account=?", (self.account,)).fetchone()[0]
                if db.execute("SELECT 1 FROM outbox WHERE state='unknown' AND account=? LIMIT 1", (self.account,)).fetchone():
                    nxt = min(nxt or 1e18, self.clock() + RECONCILE)
                wait = max(0.2, min(30.0, (nxt - self.clock()) if nxt else 30.0))
            except Exception as exc:  # noqa: BLE001 - a locked or busy database: the sender lives on and tries again
                print(f'compose sender: {type(exc).__name__}: {exc}', file=sys.stderr, flush=True)
                stale, wait = True, 5.0
            self._wake.wait(wait)
            self._wake.clear()
        db.close()

    def send_due(self, db):
        now = self.clock()
        for r in db.execute("SELECT key FROM outbox WHERE state='wait' AND due<=? AND account=?", (now, self.account)).fetchall():
            # claim only a row still due now: after a cancel and a new Send meanwhile its due is later
            with db:
                took = db.execute("UPDATE outbox SET state='sending', updated=? WHERE key=? AND state='wait' AND due<=?",
                                  (now, r['key'], now)).rowcount
                one = db.execute('SELECT draft_id, rev FROM outbox WHERE key=?', (r['key'],)).fetchone() if took else None
            if not took:
                continue  # cancelled (or sent again) at the last moment
            draft_id = one['draft_id']
            if one['rev']:
                # 0.17.0: what goes out is the draft the person saw; changed meanwhile in Gmail or ✉ = not sent
                try:
                    error = 'changed outside' if self.gmail().draft_rev(draft_id) != one['rev'] else ''
                except LookupError:
                    error = 'draft gone'
                except Exception as exc:  # noqa: BLE001 - nothing was sent: a definite failure, the draft stays
                    error = 'check failed: ' + str(exc)[:150]
                if error:
                    with db:
                        db.execute("UPDATE outbox SET state='failed', error=?, updated=? WHERE key=?", (error, self.clock(), r['key']))
                    continue
            try:
                out = self.gmail().draft_send(draft_id)
            except NeedsConsent:
                with db:
                    db.execute("UPDATE outbox SET state='failed', error='needs_consent', updated=? WHERE key=?", (self.clock(), r['key']))
            except LookupError:  # a send is never repeated, so a missing draft was removed in Gmail, not sent by us
                with db:
                    db.execute("UPDATE outbox SET state='failed', error='draft gone', updated=? WHERE key=?", (self.clock(), r['key']))
            except Uncertain as exc:
                # maybe sent (a lost answer or a 5xx): asked from the provider before anything else
                with db:
                    db.execute("UPDATE outbox SET state='unknown', error=?, since=?, updated=? WHERE key=?",
                               (str(exc)[:200], now, self.clock(), r['key']))
            except Exception as exc:  # noqa: BLE001 - a definite refusal: the person sees it and the draft stays
                with db:
                    db.execute("UPDATE outbox SET state='failed', error=?, updated=? WHERE key=?", (str(exc)[:200], self.clock(), r['key']))
            else:
                # sent: a database error here propagates, the row stays 'sending', and the sender loop turns it into
                # 'unknown' (settled by the Message-ID in Sent) — never into 'failed', which would allow a resend
                with db:
                    if db.execute("UPDATE outbox SET state='sent', sent_id=?, thread=?, updated=? WHERE key=? AND state='sending'",
                                  (out.get('id') or '', out.get('threadId') or '', self.clock(), r['key'])).rowcount:
                        db.execute('DELETE FROM compose WHERE key=?', (r['key'],))

    def reconcile(self, db):
        """Letters whose send outcome is unknown, asked at most every RECONCILE seconds: sent when the letter's own
        Message-ID is found in Sent. Nothing else settles it automatically (neither time nor the draft being there or
        gone): after GRACE the page asks the person, who looks at Sent and answers (`compose_resolve`)."""
        now = self.clock()
        for r in db.execute("SELECT key, mid FROM outbox WHERE state='unknown' AND updated<=? AND account=?",
                            (now - RECONCILE, self.account)).fetchall():
            try:
                found = self.gmail().sent_message(r['mid']) if r['mid'] else {}
            except Exception:  # noqa: BLE001 - still unclear: ask again later
                found = False
            with db:
                # only the same unknown send (the person may have answered and reopened the letter meanwhile)
                if found and db.execute("UPDATE outbox SET state='sent', sent_id=?, thread=?, updated=? WHERE key=? AND state='unknown' AND mid=?",
                                        (found.get('id') or '', found.get('threadId') or '', now, r['key'], r['mid'])).rowcount:
                    db.execute('DELETE FROM compose WHERE key=?', (r['key'],))
                else:
                    db.execute("UPDATE outbox SET updated=? WHERE key=? AND state='unknown'", (now, r['key']))

    def link_sent(self, db):
        """Retry only filing after send; a failed link never changes a sent outcome or resends mail."""
        import relay
        import objlinks
        env = objlinks.env_of()
        if not env:
            return
        for row in db.execute("SELECT key,thread,sent_id,mid,chat_context FROM outbox WHERE account=?"
                              " AND state='sent' AND chat_context<>'' AND linked=0", (self.account,)).fetchall():
            try:
                context = json.loads(row['chat_context'])
                # Manual resolution and older pending rows need the provider's final thread, not a draft id.
                tid, sent_id = row['thread'], row['sent_id']
                if not tid or not sent_id:
                    found = self.gmail().sent_message(row['mid']) if row['mid'] else {}
                    tid, sent_id = found.get('threadId') or '', found.get('id') or ''
                if not ID_RE.fullmatch(tid) or not ID_RE.fullmatch(sent_id):
                    continue
                # Make a new/forwarded sent thread visible immediately, using the normal guarded importer.
                # This opens its own Store on the sender thread; never use the UI connection across threads.
                if not db.execute('SELECT 1 FROM gmail_messages WHERE account=? AND gmail_id=? AND gone=0',
                                  (self.account, sent_id)).fetchone():
                    import gmailsync
                    from mailstore import Store
                    store = Store(self.store.root)
                    try:
                        result = dict(stored=0, vanished=0, redacted=0, tainted=0)
                        gmailsync._fetch_and_store(store, gmailsync.Gmail(self.token, request=self._request),
                                                  self.account, [sent_id], result)
                        if not result['stored']:
                            raise RuntimeError('sent message not indexed yet')
                    finally:
                        store.close()
                relay.store_link(db, self.account, env, tid, context['chat'], context['title'],
                                 context['project'], f'person:{env}')
                with db:
                    db.execute('UPDATE outbox SET linked=1, thread=? WHERE key=? AND account=?',
                               (tid, row['key'], self.account))
            except Exception as exc:
                db.rollback()
                print(f'compose filing: {type(exc).__name__}', file=sys.stderr, flush=True)

    def resolve(self, args):
        """The person's answer about a send whose outcome stayed unknown: sent (looked in Sent) or not sent (the draft
        may be sent again). Only for an unknown send, and only after GRACE."""
        key = str(args.get('key') or '')
        self._row(key)
        sent = args.get('sent')
        if not isinstance(sent, bool):
            raise ValueError('bad answer')
        with self.db:
            cur = self.db.execute("UPDATE outbox SET state=?, error=?, updated=? WHERE key=? AND account=? AND state='unknown' AND since<=?",
                                  ('sent' if sent else 'failed', '' if sent else 'not sent', self.clock(), key, self.account,
                                   self.clock() - GRACE))
            if not cur.rowcount:
                raise ValueError('not now')
            if sent:
                self.db.execute("UPDATE outbox SET thread='' WHERE key=?", (key,))
                self.db.execute('DELETE FROM compose WHERE key=?', (key,))
        return {'key': key, 'state': 'sent' if sent else 'failed'}

    def handle(self, action, args):
        fn = {'compose_start': self.start, 'compose_save': self.save, 'compose_upload': self.upload,
              'compose_detach': self.detach, 'compose_discard': self.discard, 'compose_send': self.send,
              'compose_unsend': self.unsend, 'compose_outbox': self.outbox, 'compose_drafts': self.drafts,
              'compose_open': self.open_draft, 'compose_gmail_drafts': self.gmail_drafts, 'compose_resolve': self.resolve, 'compose_card': self.card,
              'mark': self.mark}.get(action)
        if not fn:
            raise ValueError('unknown action')
        try:
            return fn(args)
        except NeedsConsent:
            raise ValueError('needs_consent')


ACTIONS = ('compose_start', 'compose_save', 'compose_upload', 'compose_detach', 'compose_discard', 'compose_send',
           'compose_unsend', 'compose_outbox', 'compose_drafts', 'compose_open', 'compose_gmail_drafts', 'compose_resolve',
           'compose_card', 'mark')

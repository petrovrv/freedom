"""Web consent of provider-accounts on the home server: a person connects their own account from any device (0.2.0).

The person's page (ui/connect.html, any browser) talks to this service through their home-relay worker (end-to-end
encrypted, the site is only the postman):

  start  {provider, want[, reconnect]} -> the provider's consent address; the redirect is the install's own site
                               (https://<site>/x/provider-accounts/connect), PKCE verifier and state stay here
  finish {state, code}      -> the code is exchanged here with the verifier and the web client's secret, the account is
                               checked and the refresh token goes straight into the person's encrypted credential
  status {}                 -> account, granted capabilities, whether web consent is set up (no secrets)

The site sees the code on its way back from Google, but a code is useless without the verifier and the client secret,
which never leave this host; the refresh token never leaves it either.

Runs as root (systemd unit freedom-accountd.service), listens on /run/freedom-accounts/accountd.sock. Who asks is
decided by the kernel, not by the request: the peer's uid must be the person user aiwb-<slug> (module services and the
home-relay worker of that person run as it), so a person can only ever start or finish a consent of their own slug. The
environment of the person is the one their home-relay worker is bound to (/etc/home-relay/<slug>.env, root-owned).

Web client: /etc/credstore.encrypted/account-web.<provider>.cred (credential name account-web, JSON client_id,
client_secret, redirect_uri), written by `accountctl.py web-client`.
"""
from __future__ import annotations

import hmac
import json
import os
try:
    import pwd
except ImportError:  # tests on a PC; the service runs on Linux
    pwd = None
import re
import socket
import socketserver
import struct
import subprocess
import sys
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE / 'hub'))
import accounts  # noqa: E402
import accountctl  # noqa: E402

SOCKET = '/run/freedom-accounts/accountd.sock'
CREDSTORE = '/etc/credstore.encrypted'
RELAY_CONF = '/etc/home-relay'
WEB_NAME = 'account-web'
PENDING_TTL = 900            # seconds a consent may stay open
STARTS_PER_HOUR = 20         # consents a person may open per hour
REQUEST_MAX = 16384
PERSON = re.compile(r'^aiwb-([a-z][a-z0-9-]{0,20})$')
STATE_RE = re.compile(r'^[A-Za-z0-9_-]{8,128}$')
CODE_RE = re.compile(r'^[A-Za-z0-9/_.~+-]{8,1024}$')
CAP_RE = re.compile(r'^[a-z]+\.[a-z]+$')
CONNECT_PATH = '/x/provider-accounts/connect'


class Refused(Exception):
    """A short code for the page (never secrets, never provider text)."""


def web_cred_path(provider):
    return f'{CREDSTORE}/{WEB_NAME}.{provider}.cred'


def decrypt(path, name):
    return json.loads(subprocess.run(['systemd-creds', 'decrypt', '--name=' + name, path, '-'],
                                     check=True, capture_output=True, timeout=30).stdout)


def web_client(provider, read=decrypt):
    path = web_cred_path(provider)
    if not os.path.exists(path):
        raise Refused('web_not_set_up')
    try:
        data = read(path, WEB_NAME)
    except Exception:
        raise Refused('web_not_set_up') from None
    redirect = str(data.get('redirect_uri') or '')
    if not data.get('client_id') or not data.get('client_secret') or not re.fullmatch(
            r'https://[A-Za-z0-9.-]+(:\d+)?' + re.escape(CONNECT_PATH), redirect):
        raise Refused('web_not_set_up')
    return data


def relay_env(slug, root=RELAY_CONF):
    """The environment the person's home-relay worker is bound to (root-owned env file of relayctl pair)."""
    try:
        text = Path(f'{root}/{slug}.env').read_text(encoding='utf-8')
    except OSError:
        raise Refused('not_bound') from None
    m = re.search(r'^AIWB_ENV=([a-z0-9][a-z0-9_-]{0,39})\s*$', text, re.M)
    if not m:
        raise Refused('not_bound')
    return m.group(1)


def host_op(job):
    """One locked read or change of the person's record and credential (accountctl.HOST_PY, run locally as root)."""
    proc = subprocess.run([sys.executable, '-I', '-c', accountctl.HOST_PY], input=json.dumps(job).encode(),
                          capture_output=True, timeout=60)
    if proc.returncode:
        err = proc.stderr.decode(errors='replace')
        if 'changed during this consent' in err:
            raise Refused('changed')
        if 'does not include the earlier ones' in err:
            raise Refused('scopes_lost')
        if 'belongs to another environment' in err:
            raise Refused('not_bound')
        if ', not ' in err and 'nothing changed' in err:
            raise Refused('wrong_account')
        raise Refused('save_failed')
    return json.loads(proc.stdout)


def after_save(slug, provider, run=subprocess.run):
    """The person's home-relay worker loads the credential for the module handlers (drop-in of relayctl); write it for a
    credential that is new and restart, a few seconds later, the worker and the running services that load the file, so
    they mint tokens from the new grant. Late: the worker still has to hand this answer back to the page."""
    cred = accountctl.cred_path(slug, provider)
    want = {}
    for spec_file in sorted(Path(RELAY_CONF, 'modules.d').glob('*.json')):
        try:
            spec = json.loads(spec_file.read_text(encoding='utf-8'))
        except (OSError, ValueError):
            continue
        for name, path in (spec.get('credentials') or {}).items():
            if re.fullmatch(r'[a-z][a-z0-9_-]{0,30}', str(name)) and name != 'relay':
                want.setdefault(name, str(path).replace('{slug}', slug))
    have = [(n, p) for n, p in sorted(want.items()) if re.fullmatch(r'/etc/credstore\.encrypted/[A-Za-z0-9_.-]+\.cred', p)
            and os.path.exists(p)]
    drop_dir = Path(f'/etc/systemd/system/home-relay@{slug}.service.d')
    drop = drop_dir / 'credentials.conf'
    body = ('[Service]\n' + ''.join(f'LoadCredentialEncrypted={n}:{p}\n' for n, p in have)) if have else ''
    old = drop.read_text(encoding='utf-8') if drop.exists() else ''
    if body != old and Path(f'{RELAY_CONF}/{slug}.env').exists():
        drop_dir.mkdir(parents=True, exist_ok=True)
        if body:
            drop.write_text(body, encoding='utf-8')
        else:
            drop.unlink()
        run(['systemctl', 'daemon-reload'], check=False, capture_output=True, timeout=60)
    units = []
    listed = run(['systemctl', 'list-units', '--state=active,activating,reloading', '--plain', '--no-legend', '--type=service'],
                 capture_output=True, timeout=30, check=False)
    for line in (listed.stdout or b'').decode(errors='replace').splitlines():
        unit = line.split(' ')[0]
        if not unit.endswith('.service'):
            continue
        inst = unit.split('@', 1)[1].removesuffix('.service') if '@' in unit else ''
        text = run(['systemctl', 'cat', unit], capture_output=True, timeout=30, check=False).stdout or b''
        text = text.decode(errors='replace').replace('%i', inst)
        if re.search(r'^LoadCredentialEncrypted=[^:\n]*:' + re.escape(cred) + r'\s*$', text, re.M) or unit == f'home-relay@{slug}.service':
            units.append(unit)
    if units:
        run(['systemd-run', '--on-active=6', '--collect', '--quiet', '/usr/bin/systemctl', 'try-restart', *sorted(set(units))],
            check=False, capture_output=True, timeout=30)
    return units


class Service:
    """The consents in progress (in memory: a restart only closes the open ones) and the three operations."""

    def __init__(self, host=host_op, client=web_client, env_of=relay_env, http=None, exists=os.path.exists,
                 saved=after_save, clock=time.time):
        self.host, self.client, self.env_of, self.http, self.exists = host, client, env_of, http, exists
        self.saved, self.clock = saved, clock
        self.pending = {}            # slug -> open consent
        self.starts = {}             # slug -> times of recent starts
        self.lock = threading.Lock()

    def handle(self, slug, req):
        op = req.get('op')
        prov = accounts.provider(str(req.get('provider') or 'google'))
        if prov.name != 'google':
            raise Refused('provider_not_supported')
        if op == 'status':
            return self.status(slug, prov)
        if op == 'start':
            return self.start(slug, prov, req.get('want'), req.get('reconnect') is True)
        if op == 'finish':
            return self.finish(slug, prov, req.get('state'), req.get('code'))
        raise Refused('bad_request')

    def _record(self, slug):
        env = self.env_of(slug)
        record = self.host({'op': 'read', 'slug': slug})
        if record.get('env') and record['env'] != env:
            raise Refused('not_bound')
        return env, record

    def status(self, slug, prov):
        env, record = self._record(slug)
        have = record.get('providers', {}).get(prov.name) or {}
        connected = bool(have.get('scopes')) and self.exists(accountctl.cred_path(slug, prov.name))
        try:
            self.client(prov.name)
            web = True
        except Refused:
            web = False
        return {'provider': prov.name, 'env': env, 'account': have.get('account') or record.get('account') or '',
                'connected': connected, 'capabilities': prov.granted(have.get('scopes', [])) if connected else [],
                'known': sorted(prov.capabilities), 'updated': have.get('updated') or '', 'web': web}

    def start(self, slug, prov, want, reconnect=False):
        if not isinstance(want, list) or not 0 < len(want) <= len(prov.capabilities) or \
                not all(isinstance(c, str) and CAP_RE.match(c) for c in want):
            raise Refused('bad_want')
        caps = sorted(set(want))
        try:
            prov.scopes(caps)
        except ValueError:
            raise Refused('bad_want') from None
        env, record = self._record(slug)
        have = record.get('providers', {}).get(prov.name) or {}
        account = (have.get('account') or record.get('account') or '').strip().lower()
        if not account:
            # the account must come from the home side (accountctl expect, calctl add, an earlier connect): whoever
            # controls the site can act as a page, and must not bind their own Google account to this person
            raise Refused('not_expected')
        present = self.exists(accountctl.cred_path(slug, prov.name))
        granted = prov.granted(have.get('scopes', [])) if present else []
        # reconnect: a grant revoked at Google still looks granted here; ask again for everything
        lacking = sorted(set(caps) - set(granted)) if not reconnect else caps
        if not lacking:
            return {'already': True, 'account': account, 'capabilities': granted}
        now = self.clock()
        with self.lock:
            recent = [t for t in self.starts.get(slug, []) if t > now - 3600]
            if len(recent) >= STARTS_PER_HOUR:
                raise Refused('too_many')
            self.starts[slug] = recent + [now]
        client = self.client(prov.name)
        # the whole set (granted + new): the save refuses a grant that lost earlier capabilities
        request = sorted(set(granted) | set(lacking))
        url, state, verifier = prov.auth_request(client['client_id'], client['redirect_uri'], request, login_hint=account)
        with self.lock:
            self.pending[slug] = {'provider': prov.name, 'state': state, 'verifier': verifier, 'rev': record.get('rev', 0),
                                  'env': env, 'want': caps, 'client_id': client['client_id'], 'until': now + PENDING_TTL}
        return {'url': url, 'account': account, 'request': request}

    def finish(self, slug, prov, state, code):
        if not isinstance(state, str) or not STATE_RE.match(state) or not isinstance(code, str) or not CODE_RE.match(code):
            raise Refused('bad_request')
        with self.lock:
            p = self.pending.pop(slug, None)  # one use, whatever happens next (a wrong state closes it too)
            if not p or p['provider'] != prov.name or not hmac.compare_digest(p['state'], state):
                raise Refused('no_consent')
        if self.clock() > p['until']:
            raise Refused('expired')
        client = self.client(prov.name)
        if client['client_id'] != p['client_id']:
            raise Refused('changed')
        try:
            tok = prov.exchange(client['client_id'], client['client_secret'], client['redirect_uri'], code, p['verifier'],
                                request=self.http)
        except PermissionError:
            raise Refused('exchange_failed') from None
        if not tok.get('refresh_token'):
            raise Refused('no_refresh_token')
        try:
            email = prov.identity(tok['access_token'], request=self.http)
        except PermissionError:
            raise Refused('identity_failed') from None
        env, record = self._record(slug)
        have = record.get('providers', {}).get(prov.name) or {}
        known = (have.get('account') or record.get('account') or '').strip().lower()
        if not known or email != known:
            raise Refused('wrong_account' if known else 'not_expected')
        scopes = set(tok.get('scope', '').split())
        if have.get('scopes') and not set(have['scopes']) <= scopes:
            raise Refused('scopes_lost')
        path = accountctl.cred_path(slug, prov.name)
        granted = prov.granted(scopes)
        entry = {'account': email, 'credential': path, 'scopes': sorted(scopes), 'capabilities': granted,
                 'updated': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'via': 'web'}
        job = {'op': 'save', 'slug': slug, 'provider': prov.name, 'env': env, 'account': email, 'rev': p['rev'], 'entry': entry,
               'cred': {'client_id': client['client_id'], 'client_secret': client['client_secret'],
                        'refresh_token': tok['refresh_token'], 'account': email, 'provider': prov.name, 'scopes': sorted(scopes)}}
        del tok
        self.host(job)
        del job
        try:
            self.saved(slug, prov.name)
        except Exception as exc:  # the grant is saved; services pick it up at their next start
            print(f'after_save {slug}: {type(exc).__name__}', file=sys.stderr, flush=True)
        return {'account': email, 'capabilities': granted, 'refused': sorted(set(p['want']) - set(granted))}


def peer_slug(sock, getpw=None):
    """The person behind a connection: the kernel's uid of the peer must be aiwb-<slug>."""
    creds = sock.getsockopt(socket.SOL_SOCKET, getattr(socket, "SO_PEERCRED", 17), struct.calcsize('3i'))
    _pid, uid, _gid = struct.unpack('3i', creds)
    try:
        name = (getpw or pwd.getpwuid)(uid).pw_name
    except KeyError:
        return None
    m = PERSON.match(name)
    return m.group(1) if m else None


def serve_one(service, slug, raw):
    try:
        req = json.loads(raw)
        if not isinstance(req, dict):
            raise ValueError
    except ValueError:
        return {'ok': False, 'error': 'bad_request'}
    if not slug:
        return {'ok': False, 'error': 'forbidden'}
    try:
        return {'ok': True, 'result': service.handle(slug, req)}
    except Refused as exc:
        return {'ok': False, 'error': str(exc)}
    except ValueError:
        return {'ok': False, 'error': 'bad_request'}
    except Exception as exc:
        print(f'{slug}: {type(exc).__name__}', file=sys.stderr, flush=True)
        return {'ok': False, 'error': 'failed'}


def main():
    service = Service(http=None)

    class Handler(socketserver.StreamRequestHandler):
        timeout = 20

        def handle(self):
            slug = peer_slug(self.connection)
            raw = self.rfile.readline(REQUEST_MAX + 1)
            out = {'ok': False, 'error': 'too_large'} if len(raw) > REQUEST_MAX else serve_one(service, slug, raw)
            self.wfile.write(json.dumps(out).encode() + b'\n')

    class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
        daemon_threads = True

    os.makedirs(os.path.dirname(SOCKET), exist_ok=True)
    try:
        os.unlink(SOCKET)
    except FileNotFoundError:
        pass
    with Server(SOCKET, Handler) as server:
        os.chmod(SOCKET, 0o666)  # anyone may connect; who it is comes from SO_PEERCRED, only aiwb-<slug> is served
        server.serve_forever()


if __name__ == '__main__':
    main()

"""home-relay handler of provider-accounts (0.2.0): the person's connect page reaches the account service of the home server.

Runs as the person user aiwb-<slug> under the person's home-relay worker (JSON lines on stdin/stdout, see
modules/home-relay/README.md). It holds nothing itself: each call goes to accountd.py over its local socket, where the
kernel tells the service who is calling. Page actions: status, start {provider, want, reconnect}, finish {provider, state, code}.
"""
from __future__ import annotations

import json
import os
import socket
import sys

SOCKET = os.environ.get('FREEDOM_ACCOUNTD_SOCKET', '/run/freedom-accounts/accountd.sock')
ACTIONS = {'status': ('provider',), 'start': ('provider', 'want', 'reconnect'), 'finish': ('provider', 'state', 'code')}


def ask(req, path=SOCKET, timeout=25):
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
        s.settimeout(timeout)
        s.connect(path)
        s.sendall(json.dumps(req).encode() + b'\n')
        buf = b''
        while not buf.endswith(b'\n'):
            part = s.recv(65536)
            if not part:
                break
            buf += part
            if len(buf) > 1048576:
                raise ValueError('too_large')
    out = json.loads(buf)
    if not isinstance(out, dict):
        raise ValueError('bad_answer')
    return out


def call(action, args, asker=ask):
    if action not in ACTIONS or not isinstance(args, dict):
        return {'ok': False, 'error': 'bad_request'}
    req = {'op': action, **{k: args[k] for k in ACTIONS[action] if k in args}}
    try:
        out = asker(req)
    except (OSError, ValueError):
        return {'ok': False, 'error': 'service_down'}
    if out.get('ok') is True:
        return {'ok': True, 'result': out.get('result')}
    return {'ok': False, 'error': str(out.get('error') or 'failed')}


def main(stdin=sys.stdin.buffer, stdout=sys.stdout.buffer, asker=ask):
    for line in stdin:
        try:
            msg = json.loads(line)
        except ValueError:
            msg = {}
        if msg.get('op') == 'status':
            out = {'status': {'webConsent': 1}}
        elif msg.get('op') == 'call':
            out = call(msg.get('action'), msg.get('args') or {}, asker)
        else:
            out = {'ok': False, 'error': 'bad_request'}
        stdout.write(json.dumps(out).encode() + b'\n')
        stdout.flush()


if __name__ == '__main__':
    main()

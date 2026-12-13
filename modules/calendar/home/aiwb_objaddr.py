# SPDX-License-Identifier: AGPL-3.0-or-later
"""Freedom object addresses. Source: install/aiwb_objaddr.py; deployment copies are byte-identical.
No network calls. AIWB_SITE_URL / RELAY_URL or install.json site.url provides local identity.
"""
import json
import os
import re
from pathlib import Path
from urllib.parse import quote, unquote
HOST = re.compile(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\Z')
def installation_from_url(url):
    m = re.match(r'^https?://([a-z0-9.-]+)(?::[0-9]+)?(?:/|$)', str(url or ''), re.I)
    host = m[1].lower() if m else ''
    return host if len(host) <= 253 and HOST.fullmatch(host) else None
def self_installation():
    url = os.environ.get('AIWB_SITE_URL') or os.environ.get('RELAY_URL') or os.environ.get('AIWB_DB_URL')
    if not url:
        path = os.environ.get('AIWB_INSTALL') or (str(Path(os.environ['LOCALAPPDATA']) / 'AIWorkbench/install.json') if os.environ.get('LOCALAPPDATA') else str(Path.home() / '.config/aiwb/install.json'))
        try:
            url = json.loads(Path(path).read_text(encoding='utf-8-sig')).get('site', {}).get('url')
        except (OSError, ValueError, TypeError, AttributeError):
            pass
    return installation_from_url(url)
def _segment(raw):
    if not raw or re.search(r'%(?![0-9a-fA-F]{2})', raw): raise ValueError('bad segment')
    return unquote(raw, encoding='utf-8', errors='strict')
def encode(value):
    return quote(value, safe='-._~', encoding='utf-8', errors='strict')
def parse(addr, self=None):
    if not isinstance(addr, str) or len(addr) > 6144: raise ValueError('bad address')
    m = re.fullmatch(r'aiwb://([^/?#]*)(/[^?#]*)(?:#(.*))?', addr.strip(' \t\r\n'), re.I | re.S)
    if not m: raise ValueError('bad address')
    auth, path, fragment = m.groups()
    authority = auth.split('@')
    if len(authority) > 2 or not authority[0] or ':' in authority[0]: raise ValueError('bad authority')
    install = authority[1].lower() if len(authority) == 2 else None
    if install is not None and (len(install) > 253 or not HOST.fullmatch(install)): raise ValueError('bad installation')
    parts = path[1:].split('/')
    if len(parts) < 3 or len(parts) % 2 == 0 or any(not x for x in parts): raise ValueError('bad path')
    version = None
    if '@' in parts[-1]:
        parts[-1], version = parts[-1].split('@', 1)
        if not version or '@' in version: raise ValueError('bad version')
    if any('@' in x for x in parts): raise ValueError('unencoded @')
    decoded = [_segment(x) for x in parts]
    result = dict(env=_segment(authority[0]), module=decoded[0], path=[dict(type=decoded[i], id=decoded[i+1]) for i in range(1,len(decoded),2)])
    own = self_installation() if self is None else self
    if install and install != (own or '').lower(): result['installation'] = install
    if version is not None: result['version'] = _segment(version)
    if fragment is not None: result['fragment'] = _segment(fragment)
    if len(format_addr(result)) > 2048: raise ValueError('address too long')
    return result

def format_addr(a):
    inst = a.get('installation')
    if inst is not None and (len(inst) > 253 or not HOST.fullmatch(inst.lower())): raise ValueError('bad installation')
    text = 'aiwb://' + encode(a['env']) + ('@' + inst.lower() if inst else '') + '/' + encode(a['module'])
    for p in a['path']: text += '/' + encode(p['type']) + '/' + encode(p['id'])
    if 'version' in a: text += '@' + encode(a['version'])
    if 'fragment' in a: text += '#' + encode(a['fragment'])
    if len(text) > 2048: raise ValueError('address too long')
    return text

def normalize(addr, self=None):
    return format_addr(parse(addr, self))

def to_external(addr, self=None):
    own = self_installation() if self is None else self
    a = parse(addr, own)
    if 'installation' not in a:
        if not own: raise ValueError('installation not configured')
        a['installation'] = own.lower()
    return format_addr(a)

def remote(addr, self=None):
    a = parse(addr, self)
    if 'installation' not in a: return None
    return dict(addr=format_addr(a), status='remote', install=a['installation'], level=0, kind='', fn='', message='This installation is not connected yet')

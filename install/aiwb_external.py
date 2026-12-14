# SPDX-License-Identifier: AGPL-3.0-or-later
"""Text-free provider metadata codec and bounded optimistic concurrency.

Canonical source; calendar deploys a byte-identical copy. No credentials or IO.
People adapters must map failedPrecondition to Conflict and use source etags.
"""
import json
import math
import re
import aiwb_objaddr

KEYS = ('aiwb-addr', 'aiwb-links')
TYPE = re.compile(r'[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)?\Z')


def address(value, env):
    try:
        parsed = aiwb_objaddr.parse(value)
        if parsed['env'] != env or 'installation' in parsed:
            return None
        if not re.fullmatch(r'[a-z][a-z0-9-]*', parsed['module']): return None
        if any(not re.fullmatch(r'[a-z][a-z0-9-]*', p['type']) or
               any(ord(c) < 32 or ord(c) == 127 for c in p['id']) for p in parsed['path']): return None
        if any(ord(c) < 32 for c in value) or any(
                p['id'] in ('.', '..') for p in parsed['path']):
            return None
        return aiwb_objaddr.format_addr(parsed)
    except (ValueError, TypeError, UnicodeError):
        return None


def compact(value):
    return json.dumps(value, ensure_ascii=True, separators=(',', ':'))


def bounded(value, limit=1024):
    try: return isinstance(value, str) and len(value.encode('utf-8')) <= limit
    except UnicodeError: return False


def encode(addr, links, env, limit=1024):
    """Only addresses/types/direction; stable highest-weight-first truncation.
    Links are relative to the card: [other address, type, in|out].
    No caller-controlled text, author, confirmation or weight crosses the wire.
    """
    addr = address(addr, env)
    if not addr or len(addr.encode()) > limit:
        raise ValueError('metadata_address_too_large_or_invalid')
    ranked = {}
    for link in links:
        target = address(link.get('addr'), env)
        typ, direction = link.get('type'), link.get('dir', 'out')
        if not target or not isinstance(typ, str) or not TYPE.fullmatch(typ) or direction not in ('in', 'out'):
            continue
        if link.get('state') in ('rejected', 'deleted') or link.get('deleted'):
            continue
        try:
            weight = float(link.get('w', 1 if link.get('state') == 'confirmed' else .5))
        except (ValueError, TypeError):
            weight = 0
        if not math.isfinite(weight): weight = 0
        key = (target, typ, direction)
        ranked[key] = max(weight, ranked.get(key, -math.inf))
    rows = [list(k) for k in sorted(ranked, key=lambda k: (-ranked[k], k))]
    kept = list(rows)
    while True:
        body = compact({'v': 1, 'links': kept, 'truncated': len(kept) < len(rows)})
        if len(body.encode()) <= limit: break
        if not kept: raise ValueError('metadata_limit_too_small')
        kept.pop()
    return {'aiwb-addr': addr, 'aiwb-links': body}


def decode(properties, env):
    if not isinstance(properties, dict): return {'addr': None, 'links': []}
    raw_addr = properties.get('aiwb-addr')
    addr = address(raw_addr, env) if bounded(raw_addr) else None
    raw = properties.get('aiwb-links', '')
    links = []
    if not addr or not bounded(raw):
        return {'addr': addr, 'links': links}
    try: data = json.loads(raw)
    except ValueError: return {'addr': addr, 'links': links}
    if not isinstance(data, dict) or data.get('v') != 1 or not isinstance(data.get('links'), list):
        return {'addr': addr, 'links': links}
    for row in data['links'][:100]:
        if not isinstance(row, list) or len(row) != 3: continue
        target, typ, direction = row
        target = address(target, env)
        if target and isinstance(typ, str) and TYPE.fullmatch(typ) and direction in ('in', 'out'):
            links.append({'addr': target, 'type': typ, 'dir': direction})
    return {'addr': addr, 'links': links}


def client_data(properties, existing=()):
    """People clientData is replaced as a whole; retain unrelated entries."""
    return [x for x in existing if x.get('key') not in KEYS] + [
        {'key': key, 'value': properties[key]} for key in KEYS if key in properties]


def from_client_data(entries, env):
    return decode({x.get('key'): x.get('value') for x in entries if isinstance(x, dict)}, env)


class Conflict(Exception):
    pass


def conditional(read, calculate, write, attempts=3):
    """Re-read AND re-calculate only after a definite revision conflict.
    Unknown outcomes/timeouts propagate; never retry an ambiguous mutation.
    calculate may return None to skip. write receives the complete fresh snapshot.
    """
    for _ in range(attempts):
        fresh = read()
        patch = calculate(fresh)
        if patch is None: return {'status': 'unchanged'}
        try: return write(fresh, patch)
        except Conflict: continue
    return {'status': 'conflict'}

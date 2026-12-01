# SPDX-License-Identifier: AGPL-3.0-or-later
"""Outbox of the WhatsApp message cards on the home PC (module whatsapp 0.7.0, schedule service `outbox`, every minute).

The owner edited a draft in a message card and clicked Send; the keeper on the home server (keeper.py, the draft never rests on
the site) kept it 10 s for Cancel and now hands it out over SSH (hub/wactl.py `outbox SLUG`). This script sends it with the
library tool whatsapp-agent (`send`: the workbench's OWN WhatsApp account, never the owner's personal one) and reports back
(`wactl.py done SLUG`):
  sent     the tool said ok
  failed   the tool refused before anything was handed to WhatsApp (REFUSED: contact not found, ambiguous, not ready, ...)
  not_sent our own failure before the tool was started (temporary file, tool launch): the draft returns to the owner with its
           text and the reason; nothing was handed to WhatsApp
  unknown  anything else (service stopped, timeout, unreadable answer, unlisted error): never retried, the owner is told to
           look in the account's chat
Nothing is asked of the keeper while the WhatsApp service is not ready, so drafts wait (the keeper fails them after
QUEUE_STALE_S rather than letting a message go out hours late). The keeper's slug is `keeperSlug` of wa-agent/config.json
(or the environment variable WA_KEEPER_SLUG).

  python outbox.py            one run (what Bridge does); prints one JSON line
"""
from __future__ import annotations

import sys

sys.dont_write_bytecode = True  # this folder is part of the signed module

import json  # noqa: E402
import os  # noqa: E402
import subprocess  # noqa: E402
import tempfile  # noqa: E402
import re  # noqa: E402
from pathlib import Path  # noqa: E402

SEND_TIMEOUT_S = 90
# refusals of the tool before anything is handed to WhatsApp: only these are `failed` (the owner may write again).
# Everything else - a stopped service or a read timeout (the message may have left on the 61st second), a sendMessage
# exception, an error nobody listed - is `unknown`: never retried, the owner looks into the account's chat.
REFUSED = {'contact_not_found', 'ambiguous', 'not_on_whatsapp', 'not_ready', 'empty_text', 'forbidden_role', 'forbidden',
           'tool_missing'}
NO_WINDOW = 0x08000000


def tool_path() -> Path | None:
    """whatsapp-agent.py of the tool library: AIWB_TOOLS, else the usual places."""
    for base in (os.environ.get('AIWB_TOOLS'), r'C:\AIWorkbench\tools', r'G:\My Drive\AI-Workbench\tools'):
        p = Path(base or '') / 'whatsapp-agent' / 'whatsapp-agent.py'
        if base and p.is_file():
            return p
    return None


SLUG_RE = re.compile(r'^[a-z][a-z0-9-]{0,20}$')
WACTL = Path(__file__).resolve().parent / 'hub' / 'wactl.py'


def keeper_slug() -> str:
    """The person's slug on the home server: WA_KEEPER_SLUG, else keeperSlug of the service's config.json."""
    slug = os.environ.get('WA_KEEPER_SLUG', '')
    if not slug:
        cfg = Path(os.environ.get('LOCALAPPDATA', str(Path.home()))) / 'AIWorkbench' / 'wa-agent' / 'config.json'
        try:
            slug = str(json.loads(cfg.read_text(encoding='utf-8-sig')).get('keeperSlug') or '')
        except (OSError, ValueError):
            slug = ''
    return slug if SLUG_RE.match(slug) else ''


def keeper_call(*args: str, timeout: int = 60) -> dict:
    """wactl.py (SSH to the home server, keeper.py as the person user) -> its JSON line; {'error': ...} when it failed."""
    # gate K11a: the child writes UTF-8 whatever the Windows code page is (message text is not ASCII)
    env = dict(os.environ, PYTHONIOENCODING='utf-8', PYTHONUTF8='1')
    p = subprocess.run([sys.executable, str(WACTL), *args], capture_output=True, timeout=timeout, env=env,
                       creationflags=NO_WINDOW if os.name == 'nt' else 0)
    lines = p.stdout.decode('utf-8', 'replace').strip().splitlines()
    try:
        out = json.loads(lines[-1]) if lines else None
    except ValueError:
        out = None
    return out if isinstance(out, dict) else {'error': f'keeper_unreachable (exit {p.returncode})'}


def run_tool(tool: Path, *args: str, timeout: int) -> tuple[int, dict | None]:
    env = dict(os.environ, AIWB_JOB_ROLE='owner', PYTHONIOENCODING='utf-8')
    env.pop('AIWB_JOB_ID', None)
    p = subprocess.run([sys.executable, str(tool), *args], capture_output=True, timeout=timeout, env=env,
                       creationflags=NO_WINDOW if os.name == 'nt' else 0)
    lines = p.stdout.decode('utf-8', 'replace').strip().splitlines()
    try:
        return p.returncode, json.loads(lines[-1]) if lines else None
    except ValueError:
        return p.returncode, None


def send_one(tool: Path, item: dict) -> tuple[str, str, str]:
    """-> (result, error, to): sent | failed (refused before sending) | unknown (unclear, never retried) | not_sent (our own
    failure before the tool was started, e.g. no room for the temporary file: the draft goes back to the owner with its text);
    to = the contact the service really wrote to (it matches names by substring, so the owner sees whom it was)."""
    try:
        fd, name = tempfile.mkstemp(prefix='wa-draft-', suffix='.txt')
    except OSError as e:
        return 'not_sent', 'temp_file: ' + str(e)[:80], ''
    try:
        try:
            with os.fdopen(fd, 'w', encoding='utf-8') as f:
                f.write(item['text'])
        except OSError as e:
            return 'not_sent', 'temp_file: ' + str(e)[:80], ''
        # --opt=value: a recipient or purpose that starts with '-' is not read as an option
        args = ['send', '--to=' + item['to'], '--text-file=' + name]
        if item.get('purpose'):
            args += ['--purpose=' + item['purpose']]
        try:
            code, out = run_tool(tool, *args, timeout=SEND_TIMEOUT_S)
        except subprocess.TimeoutExpired:
            return 'unknown', 'timeout', ''
        except OSError as e:  # the tool could not even be started
            return 'not_sent', 'tool_start: ' + str(e)[:80], ''
        if out is None:
            return 'unknown', f'unreadable answer (exit {code})', ''
        if out.get('ok'):
            return 'sent', '', str(out.get('to') or '')[:120]
        err = str(out.get('error') or 'refused')[:100]
        return ('failed' if err in REFUSED else 'unknown'), err, ''
    finally:
        try:
            os.unlink(name)
        except OSError:
            pass


def main() -> int:
    tool = tool_path()
    if tool is None:
        print(json.dumps({'ok': False, 'error': 'tool_missing'}))
        return 1
    try:
        code, st = run_tool(tool, 'status', timeout=15)
    except (subprocess.TimeoutExpired, OSError):
        st = None
    if not st or st.get('state') != 'ready':
        print(json.dumps({'ok': True, 'sent': 0, 'note': 'whatsapp service not ready'}))
        return 0
    slug = keeper_slug()
    if not slug:
        print(json.dumps({'ok': False, 'error': 'no_keeper_slug'}))
        return 1
    try:
        got = keeper_call('outbox', slug)
    except (OSError, subprocess.TimeoutExpired) as e:
        print(json.dumps({'ok': False, 'error': str(e)[:100]}))
        return 1
    if not isinstance(got.get('items'), list):
        print(json.dumps({'ok': False, 'error': str(got.get('error') or 'bad_answer')[:100]}))
        return 1
    done = {'sent': 0, 'failed': 0, 'unknown': 0, 'not_sent': 0}
    for item in got['items']:
        try:
            result, error, to = send_one(tool, item)
        except Exception as e:  # one broken item never stops the rest of the batch (all of it is claimed already)
            result, error, to = 'unknown', 'outbox: ' + type(e).__name__, ''
        done[result] += 1
        for _ in range(3):  # the report matters: an unreported draft turns `unknown` at the keeper after 10 min
            try:
                r = keeper_call('done', slug, '--id', item['id'], '--result', result, '--error', error, '--to', to)
                if r.get('ok'):
                    break
            except (OSError, subprocess.TimeoutExpired):
                pass
    print(json.dumps({'ok': True, **done}))
    return 0


if __name__ == '__main__':
    sys.exit(main())

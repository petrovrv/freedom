# SPDX-License-Identifier: AGPL-3.0-or-later
"""Checks of the PC outbox of the WhatsApp message cards with a fake whatsapp-agent tool and a fake server.
Run: python -m pytest home (from the module folder)."""
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent))
import outbox  # noqa: E402

FAKE_TOOL = '''
import json, sys
cmd = sys.argv[1]
if cmd == "status":
    print(json.dumps({"ok": True, "state": MODE_STATE})); sys.exit(0)
args = dict(a.split("=", 1) for a in sys.argv[2:])
text = open(args["--text-file"], encoding="utf-8").read()
open(LOG, "a", encoding="utf-8").write(json.dumps({"to": args["--to"], "text": text, "purpose": args.get("--purpose")}) + "\\n")
if args["--to"] == "Stopped":
    print(json.dumps({"ok": False, "error": "service_stopped"})); sys.exit(2)
if args["--to"] == "Odd":
    print(json.dumps({"ok": False, "error": "Execution context was destroyed"})); sys.exit(1)
if args["--to"] == "Nobody":
    print(json.dumps({"ok": False, "error": "contact_not_found"})); sys.exit(1)
if args["--to"] == "Garbled":
    print("not json"); sys.exit(0)
print(json.dumps({"ok": True, "to": "Anna Peeters"}))
'''


@pytest.fixture
def env(tmp_path, monkeypatch):
    log = tmp_path / 'sent.jsonl'

    def make(state='ready'):
        tool_dir = tmp_path / 'tools' / 'whatsapp-agent'
        tool_dir.mkdir(parents=True, exist_ok=True)
        (tool_dir / 'whatsapp-agent.py').write_text(
            f'MODE_STATE = {state!r}\nLOG = {str(log)!r}\n' + FAKE_TOOL, encoding='utf-8')
    make()
    monkeypatch.setenv('AIWB_TOOLS', str(tmp_path / 'tools'))
    calls = []
    server = {'items': []}

    def co_call(op, params, timeout=30):
        calls.append((op, params))
        if op == 'wa_outbox':
            items, server['items'] = server['items'], []
            return {'items': items}
        return {'ok': True}
    monkeypatch.setattr(outbox, 'co_call', co_call)
    return type('E', (), {'calls': calls, 'server': server, 'log': log, 'make': staticmethod(make)})


def sent(env):
    return [json.loads(x) for x in env.log.read_text(encoding='utf-8').splitlines()] if env.log.exists() else []


def test_sends_through_the_account_tool_and_reports(env, capsys):
    env.server['items'] = [{'id': 'D1', 'env': 'enva', 'to': 'Anna', 'text': 'Hello\nAnna', 'purpose': 'ask for the key'},
                           {'id': 'D2', 'env': 'enva', 'to': 'Nobody', 'text': 'x', 'purpose': ''},
                           {'id': 'D3', 'env': 'enva', 'to': 'Garbled', 'text': 'y', 'purpose': ''}]
    assert outbox.main() == 0
    assert sent(env)[0] == {'to': 'Anna', 'text': 'Hello\nAnna', 'purpose': 'ask for the key'}  # exact text, via a file
    done = {p['id']: p for op, p in env.calls if op == 'wa_outbox_done'}
    assert done['D1']['result'] == 'sent' and done['D1']['to'] == 'Anna Peeters'
    assert done['D2'] == {'id': 'D2', 'result': 'failed', 'error': 'contact_not_found', 'to': ''}  # refused: nothing left
    assert done['D3']['result'] == 'unknown'  # unclear: never retried
    assert json.loads(capsys.readouterr().out) == {'ok': True, 'sent': 1, 'failed': 1, 'unknown': 1}


def test_nothing_is_taken_while_the_service_is_not_ready(env, capsys):
    env.make('login_required')
    env.server['items'] = [{'id': 'D1', 'env': 'enva', 'to': 'Anna', 'text': 'x', 'purpose': ''}]
    assert outbox.main() == 0
    assert env.calls == [] and sent(env) == []
    assert 'not ready' in capsys.readouterr().out


def test_missing_tool(env, monkeypatch, capsys):
    monkeypatch.setenv('AIWB_TOOLS', str(env.log.parent / 'nowhere'))
    monkeypatch.setattr(outbox, 'tool_path', lambda: None)
    assert outbox.main() == 1
    assert env.calls == []


def test_only_listed_refusals_are_failed(env, capsys):
    env.server['items'] = [{'id': 'S', 'env': 'enva', 'to': 'Stopped', 'text': 'x', 'purpose': ''},
                           {'id': 'O', 'env': 'enva', 'to': 'Odd', 'text': 'y', 'purpose': ''}]
    assert outbox.main() == 0
    done = {p['id']: p for op, p in env.calls if op == 'wa_outbox_done'}
    # a stopped service may be a read timeout after the message left; an unlisted error may be a sendMessage exception
    assert done['S']['result'] == 'unknown' and done['O']['result'] == 'unknown'
    assert json.loads(capsys.readouterr().out) == {'ok': True, 'sent': 0, 'failed': 0, 'unknown': 2}


def test_dash_in_recipient_and_purpose_is_not_an_option(env):
    env.server['items'] = [{'id': 'D', 'env': 'enva', 'to': '-Anna', 'text': 'hi', 'purpose': '--help me'}]
    assert outbox.main() == 0
    assert sent(env) == [{'to': '-Anna', 'text': 'hi', 'purpose': '--help me'}]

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

    monkeypatch.setenv('WA_KEEPER_SLUG', 'owner-a')

    def keeper_call(*args, timeout=60):  # wactl.py outbox SLUG / done SLUG --id .. --result .. --error .. --to ..
        assert args[1] == 'owner-a'
        if args[0] == 'outbox':
            calls.append(('wa_outbox', {}))
            items, server['items'] = server['items'], []
            return {'items': items}
        opts = dict(zip(args[2::2], args[3::2]))
        calls.append(('wa_outbox_done', {'id': opts['--id'], 'result': opts['--result'], 'error': opts['--error'], 'to': opts['--to']}))
        return {'ok': True}
    monkeypatch.setattr(outbox, 'keeper_call', keeper_call)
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
    assert json.loads(capsys.readouterr().out) == {'ok': True, 'sent': 1, 'failed': 1, 'unknown': 1, 'not_sent': 0}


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
    assert json.loads(capsys.readouterr().out) == {'ok': True, 'sent': 0, 'failed': 0, 'unknown': 2, 'not_sent': 0}


def test_dash_in_recipient_and_purpose_is_not_an_option(env):
    env.server['items'] = [{'id': 'D', 'env': 'enva', 'to': '-Anna', 'text': 'hi', 'purpose': '--help me'}]
    assert outbox.main() == 0
    assert sent(env) == [{'to': '-Anna', 'text': 'hi', 'purpose': '--help me'}]


def test_temp_file_failure_in_the_middle_of_a_batch(env, monkeypatch, capsys):
    import tempfile
    real = tempfile.mkstemp
    n = {'calls': 0}

    def flaky(*a, **kw):
        n['calls'] += 1
        if n['calls'] == 2:
            raise OSError(28, 'No space left on device')
        return real(*a, **kw)
    monkeypatch.setattr(outbox.tempfile, 'mkstemp', flaky)
    env.server['items'] = [{'id': f'D{i}', 'env': 'enva', 'to': 'Anna', 'text': f'm{i}', 'purpose': ''} for i in (1, 2, 3)]
    assert outbox.main() == 0
    done = {p['id']: p for op, p in env.calls if op == 'wa_outbox_done'}
    # the failed item goes back to the owner explicitly (not `unknown`), the others are still sent
    assert done['D1']['result'] == 'sent' and done['D3']['result'] == 'sent'
    assert done['D2']['result'] == 'not_sent' and 'temp_file' in done['D2']['error']
    assert [x['text'] for x in sent(env)] == ['m1', 'm3']
    assert json.loads(capsys.readouterr().out) == {'ok': True, 'sent': 2, 'failed': 0, 'unknown': 0, 'not_sent': 1}


def test_unexpected_error_in_one_item_does_not_stop_the_batch(env, monkeypatch):
    real = outbox.send_one

    def boom(tool, item):
        if item['id'] == 'D1':
            raise RuntimeError('x')
        return real(tool, item)
    monkeypatch.setattr(outbox, 'send_one', boom)
    env.server['items'] = [{'id': 'D1', 'env': 'enva', 'to': 'Anna', 'text': 'a', 'purpose': ''},
                           {'id': 'D2', 'env': 'enva', 'to': 'Anna', 'text': 'b', 'purpose': ''}]
    assert outbox.main() == 0
    done = {p['id']: p['result'] for op, p in env.calls if op == 'wa_outbox_done'}
    assert done == {'D1': 'unknown', 'D2': 'sent'}


def test_no_keeper_slug_asks_nothing(env, monkeypatch, capsys):
    monkeypatch.delenv('WA_KEEPER_SLUG')
    monkeypatch.setenv('LOCALAPPDATA', str(env.log.parent / 'nowhere'))
    assert outbox.main() == 1
    assert env.calls == [] and json.loads(capsys.readouterr().out)['error'] == 'no_keeper_slug'


def test_unreachable_keeper_is_an_error_not_a_send(env, monkeypatch, capsys):
    monkeypatch.setattr(outbox, 'keeper_call', lambda *a, timeout=60: {'error': 'keeper_unreachable (exit 255)'})
    assert outbox.main() == 1 and sent(env) == []

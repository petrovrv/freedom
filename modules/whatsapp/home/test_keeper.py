# SPDX-License-Identifier: AGPL-3.0-or-later
"""Checks of the keeper of the WhatsApp message-card drafts (keeper.py) and of the relay policy hub/wactl.py registers.
Run: python -m pytest home (from the module folder)."""
import importlib.util
import io
import json
import sqlite3
import sys
from pathlib import Path
from unittest.mock import patch

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import keeper  # noqa: E402

spec = importlib.util.spec_from_file_location('wactl_policy_test', HERE / 'hub' / 'wactl.py')
wactl = importlib.util.module_from_spec(spec)
spec.loader.exec_module(wactl)


@pytest.fixture
def k(tmp_path):
    return keeper.Keeper(tmp_path / 'wa', 'enva')


def make(k, **kw):
    return k.agent_wa_draft_create({'to': 'Anna', 'text': 'Hello\nAnna', 'purpose': 'ask for the key', **kw})


def due(k, id_, ago=1):
    """Backdate the delay of a queued draft (the 10 s of Cancel are over)."""
    k.db.execute('UPDATE drafts SET send_after=? WHERE id=?', (int(__import__('time').time()) - ago, id_))


def test_agent_files_a_draft_with_an_opaque_card(k):
    r = make(k)
    assert r['card'] == f"[[card whatsapp/draft id={r['id']}]]" and r['id'].startswith('D') and len(r['id']) == 16
    assert k.outbox()['items'] == []  # a draft is never handed out
    v = k.wa_draft_get({'id': r['id']})
    assert (v['to'], v['text'], v['purpose'], v['state'], v['rev']) == ('Anna', 'Hello\nAnna', 'ask for the key', 'draft', 1)
    with pytest.raises(ValueError, match='no_recipient'):
        k.agent_wa_draft_create({'to': ' ', 'text': 'x'})
    with pytest.raises(ValueError, match='empty_text'):
        k.agent_wa_draft_create({'to': 'A', 'text': " \n"})


def test_edit_revision_conflict_and_send_needs_the_revision(k):
    id_ = make(k)['id']
    assert k.wa_draft_save({'id': id_, 'rev': 1, 'to': 'Anna', 'text': 'Hello\nAnna', 'purpose': 'ask for the key'})['rev'] == 1
    v = k.wa_draft_save({'id': id_, 'rev': 1, 'to': '+32470000000', 'text': 'Hi?', 'purpose': 'key'})
    assert v['rev'] == 2 and v['to'] == '+32470000000'
    with pytest.raises(ValueError, match='conflict'):
        k.wa_draft_save({'id': id_, 'rev': 1, 'to': 'x', 'text': 'y'})
    with pytest.raises(ValueError, match='conflict'):
        k.wa_draft_send({'id': id_})
    with pytest.raises(ValueError, match='conflict'):
        k.wa_draft_send({'id': id_, 'rev': 1})
    with pytest.raises(ValueError, match='bad_id'):
        k.wa_draft_get({'id': 'x'})
    with pytest.raises(ValueError, match='not_found'):
        k.wa_draft_get({'id': 'DZZZZZZZZZZZZZZZ'})


def test_ten_seconds_of_cancel_and_the_outbox(k):
    id_ = make(k)['id']
    v = k.wa_draft_send({'id': id_, 'rev': 1})
    assert v['state'] == 'queued' and 0 < v['undo'] <= keeper.UNDO_S
    assert k.outbox()['items'] == [], 'nothing leaves during the delay'
    with pytest.raises(ValueError, match='not_a_draft'):
        k.wa_draft_save({'id': id_, 'to': 'x', 'text': 'y'})
    assert k.wa_draft_cancel({'id': id_})['state'] == 'draft'
    assert k.outbox()['items'] == [], 'a cancelled draft is not sent'
    k.wa_draft_send({'id': id_, 'rev': 1})
    due(k, id_)
    with pytest.raises(ValueError, match='too_late'):
        k.wa_draft_cancel({'id': id_})
    got = k.outbox()['items']
    assert got == [{'id': id_, 'to': 'Anna', 'text': 'Hello\nAnna', 'purpose': 'ask for the key'}]
    assert k.outbox()['items'] == [], 'handed out once'
    assert k.wa_draft_get({'id': id_})['state'] == 'sending'
    k.done(id_, 'sent', to='Anna Peeters')
    v = k.wa_draft_get({'id': id_})
    assert v['state'] == 'sent' and v['sentAt'] > 0 and v['sentTo'] == 'Anna Peeters' and v['text'] == '' and v['purpose'] == ''
    with pytest.raises(ValueError, match='not_sending'):
        k.done(id_, 'sent')
    with pytest.raises(ValueError, match='bad_result'):
        k.done(id_, 'maybe')


def test_only_a_queued_draft_whose_delay_is_over_is_handed_out(k):
    ids = [make(k, to=f'P{i}')['id'] for i in range(3)]
    k.wa_draft_send({'id': ids[0], 'rev': 1})   # queued, delay running
    k.wa_draft_send({'id': ids[1], 'rev': 1})
    due(k, ids[1])                              # queued, due
    got = k.outbox()['items']                   # ids[2] is a plain draft
    assert [i['id'] for i in got] == [ids[1]]


def test_stale_claim_is_unknown_and_stale_queue_fails(k):
    a, b = make(k)['id'], make(k, to='Bob')['id']
    for i in (a, b):
        k.wa_draft_send({'id': i, 'rev': 1})
        due(k, i)
    assert len(k.outbox()['items']) == 2
    k.db.execute('UPDATE drafts SET claimed=? WHERE id=?', (int(__import__('time').time()) - keeper.CLAIM_STALE_S - 5, a))
    v = k.wa_draft_get({'id': a})
    assert v['state'] == 'unknown' and v['text'] == '' and k.outbox()['items'] == []
    c = make(k, to='Eve')['id']
    k.wa_draft_send({'id': c, 'rev': 1})
    due(k, c, ago=keeper.QUEUE_STALE_S + 5)
    v = k.wa_draft_get({'id': c})
    assert v['state'] == 'failed' and v['reason'] == 'service_offline' and v['text'] == '' and k.outbox()['items'] == []


def test_import_of_the_sites_old_drafts(k, tmp_path):
    old = [{'id': 'DAAAAAAAAAAAAAAA', 'env': 'enva', 'to': 'Anna', 'text': 'Привет, ça va?', 'purpose': 'key', 'state': 'draft', 'rev': 2, 'created': 100},
           {'id': 'DBBBBBBBBBBBBBBB', 'env': 'enva', 'to': 'Bob', 'text': 'queued text', 'purpose': '', 'state': 'queued', 'rev': 1, 'created': 100},
           {'id': 'DCCCCCCCCCCCCCCC', 'env': 'envb', 'to': 'Cy', 'text': 'not mine', 'purpose': '', 'state': 'draft', 'rev': 1},
           {'id': 'DDDDDDDDDDDDDDDD', 'env': 'enva', 'to': 'Dee', 'text': 'gone', 'purpose': '', 'state': 'sending', 'rev': 1},
           {'id': '../x', 'env': 'enva', 'to': 'E', 'text': 'bad id', 'state': 'draft'},
           {'id': 'DFFFFFFFFFFFFFFF', 'env': 'enva', 'to': '', 'text': 'no recipient', 'state': 'draft'}]
    r = k.import_old(old)
    assert r == {'ok': True, 'ids': ['DAAAAAAAAAAAAAAA', 'DBBBBBBBBBBBBBBB'], 'skipped': 4}
    a = k.wa_draft_get({'id': 'DAAAAAAAAAAAAAAA'})
    assert (a['to'], a['text'], a['purpose'], a['state'], a['rev']) == ('Anna', 'Привет, ça va?', 'key', 'draft', 3)
    b = k.wa_draft_get({'id': 'DBBBBBBBBBBBBBBB'})
    assert b['state'] == 'draft', 'a queued one comes back as a draft: Send once more'
    assert k.outbox()['items'] == [], 'nothing goes out by itself'
    assert k.import_old(old)['ids'] == ['DAAAAAAAAAAAAAAA', 'DBBBBBBBBBBBBBBB'], 'idempotent: already here counts as kept'
    assert k.wa_draft_get({'id': 'DAAAAAAAAAAAAAAA'})['rev'] == 3
    # the CLI reads the list from stdin as UTF-8
    out = io.BytesIO()
    rc = keeper.main(['--root', str(tmp_path / 'cli'), 'import'], environ={'AIWB_ENV': 'enva'},
                     stdin=io.BytesIO(json.dumps(old[:1], ensure_ascii=False).encode('utf-8')), stdout=out)
    assert rc == 0


def test_not_sent_returns_the_draft_with_its_text(k):
    id_ = make(k, text='keep me', purpose='p')['id']
    k.wa_draft_send({'id': id_, 'rev': 1})
    due(k, id_)
    assert len(k.outbox()['items']) == 1
    k.done(id_, 'not_sent', error='temp_file: disk full')
    v = k.wa_draft_get({'id': id_})
    assert (v['state'], v['text'], v['purpose'], v['reason']) == ('draft', 'keep me', 'p', 'temp_file: disk full')
    assert k.outbox()['items'] == [], 'not again without a new Send'
    v = k.wa_draft_send({'id': id_, 'rev': v['rev']})
    assert v['reason'] == ''


def test_final_states_keep_no_text_in_the_database_file(k):
    a, b = make(k, text='secret one')['id'], make(k, text='secret two', to='Bob')['id']
    k.wa_draft_discard({'id': a})
    k.wa_draft_send({'id': b, 'rev': 1})
    due(k, b)
    k.outbox()
    k.done(b, 'sent', to='Bob Peeters')
    k.db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
    rows = sqlite3.connect(str(k.root / 'drafts.sqlite3')).execute('SELECT text, purpose FROM drafts').fetchall()
    assert rows == [('', ''), ('', '')]


def test_limits_ttl_and_keep(k, monkeypatch):
    for i in range(keeper.OPEN_MAX):
        make(k, text=f'm{i}')
    with pytest.raises(ValueError, match='too_many_drafts'):
        make(k)
    k.db.execute("UPDATE drafts SET updated=updated-?", (keeper.TTL_S + 10,))
    assert k.status() == {'bound': True, 'open': 0, 'queued': 0, 'sending': 0}, 'older than 14 days: gone'
    monkeypatch.setattr(keeper, 'OPEN_MAX', 1000)
    monkeypatch.setattr(keeper, 'KEEP', 5)
    for i in range(8):
        make(k, text=f'n{i}')
    assert k.status()['open'] == 5


def test_status_is_flat_counters_only(k):
    make(k, to='Secret Recipient', text='secret text')
    st = k.status()
    assert st == {'bound': True, 'open': 1, 'queued': 0, 'sending': 0}


# --- the relay handler: binding and what is reachable -------------------------------------------------------------------
def call(k, action, args=None, bound=True):
    return keeper.handle_line(k, bound, json.dumps({'op': 'call', 'action': action, 'args': args or {}}).encode())


def test_handler_binding_and_unreachable_actions(k):
    assert call(k, 'wa_draft_get', {'id': 'DZZZZZZZZZZZZZZZ'}, bound=False) == {'ok': False, 'error': 'not_bound'}
    assert keeper.handle_line(k, False, b'{"op":"status"}') == {'status': {'bound': False}}
    assert keeper.handle_line(k, True, b'{"op":"status"}')['status']['bound'] is True
    for bad in ('outbox', 'done', 'status', 'wa_draft_create', 'shell', '__init__', '_tx'):
        assert call(k, bad)['ok'] is False and call(k, bad)['error'] == 'unknown action', bad
    r = call(k, 'agent_wa_draft_create', {'to': 'A', 'text': 'x'})
    assert r['ok'] and r['result']['card'].startswith('[[card whatsapp/draft id=D')
    assert call(k, 'wa_draft_get', {'id': r['result']['id']})['result']['text'] == 'x'
    assert keeper.handle_line(k, True, b'not json')['error'] == 'bad_request'
    assert call(k, 'wa_draft_get', {'id': 5})['ok'] is False


def test_binding_env(monkeypatch):
    assert keeper.is_bound({'AIWB_ENV': 'enva', 'HOME_RELAY_ENV': 'enva'})
    assert not keeper.is_bound({'AIWB_ENV': 'enva', 'HOME_RELAY_ENV': 'envb'})
    assert not keeper.is_bound({'HOME_RELAY_ENV': 'envb'})


def test_cli_outbox_and_done_need_the_env(tmp_path, capsys):
    root = str(tmp_path / 'r')
    assert keeper.main(['--root', root, 'outbox'], environ={}) == 1
    assert json.loads(capsys.readouterr().out)['error'] == 'not_bound'
    env = {'AIWB_ENV': 'enva'}
    assert keeper.main(['--root', root, 'outbox'], environ=env) == 0
    assert json.loads(capsys.readouterr().out) == {'items': []}
    assert keeper.main(['--root', root, 'done', '--id', 'DZZZZZZZZZZZZZZZ', '--result', 'sent'], environ=env) == 1
    assert json.loads(capsys.readouterr().out)['error'] == 'not_sending'


def test_relay_handler_loop(tmp_path):
    lines = [json.dumps({'op': 'call', 'action': 'agent_wa_draft_create', 'args': {'to': 'A', 'text': 'x'}}).encode() + b'\n',
             b'{"op":"status"}\n']
    out = io.BytesIO()
    keeper.main(['--root', str(tmp_path / 'r'), 'relay-handler'], environ={'AIWB_ENV': 'enva', 'HOME_RELAY_ENV': 'enva'},
                stdin=io.BytesIO(b''.join(lines)), stdout=out)
    first, second = [json.loads(x) for x in out.getvalue().splitlines()]
    assert first['ok'] and second == {'status': {'bound': True, 'open': 1, 'queued': 0, 'sending': 0}}


# --- relay policy (hub/wactl.py registers it; home-relay denies everything else) --------------------------------------
def test_policy_page_may_run_the_card_ops_the_agent_only_files_a_draft():
    assert set(wactl.PAGE_ACTIONS) == {'wa_draft_get', 'wa_draft_save', 'wa_draft_send', 'wa_draft_cancel', 'wa_draft_discard'}
    rules = wactl.agent_rules()
    assert set(rules) == {'wa_draft_create'}
    assert rules['wa_draft_create']['action'] == 'agent_wa_draft_create'
    assert rules['wa_draft_create']['action'] not in wactl.PAGE_ACTIONS and 'wa_draft_create' not in wactl.PAGE_ACTIONS
    manifest = json.loads((HERE.parent / 'module.json').read_text(encoding='utf-8'))
    assert rules['wa_draft_create']['version'] == manifest['version'] == '0.7.0'
    assert rules['wa_draft_create']['args']['additionalProperties'] is False
    assert set(rules['wa_draft_create']['args']['properties']) == {'to', 'text', 'purpose'}
    for banned in ('wa_draft_send', 'wa_draft_cancel', 'wa_draft_discard', 'wa_draft_save', 'wa_draft_get', 'outbox', 'done'):
        assert banned not in rules and banned not in {r['action'] for r in rules.values()}
    # every registered target is a real handler method, and the handler reaches nothing else
    for name in set(wactl.PAGE_ACTIONS) | {'agent_wa_draft_create'}:
        assert callable(getattr(keeper.Keeper, name))


def test_policy_registration_has_no_outward_actions():
    relayctl = wactl.relayctl
    with patch.object(relayctl, 'ssh', return_value='') as ssh, patch.object(relayctl, 'credentials_dropin'), \
            patch.object(relayctl, 'restart_running', return_value=[]):
        relayctl.register(None, 'whatsapp', wactl.HANDLER, env_file='/etc/whatsapp-keeper/{slug}.env', page_actions=wactl.PAGE_ACTIONS,
                          agent_actions=wactl.agent_rules())
    got = json.loads(ssh.call_args_list[0].args[2])
    assert got['pageActions'] == list(wactl.PAGE_ACTIONS)
    assert set(got['agentActions']) == {'wa_draft_create'} and got['outwardActions'] == {}
    assert got['exec'][-1] == 'relay-handler' and got['envFile'] == '/etc/whatsapp-keeper/{slug}.env'


def test_deploy_registers_with_the_reviewed_policy():
    import ast
    tree = ast.parse((HERE / 'hub' / 'wactl.py').read_text(encoding='utf-8'))
    calls = [n for n in ast.walk(tree) if isinstance(n, ast.Call) and getattr(n.func, 'attr', '') == 'register'
             and n.args[1:2] and isinstance(n.args[1], ast.Constant) and n.args[1].value == 'whatsapp']
    assert len(calls) == 1
    kw = {x.arg: x.value for x in calls[0].keywords}
    assert kw['page_actions'].id == 'PAGE_ACTIONS' and kw['agent_actions'].id == 'rules'
    assert 'outward_actions' not in kw
    deploy = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == 'deploy')
    assert any(isinstance(n, ast.Assign) and getattr(n.targets[0], 'id', '') == 'rules' for n in deploy.body[:2])  # before any ssh


def test_outbox_and_done_are_not_relay_actions_but_cli_only():
    src = (HERE / 'hub' / 'wactl.py').read_text(encoding='utf-8')
    assert "'outbox'" in src and 'outbox' not in wactl.PAGE_ACTIONS and 'done' not in wactl.PAGE_ACTIONS

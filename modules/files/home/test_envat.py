import aiwb_objaddr
from cardstore import CardStore


def test_remote_get_and_stored_link(monkeypatch, tmp_path):
    monkeypatch.setenv('AIWB_SITE_URL', 'https://home.example')
    distant = 'aiwb://peer@OTHER.example/co/chat/REMOTE'
    # No keeper or transport can be consulted by the remote result.
    assert aiwb_objaddr.remote(distant)['install'] == 'other.example'
    assert aiwb_objaddr.normalize('aiwb://alice@HOME.example/co/chat/C') == 'aiwb://alice/co/chat/C'
    store = CardStore(tmp_path, 'alice', 'files', 'file')
    chat = 'aiwb://alice/co/chat/CHAT-20261201000000-AB12'
    try:
        with store.tx():
            store.put_link(chat.replace('alice/', 'alice@HOME.example/'), distant, 'related', 'related', 'person:alice', 'test.remote')
        link = store.links(chat)['links'][0]
        assert link['from'] == chat
        assert link['to'] == distant.replace('OTHER', 'other')
    finally:
        store.db.close()
